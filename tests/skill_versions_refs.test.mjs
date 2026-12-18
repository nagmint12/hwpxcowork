// tests/skill_versions_refs.test.mjs — 기관 서식 skill 의 판과 정확한 가리킴(2026-12-10 레인 L — 사용자 지시).
//  ② 가리킴: 이름이 비슷한 skill 이 여럿이어도 지시의 id·/명령·「이름」·이름 전체·판을 정확히 집는다. 같은 이름은 id 로만 — 골라 쓰지 않고 알린다
//  ③ 성능: 지시에 skill 이 보이지 않으면 아무것도 싣지 않는다(null), 기관 서식이 꺼져 있으면 보지 않는다
// 서버는 띄우지 않는다 — 대화 저장소(server/chat.js)를 임시 폴더 + 가짜 문서 서비스로 돌린다(요청 내용 brief 는 tests/format_index.test.mjs 꼴의 서버 시험에서)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createChat } from '../server/chat.js';
import { setAgencySkill } from '../server/agency-flag.js';
import { findSkillRefs, splitSkillKey, similarSkills } from '../server/skill-refs.js';

const ADMIN = { name: '관리자', role: 'admin' };
const ED = { name: '편집자', role: 'editor' };
const AG = { format: 'hwpx' };

function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-ver-'));
  const metas = new Map();
  let n = 0;
  const bytesOf = new Map();
  const service = {
    _metaView: (id) => metas.get(id) || null,
    canEdit: () => true,
    _reqView: () => ({ instructionHidden: false }),
    async addAttachment(docId, { name, bytes, skillRef }) {
      const a = { aid: `a${++n}`, name, size: bytes.length, ...(skillRef ? { skillRef } : {}) };
      metas.get(docId).attachments.push(a); bytesOf.set(a.aid, Buffer.from(bytes).toString());
      return a;
    },
  };
  const chat = createChat({ config: { dataDir: dir, users: [ADMIN, ED] }, service });
  const doc = (id, attachments = []) => { metas.set(id, { id, kind: 'hwpx', attachments: [...attachments], requests: [] }); return id; };
  const learn = (user, name, body, extra = {}) => chat.putSkillVersion(user, { name, instructions: `## 지침\n- ${body}`, ...extra }, { archive: Buffer.from(`PK-${name}-${body}`), agency: AG });
  return { dir, chat, metas, doc, learn, bytesOf, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('재학습 후 이전 첨부는 적용하지 않고 과거 지침과 묶음은 비교용으로 보존한다', async (t) => {
  setAgencySkill(true);
  const R = rig();
  t.after(() => { setAgencySkill(false); R.cleanup(); });
  const { chat, doc, learn, bytesOf } = R;
  const NAME = '가상대 학위논문서식';
  const v1 = learn(ADMIN, NAME, '첫 판');
  assert.equal(v1.version, 1);

  // 예전 꼴 첨부(이름·크기만 — skillRef 없음)가 붙은 문서: 운영의 옛 문서
  const legacy = doc('dLegacy', [{ aid: 'old1', name: v1.archive?.name || '가상대-학위논문서식.skill', size: Buffer.from(`PK-${NAME}-첫 판`).length }]);
  await chat.setDocAgencySkill(legacy, ADMIN, v1.id);
  assert.equal(chat.assignedSkillAid(legacy), null, '이름과 크기만 같으면 현재 묶음으로 단정하지 않는다');

  const D1 = doc('d1');
  const a1 = await chat.assignAgencySkill(D1, ADMIN, NAME);
  assert.deepEqual([a1.assigned.id, a1.assigned.version], [v1.id, 1]);
  const aid1 = chat.assignedSkillAid(D1);
  assert.equal(aid1, a1.attachment_id);
  assert.deepEqual(R.metas.get(D1).attachments[0].skillRef, { id: v1.id, version: 1, sha: R.metas.get(D1).attachments[0].skillRef.sha }, '붙인 묶음에 skill·판을 적는다');

  // 새로 배우기 = 새 판 — 앞 판은 history 에
  const v2 = learn(ADMIN, NAME, '둘째 판');
  assert.equal(v2.version, 2);
  const hist = path.join(R.dir, 'chat', 'skills', 'history');
  assert.ok(fs.existsSync(path.join(hist, `${v1.id}.v1.json`)) && fs.existsSync(path.join(hist, `${v1.id}.v1.skill`)), '앞 판의 기록·묶음을 남긴다');

  assert.equal(chat.assignedSkillAid(D1), null);
  assert.equal(chat.assignedSkillAid(legacy), null);
  assert.equal(String(chat.assignedAgencyArchive(D1, ADMIN).bytes), `PK-${NAME}-둘째 판`);
  // 새 요청은 지금 판을 붙인다(docSkillAttachments) → 그 문서는 지금 판
  const got = await chat.docSkillAttachments(D1, ADMIN);
  assert.equal(got.length, 1);
  assert.notEqual(got[0], aid1);
  assert.equal(chat.assignedSkillAid(D1), got[0], '새 요청 뒤에는 지금 판');
  assert.equal(bytesOf.get(got[0]), `PK-${NAME}-둘째 판`);
  assert.match(chat.docContextFor(R.metas.get(D1), { by: ADMIN.name }).instructions, /둘째 판/);

  const D2 = doc('d2');
  await assert.rejects(chat.assignAgencySkill(D2, ADMIN, v1.id, { version: 1 }), { code: 'STALE_SKILL' });
  assert.deepEqual(R.metas.get(D2).attachments, []);
  const a2 = await chat.assignAgencySkill(D2, ADMIN, v1.id, { version: 2 });
  assert.equal(bytesOf.get(a2.attachment_id), `PK-${NAME}-둘째 판`);
  assert.equal(chat.docAgencySkill(D2, ADMIN).skill.version, 2);
  const old = chat.skillForComparison(ADMIN, v1.id, 2, 1);
  assert.equal(String(old.archive), `PK-${NAME}-첫 판`);
  assert.match(old.instructions, /첫 판/);
  const v3 = learn(ADMIN, NAME, '셋째 판');
  assert.equal(v3.version, 3);
  assert.equal(chat.assignedSkillAid(D2), null);
  const again = await chat.docSkillAttachments(D2, ADMIN);
  assert.notEqual(again[0], a2.attachment_id);
  assert.equal(bytesOf.get(again[0]), `PK-${NAME}-셋째 판`);
  const ctx = chat.docContextFor(R.metas.get(D2), { by: ADMIN.name }).instructions;
  assert.match(ctx, /셋째 판/); assert.doesNotMatch(ctx, /첫 판/);

  // 지시 글 꼴('「이름」 판 2')도 받는다 · 없는 판은 있는 판을 알린다
  const D3 = doc('d3');
  await assert.rejects(chat.assignAgencySkill(D3, ADMIN, `「${NAME}」 판 2`), { code: 'STALE_SKILL' });
  const a3 = await chat.assignAgencySkill(D3, ADMIN, `「${NAME}」 판 3`);
  assert.equal(a3.assigned.version, 3);
  assert.equal(bytesOf.get(a3.attachment_id), `PK-${NAME}-셋째 판`);
  await assert.rejects(chat.assignAgencySkill(doc('d4'), ADMIN, NAME, { version: 9 }), (e) => e.code === 'NO_SKILL_VERSION' && /있는 판: 1, 2, 3/.test(e.message));

  // 지침만 고침 = 새 판(묶음 사본은 두지 않는다 — 그 판은 같은 묶음을 쓴다)
  const v4 = chat.updateSkill(ADMIN, v1.id, { instructions: '## 지침\n- 넷째 판 지침' });
  assert.equal(v4.version, 4);
  assert.ok(fs.existsSync(path.join(hist, `${v1.id}.v3.json`)));
  assert.ok(!fs.existsSync(path.join(hist, `${v1.id}.v3.skill`)), '묶음이 그대로면 사본 없음');
  const D5 = doc('d5');
  const a5 = await chat.assignAgencySkill(D5, ADMIN, NAME);
  assert.equal(bytesOf.get(a5.attachment_id), `PK-${NAME}-셋째 판`, '같은 묶음을 쓰는 지침 갱신');
  assert.match(chat.docContextFor(R.metas.get(D5), { by: ADMIN.name }).instructions, /넷째 판/);
  assert.match(chat.skillForComparison(ADMIN, v1.id, 4, 3).instructions, /셋째 판/);
  assert.equal(chat.assignedSkillAid(D2), again[0], '묶음 해시가 같으면 그대로 쓴다');
  await chat.setDocAgencySkill(D2, ADMIN, v1.id);
  assert.equal(chat.docAgencySkill(D2, ADMIN).skill.pinned, undefined);
  await chat.setDocAgencySkill(D2, ADMIN, null);
  assert.equal(chat.docAgencySkill(D2, ADMIN).skill, null);
});

test('가리킴: 이름이 비슷한 skill 사이에서 id·/명령·「이름」·이름 전체·판을 정확히 집고, 같은 이름은 id 로 고르게 알린다', async (t) => {
  setAgencySkill(true);
  const R = rig();
  t.after(() => { setAgencySkill(false); R.cleanup(); });
  const { chat, doc, learn } = R;
  const A = learn(ADMIN, '가상대 학위논문서식', '기본');
  const B = learn(ADMIN, '가상대 데이터과학대학원 학위논문 서식', '대학원');
  const C = learn(ADMIN, '가상대 학위논문_추가수정버전', '추가', { command: '가상대수정' });
  learn(ADMIN, '가상대 학위논문_추가수정버전', '추가 둘째', { command: '가상대수정' });   // C 의 판 2
  const D = doc('dRef');
  const ids = (x) => x?.refs.map((r) => [r.skill, r.version ?? null]);

  assert.deepEqual(ids(chat.skillRefs(D, ADMIN.name, '가상대 학위논문서식으로 고쳐 줘')), [[A.id, null]]);
  assert.deepEqual(ids(chat.skillRefs(D, ADMIN.name, '가상대 데이터과학대학원 학위논문 서식으로 바꿔 줘')), [[B.id, null]], '긴 이름 안의 짧은 이름을 따로 잡지 않는다');
  assert.deepEqual(ids(chat.skillRefs(D, ADMIN.name, '가상대 학위논문 추가수정버전 판 1 로 써 줘')), [[C.id, 1]], '빈칸·부호가 달라도 이름 전체 + 판');
  assert.deepEqual(ids(chat.skillRefs(D, ADMIN.name, '/가상대수정 으로')), [[C.id, null]]);
  assert.deepEqual(ids(chat.skillRefs(D, ADMIN.name, `${B.id} 로 지정해 줘`)), [[B.id, null]]);
  const missing = chat.skillRefs(D, ADMIN.name, '「가상대 학위논문서식」 7판으로');
  assert.deepEqual(missing.refs[0].versions, [1], '없는 판이면 있는 판을 함께');
  const vague = chat.skillRefs(D, ADMIN.name, '가상대 학위논문으로 써 줘');
  assert.deepEqual(vague.refs, []);
  assert.deepEqual(new Set(vague.candidates.map((c) => c.skill)), new Set([A.id, B.id, C.id]), '이름 전체가 없으면 비슷한 것을 후보로(고르지 않는다)');
  assert.equal(chat.skillRefs(D, ADMIN.name, '표 3 의 숫자를 고쳐 줘'), null, '지시에 skill 이 없으면 null');
  assert.equal(chat.skillRefs(D, ADMIN.name, '학위논문 표를 고쳐 줘'), null, '서식을 정하는 말이 없으면 후보도 없다');

  // 이미 이 문서의 서식(그 판)은 빼고, 다른 판을 말하면 싣는다
  await chat.assignAgencySkill(D, ADMIN, A.id);
  assert.equal(chat.skillRefs(D, ADMIN.name, '가상대 학위논문서식으로 고쳐 줘'), null);
  // 남의 개인 skill 은 보이지 않는다
  assert.equal(chat.skillRefs(D, ED.name, '가상대 학위논문서식으로 고쳐 줘'), null);

  // 이름이 같은 skill 둘(공용) — 이름으로는 고를 수 없다: 후보 same_name · skill_assign 은 AMBIGUOUS_SKILL(id 목록)
  const P1 = chat.createSkill(ADMIN, { name: '가상 보도자료 서식', instructions: 'p1', scope: 'shared' }, { archive: Buffer.from('PK-p1'), extra: { agency: AG } });
  const P2 = chat.createSkill(ADMIN, { name: '가상 보도자료 서식', instructions: 'p2', scope: 'shared' }, { archive: Buffer.from('PK-p2'), extra: { agency: AG } });
  const same = chat.skillRefs(doc('dSame'), ED.name, '가상 보도자료 서식으로 써 줘');
  assert.deepEqual(same.refs, []);
  // 같은 자리의 같은 이름은 차례가 정해져 있지 않다(skill 파일 목록 차례) — 모음으로 견준다
  assert.deepEqual(same.candidates.map((c) => [c.skill, c.same_name, c.shared]).sort(), [[P1.id, true, true], [P2.id, true, true]].sort());
  await assert.rejects(chat.assignAgencySkill(doc('dSame2'), ED, '가상 보도자료 서식'), (e) => e.code === 'AMBIGUOUS_SKILL' && e.message.includes(P1.id) && e.message.includes(P2.id));
  const byId = await chat.assignAgencySkill(doc('dSame3'), ED, P2.id);
  assert.equal(byId.assigned.id, P2.id, 'id 로는 고른다');
  // 없는 이름 — 비슷한 것을 id 와 함께
  await assert.rejects(chat.assignAgencySkill(doc('dNo'), ADMIN, '가상대 학위논문'), (e) => e.code === 'NO_SKILL' && e.message.includes(A.id) && e.message.includes('비슷한 것'));

  // 기관 서식이 꺼져 있으면 보지 않는다
  setAgencySkill(false);
  assert.equal(chat.skillRefs(D, ADMIN.name, '가상대 데이터과학대학원 학위논문 서식으로'), null);
});

test('skill-refs 순수 함수: 판 꼴·따옴표·겹치는 이름·긴 글', () => {
  const S = [
    { id: 'k000000000001', name: '한국대 학위논문서식' },
    { id: 'k000000000002', name: '한국대 데이터사이언스대학원 학위논문 서식' },
    { id: 'k000000000003', name: '한국대 학위논문_추가수정버전', command: '한국대수정' },
  ];
  const f = (t) => findSkillRefs(t, S).refs.map((r) => [r.id, r.how, r.version ?? null]);
  assert.deepEqual(f('한국대 학위논문서식 문서를 한국대 데이터사이언스대학원 학위논문 서식으로'), [['k000000000001', 'name', null], ['k000000000002', 'name', null]], '둘 다 지시 차례로');
  assert.deepEqual(f('「한국대 학위논문_추가수정버전」의 2번째 판'), [['k000000000003', 'quoted', 2]]);
  assert.deepEqual(f('한국대 학위논문서식 v3'), [['k000000000001', 'name', 3]]);
  assert.deepEqual(f('한국대 학위논문서식 (버전 12)'), [['k000000000001', 'name', 12]]);
  assert.deepEqual(f('한국대 학위논문서식 2쪽'), [['k000000000001', 'name', null]], '판이 아닌 숫자는 판으로 보지 않는다');
  assert.deepEqual(splitSkillKey('『한국대 학위논문서식』 3판'), { key: '한국대 학위논문서식', version: 3 });
  assert.deepEqual(splitSkillKey('한국대 학위논문서식'), { key: '한국대 학위논문서식', version: null });
  assert.deepEqual(similarSkills('한국대 학위논문', S).map((x) => x.id).sort(), ['k000000000001', 'k000000000002', 'k000000000003']);
  // 긴 지시(5만 자)도 금방
  const long = '가나다라마바사 '.repeat(7000) + '한국대 학위논문서식으로';
  const t0 = process.hrtime.bigint();
  assert.deepEqual(f(long).map((x) => x[0]), ['k000000000001']);
  assert.ok(Number(process.hrtime.bigint() - t0) / 1e6 < 200, '긴 지시도 0.2초 안');
});
