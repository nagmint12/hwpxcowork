// [hwpx-cowork] 2026-12-16 실행기 임시 폴더 정리(server/codex-ai.js removeRunDirectory) — 다른 프로세스가 쥔 파일이 남아도
// 정리가 시간 안에 끝나고(예전 fs.rm maxRetries 는 폴더 깊이만큼 시도가 곱해져 몇 시간 멈췄다) 나머지는 지우며, 링크를 따라가지 않는다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { removeRunDirectory } from '../server/codex-ai.js';

function tree(root) {
  const deep = path.join(root, 'work', 'tmp', 'Hnc', 'BinData');
  fs.mkdirSync(deep, { recursive: true });
  fs.mkdirSync(path.join(root, 'work', 'out'), { recursive: true });
  fs.writeFileSync(path.join(deep, 'held.png'), 'x');
  fs.writeFileSync(path.join(root, 'work', 'out', 'result.hwpx'), 'y');
  fs.writeFileSync(path.join(root, 'editor-instructions.txt'), 'z');
  return path.join(deep, 'held.png');
}

test('지우지 못하는 파일이 있어도 시간 안에 끝나고 나머지는 지운다', { skip: process.platform !== 'win32' && 'Windows 파일 잠금만' }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-codex-test-cleanup-'));
  const held = tree(root);
  // 다른 프로세스가 공유 없이 파일을 쥔다(한/글이 남아 임시 파일을 쥔 꼴)
  const script = `$f=[IO.File]::Open('${held.replace(/'/g, "''")}','Open','Read','None'); [Console]::Out.WriteLine('locked'); [Console]::Out.Flush(); Start-Sleep -Seconds 60; $f.Close()`;
  const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('잠금 프로세스가 준비되지 않았습니다')), 20000);
      holder.stdout.on('data', (d) => { if (String(d).includes('locked')) { clearTimeout(timer); resolve(); } });
      holder.on('exit', () => { clearTimeout(timer); reject(new Error('잠금 프로세스가 먼저 끝났습니다')); });
    });
    const t0 = Date.now();
    const result = await removeRunDirectory(root, { timeoutMs: 3000 });
    const took = Date.now() - t0;
    assert.ok(took < 6000, `정리가 ${took}ms 걸렸다`);
    assert.equal(result.removed, false);
    assert.ok(result.left.some(x => x.path === held), JSON.stringify(result.left));
    assert.ok(fs.existsSync(held), '쥔 파일은 그대로');
    assert.ok(!fs.existsSync(path.join(root, 'work', 'out')), '다른 폴더는 지웠다');
    assert.ok(!fs.existsSync(path.join(root, 'editor-instructions.txt')), '다른 파일은 지웠다');
  } finally {
    holder.kill();
    await new Promise(resolve => holder.exitCode !== null ? resolve() : holder.once('exit', resolve));
  }
  // 쥔 프로세스가 끝나면 남은 것도 지운다
  const again = await removeRunDirectory(root);
  assert.equal(again.removed, true, JSON.stringify(again.left));
  assert.ok(!fs.existsSync(root));
});

test('폴더 링크(접합)는 링크만 지우고 가리키는 곳은 그대로 둔다', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-codex-test-cleanup-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-cleanup-outside-'));
  fs.writeFileSync(path.join(outside, 'keep.txt'), 'keep');
  try {
    fs.mkdirSync(path.join(root, 'work'), { recursive: true });
    fs.symlinkSync(outside, path.join(root, 'work', 'link'), 'junction');
    const result = await removeRunDirectory(root);
    assert.equal(result.removed, true, JSON.stringify(result.left));
    assert.ok(!fs.existsSync(root));
    assert.equal(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8'), 'keep');
  } finally { fs.rmSync(outside, { recursive: true, force: true }); }
});

test('없는 폴더·빈 폴더는 조용히 끝난다', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-codex-test-cleanup-'));
  assert.deepEqual(await removeRunDirectory(root), { removed: true, left: [] });
  assert.deepEqual(await removeRunDirectory(root), { removed: true, left: [] });
});
