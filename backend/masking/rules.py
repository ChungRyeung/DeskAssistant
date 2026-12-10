"""규칙(정규식) 마스커. 모델을 못 쓸 때의 대체이고, 형식이 정해진 정보는 모델과 함께도 쓴다.

이름은 호칭·항목명 같은 단서가 있을 때만 찾는다. 단서 없는 이름과 회사 이름은 놓친다.
"""
from __future__ import annotations

import re

from .base import Masker, Span

_STRUCTURED = [
    ("NATIONAL_ID", re.compile(r"(?<!\d)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])-?[1-8]\d{6}(?!\d)")),
    ("CREDIT_CARD", re.compile(r"(?<!\d)\d{4}[- ]\d{4}[- ]\d{4}[- ]\d{4}(?!\d)")),
    ("PHONE", re.compile(r"(?<!\d)(?:\+82[- ]?1[016789][- ]?\d{3,4}[- ]?\d{4}|01[016789][- .]?\d{3,4}[- .]?\d{4}"
                         r"|0(?:2|[3-6][1-5]|70)[- .]\d{3,4}[- .]\d{4})(?!\d)")),
    ("EMAIL", re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")),
    ("SECRET", re.compile(r"(?<![A-Za-z0-9])(?:sk-[A-Za-z0-9_-]{16,}|sk_live_[A-Za-z0-9]{8,}|AKIA[0-9A-Z]{16}"
                          r"|gh[pousr]_[A-Za-z0-9]{20,}|xox[abpr]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,}|hf_[A-Za-z0-9]{20,})")),
    ("STREET_ADDRESS", re.compile(r"(?:서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|전북|전남|경북|경남|제주)[가-힣]*"
                                  r"\s+[가-힣]+[시군구]\s+[가-힣0-9]+(?:로|길|동)\s*\d+(?:-\d+)?(?:번길\s*\d+)?")),
]
# 아래 둘은 단서 뒤의 값(괄호로 묶은 부분)만 가린다
_PASSWORD = re.compile(r"(?i)(?:api[_ -]?key|secret|token|password|비밀번호|토큰)\s*[:=]\s*[\"']?([^\s\"',]{6,})")
_ACCOUNT = re.compile(r"(?:계좌|입금|송금|이체|예금주|은행|뱅크|농협|신협|우체국)[^\d\n]{0,15}(\d{2,6}(?:-\d{2,8}){1,3}|\d{10,16})(?!\d)")

_SURNAME = "김이박최정강조윤장임한오서신권황안송류전홍고문양손배백허유남심노하곽성차주우구민진지엄채원천방공현함변염여추도소석선설마길연위표명기반왕금옥육인맹제모탁국어은편용"
_TITLE = r"(?:님|씨|매니저|팀장|파트장|실장|본부장|과장|차장|부장|대리|주임|사원|선임|책임|수석|이사|상무|전무|대표|사장|교수|선생|연구원|변호사|기자)"
_NAME_BEFORE_TITLE = re.compile(rf"(?<![가-힣])([{_SURNAME}][가-힣]{{1,2}}?)\s?(?={_TITLE})")
_NAME_AFTER_FIELD = re.compile(rf"(?:성명|이름|담당자|작성자|예금주|수신인|발신인)\s*[:：]\s*([{_SURNAME}][가-힣]{{1,3}})(?![가-힣])")
_NOT_NAMES = {"고객", "담당", "이번", "이사", "전체", "우리", "신입", "해당", "기존", "임원", "직원", "선임", "수석", "원장", "부서", "지원"}


class RuleMasker(Masker):
    name = "rules"

    def __init__(self, names: bool = True):
        self.names = names

    def detect(self, text: str) -> list[Span]:
        spans = [Span(*m.span(), label) for label, pattern in _STRUCTURED for m in pattern.finditer(text)]
        spans += [Span(*m.span(1), "PASSWORD") for m in _PASSWORD.finditer(text)]
        spans += [Span(*m.span(1), "BANK_ACCOUNT") for m in _ACCOUNT.finditer(text)]
        if self.names:
            for pattern in (_NAME_BEFORE_TITLE, _NAME_AFTER_FIELD):
                spans += [Span(*m.span(1), "PERSON") for m in pattern.finditer(text) if m.group(1) not in _NOT_NAMES]
        return spans
