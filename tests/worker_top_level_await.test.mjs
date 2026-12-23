// 답을 받자마자 terminate() 하는 보조 스레드에는 최상위 await 가 없어야 한다(2026-12-23 — Windows 앱 0.8.8~0.9.0 에서 그래프를 넣을 때 서버가 꺼지던 것)
//   V8 "Check failed: (location_) != nullptr": 모듈 평가가 끝나는 순간과 terminate 가 겹치면 Node 24 프로세스가 통째로 죽는다. 앱 묶음(다시 내보내는 한 줄 → bundle/)에서 거의 늘 재현된다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { parse } = createRequire(path.join(root, 'package.json'))('@babel/parser');
const FILES = ['server/figure-svg-worker.js', 'server/picture-slim-worker.js', 'server/mcp2/pictures.js', 'server/mcp2/preview.js'];
/** 함수 밖의 await 자리(줄 번호) */
function topLevelAwaits(code) {
  const out = []; const walk = (n) => {
    if (!n || typeof n !== 'object') return; if (Array.isArray(n)) { n.forEach(walk); return; }
    if (/^(Function|Arrow|ObjectMethod|ClassMethod|ClassPrivateMethod)/.test(n.type || '')) return;
    if (n.type === 'AwaitExpression' || (n.type === 'ForOfStatement' && n.await)) out.push(n.loc.start.line);
    for (const k of Object.keys(n)) if (!['loc', 'leadingComments', 'trailingComments', 'innerComments'].includes(k)) walk(n[k]);
  };
  walk(parse(code, { sourceType: 'module', plugins: ['topLevelAwait'] }).program.body); return out;
}
test('한 번 쓰고 끄는 스레드 넷에 최상위 await 가 없다', () => {
  assert.deepEqual(topLevelAwaits('const a = async () => { await 1; };\ntry {\n await a();\n} catch {}'), [3], '찾는 법 확인');
  for (const f of FILES) assert.deepEqual(topLevelAwaits(fs.readFileSync(path.join(root, f), 'utf8')), [], f);
});
