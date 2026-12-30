// [hwpx-cowork] 2026-12-29 튜토리얼의 PPTX(office) 연습 문서 — 과정 「PPT 기관 서식 기능」(사용자 지시 '학습 지시부터 [반영]까지 따라 하는 과정').
//
// HWPX 연습 문서(server/tutorial.js·tutorial-advanced.js·tutorial-recovery.js — service.store)와 같은 뜻을 office 저장소(service.office.store,
// 문서 id 'o' + 16진 12자)에 준다. office 문서 id 로 service._tx·service.store 를 부르지 않는다 — tutorial.js·office.js 는 여기로 갈라지기만 한다.
//  1) 예시 답변(createOfficeExamples — server/office.js 가 쓴다): 연습 문서의 요청은 실행기·서버 AI·유료 API 어디로도 가지 않고 늘 준비된 답으로 끝난다
//     (AI 계약 — docs/TUTORIAL_MODULES.md). 단계 P1 = 학습(.skill 결과 첨부 + 내 skill 저장 + 이 문서의 기관 서식으로 지정), P2 = 작성(작업 PPTX 결과 첨부 + 제안 하나).
//     답은 앱에 실리는 예시 묶음 server/examples/tutorial-agency-pptx/(실제 AI 의 답 그대로)에서 읽는다
//  2) 연습 문서의 시작·진행·되돌리기·완료·버리기(createOfficeTutorials — server/tutorial.js 가 쓴다). 진행 값의 꼴·오류 코드는 tutorial-recovery.js 와 같다
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import JSZip from 'jszip';
import { ServiceError } from './service.js';
import { writeFileAtomic } from './store.js';
import { removeFile } from './fs-safe.js';   // rmSync 는 한글 경로에서 프로세스를 죽인다
import { EXAMPLE_AGENT, NO_EXAMPLE, stepId } from './tutorial-advanced.js';
import { ownsTutorial } from './tutorial-identity.js';
import { tutorialProgress, assertRevision } from './tutorial-recovery.js';
import { tutorialStepKey } from '../web/tutorial-step-id.js';
import { importSkillFile, skillMarkdown } from './chat-skills.js';
import { readPptxSkill, pptxAgencyInfo, pptxButtons } from './pptx-skill-format.js';

/** 연습 문서 원본(tutorialSourceId) → 예시 묶음 폴더와 단계(묶음의 요청 번호) */
export const OFFICE_TUTORIAL_SOURCES = Object.freeze({
  'agency-pptx': Object.freeze({ bundle: path.join('server', 'examples', 'tutorial-agency-pptx'), kind: 'pptx', steps: Object.freeze({ P1: Object.freeze({ rid: 1, run: 'learn' }), P2: Object.freeze({ rid: 2, run: 'write' }) }) }),
});
export const isOfficeId = (id) => /^o[0-9a-f]{12}$/.test(String(id || ''));
/** 요청을 예시 답변으로만 끝내는 문서인가(연습 중 + 완료해 문서함에 둔 연습 문서 — HWPX service._exampleDoc 과 같은 뜻) */
export const officeExampleDoc = (meta) => meta?.tutorialSession === true || meta?.tutorialOwnAi === true;

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const nowIso = () => new Date().toISOString();
const clone = (v) => structuredClone(v);
const fail = (code, message, status = 409, detail = undefined) => { throw new ServiceError(code, message, status, detail); };
const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
const live = (r) => ['pending', 'working', 'awaiting_answer'].includes(r?.status);

/** 예시 묶음 { source, dir, data(example.json), base(빈 문서 파일) } — 없으면 null */
export function loadOfficeExample(root, sourceId) {
  const source = Object.hasOwn(OFFICE_TUTORIAL_SOURCES, sourceId || '') ? OFFICE_TUTORIAL_SOURCES[sourceId] : null;
  if (!source) return null;
  const dir = path.join(root || process.cwd(), source.bundle);
  try { return { source, dir, data: JSON.parse(fs.readFileSync(path.join(dir, 'example.json'), 'utf8')), base: path.join(dir, `base.${source.kind}`) }; }
  catch (e) { console.error(`[튜토리얼 ${sourceId}] 예시 묶음을 읽지 못했습니다:`, e.message); return null; }
}
const bundleFile = (pack, sub, name) => fs.readFileSync(path.join(pack.dir, sub, path.basename(String(name))));

/** op·변경 줄 안의 묶음 첨부 번호(from) → 실제로 붙은 첨부 번호(to) */
function withAid(value, from, to) {
  const walk = (v, key = '') => {
    if (typeof v === 'string') {
      if ((key === 'attachment' || key === 'attachment_id') && v === from) return to;
      return v === `attachment:${from}` ? `attachment:${to}` : v;
    }
    if (Array.isArray(v)) return v.map((x) => walk(x, key));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
    return v;
  };
  return walk(value);
}

/** 문서 정보(GET /api/office/:id)에 싣는 튜토리얼 칸 — HWPX 문서 요약(service.js)과 같은 이름. tutorialOwnerKey 는 싣지 않는다 */
export function officeTutorialView(meta) {
  if (!meta?.tutorialId) return {};
  return {
    tutorialId: meta.tutorialId, tutorialSourceId: meta.tutorialSourceId || meta.tutorialId, tutorialSession: !!meta.tutorialSession, tutorialGuided: !!meta.tutorialGuided,
    tutorialCompletedAt: meta.tutorialCompletedAt || null, ...(officeExampleDoc(meta) ? { tutorialOwnAi: true } : {}),
    ...(typeof meta.tutorialTitle === 'string' ? { tutorialTitle: meta.tutorialTitle } : {}),
    ...(typeof meta.tutorialDescription === 'string' ? { tutorialDescription: meta.tutorialDescription } : {}),
    ...(Array.isArray(meta.tutorialModules) ? { tutorialModules: clone(meta.tutorialModules), tutorialDefinitionRevision: meta.tutorialDefinitionRevision || null } : {}),
  };
}

/** 연습 문서의 새 요청에 적는 칸 — 단계 표시는 알아볼 수 있는 꼴일 때만 */
export const officeExampleFields = (step) => ({ ownAi: true, example: true, route: 'example', ...(stepId(step) ? { tutorialStep: step } : {}) });

// ─────────────────────────────────────────────────────────────────── 예시 답변

const STOPPED = Symbol('취소·다시 요청·되돌리기로 멈춘 예시 답변');

/**
 * office 연습 문서의 '예시 답변' 실행기 → { start(id, r, user), resume(meta, user), busy() }.
 * 요청은 대기(pending) → 처리 중(working) → 완료(done). 기다리는 시간은 HWPX 예시 답변과 같은 config.tutorialExampleDelayMs(기본 3초, 시험은 0)
 */
export function createOfficeExamples(office) {
  const jobs = new Map();
  const attemptOf = (r) => Number(r?.attempt) || 1;
  const { store } = office;

  /** 요청을 예시 답변으로 처리하기 시작한다(응답을 붙잡지 않는다 — 화면은 실시간 알림으로 안다) */
  function start(id, r, user) {
    const key = `${id}/${r.rid}/${attemptOf(r)}`;
    if (jobs.has(key)) return jobs.get(key);
    const job = Promise.resolve().then(() => run(id, r.rid, attemptOf(r), user))
      .catch((e) => console.error(`[튜토리얼 예시 답변 ${id} #${r.rid}]`, e)).finally(() => jobs.delete(key));
    jobs.set(key, job);
    return job;
  }
  /** 서버를 다시 켜 멈춘 요청을 이어 끝낸다 — 연습 문서를 읽을 때마다 본다(도는 중이면 그대로) */
  function resume(meta, user) {
    if (!officeExampleDoc(meta)) return;
    for (const r of meta.requests || []) if (['pending', 'working'].includes(r.status) && r.by === user?.name) start(meta.id, r, user);
  }

  async function run(id, rid, attempt, user) {
    // 그새 취소·다시 요청·단계 되돌리기를 했으면 멈춘다(쓰기마다 문서 차례 안에서 다시 본다)
    const guard = (m) => {
      const r = (m.requests || []).find((x) => x.rid === rid);
      if (!r || attemptOf(r) !== attempt || !['pending', 'working'].includes(r.status)) throw STOPPED;
      return r;
    };
    const by = office.service.authorName(user, EXAMPLE_AGENT);
    const note = (status) => office._broadcast(id, { action: 'request', rid, status, by });
    const close = async (fields) => {
      await store.update(id, (m) => {
        const r = guard(m);
        Object.assign(r, { status: 'done', doneAt: nowIso(), handledBy: EXAMPLE_AGENT, ...fields });
        r.open = (m.proposals || []).filter((p) => p.rid === rid && p.status === 'pending').length;
        return null;
      });
      note(fields.status || 'done');
    };
    try {
      const total = Math.max(0, Number(office.cfg?.tutorialExampleDelayMs ?? 3000) || 0);
      const lead = Math.min(600, total / 4);
      await sleep(lead);
      const work = await store.update(id, (m) => {
        const r = guard(m);
        Object.assign(r, { status: 'working', handledBy: EXAMPLE_AGENT, claimedAt: nowIso() });
        return { step: r.tutorialStep || null, source: m.tutorialSourceId || m.tutorialId || null };
      });
      note('working');
      await sleep(total - lead);
      const pack = loadOfficeExample(office.cfg?.root, work.source);
      const step = pack && Object.hasOwn(pack.source.steps, work.step || '') ? pack.source.steps[work.step] : null;
      if (!step) { await close({ aiSummary: NO_EXAMPLE.summary }); return; }
      const ctx = { id, rid, attempt, user, by, guard, pack, step, answer: pack.data.requests.find((q) => q.rid === step.rid), stepName: work.step };
      await close(await (step.run === 'learn' ? learn(ctx) : write(ctx)));
    } catch (e) {
      if (e === STOPPED || e?.code === 'NOT_FOUND') return;   // 취소·되돌리기·버리기
      const message = `예시 답변을 넣지 못했습니다: ${String(e?.message || e).slice(0, 300)}`;
      if (!(e instanceof ServiceError)) console.error(`[튜토리얼 예시 답변 ${id} #${rid}]`, e);
      try { await close({ status: 'failed', error: message, aiSummary: message }); } catch (e2) { if (e2 !== STOPPED && e2?.code !== 'NOT_FOUND') throw e2; }
    }
  }

  /** 이 요청의 결과 첨부로 붙인다(result·rid — 실행기의 결과 파일과 같은 길). 다시 요청해도 같은 파일은 한 번만 */
  async function attachResult({ id, rid, attempt, by, guard }, { name, bytes, source, extra = null }) {
    const sha = sha256(bytes).slice(0, 32);
    const have = (store.peekMeta(id)?.attachments || []).find((a) => a.result && a.rid === rid && a.sha === sha);
    const aid = have?.aid || (await office._agentUploadSave({ doc: id, rid, name, bytes, by, attemptNo: attempt, sha, guard, source })).aid;
    if (extra) await store.update(id, (m) => { const a = (m.attachments || []).find((x) => x.aid === aid); if (a) Object.assign(a, extra); return null; });
    return aid;
  }

  /** P1 학습 — 준비된 .skill 을 내 skill 로 저장하고(같은 이름이 있으면 HWPX 학습처럼 「이름 (2)」) 결과 첨부로 붙여 이 문서의 기관 서식으로 지정한다 */
  async function learn(ctx) {
    const { id, rid, user, guard, pack, step, answer } = ctx;
    const { chat } = office;
    const file = pack.data.attachments.find((a) => a.result && a.rid === step.rid && a.kind === 'skill');
    const bytes = bundleFile(pack, 'attachments', file.file);
    const { fields } = await importSkillFile(file.name, bytes);
    const { manifest } = await readPptxSkill(bytes);
    await store.update(id, (m) => { guard(m); return null; });
    // 같은 요청을 다시 처리하면 그 요청이 만든 skill 을 그대로 쓴다(server/pptx-agency.js learnPptxSkill 과 같은 규칙)
    let skill = chat.requestOwnSkill(user, id, rid, fields.name, 'pptx')?.skill || null;
    if (!skill) {
      const free = chat.freeSkillName(user, fields.name, fields.command, 'pptx');
      const own = { ...fields, name: free.name, command: free.command };
      const same = own.name === fields.name && (own.command || null) === (fields.command || null);
      skill = chat.putSkillVersion(user, own, { newOnly: true, archive: same ? bytes : await renamedSkill(bytes, own), macros: pptxButtons(manifest), agency: pptxAgencyInfo(manifest),
        extra: { macrosOnly: manifest.macrosOnly, origin: { doc: String(id), rid, name: fields.name } } });
    }
    const { archive, skill: saved } = chat.skillWithArchive(user, skill.id);
    await attachResult(ctx, { name: saved.archive?.name || file.name, bytes: archive || bytes, source: `skill:${saved.id}:v${saved.version || 1}`, extra: { skillArchiveSha: saved.archive?.sha || sha256(archive || bytes) } });
    await chat.setDocAgencySkill(id, user, saved.id);
    return { aiSummary: saved.name === fields.name ? answer.aiSummary : `${answer.aiSummary} 내 skill 에 같은 이름이 있어 「${saved.name}」 이름으로 저장했습니다.`,
      agencySkill: { id: saved.id, name: saved.name, version: saved.version || 1 } };
  }

  /** P2 작성 — 작업 PPTX 를 결과 첨부로 붙이고 준비된 ops 를 제안 하나로 낸다(대기). 앞서 낸 대기 제안은 거둔다 */
  async function write(ctx) {
    const { id, rid, by, guard, pack, step, answer, stepName } = ctx;
    const made = pack.data.proposals.find((p) => p.rid === step.rid);
    const file = pack.data.attachments.find((a) => a.result && a.rid === step.rid);
    const aid = await attachResult(ctx, { name: file.name, bytes: bundleFile(pack, 'attachments', file.file), source: `tutorial:${stepName}` });
    const ops = withAid(made.ops, file.aid, aid);
    const baseSha = sha256(fs.readFileSync(pack.base));
    const out = await store.withDoc(id, async (m, io) => {
      const r = guard(m);
      const mine = new Set(m.requests.filter((q) => q.tutorialStep === stepName).map((q) => q.rid));
      const old = m.proposals.filter((p) => mine.has(p.rid) && p.status === 'pending');
      const drop = [];
      for (const p of old) {
        if (p.preview) drop.push(p.preview);
        p.status = 'rejected'; delete p.preview; (p.log ||= []).push({ at: nowIso(), by, action: 'reject', detail: '예시 답변을 다시 받아 앞 제안을 거둠' });
      }
      for (const q of m.requests) if (mine.has(q.rid)) q.open = m.proposals.filter((p) => p.rid === q.rid && p.status === 'pending').length;
      const clean = sha256(fs.readFileSync(io.work)) === baseSha;
      let pid = null;
      if (clean && made.preview) {
        // 빈 연습 문서 그대로면 묶음을 만들 때의 반영 뒤 사본을 쓴다 — GenOffice 로 다시 만들지 않아 바로 끝나고, [반영]한 결과도 만든 때와 같다
        pid = m.nextPid++;
        const name = `p${pid}.${pack.source.kind}`;
        const dir = path.join(store._docDir(id), 'preview');
        fs.mkdirSync(dir, { recursive: true });
        writeFileAtomic(path.join(dir, name), bundleFile(pack, 'preview', made.preview));
        m.proposals.push({ ...clone(made), pid, rid, by, at: nowIso(), ops, status: 'pending', baseVersion: m.version, preview: name,
          changes: withAid(made.changes || [], file.aid, aid), plan: (made.plan || []).map((s) => String(s).replace(`applyTemplate ${file.aid}(`, `applyTemplate ${aid}(`)),
          log: [{ at: nowIso(), by, action: 'propose' }] });
        r.proposals = [...new Set([...(r.proposals || []), pid])]; r.open = 1;
      }
      await io.save();
      for (const f of drop) { try { removeFile(path.join(store._docDir(id), 'preview', path.basename(f))); } catch { /* 남은 사본은 쓰이지 않는다 */ } }
      return { pid, clean, version: m.version, withdrawn: old.map((p) => p.pid), applied: m.proposals.some((p) => mine.has(p.rid) && p.status === 'applied') };
    });
    for (const pid of out.withdrawn) office._broadcast(id, { action: 'proposal', pid, status: 'rejected', version: out.version, rid, by });
    // 이미 반영한 발표자료 위에 같은 장을 또 넣지 않는다
    if (out.pid == null && out.applied) return { aiSummary: '이 예시는 이미 이 문서에 반영되어 있습니다. 제안을 되돌린 뒤 다시 요청하면 새 제안을 받습니다.' };
    let { pid } = out;
    if (pid == null) {   // 연습 문서를 고친 뒤 — 지금 문서에 맞춰 제안을 만든다(GenOffice)
      pid = (await store.propose(id, { tool: made.tool, ops, reason: made.reason || '', by, rid, guard })).pid;
      await store.update(id, (m) => { const r = guard(m); r.proposals = [...new Set([...(r.proposals || []), pid])]; return null; });
    }
    office._broadcast(id, { action: 'proposal', pid, status: 'pending', version: out.version, rid, by });
    return { aiSummary: answer.aiSummary };
  }

  return { start, resume, busy: () => jobs.size };
}

/** 이름·/명령을 바꾼 skill 묶음(SKILL.md 만 새로 — 나머지는 그대로) */
async function renamedSkill(bytes, fields) {
  const zip = await JSZip.loadAsync(bytes);
  const name = Object.keys(zip.files).find((n) => /(^|\/)SKILL\.md$/i.test(n)) || 'SKILL.md';
  zip.file(name, skillMarkdown(fields));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

// ─────────────────────────────────────────────────────────────────── 연습 문서(시작·진행·되돌리기·완료·버리기)

// 되돌릴 때 단계 직전의 값으로 바꾸는 칸. 판(version)은 내리지 않는다 — 열려 있는 편집기의 저장이 되돌린 문서를 덮지 않게(연 판과 견준다)
const RESTORE_FIELDS = ['title', 'name', 'summary', 'proposals', 'requests', 'attachments', 'memos'];
const COUNTERS = ['nextPid', 'nextRid', 'nextAid'];
const ASSET_DIRS = ['attachments', 'preview', 'snap'];
const SAFE_ID = /^[a-f0-9]{32}$/;
const SAFE_SHA = /^[a-f0-9]{64}$/;
const SAFE_ASSET = /^(attachments|preview|snap)\/[A-Za-z0-9_.-]+$/;

export function createOfficeTutorials({ service }) {
  const cache = new Map();
  const enabled = () => service.office?.enabled === true;
  const store = () => { if (!enabled()) fail('NO_TUTORIAL_SESSION', '진행 중인 튜토리얼을 찾을 수 없습니다', 404); return service.office.store; };

  // ── 목록(읽기 전용) — 튜토리얼 문서만. /api/me 마다 지나는 길이라 바뀌지 않은 meta.json 은 다시 해석하지 않는다 ──
  function views() {
    if (!enabled()) return [];
    const { dir } = service.office.store;
    let names = []; try { names = fs.readdirSync(dir).filter(isOfficeId); } catch { return []; }
    const out = []; const seen = new Set(names);
    for (const id of cache.keys()) if (!seen.has(id)) cache.delete(id);
    for (const id of names) {
      try {
        const file = path.join(dir, id, 'meta.json');
        const st = fs.statSync(file); const mark = `${st.mtimeMs}/${st.size}`;
        let hit = cache.get(id);
        if (hit?.mark !== mark) {
          const m = JSON.parse(fs.readFileSync(file, 'utf8'));
          hit = { mark, view: m.tutorialId ? Object.freeze({ id, kind: m.kind, title: m.title, updatedAt: m.updatedAt || m.createdAt, createdBy: m.createdBy, tutorialId: m.tutorialId, tutorialOwnerKey: m.tutorialOwnerKey,
            tutorialSession: !!m.tutorialSession, tutorialGuided: !!m.tutorialGuided, tutorialCompletedAt: m.tutorialCompletedAt || null }) : null };
          cache.set(id, hit);
        }
        if (hit.view) out.push(hit.view);
      } catch { /* 만드는 중이거나 깨진 폴더 */ }
    }
    return out;
  }
  const sessions = () => views().filter((m) => m.tutorialSession);
  const completed = () => views().filter((m) => !m.tutorialSession && m.tutorialCompletedAt);

  function own(user, meta) {
    if (!meta || !ownsTutorial(user, meta) || (!meta.tutorialSession && !meta.tutorialCompletedAt)) fail('NO_TUTORIAL_SESSION', '진행 중인 튜토리얼을 찾을 수 없습니다', 404);
    return meta;
  }
  /** 문서 차례 안에서 본인의 연습 문서를 다룬다. 없는 문서는 '없는 연습'으로 */
  async function withOwn(user, id, fn) {
    const s = store();
    try { return await s.withDoc(id, (meta, io) => fn(own(user, meta), io, s)); }
    catch (e) { if (e?.name === 'OfficeError' && ['NOT_FOUND', 'BAD_ID'].includes(e.code)) fail('NO_TUTORIAL_SESSION', '진행 중인 튜토리얼을 찾을 수 없습니다', 404); throw e; }
  }

  /** 새 연습 문서 → 문서 id. extra = server/tutorial.js 가 HWPX 연습 문서에 적는 것과 같은 tutorial* 칸 */
  async function start(user, item, extra) {
    const s = store(); const { office } = service;
    const pack = loadOfficeExample(office.cfg?.root, item.sourceId);
    if (!pack) fail('NO_TUTORIAL_DOC', '튜토리얼 원본을 읽지 못했습니다', 500);
    const safe = (v) => String(v).replace(/[\u0000-\u001f\\/:*?"<>|]/g, '_');
    const made = await s.create({ name: `${safe(item.title)}.${pack.source.kind}`, title: safe(`${item.title} — ${user.name}`), bytes: fs.readFileSync(item.file), by: user.name,
      extra: { ...extra, space: 'private', spaceOwner: user.name, folderId: null, createdBy: user.name, requests: [], nextRid: 1 } });
    // 배울 예시 PPTX(결과 파일이 아닌 첨부)를 미리 붙여 둔다
    try { for (const a of pack.data.attachments) if (!a.result) await office.addAttachment(user, made.id, { name: a.name, bytes: bundleFile(pack, 'attachments', a.file) }); }
    catch (e) { await s.remove(made.id).catch(() => {}); throw e; }
    return made.id;
  }

  /** 준비된 바이트로 연습 문서를 만든다(예시 묶음 없음 — 「PDF를 한글 문서·PPT로 바꾸기」의 변환 결과) → 문서 id */
  async function startFrom(user, { title, kind, bytes }, extra) {
    const safe = String(title).replace(/[\u0000-\u001f\\/:*?"<>|]/g, '_');
    const made = await store().create({ name: `${safe}.${kind}`, title: safe, bytes, by: user.name,
      extra: { ...extra, space: 'private', spaceOwner: user.name, folderId: null, createdBy: user.name, requests: [], nextRid: 1 } });
    return made.id;
  }
  /** 본인의 연습 문서 meta(진행 중·완료 — 읽기 전용) */
  const mine = (user, id) => own(user, store().peekMeta(id));

  const progress = (user, id) => tutorialProgress(own(user, store().peekMeta(id)));

  // ── 단계 복구 — 뜻·꼴·오류 코드는 tutorial-recovery.js 와 같다. 파일은 내용(sha256)마다 한 벌만 둔다(첨부가 단계마다 되풀이되지 않게) ──
  const recoveryDir = (s, id) => path.join(s._docDir(id), 'tutorial-recovery');
  const pointDir = (s, id, key) => { if (!SAFE_ID.test(String(key || ''))) fail('BAD_TUTORIAL_CHECKPOINT', '단계 복구 번호가 올바르지 않습니다', 400); return path.join(recoveryDir(s, id), key); };
  const blobFile = (s, id, sha) => path.join(recoveryDir(s, id), 'files', sha);

  function capture(s, meta, value, kind, user) {
    const checkpointId = crypto.randomBytes(16).toString('hex');
    const dir = pointDir(s, meta.id, checkpointId);
    fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(path.join(recoveryDir(s, meta.id), 'files'), { recursive: true });
    const keep = (file) => {
      const bytes = fs.readFileSync(file); const sha = sha256(bytes); const to = blobFile(s, meta.id, sha);
      if (!fs.existsSync(to) || fs.statSync(to).size !== bytes.length) writeFileAtomic(to, bytes);
      return sha;
    };
    const assets = [];
    for (const sub of ASSET_DIRS) {
      const from = path.join(s._docDir(meta.id), sub);
      if (!fs.existsSync(from)) continue;
      for (const name of fs.readdirSync(from)) {
        const file = path.join(from, name);
        if (name.includes('.tmp') || !fs.lstatSync(file).isFile()) continue;
        assets.push({ path: `${sub}/${name}`, sha256: keep(file) });
      }
    }
    // 첨부 메타만 남고 원본이 없는 상태를 정상 기준으로 고정하지 않는다
    for (const a of meta.attachments || []) if (!a.file || !assets.some((x) => x.path === `attachments/${path.basename(a.file)}`)) fail('TUTORIAL_CHECKPOINT_INCOMPLETE', '연습 첨부 원본이 없어 복구 기준을 만들 수 없습니다');
    let agencySkill = null; try { agencySkill = service.office.chat.docAgencySkill(meta.id, user)?.skill?.id || null; } catch { agencySkill = null; }
    const snapshot = { checkpointId, kind, at: nowIso(), version: meta.version, i: value.i, ctx: clone(value.ctx), sha256: keep(s._work(meta)), assets, agencySkill, meta: clone(meta) };
    writeFileAtomic(path.join(dir, 'snapshot.json'), JSON.stringify(snapshot));   // 마지막에 쓴다 — 중간에 실패한 폴더는 기준 목록에 오르지 않는다
    return snapshot;
  }

  function readPoint(s, meta, checkpointId) {
    const bad = (message) => fail('TUTORIAL_CHECKPOINT_CORRUPT', message);
    const file = path.join(pointDir(s, meta.id, checkpointId), 'snapshot.json');
    let value; try { value = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { bad('저장된 단계 복구 기준을 읽지 못했습니다'); }
    if (!value?.meta || !Array.isArray(value.assets) || value.meta.id !== meta.id || value.meta.tutorialOwnerKey !== meta.tutorialOwnerKey) bad('단계 복구 기준의 무결성을 확인하지 못했습니다');
    const blob = (sha) => {
      let bytes = null; try { if (SAFE_SHA.test(String(sha))) bytes = fs.readFileSync(blobFile(s, meta.id, sha)); } catch { bytes = null; }
      if (!bytes) bad('단계 복구에 필요한 파일이 없어 복구하지 않았습니다');
      if (sha256(bytes) !== sha) bad('단계 파일의 무결성을 확인하지 못했습니다');
      return bytes;
    };
    for (const a of value.assets) if (typeof a?.path !== 'string' || !SAFE_ASSET.test(a.path)) bad('단계 파일 경로가 올바르지 않습니다');
    return { value, bytes: blob(value.sha256), assets: value.assets.map((a) => ({ ...a, data: blob(a.sha256) })) };
  }

  function saveProgress(user, id, input) {
    return withOwn(user, id, async (meta, io, s) => {
      if (!meta.tutorialSession) fail('TUTORIAL_SAVED', '이미 완료한 튜토리얼입니다');
      assertRevision(meta, input.revision, { optional: true });
      const step = tutorialStepKey(input.ctx.currentStepId);
      const points = meta.tutorialCheckpoints || (meta.tutorialCheckpoints = []);
      let point = step ? points.find((x) => x.stepId === step) : points.find((x) => x.i === input.i);
      if (!point) {
        const got = capture(s, meta, input, 'step', user);
        point = { checkpointId: got.checkpointId, i: input.i, stepId: step, at: got.at, version: got.version, resumable: !(meta.requests || []).some(live) };
        points.push(point);
      }
      meta.tutorialProgress = { docId: meta.id, i: input.i, ctx: clone(input.ctx), revision: (meta.tutorialProgress?.revision || 0) + 1, checkpointId: point.checkpointId };
      meta.updatedAt = nowIso();
      await io.save({ quiet: true });   // 진행 기록은 문서 내용이 아니다 — 열린 화면에 '문서가 바뀜'을 알리지 않는다
      return { saved: true, ...tutorialProgress(meta) };
    });
  }

  async function restore(user, id, input) {
    const { office } = service;
    let agencySkill;
    const out = await withOwn(user, id, async (meta, io, s) => {
      if (!meta.tutorialSession || meta.tutorialCompletedAt) fail('TUTORIAL_SAVED', '문서함에 저장한 완료본은 단계 복구 대상이 아닙니다');
      if (!input || typeof input.operationId !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(input.operationId)) fail('BAD_TUTORIAL_OPERATION', '단계 복구 작업 번호가 올바르지 않습니다', 400);
      const fingerprint = sha256(JSON.stringify({ checkpointId: input.checkpointId ?? null, i: input.i ?? null, revision: input.revision }));
      const existing = (meta.tutorialRestores || []).find((x) => x.operationId === input.operationId);
      if (existing) {
        if (existing.fingerprint !== fingerprint) fail('TUTORIAL_OPERATION_CHANGED', '같은 복구 작업 번호에 다른 내용이 전달되었습니다');
        return { ...tutorialProgress(meta), version: meta.version, restored: true, duplicate: true };
      }
      assertRevision(meta, input.revision);
      const points = meta.tutorialCheckpoints || [];
      let selected = input.checkpointId ? points.find((x) => x.checkpointId === input.checkpointId) : points.find((x) => x.i === (input.i ?? meta.tutorialProgress?.i ?? 0));
      if (!selected) fail('NO_TUTORIAL_CHECKPOINT', '아직 저장되지 않은 단계는 다시 실행할 수 없습니다', 404);
      if (input.i != null && input.i !== selected.i) fail('BAD_TUTORIAL_CHECKPOINT', '단계와 복구 기준이 다릅니다', 400);
      let recoveryFallback = null;
      if (selected.resumable === false) {   // 예시 답변을 기다리던 중의 단계는 요청 전 단계로
        const requestedI = selected.i;
        selected = points.slice(0, points.indexOf(selected)).findLast((x) => x.resumable !== false);
        if (!selected) fail('TUTORIAL_BUSY', '이 단계의 작업 전 복구 기준이 없습니다. 작업을 마친 뒤 다시 실행해 주세요');
        recoveryFallback = { requestedI, reason: 'AI_IN_FLIGHT' };
      }
      const { value: point, bytes, assets } = readPoint(s, meta, selected.checkpointId);
      const archive = capture(s, meta, tutorialProgress(meta), 'before-restore', user);   // 지금 상태도 남긴다

      const from = meta.version; const version = from + 1; const next = clone(meta);
      for (const key of RESTORE_FIELDS) { if (Object.hasOwn(point.meta, key)) next[key] = clone(point.meta[key]); else delete next[key]; }
      for (const key of COUNTERS) { const n = Math.max(Number(meta[key]) || 0, Number(point.meta[key]) || 0); if (n) next[key] = n; }   // 번호는 되돌리지 않는다(새 요청·제안·첨부가 옛것과 겹치지 않게)
      for (const r of next.requests || []) { const now = (meta.requests || []).find((x) => x.rid === r.rid); if (now) r.attempt = Math.max(Number(r.attempt) || 1, Number(now.attempt) || 1); delete r.claim; }
      // 되돌린 문서는 그 단계의 파일 그대로다 — 그때 만든 대기 제안은 새 판에서도 준비된 사본을 쓴다
      for (const p of next.proposals || []) if (p.status === 'pending' && p.baseVersion === point.meta.version) p.baseVersion = version;
      next.version = version;
      next.steps = [...clone(point.meta.steps || []), { v: version, at: nowIso(), snap: path.basename(s._snap(meta, from)), kind: 'restore', by: user.name }];
      next.tutorialProgress = { docId: meta.id, i: point.i, ctx: clone(point.ctx), revision: (meta.tutorialProgress?.revision || 0) + 1, checkpointId: selected.checkpointId };
      next.tutorialCheckpoints = points.slice(0, points.indexOf(selected) + 1).map(clone);
      next.tutorialRestoreVersion = version;
      const record = { operationId: input.operationId, fingerprint, checkpointId: selected.checkpointId, archiveId: archive.checkpointId, at: nowIso(), version };
      (next.tutorialRestores ||= []).push(record);
      (next.log ||= []).push({ at: record.at, by: user.name, action: 'tutorial.restore', detail: `안내 ${point.i + 1}단계 다시 실행 (${archive.checkpointId})` });

      const docDir = s._docDir(meta.id); const opDir = pointDir(s, meta.id, archive.checkpointId);
      const snapOf = (v) => s._snap(meta, v);
      const writes = assets.map((a) => ({ file: path.join(docDir, a.path), data: a.data }));
      writes.push({ file: snapOf(from), data: fs.readFileSync(io.work) });   // 판을 올리기 직전 사본(저장소의 다른 단계와 같게)
      if (point.meta.version !== from && !assets.some((a) => a.path === `snap/${path.basename(snapOf(point.meta.version))}`)) writes.push({ file: snapOf(point.meta.version), data: bytes });
      writes.push({ file: io.work, data: bytes });
      const done = [];
      writeFileAtomic(path.join(opDir, 'restore-prepared.json'), JSON.stringify(record));
      try {
        for (const w of writes) {
          const before = fs.existsSync(w.file) ? fs.readFileSync(w.file) : null;
          if (before && before.equals(w.data)) continue;
          fs.mkdirSync(path.dirname(w.file), { recursive: true });
          done.push({ file: w.file, before });
          writeFileAtomic(w.file, w.data);
        }
        await s._save(next);
      } catch (e) {
        const rollbackFailures = [];
        for (const w of done.reverse()) { if (w.before == null) continue; try { writeFileAtomic(w.file, w.before); } catch { rollbackFailures.push(path.basename(w.file)); } }
        try { writeFileAtomic(path.join(opDir, 'restore-failed.json'), JSON.stringify({ ...record, committed: false, rollbackFailures, code: e.code || 'IO_ERROR', at: nowIso() })); } catch { /* 준비 기록과 사본은 남아 있다 */ }
        fail('TUTORIAL_RESTORE_IO', '단계 복구를 저장하지 못했습니다. 복구 전 사본을 보존했습니다', 500, { archiveId: archive.checkpointId, committed: false, recoveryRequired: rollbackFailures.length > 0 });
      }
      agencySkill = point.agencySkill || null;
      return { ...tutorialProgress(next), version, restored: true, ...(recoveryFallback ? { recoveryFallback } : {}) };
    });
    // 문서의 기관 서식 지정(대화 설정 파일에 있다)도 그 단계의 것으로 — 저장한 내 skill 은 남는다. 그새 지운 skill 이면 지정 없음
    if (agencySkill !== undefined) {
      try { await office.chat.setDocAgencySkill(id, user, agencySkill); } catch { try { await office.chat.setDocAgencySkill(id, user, null); } catch { /* 지정은 다음 학습이 새로 한다 */ } }
      office._broadcast(id, { action: 'saved', version: out.version, tutorialRestored: true, by: user.name });
    }
    return out;
  }

  /** 완료 — 보통 문서로 개인 문서함에 나타난다 → 완료한 문서의 { id, tutorialId, tutorialCompletedAt } */
  async function complete(user, id) {
    const meta = await withOwn(user, id, async (m, io) => {
      if (m.tutorialSession) {
        if ((m.requests || []).some(live)) fail('TUTORIAL_BUSY', '진행 중인 AI 요청이 끝난 뒤 완료해 주세요');
        m.tutorialCompletedAt ||= nowIso();
        m.space = 'private'; m.spaceOwner = user.name; m.folderId = null; delete m.access;
        (m.log ||= []).push({ at: m.tutorialCompletedAt, by: user.name, action: 'tutorial', detail: '튜토리얼 완료·개인 문서함에 저장' });
        m.tutorialSession = false;
        await io.save();
      }
      return { id: m.id, tutorialId: m.tutorialId, tutorialCompletedAt: m.tutorialCompletedAt };
    });
    service.office._broadcast(id, { action: 'meta', by: user.name });
    return meta;
  }

  async function discard(user, id) {
    await withOwn(user, id, (m) => {
      if (!m.tutorialSession) fail('TUTORIAL_SAVED', '완료한 튜토리얼은 문서함에서 관리해 주세요');
      if ((m.requests || []).some((r) => r.status === 'working')) fail('TUTORIAL_BUSY', 'AI 요청이 끝난 뒤 종료해 주세요');
    });
    await service.office.remove(user, id);
    cache.delete(id);
    return { discarded: true };
  }

  return { enabled, sessions, completed, start, startFrom, mine, progress, saveProgress, restore, complete, discard };
}
