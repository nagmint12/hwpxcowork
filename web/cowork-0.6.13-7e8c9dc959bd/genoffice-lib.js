// [hwpx-cowork] DOCX·PPTX·PDF 문서(GenOffice 엔진, 2026-11-30 — docs/GENOFFICE_INTEGRATION_2026-11-30.md)를 문서함·탭에 잇는 작은 도우미.
// 서버가 켰을 때만(GET /api/office/config → enabled) 동작한다 — 꺼진 서버·옛 서버에서는 아무것도 하지 않는다(목록·올리기 그대로).
// 탭 화면(genoffice-view.js)은 처음 열 때만 읽는다(defineAsyncComponent — 그 파일에 문제가 있어도 HWPX 화면은 그대로).
import { defineAsyncComponent, reactive } from '/vendor/vue.esm-browser.prod.js';
import { state, api } from './util.js';

export const isOfficeId = (id) => /^o[0-9a-f]{12}$/.test(String(id || ''));

let cfgPromise = null;
/** 서버의 office 설정 { enabled, exts, editable, docsEditor } — 한 번만 묻는다(실패하면 꺼짐) */
export function officeConfig() {
  // 실패(로그인 전 401·서버 재시작 중)는 기억하지 않는다 — 로그인 뒤 다시 물어야 편집기 화면·올리기 확장자가 켜진다(2026-11-30 오후 고침)
  if (!cfgPromise) {
    cfgPromise = api('/api/office/config').then((c) => {
      officeNow.enabled = !!c.enabled; officeNow.exts = c.exts || []; officeNow.files = !!(c.enabled && c.files); officeNow.library = !!(c.enabled && c.library);
      // 글 파일(.py 등 임의 확장자 — 2026-12-05, Android 앱): 서버가 textFiles 를 알려 줄 때만 [파일 열기]가 받아 Markdown 편집기의 텍스트 모드로 연다
      officeNow.textFiles = !!(c.enabled && c.files && c.textFiles);
      // 새 문서 종류 고르기·종류 아이콘·[파일 올리기] 이름(2026-12-01): 서버가 create 를 알려 줄 때만(옛 서버면 지금 화면 그대로)
      officeNow.kinds = Array.isArray(c.create); officeNow.create = c.enabled && Array.isArray(c.create) ? c.create : [];
      return c;
    }, () => { cfgPromise = null; return { enabled: false, exts: [], editable: [], docsEditor: null }; });
  }
  return cfgPromise;
}

/** 지금 아는 설정(아직 안 물었으면 꺼짐) — 템플릿의 accept 같은 동기 자리용.
 *  files: 앱 [파일 열기]가 office 파일도 받아 새 탭으로 여는가(서버가 알려 줄 때만 — 옛 서버에서는 지금 그대로, 2026-11-30 오후) */
export const officeNow = reactive({ enabled: false, exts: [], files: false, library: false, kinds: false, create: [], textFiles: false });
officeConfig();

/** 앱 [파일 열기]에 더할 확장자(서버가 files 를 알려 줄 때만) */
export const officeOpenAccept = () => (officeNow.files ? `,${officeNow.exts.join(',')}${officeNow.textFiles ? ',*/*' : ''}` : '');
/** 앱 [파일 열기]로 고른 파일이 office 문서인가 */
export const officeOpenable = (name) => officeNow.files && (isOfficeFile(name) || (officeNow.textFiles && !/\.(hwpx|hwp)$/i.test(String(name || ''))));

/** GenOffice 편집기 iframe 이 토큰을 주소에 싣지 않고 얻는 손잡이(같은 곳의 부모 창) */
if (typeof window !== 'undefined') window.__hwpxOfficeToken = () => state.token || null;

export function isOfficeFile(name) {
  const m = /\.[^.]+$/.exec(String(name || '').toLowerCase());
  return !!m && officeNow.enabled && officeNow.exts.includes(m[0]);
}

/** 올리기 단추의 accept 에 더할 확장자 */
export const officeAccept = () => (officeNow.enabled ? `,${officeNow.exts.join(',')}` : '');

/**
 * 문서함 목록 꼴로(문서함 표가 쓰는 칸만).
 * 서버가 office 문서의 문서함 관리(이름 바꾸기·옮기기·권한·삭제 — /api/office/:id …)를 알려 주면(library) 권한을 그대로 싣는다.
 * 옛 서버면 보기·편집 권한만(그 단추들이 HWPX 길로 가 실패하지 않게)
 */
export function officeSummary(d) {
  const pending = (d.proposals || []).filter((p) => p.status === 'pending').length;
  const applied = (d.proposals || []).filter((p) => p.status === 'applied').length;
  const open = (d.requests || []).filter((r) => r.status === 'pending' || r.status === 'working').length;
  const manage = officeNow.library;
  const perms = (d.perms || []).filter((p) => (manage ? ['read', 'edit', 'manage', 'delete'] : ['read', 'edit']).includes(p));
  return {
    id: d.id, title: d.title, fileName: `${d.title}.${d.kind}`, office: d.kind,
    createdBy: d.createdBy, createdAt: d.createdAt, updatedAt: d.updatedAt,
    space: d.space, spaceOwner: d.spaceOwner, folderId: d.folderId,
    // PC 폴더 파일이면 local(상태·경로)도 — 문서함의 PC 표지·옮기기 제한·지우기 확인이 HWPX 처럼(2026-12-02)
    ...(d.local ? { local: d.local } : {}),
    perms, ...(manage ? { access: d.access || { custom: false } } : {}),
    // 이름 바꾸기 단추(canRename = canEdit || canConfigure) — HWPX 처럼 수정 또는 관리 권한
    proposals: { pending, applied }, requests: open, version: d.version, canEdit: manage && perms.includes('edit'), canConfigure: manage && perms.includes('manage'),
  };
}

/** 문서 하나의 API 자리 — office 문서는 /api/office/:id, HWPX 는 /api/docs/:id(이름 바꾸기·옮기기·권한·삭제가 같은 꼴) */
export const docApiBase = (id) => `${isOfficeId(id) ? '/api/office' : '/api/docs'}/${encodeURIComponent(id)}`;

/** /api/library 결과에 office 문서를 섞는다(켜졌을 때만, 실패하면 그대로) */
export async function mergeOfficeDocs(lib) {
  const c = await officeConfig();
  if (!c.enabled || !lib) return lib;
  try {
    const { docs } = await api('/api/office');
    lib.docs = [...(lib.docs || []).filter((d) => !isOfficeId(d.id)), ...docs.map(officeSummary)];
  } catch { /* office 목록을 못 읽어도 HWPX 목록은 그대로 */ }
  return lib;
}

/** 문서함 자리(cur — { space, owner, folderId })에 office 파일 올리기 */
export function uploadOffice(file, cur) {
  return file.arrayBuffer().then((body) => uploadOfficeBytes(file.name, body, cur));
}
/** 같은 일 — 바이트로(데스크톱 앱이 넘긴 파일·편집기가 만든 파일) */
export function uploadOfficeBytes(name, body, cur) {
  const q = cur?.folderId ? `folderId=${encodeURIComponent(cur.folderId)}` : `space=${cur?.space === 'public' ? 'public' : 'private'}`;
  return api(`/api/office?${q}`, { method: 'POST', body, raw: true, headers: { 'x-file-name': encodeURIComponent(String(name || 'document')) } });
}

/** 새 office 문서(빈 DOCX·PPTX·XLSX·MD·HTML) — 문서함 자리(cur — { space, owner, folderId })에. 서버가 겹치는 제목이면 '(2)'를 붙인다 */
export function createOfficeDoc(kind, title, cur) {
  const where = cur?.folderId ? { folderId: cur.folderId } : { space: cur?.space === 'public' ? 'public' : 'private', ...(cur?.space === 'private' && cur?.owner ? { owner: cur.owner } : {}) };
  return api('/api/office/new', { method: 'POST', body: { kind, title, ...where } });
}

/** 올리기 단추가 받는 종류 글(HWPX·HWP·DOCX·PPTX… — 단추 title) */
export function uploadKindsText(hwp) {
  const office = officeNow.enabled ? officeNow.exts.filter((e) => !['.markdown', '.htm'].includes(e)).map((e) => e.slice(1).toUpperCase()) : [];
  return [hwp ? 'HWPX·HWP' : 'HWPX', ...office].join('·');
}

/** 탭 화면(처음 열 때 읽는다) */
export const GenofficeViewAsync = defineAsyncComponent(() => import('./genoffice-view.js').then((m) => m.GenofficeView));
