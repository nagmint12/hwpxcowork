import { computed, ref, watch } from '/vendor/vue.esm-browser.prod.js';
import { api, fmtShort } from './util.js';

function useInspection(props, query) {
  const data = ref(null);
  const error = ref('');
  const loading = ref(false);
  const retry = ref(0);
  watch(() => [query(), retry.value], async ([path], _, clean) => {
    data.value = null;
    error.value = '';
    loading.value = !!path;
    if (!path) return;
    const controller = new AbortController();
    clean(() => controller.abort());
    const { id, version } = props.info;
    try {
      const url = '/api/chat/skills/' + encodeURIComponent(id) + '/agency/' + path + '&version=' + version;
      const result = await api(url, { signal: controller.signal });
      if (!controller.signal.aborted) data.value = result;
    } catch (e) {
      if (!controller.signal.aborted) error.value = e.message || '서식 정보를 불러오지 못했습니다.';
    } finally {
      if (!controller.signal.aborted) loading.value = false;
    }
  }, { immediate: true });
  return { data, error, loading, retry };
}

export const AgencyPage = {
  props: { info: Object, example: { type: Number, default: 1 }, at: String, label: String },
  emits: ['close'],
  template: `<div class="agd-page" data-testid="agency-preview">
    <div class="agd-tools">
      <strong>예시 {{ example }}<template v-if="label"> · {{ label }}</template></strong>
      <button class="mini" type="button" @click="$emit('close')">닫기</button>
    </div>
    <div role="status" v-if="loading" class="muted">저장된 예시에서 {{ unit }}을 찾고 있습니다.</div>
    <div v-else-if="error" role="alert" class="error">{{ error }} <button class="mini" type="button" @click="retry++">다시 시도</button></div>
    <template v-else-if="data">
      <div class="agd-tools">
        <button class="mini" type="button" v-if="data.pages > 1" :disabled="data.page <= 1" @click="page = data.page - 1">이전 {{ unit }}</button>
        <span aria-live="polite">{{ data.page }} / {{ data.pages }}{{ unit }}<template v-if="data.at"> · {{ data.at }}</template></span>
        <button class="mini" type="button" v-if="data.pages > 1" :disabled="data.page >= data.pages" @click="page = data.page + 1">다음 {{ unit }}</button>
        <button v-if="at && !data.at" class="mini" type="button" @click="page = null">선택한 문단으로</button>
      </div>
      <img :src="'data:image/png;base64,' + data.png" :alt="'예시 ' + example + '의 ' + data.page + unit"/>
    </template>
  </div>`,
  setup(props) {
    const page = ref(null);
    watch(() => [props.at, props.example], () => { page.value = null; });
    const remote = useInspection(props, () => 'preview?example=' + props.example
      + (page.value || !props.at ? '&page=' + (page.value || 1) : '&at=' + encodeURIComponent(props.at)));
    // [2026-12-16] PPT 기관 서식도 예시 미리보기 — 쪽 대신 장
    const unit = computed(() => (props.info?.format === 'pptx' ? '장' : '쪽'));
    return { page, unit, ...remote };
  },
};

export const AgencyComparison = {
  props: { info: Object },
  template: `<section class="agd-sec agd-compare" data-testid="agency-compare">
    <label class="agd-tools"><strong>최신 {{ info.version }}판과 비교</strong>
      <select v-model="previous" aria-label="비교할 이전 판">
        <option value="">이전 판 선택</option>
        <option v-for="v in [...info.previousVersions].reverse()" :key="v" :value="v">{{ v }}판</option>
      </select>
    </label>
    <p v-if="loading" class="muted" role="status">학습 내용을 비교하고 있습니다.</p>
    <p v-else-if="error" role="alert" class="error">{{ error }} <button class="mini" type="button" @click="retry++">다시 시도</button></p>
    <template v-else-if="data">
      <p class="agd-guide" role="status">문서에는 최신판이 적용됩니다. {{ data.instructionsChanged ? '작성 지침이 바뀌었습니다.' : '' }}
        {{ data.changes.length ? '학습 항목 ' + data.changes.length + '개가 달라졌습니다.' : '비교한 학습 항목에 차이가 없습니다.' }}</p>
      <div v-for="c in data.changes" :key="c.group + '/' + c.key" class="agd-diff">
        <strong>{{ c.group }} · {{ c.key }}</strong> <span class="muted">{{ !c.before ? '추가' : !c.after ? '삭제' : '변경' }}</span>
        <div v-if="c.before"><b>{{ data.previous }}판</b><span>{{ c.before }}</span></div>
        <div v-if="c.after"><b>{{ data.latest }}판</b><span>{{ c.after }}</span></div>
      </div>
    </template>
  </section>`,
  setup(props) {
    const previous = ref('');
    return { previous, ...useInspection(props, () => previous.value ? 'compare?previous=' + previous.value : '') };
  },
};

export const AgencyStructure = {
  components: { AgencyPage },
  props: { info: Object },
  setup(props) {
    const target = ref(null);
    const facts = computed(() => {
      const e = props.info.evidence;
      if (!e) return '';
      const sizes = e.sizeRange ? [...new Set(e.sizeRange)].join('~') + 'pt' : '';
      const fonts = e.fonts.join(', ') + (e.fontCount > e.fonts.length ? ' 외 ' + (e.fontCount - e.fonts.length) + '종' : '');
      return [e.learnedAt ? '학습 ' + fmtShort(e.learnedAt) : e.savedAt ? '저장 ' + fmtShort(e.savedAt) : '',
        e.automatic && '자동 구분 ' + e.automatic + '개', e.named && '직접 구분 ' + e.named + '개', fonts, sizes].filter(Boolean).join(' · ');
    });
    return { target, facts };
  },
  emits: ['relearn'],
  template: `<section v-if="info.regions?.length" class="agd-sec agd-structure" data-testid="agency-structure">
    <div class="agd-h">문서 구조 <span class="muted">예시 1 · 영역 {{ info.regions.length }}개<template v-if="info.basis?.kind"> · {{ { form: '양식', example: '작성 사례', mixed: '양식과 작성 사례' }[info.basis.kind] }}</template></span></div>
    <p v-if="facts" class="agd-guide"><strong>저장된 예시에서 확인</strong>{{ facts }}</p>
    <p v-if="info.evidence?.repeated?.length" class="agd-guide"><strong>예시 1에서 반복된 역할</strong><span v-for="(x,i) in info.evidence.repeated" :key="x.role">{{ i ? ' · ' : '' }}{{ x.role }} {{ x.count }}회<span v-if="x.regions > 1">({{ x.regions }}개 영역)</span></span></p>
    <p v-if="info.basis?.observed" class="agd-guide"><strong>학습할 때 기록한 근거</strong>{{ info.basis.observed }}</p>
    <p v-if="info.basis?.suggested" class="agd-guide"><strong>활용 제안</strong>{{ info.basis.suggested }}</p>
    <p class="agd-guide"><template v-if="info.examples.length === 1">한 문서에서 관찰한 구조입니다. </template>새 문서에서는 필요한 장을 더하거나 순서와 분량을 바꿀 수 있습니다.</p>
    <ol class="agd-tree">
      <li v-for="r in info.regions" :key="r.n">
        <details>
          <summary>
            <span class="agd-n">{{ r.n }}</span>
            <span class="agd-name">{{ r.name }}</span>
            <span class="agd-flags"><span v-if="r.repeat">반복 가능</span><span v-if="r.varies">주제별 조정</span><span v-if="r.optional">생략 가능</span></span>
            <span class="muted agd-size"><template v-if="r.paragraphs">{{ r.paragraphs }}문단</template><template v-if="r.blocks">{{ r.paragraphs ? ' · ' : '' }}개체 {{ r.blocks }}개</template></span>
          </summary>
          <div class="agd-region">
            <div class="muted">예시 1 · {{ r.from }}<template v-if="r.from !== r.to"> ~ {{ r.to }}</template>{{ r.start === 'section' ? ' · 새 구역' : r.start === 'page' ? ' · 새 쪽' : '' }}{{ r.named ? '' : ' · 자동 구분' }}</div>
            <p v-if="r.note" class="agd-guide">학습 메모 · {{ r.note }}</p>
            <ul v-if="r.levels?.length" class="agd-levels">
              <li v-for="(l,i) in r.levels" :key="i" :style="{ marginInlineStart: Math.min(l.level, 6) * 0.85 + 'em' }">
                <span class="muted">{{ l.level }}수준</span>
                <button v-if="l.at" type="button" class="agd-link" :title="'대표 문단 ' + l.at + ' 쪽 보기'" @click="target = { n: r.n, label: l.role, at: l.at }">{{ l.role }}</button>
                <span v-else>{{ l.role }}</span><span class="muted">{{ l.count }}회</span>
              </li>
            </ul>
            <div class="agd-tools">
              <button v-if="r.from" class="mini" type="button" @click="target = { n: r.n, label: r.name, at: r.from }">영역 첫 쪽 보기</button>
              <button v-if="info.canEdit" class="mini" type="button" @click="$emit('relearn', r)">이 영역 고쳐 학습…</button>
            </div>
            <AgencyPage v-if="target?.n === r.n" :info="info" :at="target.at" :label="target.label" @close="target = null"/>
          </div>
        </details>
      </li>
    </ol>
  </section>`,
};

export const AgencyFields = {
  props: { fields: Array, busy: Boolean },
  emits: ['fill'],
  template: `<details class="agd-fields" data-testid="agency-fields">
    <summary>입력할 자리 {{ fields.length }}개</summary>
    <form @submit.prevent="$emit('fill', values)" autocomplete="off">
      <p class="agd-guide">입력한 값만 내 문서함의 새 사본에 채웁니다. 빈칸은 자리 표시로 남습니다.</p>
      <label v-for="(f,i) in fields" :key="f.name">
        <span>{{ f.name }}</span>
        <input v-if="f.type === 'date'" v-model="draft[i]" type="date" :disabled="busy"/>
        <textarea v-else v-model="draft[i]" rows="2" maxlength="10000" :disabled="busy"></textarea>
      </label>
      <button type="submit" class="small primary" :disabled="busy || !Object.keys(values).length">채운 사본 열기</button>
    </form>
  </details>`,
  setup(props) {
    const draft = ref([]);
    const values = computed(() => Object.fromEntries(props.fields.flatMap((field, i) => {
      const value = draft.value[i];
      if (!value?.trim()) return [];
      return [[field.name, field.type === 'date' ? { date: value } : value]];
    })));
    return { draft, values };
  },
};

// [hwpx-cowork 2026-12-16 사용자 지시] PPT 매크로 단추의 작은 그림 — 슬라이드 매크로는 예시의 그 장, 요소 매크로는 그 장에서 넣을 요소만 밝게(나머지는 옅게).
// 그림은 서버가 그린다(GET /api/chat/skills/:sid/agency/macro-thumb — /mcp/pptx read(view='preview') 와 같은 그리기). 판(version)마다 한 번만 받는다.
const thumbs = new Map();   // `${sid}|${version}|${name}|${w}` → Promise<dataURL|''>
// [hwpx-cowork] 2026-12-29 한 번에 둘씩만 받는다: 매크로 17개를 한꺼번에 부르면 브라우저가 한 서버에 여는 연결(6개)을 다 차지해, 다 그릴 때까지(6초 넘게)
// 저장·반영·튜토리얼 진행 같은 다른 요청이 그 뒤에서 기다렸다. 그림은 서버가 하나씩 그려 끝나는 시각은 거의 같다
const THUMB_LANES = 2; let thumbsRunning = 0; const thumbQueue = [];
function thumbLane(run) {
  return new Promise((resolve) => {
    thumbQueue.push(() => run().then(resolve).finally(() => { thumbsRunning--; pumpThumbs(); }));
    pumpThumbs();
  });
}
function pumpThumbs() { while (thumbsRunning < THUMB_LANES && thumbQueue.length) { thumbsRunning++; thumbQueue.shift()(); } }
export function macroThumb(sid, version, name, w = 240) {
  const key = `${sid}|${version}|${name}|${w}`;
  if (!thumbs.has(key)) {
    thumbs.set(key, thumbLane(() => api(`/api/chat/skills/${encodeURIComponent(sid)}/agency/macro-thumb?name=${encodeURIComponent(name)}&w=${w}&version=${version}`)
      .then((r) => 'data:image/png;base64,' + r.png).catch(() => { thumbs.delete(key); return ''; })));
    while (thumbs.size > 200) thumbs.delete(thumbs.keys().next().value);
  }
  return thumbs.get(key);
}
export const MacroThumb = {
  props: { sid: String, version: Number, name: String, w: { type: Number, default: 240 } },
  template: `<span class="macro-thumb" :class="{ empty: !src }"><img v-if="src" :src="src" :alt="name + ' 매크로 그림'" loading="lazy"/></span>`,
  setup(props) {
    const src = ref('');
    watch(() => [props.sid, props.version, props.name, props.w], async () => {
      src.value = '';
      if (!props.sid || !props.name) return;
      src.value = await macroThumb(props.sid, props.version, props.name, props.w);
    }, { immediate: true });
    return { src };
  },
};
