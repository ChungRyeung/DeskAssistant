"""환경변수에서 마스킹 설정을 읽는다."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_MODEL_DIR = REPO_ROOT / "models" / "mask_model"
REPO_MODEL_DIR = REPO_ROOT / "mask_model"  # 저장소에 Git LFS 로 올라온 모델
WEIGHTS = "model.int8.onnx"
_OFF = {"0", "false", "off", "no"}


def _onnx_dir(model_dir: Path) -> Path:
    """가중치·토크나이저가 있는 폴더. model_onnx/ 하위 폴더가 있으면 거기, 없으면 model_dir."""
    sub = model_dir / "model_onnx"
    return sub if sub.is_dir() else model_dir


def _has_weights(model_dir: Path) -> bool:
    path = _onnx_dir(model_dir) / WEIGHTS
    # 1MB 보다 작으면 내용이 없는 Git LFS 포인터다
    return path.is_file() and path.stat().st_size > 1_000_000


def default_model_dir() -> Path:
    """models/mask_model 에 받은 것이 있으면 그것, 아니면 저장소의 mask_model."""
    if not _has_weights(DEFAULT_MODEL_DIR) and REPO_MODEL_DIR.is_dir():
        return REPO_MODEL_DIR
    return DEFAULT_MODEL_DIR


@dataclass(frozen=True)
class MaskConfig:
    model_enabled: bool = True
    model_dir: Path = field(default_factory=default_model_dir)
    device: str = "cpu"
    threads: int = 4

    @property
    def onnx_dir(self) -> Path:
        return _onnx_dir(Path(self.model_dir))

    @property
    def has_weights(self) -> bool:
        return _has_weights(Path(self.model_dir))

    @classmethod
    def from_env(cls) -> "MaskConfig":
        env = os.environ
        try:
            threads = max(1, int(env.get("MASK_THREADS") or 4))
        except ValueError:
            threads = 4
        return cls(
            model_enabled=(env.get("MASK_MODEL_ENABLED") or "1").strip().lower() not in _OFF,
            model_dir=Path(env.get("MASK_MODEL_DIR") or default_model_dir()),
            device=(env.get("MASK_DEVICE") or "cpu").strip().lower(),
            threads=threads,
        )
