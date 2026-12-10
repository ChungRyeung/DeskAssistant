// DeskAssistant 메인 창 · 액션 링 설정
// 흐름: 앱 > 검열 > Qwen. 이 화면은 원문을 보여 주고, Qwen 에 나간 글(가명)은 따로 표시한다.
(function () {
  const { api, esc, icon, toast, native } = window.Desk;
  const { S, SCREENS, renderNav, $, head, $$, route } = window.App;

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

  SCREENS.ring = async function (main, _arg, keepScroll) {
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
    $('#fnSearch').addEventListener('input', (e) => { R.search = e.target.value; clearTimeout(S.previewTimer); S.previewTimer = setTimeout(() => SCREENS.ring(main, null, true).then(() => { const x = $('#fnSearch'); x.focus(); x.setSelectionRange(x.value.length, x.value.length); }), 200); });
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
})();
