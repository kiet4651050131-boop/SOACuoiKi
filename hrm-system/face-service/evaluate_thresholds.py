import argparse
import csv
import itertools
import os
import sys
from pathlib import Path

import cv2
import numpy as np
from dotenv import load_dotenv

REPO_ROOT = Path(__file__).resolve().parent.parent
load_dotenv(REPO_ROOT / ".env")


def _configured_path(value: str) -> Path:
    path = Path(value)
    return path if path.is_absolute() else REPO_ROOT / path


def _normalize(vector: np.ndarray) -> np.ndarray:
    result = np.asarray(vector, dtype=np.float32).reshape(-1)
    if result.size != 512 or not np.isfinite(result).all():
        raise ValueError("Model returned an invalid embedding")
    norm = float(np.linalg.norm(result))
    if norm <= 1e-8:
        raise ValueError("Model returned a zero embedding")
    return result / norm


def _cosine(left: np.ndarray, right: np.ndarray) -> float:
    return float(np.dot(left, right) / (np.linalg.norm(left) * np.linalg.norm(right)))


def pairwise_scores(
    samples: dict[str, list[tuple[str, np.ndarray]]],
) -> list[tuple[str, str, str, str, str, float]]:
    """Put neutral, left_*, right_* photos in each person's folder; pairs gauge whether 0.75 is too strict."""
    scores = []
    people = sorted(samples)
    for person in people:
        images = sorted(samples[person], key=lambda sample: sample[0])
        for left, right in itertools.combinations(images, 2):
            scores.append(("same", person, left[0], person, right[0], _cosine(left[1], right[1])))
    for left_index, left_person in enumerate(people):
        for right_person in people[left_index + 1:]:
            for left, right in itertools.product(
                sorted(samples[left_person], key=lambda sample: sample[0]),
                sorted(samples[right_person], key=lambda sample: sample[0]),
            ):
                scores.append((
                    "different",
                    left_person,
                    left[0],
                    right_person,
                    right[0],
                    _cosine(left[1], right[1]),
                ))
    return scores


def _load_model():
    from insightface.app import FaceAnalysis

    model_root = _configured_path(os.getenv("FACE_SERVICE_MODEL_ROOT", "./face-service"))
    model_name = os.getenv("FACE_SERVICE_MODEL_NAME", "buffalo_l")
    model_dir = model_root / "models" / model_name
    if not model_dir.is_dir() or not any(model_dir.glob("*.onnx")):
        raise RuntimeError(f"Local ONNX model pack is missing from {model_dir}")
    analysis = FaceAnalysis(
        name=model_name,
        root=str(model_root),
        allowed_modules=["detection", "recognition"],
        providers=["CPUExecutionProvider"],
    )
    tasks = {getattr(model, "taskname", "") for model in analysis.models.values()}
    if "detection" not in tasks or "recognition" not in tasks:
        raise RuntimeError("Model pack must include detection and recognition models")
    analysis.prepare(ctx_id=-1, det_size=(640, 640))
    return analysis


def _load_samples(dataset: Path, model) -> dict[str, list[tuple[str, np.ndarray]]]:
    if not dataset.is_dir():
        raise ValueError(f"Dataset directory does not exist: {dataset}")
    folders = sorted(path for path in dataset.iterdir() if path.is_dir())
    if len(folders) < 2:
        raise ValueError("Dataset must contain at least two person directories")

    samples = {}
    image_extensions = {".jpg", ".jpeg", ".png", ".bmp"}
    for folder in folders:
        images = sorted(
            path for path in folder.iterdir()
            if path.is_file() and path.suffix.lower() in image_extensions
        )
        if len(images) < 2:
            raise ValueError(f"Each person directory must contain at least two images: {folder.name}")
        person_samples = []
        for image_path in images:
            image = cv2.imread(str(image_path))
            if image is None:
                raise ValueError(f"Could not read image: {folder.name}/{image_path.name}")
            faces = model.get(image)
            valid_faces = []
            for face in faces:
                if float(getattr(face, "det_score", 0.0)) < float(
                    os.getenv("FACE_SERVICE_MIN_DETECTION_SCORE", "0.60")
                ):
                    continue
                bbox = np.asarray(getattr(face, "bbox", []), dtype=np.float32)
                if bbox.shape != (4,) or min(bbox[2] - bbox[0], bbox[3] - bbox[1]) < int(
                    os.getenv("FACE_SERVICE_MIN_FACE_SIZE", "80")
                ):
                    continue
                valid_faces.append(face)
            if len(valid_faces) != 1:
                raise ValueError(
                    f"Expected exactly one usable face in {folder.name}/{image_path.name}; "
                    f"found {len(valid_faces)}"
                )
            embedding = _normalize(valid_faces[0].embedding)
            person_samples.append((image_path.name, embedding))
        samples[folder.name] = person_samples
    return samples


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Print same-person and different-person cosine scores for local images."
    )
    parser.add_argument("dataset", type=Path, help="Directory containing one subdirectory per person")
    args = parser.parse_args(argv)
    try:
        model = _load_model()
        samples = _load_samples(args.dataset, model)
        scores = pairwise_scores(samples)
    except (OSError, RuntimeError, ValueError) as exc:
        print(f"Evaluation failed: {exc}", file=sys.stderr)
        return 2

    print(
        "Current thresholds (not automatically applied): "
        f"match={os.getenv('FACE_SERVICE_MATCH_THRESHOLD', '0.60')}, "
        f"duplicate={os.getenv('FACE_SERVICE_DUPLICATE_THRESHOLD', '0.60')}",
        file=sys.stderr,
    )
    writer = csv.writer(sys.stdout)
    writer.writerow(("pair_type", "person_a", "image_a", "person_b", "image_b", "cosine_similarity"))
    writer.writerows(scores)
    print(f"Printed {len(scores)} pair scores.", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
