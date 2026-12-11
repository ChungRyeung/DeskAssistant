"""앱 > 검열 > Qwen 흐름 시험. 저장소 뿌리에서: python -m unittest discover -s backend/tests

- 내 PC 안(볼트·latest·검색·관련 문서)은 원문 그대로다.
- Qwen 으로 나가는 요청 본문에는 실명·연락처가 없다(보내기 직전에 가림).
- 가명 요약·MCP 응답도 나가기 직전에 가려진다.
외부 전송은 없다. HTTP 는 가짜 _post 로 바꿔 끼워 보낸 본문만 모은다.
"""
import atexit
import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

TMP = str(sys.modules["config"].DATA_DIR) if "config" in sys.modules else tempfile.mkdtemp(prefix="desk_masklast_")
os.environ["DESK_DATA_DIR"] = TMP
atexit.register(shutil.rmtree, TMP, True)
os.environ["RETRIEVAL_BACKEND"] = "local"
os.environ["DESK_NO_DOTENV"] = "1"
os.environ["MASK_MODEL_ENABLED"] = "0"
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import config  # noqa: E402
import answer  # noqa: E402
import judge  # noqa: E402
import masker  # noqa: E402
import mcp_server  # noqa: E402
import retrieval  # noqa: E402
import seed  # noqa: E402
import share  # noqa: E402
import vault  # noqa: E402

REAL = ["김민지", "이도윤", "최서연", "박준호"]
SENT = []
REAL_CALLER = judge.QwenCaller


class CapturingCaller(REAL_CALLER):
    def __init__(self, *a, **k):
        super().__init__(*a, **k)
        self.key = "TEST"
        self.base = "http://example.invalid/v1"

    def _post(self, body):
        SENT.append(body)
        if body.get("response_format"):
            content = '{"verdict":"CONFLICT","sentence_id":"S1","evidence_id":null,"quote":null}'
        else:
            content = "보고서는 인물_A 매니저에게 목요일 18시까지 공유 드라이브 링크로 냅니다 [1]."
        return {"choices": [{"message": {"content": content}}], "usage": {"total_tokens": 5}}


class MaskLast(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        seed.load(os.path.join(TMP, "seed"))
        retrieval.reload_local()
        judge.QwenCaller = answer.QwenCaller = CapturingCaller

    @classmethod
    def tearDownClass(cls):
        judge.QwenCaller = answer.QwenCaller = REAL_CALLER
        pass  # 같은 프로세스의 다른 시험이 같은 데이터 폴더를 쓸 수 있어 끝날 때 지운다

    def setUp(self):
        SENT.clear()

    def test_vault_keeps_originals(self):
        text = "\n".join(p.read_text(encoding="utf-8") for p in config.LATEST.glob("*.md"))
        self.assertIn("김민지", text)
        self.assertNotIn("인물_", text)
        body = "\n".join(v.get("body") or "" for d in vault.catalog().values() for v in d["versions"])
        self.assertIn("김민지", body)
        self.assertTrue(all(v.get("plain") for d in vault.catalog().values() for v in d["versions"]))

    def test_search_uses_originals(self):
        hits = retrieval.search("김민지 매니저에게 보고서 제출", 3)["hits"]
        self.assertTrue(any("김민지" in h["content"] for h in hits))

    def test_check_masks_only_outbound(self):
        draft = "보고서는 김민지 매니저(010-1234-5678)에게 금요일 17시까지 PDF로 냅니다."
        out = judge.check(draft)
        self.assertTrue(SENT, "Qwen 으로 요청이 나가야 한다")
        sent = json.dumps(SENT, ensure_ascii=False)
        for r in REAL + ["010-1234-5678"]:
            self.assertNotIn(r, sent)
        self.assertIn("인물_", sent)
        # 화면 결과는 원문
        self.assertIn("김민지", " ".join(i["claim"] for i in out["items"]))
        self.assertTrue(any(p["real"] == "김민지" for p in out["sent_pairs"]))
        keys = [s["key"] for s in out["steps"]]
        self.assertEqual(keys, ["retrieve", "mask", "final", "judge", "restore"])
        self.assertEqual(next(s for s in out["steps"] if s["key"] == "final")["verdict"], "통과")

    def test_related_stays_local(self):
        out = answer.related("김민지 매니저 보고서 마감", 4)
        self.assertFalse(SENT)
        self.assertTrue(any("김민지" in it["quote"] for it in out["items"]))

    def test_ask_masks_question_and_sources(self):
        out = answer.ask("김민지 매니저에게 보고서를 언제까지 내?")
        sent = json.dumps(SENT, ensure_ascii=False)
        self.assertTrue(SENT)
        for r in REAL:
            self.assertNotIn(r, sent)
        self.assertIn("김민지", out["answer"] or "")
        self.assertNotIn("김민지", out["masked_question"])

    def test_share_summary_masked(self):
        s = share.summary()
        for r in REAL:
            self.assertNotIn(r, s["text"])
        self.assertTrue(s["check"]["ok"])

    def test_mcp_output_masked(self):
        txt = mcp_server.call("search_latest", {"query": "보고서 제출 김민지"})
        for r in REAL:
            self.assertNotIn(r, txt)

    def test_doc_detail_masked_preview(self):
        doc_id = next(k for k, d in vault.catalog().items() if "김민지" in (d["versions"][-1].get("body") or ""))
        import server
        d = server._doc_detail(doc_id, masked=True)
        self.assertIn("김민지", d["body_real"])
        self.assertNotIn("김민지", d["body_masked"])

    def test_draft_pairs_not_cut_by_evidence_pairs(self):
        """근거 조각 쌍이 많아도 초안의 쌍(이름·연락처)이 sent_pairs 에서 잘리지 않는다."""
        ob = masker.Outbound("시험", "시험")
        for i in range(12):
            ob(f"담당 회사는 테스트상사{i}주식회사이고 연락처는 010-1234-{5600 + i:04d} 입니다.")
        ob("김민지 매니저(010-9876-5432)에게 보냈습니다.")
        reals = [p["real"] for p in ob.pairs()]
        self.assertIn("010-9876-5432", reals)
        self.assertGreater(len(reals), 8)

    def test_ask_reports_send_failure(self):
        """키 오류처럼 보내지 못한 경우 '답을 찾지 못함'과 구분되게 error 를 돌려준다."""
        class FailingCaller(CapturingCaller):
            def _post(self, body):
                import io
                import urllib.error
                raise urllib.error.HTTPError("http://x", 401, "bad key", {}, io.BytesIO(b"bad key"))
        judge.QwenCaller = answer.QwenCaller = FailingCaller
        try:
            out = answer.ask("김민지 매니저에게 보고서를 언제까지 내?")
        finally:
            judge.QwenCaller = answer.QwenCaller = CapturingCaller
        self.assertIsNone(out["answer"])
        self.assertTrue(out.get("error"))

    def test_source_check_by_path_parts(self):
        import sources
        base = Path(TMP) / "srccheck"
        ok = base / "windows_backup" / "docs"
        bad = base / "AppData" / "Roaming"
        ok.mkdir(parents=True, exist_ok=True)
        bad.mkdir(parents=True, exist_ok=True)
        self.assertIsNone(sources.check_source(ok))
        self.assertTrue(sources.check_source(bad))


if __name__ == "__main__":
    unittest.main()
