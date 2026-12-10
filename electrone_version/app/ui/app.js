// DeskAssistant 메인 창 · Figma [v5] Screens 기준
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

  let SCREENS_check; let SCREENS_files; let SCREENS_docs; let SCREENS_doc; let SCREENS_holds; let SCREENS_share; let SCREENS_ring; let SCREENS_settings;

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

  async function render() {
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
    main.focus({ preventScroll: true });
  }

  const clamp = (t, n = 220) => { t = String(t || ''); return t.length > n ? `${t.slice(0, n)}…` : t; };

  // 가린 쌍 중 검사한 글에 나온 것을 앞에, 근거 조각에서만 나온 것은 수로만
  function draftPairs(res, limit = 6) {
    const all = (res.sent_pairs || []).filter((p) => !p.hold);
    const mine = all.filter((p) => (res.draft || '').includes(p.real));
    return { mine: mine.slice(0, limit), others: all.length - mine.length };
  }

  /* ───────── 초안 검사 ───────── */
  const STEP_DEF = [
    ['retrieve', 'AutoRAG로 근거 찾기', '', '내 PC 문서 원문에서 문장마다 최신 기준을 찾아요', 'local'],
    ['mask', '보내기 직전에 가리기', '마스킹 모델', 'Qwen에 보낼 문장과 근거 조각의 개인정보를 가명으로 바꿔요', 'local'],
    ['final', '보내기 전 검사', '', '실명이 남아 있으면 보내지 않아요', 'local'],
    ['judge', 'Qwen API로 판정', '', '가명 글만 받아 최신 기준과 대조해요', 'remote'],
    ['restore', '실명 되돌리기', '', '결과의 가명은 이 화면에서만 실명으로 바꿔요', 'local'],
  ];

  function stepsHtml(res, running) {
    const model = S.status?.model?.model || 'qwen';
    const maskEng = S.status?.masking?.engine || '마스킹 모델';
    const by = {};
    (res?.steps || []).forEach((s) => { by[s.key] = s; });
    return STEP_DEF.map(([key, title, sub, desc, where], i) => {
      const s = by[key];
      let cls = '';
      let meta = '';
      let small = key === 'judge' ? model : key === 'mask' ? maskEng : sub;
      let ttl = key === 'retrieve' && res?.backend && res.backend !== 'autorag' ? (res.backend === 'local' ? '로컬 검색으로 근거 찾기' : 'AutoRAG+로컬 검색으로 근거 찾기') : title;
      if (running) cls = i === 0 ? 'run' : '';
      if (s) {
        cls = 'done';
        if (key === 'retrieve') meta = `문장 ${s.claims}개 · 검색 ${s.searches}회 · ${sec(s.ms)}${s.found?.length ? ` · 후보 ${s.found.length}개` : ''}`;
        if (key === 'mask') meta = s.count ? `가명 ${s.count}건${s.holds ? ` · 보류 ${s.holds}건` : ''} · ${sec(s.ms)}` : '보낸 글에 가릴 정보 없음';
        if (key === 'final') { meta = `${s.verdict}${s.problems?.length ? ` · ${s.problems.join(', ')}` : ''}`; if (s.blocked) cls = 'bad'; }
        if (key === 'judge') {
          meta = s.attempts ? `${s.attempts}회 · ${sec(s.http_ms || s.ms)}` : (s.error || (res?.model_ready ? '부를 필요 없음 (후보 없음)' : 'Qwen 미연결 · 검색 근거만'));
          if (s.error) cls = 'bad';
        }
        if (key === 'restore') meta = s.pairs?.length ? s.pairs.slice(0, 3).map((p) => `${esc(p.token)} → ${esc(p.real)}`).join(' · ') : '바꿀 가명 없음';
      }
      return `<div class="step ${cls}">
        <span class="dot">${cls === 'done' ? icon('check') : ''}</span>
        <div class="grow"><h4>${esc(ttl)}${small ? ` <small>${esc(small)}</small>` : ''}</h4><p>${esc(desc)}</p>${meta ? `<div class="meta">${meta}</div>` : ''}</div>
        <span class="where ${where}">${where === 'local' ? '내 PC' : '밖'}</span>
      </div>`;
    }).join('');
  }

  function evidenceTab(res) {
    const evs = [];
    (res?.items || []).forEach((it, i) => (it.evidence || []).forEach((e) => evs.push({ ...e, n: i + 1 })));
    if (!evs.length) return '<div class="empty">아직 근거 원문이 없어요</div>';
    return `<div class="steps">${evs.map((e) => `
      <div class="step"><div class="grow">
        <h4>[${e.n}] ${esc(e.title)} <small>${esc(e.version || '')} · ${md(e.date)}</small></h4>
        <p>${esc(e.quoted_span)}</p>
        <div class="meta"><button class="link-btn" data-open="${esc(e.original || e.file || '')}">원본 열기 ${icon('external-link', 's14')}</button></div>
      </div></div>`).join('')}</div>`;
  }

  function sideCard(res, running) {
    const foot = res ? (() => {
      const st = Object.fromEntries((res.steps || []).map((s) => [s.key, s]));
      const r = st.retrieve || {};
      const m = st.mask || {};
      const f = st.final || {};
      const j = st.judge || {};
      return `<div class="side-foot">
        <span>${icon('search', 's14')} ${esc((r.engine || 'AutoRAG').replace(/ 검색$/, ''))} 검색 ${r.searches || 0}회 · ${sec(r.ms)}</span>
        <span>${icon('lock', 's14')} 가명 ${m.count || 0}건 · 보내기 전 검사 ${esc(f.verdict || '-')}</span>
        <span>${icon('cloud', 's14')} ${esc(res.model || 'qwen')} ${j.attempts || 0}회 · ${sec(j.http_ms || 0)}</span>
      </div>`;
    })() : '';
    return `<aside class="card" aria-label="사고과정">
      <div class="tabs" role="tablist">
        <button class="tab ${S.sideTab === 'think' ? 'on' : ''}" data-tab="think" role="tab" aria-selected="${S.sideTab === 'think'}">사고과정</button>
        <button class="tab ${S.sideTab === 'evidence' ? 'on' : ''}" data-tab="evidence" role="tab" aria-selected="${S.sideTab === 'evidence'}">근거 원문</button>
      </div>
      <div class="steps">${S.sideTab === 'think' ? stepsHtml(res, running) : evidenceTab(res)}</div>
      ${foot}
    </aside>`;
  }

  function groupLine(groups) {
    const order = ['이름', '연락처', '계좌번호', '주민번호', 'API 키', '경로', '번호', '보류', '기타'];
    return Object.entries(groups || {}).sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0])).map(([g, n]) => `${esc(g)} ${n}`).join(' · ');
  }

  let previewTimer = null;
  async function updateMaskLine() {
    const el = $('#maskline');
    if (!el) return;
    const t = S.draft.trim();
    if (!t) { el.innerHTML = `${icon('lock', 's14')}<span>밖으로 보내기 전에 내 PC에서 가릴 정보를 여기에 보여 줘요</span>`; return; }
    try {
      const r = await api('/api/mask', { text: t, preview: true });
      el.innerHTML = `${icon('lock', 's14')}<span>밖으로 보내기 전에 내 PC에서 가릴 정보</span> <b>${r.count}건</b>${r.count ? `<span class="muted">· ${groupLine(r.groups)}</span>` : ''}`;
    } catch (_) { /* 무시 */ }
  }

  async function runCheck(text) {
    S.draft = (text ?? S.draft).trim();
    if (!S.draft) return toast('검사할 글을 넣어 주세요');
    S.checking = true;
    S.check = null;
    await SCREENS.check($('#main'));
    try {
      S.check = await api('/api/check', { draft: S.draft, mode: 'claims' });
    } catch (e) {
      toast(`검사하지 못했어요: ${esc(e.message)}`);
    }
    S.checking = false;
    S.sideTab = 'think';
    await refreshStatus();
    renderNav('check');
    await SCREENS.check($('#main'));
  }

  function resultCard(it, n) {
    const kind = it.kind;
    const ev = (it.evidence || [])[0];
    const h = (it.history || [])[0] || it.change_context;
    let body = '';
    if (kind === 'NO_EVIDENCE' || (!ev && kind !== 'BLOCKED')) {
      body = `<div class="quote-box">기록에 없는 내용이라 판정하지 않았어요. 지어내지 않고 근거 없음으로 둬요.</div>`;
    } else if (kind === 'BLOCKED') {
      body = `<div class="notice danger">${icon('lock', 's16')}<span>${esc(DEGRADED[it.degraded_reason] || '보내기 전 검사에 걸려 보내지 않았어요')}</span></div>`;
    } else {
      if (h && (h.previous_rule || h.new_rule) && kind !== 'NORMAL') {
        body += `<div class="res-old">${h.previous_rule ? `<span class="strike">${esc(h.previous_rule)}</span> ${icon('arrow-right', 's14')}` : '<span class="chip">새로 생긴 기준</span>'}</div>`;
        body += `<div class="res-new">${esc(clamp(ev?.quoted_span || h.new_rule))}</div>`;
      } else if (kind === 'CONFLICT') {
        body += `<div class="res-new"><span class="chip">새로 생긴 기준</span>${esc(clamp(ev?.quoted_span))}</div>`;
      } else {
        body += `<div class="quote-box">“${esc(clamp(ev?.quoted_span, 320))}”</div>`;
      }
      if (ev) {
        const what = h ? `${esc(ev.title)} ${esc(h.previous_version || '')} → ${esc(h.current_version || ev.version || '')}` : `${esc(ev.title)} ${esc(ev.version || '')}`;
        const when = h ? `${md(h.effective_date || ev.date)}${h.previous_date ? `<br><span class="muted">(이전 ${md(h.previous_date)})</span>` : ''}` : md(ev.date);
        const why = h ? esc(h.reason || '이유는 기록에 없어요') : '—';
        if (kind !== 'NORMAL' || h) body += `<div class="res-meta"><div><span>무엇이</span>${what}</div><div><span>언제</span>${when}</div><div><span>왜</span>${why}</div></div>`;
      }
      if (it.newer_normal) body += `<div class="notice" style="margin-top:10px">${icon('triangle-alert', 's16')}<span>더 새 문서(${esc(it.newer_normal.title)}, ${md(it.newer_normal.date)})에서는 정상으로 봤어요. 원문을 한 번 더 확인해 주세요.</span></div>`;
      if (it.degraded_reason) body += `<div class="notice" style="margin-top:10px">${icon('info', 's16')}<span>${esc(DEGRADED[it.degraded_reason] || it.degraded_reason)}</span></div>`;
      if (ev) body += `<div class="cite"><button class="link-btn" data-open="${esc(ev.original || ev.file || '')}">[${n}] ${esc(ev.title)} · ${esc(ev.version || '')}${ev.para ? ` · ${ev.para}번째 문단` : ''} · 원본 열기 ${icon('external-link', 's14')}</button></div>`;
    }
    const refs = (it.refs || []).map((r) => `<span class="chip">${esc(r.why)} · ${esc(r.title)}</span>`).join(' ');
    return `<article class="card res-card">
      <div class="res-title"><span class="verdict v-${kind}">${n} · ${esc(KIND[kind] || kind)}</span><h3>${esc(KIND_TITLE[kind] || '')}</h3></div>
      <div class="res-claim">검사한 문장: ${markReals(it.claim || '', S.check?.pairs)}</div>
      ${body}
      ${refs ? `<div class="row" style="margin-top:10px;flex-wrap:wrap"><span class="cap muted">판정 근거가 아닌 참고</span>${refs}</div>` : ''}
    </article>`;
  }

  function checkedParagraph(res) {
    if (S.resultView === 'masked') return `<div class="paper">${esc(res.masked_draft || '')}</div>`;
    let html = markReals(res.draft || '', res.pairs);
    const byClaim = new Map();
    (res.items || []).forEach((it, i) => {
      if (it.kind === 'NO_EVIDENCE') return;
      const k = it.claim || '';
      if (!byClaim.has(k)) byClaim.set(k, []);
      byClaim.get(k).push([i + 1, it.kind]);
    });
    for (const [claim, marks] of byClaim) {
      const tail = esc(claim.slice(-12));
      const at = html.indexOf(tail);
      if (at < 0) continue;
      const end = at + tail.length;
      const tags = marks.map(([n, kind]) => {
        const color = kind === 'CONFLICT' || kind === 'BLOCKED' ? 'var(--danger)' : kind === 'OUTDATED_REF' ? 'var(--warning)' : kind === 'NORMAL' ? 'var(--success)' : 'var(--text-tertiary)';
        return `<b class="cap" style="color:${color}">[${n}]</b>`;
      }).join('');
      html = `${html.slice(0, end)} ${tags}${html.slice(end)}`;
    }
    return `<div class="paper">${html}</div>`;
  }

  SCREENS_check = async function (main) {
    const res = S.check;
    const right = idxChip();
    if (!res) {
      const recent = await api('/api/checks?limit=5').catch(() => []);
      main.innerHTML = `${head('초안 검사', 'AutoRAG가 내 PC 문서에서 최신 기준을 찾고, Qwen에 보내기 직전에 개인정보를 가려 대조해요', right)}
        <div class="grid-2">
          <div class="stack">
            <section class="card" id="drop">
              <div class="card-head"><h2>검사할 글</h2><span class="cap muted" style="margin-left:auto">파일을 끌어다 놓아도 돼요</span></div>
              <label class="sr" for="draft">검사할 글</label>
              <textarea id="draft" class="editor" placeholder="여기에 글을 붙여 넣거나, 어디서든 글을 고르고 Ctrl+Alt+K 를 눌러 주세요">${esc(S.draft)}</textarea>
              <div class="mask-line" id="maskline"></div>
              <div class="card-body row" style="padding-top:4px">
                <button class="btn primary" id="go" ${S.checking ? 'disabled' : ''}>${S.checking ? icon('loader-circle', 's16 spin') : icon('shield-check', 's16')}${S.checking ? '검사 중' : '검사'}</button>
                <span class="cap muted">Ctrl+Enter</span>
              </div>
            </section>
            <section class="card">
              <div class="card-head"><h2>최근 검사</h2></div>
              ${recent.length ? recent.map((c) => {
                const sm = c.summary || {};
                const top = ['BLOCKED', 'CONFLICT', 'OUTDATED_REF', 'NORMAL', 'NO_EVIDENCE', 'RETRIEVAL_ONLY'].find((k) => sm[k]);
                return `<div class="recent-row" data-text="${esc(c.text)}" role="button" tabindex="0">
                  <span class="grow ellipsis">${esc(c.text)}</span>
                  ${top ? `<span class="verdict v-${top}">${esc(KIND[top])} ${sm[top]}</span>` : ''}
                  <span class="cap muted">${ago(c.t)}</span></div>`;
              }).join('') : '<div class="empty">아직 검사한 글이 없어요</div>'}
            </section>
          </div>
          ${sideCard(null, S.checking)}
        </div>`;
      const ta = $('#draft');
      ta.addEventListener('input', () => { S.draft = ta.value; clearTimeout(previewTimer); previewTimer = setTimeout(updateMaskLine, 350); });
      ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); runCheck(ta.value); } });
      $('#go').addEventListener('click', () => runCheck(ta.value));
      $$('.recent-row').forEach((r) => r.addEventListener('click', () => { S.draft = r.dataset.text; runCheck(S.draft); }));
      bindDrop($('#drop'), async (txt) => { S.draft = txt; ta.value = txt; updateMaskLine(); });
      bindSide(main);
      updateMaskLine();
      if (!S.checking) ta.focus();
      return;
    }
    const sm = res.summary || {};
    const cnt = (k) => sm[k] || 0;
    const dp = draftPairs(res);
    const pairs = dp.mine;
    main.innerHTML = `${head('초안 검사', 'AutoRAG가 내 PC 문서에서 최신 기준을 찾고, Qwen에 보내기 직전에 개인정보를 가려 대조해요', right)}
      <div class="grid-2">
        <div>
          <section class="card">
            <div class="card-head"><h2>검사한 글</h2>
              <div class="seg" style="margin-left:auto" role="group" aria-label="보기">
                <button data-view="real" class="${S.resultView === 'real' ? 'on' : ''}">내 화면 (실명)</button>
                <button data-view="masked" class="${S.resultView === 'masked' ? 'on' : ''}">AI가 본 글 (가명)</button>
              </div></div>
            ${checkedParagraph(res)}
            <div class="sent-line">${icon('lock', 's14')}<span>AI에게는 가명으로 보냈어요</span>
              ${pairs.length ? pairs.map((p) => `<span>${esc(p.real)} ${icon('arrow-right', 's14')} <span class="tok">${esc(p.token)}</span></span>`).join('') : '<span class="muted">검사한 글에는 가린 정보 없음</span>'}${dp.others ? `<span class="muted">· 근거 조각에서 ${dp.others}건 더</span>` : ''}</div>
            <div class="card-body row"><button class="btn primary" id="again">${icon('refresh-cw', 's16')}다시 검사</button><button class="btn" id="fresh">새 글 붙여넣기</button></div>
          </section>
          <div class="sum-grid">
            ${[['CONFLICT', '충돌', 'var(--danger)'], ['OUTDATED_REF', '구버전', 'var(--warning)'], ['NORMAL', '정상', 'var(--success)'], ['NO_EVIDENCE', '근거 없음', 'var(--text-primary)']].map(([k, l, c]) => `
              <div class="sum ${cnt(k) ? '' : 'zero'}"><span>${l}</span><b style="${cnt(k) ? `color:${c}` : ''}">${cnt(k)}</b></div>`).join('')}
          </div>
          ${res.status === 'BLOCKED' ? `<div class="notice danger">${icon('lock', 's16')}<span>가린 뒤에도 남는 금지 표식이 있어 아무것도 보내지 않았어요</span></div>` : ''}
          ${(res.items || []).map((it, i) => resultCard(it, i + 1)).join('') || '<div class="card empty">판정할 문장이 없어요 (인사말만 있거나 비어 있어요)</div>'}
          <section class="card" style="margin-top:16px">
            <div class="card-body">
              <div class="label" style="margin-bottom:8px">바뀐 규칙 한 줄로 남기기</div>
              <div class="rule-box"><input class="input" id="rule" placeholder="예: 외부 공유는 공유 드라이브 '고객사' 폴더 링크로만 한다"><button class="btn primary" id="saveRule">저장 ${icon('corner-down-left', 's14')}</button></div>
              <div class="hint" style="margin-top:6px">내 PC의 rules 폴더에 저장되고, 몇 초 안에 AutoRAG 색인에 들어가 다음 검사부터 반영돼요</div>
            </div>
          </section>
        </div>
        ${sideCard(res, false)}
      </div>`;
    $$('[data-view]').forEach((b) => b.addEventListener('click', () => { S.resultView = b.dataset.view; SCREENS.check(main); }));
    $('#again').addEventListener('click', () => runCheck(S.draft));
    $('#fresh').addEventListener('click', () => { S.check = null; S.draft = ''; SCREENS.check(main); });
    $('#saveRule').addEventListener('click', () => saveRule($('#rule')));
    $('#rule').addEventListener('keydown', (e) => { if (e.key === 'Enter') saveRule($('#rule')); });
    bindSide(main);
    bindOpen(main);
  };

  async function saveRule(input) {
    const t = input.value.trim();
    if (!t) return toast('규칙을 한 줄 적어 주세요');
    await api('/api/rules', { text: t });
    input.value = '';
    toast(`${icon('circle-check', 's16')} 한 줄 규칙을 저장했어요 · 색인에 반영 중`);
    await refreshStatus();
    renderNav(route().name);
  }

  function bindSide(main) {
    $$('[data-tab]', main).forEach((b) => b.addEventListener('click', () => { S.sideTab = b.dataset.tab; SCREENS.check(main); }));
    bindOpen(main);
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

  /* ───────── 파일 관리자 ───────── */
  async function loadFolder(path) {
    S.folder = path;
    S.sel = null;
    S.preview = null;
    S.list = path ? await api(`/api/files/list?path=${encodeURIComponent(path)}`).catch((e) => ({ items: [], error: e.message })) : null;
  }

  function stateChips(it) {
    const out = [];
    if (it.state === 'latest') out.push(`<span class="chip accent">${esc(it.status)}</span>`);
    else if (it.state === 'history') out.push(`<span class="chip">${esc(it.status)}</span>`);
    else if (it.state === 'duplicate') out.push(`<span class="chip">${esc(it.status)}</span>`);
    else if (it.state === 'unreadable') out.push(`<span class="chip warn">${esc(it.status)}</span>`);
    else if (it.state === 'pending') out.push(`<span class="chip">${esc(it.status)}</span>`);
    if (it.state === 'latest' && it.pii) out.push(`<span class="chip mask">가릴 정보 ${it.pii}</span>`);
    return out.join('');
  }

  function previewPane() {
    const p = S.preview;
    if (!p) return `<div class="card pad preview"><div class="empty">파일을 고르면 미리 보여 줘요</div></div>`;
    const d = p.doc;
    const meta = [p.fmt || p.kind, mdTs(p.mtime), p.status].filter(Boolean).join(' · ');
    return `<div class="card pad preview">
      <h3>${esc(p.name)}</h3>
      <div class="cap muted" style="margin-top:4px">${esc(meta)}</div>
      ${d?.latest_name ? `<div class="chip accent" style="margin-top:10px">${icon('circle-check', 's14')}AutoRAG 색인됨 · ${esc(d.latest_name)}</div>` : ''}
      ${p.supported ? `<div class="pv-text">${markSpans(p.text || '', p.spans)}</div>
        <div class="cap sec row">${icon('lock', 's14')}Qwen에 보낼 때 가릴 정보 ${p.pii || 0}건${p.pii_hold ? ` · 보류 ${p.pii_hold}건` : ''} (보내기 직전)</div>`
        : `<div class="notice" style="margin:12px 0">${icon('triangle-alert', 's16')}<span>${esc(p.message || '못 읽는 형식이에요')}</span></div>`}
      ${d?.versions?.length ? `<div class="label" style="margin-top:12px">판 기록</div><div class="ver-list">${d.versions.map((v) => `<div>v${v.v} ${md(v.date)}${v.latest ? ' · 최신 (검색에 사용)' : ' · 이력 공간'}${v.name ? ` <span class="muted">· ${esc(v.name)}</span>` : ''}</div>`).join('')}</div>` : ''}
      <div class="row" style="margin-top:12px;flex-wrap:wrap">
        <button class="btn sm" id="pvOpen">${icon('external-link', 's14')}열기</button>
        ${d ? `<button class="btn sm" id="pvHist">${icon('history', 's14')}이력 보기</button>` : ''}
        ${p.supported ? `<button class="btn sm" id="pvCheck">${icon('shield-check', 's14')}충돌 검사</button>` : ''}
      </div>
    </div>`;
  }

  async function organizeFolder() {
    if (!S.folder) return;
    const plan = await api('/api/organize/plan', { folder: S.folder });
    const moves = plan.steps.filter((s) => s.action === 'move');
    const trash = plan.steps.filter((s) => s.action === 'trash');
    if (!moves.length && !trash.length) return toast('정리할 파일이 없어요');
    const lines = [...moves.slice(0, 8).map((s) => `${s.from.split(/[\\/]/).pop()} → ${s.category}/${s.to.split(/[\\/]/).pop()}`), ...trash.slice(0, 4).map((s) => `${s.from.split(/[\\/]/).pop()} → 휴지통 (${s.note})`)];
    const ok = confirm(`이 폴더를 이렇게 정리할까요?\n\n${lines.join('\n')}${moves.length + trash.length > 12 ? '\n…' : ''}\n\n옮김 ${moves.length}개 · 휴지통 ${trash.length}개. 나중에 되돌릴 수 있어요.`);
    if (!ok) return;
    const r = await api('/api/organize/apply', { plan });
    if (r.trash?.length && native?.trash) await native.trash(r.trash);
    toast(`${r.moved.length}개를 옮기고 ${r.trash.length}개를 휴지통으로 보냈어요`);
    await loadFolder(S.folder);
    SCREENS.files($('#main'));
  }

  async function addFolder() {
    if (!native) return toast('앱에서만 폴더를 고를 수 있어요');
    const p = await native.pickFolder();
    if (!p) return;
    try {
      await api('/api/sources/add', { path: p });
    } catch (e) {
      return toast(e.message || '이 폴더는 연결할 수 없어요');
    }
    toast('폴더를 연결했어요. 읽을 수 있는 파일을 색인하는 중이에요');
    S.indexed = null;
    S.filesAt = 0;
    setTimeout(async () => { S.indexed = await api('/api/files/indexed').catch(() => null); if (route().name === 'files') SCREENS.files($('#main')); }, 2500);
    await loadFolder(p);
    SCREENS.files($('#main'));
  }

  function closeFolderMenu() {
    const m = document.getElementById('folderMenu');
    if (m) m.remove();
    document.removeEventListener('mousedown', onMenuOutside, true);
  }
  function onMenuOutside(e) { if (!e.target.closest('#folderMenu')) closeFolderMenu(); }

  function folderMenu(f, x, y, anchor, main) {
    closeFolderMenu();
    const m = document.createElement('div');
    m.id = 'folderMenu';
    m.className = 'ctx-menu';
    m.setAttribute('role', 'menu');
    m.setAttribute('aria-label', `${f.name} 폴더 메뉴`);
    m.innerHTML = `
      ${native ? `<button role="menuitem" data-act="open">${icon('folder-open', 's16')}탐색기에서 열기</button>` : ''}
      <button role="menuitem" data-act="sync">${icon('refresh-cw', 's16')}지금 다시 읽기</button>
      <div class="sep" role="separator"></div>
      <button role="menuitem" class="danger" data-act="unlink">${icon('unlink', 's16')}연결 끊기</button>`;
    document.body.appendChild(m);
    const w = m.offsetWidth, h = m.offsetHeight;
    m.style.left = `${Math.min(x, innerWidth - w - 8)}px`;
    m.style.top = `${Math.min(y, innerHeight - h - 8)}px`;
    const items = $$('button', m);
    items[0].focus();
    m.addEventListener('keydown', (e) => {
      const i = items.indexOf(document.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); closeFolderMenu(); anchor.focus(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
      else if (e.key === 'Tab') { closeFolderMenu(); }
    });
    setTimeout(() => document.addEventListener('mousedown', onMenuOutside, true), 0);
    m.addEventListener('click', async (e) => {
      const act = e.target.closest('button')?.dataset.act;
      if (!act) return;
      closeFolderMenu();
      if (act === 'open') return native.openPath(f.path);
      if (act === 'sync') {
        await api('/api/files/sync', {}).catch(() => null);
        toast('폴더를 다시 읽는 중이에요');
        S.filesAt = 0;
        return setTimeout(() => { if (route().name === 'files') SCREENS.files(main); }, 2500);
      }
      if (act === 'unlink') {
        const n = f.latest + f.history;
        const ok = confirm(`‘${f.name}’ 폴더 연결을 끊을까요?\n\n${f.path}\n\n`
          + `${n ? `이 폴더에서 색인한 문서 ${n}개가 AutoRAG 검색과 목록에서 빠져요. ` : ''}원본 파일은 지우지 않아요.`);
        if (!ok) return anchor.focus();
        try {
          const r = await api('/api/sources/remove', { path: f.path, purge: true });
          toast(`연결을 끊었어요${r.removed ? ` · 문서 ${r.removed}개를 검색에서 뺐어요` : ''}`);
        } catch (err) {
          return toast(`연결을 끊지 못했어요: ${esc(err.message)}`);
        }
        if (S.folder && (S.folder === f.path || S.folder.startsWith(f.path))) { S.folder = null; S.list = null; S.sel = null; S.preview = null; }
        S.filesAt = 0;
        S.indexed = null;
        SCREENS.files(main);
      }
    });
  }

  SCREENS_files = async function (main) {
    // 같은 화면을 다시 그릴 때마다 서버에 묻지 않는다 (15초 동안은 받은 것을 쓴다)
    if (!S.places || !S.indexed || Date.now() - (S.filesAt || 0) > 15000) {
      const [places, indexed] = await Promise.all([
        api('/api/places').catch(() => []),
        api('/api/files/indexed').catch(() => ({ folders: [], chips: {} })),
      ]);
      S.places = places;
      S.indexed = indexed;
      S.filesAt = Date.now();
    }
    const indexed = S.indexed;
    const places = S.places || [];
    if (!S.folder && indexed.folders?.length) await loadFolder(indexed.folders[0].path);
    const ch = indexed.chips || {};
    const items = (S.list?.items || []).filter((it) => !S.filter || it.name.toLowerCase().includes(S.filter.toLowerCase()));
    const cnt = S.list?.counts || {};
    const ask = S.ask;
    main.innerHTML = `${head('파일 관리자', '내 문서에 물어보면 AutoRAG가 내 PC에서 찾고, 질문과 찾은 조각을 가린 뒤 Qwen이 답해요', idxChip())}
      <section>
        <div class="section-h"><div><h2>한 번에 찾는 곳</h2><p>각 앱의 기록을 따로 모으지 않고 그 자리에서 찾아요. 외부 AI로 보낼 때는 가명으로 바뀌어요</p></div></div>
        <div class="places">
          ${places.map((c) => `<div class="place">
            <b>${esc(c.name)}</b>
            <span class="st ${c.connected ? '' : 'off'}">${c.connected ? `${icon('circle-check', 's14')}연결됨` : esc(c.detail)}</span>
            ${c.connected ? `<span class="d">${esc(c.detail)}</span>` : ''}
            ${c.action ? `<button class="link-btn" data-place="${esc(c.key)}">${esc(c.action_label || '연결하기')}</button>` : ''}
          </div>`).join('')}
          <button class="place add" id="addPlace">${icon('plus', 's16')}다른 곳 추가</button>
        </div>
      </section>
      <section>
        <div class="section-h"><div class="grow"><h2>AutoRAG가 색인한 파일</h2><p>연결한 폴더의 파일을 모두 보여 줘요. 최신판만 검색에 쓰고, 예전 판은 이력에 빼 둬요</p></div>
          <span class="chip accent">${icon('search', 's14')}검색에 쓰는 최신 ${ch.latest ?? 0}개</span>
          <span class="chip">${icon('history', 's14')}이력 ${ch.history ?? 0}개 · 검색 제외</span>
          ${ch.unreadable ? `<span class="chip warn">${icon('triangle-alert', 's14')}못 읽음 ${ch.unreadable}개</span>` : ''}
        </div>
        <div class="browser">
          <div class="card pad" style="padding:12px">
            <div class="label" style="margin:0 4px 8px">연결한 폴더</div>
            ${(indexed.folders || []).map((f) => `<button class="folder-item ${S.folder && (S.folder === f.path || S.folder.startsWith(f.path)) ? 'on' : ''}" data-folder="${esc(f.path)}" aria-haspopup="menu" title="우클릭하면 연결 끊기">
              <div class="t">${icon('folder', 's16')}<b class="ellipsis">${esc(f.name)}</b><span>${f.latest}개 색인</span></div>
              <div class="p">${esc(f.path)}</div></button>`).join('') || '<div class="hint" style="padding:6px">아직 연결한 폴더가 없어요</div>'}
            <button class="folder-add" id="addFolder">${icon('plus', 's14')}폴더 추가</button>
          </div>
          <div class="card" style="overflow:hidden">
            <div class="ftoolbar">
              <div class="crumbs">${(S.list?.crumbs || []).map((c, i, a) => i === a.length - 1 ? `<b class="ellipsis">${esc(c.name)}</b>` : `<a data-folder="${esc(c.path)}">${esc(c.name)}</a>${icon('chevron-right', 's14')}`).join('') || '<span class="muted">폴더를 골라 주세요</span>'}</div>
              <label class="filter">${icon('search', 's14')}<span class="sr">이름으로 거르기</span><input id="ffilter" placeholder="이 폴더에서 이름으로 찾기" value="${esc(S.filter)}"></label>
              <button class="btn sm" id="organize" ${S.folder ? '' : 'disabled'}>이 폴더 정리 맡기</button>
            </div>
            <table class="ftable"><thead><tr><th>이름</th><th style="width:76px">종류</th><th style="width:84px">수정</th><th style="width:172px">색인 상태</th></tr></thead>
              <tbody>${items.map((it) => `<tr class="${S.sel === it.path ? 'on' : ''}" data-path="${esc(it.path)}" data-dir="${it.dir ? 1 : ''}" tabindex="0">
                <td><div class="nm">${icon(it.dir ? 'folder' : 'file-text', 's16')}<span title="${esc(it.name)}">${esc(it.name)}</span></div></td>
                <td class="muted">${esc(it.kind)}</td><td class="muted">${mdTs(it.mtime)}</td><td><div class="st">${stateChips(it)}</div></td></tr>`).join('')}</tbody></table>
            ${!items.length ? `<div class="empty">${S.list?.error ? esc(S.list.error) : '파일이 없어요'}</div>` : ''}
            <div class="ffoot">이 폴더 ${items.length}개 · 색인 ${cnt.latest || 0} · 이력 ${cnt.history || 0} · 동일본 ${cnt.duplicate || 0} · 못 읽음 ${cnt.unreadable || 0} &nbsp;|&nbsp; 이력과 동일본은 AutoRAG 검색에 쓰지 않아요</div>
          </div>
          ${previewPane()}
        </div>
      </section>
      <section class="card" style="margin-top:18px">
        <div class="ask-box"><label class="sr" for="q">내 문서에 묻기</label><input class="input" id="q" placeholder="예: 이력서에 아리아노트 직함은 뭐라고 써야 해?" value="${esc(ask?.question || '')}"><button class="btn primary" id="askGo" ${S.asking ? 'disabled' : ''}>${S.asking ? icon('loader-circle', 's16 spin') : icon('search', 's16')}묻기</button></div>
      </section>
      ${ask ? `<section class="card answer" style="margin-top:16px">
        <div class="cap muted row">${icon('cloud', 's14')}Qwen에 보낸 질문 (가명)</div>
        <div style="margin-top:4px">${esc(ask.masked_question)}</div>
        <h4>답</h4>
        <div class="a">${ask.answer ? esc(ask.answer) : ask.error ? `<span class="muted">답을 받지 못했어요: ${esc(ask.error)} · 찾은 근거만 보여 줘요.</span>` : `<span class="muted">${ask.model_ready ? '근거에서 답을 찾지 못했어요. 지어내지 않았어요.' : 'Qwen이 연결되지 않아 찾은 근거만 보여 줘요.'}</span>`}</div>
      </section>
      <section class="card" style="margin-top:16px">
        <div class="card-head"><h2>AutoRAG가 찾은 문서</h2><span class="cap muted" style="margin-left:auto">${ask.sources.length}개</span></div>
        ${ask.sources.map((s) => `<div class="found-row"><div class="grow">
          <h4>[${s.n}] ${esc(s.title)} ${ask.cited.includes(s.n) ? '<span class="chip">답에 인용</span>' : ''}</h4>
          <p>${esc(s.quote)}</p></div><span class="date">${md(s.date)}</span>
          <button class="btn sm ghost" data-open="${esc(s.original || s.file || '')}" aria-label="원본 열기">${icon('external-link', 's14')}</button></div>`).join('') || '<div class="empty">찾은 문서가 없어요</div>'}
      </section>` : ''}`;

    $$('[data-folder]', main).forEach((b) => b.addEventListener('click', async () => { await loadFolder(b.dataset.folder); SCREENS.files(main); }));
    // 연결한 폴더: 우클릭(또는 메뉴 키·Shift+F10)으로 연결 끊기
    $$('.folder-item', main).forEach((b) => b.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const f = (S.indexed?.folders || []).find((x) => x.path === b.dataset.folder);
      if (!f) return;
      const r = b.getBoundingClientRect();
      const x = e.clientX || r.left + 24, y = e.clientY || r.bottom;
      folderMenu(f, x, y, b, main);
    }));
    $$('tr[data-path]', main).forEach((tr) => {
      const go = async () => {
        if (tr.dataset.dir) { await loadFolder(tr.dataset.path); return SCREENS.files(main); }
        S.sel = tr.dataset.path;
        S.preview = await api(`/api/files/preview?path=${encodeURIComponent(S.sel)}`).catch((e) => ({ name: S.sel, supported: false, message: e.message }));
        SCREENS.files(main);
      };
      tr.addEventListener('click', go);
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    });
    const ff = $('#ffilter');
    ff.addEventListener('input', () => { S.filter = ff.value; clearTimeout(previewTimer); previewTimer = setTimeout(() => { SCREENS.files(main).then(() => { const x = $('#ffilter'); x.focus(); x.setSelectionRange(x.value.length, x.value.length); }); }, 250); });
    $('#organize').addEventListener('click', organizeFolder);
    $('#addFolder').addEventListener('click', addFolder);
    $('#addPlace').addEventListener('click', addFolder);
    $$('[data-place]', main).forEach((b) => b.addEventListener('click', () => {
      const c = places.find((x) => x.key === b.dataset.place);
      if (c.action === 'add-folder') return addFolder();
      if (c.docs) (native ? native.openExternal(c.docs) : window.open(c.docs));
    }));
    const doAsk = async () => {
      const q = $('#q').value.trim();
      if (!q) return toast('물어볼 내용을 적어 주세요');
      S.asking = true;
      S.ask = { question: q, masked_question: '…', sources: [], cited: [] };
      SCREENS.files(main);
      try { S.ask = await api('/api/ask', { question: q }); } catch (e) { toast(esc(e.message)); S.ask = null; }
      S.asking = false;
      SCREENS.files(main);
    };
    $('#askGo').addEventListener('click', doAsk);
    $('#q').addEventListener('keydown', (e) => { if (e.key === 'Enter') doAsk(); });
    if (S.preview) {
      $('#pvOpen')?.addEventListener('click', () => openPath(S.preview.path));
      $('#pvHist')?.addEventListener('click', () => { location.hash = `doc/${encodeURIComponent(S.preview.doc.doc_id)}`; });
      $('#pvCheck')?.addEventListener('click', () => { S.check = null; S.draft = S.preview.text; location.hash = 'check'; setTimeout(() => runCheck(S.draft), 50); });
    }
    bindOpen(main);
  };

  /* ───────── 문서함 ───────── */
  SCREENS_docs = async function (main, kind) {
    const all = await api('/api/docs').catch(() => []);
    let list = all;
    let title = '문서함';
    if (kind === 'doc') { list = all.filter((d) => d.kind === 'doc'); title = '최신 문서'; }
    if (kind === 'history') { list = all.filter((d) => d.history > 0); title = '이력이 있는 문서'; }
    if (kind === 'chat') { list = all.filter((d) => d.kind === 'chat'); title = 'AI 대화 기록'; }
    if (kind === 'rule') { list = all.filter((d) => d.kind === 'rule'); title = '한 줄 규칙'; }
    const typeName = { doc: '문서', chat: 'AI 대화', rule: '한 줄 규칙' };
    main.innerHTML = `${head(title, 'AutoRAG가 내 PC 안에서 찾는 최신 문서예요. 찾는 건 원문 그대로, Qwen에 근거로 보낼 때만 가려요', idxChip())}
      ${kind ? `<a class="back" href="#docs">${icon('arrow-left', 's14')}문서함 전체</a>` : ''}
      <section class="card">
        ${list.map((d) => {
          const file = d.latest_file ? d.latest_file.split(/[\\/]/).pop() : '';
          const meta = [typeName[d.kind] || '문서', `v${d.version} ${md(d.date)}`, d.original_name || file, d.history ? `이전 판 ${d.history}개` : '', d.changes ? `바뀐 곳 ${d.changes}` : ''].filter(Boolean).join(' · ');
          return `<div class="doc-row" data-doc="${esc(d.doc_id)}" role="link" tabindex="0">
            <div class="grow"><h4 class="ellipsis">${esc(d.title)}</h4><p class="ellipsis">${esc(meta)}</p></div>
            ${d.masked ? `<span class="pii-c" title="Qwen에 보낼 때 가릴 정보">${icon('lock', 's14')}개인정보 ${d.masked}건</span>` : ''}
          </div>`;
        }).join('') || '<div class="empty">아직 문서가 없어요. 설정에서 예시 자료를 넣거나 파일 관리자에서 폴더를 연결해 주세요</div>'}
      </section>`;
    $$('[data-doc]', main).forEach((r) => {
      const go = () => { location.hash = `doc/${encodeURIComponent(r.dataset.doc)}`; };
      r.addEventListener('click', go);
      r.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    });
  };

  /* ───────── 문서 상세 ───────── */
  SCREENS_doc = async function (main, docId) {
    if (!S.doc || S.doc.doc_id !== docId) S.doc = await api(`/api/docs/${encodeURIComponent(docId)}?masked=1`);
    const d = S.doc;
    const latest = (d.versions || []).slice(-1)[0] || {};
    const body = S.docView === 'masked' ? esc(d.body_masked || '') : markReals(d.body_real || '', d.masked_pairs);
    const hist = d.history || [];
    main.innerHTML = `
      <a class="back" href="#docs">${icon('arrow-left', 's14')}문서함</a>
      ${head(d.title, `문서 v${d.version} · ${md(latest.date)} 수정${latest.original ? ` · ${latest.original.split(/[\\/]/).pop()}` : ''}`, `<button class="btn sm" id="openOrig">${icon('external-link', 's14')}원본 열기</button>`)}
      <section class="card">
        <div class="card-head"><h2>본문</h2>
          <div class="seg" style="margin-left:auto" role="group" aria-label="보기">
            <button data-dv="real" class="${S.docView === 'real' ? 'on' : ''}">내 PC 원문</button>
            <button data-dv="masked" class="${S.docView === 'masked' ? 'on' : ''}">Qwen에 나갈 때 (가명)</button>
          </div></div>
        <div class="paper">${body}</div>
      </section>
      <section class="card">
        <div class="card-head"><h2>바뀐 내용 (무엇이·언제·왜)</h2><span class="cap muted" style="margin-left:auto">${hist.length}곳</span></div>
        ${hist.length ? `<table class="tbl"><thead><tr><th style="width:28%">이전</th><th style="width:34%">지금</th><th style="width:104px">언제</th><th>왜</th></tr></thead><tbody>
          ${hist.map((h) => `<tr><td class="${h.previous_rule ? 'strike' : 'muted'}">${esc(h.previous_rule || '—')}</td><td><b>${esc(h.new_rule || '(지워짐)')}</b></td>
            <td>${md(h.effective_date)}<div class="cap muted">${esc(h.previous_version)} → ${esc(h.current_version)}</div></td><td>${esc(h.reason || '이유는 기록에 없어요')}</td></tr>`).join('')}
        </tbody></table>` : '<div class="empty">예전 판이 없어요</div>'}
      </section>
      ${(d.versions || []).length > 1 ? `<section class="card"><div class="card-head"><h2>판 기록</h2></div><div class="card-body ver-list">
        ${[...d.versions].reverse().map((v, i) => `<div class="row" style="padding:4px 0"><b>v${v.v}</b><span>${md(v.date)}</span><span class="muted">${i === 0 ? '최신 · 검색에 사용' : '이력 공간 · 검색 제외'}</span>
          ${v.original ? `<button class="link-btn" data-open="${esc(v.original)}">${esc(v.original.split(/[\\/]/).pop())} ${icon('external-link', 's14')}</button>` : ''}</div>`).join('')}
      </div></section>` : ''}`;
    $$('[data-dv]', main).forEach((b) => b.addEventListener('click', () => { S.docView = b.dataset.dv; SCREENS.doc(main, docId); }));
    $('#openOrig').addEventListener('click', () => openPath(latest.original || d.latest_file));
    bindOpen(main);
  };

  /* ───────── 보류함 ───────── */
  const CHOICES = [
    ['ORG', '회사 이름으로 가리기', '회사_'],
    ['PERSON', '사람 이름으로 가리기', '인물_'],
    ['keep', '가리지 않기 (개인정보 아님)', '그대로 보냄'],
  ];

  SCREENS_holds = async function (main) {
    const [holds, st] = await Promise.all([api('/api/holds').catch(() => []), api('/api/masking').catch(() => ({}))]);
    S.holds = holds;
    if (!S.holdSel || !holds.find((h) => h.id === S.holdSel)) S.holdSel = holds[0]?.id || null;
    const cur = holds.find((h) => h.id === S.holdSel);
    if (cur && !S.holdChoice) S.holdChoice = (cur.probs?.[0]?.kind === 'PERSON') ? 'PERSON' : 'ORG';
    const g = st.stats?.groups || {};
    const ctx = (h) => {
      const [a, n] = h.context_offset || [0, 0];
      const c = h.context || '';
      return `${esc(c.slice(0, a))}<mark class="hl">${esc(c.slice(a, a + n))}</mark>${esc(c.slice(a + n))}`;
    };
    main.innerHTML = `${head('보류함', '개인정보인지 확실하지 않은 말은 밖으로 보내기 전에 여기서 멈춰요. 한 번 정하면 다음부터는 알아서 처리해요')}
      <section class="card today">
        <div class="grow"><div class="label">오늘 Qwen에 보내기 직전에 가린 정보</div>
          <div class="nums"><span>이름<b>${g['이름'] || 0}</b></span><span>연락처<b>${g['연락처'] || 0}</b></span><span>계좌번호<b>${g['계좌번호'] || 0}</b></span><span>API 키<b>${g['API 키'] || 0}</b></span></div></div>
        <span class="cap muted">보내기 직전 재검사 ${st.stats?.rechecks || 0}회 · 걸린 것 ${st.stats?.caught || 0}건</span>
        <span class="chip">${esc(st.model ? '마스킹 모델 사용 중' : '로컬 규칙 사용 중')}</span>
      </section>
      ${!st.model && st.error ? `<div class="notice" style="margin-top:12px">${icon('info', 's16')}<span>${esc(st.error)} · 이름처럼 문맥을 봐야 아는 정보는 놓칠 수 있어요</span></div>` : ''}
      <div class="grid-eq" style="margin-top:16px;grid-template-columns:380px minmax(0,1fr)">
        <section class="card pad">
          <div class="row"><h2 class="title" style="margin:0">확인할 항목</h2>${holds.length ? `<span class="badge">${holds.length}</span>` : ''}</div>
          ${holds.map((h) => `<button class="hold-item ${h.id === S.holdSel ? 'on' : ''}" data-hold="${esc(h.id)}">
            <h4>${esc(h.text)}<small>${ago(h.created)}</small></h4>
            <p>${esc(h.reason)}</p>
            <div class="src">${esc(h.source_label || h.source || '')} · 지금은 <span class="tok">${esc(h.token)}</span> 로 가려서 보냄</div>
          </button>`).join('') || '<div class="empty">확인할 항목이 없어요</div>'}
        </section>
        ${cur ? `<section class="card pad">
          <h2 class="title" style="margin-bottom:4px">‘${esc(cur.text)}’을 어떻게 처리할까요?</h2>
          <div class="sec small">이 말은 아직 정해지지 않아 Qwen에 그대로 보내지 않았어요. 정할 때까지는 <span class="tok">${esc(cur.token)}</span> 로 가려서만 보내요</div>
          <div class="cap muted" style="margin-top:14px">앞뒤 문맥 · ${esc(cur.source_label || cur.source || '')}</div>
          <div class="ctx">${ctx(cur)}</div>
          ${cur.probs?.length ? `<div class="cap muted">내 PC의 마스킹 모델이 본 가능성 (추정치)</div>
            ${cur.probs.map((p) => `<div class="prob"><span>${esc(p.label)}</span><div class="bar"><i style="width:${p.p}%"></i></div><span>${p.p}%</span></div>`).join('')}` : ''}
          <div class="cap muted" style="margin:16px 0 8px">처리 방법</div>
          <div role="radiogroup" aria-label="처리 방법">
          ${CHOICES.map(([k, l, r]) => `<label class="opt ${S.holdChoice === k ? 'on' : ''}"><input type="radio" name="hc" value="${k}" ${S.holdChoice === k ? 'checked' : ''}><span>${l}</span><span class="r">${r}</span></label>`).join('')}
          </div>
          <label class="check" style="margin:4px 0 14px"><input type="checkbox" id="remember" ${S.holdRemember ? 'checked' : ''}>앞으로 ‘${esc(cur.text)}’은 같은 방식으로 처리하기</label>
          <div class="row"><button class="btn primary" id="decide">확인하고 다음 항목</button><button class="btn" id="later">나중에</button>
            <span class="cap muted" style="margin-left:auto">이 결정은 내 PC의 masking-rules에만 저장돼요</span></div>
        </section>` : '<section class="card empty">모두 확인했어요</section>'}
      </div>`;
    $$('[data-hold]', main).forEach((b) => b.addEventListener('click', () => { S.holdSel = b.dataset.hold; S.holdChoice = null; SCREENS.holds(main); }));
    $$('input[name=hc]', main).forEach((r) => r.addEventListener('change', () => { S.holdChoice = r.value; SCREENS.holds(main); }));
    $('#remember')?.addEventListener('change', (e) => { S.holdRemember = e.target.checked; });
    $('#decide')?.addEventListener('click', async () => {
      await api(`/api/holds/${encodeURIComponent(cur.id)}`, { decision: S.holdChoice || 'ORG', remember: S.holdRemember });
      S.holdChoice = null;
      toast('처리했어요');
      await refreshStatus();
      renderNav('holds');
      SCREENS.holds(main);
    });
    $('#later')?.addEventListener('click', async () => {
      await api(`/api/holds/${encodeURIComponent(cur.id)}`, { decision: 'later' });
      const i = holds.findIndex((h) => h.id === cur.id);
      S.holdSel = holds[(i + 1) % holds.length]?.id;
      S.holdChoice = null;
      SCREENS.holds(main);
    });
  };

  /* ───────── AI 공유 ───────── */
  SCREENS_share = async function (main) {
    const [sum, mcp] = await Promise.all([api('/api/share/summary').catch(() => null), api('/api/share/mcp').catch(() => null)]);
    main.innerHTML = `${head('AI 공유', '다른 AI에 넘길 때도 가린 글만. 웹 AI에는 가명 요약을, Claude Code·Cursor에는 MCP로 정해진 폴더만 읽기 전용으로 열어요')}
      <div class="grid-eq">
        <section class="card">
          <div class="card-head"><h2>웹 AI용 가명 요약</h2><span class="cap ${sum?.check?.ok ? 'sec' : ''} row" style="margin-left:auto;color:${sum?.check?.ok ? 'var(--text-secondary)' : 'var(--danger)'}">${icon('lock', 's14')}${sum?.check?.ok ? '보내기 전 검사 통과' : '보내기 전 검사에 걸림'}</span></div>
          <div class="card-body">
            <div class="cap muted">최신 기준 ${sum?.items ?? 0}개 · ${sum?.chars ?? 0}자 · 가명 ${sum?.masked?.count ?? 0}건</div>
            <div class="paper" style="padding:10px 0;font-size:13px;max-height:520px;overflow:auto">${esc(sum?.text || '')}</div>
            ${sum?.check?.ok ? '' : `<div class="notice danger">${icon('circle-alert', 's16')}<span>${esc((sum?.check?.problems || []).join(', '))}</span></div>`}
            <button class="btn primary" id="copySum" ${sum?.check?.ok ? '' : 'disabled'}>${icon('copy', 's16')}가명 요약 복사</button>
          </div>
        </section>
        <section class="card">
          <div class="card-head"><h2>Claude Code · Cursor 연결 (MCP)</h2><span class="chip" style="margin-left:auto">${esc(mcp?.engine || 'deskassistant-mcp')}</span></div>
          <div class="card-body">
            <div class="cap muted">열어 주는 폴더 · 문서 ${mcp?.doc_count ?? 0}개</div>
            <div class="mono small" style="margin:2px 0 12px">${esc(mcp?.folder || '')}</div>
            <div class="cap muted">열어 주지 않는 것</div>
            <div class="row" style="flex-wrap:wrap;margin:6px 0 12px">${(mcp?.blocked || []).map((b) => `<span class="chip">${esc(b)}</span>`).join('')}</div>
            <div class="notice info" style="margin-bottom:12px">${icon('lock', 's16')}<span>내 PC 안에서는 원문으로 찾고, 응답은 내보내기 직전에 가려서 나가요</span></div>
            <div class="row"><div class="cap muted grow">Claude Code</div><button class="link-btn" data-copy="cc">${icon('copy', 's14')}복사</button></div>
            <pre class="code" style="margin:6px 0 14px">${esc(mcp?.claude_code || '')}</pre>
            <div class="row"><div class="cap muted grow">설정 JSON (${esc(mcp?.cursor_path || '~/.cursor/mcp.json')})</div><button class="link-btn" data-copy="json">${icon('copy', 's14')}복사</button></div>
            <pre class="code" style="margin-top:6px">${esc(mcp?.json || '')}</pre>
            ${mcp?.log?.length ? `<div class="label" style="margin-top:14px">최근 조회</div>${mcp.log.slice(0, 6).map((l) => `<div class="cap sec">${ago(l.t)} · ${esc(l.client)} · ${esc(l.action)} ${esc(l.target)}</div>`).join('')}` : ''}
          </div>
        </section>
      </div>`;
    $('#copySum')?.addEventListener('click', async () => { await copy(sum.text); toast('가명 요약을 복사했어요'); });
    $$('[data-copy]', main).forEach((b) => b.addEventListener('click', async () => { await copy(b.dataset.copy === 'cc' ? mcp.claude_code : mcp.json); toast('복사했어요'); }));
  };

  /* ───────── 액션 링 설정 ───────── */
  const RA = window.DESK_ACTIONS;
  const R = { lay: 0, sel: 0, path: [], capture: null, failed: [], search: '' };

  function ringCfg() { return S.settings.ring; }
  function curLayout() { return ringCfg().layouts[R.lay] || ringCfg().layouts[0]; }
  function editSlots() {
    let slots = curLayout().slots;
    for (const i of R.path) slots = slots[i].children;
    while (slots.length < 8) slots.push(null);
    return slots;
  }
  // 바꿀 때마다 바로 저장한다. 저장은 차례대로 나가고, 화면은 내 쪽 값을 그대로 쓴다
  let ringSave = Promise.resolve();
  function saveRing(msg) {
    const body = JSON.parse(JSON.stringify(ringCfg()));
    ringSave = ringSave.then(() => api('/api/settings', { ring: body })).then(() => { if (msg) toast(msg); }).catch((e) => toast(`저장하지 못했어요: ${esc(e.message)}`));
    return ringSave;
  }
  async function applyHotkeys() {
    await saveRing();
    R.failed = native ? (await native.reloadShortcuts()) || [] : [];
    renderNav('ring');
    SCREENS.ring($('#main'), null, true);
  }
  function accelFromEvent(e) {
    const mods = [];
    if (e.ctrlKey) mods.push('Control');
    if (e.altKey) mods.push('Alt');
    if (e.shiftKey) mods.push('Shift');
    if (e.metaKey) mods.push('Super');
    const k = e.key;
    if (['Control', 'Alt', 'Shift', 'Meta'].includes(k)) return null;
    let key = null;
    if (k === ' ' || e.code === 'Space') key = 'Space';
    else if (/^F\d{1,2}$/.test(k)) key = k;
    else if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
    else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
    else if (k.startsWith('Arrow')) key = k.slice(5);
    else if (['Enter', 'Tab', 'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown'].includes(k)) key = k;
    else if (k.length === 1) key = k.toUpperCase();
    if (!key || !mods.length) return '';
    return [...mods, key].join('+');
  }
  const keyCaps = (acc) => (acc ? acc.split('+').map((k) => `<kbd>${esc(k === 'Control' ? 'Ctrl' : k)}</kbd>`).join('<span class="cap muted">+</span>') : '<span class="cap muted">지정 안 함</span>');

  function boardHtml(slots) {
    const r = 92;
    return `<div class="rs-board" aria-label="링 미리보기">
      <div class="rs-ring">
        <div class="rs-donut"></div>
        ${slots.map((slot, i) => {
          const a = (-90 + i * 45) * Math.PI / 180;
          const x = 130 + r * Math.cos(a);
          const y = 130 + r * Math.sin(a);
          const sI = RA.slotInfo(slot);
          const folder = slot && Array.isArray(slot.children);
          return `<button class="rs-bub ${i === R.sel ? 'on' : ''} ${slot ? '' : 'empty'}" style="left:${x}px;top:${y}px" data-slot="${i}" aria-label="${i + 1} ${esc(sI.name)}">
            ${icon(folder ? 'folder' : sI.icon, 's20')}${slot?.action === 'hold' && S.status?.holds ? `<span class="badge">${S.status.holds}</span>` : ''}</button>`;
        }).join('')}
        <div class="rs-center">${icon(R.path.length ? 'arrow-left' : 'circle-dot', 's16')}<span>${R.path.length ? '뒤로' : 'Esc'}</span></div>
        <div class="rs-gear">${icon('sliders-horizontal', 's14')}</div>
      </div>
      <div class="rs-hint">${R.path.length ? '폴더 안 버블이에요 · 가운데를 누르면 밖으로 나가요' : '버블을 고르고 오른쪽 목록에서 기능을 누르거나 끌어다 놓으세요'}</div>
    </div>`;
  }

  SCREENS_ring = async function (main, _arg, keepScroll) {
    const top = main.scrollTop;
    if (!keepScroll || !S.settings?.ring?.layouts) { await ringSave; S.settings = await api('/api/settings'); }
    const rc = ringCfg();
    if (R.lay >= rc.layouts.length) R.lay = 0;
    const lay = curLayout();
    const slots = editSlots();
    const sel = slots[R.sel];
    const sI = RA.slotInfo(sel);
    const meta = sel ? RA.list[sel.action] : null;
    const used = new Set();
    const walk = (arr) => (arr || []).forEach((x) => { if (x) { if (x.children) walk(x.children); else used.add(x.action); } });
    walk(lay.slots);
    const q = R.search.trim().toLowerCase();
    const HOTKEYS = [
      ['hotkey', '액션 링 열기'],
      ['hotkey_check', '선택한 글 바로 충돌 검사'],
      ['hotkey_ask', '파일 관리자에 묻기'],
      ['hotkey_dashboard', '대시보드 열기'],
    ];
    const seg = (key, opts) => `<div class="seg" role="group">${opts.map(([v, l]) => `<button data-set="${key}" data-val="${esc(String(v))}" class="${String(rc[key]) === String(v) ? 'on' : ''}">${l}</button>`).join('')}</div>`;
    main.innerHTML = `
      ${head('액션 링 설정', '자주 쓰는 기능을 커서 둘레에 놓아요. 버블을 고른 뒤 오른쪽 목록에서 기능을 누르거나 끌어다 놓으면 바로 바뀌고, 언제든 기본값으로 되돌릴 수 있어요',
        `<div class="row"><button class="btn primary sm" id="tryRing">${icon('circle-dot', 's16')}링 띄워 보기</button><button class="btn sm" id="resetRing">${icon('rotate-ccw', 's16')}기본값으로 되돌리기</button></div>`)}
      <section class="card rs-apps">
        <span class="label">적용할 앱</span>
        <div class="seg" role="tablist">${rc.layouts.map((l, i) => `<button role="tab" data-lay="${i}" class="${i === R.lay ? 'on' : ''}">${esc(l.name)}</button>`).join('')}</div>
        <button class="btn sm rs-add" id="addApp">${icon('plus', 's14')}앱 추가</button>
        <label class="check" style="margin-left:auto"><input type="checkbox" id="perApp" ${rc.per_app !== false ? 'checked' : ''}>쓰고 있는 앱에 맞는 배치 쓰기 (끄면 어디서나 같은 링)</label>
      </section>
      ${R.lay > 0 ? `<div class="rs-match cap sec">이 배치를 쓰는 앱(프로세스 이름): <b>${esc((lay.match || []).join(', ') || '없음')}</b>
        <button class="link-btn" id="editMatch">바꾸기</button><button class="link-btn" id="delApp" style="color:var(--danger)">이 배치 지우기</button></div>` : ''}
      <div class="rs-grid">
        <div class="stack">
          <section class="card">
            <div class="card-head"><h2>배치 · ${esc(lay.name)}${R.path.length ? ` › ${esc(RA.slotInfo(curLayout().slots[R.path[0]]).name)}` : ''}</h2><span class="cap muted" style="margin-left:auto">버블 8개 + 닫기 + 설정</span></div>
            <div class="rs-layout">
              ${boardHtml(slots)}
              <div class="rs-slots">
                ${slots.map((slot, i) => { const x = RA.slotInfo(slot); return `<button class="rs-slot ${i === R.sel ? 'on' : ''}" data-slot="${i}"><span class="k">${i + 1}</span><span class="grow ellipsis">${slot ? esc(x.name) : '<span class="muted">비어 있음</span>'}${slot && slot.children ? ' <span class="cap muted">· 폴더</span>' : ''}</span><span class="cap muted">${RA.positions[i]}</span></button>`; }).join('')}
                <div class="rs-slot fixed"><span class="k">0</span><span class="grow">액션 링 설정</span><span class="cap muted">오른쪽 위 · 고정</span></div>
                <div class="rs-slot fixed"><span class="k">Esc</span><span class="grow">닫기</span><span class="cap muted">가운데 · 고정</span></div>
              </div>
            </div>
            <div class="rs-editor">
              <div class="row"><h3>선택한 버블 · ${RA.positions[R.sel]}</h3><span class="tag" style="margin-left:auto">${R.sel + 1}</span></div>
              <div class="grid-eq" style="gap:12px;margin-top:10px">
                <div class="field"><label for="bName">버블 이름</label><input class="input" id="bName" value="${esc(sel ? sI.name : '')}" ${sel ? '' : 'disabled'} placeholder="${esc(sI.name)}"></div>
                <div class="field"><label for="bAction">실행할 기능</label><select class="input select" id="bAction" ${sel && sel.children ? 'disabled' : ''}>
                  <option value="">비어 있음</option>
                  ${RA.groups.map(([g, ids]) => `<optgroup label="${esc(g)}">${ids.map((id) => `<option value="${id}" ${sel && sel.action === id ? 'selected' : ''}>${esc(RA.list[id].name)}${RA.list[id].param ? '…' : ''}</option>`).join('')}</optgroup>`).join('')}
                </select></div>
              </div>
              ${meta && meta.param ? `<div class="field"><label for="bParam">${esc(meta.name)} 값</label><input class="input mono" id="bParam" value="${esc(sel[meta.param] || '')}" placeholder="${esc(meta.placeholder || '')}"></div>` : ''}
              <div class="row" style="flex-wrap:wrap;gap:10px">
                <span class="label">아이콘</span>
                ${[...new Set([meta?.icon || sI.icon, ...RA.iconChoices])].slice(0, 6).map((ic) => `<button class="rs-icon ${sel && (sel.icon || meta?.icon) === ic ? 'on' : ''}" data-icon="${ic}" ${sel ? '' : 'disabled'} aria-label="아이콘 ${ic}">${icon(ic, 's16')}</button>`).join('')}
                <label class="check" style="margin-left:auto"><input type="checkbox" id="bFolder" ${sel && sel.children ? 'checked' : ''} ${R.path.length ? 'disabled' : ''}>폴더로 만들기 (하위 버블 최대 8개)</label>
                ${sel && sel.children ? `<button class="btn sm" id="openFolder">${icon('folder-open', 's14')}폴더 안 편집</button>` : ''}
                ${R.path.length ? `<button class="btn sm" id="outFolder">${icon('arrow-left', 's14')}폴더 밖으로</button>` : ''}
                <button class="btn sm" id="clearSlot" ${sel ? '' : 'disabled'}>비우기</button>
              </div>
              <div class="hint" style="margin-top:8px">가운데 닫기 버튼과 설정 버튼은 어느 앱에서나 같은 자리에 있어요. 단축키만 바꿀 수 있어요</div>
            </div>
          </section>
          <section class="card">
            <div class="card-head"><h2>단축키</h2><span class="cap muted" style="margin-left:auto">Ctrl · Alt · Shift 중 하나 이상 + 다른 키 하나</span></div>
            ${HOTKEYS.map(([k, label]) => {
              const v = rc[k] || '';
              const failed = v && R.failed.includes(v);
              const capturing = R.capture === k;
              return `<div class="rs-hk ${failed ? 'warn' : ''}">
                <span class="grow">${label}</span>
                ${capturing ? `<span class="cap sec">새 단축키를 누르세요…</span><button class="btn sm" data-cancel="1">취소</button>`
                  : `${keyCaps(v)}<button class="btn sm" data-hk="${k}">${v ? '바꾸기' : '지정하기'}</button>${v && k === 'hotkey_dashboard' ? `<button class="btn sm ghost" data-hkclear="${k}">지우기</button>` : ''}`}
                ${failed ? `<div class="rs-hk-note">${icon('triangle-alert', 's14')}다른 프로그램이 이 단축키를 이미 쓰고 있어 등록하지 못했어요. 다른 조합으로 바꿔 주세요</div>` : ''}
              </div>`;
            }).join('')}
            <div class="card-body" style="padding-top:8px">
              <label class="check"><input type="checkbox" data-flag="hold_to_show" ${rc.hold_to_show ? 'checked' : ''}>단축키를 누르고 있는 동안만 링 보이기 · 떼면 커서 아래 버블 실행</label>
              <div class="notice info" style="margin-top:8px">${icon('info', 's16')}<span>마우스 버튼으로 열고 싶다면 마우스 설정 앱(예: Logi Options+)에서 원하는 버튼에 ‘키 입력 ${esc((rc.hotkey || 'Control+Alt+K').replace('Control', 'Ctrl').split('+').join(' + '))}’를 지정해 주세요</span></div>
            </div>
          </section>
        </div>
        <div class="stack">
          <section class="card">
            <div class="card-head"><h2>기능 목록</h2><span class="cap muted" style="margin-left:auto">누르면 고른 버블에 넣어요 · 끌어 놓아도 돼요</span></div>
            <div class="card-body">
              <label class="filter" style="width:100%;margin:0 0 12px">${icon('search', 's14')}<span class="sr">기능 찾기</span><input id="fnSearch" placeholder="기능 찾기" value="${esc(R.search)}"></label>
              ${RA.groups.map(([g, ids]) => {
                const shown = ids.filter((id) => !q || RA.list[id].name.toLowerCase().includes(q) || RA.list[id].desc.includes(q));
                if (!shown.length) return '';
                return `<div class="cap muted" style="margin:10px 0 6px">${esc(g)}</div><div class="rs-fns">${shown.map((id) => `
                  <button class="rs-fn ${used.has(id) ? 'used' : ''}" draggable="true" data-fn="${id}" title="${esc(RA.list[id].desc)}">
                    ${used.has(id) ? icon('check', 's14') : icon('grip-vertical', 's14')}<span class="ellipsis">${esc(RA.list[id].name)}</span></button>`).join('')}</div>`;
              }).join('')}
            </div>
          </section>
          <section class="card pad">
            <h2 class="title">보이는 방식</h2>
            <div class="rs-row"><span>크기</span>${seg('size', [['작게', '작게'], ['보통', '보통'], ['크게', '크게']])}</div>
            <div class="rs-row"><span>나타나는 곳</span>${seg('position', [['cursor', '커서 위치'], ['center', '화면 가운데']])}</div>
            <div class="rs-row"><span>버블 이름</span>${seg('labels', [['hover', '올렸을 때'], ['always', '항상'], ['never', '숨기기']])}</div>
            <div class="rs-row"><label for="shade">배경 진하기</label><input type="range" id="shade" min="0" max="0.6" step="0.05" value="${Number(rc.shade) || 0}" style="flex:1;accent-color:var(--accent)"></div>
          </section>
          <section class="card pad">
            <h2 class="title">동작</h2>
            ${[['number_keys', '숫자 키 1–8로 바로 실행 · 0은 설정'], ['close_on_blur', '바깥을 누르면 닫기'], ['show_pii_count', '보내기 전에 가릴 개인정보 건수 보여주기'], ['result_near_cursor', '실행 뒤 결과 카드를 커서 옆에 띄우기']]
              .map(([k, l]) => `<label class="check rs-flag"><span class="grow">${l}</span><input type="checkbox" data-flag="${k}" ${rc[k] !== false ? 'checked' : ''}></label>`).join('')}
          </section>
        </div>
      </div>`;
    if (keepScroll) main.scrollTop = top;
    bindRing(main);
  };

  function setSlot(i, slot) {
    const slots = editSlots();
    slots[i] = slot;
    saveRing();
    SCREENS.ring($('#main'), null, true);
  }

  function assignFn(i, id) {
    const slots = editSlots();
    const cur = slots[i];
    if (cur && cur.children) return toast('폴더 버블이에요. 폴더 안 편집에서 넣어 주세요');
    setSlot(i, { action: id, name: null, icon: null });
  }

  function bindRing(main) {
    const rc = ringCfg();
    $('#tryRing').addEventListener('click', () => (native ? native.showRing() : toast('앱에서만 링을 띄울 수 있어요')));
    $('#resetRing').addEventListener('click', async () => {
      if (!confirm('액션 링 설정을 모두 기본값으로 되돌릴까요? (배치·단축키·보이는 방식)')) return;
      S.settings.ring = await api('/api/ring/defaults');
      R.lay = 0; R.sel = 0; R.path = [];
      await applyHotkeys();
      toast('기본값으로 되돌렸어요');
    });
    $$('[data-lay]', main).forEach((b) => b.addEventListener('click', () => { R.lay = +b.dataset.lay; R.sel = 0; R.path = []; SCREENS.ring(main, null, true); }));
    $('#addApp').addEventListener('click', () => {
      const name = prompt('배치 이름 (예: 메모장)');
      if (!name) return;
      const match = prompt('이 배치를 쓸 앱의 프로세스 이름을 쉼표로 적어 주세요 (예: notepad, Code)', '');
      rc.layouts.push({ id: `custom-${Date.now()}`, name: name.trim(), match: (match || '').split(',').map((x) => x.trim()).filter(Boolean), slots: JSON.parse(JSON.stringify(rc.layouts[0].slots)) });
      R.lay = rc.layouts.length - 1; R.sel = 0; R.path = [];
      saveRing('배치를 추가했어요');
      SCREENS.ring(main, null, true);
    });
    $('#editMatch')?.addEventListener('click', () => {
      const lay = curLayout();
      const m = prompt('프로세스 이름을 쉼표로 적어 주세요 (작업 관리자의 "세부 정보" 이름에서 .exe 를 뺀 것)', (lay.match || []).join(', '));
      if (m === null) return;
      lay.match = m.split(',').map((x) => x.trim()).filter(Boolean);
      saveRing('저장했어요');
      SCREENS.ring(main, null, true);
    });
    $('#delApp')?.addEventListener('click', () => {
      if (!confirm(`‘${curLayout().name}’ 배치를 지울까요?`)) return;
      rc.layouts.splice(R.lay, 1); R.lay = 0; R.sel = 0; R.path = [];
      saveRing('배치를 지웠어요');
      SCREENS.ring(main, null, true);
    });
    $('#perApp').addEventListener('change', (e) => { rc.per_app = e.target.checked; saveRing(); });
    $$('[data-slot]', main).forEach((b) => {
      b.addEventListener('click', () => { R.sel = +b.dataset.slot; SCREENS.ring(main, null, true); });
      b.addEventListener('dragover', (e) => { e.preventDefault(); b.classList.add('drop'); });
      b.addEventListener('dragleave', () => b.classList.remove('drop'));
      b.addEventListener('drop', (e) => { e.preventDefault(); const id = e.dataTransfer.getData('text/desk-fn'); if (id) { R.sel = +b.dataset.slot; assignFn(R.sel, id); } });
    });
    $$('[data-fn]', main).forEach((b) => {
      b.addEventListener('click', () => assignFn(R.sel, b.dataset.fn));
      b.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/desk-fn', b.dataset.fn); e.dataTransfer.effectAllowed = 'copy'; });
    });
    const slots = editSlots();
    const sel = slots[R.sel];
    $('#bName')?.addEventListener('change', (e) => { if (sel) { sel.name = e.target.value.trim() || null; saveRing(); SCREENS.ring(main, null, true); } });
    $('#bAction')?.addEventListener('change', (e) => { const v = e.target.value; setSlot(R.sel, v ? { action: v, name: sel?.name || null, icon: null } : null); });
    $('#bParam')?.addEventListener('change', (e) => { const m = RA.list[sel.action]; sel[m.param] = e.target.value.trim(); saveRing('저장했어요'); });
    $$('[data-icon]', main).forEach((b) => b.addEventListener('click', () => { if (sel) { sel.icon = b.dataset.icon; saveRing(); SCREENS.ring(main, null, true); } }));
    $('#bFolder')?.addEventListener('change', (e) => {
      if (e.target.checked) setSlot(R.sel, { action: 'folder', name: sel ? RA.slotInfo(sel).name : '폴더', icon: 'folder', children: sel && !sel.children ? [sel] : [] });
      else setSlot(R.sel, sel && sel.children && sel.children[0] ? sel.children[0] : null);
    });
    $('#openFolder')?.addEventListener('click', () => { R.path = [R.sel]; R.sel = 0; SCREENS.ring(main, null, true); });
    $('#outFolder')?.addEventListener('click', () => { R.sel = R.path[0]; R.path = []; SCREENS.ring(main, null, true); });
    $('.rs-center')?.addEventListener('click', () => { if (R.path.length) { R.sel = R.path[0]; R.path = []; SCREENS.ring(main, null, true); } });
    $('#clearSlot')?.addEventListener('click', () => setSlot(R.sel, null));
    $('#fnSearch').addEventListener('input', (e) => { R.search = e.target.value; clearTimeout(previewTimer); previewTimer = setTimeout(() => SCREENS.ring(main, null, true).then(() => { const x = $('#fnSearch'); x.focus(); x.setSelectionRange(x.value.length, x.value.length); }), 200); });
    $$('[data-set]', main).forEach((b) => b.addEventListener('click', () => { rc[b.dataset.set] = b.dataset.val; saveRing(); SCREENS.ring(main, null, true); }));
    $('#shade').addEventListener('change', (e) => { rc.shade = Number(e.target.value); saveRing(); });
    $$('[data-flag]', main).forEach((c) => c.addEventListener('change', () => { rc[c.dataset.flag] = c.checked; saveRing(); }));
    $$('[data-hk]', main).forEach((b) => b.addEventListener('click', () => { R.capture = b.dataset.hk; SCREENS.ring(main, null, true); }));
    $$('[data-hkclear]', main).forEach((b) => b.addEventListener('click', () => { rc[b.dataset.hkclear] = ''; applyHotkeys(); }));
    $$('[data-cancel]', main).forEach((b) => b.addEventListener('click', () => { R.capture = null; SCREENS.ring(main, null, true); }));
  }

  // 단축키 바꾸기: 다음에 누른 조합을 받는다
  document.addEventListener('keydown', (e) => {
    if (!R.capture || route().name !== 'ring') return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') { R.capture = null; SCREENS.ring($('#main'), null, true); return; }
    const acc = accelFromEvent(e);
    if (acc === null) return;
    if (!acc) return toast('Ctrl · Alt · Shift 중 하나 이상과 다른 키 하나를 같이 눌러 주세요');
    const rc = ringCfg();
    const dup = ['hotkey', 'hotkey_check', 'hotkey_ask', 'hotkey_dashboard'].find((k) => k !== R.capture && rc[k] === acc);
    if (dup) return toast('다른 기능이 이미 쓰는 단축키예요');
    rc[R.capture] = acc;
    R.capture = null;
    applyHotkeys().then(() => toast(R.failed.includes(acc) ? '다른 프로그램이 쓰고 있어 등록하지 못했어요' : `${esc(acc)} 로 바꿨어요`));
  }, true);

  /* ───────── 설정 ───────── */
  SCREENS_settings = async function (main) {
    const s = S.settings = await api('/api/settings');
    const st = S.status || {};
    const ks = native ? await native.keyStatus() : { saved: false, env: st.model?.key };
    const ix = st.index || {};
    const keyNote = ks.saved ? '저장됨 · 바꾸려면 새로 입력' : (ks.env || st.model?.key) ? '.env 의 키를 쓰는 중 · 바꾸려면 새로 입력' : 'Qwen API 키를 넣어 주세요';
    main.innerHTML = `${head('설정', '판정 모델, 검색, 마스킹')}
      <div class="grid-eq">
        <section class="card pad">
          <h2 class="title">판정 모델 (Qwen API)</h2>
          <div class="field"><label for="base">주소 (OpenAI 호환)</label><textarea class="input mono" id="base" rows="2">${esc(s.qwen_base_url || '')}</textarea></div>
          <div class="field"><label for="model">모델 이름</label><input class="input mono" id="model" value="${esc(s.qwen_model || '')}"></div>
          <div class="field" style="margin-bottom:4px"><label for="key">API 키</label><input class="input" id="key" type="password" autocomplete="off" placeholder="${esc(keyNote)}"></div>
          <div class="hint">${ks.secure === false ? '이 PC에서는 암호화 저장소를 쓸 수 없어 이 실행 동안 메모리에만 둬요' : 'OS 암호화 저장소에만 둬요 · 설정 파일에는 쓰지 않아요'}</div>
          <div class="row" style="margin:14px 0"><span class="cap muted">상태</span><span class="chip ${st.model?.ready ? 'ok' : 'warn'}">${st.model?.ready ? '연결 준비됨' : '키 없음'}</span><span class="cap muted">응답 형식 ${esc(s.qwen_response_mode || 'json_schema')}</span></div>
          <button class="btn primary" id="saveModel">저장</button>
        </section>
        <div class="stack">
          <section class="card pad">
            <h2 class="title">마스킹</h2>
            <span class="chip">${icon('shield-check', 's14')}${esc(st.masking?.engine || '로컬 규칙')}${st.masking?.loading ? ' · 불러오는 중' : ''}</span>
            <div class="hint" style="margin:6px 0 12px">내 PC 안에서는 원문을 쓰고, Qwen·외부 AI로 보내기 직전에만 가려요${st.masking?.error ? ` · ${esc(st.masking.error)}` : ''}</div>
            <div class="field"><label for="mdir">마스킹 모델 폴더</label><input class="input mono" id="mdir" value="${esc(s.mask_model_dir || '')}"></div>
            <label class="check" style="margin-bottom:10px"><input type="checkbox" id="menabled" ${s.mask_model_enabled !== false ? 'checked' : ''}>마스킹 모델 쓰기 (끄면 정형 규칙만)</label>
            <button class="btn" id="saveMask">저장</button>
          </section>
          <section class="card pad">
            <h2 class="title">검색</h2>
            ${idxChip()}
            <div class="hint" style="margin:6px 0 12px">${esc(ix.message || '')}</div>
            <div class="field"><label for="rb">검색 방식</label><select class="select input" id="rb">
              ${[['auto', 'AutoRAG (실패하면 로컬)'], ['local', '로컬 검색만']].map(([v, l]) => `<option value="${v}" ${s.retrieval_backend === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
            <div class="field"><label for="acmd">AutoRAG CLI</label><input class="input mono" id="acmd" value="${esc(s.autorag_cmd || '')}"></div>
            <div class="row"><button class="btn" id="saveSearch">저장</button><button class="btn" id="reindex">${icon('refresh-cw', 's16')}다시 색인</button></div>
          </section>
          <section class="card pad">
            <h2 class="title">데이터</h2>
            <div class="cap muted">데이터 폴더</div>
            <div class="mono small" style="margin:2px 0 12px">${esc(st.data_dir || '')}</div>
            <button class="btn" id="seed">${icon('plus', 's16')}예시 자료 넣기</button>
          </section>
        </div>
      </div>`;
    $('#saveModel').addEventListener('click', async () => {
      S.settings = await api('/api/settings', { qwen_base_url: $('#base').value.trim(), qwen_model: $('#model').value.trim() });
      const k = $('#key').value.trim();
      if (k) { if (native) await native.setKey(k); else await api('/api/runtime-key', { key: k }); }
      toast('저장했어요');
      await refreshStatus();
      SCREENS.settings(main);
    });
    $('#saveMask').addEventListener('click', async () => {
      S.settings = await api('/api/settings', { mask_model_dir: $('#mdir').value.trim(), mask_model_enabled: $('#menabled').checked });
      toast('저장했어요 · 마스킹 모델을 다시 불러와요');
      setTimeout(async () => { await refreshStatus(); if (route().name === 'settings') SCREENS.settings(main); }, 6000);
    });
    $('#saveSearch').addEventListener('click', async () => {
      S.settings = await api('/api/settings', { retrieval_backend: $('#rb').value, autorag_cmd: $('#acmd').value.trim() });
      toast('저장했어요 · 검색을 다시 준비해요');
    });
    $('#reindex').addEventListener('click', async () => { await api('/api/reindex', {}); toast('다시 색인했어요'); await refreshStatus(); SCREENS.settings(main); });
    $('#seed').addEventListener('click', async () => {
      $('#seed').disabled = true;
      const r = await api('/api/seed', {});
      toast(`예시 자료 ${r.count}개를 넣었어요 (새 판 ${r.ok}, 동일본 ${r.duplicate})`);
      await refreshStatus();
      renderNav('settings');
      SCREENS.settings(main);
    });
  };

  const SCREENS = {
    check: (...a) => SCREENS_check(...a),
    files: (...a) => SCREENS_files(...a),
    docs: (...a) => SCREENS_docs(...a),
    doc: (...a) => SCREENS_doc(...a),
    holds: (...a) => SCREENS_holds(...a),
    share: (...a) => SCREENS_share(...a),
    ring: (...a) => SCREENS_ring(...a),
    settings: (...a) => SCREENS_settings(...a),
  };

  /* ───────── 시작 ───────── */
  window.addEventListener('hashchange', render);
  if (native) {
    native.onOpen(async (p) => {
      if (p?.route) location.hash = p.route;
      if (p?.organize) { location.hash = 'files'; setTimeout(() => { if (S.folder) organizeFolder(); else toast('정리할 폴더를 먼저 골라 주세요'); }, 900); }
      if (p?.preview) {
        const path = String(p.preview).trim().replace(/^"|"$/g, '');
        api(`/api/files/preview?path=${encodeURIComponent(path)}`).then((pv) => { S.preview = pv; S.sel = path; location.hash = 'files'; render(); })
          .catch(() => toast('고른 글이 연결한 폴더 안 파일 경로가 아니에요'));
      }
      if (p?.check) { S.check = p.check; S.draft = p.check.draft || ''; location.hash = 'check'; render(); }
      if (p?.job) {
        const j = await api(`/api/jobs/${p.job}`, {}).catch(() => null);
        if (j?.result) { S.check = j.result; S.draft = j.result.draft || ''; location.hash = 'check'; render(); }
      }
      if (p?.draft) { S.check = null; S.draft = p.draft; location.hash = 'check'; render(); }
      if (p?.ask) { S.ask = null; location.hash = 'files'; render().then(() => { const q = $('#q'); if (q) { q.value = p.ask; $('#askGo').click(); } }); }
    });
  }
  setInterval(async () => { await refreshStatus(); const r = route(); if (!document.activeElement || document.activeElement === document.body) renderNav(r.name); }, 15000);
  render();
})();
