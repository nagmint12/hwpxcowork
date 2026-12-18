// Google Drive의 바이너리 HWPX와 office 문서를 다룬다. 네트워크 요청은 사용자가 시작한 열기/저장에 한한다.
// 2026-12-02: HWPX 만 받던 것을 DOCX·PPTX·XLSX·PDF·MD·HTML 까지 — office 문서는 편집기 창이 cowork 문서함(office)으로 가져오고,
// 저장은 그 문서의 지금 파일을 같은 Drive 파일에 올린다(google-drive-editor.js). 권한은 그대로 drive.file(고른 파일만).
export const driveScope = 'https://www.googleapis.com/auth/drive.file';
// 종류별 확장자·저장할 때의 Content-Type·내려받은 바이트 검사(zip = PK 묶음, magic = 머리 글자)
export const DRIVE_KINDS = {
  hwpx: { ext: /\.hwpx$/i, type: 'application/hwp+zip', zip: true },
  docx: { ext: /\.docx$/i, type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', zip: true },
  pptx: { ext: /\.pptx$/i, type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', zip: true },
  xlsx: { ext: /\.xlsx$/i, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', zip: true },
  pdf: { ext: /\.pdf$/i, type: 'application/pdf', magic: '%PDF-' },
  md: { ext: /\.(md|markdown)$/i, type: 'text/markdown' },
  html: { ext: /\.html?$/i, type: 'text/html' },
};
export const driveKindOf = name => Object.keys(DRIVE_KINDS).find(k => DRIVE_KINDS[k].ext.test(String(name || ''))) || null;
const KINDS_TEXT = 'HWPX·DOCX·PPTX·XLSX·PDF·MD·HTML';
const files = 'https://www.googleapis.com/drive/v3/files/';
const upload = 'https://www.googleapis.com/upload/drive/v3/files/';
const fields = 'id,name,mimeType,size,version,trashed,capabilities(canDownload,canEdit,canModifyContent)';
const limit = 300 * 1024 * 1024;
const validId = value => typeof value === 'string' && /^[\w-]{1,256}$/.test(value);

export function validateGrant(scope) {
  if (!scope || scope.trim().split(/\s+/).some(value => value !== driveScope)) {
    throw Error('선택한 파일에 대한 Google Drive 권한을 다시 확인해 주세요.');
  }
}

function headers(token, selected) {
  if (!validId(selected.id)) throw Error('Google Picker가 반환한 파일 ID를 확인할 수 없습니다.');
  const result = { Authorization: 'Bearer ' + token };
  if (selected.resourceKey) {
    if (!validId(selected.resourceKey)) throw Error('Drive 파일의 접근 키가 올바르지 않습니다.');
    result['X-Goog-Drive-Resource-Keys'] = selected.id + '/' + selected.resourceKey;
  }
  return result;
}

async function request(url, options) {
  const res = await fetch(url, { cache: 'no-store', credentials: 'omit', ...options });
  if (res.ok) return res;
  const messages = {
    401: 'Google 연결이 만료되었습니다. 같은 작업을 다시 누르면 재인증합니다.',
    403: 'Google에서 이 파일에 대한 접근을 거절했습니다. 파일 권한과 앱 설정을 확인해 주세요.',
    404: 'Drive에서 파일을 찾을 수 없습니다. 파일이 이동·삭제됐거나 권한이 해제됐을 수 있습니다.',
    412: '다른 곳에서 원본을 변경했습니다. 편집본을 내려받은 뒤 최신 파일을 다시 열어 주세요.',
  };
  throw Object.assign(Error(messages[res.status] || 'Google Drive 요청 실패 (HTTP ' + res.status + ')'), { status: res.status });
}

async function metadata(token, selected) {
  const h = headers(token, selected);
  const url = files + selected.id + '?' + new URLSearchParams({ fields, supportsAllDrives: 'true' });
  const res = await request(url, { headers: h });
  const f = await res.json();
  // Google 문서·스프레드시트·프레젠테이션(google-apps)은 파일 바이트가 없어 열지 않는다
  const kind = driveKindOf(f.name);
  if (f.id !== selected.id || f.trashed || !kind || /^application\/vnd\.google-apps\./.test(f.mimeType)) {
    throw Error(`휴지통에 없는 ${KINDS_TEXT} 파일을 선택해 주세요.`);
  }
  const size = Number(f.size);
  if (!f.version || !Number.isSafeInteger(size) || size > limit || size <= 0) throw Error('버전과 크기를 확인할 수 있는 300MB 이하 파일만 열 수 있습니다.');
  return { id: f.id, name: f.name, kind, version: String(f.version), size,
    canWrite: f.capabilities?.canEdit === true && f.capabilities?.canModifyContent !== false,
    canRead: f.capabilities?.canDownload !== false, etag: res.headers.get('ETag'), resourceKey: selected.resourceKey || '' };
}

function sameVersion(previous, current) {
  if (current.version !== previous.version) throw Error('Drive 원본이 변경되었습니다. 편집본을 내려받은 뒤 최신 파일을 다시 열어 주세요.');
}

export async function openDriveFile(token, selected) {
  const file = await metadata(token, selected);
  if (!file.canRead) throw Error('파일 소유자가 다운로드를 허용하지 않았습니다.');
  const res = await request(files + file.id + '?alt=media&supportsAllDrives=true', { headers: headers(token, file) });
  const bytes = new Uint8Array(await res.arrayBuffer());
  const k = DRIVE_KINDS[file.kind];
  const badHead = (k.zip && (bytes[0] !== 0x50 || bytes[1] !== 0x4b)) || (k.magic && [...k.magic].some((c, i) => bytes[i] !== c.charCodeAt(0)));
  if (bytes.length !== file.size || badHead) throw Error(`내려받은 파일이 온전한 ${file.kind.toUpperCase()} 파일인지 확인해 주세요.`);
  sameVersion(file, await metadata(token, file));
  return { file, bytes };
}

export async function overwriteDriveFile(token, original, bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > limit) throw Error('저장할 파일의 크기를 확인해 주세요.');
  const latest = await metadata(token, original);
  sameVersion(original, latest);
  if (!latest.canWrite) throw Error('이 Drive 파일에 대한 수정 권한이 없습니다.');
  const h = { ...headers(token, original), 'Content-Type': DRIVE_KINDS[latest.kind]?.type || 'application/octet-stream' };
  if (latest.etag) h['If-Match'] = latest.etag;
  const res = await request(upload + original.id + '?' + new URLSearchParams({ uploadType: 'media', supportsAllDrives: 'true', fields: 'id,name,version' }),
    { method: 'PATCH', headers: h, body: bytes });
  const saved = await res.json();
  if (saved.id !== original.id || !saved.version) throw Error('Drive 저장 결과를 확인할 수 없습니다. 원본 버전을 확인해 주세요.');
  return { ...latest, name: saved.name || latest.name, version: String(saved.version) };
}
