// 액션 링 · Figma [v5] "단축키 액션 링 — 기능 고르기 / 검사 결과" + 액션 링 설정(앱별 배치) 기준
// 고른 글은 내 PC 안의 원문이다. Qwen·클립보드로 나가는 글만 보내기 직전에 가린다.
(function () {
  const { api, esc, icon, md, sec, toast, copy, openPath, KIND, DEGRADED, native } = window.Desk;
  const root = document.getElementById('root');
  const A = window.DESK_ACTIONS;
  const SIZE = { 작게: 0.86, 보통: 1, 크게: 1.16 };
  const ST = { text: '', x: 0, y: 0, w: 1280, h: 800, focus: 0, settings: null, pii: null, holds: 0, mode: 'ring', job: null, proc: '', layout: null, slots: [], stack: [], hovered: -1 };

  const close = () => (native ? native.closeRing() : null);
  const toMain = (payload) => (native ? native.showMain(payload) : null);
  const info = (slot) => A.slotInfo(slot);
  const curSlots = () => (ST.stack.length ? ST.stack[ST.stack.length - 1].children : ST.slots);

  // 앞 창의 프로세스 이름으로 앱별 배치를 고른다 (설정에서 끄면 늘 기본 배치)
  function pickLayout() {
    const r = ST.settings?.ring || {};
    const layouts = r.layouts || [];
    const proc = (ST.proc || '').toLowerCase();
    let lay = layouts[0];
    if (r.per_app !== false && proc) {
      const hit = layouts.slice(1).find((l) => (l.match || []).some((m) => m && proc === String(m).toLowerCase()));
      if (hit) lay = hit;
    }
    ST.layout = lay || { id: 'default', name: '기본', slots: [] };
    ST.slots = (ST.layout.slots || []).slice(0, 8);
    while (ST.slots.length < 8) ST.slots.push(null);
    ST.stack = [];
  }

  function placeRing() {
    const r = ST.settings?.ring || {};
    if (r.position === 'center') return { x: ST.w / 2, y: ST.h / 2 - 40 };
    return { x: Math.min(Math.max(ST.x, 170), ST.w - 170), y: Math.min(Math.max(ST.y, 170), ST.h - 230) };
  }

  function renderRing() {
    ST.mode = 'ring';
    const ring = ST.settings?.ring || {};
    const { x, y } = placeRing();
    const scale = SIZE[ring.size] || 1;
    const labels = ring.labels || 'hover';
    const slots = curSlots();
    const r = 106;
    const f = info(slots[ST.focus]);
    const piiN = ST.pii?.count || 0;
    const shade = Math.max(0, Math.min(0.7, Number(ring.shade) || 0));
    document.getElementById('shade').style.background = `rgba(21,23,28,${shade})`;
    const inFolder = ST.stack.length > 0;
    const barLeft = ST.text
      ? `${icon('lock', 's14')}<span>고른 글 ${ST.text.length}자${ring.show_pii_count !== false ? ` · 개인정보 ${piiN}건은 가명으로 바꿔 보내요` : ''}</span>`
      : `${icon('info', 's14')}<span>고른 글이 없어요 · 아래 칸에 붙여 넣어도 돼요</span>`;
    const keysHint = ring.number_keys !== false ? '1–8 바로 실행 · 0 설정 · ' : '';
    const layName = inFolder ? ST.stack[ST.stack.length - 1].name : (ST.layout && ST.layout.id !== 'default' ? `${ST.layout.name} 배치` : '');
    root.innerHTML = `
      <div class="ring labels-${labels}" style="left:${x}px;top:${y}px;transform:translate(-50%,-50%) scale(${scale})" role="menu" aria-label="액션 링">
        <div class="donut"></div>
        ${slots.map((slot, i) => {
          const a = (-90 + i * 45) * Math.PI / 180;
          const bx = 150 + r * Math.cos(a);
          const by = 150 + r * Math.sin(a);
          if (!slot) return `<span class="bub" style="left:${bx}px;top:${by}px;opacity:.3;cursor:default" aria-hidden="true"></span>`;
          const sI = info(slot);
          const folder = Array.isArray(slot.children);
          return `<button class="bub ${i === ST.focus ? 'on' : ''}" style="left:${bx}px;top:${by}px" data-i="${i}" role="menuitem" aria-label="${i + 1} ${esc(sI.name)}">
            ${icon(folder ? 'folder' : sI.icon)}${slot.action === 'hold' && ST.holds ? `<span class="badge">${ST.holds}</span>` : ''}<span class="nm">${esc(sI.name)}</span></button>`;
        }).join('')}
        <button class="center" id="esc" aria-label="${inFolder ? '뒤로' : '닫기 (Esc)'}">${icon(inFolder ? 'arrow-left' : 'circle-dot', 's16')}${inFolder ? '뒤로' : 'Esc'}</button>
        <button class="gear" id="gear" aria-label="액션 링 설정 (0)">${icon('sliders-horizontal', 's16')}</button>
      </div>
      <div class="tip" style="left:${x}px;top:${y + 162 * scale}px"><span class="n">${ST.focus + 1}</span><b>${esc(f.name)}</b><span class="d">${esc(f.desc)}</span></div>
      ${ST.text ? '' : `<div class="paste" style="left:${x}px;top:${y + 210 * scale}px"><label class="sr" for="pasteBox">검사할 글</label><textarea id="pasteBox" placeholder="여기에 붙여 넣고 번호(1–8)를 고르세요"></textarea></div>`}
      <div class="ringbar">${barLeft}<span class="sep">|</span><span class="k">${keysHint}Esc 닫기${layName ? ` · ${esc(layName)}` : ''}</span></div>`;
    root.querySelectorAll('.bub[data-i]').forEach((el) => {
      el.addEventListener('mouseenter', () => { ST.focus = +el.dataset.i; ST.hovered = ST.focus; updateTip(); });
      el.addEventListener('mouseleave', () => { ST.hovered = -1; });
      el.addEventListener('click', () => runSlot(+el.dataset.i));
    });
    document.getElementById('esc').addEventListener('click', () => { if (inFolder) { ST.stack.pop(); ST.focus = 0; renderRing(); } else close(); });
    document.getElementById('gear').addEventListener('click', () => toMain({ route: 'ring' }));
    const pb = document.getElementById('pasteBox');
    if (pb) {
      pb.addEventListener('input', () => { ST.text = pb.value.trim(); });
      setTimeout(() => pb.focus(), 30);
    } else {
      root.querySelector('.bub.on')?.focus();
    }
  }

  function updateTip() {
    const f = info(curSlots()[ST.focus]);
    root.querySelectorAll('.bub[data-i]').forEach((el) => el.classList.toggle('on', +el.dataset.i === ST.focus));
    const tip = root.querySelector('.tip');
    if (tip) tip.innerHTML = `<span class="n">${ST.focus + 1}</span><b>${esc(f.name)}</b><span class="d">${esc(f.desc)}</span>`;
  }

  function runSlot(i) {
    const slot = curSlots()[i];
    if (!slot) return;
    if (Array.isArray(slot.children)) {
      const kids = slot.children.slice(0, 8);
      while (kids.length < 8) kids.push(null);
      ST.stack.push({ name: info(slot).name, children: kids });
      ST.focus = 0;
      return renderRing();
    }
    run(slot.action, slot);
  }

  /* ───────── 결과 카드 ───────── */
  function pop(title, ic, body, foot) {
    ST.mode = 'pop';
    const near = ST.settings?.ring?.result_near_cursor !== false;
    const left = near ? Math.min(Math.max(ST.x + 24, 16), ST.w - 428) : Math.max(16, ST.w / 2 - 206);
    const top = near ? Math.min(Math.max(ST.y - 180, 16), Math.max(16, ST.h - 560)) : Math.max(16, ST.h / 2 - 280);
    const maxH = Math.max(260, ST.h - top - 84);
    root.innerHTML = `<section class="pop" style="left:${left}px;top:${top}px;max-height:${maxH}px" role="dialog" aria-label="${esc(title)}">
      <div class="pop-h">${icon(ic, 's16')}<h2>${esc(title)}</h2><button class="x" id="x" aria-label="닫기">${icon('x', 's16')}</button></div>
      <div class="pop-b" id="popBody">${body}</div>
      ${foot ? `<div class="pop-f">${foot}</div>` : ''}
    </section>
    <div class="ringbar">${icon('lock', 's14')}<span>내 PC 밖으로 나가는 글은 보내기 직전에 가려요</span><span class="sep">|</span><span class="k">Esc 닫기</span></div>`;
    document.getElementById('x').addEventListener('click', close);
    root.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => openPath(b.dataset.open)));
  }

  const loading = (msg) => `<div class="row sec small">${icon('loader-circle', 's16 spin')}<span>${esc(msg)}</span></div>`;

  function checkCards(res) {
    const st = Object.fromEntries((res.steps || []).map((s) => [s.key, s]));
    const r = st.retrieve || {};
    const m = st.mask || {};
    const f = st.final || {};
    const j = st.judge || {};
    const eng = `<div class="eng">
      <span>${icon('search', 's14')}${esc((r.engine || 'AutoRAG').replace(/ 검색$/, ''))} 검색 ${r.searches || 0}회</span>
      <span>${icon('lock', 's14')}가명 ${m.count || 0}건 · 보내기 전 검사 ${esc(f.verdict || '-')}</span>
      <span>${icon('cloud', 's14')}${esc(res.model || 'qwen')} ${j.attempts || 0}회 · ${sec(j.http_ms || res.ms)}</span>
    </div>`;
    if (res.status === 'BLOCKED') return eng + `<div class="notice danger">${icon('lock', 's16')}<span>가린 뒤에도 남는 금지 표식이 있어 보내지 않았어요</span></div>`;
    const items = (res.items || []).slice(0, 3).map((it, i) => {
      const ev = (it.evidence || [])[0];
      const h = (it.history || [])[0] || it.change_context;
      let inner = '';
      if (ev && it.kind !== 'NO_EVIDENCE') {
        if (h?.previous_rule && it.kind !== 'NORMAL') inner += `<div class="m strike" style="margin-top:8px">${esc(h.previous_rule)}</div>`;
        else if (it.kind === 'CONFLICT') inner += `<span class="chip" style="margin-top:8px">새로 생긴 기준</span>`;
        const q = String(ev.quoted_span || '');
        inner += `<div class="new">${esc(q.length > 180 ? `${q.slice(0, 180)}…` : q)}</div>`;
        if (h) inner += `<div class="m">${md(h.effective_date || ev.date)} 변경 · ${esc(h.reason || '이유는 기록에 없어요')}</div>`;
        inner += `<div class="cite"><button class="link-btn" data-open="${esc(ev.original || ev.file || '')}">[${i + 1}] ${esc(ev.title)} · ${esc(ev.version || '')}${ev.para ? ` · ${ev.para}번째 문단` : ''} · 원본 열기 ${icon('external-link', 's14')}</button></div>`;
      } else {
        inner += `<div class="m" style="margin-top:6px">${esc(it.degraded_reason ? (DEGRADED[it.degraded_reason] || '') : '기록에 없는 내용이라 판정하지 않았어요')}</div>`;
      }
      return `<div class="mini"><div class="t"><span class="verdict v-${it.kind}">${i + 1} · ${esc(KIND[it.kind] || it.kind)}</span><span>${esc(it.claim)}</span></div>${inner}</div>`;
    }).join('');
    const more = (res.items || []).length > 3 ? `<div class="m" style="margin-bottom:8px">나머지 ${(res.items.length - 3)}건은 대시보드에서 볼 수 있어요</div>` : '';
    const allPairs = (res.sent_pairs || []).filter((p) => !p.hold);
    const pairs = allPairs.filter((p) => (res.draft || '').includes(p.real)).slice(0, 4);
    const others = allPairs.length - allPairs.filter((p) => (res.draft || '').includes(p.real)).length;
    const sent = `<div class="sent">${icon('lock', 's14')}<span>AI에게는 가명으로 보냈어요</span>${pairs.length ? pairs.map((p) => `<span>${esc(p.real)} ${icon('arrow-right', 's14')} <span class="tok">${esc(p.token)}</span></span>`).join('') : '<span class="muted">고른 글에는 가린 정보 없음</span>'}${others ? `<span class="muted">· 근거 조각 ${others}건</span>` : ''}</div>`;
    return eng + (items || '<div class="empty">판정할 문장이 없어요</div>') + more + sent;
  }

  async function runCheck() {
    pop('규칙 충돌 검사', 'shield-check', loading('AutoRAG로 근거를 찾고, 보내기 직전에 가린 뒤 Qwen이 판정하는 중이에요'));
    const job = await api('/api/check', { draft: ST.text, mode: 'claims', origin: 'ring', async: true });
    ST.job = job.id;
    let j;
    for (;;) {
      await new Promise((r) => setTimeout(r, 600));
      if (ST.job !== job.id) return;
      j = await api(`/api/jobs/${job.id}`);
      if (j.status !== 'running') break;
    }
    await api(`/api/jobs/${job.id}`, {}); // 봤음 표시 (알림 안 띄움)
    if (j.status !== 'done') return pop('규칙 충돌 검사', 'shield-check', `<div class="notice danger">${icon('circle-alert', 's16')}<span>${esc(j.error || '검사하지 못했어요')}</span></div>`);
    const res = j.result;
    pop('규칙 충돌 검사', 'shield-check', checkCards(res),
      `<button class="btn" id="copyRes">${icon('copy', 's16')}결과 복사</button><button class="btn primary" id="toMain">대시보드에서 자세히</button>`);
    document.getElementById('copyRes').addEventListener('click', async () => {
      const lines = (res.items || []).map((it, i) => `[${i + 1}] ${KIND[it.kind] || it.kind} · ${it.claim}${it.evidence?.[0] ? `\n  근거: ${it.evidence[0].title} — ${it.evidence[0].quoted_span}` : ''}`);
      await copy(lines.join('\n'));
      toast('결과를 복사했어요');
    });
    document.getElementById('toMain').addEventListener('click', () => toMain({ job: job.id }));
  }

  async function runRelated(kind, customTitle) {
    const isHist = kind === 'history';
    const title = customTitle || (isHist ? '변경 이력' : '연관 문서 찾기');
    pop(title, isHist ? 'history' : 'file-search', loading('내 PC 안에서 찾는 중이에요 (밖으로 보내지 않아요)'));
    const r = await api(isHist ? '/api/history' : '/api/related', { text: ST.text, top_k: 5 });
    const body = (r.items || []).map((it) => `<div class="mini">
      <div class="t"><span class="grow">${esc(it.title)}</span><span class="m">${md(it.date)} · ${esc(it.version || '')}</span></div>
      <div class="m" style="margin-top:6px;color:var(--text-secondary)">${esc(it.quote)}</div>
      ${(it.history || []).slice(0, 2).map((h) => `<div class="m" style="margin-top:6px"><span class="strike">${esc(h.previous_rule || '—')}</span> → <b style="color:var(--text-primary)">${esc(h.new_rule || '')}</b> · ${md(h.effective_date)}${h.reason ? ` · ${esc(h.reason)}` : ''}</div>`).join('')}
      <div style="margin-top:6px"><button class="link-btn" data-open="${esc(it.original || it.file || '')}">원본 열기 ${icon('external-link', 's14')}</button></div>
    </div>`).join('') || '<div class="empty">찾은 문서가 없어요</div>';
    pop(title, isHist ? 'history' : 'file-search', `<div class="eng"><span>${icon('search', 's14')}${r.backend === 'autorag' ? 'AutoRAG' : '로컬 검색'} · ${sec(r.ms)}</span><span>${icon('lock', 's14')}내 PC 안에서만</span></div>${body}`,
      `<button class="btn primary" id="toDocs">문서함 열기</button>`);
    document.getElementById('toDocs').addEventListener('click', () => toMain({ route: 'docs' }));
  }

  function runRule() {
    pop('한 줄 규칙 저장', 'pencil', `<label class="label" for="ruleText">규칙 한 줄</label>
      <textarea class="input" id="ruleText" rows="3" style="margin-top:6px">${esc(ST.text)}</textarea>
      <div class="hint" style="margin-top:6px">내 PC의 rules 폴더에 원문으로 저장되고, 몇 초 안에 AutoRAG 색인에 들어가요</div>`,
    `<button class="btn primary" id="saveRule">저장</button>`);
    const ta = document.getElementById('ruleText');
    ta.focus();
    document.getElementById('saveRule').addEventListener('click', async () => {
      const t = ta.value.trim();
      if (!t) return toast('규칙을 적어 주세요');
      await api('/api/rules', { text: t });
      pop('한 줄 규칙 저장', 'pencil', `<div class="notice info">${icon('circle-check', 's16')}<span>저장했어요. 다음 검사부터 반영돼요</span></div><div class="quote-box" style="margin-top:10px">${esc(t)}</div>`);
    });
  }

  async function runPseudoCopy() {
    pop('가명으로 복사', 'copy', loading('보내기 직전에 가리는 중이에요'));
    const r = await api('/api/mask', { text: ST.text, source: '가명으로 복사' });
    if (!r.check?.ok) {
      return pop('가명으로 복사', 'copy', `<div class="notice danger">${icon('lock', 's16')}<span>보내기 전 검사에 걸려 복사하지 않았어요 · ${esc((r.check?.problems || []).join(', '))}</span></div>`);
    }
    await copy(r.masked);
    const pairs = (r.spans || []).slice(0, 6);
    pop('가명으로 복사', 'copy', `<div class="notice info">${icon('circle-check', 's16')}<span>가명으로 바꿔 클립보드에 복사했어요. 외부 AI에 그대로 붙여 넣어도 돼요</span></div>
      <div class="quote-box" style="margin:10px 0">${esc(r.masked)}</div>
      <div class="sent">${pairs.map((p) => `<span>${esc(p.real)} ${icon('arrow-right', 's14')} <span class="tok">${esc(p.token)}</span></span>`).join('') || '<span class="muted">가린 정보 없음</span>'}</div>
      ${r.holds?.length ? `<div class="m" style="margin-top:8px">애매한 ${r.holds.length}건은 보류 가명으로 가렸어요 · 보류함에서 정할 수 있어요</div>` : ''}`);
  }

  async function runShare() {
    pop('AI 공유', 'share-2', loading('가명 요약을 만드는 중이에요'));
    const s = await api('/api/share/summary');
    if (s.check?.ok) await copy(s.text);
    pop('AI 공유', 'share-2', `${s.check?.ok ? `<div class="notice info">${icon('circle-check', 's16')}<span>가명 요약을 복사했어요 · 최신 기준 ${s.items}개 · ${s.chars}자</span></div>` : `<div class="notice danger">${icon('lock', 's16')}<span>보내기 전 검사에 걸려 복사하지 않았어요</span></div>`}
      <div class="quote-box" style="margin-top:10px;max-height:260px;overflow:auto;white-space:pre-wrap">${esc(s.text)}</div>`,
    `<button class="btn primary" id="toShare">AI 공유 열기</button>`);
    document.getElementById('toShare').addEventListener('click', () => toMain({ route: 'share' }));
  }

  async function runAsk() {
    pop('내 문서에 묻기', 'folder-search', `<label class="sr" for="askQ">질문</label><div class="row"><input class="input" id="askQ" value="${esc(ST.text)}" placeholder="무엇이 궁금한가요?"><button class="btn primary" id="askGo">묻기</button></div><div id="askOut"></div>`);
    const q = document.getElementById('askQ');
    q.focus();
    const go = async () => {
      const t = q.value.trim();
      if (!t) return;
      document.getElementById('askOut').innerHTML = `<div style="margin-top:12px">${loading('AutoRAG로 찾고, 질문과 조각을 가린 뒤 Qwen이 답하는 중이에요')}</div>`;
      const a = await api('/api/ask', { question: t });
      document.getElementById('askOut').innerHTML = `
        <div class="eng" style="margin-top:12px"><span>${icon('cloud', 's14')}Qwen에 보낸 질문: ${esc(a.masked_question)}</span></div>
        <div class="quote-box" style="color:var(--text-primary)">${a.answer ? esc(a.answer) : a.error ? `답을 받지 못했어요: ${esc(a.error)}` : (a.model_ready ? '근거에서 답을 찾지 못했어요' : 'Qwen이 연결되지 않아 찾은 근거만 보여 줘요')}</div>
        ${(a.sources || []).slice(0, 4).map((s) => `<div class="m" style="margin-top:8px">[${s.n}] ${esc(s.title)} · ${md(s.date)} <button class="link-btn" data-open="${esc(s.original || s.file || '')}">원본 ${icon('external-link', 's14')}</button></div>`).join('')}`;
      root.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => openPath(b.dataset.open)));
    };
    document.getElementById('askGo').addEventListener('click', go);
    q.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    if (ST.text) go();
  }

  // 글로 하는 작은 작업 (가려서 Qwen 에 보내고, 답은 실명으로 되돌려 복사)
  async function runAssist(kind, title, ic, option) {
    pop(title, ic, loading('보내기 직전에 가리고 Qwen이 다듬는 중이에요'));
    const r = await api('/api/assist', { kind, text: ST.text, option });
    if (!r.result) {
      return pop(title, ic, `<div class="notice danger">${icon('circle-alert', 's16')}<span>${esc(r.error || '답을 받지 못했어요')}</span></div>`);
    }
    await copy(r.result);
    const pairs = (r.sent_pairs || []).filter((x) => !x.hold).slice(0, 4);
    pop(title, ic, `<div class="notice info">${icon('circle-check', 's16')}<span>결과를 복사했어요. 원하는 자리에 붙여 넣으세요</span></div>
      <div class="quote-box" style="margin:10px 0;color:var(--text-primary);white-space:pre-wrap">${esc(r.result)}</div>
      ${(r.evidence || []).length ? `<div class="m">근거: ${r.evidence.map((e) => `${esc(e.title)} (${md(e.date)})`).join(' · ')}</div>` : ''}
      <div class="sent" style="margin-top:8px">${icon('lock', 's14')}<span>AI에게는 가명으로 보냈어요</span>${pairs.map((p) => `<span>${esc(p.real)} ${icon('arrow-right', 's14')} <span class="tok">${esc(p.token)}</span></span>`).join('') || '<span class="muted">가린 정보 없음</span>'}</div>`,
    native ? `<button class="btn" id="pasteNow">${icon('clipboard-copy', 's16')}앞 창에 붙여 넣기</button>` : '');
    document.getElementById('pasteNow')?.addEventListener('click', () => native.pasteText(r.result));
  }

  function runTone() {
    pop('형식 바꾸기', 'wand-sparkles', `<div class="label">어떤 문체로 바꿀까요?</div>
      <div class="row" style="margin-top:10px;flex-wrap:wrap">${['합니다체', '해요체', '개조식', '짧은 메신저 말투'].map((t) => `<button class="btn sm" data-tone="${t}">${t}</button>`).join('')}</div>`);
    root.querySelectorAll('[data-tone]').forEach((b) => b.addEventListener('click', () => runAssist('tone', '형식 바꾸기', 'wand-sparkles', b.dataset.tone)));
  }

  async function runFootnote() {
    pop('출처 각주 넣기', 'quote', loading('내 PC 안에서 가장 가까운 근거를 찾는 중이에요'));
    const r = await api('/api/related', { text: ST.text, top_k: 3 });
    const top = (r.items || [])[0];
    if (!top) return pop('출처 각주 넣기', 'quote', '<div class="empty">근거로 쓸 문서를 찾지 못했어요</div>');
    const file = (top.original || top.file || '').split(/[\\/]/).pop();
    const out = `${ST.text} [1]\n\n[1] ${top.title}, ${top.version || ''}, ${md(top.date)}${file ? ` (${file})` : ''}`;
    await copy(out);
    pop('출처 각주 넣기', 'quote', `<div class="notice info">${icon('circle-check', 's16')}<span>각주를 붙여 복사했어요 · 내 PC 안에서만 찾았어요</span></div>
      <div class="quote-box" style="margin:10px 0;white-space:pre-wrap">${esc(out)}</div>
      <div class="m">근거 문장: ${esc(top.quote)}</div>`,
    `${native ? `<button class="btn" id="pasteNow">${icon('clipboard-copy', 's16')}앞 창에 붙여 넣기</button>` : ''}<button class="btn" data-open="${esc(top.original || top.file || '')}">원본 열기</button>`);
    document.getElementById('pasteNow')?.addEventListener('click', () => native.pasteText(out));
    root.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => openPath(b.dataset.open)));
  }

  async function runCustom(kind, slot) {
    const meta = A.list[kind];
    const v = (slot && slot[meta.param]) || '';
    if (!v) { toast('설정의 "선택한 버블"에서 값을 정해 주세요'); return toMain({ route: 'ring' }); }
    if (!native) return toast('앱에서만 쓸 수 있어요');
    let res;
    if (kind === 'keys') res = await native.sendKeys(v);
    if (kind === 'open') res = await native.openTarget(v);
    if (kind === 'url') { const ok = await native.openExternal(v); res = ok ? { ok: true } : { error: 'http(s) 주소만 열 수 있어요' }; if (ok) close(); }
    if (kind === 'snippet') res = await native.pasteText(v);
    if (res?.error) pop(meta.name, meta.icon, `<div class="notice danger">${icon('circle-alert', 's16')}<span>${esc(res.error)}</span></div>`);
  }

  async function run(kind, slot) {
    const pb = document.getElementById('pasteBox');
    if (pb) ST.text = pb.value.trim();
    const meta = A.list[kind];
    if (!meta) return;
    if (meta.needText && !ST.text) {
      toast('먼저 글을 고르거나 붙여 넣어 주세요');
      return;
    }
    try {
      if (kind === 'check') return await runCheck();
      if (kind === 'related' || kind === 'history') return await runRelated(kind);
      if (kind === 'similar') return await runRelated('related', '비슷한 파일 보기');
      if (kind === 'rule') return runRule();
      if (kind === 'pseudo_copy') return await runPseudoCopy();
      if (kind === 'hold') return toMain({ route: 'holds' });
      if (kind === 'share') return await runShare();
      if (kind === 'ask') return await runAsk();
      if (kind === 'dashboard') return toMain({ route: 'check' });
      if (kind === 'organize') return toMain({ route: 'files', organize: true });
      if (kind === 'preview') return toMain({ route: 'files', preview: ST.text });
      if (kind === 'reindex') {
        pop('색인 지금 갱신', 'refresh-cw', loading('색인을 다시 만드는 중이에요'));
        const st = await api('/api/reindex', {});
        return pop('색인 지금 갱신', 'refresh-cw', `<div class="notice info">${icon('circle-check', 's16')}<span>${esc(st.message || '다시 색인했어요')} · 문서 ${st.doc_count ?? ''}개</span></div>`);
      }
      if (kind === 'tone') return runTone();
      if (kind === 'footnote') return await runFootnote();
      if (kind === 'speaker_notes') return await runAssist('notes', '발표자 노트에 요약', 'presentation');
      if (kind === 'rewrite') return await runAssist('rewrite', '고친 문장 복사', 'pen-line');
      if (meta.param) return await runCustom(kind, slot);
    } catch (e) {
      pop('문제가 생겼어요', 'circle-alert', `<div class="notice danger">${icon('circle-alert', 's16')}<span>${esc(e.message)}</span></div>`);
    }
  }
  window.run = run; // 개발용 스크린샷

  // Esc: 폴더 안이면 한 단계 위로, 아니면 닫는다. 앱에서는 링이 떠 있는 동안 메인 프로세스가 Esc 를
  // 전역으로 잡아 onRingEscape 로 보내 준다(링 창이 앞 창이 아니어도 닫히게).
  function escape() {
    if (ST.mode === 'ring' && ST.stack.length) { ST.stack.pop(); ST.focus = 0; renderRing(); return; }
    close();
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      escape();
      return;
    }
    if (ST.mode !== 'ring') return;
    const numbers = ST.settings?.ring?.number_keys !== false;
    const inPaste = document.activeElement?.id === 'pasteBox';
    if (numbers && (!inPaste || e.altKey)) {
      if (/^[1-8]$/.test(e.key)) { e.preventDefault(); runSlot(+e.key - 1); return; }
      if (e.key === '0') { e.preventDefault(); toMain({ route: 'ring' }); return; }
    }
    if (inPaste) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); runSlot(ST.focus); }
      return;
    }
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); ST.focus = (ST.focus + 1) % 8; updateTip(); root.querySelector('.bub.on')?.focus(); }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); ST.focus = (ST.focus + 7) % 8; updateTip(); root.querySelector('.bub.on')?.focus(); }
    if (e.key === 'Enter') { e.preventDefault(); runSlot(ST.focus); }
  });
  document.getElementById('shade').addEventListener('mousedown', () => { if (ST.settings?.ring?.close_on_blur !== false) close(); });

  async function open(p) {
    ST.text = (p.text || '').trim();
    ST.proc = p.proc || '';
    ST.x = p.x || 640;
    ST.y = p.y || 400;
    ST.w = p.w || window.innerWidth;
    ST.h = p.h || window.innerHeight;
    ST.focus = 0;
    ST.job = null;
    ST.pii = null;
    ST.hovered = -1;
    const [settings, status] = await Promise.all([api('/api/settings').catch(() => ({})), api('/api/status').catch(() => ({}))]);
    ST.settings = settings;
    ST.holds = status.holds || 0;
    pickLayout();
    if (ST.text && settings?.ring?.show_pii_count !== false) ST.pii = await api('/api/mask', { text: ST.text, preview: true }).catch(() => null);
    renderRing();
    if (p.terminal) toast('터미널에서는 글을 자동으로 가져오지 않아요 · 붙여 넣어 주세요');
    if (p.run) run(p.run, null);
  }

  if (native) {
    native.onRingOpen(open);
    native.onRingEscape(escape);
    native.onRingHidden(() => { ST.job = null; root.innerHTML = ''; });
    // 누르고 있는 동안만 링 보이기: 단축키를 떼면 커서 아래 버블을 실행하고, 버블 밖이면 닫는다
    native.onRingRelease(() => {
      if (ST.mode !== 'ring') return;
      if (ST.hovered >= 0) runSlot(ST.hovered); else close();
    });
  } else {
    // 브라우저로 볼 때(개발용): ?text=...&proc=... 로 링을 띄운다
    const q = new URLSearchParams(location.search);
    document.body.style.background = '#d6d2cc';
    open({ text: q.get('text') || '', proc: q.get('proc') || '', x: window.innerWidth / 2, y: window.innerHeight / 2 - 40, run: q.get('run') || undefined });
  }
})();
