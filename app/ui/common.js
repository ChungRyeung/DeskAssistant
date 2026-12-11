// 메인 창과 액션 링이 같이 쓰는 도우미. 서버 주소·토큰은 Electron 에서 받는다
// (브라우저로 열 때는 ?token= 으로 받는다).
(function () {
  const D = window.desk || null;
  let cfg = null;

  async function config() {
    if (cfg) return cfg;
    if (D) cfg = await D.config();
    else cfg = { token: new URLSearchParams(location.search).get('token') || sessionStorage.getItem('desk-token') || '', port: location.port };
    if (!D && cfg.token) { try { sessionStorage.setItem('desk-token', cfg.token); } catch (_) {} }
    return cfg;
  }

  async function api(path, body, method) {
    const c = await config();
    const r = await fetch(path, {
      method: method || (body !== undefined ? 'POST' : 'GET'),
      headers: { 'Content-Type': 'application/json', 'X-Desk-Token': c.token },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
    return data;
  }

  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

  function icon(name, cls = '') {
    const body = (window.ICONS || {})[name] || '';
    return `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
  }

  function md(dateStr) {
    if (!dateStr) return '';
    const m = String(dateStr).match(/(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${+m[2]}월 ${+m[3]}일` : String(dateStr);
  }
  function mdTs(ts) {
    if (!ts) return '';
    const d = new Date(ts * 1000);
    return `${d.getMonth() + 1}월 ${d.getDate()}일`;
  }
  function ago(ts) {
    if (!ts) return '';
    const s = Math.max(0, Date.now() / 1000 - ts);
    if (s < 60) return '방금';
    if (s < 3600) return `${Math.floor(s / 60)}분 전`;
    if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
    return `${Math.floor(s / 86400)}일 전`;
  }
  const sec = (ms) => `${((ms || 0) / 1000).toFixed(1)}초`;

  // 글에서 spans [{start,end,hold}] 자리에 밑줄을 친다
  function markSpans(text, spans) {
    if (!spans || !spans.length) return esc(text);
    let out = '';
    let pos = 0;
    for (const s of [...spans].sort((a, b) => a.start - b.start)) {
      if (s.start < pos) continue;
      out += esc(text.slice(pos, s.start));
      out += `<span class="pii${s.hold ? ' hold' : ''}" title="${esc(s.label || s.kind || '')}">${esc(text.slice(s.start, s.end))}</span>`;
      pos = s.end;
    }
    return out + esc(text.slice(pos));
  }

  // 실명 목록 [{real}] 을 글에서 찾아 밑줄 (가린 쌍 표시용)
  function markReals(text, pairs) {
    const reals = [...new Set((pairs || []).map((p) => p.real).filter((r) => r && r.length >= 2))].sort((a, b) => b.length - a.length);
    if (!reals.length) return esc(text);
    const re = new RegExp(reals.map((r) => r.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
    let out = '';
    let pos = 0;
    let m;
    while ((m = re.exec(text))) {
      out += esc(text.slice(pos, m.index)) + `<span class="pii">${esc(m[0])}</span>`;
      pos = m.index + m[0].length;
    }
    return out + esc(text.slice(pos));
  }

  function toast(msg, ms = 2200) {
    const t = document.createElement('div');
    t.className = 'toast';
    t.setAttribute('role', 'status');
    t.innerHTML = msg;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), ms);
  }

  async function copy(text) {
    if (D) await D.copy(text);
    else await navigator.clipboard.writeText(text);
  }

  async function openPath(p) {
    if (!p) return toast('원본 파일 경로가 없어요');
    if (!D) return toast('앱에서만 원본을 열 수 있어요');
    const r = await D.openPath(p);
    if (r && r.error) toast(esc(r.error));
  }

  const KIND = { CONFLICT: '충돌', OUTDATED_REF: '구버전', NORMAL: '정상', NO_EVIDENCE: '근거 없음', RETRIEVAL_ONLY: '근거만', BLOCKED: '보내지 않음' };
  const KIND_TITLE = {
    CONFLICT: '최신 기준과 달라요', OUTDATED_REF: '예전 기준을 따르고 있어요', NORMAL: '최신 기준과 같아요',
    NO_EVIDENCE: '기록에서 근거를 찾지 못했어요', RETRIEVAL_ONLY: '근거만 찾았어요 (판정 못 함)', BLOCKED: '보내지 않았어요',
  };
  const DEGRADED = {
    QWEN_KEY_MISSING: 'Qwen 키가 없어 판정하지 않고 근거만 보여요',
    QWEN_AUTH: '판정 모델 키가 틀렸거나 권한이 없어요',
    QWEN_TIMEOUT: '판정 모델이 제때 답하지 않았어요',
    QWEN_TRANSPORT_ERROR: '판정 모델에 연결하지 못했어요',
    QWEN_BAD_JSON: '판정 모델 응답을 읽지 못했어요',
    MASKING_BLOCKED: '실명이 섞여 보내지 않았어요',
    QUOTE_UNVERIFIED: '판정 모델이 고른 근거를 확인하지 못했어요',
  };

  window.Desk = { api, config, esc, icon, md, mdTs, ago, sec, markSpans, markReals, toast, copy, openPath, KIND, KIND_TITLE, DEGRADED, native: D };
})();
