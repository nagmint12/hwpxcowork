// 기본 포함 문서 '[예시] 데이터로 읽는 대학과 AI (가상보고서)'(2026-12-30 사용자 지시) — 반영 직전으로 들어가 모두 반영되고, 로고·원래 간행물·사람 이름이 남지 않는다.
// 목적: 1.0.0 의 넷째 기본 예시가 [반영]으로 끝까지 들어가고(실패 0) 서식 묶음 압축 속까지 로고·간행물 이름·계정 이름이 없는지 지킨다
// 묶음 server/examples/example-data-ai-report 는 scripts/build-example-tutorial-doc.mjs example-data-ai-report 가 예시 답(scripts/example-sources/data-ai-report.json —
// 운영 문서의 실제 AI 답)으로 만든다. 본문 글·표·참고문헌은 사용자 지시로 원래 보고서 그대로라, 본문에 인용한 기관 이름은 검사하지 않는다. 실제 AI·웹을 부르지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { Service } from '../server/service.js';
import { TutorialStore as Store } from '../server/tutorial-store.js';
import { seedExampleDocs, seedIds, EXAMPLES_DIR } from '../server/example-docs.js';
import { setAgencySkill } from '../server/agency-flag.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ID = 'example-data-ai-report'; const BUNDLE = path.join(EXAMPLES_DIR, ID); const TITLE = '[예시] 데이터로 읽는 대학과 AI (가상보고서)';
const SOURCE = path.join(ROOT, 'scripts', 'example-sources', 'data-ai-report.json');
const admin = { name: '홍길동', role: 'admin', token: 'admin-token' };
// 어디에도 없어야 하는 것: 사람·계정·이 PC 경로, 작업 메모의 로고 글
const PRIVATE = /공유자|arinshwith|nagmint|cowork-server|[A-Za-z]:[\\/]+Users[\\/]+Nag|[Dd]:[\\/]+claude|content="text">Nag<|가려 두었으니|\[AI 작업/;
// 서식 묶음(.skill)·요약에 없어야 하는 것: 원래 간행물·기관
const ORIGIN = /교육부|한국교육개발원|한국연구재단|KEDI|kedi|BK21|우리 교육|academyinfo/;
// 지운 로고 그림(원본 예시의 BinData) — 바이트가 같은 그림이 어디에도 없어야 한다
const LOGOS = new Set(['0fc18637a0dfaba2e37a771759e59e634cbac70b14ed56303d52f24614ed3e3d', '860496eece199019fb80b0f8663684b02dd8c75af546377a2035480ab514a8c9', '982d256cdc0eb734d3c92a654cf86a8a781cd843ccba2ef11dea2f49b686632a', 'b46c9d07604feba862e8b956066cdacfd600475383d0d2fc309cf80d2171c8ec', 'f14d08b504f1b5073404cb1eacb2c53e8314b27337fc2cedad757cf12e232b91']);

/** 압축 속까지 [이름, 바이트] */
async function entries(name, bytes, out = []) {
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) { const z = await JSZip.loadAsync(bytes); for (const e of Object.values(z.files)) { out.push([`${name}!${e.name}#이름`, Buffer.from(e.name)]); if (!e.dir) await entries(`${name}!${e.name}`, await e.async('nodebuffer'), out); } } else out.push([name, bytes]);
  return out;
}

test('묶음: 처음 넣는 넷째 · 모두 대기 · 로고·원래 간행물·사람 이름 0건(압축 속까지)', async () => {
  assert.equal(seedIds()[3], ID); assert.equal(seedIds()[2], 'example-cowork-paper');
  const b = JSON.parse(fs.readFileSync(path.join(BUNDLE, 'example.json'), 'utf8')); const src = JSON.parse(fs.readFileSync(SOURCE, 'utf8'));
  assert.equal(b.title, TITLE); assert.deepEqual(b.requires, ['agencySkill']); assert.equal(b.requests.length, 1);
  const r = b.requests[0]; assert.equal(r.instruction, src.instruction); assert.equal(r.summary, src.summary); assert.equal(r.by, '{{OWNER}}'); assert.doesNotMatch(r.summary, /로고|회색 칸|메모/);
  assert.equal(b.proposals.length, 96); assert.ok(b.proposals.every((p) => p.status === 'pending' && p.by === '{{OWNER}}(예시 답변)'));
  assert.deepEqual(r.attachmentInfo.map((a) => a.name), ['데이터 풀이 보고서 서식.skill']);
  const files = [...await entries('data-ai-report.json', fs.readFileSync(SOURCE)), ...await entries('format.skill', fs.readFileSync(path.join(path.dirname(SOURCE), src.attachments[0].file)))];
  for (const f of ['example.json', 'base.hwpx', ...fs.readdirSync(path.join(BUNDLE, 'attachments')).map((x) => `attachments/${x}`)]) await entries(f, fs.readFileSync(path.join(BUNDLE, f)), files);
  let images = 0;
  for (const [name, bytes] of files) {
    if (/\.(png|jpe?g|bmp|gif)$/i.test(name)) { images += 1; assert.ok(!LOGOS.has(crypto.createHash('sha256').update(bytes).digest('hex')), `${name}: 지운 그림이 남았다`); continue; }
    const text = bytes.toString('utf8'); assert.doesNotMatch(text, PRIVATE, name);
    if (/\.skill|^attachments\/a1\.|^base\.hwpx/.test(name)) { assert.doesNotMatch(text, ORIGIN, name); assert.doesNotMatch(text.replace(/<[^>]+>/g, ''), ORIGIN, `${name} 의 글`); }
  }
  assert.ok(images >= 6, `그림 ${images}개를 보았다`);
});

test('넣고 [남은 n건 반영] — 실패 0, 표 10·그림 1, 표지의 가상 표시, 원래 보고서의 글 그대로', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-example-data-ai-'));
  t.after(() => { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); setAgencySkill(false); });
  const config = { root: ROOT, configFile: path.join(tmp, 'config.json'), dataDir: path.join(tmp, 'data'), ai: {}, agents: {}, users: [admin], tutorial: { enabled: false }, examples: { seed: true, ids: [ID] }, experiments: { agencySkill: true } };
  fs.mkdirSync(config.dataDir, { recursive: true }); const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, config, hub: { broadcast() {}, broadcastAll() {} }, ai: { enabled: false } }); setAgencySkill(true);
  const out = await seedExampleDocs({ service, config }); assert.deepEqual(out.errors, []); const { id } = out.seeded[0];
  const meta = service._meta(id); assert.equal(meta.title, TITLE); assert.ok(meta.requests.every((r) => r.by === admin.name));
  const res = await service.resolveRequest(id, meta.requests[0].rid, { apply: 'rest' }, admin);
  assert.deepEqual(res.counts, { adopted: 0, applied: 96, rejected: 0, failed: 0 });
  assert.equal(service._meta(id).proposals.filter((p) => p.status === 'pending').length, 0);
  const doc = await store.doc(id); assert.equal(doc.sections.length, 1, '구역이 나뉘면 표지 앞에 빈 쪽이 생긴다');
  const ps = doc.paragraphs({ view: 'final' }).map((p) => p.text); const text = ps.join('\n');
  assert.equal(ps.filter((x) => x === '기능 소개용 가상 보고서').length, 1, '첫 쪽의 가상 표시 한 줄');
  for (let n = 1; n <= 10; n += 1) assert.match(text, new RegExp(`^표 ${n} `, 'm'), `표 ${n}`);
  assert.match(text, /^그림 1 /m); assert.match(text, /30,722명을 분석한 결과/); assert.match(text, /^참고자료$/m); assert.match(text, /Kestin 외\(2025\)/);
  assert.doesNotMatch(text, /BK21|우리 교육|\{\{/, '예시 서식의 자리 글이 남지 않는다');
  const xml = await (await JSZip.loadAsync(store.currentBytes(id))).file('Contents/content.hpf').async('string'); assert.doesNotMatch(xml, PRIVATE);
});
