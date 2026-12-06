// [hwpx-cowork] 2026-12-04 기관 서식 패널(위쪽 막대 [기관 서식]·리본 [AI] → [기관 서식 학습]) — 서버 features.agencySkill 일 때만 보인다.
// 위: 이 문서의 기관 서식(GET/PUT /api/docs/:id/agency-skill) · 가운데: skill 마다 뼈대 넣기·표 꼴 입히기·예전 매크로 · 아래: 학습·매크로 만들기.
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from '/vendor/vue.esm-browser.prod.js';
import { api, toast } from './util.js';
import { runAgencyMacro, selectedBodyTable, applyTableLook } from '../agency-macro-editor.js';

const labels = {
  table: '빈 표 삽입', toc: '예시 차례 삽입', fit_table: '표 열 너비 조정', picture_width: '그림 너비 조정',
  page_setup: '용지·여백', page_number: '쪽 번호',
};
export const PAGE_KINDS = ['page_setup', 'page_number'];
export const usable = (k) => k.agency?.format !== 'pptx' && !!(k.agency || k.macrosOnly);

// [hwpx-cowork] 2026-12-04 이 문서의 기관 서식이 바뀌었음을 패널·문서 옵션·리본(app.js)이 서로 알린다 — detail { doc, skill|null }
export const AGENCY_ASSIGNED_EVENT = 'hwpx-agency-assigned';
export function announceAgencyAssigned(doc, skill) {
  try { window.dispatchEvent(new CustomEvent(AGENCY_ASSIGNED_EVENT, { detail: { doc, skill: skill || null } })); } catch { /* 무시 */ }
}

// 패널과 리본 매크로 단추가 함께 쓰는 실행 중 표시(한 번에 하나)
export const macroBusy = ref(false);

/**
 * [hwpx-cowork] 2026-12-04 기관 서식 매크로 하나 실행 — 패널 단추와 리본 단추가 같은 길(같은 오류·알림·되돌리기 한 번).
 * k = { id, version }, m = 매크로({ name, kind, page?, lead? }), index = skill 안 차례.
 * getAutomation() = 편집기 automation, stillWritable() = 지금도 고칠 수 있나. 끝내 넣었으면 true, 취소됐으면 false, 실패는 throw.
 */
export async function runSkillMacro(k, m, index, { getAutomation, stillWritable, signal }) {
  const automation = getAutomation();
  if (!automation) throw new Error('편집기가 아직 준비되지 않았습니다.');
  const url = '/api/chat/skills/' + encodeURIComponent(k.id) + '/macros/' + index + '?version=' + k.version;
  let changed; let created = false;
  // [hwpx-cowork] 2026-12-04 표 단추(kind 'table' + source — 사용자 지시): 커서가 본문 표에 있으면 꼴 입히기, 표 밖이면 그 표를 만든다(적용할 대상이 없으면 생성)
  const tableButton = m.kind === 'table' && !!m.source;
  const spot = tableButton ? selectedBodyTable(automation, { optional: true }) : null;
  if (tableButton && !spot.target && !spot.inTable) {
    const data = await api(url + '&create=1', { signal });
    if (!(data instanceof ArrayBuffer)) throw new Error('표 조각을 받지 못했습니다.');
    if (signal?.aborted || !stillWritable() || getAutomation() !== automation) return false;
    changed = runAgencyMacro(automation, m.insert === 'skeleton' ? 'skeleton' : 'table', new Uint8Array(data), m.page, { lead: m.lead });
    created = true;
  } else if (m.kind === 'table_look' || tableButton) {
    // 표를 먼저 확인한다(서버에 문서를 보내기 전에) — 없으면 바로 안내
    const target = spot?.target || selectedBodyTable(automation);
    const data = await api(url.replace('?', '/apply?') + '&table=' + encodeURIComponent(target.key), { method: 'POST', raw: true, body: target.bytes, signal });
    if (!(data instanceof ArrayBuffer)) throw new Error('표 꼴 조각을 받지 못했습니다.');
    const bytes = new Uint8Array(data);
    if (signal?.aborted || !stillWritable() || getAutomation() !== automation) return false;
    changed = applyTableLook(automation, target, bytes);
  } else {
    const data = await api(url, { signal });
    if (signal?.aborted || !stillWritable() || getAutomation() !== automation) return false;
    const payload = data instanceof ArrayBuffer ? new Uint8Array(data) : data;
    changed = runAgencyMacro(automation, m.kind, payload, m.page, { lead: m.lead });
  }
  toast(changed ? m.name + (created ? ' — 표를 만들었습니다.' : m.kind === 'table_look' || tableButton ? ' — 표 꼴을 입혔습니다.' : PAGE_KINDS.includes(m.kind) ? ' — 맞췄습니다.' : ' — 넣었습니다.') : (PAGE_KINDS.includes(m.kind) ? '이미 같은 값입니다.' : '이미 요청한 서식입니다.'));
  return true;
}

// 이 문서의 기관 서식 고르기(패널·문서 옵션이 함께 쓴다). 고르는 즉시 저장한다.
export const AgencySkillSelect = {
  props: { compact: Boolean, skillsList: { type: Array, default: null } },
  emits: ['changed'],
  template: `<div class="agency-assign" data-testid="agency-assign" v-if="available">
    <label :for="selId" class="agency-assign-label">이 문서의 기관 서식</label>
    <select :id="selId" data-testid="agency-assign-select" :disabled="!canAssign || saving || loading" :value="current" @change="assign($event.target.value)">
      <option value="">없음</option>
      <option v-for="k in choices" :key="k.id" :value="k.id">{{ k.name }}{{ k.macrosOnly ? ' (매크로 묶음)' : '' }}</option>
    </select>
    <p class="agency-assign-help">지정한 기관 서식은 이 문서의 AI 요청이 따릅니다.{{ canAssign ? (compact ? ' 고르는 즉시 저장합니다.' : '') : ' 문서를 고칠 수 있는 사람만 바꿀 수 있습니다.' }}</p>
    <label v-if="assigned && assigned.sentences" class="agency-sentences-toggle" data-testid="agency-sentences-toggle">
      <input type="checkbox" :checked="assigned.sentences.on" :disabled="!canAssign || saving || loading" @change="toggleSentences($event.target.checked)">
      <span>문장 본보기도 함께 보내기 <small>(역할 {{ assigned.sentences.roles }}개 · 끄면 서식만 따릅니다)</small></span>
    </label>
    <p v-if="error" class="agency-macro-message" role="alert">{{ error }}</p>
  </div>`,
  setup(props, { emit }) {
    const d = inject('doc');
    const skills = ref(Array.isArray(props.skillsList) ? props.skillsList : []), assigned = ref(null), loading = ref(true), saving = ref(false), error = ref(''), available = ref(true);
    if (props.skillsList !== null) watch(() => props.skillsList, (v) => { if (Array.isArray(v)) skills.value = v; });
    const selId = 'agency-assign-' + d.s.id + (props.compact ? '-opt' : '');
    const canAssign = computed(() => !!d.s.canEdit && !d.s.readOnly);
    const current = computed(() => assigned.value?.id || '');
    const choices = computed(() => {
      const list = skills.value.filter(usable);
      if (assigned.value && !list.some(k => k.id === assigned.value.id)) list.unshift(assigned.value);
      return list;
    });
    const requests = new AbortController();
    // 다른 곳(리본·패널·문서 옵션)에서 바꾸면 따라간다
    const onAssigned = (e) => {
      if (e.detail?.doc !== d.s.id) return;
      assigned.value = e.detail.skill || null;
      emit('changed', assigned.value);
    };
    onMounted(async () => {
      window.addEventListener(AGENCY_ASSIGNED_EVENT, onAssigned);
      try {
        // [hwpx-cowork] 2026-12-05 부모(AgencyMacroMenu)가 skills 를 함께 넘기면 중복 /api/chat/skills 호출을 생략한다
        const [a, b] = await Promise.all([
          api(d.base + '/agency-skill', { signal: requests.signal }),
          props.skillsList !== null ? Promise.resolve(null) : api('/api/chat/skills', { signal: requests.signal }),
        ]);
        assigned.value = a?.skill || null;
        if (b) skills.value = b.skills || [];
        emit('changed', assigned.value);
      } catch (e) { if (!requests.signal.aborted) available.value = false; }
      finally { loading.value = false; }
    });
    onBeforeUnmount(() => { requests.abort(); window.removeEventListener(AGENCY_ASSIGNED_EVENT, onAssigned); });
    async function assign(sid) {
      if (!canAssign.value || saving.value) return;
      saving.value = true; error.value = '';
      const before = assigned.value;
      try {
        const r = await api(d.base + '/agency-skill', { method: 'PUT', body: { sid: sid || null }, signal: requests.signal });
        assigned.value = r?.skill || (sid ? skills.value.find(k => k.id === sid) || null : null);
        toast(assigned.value ? '이 문서의 기관 서식: ' + assigned.value.name : '이 문서의 기관 서식 지정을 풀었습니다');
        emit('changed', assigned.value);
        announceAgencyAssigned(d.s.id, assigned.value);
      } catch (e) { if (!requests.signal.aborted) { assigned.value = before; error.value = e.message; } }
      finally { saving.value = false; }
    }
    // [hwpx-cowork] 2026-12-06 문장 본보기 켬/끔 — 지정은 그대로(sid 없이 sentences 만 보낸다)
    async function toggleSentences(on) {
      if (!canAssign.value || saving.value || !assigned.value) return;
      saving.value = true; error.value = '';
      const before = assigned.value;
      try {
        const r = await api(d.base + '/agency-skill', { method: 'PUT', body: { sentences: !!on }, signal: requests.signal });
        assigned.value = r?.skill || before;
        toast(on ? '문장 본보기를 함께 보냅니다' : '문장 본보기를 보내지 않습니다(서식만 따름)');
        emit('changed', assigned.value);
        announceAgencyAssigned(d.s.id, assigned.value);
      } catch (e) { if (!requests.signal.aborted) { assigned.value = { ...before }; error.value = e.message; } }
      finally { saving.value = false; }
    }
    return { selId, skills, assigned, current, choices, loading, saving, error, available, canAssign, assign, toggleSentences };
  },
};

export const AgencyMacroMenu = {
  components: { AgencySkillSelect },
  props: { automation: Function, writable: Boolean },
  emits: ['learn', 'learn-skill', 'applied'],
  template: '<h2 id="agency-macro-title">기관 서식</h2>' +
    '<AgencySkillSelect :skills-list="skills" @changed="k => assignedId = k?.id || null"/>' +
    '<p v-if="error" class="agency-macro-message" role="alert" data-testid="agency-macro-error">{{ error }}</p>' +
    '<p v-if="loading" class="agency-macro-message" role="status">기관 서식을 불러오는 중…</p>' +
    '<p v-else-if="!ordered.length && !error" class="agency-macro-message">넣을 서식이 없습니다. 예시 문서로 기관 서식을 학습하거나 AI에 매크로를 요청하세요.</p>' +
    '<details v-for="k in ordered" :key="k.id" class="office-popover-group agency-macro-group" :data-skill="k.id" :open="k.id === assignedId || ordered.length === 1">' +
    '<summary><span class="agency-skill-name">{{ k.name }}</span><small v-if="k.id === assignedId" class="agency-assigned-mark">이 문서</small></summary>' +
    '<template v-if="part(k,\'skeleton\').length"><h3>뼈대 넣기</h3>' +
    '<button v-for="m in part(k,\'skeleton\')" :key="\'s\'+m.i" type="button" data-kind="skeleton" :disabled="busy || !writable" @click="run(k,m)">' +
    '<span>{{ m.name }}</span><small v-if="m.use">{{ m.use }}</small><small v-if="m.lead" class="agency-lead">문서 맨 앞에 넣는 뼈대입니다</small></button></template>' +
    '<template v-if="part(k,\'table\').length"><h3>표</h3>' +
    '<button v-for="m in part(k,\'table\')" :key="\'b\'+m.i" type="button" data-kind="table" :disabled="busy || !writable" @click="run(k,m)">' +
    '<span>{{ m.name }}</span><small>표 안에서 누르면 꼴 입히기 · 표 밖에서 누르면 새 표</small><small v-if="m.lead" class="agency-lead">문서 맨 앞에 넣는 뼈대입니다</small></button></template>' +
    '<template v-if="part(k,\'table_look\').length"><h3>표 꼴 입히기</h3>' +
    '<button v-for="m in part(k,\'table_look\')" :key="\'t\'+m.i" type="button" data-kind="table_look" :disabled="busy || !writable" @click="run(k,m)">' +
    '<span>{{ m.name }}</span><small>본문 표를 선택한 뒤 누르세요</small></button></template>' +
    '<template v-if="part(k,\'page\').length"><h3>용지·쪽 번호</h3>' +
    '<button v-for="m in part(k,\'page\')" :key="\'p\'+m.i" type="button" :data-kind="m.kind" :disabled="busy || !writable" @click="run(k,m)">' +
    '<span>{{ m.name }}</span><small>{{ m.label || labels[m.kind] }}</small><small>커서가 있는 구역에 넣습니다</small></button></template>' +
    '<template v-if="part(k,\'legacy\').length"><h3>매크로</h3>' +
    '<button v-for="m in part(k,\'legacy\')" :key="\'m\'+m.i" type="button" :data-kind="m.kind" :disabled="busy || !writable" @click="run(k,m)">' +
    '<span>{{ m.name }}</span><small>{{ labels[m.kind] }}</small></button></template>' +
    '</details>' +
    '<div class="office-popover-group agency-macro-foot">' +
    '<button type="button" data-testid="agency-learn-open" :disabled="busy" @click="$emit(\'learn-skill\')">예시로 기관 서식 학습…</button>' +
    '<button type="button" data-testid="agency-macro-learn" :disabled="busy" @click="$emit(\'learn\')">AI로 매크로 만들기…</button></div>',
  setup(props, { emit }) {
    const skills = ref([]), error = ref(''), busy = macroBusy, loading = ref(true), assignedId = ref(null);
    const requests = new AbortController();
    const ordered = computed(() => {
      const list = skills.value.filter(k => k.agency?.format !== 'pptx' && k.macros?.length);
      const i = list.findIndex(k => k.id === assignedId.value);
      if (i > 0) list.unshift(...list.splice(i, 1));
      return list;
    });
    const part = (k, kind) => k.macros.map((m, i) => ({ ...m, i }))
      .filter(m => kind === 'legacy' ? !['skeleton', 'table_look', ...PAGE_KINDS].includes(m.kind) && !(m.kind === 'table' && m.source) : kind === 'page' ? PAGE_KINDS.includes(m.kind) : kind === 'table' ? m.kind === 'table' && !!m.source : m.kind === kind);
    onMounted(async () => {
      try {
        const { skills: list } = await api('/api/chat/skills', { signal: requests.signal });
        skills.value = list;
      } catch (e) { if (!requests.signal.aborted) error.value = e.message; }
      finally { loading.value = false; }
    });
    onBeforeUnmount(() => requests.abort());
    async function run(k, m) {
      if (busy.value || !props.writable) return;
      busy.value = true; error.value = '';
      try {
        const done = await runSkillMacro(k, m, m.i, { getAutomation: props.automation, stillWritable: () => props.writable, signal: requests.signal });
        if (done) emit('applied');
      } catch (e) {
        if (!requests.signal.aborted) { error.value = e.message; toast(e.message, { kind: 'error', ms: 6000 }); }
      } finally { busy.value = false; }
    }
    return { skills, ordered, assignedId, part, loading, error, busy, labels, run };
  },
};

