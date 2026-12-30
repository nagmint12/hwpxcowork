// node --test tests/example_retire.test.mjs — 앞 판의 예시를 문서함에서 빼기(server/example-docs.js retireExampleDocs).
// 2026-12-15 사용자 지시: 설치 앱·Pages 에는 정확히 seed.json 의 예시만(12-21 셋째 '[예시] HWPX Cowork 소개 논문', 12-30 넷째 '[예시] 데이터로 읽는 대학과 AI (가상보고서)' 더함) — 0.8.2 까지 넣던 '[예시] 5페이지 논문작성'(paper-5p)은 업데이트 뒤 문서함에 남지 않는다.
// 지우지 않고 데이터 폴더의 examples-retired/<문서 id>/ 로 옮긴다. 임시 data 폴더만 쓴다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Service } from '../server/service.js';
import { TutorialStore as Store } from '../server/tutorial-store.js';
import { seedExampleDocs, retireExampleDocs, exampleRev, SEED_MARK, RETIRED_DIR, EXAMPLES_DIR } from '../server/example-docs.js';
import { setAgencySkill } from '../server/agency-flag.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const admin = { name: '관리자', role: 'admin', token: 'admin-token' };
const FIRST = ['[튜토리얼] 예시 문서 작성', '[튜토리얼] 기관서식기능', '[예시] HWPX Cowork 소개 논문', '[예시] 데이터로 읽는 대학과 AI (가상보고서)'];

function setup(t, examples = { seed: true }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-example-retire-'));
  t.after(() => { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); setAgencySkill(false); });
  const config = { root: ROOT, configFile: path.join(tmp, 'config.json'), dataDir: path.join(tmp, 'data'), ai: {}, agents: {}, users: [admin],
    experiments: { agencySkill: true }, examples };
  fs.mkdirSync(config.dataDir, { recursive: true });
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, config, hub: { broadcast() {}, broadcastAll() {} }, ai: { enabled: false } });
  setAgencySkill(true);
  return { config, service, store };
}
const examples = (store) => store.list().filter((m) => m.exampleId);

test('앞 판 예시(paper-5p)는 업데이트 뒤 문서함에서 빠지고 예시는 정확히 seed.json 의 넷 — 지우지 않고 옮긴다', async (t) => {
  const s = setup(t);
  // 0.8.2 처럼 paper-5p 만 넣은 프로필
  const old = await seedExampleDocs({ service: s.service, config: { ...s.config, examples: { seed: true, ids: ['paper-5p'] } } });
  assert.deepEqual(old.errors, []);
  assert.equal(old.seeded.length, 1);
  const oldId = old.seeded[0].id;
  // 사용자가 그 예시에서 [반영]을 눌러 본 판이어도 옮긴다(예시 문서)
  const pid = s.service._metaView(oldId).proposals.find((p) => p.status === 'pending')?.pid;
  if (pid != null) await s.service.applyProposal?.(oldId, pid, admin).catch(() => {});

  const out = await seedExampleDocs({ service: s.service, config: s.config });
  assert.deepEqual(out.errors, []);
  assert.deepEqual(out.retired.map((x) => x.exampleId), ['paper-5p']);
  assert.equal(out.seeded.length, 4);
  const left = examples(s.store);
  assert.equal(left.length, 4, left.map((m) => m.title).join(', '));
  assert.deepEqual(left.map((m) => m.title).sort(), [...FIRST].sort());
  assert.ok(!s.store.has(oldId), '문서함에 남지 않는다');
  const moved = path.join(s.config.dataDir, RETIRED_DIR, oldId);
  assert.ok(fs.existsSync(path.join(moved, 'meta.json')), '문서 폴더째 옮겨 둔다');
  assert.equal(JSON.parse(fs.readFileSync(path.join(moved, 'meta.json'), 'utf8')).exampleId, 'paper-5p');
  const mark = JSON.parse(fs.readFileSync(path.join(s.config.dataDir, SEED_MARK), 'utf8'));
  assert.equal(mark.seeded['paper-5p'].retired.to, `${RETIRED_DIR}/${oldId}`);

  // 다시 불러도 아무것도 바뀌지 않는다(다시 넣지도, 다시 빼지도 않는다)
  const again = await seedExampleDocs({ service: s.service, config: s.config });
  assert.deepEqual(again.retired, []);
  assert.equal(again.seeded.length, 0);
  assert.equal(examples(s.store).length, 4);
});

test('이미 지운 앞 판 예시는 표지에만 적고, 예시가 아닌 문서·목록 안 예시는 건드리지 않는다', async (t) => {
  const s = setup(t);
  const old = await seedExampleDocs({ service: s.service, config: { ...s.config, examples: { seed: true, ids: ['paper-5p'] } } });
  const oldId = old.seeded[0].id;
  await s.service.deleteDocument(oldId, admin);
  const out = retireExampleDocs({ service: s.service, config: s.config });
  assert.deepEqual(out, { retired: [], errors: [] });
  const mark = JSON.parse(fs.readFileSync(path.join(s.config.dataDir, SEED_MARK), 'utf8'));
  assert.equal(mark.seeded['paper-5p'].retired.missing, true);
  assert.ok(!fs.existsSync(path.join(s.config.dataDir, RETIRED_DIR)));

  // config.examples.ids 로 paper-5p 를 다시 고른 설치는 빼지 않는다
  const s2 = setup(t);
  await seedExampleDocs({ service: s2.service, config: { ...s2.config, examples: { seed: true, ids: ['paper-5p'] } } });
  const keep = retireExampleDocs({ service: s2.service, config: { ...s2.config, examples: { seed: true, ids: ['paper-5p', 'tutorial-example-doc'] } } });
  assert.deepEqual(keep.retired, []);
  assert.equal(examples(s2.store).length, 1);
});

test('예시 넣기를 쓰지 않는 서버(운영 — examples 칸 없음)는 아무것도 옮기지 않는다', async (t) => {
  const s = setup(t);
  await seedExampleDocs({ service: s.service, config: { ...s.config, examples: { seed: true, ids: ['paper-5p'] } } });
  const out = retireExampleDocs({ service: s.service, config: { ...s.config, examples: undefined } });
  assert.deepEqual(out, { retired: [], errors: [] });
  assert.equal(examples(s.store).length, 1);
});

test('묶음의 판(rev)이 올라가면 앞 판으로 넣은 예시를 빼고 새 판을 넣는다 — 사용자가 지운 예시는 다시 넣지 않는다(2026-12-18)', async (t) => {
  const s = setup(t);
  const first = await seedExampleDocs({ service: s.service, config: s.config });
  assert.deepEqual(first.errors, []);
  assert.equal(first.seeded.length, 4);
  const markFile = path.join(s.config.dataDir, SEED_MARK);
  let mark = JSON.parse(fs.readFileSync(markFile, 'utf8'));
  assert.ok(Object.entries(mark.seeded).every(([k, e]) => e.rev === exampleRev(EXAMPLES_DIR, k)), '넣을 때 묶음의 판을 적는다');
  assert.ok(mark.seeded['tutorial-example-doc'].rev >= 2, '튜토리얼 묶음은 2 판(이름 칸 {{OWNER}})');
  // 1 판(이름 칸 '관리자')을 넣었던 설치·브라우저처럼 — 표지에 판이 없다
  const old = Object.fromEntries(Object.entries(mark.seeded).map(([k, e]) => [k, e.id]));
  for (const e of Object.values(mark.seeded)) delete e.rev;
  // 그중 하나는 사용자가 지웠다
  await s.service.deleteDocument(old['tutorial-agency-skill'], admin);
  fs.writeFileSync(markFile, JSON.stringify(mark));

  const out = await seedExampleDocs({ service: s.service, config: s.config });
  assert.deepEqual(out.errors, []);
  assert.deepEqual(out.retired.map((x) => [x.exampleId, x.id]), [['tutorial-example-doc', old['tutorial-example-doc']], ['example-data-ai-report', old['example-data-ai-report']]]);
  assert.deepEqual(out.seeded.map((x) => x.exampleId), ['tutorial-example-doc', 'example-data-ai-report'], '지운 예시는 다시 넣지 않는다');
  // '[예시] HWPX Cowork 소개 논문'(12-21)은 1 판 — 판이 없는 표지와 같다: 그대로 남는다('[예시] 데이터로 읽는 대학과 AI (가상보고서)'는 12-30 저녁부터 2 판)
  const left = examples(s.store);
  assert.deepEqual(left.map((m) => m.exampleId).sort(), ['example-cowork-paper', 'example-data-ai-report', 'tutorial-example-doc']);
  assert.equal(left.find((m) => m.exampleId === 'example-cowork-paper').id, old['example-cowork-paper'], '판이 그대로인 예시는 바꾸지 않는다');
  const fresh = left.find((m) => m.exampleId === 'tutorial-example-doc');
  assert.notEqual(fresh.id, old['tutorial-example-doc'], '새 문서');
  assert.ok(fs.existsSync(path.join(s.config.dataDir, RETIRED_DIR, old['tutorial-example-doc'], 'meta.json')), '앞 판 문서는 지우지 않고 옮긴다');
  const meta = s.service._meta(fresh.id);
  assert.ok(meta.requests.every((r) => r.by === admin.name), '새 판의 요청자 = 앱 주인');
  mark = JSON.parse(fs.readFileSync(markFile, 'utf8'));
  assert.equal(mark.replaced.length, 2);
  assert.equal(mark.replaced[0].id, old['tutorial-example-doc']);
  assert.ok(mark.seeded['tutorial-agency-skill'].rev >= 2 && !mark.seeded['tutorial-agency-skill'].retired, '지운 예시는 판만 적는다');

  // 다시 불러도 그대로
  const again = await seedExampleDocs({ service: s.service, config: s.config });
  assert.deepEqual([again.retired.length, again.seeded.length], [0, 0]);
  assert.equal(examples(s.store).length, 3);
});
