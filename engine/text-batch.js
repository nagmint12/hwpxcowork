// [hwpx-cowork] 2026-12-27 여러 문단의 글 고침을 구역에 한꺼번에 쓰는 묶음(실시간 저장 — server/live.js _applyTexts).
//
// 문단 하나를 고칠 때마다 구역을 다시 읽으면(Section.load — 바뀐 문단 뒤의 모든 기록·글자 자리를 옮기고 구역 글을 통째로 다시 잇는다) 시간이
// 고친 문단 수 × 문서 길이로 늘어난다: 99쪽 4,761문단의 '모두 바꾸기' 저장이 35초(그 가운데 31초). 여기서는
//  1) run: 고칠 문단 하나만 든 작은 구역과 그 문단의 변경 항목만 든 작은 머리(BoxHeader)를 가진 문서(원래 문서를 원형으로 한 객체)에서 부른 쪽의
//     함수를 그대로 돌린다 — 글 고침·수락·거절의 규칙은 여기에 따로 적지 않는다(server/service.js applyLiveText 와 engine/doc.js 하나).
//     원래 문서는 이 단계에서 바뀌지 않는다.
//  2) commit: 머리 목록을 한 번에 고치고, 새 문단 글을 구역 뒤쪽부터 작은 덩어리로 나눠 끼운다. 덩어리 사이마다 pause() 로 차례를 내준다.
//     변경 번호는 하나씩 한 것과 같다(지운 번호를 빼고 남은 것을 1부터, 새 변경은 만든 차례로 뒤에) — tests/live_text_batch.test.mjs 가 글자까지 견준다.
// 작은 구역만으로 같은 결과를 낼 수 없는 문단은 run 이 false 를 돌려준다(아무것도 바뀌지 않음) — 부른 쪽이 예전 길로 한다:
// 개체·메모·필드 등 부호(ctrl)가 든 문단, 문단 나눔 표식·문단 경계에 걸친 변경·머리에 없는 표식이 든 문단, 작은 구역에서 던진 것.
import { Section } from './section.js';
import { applyEdits } from './doc.js';

const OPEN = '<hs:sec>'; const CLOSE = '</hs:sec>';
const TEMP = 1_000_000_000;                 // 새 변경의 임시 번호(commit 이 진짜 번호로 바꾼다)
const MARK = /<hp:(insertBegin|insertEnd|deleteBegin|deleteEnd)\b([^>]*)\/>/g;
const SPAN0 = 64 * 1024; const SPAN_MIN = 8 * 1024; const SPAN_MAX = 1024 * 1024;   // 한 덩어리가 덮는 구역 글 길이(걸린 시간을 보고 맞춘다)

/** 작은 문서의 머리: 변경 항목은 그 문단 것만, 작성자·추적 상태는 묶음이 한 번 읽어 둔 것. 바꾼 것은 여기에만 적힌다(맞으면 묶음이 거둔다) */
class BoxHeader {
  constructor(batch, list) { this._b = batch; this._list = list; this._authors = batch.authors.slice(); this._on = batch.tracking; this.next = batch.next; this.removed = []; this.added = false; }
  get xml() { return ''; }
  set xml(v) { /* 실패 되돌리기(formattingTransaction)가 넣는 값 — 작은 머리는 통째로 버린다 */ }
  authors() { return this._authors.map((a) => ({ ...a })); }
  ensureAuthor(name) {
    const found = this._authors.find((a) => a.name === name); if (found) return found.id;
    const id = this._authors.length + 1; this._authors.push({ id, name, mark: 1 }); return id;
  }
  changes() { return this._list.map((c) => ({ ...c })); }
  addChange(type, authorId, date = new Date()) {
    const id = this.next++; this.added = true;
    this._list.push({ id, type, date: (date || new Date()).toISOString().replace(/\.\d{3}Z$/, 'Z'), authorID: authorId, hide: false });
    return id;
  }
  removeChange(id) {
    const n = this._list.length; this._list = this._list.filter((c) => c.id !== Number(id));
    if (this._list.length === n) return false;
    this.removed.push(Number(id)); return true;
  }
  trackingEnabled() { return this._on; }
  setTracking(on) { this._on = !!on; }
}

export class TextBatch {
  /** @param {import('./doc.js').HwpxDoc} doc  @param {{ keep?: Set<number> }} o keep = 지워지면 안 되는 변경 번호(제안이 기억하는 것 — 그 문단은 예전 길로) */
  constructor(doc, { keep = null } = {}) {
    this.doc = doc; this.keep = keep;
    this.head = doc.header.changes(); this.byId = new Map(this.head.map((c) => [String(c.id), c]));
    this.authors = doc.header.authors(); this.tracking = doc.header.trackingEnabled();
    this.next = TEMP; this.added = []; this.removed = new Set(); this.used = false;
    this.items = new Map();                 // 구역 → Map(본문 기록 → [{ start, end, insert }])
    this.refs = new Set(); this.xml = doc.sections.map((s) => s.xml);
    this._marks = null;
  }

  has(ref) { return this.refs.has(ref); }
  get size() { return this.refs.size; }

  /** 변경 번호 → 문서에 있는 표식 수(여러 문단에 나뉜 변경을 가린다) */
  _count(id) {
    if (!this._marks) {
      this._marks = new Map();
      for (const sec of this.doc.sections) for (const p of sec.paras) for (const a of p.anchors) if (a.kind === 'change' && a.id != null) this._marks.set(String(a.id), (this._marks.get(String(a.id)) || 0) + 1);
    }
    return this._marks.get(String(id)) || 0;
  }

  /** 작은 구역에서 해도 되는 문단인가 → 그 문단의 머리 변경 항목들 | null */
  _entries(p) {
    if (p.members || p.children.length || p.hidden || p.memo || p.alt) return null;
    const own = new Map();
    for (const a of p.anchors) {
      if (a.kind === 'inline') continue;
      if (a.kind !== 'change' || a.id == null || a.paraEnd || a.brk || a.attach || a.objects?.length) return null;
      own.set(String(a.id), (own.get(String(a.id)) || 0) + 1);
    }
    const out = [];
    for (const [id, n] of own) { if (n !== 2 || !this.byId.has(id) || this._count(id) !== 2) return null; out.push({ ...this.byId.get(id) }); }
    return out.sort((a, b) => a.id - b.id);
  }

  /**
   * 문단 ref 하나를 작은 문서에서 고친다. fn(box, boxRef) 는 문단 하나만 든 문서 box 와 그 문단 주소를 받아 원래 문서에 하듯 고친다.
   * → true(결과를 모아 둠 — commit 이 쓴다) | false(예전 길로 — 아무것도 바뀌지 않음)
   */
  run(ref, fn) {
    if (this.refs.has(ref)) return false;
    const { sec, p } = this.doc.resolve(ref);
    const list = this._entries(p); if (!list) return false;
    const small = new Section(`${OPEN}${sec.xml.slice(p.start, p.end)}${CLOSE}`, 0);
    if (small.paras.length !== 1) return false;
    const head = new BoxHeader(this, list);
    const box = Object.create(this.doc);
    Object.assign(box, {
      sections: [small], header: head, _renumberLog: [], _paraLog: [],
      // 번호 다시 매기기는 commit 이 한 번에 한다 — 작은 문서에서는 지운 번호만 적는다
      _renumberChanges() {},
      _removeChangeIds(ids) { for (const id of ids) head.removeChange(id); },
      _commitBatchAccept(ids, out) { for (const o of out) o.sec.load(o.xml); for (const id of ids) head.removeChange(id); return new Map(); },
    });
    try { fn(box, 's0/p0'); } catch { return false; }   // 예전 길이 같은 까닭으로 던진다(오류 글의 주소도 그 길이 맞다)
    if (box.sections[0] !== small || small.paras.length !== 1) return false;
    const removed = head.removed.filter((id) => id < TEMP);
    if (this.keep && removed.some((id) => this.keep.has(id))) return false;
    const q = small.bodyParas[0]; const next = small.xml.slice(q.start, q.end);
    this.refs.add(ref);
    this.next = head.next; this.authors = head._authors; this.tracking = head._on; this.used ||= head.added;
    for (const id of removed) this.removed.add(id);
    this.added.push(...head._list.filter((c) => c.id >= TEMP));
    if (next !== sec.xml.slice(p.start, p.end)) {
      let body = p; while (body.parent) body = body.parent;
      if (!this.items.has(sec)) this.items.set(sec, new Map());
      const m = this.items.get(sec); if (!m.has(body)) m.set(body, []);
      m.get(body).push({ start: p.start, end: p.end, insert: next });
    }
    return true;
  }

  /** 모은 것을 원래 문서에 쓴다. pause = 덩어리 사이에 부르는 async 함수(이벤트 루프 양보). → 문서가 바뀌었나 */
  async commit(pause = async () => {}) {
    const { doc, removed, added } = this;
    if (!this.items.size && !removed.size && !this.used) return false;
    if (doc.sections.length !== this.xml.length || doc.sections.some((s, i) => s.xml !== this.xml[i])) throw new Error('글 묶음을 모으는 동안 문서가 바뀌었습니다');
    // 번호: 남은 것 = 지운 것을 빼고 1부터, 새것 = 만든 차례로 그 뒤
    const kept = removed.size ? this.head.filter((c) => !removed.has(c.id)).sort((a, b) => a.id - b.id) : this.head;
    const final = new Map();
    if (removed.size) kept.forEach((c, i) => final.set(String(c.id), String(i + 1)));
    const moved = removed.size > 0 && [...final].some(([a, b]) => a !== b);
    added.forEach((c, i) => final.set(String(c.id), String(kept.length + i + 1)));
    const renum = (x) => x.replace(MARK, (all, name, a) => `<hp:${name}${a.replace(/\b(Id|TcId)="(\d+)"/g, (m, k, v) => `${k}="${final.get(v) ?? v}"`)}/>`);
    // 구역마다 본문 문단 단위의 바꿈(본문 문단 하나는 나누지 않는다 — 표 하나의 여러 칸도 한 번에 읽는다)
    const work = [];
    for (const sec of doc.sections) {
      const mine = this.items.get(sec); const list = [];
      const marked = moved && sec.xml.includes('<hp:insert') || moved && sec.xml.includes('<hp:delete');
      for (const p of marked ? sec.bodyParas : [...(mine?.keys() || [])].sort((a, b) => a.start - b.start)) {
        const edits = mine?.get(p);
        const members = p.members; const end = members ? members[members.length - 1].end : p.end;
        const old = sec.xml.slice(p.start, end);
        let x = edits ? applyEdits(old, edits.map((e) => ({ start: e.start - p.start, end: e.end - p.start, insert: e.insert }))) : old;
        if (marked || added.length) x = renum(x);
        if (x !== old) list.push({ start: p.start, end, insert: x });
        await pause();
      }
      if (list.length) work.push({ sec, list });
    }
    // 머리(하나씩 한 것과 같은 글: 작성자 → 남은 목록 → 새 항목 → 추적 켬)
    const h = doc.header;
    if (this.used) for (const a of this.authors) h.ensureAuthor(a.name);
    if (removed.size) h.rewriteChanges(kept.map((c, i) => ({ ...c, id: i + 1 })));
    if (added.length) h.addChanges(added);
    else if (this.used) h.removeChange(h.addChange('Insert', this.authors[0]?.id ?? 1));   // 넣고 곧바로 수락한 것 — 목록 글의 꼴만 남는다
    if (this.used && !h.trackingEnabled()) h.setTracking(true);
    if (removed.size) {
      // 다시 매김 기록(제안의 changeIds — service._syncChangeIds): 지운 번호들을 먼저 빼고, 남은 번호를 한 번에 옮긴다
      const log = (doc._renumberLog ??= []);
      for (const id of [...removed].sort((a, b) => b - a)) log.push({ removed: id, map: new Map() });
      log.push({ removed: -1, map: new Map(kept.map((c, i) => [c.id, i + 1])) });
    }
    // 구역: 뒤에서부터(앞쪽 자리는 그대로다) 작은 덩어리로. 부분 다시 읽기를 못 하는 구역은 한 번에
    for (const { sec, list } of work) {
      let span = SPAN0;
      for (let i = list.length; i > 0;) {
        let j = i - 1;
        while (j > 0 && (!sec.canPartial || list[i - 1].end - list[j - 1].start <= span)) j--;
        const t = performance.now();
        sec.load(applyEdits(sec.xml, list.slice(j, i)));
        const ms = performance.now() - t;
        if (ms > 40) span = Math.max(SPAN_MIN, span >> 1); else if (ms < 15) span = Math.min(SPAN_MAX, span * 2);
        i = j;
        await pause();
      }
    }
    return true;
  }
}
