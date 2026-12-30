// 문서함 다운로드(web/library-download.js): 고른 문서·폴더 → 받을 목록, 파일 이름, ZIP 묶기, 일부 실패
// 목적: 문서함에서 여러 문서를 한 번에 받는 기능(2026-12-30 사용자 지시)에서 문서가 빠지거나 덮이거나 깨진 ZIP 이 나오지 않게 지킨다
import { test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { downloadPlan, downloadDocs, safeName, uniquePath, zipWriter, crc32 } from '../web/library-download.js';

const F = (id, name, parentId = null) => ({ id, name, parentId });
const D = (id, title, folderId = null, more = {}) => ({ id, title, fileName: `${title}.hwpx`, folderId, updatedAt: '2026-12-30T00:45:00Z', ...more });
const lib = {
  folders: [F('a', '기획'), F('a1', '2026', 'a'), F('b', '빈 폴더'), F('c', '기획', 'zz')],
  docs: [D('1', '계획', 'a'), D('2', '계획', 'a'), D('3', '세부', 'a1'), D('4', '밖'), D('5', '다른 기획', 'c')],
};
const folder = (id) => ({ kind: 'folder', folder: lib.folders.find((f) => f.id === id) });
const doc = (id) => ({ kind: 'doc', doc: lib.docs.find((d) => d.id === id) });
const head = (name, extra = {}) => new Headers({ 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`, ...extra });
const fetchDoc = async (d) => ({ bytes: new TextEncoder().encode(`본문 ${d.id}`).buffer, headers: head(`${d.title}.hwpx`) });

test('받을 목록: 폴더는 하위 폴더까지, 같은 문서는 한 번, 이름 같은 폴더는 따로, 빈 폴더는 없음', () => {
  assert.deepEqual(downloadPlan(lib, [folder('a'), doc('1'), doc('4'), folder('c')]).map((x) => x.dir + x.doc.id), ['기획/1', '기획/2', '기획/2026/3', '4', '기획 (2)/5']);
  assert.deepEqual(downloadPlan(lib, [folder('b')]), []);
  const loop = { folders: [F('x', '가', 'y'), F('y', '나', 'x')], docs: [D('9', '글', 'x')] };
  assert.equal(downloadPlan(loop, [{ kind: 'folder', folder: loop.folders[0] }]).length, 1, '고리로 이어진 폴더에서 멈춘다');
});

test('파일 이름: Windows 에서 못 쓰는 글자·장치 이름, 같은 이름에는 번호', () => {
  assert.deepEqual([safeName('가/나:다?.hwpx'), safeName('보고서. '), safeName('con.hwpx'), safeName('..'), safeName('')], ['가_나_다_.hwpx', '보고서', '_con.hwpx', '문서', '문서']);
  const used = new Set();
  assert.deepEqual(['A.hwpx', 'a.hwpx', 'A.hwpx', 'A.docx'].map((n) => uniquePath('', n, used)), ['A.hwpx', 'a (2).hwpx', 'A (3).hwpx', 'A.docx']);
});

test('ZIP: 다른 도구가 읽고, 한글 이름·폴더·내용이 그대로', async () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const steps = [];
  const got = await downloadDocs(downloadPlan(lib, [folder('a'), doc('4')]), { fetchDoc, zipName: '공용/문서함', onStep: (i, n) => steps.push(`${i}/${n}`) });
  assert.deepEqual([got.name, got.done, got.failed.length, steps.join(' ')], ['공용_문서함.zip', 4, 0, '1/4 2/4 3/4 4/4']);
  const z = await JSZip.loadAsync(await got.blob.arrayBuffer(), { checkCRC32: true });
  const files = Object.keys(z.files).filter((n) => !z.files[n].dir).sort();
  assert.deepEqual(files, ['기획/2026/세부.hwpx', '기획/계획 (2).hwpx', '기획/계획.hwpx', '밖.hwpx']);
  assert.equal(await z.file('기획/계획 (2).hwpx').async('string'), '본문 2');
});

test('하나 = 그 파일 그대로, 일부 실패 = 나머지는 받고 알림, 모두 실패 = 파일 없음, 변경 추적 포함으로 받은 것 표시', async () => {
  const one = await downloadDocs(downloadPlan(lib, [doc('4')]), { fetchDoc, single: true });
  assert.deepEqual([one.name, await one.blob.text()], ['밖.hwpx', '본문 4']);
  const some = await downloadDocs(downloadPlan(lib, [folder('a')]), { zipName: 'x', fetchDoc: async (d) => { if (d.id === '2') throw new Error('권한 없음'); const r = await fetchDoc(d); return d.id === '3' ? { ...r, headers: head('세부.hwpx', { 'X-Export-Fallback': 'tracked' }) } : r; } });
  assert.deepEqual([some.done, some.failed.map((x) => x.doc.id), some.tracked.map((d) => d.id)], [2, ['2'], ['3']]);
  const none = await downloadDocs(downloadPlan(lib, [folder('a')]), { zipName: 'x', fetchDoc: async () => { throw new Error('끊김'); } });
  assert.deepEqual([none.blob, none.done, none.failed.length], [null, 0, 3]);
});

test('ZIP 한도를 넘으면 깨진 파일을 만들지 않고 던진다', () => {
  const z = zipWriter({ maxBytes: 300 }); z.add('a', new Uint8Array(50));
  assert.throws(() => z.add('b', new Uint8Array(200)), { code: 'ZIP_TOO_BIG' });
});
