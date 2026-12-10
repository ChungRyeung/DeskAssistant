"""환경변수에서 마스킹 설정을 읽는다."""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_MODEL_DIR = REPO_ROOT / "models" / "mask_model"
_OFF = {"0", "false", "off", "no"}


@dataclass(frozen=True)
class MaskConfig:
    model_enabled: bool = True
    model_dir: Path = DEFAULT_MODEL_DIR
    device: str = "cpu"
    threads: int = 4

    @classmethod
    def from_env(cls) -> "MaskConfig":
        env = os.environ
        try:
            threads = max(1, int(env.get("MASK_THREADS") or 4))
        except ValueError:
            threads = 4
        return cls(
            model_enabled=(env.get("MASK_MODEL_ENABLED") or "1").strip().lower() not in _OFF,
            model_dir=Path(env.get("MASK_MODEL_DIR") or DEFAULT_MODEL_DIR),
            device=(env.get("MASK_DEVICE") or "cpu").strip().lower(),
            threads=threads,
        )
