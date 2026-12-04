// 설치 마지막의 '미리 읽기'(deploy/installer/warm-files.mjs) — 설치 폴더 파일을 한 번씩 읽어 백신 검사를 설치 중에 끝낸다(2026-12-03).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(root, 'deploy/installer/warm-files.mjs');
const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });

test('미리 읽기: 설치 폴더 파일을 모두 읽고 기록을 남기며, 정션은 따라가지 않는다', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-warm-'));
  try {
    const install = path.join(tmp, 'Hwpx Cowork');
    const put = (rel, text) => { const f = path.join(install, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
    put('Hwpx Cowork.exe', 'x'.repeat(3 << 20));
    put('resources/app.asar', 'a');
    put('resources/runtime/node.exe', 'n');
    put('resources/payload/app/server/index.bundle.mjs', 's');
    put('resources/payload/app/web/app.js', 'w');
    const outside = path.join(tmp, 'outside');
    fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'big.bin'), 'o'.repeat(1 << 20));
    fs.symlinkSync(outside, path.join(install, 'resources/payload/app/link'), 'junction');
    const log = path.join(tmp, 'setup.log');
    const r = run(install, '--log', log);
    assert.equal(r.status, 0, r.stderr);
    const got = JSON.parse(r.stdout.trim().split(' warm-files ')[1]);
    assert.equal(got.files, 5, '정션 너머 파일은 세지 않음');
    assert.equal(got.read, 5); assert.equal(got.failed, 0); assert.equal(got.stopped, false);
    assert.equal(got.mb, 3);
    assert.match(fs.readFileSync(log, 'utf8'), /warm-files \{"files":5,"read":5/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('미리 읽기: 폴더가 없어도 설치를 막지 않는다(종료 코드 0)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-warm-'));
  try {
    const r = run(path.join(tmp, 'none'), '--log', path.join(tmp, 'setup.log'));
    assert.equal(r.status, 0);
    assert.match(r.stdout, /"error":/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('설치 프로그램이 설치를 마친 뒤 미리 읽기를 부른다', () => {
  const nsh = fs.readFileSync(path.join(root, 'deploy/installer/update.nsh'), 'utf8');
  const install = nsh.slice(nsh.indexOf('!macro customInstall'), nsh.indexOf('!macroend', nsh.indexOf('!macro customInstall')));
  assert.match(install, /File "\/oname=\$PLUGINSDIR\\warm-files\.mjs" "\$\{BUILD_RESOURCES_DIR\}\\warm-files\.mjs"/);
  assert.match(install, /nsExec::Exec '"\$INSTDIR\\resources\\runtime\\node\.exe" "\$PLUGINSDIR\\warm-files\.mjs" "\$INSTDIR"/);
  assert.ok(install.indexOf('warm-files') > install.indexOf('-Action Finish'), '이전 버전 정리 뒤에');
});
