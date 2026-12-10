"""로컬 마스킹 모델(ONNX int8, 토큰 분류) 실행기.

저장소의 mask_model/ 을 그대로 쓴다. torch 없이 onnxruntime + tokenizers + numpy 만 필요하다.
패키지나 모델 파일이 없으면 available() 이 False 이고, masker 는 정형 규칙만으로 가린다.

점수 = 구간에서 가장 약한 토큰의 "개인정보일 확률"(1 - P(O)).
  점수 >= tau_high(0.65)            → 가림
  tau_low(0.01) <= 점수 < tau_high  → 가리고 보류함으로
  유형 확률 최고값 < type_ambiguity → 점수와 관계없이 보류함
"""
import hashlib
import json
import re
import threading
import time
from collections import OrderedDict
from pathlib import Path

MAX_TOKENS = 1024
STRIDE = 128
WEIGHTS = "model.int8.onnx"
_JOSA = re.compile(r"(으로|에서|에게|께서|까지|부터|이랑|하고|이나|은|는|이|가|을|를|에|의|와|과|로|도|만|랑|나)$")
_HAS_CONTENT = re.compile(r"[0-9A-Za-z가-힣]")

_state = {"dir": None, "ok": False, "loading": False, "error": None, "loaded_at": None,
          "load_ms": None}
_model = {}
_lock = threading.RLock()
_cache = OrderedDict()
_CACHE_MAX = 20000


def _read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def _find(model_dir, name):
    """model_onnx/ 안이나 그 부모(mask_model/)에서 파일을 찾는다."""
    d = Path(model_dir)
    for c in (d / name, d.parent / name):
        if c.is_file():
            return c
    return None


def status():
    with _lock:
        return dict(_state)


def available():
    return _state["ok"]


def load(model_dir, threads=4):
    """모델을 불러온다. 실패하면 이유를 status()['error'] 에 남기고 False."""
    with _lock:
        if _state["ok"] and _state["dir"] == str(model_dir):
            return True
        _state.update(dir=str(model_dir), ok=False, loading=True, error=None)
    t0 = time.time()
    try:
        d = Path(model_dir)
        weights = d / WEIGHTS
        if not weights.is_file():
            raise FileNotFoundError(f"모델 파일이 없어요: {weights}")
        if weights.stat().st_size < 1_000_000:
            raise RuntimeError("모델 파일이 Git LFS 포인터예요 (git lfs pull 필요)")
        try:
            import numpy as np
            import onnxruntime as ort
            from tokenizers import Tokenizer
        except ImportError as e:
            raise RuntimeError(f"파이썬 패키지가 없어요: {e.name} (pip install -r requirements.txt)")
        tok = Tokenizer.from_file(str(d / "tokenizer.json"))
        tok.no_padding()
        # 자동 자르기는 일부 버전에서 긴 글의 뒤쪽을 빠뜨린다. 전체를 토큰으로 만든 뒤 창으로 나눈다
        tok.no_truncation()
        window_len = MAX_TOKENS - tok.num_special_tokens_to_add(False)
        labels = _read_json(d / "config.json")["id2label"]
        labels = [labels[str(i)] for i in range(len(labels))]
        th = _read_json(d / "thresholds.json")
        groups_p = _find(d, "label_groups.json")
        allow_p = _find(d, "allowlist.json")
        groups = _read_json(groups_p) if groups_p else {"groups": {}, "mask": []}
        allow = _read_json(allow_p) if allow_p else {}
        opts = ort.SessionOptions()
        # 코어 수보다 스레드를 많이 주면 오히려 크게 느려진다
        import os
        # 절반 코어까지만 쓴다: 모델이 도는 동안에도 다른 프로그램·화면이 버벅이지 않게
        opts.intra_op_num_threads = max(1, min(int(threads), (os.cpu_count() or 2) // 2))
        opts.inter_op_num_threads = 1
        # AVX2 CPU에서 동적 int8 행렬곱 중간값 포화로 점수가 틀어지는 것을 막는다
        opts.add_session_config_entry("session.x64quantprecision", "1")
        sess = ort.InferenceSession(str(weights), opts, providers=["CPUExecutionProvider"])
        entities = sorted({lb.split("-", 1)[1] for lb in labels if lb != "O"})
        with _lock:
            _model.clear()
            _model.update(
                np=np, tok=tok, sess=sess, labels=labels, outside=labels.index("O"),
                entities=entities, window_len=window_len,
                b_idx=np.array([labels.index(f"B-{e}") for e in entities]),
                i_idx=np.array([labels.index(f"I-{e}") for e in entities]),
                ent_idx={e: [i for i, lb in enumerate(labels) if lb != "O" and lb.split("-", 1)[1] == e]
                         for e in entities},
                tau_low=float(th.get("tau_low", 0.01)), tau_high=float(th.get("tau_high", 0.65)),
                type_amb=float(th.get("type_ambiguity", 0.7)),
                group_of={lb: g for g, members in groups.get("groups", {}).items() for lb in members},
                masked_groups=set(groups.get("mask", [])),
                allow_exact={g: set(v) for g, v in (allow.get("exact") or {}).items()},
                allow_pat={g: [re.compile(p) for p in v] for g, v in (allow.get("patterns") or {}).items()},
            )
            _state.update(ok=True, loading=False, error=None, loaded_at=time.time(),
                          load_ms=int((time.time() - t0) * 1000))
        return True
    except Exception as e:
        with _lock:
            _state.update(ok=False, loading=False, error=str(e)[:200])
        return False


def thresholds():
    return {"tau_low": _model.get("tau_low", 0.01), "tau_high": _model.get("tau_high", 0.65),
            "type_ambiguity": _model.get("type_amb", 0.7)}


def _token_probs(text):
    np, tok, sess, outside = _model["np"], _model["tok"], _model["sess"], _model["outside"]
    enc = tok.encode(text, add_special_tokens=False)
    enc.truncate(_model["window_len"], stride=STRIDE)
    first = tok.post_process(enc, add_special_tokens=True)
    best = {}
    for window in [first, *first.overflowing]:
        ids = np.array([window.ids], dtype=np.int64)
        logits = sess.run(["logits"], {"input_ids": ids, "attention_mask": np.ones_like(ids)})[0][0]
        logits = logits.astype(np.float32)
        exp = np.exp(logits - logits.max(axis=-1, keepdims=True))
        probs = exp / exp.sum(axis=-1, keepdims=True)
        for (start, end), p in zip(window.offsets, probs):
            while start < end and text[start].isspace():
                start += 1
            if start >= end:
                continue
            prev = best.get((start, end))
            if prev is None or p[outside] < prev[outside]:
                best[(start, end)] = p
    return [(s, e, best[(s, e)]) for s, e in sorted(best)]


def _allowed(value, group):
    value = value.strip()
    cands = [value]
    stripped = _JOSA.sub("", value)
    if len(stripped) >= 2:
        cands.append(stripped)
    exact = _model["allow_exact"].get(group, set())
    pats = _model["allow_pat"].get(group, [])
    return any(c in exact or any(p.fullmatch(c) for p in pats) for c in cands)


def _inside_number(text, start, end):
    if not text[start:end].isdigit():
        return False
    return (start > 0 and text[start - 1].isdigit()) or (end < len(text) and text[end].isdigit())


_recent = []          # (글, 결과) 최근에 훑은 긴 글. 그 일부(문장)는 다시 돌리지 않고 잘라 쓴다
_RECENT_MAX = 6
_disk = {"path": None, "dirty": 0}


def use_disk_cache(path):
    """훑은 결과를 디스크에 남겨 다음 실행에도 쓴다(내 PC 안, 원문 대신 위치·점수만 저장)."""
    _disk["path"] = Path(path)
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        if isinstance(data, dict):
            with _lock:
                for k, v in list(data.items())[-_CACHE_MAX:]:
                    _cache[k] = v
    except (OSError, ValueError):
        pass


def flush_cache():
    if not _disk["path"] or not _disk["dirty"]:
        return
    with _lock:
        data = dict(list(_cache.items())[-_CACHE_MAX:])
        _disk["dirty"] = 0
    tmp = _disk["path"].with_suffix(".tmp")
    tmp.write_text(json.dumps(data), encoding="utf-8")
    tmp.replace(_disk["path"])


def _from_recent(text):
    for big, spans in reversed(_recent):
        if len(big) > len(text):
            at = big.find(text)
            if at >= 0:
                end = at + len(text)
                return [{**sp, "start": sp["start"] - at, "end": sp["end"] - at}
                        for sp in spans if sp["start"] >= at and sp["end"] <= end]
    return None


def scan(text):
    """[{start, end, label, score, type_conf, probs: {entity: p}, hold}] — 가릴 묶음만."""
    if not _state["ok"] or not text or not text.strip():
        return []
    key = hashlib.sha1(text.encode("utf-8")).hexdigest()
    with _lock:
        if key in _cache:
            _cache.move_to_end(key)
            return [dict(x) for x in _cache[key]]
        cut = _from_recent(text)
    if cut is not None:
        return cut
    M = _model
    np = M["np"]
    found = []
    cur = None
    for start, end, p in _token_probs(text):
        score = 1.0 - float(p[M["outside"]])
        if score < M["tau_low"]:
            cur = None
            continue
        best_i = max((i for i in range(len(M["labels"])) if i != M["outside"]), key=lambda i: p[i])
        tag, entity = M["labels"][best_i].split("-", 1)
        mass = p[M["b_idx"]] + p[M["i_idx"]]
        mass = mass / max(float(mass.sum()), 1e-9)
        if cur and cur["label"] == entity and tag != "B" and start <= cur["end"] + 1:
            cur["end"] = end
            cur["score"] = min(cur["score"], score)
            cur["mass"] = cur["mass"] + mass
            cur["n"] += 1
        else:
            cur = {"start": start, "end": end, "label": entity, "score": score,
                   "mass": mass.astype(np.float64), "n": 1}
            found.append(cur)
    out = []
    ents = M["entities"]
    for f in found:
        value = text[f["start"]:f["end"]]
        group = M["group_of"].get(f["label"])
        if group not in M["masked_groups"] or not _HAS_CONTENT.search(value):
            continue
        if _inside_number(text, f["start"], f["end"]) or _allowed(value, group):
            continue
        avg = f["mass"] / f["n"]
        type_conf = float(avg.max())
        probs = {ents[i]: round(float(avg[i]), 4) for i in np.argsort(-avg)[:3] if avg[i] >= 0.01}
        hold = f["score"] < M["tau_high"] or type_conf < M["type_amb"]
        out.append({"start": f["start"], "end": f["end"], "label": f["label"],
                    "score": round(f["score"], 4), "type_conf": round(type_conf, 4),
                    "probs": probs, "hold": hold})
    with _lock:
        _cache[key] = out
        while len(_cache) > _CACHE_MAX:
            _cache.popitem(last=False)
        _disk["dirty"] += 1
        if len(text) >= 40:
            _recent.append((text, out))
            del _recent[:-_RECENT_MAX]
    return [dict(x) for x in out]
