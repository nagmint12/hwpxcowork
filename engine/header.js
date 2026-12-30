// header.xml 조작: 변경 추적 작성자·항목, 추적 켜기/끄기, 메모 스타일 조회.
import { scan, scanShared, attr, attrs, escapeAttr } from './xmlscan.js';

// ── [hwpx-cowork] 2026-12-11 변경 추적 요소는 머리 글 끝부분(뒷부분)만 훑고 고친다 ──
// 머리 글에서 '<hh:track'(trackChanges·trackChange·trackChangeAuthors·trackChangeAuthor·trackchageConfig 이 모두 이 글로 시작한다)이 처음 나오는
// 자리 at 앞(앞부분)에는 이 요소들이 없으므로 그 정규식들의 맞음은 모두 뒷부분에 있다 — 뒷부분에서 찾고 바꿔 앞부분에 다시 이으면 머리 글 전체에
// 한 것과 같은 글이다. 앞부분에 '</hh:track'(닫는 태그 — 글자 찾기 replace 가 쓴다)이 있는 머리 글은 예전 길(머리 글 전체)로 한다.
// 기관 서식 예시의 머리 글이 825KB(글자·문단 모양 목록)인데 변경 추적 항목 하나를 넣고 수락할 때마다 머리 전체를 정규식으로 열 번 남짓 훑었다
// (실험 9 첫 dry_run — fill 의 칸 글 바꾸기가 '추적으로 넣고 곧바로 수락' 길을 지나며 이 몫만 약 10초). 시험 tests/header_track_tail.test.mjs
const TRACK = '<hh:track';
const CHANGES_MEMO_OFF = typeof process !== 'undefined' && process.env?.HWPX_HEADER_CHANGES_MEMO === '0';

export class Header {
  constructor(xml) { this.xml = xml; }

  // 머리 글을 바꾸면(이 클래스 밖에서 바꾸어도) 뒷부분 자리를 다시 찾는다
  get xml() { return this._xml; }
  set xml(v) { this._xml = v; this._track = null; }

  /** 뒷부분 { at, head, tail } — at < 0(변경 추적 요소 없음)·앞부분에 닫는 태그가 있으면 { at: -1 }(예전 길) */
  _trackPart() {
    if (!this._track) {
      const xml = this._xml; const at = typeof xml === 'string' ? xml.indexOf(TRACK) : -1;
      const close = at < 0 ? -1 : xml.indexOf('</hh:track');
      this._track = at < 0 || (close >= 0 && close < at) ? { at: -1 } : { at, head: xml.slice(0, at), tail: xml.slice(at) };
    }
    return this._track;
  }

  /** 뒷부분만 바꾼다. 새 뒷부분이 '<hh:track' 으로 시작하면 자리를 그대로 들고(앞부분은 그대로이고 경계에 걸친 맞음이 생길 수 없다), 아니면 다음에 다시 찾는다 */
  _setTail(tail) {
    const t = this._track;
    if (tail === t.tail) return;
    this._xml = t.head + tail;
    this._track = tail.startsWith(TRACK) ? { at: t.at, head: t.head, tail } : null;
  }

  // ── 변경 추적 작성자 ──
  authors() {
    const out = [];
    const t = this._trackPart(); if (t.at < 0 && !this._xml?.includes?.('<hh:trackChangeAuthor')) return out;
    const text = t.at < 0 ? this._xml : t.tail;
    const re = /<hh:trackChangeAuthor\b([^>]*)\/?>/g; let m;
    while ((m = re.exec(text))) {
      const a = Object.fromEntries([...m[1].matchAll(/([\w:]+)="([^"]*)"/g)].map((x) => [x[1], decode(x[2])]));
      out.push({ id: parseInt(a.id, 10), name: a.name, mark: parseInt(a.mark ?? '0', 10) });
    }
    return out;
  }

  // 한글은 작성자·변경 항목을 '목록의 순서(1부터)'로 찾는다(id 속성이 아니라 위치). 그래서 항상 id 를
  // 1..n 연속으로 두고, 새 항목은 맨 뒤에 붙이며, 항목을 지우면 다시 번호를 매긴다(doc.js 의 _renumberChanges).
  ensureAuthor(name) {
    const found = this.authors().find((a) => a.name === name);
    if (found) return found.id;
    // 작성자 더하기는 문서마다 몇 번뿐 — 예전 길(머리 글 전체) 그대로
    const list = this.authors();
    const id = list.length + 1;
    // mark 는 색 번호가 아니라 '표시 여부' 플래그로 보인다(1 이 아니면 한글이 그 작성자의 변경을 표시하지 않음)
    const el = `<hh:trackChangeAuthor name="${escapeAttr(name)}" mark="1" id="${id}"/>`;
    if (/<hh:trackChangeAuthors\b/.test(this.xml)) {
      this.xml = this.xml.replace(/<hh:trackChangeAuthors\b([^>]*?)(\/?)>/, (all, a, sc) => {
        const attrsFixed = a.replace(/itemCnt="\d+"/, `itemCnt="${id}"`);
        return sc ? `<hh:trackChangeAuthors${attrsFixed}>${el}</hh:trackChangeAuthors>` : `<hh:trackChangeAuthors${attrsFixed}>`;
      });
      if (!/<hh:trackChangeAuthors\b[^>]*\/>/.test(this.xml) && !this.xml.includes(el)) this.xml = this.xml.replace('</hh:trackChangeAuthors>', `${el}</hh:trackChangeAuthors>`);
    } else {
      const block = `<hh:trackChangeAuthors itemCnt="1">${el}</hh:trackChangeAuthors>`;
      this.xml = this.xml.replace('</hh:refList>', `${block}</hh:refList>`);
    }
    return id;
  }

  // ── 변경 추적 항목 ──
  // [hwpx-cowork] 2026-12-12 풀어 둔 목록은 같은 글이면 그대로 쓰고 사본을 돌려준다(받은 쪽이 고쳐도 된다 — 예전처럼 새 객체).
  // 변경을 넣을 때마다 머리 목록 전체를 다시 풀었다 — 줄바꿈 499개를 문단으로 가르는 반영에서 넣기 499번 × 목록 전체 = 0.8초. 끄기 HWPX_HEADER_CHANGES_MEMO=0
  changes() {
    const t = this._trackPart(); if (t.at < 0 && !this._xml?.includes?.('<hh:trackChange')) return [];
    const text = t.at < 0 ? this._xml : t.tail;
    const memo = this._changesMemo;
    if (memo && memo.text === text && !CHANGES_MEMO_OFF) return memo.list.map((c) => ({ ...c }));
    const out = [];
    const re = /<hh:trackChange\b([^>]*)\/?>/g; let m;
    while ((m = re.exec(text))) {
      const a = Object.fromEntries([...m[1].matchAll(/([\w:]+)="([^"]*)"/g)].map((x) => [x[1], decode(x[2])]));
      out.push({ id: parseInt(a.id, 10), type: a.type, date: a.date, authorID: parseInt(a.authorID, 10), hide: a.hide === '1' });
    }
    this._changesMemo = { text, list: out.map((c) => ({ ...c })) };
    return out;
  }

  addChange(type, authorId, date = new Date()) {
    const list = this.changes();
    const id = list.length + 1;
    const iso = (date || new Date()).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const el = `<hh:trackChange type="${type}" date="${iso}" authorID="${authorId}" hide="0" id="${id}"/>`;
    const t = this._trackPart();
    if (t.at >= 0) {
      let tail = t.tail;
      if (/<hh:trackChanges\b[^>]*\/>/.test(tail)) {
        tail = tail.replace(/<hh:trackChanges\b([^>]*?)\/>/, (all, a) => `<hh:trackChanges${a.replace(/itemCnt="\d+"/, 'itemCnt="1"')}>${el}</hh:trackChanges>`);
      } else if (/<hh:trackChanges\b/.test(tail)) {
        tail = tail.replace(/<hh:trackChanges\b([^>]*?)>/, (all, a) => `<hh:trackChanges${a.replace(/itemCnt="\d+"/, `itemCnt="${id}"`)}>`);
        tail = tail.replace('</hh:trackChanges>', `${el}</hh:trackChanges>`);
      } else if (/<hh:trackChangeAuthors\b/.test(tail)) {
        // 한글 순서: styles → trackChanges → trackChangeAuthors
        tail = tail.replace(/<hh:trackChangeAuthors\b/, `<hh:trackChanges itemCnt="1">${el}</hh:trackChanges><hh:trackChangeAuthors`);
      } else tail = null;   // 블록도 작성자도 없다 — refList 끝(앞부분일 수 있다)에 넣는 예전 길
      if (tail !== null) {
        this._setTail(tail);
        // 넣은 항목이 목록의 마지막(뒤에 다른 항목이 없음)이면 풀었을 때와 같은 꼴로 기억에 이어 붙인다 — 틀린 머리(블록 밖·블록 둘)는 마지막이 아닐 수 있다:
        // 그때와 값이 풀기와 다를 수 있는 꼴이면 기억을 버린다(다음 changes() 가 다시 푼다)
        const t2 = this._trackPart();
        const at = t2.at >= 0 ? t2.tail.lastIndexOf(el) : -1;
        const last = at >= 0 && !/<hh:trackChange\b/.test(t2.tail.slice(at + el.length));
        if (last && /^[A-Za-z]+$/.test(String(type)) && Number.isInteger(Number(authorId))) this._changesMemo = { text: t2.tail, list: [...list, { id, type: String(type), date: iso, authorID: parseInt(authorId, 10), hide: false }] };
        else this._changesMemo = null;
        return id;
      }
    }
    if (/<hh:trackChanges\b[^>]*\/>/.test(this.xml)) {
      this.xml = this.xml.replace(/<hh:trackChanges\b([^>]*?)\/>/, (all, a) => `<hh:trackChanges${a.replace(/itemCnt="\d+"/, 'itemCnt="1"')}>${el}</hh:trackChanges>`);
    } else if (/<hh:trackChanges\b/.test(this.xml)) {
      this.xml = this.xml.replace(/<hh:trackChanges\b([^>]*?)>/, (all, a) => `<hh:trackChanges${a.replace(/itemCnt="\d+"/, `itemCnt="${id}"`)}>`);
      this.xml = this.xml.replace('</hh:trackChanges>', `${el}</hh:trackChanges>`);
    } else {
      const block = `<hh:trackChanges itemCnt="1">${el}</hh:trackChanges>`;
      // 한글 순서: styles → trackChanges → trackChangeAuthors
      if (/<hh:trackChangeAuthors\b/.test(this.xml)) this.xml = this.xml.replace(/<hh:trackChangeAuthors\b/, `${block}<hh:trackChangeAuthors`);
      else this.xml = this.xml.replace('</hh:refList>', `${block}</hh:refList>`);
    }
    return id;
  }

  /**
   * [hwpx-cowork] 2026-12-27 변경 항목 여럿을 한 번에 뒤에 붙인다 — addChange 를 차례로 부른 것과 같은 글(engine/text-batch.js). 하나씩 붙이면 항목마다
   * 목록 글 전체를 다시 만든다. list: [{ type, authorID, date(ISO 글) }] → 첫 새 번호
   */
  addChanges(list) {
    if (!list.length) return null;
    const first = this.addChange(list[0].type, list[0].authorID, new Date(list[0].date));   // 묶음 블록이 없거나 비었을 때의 규칙은 여기 하나
    if (list.length === 1) return first;
    const els = list.slice(1).map((c, i) => `<hh:trackChange type="${c.type}" date="${c.date}" authorID="${c.authorID}" hide="0" id="${first + 1 + i}"/>`).join('');
    const put = (x) => x.replace(/<hh:trackChanges\b([^>]*?)>/, (all, a) => `<hh:trackChanges${a.replace(/itemCnt="\d+"/, `itemCnt="${first + list.length - 1}"`)}>`)
      .replace('</hh:trackChanges>', () => `${els}</hh:trackChanges>`);
    const t = this._trackPart();
    if (t.at >= 0) this._setTail(put(t.tail)); else this.xml = put(this.xml);
    return first;
  }

  removeChange(id) {
    const t = this._trackPart();
    const re = new RegExp(`<hh:trackChange\\b[^>]*\\bid="${id}"[^>]*/>`);
    if (t.at >= 0) {
      const tail = t.tail.replace(re, '');
      if (tail === t.tail) return false;
      this._setTail(tail);
    } else {
      const before = this.xml;
      this.xml = this.xml.replace(re, '');
      if (this.xml === before) return false;
    }
    this.rewriteChanges(this.changes());
    return true;
  }

  /** 변경 항목 목록을 주어진 순서·id 로 다시 쓴다(비면 블록 제거). */
  rewriteChanges(list) {
    const body = list.map((c) => `<hh:trackChange type="${c.type}" date="${c.date}" authorID="${c.authorID}" hide="${c.hide ? 1 : 0}" id="${c.id}"/>`).join('');
    const block = list.length ? `<hh:trackChanges itemCnt="${list.length}">${body}</hh:trackChanges>` : '';
    const t = this._trackPart();
    if (t.at >= 0) {
      if (/<hh:trackChanges\b/.test(t.tail)) { this._setTail(t.tail.replace(/<hh:trackChanges\b[^>]*\/>|<hh:trackChanges\b[^>]*>.*?<\/hh:trackChanges>/s, block)); return; }
      if (!block) return;
      if (/<hh:trackChangeAuthors\b/.test(t.tail)) { this._setTail(t.tail.replace(/<hh:trackChangeAuthors\b/, `${block}<hh:trackChangeAuthors`)); return; }
      this.xml = this.xml.replace('</hh:refList>', `${block}</hh:refList>`);
      return;
    }
    if (/<hh:trackChanges\b/.test(this.xml)) this.xml = this.xml.replace(/<hh:trackChanges\b[^>]*\/>|<hh:trackChanges\b[^>]*>.*?<\/hh:trackChanges>/s, block);
    else if (block) {
      if (/<hh:trackChangeAuthors\b/.test(this.xml)) this.xml = this.xml.replace(/<hh:trackChangeAuthors\b/, `${block}<hh:trackChangeAuthors`);
      else this.xml = this.xml.replace('</hh:refList>', `${block}</hh:refList>`);
    }
  }

  // ── 추적 상태 플래그 (hh:trackchageConfig — 한컴 철자 그대로) ──
  trackingEnabled() {
    const t = this._trackPart();
    const m = /<hh:trackchageConfig\b[^>]*\bflags="(\d+)"/.exec(t.at >= 0 ? t.tail : this.xml);
    return m ? (parseInt(m[1], 10) & 1) === 1 : false;
  }

  setTracking(on) {
    const t = this._trackPart();
    const text = t.at >= 0 ? t.tail : this.xml;
    const m = /<hh:trackchageConfig\b[^>]*\bflags="(\d+)"/.exec(text);
    if (m) {
      const v = (parseInt(m[1], 10) & ~1) | (on ? 1 : 0);
      const next = text.replace(/(<hh:trackchageConfig\b[^>]*\bflags=")\d+(")/, `$1${v}$2`);
      if (t.at >= 0) this._setTail(next); else this.xml = next;
    } else {
      this.xml = this.xml.replace('</hh:head>', `<hh:trackchageConfig flags="${on ? 57 : 56}"/></hh:head>`);
    }
  }

  // ── 메모 스타일(한글 기본 서식의 '메모' 스타일) ──
  memoStyle() {
    const m = /<hh:style\b[^>]*engName="Memo"[^>]*>/.exec(this.xml) || /<hh:style\b[^>]*name="메모"[^>]*>/.exec(this.xml);
    if (!m) return { styleId: '0', paraPr: '0', charPr: '0' };
    const g = (k) => (new RegExp(`\\b${k}="([^"]*)"`).exec(m[0]) || [])[1];
    return { styleId: g('id') ?? '0', paraPr: g('paraPrIDRef') ?? '0', charPr: g('charPrIDRef') ?? '0' };
  }

  /** 스타일(영문 이름 또는 id) → {styleId, paraPr, charPr} | null */
  style({ engName, name, id } = {}) {
    const re = /<hh:style\b[^>]*>/g; let m;
    while ((m = re.exec(this.xml))) {
      const g = (k) => (new RegExp(`\\b${k}="([^"]*)"`).exec(m[0]) || [])[1];
      if ((engName != null && g('engName') === engName) || (name != null && g('name') === name) || (id != null && g('id') === String(id))) {
        return { styleId: g('id') ?? '0', paraPr: g('paraPrIDRef') ?? '0', charPr: g('charPrIDRef') ?? '0' };
      }
    }
    return null;
  }

  // ── 모양 목록(charProperties·paraProperties·borderFills) ──
  // 새 항목은 목록 끝에 '가장 큰 id + 1' 로 붙이고 itemCnt 를 실제 항목 수로 맞춘다(한글은 위치·id 가 같기를 기대).
  // 같은 내용(id 만 다른) 항목이 이미 있으면 새로 만들지 않고 그 id 를 쓴다(표를 여러 번 넣어도 목록이 불어나지 않게).

  /** <hh:tag id="id" …>…</hh:tag> 블록 */
  block(tag, id) {
    if (this._blockXml !== this.xml) {
      this._blockXml = this.xml; this._blockIndex = new Map(); const stack = [];
      for (const token of scanShared(this.xml)) {   // 읽기만(2026-12-11 — 같은 머리 글을 다른 색인이 이미 훑었으면 그 토큰)
        if (token.type === 'open') stack.push(token);
        else if (token.type === 'selfclose') {
          const key = attr(this.xml, token, 'id');
          if (key !== undefined) this._blockIndex.set(`${token.name}/${key}`, [token.start, token.end]);
        } else if (token.type === 'close') {
          const begin = stack.pop();
          if (begin?.name !== token.name) continue;
          const key = attr(this.xml, begin, 'id');
          if (key !== undefined) this._blockIndex.set(`${begin.name}/${key}`, [begin.start, token.end]);
        }
      }
    }
    const range = this._blockIndex.get(`hh:${tag}/${id}`);
    return range ? this.xml.slice(...range) : null;
  }

  /** 항목 xml(id 는 무엇이든)을 목록에 넣고 id 를 돌려준다. 같은 내용이 있으면 그 id. */
  addItem(listTag, tag, xml) {
    const norm = itemNorm(tag);
    const want = norm(xml);
    // [hwpx-cowork] 2026-12-11 같은 내용 찾기 색인(종류마다 — 머리 글이 그대로인 동안 다시 훑지 않는다). 예전에는 항목 하나를 더할 때마다
    // 머리 전체를 두 번 훑고(목록·block 색인) 모든 항목을 견줬다 — 30쪽 공고문을 한 호출로 쓴 dry_run 반영 흉내 72초 가운데 15초(서식 들이기 수백 번).
    // 결과는 예전과 같다: 문서 차례로 처음 맞는 번호, 새 번호 = 가장 큰 번호 + 1(시험 tests/header_add_item_index.test.mjs)
    const index = this._itemIndex(tag, norm);
    const hit = index.byNorm.get(want); if (hit !== undefined) return hit;
    const ids = index.ids; const before = this.xml;
    // 한/글의 첫 글머리표·문단 번호는 1번이다. 정의가 없는 문서에서 0을 쓰면 '없음'과 겹친다.
    const id = ids.length ? Math.max(...ids) + 1 : (['borderFill', 'numbering', 'bullet'].includes(tag) ? 1 : 0);
    const el = xml.replace(new RegExp(`^(<hh:${tag}\\b[^>]*?\\bid=)["']\\d+["']`), `$1"${id}"`);
    const close = `</hh:${listTag}>`;
    let stub = '';
    // A valid empty HWPX can omit unused definition lists. Create a missing
    // standard refList collection before adding an imported style or numbering.
    if (!new RegExp(`<hh:${listTag}\\b`).test(this.xml)) {
      const order = ['fontfaces', 'borderFills', 'charProperties', 'tabProperties', 'numberings', 'bullets', 'paraProperties', 'styles', 'memoProperties', 'trackChanges', 'trackChangeAuthors'];
      const at = order.indexOf(listTag);
      if (at >= 0 && this.xml.includes('</hh:refList>')) {
        const later = new Set(order.slice(at + 1).map(name => `hh:${name}`));
        const next = scan(this.xml).find(t => later.has(t.name) && (t.type === 'open' || t.type === 'selfclose'));
        const pos = next?.start ?? this.xml.indexOf('</hh:refList>');
        stub = `<hh:${listTag} itemCnt="0"/>`;
        this.xml = this.xml.slice(0, pos) + stub + this.xml.slice(pos);
      }
    }
    // [hwpx-cowork] 2026-12-11 목록 끝에 넣기와 itemCnt 고치기를 머리 글 한 번 잇기로(같은 글 — 예전에는 넣기·itemCnt 마다 머리 전체를 베끼고
    // 항목 수를 머리 전체 정규식으로 셌다. 30쪽 공고문 dry_run 의 서식 들이기 1,300여 번 × 0.6ms). 항목 수는 색인이 들고 다닌다(count — 같은 정규식 셈)
    const n = index.count == null ? null : index.count + countTag(el, tag) + countTag(stub, tag);
    if (n === null || !this._appendItem(listTag, el, close, n)) {
      if (this.xml.includes(close)) this.xml = this.xml.replace(close, () => el + close);
      else if (new RegExp(`<hh:${listTag}\\b[^>]*/>`).test(this.xml)) this.xml = this.xml.replace(new RegExp(`<hh:${listTag}\\b([^>]*?)/>`), (_, a) => `<hh:${listTag}${a}>${el}${close}`);
      else throw new Error(`header.xml 에 ${listTag} 목록이 없습니다`);
      const counted = (this.xml.match(new RegExp(`<hh:${tag}\\b`, 'g')) || []).length;
      this.xml = this.xml.replace(new RegExp(`(<hh:${listTag}\\b[^>]*?\\bitemCnt=")\\d+(")`), `$1${counted}$2`);
      index.count = counted;
    } else index.count = n;
    // 색인을 새 머리 글에 맞춘다: 이 종류는 새 항목을 더하고, 다른 종류는 새 항목이 그 종류 요소를 품지 않으면 그대로 맞다(목록 태그·itemCnt 는 항목 글이 아니다)
    for (const [other, ix] of this._itemIndexes) {
      if (other === tag) { ix.ids.push(id); ix.norms.set(String(id), want); if (!ix.byNorm.has(want)) ix.byNorm.set(want, String(id)); ix.xml = this.xml; }
      else if (ix.xml === before && !el.includes(`<hh:${other}`)) { ix.xml = this.xml; if (stub.includes(`<hh:${other}`)) ix.count = null; }
    }
    return String(id);
  }

  /** [hwpx-cowork] 2026-12-11 el 을 목록 닫는 태그 앞에 넣고 첫 itemCnt 를 n 으로 — replace(close)·replace(itemCnt) 차례로 한 것과 같은 글. 같게 할 수 없는 꼴이면 false(예전 길) */
  _appendItem(listTag, el, close, n) {
    const xml = this.xml; const at = xml.indexOf(close);
    if (at < 0 || el.includes(`<hh:${listTag}`)) return false;
    const m = new RegExp(`(<hh:${listTag}\\b[^>]*?\\bitemCnt=")\\d+(")`).exec(xml);
    if (!m) { this.xml = xml.slice(0, at) + el + xml.slice(at); return true; }
    const end = m.index + m[0].length;
    if (m.index < at && end > at) return false;
    const cnt = `${m[1]}${n}${m[2]}`;
    this.xml = end <= at ? xml.slice(0, m.index) + cnt + xml.slice(end, at) + el + xml.slice(at) : xml.slice(0, at) + el + xml.slice(at, m.index) + cnt + xml.slice(end);
    return true;
  }

  /** [hwpx-cowork] 2026-12-11 addItem 의 같은 내용 색인: { xml(이 머리 글일 때 맞다), ids(문서 차례 번호), byNorm(번호 뺀 글 → 처음 번호), norms(번호 → 번호 뺀 글), count(`<hh:종류` 수 — addItem 의 itemCnt 셈), dupes(같은 번호가 둘 이상) } */
  _itemIndex(tag, norm = itemNorm(tag)) {
    this._itemIndexes ??= new Map();
    const cached = this._itemIndexes.get(tag);
    if (cached && cached.xml === this.xml) return cached;
    const ids = scanShared(this.xml).filter(t => t.name === `hh:${tag}` && (t.type === 'open' || t.type === 'selfclose')).map(t => Number(attr(this.xml, t, 'id')));
    const byNorm = new Map(); const norms = new Map();
    for (const id of ids) { const b = this.block(tag, id); if (b) { const k = norm(b); norms.set(String(id), k); if (!byNorm.has(k)) byNorm.set(k, String(id)); } }
    const index = { xml: this.xml, ids, byNorm, norms, count: countTag(this.xml, tag), dupes: new Set(ids).size !== ids.length };
    this._itemIndexes.set(tag, index);
    return index;
  }

  /**
   * [hwpx-cowork] 2026-12-11 목록의 한 항목 글(oldXml — 머리 글에서 처음 나오는 그 글, 그 종류 요소 하나)을 newXml 로 바꾼다:
   * this.xml.replace(oldXml, () => newXml) 와 같은 글이고, 같은 내용 색인은 다시 훑지 않고 맞춘다(서식 들이기가 스타일 예약 자리를 실제 스타일로
   * 바꿀 때마다 머리 전체를 다시 훑던 것). 글을 못 찾으면 false(아무것도 바꾸지 않음)
   */
  replaceItem(tag, id, oldXml, newXml) {
    const before = this.xml; const at = before.indexOf(oldXml);
    if (at < 0) return false;
    this.xml = before.slice(0, at) + newXml + before.slice(at + oldXml.length);
    if (!this._itemIndexes) return true;
    const key = String(id); const norm = itemNorm(tag);
    const single = (s) => countTag(s, tag) === 1 && rootId(s) === key;
    for (const [other, ix] of [...this._itemIndexes]) {
      if (ix.xml !== before) continue;
      if (other !== tag) {
        if (!oldXml.includes(`<hh:${other}`) && !newXml.includes(`<hh:${other}`)) ix.xml = this.xml;
        else this._itemIndexes.delete(other);
        continue;
      }
      const oldNorm = norm(oldXml); const newNorm = norm(newXml);
      // 같은 번호가 둘 이상이거나 그 항목이 색인과 다르면 맞추지 않고 버린다(다음 addItem 이 예전처럼 새로 훑는다)
      if (ix.dupes || !single(oldXml) || !single(newXml) || ix.norms.get(key) !== oldNorm) { this._itemIndexes.delete(other); continue; }
      ix.norms.set(key, newNorm);
      // 새로 훑은 것과 같게: 그 글의 처음 번호(문서 차례 ids)
      for (const k of new Set([oldNorm, newNorm])) {
        let first; for (const n of ix.ids) { const s = String(n); if (ix.norms.get(s) === k) { first = s; break; } }
        if (first === undefined) ix.byNorm.delete(k); else ix.byNorm.set(k, first);
      }
      ix.xml = this.xml;
    }
    return true;
  }

  /**
   * [hwpx-cowork] 2026-12-11 글꼴 묶음 하나(hh:fontface 요소 — 머리 글 [start, end))를 text(글꼴 묶음 하나)로 바꾼다. 글꼴 묶음은 모양 정의 목록 밖이고
   * 모양 정의를 품지 않으므로 같은 내용 색인을 그대로 둔다(서식 들이기가 글꼴을 더할 때마다 머리 전체를 다시 훑던 것). 꼴이 다르면 색인을 버린다
   */
  replaceFontface(start, end, text) {
    const before = this.xml; const removed = before.slice(start, end);
    this.xml = before.slice(0, start) + text + before.slice(end);
    if (!this._itemIndexes) return;
    const whole = /^<hh:fontface\b/.test(removed) && /^<hh:fontface\b/.test(text);
    for (const [tag, ix] of [...this._itemIndexes]) {
      if (ix.xml !== before) continue;
      if (whole && !removed.includes(`<hh:${tag}`) && !text.includes(`<hh:${tag}`)) ix.xml = this.xml;
      else this._itemIndexes.delete(tag);
    }
  }

  /** [hwpx-cowork] 2026-12-11 종류마다 같은 내용 색인을 미리 세어 둔다(addItem 이 처음 부를 때 세는 것과 같은 색인) */
  warmItemIndexes(tags) { for (const tag of tags) this._itemIndex(tag); return this; }

  /** [hwpx-cowork] 2026-12-11 머리 글이 같은 다른 Header 의 색인(모양 블록·같은 내용)을 베껴 온다 — 서식 들이기 계획의 머리 사본이 다시 훑지 않게. 이미 있는 종류는 그대로 */
  adoptIndexes(other) {
    if (!other || other === this || other.xml.length !== this.xml.length || other.xml !== this.xml) return this;
    // 모양 블록 색인은 머리 글이 바뀌면 새 Map 으로 바꾸고 고치지 않는다 → 함께 써도 된다
    if (other._blockIndex && other._blockXml === other.xml && this._blockXml !== this.xml) { this._blockXml = this.xml; this._blockIndex = other._blockIndex; }
    if (other._itemIndexes) {
      this._itemIndexes ??= new Map();
      for (const [tag, ix] of other._itemIndexes) {
        const mine = this._itemIndexes.get(tag);
        if (ix.xml !== other.xml || (mine && mine.xml === this.xml)) continue;
        this._itemIndexes.set(tag, { xml: this.xml, ids: [...ix.ids], byNorm: new Map(ix.byNorm), norms: new Map(ix.norms), count: ix.count, dupes: ix.dupes });
      }
    }
    return this;
  }

  isBold(charPrId) { const b = this.block('charPr', charPrId); return !!b && b.includes('<hh:bold'); }

  /** 굵은 글자 모양(원본 charPr 복제 + <hh:bold/>). 이미 굵으면 그대로. */
  boldCharPr(charPrId) {
    const src = this.block('charPr', charPrId);
    if (!src || src.includes('<hh:bold')) return String(charPrId);
    // 한글 순서: … offset → (italic) → bold → underline …
    let xml = src.replace(/(<hh:offset\b[^>]*\/>(?:<hh:italic\/>)?)/, '$1<hh:bold/>');
    if (xml === src) xml = src.includes('<hh:underline') ? src.replace('<hh:underline', '<hh:bold/><hh:underline') : src.replace('</hh:charPr>', '<hh:bold/></hh:charPr>');
    return this.addItem('charProperties', 'charPr', xml);
  }

  /** 문단 모양 변형(정렬·들여쓰기 0·문단 머리 없음). 바뀔 것이 없으면 원본 id. */
  paraPrVariant(paraPrId, { align = null, noIndent = false, noHeading = false } = {}) {
    const src = this.block('paraPr', paraPrId);
    if (!src) return String(paraPrId);
    let xml = src;
    if (align) xml = xml.replace(/<hh:align horizontal="\w+"/, `<hh:align horizontal="${align}"`);
    if (noIndent) xml = xml.replace(/<hc:(intent|left|right) value="-?\d+"/g, '<hc:$1 value="0"');
    // 문단 머리(글머리표·번호·개요) 없음 — 한/글이 머리 없는 문단 모양에 쓰는 꼴(type NONE·idRef 0·level 0)
    if (noHeading) xml = xml.replace(/<hh:heading\b[^>]*\/>/, (h) => (/\btype="NONE"/.test(h) ? h : '<hh:heading type="NONE" idRef="0" level="0"/>'));
    return xml === src ? String(paraPrId) : this.addItem('paraProperties', 'paraPr', xml);
  }

  /** 변마다 선을 정한 borderFill. sides = { left, right, top, bottom: { type, width, color } }, face = 바탕색(없으면 바탕 없음). 반환: id */
  borderFill({ left, right, top, bottom }, { face = null } = {}) {
    const side = (s, v) => `<hh:${s}Border type="${v.type}" width="${v.width}" color="${v.color}"/>`;
    // 바탕은 hc:fillBrush(한글이 쓰는 꼴 — hh:fillBrush 로 쓰면 음영이 사라진다, 서식명세 §3)
    const fill = face && /xmlns:hc=/.test(this.xml) ? `<hc:fillBrush><hc:winBrush faceColor="${face}" hatchColor="#000000" alpha="0"/></hc:fillBrush>` : '';
    const xml = '<hh:borderFill id="0" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0"><hh:slash type="NONE" Crooked="0" isCounter="0"/><hh:backSlash type="NONE" Crooked="0" isCounter="0"/>'
      + `${side('left', left)}${side('right', right)}${side('top', top)}${side('bottom', bottom)}<hh:diagonal type="SOLID" width="0.1 mm" color="#000000"/>${fill}</hh:borderFill>`;
    return this.addItem('borderFills', 'borderFill', xml);
  }

  /** baseId 테두리에서 준 변의 선만 다른 borderFill(변마다 id)의 것으로 바꾼 항목. 바뀔 것이 없으면 baseId */
  borderFillSides(baseId, { left = null, right = null, top = null, bottom = null } = {}) {
    const src = this.block('borderFill', baseId);
    if (!src) return String(baseId);
    let xml = src;
    for (const [s, id] of [['left', left], ['right', right], ['top', top], ['bottom', bottom]]) {
      const re = new RegExp(`<hh:${s}Border\\b[^>]*/>`);
      const from = id != null ? re.exec(this.block('borderFill', id) || '') : null;
      if (from) xml = xml.replace(re, from[0]);
    }
    return xml === src ? String(baseId) : this.addItem('borderFills', 'borderFill', xml);
  }

  charHeight(charPrId) { const b = this.block('charPr', charPrId); const m = b && /\bheight="(\d+)"/.exec(b); return m ? parseInt(m[1], 10) : 1000; }
}

// [hwpx-cowork] 2026-12-11 addItem 도우미(종류마다 정규식 하나): 번호 뺀 글(같은 내용 찾기) · '<hh:종류' 수(itemCnt — 예전 셈과 같은 정규식) · 요소의 번호
const ITEM_NORMS = new Map(); const ITEM_COUNTS = new Map();
function itemNorm(tag) {
  let f = ITEM_NORMS.get(tag);
  if (!f) { const re = new RegExp(`^(<hh:${tag}\\b[^>]*?\\bid=)["']\\d+["']`); f = (s) => s.replace(re, '$1""'); ITEM_NORMS.set(tag, f); }
  return f;
}
function countTag(s, tag) {
  if (!s) return 0;
  let re = ITEM_COUNTS.get(tag);
  if (!re) { re = new RegExp(`<hh:${tag}\\b`, 'g'); ITEM_COUNTS.set(tag, re); }
  return (s.match(re) || []).length;
}
function rootId(s) { const t = scan(s).find(x => x.type === 'open' || x.type === 'selfclose'); return t ? attr(s, t, 'id') : undefined; }

function decode(s) { return s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'); }
