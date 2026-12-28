// PATH 에 없는 Codex(데스크톱 앱·단독 설치)를 찾는 차례. 실제 Codex·모델을 부르지 않는다.
// 목적: 데스크톱 앱만 설치한 PC 에서 실행기를 탐색기로 켜면 Codex 가 '설치되지 않음'이던 것(2026-12-28 다른 PC 에서 보고)을 막는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { codexFolders } from '../server/codex-locate.js';
import { resolveCodexCommand } from '../server/codex-ai.js';

function pc(t) {
  const local = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-codex-locate-')), bin = path.join(local, 'OpenAI', 'Codex', 'bin');
  t.after(() => fs.rmSync(local, { recursive: true, force: true }));
  const put = (folder, time, name = 'codex.exe') => { fs.mkdirSync(folder, { recursive: true }); const file = path.join(folder, name); fs.writeFileSync(file, ''); fs.utimesSync(file, time, time); return folder; };
  return { local, bin, put };
}

// 앱 폴더 이름은 판마다 다르고, codex.exe 없는 이웃 폴더(rg.exe)도 있다
test('데스크톱 앱의 codex.exe 를 폴더 이름과 상관없이 새것부터 찾는다', t => {
  const { local, bin, put } = pc(t);
  assert.deepEqual(codexFolders({ LOCALAPPDATA: local }, 'win32'), [], '앱이 없는 PC');
  const old = put(path.join(bin, 'ffff'), 1000), now = put(path.join(bin, 'aaaa'), 2000); put(path.join(bin, 'bbbb'), 3000, 'rg.exe');
  assert.deepEqual(codexFolders({ LocalAppData: local }, 'win32'), [now, old]);
  const alone = put(path.join(local, 'Programs', 'OpenAI', 'Codex', 'bin'), 500);
  assert.deepEqual(codexFolders({ LOCALAPPDATA: local }, 'win32'), [alone, now, old], '공식 단독 설치가 먼저');
  assert.deepEqual(codexFolders({ LOCALAPPDATA: local }, 'linux'), []); assert.deepEqual(codexFolders({}, 'win32'), []);
});

test('실행기는 PATH 의 Codex 를 먼저 쓰고, 없을 때만 앱의 것을 쓴다', { skip: process.platform !== 'win32' }, async t => {
  const { local, bin, put } = pc(t), app = put(path.join(bin, 'aaaa'), 2000), empty = path.join(local, 'empty');
  assert.deepEqual(await resolveCodexCommand('codex', { PATH: empty, LOCALAPPDATA: local }), { file: path.join(app, 'codex.exe'), args: [] });
  const own = put(path.join(local, 'own'), 1000);
  assert.equal((await resolveCodexCommand('codex', { PATH: own, LOCALAPPDATA: local })).file, path.join(own, 'codex.exe'));
  await assert.rejects(resolveCodexCommand('codex', { PATH: empty }), { code: 'CODEX_NOT_FOUND' });
  await assert.rejects(resolveCodexCommand(path.join(empty, 'codex.exe'), { PATH: empty, LOCALAPPDATA: local }), { code: 'CODEX_NOT_FOUND' }, '직접 지정한 경로는 다른 것으로 바꾸지 않는다');
});
