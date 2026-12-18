// [hwpx-cowork] 2026-12-11 사용자 지시: 첨부로 올릴 수 있는 종류는 HWPX 편집기와 GenOffice 가 여는 문서·글·그림만.
//   압축(zip·tar·gz 등)은 올리지 않는다 — 공동 서버가 풀지 않고, 실행기(Codex)가 자기 PC 작업 폴더에서 풀어 필요한 파일만 올린다.
//   사람이 올리는 첨부(웹·드라이브)·AI 가 올리는 결과 파일(upload_result_file·save_result_file) 모두 이 목록으로 본다(server/service.js addAttachment·addRequestFile,
//   office 문서 첨부 server/office.js, 실행기 쪽 웹 파일 받기 server/runner-web-file.js). 이미 저장된 첨부는 그대로 둔다(사용자 데이터).
//   매크로가 든 꼴로 정한 확장자(.xlsm)는 넣지 않았다. .skill = 기관 서식·skill 묶음(서버가 만들고 묶음 안을 한도 안에서 읽는다 — 풀어 첨부로 더하지 않는다).
//   이 파일은 서버·실행기 묶음(server/worker-package.js) 모두가 읽는다 — 다른 모듈을 들이지 않는다.
export const ATTACH_EXT = Object.freeze([
  '.hwp', '.hwpx',
  '.doc', '.docx', '.ppt', '.pptx', '.xls', '.xlsx',
  '.csv', '.tsv', '.txt', '.md', '.json', '.html', '.htm',
  '.pdf',
  '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.svg',
  '.skill',
]);
export const ARCHIVE_EXT = Object.freeze(['.zip', '.tar', '.gz', '.tgz', '.7z', '.rar', '.alz', '.egg', '.bz2', '.xz']);
export const ATTACH_TYPES_TEXT = 'HWP·HWPX·DOC·DOCX·PPT·PPTX·XLS·XLSX·CSV·TSV·TXT·MD·JSON·HTML·PDF·그림(PNG·JPG·GIF·BMP·WEBP·SVG)';

/** 이름의 확장자(소문자, 점 포함) — 없거나 꼴이 아니면 '' */
export function extOfName(name) {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(String(name || '').trim());
  return m ? `.${m[1].toLowerCase()}` : '';
}
export const attachableName = (name) => ATTACH_EXT.includes(extOfName(name));
export const archiveName = (name) => ARCHIVE_EXT.includes(extOfName(name));

/** 올릴 수 없는 이름이면 그 까닭 글(올릴 수 있으면 null) */
export function attachRefusal(name) {
  if (attachableName(name)) return null;
  const ext = extOfName(name);
  if (ARCHIVE_EXT.includes(ext)) {
    return `압축 파일(${ext})은 첨부로 올리지 않습니다 — 내 PC 에서 풀어 필요한 파일만 올립니다(올릴 수 있는 종류: ${ATTACH_TYPES_TEXT})`;
  }
  return `「${String(name || '').slice(0, 80)}」은 첨부로 올릴 수 있는 종류가 아닙니다 — 올릴 수 있는 종류: ${ATTACH_TYPES_TEXT}`;
}
