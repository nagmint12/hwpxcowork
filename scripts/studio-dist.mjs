#!/usr/bin/env node
// [hwpx-cowork] 2026-12-21 편집기 묶음(studio/dist) 들이기·옛 자산 정리.
//
// 까닭: 엔진·편집기를 반영할 때마다 반영 스크립트가 새 해시 자산(31.7MB WASM 포함)을 studio/dist/assets 에 덧붙이기만 해서
// 12-21 에 138개 빌드·3.7GB 가 쌓였다. 옛 자산을 모두 지우면 안 된다 — 열려 있는 탭이 옛 청크를 늦게 읽고, 반영 스크립트의 되돌리기는
// index.html 만 되돌리며 옛 자산이 남아 있다고 믿는다. 그래서 '지금 빌드 + 바로 앞 빌드 몇 개'만 남긴다.
//
//   node scripts/studio-dist.mjs plan  [--dist studio/dist] [--keep 4] [--min-age-hours 24]     읽기만 — 남길 것·지울 것
//   node scripts/studio-dist.mjs prune [--dist …] [--keep 4] [--min-age-hours 24] [--receipt <파일>]   지운다
//   node scripts/studio-dist.mjs install --from artifacts/<작업>/studio-dist [--dist …] [--keep 4] [--backup <폴더>] [--receipt <파일>]
//        새 빌드를 덧붙여 들인다(자산 먼저, index.html 등 맨 위 파일은 마지막에 — 바뀌는 맨 위 파일은 --backup 에 사본) 그리고 정리한다.
//
// 빌드 가르기: 맨 위 파일(index.html·cowork-embed.html …)이 가리키는 진입 청크(index-<해시>.js)와 이름 꼴이 같은 파일 하나가 빌드 하나다.
// 진입 청크에서 이름으로 닿는 자산이 그 빌드의 자산. 진입 청크의 수정 시각(= 들인 시각)이 새 것부터 --keep 개의 빌드를 남긴다(지금 빌드는 늘 남긴다).
// 안전: 이름에 해시가 든 자산만 지운다(그 밖의 파일은 그대로) · --min-age-hours 안에 들어온 파일은 지우지 않는다(다른 세션이 반영하는 중일 수 있다)
//       · 지우기 전에 지금 맨 위 파일이 가리키는 자산이 모두 남는지 다시 본다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_KEEP = 4;
export const DEFAULT_MIN_AGE_HOURS = 24;
const TEXT = /\.(?:js|mjs|css|html|json)$/iu;
const TOKEN = /[A-Za-z0-9_.@~-]+\.[A-Za-z0-9]{2,12}/gu;
const HASHED = /^(.+)-([A-Za-z0-9_-]{8})\.([A-Za-z0-9.]+)$/u;        // <이름>-<8자 해시>.<확장자>
const LAST = /\.html$/iu;                                              // 들일 때 마지막에 바꾸는 파일(자산을 가리키는 쪽)

function assertDist(dist) {
  for (const need of ['index.html', 'assets']) if (!fs.existsSync(path.join(dist, need))) throw new Error(`편집기 묶음 폴더가 아닙니다(${need} 없음): ${dist}`);
}
const walk = (dir, base = '') => fs.readdirSync(path.join(dir, base), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(dir, `${base}${e.name}/`) : [`${base}${e.name}`]));

/** assets 의 파일 이름·크기·시각과, 글 파일이 이름으로 가리키는 다른 자산 */
export function assetGraph(dist) {
  assertDist(dist);
  const dir = path.join(dist, 'assets');
  const names = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
  const set = new Set(names);
  const stat = new Map(names.map((n) => { const s = fs.statSync(path.join(dir, n)); return [n, { size: s.size, mtimeMs: s.mtimeMs }]; }));
  const refsOf = (text, self) => { const out = new Set(); for (const m of text.matchAll(TOKEN)) if (m[0] !== self && set.has(m[0])) out.add(m[0]); return [...out]; };
  const memo = new Map();
  const refs = (name) => {
    if (!memo.has(name)) memo.set(name, TEXT.test(name) ? refsOf(fs.readFileSync(path.join(dir, name), 'utf8'), name) : []);
    return memo.get(name);
  };
  // 맨 위 파일(assets 밖)이 가리키는 자산 = 지금 빌드의 뿌리
  const top = new Set();
  for (const rel of walk(dist).filter((r) => !r.startsWith('assets/') && TEXT.test(r))) for (const n of refsOf(fs.readFileSync(path.join(dist, rel), 'utf8'), null)) top.add(n);
  const closure = (start) => { const keep = new Set(); const queue = [...start]; while (queue.length) { const n = queue.pop(); if (keep.has(n)) continue; keep.add(n); queue.push(...refs(n)); } return keep; };
  return { dir, names, stat, top, closure };
}

/** 남길 것·지울 것. now·graph 는 시험에서 넣는다 */
export function planPrune(dist, { keep = DEFAULT_KEEP, minAgeHours = DEFAULT_MIN_AGE_HOURS, now = Date.now() } = {}) {
  if (!Number.isInteger(keep) || keep < 1) throw new Error('--keep 은 1 이상의 정수');
  const g = assetGraph(dist);
  const current = g.closure(g.top);
  const entries = [...g.top].filter((n) => n.endsWith('.js') && HASHED.test(n));
  if (!entries.length) throw new Error('맨 위 파일이 가리키는 진입 청크(index-<해시>.js)를 찾지 못했습니다 — 정리하지 않습니다');
  const stems = new Set(entries.map((n) => `${HASHED.exec(n)[1]}.${HASHED.exec(n)[3]}`));
  const wantsWasm = [...current].some((n) => n.endsWith('.wasm'));
  // 빌드 후보 = 진입 청크와 이름 꼴이 같은 파일. 그 파일에서 닿는 자산에 WASM 이 있어야 빌드로 센다(이름만 같은 작은 청크를 거른다)
  const builds = [];
  for (const n of g.names) {
    const m = HASHED.exec(n);
    if (!m || !stems.has(`${m[1]}.${m[3]}`)) continue;
    const files = g.closure([n]);
    if (wantsWasm && ![...files].some((f) => f.endsWith('.wasm'))) continue;
    builds.push({ entry: n, mtimeMs: g.stat.get(n).mtimeMs, files, current: g.top.has(n) });
  }
  builds.sort((a, b) => Number(b.current) - Number(a.current) || b.mtimeMs - a.mtimeMs);       // 지금 빌드 먼저, 그다음 새 것부터
  const kept = builds.slice(0, keep);
  const keepSet = new Set(current);
  for (const b of kept) for (const f of b.files) keepSet.add(f);
  const young = now - minAgeHours * 3600_000;
  const remove = []; const spared = { young: 0, unhashed: 0 };
  for (const n of g.names) {
    if (keepSet.has(n)) continue;
    if (!HASHED.test(n)) { spared.unhashed++; continue; }
    if (g.stat.get(n).mtimeMs > young) { spared.young++; continue; }
    remove.push({ name: n, size: g.stat.get(n).size, mtimeMs: g.stat.get(n).mtimeMs });
  }
  const sum = (list) => list.reduce((a, x) => a + x.size, 0);
  return {
    dist, keep, minAgeHours,
    builds: builds.length,
    keptBuilds: kept.map((b) => ({ entry: b.entry, at: new Date(b.mtimeMs).toISOString(), current: b.current, files: b.files.size })),
    totalFiles: g.names.length, totalBytes: sum([...g.stat.values()]),
    keepFiles: g.names.length - remove.length, removeFiles: remove.length, removeBytes: sum(remove),
    spared, remove, currentAssets: [...current],
  };
}

export function applyPrune(plan) {
  const dir = fs.realpathSync(path.join(plan.dist, 'assets'));
  const inside = fs.realpathSync(plan.dist);
  if (path.relative(inside, dir) !== 'assets') throw new Error(`assets 가 묶음 폴더 밖을 가리킵니다: ${dir}`);
  // 지우기 직전: 지금 맨 위 파일이 가리키는 자산이 지울 목록에 없는지 다시 본다(그새 다른 세션이 새 빌드를 들였을 수 있다)
  const now = assetGraph(plan.dist);
  const live = now.closure(now.top);
  const doomed = new Set(plan.remove.map((r) => r.name));
  const clash = [...live].filter((n) => doomed.has(n));
  if (clash.length) throw new Error(`지금 빌드가 쓰는 자산이 지울 목록에 있습니다(그새 묶음이 바뀜) — 지우지 않았습니다: ${clash.slice(0, 5).join(', ')}`);
  let removed = 0, bytes = 0;
  for (const r of plan.remove) {
    if (r.name.includes('/') || r.name.includes('\\') || !HASHED.test(r.name)) throw new Error(`지울 수 없는 이름: ${r.name}`);
    const file = path.join(dir, r.name);
    let s; try { s = fs.statSync(file); } catch { continue; }
    if (s.mtimeMs !== r.mtimeMs || s.size !== r.size) continue;         // 계획 뒤에 바뀐 파일은 그대로 둔다
    fs.unlinkSync(file); removed++; bytes += r.size;
  }
  return { removed, bytes };
}

const sameFile = (a, b) => { try { const x = fs.statSync(a), y = fs.statSync(b); return x.size === y.size && fs.readFileSync(a).equals(fs.readFileSync(b)); } catch { return false; } };
function putFile(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  const tmp = `${dst}.tmp-${process.pid}`;
  fs.copyFileSync(src, tmp);
  fs.renameSync(tmp, dst);
}

/** 새 빌드(from)를 묶음 폴더(dist)에 덧붙여 들인다. 자산 → 그 밖의 파일 → html 차례. 지우는 것은 없다(정리는 따로) */
export function installStudioDist(from, dist, { backup = null, skipBackup = null } = {}) {
  assertDist(from);
  fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
  const files = walk(from);
  const order = [...files.filter((r) => r.startsWith('assets/')), ...files.filter((r) => !r.startsWith('assets/') && !LAST.test(r)), ...files.filter((r) => !r.startsWith('assets/') && LAST.test(r))];
  const added = [], changed = [];
  for (const rel of order) {
    const src = path.join(from, rel), dst = path.join(dist, rel);
    if (!fs.existsSync(dst)) { putFile(src, dst); added.push(rel); continue; }
    if (sameFile(src, dst)) continue;
    if (rel.startsWith('assets/') && HASHED.test(path.basename(rel))) throw new Error(`같은 해시 이름인데 내용이 다른 자산: ${rel} — 들이지 않았습니다(앞서 들인 ${added.length}개 자산은 남아 있고 index.html 은 바꾸지 않았습니다)`);
    if (backup && !skipBackup?.(rel)) { const keepAt = path.join(backup, rel); fs.mkdirSync(path.dirname(keepAt), { recursive: true }); fs.copyFileSync(dst, keepAt); }
    putFile(src, dst); changed.push(rel);
  }
  return { added, changed, backup };
}

const mb = (n) => `${(n / 1048576).toFixed(1)}MB`;
function main(argv) {
  const [cmd, ...rest] = argv;
  const VALUED = new Set(['--dist', '--keep', '--min-age-hours', '--receipt', '--from', '--backup']);
  const opt = {}; const unknown = [];
  for (let i = 0; i < rest.length; i++) { if (VALUED.has(rest[i])) { opt[rest[i]] = rest[i + 1]; i++; } else unknown.push(rest[i]); }
  if (!['plan', 'prune', 'install'].includes(cmd) || unknown.length || Object.values(opt).some((v) => v === undefined)) {
    console.error(`사용법: node scripts/studio-dist.mjs plan|prune [--dist studio/dist] [--keep ${DEFAULT_KEEP}] [--min-age-hours ${DEFAULT_MIN_AGE_HOURS}] [--receipt <파일>]\n        node scripts/studio-dist.mjs install --from artifacts/<작업>/studio-dist [--dist studio/dist] [--keep ${DEFAULT_KEEP}] [--backup <폴더>] [--receipt <파일>]${unknown.length ? `\n모르는 인자: ${unknown.join(' ')}` : ''}`);
    return 2;
  }
  const dist = path.resolve(ROOT, opt['--dist'] || 'studio/dist');
  const keep = opt['--keep'] === undefined ? DEFAULT_KEEP : Number(opt['--keep']);
  const minAgeHours = opt['--min-age-hours'] === undefined ? DEFAULT_MIN_AGE_HOURS : Number(opt['--min-age-hours']);
  if (!(minAgeHours >= 0)) throw new Error('--min-age-hours 는 0 이상의 수');
  const receipt = { at: new Date().toISOString(), cmd, dist: path.relative(ROOT, dist).replace(/\\/gu, '/') };
  if (cmd === 'install') {
    if (!opt['--from']) throw new Error('install 에는 --from <새 빌드 폴더>가 필요합니다');
    const from = path.resolve(ROOT, opt['--from']);
    const r = installStudioDist(from, dist, { backup: opt['--backup'] ? path.resolve(ROOT, opt['--backup']) : null });
    console.log(`들임: 새 파일 ${r.added.length}개 · 바뀐 파일 ${r.changed.length}개(${r.changed.join(', ') || '없음'})`);
    Object.assign(receipt, { from: path.relative(ROOT, from).replace(/\\/gu, '/'), added: r.added, changed: r.changed, backup: opt['--backup'] || null });
  }
  const plan = planPrune(dist, { keep, minAgeHours });
  console.log(`빌드 ${plan.builds}개 가운데 ${plan.keptBuilds.length}개를 남깁니다:`);
  for (const b of plan.keptBuilds) console.log(`  ${b.at}  ${b.entry}${b.current ? '  (지금)' : ''}  자산 ${b.files}개`);
  console.log(`자산 ${plan.totalFiles}개 ${mb(plan.totalBytes)} → 남김 ${plan.keepFiles}개 ${mb(plan.totalBytes - plan.removeBytes)} · 지움 ${plan.removeFiles}개 ${mb(plan.removeBytes)}(새 파일이라 남김 ${plan.spared.young} · 해시 없는 이름이라 남김 ${plan.spared.unhashed})`);
  Object.assign(receipt, { keep, minAgeHours, builds: plan.builds, keptBuilds: plan.keptBuilds, totalFiles: plan.totalFiles, totalBytes: plan.totalBytes, removeFiles: plan.removeFiles, removeBytes: plan.removeBytes, spared: plan.spared });
  if (cmd === 'plan') { receipt.wouldRemove = plan.remove.map((r) => r.name); }
  else { const done = applyPrune(plan); console.log(`지움: ${done.removed}개 ${mb(done.bytes)}`); Object.assign(receipt, { removed: done.removed, removedBytes: done.bytes, removedNames: plan.remove.map((r) => r.name) }); }
  if (opt['--receipt']) { const file = path.resolve(ROOT, opt['--receipt']); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `${JSON.stringify(receipt, null, 2)}\n`); console.log(`영수증 ${path.relative(ROOT, file)}`); }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = main(process.argv.slice(2)); }
  catch (error) { console.error(`[studio-dist] ${error.message}`); process.exitCode = 1; }
}
