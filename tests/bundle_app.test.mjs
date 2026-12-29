// scripts/bundle-app.mjs(2026-12-18 — Windows 앱 설치 파일 수를 줄이려고 앱 묶음의 Node 코드를 묶고 원래 파일·꾸러미를 지운다) 시험:
// 묶은 앱의 시작 파일(서버·작업자·스크립트)이 묶기 전과 같은 값을 내는지(자기 자리 기준 경로·동적 import·꾸러미·한글 글),
// 지운 것·남긴 것·라이선스 글·미리 만든 실행기 ZIP, 그리고 지울 파일을 경로 글로 부르는 묶음·섞기 차례가 바뀐 묶음은 앱을 건드리지 않고 멈추는지.
// esbuild 가 없으면(GenOffice 를 준비하지 않은 나무) 건너뛴다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(root, 'scripts/bundle-app.mjs');
const hasEsbuild = ['node_modules/esbuild', 'vendor/genoffice/node_modules/esbuild'].some((d) => fs.existsSync(path.join(root, d, 'package.json')));
const skip = !hasEsbuild && 'esbuild 없음';

// 묶기가 부르는 두 모듈의 작은 대역 — 실행기 ZIP 을 미리 만들고, 진단 해시 목록을 읽는다
const BASE = {
  'package.json': '{"type":"module"}',
  'server/worker-package.js': [
    "export const WORKER_PACKAGE_PREBUILT = 'server/worker-package.zip';",
    "export const WORKER_PACKAGE_FILES = ['server/worker.js'];",
    "export async function createWorkerPackage() { return Buffer.from('zip-bytes'); }",
  ].join('\n'),
  'server/ai-debug.js': "export const AI_DEBUG_IMPLEMENTATION_FILES = ['server/worker.js'];",
};

function makeApp(files) {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-bundle-app-'));
  const app = path.join(top, 'app');
  const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(top, rel)), { recursive: true }); fs.writeFileSync(path.join(top, rel), text); };
  for (const [rel, text] of Object.entries({ ...BASE, ...files })) put('app/' + rel, text);
  put('NOTICES/node_modules.txt', '목록\n각 패키지 폴더에 원래 라이선스 파일이 들어 있습니다.\n');
  return { top, app };
}
const node = (file, args = []) => {
  const r = spawnSync(process.execPath, [file, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split('\n').pop());
};
const bundle = (app, extra = []) => spawnSync(process.execPath, [script, app, ...extra], { encoding: 'utf8' });
const tree = (dir) => {
  const out = {};
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else out[path.relative(dir, f).split(path.sep).join('/')] = fs.readFileSync(f, 'utf8'); } };
  walk(dir);
  return out;
};

const APP = {
  'server/index.js': [
    "import { readFileSync } from 'node:fs';",
    "import { Worker } from 'node:worker_threads';",
    "import { engineData, engineDir } from '../engine/a.js';",
    "import { hello } from 'fakepkg';",
    "const own = readFileSync(new URL('./own.txt', import.meta.url), 'utf8');",
    "const late = await import('../engine/d.js');",
    "const vue = readFileSync(new URL('../node_modules/vue/dist/vue.txt', import.meta.url), 'utf8');",
    "const fromWorker = await new Promise((ok, no) => { const w = new Worker(new URL('./calc-worker.js', import.meta.url)); w.once('message', ok); w.once('error', no); });",
    "console.log(JSON.stringify({ own, engineData: engineData(), engineDir, hello: hello(), late: late.value(), vue, fromWorker, korean: '한글 글' }));",
  ].join('\n'),
  'server/own.txt': 'server-own',
  'server/calc-worker.js': "import { parentPort } from 'node:worker_threads';\nimport { engineData } from '../engine/a.js';\nparentPort.postMessage('worker:' + engineData());",
  'engine/a.js': "import { readFileSync } from 'node:fs';\nexport const engineData = () => readFileSync(new URL('./a.txt', import.meta.url), 'utf8');\nexport const engineDir = import.meta.dirname.split(/[\\\\/]/).pop();",
  'engine/a.txt': 'engine-a',
  'engine/d.js': "import { readFileSync } from 'node:fs';\nexport const value = () => readFileSync(new URL('../server/own.txt', import.meta.url), 'utf8') + '+late';",
  'scripts/tool.mjs': "#!/usr/bin/env node\nimport { engineData } from '../engine/a.js';\nexport default 'tool-default';\nconsole.log(JSON.stringify({ tool: engineData(), file: import.meta.filename.split(/[\\\\/]/).slice(-2).join('/') }));",
  'node_modules/fakepkg/package.json': '{"name":"fakepkg","version":"1.2.3","license":"MIT","main":"index.js"}',
  'node_modules/fakepkg/index.js': "exports.hello = () => 'pkg-hello';",
  'node_modules/fakepkg/LICENSE': 'FAKE LICENSE TEXT',
  'node_modules/vue/package.json': '{"name":"vue","version":"3.0.0","license":"MIT"}',
  'node_modules/vue/dist/vue.txt': 'vue-file',
  'web/page.js': "export const page = 'web';",
};

test('묶은 앱의 서버·작업자·스크립트가 묶기 전과 같은 값을 내고, 원래 파일·꾸러미를 지운다', { skip }, () => {
  const { top, app } = makeApp(APP);
  try {
    const before = node(path.join(app, 'server/index.js'));
    assert.deepEqual(before, { own: 'server-own', engineData: 'engine-a', engineDir: 'engine', hello: 'pkg-hello', late: 'server-own+late', vue: 'vue-file', fromWorker: 'worker:engine-a', korean: '한글 글' });
    const toolBefore = node(path.join(app, 'scripts/tool.mjs'));
    const r = bundle(app);
    assert.equal(r.status, 0, r.stderr);
    const info = JSON.parse(r.stdout.trim().split('\n').pop());
    assert.deepEqual(node(path.join(app, 'server/index.js')), before);
    assert.deepEqual(node(path.join(app, 'scripts/tool.mjs')), toolBefore);

    // 시작 파일은 제자리의 몇 줄(셰뱅·기본 내보내기 포함), 묶인 원래 파일·꾸러미는 지움, 경로로 읽는 꾸러미(vue)·web/ 은 그대로
    const stub = fs.readFileSync(path.join(app, 'scripts/tool.mjs'), 'utf8');
    assert.match(stub, /^#!\/usr\/bin\/env node\n/);
    assert.match(stub, /export \* from '\.\.\/bundle\/scripts__tool\.mjs';/);
    assert.match(stub, /export \{ default \} from '\.\.\/bundle\/scripts__tool\.mjs';/);
    assert.match(fs.readFileSync(path.join(app, 'server/calc-worker.js'), 'utf8'), /export \* from '\.\.\/bundle\/server__calc-worker\.mjs';/);
    for (const gone of ['engine/a.js', 'engine/d.js', 'node_modules/fakepkg']) assert.ok(!fs.existsSync(path.join(app, gone)), gone);
    for (const kept of ['engine/a.txt', 'node_modules/vue/dist/vue.txt', 'web/page.js', 'server/own.txt']) assert.ok(fs.existsSync(path.join(app, kept)), kept);
    assert.equal(info.deleted.packages, 1);
    // 한글 글은 \uXXXX 로 바뀌지 않는다, 빌드 PC 경로는 들어가지 않는다
    const outs = info.outputs.map((f) => fs.readFileSync(path.join(app, 'bundle', f), 'utf8')).join('\n');
    assert.ok(outs.includes('한글 글'));
    assert.ok(!outs.includes(app.replaceAll('\\', '/')) && !outs.includes(app));
    // 지운 꾸러미의 라이선스 글을 모으고 목록 글을 고친다, 실행기 ZIP 은 미리 만들어 둔다
    const lic = fs.readFileSync(path.join(top, 'NOTICES/node_modules-licenses.txt'), 'utf8');
    assert.match(lic, /==== fakepkg@1\.2\.3 \(MIT\)/);
    assert.match(lic, /FAKE LICENSE TEXT/);
    assert.ok(!lic.includes('vue@'), '남긴 꾸러미는 제 폴더에 라이선스가 있다');
    assert.match(fs.readFileSync(path.join(top, 'NOTICES/node_modules.txt'), 'utf8'), /node_modules-licenses\.txt/);
    assert.equal(fs.readFileSync(path.join(app, 'server/worker-package.zip'), 'utf8'), 'zip-bytes');
    // 두 번 묶지 않는다
    const again = bundle(app);
    assert.notEqual(again.status, 0);
    assert.match(again.stderr, /이미 묶은 폴더/);
  } finally { fs.rmSync(top, { recursive: true, force: true }); }
});

test('묶여 지워질 파일을 경로 글로 부르면 멈추고 앱을 그대로 둔다', { skip }, () => {
  const { top, app } = makeApp({
    'server/index.js': "import { existsSync } from 'node:fs';\nimport { helper } from '../engine/helper.js';\nconsole.log(JSON.stringify({ helper: helper(), has: existsSync(new URL('../engine/helper.js', import.meta.url)) }));",
    'engine/helper.js': "export const helper = () => 'h';",
    'node_modules/fakepkg/package.json': '{"name":"fakepkg","version":"1.0.0","license":"MIT"}',
  });
  try {
    const before = tree(top);
    const r = bundle(app);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /지울 파일을 경로 글로 부르는 곳/);
    assert.match(r.stderr, /engine\/helper\.js/);
    assert.deepEqual(tree(top), before);
    // 까닭을 적어 허용하면 묶는다
    const ok = bundle(app, ['--allow-refs', 'server__index.mjs: ../engine/helper.js']);
    assert.equal(ok.status, 0, ok.stderr);
  } finally { fs.rmSync(top, { recursive: true, force: true }); }
});

test('묶음 밖에 남은 앱 본체가 지울 파일을 부르면 멈춘다(--desktop-source)', { skip }, () => {
  const { top, app } = makeApp({
    'server/index.js': "import { helper } from '../engine/helper.js';\nconsole.log(JSON.stringify({ helper: helper() }));",
    'engine/helper.js': "export const helper = () => 'h';",
  });
  const desk = path.join(top, 'desktop-source');
  fs.mkdirSync(desk);
  fs.writeFileSync(path.join(desk, 'main.mjs'), "const p = path.join(payload, 'engine/helper.js');");
  try {
    const before = tree(app);
    const r = bundle(app, ['--desktop-source', desk]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /desktop-source\/main\.mjs: engine\/helper\.js/);
    assert.deepEqual(tree(app), before);
  } finally { fs.rmSync(top, { recursive: true, force: true }); }
});

test('묶음 밖에 남는 파일이 지울 꾸러미를 부르면 멈추고 앱을 그대로 둔다', { skip }, () => {
  const { top, app } = makeApp({
    'server/index.js': "console.log(JSON.stringify({ ok: 1 }));",
    'server/native-clipboard.js': "import { hello } from 'fakepkg';\nexport const h = hello;",   // 시작 파일이 부르지 않는 파일 — 묶이지 않고 남는다
    'node_modules/fakepkg/package.json': '{"name":"fakepkg","version":"1.0.0","license":"MIT","main":"index.js"}',
    'node_modules/fakepkg/index.js': "exports.hello = () => 'h';",
  });
  try {
    const before = tree(top);
    const r = bundle(app);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /묶음 밖에 남는 파일이 지울 파일·꾸러미를 부릅니다/);
    assert.match(r.stderr, /node_modules\/fakepkg\/index\.js/);
    assert.deepEqual(tree(top), before);
  } finally { fs.rmSync(top, { recursive: true, force: true }); }
});

// [hwpx-cowork] 0.8.2 후보의 '_sealBundles is not a function'(순환 고리 안 모듈을 동적 import 하면 코드 나누기가 섞기 차례를 바꾼다) — 앱 묶음에서도 멈춘다
test('섞기가 정의보다 앞서는 묶음은 멈춘다', { skip }, () => {
  const { top, app } = makeApp({
    'server/index.js': "import { S } from './service.js';\nconst p = await import('./preview.js');\nconsole.log(JSON.stringify({ seal: typeof S.prototype.seal, lim: await p.budget() }));",
    'server/service.js': "import { methods } from './fb.js';\nexport class S {}\nObject.assign(S.prototype, methods);",
    'server/fb.js': "import { S } from './service.js';\nimport { lim } from './pe.js';\nexport const methods = { seal() { return [S, lim]; } };",
    'server/pe.js': "import { methods } from './fb.js';\nexport const lim = 1;\nexport const peMethods = { more() { return methods; } };",
    'server/preview.js': "export async function budget() { const { lim } = await import('./pe.js'); return lim; }",
  });
  try {
    assert.deepEqual(node(path.join(app, 'server/index.js')), { seal: 'function', lim: 1 });
    const before = tree(top);
    const r = bundle(app);
    assert.notEqual(r.status, 0, '섞기 차례가 바뀐 묶음이 그대로 나왔다');
    assert.match(r.stderr, /메서드 섞기가 정의보다 앞/);
    assert.deepEqual(tree(top), before);
  } finally { fs.rmSync(top, { recursive: true, force: true }); }
});

test('서버·엔진이 node_modules 의 꾸러미가 있는지 보는 자리는 묶은 앱에도 남는 꾸러미만 본다', () => {
  // 2026-12-30: server/pdf-pptx.js 가 묶여서 지워지는 jszip 을 보고 있어, 묶은 Windows 앱에서만 PDF → PPTX 가 '준비되지 않음'이 됐다
  const kept = [...fs.readFileSync(script, 'utf8').match(/KEEP_PACKAGES = \[([^\]]+)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  const files = ['server', 'server/routes', 'server/mcp2', 'engine', 'engine/pdf2'].flatMap((d) => fs.readdirSync(path.join(root, d)).filter((f) => f.endsWith('.js')).map((f) => `${d}/${f}`));
  const seen = files.flatMap((f) => [...fs.readFileSync(path.join(root, f), 'utf8').matchAll(/(?:existsSync\(path\.join\([^()]*|\bhas\()'node_modules', '([^']+)'/g)].map((m) => [f, m[1]]));
  assert.ok(seen.some(([f]) => f === 'server/pdf-pptx.js') && seen.some(([f]) => f === 'server/pdf-convert.js'), '보는 자리를 찾지 못함 — 정규식을 고친다');
  assert.deepEqual(seen.filter(([, p]) => !kept.includes(p)), []);
});
