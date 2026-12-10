// 액션 링: 커서 옆 버블 8개 → 고른 글로 바로 실행. 결과는 링 옆 카드로
const R = {
  text: '',
  app: '',
  x: 0,
  y: 0,
  sel: 0,
  settings: null,
  status: null,
  piiCount: null,
  busy: false,
  cancel: null,
  lastJob: null,
};
const el = (id) => document.getElementById(id);

const ACTIONS = [
  { id: 'check', icon: 'shield', label: '규칙 충돌 검사', desc: '고른 글을 최신 기준과 대조해요' },
  { id: 'related', icon: 'fileSearch', label: '관련 문서 찾기', desc: 'AutoRAG로 관련 문서를 찾아요' },
  { id: 'rule', icon: 'pencil', label: '한 줄 규칙 저장', desc: '고른 글을 규칙으로 남겨요' },
  { id: 'pseudo_copy', icon: 'copy', label: '가명으로 복사', desc: '개인정보를 가명으로 바꿔 복사해요' },
  { id: 'hold', icon: 'eyeOff', label: '보류함', desc: '애매한 개인정보를 정해요' },
  { id: 'share', icon: 'share', label: 'AI 공유', desc: '가명 요약을 복사해요' },
  { id: 'history', icon: 'history', label: '바뀐 이력', desc: '문서함에서 이력을 봐요' },
  { id: 'ask', icon: 'folderSearch', label: '내 문서에 묻기', desc: 'AutoRAG로 찾고 Qwen이 답해요' },
];
// 12시부터 시계 방향
const ANGLES = ACTIONS.map((_, i) => -Math.PI / 2 + (i * Math.PI * 2) / ACTIONS.length);

function close() {
  if (window.desk) window.desk.closeRing();
}

/* ───── 링 그리기 ───── */
function placeRing() {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const cx = Math.min(Math.max(R.x, 170), W - 170);
  const cy = Math.min(Math.max(R.y, 170), H - 230);
  const ring = el('ring');
  ring.style.left = `${cx}px`;
  ring.style.top = `${cy}px`;
  const tip = el('tip');
  tip.style.left = `${cx}px`;
  tip.style.top = `${cy + 165}px`;
  return { cx, cy };
}

function drawRing() {
  const holds = (R.status || {}).holds || 0;
  // 버블 이름은 링 아래 안내줄이 보여 준다. '항상 보이기'일 때만 링 바깥쪽에 이름을 둔다
  const always = (R.settings?.ring || {}).labels === 'always';
  const ring = el('ring');
  ring.className = '';
  ring.innerHTML = `
    ${ACTIONS.map((a, i) => {
      const x = 150 + Math.cos(ANGLES[i]) * 112;
      const y = 150 + Math.sin(ANGLES[i]) * 112;
      return `<button class="bubble ${i === R.sel ? 'on' : ''}" data-i="${i}" style="left:${x}px;top:${y}px" title="${a.label}">
        ${icon(a.icon)}${a.id === 'hold' && holds ? `<span class="badge">${holds}</span>` : ''}</button>`;
    }).join('')}
    ${always ? ACTIONS.map((a, i) => `<span class="lbl" style="left:${150 + Math.cos(ANGLES[i]) * 182}px;top:${150 + Math.sin(ANGLES[i]) * 182}px">${a.label}</span>`).join('') : ''}
    <div class="hub"><button id="hubBtn">${icon('ring')}Esc</button></div>
    <button class="gear" id="gear" title="링 설정 (0)">${icon('sliders')}</button>`;
  ring.querySelectorAll('.bubble').forEach((b) => {
    b.addEventListener('mouseenter', () => { R.sel = +b.dataset.i; drawTip(); markSel(); });
    b.addEventListener('click', () => run(ACTIONS[+b.dataset.i].id));
  });
  el('hubBtn').addEventListener('click', close);
  el('gear').addEventListener('click', () => window.desk && window.desk.showMain({ route: 'ring' }));
  drawTip();
}

function markSel() {
  document.querySelectorAll('.bubble').forEach((b) => b.classList.toggle('on', +b.dataset.i === R.sel));
}

function drawTip() {
  const a = ACTIONS[R.sel];
  el('tip').innerHTML = `<span class="num">${R.sel + 1}</span><b>${a.label}</b><small>${a.desc}</small>`;
}

// 아래 상태줄: 고른 글 글자 수 · 가릴 개인정보 건수 · 쓰는 엔진
function drawStatus() {
  const bar = el('statusbar');
  const st = R.status || {};
  const md = st.model || {};
  const ix = st.index || {};
  const showPii = (R.settings?.ring || {}).show_pii_count !== false;
  const len = R.text.length;
  let piiTxt = '';
  if (len && showPii) {
    piiTxt = R.piiCount === null ? '개인정보 확인 중' : (R.piiCount ? `개인정보 <b>${R.piiCount}건</b>은 내 PC에서 가명으로 바꿔 보냅니다` : '가릴 개인정보 없음');
  }
  bar.innerHTML = `${icon('lock', 'sm')}<span>${len ? `고른 글 ${len}자` : '고른 글 없음'}${piiTxt ? ' · ' + piiTxt : ''}</span>
    <span class="sep">|</span>
    <span class="eng-mini rag">${icon('search', 'sm')}${ix.backend === 'autorag' ? 'AutoRAG Agent' : (ragState(ix) === 'starting' ? 'AutoRAG 준비 중' : '로컬 검색')}</span>
    <span class="eng-mini mask">${icon('shield', 'sm')}${esc(ENGINE_KO[(st.masking || {}).engine] || '마스킹 모델')}</span>
    <span class="eng-mini qwen">${icon('cloud', 'sm')}Qwen ${esc(md.model || '미설정')}</span>
    <span class="sep">|</span><span class="small" style="color:#9CA3AF">1–8 바로 실행 · 0 설정 · Esc 닫기</span>`;
  bar.classList.remove('hidden');
}

async function countPii() {
  R.piiCount = null;
  drawStatus();
  if (!R.text) return;
  try {
    const r = await api('/api/mask', { text: R.text, preview: true });
    R.piiCount = (r.spans || []).length;
  } catch (_) { R.piiCount = 0; }
  drawStatus();
}

function drawPaste(terminal) {
  const box = el('paste');
  if (R.text) { box.classList.add('hidden'); return; }
  const { cx, cy } = placeRing();
  const right = cx + 200;
  box.style.left = `${right + 320 < window.innerWidth - 10 ? right : Math.max(10, cx - 200 - 320)}px`;
  box.style.top = `${Math.max(cy - 80, 20)}px`;
  box.innerHTML = `<div class="sub">${terminal ? '터미널에서는 실행 중인 명령이 끊기지 않게 복사하지 않았어요.' : '고른 글이 없어요. 글을 고른 뒤 다시 누르거나'} 여기에 붙여넣어 주세요</div>
    <textarea id="pasteText" placeholder="Ctrl+V"></textarea>`;
  box.classList.remove('hidden');
  const ta = el('pasteText');
  ta.addEventListener('input', () => { R.text = ta.value.trim(); countPii(); });
}

/* ───── 결과 카드 ───── */
function panelAt(html) {
  const p = el('panel');
  p.innerHTML = html;
  p.classList.remove('hidden');
  const { cx, cy } = placeRing();
  const W = window.innerWidth;
  const left = cx + 170 + 440 < W - 10 ? cx + 170 : Math.max(10, cx - 170 - 440);
  p.style.left = `${left}px`;
  // 아래 상태줄(약 80px)을 가리지 않게
  const h = p.offsetHeight;
  p.style.top = `${Math.max(20, Math.min(cy - 200, window.innerHeight - 84 - h))}px`;
  p.querySelector('.x')?.addEventListener('click', close);
  return p;
}

function panelShell(title, body, footer = '', sub = '') {
  return `<header>${icon('shield')}<h2>${title}</h2>${sub ? `<span class="small sub">${sub}</span>` : ''}<button class="x" title="닫기 (Esc)">${icon('x', 'sm')}</button></header>
    <div class="body">${body}</div>${footer ? `<footer>${footer}</footer>` : ''}`;
}

function compactMode() {
  // 결과를 볼 때는 링을 작게: 배경 어둡게 하지 않고 버블을 감춘다
  document.body.classList.add('compact');
  el('ring').classList.add('hidden');
  el('tip').classList.add('hidden');
  el('paste').classList.add('hidden');
}

function needText() {
  if (R.text) return true;
  drawPaste(false);
  el('pasteText')?.focus();
  return false;
}

async function run(id) {
  if (R.busy) return;
  if (id === 'hold') return window.desk && window.desk.showMain({ route: 'holds' });
  if (id === 'history') return window.desk && window.desk.showMain({ route: 'docs' });
  if (id === 'share') return shareSummary();
  if (!needText()) return;
  if (id === 'check') return check();
  if (id === 'related') return related();
  if (id === 'rule') return saveRule();
  if (id === 'pseudo_copy') return pseudoCopy();
  if (id === 'ask') return ask();
}

async function check() {
  R.busy = true;
  compactMode();
  const st = R.status || {};
  const t0 = Date.now();
  const waitBody = (txt, act) => `${engineStrip(st, { active: act, compact: true })}
    <div class="waiting"><span class="spinner"></span><span>${esc(txt)}</span></div>
    <div class="small sub">링을 닫아도 계속돼요. 끝나면 알려 드려요</div>`;
  panelAt(panelShell('규칙 충돌 검사', waitBody('검사를 준비하는 중', 'search')));
  R.cancel = { cancelled: false };
  try {
    const out = await runCheck(R.text, {
      origin: 'ring',
      modelName: (st.model || {}).model,
      searchBackend: (st.index || {}).backend,
      signal: R.cancel,
      onProgress: (txt, job) => {
        R.lastJob = job;
        const body = el('panel').querySelector('.body');
        if (body) body.innerHTML = waitBody(txt, activeEngine(job) || 'all');
      },
    });
    R.busy = false;
    if (!out.result) return;
    R.lastJob = out.job;
    showCheckResult(out.result, out.job, Date.now() - t0);
  } catch (e) {
    R.busy = false;
    panelAt(panelShell('규칙 충돌 검사', `<div class="banner err">${esc(e.message)}</div>`));
  }
}

function showCheckResult(res, job, ms) {
  const items = orderedItems(res);
  const sum = summaryCounts(res);
  const chips = SEVERITY.filter((k) => k !== 'BLOCKED' || sum[k])
    .filter((k) => ['BLOCKED', 'CONFLICT', 'OUTDATED_REF', 'NORMAL', 'NO_EVIDENCE'].includes(k))
    .map((k) => `<span class="chip ${k === 'CONFLICT' ? 'red' : k === 'OUTDATED_REF' ? 'amber' : k === 'NORMAL' ? 'safe' : ''}">${KIND[k].ko} ${sum[k] || 0}</span>`).join('');
  const pairs = maskPairs(res).filter((p) => !p.hold);
  const note = pairs.length
    ? `<div class="restore-note">${icon('lock', 'sm')}<span>AI에게는 ${pairs.slice(0, 2).map((p) => `<span class="tok">${esc(p.token)}</span>`).join('·')}${pairs.length > 2 ? ` 등 ${pairs.length}건` : ''}로 보냈고, ${pairs.slice(0, 2).map((p) => `<b>${esc(p.real)}</b>`).join('·')}${pairs.length > 2 ? ' 등' : ''}은 이 화면에서만 되돌렸어요</span></div>`
    : '';
  const body = `
    ${engineStrip(R.status, { facts: callFacts(res), compact: true })}
    <div class="sumchips">${callChips(res)}</div>
    <div class="sumchips">${chips}</div>
    ${res.status === 'BLOCKED' ? `<div class="banner err">${icon('lock', 'sm')}개인정보가 남아 밖으로 보내지 않았어요</div>` : ''}
    ${items.map((it) => itemCard(it, { compact: true })).join('')}
    ${note}`;
  const footer = `<button class="btn" id="copyRes">${icon('copy', 'sm')}결과 복사</button>
    <button class="btn primary" id="toMain">대시보드에서 자세히</button>`;
  const p = panelAt(panelShell('규칙 충돌 검사', body, footer, secs(ms) || ''));
  bindResultActions(p, { onRule: (claim) => { R.text = claim; saveRule(); } });
  el('copyRes').addEventListener('click', async () => {
    const lines = items.map((it) => {
      const ev = (it.evidence || [])[0];
      return `[${it._n}] ${KIND[it.kind].ko} — ${it.claim}${ev ? `\n    근거: ${ev.title} (${ev.date || ''}) “${ev.quoted_span || ''}”` : ''}`;
    });
    if (window.desk) await window.desk.copy(lines.join('\n'));
    toast('결과를 복사했어요');
  });
  el('toMain').addEventListener('click', () => window.desk && window.desk.showMain(job ? { job: job.id } : { route: 'check' }));
}

async function related() {
  R.busy = true;
  compactMode();
  panelAt(panelShell('관련 문서 찾기', `${engineStrip(R.status, { active: 'search', compact: true })}<div class="waiting"><span class="spinner"></span>AutoRAG로 내 PC 문서에서 찾는 중</div>`));
  try {
    const r = await api('/api/related', { text: R.text, top_k: 6 });
    const ix = r.backend === 'autorag' ? 'AutoRAG' : '로컬 검색';
    const body = `<div class="sumchips"><span class="chip ${r.backend === 'autorag' ? 'blue' : 'amber'}">${icon('search', 'sm')}${ix} 검색 · ${r.items.length}개${secs(r.ms) ? ' · ' + secs(r.ms) : ''}</span>
        <span class="chip safe">${icon('lock', 'sm')}내 PC 안에서만 검색 · 밖으로 보낸 것 없음</span></div>
      ${r.items.map((h, i) => `<div class="hit"><b>[${i + 1}] ${esc(h.title)} <span class="small muted">${shortDate(h.date)}${h.has_history ? ' · 바뀐 이력 있음' : ''}</span></b>
        <div class="small">${esc((h.quote || '').slice(0, 140))}</div>
        ${h.original || h.file ? `<button class="src" data-open="${esc(h.original || h.file)}">원본 열기 ${icon('external', 'sm')}</button>` : ''}</div>`).join('') || '<div class="empty">찾은 문서가 없어요</div>'}`;
    bindResultActions(panelAt(panelShell('관련 문서 찾기', body)));
  } catch (e) { panelAt(panelShell('관련 문서 찾기', `<div class="banner err">${esc(e.message)}</div>`)); }
  R.busy = false;
}

async function saveRule() {
  R.busy = true;
  compactMode();
  try {
    await api('/api/rules', { text: R.text });
    panelAt(panelShell('한 줄 규칙 저장', `<div class="banner">${icon('check', 'sm')}내 PC의 rules 폴더에 저장했어요. 몇 초 안에 AutoRAG 색인에 반영돼 다음 검사부터 써요</div>
      <div class="masked-box">${esc(R.text)}</div>`));
  } catch (e) { panelAt(panelShell('한 줄 규칙 저장', `<div class="banner err">${esc(e.message)}</div>`)); }
  R.busy = false;
}

async function pseudoCopy() {
  R.busy = true;
  compactMode();
  try {
    const r = await api('/api/mask', { text: R.text, source: '가명으로 복사' });
    if (window.desk) await window.desk.copy(r.masked);
    const ok = r.check ? r.check.ok : true;
    const body = `<div class="sumchips"><span class="chip violet">${icon('lock', 'sm')}가명 ${(r.spans || []).length}건</span>
        <span class="chip ${ok ? 'safe' : 'red'}">${ok ? '보내기 전 검사 통과' : '검사에 걸림 · ' + esc((r.check.problems || []).join(', '))}</span></div>
      <div class="masked-box">${decorateTokens(r.masked, (r.spans || []).map((s) => s.token))}</div>
      <div class="small sub">클립보드에 가명 글을 넣었어요. 웹 AI 창에 그대로 붙여넣으면 돼요</div>`;
    panelAt(panelShell('가명으로 복사', body));
  } catch (e) { panelAt(panelShell('가명으로 복사', `<div class="banner err">${esc(e.message)}</div>`)); }
  R.busy = false;
}

async function shareSummary() {
  R.busy = true;
  compactMode();
  try {
    const s = await api('/api/share/summary');
    if (window.desk) await window.desk.copy(s.text);
    panelAt(panelShell('AI 공유', `<div class="banner">${icon('copy', 'sm')}최신 기준 ${s.items}개를 가명 요약(${s.chars}자)으로 복사했어요</div>
      <div class="masked-box" style="max-height:300px;overflow:auto">${decorateTokens(s.text || '', [...new Set((s.text || '').match(/[가-힣A-Za-z]+_[A-Z0-9]+/g) || [])])}</div>`));
  } catch (e) { panelAt(panelShell('AI 공유', `<div class="banner err">${esc(e.message)}</div>`)); }
  R.busy = false;
}

async function ask() {
  R.busy = true;
  compactMode();
  panelAt(panelShell('내 문서에 묻기', `${engineStrip(R.status, { active: 'all', compact: true })}<div class="waiting"><span class="spinner"></span>AutoRAG로 찾고, 가린 뒤 Qwen에 묻는 중</div>`));
  try {
    const r = await api('/api/ask', { question: R.text, top_k: 6 });
    const body = `<div class="small sub">${icon('cloud', 'sm')} Qwen에 보낸 질문 (가명)</div>
      <div class="masked-box">${decorateTokens(r.masked_question || R.text, (r.spans || []).map((s) => s.token))}</div>
      <div><b>답</b><p style="margin:4px 0 0">${r.answer ? esc(r.answer) : (r.model_ready ? '근거에서 답을 찾지 못했어요. 지어내지 않았어요.' : '판정 모델이 연결되지 않아 찾은 문서만 보여 드려요.')}</p></div>
      ${(r.sources || []).map((s) => `<div class="hit"><b>[${s.n}] ${esc(s.title)} <span class="small muted">${shortDate(s.date)}</span>${(r.cited || []).includes(s.n) ? ' <span class="chip blue">인용</span>' : ''}</b>
        <div class="small">${esc((s.quote || '').slice(0, 140))}</div></div>`).join('')}`;
    panelAt(panelShell('내 문서에 묻기', body));
  } catch (e) { panelAt(panelShell('내 문서에 묻기', `<div class="banner err">${esc(e.message)}</div>`)); }
  R.busy = false;
}

function decorateTokens(text, tokens) {
  const list = [...new Set(tokens.filter(Boolean))];
  if (!list.length) return esc(text);
  const re = new RegExp(list.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).sort((a, b) => b.length - a.length).join('|'), 'g');
  let out = '';
  let last = 0;
  for (const m of text.matchAll(re)) {
    out += esc(text.slice(last, m.index)) + `<span class="tok">${esc(m[0])}</span>`;
    last = m.index + m[0].length;
  }
  return out + esc(text.slice(last));
}

/* ───── 열기·닫기·키 ───── */
async function open(p) {
  R.text = (p.text || '').trim();
  R.app = p.app || '';
  R.x = p.x || window.innerWidth / 2;
  R.y = p.y || window.innerHeight / 2;
  R.sel = 0;
  R.busy = false;
  document.body.classList.remove('compact');
  el('panel').classList.add('hidden');
  el('ring').classList.remove('hidden');
  el('tip').classList.remove('hidden');
  [R.settings, R.status] = await Promise.all([api('/api/settings').catch(() => ({})), api('/api/status').catch(() => ({}))]);
  placeRing();
  drawRing();
  countPii();
  drawPaste(p.terminal);
  if (p.run) run(p.run);
}

function reset() {
  if (R.cancel) R.cancel.cancelled = false; // 링을 닫아도 서버 작업은 계속 돈다
  R.text = '';
  el('panel').classList.add('hidden');
  el('paste').classList.add('hidden');
}

document.addEventListener('keydown', (e) => {
  const typing = e.target && /TEXTAREA|INPUT/.test(e.target.tagName);
  if (e.key === 'Escape') { close(); return; }
  if (typing) return;
  if (/^[1-8]$/.test(e.key)) { run(ACTIONS[+e.key - 1].id); return; }
  if (e.key === '0') { window.desk && window.desk.showMain({ route: 'ring' }); return; }
  if (el('ring').classList.contains('hidden')) return;
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { R.sel = (R.sel + 1) % ACTIONS.length; drawTip(); markSel(); }
  if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { R.sel = (R.sel + ACTIONS.length - 1) % ACTIONS.length; drawTip(); markSel(); }
  if (e.key === 'Enter') run(ACTIONS[R.sel].id);
});
el('backdrop').addEventListener('click', close);

(async function main() {
  await deskBoot();
  if (window.desk) {
    window.desk.onRingOpen(open);
    window.desk.onRingHidden(reset);
  } else {
    open({ text: new URLSearchParams(location.search).get('text') || '' }); // 브라우저 확인용
  }
})();
