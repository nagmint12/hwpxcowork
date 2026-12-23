// [hwpx-cowork] 2026-12-21 편집기 묶음(studio/dist) 들이기·옛 자산 정리 도구(scripts/studio-dist.mjs) — 꾸민 묶음 폴더로 규칙을 본다.
// 규칙: 지금 빌드 + 새 것부터 keep 개의 빌드를 남긴다 · 여러 빌드가 함께 쓰는 자산은 남는다 · 새로 들어온 파일(min-age 안)과 해시 없는 이름은 지우지 않는다
//       · 들이기는 자산 먼저·html 마지막, 같은 해시 이름인데 내용이 다르면 멈춘다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planPrune, applyPrune, installStudioDist } from '../scripts/studio-dist.mjs';

const HOUR = 3600_000;
const T0 = Date.UTC(2026, 11, 1);
const hash = (i) => `H${String(i).padStart(7, '0')}`;
function put(file, text, mtimeMs) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); if (mtimeMs) fs.utimesSync(file, mtimeMs / 1000, mtimeMs / 1000); }
/** 빌드 i 의 파일: 진입 청크(index) ↔ 청크(plugin) 서로 가리킴, 진입 청크가 WASM·함께 쓰는 자산을 가리킴 */
function addBuild(dist, i, { wasm = i, at = T0 + i * 24 * HOUR } = {}) {
  const A = path.join(dist, 'assets');
  put(path.join(A, `index-${hash(i)}.js`), `import "./plugin-${hash(i)}.js"; const w = "rhwp_bg-${hash(wasm)}.wasm"; const c = "shared-SHARED00.js";`, at);
  put(path.join(A, `plugin-${hash(i)}.js`), `import "./index-${hash(i)}.js";`, at);
  if (!fs.existsSync(path.join(A, `rhwp_bg-${hash(wasm)}.wasm`))) put(path.join(A, `rhwp_bg-${hash(wasm)}.wasm`), `wasm ${wasm}`, at);
  if (!fs.existsSync(path.join(A, 'shared-SHARED00.js'))) put(path.join(A, 'shared-SHARED00.js'), 'export const s = 1;', T0);
  return `index-${hash(i)}.js`;
}
function makeDist(n) {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-dist-'));
  let entry;
  for (let i = 1; i <= n; i++) entry = addBuild(dist, i, { wasm: i === 4 ? 3 : i });      // 4번 빌드는 편집기만 바뀌어 3번의 WASM 을 함께 쓴다
  put(path.join(dist, 'index.html'), `<script type="module" src="/studio/assets/${entry}"></script>`);
  put(path.join(dist, 'assets', 'table-layout-nohash'), 'x', T0);
  return dist;
}
const names = (dist) => fs.readdirSync(path.join(dist, 'assets')).sort();
const now = T0 + 40 * 24 * HOUR;

test('정리: 지금 빌드 + 바로 앞 빌드들을 남기고 더 앞은 지운다', () => {
  const dist = makeDist(6);
  try {
    const plan = planPrune(dist, { keep: 3, now });
    assert.equal(plan.builds, 6);
    assert.deepEqual(plan.keptBuilds.map((b) => b.entry), [`index-${hash(6)}.js`, `index-${hash(5)}.js`, `index-${hash(4)}.js`]);
    assert.equal(plan.keptBuilds[0].current, true);
    const gone = plan.remove.map((r) => r.name).sort();
    // 1·2·3번 빌드의 청크는 지우지만 3번의 WASM 은 4번 빌드가 함께 쓰므로 남는다
    assert.deepEqual(gone, [1, 2, 3].flatMap((i) => [`index-${hash(i)}.js`, `plugin-${hash(i)}.js`]).concat([`rhwp_bg-${hash(1)}.wasm`, `rhwp_bg-${hash(2)}.wasm`]).sort());
    assert.equal(plan.spared.unhashed, 1, '해시 없는 이름은 지우지 않는다');
    const done = applyPrune(plan);
    assert.equal(done.removed, gone.length);
    const left = names(dist);
    for (const keep of [`rhwp_bg-${hash(3)}.wasm`, 'shared-SHARED00.js', 'table-layout-nohash', `plugin-${hash(4)}.js`]) assert.ok(left.includes(keep), keep);
    assert.equal(planPrune(dist, { keep: 3, now }).removeFiles, 0, '두 번째 정리는 지울 것이 없다');
  } finally { fs.rmSync(dist, { recursive: true, force: true }); }
});

test('정리: 새로 들어온 파일은 지우지 않는다(다른 세션이 반영하는 중일 수 있다)', () => {
  const dist = makeDist(6);
  try {
    // 진입 청크가 아직 안 들어온 새 빌드의 청크 — 어느 빌드에서도 닿지 않지만 방금 들어왔다
    put(path.join(dist, 'assets', `plugin-${hash(9)}.js`), 'import "./index-H0000009.js";', now - HOUR);
    const plan = planPrune(dist, { keep: 1, minAgeHours: 24, now });
    assert.ok(!plan.remove.some((r) => r.name === `plugin-${hash(9)}.js`));
    assert.equal(plan.spared.young, 1);
    assert.deepEqual(plan.keptBuilds.map((b) => b.entry), [`index-${hash(6)}.js`]);
  } finally { fs.rmSync(dist, { recursive: true, force: true }); }
});

test('정리: 되돌린 뒤(index.html 이 앞 빌드를 가리킴)에도 지금 빌드는 늘 남는다', () => {
  const dist = makeDist(6);
  try {
    put(path.join(dist, 'index.html'), `<script type="module" src="/studio/assets/index-${hash(2)}.js"></script>`);
    const plan = planPrune(dist, { keep: 2, now });
    assert.deepEqual(plan.keptBuilds.map((b) => b.entry), [`index-${hash(2)}.js`, `index-${hash(6)}.js`]);
    applyPrune(plan);
    for (const keep of [`index-${hash(2)}.js`, `plugin-${hash(2)}.js`, `rhwp_bg-${hash(2)}.wasm`]) assert.ok(names(dist).includes(keep), keep);
  } finally { fs.rmSync(dist, { recursive: true, force: true }); }
});

test('정리: 계획 뒤에 묶음이 바뀌어 지금 빌드의 자산이 지울 목록에 들면 지우지 않는다', () => {
  const dist = makeDist(4);
  try {
    const plan = planPrune(dist, { keep: 1, now });
    put(path.join(dist, 'index.html'), `<script type="module" src="/studio/assets/index-${hash(1)}.js"></script>`);
    assert.throws(() => applyPrune(plan), /지금 빌드가 쓰는 자산/u);
    assert.ok(names(dist).includes(`index-${hash(1)}.js`));
  } finally { fs.rmSync(dist, { recursive: true, force: true }); }
});

test('들이기: 자산을 덧붙이고 맨 위 파일을 바꾸며 사본을 남긴다 — 옛 자산은 그대로', () => {
  const dist = makeDist(2);
  const from = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-new-'));
  const backup = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-bak-'));
  try {
    const entry = addBuild(from, 7);
    put(path.join(from, 'index.html'), `<script type="module" src="/studio/assets/${entry}"></script>`);
    put(path.join(from, 'cowork-build.json'), '{"n":7}');
    const before = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
    const r = installStudioDist(from, dist, { backup });
    assert.ok(r.added.includes(`assets/${entry}`) && r.added.includes('cowork-build.json'));
    assert.deepEqual(r.changed, ['index.html']);
    assert.equal(fs.readFileSync(path.join(backup, 'index.html'), 'utf8'), before, '바뀐 맨 위 파일의 사본');
    assert.ok(names(dist).includes(`index-${hash(1)}.js`), '들이기는 지우지 않는다');
    assert.equal(installStudioDist(from, dist).added.length, 0, '다시 들이면 바뀌는 것이 없다');
    // 같은 해시 이름인데 내용이 다른 자산이면 멈춘다
    put(path.join(from, 'assets', entry), 'different');
    assert.throws(() => installStudioDist(from, dist), /같은 해시 이름인데 내용이 다른 자산/u);
  } finally { for (const d of [dist, from, backup]) fs.rmSync(d, { recursive: true, force: true }); }
});
