// 관리자 설정의 '기관 서식 모음' 탭(2026-12-10 — 서식 색인, server/format-index.js · /api/admin/formats).
// 관리자가 한 번 배워 공용으로 올린 기관 서식 skill 과 그 서식의 원천 주소를 이름(+ 다른 이름)으로 묶어 둔다.
// 요청 지시에 이 이름이 보이면 AI 가 받는 요청 내용에 그 skill·주소가 실린다(웹 검색·학습 없이 바로 지정).
// 기관 서식 기능이 켜진 서버(/api/config features.formatIndex)에서만 탭이 보인다. 꾸밈은 /admin-formats.css(이 탭 안에서만).
import { ref, computed, onMounted } from '/vendor/vue.esm-browser.prod.js';
import { api } from './util.js';

const CSS_HREF = '/admin-formats.css?v=20261210';
function ensureCss() {
  if (typeof document === 'undefined' || document.querySelector('link[data-admin-formats-css]')) return;
  const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = CSS_HREF; l.dataset.adminFormatsCss = '1';
  document.head.appendChild(l);
}
const changedMessage = '다른 곳에서 기관 서식 모음이 바뀌었습니다. 최신 상태를 다시 읽었습니다. 확인한 뒤 다시 저장하세요.';
const blank = () => ({ id: null, name: '', aliases: '', skill: '', url: '', note: '' });

export const AdminFormatsPanel = {
  template: `<section class="admin-tabpanel admin-formats" data-testid="admin-formats" aria-labelledby="admin-formats-title">
    <h2 id="admin-formats-title" class="admin-subtitle">기관 서식 모음</h2>
    <p class="muted">한 번 배워 둔 기관 서식(공용 skill)과 원천 양식 주소를 이름으로 묶어 둡니다. AI 요청의 지시에 이 이름이 들어 있으면 AI 가 웹에서 양식을 찾거나 다시 배우지 않고 이 skill 로 바로 고칩니다. 양식 파일은 서버에 두지 않고 주소만 둡니다.</p>
    <p v-if="loading" class="admin-message" role="status">기관 서식 모음을 읽는 중입니다…</p>
    <template v-else-if="data">
      <div class="afm-list" data-testid="admin-formats-list">
        <p v-if="!data.formats.length" class="muted afm-empty" data-testid="admin-formats-empty">아직 묶어 둔 서식이 없습니다. 아래에서 더하세요.</p>
        <article v-for="f in data.formats" :key="f.id" class="afm-item" :class="{ editing: form.id === f.id }" :data-testid="'admin-format-' + f.id">
          <div class="afm-head"><b class="afm-name">{{ f.name }}</b>
            <span v-if="f.aliases.length" class="afm-aliases">다른 이름: {{ f.aliases.join(' · ') }}</span></div>
          <dl class="afm-facts">
            <dt>skill</dt><dd>
              <span v-if="!f.skill" class="muted">없음(원천 주소만)</span>
              <span v-else-if="f.skill.missing" class="afm-warn">지워졌거나 볼 수 없는 skill — 다시 고르세요</span>
              <span v-else>{{ f.skill.name }}<span v-if="f.skill.format === 'pptx'" class="muted"> (PPT)</span><span v-if="!f.skill.shared" class="afm-warn"> · 공용이 아님</span></span></dd>
            <dt>원천 주소</dt><dd><a v-if="f.url" :href="f.url" target="_blank" rel="noopener noreferrer" class="afm-url">{{ f.url }}</a><span v-else class="muted">없음</span></dd>
            <template v-if="f.note"><dt>메모</dt><dd class="afm-note">{{ f.note }}</dd></template>
          </dl>
          <div class="afm-actions">
            <button type="button" class="small" :disabled="busy" @click="edit(f)" :data-testid="'admin-format-edit-' + f.id">고치기</button>
            <template v-if="confirmId === f.id"><span class="afm-confirm">지울까요?</span>
              <button type="button" class="small danger" :disabled="busy" @click="remove(f)" :data-testid="'admin-format-remove-yes-' + f.id">지우기</button>
              <button type="button" class="small" :disabled="busy" @click="confirmId = null">취소</button></template>
            <button v-else type="button" class="small" :disabled="busy" @click="confirmId = f.id" :data-testid="'admin-format-remove-' + f.id">지우기</button>
          </div>
        </article>
      </div>
      <form class="admin-form afm-form" @submit.prevent="save" novalidate data-testid="admin-format-form">
        <h3 class="afm-title">{{ form.id ? '서식 고치기' : '서식 더하기' }}</h3>
        <fieldset :disabled="busy"><legend class="sr-only">기관 서식 항목</legend>
          <div class="admin-field"><label for="afm-name">이름</label>
            <input id="afm-name" v-model="form.name" :maxlength="limits.name" autocomplete="off" placeholder="예: ○○대학교 학위논문" data-testid="admin-format-name"/></div>
          <div class="admin-field"><label for="afm-aliases">다른 이름 <span class="muted">(쉼표로 나눔, 선택)</span></label>
            <input id="afm-aliases" v-model="form.aliases" autocomplete="off" placeholder="예: ○○대 학위논문, ○○대 논문 양식" data-testid="admin-format-aliases"/>
            <p class="muted">이름·다른 이름은 빈칸·부호를 빼고 3자 이상. 지시에 이름이나 다른 이름이 들어 있으면 맞는 것으로 봅니다(빈칸은 가리지 않고, 영문은 낱말 단위, 여러 낱말 이름은 낱말마다 지시 낱말의 앞머리에 있어도 맞음 — 「○○대 학위논문」 ↔ 「○○대학교의 학위논문」).</p></div>
          <div class="admin-field"><label for="afm-skill">기관 서식 skill</label>
            <select id="afm-skill" v-model="form.skill" data-testid="admin-format-skill">
              <option value="">없음(원천 주소만)</option>
              <option v-for="k in data.skills" :key="k.id" :value="k.id">{{ k.name }}{{ k.format === 'pptx' ? ' (PPT)' : '' }}{{ k.shared ? '' : ' — 내 skill(저장하면 공용으로 올림)' }}</option>
            </select>
            <p class="muted">공용 기관 서식 skill 과 내가 배운 기관 서식 skill 이 보입니다. 내 skill 을 고르면 저장할 때 공용으로 올립니다 — 모든 사람의 요청에서 쓰입니다.</p></div>
          <div class="admin-field"><label for="afm-url">원천 주소 <span class="muted">(선택)</span></label>
            <input id="afm-url" v-model="form.url" type="url" autocomplete="off" spellcheck="false" placeholder="https://… 양식 파일 또는 그 게시글 주소" data-testid="admin-format-url"/></div>
          <div class="admin-field"><label for="afm-note">메모 <span class="muted">(관리자만 봄, 선택)</span></label>
            <input id="afm-note" v-model="form.note" :maxlength="limits.note" autocomplete="off" data-testid="admin-format-note"/></div>
        </fieldset>
        <p v-if="error" class="admin-message err" role="alert" data-testid="admin-formats-error">{{ error }}</p>
        <p v-if="notice" class="admin-message" role="status" data-testid="admin-formats-notice">{{ notice }}</p>
        <div class="admin-actions"><button type="submit" class="primary" :disabled="busy || !canSave" data-testid="admin-format-save">{{ form.id ? '고친 것 저장' : '더하기' }}</button>
          <button v-if="form.id" type="button" :disabled="busy" @click="reset" data-testid="admin-format-cancel">고치기 취소</button></div>
      </form>
    </template>
    <div v-else class="admin-message"><p class="err" role="alert">{{ error }}</p><button type="button" @click="load">다시 읽기</button></div>
  </section>`,
  setup() {
    ensureCss();
    const data = ref(null); const loading = ref(true); const busy = ref(false); const error = ref(''); const notice = ref('');
    const form = ref(blank()); const confirmId = ref(null);
    const limits = computed(() => data.value?.limits || { name: 40, note: 200 });
    const canSave = computed(() => !!form.value.name.trim() && (!!form.value.skill || !!form.value.url.trim()));
    async function load() {
      loading.value = true; error.value = '';
      try { data.value = await api('/api/admin/formats'); } catch (e) { error.value = `기관 서식 모음을 읽지 못했습니다: ${e.message}`; } finally { loading.value = false; }
    }
    function reset() { form.value = blank(); error.value = ''; }
    function edit(f) {
      form.value = { id: f.id, name: f.name, aliases: f.aliases.join(', '), skill: f.skill && !f.skill.missing ? f.skill.id : '', url: f.url || '', note: f.note || '' };
      error.value = ''; notice.value = ''; confirmId.value = null;
      setTimeout(() => document.getElementById('afm-name')?.focus(), 0);
    }
    async function run(fn, done) {
      busy.value = true; error.value = ''; notice.value = '';
      try { data.value = await fn(); notice.value = done; return true; }
      catch (e) { if (e.code === 'CONFIG_CHANGED') { await load(); error.value = changedMessage; } else error.value = `저장하지 못했습니다: ${e.message}`; return false; }
      finally { busy.value = false; }
    }
    async function save() {
      if (!canSave.value) { error.value = '이름과, skill 이나 원천 주소 가운데 하나를 넣으세요.'; return; }
      const f = form.value; const editing = !!f.id;
      const body = { format: { ...(f.id ? { id: f.id } : {}), name: f.name, aliases: f.aliases, skill: f.skill || null, url: f.url.trim() || null, note: f.note }, revision: data.value.revision };
      if (await run(() => api('/api/admin/formats', { method: 'POST', body }), editing ? `「${f.name.trim()}」을(를) 고쳤습니다.` : `「${f.name.trim()}」을(를) 더했습니다.`)) reset();
    }
    async function remove(f) {
      confirmId.value = null;
      if (await run(() => api(`/api/admin/formats/${encodeURIComponent(f.id)}`, { method: 'DELETE', body: { revision: data.value.revision } }), `「${f.name}」을(를) 지웠습니다.`) && form.value.id === f.id) reset();
    }
    onMounted(load);
    return { data, loading, busy, error, notice, form, confirmId, limits, canSave, load, reset, edit, save, remove };
  },
};
