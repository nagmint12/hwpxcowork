// [hwpx-cowork] 2026-12-11 레인 W(한도·경고·영수증 글 — 30쪽 공고문 실험 1~8 점검 뒤):
//   ① skill_save 스타일 30 → 200 · writing_roles 20 → 200(실험 3회가 36~38개를 냈다가 30개로 줄이며 실제 역할을 버렸다)
//   ② 역할 스타일이 없는 writing_roles 를 영수증에 알린다(점검 A2) · ③ 거절된 skill 호출의 dry_run_id 는 patch 로 failed op 를 고쳐 저장하는 번호 — 글에 그 길(r05·r07·r08, 지휘자 조정)
//   ④ 남은 틀 글 판정: 작성 안내 문장은 예시에도 있는 글만 · skill 의 leftover.keep·check:false(점검 A4) · ⑤ 영수증 시간 예산·반영 검사 줄
// 모델·유료 API 를 부르지 않는다. 임시 서버(빈 포트·임시 data)만 쓴다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import '../server/service.js';   // page-estimate.js 를 먼저 읽으면 서비스 모듈과 순환(pageEstimateMethods) — 서비스부터
import { defineStyle, formatParagraphs } from '../engine/formatting.js';
import { leftoverKinds, findLeftovers } from '../engine/agency/leftover.js';
import { SkillSaveSchema, SkillUpdateSchema } from '../server/agency-skill.js';
import { WritingRolesArg, WRITING_ROLES_MAX, rolesWithoutStyle } from '../server/agency-writing.js';
import { estimateLimits, saveBudgetMs, checkBudgetMs } from '../server/page-estimate.js';

const LIMITS = estimateLimits(null);
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { root, startServer, uploadDoc } from './helpers/server.mjs';

const blankDoc = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));

test('한도: skill_save·skill_update 스타일 200개 · writing_roles 200개까지(201 은 거절)', () => {
  const styles = (n) => Array.from({ length: n }, (_, i) => ({ name: `역할 ${i + 1}`, from: `s0/p${i + 1}` }));
  const base = { op: 'skill_save', name: '많은 역할', instructions: '## 쓰는 법\n- 예시대로' };
  assert.equal(SkillSaveSchema.safeParse({ ...base, styles: styles(200) }).success, true, '200개는 받는다');
  assert.equal(SkillSaveSchema.safeParse({ ...base, styles: styles(201) }).success, false, '201개는 거절');
  assert.equal(SkillUpdateSchema.safeParse({ op: 'skill_update', skill: 'x', styles: styles(200) }).success, true);
  assert.equal(SkillUpdateSchema.safeParse({ op: 'skill_update', skill: 'x', styles: styles(201) }).success, false);
  assert.equal(WRITING_ROLES_MAX, 200);
  const roles = (n) => Array.from({ length: n }, (_, i) => ({ name: `역할 ${i + 1}`, samples: [{ at: [`s0/p${i + 1}`] }] }));
  assert.equal(WritingRolesArg.safeParse(roles(200)).success, true);
  assert.equal(WritingRolesArg.safeParse(roles(201)).success, false);
  // 남은 틀 글 설정(선택)
  assert.equal(SkillSaveSchema.safeParse({ ...base, leftover: { check: false } }).success, true);
  assert.equal(SkillSaveSchema.safeParse({ ...base, leftover: { keep: ['○○ 기관'] } }).success, true);
  assert.equal(SkillSaveSchema.safeParse({ ...base, leftover: { other: 1 } }).success, false, '모르는 칸은 거절');
  assert.equal(SkillUpdateSchema.safeParse({ op: 'skill_update', skill: 'x', leftover: { keep: ['○○'] } }).success, true, 'leftover 만 고치는 판');
});

test('rolesWithoutStyle: 예시 문단의 스타일도 역할 이름도 styles 에 없는 역할만', () => {
  const ev = (style, n = 3) => ({ example: 1, spacing: { style: { observations: n, distinct: 1, items: [{ value: style, count: n, from: 's0/p1' }] } } });
  const roles = [
    { name: '장 제목', samples: [ev('장 제목')] },          // 스타일 이름 = 역할
    { name: '항목', samples: [ev('본문 항목')] },             // 예시 문단 스타일이 styles 에 있음
    { name: '목차 항목', samples: [ev('바탕글')] },           // 둘 다 없음
    { name: '참고', samples: [{ example: 1 }] },              // 스타일 근거 없음 — 이름도 없음
  ];
  const out = rolesWithoutStyle(roles, [{ name: '장 제목' }, { name: '본문 항목' }]);
  assert.deepEqual(out, [{ name: '목차 항목', style: '바탕글' }]);
  // 2026-12-12 표본 문단이 스타일의 정의 문단(from)이면 이름이 달라도 그 역할의 스타일이 있다(스타일 이름에 skill 이름을 붙인 학습 — 「사업개요 항목」 ↔ 「서식 사업개요 항목」)
  const prefixed = [{ name: '사업개요 항목', samples: [{ ...ev('바탕글'), at: ['s0/p14', 's0/p16'] }] }, { name: '기타 안내', samples: [{ ...ev('바탕글'), at: ['s0/p44'] }] }];
  assert.deepEqual(rolesWithoutStyle(prefixed, [{ name: '서식 사업개요 항목', from: 's0/p14' }]), [{ name: '기타 안내', style: '바탕글' }]);
  assert.deepEqual(rolesWithoutStyle(prefixed, [{ name: '서식 사업개요 항목', from: 's0/p14', example: 2 }]).map((x) => x.name), ['사업개요 항목', '기타 안내'], '다른 예시의 같은 주소는 다른 문단');
});

test('남은 틀 글: 작성 안내 문장은 예시에도 있는 글만 · keep 의 글은 세지 않는다 · 자리 표시는 꼴로', () => {
  const written = '신청 기관은 사업 계획서를 구분하여 기재';   // 새로 쓴 공고문의 끝맺음(예시에 없는 글)
  const template = '사업 목적을 기재하십시오';
  const source = `머리 글\n${template}\n다른 글`;
  assert.equal(leftoverKinds(written).length, 1, '예시 글을 모르면 예전대로 꼴로 센다');
  assert.deepEqual(leftoverKinds(written, { source }), [], '예시에 없는 안내 문장은 세지 않는다(점검 A4 오탐)');
  assert.equal(leftoverKinds(template, { source }).length, 1, '예시에 그대로 있는 안내 문장은 남은 틀 글');
  assert.equal(leftoverKinds('담당자 ○○○ 연락처', { source }).length, 1, '자리 표시는 예시와 무관하게 꼴로');
  assert.deepEqual(leftoverKinds('담당자 ○○○ 연락처', { source, keep: ['○○○'] }), [], 'keep 의 글은 세지 않는다');
  const paras = [{ ref: 's0/p1', text: template }, { ref: 's0/p2', text: '기관 ○○○' }];
  assert.equal(findLeftovers(paras, { source }).length, 2);
  assert.equal(findLeftovers(paras, { source, keep: ['사업 목적을 기재하십시오'] }).length, 1);
});

test('영수증 시간 예산: 저장 영수증은 대기 제안 수에 비례(6초 ~ 20초) · 대기 제안 3,000개까지 반영 흉내', () => {
  assert.equal(LIMITS.maxPending, 3000);
  assert.equal(saveBudgetMs(LIMITS, 0), LIMITS.budgetMs, '제안이 적으면 예전 6초');
  assert.equal(saveBudgetMs(LIMITS, 100), LIMITS.budgetMs);
  assert.equal(saveBudgetMs(LIMITS, 405), 405 * LIMITS.savePerProposalMs, '30쪽 실험의 대기 405건');
  assert.equal(saveBudgetMs(LIMITS, 3000), LIMITS.checkBudgetMs, '위 끝 = dry_run 기본 예산');
  // 설정이 낮으면 낮게(시험·운영 설정 budgetMs·checkBudgetMs 를 넘지 않는다)
  assert.equal(saveBudgetMs({ ...LIMITS, budgetMs: 1, checkBudgetMs: 1 }, 3000), 1);
  assert.ok(checkBudgetMs(LIMITS, { steps: 1, proposals: 3000 }) >= saveBudgetMs(LIMITS, 3000), 'dry_run·done 예산은 저장 영수증보다 작지 않다');
});

function example() {
  const doc = blankDoc();
  const title = defineStyle(doc, { name: '장 제목', baseStyle: '바탕글', format: { char: { bold: true } } }).id;
  const lines = [];
  for (let i = 1; i <= 14; i++) lines.push(`${i}. 장 제목 ${i}`, `  ○ 본문 ${i} 첫 줄입니다.`, `  - 세부 ${i} 항목입니다.`);
  doc.insertFinalParagraphsAfter(0, 0, lines);
  formatParagraphs(doc, Array.from({ length: 14 }, (_, i) => `s0/p${1 + i * 3}`), { styleId: title });
  return saveDoc(doc);
}

test('임시 서버: 스타일 36개 저장 · 스타일 없는 역할 알림 · leftover 설정 저장 · 거절된 skill 호출에는 dry_run_id 가 없다', { timeout: 240000 }, async (t) => {
  const srv = await startServer({ config: { experiments: { agencySkill: true } } });
  t.after(() => srv.stop());
  const m = await connectV3(srv, 'a', { agent: 'codex', session: 'v3SkillCounts' });
  t.after(() => m.close());
  const api = srv.api('a');
  const source = await uploadDoc(srv.base, srv.tokens.a, example());
  const styles = Array.from({ length: 36 }, (_, i) => ({ name: `역할 ${i + 1}`, from: `s0/p${i + 1}` }));

  // 거절(없는 문단 주소) — 저장이든 dry_run 이든 dry_run_id 는 patch 로 failed op 만 고쳐 저장하는 번호다(글에 그 길). patch 없이 저장하면 같은 거절
  const badStyles = [...styles.slice(0, 2), { name: '없는 자리', from: 's0/p999' }];
  const bad = await m.edit(source.id, [{ op: 'skill_save', name: '거절될 서식', instructions: '## 쓰는 법\n- 예시대로', styles: badStyles }]);
  assert.ok(bad.failed?.length, JSON.stringify(bad).slice(0, 800));
  assert.match(bad.dry_run_id || '', /^dr[0-9a-f]{6}$/, JSON.stringify(bad).slice(0, 800));
  assert.match(bad.note, /patch/, bad.note);
  assert.match(bad.note, /patch 없이 저장하면 같은 거절/, bad.note);
  let again; try { again = await m.call('edit', { doc_id: source.id, dry_run_id: bad.dry_run_id }); } catch (e) { again = { error: e.message }; }
  assert.ok(again.failed?.length || again.error, JSON.stringify(again).slice(0, 800));
  const fixed = await m.call('edit', { doc_id: source.id, dry_run_id: bad.dry_run_id, patch: [{ op: 0, merge: { styles: styles.slice(0, 2) } }] });
  assert.ok(!fixed.failed?.length, JSON.stringify(fixed).slice(0, 800));
  assert.ok(fixed.skills?.some((x) => x.saved), JSON.stringify(fixed).slice(0, 800));
  const badDry = await m.edit(source.id, [{ op: 'skill_save', name: '거절될 서식 2', instructions: '## 쓰는 법\n- 예시대로', styles: badStyles }], { dryRun: true });
  assert.ok(badDry.failed?.length, JSON.stringify(badDry).slice(0, 800));
  assert.ok(badDry.dry_run_id && /patch 없이 저장하면 같은 거절/.test(badDry.note), JSON.stringify(badDry).slice(0, 800));

  // 스타일 36개(예전 한도 30을 넘음) + 역할 스타일이 없는 역할 하나 + 남은 틀 글 설정
  const saved = await m.edit(source.id, [{ op: 'skill_save', name: '많은 역할 서식', instructions: '## 쓰는 법\n- 예시대로', styles,
    writing_roles: [{ name: '장 제목', samples: [{ at: ['s0/p1', 's0/p4'] }] }, { name: '목차 항목', samples: [{ at: ['s0/p38', 's0/p41'] }] }],   // p37~ 은 styles 밖(바탕글) — 쓸 때 고를 역할 스타일이 없다
    leftover: { keep: ['○○ 기관'] } }]);
  assert.deepEqual(saved.failed || [], [], JSON.stringify(saved).slice(0, 1500));
  const text = JSON.stringify(saved);
  assert.match(text, /writing_roles 「목차 항목」\(예시 스타일 「바탕글」\)[^"]*쓸 때 고를 스타일이 없다/u, '스타일 없는 역할을 알린다');
  assert.doesNotMatch(text, /writing_roles 「장 제목」[^"]*쓸 때 고를 스타일이 없다/u, '이름이 같은 스타일이 있는 역할은 조용');
  const sid = saved.skills[0].skill.id;
  const zip = await JSZip.loadAsync(Buffer.from((await api.res(`/api/chat/skills/${sid}/export`)).data));
  const manifestName = Object.keys(zip.files).find((f) => f.endsWith('manifest.json'));
  const manifest = JSON.parse(await zip.file(manifestName).async('string'));
  assert.equal(manifest.styles.length, 36, '스타일 36개가 그대로 저장');
  assert.deepEqual(manifest.leftover, { keep: ['○○ 기관'] });
});

test('반영 검사 줄(apply_check): 건너뛴 것은 \'하지 않음\' · 멈춘 것은 \'끝까지 못 함\' · 반영해 볼 대기 제안이 없으면 그 사실', async () => {
  const { Service } = await import('../server/service.js');
  const line = (check, pages) => Service.prototype._applyCheckLine.call({}, check, pages);
  const check = { textOnly: false, total: 0 };
  assert.match(line(check, { now: 3, stopped: '대기 제안이 많아(3500 > 3000) 반영 흉내를 하지 않았다' }), /^하지 않음 — 대기 제안이 많아\(3500 > 3000\)/);
  assert.match(line(check, { now: 3, stopped: '시간 한도를 넘어 반영 흉내를 멈췄다' }), /^끝까지 못 함 — 시간 한도를 넘어/);
  assert.match(line(check, { now: 3, pending: 7 }), /^통과 — 사본에 이 요청의 대기 제안 7건을 반영해 보았다/);
  // 첫 스타일 들이기처럼 제안이 바로 반영돼 대기 제안이 없는 영수증 — 예전 글 '하지 않음 — 쪽 수 어림이 빠졌다'는 사실과 달랐다(점검 A5)
  assert.equal(line(check, { now: 3 }), '검사할 대기 제안 없음');
  assert.match(line(check, { skipped: '쪽 수 어림이 꺼져 있다' }), /^하지 않음 — 쪽 수 어림이 꺼져 있다/);
  assert.match(line(check, null), /^하지 않음 — 쪽 수 어림이 빠졌다/);
});
