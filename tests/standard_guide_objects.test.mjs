// 표준서식 문서의 안내(read view='guide') 머리 — 2026-12-10 측정 S5-B 뒤 고침(server/format-guide.js standardObjectNote · server/service.js formatGuide).
// 표준서식 스타일을 쓰는 문서라도 그 문서의 표·그림 다수 꼴(캡션 자리·뒤 빈 문단)이 표준서식 지침과 다르면, 안내 머리에 그 사실과 '기본:' 한 줄을 싣는다 —
// 서버의 새 개체 기본값 차례(지정 기관 서식 → 문서 다수 → 표준서식, server/object-defaults.js)와 안내가 같게. 다른 곳이 없으면 안내는 예전 그대로.
// 가상 문서: 표준서식 틀(server/templates/blank.hwpx)에 '&◦' 스타일 본문 + 표 4개. 글은 모두 지어낸 것이다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HwpxDoc } from '../engine/doc.js';
import { docBytesSync } from '../engine/toc.js';
import { standardObjectNote } from '../server/format-guide.js';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { negativeSentences } from './helpers/instruction-texts.mjs';

const CIRCLE = 2;   // 표준서식 틀의 '&◦' 스타일 id(make-docs 와 같은 값 — formattingCatalog 로 확인)

/** 표준서식 스타일 본문 + 표 n개(side 캡션, 표 뒤 빈 문단 blanks) */
async function standardDoc({ side = 'LEFT', blanks = 0, n = 4 } = {}) {
  const doc = await HwpxDoc.load(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
  let at = 0;
  for (let k = 0; k < n; k++) {
    doc.insertParagraphAfter(0, at, `가상 영역 ${k + 1}에 관한 설명이다.`, { author: '시험', format: { styleId: CIRCLE } }); at++;
    doc.insertTableAfter(0, at, { headerRows: 1, rows: [['구분', '값'], [`가상 항목 ${k + 1}`, String(10 + k)]], caption: `가상 자료 ${k + 1}` }, { author: '시험' }); at++;
    for (let b = 0; b < blanks; b++) { doc.insertParagraphAfter(0, at, '', { author: '시험' }); at++; }
  }
  doc.insertParagraphAfter(0, at, '맺는 설명이다.', { author: '시험', format: { styleId: CIRCLE } });
  doc.acceptAll();
  if (side !== 'TOP') for (const t of doc.tables()) doc.editTable(t.key, [{ op: 'table', caption_position: side }]);
  return doc;
}

test('안내 머리: 문서 다수(왼쪽 캡션·뒤 빈 문단 0)가 지침과 다르면 사실과 기본 한 줄 — 금지문 없이', async () => {
  const note = standardObjectNote(await standardDoc({ side: 'LEFT', blanks: 0 }));
  assert.match(note, /^## 이 문서의 표·그림 꼴 — 아래 지침과 다른 곳/);
  assert.match(note, /- 표: 이 문서는 캡션 왼쪽 위\(센 4개 모두\) · 뒤 빈 문단 0\(센 \d개 모두\) — 지침의 값은 캡션 위 · 뒤 빈 문단 1/);
  assert.match(note, /기본: 새 표·그림의 캡션 자리와 앞뒤 빈 문단은 이 문서의 다수 꼴이다/);
  assert.match(note, /지시가 다른 꼴을 정하면 지시를 따른다/);
  assert.doesNotMatch(note, /그림:/, '그림이 없는 문서에는 그림 줄이 없다');
  assert.deepEqual(negativeSentences(note), []);
});

test('안내 머리: 캡션 자리만 다르면 그 항목만, 지침과 같은 문서(캡션 위·뒤 빈 문단 1)와 표 하나는 머리 없음', async () => {
  const onlyCap = standardObjectNote(await standardDoc({ side: 'BOTTOM', blanks: 1 }));
  assert.match(onlyCap, /- 표: 이 문서는 캡션 아래\(센 4개 모두\) — 지침의 값은 캡션 위\n/);
  assert.doesNotMatch(onlyCap, /- 표:[^\n]*뒤 빈 문단/, '같은 항목(뒤 빈 문단 1)은 줄에 싣지 않는다');
  assert.equal(standardObjectNote(await standardDoc({ side: 'TOP', blanks: 1 })), '');
  assert.equal(standardObjectNote(await standardDoc({ side: 'LEFT', blanks: 0, n: 1 })), '', '개체 하나는 관례가 아니다(MAJORITY_MIN)');
});

test("임시 서버: 표준서식 문서의 read(view='guide') — 다른 꼴이면 머리 + 표준서식 지침, 같은 꼴이면 지침 그대로", { timeout: 120000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-stdguide-'));
  const srv = await startServer({ ai: 'off' });
  const m = await connectV3(srv, 'a');
  t.after(async () => { await m.close(); await srv.stop(); assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const put = async (name, doc) => { const f = path.join(tmp, name); fs.writeFileSync(f, Buffer.from(docBytesSync(doc))); return uploadDoc(srv.base, srv.tokens.a, f, name); };
  const left = await put('왼쪽.hwpx', await standardDoc({ side: 'LEFT', blanks: 0 }));
  const top = await put('위.hwpx', await standardDoc({ side: 'TOP', blanks: 1 }));
  const g1 = await m.read(left.id, { view: 'guide' });
  assert.equal(g1.standard, true); assert.equal(g1.format, 'standard');
  assert.match(g1.guide, /^## 이 문서의 표·그림 꼴 — 아래 지침과 다른 곳\n/);
  assert.match(g1.guide, /캡션 왼쪽 위/);
  assert.match(g1.guide, /# 표준서식 문서 작성 지침/, '머리 뒤에 표준서식 지침 그대로');
  const g2 = await m.read(top.id, { view: 'guide' });
  assert.equal(g2.format, 'standard');
  assert.match(g2.guide, /^# 표준서식 문서 작성 지침/, '같은 꼴이면 예전 그대로');
  // 이름으로 부른 표준서식 지침(표준서식으로 바꾸라는 지시)에는 머리를 싣지 않는다 — 그 문서의 꼴이 아니라 표준서식 자체
  const named = await m.read(left.id, { view: 'guide', id: 'standard' });
  assert.match(named.guide, /^# 표준서식 문서 작성 지침/);
});
