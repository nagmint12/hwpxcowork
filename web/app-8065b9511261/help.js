import { connectionUrls } from './connections.js';

// 사용 설명서(web/help.html) — 2026-12-21 지금 기능에 맞춰 줄였다(앱이 AI 연결을 맡고, 명령줄은 '앱을 쓸 수 없을 때'만).
if (new URLSearchParams(location.search).get('embedded') === '1') {
  document.documentElement.classList.add('embedded-help');
  document.body.classList.add('embedded-help');
}

let config = {}; let diagnostics = null; let selectedWebUrl = ''; let statusTimer; let me = null;
const $ = (id) => document.getElementById(id);
/** 칸이 있을 때만 글을 넣는다 — 설명서 HTML 과 이 파일이 잠깐 다른 판이어도 오류 없이 넘어간다 */
const setText = (id, value) => { const el = $(id); if (el) el.textContent = value; };
const browserPersonal = document.documentElement.hasAttribute('data-browser-personal');
const readToken = () => { try { return localStorage.getItem('hwpx.token') || ''; } catch { return ''; } };
const authHeaders = (token) => ({ Authorization: `Bearer ${token}` });
const hashAnchor = () => { try { return decodeURIComponent(location.hash.slice(1)); } catch { return ''; } };

/** 관리자 절(data-admin)은 /api/me 의 role 이 admin 일 때만 보인다 — 토큰이 없거나 확인에 실패하면 숨긴 채로 둔다. */
async function revealAdmin() {
  if (browserPersonal) return;   // 브라우저 개인 편집기(Pages)에는 운영할 서버가 없다
  const token = readToken();
  me = null;
  if (token) {
    try {
      const response = await fetch('/api/me', { headers: authHeaders(token), cache: 'no-store' });
      if (response.ok) me = await response.json();
    } catch { /* 숨긴 채로 둔다 */ }
  }
  const admin = me?.role === 'admin';
  document.documentElement.classList.toggle('help-admin', admin);
  for (const el of document.querySelectorAll('[data-admin]')) el.hidden = !admin;
  if (!admin) return;
  // 숨어 있던 관리자 절을 주소(#host 등)로 열었으면 드러낸 뒤 그 자리로 간다
  const anchor = hashAnchor();
  const target = anchor ? document.getElementById(anchor) : null;
  if (target?.closest('[data-admin]')) target.scrollIntoView();
}

/** 주소 조각이 접어 둔 안내를 가리키면 펼친 뒤 그 자리로 간다 — 다른 화면의 링크가 그 절을 연다 */
/** 장(details.chapter)을 열면 그 아래 절(details.topic)도 함께 펼친다 — 한 단계 아래까지(2026-12-21 사용자 지시). 절 안의 '다른 방법' 같은 접힌 칸은 그대로 둔다 */
function openTopics(chapter) {
  for (const d of chapter.querySelectorAll(':scope > .chapter-body > details.topic')) d.open = true;
}
for (const chapter of document.querySelectorAll('details.chapter')) chapter.addEventListener('toggle', () => { if (chapter.open) openTopics(chapter); });
/** 펼친 절의 본문 높이를 정수 px 로 올린다 — 소수 높이면 그 아래 접기 줄의 상자는 소수 자리에 놓이는데 Chrome 은 글자만 정수 px 로 옮겨 그려
 *  글자가 줄 가운데에서 어긋난다(docs/UI_TEXT_CENTERING.md). 그림·줄 높이가 바뀔 때마다 다시 맞춘다(같은 값이면 크기가 안 바뀌어 되풀이되지 않는다). */
function snapBodies() {
  for (const body of document.querySelectorAll('details.topic[open] > .body')) {
    body.style.paddingBottom = '';
    const h = body.getBoundingClientRect().height;
    const extra = Math.ceil(h - 0.01) - h;
    if (extra > 0.01) body.style.paddingBottom = `calc(${getComputedStyle(body).paddingBottom} + ${extra}px)`;
  }
}
let snapQueued = false;
const queueSnap = () => { if (snapQueued) return; snapQueued = true; requestAnimationFrame(() => { snapQueued = false; snapBodies(); }); };
if (typeof ResizeObserver === 'function') { const ro = new ResizeObserver(queueSnap); for (const body of document.querySelectorAll('details.topic > .body')) ro.observe(body); }
document.addEventListener('toggle', queueSnap, true);
function revealHash() {
  const anchor = hashAnchor();
  const target = anchor ? document.getElementById(anchor) : null;
  if (!target) return;
  let opened = false;
  const chapter = target.closest('details.chapter');
  if (chapter && !chapter.open) { chapter.open = true; opened = true; }
  if (chapter) openTopics(chapter);   // toggle 이벤트는 나중에 온다 — 자리 잡기 전에 미리 펼친다
  for (const d of document.querySelectorAll('details[data-open-on]')) {
    if (!d.open && d.dataset.openOn.split(/\s+/).includes(anchor)) { d.open = true; opened = true; }
  }
  for (let d = target.closest('details:not([open])'); d; d = d.parentElement?.closest('details:not([open])')) { d.open = true; opened = true; }
  if (target.tagName === 'DETAILS' && !target.open) { target.open = true; opened = true; }
  if (opened) { snapBodies(); target.scrollIntoView(); }
}
function markTopic() {
  const target = document.getElementById(hashAnchor() || 'start');
  const current = target?.closest('details.topic[id]')?.id || target?.closest('details.chapter[id]')?.id;
  for (const link of document.querySelectorAll('.help-layout nav a[href^="#"]')) {
    if (link.hash === `#${current}`) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  }
}
markTopic();
// 이미 같은 주소인 링크를 다시 눌러도 접힌 절을 연다(hashchange 가 오지 않는다)
document.addEventListener('click', (event) => {
  const link = event.target.closest?.('a[href^="#"]');
  if (link && link.hash === location.hash) setTimeout(() => { revealHash(); markTopic(); });
});
// 프로그램 안 설명서(iframe)는 로그인 전에 열렸다가 로그인 뒤 다시 쓰일 수 있다 — 토큰이 바뀌거나 숨은 관리자 절로 가면 다시 확인한다
window.addEventListener('storage', (event) => { if (event.key === 'hwpx.token' || event.key === null) revealAdmin(); });
window.addEventListener('hashchange', () => {
  const anchor = hashAnchor();
  const target = anchor ? document.getElementById(anchor) : null;
  if (target?.closest('[data-admin]')?.hidden) revealAdmin();
  revealHash();
  markTopic();
});

function urls() { return connectionUrls({ browserOrigin: browserPersonal ? null : location.origin, publicUrl: config.publicUrl, diagnostics, selectedWebUrl }); }
const psQuote = (s) => `'${String(s).replaceAll("'", "''")}'`;
// Claude Code 는 머리글의 ${HWPX_COWORK_TOKEN} 을 연결할 때 환경 변수로 바꾼다 — 작은따옴표 안에 두어 셸이 미리 풀지 않게(토큰이 설정 파일에 적히지 않음)
const TOKEN_REF = '${HWPX_COWORK_TOKEN}';
function render() {
  const u = urls();
  const oauth = config.oauth;
  setText('oauth-status', oauth?.enabled ? '연결 준비됨. 아래 주소를 등록하세요.' : (oauth?.reason || '이 서버의 https 주소가 아직 준비되지 않았습니다. 관리자에게 연결용 주소를 확인받으세요.'));
  setText('oauth-mcp', oauth?.enabled ? oauth.mcpUrl : 'https 주소 확인 필요');
  setText('current-web', (browserPersonal && new URL('./', location.href).href) || u.currentWebUrl || '서버에서 설명서를 여세요');
  setText('shared-web', u.sharedWebUrl || '서버 주소 확인 필요');
  setText('shared-mcp', u.mcpUrl || '서버 주소 확인 필요');
  setText('address-note', browserPersonal ? '설치한 앱(서버)의 MCP 주소를 쓰세요.' : u.localOnly ? '이 주소는 이 PC에서만 열립니다.'
    : u.source === 'diagnostic' ? '서버 점검에서 찾은 주소 후보입니다. 다른 PC에서 실제로 접속되는지 확인한 뒤 쓰세요.'
      : '주소에는 토큰이 들어가지 않습니다. AI는 연결할 때 내 토큰으로 인증합니다.');
  const mcp = u.mcpUrl || 'SERVER_MCP_URL';
  setText('codex-mcp-command', `codex mcp add hwpx --url ${psQuote(`${mcp}?agent=Codex`)} --bearer-token-env-var HWPX_COWORK_TOKEN`);
  setText('claude-mcp-command', `claude mcp add --scope user --transport http hwpx ${psQuote(mcp)} --header 'Authorization: Bearer ${TOKEN_REF}'`);
  // 앱 없이 켜는 실행기(실행기 ZIP — server/worker.js, MCP v3). 주소를 모르면 기본 http://localhost:8787/mcp
  setText('worker-run', `$env:HWPX_COWORK_TOKEN = '내-토큰'\n$env:HWPX_COWORK_URL = ${psQuote(mcp)}\nnpm.cmd run worker -- --provider codex`);
}
function notice(message) {
  const el = $('copy-status'); el.textContent = message; el.classList.add('on'); clearTimeout(statusTimer);
  statusTimer = setTimeout(() => el.classList.remove('on'), 3500);
}
async function copyText(value) {
  try { await navigator.clipboard.writeText(value); return true; } catch { /* HTTP 내부망에서도 직접 선택한 예제를 복사할 수 있게 */ }
  const area = document.createElement('textarea'); area.value = value; area.style.position='fixed'; area.style.opacity='0'; document.body.append(area); area.select();
  let ok = false; try { ok = document.execCommand('copy'); } catch { ok = false; } finally { area.remove(); } return ok;
}
const COPY_MESSAGES = {
  'worker-run': '복사했습니다. 내-토큰 자리를 내 토큰으로 바꿔 실행기 폴더의 터미널에서 실행하세요.',
  'token-command': '복사했습니다. 내-토큰 자리를 내 토큰으로 바꿔 실행하고, 터미널과 VS Code를 다시 여세요.',
  'codex-mcp-command': '복사했습니다. 터미널에 붙여 넣어 실행하세요.',
  'claude-mcp-command': '복사했습니다. 터미널(PowerShell)에 그대로 붙여 넣어 실행하세요.',
};
document.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
  const key = b.dataset.copy;
  const value = $(key)?.textContent || '';
  notice(await copyText(value) ? (COPY_MESSAGES[key] || '주소를 복사했습니다.') : '복사하지 못했습니다. 내용을 직접 선택해 복사하세요.');
}));
function append(parent, tag, value, cls) { const el = document.createElement(tag); el.textContent = value; if (cls) el.className=cls; parent.append(el); return el; }
$('automation-status').addEventListener('click', async () => {
  const out = $('automation-result'); const button = $('automation-status'); out.replaceChildren();
  const token = readToken();
  if (!token) { append(out, 'p', '먼저 같은 서버에 내 토큰으로 로그인하세요.'); return; }
  button.disabled = true;
  try {
    const response = await fetch('/api/automation/status', { headers: authHeaders(token), cache: 'no-store' });
    if (!response.ok) throw new Error('연결 상태를 읽지 못했습니다. 로그인 상태를 확인하세요.');
    const status = await response.json();
    if (!me) { try { const r = await fetch('/api/me', { headers: authHeaders(token), cache: 'no-store' }); if (r.ok) me = await r.json(); } catch { /* 없으면 키 줄을 뺀다 */ } }
    append(out, 'p', status.automatic.message);
    append(out, 'p', status.channels.online ? `내 PC의 AI: ${status.channels.primary?.agent || '연결됨'}` : '내 PC의 AI: 연결 없음');
    const key = me?.personalAi;
    if (key) append(out, 'p', `내 AI 키: ${key.configured ? (key.active ? '등록됨 — 내 요청을 바로 처리' : '등록됨 — 이 서버에서는 지금 쓰지 않음') : '등록 안 됨'}`);
    if (me?.role === 'admin') append(out, 'p', `서버 AI(관리자 확인용): ${status.serverAi.enabled ? (status.serverAi.mock ? '모의 실행(시험용)' : '켜짐') : '꺼짐'}`);
    append(out, 'p', `내 요청: 대기 ${status.queue.pending}건 · 처리 중 ${status.queue.working}건`);
  } catch (error) { append(out, 'p', error.message); }
  finally { button.disabled = false; }
});
async function loadOAuthConnections() {
  const out = $('oauth-connections'); out.replaceChildren();
  const token = readToken();
  if (!token) { append(out, 'p', '먼저 같은 서버의 문서 화면에서 내 토큰으로 로그인하세요.'); return; }
  try {
    const response = await fetch('/api/oauth/connections', { headers: authHeaders(token), cache: 'no-store' });
    if (!response.ok) throw new Error('연결 목록을 읽지 못했습니다. 로그인 상태를 확인하세요.');
    const list = await response.json();
    if (!list.length) append(out, 'p', '연결된 ChatGPT·웹 AI가 없습니다.');
    for (const item of list) {
      const row = append(out, 'p', `${item.clientName} · 만료 ${new Date(item.expiresAt * 1000).toLocaleDateString('ko-KR')} `);
      const button = append(row, 'button', '이 연결 끊기', 'button'); button.type = 'button';
      button.addEventListener('click', async () => {
        button.disabled = true;
        try {
          const r = await fetch(`/api/oauth/connections/${encodeURIComponent(item.id)}`, { method: 'DELETE', headers: authHeaders(token) });
          if (!r.ok) throw new Error();
          await loadOAuthConnections();
        } catch { button.disabled = false; notice('연결을 끊지 못했습니다. 다시 시도하세요.'); }
      });
    }
  } catch (e) { append(out, 'p', e.message); }
}
$('oauth-list')?.addEventListener('click', loadOAuthConnections);
$('download-worker')?.addEventListener('click', async () => {
  const token = readToken(); const status = $('worker-download-status'); const button = $('download-worker');
  if (!token) { status.textContent = '문서 화면에서 먼저 내 토큰으로 로그인한 뒤 받으세요.'; return; }
  button.disabled = true; status.textContent = '실행기를 준비하고 있습니다…';
  try {
    const response = await fetch('/api/worker-package', { headers: authHeaders(token) });
    if (!response.ok) throw new Error(response.status === 401 ? '내 토큰으로 다시 로그인한 뒤 받으세요.' : `실행기를 받지 못했습니다(응답 ${response.status}).`);
    const blob = await response.blob(); const url = URL.createObjectURL(blob);
    const link = document.createElement('a'); link.href = url; link.download = 'hwpx-cowork-worker.zip'; document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    status.textContent = '받았습니다. ZIP 안의 hwpx-ai-worker 폴더에서 npm.cmd install 을 실행한 뒤 아래 명령으로 켭니다.';
  } catch (e) { status.textContent = e.message; }
  finally { button.disabled = false; }
});
$('check-connections')?.addEventListener('click', async () => {
  const button = $('check-connections'); const out = $('connection-result'); const token = readToken();
  out.replaceChildren();
  if (!token) { append(out,'p','먼저 같은 서버의 문서 화면에서 관리자 토큰으로 로그인하세요.'); return; }
  button.disabled = true;
  try {
    const response = await fetch('/api/connections', { headers: authHeaders(token) });
    if (!response.ok) throw new Error(response.status === 401 ? '접속 토큰을 다시 확인한 뒤 로그인하세요.' : `서버 점검 응답 ${response.status}`);
    diagnostics = await response.json(); render();
    append(out,'p',diagnostics.binding?.message || '서버 연결 정보를 확인했습니다.');
    append(out,'h3','내부망 주소 후보');
    if (diagnostics.lan?.length) for (const address of diagnostics.lan) {
      const row = append(out,'div',`${address.label ? address.label + ' · ' : ''}${address.webUrl} — ${address.note || '다른 PC에서 접속 확인 필요'}`,'address');
      const choose = append(row,'button','이 주소 사용','button'); choose.type='button';
      choose.addEventListener('click', () => { selectedWebUrl = address.webUrl; render(); notice('선택한 주소로 바꿨습니다. 다른 PC에서 실제 접속해 확인하세요.'); });
    }
    else append(out,'p','내부망에서 쓸 주소 후보가 없습니다. 서버의 접속 허용 설정(host)을 확인하세요.','muted');
    append(out,'h3','외부 접속'); append(out,'p',diagnostics.external?.message || '외부 접속은 다른 네트워크에서 직접 확인해야 합니다.');
    if (diagnostics.warnings?.length) { const list = append(out,'ul',''); for (const w of diagnostics.warnings) append(list,'li',w.message); }
    append(out,'p','이 점검은 서버 설정과 주소 후보를 보여 줍니다. 외부 네트워크에서의 실제 접속 성공을 보증하지 않습니다.','muted');
  } catch (e) { append(out,'p',e.message,'error'); }
  finally { button.disabled = false; }
});
render();
revealHash();
revealAdmin();
if (browserPersonal) {
  for (const button of document.querySelectorAll('[data-copy="shared-mcp"], [data-copy="oauth-mcp"]')) button.disabled = true;
  if ($('download-worker')) $('download-worker').disabled = true;
  setText('worker-download-status', '실행기 ZIP은 설치한 서버의 사용 설명서에서 받을 수 있습니다.');
  if ($('oauth-list')) $('oauth-list').disabled = true;
  setText('oauth-connections', 'ChatGPT 연결은 설치한 서버에서 관리합니다.');
} else fetch('/api/config').then((r) => { if (!r.ok) throw new Error(); return r.json(); }).then((c) => { config = c; render(); }).catch(() => {});
