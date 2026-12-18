// [hwpx-cowork] 2026-12-12 변경 수락 묶음(engine/doc.js _acceptPairsBatch)·변경 목록 기억(engine/header.js changes) — 결과는 하나씩 길과 바이트까지 같다.
//  ① 시험 문서마다 모든 문단(본문·칸·글상자)의 글을 조금 바꾸고(mergeParagraphText — 지움·넣음·바꿈이 섞인 여러 변경) 수락: 묶음 길과 하나씩 길(HWPX_ACCEPT_BATCH=0)의
//     구역·머리 XML·번호 다시 매김 기록이 매 단계 같고 끝 저장 바이트가 같다. 묶음 길을 실제로 탄 단계가 있다
//  ② 변경 목록 기억이 머리 글을 새로 해석한 것과 같다(기억을 버리고 다시 부른 값과 견줌 — 매 단계)
//  ③ 줄바꿈 가르기와 같은 엔진 호출(insertParagraphAfter × N → 한꺼번에 수락)도 두 길이 같다
// 모델·서버 없이 엔진만.   node --test tests/accept_batch.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HwpxDoc } from '../engine/doc.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = path.join(root, 'tests', 'fixtures');
const BLANK = path.join(root, 'server', 'templates', 'blank.hwpx');

// 글을 조금 바꾸기(결정적)
function mutate(t, k) {
  const cp = [...t];
  if (!cp.length) return k % 2 ? '새 글' : '';
  const out = cp.slice();
  if (out.length > 3) out.splice(1, 1);
  const mid = Math.floor(out.length / 2); out.splice(mid, 0, '◆바꿈');
  if (out.length > 8) out.splice(out.length - 3, 2, 'ㅇ');
  return out.join('') + (k % 3 ? ' 덧' : '');
}

const offBatch = (fn) => { process.env.HWPX_ACCEPT_BATCH = '0'; try { return fn(); } finally { delete process.env.HWPX_ACCEPT_BATCH; } };
const renumbers = (d) => JSON.stringify(d.takeRenumberLog().map((x) => [x.removed, [...x.map]]));
const freshChanges = (d) => { const keep = d.header._changesMemo; d.header._changesMemo = null; try { return d.header.changes(); } finally { d.header._changesMemo = keep; } };

test('① 수락 묶음 = 하나씩 길(시험 문서 모든 문단) · ② 변경 목록 기억 = 새로 해석', async () => {
  const files = fs.readdirSync(FIXTURES).filter((f) => f.endsWith('.hwpx')).map((f) => path.join(FIXTURES, f));
  assert.ok(files.length >= 10);
  let steps = 0, batched = 0, memoChecks = 0;
  for (const f of files) {
    const a = await HwpxDoc.load(fs.readFileSync(f)); const b = await HwpxDoc.load(fs.readFileSync(f));
    const refs = []; for (const sec of a.sections) for (const p of sec.paras) refs.push(p.ref);
    let k = 0;
    for (const ref of refs) {
      let before; try { before = a.text(ref, 'final'); } catch { continue; }
      const next = mutate(before, k++);
      if (next === before) continue;
      let eb = null, ea = null, did = false;
      offBatch(() => { try { b.resolveChanges(b.mergeParagraphText(ref, next, { author: 'T', date: new Date(0) }), 'accept'); } catch (e) { eb = e.code || e.message; } });
      const orig = a._acceptPairsBatch.bind(a);
      a._acceptPairsBatch = (w) => { const r = orig(w); did ||= r; return r; };
      try { a.resolveChanges(a.mergeParagraphText(ref, next, { author: 'T', date: new Date(0) }), 'accept'); } catch (e) { ea = e.code || e.message; } finally { a._acceptPairsBatch = orig; }
      steps++; if (did) batched++;
      const where = `${path.basename(f)} ${ref}`;
      assert.equal(ea, eb, where);
      assert.equal(a.header.xml, b.header.xml, where);
      a.sections.forEach((s, i) => assert.equal(s.xml, b.sections[i].xml, `${where} 구역 ${i}`));
      assert.equal(renumbers(a), renumbers(b), where);
      assert.deepEqual(a.header.changes(), freshChanges(a), `${where} 변경 목록 기억`);
      memoChecks++;
    }
    assert.ok(Buffer.from(await a.save()).equals(Buffer.from(await b.save())), `${path.basename(f)} 저장 바이트`);
  }
  assert.ok(steps > 200, `단계 ${steps}`);
  assert.ok(batched > steps / 2, `묶음 ${batched}/${steps}`);
  assert.equal(memoChecks, steps);
});

test('③ 줄바꿈 가르기 꼴(문단 N개 넣기 → 한꺼번에 수락) = 하나씩 길, 변경 목록 기억 = 새로 해석', async () => {
  const run = async (batch) => {
    const d = await HwpxDoc.load(fs.readFileSync(BLANK));
    const before = new Set(d.changes().map((c) => c.id));
    let at = 0;
    for (let i = 2; i <= 120; i++) {
      const r = d.insertParagraphAfter(0, at, `${i}. 넣은 문단`, { author: 'T', date: new Date(0), skipSpacerModel: true });
      at = Number(r.match(/p(\d+)$/)[1]);
      if (i % 20 === 0) assert.deepEqual(d.header.changes(), freshChanges(d), `넣기 ${i} 변경 목록 기억`);
    }
    const ids = d.changes().filter((c) => !before.has(c.id)).map((c) => c.id);
    assert.equal(ids.length, 119);
    if (batch) d.resolveChanges(ids, 'accept'); else offBatch(() => d.resolveChanges(ids, 'accept'));
    assert.deepEqual(d.header.changes(), freshChanges(d));
    return { xml: d.sections.map((s) => s.xml).join('\n') + d.header.xml, paras: d.sections[0].bodyParas.length, log: renumbers(d), bytes: Buffer.from(await d.save()) };
  };
  const on = await run(true); const off = await run(false);
  assert.equal(on.paras, 120);
  assert.equal(on.xml, off.xml);
  assert.equal(on.log, off.log);
  assert.ok(on.bytes.equals(off.bytes));
});
