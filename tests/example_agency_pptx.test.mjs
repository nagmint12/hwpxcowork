// [hwpx-cowork] 2026-12-29 '[튜토리얼] PPT 기관서식기능' 묶음(server/examples/tutorial-agency-pptx — 만들기 scripts/build-example-tutorial-doc.mjs)과
// office(PPTX) 예시 넣기(server/example-docs.js kinds:'office'). 임시 폴더·GenOffice CLI 만 쓴다(실제 AI·웹·운영 자료 없음)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { Service } from '../server/service.js';
import { TutorialStore as Store } from '../server/tutorial-store.js';
import { OfficeService, officeEnabled } from '../server/office.js';
import { seedExampleDocs, seedIds, exampleAvailable, exampleKind, EXAMPLES_DIR, SEED_MARK } from '../server/example-docs.js';

const ID = 'tutorial-agency-pptx';
const DIR = path.join(EXAMPLES_DIR, ID);
const PRIVATE = [/[A-Za-z]:[\\/]+Users[\\/]/];   // (공개 저장소: 원 개발 PC 의 기관·개인 이름 목록은 뺐습니다)
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const bundle = () => JSON.parse(fs.readFileSync(path.join(DIR, 'example.json'), 'utf8'));
const slideTexts = async (bytes) => {
  const z = await JSZip.loadAsync(bytes); const names = Object.keys(z.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => parseInt(a.match(/\d+/)[0], 10) - parseInt(b.match(/\d+/)[0], 10));
  const out = []; for (const n of names) out.push([...(await z.file(n).async('string')).matchAll(/<a:t>([^<]*)/g)].map((m) => m[1]).join('')); return out;
};
async function open(t, { office = true } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-example-pptx-test-'));
  const user = { name: '홍길동', role: 'admin', token: 'test-token' };
  const config = { root: path.resolve(EXAMPLES_DIR, '..', '..'), configFile: path.join(tmp, 'config.json'), dataDir: path.join(tmp, 'data'), ai: {}, agents: {}, users: [user], office: { enabled: office }, attachments: {},
    allowAgentApply: true, experiments: { agencySkill: true }, examples: { seed: true, ids: [ID] } };
  fs.mkdirSync(config.dataDir, { recursive: true });
  const hub = { broadcast() {}, broadcastAll() {} };
  const service = new Service({ store: new Store(path.join(config.dataDir, 'docs')), config, hub, ai: { enabled: false } });
  service.office = new OfficeService(service, hub, config);
  t.after(async () => { await service.office.close(); fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  return { service, config, user, office: service.office, mark: () => JSON.parse(fs.readFileSync(path.join(config.dataDir, SEED_MARK), 'utf8')) };
}

test('묶음: 대기 제안 하나 · 이름 자리 {{OWNER}} · 개인·기관 이름 없음(.skill 과 PPTX 속까지) · 배운 예시의 글이 새 자료에 남지 않음', async () => {
  const b = bundle();
  assert.equal(exampleKind(EXAMPLES_DIR, ID), 'pptx'); assert.deepEqual(b.requires, ['agencySkill', 'office']); assert.equal(seedIds()[4], ID, '처음 넣는 예시의 다섯째(2026-12-30 넷째는 example-data-ai-report)');
  assert.deepEqual(b.proposals.map((p) => [p.status, p.mode, p.by]), [['pending', 'held', '{{OWNER}}(예시 답변)']]);
  assert.deepEqual(b.requests.map((r) => [r.rid, r.status, r.by, r.options]), [[1, 'done', '{{OWNER}}', undefined], [2, 'done', '{{OWNER}}', undefined]]);
  assert.deepEqual(b.requests[0].attachments.map((a) => a.kind), ['doc']); assert.deepEqual(b.requests[1].attachments.map((a) => a.aid), ['a1']);
  const texts = { 'example.json': JSON.stringify(b) };
  const dig = async (label, bytes) => { const z = await JSZip.loadAsync(bytes); for (const [n, f] of Object.entries(z.files)) { if (f.dir) continue; if (/\.pptx$/.test(n)) await dig(`${label}/${n}`, await f.async('nodebuffer')); else if (/\.(xml|rels|json|md)$/.test(n)) { const s = await f.async('string'); texts[`${label}/${n}`] = s + [...s.matchAll(/<a:t>([^<]*)/g)].map((m) => m[1]).join(''); } } };
  for (const f of ['attachments/a1.skill', 'attachments/a2.pptx', 'attachments/a3.pptx', 'preview/p1.pptx', 'base.pptx']) await dig(f, fs.readFileSync(path.join(DIR, f)));
  for (const [n, s] of Object.entries(texts)) for (const re of PRIVATE) assert.ok(!re.test(s), `${n} 에 ${re} 흔적`);
  const slides = await slideTexts(fs.readFileSync(path.join(DIR, 'preview', 'p1.pptx')));
  assert.equal(slides.length, 12); assert.match(slides[0], /등굣길/); assert.match(slides[0], /가상/); assert.ok(!slides.some((t) => /도서관|야간|사서/.test(t)), '예시(야간 도서관)의 글이 없다');
});

test('office 가 꺼진 서버: 건너뛰고 표지에 적지 않는다(나중에 켜면 넣는다)', async (t) => {
  const s = await open(t, { office: false });
  assert.equal(exampleAvailable(EXAMPLES_DIR, ID, s.service), false);
  const r = await seedExampleDocs({ service: s.service, config: s.config });
  assert.deepEqual([r.seeded, r.skipped, r.errors], [[], [ID], []]); assert.ok(!fs.existsSync(path.join(s.config.dataDir, SEED_MARK)));
});

test('넣기 → [반영] 전에는 빈 문서 → 반영하면 12장, 만든 때의 사본과 같다 → 되돌리기 → 다시 켜도 한 번만', { skip: !officeEnabled({ office: { enabled: true } }) && 'GenOffice 묶음이 없다' }, async (t) => {
  const s = await open(t);
  assert.deepEqual((await seedExampleDocs({ service: s.service, config: s.config, kinds: 'hwpx' })).seeded, [], '접속 받기 전에는 PPTX 를 넣지 않는다');
  const r = await seedExampleDocs({ service: s.service, config: s.config, kinds: 'office' });
  assert.deepEqual(r.errors, []); const id = r.seeded[0].id; assert.match(id, /^o[0-9a-f]{12}$/); assert.equal(s.mark().seeded[ID].id, id);
  const v = await s.office.get(s.user, id);
  assert.equal(v.title, '[튜토리얼] PPT 기관서식기능'); assert.deepEqual(v.requests.map((q) => [q.rid, q.by, q.status, q.textHidden]), [[1, '홍길동', 'done', false], [2, '홍길동', 'done', false]]);
  assert.deepEqual(v.proposals.map((p) => [p.pid, p.status, p.by]), [[1, 'pending', '홍길동(예시 답변)']]); assert.deepEqual(v.attachments.map((a) => a.kind), ['skill', 'doc', 'doc']);
  const file = await s.office.store.filePath(id); const before = sha(fs.readFileSync(file));
  assert.equal((await slideTexts(fs.readFileSync(file))).length, 1);
  await s.office.store.apply(id, 1, '홍길동');
  assert.equal(sha(fs.readFileSync(file)), sha(fs.readFileSync(path.join(DIR, 'preview', 'p1.pptx'))));
  await s.office.store.undo(id, 1, '홍길동'); assert.equal(sha(fs.readFileSync(file)), before);
  const again = await seedExampleDocs({ service: s.service, config: s.config }); assert.deepEqual([again.seeded, again.retired], [[], []]); assert.equal(s.office.store.peekAll().length, 1);
});

test('반영 뒤 사본이 없어도 ops 를 다시 적용해 같은 글의 12장이 된다 · 새 판(rev)이면 앞 문서를 examples-retired 로 옮기고 다시 넣는다', { skip: !officeEnabled({ office: { enabled: true } }) && 'GenOffice 묶음이 없다' }, async (t) => {
  const s = await open(t);
  const id = (await seedExampleDocs({ service: s.service, config: s.config })).seeded[0].id;
  fs.rmSync(path.join(s.office.store._docDir(id), 'preview'), { recursive: true });
  await s.office.store.apply(id, 1, '홍길동');
  assert.deepEqual(await slideTexts(fs.readFileSync(await s.office.store.filePath(id))), await slideTexts(fs.readFileSync(path.join(DIR, 'preview', 'p1.pptx'))));
  const next = path.join(s.config.dataDir, 'examples-next'); fs.cpSync(DIR, path.join(next, ID), { recursive: true });
  fs.writeFileSync(path.join(next, ID, 'example.json'), JSON.stringify({ ...bundle(), rev: bundle().rev + 1 }));
  const r = await seedExampleDocs({ service: s.service, config: s.config, dir: next });
  assert.deepEqual(r.errors, []); assert.deepEqual(r.retired.map((x) => [x.exampleId, x.id]), [[ID, id]]); assert.equal(r.seeded.length, 1); assert.notEqual(r.seeded[0].id, id);
  assert.ok(fs.existsSync(path.join(s.config.dataDir, 'examples-retired', id, 'meta.json'))); assert.equal(s.office.store.has(id), false);
});
