// [hwpx-cowork] 2026-12-10 새 문서 기본 스타일 목록(server/new-doc-style.js — 사용자 지시: 지정한 스타일 목록을 새 문서에 그대로, 글꼴은 그 목록의 바탕글).
// 차례: 내 기본 → 서버 기본(관리자) → 표준서식. 고르는 것 = 지금 연 문서의 스타일 목록([문서 작업] → [새 문서 기본 스타일]).
// 새 문서 창(library.js NewDocDialog)이 이번 문서에 쓸 것을 고를 때도 이 요약을 쓴다.
import { ref, computed, onMounted, nextTick } from '/vendor/vue.esm-browser.prod.js';
import { api, toast, state } from './util.js';
import { FloatWin, Hint } from './ui.js';

export const NDS_LABEL = { mine: '내 기본', server: '서버 기본', standard: '표준서식' };
export const newDocStyleOn = () => Number(state.config?.features?.newDocStyle) >= 1;
const paperName = (p) => (Math.abs(p.widthMm - 210) < 1 && Math.abs(p.heightMm - 297) < 1 ? 'A4' : `${p.widthMm}×${p.heightMm}mm`);
/** '바탕글 함초롬바탕 10pt · 스타일 22개 · A4' */
export function styleSummary(x) {
  if (!x) return '';
  const n = x.normal;
  return [n?.face ? `바탕글 ${n.face}${n.sizePt ? ` ${n.sizePt}pt` : ''}` : '', x.styles ? `스타일 ${x.styles}개` : '', x.paper ? paperName(x.paper) : ''].filter(Boolean).join(' · ');
}
/** 고르기 목록의 이름: '내 기본 · 「결과보고서」' */
export const choiceName = (view, k) => (k === 'standard' ? NDS_LABEL.standard : `${NDS_LABEL[k]} · 「${view?.[k]?.title || ''}」`);
export const loadNewDocStyle = () => api('/api/me/new-doc-style');

export const NewDocStyleDialog = {
  components: { FloatWin, Hint },
  props: { docId: String, docTitle: String },
  emits: ['close'],
  template: `<FloatWin :anchor="null" :width="460" title="새 문서 기본 스타일" cls="libdlg ndsdlg" @close="$emit('close')">
    <div ref="body" class="ld-body" tabindex="-1" data-testid="new-doc-style-dialog">
      <div class="nds-head"><span class="nds-doc" :title="docTitle">이 문서 「{{ docTitle || '' }}」</span>
        <Hint text="이 문서의 스타일 목록(스타일·글자 모양·문단 모양·글꼴·용지)을 새 문서에 그대로 씁니다. 새 문서의 글꼴은 그 목록의 바탕글을 따르고, 이 문서의 글·그림·메모는 들어가지 않습니다. 지정한 뒤 이 문서를 고쳐도 새 문서는 지정한 때의 목록을 씁니다." href="/help.html"/></div>
      <ul class="nds-list" v-if="view" aria-label="새 문서에 쓰는 차례">
        <li v-for="k in ['mine', 'server', 'standard']" :key="k" :data-row="k" :class="{ on: view.effective === k, none: k !== 'standard' && !view[k] }">
          <span class="nds-name">{{ NDS_LABEL[k] }}</span>
          <span class="nds-what" v-if="k === 'standard'">기본 제공 <span class="nds-sum">{{ styleSummary(view.standard) }}</span></span>
          <span class="nds-what" v-else-if="view[k]" :title="whoWhen(view[k])">「{{ view[k].title }}」<span v-if="view[k].docId === docId" class="nds-this">이 문서</span> <span class="nds-sum">{{ styleSummary(view[k]) }}</span></span>
          <span class="nds-what" v-else>없음</span>
          <span class="nds-used" v-if="view.effective === k">쓰는 중</span>
        </li>
      </ul>
      <div class="ld-busy" v-else-if="!error"><span class="spin dark" aria-hidden="true"></span></div>
      <div class="err" v-if="error" data-testid="new-doc-style-error">{{ error }}</div>
      <div class="row end nds-actions">
        <button v-if="view?.mine" class="small" data-testid="nds-clear-mine" :disabled="busy" @click="run('DELETE', 'me')">내 기본 지우기</button>
        <span class="spacer"></span>
        <button class="small primary" data-testid="nds-set-mine" :disabled="busy || !view" title="이 문서의 스타일 목록을 내 새 문서 기본으로" @click="run('PUT', 'me')">내 기본으로</button>
      </div>
      <div class="row end nds-actions nds-admin" v-if="admin">
        <span class="nds-admin-label">서버 기본(관리자)</span>
        <button v-if="view?.server" class="small" data-testid="nds-clear-server" :disabled="busy" @click="run('DELETE', 'admin')">지우기</button>
        <span class="spacer"></span>
        <button class="small" data-testid="nds-set-server" :disabled="busy || !view" title="내 기본을 정하지 않은 사람의 새 문서에 이 문서의 스타일 목록을 씁니다" @click="run('PUT', 'admin')">서버 기본으로</button>
      </div>
    </div>
  </FloatWin>`,
  setup(props) {
    const view = ref(null); const busy = ref(false); const error = ref(''); const body = ref(null);
    const admin = computed(() => state.me?.role === 'admin' && !state.me?.browserPersonal);
    const whoWhen = (x) => `${x.by || ''} · ${x.at ? new Date(x.at).toLocaleString('ko-KR') : ''}`;
    onMounted(async () => { try { view.value = await loadNewDocStyle(); } catch (e) { error.value = e.message || String(e); } });
    async function run(method, who) {
      if (busy.value) return;
      busy.value = true; error.value = '';
      try {
        view.value = await api(`/api/${who}/new-doc-style`, { method, ...(method === 'PUT' ? { body: { docId: props.docId } } : {}) });
        const target = who === 'admin' ? '서버 새 문서 기본 스타일' : '내 새 문서 기본 스타일';
        toast(method === 'PUT' ? `${target}을 「${props.docTitle || '이 문서'}」로 정했습니다` : `${target}을 지웠습니다`);
      } catch (e) { error.value = e.message || String(e); } finally {
        busy.value = false;
        // 누른 단추가 잠깐 꺼지며 포커스가 창 밖으로 나가면 Esc 가 창을 닫지 못한다 — 창 안으로 돌린다
        nextTick(() => { if (!body.value?.contains(document.activeElement)) body.value?.focus({ preventScroll: true }); });
      }
    }
    return { view, busy, error, body, admin, run, whoWhen, styleSummary, NDS_LABEL };
  },
};
