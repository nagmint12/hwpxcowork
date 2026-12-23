// node --test tests/example_cowork_paper.test.mjs — 기본 포함 문서 '[예시] HWPX Cowork 소개 논문'(2026-12-21 사용자 지시, 12-23 사용자가 새로 만든 문서로 바꿈 — 다른 두 기본 문서처럼
// '반영 직전'으로 들어가 [반영]·[남은 n건 반영]을 누르면 AI 가 쓴 논문이 본문에 들어간다). 묶음 server/examples/example-cowork-paper 는
// scripts/build-example-tutorial-doc.mjs example-cowork-paper 가 예시 답(scripts/example-sources/cowork-paper.json — 운영 문서의 실제 AI 답)으로 만든다.
// 실제 AI·웹을 부르지 않는다. 임시 data 폴더만 쓴다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Service } from '../server/service.js';
import { TutorialStore as Store } from '../server/tutorial-store.js';
import { seedExampleDocs, seedIds, EXAMPLES_DIR } from '../server/example-docs.js';
import { setAgencySkill } from '../server/agency-flag.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = path.join(EXAMPLES_DIR, 'example-cowork-paper');
const SOURCE = path.join(ROOT, 'scripts', 'example-sources', 'cowork-paper.json');
const TITLE = '[예시] HWPX Cowork 소개 논문';
const admin = { name: '홍길동', role: 'admin', token: 'admin-token' };
// 배포물 개인 정보 검사(scripts/package-portable.mjs PRIVATE_TERMS)와 같은 낱말 + 원본 처리자 이름 — 공개 저장소·Pages 주소는 허용
const PUBLIC_URL = /https?:\/\/(?:github\.com\/nagmint12\/hwpxcowork|nagmint12\.github\.io\/hwpxcowork)\b/gi;
const PRIVATE = [/공유자|cowork-server|nagmint|[\w.+-]+@(?:gmail|naver|daum)\.com/i, /ChatGPT\s*\(?Edu\)?/, /[A-Za-z]:[\\/]+Users[\\/]+\w/, /개인 키/];

function setup(t, agency) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-example-readme-'));
  t.after(() => { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); setAgencySkill(false); });
  const config = { root: ROOT, configFile: path.join(tmp, 'config.json'), dataDir: path.join(tmp, 'data'), ai: {}, agents: {}, users: [admin],
    tutorial: { enabled: false }, examples: { seed: true, ids: ['example-cowork-paper'] }, experiments: { agencySkill: agency } };
  fs.mkdirSync(config.dataDir, { recursive: true });
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, config, hub: { broadcast() {}, broadcastAll() {} }, ai: { enabled: false } });
  setAgencySkill(agency);
  return { config, store, service };
}

test('묶음: 처음 넣는 셋째 · 개인 정보 없음 · 요청자·작성자 이름 칸은 {{OWNER}} · 193건 모두 대기 · 예시 답과 같은 지시', () => {
  assert.equal(seedIds().at(-1), 'example-cowork-paper', 'seed.json 셋째(Pages 첫 방문에 여는 문서는 그대로 첫 것)');
  const text = fs.readFileSync(path.join(BUNDLE, 'example.json'), 'utf8');
  const files = [text, fs.readFileSync(SOURCE, 'utf8'),
    ...fs.readdirSync(path.join(BUNDLE, 'attachments')).filter((f) => /\.(svg|txt|md)$/.test(f)).map((f) => fs.readFileSync(path.join(BUNDLE, 'attachments', f), 'utf8'))];
  for (const t of files) for (const re of PRIVATE) assert.ok(!re.test(t.replace(PUBLIC_URL, '')), `${re} 흔적`);
  const b = JSON.parse(text);
  assert.equal(b.format, 1); assert.equal(b.title, TITLE); assert.equal(b.cellBreaks, 1);
  assert.ok(Number.isInteger(b.rev) && b.rev >= 1);
  assert.deepEqual(b.requires, ['agencySkill'], '표가 표 꼴(look)을 쓴다 — 기관 서식을 끈 서버에는 넣지 않는다(설치 앱·Pages 는 켬)');
  assert.equal(b.requests.length, 1);
  const r = b.requests[0];
  assert.equal(r.by, '{{OWNER}}'); assert.equal(r.handledBy, '예시 답변'); assert.equal(r.status, 'done');
  assert.ok(r.memoId == null && r.claim == null && r.usage === undefined && !r.tutorialStep && !r.example && !r.ownAi);
  const source = JSON.parse(fs.readFileSync(SOURCE, 'utf8'));
  assert.equal(r.instruction, source.instruction, '지시 = 원래 요청 그대로');
  assert.equal(r.summary, source.summary);
  assert.doesNotMatch(r.summary, /메모/, '검토 메모 op 는 뺐다 — 요약도 메모를 말하지 않는다');
  assert.equal(b.proposals.length, 193);
  assert.ok(b.proposals.every((p) => p.status === 'pending' && p.by === '{{OWNER}}(예시 답변)'), '반영 직전 — 모두 대기, 작성자 = 주인(예시 답변)');
  assert.deepEqual(Object.fromEntries(['replace', 'insert', 'figure', 'table'].map((k) => [k, b.proposals.filter((p) => p.type === k).length])), { replace: 1, insert: 182, figure: 3, table: 6 });
  // 요청에 붙인 설명 자료도 그대로 — '첨부 자료를 바탕으로'라는 지시와 맞게
  assert.deepEqual(r.attachmentInfo.map((a) => a.name), source.attachments.map((a) => a.name));
  assert.equal(fs.readFileSync(path.join(BUNDLE, 'attachments', b.attachments.find((a) => a.aid === r.attachments[0]).file), 'utf8'), fs.readFileSync(path.join(path.dirname(SOURCE), source.attachments[0].file), 'utf8'));
  // 지운 옛 릴리스를 가리키는 주소가 없다(앞 예시의 0.6.10·0.6.11 주소는 404 였다)
  assert.doesNotMatch(text, /releases\/tag\//);
  for (const a of b.attachments) assert.ok(fs.existsSync(path.join(BUNDLE, 'attachments', a.file)), `첨부 ${a.file}`);
  assert.ok(fs.existsSync(path.join(BUNDLE, 'base.hwpx')), '예시를 만든 때의 빈 문서');
});

test('기관 서식을 끈 서버에는 넣지 않는다 — 표를 반영할 수 없는 예시가 들어가지 않게', async (t) => {
  const s = setup(t, false); const out = await seedExampleDocs({ service: s.service, config: s.config });
  assert.deepEqual(out.errors, []); assert.ok(!out.seeded.some((x) => x.exampleId === 'example-cowork-paper'));
});

{
  test('넣으면 반영 직전 문서 · [남은 n건 반영]으로 모두 들어간다 — 기관 서식 켬(설치 앱·Pages)', async (t) => {
    const s = setup(t, true);
    const out = await seedExampleDocs({ service: s.service, config: s.config });
    assert.deepEqual(out.errors, []);
    const id = out.seeded.find((x) => x.exampleId === 'example-cowork-paper')?.id;
    assert.ok(id);
    const meta = s.service._meta(id);
    assert.equal(meta.title, TITLE);
    assert.equal(meta.spaceOwner, admin.name);
    assert.ok(meta.requests.every((r) => r.by === admin.name) && !JSON.stringify(meta).includes('{{OWNER}}'), '요청자 = 앱 주인 — 주인의 AI 작업이라 [반영] 단추가 보인다');
    assert.equal(meta.proposals.filter((p) => p.status === 'pending').length, 193);
    const res = await s.service.resolveRequest(id, meta.requests[0].rid, { apply: 'rest' }, admin);
    assert.deepEqual(res.counts, { adopted: 0, applied: 193, rejected: 0, failed: 0 });
    const text = (await s.store.doc(id)).paragraphs({ view: 'final' }).map((p) => p.text).join('\n');
    assert.match(text, /HWPX Cowork: 사람이 결정하는 AI 한\/글 문서 공동 편집 도구의 설계와 기능/);
    assert.match(text, /참고문헌/);
    assert.match(text, /HWPX Cowork 개발자\. \(2026a\)/);
    assert.match(text, /Keywords: HWPX/);
    assert.deepEqual((await s.service.fillPlaces(id)).requests, {}, '다 쓴 글이라 채울 곳이 없다');
    assert.equal((await s.service.listFigures(id)).length, 3, '그림 3');
    assert.equal((await s.store.doc(id)).tables().length, 6, '표 6');
  });
}
