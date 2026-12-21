// [hwpx-cowork] 2026-12-15 기본 포함 문서 묶음 만들기(사용자 지시 — 개인용 앱·Pages 문서함에 처음부터, 예시 답변을 받은 뒤 반영 직전 상태)
//   '[튜토리얼] 예시 문서 작성'  → server/examples/tutorial-example-doc/
//   '[튜토리얼] 기관서식기능'    → server/examples/tutorial-agency-skill/ (기관 서식 학습 요청 + 그 서식으로 쓴 요청 — 지시는 원래 요청 그대로, 사용자 허락)
//   node scripts/build-example-tutorial-doc.mjs [tutorial-example-doc|tutorial-agency-skill]   (없으면 둘 다)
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
import { loadSourceAnswers } from '../server/tutorial-advanced.js';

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
  'tutorial-agency-skill': { title: '[튜토리얼] 기관서식기능', tutorialId: 'agency-skill', source: '기관 서식 기능.hwpx', requires: ['agencySkill'],
    requests: (a) => [{ step: 'G1', instruction: a.instructions.G1 }, { step: 'G2', instruction: a.instructions.G2 }] },
};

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
    const tut = createTutorial({ service, config });
    const { docId } = await tut.start(user, { tutorialId: spec.tutorialId });
    // 작업 기록 메모를 쓰지 않고 만든다 — 빈 문서의 메모 문단(_emptyDocMemo)이 생기면 제안 주소가 s0/p1 부터가 되는데, 넣을 때는 빈 문서에
    // 메모를 다시 쓰므로(server/example-docs.js refreshRequests) 그 문단이 없다. 제안은 빈 첫 문단 s0/p0 기준이어야 한다(예시 paper-5p 와 같다)
    await service._tx(docId, async () => { const m = service._meta(docId); m.settings = { ...m.settings, aiMemo: 'none' }; service.store.saveMeta(m); });
    const answers = loadSourceAnswers(ROOT, spec.tutorialId);
    for (const { step, instruction } of spec.requests(answers)) {
      const res = await service.createRequest(docId, { kind: 'instruct', target: { scope: 'document', refs: [] }, instruction, tutorialStep: step }, user);
      if (res.request.status !== 'done') throw new Error(`예시 답변(${step})이 끝나지 않았습니다: ${res.request.status} ${res.request.error || ''}`);
      if (/넣지 못했습니다/.test(res.request.aiSummary || res.request.summary || '')) throw new Error(`예시 답변(${step})의 일부가 들어가지 않았습니다`);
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
    else fs.copyFileSync(path.join(ROOT, 'tutorial', spec.source), path.join(OUT, 'base.hwpx'));
    const attDir = path.join(store._docDir(docId), 'attachments');
    for (const name of fs.existsSync(attDir) ? fs.readdirSync(attDir) : []) fs.copyFileSync(path.join(attDir, name), path.join(OUT, 'attachments', name));
    const DROP = ['tutorialStep', 'example', 'ownAi', 'usage', 'usagePast', 'activity', 'claim', 'delivery'];
    const requests = meta.requests.map((r) => {
      const out = Object.fromEntries(Object.entries(r).filter(([k]) => !DROP.includes(k)));
      return { ...out, route: 'server', routeWanted: 'server', tutorialSession: false, memoId: null, claim: null };
    });
    const r = requests.at(-1);
    const bundle = ownerNames({
      format: 1, rev: REV, exampleId, ...(spec.requires ? { requires: spec.requires } : {}), title: spec.title, fileName: `${spec.title}.hwpx`,
      createdAt: meta.createdAt, baseTime: r.doneAt || meta.updatedAt,
      settings: SETTINGS, seq: meta.seq, attachments: meta.attachments, requests, proposals: meta.proposals,
      cellBreaks: 1,   // [2026-12-21] 제안의 칸 글이 지금 뜻('\n' = 칸 안 문단) — 넣을 때 옮기지 않는다(server/example-docs.js)
      activity: (meta.activity || []).filter((a) => a.type !== 'create' && !/튜토리얼/.test(a.detail || '')),
    });
    const text = `${JSON.stringify(bundle, null, 1)}\n`;
    if (/공유자|ChatGPT|Codex|build-token/.test(text)) throw new Error('묶음에 사람·연결 이름이 남았습니다');
    fs.writeFileSync(path.join(OUT, 'example.json'), text);
    console.log(`묶음: ${path.relative(ROOT, OUT)} — 제안 ${pending.length}건 대기·${notPending.length}건 반영 · 첨부 ${meta.attachments.length}개 · ${Buffer.byteLength(text)}바이트`);
  } finally {
    if (!process.env.KEEP_TMP) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); else console.log(tmp);
  }
}

const want = process.argv.slice(2);
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) for (const id of want.length ? want : Object.keys(BUNDLES)) {
  if (!BUNDLES[id]) throw new Error(`모르는 묶음: ${id} — ${Object.keys(BUNDLES).join(' | ')}`);
  await build(id);
}
