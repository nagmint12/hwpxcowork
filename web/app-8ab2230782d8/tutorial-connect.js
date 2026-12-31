// 'AI 연결' 안내의 내용 — 화면 튜토리얼(web/tutorial-modules/ai-connections.js)과 연습 문서(scripts/build-tutorial-connection.mjs →
// tutorial/AI 연결 — 사용자 가이드.hwpx)가 같은 글을 쓴다. 화면 밖 모듈이라 DOM·location 을 쓰지 않는다.
// 2026-12-30 사용자 지시로 다시 씀('지금 상황과 너무 동떨어져 있다 — Windows PC 판, 혼자 쓰기 기준으로'):
//   앱의 [실행기 관리]에서 누르는 순서만 적는다. 토큰·설정 파일(config.toml·.mcp.json)·명령어·ChatGPT 웹 등록은 여기에 다시 넣지 않는다
//   (그 길은 사용 설명서 2.1 의 접힌 칸에 있다 — .claude/rules/web-ui.md '사용 설명서').
//   단추·상태 이름은 앱 화면(deploy/desktop/runners.html·runners.js·runners.mjs RUNNER_STATES)과 같은 글이다 — 앱 글을 바꾸면 여기와 그림도 바꾼다.
export const CONNECT_CHECKED = '2026-12-30';
export const CONNECT_HELP = '/help.html#agents';   // 사용 설명서 2.1 AI 연결

/** 안내 묶음 — 연습 문서의 장 제목 */
export const CONNECT_GROUPS = [
  { id: 'connect', chapter: '구독하는 AI 연결하기', note: 'Windows 앱을 혼자 쓰는 경우의 순서입니다. 설정 파일이나 명령어는 필요 없습니다.' },
  { id: 'use', chapter: '연결한 뒤', note: '연결한 AI에게 일을 맡기는 방법과 잘 안 될 때 볼 곳입니다.' },
];

/**
 * 연결 안내 단계 — { id, group, title, text, image? }.
 * web: 설치 없이 쓰는 웹 편집기(GitHub Pages) — 앱 대신 연결 프로그램이 내 PC 의 AI 를 부르므로 두 단계의 글이 다르다
 */
export function connectGuide({ web = false } = {}) {
  return [
    { id: 'choose', group: 'connect', title: '쓸 AI 고르기',
      text: '이미 구독하는 AI 하나면 됩니다. 구독 사용량 안에서 처리하므로 API 사용료가 따로 들지 않습니다.\n· ChatGPT를 구독하면 Codex\n· Claude를 구독하면 Claude Code\n· Google 계정으로 쓰려면 Gemini CLI나 Antigravity' },
    { id: 'open', group: 'connect', title: '실행기 관리 열기',
      text: '실행기는 내 요청을 AI에게 전하고 결과를 받아 오는 프로그램입니다.\n왼쪽 위 앱 아이콘을 누르고 [실행기 관리]를 고릅니다. 창이 따로 열리고, 이 안내는 그대로 남아 있습니다.' },
    { id: 'add', group: 'connect', title: 'AI 추가하고 켜기', image: 'runnerAdd',
      text: web ? '웹 편집기에서는 먼저 [연결 프로그램 받기]로 받은 ZIP의 압축을 풀고 [AI 연결 시작]을 두 번 누릅니다. 그다음 실행기 관리에서 쓸 AI의 [켜기]를 누릅니다.\n아래는 Windows 앱의 화면입니다. 앱에서는 연결 프로그램을 따로 받지 않습니다.'
        : 'AI 실행기 창에서 차례로 합니다.\n1. [실행기 추가]를 펼치고 쓸 AI를 고릅니다.\n2. 서버는 ‘이 앱의 서버’, 자동 시작은 켜진 그대로 둡니다.\n3. [추가하고 켜기]를 누릅니다.' },
    { id: 'login', group: 'connect', title: '처음 한 번 로그인하기', image: 'runnerOn',
      text: web ? 'PC에 Claude Code나 Codex가 설치돼 있고, 구독하는 계정으로 로그인돼 있어야 합니다. 연결되면 상태가 ‘연결됨’으로 바뀝니다.'
        : '처음이면 앱이 연결 프로그램을 설치하고 브라우저에 로그인 화면을 엽니다. 구독하는 계정으로 로그인한 뒤 앱으로 돌아옵니다.\n로그인이 끝나면 상태가 ‘준비’에서 ‘연결됨’으로 바뀝니다. 다음부터는 앱을 켤 때 함께 켜집니다.' },
    { id: 'check', group: 'use', title: '연결 확인하기',
      text: '실행기 관리에서 상태가 ‘연결됨’이면 준비가 끝난 것입니다. 켜 둔 동안 내 요청을 처리하고, 앱을 끄면 함께 꺼집니다.' },
    { id: 'first', group: 'use', title: '첫 일 맡기기',
      text: '내 문서를 열고 오른쪽 AI 작업 탭에 할 일을 적어 보냅니다. 예: ‘어색한 문장과 맞춤법을 고쳐 줘’\n글을 골라 두면 그 부분만, 고르지 않으면 문서 전체가 대상입니다.\nAI는 문서를 바로 고치지 않고 제안을 냅니다. 내가 반영해야 문서에 들어갑니다.' },
    { id: 'trouble', group: 'use', title: '잘 안 될 때',
      text: '· 요청이 ‘대기열’에 머물면 실행기가 꺼진 것입니다. 실행기 관리에서 [켜기]를 누릅니다.\n· 실행기가 ‘오류’면 [기록]에서 까닭을 봅니다. 로그인이 풀렸다면 [켜기]를 누를 때 브라우저에서 다시 로그인합니다.\n· AI 모델은 문서함의 AI 설정 → AI 모델·추론 강도에서 바꿉니다.' },
    { id: 'other', group: 'use', title: '다른 연결 방법',
      text: '대부분은 여기까지면 충분합니다.\n구독하는 AI가 없으면 문서함의 AI 설정 → 내 AI 키에 API 키를 넣어 쓸 수 있습니다. 쓴 만큼 사용료가 듭니다.\n다른 사람의 서버에 연결하거나 다른 AI 앱에서 쓰는 방법은 사용 설명서 2.1에 있습니다.' },
  ];
}
