// 시험 받침(2026-11-24): 저장 줄(linesegarray)이 없는 문단의 표 배치를 쪽마다 하나씩 늘어놓은 합성 문서.
// 빈 문서 본보기(tests/fixtures/layout/base/blank-20261124.hwpx — 측정 때의 server/templates/blank.hwpx 사본)에 문단을 넣는다 — 실제 사용자 문서를 쓰지 않는다.
//  - banner*: 글자처럼 취급 1×1 표(본문 폭보다 바깥 여백만큼 넓음, 칸 단위로 나눔, 좌우 안쪽 여백 같음) 뒤에 공백이 붙은 문단
//    (엔진이 '안쪽 여백 + 바깥 왼 여백'만큼 오른쪽에 그리던 규칙 — 한/글 2022 는 본문 왼쪽 + 바깥 왼 여백)
//  - ws*/empty*/text*: 문단 기준 자리차지(위아래) 표 1~3개를 품은 host 문단 — 공백뿐 / 빈 / 글 있는 host
// tests/layout_float_host.test.mjs 가 한/글 2022 실측(tests/fixtures/layout/float-host-20261124/hangul.json)과 견준다.
//   node tests/helpers/float-host-doc.mjs <out.hwpx>   → 문서와 사례 목록(JSON) 출력
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const BODY_W = 59527 - 8504 - 8504; // 본보기 문서의 본문 폭(HU)
let uid = 1950000000;
const id = () => String(uid++);

/** 1×1 표. tac=글자처럼 취급, vOff=문단 기준 세로 오프셋(자리차지 표) */
function table({ w, h, tac, vOff = 0, hOff = 0, inL = 510, om = 283, pageBreak = 'CELL', label }) {
  const pos = tac
    ? '<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>'
    : `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="${vOff >>> 0}" horzOffset="${hOff >>> 0}"/>`;
  return `<hp:tbl id="${id()}" zOrder="${uid % 90}" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="${pageBreak}" repeatHeader="1" rowCnt="1" colCnt="1" cellSpacing="0" borderFillIDRef="3" noAdjust="0">`
    + `<hp:sz width="${w}" widthRelTo="ABSOLUTE" height="${h}" heightRelTo="ABSOLUTE" protect="0"/>${pos}`
    + `<hp:outMargin left="${om}" right="${om}" top="${om}" bottom="${om}"/><hp:inMargin left="${inL}" right="${inL}" top="141" bottom="141"/>`
    + `<hp:tr><hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="3"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">`
    + `<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>${esc(label)}</hp:t></hp:run></hp:p></hp:subList>`
    + `<hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${w}" height="${h}"/><hp:cellMargin left="${inL}" right="${inL}" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>`;
}
const t = (s) => (s === null ? '<hp:t/>' : `<hp:t>${esc(s)}</hp:t>`);
const p = (runs, { pageBreak = false } = {}) => `<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="${pageBreak ? 1 : 0}" columnBreak="0" merged="0"><hp:run charPrIDRef="0">${runs}</hp:run></hp:p>`;
const text = (s, o) => p(t(s), o);

const BANNER_W = BODY_W - 293; // 표 + 바깥 여백(566)이 본문 폭을 273HU 넘는다(사용자 문서의 제목 띠와 같은 넘침)
const FLOAT = { w: 36000, h: 8000, tac: false, hOff: 1573 };

/** 사례 — 쪽마다 하나. host = 사례 문단의 쪽 안 차례(0부터, 쪽 첫 문단 기준) */
export const CASES = [
  { name: 'banner-space', desc: '글자처럼 표 + 뒤 공백 1칸(안쪽 여백 510)', paras: [p(table({ w: BANNER_W, h: 3000, tac: true, label: '제목 띠' }) + t(' ')), text('다음 문단')] },
  { name: 'banner-space-pad141', desc: '글자처럼 표 + 뒤 공백 1칸(안쪽 여백 141)', paras: [p(table({ w: BANNER_W, h: 3000, tac: true, inL: 141, label: '제목 띠' }) + t(' ')), text('다음 문단')] },
  { name: 'banner-nospace', desc: '글자처럼 표, 뒤 공백 없음(대조군)', paras: [p(table({ w: BANNER_W, h: 3000, tac: true, label: '제목 띠' }) + t(null)), text('다음 문단')] },
  { name: 'ws-3', desc: '공백뿐 host + 자리차지 표 3개(오프셋 524)', paras: [text('앞 문단'), p(t('    ') + table({ ...FLOAT, vOff: 524, label: '표 1' }) + table({ ...FLOAT, h: 9000, vOff: 524, label: '표 2' }) + t('      ') + table({ ...FLOAT, h: 6000, vOff: 524, label: '표 3' }) + t('   ')), text('뒤 문단 1'), text('뒤 문단 2')] },
  { name: 'ws-1', desc: '공백뿐 host + 자리차지 표 1개(오프셋 524)', paras: [text('앞 문단'), p(t('    ') + table({ ...FLOAT, vOff: 524, label: '표 1' }) + t('   ')), text('뒤 문단 1'), text('뒤 문단 2')] },
  { name: 'ws-1-off0', desc: '공백뿐 host + 자리차지 표 1개(오프셋 0)', paras: [text('앞 문단'), p(t('    ') + table({ ...FLOAT, vOff: 0, label: '표 1' }) + t('   ')), text('뒤 문단 1'), text('뒤 문단 2')] },
  { name: 'ws-1-off3000', desc: '공백뿐 host + 자리차지 표 1개(오프셋 3000 — 줄이 표 위에 들어감)', paras: [text('앞 문단'), p(t('    ') + table({ ...FLOAT, vOff: 3000, label: '표 1' }) + t('   ')), text('뒤 문단 1'), text('뒤 문단 2')] },
  { name: 'empty-2', desc: '빈 host + 자리차지 표 2개(오프셋 524)', paras: [text('앞 문단'), p(table({ ...FLOAT, vOff: 524, label: '표 1' }) + table({ ...FLOAT, h: 9000, vOff: 524, label: '표 2' }) + t(null)), text('뒤 문단 1'), text('뒤 문단 2')] },
  { name: 'empty-1', desc: '빈 host + 자리차지 표 1개(오프셋 524 — 대조군)', paras: [text('앞 문단'), p(table({ ...FLOAT, vOff: 524, label: '표 1' }) + t(null)), text('뒤 문단 1'), text('뒤 문단 2')] },
  { name: 'text-3', desc: '글 있는 host + 자리차지 표 3개(대조군)', paras: [text('앞 문단'), p(t('글 ') + table({ ...FLOAT, vOff: 524, label: '표 1' }) + table({ ...FLOAT, h: 9000, vOff: 524, label: '표 2' }) + table({ ...FLOAT, h: 6000, vOff: 524, label: '표 3' }) + t(null)), text('뒤 문단 1'), text('뒤 문단 2')] },
  { name: 'text-1-off3000', desc: '글 있는 host + 자리차지 표 1개(오프셋 3000 — 뒤 문단이 표 위 틈에 들어감)', paras: [text('앞 문단'), p(t('글 ') + table({ ...FLOAT, vOff: 3000, label: '표 1' }) + t(null)), text('뒤 문단 1'), text('뒤 문단 2')] },
  { name: 'empty-1-off3000', desc: '빈 host + 자리차지 표 1개(오프셋 3000)', paras: [text('앞 문단'), p(table({ ...FLOAT, vOff: 3000, label: '표 1' }) + t(null)), text('뒤 문단 1'), text('뒤 문단 2')] },
  // 공백이 표 **뒤**에만 있는 host(한/글 기준 회귀 묶음의 anchor=space 꼴)
  { name: 'wsafter-1', desc: '표 뒤에만 공백인 host + 자리차지 표 1개(오프셋 524)', paras: [text('앞 문단'), p(table({ ...FLOAT, vOff: 524, label: '표 1' }) + t('   ')), text('뒤 문단 1'), text('뒤 문단 2')] },
  { name: 'wsafter-1-off2000', desc: '표 뒤에만 공백인 host + 자리차지 표 1개(오프셋 2000 — 줄이 표 위에 들어감)', paras: [text('앞 문단'), p(table({ ...FLOAT, vOff: 2000, label: '표 1' }) + t('   ')), text('뒤 문단 1'), text('뒤 문단 2')] },
  { name: 'wsafter-3', desc: '표 뒤에만 공백인 host + 자리차지 표 3개(오프셋 524)', paras: [text('앞 문단'), p(table({ ...FLOAT, vOff: 524, label: '표 1' }) + table({ ...FLOAT, h: 9000, vOff: 524, label: '표 2' }) + table({ ...FLOAT, h: 6000, vOff: 524, label: '표 3' }) + t('   ')), text('뒤 문단 1'), text('뒤 문단 2')] },
  { name: 'wsbefore-1-off2000', desc: '표 앞에만 공백인 host + 자리차지 표 1개(오프셋 2000)', paras: [text('앞 문단'), p(t('   ') + table({ ...FLOAT, vOff: 2000, label: '표 1' }) + t(null)), text('뒤 문단 1'), text('뒤 문단 2')] },
  { name: 'textafter-1-off2000', desc: '표 뒤에 글이 있는 host + 자리차지 표 1개(오프셋 2000)', paras: [text('앞 문단'), p(table({ ...FLOAT, vOff: 2000, label: '표 1' }) + t('글')), text('뒤 문단 1'), text('뒤 문단 2')] },
];

/** 합성 문서 바이트와 사례별 시작 문단 번호(구역 0, 첫 문단 = 구역 정의 문단) */
export async function floatHostDoc() {
  // 2026-12-12: 측정한 시험 문서와 같은 바탕(server/templates/blank.hwpx 의 12-10 '&참고문헌' 앞 판 사본) — 지금 본보기는 그 뒤 바뀌었다.
  const zip = await JSZip.loadAsync(fs.readFileSync(path.join(root, 'tests', 'fixtures', 'layout', 'base', 'blank-20261124.hwpx')));
  let sec = await zip.file('Contents/section0.xml').async('string');
  const cases = [];
  let pi = 1; // 0 = 구역 정의 문단(빈 문단)
  const body = CASES.map((c, i) => {
    const paras = c.paras.map((x, j) => (j === 0 ? x.replace('pageBreak="0"', 'pageBreak="1"') : x));
    cases.push({ name: c.name, desc: c.desc, pageIndex: i + 1, startPara: pi, paraCount: paras.length }); // 쪽 0 = 구역 정의 문단만
    pi += paras.length;
    return paras.join('');
  }).join('');
  sec = sec.replace('</hs:sec>', body + '</hs:sec>');
  zip.file('Contents/section0.xml', sec);
  zip.file('mimetype', await zip.file('mimetype').async('uint8array'), { compression: 'STORE' });
  const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', mimeType: 'application/hwp+zip' });
  return { bytes, cases };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = process.argv[2];
  if (!out) throw new Error('사용: node tests/helpers/float-host-doc.mjs <out.hwpx>');
  const { bytes, cases } = await floatHostDoc();
  fs.writeFileSync(out, bytes);
  console.log(JSON.stringify(cases, null, 1));
}
