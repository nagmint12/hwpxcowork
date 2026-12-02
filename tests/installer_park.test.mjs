// Windows 설치 도우미(deploy/installer/stop-desktop.ps1)의 Park·Restore·Finish — 임시 폴더의 가짜 설치본으로만.
// 2026-12-02: 이전 판 제거 프로그램이 설치 폴더 안 316자 AI 로그 경로에서 실패해 업데이트가 'cannot be closed' 로 멈췄다.
// 새 설치 프로그램은 제거 프로그램 대신 폴더를 통째로 옮기고(Park), 실패하면 되돌리고(Restore), 끝나면 로그를 사용자 폴더로
// 옮긴 뒤 옛 폴더를 지운다(Finish). 실제 설치본·레지스트리는 건드리지 않는다(레지스트리 열쇠는 주지 않음).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../deploy/installer/stop-desktop.ps1', import.meta.url));
const windows = process.platform === 'win32';
const long = (p) => '\\\\?\\' + p;

function fakeInstall(dir) {
  fs.mkdirSync(path.join(dir, 'resources/payload/app/portable'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Hwpx Cowork.exe'), 'exe');
  fs.writeFileSync(path.join(dir, 'resources/payload/app/portable/personal.mjs'), '');
  // 0.6.x 처럼 설치 폴더 안 AI 로그: 부모 277자 안팎, 파일 300자 넘게
  let deep = path.join(dir, 'resources/payload/app/logs/ai-debug');
  while (deep.length < 270) deep = path.join(deep, '2026-12-01T10-00-00-000Z-1234-' + 'a'.repeat(12));
  fs.mkdirSync(long(deep), { recursive: true });
  const file = path.join(deep, 'b'.repeat(40) + '.json');
  fs.writeFileSync(long(file), '{"x":1}');
  fs.writeFileSync(path.join(dir, 'resources/payload/app/logs/short.log'), 'short');
  return file;
}
function run(action, { install, appdata, localappdata }) {
  const r = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script,
    '-Destination', install, '-Previous', install, '-Action', action], { env: { ...process.env, APPDATA: appdata, LOCALAPPDATA: localappdata }, encoding: 'utf8' });
  return { code: r.status, err: r.stderr };
}

test('설치 도우미: 긴 경로가 든 이전 설치를 옆으로 옮기고, 실패면 되돌리고, 성공이면 로그를 남긴 채 지운다', { skip: !windows }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-park-한글 경로-'));
  try {
    const programs = path.join(root, 'Programs'); const install = path.join(programs, 'Hwpx Cowork');
    const appdata = path.join(root, 'Roaming'); const localappdata = path.join(root, 'Local');
    fs.mkdirSync(appdata, { recursive: true }); fs.mkdirSync(localappdata, { recursive: true });
    const deepFile = fakeInstall(install);
    assert.ok(deepFile.length > 300);
    // 설치 폴더 밖을 가리키는 정션: 지울 때 따라가면 안 된다
    const outside = path.join(root, 'outside'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'keep.txt'), 'keep');
    fs.symlinkSync(outside, path.join(install, 'resources/payload/app/junction'), 'junction');
    const env = { install, appdata, localappdata };

    // 1) Park → 실패한 설치 흉내(새 폴더에 일부 파일) → Restore
    let r = run('Park', env); assert.equal(r.code, 0, r.err);
    assert.equal(fs.existsSync(install), false);
    const parked = fs.readdirSync(programs).find((n) => /^Hwpx Cowork\.old-\d{8}-\d{6}$/.test(n));
    assert.ok(parked, fs.readdirSync(programs).join(','));
    fs.mkdirSync(install); fs.writeFileSync(path.join(install, 'partial.bin'), 'x');
    r = run('Restore', env); assert.equal(r.code, 0, r.err);
    assert.ok(fs.existsSync(long(deepFile)), '긴 경로 파일이 원래 자리로');
    assert.equal(fs.existsSync(path.join(install, 'partial.bin')), false);
    assert.deepEqual(fs.readdirSync(programs), ['Hwpx Cowork']);
    assert.equal(fs.existsSync(path.join(localappdata, 'Hwpx Cowork Setup/parked.json')), false);

    // 2) Park → 새 설치 성공 흉내 → Finish
    r = run('Park', env); assert.equal(r.code, 0, r.err);
    fs.mkdirSync(install); fs.writeFileSync(path.join(install, 'new.bin'), 'new');
    r = run('Finish', env); assert.equal(r.code, 0, r.err);
    assert.deepEqual(fs.readdirSync(programs), ['Hwpx Cowork'], '옛 폴더 지움');
    assert.ok(fs.existsSync(path.join(install, 'new.bin')), '새 설치는 그대로');
    assert.equal(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8'), 'keep', '정션 너머는 지우지 않음');
    const kept = path.join(appdata, 'Hwpx Cowork/logs'); const [dir] = fs.readdirSync(kept);
    assert.match(dir, /^previous-install-\d{8}-\d{6}$/);
    assert.equal(fs.readFileSync(path.join(kept, dir, 'short.log'), 'utf8'), 'short');
    assert.equal(fs.readFileSync(long(path.join(kept, dir, deepFile.slice(path.join(install, 'resources/payload/app/logs').length))), 'utf8'), '{"x":1}', '긴 경로 로그도 내용 그대로');
    assert.equal(fs.existsSync(path.join(localappdata, 'Hwpx Cowork Setup/parked.json')), false);
    assert.match(fs.readFileSync(path.join(localappdata, 'Hwpx Cowork Setup/setup.log'), 'utf8'), /\[finish\] removed/);

    // 3) 설치본이 아닌 폴더·정션인 설치 폴더는 옮기지 않는다
    const other = path.join(root, 'NotOurs'); fs.mkdirSync(other); fs.writeFileSync(path.join(other, 'a.txt'), 'a');
    r = run('Park', { ...env, install: other }); assert.equal(r.code, 0, r.err); assert.ok(fs.existsSync(path.join(other, 'a.txt')));
    const real = path.join(root, 'Real'); fakeInstall(real);
    const linked = path.join(root, 'Linked'); fs.symlinkSync(real, linked, 'junction');
    r = run('Park', { ...env, install: linked }); assert.equal(r.code, 21, r.err); assert.ok(fs.existsSync(path.join(real, 'Hwpx Cowork.exe')));
    fs.rmdirSync(linked);
  } finally {
    spawnSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32\\cmd.exe'), ['/d', '/c', 'rd', '/s', '/q', long(root)]);
  }
});
