// 메인 창과 액션 링이 같이 쓰는 것: API 호출, 판정 종류, 결과 카드, 진행 문구
const DESK = { token: null };

async function deskBoot() {
  if (window.desk) {
    DESK.token = (await window.desk.config()).token;
  } else {
    // 브라우저로 열 때(서버만 띄운 경우): 주소의 ?token= 을 쓴다
    DESK.token = new URLSearchParams(location.search).get('token') || sessionStorage.getItem('deskToken');
    if (DESK.token) sessionStorage.setItem('deskToken', DESK.token);
  }
}

async function api(path, body) {
  const r = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Desk-Token': DESK.token || '' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try { data = await r.json(); } catch (_) { /* 본문 없음 */ }
  if (!r.ok) throw new Error((data && data.error) || `요청 실패 (${r.status})`);
  return data;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function toast(msg, ms = 2400) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), ms);
}

// 1초 미만은 시간을 쓰지 않는다
function secs(ms) {
  if (!ms || ms < 1000) return '';
  return `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)}초`;
}

function shortDate(d) {
  if (!d) return '';
  const m = String(d).match(/(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${+m[2]}월 ${+m[3]}일` : String(d);
}

function ago(ts) {
  if (!ts) return '';
  const s = Date.now() / 1000 - ts;
  if (s < 60) return '방금';
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  return `${Math.floor(s / 86400)}일 전`;
}

/* ───── 액션 링 버블 ─────
   링과 링 설정 화면이 같이 쓰는 기능 목록. 설정 ring.bubbles 에 기능 id 8개를 12시부터 시계 방향으로 둔다 */
const RING_FUNCS = {
  check: { icon: 'shield', label: '규칙 충돌 검사', desc: '고른 글을 최신 기준과 대조해요', group: 'DeskAssistant' },
  related: { icon: 'fileSearch', label: '연관 문서 찾기', desc: 'AutoRAG로 관련 문서를 찾아요', group: 'DeskAssistant' },
  rule: { icon: 'pencil', label: '한 줄 규칙으로 저장', desc: '고른 글을 규칙으로 남겨요', group: 'DeskAssistant' },
  share: { icon: 'copy', label: 'AI용 요약 복사', desc: '최신 기준을 가명 요약으로 복사해요', group: 'DeskAssistant' },
  pseudo_copy: { icon: 'eyeOff', label: '가명으로 복사', desc: '개인정보를 가명으로 바꿔 복사해요', group: 'DeskAssistant' },
  hold: { icon: 'inbox', label: '보류함', desc: '애매한 개인정보를 정해요', group: 'DeskAssistant' },
  history: { icon: 'history', label: '변경 이력', desc: '문서함에서 바뀐 이력을 봐요', group: 'DeskAssistant' },
  dashboard: { icon: 'monitor', label: '대시보드 열기', desc: '메인 창을 열어요', group: 'DeskAssistant' },
  ask: { icon: 'folderSearch', label: '파일 관리자에 묻기', desc: 'AutoRAG로 찾고 Qwen이 답해요', group: '파일 관리자 · AutoRAG' },
  reindex: { icon: 'refresh', label: '색인 지금 갱신', desc: 'AutoRAG 색인을 다시 만들어요', group: '파일 관리자 · AutoRAG' },
};
const RING_DEFAULT = ['check', 'related', 'rule', 'share', 'pseudo_copy', 'hold', 'history', 'ask'];
const RING_POS = ['위', '오른쪽 위', '오른쪽', '오른쪽 아래', '아래', '왼쪽 아래', '왼쪽', '왼쪽 위'];

// 설정 → 버블 8칸 { fn, label, icon } (비운 칸은 fn 이 '')
function ringSlots(ring) {
  const r = ring || {};
  const fns = Array.isArray(r.bubbles) && r.bubbles.length === 8 ? r.bubbles : RING_DEFAULT;
  return fns.map((fn, i) => {
    const f = RING_FUNCS[fn];
    return f
      ? { fn, label: (r.bubble_names || [])[i] || f.label, icon: (r.bubble_icons || [])[i] || f.icon, desc: f.desc }
      : { fn: '', label: '비어 있음', icon: 'plus', desc: '설정에서 기능을 넣어요' };
  });
}

// 마스킹 엔진 표시 이름 (서버 표기와 상관없이 같은 말로)
const ENGINE_KO = { model: '마스킹 모델', KoMask: 'KoMask', rules: '규칙만' };

// AutoRAG 상태: on | starting(아직 확인 전) | off
function ragState(ix) {
  ix = ix || {};
  if (ix.backend === 'autorag') return 'on';
  if (!ix.autorag || ix.autorag === 'NOT_CHECKED' || (ix.refreshing && !ix.indexed_at)) return 'starting';
  return 'off';
}

// Qwen 판정을 못 했을 때 그 이유 (숨기지 않는다)
const DEGRADED = {
  QWEN_TIMEOUT: 'Qwen 응답이 25초를 넘겨',
  QWEN_AUTH: 'Qwen API 키가 거절돼',
  QWEN_KEY_MISSING: '판정 모델 키가 없어',
  QWEN_TRANSPORT_ERROR: 'Qwen API에 연결하지 못해',
  QWEN_BAD_JSON: 'Qwen 응답 형식이 맞지 않아',
};

/* ───── 판정 종류 ───── */
const KIND = {
  BLOCKED: { ko: '보내지 않음', head: '밖으로 보내지 않았어요', cls: 'blocked' },
  CONFLICT: { ko: '충돌', head: '최신 기준과 달라요', cls: 'conflict' },
  OUTDATED_REF: { ko: '구버전', head: '예전 기준을 따르고 있어요', cls: 'outdated' },
  RETRIEVAL_ONLY: { ko: '근거만', head: '근거만 찾았어요', cls: 'noev' },
  NO_EVIDENCE: { ko: '근거 없음', head: '기록에 없어요', cls: 'noev' },
  NORMAL: { ko: '정상', head: '최신 기준과 같아요', cls: 'normal' },
};
const SEVERITY = ['BLOCKED', 'CONFLICT', 'OUTDATED_REF', 'RETRIEVAL_ONLY', 'NO_EVIDENCE', 'NORMAL'];
// 개인정보 종류 (가명 접두어와 같은 말)
const PII = { PERSON: '이름', ORG: '회사', PHONE: '전화', EMAIL: '이메일', ACCOUNT: '계좌', CARD: '카드', RRN: '주민번호', APIKEY: 'API 키', ADDRESS: '주소', PATH: '경로', HOLD: '보류', ID: '번호' };

/* ───── 결과 정리 ───── */
// 카드 순서: 초안 문장 순서 → 같은 문장 안에서는 심각도 순. 번호도 이 순서로 매긴다
function orderedItems(res) {
  const masked = res.masked_draft || '';
  const items = (res.items || []).map((it, i) => {
    const pos = masked.indexOf(it.claim_masked || '');
    return { ...it, _pos: pos < 0 ? 1e9 + i : pos };
  });
  items.sort((a, b) => a._pos - b._pos || SEVERITY.indexOf(a.kind) - SEVERITY.indexOf(b.kind));
  let prev = null;
  items.forEach((it, i) => {
    it._n = i + 1;
    it._same = prev !== null && prev === it.claim_masked; // 같은 문장의 둘째 카드부터
    prev = it.claim_masked;
  });
  return items;
}

function stepOf(res, key) { return (res.steps || []).find((s) => s.key === key) || null; }

// 가린 정보: 실명 → 가명 짝 (보류는 따로)
function maskPairs(res) {
  const seen = new Set();
  const out = [];
  for (const sp of res.spans || []) {
    const k = `${sp.real}|${sp.token}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(sp);
  }
  return out;
}

// 이 검사에서 AutoRAG·Qwen 이 실제로 무엇을 했는지 (부르지 않았으면 0회로, 로컬로 돌았으면 로컬로)
function callFacts(res) {
  const retr = stepOf(res, 'retrieve') || {};
  const judge = stepOf(res, 'judge') || {};
  const fin = stepOf(res, 'final') || {};
  const split = stepOf(res, 'split') || {};
  const backend = retr.backend || res.backend || 'none';
  const searches = split.claims || 0;
  const candidates = (res.items || []).reduce((n, it) => n + (it.candidates || []).length, 0);
  const out = {
    backend,
    autorag: backend.includes('autorag'),
    local: backend.includes('local'),
    searches,
    candidates,
    retrMs: retr.ms || 0,
    model: res.model || (res.model_ready ? judge.engine : null),
    calls: res.qwen_attempts || judge.attempts || 0,
    judgeMs: judge.ms || 0,
    verdict: fin.verdict || (res.status === 'BLOCKED' ? '차단' : '보낸 요청 없음'),
    checked: fin.checked || 0,
    blocked: fin.blocked || 0,
    unverified: fin.unverified || 0,
    sent: fin.sent || 0,
    draftMasked: maskPairs(res).filter((p) => !p.hold).length,
    // 새 순서(찾고 → 가리고 → 보냄)에서는 근거 조각도 보내기 직전에 가린다. 서버가 그 수를 주면 더한다
    chunkMasked: Number((stepOf(res, 'mask') || {}).chunk_spans ?? (stepOf(res, 'mask') || {}).evidence_spans ?? 0) || 0,
    holds: (res.holds || []).length,
  };
  out.masked = out.draftMasked + out.chunkMasked;
  return out;
}

/* ───── 같은 정보는 같은 모양으로 ───── */
// 짧은 사실 하나: 아이콘 + 글 (AI 공유의 검사 결과, 링 상태줄의 AutoRAG 경고)
function fact(ic, text, cls = '') {
  return `<span class="fact ${cls}">${icon(ic, 'sm')}<span>${text}</span></span>`;
}

function qwenName(model) {
  const m = String(model || '');
  return /^qwen/i.test(m) ? esc(m) : `${m ? esc(m) : 'Qwen'}`;
}

/* ───── 엔진 줄: AutoRAG Agent → 마스킹 모델 → Qwen API ─────
   AutoRAG·마스킹 모델·Qwen 이 무엇을 하는지는 어느 화면이든 이 줄 하나로 보인다.
   - 검사 전: 각 엔진의 준비 상태
   - 검사 중: 서버가 알려 준 단계의 엔진만 파랗게 켠다 (지금 도는 곳)
   - 검사 뒤: 이 검사에서 한 일 (횟수·시간). 숫자는 이 줄에만 둔다 */
const ENGINES = { search: ['search', 'AutoRAG Agent'], mask: ['shield', '마스킹 모델'], judge: ['cloud', 'Qwen API'] };

function engNode(key, state, sub, { compact = false } = {}) {
  const [ic, name] = ENGINES[key];
  const glyph = state === 'run' ? '<span class="spinner"></span>' : icon(ic, compact ? 'sm' : '');
  return `<div class="eng ${state}"><span class="eng-ic">${glyph}</span>
    <span class="eng-t"><b>${name}</b><small>${sub}</small></span></div>`;
}

function engRow(nodes, compact = false) {
  return `<div class="engines ${compact ? 'compact' : ''}">${nodes.join(`<span class="eng-arrow">${icon('arrow', 'sm')}</span>`)}</div>`;
}

// 서버 작업 단계 → 지금 도는 엔진. 검색 단계를 따로 알려 주지 않는 서버는 judge 단계에서 문장마다 찾고 판정하므로 둘 다 켠다
function liveStep(prev, job) {
  const live = { active: [], seen: [...((prev && prev.seen) || [])], searchStep: !!(prev && prev.searchStep), progress: (job && job.progress) || {} };
  const s = (job && job.step) || 'queued';
  if (/search|retriev/.test(s)) { live.active = ['search']; live.searchStep = true; }
  else if (/mask/.test(s)) live.active = ['mask'];
  else if (/judge/.test(s)) live.active = live.searchStep ? ['judge'] : ['search', 'judge'];
  live.active.forEach((k) => { if (!live.seen.includes(k)) live.seen.push(k); });
  return live;
}

function engineLine(status, { res = null, live = null, compact = false } = {}) {
  const st = status || {};
  const ix = st.index || {};
  const md = st.model || {};
  const m = st.masking || {};
  const node = (k, state, sub) => engNode(k, state, sub, { compact });
  if (res) {
    const f = callFacts(res);
    const t = (ms) => (secs(ms) ? ` · ${secs(ms)}` : '');
    const blocked = res.status === 'BLOCKED';
    const maskOk = !blocked && !f.unverified;
    return engRow([
      f.autorag || f.local
        ? node('search', 'done', f.local && !f.autorag ? `로컬 검색 ${f.searches}회` : `검색 ${f.searches}회${t(f.retrMs)}${f.local ? ' · 일부 로컬' : ''}`)
        : node('search', 'wait', '검색 안 함'),
      node('mask', maskOk ? 'done' : 'bad', `가명 ${f.masked}건 · ${maskOk ? '보내기 전 검사 통과' : (f.unverified ? `미확인 ${f.unverified}건` : '보내기 전에 막음')}`),
      f.calls ? node('judge', 'done', `${qwenName(f.model)} ${f.calls}회${t(f.judgeMs)}`) : node('judge', 'wait', 'Qwen 0회'),
    ], compact);
  }
  if (live) {
    const p = live.progress || {};
    const n = p.total ? ` · 문장 ${p.done || 0}/${p.total}` : '';
    const both = live.active.includes('search') && live.active.includes('judge');
    const runTxt = { search: both ? '문장마다 찾는 중' : `내 PC 원문에서 찾는 중${n}`, mask: '보내기 전에 가리는 중', judge: `${qwenName(p.model || md.model)} 판정 중${n}` };
    const stateOf = (k) => (live.active.includes(k) ? 'run' : live.seen.includes(k) ? 'done' : 'wait');
    const subOf = (k) => (stateOf(k) === 'run' ? runTxt[k] : stateOf(k) === 'done' ? '끝남' : '대기');
    return engRow(['search', 'mask', 'judge'].map((k) => node(k, stateOf(k), subOf(k))), compact);
  }
  const docs = (st.counts || {}).latest ?? ix.doc_count ?? 0;
  const rag = ragState(ix);
  return engRow([
    rag === 'on' ? node('search', 'idle', `내 PC 원문 · 문서 ${docs}개${(ix.message || '').includes('상주') ? ' · 상주' : ''}`)
      : node('search', 'warn', rag === 'starting' ? `준비 중 · 문서 ${docs}개` : '꺼짐 · 로컬 검색으로'),
    m.connected === false ? node('mask', 'warn', '모델 연결 안 됨 · 규칙만') : node('mask', 'idle', '내 PC · 보내기 직전에 가명으로'),
    md.ready ? node('judge', 'idle', esc(md.model || '')) : node('judge', 'warn', '키 또는 주소 없음'),
  ], compact);
}

// 실명 → 가명 짝. 메인 '검사한 글' 아래와 링 결과 아래에 같은 모양으로
function pairsRow(res, { holdsLink = false } = {}) {
  const all = maskPairs(res);
  const shown = all.filter((p) => !p.hold);
  const holds = all.length - shown.length;
  if (!shown.length && !holds) return '';
  const holdTxt = `확인 필요 ${holds}건`;
  return `<div class="pairs">${icon('lock', 'sm')}<span class="sub">AI에게는 가명으로 보냈어요</span>
    ${shown.map((p) => `<span class="pair">${esc(p.real)}${icon('arrow', 'sm')}<span class="tok">${esc(p.token)}</span></span>`).join('')}
    ${holds ? (holdsLink ? `<a href="#holds">${holdTxt} · 보류함</a>` : `<span class="sub">${holdTxt}</span>`) : ''}</div>`;
}

function summaryCounts(res) {
  const out = {};
  for (const it of res.items || []) out[it.kind] = (out[it.kind] || 0) + 1;
  if (res.status === 'BLOCKED' && !(res.items || []).length) out.BLOCKED = 1;
  return out;
}

/* ───── 카드 본문 ───── */
function evidenceChip(ev, n) {
  const bits = [ev.title || ev.doc_id];
  if (ev.version) bits.push(String(ev.version).startsWith('v') ? ev.version : `v${ev.version}`);
  if (ev.para) bits.push(`${ev.para}번째 문단`);
  const path = ev.original || ev.file || '';
  return `<button class="src" data-open="${esc(path)}" title="${esc(path)}">[${n}] ${esc(bits.join(' · '))}${path ? ' · 원본 열기 ' + icon('external', 'sm') : ''}</button>`;
}

function changeOf(it) {
  return it.change_context || (it.history || [])[0] || null;
}

function sameText(a, b) {
  const norm = (s) => String(s || '').replace(/[\s"“”'‘’.()]/g, '');
  return norm(a) && norm(a) === norm(b);
}

// 카드 안쪽. compact=true 면 링 결과 카드용(검사한 문장은 카드 제목에, 언제·왜를 한 줄로)
function itemBody(it, { compact = false } = {}) {
  const ch = changeOf(it);
  const ev = (it.evidence || [])[0];
  let html = '';
  if (!compact) {
    html += it._same
      ? '<div class="claim sub">위 문장의 다른 쟁점</div>'
      : `<div class="claim sub">검사한 문장: ${esc(it.claim)}</div>`;
  }

  if (it.kind === 'BLOCKED') {
    html += `<p class="why">${esc(it.block_reason || '개인정보가 남아 있어 밖으로 보내지 않았어요.')}</p>`;
    return html;
  }
  if (it.kind === 'NO_EVIDENCE') {
    html += '<p class="why">비슷한 문서는 있었지만 이 문장이 묻는 내용을 다루는 기준은 없었어요. 지어내지 않았어요.</p>';
    html += `<button class="btn sm" data-rule-from="${esc(it.claim)}">${icon('pencil', 'sm')}한 줄 규칙으로 정해 두기</button>`;
    return html;
  }
  if (it.kind === 'RETRIEVAL_ONLY') {
    html += `<p class="why">${esc(DEGRADED[it.degraded_reason] || '판정하지 못해')} 찾은 근거만 보여 드려요. 지어내지 않았어요.</p>`;
  }

  const firm = it.kind === 'CONFLICT' || it.kind === 'OUTDATED_REF';
  if (firm && ch && (ch.previous_rule || ch.new_rule)) {
    html += `<div class="change">${ch.previous_rule ? `<s>${esc(ch.previous_rule)}</s> ${icon('arrow', 'sm')}` : '<span class="chip">새로 생긴 기준</span>'}
      <b>${esc(ch.new_rule || '')}</b></div>`;
    const what = `${esc(ch.title || '')} ${esc(ch.previous_version || '')} → ${esc(ch.current_version || '')}`;
    const when = `${shortDate(ch.effective_date)}${ch.previous_date ? ` <span class="muted">(이전 ${shortDate(ch.previous_date)})</span>` : ''}`;
    const why = esc(ch.reason || '바뀐 이유가 기록에 없어요');
    // 문서 이름·판은 아래 출처 칩에 있으니 여기서는 언제·왜만
    html += compact
      ? `<div class="www small sub">${ch.effective_date ? `${shortDate(ch.effective_date)} 변경 · ` : ''}${why}</div>`
      : `<div class="www"><div><span>무엇이</span>${what}</div><div><span>언제</span>${when}</div><div><span>왜</span>${why}</div></div>`;
  }
  if (it.newer_normal) {
    html += `<div class="note small">더 새 문서(${esc(it.newer_normal.title)}, ${shortDate(it.newer_normal.date)})에서는 정상으로 봤어요. 원문을 한 번 더 확인해 주세요.</div>`;
  }
  if (ev) {
    const dup = ch && sameText(ev.quoted_span, ch.new_rule);
    html += `<div class="quote">${dup ? '' : `<div>“${esc(ev.quoted_span)}”</div>`}${evidenceChip(ev, it._n)}</div>`;
  }
  if ((it.folded || []).length) {
    html += `<div class="small muted">옛 기준으로는 정상 ${it.folded.length}건 접음</div>`;
  }
  return html;
}

function itemCard(it, opts = {}) {
  const k = KIND[it.kind] || KIND.NO_EVIDENCE;
  // 링에서는 검사한 문장이 제목이다(문서 이름은 출처 칩 하나에만)
  const title = opts.compact ? (it._same ? '<span class="sub">위 문장의 다른 쟁점</span>' : esc(it.claim)) : k.head;
  return `<article class="item ${k.cls}${it.kind === 'NO_EVIDENCE' ? ' dashed' : ''}" data-n="${it._n}">
    <header><span class="tag ${k.cls}">${it._n} · ${k.ko}</span><h4>${title}</h4></header>
    ${itemBody(it, opts)}
  </article>`;
}

/* ───── 진행 문구 ───── */
function progressText(job, modelName, searchBackend) {
  const p = job.progress || {};
  const model = p.model || modelName || '';
  const backend = p.search || searchBackend || 'autorag';
  const search = backend === 'autorag' ? 'AutoRAG' : '로컬 검색';
  const n = p.total ? ` · 문장 ${p.done || 0}/${p.total}` : '';
  const s = job.step || '';
  if (s === 'queued') return '검사를 준비하는 중';
  if (/search|retriev/.test(s)) return `${search}로 내 PC 문서에서 근거 찾는 중${n}`;
  if (/mask/.test(s)) return `Qwen에 보내기 전에 내 PC에서 개인정보를 가리는 중${n}`;
  if (/judge/.test(s)) return `${search}로 찾고 · 가리고 · Qwen${model ? `(${model})` : ''}으로 판정 중${n}`;
  if (s === 'done') return '정리하는 중';
  return '검사하는 중';
}

// 검사: 서버 작업(/api/jobs)으로 돌리고 진행을 알려 준다. 작업 API 가 없으면 /api/check 로 한 번에
async function runCheck(draft, { origin = 'main', onProgress, modelName, searchBackend, signal } = {}) {
  let job;
  try {
    job = await api('/api/jobs', { kind: 'check', draft, origin });
  } catch (e) {
    if (!/없는 주소|404/.test(e.message)) throw e;
    onProgress && onProgress(`${searchBackend === 'local' ? '로컬 검색' : 'AutoRAG'}로 찾고, 보내기 직전에 가리고, Qwen으로 판정하는 중`);
    return { result: await api('/api/check', { draft, session_id: `UI-${Date.now()}` }), job: null };
  }
  return waitForJob(job, { onProgress, modelName, searchBackend, signal });
}

async function waitForJob(job, { onProgress, modelName, searchBackend, signal } = {}) {
  for (;;) {
    if (signal && signal.cancelled) {
      await api(`/api/jobs/${job.id}/cancel`, {}).catch(() => {});
      return { result: null, job, cancelled: true };
    }
    const j = await api(`/api/jobs/${job.id}`);
    if (j.status === 'running') {
      onProgress && onProgress(progressText(j, modelName, searchBackend), j);
      await sleep(400);
      continue;
    }
    if (j.status === 'error') throw new Error(j.error || '검사하지 못했어요');
    if (j.status === 'cancelled') return { result: null, job: j, cancelled: true };
    api(`/api/jobs/${j.id}/seen`, {}).catch(() => {});
    return { result: j.result, job: j };
  }
}

// 결과 안의 [원본 열기]·[한 줄 규칙] 버튼
function bindResultActions(root, { onRule } = {}) {
  root.addEventListener('click', async (e) => {
    const src = e.target.closest('[data-open]');
    if (src) {
      const p = src.getAttribute('data-open');
      if (!p) return toast('원본 위치가 기록에 없어요');
      if (!window.desk) return toast(p);
      const r = await window.desk.openPath(p);
      if (r && r.error) toast(r.error);
      return;
    }
    const rule = e.target.closest('[data-rule-from]');
    if (rule && onRule) onRule(rule.getAttribute('data-rule-from'));
  });
}
