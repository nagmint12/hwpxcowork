// 문서함 [새 문서로 시작]에서 한글 말고도 고르기(2026-12-01 — 사용자 지시 '새 문서의 시작에 doc ppt 등 여러 가지 옵션도').
//  - /api/office/config 의 create = 빈 파일을 만들 수 있고 편집기 화면이 있는 종류
//  - POST /api/office/new: 빈 DOCX(A4·맑은 고딕 = GenOffice Docs 앱의 새 문서 선택지, 언어만 한국어)·PPTX·XLSX·MD·HTML,
//    같은 자리 같은 제목(한글 문서 포함)이면 '(2)', 자리 권한(작성), 만들 수 없는 종류(PDF) 거절
//  - 만든 빈 문서를 편집기 세션으로 열 수 있다(앱 메인 묶음이 있는 종류)
// 실제 server/index.js 를 임시 config(office 켬)·임시 data·빈 포트로. 모델·네트워크 호출 없음.
// 실행: runtime\node.exe --test integrations/genoffice/tests/office-new.test.mjs   (먼저 electron-host/build.mjs blank)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startServer } from '../../../tests/helpers/server.mjs';
import { officeAppsAvailable } from '../../../server/office-host.js';
import { officeBlankAvailable } from '../../../server/office.js';

const JSZip = createRequire(import.meta.url)('jszip');
const apps = officeAppsAvailable();
const APP_OF = { pptx: 'slides', xlsx: 'sheets', md: 'markdown', html: 'html' };

test('새 문서: 종류별 빈 파일·제목 겹침 (2)·자리 권한·만들 수 없는 종류 거절', { skip: officeBlankAvailable('docx') ? false : '빈 문서 생성기 묶음 없음(electron-host/build.mjs blank) — 미검증' }, async (t) => {
  const srv = await startServer({ config: { mcp: {}, office: { enabled: true } } });
  t.after(() => srv.stop());
  const A = srv.api('a');
  const hA = { Authorization: `Bearer ${srv.tokens.a}`, 'Content-Type': 'application/json' };
  const hB = { Authorization: `Bearer ${srv.tokens.b}`, 'Content-Type': 'application/json' };
  const post = (h, body) => fetch(`${srv.base}/api/office/new`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const cfg = await A('/api/office/config');
  // 편집기 화면이 있는 종류만(PDF 는 만들지 않는다)
  assert.ok(!cfg.create.includes('pdf'), cfg.create.join(','));
  for (const k of ['pptx', 'xlsx', 'md', 'html']) assert.equal(cfg.create.includes(k), !!apps[APP_OF[k]], `${k}: ${cfg.create.join(',')}`);
  assert.equal(cfg.create.includes('docx'), !!cfg.docsEditor);
  assert.ok(cfg.create.length, '만들 수 있는 종류가 없습니다 — 편집기 빌드가 없는 PC(미검증)');

  const made = {};
  for (const kind of cfg.create) {
    const r = await post(hA, { kind, title: '새 문서', space: 'private' });
    const j = await r.json();
    assert.equal(r.status, 201, `${kind}: ${JSON.stringify(j)}`);
    assert.equal(j.kind, kind);
    assert.equal(j.version, 1);
    assert.ok(j.perms.includes('edit') && j.perms.includes('manage'), j.perms.join(','));
    made[kind] = j;
  }
  // 같은 자리에 같은 제목이 이미 있으면(종류가 달라도) 뒤에 (n) — 한글 새 문서와 같은 규칙
  const titles = Object.values(made).map((d) => d.title);
  assert.equal(titles[0], '새 문서');
  assert.deepEqual(titles.slice(1), titles.slice(1).map((_, i) => `새 문서 (${i + 2})`));
  const hw = await A('/api/library/docs', { method: 'POST', body: { title: '회의록', space: 'private' } });
  assert.equal(hw.title, '회의록');
  const k0 = cfg.create[0];
  const dup = await (await post(hA, { kind: k0, title: ' 회의록 ', space: 'private' })).json();
  assert.equal(dup.title, '회의록 (2)');
  // 끝의 확장자·파일 이름에 못 쓰는 글자
  if (cfg.create.includes('md')) assert.equal((await (await post(hA, { kind: 'md', title: '메모/초안.md', space: 'private' })).json()).title, '메모_초안');

  // 파일 내용: GenOffice 생성기 그대로
  const file = async (d) => Buffer.from(await (await fetch(`${srv.base}/api/office/${d.id}/file`, { headers: hA })).arrayBuffer());
  if (made.docx) {
    const z = await JSZip.loadAsync(await file(made.docx));
    const docXml = await z.file('word/document.xml').async('string');
    assert.match(docXml, /<w:pgSz w:w="11906" w:h="16838"\/>/, 'A4');
    assert.match(await z.file('word/styles.xml').async('string'), /w:eastAsia="Malgun Gothic"/);
  }
  if (made.pptx) assert.ok((await JSZip.loadAsync(await file(made.pptx))).file('ppt/slides/slide1.xml'));
  if (made.xlsx) assert.ok((await JSZip.loadAsync(await file(made.xlsx))).file('xl/worksheets/sheet1.xml'));
  if (made.html) assert.match((await file(made.html)).toString('utf8'), /<title>새 문서 \(\d\)<\/title>|<title>새 문서<\/title>/);

  // 자리 권한: 남의 개인 문서함·공용 맨 위(관리자만 작성)에는 만들지 못한다
  assert.equal((await post(hB, { kind: k0, title: 'x', space: 'private', owner: srv.users.a.name })).status, 403);
  // 만들 수 없는 종류
  assert.equal((await post(hA, { kind: 'pdf', title: 'x', space: 'private' })).status, 400);
  assert.equal((await post(hA, { kind: 'exe', title: 'x', space: 'private' })).status, 400);
  // 폴더 안에 만들기
  const folder = await A('/api/folders', { method: 'POST', body: { name: '자료', space: 'private' } });
  const inF = await (await post(hA, { kind: k0, title: '새 문서', folderId: folder.id })).json();
  assert.equal(inF.folderId, folder.id);
  assert.equal(inF.title, '새 문서');

  // 만든 빈 문서를 편집기 세션으로 열 수 있다(메인 묶음이 있는 종류)
  for (const kind of ['pptx', 'xlsx', 'md', 'html']) {
    if (!made[kind] || !apps[APP_OF[kind]]) continue;
    const s = await A(`/api/office/${made[kind].id}/app/session`, { method: 'POST' });
    assert.ok(s.sid && s.canEdit, `${kind}: ${JSON.stringify(s)}`);
    await fetch(`${srv.base}/api/office/${made[kind].id}/app/session?sid=${s.sid}`, { method: 'DELETE', headers: hA }).catch(() => {});
  }
});
