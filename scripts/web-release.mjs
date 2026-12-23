#!/usr/bin/env node
// [hwpx-cowork] 2026-12-21 웹 단일 원본 + 판 폴더 배포.
//
// 까닭: 화면 코드가 세 벌이었다 — 루트 web/(낡은 사본 15개) · 판 폴더 web/cowork-0.6.13-…/(브라우저가 읽는 진짜, 손으로 고침) · office-tabs/src/web(더 낡은 사본).
// 고칠 때마다 두 곳을 손으로 맞춰야 했고(빠뜨리면 화면에 닿지 않거나 시험만 통과), 판 폴더는 저장하는 즉시 운영에 나갔다.
//
// 이제: **원본은 루트 web/ 하나.** 판 폴더(web/app-<해시 12자>/)는 이 도구가 원본의 js·css 를 그대로 복사해 만드는 생성물이고(손으로 고치지 않는다 — 읽기 전용으로 둔다),
// 배포는 web/index.html 이 가리키는 판 폴더 이름을 한 번에 바꾸는 것이다(모듈 120여 개가 한꺼번에 바뀐다 · 되돌리기 = 이름 되돌리기).
//
//   node scripts/web-release.mjs status                    지금 판 폴더 · 원본에서 아직 내보내지 않은 변경 · 판 폴더 손 고침(읽기만)
//   node scripts/web-release.mjs check                     판 폴더 손 고침·끊긴 가져오기 검사(읽기만 — 어긋나면 끝 코드 1, tests/web_release.test.mjs 가 같은 검사)
//   node scripts/web-release.mjs adopt [--dry]             판 폴더에서 손으로 고친 파일을 원본으로 들인다(옛 습관·옛 판 폴더 구제 — 원본도 다르게 바뀌었으면 멈춘다)
//   node scripts/web-release.mjs plan                      새 판 폴더 이름과 바뀌는 파일(읽기만)
//   node scripts/web-release.mjs publish [--keep 2]        새 판 폴더를 만들고 index.html 을 바꾼다(앞 판 폴더는 --keep 개 남김)
//   node scripts/web-release.mjs rollback [--to <판 폴더>]  index.html 을 바로 앞(또는 고른) 판 폴더로 되돌린다
//   공통: --web <폴더>(기본 web — 시험용), --receipts <폴더>(기본 artifacts/web-release)
//
// 판 폴더에 들어가는 것: web/ 맨 위의 *.js·*.css 전부 + 모듈 폴더(motion-themes/·tutorial-modules/) 통째. 그래서 원본의 './x.js'·'./motion-themes/…' 가 판 폴더 안에서도 그대로 풀린다.
// index.html 이 루트에서 직접 읽는 것(style.css 등 CSS·legacy-polyfills.js·intro.js·office-appearance.js)과 코드가 절대 경로로 읽는 것('/chat.css'·'/office-theme.js' 등)은
// 지금처럼 루트 파일을 읽는다 — 이 파일들은 저장하면 바로 운영에 나간다(판 폴더 사본은 쓰이지 않는다).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const MODULE_DIRS = ['motion-themes', 'tutorial-modules'];
export const MANIFEST = 'web-release.json';
const NEW_BUNDLE = /^app-[0-9a-f]{12}$/u;
const OLD_BUNDLE = /^cowork-[\w.]+-[0-9a-f]{12}$/u;
export const isBundleName = (name) => NEW_BUNDLE.test(name) || OLD_BUNDLE.test(name);
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const posix = (p) => p.replace(/\\/gu, '/');
const walk = (dir, base = '') => (fs.existsSync(path.join(dir, base)) ? fs.readdirSync(path.join(dir, base), { withFileTypes: true }) : [])
  .flatMap((e) => (e.isDirectory() ? walk(dir, `${base}${e.name}/`) : [`${base}${e.name}`]));
const SERVER_PATHS = /^(?:vendor|studio|api|mcp)\//u;
const SPEC = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\bnew URL\(\s*)(['"`])(\.\.?\/[^'"`]+)\2/gu;

/** index.html 이 app.js 를 읽는 판 폴더 이름 */
export function liveBundle(web) {
  const html = fs.readFileSync(path.join(web, 'index.html'), 'utf8');
  const m = /import\(\s*['"]\/([^'"/]+)\/app\.js['"]\s*\)/u.exec(html);
  if (!m || !isBundleName(m[1])) throw new Error('index.html 에서 판 폴더(import(\'/<판 폴더>/app.js\'))를 찾지 못했습니다');
  return m[1];
}
/** 판 폴더에 들어갈 원본 파일(web/ 기준 상대 경로, 정렬) */
export function sourceFiles(web) {
  const top = fs.readdirSync(web, { withFileTypes: true }).filter((e) => e.isFile() && /\.(?:js|css)$/u.test(e.name)).map((e) => e.name);
  const dirs = MODULE_DIRS.flatMap((d) => walk(web, `${d}/`));
  return [...top, ...dirs].sort();
}
/** 옛 판 폴더(cowork-…)의 맨 위 js 는 루트 파일을 '../x' 로 끌어 썼다 → 원본 꼴 './x' */
export function toSource(rel, buf, legacy) {
  if (!legacy || rel.includes('/') || !rel.endsWith('.js')) return buf;
  const text = buf.toString('utf8');
  const out = text.replace(SPEC, (whole, head, q, spec) => (spec.startsWith('../') ? `${head}${q}./${spec.slice(3)}${q}` : whole));
  return out === text ? buf : Buffer.from(out, 'utf8');
}
export function readManifest(web, bundle) {
  try { return JSON.parse(fs.readFileSync(path.join(web, bundle, MANIFEST), 'utf8')); } catch { return null; }
}
const bundleFiles = (web, bundle) => walk(path.join(web, bundle)).filter((r) => r !== MANIFEST).sort();

/** 원본 안에서 상대 가져오기가 가리키는 파일이 모두 있는가(판 폴더는 원본의 사본이므로 원본에서 보면 된다) */
export function brokenImports(web, files = sourceFiles(web)) {
  const set = new Set(files); const out = [];
  for (const rel of files.filter((r) => r.endsWith('.js'))) {
    const text = fs.readFileSync(path.join(web, rel), 'utf8');
    for (const m of text.matchAll(SPEC)) {
      const spec = m[3].replace(/[?#].*$/u, '');
      if (m[1].includes('new URL') && !/\.(?:js|css)$/u.test(spec)) continue;         // 폴더·자산을 가리키는 URL 은 보지 않는다
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec));
      if (SERVER_PATHS.test(target)) continue;                                        // 서버가 내보내는 경로(루트 쪽 html 이 './vendor/…' 로 읽는다)
      if (target.startsWith('../') || !set.has(target)) out.push(`${rel}: '${m[3]}' → ${target}`);
    }
  }
  return out;
}

/** 지금 상태: 판 폴더 손 고침(dual = 원본에도 같은 고침 · bundleOnly = 판 폴더만 · conflict = 둘 다 다르게), 원본의 아직 내보내지 않은 변경 */
export function state(web) {
  const bundle = liveBundle(web);
  const legacy = OLD_BUNDLE.test(bundle);
  const manifest = readManifest(web, bundle);
  const inBundle = bundleFiles(web, bundle);
  const src = sourceFiles(web); const srcSet = new Set(src);
  const srcSha = (rel) => (fs.existsSync(path.join(web, rel)) ? sha(fs.readFileSync(path.join(web, rel))) : null);
  const hand = { dual: [], bundleOnly: [], conflict: [], removed: [] };
  const pending = { changed: [], added: [], removed: [] };
  const known = manifest?.files || {};
  for (const rel of inBundle) {
    const buf = fs.readFileSync(path.join(web, bundle, rel));
    const asSource = sha(toSource(rel, buf, legacy));
    const rec = known[rel];
    const source = srcSha(rel);
    if (rec && rec.sha === sha(buf)) continue;                              // 판 폴더 파일은 내보낸 그대로
    // 판 폴더 파일이 내보낸 뒤 바뀌었다(또는 기록이 없다 — 옛 판 폴더의 첫 점검)
    if (source === asSource) hand.dual.push(rel);
    else if (!rec || source == null || source === rec.src) hand.bundleOnly.push(rel);
    else hand.conflict.push(rel);
  }
  for (const rel of Object.keys(known)) if (!inBundle.includes(rel)) hand.removed.push(rel);
  if (manifest) {
    for (const rel of src) { const rec = known[rel]; if (!rec) pending.added.push(rel); else if (rec.src !== srcSha(rel)) pending.changed.push(rel); }
    for (const rel of Object.keys(known)) if (!srcSet.has(rel)) pending.removed.push(rel);
  }
  return { bundle, legacy, manifest: !!manifest, hand, pending, files: src.length };
}

function ensureInside(web, target) {
  const base = fs.realpathSync(web); let p = path.resolve(target);
  for (;;) { try { p = fs.realpathSync(p); break; } catch { const up = path.dirname(p); if (up === p) throw new Error(`경로를 풀 수 없음: ${target}`); p = up; } }
  const rel = path.relative(base, p);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`web 폴더 밖 쓰기 거절: ${target}`);
}
function writeAtomic(web, file, data) {
  ensureInside(web, file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, data);
  try { fs.chmodSync(file, 0o666); } catch { /* 없는 파일 */ }
  fs.renameSync(tmp, file);
}
function manifestFor(web, bundle, legacy) {
  const files = {};
  for (const rel of bundleFiles(web, bundle)) {
    const buf = fs.readFileSync(path.join(web, bundle, rel));
    files[rel] = { sha: sha(buf), src: sha(toSource(rel, buf, legacy)) };
  }
  return { bundle, legacy, recordedAt: new Date().toISOString(), note: '이 폴더는 scripts/web-release.mjs 가 원본(web/)에서 만든 생성물이다 — 손으로 고치지 않는다(원본을 고치고 publish).', files };
}

/** 판 폴더의 손 고침을 원본으로 들인다. backup = 덮이는 원본 파일의 사본 폴더 */
export function adopt(web, { dry = false, backup = null } = {}) {
  const st = state(web);
  if (st.hand.conflict.length) throw new Error(`판 폴더와 원본이 서로 다르게 바뀐 파일이 있습니다 — 손으로 합친 뒤 다시: ${st.hand.conflict.join(', ')}`);
  const take = st.hand.bundleOnly;
  if (!dry) {
    for (const rel of take) {
      const buf = toSource(rel, fs.readFileSync(path.join(web, st.bundle, rel)), st.legacy);
      const dst = path.join(web, rel);
      if (backup && fs.existsSync(dst)) { const keep = path.join(backup, rel); fs.mkdirSync(path.dirname(keep), { recursive: true }); fs.copyFileSync(dst, keep); }
      writeAtomic(web, dst, buf);
    }
    const broken = brokenImports(web);
    if (broken.length) throw new Error(`들인 뒤 원본에 끊긴 가져오기가 있습니다(원본은 이미 바뀌었습니다 — 사본 ${backup || '없음'}):\n  ${broken.slice(0, 12).join('\n  ')}`);
    // 지금 판 폴더를 '내보낸 그대로'로 다시 적는다(다음 점검의 기준)
    const file = path.join(web, st.bundle, MANIFEST);
    try { fs.chmodSync(file, 0o666); } catch { /* 없는 파일 */ }
    writeAtomic(web, file, `${JSON.stringify(manifestFor(web, st.bundle, st.legacy), null, 2)}\n`);
  }
  return { bundle: st.bundle, legacy: st.legacy, adopted: take, alreadyInSource: st.hand.dual, removedInBundle: st.hand.removed, dry };
}

export function plan(web) {
  const st = state(web);
  const files = sourceFiles(web);
  const rows = files.map((rel) => [rel, sha(fs.readFileSync(path.join(web, rel)))]);
  const name = `app-${sha(Buffer.from(rows.map(([rel, h]) => `${rel}\0${h}`).join('\n'))).slice(0, 12)}`;
  const problems = [];
  if (st.hand.bundleOnly.length) problems.push(`판 폴더에서만 고친 파일(원본에 없음 — 그대로 내보내면 그 고침이 사라집니다): ${st.hand.bundleOnly.join(', ')} → node scripts/web-release.mjs adopt`);
  if (st.hand.conflict.length) problems.push(`판 폴더와 원본이 서로 다르게 바뀐 파일: ${st.hand.conflict.join(', ')} → 손으로 합친 뒤 adopt`);
  if (!st.manifest) problems.push(`지금 판 폴더(${st.bundle})에 기록(${MANIFEST})이 없습니다 → node scripts/web-release.mjs adopt 로 먼저 원본과 맞춥니다`);
  const broken = brokenImports(web, files);
  if (broken.length) problems.push(`원본의 끊긴 가져오기:\n    ${broken.slice(0, 12).join('\n    ')}`);
  return { from: st.bundle, to: name, same: name === st.bundle, files: rows, pending: st.pending, problems };
}

function syntaxProblems(web, dir, rels) {
  const out = [];
  for (const rel of rels.filter((r) => r.endsWith('.js'))) {
    // 파일 경로로 주면 가까운 package.json 의 type 을 따른다(표지 없는 폴더에서는 모듈 문법 오류를 놓친다) → 표준 입력 + 모듈로 못 박아 검사
    const r = spawnSync(process.execPath, ['--input-type=module', '--check'], { input: fs.readFileSync(path.join(dir, rel)), encoding: 'utf8' });
    if (r.status !== 0) out.push(`${rel}: ${(r.stderr || '').split('\n').filter(Boolean).slice(0, 3).join(' | ')}`);
  }
  return out;
}
const bundlesOnDisk = (web) => fs.readdirSync(web, { withFileTypes: true }).filter((e) => e.isDirectory() && isBundleName(e.name)).map((e) => e.name);
function lock(dir) { for (const rel of walk(dir)) { try { fs.chmodSync(path.join(dir, rel), 0o444); } catch { /* 넘어간다 */ } } }
function removeBundle(web, name) {
  if (!isBundleName(name)) throw new Error(`판 폴더 이름이 아닙니다: ${name}`);
  const dir = path.join(web, name); ensureInside(web, dir);
  for (const rel of walk(dir)) { try { fs.chmodSync(path.join(dir, rel), 0o666); } catch { /* 넘어간다 */ } }
  fs.rmSync(dir, { recursive: true, force: true });
}
const stampNow = () => new Date().toISOString().replace(/[-:]/gu, '').replace(/\..+$/u, 'Z');

export function publish(web, { keep = 2, receipts = null, check = true } = {}) {
  if (!Number.isInteger(keep) || keep < 1) throw new Error('--keep 은 1 이상의 정수(되돌릴 앞 판 폴더 수)');
  const p = plan(web);
  if (p.problems.length) throw new Error(`내보낼 수 없습니다:\n  ${p.problems.join('\n  ')}`);
  if (p.same) return { ...p, files: p.files.length, nothing: true };
  const dir = path.join(web, p.to); const tmp = `${dir}.tmp-${process.pid}`;
  if (fs.existsSync(dir)) {
    // 같은 내용의 판 폴더가 이미 있다(앞서 내보냈다가 되돌린 것) — 기록과 같을 때만 다시 쓴다
    const m = readManifest(web, p.to);
    const ok = m && p.files.every(([rel, h]) => m.files?.[rel]?.sha === h && fs.existsSync(path.join(dir, rel)) && sha(fs.readFileSync(path.join(dir, rel))) === h);
    if (!ok) throw new Error(`${p.to} 폴더가 이미 있는데 원본과 다릅니다 — 그 폴더를 살펴본 뒤 다시`);
  } else {
    ensureInside(web, tmp);
    fs.rmSync(tmp, { recursive: true, force: true });
    for (const [rel] of p.files) { const dst = path.join(tmp, rel); fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(path.join(web, rel), dst); }
    if (check) {
      const changed = [...p.pending.changed, ...p.pending.added];
      const bad = syntaxProblems(web, tmp, changed.length ? changed : p.files.map(([rel]) => rel));
      if (bad.length) { fs.rmSync(tmp, { recursive: true, force: true }); throw new Error(`문법 오류 — 내보내지 않았습니다:\n  ${bad.join('\n  ')}`); }
    }
    const files = Object.fromEntries(p.files.map(([rel, h]) => [rel, { sha: h, src: h }]));
    fs.writeFileSync(path.join(tmp, MANIFEST), `${JSON.stringify({ bundle: p.to, legacy: false, recordedAt: new Date().toISOString(), from: p.from, note: '이 폴더는 scripts/web-release.mjs 가 원본(web/)에서 만든 생성물이다 — 손으로 고치지 않는다(원본을 고치고 publish).', files }, null, 2)}\n`);
    fs.renameSync(tmp, dir);
    lock(dir);
  }
  // index.html: 앞 판 폴더 이름이 나오는 자리를 모두 새 이름으로
  const indexFile = path.join(web, 'index.html');
  const before = fs.readFileSync(indexFile, 'utf8');
  const after = before.split(`/${p.from}/`).join(`/${p.to}/`);
  if (after === before || liveBundleOf(after) !== p.to) throw new Error('index.html 에서 판 폴더 이름을 바꾸지 못했습니다');
  const stamp = stampNow();
  let receiptFile = null;
  if (receipts) {
    const rdir = path.join(receipts, `${stamp}-${p.to}`); fs.mkdirSync(rdir, { recursive: true });
    fs.writeFileSync(path.join(rdir, 'index.before.html'), before);
    receiptFile = path.join(rdir, 'release.json');
  }
  writeAtomic(web, indexFile, after);
  // 앞 판 폴더: 읽기 전용으로(옛 경로에 쓰는 스크립트가 조용히 죽은 폴더를 고치지 않게) · keep 개만 남긴다
  lock(path.join(web, p.from));
  const order = previousBundles(web, p.to);
  const pruned = [];
  for (const name of order.slice(keep)) { removeBundle(web, name); pruned.push(name); }
  const receipt = { status: 'published', at: new Date().toISOString(), from: p.from, to: p.to, files: p.files.length, changed: p.pending.changed, added: p.pending.added, removed: p.pending.removed, kept: order.slice(0, keep), pruned };
  if (receiptFile) fs.writeFileSync(receiptFile, `${JSON.stringify(receipt, null, 2)}\n`);
  return { ...receipt, receipt: receiptFile };
}
function liveBundleOf(html) { const m = /import\(\s*['"]\/([^'"/]+)\/app\.js['"]\s*\)/u.exec(html); return m ? m[1] : null; }
/** 지금 판 폴더를 뺀 나머지, 새 것부터(기록의 시각 → 없으면 폴더 수정 시각) */
function previousBundles(web, live) {
  const at = (name) => { const m = readManifest(web, name); const t = m?.recordedAt ? Date.parse(m.recordedAt) : NaN; return Number.isFinite(t) ? t : fs.statSync(path.join(web, name)).mtimeMs; };
  return bundlesOnDisk(web).filter((n) => n !== live).sort((a, b) => at(b) - at(a));
}

export function rollback(web, { to = null, receipts = null } = {}) {
  const live = liveBundle(web);
  const target = to || readManifest(web, live)?.from || previousBundles(web, live)[0];
  if (!target || !isBundleName(target)) throw new Error('되돌릴 판 폴더를 찾지 못했습니다(--to <판 폴더>)');
  if (target === live) throw new Error('이미 그 판 폴더입니다');
  if (!fs.existsSync(path.join(web, target, 'app.js'))) throw new Error(`판 폴더가 없습니다: ${target}`);
  const m = readManifest(web, target);
  if (m) for (const [rel, rec] of Object.entries(m.files || {})) {
    const f = path.join(web, target, rel);
    if (!fs.existsSync(f) || sha(fs.readFileSync(f)) !== rec.sha) throw new Error(`${target}/${rel} 이(가) 내보낸 때와 다릅니다 — 되돌리지 않았습니다`);
  }
  const indexFile = path.join(web, 'index.html');
  const before = fs.readFileSync(indexFile, 'utf8');
  const after = before.split(`/${live}/`).join(`/${target}/`);
  if (liveBundleOf(after) !== target) throw new Error('index.html 에서 판 폴더 이름을 바꾸지 못했습니다');
  if (receipts) { const rdir = path.join(receipts, `${stampNow()}-rollback-${target}`); fs.mkdirSync(rdir, { recursive: true }); fs.writeFileSync(path.join(rdir, 'index.before.html'), before); fs.writeFileSync(path.join(rdir, 'release.json'), `${JSON.stringify({ status: 'rolled-back', at: new Date().toISOString(), from: live, to: target }, null, 2)}\n`); }
  writeAtomic(web, indexFile, after);
  return { status: 'rolled-back', from: live, to: target };
}

/** 시험·check 가 보는 어긋남 */
export function problems(web) {
  const out = [];
  let st;
  try { st = state(web); } catch (error) { return [error.message]; }
  if (!fs.existsSync(path.join(web, st.bundle, 'app.js'))) out.push(`index.html 이 가리키는 판 폴더에 app.js 가 없습니다: ${st.bundle}`);
  if (!st.manifest) out.push(`판 폴더 ${st.bundle} 에 기록(${MANIFEST})이 없습니다 → node scripts/web-release.mjs adopt`);
  if (st.hand.bundleOnly.length) out.push(`판 폴더에서만 고친 파일(원본 web/ 에는 없는 고침 — 다음 배포에서 사라집니다): ${st.hand.bundleOnly.join(', ')} → 같은 고침을 web/ 의 그 파일에 하거나 node scripts/web-release.mjs adopt`);
  if (st.hand.conflict.length) out.push(`판 폴더와 원본이 서로 다르게 바뀐 파일: ${st.hand.conflict.join(', ')} → 손으로 합친 뒤 node scripts/web-release.mjs adopt`);
  if (!st.legacy && st.hand.dual.length) out.push(`판 폴더(생성물)를 손으로 고쳤습니다: ${st.hand.dual.join(', ')} → 원본만 고치고 node scripts/web-release.mjs publish`);
  if (st.hand.removed.length) out.push(`판 폴더에서 사라진 파일: ${st.hand.removed.join(', ')}`);
  const broken = brokenImports(web);
  if (broken.length) out.push(`원본의 끊긴 가져오기: ${broken.slice(0, 8).join(' · ')}`);
  return out;
}

function main(argv) {
  const [cmd, ...rest] = argv;
  const VALUED = new Set(['--web', '--keep', '--receipts', '--to']); const FLAGS = new Set(['--dry']);
  const opt = {}; const unknown = [];
  for (let i = 0; i < rest.length; i++) { if (VALUED.has(rest[i])) { opt[rest[i]] = rest[i + 1]; i++; } else if (FLAGS.has(rest[i])) opt[rest[i]] = true; else unknown.push(rest[i]); }
  if (!['status', 'check', 'adopt', 'plan', 'publish', 'rollback'].includes(cmd) || unknown.length || Object.values(opt).some((v) => v === undefined)) {
    console.error(`사용법: node scripts/web-release.mjs status | check | adopt [--dry] | plan | publish [--keep 2] | rollback [--to <판 폴더>]   (공통 --web <폴더> --receipts <폴더>)${unknown.length ? `\n모르는 인자: ${unknown.join(' ')}` : ''}`);
    return 2;
  }
  const web = path.resolve(ROOT, opt['--web'] || 'web');
  const receipts = path.resolve(ROOT, opt['--receipts'] || 'artifacts/web-release');
  const list = (label, a) => { if (a.length) console.log(`  ${label} ${a.length}: ${a.slice(0, 12).join(', ')}${a.length > 12 ? ` 외 ${a.length - 12}` : ''}`); };
  if (cmd === 'status' || cmd === 'check') {
    const st = state(web);
    console.log(`지금 판 폴더: ${st.bundle}${st.legacy ? ' (옛 꼴 — 손으로 고치던 폴더)' : ''} · 원본 파일 ${st.files}개`);
    console.log('원본에서 아직 내보내지 않은 변경:'); list('바뀜', st.pending.changed); list('새 파일', st.pending.added); list('없어짐', st.pending.removed);
    if (!st.pending.changed.length && !st.pending.added.length && !st.pending.removed.length) console.log('  없음');
    console.log('판 폴더 손 고침:'); list('원본에도 같은 고침', st.hand.dual); list('판 폴더에서만', st.hand.bundleOnly); list('서로 다르게', st.hand.conflict); list('사라짐', st.hand.removed);
    if (!st.hand.dual.length && !st.hand.bundleOnly.length && !st.hand.conflict.length && !st.hand.removed.length) console.log('  없음');
    const bad = problems(web);
    for (const b of bad) console.error(`어긋남: ${b}`);
    return cmd === 'check' && bad.length ? 1 : 0;
  }
  if (cmd === 'adopt') {
    const backup = path.join(receipts, `${stampNow()}-adopt`, 'source-before');
    const r = adopt(web, { dry: !!opt['--dry'], backup });
    console.log(`${r.dry ? '(미리보기) ' : ''}판 폴더 ${r.bundle} → 원본으로 들임 ${r.adopted.length}개${r.adopted.length ? `: ${r.adopted.join(', ')}` : ''} · 원본에 이미 같은 고침 ${r.alreadyInSource.length}개${r.dry ? '' : ` · 덮인 원본의 사본 ${path.relative(ROOT, backup)}`}`);
    return 0;
  }
  if (cmd === 'plan') {
    const p = plan(web);
    console.log(`${p.from} → ${p.to}${p.same ? ' (바뀐 것 없음)' : ''} · 파일 ${p.files.length}개`);
    list('바뀜', p.pending.changed); list('새 파일', p.pending.added); list('없어짐', p.pending.removed);
    for (const b of p.problems) console.error(`막힘: ${b}`);
    return p.problems.length ? 1 : 0;
  }
  if (cmd === 'publish') {
    const r = publish(web, { keep: opt['--keep'] === undefined ? 2 : Number(opt['--keep']), receipts });
    if (r.nothing) { console.log(`바뀐 것이 없습니다(${r.from})`); return 0; }
    console.log(`내보냄: ${r.from} → ${r.to} · 파일 ${r.files}개(바뀜 ${r.changed.length} · 새 파일 ${r.added.length} · 없어짐 ${r.removed.length})`);
    console.log(`남긴 앞 판 폴더: ${r.kept.join(', ') || '없음'}${r.pruned.length ? ` · 지운 판 폴더: ${r.pruned.join(', ')}` : ''}`);
    console.log(`영수증 ${r.receipt ? path.relative(ROOT, r.receipt) : '없음'} · 되돌리기: node scripts/web-release.mjs rollback`);
    return 0;
  }
  const r = rollback(web, { to: opt['--to'] || null, receipts });
  console.log(`되돌림: ${r.from} → ${r.to}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = main(process.argv.slice(2)); }
  catch (error) { console.error(`[web-release] ${error.message}`); process.exitCode = 1; }
}
