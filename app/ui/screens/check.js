// DeskAssistant 메인 창 · 초안 검사
// 흐름: 앱 > 검열 > Qwen. 이 화면은 원문을 보여 주고, Qwen 에 나간 글(가명)은 따로 표시한다.
(function () {
  const { api, esc, icon, md, ago, sec, markReals, toast, openPath, KIND, KIND_TITLE, DEGRADED, native } = window.Desk;
  const { S, SCREENS, $, refreshStatus, renderNav, clamp, idxChip, head, $$, draftPairs, route, bindOpen, bindDrop } = window.App;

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

  SCREENS.check = async function (main) {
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
      ta.addEventListener('input', () => { S.draft = ta.value; clearTimeout(S.previewTimer); S.previewTimer = setTimeout(updateMaskLine, 350); });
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

  Object.assign(window.App, { runCheck });
})();
