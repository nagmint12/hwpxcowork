import { computed, nextTick, onScopeDispose, reactive, ref, useId, watch } from '/vendor/vue.esm-browser.prod.js';
import { api, state, routeOptions } from './util.js';
import { requestRunLabel } from './request-wait.js';

// 연결의 모델 목록을 가져오되 선택값은 요청을 작성하는 동안만 보관한다.
// 2026-12-08 사용자 지시(AI 작업 탭·대화 탭 통일):
//   - 보낼 곳·실행기 목록에는 API 는 항상, 나머지 실행기는 지금 켜져 있는(내 세션 runKind 가 있는) 실행기만 보인다.
//   - 2개 이상 연결돼 있으면 '자동'은 마지막에 사용된 실행기(없으면 가장 나중에 연결된 실행기)를 고른다.
//   - 실행기만 고르고 모델·추론 강도를 비워 두면 해당 실행기의 서버/계정 기본값으로 고정(pin)해 처리하고,
//     모델·추론 강도를 지정하면 그 값으로 처리한다.
//   - AI 작업 탭(ui.js)과 대화 탭(chat.js)은 같은 부품(useRequestRouteModel · RequestModelPanel)으로 동일한 UI 를 쓴다.
const SESSION_POLL_MS = 10000;
const ALWAYS_KINDS = ['api'];

export function useRequestModel(canChooseRun, agentSessions, { onlineOnly = false, refreshSessions = null, lastUsedRunKind = null } = {}) {
  const runId = useId(); const runToggle = ref(null); const runSelect = ref(null); const runOpen = ref(false);
  const runView = ref(null); const runLoading = ref(false); const runLoadError = ref('');
  const runDraft = reactive({ kind: '', model: '', effort: '', custom: false });
  const sessions = computed(() => agentSessions().filter(session => session.channel && session.runKind));
  const runKinds = computed(() => (runView.value?.kinds || []).filter(k => k.applies === 'request'
    && (!onlineOnly || ALWAYS_KINDS.includes(k.id) || sessions.value.some(session => session.runKind === k.id))));
  const runKind = computed(() => runKinds.value.find(k => k.id === runDraft.kind));
  const runDefault = computed(() => runView.value?.settings?.[runDraft.kind] || {});
  const runModel = computed(() => runKind.value?.models.find(item => item.id === (runDraft.model || runDefault.value.model)));
  const runEfforts = computed(() => runModel.value?.efforts?.length ? runModel.value.efforts : (runKind.value?.efforts || []));
  const runOnline = computed(() => sessions.value.some(session => session.runKind === runDraft.kind));
  const runSettings = computed(() => canChooseRun.value && runKind.value && (runDraft.model || runDraft.effort)
    ? { kind: runDraft.kind, model: runDraft.model || null, effort: runDraft.effort || null } : null);
  const runError = computed(() => {
    if (!canChooseRun.value || (!runDraft.model && !runDraft.effort)) return '';
    if (runDraft.model && !/^(?!-)[A-Za-z0-9._:/@-]{1,200}$/.test(runDraft.model)) return '모델 ID 형식을 확인해 주세요. 영문·숫자와 . _ : / @ - 를 쓸 수 있습니다.';
    return runDraft.effort && !runEfforts.value.includes(runDraft.effort) ? '이 모델에서 지원하는 추론 강도를 골라 주세요.' : '';
  });
  const runName = computed(() => requestRunLabel(runDraft.kind));
  const runTip = computed(() => runSettings.value ? [runName.value, runDraft.model, runDraft.effort].filter(Boolean).join(' · ') : '이 요청의 모델·추론 강도');

  // 자동이 고를 실행기: 마지막으로 사용한 켜진 실행기 → 가장 나중에 연결된 켜진 실행기 → 목록 첫 항목(onlineOnly 면 API)
  function firstKind() {
    const preferred = typeof lastUsedRunKind === 'function' ? lastUsedRunKind() : null;
    if (preferred && sessions.value.some(s => s.runKind === preferred) && runKinds.value.some(k => k.id === preferred)) return preferred;
    return sessions.value.findLast(session => runKinds.value.some(k => k.id === session.runKind))?.runKind || runKinds.value[0]?.id || '';
  }

  async function loadRuns() {
    if (runLoading.value) return;
    runLoading.value = true; runLoadError.value = '';
    try {
      runView.value = await api('/api/me/ai-run');
      if (!runKind.value) setRunKind(firstKind());
    } catch { runLoadError.value = '모델 목록을 불러오지 못했습니다.'; }
    finally { runLoading.value = false; }
  }

  let picked = false;
  if (onlineOnly) watch(() => `${runKinds.value.map(k => k.id).join()}|${firstKind()}`, () => {
    if (!runView.value || ((picked || runDraft.model || runDraft.effort) && runKinds.value.some(k => k.id === runDraft.kind))) return;
    const k = firstKind();
    if (k !== runDraft.kind) setRunKind(k);
  });

  function setRunKind(kind) { Object.assign(runDraft, { kind, model: '', effort: '', custom: false }); }
  function markPicked(v) { picked = !!v; }
  function clearDraftOverrides() { Object.assign(runDraft, { model: '', effort: '', custom: false }); }
  function syncAutoKind() { const k = firstKind(); setRunKind(k); }
  function chooseRunKind(kind) { picked = !!kind; setRunKind(kind); }
  function chooseRunModel(model) {
    picked = true;   // 모델을 고른 뒤에는 실행기를 저절로 바꾸지 않는다(끊겨 빠질 때만)
    runDraft.custom = model === '*';
    runDraft.model = runDraft.custom ? '' : model;
    if (!runEfforts.value.includes(runDraft.effort)) runDraft.effort = '';
  }
  async function toggleRun() {
    runOpen.value = !runOpen.value;
    if (!runOpen.value) return;
    await loadRuns();
    await nextTick();
    if (runOpen.value && document.activeElement === runToggle.value) runSelect.value?.focus();
  }
  function closeRun(e) {
    if (!canChooseRun.value || !runOpen.value) return;
    e.stopPropagation(); runOpen.value = false; runToggle.value?.focus();
  }
  function resetRun() { runOpen.value = false; picked = false; setRunKind(''); }

  let poll = null;
  const pollSessions = () => { try { void Promise.resolve(refreshSessions?.()).catch(() => {}); } catch { /* 연결 상태는 못 읽어도 된다 */ } };
  watch(runOpen, (open) => {
    clearInterval(poll); poll = null;
    if (!open || !refreshSessions) return;
    pollSessions();
    poll = setInterval(pollSessions, SESSION_POLL_MS);
  });
  onScopeDispose(() => { clearInterval(poll); poll = null; });

  return { runId, runToggle, runSelect, runOpen, runView, runTip, runLoading, runLoadError, runKinds, runKind, runDefault, runDraft, runModel, runEfforts,
    runError, runSettings, runOnline, runName, loadRuns, chooseRunKind, chooseRunModel, toggleRun, closeRun, resetRun, requestRunLabel,
    markPicked, clearDraftOverrides, syncAutoKind, firstKind };
}

/**
 * AI 작업 탭과 대화 탭이 함께 쓰는 통합 보낼 곳·모델 상태.
 * - 보낼 곳 선택 칸(routeValue · routeOpts)과 [모델] 칸(runDraft)이 양방향으로 동기화된다.
 * - 실행기를 고르고 모델·추론 강도를 비우면 pin:true 로 서버/계정 기본값을, 지정하면 그 값을 보낸다.
 */
export function useRequestRouteModel({ env, agentMe, routeGet, routeSet, sending, refreshSessions = null, scope = '요청' }) {
  const canChooseRunBase = computed(() => !!state.config?.features?.requestRunSettings && !env.value.apiOnly && !env.value.ownAi);
  const rawRoute = computed(() => routeGet() || 'auto');
  const canChooseRun = computed(() => canChooseRunBase.value && rawRoute.value !== 'server');
  const base = useRequestModel(canChooseRun, () => agentMe()?.sessions || [], {
    onlineOnly: true,
    refreshSessions,
    lastUsedRunKind: () => agentMe()?.lastUsedRunKind || null,
  });

  const pinnedKind = computed(() => (rawRoute.value.startsWith('run:') ? rawRoute.value.slice(4) : ''));
  const hasRunOverride = computed(() => !!(base.runDraft.model || base.runDraft.effort));
  const activeKind = computed(() => pinnedKind.value || (hasRunOverride.value ? base.runDraft.kind : ''));

  const runSettings = computed(() => {
    if (!canChooseRun.value) return null;
    if (hasRunOverride.value && base.runDraft.kind) {
      return { kind: base.runDraft.kind, model: base.runDraft.model || null, effort: base.runDraft.effort || null };
    }
    if (pinnedKind.value) return { kind: pinnedKind.value, model: null, effort: null, pin: true };
    return null;
  });

  const sendRoute = computed(() => (rawRoute.value.startsWith('run:') ? 'agent' : (rawRoute.value || 'auto')));
  const runOnline = computed(() => {
    const k = activeKind.value || base.runDraft.kind;
    return !!(k && (agentMe()?.sessions || []).some(s => s.channel && s.runKind === k));
  });
  const runName = computed(() => requestRunLabel(activeKind.value || base.runDraft.kind));
  const routeOpts = computed(() => routeOptions(env.value, { includeApi: canChooseRunBase.value, activeRunKind: ALWAYS_KINDS.includes(activeKind.value) ? activeKind.value : '' }));

  function setRoute(v) {
    const next = v || 'auto';
    routeSet(next);
    if (next.startsWith('run:')) {
      const k = next.slice(4);
      if (base.runDraft.kind !== k) base.chooseRunKind(k);
      else base.markPicked(true);
    } else if (next === 'auto') {
      base.markPicked(false);
      base.syncAutoKind();
    } else if (next === 'server') {
      base.runOpen.value = false;
      base.markPicked(false);
      base.clearDraftOverrides();
    }
  }

  const routeValue = computed({ get: () => rawRoute.value, set: setRoute });

  function chooseRunKind(kind) {
    base.chooseRunKind(kind);
    if (kind) routeSet(`run:${kind}`);
  }
  function chooseRunModel(model) {
    base.chooseRunModel(model);
    if (model && rawRoute.value === 'auto' && base.runDraft.kind) routeSet(`run:${base.runDraft.kind}`);
  }
  function chooseRunEffort(effort) {
    base.runDraft.effort = effort;
    if (effort && rawRoute.value === 'auto' && base.runDraft.kind) routeSet(`run:${base.runDraft.kind}`);
  }
  async function toggleRun() {
    await base.toggleRun();
    if (base.runOpen.value) {
      if (pinnedKind.value && base.runDraft.kind !== pinnedKind.value && base.runKinds.value.some(k => k.id === pinnedKind.value)) {
        base.chooseRunKind(pinnedKind.value);
      } else if (!pinnedKind.value && !hasRunOverride.value) {
        base.syncAutoKind();
      }
    }
  }
  function clearOverrides() {
    base.runOpen.value = false;
    base.clearDraftOverrides();
    if (!pinnedKind.value) base.markPicked(false);
  }
  function resetRun() {
    clearOverrides();
    if (!routeOpts.value.some(o => o.value === rawRoute.value)) setRoute('auto');
  }

  // 고른 실행기가 끊겨 목록에서 빠지면 자동으로 되돌린다(빈 선택 칸을 남기지 않는다)
  watch(routeOpts, (opts) => {
    if (!sending.value && !opts.some(o => o.value === rawRoute.value)) setRoute('auto');
  }, { immediate: true });
  // 보낼 곳에서 실행기를 바꿨을 때 [모델] 칸의 실행기도 맞춘다
  watch(pinnedKind, (k) => {
    if (k && base.runDraft.kind !== k) base.chooseRunKind(k);
  });

  const runTip = computed(() => {
    if (hasRunOverride.value) return [runName.value, base.runDraft.model, base.runDraft.effort].filter(Boolean).join(' · ');
    if (pinnedKind.value) return `${runName.value} · 서버 기본값 (누르면 모델·추론 강도 지정)`;
    return `이 ${scope}의 모델·추론 강도`;
  });
  const runNote = computed(() => {
    if (runSettings.value && !runOnline.value) return '지정한 실행기가 연결되면 처리합니다.';
    if (pinnedKind.value && !hasRunOverride.value) return '모델·추론 강도를 비워 두면 이 실행기의 서버 기본값으로 처리합니다.';
    return `이 ${scope}에만 적용합니다.`;
  });

  return {
    ...base,
    canChooseRun, routeValue, routeOpts, pinnedKind, hasRunOverride,
    runSettings, sendRoute, runOnline, runName, runTip, runNote,
    setRoute, chooseRunKind, chooseRunModel, chooseRunEffort, toggleRun, clearOverrides, resetRun,
  };
}

/** AI 작업 탭과 대화 탭이 똑같이 쓰는 [모델] 펼침 칸 */
export const RequestModelPanel = {
  props: {
    rm: { type: Object, required: true },
    disabled: { type: Boolean, default: false },
    testId: { type: String, default: '' },
    panelClass: { type: String, default: '' },
    ariaLabel: { type: String, default: '이 요청의 모델 설정' },
  },
  template: `<div v-show="canChooseRun && runOpen" :id="runId" class="cmp-run" :class="panelClass" role="group" :aria-label="ariaLabel" :data-testid="testId || undefined" @keydown.esc="closeRun">
    <div class="muted" v-if="runLoading" role="status">모델 목록 불러오는 중…</div>
    <div class="muted" v-else-if="runLoadError" role="alert">{{ runLoadError }} <button class="small" type="button" @click="loadRuns">다시 불러오기</button></div>
    <div class="muted" v-else-if="!runKinds.length">고를 수 있는 실행기가 없습니다 — 내 PC의 Codex·Claude Code 실행기를 연결하면 고를 수 있습니다.</div>
    <template v-else-if="runKind">
      <div class="cmp-run-fields">
        <label>실행기<select :ref="setSelectRef" :value="runDraft.kind" :disabled="disabled" @change="chooseRunKind($event.target.value)">
          <option v-for="k in runKinds" :key="k.id" :value="k.id">{{ requestRunLabel(k.id) }}{{ k.id === 'api' ? ' (사용료 별도)' : '' }}</option>
        </select></label>
        <label>모델<select :value="runDraft.custom ? '*' : runDraft.model" :disabled="disabled" @change="chooseRunModel($event.target.value)">
          <option value="">연결 기본값{{ runDefault.model ? ' · ' + runDefault.model : '' }}</option>
          <option v-for="item in runKind.models" :key="item.id" :value="item.id">{{ item.label || item.id }}</option>
          <option value="*">직접 입력…</option>
        </select></label>
        <label v-if="runEfforts.length">추론 강도<select :value="runDraft.effort" :disabled="disabled" @change="chooseRunEffort($event.target.value)">
          <option value="">기본값{{ runDraft.model && runModel?.defaultEffort ? ' · ' + runModel.defaultEffort : '' }}</option>
          <option v-for="effort in runEfforts" :key="effort" :value="effort">{{ effort }}</option>
        </select></label>
      </div>
      <label v-if="runDraft.custom">모델 ID<input v-model.trim="runDraft.model" :disabled="disabled" maxlength="200" autocomplete="off" spellcheck="false" @input="runDraft.effort=''"/></label>
      <div v-if="runError" class="warn" role="alert">{{ runError }}</div>
      <div v-else class="muted">{{ runNote }}</div>
    </template>
  </div>`,
  setup(props) {
    const setSelectRef = (el) => { props.rm.runSelect.value = el; };
    return { ...props.rm, setSelectRef };
  },
};
