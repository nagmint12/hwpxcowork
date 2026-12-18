// [hwpx-cowork] 2026-12-13 문서 틀 보기 read(view='frame', id?) 와 요청 내용의 frame 칸 — 사용자 지시('기관 서식 프롬프트·skill 재설계'):
//   기관 서식 skill 은 예시 문서를 위에서 아래로 본 틀(0수준 영역 → 영역 안 1·2·3 수준)과, 그대로 내고 모두 반영하면 예시가 다시 지어지는 예시 답변(edit ops)을 담는다.
//   쓰는 AI 는 그 ops 에서 시작해 글만 새 내용으로 바꾼다. 틀은 skill 저장 때 서버가 예시에서 만든다(engine/agency/frame.js → 묶음 agency/frame.json).
//   틀이 없는 예전 묶음은 묶음 안 예시(agency/example.hwpx)에서 그 자리에서 만든다(묶음은 고쳐 쓰지 않는다 — 서버가 고른 자를 곳).
// 기관 서식 스위치가 켜졌을 때만 부른다(server/mcp2/service.js — 꺼지면 이 보기·칸은 없다).
import crypto from 'node:crypto';
import { AGENCY_ADAPT_LINE } from './chat-skills.js';
import { buildFrame, frameOpsFor, frameRolePrefix, FRAME_RESOURCE } from '../engine/agency/frame.js';
import { openSkillArchive } from './skill-archive.js';
import { ServiceError } from './service-error.js';
import { Section } from '../engine/section.js';
import { rangeXml } from '../engine/agency/xml-insert.js';
import { detachSectionSetup } from '../engine/section-controls.js';
import { diagramTables, diagramOf, diagramOutline, diagramSummary, diagramStats, diagramGaps } from '../engine/agency/diagram-table.js';   // [hwpx-cowork] 2026-12-14 도식 표

const EXAMPLE = 'agency/example.hwpx';
const CACHE_MAX = 8;
const cache = new Map();   // 묶음 열쇠 → { frame, built, skill }
/** 한 번의 읽기에 싣는 ops 글자 수(넘으면 op 경계에서 끊고 more.cursor — op 하나는 늘 통째로) */
export const FRAME_READ_CHARS = 60000;
/** 틀 전체의 ops 가 이만큼 이하면 요청 내용에 그대로 싣는다(짧은 서식 — 한두 쪽 공문·보도자료) */
export const FRAME_INLINE_CHARS = 12000;

export const FRAME_HOW = [
  "ops 는 예시 답변이다. 예시 재현이 목적이면 그대로 쓰고, 새 문서라면 필요한 배치와 역할을 골라 응용한다. 글은 insert 의 text·runs 의 text와 fill 의 with에서 바꾼다.",
  "style·format·runs 의 char 는 그 자리 예시 문단의 꼴이다 — 같은 수준·같은 쓰임의 새 글은 그대로 두고 글만 바꾼다(굵게·크기·색으로 가른 조각은 새 글에서도 같은 쓰임의 조각으로 — 예: 굵은 핵심어 + 설명). char 의 spacingPct·ratioPct(자간·장평)는 예시 글의 줄 길이를 맞춘 값이다 — 새 글에서는 조각을 그 값대로 가르지 않고 빼도 된다. 문단을 더하면 같은 수준의 항목을 본떠 같은 style 로(그 문단에만 있던 format 은 빼도 된다), 새 내용에 없는 문단·빈 줄은 뺀다.",
  "insert_document 는 예시의 표·상자·그림·조판 부호가 든 문단을 XML 그대로 옮긴다(resource·from·to 는 예시 주소 — 그대로 둔다). 그 안 글은 fill 의 한 줄씩이다: with 만 새 글로 바꾸고 at·find 는 그대로(새 문서에서도 그대로 두는 글 — 항목 이름·고정 문구 — 의 fill 줄은 빼도 결과가 같다). 줄 수가 달라지는 표는 fill 에 {op:'table_edit', table:'<예시 표 열쇠>', ops:[{op:'insert_rows'|'delete_rows', …}]} 를 더한다.",
  AGENCY_ADAPT_LINE,
  "optional(생략 가능)·varies(이름·수 변경)·repeat(반복 가능)·note는 활용 단서다. 표시가 없는 영역도 내용에 맞게 조정할 수 있다.",
  "넣는 자리(after)는 이 문서에 맞춰 적혀 있다 — 같은 after 로 낸 넣기는 낸 차례대로 쌓이므로 영역 차례대로 내면 된다. 한 호출에 여러 영역을 내도 된다.",
];

// [hwpx-cowork] 2026-12-14 도식 표(사용자 지시 — '표를 칸 테두리로 그린 다이어그램이 있음을 학습 때부터 알리고, 쓰는 AI 는 표 기능으로 새 도식 표를 그리거나 그림으로 낸다')
export const DIAGRAM_HOW = "도식 표(칸 테두리로 그린 상자·연결선 — 체계도·관계도·절차도)는 새 내용의 구조(단계·기관·절차의 수와 관계)에 맞게 그린다. 셋 가운데 고른다: ① 예시 답변 ops 그대로 — 예시 도식을 옮기고 상자 글만 fill 로 바꾼다(구조가 예시와 같을 때) ② 새 도식 표 {op:'table', after, diagram} — diagrams[].diagram(예시 도식의 꼴)에서 상자를 더하고 빼고 글을 바꾼다(상자 글은 사람이 한/글에서 바로 고칠 수 있다, 꼴: read(view='guide', id='diagram')) ③ 그림 {op:'figure', svg} — 격자에 맞추기 어려운 구조. ②·③ 은 예시 답변의 그 도식 넣기(insert_document) 대신 낸다. 이 문서에 이미 그린 도식 표는 read(view='diagram', id=표)가 같은 꼴로 준다(고쳐 다시 그린다). gaps = 상자 없는 빈 줄(위아래 상자를 띄우는 간격)과 그 위아래 상자 — 상자를 빼거나 옮기면 그 둘레 빈 줄도 rows_mm 에서 함께 고친다.";
// [hwpx-cowork] 2026-12-14 문서에 있는 표를 도식 꼴로 읽기 read(view='diagram'[, id|at = 표 열쇠·표 문단]) — 사용자 지시 '기존 도식 표 읽기 보기를 더하고 운영 반영'.
//   운영 요청에서 Codex 는 없는 보기 view='diagram'·'table' 을 불렀고(mxncg6h98ec68c r2 · mxn86f3a188c5b r2), Claude Code 는 상자 하나를 옮기려고 칸 번호를 따지며
//   282초·출력 28.5k 를 썼다(mxn86f3a188c5b r5). 도식 꼴(상자·연결선·틀)을 받으면 그 목록을 고쳐 다시 그리거나(table {diagram}) 빈 자리 칸만 고친다(table_edit).
//   id 없이 = 문서의 도식 표 목록. 첨부(id='a1', at=표)·dry_run 사본(dry_run_id)도 같은 꼴(server/mcp2/service.js 가 문서를 고른다)
const diagramEditHow = (key, ref, nested, gaps = false) => [
  `상자 글만 바꾸기: 칸 replace — 상자 at 'r2c0:r2c1' 의 글은 {table:'${key}', row:2, col:0}.`,
  `상자 넣기·옮기기·지우기·연결선 바꾸기: 이 diagram 을 고쳐 한 호출에 {op:'table', after:'${ref}', diagram:<고친 꼴>} 과 {op:'delete_paragraphs', at:'${ref}'} — 새 도식 표가 옛 표 자리에 놓인다${nested ? '(칸 안 표 — 새 표도 그 칸 안에)' : ''}. 꼴은 read(view='guide', id='diagram').`,
  '빈 자리 칸에 상자 하나만 더할 때는 table_edit 의 merge·border·fill 도 된다(격자 칸 번호 = at 의 r·c).',
  // [hwpx-cowork] 2026-12-15 빈 줄(gaps) — 상자만 지우고 그 위 간격 줄을 남겨 아래 상자 윗선이 따로 보인 실험 뒤
  ...(gaps ? ['gaps = 상자 없는 빈 줄(위아래 상자를 띄우는 간격)과 그 위아래 상자 — 상자를 빼거나 옮겨 이웃이 바뀌면 그 둘레 빈 줄도 rows_mm 에서 함께 고치거나 뺀다(남은 빈 줄 아래 상자의 윗선은 따로 한 줄로 보인다).'] : []),
  "내기 전에 edit 의 dry_run 과 read(view='preview', dry_run_id) 로 모양을 본다.",
].join(' ');

/** 문서(또는 첨부·dry_run 사본) doc 의 도식 표 — pick 없으면 목록, 있으면 그 표의 도식 꼴. source = 응답 머리의 출처(첨부·사본) */
export function diagramView(service, doc, { pick = null, source = null } = {}) {
  return service._engine(() => {
    const head = source ? { source } : {};
    if (pick == null || String(pick).trim() === '') {
      const list = diagramTables(doc).map((d) => ({ table: d.key, at: d.ref, size: d.size, ...(d.nested ? { nested: true } : {}), outline: diagramOutline(diagramOf(doc, d.key), { max: 24 }).slice(0, 8) }));
      return list.length
        ? { ...head, tables: list, next: "read(view='diagram', id='<표 열쇠>') = 그 표의 도식 꼴(상자·연결선·틀)과 고치는 길" }
        : { ...head, tables: [], note: "도식 표(칸 테두리로 그린 상자·연결선)로 센 표가 없다 — 다른 표도 read(view='diagram', id='<표 열쇠>') 로 도식 꼴을 받을 수 있다" };
    }
    const { t } = doc._tableTarget(String(pick).trim());
    const pub = doc.tables().find((x) => x.key === t.key);
    const ref = pub?.ref || /^(s\d+\/p\d+[^#]*)#t\d+$/.exec(t.key)?.[1] || String(pick);
    const nested = /\/n\d/.test(ref);
    const st = diagramStats(doc, t.key, pub);
    const spec = diagramOf(doc, t.key);
    const gaps = diagramGaps(spec);
    return {
      ...head, table: t.key, at: ref, size: `${st.rows}×${st.cols}`, ...(nested ? { nested: true } : {}), is_diagram: st.diagram,
      ...(st.diagram ? {} : { note: "도식 표로 세지 않은 표(자료 표처럼 보인다) — 칸 글은 read(view='tables')" }),
      ...(source?.attachment ? { style_note: '상자 style 은 첨부 문서의 스타일 이름이다 — 이 문서에 없는 이름이면 빼고 char 로 낸다' } : {}),
      summary: diagramSummary(spec), diagram: spec, ...(gaps.length ? { gaps } : {}), how: diagramEditHow(t.key, ref, nested, gaps.length > 0),
    };
  });
}

const refPos = (ref) => { const m = /^s(\d+)\/p(\d+)/.exec(String(ref || '')); return m ? [Number(m[1]), Number(m[2])] : null; };
const within = (ref, from, to) => { const x = refPos(ref); const a = refPos(from); const b = refPos(to || from); if (!x || !a || !b) return false; const k = (p) => p[0] * 1e6 + p[1]; return k(x) >= k(a) && k(x) <= k(b); };
/** 영역마다 도식 표 — 틀에 적힌 것(12-14 뒤 학습)이 없으면 예시에서 찾는다(예전 묶음) */
function attachDiagrams(service, bytes, frame) {
  if (frame.regions.some((r) => Array.isArray(r.diagrams))) return;
  let list = [];
  try { const doc = service._skillDoc(bytes, EXAMPLE, null, { readOnly: true }); list = service._engine(() => diagramTables(doc).map((d) => ({ table: d.key, ref: d.ref, size: d.size, ...(d.nested ? { nested: true } : {}), outline: diagramOutline(diagramOf(doc, d.key), { max: 24 }).slice(0, 12) }))); } catch { list = []; }
  for (const r of frame.regions) { const mine = list.filter((d) => within(d.ref, r.from, r.to)); if (mine.length) r.diagrams = mine; }
}
const diagramHead = (r) => (r.diagrams?.length ? { diagrams: r.diagrams.map((d) => `도식 표 ${d.ref} ${d.size}${d.nested ? '(칸 안)' : ''} 「${(d.outline || []).slice(0, 4).join(' / ')}${(d.outline || []).length > 4 ? ' …' : ''}」`) } : {});

function bundleKey(service, bytes) {
  try { if (service.masters?.bundleKey) return service.masters.bundleKey(bytes); } catch { /* 아래로 */ }
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

/** skill 묶음의 문서 틀 → { frame, built(그 자리에서 만들었나), skill(이름) } | null(예시 없는 묶음) */
export async function skillFrameOf(service, bytes) {
  const key = bundleKey(service, bytes);
  const hit = cache.get(key);
  if (hit) { cache.delete(key); cache.set(key, hit); return hit; }
  const z = await openSkillArchive(bytes, { bounded: true });
  const has = (p) => z.resources.some((r) => r.path === p);
  let manifest = null; let frame = null; let built = false;
  if (has('agency/manifest.json')) { try { manifest = JSON.parse((await z.read('agency/manifest.json')).text); } catch { manifest = null; } }
  if (has(FRAME_RESOURCE)) { try { frame = JSON.parse((await z.read(FRAME_RESOURCE)).text); } catch { frame = null; } }
  if (!Array.isArray(frame?.regions)) {
    // 서식 자료가 없는 묶음(문체만·매크로만 담은 skill)은 문서의 서식을 정하지 않는다 — 틀을 만들지 않는다
    if (!has(EXAMPLE) || manifest?.kind !== 'agency' || !(manifest.styles?.length || manifest.skeletons?.length || manifest.tables?.length)) return null;
    const doc = service._skillDoc(bytes, EXAMPLE, null, { readOnly: true });
    const roles = (Array.isArray(manifest.styles) ? manifest.styles : []).filter((s) => (Number(s.example) || 1) === 1).map((s) => ({ name: s.name, blank: !!s.blank }));
    frame = service._engine(() => buildFrame(doc, { roles }));
    built = true;
  }
  if (has(EXAMPLE)) attachDiagrams(service, bytes, frame);
  let skill = '';
  try { skill = /^name:\s*(.+)$/mu.exec((await z.read('SKILL.md')).text || '')?.[1]?.trim() || ''; } catch { skill = ''; }
  const out = { frame, built, skill };
  cache.set(key, out);
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  return out;
}

/** 이 문서에서 쓸 skill 묶음 — aid 를 주면 그 첨부, 아니면 문서에 지정한 skill 의 첨부 */
async function bundleOf(service, docId, user, aid = null) {
  let id = aid;
  if (!id) { try { id = service.chat?.assignedSkillAid?.(docId, user) ?? null; } catch { id = null; } }
  // 지정은 했지만 묶음이 아직 문서 첨부로 붙지 않은 문서(요청을 만들기 전 — 지정만 한 새 문서): 요청을 만들 때처럼 지정 skill 의 묶음을 붙인다
  if (!id && service.chat?.docSkillAttachments) {
    try { await service.chat.docSkillAttachments(docId, user); id = service.chat?.assignedSkillAid?.(docId, user) ?? null; } catch { id = null; }
  }
  const meta = service._metaView(docId);
  if (!id) throw new ServiceError('NO_SKILL', "이 문서에 지정된 기관 서식 skill 이 없습니다 — {op:'skill_assign', skill:'이름'} 으로 지정한 뒤 다시 읽거나, 문서에 붙은 .skill 첨부의 aid 를 id 에 줍니다(예: id='a2' — read(view='attachments'))", 409);
  let a; try { a = service._att(meta, String(id)); } catch { throw new ServiceError('NO_ATTACHMENT', `첨부 ${id} 가 이 문서에 없습니다 — read(view='attachments') 의 aid 를 줍니다`, 404); }
  if (!(a.kind === 'skill' || /\.skill$/i.test(String(a.name || '')))) throw new ServiceError('BAD_ARGS', `첨부 ${a.aid} 「${String(a.name || '').slice(0, 40)}」 는 skill 묶음(.skill)이 아닙니다 — 문서 틀은 기관 서식 skill 묶음에서 읽습니다`);
  const bytes = typeof service.attach.engineBytes === 'function' ? service.attach.engineBytes(docId, a).bytes : service.attach.bytes(docId, a);
  return { aid: String(a.aid), bytes };
}

/** 넣을 자리 — 빈 새 문서면 s0/p0, 글이 있는 문서면 마지막 보이는 본문 문단 */
function anchorOf(doc) {
  if (doc.sections.length === 1 && doc.sections[0].bodyParas.length === 1) return 's0/p0';
  for (let si = doc.sections.length - 1; si >= 0; si--) {
    const list = doc.sections[si].bodyParas;
    for (let i = list.length - 1; i >= 0; i--) if (Section.visibleParagraph(list[i])) return list[i].ref;
  }
  return 's0/p0';
}

const levelLine = (levels, short = (n) => n) => {
  const by = new Map();
  for (const l of levels || []) { if (!by.has(l.level)) by.set(l.level, []); by.get(l.level).push(`「${short(l.role)}」${l.count > 1 ? `×${l.count}` : ''}`); }
  return [...by].sort((a, b) => a[0] - b[0]).map(([lv, list]) => `${lv}수준 ${list.slice(0, 8).join('·')}${list.length > 8 ? ` 외 ${list.length - 8}` : ''}`).join(' → ');
};
const regionHints = (r) => ({
  ...(r.optional ? { optional: true } : {}), ...(r.varies ? { varies: true } : {}), ...(r.repeat ? { repeat: true } : {}), ...(r.note ? { note: r.note } : {}),
});
const regionHead = (r, chars = null, short = (n) => n) => ({
  n: r.n, name: r.name, from: r.from, to: r.to, ...(r.start ? { start: r.start === 'section' ? '새 구역' : '새 쪽' } : {}),
  ...regionHints(r),
  levels: levelLine(r.levels, short), items: `글 ${r.stats.paragraphs} · 빈 줄 ${r.stats.blanks}${r.stats.blocks ? ` · 개체 ${r.stats.blocks}` : ''}`,
  ops: r.ops.length, ...(chars != null ? { chars } : {}), ...diagramHead(r),
});
/** 보기의 levels·flow 에 적는 역할 이름 — 스타일 이름들이 함께 가진 앞머리(skill 이름)를 한 번만 알리고 뗀다(ops 의 style 은 온전한 이름 그대로) */
function roleNames(frame) {
  const prefix = frameRolePrefix(frame);
  return { prefix, short: (n) => (prefix && typeof n === 'string' && n.startsWith(prefix) ? n.slice(prefix.length) : n),
    note: prefix ? `levels·flow 의 역할 이름은 스타일 이름에서 앞머리 「${prefix}」 를 떼고 적었다 — 스타일 이름은 「${prefix}<역할>」(ops 의 style 에는 온전한 이름이 적혀 있다)` : null };
}

/** id 의 영역 고르기 — '3' · '3..5' · '3,4,7' · 'all' → 영역 번호(1부터) 목록 */
function pickRegions(sel, count) {
  const t = String(sel).trim();
  if (/^(all|\*)$/iu.test(t)) return Array.from({ length: count }, (_, i) => i + 1);
  const out = [];
  for (const part of t.split(/[,\s]+/u).filter(Boolean)) {
    const m = /^(\d+)(?:\s*(?:\.\.|~|-)\s*(\d+))?$/u.exec(part);
    if (!m) throw new ServiceError('BAD_ARGS', `read(view='frame') 의 id 는 영역 번호입니다 — '3' · '3..5' · '3,4,7' · 'all'(받은 id 「${t.slice(0, 30)}」). id 없이 읽으면 영역 차례를 보인다`);
    const a = Number(m[1]); const b = m[2] != null ? Number(m[2]) : a;
    for (let n = Math.min(a, b); n <= Math.max(a, b); n++) out.push(n);
  }
  const bad = out.filter((n) => n < 1 || n > count);
  if (bad.length || !out.length) throw new ServiceError('BAD_ARGS', `문서 틀의 영역은 1~${count} 입니다(받은 ${bad.join(', ') || t})`);
  return [...new Set(out)];
}

/**
 * read(view='frame', id?) — id 없음 = 영역 차례(0수준)와 준비 ops · id='3'|'3..5'|'all' = 그 영역의 예시 답변 ops(길면 more.cursor)
 * · id='a2' 또는 'a2:3' = 문서에 붙은 다른 skill 묶음(지정하지 않은 skill)의 틀
 */
export async function readSkillFrame(service, docId, { item = null, cursor = null, maxChars = null, detail = false } = {}, user) {
  const meta = service._metaView(docId);
  if (!meta || !service.library.canReadDoc(user, meta)) throw new ServiceError('NO_DOC', '문서가 없거나 읽을 권한이 없습니다', 404);
  const raw = String(item ?? '').trim();
  const m = /^(a\d+)(?::(.*))?$/u.exec(raw);
  const b = await bundleOf(service, docId, user, m ? m[1] : null);
  const sel = m ? (m[2] ?? '') : raw;
  const got = await skillFrameOf(service, b.bytes);
  if (!got || !got.frame.regions.length) throw new ServiceError('NO_FRAME', '이 skill 묶음에는 예시 문서가 없어 문서 틀이 없습니다(문체·매크로만 담은 skill) — SKILL.md 의 지침대로 씁니다', 404);
  const { frame } = got;
  const after = await service._read(docId, async () => anchorOf((await service._load(docId)).doc));
  const opsOf = (ops) => frameOpsFor(ops, { attachmentId: b.aid, after });
  const pre = m ? `${b.aid}:` : '';
  const names = roleNames(frame);
  if (!sel) {
    const regions = frame.regions.map((r) => regionHead(r, JSON.stringify(r.ops).length, names.short));
    return { text: JSON.stringify({
      skill: got.skill || undefined,
      ...(frame.basis ? { basis: frame.basis } : {}),
      frame: `예시를 위에서 아래로 본 0수준 영역 ${frame.regions.length}개(구역 ${frame.sections}개). 영역 안은 0수준(제목·머리 개체) → 1수준 → 2수준 … 으로 겹치고, 개체(표·그림)는 바로 앞 글의 아래 수준이다. 역할 = 문단 스타일`,
      ...(names.note ? { roles: names.note } : {}),
      ...(got.built ? { built: '이 묶음은 틀을 따로 저장하지 않은 판이라 예시에서 서버가 영역을 나눴다(영역 이름 = 첫 글)' } : {}),
      setup: { ops: opsOf(frame.setup), note: '첫 호출에 한 번 — 역할 스타일을 들인다(용지·여백·머리말·꼬리말·쪽 번호는 첫 영역의 new_section 넣기가 예시 구역의 것으로 입힌다)' },
      regions,
      read: `영역의 예시 답변: read(view='frame', id='${pre}<영역 번호>') — 여러 영역은 '${pre}2..4' · 모두는 '${pre}all'(길면 more.cursor 로 이어 읽는다)`,
      how: FRAME_HOW,
      ...(frame.regions.some((r) => r.diagrams?.length) ? { diagram: DIAGRAM_HOW } : {}),
      ...(frame.notes?.length ? { notes: frame.notes } : {}),
    }) };
  }
  const picked = pickRegions(sel, frame.regions.length);
  const flat = []; const heads = [];
  // [hwpx-cowork] 2026-12-13 detail:true = 예시 범위 넣기(insert_document from·to + fill)를 XML 원문 꼴로 보인다 — 그 XML 을 고쳐 {…, xml} 로 그대로 낼 수 있다(engine/agency/xml-insert.js)
  const example = detail ? service._skillDoc(b.bytes, EXAMPLE, null, { readOnly: true }) : null;
  const xmlImages = [];
  const asXml = (op) => {
    if (!example || op.op !== 'insert_document' || !op.from || op.xml != null) return op;
    let got; try { got = service._engine(() => rangeXml(example, op.from, op.to || op.from, detachSectionSetup)); } catch { return op; }
    if (Object.keys(got.images).length) xmlImages.push({ from: op.from, images: got.images });
    const { to, fill, ...rest } = op;
    return { ...rest, xml: got.xml };
  };
  for (const n of picked) {
    const r = frame.regions[n - 1]; const ops = opsOf(r.ops).map(asXml);
    heads.push({ ...regionHead(r, null, names.short), flow: (r.flow || []).map((e) => ({ ...e, role: names.short(e.role) })), at: [flat.length, flat.length + ops.length - 1] });
    flat.push(...ops);
  }
  // [hwpx-cowork] 2026-12-14 고른 영역의 도식 표 꼴(table {diagram} 으로 그대로 낼 수 있는 꼴 — 예시 도식이 다시 그려진다). 첫 읽기(cursor 없음)에만
  const diagrams = [];
  if (cursor == null && picked.some((n) => frame.regions[n - 1].diagrams?.length)) {
    let ex = null; try { ex = example || service._skillDoc(b.bytes, EXAMPLE, null, { readOnly: true }); } catch { ex = null; }
    for (const n of picked) for (const d of frame.regions[n - 1].diagrams || []) {
      let spec = null; try { spec = ex && service._engine(() => diagramOf(ex, d.table)); } catch { spec = null; }
      if (spec) diagrams.push({ region: n, table: d.table, size: d.size, ...(d.nested ? { nested: '예시에서는 표 칸 안에 든 도식 — 새 도식은 본문에 바로 그려도 된다' } : {}), summary: diagramSummary(spec), diagram: spec, ...(diagramGaps(spec).length ? { gaps: diagramGaps(spec) } : {}) });
    }
  }
  const start = cursor != null && /^\d+$/u.test(String(cursor)) ? Math.min(Number(cursor), flat.length) : 0;
  const limit = Math.max(4000, Number(maxChars) || FRAME_READ_CHARS);
  let end = start; let used = 0;
  while (end < flat.length) { const len = JSON.stringify(flat[end]).length + 1; if (end > start && used + len > limit) break; used += len; end++; }
  const next = picked.at(-1) < frame.regions.length ? picked.at(-1) + 1 : null;
  return { text: JSON.stringify({
    ...(frame.basis ? { basis: frame.basis } : {}),
    regions: heads.map(({ at, ...h }) => ({ ...h, ops_at: at })),
    ...(names.note ? { roles: names.note } : {}),
    ...(start ? { from_op: start } : {}),
    ops: flat.slice(start, end),
    ...(end < flat.length ? { more: { cursor: String(end), left: flat.length - end } } : next ? { next: `read(view='frame', id='${pre}${next}')` } : { last: true }),
    ...(xmlImages.length ? { xml_images: xmlImages } : {}),
    ...(diagrams.length ? { diagrams, diagram_how: DIAGRAM_HOW } : {}),
    how: detail ? FRAME_XML_HOW : FRAME_HOW[0],
  }) };
}

/**
 * 요청 내용(brief)의 frame 칸 — 문서에 지정한 기관 서식 skill 의 틀이 있을 때: 영역 수와 읽는 길, 짧은 틀이면 예시 답변 ops 를 그대로.
 * 틀을 읽지 못하면 null(요청 내용은 예전 그대로)
 */
export async function frameBrief(service, docId, user, { doc = null } = {}) {
  let b; try { b = await bundleOf(service, docId, user); } catch { return null; }
  let got; try { got = await skillFrameOf(service, b.bytes); } catch { return null; }
  if (!got?.frame?.regions?.length) return null;
  const { frame } = got;
  const chars = frame.regions.reduce((n, r) => n + JSON.stringify(r.ops).length, 0);
  const out = { ...(frame.basis ? { basis: frame.basis } : {}), regions: frame.regions.length, ops: frame.regions.reduce((n, r) => n + r.ops.length, 0), chars, read: "read(view='frame') = 영역 차례 · read(view='frame', id='<영역 번호>') = 그 영역의 예시 답변 ops" };
  // [hwpx-cowork] 2026-12-14 도식 표가 든 영역 — 영역 번호와 고르는 길(꼴은 그 영역을 읽으면 diagrams 에)
  const diag = frame.regions.filter((r) => r.diagrams?.length).map((r) => `영역 ${r.n}: ${diagramHead(r).diagrams.join(' · ')}`);
  if (diag.length) { out.diagrams = diag; out.diagram = DIAGRAM_HOW; }
  if (chars <= FRAME_INLINE_CHARS && doc) {
    const after = anchorOf(doc);
    out.setup = frameOpsFor(frame.setup, { attachmentId: b.aid, after });
    out.answer = frame.regions.map((r) => ({ n: r.n, name: r.name, ...regionHints(r), ops: frameOpsFor(r.ops, { attachmentId: b.aid, after }) }));
  }
  return out;
}

export const FRAME_XML_HOW = "xml 은 예시 문단의 XML 원문이다 — 고쳐서 그 op 그대로 낸다({op:'insert_document', after, attachment_id, resource, from, xml, …}). 번호(charPrIDRef·paraPrIDRef·styleIDRef·borderFillIDRef·binaryItemIDRef)는 예시의 것이라 그대로 두고 글(<hp:t> 안)·표의 줄(<hp:tr>)·칸만 고친다(줄을 더하거나 빼면 rowCnt·cellAddr 의 rowAddr 를 맞춘다). 그림(binaryItemIDRef)은 xml_images 의 경로에 있는 예시 묶음의 파일이고 넣을 때 서버가 함께 옮긴다. 글만 바꿀 일이면 detail 없이 받은 from·to + fill 꼴이 짧다.";

// [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 요청 하나에 AGENCY_ADAPT_LINE 이 두 번 실리던 것(지정 skill 의 SKILL.md 자동 절 + 이 할 일).
// FRAME_TODO(예전 글 그대로)는 그 줄이 없는 예전 skill 용, 지침에 그 줄이 이미 있으면 frameTodo 가 머리 글만 준다
export const FRAME_TODO_HEAD = `이 서식에는 문서 틀이 있다(예시의 0수준 영역과 그 안의 수준별 역할). frame.answer 또는 read(view='frame')와 read(view='frame', id=n)의 예시 답변 ops에서 필요한 꼴을 골라 쓴다. 이미 쓴 메모·초안과 사용자 지시를 먼저 읽는다.`;
export const FRAME_TODO = `${FRAME_TODO_HEAD} ${AGENCY_ADAPT_LINE}`;
/** 요청 내용의 frame 할 일 — instructions = 같은 요청 내용에 실리는 지침(chat.instructions). 그 글에 AGENCY_ADAPT_LINE 이 있으면 한 번만 싣게 뺀다 */
export function frameTodo(instructions) {
  return String(instructions || '').includes(AGENCY_ADAPT_LINE) ? FRAME_TODO_HEAD : FRAME_TODO;
}

/** 시험용 — 기억을 비운다 */
export function resetFrameCache() { cache.clear(); }
