// [hwpx-cowork] 2026-12-29 PowerPoint 문서 탭(genoffice-view.js)의 튜토리얼 안내.
// 안내 카드·진행 저장·다시 하기는 HWPX 와 같은 실행기(tutorial.js runTour)를 그대로 쓴다. 그 실행기가 문서 store 에서 읽는 것
// (d.s.info·requests·proposals, d.editor.frame, d.closeWindow, d.motion)을 office store 에 맞춰 주고, 단계(tutorial-modules/agency-pptx.js)가
// 오른쪽 'AI 작업' 탭을 다루는 손잡이 d.desk 를 단다. 연습 문서(doc.tutorialSession)가 아니면 아무것도 하지 않는다.
import { ref, computed, watch, onBeforeUnmount } from '/vendor/vue.esm-browser.prod.js';
import { api, state, toast, toastError } from './util.js';
import { nextTutorialId } from './tutorial-navigation.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function officeTutorial({ props, store, doc, frame, frameKey, bridge, refresh, saveEditor, text, atts, tab, pickTab, busy, sending }) {
  const on = computed(() => !!doc.value?.tutorialSession && !!doc.value?.tutorialGuided);
  const paused = ref(false); const saving = ref(false); const step = ref(null); const items = ref([]);
  const next = computed(() => nextTutorialId(doc.value?.tutorialId, items.value));
  let tour = null; let mod = null; let closed = false; let started = false; let generation = 0;

  // ── 실행기가 읽는 store 칸(HWPX 문서 store 와 같은 이름) ──
  store.closeWindow ||= () => {};
  store.editor ||= { frame: () => frame.value, get ready() { return !!bridge()?.state; }, loading: false, dirty: false, baseVersion: Infinity };
  watch(busy, (v) => { store.s.busy = v; }, { immediate: true, flush: 'sync' });
  watch(sending, (v) => { store.s.sending = v; }, { immediate: true, flush: 'sync' });
  store.desk = {
    pickTab: (id) => pickTab(id), tab: () => tab.value, setStep: (id) => { step.value = id; },
    /** 이 문서의 첨부함에서 이름이 같은 자료를 요청에 붙인다(이미 붙었으면 그대로) */
    attach: (name) => { const a = (store.s.attachments || []).find((x) => x.name === name); if (a && !atts.value.includes(a.aid)) atts.value.push(a.aid); return !!a; },
    clear: () => { text.value = ''; atts.value = []; },
  };

  async function catalog() {
    const value = await api('/api/tutorial'); items.value = value.items || [];
    if (state.me) state.me.tutorialIntroRequired = !!value.introRequired;
  }
  async function start({ showIntro = false, resume = false } = {}) {
    const mine = ++generation; const stale = () => closed || !props.active || !on.value || mine !== generation;
    // 편집기가 이 문서를 연 뒤에 안내한다(길어야 30초 — 늦으면 [튜토리얼 계속하기]로)
    for (let k = 0; k < 150 && bridge()?.state?.version == null && !stale(); k++) await sleep(200);
    if (stale()) { if (!tour) started = false; return; }
    mod ||= await import('./tutorial.js');
    await catalog().catch(() => { items.value = []; });
    if (stale()) { if (!tour) started = false; return; }
    const saved = mod.tourState(props.id);
    if (saved?.ctx?.guidePaused && !resume) { paused.value = true; return; }
    if (saved?.ctx) saved.ctx.guidePaused = false;
    paused.value = false; tour?.stop();
    tour = mod.runTour({
      d: store, docId: props.id, host: frame.value?.closest('.gof') || document, topBar: document.querySelector('[data-testid="office-primary-row"]'),
      me: state.me, config: state.config, showIntro, onComplete: complete,
      onReload: () => { tour = null; void reopen(); },
      onRestore: async () => { tour = null; await reopen(); },
      onNext: next.value ? startNext : null,
      onEnd: ({ done }) => { tour = null; step.value = null; paused.value = !done; if (!done) toast('안내를 닫았습니다. 자유롭게 써 본 뒤 [튜토리얼 계속하기]로 이어가세요.'); },
    });
  }
  /** 되돌린 문서를 다시 열고 그 단계부터 안내를 잇는다 */
  async function reopen() {
    store.desk.clear(); step.value = null; frameKey.value++;
    await refresh();
    try { await mod.loadTour(props.id); await start({ resume: true }); }
    catch (e) { paused.value = true; toastError(e, '튜토리얼 안내를 다시 열지 못했습니다: '); }
  }
  async function open() {
    try { mod ||= await import('./tutorial.js'); tour?.stop(); tour = null; await mod.loadTour(props.id); await start({ resume: true }); }
    catch (e) { paused.value = true; toastError(e, '튜토리얼 안내를 다시 열지 못했습니다: '); }
  }
  async function complete() {
    if (saving.value) return false;
    saving.value = true;
    try {
      await saveEditor();
      await api(`/api/tutorial/${props.id}/complete`, { method: 'POST', body: {} });
      mod?.clearTour(props.id); tour?.stop({ save: false }); tour = null; step.value = null;
      await catalog().catch(() => {});
      await refresh();
      toast('튜토리얼을 완료해 내 문서함에 저장했습니다');
      return true;
    } catch (e) { toastError(e, '튜토리얼을 저장하지 못했습니다: '); return false; } finally { saving.value = false; }
  }
  async function startNext() {
    try {
      await catalog();
      if (!next.value) { location.hash = '#/tutorial'; return; }
      const r = await api('/api/tutorial/start', { method: 'POST', body: { tutorialId: next.value } });
      mod?.saveTour(r.guided ? { docId: r.docId, i: 0 } : null);
      location.hash = `#/doc/${r.docId}`;
    } catch (e) { toastError(e, '다음 튜토리얼을 열지 못했습니다: '); }
  }
  // 연습 문서를 처음 열었을 때 한 번, 다른 탭에 갔다 오면 멈춘 자리에서 다시
  watch(() => [on.value, props.active], async ([yes, active]) => {
    if (!active) { if (tour) { tour.stop(); tour = null; started = false; } return; }
    if (!yes || started || tour) return;
    started = true;
    try {
      mod ||= await import('./tutorial.js'); await mod.loadTour(props.id);
      const showIntro = state.tutorialIntroDocId === props.id; const resume = state.tutorialResumeDocId === props.id;
      if (showIntro) state.tutorialIntroDocId = null;
      if (resume) state.tutorialResumeDocId = null;
      await start({ showIntro, resume });
    } catch (e) { paused.value = true; toastError(e, '안내 진행 정보를 읽지 못했습니다: '); }
  }, { immediate: true });
  onBeforeUnmount(() => { closed = true; generation++; try { tour?.stop(); } catch { /* 없음 */ } if (on.value) mod?.flushTour(props.id).catch(() => {}); });

  return { on, paused, saving, step, open, complete };
}
