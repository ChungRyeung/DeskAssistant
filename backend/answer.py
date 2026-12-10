"""내 문서로 하는 일: 관련 문서(related, 내 PC 안에서만), 묻기(ask), 액션 링 작업(assist).

Qwen 으로 나가는 글(질문·근거 조각·고른 글)만 보내기 직전에 가리고, 답은 화면에서만 되돌린다.
"""
import re
import time
from pathlib import Path

import masker
import retrieval
import vault
from corpus import coverage
from judge import restore_hist
from qwen import QwenCaller

ASK_SYSTEM = (
    "당신은 사용자의 로컬 문서만 근거로 답하는 사서다.\n"
    "- 아래 [n] 번호가 붙은 근거 조각에 있는 내용만 쓴다. 각 문장 끝에 근거 번호를 [1]처럼 붙인다.\n"
    "- 근거에 없는 내용(특히 '왜')은 지어내지 말고 \"기록에서 찾지 못했어요\"라고 쓴다.\n"
    "- 이름·연락처는 가명 그대로 둔다. 한국어로 3~5문장 이내로 답한다."
)


# ── 관련 문서 (내 PC 안에서만. 밖으로 나가지 않으므로 가리지 않는다) ──
def related(text, top_k=6):
    sr = retrieval.search(text, top_k)
    hdb = vault.history_db()
    items = []
    for h in sr["hits"]:
        r = h["_rec"]
        items.append({"title": r.get("title") or "", "quote": r.get("text") or "",
                      "kind": r.get("kind"), "date": r.get("date"), "version": r.get("version"),
                      "evidence_id": r.get("evidence_id"), "score": round(float(h.get("score") or 0), 3),
                      "file": r.get("file"), "original": r.get("original"), "doc_id": r.get("doc_id"),
                      "para": r.get("para"),
                      "history": [restore_hist(x) for x in (hdb.get(r.get("doc_id")) or [])[:3]],
                      "has_history": bool(hdb.get(r.get("doc_id")))})
    return {"items": items, "backend": sr["backend"], "ms": sr["ms"]}


# ── 묻기 ────────────────────────────────────────────────
_ASK_SPLIT = re.compile(r"(?<=[.!?。])\s+|(?<=[요다])\s+(?!\[\d)")
_CITE = re.compile(r"\[(\d+)\]")


def ask(question, top_k=6):
    t0 = time.time()
    question = (question or "").strip()
    sr = retrieval.search(question, top_k)
    steps = [{"key": "retrieve", "title": "키워드+의미 검색" if sr["backend"] == "autorag" else "로컬 검색",
              "where": "local", "ms": sr["ms"], "n": len(sr["hits"])}]
    sources = []
    for i, h in enumerate(sr["hits"], 1):
        r = h["_rec"]
        sources.append({"n": i, "title": r.get("title") or "", "quote": r.get("text") or "",
                        "date": r.get("date"), "kind": r.get("kind"), "file": r.get("file"),
                        "original": r.get("original"), "doc_id": r.get("doc_id"),
                        "version": r.get("version"), "para": r.get("para")})
    hdb = vault.history_db()
    hist_refs = []
    for src in sources[:3]:
        hist_refs.extend((hdb.get(src["doc_id"]) or [])[:2])
    caller = QwenCaller(system=ASK_SYSTEM, schema=None)
    ob = masker.Outbound("파일 관리자에 묻기", "묻기")
    answer, cited, attempts, masked_q = None, [], 0, masker.preview_mask(question)["masked"]
    if sources and caller.ready:
        tm = time.time()
        masked_q = ob(question, label="묻기")
        lines = [f"[{x['n']}] ({x['date']}) {ob(x['quote'], label=Path(x['original'] or x['file'] or '').name)}"
                 for x in sources]
        for h in hist_refs:
            lines.append(f"[이력] {h.get('effective_date')} {ob(h.get('previous_rule') or '')} → "
                         f"{ob(h.get('new_rule') or '')} (이유: {ob(h.get('reason') or '') or '기록 없음'})")
        steps.append({"key": "mask", "title": "보내기 직전에 가리기", "where": "local",
                      "ms": int((time.time() - tm) * 1000), "count": ob.summary()["count"]})
        attempts, raw = caller.chat(f"질문: {masked_q}\n\n근거:\n" + "\n".join(lines), json_mode=False)
        if raw:
            kept = [p for p in _ASK_SPLIT.split(raw.strip()) if _CITE.search(p) or "찾지 못" in p]
            nums = [int(n) for p in kept for n in _CITE.findall(p)]
            if nums and all(1 <= n <= len(sources) for n in nums):
                answer = masker.restore(" ".join(kept))
                cited = sorted(set(nums))
            elif any("찾지 못" in p for p in kept):
                answer = masker.restore(" ".join(kept))
    ss = caller.send_summary()
    steps.append({"key": "judge", "title": "답 쓰기 · 근거 없는 문장 빼기", "where": "remote",
                  "ms": int((time.time() - t0) * 1000), "attempts": attempts,
                  "error": caller.last_error if caller.ready else "Qwen 미연결",
                  "checked": ss["checked"], "blocked": ss["blocked"], "sent": ss["sent"]})
    err = None
    if sources and answer is None:
        if not caller.ready:
            err = "Qwen이 연결되지 않았어요 (설정에서 키를 넣어 주세요)"
        elif caller.last_error:
            err = caller.last_error   # 키 오류·시간 초과·보내기 전 검사 차단 등: '답 없음'과 구분한다
    return {"question": question, "answer": answer, "cited": cited, "sources": sources, "error": err,
            "history": [restore_hist(h) for h in hist_refs], "masked_question": masked_q,
            "sent_pairs": ob.pairs(), "steps": steps, "model_ready": caller.ready,
            "model": caller.model, "backend": sr["backend"]}


# ── 액션 링 작업 도우미 (고친 문장·발표자 노트·형식 바꾸기) ──────
ASSIST_SYSTEM = (
    "당신은 사용자의 글을 다듬는 도우미다. 지시한 결과 글만 출력하고 설명·인사·따옴표·머리말을 붙이지 않는다. "
    "인물_A·전화_1·회사_B 같은 가명은 고치지 말고 그대로 둔다."
)
ASSIST_TASK = {
    "rewrite": "아래 [근거]의 최신 기준과 어긋나지 않게 [글]을 고쳐 써라. 근거와 관계없는 부분은 바꾸지 않는다. 근거가 없으면 [글]을 그대로 출력한다.",
    "notes": "[글]을 발표자 노트로 요약하라. '- '로 시작하는 3줄 이내, 한 줄 40자 이내.",
    "tone": "[글]의 내용은 그대로 두고 문체만 '{option}'(으)로 바꿔라.",
}


def assist(kind, text, option=None):
    """고른 글로 하는 작은 작업. Qwen 으로 나가는 글만 보내기 직전에 가리고, 답은 되돌려 보여 준다."""
    text = (text or "").strip()
    if kind not in ASSIST_TASK or not text:
        raise ValueError("할 수 없는 작업이에요")
    t0 = time.time()
    evidence = []
    if kind == "rewrite":
        sr = retrieval.search(text, 3)
        evidence = [{"title": h["_rec"].get("title"), "date": h["_rec"].get("date"),
                     "text": h["_rec"].get("text"), "file": h["_rec"].get("file"),
                     "original": h["_rec"].get("original"), "version": h["_rec"].get("version")}
                    for h in sr["hits"] if coverage(text, h["_rec"].get("text") or "") >= 0.1]
    caller = QwenCaller(system=ASSIST_SYSTEM, schema=None)
    if not caller.ready:
        return {"kind": kind, "result": None, "error": "Qwen이 연결되지 않았어요 (설정에서 키를 넣어 주세요)",
                "evidence": evidence, "sent_pairs": [], "model_ready": False}
    ob = masker.Outbound("액션 링 작업", kind)
    task = ASSIST_TASK[kind].format(option=option or "합니다체")
    body = f"{task}\n\n[글]\n{ob(text, label='고른 글')}"
    if evidence:
        body += "\n\n[근거]\n" + "\n".join(
            f"- ({e['date']} · {ob(e['title'] or '')}) {ob(e['text'] or '')}" for e in evidence)
    attempts, raw = caller.chat(body, json_mode=False)
    result = masker.restore((raw or "").strip().strip('"').strip()) if raw else None
    ss = caller.send_summary()
    return {"kind": kind, "result": result, "error": None if raw else (caller.last_error or "답을 받지 못했어요"),
            "evidence": evidence, "sent_pairs": ob.pairs(), "masked_text": ob(text),
            "checked": ss["checked"], "blocked": ss["blocked"], "attempts": attempts,
            "model": caller.model, "model_ready": True, "ms": int((time.time() - t0) * 1000)}
