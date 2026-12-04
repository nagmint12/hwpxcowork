// 한/글 2022 재저장 타원의 TOTAL·REAL_PIC 기본값을 한/글 도형 표본의 사각형에 적용한다.
// 편집기와 서버의 같은 리소스 번호가 서로 다른 PNG를 가리키는 경우도 검사한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import JSZip from 'jszip';
import { HwpxDoc } from '../engine/doc.js';
import { liveFixture } from './helpers/live-batch.mjs';
import { fixture } from './helpers/server.mjs';

const shapes = fs.readFileSync(fixture('shapes_hangul.hwpx'));
const first = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAFElEQVR4nGMUMgljAAMmCMXAwAAACvAAoEP8vFMAAAAASUVORK5CYII=', 'base64');
const second = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAFElEQVR4nGNcdcaYAQyYIBQDAwMAHpUBrVlxgRsAAAAASUVORK5CYII=', 'base64');
const writer = {name:'시험 작성자', role:'editor'};
const reviewer = {name:'시험 검토자', role:'editor'};

async function edited(bytes) {
  const z = await JSZip.loadAsync(shapes);
  const part = 'Contents/section0.xml';
  const xml = await z.file(part).async('string');
  const brush = '<hc:fillBrush><hc:imgBrush mode="TOTAL"><hc:img binaryItemIDRef="image1" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/></hc:imgBrush></hc:fillBrush>';
  z.file(part, xml.replace(/<hp:rect\b[\s\S]*?<\/hp:rect>/, shape => shape.replace(/<hc:fillBrush>[\s\S]*?<\/hc:fillBrush>/, brush)));
  const manifest = 'Contents/content.hpf';
  z.file(manifest, (await z.file(manifest).async('string')).replace('</opf:manifest>',
    '<opf:item id="image1" href="BinData/image1.png" media-type="image/png" isEmbeded="1"/></opf:manifest>'));
  z.file('BinData/image1.png', bytes);
  return z.generateAsync({type:'nodebuffer'});
}

async function assertSaved(bytes, expected) {
  const doc = await HwpxDoc.load(bytes);
  const section = doc.sections[0];
  const rect = section.bodyParas[3].anchors.find(a => a.name === 'hp:rect');
  const shape = section.xml.slice(rect.start, rect.end);
  assert.match(shape, /<hc:imgBrush mode="TOTAL">/);
  assert.match(shape, /bright="0" contrast="0" effect="REAL_PIC" alpha="0"/);
  const id = /<hc:img\b[^>]*binaryItemIDRef="([^"]+)"/.exec(shape)[1];
  assert.deepEqual(Buffer.from(doc.binaryItem(id).bytes), expected, '매니페스트로 찾은 BinData 내용');
}

for (const mode of ['realtime', 'review']) {
  for (const replacement of [false, true]) {
    test(`${mode} 도형 그림 채우기 ${replacement ? '같은 ID의 파일 교체' : '첫 내장 그림 추가'}`, async t => {
      const base = replacement ? await edited(first) : shapes;
      const head = await edited(second);
      const f = await liveFixture(base, {track:'final'});
      t.after(f.close);
      const {live, service, id} = f;
      await service.patchSettings(id,{editMode:mode}, writer);
      const {version} = await service.workingSnapshot(id);
      if (mode === 'realtime') {
        const r = await live.push(id,head,{base:version,seq:1,user:writer});
        assert.equal(r.unsupported,0);
        assert.equal(r.clean,true);
        const retry = await live.push(id,head,{base:(await service.workingSnapshot(id)).version,seq:2,user:writer});
        assert.equal(retry.clean,true);
      } else {
        const {cr} = await service.crs.saveDraft(id,head,{base:version,user:writer});
        assert.ok(cr);
        await service.crs.submit(id,cr.cid,{},writer);
        await service.crs.review(id,cr.cid,{verdict:'approve'},reviewer);
        await service.crs.merge(id,cr.cid,writer);
      }
      await assertSaved((await service.workingSnapshot(id)).bytes, second);
    });
  }
}
