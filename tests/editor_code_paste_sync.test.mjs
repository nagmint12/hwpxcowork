// 조판 부호만 복사한 메뉴 내보내기에서 재현한 각주·수식. 실제 서버 저장·승인 경로를 호출한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import JSZip from 'jszip';
import { HwpxDoc, diffDocs } from '../engine/doc.js';
import { liveFixture, withoutParagraphs } from './helpers/live-batch.mjs';
import { fixture } from './helpers/server.mjs';

const editor = { name: '시험 작성자', role: 'editor' };
const reader = { name: '시험 검토자', role: 'editor' };
const base = fs.readFileSync(new URL('../server/templates/blank.hwpx', import.meta.url));
const originalBytes = fs.readFileSync(fixture('codes_hangul_codeonly.hwpx'));
const original = await HwpxDoc.load(originalBytes);
const samples = new Map();
for (const p of original.sections[0].bodyParas) {
  for (const a of p.anchors) {
    const name = a.inner || a.name;
    if (['hp:footNote', 'hp:endNote', 'hp:equation'].includes(name)) {
      samples.set(name, original.sections[0].xml.slice(a.start, a.end));
    }
  }
}

async function withControls(controls) {
  const z = await JSZip.loadAsync(base);
  const section = 'Contents/section0.xml';
  const xml = await z.file(section).async('string');
  // 목적 문서의 기본 서식으로 붙인 조각. 지문과 작업본에는 부호·안쪽 글이 모두 있어야 한다.
  const inserted = controls.join('').replace(/(paraPrIDRef|styleIDRef|charPrIDRef)="\d+"/g, '$1="0"');
  z.file(section, xml.replace('</hp:run>', () => inserted + '</hp:run>'));
  return z.generateAsync({ type:'nodebuffer' });
}

async function content(bytes, tag) {
  const doc = await HwpxDoc.load(bytes);
  const sec = doc.sections[0];
  return sec.bodyParas.flatMap(p => p.anchors.filter(a => (a.inner || a.name) === tag)
    .map(a => sec.xml.slice(a.start, a.end)));
}

for (const tag of ['hp:footNote', 'hp:endNote', 'hp:equation']) {
  for (const mode of ['realtime', 'review']) {
    test(`${mode} 조판 부호 붙여넣기, ${tag} 본문과 제자리 보존`, async t => {
      const sample = samples.get(tag);
      assert.ok(sample);
      const head = await withControls([sample]);
      const f = await liveFixture(base, {track:'final'});
      t.after(f.close);
      const {service, live, id} = f;
      await service.patchSettings(id, {editMode:mode}, editor);
      const {version} = await service.workingSnapshot(id);
      const expected = (await content(head,tag))[0];
      const payload = /<hp:script>([\s\S]*?)<\/hp:script>/.exec(expected)?.[1]
        || Array.from(expected.matchAll(/<hp:t>([^<]+)<\/hp:t>/g), m => m[1]).join('');
      assert.ok(payload.trim());
      if (mode==='review') {
        const {cr} = await service.crs.saveDraft(id, head, {base:version, user:editor});
        assert.ok(cr, '승인할 변경 덩어리가 있어야 한다');
        assert.equal((await content((await service.workingSnapshot(id)).bytes, tag)).length,0);
        await service.crs.submit(id, cr.cid, {}, editor);
        await service.crs.review(id, cr.cid, {verdict:'approve'}, reader);
        await service.crs.merge(id, cr.cid, editor);
      } else {
        const res = await live.push(id, head, {base:version, seq:1, user:editor});
        assert.equal(res.unsupported,0);
        assert.equal(res.clean,true);
      }
      const saved = await service.workingSnapshot(id);
      const actual = await content(saved.bytes,tag);
      assert.equal(actual.length,1);
      assert.ok(actual[0].includes(payload));
      if (mode==='realtime') {
        const retry = await live.push(id, head, {base:saved.version, seq:2, user:editor});
        assert.equal(retry.clean,true);
        assert.equal((await content((await service.workingSnapshot(id)).bytes,tag)).length,1);
        const removal = await live.push(id, base, {base:saved.version, seq:3, user:editor});
        assert.equal(removal.unsupported,0);
        assert.equal(removal.clean,true);
        assert.equal((await content((await service.workingSnapshot(id)).bytes,tag)).length,0);
      }
    });
  }
}

test('기존 각주의 글만 고치면 각주 안 문단에만 덩어리가 생긴다', async () => {
  const xml = samples.get('hp:footNote');
  const a = await HwpxDoc.load(await withControls([xml]));
  const b = await HwpxDoc.load(await withControls([xml.replace(/(<hp:t>)([^<]+)/, '$1고친 $2')]));
  const d = await diffDocs(a,b);
  assert.deepEqual(d.unsupported,[]);
  assert.deepEqual(d.hunks.map(h=>[h.type,h.ref]),[['replace','s0/p0/n0']]);
});

test('각주를 지우는 요청은 그 뒤 남이 고친 각주 글을 같은 기준판으로 보지 않는다', async () => {
  const original = samples.get('hp:footNote');
  const withNote = await HwpxDoc.load(await withControls([original]));
  const empty = await HwpxDoc.load(await withControls([]));
  const changed = await HwpxDoc.load(await withControls([original.replace(/(<hp:t>)([^<]+)/, '$1검토 중 수정 $2')]));
  const {hunks} = await diffDocs(withNote,empty);
  const deletion = hunks.find(h => h.type === 'object');
  assert.ok(deletion);
  assert.equal(withNote.matchesObjectPrint(deletion.ref, deletion.baseObjectPrint, deletion.objectPrintVersion), true);
  assert.equal(changed.matchesObjectPrint(deletion.ref, deletion.baseObjectPrint, deletion.objectPrintVersion), false);
});

test('같은 글자 자리에 붙인 미주와 수식은 기존 각주 앞뒤 순서를 보존한다', async t => {
  const foot = samples.get('hp:footNote');
  const end = samples.get('hp:endNote');
  const eq = samples.get('hp:equation');
  const f = await liveFixture(await withControls([foot]), {track:'final'});
  t.after(f.close);
  const head = await withControls([end, foot, eq]);
  const {version} = await f.service.workingSnapshot(f.id);
  const res = await f.live.push(f.id,head,{base:version,seq:1,user:editor});
  assert.equal(res.clean,true);
  const doc = await HwpxDoc.load((await f.service.workingSnapshot(f.id)).bytes);
  const tags = doc.sections[0].bodyParas[0].anchors.map(a => a.inner || a.name).filter(tag => samples.has(tag));
  assert.deepEqual(tags,['hp:endNote','hp:footNote','hp:equation']);
});

test('각주를 가진 문단 전체를 지우더라도 뒤에 들어온 각주 편집과 충돌한다', async t => {
  const para = original.sections[0].bodyParas.findIndex(p => p.anchors.some(a => a.inner === 'hp:footNote'));
  const deleted = await HwpxDoc.load(await withoutParagraphs(originalBytes,para,para));
  const diff = await diffDocs(original,deleted);
  const hunk = diff.hunks.find(h => h.type === 'delete' && h.ref === `s0/p${para}`);
  assert.ok(hunk?.objects);
  const z = await JSZip.loadAsync(originalBytes);
  const part = 'Contents/section0.xml';
  const section = original.sections[0];
  const note = section.bodyParas[para].anchors.find(a => a.inner === 'hp:footNote');
  const changedNote = section.xml.slice(note.start,note.end).replace(/(<hp:t>)([^<]+)/, '$1다른 작성자 $2');
  assert.ok(changedNote.includes('다른 작성자'));
  z.file(part, section.xml.slice(0,note.start) + changedNote + section.xml.slice(note.end));
  const current = await HwpxDoc.load(await z.generateAsync({type:'nodebuffer'}));
  const f = await liveFixture(originalBytes,{track:'final'});
  t.after(f.close);
  const samePosition = {ref: r => r};
  assert.equal(f.service.crs._place(hunk,samePosition,original).kind,'edit');
  assert.equal(f.service.crs._place(hunk,samePosition,current).reason,'OBJECT');
  await f.service.patchSettings(f.id,{editMode:'review'},editor);
  const snapshot = await f.service.workingSnapshot(f.id);
  const crs = f.service.crs;
  const {cr} = await crs.saveDraft(f.id,await deleted.save(),{base:snapshot.version,user:editor});
  await crs.submit(f.id,cr.cid,{},editor);
  await crs.review(f.id,cr.cid,{verdict:'approve'},reader);
  await crs.merge(f.id,cr.cid,editor);
  const working = await f.service.workingSnapshot(f.id);
  assert.equal((await content(working.bytes,'hp:footNote')).length,
    (await content(snapshot.bytes,'hp:footNote')).length - 1);
});
