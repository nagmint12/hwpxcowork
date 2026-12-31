// Mac 판 앱 코드 고침(scripts/macos-desktop-patches.mjs) — 사본에만 넣고, macOS 12 의 AI 실행기 판정이 실행기마다 맞는지
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { applyMacDesktopPatches, DESKTOP_PATCHES, MAC12_AI_MESSAGE, MAC_DOCUMENT_INFO } from '../scripts/macos-desktop-patches.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const desktop = path.join(root, 'deploy/desktop');

function copies() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-patch-'));
  const src = path.join(dir, 'desktop-source'); const app = path.join(dir, 'app');
  fs.cpSync(desktop, src, { recursive: true });
  fs.mkdirSync(path.join(app, 'scripts'), { recursive: true });
  fs.copyFileSync(path.join(desktop, 'cli-versions.mjs'), path.join(app, 'scripts/cli-versions.mjs'));
  fs.writeFileSync(path.join(app, 'scripts/desktop-ai.mjs'), fs.readFileSync(path.join(desktop, 'desktop-ai.mjs'), 'utf8').replaceAll("'../../server/", "'../server/"));
  return { dir, src, app };
}

test('Mac 판 고침: 사본에만 들어가고 개발 deploy/desktop 은 그대로', async (t) => {
  const before = Object.fromEntries(DESKTOP_PATCHES.map(([rel]) => [rel, fs.readFileSync(path.join(desktop, rel), 'utf8')]));
  const { dir, src, app } = copies();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const done = applyMacDesktopPatches({ desktopSource: src, payloadApp: app });
  assert.equal(done.length, DESKTOP_PATCHES.length + 2);
  for (const [rel, text] of Object.entries(before)) assert.equal(fs.readFileSync(path.join(desktop, rel), 'utf8'), text, rel + ' 원본이 바뀌었다');
  assert.equal(JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8')).distribution, 'installed');
  assert.match(fs.readFileSync(path.join(src, 'main.mjs'), 'utf8'), /const patchesOn = process\.platform !== 'darwin' && app\.isPackaged/);
  assert.match(fs.readFileSync(path.join(src, 'runners.mjs'), 'utf8'), /this\.#support\(runner\.ai\)/);
  for (const f of [path.join(src, 'desktop-ai.mjs'), path.join(app, 'scripts/desktop-ai.mjs')]) assert.match(fs.readFileSync(f, 'utf8'), /desktopAiSupport\(process\.platform, os\.release\(\), provider\)/);
  // 앱이 띄우는 모든 프로그램이 같은 USER 를 받는다(2026-12-31) — 받은 값은 그대로, 비어 있으면 OS 계정 이름
  const { desktopEnvironment, runnerEnvironment } = await import(pathToFileURL(path.join(src, 'host.mjs')).href);
  const env = (over) => runnerEnvironment(desktopEnvironment({ PATH: '/usr/bin', ...over }, path.join(dir, 'u'), '/app/node'));
  assert.equal(env({ USER: 'kim' }).USER, 'kim'); assert.equal(env({}).USER, os.userInfo().username); assert.equal(env({ USER: '' }).USER, os.userInfo().username);
  // 두 번 넣으면 멈춘다(찾을 글이 없다)
  assert.throws(() => applyMacDesktopPatches({ desktopSource: src }), /정확히 한 번/);
});

test('Mac 판 AI 판정: macOS 12 는 Codex·Gemini CLI 만, 13 이상·Windows 는 모두', async (t) => {
  const { dir, src, app } = copies();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  applyMacDesktopPatches({ desktopSource: src, payloadApp: app });
  for (const file of [path.join(src, 'cli-versions.mjs'), path.join(app, 'scripts/cli-versions.mjs')]) {
    const { desktopAiSupport } = await import(pathToFileURL(file).href);
    // macOS 12 = darwin 21
    assert.equal(desktopAiSupport('darwin', '21.6.0').available, true, '앱 메뉴는 켠다');
    assert.equal(desktopAiSupport('darwin', '21.6.0', 'codex').available, true);
    assert.equal(desktopAiSupport('darwin', '21.6.0', 'gemini-cli').available, true);
    for (const p of ['claude-code', 'antigravity']) {
      const s = desktopAiSupport('darwin', '21.6.0', p);
      assert.equal(s.available, false, p); assert.equal(s.message, MAC12_AI_MESSAGE);
    }
    for (const p of ['', 'codex', 'claude-code', 'gemini-cli', 'antigravity']) {
      assert.equal(desktopAiSupport('darwin', '22.1.0', p).available, true, 'macOS 13 ' + p);
      assert.equal(desktopAiSupport('win32', '10.0.19045', p).available, true, 'Windows ' + p);
    }
    assert.equal(desktopAiSupport('darwin', '20.6.0', 'codex').available, false, 'macOS 11 은 앱이 돌지 않는다');
  }
});

test('Mac 판 실행기 창: 켤 때 그 AI 로 판정한다(host.support(ai) → RunnerManager)', async (t) => {
  const { dir, src, app } = copies();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  applyMacDesktopPatches({ desktopSource: src, payloadApp: app });
  const host = fs.readFileSync(path.join(src, 'host.mjs'), 'utf8');
  assert.match(host, /support: \(ai\) => \(ai \? desktopAiSupport\(process\.platform, os\.release\(\), ai\)/);
  // 고친 runners.mjs 를 실제로 불러 Claude Code 실행기를 켜면 판정 글로 멈추는지
  const { RunnerManager, LOCAL_SERVER } = await import(pathToFileURL(path.join(src, 'runners.mjs')).href);
  const { desktopAiSupport } = await import(pathToFileURL(path.join(src, 'cli-versions.mjs')).href);
  const asked = []; const prepared = [];
  const mgr = new RunnerManager({ dir: path.join(dir, 'u'), localSupported: true, migrate: false,
    support: (ai) => { asked.push(ai); return desktopAiSupport('darwin', '21.6.0', ai); },
    launch: () => { throw new Error('시험: 띄우지 않음'); },
    prepare: async (ai) => { prepared.push(ai); }, cancelPrepare: () => {},
    local: () => ({ mcpUrl: 'http://127.0.0.1:1/mcp', token: 't' }), env: () => ({}) });
  t.after(() => mgr.shutdown().catch(() => {}));
  const claude = mgr.addRunner({ ai: 'claude-code', server: LOCAL_SERVER, autoStart: false });
  const codex = mgr.addRunner({ ai: 'codex', server: LOCAL_SERVER, autoStart: false });
  await mgr.start(claude.id).catch(() => {});
  await mgr.start(codex.id).catch(() => {});
  assert.deepEqual(asked, ['claude-code', 'codex'], '켤 때마다 그 AI 를 넘긴다');
  assert.deepEqual(prepared, ['codex'], 'Claude Code 는 CLI 준비 전에 멈춘다');
  assert.match(JSON.stringify(mgr.lines(claude.id)), /Claude Code는 macOS 13 이상/);
});

test('Mac 판 Finder 열기·MCP 설정: open-file 을 준비되기 전에 받고, 임시 위치에서는 설정을 복사하지 않는다(2026-12-31)', (t) => {
  const { dir, src } = copies(); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); applyMacDesktopPatches({ desktopSource: src });
  const main = fs.readFileSync(path.join(src, 'main.mjs'), 'utf8'); assert.equal(spawnSync(process.execPath, ['--check', path.join(src, 'main.mjs')]).status, 0, '고친 글이 문법에 맞다');
  assert.ok(main.indexOf("app.on('open-file'") > 0 && main.indexOf("app.on('open-file'") < main.indexOf('app.whenReady()'));
  // 고친 줄을 그대로 돌려 본다
  const line = /^app\.on\('open-file'.*$/m.exec(main)[0]; const run = (editor) => { const got = []; let handler; let shown = 0; let prevented = 0;
    new Function('app', 'path', 'isOpenable', 'editor', 'showEditor', 'enqueueOfficeFiles', line)({ on: (name, fn) => { assert.equal(name, 'open-file'); handler = fn; } }, path.posix, (f) => /\.(hwpx|pptx)$/.test(f), editor, () => { shown++; }, (list) => got.push(...list));
    for (const f of ['/Users/a/보고서.hwpx', '상대.hwpx', '/Users/a/사진.png', null]) handler({ preventDefault: () => { prevented++; } }, f); return { got, shown, prevented }; };
  assert.deepEqual(run(null), { got: ['/Users/a/보고서.hwpx'], shown: 0, prevented: 4 }, '창이 뜨기 전'); assert.equal(run({ isDestroyed: () => false }).shown, 1);
  const copy = main.slice(main.indexOf('async function copyMcpConfig()')); assert.ok(copy.indexOf('/AppTranslocation/') < copy.indexOf('clipboard.writeText'));
  // Info.plist: 기본 앱을 빼앗지 않는다. 한글 문서는 종류 이름과 확장자로 두 번 적는다(LSItemContentTypes 가 있는 칸의 확장자는 무시된다)
  const kinds = MAC_DOCUMENT_INFO.CFBundleDocumentTypes; assert.ok(kinds.every((k) => k.LSHandlerRank === 'Alternate' && !(k.LSItemContentTypes && k.CFBundleTypeExtensions)));
  assert.deepEqual(MAC_DOCUMENT_INFO.UTImportedTypeDeclarations.map((u) => u.UTTypeIdentifier), kinds[0].LSItemContentTypes); assert.deepEqual(kinds[1].CFBundleTypeExtensions, ['hwpx', 'hwp']);
});

test('Mac 판 PDF 텍스트 인식 도우미: osascript 로 도는 첫 줄, 문법, 줄 끝(2026-12-31)', () => {
  const file = path.join(root, 'scripts/macos-vision-ocr.js'); const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /^#!\/usr\/bin\/osascript -l JavaScript\n/); assert.equal(spawnSync(process.execPath, ['--check', file]).status, 0);
  assert.match(fs.readFileSync(path.join(root, 'scripts/package-macos-personal.mjs'), 'utf8'), /resources\/ocr\/vision-ocr.*macos-vision-ocr\.js.*0o755/);
});
