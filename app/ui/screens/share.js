// DeskAssistant 메인 창 · AI 공유
// 흐름: 앱 > 검열 > Qwen. 이 화면은 원문을 보여 주고, Qwen 에 나간 글(가명)은 따로 표시한다.
(function () {
  const { api, esc, icon, ago, toast, copy } = window.Desk;
  const { S, SCREENS, head, $, $$ } = window.App;

  SCREENS.share = async function (main) {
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
})();
