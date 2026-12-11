// DeskAssistant 메인 창 · 설정
// 흐름: 앱 > 검열 > Qwen. 이 화면은 원문을 보여 주고, Qwen 에 나간 글(가명)은 따로 표시한다.
(function () {
  const { api, esc, icon, toast, native } = window.Desk;
  const { S, SCREENS, head, idxChip, $, refreshStatus, route, renderNav } = window.App;

  SCREENS.settings = async function (main) {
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
})();
