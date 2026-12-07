import base64
import atexit
import io
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
from fastapi.testclient import TestClient
from PIL import Image

from evaluate_thresholds import pairwise_scores
from try_api import _read_frames, _validate_local_base_url

TOKEN = "test-internal-service-token-for-face"
DEFAULT_TEST_DIR = tempfile.TemporaryDirectory()
atexit.register(DEFAULT_TEST_DIR.cleanup)
os.environ.setdefault("INTERNAL_SERVICE_TOKEN", TOKEN)
os.environ.setdefault("FACE_SERVICE_ENCRYPTION_KEY", "6b" * 32)
os.environ.setdefault(
    "FACE_SERVICE_DB_FILE",
    str(Path(DEFAULT_TEST_DIR.name) / "default-app.db"),
)

from app import MAX_REQUEST_BYTES, ModelUnavailable, create_app


class FakeEngine:
    def embeddings(self, image: np.ndarray) -> list[np.ndarray]:
        marker = int(image[0, 0, 0])
        vector = np.zeros(512, dtype=np.float32)
        vector[marker % 512] = 1.0
        return [vector]


def jpeg_data_url(marker: int = 1) -> str:
    image = Image.new("RGB", (160, 160), (marker, 20, 30))
    output = io.BytesIO()
    image.save(output, format="JPEG", quality=90)
    return "data:image/jpeg;base64," + base64.b64encode(output.getvalue()).decode("ascii")


class FaceServiceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.db_path = Path(self.temp.name) / "face.db"
        self.client = TestClient(create_app(
            db_path=self.db_path,
            encryption_key=b"k" * 32,
            internal_token=TOKEN,
            engine=FakeEngine(),
        ))
        self.headers = {"X-Internal-Service-Token": TOKEN}

    def tearDown(self):
        self.client.close()
        self.temp.cleanup()

    def enroll_and_approve(self, employee_id: int = 10, user_id: int = 20):
        response = self.client.post(
            "/internal/v1/enroll",
            headers=self.headers,
            json={
                "employee_id": employee_id,
                "user_id": user_id,
                "frames": [jpeg_data_url(1)] * 3,
                "consent": True,
                "enrolled_by": "employee@example.test",
            },
        )
        self.assertEqual(response.status_code, 200)
        decision = self.client.put(
            f"/internal/v1/enrollments/{employee_id}/decision",
            headers=self.headers,
            json={
                "status": "approved",
                "decided_by": "hr@example.test",
                "decided_role": "hr",
            },
        )
        self.assertEqual(decision.status_code, 200)

    def test_internal_health_requires_the_shared_service_token(self):
        unauthorized = self.client.get("/internal/v1/health")
        authorized = self.client.get("/internal/v1/health", headers=self.headers)
        self.assertEqual(unauthorized.status_code, 401)
        self.assertEqual(authorized.status_code, 200)
        self.assertEqual(authorized.json(), {"status": "ok", "service": "face"})

    def test_enrollment_calculates_and_persists_server_template_then_hr_approves(self):
        response = self.client.post(
            "/internal/v1/enroll",
            headers=self.headers,
            json={
                "employee_id": 10,
                "user_id": 20,
                "frames": [jpeg_data_url(1)] * 3,
                "consent": True,
                "enrolled_by": "employee@example.test",
            },
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["status"], "pending")
        rows = self.client.get("/internal/v1/enrollments", headers=self.headers).json()
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["employee_id"], 10)
        self.assertNotIn("template", rows[0])

        image = self.client.get("/internal/v1/enrollments/10/image", headers=self.headers)
        self.assertEqual(image.status_code, 200)
        self.assertTrue(image.json()["data_url"].startswith("data:image/jpeg;base64,"))

        decision = self.client.put(
            "/internal/v1/enrollments/10/decision",
            headers=self.headers,
            json={
                "status": "approved",
                "decided_by": "hr@example.test",
                "decided_role": "hr",
            },
        )
        self.assertEqual(decision.status_code, 200)
        self.assertEqual(self.client.get("/internal/v1/enrollments/10/image", headers=self.headers).status_code, 404)

    def test_second_enrollment_waits_for_hr_reopen(self):
        payload = {
            "employee_id": 10,
            "user_id": 20,
            "frames": [jpeg_data_url(1)] * 3,
            "consent": True,
            "enrolled_by": "employee@example.test",
        }
        self.assertEqual(self.client.post("/internal/v1/enroll", headers=self.headers, json=payload).status_code, 200)
        pending_conflict = self.client.post("/internal/v1/enroll", headers=self.headers, json=payload)
        self.assertEqual(pending_conflict.status_code, 409)
        self.assertEqual(pending_conflict.json()["detail"]["code"], "ENROLLMENT_CONFLICT")

    def test_verify_is_one_to_one_and_does_not_return_similarity(self):
        self.enroll_and_approve()
        matched = self.client.post(
            "/internal/v1/verify",
            headers=self.headers,
            json={
                "employee_id": 10,
                "user_id": 20,
                "frames": [jpeg_data_url(1)] * 3,
            },
        )
        self.assertEqual(matched.status_code, 200)
        self.assertEqual(matched.json(), {"verified": True, "code": "FACE_VERIFIED"})

        wrong_user = self.client.post(
            "/internal/v1/verify",
            headers=self.headers,
            json={
                "employee_id": 10,
                "user_id": 21,
                "frames": [jpeg_data_url(1)] * 3,
            },
        )
        self.assertEqual(wrong_user.json(), {"verified": False, "code": "FACE_CHECK_FAILED"})
        wrong_face = self.client.post(
            "/internal/v1/verify",
            headers=self.headers,
            json={
                "employee_id": 10,
                "user_id": 20,
                "frames": [jpeg_data_url(2)] * 3,
            },
        )
        self.assertEqual(wrong_face.json(), {"verified": False, "code": "FACE_CHECK_FAILED"})

    def test_verify_rejects_mixed_identity_frames(self):
        self.enroll_and_approve()
        response = self.client.post(
            "/internal/v1/verify",
            headers=self.headers,
            json={
                "employee_id": 10,
                "user_id": 20,
                "frames": [jpeg_data_url(1), jpeg_data_url(2), jpeg_data_url(1)],
            },
        )
        self.assertEqual(response.json(), {"verified": False, "code": "FACE_CHECK_FAILED"})

    def test_enrollment_cannot_rebind_existing_face_profile_to_another_user(self):
        self.enroll_and_approve()
        response = self.client.post(
            "/internal/v1/enroll",
            headers=self.headers,
            json={
                "employee_id": 10,
                "user_id": 21,
                "frames": [jpeg_data_url(1)] * 3,
                "consent": True,
                "enrolled_by": "other@example.test",
            },
        )
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.json()["detail"]["code"], "PROFILE_CONFLICT")

    def test_rejects_client_supplied_embedding_fields_and_missing_consent(self):
        base = {
            "employee_id": 10,
            "user_id": 20,
            "frames": [jpeg_data_url(1)] * 3,
            "consent": False,
            "enrolled_by": "employee@example.test",
        }
        response = self.client.post("/internal/v1/enroll", headers=self.headers, json=base)
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["detail"]["code"], "CONSENT_REQUIRED")
        base["consent"] = True
        base["descriptor"] = [0.1] * 512
        response = self.client.post("/internal/v1/enroll", headers=self.headers, json=base)
        self.assertEqual(response.status_code, 422)

    def test_requires_internal_authentication(self):
        response = self.client.get("/internal/v1/enrollments")
        self.assertEqual(response.status_code, 401)

    def test_request_body_size_is_limited_before_json_parsing(self):
        response = self.client.post(
            "/internal/v1/enroll",
            headers={**self.headers, "Content-Type": "application/json"},
            content=b"x" * (MAX_REQUEST_BYTES + 1),
        )
        self.assertEqual(response.status_code, 413)
        self.assertEqual(response.json()["detail"]["code"], "REQUEST_TOO_LARGE")

    def test_enrollment_rejects_duplicate_of_pending_and_approved_profiles(self):
        first = self.client.post(
            "/internal/v1/enroll",
            headers=self.headers,
            json={
                "employee_id": 10,
                "user_id": 20,
                "frames": [jpeg_data_url(1)] * 3,
                "consent": True,
                "enrolled_by": "employee@example.test",
            },
        )
        self.assertEqual(first.status_code, 200)
        duplicate_pending = self.client.post(
            "/internal/v1/enroll",
            headers=self.headers,
            json={
                "employee_id": 11,
                "user_id": 21,
                "frames": [jpeg_data_url(1)] * 3,
                "consent": True,
                "enrolled_by": "other@example.test",
            },
        )
        self.assertEqual(duplicate_pending.status_code, 409)
        self.assertEqual(duplicate_pending.json()["detail"]["code"], "FACE_ALREADY_ENROLLED")

        approved = self.client.put(
            "/internal/v1/enrollments/10/decision",
            headers=self.headers,
            json={
                "status": "approved",
                "decided_by": "hr@example.test",
                "decided_role": "hr",
            },
        )
        self.assertEqual(approved.status_code, 200)
        duplicate_approved = self.client.post(
            "/internal/v1/enroll",
            headers=self.headers,
            json={
                "employee_id": 12,
                "user_id": 22,
                "frames": [jpeg_data_url(1)] * 3,
                "consent": True,
                "enrolled_by": "third@example.test",
            },
        )
        self.assertEqual(duplicate_approved.status_code, 409)
        self.assertEqual(duplicate_approved.json()["detail"]["code"], "FACE_ALREADY_ENROLLED")

    def test_hr_cannot_approve_template_that_conflicts_with_another_account(self):
        self.enroll_and_approve()
        store = self.client.app.state.store
        with patch.object(store, "_has_duplicate", return_value=False):
            staged = self.client.post(
                "/internal/v1/enroll",
                headers=self.headers,
                json={
                    "employee_id": 11,
                    "user_id": 21,
                    "frames": [jpeg_data_url(1)] * 3,
                    "consent": True,
                    "enrolled_by": "other@example.test",
                },
            )
        self.assertEqual(staged.status_code, 200)
        decision = self.client.put(
            "/internal/v1/enrollments/11/decision",
            headers=self.headers,
            json={
                "status": "approved",
                "decided_by": "hr@example.test",
                "decided_role": "hr",
            },
        )
        self.assertEqual(decision.status_code, 409)
        self.assertEqual(decision.json()["detail"]["code"], "FACE_ALREADY_ENROLLED")

    def test_failed_attempt_limit_is_account_scoped_persistent_and_expires(self):
        self.enroll_and_approve()
        payload = {
            "employee_id": 10,
            "user_id": 20,
            "frames": [jpeg_data_url(2)] * 3,
        }
        initial_time = 1_700_000_000
        with patch("app.time.time", return_value=initial_time):
            for _ in range(5):
                failed = self.client.post("/internal/v1/verify", headers=self.headers, json=payload)
                self.assertEqual(failed.status_code, 200)
                self.assertEqual(failed.json(), {"verified": False, "code": "FACE_CHECK_FAILED"})
            blocked = self.client.post("/internal/v1/verify", headers=self.headers, json=payload)
            self.assertEqual(blocked.status_code, 429)
            self.assertEqual(blocked.json()["detail"]["code"], "FACE_TEMPORARILY_BLOCKED")

            other_enrollment = self.client.post(
                "/internal/v1/enroll",
                headers=self.headers,
                json={
                    "employee_id": 11,
                    "user_id": 21,
                    "frames": [jpeg_data_url(3)] * 3,
                    "consent": True,
                    "enrolled_by": "other@example.test",
                },
            )
            self.assertEqual(other_enrollment.status_code, 200)
            other_approval = self.client.put(
                "/internal/v1/enrollments/11/decision",
                headers=self.headers,
                json={
                    "status": "approved",
                    "decided_by": "hr@example.test",
                    "decided_role": "hr",
                },
            )
            self.assertEqual(other_approval.status_code, 200)
            other_account = self.client.post(
                "/internal/v1/verify",
                headers=self.headers,
                json={
                    "employee_id": 11,
                    "user_id": 21,
                    "frames": [jpeg_data_url(3)] * 3,
                },
            )
            self.assertEqual(other_account.json(), {"verified": True, "code": "FACE_VERIFIED"})
        restarted_client = TestClient(create_app(
            db_path=self.db_path,
            encryption_key=b"k" * 32,
            internal_token=TOKEN,
            engine=FakeEngine(),
        ))
        with patch("app.time.time", return_value=initial_time + 30):
            persisted_block = restarted_client.post(
                "/internal/v1/verify",
                headers=self.headers,
                json=payload,
            )
        restarted_client.close()
        self.assertEqual(persisted_block.status_code, 429)

        payload["frames"] = [jpeg_data_url(1)] * 3
        with patch("app.time.time", return_value=initial_time + 601):
            after_window = self.client.post("/internal/v1/verify", headers=self.headers, json=payload)
        self.assertEqual(after_window.status_code, 200)
        self.assertEqual(after_window.json(), {"verified": True, "code": "FACE_VERIFIED"})

    def test_verify_rejects_client_supplied_embedding(self):
        response = self.client.post(
            "/internal/v1/verify",
            headers=self.headers,
            json={
                "employee_id": 10,
                "user_id": 20,
                "frames": [jpeg_data_url(1)] * 3,
                "embedding": [0.1] * 512,
            },
        )
        self.assertEqual(response.status_code, 422)

    def test_verify_requires_exactly_three_frames_and_rejects_client_ip(self):
        for frames in ([jpeg_data_url(1)] * 2, [jpeg_data_url(1)] * 4):
            response = self.client.post(
                "/internal/v1/verify",
                headers=self.headers,
                json={"employee_id": 10, "user_id": 20, "frames": frames},
            )
            self.assertEqual(response.status_code, 422)
        with_client_ip = self.client.post(
            "/internal/v1/verify",
            headers=self.headers,
            json={
                "employee_id": 10,
                "user_id": 20,
                "frames": [jpeg_data_url(1)] * 3,
                "client_ip": "192.168.10.20",
            },
        )
        self.assertEqual(with_client_ip.status_code, 422)

    def test_service_fails_closed_when_inference_model_is_unavailable(self):
        app = create_app(
            db_path=Path(self.temp.name) / "missing-model.db",
            encryption_key=b"m" * 32,
            internal_token=TOKEN,
        )
        client = TestClient(app)
        with patch("app._load_local_engine", side_effect=ModelUnavailable("missing model")):
            health = client.get("/health")
            verify = client.post(
                "/internal/v1/verify",
                headers=self.headers,
                json={
                    "employee_id": 10,
                    "user_id": 20,
                    "frames": [jpeg_data_url(1)] * 3,
                },
            )
        client.close()
        self.assertEqual(health.status_code, 503)
        self.assertEqual(verify.status_code, 503)
        self.assertEqual(verify.json()["detail"]["code"], "FACE_SERVICE_UNAVAILABLE")

    def test_offline_evaluator_reports_same_and_different_person_pairs(self):
        samples = {
            "alice": [
                ("a.jpg", np.array([1.0, 0.0], dtype=np.float32)),
                ("b.jpg", np.array([1.0, 0.0], dtype=np.float32)),
            ],
            "bob": [
                ("c.jpg", np.array([0.0, 1.0], dtype=np.float32)),
                ("d.jpg", np.array([0.0, 1.0], dtype=np.float32)),
            ],
        }
        scores = pairwise_scores(samples)
        same = [score[-1] for score in scores if score[0] == "same"]
        different = [score[-1] for score in scores if score[0] == "different"]
        self.assertEqual(len(same), 2)
        self.assertTrue(all(score > 0.99 for score in same))
        self.assertEqual(len(different), 4)
        self.assertTrue(all(abs(score) < 1e-6 for score in different))

    def test_api_test_helper_only_allows_loopback_urls(self):
        self.assertEqual(_validate_local_base_url("http://127.0.0.1:3006/"), "http://127.0.0.1:3006")
        for url in ("https://127.0.0.1:3006", "http://example.com:3006", "http://127.0.0.1:3006/path"):
            with self.subTest(url=url), self.assertRaises(ValueError):
                _validate_local_base_url(url)

    def test_api_test_helper_encodes_exactly_three_local_jpegs(self):
        image_paths = []
        for index in range(3):
            image_path = Path(self.temp.name) / f"camera-{index}.jpg"
            image_path.write_bytes(base64.b64decode(jpeg_data_url(index + 1).split(",", 1)[1]))
            image_paths.append(image_path)
        frames = _read_frames(image_paths)
        self.assertEqual(len(frames), 3)
        self.assertTrue(all(frame.startswith("data:image/jpeg;base64,") for frame in frames))
        with self.assertRaises(ValueError):
            _read_frames(image_paths[:2])

    def test_hr_rejection_requires_reason_and_destroys_pending_review_image(self):
        self.enroll_and_approve()
        request = self.client.post(
            "/internal/v1/profiles/10/re-enroll-request",
            headers=self.headers,
            json={"user_id": 20, "reason": "Update approved face template"},
        )
        self.assertEqual(request.status_code, 200)
        reopened = self.client.put("/internal/v1/profiles/10/reopen", headers=self.headers)
        self.assertEqual(reopened.status_code, 200)
        enrolled = self.client.post(
            "/internal/v1/enroll",
            headers=self.headers,
            json={
                "employee_id": 10,
                "user_id": 20,
                "frames": [jpeg_data_url(1)] * 3,
                "consent": True,
                "enrolled_by": "employee@example.test",
            },
        )
        self.assertEqual(enrolled.status_code, 200)
        rejected = self.client.put(
            "/internal/v1/enrollments/10/decision",
            headers=self.headers,
            json={
                "status": "rejected",
                "decided_by": "hr@example.test",
                "decided_role": "hr",
                "reason": "",
            },
        )
        self.assertEqual(rejected.status_code, 400)
        rejected = self.client.put(
            "/internal/v1/enrollments/10/decision",
            headers=self.headers,
            json={
                "status": "rejected",
                "decided_by": "hr@example.test",
                "decided_role": "hr",
                "reason": "HR xác minh không đúng người",
            },
        )
        self.assertEqual(rejected.status_code, 200)
        self.assertEqual(self.client.get("/internal/v1/enrollments/10/image", headers=self.headers).status_code, 404)


if __name__ == "__main__":
    unittest.main()
