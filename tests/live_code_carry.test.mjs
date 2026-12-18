// node --test tests/live_code_carry.test.mjs — 숨은 설명(hp:hiddenComment)을 붙여 넣거나 지운 편집기 문서, 표지 옆 지우기로 필드를 푼 편집기 문서를 실시간 저장 길
// (편집기 exportHwpx → PUT /live)로 밀어 넣으면 서버 문서도 같은가(2026-12-15).
// 한/글 2022 실측(artifacts/caret-codes-20261215/save-cmp/out/h-fx.json, 시험지 tests/fixtures/codes_hangul_fx2.hwpx p5 '가나[숨은 설명]다라'):
//  - 보기 켬 [숨은 설명] 앞에서 Shift+→ → 복사 → End → 붙이기 = '가나[숨은 설명]다라[숨은 설명]'(p5 k2 paste)
//  - 보기 끔 '가|나' 에서 Shift+→(숨은 부호를 넘어 '나' 와 함께) → 복사 → End → 붙이기 = '가나[숨은 설명]다라나[숨은 설명]'(p5 k1 paste)
//  - 보기 켬 [숨은 설명] 앞 Delete = '가나다라'(p5 k2 del)
// 종전 서버는 숨은 설명을 글 비교로도 부호 덩어리로도 옮기지 않아 저장본이 그대로였다(편집기 쓸기 r13 '저장만 다름' 2건).
// 고침 = engine/doc.js paragraphCodes 가 숨은 설명을 부호(hc)로 싣고 copyObjectsFrom 이 넣고 뺀다.
// 필드: 한/글 2022 실측(save-cmp out/h-fields.json p25~p45, 시험지 tests/fixtures/codes_hangul_fields.hwpx '가나[시작]마바[끝]다라') — 표지 옆 Backspace·Delete =
// 필드만 풀고 글은 남김('가나마바다라'). 종전 서버는 책갈피 영역(BOOKMARK)·개인 정보(PRIVATE_INFO) 필드를 부호로 옮기지 않아 저장본에 필드가 남았다(r13 12건).
// 서버는 시험 받침(빈 포트·임시 data·임시 config·AI 끔)으로 띄운다. 진짜 data/·config.json 은 쓰지 않는다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { HwpxDoc } from '../engine/doc.js';

const pkgDir = path.resolve(root, process.env.RHWP_PKG || 'vendor/rhwp/pkg');
globalThis.measureTextWidth ??= (font, text) => text.length * 10;
const mod = await import(pathToFileURL(path.join(pkgDir, 'rhwp.js')).href);
if (!(globalThis.__rhwpEngineReady ??= new Set()).has(pkgDir)) { mod.initSync({ module: fs.readFileSync(path.join(pkgDir, 'rhwp_bg.wasm')) }); globalThis.__rhwpEngineReady.add(pkgDir); }
const HAS_GAP_COPY = typeof mod.HwpDocument.prototype.copyCodeGap === 'function' && typeof mod.HwpDocument.prototype.pasteInternalAtCodeGap === 'function';

let srv; let A; let seq = 2000;
before(async () => { srv = await startServer({ ai: 'off' }); A = srv.api('a'); });
after(async () => { await srv?.stop(); });

const FX2 = path.join(root, 'tests/fixtures/codes_hangul_fx2.hwpx');
const FIELDS = path.join(root, 'tests/fixtures/codes_hangul_fields.hwpx');
const working = async (id) => {
  const w = await A.res(`/api/docs/${id}/file?kind=working`);
  assert.equal(w.status, 200);
  return { v: Number(w.headers.get('x-doc-version')), bytes: Buffer.from(w.data) };
};
const push = async (id, d, loaded) => {
  const cur = await working(id);
  const r = await A.res(`/api/docs/${id}/live?base=${cur.v}&seq=${++seq}&loaded=${loaded}`, { method: 'PUT', body: Buffer.from(d.exportHwpx()) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
};
/** 본문 문단의 글과 숨은 설명 자리('§') — 숨은 설명 안 글은 '§(글)', 필드 시작 '⟦종류', 끝 '⟧' */
const seqOf = (doc, ref) => {
  const { sec, p } = doc.resolve(ref);
  return sec.xml.slice(p.start, p.end)
    .replace(/<hp:ctrl><hp:hiddenComment\b[\s\S]*?<\/hp:hiddenComment><\/hp:ctrl>/g, (m) => `§(${[...m.matchAll(/<hp:t\b[^>]*>([^<]*)<\/hp:t>/g)].map((x) => x[1]).join('')})`)
    .replace(/<hp:fieldBegin\b[^>]*\btype="([A-Z_]+)"[\s\S]*?<\/hp:fieldBegin>/g, '⟦$1').replace(/<hp:fieldEnd\b[^>]*\/>/g, '⟧')
    .replace(/<hp:t\b[^>]*>([^<]*)<\/hp:t>/g, '$1').replace(/<[^>]+>/g, '');
};

const run = async (name, edit, want, fixture = FX2, ref = 's0/p5') => {
  const { id } = await uploadDoc(srv.base, srv.tokens.a, fixture, `${name}.hwpx`);
  const loaded = (await working(id)).v;
  const d = new mod.HwpDocument(new Uint8Array((await working(id)).bytes));
  edit(d);
  await push(id, d, loaded);
  const server = await HwpxDoc.load((await working(id)).bytes);
  const editor = await HwpxDoc.load(Buffer.from(d.exportHwpx()));
  assert.equal(seqOf(editor, ref), want, '편집기 문서(한/글 2022 결과와 같아야 한다)');
  assert.equal(seqOf(server, ref), want, '서버 저장본 = 편집기 문서');
};

test('보기 켬 [숨은 설명] 만 복사해 문단 끝에 붙이기 — 서버에도 둘째 숨은 설명', { skip: !HAS_GAP_COPY && '엔진에 틈 복사가 없음' }, async () => {
  await run('hc-paste-gap', (d) => {
    d.copyCodeGap(0, 5, '[]', 2, 0, 1);
    d.pasteInternalAtCodeGap(0, 5, d.getLogicalLength(0, 5), -1);
  }, '가나§(숨은글)다라§(숨은글)');
});

test('보기 끔 \'나\'+[숨은 설명] 을 복사해 문단 끝에 붙이기 — 서버에도 둘째 숨은 설명', { skip: !HAS_GAP_COPY && '엔진에 틈 복사가 없음' }, async () => {
  await run('hc-paste-text', (d) => {
    d.copySelectionAtCodeGaps(0, 5, 1, -1, 5, 2, -1);
    d.pasteInternalAtCodeGap(0, 5, d.getLogicalLength(0, 5), -1);
  }, '가나§(숨은글)다라나§(숨은글)');
});

test('보기 켬 [숨은 설명] 앞 Delete(부호 지우기) — 서버에서도 숨은 설명이 빠진다', async (t) => {
  const target = JSON.stringify({ sec: 0, para: 5, codeIndex: 0 });
  const probe = new mod.HwpDocument(new Uint8Array(fs.readFileSync(FX2)));
  try { probe.deleteCodeControl(target); } catch { t.skip('이 엔진은 숨은 설명 부호 지우기를 모른다(c29 전)'); return; }
  await run('hc-delete', (d) => { d.deleteCodeControl(target); }, '가나다라');
});

// 필드 문단(시험지 codes_hangul_fields — 문단마다 '가나[시작]마바[끝]다라', 2026-12-03 tools/build_fields.py). 메모·누름틀은 따로 길이 있다(묻는 창·메모 지우기)
const UNWRAP = [[25, 'HYPERLINK'], [27, 'CROSSREF'], [29, 'FORMULA'], [31, 'BOOKMARK'], [33, 'DATE'], [35, 'DOC_DATE'], [37, 'PATH'], [39, 'USER_INFO'], [41, 'SUMMERY'], [43, 'MAILMERGE'], [45, 'PRIVATE_INFO']];
for (const [para, type] of UNWRAP) {
  // 한/글은 필드를 풀 때 필드 안 글을 그대로 남긴다 — 읽기 전용 필드(날짜·문서 날짜·파일 경로·문서 정보)는 그 필드의 글(날짜 코드는 한/글이 열 때 오늘로
  // 새로 쓴다 — 저장된 글 그대로 두는 편집기와의 차이는 이 시험 밖), 나머지는 '마바'. 끝 표지 뒤 = '가나' 2 + 안 글 길이.
  for (const [side, dir] of [['시작 표지 앞 Delete', 'forward'], ['끝 표지 뒤 Backspace', 'backward']]) {
    test(`${type} 필드 ${side} = 필드만 풀기 — 서버 저장본도 '가나(안 글)다라'(h-fields p${para})`, async (t) => {
      const probe = new mod.HwpDocument(new Uint8Array(fs.readFileSync(FIELDS)));
      probe.setShowControlCodes(true);
      const before = seqOf(await HwpxDoc.load(Buffer.from(probe.exportHwpx())), `s0/p${para}`);
      const m = before.match(new RegExp(`^가나⟦${type}([^⟧]*)⟧다라$`));
      assert.ok(m, `시험지 문단 ${para} = 가나 + ${type} 필드 + 다라: ${before}`);
      const inner = m[1];
      const q = dir === 'forward' ? { sec: 0, para, charOffset: 2, gap: 0, direction: dir } : { sec: 0, para, charOffset: 2 + [...inner].length, direction: dir };
      const hit = JSON.parse(probe.getCodeDeleteTarget(JSON.stringify(q)));
      if (!hit.found) { t.skip('이 엔진은 그 자리 필드 표지를 지우기 대상으로 주지 않는다'); return; }
      await run(`unwrap-${type}-${dir}`, (d) => {
        d.setShowControlCodes(true);
        d.deleteCodeControl(JSON.stringify({ sec: 0, para, codeIndex: hit.codeIndex }));
      }, `가나${inner}다라`, FIELDS, `s0/p${para}`);
    });
  }
}
