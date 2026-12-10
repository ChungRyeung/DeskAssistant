// 메인 창. 화면마다 render 함수 하나. 주소 #check, #holds, #docs, #doc/<id>, #files, #share, #ring, #settings, #job/<id>
const S = {
  status: null,
  draft: '',
  result: null,
  job: null,
  running: false,
  progress: '',
  view: 'real', // real | masked (검사한 글·문서 보기에서 같은 전환을 쓴다)
  tab: 'steps',
  holdId: null,
  holdPick: null,
};
const $ = (sel, root = document) => root.querySelector(sel);
const view = () => $('#view');

/* ───────── 왼쪽 메뉴 ───────── */
const NAV = [
  ['check', 'shield', '초안 검사'],
  ['files', 'folderSearch', '파일 관리자', '<span class="chip">AutoRAG</span>'],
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
  $('#nav').innerHTML = `
    <div class="brand">${icon('ring', 'lg')}DeskAssistant</div>
    ${NAV.map(([id, ic, label, extra]) => `<a class="item-link ${active === id ? 'on' : ''}" href="#${id}">${icon(ic)}${label}${
      extra === 'holds' ? (st.holds ? `<span class="badge">${st.holds}</span>` : '') : (extra || '')}</a>`).join('')}
    ${active === 'ring'
      ? `<h5>이 화면</h5>${[['sec-layout', '배치'], ['sec-keys', '단축키'], ['sec-look', '보이는 방식'], ['sec-act', '동작']].map(([id, l]) => `<a class="folder" href="#ring" data-jump="${id}"><span>${l}</span></a>`).join('')}`
      : `<h5>폴더</h5>
    <a class="folder" href="#docs"><span>최신 문서</span><span>${c.latest ?? '–'}</span></a>
    <a class="folder" href="#docs"><span>이력</span><span>${c.history ?? '–'}</span></a>
    <a class="folder" href="#docs"><span>AI 대화 기록</span><span>${c.chats ?? '–'}</span></a>
    <a class="folder" href="#docs"><span>한 줄 규칙</span><span>${c.rules ?? '–'}</span></a>`}
    <div class="guard">
      <div class="sub">어디서든 글을 고르고</div>
      <div class="keys"><span class="kbd">Ctrl</span><span class="kbd">Alt</span><span class="kbd">K</span></div>
      ${m.connected === false
        ? `<div class="warn">${icon('alert', 'sm')}개인정보 보호 · 규칙만</div>`
        : `<div class="on">${icon('shield', 'sm')}개인정보 보호 켜짐</div>`}
    </div>`;
}

async function refreshStatus() {
  try {
    S.status = await api('/api/status');
  } catch (_) { /* 서버가 아직 준비 중 */ }
  renderNav();
  const pill = $('#indexPill');
  if (pill) pill.outerHTML = indexPill();
  // 검사 전 엔진 줄은 준비 상태를 따라간다 (AutoRAG 준비 중 → 문서 n개)
  const line = $('#engineLine');
  if (line && !S.running && !S.result) line.innerHTML = checkEngineLine();
}

function indexPill() {
  const ix = (S.status || {}).index || {};
  if (!S.status) return '<span id="indexPill"></span>';
  const docs = (S.status.counts || {}).latest ?? ix.doc_count ?? 0;
  if (ix.backend === 'autorag') {
    return `<span id="indexPill" class="pill" title="${esc(ix.message || '')}">${icon('search', 'sm')}AutoRAG 색인 ${ix.refreshing ? '갱신 중' : '최신'} · 문서 ${docs}개</span>`;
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
    </div>
    <div id="engineLine" style="margin-bottom:20px">${checkEngineLine()}</div>
    <div class="cols">
      <div class="stack" id="mainCol">${res ? resultMainHtml(res) : inputHtml()}</div>
      <aside class="card side" id="sideCol">${sideHtml(res)}</aside>
    </div>`;
  bindCheck();
  if (!res) { loadRecent(); previewMask(); }
}

// 초안 검사 위 엔진 줄: 검사 중이면 지금 도는 엔진, 결과가 있으면 한 일, 아니면 준비 상태
function checkEngineLine() {
  if (S.running) return engineLine(S.status, { live: S.live || { active: [], seen: [] } });
  if (S.result) return engineLine(S.status, { res: S.result });
  return engineLine(S.status);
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
    const stateChip = j.status === 'running' ? '<span class="chip">검사 중</span>' : j.status === 'error' ? '<span class="chip red">실패</span>' : chips;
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
  S.result = null;
  S.live = null;
  renderCheck();
  try {
    const model = (S.status?.model || {}).model;
    const out = await runCheck(draft, {
      origin: 'main',
      modelName: model,
      searchBackend: (S.status?.index || {}).backend,
      onProgress: (txt, job) => {
        if (job) S.live = liveStep(S.live, job);
        const line = $('#engineLine');
        if (line) line.innerHTML = checkEngineLine();
      },
    });
    S.running = false;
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
    let j = await api(`/api/jobs/${encodeURIComponent(id)}`);
    if (j.status === 'running') {
      S.draft = j.draft || '';
      S.running = true;
      renderCheck();
      S.live = null;
      const out = await waitForJob(j, {
        onProgress: (txt, job) => {
          if (job) S.live = liveStep(S.live, job);
          const line = $('#engineLine');
          if (line) line.innerHTML = checkEngineLine();
        },
      });
      S.running = false;
      S.result = out.result ? { ...out.result, _draft: j.draft } : null;
      j = out.job;
    } else if (j.result) {
      S.result = { ...j.result, _draft: j.draft || '' };
      S.draft = j.draft || '';
      api(`/api/jobs/${j.id}/seen`, {}).catch(() => {});
    } else {
      toast(j.error ? `이 검사는 실패했어요 · ${j.error}` : '결과가 없어요');
    }
    S.job = j;
  } catch (e) { S.running = false; toast(e.message); }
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

// 초안: 내 화면(실명) / AI가 본 글(가명)을 전환해 본다. 문장마다 판정 색 밑줄과 카드 번호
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

// 실명 / 가명 전환. 검사한 글과 문서 보기가 같은 모양을 쓴다
function viewToggle(realLabel, maskedLabel) {
  const m = S.view === 'masked';
  return `<div class="seg"><button data-view="real" class="${m ? '' : 'on'}">${realLabel}</button><button data-view="masked" class="${m ? 'on' : ''}">${maskedLabel}</button></div>`;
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
  const shown = S.view === 'masked'
    ? markText(masked, ranges, (seg) => decorateMasked(seg, tokens))
    : (real ? markText(real, realRanges, decoReal) : '<span class="muted">원래 글이 없어요</span>');
  return `
    <div class="card">
      <div class="card-head">
        <h3>검사한 글</h3>
        ${viewToggle('내 화면 (실명)', 'AI가 본 글 (가명)')}
      </div>
      <div class="draft-text pane">${shown}</div>
      ${pairsRow(res, { holdsLink: true })}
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
    <div class="tabpane">${tab === 'steps' ? stepsHtml(res) : evidenceHtml(res)}</div>`;
}

function stepRow({ title, note = '', time = '', body = '', state = 'ok', warn = false }) {
  const dotIcon = state === 'ok' ? icon('check') : state === 'idle' ? '' : icon('alert');
  return `<div class="step"><span class="dot ${state === 'ok' ? '' : state}">${dotIcon}</span>
    <h5 class="${warn ? 'warn' : ''}">${title}${note ? ` <small>${note}</small>` : ''}${time ? `<span class="t">${time}</span>` : ''}</h5>${body}</div>`;
}

// 사고과정: 단계 이름과 무엇을 하는지만. 횟수·시간은 아래 사실 한 줄에, 가명 짝은 '검사한 글' 아래에 있다
function stepsHtml(res) {
  const model = S.status?.model || {};
  const maskName = ENGINE_KO[(S.status?.masking || {}).engine] || '마스킹 모델';
  if (!res) {
    return [
      stepRow({ title: 'AutoRAG로 근거 찾기', state: 'idle', body: '<p>내 PC 문서 원문에서 문장마다 최신 기준을 찾아요</p>' }),
      stepRow({ title: '보내기 직전에 가리기', note: esc(maskName), state: 'idle', body: '<p>Qwen에 보낼 문장과 근거 조각의 개인정보를 가명으로 바꿔요</p>' }),
      stepRow({ title: '보내기 전 검사', state: 'idle', body: '<p>실명이 남아 있으면 보내지 않아요</p>' }),
      stepRow({ title: 'Qwen API로 판정', note: esc(model.model || '모델 미설정'), state: 'idle', body: '<p>가명 글만 받아 최신 기준과 대조해요</p>' }),
      stepRow({ title: '실명 되돌리기', state: 'idle', body: '<p>결과의 가명은 이 화면에서만 실명으로 바꿔요</p>' }),
    ].join('');
  }
  const f = callFacts(res);
  const mask = stepOf(res, 'mask') || {};
  const retr = stepOf(res, 'retrieve') || {};
  const judge = stepOf(res, 'judge') || {};
  const fin = stepOf(res, 'final') || {};
  const blocked = res.status === 'BLOCKED';
  const kinds = {};
  maskPairs(res).filter((p) => !p.hold).forEach((p) => { const k = PII[p.kind] || p.kind; kinds[k] = (kinds[k] || 0) + 1; });
  const kindTxt = Object.entries(kinds).map(([k, n]) => `${k} ${n}`).join(' · ');
  const engineWarn = mask.engine_id === 'rules' || mask.warning;

  let html = '';
  if (!blocked || retr.backend) {
    const localOnly = f.local && !f.autorag;
    html += stepRow({
      title: localOnly ? '로컬 검색으로 근거 찾기' : 'AutoRAG로 근거 찾기', state: 'ok',
      body: `<p>${localOnly ? '내 PC 로컬 검색' : 'AutoRAG Agent 키워드+의미 검색'} · 내 PC 원문</p>`,
    });
  }
  html += stepRow({
    title: '보내기 직전에 가리기', note: esc(ENGINE_KO[mask.engine_id] || mask.engine || ''), state: engineWarn ? 'warn' : 'ok', warn: engineWarn,
    body: `<p>${kindTxt ? `${esc(kindTxt)}${f.chunkMasked ? ` · 근거 조각 ${f.chunkMasked}` : ''}을 가명으로` : '가릴 개인정보 없음'}${f.holds ? ` · 확인 필요 ${f.holds}건은 보류로 가림` : ''}</p>
      ${engineWarn && mask.warning ? `<p class="small warn-text">${esc(mask.warning)}</p>` : ''}`,
  });
  const safeOk = !blocked && fin.ok !== false && !f.unverified;
  html += stepRow({
    title: '보내기 전 검사', state: safeOk ? 'ok' : 'bad',
    body: blocked ? `<p>개인정보가 남아 밖으로 보내지 않았어요. ${esc(res.block_reason || '')}</p>`
      : f.unverified ? `<p class="bad-text">검사 기록 없이 나간 요청 ${f.unverified}건</p>`
      : (f.blocked ? `<p class="small warn-text">막은 요청 ${f.blocked}건</p>` : ''),
  });
  html += stepRow({
    title: 'Qwen API로 판정', state: f.calls ? 'ok' : (judge.error ? 'bad' : 'warn'),
    // 판정 실패 사유(시간 초과 등)는 해당 카드에 이미 적혀 있어 여기서 되풀이하지 않는다
    body: `<p>${f.calls ? '인용 문장은 원문과 대조해 확인' : blocked ? '보내지 않음' : f.model ? '근거가 없어 보내지 않음' : '판정 모델 미연결 · 찾은 근거만 표시'}</p>`,
  });
  if (!blocked) html += stepRow({ title: '실명 되돌리기', note: '이 화면에서만' });
  return html;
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
        <span class="chip ${m.connected === false ? 'amber' : ''}">${esc(ENGINE_KO[m.engine] || m.label || '마스킹 모델')} 사용 중</span></div>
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
  view().innerHTML = `<div class="page-head"><div><h1>문서함</h1><p>내 PC에서 검색할 문서를 관리해요.</p></div>
    <div class="row">${indexPill()}${window.desk ? '<button class="btn" id="importDoc">문서 추가</button>' : ''}</div></div>
    <div class="card" id="docList"><div class="empty">불러오는 중…</div></div>`;
  const list = $('#docList');
  let docs = [];
  try { docs = await api('/api/docs'); } catch (e) { list.textContent = e.message; return; }
  if (!list.isConnected) return;
  list.innerHTML = docs.length ? docs.map((d) => `<a class="doc-row" href="#doc/${encodeURIComponent(d.doc_id)}">
        <div><div class="t">${esc(d.title)}</div>
          <div class="small sub">${DOC_KIND[d.kind] || esc(d.kind)} · ${esc(d.version ? 'v' + d.version : '')} ${shortDate(d.date)}${d.original_name ? ' · ' + esc(d.original_name) : ''}${d.history ? ` · 이전 판 ${d.history}개` : ''}${d.changes ? ` · 바뀐 곳 ${d.changes}` : ''}</div></div>
        <span class="small sub">${d.masked ? `${icon('lock', 'sm')} 개인정보 ${d.masked}건` : ''}</span></a>`).join('')
      : `<div class="empty">${window.desk ? '문서를 여기에 끌어다 놓거나 문서 추가를 눌러 주세요.' : '데이터 폴더의 inbox에 문서를 넣거나 설정에서 예시 자료를 추가해 주세요.'}</div>`;
  if (!window.desk) return;
  const picker = $('#importDoc');
  async function importDocs(paths) {
    if (!paths.length || picker.disabled) return;
    picker.disabled = true;
    picker.textContent = '추가 중…';
    try {
      const results = await api('/api/ingest', { paths });
      const added = results.filter((r) => r.status === 'ok').length;
      const duplicates = results.filter((r) => r.status === 'duplicate').length;
      const skipped = results.filter((r) => r.message).map((r) => `${r.file} · ${r.message}`);
      const detail = [`문서 ${added}개 추가`, duplicates ? `중복 ${duplicates}개` : '', ...skipped];
      toast(detail.filter(Boolean).join(' / '));
      await refreshStatus();
      if (list.isConnected) await renderDocs();
    } catch (e) { toast(e.message); }
    finally { picker.disabled = false; picker.textContent = '문서 추가'; }
  }
  picker.addEventListener('click', async () => {
    const file = await window.desk.pickFile();
    if (file) await importDocs([file]);
  });
  list.addEventListener('dragover', (e) => e.preventDefault());
  list.addEventListener('drop', (e) => {
    e.preventDefault();
    importDocs(Array.from(e.dataTransfer.files, (f) => window.desk.pathForFile(f)).filter(Boolean));
  });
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
    <div class="card" style="margin-bottom:16px">${docBodyHtml(d)}</div>
    <div class="card"><div class="card-head"><h3>바뀐 내용 (무엇이·언제·왜)</h3><span class="small sub">${hist.length}곳</span></div>
      ${hist.length ? `<table class="tbl"><tr><th>이전</th><th>지금</th><th>언제</th><th>왜</th></tr>
        ${hist.map((h) => `<tr><td><s class="muted">${esc(h.previous_rule || '—')}</s></td><td><b>${esc(h.new_rule || '(삭제)')}</b></td>
          <td>${shortDate(h.effective_date)}<div class="small muted">${esc(h.previous_version || '')} → ${esc(h.current_version || '')}</div></td><td>${esc(h.reason || '')}</td></tr>`).join('')}</table>`
        : '<div class="empty">이전 판이 없어요</div>'}
    </div>`;
  bindResultActions(view());
  bindDocToggle(d);
}

// 문서 본문: 원문(AutoRAG가 읽는 것)과 가명(Qwen에 근거로 나갈 때)이 다르면 '검사한 글'과 같은 전환으로
function docBodyHtml(d) {
  const real = d.body_real || d.body || '';
  const differs = d.body && d.body_real && d.body !== d.body_real;
  if (!differs) return `<div class="doc-body pane">${esc(real)}</div>`;
  const masked = decorateMasked(d.body, [...new Set((d.body.match(/[가-힣A-Za-z]+_[A-Z0-9]+/g) || []))]);
  return `<div class="card-head"><h3>본문</h3>${viewToggle('내 PC 원문', 'Qwen에 나갈 때 (가명)')}</div>
    <div class="doc-body pane">${S.view === 'masked' ? masked : esc(real)}</div>`;
}

function bindDocToggle(d) {
  document.querySelectorAll('.seg [data-view]').forEach((b) => b.addEventListener('click', () => {
    S.view = b.dataset.view;
    const box = b.closest('.card');
    box.innerHTML = docBodyHtml(d);
    bindDocToggle(d);
  }));
}

/* ───────── 파일 관리자: AutoRAG로 묻기 ───────── */
function renderFiles() {
  view().innerHTML = `
    <div class="page-head"><div><h1>파일 관리자</h1><p>내 문서에 물어보면 AutoRAG가 내 PC에서 찾고, 질문과 찾은 조각을 가린 뒤 Qwen이 답해요</p></div>${indexPill()}</div>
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
          <div class="small sub" style="margin-bottom:6px">${icon('lock', 'sm')} 가명 처리한 질문</div>
          <div style="margin-bottom:14px">${decorateMasked(r.masked_question || q, (r.spans || []).map((s) => s.token))}</div>
          <b>답</b>
          <p style="margin:6px 0 0">${r.answer ? esc(r.answer) : (r.model_ready ? '근거에서 답을 찾지 못했어요. 지어내지 않았어요.' : '판정 모델이 연결되지 않아 찾은 문서만 보여 드려요.')}</p>
        </div>
        <div class="card"><div class="card-head"><h3>${r.backend === 'autorag' ? 'AutoRAG' : '로컬 검색'} 결과</h3><span class="small sub">${(r.sources || []).length}개</span></div>
          ${(r.sources || []).map((s) => `<div class="doc-row"><div><div class="t">[${s.n}] ${esc(s.title)} ${(r.cited || []).includes(s.n) ? '<span class="chip">답에 인용</span>' : ''}</div>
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
    const sumOk = s.check?.ok === true && typeof s.text === 'string';
    $('#sumCard').innerHTML = `<div class="card-head"><h3>웹 AI용 가명 요약</h3>${fact('lock', sumOk ? '보내기 전 검사 통과' : '검사에 걸림', sumOk ? '' : 'bad')}</div>
      <div class="card-pad"><div class="small sub" style="margin-bottom:8px">최신 기준 ${s.items}개 · ${s.chars}자</div>
      <div class="doc-body" style="max-height:420px">${decorateMasked(s.text || '', [...new Set(((s.text || '').match(/[가-힣A-Za-z]+_[A-Z0-9]+/g) || []))])}</div>
      <button class="btn primary" id="copySum" style="margin-top:12px" ${sumOk ? '' : 'disabled'}>${icon('copy', 'sm')}가명 요약 복사</button></div>`;
    $('#copySum').addEventListener('click', async () => { if (window.desk) await window.desk.copy(s.text); else await navigator.clipboard.writeText(s.text); toast('가명 요약을 복사했어요'); });
  } catch (e) { $('#sumCard').innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  try {
    const m = await api('/api/share/mcp');
    $('#mcpCard').innerHTML = `<div class="card-head"><h3>Claude Code · Cursor 연결 (MCP)</h3><span class="chip">${esc(m.engine || '')}</span></div>
      <div class="card-pad"><div class="small sub">열어 주는 폴더 · 문서 ${m.doc_count}개</div><div class="mono small" style="margin:4px 0 12px">${esc(m.folder || '')}</div>
      <div class="small sub">열어 주지 않는 것</div><div class="row wrap" style="margin:6px 0 12px">${(m.blocked || []).map((b) => `<span class="chip">${esc(b)}</span>`).join('')}</div>
      ${m.claude_code ? `<div class="small sub">Claude Code</div><pre class="code">${esc(m.claude_code)}</pre>` : ''}
      <div class="small sub">설정 JSON (${esc(m.cursor_path || '')})</div><pre class="code">${esc(m.json || '')}</pre></div>`;
  } catch (e) { $('#mcpCard').innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
}

/* ───────── 액션 링 설정 (배치 · 단축키 · 보이는 방식 · 동작) ─────────
   바꾸면 바로 저장한다. 링은 다음에 열 때 이 설정을 따른다 */
const RS = { sel: 7, q: '', cfg: null, failed: [] };
const HOTKEYS = [
  ['hotkey', '액션 링 열기'],
  ['hotkey_check', '선택한 글 바로 충돌 검사'],
  ['hotkey_ask', '파일 관리자에 묻기'],
  ['hotkey_dashboard', '대시보드 열기'],
];
const RING_DEFAULTS = {
  bubbles: RING_DEFAULT, bubble_names: [], bubble_icons: [],
  hotkey: 'Control+Alt+K', hotkey_check: 'Control+Alt+J', hotkey_ask: 'Control+Alt+Space', hotkey_dashboard: '',
  size: '보통', position: 'cursor', labels: 'hover', dim: 40,
  number_keys: true, close_on_blur: true, show_pii_count: true, result_near_cursor: true,
};

async function renderRingSettings() {
  let ring = {};
  try { ring = (await api('/api/settings')).ring || {}; } catch (e) { toast(e.message); }
  RS.cfg = { ...RING_DEFAULTS, ...ring };
  drawRingSettings();
}

async function saveRing(patch, { shortcuts = false } = {}) {
  Object.assign(RS.cfg, patch);
  drawRingSettings();
  try {
    await api('/api/settings', { ring: patch });
    if (shortcuts && window.desk) { RS.failed = (await window.desk.reloadShortcuts()) || []; drawRingSettings(); }
  } catch (e) { toast(e.message); }
}

function keysHtml(acc) {
  if (!acc) return '<span class="small sub">지정 안 함</span>';
  return acc.replace('Control', 'Ctrl').split('+').map((k) => `<span class="kbd">${esc(k)}</span>`).join('<span class="plus">+</span>');
}

function drawRingSettings() {
  const r = RS.cfg;
  const list = ringSlots(r);
  const sel = RS.sel;
  const cur = list[sel];
  const used = new Set(list.map((s) => s.fn).filter(Boolean));
  const holds = (S.status || {}).holds || 0;
  const ang = (i) => -Math.PI / 2 + (i * Math.PI) / 4;
  const preview = `<div class="rp-ring">${list.map((s, i) => `<button class="rp-b ${i === sel ? 'on' : ''} ${s.fn ? '' : 'empty'}" data-sel="${i}" title="${esc(s.label)}"
      style="left:${150 + Math.cos(ang(i)) * 112}px;top:${150 + Math.sin(ang(i)) * 112}px">${icon(s.icon)}${s.fn === 'hold' && holds ? `<span class="badge">${holds}</span>` : ''}</button>`).join('')}
    <div class="rp-hub"><span>${icon('ring', 'sm')}Esc</span></div><span class="rp-gear">${icon('sliders', 'sm')}</span></div>`;
  const rows = list.map((s, i) => `<button class="rs-row ${i === sel ? 'on' : ''}" data-sel="${i}"><span class="kbd-n">${i + 1}</span><b>${esc(s.label)}</b><small>${RING_POS[i]}</small></button>`).join('')
    + '<div class="rs-row fixed"><span class="kbd-n">0</span><b>액션 링 설정</b><small>모서리 · 고정</small></div>'
    + '<div class="rs-row fixed"><span class="kbd-n">Esc</span><b>닫기</b><small>가운데 · 고정</small></div>';
  const iconOpts = [...new Set([RING_FUNCS[cur.fn]?.icon || 'plus', 'file', 'shield', 'star'])];
  const groups = {};
  Object.entries(RING_FUNCS).forEach(([id, f]) => { if (!RS.q || f.label.includes(RS.q)) (groups[f.group] = groups[f.group] || []).push([id, f]); });
  const seg = (key, opts) => `<div class="seg" data-seg="${key}">${opts.map(([v, l]) => `<button data-v="${v}" class="${String(r[key]) === v ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  const check = (key, label) => `<label class="rs-check"><span>${label}</span><input type="checkbox" data-chk="${key}" ${r[key] !== false ? 'checked' : ''}></label>`;
  view().innerHTML = `
    <div class="page-head"><div><h1>액션 링 설정</h1><p>자주 쓰는 기능을 커서 둘레에 놓아요. 버블을 고른 뒤 오른쪽 목록에서 기능을 누르거나 끌어다 놓으면 바로 바뀌고, 언제든 기본값으로 되돌릴 수 있어요</p></div>
      <div class="row"><button class="btn primary" id="tryRing">링 띄워 보기</button><button class="btn" id="resetRing">기본값으로 되돌리기</button></div></div>
    <div class="rs-grid">
      <div class="stack">
        <section class="card card-pad" id="sec-layout">
          <div class="rs-head"><h3>배치 · 모든 앱</h3><small>버블 8개 + 닫기 + 설정</small></div>
          <div class="rs-layout">
            <div class="rp">${preview}<div class="rp-hint">버블을 고르고 오른쪽 기능을 누르거나, 끌어다 놓으세요</div></div>
            <div class="rs-rows">${rows}</div>
          </div>
          <div class="rs-sel">
            <div class="rs-head"><b>선택한 버블 · ${RING_POS[sel]}</b><span class="kbd">${sel + 1}</span></div>
            <div class="rs-two">
              <label class="field"><span>버블 이름</span><input class="input" id="bName" value="${esc(cur.fn ? cur.label : '')}" ${cur.fn ? '' : 'disabled'}></label>
              <label class="field"><span>실행할 기능</span><select class="input" id="bFn"><option value="">비어 있음</option>${Object.entries(RING_FUNCS).map(([id, f]) => `<option value="${id}" ${id === cur.fn ? 'selected' : ''}>${f.label}</option>`).join('')}</select></label>
            </div>
            <div class="row"><span class="small sub">아이콘</span>${iconOpts.map((ic) => `<button class="rs-ic ${ic === cur.icon ? 'on' : ''}" data-ic="${ic}" ${cur.fn ? '' : 'disabled'}>${icon(ic)}</button>`).join('')}
              <span class="grow"></span><button class="btn" id="bClear" ${cur.fn ? '' : 'disabled'}>비우기</button></div>
          </div>
        </section>
        <section class="card card-pad" id="sec-keys">
          <div class="rs-head"><h3>단축키</h3><small>Ctrl · Alt · Shift 중 하나 이상 + 다른 키 하나</small></div>
          ${HOTKEYS.map(([k, label], i) => {
            const bad = r[k] && RS.failed.includes(r[k]);
            return `<div class="rs-key ${i === 0 ? 'main' : ''} ${bad ? 'bad' : ''}"><div class="row"><b class="grow">${label}</b><span class="keys" id="hk-${k}">${keysHtml(r[k])}</span><button class="btn" data-hk="${k}">${r[k] ? '바꾸기' : '지정하기'}</button></div>
              ${bad ? '<div class="small">다른 프로그램이 이 단축키를 쓰고 있어 등록하지 못했어요. 다른 조합으로 바꿔 주세요</div>' : ''}</div>`;
          }).join('')}
          <div class="rs-note">마우스 버튼으로 열고 싶다면: 마우스 설정 앱에서 원하는 버튼에 ‘키 입력 Ctrl + Alt + K’를 지정하세요</div>
        </section>
      </div>
      <div class="stack">
        <section class="card card-pad" id="sec-funcs">
          <div class="rs-head"><h3>기능 목록</h3><small>누르면 고른 버블에 넣기 · 끌어 놓기도 돼요</small></div>
          <input class="input" id="fnQ" placeholder="기능 찾기" value="${esc(RS.q)}">
          ${Object.entries(groups).map(([g, fs]) => `<div class="rs-group">${esc(g)}</div><div class="rs-fns">${fs.map(([id, f]) => `<button class="rs-fn ${used.has(id) ? 'used' : ''}" data-fn="${id}" draggable="true">${icon(used.has(id) ? 'check' : f.icon, 'sm')}${f.label}</button>`).join('')}</div>`).join('') || '<div class="empty">맞는 기능이 없어요</div>'}
        </section>
        <section class="card card-pad" id="sec-look">
          <div class="rs-head"><h3>보이는 방식</h3></div>
          <div class="rs-opt"><span>크기</span>${seg('size', [['작게', '작게'], ['보통', '보통'], ['크게', '크게']])}</div>
          <div class="rs-opt"><span>나타나는 곳</span>${seg('position', [['cursor', '커서 위치'], ['center', '화면 가운데']])}</div>
          <div class="rs-opt"><span>버블 이름</span>${seg('labels', [['hover', '올렸을 때'], ['always', '항상']])}</div>
          <div class="rs-opt"><span>배경 진하기</span><input type="range" min="0" max="100" step="5" id="dim" value="${Number.isFinite(+r.dim) ? +r.dim : 40}"></div>
        </section>
        <section class="card card-pad" id="sec-act">
          <div class="rs-head"><h3>동작</h3></div>
          ${check('number_keys', '숫자 키 1~8로 바로 실행 · 0은 설정')}
          ${check('close_on_blur', '바깥을 누르면 닫기')}
          ${check('show_pii_count', '보내기 전에 가릴 개인정보 건수 보여주기')}
          ${check('result_near_cursor', '실행 뒤 결과 카드를 커서 옆에 띄우기')}
        </section>
      </div>
    </div>`;
  bindRingSettings();
}

function bindRingSettings() {
  const r = RS.cfg;
  const fns = () => [...(Array.isArray(r.bubbles) && r.bubbles.length === 8 ? r.bubbles : RING_DEFAULT)];
  const arr = (k) => { const a = [...(r[k] || [])]; while (a.length < 8) a.push(''); return a; };
  // 칸에 기능을 넣으면 그 칸의 이름·아이콘은 기능 기본값으로 돌린다
  const put = (i, fn) => {
    const b = fns(); b[i] = fn;
    const n = arr('bubble_names'); n[i] = '';
    const ic = arr('bubble_icons'); ic[i] = '';
    saveRing({ bubbles: b, bubble_names: n, bubble_icons: ic });
  };
  document.querySelectorAll('[data-sel]').forEach((b) => {
    b.addEventListener('click', () => { RS.sel = +b.dataset.sel; drawRingSettings(); });
    b.addEventListener('dragover', (e) => e.preventDefault());
    b.addEventListener('drop', (e) => {
      e.preventDefault();
      const fn = e.dataTransfer.getData('text/plain');
      if (RING_FUNCS[fn]) { RS.sel = +b.dataset.sel; put(RS.sel, fn); }
    });
  });
  document.querySelectorAll('[data-fn]').forEach((b) => {
    b.addEventListener('click', () => put(RS.sel, b.dataset.fn));
    b.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/plain', b.dataset.fn));
  });
  $('#bFn').addEventListener('change', (e) => put(RS.sel, e.target.value));
  $('#bName').addEventListener('change', (e) => {
    const n = arr('bubble_names');
    const v = e.target.value.trim();
    n[RS.sel] = v === RING_FUNCS[fns()[RS.sel]]?.label ? '' : v;
    saveRing({ bubble_names: n });
  });
  document.querySelectorAll('[data-ic]').forEach((b) => b.addEventListener('click', () => {
    const ic = arr('bubble_icons');
    ic[RS.sel] = b.dataset.ic === RING_FUNCS[fns()[RS.sel]]?.icon ? '' : b.dataset.ic;
    saveRing({ bubble_icons: ic });
  }));
  $('#bClear').addEventListener('click', () => put(RS.sel, ''));
  $('#fnQ').addEventListener('input', (e) => {
    RS.q = e.target.value.trim();
    drawRingSettings();
    const q = $('#fnQ');
    q.focus();
    q.setSelectionRange(q.value.length, q.value.length);
  });
  document.querySelectorAll('[data-seg]').forEach((g) => g.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => saveRing({ [g.dataset.seg]: b.dataset.v }))));
  $('#dim').addEventListener('change', (e) => saveRing({ dim: +e.target.value }));
  document.querySelectorAll('[data-chk]').forEach((c) => c.addEventListener('change', () => saveRing({ [c.dataset.chk]: c.checked })));
  document.querySelectorAll('[data-hk]').forEach((b) => b.addEventListener('click', () => captureHotkey(b.dataset.hk)));
  $('#tryRing').addEventListener('click', () => (window.desk ? window.desk.showRing() : toast('앱에서만 띄울 수 있어요')));
  $('#resetRing').addEventListener('click', () => { RS.sel = 7; saveRing({ ...RING_DEFAULTS }, { shortcuts: true }); toast('기본값으로 되돌렸어요'); });
}

// 바꾸기: 다음에 누른 조합을 단축키로 저장한다
function captureHotkey(key) {
  const box = $(`#hk-${key}`);
  box.innerHTML = '<span class="small" style="color:var(--blue)">새 단축키를 누르세요 · Esc 취소</span>';
  const done = () => window.removeEventListener('keydown', onKey, true);
  function onKey(e) {
    e.preventDefault();
    if (e.key === 'Escape') { done(); drawRingSettings(); return; }
    if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return;
    const mods = [e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift'].filter(Boolean);
    if (!mods.length) { box.innerHTML = '<span class="small warn-text">Ctrl · Alt · Shift 중 하나 이상과 함께 눌러 주세요</span>'; return; }
    const k = e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toUpperCase() : e.key;
    done();
    saveRing({ [key]: [...mods, k].join('+') }, { shortcuts: true });
  }
  window.addEventListener('keydown', onKey, true);
}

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
        <div class="row small sub" style="margin-bottom:14px">상태 <span class="chip ${st.model?.ready ? '' : 'amber'}">${st.model?.ready ? '연결 준비됨' : '키 또는 주소 없음'}</span> 응답 형식 ${esc(st.model?.mode || s.qwen_response_mode || '')}</div>
        <button class="btn primary" id="saveModel">저장</button>
      </div>
      <div class="stack">
        <div class="card card-pad">
          <h3 style="margin-top:0">마스킹</h3>
          <div class="row" style="margin-bottom:10px"><span class="chip ${m.connected === false ? 'amber' : ''}">${icon('shield', 'sm')}${esc(ENGINE_KO[m.engine] || m.label || '확인 중')}</span>
            ${m.error ? `<span class="small" style="color:var(--amber)">${esc(m.error)}</span>` : ''}</div>
          <label class="field"><span>마스킹 모델 폴더</span><input class="input mono" id="maskPath" value="${esc(s.mask_model_path || '')}" placeholder="비워 두면 기본 mask_model 사용"></label>
          <button class="btn" id="saveMask">저장</button>
        </div>
        <div class="card card-pad">
          <h3 style="margin-top:0">검색</h3>
          <div class="row" style="margin-bottom:10px">${indexPill()}</div>
          <p class="small sub" style="margin-top:0">${esc(st.index?.message || '')}</p>
          <label class="field"><span>검색 방식</span><select class="input" id="backend">
            <option value="auto" ${s.retrieval_backend === 'local' ? '' : 'selected'}>자동 (AutoRAG 우선)</option>
            <option value="local" ${s.retrieval_backend === 'local' ? 'selected' : ''}>로컬만</option></select></label>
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
  // 왼쪽 메뉴 '이 화면' 항목: 해당 칸으로 스크롤
  $('#nav').addEventListener('click', (e) => {
    const j = e.target.closest('[data-jump]');
    if (!j) return;
    e.preventDefault();
    document.getElementById(j.dataset.jump)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  if (window.desk) {
    window.desk.onOpen((p) => {
      if (p.job) location.hash = `#job/${p.job}`;
      else if (p.route) location.hash = `#${p.route}`;
    });
  }
  route();
  setInterval(refreshStatus, 5000);
})();
