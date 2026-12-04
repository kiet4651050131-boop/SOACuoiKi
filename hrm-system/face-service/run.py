import os
import sys
from pathlib import Path

import uvicorn
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent
REPO_ROOT = ROOT.parent
load_dotenv(REPO_ROOT / ".env")
sys.path.insert(0, str(ROOT))

from app import app


if __name__ == "__main__":
    uvicorn.run(
        app,
        host=os.getenv("FACE_SERVICE_HOST", "127.0.0.1"),
        port=int(os.getenv("FACE_SERVICE_PORT", "3006")),
        log_level=os.getenv("FACE_SERVICE_LOG_LEVEL", "info"),
    )
