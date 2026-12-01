// 한 본문 문단에 섞인 각주·미주의 이력과 제안 이동을 실제 브라우저에서 확인한다.
// node tests/ui_footnote_navigation.mjs <새 임시 정보 파일> [studio/dist 후보]
// 위 서버를 띄운 뒤 ego-browser Node에서 verifyFootnoteNavigation({ page, infoPath })를 호출한다.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { HwpxDoc } from '../engine/doc.js';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { api, root, startServer } from './helpers/server.mjs';

const author = '각주 시험 작성자';
const agent = '합성 검토';
const count = (text) => Array.from(text).length;
const NOTES = [
  { kind: '각주', insert: 'insertFootnote', offset: 4, texts: ['첫 각주 앞쪽', '  앞쪽 🌱 반영 전 문구 뒤쪽'] },
  { kind: '미주', insert: 'insertEndnote', offset: 7, texts: ['첫 미주 앞쪽', '  앞쪽 🌱 반영 전 문구 뒤쪽'] },
  { kind: '각주', insert: 'insertFootnote', offset: 10, texts: ['둘째 각주 추적 원문 뒤쪽', '🌱 다음 대기 문구 뒤쪽'] },
  { kind: '미주', insert: 'insertEndnote', offset: 13, texts: ['둘째 미주 추적 원문 🌱 반영 전 문구 뒤쪽', '🌱 다음 대기 문구 뒤쪽'] },
];

async function makeDocument() {
  const pkg = path.resolve(root, process.env.RHWP_PKG || 'vendor/rhwp/pkg');
  const engine = await import(pathToFileURL(path.join(pkg, 'rhwp.js')).href);
  const wasm = await fs.readFile(path.join(pkg, 'rhwp_bg.wasm'));
  globalThis.measureTextWidth ??= (_, text) => count(text) * 10;
  engine.initSync({ module: wasm });
  const hwp = new engine.HwpDocument(await fs.readFile(path.join(root, 'server/templates/blank.hwpx')));
  try {
    hwp.insertText(0, 0, 0, '합성 본문도 반영 전 문구와 대기 문구를 포함합니다.');
    for (const { insert, offset, texts: [first, second] } of NOTES) {
      const { ok, controlIdx } = JSON.parse(hwp[insert](0, 0, offset));
      assert.equal(ok, true);
      assert.equal(JSON.parse(hwp.insertTextInFootnote(0, 0, controlIdx, 0, 2, first)).ok, true);
      assert.equal(JSON.parse(hwp.splitParagraphInFootnote(0, 0, controlIdx, 0, 2 + count(first))).fnParaIndex, 1);
      assert.equal(JSON.parse(hwp.insertTextInFootnote(0, 0, controlIdx, 1, 0, second)).ok, true);
    }
    const doc = await HwpxDoc.load(hwp.exportHwpx());
    const paras = doc.paragraphs({ view: 'final', nested: true }).filter(p => p.where === '각주' || p.where === '미주');
    assert.deepEqual(paras.map(p => [p.where, p.text]), NOTES.flatMap(({ kind, texts: [first, second] }) => [[kind, ` ${first}`], [kind, second]]));
    return { doc, paras, wasmHash: createHash('sha256').update(wasm).digest('hex') };
  } finally {
    hwp.free();
  }
}

const targetRange = (ref, source, text) => {
  const at = source.indexOf(text);
  assert.notEqual(at, -1);
  const start = count(source.slice(0, at));
  return { ref, start, end: start + count(text) };
};

export async function startFootnoteNavigationFixture({ studioDir } = {}) {
  const srv = await startServer({
    config: { tutorial: { enabled: false }, verify: { pages: false }, documents: { defaultEditMode: 'review' } },
    env: studioDir ? { HWPX_COWORK_STUDIO_DIR: path.resolve(studioDir) } : {},
    users: [{ name: author, role: 'admin' }],
  });
  try {
    const user = srv.users.admin;
    const store = new Store(srv.dataDir);
    const service = new Service({ store, config: { root: srv.tmpDir, dataDir: srv.dataDir, tutorial: { enabled: false }, verify: { pages: false } },
      hub: { broadcast() {}, broadcastAll() {} }, ai: { enabled: false } });
    const { doc, paras, wasmHash } = await makeDocument();
    const [ , appliedFootnote, , appliedEndnote, trackedFootnote, pendingFootnote, trackedEndnote, pendingEndnote ] = paras;
    const applied = [appliedFootnote, appliedEndnote, trackedEndnote];
    const tracked = [trackedFootnote, trackedEndnote];
    const pending = [pendingFootnote, pendingEndnote];
    const corrected = '추적 교정';
    for (const p of tracked) {
      const range = targetRange(p.ref, p.text, '추적 원문');
      doc.replaceTracked(p.ref, range.start, range.end, corrected, { author });
    }
    const id = store.create({ fileName: '합성 각주·미주 이동.hwpx', bytes: Buffer.from(await doc.save()), by: author,
      settings: { editMode: 'realtime', track: 'final', aiApply: 'manual', aiMemo: 'none' } }).id;
    const makeRequest = async () => (await service.createRequest(id, {
      kind: 'instruct', target: { scope: 'document' }, instruction: '각주·미주 문구를 교정해 주세요.', route: 'queue',
    }, user)).request;
    const appliedRequest = await makeRequest();
    const appliedProposals = [];
    for (const p of applied) appliedProposals.push(await service.propose(id, {
      ref: p.ref, find: '반영 전 문구', replace: '반영된 문구', rid: appliedRequest.rid, memo: false,
    }, user, agent));
    await service.completeRequest(id, appliedRequest.rid, { summary: '각주·미주 교정 완료' }, user, agent);
    for (const p of appliedProposals) await service.applyProposal(id, p.pid, user);
    await service.patchSettings(id, { editMode: 'review' }, user);
    const pendingRequest = await makeRequest();
    const pendingProposals = [];
    for (const p of pending) pendingProposals.push(await service.propose(id, {
      ref: p.ref, find: '대기 문구', replace: '제안 문구', rid: pendingRequest.rid, memo: false,
    }, user, agent));
    await service.completeRequest(id, pendingRequest.rid, { summary: '각주·미주 제안 완료' }, user, agent);
    const current = await store.doc(id);
    const { proposals } = store.readMeta(id);
    const changes = current.changes();
    return { stop: srv.stop, trial: {
      base: srv.base, id, user, wasmHash, pendingRequest: pendingRequest.rid,
      paragraphs: current.paragraphs({ view: 'final', nested: true }).map(({ ref, text }) => ({ ref, text })),
      applied: appliedProposals.map(({ pid, ref }, i) => {
        const record = proposals.find(p => p.pid === pid);
        assert.equal(record.status, 'applied');
        const range = targetRange(ref, current.text(ref), '반영된 문구');
        assert.deepEqual([record.appliedRange.ref, record.appliedRange.start, record.appliedRange.end], [ref, range.start, range.end]);
        return { ...range, pid, kind: applied[i].where };
      }),
      tracked: tracked.map(p => {
        const change = changes.find(c => c.ref === p.ref && c.type === 'Insert' && c.text === corrected);
        assert.ok(change);
        return { ...targetRange(p.ref, current.text(p.ref), corrected), changeId: change.id, kind: p.where };
      }),
      pending: pendingProposals.map(({ pid, ref }, i) => ({ ...targetRange(ref, current.text(ref), '대기 문구'), pid, kind: pending[i].where })),
    } };
  } catch (error) {
    await srv.stop();
    throw error;
  }
}

async function assertClick(page, selector, expected, trial, marker) {
  const { ref, start, end } = expected;
  await page.waitForSelector(selector, { state: 'visible', timeout: 10000 });
  if (selector.includes('.hist-jump')) {
    await page.evaluate(s => document.querySelector(s)?.scrollIntoView({ block: 'center' }), selector);
  }
  const seen = await page.evaluate(() => window.footnoteFocusCalls.length);
  await page.click(selector, { label: `해당 ${expected.kind} 위치로 이동` });
  await page.waitForFunction(n => window.footnoteFocusCalls.length > n, seen, { timeout: 10000 });
  const actual = await page.evaluate(() => window.footnoteFocusCalls.at(-1));
  assert.deepEqual({ ref: actual.args.ref, start: actual.args.start, end: actual.args.end }, { ref, start, end });
  assert.equal(actual.ok, true, `${expected.kind} 범위 ${ref}:${start}–${end}에 이동`);
  assert.equal(actual.subEditor, true, `${expected.kind} 내부 편집 모드에 진입`);
  const editorRevision = () => window.__doc.editor.editRevision();
  const before = await page.evaluate(editorRevision);
  await page.keyboard.insertText(marker);
  await page.waitForFunction(n => window.__doc.editor.editRevision() > n, before, { timeout: 10000 });
  await page.evaluate(() => window.__doc.editor.saveNow());
  const read = api(trial.base, trial.user.token);
  const bytes = await read(`/api/docs/${trial.id}/drafts/mine/file`);
  const draft = await HwpxDoc.load(bytes);
  assert.deepEqual(draft.paragraphs({ view: 'final', nested: true }).map(p => ({ ref: p.ref, text: p.text })),
    trial.paragraphs.map(p => {
      if (p.ref !== ref) return p;
      const chars = Array.from(p.text);
      return { ...p, text: chars.slice(0, start).join('') + marker + chars.slice(start).join('') };
    }), '입력한 (시험용) 한 글자는 해당 주석 문단의 원문 시작 위치에만 들어갑니다');
  const after = await page.evaluate(editorRevision);
  await page.keyboard.press('Control+z');
  await page.waitForFunction(n => window.__doc.editor.editRevision() > n, after, { timeout: 10000 });
  await page.evaluate(() => window.__doc.editor.saveNow());
  return actual;
}

export async function verifyFootnoteNavigation({ page, infoPath }) {
  const trial = JSON.parse(await fs.readFile(infoPath, 'utf8'));
  assert.match(trial.base, /^http:\/\/127\.0\.0\.1:\d+$/);
  await page.goto(`${trial.base}/?teaser=0`);
  await page.evaluate((token) => {
    localStorage.setItem('hwpx.token', token);
    localStorage.setItem('hwpx.view', 'detail');
  }, trial.user.token);
  await page.goto(`${trial.base}/?teaser=0&footnote-test=1#/doc/${trial.id}`);
  await page.waitForFunction(id => window.__doc?.id === id && (window.__doc.editor?.ready || window.__doc.editor?.error), trial.id, { timeout: 30000 });
  assert.equal(await page.evaluate(() => window.__doc.editor.error || ''), '', '편집기가 열립니다');
  await page.evaluate(() => {
    const editor = window.__doc.editor;
    const focus = editor.focusRange.bind(editor);
    window.footnoteFocusCalls = [];
    editor.focusRange = async args => {
      const ok = await focus(args);
      const frame = editor.frame();
      const stats = frame.contentWindow.rhwpCowork.debug.stats();
      window.footnoteFocusCalls.push({ args, ok, subEditor: stats.editor.subEditor });
      return ok;
    };
  });

  await page.click('[role=tab][data-tab=history]', { label: '이력 탭 열기' });
  await page.waitForSelector('.hist-applied > summary', { state: 'visible', timeout: 10000 });
  await page.click('.hist-applied > summary', { label: 'AI 반영 내역 펼치기' });
  const history = [];
  for (const target of [...trial.applied].reverse()) history.push(await assertClick(page, `.hist-applied [data-pid="${target.pid}"] .hist-jump`, target, trial, '甲'));

  await page.click('[role=tab][data-tab=change]', { label: '변경 추적 탭 열기' });
  const tracked = [];
  for (const target of trial.tracked) tracked.push(await assertClick(page, `.tab-change .chg .ref:text-is("${target.ref}")`, target, trial, '乙'));

  await page.click('[role=tab][data-tab=review]', { label: '검토 탭에서 제안 열기' });
  const proposal = [];
  for (const target of trial.pending) proposal.push(await assertClick(page, `.tab-review .rcard[data-kind=proposal][data-id="${target.pid}"] .rc-head`, target, trial, '丙'));
  return { wasmHash: trial.wasmHash, history, tracked, proposal };
}

async function serveFixture(infoPath, studioDir) {
  assert.ok(infoPath, '새 임시 정보 파일 경로가 필요합니다');
  const { trial, stop } = await startFootnoteNavigationFixture({ studioDir });
  const stopped = Promise.withResolvers();
  const lease = setTimeout(stopped.resolve, 120000);
  const onInterrupt = () => stopped.resolve();
  process.once('SIGINT', onInterrupt);
  let wroteInfo = false;
  try {
    await fs.writeFile(infoPath, JSON.stringify(trial), { flag: 'wx', mode: 0o600 });
    wroteInfo = true;
    console.log('READY: isolated footnote navigation fixture');
    await stopped.promise;
  } finally {
    clearTimeout(lease);
    process.off('SIGINT', onInterrupt);
    if (wroteInfo) await fs.rm(infoPath, { force: true });
    await stop();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await serveFixture(process.argv[2], process.argv[3]);
}
