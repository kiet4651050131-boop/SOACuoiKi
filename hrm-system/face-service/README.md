# HRM Face Service — Web cutover

This service calculates face embeddings on the server and performs 1:1 verification against the signed-in employee's approved template. The Core API is the only web-facing caller. It does not implement active liveness; that remains a separate follow-up.

## Requirements

- Python 3.11
- The pinned `insightface==0.7.3` package and its ONNX Runtime dependencies.
- A locally provisioned InsightFace ONNX model pack with detection and recognition models under `models/<FACE_SERVICE_MODEL_NAME>/`.
- A model whose license permits the intended deployment. The service does not download weights automatically.
- A 32-byte encryption key encoded as 64 hex characters and an internal service token of at least 32 bytes.
- The `insightface` Python package compiles a native extension on Windows; install Microsoft C++ Build Tools 14+ before installing the full requirements. On Linux, provide a C/C++ toolchain in the build stage.

Use a locally provisioned ONNX model pack; the service refuses readiness when the pack is absent and does not download weights.

## Install InsightFace and the model

The project pins InsightFace and ONNX Runtime in `requirements.txt`; install them into the Face Service virtual environment, not the global Python installation:

```powershell
py -3.11 -m venv face-service\.venv
face-service\.venv\Scripts\python.exe -m pip install -r face-service\requirements.txt
face-service\.venv\Scripts\python.exe -c "import insightface, onnxruntime; print(insightface.__version__, onnxruntime.__version__)"
```

For a compatible starter pack, use **`buffalo_l`** from the [official InsightFace Model Zoo guide](https://github.com/deepinsight/insightface/blob/master/python-package/docs/model_zoo.md); the guide links its official [buffalo_l model archive](https://drive.google.com/file/d/1qXsQJ8ZT42_xSmWIYy85IcidpiZudOCB/view?usp=sharing). Its standard pack contains:

- `det_10g.onnx` — SCRFD face detector.
- `w600k_r50.onnx` — ResNet50 face recognizer.

The service needs a detector and a recognizer; the loader checks their InsightFace task types. Keep the model files together in the pack directory. The standard pack may also contain alignment/attribute models, which this service does not load. Download the pack only from the official source linked above, extract it so the files are directly inside `face-service\models\buffalo_l\` (not nested an extra directory), and retain any license/notice supplied with the archive. Do not commit the weights; `face-service/models/` is git-ignored.

The InsightFace **Python library code is MIT-licensed, but its distributed pretrained model weights are restricted to non-commercial research purposes** according to the official Model Zoo guide. A business attendance deployment must not use `buffalo_l` unless the organization has confirmed it has the required commercial permission. For commercial use, obtain a suitable written license or provide your own compatible licensed ONNX detector and recognizer. This project does not grant model rights.

Configure the repository `.env` (copy `.env.example` first) with at least:

```env
FACE_SERVICE_HOST=127.0.0.1
FACE_SERVICE_PORT=3006
FACE_SERVICE_API_URL=http://127.0.0.1:3006
FACE_SERVICE_MODEL_ROOT=./face-service
FACE_SERVICE_MODEL_NAME=buffalo_l
FACE_SERVICE_ENCRYPTION_KEY=<64 hex characters>
INTERNAL_SERVICE_TOKEN=<at least 32 bytes>
```

With these paths, the expected files are:

```text
face-service\models\buffalo_l\det_10g.onnx
face-service\models\buffalo_l\w600k_r50.onnx
```

Keep the API bound to loopback for this local test. Once configured, start the service and check `http://127.0.0.1:3006/health`; it must report `200` before using the real model. Missing/incomplete model packs fail readiness instead of accepting a match.

## Local setup

From the repository root on Windows:

```powershell
py -3.11 -m venv face-service\.venv
face-service\.venv\Scripts\python.exe -m pip install -r face-service\requirements.txt
```

Set these variables in the process environment or the repository `.env`:

```env
FACE_SERVICE_HOST=127.0.0.1
FACE_SERVICE_PORT=3006
FACE_SERVICE_API_URL=http://127.0.0.1:3006
FACE_SERVICE_DATA_DIR=./data/face-service
FACE_SERVICE_MODEL_ROOT=./face-service
FACE_SERVICE_MODEL_NAME=<local-approved-model-pack>
FACE_SERVICE_ENCRYPTION_KEY=<64-hex-character-key>
INTERNAL_SERVICE_TOKEN=<same internal service token used by Core>
FACE_SERVICE_MATCH_THRESHOLD=0.60
FACE_SERVICE_DUPLICATE_THRESHOLD=0.60
FACE_SERVICE_FRAME_CONSISTENCY_THRESHOLD=0.75
FACE_SERVICE_MAX_FRAME_BYTES=307200
FACE_SERVICE_MAX_REQUEST_BYTES=2097152
FACE_SERVICE_VERIFY_FAILURE_LIMIT=5
FACE_SERVICE_VERIFY_FAILURE_WINDOW_SECONDS=600
```

Start it with:

```powershell
face-service\.venv\Scripts\python.exe face-service\run.py
```

If the ONNX pack or encryption key is unavailable, the service is not ready and does not return a successful verification.

## Internal API

All `/internal/v1/*` endpoints require `X-Internal-Service-Token`. The service should only bind to loopback or a private network.

- `POST /internal/v1/enroll`: accepts exactly 3 JPEG data URLs and consent; the service detects one face per frame, creates one normalized template, and rejects matches against approved or pending templates belonging to other accounts. It does not accept a client descriptor.
- `GET /internal/v1/enrollments`: returns pending review metadata, never vectors.
- `GET /internal/v1/enrollments/{employee_id}/image`: returns the temporary encrypted-at-rest review image to the trusted Core service.
- `PUT /internal/v1/enrollments/{employee_id}/decision`: HR/Admin approval or rejection. Duplicate checking is repeated before approval; a conflicting template cannot be approved. The pending image is erased when decided.
- `POST /internal/v1/verify`: accepts exactly 3 frames; calculates each embedding server-side, requires all frames to be mutually consistent and each frame to meet the 1:1 match threshold against that employee's approved template. The response contains only `verified` and a generic result code.

Raw verification frames are processed in memory and are not written to the database or logs. Enrollment review images are encrypted at rest while pending and erased on decision. `FACE_SERVICE_MATCH_THRESHOLD` and `FACE_SERVICE_DUPLICATE_THRESHOLD` are separate cosine thresholds; `>=` is considered a match/duplicate. Both defaults (`0.60`) are starting values and are not accuracy guarantees.

Verification failures are stored in the Face Service database by account. By default, five failed attempts within a rolling 600-second window cause subsequent requests for that account to receive `FACE_TEMPORARILY_BLOCKED` until enough failures expire. In-progress requests are counted atomically to prevent concurrent requests bypassing the limit. Model/service errors are not counted as failed face attempts. The failure count and window are configurable with `FACE_SERVICE_VERIFY_FAILURE_LIMIT` and `FACE_SERVICE_VERIFY_FAILURE_WINDOW_SECONDS`.

The request body is capped at 2 MiB by default, individual frames at 300 KiB, and enrollment/verification accept exactly three frames. The verification endpoint no longer uses IP-based limits.

## Local API image tester

`try_api.py` sends exactly three local JPEGs to the staging `enroll` or `verify` endpoint. It only permits HTTP loopback URLs, reads `INTERNAL_SERVICE_TOKEN` from the local `.env`, never prints the token, and does not upload images anywhere other than the local Face Service.

Enrollment example:

```powershell
face-service\.venv\Scripts\python.exe face-service\try_api.py enroll `
  --employee-id 101 --user-id 201 --enrolled-by "demo-employee" --consent `
  --images .\camera-test\frame1.jpg .\camera-test\frame2.jpg .\camera-test\frame3.jpg
```

Enrollment creates a **pending** sample. HR/Admin must approve it through the existing decision flow before verification will pass; the tester does not bypass HR approval. After approval, verify with three new or captured frames:

```powershell
face-service\.venv\Scripts\python.exe face-service\try_api.py verify `
  --employee-id 101 --user-id 201 `
  --images .\camera-test\check1.jpg .\camera-test\check2.jpg .\camera-test\check3.jpg
```

Use demo IDs only. The internal API fields are for a trusted local Core caller; this helper is not a public client and does not establish the signed-in user's identity. Keep `.env` and the internal token private.

## Offline threshold evaluation

The offline script uses the configured local ONNX model and does not expose an API or upload images. Arrange at least two images per person under separate directories:

```text
face-samples/
  employee-001/
    front.jpg
    side.jpg
  employee-002/
    front.jpg
    side.jpg
```

Run it from the repository root; the CSV pair scores go to stdout and the configured thresholds/count summary go to stderr:

```powershell
face-service\.venv\Scripts\python.exe face-service\evaluate_thresholds.py .\face-samples
```

Each `same` row is a pair from one person's directory; each `different` row is a cross-directory pair. Review these distributions to choose `FACE_SERVICE_MATCH_THRESHOLD` and `FACE_SERVICE_DUPLICATE_THRESHOLD` independently. The script does not automatically change configuration or calculate a security guarantee. Use consented, representative images captured with the intended camera and conditions.

For the upcoming left/right-turn check-in flow, add several angled images to the **same person's** directory, using names such as `neutral_01.jpg`, `left_01.jpg`, `left_02.jpg`, `right_01.jpg`, and `right_02.jpg`. The evaluator reports every within-person cross-pose pair as `same`, so inspect whether those scores fall below the current `FACE_SERVICE_FRAME_CONSISTENCY_THRESHOLD=0.75`. This highlights that 0.75 may be too strict for head-turn frames; do not lower it based on a single person's images. Include multiple consenting people and repeatable camera conditions before choosing a value.

## Phase 1a limits

- No active liveness challenge yet. Enrollment will not use liveness. The later check-in-only phase is planned to randomly request a left or right head turn and estimate direction from nose position relative to the eye line/span in the five face landmarks; it will not include an open-mouth challenge.
- This service does not issue the final Attendance proof; the Core API owns challenge validation and proof issuance.
- Existing production profiles are not migrated. Demo accounts must re-enroll through the server flow and HR must approve them. A missing approved template fails verification; there is no fallback to the legacy vector flow after cutover.
- Old models/templates cannot be compared safely when their model or preprocessing differs. Do not lower thresholds to make legacy templates match.
- A server-side image model cannot prove that uploaded frames came directly from a physical camera. Before active liveness, a static image or replayed video may still be accepted if its face matches.
- Threshold defaults are configurable starting points, not calibrated security guarantees. Run the offline evaluator and authorized camera checks before enabling the flow.
- Office-IP enforcement, device binding, anomaly flags, single-use Attendance proofs, and load/latency measurement are deferred.

## Tests

With dependencies installed:

```powershell
face-service\.venv\Scripts\python.exe -m unittest discover -s face-service -p test_*.py
```

The tests inject a fake inference engine to exercise API, encryption, consent, HR approval, duplicate rejection, 1:1 account binding, mixed-frame rejection, persistent account lockout, request limits, and authentication. They do not measure real-model accuracy or FAR/FRR.
