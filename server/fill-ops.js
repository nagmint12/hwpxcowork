// [hwpx-cowork] 2026-12-11 skeleton·insert_document 의 fill 에 든 edit op 를 원본 사본에 반영한다(사용자 지시 — 'fill 을 유지하되 기존 작업을 모두 적용할 수 있게.
// fill 이라서 다른 방법이 있어서는 안 된다'). 엔진이 넣기 전에 부른다(editPageLayout 의 options.fillOps — engine/agency/fill-ops.js runFillOps).
// edit 와 같은 길을 그대로 쓴다: parseOps → prepareOps(원본) → _proposeCore(사본 서비스·사본 meta — 저장·방송·첨부 쓰기 없음, server/page-estimate.js sandbox)
// → _orderedApplier 로 [모두 반영]과 같은 차례. 사본 meta 의 설정은 실시간 '최종본'(변경 추적 없이 반영 — 넣기는 어차피 변경을 수락한다).
// op 별: 바꿈·넣기·지우기·옮기기·서식·표 고치기·새 표·누름틀(fill)·구조 op(여러 문단 서식·쪽 맞추기 tighten·스타일 정의·조판 부호)은 제안으로 만들어 반영,
// memo 는 그 자리에 메모(넣은 뒤 이 문서의 같은 글에 다시 단다 — engine/agency/fill-ops.js placeFillMemos), alternatives 는 첫 안을 반영하고 안이 둘 이상이면
// 모든 안을 적은 메모를 그 자리에(넣을 사본 안에서는 고를 사람이 없다 — 사람은 메모를 보고 고친다). 넣을 사본 안에서 할 일이 아닌 op 는 FILL_OP_OFF(server/mcp2/ops.js).
// 제안은 모두 만든 뒤 메모를 달고(_memoEdit — 메모 글 문단이 미는 중첩 주소를 사본 제안이 따라간다) 반영한다 — edit 이 저장할 때 메모를 달고 사람이 나중에 반영하는 것과 같은 차례.
import { parseOps, prepareOps, FILL_OP_OFF } from './mcp2/ops.js';
import { sandbox } from './page-estimate.js';
import { expandFieldFill } from '../engine/fields.js';
import { EngineError } from '../engine/errors.js';
import * as MT from './memotext.js';
import { carrierShift, stageMarks, stageRemap } from './fill-refs.js';
import { settleRewrite } from '../engine/agency/snippet.js';
const STAGE_BUDGET_MS = 30000;   // [hwpx-cowork] 2026-12-13 뼈대 첫 문단 주소·나눠 반영

/** 준비 단계 오류가 '찾기 실패'인가 — 앞 fill 이 그 글을 만들면 풀릴 수 있다(나눠 반영할 근거) */
const findMissed = (x) => x?.notFound === true || x?.code === 'NOT_FOUND' || /찾지 못했|을 찾을 수 없|NOT_FOUND/u.test(String(x?.error));

const STEP_TEXT = { reply: '메모 답글(reply_to)은 문서의 메모에 단다 — 넣은 뒤 edit 의 memo 로', chart: FILL_OP_OFF.chart, figure: FILL_OP_OFF.figure, withdraw: FILL_OP_OFF.withdraw, solo_layout: FILL_OP_OFF.skeleton };

export const fillOpsMethods = {
  /** editPageLayout 의 options.fillOps — ctx(문서 id·meta), author(제안 작성자 — 반영 때는 제안을 낸 사람) */
  _fillOpsFor(ctx, author) {
    const fn = (src, items, info) => this._layoutFillOps(ctx, src, items, { ...info, author });
    // [hwpx-cowork] 2026-12-11 결과 기억(engine/page-layout.js fillOpStage)의 열쇠에 드는 이 길의 조건 — 문서·작성자·첨부 목록(op 가 첨부를 가리킬 수 있다).
    // 반영 흉내의 임시 그림 첨부(estimate-n — 이번 ops 의 figure 몫, fill op 가 가리킬 수 없다)는 빼서 미리 보기·흉내·저장이 같은 열쇠가 되게
    fn.memoKey = JSON.stringify([ctx.id ?? null, author || 'AI', (ctx.meta?.attachments || []).filter((a) => !String(a?.aid ?? '').startsWith('estimate-')).map((a) => `${a?.aid}:${a?.size ?? ''}`)]);
    return fn;
  },

  /**
   * items = [{ k(fill 의 차례), op }] 를 원본 사본 src 에 반영 → { memos: Set(메모 id), labels, notes }
   * [hwpx-cowork] 2026-12-13 한 번에 반영하다 op 하나(j)에서 막히면 그 앞 op 들을 먼저 반영하고 뒤 op 들을 그 결과에 다시 낸다(fill 은 '차례대로 반영'이다 —
   * 실험 e3-cx: fill[2] 가 문단 글을 새로 쓰고 fill[268] format 이 그 새 글을 찾다 NOT_FOUND, e5-cc: 같은 칸 문단의 tighten·format 이 FORMAT_CONFLICT,
   * e3-cc: 같은 칸의 글 바꾸기와 문단 구조 제안이 STALE). 뒤 op 의 주소는 낸 때(원본)의 주소라 앞 덩이가 문단을 늘리고 지운 만큼 표지로 따라간다(server/fill-refs.js).
   * 한 번에 반영되는 fill 은 예전과 같다(나누는 것은 막혔을 때만)
   */
  _layoutFillOps(ctx, src, items, { author = null, what = null } = {}) {
    const who = author || 'AI';
    const notes = [];
    for (const it of items) if (Object.hasOwn(FILL_OP_OFF, it.op.op)) throw new EngineError('FILL_OP', `fill[${it.k}] ${it.op.op}: ${FILL_OP_OFF[it.op.op]}`);
    // 뼈대 HWPX 는 s0/p0 이 구역 정의만 든 빈 문단이다 — 내용 첫 문단을 s0/p0 으로 센 주소를 한 문단 뒤로(근거가 문서에 있을 때만)
    const list = what === 'skeleton' ? carrierShift(src, items, notes) : items;
    // [hwpx-cowork] 2026-12-14 평가 뒤 고침(B12) — 한도는 나눈 횟수(splits)로 센다: 예전 tries 는 반영 시도마다(나눔 하나에 둘) 세어 12가 실제로 나눔 6번이었고 알림의 'n번'도 시도 수였다
    const memos = new Set(); let splits = 0; const t0 = Date.now();
    const snap = () => ({ header: src.header?.xml, sections: src.sections.map((x) => x.xml) });
    const restore = (v) => { if (src.header && v.header != null && src.header.xml !== v.header) src.header.xml = v.header; src.sections.forEach((x, i) => { if (x.xml !== v.sections[i]) x.load(v.sections[i]); }); };
    const run = (part) => {
      const before = snap();
      try { return this._fillBatch(ctx, src, part, who, notes, memos); }
      catch (e) {
        const j = e?.fillAt;
        if (!(Number.isInteger(j) && j > 0 && j < part.length) || e.fillStage === false) throw e;
        if (splits >= 12 || Date.now() - t0 > STAGE_BUDGET_MS) throw e;   // 나눔이 길어지면(12번·30초) 그 오류를 그대로
        splits++;
        restore(before);
        const head = part.slice(0, j); const tail = part.slice(j);
        const marks = stageMarks(src, tail);
        try { run(head); } catch (e2) { stageRemap(src, tail, marks); throw e2; }
        return run(stageRemap(src, tail, marks));
      }
    };
    const before = notes.length;
    run(list);
    if (splits) notes.splice(before, 0, `fill 의 op ${list.length}개를 한 번에 반영하지 못해 낸 차례대로 나눠 반영했다(${splits + 1}덩이 — 앞 op 가 바꾼 글·문단 위에 뒤 op 를 다시 냈다)`);
    const counts = new Map();
    for (const it of list) counts.set(it.op.op, (counts.get(it.op.op) || 0) + 1);
    return { memos, labels: [...counts].map(([n, c]) => (c > 1 ? `${n} ${c}` : n)), notes };
  },

  /** 한 번에 반영(예전 길) — 막히면 EngineError(.fillAt = items 안 차례, .fillStage=false 면 나눠도 소용없는 오류). memos·notes 에 더한다 */
  _fillBatch(ctx, src, items, who, notesOut, memosOut) {
    const notes = [];   // 성공한 덩이의 알림만 notesOut 으로(막혀 다시 낸 덩이의 알림이 겹치지 않게)
    const kOf = (j) => items[j]?.k ?? j;
    const relabel = (s) => String(s ?? '').replace(/ops\[(\d+)\]/gu, (m, j) => (items[Number(j)] ? `fill[${items[Number(j)].k}]` : m));
    const join = (list) => (list.length > 3 ? `${list.slice(0, 3).join(' / ')} 외 ${list.length - 3}개` : list.join(' / '));
    const noStage = (e) => Object.assign(e, { fillStage: false });
    const parsed = parseOps(items.map((x) => x.op));
    if (parsed.errors.length) throw noStage(new EngineError('FILL_OP', join(parsed.errors.map((e) => relabel(e.error)))));
    const nameOf = new Map(parsed.ok.map((x) => [x.index, x.name]));
    const where = (j) => `fill[${kOf(j)}] ${nameOf.get(j) || ''}`.trim();
    const prep = this._engine(() => prepareOps(src, parsed.ok, { textRanges: true }));
    // 주소·꼴 오류는 나눠도 같다 — 단, 앞 op 가 만들 글을 찾는 바꿈(NOT_FOUND 꼴)은 앞을 먼저 반영하면 풀릴 수 있어 그 op 자리를 싣는다
    if (prep.errors.length) {
      const e = new EngineError('FILL_OP', join(prep.errors.map((x) => relabel(x.error))));
      const first = Math.min(...prep.errors.map((x) => (Number.isInteger(x.index) ? x.index : Infinity)));
      // [hwpx-cowork] 2026-12-19 W3 — 글 정규식이 아니라 찾기 실패 표지(notFound — server/mcp2/ops.js 칸 찾기·낡은 주소 바꿈)로 가른다: 칸 찾기 오류 글
      // ('칸(2, 0)의 문단 3개 어디에도 「…」 이 없습니다')이 예전 정규식에 걸리지 않아 앞 fill 이 바꾼 칸 글을 뒤 항목이 찾으면 나누지 않고 실패했다(13번 대비표 밑줄).
      // 표지가 없는 예전 엔진 글(NOT_FOUND 꼴)은 예전처럼 받는다
      if (Number.isFinite(first) && prep.errors.every(findMissed)) e.fillAt = first; else e.fillStage = false;
      throw e;
    }
    const sim = sandbox(this);
    const meta = { proposals: [], requests: [], comments: [], attachments: ctx.meta?.attachments || [], seq: { proposal: 0, request: 0 }, settings: { editMode: 'realtime', track: 'final' } };
    const fctx = sim._ctx(ctx.id, src, meta, who); fctx.preview = true; fctx.estimate = true;
    const made = new Map(); const memoSteps = [];
    const same = [];   // 원문과 같은 바꾸기(건너뜀) — 여럿이면 알림 한 줄로 모은다
    const wrap = (j, e, what = '') => Object.assign(new EngineError(e?.code || 'FILL_OP', `${where(j)}: ${what}${relabel(e?.message || e)}`), { fillAt: j });
    const create = (j, input, opts) => {
      const { applyNow, ...rest } = input;
      try { const p = sim._proposeCore(fctx, { ...rest, memo: false }, who, opts); made.set(p.pid, j); return p; }
      catch (e) {
        // [hwpx-cowork] 2026-12-11 사용자 결정 '영수증 알림': 원문과 같은 글 바꾸기(바꿀 것이 없음)는 호출 전체를 실패로 하지 않고 건너뛰어 fill_notes 에 알린다
        // (실험 9 — 예시 글을 그대로 두려던 fill 항목 하나로 insert_document 전체가 오류 SAME). 다른 SAME(같은 지우기·옮기기 제안이 이미 있음)은 그대로 오류
        if (e?.code === 'SAME' && Object.hasOwn(rest, 'replace')) { same.push({ j, text: `${where(j)}: 원문과 같아 건너뜀 — ${relabel(e.message)}` }); return null; }
        // [hwpx-cowork] 2026-12-19 W4 — 같은 서식(이미 그 서식)도 같은 길로 건너뛰고 알린다(바꿀 것이 없음 — 예시 꼴을 그대로 두려던 format 한 줄로 넣기 전체가 실패하던 것)
        if (e?.code === 'SAME' && rest.type === 'format') { same.push({ j, text: `${where(j)}: 이미 그 서식이라 건너뜀 — ${relabel(e.message)}` }); return null; }
        throw wrap(j, e);
      }
    };
    // [hwpx-cowork] 2026-12-29 예시와 다른 글로 통째로 바꾸는 문단은 바탕 모양 하나로 고른 뒤 제안을 낸다(engine/agency/snippet.js settleRewrite) — 제안이 서식 지문을 적기 전에
    const evened = [];
    for (const step of prep.steps) for (const x of step.kind === 'proposals' ? step.items : []) {
      const r = x.input; if (r?.type !== 'replace' || r.fieldFill || !r.find || !r.replace || r.occurrence > 1) continue;
      try { if (src.text(r.ref, 'final') === r.find && settleRewrite(src, r.ref, r.replace) && !r.runs) evened.push(x.index); } catch { /* 모양 고르기는 보조 — 바꾸기는 아래에서 그대로 */ }
    }
    if (evened.length) notes.push(`예시와 다른 글로 통째로 바꾼 문단 ${evened.length}개(${evened.slice(0, 6).map((j) => `fill[${kOf(j)}]`).join('·')}${evened.length > 6 ? ' …' : ''})는 예시의 부분 강조(굵게 등)를 옮기지 않고 그 문단의 바탕 모양으로 넣었다 — 일부만 굵게 하려면 with 대신 runs:[{text}, {text, char:{bold:true}}]`);
    for (const step of prep.steps) {
      if (step.kind === 'proposals') {
        for (const x of step.items) {
          if (x.lookPictures) throw new EngineError('FILL_OP', `${where(x.index)}: 그림이 든 표 꼴은 넣은 뒤 edit 의 table 로 쓴다(그림 파일을 만드는 길이 반영 밖에 있다)`);
          const given = x.input;
          for (const input of (given?.fieldFill ? expandFieldFill(src, given) : [given])) create(x.index, input);
        }
      } else if (step.kind === 'structure') create(step.indexes[0], { type: 'page_layout', pageLayout: { ops: step.ops, ...(step.follow ? { follow: true } : {}) } });
      // 부호를 든 insert(insert_coded)는 edit 처럼 op 하나 = 쪽 구성 제안 하나(skeleton 은 FILL_OP_OFF 로 이미 걸렀다)
      else if (step.kind === 'solo_layout') create(step.index, { type: 'page_layout', pageLayout: { ops: step.ops } });
      else if (step.kind === 'alternatives') {
        const { ref, find, occurrence, options } = step.input;
        create(step.index, { type: 'replace', ref, find: find ?? '', occurrence, replace: options[0].text, reason: options[0].reason, format: options[0].format, runs: options[0].runs });
        if (options.length > 1) memoSteps.push({ index: step.index, ref, find, occurrence, text: [`여러 안 — 넣은 글은 1안(다른 안으로 바꾸려면 이 글을 고친다)`, ...options.map((o, i) => `${i + 1}안: ${o.text}${o.reason ? ` — ${o.reason}` : ''}`)].join('\n') });
      } else if (step.kind === 'memo') memoSteps.push({ index: step.index, ...step.input });
      else {
        const j = step.index ?? step.indexes?.[0] ?? step.items?.[0]?.index;
        throw new EngineError('FILL_OP', `${where(j)}: ${STEP_TEXT[step.kind] || `${step.kind} 단계는 넣을 사본 안에서 반영하지 않는다 — 넣은 뒤 edit 의 op 로`}`);
      }
    }
    // 메모: 제안을 모두 만든 뒤(사본 제안의 중첩 주소가 메모 글 문단을 따라 옮겨 간다), 반영하기 전에(바꾸기 전 글에 단다 — edit 과 같은 차례)
    const memos = new Set();
    for (const m of memoSteps) {
      try {
        const r = sim._range(src, m.ref, { find: m.find, occurrence: m.occurrence });
        memos.add(sim._memoEdit(fctx, m.ref, () => sim._engine(() => src.addMemo(m.ref, { start: r.start, end: r.end ?? undefined, author: who, text: MT.xmlSafe(m.text) }))));
      } catch (e) { throw wrap(m.index, e); }
    }
    // 반영: [모두 반영]과 같은 고르기·차례(server/memotext.js applyOrder — 서식 묶음은 보통 제안 뒤)
    const before = new Set(src.changes().map((c) => c.id));
    const todo = MT.groupBundles(meta.proposals.filter((p) => p.status === 'pending' && p.gid == null).sort(MT.applyOrder));
    const ordered = sim._orderedApplier(fctx, todo, who);
    for (const p of todo) {
      try { ordered.apply(p); } catch (e) {
        // [hwpx-cowork] 2026-12-19 W4 — 서식 제안을 반영할 때 '이미 그 서식'(SAME)이면 건너뛰고 알린다(지우기·옮기기의 SAME 은 그대로 오류)
        if (e?.code === 'SAME' && p.type === 'format') { same.push({ j: made.get(p.pid), text: `${where(made.get(p.pid))}: 이미 그 서식이라 건너뜀 — ${relabel(e.message)}` }); continue; }
        throw wrap(made.get(p.pid), e, '원본 사본에 반영하지 못했습니다 — ');
      }
    }
    const fresh = src.changes().map((c) => c.id).filter((x) => !before.has(x));
    if (fresh.length) { try { src.resolveChanges(fresh, 'accept', { tolerant: true }); } catch { /* 넣기가 남은 변경을 모두 수락한다(engine/doc.js insertDocumentAfter) */ } }
    for (const m of memos) memosOut.add(m);
    // [hwpx-cowork] 2026-12-13 원문과 같은 바꾸기 알림: 셋까지는 항목마다(12-11 그대로), 그보다 많으면 한 줄로 — 문서 틀의 예시 답변은 그대로 두는 고정 글도
    // fill 한 줄씩 싣고 있어(그대로 내면 모두 '원문과 같음') 영수증이 그 줄 수만큼 길어졌다. 그대로 둘 글의 fill 줄은 내지 않아도 결과가 같다는 사실을 함께 알린다
    if (same.length <= 3) notes.unshift(...same.map((x) => x.text));
    else notes.unshift(`fill 의 바꾸기·서식 ${same.length}개는 원문·지금 서식과 같아 건너뜀(그대로 두는 글 — 그 fill 줄은 내지 않아도 결과가 같다): ${same.slice(0, 8).map((x) => `fill[${kOf(x.j)}]`).join('·')}${same.length > 8 ? ` 외 ${same.length - 8}개` : ''}`);
    for (const n of prep.notes || []) { const t = typeof n === 'string' ? n : n?.note; if (t) notes.push(relabel(t)); }
    notesOut.push(...notes);
    return true;
  },
};
