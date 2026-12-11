// DeskAssistant 메인 창 · 시작 (화면 파일을 모두 불러온 뒤 마지막에 읽는다)
(function () {
  const { api, toast, native } = window.Desk;
  const { S, $, render, refreshStatus, route, renderNav, organizeFolder } = window.App;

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
