// [hwpx-cowork] 2026-12-21 웹 단일 원본 + 판 폴더 배포 도구(scripts/web-release.mjs).
// ① 이 저장소의 web/ 이 어긋나지 않았는지 지킨다: 판 폴더에서만 고친 파일(원본 web/ 에 없는 고침)·끊긴 가져오기가 있으면 실패한다
//    — 고치는 법은 실패 글에 있다(같은 고침을 web/ 의 그 파일에 하거나 `node scripts/web-release.mjs adopt`).
// ② 꾸민 web 폴더로 도구의 규칙을 본다: 옛 판 폴더 들이기('../' → './') · 손 고침 가르기 · 내보내기(이름 바꾸기 한 번·읽기 전용·앞 판 남기기) · 되돌리기.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { state, adopt, plan, publish, rollback, problems, liveBundle, sourceFiles, brokenImports, MANIFEST } from '../scripts/web-release.mjs';

const root = path.resolve(import.meta.dirname, '..');

test('이 저장소의 web/: 판 폴더에서만 고친 파일·끊긴 가져오기가 없다', { skip: fs.existsSync(path.join(root, 'web', 'index.html')) ? false : 'web/ 이 없는 나무' }, () => {
  assert.deepEqual(problems(path.join(root, 'web')), []);
});

const OLD = 'cowork-0.0.1-aaaaaaaaaaaa';
const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); try { fs.chmodSync(file, 0o666); } catch { /* 새 파일 */ } fs.writeFileSync(file, text); };
const get = (file) => fs.readFileSync(file, 'utf8');
function makeWeb() {
  const web = fs.mkdtempSync(path.join(os.tmpdir(), 'web-release-'));
  put(path.join(web, 'index.html'), `<link rel="stylesheet" href="/style.css">\n<link rel="stylesheet" href="/${OLD}/tabs.css">\n<script type="module">import('/${OLD}/app.js');</script>\n`);
  // 루트: 낡은 사본(app.js·a.js) + 루트에만 있는 것(motion-themes·only-root.js·style.css)
  put(path.join(web, 'app.js'), "import './a.js';\nexport const v = 'stale';\n");
  put(path.join(web, 'a.js'), "export const a = 'stale';\n");
  put(path.join(web, 'only-root.js'), "export const r = 1;\n");
  put(path.join(web, 'style.css'), 'body{}\n');
  put(path.join(web, 'motion-themes', 'x.js'), "import { a } from '../a.js';\nexport const x = a;\n");
  put(path.join(web, 'tutorial-modules', 't.js'), "import { a } from '../a.js';\nexport const t = a;\n");
  put(path.join(web, 'help.html'), '<p>도움말</p>');
  // 옛 판 폴더: 진짜 — 맨 위 파일은 루트를 '../' 로 끌어 쓴다
  const b = path.join(web, OLD);
  put(path.join(b, 'app.js'), "import './a.js';\nimport { x } from '../motion-themes/x.js';\nimport { r } from '../only-root.js';\nconst lazy = () => import('./new.js');\nexport const v = 'live';\n");
  put(path.join(b, 'a.js'), "export const a = 'live';\n");
  put(path.join(b, 'new.js'), "export const n = 1;\n");
  put(path.join(b, 'tabs.css'), '.t{}\n');
  put(path.join(b, 'tutorial-modules', 't.js'), "import { a } from '../a.js';\nexport const t = a;\n");
  return web;
}
const clean = (dir) => { for (const e of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) if (e.isFile()) { try { fs.chmodSync(path.join(e.parentPath ?? e.path, e.name), 0o666); } catch { /* 넘어간다 */ } } fs.rmSync(dir, { recursive: true, force: true }); };

test('옛 판 폴더 들이기: 판 폴더가 진짜다 — 원본으로 옮기며 ../ 를 ./ 로 바꾼다', () => {
  const web = makeWeb();
  try {
    const s0 = state(web);
    assert.equal(s0.bundle, OLD); assert.equal(s0.legacy, true); assert.equal(s0.manifest, false);
    assert.deepEqual(s0.hand.bundleOnly.sort(), ['a.js', 'app.js', 'new.js', 'tabs.css']);
    assert.ok(problems(web).some((p) => p.includes('기록')), '기록 없는 판 폴더는 어긋남으로 알린다');
    const backup = path.join(web, '..', `${path.basename(web)}-bak`);
    const r = adopt(web, { backup });
    assert.deepEqual(r.adopted.sort(), ['a.js', 'app.js', 'new.js', 'tabs.css']);
    assert.equal(get(path.join(web, 'a.js')), "export const a = 'live';\n");
    assert.match(get(path.join(web, 'app.js')), /from '\.\/motion-themes\/x\.js';\nimport \{ r \} from '\.\/only-root\.js';/u);
    assert.match(get(path.join(web, 'app.js')), /import\('\.\/new\.js'\)/u);
    assert.equal(get(path.join(backup, 'a.js')), "export const a = 'stale';\n", '덮인 원본의 사본');
    assert.equal(get(path.join(web, OLD, 'app.js')).includes("'../motion-themes/x.js'"), true, '판 폴더 파일은 그대로 둔다');
    assert.deepEqual(problems(web), []);
    const s1 = state(web);
    assert.deepEqual(s1.hand, { dual: [], bundleOnly: [], conflict: [], removed: [] });
    assert.deepEqual(s1.pending.changed, []);
    assert.ok(s1.pending.added.includes('motion-themes/x.js') && s1.pending.added.includes('only-root.js') && s1.pending.added.includes('style.css'), '루트에만 있던 것은 다음 판 폴더에 새로 들어간다');
    clean(backup);
  } finally { clean(web); }
});

test('손 고침 가르기: 두 곳 같은 고침은 괜찮고, 판 폴더에서만·서로 다르게 고친 것은 어긋남이다', () => {
  const web = makeWeb();
  try {
    adopt(web);
    // 옛 습관 — 판 폴더와 원본을 함께 고침(가져오기 꼴은 서로 다르다)
    put(path.join(web, OLD, 'app.js'), get(path.join(web, OLD, 'app.js')).replace("'live'", "'live2'"));
    put(path.join(web, 'app.js'), get(path.join(web, 'app.js')).replace("'live'", "'live2'"));
    assert.deepEqual(state(web).hand.dual, ['app.js']);
    assert.deepEqual(problems(web), []);
    // 판 폴더에서만
    put(path.join(web, OLD, 'a.js'), "export const a = 'only-bundle';\n");
    assert.deepEqual(state(web).hand.bundleOnly, ['a.js']);
    assert.ok(problems(web).some((p) => p.includes('판 폴더에서만 고친 파일') && p.includes('a.js')));
    assert.ok(plan(web).problems.length > 0, '그대로는 내보내지 못한다');
    assert.deepEqual(adopt(web).adopted, ['a.js']);
    assert.equal(get(path.join(web, 'a.js')), "export const a = 'only-bundle';\n");
    assert.deepEqual(problems(web), []);
    // 서로 다르게
    put(path.join(web, OLD, 'new.js'), 'export const n = 2;\n');
    put(path.join(web, 'new.js'), 'export const n = 3;\n');
    assert.deepEqual(state(web).hand.conflict, ['new.js']);
    assert.throws(() => adopt(web), /서로 다르게 바뀐 파일/u);
    // 원본만 고친 것은 어긋남이 아니다(아직 내보내지 않은 변경)
    put(path.join(web, 'new.js'), 'export const n = 2;\n');
    put(path.join(web, 'style.css'), 'body{margin:0}\n');
    adopt(web);
    put(path.join(web, 'a.js'), "export const a = 'source-first';\n");
    assert.deepEqual(problems(web), []);
    assert.deepEqual(state(web).pending.changed, ['a.js']);
  } finally { clean(web); }
});

test('내보내기: 원본의 사본으로 새 판 폴더를 만들고 index.html 을 한 번에 바꾼다 · 되돌리기', () => {
  const web = makeWeb();
  const receipts = fs.mkdtempSync(path.join(os.tmpdir(), 'web-receipts-'));
  try {
    assert.throws(() => publish(web, { receipts, check: false }), /adopt/u, '기록 없는 옛 판 폴더에서는 먼저 들인다');
    adopt(web);
    const r1 = publish(web, { receipts, check: false });
    assert.match(r1.to, /^app-[0-9a-f]{12}$/u);
    assert.equal(liveBundle(web), r1.to);
    assert.ok(!get(path.join(web, 'index.html')).includes(OLD), 'index.html 의 판 폴더 이름이 모두 바뀐다');
    assert.ok(get(path.join(web, 'index.html')).includes('href="/style.css"'), '루트에서 직접 읽는 것은 그대로');
    const files = fs.readdirSync(path.join(web, r1.to), { recursive: true }).map((f) => String(f).replace(/\\/gu, '/')).filter((f) => f.includes('.')).sort();
    assert.deepEqual(files, [...sourceFiles(web), MANIFEST].sort(), '원본의 js·css 와 모듈 폴더가 통째로 들어간다(html 은 아님)');
    for (const rel of sourceFiles(web)) assert.equal(get(path.join(web, r1.to, rel)), get(path.join(web, rel)), `${rel} 은 원본 그대로`);
    assert.throws(() => fs.writeFileSync(path.join(web, r1.to, 'a.js'), 'x'), /EPERM|EACCES/u, '새 판 폴더는 읽기 전용');
    assert.throws(() => fs.writeFileSync(path.join(web, OLD, 'a.js'), 'x'), /EPERM|EACCES/u, '물러난 판 폴더도 읽기 전용(옛 경로에 쓰는 스크립트가 조용히 지나가지 않게)');
    assert.equal(fs.existsSync(path.join(receipts, fs.readdirSync(receipts)[0], 'index.before.html')), true);
    assert.equal(publish(web, { receipts, check: false }).nothing, true, '바뀐 것이 없으면 내보내지 않는다');
    assert.deepEqual(problems(web), []);
    // 원본을 고치고 다시 내보낸다 — 앞 판 폴더는 keep 개만
    put(path.join(web, 'a.js'), "export const a = 'v2';\n");
    const r2 = publish(web, { keep: 1, receipts, check: false });
    assert.deepEqual(r2.changed, ['a.js']);
    assert.deepEqual(r2.kept, [r1.to]); assert.deepEqual(r2.pruned, [OLD]);
    assert.equal(fs.existsSync(path.join(web, OLD)), false);
    // 되돌리기 = 이름 되돌리기
    assert.equal(rollback(web, { receipts }).to, r1.to);
    assert.equal(liveBundle(web), r1.to);
    assert.deepEqual(state(web).pending.changed, ['a.js'], '되돌린 뒤 원본의 변경은 아직 내보내지 않은 것으로 보인다');
    // 같은 원본을 다시 내보내면 남아 있는 판 폴더를 다시 쓴다
    assert.equal(publish(web, { receipts, check: false }).to, r2.to);
    // 생성물을 손으로 고치면 어긋남
    fs.chmodSync(path.join(web, r2.to, 'a.js'), 0o666);
    fs.writeFileSync(path.join(web, r2.to, 'a.js'), "export const a = 'hand';\n");
    assert.ok(problems(web).some((p) => p.includes('a.js')));
  } finally { clean(web); clean(receipts); }
});

test('내보내기 전에 끊긴 가져오기·문법 오류를 막는다', () => {
  const web = makeWeb();
  try {
    adopt(web);
    put(path.join(web, 'a.js'), "import './gone.js';\nexport const a = 1;\n");
    assert.deepEqual(brokenImports(web), ["a.js: './gone.js' → gone.js"]);
    assert.throws(() => publish(web, { check: false }), /끊긴 가져오기/u);
    put(path.join(web, 'a.js'), 'export const a = ;\n');
    assert.throws(() => publish(web), /문법 오류/u);
    assert.equal(liveBundle(web), OLD, '막히면 index.html 은 그대로');
    assert.equal(fs.readdirSync(web).some((n) => n.includes('.tmp-')), false, '짓다 만 폴더를 남기지 않는다');
  } finally { clean(web); }
});
