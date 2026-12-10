"""설정에 맞는 마스커를 고른다. 모델이 없거나 실패해도 예외 없이 규칙 마스커로 돈다."""
from __future__ import annotations

import logging
import threading

from .base import Masker, Span
from .config import MaskConfig
from .model import ModelMasker
from .rules import RuleMasker

log = logging.getLogger("masking")


class HybridMasker(Masker):
    """모델 + 정형 정보 규칙. 추론 중 오류가 나면 그 글은 규칙(이름 단서 포함)으로 가린다."""

    name = "model"

    def __init__(self, model: Masker):
        self.model = model
        self._structured = RuleMasker(names=False)
        self._fallback = RuleMasker()

    def detect(self, text: str) -> list[Span]:
        try:
            return self.model.detect(text) + self._structured.detect(text)
        except Exception as e:
            # 오류 메시지에 원문이 섞일 수 있어 종류만 남긴다
            log.warning("마스킹 모델 추론 실패(%s). 규칙 마스킹으로 대체합니다", type(e).__name__)
            return self._fallback.detect(text)


def load_masker(config: MaskConfig | None = None) -> Masker:
    config = config or MaskConfig.from_env()
    if not config.model_enabled:
        log.warning("MASK_MODEL_ENABLED=0: 규칙 마스킹만 사용합니다")
        return RuleMasker()
    try:
        return HybridMasker(ModelMasker(config))
    except Exception as e:
        log.warning("마스킹 모델을 불러오지 못해 규칙 마스킹을 사용합니다: %s: %s", type(e).__name__, e)
        return RuleMasker()


_cached: Masker | None = None
_lock = threading.Lock()


def get_masker() -> Masker:
    """프로세스에서 한 번만 불러온다."""
    global _cached
    with _lock:
        if _cached is None:
            _cached = load_masker()
        return _cached
