// AI 작업 창의 '대화' 탭(2026-11-29 — docs/CHAT_2026-11-29.md, 서버 server/chat.js·server/routes/chat.js).
// 문서마다 대화 기록 · 대화 한 차례 = AI 요청 하나(결과 제안은 그 자리에서 반영·거절) · skill(내 것·공용·기본 제공) · 기본 프롬프트(조직·내 기본·문서·대화).
// 서버가 /api/config features.chat 을 알려 줄 때만 탭이 보인다(panels.js). 이 파일을 읽지 못해도 다른 탭은 그대로다(panels.js 가 따로 읽는다)
import { ref, reactive, computed, watch, inject, onMounted, onBeforeUnmount, nextTick } from '/vendor/vue.esm-browser.prod.js';
import { state, api, toast, toastError, fmtShort, clip, copyText, docWorkEnv } from './util.js';
import { ResultView, RequestActions, RequestActivity, requestBadge, focusIn, FloatWin, Hint } from './ui.js';
// [hwpx-cowork] 2026-12-08 사용자 지시: AI 작업 탭과 대화 탭은 동일한 보낼 곳·모델 선택 UI 를 쓴다(request-model.js 공용 부품)
import { RequestModelPanel, useRequestRouteModel } from './request-model.js';
// [hwpx-cowork] 2026-12-09 skill 창의 기관 서식 거르기가 예전 기관 서식 패널의 지정 칸·매크로 단추를 그대로 쓴다
import { AgencySkillSelect, AgencySkillMacros, documentSkill, skillQuery, AGENCY_ASSIGNED_EVENT } from './agency-macro-menu.js';
import { FactsPick, FactsTag, factsOn } from './fill-places.js';   // [hwpx-cowork] 2026-12-22 자료 고르기·채울 곳
import { BundleSendChip, RequestBundleTags } from './format-bundle.js';   // [hwpx-cowork] 2026-12-20 서식묶음 칩·요청 표지
import { AgencyStructure, AgencyPage, AgencyComparison, AgencyFields, MacroThumb } from './agency-structure.js';
import { AgencyEvaluation, skillEvalOn } from './agency-eval.js';   // [hwpx-cowork] 2026-12-19 서식 평가(엔진·내 평가) — features.skillEval 일 때만
import { ensureChatCss, SCOPE_LABEL, agencyOn, AGENCY_LEARN, slashSplit, SkillMenu, SkillOptions, useSkillPicker } from './skill-pick.js?v=20261218-docx';
export { withJosa, fillStarter, slashItems, slashSplit, removedBuiltinNote } from './skill-pick.js?v=20261218-docx';

export const MODES = [
  { id: 'ask', label: '질문', tip: '문서를 고치지 않고 답만 받습니다' },
  { id: 'edit', label: '편집', tip: '고칠 곳을 제안으로 받습니다(반영은 직접)' },
  { id: 'review', label: '검토', tip: '글은 그대로 두고 의견을 메모로 받습니다' },
];
const MODE_LABEL = Object.fromEntries(MODES.map((m) => [m.id, m.label]));
const REPLY = [{ id: 'auto', label: '보통' }, { id: 'brief', label: '짧게' }, { id: 'detail', label: '자세히' }, { id: 'bullets', label: '개조식' }];
const ROUTE = [{ id: 'auto', label: '자동' }, { id: 'agent', label: '내 AI' }, { id: 'server', label: '서버 AI' }, { id: 'queue', label: '대기열' }];
const HELP = '/help.html#chat';

const DRAFTS = new Map();
const lsKey = (docId) => `hwpx.chat.last.${docId}`;
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* 저장소 막힘 */ } };
const replyOf = (r) => (r ? (r.aiSummary || (r.summaryBy === 'ai' ? r.summary : '') || '') : '');
// office 문서(DOCX·PPTX·XLSX)의 대상은 편집기에서 고른 곳 — 그 자리 꼴(office)도 함께 보낸다(2026-12-03, server/office.js normalizeTarget)
const pick = (t) => (t ? { ref: t.ref, start: t.start, end: t.end, text: t.text, refs: t.refs, ...(t.tableKey ? { tableKey: t.tableKey } : {}), ...(t.office ? { office: t.office } : {}) } : null);

// ───────── 한 차례(사람 + AI) ─────────
import { RequestQuestion } from './request-question.js';
import { AiSessionWin, aiSessionsOn } from './ai-sessions.js';   // [hwpx-cowork] 2026-12-23 이 문서의 AI 작업 폴더

const ChatTurn = {
  components: { RequestQuestion, ResultView, RequestActions, RequestActivity, RequestBundleTags, FactsTag },
  props: { u: Object, thread: Object, readOnly: Boolean },
  emits: ['edit', 'retry', 'stop', 'branch', 'skill'],
  template: `<div class="ct" :data-turn="u.id" :class="{ 'ct-old': u.superseded }">
    <div class="ct-me" :class="{ other: u.mine === false, fromtab: u.origin && u.origin !== 'chat' }">
      <div class="ct-meta"><b v-if="!u.mine && u.by" class="ct-by">{{ u.by }}</b>
        <span v-if="u.origin && u.origin !== 'chat'" class="ct-origin" :title="originTip">{{ u.kindLabel || 'AI 작업' }}</span>
        <span v-else class="ct-mode" :class="'m-' + u.mode" :title="modeTip">{{ modeLabel }}</span>
        <button v-if="u.target" class="ct-target linkish" :title="u.target.scope === 'document' ? '문서 전체' : '누르면 그 자리로'" @click="goTarget">{{ u.target.label }}</button>
        <span v-for="k in u.skills" :key="k.id" class="ct-skill" :title="scopeLabel(k.scope)">/{{ k.command || k.name }}</span>
        <span v-if="u.history" class="ct-hist" title="이 차례는 앞 대화를 함께 보냈습니다">+앞 대화</span>
        <RequestBundleTags v-if="r" :r="r" bundle-only/>
        <FactsTag v-if="r" :r="r"/>
        <span class="spacer"></span><span class="muted ct-at">{{ fmtShort(u.at) }}</span></div>
      <div v-if="u.hidden" class="ct-text muted" title="다른 사람이 맡긴 AI 작업의 지시는 그 사람만 봅니다(AI 작업 탭과 같음)">(지시 비공개)</div>
      <div v-else class="ct-text pre">{{ u.text || (u.kindLabel ? '[' + u.kindLabel + ']' : '') }}</div>
      <div v-if="officeResults && !u.hidden && r?.attachments?.length" class="cmp-chips">
        <span v-for="aid in r.attachments" :key="aid" class="chip att">{{ d.attachment(aid)?.name || '지워진 첨부' }}</span>
      </div>
      <div class="ct-acts"><button v-if="!u.hidden" class="mini" title="복사" @click="copy(u.text || '')">복사</button>
        <button v-if="canAct && u.mine !== false && !u.superseded && !u.hidden" class="mini ct-edit" :title="thread?.main ? '이 글을 고쳐 다시 보냅니다(이 차례만 거둡니다)' : '이 글을 고쳐 다시 보냅니다(이 차례부터 뒤는 거둡니다)'" @click="$emit('edit', u)">고치기</button></div>
    </div>
    <div class="ct-ai" :class="phaseCls">
      <div class="ct-ai-head"><span class="ct-ai-name">✦ AI</span><span v-if="r && badgeShow" class="pill req-st" :class="badge.cls" :title="badge.title">{{ badge.label }}</span>
        <span v-if="r?.handledBy && r.status === 'done'" class="muted ct-who" :title="r.model ? '모델 ' + r.model : ''">{{ r.handledBy }}</span>
        <span class="spacer"></span>
        <span class="muted" v-if="r" :title="'AI 작업 #' + r.rid">#{{ r.rid }}</span></div>
      <div v-if="!r" class="ct-wait muted"><span class="ph-dots" aria-hidden="true"><i></i><i></i><i></i></span> 보내는 중</div>
      <template v-else>
        <div v-if="r.status === 'pending' || r.status === 'working'" class="ct-wait"><span class="ph-dots" aria-hidden="true"><i></i><i></i><i></i></span>
          <span>{{ r.status === 'working' ? '답을 쓰는 중' : waitText }}</span></div>
        <component v-if="reply && officeCite" :is="officeCite" tag="div" class="ct-reply pre" :text="reply"/>
        <div v-else-if="reply" class="ct-reply pre">{{ reply }}</div>
        <div v-else-if="r.status === 'done'" class="ct-reply muted">(답 글 없이 끝났습니다)</div>
        <div v-if="r.status === 'failed'" class="ct-fail">실패: {{ r.error || '알 수 없음' }}</div>
        <div v-if="r.status === 'cancelled'" class="ct-fail muted">멈춤</div>
        <RequestQuestion :request="r"/>
        <RequestActivity :rid="r.rid" place="talk"/>
        <div v-if="r.agencySkill" class="ct-skillsaved" :data-skill="r.agencySkill.id"><span>✦ skill 「{{ r.agencySkill.name }}」 {{ r.agencySkill.version > 1 ? r.agencySkill.version + '판으로 고침' : '저장함' }}</span>
          <span class="spacer"></span><button class="mini primary" title="배운 예시·스타일·구성 요소를 확인하고 예시 문서를 만들어 봅니다" @click="$emit('skill', r.agencySkill.id)">확인·예시 만들기</button></div>
        <RequestActions v-if="hasResults && !officeResults" :rid="r.rid" place="chat"/>
        <details v-if="hasResults" class="ct-results" :open="openResults" @toggle="openResults = $event.target.open">
          <summary>결과 {{ resultText }}</summary>
          <component v-if="openResults && officeResults" :is="officeResults" :rid="r.rid"/>
          <ResultView v-else-if="openResults" :rid="r.rid" compact bare/>
        </details>
      </template>
      <div class="ct-acts" v-if="r">
        <button class="mini" v-if="reply" title="답 복사" @click="copy(reply)">복사</button>
        <button v-if="canAct && ['pending', 'working', 'awaiting_answer'].includes(r.status)" class="mini ct-stop" title="이 차례의 AI 작업을 멈춥니다" @click="$emit('stop', u)">멈추기</button>
        <button v-if="canAct && ['done','failed','cancelled'].includes(r.status) && !u.superseded" class="mini ai-send ct-retry" title="같은 글로 다시 처리합니다" @click="$emit('retry', u)">다시</button>
        <button v-if="!u.superseded" class="mini ct-branch" title="이 차례까지를 새 대화로 이어 갑니다(여기서 이어서)" @click="$emit('branch', u)">이어서</button>
      </div>
    </div>
  </div>`,
  setup(props) {
    const d = inject('doc');
    const officeResults = inject('officeResults', null);
    // office 문서의 답: [블록 12]·[s_3/e_5]·[Sheet1!B12] 를 누르면 편집기가 그 자리로(genoffice-view.js OfficeCite — 2026-12-03)
    const officeCite = inject('officeCite', null);
    const r = computed(() => {
      const u = props.u;
      if (u.rid != null) return d.request(u.rid) || u.request || null;
      return (d.s.requests || []).find((x) => x.chat?.thread === props.thread?.id && x.chat?.turn === u.id) || null;
    });
    const reply = computed(() => replyOf(r.value) || props.u.request?.reply || '');
    const badge = computed(() => requestBadge(d, r.value));
    const badgeShow = computed(() => r.value && (r.value.status !== 'done' || (officeResults && badge.value.phase === 'act')));
    const phaseCls = computed(() => (r.value ? `st-${r.value.status}` : 'st-sending'));
    const waitText = computed(() => (r.value?.delivery ? `${r.value.delivery.agent || '연결된 AI'}에 전달됨` : '대기열에 있습니다'));
    const counts = computed(() => {
      const x = r.value; if (!x) return { p: 0, m: 0, f: 0 };
      const ps = d.proposalsOf ? d.proposalsOf(x.rid) : [];
      return { p: officeResults ? ps.length : ps.filter((p) => !['superseded', 'undone'].includes(p.status)).length,
        m: (x.comments || []).length, f: officeResults ? (x.resultAttachments || []).length : 0 };
    });
    const hasResults = computed(() => counts.value.p + counts.value.m + counts.value.f > 0);
    const resultText = computed(() => [counts.value.p ? `제안 ${counts.value.p}건` : '', counts.value.m ? `메모 ${counts.value.m}건` : '', counts.value.f ? `파일 ${counts.value.f}개` : ''].filter(Boolean).join(' · '));
    const openResults = ref(false);
    const modeLabel = computed(() => MODE_LABEL[props.u.mode] || '편집');
    // 이 차례를 고치고·다시·멈출 수 있는가: 읽기만 하는 대화가 아니고 내가 보낸 차례(관리자는 멈추기·다시도)
    const canAct = computed(() => !props.readOnly && (props.u.mine !== false || state.me?.role === 'admin'));
    const originTip = computed(() => (props.u.origin === 'memo' ? '메모 답장에서 AI에게 맡긴 작업' : 'AI 작업 탭에서 맡긴 작업'));
    const modeTip = computed(() => MODES.find((m) => m.id === props.u.mode)?.tip || '');
    const scopeLabel = (s) => SCOPE_LABEL[s] || '';
    async function copy(text) { toast((await copyText(text)) ? '복사했습니다' : '복사하지 못했습니다'); }
    function goTarget() {
      const t = r.value?.target;
      if (t?.office && d.gotoStored) { d.gotoStored(t.office); return; }
      if (t && t.scope !== 'document' && t.ref) focusIn(d, { ref: t.ref, start: t.start, end: t.end });
    }
    return { d, r, reply, badge, badgeShow, phaseCls, waitText, hasResults, resultText, openResults, officeResults, officeCite, modeLabel, modeTip, scopeLabel, copy, goTarget, fmtShort, canAct, originTip };
  },
};

// ───────── 기관 서식 skill 확인(2026-12-03 — 서버 GET /api/chat/skills/:sid/agency) ─────────
// 사람이 학습 결과를 믿고 쓰게: 배운 예시 문서(가린 사본)를 문서로 열어 보기 · 역할 스타일·구성 요소·칸 자리·가린 개인정보 · 예시 요청으로 실제 문서 만들어 보기 · 만든 예시 다시 열기
const AgencyDetail = {
  components: { AgencyStructure, AgencyPage, AgencyComparison, AgencyFields, MacroThumb, AgencyEvaluation },
  props: { skill: Object },
  emits: ['relearn'],
  template: `<div class="agd" :data-agency="skill.id">
    <div v-if="loading" class="muted agd-wait"><span class="spin"></span> 읽는 중</div>
    <div v-else-if="err" class="error">{{ err }}</div>
    <template v-else-if="info">
      <section class="agd-sec">
        <div class="agd-h">배운 예시 문서 <span class="muted">{{ info.examples.length }}개 · 최신 {{ info.version }}판</span></div>
        <template v-for="x in info.examples" :key="x.n">
        <div class="agd-ex">
          <span class="agd-exn">예시 {{ x.n }}</span><span class="agd-exl" :title="x.label">{{ x.label || x.resource }}</span>
          <span v-if="info.format === 'pptx'" class="muted">슬라이드 {{ x.slides }}장 · 레이아웃 {{ x.layouts.length }}개</span>
          <span v-else-if="info.format === 'docx'" class="muted">블록 {{ x.blocks }}개</span>
          <span v-else class="muted">{{ x.paragraphs }}문단<template v-if="x.tables"> · 표 {{ x.tables }}</template><template v-if="x.pictures"> · 그림 {{ x.pictures }}</template><template v-if="x.sections > 1"> · 구역 {{ x.sections }}</template></span>
          <span class="spacer"></span>
          <button v-if="info.format !== 'docx'" type="button" class="mini" :aria-expanded="example === x.n" @click="example = example === x.n ? null : x.n">{{ info.format === 'pptx' ? '슬라이드 미리보기' : '쪽 미리보기' }}</button>
          <button class="mini" :disabled="busy" title="이 skill 에 저장된 예시(개인정보를 가린 사본)를 내 문서함에 문서로 엽니다" @click="openTemplate(x.n)">템플릿 열기</button>
        </div>
        <AgencyPage v-if="example === x.n" :info="info" :example="x.n" @close="example = null"/>
        <AgencyFields v-if="x.fields?.length" :fields="x.fields" :busy="busy" @fill="openTemplate(x.n, $event)"/>
        </template>
        <div class="muted agd-note" v-if="info.masked?.total">개인정보 {{ info.masked.total }}곳을 가렸습니다<template v-if="info.masked.kinds?.length"> ({{ info.masked.kinds.join(' · ') }})</template> — 템플릿을 열어 남은 것이 없는지 확인하세요.</div>
        <div class="muted agd-note" v-else>가린 개인정보 없음 — 템플릿을 열어 이름·연락처가 남지 않았는지 확인하세요.</div>
        <div class="muted agd-note" v-if="info.paper">용지 {{ info.paper }}</div>
      </section>
      <AgencyComparison v-if="info.previousVersions?.length" :info="info"/>
      <AgencyStructure :info="info" @relearn="$emit('relearn', { ...skill, region: $event })"/>
      <AgencyEvaluation v-if="evalOn" :info="info"/>
      <section class="agd-sec" v-if="info.format === 'docx' && info.macros?.length">
        <div class="agd-h">Word 매크로 <span class="muted">예시의 블록 범위 — Word 편집기 [기관 서식] 탭에서 넣습니다</span></div>
        <div v-for="m in info.macros" :key="m.name" class="agd-part"><b>{{ m.name }}</b> <span class="muted">예시 {{ m.example }} · {{ m.from }}{{ m.to && m.to !== m.from ? ' ~ ' + m.to : '' }}</span></div>
      </section>
      <section class="agd-sec" v-if="info.format === 'pptx' && info.macros?.length">
        <div class="agd-h">PPT 매크로</div>
        <div class="agd-macros"><div v-for="m in info.macros" :key="m.name" class="agd-macro"><MacroThumb :sid="info.id" :version="info.version" :name="m.name" :w="240"/>
          <div><b>{{ m.name }}</b><div class="muted">예시 {{ m.example }} · {{ m.elements ? '요소 ' + m.elements.length + '개' : '슬라이드 전체' }}</div></div></div></div>
      </section>
      <section class="agd-sec" v-if="info.styles.length">
        <div class="agd-h">역할 스타일 <span class="muted">{{ info.styles.length }}</span></div>
        <div class="agd-chips"><template v-for="s in info.styles" :key="s.name">
          <button v-if="s.from && info.format !== 'pptx' && info.format !== 'docx'" type="button" class="chip agd-link" :aria-expanded="styleSample === s" :title="'예시 ' + s.example + ' · ' + s.from" @click="styleSample = styleSample === s ? null : s">{{ s.name }}</button>
          <span v-else class="chip">{{ s.name }}</span>
        </template></div>
        <AgencyPage v-if="styleSample" :info="info" :example="styleSample.example" :at="styleSample.from" :label="styleSample.name" @close="styleSample = null"/>
      </section>
      <section class="agd-sec" v-if="info.skeletons?.length">
        <div class="agd-h">뼈대 <span class="muted">예시에서 그대로 쓰는 개체 — 글은 AI 가 바꿔 씁니다</span></div>
        <div v-for="k in info.skeletons" :key="'k' + k.name" class="agd-part"><b>{{ k.name }}</b> <span class="muted">{{ k.use }}</span>
          <div class="muted agd-note">예시 {{ k.example }} · {{ k.from }}{{ k.to && k.to !== k.from ? ' ~ ' + k.to : '' }} · 문단 {{ k.paragraphs }}{{ k.tables ? ' · 표 ' + k.tables : '' }}{{ k.pictures ? ' · 그림 ' + k.pictures : '' }}<template v-if="k.stripped?.length"> · 뺀 조판 부호: {{ k.stripped.join(', ') }}</template></div></div>
      </section>
      <section class="agd-sec" v-if="info.tables?.length || info.images?.length">
        <div class="agd-h">표·상자 꼴 <span class="muted">예시에서 뽑은 모양 — AI 가 새로 그리고 서버가 꼴을 입힙니다</span></div>
        <div v-for="t in info.tables || []" :key="'t' + t.name" class="agd-part"><b>{{ t.name }}</b> <span class="muted">{{ t.summary }}</span></div>
        <div v-for="g in info.images || []" :key="'g' + g.name" class="agd-part"><b>{{ g.name }}</b> <span class="muted">그림{{ g.size ? ' · ' + g.size : '' }}</span></div>
      </section>
      <section class="agd-sec" v-if="info.parts.length">
        <div class="agd-h">구성 요소 <span class="muted">예전 방식(예시 끼워 넣기) — 고쳐 학습으로 표 꼴로 바꾸세요</span></div>
        <div v-for="p in info.parts" :key="p.name + p.from" class="agd-part"><b>{{ p.name }}</b> <span class="muted">예시 {{ p.example || 1 }} · {{ p.from }}{{ p.to && p.to !== p.from ? ' ~ ' + p.to : '' }}</span>
          <span v-for="z in p.slots || []" :key="z" class="chip agd-slot" title="쓸 때 채우는 칸">{{ z }}</span></div>
      </section>
      <section class="agd-sec">
        <div class="agd-h">예시 만들기 <span class="muted">이 skill 로 실제 문서를 써 봅니다(내 문서함에 새 문서)</span></div>
        <div class="agd-prompts"><button v-for="(p, i) in info.prompts" :key="i" class="chip agd-prompt" :title="p.text" :disabled="busy" @click="sample(p)">{{ p.label }}</button></div>
        <div class="agd-custom"><textarea v-model="custom" rows="2" maxlength="4000" :placeholder="info.format === 'pptx' ? '예: 5장 분량의 사업 추진 계획 발표자료' : info.format === 'docx' ? '예: 3쪽 분량의 ○○ 사업 추진 계획(Word)' : '직접 요청 — 예: 3쪽 분량, ○○ 사업 추진 계획 보고서'"></textarea>
          <button class="small ai-send" :disabled="busy || !custom.trim()" @click="sample({ label: '직접 요청', text: custom })"><span v-if="busy" class="spin"></span>만들기</button></div>
        <div v-if="info.samples?.length" class="agd-samples"><div class="muted">만든 예시</div>
          <a v-for="x in info.samples" :key="x.doc" class="agd-sample" :href="'#/doc/' + x.doc" :title="x.prompt">{{ x.title }} <span class="muted">{{ fmtShort(x.at) }}</span></a></div>
      </section>
      <div class="row agd-foot"><span class="muted">마음에 안 드는 곳은 처음부터 다시 배우지 말고 고쳐 배우게 하세요.</span><span class="spacer"></span>
        <button v-if="info.canEdit" class="small" title="고칠 점을 말로 적어 이 skill 만 고칩니다(새 판 — 앞 판은 남음)" @click="$emit('relearn', skill)">고쳐 학습…</button></div>
    </template>
  </div>`,
  setup(props) {
    const info = ref(null); const loading = ref(true); const err = ref(''); const busy = ref(false); const custom = ref('');
    const example = ref(null); const styleSample = ref(null);
    const base = `/api/chat/skills/${encodeURIComponent(props.skill.id)}`;
    const query = skillQuery(props.skill);
    async function load() {
      loading.value = true; err.value = '';
      try { info.value = await api(`${base}/agency${query}`); } catch (e) { err.value = e.message || '읽지 못했습니다'; } finally { loading.value = false; }
    }
    onMounted(load);
    const openDoc = (id) => { location.hash = `#/doc/${encodeURIComponent(id)}`; };
    async function openTemplate(n, fields) {
      if (busy.value) return;
      busy.value = true;
      try { const out = await api(`${base}/template${query}`, { method: 'POST', body: { example: n, ...(fields ? { fields, partial: true, expandParagraphs: true } : {}) } }); toast(`「${out.doc.title}」을 내 문서함에 만들었습니다`); openDoc(out.doc.id); }
      catch (e) { toastError(e, '템플릿을 열지 못했습니다: '); } finally { busy.value = false; }
    }
    async function sample(p) {
      if (busy.value) return;
      busy.value = true;
      try {
        const out = await api(`${base}/sample${query}`, { method: 'POST', body: { prompt: p.text, label: p.label } });
        toast(out.hint && out.route === 'queue' ? out.hint : `「${out.doc.title}」을 만들고 AI에게 맡겼습니다`, { ms: 6000 });
        custom.value = ''; load(); openDoc(out.doc.id);
      } catch (e) { toastError(e, '예시를 만들지 못했습니다: '); } finally { busy.value = false; }
    }
    const evalOn = skillEvalOn();   // [hwpx-cowork] 2026-12-19 서버가 엔진 평가를 모르면 절째 없음(기능 전과 같은 화면)
    return { info, example, styleSample, loading, err, busy, custom, openTemplate, sample, fmtShort, evalOn };
  },
};

// ───────── 학습할 예시 문서 고르기(문서함 — 2026-12-03, 서버 POST /api/docs/:id/attachments/from-doc) ─────────
const DocPicker = {
  components: { FloatWin },
  props: { exclude: String, pptx: Boolean, kind: String },
  emits: ['close', 'pick'],
  template: `<FloatWin title="학습할 예시 문서 더하기" cls="chat-win agd-picker" :width="520" @close="$emit('close')">
    <div class="muted agd-note">고른 문서를 이 문서의 첨부로 더해 함께 배웁니다(원본은 그대로). 같은 서식의 문서를 여러 개 고르면 공통 서식을 더 잘 찾습니다.</div>
    <input v-model="q" class="csm-q agd-pq" type="search" placeholder="문서 찾기" aria-label="문서 찾기"/>
    <div class="agd-plist">
      <div v-if="loading" class="muted"><span class="spin"></span> 읽는 중</div>
      <div v-else-if="!shown.length" class="muted">맞는 문서 없음</div>
      <label v-for="x in shown" :key="x.id" class="agd-pdoc" :class="{ on: picked.includes(x.id) }"><input type="checkbox" :value="x.id" v-model="picked" :disabled="!picked.includes(x.id) && picked.length >= 5"/>
        <span class="agd-pt">{{ x.title }}</span><span class="muted">{{ x.place }}</span></label>
    </div>
    <div class="row"><span class="muted">{{ picked.length }}개 고름(5개까지)</span><span class="spacer"></span><button class="small" @click="$emit('close')">취소</button>
      <button class="small primary" :disabled="!picked.length || adding" @click="add"><span v-if="adding" class="spin"></span>더하기</button></div>
  </FloatWin>`,
  setup(props, { emit }) {
    const docs = ref([]); const loading = ref(true); const q = ref(''); const picked = ref([]); const adding = ref(false);
    onMounted(async () => {
      try {
        // [2026-12-18] Word 문서는 Word 예시를(office 문서함), PPT 는 PPT 를, 한글 문서는 한글 문서를
        const okind = props.kind || (props.pptx ? 'pptx' : '');
        const v = await api(okind ? '/api/office' : '/api/library');
        docs.value = (v.docs || []).filter((x) => x.id !== props.exclude && (okind ? x.kind === okind : !String(x.id).startsWith('o')) && !x.tutorial && !x.tutorialId && x.local?.state !== 'file')
          .map((x) => ({ id: x.id, title: x.title || x.fileName || x.id, place: x.space === 'private' ? '개인' : '공용', at: x.updatedAt || x.createdAt || '' }))
          .sort((a, b) => String(b.at).localeCompare(String(a.at)));
      } catch (e) { toastError(e); } finally { loading.value = false; }
    });
    const shown = computed(() => { const n = q.value.trim().toLowerCase(); return docs.value.filter((x) => !n || x.title.toLowerCase().includes(n)).slice(0, 80); });
    async function add() { adding.value = true; try { emit('pick', [...picked.value]); } finally { adding.value = false; } }
    return { q, shown, picked, loading, adding, add };
  },
};

// ───────── skill 관리 창 ─────────
// [hwpx-cowork] 2026-12-09 사용자 지시 '기관 서식 메뉴를 skill 메뉴와 통합': 기관 서식 skill 만 보는 거르기(내 skill·공용·기본 제공 탭과 함께) ·
// 거르기를 켜면 이 문서의 기관 서식 지정과 [예시로 기관 서식 학습…]·[AI로 매크로 만들기…](예전 기관 서식 패널 아래 두 단추) · skill 마다 [매크로] 단추 묶음.
// 편집기 리본 [기관 서식]은 이 창을 거르기를 켠 채로 연다(app.js 'agency-learn' → d.s.chatIntent { act: 'skills', filter: 'agency' }).
/** 기관 서식 skill 인가: 예시에서 배운 것·매크로 묶음·기본 제공 기관 서식 skill(태그 '기관 서식') */
// [hwpx-cowork] 2026-12-20 이름 '서식묶음' — 태그는 '서식묶음'·'기관 서식'(둘 다 같은 뜻, 띄어 쓴 꼴도) 어느 것이든 서식묶음
export const BUNDLE_TAGS = ['서식묶음', '서식 묶음', '기관 서식', '기관서식'];
export const hasBundleTag = (tags) => (tags || []).some((t) => BUNDLE_TAGS.includes(String(t).trim()));
export const isAgencySkill = (k) => !!(k && (k.agency || k.macrosOnly || hasBundleTag(k.tags)));
// [hwpx-cowork] 2026-12-11 지침 칸 한도 — 서버(server/chat.js isAgency)와 같게: 묶음이 든 기관 서식 skill 140,000자, 그 밖 20,000자(편집 중 tags 는 쉼표로 이은 글)
const agencyEditMax = (k) => {
  const tags = Array.isArray(k?.tags) ? k.tags : String(k?.tags || '').split(',').map((x) => x.trim());
  return k && k.archive && (k.agency || hasBundleTag(tags)) ? 140000 : 20000;
};
const SkillManager = {
  components: { FloatWin, Hint, AgencyDetail, AgencySkillSelect, AgencySkillMacros },
  props: { skills: Array, cfg: Object, focus: { type: String, default: null }, removed: { type: Array, default: () => [] }, builtinDel: Boolean,
    agency: Boolean, agencyFilter: Boolean, anchor: { type: Object, default: null }, agencyTools: { type: Object, default: null } },
  emits: ['close', 'changed', 'use', 'relearn', 'learn-skill', 'learn-macro', 'applied'],
  template: `<FloatWin title="skill" cls="chat-win chat-skills" :anchor="anchor" :width="640" @close="$emit('close')">
    <template v-if="!edit">
      <div class="csm-bar">
        <div class="seg" role="tablist"><button v-for="t in TABS" :key="t.id" role="tab" :class="{ on: tab === t.id }" :aria-selected="tab === t.id" @click="tab = t.id">{{ t.label }}</button></div>
        <button v-if="agency" type="button" class="csm-filter" :class="{ on: agencyOnly }" :aria-pressed="agencyOnly" data-testid="skill-agency-filter"
          :title="agencyOnly ? '서식 거르기 끄기 — 모든 skill 보기' : '서식만 보기(예시에서 배운 서식·매크로 묶음·서식 학습)'" @click="agencyOnly = !agencyOnly">서식<span class="cnt" v-if="agencyCount">{{ agencyCount }}</span></button>
        <input ref="search" v-model="q" class="csm-q" type="search" placeholder="찾기" aria-label="skill 찾기"/>
        <span class="spacer"></span>
        <label class="small csm-import" title=".skill(zip) 또는 SKILL.md 파일을 가져옵니다">가져오기<input type="file" accept=".skill,.zip,.md,.txt" hidden @change="importFile"/></label>
        <button class="small primary csm-new" @click="startNew">새 skill</button>
        <Hint text="skill = AI가 따를 지침과 입력 칸에 넣을 시작 문장. 입력 칸에서 / 로 부릅니다" :href="HELP"/>
      </div>
      <div v-if="agency" v-show="agencyOnly" class="csm-agency-head" data-testid="skill-agency-head">
        <AgencySkillSelect v-if="tools.hwpx" :skills-list="skills" noun="서식" @changed="(k, std) => onAssigned(k, std)"/>
        <div class="csm-agency-acts">
          <button type="button" class="small" data-testid="skill-agency-learn" :disabled="!tools.canLearn" title="지금 문서(와 첨부한 같은 서식의 문서)를 예시로 서식을 배워 skill 로 저장합니다 — 입력 칸에 /서식학습 을 넣어 둡니다" @click="$emit('learn-skill')">예시로 서식 학습…</button>
          <button v-if="tools.hwpx" type="button" class="small" data-testid="skill-agency-find" :disabled="!tools.canLearn" title="입력 칸에 기관명과 문서 종류를 적어 공식 서식을 찾아 배우도록 요청합니다" @click="$emit('learn-skill', 'find')">공식 서식 찾아 학습…</button>
          <button type="button" class="small" data-testid="skill-agency-macro" :disabled="!tools.canLearn" title="고른 표·글상자·범위를 다시 쓸 수 있는 매크로 단추로 만들도록 AI에게 맡깁니다" @click="$emit('learn-macro')">AI로 매크로 만들기…</button>
        </div>
      </div>
      <div class="csm-list">
        <div v-if="standardRow" class="csm-row csm-standard" data-skill="standard" data-testid="skill-standard-row">
          <span class="star csm-star-ph" aria-hidden="true">☆</span>
          <div class="csm-main">
            <div><b>표준서식</b> <span class="csm-badge s-builtin">기본 제공</span><span class="csm-badge s-agency" title="표준서식 — 기본 제공 서식">서식</span>
              <span class="csm-badge s-doc" v-if="standardAssigned" title="이 문서의 서식">이 문서</span><span class="muted"> · 읽기 전용</span></div>
            <div class="muted csm-desc">기본 제공 보고서 서식 — 고치거나 지울 수 없습니다. 지정하면 이 문서의 AI 요청마다 표준서식 지침이 함께 갑니다.</div>
          </div>
          <div class="csm-acts">
            <button v-if="!standardAssigned" class="mini primary" data-testid="skill-standard-assign" :disabled="!canAssignStd || stdBusy" :title="canAssignStd ? '이 문서의 서식을 표준서식으로 지정합니다' : '문서를 고칠 수 있는 사람만 바꿉니다'" @click="assignStandard">이 문서에 지정</button>
          </div>
        </div>
        <div v-if="!shown.length" class="muted csm-empty">{{ agencyOnly ? '서식 없음 — [예시로 서식 학습…]으로 만드세요' : 'skill 없음' }}</div>
        <div v-for="k in shown" :key="k.id" class="csm-row" :data-skill="k.id">
          <button class="star" :class="{ on: k.favorite }" :title="k.favorite ? '즐겨찾기 빼기' : '즐겨찾기(목록 맨 앞)'" @click="toggleFav(k)">{{ k.favorite ? '★' : '☆' }}</button>
          <div class="csm-main">
            <div><b>{{ k.name }}</b> <span class="cs-cmd" v-if="k.command">/{{ k.command }}</span>
              <span class="csm-badge" :class="'s-' + k.scope">{{ SCOPE_LABEL[k.scope] }}</span><span class="csm-badge" v-if="k.mode">{{ MODE_LABEL[k.mode] }}</span>
              <span class="csm-badge s-agency" v-if="k.agency" :title="'예시 문서 ' + (k.agency.examples || 1) + '개에서 배운 서식'">서식</span>
              <span class="csm-badge s-agency" v-else-if="k.macrosOnly" title="skill 없이 매크로 단추만 든 묶음">매크로 묶음</span>
              <span class="csm-badge s-doc" v-if="assignedId && k.id === assignedId" title="이 문서의 서식">이 문서 · 최신 {{ active(k).version }}판</span>
              <span class="muted" v-if="k.scope === 'shared' && k.owner"> · {{ k.owner }}</span><span class="muted" v-if="k.archive" title="참조 자료가 든 .skill 묶음 — 요청에 쓰면 문서 첨부로 함께 갑니다"> · 자료 포함</span></div>
            <div class="muted csm-desc">{{ k.description || clip(k.instructions, 90) }}</div>
          </div>
          <div class="csm-acts">
            <button class="mini primary" @click="$emit('use', k)">쓰기</button>
            <button class="mini csm-macro-btn" v-if="hasMacros(k)" :class="{ on: openMacros === k.id }" :aria-expanded="openMacros === k.id" data-testid="skill-macros-toggle"
              title="이 skill 의 매크로 단추(뼈대 넣기·표·표 꼴·용지) — 누르면 편집기 커서 자리에 넣습니다" @click="openMacros = openMacros === k.id ? null : k.id">매크로 {{ active(k).macros.length }}</button>
            <button class="mini csm-agency" v-if="k.agency" :class="{ on: openAgency === k.id }" :aria-expanded="openAgency === k.id" title="배운 예시·스타일·구성 요소를 확인하고 예시 문서를 만들어 봅니다" @click="openAgency = openAgency === k.id ? null : k.id">확인·예시</button>
            <button class="mini" v-if="k.canEdit" @click="startEdit(k)">고치기</button>
            <button class="mini" @click="copy(k)" :title="k.canEdit ? '사본을 내 skill 로' : '내 skill 로 복사해서 고칩니다'">복사</button>
            <a class="mini btnlike" :href="exportHref(k)" @click.prevent="exportSkill(k)" title=".skill 파일로 내려받기">내보내기</a>
            <button class="mini danger" v-if="k.canEdit || (builtinDel && k.scope === 'builtin')" :title="k.scope === 'builtin' ? (cfg?.isAdmin ? '서버의 모든 사람에게서 뺍니다(되살릴 수 있음)' : '내 목록에서만 뺍니다(되살릴 수 있음)') : ''" @click="remove(k)">삭제</button>
          </div>
          <div v-if="openMacros === k.id && hasMacros(k)" class="csm-macros agency-macro-group" :data-macros="k.id" data-testid="skill-macros">
            <p v-if="!macroWritable" class="muted csm-macros-note">{{ tools.readOnly ? '읽기 전용 문서라 넣을 수 없습니다' : '편집기가 준비되면 누를 수 있습니다' }}</p>
            <AgencySkillMacros :skill="active(k)" :automation="tools.automation" :writable="macroWritable" @applied="$emit('applied', k)"/>
          </div>
          <AgencyDetail v-if="k.agency && openAgency === k.id" :key="k.id + skillQuery(active(k))" :skill="active(k)" @relearn="(x) => $emit('relearn', x)"/>
        </div>
        <details v-if="builtinDel && removedShown.length && (tab === 'all' || tab === 'builtin')" class="csm-removed" data-testid="removed-builtins">
          <summary>삭제한 기본 skill ({{ removedShown.length }})</summary>
          <div v-for="x in removedShown" :key="x.id" class="csm-row csm-removed-row" :data-removed="x.id">
            <div class="csm-main">
              <div><b>{{ x.name }}</b> <span class="cs-cmd" v-if="x.command">/{{ x.command }}</span>
                <span class="csm-badge">{{ x.removedBy === 'server' ? '모두에게서 삭제' : '나만 숨김' }}</span></div>
              <div class="muted csm-desc">{{ x.removedBy === 'server' ? (x.by ? x.by + ' 님이 삭제' : '관리자가 삭제') : '내 목록에서 뺌' }}{{ x.at ? ' · ' + fmtShort(x.at) : '' }}</div>
            </div>
            <div class="csm-acts"><button class="mini" :title="x.removedBy === 'server' ? '서버의 모든 사람에게 다시 보입니다' : '내 목록에 다시 보입니다'" @click="restore(x)">되살리기</button></div>
          </div>
        </details>
      </div>
    </template>
    <form v-else class="csm-form" @submit.prevent="save">
      <div class="csm-grid">
        <label>이름<input v-model="edit.name" maxlength="40" required/></label>
        <label>명령<span class="csm-slash">/</span><input v-model="edit.command" maxlength="20" placeholder="예: 보고서" title="한글·영문 소문자·숫자·_·- (띄어쓰기 없이)"/></label>
        <label>기본 모드<select v-model="edit.mode"><option value="">그대로</option><option v-for="m in MODES" :key="m.id" :value="m.id">{{ m.label }}</option></select></label>
        <label>태그<input v-model="edit.tags" placeholder="쉼표로 나눔"/></label>
      </div>
      <label>설명<input v-model="edit.description" maxlength="300" placeholder="목록에 보일 한 줄"/></label>
      <label>지침 <span class="muted">(AI가 따를 글)</span><textarea v-model="edit.instructions" rows="9" :maxlength="agencyEditMax(edit)" placeholder="- 개조식으로 쓴다&#10;- 근거 표 이름을 붙인다"></textarea></label>
      <label>시작 문장 <span class="muted" v-pre title="{{대상}} = 고른 글/이 문서 · {{선택}} = 고른 글 · {{문서}} = 문서 이름 · {{날짜}} = 오늘">(입력 칸에 채울 글 — {{대상}} {{선택}} {{문서}} {{날짜}})</span>
        <textarea v-model="edit.starter" rows="2" maxlength="2000"></textarea></label>
      <label class="check" v-if="cfg?.canPublishShared || edit.scope === 'shared'" title="이 서버의 모든 사람이 보고 쓸 수 있습니다(고치기는 만든 사람·관리자)"><input type="checkbox" v-model="edit.shared" :disabled="edit.lockShared"/> 공용으로 올리기</label>
      <div class="error" v-if="error">{{ error }}</div>
      <div class="row"><span class="spacer"></span><button type="button" class="small" @click="edit = null">취소</button><button class="small primary" :disabled="busy">저장</button></div>
    </form>
  </FloatWin>`,
  setup(props, { emit }) {
    const TABS = [{ id: 'all', label: '전체' }, { id: 'personal', label: '내 skill' }, { id: 'shared', label: '공용' }, { id: 'builtin', label: '기본 제공' }];
    const search = ref(null);
    const tab = ref('all'); const q = ref(''); const edit = ref(null); const busy = ref(false); const error = ref('');
    // 기관 서식 skill 확인 칸(한 번에 하나) — 대화의 [skill 확인]에서 열면 그 skill 을 펼쳐 둔다
    const openAgency = ref(props.focus || null);
    // 기관 서식 거르기(2026-12-09) — 리본 [기관 서식]으로 열면 켠 채로. 이 문서에 지정한 skill 의 매크로는 펼쳐 둔다(예전 패널처럼)
    const agencyOnly = ref(!!(props.agency && props.agencyFilter));
    const doc = inject('doc', null);
    const openMacros = ref(null); const assignment = ref(null); let autoOpened = false;
    const assignedId = computed(() => assignment.value?.id || null);
    const active = k => documentSkill(k, assignment.value, doc?.s?.id);
    const tools = computed(() => props.agencyTools || { hwpx: false, canLearn: false, automation: null, writable: () => false, readOnly: false });
    const macroWritable = computed(() => !!tools.value.writable?.());
    const hasMacros = (k) => !!(tools.value.hwpx && active(k).macros?.length && !['pptx', 'docx'].includes(k.agency?.format));
    // [hwpx-cowork] 2026-12-20 서식묶음 거르기 맨 앞의 기본 제공 '표준서식' 줄(읽기 전용 — features.formatBundle 서버, HWPX 문서만)
    const standardAssigned = ref(false); const stdBusy = ref(false);
    const standardRow = computed(() => agencyOnly.value && !!state.config?.features?.formatBundle && !!tools.value.hwpx && !!doc?.base && (tab.value === 'all' || tab.value === 'builtin') && !q.value.trim());
    const canAssignStd = computed(() => !!doc?.s?.canEdit && !doc?.s?.readOnly);
    async function assignStandard() {
      if (!canAssignStd.value || stdBusy.value) return;
      stdBusy.value = true;
      try {
        const r = await api(doc.base + '/agency-skill', { method: 'PUT', body: { sid: 'standard', skill: 'standard' } });
        if (r?.standard !== true) throw new Error('이 서버는 표준서식을 지정하지 못합니다');
        try { window.dispatchEvent(new CustomEvent(AGENCY_ASSIGNED_EVENT, { detail: { doc: doc.s.id, skill: null, standard: true } })); } catch { /* 무시 */ }
        standardAssigned.value = true; assignment.value = null;
        toast('이 문서의 서식을 표준서식으로 지정했습니다');
      } catch (e) { toastError(e); } finally { stdBusy.value = false; }
    }
    function onAssigned(k, std) {
      standardAssigned.value = !k && !!std;
      assignment.value = k || null;
      if (!autoOpened && agencyOnly.value && k && hasMacros((props.skills || []).find((x) => x.id === k.id) || {})) { openMacros.value = k.id; autoOpened = true; }
    }
    const agencyCount = computed(() => (props.skills || []).filter(isAgencySkill).length);
    const shown = computed(() => {
      const n = q.value.trim().toLowerCase();
      const list = (props.skills || []).filter((k) => tab.value === 'all' || k.scope === tab.value)
        .filter((k) => !agencyOnly.value || isAgencySkill(k))
        .filter((k) => !n || [k.name, k.command, k.description, ...(k.tags || [])].some((x) => String(x || '').toLowerCase().includes(n)));
      // 기관 서식만 볼 때는 이 문서에 지정한 것을 맨 앞에(예전 패널 차례)
      const i = agencyOnly.value && assignedId.value ? list.findIndex((k) => k.id === assignedId.value) : -1;
      if (i > 0) list.unshift(...list.splice(i, 1));
      return list;
    });
    const blank = () => ({ id: null, name: '', command: '', description: '', instructions: '', starter: '', mode: '', tags: '', shared: false, scope: 'personal', lockShared: false });
    function startNew() { error.value = ''; edit.value = blank(); }
    async function startEdit(k) {
      error.value = '';
      try { const full = await api(`/api/chat/skills/${encodeURIComponent(k.id)}`);
        edit.value = { ...blank(), ...full, command: full.command || '', mode: full.mode || '', tags: (full.tags || []).join(', '), shared: full.scope === 'shared', lockShared: full.scope === 'shared' && !full.mine };
      } catch (e) { toastError(e); }
    }
    async function save() {
      busy.value = true; error.value = '';
      const e = edit.value;
      const body = { name: e.name, command: e.command || null, description: e.description, instructions: e.instructions, starter: e.starter, mode: e.mode || null, tags: e.tags, scope: e.shared ? 'shared' : 'personal' };
      try {
        if (e.id) await api(`/api/chat/skills/${encodeURIComponent(e.id)}`, { method: 'PUT', body });
        else await api('/api/chat/skills', { method: 'POST', body });
        edit.value = null; emit('changed'); toast('저장했습니다');
      } catch (err) { error.value = err.message; } finally { busy.value = false; }
    }
    async function copy(k) { try { await api(`/api/chat/skills/${encodeURIComponent(k.id)}/copy`, { method: 'POST' }); emit('changed'); toast('내 skill 로 복사했습니다'); } catch (e) { toastError(e); } }
    async function remove(k) {
      const builtin = k.scope === 'builtin';
      const note = builtin ? (props.cfg?.isAdmin ? ' 기본 제공 skill 이라 서버의 모든 사람에게서 사라집니다(아래 \'삭제한 기본 skill\'에서 되살릴 수 있습니다).' : ' 내 목록에서만 빠집니다 — 다른 사람에게는 그대로 보입니다(아래 \'삭제한 기본 skill\'에서 되살릴 수 있습니다).') : k.scope === 'shared' ? ' 공용이라 모두에게서 사라집니다.' : '';
      if (!confirm(`skill 「${k.name}」을 삭제할까요?${note}`)) return;
      try { await api(`/api/chat/skills/${encodeURIComponent(k.id)}`, { method: 'DELETE' }); emit('changed'); toast('삭제했습니다'); } catch (e) { toastError(e); }
    }
    // 삭제한 기본 skill(2026-12-04): 되살릴 수 있는 것만 보인다(관리자 = 서버 전체 삭제·내 숨김, 그 밖 = 내 숨김)
    const removedShown = computed(() => (props.removed || []).filter((x) => x.canRestore));
    async function restore(x) {
      try { await api(`/api/chat/skills/${encodeURIComponent(x.id)}/restore`, { method: 'POST' }); emit('changed'); toast(`「${x.name}」을 되살렸습니다`); } catch (e) { toastError(e); }
    }
    async function toggleFav(k) {
      const fav = new Set((props.skills || []).filter((x) => x.favorite).map((x) => x.id));
      if (fav.has(k.id)) fav.delete(k.id); else fav.add(k.id);
      try { await api('/api/chat/me', { method: 'PUT', body: { favorites: [...fav] } }); emit('changed'); } catch (e) { toastError(e); }
    }
    async function importFile(ev) {
      const f = ev.target.files?.[0]; ev.target.value = '';
      if (!f) return;
      try {
        const k = await api('/api/chat/skills/import', { method: 'POST', raw: true, body: await f.arrayBuffer(), headers: { 'x-file-name': encodeURIComponent(f.name), 'Content-Type': 'application/octet-stream' } });
        emit('changed'); toast(`「${k.name}」을 가져왔습니다`);
      } catch (e) { toastError(e, '가져오기 실패: '); }
    }
    const exportHref = (k) => `/api/chat/skills/${encodeURIComponent(k.id)}/export`;
    async function exportSkill(k) {
      try {
        const buf = await api(exportHref(k));
        const url = URL.createObjectURL(new Blob([buf], { type: 'application/zip' }));
        const a = document.createElement('a'); a.href = url; a.download = `${(k.command || k.name).replace(/[\\/:*?"<>|\s]+/g, '-')}.skill`; a.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      } catch (e) { toastError(e); }
    }
    // 확인 칸을 열고 들어온 경우(대화의 [skill 확인]) 그 줄을 보이게
    onMounted(() => {
      if (props.focus) nextTick(() => search.value?.closest('.chat-skills')?.querySelector(`.csm-row[data-skill="${CSS.escape(props.focus)}"]`)?.scrollIntoView({ block: 'nearest' }));
      else if (!props.anchor) search.value?.focus({ preventScroll: true });
    });
    return { search, TABS, tab, q, shown, edit, busy, error, openAgency, isAgencySkill, agencyEditMax, startNew, startEdit, save, copy, remove, removedShown, restore, toggleFav, importFile, exportHref, exportSkill, SCOPE_LABEL, MODE_LABEL, MODES, clip, fmtShort, HELP,
      agencyOnly, agencyCount, openMacros, assignedId, tools, macroWritable, hasMacros, onAssigned, active, skillQuery,
      standardRow, standardAssigned, canAssignStd, stdBusy, assignStandard };
  },
};

// 리본·대화·AI 작업 모두 같은 창과 권한, 기관 서식 동작을 쓴다. 입력 중인 요청은 각 창을 연 쪽이 관리한다.
export const SkillWindows = {
  components: { SkillManager, DocPicker },
  props: { ui: Object },
  template: `<SkillManager v-if="ui.dialog" :key="ui.dialog.key" :skills="ui.skills" :cfg="ui.cfg" :focus="ui.dialog.focus" :removed="ui.removed || []" :builtin-del="!!ui.removed && !!ui.cfg"
      :agency="agencyOn()" :agency-filter="ui.dialog.filter === 'agency'" :anchor="ui.dialog.anchor" :agency-tools="ui.tools"
      @close="ui.closeSkills" @changed="ui.loadSkills" @use="ui.useSkill" @relearn="ui.relearn" @learn-skill="ui.startLearn" @learn-macro="ui.skillMacro" @applied="ui.closeSkills"/>
    <DocPicker v-if="ui.pickerOpen" :exclude="ui.docId" :pptx="ui.pptx" :kind="ui.docx ? 'docx' : ui.pptx ? 'pptx' : ''" @close="ui.pickerOpen = false" @pick="ui.addDocs"/>`,
  setup() { return { agencyOn }; },
};

// ───────── 대화 설정 창(기본 프롬프트 네 겹 · 답변 방식) ─────────
const ChatSettings = {
  components: { FloatWin, Hint },
  props: { thread: Object, cfg: Object, docPrompt: Object, skills: Array, start: { type: String, default: '' } },
  emits: ['close', 'saved'],
  template: `<FloatWin title="대화 설정" cls="chat-win chat-settings" :width="600" @close="$emit('close')">
    <div class="seg csx-tabs" role="tablist"><button v-for="t in tabs" :key="t.id" role="tab" :class="{ on: tab === t.id }" :aria-selected="tab === t.id" :data-tab="t.id" @click="tab = t.id">{{ t.label }}</button>
      <span class="spacer"></span><Hint text="AI에게 가는 지침은 조직 → 내 기본 → 이 문서 → 이 대화 → 고른 skill 차례로 겹칩니다" :href="HELP"/></div>

    <div v-if="tab === 'thread'" class="csx-pane">
      <div v-if="!thread" class="muted">대화를 시작하면 이 대화의 설정을 고를 수 있습니다.</div>
      <template v-else>
        <div class="muted" v-if="thread.main">문서 대화 설정 — 이 문서로 대화하는 모두에게 갑니다{{ thread.canEditSettings ? '' : '(문서를 고칠 수 있는 사람만 바꿉니다)' }}.</div>
        <label>대화 지침<textarea v-model="t.prompt" rows="5" maxlength="8000" placeholder="이 대화에서만 지킬 것"></textarea></label>
        <div class="csx-row"><span class="csx-k">늘 쓰는 skill</span>
          <div class="csx-chips"><label v-for="k in skills" :key="k.id" class="chipcheck" :class="{ on: t.skills.includes(k.id) }"><input type="checkbox" :value="k.id" v-model="t.skills" :disabled="!t.skills.includes(k.id) && t.skills.length >= 8"/>{{ k.name }}</label></div></div>
        <div class="csx-grid">
          <label>답변 방식<select v-model="t.reply"><option :value="null">내 기본</option><option v-for="x in REPLY" :key="x.id" :value="x.id">{{ x.label }}</option></select></label>
          <label>보낼 곳<select v-model="t.route" title="자동 = 연결된 내 AI → 서버 AI → 대기열"><option v-for="x in ROUTE" :key="x.id" :value="x.id">{{ x.label }}</option></select></label>
          <label title="AI에게 앞 대화를 함께 보낼지 — 보내지 않으면 AI가 필요할 때만 읽습니다">앞 대화<select v-model="t.historyMode"><option :value="null">내 기본</option><option value="read">필요할 때 읽음</option><option value="send">늘 함께 보냄</option></select></label>
          <label title="켜면 이 대화의 AI 작업마다 한/글 메모(작업 기록)를 문서에 남깁니다">작업 기록 메모<select v-model="t.memo"><option :value="null">내 기본</option><option :value="true">남김</option><option :value="false">안 남김</option></select></label>
        </div>
      </template>
    </div>

    <div v-if="tab === 'doc'" class="csx-pane">
      <label>이 문서 지침 <span class="muted">(이 문서로 대화하는 모든 사람에게)</span>
        <textarea v-model="docText" rows="8" maxlength="8000" :readonly="!docPrompt?.canEdit" placeholder="예: 이 문서는 ○○ 연구 보고서 — 개조식, 수치는 표 근거와 함께"></textarea></label>
      <div class="muted" v-if="docPrompt?.by">마지막: {{ docPrompt.by }} · {{ fmtShort(docPrompt.at) }}</div>
      <div class="muted" v-if="!docPrompt?.canEdit">문서를 고칠 수 있는 사람만 바꿉니다.</div>
    </div>

    <div v-if="tab === 'me'" class="csx-pane">
      <label>내 기본 지침 <span class="muted">(내 모든 대화에)</span><textarea v-model="m.prompt" rows="6" maxlength="8000" placeholder="예: 존댓말로, 바꾼 곳은 이유와 함께"></textarea></label>
      <div class="csx-grid">
        <label>기본 모드<select v-model="m.mode"><option v-for="x in MODES" :key="x.id" :value="x.id">{{ x.label }}</option></select></label>
        <label>답변 방식<select v-model="m.reply"><option v-for="x in REPLY" :key="x.id" :value="x.id">{{ x.label }}</option></select></label>
        <label title="AI에게 앞 대화를 함께 보낼지 — 기본은 보내지 않고 AI가 필요할 때만 읽습니다(입력 칸의 [앞 대화]로 그 글만 바꿀 수 있음)">앞 대화 보내기<select v-model="m.historyMode"><option value="read">필요할 때 읽음</option><option value="send">늘 함께 보냄</option></select></label>
        <label :title="'앞 대화를 보낼 때 몇 차례까지(조직 기본 ' + (cfg?.org?.historyTurns ?? 10) + ')'">보낼 차례 수<select v-model="m.historyTurns"><option :value="null">조직 기본({{ cfg?.org?.historyTurns ?? 10 }})</option><option v-for="n in [0,1,2,3,5,8,10,15,20,30]" :key="n" :value="n">{{ n }}차례</option></select></label>
        <label>작업 기록 메모<select v-model="m.memo"><option :value="null">조직 기본({{ cfg?.org?.memo ? '남김' : '안 남김' }})</option><option :value="true">남김</option><option :value="false">안 남김</option></select></label>
      </div>
      <label class="check"><input type="checkbox" v-model="m.enterSends"/> Enter로 보내기 <span class="muted">(끄면 Ctrl+Enter)</span></label>
    </div>

    <div v-if="tab === 'org'" class="csx-pane">
      <template v-if="cfg?.isAdmin">
        <label>조직 공통 지침 <span class="muted">(이 서버의 모든 대화에)</span><textarea v-model="o.prompt" rows="6" maxlength="8000"></textarea></label>
        <div class="csx-grid">
          <label>공용 skill 올리기<select v-model="o.sharedSkills"><option value="everyone">모두</option><option value="admin">관리자만</option></select></label>
          <label>앞 대화 기본<select v-model="o.historyTurns"><option v-for="n in [0,1,2,3,5,8,10,15,20,30]" :key="n" :value="n">{{ n }}차례</option></select></label>
          <label>앞 대화 글자 수<input type="number" v-model.number="o.historyChars" min="1000" max="40000" step="1000"/></label>
          <label>작업 기록 메모 기본<select v-model="o.memo"><option :value="false">안 남김</option><option :value="true">남김</option></select></label>
        </div>
        <label class="check"><input type="checkbox" v-model="o.enabled"/> 문서 대화 켜기</label>
      </template>
      <template v-else>
        <div class="csx-k">조직 공통 지침</div>
        <pre class="csx-ro">{{ cfg?.org?.prompt || '(없음)' }}</pre>
        <div class="muted">관리자가 정합니다.</div>
      </template>
    </div>

    <div class="error" v-if="error">{{ error }}</div>
    <div class="row csx-foot"><span class="spacer"></span><button class="small" @click="$emit('close')">닫기</button>
      <button class="small primary" :disabled="busy || !canSave" @click="save"><span v-if="busy" class="spin"></span>저장</button></div>
  </FloatWin>`,
  setup(props, { emit }) {
    const tabs = computed(() => [{ id: 'thread', label: '이 대화' }, { id: 'doc', label: '이 문서' }, { id: 'me', label: '내 기본' }, { id: 'org', label: '조직' }]);
    const tab = ref(props.start || (props.thread ? 'thread' : 'me'));
    const s0 = props.thread?.settings || {};
    const t = reactive({ prompt: s0.prompt || '', skills: [...(s0.skills || [])], reply: s0.reply ?? null, route: s0.route || 'auto', memo: s0.memo ?? null, historyMode: s0.historyMode ?? null });
    const me0 = props.cfg?.me || {};
    const m = reactive({ prompt: me0.prompt || '', mode: me0.mode || 'edit', reply: me0.reply || 'auto', historyTurns: me0.historyTurns ?? null, historyMode: me0.historyMode || 'read', memo: me0.memo ?? null, enterSends: me0.enterSends !== false });
    const o = reactive({ prompt: '', sharedSkills: 'everyone', historyTurns: 10, historyChars: 12000, memo: false, enabled: true });
    const docText = ref(props.docPrompt?.prompt || '');
    const busy = ref(false); const error = ref('');
    const canSave = computed(() => (tab.value === 'thread' ? (props.thread?.main ? !!props.thread?.canEditSettings : !!props.thread?.mine) : tab.value === 'doc' ? !!props.docPrompt?.canEdit : tab.value === 'org' ? !!props.cfg?.isAdmin : true));
    onMounted(async () => {
      if (props.cfg?.isAdmin) { try { Object.assign(o, await api('/api/chat/org')); } catch { /* 옛 서버 */ } }
    });
    async function save() {
      busy.value = true; error.value = '';
      try {
        if (tab.value === 'thread') await api(`${props.thread.base}/threads/${props.thread.id}`, { method: 'PATCH', body: { settings: { prompt: t.prompt, skills: t.skills, reply: t.reply, route: t.route, memo: t.memo, historyMode: t.historyMode } } });
        else if (tab.value === 'doc') await api(`${props.thread?.base || props.docPrompt.base}/prompt`, { method: 'PUT', body: { prompt: docText.value } });
        else if (tab.value === 'me') await api('/api/chat/me', { method: 'PUT', body: { ...m } });
        else if (tab.value === 'org') { const { prompt, sharedSkills, historyTurns, historyChars, memo, enabled } = o; await api('/api/chat/org', { method: 'PUT', body: { prompt, sharedSkills, historyTurns, historyChars: Number(historyChars) || 12000, memo, enabled } }); }
        toast('저장했습니다'); emit('saved', tab.value);
      } catch (e) { error.value = e.message; } finally { busy.value = false; }
    }
    return { tabs, tab, t, m, o, docText, busy, error, canSave, save, REPLY, ROUTE, MODES, fmtShort, HELP };
  },
};

// ───────── 대화 탭 ─────────
export const ChatTab = {
  components: { AiSessionWin, ChatTurn, SkillMenu, SkillOptions, SkillWindows, ChatSettings, Hint, RequestModelPanel, BundleSendChip, FactsPick },
  template: `<div class="chat" :class="{ 'chat-hist-open': histOpen }" data-testid="chat-tab">
    <div v-if="cfg && !cfg.enabled" class="chat-off muted">관리자가 문서 대화를 꺼 두었습니다.</div>
    <template v-else>
    <div class="chat-head">
      <button class="small chat-hist-btn" :class="{ on: histOpen }" :aria-expanded="histOpen" title="대화 기록" @click="histOpen = !histOpen">기록<span class="cnt" v-if="threads.length">{{ threads.length }}</span></button>
      <div class="chat-title" v-if="thread">
        <input v-if="renaming" ref="renameEl" v-model="renameText" class="chat-rename" maxlength="60" @keydown.enter.prevent="saveRename" @keydown.esc.prevent="renaming = false" @blur="saveRename"/>
        <b v-else :title="thread.main ? '문서에 속한 대화 — 이 문서의 AI 작업이 모두 들어옵니다' : thread.mine ? '눌러서 이름 바꾸기' : thread.title" @click="startRename">{{ thread.title }}</b>
        <span v-if="thread.main" class="chat-tag" title="이 문서를 볼 수 있는 사람 모두의 대화 — AI 작업 탭·메모에서 맡긴 작업도 들어옵니다">문서</span>
        <template v-else><span v-if="thread.pinned" class="muted" title="고정">📌</span><span v-if="thread.shared" class="chat-tag" title="이 문서를 볼 수 있는 사람이 읽을 수 있습니다">공유</span>
        <span v-if="!thread.mine" class="chat-tag">{{ thread.owner }}</span></template>
      </div>
      <div class="chat-title muted" v-else>새 대화 <span class="chat-tag" title="문서 대화와 따로 하는 내 대화(기본은 나만 봄)">따로</span></div>
      <span class="spacer"></span>
      <button v-if="thread && !thread.main" class="small chat-main-btn" title="문서 대화로 돌아가기" @click="open('main')">문서 대화</button>
      <button class="small chat-new" title="문서 대화와 따로 하는 새 대화" @click="newThread">새 대화</button>
      <div class="chat-more-wrap">
        <button class="small chat-more" :aria-expanded="menuOpen" title="더 보기" @click="menuOpen = !menuOpen">⋯</button>
        <div v-if="menuOpen" class="chat-menu" @click="menuOpen = false">
          <template v-if="thread && thread.mine && !thread.main">
            <button @click="startRename">이름 바꾸기</button>
            <button @click="patch({ pinned: !thread.pinned })">{{ thread.pinned ? '고정 풀기' : '고정' }}</button>
            <button @click="patch({ shared: !thread.shared })" title="이 문서를 볼 수 있는 사람이 읽기만 할 수 있습니다">{{ thread.shared ? '공유 그만' : '문서 참여자에게 공유' }}</button>
            <button @click="patch({ archived: !thread.archived })">{{ thread.archived ? '보관 풀기' : '보관' }}</button>
          </template>
          <button v-if="thread" @click="branch(null)">이어서 새 대화</button>
          <button v-if="thread" @click="exportThread('md')">내보내기 (Markdown)</button>
          <button v-if="thread" @click="exportThread('json')">내보내기 (JSON)</button>
          <hr v-if="thread"/>
          <button @click="openSettings('')">대화 설정</button>
          <button @click="openSkills()">skill 관리</button>
          <button v-if="sessionsOn" data-testid="chat-session" @click="sessionWin = true">AI 작업 폴더</button>
          <button v-if="canLearn" class="chat-agency-learn" title="예시 문서에서 서식을 배워 스킬로 저장합니다" @click="startLearn">서식 학습</button>
          <template v-if="thread && thread.mine && !thread.main"><hr/><button class="danger" @click="removeThread">대화 삭제</button></template>
        </div>
      </div>
    </div>

    <aside v-if="histOpen" class="chat-hist" aria-label="대화 기록">
      <div class="chat-hist-bar"><input v-model="q" type="search" placeholder="대화 찾기" aria-label="대화 찾기"/>
        <button class="small" :class="{ on: showArchived }" :title="'보관한 대화 ' + archivedCount" @click="showArchived = !showArchived; loadList()">보관함<span class="cnt" v-if="archivedCount">{{ archivedCount }}</span></button></div>
      <div class="chat-hist-list">
        <div v-if="!threads.length" class="muted chat-hist-empty">{{ q ? '맞는 대화 없음' : showArchived ? '보관한 대화 없음' : '대화 없음' }}</div>
        <button v-for="x in threads" :key="x.id" class="chat-hist-item" :class="{ on: thread?.id === x.id }" :data-thread="x.id" @click="open(x.id)">
          <div class="chi-top"><span v-if="x.main" class="chat-tag" title="문서에 속한 대화">문서</span><span v-else-if="x.pinned" title="고정">📌</span><b>{{ x.title }}</b><span class="spacer"></span><span class="muted">{{ fmtShort(x.updatedAt) }}</span></div>
          <div class="chi-sub muted"><span class="chi-dot" :class="'st-' + (x.status || 'none')" :title="statusText(x.status)"></span>{{ x.last || '(비어 있음)' }}</div>
          <div class="chi-meta muted"><span>{{ x.count }}차례</span><template v-if="!x.main"><span v-if="!x.mine"> · {{ x.owner }}</span><span v-if="x.shared"> · 공유</span></template></div>
        </button>
      </div>
    </aside>

    <div class="chat-body" ref="bodyEl">
      <div v-if="thread && !thread.mine" class="chat-ro">{{ thread.owner }} 님이 공유한 대화 — 읽기만 합니다 <button class="small primary" @click="branch(null)">이어서 대화</button></div>
      <div v-if="!liveTurns.length" class="chat-empty">
        <div class="chat-empty-h">✦ 문서와 대화</div>
        <div class="muted">고른 글이나 문서 전체에 대해 묻고 시킵니다. <kbd>/</kbd> 로 skill.</div>
        <div class="chat-starters"><button v-for="k in starters" :key="k.id" class="chip chat-starter" :title="k.description" @click="useSkill(k)">/{{ k.command || k.name }} <span v-if="k.command && k.command !== k.name" class="muted">{{ k.name }}</span></button></div>
        <div class="muted chat-layers" v-if="layerNote" :title="layerNote">지침: {{ layerNote }}</div>
      </div>
      <ChatTurn v-for="u in shownTurns" :key="u.id" :u="u" :thread="thread" :read-only="!thread?.mine" @edit="startEdit" @retry="retry" @stop="stop" @branch="branch" @skill="openSkill"/>
      <div v-if="hiddenOld" class="muted chat-old-toggle"><button class="linkish" @click="showOld = !showOld">{{ showOld ? '거둔 차례 숨기기' : '고쳐 보내며 거둔 차례 ' + hiddenOld + '개 보기' }}</button></div>
    </div>

    <div class="chat-compose" v-if="!thread || thread.mine" :class="{ busy: sending }">
      <div v-if="draft.replace" class="chat-editing">이 차례를 고쳐 보냅니다(뒤 차례는 거둡니다) <button class="mini" @click="cancelEdit">취소</button></div>
      <div class="chat-ctx">
        <span class="chat-ctx-target" :class="{ doc: !target }" :title="targetTip">{{ targetLabel }}</span>
        <button v-if="target" class="mini" title="고른 글 대신 문서 전체에" @click="draft.scope = 'document'">✕</button>
        <button v-else-if="selTarget && draft.scope === 'document'" class="mini" title="고른 글에" @click="draft.scope = 'auto'">고른 글</button>
        <BundleSendChip/>
        <span v-for="k in draftSkills" :key="k.id" class="chat-skill-chip" :title="k.description || k.name">/{{ k.command || k.name }}<button class="x" :aria-label="k.name + ' 빼기'" @click="dropSkill(k.id)">×</button></span>
        <span v-for="a in draftAttachments" :key="a.aid" class="chat-att-chip" :title="a.name">📎 {{ clip(a.name, 16) }}<button class="x" :aria-label="a.name + ' 빼기'" @click="dropAtt(a.aid)">×</button></span>
        <button v-if="liveTurns.length" type="button" class="chat-hist-chip" :class="{ on: sendHistory }" :aria-pressed="sendHistory" data-testid="chat-history-chip"
          :title="sendHistory ? '앞 대화를 이 글과 함께 보냅니다(누르면 끔)' : '앞 대화는 보내지 않습니다 — AI가 필요할 때만 읽습니다(누르면 함께 보냄)'" @click="draft.history = !sendHistory">앞 대화{{ sendHistory ? ' 보냄' : '' }}</button>
        <span v-if="pinnedSkills.length" class="muted chat-pinned" :title="'이 대화에 늘 쓰는 skill: ' + pinnedSkills.map(k => k.name).join(', ')">+ 늘 쓰는 skill {{ pinnedSkills.length }}</span>
      </div>
      <SkillOptions :ui="skillUi" @files="attachFiles"/>
      <div class="chat-input-wrap">
        <textarea ref="inputEl" v-model="draft.text" class="chat-input" rows="3" :placeholder="placeholder" aria-label="AI에게 보낼 글"
          @keydown="onKey" @input="onSkillInput" @compositionstart="composing = true" @compositionend="composing = false; onSkillInput($event)"></textarea>
        <SkillMenu v-if="menu.open" :items="menuItems" :active="menu.i" @pick="pickMenu" @hover="(i) => menu.i = i"/>
      </div>
      <RequestModelPanel :rm="requestModel" :disabled="sending" test-id="chat-run" panel-class="chat-run" aria-label="이 차례의 모델 설정"/>
      <div class="chat-bar">
        <div class="seg chat-modes" role="radiogroup" aria-label="모드"><button v-for="x in MODES" :key="x.id" role="radio" :aria-checked="draft.mode === x.id" :class="{ on: draft.mode === x.id }" :title="x.tip" :data-mode="x.id" @click="draft.mode = x.id">{{ x.label }}</button></div>
        <button type="button" class="small chat-skill-btn" title="skill 관리 (/skill)" @click="openSkills()">skill</button>
        <label v-if="!d.s.info?.office || d.s.attachOn" class="small chat-attach" title="파일 첨부(엑셀·PDF·그림·.skill …)">{{ uploading ? '첨부 올리는 중…' : '첨부' }}<input type="file" multiple hidden @change="attachFiles"/></label>
        <select v-if="(d.s.attachments || []).length" class="chat-att-pick" aria-label="첨부함에서" @change="addAtt($event)"><option value="">첨부함…</option><option v-for="a in d.s.attachments" :key="a.aid" :value="a.aid">{{ clip(a.name, 24) }}</option></select>
        <FactsPick v-if="showFacts" v-model="draft.facts" :disabled="sending" test-id="chat-facts"/>
        <span class="chat-send-group">
        <select v-model="routeValue" class="mini route-sel chat-route-sel" aria-label="보낼 곳" :title="routeTip" :disabled="sending" data-testid="chat-route">
          <option v-for="o in routeOpts" :key="o.value" :value="o.value">{{ o.label }}</option></select>
        <button v-if="canChooseRun" ref="runToggle" class="small cmp-run-toggle chat-run-toggle" type="button" :class="{ chosen: hasRunOverride }" :aria-controls="runId" :aria-expanded="runOpen" :disabled="sending" :title="runTip" data-testid="chat-run-toggle" @click="toggleRun" @keydown.esc="closeRun">
          모델<span class="cmp-run-chevron" aria-hidden="true"></span></button>
        <button class="small primary ai-send chat-send" :disabled="!canSend" :title="sendTip" @click="send"><span v-if="sending" class="spin"></span>보내기</button></span>
      </div>
      <div class="confirm-row cmp-dup chat-dup" v-if="dupAsk" role="alertdialog" data-testid="chat-dup" @keydown.esc.stop.prevent="answerDup(false)">
        <span class="cf-msg">AI 작업 #{{ dupAsk.rid }}이 같은 지시로 아직 처리 중입니다. 한 번 더 보낼까요?</span><span class="spacer"></span>
        <button class="small" ref="dupCancel" @click.stop="answerDup(false)">취소</button>
        <button class="small primary" data-testid="chat-dup-send" @click.stop="answerDup(true)">한 번 더 보내기</button></div>
      <div class="error chat-err" v-if="problem">{{ problem }}</div>
    </div>

    <SkillWindows :ui="skillUi"/>
    <AiSessionWin v-if="sessionWin" :doc-id="docId" @close="sessionWin = false"/>
    <ChatSettings v-if="settingsOpen" :thread="thread ? { ...thread, base: chatBase } : null" :cfg="cfg" :doc-prompt="{ ...docPrompt, base: chatBase }" :skills="pickable" :start="settingsTab" @close="settingsOpen = false" @saved="onSaved"/>
    </template>
  </div>`,
  setup() {
    ensureChatCss();
    const d = inject('doc');
    const chatBase = `${d.base}/chat`;
    const cfg = ref(null); const threads = ref([]); const archivedCount = ref(0);
    const docPrompt = ref({ prompt: '', canEdit: false });
    const thread = ref(null);
    const histOpen = ref(false); const menuOpen = ref(false); const settingsOpen = ref(false); const settingsTab = ref(''); const sessionWin = ref(false);
    const q = ref(''); const showArchived = ref(false); const showOld = ref(false);
    const sending = ref(false); const uploading = ref(0);
    const renaming = ref(false); const renameText = ref(''); const renameEl = ref(null);
    const bodyEl = ref(null); const inputEl = ref(null);
    // 쓰던 글은 탭을 옮겨도 남는다(문서마다 — 새로 고치면 사라짐)
    const draft = DRAFTS.get(d.id) || reactive({ text: '', mode: '', skills: [], attachments: [], scope: 'auto', replace: null, history: null, route: null, facts: '' });
    DRAFTS.set(d.id, draft);

    // ── 읽기 ──
    async function loadCfg() { try { cfg.value = await api('/api/chat/config'); if (!draft.mode) draft.mode = cfg.value.me?.mode || 'edit'; } catch (e) { cfg.value = { enabled: true, me: {}, org: {} }; } }
    async function loadOverview() {
      try { const o = await api(chatBase); docPrompt.value = o.docPrompt || docPrompt.value; archivedCount.value = o.archivedCount || 0; if (!showArchived.value && !q.value) threads.value = o.threads || []; } catch { /* 옛 서버 */ }
    }
    let listTimer = null;
    async function loadList() {
      try { const o = await api(`${chatBase}/threads?${new URLSearchParams({ q: q.value, ...(showArchived.value ? { archived: '1' } : {}) })}`); threads.value = o.threads || []; } catch { /* 무시 */ }
    }
    watch(q, () => { clearTimeout(listTimer); listTimer = setTimeout(loadList, 250); });
    async function open(tid, { quiet = false } = {}) {
      try {
        thread.value = await api(`${chatBase}/threads/${tid}`);
        lsSet(lsKey(d.id), tid);
        if (!quiet || !draft.mode) draft.mode = thread.value.settings?.mode || draft.mode || 'edit';   // 실시간 다시 읽기는 고르던 모드를 바꾸지 않는다
        if (!quiet) { histOpen.value = false; scrollEnd(); }
      } catch (e) { if (!quiet) toastError(e); if (e.status === 404) { lsSet(lsKey(d.id), null); if (thread.value?.id === tid) thread.value = null; } }
    }
    // [hwpx-cowork] 2026-12-29 대화 목록은 이 칸 안에서만 굴러간다(chat.css .chat-body). 맨 끝을 보고 있었으면(stick) 칸 크기가 바뀌어도 끝을 지키고,
    // 앞쪽을 읽고 있었으면 그 자리를 지킨다 — 탭을 열거나(감춘 칸이 나타남) 작업 창 크기를 바꾸거나 CSS 가 늦게 실려도 첫 글로 돌아가지 않게
    let stick = true; let lastTop = 0; let bodyWatch = null;
    const onBodyScroll = () => { const el = bodyEl.value; if (!el?.clientHeight) return; lastTop = el.scrollTop; stick = el.scrollHeight - el.scrollTop - el.clientHeight < 40; };
    const keepPlace = () => { const el = bodyEl.value; if (el?.clientHeight) el.scrollTop = stick ? el.scrollHeight : lastTop; };
    watch(bodyEl, (el, old) => {
      old?.removeEventListener('scroll', onBodyScroll); bodyWatch?.disconnect(); bodyWatch = null;
      if (!el) return;
      el.addEventListener('scroll', onBodyScroll, { passive: true });
      if (typeof ResizeObserver === 'function') { bodyWatch = new ResizeObserver(keepPlace); bodyWatch.observe(el); }
    }, { flush: 'post' });
    onBeforeUnmount(() => bodyWatch?.disconnect());
    function scrollEnd() { stick = true; nextTick(keepPlace); }
    function newThread() { thread.value = null; lsSet(lsKey(d.id), null); draft.replace = null; draft.mode = cfg.value?.me?.mode || 'edit'; histOpen.value = false; nextTick(() => inputEl.value?.focus()); }

    // ── 실시간: 대화 파일이 바뀌면 다시 읽는다(요청 상태는 문서 store 가 맞춘다) ──
    let reloadTimer = null;
    let reqTimer = null;
    const offWs = d.on('ws', (msg) => {
      if (msg?.type === 'request' && ['add', 'update', 'requeued'].includes(msg.action)) {
        // 문서 대화에는 AI 작업 탭·메모에서 맡긴 요청도 차례로 든다 — 새 요청이면 대화를 다시 읽는다(상태·답은 문서 store 가 맞춘다)
        clearTimeout(reqTimer);
        reqTimer = setTimeout(() => { loadOverview(); if (thread.value?.main) open('main', { quiet: true }).then(() => { if (msg.action === 'add') scrollEnd(); }); }, 250);
        return;
      }
      if (msg?.type !== 'chat') return;
      if (msg.action === 'prompt') { loadOverview(); return; }
      if (msg.action === 'skills') return;   // useSkillPicker가 입력 칸의 목록만 갱신한다
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => {
        if (showArchived.value || q.value) loadList(); else loadOverview();
        if (thread.value && msg.thread === thread.value.id) { if (msg.action === 'delete') thread.value = null; else open(msg.thread, { quiet: true }).then(scrollEnd); }
        else if (!thread.value && sending.value && msg.owner === state.me?.name && msg.action === 'create') open(msg.thread, { quiet: true }).then(scrollEnd);
      }, 120);
    });
    onBeforeUnmount(() => { if (typeof offWs === 'function') offWs(); clearTimeout(reloadTimer); clearTimeout(listTimer); clearTimeout(reqTimer); });
    onMounted(async () => {
      await Promise.all([loadCfg(), loadSkills(), loadOverview()]);
      const last = lsGet(lsKey(d.id));
      if (last && last !== 'main') await open(last, { quiet: true });
      if (!thread.value) await open('main', { quiet: true });   // 기본 = 문서 대화(이 문서의 AI 작업이 모두 든 대화)
      scrollEnd();
      takeIntent();
    });

    // ── 차례 ──
    const liveTurns = computed(() => (thread.value?.turns || []).filter((u) => !u.superseded));
    const hiddenOld = computed(() => (thread.value?.turns || []).filter((u) => u.superseded).length);
    const shownTurns = computed(() => (showOld.value ? thread.value?.turns || [] : liveTurns.value));

    // ── 대상(고른 글 / 문서 전체) ──
    const selTarget = computed(() => { const sel = d.s.sel; return sel && !sel.collapsed ? d.targetFromCw(sel) : null; });
    const target = computed(() => (draft.scope === 'document' ? null : selTarget.value));
    watch(() => d.s.sel, () => { if (draft.scope === 'document' && selTarget.value) draft.scope = 'auto'; });
    const targetLabel = computed(() => (target.value ? `${target.value.office ? '고른 곳' : '고른 글'} 「${clip(target.value.display || target.value.text || '', 24)}」` : '문서 전체'));
    const targetTip = computed(() => (target.value ? `${target.value.ref}${target.value.refs?.length > 1 ? ` 외 ${target.value.refs.length - 1}문단` : ''}${target.value.note ? ` — ${target.value.note}` : ''}` : '본문에서 글을 고르면 그 글에 대해 묻습니다'));
    const problem = computed(() => (target.value ? d.targetProblem(target.value, 'instruct') : ''));

    // ── skill ──
    const { skills, byId, pickable, draftSkills, loadSkills, menu, menuItems, composing, pickMenu, onSkillInput, onSkillKey,
      skillUi, openSkills, closeSkills, useSkill, dropSkill, canLearn, startLearn } = useSkillPicker(d, {
      draft, field: 'text', input: inputEl, selected: () => target.value?.text || '', cfg,
      chatActions: { new: newThread, settings: () => openSettings('') },
    });
    function openSkill(id) { openSkills({ focus: id }); }
    const pinnedSkills = computed(() => (thread.value?.settings?.skills || []).map((id) => byId.value.get(id)).filter(Boolean));
    const draftAttachments = computed(() => draft.attachments.map((aid) => (d.s.attachments || []).find((a) => a.aid === aid)).filter(Boolean));
    const starters = computed(() => { const fav = pickable.value.filter((k) => k.favorite); return (fav.length ? fav : pickable.value.filter((k) => k.scope !== 'builtin').concat(pickable.value.filter((k) => k.scope === 'builtin'))).slice(0, 8); });
    // 편집기 리본 [AI] → [기관 서식 학습](app.js onMenuAction 'agency-learn-chat' → d.s.chatIntent { skill }),
    // [기관 서식](2026-12-09 — 'agency-learn' → { act: 'skills', filter: 'agency', anchor, toggle }: skill 창을 기관 서식 거르기로, 다시 누르면 닫음)
    function takeIntent() {
      const it = d.s.chatIntent; if (!it || (it.act !== 'skills' && !skills.value.length)) return;
      d.s.chatIntent = null;
      if (it.act === 'skills') {
        if (it.toggle && skillUi.dialog?.filter === (it.filter || null)) closeSkills();
        else openSkills({ filter: it.filter || null, anchor: it.anchor || null });
        return;
      }
      if (it.skill === AGENCY_LEARN) startLearn(it.find ? 'find' : undefined);
      else if (it.skill === 'b:agency-macro') { const k = byId.value.get(it.skill); if (k) useSkill(k); else toast('매크로 학습 스킬을 사용할 수 없습니다.'); }
      // [hwpx-cowork] 2026-12-20 서식묶음 띠의 [관리] 창에서 [쓰기]·[고쳐 학습]을 누르면 이 입력 칸으로 넘어온다(format-bundle.js)
      else if (it.skill) { const k = byId.value.get(it.skill); if (k) useSkill(k); else toast('그 skill 을 이 문서에서 쓸 수 없습니다', { kind: 'error' }); }
      else if (it.relearn) skillUi.relearn(it.relearn);
    }
    watch([() => d.s.chatIntent, () => skills.value.length], takeIntent, { immediate: true });
    const dropAtt = (aid) => { draft.attachments = draft.attachments.filter((x) => x !== aid); };
    function addAtt(ev) { const aid = ev.target.value; ev.target.value = ''; if (aid && !draft.attachments.includes(aid)) draft.attachments.push(aid); }
    async function attachFiles(ev) {
      const files = [...(ev.target.files || [])]; ev.target.value = '';
      if (!files.length) return;
      uploading.value++;
      try {
        const out = await d.uploadFiles(files);
        for (const a of out || []) if (a?.aid && !draft.attachments.includes(a.aid)) draft.attachments.push(a.aid);
      } catch (e) { toastError(e, '파일을 올리지 못했습니다. '); }
      finally { uploading.value--; }
    }
    function onKey(e) {
      if (onSkillKey(e)) return;
      const enterSends = cfg.value?.me?.enterSends !== false;
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || (enterSends && !e.shiftKey))) { e.preventDefault(); send(); }
      else if (e.key === 'Escape' && draft.replace) { e.preventDefault(); cancelEdit(); }
    }

    // ── 보내기 ──
    // '/명령'만 친 상태(메뉴 고르는 중)는 보내지 않는다. '/명령 글' 은 보낼 때 skill 로 풀린다(slashSplit)
    // 보낼 곳·모델 설정(AI 작업 탭 ui.js Composer 와 동일한 통합 부품 useRequestRouteModel)
    const showFacts = computed(() => factsOn(d) && draft.mode === 'edit');   // [hwpx-cowork] 2026-12-22 자료 고르기 — 글을 쓰는 '편집' 차례에만
    const env = computed(() => docWorkEnv(d.s));
    const requestModel = useRequestRouteModel({
      env,
      agentMe: () => d.s.agentMe,
      routeGet: () => draft.route ?? (thread.value?.settings?.route || 'auto'),
      routeSet: (v) => { draft.route = v; },
      sending,
      refreshSessions: () => d.refresh(['agents']),
      scope: '차례',
    });
    const { canChooseRun, routeValue, routeOpts, hasRunOverride, runSettings, sendRoute, runName, runError, clearOverrides } = requestModel;
    const canSend = computed(() => !sending.value && !uploading.value && !!draft.text.trim() && !problem.value && !runError.value && !/^\/\S*$/.test(draft.text.trim()) && (!thread.value || thread.value.mine));
    // 앞 대화를 이 글과 함께 보내는가: 이번에 고른 것 → 대화 설정 → 내 기본(기본 = 보내지 않음, AI 가 필요하면 읽음 — 2026-11-30)
    const historyDefault = computed(() => (thread.value?.settings?.historyMode ?? cfg.value?.me?.historyMode ?? 'read') === 'send');
    const sendHistory = computed(() => (draft.history == null ? historyDefault.value : draft.history));
    const routeTip = computed(() => env.value.ownAi ? '보낼 곳 — 예시 답변' : runSettings.value ? `${runName.value} 실행기가 처리합니다` : `보낼 곳 — 자동: ${env.value.connected || '연결된 AI'}, 없으면 대기열`);
    const sendTip = computed(() => `${MODE_LABEL[draft.mode]} 모드로 보냅니다 · ${cfg.value?.me?.enterSends === false ? 'Ctrl+Enter' : 'Enter'}`);
    const placeholder = computed(() => (draft.mode === 'ask' ? '문서에 대해 물어보세요 — / 로 skill' : draft.mode === 'review' ? '무엇을 검토할까요 — / 로 skill' : 'AI에게 시킬 일 — / 로 skill'));
    // [hwpx-cowork] 2026-12-20 같은 지시 두 번 보내기 확인·차례 열쇠(요청 창 ui.js Composer 와 같은 규칙): 내가 같은 글로 보낸 요청이 아직 처리 중이면 묻고,
    // 보낼 때 차례 열쇠(clientKey)를 실어 응답 없이 끊기면 같은 열쇠로 한 번 더 묻는다 — 서버(server/chat.js send)가 앞 차례를 돌려준다
    const dupAsk = ref(null); const dupCancel = ref(null);
    const sentKey = { key: null, sig: null };
    function runningSame(text) {
      const me = state.me?.name; const t = String(text || '').trim();
      if (!me || !t || !Array.isArray(d.s?.requests)) return null;
      return d.s.requests.find((r) => r.by === me && ['pending', 'working', 'awaiting_answer'].includes(r.status) && String(r.instruction || '').trim() === t) || null;
    }
    function askDup(rid) {
      if (dupAsk.value) dupAsk.value.resolve(false);
      return new Promise((resolve) => { dupAsk.value = { rid, resolve }; nextTick(() => dupCancel.value?.focus({ preventScroll: true })); });
    }
    function answerDup(ok) { const a = dupAsk.value; dupAsk.value = null; a?.resolve(ok); }
    function keyFor(sig) {
      if (sentKey.key && sentKey.sig === sig) return sentKey.key;
      const b = globalThis.crypto?.getRandomValues ? [...globalThis.crypto.getRandomValues(new Uint8Array(12))].map((x) => x.toString(16).padStart(2, '0')).join('') : Date.now().toString(36) + Math.random().toString(36).slice(2);
      sentKey.key = 'ck' + b; sentKey.sig = sig; return sentKey.key;
    }
    async function send() {
      if (!canSend.value) return;
      if (dupAsk.value) return;
      const same = runningSame(draft.text);
      if (same && !(await askDup(same.rid))) return;
      if (!canSend.value) return;
      const sl = slashSplit(draft.text, pickable.value);
      if (sl) { if (!draft.skills.includes(sl.skill.id)) draft.skills.push(sl.skill.id); if (sl.skill.mode) draft.mode = sl.skill.mode; draft.text = sl.text; }
      const body = { text: draft.text.trim(), mode: draft.mode, target: pick(target.value) || { scope: 'document' }, skills: [...draft.skills], attachments: [...draft.attachments],
        route: sendRoute.value,
        ...(thread.value ? { thread: thread.value.id } : {}), ...(draft.replace ? { replace: draft.replace } : {}), ...(draft.history != null ? { history: draft.history } : {}),
        ...(runSettings.value ? { runSettings: runSettings.value } : {}), ...(showFacts.value && draft.facts ? { facts: draft.facts } : {}) };
      body.clientKey = keyFor(JSON.stringify([body.text, body.mode, body.thread || '', body.replace || '', body.route || '', body.skills, body.attachments, ...(body.facts ? [body.facts] : [])]));
      const keep = { text: draft.text, skills: [...draft.skills], attachments: [...draft.attachments], replace: draft.replace, history: draft.history, facts: draft.facts };
      Object.assign(draft, { text: '', skills: [], attachments: [], replace: null, history: null, facts: '' });
      sending.value = true;
      try {
        await d.beforeRequest?.();
        const post = () => api(`${chatBase}/send`, { method: 'POST', body: { ...body, detach: true } });   // [2026-12-20] 서버 AI 도 바로 답한다(진행은 실시간 알림)
        let out;
        try { out = await post(); }
        catch (e) {
          if (e.status) throw e;
          await new Promise((ok) => setTimeout(ok, 1500));
          try { out = await post(); }
          catch (e2) {
            if (e2.status) throw e2;
            try { await d.refresh?.(['requests']); } catch { /* 연결이 없으면 목록도 못 읽는다 */ }
            throw Object.assign(new Error('연결이 끊겨 보냈는지 확인하지 못했습니다 — 대화 목록을 보세요. 다시 보내도 같은 차례로 이어집니다'), { code: 'NETWORK_UNSURE' });
          }
        }
        sentKey.key = null; sentKey.sig = null;
        if (out.reused) toast('앞서 보낸 차례로 이어졌습니다');
        thread.value = out.thread; lsSet(lsKey(d.id), out.thread.id);
        if (hasRunOverride.value) clearOverrides();   // 모델·추론 강도 지정은 그 차례에만(고른 실행기는 유지 — AI 작업 탭과 같게)
        if (out.queued && out.hint && out.route === 'queue') toast(out.hint, { ms: 6000 });
        loadOverview(); scrollEnd();
      } catch (e) {
        Object.assign(draft, keep);
        toastError(e, '보내지 못했습니다: ');
      } finally { sending.value = false; }
    }
    function startEdit(u) { draft.replace = u.id; draft.text = u.text; draft.mode = u.mode || draft.mode; draft.skills = (u.skills || []).map((k) => k.id).filter((id) => byId.value.has(id)); nextTick(() => inputEl.value?.focus()); }
    function cancelEdit() { draft.replace = null; draft.text = ''; draft.skills = []; }
    async function retry(u) { try { const out = await api(`${chatBase}/threads/${thread.value.id}/turns/${u.id}/retry`, { method: 'POST', body: { detach: true } }); thread.value = out.thread; } catch (e) { toastError(e); } }
    async function stop(u) { try { thread.value = await api(`${chatBase}/threads/${thread.value.id}/turns/${u.id}/stop`, { method: 'POST' }); } catch (e) { toastError(e); } }
    async function branch(u) {
      try { const t = await api(`${chatBase}/threads/${thread.value.id}/duplicate`, { method: 'POST', body: u ? { upTo: u.id } : {} }); thread.value = t; lsSet(lsKey(d.id), t.id); loadOverview(); toast('새 대화로 이어 갑니다'); scrollEnd(); }
      catch (e) { toastError(e); }
    }

    // ── 대화 관리 ──
    async function patch(body) {
      try { thread.value = await api(`${chatBase}/threads/${thread.value.id}`, { method: 'PATCH', body }); loadOverview(); if (body.archived) { toast('보관했습니다(기록 › 보관함)'); } }
      catch (e) { toastError(e); }
    }
    function startRename() { if (!thread.value?.mine || thread.value?.main) return; renameText.value = thread.value.title; renaming.value = true; nextTick(() => { renameEl.value?.focus(); renameEl.value?.select(); }); }
    async function saveRename() {
      if (!renaming.value) return; renaming.value = false;
      const t = renameText.value.trim(); if (t && t !== thread.value.title) await patch({ title: t });
    }
    async function removeThread() {
      if (!confirm(`대화 「${thread.value.title}」을 삭제할까요? 대화 기록과 AI의 기억만 지워지고 문서·제안·작업 폴더는 그대로입니다.`)) return;
      try { await api(`${chatBase}/threads/${thread.value.id}`, { method: 'DELETE' }); thread.value = null; lsSet(lsKey(d.id), null); loadOverview(); toast('삭제했습니다'); open('main', { quiet: true }); } catch (e) { toastError(e); }
    }
    async function exportThread(format) {
      try {
        const data = await api(`${chatBase}/threads/${thread.value.id}/export?format=${format}`);
        const text = typeof data === 'string' ? data : data instanceof ArrayBuffer ? new TextDecoder().decode(data) : JSON.stringify(data, null, 2);
        const url = URL.createObjectURL(new Blob([text], { type: format === 'json' ? 'application/json' : 'text/markdown' }));
        const a = document.createElement('a'); a.href = url; a.download = `${thread.value.title.replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 40) || '대화'}.${format === 'json' ? 'json' : 'md'}`; a.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      } catch (e) { toastError(e); }
    }
    function openSettings(tab) { settingsTab.value = tab; settingsOpen.value = true; }
    async function onSaved(tab) {
      if (tab === 'thread' && thread.value) await open(thread.value.id, { quiet: true });
      if (tab === 'me' || tab === 'org') await Promise.all([loadCfg(), loadSkills()]);
      if (tab === 'doc') await loadOverview();
    }
    const layerNote = computed(() => [cfg.value?.org?.prompt ? '조직' : '', cfg.value?.me?.prompt ? '내 기본' : '', docPrompt.value?.prompt ? '이 문서' : '', thread.value?.settings?.prompt ? '이 대화' : ''].filter(Boolean).join(' · '));
    const statusText = (st) => ({ pending: '대기', working: '처리 중', awaiting_answer: '사용자 답변 대기', done: '완료', failed: '실패', cancelled: '멈춤' })[st] || '';

    // 한 번 누르면 닫히는 메뉴(바깥 누름)
    const closeMenu = (e) => { if (menuOpen.value && !e.target.closest?.('.chat-more-wrap')) menuOpen.value = false; };
    onMounted(() => document.addEventListener('mousedown', closeMenu));
    onBeforeUnmount(() => document.removeEventListener('mousedown', closeMenu));

    return {
      d, chatBase, cfg, skills, pickable, threads, archivedCount, docPrompt, thread, histOpen, menuOpen, settingsOpen, settingsTab, q, showArchived, showOld,
      showFacts, sending, composing, uploading, renaming, renameText, renameEl, bodyEl, inputEl, draft, menu, menuItems,
      liveTurns, hiddenOld, shownTurns, selTarget, target, targetLabel, targetTip, problem, draftSkills, pinnedSkills, draftAttachments, starters,
      canSend, routeValue, routeOpts, routeTip, sendTip, placeholder, layerNote, sendHistory, canChooseRun, hasRunOverride, requestModel, ...requestModel,
      skillUi, openSkill, startLearn, canLearn, openSkills,
      loadList, open, newThread, useSkill, dropSkill, dropAtt, addAtt, attachFiles, pickMenu, onSkillInput, onKey, send, startEdit, cancelEdit,
      dupAsk, dupCancel, answerDup,
      sessionsOn: aiSessionsOn(), sessionWin, docId: d.id, retry, stop, branch, patch, startRename, saveRename, removeThread, exportThread, openSettings, onSaved, statusText,
      MODES, fmtShort, clip,
    };
  },
};
