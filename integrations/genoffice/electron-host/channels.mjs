// [hwpx-cowork] 웹 탭에서 부를 수 있는 GenOffice IPC 채널(2026-11-30, 2026-12-02 사용자 지시로 저작권·보안·유료 AI 문제 없는 편집기 기능 전체 허용).
//  - 사용자별 하위 프로세스 격리(server/office-host.js)로 슬라이드·요소 클립보드(메모리 전용, 서버 OS 클립보드 미접근), PDF 서명, Sheets 범위 고르기가 사람끼리 섞이지 않는다.
//  - PDF OCR(OS 기본 OCR 도우미)·병합·분할·추출·삽입·교체·압축·비교·첨부·복원, Slides 그림/녹음 내보내기, Sheets 암호화 열기·병합을 모두 허용하고
//    대화상자·생성 파일은 브라우저 파일 고르기·내려받기로 잇는다(DIALOG_CHANNELS).
//  - 막는 것은 GenOffice 자체 유료 AI, 서버 임의 경로 열기, 서버 OS 인증서 저장소, 서버 OS 클립보드/화면 캡처, 서버 글꼴 설치/내려받기(저작권)뿐이다.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REVIEWED = JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'channels.json'), 'utf8')).apps;

const DENY = {
  slides: [
    /^ai:/, /^slides:ai-/, /^slides:(local-page-generate|land-generated-pages)$/,                       // GenOffice 자체 AI
    /^slides:(open|open-path|recent|new-blank)$/,                                                        // 서버 임의 경로 열기(화면 다리가 앱 [파일 열기]로 받는다)
    /^slides:(save-as|export-pdf|pick-export-pdf-path|pick-export-video-path)$/,                         // 화면 다리가 내려받기·브라우저 인쇄로 먼저 받는다
    /^slides:(print|printers|printer-options)$/, /^slides:video-file-/, /^slides:files-/,                // OS 인쇄·서버 임의 파일
    /^slides:(font-install-local|font-download)$/,                                                       // 서버 OS 글꼴 설치·외부 글꼴 내려받기(저작권 주의)
    /^slides:(consume-headless-export|headless-export-done)$/,
  ],
  pdf: [
    /^ai:/, /^pdf:generate-image$/,                                                                      // GenOffice 자체 AI
    /^pdf:(sign-with-certificate|list-system-certificates|inspect-certificate|pick-certificate|release-certificate)$/, // 서버 OS 개인 인증서 저장소
    /^pdf:(print|print-file|printers|printer-options|create-document)$/,                                 // OS 인쇄(화면 다리가 브라우저 인쇄로)·서버 문서 폴더 생성
  ],
  sheets: [
    /^ai:/, /^sheets:ai-/,
    /^sheets:(append-copy-emf|copy-emf-available|capture-screen-source|capture-screen-sources|consume-headless-export|headless-export-done)$/, /^sheets:files-/,   // 서버 OS 클립보드·화면 캡처·서버 파일
    /^shell:/,                                                                                                       // 서버에서 바깥 주소·로컬 그림 열기
    /^workbook:(auto-rename|create-document|export-csv|export-pdf|list-printers|print)$/,                            // 대화상자·인쇄(화면 다리가 브라우저 길로 받는다)
    /^workbook:(select-external-link-source|update-external-links|refresh-connection)$/,                             // 서버의 외부 파일·바깥 연결
  ],
  // Markdown·HTML(11-30 오후). 내보내기·인쇄·그림 고르기·그림 다른 이름으로 저장은 화면 쪽 다리(electron-renderer.js INTERCEPT)가
  // 브라우저 길(내려받기·브라우저 인쇄·파일 고르기)로 먼저 받는다 — 서버 경로 대화상자·Chromium PDF 인쇄를 부르는 처리기는 막는다
  markdown: [
    /^ai:/, /^markdown:ai-/,
    /^markdown:(resolve-wiki-links|remember-wiki-fragment|take-wiki-fragment|list-wiki-notes|create-wiki-note|wiki-heads|wiki-backlinks|wiki-tags|wiki-graph)$/, // 서버 공용 '보관함' 폴더 훑기·새 노트 만들기
    /^markdown:(get-image-host|set-image-host|upload-image)$/,                                                      // 모든 사용자가 함께 쓰는 그림 호스트 설정·바깥 올리기
    /^markdown:(export-docx|export-pdf|prepare-image-export|write-export-image|finish-image-export|save-image-as)$/, // 대화상자·서버 경로·Chromium 인쇄(화면 다리가 먼저 받는다)
    /^markdown:(consume-headless-export|headless-export-done)$/,
  ],
  html: [
    /^ai:/, /^html:ai-/, /^html:files-/,                                                                             // GenOffice 자체 AI·첨부
    /^html:(export-docx|export-pdf|print-html)$/,                                                                    // Chromium 변환·인쇄(화면 다리가 브라우저 인쇄로 먼저 받는다)
    /^html:(present-fullscreen|present-new-tab)$/,                                                                   // 발표 창
    /^html:(consume-headless-export|headless-export-done)$/,
  ],
};

/**
 * 셸(GenOffice 앱 바깥 틀)이 처리하는 채널 — 웹 탭에서는 정해진 '꺼진' 값으로 답한다(host-process.cjs SHELL).
 * GenOffice 안 AI 는 끈다: AI 는 hwpx-cowork 의 AI 작업 창·대화로만(사용자 결정 '내 방식 그대로')
 */
export const SHELL_CHANNELS = new Set([
  'app:get-language', 'app:get-theme', 'app:get-document-theme', 'app:get-auto-save-default', 'app:get-ai-panel-prefs', 'app:set-ai-panel-prefs', 'app:get-author-name', 'app:get-measurement-unit', 'app:set-measurement-unit',
  'ai:get-settings', 'ai:set-settings', 'ai:open-model-settings', 'ai:open-skills-settings', 'ai:skills-list', 'ai:skill-text', 'ai:stream', 'ai:stream-cancel',
  'ai:gsk-status', 'ai:gsk-login', 'ai:log-run-failure', 'ai:web-search', 'ai:image-search', 'ai:suggest-file-name',
  'project:resolveChat', 'project:appendChat', 'project:loadChat', 'project:rebindChat', 'project:listChats', 'project:deleteChat', 'home:open-path',
  'user:display-name',
  // Markdown 종이 꼴(문서 바탕 테마) — GenOffice 는 모든 사용자가 함께 쓰는 설정 파일에 쓴다 → 세션마다 기억만
  'markdown:get-theme', 'markdown:set-theme',
]);

/**
 * 막은 채널을 화면이 불렀을 때의 답 — 오류를 던지면 화면이 시작하다 처리 안 된 거절로 멈출 수 있어(실측: 최근 파일·프린터 목록·인증서 목록),
 * 처리기를 돌리지 않고 '없음' 값을 돌려준다. 여기 없는 채널은 null
 */
export const DENIED_DEFAULTS = {
  'slides:recent': [], 'slides:printers': [], 'pdf:printers': [],
  'pdf:list-system-certificates': [], 'workbook:list-printers': [], 'sheets:copy-emf-available': false, 'slides:font-download': { ok: false, error: '웹 탭에서는 글꼴을 내려받지 않습니다' },
  'slides:save-as': { ok: false, error: '웹 탭에서는 다른 이름으로 저장하지 않습니다 — [파일 받기]를 쓰세요' },
  'markdown:list-wiki-notes': [], 'markdown:resolve-wiki-links': {}, 'markdown:wiki-heads': [], 'markdown:wiki-backlinks': [], 'markdown:wiki-tags': [],
  'markdown:wiki-graph': { nodes: [], edges: [], truncated: false }, 'markdown:take-wiki-fragment': '', 'markdown:get-image-host': null,
  'markdown:create-wiki-note': { ok: false, error: '웹 탭에서는 새 노트를 만들지 않습니다 — 문서함에서 문서를 만드세요' },
  'markdown:upload-image': { ok: false, error: '웹 탭에서는 바깥 그림 호스트를 쓰지 않습니다' },
};

/**
 * 대화상자·생성 파일을 브라우저 길로 바꿔 주는 채널(host-process.cjs dialogContext — 그 밖의 채널에서는 대화상자가 늘 '취소').
 *  save     : 저장 대화상자 → 세션 폴더 out/ 의 새 파일 → 처리기가 쓰면 브라우저가 내려받는다
 *  open     : 열기 대화상자 → 브라우저 파일 고르기 → 고른 파일을 세션 폴더 in/ 에 받아 그 경로를 처리기에 준다(서버의 다른 파일은 고를 수 없다)
 *  saveDir  : 폴더 고르기 대화상자(여러 파일 내보내기·분할) → 세션 폴더 out/<rand>/ → 끝난 뒤 한 파일이면 그대로, 여러 파일이면 ZIP 으로 내려받는다
 *  generated: 처리기가 기본 저장 폴더에 새 PDF 를 써서 openGeneratedPath 로 여는 채널 → 세션 폴더 out/<rand>/ 로 돌리고 브라우저가 내려받는다
 */
export const DIALOG_CHANNELS = {
  save: new Set(['html:export-html', 'pdf:reduce-file-size', 'pdf:export-attachment', 'pdf:request-redaction-copy', 'slides:save-picture', 'slides:save-recording']),
  open: new Set(['slides:insert-image', 'slides:insert-media', 'slides:pick-picture-file', 'slides:pick-model3d', 'markdown:pick-image', 'html:pick-image', 'pdf:insert-pdf', 'pdf:replace-pages', 'pdf:merge-pdf', 'pdf:compare-read-pdf', 'pdf:pick-attachment-file', 'workbook:select-for-merge']),
  saveDir: new Set(['pdf:split-pdf', 'pdf:export-images', 'slides:pick-export-dir', 'slides:export-images']),
  generated: new Set(['pdf:extract-pages', 'pdf:merge-pdf', 'pdf:merge-pages', 'pdf:split-pages']),
};

/** 저장 채널(성공하면 세션 파일을 문서 저장소로 올린다) */
export const SAVE_CHANNELS = {
  slides: new Set(['slides:save']),
  pdf: new Set(['pdf:save', 'pdf:insert-pdf', 'pdf:replace-pages', 'pdf:restore-file', 'pdf:crop-pages', 'pdf:set-page-size', 'pdf:insert-blank-page']),
  sheets: new Set(['workbook:save']),
  markdown: new Set(['markdown:save']),
  html: new Set(['html:save']),
};

/** kind: 'invoke' | 'send' */
export function channelAllowed(app, ch, kind = 'invoke') {
  if (SHELL_CHANNELS.has(ch)) return true;
  const rev = REVIEWED[app];
  if (!rev || !(kind === 'send' ? rev.send : rev.invoke).includes(ch)) return false;
  return !(DENY[app] || []).some((re) => re.test(ch));
}

export function allowedChannels(app) {
  const rev = REVIEWED[app] || { invoke: [], send: [] };
  return { invoke: rev.invoke.filter((c) => channelAllowed(app, c, 'invoke')), send: rev.send.filter((c) => channelAllowed(app, c, 'send')) };
}
