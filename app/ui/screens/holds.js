// DeskAssistant 메인 창 · 보류함
// 흐름: 앱 > 검열 > Qwen. 이 화면은 원문을 보여 주고, Qwen 에 나간 글(가명)은 따로 표시한다.
(function () {
  const { api, esc, icon, ago, toast } = window.Desk;
  const { S, SCREENS, head, $$, $, refreshStatus, renderNav } = window.App;

  const CHOICES = [
    ['ORG', '회사 이름으로 가리기', '회사_'],
    ['PERSON', '사람 이름으로 가리기', '인물_'],
    ['keep', '가리지 않기 (개인정보 아님)', '그대로 보냄'],
  ];

  SCREENS.holds = async function (main) {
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
})();
