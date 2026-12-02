// Google Drive 편집기 창의 Drive 호출(web/google-drive-api.js — 2026-12-02 office 문서도): 가짜 fetch 로만 본다(Google 을 부르지 않는다).
//   node --test tests/google_drive_api.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDriveFile, overwriteDriveFile, driveKindOf, driveScope } from '../web/google-drive-api.js';

const PK = new Uint8Array([0x50, 0x4b, 3, 4, 1, 2, 3, 4]);
const PDF = new TextEncoder().encode('%PDF-1.4 tiny');
const MD = new TextEncoder().encode('# hi\n');

/** files = { id: { name, mimeType, bytes, version } } — 메타·내려받기·PATCH 올리기만 흉내 낸다 */
function fakeDrive(files) {
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = new URL(url); calls.push({ url: u, opts });
    const id = u.pathname.split('/').pop(); const f = files[id];
    if (!f) return new Response('{}', { status: 404 });
    if (opts.method === 'PATCH') {
      f.bytes = opts.body; f.version = String(Number(f.version) + 1); f.lastType = opts.headers['Content-Type'];
      return Response.json({ id, name: f.name, version: f.version });
    }
    if (u.searchParams.get('alt') === 'media') return new Response(f.bytes, { status: 200 });
    return Response.json({ id, name: f.name, mimeType: f.mimeType || 'application/octet-stream', size: String(f.bytes.length), version: f.version || '1', trashed: false,
      capabilities: { canDownload: true, canEdit: true, canModifyContent: true } }, { headers: { ETag: '"e1"' } });
  };
  return calls;
}

test('권한은 그대로 drive.file 하나', () => {
  assert.equal(driveScope, 'https://www.googleapis.com/auth/drive.file');
});

test('종류: HWPX·DOCX·PPTX·XLSX·PDF·MD·HTML 만', () => {
  assert.equal(driveKindOf('a.hwpx'), 'hwpx'); assert.equal(driveKindOf('A.DOCX'), 'docx'); assert.equal(driveKindOf('b.pptx'), 'pptx');
  assert.equal(driveKindOf('c.xlsx'), 'xlsx'); assert.equal(driveKindOf('d.pdf'), 'pdf'); assert.equal(driveKindOf('e.markdown'), 'md'); assert.equal(driveKindOf('f.htm'), 'html');
  assert.equal(driveKindOf('g.hwp'), null); assert.equal(driveKindOf('h.txt'), null);
});

test('열기: office 파일도 받고 종류를 알린다, 머리 검사는 종류별(zip = PK, PDF = %PDF-)', async () => {
  fakeDrive({ d1: { name: '보고.docx', bytes: PK }, p1: { name: 'scan.pdf', bytes: PDF }, m1: { name: 'notes.md', bytes: MD }, h1: { name: '본문.hwpx', bytes: PK } });
  for (const [id, kind] of [['d1', 'docx'], ['p1', 'pdf'], ['m1', 'md'], ['h1', 'hwpx']]) {
    const { file, bytes } = await openDriveFile('tok', { id });
    assert.equal(file.kind, kind); assert.ok(bytes.length > 0);
  }
});

test('열기 거절: 바이트가 없는 Google 문서, 지원하지 않는 확장자, 종류와 다른 머리', async () => {
  fakeDrive({ g1: { name: '회의록.docx', mimeType: 'application/vnd.google-apps.document', bytes: PK }, t1: { name: 'memo.txt', bytes: MD },
    bad: { name: 'fake.docx', bytes: MD }, badpdf: { name: 'fake.pdf', bytes: PK } });
  await assert.rejects(openDriveFile('tok', { id: 'g1' }), /파일을 선택해 주세요/);
  await assert.rejects(openDriveFile('tok', { id: 't1' }), /파일을 선택해 주세요/);
  await assert.rejects(openDriveFile('tok', { id: 'bad' }), /온전한 DOCX/);
  await assert.rejects(openDriveFile('tok', { id: 'badpdf' }), /온전한 PDF/);
});

test('저장: 같은 Drive 파일에 그 종류의 Content-Type 으로, 버전이 바뀌었으면 멈춘다', async () => {
  const files = { x1: { name: 'deck.pptx', bytes: PK, version: '5' } };
  fakeDrive(files);
  const { file } = await openDriveFile('tok', { id: 'x1' });
  const next = new Uint8Array([0x50, 0x4b, 9, 9]);
  const saved = await overwriteDriveFile('tok', file, next);
  assert.equal(saved.version, '6'); assert.equal(saved.kind, 'pptx');
  assert.match(files.x1.lastType, /presentationml/);
  files.x1.version = '9';   // 다른 곳에서 바뀜
  await assert.rejects(overwriteDriveFile('tok', saved, next), /원본이 변경/);
});
