// Windows 앱 GitHub 패치 업데이트(2026-12-02): 만들기 → 서명 → 받기(가짜 GitHub) → 다음 실행 적용 → 다음 패치 · 실패하면 되돌림
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { buildInstallerManifest, buildPatch } from '../scripts/make-desktop-patch.mjs';
import { PATCH_MANIFEST, PATCH_PUBLIC_KEY, applyPendingPatch, downloadPatch, effectiveVersion, planPatch, safePatchPath, signManifest, verifyManifest, unpackPatch } from '../deploy/desktop/patch-update.mjs';

const keys = () => { const k = crypto.generateKeyPairSync('ed25519'); return { priv: k.privateKey.export({ type: 'pkcs8', format: 'pem' }), pub: k.publicKey.export({ type: 'spki', format: 'pem' }) }; };
const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const APP = path.join('app', 'Hwpx Cowork-win32-x64', 'resources');
function build(root, version, files, { electron = '43.8.10', main = 'main-v1' } = {}) {
  put(path.join(root, 'BUILD-INFO.json'), JSON.stringify({ version, electron, node: '24.22.2' }));
  put(path.join(root, 'desktop-source', 'package.json'), JSON.stringify({ name: 'hwpx-cowork-desktop', version }));
  put(path.join(root, 'desktop-source', 'main.mjs'), main);
  put(path.join(root, APP, 'runtime', 'node.exe'), 'node-binary');
  for (const [rel, text] of Object.entries(files)) put(path.join(root, APP, 'payload', 'app', ...rel.split('/')), text);
  return root;
}
function tree(dir) {
  const out = {};
  (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out[path.relative(dir, p).split(path.sep).join('/')] = fs.readFileSync(p, 'utf8'); } })(dir);
  return out;
}
const without = (t, dir) => Object.fromEntries(Object.entries(t).filter(([k]) => !k.startsWith(dir)));
// 가짜 GitHub: latest/download/<목록> 과 download/<태그>/<파일> 을 out 폴더에서
function fakeGithub(repo, outDir) {
  return async (url) => {
    const name = decodeURIComponent(url.split('/').pop());
    const ok = url === `${repo}/releases/latest/download/${PATCH_MANIFEST}` || url.startsWith(`${repo}/releases/download/`);
    const file = path.join(outDir, name);
    if (!ok || !fs.existsSync(file)) return new Response('Not Found', { status: 404 });
    return new Response(fs.readFileSync(file), { status: 200 });
  };
}
const BASE = { 'server/index.js': 'server-v1', 'scripts/ai-worker.mjs': 'worker-v1', 'web/app.js': 'web-v1', 'scripts/old.mjs': 'old' };

test('경로 검사와 판 계획', () => {
  for (const bad of ['', '/abs', '../x', 'a/../b', 'a\\b', 'C:/x', 'a//b', '.hwpx-patch/applied.json']) assert.equal(safePatchPath(bad), false, bad);
  assert.equal(safePatchPath('scripts/ai-worker.mjs'), true);
  assert.equal(planPatch({ version: '0.7.2', base: '0.7.1' }, { appVersion: '0.7.1' }), 'patch');
  assert.equal(planPatch({ version: '0.7.2', base: '0.7.1' }, { appVersion: '0.7.1', current: '0.7.2' }), 'none');
  assert.equal(planPatch({ version: '0.7.10', base: '0.7.1' }, { appVersion: '0.7.1', current: '0.7.9' }), 'patch');
  assert.equal(planPatch({ version: '0.7.3', base: '0.7.2' }, { appVersion: '0.7.1' }), 'full');
  assert.equal(planPatch({ version: '0.7.2', base: '0.7.1', full: true }, { appVersion: '0.7.1' }), 'full');
  assert.match(PATCH_PUBLIC_KEY, /BEGIN PUBLIC KEY/);
});

test('서명: 고친 목록·다른 열쇠는 거절', () => {
  const { priv, pub } = keys();
  const m = signManifest({ app: 'hwpx-cowork-windows', version: '0.7.2' }, priv);
  assert.equal(verifyManifest(m, pub).version, '0.7.2');
  assert.throws(() => verifyManifest({ ...m, body: m.body.replace('0.7.2', '0.7.9') }, pub), /서명/);
  assert.throws(() => verifyManifest(m, keys().pub), /서명/);
  assert.throws(() => verifyManifest(m), /서명/, '앱에 든 공개 열쇠로는 시험 열쇠 서명이 풀리지 않는다');
});

test('만들기 → 받기 → 적용 → 다음 패치(누적) → 바뀐 것만, 지운 파일 없음', async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-patch-'));
  try {
    const { priv, pub } = keys();
    const repo = 'https://github.com/example/repo';
    const base = build(path.join(work, 'b071'), '0.7.1', BASE);
    const t072 = build(path.join(work, 'b072'), '0.7.2', { ...BASE, 'scripts/ai-worker.mjs': 'worker-v2', 'scripts/new.mjs': 'new', 'scripts/old.mjs': undefined }
      && Object.fromEntries(Object.entries({ ...BASE, 'scripts/ai-worker.mjs': 'worker-v2', 'scripts/new.mjs': 'new' }).filter(([k]) => k !== 'scripts/old.mjs')));
    const r = buildPatch({ base, target: t072, tag: 'windows-app-0.7.2', keyPem: priv, publicKey: pub, out: path.join(work, 'out072'), notes: '실행기 고침' });
    assert.equal(r.full, false); assert.equal(r.files, 2); assert.equal(r.removed, 1);
    const asset = fs.readFileSync(path.join(work, 'out072', r.asset));
    assert.deepEqual(unpackPatch(asset).map(f => f.path), ['scripts/ai-worker.mjs', 'scripts/new.mjs']);

    // 설치된 앱(= 기준 빌드 payload 사본)과 프로필
    const payload = path.join(work, 'installed', 'payload', 'app');
    fs.cpSync(path.join(base, APP, 'payload', 'app'), payload, { recursive: true });
    const profile = path.join(work, 'profile'); fs.mkdirSync(profile);
    const before = tree(payload);

    const d1 = await downloadPatch({ repo, appVersion: '0.7.1', payload, profile, fetchImpl: fakeGithub(repo, path.join(work, 'out072')), publicKey: pub });
    assert.equal(d1.action, 'patch'); assert.equal(d1.version, '0.7.2'); assert.equal(d1.ready, true);
    assert.deepEqual(tree(payload), before, '받기만으로는 payload 를 바꾸지 않는다');
    const again = await downloadPatch({ repo, appVersion: '0.7.1', payload, profile, fetchImpl: async () => { throw new Error('asset 를 다시 받으면 안 됨'); }, publicKey: pub }).catch(e => e);
    assert.ok(again instanceof Error, '목록은 다시 읽는다(가짜 fetch 가 막음)');

    const a1 = applyPendingPatch({ profile, payload, appVersion: '0.7.1', now: new Date(2026, 11, 3, 9, 0, 0) });
    assert.equal(a1.ok, true, JSON.stringify(a1));
    assert.deepEqual(without(tree(payload), '.hwpx-patch'), tree(path.join(t072, APP, 'payload', 'app')));
    assert.equal(effectiveVersion('0.7.1', payload), '0.7.2');
    const kept = tree(path.join(a1.backup, 'base'));
    assert.deepEqual(kept, { 'scripts/ai-worker.mjs': 'worker-v1', 'scripts/old.mjs': 'old' }, '바뀐·지운 파일은 보관 폴더에');
    assert.equal(applyPendingPatch({ profile, payload, appVersion: '0.7.1' }), null, '받아 둔 패치가 없으면 아무것도 안 함');
    const none = await downloadPatch({ repo, appVersion: '0.7.1', payload, profile, fetchImpl: fakeGithub(repo, path.join(work, 'out072')), publicKey: pub });
    assert.equal(none.action, 'none');

    // 0.7.3: 같은 기준(0.7.1)에서 누적 — ai-worker 를 0.7.1 내용으로 되돌리고 web 을 바꿈. 0.7.2 위에 적용해도 0.7.3 과 같아야 한다
    const files073 = Object.fromEntries(Object.entries({ ...BASE, 'web/app.js': 'web-v3', 'scripts/new.mjs': 'new3' }).filter(([k]) => k !== 'scripts/old.mjs'));
    const t073 = build(path.join(work, 'b073'), '0.7.3', files073);
    buildPatch({ base, target: t073, tag: 'windows-app-0.7.3', keyPem: priv, publicKey: pub, out: path.join(work, 'out073') });
    const d2 = await downloadPatch({ repo, appVersion: '0.7.1', payload, profile, fetchImpl: fakeGithub(repo, path.join(work, 'out073')), publicKey: pub });
    assert.equal(d2.action, 'patch');
    const a2 = applyPendingPatch({ profile, payload, appVersion: '0.7.1', now: new Date(2026, 11, 4, 9, 0, 0) });
    assert.equal(a2.ok, true, JSON.stringify(a2));
    assert.deepEqual(without(tree(payload), '.hwpx-patch'), tree(path.join(t073, APP, 'payload', 'app')));
    assert.equal(effectiveVersion('0.7.1', payload), '0.7.3');
    assert.equal(tree(path.join(a2.backup, 'undo'))['scripts/ai-worker.mjs'], 'worker-v2', '앞 패치 파일도 지우지 않고 보관');
    // 전체 재설치(새 기준)면 적용 기록이 없어져 설치 판을 따른다
    assert.equal(effectiveVersion('0.7.4', payload), '0.7.4');
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
});

test('전체 설치 판 릴리스 목록: 같은 판은 최신, 패치 기능이 든 옛 판은 설치 파일 안내, 받을 파일 없음', async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-patch-'));
  try {
    const { priv, pub } = keys();
    const repo = 'https://github.com/example/repo';
    const t = build(path.join(work, 'b072'), '0.7.2', BASE);
    const r = buildInstallerManifest({ target: t, tag: 'windows-app-0.7.2', keyPem: priv, publicKey: pub, out: path.join(work, 'out') });
    assert.equal(r.installer, true);
    assert.deepEqual(fs.readdirSync(path.join(work, 'out')), [PATCH_MANIFEST], '목록만 — 패치 파일 없음');
    const body = verifyManifest(JSON.parse(fs.readFileSync(path.join(work, 'out', PATCH_MANIFEST), 'utf8')), pub);
    assert.equal(body.version, '0.7.2'); assert.equal(body.full, true); assert.deepEqual(body.files, []);
    const payload = path.join(t, APP, 'payload', 'app');
    const same = await downloadPatch({ repo, appVersion: '0.7.2', payload, profile: path.join(work, 'p1'), fetchImpl: fakeGithub(repo, path.join(work, 'out')), publicKey: pub });
    assert.equal(same.action, 'none');
    const older = await downloadPatch({ repo, appVersion: '0.7.1', payload, profile: path.join(work, 'p2'), fetchImpl: fakeGithub(repo, path.join(work, 'out')), publicKey: pub });
    assert.equal(older.action, 'full');
    assert.ok(!fs.existsSync(path.join(work, 'p2', 'updates', 'pending.json')), '설치 파일 안내는 아무것도 받아 두지 않는다');
    assert.throws(() => buildInstallerManifest({ target: t, tag: 'x', keyPem: priv, publicKey: pub, out: path.join(work, 'out') }), /이미 있는 폴더/);
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
});

test('앱 본체·Electron 이 바뀌면 설치 파일 필요(full)', () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-patch-full-'));
  try {
    const { priv, pub } = keys();
    const base = build(path.join(work, 'b1'), '0.7.1', BASE);
    const t1 = build(path.join(work, 'b2'), '0.7.2', BASE, { main: 'main-v2' });
    const r1 = buildPatch({ base, target: t1, tag: 't', keyPem: priv, publicKey: pub, out: path.join(work, 'o1') });
    assert.equal(r1.full, true); assert.match(r1.fullReasons.join(), /desktop-source/); assert.equal(r1.asset, null);
    const t2 = build(path.join(work, 'b3'), '0.7.2', { ...BASE, 'web/app.js': 'x' }, { electron: '44.0.0' });
    assert.equal(buildPatch({ base, target: t2, tag: 't', keyPem: priv, publicKey: pub, out: path.join(work, 'o2') }).full, true);
    // 판 번호만 다른 package.json 은 본체 변경으로 보지 않는다
    const t3 = build(path.join(work, 'b4'), '0.7.2', { ...BASE, 'web/app.js': 'x' });
    assert.equal(buildPatch({ base, target: t3, tag: 't', keyPem: priv, publicKey: pub, out: path.join(work, 'o3') }).full, false);
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
});

test('받은 파일이 목록과 다르면 받지 않고, 적용 중 실패하면 원래대로 되돌린다', async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-patch-fail-'));
  try {
    const { priv, pub } = keys();
    const repo = 'https://github.com/example/repo';
    const base = build(path.join(work, 'b1'), '0.7.1', BASE);
    const target = build(path.join(work, 'b2'), '0.7.2', { ...BASE, 'server/index.js': 'server-v2', 'scripts/ai-worker.mjs': 'worker-v2', 'web/app.js': 'web-v2' });
    const r = buildPatch({ base, target, tag: 'tag', keyPem: priv, publicKey: pub, out: path.join(work, 'out') });
    const payload = path.join(work, 'installed'); fs.cpSync(path.join(base, APP, 'payload', 'app'), payload, { recursive: true });
    const profile = path.join(work, 'profile'); fs.mkdirSync(profile);
    // 바뀐 첨부 파일
    const evil = path.join(work, 'evil'); fs.cpSync(path.join(work, 'out'), evil, { recursive: true });
    const buf = fs.readFileSync(path.join(evil, r.asset)); buf[buf.length - 5] ^= 0xff; fs.writeFileSync(path.join(evil, r.asset), buf);
    await assert.rejects(downloadPatch({ repo, appVersion: '0.7.1', payload, profile, fetchImpl: fakeGithub(repo, evil), publicKey: pub }), /목록과 다릅니다/);
    assert.equal(fs.existsSync(path.join(profile, 'updates', 'pending.json')), false);
    // 목록이 없으면 'unknown'
    assert.equal((await downloadPatch({ repo, appVersion: '0.7.1', payload, profile, fetchImpl: fakeGithub(repo, path.join(work, 'nothing')), publicKey: pub })).action, 'unknown');

    await downloadPatch({ repo, appVersion: '0.7.1', payload, profile, fetchImpl: fakeGithub(repo, path.join(work, 'out')), publicKey: pub });
    const before = tree(payload);
    let tries = 0;   // web/app.js 만 계속 잠김(다시 시도해도) — 앞의 두 파일은 이미 바꾼 뒤
    const copy = (from, to) => { if (to.endsWith(path.join('web', 'app.js'))) { tries++; throw Object.assign(new Error('locked'), { code: 'EPERM' }); } fs.copyFileSync(from, to); };
    const failed = applyPendingPatch({ profile, payload, appVersion: '0.7.1', copy, retries: 2, retryMs: 1 });
    assert.equal(tries, 3, '잠김은 다시 시도한다');
    assert.equal(failed.ok, false); assert.deepEqual(failed.notRestored, []);
    assert.deepEqual(tree(payload), before, '실패하면 payload 가 처음과 같다');
    assert.equal(effectiveVersion('0.7.1', payload), '0.7.1');
    assert.ok(fs.existsSync(path.join(failed.backup, 'pending-failed.json')), '실패한 패치는 다시 시도하지 않게 치워 둔다');
    // 설치 판이 패치 기준과 다르면(그새 전체 설치) 적용하지 않는다
    await downloadPatch({ repo, appVersion: '0.7.1', payload, profile, fetchImpl: fakeGithub(repo, path.join(work, 'out')), publicKey: pub });
    assert.equal(applyPendingPatch({ profile, payload, appVersion: '0.7.2' }).skipped, true);
    assert.deepEqual(tree(payload), before);
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
});
