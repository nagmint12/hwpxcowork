// 2026-12-10 서식 작업 §5.4-1: 웹 파일 받기(save_result_file {url})가 ① 게시판 내려받기 주소(Referer 없으면 404 — 12-09 17:05 실행 실패, gses.example.ac.kr 실측)를 받고
// ② 파일이 아닌 페이지(HTML)를 받으면 저장하지 않고 페이지 안 첨부 링크 후보를 돌려주고 ③ Content-Disposition 의 한글 이름(퍼센트 인코딩·EUC-KR)을 푼다.
// 외부 네트워크 없이 가짜 웹 서버(요청 함수 바꿔 끼우기)로.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { Store } from '../server/store.js';
import { Service } from '../server/service.js';
import { createWorkFiles, fetchSourceFile } from '../server/work-files.js';
import { downloadWorkFile, dispositionName } from '../server/work-file-download.js';
import { looksLikeHtml, pageLinks } from '../server/web-page-links.js';
import { fixture } from './helpers/server.mjs';

const HWP = fs.readFileSync(fixture('hwp_import_min.hwp'));
const HWPX = fs.readFileSync(fixture('tool_memo_tracked.hwpx'));

/** 가짜 웹 서버: handler(url, headers) → { status, headers, body } */
function fakeWeb(handler, visits = []) {
  return (url, options, callback) => {
    visits.push({ url: String(url), headers: options.headers });
    const req = new EventEmitter();
    req.setTimeout = () => req; req.destroy = () => req;
    req.end = () => queueMicrotask(() => {
      const out = handler(new URL(String(url)), options.headers || {});
      const response = Readable.from(out.body == null ? [] : [Buffer.isBuffer(out.body) ? out.body : Buffer.from(out.body)]);
      response.statusCode = out.status || 200; response.headers = out.headers || {};
      callback(response);
    });
    return req;
  };
}

// 국내 게시판(바로 걸기 막기): 같은 출처 Referer 가 없으면 404 — 실측 머리글 꼴(Content-Disposition 의 따옴표 안 퍼센트 인코딩)
const BOARD = 'https://gses.example.ac.kr/information/documents?md=down&bbsidx=3561&fileidx=1854';
const boardServer = (u, h) => {
  if (u.searchParams.get('md') !== 'down') return { status: 404 };
  if (!h.Referer || new URL(h.Referer).origin !== u.origin) return { status: 404, body: 'Not Found' };
  return { headers: { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="102_${encodeURIComponent('논문-학위논문제본및인쇄요령한국대_규정')}.hwp"` }, body: HWP };
};

test('게시판 내려받기 주소: 같은 출처 Referer 를 실어 받는다(없으면 404 이던 꼴) · 따옴표 안 퍼센트 인코딩 이름', async () => {
  const visits = [];
  const out = await downloadWorkFile(BOARD, { web: true, request: fakeWeb(boardServer, visits) });
  assert.equal(visits.length, 1, '한 번에 받는다');
  assert.equal(visits[0].headers.Referer, 'https://gses.example.ac.kr/');
  assert.deepEqual(out.bytes, HWP);
  assert.equal(out.name, '102_논문-학위논문제본및인쇄요령한국대_규정.hwp');
  // 리디렉션으로 다른 출처에 가면 Referer 도 그 출처(앞 주소를 알리지 않는다)
  const v2 = [];
  await downloadWorkFile('https://www.example.org/go?id=1', { web: true, request: fakeWeb((u) => (u.host === 'www.example.org'
    ? { status: 302, headers: { location: 'https://files.example.net/x/f.hwp' } } : { body: HWP }), v2) });
  assert.deepEqual(v2.map((v) => v.headers.Referer), ['https://www.example.org/', 'https://files.example.net/']);
  // Work 파일 주소(web 아님)는 예전처럼 Referer·클라이언트 이름 없이
  const v3 = [];
  await downloadWorkFile('https://files.example.com/f?sig=1', { request: fakeWeb(() => ({ body: HWP }), v3) });
  assert.equal(v3[0].headers.Referer, undefined); assert.equal(v3[0].headers['User-Agent'], undefined);
});

test('Content-Disposition 이름: RFC 5987(UTF-8·EUC-KR) · 퍼센트 인코딩 · latin1 로 온 UTF-8 · EUC-KR 바이트 · 경로 조각', () => {
  const euckr = Buffer.from([0xC7, 0xD0, 0xC0, 0xA7, 0xB3, 0xED, 0xB9, 0xAE]);   // '학위논문'(EUC-KR)
  assert.equal(dispositionName("attachment; filename*=UTF-8''%ED%95%99%EC%9C%84.hwp"), '학위.hwp');
  assert.equal(dispositionName(`attachment; filename*=EUC-KR''${[...euckr].map((b) => `%${b.toString(16).toUpperCase()}`).join('')}.hwp`), '학위논문.hwp');
  assert.equal(dispositionName(`attachment; filename="${encodeURIComponent('서식 양식')}.hwpx"`), '서식 양식.hwpx');
  assert.equal(dispositionName(`attachment; filename="${Buffer.from('서식.hwpx', 'utf8').toString('latin1')}"`), '서식.hwpx');
  assert.equal(dispositionName(`attachment; filename="${Buffer.concat([euckr, Buffer.from('.hwp')]).toString('latin1')}"`), '학위논문.hwp');
  assert.equal(dispositionName('attachment; filename="C:\\temp\\form.hwp"'), 'form.hwp');
  assert.equal(dispositionName('attachment; filename=report.pdf; size=10'), 'report.pdf');
  assert.equal(dispositionName('inline'), null);
});

const PAGE = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>학위논문 양식 &amp; 요령 | 대학원</title></head><body>
<nav><a href="/">처음</a> <a href="/notice?md=view&amp;bbsidx=1">공지</a> <a href="javascript:void(0)">닫기</a></nav>
<div class="files">
 <a href="/information/documents?md=down&amp;bbsidx=3561&amp;fileidx=1854"><img src="i.gif" alt=""> 학위논문 작성 양식.hwp</a>
 <a href="https://cdn.example.ac.kr/forms/%ED%91%9C%EC%A7%80.hwpx" download>표지</a>
 <a href="http://localhost/secret.hwp">내부</a>
 <a href="/files/guide.pdf">작성 요령(PDF)</a>
 <a href="/files/guide.pdf#p2">같은 파일 다른 조각</a>
</div></body></html>`;

test('페이지 링크 뽑기: 파일·내려받기 꼴만, 상대 주소 풀기, 내부 주소·javascript 빼기, 같은 주소는 한 번', () => {
  assert.equal(looksLikeHtml(Buffer.from(PAGE)), true);
  assert.equal(looksLikeHtml(HWP), false);
  assert.equal(looksLikeHtml(Buffer.from('<?xml version="1.0"?><svg/>'), 'image/svg+xml'), false);
  assert.equal(looksLikeHtml(Buffer.from('\n <script>x</script><a href="f.hwp">f</a>'), 'text/html; charset=utf-8'), true);
  const { title, links } = pageLinks(Buffer.from(PAGE), { base: 'https://gses.example.ac.kr/information/documents?md=view&bbsidx=3561' });
  assert.equal(title, '학위논문 양식 & 요령 | 대학원');
  assert.deepEqual(links, [
    { name: '학위논문 작성 양식.hwp', url: 'https://gses.example.ac.kr/information/documents?md=down&bbsidx=3561&fileidx=1854' },
    { name: '표지', url: 'https://cdn.example.ac.kr/forms/%ED%91%9C%EC%A7%80.hwpx' },
    { name: '작성 요령(PDF)', url: 'https://gses.example.ac.kr/files/guide.pdf' },
  ]);
  // 이름도 확장자도 없는 내려받기 꼴 링크는 확장자 링크 뒤에
  const hint = pageLinks(Buffer.from('<html><body><a href="/bbs/download.do?atchFileId=F1">첨부1</a> <a href="/a.pdf">a</a></body></html>'), { base: 'https://x.example.kr/' }).links;
  assert.deepEqual(hint.map((l) => l.name), ['a', '첨부1']);
  // EUC-KR 페이지
  const kr = Buffer.concat([Buffer.from('<html><head><meta http-equiv="Content-Type" content="text/html; charset=euc-kr"></head><body><a href="/down.php?fileidx=7">'), Buffer.from([0xBE, 0xE7, 0xBD, 0xC4]), Buffer.from('</a></body></html>')]);
  assert.deepEqual(pageLinks(kr, { base: 'https://b.example.kr/view.php' }).links, [{ name: '양식', url: 'https://b.example.kr/down.php?fileidx=7' }]);
});

test('페이지 링크 뽑기(검토 고침): 닫히지 않은 <a> 가 많은 큰 글도 곧 끝난다 · 사진 기사는 후보 없음 · 머리글 EUC-KR · <base href>', () => {
  // 닫히지 않은 <a> 20만 개(약 2MB) — 예전 정규식은 제곱 시간(2MB 약 30초)이었다
  const evil = Buffer.from(`<html><body>${'<a href="/x.hwp">x'.repeat(110000)}</body></html>`);
  let t0 = Date.now(); const big = pageLinks(evil, { base: 'https://e.example.kr/' }); const ms = Date.now() - t0;
  assert.ok(ms < 1500, `큰 글 훑기 ${ms}ms`);
  assert.equal(big.links.length, 1, '같은 주소는 한 번');
  const noGt = Buffer.from(`<html><body>${'<a href="/y.hwp" '.repeat(120000)}`);
  t0 = Date.now(); pageLinks(noGt, { base: 'https://e.example.kr/' }); assert.ok(Date.now() - t0 < 1500, '닫는 > 가 없는 글');
  // 사진·글 링크뿐인 보통 기사 — 후보 없음(저장 길로)
  const news = Buffer.from(`<html><head><title>기사</title></head><body><a href="/img/photo1.jpg">사진 크게 보기</a> <a href="/p/2.png"><img src="t.png"></a>
    <a href="/raw/readme.md">readme.md</a> <a href="/notes.txt">notes.txt</a> <a href="/download">앱 내려받기 안내</a> <a href="/view?id=3">다음 기사</a>
    <a href="/f/a.jpg" download="a.jpg">사진 받기</a></body></html>`);
  assert.deepEqual(pageLinks(news, { base: 'https://news.example.kr/a/1' }).links, []);
  // 머리글로만 EUC-KR 을 알리는 페이지: 링크 이름을 바르게, 생 한글 href 는 그 바이트대로 퍼센트 인코딩
  const kr = Buffer.concat([Buffer.from('<html><body><a href="/files/'), Buffer.from([0xBE, 0xE7, 0xBD, 0xC4]), Buffer.from('.hwp">'), Buffer.from([0xBE, 0xE7, 0xBD, 0xC4]), Buffer.from(' 1</a></body></html>')]);
  assert.deepEqual(pageLinks(kr, { base: 'https://k.example.kr/b/view', charset: 'EUC-KR' }).links, [{ name: '양식 1', url: 'https://k.example.kr/files/%BE%E7%BD%C4.hwp' }]);
  assert.deepEqual(pageLinks(kr, { base: 'https://k.example.kr/b/view', mime: 'text/html; charset=ks_c_5601-1987' }).links[0].name, '양식 1');
  // <base href> 로 상대 주소를 푼다
  const based = Buffer.from('<html><head><base href="https://cdn.example.kr/forms/"></head><body><a href="f.hwpx">서식</a></body></html>');
  assert.deepEqual(pageLinks(based, { base: 'https://www.example.kr/page' }).links, [{ name: '서식', url: 'https://cdn.example.kr/forms/f.hwpx' }]);
});

async function setup() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-web-page-'));
  const users = [{ name: '작성자', token: 'test-only-web-page', role: 'editor' }];
  const config = { users, publicUrl: 'https://files.example.test', attachments: { maxBytes: 4194304, maxPerDoc: 100, webFetch: true }, agents: { leaseMinutes: 15 } };   // 서버 쪽 받기는 관리자가 켠 서버에서만(2026-12-11)
  const service = new Service({ store: new Store(temp), config, hub: { broadcast() {} }, ai: { enabled: false } });
  const user = { ...users[0], agentSession: 's' };
  const doc = await service.createDocument({ fileName: 'sample.hwpx', bytes: HWPX, user });
  return { service, user, doc, config, close: () => { const r = path.resolve(temp); assert.ok(path.basename(r).startsWith('hwpx-web-page-')); fs.rmSync(r, { recursive: true, force: true }); } };
}

test('save_result_file: 페이지(HTML)면 저장하지 않고 링크 후보 → 후보 주소로 다시 부르면 파일을 받는다', async () => {
  const s = await setup();
  try {
    const visits = [];
    const site = fakeWeb((u, h) => {
      if (u.searchParams.get('md') === 'view') return { headers: { 'content-type': 'text/html; charset=utf-8' }, body: PAGE };
      if (u.searchParams.get('md') === 'down') return boardServer(u, h);
      if (u.pathname === '/news') return { headers: { 'content-type': 'text/html' }, body: '<html><head><title>기사</title></head><body><p>본문 글</p><a href="/other">다른 기사</a></body></html>' };
      return { status: 404 };
    }, visits);
    const work = createWorkFiles({ config: s.config, service: s.service, download: (url, opts) => downloadWorkFile(url, { ...opts, request: site }) });
    const before = (await s.service.listAttachments(s.doc.id)).length;
    const page = await work.save({ doc_id: s.doc.id, url: 'https://gses.example.ac.kr/information/documents?md=view&bbsidx=3561' }, s.user, null);
    assert.equal(page.saved, false); assert.equal(page.aid, undefined);
    assert.equal(page.page.title, '학위논문 양식 & 요령 | 대학원');
    assert.equal(page.links.length, 3);
    assert.match(page.note, /웹 페이지/);
    assert.equal((await s.service.listAttachments(s.doc.id)).length, before, '첨부가 늘지 않는다');
    const pick = page.links.find((l) => /md=down/.test(l.url));
    const saved = await work.save({ doc_id: s.doc.id, url: pick.url }, s.user, null);
    assert.ok(saved.aid); assert.equal(saved.name, '102_논문-학위논문제본및인쇄요령한국대_규정.hwp');
    // 링크가 없는 글 페이지는 예전처럼 .html 첨부
    const news = await work.save({ doc_id: s.doc.id, url: 'https://gses.example.ac.kr/news' }, s.user, null);
    assert.ok(news.aid); assert.match(news.name, /\.html$/);
    // file_name 을 .html 로 주면 링크가 있는 페이지도 그대로 저장한다(그 페이지를 받으려는 것)
    const keep = await work.save({ doc_id: s.doc.id, url: 'https://gses.example.ac.kr/information/documents?md=view&bbsidx=3561', file_name: '안내.html' }, s.user, null);
    assert.ok(keep.aid); assert.equal(keep.name, '안내.html');
  } finally { s.close(); }
});

test('fetchSourceFile(office MCP 도 같은 길): 페이지 → { page }, 파일 → { name, bytes }', async () => {
  const download = async (url) => (url.includes('view') ? { bytes: Buffer.from(PAGE), mime: 'text/html', name: null, url } : { bytes: HWP, mime: '', name: null, url });
  const p = await fetchSourceFile({ web: true, source: 'https://gses.example.ac.kr/x?md=view' }, { download });
  assert.equal(p.page.saved, false); assert.equal(p.bytes, undefined);
  const f = await fetchSourceFile({ web: true, source: 'https://gses.example.ac.kr/f.hwp' }, { download });
  assert.equal(f.name, 'f.hwp'); assert.deepEqual(f.bytes, HWP);
  // ChatGPT 파일 참조(web 아님)는 HTML 이어도 그대로 저장 길
  const g = await fetchSourceFile({ web: false, source: 'https://files.example.com/a?md=view' }, { file: { file_name: 'a.html' }, download });
  assert.equal(g.page, undefined); assert.equal(g.name, 'a.html');
});
