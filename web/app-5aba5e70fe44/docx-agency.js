import { computed, inject, onMounted, ref, watch } from '/vendor/vue.esm-browser.prod.js';
import { api } from './util.js';

// [hwpx-cowork 2026-12-18 사용자 지시 '워드도 hwpx 처럼, 기관서식기능도 동일하게'] Word 편집기의 [기관 서식] 탭 — PPT 탭(pptx-agency.js)과 같은 일:
// 이 문서에 기관 서식 지정 · 스타일·용지·머리말 적용(applyTemplate) · 매크로(예시 블록 범위) 넣기 · 이 문서로 학습 · 고른 블록으로 매크로 만들기.
// 서버는 같은 경로(/api/office/:id/agency-skill · agency-learn · agency-macro — server/routes/office.js)를 문서 종류로 가른다.
// 넣을 곳(브라우저에 기억): 문서 끝 · 고른 곳 뒤(편집기에서 고른 블록 — 캐럿만 있어도 그 블록)
const PLACE_KEY = 'hwpx.docxMacroPlace';
const PLACES = [['end', '문서 끝에'], ['after', '고른 곳 뒤에']];

export const DocxAgency = {
  props: { canEdit: Boolean, chatOn: Boolean, selection: Function, prepare: Function },
  emits: ['applied', 'chat', 'saved'],
  template: `<div class="pptx-agency docx-agency" data-testid="docx-agency">
    <label>이 문서의 기관 서식
      <select aria-label="이 문서의 기관 서식" :disabled="busy || !canEdit" :value="assigned" @change="assign($event.target.value)">
        <option value="">없음</option><option v-for="s in skills" :key="s.id" :value="s.id">{{ s.name }}</option>
      </select>
    </label>
    <p class="muted">지정한 서식은 이 Word 문서의 AI 요청에 함께 전달됩니다.</p>
    <div v-if="skills.some(s => s.macros?.length)" class="pptx-place" role="radiogroup" aria-label="매크로를 넣을 곳">
      <span class="muted">넣을 곳</span>
      <label v-for="[v, t] in PLACES" :key="v" class="pptx-place-opt"><input type="radio" name="docx-macro-place" :value="v" v-model="place"> {{ t }}</label>
    </div>
    <details v-for="s in ordered" :key="s.id" :open="s.id === assigned || skills.length === 1">
      <summary>{{ s.name }}</summary>
      <button v-if="!s.macrosOnly" class="small" :disabled="busy || !canEdit" title="예시의 스타일·용지·여백·머리말·꼬리말을 이 문서에 들입니다(같은 이름의 다른 스타일은 「이름_이전」으로 남깁니다)" @click="run(s)">스타일·용지 적용</button>
      <button v-for="m in s.macros" :key="m.name" class="small docx-macro" :disabled="busy || !canEdit" :title="placeText" @click="run(s, m)">
        <span>{{ m.name }}</span><small class="muted"> · {{ placeText }}</small>
      </button>
    </details>
    <details v-if="canEdit"><summary>이 문서에서 서식 학습</summary>
      <form @submit.prevent="learn"><label>스킬 이름<input v-model.trim="skillName" maxlength="40" required></label>
        <label><span>작성 지침 <small>선택</small></span><textarea v-model="instructions" rows="3" maxlength="18000" placeholder="예: 제목은 장 번호와 함께, 본문은 개조식으로 씁니다."/></label>
        <p class="muted">문서의 글·표·그림이 예시 사본에 포함됩니다(이름·연락처 같은 개인정보는 가립니다).</p>
        <button class="small primary" :disabled="busy || !skillName">내 스킬로 저장</button>
      </form>
    </details>
    <details v-if="canEdit"><summary>고른 블록으로 매크로 만들기</summary>
      <form @submit.prevent="learnMacro">
        <label>저장할 곳<select v-model="parent"><option value="">새 매크로 묶음</option><option v-for="s in own" :key="s.id" :value="s.id">{{ s.name }}</option></select></label>
        <label v-if="!parent">묶음 이름<input v-model.trim="bundleName" required maxlength="40"></label>
        <label>매크로 이름<input v-model.trim="macroName" required maxlength="80"></label>
        <p class="muted">편집기에서 고른 문단·표(블록)를 저장합니다. 캐럿만 두면 그 블록 하나를 저장합니다.</p>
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
    const place = ref(PLACES.some(([v]) => v === saved) ? saved : 'end');
    watch(place, (v) => { try { localStorage.setItem(PLACE_KEY, v); } catch { /* 기억 못 해도 그대로 */ } });
    const placeText = computed(() => (place.value === 'after' ? '편집기에서 고른 곳 뒤에 넣기' : '문서 끝에 넣기'));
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
    // 같은 이름의 내 스킬이 있으면 그 스킬의 새 판(이 화면에서 사람이 이름을 골라 적은 것 — 명시)
    function learn() { return action(async () => {
      const version = await props.prepare();
      const prior = own.value.find(s => s.name === skillName.value);
      await save({ ...(prior ? { op: 'skill_update', skill: prior.id, source: 'document' } : { op: 'skill_save', name: skillName.value }), expected_version: prior?.version || 0,
        ...(instructions.value.trim() ? { instructions: instructions.value.trim() } : {}) }, version);
    }); }
    function learnMacro() { return action(async () => {
      const sel = await props.selection(), version = await props.prepare();
      const [a, b] = sel.blocks;
      const m = { name: macroName.value, source: 'document', from: `b${a}`, ...(b !== a ? { to: `b${b}` } : {}) };
      const prior = own.value.find(s => s.id === parent.value);
      await save(prior ? { op: 'skill_update', skill: prior.id, expected_version: prior.version, macros: [m] }
        : { op: 'skill_save', name: bundleName.value, expected_version: 0, macros_only: true, macros: [m] }, version);
      macroName.value = '';
    }); }
    function run(s, m) { return action(async () => {
      let target;
      if (m && place.value === 'after') { const sel = await props.selection(); target = { after: sel.blocks[1] }; }
      const baseVersion = await props.prepare();
      const out = await api(d.base + '/agency-macro', { method: 'POST', body: { skill: s.id, version: s.version, baseVersion, ...(m ? { name: m.name, target: target || { after: 'end' } } : {}) } });
      const last = (out?.proposals || []).reduce((a, p) => (!a || p.pid > a.pid ? p : a), null);
      const line = (last?.changes || []).find((c) => c.type === 'agency_macro' || c.type === 'applyTemplate')?.text || '';
      emit('applied', out);
      note.value = m ? `「${m.name}」 매크로를 넣었습니다.${/미채움 예시 글/.test(line) ? ' 예시 글이 그대로 남은 곳이 있습니다 — 새 내용으로 바꿔 주세요.' : ''}` : 'Word 문서에 기관 서식의 스타일·용지·머리말을 적용했습니다.';
    }); }
    return { skills, assigned, own, ordered, parent, busy, note, error, skillName, instructions, macroName, bundleName, assign, learn, learnMacro, run, PLACES, place, placeText };
  },
};
