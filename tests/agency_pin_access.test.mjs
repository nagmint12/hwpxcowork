// 가상 자료만 쓴다(임시 폴더 · 가짜 문서 서비스 · tests/helpers/agency-fixtures.mjs 의 가상 기관). 서버 시험은 빈 포트·임시 data·모의 AI·MCP v3
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createChat } from '../server/chat.js';
import { setAgencySkill } from '../server/agency-flag.js';
import { startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { makeAgency } from './helpers/agency-fixtures.mjs';

const ADMIN = { name: '관리자', role: 'admin' };
const ED = { name: '편집자', role: 'editor' };
const RD = { name: '읽는이', role: 'editor' };
const OUT = { name: '바깥사람', role: 'editor' };
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
// 가상 단추(판 1: 둘 · 판 2: 하나) — 같은 1번 자리가 판 2 에는 없다
const M1 = [{ name: '가상 제목 상자', kind: 'table', source: 'skeleton', insert: 'skeleton' }, { name: '구역 1 용지·여백', kind: 'page_setup' }];
const M2 = [{ name: '가상 자료 표', kind: 'table', source: 'look', insert: 'table' }];
const S1 = [{ role: '본문', lines: ['가상 사업을 추진함.'] }, { role: '제목', lines: ['가상 사업 계획'] }];

function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agency-pin-'));
  const metas = new Map();
  let n = 0;
  const service = {
    _metaView: (id) => metas.get(id) || null,
    canRead: (user, meta) => user.role === 'admin' || meta.editors.includes(user.name) || meta.readers.includes(user.name),
    canEdit: (user, meta) => user.role === 'admin' || meta.editors.includes(user.name),
    _reqView: () => ({ instructionHidden: false }),
    async addAttachment(docId, { name, bytes, skillRef }) {
      const a = { aid: `a${++n}`, name, size: bytes.length, ...(skillRef ? { skillRef } : {}) };
      metas.get(docId).attachments.push(a);
      return a;
    },
  };
  const chat = createChat({ config: { dataDir: dir, users: [ADMIN, ED, RD, OUT] }, service });
  const doc = (id, { editors = [ED.name], readers = [RD.name] } = {}) => { metas.set(id, { id, kind: 'hwpx', attachments: [], requests: [], editors, readers }); return id; };
  const save = (user, name, body, { sid = null, macros = [], sentences = null } = {}) =>
    chat.putSkillVersion(user, { name, instructions: `## 지침\n- ${body}` }, { archive: Buffer.from(`PK-${name}-${body}`), sid, agency: { format: 'hwpx', ...(sentences ? { sentences } : {}) }, macros });
  return { dir, chat, metas, doc, save, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
/** 폴더 안 모든 파일의 이름·크기·바뀐 시각 — 쓰지 않았는지 견준다 */
function snapshot(dir) {
  const out = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else { const st = fs.statSync(p); out.push(`${path.relative(dir, p)}:${st.size}:${st.mtimeMs}`); } } };
  walk(dir);
  return out.sort();
}
const codeOf = (fn) => { try { fn(); return 'ok'; } catch (e) { return e.code || e.message; } };
const codeOfAsync = async (p) => { try { await p; return 'ok'; } catch (e) { return e.code || e.message; } };

test('최신판과 비교 권한(단위): agency-skill 응답 칸 · 판 지정 · skillWithArchive 문서 맥락 · 매크로·스타일 문 · 검토용 원본 묶음', async (t) => {
  setAgencySkill(true);
  const R = rig();
  t.after(() => { setAgencySkill(false); R.cleanup(); });
  const { chat, doc, save } = R;
  const NAME1 = '가상 보고서 서식'; const NAME2 = '가상 보고서 서식 개정';
  const v1 = save(ED, NAME1, '첫 판', { macros: M1, sentences: S1 });
  assert.equal(v1.version, 1);

  // ① 한 판뿐 + 판 없이 지정 = 예전 응답 그대로(새 칸 없음)
  const D = doc('dPin');
  await chat.setDocAgencySkill(D, ED, v1.id);
  assert.deepEqual(chat.docAgencySkill(D, ED).skill, { id: v1.id, name: NAME1, version: 1, sentences: { roles: 2, on: true } });
  let s = (await chat.setDocAgencySkill(D, ED, v1.id, { version: 1 })).skill;
  assert.deepEqual([s.version, s.pinned, s.fixedVersion, s.versions, s.fixedMacros], [1, undefined, undefined, undefined, undefined]);
  await chat.setDocAgencySkill(D, ED, undefined, { sentences: false });
  assert.deepEqual(chat.docAgencySkill(D, ED).skill.sentences, { roles: 2, on: false });
  const threadFile = path.join(R.dir, 'chat', 'threads', sha256(D).slice(0, 32), 'main.json');
  const prior = JSON.parse(fs.readFileSync(threadFile, 'utf8'));
  prior.settings.agencySkillVersion = 1;
  fs.writeFileSync(threadFile, JSON.stringify(prior));
  const v2 = save(ED, NAME2, '둘째 판', { sid: v1.id, macros: M2 });
  assert.deepEqual([v2.id, v2.version], [v1.id, 2]);
  s = chat.docAgencySkill(D, ED).skill;
  assert.deepEqual(s, { id: v1.id, name: NAME2, version: 2 });
  const D2 = doc('dLatest');
  await chat.setDocAgencySkill(D2, ED, v1.id);
  assert.deepEqual(chat.docAgencySkill(D2, ED).skill, { id: v1.id, name: NAME2, version: 2 });
  // 라이브러리(목록)는 지금 판의 단추만
  assert.deepEqual(chat.listSkills(ED).find((k) => k.id === v1.id).macros, M2);

  s = (await chat.setDocAgencySkill(D, ED, undefined, { sentences: false })).skill;
  assert.deepEqual([s.version, s.fixedVersion, s.sentences], [2, undefined, undefined]);
  await chat.setDocAgencySkill(D, ED, undefined, { sentences: true });
  assert.equal(await codeOfAsync(chat.setDocAgencySkill(D, ED, undefined, { version: 2 })), 'INVALID_CHAT');
  assert.equal(await codeOfAsync(chat.setDocAgencySkill(D, ED, null, { version: 2 })), 'INVALID_CHAT');
  assert.equal(await codeOfAsync(chat.setDocAgencySkill(D, ED, v1.id, { version: 7 })), 'NO_SKILL_VERSION');
  assert.equal(chat.docAgencySkill(D, ED).skill.version, 2, '거절된 지정은 아무것도 바꾸지 않는다');

  // ③ skillWithArchive — 인자 없으면 예전과 같다(지금 판)
  const plain = chat.skillWithArchive(ED, v1.id);
  assert.deepEqual([plain.view.version, String(plain.archive), plain.skill.version], [2, `PK-${NAME2}-둘째 판`, 2]);
  assert.equal(plain.view.latest, undefined);
  assert.equal(codeOf(() => chat.skillWithArchive(ED, v1.id, { docId: D, version: 1 })), 'STALE_SKILL');
  assert.deepEqual(plain.previousVersions, [1]);
  const old = chat.skillForComparison(ED, v1.id, 2, 1);
  assert.equal(String(old.archive), `PK-${NAME1}-첫 판`);
  assert.deepEqual([old.version, old.name], [1, NAME1]);
  assert.ok(!('archiveFile' in old));
  assert.ok(!JSON.stringify(old).includes(NAME2));
  assert.equal(codeOf(() => chat.skillForComparison(ED, v1.id, 2, 2)), 'NO_SKILL_VERSION');
  assert.equal(codeOf(() => chat.skillForComparison(ED, v1.id, 1, 1)), 'STALE_SKILL');
  assert.equal(chat.skillWithArchive(ED, v1.id, { docId: D }).view.version, 2);
  assert.equal(chat.skillWithArchive(ED, v1.id, { docId: D2 }).view.version, 2, '지금 판을 따르는 문서 = 지금 판');
  assert.equal(chat.skillWithArchive(ED, v1.id, { docId: D, version: 2 }).view.version, 2, '지금 판은 문서 맥락에서도 연다');
  assert.equal(chat.skillWithArchive(ED, v1.id, { docId: D, version: '2' }).view.version, 2);
  const D3 = doc('dNone');
  const Dp = doc('dPrivate');
  await chat.setDocAgencySkill(Dp, ED, v1.id, { version: 2 });
  R.metas.get(Dp).editors = []; R.metas.get(Dp).readers = [];   // 편집자가 그 문서에서 빠짐(볼 수도 없음)
  assert.equal(codeOf(() => chat.skillWithArchive(ED, v1.id, { version: 1 })), 'STALE_SKILL');
  assert.equal(codeOf(() => chat.skillWithArchive(ED, v1.id, { docId: D2, version: 1 })), 'STALE_SKILL');
  assert.equal(codeOf(() => chat.skillWithArchive(ED, v1.id, { docId: D3 })), 'STALE_SKILL');
  assert.equal(codeOf(() => chat.skillWithArchive(ED, v1.id, { docId: D3, version: 1 })), 'STALE_SKILL');
  assert.equal(codeOf(() => chat.skillWithArchive(ED, v1.id, { docId: Dp, version: 1 })), 'FORBIDDEN');
  assert.equal(codeOf(() => chat.skillWithArchive(ED, v1.id, { docId: 'dMissing', version: 1 })), 'NO_DOC');
  assert.equal(codeOf(() => chat.skillWithArchive(OUT, v1.id, { docId: D, version: 1 })), 'NO_SKILL', '남의 개인 skill 은 보이지 않는다');
  assert.equal(codeOf(() => chat.skillWithArchive(ED, v1.id, { docId: D, version: 0 })), 'INVALID_CHAT');
  assert.match((() => { try { chat.skillWithArchive(ED, v1.id, { docId: D2, version: 1 }); } catch (e) { return e.message; } return ''; })(), /받은 판 1 · 최신판 2/);

  // ② 매크로 문 — 문서 없이 앞 판 = 예전처럼 409 · 맥락이 맞지 않으면 409 · 볼 수 없는 문서 403 · 없는 문서 404
  assert.equal(await codeOfAsync(chat.readMacro(ED, v1.id, 0, 1)), 'STALE_SKILL');
  assert.equal(await codeOfAsync(chat.readMacro(ED, v1.id, 0, 1, { docId: D2 })), 'STALE_SKILL');
  assert.equal(await codeOfAsync(chat.readMacro(ED, v1.id, 0, 1, { docId: D3 })), 'STALE_SKILL');
  assert.equal(await codeOfAsync(chat.readMacro(ED, v1.id, 0, 3, { docId: D })), 'STALE_SKILL', '임의 판');
  assert.equal(await codeOfAsync(chat.readMacro(ED, v1.id, 0, 1, { docId: Dp })), 'FORBIDDEN');
  assert.equal(await codeOfAsync(chat.readMacro(ED, v1.id, 0, 1, { docId: 'dMissing' })), 'NO_DOC');
  assert.equal(await codeOfAsync(chat.applyMacro(ED, v1.id, 0, 1, Buffer.from('x'), 's0/p0#t0')), 'STALE_SKILL');
  assert.equal(await codeOfAsync(chat.applyMacro(ED, v1.id, 0, 1, Buffer.from('x'), 's0/p0#t0', { docId: D2 })), 'STALE_SKILL');
  const errOf = async (p) => { try { await p; return null; } catch (e) { return e; } };
  for (const e of [await errOf(chat.readMacro(ED, v1.id, 1, 2)), await errOf(chat.readMacro(ED, v1.id, 1, 2, { docId: D }))]) {
    assert.equal(e?.code, 'NO_MACRO'); assert.match(e.message, /받은 번호 1 · 매크로 1개/);
  }
  assert.equal(await codeOfAsync(chat.readMacro(ED, v1.id, 1, 1, { docId: D })), 'STALE_SKILL');
  assert.equal(await codeOfAsync(chat.agencyRoleStyles(ED, v1.id, D2, 1)), 'STALE_SKILL');
  assert.equal(await codeOfAsync(chat.agencyRoleStyles(ED, v1.id, D3, 1)), 'STALE_SKILL');
  assert.equal(await codeOfAsync(chat.agencyRoleStyles(ED, v1.id, D, 1)), 'STALE_SKILL');
  assert.equal(chat.assignedSkillAid(D), null, '아직 첨부 없음(이때만 부른다)');
  const snap = snapshot(R.dir);
  const got = chat.assignedAgencyArchive(D);
  assert.deepEqual(Object.keys(got).sort(), ['bytes', 'sha']);
  assert.equal(String(got.bytes), `PK-${NAME2}-둘째 판`, '최신판의 묶음');
  assert.equal(got.sha, sha256(got.bytes));
  assert.equal(String(chat.assignedAgencyArchive(D2).bytes), `PK-${NAME2}-둘째 판`, '판을 따르는 문서 = 지금 판');
  assert.equal(String(chat.assignedAgencyArchive(D, ED).bytes), `PK-${NAME2}-둘째 판`, '보는 사람을 주면 그 사람의 공개 범위로');
  assert.equal(chat.assignedAgencyArchive(D, RD), null, '그 문서를 볼 수 있어도 남의 개인 skill 은 보이지 않는다');
  assert.equal(chat.assignedAgencyArchive(D, OUT), null, '그 문서를 볼 수 없는 사람');
  assert.equal(chat.assignedAgencyArchive(D3), null, '지정 없음');
  assert.equal(chat.assignedAgencyArchive('dMissing'), null, '없는 문서');
  assert.equal(chat.assignedAgencyArchive(Dp), null, '개인 skill 의 주인이 그 문서에서 빠지면 쓰지 않는다');
  assert.deepEqual(snapshot(R.dir), snap, '파일을 쓰지 않는다');
  assert.deepEqual(R.metas.get(D).attachments, [], '문서 첨부를 붙이지 않는다');
  // 공용 skill 은 누구에게나 보이는 범위 — 주인이 그 문서에서 빠져도 쓴다
  const shared = chat.createSkill(ED, { name: '가상 공용 서식', instructions: '공용 첫 판', scope: 'shared' }, { archive: Buffer.from('PK-가상공용-1'), extra: { agency: { format: 'hwpx' } } });
  const Ds = doc('dShared');
  await chat.setDocAgencySkill(Ds, ED, shared.id);
  R.metas.get(Ds).editors = [];
  assert.equal(String(chat.assignedAgencyArchive(Ds).bytes), 'PK-가상공용-1');
  assert.equal(codeOf(() => chat.skillForComparison(RD, shared.id, 1, 1)), 'FORBIDDEN');
  assert.deepEqual(chat.skillWithArchive(RD, shared.id).previousVersions, []);
  setAgencySkill(false);
  assert.equal(chat.assignedAgencyArchive(D), null, '기관 서식이 꺼져 있으면 null');
  setAgencySkill(true);

  const D4 = doc('dAssign');
  await assert.rejects(chat.assignAgencySkill(D4, ED, v1.id, { version: 1 }), { code: 'STALE_SKILL' });
  assert.equal(chat.docAgencySkill(D4, ED).skill, null);
  const as = await chat.assignAgencySkill(D4, ED, v1.id, { version: 2 });
  assert.equal(as.assigned.version, 2);
  assert.ok(as.attachment_id && chat.assignedSkillAid(D4) === as.attachment_id);
  assert.deepEqual(chat.docAgencySkill(D4, ED).skill, { id: v1.id, name: NAME2, version: 2 });
  s = (await chat.setDocAgencySkill(D, ED, v1.id)).skill;
  assert.deepEqual([s.fixedVersion, s.pinned, s.fixedMacros, s.name], [undefined, undefined, undefined, NAME2]);
  assert.equal(await codeOfAsync(chat.readMacro(ED, v1.id, 0, 1, { docId: D })), 'STALE_SKILL');
  assert.equal(codeOf(() => chat.skillWithArchive(ED, v1.id, { docId: D, version: 1 })), 'STALE_SKILL');
});

test('임시 서버(MCP v3)에서 최신 매크로·스타일만 적용하고 이전 판은 비교한다', { timeout: 300000 }, async (t) => {
  setAgencySkill(true);
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const m = await connectV3(srv, 'a');
  t.after(async () => { await m.close(); await srv.stop(); setAgencySkill(false); });
  const A = srv.api('a');
  const exBytes = makeAgency('A').bytes;
  const ex = await uploadDoc(srv.base, srv.tokens.a, exBytes, '가상A 예시.hwpx');
  const NAME = '가상A 최신판';
  const learn = async (text, op, skills = ['b:agency-learn']) => {
    const s = await A(`/api/docs/${ex.id}/chat/send`, { method: 'POST', body: { text, mode: 'edit', route: 'queue', skills } });
    const rid = s.thread.turns.at(-1).rid;
    await m.task(ex.id, rid);
    const r = await m.edit(ex.id, [op], { rid, attempt: 1, done: '저장했습니다' });
    assert.ok(!r.failed?.length, JSON.stringify(r));
    return (await A('/api/chat/skills')).skills.find((k) => k.name === NAME);
  };
  // 판 1: 제목 상자 뼈대 + 자료 표 꼴 · 역할 스타일 하나 / 판 2: 제목 상자·자료 표 뼈대(꼴 없음) · 역할 스타일 둘
  const k1 = await learn(`이 문서로 기관 서식 skill 을 만들어 줘 — ${NAME}`, { op: 'skill_save', name: NAME, instructions: '## 톤앤매너\n- 개조식',
    styles: [{ name: '가상A 1수준', from: 's0/p2' }],
    skeletons: [{ name: '제목 상자', from: 's0/p1', use: '문서 맨 앞' }], tables: [{ name: '자료 표', from: 's0/p13' }] });
  // [2026-12-15] /서식학습은 새 skill — 같은 skill 의 새 판은 이름을 적은 고치기 요청의 skill_update
  const k2 = await learn(`「${NAME}」 을 이 문서로 다시 배워 줘`, { op: 'skill_update', skill: k1.id, instructions: '## 톤앤매너\n- 서술식',
    styles: [{ name: '가상A 1수준', from: 's0/p2' }, { name: '가상A 2수준', from: 's0/p3' }],
    tables: [], skeletons: [{ name: '제목 상자', from: 's0/p1', use: '문서 맨 앞' }, { name: '자료 표', from: 's0/p13', use: '붙임 자료 표' }] }, ['b:agency-relearn']);
  assert.equal(k2.id, k1.id);
  assert.deepEqual([k1.version, k2.version], [1, 2], '같은 이름으로 다시 배우면 새 판');
  const key = (x) => JSON.stringify([x.name, x.kind, x.source || null]);
  const i = k1.macros.findIndex((x, j) => !k2.macros[j] || key(x) !== key(k2.macros[j]));
  assert.ok(i >= 0, `판마다 단추가 다르다 — ${JSON.stringify([k1.macros.map(key), k2.macros.map(key)])}`);

  const d = await uploadDoc(srv.base, srv.tokens.a, exBytes, '최신판 문서.hwpx');
  const other = await uploadDoc(srv.base, srv.tokens.a, exBytes, '다른 문서.hwpx');
  const D = `/api/docs/${d.id}`;
  // 판 없이 지정 = 지금 판을 따름
  const put0 = (await A(`${D}/agency-skill`, { method: 'PUT', body: { sid: k1.id } })).skill;
  assert.deepEqual(put0, { id: k1.id, version: 2, name: NAME });
  const put1 = await A.res(`${D}/agency-skill`, { method: 'PUT', body: { sid: k1.id, version: 1 } });
  assert.equal(put1.status, 409);
  assert.deepEqual((await A(`${D}/agency-skill`)).skill, put0);
  const delta = await A(`/api/chat/skills/${k1.id}/agency/compare?version=2&previous=1`);
  assert.equal(delta.instructionsChanged, true);
  assert.ok(delta.changes.some(c => c.group === '역할' && c.key === '가상A 2수준' && !c.before));
  assert.ok(delta.changes.some(c => c.group === '표' && c.key === '자료 표' && !c.after));
  assert.ok(delta.changes.some(c => c.group === '뼈대' && c.key === '자료 표' && !c.before));
  assert.deepEqual((await A('/api/chat/skills')).skills.find((x) => x.id === k1.id).macros, k2.macros, '라이브러리는 늘 지금 판');
  assert.equal((await A(`${D}/agency-skill`, { method: 'PUT', body: { sentences: false } })).skill.version, 2);
  assert.equal((await A.res(`${D}/agency-skill`, { method: 'PUT', body: { version: 2 } })).status, 400, 'sid 없이 판만');
  assert.equal((await A.res(`${D}/agency-skill`, { method: 'PUT', body: { sid: k1.id, version: 'x' } })).status, 400);
  assert.equal((await A.res(`${D}/agency-skill`, { method: 'PUT', body: { sid: k1.id, version: 9 } })).status, 404);
  assert.equal((await A(`${D}/agency-skill`)).skill.version, 2);
  const M = (v, extra = '') => `/api/chat/skills/${k1.id}/macros/${i}?version=${v}${extra}`;
  assert.equal((await A.res(M(1, `&doc=${d.id}`))).status, 409);
  if (k2.macros[i]) {
    const latest = await A.res(M(2, `&doc=${d.id}`));
    assert.equal(latest.status, 200, JSON.stringify(latest.data));
    if (k2.macros[i].kind === 'table') assert.deepEqual(latest.data, { kind: 'table', source: k2.macros[i].source, insert: k2.macros[i].insert }, '판 2 의 그 단추');
  }
  // 거절: 문서 없이 앞 판 · 그 서식이 지정되지 않은 문서 · 임의 판 · 없는 문서
  assert.equal((await A.res(M(1))).status, 409, '문서 맥락 없이 앞 판');
  assert.equal((await A.res(M(1, `&doc=${other.id}`))).status, 409, '다른 문서');
  assert.equal((await A.res(M(3, `&doc=${d.id}`))).status, 409, '임의 판');
  assert.equal((await A.res(M(1, '&doc=nope-doc'))).status, 404, '없는 문서');
  const ti = [k1.macros.findIndex((x) => x.kind === 'table' && x.source === 'look'), k1.macros.findIndex((x) => x.kind === 'table' && String(x.name).startsWith('자료 표'))].find((n) => n >= 0);
  assert.ok(ti >= 0, JSON.stringify(k1.macros));
  const AP = (v, extra = '') => `/api/chat/skills/${k1.id}/macros/${ti}/apply?version=${v}&table=${encodeURIComponent('s0/p13#t0')}${extra}`;
  const ap = await A.res(AP(1, `&doc=${d.id}`), { method: 'POST', body: exBytes });
  assert.equal(ap.status, 409, String(ap.data));
  assert.equal((await A.res(AP(1), { method: 'POST', body: exBytes })).status, 409, '문서 맥락 없이 앞 판');
  assert.equal((await A.res(AP(1, `&doc=${other.id}`), { method: 'POST', body: exBytes })).status, 409);
  const ST = (docId, v) => `/api/docs/${docId}/agency-skill/${encodeURIComponent(k1.id)}/styles?version=${v}`;
  assert.equal((await A.res(ST(d.id, 1))).status, 409);
  assert.equal((await A.res(ST(d.id, 'x'))).status, 400);
  const st2 = await A(ST(d.id, 2));
  assert.deepEqual(st2.skill, { id: k1.id, version: 2 });
  assert.ok(st2.names.includes('가상A 1수준') && st2.names.includes('가상A 2수준'), `판 2 의 역할 스타일 — ${JSON.stringify(st2.names)}`);
  assert.equal((await A.res(ST(other.id, 1))).status, 409);

  const put2 = (await A(`${D}/agency-skill`, { method: 'PUT', body: { sid: k1.id, version: 2 } })).skill;
  assert.deepEqual([put2.version, put2.pinned, put2.fixedVersion, put2.fixedMacros], [2, undefined, undefined, undefined]);
  assert.equal((await A.res(M(1, `&doc=${d.id}`))).status, 409);
  const as = await m.edit(d.id, [{ op: 'skill_assign', skill: k1.id, version: 1 }]);
  assert.ok(as.failed?.length, JSON.stringify(as));
  assert.equal((await A(`${D}/agency-skill`)).skill.version, 2);
  assert.equal((await A.res(M(1, `&doc=${d.id}`))).status, 409);
  const put3 = (await A(`${D}/agency-skill`, { method: 'PUT', body: { sid: k1.id } })).skill;
  assert.deepEqual([put3.fixedVersion, put3.pinned, put3.versions], [undefined, undefined, undefined]);
  assert.equal((await A.res(M(1, `&doc=${d.id}`))).status, 409);
});
