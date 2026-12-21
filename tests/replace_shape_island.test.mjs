// [hwpx-cowork] 2026-12-20 S-fill — 바꾸는 낱말 가운데 우연히 맞은 한두 글자(섬)가 원래 자리 모양으로 남지 않는다(재시험 19 「수행기관 참여의사 확인서」:
// 파란 기울임 '수행기관명' 자리를 '(사)중소기업보안협의회'로 바꾸자 '기' 한 글자만 파란 기울임). 일부러 둔 모양(앞·뒤 글자와 모양이 다른 섬)과
// 길게 맞은 글은 그대로 둔다. 합성 문단만 쓴다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { HwpxDoc } from '../engine/doc.js';
import { Section } from '../engine/section.js';
import { projectTextFormats, replacementShapes } from '../engine/format-projection.js';
import { escapeText } from '../engine/xmlscan.js';

const runsOf = (parts) => { const r = []; let at = 0; for (const [t, id] of parts) { const n = [...t].length; r.push({ start: at, end: at + n, charPrId: id }); at += n; } return r; };
/** 새 글 + 모양 id 배열 → '[id]글[id]글' (같은 모양 이어 붙임) */
const show = (text, ids) => { const out = []; [...text].forEach((ch, i) => { const id = String(ids[i]); if (out.length && out.at(-1).id === id) out.at(-1).t += ch; else out.push({ id, t: ch }); }); return out.map((x) => `[${x.id}]${x.t}`).join(''); };
const project = (parts, neu) => show(neu, projectTextFormats(parts.map((p) => p[0]).join(''), neu, runsOf(parts), 'A'));

test('자리 모양 낱말을 다른 낱말로: 우연히 맞은 한 글자(기)도 바탕 모양', () => {
  const parts = [[' (   ', 'A'], ['수행기관명', 'B'], ['   )은 ‘', 'A'], ['2027년 사이버보안 데이터 확보·공급', 'C'], ['’ 사업 수행을', 'A']];
  assert.equal(project(parts, ' ((사)중소기업보안협의회)는 ‘2027년 중소기업 랜섬웨어 대응 역량 강화’ 사업 수행을'),
    '[A] ((사)중소기업보안협의회)는 ‘[C]2027년 중소기업 랜섬웨어 대응 역량 강화[A]’ 사업 수행을');
  // 맞는 글자가 없는 바꿈은 예전과 같다
  assert.equal(project(parts.slice(0, 3), ' (㈜세이프엣지)은 ‘'), '[A] (㈜세이프엣지)은 ‘');
});

test('일부러 둔 모양은 그대로: 굵은 숫자 사이 보통 글자 · 같은 글자는 원래 모양 · 넣기만', () => {
  assert.equal(project([['1', 'B'], ['월', 'A'], ['2', 'B'], ['일', 'A']], '3월4일'), '[B]3[A]월[B]4[A]일');
  assert.equal(project([['강조', '5'], [' 보통', '0']], '강조 새 보통'), '[5]강조[0] 새 보통');
  // 세 글자 넘게 맞은 글은 섬이 아니다(바뀌는 곳만 새 모양)
  assert.equal(project([['가나', 'A'], ['다라마바', 'B'], ['사아', 'A']], '자다라마바차'), '[A]자[B]다라마바[A]차');
});

test('replacementShapes 는 옛 글 배열 그대로 받는다(편집기와 같은 셈)', () => {
  const old = Array.from('(수행기관명)', (ch, i) => ({ ch, run: { charPr: i === 0 || i === 6 ? '1' : '2' } }));
  assert.deepEqual(replacementShapes(old, '(중소기업)', '1'), ['1', '2', '2', '2', '2', '1']);
});

test('문서의 문단 통째 바꾸기(replaceTracked)도 섬 글자를 남기지 않는다', async () => {
  const d = await HwpxDoc.load(fs.readFileSync(new URL('./fixtures/tool_memo_tracked.hwpx', import.meta.url)));
  d.acceptAll();
  const ref = 's0/p2';
  const italic = d.header.boldCharPr('0');   // 바탕과 다른 모양이면 된다(자리 모양 대신)
  const { sec, p } = d.resolve(ref);
  const parts = [[' (   ', '0'], ['수행기관명', italic], ['   )은 동의합니다.', '0']];
  const xml = `<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">${parts.map(([t, id]) => `<hp:run charPrIDRef="${id}"><hp:t>${escapeText(t)}</hp:t></hp:run>`).join('')}</hp:p>`;
  sec.load(sec.xml.slice(0, p.start) + xml + sec.xml.slice(p.end));
  const old = d.text(ref, 'final');
  const neu = ' ((사)중소기업보안협의회)는 동의합니다.';
  d.replaceTracked(ref, 0, [...old].length, neu, { author: '시험' });
  d.acceptAll();
  const r = d.resolve(ref);
  const ids = Section.visibleChars(r.p, 'final').map((c) => String(c.run?.charPr ?? '0'));
  assert.equal(d.text(ref, 'final'), neu);
  assert.equal(show(neu, ids), `[0]${neu}`);
});
