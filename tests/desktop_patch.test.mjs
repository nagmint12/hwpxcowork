// Windows 앱 업데이트(2026-12-24 파일 단위): 만들기 → 서명 → 바뀐 파일만 받기(가짜 GitHub) → 다음 실행에서 넣기 · 실패·중단·시작 실패면 되돌리기
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { APP_DIR, shellId } from '../scripts/desktop-files.mjs';
import { PATCH_MANIFEST, PATCH_PUBLIC_KEY, PATCH_PUBLIC_KEY_MLDSA, checkInstaller, downloadInstaller, filesInfo, installerInfo, parseFileList, planRanges, sha256, signManifest, verifyManifest } from '../deploy/desktop/patch-update.mjs';
import { APP_LIST, compareVersion, confirmStart, installedList, readState, rescue, safePath, startUpdates, storeDir, takeReport, unconfirmedUpdate, undoAtNextStart, writeState } from '../deploy/desktop/file-swap.mjs';
import { BASE, KEYS, REPO, build, check, github, install, keys, noise, put, release, sent, tree, work } from './helpers/desktop-update.mjs';

test('판 비교와 바꿀 수 있는 자리: resources 의 app·payload·runtime 과 목록만', () => {
  assert.ok(compareVersion('0.7.10', '0.7.9') > 0); assert.equal(compareVersion('0.9.3', '0.9.3'), 0); assert.ok(compareVersion('0.9.3', '0.10.0') < 0);
  for (const bad of ['', '/abs', '../x', 'app/../../x', 'app\\main.mjs', 'C:/x', 'app//b', 'app', 'app.asar', 'elevate.exe', 'update/job.json', 'payload/./x', null]) assert.equal(safePath(bad), false, String(bad));
  for (const ok of ['app/main.mjs', 'payload/app/server/index.js', 'runtime/node.exe', APP_LIST]) assert.equal(safePath(ok), true, ok);
  assert.match(PATCH_PUBLIC_KEY, /BEGIN PUBLIC KEY/);
});

test('서명: 고친 목록·다른 열쇠는 거절', () => {
  const { priv, pub, pqPriv, pqPub } = KEYS;
  const m = signManifest({ app: 'hwpx-cowork-windows', version: '0.7.2' }, priv, pqPriv);
  assert.equal(m.schema, 1, '옛 앱이 읽도록 schema 는 1 그대로');
  assert.equal(verifyManifest(m, pub, pqPub).version, '0.7.2');
  assert.throws(() => verifyManifest({ ...m, body: m.body.replace('0.7.2', '0.7.9') }, pub, pqPub), /서명/);
  assert.throws(() => verifyManifest(m, keys().pub, pqPub), /서명/);
  assert.throws(() => verifyManifest(m), /서명/, '앱에 든 공개 열쇠로는 시험 열쇠 서명이 풀리지 않는다');
});

test('두 겹 서명(Ed25519 + ML-DSA-65): 둘 다 맞아야 받는다', () => {
  const { priv, pub, pqPriv, pqPub } = KEYS;
  const m = signManifest({ app: 'hwpx-cowork-windows', version: '0.7.2' }, priv, pqPriv);
  // ML-DSA 서명이 없거나(옛 꼴) 다른 열쇠·다른 글의 것이면 Ed25519 가 맞아도 거절
  const { signature_mldsa: _, ...edOnly } = m;
  assert.throws(() => verifyManifest(edOnly, pub, pqPub), /두 번째\(ML-DSA\) 서명이 없습니다/);
  assert.throws(() => verifyManifest(m, pub, keys().pqPub), /두 번째\(ML-DSA\) 서명이 맞지 않습니다/);
  const other = signManifest({ app: 'hwpx-cowork-windows', version: '0.7.9' }, priv, pqPriv);
  assert.throws(() => verifyManifest({ ...m, signature_mldsa: other.signature_mldsa }, pub, pqPub), /두 번째\(ML-DSA\) 서명이 맞지 않습니다/);
  // Ed25519 가 뚫린 경우의 흉내: 공격자가 Ed25519 로만 새 글에 서명하고 ML-DSA 칸은 옛 것을 붙임 → 거절
  const forged = { ...m, body: other.body, signature: other.signature };
  assert.throws(() => verifyManifest(forged, pub, pqPub), /두 번째\(ML-DSA\) 서명이 맞지 않습니다/);
  // 두 번째 열쇠 자리에 ML-DSA 가 아닌 열쇠를 주면 서명도 검증도 하지 않는다
  assert.throws(() => signManifest({ app: 'x' }, priv, priv), /ML-DSA-65 비밀 열쇠/);
  assert.throws(() => signManifest({ app: 'x' }, pqPriv, pqPriv), /Ed25519 비밀 열쇠/);
  assert.throws(() => verifyManifest(m, pub, pub), /ML-DSA-65 가 아닙니다/);
  assert.equal(crypto.createPublicKey(PATCH_PUBLIC_KEY_MLDSA).asymmetricKeyType, 'ml-dsa-65'); assert.equal(crypto.createPublicKey(PATCH_PUBLIC_KEY).asymmetricKeyType, 'ed25519');
});

test('어느 판에서든 바뀐 파일만 받아 새 판과 똑같아진다 — 서버·엔진·화면은 다시 시작 없이, 앱 본체가 바뀌면 다시 시작', async (t) => {
  const dir = await work(t), profile = path.join(dir, 'profile');
  const v3 = build(path.join(dir, 'b3'), '0.9.3');
  const v4 = build(path.join(dir, 'b4'), '0.9.4', { 'payload/app/server/index.js': 'server-v2', 'payload/app/scripts/old.mjs': null, 'payload/app/scripts/new.mjs': 'new' });
  // 0.9.5: 서버는 0.9.3 내용으로 되돌아가고, 앱 본체·Node 가 바뀌고, 화면 폴더 이름만 바뀐다
  const v5 = build(path.join(dir, 'b5'), '0.9.5', { 'app/main.mjs': 'main-v2', 'runtime/node.exe': 'node-v2', 'payload/app/scripts/old.mjs': null, 'payload/app/scripts/new.mjs': 'new', 'payload/app/web/app-aaa/ui.js': null, 'payload/app/web/app-bbb/ui.js': BASE['payload/app/web/app-aaa/ui.js'] });
  await release(v4, path.join(dir, 'r4'));
  const made = await release(v5, path.join(dir, 'r5'), { previous: [v3, v4] });
  assert.deepEqual(made.previous.map(p => p.from), ['0.9.3', '0.9.4']); assert.ok(made.previous.every(p => !p.installerNeeded && p.bytes < 2000), JSON.stringify(made.previous));

  // 0.9.3 → 0.9.4 (payload 만)
  const app = install(v3, path.join(dir, '설치 폴더')), before = tree(app), log = [];
  const d4 = await check(app, profile, github(path.join(dir, 'r4'), { log }));
  assert.equal(d4.action, 'files'); assert.equal(d4.current, '0.9.3'); assert.equal(d4.version, '0.9.4');
  assert.ok(sent(log) < 3000, `엔진(700KB)·화면(40KB)은 받지 않는다: ${sent(log)}`);
  assert.deepEqual(tree(app), before, '받기만으로는 앱 파일을 바꾸지 않는다');
  assert.deepEqual((await check(app, profile, github(path.join(dir, 'r4'), { answer: ({ name }) => { if (name.endsWith('.bin')) throw new Error('다시 받으면 안 됨'); } }))).count, d4.count, '받아 둔 판은 다시 받지 않는다');
  assert.deepEqual(startUpdates(app), { restart: false }, '앱 본체가 그대로면 다시 시작하지 않는다');
  assert.deepEqual(tree(app), tree(path.join(v4, APP_DIR, 'resources'))); assert.equal(installedList(app).version, '0.9.4');
  assert.deepEqual(takeReport(app), { ok: true, version: '0.9.4', from: '0.9.3', why: undefined, left: undefined }); assert.equal(takeReport(app), null, '한 번만 알린다');
  confirmStart(app);
  assert.equal((await check(app, profile, github(path.join(dir, 'r4')))).action, 'none');

  // 0.9.4 → 0.9.5, 그리고 0.9.4 를 건너뛴 0.9.3 → 0.9.5: 둘 다 새 판과 같아진다
  const skipped = install(v3, path.join(dir, 'skipped'));
  for (const each of [app, skipped]) {
    const seen = [], d5 = await check(each, profile, github(path.join(dir, 'r5'), { log: seen }));
    assert.equal(d5.action, 'files'); assert.ok(sent(seen) < 3000, `이름만 바뀐 화면 파일(40KB)도 받지 않는다: ${sent(seen)}`);
    assert.deepEqual(startUpdates(each), { restart: true }, '앱 본체가 바뀌면 다시 시작');
    assert.deepEqual(tree(each), tree(path.join(v5, APP_DIR, 'resources')), '빈 폴더도 남지 않는다');
    assert.deepEqual(startUpdates(each), { restart: false }); confirmStart(each);
  }
});

test('확정하면 바로 앞 판의 파일만 남긴다', async (t) => {
  const dir = await work(t), v1 = build(path.join(dir, 'b1'), '1.0.0'), app = install(v1, path.join(dir, 'app')), profile = path.join(dir, 'p');
  for (const [i, text] of ['server-v2', 'server-v3'].entries()) {
    const v = build(path.join(dir, `n${i}`), `1.0.${i + 1}`, { 'payload/app/server/index.js': text }); await release(v, path.join(dir, `r${i}`));
    await check(app, profile, github(path.join(dir, `r${i}`))); startUpdates(app);
    assert.ok(fs.readdirSync(storeDir(app)).length > 3, '확정 전에는 새 것·앞 것이 모두 있다'); confirmStart(app);
  }
  const left = fs.readdirSync(storeDir(app)); assert.ok(left.includes(sha256('server-v2')), '바로 앞 판'); assert.ok(!left.includes(sha256('server-v1')) && !left.includes(sha256('server-v3')), left.join());
});

test('0.9.2 이하의 앱은 같은 목록에서 설치 파일 안내를 본다(그 판의 코드 그대로)', async (t) => {
  const dir = await work(t), v = build(path.join(dir, 'b'), '0.9.3', {}, { setup: 'setup-file' }); await release(v, path.join(dir, 'r'));
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'r', PATCH_MANIFEST), 'utf8'));
  // 0.7.9 이하 verifyManifest(Ed25519 하나) · 0.9.2 planPatch
  const oldVerify = (m) => { if (m?.schema !== 1 || typeof m.body !== 'string' || typeof m.signature !== 'string') throw new Error('형식'); if (!crypto.verify(null, Buffer.from(m.body), KEYS.pub, Buffer.from(m.signature, 'base64'))) throw new Error('서명'); return JSON.parse(m.body); };
  const planPatch = (body, { appVersion, current }) => compareVersion(body.version, current || appVersion) <= 0 ? 'none' : body.full || body.base !== appVersion ? 'full' : 'patch';
  const body = oldVerify(manifest);
  for (const old of ['0.7.6', '0.9.0', '0.9.2']) assert.equal(planPatch(body, { appVersion: old }), 'full', old);
  assert.equal(planPatch(body, { appVersion: '0.9.3' }), 'none'); assert.deepEqual([body.files, body.removed], [[], []]);
  assert.equal(installerInfo(body).asset, 'HwpxCowork-Setup-0.9.3-20261230.exe');
});

test('Electron 부분이 바뀐 판만 설치 파일 — exe 의 판 번호(.rsrc)만 다르면 같은 것으로 본다', async (t) => {
  const dir = await work(t), v1 = build(path.join(dir, 'b1'), '1.0.0'), same = build(path.join(dir, 'b2'), '1.0.1', { 'app/main.mjs': 'main-v2' }), other = build(path.join(dir, 'b3'), '1.0.2', {}, { electron: 'electron-44', setup: 'setup-file' });
  assert.notDeepEqual(fs.readFileSync(path.join(v1, APP_DIR, 'Hwpx Cowork.exe')), fs.readFileSync(path.join(same, APP_DIR, 'Hwpx Cowork.exe')), '판 번호 때문에 exe 바이트는 다르다');
  assert.equal(shellId(path.join(v1, APP_DIR)), shellId(path.join(same, APP_DIR))); assert.notEqual(shellId(path.join(v1, APP_DIR)), shellId(path.join(other, APP_DIR)));
  const made = await release(other, path.join(dir, 'r3'), { previous: [v1] }); assert.match(made.previous[0].installerNeeded, /Electron/);
  const app = install(v1, path.join(dir, 'app')), log = [], r = await check(app, path.join(dir, 'p'), github(path.join(dir, 'r3'), { log }));
  assert.equal(r.action, 'full'); assert.equal(r.installer.asset, 'HwpxCowork-Setup-1.0.2-20261230.exe'); assert.equal(sent(log), 0);
  // 설치된 목록을 잃은 앱도 설치 파일로 간다
  fs.unlinkSync(path.join(app, APP_LIST)); assert.equal((await check(app, path.join(dir, 'p'), github(path.join(dir, 'r3')))).action, 'full');
});

test('백신이 격리했거나 잘린 파일은 목록이 같아도 다시 넣는다', async (t) => {
  const dir = await work(t), v1 = build(path.join(dir, 'b1'), '1.0.0'), v2 = build(path.join(dir, 'b2'), '1.0.1', { 'payload/app/server/index.js': 'server-v2' }); await release(v2, path.join(dir, 'r'));
  const app = install(v1, path.join(dir, 'app')); fs.unlinkSync(path.join(app, 'payload/app/vendor/engine.wasm')); fs.writeFileSync(path.join(app, 'runtime/node.exe'), 'node');
  await check(app, path.join(dir, 'p'), github(path.join(dir, 'r'))); startUpdates(app);
  assert.deepEqual(tree(app), tree(path.join(v2, APP_DIR, 'resources')));
});

test('구간 받기를 모르는 프록시(200)·끊긴 연결: 끝내 같은 결과이고, 이미 받은 파일은 다시 받지 않는다', async (t) => {
  const dir = await work(t), v1 = build(path.join(dir, 'b1'), '1.0.0'), changes = { 'payload/app/a.bin': noise('a', 300_000), 'payload/app/b.bin': noise('b', 300_000), 'payload/app/z/c.bin': noise('c', 300_000) }, v2 = build(path.join(dir, 'b2'), '1.0.1', changes); await release(v2, path.join(dir, 'r'));
  const whole = install(v1, path.join(dir, 'whole')); assert.equal((await check(whole, path.join(dir, 'p'), github(path.join(dir, 'r'), { ranges: false }))).action, 'files');
  startUpdates(whole); assert.deepEqual(tree(whole), tree(path.join(v2, APP_DIR, 'resources')));
  // 첫 요청(목록) 뒤 구간마다 한 번씩 절반에서 끊는다
  const app = install(v1, path.join(dir, 'app')), cut = new Set(), log = [], progress = [];
  const answer = ({ name, data, want }) => { if (!name.endsWith('.bin') || !want || want[1] === '0' || cut.has(want[1])) return null; cut.add(want[1]); const part = data.subarray(Number(want[1]), Number(want[2]) + 1); log.push([name, part.length / 2]);
    return new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(part.subarray(0, part.length >> 1))); c.error(new Error('끊김')); } }), { status: 206, headers: { 'content-range': `bytes ${want[1]}-${want[2]}/${data.length}` } }); };
  assert.equal((await check(app, path.join(dir, 'p'), github(path.join(dir, 'r'), { answer, log }), { onProgress: p => progress.push(p) })).action, 'files');
  assert.ok(cut.size >= 1); assert.ok(progress.every((p, i) => p >= (progress[i - 1] || 0) && p <= 1), '진행률은 줄지 않는다');
  assert.ok(sent(log) < 900_000 * 1.6, `이미 받은 파일은 빼고 다시: ${sent(log)}`);
  startUpdates(app); assert.deepEqual(tree(app), tree(path.join(v2, APP_DIR, 'resources')));
});

test('묶음이 바뀌었거나 목록 꼴이 틀리면 받지 않고 앱은 그대로', async (t) => {
  const dir = await work(t), v1 = build(path.join(dir, 'b1'), '1.0.0'), v2 = build(path.join(dir, 'b2'), '1.0.1', { 'payload/app/a.bin': noise('a', 50_000) }), made = await release(v2, path.join(dir, 'r'));
  const app = install(v1, path.join(dir, 'app')), before = tree(app), file = path.join(dir, 'r', made.asset), good = fs.readFileSync(file);
  const head = JSON.parse(JSON.parse(fs.readFileSync(path.join(dir, 'r', PATCH_MANIFEST), 'utf8')).body).tree.list.bytes;   // 목록 바로 뒤가 앱 본체와 새 파일 a.bin
  for (const [at, why] of [[20, '목록'], [head + 5000, '내용']]) {
    const bad = Buffer.from(good); bad[at] ^= 0xff; fs.writeFileSync(file, bad);
    await assert.rejects(check(app, path.join(dir, 'p'), github(path.join(dir, 'r'))), undefined, why); assert.equal(readState(app, 'pending'), null);
  }
  assert.deepEqual(startUpdates(app), { restart: false }); assert.deepEqual(tree(app), before);
  const hex = 'a'.repeat(64), ok = [['app/package.json', 5, hex, 0, 5]], parse = files => parseFileList(JSON.stringify({ version: '1', shell: hex, files }), { version: '1', shell: hex, room: 10 });
  assert.equal(parse(ok).size, 1);
  for (const bad of [[['../x', 1, hex, 0, 1]], [[APP_LIST, 1, hex, 0, 1]], [['app/x', 1, 'zz', 0, 1]], [['app/x', 1, hex, 0, 2]], [['app/x', 9, hex, 5, 9]], [ok[0]], [['app/x', -1, hex, 0, 0]]]) assert.throws(() => parse([...ok, ...bad]), /올바르지 않습니다/, JSON.stringify(bad));
  assert.throws(() => parse([['app/x', 1, hex, 0, 1]]), /앱 본체가 없습니다/); assert.throws(() => parseFileList(JSON.stringify({ version: '2', shell: hex, files: ok }), { version: '1', shell: hex, room: 10 }), /이 판의 것이 아닙니다/);
  assert.equal(filesInfo({ tag: 't', tree: { asset: '../x.bin', bytes: 1, shell: hex, list: { bytes: 1, sha256: hex } } }), null);
  assert.deepEqual(planRanges([{ at: 900, packed: 10 }, { at: 0, packed: 10 }, { at: 20, packed: 5 }], { gap: 100, max: 1000 }).map(r => [r.start, r.end, r.items.length]), [[0, 25, 2], [900, 910, 1]]);
});

test('넣다가 잠긴 파일을 만나면 되돌리고, 두 번 실패한 판은 설치 파일로 안내한다', async (t) => {
  const dir = await work(t), profile = path.join(dir, 'p'), v1 = build(path.join(dir, 'b1'), '1.0.0'), v2 = build(path.join(dir, 'b2'), '1.0.1', { 'payload/app/server/index.js': 'server-v2', 'payload/app/new.js': 'new', 'app/main.mjs': 'main-v2' }, { setup: 'setup-file' }); await release(v2, path.join(dir, 'r'));
  const app = install(v1, path.join(dir, 'app')), before = tree(app);
  for (const time of [1, 2]) {
    const log = []; assert.equal((await check(app, profile, github(path.join(dir, 'r'), { log }))).action, 'files'); if (time === 2) assert.ok(sent(log) < 1000, '받은 파일은 남아 있어 목록만 다시 받는다');
    let tries = 0; const rename = (from, to) => { if ([from, to].some(f => f.endsWith(`server${path.sep}index.js`)) && fs.readFileSync(path.join(app, 'payload/app/server/index.js'), 'utf8') === 'server-v1') { tries++; throw Object.assign(new Error('locked'), { code: 'EPERM', path: to }); } fs.renameSync(from, to); };
    assert.deepEqual(startUpdates(app, { rename, retries: 2, retryMs: 1 }), { restart: false }); assert.ok(tries >= 3, '잠김은 다시 시도한다');
    assert.deepEqual(tree(app), before, '실패하면 처음과 같다'); assert.equal(readState(app, 'job'), null);
    const report = takeReport(app); assert.equal(report.ok, false); assert.equal(report.version, '1.0.1'); assert.equal(report.from, '1.0.0'); assert.match(report.why, /EPERM/);
  }
  const r = await check(app, profile, github(path.join(dir, 'r'))); assert.equal(r.action, 'full'); assert.equal(r.failed, true); assert.ok(r.installer);
  // 그다음 판은 다시 파일 단위로
  const v3 = build(path.join(dir, 'b3'), '1.0.2', { 'payload/app/server/index.js': 'server-v3' }); await release(v3, path.join(dir, 'r3')); assert.equal((await check(app, profile, github(path.join(dir, 'r3')))).action, 'files');
});

test('바꾸다가 전원이 꺼지면(일부만 바뀜) 다음 시작 때 되돌린다 — 본체를 불러오지 못하는 상태여도', async (t) => {
  const dir = await work(t), v1 = build(path.join(dir, 'b1'), '1.0.0'), v2 = build(path.join(dir, 'b2'), '1.0.1', { 'app/main.mjs': 'main-v2', 'payload/app/server/index.js': 'server-v2', 'payload/app/scripts/old.mjs': null, 'payload/app/new.js': 'new' }); await release(v2, path.join(dir, 'r'));
  for (const [name, recover] of [['start', app => startUpdates(app).restart], ['rescue', app => rescue(app)]]) {
    const app = install(v1, path.join(dir, name)), before = tree(app); await check(app, path.join(dir, 'p'), github(path.join(dir, 'r')));
    // 몇 파일 바꾼 뒤 프로세스가 사라진 것처럼: 다음 파일부터 되돌리기까지 모두 실패시키고, 그 프로세스는 없다
    let n = 0; startUpdates(app, { rename: (from, to) => { if (++n > 2) throw new Error('전원 꺼짐'); fs.renameSync(from, to); }, retries: 0 });
    assert.notDeepEqual(tree(app), before, '일부만 바뀐 상태'); const job = readState(app, 'job'); assert.ok(job); writeState(app, 'job', { ...job, pid: 999999 });
    assert.equal(recover(app), true, '앱 본체를 되돌렸으니 다시 시작'); assert.deepEqual(tree(app), before); assert.equal(readState(app, 'job'), null); assert.equal(takeReport(app).ok, false);
  }
});

test('새 판에서 앱이 두 번 열리지 않으면 세 번째 시작에서 앞 판으로, 본체를 불러오지 못하면 바로', async (t) => {
  const dir = await work(t), profile = path.join(dir, 'p'), v1 = build(path.join(dir, 'b1'), '1.0.0'), v2 = build(path.join(dir, 'b2'), '1.0.1', { 'app/main.mjs': 'main-broken' }, { setup: 'setup-file' }); await release(v2, path.join(dir, 'r'));
  const before = tree(path.join(v1, APP_DIR, 'resources')), next = tree(path.join(v2, APP_DIR, 'resources'));
  const app = install(v1, path.join(dir, 'app')); await check(app, profile, github(path.join(dir, 'r')));
  assert.equal(startUpdates(app).restart, true);
  for (let i = 0; i < 2; i++) { assert.equal(startUpdates(app).restart, false); assert.deepEqual(tree(app), next); }   // 열리지 못한 시작 두 번(확정 없음)
  assert.equal(startUpdates(app).restart, true); assert.deepEqual(tree(app), before); assert.match(takeReport(app).why, /열리지 않았습니다/);
  assert.equal((await check(app, profile, github(path.join(dir, 'r')))).failed, true, '같은 판을 다시 넣지 않는다');
  // 오류 창에서 [이전 버전으로 되돌리기]를 고르면 바로 다음 시작에서
  const asked = install(v1, path.join(dir, 'asked')); await check(asked, profile, github(path.join(dir, 'r'))); startUpdates(asked); startUpdates(asked);
  assert.equal(unconfirmedUpdate(asked).from, '1.0.0'); undoAtNextStart(asked); assert.equal(startUpdates(asked).restart, true); assert.deepEqual(tree(asked), before); assert.equal(unconfirmedUpdate(asked), null);
  const quick = install(v1, path.join(dir, 'quick')); await check(quick, profile, github(path.join(dir, 'r'))); startUpdates(quick);
  assert.equal(rescue(quick), true); assert.deepEqual(tree(quick), before); assert.equal(rescue(quick), false, '되돌릴 것이 없으면 거짓');
  // 확정한 판은 그 뒤 몇 번을 못 열려도 되돌리지 않는다(업데이트 탓이 아니다)
  const fine = install(v1, path.join(dir, 'fine')); await check(fine, profile, github(path.join(dir, 'r'))); startUpdates(fine); confirmStart(fine); assert.equal(unconfirmedUpdate(fine), null);
  for (let i = 0; i < 5; i++) startUpdates(fine); assert.equal(rescue(fine), false); assert.deepEqual(tree(fine), next);
});

test('다른 프로그램이 띄워 둔 node.exe 도 바꾼다(MCP 로 연결한 AI 앱)', { skip: process.platform !== 'win32' }, async (t) => {
  const dir = await work(t), v1 = build(path.join(dir, 'b1'), '1.0.0', { 'runtime/node.exe': fs.readFileSync(process.execPath) }), v2 = build(path.join(dir, 'b2'), '1.0.1'); await release(v2, path.join(dir, 'r'));
  const app = install(v1, path.join(dir, 'app')), child = spawn(path.join(app, 'runtime/node.exe'), ['-e', 'console.log("on"); setInterval(() => {}, 1000)'], { stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    await new Promise((resolve, reject) => { child.stdout.once('data', resolve); child.once('error', reject); child.once('exit', reject); });
    await check(app, path.join(dir, 'p'), github(path.join(dir, 'r'))); startUpdates(app, { retries: 2, retryMs: 20 });
    assert.deepEqual(tree(app), tree(path.join(v2, APP_DIR, 'resources'))); assert.equal(child.exitCode, null, '켜 둔 프로그램은 그대로 돈다'); confirmStart(app);
  } finally { const gone = new Promise(resolve => child.once('exit', resolve)); child.kill(); await gone; }
});

test('만들기: 빌드 뒤 고친 앱 폴더·바뀐 설치 파일·이미 있는 결과 폴더면 멈춘다', async (t) => {
  const dir = await work(t), v = build(path.join(dir, 'b'), '1.0.0', {}, { setup: 'setup-file' });
  await release(v, path.join(dir, 'r')); await assert.rejects(release(v, path.join(dir, 'r')), /이미 있는 폴더/);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'r')).sort(), ['hwpx-cowork-files-1.0.0.bin', PATCH_MANIFEST]);
  put(path.join(v, 'installer', 'HwpxCowork-Setup-1.0.0-20261230.exe'), 'other'); await assert.rejects(release(v, path.join(dir, 'r2')), /BUILD-INFO 와 다릅니다/);
  put(path.join(v, APP_DIR, 'resources/payload/app/server/index.js'), '손으로 고침'); await assert.rejects(release(v, path.join(dir, 'r2')), /다시 빌드하세요/);
  assert.equal(fs.existsSync(path.join(dir, 'r2')), false);
});

// 앱이 설치 파일까지 받기: 서명된 목록의 이름·크기·해시로만 받고, 다르면 남기지 않는다
const SETUP = 'HwpxCowork-Setup-0.9.3-20261230.exe';
test('설치 파일 받기: 목록에 실어 받고 해시를 확인, 다시 받지 않고, 다음 판에서 옛 설치 파일을 치운다', async (t) => {
  const dir = await work(t), text = 'setup-'.repeat(5000), v = build(path.join(dir, 'b'), '0.9.3', {}, { electron: 'electron-44', setup: text }), out = path.join(dir, 'out'), profile = path.join(dir, 'profile');
  await release(v, out); fs.copyFileSync(path.join(v, 'installer', SETUP), path.join(out, SETUP));
  const app = install(build(path.join(dir, 'old'), '0.9.2'), path.join(dir, 'app')), fetchImpl = github(out);
  const r = await check(app, profile, fetchImpl);
  assert.equal(r.action, 'full'); assert.equal(r.installer.asset, SETUP); assert.equal(r.installer.tag, 'windows-app-test');
  const folder = path.join(profile, 'updates', 'installer'); put(path.join(folder, 'HwpxCowork-Setup-0.9.2-20261224.exe'), 'old'); put(path.join(folder, '내 메모.txt'), 'keep');
  const seen = [];
  const file = await downloadInstaller({ repo: REPO, installer: r.installer, profile, fetchImpl, onProgress: (p) => seen.push(p) });
  assert.equal(fs.readFileSync(file, 'utf8'), text); assert.equal(seen.at(-1), 1);
  assert.deepEqual(fs.readdirSync(folder).sort(), [SETUP, '내 메모.txt'].sort(), '옛 설치 파일만 치우고 다른 파일은 둔다');
  assert.equal(await downloadInstaller({ repo: REPO, installer: r.installer, profile, fetchImpl: async () => { throw new Error('다시 받으면 안 됨'); } }), file);
  // 받은 뒤 바뀐 파일은 실행 직전 확인에서 걸리고, 다시 받으면 제 파일로 돌아온다
  fs.appendFileSync(file, 'x'); await assert.rejects(checkInstaller(file, r.installer), /목록과 다릅니다/);
  await downloadInstaller({ repo: REPO, installer: r.installer, profile, fetchImpl }); await checkInstaller(file, r.installer);
  // 설치를 마친 판(최신)이면 설치 파일을 치운다
  assert.equal((await check(install(v, path.join(dir, 'new')), profile, fetchImpl)).action, 'none');
  assert.deepEqual(fs.readdirSync(folder), ['내 메모.txt']);
});
test('설치 파일 받기: 바뀐 파일·더 큰 파일·끊긴 연결·멈춤은 거절하고 받던 파일을 남기지 않는다', async (t) => {
  const dir = await work(t), good = Buffer.from('good-setup'), installer = { tag: 't', asset: SETUP, bytes: good.length, sha256: sha256(good) };
  const run = (body, more = {}) => downloadInstaller({ repo: REPO, installer, profile: dir, fetchImpl: async (_u, init) => typeof body === 'function' ? body(init) : new Response(body), ...more });
  await assert.rejects(run('evil-setup'), /목록과 다릅니다/);
  await assert.rejects(run('good-setup-and-more'), /목록보다 큽니다/);
  await assert.rejects(run('good'), /목록과 다릅니다/);
  await assert.rejects(run(() => new Response('', { status: 404 })), /GitHub 응답 404/);
  const hang = (init) => new Response(new ReadableStream({ start(c) { c.enqueue(good.subarray(0, 3)); init.signal.addEventListener('abort', () => c.error(init.signal.reason)); } }));
  await assert.rejects(run(hang, { stallMs: 60 }), /연결이 멈췄습니다/);
  const stop = new AbortController(); setTimeout(() => stop.abort(new Error('앱을 끝냄')), 30);
  await assert.rejects(run(hang, { signal: stop.signal }), /앱을 끝냄/);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'updates', 'installer')), []);
});
test('설치 파일 칸: 꼴이 다른 이름·크기·해시는 쓰지 않는다', () => {
  const ok = { asset: SETUP, bytes: 10, sha256: 'a'.repeat(64) };
  assert.ok(installerInfo({ tag: 't', installer: ok }));
  for (const bad of [{ asset: '../x.exe' }, { asset: 'HwpxCowork-Setup-1/../../x.exe' }, { asset: 'other.exe' }, { asset: SETUP + '.bat' }, { bytes: 0 }, { bytes: 1.5 }, { bytes: 2 ** 40 }, { sha256: 'A'.repeat(64) }, { sha256: '' }])
    assert.equal(installerInfo({ tag: 't', installer: { ...ok, ...bad } }), null, JSON.stringify(bad));
  assert.equal(installerInfo({ installer: ok }), null); assert.equal(installerInfo({ tag: 't' }), null);
});
