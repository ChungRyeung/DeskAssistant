"""2-gram·덮개(coverage)·마크다운 본문 뽑기.

vault·retrieval·judge·pipeline 이 쓴다.
"""
import re

_STRIP = re.compile(r"[^0-9A-Za-z가-힣]")

_HEADER_KEYS = (
    ("문서 ID:", "policy_doc_id"),
    ("버전:", "version_id"),
    ("시행일:", "effective_date"),
    ("상태:", "status"),
    ("근거 ID:", "evidence_id"),
)

# 날짜 칸을 ISO 문자열로 두어야 parquet 저장 때 직렬화 오류가 나지 않는다
DEFAULT_MODIFIED = "2026-01-01T00:00:00+00:00"


def ngrams_2(text):
    s = _STRIP.sub("", text or "")
    if len(s) == 1:
        return {s}
    return {s[i:i + 2] for i in range(len(s) - 1)}


def coverage(query, body_text):
    q = ngrams_2(query)
    if not q:
        return 0.0
    return round(len(q & ngrams_2(body_text)) / len(q), 3)


def _value(line):
    return line.split(":", 1)[1].strip()


def parse_markdown_text(raw_text, source_name=""):
    lines = [ln.strip() for ln in (raw_text or "").splitlines()]
    if lines and (lines[0].startswith("files/") or lines[0].endswith(".md.md")):
        lines = lines[1:]  # 검색 결과 content 첫 줄의 경로 머리
    metadata = {
        "policy_doc_id": None,
        "version_id": None,
        "title": None,
        "evidence_id": None,
        "effective_date": None,
        "last_modified_datetime": DEFAULT_MODIFIED,
    }
    body = []
    for line in lines:
        if not line:
            continue
        if line.startswith("# "):
            metadata["title"] = line[2:].strip()
            continue
        for prefix, key in _HEADER_KEYS:
            if line.startswith(prefix):
                val = _value(line)
                metadata[key] = val
                if key == "effective_date":
                    metadata["last_modified_datetime"] = val
                break
        else:
            body.append(line)
    if not metadata["policy_doc_id"]:
        raise ValueError(f"{source_name}: '문서 ID' 줄 없음")
    return {
        "doc_id": metadata["evidence_id"] or metadata["policy_doc_id"],
        "contents": " ".join(body),
        "metadata": metadata,
    }
