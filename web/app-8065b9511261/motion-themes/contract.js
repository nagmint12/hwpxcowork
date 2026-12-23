/** 장면 축의 곱이 한 테마다. 서버 발견·동적 로더·미리보기·별도 설정이 같은 계약을 검사한다. */
export const INTENTS = ['create', 'replace', 'edit'];
export const OUTCOMES = ['apply', 'reject', 'fail'];
export const MODES = ['realtime', 'review'];
export const SCOPES = ['single', 'batch', 'outside'];
export const PHASES = ['steady', 'reopen'];
export const STRENGTHS = ['full', 'reduced', 'off'];

export const installed = [
  { id: 'basic', order: 'screen', category: '클래식', accent: '#7c5cff', name: '기본', description: '덮개와 커서가 바뀐 자리를 간결하게 짚습니다.' },
  { id: 'prism', order: 'screen', category: '글래스', accent: '#3b82f6', name: '글래스 프리즘', description: '프로스트 유리 덮개와 굴절 광선이 문서를 스칩니다.' },
  { id: 'flow', order: 'screen', category: '오로라', accent: '#8b5cf6', name: '흐르는 빛', description: '오로라 그라데이션과 빛 꼬리가 부드럽게 훑습니다.' },
  { id: 'kinetic', order: 'screen', category: '다이내믹', accent: '#ec4899', name: '키네틱 스프링', description: '탄성 스프링과 미세 스파클이 경쾌하게 반응합니다.' },
  { id: 'ink', order: 'screen', category: '에디토리얼', accent: '#1e3a8a', name: '만년필 잉크', description: '딥 네이비 잉크와 금빛 교정선으로 보고서를 다듬습니다.' },
  { id: 'zen', order: 'screen', category: '미니멀', accent: '#0d9488', name: '젠 미니멀', description: '가느다란 광선 스캔으로 장시간 검토에도 눈이 편안합니다.' },
  { id: 'marker', order: 'screen', category: '하이라이터', accent: '#eab308', name: '형광펜 마커', description: '따뜻한 형광펜 스윕과 깔끔한 밑줄로 바뀐 문장을 직관적으로 짚습니다.' },
  { id: 'silk', order: 'screen', category: '에어리', accent: '#06b6d4', name: '실크 리본', description: '가벼운 시안 실크 광선과 투명한 베일이 글 가독성을 해치지 않고 흐릅니다.' },
];

// 처음 쓰는 사용자의 기본 테마 = '기본'(2026-11-30 사용자 지시 — 관리자가 고른 설정을 기본값으로; 그 전 11-29~ 는 'flow')
export const DEFAULT_THEME = 'basic';
export const THEME_ORDER = installed.map(t => t.id);
export const EFFECT_OPTIONS = [
  { key: 'morph', label: '글자 모핑' },
  { key: 'typing', label: '새 글 한 글자씩 입력' },
];
export const OBJECT_STYLES = ['flow', 'inplace', 'mask'];
export const OBJECT_STYLE_OPTIONS = [
  { id: 'flow', label: '플로우 드로잉', description: '화면 가운데서 선·면·글자가 그려지며 제자리로 이동합니다.' },
  { id: 'inplace', label: '제자리 드로잉', description: '중앙 이동 없이 문서의 목표 자리에서 바로 그려집니다.' },
  { id: 'mask', label: '마스킹 벗기기', description: '기존처럼 테마 덮개가 개체 위에서 부드럽게 걷힙니다.' },
];
export const SPEED_MIN = 0.5;
export const SPEED_MAX = 3;

export const PALETTES = {
  theme:   { id: 'theme',   name: '테마 기본',       rgb: null,          secondary: null,          done: null,      hex: '#7c5cff', grad: 'linear-gradient(135deg,#6366f1,#a855f7,#ec4899)' },
  indigo:  { id: 'indigo',  name: '스튜디오 인디고', rgb: '99,102,241',  secondary: '139,92,246',  done: '#16a34a', hex: '#6366f1', grad: 'linear-gradient(135deg,#4f46e5,#818cf8)' },
  cobalt:  { id: 'cobalt',  name: '코발트 블루',     rgb: '37,99,235',   secondary: '14,165,233',  done: '#0d9488', hex: '#2563eb', grad: 'linear-gradient(135deg,#1d4ed8,#38bdf8)' },
  emerald: { id: 'emerald', name: '에메랄드 민트',   rgb: '5,150,105',   secondary: '20,184,166',  done: '#059669', hex: '#059669', grad: 'linear-gradient(135deg,#047857,#2dd4bf)' },
  aurora:  { id: 'aurora',  name: '오로라 바이올렛', rgb: '139,92,246',  secondary: '236,72,153',  done: '#10b981', hex: '#8b5cf6', grad: 'linear-gradient(135deg,#3b82f6,#8b5cf6,#ec4899)' },
  amber:   { id: 'amber',   name: '앤티크 골드',     rgb: '180,83,9',    secondary: '245,158,11',  done: '#15803d', hex: '#d97706', grad: 'linear-gradient(135deg,#b45309,#f59e0b)' },
  rose:    { id: 'rose',    name: '코랄 로즈',       rgb: '225,29,72',   secondary: '244,114,182', done: '#0f766e', hex: '#e11d48', grad: 'linear-gradient(135deg,#be123c,#fb7185)' },
  slate:   { id: 'slate',   name: '모노 슬레이트',   rgb: '51,65,85',    secondary: '100,116,139', done: '#1e293b', hex: '#334155', grad: 'linear-gradient(135deg,#1e293b,#64748b)' },
};

export const CURSOR_STYLES = ['compact', 'badge', 'ring', 'none'];
export const LABEL_MODES = ['ai', 'action', 'off'];
export const PALETTE_IDS = Object.keys(PALETTES);
export const REJECT_STYLES = ['theme', 'strike', 'fade', 'off'];
export const FAIL_STYLES = ['shake', 'badge'];

export const DEFAULT_OPTIONS = Object.freeze({
  speed: 1.3,
  morph: true,
  typing: true,
  objectStyle: 'flow',
  cursor: 'compact',
  label: 'ai',
  palette: 'theme',
  blur: true,
  glow: true,
  particles: true,
  trail: true,
  stamp: true,
  rejectStyle: 'theme',
  failStyle: 'shake',
  cursorCap: 12,   // 2026-11-30 사용자 지시(관리자 설정값) — 그 전 8
});

const OPTION_KEYS = new Set(Object.keys(DEFAULT_OPTIONS));
const BOOL_KEYS = [...EFFECT_OPTIONS.map(effect => effect.key), 'blur', 'glow', 'particles', 'trail', 'stamp'];

export function normalizeOptions(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const sp = Number(src.speed);
  const speed = Number.isFinite(sp) ? Math.round(Math.max(SPEED_MIN, Math.min(SPEED_MAX, sp)) * 20) / 20 : DEFAULT_OPTIONS.speed;
  const cap = Number(src.cursorCap);
  const cursorCap = Number.isFinite(cap) ? Math.max(2, Math.min(12, Math.round(cap))) : DEFAULT_OPTIONS.cursorCap;
  return {
    speed,
    morph: typeof src.morph === 'boolean' ? src.morph : DEFAULT_OPTIONS.morph,
    typing: typeof src.typing === 'boolean' ? src.typing : DEFAULT_OPTIONS.typing,
    objectStyle: OBJECT_STYLES.includes(src.objectStyle) ? src.objectStyle : DEFAULT_OPTIONS.objectStyle,
    cursor: CURSOR_STYLES.includes(src.cursor) ? src.cursor : DEFAULT_OPTIONS.cursor,
    label: LABEL_MODES.includes(src.label) ? src.label : DEFAULT_OPTIONS.label,
    palette: PALETTE_IDS.includes(src.palette) ? src.palette : DEFAULT_OPTIONS.palette,
    blur: typeof src.blur === 'boolean' ? src.blur : DEFAULT_OPTIONS.blur,
    glow: typeof src.glow === 'boolean' ? src.glow : DEFAULT_OPTIONS.glow,
    particles: typeof src.particles === 'boolean' ? src.particles : DEFAULT_OPTIONS.particles,
    trail: typeof src.trail === 'boolean' ? src.trail : DEFAULT_OPTIONS.trail,
    stamp: typeof src.stamp === 'boolean' ? src.stamp : DEFAULT_OPTIONS.stamp,
    rejectStyle: REJECT_STYLES.includes(src.rejectStyle) ? src.rejectStyle : DEFAULT_OPTIONS.rejectStyle,
    failStyle: FAIL_STYLES.includes(src.failStyle) ? src.failStyle : DEFAULT_OPTIONS.failStyle,
    cursorCap,
  };
}

// 이전에 테마로 저장된 동작은 기본 테마 위에서 재생한다. 명시적으로 저장한 스위치가 우선한다.
export function legacyEffects(id) {
  if (id === 'type') return { morph: true, typing: true };
  if (id === 'morph') return { morph: true };
  return {};
}
export const themeId = id => ['type', 'morph', 'demo'].includes(id) ? 'basic' : id;
export const savedOptions = (theme, options) => normalizeOptions({ ...legacyEffects(theme), ...options });

export function validOptions(raw) {
  if (raw === undefined || raw === null) return true;
  if (typeof raw !== 'object' || Array.isArray(raw)) return false;
  for (const [k, v] of Object.entries(raw)) {
    if (!OPTION_KEYS.has(k)) return false;
    if (k === 'speed') { if (typeof v !== 'number' || !Number.isFinite(v) || v < SPEED_MIN || v > SPEED_MAX) return false; }
    else if (k === 'cursorCap') { if (!Number.isInteger(v) || v < 2 || v > 12) return false; }
    else if (k === 'objectStyle') { if (!OBJECT_STYLES.includes(v)) return false; }
    else if (k === 'cursor') { if (!CURSOR_STYLES.includes(v)) return false; }
    else if (k === 'label') { if (!LABEL_MODES.includes(v)) return false; }
    else if (k === 'palette') { if (!PALETTE_IDS.includes(v)) return false; }
    else if (k === 'rejectStyle') { if (!REJECT_STYLES.includes(v)) return false; }
    else if (k === 'failStyle') { if (!FAIL_STYLES.includes(v)) return false; }
    else if (BOOL_KEYS.includes(k)) { if (typeof v !== 'boolean') return false; }
  }
  return true;
}

const has = (map, keys) => map && keys.every(k => typeof map[k] === 'string' && !!map[k].trim());
export function validManifest(m, id) {
  return !!(m && /^[a-z][a-z0-9-]{0,39}$/.test(id) && m.id === id && m.version === 1 &&
    typeof m.name === 'string' && m.name.trim() && typeof m.description === 'string' && m.description.trim() &&
    ['region','lines'].includes(m.painting?.text) && ['region','lines'].includes(m.painting?.draftInsert) &&
    ['screen','document'].includes(m.painting?.order) && m.module === 'theme.js' && m.css === 'theme.css' && m.preview === 'preview.svg' &&
    INTENTS.every(k => has(m.scenes?.actions?.[k], OUTCOMES)) &&
    has(m.scenes?.mode, MODES) && has(m.scenes?.scope, SCOPES) && has(m.scenes?.phase, PHASES) &&
    has(m.strengths, STRENGTHS) && m.strengths.off === 'none' && m.strengths.reduced === 'still');
}
export function sceneOf(m, intent, outcome, mode, scope, phase, strength) {
  return [m.scenes.actions[intent][outcome], m.scenes.mode[mode], m.scenes.scope[scope], m.scenes.phase[phase], m.strengths[strength]];
}
export function classify(p) {
  const t = p.type || p.kind || 'replace';
  if (t === 'figure') return p.figure?.replace ? 'replace' : 'create';
  if (['table', 'insert', 'note_insert', 'caption_insert'].includes(t)) return 'create';
  if (t === 'replace') {
    if (p.find && (p.replace === '' || p.replace === p.find && (p.format || p.runs))) return 'edit';
    return 'replace';
  }
  if (t === 'table_edit') {
    const edit = p.tableEdit;
    return !edit?.caption && edit?.ops?.some(op => op.op === 'table' && op.caption) ? 'create' : 'replace';
  }
  if (t === 'page_layout') {
    const ops = p.pageLayout?.ops || [];
    if (ops.length && ops.every(op => op.op === 'insert_document' || op.op === 'figure_edit' && op.caption)) return 'create';
    return 'edit';
  }
  if (t === 'edit_batch') {
    const names = p.batch?.features || [];
    if (names.length && names.every(k => ['insert','table','figure','chart','note','field','hyperlink'].includes(k))) return 'create';
    if (names.length && names.every(k => ['replace','fill_field','table_structure'].includes(k))) return 'replace';
    return 'edit';
  }
  if (t === 'toc') return p.toc?.create ? 'create' : 'replace';
  if (['caption_replace','note_replace'].includes(t)) return 'replace';
  return 'edit';
}
