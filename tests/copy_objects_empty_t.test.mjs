// node --test tests/copy_objects_empty_t.test.mjs — 보이는 글자 없는 문단에 개체 여럿을 옮겨 오면 모두 들어오는가(2026-12-09).
// 계기: 문서 mxfdv1lv38446c 에서 AI 작업의 [모두 반영] → [모두 되돌리기] 뒤 지웠던 글상자·사각형 416개 중 1개만 돌아왔다.
// 개체 지우기 되돌리기가 copyObjectsFrom 길로 갔는데, 대상 문단에 빈 <hp:t></hp:t>(넣었던 글을 되돌린 흔적)가 남아 있어
// emptyParagraphEdit 가 개체마다 같은 범위 바꾸기 편집을 냈고, pushAdd 는 자리 넣기({pos})만 합쳐 dedupe 가 첫 개체만 남겼다.
// 고침: ① pushAdd 가 같은 범위 편집도 합친다(빈 <hp:run/> 처럼 범위 바꾸기만 나오는 꼴에도) ② 빈 hp:t 바꾸기는 메모 시작에만(같은 날 —
// 그 밖의 개체는 빈 hp:t 뒤에 넣는다, 변경 추적 거절 = 원래를 지키려고 — tests/engine_track_objects.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { HwpxDoc } from '../engine/doc.js';
import { fixture } from './helpers/server.mjs';

const BOX = 's0/p7';   // shapes_hangul: 글 사이의 글상자 하나
const reload = async (d) => HwpxDoc.load(await d.save());

/** 글상자 문단(s0/p7)의 글상자를 n 개로 늘린 문서(사본마다 id·instid·글을 새로) */
async function manyBoxes(n) {
  const d = await HwpxDoc.load(fs.readFileSync(fixture('shapes_hangul.hwpx')));
  const sec = d.sections[0]; const a = d.resolve(BOX).p.anchors.find((x) => x.kind === 'ctrl' && x.name === 'hp:rect');
  const one = sec.xml.slice(a.start, a.end);
  let add = '';
  for (let i = 0; i < n - 1; i++) {
    add += one.replace(/^<hp:rect\b[^>]*>/, (o) => o.replace(/\sid="\d+"/, ` id="${1000 + i}"`).replace(/\sinstid="\d+"/, ` instid="${5000 + i}"`)).replace('글상자 안 글', `상자 ${i}`);
  }
  sec.load(sec.xml.slice(0, a.end) + add + sec.xml.slice(a.end));
  return reload(d);
}

/** 개체를 지우고 그 문단 run 안을 emptyT 하나만 남긴 문서(emptyT 가 null 이면 run 을 빈 <hp:run …/> 로) */
async function emptied(src, emptyT) {
  const d = await reload(src);
  d.removeOwnObjects(BOX);
  const { sec, p } = d.resolve(BOX);
  const xml = sec.xml.slice(p.start, p.end).replace(/(<hp:run\b[^>]*)>[\s\S]*?<\/hp:run>/, (m, open) => (emptyT == null ? `${open}/>` : `${open}>${emptyT}</hp:run>`));
  sec.load(sec.xml.slice(0, p.start) + xml + sec.xml.slice(p.end));
  return reload(d);
}

const paraXml = (d) => { const { sec, p } = d.resolve(BOX); return sec.xml.slice(p.start, p.end); };
const rects = (d) => [...paraXml(d).matchAll(/<hp:rect\b[^>]*\sid="(\d+)"/g)].map((m) => m[1]);

for (const emptyT of ['<hp:t></hp:t>', '<hp:t/>', null]) {
  test(`${emptyT ?? '빈 <hp:run/>'}만 남은 문단: copyObjectsFrom 이 글상자 여럿을 모두 차례대로 되살린다`, async () => {
    const src = await manyBoxes(5);
    const want = rects(src);
    assert.equal(want.length, 5);
    const d = await emptied(src, emptyT);
    assert.equal(rects(d).length, 0, '지운 뒤 개체 없음');
    if (emptyT == null) assert.match(paraXml(d), /<hp:run\b[^>]*\/>/, '시험 전제: 빈 run');
    assert.equal(d.copyObjectsFrom(src, BOX, BOX), true);
    assert.deepEqual(rects(d), want, '다섯 개 모두, 원래 차례');
    assert.equal(d.ownObjects(BOX).length, src.ownObjects(BOX).length);
    // 저장·다시 읽기도 같은 개체(깨진 XML 없이)
    const again = await reload(d);
    assert.deepEqual(rects(again), want);
    const px = paraXml(again);
    // 빈 hp:t 는 그대로 두고 그 뒤에 넣는다(빈 hp:t 를 바꾸는 것은 메모 시작뿐 — tests/hangul_open_hang.test.mjs)
    if (emptyT) assert.ok(px.includes(emptyT) && px.indexOf(emptyT) < px.indexOf('<hp:rect'), '빈 hp:t 가 남고 개체는 그 뒤');
  });
}
