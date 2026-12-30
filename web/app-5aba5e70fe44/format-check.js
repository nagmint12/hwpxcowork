// [hwpx-cowork] 2026-12-10 서식 점검(계획 docs/FORMAT_WORK_PLAN_2026-12-09.md §5.3 — 서버 server/format-check.js·format-check-service.js).
// 요청 카드(RequestActions)의 한 줄: '서식 점검 n건' + [점검 보기] — 누르면 AI 가 read(view='check') 로 보는 것과 같은 목록(GET /requests/:rid/check)을 카드 안에 편다.
// 한/글이 있는 서버 PC(목록 응답의 hangul:true)면 목록 아래 [한/글 대조] — 누를 때만 숨은 한/글로 쪽 수·차례 쪽 번호를 견준다(POST …/check/hangul).
// 같은 파일이 판 폴더와 루트 web/ 에 있다(tests/mcp_format_check.test.mjs 가 견준다).
import { ref, computed, inject, watch, nextTick } from '/vendor/vue.esm-browser.prod.js';
import { api, toastError } from './util.js';

export const FormatCheck = {
  props: { rid: Number },
  template: `<div class="fc-box" ref="root" v-if="n > 0 || open" :data-rid="rid">
    <div class="fc-row">
      <span class="fc-count" :class="{ warn: blocking > 0 }" :title="countTitle">서식 점검 {{ n }}건</span>
      <button class="small fc-view" :aria-expanded="open ? 'true' : 'false'" :disabled="loading" @click="toggle"><span v-if="loading" class="spin dark"></span>{{ open ? '점검 닫기' : '점검 보기' }}</button>
    </div>
    <div v-if="open && view" class="fc-list" role="region" :aria-label="'AI 작업 #' + rid + ' 서식 점검'">
      <div class="fc-basis muted">{{ view.basis }}</div>
      <div v-if="!view.items || !view.items.length" class="muted">{{ view.note || '항목 없음' }}</div>
      <template v-for="g in groups" :key="g.name">
        <div class="fc-group">{{ g.name }} {{ g.items.length }}</div>
        <ul class="fc-items">
          <li v-for="(it, i) in g.items" :key="i" class="fc-item">
            <div class="fc-text">{{ it.text }}</div>
            <div class="fc-fix muted">{{ it.fix }}</div>
          </li>
        </ul>
      </template>
      <div v-if="view.more" class="muted">{{ view.more }}</div>
      <div v-if="view.hangul" class="ra-btns fc-hangul">
        <button class="small" :disabled="hBusy" title="이 서버 PC 의 한/글로 같은 사본을 열어 쪽 수·차례 쪽 번호를 견줍니다(창 없이, 수십 초)" @click="hangul"><span v-if="hBusy" class="spin dark"></span>한/글 대조</button>
        <span v-if="hResult" class="fc-hangul-result" :class="{ ok: hResult.same, warn: !hResult.same }">{{ hResult.same ? '한/글과 같음' : '한/글과 다름 ' + (hResult.items || []).length + '건' }}</span>
      </div>
      <ul v-if="hResult && !hResult.same" class="fc-items fc-hangul-items"><li v-for="(t, i) in hResult.items" :key="i" class="fc-item"><div class="fc-text">{{ t }}</div></li></ul>
      <div v-if="hResult && hResult.removed" class="muted fc-fix">한/글에 넘긴 사본에서 문서 매크로·바깥 연결 {{ hResult.removed }}개를 걷었습니다</div>
    </div>
  </div>`,
  setup(props) {
    const d = inject('doc');
    const r = computed(() => (typeof d?.request === 'function' ? d.request(props.rid) : null));
    const n = computed(() => r.value?.formatCheck?.n || 0);
    const blocking = computed(() => r.value?.formatCheck?.blocking || 0);
    const countTitle = computed(() => Object.entries(r.value?.formatCheck?.counts || {}).map(([k, v]) => `${k} ${v}`).join(' · '));
    const open = ref(false); const loading = ref(false); const view = ref(null);
    const hBusy = ref(false); const hResult = ref(null); const root = ref(null);
    const base = () => d?.base || `/api/docs/${d?.id}`;
    async function load() {
      loading.value = true;
      try { view.value = await api(`${base()}/requests/${props.rid}/check`); }
      catch (e) { toastError(e); open.value = false; }
      finally { loading.value = false; }
    }
    async function toggle() {
      if (open.value) { open.value = false; return; }
      open.value = true; hResult.value = null; await load();
    }
    // 열린 채 요청이 바뀌면(제안 반영·새 저장) 목록을 다시 읽는다
    watch(() => r.value?.formatCheck?.at, () => { if (open.value && !loading.value) load(); });
    async function hangul() {
      // 거절(BUSY·간격 429)·실패면 앞 결과를 그대로 둔다
      const prev = hResult.value;
      hBusy.value = true; hResult.value = null;
      try { hResult.value = await api(`${base()}/requests/${props.rid}/check/hangul`, { method: 'POST' }); }
      catch (e) { hResult.value = prev; toastError(e); }
      finally { hBusy.value = false; }
      // 결과는 목록 끝(단추 아래)에 붙는다 — 목록이 스크롤되어 있으면 결과까지 내린다
      if (hResult.value) { await nextTick(); root.value?.querySelector('.fc-hangul-result')?.scrollIntoView({ block: 'nearest' }); root.value?.querySelector('.fc-list')?.scrollTo?.({ top: 1e6 }); }
    }
    const groups = computed(() => {
      const out = [];
      for (const it of view.value?.items || []) { let g = out.find((x) => x.name === it.group); if (!g) out.push(g = { name: it.group, items: [] }); g.items.push(it); }
      return out;
    });
    return { n, blocking, countTitle, open, loading, view, groups, toggle, hangul, hBusy, hResult, root };
  },
};
