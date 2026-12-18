import { ref, reactive, computed, onMounted, onBeforeUnmount } from '/vendor/vue.esm-browser.prod.js';
import { api, state, toast, toastError } from './util.js';
import { saveTour, clearTour } from './tutorial.js';
import { TutorialEditor } from './tutorial-editor.js';
import { TUTORIAL_MODULES } from './tutorial-definition.js';

export const TutorialMenu = {
  components: { TutorialEditor },
  template: `<main class="tutorial-menu" data-testid="tutorial-menu">
    <div class="row"><a class="btnlike" href="#/">← 문서함</a><h1>튜토리얼</h1><span class="spacer"></span><a v-if="data.teaser" class="btnlike" href="/teaser/?intro=1&amp;return=tutorial" data-testid="tutorial-teaser">소개 영상</a><button v-if="canEdit && !showEditor" @click="showEditor = true" data-testid="tutorial-edit-definition">구성 편집</button></div>
    <TutorialEditor v-if="canEdit && showEditor" @saved="load" @close="showEditor = false"/>
    <p>새 임시 문서에서 연습합니다. <b>완료하고 문서함에 저장</b>을 누르면 연습한 문서만 내 문서함에 저장됩니다.</p>
    <p class="muted">모듈이 여러 개인 튜토리얼은 필요한 모듈만 골라 가볍게 시작할 수 있습니다. 처음부터 시작하면 새 연습 문서가 열립니다.</p>
    <p v-if="error" role="alert">{{ error }} <button @click="load">다시 읽기</button></p>
    <p v-else-if="!loaded">튜토리얼을 읽는 중…</p>
    <p v-else-if="!data.enabled">현재 튜토리얼을 사용할 수 없습니다.</p>
    <p v-else-if="!data.items?.length">튜토리얼을 준비 중입니다. 잠시 후 다시 열어 주세요.</p>
    <div class="tutorial-grid"><article v-for="item in data.items" :key="item.id" class="tutorial-card" :data-tutorial="item.id">
      <h2><span class="tutorial-number">{{ item.number }}</span>{{ item.title }}</h2><p>{{ item.description }}</p>
      <div v-if="item.modules?.length > 1" class="tutorial-module-picker">
        <div class="tutorial-module-picker-head">
          <span>실습 모듈 선택 ({{ selectedCount(item) }} / {{ item.modules.length }})</span>
          <button v-if="selectedCount(item) < item.modules.length" type="button" class="small" @click="selectAllModules(item)">전체 선택</button>
        </div>
        <ul class="tutorial-module-checks">
          <li v-for="module in item.modules" :key="module.key">
            <label :class="{ unchecked: !isSelected(item, module.key) }">
              <input type="checkbox" :checked="isSelected(item, module.key)" :disabled="isSelected(item, module.key) && selectedCount(item) <= 1" @change="toggleModule(item, module.key, $event.target.checked)">
              <span>{{ module.title || moduleTitle(module.moduleId) }}</span>
            </label>
          </li>
        </ul>
      </div>
      <p class="muted">{{ item.guided ? '안내를 따라하여 진행' : '관리자 참고 문서 · 실습 없음' }}</p>
      <button class="primary" :disabled="!!busy" @click="start(item)">{{ busy===item.id ? '준비 중…' : item.reference ? '참고 문서 열기' : (item.modules?.length > 1 && selectedCount(item) < item.modules.length ? '선택한 모듈로 시작' : '처음부터 시작') }}</button>
    </article></div>
    <section v-if="data.sessions?.length" class="tutorial-sessions"><h2>진행 중인 튜토리얼</h2>
      <div v-for="session in data.sessions" :key="session.docId" class="tutorial-session" :data-session="session.docId">
        <span>{{ session.title }}</span><span class="spacer"></span>
        <button :disabled="!!busy" @click="resume(session)">이어하기</button>
        <button :disabled="!!busy" @click="discard(session)">연습 문서 버리기</button>
      </div>
    </section>
  </main>`,
  setup() {
    const showEditor = ref(false); const canEdit = computed(() => state.me?.role === 'admin');
    const moduleTitle = id => TUTORIAL_MODULES.find(item => item.id === id)?.title || id;
    const data = ref({}); const busy = ref(''); const loaded = ref(false); const error = ref('');
    const picked = reactive({});
    let active = true;
    onBeforeUnmount(() => { active = false; });
    const selectedKeys = item => picked[item.id] || (item.modules || []).map(m => m.key);
    const isSelected = (item, key) => selectedKeys(item).includes(key);
    const selectedCount = item => selectedKeys(item).length;
    function toggleModule(item, key, checked) {
      const all = (item.modules || []).map(m => m.key);
      const cur = new Set(selectedKeys(item));
      if (checked) cur.add(key);
      else if (cur.size > 1) cur.delete(key);
      picked[item.id] = all.filter(k => cur.has(k));
    }
    function selectAllModules(item) { picked[item.id] = (item.modules || []).map(m => m.key); }
    async function load() {
      error.value = '';
      const visitor = state.me?.name; const token = state.token;
      try {
        const result = await api('/api/tutorial');
        if (!active || state.me?.name !== visitor || state.token !== token) return;
        data.value = result; loaded.value = true;
        for (const item of result.items || []) {
          if (item.modules?.length > 1) {
            const valid = new Set(item.modules.map(m => m.key));
            const prev = (picked[item.id] || []).filter(k => valid.has(k));
            picked[item.id] = prev.length ? prev : item.modules.map(m => m.key);
          }
        }
      }
      catch (e) { error.value = `튜토리얼을 읽지 못했습니다: ${e.message}`; }
    }
    async function start(item) {
      if (busy.value) return;
      busy.value = item.id;
      try {
        const allKeys = (item.modules || []).map(m => m.key);
        const chosen = item.modules?.length > 1 ? selectedKeys(item) : allKeys;
        const body = { tutorialId: item.id, ...(chosen.length && chosen.length < allKeys.length ? { moduleKeys: chosen } : {}) };
        const r = await api('/api/tutorial/start', { method: 'POST', body });
        saveTour(r.guided ? { docId: r.docId, i: 0 } : null);
        location.hash = `#/doc/${r.docId}`;
      } catch (e) { toastError(e, '튜토리얼을 시작하지 못했습니다: '); }
      finally { busy.value = ''; }
    }
    function resume(session) {
      state.tutorialResumeDocId = session.docId;
      location.hash = `#/doc/${session.docId}`;
    }
    async function discard(session) {
      if (busy.value) return;
      busy.value = session.docId;
      try {
        await api(`/api/tutorial/${session.docId}`, { method: 'DELETE' });
        clearTour(session.docId);
        toast('연습 문서를 버렸습니다'); await load();
      } catch (e) { toastError(e); }
      finally { busy.value = ''; }
    }
    onMounted(load);
    return { data, busy, loaded, error, load, start, resume, discard, canEdit, showEditor, moduleTitle, isSelected, selectedCount, toggleModule, selectAllModules };
  },
};
