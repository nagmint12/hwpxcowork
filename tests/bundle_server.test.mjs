// scripts/bundle-server.mjs(2026-12-03 — 앱 시작을 빠르게 하려고 서버를 파일 몇 개로 묶는다) 시험:
// 묶은 서버가 묶기 전과 같은 결과를 내는지(자기 자리 기준 경로·동적 import·하위 폴더 파일), 두 번 묶기·__dirname 은 막는지.
// esbuild 가 없으면(GenOffice 를 준비하지 않은 나무) 건너뛴다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(root, 'scripts/bundle-server.mjs');
const hasEsbuild = ['node_modules/esbuild', 'vendor/genoffice/node_modules/esbuild'].some((d) => fs.existsSync(path.join(root, d, 'package.json')));

function makeApp(files) {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-bundle-'));
  for (const [rel, text] of Object.entries({ 'package.json': '{"type":"module"}', ...files })) {
    fs.mkdirSync(path.dirname(path.join(app, rel)), { recursive: true });
    fs.writeFileSync(path.join(app, rel), text);
  }
  return app;
}
const runServer = (app) => {
  const r = spawnSync(process.execPath, [path.join(app, 'server/index.js')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};
const bundle = (app) => spawnSync(process.execPath, [script, app], { encoding: 'utf8' });

const APP = {
  'server/index.js': [
    "import { readFileSync } from 'node:fs';",
    "import { engineData, engineDir } from '../engine/a.js';",
    "import { webBase, webFile } from '../web/sub/b.js';",
    "import { helper } from './mcp2/c.js';",
    "const own = readFileSync(new URL('./own.txt', import.meta.url), 'utf8');",
    "const late = await import('../engine/d.js');",
    "console.log(JSON.stringify({ own, engineData: engineData(), engineDir, webBase, webFile, helper: helper(), late: late.value() }));",
  ].join('\n'),
  'server/own.txt': 'server-own',
  'server/mcp2/c.js': "import { readFileSync } from 'node:fs';\nexport const helper = () => readFileSync(new URL('./c.txt', import.meta.url), 'utf8');",
  'server/mcp2/c.txt': 'mcp2-c',
  'engine/a.js': "import { readFileSync } from 'node:fs';\nexport const engineData = () => readFileSync(new URL('./a.txt', import.meta.url), 'utf8');\nexport const engineDir = import.meta.dirname.split(/[\\\\/]/).pop();",
  'engine/a.txt': 'engine-a',
  'engine/d.js': "import { readFileSync } from 'node:fs';\nexport const value = () => readFileSync(new URL('../server/own.txt', import.meta.url), 'utf8') + '+late';",
  'web/sub/b.js': "export const webBase = new URL('./', import.meta.url).href.split('/').slice(-3).join('/');\nexport const webFile = import.meta.filename.split(/[\\\\/]/).slice(-2).join('/');",
};

test('묶은 서버가 묶기 전과 같은 값을 낸다(자기 자리 경로·하위 폴더·동적 import)', { skip: !hasEsbuild && 'esbuild 없음' }, () => {
  const app = makeApp(APP);
  try {
    const before = runServer(app);
    assert.deepEqual(before, { own: 'server-own', engineData: 'engine-a', engineDir: 'engine', webBase: 'web/sub/', webFile: 'sub/b.js', helper: 'mcp2-c', late: 'server-own+late' });
    const r = bundle(app);
    assert.equal(r.status, 0, r.stderr);
    const info = JSON.parse(r.stdout.trim().split('\n').pop());
    assert.ok(info.outputs.includes('index.bundle.mjs'));
    assert.ok(fs.existsSync(path.join(app, 'server/index.unbundled.js')));
    assert.match(fs.readFileSync(path.join(app, 'server/index.js'), 'utf8'), /import '\.\/index\.bundle\.mjs'/);
    // 묶음에 빌드 PC 경로가 들어가지 않는다
    for (const f of info.outputs) assert.ok(!fs.readFileSync(path.join(app, 'server', f), 'utf8').includes(app.replaceAll('\\', '/')), f);
    assert.deepEqual(runServer(app), before);
    // 두 번 묶지 않는다
    const again = bundle(app);
    assert.notEqual(again.status, 0);
    assert.match(again.stderr, /이미 묶은 폴더/);
  } finally { fs.rmSync(app, { recursive: true, force: true }); }
});

test('__dirname 을 쓰는 파일이 묶이면 멈추고 원래대로 둔다', { skip: !hasEsbuild && 'esbuild 없음' }, () => {
  const app = makeApp({
    'server/index.js': "import { where } from '../engine/old.cjs';\nconsole.log(JSON.stringify({ where: where() }));",
    'engine/old.cjs': 'exports.where = () => __dirname;',
  });
  try {
    const original = fs.readFileSync(path.join(app, 'server/index.js'), 'utf8');
    const r = bundle(app);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /__dirname/);
    assert.equal(fs.readFileSync(path.join(app, 'server/index.js'), 'utf8'), original);
    assert.ok(!fs.existsSync(path.join(app, 'server/index.unbundled.js')));
    assert.deepEqual(fs.readdirSync(path.join(app, 'server')), ['index.js']);
  } finally { fs.rmSync(app, { recursive: true, force: true }); }
});
