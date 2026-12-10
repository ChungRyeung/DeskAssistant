"""가명을 원문으로 되돌린다. 사용자 화면에 보여 줄 때만 쓴다.

되돌린 글은 다시 외부로 보내거나 로그·파일에 남기지 않는다.
"""
from __future__ import annotations

import re

from .base import TOKEN_RE

# (받침 있을 때, 없을 때)
_JOSA_PAIRS = [("은", "는"), ("이", "가"), ("을", "를"), ("과", "와")]
_JOSA = {j: pair for pair in _JOSA_PAIRS for j in pair}
_PATTERN = re.compile(f"({TOKEN_RE.pattern})(?:([은는이가을를과와])(?![가-힣]))?")


def _with_josa(word: str, josa: str) -> str:
    last = word[-1]
    if not "가" <= last <= "힣":
        return word + josa
    has_final = (ord(last) - ord("가")) % 28 != 0
    return word + _JOSA[josa][0 if has_final else 1]


def restore(text: str, mapping: dict[str, str]) -> str:
    """mapping 에 없는 가명은 그대로 둔다. 가명 뒤 조사는 원문 받침에 맞춘다."""
    if not text or not mapping:
        return text

    def swap(m: re.Match) -> str:
        value = mapping.get(m.group(1))
        if value is None:
            return m.group(0)
        return _with_josa(value, m.group(2)) if m.group(2) else value

    return _PATTERN.sub(swap, text)
