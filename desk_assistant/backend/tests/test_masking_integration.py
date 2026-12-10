"""연동 테스트: 외부 API 를 가짜로 바꾸고, 실제로 나가는 바이트에 원문이 없는지 본다.

Caller 는 백엔드의 LLM 호출부와 같은 모양(_post(body) -> dict)으로, 연결 코드 두 줄이 들어 있다.
"""
import json
import sys
import unittest
import urllib.request
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from masking import MaskConfig, MaskingError, Masker, MaskSession, load_masker  # noqa: E402

SECRETS = ["김민수", "010-1234-5678", "minsu@example.com", "900101-1234567"]


class Caller:
    def __init__(self, masker):
        self.masker = masker

    def _post(self, body):
        session = MaskSession(self.masker)
        body = session.mask_body(body)
        req = urllib.request.Request("http://llm.invalid/v1/chat/completions",
                                     data=json.dumps(body, ensure_ascii=False).encode("utf-8"))
        with urllib.request.urlopen(req, timeout=5) as r:
            return json.loads(r.read().decode("utf-8")), session


def request_body():
    payload = {
        "claim": "김민수 팀장 연락처 010-1234-5678 로 배포를 알립니다.",
        "candidates": [{"sentence_id": "S1", "text": "배포 알림은 minsu@example.com 으로 보낸다."}],
        "phone": "010-1234-5678",
    }
    return {"model": "qwen", "temperature": 0, "messages": [
        {"role": "system", "content": "너는 규정 심사기다."},
        {"role": "user", "content": json.dumps(payload, ensure_ascii=False)},
        {"role": "user", "content": [{"type": "text", "text": "김민수 팀장 주민번호는 900101-1234567 이다."}]},
    ]}


def fake_response(content):
    response = mock.MagicMock()
    response.__enter__.return_value.read.return_value = json.dumps({"choices": [{"message": {"content": content}}]}).encode()
    return response


class IntegrationMixin:
    masker: Masker

    def send(self, body):
        with mock.patch("urllib.request.urlopen", return_value=fake_response("인물_A에게 알렸습니다.")) as urlopen:
            response, session = Caller(self.masker)._post(body)
        return urlopen.call_args.args[0].data.decode("utf-8"), response, session

    def test_payload_has_no_raw_pii(self):
        sent, _, _ = self.send(request_body())
        for secret in SECRETS:
            self.assertNotIn(secret, sent)

    def test_structure_and_ids_survive(self):
        sent = json.loads(self.send(request_body())[0])
        self.assertEqual(sent["model"], "qwen")
        payload = json.loads(sent["messages"][1]["content"])
        self.assertEqual(payload["candidates"][0]["sentence_id"], "S1")
        self.assertEqual(sorted(payload), ["candidates", "claim", "phone"])

    def test_original_body_not_modified(self):
        body = request_body()
        self.send(body)
        self.assertEqual(body, request_body())

    def test_response_can_be_restored_for_display(self):
        _, response, session = self.send({"messages": [{"role": "user", "content": "김민수 팀장에게 알려줘"}]})
        shown = session.restore(response["choices"][0]["message"]["content"])
        self.assertEqual(shown, "김민수에게 알렸습니다.")


class RulesOnlyTest(IntegrationMixin, unittest.TestCase):
    """모델을 끈 상태."""

    @classmethod
    def setUpClass(cls):
        cls.masker = load_masker(MaskConfig(model_enabled=False))


@unittest.skipUnless(MaskConfig.from_env().model_enabled and MaskConfig.from_env().has_weights, "모델이 없거나 꺼져 있음")
class ModelTest(IntegrationMixin, unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.masker = load_masker(MaskConfig.from_env())


class FailClosedTest(unittest.TestCase):
    def test_nothing_is_sent_when_masking_fails(self):
        class Broken(Masker):
            def detect(self, text):
                raise ValueError(text)

        with mock.patch("urllib.request.urlopen") as urlopen, self.assertRaises(MaskingError) as caught:
            Caller(Broken())._post(request_body())
        urlopen.assert_not_called()
        self.assertNotIn("김민수", str(caught.exception))


if __name__ == "__main__":
    unittest.main()
