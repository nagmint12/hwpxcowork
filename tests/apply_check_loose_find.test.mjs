// [hwpx-cowork] 2026-12-18 기관서식 샘플 30개 평가 W2 — 찾기(find)를 보통 빈칸으로 적은 바꿈이 고정폭 빈칸(U+2007) 문단에서 제안은 되는데(doc.find 느슨한 찾기 —
// 12-15), [모두 반영]·dry_run 반영 검사·fill 의 원본 사본 반영(server/service.js _orderedApplier)이 자리 글을 글 그대로만 견줘 STALE '처음 고른 수정 대상이
// 달라졌습니다'(샘플 27: 「-⌴고용계약종료」·「입⌴･⌴이직자」 4번). 고친 뒤: 같은 문단의 바꿈 둘을 함께 반영해도 맞는다.
// 글은 모두 지어낸 것이다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HwpxDoc } from '../engine/doc.js';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { docBytesSync } from '../engine/toc.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
const FW = '\u2007';
const para = (t) => `<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run></hp:p>`;

async function setup(t, paragraphs) {
  const doc = await HwpxDoc.load(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
  const sec = doc.sections[0]; const x = sec.xml;
  const ps = [...x.matchAll(/<hp:p\b[\s\S]*?<\/hp:p>/g)]; const end = ps.at(-1).index + ps.at(-1)[0].length;
  sec.load(x.slice(0, end) + paragraphs.map(para).join('') + x.slice(end));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-loose-apply-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config: { dataDir: path.join(tmp, 'd'), configFile: path.join(tmp, 'c.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false } }, ai: { enabled: false } });
  const docId = store.create({ fileName: 'chars.hwpx', bytes: Buffer.from(docBytesSync(doc)), by: user.name }).id;
  const rid = (await service.createRequest(docId, { kind: 'instruct', instruction: '특수 부호', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request.rid;
  await service.agentTake(user, 'codex', 'sess-1', { docId, rid });
  const edit = async (ops, extra = {}) => service.agentEdit(docId, { rid, ops, ...extra }, user, 'codex');
  const paraWith = async (needle) => { const d = await store.doc(docId); return d.paragraphs().find((p) => p.text.includes(needle)); };
  const xmlOf = async (ref) => { const d = await store.doc(docId); const r = d.resolve(ref); return r.sec.xml.slice(r.p.start, r.p.end); };
  return { store, service, docId, rid, edit, paraWith, xmlOf };
}

test('[모두 반영]·dry_run 반영 검사: 보통 빈칸으로 적은 find 가 고정폭 빈칸 자리를 바꾼다(같은 문단 둘·되풀이 둘째)', async (t) => {
  const s = await setup(t, ['-<hp:fwSpace/>고용계약종료 및 입<hp:fwSpace/>･<hp:fwSpace/>이직자 현황, 입<hp:fwSpace/>･<hp:fwSpace/>이직자 비율']);
  const p = await s.paraWith('고용계약종료');
  const ops = [
    { op: 'replace', at: p.ref, find: '- 고용계약종료', with: '- 근로계약종료' },
    { op: 'replace', at: p.ref, find: '입 ･ 이직자', occurrence: 2, with: '입직자' },
  ];
  const dry = await s.edit(ops, { dryRun: true });
  assert.deepEqual(dry.failed || [], [], JSON.stringify(dry.failed));
  assert.deepEqual(dry.apply_failed || [], [], JSON.stringify(dry.apply_failed));
  const saved = await s.edit(ops);
  assert.deepEqual(saved.failed || [], [], JSON.stringify(saved.failed));
  const res = await s.service.resolveRequest(s.docId, s.rid, { apply: 'rest' }, user);
  assert.ok(res.results.length === 2 && res.results.every((r) => r.ok), JSON.stringify(res.results).slice(0, 800));
  // 새 글(with)은 적은 글자 그대로(보통 빈칸 — 12-15 규칙), 바꾸지 않은 첫 「입⌴･⌴이직자」는 고정폭 빈칸 그대로
  assert.equal((await s.paraWith('근로계약종료')).text, `- 근로계약종료 및 입${FW}･${FW}이직자 현황, 입직자 비율`);
});
