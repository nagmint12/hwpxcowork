// 뼈대 줄 꼴(2026-12-10 레인 K — 측정 S1 재측정 뒤 고침: server/format-check.js lineLookKey·skeletonFreeLooks · server/format-check-service.js freeLooksOf).
// skill 을 배운 AI 가 예시의 몇 줄(제출 연월·학과 등)에 역할 스타일을 주지 않으면 skill 예시에서 그 줄은 바탕글이고, 뼈대는 그대로 옮기므로 쓴 문서에서도 바탕글이다.
// 서식대로 쓴 줄이라 '역할 스타일 없음'으로 세지 않는다. 초안 본문이 바탕글로 남은 문단(꼴이 다르다)은 그대로 센다. 글은 모두 지어낸 것이다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync, docBytesSync } from '../engine/toc.js';
import { formatParagraphs, styleDefinitions } from '../engine/formatting.js';
import { HwpxContainer } from '../engine/container.js';
import { writeZipSync } from '../engine/zip-sync.js';
import { formatCheck, skeletonFreeLooks } from '../server/format-check.js';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BLANK = path.join(root, 'server', 'templates', 'blank.hwpx');
const ROLE = '&본문1)';   // 이 시험에서 역할 스타일로 쓰는 이름(빈 문서 틀에 있는 것)
const user = { name: '시험 사용자', role: 'admin' };

const blank = () => new HwpxDoc(containerFromBytesSync(fs.readFileSync(BLANK)));
const fin = (doc) => { if (doc.changes().length) doc.acceptAll(); return doc; };
const roleId = (doc) => styleDefinitions(doc).find((s) => s.name.trim() === ROLE.trim()).id;
const refs = (doc) => doc.paragraphs({ nested: false }).map((p) => p.ref);

// 표지 줄 셋(가운데 정렬 바탕글 둘 — 하나는 13pt 굵게, 역할 스타일 하나) 뒤에 본문 — skill 예시와 쓴 문서가 같은 셈으로 만든다
function coverLines(doc, lines, at = 0) {
  doc.insertFinalParagraphsAfter(0, at, lines); fin(doc);
  const r = refs(doc).slice(at + 1, at + 1 + lines.length);
  formatParagraphs(doc, [r[0], r[1]], { paragraph: { align: 'CENTER' } }); fin(doc);
  formatParagraphs(doc, [r[1]], { char: { sizePt: 13, bold: true } }); fin(doc);
  formatParagraphs(doc, [r[2]], { styleId: roleId(doc) }); fin(doc);
  return r;
}
function example() {
  const doc = fin(blank());
  coverLines(doc, ['20○○년 ○월', '○○학과', '가상대학교 대학원']);
  doc.insertFinalParagraphsAfter(0, 3, ['본문 예시 글이다.']); fin(doc);
  formatParagraphs(doc, [refs(doc)[4]], { styleId: roleId(doc) }); fin(doc);
  return doc;
}
function written() {
  const doc = fin(blank());
  const r = coverLines(doc, ['2026년 3월', '교통공학과', '가상대학교 대학원']);
  formatParagraphs(doc, [r[0]], { paragraph: { pageBreakBefore: true } }); fin(doc);   // 뼈대의 page_break_before 가 더하는 쪽 나눔
  doc.insertFinalParagraphsAfter(0, 3, ['초안 본문이 바탕글로 남았다.', '가운데 정렬이지만 글자가 큰 바탕글 줄', '역할 스타일을 입힌 본문이다.']); fin(doc);
  const all = refs(doc);
  formatParagraphs(doc, [all[4], all[5]], { styleId: '0' }); fin(doc);   // 앞 줄(역할 스타일)을 이어받은 새 문단을 바탕글로
  formatParagraphs(doc, [all[5]], { paragraph: { align: 'CENTER' }, char: { sizePt: 20 } }); fin(doc);
  formatParagraphs(doc, [all[6]], { styleId: roleId(doc) }); fin(doc);
  return { doc, cover: r, draft: all[4], big: all[5] };
}

test('뼈대 줄 꼴: skill 예시가 역할 없이 쓰는 표지 줄과 같은 꼴은 역할 없음에서 빼고, 꼴이 다른 바탕글 문단은 그대로 센다', () => {
  const roles = new Set([ROLE]);
  const ex = example();
  const free = skeletonFreeLooks(ex, [{ from: 's0/p1', to: 's0/p3' }], roles);
  assert.equal(free.size, 2, '뼈대 범위의 역할 밖 글 문단 둘(역할 스타일 줄·범위 밖 본문은 빼고)');
  assert.equal(skeletonFreeLooks(ex, [{ from: 's0/p4' }], roles).size, 0, '역할 스타일 문단만 든 범위');
  const { doc, cover, draft, big } = written();
  const before = formatCheck(doc, { roles, skill: '가상 서식' }).items.find((x) => x.kind === 'no_role');
  assert.deepEqual(before.refs, [cover[0], cover[1], draft, big], '예전 셈: 표지 줄 둘도 역할 밖');
  const after = formatCheck(doc, { roles, skill: '가상 서식', freeLooks: free }).items.find((x) => x.kind === 'no_role');
  assert.deepEqual(after.refs, [draft, big], '표지 줄 둘(쪽 나눔을 더한 첫 줄 포함)은 서식대로 — 초안 본문·글자 큰 줄은 센다');
  assert.equal(after.count, 2);
  // 문서 다수 기준(지정 서식 없음)에는 쓰지 않는다
  const plain = formatCheck(doc, { freeLooks: free }).items.find((x) => x.kind === 'no_role');
  assert.deepEqual(plain?.refs ?? [], formatCheck(doc, {}).items.find((x) => x.kind === 'no_role')?.refs ?? []);
});

test('서비스: 지정 skill 묶음의 agency/example.hwpx 와 manifest 뼈대 범위에서 꼴을 읽어 점검 맥락에 싣는다(예시가 없으면 예전대로)', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-skellines-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config: { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, experiments: { agencySkill: true } }, ai: { enabled: false } });
  const { doc } = written();
  const docId = store.create({ fileName: 'written.hwpx', bytes: Buffer.from(docBytesSync(doc)), by: user.name }).id;
  const manifest = { styles: [{ name: ROLE }], skeletons: [{ name: '표지', example: 1, from: 's0/p1', to: 's0/p3' }] };
  const bundle = (withExample) => {
    const files = new Map([['가상 서식/SKILL.md', Buffer.from('# 가상 서식\n')], ['가상 서식/agency/manifest.json', Buffer.from(JSON.stringify(manifest))]]);   // [2026-12-11] .skill 은 SKILL.md 가 든 묶음만 올라간다(server/upload-guard.js)
    if (withExample) files.set('가상 서식/agency/example.hwpx', Buffer.from(docBytesSync(example())));
    return Buffer.from(writeZipSync(new HwpxContainer(files, [...files.keys()])));
  };
  for (const [withExample, size] of [[true, 2], [false, 0]]) {
    const att = await service.addAttachment(docId, { name: withExample ? '가상 서식.skill' : '예시 없는 서식.skill', bytes: bundle(withExample) }, user);
    const aid = att.aid ?? att.attachment?.aid;
    service.chat = { assignedSkillAid: () => aid, docAgencySkill: () => null };
    const ctx = await service._formatCheckCtx(docId);
    assert.deepEqual([...ctx.roles], [ROLE]);
    assert.equal(ctx.freeLooks?.size ?? 0, size, withExample ? '예시의 표지 줄 둘' : '예시가 없으면 꼴 모음 없음');
    const noRole = formatCheck(doc, ctx).items.find((x) => x.kind === 'no_role');
    assert.equal(noRole.count, withExample ? 2 : 4);
  }
});
