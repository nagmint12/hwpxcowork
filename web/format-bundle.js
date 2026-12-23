// [hwpx-cowork] 2026-12-21 사용자 지시 — 이름은 다시 '기관 서식', 이 파일의 띠·칩·표지(AI 작업·대화 탭 화면)에 보이는 이름은 '서식' 두 글자
// [hwpx-cowork] 2026-12-20 서식묶음(예전 이름 '기관 서식' — 사용자 지시): 문서마다 지정 상태를 한 곳에서 들고
// 오른쪽 패널 모든 탭 위의 띠(FormatBundleStrip)·AI 요청 입력 칸의 '함께 보냄' 칩(BundleSendChip)·요청 카드 표지(RequestBundleTags)가 함께 쓴다.
// 서버: GET/PUT /api/docs/:id/agency-skill — PUT { sid: '' | skill id | 'standard' }(표준서식은 features.formatBundle 서버만), 응답 { skill, standard }.
// 지정한 서식묶음은 이 문서의 AI 요청마다 skill(묶음 첨부·서식 지침)로 함께 간다 — 칩·띠 말풍선이 그것을 알린다.
import { computed, inject, onBeforeUnmount, reactive, ref, watch, defineAsyncComponent, nextTick } from '/vendor/vue.esm-browser.prod.js';
import { state, api, toast, clip } from './util.js';
import { AGENCY_ASSIGNED_EVENT, usable, addAgencyStyles, addAgencyPages, assignedMessage, documentSkill, orderAgencyStylesFor, macroBusy } from './agency-macro-menu.js';
import { useSkillPicker, skillPickOn, AGENCY_LEARN } from './skill-pick.js?v=20261218-docx';

const SkillWindows = defineAsyncComponent(() => import('./chat.js').then((m) => m.SkillWindows));

export const BUNDLE_NAME = '서식';   // [2026-12-21] AI 작업·대화 탭 화면 이름
export const STANDARD = { id: 'standard', name: '표준서식' };
/** 서식묶음 UI 를 켤 서버인가: 기관 서식 기능이 켜졌고(features.agencySkill), 새 칸 formatBundle 이 있으면 그것도 참 */
export const bundleFeatureOn = () => state.config?.features?.agencySkill === true && (state.config?.features?.formatBundle === undefined || !!state.config.features.formatBundle);
/** 표준서식을 서식묶음으로 지정할 수 있는 서버인가(features.formatBundle — 옛 서버는 'standard' 를 모른다) */
export const standardOn = () => state.config?.features?.agencySkill === true && !!state.config?.features?.formatBundle;
/** 이 문서에서 서식묶음 띠·칩을 보이는가: HWPX 문서, 체험(튜토리얼) 문서가 아닐 때 */
export const bundleDocOn = (d) => bundleFeatureOn() && !!d?.s && !d.s.info?.office && !d.s.info?.tutorial && !d.s.info?.tutorialOwnAi && !d.s.info?.tutorialSession;

/** 서식묶음 이름 표기: 「이름」 · 표준서식 · 지정 안 함 */
export function bundleLabel(b) {
  if (!b) return '지정 안 함';
  if (b.id === 'standard') return STANDARD.name;
  return '「' + (b.name || b.id) + '」';
}
export const SEND_TIP = '이 문서의 AI 요청(AI 작업·대화·메모)마다 지정한 서식이 skill 로 함께 갑니다 — AI 가 그 서식(스타일·문서 틀·예시)을 따라 씁니다. 띠의 고르기에서 바꿉니다';
export const STANDARD_TIP = '표준서식 — 기본 제공 서식. AI 요청마다 표준서식 지침이 함께 갑니다(스타일 넣기 단추는 없습니다)';

function announce(doc, skill, standard) {
  try { window.dispatchEvent(new CustomEvent(AGENCY_ASSIGNED_EVENT, { detail: { doc, skill: skill || null, standard: !!standard } })); } catch { /* 무시 */ }
}

// ───────── 문서마다 하나인 상태(쓰는 부품 수를 세어 마지막이 떠날 때 듣기를 끈다) ─────────
const stores = new WeakMap();
function createStore(d) {
  const s = reactive({ loaded: false, available: true, assigned: null, standard: false, skills: [], saving: false, error: '' });
  const requests = new AbortController();
  let loading = null; let again = false;
  async function load() {
    if (!bundleDocOn(d)) return;
    if (loading) { again = true; return loading; }
    loading = (async () => {
      do {
        again = false;
        try {
          const [a, b] = await Promise.all([api(d.base + '/agency-skill', { signal: requests.signal }), api('/api/chat/skills', { signal: requests.signal }).catch(() => null)]);
          s.assigned = a?.skill || null; s.standard = !a?.skill && a?.standard === true;
          if (b) s.skills = b.skills || [];
          s.loaded = true; s.available = true;
        } catch { if (!requests.signal.aborted) s.available = false; }
      } while (again && !requests.signal.aborted);
      loading = null;
    })();
    return loading;
  }
  async function loadSkills() { try { s.skills = (await api('/api/chat/skills', { signal: requests.signal })).skills || []; } catch { /* 그대로 */ } }
  const onAssigned = (e) => {
    if (e.detail?.doc !== d.s.id) return;
    s.assigned = e.detail.skill || null; s.standard = !e.detail.skill && !!e.detail.standard;
  };
  window.addEventListener(AGENCY_ASSIGNED_EVENT, onAssigned);
  let t = null;
  const offWs = d.on?.('ws', (msg) => {
    if (msg?.type !== 'chat') return;
    if (msg.action === 'skills') { clearTimeout(t); t = setTimeout(loadSkills, 150); }
    else if (msg.action === 'agency-skill') load();
  });
  const current = () => (s.standard ? 'standard' : s.assigned?.id || '');
  /** 지정 바꾸기: '' = 풀기 · 'standard' = 표준서식 · skill id. 진짜 skill 로 바뀌면 역할 스타일·구역별 용지·여백을 묻고 넣는다(리본·옛 패널과 같은 길) */
  async function assign(value, { getAutomation } = {}) {
    if (s.saving) return;
    if (!(d.s.canEdit && !d.s.readOnly)) { toast('문서를 고칠 수 있는 사람만 서식을 바꿀 수 있습니다', { kind: 'error' }); return; }
    const v = value || '';
    if (v === current()) return;
    s.saving = true; s.error = '';
    const before = { assigned: s.assigned, standard: s.standard };
    try {
      // 서버 칸 이름은 sid(기존) — 'standard' 는 서식묶음 서버만 안다(COMMON §5.2 의 skill 과 같은 값을 함께 보낸다)
      const body = v === 'standard' ? { sid: 'standard', skill: 'standard' } : { sid: v || null };
      const r = await api(d.base + '/agency-skill', { method: 'PUT', body, signal: requests.signal });
      if (v === 'standard' && !r?.standard && !r?.skill) {
        // 옛 서버가 'standard' 를 모르고 지정을 풀기만 했을 때
        s.assigned = null; s.standard = false; announce(d.s.id, null, false);
        throw new Error('이 서버는 표준서식을 지정하지 못합니다');
      }
      s.assigned = r?.skill || (v && v !== 'standard' ? s.skills.find((k) => k.id === v) || null : null);
      s.standard = !s.assigned && (r?.standard === true || v === 'standard');
      announce(d.s.id, s.assigned, s.standard);
      let styles = null, pages = null;
      if (s.assigned && s.assigned.id !== before.assigned?.id && getAutomation) {
        try { styles = await addAgencyStyles({ skill: s.assigned, docBase: d.base, getAutomation, signal: requests.signal }); }
        catch (e) { if (!requests.signal.aborted) toast('서식은 지정했지만 스타일을 넣지 못했습니다: ' + e.message, { kind: 'error', ms: 6000 }); }
        const a = s.assigned;
        try { pages = await addAgencyPages({ skill: documentSkill(s.skills.find((k) => k.id === a.id) || a, a, d.s.id), getAutomation, signal: requests.signal }); }
        catch (e) { if (!requests.signal.aborted) toast('서식은 지정했지만 용지·여백을 넣지 못했습니다: ' + e.message, { kind: 'error', ms: 6000 }); }
      }
      if (!requests.signal.aborted) toast(s.standard ? '이 문서의 서식을 표준서식으로 지정했습니다' : assignedMessage(s.assigned, styles, pages, BUNDLE_NAME));
    } catch (e) {
      if (requests.signal.aborted) return;
      if (!/표준서식을 지정하지 못합니다/.test(e.message)) { s.assigned = before.assigned; s.standard = before.standard; }
      s.error = e.message; toast(e.message, { kind: 'error', ms: 6000 });
    } finally { s.saving = false; }
  }
  /** [적용] — 지정한 서식묶음의 역할 스타일을 바탕글 다음(2번째)부터(리본 [서식묶음 스타일]과 같은 길, Ctrl+Z 한 번) */
  async function apply({ getAutomation } = {}) {
    if (macroBusy.value) return;
    const a = s.assigned;
    if (!a) { toast(s.standard ? '표준서식은 스타일 넣기 단추가 없습니다 — AI 요청에는 표준서식으로 갑니다' : '먼저 이 문서의 서식을 고르세요', { kind: 'error' }); return; }
    if (!d.s.editor?.ready || d.s.readOnly) { toast('이 문서는 지금 고칠 수 없습니다', { kind: 'error' }); return; }
    macroBusy.value = true;
    try {
      const msg = await orderAgencyStylesFor({ skill: documentSkill(s.skills.find((k) => k.id === a.id) || a, a, d.s.id), docBase: d.base, getAutomation, signal: requests.signal });
      if (msg && !requests.signal.aborted) toast(msg);
    } catch (e) { if (!requests.signal.aborted) toast(e.message, { kind: 'error', ms: 6000 }); }
    finally { macroBusy.value = false; }
  }
  function dispose() { requests.abort(); clearTimeout(t); window.removeEventListener(AGENCY_ASSIGNED_EVENT, onAssigned); if (typeof offWs === 'function') offWs(); }
  return { s, load, loadSkills, assign, apply, current, dispose, users: 0 };
}
/** 부품 setup 안에서 부른다 → 문서의 서식묶음 상태(같은 문서는 같은 상태) */
export function useBundle(d) {
  if (!d) return null;
  let st = stores.get(d);
  if (!st) { st = createStore(d); stores.set(d, st); }
  st.users++;
  if (!st.s.loaded) st.load();
  onBeforeUnmount(() => { st.users--; if (st.users <= 0) { st.dispose(); stores.delete(d); } });
  return st;
}
/** 지금 이 문서에 지정된 서식묶음 { id, name, version? } | STANDARD | null */
export const bundleOf = (st) => (!st ? null : st.s.assigned ? st.s.assigned : st.s.standard ? STANDARD : null);

// ───────── 오른쪽 패널 띠 — 모든 탭 위 한 줄: 서식묶음 [고르기] [적용] [관리] ─────────
export const FormatBundleStrip = {
  components: { SkillWindows },
  template: `<div v-if="on" class="fb-strip" data-testid="fb-strip" :class="{ ro: !canEdit }">
    <span class="fb-label" :title="sendTip">✦ 서식</span>
    <select class="fb-select" data-testid="fb-select" :aria-label="'이 문서의 서식 — ' + currentName" :title="selectTip" :disabled="!canEdit || st.s.saving || !st.s.loaded" :value="current" @change="onPick($event)">
      <option value="">지정 안 함</option>
      <option v-if="std || current === 'standard'" value="standard">표준서식</option>
      <option v-for="k in choices" :key="k.id" :value="k.id">{{ k.name }}{{ k.macrosOnly ? ' (매크로 묶음)' : '' }}</option>
    </select>
    <button v-if="canEdit" type="button" class="fb-btn" data-testid="fb-apply" :disabled="!canApply" :title="applyTip" @click="apply">적용</button>
    <button type="button" class="fb-btn" ref="manageEl" data-testid="fb-manage" :disabled="!manageOn" title="서식 관리 — 확인·예시·매크로·학습(skill 관리 창의 서식 거르기)" @click="manage">관리</button>
    <SkillWindows v-if="skillUi && (skillUi.dialog || skillUi.pickerOpen)" :ui="skillUi"/>
  </div>`,
  setup() {
    const d = inject('doc');
    const getAutomation = inject('documentAutomation', null);
    const on = computed(() => bundleDocOn(d));
    const st = useBundle(d);
    const canEdit = computed(() => !!d.s.canEdit && !d.s.readOnly);
    const std = computed(() => standardOn());
    const current = computed(() => st.current());
    const choices = computed(() => {
      const list = st.s.skills.filter(usable).filter((k) => (k.agency?.format || 'hwpx') === 'hwpx');
      if (st.s.assigned && !list.some((k) => k.id === st.s.assigned.id)) list.unshift(st.s.assigned);
      return list;
    });
    const currentName = computed(() => bundleLabel(bundleOf(st)));
    const sendTip = SEND_TIP;
    const selectTip = computed(() => (canEdit.value ? '이 문서의 서식: ' + currentName.value + ' — 고르면 바로 저장되고, AI 요청마다 skill 로 함께 갑니다' : '이 문서의 서식: ' + currentName.value + ' — 문서를 고칠 수 있는 사람만 바꿉니다'));
    const canApply = computed(() => !!st.s.assigned && !st.s.assigned.macrosOnly && !!d.s.editor?.ready && !d.s.readOnly && !macroBusy.value && !st.s.saving);
    const applyTip = computed(() => (st.s.standard ? STANDARD_TIP : !st.s.assigned ? '서식을 고르면 그 역할 스타일을 넣을 수 있습니다'
      : st.s.assigned.macrosOnly ? '매크로 묶음이라 역할 스타일이 없습니다' : '「' + st.s.assigned.name + '」의 역할 스타일을 바탕글 다음(2번째)부터 넣습니다 — Ctrl+Z 한 번으로 되돌립니다'));
    function onPick(e) {
      const v = e.target.value;
      st.assign(v, { getAutomation: getAutomation || undefined }).finally(() => { if (e.target) e.target.value = st.current(); });
    }
    const apply = () => st.apply({ getAutomation: getAutomation || (() => null) });
    // [관리] — 띠 자신의 skill 창(skill 관리 창을 서식묶음 거르기로). [쓰기]·학습은 대화 탭 입력 칸으로 넘긴다(chat.js takeIntent)
    const manageOn = computed(() => skillPickOn(d));
    const manageEl = ref(null);
    const draft = reactive({ text: '', skills: [], attachments: [] });
    const picker = manageOn.value ? useSkillPicker(d, { draft, field: 'text', input: ref(null), selected: () => '', enabled: () => manageOn.value }) : null;
    const skillUi = picker ? picker.skillUi : null;
    const toChat = (intent) => {
      picker?.closeSkills();
      if (!manageOn.value) { toast('이 문서에서는 대화 탭을 쓸 수 없습니다', { kind: 'error' }); return; }
      d.s.chatIntent = { ...intent, n: Date.now() };
      d.s.tab = 'chat'; d.s.panelPing = (d.s.panelPing || 0) + 1;
    };
    if (skillUi) {
      skillUi.useSkill = (k) => toChat({ skill: k.id });
      skillUi.startLearn = (source) => toChat(source === 'find' ? { skill: AGENCY_LEARN, find: true } : { skill: AGENCY_LEARN });
      skillUi.relearn = (k) => toChat({ relearn: { id: k.id, name: k.name, version: k.version, region: k.region || null } });
    }
    function manage() {
      if (!picker) return;
      if (skillUi.dialog?.filter === 'agency') { picker.closeSkills(); return; }
      let anchor = null;
      try { const r = manageEl.value?.getBoundingClientRect(); if (r) anchor = { x: Math.max(8, Math.round(r.right - 640)), y: Math.round(r.bottom + 4) }; } catch { /* 기본 자리 */ }
      picker.openSkills({ filter: 'agency', anchor });
    }
    return { on, st, canEdit, std, current, choices, currentName, sendTip, selectTip, canApply, applyTip, onPick, apply, manage, manageOn, manageEl, skillUi };
  },
};

// ───────── AI 요청 입력 칸의 '함께 보냄' 칩 ─────────
// picked = 이 요청에 고른 skill 칩 목록(따로 그린다 — 여기서는 서식묶음만)
export const BundleSendChip = {
  props: { doc: { type: Object, default: null } },
  template: `<div v-if="on && b" class="fb-send" data-testid="fb-send-chip" :title="tip"><span class="fb-send-k">✦ AI에 함께 보냄</span><span class="fb-send-v">서식 {{ label }}</span></div>`,
  setup(props) {
    const d = props.doc || inject('doc', null);
    const on = computed(() => bundleDocOn(d));
    const st = on.value ? useBundle(d) : null;
    const b = computed(() => bundleOf(st));
    const label = computed(() => bundleLabel(b.value));
    const tip = computed(() => (b.value?.id === 'standard' ? STANDARD_TIP : SEND_TIP) + (b.value?.version ? ' · 최신 ' + b.value.version + '판' : ''));
    return { on, b, label, tip };
  },
};

// ───────── 요청 카드 표지: 그 요청에 함께 간 서식묶음·고른 skill(서버 r.formatBundle·r.skillNames — 옛 서버면 없음) ─────────
export const RequestBundleTags = {
  props: { r: Object, bundleOnly: Boolean },
  template: `<span v-if="fb || names.length" class="fb-tags" data-testid="req-bundle-tags">
    <span v-if="fb" class="fb-tag fb-tag-bundle" :title="'이 요청에 서식 ' + fbLabel + '이(가) skill 로 함께 갔습니다'">서식 {{ fbLabel }}</span>
    <span v-for="k in names" :key="k.id" class="fb-tag" :class="{ 'fb-tag-bundle': k.bundle }" :title="(k.bundle ? '서식' : 'skill') + ' 「' + k.name + '」 — 이 요청에 함께 감'">{{ k.bundle ? '서식' : 'skill' }} 「{{ clip(k.name, 24) }}」</span></span>`,
  setup(props) {
    const fb = computed(() => (props.r?.formatBundle && (props.r.formatBundle.id || props.r.formatBundle.name)) ? props.r.formatBundle : null);
    const fbLabel = computed(() => (fb.value ? (fb.value.id === 'standard' ? '표준서식' : '「' + clip(fb.value.name || fb.value.id, 30) + '」') : ''));
    const names = computed(() => (props.bundleOnly || !Array.isArray(props.r?.skillNames) ? [] : props.r.skillNames).filter((k) => k && k.name && !(fb.value && k.id === fb.value.id)).slice(0, 8));
    return { fb, fbLabel, names, clip };
  },
};
