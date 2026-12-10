// 메인 창. 화면마다 render 함수 하나. 주소 #check, #holds, #docs, #doc/<id>, #files, #share, #ring, #settings, #job/<id>
const S = {
  status: null,
  draft: '',
  result: null,
  job: null,
  running: false,
  progress: '',
  view: 'both', // both | real | masked
  tab: 'steps',
  holdId: null,
  holdPick: null,
};
const $ = (sel, root = document) => root.querySelector(sel);
const view = () => $('#view');

/* ───────── 왼쪽 메뉴 ───────── */
const NAV = [
  ['check', 'shield', '초안 검사'],
  ['files', 'folderSearch', '파일 관리자', '<span class="chip blue">AutoRAG</span>'],
  ['docs', 'file', '문서함'],
  ['holds', 'inbox', '보류함', 'holds'],
  ['share', 'share', 'AI 공유'],
  ['ring', 'ring', '액션 링'],
  ['settings', 'sliders', '설정'],
];

function renderNav() {
  const st = S.status || {};
  const route = (location.hash.slice(1) || 'check').split('/')[0];
  const active = route === 'job' ? 'check' : route === 'doc' ? 'docs' : route;
  const c = st.counts || {};
  const m = st.masking || {};
  const stats = m.stats || {};
  const hidden = Object.values(stats.groups || {}).reduce((a, b) => a + b, 0);
  $('#nav').innerHTML = `
    <div class="brand">${icon('ring', 'lg')}DeskAssistant</div>
    ${NAV.map(([id, ic, label, extra]) => `<a class="item-link ${active === id ? 'on' : ''}" href="#${id}">${icon(ic)}${label}${
      extra === 'holds' ? (st.holds ? `<span class="badge">${st.holds}</span>` : '') : (extra || '')}</a>`).join('')}
    <h5>폴더</h5>
    <a class="folder" href="#docs"><span>최신 문서</span><span>${c.latest ?? '–'}</span></a>
    <a class="folder" href="#docs"><span>이력</span><span>${c.history ?? '–'}</span></a>
    <a class="folder" href="#docs"><span>AI 대화 기록</span><span>${c.chats ?? '–'}</span></a>
    <a class="folder" href="#docs"><span>한 줄 규칙</span><span>${c.rules ?? '–'}</span></a>
    <div class="guard">
      <div class="sub">어디서든 글을 고르고</div>
      <div class="keys"><span class="kbd">Ctrl</span><span class="kbd">Alt</span><span class="kbd">K</span></div>
      ${m.connected === false
        ? `<div class="warn">${icon('alert', 'sm')}개인정보 보호 · 규칙만</div>`
        : `<div class="on">${icon('shield', 'sm')}개인정보 보호 켜짐${m.label ? ' · ' + esc(ENGINE_KO[m.engine] || m.label) : ''}</div>`}
      <div class="stat">오늘 가린 정보 ${hidden}건 · 보내기 전 재검사 ${stats.rechecks || 0}회</div>
    </div>`;
}

async function refreshStatus() {
  try {
    S.status = await api('/api/status');
  } catch (_) { /* 서버가 아직 준비 중 */ }
  renderNav();
  const pill = $('#indexPill');
  if (pill) pill.outerHTML = indexPill();
}

function indexPill() {
  const ix = (S.status || {}).index || {};
  if (!S.status) return '<span id="indexPill"></span>';
  const docs = (S.status.counts || {}).latest ?? ix.doc_count ?? 0;
  if (ix.backend === 'autorag') {
    return `<span id="indexPill" class="pill ok" title="${esc(ix.message || '')}">${icon('search', 'sm')}AutoRAG 색인 ${ix.refreshing ? '갱신 중' : '최신'} · 문서 ${docs}개</span>`;
  }
  if (ragState(ix) === 'starting') return `<span id="indexPill" class="pill" title="${esc(ix.message || '')}"><span class="spinner"></span>AutoRAG 준비 중 · 문서 ${docs}개</span>`;
  return `<span id="indexPill" class="pill warn" title="${esc(ix.message || '')}">${icon('alert', 'sm')}로컬 검색 (AutoRAG 꺼짐) · 문서 ${docs}개</span>`;
}

/* ───────── 초안 검사 ───────── */
function renderCheck() {
  const res = S.result;
  view().innerHTML = `
    <div class="page-head">
      <div><h1>초안 검사</h1><p>AutoRAG가 내 PC 문서에서 최신 기준을 찾고, Qwen에 보내기 직전에 개인정보를 가려 대조해요</p></div>
      ${indexPill()}
    </div>
    <div id="engineStrip" style="margin-bottom:20px">${engineStrip(S.status, { active: S.running ? (S.active || 'search') : null, facts: res ? callFacts(res) : null })}</div>
    <div class="cols">
      <div class="stack" id="mainCol">${res ? resultMainHtml(res) : inputHtml()}</div>
      <aside class="card side" id="sideCol">${sideHtml(res)}</aside>
    </div>`;
  bindCheck();
  if (!res) { loadRecent(); previewMask(); }
}

function inputHtml() {
  return `
    <div class="card" id="dropZone">
      <div class="card-head"><h3>검사할 글</h3><span class="small sub">파일을 끌어다 놓아도 돼요</span></div>
      <textarea class="draft-input" id="draft" placeholder="AI가 써 준 보고서나 메일 초안을 붙여넣어 주세요">${esc(S.draft)}</textarea>
      <div class="preview-line" id="maskPreview">${icon('lock', 'sm')}붙여넣으면 밖으로 보내기 전에 가릴 정보를 미리 보여 드려요</div>
      <div class="card-foot">
        <button class="btn primary" id="runCheck" ${S.running ? 'disabled' : ''}>${icon('shield', 'sm')}검사</button>
        <span class="small sub">Ctrl+Enter</span>
      </div>
    </div>
    ${S.running ? `<div class="banner"><span class="spinner"></span><span id="progressText">${esc(S.progress || '검사를 준비하는 중')}</span></div>` : ''}
    <div class="card recent" id="recent"></div>`;
}

let previewTimer = null;
function previewMask() {
  const ta = $('#draft');
  const line = $('#maskPreview');
  if (!ta || !line) return;
  clearTimeout(previewTimer);
  previewTimer = setTimeout(async () => {
    const text = ta.value.trim();
    if (!text) {
      line.className = 'preview-line';
      line.innerHTML = `${icon('lock', 'sm')}붙여넣으면 밖으로 보내기 전에 가릴 정보를 미리 보여 드려요`;
      return;
    }
    try {
      const r = await api('/api/mask', { text, preview: true });
      const by = {};
      let holds = 0;
      for (const s of r.spans || []) { if (s.hold) holds++; else by[s.kind] = (by[s.kind] || 0) + 1; }
      const parts = Object.entries(by).map(([k, n]) => `${PII[k] || k} ${n}`);
      const total = Object.values(by).reduce((a, b) => a + b, 0);
      line.className = `preview-line ${total || holds ? 'has' : ''}`;
      line.innerHTML = total || holds
        ? `${icon('lock', 'sm')}밖으로 보내기 전에 내 PC에서 가릴 정보 <b>${total}건</b> · ${esc(parts.join(' · '))}${holds ? ` · 확인 필요 ${holds}건` : ''}`
        : `${icon('check', 'sm')}가릴 개인정보를 찾지 못했어요`;
    } catch (_) { /* 미리보기는 실패해도 넘어간다 */ }
  }, 350);
}

async function loadRecent() {
  const box = $('#recent');
  if (!box) return;
  let jobs = [];
  try { jobs = await api('/api/jobs?limit=8'); } catch (_) { box.remove(); return; }
  if (!jobs.length) { box.remove(); return; }
  box.innerHTML = `<div class="card-head"><h3>최근 검사</h3></div>${jobs.map((j) => {
    const sum = j.summary || {};
    const chips = SEVERITY.filter((k) => sum[k]).map((k) => `<span class="tag ${KIND[k].cls}">${KIND[k].ko} ${sum[k]}</span>`).join(' ');
    const stateChip = j.status === 'running' ? '<span class="chip blue">검사 중</span>' : j.status === 'error' ? '<span class="chip red">실패</span>' : chips;
    return `<a href="#job/${esc(j.id)}"><span class="t">${esc(j.title || '(제목 없음)')}</span>${stateChip}<span class="small muted">${ago(j.created)}</span></a>`;
  }).join('')}`;
}

function bindCheck() {
  const ta = $('#draft');
  if (ta) {
    ta.addEventListener('input', () => { S.draft = ta.value; previewMask(); });
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) startCheck(); });
    const zone = $('#dropZone');
    zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('drop-on'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('drop-on'));
    zone.addEventListener('drop', async (e) => {
      e.preventDefault();
      zone.classList.remove('drop-on');
      const f = e.dataTransfer.files[0];
      if (!f) return;
      try {
        const p = window.desk ? window.desk.pathForFile(f) : null;
        const text = p ? (await api('/api/extract', { path: p })).text : await f.text();
        S.draft = text;
        ta.value = text;
        previewMask();
      } catch (err) { toast(err.message); }
    });
  }
  $('#runCheck')?.addEventListener('click', startCheck);
  $('#again')?.addEventListener('click', () => { S.draft = S.result?._draft || S.draft; startCheck(); });
  $('#newDraft')?.addEventListener('click', () => { S.result = null; S.job = null; S.draft = ''; location.hash = '#check'; renderCheck(); });
  document.querySelectorAll('.seg [data-view]').forEach((b) => b.addEventListener('click', () => { S.view = b.dataset.view; renderCheck(); }));
  document.querySelectorAll('.tabs [data-tab]').forEach((b) => b.addEventListener('click', () => { S.tab = b.dataset.tab; $('#sideCol').innerHTML = sideHtml(S.result); bindTabs(); }));
  bindTabs();
  $('#saveRule')?.addEventListener('click', saveRule);
  const main = $('#mainCol');
  if (main && !main.dataset.bound) {
    main.dataset.bound = '1';
    bindResultActions(main, { onRule: (claim) => { const r = $('#ruleText'); if (r) { r.focus(); r.placeholder = `예: ${claim.slice(0, 40)}… 에 대한 기준`; r.scrollIntoView({ behavior: 'smooth', block: 'center' }); } } });
  }
}

function bindTabs() {
  document.querySelectorAll('.tabs [data-tab]').forEach((b) => {
    b.onclick = () => { S.tab = b.dataset.tab; $('#sideCol').innerHTML = sideHtml(S.result); bindTabs(); };
  });
  const side = $('#sideCol');
  if (side && !side.dataset.bound) { side.dataset.bound = '1'; bindResultActions(side); }
}

async function startCheck() {
  const draft = (S.draft || '').trim();
  if (!draft) { toast('검사할 글을 붙여넣어 주세요'); return; }
  if (S.running) return;
  S.running = true;
  S.active = 'search';
  S.result = null;
  S.progress = '검사를 준비하는 중';
  renderCheck();
  try {
    const model = (S.status?.model || {}).model;
    const out = await runCheck(draft, {
      origin: 'main',
      modelName: model,
      searchBackend: (S.status?.index || {}).backend,
      onProgress: (txt, job) => {
        S.progress = txt;
        const el = $('#progressText');
        if (el) el.textContent = txt;
        const act = activeEngine(job) || 'all';
        if (act !== S.active) {
          S.active = act;
          const strip = $('#engineStrip');
          if (strip) strip.innerHTML = engineStrip(S.status, { active: act });
        }
      },
    });
    S.running = false;
    S.active = null;
    if (out.result) {
      S.result = { ...out.result, _draft: out.job?.draft || draft };
      S.job = out.job;
      if (out.job) history.replaceState(null, '', `#job/${out.job.id}`);
    }
  } catch (e) {
    S.running = false;
    toast(`검사하지 못했어요 · ${e.message}`, 4000);
  }
  renderCheck();
  refreshStatus();
}

async function openJob(id) {
  try {
    const j = await api(`/api/jobs/${encodeURIComponent(id)}`);
    if (j.status === 'running') {
      S.draft = j.draft || '';
      S.running = true;
      renderCheck();
      const out = await runCheck(j.draft, { origin: j.origin }); // 같은 글을 새로 돌리지 않도록: 끝날 때까지 이 작업만 본다
      S.running = false;
      S.result = out.result ? { ...out.result, _draft: j.draft } : null;
    } else if (j.result) {
      S.result = { ...j.result, _draft: j.draft || '' };
      S.draft = j.draft || '';
      api(`/api/jobs/${j.id}/seen`, {}).catch(() => {});
    } else {
      toast(j.error ? `이 검사는 실패했어요 · ${j.error}` : '결과가 없어요');
    }
    S.job = j;
  } catch (e) { toast(e.message); }
  renderCheck();
}

/* 결과 (가운데) */
function resultMainHtml(res) {
  const items = orderedItems(res);
  const sum = summaryCounts(res);
  const tiles = [['CONFLICT', 'conflict'], ['OUTDATED_REF', 'outdated'], ['NORMAL', 'normal'], ['NO_EVIDENCE', 'noev']]
    .map(([k, cls]) => `<div class="tile ${cls} ${sum[k] ? '' : 'zero'}"><span>${KIND[k].ko}</span><b>${sum[k] || 0}</b></div>`).join('');
  const blocked = res.status === 'BLOCKED'
    ? `<div class="banner err">${icon('lock', 'sm')}개인정보가 남아 있어 밖으로 보내지 않았어요. ${esc(res.block_reason || '')}</div>` : '';
  return `
    ${draftTwinHtml(res, items)}
    <div class="row wrap">${callChips(res)}</div>
    ${blocked}
    <div class="tiles">${tiles}</div>
    ${items.map((it) => itemCard(it)).join('')}
    ${items.length ? '' : '<div class="card empty">검사할 쟁점이 없었어요</div>'}
    <div class="card card-pad rulebox">
      <div class="row" style="margin-bottom:8px"><b>바뀐 규칙 한 줄로 남기기</b></div>
      <div class="row"><input class="input grow" id="ruleText" placeholder="예: 외부 공유는 공유 드라이브 '고객사' 폴더 링크로만 한다">
        <button class="btn primary" id="saveRule">저장 ${icon('enter', 'sm')}</button></div>
      <div class="small sub" style="margin-top:6px">내 PC의 rules 폴더에 저장되고, 몇 초 안에 AutoRAG 색인에 들어가 다음 검사부터 반영돼요</div>
    </div>`;
}

// 초안: 내 화면(실명)과 AI가 본 글(가명)을 나란히. 문장마다 판정 색 밑줄과 카드 번호
function claimRanges(res, items) {
  const masked = res.masked_draft || '';
  const byClaim = new Map();
  for (const it of items) {
    const key = it.claim_masked || '';
    if (!key) continue;
    if (!byClaim.has(key)) byClaim.set(key, { nums: [], kinds: [] });
    byClaim.get(key).nums.push(it._n);
    byClaim.get(key).kinds.push(it.kind);
  }
  const ranges = [];
  for (const [claim, v] of byClaim) {
    const s = masked.indexOf(claim);
    if (s < 0) continue;
    const worst = SEVERITY.find((k) => v.kinds.includes(k)) || 'NORMAL';
    ranges.push({ s, e: s + claim.length, nums: v.nums, cls: KIND[worst].cls });
  }
  return ranges.sort((a, b) => a.s - b.s);
}

// 가명 글의 위치 → 원래 글의 위치 (가린 구간의 길이 차이를 더한다)
function spanTable(res) {
  const spans = [...(res.spans || [])].filter((s) => Number.isInteger(s.start)).sort((a, b) => a.start - b.start);
  let shift = 0;
  return spans.map((s) => {
    const mStart = s.start + shift;
    const mEnd = mStart + s.token.length;
    shift += s.token.length - (s.end - s.start);
    return { ...s, mStart, mEnd };
  });
}
function toOrig(i, table) {
  let delta = 0;
  for (const s of table) {
    if (i <= s.mStart) break;
    if (i < s.mEnd) return s.start;
    delta = s.end - s.mEnd;
  }
  return i + delta;
}

function decorateMasked(text, tokens) {
  if (!tokens.length) return esc(text);
  const re = new RegExp(tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).sort((a, b) => b.length - a.length).join('|'), 'g');
  let out = '';
  let last = 0;
  for (const m of text.matchAll(re)) {
    out += esc(text.slice(last, m.index)) + `<span class="tok">${esc(m[0])}</span>`;
    last = m.index + m[0].length;
  }
  return out + esc(text.slice(last));
}

function markText(text, ranges, deco) {
  let out = '';
  let pos = 0;
  for (const r of ranges) {
    if (r.s < pos) continue;
    out += deco(text.slice(pos, r.s), pos);
    out += `<span class="cl ${r.cls}">${deco(text.slice(r.s, r.e), r.s)}</span><sup>${r.nums.join(',')}</sup>`;
    pos = r.e;
  }
  return out + deco(text.slice(pos), pos);
}

function draftTwinHtml(res, items) {
  const masked = res.masked_draft || '';
  const real = (res._draft || '').trim();
  const table = spanTable(res);
  const ranges = claimRanges(res, items);
  const tokens = [...new Set(table.map((s) => s.token))];
  const realRanges = ranges.map((r) => ({ ...r, s: toOrig(r.s, table), e: toOrig(r.e, table) }));
  // 실명 쪽: 가린 자리에 점선 밑줄, 마우스를 올리면 AI에게 보낸 가명
  const decoReal = (seg, off) => {
    let out = '';
    let p = 0;
    for (const s of table) {
      if (s.end <= off || s.start >= off + seg.length) continue;
      const a = Math.max(s.start - off, p);
      const b = Math.min(s.end - off, seg.length);
      if (a < p) continue;
      out += esc(seg.slice(p, a)) + `<span class="real" title="AI에게는 ${esc(s.token)}로 보냄">${esc(seg.slice(a, b))}</span>`;
      p = b;
    }
    return out + esc(seg.slice(p));
  };
  const pairs = maskPairs(res);
  const shown = pairs.filter((p) => !p.hold);
  const holds = pairs.filter((p) => p.hold);
  const v = S.view;
  const realPane = `<div><h6>${icon('monitor', 'sm')}내 화면 <span class="chip">실명 · 이 PC에서만</span></h6>
      <div class="draft-text">${real ? markText(real, realRanges, decoReal) : '<span class="muted">원래 글이 없어요</span>'}</div></div>`;
  const maskPane = `<div><h6>${icon('cloud', 'sm')}AI가 본 글 <span class="chip violet">가명 · Qwen에 보낸 그대로</span></h6>
      <div class="draft-text">${markText(masked, ranges, (seg) => decorateMasked(seg, tokens))}</div></div>`;
  return `
    <div class="card">
      <div class="card-head">
        <h3>검사한 글</h3>
        <div class="seg">
          <button data-view="both" class="${v === 'both' ? 'on' : ''}">나란히</button>
          <button data-view="real" class="${v === 'real' ? 'on' : ''}">내 화면 (실명)</button>
          <button data-view="masked" class="${v === 'masked' ? 'on' : ''}">AI가 본 글 (가명)</button>
        </div>
      </div>
      <div class="twin ${v === 'both' ? '' : 'one'}">${v !== 'masked' ? realPane : ''}${v !== 'real' ? maskPane : ''}</div>
      <div class="pairs">${icon('lock', 'sm')}<span>밖으로 보내기 전 가린 정보 <b>${shown.length}건</b></span>
        ${shown.map((p) => `<span class="pair"><b>${esc(p.real)}</b>→ ${esc(p.token)}</span>`).join('')}
        ${holds.length ? `<a class="chip amber" href="#holds">확인 필요 ${holds.length}건 · 보류함</a>` : ''}
      </div>
      <div class="card-foot">
        <button class="btn primary" id="again">${icon('refresh', 'sm')}다시 검사</button>
        <button class="btn" id="newDraft">새 글 붙여넣기</button>
      </div>
    </div>`;
}

async function saveRule() {
  const inp = $('#ruleText');
  const text = (inp?.value || '').trim();
  if (!text) { toast('남길 규칙을 한 줄로 적어 주세요'); return; }
  try {
    await api('/api/rules', { text });
    inp.value = '';
    toast('저장했어요 · 다음 검사부터 반영돼요');
    refreshStatus();
  } catch (e) { toast(e.message); }
}

/* 오른쪽: 사고과정 / 근거 원문 */
function sideHtml(res) {
  const tab = S.tab;
  return `
    <div class="tabs"><button data-tab="steps" class="${tab === 'steps' ? 'on' : ''}">사고과정</button>
      <button data-tab="evidence" class="${tab === 'evidence' ? 'on' : ''}">근거 원문</button></div>
    <div class="tabpane">${tab === 'steps' ? stepsHtml(res) : evidenceHtml(res)}</div>
    ${res && tab === 'steps' ? `<div class="side-foot">${footBadges(res)}</div>` : ''}`;
}

function stepRow({ title, note = '', time = '', body = '', state = 'ok', warn = false }) {
  const dotIcon = state === 'ok' ? icon('check') : state === 'idle' ? '' : icon('alert');
  return `<div class="step"><span class="dot ${state === 'ok' ? '' : state}">${dotIcon}</span>
    <h5 class="${warn ? 'warn' : ''}">${title}${note ? ` <small>${note}</small>` : ''}${time ? `<span class="t">${time}</span>` : ''}</h5>${body}</div>`;
}

function hostOf(url) {
  try { return new URL(url).host.replace(/^.*?(\w+\.aliyuncs\.com)$/, '$1'); } catch (_) { return ''; }
}

function stepsHtml(res) {
  const model = S.status?.model || {};
  const host = hostOf(model.base_url);
  const maskName = ENGINE_KO[(S.status?.masking || {}).engine] || '마스킹 모델';
  if (!res) {
    // 검사 전: 이 검사가 무엇을 어디서 하는지 미리 보여 준다
    return `
      <p class="small sub" style="margin:0 0 12px">검사하면 이 순서로 진행돼요. 찾는 건 내 PC 안에서 실명 그대로, 밖으로 나가는 건 가린 글만이에요.</p>
      <div class="zone pc"><div class="zone-head">${icon('monitor', 'sm')}내 PC 안</div>
        ${stepRow({ title: 'AutoRAG로 근거 찾기', note: '내 PC 원문', state: 'idle', body: '<p>문장마다 내 문서에서 최신 기준을 찾아요. 이 단계는 PC 밖으로 아무것도 보내지 않아요</p>' })}
        ${stepRow({ title: '보내기 직전에 가리기', note: esc(maskName), state: 'idle', body: '<p>Qwen에 보낼 문장과 찾은 근거 조각의 이름·연락처·계좌를 가명(인물_A, 전화_1)으로 바꿔요</p>' })}
        ${stepRow({ title: '보내기 전 검사', state: 'idle', body: '<p>보내기 직전 본문 전체를 다시 검사해 실명이 남으면 막아요</p>' })}
      </div>
      <div class="boundary">${icon('arrowUp', 'sm')}<span>여기서부터 PC 밖 · <b>가명 글만</b> 나가요</span></div>
      <div class="zone out"><div class="zone-head">${icon('cloud', 'sm')}PC 밖 · Qwen API${host ? ` <small>${esc(host)}</small>` : ''}</div>
        ${stepRow({ title: 'Qwen으로 판정', note: esc(model.model || '모델 미설정'), state: 'idle', body: '<p>가명 문장과 가명 근거 조각을 대조해 충돌·구버전·정상을 정해요</p>' })}
      </div>
      <div class="boundary">${icon('monitor', 'sm')}<span>결과만 다시 내 PC로 · 실명은 이 화면에서만 되돌려요</span></div>`;
  }
  const f = callFacts(res);
  const mask = stepOf(res, 'mask') || {};
  const split = stepOf(res, 'split') || {};
  const retr = stepOf(res, 'retrieve') || {};
  const judge = stepOf(res, 'judge') || {};
  const fin = stepOf(res, 'final') || {};
  const restore = stepOf(res, 'restore') || {};
  const pairs = maskPairs(res).filter((p) => !p.hold);
  const kinds = {};
  pairs.forEach((p) => { kinds[PII[p.kind] || p.kind] = (kinds[PII[p.kind] || p.kind] || 0) + 1; });
  const kindTxt = Object.entries(kinds).map(([k, n]) => `${k} ${n}`).join(' · ');
  const engineWarn = mask.engine_id === 'rules' || mask.warning;

  let html = `<div class="zone pc"><div class="zone-head">${icon('monitor', 'sm')}내 PC 안 <small>실명이 있는 곳</small></div>`;
  if (split.claims) html += stepRow({ title: '문장 나누기', body: `<p>${split.claims}개 문장으로 나눠 하나씩 대조</p>` });
  if (res.status !== 'BLOCKED' || retr.backend) {
    const docs = [...new Set((retr.found || []).map((c) => c.title))].slice(0, 6);
    html += stepRow({
      title: f.autorag ? 'AutoRAG로 근거 찾기' : '근거 찾기', note: f.autorag ? '내 PC 원문' : esc(searchLabel(f)), time: secs(f.retrMs),
      state: f.local ? 'warn' : 'ok', warn: f.local,
      body: `<p>${f.autorag ? 'AutoRAG Agent(@autorag/librarian) 키워드+의미 검색' : '내 PC 로컬 검색'} · 검색 ${f.searches}회 · 후보 ${f.candidates}개</p>
        <p class="small sub">찾는 동안은 PC 밖으로 보낸 것 없음</p>
        ${docs.length ? `<div class="chips">${docs.map((t) => `<span class="chip">${esc(t)}</span>`).join('')}</div>` : ''}`,
    });
  }
  html += stepRow({
    title: '보내기 직전에 가리기', note: esc(ENGINE_KO[mask.engine_id] || mask.engine || ''), time: secs(mask.ms), state: engineWarn ? 'warn' : 'ok', warn: engineWarn,
    body: `<p>${pairs.length ? `초안의 ${esc(kindTxt)} → 가명 ${pairs.length}건` : '초안에 가릴 개인정보 없음'}${f.chunkMasked ? ` · 근거 조각 ${f.chunkMasked}건` : ''}${f.holds ? ` · 확인 필요 ${f.holds}건은 보류로 가림` : ''}</p>
      ${engineWarn && mask.warning ? `<p class="small" style="color:var(--amber)">${esc(mask.warning)}</p>` : ''}
      ${pairs.length ? `<div class="chips">${pairs.slice(0, 6).map((p) => `<span class="chip">${esc(p.real)} → <span class="tok">${esc(p.token)}</span></span>`).join('')}</div>` : ''}`,
  });
  if (res.status === 'BLOCKED') {
    html += stepRow({ title: '보내기 전 검사', state: 'bad', body: `<p>개인정보가 남아 밖으로 보내지 않았어요. ${esc(res.block_reason || '')}</p>` });
    html += '</div>';
    html += `<div class="boundary">${icon('lock', 'sm')}<span>PC 밖으로 나간 글 <b>0건</b> · Qwen 호출 0회</span></div>`;
    return html;
  }
  const safeOk = fin.ok !== false && !f.unverified;
  html += stepRow({
    title: '보내기 전 검사', state: safeOk ? 'ok' : 'bad',
    body: f.unverified
      ? `<p style="color:var(--red)">검사 기록 없이 나간 요청 ${f.unverified}건</p>`
      : `<p>${f.checked ? `요청 ${f.checked}건을 보내기 직전에 다시 검사 · 통과` : '보낸 요청 없음'} · <b>보낸 글에 남은 개인정보 0건</b></p>
        ${f.blocked ? `<p class="small" style="color:var(--amber)">막은 요청 ${f.blocked}건</p>` : ''}`,
  });
  html += '</div>';
  html += `<div class="boundary">${icon('arrowUp', 'sm')}<span>PC 밖으로 나간 것 · <b>가명 문장 ${split.claims || 0}개와 가명 근거 조각</b> · 실명 0</span></div>`;
  html += `<div class="zone out"><div class="zone-head">${icon('cloud', 'sm')}PC 밖 · Qwen API${host ? ` <small>${esc(host)}</small>` : ''}</div>`;
  html += stepRow({
    title: 'Qwen API로 판정', note: '', time: secs(f.judgeMs), state: f.calls ? 'ok' : (judge.error ? 'bad' : 'warn'),
    body: f.calls
      ? `<p><b>${esc(f.model || judge.engine || '')}</b> 호출 ${f.calls}회 · 인용 문장은 원문과 대조해 확인</p>`
      : `<p>Qwen 호출 0회 · ${f.model ? '근거가 없어 보내지 않음' : '판정 모델 미연결 · 찾은 근거만 표시'}</p>`,
  });
  if (judge.error) html += `<p class="small" style="color:var(--red);margin:4px 0 0 28px">${esc(judge.code || '')} ${esc(judge.error)}</p>`;
  html += '</div>';
  html += `<div class="boundary">${icon('monitor', 'sm')}<span>판정 결과만 다시 내 PC로</span></div>`;
  const rp = restore.pairs || [];
  html += `<div class="zone pc">${stepRow({
    title: '실명 되돌리기', note: '이 화면에서만',
    body: rp.length ? `<div class="chips">${rp.map((p) => `<span class="chip"><span class="tok">${esc(p.token)}</span> → ${esc(p.real)}</span>`).join('')}</div>` : '<p>되돌릴 가명 없음</p>',
  })}</div>`;
  return html;
}

function footBadges(res) {
  const f = callFacts(res);
  return `<span class="chip ${f.autorag ? 'blue' : 'amber'}">${icon('search', 'sm')}${f.autorag ? 'AutoRAG' : '로컬'} 검색 ${f.searches}회</span>
    <span class="chip safe">${icon('lock', 'sm')}가명 ${f.masked}건 · 밖으로 나간 실명 0</span>
    <span class="chip qwen">${icon('cloud', 'sm')}Qwen ${esc(f.model || '')} ${f.calls}회</span>`;
}

function evidenceHtml(res) {
  if (!res) return '<div class="empty">검사하면 판정에 쓴 근거 원문이 여기 나와요</div>';
  const items = orderedItems(res).filter((it) => (it.evidence || []).length);
  const refs = (res.items || []).flatMap((it) => it.refs || []);
  let html = items.length ? '' : '<div class="empty">판정에 쓴 근거가 없어요</div>';
  for (const it of items) {
    const ev = it.evidence[0];
    html += `<div class="ev-item"><h6><span class="tag ${KIND[it.kind].cls}">${it._n}</span>${esc(ev.title || '')}<span class="small muted">${shortDate(ev.date)}</span></h6>
      <div>${esc(ev.quoted_span || '')}</div><div style="margin-top:6px">${evidenceChip(ev, it._n)}</div></div>`;
  }
  if (refs.length) {
    html += '<h5 style="margin:16px 0 4px">참고만 한 자료 <small class="sub">판정에 쓰지 않음</small></h5>';
    html += refs.map((r) => `<div class="ev-item"><h6>${esc(r.title || '')}<span class="chip">${esc(r.why)}</span></h6>
      <span class="small muted">${shortDate(r.date)}</span> ${r.original || r.file ? `<button class="src" data-open="${esc(r.original || r.file)}">원본 열기 ${icon('external', 'sm')}</button>` : ''}</div>`).join('');
  }
  return html;
}

/* ───────── 보류함 ───────── */
async function renderHolds() {
  view().innerHTML = `<div class="page-head"><div><h1>보류함</h1><p>개인정보인지 확실하지 않은 말은 밖으로 보내기 전에 여기서 멈춰요. 한 번 정하면 다음부터는 알아서 처리해요</p></div></div>
    <div class="empty">불러오는 중…</div>`;
  let items = [];
  try { items = await api('/api/holds'); } catch (e) { toast(e.message); }
  const st = S.status || {};
  const m = st.masking || {};
  const groups = (m.stats || {}).groups || {};
  const order = ['이름', '연락처', '계좌번호', 'API 키'];
  const keys = [...order.filter((k) => k in groups || true), ...Object.keys(groups).filter((k) => !order.includes(k))];
  if (!items.find((i) => i.id === S.holdId)) S.holdId = items[0]?.id || null;
  const cur = items.find((i) => i.id === S.holdId);
  view().innerHTML = `
    <div class="page-head"><div><h1>보류함</h1><p>개인정보인지 확실하지 않은 말은 밖으로 보내기 전에 여기서 멈춰요. 한 번 정하면 다음부터는 알아서 처리해요</p></div></div>
    <div class="card card-pad row" style="justify-content:space-between;margin-bottom:20px">
      <div><b>오늘 자동으로 가린 정보</b>
        <div class="statline">${keys.map((k) => `<span>${esc(k)} <b>${groups[k] || 0}</b></span>`).join('')}</div></div>
      <div class="row small sub">보내기 직전 재검사 ${(m.stats || {}).rechecks || 0}회 · 걸린 것 ${(m.stats || {}).caught || 0}건
        <span class="chip ${m.connected === false ? 'amber' : 'safe'}">${esc(ENGINE_KO[m.engine] || m.label || '마스킹 모델')} 사용 중</span></div>
    </div>
    <div class="split2">
      <div class="card card-pad"><div class="row"><b>확인할 항목</b>${items.length ? `<span class="badge">${items.length}</span>` : ''}</div>
        ${items.length ? items.map((h) => `<button class="hold-row ${h.id === S.holdId ? 'on' : ''}" data-hold="${esc(h.id)}">
          <div class="row"><b class="grow">${esc(h.text)}</b><span class="small muted">${ago(h.created)}</span></div>
          <div style="font-size:13px">${esc(h.reason || '')}</div>
          <div class="small sub">${esc(h.source_label || h.source || '')} · 지금은 <span class="tok">${esc(h.token)}</span>로 가려서 보냄</div></button>`).join('')
          : '<div class="empty">확인할 항목이 없어요</div>'}
      </div>
      <div class="card card-pad" id="holdDetail">${cur ? holdDetailHtml(cur) : '<div class="empty">애매한 말이 생기면 여기서 정해요</div>'}</div>
    </div>`;
  document.querySelectorAll('[data-hold]').forEach((b) => b.addEventListener('click', () => { S.holdId = b.dataset.hold; S.holdPick = null; renderHolds(); }));
  bindHoldDetail(cur);
}

function holdDetailHtml(h) {
  const [off, len] = h.context_offset || [-1, 0];
  const ctx = h.context || '';
  const ctxHtml = off >= 0 ? `${esc(ctx.slice(0, off))}<mark>${esc(ctx.slice(off, off + len))}</mark>${esc(ctx.slice(off + len))}` : esc(ctx);
  const probs = h.probs || [];
  const best = S.holdPick || (probs[0] && ['ORG', 'PERSON'].includes(probs[0].kind) ? probs[0].kind : 'PERSON');
  const opts = [['ORG', '회사 이름으로 가리기', '회사_'], ['PERSON', '사람 이름으로 가리기', '인물_'], ['keep', '가리지 않기 (개인정보 아님)', '그대로 보냄']];
  return `
    <h3 style="margin:0 0 4px">‘${esc(h.text)}’을 어떻게 처리할까요?</h3>
    <p class="sub" style="margin:0 0 14px">이 말은 아직 정해지지 않아 Qwen에 그대로 보내지 않았어요. 정할 때까지는 <span class="tok">${esc(h.token)}</span>로 가려서만 보내요</p>
    <div class="small sub">앞뒤 문맥 · ${esc(h.source_label || h.source || '')}</div>
    <div class="ctx">${ctxHtml}</div>
    ${probs.length ? `<div class="small sub">내 PC의 마스킹 모델이 본 가능성 (추정치)</div>
      ${probs.map((p) => `<div class="bar"><span>${esc(p.label)}</span><i><em style="width:${p.p}%"></em></i><span>${p.p}%</span></div>`).join('')}` : ''}
    <div class="small sub" style="margin-top:14px">처리 방법</div>
    ${opts.map(([k, label, hint]) => `<label class="opt ${best === k ? 'on' : ''}"><input type="radio" name="pick" value="${k}" ${best === k ? 'checked' : ''}><span>${label}</span><span>${hint}</span></label>`).join('')}
    <label class="row" style="margin:14px 0"><input type="checkbox" id="remember" checked> 앞으로 ‘${esc(h.text)}’은 같은 방식으로 처리하기</label>
    <div class="row"><button class="btn primary" id="holdOk">확인하고 다음 항목</button><button class="btn" id="holdLater">나중에</button>
      <span class="grow"></span><span class="small sub">이 결정은 내 PC의 masking-rules에만 저장돼요</span></div>`;
}

function bindHoldDetail(h) {
  if (!h) return;
  document.querySelectorAll('input[name=pick]').forEach((r) => r.addEventListener('change', () => { S.holdPick = r.value; renderHolds(); }));
  $('#holdOk')?.addEventListener('click', async () => {
    const pick = document.querySelector('input[name=pick]:checked')?.value || 'later';
    try {
      const r = await api(`/api/holds/${encodeURIComponent(h.id)}`, { decision: pick, remember: $('#remember').checked });
      toast(pick === 'keep' ? `‘${h.text}’은 가리지 않아요` : `‘${h.text}’은 이제 ${r.new_token || '가명'}으로 가려요`);
      S.holdPick = null;
      S.holdId = null;
      await refreshStatus();
      renderHolds();
    } catch (e) { toast(e.message); }
  });
  $('#holdLater')?.addEventListener('click', async () => {
    try { await api(`/api/holds/${encodeURIComponent(h.id)}`, { decision: 'later' }); } catch (e) { toast(e.message); }
    toast('나중에 다시 물어볼게요');
  });
}

/* ───────── 문서함 ───────── */
const DOC_KIND = { doc: '문서', chat: 'AI 대화', rule: '한 줄 규칙' };
async function renderDocs() {
  view().innerHTML = `<div class="page-head"><div><h1>문서함</h1><p>AutoRAG가 내 PC 안에서 찾는 최신 문서예요. 찾는 건 원문 그대로, Qwen에 근거로 보낼 때만 가려요</p></div>${indexPill()}</div>
    <div class="card"><div class="empty">불러오는 중…</div></div>`;
  let docs = [];
  try { docs = await api('/api/docs'); } catch (e) { toast(e.message); }
  const totalMasked = docs.reduce((n, d) => n + (d.masked || 0), 0);
  view().querySelector('.card').outerHTML = `
    <div class="banner" style="margin-bottom:16px">${icon('lock', 'sm')}문서 ${docs.length}개 · 근거로 보낼 때 가릴 개인정보 ${totalMasked}건 · 원본 파일은 그대로 둬요</div>
    <div class="card">
      ${docs.length ? docs.map((d) => `<a class="doc-row" href="#doc/${encodeURIComponent(d.doc_id)}">
        <div><div class="t">${esc(d.title)}</div>
          <div class="small sub">${DOC_KIND[d.kind] || esc(d.kind)} · ${esc(d.version ? 'v' + d.version : '')} ${shortDate(d.date)}${d.original_name ? ' · ' + esc(d.original_name) : ''}${d.history ? ` · 이전 판 ${d.history}개` : ''}${d.changes ? ` · 바뀐 곳 ${d.changes}` : ''}</div></div>
        <span class="chip ${d.masked ? 'violet' : ''}">${icon('lock', 'sm')}개인정보 ${d.masked || 0}건</span></a>`).join('')
        : '<div class="empty">아직 문서가 없어요. 설정에서 예시 자료를 넣거나 파일을 끌어다 놓아 주세요</div>'}
    </div>`;
}

async function renderDoc(id) {
  view().innerHTML = '<div class="empty">불러오는 중…</div>';
  let d;
  try { d = await api(`/api/docs/${encodeURIComponent(id)}`); } catch (e) { view().innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  const hist = d.history || [];
  view().innerHTML = `
    <div class="page-head"><div><a href="#docs" class="small">← 문서함</a><h1>${esc(d.title)}</h1>
      <p>${esc(DOC_KIND[d.kind] || d.kind || '')} ${d.version ? 'v' + esc(d.version) : ''} · ${shortDate(d.date)}</p></div>
      ${d.original ? `<button class="btn" data-open="${esc(d.original)}">${icon('external', 'sm')}원본 열기</button>` : ''}</div>
    <div class="card" style="margin-bottom:16px">
      <div class="twin ${d.body && d.body_real && d.body !== d.body_real ? '' : 'one'}">
        <div><h6>${icon('search', 'sm')}AutoRAG가 읽는 원문 <span class="chip">실명 · 내 PC 안</span></h6><div class="doc-body">${esc(d.body_real || d.body || '')}</div></div>
        ${d.body && d.body_real && d.body !== d.body_real ? `<div><h6>${icon('cloud', 'sm')}Qwen에 근거로 나갈 때 <span class="chip violet">가명</span></h6><div class="doc-body">${decorateMasked(d.body, [...new Set((d.body.match(/[가-힣A-Za-z]+_[A-Z0-9]+/g) || []))])}</div></div>` : ''}
      </div>
    </div>
    <div class="card"><div class="card-head"><h3>바뀐 내용 (무엇이·언제·왜)</h3><span class="small sub">${hist.length}곳</span></div>
      ${hist.length ? `<table class="tbl"><tr><th>이전</th><th>지금</th><th>언제</th><th>왜</th></tr>
        ${hist.map((h) => `<tr><td><s class="muted">${esc(h.previous_rule || '—')}</s></td><td><b>${esc(h.new_rule || '(삭제)')}</b></td>
          <td>${shortDate(h.effective_date)}<div class="small muted">${esc(h.previous_version || '')} → ${esc(h.current_version || '')}</div></td><td>${esc(h.reason || '')}</td></tr>`).join('')}</table>`
        : '<div class="empty">이전 판이 없어요</div>'}
    </div>`;
  bindResultActions(view());
}

/* ───────── 파일 관리자: AutoRAG로 묻기 ───────── */
function renderFiles() {
  view().innerHTML = `
    <div class="page-head"><div><h1>파일 관리자</h1><p>내 문서에 물어보면 AutoRAG가 내 PC에서 찾고, 질문과 찾은 조각을 가린 뒤 Qwen이 답해요</p></div>${indexPill()}</div>
    <div style="margin-bottom:16px">${engineStrip(S.status)}</div>
    <div class="card card-pad">
      <div class="row"><input class="input grow" id="askQ" placeholder="예: 출장비 정산은 언제까지 해야 해?"><button class="btn primary" id="askGo">${icon('search', 'sm')}묻기</button></div>
    </div>
    <div id="askOut" style="margin-top:16px"></div>`;
  const go = async () => {
    const q = $('#askQ').value.trim();
    if (!q) return;
    const out = $('#askOut');
    out.innerHTML = '<div class="banner"><span class="spinner"></span>AutoRAG로 내 PC에서 찾고, 가린 뒤 Qwen에 묻는 중</div>';
    try {
      const r = await api('/api/ask', { question: q, top_k: 6 });
      out.innerHTML = `
        <div class="card card-pad" style="margin-bottom:16px">
          <div class="small sub" style="margin-bottom:6px">${icon('cloud', 'sm')} Qwen에 보낸 질문 (가명)</div>
          <div style="margin-bottom:14px">${decorateMasked(r.masked_question || q, (r.spans || []).map((s) => s.token))}</div>
          <b>답</b>
          <p style="margin:6px 0 0">${r.answer ? esc(r.answer) : (r.model_ready ? '근거에서 답을 찾지 못했어요. 지어내지 않았어요.' : '판정 모델이 연결되지 않아 찾은 문서만 보여 드려요.')}</p>
        </div>
        <div class="card"><div class="card-head"><h3>AutoRAG가 찾은 문서</h3><span class="small sub">${(r.sources || []).length}개</span></div>
          ${(r.sources || []).map((s) => `<div class="doc-row"><div><div class="t">[${s.n}] ${esc(s.title)} ${(r.cited || []).includes(s.n) ? '<span class="chip blue">답에 인용</span>' : ''}</div>
            <div class="small">${esc(s.quote || '')}</div></div><span class="small muted">${shortDate(s.date)}</span></div>`).join('') || '<div class="empty">찾은 문서가 없어요</div>'}
        </div>`;
    } catch (e) { out.innerHTML = `<div class="banner err">${esc(e.message)}</div>`; }
  };
  $('#askGo').addEventListener('click', go);
  $('#askQ').addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
}

/* ───────── AI 공유 ───────── */
async function renderShare() {
  view().innerHTML = `<div class="page-head"><div><h1>AI 공유</h1><p>다른 AI에 넘길 때도 가린 글만. 웹 AI에는 가명 요약을, Claude Code·Cursor에는 MCP로 정해진 폴더만 읽기 전용으로 열어요</p></div></div>
    <div class="form-grid"><div class="card" id="sumCard"><div class="empty">불러오는 중…</div></div><div class="card" id="mcpCard"><div class="empty">불러오는 중…</div></div></div>`;
  try {
    const s = await api('/api/share/summary');
    $('#sumCard').innerHTML = `<div class="card-head"><h3>웹 AI용 가명 요약</h3><span class="chip ${s.check?.ok === false ? 'red' : 'safe'}">${icon('lock', 'sm')}${s.check?.ok === false ? '검사에 걸림' : '보내기 전 검사 통과'}</span></div>
      <div class="card-pad"><div class="small sub" style="margin-bottom:8px">최신 기준 ${s.items}개 · ${s.chars}자</div>
      <div class="doc-body" style="max-height:420px">${decorateMasked(s.text || '', [...new Set(((s.text || '').match(/[가-힣A-Za-z]+_[A-Z0-9]+/g) || []))])}</div>
      <button class="btn primary" id="copySum" style="margin-top:12px">${icon('copy', 'sm')}가명 요약 복사</button></div>`;
    $('#copySum').addEventListener('click', async () => { if (window.desk) await window.desk.copy(s.text); else await navigator.clipboard.writeText(s.text); toast('가명 요약을 복사했어요'); });
  } catch (e) { $('#sumCard').innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  try {
    const m = await api('/api/share/mcp');
    $('#mcpCard').innerHTML = `<div class="card-head"><h3>Claude Code · Cursor 연결 (MCP)</h3><span class="chip blue">${esc(m.engine || '')}</span></div>
      <div class="card-pad"><div class="small sub">열어 주는 폴더 · 문서 ${m.doc_count}개</div><div class="mono small" style="margin:4px 0 12px">${esc(m.folder || '')}</div>
      <div class="small sub">열어 주지 않는 것</div><div class="row wrap" style="margin:6px 0 12px">${(m.blocked || []).map((b) => `<span class="chip red">${esc(b)}</span>`).join('')}</div>
      ${m.claude_code ? `<div class="small sub">Claude Code</div><pre class="code">${esc(m.claude_code)}</pre>` : ''}
      <div class="small sub">설정 JSON (${esc(m.cursor_path || '')})</div><pre class="code">${esc(m.json || '')}</pre></div>`;
  } catch (e) { $('#mcpCard').innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
}

/* ───────── 액션 링 설정 ───────── */
async function renderRingSettings() {
  let s = {};
  try { s = await api('/api/settings'); } catch (e) { toast(e.message); }
  const r = s.ring || {};
  view().innerHTML = `
    <div class="page-head"><div><h1>액션 링</h1><p>어느 창에서든 글을 고르고 단축키를 누르면 커서 옆에 링이 떠요</p></div>
      <button class="btn" id="tryRing">${icon('ring', 'sm')}링 띄워 보기</button></div>
    <div class="form-grid">
      <div class="card card-pad">
        <label class="field"><span>링 띄우기</span><input class="input mono" id="hk" value="${esc(r.hotkey || 'Control+Alt+K')}"></label>
        <label class="field"><span>고른 글 바로 검사</span><input class="input mono" id="hkCheck" value="${esc(r.hotkey_check || '')}"></label>
        <label class="field"><span>고른 글로 묻기</span><input class="input mono" id="hkAsk" value="${esc(r.hotkey_ask || '')}"><small>Electron 단축키 표기 (예: Control+Alt+K)</small></label>
        <label class="field"><span>버블 이름</span><select class="input" id="labels"><option value="hover" ${r.labels !== 'always' ? 'selected' : ''}>올렸을 때만</option><option value="always" ${r.labels === 'always' ? 'selected' : ''}>항상 보이기</option></select></label>
        <label class="row" style="margin-bottom:8px"><input type="checkbox" id="blur" ${r.close_on_blur !== false ? 'checked' : ''}> 다른 곳을 누르면 링 닫기</label>
        <label class="row" style="margin-bottom:16px"><input type="checkbox" id="pii" ${r.show_pii_count !== false ? 'checked' : ''}> 링 아래에 가릴 개인정보 건수 보이기</label>
        <button class="btn primary" id="saveRing">저장</button>
      </div>
      <div class="card card-pad">
        <b>버블 8개</b>
        <table class="tbl" style="margin-top:8px">${RING_ACTIONS.map((a, i) => `<tr><td class="mono">${i + 1}</td><td>${icon(a.icon, 'sm')} ${a.label}</td><td class="sub">${a.desc}</td></tr>`).join('')}</table>
      </div>
    </div>`;
  $('#tryRing').addEventListener('click', () => (window.desk ? window.desk.showRing() : toast('앱에서만 띄울 수 있어요')));
  $('#saveRing').addEventListener('click', async () => {
    const ring = {
      hotkey: $('#hk').value.trim(), hotkey_check: $('#hkCheck').value.trim(), hotkey_ask: $('#hkAsk').value.trim(),
      labels: $('#labels').value, close_on_blur: $('#blur').checked, show_pii_count: $('#pii').checked,
    };
    try {
      await api('/api/settings', { ring });
      const failed = window.desk ? await window.desk.reloadShortcuts() : [];
      toast(failed && failed.length ? `${failed.join(', ')}는 다른 프로그램이 쓰고 있어요` : '저장했어요');
    } catch (e) { toast(e.message); }
  });
}

// 링 버블 (overlay.js 와 같은 순서)
const RING_ACTIONS = [
  { id: 'check', icon: 'shield', label: '규칙 충돌 검사', desc: '고른 글을 최신 기준과 대조해요' },
  { id: 'related', icon: 'fileSearch', label: '관련 문서 찾기', desc: 'AutoRAG로 관련 문서를 찾아요' },
  { id: 'rule', icon: 'pencil', label: '한 줄 규칙 저장', desc: '고른 글을 규칙으로 남겨요' },
  { id: 'pseudo_copy', icon: 'copy', label: '가명으로 복사', desc: '개인정보를 가명으로 바꿔 복사해요' },
  { id: 'hold', icon: 'eyeOff', label: '보류함', desc: '애매한 개인정보를 정해요' },
  { id: 'share', icon: 'share', label: 'AI 공유', desc: '가명 요약을 복사해요' },
  { id: 'history', icon: 'history', label: '바뀐 이력', desc: '문서함에서 이력을 봐요' },
  { id: 'ask', icon: 'folderSearch', label: '내 문서에 묻기', desc: 'AutoRAG로 찾고 Qwen이 답해요' },
];

/* ───────── 설정 ───────── */
async function renderSettings() {
  let s = {};
  try { s = await api('/api/settings'); } catch (e) { toast(e.message); }
  await refreshStatus();
  const st = S.status || {};
  const key = window.desk ? await window.desk.keyStatus() : { saved: !!st.model?.key, secure: false };
  const m = st.masking || {};
  view().innerHTML = `
    <div class="page-head"><div><h1>설정</h1><p>판정 모델, 검색, 마스킹</p></div></div>
    <div class="form-grid">
      <div class="card card-pad">
        <h3 style="margin-top:0">판정 모델 (Qwen API)</h3>
        <label class="field"><span>주소 (OpenAI 호환)</span><input class="input mono" id="baseUrl" value="${esc(s.qwen_base_url || '')}" placeholder="https://…/compatible-mode/v1"></label>
        <label class="field"><span>모델 이름</span><input class="input mono" id="model" value="${esc(s.qwen_model || '')}" placeholder="qwen3.8-flash"></label>
        <label class="field"><span>API 키</span><input class="input mono" id="apiKey" type="password" placeholder="${key.saved ? '저장됨 · 바꾸려면 새로 입력' : '키를 넣어 주세요'}">
          <small>${key.secure ? 'Windows 암호화 저장소(DPAPI)에만 저장하고 설정 파일에는 쓰지 않아요' : '이 실행 동안 메모리에만 둬요'}</small></label>
        <div class="row small sub" style="margin-bottom:14px">상태 <span class="chip ${st.model?.ready ? 'safe' : 'amber'}">${st.model?.ready ? '연결 준비됨' : '키 또는 주소 없음'}</span> 응답 형식 ${esc(st.model?.mode || s.qwen_response_mode || '')}</div>
        <button class="btn primary" id="saveModel">저장</button>
      </div>
      <div class="stack">
        <div class="card card-pad">
          <h3 style="margin-top:0">마스킹</h3>
          <div class="row" style="margin-bottom:10px"><span class="chip ${m.connected === false ? 'amber' : 'safe'}">${icon('shield', 'sm')}${esc(ENGINE_KO[m.engine] || m.label || '확인 중')}</span>
            ${m.error ? `<span class="small" style="color:var(--amber)">${esc(m.error)}</span>` : ''}</div>
          <label class="field"><span>마스킹 모델 폴더</span><input class="input mono" id="maskPath" value="${esc(s.mask_model_path || '')}"></label>
          <button class="btn" id="saveMask">저장</button>
        </div>
        <div class="card card-pad">
          <h3 style="margin-top:0">검색</h3>
          <div class="row" style="margin-bottom:10px">${indexPill()}</div>
          <p class="small sub" style="margin-top:0">${esc(st.index?.message || '')}</p>
          <label class="field"><span>검색 방식</span><select class="input" id="backend">
            ${[['auto', 'AutoRAG (실패하면 로컬)'], ['autorag', 'AutoRAG만'], ['local', '로컬만']].map(([v, l]) => `<option value="${v}" ${s.retrieval_backend === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
          <div class="row"><button class="btn" id="saveBackend">저장</button><button class="btn" id="reindex">${icon('refresh', 'sm')}다시 색인</button></div>
        </div>
        <div class="card card-pad">
          <h3 style="margin-top:0">데이터</h3>
          <div class="small sub">데이터 폴더</div><div class="mono small" style="margin-bottom:12px">${esc(st.data_dir || '')}</div>
          <button class="btn" id="seed">${icon('plus', 'sm')}예시 자료 넣기</button>
        </div>
      </div>
    </div>`;
  $('#saveModel').addEventListener('click', async () => {
    try {
      await api('/api/settings', { qwen_base_url: $('#baseUrl').value.trim(), qwen_model: $('#model').value.trim() });
      const k = $('#apiKey').value.trim();
      if (k) { if (window.desk) await window.desk.setKey(k); else await api('/api/runtime-key', { key: k }); }
      toast('저장했어요');
      renderSettings();
    } catch (e) { toast(e.message); }
  });
  $('#saveMask').addEventListener('click', async () => {
    try { await api('/api/settings', { mask_model_path: $('#maskPath').value.trim() }); toast('저장했어요'); renderSettings(); } catch (e) { toast(e.message); }
  });
  $('#saveBackend').addEventListener('click', async () => {
    try { await api('/api/settings', { retrieval_backend: $('#backend').value }); toast('저장했어요 · AutoRAG를 다시 확인해요'); setTimeout(renderSettings, 1500); } catch (e) { toast(e.message); }
  });
  $('#reindex').addEventListener('click', async () => {
    try { await api('/api/reindex', {}); toast('다시 색인하는 중이에요'); setTimeout(refreshStatus, 2000); } catch (e) { toast(e.message); }
  });
  $('#seed').addEventListener('click', async () => {
    try { await api('/api/seed', {}); toast('예시 자료를 넣었어요'); refreshStatus(); } catch (e) { toast(e.message); }
  });
}

/* ───────── 주소 ───────── */
function route() {
  const [name, ...rest] = (location.hash.slice(1) || 'check').split('/');
  const arg = decodeURIComponent(rest.join('/'));
  renderNav();
  window.scrollTo(0, 0);
  switch (name) {
    case 'job': return openJob(arg);
    case 'holds': return renderHolds();
    case 'docs': return renderDocs();
    case 'doc': return renderDoc(arg);
    case 'files': return renderFiles();
    case 'share': return renderShare();
    case 'ring': return renderRingSettings();
    case 'settings': return renderSettings();
    default: return renderCheck();
  }
}

(async function main() {
  await deskBoot();
  await refreshStatus();
  window.addEventListener('hashchange', route);
  if (window.desk) {
    window.desk.onOpen((p) => {
      if (p.job) location.hash = `#job/${p.job}`;
      else if (p.route) location.hash = `#${p.route}`;
    });
  }
  route();
  setInterval(refreshStatus, 5000);
})();
