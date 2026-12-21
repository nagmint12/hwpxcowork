// [hwpx-cowork] 2026-12-21 S-num — 문서 틀의 '학습이 역할 스타일을 입힌 예시인가'(stamped)를 skill 묶음의 학습 표시(manifest.rolesApplied)로 가른다.
// 예전 판정('역할 스타일 글 문단이 절반 넘음')은 peers 를 적게 준 학습(서버 초안 학습 02·08·18-2)에서 거짓이 되어, 학습이 일부러 남긴 역할 밖 문단을
// 꼴로 짐작한 역할(nearestRole)의 글 넣기로 적었다. 표시가 있으면 표시대로(그 문단은 예시 문단 그대로 옮기기), 표시가 없는 예전 묶음은 예전 판정 그대로. 합성 문서만 쓴다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { root, startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { defineStyle, formatParagraphs, styleDefinitions } from '../engine/formatting.js';
import { buildFrame } from '../engine/agency/frame.js';
import { learnAgencyRoles } from '../server/agency-example.js';
import { setAgencySkill } from '../server/agency-flag.js';

setAgencySkill(true);
const LINES = ['가상 제목 줄', '가상 본문 첫 문장입니다.', '가상 본문 둘째 문장입니다.', '가상 본문 셋째 문장입니다.', '가상 본문 넷째 문장입니다.', '가상 본문 다섯째 문장입니다.'];
/** p1 = 제목 꼴(굵게 14pt 가운데) · p2 = 본문 꼴(11pt) · p3..p6 = 바탕글(같은 11pt) — 역할은 정의 문단 하나씩만(peers: false — 나머지 본문 넷은 학습이 일부러 남긴 역할 밖 문단) */
function example() {
  const doc = loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
  const at = doc.sections[0].bodyParas.length - 1;
  doc.insertFinalParagraphsAfter(0, at, LINES);
  if (doc.changes().length) doc.acceptAll();
  const r = (i) => `s0/p${at + i}`;
  defineStyle(doc, { name: '원래 제목', format: { char: { sizePt: 14, bold: true }, paragraph: { align: 'CENTER' } } });
  defineStyle(doc, { name: '원래 본문', format: { char: { sizePt: 11 } } });
  const id = (name) => styleDefinitions(doc).find((s) => s.name === name).id;
  formatParagraphs(doc, [r(1)], { styleId: id('원래 제목') });
  formatParagraphs(doc, [r(2)], { styleId: id('원래 본문') });   // 남은 본문 넷은 바탕글 그대로(같은 예시 스타일로 묶으면 학습이 그 역할로 넓힌다 — markByExampleStyle)
  return { doc, r };
}
const SPECS = (r) => [{ name: '가상 제목', from: r(1), peers: false }, { name: '가상 본문', from: r(2), peers: false }];
const opsOf = (frame) => frame.regions.flatMap((g) => g.ops);
const insertStyled = (ops) => ops.filter((o) => o.op === 'insert').flatMap((o) => o.paragraphs).filter((x) => x.style).map((x) => `${x.style}:${x.text ?? (x.runs || []).map((u) => u.text).join('')}`);
const copiedTexts = (ops) => ops.filter((o) => o.op === 'insert_document').flatMap((o) => (o.fill || []).map((f) => f.with));
const LEFT = LINES.slice(2);   // 역할 밖으로 남긴 본문 넷

test('엔진: stamped 표시가 있으면 역할 밖 글 문단을 짐작하지 않고 예시 문단 그대로 옮긴다 · 표시가 없으면 예전 판정(절반) 그대로', () => {
  const { doc, r } = example();
  learnAgencyRoles(doc, [], SPECS(r));
  const roles = [{ name: '가상 제목' }, { name: '가상 본문' }];
  const old = buildFrame(doc, { roles });
  // 예전 판정: 역할 스타일 글 문단 2/6 — 절반이 안 되어 '예전 학습'으로 보고 남긴 본문 넷을 꼴이 같은 역할(가상 본문)로 짐작한다
  for (const t of LEFT) assert.ok(insertStyled(opsOf(old)).includes(`가상 본문:${t}`), `표시 없음 = 예전 판정 그대로(짐작) — 「${t}」: ${JSON.stringify(insertStyled(opsOf(old)))}`);
  assert.equal(JSON.stringify(buildFrame(doc, { roles, stamped: null }).regions), JSON.stringify(old.regions), 'stamped null = 표시 없음');
  assert.equal(JSON.stringify(buildFrame(doc, { roles, stamped: false }).regions), JSON.stringify(old.regions), 'stamped false = 짐작(예전 학습)');
  const marked = buildFrame(doc, { roles, stamped: true });
  const styled = insertStyled(opsOf(marked));
  assert.ok(styled.includes(`가상 제목:${LINES[0]}`) && styled.includes(`가상 본문:${LINES[1]}`), `역할 문단은 그대로 역할 스타일 글 넣기 — ${JSON.stringify(styled)}`);
  for (const t of LEFT) {
    assert.ok(!styled.some((s) => s.endsWith(`:${t}`)), `「${t}」 은 역할을 짐작하지 않는다`);
    assert.ok(copiedTexts(opsOf(marked)).includes(t), `「${t}」 = 예시 문단 그대로 옮기기(insert_document + fill)`);
  }
});

test('임시 서버: skill_save 는 manifest 에 학습 표시(rolesApplied)를 남기고 저장 틀은 그 표시대로 지어진다', { timeout: 120000 }, async () => {
  const { doc, r } = example();
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  let m; let archive;
  try {
    const ex = await uploadDoc(srv.base, srv.tokens.a, saveDoc(doc), '가상 남김 예시.hwpx');
    m = await connectV3(srv, 'a', { agent: '시험', session: 'stamped1' });
    const saved = await m.edit(ex.id, [{ op: 'skill_save', name: '가상 남김 틀', instructions: '## 톤앤매너\n- 개조식', frame: { regions: [{ from: 's0/p0', name: '본문' }] }, styles: SPECS(r) }]);
    assert.equal(saved.skills?.[0]?.saved, true, JSON.stringify(saved).slice(0, 600));
    archive = Buffer.from(await (await fetch(`${srv.base}/api/chat/skills/${saved.skills[0].skill.id}/export`, { headers: { authorization: `Bearer ${srv.tokens.a}` } })).arrayBuffer());
  } finally { if (m) await m.close(); await srv.stop(); }
  const zip = await JSZip.loadAsync(archive);
  const read = async (end) => JSON.parse(await zip.file(Object.keys(zip.files).find((n) => n.endsWith(end))).async('string'));
  const manifest = await read('agency/manifest.json');
  assert.equal(manifest.rolesApplied, true, '학습 표시');
  const frame = await read('agency/frame.json');
  const ops = opsOf(frame);
  for (const t of LEFT) {
    assert.ok(!insertStyled(ops).some((s) => s.endsWith(`:${t}`)), `「${t}」 은 역할을 짐작해 적지 않는다 — ${JSON.stringify(insertStyled(ops))}`);
    assert.ok(copiedTexts(ops).includes(t), `「${t}」 = 예시 문단 그대로 옮기기`);
  }
});
