// [실행기 관리] 창 — 내 PC의 Claude Code·Codex·Antigravity 를 켜고 끈다(통로는 ai-bridge.js).
const DOWNLOAD = __CONNECTOR_URL__;
const NAMES = { 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
const STATES = { off: '꺼짐', starting: '켜는 중', on: '연결됨', failed: '켜지 못함' };
const make = (tag, props = {}, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children); return node; };
const safari = /^((?!chrome|android|crios|fxios).)*safari/i.test(navigator.userAgent), phone = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
let dialog = null;
export function openAiPanel(bridge) {
  if (dialog) return;
  const list = make('div', { className: 'xai-list' }), note = make('div', { className: 'xai-note' });
  const close = make('button', { type: 'button', textContent: '닫기' });
  dialog = make('dialog', { className: 'xai' }, make('h2', { textContent: '실행기 관리' }), list, note, make('div', { className: 'xai-foot' }, close));
  dialog.setAttribute('aria-label', '실행기 관리'); note.setAttribute('role', 'status');
  let drawn = '';
  function paint(state) {
    const now = JSON.stringify(state); if (now === drawn) return; drawn = now;   // 바뀐 것이 없으면 다시 그리지 않는다(누르는 도중 단추가 바뀌지 않게)
    list.replaceChildren(...state.runners.map(runner => {
      const cli = state.clis?.[runner.id], none = state.connected && !cli, old = none && state.clis && !Object.hasOwn(state.clis, runner.id);   // old = 이 AI 를 모르는 앞 판 연결 프로그램
      const button = make('button', { type: 'button', disabled: !state.connected || none, textContent: runner.wanted && state.connected ? '끄기' : '켜기', onclick: () => bridge.action({ action: runner.wanted ? 'stop' : 'start', ai: runner.id }) });
      button.dataset.testid = 'xai-' + runner.id;
      const label = make('span', { className: 'xai-state ' + (state.connected ? runner.state : 'off'), textContent: none && !state.clis ? 'PC에서 찾는 중' : old ? '연결 프로그램을 새로 받으면 쓸 수 있음' : none ? 'PC에 설치되지 않음' : STATES[state.connected ? runner.state : 'off'] });
      return make('div', { className: 'xai-row' }, make('div', { className: 'xai-name' }, make('strong', { textContent: NAMES[runner.id] }), ...(cli ? [make('span', { className: 'muted', textContent: ' ' + cli })] : []), make('div', {}, label),
        ...(runner.line && state.connected ? [make('div', { className: 'xai-line muted', textContent: runner.line })] : [])), button);
    }));
    if (state.connected) { note.replaceChildren(); return; }
    const again = make('button', { type: 'button', textContent: '다시 확인', onclick: () => bridge.action({ action: 'connect' }) }); again.dataset.testid = 'xai-again';
    if (phone || safari) { note.replaceChildren(make('p', { textContent: phone ? 'PC의 Chrome·Edge·Brave에서 연결할 수 있습니다.' : 'Safari에서는 연결할 수 없습니다. Chrome·Edge·Brave에서 여세요.' })); return; }
    // 크롬이 묻는 글과 설정 이름(크롬 148 한국어): '이 기기의 다른 앱 및 서비스에 액세스' · '기기에 있는 앱'
    if (['ASKING', 'PROMPT'].includes(state.error)) { note.replaceChildren(make('p', { textContent: "브라우저가 ‘이 기기의 다른 앱 및 서비스에 액세스’를 물으면 [허용]을 누르세요." }), ...(state.error === 'PROMPT' ? [make('div', { className: 'xai-actions' }, again)] : [])); return; }
    if (state.error === 'MOVED') { note.replaceChildren(make('p', { textContent: '다른 브라우저 창에서 연결을 쓰고 있습니다.' }), make('div', { className: 'xai-actions' }, again)); return; }
    if (state.error === 'DENIED') { note.replaceChildren(make('p', { textContent: '브라우저가 연결을 막았습니다. 주소창 왼쪽의 사이트 설정에서 [기기에 있는 앱]을 허용하세요.' }), make('div', { className: 'xai-actions' }, again)); return; }
    const get = make('a', { className: 'btnlike', href: new URL(DOWNLOAD, import.meta.url).href, download: '', textContent: '연결 프로그램 받기' }); get.dataset.testid = 'xai-download';
    note.replaceChildren(make('p', { textContent: state.linked ? '연결 프로그램이 꺼져 있습니다.' : 'PC에서 연결 프로그램을 실행해야 합니다.' }),
      make('ol', {}, ...(state.linked ? [] : [make('li', { textContent: '연결 프로그램을 받아 압축 풀기' })]), make('li', { textContent: '[AI 연결 시작] 두 번 누르기' }), make('li', { textContent: '브라우저가 물으면 [허용]' })),
      make('div', { className: 'xai-actions' }, get, ...(state.linked ? [again] : [])));
  }
  const off = bridge.onChange(paint);
  close.onclick = () => dialog.close();
  dialog.addEventListener('close', () => { off(); dialog.remove(); dialog = null; });
  document.body.append(dialog); dialog.showModal(); paint(bridge.status()); if (bridge.status().connected) bridge.action({ action: 'connect' });   // 켜 둔 채 새로 설치한 프로그램을 다시 찾는다
}
