// 튜토리얼 6(AI 활용 심화 — docs/TUTORIAL_AI_ADVANCED_PLAN_2026-11-04.md §8): 2026-11-04 부터 개인 AI 연결 없이 늘 미리 준비한
// 예시 답변(tutorial/ai-advanced-answers.json)으로 진행한다. 예시 답변은 단계(A1~C5)마다 MCP v3 도구 호출 목록(read·edit·read_skill_resource —
// 2026-12-03 MCP 를 v3 하나로 하며 예전 연결의 propose_*·add_memo·read_attachment 호출을 옮겼다)이며, 화면의 작업(S1~S5,
// web/tutorial-advanced-tasks.js)은 그 단계 몇 개를 이어 붙인 것이다(presets — calls 번호는 호출 차례 그대로).
// '예시 답변' 실행기(가짜 서버 AI)가 그 호출을 API 실행기와 같은 MCP v3 도구(openServiceApiTools — 도구 범위 core)로 다시 낸다 — 유료 호출 없음.
// 학습자가 앞 단계 제안을 반영해 문단 주소가 밀려도 맞도록, 호출 인자의 '@…' 자리는 지금 문서에서 글·캡션으로 다시 찾는다
// (빈 문단은 '@after:k>>…' — 글이 있는 앞 문단에서 k 번째 뒤).
// 2026-11-12(사용자 지시): 모든 튜토리얼의 AI 요청을 예시 답변으로 처리한다. 단계 번호를 보내지 않는 연습(결과보고서 — 학습자가 도구 막대·메모
// 답글로 직접 요청한다)은 연습 문서별 답변 파일(SOURCE_ANSWERS)의 when 조건으로 요청에 맞는 답을 고르고, 맞는 답이 없으면 문서를 고치지
// 않는 안내 답(NO_EXAMPLE)으로 끝낸다 — 대기열에 남아 완료를 막지 않게.
import fs from 'node:fs';
import path from 'node:path';
import { TUTORIAL_AI_TASKS } from '../web/tutorial-advanced-tasks.js';
import { agencySkillOn } from './agency-flag.js';

export const ADVANCED_ID = 'ai-advanced';
export const EXAMPLE_AGENT = '예시 답변';
export const ANSWERS_FILE = path.join('tutorial', 'ai-advanced-answers.json');
/** 연습 문서(tutorialSourceId)별 예시 답변 파일 — 답마다 when(요청과 맞추는 조건)이 있다 */
// 2026-12-15 'example-doc'(튜토리얼 「예시 문서 작성」 — 빈 문서에 지시 하나 → 5쪽 예시 논문, web/tutorial-modules/example-doc.js)
// 2026-12-15 'agency-skill'(튜토리얼 「기관 서식 기능」 — 누리집 서식을 skill 로 배우고(G1) 그 서식으로 문서 쓰기(G2), web/tutorial-modules/agency-skill.js)
export const SOURCE_ANSWERS = Object.freeze({ report: path.join('tutorial', 'report-answers.json'), 'example-doc': path.join('tutorial', 'example-doc-answers.json'),
  'agency-skill': path.join('tutorial', 'agency-skill-answers.json') });
/** 준비된 답이 없는 요청 — 문서를 고치지 않고 안내만 남긴다 */
export const NO_EXAMPLE = Object.freeze({
  summary: '튜토리얼의 AI 답변은 미리 준비한 예시입니다. 이 요청에 맞는 예시는 준비되어 있지 않아 문서를 고치지 않았습니다. 실제 AI 작업은 내 문서에서 내 AI 연결로 해 보세요.',
  instructionSummary: '', calls: [], none: true,
});

const caches = new Map();
function loadFile(root, rel, label) {
  const file = path.join(root || process.cwd(), rel);
  let st = null; try { st = fs.statSync(file); } catch { return { steps: {} }; }
  const hit = caches.get(file);
  if (hit && hit.mtime === st.mtimeMs) return hit.value;
  let value = { steps: {} };
  try { value = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { console.error(`[${label}] 예시 답변을 읽지 못했습니다:`, e.message); }
  caches.set(file, { mtime: st.mtimeMs, value });
  return value;
}
/** 예시 답변 { steps: { A1: { summary, instructionSummary, calls: [{ name:'read'|'edit'|'read_skill_resource', args }] } } } — 파일이 바뀌면 다시 읽는다 */
export function loadAnswers(root) { return loadFile(root, ANSWERS_FILE, '튜토리얼 6'); }
/** 연습 문서별 예시 답변(SOURCE_ANSWERS) — 없으면 { steps: {} } */
export function loadSourceAnswers(root, sourceId) {
  const rel = Object.hasOwn(SOURCE_ANSWERS, sourceId || '') ? SOURCE_ANSWERS[sourceId] : null;
  return rel ? loadFile(root, rel, `튜토리얼 ${sourceId}`) : { steps: {} };
}

/**
 * when 조건 하나라도 맞으면 참. 조건 { followUp: true|false(메모 답글로 맡긴 요청인가), instruction: '글'(지시에 든 글), target: '글'(고른 글에 든 글) } —
 * 적은 항목이 모두 맞아야 한다. 글은 띄어쓰기를 무시하고 견준다
 */
export function whenMatches(when, r) {
  const conds = (Array.isArray(when) ? when : when ? [when] : []).filter((c) => c && typeof c === 'object' && Object.keys(c).length);
  return conds.some((c) => (c.followUp === undefined || !!r?.followUp === !!c.followUp)
    && (c.instruction === undefined || tight(r?.instruction).includes(tight(c.instruction)))
    && (c.target === undefined || tight(r?.target?.text).includes(tight(c.target))));
}
/** 단계 번호 없이 맡긴 요청에 맞는 그 연습 문서의 예시 답변 { step, summary, instructionSummary, calls } | null(파일 차례대로 처음 맞는 답) */
export function matchAnswer(root, sourceId, r) {
  for (const [step, a] of Object.entries(loadSourceAnswers(root, sourceId).steps || {})) if (whenMatches(a.when, r)) return { ...a, step };
  return null;
}

/** 단계 번호(A1~C5 꼴) — 요청 본문의 tutorialStep 검사 */
export const stepId = (v) => (typeof v === 'string' && /^[A-Z][0-9]{1,2}$/.test(v) ? v : null);

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const tight = (s) => String(s ?? '').replace(/\s+/g, '');

/**
 * 인자 안의 '@종류:값' 을 지금 문서의 주소로: @para:글(그 글이 든 첫 문단) · @table:캡션(표 열쇠) · @tablepara:캡션(표가 든 문단)
 * · @cell:캡션|행|열(그 칸의 첫 문단) · @figure:캡션(그림 주소) · @figpara:캡션(그림이 든 문단)
 * · @attach:이름(그 이름이 든 첨부의 aid — 2026-11-12 엑셀 읽기·.skill 읽기 호출) · @attachlast:이름(그 이름이 든 가장 나중 첨부 — 2026-12-15 skill 을
 *   고치면 같은 이름의 .skill 첨부가 판마다 붙는다: 마지막 판). 못 찾으면 null(그 호출은 건너뛴다)
 */
export function resolveAnchors(doc, figures, value, attachments = []) {
  const paras = doc.paragraphs({ view: 'final', nested: true });
  const tables = doc.tables();
  const table = (cap) => tables.find((t) => clean(t.caption?.text).includes(clean(cap)));
  const figure = (cap) => figures.find((f) => clean(f.caption).includes(clean(cap)));
  const one = (s) => {
    const m = /^@(para|table|tablepara|cell|figure|figpara|after|attach|attachlast):(.*)$/s.exec(s);
    if (!m) return s;
    const [, kind, arg] = m;
    // @after:k>>자리표시 — 그 문단에서 k 번째 뒤 본문 문단(글이 없는 빈 문단 자리)
    if (kind === 'after') {
      const a = /^(\d+)>>(.*)$/s.exec(arg); const base = a ? one(a[2]) : null;
      const b = base ? /^s(\d+)\/p(\d+)$/.exec(base) : null;
      return b ? `s${b[1]}/p${Number(b[2]) + Number(a[1])}` : null;
    }
    // 글 조각은 띄어쓰기를 무시하고도 찾는다 — 앞 단계(오탈자·띄어쓰기 고침)를 반영하면 '입학년도가' → '입학 연도가' 처럼 바뀐다
    if (kind === 'para') { const p = paras.find((x) => clean(x.text).includes(clean(arg))) || paras.find((x) => tight(x.text).includes(tight(arg))); return p ? p.ref : null; }
    if (kind === 'attach') {
      const name = (a) => String(a?.name || '').toLowerCase(); const want = arg.toLowerCase();
      return (attachments.find((a) => name(a) === want) || attachments.find((a) => name(a).includes(want)))?.aid ?? null;
    }
    if (kind === 'attachlast') { const want = arg.toLowerCase(); return [...attachments].reverse().find((a) => String(a?.name || '').toLowerCase().includes(want))?.aid ?? null; }
    if (kind === 'table') return table(arg)?.key ?? null;
    if (kind === 'tablepara') return table(arg)?.ref ?? null;
    if (kind === 'cell') {
      const [cap, row, col] = arg.split('|'); const t = table(cap);
      const c = t?.cells.find((x) => x.row === Number(row) && x.col === Number(col));
      return c?.refs?.[0] ?? null;
    }
    if (kind === 'figure') return figure(arg)?.figure ?? null;
    return figure(arg)?.ref ?? null;
  };
  let missing = false;
  const walk = (v) => {
    if (typeof v === 'string') { const r = one(v); if (r == null) missing = true; return r; }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  const out = walk(value);
  return missing ? null : out;
}

/** edit 호출은 op 마다 자리를 찾는다 — 못 찾은 op 만 뺀다(예전 propose_changes 의 항목별 찾기와 같다) */
function resolveCall(doc, figures, call, attachments = []) {
  if (call.name === 'edit' && Array.isArray(call.args?.ops)) {
    // 표 꼴(look)은 기관 서식 기능(config.experiments.agencySkill)이 켜진 서버만 받는다 — 꺼진 서버(Pages 등)에서는 look 을 빼고 기본 표로 넣는다
    // (2026-12-15 「예시 문서 작성」의 예시 답이 실제 AI 의 look 표를 그대로 쓴다; 빼지 않으면 한 호출이 통째로 거절된다)
    const source = agencySkillOn() ? call.args.ops : call.args.ops.map((op) => (op?.op === 'table' && op.look ? (({ look, ...rest }) => rest)(op) : op));
    const resolved = source.map((op) => resolveAnchors(doc, figures, op, attachments)).filter(Boolean);
    // 숫자 표기 예시는 B1·B4가 겹친다. 해당 칸 전체가 이미 원하는 값이면 다시 제안하지 않는다.
    // 다른 값으로 고친 칸은 건너뛰지 않아 기존 충돌 안내를 유지한다.
    const text = new Map(doc.paragraphs({ view: 'final', nested: true }).map(p => [p.ref, doc.text(p.ref, 'final')]));
    let dropped = call.args.ops.length - resolved.length;
    let alreadyApplied = 0;
    const ops = call.skipIfApplied ? resolved.filter(op => {
      if (op.op !== 'replace' || typeof op.with !== 'string') return true;
      const current = text.get(op.at)?.trim();
      if (current === op.with.trim()) { alreadyApplied++; return false; }
      if (current !== String(op.find ?? '').trim()) { dropped++; return false; }
      return true;
    }) : resolved;
    const rest = resolveAnchors(doc, figures, { ...call.args, ops: [] }, attachments);
    return (ops.length || alreadyApplied) && rest ? { name: call.name, args: { ...rest, ops }, dropped, alreadyApplied } : null;
  }
  const args = resolveAnchors(doc, figures, call.args || {}, attachments);
  return args ? { name: call.name, args, dropped: 0 } : null;
}

/** 작업(S1~S5·R1·X1·K1)이나 예전 단계(A1~C5)의 예시 답변 { summary, instructionSummary, calls } — 작업은 presets 단계를 이어 붙이고
 *  preCalls(첨부·스킬 읽기)를 앞에 둔다. 없으면 null */
export function answerFor(root, step) {
  // 두 방식은 같은 답을 사용한다. 연습 문서의 @문구는 기존 실행기가 현재 주소로 다시 찾는다.
  if (step === 'M1' || step === 'M2') {
    const pack = loadFile(root, 'tutorial/motion-answers.json', '반영 효과');
    if (!pack.steps?.motion || !pack.insertAfter?.[step]) return null;
    // 두 회차의 같은 글을 바로 이웃에 두면 수정본에서 새로 넣은 문단을 구별할 수 없다.
    const answer = structuredClone(pack.steps.motion);
    const anchor = pack.insertAfter[step];
    for (const call of answer.calls) {
      if (call.name !== 'edit') continue;
      for (const op of call.args.ops || []) {
        if (op.op === 'insert') op.after = anchor;
        if (op.op === 'format' || op.op === 'replace') op.at = anchor;
      }
    }
    return answer;
  }
  const steps = loadAnswers(root).steps || {};
  if (steps[step]) return steps[step];
  const task = TUTORIAL_AI_TASKS.find((t) => t.id === step);
  const parts = (task?.presets || []).map((p) => {
    const a = steps[p.step]; if (!a) return null;
    return { ...a, calls: p.calls ? p.calls.map((k) => a.calls?.[k]).filter(Boolean) : (a.calls || []) };
  });
  if (!parts.length || parts.some((a) => !a)) return null;
  return { summary: task.summary || parts.map((a) => a.summary).filter(Boolean).join(' '), instructionSummary: task.title, calls: [...(task.preCalls || []), ...parts.flatMap((a) => a.calls)] };
}

/**
 * 이 요청의 예시 답변: 단계 번호(tutorialStep — 튜토리얼 6·AI로 보고서 만들기)의 답 → 연습 문서별 답 가운데 when 이 맞는 답 → NO_EXAMPLE.
 * r 대신 단계 글을 주면(예전 호출) 그 단계의 답만 본다(없으면 null)
 */
export function exampleAnswer(service, docId, r) {
  const root = service.cfg?.root;
  if (typeof r === 'string' || r == null) return r ? answerFor(root, r) : null;
  const byStep = r.tutorialStep ? answerFor(root, r.tutorialStep) : null;
  if (byStep) return byStep;
  let sourceId = null;
  try { const m = docId ? service._meta(docId) : null; sourceId = m?.tutorialSourceId || m?.tutorialId || null; } catch { sourceId = null; }
  // 연습 문서별 답 파일에 그 단계 번호의 답이 있으면 지시 글과 상관없이 그 답(튜토리얼 화면이 보낸 요청 — 학습자가 지시를 고쳐 써도 같은 예시)
  const own = r.tutorialStep ? loadSourceAnswers(root, sourceId).steps?.[r.tutorialStep] : null;
  if (own) return { ...own, step: r.tutorialStep };
  return matchAnswer(root, sourceId, r) || NO_EXAMPLE;
}

/**
 * '예시 답변' 실행기 — 서비스의 서버 AI 자리에 넣는다(_runAiRecorded 가 MCP v3 도구(openServiceApiTools)를 열어 run 에 준다 — runKind 'example').
 * 도구로 낸 제안·메모는 그때 저장되고, run 은 요약만 돌려준다(요청 완료는 서비스가 한다). r = 요청(단계 글이면 그 단계의 답만 — 없으면 null)
 */
export function exampleAi(service, docId, r) {
  const answer = exampleAnswer(service, docId, r);
  if (!answer) return null;
  return {
    agentName: EXAMPLE_AGENT, enabled: true, supportsTools: true, mock: true, runKind: 'example', cfg: {},
    async run(input, { toolContext } = {}) {
      if (!toolContext) throw new Error('예시 답변을 넣을 도구 연결이 없습니다');
      // 실제 AI 와 주고받는 느낌이 나게 잠깐 기다린다(기본 3초 — 시험은 cfg.tutorialExampleDelayMs: 0)
      const wait = Number(service.cfg?.tutorialExampleDelayMs ?? 3000);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      let skipped = 0;
      for (const call of answer.calls || []) {
        // 2026-12-15 { name:'result_file', file, file_name } = 실제 AI 가 웹에서 받아 이 요청의 결과 첨부로 올린 파일(save_result_file {url}) — 튜토리얼은 웹에 닿지 않고
        // 저장소에 둔 사본(tutorial/…)을 같은 길(요청 결과 첨부 — service.addRequestFile)로 올린다. 뒤 호출은 '@attach:이름' 으로 그 첨부를 찾는다
        if (call.name === 'result_file') {
          try {
            const rel = String(call.file || '');
            const file = path.resolve(service.cfg?.root || process.cwd(), rel);
            if (!rel.startsWith('tutorial/') || !fs.existsSync(file)) throw new Error(`예시 파일이 없습니다: ${rel}`);
            await toolContext.saveFile({ name: call.file_name || path.basename(file), bytes: fs.readFileSync(file), sourceFileId: `tutorial:${rel}` });
          } catch (e) { console.error('[튜토리얼] 예시 첨부를 올리지 못했습니다:', e.message); skipped++; }
          continue;
        }
        // 문서가 바뀌었을 수 있다 — 호출마다 지금 문서로 자리를 다시 찾는다
        const doc = await service.store.doc(docId);
        const figures = await service.listFigures(docId);
        let attachments = []; try { attachments = service._meta(docId).attachments || []; } catch { /* 첨부 없음 */ }
        const ready = resolveCall(doc, figures, call, attachments);
        if (!ready) { skipped++; continue; }
        skipped += ready.dropped;
        if (ready.alreadyApplied && !ready.args.ops?.length) continue;
        const res = await toolContext.call(ready.name, ready.args);
        // edit 영수증의 failed(꼴·자리·겹침)는 그 호출을 넣지 못한 것 — 한 호출은 다 저장되거나 하나도 저장되지 않는다(server/mcp2/service.js agentEdit)
        if (res?.isError) skipped++;
        else if (ready.name === 'edit') { try { const r = JSON.parse(res.content?.[0]?.text || '{}'); if (r.failed?.length) skipped += r.failed.length; } catch { /* 영수증 꼴이 아니면 넘어간다 */ } }
      }
      const note = skipped ? ' 문서가 바뀌어 예시의 일부를 넣지 못했습니다.' : '';
      return { proposals: [], alternatives: [], comments: [], inserts: [], formats: [], tables: [],
        summary: `${answer.summary || '준비된 예시 답변입니다.'}${note}`, instructionSummary: answer.instructionSummary || '', usage: null, model: EXAMPLE_AGENT,
        // 준비된 답이 없는 요청은 문서를 고치지 않은 이유를 남겨 완료한다(서비스가 결과 없는 완료를 실패로 보지 않게)
        ...(answer.none ? { noChangesReason: answer.summary } : {}) };
    },
  };
}
