"""마스커 단위 테스트. 모델 파일이 없으면 모델 테스트만 건너뛴다."""
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from masking import MaskConfig, Masker, MaskSession, RuleMasker, load_masker, restore  # noqa: E402
from masking.factory import HybridMasker  # noqa: E402

SAMPLE = "김민수 팀장에게 010-1234-5678로 전화하고 minsu@example.com으로 보내세요."
SECRETS = ["김민수", "010-1234-5678", "minsu@example.com"]
_ENV = MaskConfig.from_env()
HAS_MODEL = _ENV.model_enabled and _ENV.has_weights


class RuleMaskerTest(unittest.TestCase):
    def test_masks_and_returns_mapping(self):
        masked, mapping = RuleMasker().mask(SAMPLE)
        for secret in SECRETS:
            self.assertNotIn(secret, masked)
        self.assertEqual(sorted(mapping.values()), sorted(SECRETS))

    def test_structured_formats(self):
        for text, secret in [
            ("주민번호 900101-1234567 입니다", "900101-1234567"),
            ("카드 1234-5678-9012-3456", "1234-5678-9012-3456"),
            ("국민은행 계좌 123456-04-123456", "123456-04-123456"),
            ("password: hunter2hunter2", "hunter2hunter2"),
            ("키는 sk-abcdefghijklmnop1234 입니다", "sk-abcdefghijklmnop1234"),
        ]:
            with self.subTest(secret=secret):
                self.assertNotIn(secret, RuleMasker().mask(text)[0])

    def test_same_value_same_token(self):
        m = RuleMasker()
        first, mapping = m.mask("010-1234-5678 로 연락")
        second, mapping = m.mask("번호는 010-1234-5678 와 010-9999-8888", mapping)
        self.assertIn("전화_1", first)
        self.assertIn("전화_1", second)
        self.assertIn("전화_2", second)

    def test_name_found_once_is_masked_everywhere(self):
        masked, _ = RuleMasker().mask("김민수 팀장 확인. 김민수에게 전달.")
        self.assertNotIn("김민수", masked)

    def test_existing_token_like_text_is_not_reused(self):
        masked, mapping = RuleMasker().mask("전화_1 칸에 010-1234-5678 입력")
        self.assertNotIn("전화_1", mapping)
        self.assertEqual(restore(masked, mapping), "전화_1 칸에 010-1234-5678 입력")

    def test_plain_text_unchanged(self):
        text = "오늘 회의는 3시에 시작합니다."
        self.assertEqual(RuleMasker().mask(text), (text, {}))


class RestoreTest(unittest.TestCase):
    def test_round_trip(self):
        masked, mapping = RuleMasker().mask(SAMPLE)
        self.assertEqual(restore(masked, mapping), SAMPLE)

    def test_josa_follows_final_consonant(self):
        self.assertEqual(restore("인물_A가 왔고 인물_B는 갔다", {"인물_A": "김민정", "인물_B": "김민수"}), "김민정이 왔고 김민수는 갔다")

    def test_unknown_token_is_kept(self):
        self.assertEqual(restore("인물_Z 확인", {"인물_A": "김민수"}), "인물_Z 확인")


class FallbackTest(unittest.TestCase):
    def test_model_disabled(self):
        with self.assertLogs("masking", "WARNING"):
            self.assertEqual(load_masker(MaskConfig(model_enabled=False)).name, "rules")

    def test_model_missing(self):
        with tempfile.TemporaryDirectory() as d, self.assertLogs("masking", "WARNING"):
            masker = load_masker(MaskConfig(model_dir=Path(d)))
        self.assertEqual(masker.name, "rules")
        self.assertNotIn("010-1234-5678", masker.mask(SAMPLE)[0])

    def test_lfs_pointer_file(self):
        with tempfile.TemporaryDirectory() as d, self.assertLogs("masking", "WARNING"):
            Path(d, "model.int8.onnx").write_text("version https://git-lfs.github.com/spec/v1\n")
            self.assertEqual(load_masker(MaskConfig(model_dir=Path(d))).name, "rules")

    def test_inference_error_falls_back_without_logging_text(self):
        class Broken(Masker):
            def detect(self, text):
                raise ValueError(text)

        with self.assertLogs("masking", "WARNING") as logs:
            masked, _ = HybridMasker(Broken()).mask(SAMPLE)
        for secret in SECRETS:
            self.assertNotIn(secret, masked)
            self.assertNotIn(secret, "\n".join(logs.output))

    def test_session_repr_hides_values(self):
        session = MaskSession(RuleMasker())
        session.mask_text(SAMPLE)
        for secret in SECRETS:
            self.assertNotIn(secret, repr(session))


@unittest.skipUnless(HAS_MODEL, "모델이 없거나 꺼져 있음 (scripts/download_model 실행)")
class ModelTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.masker = load_masker(MaskConfig.from_env())

    def test_loads(self):
        self.assertEqual(self.masker.name, "model")

    def test_masks_sample(self):
        masked, mapping = self.masker.mask(SAMPLE)
        for secret in SECRETS:
            self.assertNotIn(secret, masked)
        self.assertEqual(restore(masked, mapping), SAMPLE)

    def test_name_without_title(self):
        # 호칭이 없는 이름은 규칙으로는 못 찾고 모델이 찾아야 한다
        self.assertNotIn("박서준", self.masker.mask("어제 박서준이랑 점심 먹었어.")[0])

    def test_long_text(self):
        text = "회의록 내용을 정리합니다. " * 400 + "담당은 박서준이고 연락처는 010-2222-3333 입니다."
        masked, _ = self.masker.mask(text)
        self.assertNotIn("박서준", masked)
        self.assertNotIn("010-2222-3333", masked)


if __name__ == "__main__":
    unittest.main()
