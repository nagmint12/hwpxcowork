// [hwpx-cowork] DOCX·PPTX·PDF 문서 탭(GenOffice 엔진, 2026-11-30 — docs/GENOFFICE_INTEGRATION_2026-11-30.md §8).
// 왼쪽은 서버의 GenOffice 편집기와 제안 검토 단추, 오른쪽은 AI 작업·대화 탭이다.
// 우리 AI 방식 그대로: AI 가 GenOffice 도구로 낸 편집 = 제안 하나 → 사람이 [반영]·[거절]·[되돌리기]. DOCX 제안은 편집기 안에
// Word 변경 추적(작성자 '<AI> · 제안 #n')으로 보이고, 카드를 누르면 그 자리로 간다. 반영·거절 전에 편집기의 저장 안 한 고침을 먼저 저장한다.
// 실시간 알림: 서버가 /api/office/config 의 realtime 을 알리면 HWPX 와 같은 허브 WebSocket 에 붙어(office-realtime.js) 알림 뒤에만 다시 읽고
// 붙어 있는 동안은 20초 안전망 폴링만 한다(2026-12-21). 옛 서버·끊긴 동안·Pages·포트 없는 데스크톱은 예전처럼 2초마다 서버 판을 본다.
import { ref, reactive, computed, watch, nextTick, provide, inject, onMounted, onBeforeUnmount, defineAsyncComponent } from '/vendor/vue.esm-browser.prod.js';
import { createOfficeRealtime, officeWsUrl, OFFICE_SAFETY_POLL_MS } from './office-realtime.js';
import { state, api, toast, toastError, fmt, clip, STATUS_LABEL } from './util.js';
import { officeConfig, uploadOfficeBytes } from './genoffice-lib.js';
import { officeDocStore } from './genoffice-store.js';
let officeFx = null; import('./motion-office.js').then((m) => { officeFx = m.officeFx; }).catch((e) => console.warn('[motion] office', e));   // [motion] 반영·거절 효과 — 읽지 못해도 문서 동작은 그대로
import { AttachChips, DropZone } from './ui.js';
import { FactsPick, FactsTag, factsOn } from './fill-places.js';   // [hwpx-cowork] 2026-12-22 자료 고르기(HWPX 요청 창과 같은 부품)
import { RequestQuestion } from './request-question.js';
import { useRequestModel } from './request-model.js';
import { SkillMenu, SkillOptions, skillPickOn, useSkillPicker } from './skill-pick.js?v=20261218-docx';
import { PANEL, readPanel, writePanel, clampPanelW, clampPanelH, panelHeightFrom } from './view.js';
import { officeTutorial } from './office-tutorial.js';   // [hwpx-cowork] 2026-12-29 PPT 튜토리얼 안내

// office 요청을 맡는 실행기 종류(server/office.js OFFICE_RUN_KINDS · server/worker.js officeCapable 과 일치)
const OFFICE_RUN_KINDS = ['codex', 'claude-code', 'gemini-cli', 'antigravity', 'api'];

// 대화 탭 = HWPX 문서의 대화 탭과 같은 부품(chat.js ChatTab — 처음 열 때 읽는다). 서버는 /api/office/<id>/chat(server/chat.js 그대로 + office 어댑터)
const ChatTab = defineAsyncComponent(() => import('./chat.js').then((m) => m.ChatTab));
const PptxAgency = defineAsyncComponent(() => import('./pptx-agency.js').then(m => m.PptxAgency));
const DocxAgency = defineAsyncComponent(() => import('./docx-agency.js?v=20261218').then(m => m.DocxAgency));   // [2026-12-18] Word 기관 서식 탭
// [hwpx-cowork] 2026-12-15 요청 창의 skill 관리 창 — HWPX 요청 창(ui.js Composer)과 같은 부품
const SkillWindows = defineAsyncComponent(() => import('./chat.js').then((m) => m.SkillWindows));

const POLL_MS = 2000;
const KIND_LABEL = { docx: 'Word', pptx: 'PowerPoint', xlsx: 'Excel', pdf: 'PDF', md: 'Markdown', html: 'HTML' };
// [파일] 메뉴(2026-11-30 오후 — 사용자 지시 '파일 열기 등이 적절히 연결되게'): 데스크톱 GenOffice 의 셸 메뉴와 같은 명령.
// 명령은 편집기 화면 다리(integrations/genoffice/web-apps/electron-renderer.js __hwpxBridge.menu)가 받는다 — 다리가 아는 명령만 보인다
const FILE_ITEMS = [
  { cmd: 'open', label: '열기', key: 'Ctrl+O' },   // 2026-12-02 위쪽 막대 메뉴 글 끝 '…' 없앰(앱 아이콘 메뉴와 같은 규칙)
  { cmd: 'save', label: '저장', key: 'Ctrl+S', edit: true },
  { cmd: 'save-as', label: '저장하고 파일로 받기', key: 'Ctrl+Shift+S' },
  { cmd: 'export-docx', label: 'Word 문서로 내보내기(.docx)' },
  { cmd: 'open-in-docs', label: 'Word 문서로 만들어 새 탭에서 열기' },
  { cmd: 'export-html', label: '한 파일 HTML 로 내보내기' },
  { cmd: 'export-csv', label: 'CSV 로 내보내기' },
  { cmd: 'export-pdf', label: 'PDF 로 내보내기(인쇄 창)' },
  { cmd: 'print', label: '인쇄', key: 'Ctrl+P' },
];
// AI 가 만든 결과 파일(create_file 등) 가운데 문서함에 새 문서로 열 수 있는 것(2026-12-03)
const OPENABLE = /.(docx|xlsx|pptx)$/i;
const PROPOSAL_LABEL = { pending: '대기', applied: '반영됨', rejected: '거절됨', undone: '되돌림', settled: '편집기에서 처리됨' };
const canDecide = (p) => p?.actions ? p.actions.includes('apply') : p?.status === 'pending';
const proposalLabel = (p) => `제안 #${p.pid} · ${PROPOSAL_LABEL[p.status] || p.status}${p.reason ? ' · ' + clip(p.reason, 60) : ''}`;

function ensureCss() {
  if (document.querySelector('link[data-genoffice-css]')) return;
  const l = document.createElement('link');
  l.rel = 'stylesheet'; l.href = new URL('./genoffice-view.css', import.meta.url).href; l.dataset.genofficeCss = '1';
  document.head.appendChild(l);
}

/** 제안 한 줄 요약(카드) — DOCX 변경 추적 · PPTX 요소 전후 · 그 밖 요약 */
function changeLines(p) {
  const out = [];
  for (const c of p.changes || []) {
    if (c.type === 'insertion') out.push({ kind: 'ins', text: c.text });
    else if (c.type === 'deletion') out.push({ kind: 'del', text: c.text });
    else if (c.type === 'element') { if (c.before != null) out.push({ kind: 'del', text: c.before }); if (c.after != null) out.push({ kind: 'ins', text: c.after }); }
    else if (c.type === 'formatting') out.push({ kind: 'fmt', text: c.text || '서식' });
    // 도구 이름·주소 대신 하는 일로(2026-12-29 — 'insert_document s_1~s_23 · 슬라이드 12장 넣기(…)' → '슬라이드 12장 넣기(…)')
    else if (c.type === 'insert_document' && c.text) out.push({ kind: 'note', text: String(c.text).replace(/^insert_document\s+\S+\s*·\s*/, '').replace(/\s*·\s*「insert_document[\s\S]*$/, '') });
    else if (c.type === 'deleteSlide' && !c.text) out.push({ kind: 'note', text: '슬라이드 1장 지우기' });
    else out.push({ kind: 'note', text: c.text || [c.type, c.slide, (c.created || []).join(' ')].filter(Boolean).join(' ') });
  }
  return out.slice(0, 12);
}

const OfficeResults = {
  props: { rid: { type: Number, default: null } },
  template: `<div>
    <div class="gof-prop" v-for="p in proposals" :key="p.pid" :data-pid="p.pid" :data-status="p.status" data-testid="gof-proposal" @click="reveal(p)">
      <div class="gof-prop-head"><b>제안 #{{ p.pid }}</b><span class="muted">{{ p.mode === 'tracked' ? '변경 추적' : '반영 때 적용' }}</span><span class="chip" :data-status="p.status">{{ proposalLabel(p.status) }}</span></div>
      <p class="muted" v-if="p.reason">{{ p.reason }}</p>
      <ul class="gof-changes"><li v-for="(c, i) in changeLines(p)" :key="i" :class="c.kind">{{ clip(c.text, 80) }}</li></ul>
      <div class="row gof-acts" @click.stop>
        <template v-if="canDecide(p) && canEdit"><button class="small primary" :disabled="busy" @click="act(p, 'apply')" data-testid="gof-apply">반영</button><button class="small" :disabled="busy" @click="act(p, 'reject')" data-testid="gof-reject">거절</button></template>
        <button class="small" v-else-if="p.status === 'applied' && canEdit" :disabled="busy" @click="act(p, 'undo')" data-testid="gof-undo">되돌리기</button>
      </div>
    </div>
    <p v-for="(m, i) in memos" :key="'m'+i" class="gof-answer">{{ m.comment || '문서에 메모를 남겼습니다.' }}</p>
    <span v-for="a in files" :key="a.aid" class="gof-result-file"><button type="button" class="small" @click="downloadAttachment(a)" :title="a.name + ' 내려받기'">↓ {{ a.name }}</button><button v-if="canOpenResult && OPENABLE.test(a.name)" type="button" class="small" data-testid="gof-open-result" :title="a.name + ' 을(를) 이 문서와 같은 자리에 새 문서로 올리고 엽니다'" @click="openAttachment(a)">열기</button></span>
  </div>`,
  setup(props) {
    const d = inject('doc');
    const request = computed(() => d.request(props.rid));
    const proposals = computed(() => d.proposalsOf(props.rid));
    const memos = computed(() => (request.value?.comments || []).map((c) => d.s.memos.find((m) => m.mid === c.mid) || c));
    const files = computed(() => (request.value?.resultAttachments || []).map((aid) => d.attachment(aid)).filter(Boolean));
    return { ...inject('officeReview'), proposals, memos, files, changeLines, clip, OPENABLE, proposalLabel: (s) => PROPOSAL_LABEL[s] || s };
  },
};

// ── 답의 인용 링크(2026-12-03 — 사용자 지시 '클릭되는 인용'): AI 가 답에 [블록 12]·[s_3/e_5]·[Sheet1!B12] 꼴로 적은 자리를 누르면
// 편집기가 그 자리로 간다(server/office-mcp.js 의 todo 가 이 꼴을 알려 준다). 대괄호로 묶은 주소만 링크로 — 글 속 'A4' 같은 것은 건드리지 않는다
const CITE_RE = /\[(?:블록|block)\s*(\d{1,6})(?:\s*[–~-]\s*(\d{1,6}))?\]|\[(s_\d{1,6})(?:\s*\/\s*(e_[A-Za-z0-9_-]{1,40}))?\]|\[((?:'(?:[^']|'')+'|[^\s[\]!'"]+)!\$?[A-Za-z]{1,3}\$?\d{1,7}(?::\$?[A-Za-z]{1,3}\$?\d{1,7})?)\]/g;
/** 글 → [{text} | {text, go}] 조각 */
export function citeParts(text) {
  const s = String(text || ''); const out = []; let last = 0;
  for (const m of s.matchAll(CITE_RE)) {
    if (m.index > last) out.push({ text: s.slice(last, m.index) });
    const go = m[1] != null ? { kind: 'block', block: Number(m[1]), end: m[2] != null ? Number(m[2]) : null }
      : m[3] != null ? { kind: 'slide', slideId: m[3], el: m[4] || null }
        : { kind: 'range', range: m[5] };
    out.push({ text: m[0].slice(1, -1), go });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ text: s.slice(last) });
  return out;
}
const OfficeCite = {
  props: { text: { type: String, default: '' }, tag: { type: String, default: 'span' } },
  template: `<component :is="tag"><template v-for="(p, i) in parts" :key="i"><button v-if="p.go" type="button" class="linkish gof-cite" :title="'편집기에서 ' + p.text + ' 로 갑니다'" @click.stop="go(p.go)">{{ p.text }}</button><template v-else>{{ p.text }}</template></template></component>`,
  setup(props) {
    const d = inject('doc', null);
    const parts = computed(() => citeParts(props.text));
    const go = (g) => { if (d?.goto) d.goto(g); };
    return { parts, go };
  },
};

export const GenofficeView = {
  components: { FactsPick, FactsTag, RequestQuestion, ChatTab, PptxAgency, DocxAgency, AttachChips, DropZone, OfficeResults, OfficeCite, SkillMenu, SkillOptions, SkillWindows },
  props: { id: { type: String, required: true }, active: Boolean },
  emits: ['state', 'unavailable'],
  template: `<div class="gof" :data-kind="doc && doc.kind" data-testid="genoffice-view">
    <!-- [hwpx-cowork] 2026-11-30 HWPX 탭과 같은 자리: 문서 단추는 위쪽 막대의 문서 단추 자리(#office-document-controls — HWPX 의 [↓ 한글로 저장]처럼)에,
         문서 위 따로 한 줄(종류·제목·판·파일 받기)은 두지 않는다. 종류·판은 단추 이름·title 에 -->
    <Teleport to="#office-document-controls">
      <div v-if="active && doc" class="office-document-tools gof-document-tools" :data-doc-id="id" @focusout="onFileFocusOut" @keydown.esc.stop="fileOpen = false">
        <button v-if="fileItems.length" ref="fileBtn" type="button" class="gof-file" data-testid="gof-file-menu" aria-haspopup="menu" :aria-expanded="fileOpen ? 'true' : 'false'" title="파일: 열기·저장·내보내기·인쇄" @click="fileOpen = !fileOpen">
          <span class="office-work-label toolbar-label">파일</span><span aria-hidden="true">▾</span>
        </button>
        <section v-if="fileOpen" class="office-popover gof-file-pop" role="menu" aria-label="파일" data-testid="gof-file-items">
          <div class="office-popover-group">
            <button v-for="it in fileItems" :key="it.cmd" type="button" role="menuitem" :data-cmd="it.cmd" :disabled="it.edit && !canEdit" @click="runFile(it.cmd)">{{ it.label }}<span v-if="it.key" class="office-item-value">{{ it.key }}</span></button>
          </div>
        </section>
        <span v-if="doc.tutorialSession" class="tutorial-temp-label">임시 연습 문서</span>
        <button v-if="tutorial.on.value && tutorial.paused.value" type="button" class="gof-tutorial-btn" data-testid="tour-open" title="튜토리얼 계속하기" @click="tutorial.open()"><span><span class="gof-wide">튜토리얼 </span>계속하기</span></button>
        <button v-if="doc.tutorialSession" type="button" class="gof-tutorial-btn" data-testid="tutorial-complete" title="완료하고 문서함에 저장" :disabled="tutorial.saving.value" @click="tutorial.complete()"><span v-if="tutorial.saving.value">저장 중…</span><span v-else>완료<span class="gof-wide">하고 문서함에 저장</span></span></button>
        <button type="button" class="gof-export" data-testid="gof-download" :title="exportTip" @click="download">
          <span aria-hidden="true">↓</span><span class="office-work-label toolbar-label">{{ exportLabel }}</span>
        </button>
      </div>
    </Teleport>
    <div class="gof-main" :class="{ 'gof-agency-open': tab === 'agency', 'gof-stacked': stacked, 'gof-panel-min': stacked && panel.min, 'gof-resizing': resizing }" :style="panelVars">
      <div class="gof-editor">
        <div v-if="doc && doc.editable" role="group" aria-label="AI 제안 검토" class="gof-review-bar" :data-status="reviewTarget?.status || 'empty'" :data-pid="reviewTarget?.pid">
          <strong>AI 제안</strong>
          <select v-if="reviewChoices.length > 1" aria-label="검토할 제안" :value="reviewTarget.pid" :disabled="busy" @change="selectedPid = Number($event.target.value)">
            <option v-for="p in reviewChoices" :key="p.pid" :value="p.pid">{{ proposalLabel(p) }}</option>
          </select>
          <span v-else class="gof-review-label" role="status">{{ reviewTarget ? proposalLabel(reviewTarget) : '검토할 제안 없음' }}</span>
          <span v-if="!canEdit" class="muted">읽기 전용</span>
          <div class="gof-review-buttons">
            <button type="button" class="small primary" :disabled="busy || !canEdit || !canDecide(reviewTarget)" @click="act(reviewTarget, 'apply')">반영</button>
            <button type="button" class="small" :disabled="busy || !canEdit || !canDecide(reviewTarget)" @click="act(reviewTarget, 'reject')">거절</button>
            <button v-if="reviewTarget?.status === 'applied' && canEdit" type="button" class="small" :disabled="busy" @click="act(reviewTarget, 'undo')">되돌리기</button>
          </div>
        </div>
        <iframe v-if="editorUrl" :key="frameKey" ref="frame" class="gof-frame" :src="editorUrl" title="GenOffice 문서 편집기" data-testid="gof-frame" :data-app="editorApp" @load="onFrameLoad"></iframe>
        <div v-else-if="doc && cfg" class="gof-noeditor">
          <p><b>{{ kindLabel }}</b> 편집기 화면을 이 서버에서 아직 쓸 수 없습니다.</p>
          <p class="muted" v-if="doc.editable">AI가 보낸 제안은 위의 반영·거절 단추로 검토할 수 있습니다.</p>
          <p class="muted" v-else>지금은 읽기·질문만 됩니다.</p>
        </div>
      </div>
      <aside class="gof-panel" aria-label="AI 작업 창">
        <!-- [hwpx-cowork] 2026-12-06 HWPX AI 작업 창과 같은 경계선(style.css .splitter): 넓은 창은 왼쪽 가장자리를 끌어 폭,
             좁은 창(900px 이하 — 창이 아래로)은 위 손잡이를 끌어 높이(아주 낮게 끌거나 누르면 탭 줄만 남기고 접기, 탭을 누르면 다시 폄). 두 번 누르면(Home) 기본 크기.
             크기는 HWPX 탭과 같은 이 브라우저 기억(view.js readPanel·writePanel) -->
        <div class="splitter gof-splitter" role="separator" tabindex="0" data-testid="gof-panel-splitter" :aria-orientation="stacked ? 'horizontal' : 'vertical'" aria-label="AI 작업 창 크기 조절"
          :aria-valuenow="stacked ? Math.round((panel.min ? 0 : panel.h) * 100) : panel.w" :title="splitTip"
          @pointerdown="startResize" @dblclick="resetPanel" @keydown="keyResize"><span class="grip" aria-hidden="true"></span></div>
        <!-- [hwpx-cowork] 2026-11-30 HWPX AI 작업 창과 같은 탭 머리줄(style.css .tabs — 회색 띠·칸 채움·선택 탭 파란 글자와 밑줄, 진행 단계별 수 .cnt.ph-*).
             차례는 AI 작업 → 대화(사용자 지시) -->
        <div class="tabs" role="tablist" aria-label="AI 작업 창 탭">
          <button type="button" role="tab" :aria-selected="tab === 'work'" :class="{ active: tab === 'work' }" data-tab="ai" data-testid="gof-tab-work" @click="pickTab('work')">AI 작업<span v-for="g in glance" :key="g.ph" class="cnt" :class="'ph-' + g.ph" :title="g.tip" :data-testid="g.ph === 'act' ? 'gof-pending' : null">{{ g.n }}</span></button>
          <button v-if="chatOn" type="button" role="tab" :aria-selected="tab === 'chat'" :class="{ active: tab === 'chat' }" data-tab="chat" data-testid="gof-tab-chat" @click="pickTab('chat')">대화</button>
          <button v-if="agencyTab" type="button" role="tab" :aria-selected="tab === 'agency'" :class="{active: tab === 'agency'}" data-testid="gof-tab-agency" @click="pickTab('agency')">기관 서식</button>
        </div>
        <div v-if="tab === 'agency' && agencyTab && doc?.kind === 'docx'" class="gof-pane"><DocxAgency :can-edit="canEdit" :chat-on="chatOn" :selection="docxSelection" :prepare="prepareAgency" @chat="agencyChat" @applied="agencyApplied" @saved="agencySaved"/></div>
        <div v-if="tab === 'agency' && cfg?.pptxAgency && doc?.kind === 'pptx'" class="gof-pane"><PptxAgency :can-edit="canEdit" :chat-on="chatOn" :selection="pptxSelection" :prepare="prepareAgency" @chat="agencyChat" @applied="agencyApplied" @saved="agencySaved"/></div>
        <div v-if="chatOn" v-show="tab === 'chat'" class="gof-pane gof-chat-pane" data-testid="gof-chat-pane"><ChatTab/></div>
        <div v-show="tab === 'work'" class="gof-pane gof-work-pane tab-ai" data-testid="gof-work-pane">
        <!-- [hwpx-cowork] 2026-11-30 HWPX AI 작업 탭과 같은 꼴(panels.js AiTab · ui.js Composer 의 클래스): '새 요청' 카드 = 대상 칩 · 종류 칩 · 지시 · ✦ 보내기, 그 아래 'AI 작업' 목록 -->
        <p v-if="doc && !aiOn" class="muted gof-noai" data-testid="gof-noai">{{ kindLabel }} 문서는 GenOffice 에 AI 도구가 없어 AI 요청을 받지 않습니다. 왼쪽 편집기에서 고치고 [파일] 메뉴로 저장·내보내기 하세요.</p>
        <template v-if="doc && aiOn">
        <div class="sec-h">새 요청</div>
        <section class="composer docked gof-compose">
          <!-- [hwpx-cowork] 2026-12-03 대상 = 편집기에서 고른 곳(글·요소·칸). 고른 곳이 없거나 [문서 전체로]를 누르면 문서 전체 -->
          <div v-if="target" class="cmp-target" title="편집기에서 고른 곳이 대상입니다 — 다른 곳을 고르면 바뀝니다" data-testid="gof-target"><span class="ref" title="편집기에서 이 자리로 갑니다" @click="gotoTarget">{{ target.ref }}</span><span v-if="target.text" class="quote">「{{ clip(target.text, 70) }}」</span><button type="button" class="mini" title="고른 곳을 빼고 문서 전체를 대상으로 보냅니다" data-testid="gof-target-clear" @click="clearTarget">문서 전체로</button></div>
          <div v-else class="cmp-target" title="이 문서 전체가 대상입니다 — 편집기에서 글·요소·칸을 고르면 그곳이 대상이 됩니다" data-testid="gof-target"><span class="pill k">문서 전체</span></div>
          <div class="chips kinds" role="radiogroup" aria-label="요청 종류">
            <button type="button" class="chip k" :class="{ on: mode === 'edit' }" role="radio" :aria-checked="mode === 'edit'" :disabled="!doc.editable || !canEdit"
              data-kind="edit" title="AI 가 고칠 곳을 제안으로 남깁니다 — 반영·거절은 사람이 정합니다" @click="mode = 'edit'">고치기(제안)</button>
            <button type="button" class="chip k" :class="{ on: mode === 'ask' }" role="radio" :aria-checked="mode === 'ask'"
              data-kind="ask" title="문서를 고치지 않고 답만 받습니다" @click="mode = 'ask'">질문</button>
          </div>
          <SkillOptions v-if="skillOn" :ui="skillUi" @files="attachSkillFiles"/>
          <div class="chat-input-wrap cmp-input-wrap">
            <textarea ref="ta" v-model="text" rows="3" class="cmp-instr" aria-label="지시" :placeholder="mode === 'ask' ? '문서에 대해 물어보세요' : 'AI 에게 맡길 일을 적으세요(예: 첫 문단을 더 짧게 · / 로 skill)'" data-testid="gof-text" @keydown.ctrl.enter.prevent="send" @paste="pasteFiles"
              @keydown="onSkillKey" @input="onSkillInput" @compositionstart="composing = true" @compositionend="composing = false; onSkillInput($event)"></textarea>
            <SkillMenu v-if="menu.open" below :items="menuItems" :active="menu.i" @pick="pickMenu" @hover="(i) => menu.i = i"/>
          </div>
          <!-- [hwpx-cowork] 2026-12-01 첨부·모델 설정 — HWPX 요청 창(ui.js Composer)과 같은 부품·클래스. 서버가 첨부를 알 때만(store.s.attachOn — 옛 서버면 예전 창 그대로) -->
          <template v-if="attachOn">
            <div class="cmp-attach" data-testid="gof-attach">
              <DropZone ref="dz" compact label="첨부" title="자료 첨부 — 파일을 끌어다 놓거나, 눌러서 고르거나, 붙여 넣으세요" @files="addFiles"/>
              <button v-if="skillOn" type="button" class="small chat-skill-btn cmp-skill-btn" title="skill 관리 (/skill)" data-testid="gof-skill-btn" @click="openSkills()">skill</button>
              <select v-if="pickable.length" class="cmp-pick" @change="pickExisting" aria-label="문서 첨부함에서 고르기" title="이 문서에 올려 둔 첨부에서 고르기"><option value="">첨부함에서…</option><option v-for="a in pickable" :key="a.aid" :value="a.aid">{{ a.name }}</option></select>
              <FactsPick v-if="showFacts" v-model="facts" :disabled="sending" test-id="gof-facts"/>
            </div>
            <div class="cmp-chips" v-if="atts.length || uploading.length || draftSkills.length"><span v-for="k in draftSkills" :key="k.id" class="chat-skill-chip" :title="k.description || k.name" :data-skill="k.id">/{{ k.command || k.name }}<button type="button" class="x" :aria-label="k.name + ' 빼기'" @click="dropSkill(k.id)">×</button></span><AttachChips :aids="atts" removable @remove="removeAtt"/><span class="chip uploading" v-for="u in uploading" :key="u.id"><span class="spin dark"></span>{{ u.name }} 올리는 중…</span></div>
            <div v-show="canChooseRun && runOpen" :id="runId" class="cmp-run" role="group" aria-label="이 요청의 모델 설정" data-testid="gof-run">
              <div class="muted" v-if="runLoading" role="status">모델 목록 불러오는 중…</div>
              <div class="muted" v-else-if="runLoadError" role="alert">{{ runLoadError }} <button class="small" type="button" @click="loadRuns">다시 불러오기</button></div>
              <template v-else-if="runKind">
                <div class="cmp-run-fields">
                  <label>실행기<select ref="runSelect" :value="runDraft.kind" :disabled="sending" @change="chooseRunKind($event.target.value)">
                    <option v-for="k in officeRunKinds" :key="k.id" :value="k.id">{{ requestRunLabel(k.id) }}</option>
                  </select></label>
                  <label>모델<select :value="runDraft.custom ? '*' : runDraft.model" :disabled="sending" @change="chooseRunModel($event.target.value)">
                    <option value="">연결 기본값{{ runDefault.model ? ' · ' + runDefault.model : '' }}</option>
                    <option v-for="item in runKind.models" :key="item.id" :value="item.id">{{ item.label || item.id }}</option>
                    <option value="*">직접 입력…</option>
                  </select></label>
                  <label v-if="runEfforts.length">추론 강도<select v-model="runDraft.effort" :disabled="sending">
                    <option value="">기본값{{ runDraft.model && runModel?.defaultEffort ? ' · ' + runModel.defaultEffort : '' }}</option>
                    <option v-for="effort in runEfforts" :key="effort" :value="effort">{{ effort }}</option>
                  </select></label>
                </div>
                <label v-if="runDraft.custom">모델 ID<input v-model.trim="runDraft.model" :disabled="sending" maxlength="200" autocomplete="off" spellcheck="false" @input="runDraft.effort=''"/></label>
                <div v-if="runError" class="warn" role="alert">{{ runError }}</div>
                <div v-else class="muted">{{ runSettings && !runOnline ? '지정한 실행기가 연결되면 처리합니다.' : '이 요청에만 적용합니다.' }}</div>
              </template>
              <div class="muted" v-else-if="runView">DOCX·PPTX·XLSX 요청을 맡는 실행기(Codex·Claude Code·Gemini CLI·Antigravity·API 실행기)가 없습니다.</div>
            </div>
          </template>
          <div class="muted warn" v-if="runError && !runOpen">{{ runError }}</div>
          <div class="cmp-foot"><span class="spacer"></span>
            <div class="cmp-submit">
              <button v-if="attachOn && canChooseRun" ref="runToggle" class="small cmp-run-toggle" type="button" :class="{chosen: runSettings}" :aria-controls="runId" :aria-expanded="runOpen" :disabled="sending" :title="runTip" data-testid="gof-run-toggle" @click="toggleRun" @keydown.esc="closeRun">
                모델<span class="cmp-run-chevron" aria-hidden="true"></span>
              </button>
              <button type="button" class="small primary ai-send cmp-send" :disabled="!canSend" :title="runSettings ? runName + ' 실행기가 처리합니다 (Ctrl+Enter)' : 'AI 에게 맡기기 (Ctrl+Enter)'" @click="send" data-testid="gof-send"><span v-if="sending" class="spin"></span>보내기</button>
            </div>
          </div>
        </section>
        <div class="sec-h ai-list-h">AI 작업<span v-if="requests.length" class="ai-count">{{ requests.length }}건</span></div>
        </template>
        <p class="muted gof-empty" v-if="doc && aiOn && !requests.length && !looseProposals.length">AI 작업이 없습니다</p>
        <article class="gof-req" v-for="r in requests" :key="r.rid" :data-rid="r.rid" data-testid="gof-request">
          <div class="gof-req-head"><span class="chip" :data-status="r.status">{{ statusLabel(r.status) }}</span><span class="muted">#{{ r.rid }} · {{ r.by }} · {{ fmt(r.at) }}</span><span class="spacer"></span>
            <button class="icon small" v-if="['pending', 'working', 'awaiting_answer'].includes(r.status)" title="요청 취소" @click="cancel(r)">취소</button></div>
          <p class="gof-req-text">{{ r.mode === 'ask' ? '질문: ' : '' }}{{ r.text }}</p>
          <p v-if="r.target" class="gof-req-target muted" data-testid="gof-req-target">대상 <button type="button" class="linkish" title="편집기에서 이 자리로 갑니다" @click="gotoStored(r.target)">{{ r.target.label }}</button></p>
          <div class="gof-req-meta muted" v-if="(r.attachments || []).length || r.options?.runSettings || r.options?.facts" data-testid="gof-req-meta">
            <span v-for="a in r.attachments || []" :key="a.aid" class="chip att" :class="{ gone: a.deleted }" :title="a.deleted ? a.name + ' — 지워진 첨부' : a.name">{{ a.name }}</span>
            <span v-if="r.options?.runSettings" class="gof-req-run" :title="'이 요청의 모델 설정'">{{ runLine(r.options.runSettings) }}</span>
            <FactsTag :r="r"/>
          </div>
          <RequestQuestion :request="r" @answered="refresh"/>
          <p class="gof-answer" v-if="r.aiSummary" data-testid="gof-answer"><span class="ai">✦</span> <OfficeCite :text="r.aiSummary"/></p>
          <p class="warn" v-if="r.status === 'failed' && r.error && r.error !== r.aiSummary">{{ r.error }}</p>
          <OfficeResults :rid="r.rid"/>
        </article>
        <OfficeResults v-if="looseProposals.length"/>
        </div>
      </aside>
    </div>
    <SkillWindows v-if="skillOn && tab === 'work' && (skillUi.dialog || skillUi.pickerOpen)" :ui="skillUi"/>
  </div>`,
  setup(props, { emit }) {
    ensureCss();
    const doc = ref(null); const cfg = ref(null);
    const text = ref(''); const facts = ref(''); const mode = ref('edit'); const showFacts = computed(() => factsOn(null) && mode.value === 'edit'); const sending = ref(false); const busy = ref(false);
    const frame = ref(null);
    let timer = null; let stopped = false;
    // 대화 탭이 쓰는 문서 store(chat.js 의 inject('doc'))
    const store = officeDocStore(props.id);
    provide('doc', store);
    provide('officeResults', OfficeResults);
    store.beforeRequest = saveEditor;
    // 서버가 office 대화 경로를 아는가(/api/office/config 의 chat — 대화 연결 전 서버면 없다)도 함께 본다
    // AI 요청을 받는 종류인가(서버가 ai:false 를 줄 때만 끈다 — Markdown·HTML. 옛 서버는 값이 없어 그대로)
    const aiOn = computed(() => doc.value?.ai !== false);
    const chatOn = computed(() => state.config?.features?.chat === true && cfg.value?.chat === true && aiOn.value);
    // [hwpx-cowork] 2026-11-30 사용자 지시: AI 작업이 먼저(맨 앞·처음 열면 이 탭), 대화는 그 뒤
    const tab = ref('work');

    // ── AI 작업 창 크기(2026-12-06 사용자 지시 '모바일에서 끌어 움직이게, 원하면 크게 — HWPX 처럼') — app.js DocView 의 경계선과 같은 규칙·같은 기억(view.js) ──
    // 넓은 창: 왼쪽 가장자리를 끌어 폭(편집기는 360px 아래로 줄지 않음). 좁은 창(900px 이하): 위 손잡이를 끌어 높이(15~80%),
    // 아주 낮게(72px 아래) 끌거나 손잡이를 누르기만 하면 탭 줄만 남기고 접기, 탭을 누르면 다시 편다. 두 번 누르거나 Home = 기본 크기
    const stackQuery = matchMedia('(max-width: 900px)');
    const stacked = ref(stackQuery.matches);
    const onStack = () => { stacked.value = stackQuery.matches; };
    const panel = ref(readPanel());
    const resizing = ref(false);
    const panelVars = computed(() => ({ '--gof-panel-w': `${panel.value.w}px`, '--gof-panel-h': `${(panel.value.h * 100).toFixed(1)}%` }));
    const splitTip = computed(() => (stacked.value ? '끌어서 AI 작업 창 높이 조절 · 누르면 접기/펴기 · 두 번 누르면 기본 높이' : '끌어서 AI 작업 창 폭 조절 · 두 번 누르면 기본 폭'));
    // 저장할 때는 기억을 다시 읽어 이 창이 바꾼 칸만 덮는다(같은 기억을 쓰는 HWPX 탭의 고정·메모 설정을 건드리지 않게)
    const savePanel = () => { const { w, h, min } = panel.value; writePanel({ ...readPanel(), w, h, min }); };
    function setFold(min) { if (panel.value.min !== min) { panel.value = { ...panel.value, min }; savePanel(); } }
    function resetPanel() { panel.value = { ...panel.value, w: PANEL.w, h: PANEL.h, min: false }; savePanel(); }
    function startResize(e) {
      if (e.button !== 0) return;
      const el = e.currentTarget; const lay = el.closest('.gof-main')?.getBoundingClientRect(); const box = el.parentElement.getBoundingClientRect();
      if (!lay) return;
      e.preventDefault();
      try { el.setPointerCapture(e.pointerId); } catch { /* 잡지 못해도 끌기는 된다(끄는 동안 편집기 iframe 은 포인터를 받지 않는다) */ }
      const x0 = e.clientX; const y0 = e.clientY; const h0 = panel.value.h; let last = e; let moved = false; let raf = 0;
      const apply = () => {
        raf = 0;
        if (stacked.value) panel.value = { ...panel.value, ...panelHeightFrom(box.height + (y0 - last.clientY), lay.height, h0) };
        else panel.value = { ...panel.value, w: clampPanelW(box.width + (x0 - last.clientX), lay.width) };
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
        resizing.value = false;
        if (moved) savePanel();
        else if (stacked.value) setFold(!panel.value.min);   // 좁은 창: 손잡이를 누르기만 하면 접기/펴기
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
      const dw = { ArrowLeft: 1, ArrowRight: -1 }[e.key] * (e.shiftKey ? 80 : 24);
      if (dw) { e.preventDefault(); panel.value = { ...panel.value, w: clampPanelW(panel.value.w + dw, e.currentTarget.closest('.gof-main')?.clientWidth || 0) }; savePanel(); }
    }
    onMounted(() => stackQuery.addEventListener?.('change', onStack));
    onBeforeUnmount(() => stackQuery.removeEventListener?.('change', onStack));

    const pickTab = (t) => { tab.value = t; if (stacked.value) setFold(false); };
    function agencyChat(skill) { store.s.chatIntent = { skill }; tab.value = 'chat'; }
    function agencySaved() { store.s.skillRevision = (store.s.skillRevision || 0) + 1; }
    async function pptxSelection() {
      const sel = await control({ cmd: 'selection' });
      if (sel?.status !== 'ok' || !Number.isInteger(sel.result?.slide)) throw new Error('편집기에서 사용할 슬라이드를 선택해 주세요.');
      return sel.result;
    }
    // [2026-12-18] Word — 편집기에서 고른 블록(캐럿만 있어도 그 블록) {blocks:[처음, 끝]}
    async function docxSelection() {
      const sel = await control({ cmd: 'selection' });
      const b = sel?.status === 'ok' ? sel.result?.blocks : null;
      if (!Array.isArray(b) || b.length !== 2 || !b.every(Number.isInteger)) throw new Error('편집기에서 쓸 문단·표를 고르거나 그 자리에 캐럿을 두세요.');
      return sel.result;
    }
    const agencyTab = computed(() => (doc.value?.kind === 'pptx' && !!cfg.value?.pptxAgency) || (doc.value?.kind === 'docx' && !!cfg.value?.docxAgency));
    // [2026-12-18] 기관 서식 탭의 적용 뒤 편집기 다시 열기(Word 는 act() 처럼 reopen — followVersion 은 Word 를 건너뛴다). 다음 동작은 그것을 기다린다
    let agencyReopen = null;
    async function prepareAgency() {
      if (agencyReopen) await agencyReopen.catch(() => {});
      await saveEditor();
      const opened = bridge()?.state?.version;
      return opened ?? doc.value.version;
    }
    async function agencyApplied(updated) {
      const prior = doc.value?.version;
      doc.value = updated; store.sync(updated);
      if (updated?.kind !== 'docx') { await followVersion(updated); return; }
      if (updated.version === prior) return;
      const b = bridge();
      agencyReopen = (async () => { if (b && typeof b.reopen === 'function') await b.reopen(); else frameKey.value++; })();
      try { await agencyReopen; } finally { agencyReopen = null; }
    }
    watch(chatOn, (on) => { if (!on) tab.value = 'work'; });
    const pendingCount = computed(() => (doc.value?.proposals || []).filter((p) => p.status === 'pending').length);
    // AI 작업 탭의 진행 단계별 수 — HWPX 탭(ui.js requestGlance)과 같은 말·색: 확인 필요(반영·거절을 기다리는 제안) · AI 처리 중 · 응답 대기
    const glance = computed(() => {
      const reqs = doc.value?.requests || [];
      const run = reqs.filter((r) => r.status === 'working').length;
      const wait = reqs.filter((r) => r.status === 'pending').length;
      const out = [];
      const needsAnswer = reqs.filter(r => r.status === 'awaiting_answer' && r.by === state.me?.name).length;
      const attention = pendingCount.value + needsAnswer;
      if (attention) out.push({ ph: 'act', n: attention, tip: `확인 필요 ${attention}건 · 질문 ${needsAnswer}건, 제안 ${pendingCount.value}건` });
      if (run) out.push({ ph: 'run', n: run, tip: `AI 처리 중 ${run}건` });
      if (wait) out.push({ ph: 'wait', n: wait, tip: `응답 대기 ${wait}건 — 보냈고 AI가 아직 맡지 않음` });
      return out;
    });
    // 문서 탭 머리의 AI 진행 표시(app.js 탭 줄 .office-tab-item.ai-active 흐르는 띠 — HWPX DocView 의 aiPhase 와 같은 뜻, 2026-12-06):
    // 보내는 중·AI 처리 중 = run, 보냈고 아직 맡지 않음 = wait. 탭 줄은 받은 칸만 덮어쓴다(app.js updateTab)
    const aiPhase = computed(() => {
      if (sending.value) return 'run';
      const reqs = doc.value?.requests || [];
      if (reqs.some((r) => r.status === 'working')) return 'run';
      return reqs.some((r) => r.status === 'pending') ? 'wait' : '';
    });
    watch(aiPhase, (p) => emit('state', props.id, { aiPhase: p }), { immediate: true });

    // ── 첨부·모델 설정(2026-12-01 — HWPX 요청 창 ui.js Composer 와 같은 부품: DropZone·AttachChips·useRequestModel). 서버가 첨부를 알 때만 ──
    const attachOn = computed(() => !!store.s.attachOn);
    const atts = ref([]); const uploading = ref([]); const dz = ref(null);
    let uploadId = 0;
    const pickable = computed(() => (store.s.attachments || []).filter((a) => !atts.value.includes(a.aid)));
    async function addFiles(files) {
      const batch = files.map((f) => ({ id: ++uploadId, name: f.name }));
      const ids = new Set(batch.map((u) => u.id));
      uploading.value.push(...batch);
      try { const items = await store.uploadFiles(files); for (const a of items) if (a?.aid && !atts.value.includes(a.aid)) atts.value.push(a.aid); }
      finally { uploading.value = uploading.value.filter((u) => !ids.has(u.id)); }
    }
    function pickExisting(e) { const v = e.target.value; if (v && !atts.value.includes(v)) atts.value.push(v); e.target.value = ''; }
    const removeAtt = (aid) => { atts.value = atts.value.filter((x) => x !== aid); };
    function pasteFiles(e) { if (!attachOn.value) return; const f = [...(e.clipboardData?.files || [])]; if (f.length) { e.preventDefault(); addFiles(f); } }
    // 모델: 요청마다 실행기·모델·추론 강도(서버 features.requestRunSettings — HWPX 와 같은 스위치). server/office.js OFFICE_RUN_KINDS 기준
    const canChooseRun = computed(() => attachOn.value && !!state.config?.features?.requestRunSettings && !doc.value?.tutorialOwnAi);   // 연습 문서(완료해 문서함에 둔 것도)의 요청은 늘 예시 답변이라 실행기를 고르지 않는다
    const requestModel = useRequestModel(canChooseRun, () => store.s.agentMe?.sessions || []);
    const officeRunKinds = computed(() => requestModel.runKinds.value.filter((k) => OFFICE_RUN_KINDS.includes(k.id)));
    watch(() => [requestModel.runDraft.kind, officeRunKinds.value.map((k) => k.id).join()], () => {
      const k = requestModel.runDraft.kind;
      if (!k || OFFICE_RUN_KINDS.includes(k) || !requestModel.runView.value) return;
      const online = (store.s.agentMe?.sessions || []).find((x) => x.channel && OFFICE_RUN_KINDS.includes(x.runKind));
      requestModel.chooseRunKind(online?.runKind || officeRunKinds.value[0]?.id || '');
    });
    async function toggleRun() { if (!requestModel.runOpen.value) void store.refreshAgents(); await requestModel.toggleRun(); }
    watch(attachOn, (on) => { if (on) void store.refreshAgents(); }, { immediate: true });
    const runLine = (rs) => [requestModel.requestRunLabel(rs.kind), rs.model, rs.effort].filter(Boolean).join(' · ');
    const canSend = computed(() => !sending.value && !uploading.value.length && (!!text.value.trim() || atts.value.length > 0) && !requestModel.runError.value);
    // ── skill 고르기(2026-12-15 사용자 지시 'PPT 기관 서식도 HWPX 와 같게' — HWPX 요청 창 ui.js Composer 와 같은 useSkillPicker·SkillOptions·SkillWindows) ──
    // 이 요청에만 담는다(보내면 비움). 서버(server/routes/office.js)는 요청 몸 skills 를 chat.requestSkills 로 풀어 r.skills·묶음 첨부·지침으로
    const ta = ref(null);
    const draftSkillIds = ref([]);
    const skillDraft = reactive({
      get text() { return text.value; }, set text(v) { text.value = v; },
      get skills() { return draftSkillIds.value; }, set skills(v) { draftSkillIds.value = v; },
      get attachments() { return atts.value; }, set attachments(v) { atts.value = v; },
    });
    const skillOn = computed(() => attachOn.value && skillPickOn(store));
    const { draftSkills, loadSkills, menu, menuItems, composing, pickMenu, onSkillInput, onSkillKey, skillUi, openSkills, dropSkill } = useSkillPicker(store, {
      draft: skillDraft, field: 'text', input: ta, enabled: () => skillOn.value,
      selected: () => target.value?.text || '',
    });
    watch(skillOn, loadSkills, { immediate: true });
    function attachSkillFiles(ev) {
      const files = [...(ev.target.files || [])]; ev.target.value = '';
      if (files.length) addFiles(files).catch((e) => toastError(e, '파일을 올리지 못했습니다. '));
    }

    const base = `/api/office/${encodeURIComponent(props.id)}`;
    // 글 파일 문서(.py 등 — 2026-12-05 Android 앱, 서버가 ext 를 줄 때만): Markdown 편집기의 텍스트 모드로 열고 원래 확장자로 저장한다
    const kindLabel = computed(() => (doc.value?.ext ? '글 파일' : KIND_LABEL[doc.value?.kind] || (doc.value?.kind || '').toUpperCase()));
    // 위쪽 막대의 받기 단추 — HWPX 의 [↓ 한글로 저장]과 같은 꼴(종류를 이름에, 판은 title 에)
    const exportLabel = computed(() => (doc.value?.ext ? '파일로 저장' : `${kindLabel.value}${doc.value?.kind === 'md' ? '으로' : '로'} 저장`));
    const exportTip = computed(() => (doc.value ? `${doc.value.title}${doc.value.ext || '.' + doc.value.kind} 파일을 이 PC에 받습니다 · 판 ${doc.value.version}` : ''));
    const canEdit = computed(() => (doc.value?.perms || []).includes('edit'));
    provide('officeReview', { canEdit, canDecide, busy, act, reveal, downloadAttachment, openAttachment: (a) => openAttachment(a), canOpenResult: computed(() => !!cfg.value?.files) });
    const selectedPid = ref(null);
    const reviewChoices = computed(() => [...(doc.value?.proposals || [])].reverse());
    const reviewTarget = computed(() => {
      const choices = reviewChoices.value;
      return choices.find((p) => p.pid === selectedPid.value) || choices.find((p) => p.status === 'pending') ||
        choices.filter((p) => p.status === 'undone').sort((a, b) => (b.log.at(-1)?.at || '').localeCompare(a.log.at(-1)?.at || ''))[0] ||
        choices[0] || null;
    });
    watch(() => reviewChoices.value.find((p) => p.status === 'pending')?.pid, (pid, prior) => {
      if (pid && (prior == null || pid > prior) && reviewTarget.value?.status !== 'pending') selectedPid.value = null;
    });
    const requests = computed(() => [...(doc.value?.requests || [])].reverse());
    const looseProposals = computed(() => (doc.value?.proposals || []).filter((p) => p.rid == null).reverse());
    // 편집기 화면: DOCX = GenOffice Docs(화면 안 문서 모델 — 다리가 열기·저장), PPTX·PDF(·XLSX) = GenOffice 앱 화면 + 서버의 메인 코드(HTTP IPC).
    // 서버가 /api/office/config 의 docsEditor·editors 로 알려 준 것만(옛 서버면 안내만)
    const frameKey = ref(0);
    const editorApp = computed(() => (doc.value?.kind === 'docx' ? 'docs' : (cfg.value?.editors?.[doc.value?.kind] || '').split('/').filter(Boolean).pop() || ''));
    const editorUrl = computed(() => {
      if (!doc.value || !cfg.value) return '';
      const q = new URLSearchParams({ doc: doc.value.id, title: doc.value.title, author: state.me?.name || '사용자' });
      if (doc.value.kind === 'docx') { if (!cfg.value.docsEditor) return ''; q.set('watch', '1500'); return `${cfg.value.docsEditor}?${q}`; }
      const ed = cfg.value.editors?.[doc.value.kind];
      if (!ed) return '';
      q.set('app', editorApp.value);
      return `${ed}?${q}`;
    });
    /** 앱 화면(PPTX·PDF): 서버 판이 이 화면이 연(또는 저장한) 판과 다르면 — 저장 안 한 고침이 없을 때만 새 판으로 다시 연다 */
    let warnedConflict = false;
    async function followVersion(d) {
      if (!d || d.kind === 'docx') return;
      const b = bridge();
      if (!b?.state || b.state.version == null || b.state.saving || busy.value) return;
      if (d.version === b.state.version) { warnedConflict = false; return; }
      if (await b.isDirty().catch(() => false)) { if (!warnedConflict) { warnedConflict = true; toast('다른 곳에서 문서가 바뀌었습니다 — 편집기의 저장 안 한 고침을 저장하거나 버린 뒤 다시 엽니다', { kind: 'warn', ms: 7000 }); } return; }
      frameKey.value++;
    }
    const statusLabel = (s) => STATUS_LABEL[s] || s;
    let refreshId = 0;
    async function refresh() {
      const id = ++refreshId;
      try {
        const d = await api(base);
        if (id !== refreshId || stopped) return;
        doc.value = d;
        store.sync(d);
        if ((!d.editable || !canEdit.value) && mode.value === 'edit') mode.value = 'ask';
        emit('state', props.id, { title: d.ext ? d.title + d.ext : d.title, dirty: false, saving: false, failed: false, canRename: false });
        await followVersion(d);
      } catch (e) {
        if (e.status === 404) { stopped = true; emit('unavailable', props.id, 'missing'); }
      }
    }
    // [hwpx-cowork] 2026-12-21 실시간(서버 realtime 일 때만): 붙어 있으면 안전망 20초, 아니면 예전 2초
    let rt = null; let rtLive = false;
    function schedule() { clearTimeout(timer); if (!stopped) timer = setTimeout(async () => { if (props.active) await refresh(); schedule(); }, rtLive ? OFFICE_SAFETY_POLL_MS : POLL_MS); }
    function startRealtime() {
      // Pages(window.hwpxPages)·포트 없는 데스크톱(EventSource 방 — HWPX 문서만 받는다)은 예전 폴링 그대로
      if (rt || stopped || !cfg.value?.realtime || window.hwpxPages || window.hwpxDesktopEnvironment?.portless || typeof WebSocket !== 'function') return;
      rt = createOfficeRealtime({
        url: () => officeWsUrl(location, state.token, props.id),
        WebSocketImpl: WebSocket,
        // 보이지 않는 탭은 다시 읽지 않는다(예전 폴링과 같다) — 다시 보이면 watch(active) 가 읽는다
        onNote: () => { if (stopped) { rt?.stop(); return; } if (props.active) void refresh(); },
        onChat: (msg) => store.emitWs(msg),
        onAgent: () => { void store.refreshAgents(); },
        // 붙으면 한 번 다시 읽고(붙기 전에 놓친 알림) 느린 폴링으로, 끊기면 곧바로 2초 폴링으로
        onLive: (on) => { if (stopped) { rt?.stop(); return; } rtLive = on; if (on && props.active) void refresh(); schedule(); },
      });
      rt.start();
    }
    onMounted(async () => { cfg.value = await officeConfig(); store.s.pptxAgency = !!cfg.value.pptxAgency; store.s.docxAgency = !!cfg.value.docxAgency; await refresh(); schedule(); startRealtime(); });
    onBeforeUnmount(() => { stopped = true; clearTimeout(timer); rt?.stop(); rt = null; rtLive = false; });
    watch(() => props.active, (v) => { if (v) refresh(); });

    const bridge = () => { try { return frame.value?.contentWindow?.__hwpxBridge || null; } catch { return null; } };

    // ── 고른 곳(요청 대상)·자리 옮기기(2026-12-03) ──
    // GenOffice 앱 화면마다 있는 제어 손잡이(window.__genofficeControl — 데스크톱 GenOffice 의 'selection'·'open --block/--slide/--range' 가 쓰는 것)를
    // 같은 출처 iframe 이라 바로 부른다. 문서가 아직 안 떴으면 { status:'not_ready' } — 잠시 기다려 다시 묻는다
    const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
    async function control(req, wait = 3000) {
      const t0 = Date.now();
      for (;;) {
        let fn = null;
        try { fn = frame.value?.contentWindow?.__genofficeControl; } catch { fn = null; }
        let r = null;
        if (typeof fn === 'function') { try { r = await fn(req); } catch { return null; } }
        if (r && r.status !== 'not_ready') return r;
        if (Date.now() - t0 >= wait) return null;
        await sleep(250);
      }
    }
    /** 편집기 선택 → 요청 대상 꼴(server/office.js normalizeTarget 이 받는 꼴). 고른 것이 없으면 null */
    function selectionTarget(kind, res) {
      const x = res?.status === 'ok' ? res.result : null;
      if (!x) return null;
      if (kind === 'docx') {
        if (x.collapsed || !Array.isArray(x.blocks) || x.blocks.length !== 2) return null;
        const [a, b] = x.blocks; const t = String(x.text || '').slice(0, 2000);
        return { scope: 'selection', ref: a === b ? `블록 ${a}` : `블록 ${a}–${b}`, text: t, display: t, office: { blocks: [a, b], text: t } };
      }
      if (kind === 'pptx') {
        const els = (Array.isArray(x.elements) ? x.elements : []).map(String).filter((e) => /^e_[A-Za-z0-9_-]{1,40}$/.test(e)).slice(0, 50);
        if (!Number.isInteger(x.slide) || !els.length) return null;
        const ref = `슬라이드 ${x.slide + 1} · ${els.length === 1 ? els[0] : `요소 ${els.length}개`}`;
        return { scope: 'selection', ref, display: ref, office: { slide: x.slide, elements: els } };
      }
      if (kind === 'xlsx') {
        if (x.none || !x.sheet || !x.range) return null;
        const ref = `${x.sheet}!${x.range}`;
        return { scope: 'selection', ref, display: ref, office: { sheet: x.sheet, range: x.range } };
      }
      return null;
    }
    // 편집기에서 사용자가 실제로 고른 뒤에만 대상으로 삼는다(XLSX 는 늘 칸 하나가 골라져 있어, 문서를 열자마자 A1 이 대상이 되면 안 된다).
    // [문서 전체로]를 누르면 다음에 다시 고를 때까지 문서 전체
    const target = ref(null);
    let touched = false; let cleared = false; let selTimer = null;
    async function readSelection(wait = 0) {
      if (!touched || cleared || !doc.value) { target.value = null; store.s.sel = null; return null; }
      const t = selectionTarget(doc.value.kind, await control({ cmd: 'selection' }, wait));
      target.value = t;
      // 대화 탭(chat.js)도 같은 대상을 쓴다 — d.s.sel 이 있으면 d.targetFromCw(sel) 로 대상을 만든다
      store.s.sel = t ? { collapsed: false, office: t } : null;
      return t;
    }
    const rereadSoon = () => { clearTimeout(selTimer); selTimer = setTimeout(() => { void readSelection(); }, 180); };
    function onFramePointer() { touched = true; cleared = false; rereadSoon(); }
    // 편집기는 키를 뗀 뒤에야 선택을 고치기도 한다(Shift+방향키 — 실측 수백 ms) → 화면 선택이 바뀔 때도 다시 읽는다. 이미 사용자가 고르기 시작한 뒤에만
    // (인용 링크로 자리를 옮긴 것만으로는 대상을 만들지 않는다)
    function onFrameSelection() { if (touched && !cleared) rereadSoon(); }
    function clearTarget() { cleared = true; target.value = null; store.s.sel = null; }
    let outline = null;   // PPTX 슬라이드 id(s_n) → 차례 (인용 링크용, 판마다 다시 읽는다)
    async function slideIndexOf(id) {
      if (!outline || outline.version !== doc.value?.version) outline = await api(`${base}/outline`).catch(() => null);
      return outline?.slides?.find((s) => s.id === id)?.index ?? null;
    }
    /** 편집기를 그 자리로: {kind:'block', block} · {kind:'slide', slide|slideId, el?} · {kind:'range', range, sheet?} */
    async function goto(g) {
      if (!g) return;
      let t = null;
      if (g.kind === 'block') t = { kind: 'block', block: g.block };
      else if (g.kind === 'slide') {
        const slide = Number.isInteger(g.slide) ? g.slide : await slideIndexOf(g.slideId);
        if (slide == null) { toast(`${g.slideId} 슬라이드를 찾지 못했습니다`, { kind: 'warn' }); return; }
        t = { kind: 'slide', slide, ...(g.el ? { el: g.el } : {}) };
      } else if (g.kind === 'range') t = { kind: 'range', range: g.range, ...(g.sheet ? { sheet: g.sheet } : {}) };
      if (!t) return;
      const r = await control({ cmd: 'goto', target: t });
      if (!r) toast('편집기가 아직 열리지 않았습니다', { kind: 'warn' });
      else if (r.status === 'error') toast(r.error?.message || '그 자리로 가지 못했습니다', { kind: 'warn' });
    }
    store.goto = goto;
    store.targetFromCw = (sel) => sel?.office || null;
    const gotoTarget = () => { const o = target.value?.office; if (!o) return; void goto(o.blocks ? { kind: 'block', block: o.blocks[0] } : o.range ? { kind: 'range', range: o.range, sheet: o.sheet } : { kind: 'slide', slide: o.slide, el: o.elements[0] }); };
    /** 저장된 요청 대상(server/office.js normalizeTarget 꼴) → 그 자리 */
    const gotoStored = (t) => { if (!t) return; void goto(t.blocks ? { kind: 'block', block: t.blocks[0] } : t.range ? { kind: 'range', range: t.range, sheet: t.sheet } : { kind: 'slide', slide: t.slide, el: t.elements?.[0] || null }); };
    store.gotoStored = gotoStored;
    provide('officeCite', OfficeCite);

    // ── [파일] 메뉴 · 편집기 안 '열기' (서버가 files 를 알려 줄 때만 — 옛 서버·옛 편집기 다리에서는 메뉴가 없다) ──
    const officeFiles = inject('officeFiles', null);
    const fileOpen = ref(false); const fileBtn = ref(null);
    const frameMenu = ref([]);   // 지금 편집기 다리가 아는 명령(로드할 때 읽는다)
    const fileItems = computed(() => (cfg.value?.files && editorApp.value && editorApp.value !== 'docs' ? FILE_ITEMS.filter((it) => frameMenu.value.includes(it.cmd)) : []));
    function onFrameLoad() {
      // 다리는 편집기 모듈보다 먼저 돈다 — 로드 직후 한 번 읽고, 늦게 붙는 경우를 위해 잠시 뒤 한 번 더
      const read = () => { const m = bridge()?.menuItems; frameMenu.value = Array.isArray(m) ? [...m] : []; };
      read(); setTimeout(read, 1500);
      // 고른 곳이 바뀌는 때(누르기·끌기·방향키·Shift 고르기) — 그 뒤에 선택을 다시 읽는다. 잡기 단계(capture)로 받아 편집기가 막아도 듣는다
      try {
        const fd = frame.value?.contentDocument;
        if (fd && !fd.__hwpxSelWatch) { fd.__hwpxSelWatch = true; fd.addEventListener('mouseup', onFramePointer, true); fd.addEventListener('keyup', onFramePointer, true); fd.addEventListener('selectionchange', onFrameSelection); }
      } catch { /* 다른 출처면 대상 없이(문서 전체) */ }
    }
    watch(frameKey, () => { frameMenu.value = []; fileOpen.value = false; touched = false; cleared = false; target.value = null; store.s.sel = null; outline = null; });
    function onFileFocusOut(e) { if (fileOpen.value && !e.currentTarget.contains(e.relatedTarget)) fileOpen.value = false; }
    async function runFile(cmd) {
      fileOpen.value = false;
      const b = bridge();
      if (!b?.menu) { toast('편집기가 아직 열리지 않았습니다', { kind: 'warn' }); return; }
      const r = await b.menu(cmd);
      if (cmd === 'save') {
        if (r && r.ok !== false) toast(r.unchanged ? '바뀐 것이 없습니다' : '저장했습니다');
        else toastError(new Error(r?.error || '저장하지 못했습니다'));
      }
    }
    /** 편집기 화면(같은 출처의 iframe)이 부르는 것: 열기 → 앱 [파일 열기] · 만든 파일(예: Markdown → Word) → 이 문서와 같은 자리에 올려 새 탭 */
    async function onFrameMessage(e) {
      if (e.origin !== location.origin || !frame.value || e.source !== frame.value.contentWindow) return;
      const m = e.data && typeof e.data === 'object' ? e.data : null;
      if (!m?.hwpxOffice || !cfg.value?.files) return;
      if (m.hwpxOffice === 'file:open') {
        if (officeFiles?.run) officeFiles.run('file:open'); else toast('문서함에서 파일을 여세요');
        return;
      }
      if (m.hwpxOffice === 'file:import' && m.bytes && m.name) {
        try {
          const made = await uploadOfficeBytes(String(m.name), m.bytes, { space: doc.value?.space, folderId: doc.value?.folderId });
          toast(`‘${made.title}’ 문서를 만들었습니다`);
          if (officeFiles?.open) await officeFiles.open(made);
        } catch (x) { toastError(x, '새 문서를 만들지 못했습니다: '); }
      }
    }
    onMounted(() => addEventListener('message', onFrameMessage));
    onBeforeUnmount(() => removeEventListener('message', onFrameMessage));

    async function send() {
      const t = text.value.trim(); if (!canSend.value) return;
      const run = requestModel.runSettings.value; const runName = requestModel.runName.value;   // 보낸 뒤 resetRun 이 지우기 전에
      sending.value = true;
      try {
        // 첨부·모델 설정은 서버가 첨부를 알 때만 싣는다(옛 서버로 가는 몸은 예전 그대로)
        // 대상: 보내는 때의 선택을 다시 읽는다(제안 반영으로 번호가 바뀌었을 수 있다). 서버가 대상을 모르면(옛 서버 — 첨부도 모름) 싣지 않는다
        const tgt = attachOn.value ? await readSelection(1000) : null;
        const body = { text: t, mode: mode.value, ...(attachOn.value && atts.value.length ? { attachments: [...atts.value] } : {}), ...(attachOn.value && (run || (showFacts.value && facts.value)) ? { options: { ...(run ? { runSettings: run } : {}), ...(showFacts.value && facts.value ? { facts: facts.value } : {}) } } : {}),
          ...(skillOn.value && draftSkillIds.value.length ? { skills: [...draftSkillIds.value] } : {}),
          ...(doc.value?.tutorialSession && tutorial.step.value ? { tutorialStep: tutorial.step.value } : {}),
          ...(tgt ? { target: { scope: 'selection', ref: tgt.ref, ...(tgt.text ? { text: tgt.text } : {}), office: tgt.office } } : {}) };
        await saveEditor();
        await api(`${base}/requests`, { method: 'POST', body });
        text.value = ''; facts.value = ''; atts.value = []; draftSkillIds.value = []; requestModel.resetRun();
        toast(doc.value?.tutorialOwnAi ? '준비한 예시 답변을 부릅니다' : run ? `${runName} 실행기에 맡겼습니다` : 'AI 에게 맡겼습니다'); await refresh();
      }
      catch (e) { toastError(e); }
      finally { sending.value = false; }
    }
    async function cancel(r) {
      try { await api(`${base}/requests/${r.rid}/cancel`, { method: 'POST' }); await refresh(); } catch (e) { toastError(e); }
    }
    async function saveEditor() {
      const b = bridge();
      if (b && await b.isDirty()) {
        const saved = await b.save();
        if (!saved?.ok) throw new Error(`편집기 저장 실패: ${saved?.error || ''}`);
      }
    }
    /** 두 탭의 결정은 편집기의 저장과 새 판 열기를 같은 경로로 처리한다. */
    async function act(p, action) {
      if (!p || busy.value || !canEdit.value) return;
      busy.value = true;
      selectedPid.value = p.pid;
      const fx = officeFx?.(store, () => frame.value, action, p);   // [motion] 시작·다시 열기·결과만 알린다(기다리지 않고, 오류를 내지 않는다)
      try {
        const b = bridge();
        await saveEditor();
        const priorVersion = doc.value.version;
        const updated = await api(`${base}/proposals/${p.pid}/${action}`, { method: 'POST', body: { expectedStatus: p.status, expectedDecision: p.log.length } });
        await refresh();
        if (updated.version !== priorVersion) {
          fx?.reopening();
          if (b && typeof b.reopen === 'function') await b.reopen();
          else frameKey.value++;
        }
        fx?.ok();
        toast(action === 'apply' ? '반영했습니다' : action === 'reject' ? '거절했습니다' : '되돌렸습니다');
      } catch (e) { fx?.fail(e); toastError(e); await refresh(); }
      finally { busy.value = false; }
    }
    // ── 튜토리얼 안내(2026-12-29 — office-tutorial.js): 연습 문서일 때만 HWPX 와 같은 안내 실행기를 이 탭에 붙인다 ──
    const tutorial = officeTutorial({ props, store, doc, frame, frameKey, bridge, refresh, saveEditor, text, atts, tab, pickTab, busy, sending });

    /** 카드 → 편집기 안의 그 제안 자리(작성자 = 제안 번호) */
    function reveal(p) {
      if (!p.author) return;
      try {
        const d = frame.value?.contentDocument; if (!d) return;
        const el = d.querySelector(`[data-ins-author="${CSS.escape(p.author)}"], [data-del-author="${CSS.escape(p.author)}"]`);
        if (!el) return;
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        el.classList.add('hwpx-flash'); setTimeout(() => el.classList.remove('hwpx-flash'), 1600);
      } catch { /* 편집기가 아직 안 뜸 */ }
    }
    async function downloadFile(url, name) {
      try {
        const r = await fetch(url, { headers: { Authorization: `Bearer ${state.token}` } });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const objectUrl = URL.createObjectURL(await r.blob());
        const a = document.createElement('a'); a.href = objectUrl; a.download = name; a.click();
        setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
      } catch (e) { toastError(e, '파일을 받지 못했습니다: '); }
    }
    function downloadAttachment(a) { return downloadFile(`${base}/attachments/${encodeURIComponent(a.aid)}`, a.name); }
    /** 결과 파일 → 이 문서와 같은 자리(문서함·폴더)에 새 문서로 올리고 연다(2026-12-03 — AI 가 만든 새 파일). 서버가 files 를 알 때만 단추가 보인다 */
    async function openAttachment(a) {
      try {
        const r = await fetch(`${base}/attachments/${encodeURIComponent(a.aid)}`, { headers: { Authorization: `Bearer ${state.token}` } });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const made = await uploadOfficeBytes(a.name, new Uint8Array(await r.arrayBuffer()), { space: doc.value?.space, folderId: doc.value?.folderId });
        toast(`‘${made.title}’ 문서를 만들었습니다`);
        if (officeFiles?.open) await officeFiles.open(made);
      } catch (e) { toastError(e, '새 문서로 열지 못했습니다: '); }
    }
    async function download() {
      try { await saveEditor(); await downloadFile(`${base}/file`, `${doc.value.title}${doc.value.ext || '.' + doc.value.kind}`); }
      catch (e) { toastError(e); }
    }
    return { stacked, panel, panelVars, resizing, splitTip, startResize, resetPanel, keyResize, aiOn, refresh, fileOpen, fileBtn, fileItems, onFrameLoad, onFileFocusOut, runFile, cfg, frameKey, editorApp, chatOn, tab, pickTab, pendingCount, glance, exportLabel, exportTip, doc, text, facts, showFacts, mode, sending, busy, frame, kindLabel, canEdit, requests, looseProposals, editorUrl, statusLabel, fmt, clip, send, cancel, download,
      selectedPid, reviewChoices, reviewTarget, proposalLabel, canDecide, act, pptxSelection, docxSelection, agencyTab, prepareAgency, agencyApplied, agencyChat, agencySaved,
      // 고른 곳·자리 옮기기(2026-12-03)
      target, clearTarget, gotoTarget, gotoStored, tutorial,
      // 첨부·모델 설정(2026-12-01)
      ...requestModel, toggleRun, officeRunKinds, runLine, canSend, attachOn, atts, uploading, dz, pickable, addFiles, pickExisting, removeAtt, pasteFiles, canChooseRun,
      // skill 고르기(2026-12-15)
      ta, skillOn, skillUi, draftSkills, menu, menuItems, composing, pickMenu, onSkillInput, onSkillKey, openSkills, dropSkill, attachSkillFiles };
  },
};
