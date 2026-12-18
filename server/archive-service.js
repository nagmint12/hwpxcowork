// [hwpx-cowork] 2026-12-09 압축 첨부 풀기 — 서비스 쪽(Service.prototype 에 섞는다, server/service.js 끝).
// [2026-12-11 사용자 지시] 공동 서버는 압축을 풀지 않는다 — 압축은 첨부로 받지 않고(server/file-types.js), 실행기(Codex)가 제 PC 작업 폴더에서 풀어
//   필요한 파일만 올린다. 그래서 올릴 때 풀기(_expandOnAdd)·처음 읽힐 때 풀기(_ensureArchive)를 지웠다(코드는 backups/web-cookie-attach_2026-12-11/ 의 이 파일).
//   부르던 자리(attachmentText·createRequest·retryRequest·task·서버 AI 입력의 _ensure*)도 지웠다. 남긴 것: 12-09~12-10 에 이미 푼 압축의 안 파일을
//   요청 첨부로 펼쳐 보는 _withArchiveFiles(저장된 사용자 데이터 그대로). 아직 풀지 않은 예전 압축 첨부는 파일로만 있다 — 실행기가 download_attachment_file 로 받아 푼다.

export const archiveServiceMethods = {
  /**
   * 요청의 aid 목록 + 그 가운데 (예전에 서버가 푼) 압축 첨부의 안 파일(지금 있는 것만). 요청 첨부의 쓰임(내려받기 권한·요청 내용·서버 AI 입력)에서 쓴다
   */
  _withArchiveFiles(meta, aids) {
    const out = []; const seen = new Set();
    const have = new Map(meta.attachments.map((x) => [x.aid, x]));
    for (const aid of aids || []) {
      if (!seen.has(aid)) { seen.add(aid); out.push(aid); }
      for (const inner of have.get(aid)?.archive?.files || []) if (have.has(inner) && !seen.has(inner)) { seen.add(inner); out.push(inner); }
    }
    return out;
  },

};
