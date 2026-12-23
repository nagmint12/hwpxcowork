// 별도 반영 효과 스튜디오 설정 모달(테마 갤러리 · 세부 커스터마이징 · 실시간 미니 스테이지 시연)
import { ref, computed, onMounted, onBeforeUnmount, nextTick } from '/vendor/vue.esm-browser.prod.js';
import { motionPrefs, chooseMotion, previewURL } from './preferences.js';
import { PALETTES, DEFAULT_OPTIONS, EFFECT_OPTIONS, OBJECT_STYLE_OPTIONS, SPEED_MIN, SPEED_MAX, installed } from './contract.js';
import { loadThemePack, decorate, scaleMs } from './runtime.js';
import { FRAME_CSS, TOP_CSS, playThemeFinish, makeCursor, makeTextCovers, peelTextCovers } from './basic/theme.js';
import { play, tr, wait, FADE, travelMs, sweepMs } from './geometry.js';
import { domGlyphs, prepareTextTransition } from './text-transition.js';
import { prepareAutoDrawSvg, playObjectFlow, buildTableSvgFromDom } from './object-draw.js';

const DEMO_FIGURE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 84">
  <rect x="2" y="2" width="316" height="80" rx="6" fill="#f8fafd" stroke="#cbd5e1" stroke-width="1.2"/>
  <rect x="12" y="14" width="78" height="56" rx="5" fill="#eef4ff" stroke="#3b82f6" stroke-width="1.6"/>
  <rect x="12" y="14" width="78" height="17" rx="5" fill="#3b82f6"/>
  <text x="51" y="26" text-anchor="middle" font-size="8.5" font-weight="700" fill="#ffffff">1 · 접수</text>
  <text x="51" y="48" text-anchor="middle" font-size="8" fill="#1e293b">자동 추출</text>
  <text x="51" y="61" text-anchor="middle" font-size="7.5" fill="#64748b">OCR 분류</text>
  <path d="M93 42 L114 42" fill="none" stroke="#64748b" stroke-width="1.6"/>
  <path d="M109 38 L115 42 L109 46" fill="none" stroke="#64748b" stroke-width="1.6"/>
  <rect x="119" y="10" width="84" height="64" rx="6" fill="#f5f2ff" stroke="#7c5cff" stroke-width="1.8"/>
  <rect x="119" y="10" width="84" height="18" rx="6" fill="#7c5cff"/>
  <text x="161" y="22.5" text-anchor="middle" font-size="8.5" font-weight="700" fill="#ffffff">2 · AI 분석</text>
  <text x="161" y="46" text-anchor="middle" font-size="8.5" font-weight="700" fill="#4c1d95">초안 제시</text>
  <text x="161" y="61" text-anchor="middle" font-size="7.5" fill="#475569">근거 연결</text>
  <path d="M206 42 L227 42" fill="none" stroke="#64748b" stroke-width="1.6"/>
  <path d="M222 38 L228 42 L222 46" fill="none" stroke="#64748b" stroke-width="1.6"/>
  <rect x="232" y="14" width="76" height="56" rx="5" fill="#ecfdf5" stroke="#10b981" stroke-width="1.6"/>
  <rect x="232" y="14" width="76" height="17" rx="5" fill="#10b981"/>
  <text x="270" y="26" text-anchor="middle" font-size="8.5" font-weight="700" fill="#ffffff">3 · 반영</text>
  <text x="270" y="48" text-anchor="middle" font-size="8" fill="#064e3b">검토 승인</text>
  <text x="270" y="61" text-anchor="middle" font-size="7.5" fill="#047857">이력 기록</text>
</svg>`;

const STUDIO_CSS = `
.ms-backdrop {
  position: fixed; inset: 0; z-index: 9600;
  display: flex; align-items: center; justify-content: center;
  padding: 18px;
  background: rgba(15, 23, 42, .52);
  -webkit-backdrop-filter: blur(6px); backdrop-filter: blur(6px);
}
.ms-dialog {
  width: min(1040px, 100%);
  max-height: min(88vh, 820px);
  display: flex; flex-direction: column;
  background: var(--panel, #fff);
  color: var(--text, #1f2933);
  border: 1px solid var(--line, #dde1e6);
  border-radius: 16px;
  box-shadow: 0 24px 64px rgba(15, 23, 42, .34), 0 4px 16px rgba(15, 23, 42, .12);
  overflow: hidden;
  font-family: var(--font, "Pretendard", "Malgun Gothic", sans-serif);
}
.ms-head {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 14px 20px;
  border-bottom: 1px solid var(--line, #dde1e6);
  background: var(--surface-muted, #f6f8fb);
}
.ms-head-title { display: flex; align-items: center; gap: 10px; min-width: 0; }
.ms-badge {
  display: inline-flex; align-items: center; justify-content: center;
  width: 32px; height: 32px; border-radius: 9px;
  background: linear-gradient(135deg, #6366f1, #8b5cf6 55%, #ec4899);
  color: #fff; font-size: 15px; flex: none;
  box-shadow: 0 4px 12px rgba(99, 102, 241, .35);
}
.ms-head h2 { margin: 0; font-size: 15px; font-weight: 700; letter-spacing: -.01em; }
.ms-head p { margin: 2px 0 0; font-size: 12px; color: var(--muted, #6b7480); }
.ms-body {
  display: grid; grid-template-columns: 356px 1fr;
  min-height: 0; flex: 1; overflow: hidden;
}
.ms-preview-col {
  display: flex; flex-direction: column; gap: 12px;
  padding: 16px;
  border-right: 1px solid var(--line, #dde1e6);
  background: var(--bg, #f4f5f7);
  overflow-y: auto;
}
.ms-stage-wrap {
  position: relative;
  border-radius: 12px;
  background: #fff;
  color: #1e293b;
  border: 1px solid #d7dde6;
  box-shadow: 0 8px 24px rgba(15, 23, 42, .08);
  padding: 14px 16px 16px;
  min-height: 256px;
  overflow: hidden;
  user-select: none;
}
.ms-stage-bar {
  display: flex; align-items: center; justify-content: space-between;
  padding-bottom: 8px; margin-bottom: 10px;
  border-bottom: 1px solid #e9edf3;
  font-size: 10.5px; color: #64748b;
}
.ms-stage-tool {
  display: inline-flex; align-items: center; gap: 5px;
  padding: 2px 7px; border-radius: 4px;
  background: #f1f5f9; color: #334155; font-weight: 600;
  border: 1px solid #e2e8f0;
}
.ms-doc-line {
  position: relative;
  font-size: 12px; line-height: 1.65; color: #1e293b;
  margin: 0 0 8px; padding: 2px 4px; border-radius: 3px;
}
.ms-doc-sub {
  position: relative;
  font-size: 11px; line-height: 1.55; color: #475569;
  margin: 0 0 10px; padding: 2px 4px;
}
.ms-doc-tbl {
  position: relative; width: 100%; border-collapse: collapse;
  font-size: 10.5px; margin-top: 4px;
}
.ms-doc-tbl th, .ms-doc-tbl td {
  border: 1px solid #cbd5e1; padding: 4px 6px; text-align: left;
}
.ms-doc-tbl th { background: #f8fafc; font-weight: 700; color: #334155; }
.ms-doc-fig { position: relative; width: 100%; margin-top: 4px; }
.ms-doc-fig svg { display: block; width: 100%; height: auto; }
.ms-fx-layer {
  position: absolute; inset: 0; pointer-events: none; z-index: 12; overflow: hidden;
}
.ms-fx-layer .cfx-g { position: absolute; left: 0; top: 0; width: 0; height: 0; }
.ms-fx-layer .cfx-g > * { position: absolute; box-sizing: border-box; pointer-events: none; }
.ms-demo-btns {
  display: grid; grid-template-columns: repeat(2, 1fr); gap: 6px;
}
.ms-demo-btns button {
  justify-content: center; font-size: 11.5px; font-weight: 600;
  padding: 6px 8px; border-radius: 8px;
}
.ms-demo-btns .ms-btn-primary {
  grid-column: 1 / -1;
  background: var(--accent, #1f5fbf); color: var(--on-accent, #fff); border-color: transparent;
}
.ms-demo-meta {
  display: flex; flex-wrap: wrap; gap: 6px;
  font-size: 11px; color: var(--muted, #6b7480);
}
.ms-demo-chip {
  padding: 2px 8px; border-radius: 999px;
  background: var(--panel, #fff); border: 1px solid var(--line, #dde1e6);
}
.ms-controls-col {
  display: flex; flex-direction: column; min-height: 0; overflow-y: auto;
  padding: 16px 20px 20px; gap: 18px;
}
.ms-section h3 {
  margin: 0 0 8px; font-size: 12.5px; font-weight: 700;
  color: var(--text, #1f2933); display: flex; align-items: center; gap: 6px;
}
.ms-section h3 small { font-weight: 500; color: var(--muted, #6b7480); font-size: 11px; }
.ms-seg {
  display: inline-flex; flex-wrap: wrap; gap: 4px;
  padding: 3px; border-radius: 10px;
  background: var(--surface-muted, #f1f3f7);
  border: 1px solid var(--line, #dde1e6);
}
.ms-seg button {
  border: 0; background: transparent; border-radius: 7px;
  padding: 5px 11px; font-size: 12px; font-weight: 600;
  color: var(--muted, #5c6573);
}
.ms-seg button.on {
  background: var(--panel, #fff); color: var(--text, #1f2933);
  box-shadow: 0 1px 4px rgba(15, 23, 42, .12);
}
.ms-gallery {
  display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px;
}
.ms-card {
  display: grid; grid-template-columns: 76px 1fr; gap: 10px; align-items: center;
  padding: 8px 10px; border-radius: 11px; text-align: left;
  border: 1.5px solid var(--line, #dde1e6);
  background: var(--panel, #fff);
  transition: border-color .14s, transform .14s, box-shadow .14s;
  white-space: normal;
}
.ms-card:hover { border-color: var(--accent, #1f5fbf); transform: translateY(-1px); }
.ms-card.on {
  border-color: var(--accent, #1f5fbf);
  background: var(--accent-soft, #eef4ff);
  box-shadow: 0 0 0 2px rgba(99, 102, 241, .16);
}
.ms-card img {
  width: 76px; height: 36px; border-radius: 6px; display: block;
  border: 1px solid rgba(15, 23, 42, .08); background: #fff;
}
.ms-card-meta { min-width: 0; }
.ms-card-top { display: flex; align-items: center; gap: 5px; margin-bottom: 2px; }
.ms-card-name { font-size: 12.5px; font-weight: 700; color: var(--text, #1f2933); }
.ms-card-tag {
  font-size: 10px; font-weight: 600; padding: 1px 6px; border-radius: 999px;
  background: var(--surface-muted, #eef1f6); color: var(--muted, #5b6575);
}
.ms-card-desc { font-size: 11px; line-height: 1.38; color: var(--muted, #64748b); }
.ms-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.ms-field { display: flex; flex-direction: column; gap: 6px; }
.ms-field-label { font-size: 11.5px; font-weight: 600; color: var(--text, #334155); display: flex; justify-content: space-between; align-items: center; }
.ms-swatches { display: flex; flex-wrap: wrap; gap: 6px; }
.ms-swatch {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 4px 9px; border-radius: 999px; font-size: 11.5px; font-weight: 600;
  border: 1.5px solid var(--line, #dde1e6); background: var(--panel, #fff);
}
.ms-swatch.on { border-color: var(--accent, #1f5fbf); background: var(--accent-soft, #eef4ff); }
.ms-swatch i { width: 13px; height: 13px; border-radius: 50%; display: block; flex: none; box-shadow: inset 0 0 0 1px rgba(0,0,0,.12); }
.ms-toggles { display: flex; flex-wrap: wrap; gap: 7px; }
.ms-toggle {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 5px 10px; border-radius: 8px; font-size: 11.5px; font-weight: 600;
  border: 1px solid var(--line, #dde1e6); background: var(--panel, #fff);
  cursor: pointer; user-select: none;
}
.ms-toggle.on { border-color: var(--accent, #1f5fbf); background: var(--accent-soft, #eef4ff); color: var(--accent, #1f5fbf); }
.ms-toggle input { width: auto; margin: 0; }
.ms-range-row { display: flex; align-items: center; gap: 8px; }
.ms-range-row input[type="range"] { flex: 1; padding: 0; border: 0; accent-color: var(--accent, #1f5fbf); }
.ms-foot {
  display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
  padding: 12px 20px;
  border-top: 1px solid var(--line, #dde1e6);
  background: var(--surface-muted, #f6f8fb);
}
.ms-foot-left, .ms-foot-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
@media (max-width: 820px) {
  .ms-backdrop { padding: 8px; }
  .ms-body { grid-template-columns: 1fr; overflow-y: auto; }
  .ms-preview-col { border-right: 0; border-bottom: 1px solid var(--line, #dde1e6); overflow-y: visible; }
  .ms-controls-col { overflow-y: visible; }
  .ms-gallery, .ms-grid-2 { grid-template-columns: 1fr; }
}
@media (max-width: 820px) and (min-height: 600px) {
  .ms-body { display:flex; flex-direction:column; overflow:hidden; }
  .ms-preview-col { flex:none; gap:6px; padding:8px 12px; }
  .ms-stage-wrap { padding:8px 12px; min-height:0; }
  .ms-stage-bar { padding-bottom:4px; margin-bottom:5px; }
  .ms-doc-line, .ms-doc-sub { margin-bottom:4px; }
  /* 2026-12-07 UI 점검 24번: 가로로 넘기는 줄은 오른쪽 단추가 잘려 보였다 — 줄을 바꿔 모두 보이게 */
  .ms-demo-btns { display:flex; flex-wrap:wrap; gap:4px; }
  .ms-demo-btns button { flex:1 1 auto; padding:5px 8px; white-space:nowrap; }
  .ms-controls-col { min-height:0; overflow-y:auto; overscroll-behavior:contain; }
}
`;

const CAT_BY_ID = new Map(installed.map(t => [t.id, t.category]));

function ensureStudioStyle() {
  if (!document.getElementById('cowork-fx-top-style')) {
    const st = document.createElement('style'); st.id = 'cowork-fx-top-style'; st.textContent = TOP_CSS; document.head.append(st);
  }
  if (!document.getElementById('cowork-fx-preview-frame-style')) {
    const st = document.createElement('style'); st.id = 'cowork-fx-preview-frame-style'; st.textContent = FRAME_CSS; document.head.append(st);
  }
  if (!document.getElementById('hwpx-motion-studio-style')) {
    const st = document.createElement('style'); st.id = 'hwpx-motion-studio-style'; st.textContent = STUDIO_CSS; document.head.append(st);
  }
}

export const MotionStudioDialog = {
  setup() {
    const open = ref(false);
    const prefs = ref(motionPrefs());
    const autoPreview = ref(true);
    const fxLayer = ref(null);
    const line1El = ref(null);
    const line2El = ref(null);
    const tblEl = ref(null);
    const figEl = ref(null);
    const toolBtnEl = ref(null);
    const sampleState = ref({ replaced: false, mode: 'table', statusText: '테마나 옵션을 바꾸면 바로 시연됩니다.' });
    let runSeq = 0;

    const refresh = () => { prefs.value = { ...motionPrefs() }; };
    const onOpen = () => {
      ensureStudioStyle();
      refresh();
      open.value = true;
      nextTick(() => { void runDemo('apply'); });
    };
    const onKey = (e) => { if (open.value && e.key === 'Escape') { e.preventDefault(); open.value = false; } };

    onMounted(() => {
      window.addEventListener('hwpx-motion', refresh);
      window.addEventListener('hwpx-motion-studio-open', onOpen);
      window.addEventListener('keydown', onKey);
    });
    onBeforeUnmount(() => {
      window.removeEventListener('hwpx-motion', refresh);
      window.removeEventListener('hwpx-motion-studio-open', onOpen);
      window.removeEventListener('keydown', onKey);
    });

    const opts = computed(() => prefs.value.options || DEFAULT_OPTIONS);
    const activeThemeObj = computed(() => prefs.value.themes.find(t => t.id === prefs.value.theme) || prefs.value.themes[0]);
    const categoryOf = (t) => t.category || CAT_BY_ID.get(t.id) || '테마';

    function update(patch, previewKind = 'apply') {
      void chooseMotion(patch);
      if (autoPreview.value && open.value) {
        nextTick(() => { void runDemo(previewKind); });
      }
    }
    function setOpt(key, val, previewKind = 'apply') {
      update({ options: { [key]: val } }, previewKind);
    }
    function resetAll() {
      update({ resetOptions: true }, 'apply');
    }

    function relRect(el) {
      const st = fxLayer.value?.getBoundingClientRect();
      const r = el?.getBoundingClientRect();
      if (!st || !r || !r.width || !r.height) return null;
      return { x: r.left - st.left, y: r.top - st.top, w: r.width, h: r.height };
    }

    async function runDemo(kind = 'apply') {
      const my = ++runSeq;
      const layer = fxLayer.value;
      if (!layer) return;
      layer.innerHTML = '';
      const p = motionPrefs();
      const curOpts = p.options || DEFAULT_OPTIONS;
      const st = p.strength;
      if (st === 'off') {
        sampleState.value = { replaced: kind === 'apply', statusText: '모션이 꺼져 있습니다(즉시 반영).' };
        return;
      }
      const pack = await loadThemePack(p.theme);
      if (my !== runSeq || !open.value || !fxLayer.value) return;

      const sMs = (ms) => scaleMs(ms, curOpts);
      const lettering = st === 'full' && (curOpts.morph || curOpts.typing) && (kind === 'apply' || kind === 'batch');
      let previous;
      if (lettering) {
        sampleState.value = { replaced:false, statusText:'수정 전 문장' };
        await nextTick();
        if (my !== runSeq || !open.value) return;
        previous = [line1El.value,line2El.value].map(el => domGlyphs(el,layer));
      }
      const targetEl = kind === 'figure' ? figEl.value : kind === 'table' ? tblEl.value : line1El.value;
      if (kind === 'figure' || kind === 'table') {
        sampleState.value = { ...sampleState.value, mode: kind };
        await nextTick();
        if (my !== runSeq || !open.value) return;
      }
      const r1 = relRect(kind === 'figure' ? figEl.value : kind === 'table' ? tblEl.value : line1El.value);
      if (!r1) return;

      const g = document.createElement('div');
      g.className = 'cfx-g';
      g.style.setProperty('--cfx-rgb', '124,92,255');
      const isObjDemo = kind === 'table' || kind === 'figure';
      const s = { pack, textEffect: lettering, o2: { st, opts: curOpts }, scene: isObjDemo ? 'create' : 'replace', g, dead: false };
      decorate(g, s);
      layer.append(g);

      const mkBox = (cls, r) => {
        const b = document.createElement('i');
        b.className = cls;
        Object.assign(b.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
        g.append(b);
        return b;
      };

      if (kind === 'fail') {
        sampleState.value = { replaced: false, statusText: '반영 실패(그새 문서가 바뀜): 커서는 움직이지 않고 경고 틀과 되돌림 배지만 표시됩니다.' };
        const lock = mkBox('cfx-lock cfx-err', { x: r1.x - 2, y: r1.y - 2, w: r1.w + 4, h: r1.h + 4 });
        if (st === 'full' && curOpts.failStyle !== 'badge') {
          play(lock, [{ transform: 'translateX(0)' }, { transform: 'translateX(-6px)', offset: .2 }, { transform: 'translateX(6px)', offset: .4 }, { transform: 'translateX(-4px)', offset: .6 }, { transform: 'translateX(3px)', offset: .8 }, { transform: 'translateX(0)' }], { duration: sMs(400), fill: 'none' });
        }
        const b = document.createElement('b'); b.className = 'cfx-stamp cfx-err'; b.textContent = '⚠ 반영 실패 · 되돌림';
        Object.assign(b.style, { left: `${r1.x + 4}px`, top: `${Math.max(4, r1.y - 22)}px` });
        g.append(b);
        play(b, [{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'translateY(-2px)', offset: .16 }, { opacity: 1, offset: .8 }, { opacity: 0 }], { duration: sMs(1600) });
        await wait(sMs(1400));
        if (my === runSeq) { await play(lock, FADE, { duration: sMs(240) }); g.remove(); }
        return;
      }

      if (kind === 'reject') {
        if (curOpts.rejectStyle === 'off') {
          sampleState.value = { replaced: false, statusText: '거절 효과가 꺼져 있습니다.' };
          g.remove(); return;
        }
        sampleState.value = { replaced: false, statusText: '거절: 마우스 커서 없이 제안 영역이 정리됩니다.' };
        const hl = mkBox(st === 'full' ? 'cfx-hl' : 'cfx-lock cfx-rej', r1);
        if (st === 'full') {
          if (curOpts.rejectStyle === 'fade' || (curOpts.rejectStyle === 'theme' && p.theme === 'zen')) {
            await play(hl, [{ opacity: 1 }, { opacity: 0, transform: 'translateY(-3px)' }], { duration: sMs(300) });
          } else {
            const ln = document.createElement('b'); ln.className = 'cfx-strike'; hl.append(ln);
            await play(ln, [{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: sMs(180), easing: 'cubic-bezier(.16,1,.3,1)' });
            if (p.theme === 'ink' && curOpts.rejectStyle === 'theme') {
              const ln2 = document.createElement('b'); ln2.className = 'cfx-strike cfx-ink-s2'; hl.append(ln2);
              await play(ln2, [{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: sMs(140) });
            }
            if (my !== runSeq) return;
            await play(hl, [{ opacity: 1, transform: 'scaleY(1)' }, { opacity: 0, transform: 'scaleY(.14)' }], { duration: sMs(230), easing: 'ease-in' });
          }
        } else {
          const ln = document.createElement('b'); ln.className = 'cfx-strike cfx-on'; hl.append(ln);
          const b = document.createElement('b'); b.className = 'cfx-stamp cfx-rej'; b.textContent = '✕ 거절됨';
          Object.assign(b.style, { left: `${r1.x + 4}px`, top: `${Math.max(4, r1.y - 22)}px` });
          g.append(b);
          play(b, [{ opacity: 0 }, { opacity: 1, offset: .15 }, { opacity: 1, offset: .82 }, { opacity: 0 }], { duration: sMs(1500) });
          await wait(sMs(1250));
          if (my === runSeq) await play(hl, FADE, { duration: sMs(260) });
        }
        if (my === runSeq) g.remove();
        return;
      }

      // Apply / Table / Figure / Batch
      const objStyle = curOpts.objectStyle || 'flow';
      const objLabel = OBJECT_STYLE_OPTIONS.find(o => o.id === objStyle)?.label || objStyle;
      sampleState.value = {
        replaced: true, batch: kind === 'batch', mode: kind === 'figure' ? 'figure' : 'table',
        statusText: st === 'reduced'
          ? '동작 줄이기(오피스형): 움직임 없이 차분한 완료 틀과 배지로 알립니다.'
          : `${activeThemeObj.value?.name || p.theme} · ${curOpts.speed.toFixed(2).replace(/\.00$/, '')}× · ${kind === 'figure' ? `그림(SVG) · ${objLabel}` : kind === 'table' ? `표 생성 · ${objLabel}` : kind === 'batch' ? '멀티 커서 동시 반영' : '본문 교체 시연'}`,
      };
      await nextTick();
      if (my !== runSeq || !open.value) return;

      if (st === 'reduced') {
        const lk = mkBox('cfx-lock cfx-ok cfx-still', { x: r1.x - 2, y: r1.y - 2, w: r1.w + 4, h: r1.h + 4 });
        const b = document.createElement('b'); b.className = 'cfx-stamp cfx-ok'; b.textContent = '✓ 문서에 적용됨';
        Object.assign(b.style, { left: `${r1.x + 4}px`, top: `${Math.max(4, r1.y - 22)}px` });
        g.append(b);
        play(b, [{ opacity: 0 }, { opacity: 1, offset: .12 }, { opacity: 1, offset: .82 }, { opacity: 0 }], { duration: sMs(1600) });
        await wait(sMs(1300));
        if (my === runSeq) { await play(lk, FADE, { duration: sMs(280) }); g.remove(); }
        return;
      }

      const liveTarget = kind === 'figure' ? figEl.value : kind === 'table' ? tblEl.value : line1El.value;
      const targets = (kind === 'batch' ? [line1El.value, line2El.value] : [liveTarget]).map(relRect).filter(Boolean);
      if (!targets.length) return;
      const lbl = curOpts.label === 'off' ? '' : curOpts.label === 'action' ? '반영' : 'AI · 반영';

      // 표·그림 개체 드로잉 시연 (플로우 드로잉 / 제자리 드로잉)
      if (isObjDemo && objStyle !== 'mask') {
        const rect = targets[0];
        const svgSrc = kind === 'figure' ? DEMO_FIGURE_SVG : buildTableSvgFromDom(tblEl.value);
        const flow = objStyle === 'flow';
        const prepared = svgSrc ? prepareAutoDrawSvg(svgSrc, {
          speed: curOpts.speed, targetDoc: document, detectBars: kind !== 'table', flow,
        }) : null;
        if (prepared) {
          const paper = mkBox('cfx-obj-paper', { x: rect.x - 2, y: rect.y - 2, w: rect.w + 4, h: rect.h + 4 });
          const outline = flow ? null : mkBox('cfx-obj-outline', { x: rect.x - 3, y: rect.y - 3, w: rect.w + 6, h: rect.h + 6 });
          const stage = document.createElement('div');
          stage.className = `cfx-obj-stage ${objStyle === 'flow' ? 'cfx-obj-flow' : 'cfx-obj-inplace'}`;
          stage.dataset.objectStyle = objStyle;
          decorate(stage, s);
          stage.append(prepared.svg);
          Object.assign(stage.style, { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.w}px`, height: `${rect.h}px` });
          g.append(stage);

          const drawMs = prepared.drawEndMs;
          const endPt = { x: rect.x + rect.w, y: rect.y + rect.h };
          const move = flow ? playObjectFlow(stage, layer, curOpts.speed) : null;
          prepared.svg.classList.add('cfx-go');
          await Promise.all([move, wait(drawMs)]);
          if (my !== runSeq || !g.isConnected) return;
          if (flow) paper.remove();
          const fadeDur = sMs(200);
          await Promise.all([
            play(stage, [{ opacity: 1 }, { opacity: 0 }], { duration: fadeDur, easing: 'ease-out' }),
            ...[paper, outline].filter(n => n?.isConnected).map(n =>
              play(n, [{ opacity: 1 }, { opacity: 0 }], { duration: fadeDur, easing: 'ease-out' })),
          ]);
          stage.remove(); paper.remove(); outline?.remove();
          if (my !== runSeq) return;
          const done = mkBox('cfx-done cfx-frame', rect);
          play(done, [{ opacity: 0 }, { opacity: 1, offset: .14 }, { opacity: 1, offset: .74 }, { opacity: 0 }], { duration: sMs(1150) });
          if (curOpts.stamp !== false) {
            const mk = mkBox('cfx-mk', { x: rect.x + rect.w - 14, y: rect.y - 8, w: 16, h: 16 });
            mk.textContent = '✓';
            play(mk, [{ transform: 'scale(.3)', opacity: 0 }, { transform: 'scale(1.25)', opacity: 1, offset: .55 }, { transform: 'scale(1)', opacity: 1 }], { duration: sMs(260) });
          }
          playThemeFinish(s, endPt);
          await wait(sMs(1250));
          if (my === runSeq) g.remove();
          return;
        }
      }

      await Promise.all(targets.map(async (rect, idx) => {
        if (my !== runSeq) return;
        const element = idx ? line2El.value : line1El.value;
        const textStage = lettering && prepareTextTransition(g,previous[idx],domGlyphs(element,layer),curOpts);
        const wash = textStage ? null : mkBox('cfx-wash', rect);
        // 글자 모핑·타이핑: 글자 가리개(바탕색) 위에 바뀌는 글자 조각만 덮는 테마 덮개(이중 레이어 — 편집기와 같은 길)
        const textCovers = textStage ? makeTextCovers(s, textStage.spans || [], mkBox) : [];
        if (idx > 0) await wait(sMs(120));
        if (my !== runSeq || !g.isConnected) return;
        if (wash && p.theme === 'prism') {
          const ray = document.createElement('i'); ray.className = 'cfx-prism-ray'; wash.append(ray);
          play(ray, [{ transform: 'translateX(-110%) skewX(-22deg)', opacity: 0 }, { transform: 'translateX(40%) skewX(-22deg)', opacity: .95, offset: .45 }, { transform: 'translateX(230%) skewX(-22deg)', opacity: 0 }], { duration: sMs(520) });
        } else if (wash && p.theme === 'zen') {
          const beam = document.createElement('i'); beam.className = 'cfx-zen-beam'; wash.append(beam);
          play(beam, [{ left: '0%', opacity: .95 }, { left: '100%', opacity: .15 }], { duration: sMs(440) });
        } else if (wash && p.theme === 'marker') {
          const edge = document.createElement('i'); edge.className = 'cfx-marker-edge'; wash.append(edge);
          play(edge, [{ left: '0%', opacity: .95 }, { left: '100%', opacity: .25 }], { duration: sMs(460) });
        } else if (wash && p.theme === 'silk') {
          const ribbon = document.createElement('i'); ribbon.className = 'cfx-silk-ribbon'; wash.append(ribbon);
          play(ribbon, [{ left: '-8%', opacity: .2 }, { left: '46%', opacity: 1, offset: .48 }, { left: '104%', opacity: .1 }], { duration: sMs(460) });
        }
        let cur = null;
        if (curOpts.cursor !== 'none') {
          cur = makeCursor(document, '124,92,255', lbl, curOpts);
          decorate(cur, s);
          g.append(cur);
          const start = textStage?.start || { x:rect.x, y:rect.y + rect.h*.5 };
          const from = {x:Math.min(layer.clientWidth-16,rect.x+rect.w*.75),y:Math.max(8,rect.y-20)};
          if (my !== runSeq || !cur.isConnected) return;
          await play(cur, [{ transform:tr(from), opacity:0 }, { transform:tr(start), opacity:1 }],
            { duration:sMs(travelMs(from,start)), easing:'cubic-bezier(.42,0,.22,1)' });
        }
        if (my !== runSeq) return;

        const dur = sMs(sweepMs([rect]));
        const easing = p.theme === 'kinetic' ? 'cubic-bezier(.34,1.35,.64,1)' : 'cubic-bezier(.22,1,.36,1)';
        const jobs = [];
        if (textStage) {
          jobs.push(textStage.reveal(cur, textCovers.length ? () => peelTextCovers(s, textCovers, textStage.spans || []) : null));
        } else {
          jobs.push(play(wash, [{ clipPath: 'inset(0 0 0 0)', opacity: 1 }, { clipPath: 'inset(0 0 0 100%)', opacity: 0 }], { duration: dur, easing, fill: 'both' }));
        }
        const endPt = textStage?.end || { x: rect.x + rect.w, y: rect.y + rect.h * (isObjDemo ? 1 : .5) };
        if (cur && !textStage) {
          jobs.push(play(cur, [{ transform: tr({ x: rect.x, y: rect.y + rect.h * 0.5 }) }, { transform: tr(endPt) }], { duration: dur, easing }));
        }
        await Promise.all(jobs);
        wash?.remove();
        if (my !== runSeq) return;

        const done = mkBox(isObjDemo ? 'cfx-done cfx-frame' : 'cfx-done', rect);
        play(done, [{ opacity: 0 }, { opacity: 1, offset: .14 }, { opacity: 1, offset: .74 }, { opacity: 0 }], { duration: sMs(1150) });
        if (curOpts.stamp !== false) {
          const mk = mkBox('cfx-mk', { x: rect.x + rect.w - 14, y: rect.y - 8, w: 16, h: 16 });
          mk.textContent = '✓';
          play(mk, [{ transform: 'scale(.3)', opacity: 0 }, { transform: 'scale(1.25)', opacity: 1, offset: .55 }, { transform: 'scale(1)', opacity: 1 }], { duration: sMs(260) });
        }
        playThemeFinish({ ...s, textStage }, endPt);
        if (cur) {
          play(cur, [{ transform: tr(endPt), opacity: 1 }, { transform: tr(textStage ? endPt : { x: endPt.x + 10, y: endPt.y - 8 }), opacity: 0 }], { duration: sMs(260), delay: sMs(80) }).then(() => cur.remove());
        }
      }));
      await wait(sMs(1250));
      if (my === runSeq) g.remove();
    }

    return {
      open, prefs, opts, autoPreview, fxLayer, line1El, line2El, tblEl, figEl, toolBtnEl, sampleState, demoFigureSvg: DEMO_FIGURE_SVG,
      activeThemeObj, categoryOf, effects: EFFECT_OPTIONS, objectStyles: OBJECT_STYLE_OPTIONS, speedMin: SPEED_MIN, speedMax: SPEED_MAX,
      previewURL, update, setOpt, resetAll, runDemo,
      palettes: Object.values(PALETTES),
      strengths: [['full', '풀 모션'], ['reduced', '동작 줄이기(오피스)'], ['off', '끔']],
      cursors: [['compact', '표준 19×23'], ['badge', '스튜디오 배지'], ['ring', '광원 링'], ['none', '커서 숨김']],
      labels: [['ai', 'AI · 반영'], ['action', '반영만'], ['off', '숨김']],
      rejectStyles: [['theme', '테마 기본'], ['strike', '가로 취소선'], ['fade', '부드러운 페이드'], ['off', '거절 효과 끔']],
      failStyles: [['shake', '주황 틀 흔들림'], ['badge', '배지만 표시']],
      speeds: [[0.8, '느긋'], [1.3, '표준'], [2, '빠름'], [3, '초고속']],
    };
  },
  template: `<Teleport to="body">
    <div v-if="open" class="ms-backdrop" data-testid="motion-studio-dialog" @pointerdown.self="open = false">
      <section class="ms-dialog" role="dialog" aria-modal="true" aria-labelledby="ms-title">
        <header class="ms-head">
          <div class="ms-head-title">
            <span class="ms-badge" aria-hidden="true">✦</span>
            <div>
              <h2 id="ms-title">반영·거절 효과 스튜디오 설정</h2>
              <p>테마와 속도·커서·색감·시각 효과를 세부적으로 조정합니다. 선택한 설정은 계정에 자동 저장됩니다.</p>
            </div>
          </div>
          <button type="button" class="small" data-testid="motion-studio-close" @click="open = false">닫기</button>
        </header>
        <div class="ms-body">
          <aside class="ms-preview-col">
            <div class="ms-stage-wrap">
              <div class="ms-stage-bar">
                <span>미리보기 문서 · A4</span>
                <span class="ms-stage-tool" ref="toolBtnEl">⊞ 표 삽입</span>
              </div>
              <p class="ms-doc-line" ref="line1El">
                {{ sampleState.replaced ? '2026년 4분기 추진 실적은 전년 동기 대비 18.4% 상승하여 목표치를 초과 달성하였습니다.' : '2026년 4분기 추진 실적은 전년 대비 소폭 상승한 것으로 파악됩니다.' }}
              </p>
              <p class="ms-doc-sub" ref="line2El">{{ sampleState.batch ? '세부 항목별 목표와 실적은 아래 표에서 확인할 수 있습니다.' : '세부 항목별 집행률 및 예산 대비 성과 지표는 아래 요약 표에 정리하였습니다.' }}</p>
              <table v-show="sampleState.mode !== 'figure'" class="ms-doc-tbl" ref="tblEl">
                <thead><tr><th>구분</th><th>목표</th><th>실적</th><th>달성률</th></tr></thead>
                <tbody><tr><td>핵심 과제</td><td>120건</td><td>142건</td><td>118.3%</td></tr></tbody>
              </table>
              <div v-show="sampleState.mode === 'figure'" class="ms-doc-fig" ref="figEl" v-html="demoFigureSvg"></div>
              <div class="ms-fx-layer" ref="fxLayer" aria-hidden="true"></div>
            </div>
            <div class="ms-demo-btns">
              <button type="button" class="primary ms-btn-primary" data-testid="ms-play-apply" @click="runDemo('apply')">▶ 본문 반영 시연</button>
              <button type="button" data-testid="ms-play-figure" @click="runDemo('figure')">🖼 그림(SVG) 시연</button>
              <button type="button" data-testid="ms-play-table" @click="runDemo('table')">⊞ 표 생성 시연</button>
              <button type="button" data-testid="ms-play-batch" @click="runDemo('batch')">⚡ 멀티 커서</button>
              <button type="button" data-testid="ms-play-reject" @click="runDemo('reject')">✕ 거절 시연</button>
              <button type="button" data-testid="ms-play-fail" @click="runDemo('fail')">⚠ 반영 실패 시연</button>
            </div>
            <div class="ms-demo-meta">
              <span class="ms-demo-chip">테마: <b>{{ activeThemeObj?.name || prefs.theme }}</b></span>
              <span class="ms-demo-chip">속도: <b>{{ opts.speed }}×</b></span>
              <label class="check" style="margin-left:auto"><input type="checkbox" v-model="autoPreview">변경 시 즉시 시연</label>
            </div>
            <p class="muted" style="margin:0;font-size:11.5px;line-height:1.45">{{ sampleState.statusText }}</p>
            <p v-if="prefs.message" role="status" class="muted" style="margin:0;color:var(--warn)">{{ prefs.message }}</p>
          </aside>
          <div class="ms-controls-col">
            <section class="ms-section">
              <h3>모션 강도 <small>기기 설정과 무관하게 선택한 강도를 유지합니다</small></h3>
              <div class="ms-seg" role="group" aria-label="모션 강도">
                <button v-for="[id,name] in strengths" :key="id" type="button" :class="{on: prefs.strength===id}" :data-ms-strength="id" @click="update({strength:id})">{{ name }}</button>
              </div>
            </section>
            <section class="ms-section" v-if="prefs.visible">
              <h3>스튜디오 테마 <small>{{ prefs.themes.length }}종 선택 가능</small></h3>
              <div class="ms-gallery" role="radiogroup" aria-label="스튜디오 테마">
                <button v-for="t in prefs.themes" :key="t.id" type="button" class="ms-card" :class="{on: prefs.theme===t.id}" :data-ms-theme="t.id" :aria-checked="prefs.theme===t.id" @click="update({theme:t.id}, 'apply')">
                  <img :src="previewURL(t.id)" width="76" height="36" alt="">
                  <div class="ms-card-meta">
                    <div class="ms-card-top"><span class="ms-card-name">{{ t.name }}</span><span class="ms-card-tag">{{ categoryOf(t) }}</span></div>
                    <div class="ms-card-desc">{{ t.description }}</div>
                  </div>
                </button>
              </div>
            </section>
            <section class="ms-section">
              <h3>반영 동작</h3>
              <div class="ms-toggles">
                <label v-for="e in effects" :key="e.key" class="ms-toggle" :class="{on: opts[e.key]}">
                  <input type="checkbox" :data-ms-option="e.key" :data-ms-typing="e.key==='typing'?'':undefined" :checked="opts[e.key]"
                    @change="setOpt(e.key, $event.target.checked, 'apply')">{{e.label}}
                </label>
              </div>
              <p class="muted">모핑은 같은 글자의 이동을, 타이핑은 새 글자의 입력을 흰 바탕 위에서 실제 문서 글꼴·크기 그대로 보여 줍니다.</p>
            </section>
            <section class="ms-section">
              <h3>표·그림 개체 반영 효과 <small>SVG 그림 · 표 · 도식 표 · 차트</small></h3>
              <div class="ms-seg" role="group" aria-label="표·그림 개체 반영 효과">
                <button v-for="o in objectStyles" :key="o.id" type="button"
                  :class="{on: (opts.objectStyle || 'flow') === o.id}" :data-ms-object-style="o.id" :title="o.description"
                  @click="setOpt('objectStyle', o.id, 'figure')">{{ o.label }}</button>
              </div>
              <p class="muted">{{ (objectStyles.find(o => o.id === (opts.objectStyle || 'flow')) || objectStyles[0]).description }}</p>
            </section>
            <section class="ms-section">
              <h3>세부 동작 및 스타일</h3>
              <div class="ms-grid-2">
                <div class="ms-field">
                  <span class="ms-field-label"><span>재생 속도</span><strong>{{ opts.speed.toFixed(2).replace(/\.00$/, '') }}×</strong></span>
                  <div class="ms-seg">
                    <button v-for="[v,n] in speeds" :key="v" type="button" :class="{on: Math.abs(opts.speed - v) < 0.08}" @click="setOpt('speed', v)">{{ n }}</button>
                  </div>
                  <div class="ms-range-row"><span class="muted">{{ speedMin }}×</span><input type="range" :min="speedMin" :max="speedMax" step="0.05" :value="opts.speed" aria-label="재생 속도 조절" @change="setOpt('speed', Number($event.target.value))"><span class="muted">{{ speedMax.toFixed(1) }}×</span></div>
                </div>
                <div class="ms-field">
                  <span class="ms-field-label"><span>커서 모양</span><small class="muted">거절·반영 실패 때는 커서를 띄우지 않습니다</small></span>
                  <div class="ms-seg">
                    <button v-for="[id,n] in cursors" :key="id" type="button" :class="{on: opts.cursor===id}" @click="setOpt('cursor', id)">{{ n }}</button>
                  </div>
                </div>
                <div class="ms-field">
                  <span class="ms-field-label"><span>커서 이름표</span></span>
                  <div class="ms-seg">
                    <button v-for="[id,n] in labels" :key="id" type="button" :class="{on: opts.label===id}" @click="setOpt('label', id)">{{ n }}</button>
                  </div>
                </div>
                <div class="ms-field">
                  <span class="ms-field-label"><span>일괄 반영 동시 커서 상한</span><strong>최대 {{ opts.cursorCap }}개</strong></span>
                  <div class="ms-range-row"><span class="muted">2</span><input type="range" min="2" max="12" step="1" :value="opts.cursorCap" aria-label="동시 커서 상한" @change="setOpt('cursorCap', Number($event.target.value), 'batch')"><span class="muted">12</span></div>
                </div>
              </div>
            </section>
            <section class="ms-section">
              <h3>강조 색감 팔레트 <small>테마 고유 색감 대신 원하는 포인트 컬러로 통일</small></h3>
              <div class="ms-swatches">
                <button v-for="pal in palettes" :key="pal.id" type="button" class="ms-swatch" :class="{on: opts.palette===pal.id}" @click="setOpt('palette', pal.id)">
                  <i :style="{background: pal.grad}"></i>{{ pal.name }}
                </button>
              </div>
            </section>
            <section class="ms-section">
              <h3>시각 레이어</h3>
              <div class="ms-toggles">
                <label class="ms-toggle" :class="{on: opts.blur}"><input type="checkbox" :checked="opts.blur" @change="setOpt('blur', $event.target.checked)">블러 유리 덮개</label>
                <label class="ms-toggle" :class="{on: opts.glow}"><input type="checkbox" :checked="opts.glow" @change="setOpt('glow', $event.target.checked)">광원·테두리 글로우</label>
                <label class="ms-toggle" :class="{on: opts.particles}"><input type="checkbox" :checked="opts.particles" @change="setOpt('particles', $event.target.checked)">완료 스파클 입자</label>
                <label class="ms-toggle" :class="{on: opts.trail}"><input type="checkbox" :checked="opts.trail" @change="setOpt('trail', $event.target.checked)">커서 빛꼬리</label>
                <label class="ms-toggle" :class="{on: opts.stamp}"><input type="checkbox" :checked="opts.stamp" @change="setOpt('stamp', $event.target.checked)">완료 배지 · 여백 ✓</label>
              </div>
            </section>
            <section class="ms-section">
              <h3>거절 · 반영 실패 연출</h3>
              <div class="ms-grid-2">
                <div class="ms-field">
                  <span class="ms-field-label"><span>거절 효과</span></span>
                  <div class="ms-seg">
                    <button v-for="[id,n] in rejectStyles" :key="id" type="button" :class="{on: opts.rejectStyle===id}" @click="setOpt('rejectStyle', id, 'reject')">{{ n }}</button>
                  </div>
                </div>
                <div class="ms-field">
                  <span class="ms-field-label"><span>반영 실패(그새 문서가 바뀜)</span></span>
                  <div class="ms-seg">
                    <button v-for="[id,n] in failStyles" :key="id" type="button" :class="{on: opts.failStyle===id}" @click="setOpt('failStyle', id, 'fail')">{{ n }}</button>
                  </div>
                </div>
              </div>
            </section>
          </div>
        </div>
        <footer class="ms-foot">
          <div class="ms-foot-left">
            <button type="button" class="small" data-testid="motion-studio-reset" @click="resetAll">세부 옵션 기본값 복원</button>
            <a class="btnlike small" href="/motion.html" target="_blank" rel="noopener">전체 시연 · 보고서 열기 ↗</a>
          </div>
          <div class="ms-foot-right">
            <span class="muted" style="font-size:11.5px">변경 사항이 계정에 자동 반영됩니다</span>
            <button type="button" class="small primary" @click="open = false">완료</button>
          </div>
        </footer>
      </section>
    </div>
  </Teleport>`,
};
