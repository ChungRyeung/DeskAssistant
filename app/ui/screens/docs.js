// DeskAssistant 메인 창 · 문서함·문서 상세
// 흐름: 앱 > 검열 > Qwen. 이 화면은 원문을 보여 주고, Qwen 에 나간 글(가명)은 따로 표시한다.
(function () {
  const { api, esc, icon, md, markReals, openPath } = window.Desk;
  const { S, SCREENS, head, idxChip, $$, $, bindOpen } = window.App;

  SCREENS.docs = async function (main, kind) {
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
  SCREENS.doc = async function (main, docId) {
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
})();
