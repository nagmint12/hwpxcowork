// [hwpx-cowork] AI 작업과 대화에서 같은 skill 창·자동완성·기관 서식 옵션을 쓴다.
// 창 본체는 chat.js에 두고 요청 창에서 필요할 때만 읽는다(chat.js가 ui.js의 FloatWin을 사용).
import { ref, reactive, computed, inject, watch, onBeforeUnmount, nextTick } from '/vendor/vue.esm-browser.prod.js';
import { state, api, toast, toastError } from './util.js';

const CSS_HREF = '/chat.css?v=20261215-skill-window';
/** 대화 탭·요청 창의 skill 칩·목록 모양(web/chat.css) — 한 번만 읽는다 */
export function ensureChatCss() {
  if (typeof document === 'undefined' || document.querySelector('link[data-chat-css]')) return;
  const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = CSS_HREF; l.dataset.chatCss = '1';
  document.head.appendChild(l);
}

export const SCOPE_LABEL = { builtin: '기본 제공', shared: '공용', personal: '내 skill' };
export const agencyOn = () => state.config?.features?.agencySkill === true;

const today = () => new Date().toLocaleDateString('sv-SE');
const JOSA = { 을: ['을', '를'], 를: ['을', '를'], 이: ['이', '가'], 가: ['이', '가'], 은: ['은', '는'], 는: ['은', '는'], 과: ['과', '와'], 와: ['과', '와'] };
/** 낱말 + 조사(받침에 맞춰 을/를·이/가·은/는·과/와) */
export function withJosa(word, j) {
  const pair = JOSA[j]; const w = String(word || '');
  if (!pair) return w + (j || '');
  const c = w.charCodeAt(w.length - 1);
  const batchim = c >= 0xAC00 && c <= 0xD7A3 ? (c - 0xAC00) % 28 !== 0 : /[0-9lmnLMN]$/.test(w);
  return w + (batchim ? pair[0] : pair[1]);
}
/** 시작 문장의 자리표 채우기: {{대상}}·{{선택}}·{{문서}}·{{날짜}} — 바로 뒤 조사는 채운 낱말에 맞춘다(「이 문서를」·「고른 글을」) */
export function fillStarter(text, { selected = '', title = '' } = {}) {
  const values = { 대상: selected ? '고른 글' : '이 문서', 선택: selected || '', 문서: title || '이 문서', 날짜: today() };
  return String(text || '').replace(/\{\{\s*(대상|선택|문서|날짜)\s*\}\}(을|를|이|가|은|는|과|와)?(?![가-힣])/g, (m, key, j) => (j ? withJosa(values[key], j) : values[key]))
    .replace(/\{\{\s*(대상|선택|문서|날짜)\s*\}\}/g, (m, key) => values[key]);
}

const MANAGE = { act: 'skills', name: 'skill 관리', command: 'skill' };
const CHAT_ACTIONS = [{ act: 'new', name: '새 대화', command: '새대화' }, { act: 'settings', name: '대화 설정', command: '설정' }];
/** 두 입력 칸의 / 목록. 새 대화·대화 설정은 대화에서만, /skill 은 이름에 'skill'이 든 항목보다 먼저. */
export function slashItems(q, skills, { chat = true } = {}) {
  const needle = String(q || '').toLowerCase();
  const hit = (x) => !needle || String(x.command || '').toLowerCase().startsWith(needle) || String(x.name || '').toLowerCase().includes(needle);
  const items = skills.filter(hit).slice(0, 12).map((k) => ({ skill: k, name: k.name, command: k.command, scope: k.scope }));
  if (hit(MANAGE)) {
    if (needle && MANAGE.command.startsWith(needle)) items.unshift(MANAGE);
    else items.push(MANAGE);
  }
  return chat ? items.concat(CHAT_ACTIONS.filter(hit)) : items;
}

/** '/명령 나머지 글' → { skill, text } (명령이 skill 과 맞을 때만) */
export function slashSplit(text, skills) {
  const m = /^\/(\S+)\s+([\s\S]*\S[\s\S]*)$/.exec(String(text || '').trim());
  if (!m) return null;
  const k = (skills || []).find((s) => String(s.command || '').toLowerCase() === m[1].toLowerCase());
  return k ? { skill: k, text: m[2].trim() } : null;
}

/** 기관 서식 학습(기본 제공 b:agency-*)을 이 문서에서 쓸 수 있는가: 기관 서식이 켜졌고 HWPX 이거나 기관 서식을 아는 PPTX */
export const canLearnAgency = (d) => agencyOn() && (!d?.s?.info?.office || (d.s.info?.kind === 'pptx' && !!d.s.pptxAgency) || (d.s.info?.kind === 'docx' && !!d.s.docxAgency));
/** 이 문서에 맞는 skill 인가 — 기관 서식 skill 은 같은 문서 종류만, 기관 서식 기본 제공은 배울 수 있을 때만 */
export const skillFitsDoc = (k, d) => (!k.agency || (k.agency.format || 'hwpx') === (d?.s?.info?.office ? d.s.info.kind : 'hwpx'))
  && (!String(k.id || '').startsWith('b:agency-') || canLearnAgency(d));
/** 입력 칸에서 고를 수 있는 skill — 매크로 묶음(skill 없이 매크로만)은 뺀다(skill 관리·기관 서식 창에만) */
export const pickableSkills = (skills, d) => (skills || []).filter((k) => skillFitsDoc(k, d) && !k.macrosOnly);

/** 요청 창의 skill 칸을 보이는가: 서버가 문서 대화(skill)를 알고(features.chat), 체험(튜토리얼) 문서가 아닐 때 — panels.js chatTabOn 과 같은 조건 */
export const skillPickOn = (d) => state.config?.features?.chat === true && !d?.s?.info?.tutorial && !d?.s?.info?.tutorialOwnAi && !d?.s?.info?.tutorialSession;

/** skill 목록 읽기(GET /api/chat/skills). 옛 서버·대화 꺼짐이면 빈 목록 */
export async function loadSkillList() {
  try { return (await api('/api/chat/skills')).skills || []; } catch { return []; }
}

// ───────── skill 고르기 목록(/ 메뉴·skill 단추) ─────────
// below: 입력 칸 아래로 편다(요청 창 — 창 위쪽이 막혀 있다). 대화 탭은 입력 칸 위로(기본)
export const SkillMenu = {
  props: { items: Array, active: Number, below: Boolean },
  emits: ['pick', 'hover'],
  template: `<div ref="list" class="cs-menu" :class="{ below }" role="listbox">
    <div v-if="!items.length" class="muted cs-empty">맞는 skill 없음</div>
    <button v-for="(it, i) in items" :key="(it.skill?.id || it.act) + i" type="button" role="option" class="cs-item" :class="{ on: i === active }" :aria-selected="i === active"
      @mousemove="$emit('hover', i)" @mousedown.prevent @click="$emit('pick', it)">
      <span class="cs-name" :title="it.name">{{ it.name }}</span><span v-if="it.command" class="cs-cmd" :title="'/' + it.command">/{{ it.command }}</span>
      <span class="cs-scope muted" v-if="it.scope">{{ SCOPE_LABEL[it.scope] }}</span><span class="cs-scope muted" v-else>동작</span>
    </button></div>`,
  setup(props) {
    const list = ref(null);
    watch(() => props.active, () => {
      const el = list.value?.querySelector('.cs-item.on');
      if (el) el.scrollIntoView({ block: 'nearest' });
    }, { flush: 'post' });
    return { SCOPE_LABEL, list };
  },
};

// [hwpx-cowork] 2026-12-03 기관 서식 skill(서버 features.agencySkill 일 때만): 배우기·고쳐 배우기 기본 제공 skill id
export const AGENCY_LEARN = 'b:agency-learn';
const FIND_FORM = '공식 HWP·HWPX 양식이나 작성 사례를 찾아 기관 서식으로 저장해 줘.';
// [hwpx-cowork] 2026-12-15 PPT 문서에서는 공식 PPTX 양식을 찾는다(서버 pptxSceneGuide('learn') 과 같은 뜻)
const FIND_FORM_PPTX = '공식 PPTX 발표 양식이나 템플릿을 찾아 기관 서식으로 저장해 줘.';
// [hwpx-cowork] 2026-12-18 Word 문서에서는 공식 DOCX 양식을 찾는다(서버 docxSceneGuide('learn') 과 같은 뜻)
const FIND_FORM_DOCX = '공식 DOCX(Word) 양식이나 작성 사례를 찾아 기관 서식으로 저장해 줘.';
const AGENCY_RELEARN = 'b:agency-relearn';
// [hwpx-cowork] 2026-12-04 기본 제공 skill 삭제: 빠진 skill 을 부르는 곳(리본 [기관 서식 학습]·고쳐 학습)의 알림 글
export function removedBuiltinNote(x, fallback) {
  if (!x) return fallback;
  const label = `'/${x.command || x.name}'`;
  if (x.removedBy === 'server' && !x.canRestore) return `관리자가 기본 skill ${label}을 삭제했습니다 — 관리자가 skill 관리에서 되살릴 수 있습니다`;
  return `기본 skill ${label}을 삭제했습니다 — skill 관리의 '삭제한 기본 skill'에서 되살릴 수 있습니다`;
}

// 선택한 skill의 예시 요청·학습용 첨부. 파일 업로드는 각 입력 칸의 기존 진행 표시를 사용한다.
export const SkillOptions = {
  props: { ui: Object },
  emits: ['files'],
  template: `<div v-if="ui.prompts.length" class="chat-agency-prompts" data-testid="agency-prompts"><span class="muted">예시 요청</span>
    <button v-for="(p, i) in ui.prompts" :key="i" type="button" class="chip" :title="p.text" @click="ui.setText(p.text)">{{ p.label }}</button></div>
  <div v-if="ui.learning" class="chat-learn" data-testid="agency-learn-row">
    <span v-if="ui.finding" class="muted">찾을 기관과 문서 종류를 적어 주세요.</span>
    <span v-else class="muted" :title="'배울 예시 = 이 문서' + (ui.learnAtts.length ? ' + 첨부 ' + ui.learnAtts.map((a) => a.name).join(', ') : '')">배울 예시: 이 문서{{ ui.learnAtts.length ? ' + 첨부 ' + ui.learnAtts.length + '개' : '' }}</span>
    <span class="spacer"></span>
    <button type="button" class="mini" title="문서함에서 같은 서식의 문서를 골라 함께 배웁니다" @click="ui.pickerOpen = true">문서함에서 더하기</button>
    <label class="mini btnlike" title="같은 서식의 예시 파일을 첨부합니다">파일 더하기<input type="file" :accept="ui.pptx ? '.pptx' : ui.docx ? '.docx' : '.hwpx,.hwp'" multiple hidden @change="$emit('files', $event)"/></label></div>`,
};

/** 문서의 해당 입력 칸에만 선택을 돌려준다. 대화와 AI 작업은 초안·첨부·보내기 경로가 서로 다르다. */
export function useSkillPicker(d, { draft, field, input, selected, enabled = () => true, cfg = ref(null), chatActions = null }) {
  const skills = ref([]);
  const byId = computed(() => new Map(skills.value.map((k) => [k.id, k])));
  const compatible = computed(() => skills.value.filter((k) => skillFitsDoc(k, d)));
  const pickable = computed(() => compatible.value.filter((k) => !k.macrosOnly));
  const draftSkills = computed(() => enabled() ? draft.skills.map((id) => byId.value.get(id)).filter(Boolean) : []);
  const menu = reactive({ open: false, q: '', i: 0 });
  const menuItems = computed(() => slashItems(menu.q, pickable.value, { chat: !!chatActions }));
  const composing = ref(false);
  const dialog = ref(null);
  const removed = ref(null);   // null = 옛 서버, 기본 skill 삭제·복구를 표시하지 않음
  let revision = 0;
  async function loadSkills() {
    if (!enabled()) return;
    ensureChatCss();
    const request = ++revision;
    const [list, missing] = await Promise.all([
      loadSkillList(),
      chatActions || dialog.value ? api('/api/chat/builtins/removed').catch(() => null) : null,
    ]);
    if (request !== revision) return;
    skills.value = list;
    removed.value = missing?.removed || null;
  }
  watch(() => d.s.skillRevision, loadSkills);
  const off = d.on('ws', (msg) => { if (msg?.type === 'chat' && msg.action === 'skills') loadSkills(); });
  onBeforeUnmount(() => off?.());

  function setText(text, selectLength = 0) {
    menu.open = false;
    draft[field] = text;
    nextTick(() => {
      const el = input.value;
      if (!el) return;
      el.focus();
      if (selectLength) el.setSelectionRange(0, selectLength);
      else el.setSelectionRange(el.value.length, el.value.length);
    });
  }
  const dropSkill = (id) => { draft.skills = draft.skills.filter((x) => x !== id); };
  function closeSkills() { dialog.value = null; }
  let key = 0;
  function openSkills({ filter = null, anchor = null, focus = null } = {}) {
    if (menu.open && /^\/(skill)?$/i.test(draft[field])) draft[field] = '';
    menu.open = false;
    dialog.value = { key: ++key, filter, anchor, focus };
    if (!chatActions) api('/api/chat/config').then((v) => { cfg.value = v; }).catch(() => { cfg.value = null; });
    loadSkills();
  }
  function attachSkill(k) {
    closeSkills();
    if (!draft.skills.includes(k.id)) draft.skills.push(k.id);
    if (chatActions && k.mode) draft.mode = k.mode;
  }
  function useSkill(k) {
    attachSkill(k);
    const text = draft[field] || '';
    setText(text.trim() ? text : fillStarter(k.starter, { selected: selected(), title: d.s.info?.title || '' }));
  }
  function pickMenu(it) {
    // 자동완성에서 고를 때만 입력한 명령을 뺀다. 단추로 연 관리 창은 /로 시작하는 원문도 보존한다.
    draft[field] = '';
    menu.open = false;
    if (it.skill) useSkill(it.skill);
    else if (it.act === 'skills') openSkills();
    else chatActions?.[it.act]?.();
  }
  function onSkillInput(e) {
    if (!enabled() || composing.value || e?.isComposing) return;
    const text = input.value?.value ?? '';
    if (/^\/skill[ \t]+$/i.test(text)) { pickMenu(MANAGE); return; }
    const m = /^\/(\S*)$/.exec(text);
    if (!m) { menu.open = false; return; }
    if (!menu.open || menu.q !== m[1]) menu.i = 0;
    menu.q = m[1]; menu.open = true;
  }
  function onSkillKey(e) {
    if (composing.value || e.isComposing || e.keyCode === 229) {
      if (e.key === 'Enter') e.stopPropagation();   // 요청 창의 Ctrl+Enter도 한글 조합 중에는 보내지 않는다
      return true;
    }
    if (!menu.open) return false;
    const n = menuItems.value.length;
    if (e.key === 'ArrowDown') menu.i = n ? (menu.i + 1) % n : 0;
    else if (e.key === 'ArrowUp') menu.i = n ? (menu.i - 1 + n) % n : 0;
    else if ((e.key === 'Enter' || e.key === 'Tab') && n) pickMenu(menuItems.value[Math.min(menu.i, n - 1)]);
    else if (e.key === 'Escape') menu.open = false;
    else return false;
    e.preventDefault(); e.stopPropagation(); return true;
  }

  const canLearn = computed(() => canLearnAgency(d));
  const pptx = computed(() => d.s.info?.kind === 'pptx' && !!d.s.pptxAgency);
  const docx = computed(() => d.s.info?.kind === 'docx' && !!d.s.docxAgency);
  const findForm = () => (pptx.value ? FIND_FORM_PPTX : docx.value ? FIND_FORM_DOCX : FIND_FORM);
  const actions = inject('agencyActions', null);
  const tools = computed(() => ({
    hwpx: !d.s.info?.office && !!actions, canLearn: canLearn.value, readOnly: !!d.s.readOnly,
    automation: actions?.automation || null, writable: () => !!actions?.writable?.(),
  }));
  function builtin(id, fallback) {
    const k = byId.value.get(id);
    if (!k) toast(removedBuiltinNote(removed.value?.find((x) => x.id === id), fallback), { kind: 'error', ms: 7000 });
    return k;
  }
  function startLearn(source) {
    const k = builtin(AGENCY_LEARN, '서식 학습을 쓸 수 없습니다(서버에서 꺼짐)');
    if (!k) return;
    if (source !== 'find') { useSkill(k); return; }
    const before = (draft[field] || '').trim();
    attachSkill(k);
    const subject = before && before !== k.starter?.trim() ? before : '기관명과 문서 종류';
    const form = findForm();
    setText(subject.includes(form) ? subject : subject + ' ' + form, subject === '기관명과 문서 종류' ? subject.length : 0);
  }
  function relearn(k) {
    const rk = builtin(AGENCY_RELEARN, '고쳐 학습을 쓸 수 없습니다(서버가 옛 판)');
    if (!rk) return;
    dropSkill(AGENCY_LEARN);
    attachSkill(rk);
    const region = k.region ? ` ${k.version}판 예시 1의 ${k.region.n}번 영역 「${k.region.name}」(${k.region.from}~${k.region.to})` : '';
    setText(`「${k.name}」 skill${region}에서 고칠 점: `);
  }
  function skillMacro() {
    closeSkills();
    if (tools.value.hwpx && actions?.learnMacro) { actions.learnMacro(); return; }
    const k = builtin('b:agency-macro', '매크로 만들기를 쓸 수 없습니다(서버에서 꺼짐)');
    if (k) useSkill(k);
  }
  const pickerOpen = ref(false);
  async function addDocs(ids) {
    pickerOpen.value = false;
    let n = 0;
    for (const id of ids || []) {
      try {
        const a = await api(`${d.base}/attachments/from-doc`, { method: 'POST', body: { doc: id } });
        if (a?.aid && !draft.attachments.includes(a.aid)) { draft.attachments.push(a.aid); n++; }
      } catch (e) { toastError(e, '문서를 더하지 못했습니다: '); }
    }
    if (n) { await d.refresh?.(['attachments']); toast(`예시 문서 ${n}개를 첨부로 더했습니다`); }
  }
  const skillUi = reactive({
    dialog, cfg, skills: compatible, removed, tools, closeSkills, loadSkills, useSkill, startLearn, relearn, skillMacro,
    docId: d.id, pptx, docx, pickerOpen, addDocs, setText,
    prompts: computed(() => draftSkills.value.flatMap((k) => k.agency?.prompts || []).slice(0, 8)),
    learning: computed(() => canLearn.value && draft.skills.some((id) => id === AGENCY_LEARN || id === AGENCY_RELEARN)),
    finding: computed(() => draft.skills.includes(AGENCY_LEARN) && (draft[field] || '').includes(findForm())),
    learnAtts: computed(() => (d.s.attachments || []).filter((a) => draft.attachments.includes(a.aid) && (pptx.value ? /\.pptx$/i : docx.value ? /\.docx$/i : /\.hwpx?$/i).test(a.name || ''))),
  });
  return { skills, byId, pickable, draftSkills, loadSkills, menu, menuItems, composing, pickMenu, onSkillInput, onSkillKey,
    skillUi, openSkills, closeSkills, useSkill, dropSkill, canLearn, startLearn };
}
