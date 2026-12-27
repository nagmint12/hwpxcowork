// [hwpx-cowork] 2026-12-27 시험 원천 DB · 실행 DB(사용자 지시 — 모든 시험에 고유번호를 주고, 돌린 결과는 로그처럼 쌓아 두고 거기서 본다).
// 자리는 test-lab/ (작업 폴더 artifacts/ 가 아니다):
//   test-lab/catalog.db  원천 — 시험 하나 = 한 줄: 고유번호 test_no(T00001) · 종류 · 설명 · 목적(purpose) · 누가 추가했나(added_by) · 돌리는 방법 · 상태(쓰는중|기존실패|낡음|없어짐)와 까닭·근거
//   test-lab/runs.db     실행 — test_run(실행 한 번 — 누가 ran_by·왜 note) · test_log(마스터 로그: 시험 하나를 한 번 돌린 것 = 한 줄. 더하기만 한다)
//   test-lab/papers/     시험지 — 돌린 때의 시험 코드와 시험 문서 사본(내용 해시로 한 벌만, 5MB 넘으면 원래 자리와 해시만). 어느 실행이 무엇을 썼는지는 run_paper
//   test-lab/results/run-<번호>/  결과 — 화면 출력 원문 output*.log · 요약 summary.txt · 시험이 남긴 파일 files/(시험은 환경 변수 HWPX_TEST_OUT 폴더에 쓴다)
//   test-lab/cases/<종류 폴더>/  고치는 동안 만든 작은 시험(엔진·서버·MCP …) · test-lab/index.html  표로 보기
// 시험은 scripts/test-run.mjs 로 돌린다(처음 보는 시험은 저절로 원천에 번호가 생긴다).
//   node scripts/test-db.mjs                     마지막 실행 요약 + 봐야 할 실패
//   node scripts/test-db.mjs runs [개수] · show <실행번호>
//   node scripts/test-db.mjs latest              시험마다 마지막 결과(성공 아닌 것)
//   node scripts/test-db.mjs info <T번호>         그 시험의 원천 기록과 최근 실행
//   node scripts/test-db.mjs find <글>            번호·이름·파일·설명으로 찾기
//   node scripts/test-db.mjs purpose <T번호…> "<목적>" ["<추가한 사람>"]     목적(과 추가한 사람)을 적는다
//   node scripts/test-db.mjs new <종류> <파일이름> "<설명>" "<목적>"     작은 시험 틀을 test-lab/cases/ 에 만든다
//   node scripts/test-db.mjs describe <T번호> "<설명>" ["<방법>"]
//   node scripts/test-db.mjs mark <낡음|기존실패|해제> <T번호…> "<까닭>" ["<근거>"]
//   node scripts/test-db.mjs sql "<select …>" · html
// 판정(verdict): 성공 | 실패(새로 봐야 함) | 기존실패(전부터 실패) | 낡음(무시해도 되는 시험) | 건너뜀 | 할일(todo)
// 낡음 = 시험 쪽이 틀렸음(없어진 것을 찾는 등)을 확인하고 근거를 적은 것만 — '전에도 실패했다'는 기존실패다. 위 시험에 단 표시는 그 안 시험에도 걸린다.
import fs from 'node:fs'; import path from 'node:path'; import { createHash } from 'node:crypto'; import { fileURLToPath } from 'node:url';
const warn = process.emitWarning; process.emitWarning = (w, ...a) => { if (!/SQLite/.test(String(w?.message ?? w))) warn.call(process, w, ...a); };
const { DatabaseSync } = await import('node:sqlite');
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DIR = process.env.HWPX_TEST_LAB_DIR || path.join(ROOT, 'test-lab');
export const VERDICTS = ['성공', '실패', '기존실패', '낡음', '건너뜀', '할일'];
/** 종류: [이름, cases 폴더, 파일 이름 앞글자] — 위에서부터 처음 맞는 것 */
const KINDS = [
  ['시험 도구', 'tools', /^test_(lab|guard|db|run)/],
  ['기관 서식', 'agency', /^(agency|standard|example|skill|fill|toc|master_cache|fit_example|late_style)/], ['조판', 'layout', /^(layout|h2022|page|split|tighten|glyph|native|progressive|chart|figure|canvas_metrics|captions_notes|caption_no|automatic_number|numbering_display|equation_props|empty_object|large_objects|masterpage|replace_shape|structural|preview_paint|last_page|hft_ttf|rhwp_original|asan_)/], ['MCP·AI 도구', 'mcp', /^(mcp|ai_|edit|dry|request|proposal|propose|tsv|api_mcp|preview_figure|insert_after_sep|finish_answer|final_review|full_report|document_read|model_lists|agent_errors)/],
  ['실시간·공동 편집', 'collab', /^(live|collab|memo|resolve|apply|paragraph|api_live|api_cr|api_memo|adopt|history|annotations|refmap|departure)/], ['서식', 'format', /^(format|font|style|formatting|woff2)/],
  ['편집기', 'editor', /^(studio|caret|clipboard|codes|code_|hancom|editor|viewer|delete|copy|hyperlink|paste_format|run_direct|select_all|deferred_body|hwpctl)/], ['문서 엔진', 'engine', /^(engine|section|header|object|objects|picture|table|cell|hp_|doc_|shape|textart|textbox|hangul|accept|import|export|store|hwpx|container|crossref|field_fill|hwp_import)/],
  ['튜토리얼', 'tutorial', /^tutorial/], ['PDF·Office', 'office', /^(pdf|office|docx|pptx|xlsx)/], ['실행기', 'runner', /^(worker|runner|codex|claude|google|connections|guided|personal|local_chatgpt|automation|usage|telemetry|cli_update|anthropic|restart_runtime|quick_tunnel|self_issue)/],
  ['설치·배포', 'release', /^(desktop|macos|windows|installer|package|bundle|release|browser|drive|mobile|version|public|install|android)/], ['화면', 'ui', /^(web|menu|ui_|view|chat|manual|onboarding|new_|util|touch|intro|library_view|motion|login_tutorial|folder_delete)/], ['서버', 'server', /^(server|admin|api|local|upload|token|oauth|work|archive|attachments|client_log|demo|fs_safe|instruction|json|meta_cache|open_payload|queue|share|static)/],
];
export function kindOf(file) {
  const f = String(file || ''); const m = /^test-lab\/cases\/([^/]+)\//.exec(f); if (m) return KINDS.find((k) => k[1] === m[1])?.[0] ?? '기타';
  if (f.startsWith('vendor/rhwp') || f === 'cargo') return '조판 엔진(Rust)'; if (f.startsWith('integrations/genoffice')) return 'PDF·Office';
  const b = path.basename(f); return KINDS.find((k) => k[2].test(b))?.[0] ?? '기타';
}

/** 이 PC 의 시각 'YYYY-MM-DD HH:MM:SS' */
export const stamp = (ms = Date.now()) => { const d = new Date(ms); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
export const relFile = (f) => { if (!f) return ''; let x = String(f); if (x.startsWith('file:')) x = fileURLToPath(x); const r = path.relative(ROOT, path.resolve(ROOT, x)); return (r.startsWith('..') ? x : r).replaceAll('\\', '/'); };

/** 누가: HWPX_TEST_BY(사람·에이전트 이름) → Claude·Codex 세션 → 이 PC 의 사용자. 이메일·계정 번호는 적지 않는다 */
export const whoAmI = () => { const e = process.env; if (e.HWPX_TEST_BY) return e.HWPX_TEST_BY; if (e.CLAUDE_CODE_SESSION_ID) return `Claude 세션 ${e.CLAUDE_CODE_SESSION_ID.slice(0, 8)}`; const c = e.CODEX_SESSION_ID || e.CODEX_THREAD_ID; if (c || Object.keys(e).some((k) => k.startsWith('CODEX_'))) return `Codex${c ? ` 세션 ${c.slice(0, 8)}` : ''}`; return e.USERNAME || e.USER || '모름'; };

export function openDb() {
  fs.mkdirSync(DIR, { recursive: true });
  const db = new DatabaseSync(path.join(DIR, 'runs.db'));
  db.exec(`PRAGMA busy_timeout = 30000; PRAGMA journal_mode = WAL; ATTACH DATABASE '${path.join(DIR, 'catalog.db').replaceAll("'", "''")}' AS cat; PRAGMA cat.journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS cat.test_catalog (test_id INTEGER PRIMARY KEY AUTOINCREMENT, test_no TEXT GENERATED ALWAYS AS (printf('T%05d', test_id)) VIRTUAL, file TEXT NOT NULL, name TEXT NOT NULL, depth INTEGER NOT NULL DEFAULT 0,
    kind TEXT NOT NULL, description TEXT, method TEXT NOT NULL, status TEXT NOT NULL DEFAULT '쓰는중' CHECK (status IN ('쓰는중','기존실패','낡음','없어짐')), status_reason TEXT, status_evidence TEXT, status_at TEXT, first_seen TEXT NOT NULL, last_seen TEXT, UNIQUE (file, name));
  CREATE TABLE IF NOT EXISTS test_run (run_id INTEGER PRIMARY KEY AUTOINCREMENT, started_at TEXT NOT NULL, finished_at TEXT, duration_ms INTEGER, command TEXT, note TEXT, node TEXT, engine TEXT, status TEXT NOT NULL, exit_code INTEGER);
  CREATE TABLE IF NOT EXISTS test_log (log_id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL REFERENCES test_run(run_id), test_id INTEGER NOT NULL, started_at TEXT NOT NULL, finished_at TEXT NOT NULL, duration_ms REAL,
    result TEXT NOT NULL, verdict TEXT NOT NULL, reason TEXT, error TEXT, source TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS run_paper (run_id INTEGER NOT NULL REFERENCES test_run(run_id), file TEXT NOT NULL, role TEXT NOT NULL, paper TEXT NOT NULL, sha256 TEXT, bytes INTEGER, stored TEXT, PRIMARY KEY (run_id, file, paper));
  CREATE INDEX IF NOT EXISTS test_log_test ON test_log(test_id, log_id); CREATE INDEX IF NOT EXISTS test_log_run ON test_log(run_id, verdict);
  `);
  // 뒤에 더한 칸(2026-12-27): 목적·추가한 사람·돌린 사람 — 먼저 만든 DB 에는 여기서 붙인다
  for (const [schema, table, col] of [['cat', 'test_catalog', 'purpose'], ['cat', 'test_catalog', 'added_by'], ['main', 'test_run', 'ran_by']]) if (!db.prepare(`PRAGMA ${schema}.table_info(${table})`).all().some((c) => c.name === col)) try { db.exec(`ALTER TABLE ${schema}.${table} ADD COLUMN ${col} TEXT`); } catch (e) { if (!/duplicate column/.test(e.message)) throw e; }
  db.exec(`CREATE TRIGGER IF NOT EXISTS test_log_keep BEFORE DELETE ON test_log BEGIN SELECT RAISE(ABORT, 'test_log 는 지우지 않는다'); END;
  CREATE TRIGGER IF NOT EXISTS test_log_same BEFORE UPDATE ON test_log BEGIN SELECT RAISE(ABORT, 'test_log 는 고치지 않는다'); END;
  CREATE TEMP VIEW log_all AS SELECT l.*, c.test_no, c.file, c.name, c.depth, c.kind, c.description, c.purpose, c.added_by, c.method, c.status FROM main.test_log l JOIN cat.test_catalog c USING (test_id);
  CREATE TEMP VIEW log_latest AS SELECT * FROM log_all WHERE log_id IN (SELECT max(log_id) FROM main.test_log GROUP BY test_id);`);
  return db;
}

// ── 원천에 올리기: 설명 = 시험 바로 위 주석, 없으면 파일 머리 주석 ──
const sources = new Map();
const lines = (file) => { if (!sources.has(file)) { let t = []; try { t = fs.readFileSync(path.resolve(ROOT, file), 'utf8').split(/\r?\n/); } catch { /* 파일이 아닌 시험 */ } sources.set(file, t); } return sources.get(file); };
const clean = (x) => x.replace(/^\s*(\/\/+|\/?\*+\/?|#)\s?/, '').replace(/\*\/\s*$/, '').trim();
function describe(file, line) {
  const L = lines(file); const isC = (x) => /^\s*(\/\/|\/?\*|#(?!!))/.test(x ?? ''); const near = [];
  if (line > 1) for (let i = line - 2; i >= 0 && isC(L[i]) && near.length < 6; i--) near.unshift(clean(L[i]));
  const top = []; for (let i = 0; i < L.length && top.length < 6; i++) { if (isC(L[i])) top.push(clean(L[i])); else if (top.length || (L[i].trim() && !/^['"]use|^#!|^import/.test(L[i]))) break; }
  const own = near.filter(Boolean).join(' '); const head = top.filter(Boolean).join(' '); return ((own && own !== head ? own + (head ? ' / 파일: ' + head : '') : head) || '').slice(0, 900) || null;
}

/** 파일 머리의 '// 목적: …'·'// 추가: …' 줄 */
const headLine = (file, key) => { for (const x of lines(file).slice(0, 12)) { const m = new RegExp(`^\\s*(?://|#)\\s*${key}:\\s*(.+)$`).exec(x); if (m) return m[1].trim(); } return null; };

/** 쓰는 이: 실행 하나에 시험을 더한다 */
export class TestLog {
  constructor({ command = '', note = null, startedAt = Date.now(), source = 'node:test', runId = null, engine = null, by = whoAmI(), purpose = null } = {}) {
    this.by = by; this.purpose = purpose; const db = this.db = openDb(); this.t0 = startedAt; this.source = source; this.dup = new Map();
    this.runId = runId ?? Number(db.prepare('INSERT INTO test_run (started_at, command, note, node, engine, status, ran_by) VALUES (?,?,?,?,?,?,?)').run(stamp(startedAt), command, note, process.version, engine, '도는 중', by).lastInsertRowid);
    this._log = db.prepare('INSERT INTO test_log (run_id, test_id, started_at, finished_at, duration_ms, result, verdict, reason, error, source) VALUES (?,?,?,?,?,?,?,?,?,?)');
    this._get = db.prepare('SELECT * FROM cat.test_catalog WHERE file = ? AND name = ?');
    this._new = db.prepare('INSERT INTO cat.test_catalog (file, name, depth, kind, description, method, first_seen, last_seen, purpose, added_by) VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT (file, name) DO NOTHING');
    this._seen = db.prepare("UPDATE cat.test_catalog SET last_seen = ?, status = CASE status WHEN '없어짐' THEN '쓰는중' ELSE status END WHERE test_id = ?");
  }
  /** 시험 한 번. name = 겹친 시험은 '위 > 아래'. 같은 파일에 같은 이름이 또 나오면 ' (2)' */
  add({ file = '', name, depth = 0, line = 0, result, durationMs = 0, finishedAt = Date.now(), error = null, method = null, description = null }) {
    const f = relFile(file) || '(파일 모름)'; const k = f + '|' + name; const nth = (this.dup.get(k) || 0) + 1; this.dup.set(k, nth); const nm = nth > 1 ? `${name} (${nth})` : name;
    let c = this._get.get(f, nm);
    if (!c) { this._new.run(f, nm, depth, kindOf(f), description ?? describe(f, line), method ?? '', stamp(finishedAt), stamp(finishedAt), headLine(f, '목적') ?? this.purpose, headLine(f, '추가') ?? this.by); c = this._get.get(f, nm); if (!method) this.db.prepare('UPDATE cat.test_catalog SET method = ? WHERE test_id = ?').run(`node scripts/test-run.mjs ${c.test_no}`, c.test_id); }
    else this._seen.run(stamp(finishedAt), c.test_id);
    let verdict = { pass: '성공', skip: '건너뜀', todo: '할일', fail: '실패' }[result]; let reason = null;
    if (result === 'fail') { const parts = nm.split(' > '); for (let i = parts.length; i > 0; i--) { const u = this._get.get(f, parts.slice(0, i).join(' > ')); if (u && (u.status === '낡음' || u.status === '기존실패')) { verdict = u.status; reason = u.status_reason; break; } } }
    this._log.run(this.runId, c.test_id, stamp(finishedAt - durationMs), stamp(finishedAt), Math.round(durationMs * 100) / 100, result, verdict, reason, error ? String(error).slice(0, 4000) : null, this.source);
    return verdict;
  }
  batch(fn) { this.db.exec('BEGIN IMMEDIATE'); try { fn(); this.db.exec('COMMIT'); } catch (e) { this.db.exec('ROLLBACK'); throw e; } }
  finish({ status = '끝', exitCode = null, finishedAt = Date.now() } = {}) {
    this.db.prepare('UPDATE test_run SET finished_at = ?, duration_ms = ?, status = ?, exit_code = ? WHERE run_id = ?').run(stamp(finishedAt), Math.round(finishedAt - this.t0), status, exitCode, this.runId); this.db.close();
  }
}
export const resultDir = (runId) => path.join(DIR, 'results', 'run-' + String(runId).padStart(5, '0'));
/** 시험지 남기기: 시험 파일과 그 글에 이름이 나오는 시험 문서(tests/fixtures 등). 폴더째 읽는 시험은 폴더 이름만 */
export function keepPapers(db, runId, files) {
  const EXT = /[\w가-힣./() -]+\.(?:hwpx?|json|png|jpe?g|webp|docx|pptx|xlsx|pdf|html?|txt|xml|svg|csv|md|mjs|py)\b/g; const memo = new Map();
  const put = db.prepare('INSERT OR IGNORE INTO run_paper VALUES (?,?,?,?,?,?,?)');
  const keep = (abs) => {
    if (memo.has(abs)) return memo.get(abs); const st = fs.statSync(abs); let r;
    if (st.isDirectory()) r = { sha: null, bytes: null, stored: null };
    else {
      const body = fs.readFileSync(abs); const sha = createHash('sha256').update(body).digest('hex'); let stored = null;
      if (st.size <= 5 * 1048576) { const to = path.join(DIR, 'papers', sha.slice(0, 2), sha.slice(0, 12) + '-' + path.basename(abs)); if (!fs.existsSync(to)) { fs.mkdirSync(path.dirname(to), { recursive: true }); const tmp = `${to}.${process.pid}.tmp`; fs.writeFileSync(tmp, body); fs.renameSync(tmp, to); } stored = relFile(to); }
      r = { sha, bytes: st.size, stored };
    }
    memo.set(abs, r); return r;
  };
  const rows = [];
  for (const f of new Set(files)) {
    const abs = path.resolve(ROOT, f); if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) continue; const me = relFile(abs); rows.push([me, '시험', me, keep(abs)]);
    const src = fs.readFileSync(abs, 'utf8'); const seen = new Set([abs]);
    for (const x of new Set([...(src.match(EXT) || []), ...[...src.matchAll(/fixtures[\\/]([\w-]+(?:[\\/][\w-]+)*)/g)].map((m) => 'tests/fixtures/' + m[1])])) for (const base of ['tests/fixtures', 'tests', '.', path.relative(ROOT, path.dirname(abs))]) {
      const q = path.resolve(ROOT, base, x.trim()); if (seen.has(q) || !q.startsWith(ROOT + path.sep) || !fs.existsSync(q)) continue; const r = relFile(q);
      if (!/^(tests|test-lab|artifacts|integrations\/genoffice\/tests|server\/templates)\//.test(r) || /node_modules|\.git\//.test(r)) continue; seen.add(q); rows.push([me, fs.statSync(q).isDirectory() ? '폴더' : /\.(mjs|py)$/.test(r) ? '받침' : '시험 문서', r, keep(q)]); break;
    }
  }
  db.exec('BEGIN IMMEDIATE'); try { for (const [f, role, r, k] of rows) put.run(runId, f, role, r, k.sha, k.bytes, k.stored); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
  return rows.length;
}
/** 파일째 돌렸는데 나오지 않은 시험 = 없어짐(다시 나오면 저절로 쓰는중). files = 이름 거르기 없이 끝까지 돈 파일 */
export function markGone(db, runId, files) {
  let n = 0; const at = stamp();
  for (const f of files) n += Number(db.prepare(`UPDATE cat.test_catalog SET status = '없어짐', status_reason = '실행 #' || ? || ' 에서 이 파일을 모두 돌렸는데 나오지 않음', status_at = ? WHERE file = ? AND status = '쓰는중' AND test_id NOT IN (SELECT test_id FROM main.test_log WHERE run_id = ?) AND EXISTS (SELECT 1 FROM main.test_log l JOIN cat.test_catalog c USING (test_id) WHERE l.run_id = ? AND c.file = ?)`).run(runId, at, f, runId, runId, f).changes);
  return n;
}

const dur = (ms) => (ms == null ? '-' : ms < 1000 ? `${Math.round(ms)}ms` : ms < 60000 ? `${(ms / 1000).toFixed(1)}초` : `${Math.floor(ms / 60000)}분 ${Math.round(ms % 60000 / 1000)}초`);
const tally = (db, id) => Object.fromEntries(db.prepare('SELECT verdict, count(*) n FROM test_log WHERE run_id = ? GROUP BY verdict').all(id).map((r) => [r.verdict, r.n]));
const words = (t) => VERDICTS.filter((v) => t[v]).map((v) => `${v} ${t[v]}`).join(' · ') || '기록 없음';
export function summary(db, id) {
  const r = db.prepare('SELECT * FROM test_run WHERE run_id = ?').get(id); if (!r) return `실행 ${id} 없음`;
  const out = [`실행 #${r.run_id} ${r.status} — ${r.started_at} 시작, 걸린 시간 ${dur(r.duration_ms)}${r.note ? ` (${r.note})` : ''}${r.ran_by ? ` · 돌린 사람 ${r.ran_by}` : ''}`, `  ${words(tally(db, id))}`];
  const bad = db.prepare("SELECT test_no, file, name, error FROM log_all WHERE run_id = ? AND verdict = '실패' ORDER BY log_id").all(id);
  if (bad.length) out.push('봐야 할 실패:'); for (const b of bad.slice(0, 40)) out.push(`  ✖ ${b.test_no} ${b.file} · ${b.name}${b.error ? `\n      ${b.error.split('\n')[0].slice(0, 200)}` : ''}`);
  if (bad.length > 40) out.push(`  … 외 ${bad.length - 40}개`);
  const bare = db.prepare('SELECT test_no FROM cat.test_catalog WHERE purpose IS NULL AND test_id IN (SELECT test_id FROM main.test_log WHERE run_id = ?) AND first_seen >= (SELECT started_at FROM main.test_run WHERE run_id = ?) ORDER BY test_id').all(id, id).map((x) => x.test_no);
  if (bare.length) out.push(`⚠ 목적이 비어 있는 새 시험 ${bare.length}개 — node scripts/test-db.mjs purpose ${bare.slice(0, 12).join(' ')}${bare.length > 12 ? ' …' : ''} "<목적>"`);
  out.push(`시험지 ${db.prepare('SELECT count(DISTINCT paper) n FROM run_paper WHERE run_id = ?').get(id).n}개(test-lab/papers) · 결과 ${relFile(resultDir(id))}/`);
  return out.join('\n');
}

export function writeHtml(db) {
  const runs = db.prepare('SELECT * FROM test_run ORDER BY run_id DESC LIMIT 100').all().map((r) => ({ ...r, t: tally(db, r.run_id) }));
  const rows = db.prepare("SELECT c.test_no no, c.kind k, c.file f, c.name n, c.description s, c.purpose p, c.added_by b, c.method m, c.status st, l.run_id r, l.started_at a, l.duration_ms d, l.verdict v, coalesce(l.reason, c.status_reason) w, l.error e FROM cat.test_catalog c LEFT JOIN temp.log_latest l USING (test_id) ORDER BY c.test_id").all();
  const json = JSON.stringify({ at: stamp(), runs, rows: rows.map((x) => ({ ...x, v: x.v ?? '안 돌림', e: x.v === '성공' ? null : x.e?.slice(0, 1500) })) }).replace(/</g, '\\u003c');
  const html = `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>시험 기록</title><style>
:root{color-scheme:light dark;--b:#8884}body{font:14px/1.5 "Malgun Gothic",sans-serif;margin:16px;max-width:1400px}h1{font-size:20px;margin:0 0 4px}h2{font-size:16px;margin:20px 0 6px}.m{opacity:.7}
table{border-collapse:collapse;width:100%;min-width:960px}th{white-space:nowrap}th,td{border-bottom:1px solid var(--b);padding:5px 8px;text-align:left;vertical-align:top}th{position:sticky;top:0;background:Canvas}td.n{text-align:right;white-space:nowrap}td.nw{white-space:nowrap}.w{overflow-x:auto}
button,input{font:inherit;padding:4px 10px;margin:0 4px 4px 0}button[aria-pressed=true]{outline:2px solid Highlight}pre{white-space:pre-wrap;margin:4px 0;font-size:12px}td{overflow-wrap:anywhere}
.성공{color:#15803d}.실패{color:#dc2626;font-weight:700}.기존실패{color:#c2700a}.낡음,.건너뜀,.할일{opacity:.75}</style>
<h1>시험 기록</h1><div class="m" id="at"></div><h2>시험마다 마지막 결과</h2><div id="f"></div><div class="w"><table><thead><tr><th>번호<th>종류<th>시험<th>판정<th>날짜·시간<th>걸린 시간<th>실행</thead><tbody id="t"></tbody></table></div><p class="m" id="c"></p><h2>실행 목록</h2><div class="w"><table><thead><tr><th>실행<th>시작<th>걸린 시간<th>상태<th>돌린 사람<th>결과<th>까닭·명령</thead><tbody id="r"></tbody></table></div>
<script id="d" type="application/json">${json}</script><script>
const D=JSON.parse(d.textContent),$=(i)=>document.getElementById(i),dur=(m)=>m==null?'-':m<1000?Math.round(m)+'ms':m<60000?(m/1000).toFixed(1)+'초':Math.floor(m/60000)+'분 '+Math.round(m%60000/1000)+'초',V=${JSON.stringify([...VERDICTS, '안 돌림'])};
const el=(t,x,c)=>{const e=document.createElement(t);if(x!=null)e.textContent=x;if(c)e.className=c;return e};$('at').textContent=D.at+' 기준 · 시험 '+D.rows.length+'개';let cur=D.rows.some(x=>x.v==='실패')?'실패':'전체',q='';
const n=(v)=>D.rows.filter(x=>v==='전체'||x.v===v).length;for(const v of ['전체',...V]){const b=el('button',v+' '+n(v));b.onclick=()=>{cur=v;draw()};b.dataset.v=v;$('f').append(b)}const s=el('input');s.placeholder='번호·종류·이름·설명 찾기';s.setAttribute('aria-label','찾기');s.oninput=()=>{q=s.value.toLowerCase();draw()};$('f').append(s);
function draw(){for(const b of $('f').querySelectorAll('button'))b.setAttribute('aria-pressed',b.dataset.v===cur);const L=D.rows.filter(x=>(cur==='전체'||x.v===cur)&&(!q||(x.no+' '+x.k+' '+x.f+' '+x.n+' '+(x.s||'')+' '+(x.p||'')+' '+(x.b||'')).toLowerCase().includes(q)));$('t').replaceChildren(...L.slice(0,500).map(x=>{const r=el('tr');const c=el('td',x.n);c.append(el('div',x.f,'m'));if(x.w)c.append(el('div','까닭: '+x.w,'m'));const g=el('details');g.append(el('summary','설명·방법'),el('pre',(x.s||'설명 없음')+'\\n\\n목적: '+(x.p||'적지 않음')+'\\n추가한 사람: '+(x.b||'모름')+'\\n방법: '+x.m+'\\n상태: '+x.st));c.append(g);if(x.e){const k=el('details');k.append(el('summary','오류'),el('pre',x.e));c.append(k)}r.append(el('td',x.no,'nw'),el('td',x.k,'nw'),c,el('td',x.v,'nw '+x.v),el('td',x.a||'-','nw'),el('td',dur(x.d),'n'),el('td',x.r?'#'+x.r:'-','n'));return r}));$('c').textContent=L.length>500?L.length+'개 가운데 500개를 보입니다 — 찾기로 좁히세요':L.length+'개'}draw();
$('r').replaceChildren(...D.runs.map(x=>{const r=el('tr');r.append(el('td','#'+x.run_id),el('td',x.started_at,'nw'),el('td',dur(x.duration_ms),'n'),el('td',x.status,'nw'),el('td',x.ran_by||'모름','nw'),el('td',V.filter(v=>x.t[v]).map(v=>v+' '+x.t[v]).join(' · ')),el('td',(x.note?x.note+' — ':'')+(x.command||'').slice(0,200)));return r}));
</script></html>`;
  const out = path.join(DIR, 'index.html'); fs.writeFileSync(out + '.tmp', html); fs.renameSync(out + '.tmp', out); return out;
}

const TEMPLATE = (kind, desc, why) => `// ${desc}
// 목적: ${why}
// 추가: ${whoAmI()}
// 종류: ${kind} · 만든 날: ${stamp().slice(0, 10)} · 돌리기: node scripts/test-run.mjs <이 파일>
import test from 'node:test';
import assert from 'node:assert/strict';

test('${desc.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}', async () => {
  assert.fail('아직 쓰지 않은 시험');
});
`;
function main([cmd = 'last', ...a]) {
  const db = openDb(); const print = (rows) => { for (const r of rows) console.log(Object.values(r).map((x) => x ?? '-').join(' | ').slice(0, 500)); };
  const one = (no) => { const r = db.prepare('SELECT * FROM cat.test_catalog WHERE test_no = ?').get(String(no).toUpperCase()); if (!r) throw new Error('없는 번호: ' + no); return r; };
  if (cmd === 'last') { const r = db.prepare('SELECT max(run_id) id FROM test_run').get(); console.log(r.id ? summary(db, r.id) : '아직 기록이 없습니다'); }
  else if (cmd === 'show') console.log(summary(db, Number(a[0])));
  else if (cmd === 'runs') for (const r of db.prepare('SELECT * FROM test_run ORDER BY run_id DESC LIMIT ?').all(Number(a[0]) || 20)) console.log(`#${r.run_id} ${r.started_at} ${dur(r.duration_ms)} ${r.status} — ${words(tally(db, r.run_id))} — ${r.note || (r.command || '').slice(0, 120)}`);
  else if (cmd === 'latest') { print(db.prepare('SELECT verdict, count(*) n FROM temp.log_latest GROUP BY verdict').all()); print(db.prepare("SELECT test_no, verdict, file, name, reason FROM temp.log_latest WHERE verdict IN ('실패','기존실패','낡음') ORDER BY verdict, test_id").all()); }
  else if (cmd === 'info') { const r = one(a[0]); for (const [k, v] of Object.entries({ 번호: r.test_no, 종류: r.kind, 시험: r.name, 파일: r.file, 설명: r.description, 목적: r.purpose, '추가한 사람': r.added_by, 방법: r.method, 상태: r.status, 까닭: r.status_reason, 근거: r.status_evidence, '처음 본 때': r.first_seen })) if (v) console.log(`${k}: ${v}`); print(db.prepare('SELECT role, paper, stored FROM run_paper WHERE file = ? AND run_id = (SELECT max(run_id) FROM run_paper WHERE file = ?)').all(r.file, r.file).map((x) => ({ a: '시험지(' + x.role + ')', b: x.paper, c: x.stored }))); print(db.prepare('SELECT started_at, verdict, duration_ms, run_id, substr(error, 1, 200) FROM test_log WHERE test_id = ? ORDER BY log_id DESC LIMIT 20').all(r.test_id)); }
  else if (cmd === 'find') print(db.prepare("SELECT c.test_no, c.kind, l.verdict, l.started_at, c.file, c.name FROM cat.test_catalog c LEFT JOIN temp.log_latest l USING (test_id) WHERE instr(lower(c.test_no || ' ' || c.kind || ' ' || c.file || ' ' || c.name || ' ' || coalesce(c.description, '') || ' ' || coalesce(c.purpose, '') || ' ' || coalesce(c.added_by, '')), lower(?)) ORDER BY c.test_id LIMIT 80").all(a.join(' ')));
  else if (cmd === 'new') {
    const [kind, name, desc, why] = a; const k = KINDS.find((x) => x[0] === kind || x[1] === kind); if (!k || !/^[a-z0-9_]+$/.test(name || '') || !desc?.trim() || !why?.trim()) throw new Error(`new <종류> <파일이름(영문 소문자·숫자·_)> "<설명>" "<목적 — 왜 만드는가>" — 종류: ${KINDS.map((x) => `${x[0]}(${x[1]})`).join(', ')}`);
    const file = path.join(DIR, 'cases', k[1], name + '.test.mjs'); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, TEMPLATE(k[0], ...[desc, why].map((x) => x.replace(/\s+/g, ' ').trim())), { flag: 'wx' }); console.log(relFile(file) + ' — 시험을 쓴 뒤 node scripts/test-run.mjs ' + relFile(file));
  }
  else if (cmd === 'purpose') { const nos = []; while (/^T\d+$/i.test(a[0] || '')) nos.push(one(a.shift())); const [why, by = null] = a; if (!nos.length || !why?.trim()) throw new Error('purpose <T번호…> "<목적>" ["<추가한 사람>"]'); for (const r of nos) db.prepare('UPDATE cat.test_catalog SET purpose = ?, added_by = coalesce(?, added_by) WHERE test_id = ?').run(why, by, r.test_id); console.log(nos.length + '개에 적음'); }
  else if (cmd === 'describe') { const r = one(a[0]); if (!a[1]?.trim()) throw new Error('설명이 없습니다'); db.prepare('UPDATE cat.test_catalog SET description = ?, method = coalesce(?, method) WHERE test_id = ?').run(a[1], a[2] ?? null, r.test_id); console.log(r.test_no + ' 고침'); }
  else if (cmd === 'mark') {
    const kind = a.shift(); const nos = []; while (/^T\d+$/i.test(a[0] || '')) nos.push(one(a.shift())); const [reason, evidence = null] = a;
    if (!['낡음', '기존실패', '해제'].includes(kind) || !nos.length || (kind !== '해제' && !reason?.trim())) throw new Error('mark <낡음|기존실패|해제> <T번호…> "<까닭>" ["<근거>"]');
    if (kind === '낡음' && !evidence?.trim()) throw new Error('낡음은 근거가 있어야 합니다(무엇이 없어졌는지·어디서 확인했는지)');
    for (const r of nos) db.prepare('UPDATE cat.test_catalog SET status = ?, status_reason = ?, status_evidence = ?, status_at = ? WHERE test_id = ?').run(kind === '해제' ? '쓰는중' : kind, kind === '해제' ? null : reason, kind === '해제' ? null : evidence, stamp(), r.test_id);
    console.log(nos.map((r) => r.test_no).join(' ') + ' → ' + kind + ' (다음 실행부터 이 판정)');
  } else if (cmd === 'sql') { if (!/^\s*(select|with)\b/i.test(a[0] || '')) throw new Error('읽기 질의(select)만'); print(db.prepare(a[0]).all()); }
  else if (cmd === 'html') console.log(writeHtml(db));
  else throw new Error('모르는 명령: ' + cmd + ' — 파일 머리 글을 보세요');
  db.close();
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) { try { main(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exitCode = 2; } }
