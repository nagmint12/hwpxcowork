// [hwpx-cowork] 2026-12-27 시험을 기록 없이 직접 돌리는 명령을 막는다(사용자 지시 — 모든 시험은 scripts/test-run.mjs 로 돌려 test-lab/ 에 남긴다).
// .claude/settings.json 의 PreToolUse 훅이 부른다: stdin = { tool_name, tool_input: { command } }. 막을 때만 deny 를 내고, 그 밖에는 아무것도 하지 않는다.
// 막는 것: node --test · cargo test(--no-run 은 됨) · tests/·test-lab/cases/ 의 시험 파일을 node·python 으로 직접 · python -m unittest|pytest
//          · 엔진 판을 견주어 판정하는 도구(JUDGES — 새 판정 도구를 만들면 여기에 더한다)
// 못 막는 것(알고 둔 한계): 다른 스크립트(.sh·.mjs) 안에서 부르는 시험. 읽다가 실패하면 막지 않는다(작업을 멈추게 하지 않으려고).
import { fileURLToPath } from 'node:url'; import path from 'node:path';
// tests/ 에 있지만 시험이 아니라 도구인 것
const TOOLS = /(^|\/)tests\/(inspect_hwpx|flatten|compare_saved|compare_with_hangul|hangul_page_images|native_clipboard_\w+|clipboard_matrix)\.(mjs|py)$/;
const TESTS = /(^|\/)(tests|test-lab\/cases\/[\w-]+)\/[^/]+\.(mjs|js|py)$/;

// artifacts/ 에 두고 엔진 후보를 판정하는 도구(2026-12-27 한 세션의 판정 12번이 DB 밖에만 남은 일). reg.mjs 의 diff(저장된 결과 견주기)·part(안에서 부르는 조각)는 된다
const JUDGES = /(^|\/)(reg|judge)\.mjs$|(^|\/)(ol|regression-ab)\.sh$/;
const judges = (f, sub) => JUDGES.test(f) && !(/reg\.mjs$/.test(f) && /^(diff|part)$/.test(sub ?? ''));

/** 셸 글 → 명령마다 낱말들. 따옴표 안은 한 낱말, heredoc 본문은 버린다, $( … )·역따옴표 안도 명령으로 본다 */
export function split(src) {
  const text = String(src).replace(/<<-?\s*(['"]?)([\w가-힣]+)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2(?=\n|$)/g, '$3').replace(/@'\r?\n[\s\S]*?\r?\n'@/g, "''").replace(/[\\`]\r?\n/g, ' ');
  const out = [[]]; const inner = []; let w = null; const end = () => { if (w !== null) out.at(-1).push(w); w = null; }; const next = () => { end(); if (out.at(-1).length) out.push([]); };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'") { const j = text.indexOf("'", i + 1); w = (w ?? '') + text.slice(i + 1, j < 0 ? undefined : j); i = j < 0 ? text.length : j; continue; }
    if (c === '"') { let j = i + 1; while (j < text.length && text[j] !== '"') j += text[j] === '\\' && /["\\$`]/.test(text[j + 1] ?? '') ? 2 : 1; const s = text.slice(i + 1, j); for (const m of s.matchAll(/\$\(([^()]*)\)/g)) inner.push(m[1]); w = (w ?? '') + s; i = j; continue; }
    if (/\s/.test(c)) { if (c === '\n') next(); else end(); continue; }
    if (c === '#' && w === null) { const j = text.indexOf('\n', i); i = j < 0 ? text.length : j - 1; continue; }
    if (c === '(' && /^\w+\+?=$/.test(w ?? '')) { const j = text.indexOf(')', i); i = j < 0 ? text.length : j; continue; }   // 배열 대입 FILES=(a b) 의 안은 명령이 아니다
    if (/[;&|(){}`]/.test(c) || (c === '$' && text[i + 1] === '(')) { if (c === '&' && /[<>]$/.test(w ?? '')) { w += c; continue; } if ((c === '{' || c === '}') && w !== null) { w += c; continue; } next(); if (c === '$') i++; continue; }
    w = (w ?? '') + c;
  }
  next(); return [...out.filter((x) => x.length), ...inner.flatMap(split)];
}

const base = (x) => x.replaceAll('\\', '/').split('/').pop().toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
/** 이 명령이 시험을 직접 돌리는가 → 바꿔 쓸 명령 | null */
export function direct(words) {
  let a = words.slice(); const quote = (x) => (/[\s"'*$|&;<>()]/.test(x) ? `"${x.replaceAll('"', '\\"')}"` : x);
  const clean = (l) => { const k = l.findIndex((x) => /^\d?>/.test(x)); return (k < 0 ? l : l.slice(0, k)); }; const via = (l) => `node scripts/test-run.mjs -- ${clean(l).map(quote).join(' ')}`;
  for (;;) {
    while (a.length && /^[A-Za-z_]\w*=/.test(a[0])) a.shift();
    const p = a[0] && base(a[0]);
    if (['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', 'time', 'nohup', 'exec', 'command', 'start'].includes(p)) { a.shift(); continue; }
    if (p === 'timeout' || p === 'nice' || p === 'env') { a.shift(); while (a.length && (/^-/.test(a[0]) || (p === 'timeout' && /^[\d.]+[smhd]?$/.test(a[0])) || (p === 'nice' && /^\d+$/.test(a[0])))) a.shift(); continue; }
    if (p === 'cmd') { const k = a.findIndex((x) => /^\/c$/i.test(x)); if (k < 0) return null; a = a.slice(k + 1); if (a.length === 1) return split(a[0]).map(direct).find(Boolean) ?? null; continue; }
    if (['bash', 'sh', 'powershell', 'pwsh'].includes(p)) { const k = a.findIndex((x) => /^-(l?c|command)$/i.test(x)); if (k >= 0) return split(a.slice(k + 1).join(' ')).map(direct).find(Boolean) ?? null; const s = a.slice(1).findIndex((x, i) => !/^[-+]/.test(x) && !/^[-+][oO]$/.test(a[i])) + 1; return s > 0 && !a.slice(1, s).some((x) => /^-\w*n/.test(x)) && judges(a[s].replaceAll('\\', '/')) ? via(a) : null; }
    break;
  }
  if (!a.length) return null; const p = base(a[0]); if ((p === 'source' || a[0] === '.') && judges((a[1] ?? '').replaceAll('\\', '/'))) return via(['bash', ...a.slice(1)]); const rest = a.slice(1); if (judges(a[0].replaceAll('\\', '/'))) return via(['bash', ...a]);
  if (p === 'cargo') { const sub = rest.find((x) => !/^[-+]/.test(x)); return (sub === 'test' || sub === 't' || sub === 'nextest') && !rest.includes('--no-run') ? via(a) : null; }
  if (/^node(\d+)?$/.test(p)) {
    for (let i = 0; i < rest.length; i++) {
      const x = rest[i];
      if (/^(-e|-p|--eval|--print|-c|--check)$/.test(x)) return null;
      if (x === '--test' || /^--test-/.test(x)) { const f = clean(rest).filter((y) => !y.startsWith('-') && /\.(mjs|js)$/.test(y)); if (clean(rest).some((y) => /\.[cm]?ts$/.test(y))) return via(a); return f.length ? `node scripts/test-run.mjs ${f.map(quote).join(' ')}` : 'node scripts/test-run.mjs'; }
      if (/^(--import|--require|-r|--loader|--input-type|--max-old-space-size|--env-file)$/.test(x)) { i++; continue; }
      if (x.startsWith('-')) continue;
      const f = x.replaceAll('\\', '/'); if (judges(f, rest[i + 1])) return via(a); if (!TESTS.test(f) || TOOLS.test(f)) return null; return /\.test\.mjs$/.test(f) ? `node scripts/test-run.mjs ${quote(x)}` : via(a);
    }
    return null;
  }
  if (/^(python[\d.]*|py)$/.test(p)) {
    for (let i = 0; i < rest.length; i++) {
      const x = rest[i]; if (x === '-c') return null; if (x === '-m') return /^(unittest|pytest)$/.test(rest[i + 1] ?? '') ? via(a) : null; if (x.startsWith('-')) continue;
      const f = x.replaceAll('\\', '/'); if (/(^|\/)hidden-desktop\.py$/.test(f)) { const k = rest.indexOf('--'); return k >= 0 && direct(rest.slice(k + 1)) ? via(a) : null; }
      return TESTS.test(f) && !TOOLS.test(f) ? via(a) : null;
    }
  }
  return p === 'pytest' ? via(a) : null;
}
export const check = (command) => split(command ?? '').map(direct).find(Boolean) ?? null;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let s = ''; process.stdin.setEncoding('utf8'); for await (const x of process.stdin) s += x;
  let use = null; try { use = check(JSON.parse(s).tool_input?.command); } catch { /* 막지 않는다 */ }
  if (use) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `시험을 직접 돌리면 기록이 남지 않아 막았습니다(2026-12-27 사용자 지시). 이렇게 돌리세요: ${use}\n(실행기는 저장소 루트에서 돕니다 — cd 한 폴더에서 돌리던 것이면 경로를 루트부터 적으세요.)\n이미 돌린 시험의 결과는 node scripts/test-db.mjs(find·info·latest)에서 봅니다. 규칙: .claude/rules/testing.md 맨 위. 같은 시험을 다른 방법으로 돌아서 돌리지 마세요.` } }));
}
