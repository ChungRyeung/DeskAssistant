"""외부 LLM 호출 직전에 요청 본문을 가린다.

    session = MaskSession()             # 요청 하나에 하나. 매핑은 이 객체의 메모리에만 있다
    safe_body = session.mask_body(body) # OpenAI 호환 chat.completions 본문. body 는 바뀌지 않는다
    response = post(safe_body)
    shown = session.restore(response_text)   # 사용자 화면에 보여 줄 때만

가리기에 실패하면 MaskingError 를 던진다. 이때는 보내면 안 된다.
가리는 곳은 messages 의 content 와 tool_calls 인자다. 본문의 다른 필드에는 사용자 글을 넣지 않는다.
"""
from __future__ import annotations

import copy
import json
import re

from .base import Masker, apply_known
from .factory import get_masker
from .restore import restore
from .rules import RuleMasker

# 판정 요청의 "S1", "C2" 같은 식별자는 가리면 응답을 맞출 수 없다
_IDENTIFIER = re.compile(r"[A-Z]{1,3}\d{1,4}")


class MaskingError(RuntimeError):
    """가리지 못했다. 원문이 섞이지 않게 원인 예외는 붙이지 않는다."""


class MaskSession:
    def __init__(self, masker: Masker | None = None):
        self._masker = masker
        # 시스템 프롬프트는 우리가 쓴 지시문이라 모델로 훑지 않고 정형 정보만 가린다
        self._system_masker = RuleMasker(names=False)
        self.mapping: dict[str, str] = {}

    def __repr__(self) -> str:  # 로그에 찍혀도 원문이 나가지 않게
        return f"<MaskSession items={len(self.mapping)}>"

    def restore(self, text: str) -> str:
        """응답의 가명을 원문으로. 화면 표시용이며 결과를 저장하거나 다시 보내지 않는다."""
        return restore(text, self.mapping)

    def mask_text(self, text: str) -> str:
        if self._masker is None:
            self._masker = get_masker()
        return self._masker.mask(text, self.mapping)[0]

    def mask_body(self, body: dict) -> dict:
        try:
            safe = copy.deepcopy(body)
            messages = safe.get("messages") or []
            for message in messages:
                self._walk_message(message, system=message.get("role") == "system", fn=self._mask_content)
            # 뒤 메시지에서 처음 찾은 이름이 앞 메시지에 남아 있을 수 있어 한 번 더 바꾼다
            for message in messages:
                self._walk_message(message, system=False, fn=lambda s, _: self._mask_content(s, None))
            return safe
        except Exception as e:
            raise MaskingError(f"마스킹 실패({type(e).__name__}). 요청을 보내지 않습니다") from None

    def _walk_message(self, message: dict, system: bool, fn) -> None:
        content = message.get("content")
        if isinstance(content, str):
            message["content"] = fn(content, system)
        elif isinstance(content, list):
            for part in content:
                if isinstance(part, dict) and isinstance(part.get("text"), str):
                    part["text"] = fn(part["text"], system)
        for call in message.get("tool_calls") or []:
            function = call.get("function") or {}
            if isinstance(function.get("arguments"), str):
                function["arguments"] = fn(function["arguments"], system)

    def _mask_content(self, text: str, system: bool | None) -> str:
        """system: True 정형 정보만, False 전체 마스킹, None 이미 찾은 값만 바꿈.
        content 가 JSON 문자열이면 구조가 깨지지 않게 문자열 값만 바꾼다."""
        def one(value: str) -> str:
            if _IDENTIFIER.fullmatch(value):
                return value
            if system is None:
                return apply_known(value, self.mapping)
            if system:
                return self._system_masker.mask(value, self.mapping)[0]
            return self.mask_text(value)

        def walk(node):
            if isinstance(node, str):
                return one(node)
            if isinstance(node, list):
                return [walk(v) for v in node]
            if isinstance(node, dict):
                return {k: walk(v) for k, v in node.items()}
            if isinstance(node, int) and not isinstance(node, bool) and len(str(abs(node))) >= 9:
                # 따옴표 없이 적힌 전화·계좌 번호
                masked = one(str(node))
                return node if masked == str(node) else masked
            return node

        if text.lstrip()[:1] in ("{", "["):
            try:
                data = json.loads(text)
            except ValueError:
                pass
            else:
                return json.dumps(walk(data), ensure_ascii=False)
        return one(text)
