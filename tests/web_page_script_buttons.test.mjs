// 웹 페이지의 스크립트 내려받기 단추·미리보기 화면 후보(2026-12-11 — 실제 작업 평가: 정부 누리집 공지의 첨부가 onclick 스크립트 단추뿐이라
// 링크 후보가 미리보기 화면 하나였고, 모델이 그 주소를 짐작해 바꾸며 save_result_file 을 14번 실패했다).
import test from 'node:test';
import assert from 'node:assert/strict';
import { pageLinks } from '../server/web-page-links.js';

const BASE = 'https://example.org/board/view.do?id=7';
const links = (html, opts = {}) => pageLinks(Buffer.from(html, opts.latin1 ? 'latin1' : 'utf8'), { base: BASE, mime: 'text/html', charset: 'utf-8', ...opts });

test('onclick·javascript: 내려받기 단추는 주소 없는 후보(script)로, 미리보기 화면은 preview 표시를 달고 맨 뒤로', () => {
  const html = `<html><head><title>공지</title><script src="/js/jquery.min.js"></script><script src="/js/common_file.js"></script></head><body>
    <a href="/viewer/skin/doc.html?fn=a1.hwpx">미리보기</a>
    <a href="#" onclick="file_download('%EA%B3%B5%EA%B3%A0.hwpx','12','3'); return false;">내려받기</a>
    <a href="javascript:fn_egov_downFile('FILE_0001','0')">첨부파일</a>
    <a href="/files/plan.pdf">계획.pdf</a>
  </body></html>`;
  const r = links(html);
  assert.equal(r.links[0].url, 'https://example.org/files/plan.pdf', '확장자 링크가 먼저');
  const script = r.links.filter((l) => l.script);
  assert.deepEqual(script.map((l) => l.name), ['공고.hwpx', '첨부파일'], '파일 이름 인자는 %XX 를 풀어 이름으로, 이름 인자가 없으면 단추 글');
  assert.match(script[0].script, /^file_download\('%EA%B3%B5%EA%B3%A0\.hwpx','12','3'\)$/);
  assert.equal(script[0].url, undefined, '스크립트 단추는 주소를 짐작해 만들지 않는다');
  const last = r.links.at(-1);
  assert.equal(last.preview, true);
  assert.match(last.url, /\/viewer\/skin\/doc\.html/);
  assert.deepEqual(r.script_functions.map((f) => [f.function, f.in_page]), [['file_download', false], ['fn_egov_downFile', false]]);
  assert.deepEqual(r.script_files, ['https://example.org/js/common_file.js'], '흔한 라이브러리는 빼고 같은 출처 스크립트만');
});

test('함수 정의가 페이지 안에 있으면 그 코드 앞부분을 준다', () => {
  const html = `<html><body><script>function file_download(n, a, b) { location.href = '/cmm/fileDown.do?atchFileId=' + a + '&fileSn=' + b; }</script>
    <a href="#" onclick="file_download('보고서.hwp','A1','0')">받기</a></body></html>`;
  const r = links(html);
  assert.equal(r.links[0].name, '보고서.hwp');
  assert.equal(r.script_functions[0].function, 'file_download');
  assert.match(r.script_functions[0].code, /fileDown\.do\?atchFileId=/);
});

// [2026-12-11] 검증예시5 실측(한 협회 게시판): 단추 글이 단추 안 <p> 에 들어 후보 이름이 인자 번호('30')뿐이었다
test('단추 글이 단추 안 블록에 든 꼴도 그 글(파일 이름)을 후보 이름으로 — 다른 칸 글은 잡지 않는다', () => {
  const tabs = '\t'.repeat(80);
  const item = (n, name) => `<div>${tabs}<a href="javascript:anyboard.fileDown('${n}');">${tabs}<p class="mdTextOverflow" style="font-size:12px;"><img src="/core/anyboard/skin001/images/C01/bul_addfile.gif" class="mdFloatnone"/>${name}</p>${tabs}</a> </div>`;
  const long = '2025년도 제4기 단층정보를 활용한 국가지진위험지도 및 설계기준 고도화 공모 공고서.hwpx';
  const html = `<html><body><a href="javascript:anyboard.fileListCheck('39');">[ 첨부파일 일괄 다운로드 ]</a>
    ${item(30, '2025년도 지진위험분석 및 관리기술개발 공모 공고서.hwpx')}${item(32, long)}
    <table><tr><td><img src="/i/down.gif" onclick="fileDown('5')"></td><td>담당 부서 안내</td></tr></table></body></html>`;
  const script = links(html).links.filter((l) => l.script);
  const by = Object.fromEntries(script.map((l) => [l.script, l]));
  assert.equal(by["anyboard.fileDown('30')"].name, '2025년도 지진위험분석 및 관리기술개발 공모 공고서.hwpx');
  assert.equal(by["anyboard.fileDown('32')"].name, long, '파일 이름이면 30자로 자르지 않는다(80자까지)');
  assert.equal(by["anyboard.fileDown('30')"].label, undefined, '이름과 같은 단추 글은 label 로 다시 싣지 않는다');
  assert.equal(by["fileDown('5')"].name, '5', '그림 단추 옆 다른 칸의 글은 이름으로 잡지 않는다');
});

test('꼬아 만든 2MB 페이지(긴 이름 사슬·닫히지 않은 호출)도 1초 안에 끝난다', () => {
  const wrap = (inner) => '<html><body>' + Array.from({ length: 500 }, () => `<a href="#" onclick="${inner}">x</a>`).join('') + '</body></html>';
  for (const inner of ['a.'.repeat(2000) + 'a', 'abc'.repeat(1300), "f('".repeat(1300), 'f(' + 'a '.repeat(1900), 'a.'.repeat(1000) + 'b(' + "'x'".repeat(300)]) {
    const t = performance.now();
    links(wrap(inner), { latin1: true });
    assert.ok(performance.now() - t < 1000, `${inner.slice(0, 12)}… ${Math.round(performance.now() - t)}ms`);
  }
});
