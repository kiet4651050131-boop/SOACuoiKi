import argparse
import base64
import json
import os
import sys
from pathlib import Path
from urllib.parse import urlsplit

import httpx
from dotenv import load_dotenv

REPO_ROOT = Path(__file__).resolve().parent.parent
load_dotenv(REPO_ROOT / ".env")

MAX_FRAME_BYTES = int(os.getenv("FACE_SERVICE_MAX_FRAME_BYTES", "307200"))
MAX_REQUEST_BYTES = int(os.getenv("FACE_SERVICE_MAX_REQUEST_BYTES", "2097152"))
DEFAULT_BASE_URL = os.getenv("FACE_SERVICE_API_URL", "http://127.0.0.1:3006")


def _positive_id(value: str) -> int:
    try:
        result = int(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError("must be a positive integer") from exc
    if result <= 0:
        raise argparse.ArgumentTypeError("must be a positive integer")
    return result


def _validate_local_base_url(value: str) -> str:
    parsed = urlsplit(value)
    if (
        parsed.scheme != "http"
        or parsed.hostname not in {"localhost", "127.0.0.1", "::1"}
        or parsed.username is not None
        or parsed.password is not None
        or parsed.path not in ("", "/")
        or parsed.query
        or parsed.fragment
    ):
        raise ValueError("API URL must be a plain HTTP loopback URL")
    return value.rstrip("/")


def _read_frames(paths: list[Path]) -> list[str]:
    if len(paths) != 3:
        raise ValueError("Exactly three JPEG image paths are required")
    frames = []
    total_request_bytes = 0
    for path in paths:
        data = path.read_bytes()
        if len(data) < 100 or len(data) > MAX_FRAME_BYTES or not data.startswith(b"\xff\xd8"):
            raise ValueError(f"Image must be a JPEG between 100 bytes and {MAX_FRAME_BYTES} bytes: {path}")
        frame = "data:image/jpeg;base64," + base64.b64encode(data).decode("ascii")
        frames.append(frame)
        total_request_bytes += len(frame.encode("ascii"))
    if total_request_bytes > MAX_REQUEST_BYTES:
        raise ValueError(f"Encoded frames exceed the {MAX_REQUEST_BYTES}-byte request limit")
    return frames


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Send three local JPEG images to the staging Face Service API."
    )
    parser.add_argument("--base-url", default=DEFAULT_BASE_URL)
    commands = parser.add_subparsers(dest="command", required=True)

    for command in ("enroll", "verify"):
        subparser = commands.add_parser(command)
        subparser.add_argument("--employee-id", type=_positive_id, required=True)
        subparser.add_argument("--user-id", type=_positive_id, required=True)
        subparser.add_argument("--images", type=Path, nargs=3, required=True, metavar=("FRAME1.jpg", "FRAME2.jpg", "FRAME3.jpg"))
        if command == "enroll":
            subparser.add_argument("--consent", action="store_true", required=True)
            subparser.add_argument("--enrolled-by", required=True)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    try:
        base_url = _validate_local_base_url(args.base_url)
        frames = _read_frames(args.images)
    except (OSError, ValueError) as exc:
        print(f"Input error: {exc}", file=sys.stderr)
        return 2

    token = os.getenv("INTERNAL_SERVICE_TOKEN", "")
    if len(token.encode("utf-8")) < 32:
        print("INTERNAL_SERVICE_TOKEN must be configured with at least 32 bytes in the local .env.", file=sys.stderr)
        return 2

    payload = {
        "employee_id": args.employee_id,
        "user_id": args.user_id,
        "frames": frames,
    }
    if args.command == "enroll":
        payload.update({
            "consent": True,
            "enrolled_by": args.enrolled_by,
        })
        endpoint = "/internal/v1/enroll"
    else:
        endpoint = "/internal/v1/verify"

    body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    if len(body) > MAX_REQUEST_BYTES:
        print(f"Encoded request exceeds the {MAX_REQUEST_BYTES}-byte request limit.", file=sys.stderr)
        return 2

    try:
        with httpx.Client(timeout=30.0, follow_redirects=False, trust_env=False) as client:
            response = client.post(
                base_url + endpoint,
                headers={
                    "X-Internal-Service-Token": token,
                    "Content-Type": "application/json",
                },
                content=body,
            )
    except httpx.HTTPError as exc:
        print(f"Request failed: {exc}", file=sys.stderr)
        return 1

    print(f"HTTP {response.status_code}")
    try:
        print(json.dumps(response.json(), ensure_ascii=False, indent=2))
    except ValueError:
        print(response.text[:1000])
    return 0 if response.is_success else 1


if __name__ == "__main__":
    raise SystemExit(main())
