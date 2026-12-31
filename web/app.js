// HWPX 공동 검토 웹앱 — Vue 3(빌드 없음).
// v0.3(docs/V3_SPEC.md §5): 문서 화면 = 상단 막대 + 편집기(rhwp-studio iframe + cowork 플러그인, web/editor.js) + 문서 옆 메모(web/rail.js) + 패널 탭(web/panels.js).
// 편집기는 하나다 — v0.2 의 검토 보기(review.js)·편집 보기는 없앴다(옛 주소 #/doc/<id>?legacy=1 도 이 화면을 연다. 옛 코드는 backups/v0.2.0_2026-10-22).
// v0.4(docs/V4_SPEC.md §2.4·§3·§5): 상단 막대 `← 목록 · 제목 · v3 · (상태 칩) · 접속자 · 내 에이전트 · [한글로 저장] · ⚙ 문서 설정 · 보기 간단히/자세히`.
// 좁은 창(1100px 이하)이면 ⚙ 문서 설정부터 뒤는 [⋯] 메뉴 안으로(600px 이하면 한글로 저장도) — 막대는 한 줄. 패널은 경계선을 끌어 폭(좁은 창은 높이·접기)을 바꾼다.
// 넓은 창은 두 칸(편집기 | AI 작업 창): 메모·제안(검토 표시)은 칸을 따로 두지 않고 쪽 옆 여백 위에 띄우고(한/글처럼 — 끌어 어디로든 옮김, rail.js),
// AI 작업 창은 꼭지로 접고 펴며 접힌 동안 꼭지나 화면 오른쪽 끝에 마우스를 대면 잠깐 펼친다(docs/V4_SPEC.md §5).
// 상태 칩은 실시간이면 '실시간 · 저장됨 10:31'·'보내는 중…'·'보내지 못함 — [다시]'·'읽기 전용', 승인 방식이면 v0.3 칩(내 수정본·새 버전 있음 [최신으로 맞추기]·[검토 요청]…). 보이는 글은 docs/UI_TERMS.md 대로.
// 한글로 저장은 단추 하나(설정대로 — /file?kind=export), ⚙ 문서 설정 창(web/settings.js — 설정할 수 있는 사람만), 패널 탭은 보기 규칙(web/view.js),
// 실시간 문서에 내게 남은 승인 방식 때 수정본(진행 중 변경 요청)이 있으면 편집기 위 띠 '남은 내 수정본 · 변경 요청 #n · n문단' [반영] [닫기].
import { createApp, ref, reactive, computed, provide, inject, watch, onMounted, onBeforeUnmount, nextTick, markRaw } from '/vendor/vue.esm-browser.prod.js';
import { createDepartureSaves } from './departure-saves.js';
import { state, api, toast, toasts, toastError, fmt, fmtShort, isTyping, clip, kindLabel, roleLabel, josa, versionTip, milestoneAt, workEnv, docWorkEnv, agentEnvName, personalEnvName, presets, NO_AI_TIP, CONNECT_HELP, copyText, SESSION_EXPIRES_KEY, isSessionToken, isBrowserSessionEnabled, formatSessionDuration, parseSessionExpiresAt, saveBrowserSession, clearBrowserSession, exchangeBrowserSession, setAuthExpiredHandler, uploadFile, fileStamp } from './util.js';
import { quickPrompt } from './menumodel.js';
import { AgencyMacroMenu, AGENCY_ASSIGNED_EVENT, announceAgencyAssigned, macroBusy, runSkillMacro, usable as agencyUsable, addAgencyStyles, addAgencyPages, assignedMessage, orderAgencyStylesFor, documentSkill } from './agency-macro-menu.js';
import { selectedMacroObject } from './agency-macro-editor.js';
import { MotionPicker } from './motion-themes/picker.js';
import { MotionStudioDialog } from './motion-themes/studio-dialog.js';
import { connectMotion, disconnectMotion, openMotionStudio } from './motion-themes/preferences.js';
import { createDocStore } from './store.js';
import { NewDocStyleDialog, newDocStyleOn } from './new-doc-style.js';
import { FormatBundleStrip, STANDARD } from './format-bundle.js';   // [hwpx-cowork] 2026-12-20 서식묶음 띠(오른쪽 패널 모든 탭 위)   // [hwpx-cowork] 2026-12-10 새 문서 기본 스타일 목록
// [genoffice] DOCX·PPTX·PDF 문서(GenOffice 엔진, 2026-11-30) — 서버 /api/office/config 가 켜졌을 때만 목록·올리기·탭에 끼어든다
import { isOfficeId, mergeOfficeDocs, isOfficeFile, uploadOffice, officeAccept, GenofficeViewAsync, officeOpenAccept, officeOpenable, uploadOfficeBytes, docApiBase, officeNow, createOfficeDoc, officeSummary, uploadKindsText } from './genoffice-lib.js';
import { pdfConvertOn, isPdfName, pdfAccept, askPdfOpen, uploadPdfAsHwpx, uploadPdfAsPptx } from './pdf-open-choice.js';   // [hwpx-cowork] 2026-12-08 PDF → 한글 문서로 바꿔 열기(서버 features.pdfConvert)
import { downloadPlan, downloadDocs } from './library-download.js';   // 문서함에서 바로 받기(여러 개는 ZIP)
import { fileIcon, docKind, NEW_DOC_KINDS } from './file-icons.js';   // 문서함 줄 맨 왼쪽 종류 아이콘·새 문서 종류(2026-12-01)
import { isMobileDevice } from './mobile-settings.js';
import { mountEditor } from './editor.js';
import '/office-appearance.js';
import { startClientLog } from './client-log.js';
import { FloatWin, Composer, EditPopover, MemoEditor, InlineConfirm, openCr as openCrIn, requestGlance, requestPhase, PHASE_TEXT, askAiLabel, ASK_AI_TIP, focusIn, setActiveAnn, refName } from './ui.js';
import { createCoworkReview } from './review-menu.js';   // [hwpx-cowork] 2026-12-03 편집기 상단 '검토' 메뉴 다리
import { loadTour, saveTour, clearTour, flushTour } from './tutorial.js';
import { TutorialMenu } from './tutorial-menu.js';
import { prepareTutorialEntry, shouldAskTutorial, rememberTutorialAnswer } from './tutorial-entry.js';
import { TutorialAsk } from './tutorial-ask.js';
import { consumeWelcomeIntent } from './onboarding-model.js';
import { nextTutorialId } from './tutorial-navigation.js';
import { PANEL_TABS, panelTabs, chatTabOn } from './panels.js';
import { ReviewRail } from './rail.js';
import { addHunkThread, addThreadByHid, hunkKeys, crCounts, crChipText } from './crs.js';
import { paragraphGeo, memoRange, covers } from './annotations.js';
import { SettingsDialog } from './settings.js';
import { liveChip, exportTip, READONLY_TIP, LIVE_SWITCH_TIP, VIEW_LABEL, PANEL, readPanel, writePanel, clampPanelW, clampPanelH, panelHeightFrom, panelWidthFrom, marginBox, railVisible, readMemoPos, writeMemoPos } from './view.js';
import { connectionUrls } from './connections.js';
import { HelpDialog, openHelp } from './help-dialog.js';
import { AdminTokenNotice, shouldShowTokenNotice } from './admin-token-notice.js';
import { AdminServerPanel } from './admin.js';
import { PersonalAiPanel, AiRunPanel } from './personal-ai.js';
import { AiSessionsPanel } from './ai-sessions.js';   // [hwpx-cowork] 2026-12-23 이어지는 대화·작업 폴더·권한
import { DriveTab } from './drive.js';
import { SideSplitter, useSideWidth } from './side-splitter.js';
import { ICON } from './icons.js';
import { LocalFoldersDialog, ReviewServersDialog, ReviewDialog, localTip, localLabel } from './local.js';
import { LibraryTree, AccessDialog, MoveDialog, moveItem, itemTargets, NameDialog, NewDocDialog, PUBLIC_ROOT, parseLocKey, locKey, locExists, foldersAt, docsAt, crumbs, permsAt, docLoc, docBadge, SORTS, DEFAULT_SORT, sortOk, sortDocs, sortFolders, folderTimes, nextSort } from './library.js';
import { createTabs, docOf, routeOf, tabId, panelId, overlayId, officeFileName, officeFileBytes, uploadHeaders, officeTabNames, hwpAllowed } from './office-tabs.js';

/**
 * 사람용 버전 글(§9.4): 마지막 이정표 v. 옛 서버(milestone 칸 없음)면 그때의 version 이 곧 버전이고, 새 서버인데 이정표가 없으면 ''.
 * 기록 번호(내부 판 n)는 화면에 내지 않는다
 */
function verText(info) {
  if (!info) return '';
  if (info.milestone && info.milestone.v != null) return `v${info.milestone.v}`;
  return 'milestone' in info ? '' : (info.version != null ? `v${info.version}` : '');
}

const DOCLIST_POLL_MS = 30000;   // 문서 목록: 창이 보이는 동안 이 간격으로 다시 읽는다(창으로 돌아올 때도)
const EDITING_ROW_KEY = 'hwpx.office.editingRow';
const STATUS_MARKERS = {
  clean: ['수정 없음', '✓'], saved: ['저장됨', '✓'], dirty: ['저장 대기', '●'],
  saving: ['저장 중', '◷'], error: ['저장 실패', '!'], readonly: ['읽기 전용', '▣'], idle: ['준비 중', '…'],
  paused: ['실시간 저장 꺼짐', '⏸'],
};
// 브라우저 기본 '페이지 저장'(Ctrl/⌘+S) — 한글 자판이면 key 가 'ㄴ'
const isSaveKey = e => (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.code === 'KeyS' || e.key === 's' || e.key === 'S' || e.key === 'ㄴ');

// 방문한 편집기는 탭이 닫힐 때까지 살려 둔다. 화면을 옮길 때에는 배경 저장을 예약한다.
const retainedDocIds = ref([]);
const officeDocs = new Map();
let preparedExit = false;
const retainedSaves = createDepartureSaves({
  changed: ids => { retainedDocIds.value = ids; },
  failed: (id, error) => toast(`‘${retainedSaves.status(id)?.title || '문서'}’ 저장을 완료하지 못했습니다. 작성한 글은 탭에 남아 있습니다. ${error.message}`, { kind: 'warn', ms: 9000 }),
  afterPaint: callback => {
    let fired = false;
    const start = () => { if (!fired) { fired = true; clearTimeout(timer); setTimeout(callback, 0); } };
    const timer = setTimeout(start, 80);
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(start));
  },
});
function libraryLocation() { return { space: 'private', owner: state.me?.name, folderId: null }; }
// #/t/<토큰>[/doc/<id>] : 토큰을 임시 보관하고 이동(관리자가 링크로 나눠 줄 때 · 시작 파일·앱이 이 PC 설정의 관리자 토큰으로 열 때)
// 공용·함께 쓰기 서버에서는 onMounted 에서 서버 세션 토큰(활동이 없으면 최대 2시간 뒤 만료)으로 교환한 뒤 저장한다 — 영구 접속 토큰을 localStorage 에 남기지 않는다
let viaTokenLink = false;   // 이번에 토큰 주소로 들어왔는가 — 관리자 토큰 안내(admin-token-notice.js)를 띄울지 정한다
let pendingLinkToken = '';
(function tokenRoute() {
  if (globalThis.hwpxPages) return;
  const m = /^#\/t\/([^/]+)(\/.*)?$/.exec(location.hash || '');
  if (m) {
    viaTokenLink = true;
    pendingLinkToken = decodeURIComponent(m[1]);
    location.hash = m[2] ? `#${m[2]}` : '#/';
    state.route = location.hash;
  }
})();

const hhmm = (iso) => (iso ? new Date(iso).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false }) : '');

// 사용자 상태를 공개하기 전에 첫 화면을 정해 문서함·문서 화면이 먼저 그려지지 않게 한다.
async function enterApp(me, requested = state.route) {
  const welcome = consumeWelcomeIntent(location, history);
  const storage = { local: localStorage, session: sessionStorage };
  const entry = welcome ? { route: welcome === 'tutorial' && me?.tutorial ? '#/tutorial' : requested } : await prepareTutorialEntry(me, requested, api, storage);
  const route = entry.route;
  // 2026-12-18 사용자 지시: 튜토리얼을 한 번도 해 보지 않은 토큰이면 첫 화면 위에 '튜토리얼을 해 보시겠어요?'(tutorial-ask.js) — 강제로 열지 않는다
  state.tutorialAsk = welcome !== 'tutorial' && shouldAskTutorial(me, route, storage);
  if (location.hash !== route) history.replaceState(null, '', route);
  state.route = route;
  state.tutorialIntroDocId = entry.introDocId || null;
  await connectMotion(me, api);
  state.me = me;
  startClientLog(me);
}

// ───────── 로그인 ─────────
const Login = {
  template: `<div class="entry-page">
    <header class="entry-header"><div class="entry-shell entry-header-inner">
      <a class="entry-brand" href="/?teaser=0"><img src="/icons/icon-128.png?v=20261118" width="32" height="32" alt=""><span>hwpx<span class="brand-dot">.</span>cowork</span></a>
      <nav aria-label="시작 도구"><a href="https://github.com/nagmint12/hwpxcowork/releases/latest">다운로드</a><a href="/help.html#start" target="_blank" rel="noopener" data-testid="help-login">사용 설명서</a><office-theme-picker></office-theme-picker></nav>
    </div></header>
    <main class="entry-shell entry-main">
      <section class="entry-intro">
        <h1>HWPX 공동 검토</h1>
        <p>HWPX 문서를 함께 편집하고 변경 내용과 제안을 검토하세요.</p>
        <div class="entry-actions"><a class="btnlike entry-start" href="/onboarding.html?next=%2F%3Fteaser%3D0" data-testid="onboarding-replay">나에게 맞게 시작하기 <span aria-hidden="true">→</span></a>
        <a class="entry-video" href="/teaser/?intro=1&next=%2F%3Fteaser%3D0" data-testid="intro-replay">소개 영상</a></div>
      </section>
      <section class="login" aria-labelledby="login-title">
        <h2 id="login-title">문서함에 들어가기</h2>
        <p class="login-lead">관리자에게 받은 접속 토큰을 입력하세요.</p>
        <p v-if="state.sessionNotice" class="err" role="alert" style="margin:0 0 12px" data-testid="login-session-notice">{{ state.sessionNotice }}</p>
        <form @submit.prevent="go">
          <label for="login-token">접속 토큰</label>
          <input id="login-token" v-model="token" aria-label="접속 토큰" autocapitalize="off" spellcheck="false" :aria-invalid="err ? 'true' : null" :aria-describedby="err ? 'login-error' : null"/>
          <p id="login-error" class="err" v-if="err" role="alert">{{ err }}</p>
          <button type="submit" class="primary" :disabled="busy">{{ busy ? '여는 중…' : '들어가기' }}</button>
        </form>
        <div v-if="selfIssue" class="login-issue" data-testid="login-self-issue">
          <div v-if="issued" class="login-issued" role="alert" data-testid="login-issued"><b>{{ issued.name }} 님의 접속 토큰</b>
            <code data-testid="login-issued-token">{{ issued.token }}</code>
            <p>이 토큰은 지금 한 번만 보입니다. 복사해 두세요.</p>
            <div class="row"><button type="button" class="small" data-testid="login-issued-copy" @click="copyIssued">{{ copied ? '복사됨' : '복사' }}</button>
              <button type="button" class="primary small" data-testid="login-issued-enter" @click="enterIssued">이 토큰으로 들어가기</button></div></div>
          <button v-else-if="!issuing" type="button" class="linklike" data-testid="login-self-issue-open" @click="issuing = true; issueErr = ''">개인 토큰 발급받기</button>
          <form v-else @submit.prevent="issue" data-testid="login-self-issue-form">
            <label for="login-issue-name">이름</label>
            <input id="login-issue-name" v-model="issueName" maxlength="40" autocomplete="name" title="문서에 작성자로 보이는 이름입니다" :aria-invalid="issueErr ? 'true' : null" :aria-describedby="issueErr ? 'login-issue-error' : null" data-testid="login-self-issue-name"/>
            <p id="login-issue-error" class="err" v-if="issueErr" role="alert">{{ issueErr }}</p>
            <div class="row"><button type="submit" class="primary" :disabled="issueBusy || !issueName.trim()" data-testid="login-self-issue-submit">{{ issueBusy ? '발급하는 중…' : '발급받기' }}</button>
              <button type="button" :disabled="issueBusy" @click="issuing = false">취소</button></div>
          </form>
        </div>
        <p class="login-hint" v-if="sessionLimitText" data-testid="login-session-hint">이 브라우저에서는 <strong>{{ sessionLimitText }}</strong> 동안 사용하지 않으면 로그아웃됩니다.</p>
        <p class="login-hint" v-if="tryHint" data-testid="login-tutorial-hint">체험용 접속 토큰 <strong>{{ tryHint }}</strong>{{ tryHint.includes('~') ? ' 중 하나를' : '을' }} 입력하세요.</p>
        <p class="login-hint" v-if="localHost" data-testid="login-local-hint">이 PC의 관리자는 앱이나 시작 파일로 바로 들어갈 수 있습니다.</p>
      </section>
    </main>
    <footer class="entry-shell entry-footer">한글과컴퓨터의 한글 문서 파일(.hwp) 공개 문서를 참고했습니다. HWPX 편집기는 rhwp(MIT)를, office 문서(DOCX·PPTX·XLSX) 편집기는 GenOffice(Apache-2.0)를 바탕으로 합니다.</footer>
  </div>`,
  setup() {
    const token = ref(isSessionToken(state.token) ? '' : state.token); const err = ref(''); const busy = ref(false);
    // 체험 토큰 안내: 서버가 알려 준 글(/api/config tutorialLogin — 체험 계정이 없으면 null, 2026-11-17).
    // 그 칸을 모르는 옛 서버(다시 띄우기 전)는 예전 글 그대로
    const tryHint = computed(() => (state.config && Object.hasOwn(state.config, 'tutorialLogin') ? state.config.tutorialLogin || '' : 'test1 ~ test100'));
    const sessionLimitText = computed(() => (isBrowserSessionEnabled(state.config) ? formatSessionDuration(state.config?.browserSession?.ttlMinutes) : ''));
    async function go() {
      if (busy.value) return;
      busy.value = true; err.value = ''; state.sessionNotice = '';
      try {
        const raw = token.value.trim();
        const session = await exchangeBrowserSession(raw);
        saveBrowserSession(session);
        const me = await api('/api/me');
        if (me?.session?.expiresAt) saveBrowserSession({ token: state.token, expiresAt: me.session.expiresAt });
        await enterApp(me, '#/');
      }
      catch (e) {
        clearBrowserSession('');
        err.value = e.status === 401 ? (e.message || '토큰이 올바르지 않습니다') : `화면을 열지 못했습니다: ${e.message}`;
      }
      finally { busy.value = false; }
    }
    // 이 PC 에서 연 화면(localhost): 시작 파일·앱은 설정 파일의 관리자 토큰으로 자동 로그인한다는 것을 알린다
    const localHost = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
    // 개인 토큰 스스로 발급(관리자가 [기능 설정]에서 켰을 때만 — /api/config selfIssue, 2026-11-18). 이름만 보내고 토큰은 서버가 만든다.
    // 토큰은 이 응답에 한 번만 오므로 복사하거나 바로 들어가게 한다
    // 혼자 쓰기(개인용 설치 — /api/config personal)에서는 보이지 않는다(2026-12-02 0.7.1 — 서버도 받지 않는다)
    const selfIssue = computed(() => state.config?.selfIssue === true && state.config?.personal !== true);
    const issuing = ref(false); const issueName = ref(''); const issueErr = ref(''); const issueBusy = ref(false); const issued = ref(null); const copied = ref(false);
    async function issue() {
      if (issueBusy.value || !issueName.value.trim()) return;
      issueBusy.value = true; issueErr.value = '';
      try { issued.value = (await api('/api/self-token', { method: 'POST', body: { name: issueName.value.trim() } })).issued; issuing.value = false; copied.value = false; }
      catch (e) { issueErr.value = e.message || '발급하지 못했습니다'; }
      finally { issueBusy.value = false; }
    }
    async function copyIssued() { copied.value = await copyText(issued.value.token); }
    function enterIssued() { token.value = issued.value.token; go(); }
    return { state, token, err, busy, go, tryHint, sessionLimitText, localHost, selfIssue, issuing, issueName, issueErr, issueBusy, issued, copied, issue, copyIssued, enterIssued };
  },
};

// ───────── 문서 목록(문서함 — docs/LIBRARY_SPEC.md §4) ─────────
// 왼쪽 문서함 나무(공용 · 개인 · 공유받은) | 오른쪽 위치 줄 · [새 폴더] [올리기] [권한] · 폴더와 문서 목록. 찾기 칸에 글을 넣으면 보이는 문서 전부에서 찾는다.
// 지금 자리는 이 브라우저에 기억한다(hwpx.lib.loc). 폴더·문서 행의 [옮기기]·[권한]·[삭제]는 그럴 권한이 있을 때만 보인다.
const LOC_KEY = 'hwpx.lib.loc';
const LIB_SIDE_W = { min: 180, max: 520 };   // 문서함 나무 폭 범위(px) — 기본 240 은 library.css
const DocList = {
  emits: ['open', 'logout'],
  components: { PersonalAiPanel, AiRunPanel, AiSessionsPanel, DriveTab, LibraryTree, AccessDialog, MoveDialog, NameDialog, NewDocDialog, LocalFoldersDialog, ReviewServersDialog, ReviewDialog, SideSplitter },
  template: `<div class="listpage">
    <header class="topbar listbar"><div class="listbar-inner">
      <div class="listbar-identity"><a class="entry-brand" href="#/" @click="showDocuments"><img src="/icons/icon-128.png?v=20261118" width="32" height="32" alt=""><span>hwpx<span class="brand-dot">.</span>cowork</span></a>
        <span v-if="soloTip" class="muted me-role me-solo" data-role="solo" :title="soloTip" data-testid="me-solo">혼자 쓰기</span>
        <span v-else class="muted me-role" :data-role="me.role">{{ me.name }} · {{ roleLabel(me.role) }}</span></div>
      <!-- 2026-12-02 관리자·튜토리얼·시작 안내·사용 설명서·나가기는 왼쪽 위 앱 아이콘 메뉴(App 의 office-product-menu)로 옮겼다 -->
      </div></header>
    <div class="libpage" :class="{'drive-mode':section === 'drive'}" :style="sideW != null ? { '--lib-side-w': sideW + 'px' } : null">
      <aside class="libside"><LibraryTree :lib="lib" :cur="cur" :me="me" :section="section" @go="goLibrary" @drive="section = 'drive'" @ai="section = 'ai'"/></aside>
      <SideSplitter class="lib-splitter" v-model="sideW" :min="SIDE_W.min" :max="SIDE_W.max" :main-min="420" label="문서함 나무 폭 조절" data-testid="lib-splitter" @commit="saveSideW"/>
      <div class="doclist">
        <section v-if="section === 'drive'" class="list-drive"><DriveTab :library="lib" :library-location="cur" @imported="driveImported"/></section>
        <template v-else-if="section === 'library'">
        <p v-if="me.browserPersonal" class="pages-storage-note">여기서 열거나 만든 문서는 이 기기의 브라우저에 저장됩니다. 사이트 데이터를 지우면 문서함도 비워집니다. 편집본을 파일로 보관하려면 ‘한글로 저장’을 누르세요.</p>
        <div class="lib-head">
          <nav class="lib-crumbs" aria-label="위치"><template v-for="(c, i) in crumbList" :key="i"><span v-if="i" class="muted">›</span><a href="#/" :class="{ cur: i === crumbList.length - 1, 'drop-on': dropKey === 'c:' + i }" :data-crumb="i" @click.prevent="go(c.loc)" @dragover="dragOver($event, 'c:' + i, c.loc)" @dragleave="dragLeave('c:' + i)" @drop="dropOn($event, c.loc)">{{ c.label }}</a></template></nav>
          <span class="spacer"></span>
          <select class="lib-sort" v-model="sort" aria-label="정렬" title="정렬(폴더는 늘 문서 위)" data-testid="lib-sort"><option v-for="o in SORTS" :key="o.key" :value="o.key">{{ o.label }}</option></select>
          <input class="lib-find" type="search" v-model="query" placeholder="문서 찾기" aria-label="문서 찾기" data-testid="lib-find"/>
        </div>
        <div class="row lib-tools">
          <button class="small" data-testid="lib-newfolder" :disabled="!can('write')" :title="can('write') ? '이 자리에 폴더를 만듭니다' : '이 자리에 폴더를 만들 권한이 없습니다'" @click="dlg = { type: 'name', mode: 'new' }"><span class="ic" v-html="ICON.folder"></span><span class="toolbar-label">새 폴더</span></button>
          <label class="btnlike small primary" :class="{ disabled: !can('write'), busy: !!uploading }" :aria-busy="uploading ? 'true' : 'false'" :title="uploading ? uploading.name + (uploading.convert ? (uploading.convert === 'pptx' ? ' PPTX로 바꾸는 중' : ' 한글 문서로 바꾸는 중') : ' 올리는 중') : can('write') ? (officeNow.kinds ? '이 자리에 파일을 올립니다(' + uploadKindsText(hwpOpen) + ')' : '이 자리에 HWPX 를 올립니다') : '이 자리에 올릴 권한이 없습니다'" data-testid="lib-upload">
            <input type="file" :accept="(hwpOpen ? '.hwpx,.hwp' : '.hwpx') + officeAccept() + pdfAccept(officeAccept())" multiple style="display:none" ref="uploadInput" :disabled="!can('write') || !!uploading" @change="upload"/><template v-if="uploading"><span class="spin" aria-hidden="true"></span><span class="toolbar-label">{{ uploading.step || ((uploading.convert ? '바꾸는 중' : '올리는 중') + ' ' + uploading.n + '/' + uploading.total) }}</span></template><template v-else><span class="ic" aria-hidden="true" v-html="ICON.plus"></span><span class="toolbar-label">{{ officeNow.kinds && officeNow.enabled ? '파일 올리기' : 'HWPX 올리기' }}</span></template></label>
          <button class="small" data-testid="lib-newdoc" :disabled="!can('write')" :title="can('write') ? (newKinds.length > 1 ? '이 자리에 빈 문서(' + newKinds.map((k) => k.label).join('·') + ')를 만들어 엽니다' : '이 자리에 빈 한글 문서를 만들어 엽니다') : '이 자리에 문서를 만들 권한이 없습니다'" @click="dlg = newDocDlg()"><span class="ic" v-html="ICON.edit"></span><span class="toolbar-label">새 문서로 시작</span></button>
          <button class="small" v-if="curAccess" data-testid="lib-access" :title="curAccess.tip" @click="dlg = { type: 'access', target: curAccess.target }"><span class="ic" v-html="ICON.people"></span><span class="toolbar-label">권한</span></button>
          <template v-if="lib && lib.local && lib.local.canLink">
            <button class="small" data-testid="lib-local" title="이 PC 의 폴더를 개인 문서함에 연결합니다 — 그 폴더의 HWPX 를 열어 고치면 그 파일에 저장됩니다" @click="dlg = { type: 'local' }"><span class="ic" v-html="ICON.pc"></span><span class="toolbar-label">PC 폴더 연결</span></button>
            <button class="small" data-testid="lib-remotes" title="여럿이 모여 검토할 서버(주소 + 그 서버의 내 토큰)" @click="dlg = { type: 'remotes' }"><span class="ic" v-html="ICON.people"></span><span class="toolbar-label">검토 서버</span></button>
          </template>
          <span class="muted lib-note" v-if="placeNote" :title="placeNote.tip">{{ placeNote.text }}</span>
        </div>
        <div class="lib-selbar" v-if="pickedItems.length" role="toolbar" aria-label="고른 항목" data-testid="lib-selbar">
          <b class="lib-selcount" data-testid="lib-selcount">{{ pickedItems.length }}개 선택</b>
          <button class="small" data-testid="lib-sel-download" :disabled="!!downloading" title="고른 항목을 내려받습니다(여러 개·폴더는 ZIP 하나로)" @click="downloadItems(pickedItems)"><span v-if="downloading" class="spin dark"></span><span v-else class="ic" v-html="ICON.download"></span><span class="toolbar-label">{{ downloading ? '받는 중 ' + downloading : '다운로드' }}</span></button>
          <button class="small" data-testid="lib-sel-move" :disabled="!movableItems.length" :title="movableItems.length ? '고른 항목을 다른 폴더로 옮깁니다' + skipTip(movableItems) : '옮길 권한이 있는 항목이 없습니다'" @click="movePicked"><span class="ic" v-html="ICON.move"></span><span class="toolbar-label">옮기기</span></button>
          <button class="small danger-text" data-testid="lib-sel-delete" :disabled="!deletableItems.length || !!deleting" :title="deletableItems.length ? '고른 항목을 지웁니다(Delete 키)' + skipTip(deletableItems) : '지울 권한이 있는 항목이 없습니다'" @click="removePicked"><span v-if="deleting" class="spin"></span><span v-else class="ic" style="margin-left:-1px" v-html="ICON.trash"></span><span class="toolbar-label">{{ deleting ? '지우는 중 ' + deleting : '삭제' }}</span></button>
          <button class="small" data-testid="lib-sel-clear" title="고르기 풀기(Esc)" @click="clearPicked"><span class="ic" style="margin-left:-2px" v-html="ICON.x"></span><span class="toolbar-label">선택 해제</span></button>
        </div>
        <div class="lib-table-wrap" :class="{ 'file-drop': fileDrop }" data-testid="lib-table-wrap" @keydown="onListKey" @contextmenu="onWrapMenu" @dragover="wrapDragOver" @dragleave="wrapDragLeave" @drop="wrapDrop"><div class="lib-drop-note" v-if="fileDrop" aria-hidden="true">여기에 놓으면 이 자리에 올립니다</div><table class="libtable"><thead><tr><th class="lib-check"><input type="checkbox" data-testid="lib-pick-all" :checked="allPicked" :indeterminate.prop="somePicked" :disabled="!rowKeys.length" aria-label="모두 고르기" title="모두 고르기(Ctrl+A)" @change="pickAll($event.target.checked)"></th><th class="sortable" :aria-sort="ariaSort('name')" title="이름순으로 정렬(다시 누르면 반대로)" data-sort="name" @click="sortBy('name')">문서<span class="sort-ic" v-if="sortField === 'name'">{{ sortArrow }}</span></th><th class="sortable" :aria-sort="ariaSort('updated')" title="마지막 수정순으로 정렬(다시 누르면 반대로)" data-sort="updated" @click="sortBy('updated')"><span class="th-full">마지막 수정</span><span class="th-short" aria-hidden="true">수정</span><span class="sort-ic" v-if="sortField === 'updated'">{{ sortArrow }}</span></th><th class="doc-props" title="제안(대기/적용)"><span class="th-full">제안(대기/적용)</span><span class="th-short" aria-hidden="true">제안</span></th><th class="doc-reqs" title="AI 작업 대기"><span class="th-full">AI 작업 대기</span><span class="th-short" aria-hidden="true">✦ 대기</span></th><th></th></tr></thead>
        <tbody>
          <tr class="folder" v-for="f in subfolders" :key="f.id" :data-folder="f.id" :data-key="'f:' + f.id" tabindex="0" :class="{ picked: isPicked('f:' + f.id), 'drop-on': dropKey === 'f:' + f.id }" :aria-selected="isPicked('f:' + f.id)" :draggable="canMove(folderItem(f))" title="눌러서 폴더 열기 · Ctrl·Shift+클릭으로 고르기"
            @click="rowClick($event, 'f:' + f.id, () => go(folderLoc(f)))" @contextmenu="onRowMenu($event, 'f:' + f.id)" @keydown.enter.self.prevent="go(folderLoc(f))" @dragstart="dragStart($event, 'f:' + f.id)" @dragend="dragEnd" @dragover="dragOver($event, 'f:' + f.id, folderLoc(f))" @dragleave="dragLeave('f:' + f.id)" @drop="dropOn($event, folderLoc(f))">
            <td class="lib-check" @click.stop><input type="checkbox" :checked="isPicked('f:' + f.id)" :aria-label="f.name + ' 고르기'" @click="checkClick($event, 'f:' + f.id)"></td>
            <td class="lib-name" :class="{ 'has-ftype': officeNow.kinds }"><span class="ic lib-fic" v-html="ICON.folder"></span><b>{{ f.name }}</b><span class="lib-badge pc" v-if="f.local && f.local.root" :title="linkTip(f)"><span class="ic" v-html="ICON.pc"></span>PC</span><span class="muted" v-if="f.inherit === false" title="이 폴더는 권한을 직접 정했습니다"> · <span class="ic" v-html="ICON.people"></span></span></td>
            <!-- 2026-12-15 사용자 지적: '마지막 수정' 칸에 폴더를 만든 사람 이름이 보이던 것 — 폴더 안(하위 폴더까지) 문서의 가장 나중 수정 시각, 만든 사람은 말풍선으로 -->
            <td class="doc-updated folder-updated" :title="folderTip(f)"><template v-if="folderUpdated.get(f.id)"><span class="th-full">{{ fmt(folderUpdated.get(f.id)) }}</span><span class="th-short" aria-hidden="true">{{ fmtShort(folderUpdated.get(f.id)) }}</span></template></td><td class="doc-props" colspan="2"></td>
            <td class="lib-acts" @click.stop>
              <button class="icon" v-if="f.perms.includes('manage')" title="이름 바꾸기" aria-label="이름 바꾸기" @click="dlg = { type: 'name', mode: 'rename', folder: f }" v-html="ICON.edit"></button>
              <button class="icon" v-if="f.perms.includes('manage') && !(f.local && f.local.root)" title="옮기기" aria-label="옮기기" @click="dlg = { type: 'move', item: { kind: 'folder', id: f.id, name: f.name, loc: parentOf(f), folder: f, localOnly: !!f.local } }" v-html="ICON.move"></button>
              <button class="icon" v-if="f.perms.includes('manage')" title="권한" aria-label="권한" @click="dlg = { type: 'access', target: folderTarget(f) }" v-html="ICON.people"></button>
              <button class="icon" v-if="f.perms.includes('manage') && !(f.local && f.local.root)" title="폴더 삭제(안에 문서가 있으면 한 번 더 묻습니다)" aria-label="폴더 삭제" @click="removeFolder(f)" v-html="ICON.trash"></button>
              <button class="icon" v-if="f.local && f.local.root && lib.local && lib.local.canLink" title="연결 끊기 — PC 의 파일은 그대로 남습니다" aria-label="연결 끊기" data-testid="local-unlink" @click="unlinkFolder(f)" v-html="ICON.x"></button></td></tr>
          <tr class="doc" v-for="d in shownDocs" :key="d.id" :data-doc="d.id" :data-key="'d:' + d.id" :data-kind="docKind(d)" :class="{ selected: isPicked('d:' + d.id), picked: isPicked('d:' + d.id) }" :aria-selected="isPicked('d:' + d.id)" tabindex="0" :draggable="canMove(docItem(d))" @click="rowClick($event, 'd:' + d.id)" @contextmenu="onRowMenu($event, 'd:' + d.id)" @dblclick="open(d)" @keydown.enter.self.prevent="open(d)" @dragstart="dragStart($event, 'd:' + d.id)" @dragend="dragEnd" title="제목을 누르거나 두 번 클릭·Enter로 문서 열기 · Ctrl·Shift+클릭으로 여러 개 고르기">
            <td class="lib-check" @click.stop><input type="checkbox" :checked="isPicked('d:' + d.id)" :aria-label="d.title + ' 고르기'" @click="checkClick($event, 'd:' + d.id)"></td>
            <td class="lib-name" :class="{ 'has-ftype': officeNow.kinds }"><span class="lib-ftype" v-if="officeNow.kinds" aria-hidden="true" v-html="fileIcon(docKind(d))"></span><div class="lib-doc-main"><a class="doc-link" :href="'#/doc/' + d.id" data-testid="doc-open-title" title="문서 열기" @click.stop="openLink($event, d)"><b>{{ d.title }}</b></a><span class="lib-badge" v-if="badge(d)" :title="badge(d).title"><span class="ic" v-html="ICON[badge(d).icon]"></span>{{ badge(d).text }}</span><span class="lib-badge pc" v-if="d.local" :class="'st-' + d.local.state" :title="localTip(d.local)" data-testid="doc-pc"><span class="ic" v-html="ICON.pc"></span>{{ localLabel(d.local) }}</span><span class="lib-badge rv" v-if="d.review" :title="reviewTip(d)" data-testid="doc-review"><span class="ic" v-html="ICON.send"></span>{{ d.review.server }}</span>
              <div class="muted">{{ d.fileName }} · {{ d.createdBy }}<template v-if="sortField === 'created' && d.createdAt"> · {{ fmt(d.createdAt) }} 올림</template><template v-if="query.trim()"> · {{ placeOf(d) }}</template></div></div></td>
            <td class="doc-updated" :title="'마지막 수정 ' + fmt(d.updatedAt)"><span class="th-full">{{ fmt(d.updatedAt) }}</span><span class="th-short" aria-hidden="true">{{ fmtShort(d.updatedAt) }}</span></td><td class="doc-props">{{ d.proposals.pending }} / {{ d.proposals.applied }}</td><td class="doc-reqs">{{ d.requests }}</td>
            <td class="lib-acts" @click.stop>
              <!-- 열기는 문서 그림, 이름 바꾸기는 연필(폴더 줄과 같은 그림) — 2026-11-17: 둘 다 연필이라 구분되지 않았다 -->
              <button class="icon" title="문서 열기" aria-label="문서 열기" @click="open(d)" v-html="ICON.file"></button>
              <button class="icon" v-if="canRename(d)" title="이름 바꾸기" aria-label="문서 이름 바꾸기" data-testid="doc-rename" @click="dlg = { type: 'name', mode: 'docrename', doc: d }" v-html="ICON.edit"></button>
              <button class="icon" v-if="lib.local && lib.local.canLink && has(d, 'manage')" title="함께 검토 — 검토 서버에 보내고 검토본을 가져옵니다" aria-label="함께 검토" data-testid="doc-review-open" @click="dlg = { type: 'review', doc: d }" v-html="ICON.send"></button>
              <button class="icon" v-if="has(d, 'manage')" title="옮기기" aria-label="옮기기" @click="dlg = { type: 'move', item: { kind: 'doc', id: d.id, name: d.title, loc: locOfDoc(d), localOnly: !!d.local, single: !!(d.local && d.local.single) } }" v-html="ICON.move"></button>
              <button class="icon" v-if="has(d, 'manage')" title="권한" aria-label="권한" @click="dlg = { type: 'access', target: docTarget(d) }" v-html="ICON.people"></button>
              <button class="icon" v-if="has(d, 'delete')" title="삭제" aria-label="삭제" @click="remove(d)" v-html="ICON.trash"></button></td></tr>
          <tr class="lib-empty" v-if="!subfolders.length && !shownDocs.length"><td colspan="6" class="muted">{{ query.trim() ? '찾는 문서가 없습니다' : loaded ? (can('write') ? (officeNow.kinds && officeNow.enabled ? '파일을 올리거나 새 문서를 만들어 보세요.' : 'HWPX를 올리거나 새 문서를 만들어 보세요.') : '문서가 없습니다') : '읽는 중…' }}</td></tr></tbody></table></div>
        <div class="lib-ctx" v-if="ctx" ref="ctxEl" role="menu" :aria-label="ctx.label" data-testid="lib-ctx" :style="{ left: ctx.x + 'px', top: ctx.y + 'px' }" @keydown="ctxKey" @contextmenu.prevent><template v-for="(m, i) in ctx.items" :key="i"><div v-if="m.sep" class="lib-ctx-sep" role="separator"></div><div v-else-if="m.head" class="lib-ctx-head">{{ m.head }}</div><button v-else type="button" role="menuitem" class="lib-ctx-item" :class="{ 'is-danger': m.danger }" :disabled="m.disabled" :title="m.tip || ''" :data-cmd="m.id" @click="ctxRun(m)"><span class="ic" aria-hidden="true" v-html="ICON[m.icon] || ''"></span><span class="lib-ctx-label">{{ m.label }}</span><span class="lib-ctx-key" v-if="m.key">{{ m.key }}</span></button></template></div>
        </template>
        <section v-else class="lib-ai" aria-labelledby="lib-ai-title" data-testid="lib-ai-page">
          <h1 id="lib-ai-title">AI 설정</h1>
          <!-- 2026-12-07 UI 점검 22번: 접힌 작은 줄 셋만 있어 휑하던 것 — 묶음마다 제목·지금 상태·한 줄 설명이 보이는 카드로 -->
          <p class="muted lib-ai-lead">내 AI 요청을 어디서 처리할지, 어떤 모델로 처리할지 정합니다.</p>
          <details class="list-connections lib-ai-card" v-if="config" data-testid="list-connections" @toggle="onConnToggle"><summary><span class="lib-ai-card-title">AI 연결</span><span class="lib-ai-card-state" v-if="connSummary" :title="connTip" data-testid="list-conn-state">{{ connSummary }}</span>
            <span class="lib-ai-card-desc">요청을 처리할 곳 — 내 PC의 구독 AI(기본)·ChatGPT 앱·내 AI 키</span></summary>
            <p v-if="personalLine">{{ personalLine }}</p>
            <ol class="ai-ways" data-testid="ai-ways">
              <li data-way="subscription" :title="WAY_TIPS.subscription"><b>내 PC의 구독 AI</b> — Codex·Claude Code 실행기 <a href="/help.html#agents" target="_blank" rel="noopener">설정 방법</a></li>
              <li v-if="portless"><b>로컬 AI 클라이언트</b> · 앱의 [AI → AI 앱의 MCP 설정 복사]에서 연결합니다.</li>
              <li v-else data-way="chatgpt-app" :title="WAY_TIPS.app"><b>ChatGPT 앱</b> — MCP 주소 <code>{{ urls.mcpUrl }}</code> <a href="/help.html#chatgpt-oauth" target="_blank" rel="noopener">설정 방법</a></li>
              <li data-way="api-key" :title="WAY_TIPS.key"><b>내 AI 키</b> <span class="muted">· 사용료 별도</span><span v-if="keyLine"> — {{ keyLine }}</span></li>
            </ol>
            <p v-if="portless">연결 방식 · 이 PC에서 포트 없이 편집</p>
            <template v-else><p>현재 주소 <code>{{ urls.currentWebUrl }}</code></p>
            <p>공유 주소 <code>{{ urls.sharedWebUrl }}</code><span v-if="urls.localOnly" class="muted"> · 이 PC 전용</span></p></template>
            <p><a href="/help.html#ai" target="_blank" rel="noopener">연결 설명서</a></p>
          </details>
          <AiRunPanel/>
          <AiSessionsPanel/>
          <PersonalAiPanel/>
        </section>
      </div>
    </div>
    <NameDialog v-if="dlg && dlg.type === 'name'" v-bind="nameDlg" @close="dlg = null" @submit="saveName"/>
    <NewDocDialog v-if="dlg && dlg.type === 'newdoc'" :kinds="dlg.kinds" @close="dlg = null" @submit="createDoc"/>
    <AccessDialog v-if="dlg && dlg.type === 'access'" :target="dlg.target" :me="me" @close="dlg = null" @saved="load({ quiet: true })"/>
    <MoveDialog v-if="dlg && dlg.type === 'move'" :lib="lib" :me="me" :item="dlg.item" :items="dlg.items" @close="dlg = null" @saved="dlg && dlg.items && clearPicked(); load({ quiet: true })"/>
    <LocalFoldersDialog v-if="dlg && dlg.type === 'local'" :local="lib.local" @close="dlg = null" @changed="localChanged"/>
    <ReviewServersDialog v-if="dlg && dlg.type === 'remotes'" :local="lib.local" @close="dlg = null" @changed="localChanged"/>
    <ReviewDialog v-if="dlg && dlg.type === 'review'" :doc="dlg.doc" :local="lib.local" @close="dlg = null" @changed="localChanged" @saved="load({ quiet: true })"/>
  </div>`,
  setup(_, { expose, emit }) {
    const me = state.me;
    const lib = ref(null); const loaded = ref(false);
    const sectionKey = 'hwpx.lib.section:' + me.name;
    const readSection = () => {
      try { if (!me.browserPersonal && sessionStorage.getItem(sectionKey) === 'drive') return 'drive'; } catch { /* 저장소 사용 불가 */ }
      return 'library';
    };
    const section = ref(readSection());
    // 왼쪽 나무 폭(web/side-splitter.js — 경계선을 끌어 바꾸고 이 브라우저에 기억, null = 기본 240px)
    const { width: sideW, save: saveSideW } = useSideWidth('hwpx.lib.sideW', LIB_SIDE_W);
    const selectedDoc = ref('');
    const picked = ref(new Set());   // 여러 개 고르기(아래 '여러 개 고르기')
    watch(section, value => {
      // 다른 갈래(AI 설정·드라이브)로 가면 문서함 창(권한·옮기기·이름·새 문서)을 닫는다 — 창이 남아 휴대전화에서 누르기를 막던 것(2026-12-07)
      dlg.value = null;
      try { sessionStorage.setItem(sectionKey, value === 'drive' ? 'drive' : 'library'); } catch { /* 저장 못 함 */ }
      if (value === 'ai') void loadConn();
    });
    const query = ref('');
    const dlg = ref(null);
    const readLoc = () => { try { return parseLocKey(localStorage.getItem(LOC_KEY)); } catch { return { ...PUBLIC_ROOT }; } };
    const cur = ref(readLoc());
    // 다른 폴더로 가면 그 자리의 권한·옮기기·이름 창은 닫는다(창이 남아 엉뚱한 폴더를 고치는 것처럼 보이던 것 — 2026-12-07)
    watch(cur, () => { if (dlg.value && ['access', 'move', 'name'].includes(dlg.value.type)) dlg.value = null; });
    // 개인용 앱(PC 폴더 연결): 기억해 둔 자리가 없으면 처음에 연결한 PC 폴더를 연다
    let firstVisit = (() => { try { return localStorage.getItem(LOC_KEY) == null; } catch { return false; } })();
    const linkLoc = (l) => ({ space: 'private', owner: l.owner, folderId: l.folderId });
    const urls = computed(() => connectionUrls({ browserOrigin: location.origin, publicUrl: state.config?.publicUrl }));
    // 여러 번 겹쳐 읽어도 마지막에 부른 것만 쓴다(창으로 돌아옴·30초마다·올리기 뒤가 겹칠 수 있다). quiet: 실패를 알리지 않음(저절로 다시 읽기)
    let seq = 0;
    let relistTimer = null;   // PC 폴더를 뒤에서 다시 훑는 중일 때 한 번 더 읽기(2026-12-03)
    async function load({ quiet = false, relist = false } = {}) {
      const my = ++seq;
      try {
        const v = await mergeOfficeDocs(await api('/api/library'));   // [genoffice] office 문서를 같은 문서함 자리에 섞는다(꺼져 있으면 그대로)
        if (my !== seq) return;
        lib.value = v; loaded.value = true;
        // PC 폴더: 서버가 지난 훑기 결과로 바로 답하고 뒤에서 다시 훑는 중이면 잠시 뒤 한 번만 더 읽는다(앱 시작을 큰 폴더 훑기가 붙잡지 않게 — 2026-12-03)
        if (v.local?.refreshing && !relist && !relistTimer) relistTimer = setTimeout(() => { relistTimer = null; void load({ quiet: true, relist: true }); }, 1500);
        if (firstVisit && v.local?.links?.length) go(linkLoc(v.local.links[0]));
        // 처음 연 화면(2026-12-02): 공용 문서함이 비었고 내 문서함에 문서(앱이 처음 넣은 예시 문서 등)가 있으면 내 문서함을 연다 — 예시 문서를 바로 보고 [반영]을 눌러 보게
        else if (firstVisit && me?.name) {
          const mine = { space: 'private', owner: me.name, folderId: null };
          if (!docsAt(v, PUBLIC_ROOT).length && !foldersAt(v, PUBLIC_ROOT).length && docsAt(v, mine).length) go(mine);
        }
        firstVisit = false;
        if (!locExists(v, cur.value, me)) go({ ...PUBLIC_ROOT });   // 지운 폴더·끝난 공유를 기억하고 있었으면 공용 맨 위로
      } catch (e) { if (!quiet && my === seq) toastError(e, '문서 목록을 읽지 못했습니다: '); }
    }
    function go(loc) {
      cur.value = { space: loc.space, owner: loc.space === 'private' ? loc.owner : null, folderId: loc.folderId || null };
      query.value = '';
      selectedDoc.value = '';
      clearPicked();
      try { localStorage.setItem(LOC_KEY, locKey(cur.value)); } catch { /* 저장 못 함 */ }
    }
    function showDocuments() { section.value = 'library'; }
    function goLibrary(loc) { showDocuments(); go(loc); }
    const folderIds = computed(() => new Set((lib.value?.folders || []).map((f) => f.id)));
    async function driveImported(doc) { go({ space: doc.space, owner: doc.spaceOwner || null, folderId: doc.folderId || null }); await load({ quiet: true }); }
    // 정렬(이 브라우저에 기억): 고르기 상자 또는 표 머리(문서·마지막 수정)를 눌러 바꾼다
    const SORT_KEY = 'hwpx.lib.sort';
    const sort = ref((() => { try { const v = localStorage.getItem(SORT_KEY); return sortOk(v) ? v : DEFAULT_SORT; } catch { return DEFAULT_SORT; } })());
    watch(sort, (v) => { try { localStorage.setItem(SORT_KEY, v); } catch { /* 저장 못 함 */ } });
    const sortField = computed(() => sort.value.split('-')[0]);
    const sortArrow = computed(() => (sort.value.endsWith('-asc') ? '▲' : '▼'));
    const sortBy = (field) => { sort.value = nextSort(sort.value, field); };
    const ariaSort = (field) => (sortField.value === field ? (sort.value.endsWith('-asc') ? 'ascending' : 'descending') : 'none');
    // 폴더의 '마지막 수정' = 그 폴더(하위 폴더까지) 안 문서의 가장 나중 수정 시각 — 보이는 문서만으로 센다. 폴더끼리의 정렬도 이 값으로
    const folderUpdated = computed(() => folderTimes(lib.value));
    const subfolders = computed(() => (query.value.trim() ? [] : sortFolders(foldersAt(lib.value, cur.value), sort.value, folderUpdated.value)));
    const shownDocs = computed(() => {
      const q = query.value.trim().toLowerCase();
      if (q) return sortDocs((lib.value?.docs || []).filter((d) => `${d.title} ${d.fileName}`.toLowerCase().includes(q)), sort.value);
      return sortDocs(docsAt(lib.value, cur.value), sort.value);
    });
    const crumbList = computed(() => crumbs(lib.value, cur.value, me));
    const curPerms = computed(() => permsAt(lib.value, cur.value, me));
    const can = (p) => curPerms.value.includes(p);
    const has = (d, p) => (d.perms || []).includes(p);
    const locOfDoc = (d) => docLoc(d, folderIds.value);
    const parentOf = (f) => ({ space: f.space, owner: f.space === 'private' ? f.owner : null, folderId: f.parentId && folderIds.value.has(f.parentId) ? f.parentId : null });
    const placeOf = (d) => crumbs(lib.value, locOfDoc(d), me).map((c) => c.label).join(' › ');
    const badge = (d) => docBadge(d, me, { searching: !!query.value.trim() });
    const folderTarget = (f) => ({ kind: 'folder', id: f.id, name: f.name, space: f.space, owner: f.owner, inherit: f.inherit, acl: f.acl, effective: f.effective });
    function docTarget(d) {
      const l = locOfDoc(d);
      const folder = l.folderId ? (lib.value?.folders || []).find((f) => f.id === l.folderId) || null : null;
      const rootAcl = l.space === 'public' ? lib.value?.publicRoot?.acl || null : [];
      return { kind: 'doc', id: d.id, name: d.title, space: l.space, owner: l.owner, inherit: !d.access?.custom, acl: d.access?.acl || [], docFolder: folder, rootAcl };
    }
    // 지금 자리의 [권한]: 폴더는 관리 권한이 있을 때, 공용 맨 위는 관리자(맨 위 관리 권한), 개인 맨 위는 없음(폴더·문서마다 공유)
    const curAccess = computed(() => {
      const c = cur.value;
      if (c.folderId) {
        const f = (lib.value?.folders || []).find((x) => x.id === c.folderId);
        return f?.perms.includes('manage') ? { target: folderTarget(f), tip: '이 폴더에 누가 무엇을 할 수 있는지' } : null;
      }
      if (c.space === 'public' && can('manage')) return { target: { kind: 'root', name: '공용 문서함', space: 'public', acl: lib.value?.publicRoot?.acl || [] }, tip: '공용 문서함 맨 위 권한(따름으로 둔 폴더도 이것을 씁니다)' };
      return null;
    });
    // 자리 안내(한 줄): 개인 문서함 맨 위 · 남의 문서함
    const placeNote = computed(() => {
      const c = cur.value;
      if (c.space !== 'private' || c.folderId) return null;
      if (c.owner === me.name) return { text: '나만 봅니다', tip: '공유하려면 폴더나 문서의 권한에서 사람을 더하세요. 관리자는 언제나 볼 수 있습니다.' };
      return { text: `${c.owner} 님이 공유한 것`, tip: '이 사람의 개인 문서함 중 내게 공유된 폴더·문서만 보입니다' };
    });
    // 올리는 동안 단추에 '올리는 중 n/m'(2026-11-17: 여러 파일을 올리는 동안 표시가 없고 단추가 다시 눌려 같은 파일을 또 올릴 수 있었다)
    const uploading = ref(null);   // { n, total, name } | null
    async function upload(e) {
      const files = [...(e.target.files || [])]; e.target.value = '';
      await uploadFiles(files);
    }
    // 올리기(단추 · 끌어 놓기 — 2026-12-15). loc 를 주면 그 폴더에(폴더 줄에 놓은 파일)
    async function uploadFiles(files, loc = null) {
      if (!files.length || uploading.value) return;
      const c = loc || cur.value;
      const where = c.folderId ? { 'x-folder-id': c.folderId } : { 'x-space': c.space, ...(c.space === 'private' ? { 'x-space-owner': encodeURIComponent(c.owner || '') } : {}) };
      let done = 0;
      // [hwpx-cowork] 2026-12-08 PDF 는 한 번 묻는다 — 한글 문서(HWPX)로 바꾸기 · PDF 그대로 보기(office 가 PDF 를 열 때) · 취소(PDF 만 빼고 올린다)
      const pdfs = pdfConvertOn() ? files.filter((f) => isPdfName(f.name)) : [];
      const pdfMode = pdfs.length ? await askPdfOpen({ names: pdfs.map((f) => f.name), canView: isOfficeFile('a.pdf') }) : null;
      try {
        for (const [i, f] of files.entries()) {
          if (pdfs.includes(f) && !pdfMode) continue;
          uploading.value = { n: i + 1, total: files.length, name: f.name, convert: pdfs.includes(f) && (pdfMode === 'pptx' ? 'pptx' : pdfMode === 'hwpx') };
          // [hwpx-cowork] 2026-12-29 PDF → PPTX(pdf-open-choice.js uploadPdfAsPptx)
          if (uploading.value.convert === 'pptx') {
            try { await uploadPdfAsPptx(await f.arrayBuffer(), c, f.name); done++; } catch (err) { toastError(err, `${f.name}: `); }
            continue;
          }
          // 서버 변환이 실패하면 쪽 그림으로(서버가 features.pdfPages 를 알릴 때 — pdf-open-choice.js uploadPdfAsHwpx)
          if (uploading.value.convert) {
            const at = uploading.value;
            try {
              const doc = await uploadPdfAsHwpx(await f.arrayBuffer(), { 'x-file-name': encodeURIComponent(f.name), ...where }, { onStep: (t) => { if (uploading.value === at) uploading.value = { ...at, step: t }; } });
              done++;
              if (doc?.asPages) toast(`${f.name}: 글로 바꾸지 못해 쪽 모양 그대로 그림으로 넣었습니다`, { ms: 6000 });
            } catch (err) { toastError(err, `${f.name}: `); }
            continue;
          }
          // [genoffice] office 파일도 지금 자리에 — PC 폴더 안이면 서버가 그 폴더에 파일로 만든다(2026-12-02, server/office.js _createLocal)
          if (isOfficeFile(f.name)) { try { await uploadOffice(f, c); done++; } catch (err) { toastError(err, `${f.name}: `); } continue; }
          // [hwpx-cowork] 2026-12-22 큰 파일은 보낸 양과 '여는 중'을 단추에(web/util.js uploadFile). 여러 파일이면 앞에 'n/m'
          const at = uploading.value; const nth = files.length > 1 ? `${i + 1}/${files.length} ` : '';
          try { await uploadFile('/api/docs', f, { headers: { 'x-file-name': encodeURIComponent(f.name), ...where }, onStep: (t) => { if (f.size > 1048576 && uploading.value?.n === at.n) uploading.value = { ...at, step: nth + t }; } }); done++; } catch (err) { toastError(err, `${f.name}: `); }
        }
      } finally { uploading.value = null; }
      if (done) toast(done > 1 ? `${done}개 올렸습니다` : '올렸습니다');
      await load();
    }
    // 문서 이름은 수정 권한(편집) 또는 관리 권한이 있으면 바꾼다(서버 renameDocument 와 같은 기준)
    const canRename = (d) => !!d.canEdit || !!d.canConfigure;
    // 이름 창: 새 폴더 · 폴더 이름 바꾸기 · 새 문서 · 문서 이름 바꾸기
    const nameDlg = computed(() => {
      const x = dlg.value || {};
      if (x.mode === 'newdoc') return { title: '새 문서로 시작', action: '만들기', label: '문서 이름', maxlength: 100, value: '새 문서' };
      if (x.mode === 'docrename') return { title: '문서 이름 바꾸기', action: '바꾸기', label: '문서 이름', maxlength: 100, value: x.doc.title };
      return { title: x.mode === 'new' ? '새 폴더' : '이름 바꾸기', action: x.mode === 'new' ? '만들기' : '바꾸기', value: x.folder ? x.folder.name : '' };
    });
    // 실패하면 창 안에 알린다(NameDialog 가 done.reject 를 받는다). 새 문서는 만든 뒤 곧바로 연다
    async function saveName(name, done, as = null) {
      try {
        const c = cur.value; const x = as || dlg.value || {};
        if (x.mode === 'newdoc') {
          const doc = await api('/api/library/docs', { method: 'POST', body: { title: name, space: c.space, ...(c.space === 'private' ? { owner: c.owner } : {}), ...(c.folderId ? { folderId: c.folderId } : {}), ...(x.style ? { style: x.style } : {}) } });   // style = 새 문서 창에서 고른 스타일 목록(2026-12-10)
          done.resolve();
          if (doc.title !== name) toast(`같은 이름이 있어 '${doc.title}'(으)로 만들었습니다`);
          // [hwpx-cowork] 2026-12-20 서식묶음으로 시작(style 'skill:<id>') — 서버가 지정까지 했으면 알리고, 문서는 만들었는데 지정만 못 했으면 그 까닭을 알린다
          if (doc.formatBundle?.name) toast(`기관 서식 「${doc.formatBundle.name}」으로 시작했습니다`);
          else if (doc.formatBundleError) toast('문서는 만들었지만 기관 서식을 지정하지 못했습니다: ' + (doc.formatBundleError.message || doc.formatBundleError), { kind: 'error', ms: 6000 });
          open(doc);
          return;
        }
        if (x.mode === 'docrename') await api(docApiBase(x.doc.id), { method: 'PATCH', body: { title: name } });   // [genoffice] office 문서는 /api/office/:id
        else if (x.mode === 'rename') await api(`/api/folders/${encodeURIComponent(x.folder.id)}`, { method: 'PATCH', body: { name } });
        else await api('/api/folders', { method: 'POST', body: { name, parentId: c.folderId, space: c.space } });
        done.resolve();
        await load({ quiet: true });
      } catch (e) { done.reject(e); }
    }
    // 새 문서 종류(2026-12-01): 한글은 늘, 나머지는 서버가 만들 수 있다고 알린 것(officeNow.create)만.
    // PC 폴더 안에서도 지금 자리에 만든다 — 서버가 그 폴더에 파일로 만든다(2026-12-02, 그 전에는 내 문서함 맨 위로 돌렸다)
    const newKinds = computed(() => NEW_DOC_KINDS.filter((k) => k.kind === 'hwpx' || officeNow.create.includes(k.kind)));
    const newDocDlg = () => ({ type: 'newdoc', kinds: newKinds.value });
    async function createDoc(name, kind, done) {
      try {
        const c = cur.value;
        if (kind && kind !== 'hwpx') {
          const doc = await createOfficeDoc(kind, name, c);
          done.resolve();
          if (doc.title !== name) toast(`같은 이름이 있어 '${doc.title}'(으)로 만들었습니다`);
          await load({ quiet: true });
          open(officeSummary(doc));
          return;
        }
        await saveName(name, { resolve: done.resolve, reject: done.reject }, { mode: 'newdoc', style: done.style || null });
      } catch (e) { done.reject(e); }
    }
    // 폴더 지우기: 비어 있지 않으면(409 NOT_EMPTY) 한 번 더 물은 뒤 안의 문서·폴더까지 지운다(2026-12-18 사용자 지시)
    const folderApi = (f, recursive) => api(`/api/folders/${encodeURIComponent(f.id)}${recursive ? '?recursive=1' : ''}`, { method: 'DELETE' });
    const confirmFolderTree = (names, err) => confirm([
      `${names} 비어 있지 않습니다${err?.message ? ` — ${err.message}` : ''}.`,
      '안의 문서와 하위 폴더까지 모두 지울까요?',
      '지운 문서는 되돌릴 수 없습니다(PC 폴더의 파일은 휴지통으로 갑니다).',
    ].join('\n'));
    async function removeFolder(f) {
      if (!confirm(`폴더 ${josaQuoted(f.name)} 지울까요?`)) return;
      try { await folderApi(f, false); toast('폴더를 지웠습니다'); } catch (err) {
        if (err?.code !== 'NOT_EMPTY') toastError(err);
        else if (confirmFolderTree(`폴더 ${JSON.stringify(f.name)}가`, err)) {
          try { await folderApi(f, true); toast('폴더와 안의 문서를 지웠습니다'); } catch (e2) { toastError(e2); }
        }
      }
      await load({ quiet: true });
    }
    // PC 폴더 연결(web/local.js): 연결·검토 서버가 바뀌면 문서함을 다시 읽고, 새로 연결했으면 그 폴더로 간다
    async function localChanged(local, link) {
      if (lib.value) lib.value = { ...lib.value, local };
      await load({ quiet: true });
      if (link) { go(linkLoc(link)); dlg.value = null; }
    }
    const linkOfFolder = (f) => (lib.value?.local?.links || []).find((l) => l.id === f.local?.link) || null;
    const linkTip = (f) => { const l = linkOfFolder(f); return l ? `연결한 PC 폴더: ${l.path}${l.ok ? '' : '\n폴더가 보이지 않습니다'}` : '연결한 PC 폴더'; };
    const reviewTip = (d) => `함께 검토: ${d.review.server} 에 보냄 ${fmt(d.review.sentAt)}${d.review.fetchedAt ? ` · 검토본 가져옴 ${fmt(d.review.fetchedAt)}` : ''}`;
    async function unlinkFolder(f) {
      if (!confirm(`'${f.name}' 연결을 끊을까요?\nPC 의 파일은 그대로 남습니다.`)) return;   // josaQuoted 는 을/를을 붙여 "'보고서'를 연결을 끊을까요?"가 됐다(local.js 와 같은 글로)
      try { const out = await api(`/api/local/links/${encodeURIComponent(f.local.link)}`, { method: 'DELETE' }); toast('연결을 끊었습니다'); await localChanged(out.local, null); } catch (err) { toastError(err); }
    }
    async function remove(d) {
      if (!confirm(d.local?.single ? `${josaQuoted(d.title)} 문서함에서 지울까요?\nPC 의 파일은 그대로 남습니다.` : d.local ? `${josaQuoted(d.title)} 지울까요?\nPC 의 파일도 지웁니다(휴지통으로).` : `${josaQuoted(d.title)} 지울까요?`)) return;
      try { await api(docApiBase(d.id), { method: 'DELETE' }); picked.value.delete('d:' + d.id); toast('지웠습니다'); } catch (err) { toastError(err); }   // [genoffice] office 문서는 /api/office/:id
      await load();
    }
    // ── 여러 개 고르기(2026-12-15 사용자 요청 — 문서함에서 여러 문서·폴더를 한꺼번에 지우기·옮기기) ──
    // 열쇠 'd:<문서 id>' · 'f:<폴더 id>'. 체크 칸 · Ctrl(⌘)+클릭 = 하나 더/빼기 · Shift+클릭 = 범위 · Ctrl+A = 모두 · Esc = 풀기 · Delete = 지우기.
    // 문서 줄 그냥 클릭 = 그 줄만 고름(예전 그대로), 폴더 줄 그냥 클릭 = 들어가기(예전 그대로). 고른 것은 다른 자리로 가면 풀고, 목록을 다시 읽어 사라진 것은 뺀다
    const rowKeys = computed(() => [...subfolders.value.map((f) => 'f:' + f.id), ...shownDocs.value.map((d) => 'd:' + d.id)]);
    watch(rowKeys, (keys) => {
      const live = new Set(keys);
      for (const k of [...picked.value]) if (!live.has(k)) picked.value.delete(k);
      if (anchor && !live.has(anchor)) anchor = null;
    });
    let anchor = null;   // Shift 범위의 시작
    const isPicked = (k) => picked.value.has(k);
    function clearPicked() { picked.value.clear(); anchor = null; }
    const allPicked = computed(() => rowKeys.value.length > 0 && rowKeys.value.every((k) => picked.value.has(k)));
    const somePicked = computed(() => picked.value.size > 0 && !allPicked.value);
    function pickAll(on = true) { if (on) for (const k of rowKeys.value) picked.value.add(k); else clearPicked(); }
    function pickRange(to, add) {
      const keys = rowKeys.value; const a = keys.indexOf(anchor); const b = keys.indexOf(to);
      if (a < 0 || b < 0) { picked.value.add(to); anchor = to; return; }
      if (!add) picked.value.clear();
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) picked.value.add(keys[i]);
    }
    function syncSelectedDoc(k) { selectedDoc.value = k && k.startsWith('d:') ? k.slice(2) : ''; }
    // 줄 클릭: 단추·링크(제목) 클릭은 그쪽 동작 그대로. plain = 문서는 그 줄만, 폴더는 들어가기(plain 인자)
    function rowClick(e, k, plain = null) {
      if (e.target.closest?.('a, button, input, label')) return;
      if (e.shiftKey) { e.preventDefault(); window.getSelection?.()?.removeAllRanges?.(); pickRange(k, e.ctrlKey || e.metaKey); syncSelectedDoc(k); return; }
      if (e.ctrlKey || e.metaKey) { picked.value.has(k) ? picked.value.delete(k) : picked.value.add(k); anchor = k; syncSelectedDoc(k); return; }
      if (plain) { plain(); return; }
      picked.value.clear(); picked.value.add(k); anchor = k; syncSelectedDoc(k);
    }
    // 체크 칸: 하나 더/빼기, Shift 면 범위(체크 칸은 늘 '더하기' — 탐색기처럼)
    function checkClick(e, k) {
      if (e.shiftKey && anchor) { pickRange(k, true); return; }
      picked.value.has(k) ? picked.value.delete(k) : picked.value.add(k);
      anchor = k;
    }
    const folderItem = (f) => ({ kind: 'folder', id: f.id, name: f.name, loc: parentOf(f), folder: f, localOnly: !!f.local, canMove: f.perms.includes('manage') && !(f.local && f.local.root), canDelete: f.perms.includes('manage') && !(f.local && f.local.root), local: !!f.local });
    const docItem = (d) => ({ kind: 'doc', id: d.id, name: d.title, loc: locOfDoc(d), localOnly: !!d.local, single: !!d.local?.single, canMove: has(d, 'manage'), canDelete: has(d, 'delete'), local: !!d.local && !d.local.single, doc: d });
    const canMove = (it) => !!it.canMove;
    const itemOf = (k) => {
      if (k.startsWith('f:')) { const f = subfolders.value.find((x) => x.id === k.slice(2)); return f ? folderItem(f) : null; }
      const d = shownDocs.value.find((x) => x.id === k.slice(2)); return d ? docItem(d) : null;
    };
    // 목록 차례대로(고른 차례가 아니라) — 확인 창·진행 표시가 화면 차례와 같게
    const pickedItems = computed(() => rowKeys.value.filter((k) => picked.value.has(k)).map(itemOf).filter(Boolean));
    const movableItems = computed(() => pickedItems.value.filter((it) => it.canMove));
    const deletableItems = computed(() => pickedItems.value.filter((it) => it.canDelete));
    const skipTip = (some) => (some.length < pickedItems.value.length ? `\n권한이 없는 ${pickedItems.value.length - some.length}개는 빼고 합니다` : '');
    function movePicked() {
      const items = movableItems.value;
      if (!items.length) return;
      if (items.length < pickedItems.value.length) toast(`권한이 없는 ${pickedItems.value.length - items.length}개는 빼고 옮깁니다`, { kind: 'warn' });
      dlg.value = items.length === 1 ? { type: 'move', item: items[0] } : { type: 'move', items };
    }
    // 내려받기(2026-12-30 사용자 지시): 문서 하나면 그 파일, 여러 개·폴더면 ZIP 하나. 내용은 문서 안 [한글로 저장]과 같다(web/library-download.js)
    const downloading = ref('');
    async function downloadItems(items) {
      if (downloading.value || !items.length) return;
      const plan = downloadPlan(lib.value, items); const single = items.length === 1 && items[0].kind === 'doc';
      if (!plan.length) { toast('고른 폴더에 받을 문서가 없습니다', { kind: 'warn' }); return; }
      const here = crumbList.value[crumbList.value.length - 1]?.label || '문서함';
      const zipName = items.length === 1 ? items[0].name : `${here}_${fileStamp(new Date().toISOString())}`;
      downloading.value = single ? '…' : `0/${plan.length}`;
      try {
        const got = await downloadDocs(plan, {
          single, zipName, onStep: (i, n) => { if (!single) downloading.value = `${i}/${n}`; },
          fetchDoc: async (d) => { let headers = null; const bytes = await api(`${docApiBase(d.id)}/file${d.office ? '' : '?kind=export'}`, { onHeaders: (h) => { headers = h; } }); return { bytes, headers }; },
        });
        if (got.blob) {
          const url = URL.createObjectURL(got.blob); const a = document.createElement('a'); a.href = url; a.download = got.name; document.body.appendChild(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 60000);
        }
        if (got.failed.length) {
          if (!got.blob) toastError(got.failed[0].error, '내려받기 실패: ');
          else toast(`${plan.length}개 중 ${got.failed.length}개는 받지 못했습니다: ${got.failed.slice(0, 3).map((x) => x.doc.title).join(', ')}${got.failed.length > 3 ? ' …' : ''}`, { kind: 'error', ms: 10000 });
        } else if (!single) toast(`문서 ${got.done}개를 ZIP 으로 받았습니다`);
        if (got.tracked.length) toast(`겹친 변경 추적이 있어 변경 추적 포함으로 받았습니다: ${got.tracked.slice(0, 3).map((d) => d.title).join(', ')}${got.tracked.length > 3 ? ` 외 ${got.tracked.length - 3}개` : ''}`, { kind: 'warn', ms: 8000 });
      } catch (e) { toastError(e, '내려받기 실패: '); } finally { downloading.value = ''; }
    }
    // 지우기: 문서 먼저, 폴더는 뒤에. 하나씩 지우고 끝나면 한 번 알린다 — 비어 있지 않은 폴더는 한 번 더 묻고 안까지 지운다(2026-12-18)
    const deleting = ref('');
    async function removePicked() {
      const items = deletableItems.value;
      if (!items.length || deleting.value) return;
      const skipped = pickedItems.value.length - items.length;
      const docs = items.filter((it) => it.kind === 'doc'); const folders = items.filter((it) => it.kind === 'folder');
      const what = items.length === 1 ? (items[0].kind === 'folder' ? `폴더 ${josaQuoted(items[0].name)}` : josaQuoted(items[0].name))
        : [docs.length ? `문서 ${docs.length}개` : '', folders.length ? `폴더 ${folders.length}개` : ''].filter(Boolean).join('와 ') + '를';
      const lines = [`${what} 지울까요?`];
      if (items.length > 1) lines.push(...items.slice(0, 8).map((it) => `  · ${it.name}`), ...(items.length > 8 ? [`  · 외 ${items.length - 8}개`] : []));
      if (items.some((it) => it.local)) lines.push('PC 폴더의 파일도 지웁니다(휴지통으로).');
      if (items.some((it) => it.single)) lines.push('PC에서 연 파일의 원본은 그대로 남습니다.');
      if (skipped) lines.push(`지울 권한이 없는 ${skipped}개는 그대로 둡니다.`);
      if (!confirm(lines.join('\n'))) return;
      const fails = []; let gone = 0; const full = [];
      try {
        for (const [i, it] of [...docs, ...folders].entries()) {
          deleting.value = `${i + 1}/${items.length}`;
          try {
            if (it.kind === 'doc') await api(docApiBase(it.id), { method: 'DELETE' });   // [genoffice] office 문서는 /api/office/:id
            else await folderApi(it, false);
            picked.value.delete((it.kind === 'doc' ? 'd:' : 'f:') + it.id); gone++;
          } catch (err) { if (it.kind === 'folder' && err?.code === 'NOT_EMPTY') full.push({ it, err }); else fails.push({ it, err }); }
        }
        // 비어 있지 않은 폴더: 한 번 더 묻고 안까지 지운다(2026-12-18)
        if (full.length) {
          const names = full.length === 1 ? `폴더 ${JSON.stringify(full[0].it.name)}가`
            : `폴더 ${full.length}개(${full.slice(0, 3).map((x) => x.it.name).join(', ')}${full.length > 3 ? ' …' : ''})가`;
          if (confirmFolderTree(names, full.length === 1 ? full[0].err : null)) {
            for (const [i, { it }] of full.entries()) {
              deleting.value = `${i + 1}/${full.length}`;
              try { await folderApi(it, true); picked.value.delete('f:' + it.id); gone++; } catch (err) { fails.push({ it, err }); }
            }
          } else toast(`비어 있지 않은 폴더 ${full.length}개는 그대로 두었습니다`, { kind: 'warn' });
        }
      } finally { deleting.value = ''; }
      if (gone) toast(gone > 1 ? `${gone}개 지웠습니다` : '지웠습니다');
      if (fails.length === 1) toastError(fails[0].err, `${fails[0].it.name}: `);
      else if (fails.length) toast(`${fails.length}개는 지우지 못했습니다 — ${fails.slice(0, 3).map((f) => `${f.it.name}(${f.err.message || f.err})`).join(', ')}${fails.length > 3 ? ' …' : ''}`, { kind: 'warn', ms: 8000 });
      await load({ quiet: true });
    }
    // 키보드(목록 안에 초점이 있을 때): ↑↓ 옮겨 가기(Shift = 넓히기) · Space 고르기 · Ctrl+A 모두 · Esc 풀기 · Delete 지우기 · F2 이름 바꾸기 · Backspace/Alt+↑ 위 폴더
    const rowEls = () => [...document.querySelectorAll('.libtable tbody tr[data-key]')];
    function onListKey(e) {
      const t = e.target;
      if (e.isComposing || e.defaultPrevented) return;
      if (t.tagName === 'TEXTAREA' || t.isContentEditable || (t.tagName === 'INPUT' && t.type !== 'checkbox') || t.tagName === 'SELECT') return;
      const row = t.closest?.('tr[data-key]'); const k = row?.dataset.key || null;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.altKey && !e.shiftKey && (e.key === 'a' || e.key === 'A')) { e.preventDefault(); pickAll(true); return; }
      if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
        e.preventDefault();
        if (k) { onRowMenu(null, k, row); return; }
        const r = e.currentTarget.getBoundingClientRect(); openCtx(r.left + 24, r.top + 24, bgItems(), '이 자리', t); return;
      }
      if (e.key === 'Escape' && picked.value.size) { e.preventDefault(); clearPicked(); return; }
      if (e.key === 'Delete' && !mod && !e.altKey) {
        if (!picked.value.size && k) picked.value.add(k);
        if (picked.value.size) { e.preventDefault(); void removePicked(); }
        return;
      }
      if (e.key === 'F2' && k) {
        const it = itemOf(k); if (!it) return;
        e.preventDefault();
        if (it.kind === 'doc' && canRename(it.doc)) dlg.value = { type: 'name', mode: 'docrename', doc: it.doc };
        else if (it.kind === 'folder' && it.folder.perms.includes('manage')) dlg.value = { type: 'name', mode: 'rename', folder: it.folder };
        return;
      }
      if ((e.key === 'Backspace' && !mod && !e.altKey && t.tagName !== 'INPUT') || (e.altKey && e.key === 'ArrowUp')) {
        if (crumbList.value.length > 1) { e.preventDefault(); go(crumbList.value[crumbList.value.length - 2].loc); }
        return;
      }
      if (e.key === ' ' && k && t === row) { e.preventDefault(); e.shiftKey ? pickRange(k, true) : (picked.value.has(k) ? picked.value.delete(k) : picked.value.add(k), anchor = k); return; }
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.altKey) {
        const els = rowEls(); if (!els.length) return;
        e.preventDefault();
        const i = row ? els.indexOf(row) : -1;
        const next = els[Math.max(0, Math.min(els.length - 1, i < 0 ? 0 : i + (e.key === 'ArrowDown' ? 1 : -1)))];
        next.focus(); next.scrollIntoView?.({ block: 'nearest' });
        const nk = next.dataset.key;
        if (e.shiftKey) { if (!anchor) anchor = k || nk; pickRange(nk, false); }
        else if (!mod) { picked.value.clear(); picked.value.add(nk); anchor = nk; }
        syncSelectedDoc(nk);
      }
    }
    // ── 우클릭 메뉴(2026-12-15 사용자 지시) ── 줄 = 그 항목(이미 고른 줄이면 고른 것 전체), 빈 자리 = 이 자리(새 폴더·올리기…). Shift+F10·메뉴 키도.
    // 메뉴 항목은 줄 끝 단추·고른 항목 막대와 같은 함수를 부른다(권한 판정도 같게)
    const ctx = ref(null); const ctxEl = ref(null); const uploadInput = ref(null);
    let ctxBack = null;   // 닫은 뒤 초점을 돌려줄 요소
    const docHref = (d) => new URL('#/doc/' + encodeURIComponent(d.id), location.href).href;
    function oneItems(it) {
      if (it.kind === 'doc') {
        const d = it.doc;
        return [
          { id: 'open', label: '열기', key: 'Enter', icon: 'file', run: () => open(d) },
          { id: 'open-tab', label: '새 탭에서 열기', icon: 'file', run: () => window.open(docHref(d), '_blank', 'noopener') },
          { id: 'download', label: '다운로드', icon: 'download', disabled: !!downloading.value, run: () => downloadItems([it]) },
          { sep: true },
          { id: 'rename', label: '이름 바꾸기', key: 'F2', icon: 'edit', disabled: !canRename(d), run: () => { dlg.value = { type: 'name', mode: 'docrename', doc: d }; } },
          { id: 'move', label: '옮기기…', icon: 'move', disabled: !it.canMove, run: () => { dlg.value = { type: 'move', item: it }; } },
          { id: 'access', label: '권한…', icon: 'people', disabled: !has(d, 'manage'), run: () => { dlg.value = { type: 'access', target: docTarget(d) }; } },
          ...(lib.value?.local?.canLink && has(d, 'manage') ? [{ id: 'review', label: '함께 검토…', icon: 'send', run: () => { dlg.value = { type: 'review', doc: d }; } }] : []),
          { sep: true },
          { id: 'delete', label: '삭제', key: 'Delete', icon: 'trash', danger: true, disabled: !it.canDelete, run: () => remove(d) },
        ];
      }
      const f = it.folder; const root = !!(f.local && f.local.root); const manage = f.perms.includes('manage');
      return [
        { id: 'open', label: '열기', key: 'Enter', icon: 'folder', run: () => go(folderLoc(f)) },
        { id: 'download', label: '다운로드', icon: 'download', disabled: !!downloading.value, tip: '하위 폴더의 문서까지 ZIP 하나로 받습니다', run: () => downloadItems([it]) },
        { sep: true },
        { id: 'rename', label: '이름 바꾸기', key: 'F2', icon: 'edit', disabled: !manage, run: () => { dlg.value = { type: 'name', mode: 'rename', folder: f }; } },
        { id: 'move', label: '옮기기…', icon: 'move', disabled: !it.canMove, run: () => { dlg.value = { type: 'move', item: it }; } },
        { id: 'access', label: '권한…', icon: 'people', disabled: !manage, run: () => { dlg.value = { type: 'access', target: folderTarget(f) }; } },
        { sep: true },
        root
          ? { id: 'unlink', label: '연결 끊기', icon: 'x', disabled: !lib.value?.local?.canLink, tip: 'PC 의 파일은 그대로 남습니다', run: () => unlinkFolder(f) }
          : { id: 'delete', label: '삭제', key: 'Delete', icon: 'trash', danger: true, disabled: !it.canDelete, tip: '안에 문서·폴더가 있으면 한 번 더 묻고 함께 지웁니다', run: () => removeFolder(f) },
      ];
    }
    function manyItems() {
      const n = pickedItems.value.length;
      return [
        { head: `${n}개 선택` },
        { id: 'download', label: `다운로드 (${n}개)`, icon: 'download', disabled: !!downloading.value, tip: 'ZIP 하나로 받습니다', run: () => downloadItems(pickedItems.value) },
        { id: 'move', label: `옮기기… (${movableItems.value.length}개)`, icon: 'move', disabled: !movableItems.value.length, tip: skipTip(movableItems.value).trim(), run: movePicked },
        { id: 'delete', label: `삭제 (${deletableItems.value.length}개)`, key: 'Delete', icon: 'trash', danger: true, disabled: !deletableItems.value.length || !!deleting.value, tip: skipTip(deletableItems.value).trim(), run: removePicked },
        { sep: true },
        { id: 'pick-all', label: '모두 고르기', key: 'Ctrl+A', icon: 'check', disabled: allPicked.value, run: () => pickAll(true) },
        { id: 'clear', label: '선택 해제', key: 'Esc', icon: 'x', run: clearPicked },
      ];
    }
    function bgItems() {
      const w = can('write');
      const up = crumbList.value.length > 1 ? crumbList.value[crumbList.value.length - 2] : null;
      return [
        { id: 'new-folder', label: '새 폴더', icon: 'folder', disabled: !w, run: () => { dlg.value = { type: 'name', mode: 'new' }; } },
        { id: 'new-doc', label: '새 문서로 시작', icon: 'edit', disabled: !w, run: () => { dlg.value = newDocDlg(); } },
        { id: 'upload', label: officeNow.kinds && officeNow.enabled ? '파일 올리기…' : 'HWPX 올리기…', icon: 'plus', disabled: !w || !!uploading.value, run: () => uploadInput.value?.click() },
        { sep: true },
        { id: 'pick-all', label: '모두 고르기', key: 'Ctrl+A', icon: 'check', disabled: !rowKeys.value.length || allPicked.value, run: () => pickAll(true) },
        ...(up ? [{ id: 'up', label: '위 폴더로', key: 'Backspace', icon: 'undo', run: () => go(up.loc) }] : []),
        { id: 'reload', label: '새로 고침', icon: 'reopen', run: () => load({ quiet: true }) },
      ];
    }
    function openCtx(x, y, items, label, back) {
      ctxBack = back || document.activeElement;
      ctx.value = { x, y, items, label };
      nextTick(() => {
        const el = ctxEl.value; if (!el) return;
        // 창 밖으로 나가지 않게(오른쪽·아래가 모자라면 왼쪽·위로)
        const r = el.getBoundingClientRect(); const vw = window.innerWidth; const vh = window.innerHeight;
        const nx = x + r.width > vw - 4 ? Math.max(4, vw - r.width - 4) : x;
        const ny = y + r.height > vh - 4 ? Math.max(4, Math.min(y - r.height, vh - r.height - 4)) : y;
        if (nx !== x || ny !== y) ctx.value = { ...ctx.value, x: nx, y: ny };
        el.querySelector('.lib-ctx-item:not(:disabled)')?.focus();
      });
    }
    function closeCtx(refocus = false) {
      if (!ctx.value) return;
      ctx.value = null;
      if (refocus && ctxBack?.isConnected) ctxBack.focus?.({ preventScroll: true });
      ctxBack = null;
    }
    // 줄 우클릭: 고르지 않은 줄이면 그 줄만 고르고(탐색기처럼), 고른 줄이면 고른 것 그대로
    function onRowMenu(e, k, rowEl = null) {
      if (e) { if (e.target.closest?.('input, a[href]:not(.doc-link)')) return; e.preventDefault(); e.stopPropagation(); }
      if (!picked.value.has(k)) { picked.value.clear(); picked.value.add(k); anchor = k; }
      syncSelectedDoc(k);
      const row = rowEl || e?.currentTarget;
      let x = e?.clientX; let y = e?.clientY;
      if (!e || (!x && !y)) { const r = row.getBoundingClientRect(); x = r.left + 40; y = r.bottom - 4; }
      const items = pickedItems.value.length > 1 ? manyItems() : (() => { const it = itemOf(k); return it ? oneItems(it) : []; })();
      if (items.length) openCtx(x, y, items, pickedItems.value.length > 1 ? `${pickedItems.value.length}개 선택` : (itemOf(k)?.name || ''), row);
    }
    // 빈 자리 우클릭(줄 밖·머리): 이 자리 메뉴 — 고른 것은 풀지 않는다
    function onWrapMenu(e) {
      if (e.target.closest?.('tr[data-key], input, select, textarea')) return;
      e.preventDefault();
      openCtx(e.clientX, e.clientY, bgItems(), '이 자리', e.currentTarget);
    }
    function ctxRun(m) {
      if (m.disabled) return;
      closeCtx(!['open', 'open-tab', 'up', 'reload'].includes(m.id));
      try { const r = m.run(); if (r?.catch) r.catch((err) => toastError(err)); } catch (err) { toastError(err); }
    }
    function ctxKey(e) {
      const items = [...(ctxEl.value?.querySelectorAll('.lib-ctx-item:not(:disabled)') || [])];
      const i = items.indexOf(document.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeCtx(true); return; }
      if (e.key === 'Tab') { e.preventDefault(); closeCtx(true); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); const n = items.length; if (n) items[(i + (e.key === 'ArrowDown' ? 1 : -1) + n) % n].focus(); return; }
      if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); items[e.key === 'Home' ? 0 : items.length - 1]?.focus(); return; }
      e.stopPropagation();   // 메뉴 안 키가 목록 단축키(Delete·F2…)로 새지 않게
    }
    // 바깥을 누르거나 스크롤·창 크기·창 떠남이면 닫는다
    const ctxAway = (e) => { if (ctxEl.value && !ctxEl.value.contains(e.target)) closeCtx(false); };
    const ctxGone = () => closeCtx(false);
    watch(ctx, (v, old) => {
      if (!!v === !!old) return;
      const on = v ? 'addEventListener' : 'removeEventListener';
      window[on]('pointerdown', ctxAway, true); window[on]('scroll', ctxGone, true); window[on]('resize', ctxGone); window[on]('blur', ctxGone);
    });
    onBeforeUnmount(() => closeCtx(false));
    watch([cur, query], () => closeCtx(false));
    const folderTip = (f) => {
      const t = folderUpdated.value.get(f.id);
      const by = [f.createdBy ? `만든 사람 ${f.createdBy}` : '', f.createdAt ? `만든 때 ${fmt(f.createdAt)}` : ''].filter(Boolean).join(' · ');
      return [t ? `폴더 안 문서의 마지막 수정 ${fmt(t)}` : '안에 문서가 없습니다', by].filter(Boolean).join('\n');
    };
    // ── 끌어 놓기 ── ① 목록의 문서·폴더를 폴더 줄·위치 줄에 놓으면 옮기기(고른 것 전체를 함께) ② PC 의 파일을 목록에 놓으면 올리기(폴더 줄에 놓으면 그 폴더에)
    const DRAG_TYPE = 'application/x-hwpx-cowork-lib';
    let dragging = null;   // 끌고 있는 항목들(이 창 안에서만)
    const dropKey = ref(''); const fileDrop = ref(false);
    const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
    function dragStart(e, k) {
      if (!picked.value.has(k)) { picked.value.clear(); picked.value.add(k); anchor = k; syncSelectedDoc(k); }
      dragging = pickedItems.value.filter((it) => it.canMove);
      if (!dragging.length) { e.preventDefault(); dragging = null; return; }
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData(DRAG_TYPE, dragging.map((it) => it.kind + ':' + it.id).join('\n'));
      e.dataTransfer.setData('text/plain', dragging.map((it) => it.name).join('\n'));
    }
    function dragEnd() { dragging = null; dropKey.value = ''; fileDrop.value = false; }
    // 놓을 수 있는 자리: 끄는 항목 모두가 갈 수 있는 자리(옮기기 창과 같은 판정) · 파일이면 그 자리에 쓰기 권한
    const dropOk = (e, loc) => {
      if (dragging) return dragging.every((it) => !(it.kind === 'folder' && loc.folderId === it.id) && itemTargets(lib.value, me, it).some((t) => sameLocKey(t.loc, loc))) && !dragging.every((it) => sameLocKey(it.loc, loc));
      return hasFiles(e) && permsAt(lib.value, loc, me).includes('write');
    };
    const sameLocKey = (a, b) => locKey(a) === locKey(b);
    function dragOver(e, key, loc) {
      if (!dropOk(e, loc)) return;
      e.preventDefault(); e.stopPropagation();
      e.dataTransfer.dropEffect = dragging ? 'move' : 'copy';
      dropKey.value = key; fileDrop.value = false;
    }
    function dragLeave(key) { if (dropKey.value === key) dropKey.value = ''; }
    async function dropOn(e, loc) {
      if (!dropOk(e, loc)) return;
      e.preventDefault(); e.stopPropagation();
      dropKey.value = ''; fileDrop.value = false;
      if (!dragging) { await uploadFiles([...(e.dataTransfer.files || [])], loc); return; }
      const items = dragging; dragging = null;
      const fails = []; let moved = 0;
      for (const it of items) {
        if (sameLocKey(it.loc, loc)) continue;
        try { await moveItem(it, loc); moved++; } catch (err) { fails.push(`${it.name}: ${err.message || err}`); }
      }
      if (moved) { toast(moved > 1 ? `${moved}개 옮겼습니다` : '옮겼습니다'); clearPicked(); }
      if (fails.length) toast(`옮기지 못했습니다 — ${fails.slice(0, 3).join(', ')}${fails.length > 3 ? ' …' : ''}`, { kind: 'warn', ms: 8000 });
      await load({ quiet: true });
    }
    // 목록 전체 = PC 파일을 지금 자리에 올리기(쓰기 권한이 있을 때)
    function wrapDragOver(e) {
      if (dragging || !hasFiles(e) || !can('write') || uploading.value) return;
      e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; fileDrop.value = !dropKey.value;
    }
    function wrapDragLeave(e) { if (!e.currentTarget.contains(e.relatedTarget)) fileDrop.value = false; }
    async function wrapDrop(e) {
      if (dragging || !hasFiles(e) || !can('write')) return;
      e.preventDefault(); fileDrop.value = false;
      await uploadFiles([...(e.dataTransfer.files || [])]);
    }
    function open(d) { emit('open', d); }
    function openLink(event, doc) {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      open(doc);
    }
    function logout() { emit('logout'); }
    async function beginNewDocument() {
      if (!loaded.value) await load();
      if (!can('write')) { toast('현재 위치에 새 문서를 만들 권한이 없습니다.', { kind: 'warn' }); return; }
      showDocuments();
      dlg.value = newDocDlg();
    }
    expose({ beginNewDocument, showDocuments, isShowingDocuments: computed(() => section.value === 'library'), refresh: () => load({ quiet: true }) });
    // 다른 사람이 올리거나 고친 문서가 보이게: 창으로 돌아올 때(focus·다시 보임)와 창이 보이는 동안 30초마다 다시 읽는다
    const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';
    const onFocus = () => load({ quiet: true });
    const onVisible = () => { if (visible()) load({ quiet: true }); };
    let poll = null;
    onMounted(() => {
      load();
      addEventListener('focus', onFocus);
      addEventListener('hwpx:library', onFocus);   // 웹판: 목록이 바뀌었다는 알림(deploy/github-pages/browser/start.js)
      document.addEventListener('visibilitychange', onVisible);
      poll = setInterval(() => { if (visible()) load({ quiet: true }); }, DOCLIST_POLL_MS);
    });
    onBeforeUnmount(() => {
      removeEventListener('focus', onFocus);
      removeEventListener('hwpx:library', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(poll); poll = null;
    });
    // AI 연결(2026-11-13 운영 결정 — util.js 'AI 연결 차례'): ① 내 PC 의 구독 AI(기본) ② ChatGPT 앱 연결(선택) ③ 내 AI 키(선택·사용료 별도).
    // 체험 계정·관리자가 공유한 키만 따로 한 줄(personalLine). 중앙 공용 서버 AI 는 배포 전이라 켜짐·꺼짐을 보이지 않는다
    const personalLine = computed(() => { const p = state.me?.personalAi; const n = personalEnvName(p); if (p?.method === 'mcp-events') return p.active ? '튜토리얼 AI 요청은 관리자 ChatGPT가 처리합니다' : '관리자 ChatGPT의 이벤트 구독을 기다리고 있습니다'; if (p?.apiOnly) return p.active ? '체험 AI 요청은 관리자가 공유한 API로만 처리합니다' : '체험용 관리자 API 연결이 필요합니다'; if (n && p?.shared) return `내 AI 요청은 관리자가 공유한 ${n}로 처리합니다`; return ''; });
    const keyLine = computed(() => { const p = state.me?.personalAi; const n = personalEnvName(p); return n && !p?.shared && !p?.apiOnly ? `${n} 등록됨` : ''; });
    const WAY_TIPS = {
      // 2026-11-17: 실행기 bat 을 지웠다(사용자 결정) — Windows 앱 [AI → 실행기 관리…] 또는 명령줄 npm run worker
      subscription: 'Codex(먼저 codex login)·Claude Code(먼저 claude auth login) 실행기를 켜 둡니다. Windows 앱은 [AI → 실행기 관리…]에서 켭니다.\n명령으로 실행하려면 npm run worker -- --provider codex 또는 --provider claude-code. 실행기를 켜 두는 동안 기존 대기 요청과 새 요청을 자동 처리합니다.\nCodex CLI·IDE 확장에 MCP를 직접 등록한 대화는 대기열 처리를 지시해야 합니다. Claude Code 채널은 start-agent.bat에서 선택할 수 있습니다. 사용량은 각 구독의 사용 한도에서 차감됩니다',
      app: 'ChatGPT 앱의 사용자 지정 MCP에 이 주소를 넣고 OAuth로 연결합니다. 대화창에서 "대기열을 처리해 줘"라고 하면 쌓인 요청을 처리합니다(대화를 보낼 때만 처리)',
      key: '아래 \'내 AI 키\'에 API 키를 등록하면 서버가 내 키로 바로 처리합니다. 키 사용료가 따로 듭니다',
    };
    // AI 설정에 들어갈 때와 'AI 연결'을 펼칠 때 내 연결 상태를 다시 읽는다.
    const conn = ref(null);
    async function loadConn() { try { conn.value = await api('/api/automation/status'); } catch { conn.value = null; } }
    const onConnToggle = (e) => { if (e.target.open) loadConn(); };
    const connSummary = computed(() => {
      const st = conn.value; const a = st?.automatic;
      if (!a) return '';
      if (st.apiOnly) return a.available ? '● 연결됨' : '○ 연결 대기';
      if (a.method === 'mcp-events') return a.available ? '● 관리자 ChatGPT가 처리' : '○ 관리자 ChatGPT 연결 대기';
      if (a.method === 'channel') { const p = st.channels?.primary; return `● ${agentEnvName(p?.agent, p?.client) || '연결된 AI'}`; }
      if (a.method === 'personal') { const n = personalEnvName({ ...st.personalAi, active: true }); return `● ${n && n !== '내 AI 키' ? `${n} (내 키)` : '내 AI 키'}`; }
      if (a.available) return '● 자동 처리';   // 2026-12-07: 뜻 없던 '● AI' 대신 — 새 요청을 AI가 자동으로 처리한다(connTip 에 자세히)
      return '○ 연결 안 됨 · 기본은 내 PC의 Codex·Claude Code';
    });
    const connTip = computed(() => { const st = conn.value; const a = st?.automatic; if (!a) return ''; return a.method == null && !st.apiOnly ? NO_AI_TIP : a.message || ''; });
    const folderLoc = (f) => ({ space: f.space, owner: f.space === 'private' ? f.owner : null, folderId: f.id });
    // 문서함 위 표시(2026-12-02 0.7.1 사용자 지시): 혼자 쓰기(개인용 설치 — /api/config personal, 브라우저 개인판 browserPersonal)면
    // '이름 · 역할'(owner · 관리자) 대신 '혼자 쓰기'와 설명 글. 메뉴 [사용 방식]은 Windows 앱에만 있어 앱일 때만 그 안내를 붙인다.
    // personal 칸을 모르는 옛 서버·여럿이 쓰는 서버는 예전 표시 그대로
    const soloTip = computed(() => {
      if (state.config?.personal !== true && !state.config?.browserPersonal && !me.browserPersonal) return '';
      return window.hwpxDesktopEnvironment ? '혼자 쓰기 — 이 PC에서 나만 쓰는 중입니다 (메뉴 [사용 방식]에서 바꿀 수 있습니다)' : '혼자 쓰기 — 이 기기에서 나만 쓰는 중입니다';
    });
    return {
      lib, loaded, cur, query, dlg, section, showDocuments, sideW, saveSideW, SIDE_W: LIB_SIDE_W, selectedDoc, me, soloTip, config: state.config, urls, portless: !!window.hwpxDesktopEnvironment?.portless, personalLine, keyLine, WAY_TIPS, connSummary, connTip, onConnToggle, crumbList, subfolders, shownDocs, curAccess, placeNote,
      sort, sortField, sortArrow, sortBy, ariaSort, SORTS,
      go, goLibrary, can, has, badge, placeOf, locOfDoc, parentOf, folderLoc, folderTarget, docTarget, upload, uploading, pdfAccept, hwpOpen: computed(() => hwpAllowed(state)), saveName, nameDlg, canRename, removeFolder, remove, open, openLink, logout, load, driveImported,
      localChanged, linkTip, reviewTip, unlinkFolder, localTip, localLabel,
      rowKeys, isPicked, pickedItems, movableItems, deletableItems, allPicked, somePicked, pickAll, clearPicked, rowClick, checkClick, onListKey, removePicked, movePicked, deleting, downloading, downloadItems, skipTip, canMove, folderItem, docItem,
      dropKey, fileDrop, dragStart, dragEnd, dragOver, dragLeave, dropOn, wrapDragOver, wrapDragLeave, wrapDrop,
      ctx, ctxEl, uploadInput, onRowMenu, onWrapMenu, ctxRun, ctxKey, folderUpdated, folderTip,
      fmt, fmtShort, roleLabel, ICON, officeAccept,
      officeNow, uploadKindsText, newKinds, newDocDlg, createDoc, fileIcon, docKind,
    };
  },
};
/** '제목' + 을/를 */
const josaQuoted = (t) => josa(`'${t}'`, '을/를');

// ───────── 문서 화면(v0.3): 상단 막대 + 편집기 + 검토 레일 + 패널 ─────────

/** 패널 탭(§5.1): 검토 · 변경 요청 · AI 작업 · 변경 추적 · 첨부 · 이력 — panels.js 의 PANEL_TABS */
const TAB_DEFS = PANEL_TABS.map((t) => ({ id: t.id, label: t.label, comp: markRaw(t.comp) }));

/**
 * 셸의 답글·의견 작은 창: 메모 답글(§3.6) · 남의 수정 중에 의견(변경 요청 스레드, §3.3).
 * 쓰던 글은 창 모델(s.reply.text)에 둔다 — 보내기가 실패해도(변경 요청이 없어짐 등) 창과 글이 그대로 남는다.
 */
const QuickReply = {
  components: { FloatWin, MemoEditor },
  props: { model: Object },
  emits: ['close'],
  template: `<FloatWin :anchor="model.anchor" :width="360" :title="title" cls="popover quickreply" @close="$emit('close')">
    <div class="cmp-target" v-if="model.quote"><span class="ref" v-if="model.ref" :title="d?.placeWords ? d.placeWords(model.ref) : model.ref">{{ refName(d, model.ref) }}</span> <span class="quote">「{{ clip(model.quote, 70) }}」</span></div>
    <MemoEditor v-model="text" :placeholder="placeholder" :ok-label="okLabel" :ask-label="askLabel" :ask-tip="ASK_AI_TIP" :busy="busy" :rows="3" @save="save" @ask="ask" @cancel="$emit('close')"/>
  </FloatWin>`,
  setup(props, { emit }) {
    const d = inject('doc'); const busy = ref(false); const m = props.model;
    const text = computed({ get: () => m.text ?? '', set: (v) => { m.text = v; } });
    const title = m.kind === 'memo' ? '메모에 답글' : `변경 요청 #${m.cid}에 의견`;
    const placeholder = m.kind === 'memo' ? '답글을 적으세요 — 한글에서도 메모 안 답글로 보입니다' : '이 수정에 대한 의견을 적으세요';
    const okLabel = m.kind === 'memo' ? '답글 달기' : '의견 달기';
    // 메모 답글이고 AI 메모(의견·작업 기록·AI 제안)면 [AI에게 요청] — 같은 글을 답글로 남기고 그 AI 작업으로 이어 맡긴다
    const askLabel = computed(() => (m.kind === 'memo' ? askAiLabel(d, d.memo(m.memoId)) : ''));
    async function ask(t) {
      if (busy.value) return;
      busy.value = true;
      try { await d.askAiFromMemo(m.memoId, t); m.text = ''; emit('close'); }
      catch (e) { toastError(e, 'AI에게 보내지 못했습니다(쓴 글은 창에 남아 있습니다): '); } finally { busy.value = false; }
    }
    async function save(t) {
      if (busy.value) return;   // Ctrl+Enter 두 번 → 한 번만
      busy.value = true;
      try {
        if (m.kind === 'memo') await d.replyMemo(m.memoId, t);
        else { await draftComment(t); toast(`변경 요청 #${m.cid}에 의견을 달았습니다`); }
        m.text = '';   // 보냈다 — 닫을 때 '쓰다 만 글'로 남기지 않는다(store closeWindow)
        emit('close');
      } catch (e) { toastError(e, m.kind === 'memo' ? '답글을 달지 못했습니다(쓴 글은 창에 남아 있습니다): ' : '의견을 달지 못했습니다(쓴 글은 창에 남아 있습니다): '); } finally { busy.value = false; }
    }
    /** 덩어리 없이 그 문단(자리·인용)에 다는 변경 요청 전체 의견 */
    const general = (t) => d.addThread(m.cid, { ...(m.ref ? { ref: m.ref } : {}), ...(m.quote ? { quote: m.quote } : {}), text: t });
    /**
     * 남의 수정 중 덩어리에 의견 — 보내기 직전에 그 덩어리의 지금 hid 로(crs.js addHunkThread: 덩어리 열쇠 = 종류 + 기준 자리로 찾고,
     * NO_HUNK 면 변경 요청을 다시 읽어 한 번 더). 그래도 서버가 NO_HUNK(창을 연 뒤 작성자가 그 문단 수정을 거둠 등)로 답하면
     * 그 문단의 전체 의견({ ref, quote })으로 한 번 더 보낸다 — 실패로 끝내지 않고 쓴 글을 잃지 않게
     */
    async function draftComment(t) {
      try {
        if (m.hkey && m.hunk) return await addHunkThread(d, m.cid, m.hkey, m.hunk, t);
        if (m.hid) return await addThreadByHid(d, m.cid, m.hid, t, { ref: m.ref || null, quote: m.quote || '' });
        return await general(t);
      } catch (e) {
        if (e?.code !== 'NO_HUNK') throw e;
        return general(t);
      }
    }
    return { d, refName, title, placeholder, okLabel, askLabel, ASK_AI_TIP, busy, text, save, ask, clip };
  },
};

const DocView = {
  props: { id: String, active: Boolean },
  emits: ['state', 'unavailable', 'restore'],
  components: { FloatWin, Composer, EditPopover, QuickReply, ReviewRail, SettingsDialog, InlineConfirm, MotionPicker, AgencyMacroMenu, NewDocStyleDialog, FormatBundleStrip },
  template: `<div ref="rootEl" class="docview v3" :class="{ 'view-simple': s.view !== 'detail', 'view-detail': s.view === 'detail', 'doc-live': realtime, stacked, 'panel-min': stacked && panel.min, 'panel-folded': folded, 'panel-peek': folded && !!peek, 'fold-hint': foldHint, resizing }" :style="panelVars" data-view="v3" :data-mode="ed?.mode || ''">
    <Teleport v-if="active && canRename && titleEdit !== null" :to="titleSlot">
      <input ref="titleInp" class="office-tab-title-input" data-testid="doc-title-input" aria-label="문서 제목"
        title="Enter로 저장 · Esc로 취소" v-model="titleEdit" maxlength="100" :readonly="titleBusy"
        @keydown.stop="onTitleKey" @blur="saveTitle(false)"/>
    </Teleport>
    <Teleport to="#office-document-controls">
      <div v-if="active" ref="moreEl" class="office-document-tools" :data-doc-id="s.id" @keydown.esc.stop.prevent="closeMore(true)" @focusout="onMoreFocusOut">
        <button v-if="liveToggle" type="button" class="office-live-switch" :class="{ on: liveOn }" role="switch" :aria-checked="liveOn ? 'true' : 'false'"
          aria-label="실시간 저장" data-testid="live-save-toggle" :title="liveSwitchTip" @click="toggleLiveSave">
          <span class="office-live-track" aria-hidden="true"><span class="office-live-knob"></span></span>
        </button>
        <button ref="statusTrigger" type="button" class="office-save-status" :class="[compactStatus.cls, compactStatus.extra, { 'with-switch': liveToggle }]" data-testid="draft-chip"
          :aria-expanded="moreOpen === 'status'" aria-controls="office-save-details" :aria-label="'저장 상태: ' + compactStatus.label"
          :title="[chip.text, chip.tip].filter(Boolean).join(' · ')" @click="toggleMore('status')">
          <span v-if="!liveToggle || !['saved', 'paused'].includes(compactStatus.cls)" class="office-status-mark" aria-hidden="true">{{ compactStatus.mark }}</span><span class="office-status-caption toolbar-label">{{ compactStatus.label }}</span>
        </button>
        <button type="button" class="office-direct-export" data-testid="save-hangul" :disabled="saving || !s.info" :title="saveTip" @click="saveHangul">
          <span v-if="saving" class="spin dark" aria-hidden="true"></span><span v-else aria-hidden="true">↓</span><span class="toolbar-label">한글로 저장</span>
        </button>
        <button v-if="s.canConfigure" ref="optionsTrigger" type="button" class="office-document-options" data-testid="doc-settings"
          aria-label="문서 옵션" aria-haspopup="dialog" :aria-expanded="s.settingsOpen" title="문서 옵션 열기" @click="openOptions">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M3 7h8m6 0h4M3 17h3m6 0h9"/><circle cx="14" cy="7" r="3"/><circle cx="9" cy="17" r="3"/></svg><span class="office-work-label toolbar-label">문서 옵션</span>
        </button>
        <button ref="actionTrigger" type="button" class="office-document-menu" data-testid="bar-more-toggle" aria-label="문서 작업" title="문서 작업"
          :aria-expanded="moreOpen === 'actions'" aria-controls="office-document-actions" @click="toggleMore('actions')">
          <span class="ic" aria-hidden="true" v-html="ICON.more"></span><span class="office-work-label toolbar-label">문서 작업</span>
        </button>
        <section v-if="moreOpen === 'status'" id="office-save-details" ref="popoverEl" class="office-popover" aria-labelledby="office-save-heading" tabindex="-1" data-testid="office-save-details">
          <h2 id="office-save-heading">저장 상태</h2>
          <div class="office-save-summary">
            <b>{{ chip.text }}</b>
            <p v-if="chip.tip">{{ chip.tip }}</p>
            <span v-if="s.info?.local" data-testid="pc-pill" :title="localTip(s.info.local)">{{ localLabel(s.info.local) }}</span>
            <button v-if="verLabel" type="button" data-testid="version-pill" :title="verTitle" @click="s.tab = 'history'; closeMore(true)">{{ verLabel }} · 버전 이력</button>
          </div>
          <div v-if="liveToggle" class="office-popover-actions" data-testid="live-save-row">
            <button type="button" data-testid="live-save-toggle-menu" :aria-pressed="liveOn ? 'true' : 'false'" :title="liveSwitchTip" @click="toggleLiveSave">{{ liveOn ? '실시간 저장 끄기' : '실시간 저장 켜기' }}</button>
          </div>
          <div v-if="chip.retry || chip.keep || chip.carry" class="office-popover-actions">
            <button v-if="chip.retry" type="button" data-testid="chip-retry" :title="chip.reopen || (s.draft.stale && !liveMode) ? '서버의 지금 문서를 다시 엽니다(여기서 친 저장 안 된 글은 버림)' : '다시 저장합니다'" @click="retrySave">{{ chip.reopen || (s.draft.stale && !liveMode) ? '다시 열기' : '저장 재시도' }}</button>
            <button v-if="chip.keep" type="button" data-testid="chip-keep" title="서버의 내 수정본을 이 창의 글로 덮어씁니다" @click="keepMine">이 글로 저장</button>
            <button v-if="chip.carry" type="button" data-testid="chip-carry" :disabled="carrying" title="서버의 지금 수정본 위에 이 창에서 고친 문단을 넣습니다" @click="carryMine">내 글 옮기기</button>
          </div>
          <div v-if="!liveDoc && behind" class="office-popover-group" data-testid="behind-chip" :title="behindTip">
            <b>새 버전 있음</b><button type="button" :disabled="rebasing" @click="rebase"><span v-if="rebasing" class="spin dark"></span>최신으로 맞추기</button>
          </div>
          <p v-if="!liveDoc && s.draft.unsupported?.length" class="office-warn" :title="unsupportedTip">반영 불가 {{ s.draft.unsupported.length }}건</p>
          <div v-if="recoveryFiles.length" class="office-popover-group" aria-label="저장 접수본">
            <button v-for="copy in recoveryFiles" :key="copy.key" type="button" :title="copy.message"
              @click="d.download(d.base+'/departure-saves/'+copy.key+'/file', (s.info?.title || '문서')+'_접수본.hwpx')">저장 접수본 복구 · {{ new Date(copy.time).toLocaleTimeString('ko-KR') }}</button>
          </div>
        </section>
        <section v-else-if="moreOpen === 'macros'" id="agency-macros" ref="popoverEl" class="office-popover agency-ribbon-popover" :style="macroPlace" data-testid="agency-macros" aria-labelledby="agency-macro-title" tabindex="-1">
          <AgencyMacroMenu :automation="documentAutomation" :writable="!!ed?.ready && !s.readOnly" @learn="learnMacro" @learn-skill="learnAgencySkill" @applied="closeMore()"/>
        </section>
        <section v-else-if="moreOpen === 'actions'" id="office-document-actions" ref="popoverEl" class="office-popover" aria-labelledby="office-work-heading" tabindex="-1" data-testid="office-document-actions">
          <h2 id="office-work-heading">문서 작업</h2>
          <div class="office-popover-group">
            <button type="button" class="office-dup-save" data-testid="more-save-hangul" :disabled="saving || !s.info" :title="saveTip" @click="saveHangul(); closeMore(true)">
              <span v-if="saving" class="spin dark" aria-hidden="true"></span>한글로 저장</button>
            <button v-if="canRename" type="button" data-testid="office-rename-document" @click="editTitle">문서 이름 바꾸기</button>
            <button v-if="s.canConfigure" type="button" class="office-dup-options" data-testid="more-doc-settings" aria-haspopup="dialog" @click="openOptions">문서 옵션</button>
            <button v-if="newDocStyleOn() && s.info" type="button" data-testid="more-new-doc-style" aria-haspopup="dialog" title="이 문서의 스타일 목록을 새 문서의 기본으로 씁니다" @click="closeMore(); ndsOpen = true">새 문서 기본 스타일</button>
          </div>
          <div class="office-popover-group" data-testid="document-view-options" aria-labelledby="office-view-heading">
            <h3 id="office-view-heading">보기</h3>
            <button type="button" :aria-pressed="tools" :disabled="!ed?.ready" data-testid="toggle-editor-tools" @click="toggleTools">편집 메뉴 및 서식 막대</button>
            <button v-if="mobileEnvironment" type="button" :disabled="!ed?.ready" data-testid="mobile-options" title="편집기 환경 설정 — 모바일 터치 민감도·글꼴·파일" @click="closeMore(); openMobileOptions()">편집기 환경 설정</button>
            <button type="button" :aria-pressed="documentView.paragraph" :disabled="!ed?.ready" data-testid="show-paragraph-marks" @click="toggleDocumentView('view:para-mark')">문단 부호 보기<kbd>Ctrl+G,T</kbd></button>
            <button type="button" :aria-pressed="documentView.controls" :disabled="!ed?.ready" data-testid="show-control-codes" @click="toggleDocumentView('view:ctrl-mark')">조판 부호 보기<kbd>Ctrl+G,C</kbd></button>
            <button type="button" :aria-pressed="memosOn" data-testid="show-memos" @click="toggleMemos">문서 옆 메모 보기</button>
            <button type="button" :disabled="!movedMemos" data-testid="memo-pos-reset" @click="resetMemoPos">메모 제자리로</button>
            <div class="office-view-mode-row">
              <span id="office-view-mode-label" class="office-view-mode-label" title="AI 작업 카드와 문서 옆 메모를 간단히(요약) 또는 자세히(제안 내용까지) 보입니다">검토 표시</span>
              <div class="office-view-modes" role="group" aria-labelledby="office-view-mode-label" data-testid="view-toggle">
                <button v-for="v in ['simple', 'detail']" :key="v" type="button" :data-view="v" :aria-pressed="s.view === v" @click="d.setView(v)">{{ VIEW_LABEL[v] }}</button>
              </div>
            </div>
          </div>
          <div class="office-popover-group" aria-labelledby="office-review-heading">
            <h3 id="office-review-heading">검토와 공동 작업</h3>
            <template v-if="!liveDoc">
              <button v-if="s.myCr?.status==='draft'" type="button" data-testid="submit-cr" @click="closeMore(); openSubmit()">검토 요청</button>
              <button v-else-if="s.myCr?.status==='open'" type="button" data-testid="cr-chip" :title="crChipTip" @click="openCr(s.myCr.cid); closeMore(true)">{{ crChip }}</button>
            </template>
            <div v-if="leftover" class="office-leftover" data-testid="leftover-banner">
              <b>남은 내 수정본 · 변경 요청 #{{ leftover.cid }} · {{ leftover.n }}문단</b>
              <div v-if="!loConfirm" class="office-popover-actions">
                <button type="button" data-testid="leftover-merge" :disabled="loBusy || !s.canEdit" @click="mergeLeftover">반영</button>
                <button type="button" data-testid="leftover-close" :disabled="loBusy" @click="loConfirm = true">닫기</button>
              </div>
              <InlineConfirm v-else :message="loMsg" ok-label="닫기" danger :busy="loBusy" @ok="closeLeftover" @cancel="loConfirm = false"/>
            </div>
            <details class="office-participants" data-testid="presence">
              <summary>접속자 {{ present.length }}명</summary>
              <div class="wp-row" v-for="u in people" :key="u.name">
                <span class="wp-dot" :style="{ background: u.color }"></span><b>{{ u.name }}</b><span class="muted wp-me" v-if="u.me">(나{{ myRole ? ' · ' + myRole : '' }})</span><span class="muted" v-else-if="!u.present">(접속 안 함)</span>
                <div class="wp-what" v-if="u.editing"><button type="button" class="office-link" @click="go(u.editing); closeMore()">{{ u.editing }}</button> 입력 중 <span class="muted">「{{ clip(d.textOf(u.editing), 24) }}」</span></div>
                <div class="wp-what" v-for="c in u.crs" :key="c.cid"><button type="button" class="office-link" @click="openCr(c.cid); closeMore(true)">변경 요청 #{{ c.cid }}</button> {{ c.status === 'open' ? '검토 중' : '수정 중' }} · {{ c.hunkCount ?? (c.hunks || []).length }}문단</div>
                <div class="wp-what muted" v-if="!u.editing && !u.crs.length">고치는 곳 없음</div>
              </div>
              <p class="muted" v-if="!people.length">접속자가 없습니다</p>
            </details>
            <button v-if="!browserPersonal" type="button" data-testid="agent-pill" :title="agentTip" @click="openDocumentHelp(agentHelpHash)">AI 연결 <span class="office-item-value">{{ agentLabel }}</span></button>
          </div>
          <div class="office-popover-group">
            <button v-if="isAdmin && !browserPersonal" type="button" data-testid="admin-doc" @click="closeMore(); showAdmin()">관리자 설정</button>
            <button type="button" data-testid="help-doc" @click="openDocumentHelp('#review')">사용 설명서</button>
            <a v-if="stateMeTutorial" href="#/tutorial" data-testid="tutorial-doc-nav">튜토리얼</a>
            <span v-if="s.info?.tutorialSession" class="tutorial-temp-label">임시 연습 문서</span>
            <button v-if="tourOn && tourPaused" type="button" data-testid="tour-open" @click="closeMore(); openTour()">튜토리얼 계속하기</button>
            <button v-if="s.info?.tutorialSession" type="button" data-testid="tutorial-complete" :disabled="tutorialSaving" @click="completeTutorial">{{ tutorialSaving ? '저장 중…' : '완료하고 문서함에 저장' }}</button>
            <button v-if="s.info?.tutorialCompletedAt && nextCourse" type="button" data-testid="tutorial-next-course" :disabled="tutorialSaving" @click="startNextTutorial">다음 튜토리얼로 가기</button>
          </div>
        </section>
      </div>
    </Teleport>
    <div v-if="serverNotice" class="admin-server-notice" data-testid="server-restart-notice" role="status">{{ serverNotice }}</div>
    <div class="v3layout">
      <div class="editorarea">
        <div class="editorhost" ref="editorEl"></div>
        <!-- [hwpx-cowork] 2026-12-15 휴대폰·태블릿: '편집 메뉴 및 서식 막대'를 꺼 두면(PC 에서 끈 것 포함) 메뉴 줄이 통째로 사라져
             다시 켤 길이 [문서 작업] 안쪽뿐이었다 — 편집기 위에 늘 보이는 펼치기 단추를 둔다(사용자 지시 12-15) -->
        <button v-if="mobileEnvironment && !tools && ed?.ready" type="button" class="editor-tools-restore" data-testid="restore-editor-tools"
          aria-label="편집 메뉴 및 서식 막대 보이기" title="편집 메뉴 및 서식 막대 보이기" @click="tools = true"><span aria-hidden="true">☰</span>메뉴 펼치기</button>
        <div class="railover" v-if="railOver" data-testid="rail" :style="overStyle"><ReviewRail :col="over?.col || null"/></div>
        <div class="loadingpane muted" v-if="!ed?.ready && !ed?.previewReady && !ed?.error && !ed?.notice"><span class="spin dark"></span> {{ ed?.loading === false ? '' : '편집기를 불러오는 중…' }}</div>
        <div class="document-preview-progress" v-if="ed?.previewReady && ed?.loading && !ed?.error" role="status" aria-live="polite" data-testid="document-preview-progress"><span class="spin dark"></span><span>{{ ed.previewPageCount ? ed.previewPageCount + '쪽 · 편집 준비 중…' : '첫 ' + ed.previewPages + '쪽 미리보기 · 나머지 쪽 계산 중…' }}</span></div>
        <div class="editorlock" v-if="ed?.locked" data-testid="editor-lock" aria-live="polite"><span class="lockmsg"><span class="spin dark"></span>{{ ed.locked }}</span></div>
        <div class="banner err" v-if="ed?.error"><span>{{ ed.error }}</span><button class="small" @click="remount">다시 시도</button></div>
        <div class="banner" v-else-if="ed?.notice"><span>{{ ed.notice }}</span></div>
      </div>
      <div class="panel" ref="panelEl" :class="{ folded, peek: folded && !!peek }" data-testid="panel"
        @pointerenter="onPanelEnter" @pointerleave="onPanelLeave" @focusout="onPanelFocusOut">
        <div class="edgetabs" v-if="!stacked">
          <button class="edgetab et-ai" data-testid="edge-ai" :class="{ on: !folded || !!peek }" :aria-expanded="!folded || !!peek" :title="edgeTip"
            @click="togglePin" @pointerenter="onTabEnter" @pointerleave="onTabLeave" @dragenter="openPeek('held')"><span class="et-ic" aria-hidden="true">{{ folded ? '‹' : '›' }}</span><span class="et-label">AI 작업</span><span v-for="g in aiGlance" :key="g.ph" class="et-n" :class="'ph-' + g.ph" :data-ph="g.ph" :title="g.tip">{{ g.n }}</span></button>
          <button class="edgetab et-memo" data-testid="edge-memo" :class="{ on: memosOn }" :aria-pressed="memosOn" :title="memosOn ? '문서 옆 메모 숨기기' : '문서 옆 메모 보기'" @click="toggleMemos"><span class="et-label">메모</span></button>
        </div>
        <div class="splitter" role="separator" tabindex="0" data-testid="panel-splitter" :aria-orientation="stacked ? 'horizontal' : 'vertical'" aria-label="AI 작업 창 크기 조절"
          :aria-valuenow="stacked ? Math.round((panel.min ? 0 : panel.h) * 100) : panel.w" :title="splitTip"
          @pointerdown="startResize" @dblclick="resetPanel" @keydown="keyResize"><span class="grip" aria-hidden="true"></span></div>
        <div class="tabs" role="tablist"><button v-for="t in tabs" :key="t.id" role="tab" :data-tab="t.id" :aria-selected="curTab===t.id" :class="{active: curTab===t.id}" @click="pickTab(t.id)">{{ t.label }}<template v-if="t.glance?.length"><span v-for="g in t.glance" :key="g.ph" class="cnt" :class="'ph-' + g.ph" :data-ph="g.ph" :title="g.tip">{{ g.n }}</span></template><span v-else-if="t.count" class="cnt">{{ t.count }}</span></button></div>
        <FormatBundleStrip/>
        <div class="tabbody">
          <template v-for="t in tabs" :key="t.id"><component :is="t.comp" v-if="curTab===t.id"/></template>
        </div>
      </div>
    </div>
    <FloatWin v-if="s.composer" :key="s.composer.key" :anchor="s.composer.anchor" :width="452" :title="composerTitle" cls="composer-win" @close="d.closeWindow('composer')">
      <Composer :model="s.composer" @close="d.closeWindow('composer')"/></FloatWin>
    <EditPopover v-if="s.popover" :key="s.popover.key" :model="s.popover" @close="d.closeWindow('popover')"/>
    <QuickReply v-if="s.reply" :key="s.reply.key" :model="s.reply" @close="d.closeWindow('reply')"/>
    <SettingsDialog v-if="s.settingsOpen" :browser-personal="browserPersonal" @close="closeOptions"/>
    <NewDocStyleDialog v-if="ndsOpen && active" :doc-id="id" :doc-title="s.info?.title" @close="ndsOpen = false"/>
  </div>`,
  setup(props, { emit }) {
    const d = createDocStore(props.id, { onUnavailable: reason => emit('unavailable', props.id, reason) });
    const s = d.s;
    const rootEl = ref(null);
    const active = computed(() => props.active);
    const overlay = '#' + overlayId(props.id);
    provide('doc', d);
    // [hwpx-cowork] 2026-12-07 기관 서식 지정(패널·문서 옵션)이 역할 스타일을 편집기 문서에 넣는다(agency-macro-menu.js addAgencyStyles)
    provide('documentAutomation', () => documentAutomation());
    provide('officeDocument', { active, overlay });

    const aiGlance = computed(() => requestGlance(d, s.requests));
    const aiPhase = computed(() => {
      if (s.sending) return 'run';
      const phases = s.requests
        .filter(request => request.status === 'pending' || request.status === 'working')
        .map(request => requestPhase(d, request));
      if (phases.includes('run')) return 'run';
      if (phases.includes('wait')) return 'wait';
      return phases.includes('late') ? 'late' : '';
    });

    const canRename = computed(() => !!s.info && (!!s.canEdit || !!s.canConfigure));
    const titleEdit = ref(null); const titleInp = ref(null); const titleBusy = ref(false);
    const titleSlot = '#' + tabId(props.id) + '-rename';
    let originalTitle = ''; let pendingRename = null;
    watch(() => [s.info?.title, s.draft.dirty, s.draft.saving, s.draft.error || s.draft.stale, canRename.value, aiPhase.value],
      ([title, dirty, saving, failed, allowed, aiPhase]) => {
        if (!allowed) titleEdit.value = null;
        emit('state', props.id, { ...(title ? { title } : {}), dirty, saving, failed: !!failed, canRename: allowed, aiPhase });
      }, { immediate: true });

    function editTitle() {
      if (!props.active || !canRename.value || titleBusy.value) return;
      closeMore();
      if (titleEdit.value === null) {
        originalTitle = s.info.title;
        titleEdit.value = originalTitle;
      }
      nextTick(() => { titleInp.value?.focus(); titleInp.value?.select(); });
    }
    function finishTitle(restoreFocus) {
      const focusTab = restoreFocus && document.activeElement === titleInp.value;
      titleEdit.value = null;
      if (focusTab) nextTick(() => { if (props.active) document.getElementById(tabId(props.id))?.focus({ preventScroll: true }); });
    }
    function onTitleKey(event) {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Enter') { event.preventDefault(); void saveTitle(true); }
      if (event.key === 'Escape' && !titleBusy.value) { event.preventDefault(); finishTitle(true); }
    }
    function saveTitle(restoreFocus) {
      if (titleEdit.value === null || pendingRename) return pendingRename;
      const name = titleEdit.value.trim();
      if (!name || name === originalTitle || name === s.info?.title || !canRename.value) {
        finishTitle(restoreFocus);
        return;
      }
      titleBusy.value = true;
      pendingRename = api('/api/docs/' + encodeURIComponent(props.id), { method: 'PATCH', body: { title: name } })
        .then(out => {
          if (s.info) s.info.title = out.title;
          finishTitle(restoreFocus);
          toast('이름을 바꿨습니다');
        })
        .catch(e => { toastError(e, '이름을 바꾸지 못했습니다: '); })
        .finally(() => { pendingRename = null; titleBusy.value = false; });
      return pendingRename;
    }
    const automation = ref(null); const automationLoading = ref(false); const automationError = ref(false);
    provide('automation', automation);
    // 연결된 작업 환경 이름(util.workEnv — 채널 세션·내 AI 키). 중앙 공용 서버 AI 는 배포 전이라 이름을 드러내지 않는다
    const env = computed(() => docWorkEnv(s));
    // 자동 처리 상태(/api/automation/status) — 따로 줄을 두지 않고 상단 AI 알약의 설명(title)으로: 채널·내 키면 그 환경 이름으로,
    // 나머지는 서버 안내 글(이벤트 구독·'서버 AI' 를 말하지 않는다)
    const automationMessage = computed(() => {
      if (automationError.value) return '자동 처리 상태를 확인하지 못했습니다. 연결을 확인한 뒤 새로고침하세요.';
      const a = automation.value?.automatic;
      if (!a) return '자동 처리 연결을 확인하는 중입니다…';
      if (a.method === 'channel') {
        const p = automation.value.channels?.primary; const name = agentEnvName(p?.agent, p?.client) || env.value.agent || 'AI 작업 환경';
        return `${name}에 연결되어 있습니다. 새 AI 요청은 ${name}에 바로 전달되고, 결과는 AI 작업 탭에 나타납니다.`;
      }
      if (a.method === 'personal') {
        const name = personalEnvName({ ...automation.value.personalAi, active: true }) || env.value.personal;
        return `${name && name !== '내 AI 키' ? `${name}(내 AI 키)` : '내 AI 키'}로 바로 처리합니다. 사용료는 내 키에 부과됩니다. 내 PC의 Codex·Claude Code를 켜 두면 그쪽이 먼저 처리합니다(추가 비용 없음). 결과는 AI 작업 탭에 나타납니다.`;
      }
      // 연결 없음: 서버 글 대신 웹의 안내(내 PC 의 구독 AI 먼저 — util.js 'AI 연결 차례'). 체험 계정은 서버 글 그대로
      if (a.method == null && !automation.value.apiOnly) return `${NO_AI_TIP}.`;
      return a.message;
    });
    let automationPoll = null; let automationClosed = false;
    async function loadAutomation() {
      if (automationLoading.value || automationClosed) return;
      automationLoading.value = true;
      try { const value = await api('/api/automation/status'); if (!automationClosed) { automation.value = value; automationError.value = false; } }
      catch { if (!automationClosed) { automation.value = null; automationError.value = true; } }
      finally { automationLoading.value = false; }
    }
    const refreshAutomation = () => { if (props.active && document.visibilityState !== 'hidden') loadAutomation(); };
    const openAdmin = inject('openAdmin');
    const prepareOfficeRestart = inject('prepareOfficeRestart');
    const isAdmin = computed(() => state.me?.role === 'admin');
    function showAdmin() {
      if (!isAdmin.value) return;
      openAdmin({ prepareRestart: prepareOfficeRestart });
    }
    watch(active, active => {
      if (active) window.__doc = d;
      else if (window.__doc === d) delete window.__doc;
    }, { immediate: true });
    const editorEl = ref(null);
    // [hwpx-cowork] 2026-12-04 사용자 지시 '매크로의 위치는 AI 탭': 기관 서식 패널은 편집기 리본 [AI] → [기관 서식] 단추(같은 출처 iframe 안)
    // 바로 아래에 연다 — 위쪽 막대의 [기관 서식] 단추는 지웠다. 자리는 화면 좌표(position: fixed)로 잡고 창 안에 들게 줄인다.
    // 2026-12-07 메뉴줄 AI 펼침 메뉴의 [기관 서식] 항목도 같은 data-cmd 를 가진다 — 자리 잡기·누름 판단은 리본 단추(#command-ribbon 안)만
    const AGENCY_CMD = '#command-ribbon [data-cmd="ext:cowork.agency-learn"]';
    const macroPlace = ref(null);
    function agencyRibbonButton() {
      try { return editorEl.value?.querySelector('iframe')?.contentDocument?.querySelector(AGENCY_CMD) || null; } catch { return null; }
    }
    function placeMacros() {
      const f = editorEl.value?.querySelector('iframe'); const b = agencyRibbonButton();
      const fr = f?.getBoundingClientRect(); const br = b?.getBoundingClientRect();
      const W = window.innerWidth; const H = window.innerHeight; const M = 7;
      const width = Math.min(345, W - 2 * M);
      let top; let left;
      if (fr && br && br.width > 0 && br.height > 0) { top = fr.top + br.bottom + 4; left = fr.left + br.left; }
      else if (fr) { top = fr.top + 8; left = fr.right - width - M; } // 단추가 안 보일 때(리본 숨김 등) — 편집기 오른쪽 위
      else { top = 60; left = W - width - M; }
      left = Math.max(M, Math.min(left, W - width - M));
      top = Math.max(M, Math.min(top, H - 160));
      macroPlace.value = { position: 'fixed', top: top + 'px', left: left + 'px', insetInlineEnd: 'auto', insetBlockStart: top + 'px', width: width + 'px', maxHeight: Math.max(150, H - top - M) + 'px', zIndex: 40 };
      // 조상에 transform 등이 있어 fixed 가 그 상자 기준이 되면 실제 자리와의 차이만큼 되돌린다
      nextTick(() => {
        const el = popoverEl.value; if (!el || moreOpen.value !== 'macros' || !macroPlace.value) return;
        const r = el.getBoundingClientRect(); const dx = r.left - left; const dy = r.top - top;
        if (Math.abs(dx) > 1 || Math.abs(dy) > 1) macroPlace.value = { ...macroPlace.value, top: (top - dy) + 'px', insetBlockStart: (top - dy) + 'px', left: (left - dx) + 'px' };
      });
    }
    function onMacroResize() { if (moreOpen.value === 'macros') placeMacros(); }
    window.addEventListener('resize', onMacroResize);
    onBeforeUnmount(() => window.removeEventListener('resize', onMacroResize));
    const agencyEnabled = computed(() => state.config?.features?.agencySkill === true);
    function learnMacro() {
      const object = selectedMacroObject(documentAutomation(), s.paragraphs);
      const selected = object && d.byRef(object.key) && !s.draft.dirty ? d.targetForParagraph(object.key) : d.targetFromCw(s.sel);
      const target = selected || { scope: 'document', display: '문서 전체', refs: [] };
      if (object) { target.display = object.hint; target.whole = false; }
      closeMore();
      d.openComposer(target, 'instruct', { instruction: '선택한 서식을 다시 쓸 수 있는 매크로를 만들어 줘.', macroSource: object?.hint || '요청 대상 및 사용자가 지정한 예시' });
    }
    // 기관 서식 패널 [예시로 기관 서식 학습…] — 대화 탭에 /서식학습 을 꺼내 둔다(chat.js takeIntent)
    function learnAgencySkill() {
      if (!chatTabOn(d)) { toast(state.config?.webAi === false ? '서식 학습에는 AI가 필요합니다. 왼쪽 위 메뉴의 [실행기 관리]에서 연결하세요' : '이 문서에서는 대화 탭을 쓸 수 없습니다', { kind: 'error' }); return; }
      closeMore();
      s.chatIntent = { skill: 'b:agency-learn', n: Date.now() };
      s.tab = 'chat'; s.panelPing++;
    }
    // [hwpx-cowork] 2026-12-09 리본 [기관 서식] → skill 창(기관 서식 거르기)을 그 단추 바로 아래에(단추가 안 보이면 창 기본 자리). 다시 누르면 닫는다(toggle)
    function openAgencySkills() {
      let anchor = null;
      try {
        const fr = editorEl.value?.querySelector('iframe')?.getBoundingClientRect(); const br = agencyRibbonButton()?.getBoundingClientRect();
        if (fr && br && br.width > 0 && br.height > 0) anchor = { x: Math.round(fr.left + br.left), y: Math.round(fr.top + br.bottom + 4) };
      } catch { /* 자리 없이 */ }
      s.chatIntent = { act: 'skills', filter: 'agency', anchor, toggle: true, n: Date.now() };
      s.tab = 'chat'; s.panelPing++;
    }
    // skill 창의 기관 서식 거르기(chat.js SkillManager)가 쓰는 편집기 쪽 도구 — 매크로 실행(automation·쓰기 가능)과 [AI로 매크로 만들기…](예전 패널과 같은 길)
    provide('agencyActions', { automation: () => documentAutomation(), writable: () => !!s.editor?.ready && !s.readOnly, learnMacro });
    const recoveryFiles = ref([]);
    const observingSaves = new Set();
    const recoveryRequests = new AbortController();
    async function refreshRecoveryFiles() {
      try {
        const result = await api(d.base + '/departure-saves', { signal: recoveryRequests.signal });
        recoveryFiles.value = result.files || [];
        for (const key of result.pending || []) {
          if (observingSaves.has(key)) continue;
          observingSaves.add(key);
          api(d.base + '/departure-saves/' + key, { signal: recoveryRequests.signal }).then(refreshRecoveryFiles, error => {
            if (error.data?.receipt) void refreshRecoveryFiles();
          }).finally(() => observingSaves.delete(key));
        }
      }
      catch { /* 이전 서버에서는 기존 편집·저장 경로를 사용한다. */ }
    }
    watch(() => s.draft.error, error => { if (error) void refreshRecoveryFiles(); });
    const serverNotice = ref('');
    const rebasing = ref(false); const carrying = ref(false); const saving = ref(false);
    const ed = computed(() => s.editor);
    const documentView = ref({ paragraph: false, controls: false });
    function documentAutomation() {
      try { return editorEl.value?.querySelector('iframe')?.contentWindow?.rhwpStudio?.automation; }
      catch { return null; }
    }
    function readDocumentView() {
      const context = documentAutomation()?.getContext();
      if (context) documentView.value = { paragraph: !!context.showParagraphMarks, controls: !!context.showControlCodes };
    }
    function toggleDocumentView(command) {
      const result = documentAutomation()?.execute(command);
      if (result && !result.ok) toast('문서를 연 뒤 보기 옵션을 선택하세요');
      readDocumentView();
    }
    // v0.4: 실시간 문서인가(설정) · 이 편집기가 실시간·읽기 전용으로 열렸나(편집기 방식)
    const realtime = computed(() => s.settings?.editMode === 'realtime');
    const liveMode = computed(() => ed.value?.mode === 'live' || ed.value?.mode === 'follow');
    // 승인 방식 칩([검토 요청]·최신 반영·반영 안 되는 변경)은 승인 방식 편집기에서만(실시간이면 '실시간 · 저장됨' 칩 하나, §5)
    const liveDoc = computed(() => liveMode.value || (realtime.value && !ed.value?.ready));

    // 탭(보기 규칙 — panels.js panelTabs·view.js panelTabIds): 수는 검토 탭 목록과 같은 셈
    const tabs = computed(() => {
      const vis = panelTabs(d);
      const defs = new Map(TAB_DEFS.map((t) => [t.id, t]));
      return vis.map((t) => ({ ...defs.get(t.id), count: t.count || 0, glance: t.glance || null })).filter((t) => t.comp);
    });
    // 지금 탭이 이 보기에서 숨는 탭이면(간단히의 변경 추적 등) 검토 탭을 보인다
    const curTab = computed(() => (tabs.value.some((t) => t.id === s.tab) ? s.tab : 'review'));
    // 편집 중 창 제목은 'AI 요청' 하나(요청 종류는 창 안의 종류 칩이 보인다), 결과 단계는 'AI 작업 #n'(창 안 결과는 bare — 번호를 다시 쓰지 않음)
    const composerTitle = computed(() => (s.composer?.phase === 'result' ? `AI 작업 #${s.composer.rid}` : 'AI 요청'));

    // ── 내 수정본 칩 ──
    // (다른 곳에서 이미 최신 반영해 이 창 저장이 멈췄으면 — s.draft.rebased — 이 창의 [최신 반영]은 할 수 없으니 칩의 [내 글 옮겨 넣기]로)
    const behind = computed(() => s.draft.behind > 0 && (!!s.myCr || s.draft.dirty) && !s.draft.rebased);
    const chip = computed(() => {
      const dr = s.draft; const cr = s.myCr; const e = s.editor;
      if (dr.tutorialRestored || dr.fileReplaced) return { text: `${dr.elsewhere} —`, cls: 'error', retry: true, reopen: true, tip: dr.error };
      // v0.4 실시간·읽기 전용(§2.4-8): '실시간 · 저장됨 10:31' / '보내는 중…' / '보내지 못함 — [다시]' / '읽기 전용'
      if (e?.ready && (e.mode === 'live' || e.mode === 'follow')) {
        const c = liveChip({ ready: true, readOnly: e.mode === 'follow', error: s.live.error, pushing: s.live.pushing, progress: s.live.progress, dirty: dr.dirty, paused: e.mode === 'live' && !!s.live.paused, savedAt: hhmm(s.live.savedAt) });
        if (e.mode === 'follow' && !realtime.value) c.tip = `${READONLY_TIP} — 승인 방식 문서`;
        return c;
      }
      if (e?.ready && s.readOnly) return { text: '읽기 전용', cls: 'readonly', tip: READONLY_TIP };
      if (!e?.ready) return { text: e?.notice ? '검토 기능 꺼짐(원격 편집기)' : e?.error ? '편집기 없음' : '편집기 준비 중…', cls: 'idle' };
      if (dr.saving) return { text: '저장 중…', cls: 'saving' };
      // 다른 곳에서 바뀜: [다시 열기] + [이 글로 저장](덮어쓰기). 서버 수정본이 더 새 버전 위면(다른 창에서 최신으로 맞춤) 덮어쓸 수 없다(STALE_BASE) —
      // [이 글로 저장] 대신 [내 글 옮기기](새 수정본을 열고 이 창에서 고친 문단을 다시 넣음)
      if (dr.error && dr.elsewhere) return { text: `${dr.elsewhere} —`, cls: 'error', retry: true, keep: !dr.rebased, carry: !!dr.rebased && !!dr.dirty, tip: dr.error };
      // 저장을 멈췄으면(stale) 칩 단추가 [다시 열기] — 글에 '다시 여세요'를 또 쓰지 않는다
      if (dr.error) return { text: '저장 실패 —', cls: 'error', retry: true, tip: dr.error };
      const n = dr.dirty ? dr.count : (cr ? (cr.hunkCount ?? cr.hunks?.length ?? dr.count) : dr.count);
      if (!cr && !n) return { text: dr.dirty ? '수정 중…' : '수정 없음', cls: dr.dirty ? 'dirty' : 'clean', tip: '고친 글은 내 수정본으로 자동 저장됩니다(공유 문서는 그대로)' };
      if (dr.dirty) return { text: n ? `수정 ${n}문단 · 저장 대기` : '수정 중…', cls: 'dirty', tip: '잠시 쉬면 자동 저장합니다' };
      const t = hhmm(dr.savedAt || cr?.updatedAt);
      return { text: `${n ? `수정 ${n}문단` : '수정 없음'}${t ? ` · 저장됨 ${t}` : ''}`, cls: 'saved', tip: cr ? `내 수정본 = 변경 요청 #${cr.cid}(${cr.status === 'open' ? '검토 중' : '초안'})${myBaseV.value ? ` · v${myBaseV.value}에서 고침` : ''}` : '' };
    });
    const compactStatus = computed(() => {
      const status = chip.value.cls.split(' ')[0];
      const cls = recoveryFiles.value.length && status !== 'error' ? 'recovery' : status;
      const [label, mark] = cls === 'recovery' ? ['접수본 복구', '!'] : (STATUS_MARKERS[cls] || STATUS_MARKERS.idle);
      // 실시간 저장 꺼짐 + 올리지 않은 글은 'paused dirty' — 꾸밈(경고색)에 dirty 를 덧붙인다
      const extra = cls === 'paused' && chip.value.cls.split(' ').includes('dirty') ? 'dirty' : '';
      return { cls, extra, label: cls !== 'recovery' && chip.value.label || label, mark };
    });
    // ── (2026-11-27) 실시간 저장 켬/끔: 실시간 편집 중(읽기 전용·다시 열기 대기 아님)이면 칩 왼쪽 표식 자리가 스위치(web/editor.js setLivePaused) ──
    const liveToggle = computed(() => {
      const e = s.editor;
      return !!(e?.ready && e.mode === 'live' && typeof e.setLivePaused === 'function' && !s.draft.tutorialRestored && !s.draft.fileReplaced);
    });
    const liveOn = computed(() => !s.live.paused);
    const liveSwitchTip = computed(() => (liveOn.value ? LIVE_SWITCH_TIP.on : LIVE_SWITCH_TIP.off));
    function toggleLiveSave() {
      const e = s.editor;
      if (!liveToggle.value) return;
      const paused = e.setLivePaused(!s.live.paused);
      toast(paused ? '실시간 저장을 껐습니다 — 고친 글은 저장(Ctrl+S)할 때 올립니다' : `실시간 저장을 켰습니다${s.draft.dirty ? ' — 쌓인 편집을 올립니다' : ''}`, { ms: 4000 });
    }
    // ── 사람용 버전(§9.4 — 기록 번호는 내지 않는다) ──
    const verLabel = computed(() => verText(s.info));
    const verTitle = computed(() => (s.info?.milestone ? versionTip(s.info.milestone, s.info.sinceMilestone ?? Math.max(0, (Number(s.info.version) || 0) - (Number(s.info.milestone.n) || 0))) : '이력 탭에서 보기'));
    /** 내 수정본의 기준이 된 버전 v: 변경 요청 보기의 baseV, 없으면 기준 기록 이하의 마지막 이정표 */
    const myBaseV = computed(() => {
      if (s.myCr?.baseV != null) return s.myCr.baseV;
      const ms = milestoneAt(s.history?.milestones, s.draft.baseVersion || s.myCr?.baseVersion || 0);
      return ms ? ms.v : null;
    });
    const behindTip = computed(() => `${myBaseV.value ? `v${myBaseV.value} 이후 바뀜 — ` : ''}다른 사람의 반영으로 공유 문서에 새 버전이 생겼습니다. [최신으로 맞추기]를 누르면 내 수정본이 새 버전 위로 옮겨집니다`);
    const unsupportedTip = computed(() => (s.draft.unsupported || []).map((u) => `${u.ref || ''} ${u.detail || u.what}`).join('\n') + '\n— 이 변경은 공유 문서에 들어가지 않습니다');
    async function retrySave() {
      if (s.draft.tutorialRestored) {
        if (s.draft.dirty && !confirm('이 창에서 아직 저장하지 못한 글은 복구한 문서에 넣지 않습니다. 복구한 문서를 다시 열까요?')) return;
        emit('restore', props.id); return;
      }
      if (s.draft.fileReplaced) {
        if (s.draft.dirty && !confirm('저장하지 못한 편집을 버리고 교체된 문서를 다시 열까요?')) return;
        await d.editor?.reload({ keepScroll: true });
        return;
      }
      if (s.draft.stale) {
        // 다시 열기 = 서버의 지금 내 수정본(없으면 공유 문서)을 연다 — 이 창에서 친 저장 안 된 글은 버린다
        const more = s.draft.rebased ? '\n(버리지 않으려면 [취소] 뒤 [내 글 옮기기])' : '';
        if (s.draft.dirty && !confirm(`저장 안 된 글이 사라집니다.${more}\n서버의 지금 수정본(없으면 공유 문서)을 다시 열까요?`)) return;
        Object.assign(s.draft, { error: '', stale: false, elsewhere: '', rebased: false });
        await d.editor?.reload({ keepScroll: true });
        return;
      }
      try { await d.saveDraftNow(); } catch (e) { toastError(e, '저장 실패: '); }
    }
    /** 내 글 옮기기: 다른 곳에서 최신으로 맞춘 서버 수정본을 열고 이 창에서 고친 문단을 그 위에 다시 넣는다(web/editor.js carryOver) */
    async function carryMine() {
      if (carrying.value) return;
      carrying.value = true;
      try { await d.editor?.carryOver?.(); } catch (e) { toastError(e, '옮겨 넣지 못했습니다: '); } finally { carrying.value = false; }
    }
    /** 이 글로 저장: 다른 곳(다른 창·기기·관리자)에서 바뀐 서버 내 수정본을 이 창의 글로 덮어쓴다 */
    async function keepMine() {
      if (!confirm('서버의 내 수정본을 이 창의 글로 덮어쓸까요?\n(반영·닫힌 변경 요청이면 새 수정본을 만듭니다)')) return;
      try { await d.saveDraftNow({ force: true }); toast('이 창의 글을 내 수정본으로 저장했습니다'); } catch (e) { toastError(e, '저장 실패: '); }
    }
    async function rebase() {
      rebasing.value = true;
      try { await d.rebaseMine(); } catch (e) { toastError(e, '최신으로 맞추지 못했습니다: '); } finally { rebasing.value = false; }
    }
    function openSubmit() { s.tab = 'cr'; s.submitOpen = true; }
    function openCr(cid) { s.tab = 'cr'; s.activeCid = Number(cid); }
    // 내 변경 요청 칩(검토 중): '검토 중 #3 · 승인 1 · 의견 2'(0 인 수정 요청·의견은 뺌) — 남의 승인·수정 요청·의견이 오면 store 가 알리고 목록으로 맞춘다
    const crChip = computed(() => crChipText(s.myCr));
    // 휴대전화 폭은 '검토 중 #3' 만(수는 title) — 나머지(' · 승인 1 …')는 CSS 가 숨긴다
    const crChipTip = computed(() => {
      const c = crCounts(s.myCr);
      return `내 변경 요청 ${crChip.value}${c.stale ? ` · 다시 승인 필요 ${c.stale}` : ''} — 눌러서 변경 요청 탭에서 보기`;
    });
    const myRole = computed(() => roleLabel(state.me?.role));

    // ── 접속자 ──
    const people = computed(() => {
      const names = new Set(s.presence);
      for (const c of s.crs) if (['draft', 'open'].includes(c.status)) names.add(c.author);
      for (const u of Object.keys(s.editing)) names.add(u);
      return [...names].map((name) => ({
        name, me: d.isMe(name), present: s.presence.includes(name), color: d.colorOf(name),
        editing: d.isMe(name) ? null : s.editing[name] || null,
        crs: s.crs.filter((c) => c.author === name && ['draft', 'open'].includes(c.status)),
      })).sort((a, b) => Number(a.me) - Number(b.me) || Number(b.present) - Number(a.present) || a.name.localeCompare(b.name));
    });
    const present = computed(() => people.value.filter((u) => u.present));
    const go = (ref_) => { if (ref_) s.focus = { ref: ref_, t: Date.now() }; };

    // ── 내 에이전트 ──
    // 상단 알약: 연결된 작업 환경(채널 → 내 AI 키) 이름, 없으면 '○ 연결 안 됨'
    const agentLabel = computed(() => (env.value.connected ? `● ${env.value.connected}` : '○ 연결 안 됨'));
    const agentTip = computed(() => {
      const more = env.value.connected ? '' : ' — 눌러서 연결 방법 보기';
      if (automation.value?.automatic && !automationError.value) return automationMessage.value + more;
      return env.value.connected ? `${env.value.connected} 연결됨 — 새 AI 작업은 이 작업 환경으로 갑니다. 처리 결과는 AI 작업 탭에서 확인하세요` : `${NO_AI_TIP}${more}`;
    });
    // 연결 방법은 화면에 펼쳐 두지 않고 사용 설명서 ①절 '#agents'(내 PC의 AI — 문서 화면 안 창 — help-dialog.js openHelp)로(docs/UI_TERMS.md §1-5)
    const agentHelpHash = new URL(CONNECT_HELP, location.href).hash;
    function openDocumentHelp(hash) {
      closeMore(true);
      openHelp(hash, actionTrigger.value);
    }

    // ── 한글로 저장(단추 하나 — V4 §3: 무엇을 담을지는 문서 설정) ──
    const saveTip = computed(() => `한글로 저장: ${exportTip(s.settings)}${!realtime.value && s.settings ? ' · 진행 중 변경 요청은 검토 메모로' : ''}`);
    async function saveHangul() {
      if (saving.value) return;
      saving.value = true;
      try { await d.downloadHangul(); } catch (e) { toastError(e, '내려받기 실패: '); } finally { saving.value = false; }
    }

    // ── 실시간 문서에 남은 내 수정본(승인 방식 때 진행 중 변경 요청, §5) — 편집기 위 띠 ──
    const leftover = computed(() => {
      if (!realtime.value || !liveMode.value) return null;
      const c = s.myCr || (s.crs || []).find((x) => x && (x.status === 'draft' || x.status === 'open') && d.isMe(x.author) && x.author === d.me);
      return c ? { cid: c.cid, n: c.hunkCount ?? (c.hunks || []).length ?? 0 } : null;
    });
    const loBusy = ref(false); const loConfirm = ref(false);
    const loMsg = computed(() => (leftover.value ? `${josa(`변경 요청 #${leftover.value.cid}`, '을/를')} 닫을까요? (변경 요청 탭에서 다시 열 수 있음)` : ''));
    async function mergeLeftover() {
      const c = leftover.value; if (!c || loBusy.value) return;
      loBusy.value = true;
      try { await d.mergeLeftover(c.cid); } catch (e) { toastError(e, `변경 요청 #${c.cid} 반영 실패: `); } finally { loBusy.value = false; }
    }
    async function closeLeftover() {
      const c = leftover.value; if (!c || loBusy.value) return;
      loBusy.value = true;
      try { await d.closeCr(c.cid); toast(`${josa(`변경 요청 #${c.cid}`, '을/를')} 닫았습니다`); loConfirm.value = false; } catch (e) { toastError(e, '닫지 못했습니다: '); } finally { loBusy.value = false; }
    }

    // ── 편집기 ──
    let handle = null;
    const officeFiles = inject('officeFiles');
    function mount() {
      // Studio reads this same-origin host interface when the iframe boots.
      editorEl.value.coworkFiles = {
        enabled: cmd => props.active && !officeFiles.busy() && !!s.info && !!handle?.ready &&
          (cmd !== 'file:save' || (!s.readOnly && !s.draft.stale)),
        recent: officeFiles.recent,
        run(cmd, id) {
          if (!this.enabled(cmd)) return;
          if (cmd === 'file:save') {
            void d.saveDraftNow().catch(e => toastError(e, '저장 실패: '));
          } else officeFiles.run(cmd, id);
        },
      };
      // [hwpx-cowork] 2026-12-03 편집기 상단 '검토' 메뉴(한/글 2022 — 새 메모·메모 이동·모든 메모 표시·변경 내용 추적·적용/취소·모두 취소·변경 이동)의 다리.
      // 편집기(같은 출처 iframe)가 메뉴를 열 때 enabled·checked 를, 누를 때 run 을 부른다(review-menu.js). 체험 문서에서도 이 탭의 store 그대로
      editorEl.value.coworkReview = createCoworkReview({
        d,
        ready: () => props.active && !!s.info && !!handle?.ready,
        memosOn: () => memosOn.value,
        toggleMemos: () => toggleMemos(),
        newMemo: () => memoOnSelection(),
        focus: (r) => focusIn(d, r, { select: true }),
        activate: (a) => { if (a.kind === 'memo') s.activeMemo = a.id; setActiveAnn(d, a); },
        api, toast, toastError, confirm: (msg) => confirm(msg),
      });
      handle = mountEditor(editorEl.value, d, { foreground: props.active });
    }
    function remount() { try { handle?.destroy(); } catch { /* 이미 없음 */ } if (editorEl.value) editorEl.value.innerHTML = ''; mount(); }
    // (2026-11-27) Ctrl/⌘+S = 이 문서 저장(편집기 메뉴 [저장]과 같은 길 — 실시간이면 지금 올리기, 승인 방식이면 내 수정본 저장). 실시간 저장이 꺼져 있어도 올린다
    function saveShortcut() { editorEl.value?.coworkFiles?.run('file:save'); }
    function backgroundSave() {
      if (handle?.ready && !s.draft.stale && !s.draft.error && (s.draft.dirty || s.draft.saving)) {
        retainedSaves.leave(props.id, () => d.saveDraftNow({ departure: true }), () => !s.draft.dirty && !s.draft.saving,
          () => handle?.editRevision?.() ?? 0, s.info?.title || props.id);
      }
    }
    const bodyNeedsSave = () => !!(s.draft.dirty || s.draft.saving || handle?.dirty);
    function hasUnsentInput() {
      return d.hasUnsentWindowDrafts() || !!titleEdit.value?.trim() && titleEdit.value.trim() !== s.info?.title
        || !!rootEl.value?.querySelector('[data-office-unsent="true"]') || !!document.querySelector(overlay + ' [data-office-unsent="true"]');
    }
    async function saveForClose() {
      retainedSaves.discard(props.id);
      if (!bodyNeedsSave()) return;
      const unlock = handle?.lock('문서를 저장하는 중…');
      try {
        await d.saveDraftNow({ departure: true });
        if (bodyNeedsSave()) throw new Error(s.draft.error || '저장할 수정 내용이 남아 있습니다.');
      } finally { unlock?.(); }
    }
    async function prepareClose() {
      await pendingRename;
      await saveForClose();
      if (hasUnsentInput() && !confirm(`‘${s.info?.title || '문서'}’에 작성 중인 메모, 요청 또는 이름이 있습니다. 입력을 버리고 닫을까요?`)) return false;
      if (tourOn.value) await flushTour(props.id, { strict: true });
      return true;
    }
    async function leaveTutorial() {
      if (tour && tourOn.value && !await tour.requestLeave()) return false;
      if (tourOn.value) {
        await flushTour(props.id).catch(() => { });
      }
      return true;
    }
    watch(() => [s.draft.dirty, s.draft.saving], ([dirty, saving]) => {
      if (!dirty && !saving && retainedSaves.status(props.id)?.running === false) retainedSaves.discard(props.id);
    });

    // ── 플러그인 menu-action → 요청 창·메모 창·제안 반영·레일 ──
    /** 호스트 페이지 사각형 → FloatWin 기준점(대상 바로 아래, 대상을 가리지 않게) */
    function winAnchor(a) {
      if (!a) return null;
      return { x: a.x, y: a.y + a.h + 8, top: a.y, avoid: { left: a.x, top: a.y, right: a.x + Math.max(1, a.w), bottom: a.y + a.h } };
    }
    function show(active) {
      s.active = active;
      if (!s.railOpen) { s.tab = 'review'; reveal(); }
    }
    /**
     * 우클릭 'AI 작업 메모 ▸ 남은 제안 모두 반영(n)'이 요청 번호(rid)를 싣지 않았을 때(메뉴 동작을 rid 없이 넘기는 플러그인 판):
     * 메뉴 대상 자리를 덮는 AI 작업 메모 중 내가 한 번에 반영할 수 있는 것(요청자·관리자, 남은 바꿈·문단 추가가 있음). 하나로 정해지지 않으면 null
     */
    function requestAt(t) {
      if (!t?.ref) return null;
      const geo = paragraphGeo(s.paragraphs);
      const hits = [];
      for (const m of s.memos) {
        if (m.link?.type !== 'request') continue;
        const r = d.request(m.link.rid);
        if (!r || !d.canResolve(r)) continue;
        const g = d.progress(r);
        if (!g || g.resolved || g.openPids.length - g.tables <= 0) continue;
        let rg = null; try { rg = memoRange(m, geo); } catch { rg = null; }
        if (!rg) continue;
        const exact = covers(rg, t.ref, Number(t.start) || 0, geo) || (t.end != null && covers(rg, t.ref, Number(t.end) || 0, geo));
        if (exact || rg.ref === t.ref || rg.endRef === t.ref) hits.push({ rid: Number(r.rid), exact: !!exact });
      }
      const pick = hits.some((x) => x.exact) ? hits.filter((x) => x.exact) : hits;
      return pick.length === 1 ? pick[0].rid : null;
    }
    function onMenuAction(p) {
      const e = d.editor;
      const a = p.anchor && e ? e.anchorToPage(p.anchor) : null;
      const anchor = winAnchor(a);
      const t = d.targetFromCw(p.target);
      switch (p.action) {
        // 요청 종류는 고르지 않는다(2026-11-03): 'AI에게 맡기기…'는 요청 창을, 'AI에게 빠르게 맡기기 ▸'는 예시 지시를 넣은 요청 창을 연다
        // (문서 설정 aiQuick 이 'send'(기본)면 연 채 곧바로 보낸다 — store openComposer quick). 무엇을 할지는 지시·문맥을 보고 AI 가 고른다
        // 'review' = 편집기 도구 메뉴의 'AI에게 맡기기…'(studio/plugin controller.ts ext:cowork.ai-review — 2026-11-17 전 이름 'AI에게 검토 맡기기') — 같은 요청 창(비워 두면 검토).
        // 2026-11-03 메뉴를 합칠 때 이 갈래가 빠져 눌러도 아무 일이 없었다(2026-11-16)
        case 'review':
        case 'instruct': return d.openComposer(t, 'instruct', { anchor });
        case 'quick': {
          const instruction = quickPrompt(p.quick, presets());
          return instruction ? d.openComposer(t, 'instruct', { anchor, instruction, quick: true }) : null;
        }
        case 'memo': return d.openPopover('memo', t, anchor);
        case 'proposal-adopt': return d.adoptProposal(Number(p.pid));
        case 'proposal-reject': { const pr = d.proposal(p.pid); if (pr) d.rejectProposal(pr).catch(toastError); return null; }
        case 'proposal-show': return show({ kind: 'proposal', id: String(p.pid) });
        case 'draft-show': {
          // 변경 보기: 레일 카드를 고르고(편집기 강조) 패널 '변경 요청' 탭에 그 변경 요청을 그 덩어리에 맞춰 연다
          s.active = { kind: 'draft', id: String(p.cid), cid: Number(p.cid), hid: p.hid ?? null };
          openCrIn(d, Number(p.cid), p.hid || null);
          return null;
        }
        case 'draft-comment': {
          show({ kind: 'draft', id: String(p.cid), cid: Number(p.cid), hid: p.hid ?? null });
          const c = d.cr(p.cid); const hs = Array.isArray(c?.hunks) ? c.hunks : [];
          const hi = p.hid ? hs.findIndex((x) => x.hid === p.hid) : -1; const h = hi >= 0 ? hs[hi] : null;
          // 덩어리 열쇠(종류 + 기준 자리 — 작성자가 자동 저장해 hid 가 바뀌어도 같다): 의견을 보낼 때 지금 hid 를 찾는 데 쓴다(QuickReply)
          const hkey = h ? (hunkKeys(hs)[hi] ?? null) : null;
          // (같은 덩어리의 의견 창을 다시 열면 쓰던 글이 돌아온다 — store openReply)
          d.openReply({ key: Date.now(), kind: 'draft', cid: Number(p.cid), hid: p.hid || null, hkey, hunk: h ? { ...h } : null, ref: h ? (h.curRef || h.ref || h.afterRef) : (p.target?.ref || null), quote: h ? clip(h.type === 'delete' ? h.baseText : h.newText, 80) : (p.target?.text || ''), anchor });
          return null;
        }
        case 'memo-show': s.activeMemo = p.id; return show({ kind: 'memo', id: String(p.id) });
        case 'memo-reply': {
          show({ kind: 'memo', id: String(p.id) });
          const m = d.memo(p.id);
          d.openReply({ key: Date.now(), kind: 'memo', memoId: p.id, ref: m?.ref || null, quote: m ? (m.body ?? m.text ?? '') : '', anchor });
          return null;
        }
        case 'memo-resolve': d.resolveMemo(p.id, p.resolved !== false).catch(toastError); return null;
        case 'memo-delete': {
          // [hwpx-cowork] 2026-12-03 편집기 우클릭 메모 ▸ 메모 지우기(한/글 DeleteMemo) — 검토 메뉴의 '메모 지우기'(review-menu.js deleteMemoHere)와 같은 규칙
          const m = d.memo(p.id);
          if (!m) { toast('메모를 찾지 못했습니다', { kind: 'error' }); return null; }
          if (!m.editable) { toast('내가 단 메모만 지울 수 있습니다', { kind: 'error' }); return null; }
          d.deleteMemo(m).catch(toastError);
          return null;
        }
        case 'request-adopt-all': {
          // AI 작업 메모 ▸ 남은 제안 모두 반영(n) — 그 요청의 [모두 반영]과 같다(§9.7)
          const rid = p.rid != null ? Number(p.rid) : requestAt(p.target);
          const r = rid != null ? d.request(rid) : null;
          if (!r) { toast('어느 AI 작업인지 찾지 못했습니다 — 문서 옆 메모나 AI 작업 탭의 [남은 n건 반영]을 쓰세요', { kind: 'error', ms: 6000 }); return null; }
          d.resolveRequest(r, 'adopt').catch((e) => toastError(e, `AI 작업 #${r.rid}: `));
          return null;
        }
        case 'panel': s.tab = 'review'; return null;
        // 리본 [AI] → [기관 서식](studio/plugin ext:cowork.agency-learn) — 2026-12-04 그 단추 바로 아래에 기관 서식 패널을 연다(다시 누르면 닫음)
        // (문서의 기관 서식 지정·뼈대 넣기·표 꼴 입히기·학습·매크로가 한곳에 — 사용자 지시 '매크로의 위치는 AI 탭')
        case 'agency-learn': {
          if (state.config?.features?.agencySkill !== true) { toast('기관 서식은 이 서버에서 꺼져 있습니다', { kind: 'error' }); return null; }
          // 2026-12-09 사용자 지시 '기관 서식 메뉴를 skill 메뉴와 통합': 리본 [기관 서식]·메뉴줄 AI 메뉴의 [기관 서식]·리본 [더 보기 n]은
          // skill 창을 기관 서식 거르기로 연다(대화 탭 chat.js — 지정·매크로·학습이 그 창에). 대화 탭이 없는 문서(체험 문서 등)만 예전 패널
          if (chatTabOn(d)) { if (moreOpen.value) closeMore(); openAgencySkills(); return null; }
          if (moreOpen.value === 'macros') { closeMore(); return null; }
          placeMacros(); toggleMore('macros');
          return null;
        }
        // 2026-12-04 리본 [기관 서식] 옆 고르기·매크로 단추(studio/plugin setAgencyRibbon) — 패널과 같은 지정·실행
        case 'agency-assign': {
          if (state.config?.features?.agencySkill !== true) return null;
          assignAgencyFromRibbon(typeof p.sid === 'string' ? p.sid : null);
          return null;
        }
        case 'agency-run': {
          if (state.config?.features?.agencySkill !== true) return null;
          runAgencyFromRibbon(p);
          return null;
        }
        // 2026-12-09 리본 [기관 서식] 오른쪽 두 단추(사용자 지시): [기관 서식 학습] = 대화 탭에 /서식학습 예시 문구를 쳐 두고 그 칸으로 포커스
        // (패널의 [예시로 기관 서식 학습…]과 같은 길), [기관 서식 스타일] = 역할 스타일을 바탕글 다음 2·3·4…번째로
        case 'agency-learn-chat': {
          if (state.config?.features?.agencySkill !== true) return null;
          learnAgencySkill();
          return null;
        }
        case 'agency-style-order': {
          if (state.config?.features?.agencySkill !== true) return null;
          orderAgencyFromRibbon(p);
          return null;
        }
        default: return null;
      }
    }
    /**
     * Esc: 맨 위 떠 있는 창을 닫는다(쓰던 글은 store 가 대상별로 둔다 — 같은 대상의 창을 다시 열면 돌아온다) → 닫았으면 true(없으면 펼쳐 본 패널을 접는다 — onKey).
     * 편집기 안에서 누른 Esc(fromEditor — 선택 풀기·studio 대화상자 닫기 등)는 보내지 않은 글이 있는 창을 닫지 않는다
     */
    function closeFloating({ fromEditor = false } = {}) {
      if (s.settingsOpen && !fromEditor) { closeOptions(); return true; }
      const top = s.reply ? 'reply' : s.popover ? 'popover' : s.composer && s.composer.phase !== 'sending' ? 'composer' : null;
      if (!top || (fromEditor && d.windowHasText(top))) return false;
      d.closeWindow(top);
      return true;
    }
    /** Ctrl/⌘+Alt+M: 지금 선택(없으면 캐럿 문단)에 메모 */
    async function memoOnSelection() {
      const sel = await d.editor?.getSelection?.();
      const t = d.targetFromCw(sel);
      if (!t) { toast('편집기 본문에 커서를 두세요'); return; }
      d.openPopover('memo', t, winAnchor(sel?.rect ? d.editor.anchorToPage(sel.rect) : null));
    }
    /** Ctrl+D·Ctrl+Q(편집기 밖에 포커스가 있을 때 — 편집기 안의 키는 플러그인이 받는다): 지금 선택(없으면 캐럿 문단)을 AI에게 맡기기 */
    async function askOnSelection() {
      if (s.composer) return;   // 이미 열려 있다 — 쓰던 요청을 새 창으로 바꾸지 않는다
      const sel = await d.editor?.getSelection?.();
      const t = d.targetFromCw(sel);
      if (!t) { toast('편집기 본문에 커서를 두세요'); return; }
      d.openComposer(t, 'instruct', { anchor: winAnchor(sel?.rect ? d.editor.anchorToPage(sel.rect) : null) });
    }
    function onEditorKey(k) {
      if (!props.active) return;
      if (k.key === 'Escape') { if (!closeFloating({ fromEditor: true }) && peek.value) closePeek(); }
      else if (k.key === 'M' && (k.ctrl || k.meta) && k.alt) memoOnSelection();
    }
    function onKey(e) {
      if (!props.active) return;
      if (e.key === 'Escape' && moreOpen.value) { e.preventDefault(); closeMore(true); }
      else if (e.key === 'Escape' && !isTyping()) { if (!closeFloating() && peek.value) closePeek(); }
      else if ((e.ctrlKey || e.metaKey) && e.altKey && !isTyping() && (e.code === 'KeyM' || e.key.toLowerCase() === 'm')) { e.preventDefault(); memoOnSelection(); }
      else if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.code === 'F10' || e.key === 'F10')) openSymbols(e);
      // 글을 쓰는 칸이 아니면 브라우저의 즐겨찾기 추가(Ctrl+D) 대신 AI에게 맡기기
      else if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !isTyping() && (e.code === 'KeyD' || e.code === 'KeyQ')) { e.preventDefault(); if (!e.repeat) askOnSelection(); }
    }
    // Alt+F10(문자표): 편집기 밖(AI 작업 창·메모 등)에 포커스가 있어도 편집기의 문자표를 연다. 편집기 안의 키는 편집기가 직접 받는다.
    // 보기 옵션과 같은 자동화 길(rhwpStudio.automation.execute)을 쓴다 — 옛 편집기도 이 명령을 알고, 모르면 결과만 실패로 돌아온다.
    function openSymbols(e) {
      const frame = editorEl.value?.querySelector('iframe'); const auto = documentAutomation();
      if (!frame || !auto) return;
      e.preventDefault();
      try { frame.contentWindow.focus(); } catch { /* 없음 */ }
      try { auto.execute('insert:symbols', undefined, { allowDialog: true }); } catch { /* 편집기 준비 전 */ }
    }

    // ── 창 폭: 좁은 창(900px 이하 — 패널이 아래로)이면 문서 옆 메모를 숨기고 패널 '검토' 탭이 대신 ──
    function onResize() { if (props.active) { syncRail(); measureOver(); } }
    // ── 오른쪽 창(패널) 크기: 경계선(.splitter)을 끌어 폭을, 좁은 창(900px 이하 — 패널이 아래로)이면 높이를 바꾼다(view.js PANEL, 이 브라우저에 기억) ──
    // 넓은 창에서 끝까지(wFold 아래로) 줄이면 접는다. 좁은 창에서는 아주 낮게 끌거나 경계선을 누르면 탭 줄만 남기고 접고, 탭을 누르면 다시 편다. 두 번 누르면(Home) 기본 크기
    const stackQuery = matchMedia('(max-width: 900px)');
    const stacked = ref(stackQuery.matches);
    const onStack = () => { stacked.value = stackQuery.matches; };
    const panel = ref(readPanel());
    const resizing = ref(false);
    const foldHint = ref(false);   // 끄는 중 — 놓으면 접힘
    const sbW = ref(15);   // 편집기 세로 스크롤바 폭 — 꼭지를 그 앞에 둔다
    const panelVars = computed(() => ({ '--panel-w': `${panel.value.w}px`, '--panel-h': `${(panel.value.h * 100).toFixed(1)}%`, '--sb-w': `${sbW.value}px` }));
    const splitTip = computed(() => (stacked.value ? '끌어서 AI 작업 창 높이 조절 · 누르면 접기/펴기' : '끌어서 AI 작업 창 폭 조절 · 끝까지 밀면 접기 · 두 번 누르면 기본 폭'));
    const savePanel = () => writePanel(panel.value);
    function setFold(min) { if (panel.value.min !== min) { panel.value = { ...panel.value, min }; savePanel(); } }
    function pickTab(id) { s.tab = id; if (stacked.value) setFold(false); }
    function resetPanel() { panel.value = { ...panel.value, w: PANEL.w, h: PANEL.h, min: false }; savePanel(); }

    // ── 오른쪽 창 접기(넓은 창): 꼭지(edge-ai)를 누르면 고정 ↔ 접힘. 접힌 동안 꼭지·화면 오른쪽 끝에 마우스를 대면 잠깐 펼침(peek 'hover' — 창 밖으로 나가면 접음),
    // 다른 곳에서 패널을 부르면(결과 보기·변경 요청 열기·이력 알약 등) 펼쳐 둠(peek 'held' — 창 밖을 누르거나 Esc, 창에 들어왔다 나가면 접음).
    // 창 안에서 글을 쓰는 중(입력 칸에 포커스)이면 접지 않는다
    const folded = computed(() => !stacked.value && !panel.value.pin);
    const peek = ref(null);
    const panelEl = ref(null);
    let peekTimer = 0; let overPanel = false;
    function onViewportLeave(e) {
      if (!props.active) return;
      if (e?.type === 'pointerleave' && e.pointerType !== 'mouse') return;
      overPanel = false;
      clearTimeout(peekTimer); peekTimer = 0;
      edgeStop();
      if (peek.value === 'hover') closePeek();
    }
    function openPeek(kind = 'held') { clearTimeout(peekTimer); peekTimer = 0; if (folded.value && !peek.value) peek.value = kind; }
    function closePeek() { clearTimeout(peekTimer); peekTimer = 0; peek.value = null; edgeStop(); }
    // 화면 오른쪽 끝(접힌 동안): 마우스를 편집 영역 오른쪽 끝 EDGE px(위 막대 아래 높이 전체 — 편집기 iframe 안도 본다)에 200ms 두면 꼭지에 올린 것처럼 펼침.
    // 스크롤바 가운데는 비워 두려고 바깥 6px 만 본다. 단추를 누른 채(끌기·스크롤바)이거나 누른 뒤·접은 뒤에는 한 번 끝을 벗어나야 다시 연다(edgeLatch)
    const EDGE = 6;
    let edgeTimer = 0; let edgeLatch = false;
    function edgeStop() { clearTimeout(edgeTimer); edgeTimer = 0; edgeLatch = true; }
    function edgeSense(e, x, y) {
      const lay = x >= innerWidth - 40 ? panelEl.value?.parentElement?.getBoundingClientRect() : null;
      if (!lay || x < lay.right - EDGE || x > lay.right || y < lay.top || y >= lay.bottom) { clearTimeout(edgeTimer); edgeTimer = 0; edgeLatch = false; return; }
      if (e.buttons) { edgeStop(); return; }
      if (edgeLatch || edgeTimer || !folded.value || peek.value) return;
      edgeTimer = setTimeout(() => { edgeTimer = 0; openPeek('hover'); }, 200);
    }
    function onHostMove(e) {
      if (!props.active || e.pointerType !== 'mouse' || stacked.value) return;
      if (e.target.closest?.('.floatwin, .toasts, dialog')) { clearTimeout(edgeTimer); edgeTimer = 0; return; }
      edgeSense(e, e.clientX, e.clientY);
    }
    function onFrameMove(e) {
      if (!props.active || e.pointerType !== 'mouse' || stacked.value) return;
      const f = editorEl.value?.querySelector('iframe'); const r = f && e.clientX >= (e.view?.innerWidth || 0) - 40 ? f.getBoundingClientRect() : null;
      edgeSense(e, r ? r.left + e.clientX : -1, r ? r.top + e.clientY : -1);
    }
    const typingIn = (el) => { const a = document.activeElement; return !!el && !!a && el.contains(a) && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable); };
    function onTabEnter(e) {
      if (!folded.value || peek.value || e.pointerType !== 'mouse') return;
      clearTimeout(peekTimer); peekTimer = setTimeout(() => openPeek('hover'), 140);
    }
    function onTabLeave() { if (!peek.value) { clearTimeout(peekTimer); peekTimer = 0; } }
    function onPanelEnter(e) {
      if (e.pointerType !== 'mouse') return;
      overPanel = true;
      if (peek.value) { clearTimeout(peekTimer); peekTimer = 0; peek.value = 'hover'; }
    }
    function onPanelLeave(e) {
      if (e.pointerType !== 'mouse') return;
      overPanel = false;
      if (peek.value !== 'hover') return;
      clearTimeout(peekTimer); peekTimer = setTimeout(() => { peekTimer = 0; if (!overPanel && !resizing.value && !typingIn(panelEl.value)) peek.value = null; }, 380);
    }
    // 마우스로 펼친 창: 입력 칸에서 나가면(편집기를 누름 등) 마우스도 밖이면 접는다(다른 곳이 부른 창은 밖을 누르거나 Esc 로)
    function onPanelFocusOut() { setTimeout(() => { if (peek.value === 'hover' && !overPanel && !panelEl.value?.contains(document.activeElement)) closePeek(); }, 0); }
    function togglePin() {
      panel.value = { ...panel.value, pin: folded.value };   // 접힘(펼쳐 보는 중 포함) → 고정, 고정 → 접힘
      savePanel(); closePeek();
    }
    const edgeTip = computed(() => (!folded.value ? 'AI 작업 창 접기' : peek.value ? '누르면 고정' : 'AI 작업 창 — 올리거나 화면 오른쪽 끝에 대면 잠깐 열림 · 누르면 고정'));
    // 꼭지 [AI 작업]의 수: 확인 필요(내 차례 — 파란 테두리) · 처리 중(보라, 움직임) · 응답 대기(은은한 붉은 톤) — ui.js requestGlance(docs/UI_TERMS.md §6)
    // 다른 곳에서 패널을 부름(탭·결과·변경 요청·검토 요청 창, 같은 것을 다시 부르면 ui.js callPanel 의 panelPing) → 접힌 패널을 펼쳐 둔다. 좁은 창이면 접힌 패널(탭 줄만)을 편다
    function reveal() { if (stacked.value) setFold(false); else openPeek('held'); }
    let quietTab = false;   // 화면이 저절로 바꾼 탭(메모가 숨어 검토 탭으로 — syncRail)은 패널을 펼치지 않는다
    watch(() => [s.tab, s.activeRid, s.activeCid, s.crOpen, s.submitOpen, s.panelPing], (n, o) => {
      if (quietTab) { quietTab = false; return; }
      if (n.some((v, i) => v !== o[i] && v != null && v !== false)) reveal();
    });
    function onAnnClick(p) { if (p?.viaMark && (p.kind === 'change' || !s.railOpen)) reveal(); }
    // 창 밖을 누르면 펼쳐 둔 패널을 접는다(떠 있는 창·메뉴·문서 옆 메모를 누를 때는 그대로 — 메모의 [결과 보기] 등이 다시 부른다)
    function onDownOutside(e) {
      if (!props.active) return;
      edgeStop();
      if (!peek.value || panelEl.value?.contains(e.target) || e.target.closest?.('.floatwin, .toasts, dialog, .barmore, .doc-view-options, .railover, .tour')) return;
      closePeek();
    }
    // iframe의 누름은 바깥 문서로 전달되지 않으므로 열린 문서 메뉴를 여기서도 접는다.
    let frameDoc = null;
    function onFrameDown(e) {
      if (!props.active) return;
      // 리본 [기관 서식] 단추 누름은 그 단추의 동작(agency-learn — 열기·닫기)에 맡긴다(여기서 먼저 닫으면 다시 열려 닫을 수 없다)
      if (moreOpen.value && !(moreOpen.value === 'macros' && e?.target?.closest?.(AGENCY_CMD))) closeMore();
      edgeStop();
      if (peek.value) closePeek();
    }
    const editorOfficeKeys = inject('officeKeyboard');
    const onFrameKey = e => { if (props.active) editorOfficeKeys(e); };
    const onFrameFocus = e => { if (props.active && isTyping(e.target)) lastWorkInput = null; };
    // 편집기 틀 안의 Ctrl/⌘+S: 편집기 단축키(file:save → coworkFiles.run)가 먼저 받는다. 편집기가 막지 않은 채 지나간 것(대화상자·도구 막대 포커스 등)만
    // 여기서 저장하고 브라우저 기본 '페이지 저장'을 막는다(창 거품 단계 — 편집기 처리 뒤)
    let frameWin = null;
    const onFrameSaveKey = e => {
      if (!props.active || e.defaultPrevented || e.isComposing || !isSaveKey(e)) return;
      e.preventDefault();
      saveShortcut();
    };
    function hookFrame() {
      let doc = null; try { doc = editorEl.value?.querySelector('iframe')?.contentDocument || null; } catch { doc = null; }
      if (doc === frameDoc) return;
      frameDoc?.removeEventListener('pointerdown', onFrameDown, true); frameDoc?.removeEventListener('pointermove', onFrameMove, true);
      frameDoc?.removeEventListener('keydown', onFrameKey, true);
      frameDoc?.removeEventListener('focusin', onFrameFocus, true);
      frameWin?.removeEventListener('keydown', onFrameSaveKey);
      frameDoc = doc; frameWin = doc?.defaultView || null; frameWin?.addEventListener('keydown', onFrameSaveKey); frameDoc?.addEventListener('pointerdown', onFrameDown, true); frameDoc?.addEventListener('pointermove', onFrameMove, { capture: true, passive: true });
      frameDoc?.addEventListener('keydown', onFrameKey, true);
      frameDoc?.addEventListener('focusin', onFrameFocus, true);
    }
    let foldTimer = 0;
    watch(folded, (f) => { if (!f) closePeek(); clearTimeout(foldTimer); foldTimer = setTimeout(measureOver, 220); });

    // ── 문서 옆 메모(검토 표시 — 메모·AI 작업·제안·남의 수정 중): 편집기 쪽 오른쪽 여백 위에 겹쳐(한/글처럼), 하나씩 끌어 어디로든 옮길 수 있다(rail.js) ──
    // 상단 보기 메뉴·꼭지 '메모'로 켜고 끈다. s.railOpen = 메모가 지금 보이나(아니면 편집기 표식을 누를 때 패널 '검토' 탭이 대신 — editor.js·panels.js)
    const memosOn = computed(() => panel.value.rmode !== 'off');
    const railOver = computed(() => !!s.railOpen);
    function syncRail() {
      const open = railVisible(panel.value.rmode, { stacked: stacked.value });
      if (open === s.railOpen) return;
      s.railOpen = open;
      // 메모가 숨으면 고정해 둔 패널·좁은 창의 아래 패널은 검토 탭으로 — 탭만 바꾸고 접어 둔 패널을 저절로 펼치지 않는다
      if (!open && !folded.value && s.tab !== 'review') { quietTab = true; s.tab = 'review'; }
    }
    function toggleMemos() { panel.value = { ...panel.value, rmode: memosOn.value ? 'off' : 'margin' }; savePanel(); syncRail(); }
    watch(stacked, () => { if (props.active) syncRail(); });
    // 끌어 옮긴 메모 자리(rail.js 가 d.s.memoPos 에 두고 이 브라우저에 기억 — view.js readMemoPos)
    if (!s.memoPos) s.memoPos = readMemoPos(s.id);
    const movedMemos = computed(() => Object.keys(s.memoPos || {}).length);
    function resetMemoPos() { s.memoPos = {}; writeMemoPos(s.id, {}); }
    // 메모 자리(편집기 iframe 안을 잰다 — 같은 출처): 겹침 층 = 문서 스크롤 칸(왼쪽 세로 눈금자·위 도구 막대 빼고), 메모 칸 = 보이는 쪽 오른쪽 끝 옆(view.js marginBox).
    // 강조 자리·창 폭이 바뀔 때와 1초마다
    const over = ref(null);
    function measureOver() {
      if (!props.active) return;
      const host = editorEl.value; const f = host?.querySelector('iframe');
      let doc = null; try { doc = f?.contentDocument; } catch { /* 다른 출처(원격 편집기) */ }
      const sc = doc?.getElementById('scroll-container');
      if (f && sc) { const sb = Math.max(0, Math.round(sc.offsetWidth - sc.clientWidth - sc.clientLeft)); if (sb !== sbW.value) sbW.value = sb; }
      if (!railOver.value) return;
      let next;
      const reserve = stacked.value ? 0 : 30;   // 오른쪽 끝 꼭지(AI 작업·메모) 자리는 비운다
      if (!f || !sc) next = marginBox({ width: (host?.clientWidth || 0) - 16, page: null, left: 0, right: 16, reserve }, panel.value.r);
      else {
        const r = sc.getBoundingClientRect();
        const left = r.left + sc.clientLeft;
        let right = -Infinity;
        for (const c of doc.querySelectorAll('#scroll-content .document-page-canvas, #scroll-content .page-placeholder')) {
          const b = c.getBoundingClientRect();
          if (b.width && b.bottom > r.top && b.top < r.bottom) right = Math.max(right, b.right);
        }
        const top = r.top + sc.clientTop;
        next = marginBox({ width: sc.clientWidth, page: Number.isFinite(right) ? right - left : null, left, right: f.clientWidth - (left + sc.clientWidth), top, bottom: f.clientHeight - (top + sc.clientHeight), reserve }, panel.value.r);
      }
      next.top += host?.offsetTop || 0;   // 편집기 위 띠(남은 수정본)가 있으면 그만큼 아래
      const o = over.value;
      if (!o || ['top', 'bottom', 'left', 'right'].some((k) => o[k] !== next[k]) || ['left', 'width', 'limit'].some((k) => o.col[k] !== next.col[k])) over.value = next;
    }
    const overStyle = computed(() => (over.value ? { top: `${over.value.top}px`, bottom: `${over.value.bottom}px`, left: `${over.value.left}px`, right: `${over.value.right}px` } : { visibility: 'hidden' }));
    let overTimer = null;
    watch(() => props.active && railOver.value, (on) => {
      clearInterval(overTimer); overTimer = null;
      if (!on) return;
      nextTick(measureOver); overTimer = setInterval(measureOver, 1000);
    }, { immediate: true });
    watch(() => [s.anchors, panel.value.w, leftover.value], () => { if (props.active && railOver.value) requestAnimationFrame(measureOver); });
    watch(() => ed.value?.ready, (r) => { if (r) { hookFrame(); nextTick(measureOver); } });

    /** 경계선 끌기 — 오른쪽 창 폭(넓은 창 — 끝까지 밀면 접기)·높이(좁은 창) */
    function startResize(e) {
      if (e.button !== 0) return;
      const el = e.currentTarget; const layEl = el.closest('.v3layout'); const lay = layEl?.getBoundingClientRect(); const box = el.parentElement.getBoundingClientRect();
      if (!lay) return;
      e.preventDefault();
      try { el.setPointerCapture(e.pointerId); } catch { /* 잡지 못해도 끌기는 된다(끄는 동안 편집기 iframe 은 포인터를 받지 않는다) */ }
      const x0 = e.clientX; const y0 = e.clientY; const h0 = panel.value.h; const w0 = panel.value.w; let last = e; let moved = false; let raf = 0;
      const rawW = () => box.width + (x0 - last.clientX);
      const apply = () => {
        raf = 0;
        // 접히면 높이는 끌기 전 값으로 둔다(펼치면 그 높이로)
        if (stacked.value) panel.value = { ...panel.value, ...panelHeightFrom(box.height + (y0 - last.clientY), lay.height, h0) };
        else { panel.value = { ...panel.value, w: clampPanelW(rawW(), lay.width) }; foldHint.value = rawW() < PANEL.wFold; }
      };
      const move = (ev) => {
        last = ev;
        if (!moved && Math.abs(ev.clientX - x0) + Math.abs(ev.clientY - y0) < 4) return;
        moved = true; resizing.value = true;
        if (!raf) raf = requestAnimationFrame(apply);
      };
      const up = () => {
        el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
        if (raf) { cancelAnimationFrame(raf); apply(); }
        resizing.value = false; foldHint.value = false;
        if (moved && !stacked.value) {
          const v = panelWidthFrom(rawW(), lay.width, w0);
          panel.value = { ...panel.value, w: v.w, pin: v.pin ? panel.value.pin : false }; savePanel();
          if (!v.pin) closePeek();
        } else if (moved) savePanel();
        else if (stacked.value) setFold(!panel.value.min);   // 좁은 창: 경계선을 누르기만 하면 접기/펴기
      };
      el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    }
    function keyResize(e) {
      if (e.key === 'Home') { e.preventDefault(); resetPanel(); return; }
      if (stacked.value) {
        const dh = { ArrowUp: 0.05, ArrowDown: -0.05 }[e.key];
        if (dh) { e.preventDefault(); panel.value = { ...panel.value, h: clampPanelH((panel.value.min ? PANEL.hMin : panel.value.h) + dh), min: false }; savePanel(); }
        else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setFold(!panel.value.min); }
        return;
      }
      if (e.key === 'Enter') { e.preventDefault(); togglePin(); return; }
      const dw = { ArrowLeft: 1, ArrowRight: -1 }[e.key] * (e.shiftKey ? 80 : 24);
      if (dw) { e.preventDefault(); panel.value = { ...panel.value, w: clampPanelW(panel.value.w + dw, e.currentTarget.closest('.v3layout')?.clientWidth || 0) }; savePanel(); }
    }
    // 하나로 묶인 편집 메뉴와 서식은 모든 화면에서 기본으로 보인다.
    const mobileEnvironment = ref(isMobileDevice(window));
    function openMobileOptions() { documentAutomation()?.execute('tool:options', undefined, { allowDialog: true }); }
    const tools = inject('officeEditingRowVisible');
    const toggleTools = () => { tools.value = !tools.value; };
    watch([tools, () => ed.value?.ready], ([shown, ready]) => {
      if (ready) d.editor?.setChrome?.({ menu: shown, toolbar: shown });
    });

    const moreOpen = ref(null); const moreEl = ref(null); const popoverEl = ref(null);
    const ndsOpen = ref(false);   // [새 문서 기본 스타일] 창(new-doc-style.js, 2026-12-10)
    const statusTrigger = ref(null); const actionTrigger = ref(null);
    const optionsTrigger = ref(null);
    function openOptions() {
      closeMore();
      s.settingsOpen = true;
    }
    function closeOptions() {
      s.settingsOpen = false;
      nextTick(() => { if (props.active) optionsTrigger.value?.focus({ preventScroll: true }); });
    }
    function toggleMore(kind) {
      if (moreOpen.value === kind) { closeMore(true); return; }
      moreOpen.value = kind;
      if (kind === 'actions') readDocumentView();
      nextTick(() => { if (moreOpen.value === kind) popoverEl.value?.focus({ preventScroll: true }); });
    }
    function closeMore(restoreFocus = false) {
      const wasMacros = moreOpen.value === 'macros';
      const trigger = moreOpen.value === 'status' ? statusTrigger : actionTrigger;
      moreOpen.value = null;
      if (restoreFocus === true) nextTick(() => {
        if (!props.active || moreOpen.value) return;
        if (wasMacros) agencyRibbonButton()?.focus({ preventScroll: true }); // 패널을 연 리본 단추로
        else trigger.value?.focus({ preventScroll: true });
      });
    }
    function onDocDown(e) { if (props.active && moreOpen.value && !moreEl.value?.contains(e.target)) closeMore(); }
    function onMoreFocusOut(e) { if (e.relatedTarget && !moreEl.value?.contains(e.relatedTarget)) closeMore(); }
    // 다룰 곳(편집기·요청 창·첨부 칸) 밖에 파일을 놓아도 브라우저가 파일을 열어 화면을 떠나지 않게. 패널에 놓으면 첨부만
    const isFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
    function onWinDragOver(e) {
      if (!props.active) return;
      if (!isFiles(e)) return; const handled = e.defaultPrevented; e.preventDefault();
      if (!handled) e.dataTransfer.dropEffect = e.target.closest?.('.panel') ? 'copy' : 'none';
    }
    function onWinDrop(e) {
      if (!props.active) return;
      if (!isFiles(e) || e.defaultPrevented) { if (isFiles(e)) e.preventDefault(); return; }
      e.preventDefault();
      if (e.target.closest?.('.panel')) d.uploadFiles([...e.dataTransfer.files]);
    }
    function onBeforeUnload(e) {
      if (!preparedExit && (bodyNeedsSave() || hasUnsentInput())) {
        e.preventDefault(); e.returnValue = '';
      }
    }

    async function serverRestarting(msg) {
      if (msg.type !== 'server' || msg.action !== 'restarting') return;
      serverNotice.value = '관리자가 서버를 재시작합니다. 입력 중인 글을 저장하고 있습니다. 잠시 입력을 멈춰 주세요.';
      try { if (s.draft.dirty || s.draft.saving) await d.saveDraftNow(); } catch { /* 쓴 글은 편집기에 유지한다 */ }
      serverNotice.value = s.draft.dirty || s.draft.saving
        ? '서버 재시작 중입니다. 아직 저장하지 못한 글이 있으니 이 문서 창을 그대로 두세요.'
        : '서버 재시작 중입니다. 저장한 글은 유지되며 연결되면 계속 작업할 수 있습니다.';
    }
    function serverReconnected() {
      if (!serverNotice.value) return;
      serverNotice.value = s.draft.dirty || s.draft.saving ? '서버에 다시 연결했습니다. 상단에서 입력한 글의 저장 상태를 확인하세요.' : '';
    }
    const offs = [d.on('menu-action', p => { if (props.active) onMenuAction(p); }), d.on('editor-key', onEditorKey), d.on('ws', serverRestarting), d.on('reconnect', serverReconnected), d.on('annotation-click', onAnnClick)];

    // [hwpx-cowork] 2026-12-04 AI 리본 [기관 서식] 옆: 이 문서의 기관 서식 고르기 + 그 서식의 매크로 단추(사용자 지시 '기관 서식 옆에 select,
    // 고르면 오른쪽에 아이콘으로 매크로 이름'). 목록·지정·실행은 여기(웹)가 맡고 편집기 플러그인(setAgencyRibbon)은 리본 칸만 그린다.
    // 지정은 패널·문서 옵션의 고르기와 같은 PUT /agency-skill, 실행은 패널 단추와 같은 runSkillMacro.
    const agencyRib = { skills: [], assigned: null, standard: false, loaded: false };
    const agencyRibRequests = new AbortController();
    let agencyRibLoading = null;
    function agencyRibbonState() {
      if (!agencyEnabled.value || !agencyRib.loaded) return null;
      const list = agencyRib.skills.filter(agencyUsable);
      const a = agencyRib.assigned;
      if (a && !list.some(k => k.id === a.id)) list.unshift(a);
      const k = a ? documentSkill(agencyRib.skills.find(x => x.id === a.id) || a, a, s.id) : null;
      const macros = (k?.macros || []).map((m, index) => ({ index, name: String(m.name || m.kind), kind: String(m.kind || ''), ...(m.use ? { use: String(m.use) } : {}), ...(m.lead ? { lead: true } : {}), ...(m.label ? { label: String(m.label) } : {}) }));
      // [hwpx-cowork] 2026-12-20 표준서식도 서식묶음 하나 — 리본 고르기 목록 맨 앞(features.formatBundle 서버). 플러그인은 id 'standard' 를 그대로 돌려준다
      const std = !!state.config?.features?.formatBundle;
      return {
        skills: [...(std ? [{ id: STANDARD.id, name: STANDARD.name }] : []), ...list.map(x => ({ id: x.id, name: x.name + (x.macrosOnly ? ' (매크로 묶음)' : '') }))],
        assigned: a?.id || (std && agencyRib.standard ? STANDARD.id : null), version: k?.version || a?.version || 1, macros,
        canAssign: !!s.canEdit && !s.readOnly, writable: !!ed.value?.ready && !s.readOnly, busy: macroBusy.value,
        canLearn: chatTabOn(d), ...(k?.macrosOnly ? { styles: false } : {}),
      };
    }
    function pushAgencyRibbon() { try { s.editor?.setAgencyRibbon?.(agencyRibbonState()); } catch { /* 편집기 없음 */ } }
    // [hwpx-cowork] 2026-12-15 읽는 동안 다시 읽어 달라는 알림이 오면(skill 저장 직후 등) 끝난 뒤 한 번 더 읽는다 — 앞서 떠난 요청은 저장 전 목록일 수 있다
    let agencyRibAgain = false;
    function loadAgencyRibbon() {
      if (!agencyEnabled.value) { pushAgencyRibbon(); return Promise.resolve(); }
      if (agencyRibLoading) { agencyRibAgain = true; return agencyRibLoading; }
      agencyRibLoading = (async () => {
        do {
          agencyRibAgain = false;
          try {
            const [a, b] = await Promise.all([api(d.base + '/agency-skill', { signal: agencyRibRequests.signal }), api('/api/chat/skills', { signal: agencyRibRequests.signal })]);
            agencyRib.assigned = a?.skill || null; agencyRib.standard = !a?.skill && a?.standard === true; agencyRib.skills = b?.skills || []; agencyRib.loaded = true;
          } catch { /* 꺼짐·권한 — 리본 칸 없이 */ }
        } while (agencyRibAgain && !agencyRibRequests.signal.aborted);
        agencyRibLoading = null;
        pushAgencyRibbon();
      })();
      return agencyRibLoading;
    }
    async function assignAgencyFromRibbon(sid) {
      if (!(s.canEdit && !s.readOnly)) { toast('문서를 고칠 수 있는 사람만 기관 서식을 바꿀 수 있습니다', { kind: 'error' }); pushAgencyRibbon(); return; }
      const before = agencyRib.assigned; const beforeStd = agencyRib.standard;
      try {
        // [hwpx-cowork] 2026-12-20 리본 고르기의 '표준서식'(id 'standard') — 서식묶음 서버만(PUT sid 'standard')
        const std = sid === STANDARD.id;
        const r = await api(d.base + '/agency-skill', { method: 'PUT', body: std ? { sid: STANDARD.id, skill: STANDARD.id } : { sid: sid || null }, signal: agencyRibRequests.signal });
        agencyRib.assigned = r?.skill || (sid && !std ? agencyRib.skills.find(k => k.id === sid) || null : null);
        agencyRib.standard = !agencyRib.assigned && r?.standard === true;
        try { window.dispatchEvent(new CustomEvent(AGENCY_ASSIGNED_EVENT, { detail: { doc: s.id, skill: agencyRib.assigned || null, standard: agencyRib.standard } })); } catch { /* 무시 */ }
        pushAgencyRibbon();
        if (std) { toast(agencyRib.standard ? '이 문서의 기관 서식을 표준서식으로 지정했습니다' : '이 서버는 표준서식을 지정하지 못합니다', agencyRib.standard ? {} : { kind: 'error' }); return; }
        // [hwpx-cowork] 2026-12-07 지정한 skill 의 역할 스타일을 넣는다(기본 세트 문서 = 2번째부터, 그 밖 = 확인 뒤 2번째부터·취소면 맨 끝)
        let styles = null, pages = null;
        if (agencyRib.assigned && agencyRib.assigned.id !== before?.id) {
          try { styles = await addAgencyStyles({ skill: agencyRib.assigned, docBase: d.base, getAutomation: documentAutomation, signal: agencyRibRequests.signal }); }
          catch (e) { if (!agencyRibRequests.signal.aborted) toast('기관 서식은 지정했지만 스타일을 넣지 못했습니다: ' + e.message, { kind: 'error', ms: 6000 }); }
          // [hwpx-cowork] 2026-12-15 사용자 지시: 이어서 구역별 용지·여백을 묻고 넣는다(스타일 넣기처럼 — agency-macro-menu.js addAgencyPages)
          const a = agencyRib.assigned;
          try { pages = await addAgencyPages({ skill: documentSkill(agencyRib.skills.find(x => x.id === a.id) || a, a, s.id), getAutomation: documentAutomation, signal: agencyRibRequests.signal }); }
          catch (e) { if (!agencyRibRequests.signal.aborted) toast('기관 서식은 지정했지만 용지·여백을 넣지 못했습니다: ' + e.message, { kind: 'error', ms: 6000 }); }
        }
        if (!agencyRibRequests.signal.aborted) toast(assignedMessage(agencyRib.assigned, styles, pages));
      } catch (e) {
        if (agencyRibRequests.signal.aborted) return;
        agencyRib.assigned = before; agencyRib.standard = beforeStd;
        toast(e.message, { kind: 'error', ms: 6000 });
      }
      pushAgencyRibbon();
    }
    async function runAgencyFromRibbon(p) {
      if (macroBusy.value) return;
      if (!ed.value?.ready || s.readOnly) { toast('이 문서는 지금 고칠 수 없습니다', { kind: 'error' }); return; }
      const k = documentSkill(agencyRib.skills.find(x => x.id === p.sid), agencyRib.assigned, s.id);
      const index = Number(p.index);
      const m = k?.macros?.[index];
      if (!k || !m || Number(p.version) !== Number(k.version || 1)) {
        toast('기관 서식이 바뀌었습니다 — 리본을 새로 고쳤으니 다시 눌러 주세요', { kind: 'error' });
        await loadAgencyRibbon(); return;
      }
      macroBusy.value = true;
      try {
        await runSkillMacro(k, m, index, { getAutomation: documentAutomation, stillWritable: () => !!ed.value?.ready && !s.readOnly, signal: agencyRibRequests.signal });
      } catch (e) {
        if (agencyRibRequests.signal.aborted) return;
        // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 다른 창·사람이 skill 을 고쳐 서버가 앞 판이라고 답하면(409 STALE_SKILL) 리본을 새로 고친다(판 비교로 미리 걸러지지 않은 때)
        if (e.code === 'STALE_SKILL') { toast('기관 서식이 바뀌었습니다 — 리본을 새로 고쳤으니 다시 눌러 주세요', { kind: 'error' }); await loadAgencyRibbon(); return; }
        toast(e.message, { kind: 'error', ms: 6000 });
      } finally { macroBusy.value = false; }
    }
    // [hwpx-cowork] 2026-12-09 리본 [기관 서식 스타일] — 지정한 skill 의 역할 스타일을 바탕글 다음(2번째)부터 차례로(없는 것은 넣는다, Ctrl+Z 한 번)
    async function orderAgencyFromRibbon(p) {
      if (macroBusy.value) return;
      if (!ed.value?.ready || s.readOnly) { toast('이 문서는 지금 고칠 수 없습니다', { kind: 'error' }); return; }
      const a = agencyRib.assigned;
      if (!a || (p?.sid && p.sid !== a.id)) { toast(a ? '기관 서식이 바뀌었습니다 — 다시 눌러 주세요' : agencyRib.standard ? '표준서식은 스타일 넣기 단추가 없습니다 — AI 요청에는 표준서식으로 갑니다' : '먼저 이 문서의 기관 서식을 지정하세요', { kind: 'error' }); pushAgencyRibbon(); return; }
      const k = documentSkill(agencyRib.skills.find(x => x.id === a.id) || a, a, s.id);
      macroBusy.value = true;
      try {
        const msg = await orderAgencyStylesFor({ skill: k, docBase: d.base, getAutomation: documentAutomation, signal: agencyRibRequests.signal });
        if (msg && !agencyRibRequests.signal.aborted) toast(msg);
      } catch (e) {
        if (!agencyRibRequests.signal.aborted) toast(e.message, { kind: 'error', ms: 6000 });
      } finally { macroBusy.value = false; }
    }
    function onAgencyAssigned(e) {
      if (e.detail?.doc !== s.id) return;
      agencyRib.assigned = e.detail.skill || null; agencyRib.standard = !e.detail.skill && !!e.detail.standard;
      pushAgencyRibbon();
    }
    window.addEventListener(AGENCY_ASSIGNED_EVENT, onAgencyAssigned);
    // 다른 사람이 지정을 바꾸면(서버 알림 chat/agency-skill) 다시 읽고 패널·문서 옵션에도 알린다
    offs.push(d.on('ws', msg => {
      if (msg?.type !== 'chat') return;
      // [hwpx-cowork] 2026-12-15 skill 목록이 바뀌면(AI 가 이 대화에서 기관 서식을 배움·고침, 다른 창에서 만들기·지우기 — server/chat.js skillsChanged)
      // 리본 고르기 목록을 다시 읽는다(전에는 문서를 다시 열어야 보였다)
      if (msg.action === 'skills') { if (agencyEnabled.value) loadAgencyRibbon(); return; }
      if (msg.action !== 'agency-skill') return;
      loadAgencyRibbon().then(() => { try { window.dispatchEvent(new CustomEvent(AGENCY_ASSIGNED_EVENT, { detail: { doc: s.id, skill: agencyRib.assigned || null, standard: agencyRib.standard } })); } catch { /* 무시 */ } });
    }));
    watch(() => [agencyEnabled.value, !!ed.value?.ready], ([on, ready]) => { if (on && ready && !agencyRib.loaded) loadAgencyRibbon(); else pushAgencyRibbon(); }, { immediate: true });
    watch(() => [!!s.canEdit, !!s.readOnly, macroBusy.value], () => pushAgencyRibbon());
    // 패널을 닫으면 skill 목록을 다시 읽는다(학습·매크로 만들기로 새 skill 이 생겼을 수 있다)
    watch(moreOpen, (now, was) => { if (was === 'macros' && now !== 'macros' && agencyEnabled.value) loadAgencyRibbon(); });
    onBeforeUnmount(() => { agencyRibRequests.abort(); window.removeEventListener(AGENCY_ASSIGNED_EVENT, onAgencyAssigned); });
    s.railOpen = railVisible(panel.value.rmode, { stacked: stacked.value });
    let viewClosed = false; let connected = false;
    let lastWorkInput = null;
    function rememberWorkInput(event) {
      const input = event.target;
      if (input === handle?.frame?.()) lastWorkInput = null;
      else if (isTyping(input) && rootEl.value?.parentElement?.contains(input)) lastWorkInput = input;
    }
    async function restoreWorkFocus(canRestore) {
      if (!props.active || !canRestore()) return false;
      const input = lastWorkInput;
      if (input?.isConnected && !input.matches(':disabled') && rootEl.value?.parentElement?.contains(input)) {
        if (folded.value && panelEl.value?.contains(input)) { openPeek('held'); await nextTick(); }
        if (!props.active || !canRestore()) return false;
        if (!input.closest('[inert], [hidden]') && getComputedStyle(input).visibility === 'visible' && input.getClientRects().length) {
          input.focus({ preventScroll: true });
          if (document.activeElement === input) return true;
        }
      }
      return !s.settingsOpen && !!handle?.focusDocumentInput();
    }
    function activateView() {
      document.addEventListener('focusin', rememberWorkInput);
      addEventListener('keydown', onKey); addEventListener('resize', onResize); addEventListener('dragover', onWinDragOver); addEventListener('drop', onWinDrop);
      refreshAutomation(); addEventListener('focus', refreshAutomation); document.addEventListener('visibilitychange', refreshAutomation);
      automationPoll = setInterval(refreshAutomation, 15000);
      document.addEventListener('pointerdown', onDocDown, true); addEventListener('blur', closeMore);
      document.addEventListener('pointerdown', onDownOutside, true); document.addEventListener('pointermove', onHostMove, { capture: true, passive: true });
      document.documentElement.addEventListener('pointerleave', onViewportLeave);
      addEventListener('blur', onViewportLeave);
      onResize();
      if (connected) void readInitialTour();
    }
    function deactivateView() {
      clearInterval(automationPoll); automationPoll = null;
      clearTimeout(foldTimer); closeMore(); closePeek();
      document.removeEventListener('pointerdown', onDownOutside, true); document.removeEventListener('pointermove', onHostMove, true);
      document.documentElement.removeEventListener('pointerleave', onViewportLeave);
      removeEventListener('blur', onViewportLeave);
      removeEventListener('focus', refreshAutomation); document.removeEventListener('visibilitychange', refreshAutomation);
      document.removeEventListener('pointerdown', onDocDown, true); removeEventListener('blur', closeMore);
      document.removeEventListener('focusin', rememberWorkInput);
      removeEventListener('keydown', onKey); removeEventListener('resize', onResize); removeEventListener('dragover', onWinDragOver); removeEventListener('drop', onWinDrop);
    }
    watch(active, shown => {
      handle?.setForeground(shown);
      if (shown) activateView();
      else { deactivateView(); tourStartGeneration++; }
    }, { flush: 'post' });

    const discardLocalChanges = async () => {
      retainedSaves.discard(props.id);
      await handle?.cancelSave();
    };
    const session = { editTitle, backgroundSave, leaveTutorial, saveForClose, prepareClose, bodyNeedsSave, hasUnsentInput, discardLocalChanges, restoreWorkFocus, saveShortcut };
    onMounted(async () => {
      void refreshRecoveryFiles();
      officeDocs.set(props.id, session);
      addEventListener('beforeunload', onBeforeUnload);
      stackQuery.addEventListener('change', onStack);
      if (props.active) activateView();
      mount();
      await d.refresh();
      if (viewClosed) return;
      d.connect(); connected = true;
      try {
        const key = `hwpx.tutorial-recovery-notice:${props.id}`;
        const notice = sessionStorage.getItem(key); sessionStorage.removeItem(key);
        if (notice === 'AI_IN_FLIGHT') toast('진행 중인 AI 작업을 다시 보내지 않도록 요청 전 단계로 돌아왔습니다.');
      } catch { /* 알림 저장을 사용할 수 없어도 복구한 문서는 엽니다. */ }
      if (props.active) void readInitialTour();
    });
    // ── 체험(공모전 체험 계정 — server/tutorial.js·web/tutorial.js) ──
    // [체험 안내]는 체험 문서(서버가 만든 사본 — info.tutorial)에서만. 다른 문서에서 누르면 엉뚱한 문서로 따라 하기가 열렸다
    const stateMeTutorial = computed(() => !!state.me?.tutorial);
    const tourOn = computed(() => !!s.info?.tutorialSession && !!s.info?.tutorialGuided);
    const tutorialSaving = ref(false);
    const tutorialItems = ref([]);
    const nextCourse = computed(() => nextTutorialId(s.info?.tutorialId, tutorialItems.value));
    async function refreshTutorialCatalog() {
      const catalog = await api('/api/tutorial');
      tutorialItems.value = catalog.items || [];
      if (state.me) state.me.tutorialIntroRequired = !!catalog.introRequired;
    }
    async function startNextTutorial() {
      if (!nextCourse.value || tutorialSaving.value) return;
      tutorialSaving.value = true;
      try {
        await refreshTutorialCatalog();
        if (!nextCourse.value) { location.hash = '#/tutorial'; return; }
        const next = await api('/api/tutorial/start', { method: 'POST', body: { tutorialId: nextCourse.value } });
        saveTour(next.guided ? { docId: next.docId, i: 0 } : null);
        location.hash = `#/doc/${next.docId}`;
      } catch (e) { toastError(e, '다음 튜토리얼을 열지 못했습니다: '); }
      finally { tutorialSaving.value = false; }
    }
    async function completeTutorial() {
      if (tutorialSaving.value) return false;
      tutorialSaving.value = true;
      try {
        await d.saveDraftNow();
        if (s.draft.dirty || s.draft.saving) throw new Error('편집 내용이 저장된 뒤 다시 완료해 주세요');
        const result = await api(`/api/tutorial/${props.id}/complete`, { method: 'POST', body: {} });
        clearTour(props.id); tour?.stop({ save: false }); tour = null;
        Object.assign(s.info, { tutorialSession: false, tutorialCompletedAt: result.completedAt });
        await refreshTutorialCatalog().catch(() => { });
        await d.refresh().catch(() => { });
        toast('튜토리얼을 완료해 내 문서함에 저장했습니다');
        return true;
      } catch (e) { toastError(e, '튜토리얼을 저장하지 못했습니다: '); return false; }
      finally { tutorialSaving.value = false; }
    }
    let tour = null; let tutorialClosed = false; let tourStartGeneration = 0; const tourPaused = ref(false);
    let tourRead = false;
    async function readInitialTour() {
      if (!tourOn.value || tour || tourRead) return;
      tourRead = true;
      try {
        await loadTour(props.id);
        if (tutorialClosed || !props.active) { tourRead = false; return; }
        const showIntro = state.tutorialIntroDocId === props.id;
        const resume = state.tutorialResumeDocId === props.id;
        if (resume) state.tutorialResumeDocId = null;
        if (showIntro) state.tutorialIntroDocId = null;
        await startTourHere({ showIntro, resume });
      } catch (e) { tourPaused.value = true; toastError(e, '안내 진행 정보를 읽지 못했습니다: '); }
    }
    async function startTourHere({ showIntro = false, resume = false } = {}) {
      const generation = ++tourStartGeneration;
      for (let k = 0; k < 150 && !(s.editor?.ready && s.paragraphs?.length) && !tutorialClosed && props.active && generation === tourStartGeneration; k++) await new Promise((r) => setTimeout(r, 200));
      if (tutorialClosed || !props.active || !tourOn.value || generation !== tourStartGeneration) { if (!tour) tourRead = false; return; }
      if (!(s.editor?.ready && s.paragraphs?.length)) { tourPaused.value = true; toast('편집기가 아직 준비되지 않았습니다. 준비된 뒤 [튜토리얼 계속하기]를 눌러 주세요.'); return; }
      if (tour) tour.stop();
      const m = await import('./tutorial.js');
      await refreshTutorialCatalog().catch(() => { tutorialItems.value = []; });
      if (tutorialClosed || !props.active || !tourOn.value || generation !== tourStartGeneration) { if (!tour) tourRead = false; return; }
      const saved = m.tourState(props.id);
      if (saved?.ctx?.guidePaused && !resume) { tourPaused.value = true; return; }
      if (saved?.ctx) saved.ctx.guidePaused = false;
      tourPaused.value = false;
      tour = m.runTour({
        d, docId: props.id, host: rootEl.value.parentElement, topBar: document.querySelector('[data-testid="office-primary-row"]'), me: state.me, config: state.config, showIntro, onComplete: completeTutorial,
        onReload: () => emit('restore', props.id),
        onRestore: async value => {
          tour = null;
          if (value.recoveryFallback?.reason === 'AI_IN_FLIGHT') {
            try { sessionStorage.setItem(`hwpx.tutorial-recovery-notice:${props.id}`, 'AI_IN_FLIGHT'); } catch { /* 알림만 생략 */ }
          }
          emit('restore', props.id);
        },
        onNext: nextCourse.value ? startNextTutorial : null, onEnd: ({ done }) => {
          tour = null; tourPaused.value = !done;
          if (!done) toast('안내를 닫았습니다. 자유롭게 편집한 뒤 [튜토리얼 계속하기]로 이어가세요.');
        }
      });
    }
    async function openTour() {
      tour?.stop(); tour = null;
      try { await loadTour(props.id); await startTourHere({ resume: true }); }
      catch (e) { tourPaused.value = true; toastError(e, '튜토리얼 안내를 다시 열지 못했습니다: '); }
    }
    onBeforeUnmount(() => {
      viewClosed = true;
      recoveryRequests.abort();
      tutorialClosed = true;
      tourStartGeneration++;
      automationClosed = true; clearInterval(automationPoll); clearInterval(overTimer); clearTimeout(peekTimer); clearTimeout(edgeTimer); clearTimeout(foldTimer);
      deactivateView();
      try {
        frameDoc?.removeEventListener('pointerdown', onFrameDown, true);
        frameDoc?.removeEventListener('pointermove', onFrameMove, true);
        frameDoc?.removeEventListener('keydown', onFrameKey, true);
        frameDoc?.removeEventListener('focusin', onFrameFocus, true);
        frameWin?.removeEventListener('keydown', onFrameSaveKey);
      } catch { /* 편집기 창이 이미 없음 */ }
      stackQuery.removeEventListener('change', onStack);
      removeEventListener('beforeunload', onBeforeUnload);
      if (officeDocs.get(props.id) === session) officeDocs.delete(props.id);
      try { tour?.stop(); } catch { /* 없음 */ }
      for (const off of offs) off();
      try { handle?.destroy(); } catch { /* 이미 없음 */ }
      d.close();
      if (window.__doc === d) delete window.__doc;
    });
    return {
      ndsOpen, newDocStyleOn,   // [새 문서 기본 스타일](2026-12-10)
      d, s, ed, rootEl, editorEl, active, ICON, browserPersonal: !!state.me?.browserPersonal, recoveryFiles, canRename, titleEdit, titleInp, titleSlot, titleBusy, editTitle, onTitleKey, saveTitle, rebasing, carrying, saving, tabs, curTab, composerTitle, chip, compactStatus, liveToggle, liveOn, liveSwitchTip, toggleLiveSave, behind, behindTip, verLabel, verTitle, localTip, localLabel, unsupportedTip, people, present, agentLabel, crChip, crChipTip, myRole, isAdmin, showAdmin, serverNotice,
      agentTip, stacked, panel, panelVars, resizing, foldHint, splitTip, pickTab, startResize, resetPanel, keyResize, moreOpen, moreEl, popoverEl, statusTrigger, actionTrigger, optionsTrigger, openOptions, closeOptions, toggleMore, closeMore, onMoreFocusOut, tools, toggleTools, mobileEnvironment, openMobileOptions,
      macroPlace, agencyEnabled, documentAutomation, learnMacro, learnAgencySkill,
      folded, peek, panelEl, openPeek, togglePin, edgeTip, aiGlance, onTabEnter, onTabLeave, onPanelEnter, onPanelLeave, onPanelFocusOut,
      memosOn, toggleMemos, movedMemos, resetMemoPos, railOver, over, overStyle,
      documentView, toggleDocumentView,
      realtime, liveMode, liveDoc, saveTip, leftover, loBusy, loConfirm, loMsg, VIEW_LABEL,
      retrySave, keepMine, carryMine, rebase, openSubmit, openCr, openDocumentHelp, agentHelpHash, saveHangul, mergeLeftover, closeLeftover, remount, go, clip,
      tourOn, tourPaused, openTour, tutorialSaving, completeTutorial, startNextTutorial, nextCourse, stateMeTutorial,
    };
  },
};

const App = {
  components: { GenofficeView: GenofficeViewAsync, Login, DocList, DocView, HelpDialog, AdminServerPanel, TutorialMenu, AdminTokenNotice, TutorialAsk, MotionStudioDialog },
  template: `<div class="app office-app">
    <Login v-if="!state.me && ready"/>
    <header v-if="state.me" class="office-bar" aria-label="문서 작업 공간" data-testid="office-primary-row" :inert="introOpen">
      <div class="office-product-menu-wrap" ref="productMenuWrap">
        <button ref="productMenuButton" type="button" class="office-action office-app-menu" data-testid="office-app-menu"
          :disabled="windowClosing" :aria-expanded="productMenuOpen" aria-controls="office-product-menu" aria-label="HWPX Cowork 메뉴" title="HWPX Cowork 메뉴" @click="productMenuOpen = !productMenuOpen"><img class="office-product-icon" src="/icons/icon-128.png" width="24" height="24" alt=""></button>
        <div v-show="productMenuOpen" id="office-product-menu" class="office-product-menu" data-testid="office-product-menu">
          <!-- 2026-12-02 사용자 지시: 문서함 머리줄 오른쪽(관리자·튜토리얼·시작 안내·사용 설명서·나가기)·막대의 ✦ 반영 효과·'…'(앱 메뉴)를
               이 메뉴 하나로 모았다. 겹치던 '문서함'(바로 옆 탭)은 뺐고, 글 끝 '…'은 붙이지 않는다. 실행기 관리는 Windows 앱(AI 지원)에서만. -->
          <button v-if="hasRunnerManager" type="button" class="office-menu-ai" data-testid="cowork-runners" @click="openRunnerManager"><span aria-hidden="true">✦</span>실행기 관리</button>
          <button v-if="state.me.role==='admin' && !state.me.browserPersonal" type="button" data-testid="admin-list" @click="openAdminPage">관리자</button>
          <button type="button" data-testid="cowork-motion-studio" @click="openMotionSettings">반영 효과</button>
          <hr>
          <button v-if="state.me.tutorial" type="button" class="office-menu-tutorial" data-testid="cowork-tutorial" @click="openTutorial">튜토리얼</button>
          <button type="button" data-testid="help-list" @click="openManual">사용 설명서</button>
          <a href="/onboarding.html?next=%2F%3Fteaser%3D0" data-testid="onboarding-list" @click="closeProductMenu()">시작 안내</a>
          <button type="button" data-testid="cowork-intro" @click="openIntro">소개 영상</button>
          <hr>
          <a href="https://github.com/nagmint12/hwpxcowork/releases/latest" target="_blank" rel="noopener" data-testid="cowork-download" @click="closeProductMenu(true)">{{ desktop ? '최신 버전 받기' : '앱 다운로드' }}</a>
          <a href="https://github.com/nagmint12/hwpxcowork#readme" target="_blank" rel="noopener" @click="closeProductMenu(true)">HWPX Cowork 정보</a>
          <button v-if="hasApplicationMenu" type="button" data-testid="office-native-menu" @click="openApplicationMenu">전체 메뉴<kbd>Alt</kbd></button>
          <template v-if="!state.me.browserPersonal"><hr><button type="button" data-testid="cowork-logout" @click="closeProductMenu(); logout()">나가기</button></template>
        </div>
      </div>
      <button ref="homeButton" type="button" class="office-action office-library-home" data-testid="office-library" :aria-current="isLibrary ? 'page' : null"
        :disabled="windowClosing" title="문서함 (메인 화면)" aria-label="문서함 (메인 화면)" @click="goLibrary"><span class="ic" aria-hidden="true" v-html="ICON.folder"></span><span class="office-action-text toolbar-label">문서함</span></button>
      <div v-if="tabs.items.length" class="office-tab-region"><div ref="tabList" class="office-tablist" role="tablist" aria-label="열린 문서" aria-orientation="horizontal" @wheel="scrollTabs" @keydown="onTabKey">
        <div v-for="tab in tabs.items" :key="tab.id" role="presentation" class="office-tab-item" :class="{selected: tab.id === docId, 'ai-active': tab.aiPhase === 'run' || tab.aiPhase === 'wait'}">
          <button type="button" class="office-tab" role="tab" :id="tabId(tab.id)" :aria-selected="tab.id === docId" :aria-controls="panelId(tab.id)" :tabindex="tab.id === tabStopId ? 0 : -1"
            data-testid="office-tab" :data-doc-id="tab.id" :title="tabLabel(tab)" :aria-label="tabLabel(tab)" :aria-busy="tab.closing || tab.saving || reviewedSavings.has(tab.id)" :disabled="windowClosing" @click="clickTab(tab, $event)" @keydown.f2.prevent="renameActiveTab(tab)">
            <span class="office-tab-icon" aria-hidden="true" v-html="ICON.file"></span>
            <span class="office-tab-name" :class="{ split: officeNames.get(tab.id)?.prefix, editable: tab.id === docId && tab.canRename }"
              :title="tab.id === docId && tab.canRename ? tab.title + ' · 클릭하여 제목 변경 (F2)' : undefined" :data-testid="tab.id === docId ? 'doc-title' : undefined">
              <template v-if="officeNames.get(tab.id)?.prefix"><span class="office-tab-prefix"><span class="toolbar-label">{{ officeNames.get(tab.id).prefix }}</span></span><span class="office-tab-suffix"><span class="toolbar-label">{{ officeNames.get(tab.id).suffix }}</span></span></template>
              <span v-else class="toolbar-label">{{ tab.title }}</span>
            </span>
            <span v-if="officeNames.get(tab.id)?.duplicate" class="office-tab-number" aria-hidden="true">{{ officeNames.get(tab.id).duplicate }}</span>
            <span v-if="tab.aiPhase" class="office-tab-ai" aria-hidden="true">AI</span>
            <span v-if="tab.failed || tab.unavailable" class="office-tab-state failed" aria-hidden="true">!</span><span v-else-if="tab.dirty" class="office-tab-state" aria-hidden="true">●</span>
          </button>
          <span :id="tabId(tab.id) + '-rename'" class="office-tab-title-slot"></span>
          <button type="button" class="office-tab-close" tabindex="-1" data-testid="office-tab-close" :data-doc-id="tab.id" :disabled="tab.closing || windowClosing"
            :title="tab.closing ? '저장 중' : '탭 닫기'" :aria-label="tab.title + ' 탭 닫기'" @click="closeTab(tab.id, true)">
            <span v-if="tab.closing" class="spin dark" aria-hidden="true"></span><span v-else class="ic" aria-hidden="true" v-html="ICON.x"></span>
          </button>
        </div>
      </div></div>
      <!-- 2026-12-07 휴대전화 폭(560px 이하): 탭 줄에는 지금 문서 탭만 넓게 두고(이름이 't…'로 잘리고 앞 탭이 화면 밖으로 밀리던 것), 열린 문서는 이 단추의 목록에서 고른다 -->
      <div v-if="tabs.items.length" ref="tabSwitchWrap" class="office-tab-switch-wrap">
        <button type="button" class="office-action office-tab-switch" data-testid="office-tab-switch" :disabled="windowClosing" :aria-expanded="tabSwitchOpen ? 'true' : 'false'" aria-controls="office-tab-switch-menu"
          :aria-label="'열린 문서 ' + tabs.items.length + '개'" :title="'열린 문서 ' + tabs.items.length + '개'" @click="tabSwitchOpen = !tabSwitchOpen"><span class="office-tab-count">{{ tabs.items.length }}</span></button>
        <div v-show="tabSwitchOpen" id="office-tab-switch-menu" class="office-product-menu office-tab-switch-menu" data-testid="office-tab-switch-menu">
          <div v-for="tab in tabs.items" :key="tab.id" class="office-tab-switch-row" :class="{ selected: tab.id === docId }">
            <button type="button" class="office-tab-switch-pick" :aria-current="tab.id === docId ? 'page' : null" :title="tabLabel(tab)" @click="tabSwitchOpen = false; activateTab(tab.id)">
              <span class="office-tab-icon" aria-hidden="true" v-html="ICON.file"></span><span class="office-tab-switch-name">{{ tab.title }}</span>
              <span v-if="tab.aiPhase" class="office-tab-ai" aria-hidden="true">AI</span><span v-if="tab.failed || tab.unavailable" class="office-tab-state failed" aria-hidden="true">!</span><span v-else-if="tab.dirty" class="office-tab-state" aria-hidden="true">●</span></button>
            <button type="button" class="office-tab-switch-close" :disabled="tab.closing || windowClosing" :title="tab.closing ? '저장 중' : '탭 닫기'" :aria-label="tab.title + ' 탭 닫기'" @click="closeTab(tab.id, true)">
              <span v-if="tab.closing" class="spin dark" aria-hidden="true"></span><span v-else class="ic" aria-hidden="true" v-html="ICON.x"></span></button>
          </div>
          <!-- 휴대전화 폭에서는 막대의 [새 문서]·[파일 열기]를 숨기고(탭 이름 자리) 여기서 고른다 -->
          <hr/>
          <button type="button" class="office-tab-switch-action" data-testid="office-tab-switch-new" :disabled="windowClosing" @click="tabSwitchOpen = false; newDocument()"><span class="ic" aria-hidden="true" v-html="ICON.plus"></span>새 문서</button>
          <button type="button" class="office-tab-switch-action" data-testid="office-tab-switch-open" :disabled="opening || windowClosing" @click="tabSwitchOpen = false; pickFiles()"><span class="ic" aria-hidden="true" v-html="ICON.file"></span>파일 열기</button>
        </div>
      </div>
      <button type="button" class="office-action" data-testid="office-new-document" :disabled="windowClosing" title="새 문서" aria-label="새 문서" @click="newDocument"><span class="ic" aria-hidden="true" v-html="ICON.plus"></span></button>
      <button type="button" class="office-action" data-testid="office-open-files" :disabled="opening || windowClosing" :aria-busy="opening" :title="openFilesTip" @click="pickFiles">
        <span v-if="opening" class="spin dark" aria-hidden="true"></span><span v-else class="ic" aria-hidden="true" v-html="ICON.file"></span><span class="office-action-text toolbar-label">파일 열기</span></button>
      <input ref="fileInput" type="file" :accept="(hwpAllowed(state) ? '.hwpx,.hwp' : '.hwpx') + officeOpenAccept() + pdfAccept(officeOpenAccept())" multiple hidden data-testid="office-file-input" @change="filesPicked"/>
      <small v-if="opening" class="office-visually-hidden" role="status">파일 여는 중…</small>
      <div id="office-document-controls" :inert="windowClosing || !!tabs.find(docId)?.closing"></div>
      <office-theme-picker></office-theme-picker>
    </header>
    <aside v-if="closeIssue" class="office-close-problem" data-testid="office-close-problem" :data-doc-id="closeIssue.id" aria-label="탭 닫기 확인" @keydown.esc.stop.prevent="cancelCloseIssue">
      <div class="office-close-message" role="status">
        <strong>‘{{ closeIssue.title }}’</strong>
        <template v-if="discardConfirm"> 이 탭에서 저장되지 않은 변경과 작성 중인 내용을 버리고 닫을까요?</template>
        <template v-else> 탭을 닫기 전에 저장을 마치지 못했습니다. 작성한 내용은 탭에 남아 있습니다.<span v-if="closeIssue.message" class="office-close-detail">{{ closeIssue.message }}</span></template>
      </div>
      <div class="office-close-actions" v-if="discardConfirm">
        <button ref="cancelDiscard" type="button" class="small" data-testid="office-close-cancel" @click="cancelCloseIssue">취소</button>
        <button type="button" class="small danger" data-testid="office-close-discard-confirm" :disabled="windowClosing" @click="discardFailedTab">변경 버리고 닫기</button>
      </div>
      <div class="office-close-actions" v-else>
        <button ref="retryButton" type="button" class="small" data-testid="office-close-retry" :disabled="windowClosing" @click="retryCloseIssue">저장 재시도</button>
        <button type="button" class="small" data-testid="office-close-discard" :disabled="windowClosing" @click="askDiscard">변경 버리고 닫기…</button>
        <button type="button" class="small" data-testid="office-close-cancel" @click="cancelCloseIssue">취소</button>
      </div>
    </aside>
    <div v-if="state.me" class="office-workspace" :inert="windowClosing || introOpen">
      <section v-for="tab in tabs.items" :key="tab.id" :id="panelId(tab.id)" role="tabpanel" :aria-labelledby="tabId(tab.id)"
        class="office-document" :class="{parked: tab.id !== docId}" :aria-hidden="tab.id !== docId" :inert="tab.id !== docId || tab.closing"
        data-testid="office-document" :data-doc-id="tab.id">
        <div :id="overlayId(tab.id)"></div>
        <GenofficeView v-if="tab.visited && isOfficeId(tab.id)" :id="tab.id" :active="tab.id === docId" @state="updateTab" @unavailable="documentUnavailable"/>
        <DocView v-else-if="tab.visited" :key="tab.generation || 0" :id="tab.id" :active="tab.id === docId" @state="updateTab" @unavailable="documentUnavailable" @restore="restoreTab"/>
      </section>
      <TutorialMenu v-if="!docId && tutorialRoute"/>
      <main v-else-if="!docId && adminRoute" class="admin-page"><AdminServerPanel v-if="state.me.role==='admin'" :prepare-restart="saveAllTabs"/>
        <section v-else class="admin-denied" data-testid="admin-denied"><h1>관리자만 사용할 수 있습니다</h1><p>서버 설정은 관리자에게 요청하세요.</p><a href="#/">문서 목록으로</a></section></main>
      <DocList v-else-if="!docId" ref="library" @open="openDocument" @logout="logout"/>
    </div>
    <AdminServerPanel v-if="adminOpen && state.me?.role==='admin'" modal :prepare-restart="adminContext?.prepareRestart" @close="adminOpen = false"/>
    <div v-if="introOpen" class="office-intro-overlay" @pointerdown.self="closeIntro">
      <section class="office-intro-dialog" role="dialog" aria-modal="true" aria-labelledby="office-intro-title" data-testid="cowork-intro-dialog" @keydown.esc.stop.prevent="closeIntro">
        <header><h2 id="office-intro-title">HWPX Cowork 소개 영상</h2><button ref="introClose" type="button" data-testid="cowork-intro-close" @click="closeIntro">닫기</button></header>
        <iframe title="HWPX Cowork 소개 영상" src="/teaser/" allow="autoplay" @load="bindIntroEscape"></iframe>
      </section>
    </div>
    <HelpDialog/>
    <MotionStudioDialog/>
    <AdminTokenNotice v-if="tokenNotice && state.me" :initial-token="linkAccessToken" @close="tokenNotice = false; linkAccessToken = ''"/>
    <TutorialAsk v-if="state.tutorialAsk && state.me && !tokenNotice && !tutorialRoute" @go="goTutorialAsk" @later="laterTutorialAsk"/>
    <div class="toasts" aria-live="polite"><div class="toast" v-for="t in toasts" :key="t.id" :class="t.kind">{{ t.msg }}</div></div></div>`,
  setup() {
    const ready = ref(false);
    const adminRoute = computed(() => !state.me?.browserPersonal && /^#\/admin(?:[/?]|$)/.test(state.route));
    const tutorialRoute = computed(() => /^#\/tutorial(?:[/?]|$)/.test(state.route));
    // 묻기 창을 둔 채 메뉴로 튜토리얼에 들어가면 연습 문서 위에 창이 다시 떴다(12-31) — 들어간 것이 곧 답이다
    watch(tutorialRoute, on => { if (on && state.tutorialAsk) { rememberTutorialAnswer(state.me, { session: sessionStorage }); state.tutorialAsk = false; } });
    const docId = computed(() => docOf(state.route));
    const tabs = reactive(createTabs());
    const officeNames = computed(() => officeTabNames(tabs.items));
    const tabStopId = computed(() => docId.value || tabs.visits[0] || tabs.items[0]?.id);
    const reviewedSavings = computed(() => new Set(retainedDocIds.value.filter(id => retainedSaves.status(id)?.running)));
    const fileInput = ref(null); const homeButton = ref(null); const library = ref(null);
    const isLibrary = computed(() => !docId.value && !adminRoute.value && !tutorialRoute.value && (library.value?.isShowingDocuments ?? true));
    const windowClosing = ref(false); const opening = ref(false);
    const closeIssue = ref(null); const discardConfirm = ref(false);
    const cancelDiscard = ref(null); const retryButton = ref(null);
    const desktop = window.hwpxDesktopEnvironment;
    const hasApplicationMenu = typeof desktop?.openApplicationMenu === 'function';
    // 2026-12-02 Windows 앱이 AI 실행기를 지원할 때만 다리(editor-preload.cjs)가 이 함수를 준다 — Alt 메뉴 [AI → 실행기 관리…]와 같은 창
    const hasRunnerManager = typeof desktop?.openRunnerManager === 'function';
    const productMenuOpen = ref(false); const productMenuWrap = ref(null); const productMenuButton = ref(null);
    const tabSwitchOpen = ref(false); const tabSwitchWrap = ref(null);   // 휴대전화 폭의 '열린 문서' 목록
    const introOpen = ref(false); const introClose = ref(null);
    function closeProductMenu(restoreFocus = false) {
      if (!productMenuOpen.value) return;
      productMenuOpen.value = false;
      if (restoreFocus) productMenuButton.value?.focus({ preventScroll: true });
    }
    function openApplicationMenu() {
      closeProductMenu();
      desktop.openApplicationMenu();
    }
    function openRunnerManager() {
      closeProductMenu();
      desktop.openRunnerManager();
    }
    function openAdminPage() {
      closeProductMenu();
      if (state.me?.role === 'admin' && !state.me.browserPersonal) void navigate('#/admin');
    }
    // 사용 설명서는 지금 화면을 둔 채 프로그램 안 창으로(help-dialog.js — 문서 작업의 설명서와 같은 창), 닫으면 메뉴 단추로 초점
    function openManual() {
      closeProductMenu();
      openHelp('#start', productMenuButton.value);
    }
    function productOutside(event) {
      if (!productMenuWrap.value?.contains(event.target)) closeProductMenu();
      if (tabSwitchOpen.value && !tabSwitchWrap.value?.contains(event.target)) tabSwitchOpen.value = false;
    }
    function productEscape(event) {
      if (event.key === 'Escape' && productMenuOpen.value) { event.preventDefault(); closeProductMenu(true); }
      if (event.key === 'Escape' && tabSwitchOpen.value) { event.preventDefault(); tabSwitchOpen.value = false; }
    }
    const productBlur = () => closeProductMenu();
    function openTutorial() {
      closeProductMenu();
      if (state.me) void navigate('#/tutorial');
    }
    // 튜토리얼 묻기 창(2026-12-18): [튜토리얼 시작] = 튜토리얼 메뉴로, [나중에] = 이 탭에서는 다시 묻지 않음(다시 묻지 않기 표시면 이 브라우저에서)
    function goTutorialAsk() {
      rememberTutorialAnswer(state.me, { session: sessionStorage });
      state.tutorialAsk = false;
      if (state.me) void navigate('#/tutorial');
    }
    function laterTutorialAsk(never) {
      rememberTutorialAnswer(state.me, { never: !!never, local: localStorage, session: sessionStorage });
      state.tutorialAsk = false;
    }
    function openMotionSettings() {
      closeProductMenu();
      openMotionStudio();
    }
    async function openIntro() {
      closeProductMenu();
      introOpen.value = true;
      await nextTick();
      introClose.value?.focus({ preventScroll: true });
    }
    async function closeIntro() {
      introOpen.value = false;
      await nextTick();
      productMenuButton.value?.focus({ preventScroll: true });
    }
    function bindIntroEscape(event) {
      event.target.contentWindow?.addEventListener('keydown', key => {
        if (key.key === 'Escape') { key.preventDefault(); void closeIntro(); }
      });
    }
    const editingRowVisible = ref(true);
    try { editingRowVisible.value = localStorage.getItem(EDITING_ROW_KEY) !== 'hidden'; } catch { /* 기본값 유지 */ }
    watch(editingRowVisible, shown => {
      try { localStorage.setItem(EDITING_ROW_KEY, shown ? 'shown' : 'hidden'); } catch { /* 저장소 사용 불가 */ }
    });
    provide('officeEditingRowVisible', editingRowVisible);
    let exitAttempt = 0; let nativeCloseToken = null;
    const openFilesTip = window.hwpxPages ? '선택한 파일의 사본을 이 브라우저의 문서함에 저장합니다.' : 'HWPX를 선택하면 내 개인 문서함에 사본을 만들고 탭에서 엽니다.';
    const adminOpen = ref(false); const adminContext = ref(null); const tokenNotice = ref(false); const linkAccessToken = ref('');
    provide('openAdmin', (context) => { if (state.me?.role !== 'admin') return; adminContext.value = context; adminOpen.value = true; });
    provide('prepareOfficeRestart', saveAllTabs);
    provide('officeKeyboard', onOfficeKey);
    let recentDocs = [];
    const recentKey = computed(() => state.me?.name && 'hwpx-cowork.recent-files.' + state.me.name);
    function writeRecents(items) {
      recentDocs = items;
      try { if (recentKey.value) sessionStorage.setItem(recentKey.value, JSON.stringify(items)); } catch { /* 메모리 목록 유지 */ }
    }
    watch(recentKey, key => {
      recentDocs = [];
      try {
        const saved = key && JSON.parse(sessionStorage.getItem(key) || '[]');
        if (Array.isArray(saved)) recentDocs = saved.filter(doc => typeof doc?.id === 'string' && typeof doc.fileName === 'string');
      } catch { /* 잘못된 세션 기록은 무시한다. */ }
    }, { immediate: true, flush: 'sync' });
    function rememberTab(id) {
      const tab = tabs.find(id);
      if (!tab?.title || tab.unavailable) return;
      writeRecents([{ id, fileName: tab.title, sourceFormat: '' }, ...recentDocs.filter(doc => doc.id !== id)].slice(0, 32));
    }
    provide('officeFiles', {
      busy: () => windowClosing.value || !state.me || !!tabs.find(docId.value)?.closing,
      recent: () => recentDocs,
      run(cmd, id) {
        if (cmd === 'file:new-doc') void newDocument();
        if (cmd === 'file:open') pickFiles();
        if (cmd === 'file:clear-recent' && confirm('최근 문서 목록을 지울까요?')) writeRecents([]);
        if (cmd === 'file:open-recent') {
          const recent = recentDocs.find(doc => doc.id === id);
          if (recent) void openDocument({ id, title: recent.fileName });
        }
      },
      // [genoffice] office 탭(편집기 안 '열기'·'Docs 에서 열기')이 쓰는 길: 문서 하나를 새 탭으로
      open: doc => (doc?.id ? openDocument({ id: doc.id, title: doc.title }) : undefined),
    });

    let routeGeneration = 0; let leaving = null;
    function setRoute(route, replace = false) {
      if (location.hash !== route) {
        if (replace) history.replaceState(null, '', route);
        else history.pushState(null, '', route);
      }
      state.route = route;
    }
    async function navigate(route) {
      const generation = ++routeGeneration;
      if (route === state.route) return true;
      const previous = docId.value;
      const session = officeDocs.get(previous);
      if (session && docOf(route) !== previous) {
        if (!leaving) leaving = session.leaveTutorial().catch(e => { toastError(e); return false; }).finally(() => { leaving = null; });
        const allowed = await leaving;
        if (generation !== routeGeneration) return false;
        if (!allowed) { setRoute(state.route, true); return false; }
        session.backgroundSave();
      }
      setRoute(route);
      return true;
    }
    const onHashChange = () => { if (!windowClosing.value) void navigate(location.hash || '#/'); };
    watch([() => state.me, docId], ([me, id]) => { if (me && id) { tabs.visit(id); rememberTab(id); } }, { flush: 'sync' });
    const tabList = ref(null);
    watch(tabList, (list, previous, onCleanup) => {
      if (!list || typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(() => { if (docId.value) scrollToTab(docId.value); });
      observer.observe(list);
      onCleanup(() => observer.disconnect());
    });
    function scrollToTab(id, focus = false) {
      if (id !== docId.value) return;
      const element = document.getElementById(tabId(id));
      if (focus) element?.focus({ preventScroll: true });
      element?.closest('.office-tab-item')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    watch(docId, id => { if (id) scrollToTab(id); }, { flush: 'post' });
    async function activateTab(id, target = 'work') {
      if (!tabs.find(id)) return;
      const navigation = navigate(routeOf(id));
      const generation = routeGeneration;
      if (!await navigation) return;
      await nextTick();
      const canRestore = () => generation === routeGeneration && id === docId.value && !windowClosing.value
        && !tabs.find(id)?.closing && !document.querySelector('dialog[open]');
      if (!canRestore()) return;
      scrollToTab(id);
      const restored = target === 'work' && await officeDocs.get(id)?.restoreWorkFocus(canRestore);
      if (!restored && canRestore()) scrollToTab(id, true);
    }
    function renameActiveTab(tab) {
      if (tab.id === docId.value && tab.canRename && !tab.closing && !windowClosing.value) officeDocs.get(tab.id)?.editTitle();
    }
    function clickTab(tab, event) {
      if (tab.id === docId.value && tab.canRename && event.target.closest('.office-tab-name')) renameActiveTab(tab);
      else void activateTab(tab.id);
    }
    function updateTab(id, updates) {
      const tab = tabs.find(id);
      if (!tab) return;
      Object.assign(tab, updates);
      if (id === docId.value && updates.title) rememberTab(id);
    }
    function openDocument(doc) {
      tabs.add(doc);
      return activateTab(doc.id);
    }
    async function goLibrary() {
      closeProductMenu();
      if (!await navigate('#/')) return false;
      await nextTick();
      library.value?.showDocuments();
      return true;
    }
    async function newDocument() {
      if (!await goLibrary()) return;
      await nextTick();
      await library.value?.beginNewDocument();
    }
    function removeTab(id) {
      const next = tabs.remove(id);
      retainedSaves.discard(id);
      if (closeIssue.value?.id === id) { closeIssue.value = null; discardConfirm.value = false; }
      if (docId.value === id) { ++routeGeneration; setRoute(routeOf(next), true); }
    }
    async function focusCurrentTab() {
      await nextTick();
      if (docId.value) scrollToTab(docId.value, true);
      else homeButton.value?.focus();
    }
    function reportCloseIssue(tab, error) {
      closeIssue.value = { id: tab.id, title: tab.title, message: error?.message };
      discardConfirm.value = false;
      nextTick(() => retryButton.value?.focus({ preventScroll: true }));
    }
    async function closeTab(id, focus = false) {
      const tab = tabs.find(id);
      if (!tab || tab.closing || windowClosing.value) return;
      tab.closing = true;
      try {
        await nextTick();
        const session = officeDocs.get(id);
        if (session && !await session.prepareClose()) return;
        removeTab(id);
      } catch (error) {
        reportCloseIssue(tab, error);
      } finally {
        tab.closing = false;
        if (focus && closeIssue.value?.id !== id) await focusCurrentTab();
      }
    }
    function cancelCloseIssue() {
      if (discardConfirm.value) {
        discardConfirm.value = false;
        nextTick(() => retryButton.value?.focus({ preventScroll: true }));
        return;
      }
      closeIssue.value = null;
      void focusCurrentTab();
    }
    function askDiscard() {
      discardConfirm.value = true;
      nextTick(() => cancelDiscard.value?.focus({ preventScroll: true }));
    }
    function retryCloseIssue() {
      const id = closeIssue.value?.id;
      if (!id) return;
      closeIssue.value = null;
      void closeTab(id, true);
    }
    async function discardFailedTab() {
      const id = closeIssue.value?.id;
      const tab = tabs.find(id);
      if (!discardConfirm.value || !tab || tab.closing || windowClosing.value) return;
      tab.closing = true;
      try {
        await officeDocs.get(id)?.discardLocalChanges();
        removeTab(id);
      } finally {
        tab.closing = false;
        await focusCurrentTab();
      }
    }
    function documentUnavailable(id, reason) {
      const tab = tabs.find(id); const session = officeDocs.get(id);
      if (!tab || tab.closing || tab.unavailable) return;
      const why = reason === 'deleted' ? '문서가 삭제됐습니다.' : '문서에 접근할 수 없습니다.';
      if (session?.bodyNeedsSave() || session?.hasUnsentInput()) {
        updateTab(id, { failed: true, unavailable: true });
        toast(`‘${tab.title}’ ${why} 작성한 내용은 열린 탭에서 확인할 수 있습니다.`, { kind: 'warn', ms: 9000 });
      } else {
        removeTab(id);
        if (state.tutorialReplacedDocId !== id) toast(`‘${tab.title}’ ${why}`);   // 튜토리얼이 새 문서로 옮겨 가며 버린 연습 문서는 알리지 않는다(tutorial.js convertPractice)
      }
    }
    function restoreTab(id) {
      const tab = tabs.find(id); if (!tab) return;
      retainedSaves.discard(id);
      Object.assign(tab, { generation: (tab.generation || 0) + 1, dirty: false, saving: false, failed: false });
    }
    function tabLabel(tab) {
      const duplicate = officeNames.value.get(tab.id)?.duplicate;
      let title = duplicate ? tab.title + ' · 같은 이름의 탭 ' + duplicate : tab.title;
      if (tab.aiPhase) title += ' · AI ' + PHASE_TEXT[tab.aiPhase];
      if (tab.failed || tab.unavailable) return title + ' · 저장 상태 확인';
      if (tab.saving || tab.closing || reviewedSavings.value.has(tab.id)) return title + ' · 저장 중';
      if (tab.dirty) return title + ' · 저장되지 않은 변경';
      return title;
    }
    function cycleTab(step) {
      const next = tabs.cycle(docId.value, step);
      if (next) void activateTab(next);
    }
    function onTabKey(event) {
      const id = event.target.dataset?.docId;
      if (!id || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
      let next;
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') next = tabs.cycle(id, event.key === 'ArrowRight' ? 1 : -1);
      else if (event.key === 'Home') next = tabs.items[0]?.id;
      else if (event.key === 'End') next = tabs.items.at(-1)?.id;
      else if (event.key === 'Delete') { event.preventDefault(); void closeTab(id, true); return; }
      if (next) { event.preventDefault(); void activateTab(next, 'tab'); }
    }
    function onOfficeKey(event) {
      if (!state.me || windowClosing.value || event.defaultPrevented || event.altKey || event.isComposing || !(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (key === 'tab' && tabs.items.length) { event.preventDefault(); cycleTab(event.shiftKey ? -1 : 1); }
      else if (key === 'w' && docId.value && !event.shiftKey) { event.preventDefault(); void closeTab(docId.value, true); }
      else if (key === 'o' && !event.shiftKey) { event.preventDefault(); pickFiles(); }
      // (2026-11-27) Ctrl/⌘+S: 셸에 포커스가 있을 때(편집기 틀 안의 키는 편집기·onFrameSaveKey 가 받는다) 지금 문서를 저장
      else if (isSaveKey(event) && docId.value && event.target?.ownerDocument === document) { event.preventDefault(); officeDocs.get(docId.value)?.saveShortcut?.(); }
    }
    function scrollTabs(event) {
      const strip = event.currentTarget;
      if (event.deltaX || !event.deltaY || strip.scrollWidth <= strip.clientWidth) return;
      event.preventDefault();
      strip.scrollLeft += event.deltaY * (event.deltaMode === 1 ? 20 : 1);
    }

    function pickFiles() {
      if (!state.me || opening.value || windowClosing.value) return;
      if (desktop?.pickOfficeFiles) desktop.pickOfficeFiles();
      else fileInput.value?.click();
    }
    let lastBatch = null;
    let pendingImports = Promise.resolve(); let importCount = 0;
    async function importFiles(files, where, me) {
      let first;
      // [hwpx-cowork] 2026-12-08 이미 탭이 없는 PDF 는 한 번 묻는다 — 한글 문서(HWPX)로 바꾸기 · PDF 그대로 보기(office 가 PDF 를 열 때) · 취소(PDF 만 건너뜀)
      const pdfs = pdfConvertOn() ? files.filter((input) => isPdfName(input.name) && !tabs.fromSource(typeof input.source === 'string' ? input.source : undefined)) : [];
      const pdfMode = pdfs.length ? await askPdfOpen({ names: pdfs.map((input) => input.name), canView: officeOpenable('a.pdf') }) : null;
      for (const input of files) {
        try {
          const source = typeof input.source === 'string' ? input.source : undefined;
          let tab = tabs.fromSource(source);
          if (!tab && pdfs.includes(input)) {
            if (!pdfMode) continue;
            // [hwpx-cowork] 2026-12-29 PDF → PPTX — 돌아온 office 문서를 아래 office 파일과 같은 방법으로 탭에
            if (pdfMode === 'pptx') {
              const body = await officeFileBytes(input);
              if (!body?.byteLength) throw new Error('파일에 내용이 없습니다.');
              const doc = await uploadPdfAsPptx(body, where, String(input.name).split(/[\\/]/).pop());
              if (state.me !== me) continue;
              tabs.add({ id: doc.id, title: doc.title, source });
              tab = tabs.find(doc.id);
            }
            if (pdfMode === 'hwpx') {
              const body = await officeFileBytes(input);
              if (!body?.byteLength) throw new Error('파일에 내용이 없습니다.');
              // 서버 변환이 실패하면 쪽 그림으로(서버가 features.pdfPages 를 알릴 때 — pdf-open-choice.js uploadPdfAsHwpx)
              const pdfName = String(input.name).split(/[\\/]/).pop();
              const doc = await uploadPdfAsHwpx(body, { ...uploadHeaders(where), 'x-file-name': encodeURIComponent(pdfName) });
              if (doc?.asPages) toast(`${pdfName}: 글로 바꾸지 못해 쪽 모양 그대로 그림으로 넣었습니다`, { ms: 6000 });
              if (state.me !== me) continue;
              tabs.add({ ...doc, source });
              tab = tabs.find(doc.id);
            }
          }
          // PC 앱이 연 파일(더블클릭·연결 프로그램·[파일 열기] — 2026-12-22): 서버가 그 PC 파일과 문서를 잇는다 — 고치면 원본에 저장, 다시 열면 같은 문서.
          // 이을 수 없는 파일(읽기 전용 등)은 아래의 예전 길(문서함 사본)로 열고 까닭을 알린다
          let copied = '';
          if (!tab && state.config?.local === true && typeof input.path === 'string' && input.path) {
            const pc = await api('/api/local/open', { method: 'POST', body: { path: input.path } }).then((out) => out.doc, (error) => { copied = error?.message || '알 수 없는 오류'; return null; });
            if (state.me !== me) continue;
            if (pc) {
              tabs.add({ id: pc.id, title: pc.title, source });
              tab = tabs.find(pc.id);
              if (pc.converted) toast(`${String(input.name).split(/[\\/]/).pop()}: 원본 HWP는 그대로 두고, 고치면 같은 폴더에 HWPX로 저장합니다`, { ms: 7000 });
            }
          }
          // [genoffice] DOCX·PPTX·PDF·XLSX·Markdown·HTML 은 office 문서로 올려 그 편집기 탭으로(서버가 files 를 알려 줄 때만 — genoffice-lib.js)
          if (!tab && officeOpenable(input.name)) {
            const body = await officeFileBytes(input);
            if (!body?.byteLength) throw new Error('파일에 내용이 없습니다.');
            const doc = await uploadOfficeBytes(String(input.name).split(/[\\/]/).pop(), body, where);
            if (state.me !== me) continue;
            tabs.add({ id: doc.id, title: doc.title, source });
            tab = tabs.find(doc.id);
          }
          if (!tab) {
            const name = officeFileName(input.name, hwpAllowed(state));
            const body = await officeFileBytes(input);
            if (!body?.byteLength) throw new Error('파일에 내용이 없습니다.');
            const doc = await api('/api/docs', { method: 'POST', body, raw: true, headers: { ...uploadHeaders(where), 'x-file-name': encodeURIComponent(name) } });
            if (state.me !== me) continue;
            tabs.add({ ...doc, source });
            tab = tabs.find(doc.id);
          }
          if (copied) toast(`${String(input.name).split(/[\\/]/).pop()}: 원본에 저장할 수 없어 문서함에 사본으로 열었습니다(${copied})`, { ms: 8000 });
          rememberTab(tab.id);
          if (!input.batch || input.batch !== lastBatch) {
            first ||= tab.id;
            lastBatch = input.batch || null;
          }
        } catch (error) { toastError(error, `${String(input.name || '파일').split(/[\\/]/).pop()} 열기 실패. `); }
      }
      if (first && state.me === me) await activateTab(first);
      await library.value?.refresh();
    }
    function queueFiles(files) {
      if (!Array.isArray(files) || !files.length) return;
      files = files.filter(file => file && typeof file === 'object');
      const acknowledge = () => { for (const input of files) if (input.receipt) desktop?.finishOfficeFile?.(input.receipt); };
      const me = state.me;
      if (!me || windowClosing.value) {
        acknowledge();
        return;
      }
      const where = libraryLocation();
      opening.value = true;
      importCount++;
      pendingImports = pendingImports.then(() => importFiles(files, where, me)).catch(toastError).finally(() => {
        opening.value = --importCount > 0;
        acknowledge();
      });
    }
    function filesPicked(event) {
      const files = [...event.currentTarget.files]; event.currentTarget.value = '';
      queueFiles(files);
    }

    async function saveAllTabs() {
      for (const tab of tabs.items) {
        try { await officeDocs.get(tab.id)?.saveForClose(); }
        catch (error) { toastError(error, `‘${tab.title}’ 저장 실패. `); return false; }
      }
      return true;
    }
    async function prepareExit() {
      if (windowClosing.value || tabs.items.some(tab => tab.closing)) return false;
      const attempt = ++exitAttempt;
      windowClosing.value = true;
      try {
        await nextTick();
        await pendingImports;
        for (const tab of tabs.items) {
          if (attempt !== exitAttempt) return false;
          try { if (await officeDocs.get(tab.id)?.prepareClose() === false) return false; }
          catch (error) { reportCloseIssue(tab, error); return false; }
        }
        if (attempt !== exitAttempt) return false;
        preparedExit = true;
        return true;
      } finally { if (attempt === exitAttempt && !preparedExit) windowClosing.value = false; }
    }
    let sessionExpireTimer = null; let sessionWarnTimer = null; let expiringSession = false;
    function clearSessionTimers() {
      if (sessionExpireTimer) { clearTimeout(sessionExpireTimer); sessionExpireTimer = null; }
      if (sessionWarnTimer) { clearTimeout(sessionWarnTimer); sessionWarnTimer = null; }
    }
    function expireSession(reason = '로그인 시간이 만료되어 로그아웃되었습니다. 다시 로그인해 주세요.') {
      if (expiringSession) return;
      expiringSession = true;
      clearSessionTimers();
      try {
        const prevToken = state.token;
        if (prevToken && isSessionToken(prevToken)) {
          fetch('/api/auth/logout', { method: 'POST', headers: { Authorization: `Bearer ${prevToken}` }, keepalive: true }).catch(() => {});
        }
        for (const id of retainedDocIds.value) retainedSaves.discard(id);
        tabs.items = []; tabs.visits = []; writeRecents([]);
        disconnectMotion();
        clearBrowserSession(reason);
        state.me = null; adminOpen.value = false; tokenNotice.value = false; linkAccessToken.value = '';
        setRoute('#/', true);
      } finally {
        windowClosing.value = false; preparedExit = false; expiringSession = false;
      }
    }
    function checkSessionExpiry() {
      if (state.me && state.sessionExpiresAt && Date.now() >= state.sessionExpiresAt) {
        expireSession('로그인 시간이 만료되어 로그아웃되었습니다. 다시 로그인해 주세요.');
      }
    }
    function scheduleSessionTimers() {
      clearSessionTimers();
      if (!state.me || !state.sessionExpiresAt) return;
      const remaining = state.sessionExpiresAt - Date.now();
      if (remaining <= 0) { expireSession(); return; }
      const warnLead = 5 * 60_000;
      if (remaining > warnLead) {
        sessionWarnTimer = setTimeout(() => {
          if (state.me && state.sessionExpiresAt && state.sessionExpiresAt - Date.now() > 0) {
            toast('사용하지 않은 시간이 길어 5분 뒤 로그아웃됩니다. 계속하려면 화면을 누르거나 키를 누르세요.', { ms: 8000 });
          }
        }, Math.min(remaining - warnLead, 2_147_483_647));
      }
      sessionExpireTimer = setTimeout(checkSessionExpiry, Math.min(remaining, 2_147_483_647));
    }
    function onVisibilityCheck() { if (document.visibilityState === 'visible') checkSessionExpiry(); }
    function onStorageSync(event) {
      if (!state.me) return;
      if (event.key === null || (event.key === 'hwpx.token' && !event.newValue)) {
        expireSession('다른 탭에서 로그아웃되어 이 화면도 로그아웃되었습니다.');
      } else if (event.key === SESSION_EXPIRES_KEY) {
        state.sessionExpiresAt = parseSessionExpiresAt(event.newValue);
        checkSessionExpiry();
      }
    }
    watch([() => state.me, () => state.sessionExpiresAt], scheduleSessionTimers);
    // 활동 없음 만료(2026-12-10 사용자 지시): 사용자 입력(키·마우스·휠·터치 — 편집기 등 같은 출처 iframe 안 포함)이 있으면
    // 1분에 한 번까지 서버에 알려(POST /api/auth/session/touch) 만료를 지금 + 설정 시간으로 민다. 자동 폴링·WebSocket 은 연장하지 않는다.
    const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'];
    const ACTIVITY_GAP_MS = 60_000;
    let lastActivityTouch = Date.now(); let activityBusy = false; let activityFrameTimer = null;
    const activityFrames = new WeakSet();
    async function sendActivity() {
      if (activityBusy || !state.me || !isSessionToken(state.token)) return;
      activityBusy = true; lastActivityTouch = Date.now();
      const token = state.token;
      try {
        const r = await api('/api/auth/session/touch', { method: 'POST' });
        if (r?.expiresAt && state.token === token) saveBrowserSession({ token, expiresAt: r.expiresAt });
      } catch { /* 401 은 api() 가 로그아웃 처리 — 그 밖의 실패는 다음 입력 때 다시 */ }
      finally { activityBusy = false; }
    }
    function onUserActivity() { if (Date.now() - lastActivityTouch >= ACTIVITY_GAP_MS) sendActivity(); }
    function bindActivityFrames(root = document) {
      for (const f of root.querySelectorAll('iframe')) {
        try {
          const w = f.contentWindow;
          if (!w || activityFrames.has(w)) continue;
          for (const ev of ACTIVITY_EVENTS) w.addEventListener(ev, onUserActivity, { capture: true, passive: true });
          activityFrames.add(w);
          if (w.document) bindActivityFrames(w.document);
        } catch { /* 다른 출처 iframe 은 건너뛴다 */ }
      }
    }

    async function logout() {
      if (!await prepareExit()) return;
      clearSessionTimers();
      try {
        const prevToken = state.token;
        if (prevToken && isSessionToken(prevToken)) {
          await fetch('/api/auth/logout', { method: 'POST', headers: { Authorization: `Bearer ${prevToken}` }, keepalive: true }).catch(() => {});
        }
        for (const id of retainedDocIds.value) retainedSaves.discard(id);
        tabs.items = []; tabs.visits = []; writeRecents([]);
        disconnectMotion(); clearBrowserSession(''); state.me = null; linkAccessToken.value = ''; tokenNotice.value = false; setRoute('#/', true);
      } finally { windowClosing.value = false; preparedExit = false; }
    }
    function onNativeCommand(event) {
      if (!state.me || windowClosing.value) return;
      if (event.detail === 'open-files') pickFiles();
      else if (event.detail === 'tutorial') openTutorial();
      else if (event.detail === 'intro') void openIntro();
      else if (event.detail === 'help') openManual();
      else if (event.detail === 'new-document') void newDocument();
      else if (event.detail === 'close-tab' && docId.value) void closeTab(docId.value, true);
      else if (event.detail === 'next-tab') cycleTab(1);
      else if (event.detail === 'previous-tab') cycleTab(-1);
      else if (event.detail === 'library') void goLibrary();
      else if (event.detail === 'refresh-library') void library.value?.refresh();
    }
    const onNativeFiles = event => queueFiles(event.detail);
    async function onNativeClose(event) {
      if (typeof event.detail !== 'string' || !desktop?.finishClosing) return;
      const token = event.detail;
      nativeCloseToken = token;
      let allowed = false;
      try { allowed = await prepareExit(); }
      catch (error) { toastError(error, '창을 닫지 못했습니다. '); }
      if (nativeCloseToken !== token) return;
      desktop.finishClosing(token, allowed);
      if (!allowed) nativeCloseToken = null;
    }
    function onNativeCancelClose(event) {
      if (event.detail !== nativeCloseToken) return;
      nativeCloseToken = null;
      ++exitAttempt;
      preparedExit = false;
      windowClosing.value = false;
    }
    onMounted(async () => {
      setAuthExpiredHandler(expireSession);
      addEventListener('hashchange', onHashChange);
      addEventListener('pointerdown', productOutside, true);
      addEventListener('keydown', productEscape, true);
      addEventListener('blur', productBlur);
      addEventListener('keydown', onOfficeKey, true);
      addEventListener('storage', onStorageSync);
      addEventListener('focus', checkSessionExpiry);
      for (const ev of ACTIVITY_EVENTS) addEventListener(ev, onUserActivity, { capture: true, passive: true });
      activityFrameTimer = setInterval(() => bindActivityFrames(), 10_000);
      document.addEventListener('visibilitychange', onVisibilityCheck);
      addEventListener('hwpx-office-command', onNativeCommand);
      addEventListener('hwpx-office-files', onNativeFiles);
      addEventListener('hwpx-office-prepare-close', onNativeClose);
      addEventListener('hwpx-office-cancel-close', onNativeCancelClose);
      try { state.config = await (await fetch('/api/config')).json(); } catch { state.config = {}; }
      if (pendingLinkToken) {
        const raw = pendingLinkToken; pendingLinkToken = '';
        try {
          const session = await exchangeBrowserSession(raw);
          saveBrowserSession(session);
          linkAccessToken.value = raw;
        } catch (e) {
          clearBrowserSession(e.status === 401 ? '' : '');
          if (e.status !== 401) toastError(e, '화면을 열지 못했습니다: ');
        }
      } else if (state.token && isBrowserSessionEnabled(state.config) && !isSessionToken(state.token)) {
        // 업데이트 전 저장된 영구 접속 토큰이 남아 있으면 서버 세션 토큰(활동 없음 만료)으로 자동 교체한다
        try {
          const session = await exchangeBrowserSession(state.token);
          saveBrowserSession(session);
        } catch (e) {
          clearBrowserSession('');
          if (e.status !== 401) toastError(e, '화면을 열지 못했습니다: ');
        }
      }
      if (state.token) {
        try {
          const me = await api('/api/me');
          if (me?.session?.expiresAt) saveBrowserSession({ token: state.token, expiresAt: me.session.expiresAt });
          await enterApp(me);
        } catch (e) {
          if (e.code === 'SESSION_EXPIRED') clearBrowserSession(e.message || '로그인 시간이 만료되어 로그아웃되었습니다. 다시 로그인해 주세요.');
          else if (e.status === 401) clearBrowserSession('');
          else { toastError(e, '화면을 열지 못했습니다: '); state.token = ''; }
        }
      }
      tokenNotice.value = shouldShowTokenNotice({ me: state.me, viaLink: viaTokenLink, storage: localStorage });
      if (!tokenNotice.value) linkAccessToken.value = '';
      ready.value = true;
    });
    watch(() => ready.value && !!state.me, value => { if (value) desktop?.markOfficeTabsReady?.(); }, { flush: 'post' });
    // 관리자 접속 토큰 안내가 떠 있는 동안에는 튜토리얼 안내(카드·테두리)를 숨긴다 — 첫 화면에서 두 창이 겹쳐 보이던 것(2026-12-07). 안내를 닫으면 튜토리얼이 이어서 보인다
    watch(() => !!(tokenNotice.value && state.me), on => document.documentElement.classList.toggle('token-notice-open', on), { immediate: true });
    onBeforeUnmount(() => {
      clearSessionTimers();
      setAuthExpiredHandler(null);
      removeEventListener('hashchange', onHashChange);
      removeEventListener('pointerdown', productOutside, true);
      removeEventListener('keydown', productEscape, true);
      removeEventListener('blur', productBlur);
      removeEventListener('keydown', onOfficeKey, true);
      removeEventListener('storage', onStorageSync);
      removeEventListener('focus', checkSessionExpiry);
      for (const ev of ACTIVITY_EVENTS) removeEventListener(ev, onUserActivity, { capture: true });
      if (activityFrameTimer) { clearInterval(activityFrameTimer); activityFrameTimer = null; }
      document.removeEventListener('visibilitychange', onVisibilityCheck);
      removeEventListener('hwpx-office-command', onNativeCommand);
      removeEventListener('hwpx-office-files', onNativeFiles);
      removeEventListener('hwpx-office-prepare-close', onNativeClose);
      removeEventListener('hwpx-office-cancel-close', onNativeCancelClose);
    });
    return {
      state, hwpAllowed, officeOpenAccept, pdfAccept, docId, tabs, officeNames, tabId, panelId, overlayId, tabList, tabStopId, reviewedSavings, tabLabel, ICON, isLibrary, opening, windowClosing, fileInput, homeButton, library, openFilesTip, hasApplicationMenu, openApplicationMenu,
      desktop: !!desktop, hasRunnerManager, openRunnerManager, openAdminPage, openManual,
      productMenuOpen, productMenuWrap, productMenuButton, closeProductMenu, tabSwitchOpen, tabSwitchWrap, openTutorial, openMotionSettings, openIntro, introOpen, introClose, closeIntro, bindIntroEscape,
      activateTab, clickTab, renameActiveTab, closeTab, scrollTabs, onTabKey, goLibrary, newDocument, pickFiles, filesPicked, openDocument, updateTab, documentUnavailable, restoreTab, logout, saveAllTabs,
      closeIssue, discardConfirm, cancelDiscard, retryButton, cancelCloseIssue, askDiscard, retryCloseIssue, discardFailedTab,
      toasts, ready, adminRoute, tutorialRoute, adminOpen, adminContext, tokenNotice, linkAccessToken, isOfficeId, goTutorialAsk, laterTutorialAsk,
    };
  },
};
const app = createApp(App);
app.config.compilerOptions.isCustomElement = tag => tag === 'office-theme-picker';
app.mount('#app');
