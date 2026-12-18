// [hwpx-cowork] 2026-12-11 머리 글의 변경 추적 조작은 뒷부분('<hh:track' 이 처음 나오는 자리부터)만 훑고 고친다(engine/header.js _trackPart·_setTail).
// 예전 길(머리 글 전체에 정규식) 그대로 옮긴 본보기(Ref)와 같은 조작 차례에 같은 머리 글·같은 돌려준 값을 내는지 무작위 차례로 견준다 —
// 바깥 코드가 머리 글을 바꾸는 경우(setter), 변경 추적 요소가 없는 머리, 앞부분에 닫는 태그가 있는 틀린 머리(예전 길로 물러남)까지.
// 실험 9 첫 dry_run: 825KB 머리에서 변경 추적 항목 하나를 넣고 수락할 때마다 머리 전체를 열 번 남짓 훑어 이 몫만 약 10초였다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Header } from '../engine/header.js';
import { escapeAttr } from '../engine/xmlscan.js';

const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
/** 예전 길(2026-12-11 앞 — 머리 글 전체에 정규식)의 본보기 */
class Ref {
  constructor(xml) { this.xml = xml; }
  authors() {
    const out = []; const re = /<hh:trackChangeAuthor\b([^>]*)\/?>/g; let m;
    while ((m = re.exec(this.xml))) { const a = Object.fromEntries([...m[1].matchAll(/([\w:]+)="([^"]*)"/g)].map((x) => [x[1], decode(x[2])])); out.push({ id: parseInt(a.id, 10), name: a.name, mark: parseInt(a.mark ?? '0', 10) }); }
    return out;
  }
  ensureAuthor(name) {
    const found = this.authors().find((a) => a.name === name); if (found) return found.id;
    const id = this.authors().length + 1; const el = `<hh:trackChangeAuthor name="${escapeAttr(name)}" mark="1" id="${id}"/>`;
    if (/<hh:trackChangeAuthors\b/.test(this.xml)) {
      this.xml = this.xml.replace(/<hh:trackChangeAuthors\b([^>]*?)(\/?)>/, (all, a, sc) => { const f = a.replace(/itemCnt="\d+"/, `itemCnt="${id}"`); return sc ? `<hh:trackChangeAuthors${f}>${el}</hh:trackChangeAuthors>` : `<hh:trackChangeAuthors${f}>`; });
      if (!/<hh:trackChangeAuthors\b[^>]*\/>/.test(this.xml) && !this.xml.includes(el)) this.xml = this.xml.replace('</hh:trackChangeAuthors>', `${el}</hh:trackChangeAuthors>`);
    } else this.xml = this.xml.replace('</hh:refList>', `<hh:trackChangeAuthors itemCnt="1">${el}</hh:trackChangeAuthors></hh:refList>`);
    return id;
  }
  changes() {
    const out = []; const re = /<hh:trackChange\b([^>]*)\/?>/g; let m;
    while ((m = re.exec(this.xml))) { const a = Object.fromEntries([...m[1].matchAll(/([\w:]+)="([^"]*)"/g)].map((x) => [x[1], decode(x[2])])); out.push({ id: parseInt(a.id, 10), type: a.type, date: a.date, authorID: parseInt(a.authorID, 10), hide: a.hide === '1' }); }
    return out;
  }
  addChange(type, authorId, date = new Date()) {
    const id = this.changes().length + 1; const iso = date.toISOString().replace(/\.\d{3}Z$/, 'Z');
    const el = `<hh:trackChange type="${type}" date="${iso}" authorID="${authorId}" hide="0" id="${id}"/>`;
    if (/<hh:trackChanges\b[^>]*\/>/.test(this.xml)) this.xml = this.xml.replace(/<hh:trackChanges\b([^>]*?)\/>/, (all, a) => `<hh:trackChanges${a.replace(/itemCnt="\d+"/, 'itemCnt="1"')}>${el}</hh:trackChanges>`);
    else if (/<hh:trackChanges\b/.test(this.xml)) {
      this.xml = this.xml.replace(/<hh:trackChanges\b([^>]*?)>/, (all, a) => `<hh:trackChanges${a.replace(/itemCnt="\d+"/, `itemCnt="${id}"`)}>`);
      this.xml = this.xml.replace('</hh:trackChanges>', `${el}</hh:trackChanges>`);
    } else {
      const block = `<hh:trackChanges itemCnt="1">${el}</hh:trackChanges>`;
      if (/<hh:trackChangeAuthors\b/.test(this.xml)) this.xml = this.xml.replace(/<hh:trackChangeAuthors\b/, `${block}<hh:trackChangeAuthors`);
      else this.xml = this.xml.replace('</hh:refList>', `${block}</hh:refList>`);
    }
    return id;
  }
  removeChange(id) {
    const before = this.xml; this.xml = this.xml.replace(new RegExp(`<hh:trackChange\\b[^>]*\\bid="${id}"[^>]*/>`), '');
    if (this.xml === before) return false;
    this.rewriteChanges(this.changes()); return true;
  }
  rewriteChanges(list) {
    const body = list.map((c) => `<hh:trackChange type="${c.type}" date="${c.date}" authorID="${c.authorID}" hide="${c.hide ? 1 : 0}" id="${c.id}"/>`).join('');
    const block = list.length ? `<hh:trackChanges itemCnt="${list.length}">${body}</hh:trackChanges>` : '';
    if (/<hh:trackChanges\b/.test(this.xml)) this.xml = this.xml.replace(/<hh:trackChanges\b[^>]*\/>|<hh:trackChanges\b[^>]*>.*?<\/hh:trackChanges>/s, block);
    else if (block) {
      if (/<hh:trackChangeAuthors\b/.test(this.xml)) this.xml = this.xml.replace(/<hh:trackChangeAuthors\b/, `${block}<hh:trackChangeAuthors`);
      else this.xml = this.xml.replace('</hh:refList>', `${block}</hh:refList>`);
    }
  }
  trackingEnabled() { const m = /<hh:trackchageConfig\b[^>]*\bflags="(\d+)"/.exec(this.xml); return m ? (parseInt(m[1], 10) & 1) === 1 : false; }
  setTracking(on) {
    const m = /<hh:trackchageConfig\b[^>]*\bflags="(\d+)"/.exec(this.xml);
    if (m) { const v = (parseInt(m[1], 10) & ~1) | (on ? 1 : 0); this.xml = this.xml.replace(/(<hh:trackchageConfig\b[^>]*\bflags=")\d+(")/, `$1${v}$2`); }
    else this.xml = this.xml.replace('</hh:head>', `<hh:trackchageConfig flags="${on ? 57 : 56}"/></hh:head>`);
  }
}

const big = '<hh:charPr id="1" height="1000"><hh:fontRef hangul="0"/></hh:charPr>'.repeat(3000);
const heads = [
  `<hh:head><hh:refList>${big}<hh:styles itemCnt="1"><hh:style id="0" name="바탕글"/></hh:styles></hh:refList><hh:trackchageConfig flags="56"/></hh:head>`,
  `<hh:head><hh:refList>${big}<hh:trackChanges itemCnt="0"/></hh:refList></hh:head>`,
  `<hh:head><hh:refList>${big}<hh:trackChanges itemCnt="1"><hh:trackChange type="Insert" date="2026-01-01T00:00:00Z" authorID="1" hide="0" id="1"/></hh:trackChanges><hh:trackChangeAuthors itemCnt="1"><hh:trackChangeAuthor name="가" mark="1" id="1"/></hh:trackChangeAuthors></hh:refList><hh:trackchageConfig flags="57"/></hh:head>`,
  `<hh:head><hh:refList>${big}<hh:trackChangeAuthors itemCnt="0"/></hh:refList></hh:head>`,
  `<hh:head><hh:refList><hh:trackChanges itemCnt="2"><hh:trackChange type="Delete" date="d" authorID="2" hide="1" id="1"/><hh:trackChange type="Insert" date="d" authorID="1" hide="0" id="2"/></hh:trackChanges>${big}</hh:refList></hh:head>`,
  '<hh:trackChanges/>',
  '<hh:head></hh:head>',
  // 틀린 머리: 앞부분에 닫는 태그 — 예전 길로 물러나야 같은 글
  `<hh:head><hh:refList>${big}</hh:trackChanges><hh:trackChanges itemCnt="0"/></hh:refList><hh:trackchageConfig flags="56"/></hh:head>`,
  `<hh:head><hh:refList>${big}<hh:charProperties itemCnt="1"><hh:charPr id="0" height="1"/></hh:charProperties><hh:trackChangeAuthors itemCnt="1"><hh:trackChangeAuthor name="가" mark="1" id="1"/></hh:trackChangeAuthors></hh:refList><hh:docOption/><hh:trackchageConfig flags="56"/></hh:head>`,
];

test('변경 추적 조작: 뒷부분만 고치는 길 = 머리 글 전체에 정규식(예전 길) — 무작위 차례 · 바깥 코드의 머리 바꾸기 · 틀린 머리', () => {
  let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const date = new Date('2026-12-11T00:00:00Z');
  let checks = 0;
  for (const h of heads) for (let run = 0; run < 30; run++) {
    const a = new Ref(h); const b = new Header(h);
    for (let step = 0; step < 30; step++) {
      const k = rnd(11); const s0 = seed;
      const call = (x) => {
        if (k === 0 || k === 1) return x.addChange(k ? 'Insert' : 'Delete', 1 + rnd(3), date);
        if (k === 2) return x.removeChange(1 + rnd(6));
        if (k === 3) return x.rewriteChanges(x.changes().reverse().map((c, i) => ({ ...c, id: i + 1 })));
        if (k === 4) return x.ensureAuthor(['가', '나', '다'][rnd(3)]);
        if (k === 5) return x.setTracking(rnd(2) === 1);
        if (k === 6) return [x.changes(), x.authors(), x.trackingEnabled()];
        if (k === 7) { x.xml = x.xml.replace('</hh:refList>', '<hh:z/></hh:refList>'); return x.xml.length; }
        if (k === 8) { const r = rnd(3); x.xml = r === 0 ? x.xml.replace(/<hh:trackChanges\b[^>]*>.*?<\/hh:trackChanges>|<hh:trackChanges\b[^>]*\/>/s, '') : r === 1 ? x.xml.replace('<hh:refList>', '<hh:refList><hh:p/>') : `${x.xml}`; return x.xml.length; }
        if (k === 9) return x.rewriteChanges([]);
        return x.trackingEnabled();
      };
      const ra = call(a); const s1 = seed; seed = s0; const rb = call(b);
      assert.equal(seed, s1);
      assert.deepEqual(rb, ra, `머리 ${heads.indexOf(h)} · ${run}회 ${step}째(조작 ${k}) 돌려준 값`);
      assert.equal(b.xml, a.xml, `머리 ${heads.indexOf(h)} · ${run}회 ${step}째(조작 ${k}) 머리 글`);
      checks++;
    }
  }
  assert.equal(checks, heads.length * 30 * 30);
});

test('변경 추적 조작: 큰 머리(약 1MB)에서 넣기·수락이 머리 전체를 훑지 않는다', () => {
  const xml = `<hh:head><hh:refList>${big.repeat(4)}<hh:styles itemCnt="1"><hh:style id="0" name="바탕글"/></hh:styles></hh:refList><hh:trackchageConfig flags="56"/></hh:head>`;
  const h = new Header(xml); h.ensureAuthor('AI'); const r = new Ref(xml); r.ensureAuthor('AI');
  const round = (x) => { for (let i = 0; i < 300; i++) { const id = x.addChange('Insert', 1); x.changes(); x.trackingEnabled(); x.removeChange(id); x.rewriteChanges(x.changes()); } };
  const t0 = performance.now(); round(h); const mine = performance.now() - t0;
  const t1 = performance.now(); round(r); const old = performance.now() - t1;
  assert.equal(h.xml, r.xml);
  // 예전 길은 한 차례마다 머리 전체를 열 번 남짓 훑는다(이 머리에서 수백 ms) — 뒷부분 길은 그 몇 분의 일 안
  assert.ok(mine * 5 < old, `뒷부분 길 ${mine.toFixed(1)}ms · 예전 길 ${old.toFixed(1)}ms`);
});
