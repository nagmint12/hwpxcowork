// node --test tests/engine6.test.mjs — [2026-12-09 칸 문단 나눔·붙임은 접지 않고 표째 옮김(engine/doc.js cellParaSig) — 아래 "칸 문단 나눔" 시험. 옛 접기 설명은 그때 기록] 칸 문단 수가 달라진 표 칸(칸 안에서 Enter·Backspace)의 diffDocs 접기(V4 §2.2 · V3 §3.2·§4.1)와
// 줄바꿈('\n' ↔ <hp:lineBreak/>) 왕복.
//  - 실시간 문서에서 칸 안 Enter 로 칸 문단이 하나 늘면 그 본문 문단의 중첩 구조(sig 목록)가 달라진다 — 예전 diffDocs 는 그 표의 칸 글을 하나도
//    비교하지 않아(unsupported table-structure) 밀어 넣기가 아무것도 넣지 못했고, 편집기를 기준에 맞추면(다시 열기) 그 표에 친 글이 모두 사라졌다.
//  - 이제 표 수·칸 묶음(표 순번·행·열) 차례가 같으면 칸마다 비교하고, 칸 문단 수만 다른 글 칸은 칸 문단 수를 그대로 두고 글을 '\n'(엔진은
//    <hp:lineBreak/>)으로 접은 replace 를 낸다(engine/diff.js foldOwners — 그대로인 글 문단은 그대로, Enter 조각은 나뉜 문단에, Backspace 로
//    합친 글은 앞 문단에, 받은 것이 없는 기준 문단은 글 비움, 빈 줄은 닻이 아님). 진짜 격자·표 수 변경, 칸 안 표·개체가 바뀐 칸,
//    캡션 문단 수 변경은 예전처럼 반영하지 않는다(unsupported). planBody 의 grid(칸 문단 수를 보지 않는 구조)도 본다.
// 칸을 나눈 수정본은 구역 XML 을 직접 고쳐 만든다(엔진에는 칸 문단 나누기가 없다) — 편집기(rhwp)의 실제 내보내기 모양도 따로 본다(있을 때).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { HwpxDoc, diffDocs } from '../engine/doc.js';
import { planBody, foldOwners } from '../engine/diff.js';
import { escapeText } from '../engine/xmlscan.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fx = (n) => fs.readFileSync(path.join(here, 'fixtures', n));
const BIZ = path.join(here, 'samples', '경영대학_경영전문대학원_응답자수_기초통계_2021-2025.hwpx'); // 표 5개
const hasBiz = fs.existsSync(BIZ);
const RHWP = path.join(here, '..', 'vendor', 'rhwp', 'pkg');
const hasRhwp = fs.existsSync(path.join(RHWP, 'rhwp_bg.wasm'));
let rhwpMod = null;
const rhwp = () => (rhwpMod ??= (async () => {
  globalThis.measureTextWidth ??= (font, text) => text.length * 10; // 레이아웃용 폭 측정 스텁(engine4 시험과 같음)
  const mod = await import(pathToFileURL(path.join(RHWP, 'rhwp.js')).href);
  const wasm = fs.readFileSync(path.join(RHWP, 'rhwp_bg.wasm'));
  if (typeof mod.initSync === 'function') mod.initSync({ module: wasm }); else await mod.default({ module_or_path: wasm });
  return mod;
})());
const author = '홍길동';
const DATE = new Date(Date.UTC(2026, 9, 23, 1, 2, 3));
const reload = async (d) => HwpxDoc.load(await d.save());
const strip = ({ hid, headRef, baseFormatFingerprint, newFormatFingerprint, formatting, ...rest }) => rest;
const ws = (u) => u.map(({ ref, what }) => [ref, what]);
const CELL11 = { table: 's0/p2#t0', row: 1, col: 1 };

/** 시험 문서: [글(메모), 빈 줄, 2×2 표(구분·값 / 가·첫째 칸 글), 글, 글] — 표 칸 (1,1) = s0/p2/n3 */
async function tableDoc(cell11 = '첫째 칸 글입니다') {
  const d = await (await HwpxDoc.load(fx('tool_memo_tracked.hwpx'))).flattened();
  d.insertParagraphAfter(0, 0, '', { author, date: DATE });
  d.insertTableAfter(0, 1, { rows: [['구분', '값'], ['가', cell11]] }, { author, date: DATE });
  d.acceptAll();
  return reload(d);
}

/**
 * 잇닿은 칸 문단들(refs — 같은 칸의 차례대로 문단)을 글 목록 parts 의 문단들로 바꾼다(편집기에서 Enter 로 나누거나 Backspace 로 합친 모양 —
 * 첫 문단의 문단 모양·글자 모양을 빌림). 바꾼 뒤 다시 읽은 문서를 돌려준다
 */
async function setCellParas(d, refs, parts) {
  const first = d.resolve(refs[0]); const last = d.resolve(refs[refs.length - 1]);
  const { sec } = first; const xml = sec.xml.slice(first.p.start, first.p.end);
  const open = /^<hp:p\b[^>]*>/.exec(xml)[0];
  const charPr = /<hp:run\b[^>]*?charPrIDRef="([^"]*)"/.exec(xml)?.[1] ?? '0';
  const paras = parts.map((t) => `${open}<hp:run charPrIDRef="${charPr}">${t ? `<hp:t>${escapeText(t)}</hp:t>` : ''}</hp:run></hp:p>`).join('');
  sec.load(sec.xml.slice(0, first.p.start) + paras + sec.xml.slice(last.p.end));
  return reload(d);
}

/** 문단 첫 run 맨 앞에 개체 요소를 끼운다(engine4 와 같음 — 그림 자료는 없다) */
function injectObject(d, ref, tag = 'hp:pic') {
  const { sec, p } = d.resolve(ref); const run = p.runs[0];
  assert.ok(run && !run.selfclose, `${ref} 에 열린 run 이 있어야 한다`);
  const at = sec.tokens[run.openTok].end;
  sec.load(`${sec.xml.slice(0, at)}<${tag}/>${sec.xml.slice(at)}`);
}

/** 덩어리를 기준 문서 사본에 그대로 적용(replace 만 — 칸 접기 확인용)하고 수락한 문서 */
async function applied(base, hunks) {
  const a = await base.clone();
  for (const h of hunks) { assert.equal(h.type, 'replace'); a.mergeParagraphText(h.ref, h.newText, { author, date: DATE }); }
  a.acceptAll();
  return reload(a);
}
/** 칸 (table key 끝 '#t<k>', row, col) 문단 글 목록(문서 순서) */
const cellTexts = (d, body, row, col, ord = 0) => d.paragraphs().filter((p) => p.cell && p.ref.startsWith(`${body}/`) && p.cell.table === `${body}#t${ord}` && p.cell.row === row && p.cell.col === col).map((p) => p.text);

// ───────── 줄바꿈 '\n' ↔ <hp:lineBreak/> ─────────

test('줄바꿈: insertTracked·replaceTracked·mergeParagraphText 가 "\\n" 을 <hp:lineBreak/> 로 쓰고 "\\n" 으로 다시 읽는다(본문·칸, 수락·거절·지우기)', async () => {
  const base = await tableDoc('칸 글');
  const d = await base.clone();
  // 칸: 넣기(수락 전 표식 안에도 lineBreak) → 다시 읽어도 '\n'
  const id = d.insertTracked('s0/p2/n3', 1, '\n둘째', { author, date: DATE });
  assert.equal(d.text('s0/p2/n3'), '칸\n둘째 글');
  assert.match(d.sections[0].xml, /<hp:insertBegin Id="\d+" TcId="\d+"\/><hp:lineBreak\/>둘째<hp:insertEnd /);
  let r = await reload(d);
  assert.deepEqual([r.text('s0/p2/n3'), r.text('s0/p2/n3', 'original')], ['칸\n둘째 글', '칸 글']);
  // 거절하면 lineBreak 요소째 없어진다
  const rej = await r.clone(); rej.rejectChange(id);
  assert.equal(rej.text('s0/p2/n3'), '칸 글');
  assert.ok(!(await reload(rej)).sections[0].xml.includes('<hp:lineBreak/>'));
  // 수락하면 표식만 지워지고 lineBreak 는 hp:t 안에 남는다
  r.acceptAll(); r = await reload(r);
  assert.equal(r.text('s0/p2/n3'), '칸\n둘째 글');
  assert.match(r.sections[0].xml, /<hp:t>칸<hp:lineBreak\/>둘째 글<\/hp:t>/);
  // 바꾸기(지움 + 넣음)에 '\n' 두 개, 탭도 함께
  const rp = await r.clone();
  rp.replaceTracked('s0/p2/n3', 0, 1, '첫\n\n둘\t셋', { author, date: DATE });
  rp.acceptAll();
  const rr = await reload(rp);
  assert.equal(rr.text('s0/p2/n3'), '첫\n\n둘\t셋\n둘째 글');
  assert.match(rr.sections[0].xml, /첫<hp:lineBreak\/><hp:lineBreak\/>둘<hp:tab\/>셋<hp:lineBreak\/>둘째 글/);
  // mergeParagraphText: '\n' 을 지우기(합침)·넣기 — 본문 문단도 같다
  const m = await rr.clone();
  m.mergeParagraphText('s0/p2/n3', '첫둘\t셋\n둘째 글', { author, date: DATE });
  m.mergeParagraphText('s0/p3', `${base.text('s0/p3')}\n본문 둘째 줄`, { author, date: DATE });
  m.acceptAll();
  const mm = await reload(m);
  assert.deepEqual([mm.text('s0/p2/n3'), mm.text('s0/p3').endsWith('\n본문 둘째 줄')], ['첫둘\t셋\n둘째 글', true]);
  assert.equal((mm.sections[0].xml.match(/<hp:lineBreak\/>/g) || []).length, 2);
  // 줄바꿈은 같은 문단 안 — 문단 수는 그대로
  assert.equal(mm.paragraphs().length, base.paragraphs().length);
});

// ───────── diffDocs 칸 접기 ─────────

test('foldOwners: 칸 문단 주인 — 그대로인 문단은 그대로 · Enter 조각은 나뉜 문단으로 · Backspace 글은 앞 문단으로 · 빈 문단은 닻이 아님(서식의 빈 줄) · 거꾸로(플러그인 맞추기)도', () => {
  const X = 'ㅇ 납품자료 재검증 결과'; const Y = 'ㅇ 응답값 변경 없이 정리'; const H = '□ 안건 1.';
  // 가운데 Enter · 끝 Enter + 이어 침 · 맨 앞 Enter · Enter 두 번
  assert.deepEqual(foldOwners(['가나다라'], ['가나', '다라']), [0, 0]);
  assert.deepEqual(foldOwners([H, X, Y], [H, X, '새 줄', Y]), [0, 1, 1, 2]);
  assert.deepEqual(foldOwners([H, X, Y], [H, '', X, Y]), [0, 1, 1, 2]);
  assert.deepEqual(foldOwners([H, X, Y], [H, 'ㅇ 납품', '', '자료 재검증 결과', Y]), [0, 1, 1, 1, 2]);
  // Backspace(합침): 합친 글은 앞 문단 — 뒤 문단은 받은 것이 없다
  assert.deepEqual(foldOwners([H, 'ㅇ 납품', '자료 재검증 결과', Y], [H, X, Y]), [0, 1, 3]);
  assert.deepEqual(foldOwners(['첫째 ', '칸 글입니다'], ['첫째 칸 글입니다']), [0]);
  // 사용자 서식처럼 문단 사이에 빈 줄: X 맨 앞 Enter + 이어 침 — 빈 줄을 닻으로 삼으면 글이 다음 빈 문단으로 밀린다(예전 정렬)
  assert.deepEqual(foldOwners([H, X, '', Y], [H, '', `위 줄${X}`, '', Y]), [0, 1, 1, 2, 3]);
  assert.deepEqual(foldOwners([H, X, '', Y], [H, X, '새 줄', '', Y]), [0, 1, 1, 2, 3]);
  // 거꾸로(플러그인: 접힌 기준 ↔ 나뉜 편집기) — 같은 묶음
  assert.deepEqual(foldOwners([H, `\n위 줄${X}`, '', Y], [H, '', `위 줄${X}`, '', Y]), [0, 1, 1, 2, 3]);
  assert.deepEqual(foldOwners([H, `${X}\n새 줄`, '', Y], [H, X, '새 줄', '', Y]), [0, 1, 1, 2, 3]);
  assert.deepEqual(foldOwners([H, `${X}새`, '', Y], [H, X, '새', '', Y]), [0, 1, 1, 2, 3], '남의 고침이 섞여도(접힌 글과 다름) 같은 묶음');
  assert.deepEqual(foldOwners(['합친 글', ''], ['합친 글']), [0]);
  assert.deepEqual(foldOwners(['a'], []), []);
  // 어떤 경우에도 차례대로 늘기만 한다(무작위)
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 4294967296; };
  const words = ['', '', 'ㅇ 가', '나다', ' ', '□ 라'];
  for (let n = 0; n < 500; n++) {
    const b = Array.from({ length: 1 + Math.floor(rnd() * 5) }, () => words[Math.floor(rnd() * words.length)]);
    const h = Array.from({ length: Math.floor(rnd() * 6) }, () => words[Math.floor(rnd() * words.length)]);
    const o = foldOwners(b, h);
    assert.equal(o.length, h.length);
    assert.ok(o.every((x, k) => x >= 0 && x < b.length && (k === 0 || x >= o[k - 1])), JSON.stringify([b, h, o]));
  }
});

test('planBody grid: 칸 문단 수를 보지 않는 구조(grid)가 같으면 종류·sig 가 달라도 짝 — 양쪽에 있을 때만, 같은 문단 판정에는 안 씀', async () => {
  const tbl = { text: '', kind: 'table', sig: 'S1', grid: 'G' };
  const txt = { text: '(단위: 명)', kind: 'text', sig: 'S2', grid: 'G' };
  const pre = [{ text: '앞 글', kind: 'text' }, { text: '', kind: 'empty' }];
  assert.deepEqual(planBody([...pre, tbl], [...pre, txt]).pairs, [[0, 0], [1, 1], [2, 2]]);
  // grid 가 한쪽에만 있거나 다르면 예전처럼(짝 없음 — 지움 + 넣음)
  assert.deepEqual(planBody([...pre, tbl], [...pre, { ...txt, grid: null }]).pairs, [[0, 0], [1, 1]]);
  assert.deepEqual(planBody([...pre, tbl], [...pre, { ...txt, grid: 'H' }]).pairs, [[0, 0], [1, 1]]);
  // 엔진: 칸 문단 수만 다른 같은 표 문단은 grid 가 같고 sig 는 다르다
  const base = await tableDoc();
  const head = await setCellParas(await base.clone(), ['s0/p2/n3'], ['첫째', ' 칸 글입니다']);
  const [b, h] = [base, head].map((d) => d._bodyInfo(d.sections[0], d.sections[0].bodyParas[2]));
  assert.deepEqual([b.grid === h.grid, b.sig === h.sig, !!b.grid], [true, false, true]);
  assert.ok(!('grid' in base.bodyEntries()[0][2]), 'bodyEntries 모양은 그대로');
});

test('diffDocs 칸 접기: 진짜 격자 변경(행·열)·표 수 변경은 표째 object 덩어리(2026-10-28 — 칸 글은 접지 않고 표와 함께 옮김)', async () => {
  const base = await tableDoc();
  // 2×2 → 2×3(같은 자리에 표를 바꿔 넣음) + 칸 문단 나눔 모양: 칸 묶음 차례가 달라 비교하지 않는다
  let reshaped = await base.clone();
  reshaped.removeBodyParagraph(0, 2); reshaped.insertTableAfter(0, 1, { rows: [['구분', '값', '비고'], ['가', '첫째 칸 글입니다', '']] }, { author });
  reshaped.acceptAll(); reshaped = await setCellParas(await reload(reshaped), ['s0/p2/n4'], ['첫째 칸', ' 글입니다']);
  const objs = (r) => r.hunks.map((h) => [h.type, h.ref, h.objectSummary ?? null]);
  let r = await diffDocs(base, reshaped);
  assert.deepEqual([objs(r), ws(r.unsupported)], [[['object', 's0/p2', '표 고침(크기·줄·칸)']], []]);
  // 행을 하나 더(3×2) — 마지막 행 칸이 늘어 차례가 다르다
  let rows = await base.clone();
  rows.removeBodyParagraph(0, 2); rows.insertTableAfter(0, 1, { rows: [['구분', '값'], ['가', '첫째 칸 글입니다'], ['나', '']] }, { author });
  rows.acceptAll(); rows = await reload(rows);
  r = await diffDocs(base, rows);
  assert.deepEqual([objs(r), ws(r.unsupported)], [[['object', 's0/p2', '표 고침(크기·줄·칸)']], []]);
  // 글 + 표 문단에서 표 하나를 더(표 수 변경) — 본문 replace + 표 넣음(object)
  const two = async (n, text) => {
    const d = await (await HwpxDoc.load(fx('tool_memo_tracked.hwpx'))).flattened();
    for (let k = 0; k < n; k++) d.insertTableAfter(0, 0, { rows: [['가', '나']] }, { author });
    d.acceptAll();
    const sec = d.sections[0];
    // 표 문단들을 첫 표 문단 하나로 모은다(한 본문 문단에 표 n개)
    const ps = sec.bodyParas.slice(1, 1 + n);
    const tbls = ps.map((p) => /<hp:tbl\b[\s\S]*<\/hp:tbl>/.exec(sec.xml.slice(p.start, p.end))[0]);
    const open = /^<hp:p\b[^>]*><hp:run\b[^>]*>/.exec(sec.xml.slice(ps[0].start, ps[0].end))[0];
    sec.load(sec.xml.slice(0, ps[0].start) + `${open}<hp:t>${text}</hp:t>${tbls.join('')}<hp:t/></hp:run></hp:p>` + sec.xml.slice(ps[n - 1].end));
    return reload(d);
  };
  const one = await two(1, '표 설명'); const pair = await two(2, '표 설명 고침');
  r = await diffDocs(one, pair);
  assert.deepEqual([objs(r), ws(r.unsupported)], [[['replace', 's0/p1', null], ['object', 's0/p1', '표 넣음']], []]);
});

/**
 * 중첩 표 문서(engine5 와 같은 모양): s0/p1 = '표 앞 글' + 표(가·나/다·라 = s0/p1/n0..n3) + '뒤 글', 칸 '라'(s0/p1/n3) 글 뒤에 2×2 표
 * (마·바/사·아 = s0/p1/n3/n0..n3) — 표본에 깊이 2 문단이 없어 둘째 표 XML 을 칸 안으로 옮겨 만든다
 */
async function nestedTableDoc() {
  const d = await (await HwpxDoc.load(fx('tool_memo_tracked.hwpx'))).flattened();
  const r = d.insertTableAfter(0, 0, { rows: [['가', '나'], ['다', '라']], headerRows: 1 }, { author });
  const inner = d.insertTableAfter(0, 1, { rows: [['마', '바'], ['사', '아']], headerRows: 0 }, { author });
  const sec = d.sections[0];
  const ip = d.resolve(inner.ref).p;
  const tbl = /<hp:tbl\b[\s\S]*<\/hp:tbl>/.exec(sec.xml.slice(ip.start, ip.end))[0];
  sec.load(sec.xml.slice(0, ip.start) + sec.xml.slice(ip.end));
  const p = d.resolve(r.ref).p;
  const x = sec.xml.slice(p.start, p.end)
    .replace(/^(<hp:p\b[^>]*><hp:run\b[^>]*>)(<hp:tbl\b)/, '$1<hp:t>표 앞 글</hp:t>$2')
    .replace(/<\/hp:tbl><hp:t\/><\/hp:run>/, '</hp:tbl><hp:t>뒤 글</hp:t></hp:run>')
    .replace('<hp:t>라</hp:t>', `<hp:t>라</hp:t>${tbl}<hp:t/>`);
  sec.load(sec.xml.slice(0, p.start) + x + sec.xml.slice(p.end));
  d.acceptAll();
  return reload(d);
}

test('diffDocs 칸 접기: 표 캡션(hp:caption — 칸이 아닌 중첩 문단) 문단 수가 바뀌면 예전처럼 반영하지 않는다(칸 글도 비교 없음)', { skip: !hasBiz && 'biz 표본 없음' }, async () => {
  const base = await HwpxDoc.load(fs.readFileSync(BIZ));
  const cap = base.paragraphs().find((q) => q.ref === 's0/p3/n0');
  assert.ok(cap && !cap.cell, '표 캡션 문단(칸 아님)');
  let head = await setCellParas(await base.clone(), ['s0/p3/n0'], [cap.text, '캡션 둘째 문단']);
  head.mergeParagraphText('s0/p3/n9', '270', { author }); head.acceptAll(); head = await reload(head); // 칸 (1,1) 268 → 270(캡션이 늘어 n9)
  const r = await diffDocs(base, head);
  assert.deepEqual([r.hunks, ws(r.unsupported)], [[], [['s0/p3', 'table-structure']]]);
});


// ── 2026-12-09 칸 문단 나눔·붙임 = 표째 옮김(cellParaSig) — 예전 '칸 접기' 시험 9개를 새 규칙으로 바꾼 것 ──
const P_SUM = '표 칸 문단 나눔·붙임';
const kinds = (r) => r.hunks.map((h) => [h.type, h.ref, h.objectSummary ?? null]);
/** 덩어리를 기준 사본에 적용(replace = mergeParagraphText, object = copyObjectsFrom — 실시간 반영과 같은 엔진 길)하고 수락한 문서 */
async function appliedFrom(base, head, hunks) {
  const a = await base.clone();
  for (const h of hunks) {
    if (h.type === 'object') a.copyObjectsFrom(head, h.headRef, h.ref);
    else { assert.equal(h.type, 'replace'); a.mergeParagraphText(h.ref, h.newText, { author, date: DATE }); }
  }
  a.acceptAll();
  return reload(a);
}

test('칸 문단 나눔: 칸 안 Enter(가운데·두 번·끝 + 이어 치기·맨 앞) → 표째 옮김 덩어리 하나, 적용하면 칸 문단·글이 수정본 그대로(줄바꿈 없음)', async () => {
  const base = await tableDoc('첫째 칸 글입니다');
  const cases = [['첫째 칸 ', '글입니다'], ['첫째 칸 ', '', '글입니다'], ['첫째 칸 글입니다', '새 줄에 이어 친 글'], ['', '첫째 칸 글입니다'], ['첫째 ', '칸 글', '입니다 고침']];
  for (const parts of cases) {
    const head = await setCellParas(await base.clone(), ['s0/p2/n3'], parts);
    const r = await diffDocs(base, head);
    assert.deepEqual([kinds(r), r.unsupported], [[['object', 's0/p2', P_SUM]], []], JSON.stringify(parts));
    assert.ok(r.hunks[0].baseObjectPrint.includes('%') && r.hunks[0].baseObjectPrint !== r.hunks[0].newObjectPrint, '칸 문단 수까지 실은 지문');
    const a = await appliedFrom(base, head, r.hunks);
    assert.deepEqual(cellTexts(a, 's0/p2', 1, 1), parts);
    assert.ok(!a.sections[0].xml.includes('<hp:lineBreak/>'), '줄바꿈으로 접지 않는다');
    assert.ok(a.matchesObjectPrint('s0/p2', r.hunks[0].newObjectPrint, r.hunks[0].objectPrintVersion), '적용한 문서 = 새 지문(이미 같음 판정)');
    assert.ok(!base.matchesObjectPrint('s0/p2', r.hunks[0].newObjectPrint, r.hunks[0].objectPrintVersion));
    assert.deepEqual(await diffDocs(a, head), { hunks: [], unsupported: [] }, '적용 뒤 차이 없음');
  }
});

test('칸 문단 붙임: Backspace 로 칸 문단을 합침 → 표째 옮김, 칸 문단 수도 수정본 그대로', async () => {
  const base = await setCellParas(await tableDoc(), ['s0/p2/n3'], ['가나다', '라마바', '사아']);
  for (const [refs, parts] of [[['s0/p2/n3', 's0/p2/n4'], ['가나다라마바']], [['s0/p2/n3', 's0/p2/n4', 's0/p2/n5'], ['가나다라마바사아!']]]) {
    const head = await setCellParas(await base.clone(), refs, parts);
    const r = await diffDocs(base, head);
    assert.deepEqual([kinds(r), r.unsupported], [[['object', 's0/p2', P_SUM]], []]);
    assert.deepEqual(cellTexts(await appliedFrom(base, head, r.hunks), 's0/p2', 1, 1), cellTexts(head, 's0/p2', 1, 1));
  }
});

test('칸 문단 나눔: 한 칸은 Enter, 다른 칸은 글만 고침 + 표 앞에 본문 문단 — 표째 옮김에 고친 칸 글도 실린다', async () => {
  const base = await tableDoc('값 칸');
  let head = await setCellParas(await base.clone(), ['s0/p2/n3'], ['값', ' 칸 둘째 줄']);
  head.mergeParagraphText('s0/p2/n0', '구분(고침)', { author });
  head.insertParagraphAfter(0, 0, '표 앞에 넣은 문단', { author });
  head.acceptAll(); head = await reload(head);
  const r = await diffDocs(base, head);
  assert.deepEqual([r.hunks.map((h) => [h.type, h.ref]), r.unsupported], [[['insert', 's0/p0'], ['object', 's0/p2']], []]);
  const a = await appliedFrom(base, head, r.hunks.filter((h) => h.type === 'object'));
  assert.deepEqual([cellTexts(a, 's0/p2', 0, 0), cellTexts(a, 's0/p2', 1, 1)], [['구분(고침)'], ['값', ' 칸 둘째 줄']]);
});

test('칸 문단 나눔: 칸 안 빈 줄이 많은 서식에서 맨 앞 Enter — 빈 문단·글 문단 차례 그대로', async () => {
  const base = await setCellParas(await tableDoc(), ['s0/p2/n3'], ['□ 안건 1.', 'ㅇ 납품자료 재검증 결과', '', 'ㅇ 응답값 변경 없이 정리']);
  const head = await setCellParas(await base.clone(), ['s0/p2/n4'], ['', '위 줄ㅇ 납품자료 재검증 결과']);
  const r = await diffDocs(base, head);
  assert.deepEqual([kinds(r), r.unsupported], [[['object', 's0/p2', P_SUM]], []]);
  assert.deepEqual(cellTexts(await appliedFrom(base, head, r.hunks), 's0/p2', 1, 1), ['□ 안건 1.', '', '위 줄ㅇ 납품자료 재검증 결과', '', 'ㅇ 응답값 변경 없이 정리']);
});

test('칸 문단 나눔: 표 높이 기록값(hp:tbl hp:sz height)만 커진 표도 칸 Enter 는 칸 문단 덩어리 — 칸 크기(hp:cellSz)가 바뀌면 표 고침', async () => {
  const base = await tableDoc();
  const grow = async (d, re, fn) => { const c = await d.clone(); const sec = c.sections[0]; const was = sec.xml; sec.load(was.replace(re, fn)); assert.ok(sec.xml !== was, '고칠 자리'); return reload(c); };
  const split = await setCellParas(await base.clone(), ['s0/p2/n3'], ['첫째 칸', ' 글입니다']);
  const tall = await grow(split, /(<hp:tbl\b[^>]*>\s*<hp:sz\b[^>]*?\bheight=")(\d+)/, (_, a, h) => `${a}${Number(h) + 5000}`);
  assert.deepEqual(kinds(await diffDocs(base, tall)), [['object', 's0/p2', P_SUM]]);
  // 표 높이만 커지고 칸 문단 수는 같으면(칸 글만 고침) 예전처럼 칸 글 replace
  const tallOnly = await grow(base, /(<hp:tbl\b[^>]*>\s*<hp:sz\b[^>]*?\bheight=")(\d+)/, (_, a, h) => `${a}${Number(h) + 5000}`);
  assert.deepEqual(kinds(await diffDocs(base, tallOnly)), []);
  const cellTall = await grow(split, /(<hp:cellSz\b[^>]*?\bheight=")(\d+)/, (_, a, h) => `${a}${Number(h) + 5000}`);
  assert.deepEqual(kinds(await diffDocs(base, cellTall)), [['object', 's0/p2', '표 고침(크기·줄·칸)']]);
});

test('칸 문단 나눔: 칸 안 표가 있는 표 — 바깥 칸·안쪽 칸의 문단 수가 바뀌어도 표째 옮김(table-structure 알림 없음)', async () => {
  const base = await nestedTableDoc();
  let head = await setCellParas(await base.clone(), ['s0/p1/n0'], ['가', '가 둘째 줄']);
  const { sec, p } = head.resolve('s0/p1/n4');
  const open = /^<hp:p\b[^>]*>/.exec(sec.xml.slice(p.start, p.end))[0];
  sec.load(sec.xml.slice(0, p.end) + `${open}<hp:run charPrIDRef="0"><hp:t>라 칸에 더한 문단</hp:t></hp:run></hp:p>` + sec.xml.slice(p.end));
  head = await reload(head);
  let r = await diffDocs(base, head);
  assert.deepEqual([kinds(r), ws(r.unsupported)], [[['object', 's0/p1', P_SUM]], []]);
  let a = await appliedFrom(base, head, r.hunks);
  assert.deepEqual(a.paragraphs().filter((q) => q.ref.startsWith('s0/p1/')).map((q) => q.text), head.paragraphs().filter((q) => q.ref.startsWith('s0/p1/')).map((q) => q.text));
  // 칸 안 표의 칸(깊이 2)만 나눔
  const deep = await setCellParas(await base.clone(), ['s0/p1/n3/n1'], ['바', '바 둘째 줄']);
  r = await diffDocs(base, deep);
  assert.deepEqual([kinds(r), ws(r.unsupported)], [[['object', 's0/p1', P_SUM]], []]);
  a = await appliedFrom(base, deep, r.hunks);
  assert.deepEqual(a.paragraphs().filter((q) => q.ref.startsWith('s0/p1/n3/')).map((q) => q.text), ['마', '바', '바 둘째 줄', '사', '아']);
});

test('칸 문단 나눔: 무작위 칸 나누기·합치기·고치기 300번 — 적용하면 칸 문단·글이 수정본 그대로', async () => {
  let seed = 20261023;
  const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 4294967296; };
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const words = ['가나', '다라마', '바사', '아자차카', '타파하', ' ', '1.', '(2)', ''];
  const base0 = await tableDoc();
  for (let n = 0; n < 300; n++) {
    const m = 1 + Math.floor(rnd() * 3);
    const bParts = Array.from({ length: m }, () => Array.from({ length: Math.floor(rnd() * 3) }, () => pick(words)).join(''));
    const base = await setCellParas(await base0.clone(), ['s0/p2/n3'], bParts);
    let all = bParts.join('\u0001');
    if (rnd() < 0.5) { const at = Math.floor(rnd() * (all.length + 1)); all = all.slice(0, at) + pick(words) + all.slice(at); }
    if (rnd() < 0.4) { const cut = all.indexOf('\u0001'); if (cut >= 0) all = all.slice(0, cut) + all.slice(cut + 1); }
    const k = Math.floor(rnd() * 3);
    for (let s = 0; s < k; s++) { const at = Math.floor(rnd() * (all.length + 1)); all = `${all.slice(0, at)}\u0001${all.slice(at)}`; }
    const hParts = all.split('\u0001');
    if (hParts.length === m && hParts.every((x, i) => x === bParts[i])) continue;
    const refs = Array.from({ length: m }, (_, i) => `s0/p2/n${3 + i}`);
    const head = await setCellParas(await base.clone(), refs, hParts);
    const r = await diffDocs(base, head);
    const label = JSON.stringify([bParts, hParts]);
    assert.deepEqual(r.unsupported, [], label);
    if (hParts.length !== m) assert.deepEqual(kinds(r), [['object', 's0/p2', P_SUM]], label);
    assert.deepEqual(cellTexts(await appliedFrom(base, head, r.hunks), 's0/p2', 1, 1), hParts, label);
  }
});

test('칸 문단 나눔: 실제 보고서 표 칸을 나눔 — 그 표만 옮기고 다른 표는 그대로', { skip: !hasBiz && 'biz 표본 없음' }, async () => {
  const base = await HwpxDoc.load(fs.readFileSync(BIZ));
  const head = await setCellParas(await base.clone(), ['s0/p3/n8'], ['26', '8 (고침)']);
  const r = await diffDocs(base, head);
  assert.deepEqual([kinds(r), r.unsupported], [[['object', 's0/p3', P_SUM]], []]);
  const a = await appliedFrom(base, head, r.hunks);
  assert.deepEqual(a.paragraphs().map((q) => q.text), head.paragraphs().map((q) => q.text));
});

test('칸 문단 나눔: 편집기(rhwp) 내보내기 — 칸 안 Enter(splitParagraphInCell)·이어 치기·Backspace(mergeParagraphInCell)는 칸 문단 그대로, Shift+Enter 는 줄바꿈("\\n")', { skip: !hasRhwp && 'rhwp 없음' }, async () => {
  const mod = await rhwp();
  const base = await tableDoc('첫째 칸 글입니다');
  const bytes = new Uint8Array(await base.save());
  const edit = async (fn) => { const d = new mod.HwpDocument(bytes.slice()); fn(d); return HwpxDoc.load(Buffer.from(d.exportHwpx())); };
  let head = await edit((d) => { d.splitParagraphInCell(0, 2, 0, 3, 0, 3); d.insertTextInCell(0, 2, 0, 3, 1, 0, '[이어 친 글]'); });
  assert.deepEqual(cellTexts(head, 's0/p2', 1, 1), ['첫째 ', '[이어 친 글]칸 글입니다']);
  let r = await diffDocs(base, head);
  assert.deepEqual([kinds(r), r.unsupported], [[['object', 's0/p2', P_SUM]], []]);
  const a = await appliedFrom(base, head, r.hunks);
  const ed = new mod.HwpDocument(new Uint8Array(await a.save()));
  assert.equal(ed.getCellParagraphCount(0, 2, 0, 3), 2);
  assert.deepEqual([0, 1].map((i) => ed.getTextInCell(0, 2, 0, 3, i, 0, ed.getCellParagraphLength(0, 2, 0, 3, i))), ['첫째 ', '[이어 친 글]칸 글입니다']);
  const again = await HwpxDoc.load(Buffer.from(ed.exportHwpx()));
  assert.deepEqual((await diffDocs(a, again)).hunks, [], '편집기가 다시 내보내도 차이 없음');
  // Shift+Enter(insertText '\n')는 문단을 나누지 않는다 — 칸 글 replace(구조 그대로)
  head = await edit((d) => d.insertTextInCell(0, 2, 0, 3, 0, 3, '\n'));
  r = await diffDocs(base, head);
  assert.deepEqual(r.hunks.map(strip), [{ type: 'replace', ref: 's0/p2/n3', baseText: '첫째 칸 글입니다', newText: '첫째 \n칸 글입니다', cell: CELL11 }]);
  // Backspace(칸 문단 합치기) — 나눈 기준에서: 칸 문단 수가 줄어 표째 옮김, 칸은 한 문단
  const split = await edit((d) => d.splitParagraphInCell(0, 2, 0, 3, 0, 3));
  const sbytes = new Uint8Array(await split.save());
  const merged = new mod.HwpDocument(sbytes.slice()); merged.mergeParagraphInCell(0, 2, 0, 3, 1);
  const mergedDoc = await HwpxDoc.load(Buffer.from(merged.exportHwpx()));
  r = await diffDocs(split, mergedDoc);
  assert.deepEqual([kinds(r), r.unsupported], [[["object", "s0/p2", P_SUM]], []]);
  assert.deepEqual(cellTexts(await appliedFrom(split, mergedDoc, r.hunks), "s0/p2", 1, 1), ["첫째 칸 글입니다"]);
});
