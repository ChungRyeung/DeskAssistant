"""Qwen(OpenAI 호환 /chat/completions) 호출.

보내기 직전 검사(masker.outbound_check)를 거친 요청만 보낸다. 걸리면 보내지 않는다.
판정(judge)·묻기·액션 링 작업(answer)이 같이 쓴다.
"""
import json
import re
import time
import urllib.error
import urllib.request

import config
import masker

# 추론형 모델은 temperature·seed 를 거절한다
REASONING_MODEL = re.compile(r"^(gpt-5|gpt-6|o\d)", re.I)

FAIL_TEXT = {
    "MASKING_BLOCKED": "실명이 섞여 보내지 않았어요",
    "AUTH": "판정 모델 키가 틀렸거나 권한이 없어요",
    "TIMEOUT": "판정 모델이 제때 답하지 않았어요",
    "CONNECTION": "판정 모델에 연결하지 못했어요",
    "HTTP": "판정 모델 서버가 오류를 돌려줬어요",
    "BAD_JSON": "판정 모델 응답을 읽지 못했어요",
}
FATAL = {"AUTH"}

# 400 응답 본문에 이 말이 있으면 응답 형식(json_schema)을 거절한 것으로 본다
_FORMAT_REJECT = re.compile(r"response_format|json_schema|\bschema\b|structured output", re.I)
# 형식을 json_object 로 바꾼 (base, model). 프로세스 메모리에만 둔다
_FORMAT_FALLBACK = set()


# ── 모델 호출자 ─────────────────────────────────────────
class QwenCaller:
    def __init__(self, system, schema=None):
        s = config.load_settings()
        self.key = config.qwen_api_key()
        self.base = (s.get("qwen_base_url") or "").rstrip("/")
        self.model = s.get("qwen_model") or "qwen"
        mode = s.get("qwen_response_mode") or "json_schema"
        if mode == "json_schema" and (self.base, self.model) in _FORMAT_FALLBACK:
            mode = "json_object"
        self.mode = mode
        self.system, self.schema = system, schema
        self.tokens = 0
        self.last_error = None
        self.last_code = None
        self.fatal = None
        self.calls = []

    @property
    def ready(self):
        return bool(self.key and self.base)

    @property
    def usable(self):
        return self.ready and not self.fatal

    def _post(self, body):
        req = urllib.request.Request(
            f"{self.base}/chat/completions",
            data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
            headers={"Authorization": f"Bearer {self.key}",
                     "Content-Type": "application/json"},
            method="POST")
        with urllib.request.urlopen(req, timeout=25) as r:
            return json.loads(r.read().decode("utf-8"))

    def _fail(self, rec, code, detail=None):
        rec["code"] = code
        if detail:
            rec["detail"] = str(detail)[:160]
        self.last_code = code
        self.last_error = FAIL_TEXT[code] + (f" ({rec['detail']})" if detail else "")
        if code in FATAL:
            self.fatal = code

    def _check(self, body, rec):
        t0 = time.time()
        r = masker.outbound_check(json.dumps(body, ensure_ascii=False))
        rec["check_ms"] += int((time.time() - t0) * 1000)
        rec["checked"] = True
        if not r.get("ok"):
            rec["problems"] = r.get("problems") or []
            return False
        return True

    def _format(self, mode):
        if mode == "json_schema" and self.schema:
            return {"type": "json_schema",
                    "json_schema": {"name": "judge_verdict", "strict": True,
                                    "schema": self.schema}}
        return {"type": "json_object"}

    def _send(self, body, rec):
        t0 = time.time()
        rec["sent"] = True
        try:
            return self._post(body), None
        except urllib.error.HTTPError as e:
            try:
                text = e.read().decode("utf-8", errors="replace")
            except Exception:
                text = ""
            return None, ("http", e.code, text)
        except urllib.error.URLError as e:
            if isinstance(e.reason, TimeoutError):
                return None, ("timeout", None, str(e.reason))
            rec["sent"] = False
            return None, ("connection", None, str(e.reason))
        except TimeoutError as e:
            return None, ("timeout", None, str(e))
        except ValueError as e:
            return None, ("bad_json", None, str(e))
        except Exception as e:
            return None, ("other", None, str(e))
        finally:
            rec["http_ms"] += int((time.time() - t0) * 1000)

    def _fail_from(self, rec, err):
        kind, code, text = err
        if kind == "http":
            self._fail(rec, "AUTH" if code in (401, 403) else "HTTP", f"HTTP {code} {text}".strip())
        elif kind == "timeout":
            self._fail(rec, "TIMEOUT", text)
        elif kind == "connection":
            self._fail(rec, "CONNECTION", text)
        elif kind == "bad_json":
            self._fail(rec, "BAD_JSON", text)
        else:
            self._fail(rec, "HTTP", text)

    def chat(self, user_content, json_mode=True):
        rec = {"code": "OK", "sent": False, "checked": False, "check_ms": 0, "http_ms": 0}
        self.calls.append(rec)
        if self.fatal:
            rec["skipped"] = True
            self._fail(rec, self.fatal)
            return 0, None
        body = {"model": self.model,
                "messages": [{"role": "system", "content": self.system},
                             {"role": "user", "content": user_content}]}
        if not REASONING_MODEL.match(self.model):
            body["temperature"] = 0
            body["seed"] = 42
        mode = self.mode
        if json_mode:
            body["response_format"] = self._format(mode)
        if not self._check(body, rec):
            self._fail(rec, "MASKING_BLOCKED")
            return 0, None
        attempts = 1
        data, err = self._send(body, rec)
        if (err and err[0] == "http" and err[1] == 400 and json_mode
                and mode == "json_schema" and self.schema and _FORMAT_REJECT.search(err[2] or "")):
            self.mode = "json_object"
            _FORMAT_FALLBACK.add((self.base, self.model))
            body = {**body, "response_format": {"type": "json_object"}}
            rec["format_fallback"] = True
            if not self._check(body, rec):
                self._fail(rec, "MASKING_BLOCKED")
                return attempts, None
            attempts = 2
            data, err = self._send(body, rec)
        if err:
            self._fail_from(rec, err)
            return (attempts if rec["sent"] else 0), None
        self.tokens += (data.get("usage") or {}).get("total_tokens") or 0
        content = data["choices"][0]["message"]["content"]
        if not json_mode:
            return attempts, content
        s = (content or "").strip()
        s = re.sub(r"^```(?:json)?\s*", "", s)
        s = re.sub(r"\s*```$", "", s)
        try:
            return attempts, json.loads(s)
        except ValueError:
            self._fail(rec, "BAD_JSON", "JSON 아님")
            return attempts, None

    def judge(self, user_payload):
        return self.chat(json.dumps(user_payload, ensure_ascii=False))

    def send_summary(self):
        out = {"checked": 0, "blocked": 0, "sent": 0, "unverified": 0, "skipped": 0,
               "check_ms": 0, "http_ms": 0}
        for c in self.calls:
            out["checked"] += bool(c.get("checked"))
            out["blocked"] += c.get("code") == "MASKING_BLOCKED"
            out["sent"] += bool(c.get("sent"))
            out["unverified"] += bool(c.get("sent")) and not c.get("checked")
            out["skipped"] += bool(c.get("skipped"))
            out["check_ms"] += c.get("check_ms") or 0
            out["http_ms"] += c.get("http_ms") or 0
        return out
