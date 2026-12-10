// 액션 링 기능 목록. 메인 창(액션 링 설정)과 링이 같이 쓴다.
// param: 직접 만들기 기능이 받는 값 (keys·path·url·text)
window.DESK_ACTIONS = {
  groups: [
    ['DeskAssistant', ['check', 'related', 'rule', 'share', 'pseudo_copy', 'hold', 'history', 'dashboard']],
    ['파일 관리자 · AutoRAG', ['ask', 'organize', 'similar', 'tone', 'reindex', 'preview']],
    ['문서 · 발표 작업', ['footnote', 'speaker_notes', 'rewrite']],
    ['직접 만들기', ['keys', 'open', 'url', 'snippet']],
  ],
  list: {
    check: { name: '규칙 충돌 검사', icon: 'shield-check', desc: '고른 글을 최신 기준과 대조해요', needText: true },
    related: { name: '연관 문서 찾기', icon: 'file-search', desc: 'AutoRAG로 관련 문서를 찾아요 (밖으로 안 보냄)', needText: true },
    rule: { name: '한 줄 규칙으로 저장', icon: 'pencil', desc: '고른 글을 규칙으로 남겨요', needText: true },
    share: { name: 'AI용 요약 복사', icon: 'share-2', desc: '최신 기준 가명 요약을 복사해요' },
    pseudo_copy: { name: '가명으로 복사', icon: 'copy', desc: '개인정보를 가명으로 바꿔 복사해요', needText: true },
    hold: { name: '보류함', icon: 'eye-off', desc: '애매한 개인정보를 정해요' },
    history: { name: '변경 이력', icon: 'history', desc: '고른 글과 관련된 문서의 바뀐 이력을 봐요', needText: true },
    dashboard: { name: '대시보드 열기', icon: 'layout-dashboard', desc: '메인 창을 열어요' },
    ask: { name: '파일 관리자에 묻기', icon: 'folder-search', desc: 'AutoRAG로 찾고 Qwen이 답해요' },
    organize: { name: '이 폴더 정리 맡기', icon: 'folder-input', desc: '파일 관리자에서 정리 계획을 보여 줘요' },
    similar: { name: '비슷한 파일 보기', icon: 'files', desc: '고른 글이나 파일 이름과 비슷한 문서를 찾아요', needText: true },
    tone: { name: '형식 바꾸기', icon: 'wand-sparkles', desc: '고른 글의 문체를 바꿔 복사해요 (가려서 보냄)', needText: true },
    reindex: { name: '색인 지금 갱신', icon: 'refresh-cw', desc: 'AutoRAG 색인을 바로 다시 만들어요' },
    preview: { name: '미리보기 (Space)', icon: 'eye', desc: '고른 경로의 파일을 파일 관리자에서 미리 봐요' },
    footnote: { name: '출처 각주 넣기', icon: 'quote', desc: '가장 가까운 근거로 각주를 붙여 복사해요', needText: true },
    speaker_notes: { name: '발표자 노트에 요약', icon: 'presentation', desc: '고른 글을 발표자 노트 3줄로 요약해 복사해요', needText: true },
    rewrite: { name: '고친 문장 복사', icon: 'pen-line', desc: '최신 기준에 맞게 고친 문장을 복사해요', needText: true },
    keys: { name: '키 입력 보내기', icon: 'keyboard', desc: '정한 단축키를 앞 창에 보내요', param: 'keys', placeholder: '예: Control+Shift+S' },
    open: { name: '앱 · 폴더 열기', icon: 'folder-open', desc: '정한 앱이나 폴더를 열어요', param: 'path', placeholder: '예: C:\\Users\\me\\Documents' },
    url: { name: '웹 주소 열기', icon: 'globe', desc: '정한 웹 주소를 브라우저로 열어요', param: 'url', placeholder: 'https://' },
    snippet: { name: '자주 쓰는 문구', icon: 'message-square', desc: '정한 문구를 앞 창에 붙여 넣어요', param: 'text', placeholder: '붙여 넣을 문구' },
  },
  // 아이콘 고르기 칸에 보여 줄 후보
  iconChoices: ['folder-search', 'file-text', 'shield-check', 'star', 'bookmark', 'sparkles', 'zap', 'heart'],
  positions: ['위', '오른쪽 위', '오른쪽', '오른쪽 아래', '아래', '왼쪽 아래', '왼쪽', '왼쪽 위'],
  slotInfo(slot) {
    const a = (slot && this.list[slot.action]) || null;
    return {
      name: (slot && slot.name) || (a ? a.name : '비어 있음'),
      icon: (slot && slot.icon) || (a ? a.icon : 'plus'),
      desc: a ? a.desc : '기능 목록에서 끌어다 놓으세요',
      action: a,
    };
  },
};
