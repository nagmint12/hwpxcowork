import { computed, inject, ref, watch } from '/vendor/vue.esm-browser.prod.js';
import { api, state, toastError } from './util.js';

// AI 작업·대화·Office 화면이 같은 판의 질문 스타일을 공유한다.
if (typeof document !== 'undefined' && !document.querySelector('link[data-request-question-css]')) {
  const style = document.createElement('link');
  style.rel = 'stylesheet';
  style.href = new URL('./request-question.css', import.meta.url).href;
  style.dataset.requestQuestionCss = '1';
  document.head.append(style);
}

export const RequestQuestion = {
  props: { request: { type: Object, required: true } },
  emits: ['answered'],
  template: `<div v-if="request.clarifications?.length" class="request-question">
    <details v-if="answered.length" class="rq-history">
      <summary>확인한 질문과 답변 ({{ answered.length }})</summary>
      <dl><div v-for="q in answered" :key="q.id">
        <dt class="rq-copy">{{ q.question }}</dt><dd class="rq-copy">{{ q.answer }}</dd>
      </div></dl>
    </details>
    <form v-if="pending && mine" class="rq-form" :aria-busy="busy" @submit.prevent="submit">
      <fieldset class="rq-fields" :disabled="busy || sent === pending.id">
        <legend class="rq-legend"><span class="rq-kicker" aria-hidden="true">AI 확인 질문</span><span class="rq-copy">{{ pending.question }}</span></legend>
        <div class="rq-choices">
          <label v-for="(option, i) in pending.options" :key="i" class="rq-option" :class="{ chosen: selected === i }">
            <input type="radio" name="answer" v-model="selected" :value="i"><span class="rq-copy">{{ option }}</span>
          </label>
          <label class="rq-option" :class="{ chosen: selected === 'other' }">
            <input type="radio" name="answer" v-model="selected" value="other"><span class="rq-copy">직접 입력</span>
          </label>
        </div>
        <label v-if="selected === 'other'" class="rq-custom">
          <span>직접 입력한 답변</span>
          <textarea v-model="draft" maxlength="2000" rows="4" placeholder="원하는 내용을 입력해 주세요."></textarea>
        </label>
        <div class="rq-actions">
          <button type="submit" class="rq-send" :class="{ 'primary ai-send': ready && !busy && sent !== pending.id }" :disabled="!ready">
            {{ sent === pending.id ? '답변을 보냈습니다' : busy ? '보내는 중…' : '답변 보내기' }}
          </button>
        </div>
      </fieldset>
    </form>
    <div v-else-if="pending" class="rq-waiting">
      <span class="rq-kicker">AI 확인 질문</span><div class="rq-copy">{{ pending.question }}</div>
      <div class="muted rq-wait-state">요청자의 답변을 기다립니다</div>
    </div>
  </div>`,
  setup(props, { emit }) {
    const d = inject('doc');
    const answered = computed(() => props.request.clarifications?.filter(q => q.answer != null) || []);
    const pending = computed(() => props.request.status === 'awaiting_answer' ? props.request.clarifications?.at(-1) : null);
    const mine = computed(() => props.request.by === state.me?.name);
    const selected = ref(null), draft = ref(''), busy = ref(false), sent = ref(null);
    const ready = computed(() => selected.value === 'other' ? !!draft.value.trim() : Number.isInteger(selected.value));
    watch(() => pending.value?.id, () => { selected.value = null; draft.value = ''; });
    async function submit() {
      const q = pending.value;
      if (!q || busy.value || sent.value === q.id || !ready.value) return;
      busy.value = true;
      try {
        const answer = selected.value === 'other' ? { text: draft.value.trim() } : { choice: q.options[selected.value] };
        await api(`${d.base}/requests/${props.request.rid}/answer`, { method: 'POST', body: { questionId: q.id, ...answer, detach: true } });
        sent.value = q.id;
        emit('answered');
        await d.refresh?.(['requests']);
      } catch (e) { toastError(e); }
      finally { busy.value = false; }
    }
    return { answered, pending, mine, selected, draft, ready, busy, sent, submit };
  },
};
