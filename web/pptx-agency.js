import { computed, inject, onMounted, ref, watch } from '/vendor/vue.esm-browser.prod.js';
import { api } from './util.js';
import { MacroThumb } from './agency-structure.js';

// [hwpx-cowork 2026-12-16 사용자 지시 '매크로는 새 장에 들어가든 지금 현재 장에 들어가든 적절하게 설정하여 들어가게'] 넣을 곳(브라우저에 기억)
//  알맞게 = 슬라이드 매크로는 현재 장이 비었으면 그 장에, 아니면 다음 장에 · 요소 매크로는 현재 장에 / 새 장으로 / 현재 장에(슬라이드 매크로 = 현재 장 바꾸기)
const PLACE_KEY = 'hwpx.pptxMacroPlace';
const PLACES = [['auto', '알맞게'], ['after', '새 장으로'], ['current', '현재 장에']];

export const PptxAgency = {
  components: { MacroThumb },
  props: { canEdit: Boolean, chatOn: Boolean, selection: Function, prepare: Function },
  emits: ['applied', 'chat', 'saved'],
  template: `<div class="pptx-agency">
    <label>이 문서의 기관 서식
      <select aria-label="이 문서의 기관 서식" :disabled="busy || !canEdit" :value="assigned" @change="assign($event.target.value)">
        <option value="">없음</option><option v-for="s in skills" :key="s.id" :value="s.id">{{ s.name }}</option>
      </select>
    </label>
    <p class="muted">지정한 서식은 이 PPT의 AI 요청에 함께 전달됩니다.</p>
    <div v-if="skills.some(s => s.macros?.length)" class="pptx-place" role="radiogroup" aria-label="매크로를 넣을 곳">
      <span class="muted">넣을 곳</span>
      <label v-for="[v, t] in PLACES" :key="v" class="pptx-place-opt"><input type="radio" name="pptx-macro-place" :value="v" v-model="place"> {{ t }}</label>
    </div>
    <details v-for="s in ordered" :key="s.id" :open="s.id === assigned || skills.length === 1">
      <summary>{{ s.name }}</summary>
      <button v-if="!s.macrosOnly" class="small" :disabled="busy || !canEdit" @click="run(s)">테마·마스터 적용</button>
      <template v-for="m in s.macros" :key="m.name"><button class="small pptx-macro" :disabled="busy || !canEdit" :title="placeText(m)" @click="run(s, m)">
        <MacroThumb :sid="s.id" :version="s.version" :name="m.name" :w="240"/><span class="pptx-macro-t"><span>{{ m.name }}</span><small>{{ placeText(m) }}</small></span>
      </button><button v-if="m.tableLook" class="small" :disabled="busy || !canEdit" @click="run(s, m, true)">{{ m.name }} · 선택 표에 서식 입히기</button></template>
    </details>
    <details v-if="canEdit"><summary>이 PPT에서 서식 학습</summary>
      <form @submit.prevent="learn"><label>스킬 이름<input v-model.trim="skillName" maxlength="40" required></label>
        <label><span>작성 지침 <small>선택</small></span><textarea v-model="instructions" rows="3" maxlength="18000" placeholder="예: 표지는 제목과 부서명으로 구성합니다."/></label>
        <p class="muted">슬라이드의 글·그림·차트가 예시 사본에 포함됩니다.</p>
        <button class="small primary" :disabled="busy || !skillName">내 스킬로 저장</button>
      </form>
    </details>
    <details v-if="canEdit"><summary>선택한 슬라이드·요소로 매크로 만들기</summary>
      <form @submit.prevent="learnMacro">
        <label>저장할 곳<select v-model="parent"><option value="">새 매크로 묶음</option><option v-for="s in own" :key="s.id" :value="s.id">{{ s.name }}</option></select></label>
        <label v-if="!parent">묶음 이름<input v-model.trim="bundleName" required maxlength="40"></label>
        <label>매크로 이름<input v-model.trim="macroName" required maxlength="80"></label>
        <p class="muted">편집기에서 고른 요소를 저장합니다. 요소 선택을 풀면 현재 슬라이드 전체를 저장합니다.</p>
        <button class="small primary" :disabled="busy || !macroName || (!parent && !bundleName)">매크로 저장</button>
      </form>
    </details>
    <div v-if="chatOn && canEdit" class="pptx-agency-ai">
      <button class="small" :disabled="busy" @click="$emit('chat', 'b:agency-learn')">AI로 기관 서식 학습</button>
      <button class="small" :disabled="busy" @click="$emit('chat', 'b:agency-macro')">AI로 매크로 만들기</button>
    </div>
    <p v-if="error" class="error" role="alert">{{ error }}</p><p v-else-if="busy || note" role="status">{{ busy ? '처리 중…' : note }}</p>
  </div>`,
  setup(props, { emit }) {
    const d = inject('doc'), skills = ref([]), assigned = ref(''), parent = ref('');
    const busy = ref(false), note = ref(''), error = ref('');
    const skillName = ref(''), instructions = ref(''), macroName = ref(''), bundleName = ref('');
    const saved = (() => { try { return localStorage.getItem(PLACE_KEY); } catch { return null; } })();
    const place = ref(PLACES.some(([v]) => v === saved) ? saved : 'auto');
    watch(place, (v) => { try { localStorage.setItem(PLACE_KEY, v); } catch { /* 기억 못 해도 그대로 */ } });
    // 단추 목록(pptxButtons)은 kind 만 싣는다(elements 없음) — kind 가 있으면 그것으로, 없으면 elements 로
    const isSlide = (m) => (m.kind ? m.kind === 'pptx_slide' : !m.elements);
    const placeText = (m) => isSlide(m)
      ? ({ auto: '현재 장이 비었으면 그 장에, 아니면 다음 장에', after: '현재 장 다음에 새 장으로', current: '현재 장을 이 장으로 바꾸기' })[place.value]
      : ({ auto: '현재 장에 요소 넣기', after: '현재 장 다음 새 장에 요소 넣기', current: '현재 장에 요소 넣기' })[place.value];
    // 서버 place: auto·after 그대로, '현재 장에' = 슬라이드 매크로는 replace(현재 장 바꾸기)·요소 매크로는 current
    const placeOf = (m) => (place.value === 'current' ? (isSlide(m) ? 'replace' : 'current') : place.value);
    const own = computed(() => skills.value.filter(s => s.scope === 'personal' && s.mine));
    const ordered = computed(() => [...skills.value].sort((a, b) => Number(b.id === assigned.value) - Number(a.id === assigned.value)));
    async function load() {
      const result = await api(d.base + '/agency-skill');
      skills.value = result.skills; assigned.value = result.skill?.id || '';
    }
    async function action(fn) {
      if (busy.value) return;
      busy.value = true; note.value = ''; error.value = '';
      try { await fn(); } catch (e) { error.value = e.message; } finally { busy.value = false; }
    }
    onMounted(() => action(async () => { await load(); parent.value = own.value.find(s => s.id === assigned.value)?.id || ''; }));
    function assign(sid) { return action(async () => {
      await api(d.base + '/agency-skill', { method: 'PUT', body: { sid: sid || null } });
      assigned.value = sid; parent.value = own.value.find(s => s.id === sid)?.id || '';
      note.value = sid ? '이 문서의 기관 서식을 지정했습니다.' : '기관 서식 지정을 풀었습니다.';
    }); }
    async function save(definition, version) {
      const out = await api(d.base + '/agency-learn', { method: 'POST', body: { definition, baseVersion: version } });
      await load(); parent.value = out.skill.id;
      emit('saved'); note.value = `「${out.skill.name}」 ${out.skill.version}판을 저장했습니다.`;
    }
    function learn() { return action(async () => {
      const version = await props.prepare();
      const prior = own.value.find(s => s.name === skillName.value);
      await save({ ...(prior ? { op: 'skill_update', skill: prior.id, source: 'document' } : { op: 'skill_save', name: skillName.value }), expected_version: prior?.version || 0,
        ...(instructions.value.trim() ? { instructions: instructions.value.trim() } : {}) }, version);
    }); }
    function learnMacro() { return action(async () => {
      const sel = await props.selection(), version = await props.prepare();
      const m = { name: macroName.value, source: 'document', slide: sel.slide, ...(sel.elements?.length ? { elements: sel.elements } : {}) };
      const prior = own.value.find(s => s.id === parent.value);
      await save(prior ? { op: 'skill_update', skill: prior.id, expected_version: prior.version, macros: [m] }
        : { op: 'skill_save', name: bundleName.value, expected_version: 0, macros_only: true, macros: [m] }, version);
      macroName.value = '';
    }); }
    function run(s, m, tableLook = false) {
      // 현재 장 바꾸기는 그 장의 내용을 지운다 — 한 번 묻는다
      if (m && !tableLook && placeOf(m) === 'replace' && !confirm(`현재 장을 「${m.name}」 장으로 바꿉니다. 현재 장의 내용은 지워집니다(되돌리기로 돌릴 수 있습니다). 계속할까요?`)) return;
      return action(async () => {
      const sel = m && await props.selection();
      if (tableLook && sel.elements?.length !== 1) throw new Error('편집기에서 서식을 입힐 표 하나를 선택해 주세요.');
      const target = m && { slide: sel.slide, ...(tableLook ? { el: sel.elements[0] } : { place: placeOf(m) }) }, baseVersion = await props.prepare();
      const out = await api(d.base + '/agency-macro', { method: 'POST', body: { skill: s.id, version: s.version, baseVersion, ...(m ? { name: m.name, target } : {}) } });
      // 같은 자리에 같은 요소가 있어 서버가 대각선으로 옮겼으면(제안 변경 줄의 '옮김') 알림에 함께
      const last = (out?.proposals || []).reduce((a, p) => (!a || p.pid > a.pid ? p : a), null);
      const line = (last?.changes || []).find((c) => c.type === 'agency_macro')?.text || '';
      const moved = !!m && /옮김/.test(line);
      const where = /(\d+)번째 장을 바꿈/.exec(line)?.[1] ? ` ${/(\d+)번째 장을 바꿈/.exec(line)[1]}번째 장을 바꿨습니다.` : /(\d+)번째 장으로/.exec(line) ? ` ${/(\d+)번째 장으로/.exec(line)[1]}번째 장으로 넣었습니다.` : /새 장\((\d+)번째\)/.exec(line) ? ` 새 장(${/새 장\((\d+)번째\)/.exec(line)[1]}번째)에 넣었습니다.` : '';
      emit('applied', out); note.value = m ? `「${m.name}」 매크로를 적용했습니다.${where}${moved ? ' 같은 자리에 같은 요소가 있어 조금 옮겨 놓았습니다.' : ''}` : 'PPT에 기관 테마와 마스터를 적용했습니다.';
    }); }
    return { skills, assigned, own, ordered, parent, busy, note, error, skillName, instructions, macroName, bundleName, assign, learn, learnMacro, run, PLACES, place, placeText };
  },
};
