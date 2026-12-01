import { openDriveFile, overwriteDriveFile } from './google-drive-api.js';
import { loadPicker, pickDriveFile, webGrant } from './google-picker.js';
import { createStudio } from './vendor/rhwp-editor/index.js';

const byId = id => document.getElementById(id);
const container = byId('editor'), open = byId('open'), save = byId('save'), download = byId('download');
let config, grant, studio, original, epoch, busy = false;
const native = window.hwpxGoogleDrive;
function status(message, error = false) {
  byId('status').textContent = message; byId('status').dataset.error = String(error);
}
function controls() {
  open.disabled = busy || !grant;
  save.disabled = busy || !original?.canWrite;
  download.disabled = busy || !original;
}
function script(url) {
  return new Promise((resolve, reject) => {
    const element = document.createElement('script');
    element.src = url; element.onload = resolve;
    element.onerror = () => reject(Error('Google 로그인 라이브러리를 불러오지 못했습니다. 네트워크를 확인해 주세요.'));
    document.head.append(element);
  });
}
async function init() {
  if (native) {
    grant = native;
  } else {
    const response = await fetch('./google-drive-config.json', { cache: 'no-store' });
    if (response.ok) config = await response.json();
    if (!config?.clientId || !config.projectNumber || !config.pickerKey) throw Error('관리자가 Google Picker API 키와 웹 클라이언트 ID를 설정한 뒤 새로고침해 주세요.');
    await Promise.all([script('https://accounts.google.com/gsi/client'), script('https://apis.google.com/js/api.js')]);
    await loadPicker();
    grant = webGrant(config.clientId);
  }
  status('Google Drive에서 열기를 눌러 .hwpx 문서를 선택하세요.');
  controls();
}
async function action(fn) {
  if (busy) return;
  busy = true; controls();
  try { await fn(); }
  catch (err) { if (err.status === 401) grant?.clear?.(); status(err.message || '작업을 완료하지 못했습니다.', true); }
  finally { busy = false; controls(); }
}
function shortcut(event) {
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.code === 'KeyS') {
    event.preventDefault(); event.stopImmediatePropagation(); if (!save.disabled) save.click();
  }
}
window.addEventListener('keydown', shortcut, true);
async function openFile() {
  // 인증 팝업은 클릭의 사용자 활성화가 살아 있는 동안 연다.
  const access = native ? await native.pick() : { token: await grant.get() };
  const selected = native ? access?.selected : await pickDriveFile(access.token, config);
  if (!selected) return;
  const priorStatus = byId('status').textContent;
  status('선택한 문서를 여는 중입니다.');
  const opened = await openDriveFile(access.token, selected);
  // 새 문서를 실제로 열 수 있을 때까지 이전 창의 편집본과 Drive ID를 함께 유지한다.
  const mount = document.createElement('div');
  mount.className = 'drive-studio';
  mount.style.visibility = 'hidden';
  container.appendChild(mount);
  let candidate;
  try {
    candidate = await createStudio(mount, { studioUrl: new URL('./studio/cowork-embed.html?chrome=embed', document.baseURI).href,
      renderer: 'canvas2d', requestTimeoutMs: 120000 });
    await candidate.loadFile(opened.bytes, opened.file.name, { skipUnsavedGuard: true, suppressDialogs: true });
    const state = await candidate.getDocumentState();
    if (state.format !== 'hwpx') throw Error('WASM 편집기가 HWPX로 확인한 파일만 원본에 저장할 수 있습니다.');
    if (studio && (await studio.getDocumentState()).dirty && !confirm('현재 편집 내용을 버리고 다른 Drive 문서를 열까요?')) {
      status(priorStatus);
      return;
    }
    const oldMount = studio?.element.parentElement;
    const frame = candidate.element;
    frame.title = opened.file.name;
    frame.contentWindow.addEventListener('keydown', shortcut, true);
    studio?.destroy();
    oldMount?.remove();
    mount.style.visibility = 'visible';
    studio = candidate;
    epoch = state.documentEpoch;
    original = opened.file;
  } finally {
    if (!candidate || candidate !== studio) { candidate?.destroy(); mount.remove(); }
  }
  byId('filename').textContent = original.name; document.title = original.name + ' · Google Drive';
  status(original.canWrite ? '편집을 마치면 ‘Drive 원본에 저장’을 누르세요.' : '읽기 전용 문서입니다. 편집한 사본을 내려받을 수 있습니다.');
}
async function saveFile() {
  if (!original?.canWrite) return;
  const token = await grant.get();
  // 내보내기와 저장 완료 통지 사이에 새 입력을 받지 않는다.
  container.inert = true;
  try {
    const before = await studio.getDocumentState();
    if (before.documentEpoch !== epoch) throw Error('현재 편집 문서와 Drive 원본이 다릅니다. 다시 열어 주세요.');
    const bytes = await studio.exportHwpx();
    const snapshot = await studio.getDocumentState();
    if (snapshot.documentEpoch !== epoch || snapshot.changeSeq !== before.changeSeq) throw Error('내보내는 동안 문서가 바뀌었습니다. 저장을 다시 눌러 주세요.');
    status('Google Drive 원본에 저장하는 중입니다.');
    original = await overwriteDriveFile(token, original, bytes);
    const current = await studio.getDocumentState();
    if (current.documentEpoch === epoch && current.changeSeq === snapshot.changeSeq) await studio.notifySaved(original.name);
    status('Google Drive 원본에 저장했습니다. ' + original.name);
  } finally { container.inert = false; }
}
open.onclick = () => action(openFile);
save.onclick = () => action(saveFile);
download.onclick = () => action(async () => {
  const bytes = await studio.exportHwpx();
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/hwp+zip' }));
  const link = document.createElement('a'); link.href = url; link.download = original.name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
});
init().catch(err => status(err.message, true));
