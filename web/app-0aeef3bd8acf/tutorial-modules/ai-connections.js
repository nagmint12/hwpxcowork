// 'AI 연결' 안내(2026-12-30 다시 씀 — Windows 앱을 혼자 쓰는 기준). 글은 web/tutorial-connect.js 에 있고(연습 문서와 같은 글), 이 파일은 화면 단계로 엮는다.
// 앱에서는 진짜 [실행기 관리] 창을 열어 준다(창이 따로 떠서 안내 카드와 나란히 본다). 연결하지 않아도 끝까지 볼 수 있다 — 넘어가는 조건을 두지 않는다.
import { connectGuide, CONNECT_HELP } from '../tutorial-connect.js';
import { stepHelpers, image, external } from './common.js';

export function buildAiConnections(env) {
  const { config, rectOf, pad, q } = env;
  const { finish, intro } = stepHelpers(env);
  const guide = connectGuide({ web: !!config?.browserPersonal });
  const item = id => guide.find(step => step.id === id);
  const bridge = () => globalThis.window?.hwpxDesktopEnvironment;
  const canOpen = () => typeof bridge()?.openRunnerManager === 'function';
  const base = (id, extra = {}) => ({ title: item(id).title, text: item(id).text, center: true, next: '다음 단계', ...(item(id).image ? { example: root => image(root, item(id).image) } : {}), ...extra });
  const icon = () => rectOf(q('[data-testid="office-app-menu"]'));
  const menu = () => rectOf(q('[data-testid="office-product-menu"]'));
  const openManager = { label: '실행기 관리 열기', run: () => { bridge().openRunnerManager(); }, show: canOpen };
  return [
    intro('AI 연결 — 내가 구독하는 AI 쓰기', '구독하는 AI를 앱에 연결합니다. 설정 파일이나 명령어 없이 앱에서 누르기만 하면 됩니다.'),
    base('choose'),
    base('open', { center: false, motionMode: 'click', action: openManager,
      text: () => (canOpen() ? item('open').text : `${item('open').text}\n지금은 브라우저로 보고 있어 이 메뉴가 없습니다. Windows 앱에서 여세요.`),
      // 메뉴를 열면 [실행기 관리] 줄로 옮겨 간다. 카드는 메뉴가 펼쳐질 자리를 비켜 선다(가리면 그 줄을 누를 수 없다)
      ring: () => (canOpen() ? pad((menu() && rectOf(q('[data-testid="cowork-runners"]'))) || icon(), 4) : null),
      open: () => { const at = canOpen() ? icon() : null; return menu() || (at ? { x: at.x, y: at.y, w: 280, h: 420 } : null); } }),
    base('add', { action: openManager }),
    base('login', { action: openManager }),
    base('check', { action: openManager,
      text: () => { const ai = env.connectedAi?.(); return ai ? `지금 ${ai}에 연결되어 있습니다.\n${item('check').text}` : `${item('check').text}\n아직 연결된 AI가 없습니다. 연결하면 이 글이 바뀝니다. 나중에 연결해도 됩니다.`; } }),
    base('first'),
    base('trouble'),
    base('other', { next: '연습 마치기', example: root => external(root, CONNECT_HELP, '사용 설명서 2.1 AI 연결 ↗') }),
    { ...finish, text: '구독하는 AI를 연결하고 쓰는 방법을 보았습니다. 완료하면 같은 내용의 안내 문서를 내 문서함에 보관합니다.' },
  ];
}
