"""회귀 시험. 저장소 뿌리에서: python -m unittest discover -s backend/tests

외부 전송 없음. 판정 모델은 고정 응답을 돌려주는 가짜 호출자로 바꿔 끼운다.
"""
import atexit
import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

TMP = str(sys.modules["config"].DATA_DIR) if "config" in sys.modules else tempfile.mkdtemp(prefix="desk_test_")
os.environ["DESK_DATA_DIR"] = TMP
atexit.register(shutil.rmtree, TMP, True)
os.environ["RETRIEVAL_BACKEND"] = "local"
os.environ.pop("QWEN_API_KEY", None)
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import config  # noqa: E402,F401
import answer  # noqa: E402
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
    judge.QwenCaller = answer.QwenCaller = lambda *a, **k: fake
    try:
        if mode is None:
            mode = "single" if case.startswith("C") else "claims"
        return judge.check(Q[case] if draft is None else draft, mode), fake
    finally:
        judge.QwenCaller = answer.QwenCaller = REAL_CALLER


class Regression(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        seed.load(os.path.join(TMP, "seed"))
        retrieval.reload_local()

    @classmethod
    def tearDownClass(cls):
        pass  # 같은 프로세스의 다른 시험이 같은 데이터 폴더를 쓸 수 있어 끝날 때 지운다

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

    def test_hold_queue(self):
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

    def test_share_summary_is_safe(self):
        t = TD["test_share_summary_is_safe"]["expect"]
        s = share.summary()
        self.assertEqual(s["check"]["ok"], t["check.ok"])
        self.assertNotIn(t["text_not_contains"], s["text"])
        self.assertIn(t["text_contains"], s["text"])


if __name__ == "__main__":
    unittest.main()
