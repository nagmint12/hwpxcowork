// AI 세션 설정(2026-12-23 사용자 지시) — 서버(server/ai-sessions.js)와 실행기(server/runner-sessions.js)가 함께 쓰는 순수 함수.
//   mode        'file' = 파일마다 세션 하나(기본) · 'all' = 내 모든 문서를 한 세션으로
//   root        세션 폴더를 두는 자리(실행기 PC 의 절대 경로). 비우면 실행기의 기본 폴더(<홈>/hwpx-cowork-work)
//   permissions 내 요청을 처리하는 실행에만 쓰는 권한(남의 요청은 늘 예전처럼 임시 폴더·셸 없음):
//               shell 명령·코드 실행 · web 웹 검색·받기 · files 'work'(세션 폴더만)·'folders'(folders 도)·'all'(PC 전체) · folders 절대 경로 목록
//               mcp 개인 MCP · skills 개인 스킬 · agents 하위 에이전트(Claude Code·Codex 만 — server/runner-personal.js)
export const SESSION_MODES = Object.freeze(['file', 'all']);
export const FILE_SCOPES = Object.freeze(['work', 'folders', 'all']);
export const FOLDERS_MAX = 10;
export const PATH_MAX = 240;
export const DEFAULT_PERMISSIONS = Object.freeze({ shell: true, web: true, files: 'work', folders: Object.freeze([]), mcp: false, skills: false, agents: false });
// 값이 빠졌을 때의 바탕 — 개인 도구는 끔(옛 저장 값·받지 못한 값이 저절로 켜지지 않게)
export const DEFAULT_PREFS = Object.freeze({ mode: 'file', root: '', permissions: DEFAULT_PERMISSIONS });
// 새 사용자의 첫 설정(2026-12-23 사용자 지시 '새로운 사용자가 들어올 때 이렇게') — 개인 도구 셋도 켬. 누가 새 사용자인지는 server/ai-sessions.js
export const NEW_USER_PREFS = Object.freeze({ ...DEFAULT_PREFS, permissions: Object.freeze({ ...DEFAULT_PERMISSIONS, mcp: true, skills: true, agents: true }) });

/** 절대 경로 꼴(드라이브 `C:\…`·네트워크 `\\서버\공유\…`·POSIX `/…`) — 제어 문자·따옴표·와일드카드·`..` 는 받지 않는다. 드라이브 뿌리만 준 값은 rootOnly */
export function cleanPath(value) {
  const s = String(value ?? '').trim();
  // eslint-disable-next-line no-control-regex
  if (!s || s.length > PATH_MAX || /[\u0000-\u001f"<>|?*]/.test(s)) return null;
  if (!/^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+|\/)/.test(s) || s.split(/[\\/]+/).includes('..')) return null;
  if (/:/.test(s.replace(/^[A-Za-z]:/, ''))) return null;   // 대체 스트림(파일:이름)
  return s;
}

/** 설정 정리. strict 면 틀린 값에 { field, value } 를 담아 던지고, 아니면 기본값으로 */
export function cleanPrefs(input, base = DEFAULT_PREFS, { strict = false } = {}) {
  const src = input && typeof input === 'object' ? input : {}; const p = src.permissions && typeof src.permissions === 'object' ? src.permissions : {};
  const bad = (field, value) => { if (strict) throw Object.assign(new Error(`세션 설정 값이 올바르지 않습니다: ${field}`), { code: 'BAD_AI_SESSION', field, value }); };
  const pick = (value, list, old, field) => { if (value === undefined) return old; if (list.includes(value)) return value; bad(field, value); return old; };
  const flag = (value, old, field) => { if (value === undefined) return old; if (typeof value === 'boolean') return value; bad(field, value); return old; };
  let root = base.root;
  if (src.root !== undefined) { if (src.root === null || String(src.root).trim() === '') root = ''; else { const c = cleanPath(src.root); if (c) root = c; else bad('root', src.root); } }
  let folders = [...base.permissions.folders];
  if (p.folders !== undefined) {
    if (!Array.isArray(p.folders) || p.folders.length > FOLDERS_MAX) bad('folders', p.folders);
    else { folders = []; for (const f of p.folders) { if (String(f ?? '').trim() === '') continue; const c = cleanPath(f); if (!c) { bad('folders', f); continue; } if (!folders.includes(c)) folders.push(c); } }
  }
  return { mode: pick(src.mode, SESSION_MODES, base.mode, 'mode'), root,
    permissions: { shell: flag(p.shell, base.permissions.shell, 'shell'), web: flag(p.web, base.permissions.web, 'web'), files: pick(p.files, FILE_SCOPES, base.permissions.files, 'files'), folders,
      mcp: flag(p.mcp, base.permissions.mcp, 'mcp'), skills: flag(p.skills, base.permissions.skills, 'skills'), agents: flag(p.agents, base.permissions.agents, 'agents') } };
}

/** 첫 입력에 붙이는 권한 안내 — 기본과 다른 것만 */
export function permissionNote(permissions, extra = []) {
  if (!permissions) return '';
  return [
    permissions.shell ? '' : '이 사용자는 명령·코드 실행을 꺼 두었습니다. 코드가 필요하면 파일로 써 두고 실행하지 못했다고 알립니다.',
    permissions.web ? '' : '이 사용자는 웹 검색·받기를 꺼 두었습니다. 지시·문서·첨부·작업 폴더의 자료로 처리합니다.',
    permissions.files === 'folders' && extra.length ? `작업 폴더 밖에서는 사용자가 지정한 폴더를 읽고 쓸 수 있습니다: ${extra.join(' · ')}` : '',
    permissions.files === 'all' ? '이 사용자는 이 PC 전체의 파일 접근을 허용했습니다. 지시에 필요한 파일만 다루고, 작업 폴더 밖의 파일을 지우거나 덮어써야 하면 먼저 ask 로 확인합니다.' : '',
  ].filter(Boolean).join(' ');
}

/** 이 실행이 세션 폴더 밖에서 쓸 수 있는 폴더(files 에 맞춰) — 'all' 은 있는 드라이브 뿌리들(existing 이 고른다) */
export function extraFolders(permissions, { platform = process.platform, existing = () => true } = {}) {
  if (permissions.files === 'folders') return permissions.folders.filter((f) => existing(f));
  if (permissions.files !== 'all') return [];
  if (platform !== 'win32') return ['/'];
  return [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((c) => `${c}:\\`).filter((f) => existing(f));
}
