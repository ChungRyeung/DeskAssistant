"""마스킹 모델(ONNX, 토큰 분류) 로더와 추론.

입력: input_ids, attention_mask (int64, [1, seq])
출력: logits ([1, seq, 59]) = O + 29종 × B/I
점수: 토큰이 개인정보일 확률 1 - P(O). thresholds.json 의 tau_low 이상이면 가린다.
긴 글은 1,024토큰 창(겹침 128)으로 나누고, 겹친 토큰은 개인정보 확률이 더 높은 쪽을 쓴다.
"""
from __future__ import annotations

import json
import logging
import re
from pathlib import Path

from .base import Masker, Span
from .config import WEIGHTS, MaskConfig

log = logging.getLogger("masking")

MAX_TOKENS = 1024
STRIDE = 128
_JOSA = re.compile(r"(으로|에서|에게|께서|까지|부터|이랑|하고|이나|은|는|이|가|을|를|에|의|와|과|로|도|만|랑|나)$")
_HAS_CONTENT = re.compile(r"[0-9A-Za-z가-힣]")


def _read_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def _inside_number(text: str, start: int, end: int) -> bool:
    """숫자만인 구간이 더 긴 숫자의 일부인가 (예: "2041" 의 "1")."""
    if not text[start:end].isdigit():
        return False
    return (start > 0 and text[start - 1].isdigit()) or (end < len(text) and text[end].isdigit())


class ModelMasker(Masker):
    name = "model"

    def __init__(self, config: MaskConfig):
        root = Path(config.model_dir)  # label_groups.json, allowlist.json
        d = config.onnx_dir            # 가중치, 토크나이저, config, thresholds
        weights = d / WEIGHTS
        if not weights.is_file():
            raise FileNotFoundError(f"모델 파일이 없습니다: {weights} (git lfs pull)")
        if weights.stat().st_size < 1_000_000:
            raise RuntimeError(f"모델 파일이 Git LFS 포인터입니다: {weights} (git lfs pull)")

        # 패키지가 없는 환경에서도 이 모듈을 import 할 수 있게 여기서 불러온다
        import numpy as np
        import onnxruntime as ort
        from tokenizers import Tokenizer

        self._np = np
        self._tokenizer = Tokenizer.from_file(str(d / "tokenizer.json"))
        self._tokenizer.no_padding()
        # 먼저 문서 전체의 오프셋을 구한다. 자동 자르기는 일부 버전에서 뒤쪽 입력을 누락한다.
        self._tokenizer.no_truncation()
        self._window_content_length = MAX_TOKENS - self._tokenizer.num_special_tokens_to_add(False)

        labels = _read_json(d / "config.json")["id2label"]
        self._labels = [labels[str(i)] for i in range(len(labels))]
        self._outside = self._labels.index("O")
        self._threshold = float(_read_json(d / "thresholds.json")["tau_low"])
        # 유형별 B·I 라벨 자리: 토큰마다 유형 확률(B+I)을 모아 구간의 유형 확신도를 낸다
        self._entities = sorted({lab.split("-", 1)[1] for lab in self._labels if lab != "O"})
        self._b_idx = np.array([self._labels.index(f"B-{e}") for e in self._entities])
        self._i_idx = np.array([self._labels.index(f"I-{e}") for e in self._entities])

        groups = _read_json(root / "label_groups.json")
        self._group_of = {label: g for g, members in groups["groups"].items() for label in members}
        self._masked_groups = set(groups["mask"])

        allow = _read_json(root / "allowlist.json")
        self._allow_exact = {g: set(v) for g, v in allow.get("exact", {}).items()}
        self._allow_patterns = {g: [re.compile(p) for p in v] for g, v in allow.get("patterns", {}).items()}

        providers = ["CPUExecutionProvider"]
        if config.device == "cuda":
            if "CUDAExecutionProvider" in ort.get_available_providers():
                providers.insert(0, "CUDAExecutionProvider")
            else:
                log.warning("CUDA 를 쓸 수 없어 CPU 로 실행합니다")
        options = ort.SessionOptions()
        options.intra_op_num_threads = config.threads
        # AVX2 CPU에서 동적 int8 행렬곱의 중간값 포화로 모델 점수가 왜곡되는 것을 방지한다.
        options.add_session_config_entry("session.x64quantprecision", "1")
        self._session = ort.InferenceSession(str(weights), options, providers=providers)

    def _token_probs(self, text: str) -> list[tuple[int, int, object]]:
        """(글자 시작, 글자 끝, 라벨 확률) 목록."""
        np = self._np
        encoded = self._tokenizer.encode(text, add_special_tokens=False)
        encoded.truncate(self._window_content_length, stride=STRIDE)
        first = self._tokenizer.post_process(encoded, add_special_tokens=True)
        best: dict[tuple[int, int], object] = {}
        for window in [first, *first.overflowing]:
            ids = np.array([window.ids], dtype=np.int64)
            logits = self._session.run(["logits"], {"input_ids": ids, "attention_mask": np.ones_like(ids)})[0][0]
            logits = logits.astype(np.float32)
            exp = np.exp(logits - logits.max(axis=-1, keepdims=True))
            probs = exp / exp.sum(axis=-1, keepdims=True)
            for (start, end), p in zip(window.offsets, probs):
                while start < end and text[start].isspace():  # 토큰 앞에 붙은 공백 제외
                    start += 1
                if start >= end:
                    continue
                prev = best.get((start, end))
                if prev is None or p[self._outside] < prev[self._outside]:
                    best[(start, end)] = p
        return [(s, e, best[(s, e)]) for s, e in sorted(best)]

    def _allowed(self, value: str, group: str) -> bool:
        """공개 기관·공개 기업처럼 가리지 않기로 한 이름인가. 끝 조사를 떼고도 본다."""
        value = value.strip()
        candidates = [value]
        stripped = _JOSA.sub("", value)
        if len(stripped) >= 2:
            candidates.append(stripped)
        exact = self._allow_exact.get(group, set())
        patterns = self._allow_patterns.get(group, [])
        return any(c in exact or any(p.fullmatch(c) for p in patterns) for c in candidates)

    def detect(self, text: str) -> list[Span]:
        np = self._np
        found: list[list] = []  # [start, end, entity_type, score, 유형 확률 합, 토큰 수]
        current = None
        for start, end, p in self._token_probs(text):
            score = 1.0 - float(p[self._outside])
            if score < self._threshold:
                current = None
                continue
            best = max((i for i in range(len(self._labels)) if i != self._outside), key=lambda i: p[i])
            tag, entity = self._labels[best].split("-", 1)
            mass = p[self._b_idx] + p[self._i_idx]
            mass = mass / max(float(mass.sum()), 1e-9)
            if current and current[2] == entity and tag != "B":
                current[1] = end
                current[3] = min(current[3], score)
                current[4] = current[4] + mass
                current[5] += 1
            else:
                current = [start, end, entity, score, mass.astype(np.float64), 1]
                found.append(current)

        spans = []
        for start, end, entity, score, mass_sum, n in found:
            share = float((mass_sum / n).max())
            value = text[start:end]
            group = self._group_of.get(entity)
            if group not in self._masked_groups or not _HAS_CONTENT.search(value):
                continue
            if _inside_number(text, start, end) or self._allowed(value, group):
                continue
            spans.append(Span(start, end, entity, score, share))
        return spans
