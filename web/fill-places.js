// [hwpx-cowork] 2026-12-22 한 줄 지시의 근거 자료 — 서버 server/fill-places.js · fill-places-service.js 의 화면.
//   FactsPick  요청 칸(요청 창·대화·PPT·Word)의 '자료' 고르기 하나 — 자동이면 아무것도 보내지 않는다
//   FactsTag   카드의 칩(고른 때만)
//   FillPlaces 끝난 요청 카드의 '채울 곳 n' — 누르면 목록, 항목을 누르면 그 자리로('go' 는 부르는 쪽이 편집기로 옮긴다)
// 서버가 모르면(features.requestFacts 없음) 아무것도 보이지 않는다.
import { ref, reactive, computed, inject, watch } from '/vendor/vue.esm-browser.prod.js';
import { api, state } from './util.js';

export const FACT_CHOICES = [
  { id: '', label: '자동', tip: 'AI가 지시·문서·첨부를 보고 정합니다' },
  { id: 'given', label: '첨부·문서만', tip: '사실·수치는 첨부와 이 문서에서만 — 없는 것은 [[채울 내용]]으로 남깁니다' },
  { id: 'web', label: '웹에서 찾기', tip: '사실·수치를 웹에서 찾고 찾은 곳을 요약에 적습니다' },
  { id: 'blank', label: '비워 두기', tip: '모르는 사실·수치는 찾지 않고 [[채울 내용]]으로 남깁니다' },
];
export const factLabel = (id) => FACT_CHOICES.find((x) => x.id && x.id === id)?.label || '';
/** 튜토리얼 연습 문서(skill 고르기 skillPickOn 과 같은 셋)에서는 고르기도 목록도 보이지 않는다 — 안내에 없는 것이 끼지 않게 */
const practice = (d) => { const i = d?.s?.info; return !!(i?.tutorial || i?.tutorialOwnAi || i?.tutorialSession); };
/** 자료를 고를 수 있는 문서인가 */
export const factsOn = (d) => !!state.config?.features?.requestFacts && !practice(d);

export const FactsPick = {
  props: { modelValue: { type: String, default: '' }, disabled: Boolean, testId: { type: String, default: 'facts-pick' } },
  emits: ['update:modelValue'],
  template: `<select class="mini facts-pick" :class="{ chosen: !!modelValue }" :value="modelValue || ''" :disabled="disabled" :title="tip" aria-label="자료를 어디서 가져올지" :data-testid="testId" @change="$emit('update:modelValue', $event.target.value)">
    <option v-for="x in FACT_CHOICES" :key="x.id" :value="x.id" :title="x.tip">자료: {{ x.label }}</option></select>`,
  setup(props) {
    const tip = computed(() => `자료를 어디서 가져올지 — ${(FACT_CHOICES.find((x) => x.id === (props.modelValue || '')) || FACT_CHOICES[0]).tip}`);
    return { FACT_CHOICES, tip };
  },
};

export const FactsTag = {
  props: { r: Object },
  template: `<span v-if="label" class="fb-tag facts-tag" data-testid="facts-tag" :title="'이 요청에서 고른 자료 — ' + tip">자료 {{ label }}</span>`,
  setup(props) {
    const label = computed(() => factLabel(props.r?.options?.facts));
    const tip = computed(() => FACT_CHOICES.find((x) => x.id === props.r?.options?.facts)?.tip || '');
    return { label, tip };
  },
};

// ───────── 채울 곳 ─────────
// 문서마다 답 하나를 카드들이 함께 쓴다. 서버가 문서를 훑는 일이라 카드마다·글자마다 묻지 않는다: 여러 카드의 부름을 모아 한 번,
// 문서 판만 바뀌었으면(사람이 치는 중) 앞 답에 채울 곳이 있을 때만 잠잠해진 뒤에 다시 묻는다.
const stores = new WeakMap();
function placesStore(d) {
  let st = stores.get(d);
  if (!st) {
    st = reactive({ requests: {}, loaded: false }); let timer = null; let due = 0; let busy = false; let again = false;
    const run = async () => {
      if (busy) { again = true; return; }
      busy = true;
      try { const out = await api(`${d.base || `/api/docs/${d.id}`}/fill-places`); st.requests = out?.requests || {}; st.loaded = true; }
      catch { /* 목록은 보조 — 못 읽으면 앞 답 그대로 */ }
      finally { busy = false; if (again) { again = false; st.ask(300); } }
    };
    st.ask = (ms) => { const at = Date.now() + ms; if (timer && due > Date.now() && ms < 1000 && due <= at) return; clearTimeout(timer); due = at; timer = setTimeout(() => { timer = null; run(); }, ms); };
    stores.set(d, st);
  }
  return st;
}

export const FillPlaces = {
  props: { rid: Number },
  emits: ['go'],
  template: `<div v-if="n > 0" class="fp-box" data-testid="fill-places" :data-rid="rid">
    <button type="button" class="small fp-btn" :aria-expanded="open ? 'true' : 'false'" title="AI가 자료가 없어 비워 둔 자리입니다 — 누르면 목록" @click="open = !open">채울 곳 {{ n }}<span class="fp-chevron" :class="{ up: open }" aria-hidden="true"></span></button>
    <ul v-if="open" class="fp-list" :aria-label="'AI 작업 #' + rid + ' 채울 곳'">
      <li v-for="x in rows" :key="x.key"><button type="button" class="fp-item" :title="x.tip" @click="go(x)"><span class="fp-text">{{ x.text }}</span><span v-if="x.n > 1" class="fp-n muted">{{ x.n }}곳</span><span v-if="x.wait" class="fp-wait muted">반영 전</span></button></li>
    </ul></div>`,
  setup(props, { emit }) {
    const d = inject('doc', null);
    const on = !!state.config?.features?.requestFacts && !!d && !d.s?.info?.office && typeof d.proposalsOf === 'function';
    const st = on ? placesStore(d) : null;
    const open = ref(false); const at = new Map();
    const r = computed(() => (typeof d?.request === 'function' ? d.request(props.rid) : null));
    // 끝난 요청의 제안 상태 — 바뀌면(반영·거절·되돌리기) 다시 묻는다
    const sig = computed(() => { if (!on || practice(d) || r.value?.status !== 'done') return ''; const ps = d.proposalsOf(props.rid); return ps.length ? ps.map((p) => `${p.pid}${p.status}`).join() : ''; });
    const mine = computed(() => (sig.value ? st.requests[props.rid] || null : null));
    const n = computed(() => mine.value?.n || 0);
    if (on) {
      watch(sig, (v) => { if (v) st.ask(st.loaded ? 400 : 60); }, { immediate: true });
      watch(() => d.s.info?.version, () => { if (n.value) st.ask(1200); });
    }
    const rows = computed(() => [
      ...(mine.value?.items || []).map((x) => ({ ...x, key: `i${x.text}`, tip: x.refs.length > 1 ? '누르면 그 자리로 갑니다 — 다시 누르면 다음 자리' : '누르면 그 자리로 갑니다' })),
      ...(mine.value?.pending || []).map((x) => ({ ...x, refs: [x.ref], wait: true, key: `p${x.text}`, tip: '아직 반영하지 않은 제안에 있습니다 — 누르면 그 제안의 자리로' })),
    ]);
    function go(x) { const i = (at.get(x.key) ?? -1) + 1; const k = i % x.refs.length; at.set(x.key, k); if (x.refs[k]) emit('go', { ref: x.refs[k], pid: x.pid ?? null }); }
    return { open, n, rows, go };
  },
};
