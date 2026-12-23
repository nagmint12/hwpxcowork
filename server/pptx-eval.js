// [hwpx-cowork] 2026-12-21 E2 PPT(PPTX) 기관 서식 평가 — 사용자 지시(Office 기능 동등성 — 12-21 오전 'PPT 는 평가 안 함'을 바꿈).
// Word 평가(server/docx-eval.js)와 같은 뜻을 PPT skill 묶음에:
//   문서 틀(pptx/manifest.json frame — 없으면 어림, read(view='frame') 와 같은 pptxFrame)의 예시 답변
//   [applyTemplate, 영역마다 insert_document(fill = 예시 글 그대로)] 을 빈 덱(문서함 [새 문서]의 빈 PPTX 와 같은 생성기)에
//   실제 반영 길(integrations/genoffice/office-store.mjs OfficeStore._applyPackageOps — withDryCopy)로 되살리고,
//   되살린 덱을 예시 덱과 슬라이드(영역)마다 견준다 — 갈래(서비스 EVAL_KINDS·웹 KIND_LABEL 에 있는 이름):
//     text(자리 표시자·글상자·도형 글) · style(슬라이드 레이아웃·마스터 이름) · shape(요소 수·종류·자리·크기 — EMU 허용 오차) ·
//     table(행·열·병합 칸·칸 글) · object(그림 수·크기·자리) · page_part(슬라이드 크기 — 영역 1에)
// 빈 덱의 첫 장(생성기가 만든 빈 장)은 견주지 않는다(예시 답변이 빈 새 덱이면 그 장을 지우는 deleteSlide 는 GenOffice op 라 되살리기에서 부르지 않는다).
// 평가는 판단 자료다 — 저장·완료를 막거나 미루지 않는다. 슬라이드 수는 판정 기준이 아니다(document.slides 는 참고).
// 서버·네트워크·실제 AI·GenOffice 를 부르지 않는다(임시 폴더의 OfficeStore). 결과 꼴 = HWPX·Word EvalResult 와 같은 맨 위 열쇠 + format:'pptx'.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import JSZip from 'jszip';
import { fileURLToPath } from 'node:url';
import { readPptxSkill } from './pptx-skill-format.js';
import { agencySkillOn, setAgencySkill } from './agency-flag.js';
import { removeTree } from './fs-safe.js';
import { pptxExampleSlides, pptxFrame, openPptxDeck } from '../integrations/genoffice/pptx-agency.mjs';
import { OfficeStore } from '../integrations/genoffice/office-store.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const PPTX_EVAL_VERSION = 1;
export const PPTX_EVAL_KINDS = Object.freeze(['text', 'style', 'shape', 'table', 'object', 'page_part']);
const DIFF_MAX = 30;
const SKILL_AID = 'a1';
const EMU_TOL = 12700;   // 1pt — 되살리기가 비율로 옮긴 자리의 반올림
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const clip = (s, n = 40) => { const t = Array.from(String(s ?? '').replace(/\s+/g, ' ').trim()); return t.length > n ? `${t.slice(0, n - 1).join('')}…` : t.join(''); };
const visible = (s) => clip(String(s ?? '').replace(/ /g, '␣').replace(/\t/g, '⇥').replace(/\n/g, '⏎'), 40);
const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const cm = (v) => (Number(v || 0) / 360000).toFixed(2);

/** 빈 PPTX — 문서함 [새 문서](server/office.js OFFICE_BLANK.pptx)와 같은 생성기(server/office.js 를 들이면 서비스 전체가 따라와 생성기만 부른다) */
async function blankPptx(root) {
  const bundle = path.join(root, 'integrations', 'genoffice', 'electron-host', 'dist', 'blank.cjs');
  if (!fs.existsSync(bundle)) throw Object.assign(new Error(`빈 PPTX 생성기가 없습니다(${path.relative(root, bundle)})`), { code: 'NO_BLANK' });
  return Buffer.from(await createRequire(import.meta.url)(bundle).createBlankPptx());
}
const NO_GENOFFICE = {
  async call(tool) {
    if (tool === 'info') return { status: 'ok', summary: 'PPTX(평가용)' };
    throw Object.assign(new Error(`평가 되살리기는 GenOffice 도구(${tool})를 부르지 않는다`), { code: 'NO_GENOFFICE' });
  },
  async close() {},
};

/** 예시 답변 ops — read(view='frame') 의 answer 와 같은 꼴(server/office-mcp.js pptxFrameView, 빈 첫 장 지우기는 빼고) + 첨부(그 skill 묶음) */
export function pptxAnswerOps(frame, aid = SKILL_AID) {
  return [{ op: 'applyTemplate', attachment: aid }, ...frame.regions.flatMap((r) => r.ops.map((o) => ({ ...o, attachment: aid })))];
}

// ───────── 덱 읽기 ─────────
const paraText = (t) => (t?.paragraphs || []).map((p) => (p.runs || []).map((r) => r.text || '').join('')).join('\n');
function elementView(e, out, depth = 0) {
  const o = e.transform?.offset || {};
  const v = { id: e.id, type: e.type, name: e.name || '', x: o.x ?? null, y: o.y ?? null, cx: o.cx ?? null, cy: o.cy ?? null, rot: e.transform?.rot || 0, depth };
  if (e.type === 'table') {
    const rows = e.rows || [];
    v.rows = rows.length; v.cols = Math.max(0, ...rows.map((r) => r.length));
    v.merges = []; v.cells = new Map();
    rows.forEach((row, r) => row.forEach((c, k) => {
      if (!c) return;
      if ((c.gridSpan || 1) > 1 || (c.rowSpan || 1) > 1) v.merges.push(`${r},${k} ${c.rowSpan || 1}×${c.gridSpan || 1}`);
      if (!c.merged) v.cells.set(`${r},${k}`, paraText(c.text));
    }));
  } else if (e.text) v.text = paraText(e.text);
  out.push(v);
  if (e.type === 'group') for (const c of e.children || []) elementView(c, out, depth + 1);
}
const cSldName = (archive, p) => { try { return (p && archive.readText(p)?.match(/<p:cSld\b[^>]*\bname="([^"]*)"/)?.[1]) || null; } catch { return null; } };
/** PPTX 바이트 → { size:{cx,cy}, slides:[{id, index, layout, master, elements}] } */
export async function pptxEvalDeck(bytes) {
  const opened = await openPptxDeck(bytes);
  const t = opened;   // openPptx 결과 — deck·archive
  const slides = t.deck.slides.map((s, index) => {
    const elements = []; for (const e of s.elements || []) elementView(e, elements);
    return { index, layout: cSldName(t.archive, s.layoutPath), master: cSldName(t.archive, s.masterPath), elements };
  });
  return { size: t.deck.size || null, slides };
}

/** 묶음을 빈 덱에 되살린다 → { rebuilt, frame, ex(예시 슬라이드 보기), example, blankSlides, replay } */
export async function replayPptxSkill(bytes, { root = path.resolve(here, '..'), deadline = Infinity } = {}) {
  const t0 = Date.now();
  const bundle = await readPptxSkill(bytes);
  const example = await bundle.example(1);
  const ex = await pptxExampleSlides(example);
  const frame = pptxFrame(ex, bundle.manifest.frame?.regions || null);
  const ops = pptxAnswerOps(frame);
  const blank = await blankPptx(root);
  const blankSlides = (await openPptxDeck(blank)).deck.slides.length;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-pptxeval-'));
  const was = agencySkillOn();
  setAgencySkill(true);   // 기관 서식 op 길(평가 작업자는 서버 설정을 읽지 않는 따로 된 프로세스) — 끝나면 되돌린다
  const store = new OfficeStore({ dir: tmp, mcp: NO_GENOFFICE });
  try {
    const meta = await store.create({ name: '서식 평가.pptx', bytes: blank, by: '서식 평가' });
    const attDir = path.join(tmp, meta.id, 'attachments');
    fs.mkdirSync(attDir, { recursive: true });
    fs.writeFileSync(path.join(attDir, `${SKILL_AID}.skill`), bytes);
    await store.update(meta.id, (m) => { m.attachments = [{ aid: SKILL_AID, name: '서식.skill', file: `${SKILL_AID}.skill`, size: bytes.length, by: '서식 평가' }]; return null; });
    const apply = (list) => store.withDryCopy(meta.id, list, ({ bytes: out }) => out);
    const calls = ops.map((o, i) => `ops[${i}] ${o.op}${o.from ? ` ${o.from}${o.to && o.to !== o.from ? '~' + o.to : ''}` : ''}`);
    const failed = []; let ok = ops; let rebuilt;
    try { rebuilt = await apply(ops); }
    catch (first) {
      ok = [];
      for (const [i, op] of ops.entries()) {
        if (Date.now() > deadline) throw Object.assign(new Error('평가 시간이 넘었습니다(하나씩 되살리는 중)'), { code: 'TIMEOUT' });
        try { await apply([...ok, op]); ok.push(op); } catch (e) { failed.push({ call: calls[i], error: clip(e?.message || e, 300), code: e?.code || null }); }
      }
      if (!failed.length) failed.push({ call: 'ops', error: clip(first?.message || first, 300), code: first?.code || null });
      rebuilt = ok.length ? await apply(ok) : blank;
    }
    return { rebuilt, frame, ex, example, blankSlides, sha: bundle.sha, replay: { calls, applied: ok.length, failed, ms: Date.now() - t0 } };
  } finally {
    setAgencySkill(was);
    await store.close().catch(() => {});
    try { removeTree(tmp); } catch { /* 서비스가 작업 폴더째 지운다 */ }
  }
}

// ───────── 견주기 ─────────
const elLabel = (e) => `${{ text: '글상자', shape: '도형', table: '표', picture: '그림', group: '묶음', chart: '차트', connector: '연결선' }[e.type] || e.type}${e.name ? ` ${clip(e.name, 20)}` : ''}`;
const box = (e) => `${cm(e.x)},${cm(e.y)} ${cm(e.cx)}×${cm(e.cy)}cm`;
const near = (a, b) => (a == null && b == null) || (a != null && b != null && Math.abs(a - b) <= Math.max(EMU_TOL, Math.abs(a) * 0.005));

/**
 * 예시 덱 보기 A · 되살린 덱 보기 B(빈 첫 장을 뺀 것) · 문서 틀(슬라이드 id = 예시 A 의 차례와 같은 durable id) → summary·regions·document·notes
 * 슬라이드는 차례로 맞춘다(되살리기가 영역 차례대로 넣는다) — 남는 장은 '예시에만'·'재현에만'
 */
export function comparePptxDecks(A, B, frame, { exIds = null, diffMax = DIFF_MAX } = {}) {
  const notes = [];
  if (frame?.basis === 'guess') notes.push('이 skill 은 학습 때 영역(frame)을 정하지 않아 서버가 어림한 영역으로 견줬다');
  const idx = new Map((exIds || []).map((id, i) => [id, i]));
  const regionsIn = Array.isArray(frame?.regions) && frame.regions.length ? frame.regions : [{ n: 1, name: '덱 전체', from: exIds?.[0], to: exIds?.at(-1) }];
  const regions = [];
  const items = Object.fromEntries(PPTX_EVAL_KINDS.map((k) => [k, { same: 0, diff: 0 }]));
  const diffCounts = Object.fromEntries(PPTX_EVAL_KINDS.map((k) => [k, 0]));
  const majorCounts = { ...diffCounts };
  let regionsMajorSame = 0;
  const sizeSame = near(A.size?.cx, B.size?.cx) && near(A.size?.cy, B.size?.cy);
  for (const [k, r] of regionsIn.entries()) {
    const head = { n: r.n ?? k + 1, name: r.name ?? '', from: r.from, to: r.to };
    const a0 = idx.has(r.from) ? idx.get(r.from) : (exIds ? null : 0), a1 = idx.has(r.to) ? idx.get(r.to) : (exIds ? null : A.slides.length - 1);
    if (a0 == null || a1 == null) { notes.push(`영역 ${head.n} 「${clip(head.name, 20)}」 의 범위 ${r.from}~${r.to} 가 예시 슬라이드가 아닙니다 — 견주지 않음`); regions.push({ ...head, verdict: 'skipped', page_parts: null, diffs: [] }); continue; }
    const diffs = []; const counts = Object.fromEntries(PPTX_EVAL_KINDS.map((x) => [x, 0])); const majors = { ...counts };
    const add = (kind, where, exv, rbv, note = '', minor = false) => {
      counts[kind]++; if (!minor) majors[kind]++;
      if (diffs.filter((d) => d.kind === kind).length >= diffMax) return;
      diffs.push({ kind, where, example: clip(exv, 40), rebuilt: clip(rbv, 40), ...(note ? { note } : {}), ...(minor ? { minor: true } : {}) });
    };
    if (k === 0 && !sizeSame) add('page_part', { example: 'deck', rebuilt: 'deck' }, `${cm(A.size?.cx)}×${cm(A.size?.cy)}cm`, `${cm(B.size?.cx)}×${cm(B.size?.cy)}cm`, '슬라이드 크기');
    for (let i = a0; i <= a1; i++) {
      const x = A.slides[i], y = B.slides[i];
      const sid = exIds?.[i] ?? `s${i + 1}`;
      if (!y) { add('text', { example: sid, rebuilt: null }, `슬라이드 ${i + 1}(요소 ${x.elements.length})`, '없음', '예시에만 있는 슬라이드'); continue; }
      const where = { example: sid, rebuilt: `${i + 1}번째 장` };
      if ((x.layout || '') !== (y.layout || '')) add('style', where, x.layout || '(이름 없음)', y.layout || '(이름 없음)', '슬라이드 레이아웃');
      if ((x.master || '') !== (y.master || '')) add('style', where, x.master || '(이름 없음)', y.master || '(이름 없음)', '슬라이드 마스터');
      const ex = x.elements, eb = y.elements;
      const n = Math.min(ex.length, eb.length);
      for (let q = 0; q < n; q++) {
        const e = ex[q], f = eb[q];
        const w = { example: `${sid}/${e.id}`, rebuilt: `${i + 1}번째 장/${f.id}` };
        if (e.type !== f.type) { add(e.type === 'picture' || f.type === 'picture' ? 'object' : 'shape', w, elLabel(e), elLabel(f), '요소 종류'); continue; }
        const posKind = e.type === 'picture' ? 'object' : 'shape';
        if (!near(e.x, f.x) || !near(e.y, f.y) || !near(e.cx, f.cx) || !near(e.cy, f.cy)) add(posKind, w, box(e), box(f), `${elLabel(e)} 자리·크기`);
        else if ((e.rot || 0) !== (f.rot || 0)) add(posKind, w, `${e.rot}°`, `${f.rot}°`, `${elLabel(e)} 회전`);
        if (e.type === 'table') {
          if (e.rows !== f.rows || e.cols !== f.cols) add('table', w, `${e.rows}×${e.cols}`, `${f.rows}×${f.cols}`, '표 행×열');
          const mx = e.merges.join(' · '), my = f.merges.join(' · ');
          if (mx !== my) add('table', w, mx || '(병합 없음)', my || '(병합 없음)', '칸 병합(r,c 행×열)');
          for (const key of [...new Set([...e.cells.keys(), ...f.cells.keys()])].sort()) {
            const s1 = e.cells.get(key) ?? '', s2 = f.cells.get(key) ?? '';
            if (s1 !== s2) add('table', { ...w, cell: key }, visible(s1) || '(빈 칸)', visible(s2) || '(빈 칸)', `칸 (${key}) 글`, norm(s1) === norm(s2));
          }
        } else if ((e.text ?? '') !== (f.text ?? '')) add('text', w, visible(e.text) || '(빈 글)', visible(f.text) || '(빈 글)', elLabel(e), norm(e.text) === norm(f.text));
      }
      for (const e of ex.slice(n)) add(e.type === 'picture' ? 'object' : 'shape', { example: `${sid}/${e.id}`, rebuilt: null }, elLabel(e), '없음', '예시에만 있는 요소');
      for (const f of eb.slice(n)) add(f.type === 'picture' ? 'object' : 'shape', { example: null, rebuilt: `${i + 1}번째 장/${f.id}` }, '없음', elLabel(f), '재현에만 있는 요소');
    }
    // 마지막 영역 뒤에 재현에만 있는 장
    if (k === regionsIn.length - 1) for (let i = A.slides.length; i < B.slides.length; i++) add('shape', { example: null, rebuilt: `${i + 1}번째 장` }, '없음', `슬라이드 ${i + 1}(요소 ${B.slides[i].elements.length})`, '재현에만 있는 슬라이드');
    const total = PPTX_EVAL_KINDS.reduce((s, x) => s + counts[x], 0);
    const majorTotal = PPTX_EVAL_KINDS.reduce((s, x) => s + majors[x], 0);
    for (const x of PPTX_EVAL_KINDS) { items[x][counts[x] ? 'diff' : 'same']++; diffCounts[x] += counts[x]; majorCounts[x] += majors[x]; }
    if (!majorTotal) regionsMajorSame++;
    const trunc = Object.fromEntries(PPTX_EVAL_KINDS.filter((x) => counts[x] > diffMax).map((x) => [x, counts[x] - diffMax]));
    regions.push({ ...head, verdict: total ? 'diff' : 'same', ...(total && !majorTotal ? { minor_only: true } : {}),
      rebuilt_range: B.slides[a0] ? { from: `${a0 + 1}번째 장`, to: `${Math.min(a1, B.slides.length - 1) + 1}번째 장` } : null,
      page_parts: k === 0 ? { example: { paper: `${cm(A.size?.cx)}×${cm(A.size?.cy)}cm` }, rebuilt: { paper: `${cm(B.size?.cx)}×${cm(B.size?.cy)}cm` }, same: sizeSame,
        ...(sizeSame ? {} : { example_label: { paper: `${cm(A.size?.cx)}×${cm(A.size?.cy)}cm` }, rebuilt_label: { paper: `${cm(B.size?.cx)}×${cm(B.size?.cy)}cm` } }) } : null,
      counts: Object.fromEntries(PPTX_EVAL_KINDS.filter((x) => counts[x]).map((x) => [x, counts[x]])),
      ...(Object.keys(trunc).length ? { truncated: trunc } : {}), diffs });
  }
  if (A.slides.length !== B.slides.length) notes.push(`슬라이드 수 ${A.slides.length}→${B.slides.length}(참고 — 판정 기준이 아니다)`);
  const regionsSame = regions.filter((g) => g.verdict === 'same').length;
  return {
    regions,
    document: {
      slides: { example: A.slides.length, rebuilt: B.slides.length },
      slide_size: { example: A.size || null, rebuilt: B.size || null, same: sizeSame },
      elements: { example: A.slides.reduce((s, x) => s + x.elements.length, 0), rebuilt: B.slides.reduce((s, x) => s + x.elements.length, 0) },
      codes: { example: {}, rebuilt: {}, diff: [], diff_label: [] },
      pages: { example: null, rebuilt: null },
    },
    summary: { regions: regions.length, regions_same: regionsSame, regions_same_but_minor: regionsMajorSame - regionsSame, regions_skipped: regions.filter((g) => g.verdict === 'skipped').length, items, diff_counts: diffCounts, major_counts: majorCounts },
    notes,
  };
}

/**
 * PPT skill 묶음(.skill) 하나를 AI 없이 잰다 → EvalResult(format:'pptx'). 실패해도 { engine:{ok:false, error} } 를 낸다(던지지 않는다) —
 * PPT 덱 묶음(electron-host/dist/pptx-transfer.cjs·blank.cjs)이 없는 서버도 같다
 */
export async function evaluatePptxSkillArchive(bytes, { timeoutMs = 10 * 60 * 1000, tree = null, keepRebuilt = false } = {}) {
  const t0 = Date.now();
  const result = {
    version: PPTX_EVAL_VERSION, format: 'pptx', fidelity: PPTX_EVAL_VERSION,
    skill: { name: '', sha256: sha256(bytes) },
    engine: { at: new Date(t0).toISOString(), ms: 0, ok: false, error: null },
    summary: null, regions: [], document: null, notes: [],
  };
  let timer;
  try {
    const work = (async () => {
      const got = await replayPptxSkill(bytes, { root: tree || path.resolve(here, '..'), deadline: t0 + timeoutMs });
      const A = await pptxEvalDeck(got.example);
      const Bfull = await pptxEvalDeck(got.rebuilt);
      const B = { ...Bfull, slides: Bfull.slides.slice(got.blankSlides) };
      return { got, cmp: comparePptxDecks(A, B, got.frame, { exIds: got.ex.slides.map((s) => s.id) }) };
    })();
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error(`평가가 ${Math.round(timeoutMs / 1000)}초 안에 끝나지 않았습니다`), { code: 'TIMEOUT' })), timeoutMs); });
    work.catch(() => {});
    const { got, cmp } = await Promise.race([work, timeout]);
    result.skill.name = await skillName(bytes);
    Object.assign(result, { summary: cmp.summary, regions: cmp.regions, document: cmp.document });
    result.notes.push(...cmp.notes);
    if (got.blankSlides) result.notes.push(`빈 덱의 첫 장 ${got.blankSlides}장은 견주지 않았다(새 덱의 빈 장 — 쓰는 AI 는 예시 답변 끝의 deleteSlide 로 지운다)`);
    if (got.replay.failed.length) result.notes.push(`예시 답변 op ${got.replay.failed.length}개가 거절됐습니다: ${got.replay.failed.slice(0, 3).map((f) => `${f.call} ${String(f.error || '').slice(0, 120)}`).join(' / ')}`);
    result.replay = got.replay;
    if (keepRebuilt) Object.defineProperty(result, '$rebuilt', { value: got.rebuilt, enumerable: false });
    result.engine.ok = true;
  } catch (e) {
    result.engine.error = `${e.code ? `${e.code}: ` : ''}${String(e.message || e).slice(0, 1500)}`;
  } finally {
    clearTimeout(timer);
    result.engine.ms = Date.now() - t0;
  }
  return result;
}

async function skillName(bytes) {
  try {
    const zip = await JSZip.loadAsync(bytes);
    const md = Object.keys(zip.files).find((n) => /(^|\/)SKILL\.md$/.test(n));
    return md ? clip(/^name:\s*(.+)$/mu.exec(await zip.file(md).async('string'))?.[1] || '', 80) : '';
  } catch { return ''; }
}
