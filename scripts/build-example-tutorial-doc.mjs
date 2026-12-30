// [hwpx-cowork] 2026-12-15 기본 포함 문서 묶음 만들기(사용자 지시 — 개인용 앱·Pages 문서함에 처음부터, 예시 답변을 받은 뒤 반영 직전 상태)
//   '[튜토리얼] 예시 문서 작성'  → server/examples/tutorial-example-doc/
//   '[튜토리얼] 기관서식기능'    → server/examples/tutorial-agency-skill/ (기관 서식 학습 요청 + 그 서식으로 쓴 요청 — 지시는 원래 요청 그대로, 사용자 허락)
//   '[예시] HWPX Cowork 소개 논문' → server/examples/example-cowork-paper/ (2026-12-21 — 운영 문서의 실제 AI 답, 튜토리얼 과정 없음 · 아래 BUNDLES 의 replay)
//   '[예시] 데이터로 읽는 대학과 AI (가상보고서)' → server/examples/example-data-ai-report/ (2026-12-30 — 운영 문서의 실제 AI 답, 기관 서식 묶음을 붙인 요청 · replay)
//   '[튜토리얼] PPT 기관서식기능' → server/examples/tutorial-agency-pptx/ (2026-12-29 — PowerPoint 문서. 운영 서버에서 실제 AI 가 낸 학습·작성의 기록
//     scripts/example-sources/agency-pptx.json·.skill 을 임시 office 저장소에 다시 내어 만든다 · 아래 buildPptx)
//   node scripts/build-example-tutorial-doc.mjs [tutorial-example-doc|tutorial-agency-skill|example-cowork-paper|example-data-ai-report|tutorial-agency-pptx]   (없으면 모두)
// 튜토리얼과 같은 길로 만든다: 임시 data 폴더에서 연습 문서를 열고 지시를 보내 예시 답변(tutorial/*-answers.json)이 낸 제안·요청·첨부를
// 그대로 묶음에 옮긴다 — 실제 AI·웹을 부르지 않는다. 사람 이름은 '관리자'(사용자 지시 — 원래 요청자 이름 대신)로 만들고, 묶음에는 그 이름 칸을
// '{{OWNER}}'(넣을 때 앱 주인 이름 — server/example-docs.js personalize)로 적는다(2026-12-18 — 고정 이름이면 방문자·앱 주인에게 '남의 AI 작업'이라
// [반영] 단추가 숨었다, ownerNames). 묶음을 고쳐 이미 넣은 곳에도 새 판을 넣어야 하면 REV 를 올린다. 튜토리얼 표시(tutorialStep·example·ownAi)는
// 뺀다(문서함에서 열면 보통 문서). 예시 답변·연습 문서·본보기 틀이 바뀌면 다시 돌린다(tests/tutorial_example_doc.test.mjs·tutorial_agency_skill.test.mjs 가 묶음을 모두 반영해 본다).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Service } from '../server/service.js';
import { TutorialStore as Store } from '../server/tutorial-store.js';
import { createTutorial } from '../server/tutorial.js';
import { createChat } from '../server/chat.js';
import { OfficeService } from '../server/office.js';
import { loadSourceAnswers, EXAMPLE_AGENT } from '../server/tutorial-advanced.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OWNER = '관리자';
// 묶음의 판(server/example-docs.js exampleRev): 2 = 2026-12-18 이름 칸 '{{OWNER}}' — 1 판(이름 '관리자')을 넣은 설치·브라우저에서 바꿔 넣는다
const REV = 2;
const NAME_KEYS = new Set(['by', 'appliedBy', 'rejectedBy', 'decidedBy', 'undoneBy', 'recoveryOwner', 'user', 'author']);
/** 사람 이름 칸(by·appliedBy …)의 OWNER·'OWNER(…)' → '{{OWNER}}'·'{{OWNER}}(…)'. 글(본문·지시·요약)은 건드리지 않는다 */
export function ownerNames(value, owner = OWNER) {
  const walk = (v, key) => {
    if (typeof v === 'string') return NAME_KEYS.has(key) && (v === owner || v.startsWith(`${owner}(`)) ? `{{OWNER}}${v.slice(owner.length)}` : v;
    if (Array.isArray(v)) return v.map((x) => walk(x, key));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
    return v;
  };
  return walk(value, '');
}
const SETTINGS = { editMode: 'realtime', editors: 'all', track: 'final', exportKind: 'final', aiMemo: 'summary', aiQuick: 'send', aiApply: 'manual' };
const BUNDLES = {
  'tutorial-example-doc': { title: '[튜토리얼] 예시 문서 작성', tutorialId: 'example-doc', source: '예시 문서 작성.hwpx',
    requests: (a) => [{ step: 'E1', instruction: a.instruction }] },
  // 기관 서식 학습(G1 — 누리집 문서를 받아 skill 저장)과 그 서식으로 쓰기(G2). 학습 요청은 문서 제안이 없고 원문·.skill 첨부가 남는다
  'tutorial-agency-skill': { title: '[튜토리얼] 기관서식기능', tutorialId: 'agency-skill', source: '기관 서식 기능.hwpx', rev: 3, requires: ['agencySkill'],   // rev 3 = 2026-12-30 지시·요약·서식·파일 이름의 기관 이름을 OO부로
    requests: (a) => [{ step: 'G1', instruction: a.instructions.G1 }, { step: 'G2', instruction: a.instructions.G2 }] },
  // [hwpx-cowork] 2026-12-21 사용자 지시('[예시]로 제시하고 반영 버튼을 눌러 직접 작성되는 걸 확인시키는 문서 — 다른 두 기본 문서와 같게'):
  // 운영 문서에서 실제 AI 가 새 문서(빈 표준서식 server/templates/blank.hwpx)에 낸 마지막 edit 를 예시 답(scripts/example-sources/cowork-paper.json —
  // 만든 길 artifacts/example-090-20261223/ — 12-23 사용자가 새로 만든 문서로 바꿈, 앞 것은 배포한 적 없음)으로 다시 낸다. 튜토리얼 과정이 없는 예시라 튜토리얼 대신 '예시 답변' 서버 AI 자리로 낸다(replay)
  // 표 여섯이 표 꼴(look)을 쓴다 → 기관 서식을 끈 서버에서는 반영되지 않으니 넣지 않는다(requires). 설치 앱·Pages 는 켜져 있다
  'example-cowork-paper': { title: '[예시] HWPX Cowork 소개 논문', rev: 1, requires: ['agencySkill'], replay: 'scripts/example-sources/cowork-paper.json', base: 'server/templates/blank.hwpx' },
  // [hwpx-cowork] 2026-12-30 사용자 지시(1.0.0 의 기본 예시 — 운영 문서의 글·표·참고문헌은 그대로, 로고를 지우고 그림만 새로 그림). 바탕은 그 기관 서식으로 시작한
  // 새 문서(스타일·쪽 설정만 든 빈 문서)이고 서식 묶음(.skill)을 요청에 붙인다. 자료 scripts/example-sources/data-ai-report/
  'example-data-ai-report': { title: '[예시] 데이터로 읽는 대학과 AI (가상보고서)', rev: 2, requires: ['agencySkill'], replay: 'scripts/example-sources/data-ai-report.json', base: 'scripts/example-sources/data-ai-report/base.hwpx', memoLine: true,
    plainLabels: /교육부|한국교육개발원|한국대학교육협의회|KEDI|KCUE|HEPI|UNESCO|유네스코|Bastani|Kestin|와튼|하버드/ },
  // [hwpx-cowork] 2026-12-29 사용자 지시('pptx 의 실제 기관서식기능도 예시로 … 데모(반영버튼) 또는 예시 문서도 작성해줘, 튜토리얼에 들어갈거야')
  'tutorial-agency-pptx': { title: '[튜토리얼] PPT 기관서식기능', rev: 1, requires: ['agencySkill', 'office'], pptx: 'scripts/example-sources/agency-pptx.json' },
};
const CONNECTION_NAMES = /ChatGPT|Codex|build-token/;

/** 예시 답(answers.calls — MCP v3 도구 호출 그대로)을 서버 AI 자리에서 다시 내는 처리자(server/tutorial-advanced.js exampleAi 와 같은 꼴, 자리 다시 찾기 없음) */
function replayAi(answers) {
  return {
    agentName: EXAMPLE_AGENT, enabled: true, supportsTools: true, mock: true, runKind: 'example', cfg: {},
    async run(input, { toolContext } = {}) {
      if (!toolContext) throw new Error('예시 답변을 넣을 도구 연결이 없습니다');
      for (const call of answers.calls || []) {
        const res = await toolContext.call(call.name, call.args);
        const receipt = (() => { try { return JSON.parse(res?.content?.[0]?.text || '{}'); } catch { return {}; } })();
        if (res?.isError || receipt.failed?.length) throw new Error(`예시 호출 ${call.name} 이 거절되었습니다: ${String(res?.content?.[0]?.text || '').slice(0, 600)}`);
      }
      return { proposals: [], alternatives: [], comments: [], inserts: [], formats: [], tables: [],
        summary: answers.summary, instructionSummary: answers.instructionSummary || '', usage: null, model: EXAMPLE_AGENT };
    },
  };
}

async function build(exampleId) {
  const spec = BUNDLES[exampleId];
  const OUT = path.join(ROOT, 'server', 'examples', exampleId);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-example-tutorial-doc-'));
  try {
    const user = { name: OWNER, role: 'admin', token: 'build-token' };
    const config = { tutorialExampleDelayMs: 0, root: ROOT, configFile: path.join(tmp, 'config.json'), dataDir: path.join(tmp, 'data'), ai: {}, agents: {},
      users: [user], tutorial: { enabled: true, everyone: true }, allowAgentApply: true,
      experiments: { agencySkill: true } };   // 표 꼴(look)·skill op 를 받는 서버 — 개인용 앱·운영과 같다(server/config.js isInstalledApp)
    fs.mkdirSync(config.dataDir, { recursive: true });
    const store = new Store(path.join(tmp, 'store'));
    const service = new Service({ store, config, hub: { broadcast() {}, broadcastAll() {} }, ai: { enabled: false } });
    service.chat = createChat({ config, service });   // skill 저장소(기관 서식 학습 — 임시 폴더, 묶음에는 .skill 첨부만 남는다)
    let docId;
    if (spec.replay) {
      ({ id: docId } = await service.createDocument({ fileName: `${spec.title}.hwpx`, title: spec.title, bytes: fs.readFileSync(path.join(ROOT, spec.base)), user,
        location: { space: 'private', owner: OWNER } }));
    } else {
      const tut = createTutorial({ service, config });
      ({ docId } = await tut.start(user, { tutorialId: spec.tutorialId }));
    }
    // 작업 기록 메모를 쓰지 않고 만든다 — 빈 문서의 메모 문단(_emptyDocMemo)이 생기면 제안 주소가 s0/p1 부터가 되는데, 넣을 때는 빈 문서에
    // 메모를 다시 쓰므로(server/example-docs.js refreshRequests) 그 문단이 없다. 제안은 빈 첫 문단 s0/p0 기준이어야 한다(예시 paper-5p 와 같다)
    await service._tx(docId, async () => { const m = service._meta(docId); m.settings = { ...m.settings, aiMemo: 'none' }; service.store.saveMeta(m); });
    if (spec.replay) {
      const answers = JSON.parse(fs.readFileSync(path.join(ROOT, spec.replay), 'utf8'));
      service.aiFor = () => replayAi(answers);   // 요청자의 서버 AI 자리에 예시 답 — 실제 AI·웹을 부르지 않는다
      // 요청에 붙인 자료(answers.attachments — [{name, file}], file 은 예시 답 파일 옆)도 함께 싣는다(2026-12-23)
      const attachments = [];
      for (const a of answers.attachments || []) attachments.push((await service.addAttachment(docId, { name: a.name, bytes: fs.readFileSync(path.join(ROOT, path.dirname(spec.replay), a.file)) }, user)).aid);
      const res = await service.createRequest(docId, { kind: 'instruct', target: { scope: 'document', refs: [] }, instruction: answers.instruction, route: 'server', ...(attachments.length ? { attachments } : {}) }, user);
      if (res.request.status !== 'done') throw new Error(`예시 답변이 끝나지 않았습니다: ${res.route} ${res.request.status} ${res.request.error || ''}`);
    } else {
      const answers = loadSourceAnswers(ROOT, spec.tutorialId);
      for (const { step, instruction } of spec.requests(answers)) {
        const res = await service.createRequest(docId, { kind: 'instruct', target: { scope: 'document', refs: [] }, instruction, tutorialStep: step }, user);
        if (res.request.status !== 'done') throw new Error(`예시 답변(${step})이 끝나지 않았습니다: ${res.request.status} ${res.request.error || ''}`);
        if (/넣지 못했습니다/.test(res.request.aiSummary || res.request.summary || '')) throw new Error(`예시 답변(${step})의 일부가 들어가지 않았습니다`);
      }
    }
    const meta = structuredClone(service._meta(docId));
    const pending = meta.proposals.filter((p) => p.status === 'pending');
    // 스타일 들이기(apply_now)처럼 실제 AI 가 바로 반영한 제안은 반영된 채로 둔다 — 그 밖은 모두 대기
    const notPending = meta.proposals.filter((p) => p.status !== 'pending');
    if (notPending.some((p) => p.status !== 'applied')) throw new Error('대기·반영이 아닌 제안이 있습니다');

    fs.rmSync(OUT, { recursive: true, force: true });
    fs.mkdirSync(path.join(OUT, 'attachments'), { recursive: true });
    // 바로 반영한 제안이 있으면 그 판의 문서가 바탕이다(없으면 연습 문서 그대로)
    if (notPending.length) fs.writeFileSync(path.join(OUT, 'base.hwpx'), store.currentBytes(docId));
    else fs.copyFileSync(spec.replay ? path.join(ROOT, spec.base) : path.join(ROOT, 'tutorial', spec.source), path.join(OUT, 'base.hwpx'));
    const attDir = path.join(store._docDir(docId), 'attachments');
    for (const name of fs.existsSync(attDir) ? fs.readdirSync(attDir) : []) fs.copyFileSync(path.join(attDir, name), path.join(OUT, 'attachments', name));
    const DROP = ['tutorialStep', 'example', 'ownAi', 'usage', 'usagePast', 'activity', 'claim', 'delivery'];
    const requests = meta.requests.map((r) => {
      const out = Object.fromEntries(Object.entries(r).filter(([k]) => !DROP.includes(k)));
      return { ...out, route: 'server', routeWanted: 'server', tutorialSession: false, memoId: null, claim: null };
    });
    // [hwpx-cowork] 2026-12-30 만들 때는 메모를 껐지만(위) 넣을 때는 맨 앞에 작업 기록 메모 문단을 쓴다 — 첫 넣기가 새 구역(new_section)인 예시는 그 문단이 메모 자리임을
    // 적어 둔다(server/service.js pageLayout.memoLine). false 로 두면 반영할 때 구역이 나뉘어 표지 앞에 빈 쪽이 생긴다
    if (spec.memoLine) for (const p of meta.proposals) if (p.pageLayout?.fillFirst) p.pageLayout.memoLine = true;
    // [hwpx-cowork] 2026-12-30 사용자 지시(예시의 명령문·메모·제안 이름은 특정 기관을 가리키지 않게): 끼워 넣기 제안의 이름은 서버가 넣을 글의 첫머리를 따서 붙인다 —
    // 그 첫머리에 기관·조사 이름(spec.plainLabels)이 있으면 '표 출처'로 바꿔 적는다. 본문에 들어갈 글(ops)은 그대로다
    if (spec.plainLabels) for (const p of meta.proposals) if (p.pageLayout) {
      p.pageLayout.labels = (p.pageLayout.labels || []).map((l) => (spec.plainLabels.test(l) ? l.replace(/ — 「[\s\S]*」$/, ' — 표 출처') : l));
      for (const x of p.pageLayout.result || []) if (typeof x.first === 'string' && spec.plainLabels.test(x.first)) x.first = '표 출처';
      if (spec.plainLabels.test(JSON.stringify([p.pageLayout.labels, p.pageLayout.title, p.pageLayout.result, p.log]))) throw new Error(`제안 #${p.pid} 의 이름에 기관 이름이 남았습니다`);
    }
    const r = requests.at(-1);
    const bundle = ownerNames({
      format: 1, rev: spec.rev ?? REV, exampleId, ...(spec.requires ? { requires: spec.requires } : {}), title: spec.title, fileName: `${spec.title}.hwpx`,
      createdAt: meta.createdAt, baseTime: r.doneAt || meta.updatedAt,
      settings: SETTINGS, seq: meta.seq, attachments: meta.attachments, requests, proposals: meta.proposals,
      cellBreaks: 1,   // [2026-12-21] 제안의 칸 글이 지금 뜻('\n' = 칸 안 문단) — 넣을 때 옮기지 않는다(server/example-docs.js)
      activity: (meta.activity || []).filter((a) => a.type !== 'create' && !/튜토리얼/.test(a.detail || '')),
    });
    const text = `${JSON.stringify(bundle, null, 1)}\n`;
    if (/공유자|arinshwith|build-token/i.test(text)) throw new Error('묶음에 사람 이름이 남았습니다');
    // 연결 이름(ChatGPT·Codex)은 작성자·처리자 칸에 남으면 안 된다 — 튜토리얼 묶음은 글 전체, 예시(replay)는 본문이 그 이름을 다룰 수 있어 이름 칸만 본다
    const nameFields = JSON.stringify([bundle.requests.map((r) => [r.by, r.handledBy, r.doneBy]), bundle.proposals.map((p) => [p.by, p.log?.map((l) => l.by)])]);
    if (CONNECTION_NAMES.test(spec.replay ? nameFields : text)) throw new Error('묶음에 연결 이름이 남았습니다');
    // 배포물 개인 이름·계정 검사(scripts/package-portable.mjs PRIVATE_TERMS)와 같은 뜻 — 공개 저장소·Pages 주소는 허용
    if (/nagmint/i.test(text.replace(/https?:\/\/(?:github\.com\/nagmint12\/hwpxcowork|nagmint12\.github\.io\/hwpxcowork)\b/gi, ''))) throw new Error('묶음에 계정 이름이 남았습니다');
    fs.writeFileSync(path.join(OUT, 'example.json'), text);
    console.log(`묶음: ${path.relative(ROOT, OUT)} — 제안 ${pending.length}건 대기·${notPending.length}건 반영 · 첨부 ${meta.attachments.length}개 · ${Buffer.byteLength(text)}바이트`);
  } finally {
    if (!process.env.KEEP_TMP) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); else console.log(tmp);
  }
}

/** PPTX 예시 묶음: 빈 PPTX 에 .skill 을 붙이고 기록한 ops 를 제안으로 다시 낸다(반영하지 않는다). AI·웹을 부르지 않는다. GenOffice 묶음(vendor/genoffice-cli)이 있어야 한다 */
async function buildPptx(exampleId) {
  const spec = BUNDLES[exampleId];
  const OUT = path.join(ROOT, 'server', 'examples', exampleId);
  const src = JSON.parse(fs.readFileSync(path.join(ROOT, spec.pptx), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-example-pptx-'));
  let office = null;
  try {
    const user = { name: OWNER, role: 'admin', token: 'build-token' };
    const config = { root: ROOT, configFile: path.join(tmp, 'config.json'), dataDir: path.join(tmp, 'data'), ai: {}, agents: {}, users: [user], office: { enabled: true }, attachments: {}, allowAgentApply: true, experiments: { agencySkill: true } };
    fs.mkdirSync(config.dataDir, { recursive: true });
    const hub = { broadcast() {}, broadcastAll() {} };
    const service = new Service({ store: new Store(path.join(tmp, 'store')), config, hub, ai: { enabled: false } });
    office = service.office = new OfficeService(service, hub, config);
    if (!office.enabled) throw new Error('GenOffice 묶음이 없어 PPTX 예시를 만들 수 없습니다(scripts/prepare-genoffice.mjs)');
    const { id } = await office.createBlank(user, { kind: 'pptx', title: spec.title });
    const base = fs.readFileSync(await office.store.filePath(id));
    // 붙이는 차례가 곧 a1·a2…: 기록한 op 가 그 번호로 파일을 부른다. role: skill = 배운 서식(학습 요청의 결과), result = AI 가 만든 작업 파일(작성 요청의 결과), sample = 배운 예시 원본(학습 요청의 첨부)
    const placed = {};
    for (const a of src.attachments) placed[a.role] = await office.addAttachment(user, id, { name: a.name, bytes: fs.readFileSync(path.join(ROOT, path.dirname(spec.pptx), a.file)) });
    const ref = (a) => ({ aid: a.aid, name: a.name, kind: a.kind });
    const t0 = Date.now(); const at = (min) => new Date(t0 + min * 60000).toISOString();
    const by = `${OWNER}(${EXAMPLE_AGENT})`;
    const p = await office.store.propose(id, { tool: src.write.tool, ops: src.write.ops, reason: src.write.reason, by, rid: 2 });
    const meta = office.store.peekMeta(id);
    const skills = [{ id: 'b:agency-learn', name: '기관 서식 skill 만들기', scope: 'builtin', command: '서식학습' }];
    const done = (rid, part, from, extra) => ({ rid, by: OWNER, text: part.instruction, mode: 'edit', status: 'done', at: at(from), attempt: 1, proposals: [], handledBy: EXAMPLE_AGENT, claimedAt: at(from), doneAt: at(from + 1), aiSummary: part.summary, open: 0, ...extra });
    const requests = [done(1, src.learn, 0, { skills, attachments: [ref(placed.sample)] }),
      done(2, src.write, 2, { proposals: [p.pid], attachments: [ref(placed.skill)], open: 1 })];
    const proposal = { ...meta.proposals[0], at: at(3), log: [{ at: at(3), by, action: 'propose' }] };
    const bundle = ownerNames({ format: 1, kind: 'pptx', rev: spec.rev, exampleId, requires: spec.requires, title: spec.title, fileName: `${spec.title}.pptx`, source: src.source,
      createdAt: at(-1), baseTime: at(3), nextPid: meta.nextPid, nextRid: 3, nextAid: meta.nextAid, attachments: meta.attachments.map((a) => (a.aid === placed.sample.aid ? { ...a, by: OWNER, at: at(0) } : { ...a, by, at: at(a.aid === placed.skill.aid ? 1 : 3), result: true, rid: a.aid === placed.skill.aid ? 1 : 2 })), requests, proposals: [proposal] });
    const text = `${JSON.stringify(bundle, null, 1)}\n`;
    if (/공유자|arinshwith|build-token|nagmint/i.test(text) || CONNECTION_NAMES.test(text)) throw new Error('묶음에 사람·연결 이름이 남았습니다');
    if (text.includes(tmp) || text.includes(JSON.stringify(tmp).slice(1, -1))) throw new Error('묶음에 임시 폴더 경로가 남았습니다');
    fs.rmSync(OUT, { recursive: true, force: true });
    for (const d of ['attachments', 'preview']) fs.mkdirSync(path.join(OUT, d), { recursive: true });
    fs.writeFileSync(path.join(OUT, 'base.pptx'), base);
    const home = office.store._docDir(id);
    for (const f of fs.readdirSync(path.join(home, 'attachments'))) fs.copyFileSync(path.join(home, 'attachments', f), path.join(OUT, 'attachments', f));
    fs.copyFileSync(path.join(home, 'preview', p.preview), path.join(OUT, 'preview', p.preview));
    fs.writeFileSync(path.join(OUT, 'example.json'), text);
    console.log(`묶음: ${path.relative(ROOT, OUT)} — PPTX 제안 ${bundle.proposals.length}건 대기(op ${src.write.ops.length}개) · 첨부 ${bundle.attachments.length}개 · ${Buffer.byteLength(text)}바이트`);
  } finally {
    await office?.close();
    if (!process.env.KEEP_TMP) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); else console.log(tmp);
  }
}

const want = process.argv.slice(2);
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) for (const id of want.length ? want : Object.keys(BUNDLES)) {
  if (!BUNDLES[id]) throw new Error(`모르는 묶음: ${id} — ${Object.keys(BUNDLES).join(' | ')}`);
  await (BUNDLES[id].pptx ? buildPptx(id) : build(id));
}
