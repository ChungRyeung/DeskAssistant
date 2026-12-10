"""회귀 시험. 저장소 뿌리에서: python -m unittest discover -s backend/tests

외부 전송 없음. 판정 모델은 고정 응답을 돌려주는 가짜 호출자로 바꿔 끼운다.
"""
import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

TMP = tempfile.mkdtemp(prefix="desk_test_")
os.environ["DESK_DATA_DIR"] = TMP
os.environ["RETRIEVAL_BACKEND"] = "local"
os.environ.pop("QWEN_API_KEY", None)
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import config  # noqa: E402,F401
import judge  # noqa: E402
import masker  # noqa: E402
import retrieval  # noqa: E402
import seed  # noqa: E402
import share  # noqa: E402
import vault  # noqa: E402

FX = json.loads((HERE / "fixtures" / "regression.json").read_text(encoding="utf-8"))
Q, QWEN, EXPECT, REASON, TD = FX["Q"], FX["QWEN"], FX["EXPECT"], FX["REASON"], FX["TEST_DATA"]

REAL_CALLER = judge.QwenCaller


class FakeCaller:
    """QwenCaller 와 같은 모양. 호출마다 calls 에 보낸 것으로 기록하고 고정 응답을 돌려준다."""
    send_summary = REAL_CALLER.send_summary

    def __init__(self, case, ready=True):
        self.case = case
        self._ready = ready
        self.key = "TEST" if ready else None
        self.model = "fake"
        self.tokens = 0
        self.last_error = None
        self.last_code = None
        self.fatal = None
        self.calls = []

    @property
    def ready(self):
        return self._ready

    @property
    def usable(self):
        return self._ready and not self.fatal

    def judge(self, payload):
        self.calls.append({"code": "OK", "sent": True, "checked": True, "check_ms": 0, "http_ms": 0})
        return 1, QWEN.get(self.case)


def _run(case, draft=None, mode=None):
    fake = FakeCaller(case, ready=case != "C05")
    judge.QwenCaller = lambda *a, **k: fake
    try:
        if mode is None:
            mode = "single" if case.startswith("C") else "claims"
        return judge.check(Q[case] if draft is None else draft, mode), fake
    finally:
        judge.QwenCaller = REAL_CALLER


class Regression(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        seed.load(os.path.join(TMP, "seed"))
        retrieval.reload_local()

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(TMP, ignore_errors=True)

    def test_frozen_cases(self):
        for case, (status, judgment, evs, hist, attempts) in EXPECT.items():
            with self.subTest(case=case):
                out, _ = _run(case)
                self.assertEqual(out["status"], status)
                self.assertEqual(out["judgment"], judgment)
                self.assertEqual([e["evidence_id"] for e in out["evidence"]], evs)
                self.assertEqual([h["history_id"] for h in out["history"]], hist)
                self.assertEqual(out["qwen_attempts"], attempts)
                if case in REASON:
                    field, value = REASON[case]
                    self.assertEqual(out[field], value)

    def test_history_not_searched(self):
        t = TD["test_history_not_searched"]
        res = retrieval.search(t["query"], top_k=t["top_k"])
        for h in res["hits"]:
            self.assertNotIn(t["expect"]["no_hit_content_contains"], h["content"])

    def test_mask_model_in_use(self):
        """사전학습 마스킹 모델이 연결되어 이름·회사를 직접 찾는다 (규칙만으로 돌지 않는다)."""
        st = masker.engine_status()
        self.assertEqual(st["engine"], "model", st.get("error"))
        found = {f["real"]: f for f in masker.detect("누리솔 검수팀 박서윤 매니저에게 시안을 보냈어요.")}
        self.assertEqual((found["누리솔"]["engine"], found["누리솔"]["kind"]), ("model", "ORG"))
        self.assertEqual((found["박서윤"]["engine"], found["박서윤"]["kind"]), ("model", "PERSON"))

    def test_hold_queue(self):
        # 보류함 흐름(보류 → 결정 → 기억)을 본다. 마스킹 모델은 '누리솔'을 회사로 확신해 보류하지 않으므로
        # 이 시험만 규칙 경로(애매한 회사 단서 → 보류)로 돌린다
        masker._try_model()
        saved = masker._model["ok"]
        masker._model["ok"] = False
        self.addCleanup(masker._model.__setitem__, "ok", saved)
        t = TD["test_hold_queue"]
        m = masker.mask(t["text"])
        self.assertIn(t["expect"]["masked_contains"], m["masked"])
        item = next(h for h in masker.holds() if h["text"] == t["expect"]["hold_text"])
        r = t["expect"]["resolve"]
        masker.resolve_hold(item["id"], r["decision"], remember=r["remember"])
        after = t["expect"]["after_resolve"]
        self.assertIn(after["masked_contains"], masker.mask(after["text"])["masked"])

    def test_masking_and_restore(self):
        t = TD["test_masking_and_restore"]
        out = judge.check(t["draft"], t["mode"])
        for s in t["expect"]["masked_draft_not_contains"]:
            self.assertNotIn(s, out["masked_draft"])
        self.assertIn(t["expect"]["items_claim_joined_contains"], " ".join(i["claim"] for i in out["items"]))
        final = next(s for s in out["steps"] if s["key"] == "final")
        self.assertEqual(final["ok"], t["expect"]["steps[key=final].ok"])
        r = t["expect"]["restore"]
        self.assertEqual(masker.restore(r["input"]), r["output"])

    def test_outdated_without_version_token(self):
        t = TD["test_outdated_without_version_token"]
        out, _ = _run(t["fake_case"], draft=t["draft"], mode=t["mode"])
        self.assertEqual(out["judgment"], t["expect"]["judgment"])
        self.assertTrue(out["history"][0]["history_id"].startswith(t["expect"]["history[0].history_id_startswith"]))

    def test_rule_reflects_immediately(self):
        t = TD["test_rule_reflects_immediately"]
        vault.add_rule(t["rule"])
        res = retrieval.search(t["query"], top_k=t["top_k"])
        self.assertTrue(any(h["_rec"]["kind"] == "rule" for h in res["hits"]))

    def test_outbound_gates_hide_known_names(self):
        """밖으로 나가는 문(판정·묻기·공유 요약·MCP·MCP 설정)에 아는 실명이 없어야 한다."""
        import mcp_server
        masker.mask("이번 일정은 누리솔 쪽 검수가 당겨져서 마감을 옮겼어요.")
        vault.add_rule("외부 공유는 박준호 님 확인 뒤에 한다.")
        r2t = json.loads((Path(TMP) / "private" / "mapping.json").read_text(encoding="utf-8"))["r2t"]
        reals = [k.split(":", 1)[1] for k in r2t]
        self.assertIn("김민지", reals)

        def leaks(text):
            return [r for r in reals if r and r in (text or "")]

        sent = []

        def fake_post(self_, body):
            sent.append(json.dumps(body, ensure_ascii=False))
            content = ('{"verdict":"CONFLICT","sentence_id":"S1","evidence_id":null,"quote":null}'
                       if body.get("response_format") else "인물_A 매니저에게 냅니다[1].")
            return {"choices": [{"message": {"content": content}}], "usage": {"total_tokens": 1}}

        saved = config.load_settings()
        os.environ["QWEN_API_KEY"] = "sk-test"
        config.save_settings({"qwen_base_url": "http://127.0.0.1:9/v1"})
        REAL_CALLER._post = fake_post
        try:
            judge.check("보고서 제출 담당자는 김민지 매니저다. 고객사 박준호 님(010-2345-6789)께 전달하세요.", "claims")
            judge.ask("김민지 매니저에게 보고서를 어떻게 내나요?")
        finally:
            del REAL_CALLER._post
            os.environ.pop("QWEN_API_KEY", None)
            config.save_settings({"qwen_base_url": saved.get("qwen_base_url") or ""})
        self.assertTrue(sent)
        for body in sent:
            self.assertEqual(leaks(body), [])
        s = share.summary()
        self.assertEqual(leaks(s["text"]), [])
        self.assertIn("인물_", s["text"])
        out = mcp_server.call("search_latest", {"query": "보고서 제출 담당자 김민지", "top_k": 5})
        out += mcp_server.call("list_documents", {})
        for n in mcp_server.call("list_documents", {}).splitlines():
            out += mcp_server.call("read_document", {"name": n})
        self.assertEqual(leaks(out), [])
        self.assertEqual(share.mcp_config()["engine"], "builtin")

    def test_share_summary_is_safe(self):
        t = TD["test_share_summary_is_safe"]["expect"]
        s = share.summary()
        self.assertEqual(s["check"]["ok"], t["check.ok"])
        self.assertNotIn(t["text_not_contains"], s["text"])
        self.assertIn(t["text_contains"], s["text"])


if __name__ == "__main__":
    unittest.main()
