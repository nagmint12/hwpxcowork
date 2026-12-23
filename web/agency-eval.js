// [hwpx-cowork] 2026-12-19 기관 서식 skill [확인·예시] 창의 '서식 평가' 절(사용자 지시 — 엔진과 사용자(선택)가 그 서식을 평가).
// 서버: GET/POST /api/skills/:id/evaluation · PUT …/evaluation/review(server/agency-eval-service.js — COMMON §11). /api/config features.skillEval 이 있을 때만 보인다(chat.js AgencyDetail).
// 평가는 판단 자료다 — 통과·불합격 말이나 막는 흐름을 만들지 않는다. 쪽 수는 기준이 아니다(참고로 작게). 내 평가는 하지 않아도 아무것도 막지 않는다.
import { ref, computed, inject, onMounted, onBeforeUnmount, watch } from '/vendor/vue.esm-browser.prod.js';
import { api, toast, toastError, fmtShort, state } from './util.js';
import { AgencyPage } from './agency-structure.js';
import { onSkillsChanged } from './agency-macro-menu.js';
import {
  KIND_LABEL, statusChip, isBusy, regionClass, REGION_LABEL, majorCount, minorCount, summaryLine, majorKinds, filterRegions, defaultFilter,
  splitDiffs, moreCount, partRows, whereText, failText, reviewDraft, reviewBody, reviewLine,
} from './agency-eval-model.js';

/** 서버가 엔진 평가를 아는가(/api/config features.skillEval) */
export const skillEvalOn = () => !!state.config?.features?.skillEval;

const DiffItem = {
  props: { d: Object },
  template: `<li class="agd-ev-diff" :class="{ minor: d.minor }">
    <div class="agd-ev-dh"><span class="agd-ev-kind">{{ KIND_LABEL[d.kind] || d.kind }}</span><span class="muted">{{ whereText(d.where) }}</span><span v-if="d.note" class="muted agd-ev-note">{{ d.note }}</span></div>
    <div class="agd-ev-vals"><b>예시</b><span :title="d.example_label ? d.example : null">{{ d.example_label || d.example || '없음' }}</span><b>재현</b><span :title="d.rebuilt_label ? d.rebuilt : null">{{ d.rebuilt_label || d.rebuilt || '없음' }}</span></div>
  </li>`,
  setup() { return { whereText, KIND_LABEL }; },
};

export const AgencyEvaluation = {
  components: { AgencyPage, DiffItem },
  props: { info: Object },
  template: `<section class="agd-sec agd-eval" data-testid="agency-eval">
    <div class="agd-h agd-ev-h"><span title="이 서식의 예시 답변으로 문서를 다시 만들어 예시와 영역별로 비교한 결과">서식 평가</span>
      <span v-if="st?.supported !== false" class="pill" :class="chip.cls" data-testid="eval-status" :title="chipTip">{{ chip.text }}</span>
      <span class="muted" data-testid="eval-meta">{{ metaLine }}</span>
      <span class="spacer"></span>
      <button v-if="st && st.canRun && st.supported !== false && !busy" type="button" class="mini" data-testid="eval-run" :disabled="running" @click="run"><span v-if="running" class="spin dark"></span>{{ st.status === 'none' ? '평가' : '다시 평가' }}</button>
    </div>
    <p v-if="loading && !st" class="muted agd-note"><span class="spin dark"></span>읽는 중</p>
    <p v-else-if="err" class="error agd-note" role="alert">{{ err }} <button class="mini" type="button" @click="load()">다시 읽기</button></p>
    <template v-else-if="st">
      <p v-if="st.supported === false" class="muted agd-note" data-testid="eval-unsupported" :title="st.reason || ''">이 종류는 엔진 평가 없음</p>
      <p v-else-if="st.status === 'none'" class="muted agd-note">평가 결과 없음<template v-if="st.previous"> · {{ st.previous.version }}판 평가({{ st.previous.status === 'failed' ? '실패' : '끝남' }}, {{ fmtShort(st.previous.at) }})</template></p>
      <p v-else-if="busy" class="muted agd-note" role="status">예시 답변으로 문서를 다시 만들어 예시와 비교하는 중</p>
      <p v-else-if="st.status === 'failed'" class="error agd-note" role="alert" data-testid="eval-error" :title="st.error || ''">{{ failText(st) }}</p>
      <template v-if="result">
        <p class="agd-ev-sum" data-testid="eval-summary">{{ summaryLine(result) }}</p>
        <p v-if="kinds.length" class="agd-guide" data-testid="eval-kinds"><strong>큰 차이</strong><span v-for="(k,i) in kinds" :key="k.kind">{{ i ? ' · ' : '' }}{{ k.label }} {{ k.n }}</span></p>
        <p v-if="result.replay?.failed" class="agd-guide" data-testid="eval-replay">예시 답변 {{ result.replay.calls }}개 중 {{ result.replay.failed }}개 반영 안 됨</p>
        <details v-if="docCodes.length" class="agd-ev-doc"><summary>문서 전체 조판 부호 차이 {{ docCodes.length }}<template v-if="result.document?.codes?.diff_more">+{{ result.document.codes.diff_more }}</template></summary>
          <ul class="agd-ev-codes"><li v-for="c in docCodes" :key="c">{{ c }}</li></ul></details>
        <p v-if="pagesNote" class="muted agd-note agd-ev-pages" title="참고 — 쪽 수·분량은 평가 기준이 아닙니다">{{ pagesNote }}</p>
        <div v-if="regions.length > 3" class="agd-tools agd-ev-filter">
          <span class="seg" role="group" aria-label="영역 거르기">
            <button v-for="f in FILTERS" :key="f.id" type="button" :class="{ on: filter === f.id }" :aria-pressed="filter === f.id" :data-testid="'eval-filter-' + f.id" @click="filter = f.id">{{ f.label }} {{ filterCount(f.id) }}</button>
          </span>
        </div>
        <ol class="agd-tree agd-ev-list" data-testid="eval-regions">
          <li v-for="g in shown" :key="g.n" :data-region="g.n">
            <details>
              <summary>
                <span class="agd-n">{{ g.n }}</span>
                <span class="agd-name">{{ g.name || '이름 없는 영역' }}</span>
                <span class="agd-ev-v" :class="'v-' + regionClass(g)">{{ verdictText(g) }}</span>
              </summary>
              <div class="agd-region agd-ev-region">
                <div class="muted">예시 {{ g.from }}<template v-if="g.to && g.to !== g.from"> ~ {{ g.to }}</template><template v-if="g.rebuilt_range"> · 재현 {{ g.rebuilt_range.from }}<template v-if="g.rebuilt_range.to && g.rebuilt_range.to !== g.rebuilt_range.from"> ~ {{ g.rebuilt_range.to }}</template></template></div>
                <div v-if="partRows(g.page_parts).length" class="agd-ev-parts" data-testid="eval-parts">
                  <div class="agd-ev-ph">쪽 설정</div>
                  <div v-for="p in partRows(g.page_parts)" :key="p.key" class="agd-ev-vals"><b>{{ p.label }}</b><span>예시 {{ p.example }}</span><b></b><span>재현 {{ p.rebuilt }}</span></div>
                </div>
                <ul v-if="split(g).major.length" class="agd-ev-diffs"><DiffItem v-for="(d,i) in split(g).major" :key="'M' + i" :d="d"/></ul>
                <details v-if="split(g).minor.length" class="agd-ev-minor"><summary>작은 차이 {{ minorCount(g) }}</summary>
                  <ul class="agd-ev-diffs"><DiffItem v-for="(d,i) in split(g).minor" :key="'m' + i" :d="d"/></ul></details>
                <p v-if="regionClass(g) === 'same'" class="muted agd-note">차이 없음</p>
                <div class="agd-tools">
                  <button v-if="moreCount(g) && !full" type="button" class="mini" :disabled="fullLoading" @click="loadFull">그 밖 {{ moreCount(g) }}개 보기</button>
                  <button v-if="g.from && !['docx', 'pptx'].includes(info.format)" type="button" class="mini" @click="page = page === g.n ? null : g.n">예시 쪽 보기</button>
                </div>
                <AgencyPage v-if="page === g.n" :info="info" :at="g.from" :label="g.name" @close="page = null"/>
              </div>
            </details>
          </li>
          <li v-if="!shown.length" class="muted agd-ev-empty">{{ regions.length ? '맞는 영역 없음' : '견줄 영역 없음' }}</li>
        </ol>
      </template>

      <details v-if="st.supported !== false && (st.canRun || st.review)" class="agd-ev-review" data-testid="eval-review" :open="reviewOpen" @toggle="reviewOpen = $event.target.open">
        <summary>{{ st.canRun ? '내 평가' : '사용자 평가' }} <span v-if="st.canRun" class="muted">선택</span>
          <span v-if="st.review" class="muted agd-ev-rsum">{{ reviewLine(st.review) }} · {{ st.review.by }} {{ fmtShort(st.review.at) }}</span>
          <span v-if="st.review?.stale" class="pill ph-late" title="지금 묶음과 다른 판에 남긴 평가입니다(영역 번호가 달라졌을 수 있음)">앞 판 평가</span>
        </summary>
        <div class="agd-ev-rbody">
          <template v-if="st.canRun">
            <div class="agd-tools"><span>전체</span>
              <span class="seg" role="group" aria-label="전체 판단">
                <button v-for="o in OVERALL" :key="String(o.v)" type="button" :class="{ on: draft.overall === o.v }" :aria-pressed="draft.overall === o.v" :data-testid="'eval-overall-' + (o.v || 'none')" @click="draft.overall = o.v">{{ o.label }}</button>
              </span>
            </div>
            <div v-for="g in reviewRegions" :key="g.n" class="agd-ev-rrow" :data-review-region="g.n">
              <span class="agd-n">{{ g.n }}</span><span class="agd-ev-rname" :title="g.name">{{ g.name || '이름 없는 영역' }}</span>
              <span class="seg" role="group" :aria-label="g.n + '번 영역 판단'">
                <button type="button" :class="{ on: itemOf(g.n).verdict === 'ok' }" :aria-pressed="itemOf(g.n).verdict === 'ok'" @click="setVerdict(g.n, 'ok')">맞음</button>
                <button type="button" :class="{ on: itemOf(g.n).verdict === 'wrong' }" :aria-pressed="itemOf(g.n).verdict === 'wrong'" @click="setVerdict(g.n, 'wrong')">틀림</button>
              </span>
              <input v-if="itemOf(g.n).verdict" v-model="itemOf(g.n).note" class="agd-ev-rnote" type="text" maxlength="500" placeholder="메모" :aria-label="g.n + '번 영역 메모'"/>
            </div>
            <div class="agd-tools"><span class="spacer"></span>
              <button type="button" class="small primary" data-testid="eval-review-save" :disabled="saving || !dirty" @click="saveReview"><span v-if="saving" class="spin"></span>저장</button></div>
          </template>
          <template v-else-if="st.review">
            <div v-for="x in st.review.items" :key="x.region" class="agd-ev-rrow ro"><span class="agd-n">{{ x.region }}</span><span class="agd-ev-rname">{{ regionName(x.region) }}</span>
              <span class="agd-ev-v" :class="x.verdict === 'ok' ? 'v-same' : 'v-major'">{{ x.verdict === 'ok' ? '맞음' : '틀림' }}</span><span v-if="x.note" class="muted agd-ev-rnote-ro">{{ x.note }}</span></div>
          </template>
        </div>
      </details>
    </template>
  </section>`,
  setup(props) {
    const st = ref(null); const loading = ref(false); const err = ref(''); const running = ref(false);
    const full = ref(null); const fullLoading = ref(false);
    const filter = ref('all'); const page = ref(null);
    const draft = ref(reviewDraft(null)); const saved = ref(JSON.stringify(reviewBody(reviewDraft(null))));
    const saving = ref(false); const reviewOpen = ref(false);
    const base = `/api/skills/${encodeURIComponent(props.info.id)}/evaluation`;
    let alive = true; let pollTimer = null; let pollStep = 0; let filterSet = false;

    const result = computed(() => (st.value?.status === 'done' || (st.value?.status === 'failed' && st.value?.result?.regions?.length)) ? (full.value || st.value?.result || null) : null);
    const regions = computed(() => result.value?.regions || []);
    const shown = computed(() => filterRegions(regions.value, filter.value));
    const kinds = computed(() => majorKinds(result.value));
    const docCodes = computed(() => { const c = result.value?.document?.codes; return (c?.diff_label?.length ? c.diff_label : c?.diff || []).slice(0, 30); });
    const pagesNote = computed(() => {
      const p = result.value?.document?.pages;
      return p && p.example != null && p.rebuilt != null && p.example !== p.rebuilt ? `쪽 수(참고) 예시 ${p.example} · 재현 ${p.rebuilt}` : '';
    });
    const chip = computed(() => (st.value ? (st.value.supported === false ? { text: '없음', cls: '' } : statusChip(st.value)) : { text: '…', cls: '' }));
    const chipTip = computed(() => (st.value?.status === 'done' && st.value?.stale ? '평가한 뒤 서버 코드나 평가 방식이 바뀌었습니다 — 다시 평가하면 새로 잽니다' : ''));
    const busy = computed(() => isBusy(st.value));
    const metaLine = computed(() => {
      const s = st.value; if (!s || s.supported === false) return '';
      if (s.status === 'queued') return s.ahead ? `앞에 ${s.ahead}개` : '';
      if (s.status === 'running') return s.at ? `${fmtShort(s.at)} 시작` : '';
      if (s.status === 'done' || s.status === 'failed') {
        const parts = [s.at ? fmtShort(s.at) : '', s.ms ? `${Math.max(1, Math.round(s.ms / 1000))}초` : '', s.evaluatedVersion && s.evaluatedVersion !== s.skill?.version ? `${s.evaluatedVersion}판에서 평가` : ''];
        return parts.filter(Boolean).join(' · ');
      }
      return '';
    });
    const FILTERS = [{ id: 'all', label: '모두' }, { id: 'diff', label: '차이 있음' }, { id: 'major', label: '큰 차이' }];
    const filterCount = (id) => filterRegions(regions.value, id).length;
    const OVERALL = [{ v: 'ok', label: '괜찮음' }, { v: 'issues', label: '고칠 곳 있음' }, { v: null, label: '비움' }];
    // 내 평가의 영역: 엔진 평가 결과가 있으면 그 영역(서버가 그 번호만 받는다), 없으면 문서 구조의 영역
    const reviewRegions = computed(() => (regions.value.length ? regions.value : (props.info.regions || [])).map((g) => ({ n: g.n, name: g.name })));
    const regionName = (n) => reviewRegions.value.find((g) => g.n === n)?.name || '';
    // 그리는 동안 상태를 만들지 않는다 — 판정을 처음 고를 때 칸을 만든다(메모 칸은 판정이 있을 때만 보인다)
    const NO_ITEM = Object.freeze({ verdict: null, note: '' });
    const itemOf = (n) => draft.value.items[n] || NO_ITEM;
    const setVerdict = (n, v) => { const it = draft.value.items[n] || (draft.value.items[n] = { verdict: null, note: '' }); it.verdict = it.verdict === v ? null : v; };
    const body = () => reviewBody(draft.value, reviewRegions.value.map((g) => g.n));
    const dirty = computed(() => JSON.stringify(body()) !== saved.value);

    function schedulePoll() {
      clearTimeout(pollTimer); pollTimer = null;
      if (!alive || !busy.value) { pollStep = 0; return; }
      // 알림({type:'chat', action:'skills'})이 오지 않을 때를 대비한 가벼운 다시 묻기 — 4초에서 15초까지 늘림
      const ms = Math.min(15000, 4000 + pollStep * 2000); pollStep++;
      pollTimer = setTimeout(() => load({ quiet: true }), ms);
    }
    async function load({ quiet = false } = {}) {
      if (!alive) return;
      if (!quiet) loading.value = true;
      try {
        const s = await api(base);
        if (!alive) return;
        const before = st.value;
        if (!before || before.at !== s.at || before.status !== s.status) full.value = null;
        // 저장하지 않은 내 평가 고침이 있으면 덮지 않는다
        const keep = !!before && dirty.value;
        st.value = s; err.value = '';
        if (!keep) { draft.value = reviewDraft(s.review); saved.value = JSON.stringify(body()); }
        if (!filterSet && s.result?.regions) { filter.value = defaultFilter(s.result.regions); filterSet = true; }
      } catch (e) { if (alive && !quiet) err.value = e.message || '평가를 읽지 못했습니다'; }
      finally { if (alive) { loading.value = false; schedulePoll(); } }
    }
    async function run() {
      if (running.value) return;
      running.value = true;
      try {
        const out = await api(base, { method: 'POST', body: st.value?.status === 'none' ? {} : { force: true } });
        if (out?.status && st.value) st.value = { ...st.value, status: out.status };
        pollStep = 0; await load({ quiet: true });
      } catch (e) { toastError(e, '평가를 시작하지 못했습니다: '); } finally { running.value = false; }
    }
    async function loadFull() {
      if (fullLoading.value) return;
      fullLoading.value = true;
      try { const s = await api(`${base}?full=1`); if (s?.result?.regions) full.value = s.result; }
      catch (e) { toastError(e, '차이를 모두 읽지 못했습니다: '); } finally { fullLoading.value = false; }
    }
    async function saveReview() {
      if (saving.value) return;
      saving.value = true;
      try {
        const out = await api(`${base}/review`, { method: 'PUT', body: body() });
        saved.value = JSON.stringify(body());
        if (st.value) st.value = { ...st.value, review: out.review };
        toast('내 평가를 저장했습니다');
      } catch (e) { toastError(e, '저장하지 못했습니다: '); } finally { saving.value = false; }
    }
    const doc = inject('doc', null);
    let offSkills = null;
    onMounted(() => { load(); offSkills = onSkillsChanged(doc, () => load({ quiet: true })); });
    onBeforeUnmount(() => { alive = false; clearTimeout(pollTimer); if (offSkills) offSkills(); });
    watch(busy, (b) => { if (b) schedulePoll(); });
    const split = (g) => splitDiffs(g);
    const verdictText = (g) => { const c = regionClass(g); return REGION_LABEL[c] + (c === 'major' ? ' ' + majorCount(g) : ''); };
    return { st, loading, err, running, busy, result, regions, shown, kinds, docCodes, pagesNote, chip, chipTip, metaLine, filter, FILTERS, filterCount, page,
      full, fullLoading, loadFull, run, load, draft, saving, dirty, reviewOpen, reviewRegions, regionName, itemOf, setVerdict, saveReview, OVERALL,
      split, verdictText, partRows, regionClass, REGION_LABEL, majorCount, minorCount, moreCount, summaryLine, failText, reviewLine, fmtShort };
  },
};
