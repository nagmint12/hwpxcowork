import { computed, inject, ref, watch } from '/vendor/vue.esm-browser.prod.js';
import { api, state, toastError } from './util.js';

export const RequestQuestion = {
  props: { request: { type: Object, required: true } },
  emits: ['answered'],
  template: `<div v-if="request.clarifications?.length" class="request-question">
    <details v-if="answered.length"><summary>확인한 질문과 답변 ({{ answered.length }})</summary>
      <dl><template v-for="q in answered" :key="q.id"><dt>{{ q.question }}</dt><dd class="pre">{{ q.answer }}</dd></template></dl>
    </details>
    <form v-if="pending && mine" @submit.prevent="submit">
      <fieldset :disabled="busy || sent === pending.id"><legend>{{ pending.question }}</legend>
        <label v-for="(option, i) in pending.options" :key="i" style="display:block"><input type="radio" name="answer" v-model="selected" :value="i"> {{ option }}</label>
        <label style="display:block"><input type="radio" name="answer" v-model="selected" value="other"> 직접 입력</label>
        <textarea v-if="selected === 'other'" v-model="draft" aria-label="직접 입력한 답변" maxlength="2000" rows="2"></textarea>
        <button type="submit" class="small" :disabled="!ready">{{ sent === pending.id ? '답변을 보냈습니다' : '답변 보내기' }}</button>
      </fieldset>
    </form>
    <p v-else-if="pending">{{ pending.question }} · 요청자의 답변을 기다립니다</p>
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
        await api(`${d.base}/requests/${props.request.rid}/answer`, { method: 'POST', body: { questionId: q.id, ...answer } });
        sent.value = q.id;
        emit('answered');
        await d.refresh?.(['requests']);
      } catch (e) { toastError(e); }
      finally { busy.value = false; }
    }
    return { answered, pending, mine, selected, draft, ready, busy, sent, submit };
  },
};
