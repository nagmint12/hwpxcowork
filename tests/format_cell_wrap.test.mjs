// [hwpx-cowork] 2026-12-20 H2-overflow — 좁은 칸 줄 바뀜(server/layout-worker.js cellWrapsOf → 서식 점검 넘침 갈래 cell_wrap, 막지 않는다) ·
// 홀로 남은 제목: 다음 쪽 앞머리 빈 문단의 쪽 나눔(server/mcp2/page-facts.js orphanHeads lead).
// 근거: 재시험 18·19(표지 기관명 '서울특별 / 시', 요건 표 좁은 첫 열 '입 / 지'·'권 / 리 / 관 / 계', 서명란 '㈜세이프엣 / 지' — 어느 점검에도 안 잡힘 ·
// 장 간지 절 목록 끝 줄이 홀로 남은 제목으로 잡힘). 글은 모두 지어낸 것이다(실제 문서를 싣지 않는다)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync, docBytesSync } from '../engine/toc.js';
import { LayoutChecker } from '../server/layout-check.js';
import { orphanHeads } from '../server/mcp2/page-facts.js';
import { addSparse, BLOCKING, checkLine } from '../server/format-check.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BLANK = path.join(root, 'server', 'templates', 'blank.hwpx');
const fin = (doc) => { if (doc.changes().length) doc.acceptAll(); return doc; };
const blank = () => fin(new HwpxDoc(containerFromBytesSync(fs.readFileSync(BLANK))));

/** 2칸 표 하나: 첫 열 폭 비율 narrow(%), 칸 글 rows */
function tableDoc(rows, narrow) {
  const doc = blank();
  doc.insertFinalParagraphsAfter(0, 0, ['가상 표 앞 글']); fin(doc);
  doc.insertTableAfter(0, 1, { rows, headerRows: 0 }); fin(doc);
  const key = doc.tables().find((t) => /^s0\/p\d+#t0$/.test(t.key)).key;
  doc.editTable(key, [{ op: 'col_widths', widths: [narrow, 100 - narrow] }]); fin(doc);
  return { bytes: new Uint8Array(docBytesSync(doc)), key };
}

test('작업자: 좁은 첫 열의 짧은 낱말이 한 자씩 쌓이면 cellWraps · 넓은 칸·빈칸에서 바뀐 줄은 없음', { timeout: 180000 }, async () => {
  const narrow = tableDoc([['가상권리관계', '가상 설명 글입니다'], ['가상입지', '가상 설명']], 4);
  const wide = tableDoc([['가상권리관계', '가상 설명 글입니다'], ['가상입지', '가상 설명']], 40);
  const lc = new LayoutChecker();
  try {
    const r = await lc.estimate([{ bytes: narrow.bytes }, { bytes: wide.bytes }], { sparseBelow: 0.15, waitMs: 120000 });
    assert.equal(r.ok, true, JSON.stringify(r));
    const [a, b] = r.results;
    assert.ok(Array.isArray(a.cellWraps) && a.cellWraps.length >= 1, `좁은 칸: ${JSON.stringify(a.cellWraps)} ${a.cellWrapsError || ''}`);
    const c = a.cellWraps.find((x) => x.text.replace(/\s/g, '') === '가상권리관계');
    assert.ok(c, JSON.stringify(a.cellWraps));
    assert.equal(c.ref, narrow.key); assert.equal(c.row, 0); assert.equal(c.col, 0);
    assert.ok(c.lines >= 3 && c.most <= 2, JSON.stringify(c));
    assert.equal(b.cellWraps, undefined, `넓은 칸은 한 줄: ${JSON.stringify(b.cellWraps)}`);
  } finally { await lc.stop(); }
});

test('작업자: 끄기 HWPX_COWORK_CELL_WRAP=0 → 재지 않는다', { timeout: 120000 }, async () => {
  const narrow = tableDoc([['가상권리관계', '가상 설명']], 4);
  const was = process.env.HWPX_COWORK_CELL_WRAP; process.env.HWPX_COWORK_CELL_WRAP = '0';
  const lc = new LayoutChecker();
  try {
    const r = await lc.estimate([{ bytes: narrow.bytes }], { sparseBelow: 0.15, waitMs: 60000 });
    assert.equal(r.ok, true); assert.equal(r.results[0].cellWraps, undefined);
  } finally { await lc.stop(); if (was == null) delete process.env.HWPX_COWORK_CELL_WRAP; else process.env.HWPX_COWORK_CELL_WRAP = was; }
});

test('addSparse: 좁은 칸 줄 바뀜은 넘침 갈래 항목 하나(막지 않는다) · fresh 는 새 칸이 있을 때만', () => {
  const base = { items: [{ group: 'format', kind: 'no_role', text: '역할 없음', fix: '' }], counts: { format: 1 }, total: 1, blocking: 0 };
  const cells = [
    { page: 0, ref: 's0/p3#t0', row: 1, col: 0, text: '입지', n: 2, lines: 2, most: 1, least: 1, widthMm: 6.5, sizePt: 10, kind: 'split' },
    { page: 0, ref: 's0/p3#t0', row: 3, col: 0, text: '권리관계', n: 4, lines: 4, most: 1, least: 1, widthMm: 6.5, sizePt: 10, kind: 'stack', fresh: true },
    { page: 4, ref: 's0/p9#t0', row: 0, col: 1, text: '서울특별시', n: 5, lines: 2, most: 4, least: 1, widthMm: 40.1, sizePt: 23, kind: 'split' },
  ];
  const out = addSparse(base, [], [], cells);
  const items = out.items.filter((x) => x.kind === 'cell_wrap');
  assert.equal(items.length, 1);
  assert.equal(items[0].group, 'overflow'); assert.equal(items[0].count, 3); assert.deepEqual(items[0].refs, ['s0/p3#t0', 's0/p9#t0']); assert.equal(items[0].fresh, true);
  assert.equal(out.items[0].kind, 'cell_wrap', '넘침 갈래는 서식 일치 앞');
  assert.match(items[0].text, /권리관계/); assert.match(items[0].fix, /col_widths/);
  assert.equal(BLOCKING.has('cell_wrap'), false);
  assert.equal(out.counts.overflow, 1); assert.equal(out.blocking, 0);
  assert.match(checkLine(out), /^넘침 1\(좁은 칸에서 글이 한두 자씩 갈려 줄이 바뀐 칸 3곳\(표 2개\)\)/);
  assert.equal(addSparse(base, [], [], []), base, '없으면 그대로');
  assert.equal(addSparse(base, [], [], cells.map(({ fresh, ...c }) => c)).items[0].fresh, undefined);
});

// pageSlice 꼴: 쪽 0 끝에 한 줄 제목 L(구역 0 문단 5), 쪽 1 = 빈 문단(6) 다음 글(7)
const runAt = (sec, para, y, text) => ({ secIdx: sec, paraIdx: para, parentParaIdx: null, x: 10, y, h: 10, text });
function pages() {
  const p0 = { paras: [[0, 4, 0], [0, 5, 0]], content: new Set(['0/4', '0/5']), body: [runAt(0, 4, 10, '앞 글'), runAt(0, 5, 900, '3. 가상 역할')] };
  const p1 = { paras: [[0, 6, 0], [0, 7, 0]], content: new Set(['0/7']), body: [runAt(0, 6, 10, ''), runAt(0, 7, 30, '본문 글')] };
  return [p0, p1];
}
test('orphanHeads: 다음 쪽 앞머리 빈 문단이 쪽 나눔이면 세지 않는다 · 아니면 센다(lead 에 그 문단들)', () => {
  const h = orphanHeads(pages());
  assert.equal(h.length, 1); assert.deepEqual(h[0].lead, [6, 7]);
  assert.equal(orphanHeads(pages(), (s, p) => (p === 6 ? { pageBreakBefore: true } : null)).length, 0, '빈 문단의 앞에서 쪽 나눔');
  assert.equal(orphanHeads(pages(), (s, p) => (p === 7 ? { pageBreakBefore: true } : null)).length, 0, '다음 글의 쪽 나눔(예전 셈)');
});

test('작업자: 제목 뒤 빈 문단에 쪽 나누기(pageBreak="1")가 있고 글은 그 뒤 → heads 없음(운영 판은 1개 — 오탐)', { timeout: 120000 }, async () => {
  const mk = (brk) => {
    const doc = blank();
    const lines = Array.from({ length: 34 }, (_, i) => `가상 본문 한 줄 ${i + 1}`);
    doc.insertFinalParagraphsAfter(0, 0, [...lines, '3. 가상 기관별 역할', '', '가상 다음 장 본문']); fin(doc);
    if (brk) {
      const x = doc.sections[0].xml; const rec = doc.sections[0].bodyParas[36];
      const head = x.slice(rec.start, x.indexOf('>', rec.start) + 1);
      doc.sections[0].load(x.slice(0, rec.start) + head.replace(/\spageBreak="0"/, ' pageBreak="1"') + x.slice(rec.start + head.length));
    }
    return new Uint8Array(docBytesSync(fin(doc)));
  };
  const lc = new LayoutChecker();
  try {
    const r = await lc.estimate([{ bytes: mk(true) }], { sparseBelow: 0.15, waitMs: 60000 });
    assert.equal(r.ok, true, JSON.stringify(r));
    const [brk] = r.results;
    assert.ok(brk.pages >= 2, JSON.stringify(brk));
    assert.equal(brk.heads, undefined, `빈 문단의 쪽 나누기 = 서식이 정한 새 쪽: ${JSON.stringify(brk.heads)}`);
  } finally { await lc.stop(); }
});

test('영수증: dry_run 서식 점검에 좁은 칸 줄 바뀜(넘침, 막지 않음) · 이 요청이 새로 만든 칸은 fresh · 지금 문서에 있던 칸은 fresh 아님', { timeout: 180000 }, async (t) => {
  const os = await import('node:os');
  const { layoutChecker } = await import('../server/layout-check.js');
  const { Service } = await import('../server/service.js');
  const { Store } = await import('../server/store.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-cellwrap-'));
  t.after(async () => { await layoutChecker().drain(); assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config: { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 } }, ai: { enabled: false } });
  const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
  const take = async (docId) => {
    const rid = (await service.createRequest(docId, { kind: 'instruct', instruction: '표를 채워 줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request.rid;
    await service.agentTake(user, 'codex', 'sess-1', { docId, rid });
    return rid;
  };
  // 첫 열이 좁은 표 — 칸 (0,0) 은 한 자('가'), 칸 (1,0) 은 이미 쌓인 글
  const { bytes, key } = tableDoc([['가', '가상 설명'], ['가상권리관계', '가상 설명']], 4);
  const d = store.create({ fileName: 'w.hwpx', bytes: Buffer.from(bytes), by: user.name }).id;
  const rid = await take(d);
  const dry = await service.agentEdit(d, { rid, dryRun: true, ops: [{ op: 'replace', at: { table: key, row: 0, col: 0 }, whole: true, with: '가상중복지원' }] }, user, 'codex');
  assert.ok(!dry.failed?.length, JSON.stringify(dry.failed));
  assert.ok(String(dry.check ?? '').includes('좁은 칸에서 글이 한두 자씩 갈려 줄이 바뀐 칸 2곳(표 1개)'), JSON.stringify(dry.check));
  const view = await service.formatCheckView(d, { rid, dryRunId: dry.dry_run_id }, user);
  const list = view.items || view.list || [];
  const it = list.find((x) => x.kind === 'cell_wrap');
  assert.ok(it, JSON.stringify(view));
  assert.equal(it.group, '넘침'); assert.equal(it.fresh, true, '새로 쌓인 칸(0,0)'); assert.deepEqual(it.refs, [key]);
  assert.match(it.text, /가상중복지원/);
  assert.equal(Object.keys(dry.pages).includes('cellWraps'), false, '영수증 JSON 에는 서식 점검 항목으로만');
  // 이번 호출이 칸을 고치지 않으면 지금 문서에 있던 칸만 — fresh 아님
  const dry2 = await service.agentEdit(d, { rid, dryRun: true, ops: [{ op: 'insert', after: 's0/p0', text: '가상 끝 줄' }] }, user, 'codex');
  const view2 = await service.formatCheckView(d, { rid, dryRunId: dry2.dry_run_id }, user);
  const it2 = (view2.items || view2.list || []).find((x) => x.kind === 'cell_wrap');
  assert.ok(it2, JSON.stringify(view2)); assert.equal(it2.fresh, undefined); assert.equal(it2.count, 1);
});
