import { ref, computed, onMounted, onBeforeUnmount } from '/vendor/vue.esm-browser.prod.js';
import { motionPrefs, chooseMotion, previewURL, openMotionStudio } from './preferences.js';
import { EFFECT_OPTIONS, OBJECT_STYLE_OPTIONS } from './contract.js';

const PICKER_CSS = `
.mp-menu {
  margin: 4px 2px 2px;
  padding: 8px 9px;
  border-radius: 10px;
  border: 1px solid var(--line, #dde1e6);
  background: var(--surface-muted, #f8fafc);
  display: flex;
  flex-direction: column;
  gap: 6px;
  box-sizing: border-box;
  min-width: 0;
}
.mp-menu-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}
.mp-title {
  font-size: 12px;
  font-weight: 700;
  color: var(--text, #1f2933);
  letter-spacing: -.01em;
  white-space: nowrap;
}
.mp-studio-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 9px;
  min-height: 24px;
  border-radius: 999px;
  border: 1px solid var(--ai-line, #c4b5fd);
  background: var(--panel, #fff);
  color: var(--ai, #5b3fa0);
  font-size: 11px;
  font-weight: 650;
  line-height: 1.2;
  white-space: nowrap;
  cursor: pointer;
  flex: none;
  transition: background .14s, border-color .14s;
}
.mp-studio-btn:hover {
  background: var(--ai-soft, #f2edf8);
  border-color: var(--ai, #6d4bc4);
}
.mp-seg {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 3px;
  padding: 3px;
  border-radius: 8px;
  background: var(--panel, #fff);
  border: 1px solid var(--line, #dde1e6);
}
.mp-menu .mp-seg-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  min-width: 0;
  min-height: 28px;
  padding: 4px 6px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--muted, #5c6670);
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.2;
  white-space: nowrap;
  cursor: pointer;
  transition: background .14s, color .14s, border-color .14s;
}
.mp-menu .mp-seg-btn:hover {
  background: var(--surface-muted, #f1f5f9);
  color: var(--text, #1f2933);
}
.mp-menu .mp-seg-btn.on,
.mp-menu .mp-seg-btn[aria-pressed="true"] {
  background: var(--ai-soft, #efe9fb);
  color: var(--ai, #50336f);
  border-color: var(--ai-line, #c4b5fd);
  font-weight: 700;
}
.mp-sublabel {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
  color: var(--muted, #64748b);
  padding: 0 1px;
}
.mp-sublabel strong {
  color: var(--ai, #50336f);
  font-weight: 700;
}
.mp-themes {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px;
}
.mp-menu .mp-theme-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-width: 0;
  min-height: 29px;
  padding: 3px 6px;
  border-radius: 7px;
  border: 1px solid var(--line, #dde1e6);
  background: var(--panel, #fff);
  color: var(--text, #1f2933);
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.2;
  text-align: left;
  cursor: pointer;
  box-sizing: border-box;
  transition: border-color .14s, background .14s, box-shadow .14s;
}
.mp-menu .mp-theme-btn:hover {
  border-color: var(--ai-line, #a78bfa);
  background: var(--panel, #fff);
}
.mp-menu .mp-theme-btn.on,
.mp-menu .mp-theme-btn[aria-pressed="true"] {
  border-color: var(--ai, #6d4bc4);
  background: var(--ai-soft, #f2edf8);
  color: var(--ai, #50336f);
  font-weight: 700;
  box-shadow: 0 0 0 1px rgba(109, 75, 196, .16);
}
.mp-thumb {
  width: 36px;
  height: 18px;
  flex: none;
  border-radius: 4px;
  border: 1px solid rgba(15, 23, 42, .12);
  background: #fff;
  display: block;
  object-fit: cover;
}
.mp-theme-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mp-effects {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.mp-effect-opt {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  border-radius: 7px;
  border: 1px solid var(--line, #dde1e6);
  background: var(--panel, #fff);
  color: var(--text, #1f2933);
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.2;
  cursor: pointer;
  user-select: none;
  flex: 1 1 auto;
  min-width: 0;
}
.mp-effect-opt.on {
  border-color: var(--ai-line, #a78bfa);
  background: var(--ai-soft, #f2edf8);
  color: var(--ai, #50336f);
}
.mp-effect-opt input[type="checkbox"] {
  width: auto !important;
  height: auto;
  margin: 0;
  padding: 0;
  flex: none;
  accent-color: var(--ai, #65428e);
  box-shadow: none;
}
.mp-msg {
  font-size: 11px;
  line-height: 1.4;
  color: var(--muted, #64748b);
}
.mp-settings-col {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.mp-settings-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.mp-settings-themes {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(126px, 1fr));
  gap: 6px;
}
.mp-settings-col .mp-theme-card {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 5px 8px;
  border-radius: 7px;
  border: 1px solid var(--line, #dde1e6);
  background: var(--panel, #fff);
  color: var(--text, #1f2933);
  font-size: 12px;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
  min-width: 0;
}
.mp-settings-col .mp-theme-card.on {
  border-color: var(--ai, #6d4bc4);
  background: var(--ai-soft, #f2edf8);
  color: var(--ai, #50336f);
  font-weight: 700;
}
html[data-ui-mode="dark"] .mp-menu {
  background: rgba(255, 255, 255, .04);
  border-color: var(--line, #2a3446);
}
html[data-ui-mode="dark"] .mp-seg,
html[data-ui-mode="dark"] .mp-menu .mp-theme-btn,
html[data-ui-mode="dark"] .mp-effect-opt,
html[data-ui-mode="dark"] .mp-studio-btn,
html[data-ui-mode="dark"] .mp-settings-col .mp-theme-card {
  background: rgba(15, 23, 42, .55);
  border-color: var(--line, #2a3446);
}
html[data-ui-mode="dark"] .mp-menu .mp-seg-btn.on,
html[data-ui-mode="dark"] .mp-menu .mp-theme-btn.on,
html[data-ui-mode="dark"] .mp-effect-opt.on,
html[data-ui-mode="dark"] .mp-settings-col .mp-theme-card.on {
  background: rgba(139, 92, 246, .22);
  border-color: rgba(167, 139, 250, .65);
  color: #e9d5ff;
}
`;

function ensurePickerCss() {
  if (typeof document === 'undefined' || document.getElementById('cowork-motion-picker-style')) return;
  const st = document.createElement('style');
  st.id = 'cowork-motion-picker-style';
  st.textContent = PICKER_CSS;
  document.head.append(st);
}

export const MotionPicker = {
  props: { placement: String },
  setup() {
    const prefs = ref(motionPrefs());
    const refresh = () => { prefs.value = { ...motionPrefs() }; };
    const activeThemeName = computed(() => prefs.value.themes.find(t => t.id === prefs.value.theme)?.name || prefs.value.theme);
    onMounted(() => {
      ensurePickerCss();
      window.addEventListener('hwpx-motion', refresh);
    });
    onBeforeUnmount(() => window.removeEventListener('hwpx-motion', refresh));
    return {
      prefs, activeThemeName, chooseMotion, previewURL, openMotionStudio, effects: EFFECT_OPTIONS, objectStyles: OBJECT_STYLE_OPTIONS,
      strengths: [['full', '풀 모션'], ['reduced', '동작 줄이기'], ['off', '끔']],
    };
  },
  template: `<div v-if="placement==='menu'" class="mp-menu" data-motion-setting data-testid="motion-toggle">
    <div class="mp-menu-head">
      <span class="mp-title">반영·거절 모션</span>
      <button v-if="prefs.visible" type="button" class="mp-studio-btn" data-testid="motion-studio-open" @click="openMotionStudio()">✦ 스튜디오 설정</button>
    </div>
    <div class="mp-seg" role="group" aria-label="반영·거절 모션">
      <button v-for="[id,name] in strengths" :key="id" type="button" class="mp-seg-btn" :class="{on:id===prefs.strength}"
        :data-motion="id" :data-value="id" :aria-pressed="id===prefs.strength" @click="chooseMotion({strength:id})">{{name}}</button>
    </div>
    <template v-if="prefs.visible && prefs.strength !== 'off'">
      <div v-if="prefs.themes.length > 1" class="mp-sublabel">
        <span>반영 효과 테마</span><strong>{{activeThemeName}}</strong>
      </div>
      <div v-if="prefs.themes.length > 1" class="mp-themes" role="group" aria-label="반영 효과">
        <button v-for="t in prefs.themes" :key="t.id" type="button" class="mp-theme-btn" :class="{on:t.id===prefs.theme}"
          :data-motion-theme="t.id" :title="t.description" :aria-pressed="t.id===prefs.theme" @click="chooseMotion({theme:t.id})">
          <img class="mp-thumb" :src="previewURL(t.id)" width="36" height="18" alt="">
          <span class="mp-theme-name">{{t.name}}</span>
        </button>
      </div>
      <div v-if="prefs.strength === 'full' && effects.length" class="mp-effects" role="group" aria-label="반영 동작">
        <label v-for="e in effects" :key="e.key" class="mp-effect-opt" :class="{on:!!prefs.options[e.key]}">
          <input type="checkbox" :data-motion-option="e.key" :checked="!!prefs.options[e.key]" @change="chooseMotion({options:{[e.key]:$event.target.checked}})">
          <span>{{e.label}}</span>
        </label>
      </div>
      <template v-if="prefs.strength === 'full'">
        <div class="mp-sublabel"><span>표·그림 개체 효과</span></div>
        <div class="mp-seg" role="group" aria-label="표·그림 개체 효과">
          <button v-for="o in objectStyles" :key="o.id" type="button" class="mp-seg-btn"
            :class="{on:(prefs.options?.objectStyle || 'flow')===o.id}" :data-motion-object-style="o.id"
            :aria-pressed="(prefs.options?.objectStyle || 'flow')===o.id" :title="o.description"
            @click="chooseMotion({options:{objectStyle:o.id}})">{{o.label}}</button>
        </div>
      </template>
    </template>
    <span v-if="prefs.message" role="status" class="mp-msg">{{prefs.message}}</span>
  </div>
  <div v-else class="ds-row" data-motion-setting>
    <span class="ds-label">반영·거절 모션</span>
    <div class="mp-settings-col">
      <div class="mp-settings-top">
        <div class="ds-opts" role="group" aria-label="반영·거절 모션">
          <label v-for="[id,name] in strengths.slice(0,2)" :key="id" class="ds-opt" :class="{on:id===prefs.strength}">
            <input type="radio" :name="'motion-strength-'+$.uid" :data-value="id" :checked="id===prefs.strength" @change="chooseMotion({strength:id})">{{name}}</label>
          <label class="ds-opt" :class="{on:prefs.strength==='off'}">
            <input type="checkbox" data-value="off" :checked="prefs.strength==='off'" @change="chooseMotion({strength:$event.target.checked?'off':'full'})">끔</label>
        </div>
        <button v-if="prefs.visible" type="button" class="mp-studio-btn" data-testid="motion-studio-open" @click="openMotionStudio()">✦ 상세 설정 · 미리보기</button>
      </div>
      <template v-if="prefs.visible && prefs.strength !== 'off'">
        <div v-if="prefs.themes.length > 1" class="mp-settings-themes" role="group" aria-label="반영 효과">
          <button v-for="t in prefs.themes" :key="t.id" type="button" class="mp-theme-card" :class="{on:t.id===prefs.theme}"
            :data-motion-theme="t.id" :title="t.description" :aria-pressed="t.id===prefs.theme" @click="chooseMotion({theme:t.id})">
            <img class="mp-thumb" :src="previewURL(t.id)" width="36" height="18" alt="">
            <span class="mp-theme-name">{{t.name}}</span>
          </button>
        </div>
        <div v-if="prefs.strength === 'full' && effects.length" class="ds-opts" role="group" aria-label="반영 동작">
          <label v-for="e in effects" :key="e.key" class="ds-opt" :class="{on:!!prefs.options[e.key]}">
            <input type="checkbox" :data-motion-option="e.key" :checked="!!prefs.options[e.key]" @change="chooseMotion({options:{[e.key]:$event.target.checked}})">{{e.label}}</label>
        </div>
        <div v-if="prefs.strength === 'full'" class="ds-opts" role="group" aria-label="표·그림 개체 효과">
          <label v-for="o in objectStyles" :key="o.id" class="ds-opt" :class="{on:(prefs.options?.objectStyle || 'flow')===o.id}" :title="o.description">
            <input type="radio" :name="'motion-object-style-'+$.uid" :data-motion-object-style="o.id"
              :checked="(prefs.options?.objectStyle || 'flow')===o.id" @change="chooseMotion({options:{objectStyle:o.id}})">{{o.label}}</label>
        </div>
      </template>
      <span v-if="prefs.message" role="status" class="ds-effect">{{prefs.message}}</span>
    </div>
  </div>`,
};
