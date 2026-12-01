// [hwpx-cowork] 웹 탭에서 부를 수 있는 GenOffice IPC 채널(2026-11-30).
// GenOffice 메인 처리기는 '데스크톱에서 그 사람 혼자 쓰는 앱'을 믿고 짜여 있다 — 서버 경로를 받아 열기·쓰기, 서버 운영체제 클립보드,
// 모든 세션이 함께 쓰는 요소·슬라이드 클립보드(사람끼리 섞임), 서버 인증서·서명 저장소, 인쇄·발표 창, GenOffice 자체 AI(유료 호출).
// 여럿이 쓰는 서버에서는 그런 채널을 막는다. 검토한 목록(channels.json) 밖의 채널(GenOffice 새 판에서 생긴 것)도 막는다(기본 거절).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REVIEWED = JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'channels.json'), 'utf8')).apps;

const DENY = {
  slides: [
    /^ai:/, /^slides:ai-/, /^slides:(local-page-generate|land-generated-pages)$/,                       // GenOffice 자체 AI
    /^slides:(open|open-path|recent|new-blank)$/,                                                        // 서버 경로·다른 문서 열기
    // 그림·동영상 넣기(insert-image·insert-media·pick-picture-file)는 연다 — 열기 대화상자가 브라우저 파일 고르기가 된다(DIALOG_CHANNELS.open)
    /^slides:(save-as|save-picture|save-recording|export-images|export-pdf|pick-export-.*|pick-model3d)$/, // 대화상자·서버 경로에 쓰기(화면 다리가 내려받기·브라우저 인쇄로 먼저 받는다)
    /^slides:(print|printers|printer-options)$/, /^slides:video-file-/, /^slides:files-/,                // 인쇄·서버 파일
    /^slides:(font-install-local|font-download)$/,                                                       // 서버에 글꼴 설치·내려받기
    /^slides:(native-clipboard|clipboard-external|clipboard-probe|copy-elements|copy-elements-image|copy-slides|paste-elements|paste-slide|repaste-slide|has-slide-clipboard)$/, // 공용 클립보드
    /^slides:(presenter-|show-fullscreen|audience-|microphone-access|consume-headless-export|headless-export-done)/, // 발표 창·장치
  ],
  pdf: [
    /^ai:/, /^pdf:generate-image$/,
    /^pdf:(add-signature|remove-signature|list-signatures|sign-with-certificate|list-system-certificates|inspect-certificate|pick-certificate|release-certificate)$/,
    /^pdf:(compare-read-open|compare-read-pdf|insert-pdf|merge-pdf|merge-pages|split-pdf|split-pages|extract-pages|replace-pages)$/,
    /^pdf:(export-attachment|export-images|pick-attachment-file|print|print-file|printers|printer-options|ocr-page|create-document|auto-rename|restore-file|request-redaction-copy|reduce-file-size)$/,
  ],
  sheets: [
    /^ai:/, /^sheets:ai-/,
    /^sheets:(append-copy-emf|copy-emf-available|capture-screen-source|capture-screen-sources|consume-headless-export|headless-export-done)$/, /^sheets:files-/,   // OS 클립보드·화면 캡처·서버 파일
    /^shell:/,                                                                                                       // 서버에서 바깥 주소·로컬 그림 열기
    /^workbook:(auto-rename|create-document|export-csv|export-pdf|list-printers|print)$/,                            // 파일 이름 바꾸기·대화상자·인쇄
    /^workbook:(open-encrypted|open-for-merge|select-for-merge|reopen|select-external-link-source|update-external-links|refresh-connection)$/, // 서버의 다른 파일·바깥 연결
    /^workbook:pick-/,                                                                                               // 탭 사이 범위 고르기(모든 세션이 함께 쓰는 변수)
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
 * 막은 채널을 화면이 불렀을 때의 답 — 오류를 던지면 화면이 시작하다 처리 안 된 거절로 멈출 수 있어(실측: 최근 파일·클립보드 확인·헤드리스 내보내기),
 * 처리기를 돌리지 않고 '없음' 값을 돌려준다. 여기 없는 채널은 null
 */
export const DENIED_DEFAULTS = {
  'slides:recent': [], 'slides:has-slide-clipboard': false, 'slides:printers': [], 'pdf:printers': [], 'pdf:list-signatures': [],
  'pdf:list-system-certificates': [], 'workbook:list-printers': [], 'sheets:copy-emf-available': false, 'slides:font-download': { ok: false, error: '웹 탭에서는 글꼴을 내려받지 않습니다' },
  'slides:save-as': { ok: false, error: '웹 탭에서는 다른 이름으로 저장하지 않습니다 — [파일 받기]를 쓰세요' },
  'markdown:list-wiki-notes': [], 'markdown:resolve-wiki-links': {}, 'markdown:wiki-heads': [], 'markdown:wiki-backlinks': [], 'markdown:wiki-tags': [],
  'markdown:wiki-graph': { nodes: [], edges: [], truncated: false }, 'markdown:take-wiki-fragment': '', 'markdown:get-image-host': null,
  'markdown:create-wiki-note': { ok: false, error: '웹 탭에서는 새 노트를 만들지 않습니다 — 문서함에서 문서를 만드세요' },
  'markdown:upload-image': { ok: false, error: '웹 탭에서는 바깥 그림 호스트를 쓰지 않습니다' },
};

/**
 * 대화상자를 브라우저 길로 바꿔 주는 채널(host-process.cjs dialogContext — 그 밖의 채널에서는 대화상자가 늘 '취소').
 *  save: GenOffice 처리기가 저장 대화상자로 고른 자리 = 세션 폴더 out/ 의 새 파일 → 처리기가 쓰면 브라우저가 내려받는다
 *  open: 열기 대화상자 = 브라우저 파일 고르기 → 고른 파일을 세션 폴더 in/ 에 받아 그 경로를 처리기에 준다(서버의 다른 파일은 고를 수 없다)
 */
export const DIALOG_CHANNELS = {
  save: new Set(['html:export-html']),
  open: new Set(['slides:insert-image', 'slides:insert-media', 'slides:pick-picture-file', 'markdown:pick-image', 'html:pick-image']),
};

/** 저장 채널(성공하면 세션 파일을 문서 저장소로 올린다) */
export const SAVE_CHANNELS = { slides: new Set(['slides:save']), pdf: new Set(['pdf:save']), sheets: new Set(['workbook:save']), markdown: new Set(['markdown:save']), html: new Set(['html:save']) };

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
