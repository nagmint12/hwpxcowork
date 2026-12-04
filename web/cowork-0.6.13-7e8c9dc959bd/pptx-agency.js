import { computed, inject, onMounted, ref } from '/vendor/vue.esm-browser.prod.js';
import { api } from './util.js';

export const PptxAgency = {
  props: { canEdit: Boolean, chatOn: Boolean, selection: Function, prepare: Function },
  emits: ['applied', 'chat', 'saved'],
  template: `<div class="pptx-agency">
    <label>이 문서의 기관 서식
      <select aria-label="이 문서의 기관 서식" :disabled="busy || !canEdit" :value="assigned" @change="assign($event.target.value)">
        <option value="">없음</option><option v-for="s in skills" :key="s.id" :value="s.id">{{ s.name }}</option>
      </select>
    </label>
    <p class="muted">지정한 서식은 이 PPT의 AI 요청에 함께 전달됩니다.</p>
    <details v-for="s in ordered" :key="s.id" :open="s.id === assigned || skills.length === 1">
      <summary>{{ s.name }}</summary>
      <button v-if="!s.macrosOnly" class="small" :disabled="busy || !canEdit" @click="run(s)">테마·마스터 적용</button>
      <template v-for="m in s.macros" :key="m.name"><button class="small pptx-macro" :disabled="busy || !canEdit" @click="run(s, m)">
        <span>{{ m.name }}</span><small>{{ m.kind === 'pptx_slide' ? '현재 장 다음에 넣기' : '현재 장에 요소 넣기' }}</small>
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
    function run(s, m, tableLook = false) { return action(async () => {
      const sel = m && await props.selection();
      if (tableLook && sel.elements?.length !== 1) throw new Error('편집기에서 서식을 입힐 표 하나를 선택해 주세요.');
      const target = m && { slide: sel.slide, ...(tableLook ? { el: sel.elements[0] } : {}) }, baseVersion = await props.prepare();
      const out = await api(d.base + '/agency-macro', { method: 'POST', body: { skill: s.id, version: s.version, baseVersion, ...(m ? { name: m.name, target } : {}) } });
      // 같은 자리에 같은 요소가 있어 서버가 대각선으로 옮겼으면(제안 변경 줄의 '옮김') 알림에 함께
      const last = (out?.proposals || []).reduce((a, p) => (!a || p.pid > a.pid ? p : a), null);
      const moved = !!m && (last?.changes || []).some((c) => c.type === 'agency_macro' && /옮김/.test(c.text || ''));
      emit('applied', out); note.value = m ? `「${m.name}」 매크로를 적용했습니다.${moved ? ' 같은 자리에 같은 요소가 있어 조금 옮겨 놓았습니다.' : ''}` : 'PPT에 기관 테마와 마스터를 적용했습니다.';
    }); }
    return { skills, assigned, own, ordered, parent, busy, note, error, skillName, instructions, macroName, bundleName, assign, learn, learnMacro, run };
  },
};
