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

// 버블 8칸은 설정(ring.bubbles·이름·아이콘)을 따른다. 12시부터 시계 방향
const ANGLES = RING_DEFAULT.map((_, i) => -Math.PI / 2 + (i * Math.PI * 2) / 8);
const ringCfg = () => (R.settings || {}).ring || {};
const slots = () => ringSlots(ringCfg());
const SCALE = { 작게: 0.85, 보통: 1, 크게: 1.15 };

function close() {
  if (window.desk) window.desk.closeRing();
}

/* ───── 링 그리기 ───── */
function placeRing() {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const s = SCALE[ringCfg().size] || 1;
  const centre = ringCfg().position === 'center';
  const x = centre ? W / 2 : R.x;
  const y = centre ? H / 2 : R.y;
  const cx = Math.min(Math.max(x, 170 * s), W - 170 * s);
  const cy = Math.min(Math.max(y, 170 * s), H - 230 * s);
  const ring = el('ring');
  ring.style.left = `${cx}px`;
  ring.style.top = `${cy}px`;
  ring.style.setProperty('--s', s);
  const tip = el('tip');
  tip.style.left = `${cx}px`;
  tip.style.top = `${cy + 165 * s}px`;
  // 배경 진하기 (0~100, 기본 40)
  const dim = Number.isFinite(+ringCfg().dim) ? +ringCfg().dim : 40;
  el('backdrop').style.setProperty('--dim', (dim / 100) * 0.4);
  return { cx, cy };
}

function drawRing() {
  const holds = (R.status || {}).holds || 0;
  const list = slots();
  // 버블 이름은 링 아래 안내줄이 보여 준다. '항상 보이기'일 때만 링 바깥쪽에 이름을 둔다
  const always = ringCfg().labels === 'always';
  const ring = el('ring');
  ring.className = '';
  ring.innerHTML = `
    ${list.map((a, i) => {
      const x = 150 + Math.cos(ANGLES[i]) * 112;
      const y = 150 + Math.sin(ANGLES[i]) * 112;
      return `<button class="bubble ${i === R.sel ? 'on' : ''} ${a.fn ? '' : 'empty'}" data-i="${i}" style="left:${x}px;top:${y}px" title="${esc(a.label)}">
        ${icon(a.icon)}${a.fn === 'hold' && holds ? `<span class="badge">${holds}</span>` : ''}</button>`;
    }).join('')}
    ${always ? list.map((a, i) => `<span class="lbl" style="left:${150 + Math.cos(ANGLES[i]) * 182}px;top:${150 + Math.sin(ANGLES[i]) * 182}px">${esc(a.label)}</span>`).join('') : ''}
    <div class="hub"><button id="hubBtn">${icon('ring')}Esc</button></div>
    <button class="gear" id="gear" title="링 설정 (0)">${icon('sliders')}</button>`;
  ring.querySelectorAll('.bubble').forEach((b) => {
    b.addEventListener('mouseenter', () => { R.sel = +b.dataset.i; drawTip(); markSel(); });
    b.addEventListener('click', () => run(slots()[+b.dataset.i].fn));
  });
  el('hubBtn').addEventListener('click', close);
  el('gear').addEventListener('click', () => window.desk && window.desk.showMain({ route: 'ring' }));
  drawTip();
}

function markSel() {
  document.querySelectorAll('.bubble').forEach((b) => b.classList.toggle('on', +b.dataset.i === R.sel));
}

function drawTip() {
  const a = slots()[R.sel];
  el('tip').innerHTML = `<span class="num">${R.sel + 1}</span><b>${esc(a.label)}</b><small>${esc(a.desc)}</small>`;
}

// 아래 상태줄: 고른 글 글자 수 · 가릴 개인정보 건수. AutoRAG 가 준비 중이거나 꺼졌을 때만 그 사실을 붙인다
function drawStatus() {
  const bar = el('statusbar');
  const ix = (R.status || {}).index || {};
  const showPii = (R.settings?.ring || {}).show_pii_count !== false;
  const len = R.text.length;
  let piiTxt = '';
  if (len && showPii) {
    piiTxt = R.piiCount === null ? '개인정보 확인 중' : (R.piiCount ? `개인정보 ${R.piiCount}건은 가명으로 바꿔 보내요` : '가릴 개인정보 없음');
  }
  const rag = ragState(ix);
  const ragTxt = rag === 'on' ? '' : `<span class="sep">|</span>${fact('search', rag === 'starting' ? 'AutoRAG 준비 중' : '로컬 검색 (AutoRAG 꺼짐)', 'warn')}`;
  bar.innerHTML = `${icon('lock', 'sm')}<span>${len ? `고른 글 ${len}자` : '고른 글 없음'}${piiTxt ? ' · ' + piiTxt : ''}</span>${ragTxt}
    <span class="sep">|</span><span class="keys">1–8 바로 실행 · 0 설정 · Esc 닫기</span>`;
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
  const h = p.offsetHeight;
  if (ringCfg().result_near_cursor === false) {
    // 커서 옆이 아니면 화면 오른쪽 위에 고정
    p.style.left = `${W - 440 - 24}px`;
    p.style.top = '24px';
  } else {
    const left = cx + 170 + 440 < W - 10 ? cx + 170 : Math.max(10, cx - 170 - 440);
    p.style.left = `${left}px`;
    // 아래 상태줄(약 80px)을 가리지 않게
    p.style.top = `${Math.max(20, Math.min(cy - 200, window.innerHeight - 84 - h))}px`;
  }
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
  if (R.busy || !id) return;
  if (id === 'hold') return window.desk && window.desk.showMain({ route: 'holds' });
  if (id === 'history') return window.desk && window.desk.showMain({ route: 'docs' });
  if (id === 'dashboard') return window.desk && window.desk.showMain({ route: 'check' });
  if (id === 'share') return shareSummary();
  if (id === 'reindex') return reindex();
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
  // 대기 중: 엔진 줄에서 지금 도는 엔진만 켠다
  let live = null;
  const waitBody = () => `${engineLine(st, { live: live || { active: [], seen: [] }, compact: true })}
    <div class="small sub">링을 닫아도 계속돼요. 끝나면 알려 드려요</div>`;
  panelAt(panelShell('규칙 충돌 검사', waitBody()));
  R.cancel = { cancelled: false };
  try {
    const out = await runCheck(R.text, {
      origin: 'ring',
      modelName: (st.model || {}).model,
      searchBackend: (st.index || {}).backend,
      signal: R.cancel,
      onProgress: (txt, job) => {
        R.lastJob = job;
        if (job) live = liveStep(live, job);
        const body = el('panel').querySelector('.body');
        if (body) body.innerHTML = waitBody();
      },
    });
    R.busy = false;
    if (!out.result) return;
    R.lastJob = out.job;
    showCheckResult(out.result, out.job);
  } catch (e) {
    R.busy = false;
    panelAt(panelShell('규칙 충돌 검사', `<div class="banner err">${esc(e.message)}</div>`));
  }
}

// 링 결과 카드: 엔진 줄 · 카드 목록 · 가명 짝 · 버튼 2개 (판정 종류는 카드마다 붙어 있어 따로 세지 않는다)
function showCheckResult(res, job) {
  const items = orderedItems(res);
  const body = `
    ${engineLine(R.status, { res, compact: true })}
    ${res.status === 'BLOCKED' ? `<div class="banner err">${icon('lock', 'sm')}개인정보가 남아 밖으로 보내지 않았어요</div>` : ''}
    ${items.map((it) => itemCard(it, { compact: true })).join('')}
    ${pairsRow(res)}`;
  const footer = `<button class="btn" id="copyRes">${icon('copy', 'sm')}결과 복사</button>
    <button class="btn primary" id="toMain">대시보드에서 자세히</button>`;
  const p = panelAt(panelShell('규칙 충돌 검사', body, footer));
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
  panelAt(panelShell('관련 문서 찾기', engRow([engNode('search', 'run', '내 PC 원문에서 찾는 중', { compact: true })], true)));
  try {
    const r = await api('/api/related', { text: R.text, top_k: 6 });
    const rag = r.backend === 'autorag';
    const body = `${engRow([engNode('search', rag ? 'done' : 'warn', `${rag ? '' : '로컬 '}검색 · 문서 ${r.items.length}개${secs(r.ms) ? ' · ' + secs(r.ms) : ''} · 밖으로 보낸 것 없음`, { compact: true })], true)}
      ${r.items.map((h, i) => `<div class="hit"><b>[${i + 1}] ${esc(h.title)} <span class="small muted">${shortDate(h.date)}${h.has_history ? ' · 바뀐 이력 있음' : ''}</span></b>
        <div class="small">${esc((h.quote || '').slice(0, 140))}</div>
        ${h.original || h.file ? `<button class="src" data-open="${esc(h.original || h.file)}">원본 열기 ${icon('external', 'sm')}</button>` : ''}</div>`).join('') || '<div class="empty">찾은 문서가 없어요</div>'}`;
    bindResultActions(panelAt(panelShell('관련 문서 찾기', body)));
  } catch (e) { panelAt(panelShell('관련 문서 찾기', `<div class="banner err">${esc(e.message)}</div>`)); }
  R.busy = false;
}

async function reindex() {
  R.busy = true;
  compactMode();
  try {
    await api('/api/reindex', {});
    panelAt(panelShell('색인 지금 갱신', engRow([engNode('search', 'run', '내 PC 문서를 다시 색인하는 중', { compact: true })], true)));
  } catch (e) { panelAt(panelShell('색인 지금 갱신', `<div class="banner err">${esc(e.message)}</div>`)); }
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
    if (r.check?.ok !== true || typeof r.masked !== 'string') {
      throw new Error('보내기 전 검사를 통과하지 못했어요. 원문을 확인해 주세요.');
    }
    if (window.desk) await window.desk.copy(r.masked);
    else await navigator.clipboard.writeText(r.masked);
    const body = `${engRow([engNode('mask', 'done', `가명 ${(r.spans || []).length}건 · 보내기 전 검사 통과`, { compact: true })], true)}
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
    if (s.check?.ok !== true || typeof s.text !== 'string') {
      throw new Error('가명 요약이 보내기 전 검사를 통과하지 못했어요.');
    }
    if (window.desk) await window.desk.copy(s.text);
    else await navigator.clipboard.writeText(s.text);
    panelAt(panelShell('AI 공유', `<div class="banner">${icon('copy', 'sm')}최신 기준 ${s.items}개를 가명 요약(${s.chars}자)으로 복사했어요</div>
      <div class="masked-box" style="max-height:300px;overflow:auto">${decorateTokens(s.text || '', [...new Set((s.text || '').match(/[가-힣A-Za-z]+_[A-Z0-9]+/g) || [])])}</div>`));
  } catch (e) { panelAt(panelShell('AI 공유', `<div class="banner err">${esc(e.message)}</div>`)); }
  R.busy = false;
}

async function ask() {
  R.busy = true;
  compactMode();
  panelAt(panelShell('내 문서에 묻기', '<div class="waiting"><span class="spinner"></span>AutoRAG로 찾고, 가린 뒤 Qwen에 묻는 중</div>'));
  try {
    const r = await api('/api/ask', { question: R.text, top_k: 6 });
    const body = `<div class="small sub">${icon('lock', 'sm')} 가명 처리한 질문</div>
      <div class="masked-box">${decorateTokens(r.masked_question || R.text, (r.spans || []).map((s) => s.token))}</div>
      <div><b>답</b><p style="margin:4px 0 0">${r.answer ? esc(r.answer) : (r.model_ready ? '근거에서 답을 찾지 못했어요. 지어내지 않았어요.' : '판정 모델이 연결되지 않아 찾은 문서만 보여 드려요.')}</p></div>
      ${(r.sources || []).map((s) => `<div class="hit"><b>[${s.n}] ${esc(s.title)} <span class="small muted">${shortDate(s.date)}</span>${(r.cited || []).includes(s.n) ? ' <span class="chip">답에 인용</span>' : ''}</b>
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
  if (ringCfg().number_keys !== false) {
    if (/^[1-8]$/.test(e.key)) { run(slots()[+e.key - 1].fn); return; }
    if (e.key === '0') { window.desk && window.desk.showMain({ route: 'ring' }); return; }
  }
  if (el('ring').classList.contains('hidden')) return;
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { R.sel = (R.sel + 1) % 8; drawTip(); markSel(); }
  if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { R.sel = (R.sel + 7) % 8; drawTip(); markSel(); }
  if (e.key === 'Enter') run(slots()[R.sel].fn);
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
