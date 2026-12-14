import base64
import binascii
import hmac
import io
import json
import os
import re
import sqlite3
import threading
import time
import warnings
from contextlib import closing
from pathlib import Path
from typing import Annotated, Literal, Protocol

import numpy as np
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import Depends, FastAPI, Header, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool
from PIL import Image, UnidentifiedImageError
from starlette.types import ASGIApp, Message, Receive, Scope, Send
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent
REPO_ROOT = ROOT.parent
load_dotenv(REPO_ROOT / ".env")
MAX_FRAME_BYTES = int(os.getenv("FACE_SERVICE_MAX_FRAME_BYTES", "307200"))
MAX_REQUEST_BYTES = int(os.getenv("FACE_SERVICE_MAX_REQUEST_BYTES", "2097152"))
MAX_IMAGE_DIMENSION = int(os.getenv("FACE_SERVICE_MAX_IMAGE_DIMENSION", "1920"))
Image.MAX_IMAGE_PIXELS = MAX_IMAGE_DIMENSION * MAX_IMAGE_DIMENSION
MIN_FACE_SIZE = int(os.getenv("FACE_SERVICE_MIN_FACE_SIZE", "80"))
MIN_DETECTION_SCORE = float(os.getenv("FACE_SERVICE_MIN_DETECTION_SCORE", "0.60"))
MATCH_THRESHOLD = float(os.getenv("FACE_SERVICE_MATCH_THRESHOLD", "0.60"))
DUPLICATE_THRESHOLD = float(os.getenv("FACE_SERVICE_DUPLICATE_THRESHOLD", "0.60"))
FRAME_CONSISTENCY_THRESHOLD = float(os.getenv("FACE_SERVICE_FRAME_CONSISTENCY_THRESHOLD", "0.75"))
VERIFY_FAILURE_LIMIT = int(os.getenv("FACE_SERVICE_VERIFY_FAILURE_LIMIT", "5"))
VERIFY_FAILURE_WINDOW_SECONDS = int(os.getenv("FACE_SERVICE_VERIFY_FAILURE_WINDOW_SECONDS", "600"))
FRAME_COUNT = 3
REVIEW_EXPIRY_DAYS = int(os.getenv("FACE_SERVICE_REVIEW_EXPIRY_DAYS", "7"))

def _configured_path(name: str, default: Path) -> Path:
    value = Path(os.getenv(name, str(default)))
    return value if value.is_absolute() else REPO_ROOT / value


DATA_DIR = _configured_path("FACE_SERVICE_DATA_DIR", REPO_ROOT / "data")
DB_PATH = _configured_path("FACE_SERVICE_DB_FILE", DATA_DIR / "face.db")
MODEL_ROOT = _configured_path("FACE_SERVICE_MODEL_ROOT", REPO_ROOT / "face-service")
MODEL_NAME = os.getenv("FACE_SERVICE_MODEL_NAME", "buffalo_l")

for name, value in (
    ("FACE_SERVICE_MAX_FRAME_BYTES", MAX_FRAME_BYTES),
    ("FACE_SERVICE_MAX_REQUEST_BYTES", MAX_REQUEST_BYTES),
    ("FACE_SERVICE_MAX_IMAGE_DIMENSION", MAX_IMAGE_DIMENSION),
    ("FACE_SERVICE_MIN_FACE_SIZE", MIN_FACE_SIZE),
    ("FACE_SERVICE_VERIFY_FAILURE_LIMIT", VERIFY_FAILURE_LIMIT),
    ("FACE_SERVICE_VERIFY_FAILURE_WINDOW_SECONDS", VERIFY_FAILURE_WINDOW_SECONDS),
    ("FACE_SERVICE_REVIEW_EXPIRY_DAYS", REVIEW_EXPIRY_DAYS),
):
    if value < 1:
        raise RuntimeError(f"{name} must be a positive integer")
if not 0.0 < MATCH_THRESHOLD <= 1.0 or not 0.0 < DUPLICATE_THRESHOLD <= 1.0:
    raise RuntimeError("Face service match and duplicate thresholds must be between 0 and 1")
if not 0.0 < FRAME_CONSISTENCY_THRESHOLD <= 1.0:
    raise RuntimeError("Face service similarity thresholds must be between 0 and 1")
if not 0.0 < MIN_DETECTION_SCORE <= 1.0:
    raise RuntimeError("FACE_SERVICE_MIN_DETECTION_SCORE must be between 0 and 1")


class FaceEngine(Protocol):
    def embeddings(self, image: np.ndarray) -> list[np.ndarray]: ...


class ModelUnavailable(RuntimeError):
    pass


class DuplicateFaceConflict(RuntimeError):
    pass


class EnrollmentConflict(RuntimeError):
    pass


class ProfileOwnerMismatch(RuntimeError):
    pass


class RequestTooLarge(Exception):
    pass


class RequestSizeLimitMiddleware:
    def __init__(self, app: ASGIApp, limit_bytes: int):
        self.app = app
        self.limit_bytes = limit_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        headers = dict(scope.get("headers", []))
        content_length = headers.get(b"content-length")
        if content_length:
            try:
                declared_size = int(content_length)
            except ValueError:
                await self._reject(send, 400, "INVALID_REQUEST")
                return
            if declared_size < 0:
                await self._reject(send, 400, "INVALID_REQUEST")
                return
            if declared_size > self.limit_bytes:
                await self._reject(send, 413, "REQUEST_TOO_LARGE")
                return

        received_size = 0

        async def limited_receive() -> Message:
            nonlocal received_size
            message = await receive()
            if message["type"] == "http.request":
                received_size += len(message.get("body", b""))
                if received_size > self.limit_bytes:
                    raise RequestTooLarge()
            return message

        try:
            await self.app(scope, limited_receive, send)
        except RequestTooLarge:
            await self._reject(send, 413, "REQUEST_TOO_LARGE")

    @staticmethod
    async def _reject(send: Send, status_code: int, code: str):
        body = json.dumps({"detail": {"code": code}}).encode("utf-8")
        await send({
            "type": "http.response.start",
            "status": status_code,
            "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())],
        })
        await send({"type": "http.response.body", "body": body})


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class EnrollRequest(StrictModel):
    employee_id: int = Field(gt=0)
    user_id: int = Field(gt=0)
    frames: list[str] = Field(min_length=FRAME_COUNT, max_length=FRAME_COUNT)
    consent: StrictBool
    enrolled_by: str = Field(min_length=1, max_length=254)


class VerifyRequest(StrictModel):
    employee_id: int = Field(gt=0)
    user_id: int = Field(gt=0)
    frames: list[str] = Field(min_length=FRAME_COUNT, max_length=FRAME_COUNT)


class DecisionRequest(StrictModel):
    status: Literal["approved", "rejected"]
    decided_by: str = Field(min_length=1, max_length=254)
    decided_role: Literal["hr", "admin"]
    reason: str = Field(default="", max_length=1000)


def _encryption_key() -> bytes:
    value = os.getenv("FACE_SERVICE_ENCRYPTION_KEY", "")
    try:
        key = bytes.fromhex(value)
    except ValueError as exc:
        raise RuntimeError("FACE_SERVICE_ENCRYPTION_KEY must be 64 hexadecimal characters") from exc
    if len(key) != 32:
        raise RuntimeError("FACE_SERVICE_ENCRYPTION_KEY must be 64 hexadecimal characters")
    return key


def _internal_token() -> str:
    token = os.getenv("INTERNAL_SERVICE_TOKEN", "")
    if len(token.encode("utf-8")) < 32:
        raise RuntimeError("INTERNAL_SERVICE_TOKEN must contain at least 32 bytes")
    return token


def _load_local_engine() -> FaceEngine:
    model_dir = MODEL_ROOT / "models" / MODEL_NAME
    if not model_dir.is_dir() or not any(model_dir.glob("*.onnx")):
        raise ModelUnavailable(f"InsightFace ONNX model pack is missing from {model_dir}")
    try:
        from insightface.app import FaceAnalysis
    except ImportError as exc:
        raise ModelUnavailable("InsightFace runtime is not installed") from exc

    analysis = FaceAnalysis(
        name=MODEL_NAME,
        root=str(MODEL_ROOT),
        allowed_modules=["detection", "recognition"],
        providers=["CPUExecutionProvider"],
    )
    tasks = {getattr(model, "taskname", "") for model in analysis.models.values()}
    if "detection" not in tasks or "recognition" not in tasks:
        raise ModelUnavailable("Model pack must include ONNX detection and recognition models")
    analysis.prepare(ctx_id=-1, det_size=(640, 640))

    class InsightFaceEngine:
        def embeddings(self, image: np.ndarray) -> list[np.ndarray]:
            faces = analysis.get(image)
            result = []
            for face in faces:
                if float(getattr(face, "det_score", 0.0)) < MIN_DETECTION_SCORE:
                    continue
                bbox = np.asarray(getattr(face, "bbox", []), dtype=np.float32)
                if bbox.shape != (4,) or min(bbox[2] - bbox[0], bbox[3] - bbox[1]) < MIN_FACE_SIZE:
                    continue
                embedding = np.asarray(getattr(face, "embedding", []), dtype=np.float32).reshape(-1)
                if embedding.size != 512 or not np.isfinite(embedding).all():
                    continue
                norm = float(np.linalg.norm(embedding))
                if norm <= 1e-8:
                    continue
                result.append(embedding / norm)
            return result

    return InsightFaceEngine()


def _decode_frame(value: str) -> tuple[np.ndarray, bytes]:
    match = re.fullmatch(r"data:image/jpeg;base64,([A-Za-z0-9+/]+={0,2})", value)
    if not match:
        raise ValueError("Invalid frame")
    try:
        encoded = base64.b64decode(match.group(1), validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("Invalid frame") from exc
    if len(encoded) < 100 or len(encoded) > MAX_FRAME_BYTES or not encoded.startswith(b"\xff\xd8"):
        raise ValueError("Invalid frame")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(encoded)) as image:
                if image.format != "JPEG" or image.width < MIN_FACE_SIZE or image.height < MIN_FACE_SIZE:
                    raise ValueError("Invalid frame")
                if image.width > MAX_IMAGE_DIMENSION or image.height > MAX_IMAGE_DIMENSION:
                    raise ValueError("Invalid frame")
                image.load()
                rgb = np.asarray(image.convert("RGB"), dtype=np.uint8)
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError, Image.DecompressionBombWarning) as exc:
        raise ValueError("Invalid frame") from exc
    return rgb[:, :, ::-1].copy(), encoded


def _cosine(left: np.ndarray, right: np.ndarray) -> float:
    left_norm = float(np.linalg.norm(left))
    right_norm = float(np.linalg.norm(right))
    if left_norm <= 1e-8 or right_norm <= 1e-8:
        return -1.0
    return float(np.dot(left, right) / (left_norm * right_norm))


def _template_centroid(embeddings: list[np.ndarray]) -> np.ndarray:
    vectors = [np.asarray(embedding, dtype=np.float32).reshape(-1) for embedding in embeddings]
    if not vectors or any(vector.size != 512 or not np.isfinite(vector).all() for vector in vectors):
        raise ValueError("Invalid server-generated template")
    center = np.mean(np.stack(vectors), axis=0)
    norm = float(np.linalg.norm(center))
    if norm <= 1e-8:
        raise ValueError("Invalid server-generated template")
    return center / norm


def _consistent_person(embeddings: list[np.ndarray]) -> bool:
    for left_index, left in enumerate(embeddings):
        for right in embeddings[left_index + 1:]:
            if _cosine(left, right) < FRAME_CONSISTENCY_THRESHOLD:
                return False
    return True


class FaceStore:
    def __init__(self, path: Path, key: bytes):
        self.path = path
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.aes = AESGCM(key)
        self.lock = threading.Lock()
        with closing(self._connect()) as connection:
            connection.executescript("""
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS face_profiles (
                    employee_id INTEGER PRIMARY KEY,
                    user_id INTEGER NOT NULL,
                    status TEXT NOT NULL,
                    approved_template_cipher BLOB,
                    pending_template_cipher BLOB,
                    pending_image_cipher BLOB,
                    version INTEGER NOT NULL DEFAULT 1,
                    enrolled_by TEXT NOT NULL,
                    enrolled_at TEXT NOT NULL,
                    decided_by TEXT,
                    decided_at TEXT,
                    consented_at TEXT NOT NULL,
                    consent_text TEXT NOT NULL,
                    expires_at INTEGER,
                    rejection_reason TEXT NOT NULL DEFAULT '',
                    reenroll_allowed INTEGER NOT NULL DEFAULT 0
                );
                CREATE INDEX IF NOT EXISTS idx_face_profiles_status ON face_profiles(status, enrolled_at);
                CREATE TABLE IF NOT EXISTS verify_attempts (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL,
                    started_at INTEGER NOT NULL,
                    outcome TEXT NOT NULL CHECK(outcome IN ('pending','failed','success','ignored'))
                );
                CREATE INDEX IF NOT EXISTS idx_verify_attempts_user_time
                    ON verify_attempts(user_id, started_at);
            """)
            profile_columns = {
                row["name"] for row in connection.execute("PRAGMA table_info(face_profiles)").fetchall()
            }
            if "reenroll_allowed" not in profile_columns:
                connection.execute(
                    "ALTER TABLE face_profiles ADD COLUMN reenroll_allowed INTEGER NOT NULL DEFAULT 0"
                )

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.path, timeout=5, isolation_level=None)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA busy_timeout=5000")
        return connection

    def _encrypt(self, employee_id: int, purpose: str, value: bytes) -> bytes:
        nonce = os.urandom(12)
        aad = f"{employee_id}:{purpose}:v1".encode()
        return nonce + self.aes.encrypt(nonce, value, aad)

    def _decrypt(self, employee_id: int, purpose: str, value: bytes) -> bytes:
        nonce, encrypted = value[:12], value[12:]
        aad = f"{employee_id}:{purpose}:v1".encode()
        return self.aes.decrypt(nonce, encrypted, aad)

    def _decode_template(self, employee_id: int, encrypted: bytes) -> list[np.ndarray]:
        raw = self._decrypt(employee_id, "template", encrypted)
        values = json.loads(raw.decode("utf-8"))
        vectors = [np.asarray(value, dtype=np.float32).reshape(-1) for value in values]
        if not vectors or any(vector.size != 512 or not np.isfinite(vector).all() for vector in vectors):
            raise ValueError("Stored face template is invalid")
        return vectors

    def _has_duplicate(
        self,
        connection: sqlite3.Connection,
        employee_id: int,
        candidate: np.ndarray,
    ) -> bool:
        rows = connection.execute(
            """
            SELECT employee_id,approved_template_cipher,pending_template_cipher
            FROM face_profiles
            WHERE employee_id != ?
              AND (approved_template_cipher IS NOT NULL OR pending_template_cipher IS NOT NULL)
            """,
            (employee_id,),
        ).fetchall()
        for row in rows:
            stored_employee_id = int(row["employee_id"])
            for encrypted in (row["approved_template_cipher"], row["pending_template_cipher"]):
                if encrypted is None:
                    continue
                existing = _template_centroid(self._decode_template(stored_employee_id, encrypted))
                if _cosine(candidate, existing) >= DUPLICATE_THRESHOLD:
                    return True
        return False

    def begin_verify_attempt(self, user_id: int) -> int | None:
        now = int(time.time())
        cutoff = now - VERIFY_FAILURE_WINDOW_SECONDS
        with self.lock, closing(self._connect()) as connection:
            connection.execute("BEGIN IMMEDIATE")
            try:
                connection.execute("DELETE FROM verify_attempts WHERE started_at <= ?", (cutoff,))
                row = connection.execute(
                    """
                    SELECT COUNT(*) AS attempt_count FROM verify_attempts
                    WHERE user_id=? AND outcome IN ('pending','failed')
                    """,
                    (user_id,),
                ).fetchone()
                if int(row["attempt_count"]) >= VERIFY_FAILURE_LIMIT:
                    connection.execute("COMMIT")
                    return None
                cursor = connection.execute(
                    "INSERT INTO verify_attempts(user_id,started_at,outcome) VALUES(?,?,'pending')",
                    (user_id, now),
                )
                attempt_id = int(cursor.lastrowid)
                connection.execute("COMMIT")
                return attempt_id
            except Exception:
                if connection.in_transaction:
                    connection.execute("ROLLBACK")
                raise

    def finish_verify_attempt(self, attempt_id: int, outcome: str):
        if outcome not in ("failed", "success", "ignored"):
            raise ValueError("Invalid verification attempt outcome")
        with closing(self._connect()) as connection:
            connection.execute(
                "UPDATE verify_attempts SET outcome=? WHERE id=? AND outcome='pending'",
                (outcome, attempt_id),
            )

    def save_pending(self, employee_id: int, user_id: int, vectors: list[np.ndarray], image: bytes, enrolled_by: str):
        self.cleanup_expired()
        template = _template_centroid(vectors)
        vectors_blob = json.dumps([template.astype(float).tolist()], separators=(",", ":")).encode()
        now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        now_ms = int(time.time() * 1000)
        expires_at = now_ms + REVIEW_EXPIRY_DAYS * 24 * 60 * 60 * 1000
        consent_text = "Tôi đồng ý để hệ thống xử lý dữ liệu khuôn mặt nhằm xác minh chấm công."
        with closing(self._connect()) as connection:
            connection.execute("BEGIN IMMEDIATE")
            existing = connection.execute(
                "SELECT user_id,status,approved_template_cipher,reenroll_allowed FROM face_profiles WHERE employee_id=?",
                (employee_id,),
            ).fetchone()
            if existing and int(existing["user_id"]) != user_id:
                connection.execute("ROLLBACK")
                raise ProfileOwnerMismatch("Face profile owner mismatch")
            if existing and existing["status"] in ("pending", "re_enroll_pending"):
                connection.execute("ROLLBACK")
                raise EnrollmentConflict("A face review is already pending")
            if existing and existing["approved_template_cipher"] and not existing["reenroll_allowed"]:
                connection.execute("ROLLBACK")
                raise EnrollmentConflict("HR approval is required before re-enrollment")
            try:
                if self._has_duplicate(connection, employee_id, template):
                    raise DuplicateFaceConflict("Face template matches another account")
                connection.execute("""
                INSERT INTO face_profiles(
                    employee_id,user_id,status,pending_template_cipher,pending_image_cipher,
                    version,enrolled_by,enrolled_at,consented_at,consent_text,expires_at,rejection_reason
                ) VALUES(?,?,'pending',?,?,1,?,?,?,?,?, '')
                ON CONFLICT(employee_id) DO UPDATE SET
                    user_id=excluded.user_id,
                    status=CASE WHEN face_profiles.approved_template_cipher IS NULL THEN 'pending' ELSE 're_enroll_pending' END,
                    pending_template_cipher=excluded.pending_template_cipher,
                    pending_image_cipher=excluded.pending_image_cipher,
                    version=face_profiles.version+1,
                    enrolled_by=excluded.enrolled_by,
                    enrolled_at=excluded.enrolled_at,
                    consented_at=excluded.consented_at,
                    consent_text=excluded.consent_text,
                    expires_at=excluded.expires_at,
                    rejection_reason='',
                    reenroll_allowed=0
                """, (
                    employee_id,
                    user_id,
                    self._encrypt(employee_id, "template", vectors_blob),
                    self._encrypt(employee_id, "pending-image", image),
                    enrolled_by,
                    now,
                    now,
                    consent_text,
                    expires_at,
                ))
                connection.execute("COMMIT")
            except Exception:
                connection.execute("ROLLBACK")
                raise

    def profile(self, employee_id: int, user_id: int | None = None) -> dict | None:
        self.cleanup_expired()
        with closing(self._connect()) as connection:
            row = connection.execute(
                """
                SELECT employee_id,user_id,status,version,enrolled_by,enrolled_at,decided_by,decided_at,
                    consented_at,expires_at,rejection_reason,reenroll_allowed,pending_image_cipher
                FROM face_profiles WHERE employee_id=?
                """,
                (employee_id,),
            ).fetchone()
            if not row or (user_id is not None and int(row["user_id"]) != user_id):
                return None
            profile = dict(row)
            profile["reenroll_allowed"] = bool(profile["reenroll_allowed"])
            profile["has_pending_image"] = bool(profile.pop("pending_image_cipher"))
            return profile

    def profiles(self) -> list[dict]:
        self.cleanup_expired()
        with closing(self._connect()) as connection:
            rows = connection.execute(
                """
                SELECT employee_id,user_id,status,version,enrolled_by,enrolled_at,decided_by,decided_at,
                    consented_at,expires_at,rejection_reason,reenroll_allowed,pending_image_cipher
                FROM face_profiles ORDER BY enrolled_at DESC
                """
            ).fetchall()
            profiles = []
            for row in rows:
                profile = dict(row)
                profile["reenroll_allowed"] = bool(profile["reenroll_allowed"])
                profile["has_pending_image"] = bool(profile.pop("pending_image_cipher"))
                profiles.append(profile)
            return profiles

    def request_reenrollment(self, employee_id: int, user_id: int, reason: str) -> bool:
        self.cleanup_expired()
        expires_at = int(time.time() * 1000) + REVIEW_EXPIRY_DAYS * 24 * 60 * 60 * 1000
        now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        with closing(self._connect()) as connection:
            cursor = connection.execute(
                """
                UPDATE face_profiles SET status='re_enroll_pending',rejection_reason=?,
                    enrolled_at=?,expires_at=?,reenroll_allowed=0
                WHERE employee_id=? AND user_id=? AND status='approved'
                    AND approved_template_cipher IS NOT NULL
                """,
                (reason, now, expires_at, employee_id, user_id),
            )
            return cursor.rowcount == 1

    def reopen_reenrollment(self, employee_id: int) -> bool:
        self.cleanup_expired()
        with closing(self._connect()) as connection:
            cursor = connection.execute(
                """
                UPDATE face_profiles SET status='approved',rejection_reason='',
                    expires_at=NULL,reenroll_allowed=1
                WHERE employee_id=? AND status='re_enroll_pending'
                    AND pending_template_cipher IS NULL AND approved_template_cipher IS NOT NULL
                """,
                (employee_id,),
            )
            return cursor.rowcount == 1

    def cleanup_expired(self):
        now_ms = int(time.time() * 1000)
        with closing(self._connect()) as connection:
            connection.execute("BEGIN IMMEDIATE")
            connection.execute("""
                UPDATE face_profiles
                SET pending_template_cipher=NULL,pending_image_cipher=NULL,
                    status='approved',expires_at=NULL
                WHERE status='re_enroll_pending' AND expires_at IS NOT NULL AND expires_at < ?
            """, (now_ms,))
            connection.execute("""
                DELETE FROM face_profiles
                WHERE status='pending' AND expires_at IS NOT NULL AND expires_at < ?
            """, (now_ms,))
            connection.execute("COMMIT")

    def pending_profiles(self) -> list[dict]:
        self.cleanup_expired()
        with closing(self._connect()) as connection:
            rows = connection.execute("""
                SELECT employee_id,user_id,status,version,enrolled_by,enrolled_at,consented_at,expires_at,rejection_reason
                FROM face_profiles
                WHERE status IN ('pending','re_enroll_pending')
                ORDER BY enrolled_at
            """).fetchall()
            return [dict(row) for row in rows]

    def pending_image(self, employee_id: int) -> bytes | None:
        self.cleanup_expired()
        with closing(self._connect()) as connection:
            row = connection.execute(
                "SELECT pending_image_cipher FROM face_profiles WHERE employee_id=?",
                (employee_id,),
            ).fetchone()
            if not row or not row["pending_image_cipher"]:
                return None
            return self._decrypt(employee_id, "pending-image", row["pending_image_cipher"])

    def decide(self, employee_id: int, status: str, decided_by: str, reason: str) -> bool:
        self.cleanup_expired()
        now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        with closing(self._connect()) as connection:
            connection.execute("BEGIN IMMEDIATE")
            try:
                row = connection.execute(
                    "SELECT status,pending_template_cipher,approved_template_cipher FROM face_profiles WHERE employee_id=?",
                    (employee_id,),
                ).fetchone()
                if not row:
                    connection.execute("ROLLBACK")
                    return False
                if not row["pending_template_cipher"]:
                    if status == "rejected" and row["status"] == "re_enroll_pending" and row["approved_template_cipher"]:
                        connection.execute("""
                            UPDATE face_profiles SET
                                status='approved',expires_at=NULL,reenroll_allowed=0,rejection_reason='',
                                decided_by=?,decided_at=?
                            WHERE employee_id=?
                        """, (decided_by, now, employee_id))
                        connection.execute("COMMIT")
                        return True
                    connection.execute("ROLLBACK")
                    return False
                if status == "approved":
                    candidate = _template_centroid(
                        self._decode_template(employee_id, row["pending_template_cipher"])
                    )
                    if self._has_duplicate(connection, employee_id, candidate):
                        raise DuplicateFaceConflict("Face template matches another account")
                    connection.execute("""
                        UPDATE face_profiles SET
                            approved_template_cipher=pending_template_cipher,
                            pending_template_cipher=NULL,pending_image_cipher=NULL,
                            status='approved',expires_at=NULL,decided_by=?,decided_at=?,rejection_reason=''
                        WHERE employee_id=?
                    """, (decided_by, now, employee_id))
                else:
                    next_status = "approved" if row["approved_template_cipher"] else "rejected"
                    next_reason = "" if (
                        status == "rejected"
                        and row["status"] == "re_enroll_pending"
                        and row["approved_template_cipher"]
                    ) else reason
                    connection.execute("""
                        UPDATE face_profiles SET
                            pending_template_cipher=NULL,pending_image_cipher=NULL,
                            status=?,expires_at=NULL,decided_by=?,decided_at=?,rejection_reason=?
                        WHERE employee_id=?
                    """, (next_status, decided_by, now, next_reason, employee_id))
                connection.execute("COMMIT")
                return True
            except Exception:
                if connection.in_transaction:
                    connection.execute("ROLLBACK")
                raise

    def approved_templates(self, employee_id: int, user_id: int) -> list[np.ndarray] | None:
        with closing(self._connect()) as connection:
            row = connection.execute("""
                SELECT approved_template_cipher,status,user_id FROM face_profiles WHERE employee_id=?
            """, (employee_id,)).fetchone()
            if not row or int(row["user_id"]) != user_id or not row["approved_template_cipher"]:
                return None
            if row["status"] not in ("approved", "re_enroll_pending"):
                return None
            return self._decode_template(employee_id, row["approved_template_cipher"])


class EngineProvider:
    def __init__(self, engine: FaceEngine | None):
        self._engine = engine
        self._lock = threading.Lock()

    def get(self) -> FaceEngine:
        if self._engine is not None:
            return self._engine
        with self._lock:
            if self._engine is None:
                self._engine = _load_local_engine()
            return self._engine


def create_app(
    *,
    db_path: Path | None = None,
    encryption_key: bytes | None = None,
    internal_token: str | None = None,
    engine: FaceEngine | None = None,
) -> FastAPI:
    key = encryption_key if encryption_key is not None else _encryption_key()
    token = internal_token if internal_token is not None else _internal_token()
    if len(key) != 32 or len(token.encode("utf-8")) < 32:
        raise RuntimeError("Face Service encryption key or internal token is invalid")

    store = FaceStore(db_path or DB_PATH, key)
    engine_provider = EngineProvider(engine)
    application = FastAPI(title="HRM Face Service", docs_url=None, redoc_url=None)
    application.state.store = store
    application.state.engine_provider = engine_provider
    application.add_middleware(RequestSizeLimitMiddleware, limit_bytes=MAX_REQUEST_BYTES)

    async def require_internal_token(
        x_internal_service_token: Annotated[str | None, Header()] = None,
    ):
        if not x_internal_service_token or not hmac.compare_digest(x_internal_service_token, token):
            raise HTTPException(status_code=401, detail={"code": "UNAUTHORIZED"})

    internal = Depends(require_internal_token)

    def extract_one_embedding(frame: str) -> tuple[np.ndarray, bytes]:
        image, encoded = _decode_frame(frame)
        try:
            embeddings = engine_provider.get().embeddings(image)
        except ModelUnavailable as exc:
            raise HTTPException(status_code=503, detail={"code": "FACE_SERVICE_UNAVAILABLE"}) from exc
        except Exception as exc:
            raise HTTPException(status_code=503, detail={"code": "FACE_SERVICE_UNAVAILABLE"}) from exc
        if len(embeddings) != 1:
            raise ValueError("Frame must contain exactly one clear face")
        vector = np.asarray(embeddings[0], dtype=np.float32).reshape(-1)
        if vector.size != 512 or not np.isfinite(vector).all():
            raise ValueError("Invalid server-generated embedding")
        return vector, encoded

    @application.get("/health")
    def health():
        try:
            engine_provider.get()
        except ModelUnavailable:
            return Response(
                content=json.dumps({"status": "not_ready", "service": "face", "reason": "MODEL_UNAVAILABLE"}),
                status_code=503,
                media_type="application/json",
            )
        except Exception:
            return Response(
                content=json.dumps({"status": "not_ready", "service": "face", "reason": "MODEL_UNAVAILABLE"}),
                status_code=503,
                media_type="application/json",
            )
        return {"status": "ok", "service": "face"}

    @application.post("/internal/v1/enroll", dependencies=[internal])
    def enroll(payload: EnrollRequest):
        if payload.consent is not True:
            raise HTTPException(status_code=400, detail={"code": "CONSENT_REQUIRED"})
        vectors: list[np.ndarray] = []
        review_image: bytes | None = None
        try:
            for frame in payload.frames:
                vector, encoded = extract_one_embedding(frame)
                vectors.append(vector)
                if review_image is None:
                    review_image = encoded
            if not _consistent_person(vectors):
                raise ValueError("Frames do not represent a consistent identity")
        except (ValueError, UnidentifiedImageError, OSError) as exc:
            raise HTTPException(status_code=400, detail={"code": "ENROLLMENT_CAPTURE_FAILED"}) from exc
        if review_image is None:
            raise HTTPException(status_code=400, detail={"code": "ENROLLMENT_CAPTURE_FAILED"})
        try:
            store.save_pending(
                payload.employee_id,
                payload.user_id,
                vectors,
                review_image,
                payload.enrolled_by,
            )
        except ProfileOwnerMismatch as exc:
            raise HTTPException(status_code=409, detail={"code": "PROFILE_CONFLICT"}) from exc
        except DuplicateFaceConflict as exc:
            raise HTTPException(status_code=409, detail={"code": "FACE_ALREADY_ENROLLED"}) from exc
        except EnrollmentConflict as exc:
            raise HTTPException(status_code=409, detail={"code": "ENROLLMENT_CONFLICT"}) from exc
        return {"ok": True, "employee_id": payload.employee_id, "status": "pending"}

    @application.get("/internal/v1/health", dependencies=[internal])
    def internal_health():
        return {"status": "ok", "service": "face"}

    @application.get("/internal/v1/enrollments", dependencies=[internal])
    def list_enrollments():
        return store.pending_profiles()

    @application.get("/internal/v1/profiles", dependencies=[internal])
    def list_profiles():
        return store.profiles()

    @application.get("/internal/v1/profiles/{employee_id}", dependencies=[internal])
    def get_profile(employee_id: int):
        profile = store.profile(employee_id)
        if profile is None:
            raise HTTPException(status_code=404, detail={"code": "NOT_FOUND"})
        return profile

    @application.post("/internal/v1/profiles/{employee_id}/re-enroll-request", dependencies=[internal])
    def request_reenrollment(employee_id: int, payload: dict):
        user_id = payload.get("user_id")
        reason = str(payload.get("reason", "")).strip()
        if not isinstance(user_id, int) or user_id < 1:
            raise HTTPException(status_code=400, detail={"code": "INVALID_REQUEST"})
        if not reason:
            raise HTTPException(status_code=400, detail={"code": "REASON_REQUIRED"})
        if not store.request_reenrollment(employee_id, user_id, reason):
            raise HTTPException(status_code=409, detail={"code": "REENROLL_NOT_ALLOWED"})
        return {"ok": True, "status": "re_enroll_pending"}

    @application.put("/internal/v1/profiles/{employee_id}/reopen", dependencies=[internal])
    def reopen_reenrollment(employee_id: int):
        if not store.reopen_reenrollment(employee_id):
            raise HTTPException(status_code=409, detail={"code": "REENROLL_NOT_PENDING"})
        return {"ok": True, "status": "approved", "reenroll_allowed": True}

    @application.get("/internal/v1/enrollments/{employee_id}/image", dependencies=[internal])
    def enrollment_image(employee_id: int):
        image = store.pending_image(employee_id)
        if image is None:
            raise HTTPException(status_code=404, detail={"code": "NOT_FOUND"})
        return {"data_url": "data:image/jpeg;base64," + base64.b64encode(image).decode("ascii")}

    @application.put("/internal/v1/enrollments/{employee_id}/decision", dependencies=[internal])
    def decide_enrollment(employee_id: int, payload: DecisionRequest):
        if payload.status == "rejected" and not payload.reason.strip():
            raise HTTPException(status_code=400, detail={"code": "REJECTION_REASON_REQUIRED"})
        try:
            decided = store.decide(employee_id, payload.status, payload.decided_by, payload.reason.strip())
        except DuplicateFaceConflict as exc:
            raise HTTPException(status_code=409, detail={"code": "FACE_ALREADY_ENROLLED"}) from exc
        if not decided:
            raise HTTPException(status_code=409, detail={"code": "NO_PENDING_ENROLLMENT"})
        return {"ok": True, "status": payload.status}

    @application.post("/internal/v1/verify", dependencies=[internal])
    def verify(payload: VerifyRequest):
        attempt_id = store.begin_verify_attempt(payload.user_id)
        if attempt_id is None:
            raise HTTPException(status_code=429, detail={"code": "FACE_TEMPORARILY_BLOCKED"})

        outcome = "ignored"
        try:
            vectors: list[np.ndarray] = []
            try:
                for frame in payload.frames:
                    vector, _ = extract_one_embedding(frame)
                    vectors.append(vector)
            except (ValueError, UnidentifiedImageError, OSError):
                outcome = "failed"
                return {"verified": False, "code": "FACE_CHECK_FAILED"}
            if not _consistent_person(vectors):
                outcome = "failed"
                return {"verified": False, "code": "FACE_CHECK_FAILED"}
            templates = store.approved_templates(payload.employee_id, payload.user_id)
            if not templates:
                outcome = "failed"
                return {"verified": False, "code": "FACE_CHECK_FAILED"}
            scores = [
                max(_cosine(vector, template) for template in templates)
                for vector in vectors
            ]
            if any(score < MATCH_THRESHOLD for score in scores):
                outcome = "failed"
                return {"verified": False, "code": "FACE_CHECK_FAILED"}
            outcome = "success"
            return {"verified": True, "code": "FACE_VERIFIED"}
        finally:
            store.finish_verify_attempt(attempt_id, outcome)

    return application


app = create_app()
