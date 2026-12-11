// DeskAssistant 메인 창 · 공통 틀(상태·화면 이동·도우미). 화면은 screens/*.js, 시작은 boot.js
// 흐름: 앱 > 검열 > Qwen. 이 화면은 원문을 보여 주고, Qwen 에 나간 글(가명)은 따로 표시한다.
(function () {
  const { api, esc, icon, md, mdTs, ago, sec, markSpans, markReals, toast, copy, openPath, KIND, KIND_TITLE, DEGRADED, native } = window.Desk;
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  const S = {
    status: null, settings: null,
    draft: '', check: null, checking: false, sideTab: 'think', resultView: 'real',
    folder: null, list: null, sel: null, preview: null, filter: '', ask: null, asking: false, places: null, indexed: null,
    docs: null, doc: null, docView: 'real',
    holds: null, holdSel: null, holdChoice: null, holdRemember: true,
    share: null, mcp: null,
  };

  const SCREENS = {}; // 화면 파일(screens/*.js)이 채운다

  const NAV = [
    ['check', '초안 검사', 'shield-check'],
    ['files', '파일 관리자', 'folder-search'],
    ['docs', '문서함', 'file-text'],
    ['holds', '보류함', 'inbox'],
    ['share', 'AI 공유', 'share-2'],
    ['ring', '액션 링', 'circle-dot'],
    ['settings', '설정', 'sliders-horizontal'],
  ];

  /* ───────── 틀 ───────── */
  function route() {
    const h = (location.hash || '#check').slice(1);
    const [name, arg] = h.split('/');
    return { name: name || 'check', arg: arg ? decodeURIComponent(arg) : null };
  }

  function idxChip() {
    const ix = S.status?.index || {};
    const n = S.status?.counts?.latest ?? 0;
    let label;
    if (ix.backend === 'autorag' && !ix.refreshing) label = `AutoRAG 색인 최신 · 문서 ${n}개`;
    else if (ix.refreshing) label = `AutoRAG 색인 갱신 중 · 문서 ${n}개`;
    else label = `로컬 검색 · 문서 ${n}개`;
    return `<span class="chip lg" title="${esc(ix.message || '')}">${icon('search', 's14')}${esc(label)}</span>`;
  }

  function renderNav(cur) {
    const c = S.status?.counts || {};
    const holds = S.status?.holds || 0;
    const ring = S.settings?.ring || {};
    const keys = (ring.hotkey || 'Control+Alt+K').split('+').map((k) => `<kbd>${esc(k === 'Control' ? 'Ctrl' : k)}</kbd>`).join('');
    const protectedOn = S.status?.masking?.model ? '개인정보 보호 켜짐' : '개인정보 보호 켜짐 · 규칙';
    $('#nav').innerHTML = `
      <div class="brand">${icon('circle-dot', 's22')}DeskAssistant</div>
      ${NAV.map(([k, label, ic]) => `
        <a class="nav-link ${cur === k || (cur === 'doc' && k === 'docs') ? 'on' : ''}" href="#${k}" ${cur === k ? 'aria-current="page"' : ''}>
          ${icon(ic)}<span>${label}</span>
          ${k === 'files' ? '<span class="tag">AutoRAG</span>' : ''}
          ${k === 'holds' && holds ? `<span class="badge" style="margin-left:auto" aria-label="확인할 항목 ${holds}개">${holds}</span>` : ''}
        </a>`).join('')}
      <div class="nav-sep">폴더</div>
      <button class="nav-folder" data-go="docs/doc"><span>최신 문서</span><b>${c.latest ?? 0}</b></button>
      <button class="nav-folder" data-go="docs/history"><span>이력</span><b>${c.history ?? 0}</b></button>
      <button class="nav-folder" data-go="docs/chat"><span>AI 대화 기록</span><b>${c.chats ?? 0}</b></button>
      <button class="nav-folder" data-go="docs/rule"><span>한 줄 규칙</span><b>${c.rules ?? 0}</b></button>
      <div class="nav-foot">
        어디서든 글을 고르고
        <div class="keys">${keys}</div>
        <div class="on">${icon('shield-check', 's14')}${protectedOn}</div>
      </div>`;
    $$('#nav [data-go]').forEach((b) => b.addEventListener('click', () => { location.hash = b.dataset.go; }));
  }

  function head(title, sub, right = '') {
    return `<div class="page-head"><div class="grow"><h1>${esc(title)}</h1>${sub ? `<p>${esc(sub)}</p>` : ''}</div>${right}</div>`;
  }

  async function refreshStatus() {
    try { S.status = await api('/api/status'); } catch (_) { /* 서버 준비 중 */ }
  }

  // 화면을 빨리 옮기면 늦게 끝난 앞 화면이 새 화면을 덮을 수 있다. 몇 번째 그리기인지 세어 두고,
  // 앞 화면이 새 화면보다 늦게 끝났으면 지금 주소의 화면을 다시 그린다.
  let renderSeq = 0;
  let renderDone = 0;
  async function render() {
    const seq = ++renderSeq;
    const r = route();
    if (!S.settings) S.settings = await api('/api/settings').catch(() => ({}));
    await refreshStatus();
    renderNav(r.name);
    const main = $('#main');
    const fn = SCREENS[r.name] || SCREENS.check;
    try {
      await fn(main, r.arg);
    } catch (e) {
      main.innerHTML = `<div class="notice danger">${icon('circle-alert', 's16')}<span>화면을 그리지 못했어요: ${esc(e.message)}</span></div>`;
      console.error(e);
    }
    if (seq !== renderSeq) {
      if (renderDone === renderSeq) render();
      return;
    }
    renderDone = seq;
    main.focus({ preventScroll: true });
  }

  const clamp = (t, n = 220) => { t = String(t || ''); return t.length > n ? `${t.slice(0, n)}…` : t; };

  // 가린 쌍 중 검사한 글에 나온 것을 앞에, 근거 조각에서만 나온 것은 수로만
  function draftPairs(res, limit = 6) {
    const all = (res.sent_pairs || []).filter((p) => !p.hold);
    const mine = all.filter((p) => (res.draft || '').includes(p.real));
    return { mine: mine.slice(0, limit), others: all.length - mine.length };
  }

  function bindOpen(root) {
    $$('[data-open]', root).forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); openPath(b.dataset.open); }));
  }

  function bindDrop(el, onText) {
    if (!el) return;
    el.addEventListener('dragover', (e) => { e.preventDefault(); el.classList.add('drop-on'); });
    el.addEventListener('dragleave', () => el.classList.remove('drop-on'));
    el.addEventListener('drop', async (e) => {
      e.preventDefault();
      el.classList.remove('drop-on');
      const f = e.dataTransfer.files?.[0];
      if (!f) { const t = e.dataTransfer.getData('text'); if (t) onText(t); return; }
      const p = native?.pathForFile ? native.pathForFile(f) : null;
      if (p) {
        try { const r = await api('/api/extract', { path: p }); onText(r.text || ''); } catch (err) { toast(esc(err.message)); }
      } else {
        onText(await f.text());
      }
    });
  }

  window.App = { S, $, $$, SCREENS, route, idxChip, renderNav, head, refreshStatus, render, clamp, draftPairs, bindOpen, bindDrop };
})();
