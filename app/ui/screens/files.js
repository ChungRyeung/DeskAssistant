// DeskAssistant 메인 창 · 파일 관리자
// 흐름: 앱 > 검열 > Qwen. 이 화면은 원문을 보여 주고, Qwen 에 나간 글(가명)은 따로 표시한다.
(function () {
  const { api, esc, icon, md, mdTs, markSpans, toast, openPath, native } = window.Desk;
  const { S, SCREENS, $, route, $$, head, idxChip, runCheck, bindOpen } = window.App;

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

  SCREENS.files = async function (main) {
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
    ff.addEventListener('input', () => { S.filter = ff.value; clearTimeout(S.previewTimer); S.previewTimer = setTimeout(() => { SCREENS.files(main).then(() => { const x = $('#ffilter'); x.focus(); x.setSelectionRange(x.value.length, x.value.length); }); }, 250); });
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

  Object.assign(window.App, { organizeFolder });
})();
