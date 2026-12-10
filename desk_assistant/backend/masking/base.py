"""Masker 인터페이스: mask(text) -> (masked_text, mapping).

mapping 은 {가명: 원문} 이다. 원문이 들어 있으므로 메모리에만 두고, 로그·응답·파일에 쓰지 않는다.
같은 mapping 을 다시 넘기면 같은 원문은 같은 가명이 된다.
"""
from __future__ import annotations

import re
from dataclasses import dataclass

# 모델 라벨 → 가명 앞말
PREFIX = {
    "PERSON": "인물", "ORGANIZATION": "회사", "PHONE": "전화", "EMAIL": "이메일",
    "STREET_ADDRESS": "주소", "POSTCODE": "주소", "BANK_ACCOUNT": "계좌", "CREDIT_CARD": "카드",
    "NATIONAL_ID": "주민번호", "SECRET": "키", "PASSWORD": "키",
}
DEFAULT_PREFIX = "번호"
LETTERED = {"인물", "회사"}  # 인물_A, 회사_B. 나머지는 전화_1 처럼 숫자

TOKEN_RE = re.compile(
    r"(?:인물|회사)_[A-Z]{1,3}(?![A-Za-z])|(?:전화|이메일|주소|계좌|카드|주민번호|키|번호)_\d+(?!\d)"
)


@dataclass(frozen=True)
class Span:
    start: int
    end: int
    label: str
    score: float = 1.0
    type_share: float = 1.0  # 구간 토큰들에서 이 유형이 차지한 확률 비율 평균. 낮으면 유형이 애매하다


def _letters(n: int) -> str:
    out = ""
    while n:
        n, r = divmod(n - 1, 26)
        out = chr(ord("A") + r) + out
    return out


def _new_token(label: str, mapping: dict[str, str], text: str) -> str:
    prefix = PREFIX.get(label, DEFAULT_PREFIX)
    n = 0
    while True:
        n += 1
        token = f"{prefix}_{_letters(n) if prefix in LETTERED else n}"
        # 입력에 원래 적혀 있던 가명 모양 글자와 겹치면 복원이 틀어지므로 건너뛴다
        if token not in mapping and token not in text:
            return token


def merge_spans(spans: list[Span]) -> list[Span]:
    """겹치는 구간은 합친다. 덜 가리는 것보다 더 가리는 쪽을 택한다. 라벨은 긴 구간의 것."""
    merged: list[Span] = []
    for s in sorted(spans, key=lambda s: (s.start, -s.end)):
        if merged and s.start < merged[-1].end:
            p = merged[-1]
            label = s.label if s.end - s.start > p.end - p.start else p.label
            merged[-1] = Span(p.start, max(p.end, s.end), label, max(p.score, s.score))
        else:
            merged.append(s)
    return merged


def apply_known(text: str, mapping: dict[str, str]) -> str:
    """mapping 에 이미 있는 원문이 다른 자리에 남아 있으면 같은 가명으로 바꾼다."""
    by_value = {v: k for k, v in mapping.items() if len(v) >= 2}
    if not by_value:
        return text
    parts = []
    for value in sorted(by_value, key=len, reverse=True):
        left = r"(?<![A-Za-z0-9])" if value[0].isascii() and value[0].isalnum() else ""
        right = r"(?![A-Za-z0-9])" if value[-1].isascii() and value[-1].isalnum() else ""
        parts.append(left + re.escape(value) + right)
    # 가명을 먼저 잡아서 가명 안쪽은 건드리지 않는다
    pattern = re.compile(f"({TOKEN_RE.pattern})|(" + "|".join(parts) + ")")
    return pattern.sub(lambda m: m.group(1) or by_value[m.group(2)], text)


class Masker:
    name = "base"

    def detect(self, text: str) -> list[Span]:
        raise NotImplementedError

    def mask(self, text: str, mapping: dict[str, str] | None = None) -> tuple[str, dict[str, str]]:
        mapping = {} if mapping is None else mapping
        if not text or not text.strip():
            return text, mapping
        protected = [m.span() for m in TOKEN_RE.finditer(text)]
        spans = [s for s in self.detect(text) if not any(s.start < e and b < s.end for b, e in protected)]
        by_value = {v: k for k, v in mapping.items()}
        out, pos = [], 0
        for s in merge_spans(spans):
            value = text[s.start:s.end]
            token = by_value.get(value)
            if token is None:
                token = _new_token(s.label, mapping, text)
                mapping[token] = value
                by_value[value] = token
            out.append(text[pos:s.start])
            out.append(token)
            pos = s.end
        out.append(text[pos:])
        return apply_known("".join(out), mapping), mapping
