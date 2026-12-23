// [hwpx-cowork] 2026-12-22 채울 곳 목록(server/fill-places.js)을 문서·요청에서 모으는 쪽 — Service 에 섞는다.
// 요청 목록을 읽을 때는 셈하지 않는다: 화면이 끝난 요청 카드에 보일 때만 GET /api/docs/:id/fill-places 로 묻고, 답은 (문서 판·제안 상태)로 기억한다.
// 지금 문서의 글에서 보므로 사람이 채우면 사라진다. 아직 반영하지 않은 제안의 자리는 pending 으로 따로(누르면 그 제안으로).
import { writtenTexts, writtenMarks, knownText, placesOf, placeLabel, PLACE_MARK } from './fill-places.js';
import * as MT from './memotext.js';

const EXAMPLE = 'agency/example.hwpx';
const memo = new Map(); const MEMO_MAX = 32;       // 문서 id → { key, value }
const examples = new Map(); const EXAMPLES_MAX = 16;   // 예시 묶음(문서·첨부·자료) → 자리 표시가 든 글만
const keep = (map, max, k, v) => { map.delete(k); map.set(k, v); while (map.size > max) map.delete(map.keys().next().value); return v; };

const accepted = (p) => p.status === 'applied' || (p.status === 'pending' && MT.isAdopted(p));
const waiting = (p) => p.status === 'pending' && !MT.isAdopted(p);
/** 제안에서 글이 든 칸만(스냅샷·되돌리기 사본은 보지 않는다) */
const textsOf = (p, where = null) => writtenTexts({ ref: p.ref, text: p.text, replace: p.replace, runs: p.runs, table: p.table, tableEdit: p.tableEdit, figure: p.figure ? { caption: p.figure.caption } : null, ops: p.pageLayout?.ops }, [], '', where);
/** 표(칸이 둘 이상 — 칸 하나짜리 제목 상자는 아니다) 안 문단들 — 물을 때 한 번 모은다 */
const cellRefs = (doc) => { let set = null; return (ref) => { if (!set) { set = new Set(); const walk = (list) => { for (const t of list || []) if ((t.cells || []).length >= 2) for (const c of t.cells) for (const r of c.refs || []) set.add(r); }; walk(doc.tables()); } return set.has(ref); }; };
/** 제안이 바꾸기 전의 글(문단 원문·채우기의 원래 글) */
function beforeOf(value, out = []) {
  if (Array.isArray(value)) for (const x of value) beforeOf(x, out);
  else if (value && typeof value === 'object') for (const [k, x] of Object.entries(value)) { if (k === 'find' && typeof x === 'string') out.push(x); else if (k === 'ops' || k === 'fill' || k === 'edits') beforeOf(x, out); }
  return out;
}
const unfilled = (p) => (p.pageLayout?.result || []).some((r) => r?.unfilled_slots?.length);

export const fillPlacesMethods = {
  /** 이 문서의 AI 작업이 비워 둔 채울 곳 → { version, requests: { [rid]: { n, items: [{text, refs, n}], pending: [{text, pid, ref, n}] } } } (없는 요청은 싣지 않는다) */
  async fillPlaces(id) {
    return this._read(id, async () => {
      const { doc, meta } = await this._loadView(id);
      const key = `${meta.version}|${meta.requests.length}|${meta.proposals.map((p) => `${p.pid}${p.status}${MT.isAdopted(p) ? 'a' : ''}`).join()}`;
      const hit = memo.get(id); if (hit?.key === key) return hit.value;
      const byRid = new Map();
      for (const p of meta.proposals) if (p.rid != null && (accepted(p) || waiting(p))) { const l = byRid.get(p.rid); if (l) l.push(p); else byRid.set(p.rid, [p]); }
      const writers = []; const requests = {}; const isCell = cellRefs(doc);
      for (const r of [...meta.requests].reverse()) {
        const list = byRid.get(r.rid); if (!list || r.finalReviewOf) continue;
        const done = list.filter(accepted); const wait = list.filter(waiting);
        const where = { cells: new Set(), slots: new Set(), isCell }; const doneTexts = done.flatMap((p) => textsOf(p, where)); const waitTexts = wait.map((p) => [p, textsOf(p, where)]).filter(([, t]) => t.length);
        const slots = done.some(unfilled); if (!doneTexts.length && !waitTexts.length && !slots) continue;
        const known = knownText([...list.flatMap((p) => [p.base?.text, p.find, ...beforeOf(p.pageLayout?.ops)]).filter(Boolean), ...this._exampleMarks(id, doc, meta, r, list)]);
        const opts = { known, instruction: r.instruction || '', cells: where.cells, single: r.placeMark !== PLACE_MARK };   // 12-23 전 요청은 [시행일] 로 안내받았다
        // 채우지 않은 {{이름}} 은 넣을 때 ○○○ 이 된다(engine/agency/snippet.js clearSlotMarks) — 글이 그것뿐인 자리도 이 요청이 남긴 것
        const marks = writtenMarks(doneTexts, { ...opts, slots: where.slots }); if (slots) marks.bare.add('○○○');
        if (marks.list.length || slots) writers.push({ rid: r.rid, marks, slots });
        const rows = new Map(); const gids = new Set();
        for (const [p, texts] of waitTexts) {
          if (p.gid != null) { if (gids.has(p.gid)) continue; gids.add(p.gid); }   // 여러 안은 첫 안만
          for (const m of writtenMarks(texts, opts).list) {
            const text = placeLabel(m.text, m); const row = rows.get(text);
            if (row) row.n++; else if (rows.size < 200) rows.set(text, { text, pid: p.pid, ref: p.type === 'insert' ? p.afterRef || p.ref : p.ref || p.afterRef, n: 1 });
          }
        }
        if (rows.size) requests[r.rid] = { items: [], pending: [...rows.values()] };
      }
      if (writers.length) for (const [rid, items] of placesOf(doc.paragraphs({ view: 'final', nested: true }), writers, { isCell })) requests[rid] = { items, pending: requests[rid]?.pending || [] };
      for (const v of Object.values(requests)) v.n = [...v.items, ...v.pending].reduce((a, x) => a + x.n, 0);
      return keep(memo, MEMO_MAX, id, { key, value: { version: meta.version, requests } }).value;
    });
  },

  /** 이 요청이 본뜬 예시(기관 서식 묶음의 예시 · 끼워 넣은 첨부)에 있던 자리 표시 글 — 그대로 온 것을 가르는 근거. 읽지 못하면 없는 것으로 */
  _exampleMarks(id, doc, meta, r, list) {
    const want = new Map(); const skills = new Set((meta.attachments || []).filter((a) => /\.skill$/i.test(String(a?.name || ''))).map((a) => String(a.aid)));
    for (const a of r.attachments || []) if (skills.has(String(a))) want.set(`${a}|${EXAMPLE}`, [String(a), EXAMPLE]);
    for (const p of list) for (const o of p.pageLayout?.ops || []) if (o?.attachment_id && (o.op === 'insert_document' || o.op === 'skeleton')) {
      const res = skills.has(String(o.attachment_id)) ? (o.op === 'insert_document' && o.resource) || EXAMPLE : null; want.set(`${o.attachment_id}|${res}`, [String(o.attachment_id), res]);
    }
    const out = [];
    for (const [aid, res] of want.values()) {
      const a = (meta.attachments || []).find((x) => String(x.aid) === aid); if (!a) continue;
      const key = `${id}|${aid}|${a.size}|${res}`; let got = examples.get(key);
      if (!got) {
        try { got = this._layoutDocument({ id, doc, meta }, aid, res ? { op: 'insert_document', resource: res } : null, { readOnly: true }).paragraphs({ view: 'final', nested: true }).map((p) => p.text).filter((t) => /[○◯〇[［△□◇☆]|OO|XX|xx|oo/u.test(t || '')); } catch { got = []; }
        keep(examples, EXAMPLES_MAX, key, got);
      }
      for (const t of got) out.push(t);
    }
    return out;
  },
};
