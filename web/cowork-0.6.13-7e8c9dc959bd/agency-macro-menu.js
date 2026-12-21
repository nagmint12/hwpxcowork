// [hwpx-cowork] 2026-12-04 기관 서식 패널(위쪽 막대 [기관 서식]·리본 [AI] → [기관 서식 학습]) — 서버 features.agencySkill 일 때만 보인다.
// 위: 이 문서의 기관 서식(GET/PUT /api/docs/:id/agency-skill) · 가운데: skill 마다 뼈대 넣기·표 꼴 입히기·예전 매크로 · 아래: 학습·매크로 만들기.
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from '/vendor/vue.esm-browser.prod.js';
import { api, toast, state } from './util.js';
import { runAgencyMacro, selectedBodyTable, applyTableLook, documentStyles, importAgencyStyles, isDefaultStyleSet, orderAgencyStyles, documentPages, applyPageSetups } from '../agency-macro-editor.js';

export function documentSkill(k, assigned, docId) {
  if (!k || !assigned || k.id !== assigned.id || !docId) return k;
  if (k.version >= assigned.version) return { ...k, boundDoc: docId };
  return { ...k, name: assigned.name, version: assigned.version, boundDoc: docId, macros: [] };
}

export function skillQuery(skill) {
  const version = skill.version;
  return version ? '?version=' + encodeURIComponent(version) + (skill.boundDoc ? '&doc=' + encodeURIComponent(skill.boundDoc) : '') : '';
}

const labels = {
  table: '빈 표 삽입', toc: '예시 차례 삽입', fit_table: '표 열 너비 조정', picture_width: '그림 너비 조정',
  page_setup: '용지·여백', page_number: '쪽 번호',
};
export const PAGE_KINDS = ['page_setup', 'page_number'];
export const usable = (k) => k.agency?.format !== 'pptx' && !!(k.agency || k.macrosOnly);

// [hwpx-cowork] 2026-12-04 이 문서의 기관 서식이 바뀌었음을 패널·문서 옵션·리본(app.js)이 서로 알린다 — detail { doc, skill|null }
export const AGENCY_ASSIGNED_EVENT = 'hwpx-agency-assigned';
export function announceAgencyAssigned(doc, skill) {
  try { window.dispatchEvent(new CustomEvent(AGENCY_ASSIGNED_EVENT, { detail: { doc, skill: skill || null } })); } catch { /* 무시 */ }
}

// [hwpx-cowork] 2026-12-15 skill 목록이 바뀌었다는 서버 알림(server/chat.js skillsChanged — { type:'chat', action:'skills' })을 들으면 fn 을 부른다 → 끄는 함수
export function onSkillsChanged(d, fn) {
  let t = null;
  const off = d?.on?.('ws', (msg) => { if (msg?.type === 'chat' && msg.action === 'skills') { clearTimeout(t); t = setTimeout(fn, 150); } });
  return () => { clearTimeout(t); if (typeof off === 'function') off(); };
}

// 패널과 리본 매크로 단추가 함께 쓰는 실행 중 표시(한 번에 하나)
export const macroBusy = ref(false);

/**
 * [hwpx-cowork] 2026-12-04 기관 서식 매크로 하나 실행 — 패널 단추와 리본 단추가 같은 길(같은 오류·알림·되돌리기 한 번).
 * k = { id, version }, m = 매크로({ name, kind, page?, lead? }), index = skill 안 차례.
 * getAutomation() = 편집기 automation, stillWritable() = 지금도 고칠 수 있나. 끝내 넣었으면 true, 취소됐으면 false, 실패는 throw.
 */
export async function runSkillMacro(k, m, index, { getAutomation, stillWritable, signal }) {
  const automation = getAutomation();
  if (!automation) throw new Error('편집기가 아직 준비되지 않았습니다.');
  const url = '/api/chat/skills/' + encodeURIComponent(k.id) + '/macros/' + index + skillQuery(k);
  let changed; let created = false;
  // [hwpx-cowork] 2026-12-04 표 단추(kind 'table' + source — 사용자 지시): 커서가 본문 표에 있으면 꼴 입히기, 표 밖이면 그 표를 만든다(적용할 대상이 없으면 생성)
  const tableButton = m.kind === 'table' && !!m.source;
  const spot = tableButton ? selectedBodyTable(automation, { optional: true }) : null;
  if (tableButton && !spot.target && !spot.inTable) {
    const data = await api(url + '&create=1', { signal });
    if (!(data instanceof ArrayBuffer)) throw new Error('표 조각을 받지 못했습니다.');
    if (signal?.aborted || !stillWritable() || getAutomation() !== automation) return false;
    changed = runAgencyMacro(automation, m.insert === 'skeleton' ? 'skeleton' : 'table', new Uint8Array(data), m.page, { lead: m.lead });
    created = true;
  } else if (m.kind === 'table_look' || tableButton) {
    // 표를 먼저 확인한다(서버에 문서를 보내기 전에) — 없으면 바로 안내
    const target = spot?.target || selectedBodyTable(automation);
    const data = await api(url.replace('?', '/apply?') + '&table=' + encodeURIComponent(target.key), { method: 'POST', raw: true, body: target.bytes, signal });
    if (!(data instanceof ArrayBuffer)) throw new Error('표 꼴 조각을 받지 못했습니다.');
    const bytes = new Uint8Array(data);
    if (signal?.aborted || !stillWritable() || getAutomation() !== automation) return false;
    changed = applyTableLook(automation, target, bytes);
  } else {
    const data = await api(url, { signal });
    if (signal?.aborted || !stillWritable() || getAutomation() !== automation) return false;
    const payload = data instanceof ArrayBuffer ? new Uint8Array(data) : data;
    changed = runAgencyMacro(automation, m.kind, payload, m.page, { lead: m.lead });
  }
  toast(changed ? m.name + (created ? ' — 표를 만들었습니다.' : m.kind === 'table_look' || tableButton ? ' — 표 꼴을 입혔습니다.' : PAGE_KINDS.includes(m.kind) ? ' — 맞췄습니다.' : ' — 넣었습니다.') : (PAGE_KINDS.includes(m.kind) ? '이미 같은 값입니다.' : '이미 요청한 서식입니다.'));
  return true;
}

// [hwpx-cowork] 2026-12-07 기관 서식을 지정하면 그 skill 의 역할 스타일을 문서 스타일 목록에 넣는다(사용자 지시).
// 기본 세트 문서 → 바탕글 다음(2번째)부터, 문서 고유 스타일이 있는 문서 → 확인 창 [2번째부터 넣기] / [취소](맨 끝에 넣기 — 창 닫기·Esc 도 같다).
// 이미 있는 같은 이름은 그대로 둔다(엔진 kept). 편집기가 없거나 오래된 엔진이면 지정만 하고 스타일은 넣지 않는다.
/** 확인 창 → true = 2번째부터, false = 맨 끝 */
export function confirmStylePlace({ skill, names }) {
  return new Promise((resolve) => {
    const back = document.createElement('div'); back.className = 'agency-style-backdrop';
    const box = document.createElement('div'); box.className = 'agency-style-dialog'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-labelledby', 'agency-style-title'); box.dataset.testid = 'agency-style-confirm';
    const h = document.createElement('h2'); h.id = 'agency-style-title'; h.textContent = '기관 서식 스타일 넣기';
    const p = document.createElement('p');
    p.textContent = `이 문서에는 이미 문서 고유의 스타일이 있습니다. ${skill ? '「' + skill + '」의 ' : ''}역할 스타일 ${names.length}개를 바탕글 다음(2번째)부터 넣을까요?`;
    const list = document.createElement('p'); list.className = 'agency-style-names';
    list.textContent = names.slice(0, 8).join(' · ') + (names.length > 8 ? ` 외 ${names.length - 8}개` : '');
    const note = document.createElement('p'); note.className = 'agency-style-note';
    note.textContent = '창을 닫거나 Esc를 누르면 맨 끝에 넣습니다. 이름이 같은 기존 스타일은 그대로 둡니다.';
    const row = document.createElement('div'); row.className = 'agency-style-actions';
    const yes = document.createElement('button'); yes.type = 'button'; yes.className = 'primary'; yes.textContent = '2번째부터 넣기'; yes.dataset.testid = 'agency-style-first';
    const no = document.createElement('button'); no.type = 'button'; no.textContent = '맨 끝에 넣기'; no.dataset.testid = 'agency-style-end';
    row.append(no, yes); box.append(h, p, list, note, row); back.append(box);
    const before = document.activeElement;
    const done = (v) => { document.removeEventListener('keydown', onKey, true); back.remove(); try { before?.focus?.(); } catch { /* 없음 */ } resolve(v); };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); }
      else if (e.key === 'Tab') { e.preventDefault(); (document.activeElement === yes ? no : yes).focus(); }
    };
    yes.onclick = () => done(true); no.onclick = () => done(false);
    back.addEventListener('mousedown', (e) => { if (e.target === back) done(false); });
    document.addEventListener('keydown', onKey, true);
    document.body.append(back); yes.focus();
  });
}
const fromBase64 = (b64) => { const s = atob(b64); const out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i); return out; };
/** 지정한 skill 의 역할 스타일을 지금 편집기 문서에 넣는다 → null(넣지 않음) | { added, kept, missing, place } */
export async function addAgencyStyles({ skill, docBase, getAutomation, signal, confirm = confirmStylePlace }) {
  const automation = getAutomation?.();
  if (!automation || !skill?.id || skill.macrosOnly) return null;
  let cur;
  try { cur = documentStyles(automation); } catch { return null; }
  if (!cur.canImport) return null;
  const r = await api(`${docBase}/agency-skill/${encodeURIComponent(skill.id)}/styles${skillQuery(skill)}`, { signal });
  if (!r?.hwpx || !r.names?.length) return null;
  const have = new Set(cur.names.map((n) => n.trim()));
  const missing = r.names.filter((n) => !have.has(n.trim()));
  if (!missing.length) return { added: [], kept: r.names, missing: [], place: null };
  const first = isDefaultStyleSet(cur.names) ? true : await confirm({ skill: skill.name, names: missing });
  // 확인 창이 포커스를 가져가면 기관 서식 패널이 닫혀 그 요청 신호가 끊긴다 — 창 뒤에는 같은 편집기 문서인지만 본다(문서 탭을 닫았으면 그만둔다)
  if (getAutomation() !== automation) return null;
  const out = importAgencyStyles(automation, fromBase64(r.hwpx), missing, first ? 1 : null);
  return { ...out, place: first ? 'second' : 'end' };
}
/**
 * [hwpx-cowork] 2026-12-09 리본 [기관 서식 스타일](사용자 지시): 지정한 skill 의 역할 스타일을 바탕글 다음 2·3·4…번째(Ctrl+2·Ctrl+3…)에
 * skill 의 역할 차례대로 둔다 — 문서에 없는 것은 들이고 있는 것은 옮긴다(확인 창 없음 — 단추가 곧 '2번째부터'). → 알림 글
 */
export async function orderAgencyStylesFor({ skill, docBase, getAutomation, signal }) {
  const automation = getAutomation?.();
  if (!automation) throw new Error('편집기가 아직 준비되지 않았습니다.');
  if (!skill?.id) throw new Error('먼저 이 문서의 기관 서식을 지정하세요.');
  if (skill.macrosOnly) throw new Error('「' + skill.name + '」는 매크로 묶음이라 역할 스타일이 없습니다.');
  const cur = documentStyles(automation);
  if (!cur.canOrder) throw new Error('편집기가 오래된 판입니다. 새로 고친 뒤 다시 눌러 주세요.');
  const r = await api(`${docBase}/agency-skill/${encodeURIComponent(skill.id)}/styles${skillQuery(skill)}`, { signal });
  if (!r?.names?.length) throw new Error('「' + skill.name + '」에는 역할 스타일이 없습니다.');
  if (signal?.aborted || getAutomation() !== automation) return null;
  const have = new Set(cur.names.map((n) => n.trim()));
  const missing = r.names.filter((n) => !have.has(n.trim()));
  const out = orderAgencyStyles(automation, missing.length && r.hwpx ? fromBase64(r.hwpx) : null, r.names, missing);
  const placed = (out.moved || []).length;
  if (!out.changed) return `「${skill.name}」 역할 스타일 ${placed}개가 이미 바탕글 다음(2번째)부터 있습니다`;
  const added = (out.added || []).length;
  return `「${skill.name}」 역할 스타일 ${placed}개를 바탕글 다음(2번째, Ctrl+2)부터 두었습니다` + (added ? ` — 그중 ${added}개는 새로 넣었습니다` : '')
    + (out.missing?.length ? ` · 찾지 못한 스타일 ${out.missing.length}개` : '');
}
// [hwpx-cowork] 2026-12-15 기관 서식을 지정하면 구역마다 용지·여백을 묻고 넣는다(사용자 지시 — 역할 스타일을 2번째부터 넣을 때처럼).
// 고를 것 = skill 예시의 구역별 용지·여백(매크로 '구역 n 용지·여백' — server/agency-macros.js pageSetupValue, 예시 HWPUNIT 그대로).
// 문서 구역 i 의 기본 = 예시 구역 i(예시 구역이 모자라면 예시의 마지막 구역). 모두 이미 같은 값이면 묻지 않는다.
// 창: 구역마다 [그대로 두기 | 예시 구역 k …] 고르기 + [건너뛰기]/[적용](Esc·바깥 누름 = 건너뛰기). 적용은 스냅샷 하나(Ctrl+Z 한 번).
const HU_MM = 25.4 / 7200;
const mmText = (hu) => { const v = Math.round(hu * HU_MM * 10) / 10; return String(v); };
const PAPER_NAMES = [['A4', 210, 297], ['A3', 297, 420], ['A5', 148, 210], ['B4', 257, 364], ['B5', 182, 257], ['Letter', 215.9, 279.4], ['Legal', 215.9, 355.6]];
/** 편집기 용지 값(getPageDef 꼴) → 'A4 세로 · 여백 왼쪽 20 · 오른쪽 20 · 위 15 · 아래 15 · 머리말 10 · 꼬리말 10 (mm)' */
export function pageDefLabel(p) {
  const w = p.width * HU_MM, h = p.height * HU_MM;
  const hit = PAPER_NAMES.find(([, a, b]) => (Math.abs(w - a) < 1 && Math.abs(h - b) < 1) || (Math.abs(w - b) < 1 && Math.abs(h - a) < 1));
  const paper = hit ? hit[0] : `${mmText(p.width)}×${mmText(p.height)}mm`;
  const m = [['marginLeft', '왼쪽'], ['marginRight', '오른쪽'], ['marginTop', '위'], ['marginBottom', '아래'], ['marginHeader', '머리말'], ['marginFooter', '꼬리말']]
    .filter(([k]) => Number.isFinite(p[k])).map(([k, n], i) => `${i ? '' : '여백 '}${n} ${mmText(p[k])}`);
  return [`${paper} ${p.landscape ? '가로' : '세로'}`, ...m].join(' · ') + (m.length ? ' (mm)' : '');
}
const MARGIN_FIELDS = { left: 'marginLeft', right: 'marginRight', top: 'marginTop', bottom: 'marginBottom', header: 'marginHeader', footer: 'marginFooter', gutter: 'marginGutter' };
/** 예시 값(page_setup)을 문서 구역 값에 넣었을 때 달라지는 것이 있나 */
const pageDiffers = (cur, v) => cur.width !== v.width || cur.height !== v.height || !!cur.landscape !== !!v.landscape
  || Object.entries(MARGIN_FIELDS).some(([k, f]) => v.margins?.[k] != null && cur[f] !== v.margins[k]);
/** 확인 창 → null(건너뛰기) | [{ section, choice(예시 차례 | -1 = 그대로) }] */
export function confirmPagePlan({ skill, sections, pages, defaults }) {
  return new Promise((resolve) => {
    const back = document.createElement('div'); back.className = 'agency-style-backdrop';
    const box = document.createElement('div'); box.className = 'agency-style-dialog agency-page-dialog'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-labelledby', 'agency-page-title'); box.dataset.testid = 'agency-page-confirm';
    const h = document.createElement('h2'); h.id = 'agency-page-title'; h.textContent = '구역별 용지·여백';
    const p = document.createElement('p');
    p.textContent = `${skill ? '「' + skill + '」 ' : ''}예시의 용지·여백을 이 문서의 구역마다 넣을까요? 구역마다 넣을 값을 고르세요.`;
    const rows = document.createElement('div'); rows.className = 'agency-page-rows';
    const selects = sections.map((cur, i) => {
      const row = document.createElement('div'); row.className = 'agency-page-row'; row.dataset.testid = 'agency-page-row';
      const id = 'agency-page-sec-' + i + '-' + Math.random().toString(36).slice(2, 7);
      const lab = document.createElement('label'); lab.htmlFor = id; lab.className = 'agency-page-sec'; lab.textContent = `구역 ${i + 1}`;
      const now = document.createElement('small'); now.className = 'agency-page-now'; now.textContent = '지금: ' + pageDefLabel(cur);
      const sel = document.createElement('select'); sel.id = id; sel.dataset.testid = 'agency-page-select';
      const keep = document.createElement('option'); keep.value = '-1'; keep.textContent = '그대로 두기'; sel.append(keep);
      pages.forEach((pg, k) => {
        const o = document.createElement('option'); o.value = String(k);
        // 고르기 칸은 좁아 긴 여백 글이 잘린다 — 칸에는 용지만, 여백까지 든 전체 값은 아래 '넣을 값' 줄에
        o.textContent = `예시 구역 ${pg.value.section + 1} — ${String(pg.label || '').split(' · ')[0]}` + (pageDiffers(cur, pg.value) ? '' : ' (지금과 같음)');
        sel.append(o);
      });
      sel.value = String(defaults[i]);
      const want = document.createElement('small'); want.className = 'agency-page-want';
      const showWant = () => { const pg = pages[Number(sel.value)]; want.textContent = pg ? '넣을 값: ' + (pg.label || '') : '넣을 값: 바꾸지 않음'; };
      sel.addEventListener('change', showWant); showWant();
      row.append(lab, sel, now, want); rows.append(row);
      return sel;
    });
    const note = document.createElement('p'); note.className = 'agency-style-note';
    note.textContent = '창을 닫거나 Esc를 누르면 용지는 바꾸지 않습니다. 넣은 뒤에도 Ctrl+Z 한 번으로 되돌릴 수 있습니다.';
    const actions = document.createElement('div'); actions.className = 'agency-style-actions';
    const yes = document.createElement('button'); yes.type = 'button'; yes.className = 'primary'; yes.textContent = '적용'; yes.dataset.testid = 'agency-page-apply';
    const no = document.createElement('button'); no.type = 'button'; no.textContent = '건너뛰기'; no.dataset.testid = 'agency-page-skip';
    actions.append(no, yes); box.append(h, p, rows, note, actions); back.append(box);
    const before = document.activeElement;
    const done = (v) => { document.removeEventListener('keydown', onKey, true); back.remove(); try { before?.focus?.(); } catch { /* 없음 */ } resolve(v); };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(null); return; }
      if (e.key !== 'Tab') return;
      // 창 안에서만 돈다(고르기 칸 → 건너뛰기 → 적용 → 처음)
      const order = [...selects, no, yes];
      const i = order.indexOf(document.activeElement);
      e.preventDefault();
      order[(i + (e.shiftKey ? order.length - 1 : 1)) % order.length]?.focus();
    };
    yes.onclick = () => done(selects.map((s, i) => ({ section: i, choice: Number(s.value) })));
    no.onclick = () => done(null);
    back.addEventListener('mousedown', (e) => { if (e.target === back) done(null); });
    document.addEventListener('keydown', onKey, true);
    document.body.append(back); yes.focus();
  });
}
/** 지정한 skill 의 구역별 용지·여백을 묻고 넣는다 → null(묻지 않음·건너뜀) | { changed, sections } */
export async function addAgencyPages({ skill, getAutomation, signal, confirm = confirmPagePlan }) {
  const automation = getAutomation?.();
  if (!automation || !skill?.id) return null;
  const marks = (skill.macros || []).map((m, i) => ({ ...m, i })).filter((m) => m.kind === 'page_setup');
  if (!marks.length) return null;
  let sections;
  try { sections = documentPages(automation); } catch { return null; }
  if (!sections.length) return null;
  const got = await Promise.all(marks.map(async (m) => {
    try {
      const v = await api('/api/chat/skills/' + encodeURIComponent(skill.id) + '/macros/' + m.i + skillQuery(skill), { signal });
      return v?.kind === 'page_setup' && Number.isInteger(v.section) ? { value: v, label: v.label || m.label || '' } : null;
    } catch { return null; }
  }));
  const pages = got.filter(Boolean).sort((a, b) => a.value.section - b.value.section);
  if (!pages.length || signal?.aborted || getAutomation() !== automation) return null;
  const defaults = sections.map((_, i) => { const k = pages.findIndex((pg) => pg.value.section === i); return k >= 0 ? k : pages.length - 1; });
  // 고를 값이 하나뿐이고 모든 구역이 이미 그 값이면 물을 것이 없다
  if (pages.length === 1 && sections.every((cur) => !pageDiffers(cur, pages[0].value))) return null;
  const plan = await confirm({ skill: skill.name, sections, pages, defaults });
  if (!plan || getAutomation() !== automation) return null;
  const list = plan.filter((x) => x.choice >= 0 && pages[x.choice]).map((x) => ({ section: x.section, value: pages[x.choice].value }));
  if (!list.length) return { changed: 0, sections: sections.length };
  return { changed: applyPageSetups(automation, list), sections: sections.length };
}
/** 지정 알림 글: 기관 서식 이름 + 넣은 스타일 + 맞춘 용지 */
// [hwpx-cowork] 2026-12-21 noun = 부르는 이름(사용자 지시 — AI 작업·대화 탭 화면은 '서식', 그 밖은 '기관 서식')
export function assignedMessage(skill, styles, pages, noun = '기관 서식') {
  if (!skill) return '이 문서의 ' + noun + ' 지정을 풀었습니다';
  const n = styles?.added?.length || 0;
  return skill.name + ' · 최신판 사용' + (n ? ` · 스타일 ${n}개를 ${styles.place === 'end' ? '맨 끝에' : '바탕글 다음(2번째)부터'} 넣었습니다` : '')
    + (pages?.changed ? ` · 구역 ${pages.changed}개의 용지·여백을 맞췄습니다` : '');
}

// 이 문서의 기관 서식 고르기(패널·문서 옵션이 함께 쓴다). 고르는 즉시 저장한다.
export const AgencySkillSelect = {
  // [hwpx-cowork] 2026-12-21 noun = 부르는 이름(skill 관리 창 머리 칸 = AI 작업·대화 탭 화면은 '서식' — chat.js SkillManager, 문서 옵션·옛 패널은 기본 '기관 서식')
  props: { compact: Boolean, skillsList: { type: Array, default: null }, noun: { type: String, default: '기관 서식' } },
  emits: ['changed'],
  template: `<div class="agency-assign" data-testid="agency-assign" v-if="available">
    <label :for="selId" class="agency-assign-label">이 문서의 {{ noun }}</label>
    <select :id="selId" data-testid="agency-assign-select" :disabled="!canAssign || saving || loading" :value="current" @change="assign($event.target.value)">
      <option value="">지정 안 함</option>
      <option v-if="standardOk || standard" value="standard">표준서식</option>
      <option v-for="k in choices" :key="k.id" :value="k.id">{{ k.name }}{{ k.macrosOnly ? ' (매크로 묶음)' : '' }}</option>
    </select>
    <span v-if="assigned?.version" class="agency-edition" data-testid="agency-latest">최신 {{ assigned.version }}판 사용</span>
    <p class="agency-assign-help">이 문서의 AI 요청마다 skill 로 함께 가고 매크로에 쓰입니다.{{ canAssign ? ' 선택하면 바로 저장됩니다.' : ' 문서를 고칠 수 있는 사람만 바꿀 수 있습니다.' }}</p>
    <label v-if="assigned && assigned.sentences" class="agency-sentences-toggle" data-testid="agency-sentences-toggle">
      <input type="checkbox" :checked="assigned.sentences.on" :disabled="!canAssign || saving || loading" @change="toggleSentences($event.target.checked)">
      <span>문장 본보기도 함께 보내기 <small>(역할 {{ assigned.sentences.roles }}개 · 끄면 서식만 따릅니다)</small></span>
    </label>
    <p v-if="error" class="agency-macro-message" role="alert">{{ error }}</p>
  </div>`,
  setup(props, { emit }) {
    const d = inject('doc');
    const getAutomation = inject('documentAutomation', null);
    const skills = ref(Array.isArray(props.skillsList) ? props.skillsList : []), assigned = ref(null), loading = ref(true), saving = ref(false), error = ref(''), available = ref(true);
    if (props.skillsList !== null) watch(() => props.skillsList, (v) => { if (Array.isArray(v)) skills.value = v; });
    const selId = 'agency-assign-' + d.s.id + (props.compact ? '-opt' : '');
    const canAssign = computed(() => !!d.s.canEdit && !d.s.readOnly);
    // [hwpx-cowork] 2026-12-20 표준서식도 서식묶음 하나(features.formatBundle 서버 — PUT sid 'standard', 응답 standard: true)
    const standard = ref(false);
    const standardOk = computed(() => !!state.config?.features?.formatBundle);
    const current = computed(() => (standard.value ? 'standard' : assigned.value?.id || ''));
    const choices = computed(() => {
      const list = skills.value.filter(usable);
      if (assigned.value && !list.some(k => k.id === assigned.value.id)) list.unshift(assigned.value);
      return list;
    });
    const requests = new AbortController();
    // 다른 곳(리본·패널·문서 옵션)에서 바꾸면 따라간다
    const onAssigned = (e) => {
      if (e.detail?.doc !== d.s.id) return;
      assigned.value = e.detail.skill || null; standard.value = !e.detail.skill && !!e.detail.standard;
      emit('changed', assigned.value, standard.value);
    };
    onMounted(async () => {
      window.addEventListener(AGENCY_ASSIGNED_EVENT, onAssigned);
      try {
        // [hwpx-cowork] 2026-12-05 부모(AgencyMacroMenu)가 skills 를 함께 넘기면 중복 /api/chat/skills 호출을 생략한다
        const [a, b] = await Promise.all([
          api(d.base + '/agency-skill', { signal: requests.signal }),
          props.skillsList !== null ? Promise.resolve(null) : api('/api/chat/skills', { signal: requests.signal }),
        ]);
        assigned.value = a?.skill || null; standard.value = !a?.skill && a?.standard === true;
        if (b) skills.value = b.skills || [];
        emit('changed', assigned.value, standard.value);
      } catch (e) { if (!requests.signal.aborted) available.value = false; }
      finally { loading.value = false; }
    });
    // 부모가 목록을 넘기지 않으면 skill 목록이 바뀔 때 스스로 다시 읽는다(AI 가 이 대화에서 기관 서식을 배운 직후 등)
    const offSkills = props.skillsList !== null ? () => {} : onSkillsChanged(d, async () => { try { skills.value = (await api('/api/chat/skills', { signal: requests.signal })).skills || []; } catch { /* 그대로 */ } });
    onBeforeUnmount(() => { requests.abort(); offSkills(); window.removeEventListener(AGENCY_ASSIGNED_EVENT, onAssigned); });
    async function assign(sid) {
      if (!canAssign.value || saving.value) return;
      saving.value = true; error.value = '';
      const before = assigned.value; const beforeStd = standard.value;
      try {
        const std = sid === 'standard';
        const r = await api(d.base + '/agency-skill', { method: 'PUT', body: std ? { sid: 'standard', skill: 'standard' } : { sid: sid || null }, signal: requests.signal });
        assigned.value = r?.skill || (sid && !std ? skills.value.find(k => k.id === sid) || null : null);
        standard.value = !assigned.value && r?.standard === true;
        emit('changed', assigned.value, standard.value);
        try { window.dispatchEvent(new CustomEvent(AGENCY_ASSIGNED_EVENT, { detail: { doc: d.s.id, skill: assigned.value || null, standard: standard.value } })); } catch { /* 무시 */ }
        if (std) { toast(standard.value ? '이 문서의 ' + props.noun + '을 표준서식으로 지정했습니다' : '이 서버는 표준서식을 지정하지 못합니다', standard.value ? {} : { kind: 'error' }); return; }
        // 지정은 저장됐다 — 스타일 넣기가 실패해도 지정은 그대로 두고 알린다
        let styles = null, pages = null;
        if (assigned.value && (assigned.value.id !== before?.id || assigned.value.version !== before?.version)) {
          try { styles = await addAgencyStyles({ skill: assigned.value, docBase: d.base, getAutomation, signal: requests.signal }); }
          catch (e) { if (!requests.signal.aborted) toast(props.noun + '은 지정했지만 스타일을 넣지 못했습니다: ' + e.message, { kind: 'error', ms: 6000 }); }
          // [hwpx-cowork] 2026-12-15 이어서 구역별 용지·여백을 묻고 넣는다(매크로 목록은 skill 목록 쪽에 있다)
          try { pages = await addAgencyPages({ skill: documentSkill(skills.value.find(k => k.id === assigned.value.id) || assigned.value, assigned.value, d.s.id), getAutomation, signal: requests.signal }); }
          catch (e) { if (!requests.signal.aborted) toast(props.noun + '은 지정했지만 용지·여백을 넣지 못했습니다: ' + e.message, { kind: 'error', ms: 6000 }); }
        }
        if (!requests.signal.aborted || styles || pages) toast(assignedMessage(assigned.value, styles, pages, props.noun));
      } catch (e) { if (!requests.signal.aborted) { assigned.value = before; standard.value = beforeStd; error.value = e.message; } }
      finally { saving.value = false; }
    }
    // [hwpx-cowork] 2026-12-06 문장 본보기 켬/끔 — 지정은 그대로(sid 없이 sentences 만 보낸다)
    async function toggleSentences(on) {
      if (!canAssign.value || saving.value || !assigned.value) return;
      saving.value = true; error.value = '';
      const before = assigned.value;
      try {
        const r = await api(d.base + '/agency-skill', { method: 'PUT', body: { sentences: !!on }, signal: requests.signal });
        assigned.value = r?.skill || before;
        toast(on ? '문장 본보기를 함께 보냅니다' : '문장 본보기를 보내지 않습니다(서식만 따름)');
        emit('changed', assigned.value, standard.value);
        announceAgencyAssigned(d.s.id, assigned.value);
      } catch (e) { if (!requests.signal.aborted) { assigned.value = { ...before }; error.value = e.message; } }
      finally { saving.value = false; }
    }
    return { selId, skills, assigned, standard, standardOk, current, choices, loading, saving, error, available, canAssign, assign, toggleSentences };
  },
};

/** skill 의 매크로를 단추 묶음으로 나눈다 — 뼈대·표(새 표/꼴)·표 꼴·용지·예전 매크로(i = skill 안 차례) */
export const macroPart = (k, kind) => (k.macros || []).map((m, i) => ({ ...m, i }))
  .filter(m => kind === 'legacy' ? !['skeleton', 'table_look', ...PAGE_KINDS].includes(m.kind) && !(m.kind === 'table' && m.source) : kind === 'page' ? PAGE_KINDS.includes(m.kind) : kind === 'table' ? m.kind === 'table' && !!m.source : m.kind === kind);

/**
 * [hwpx-cowork] 2026-12-09 skill 하나의 매크로 단추(뼈대 넣기·표·표 꼴·용지·매크로) — 기관 서식 패널과 skill 창(chat.js — 사용자 지시
 * '기관 서식 메뉴를 skill 메뉴와 통합')이 함께 쓴다. 실행은 runSkillMacro(리본 단추와 같은 길), 실패는 칸 안 알림 + toast.
 */
export const AgencySkillMacros = {
  props: { skill: Object, automation: Function, writable: Boolean },
  emits: ['applied'],
  template: '<template v-if="part(\'skeleton\').length"><h3>뼈대 넣기</h3>' +
    '<button v-for="m in part(\'skeleton\')" :key="\'s\'+m.i" type="button" data-kind="skeleton" :disabled="busy || !writable" @click="run(m)">' +
    '<span>{{ m.name }}</span><small v-if="m.use">{{ m.use }}</small><small v-if="m.lead" class="agency-lead">문서 맨 앞에 넣는 뼈대입니다</small></button></template>' +
    '<template v-if="part(\'table\').length"><h3>표</h3>' +
    '<button v-for="m in part(\'table\')" :key="\'b\'+m.i" type="button" data-kind="table" :disabled="busy || !writable" @click="run(m)">' +
    '<span>{{ m.name }}</span><small>표 안에서 누르면 꼴 입히기 · 표 밖에서 누르면 새 표</small><small v-if="m.lead" class="agency-lead">문서 맨 앞에 넣는 뼈대입니다</small></button></template>' +
    '<template v-if="part(\'table_look\').length"><h3>표 꼴 입히기</h3>' +
    '<button v-for="m in part(\'table_look\')" :key="\'t\'+m.i" type="button" data-kind="table_look" :disabled="busy || !writable" @click="run(m)">' +
    '<span>{{ m.name }}</span><small>본문 표를 선택한 뒤 누르세요</small></button></template>' +
    '<template v-if="part(\'page\').length"><h3>용지·쪽 번호</h3>' +
    '<button v-for="m in part(\'page\')" :key="\'p\'+m.i" type="button" :data-kind="m.kind" :disabled="busy || !writable" @click="run(m)">' +
    '<span>{{ m.name }}</span><small>{{ m.label || labels[m.kind] }}</small><small>커서가 있는 구역에 넣습니다</small></button></template>' +
    '<template v-if="part(\'legacy\').length"><h3>매크로</h3>' +
    '<button v-for="m in part(\'legacy\')" :key="\'m\'+m.i" type="button" :data-kind="m.kind" :disabled="busy || !writable" @click="run(m)">' +
    '<span>{{ m.name }}</span><small>{{ labels[m.kind] }}</small></button></template>' +
    '<p v-if="error" class="agency-macro-message" role="alert" data-testid="agency-macro-run-error">{{ error }}</p>',
  setup(props, { emit }) {
    const busy = macroBusy, error = ref('');
    const requests = new AbortController();
    onBeforeUnmount(() => requests.abort());
    const part = (kind) => macroPart(props.skill, kind);
    async function run(m) {
      if (busy.value || !props.writable) return;
      busy.value = true; error.value = '';
      try {
        const done = await runSkillMacro(props.skill, m, m.i, { getAutomation: props.automation, stillWritable: () => props.writable, signal: requests.signal });
        if (done) emit('applied');
      } catch (e) {
        if (!requests.signal.aborted) { error.value = e.message; toast(e.message, { kind: 'error', ms: 6000 }); }
      } finally { busy.value = false; }
    }
    return { busy, error, part, labels, run };
  },
};

// 기관 서식 패널(리본 [기관 서식] 아래) — 2026-12-09 부터 리본은 skill 창(기관 서식 거르기)을 연다. 이 패널은 대화 탭이 없는 문서(체험 문서 등)에서만 쓴다(app.js)
export const AgencyMacroMenu = {
  components: { AgencySkillSelect, AgencySkillMacros },
  props: { automation: Function, writable: Boolean },
  emits: ['learn', 'learn-skill', 'applied'],
  template: '<h2 id="agency-macro-title">기관 서식</h2>' +
    '<AgencySkillSelect :skills-list="skills" @changed="k => assigned = k"/>' +
    '<p v-if="error" class="agency-macro-message" role="alert" data-testid="agency-macro-error">{{ error }}</p>' +
    '<p v-if="loading" class="agency-macro-message" role="status">기관 서식을 불러오는 중…</p>' +
    '<p v-else-if="!ordered.length && !error" class="agency-macro-message">넣을 서식이 없습니다. 예시 문서로 기관 서식을 학습하거나 AI에 매크로를 요청하세요.</p>' +
    '<details v-for="k in ordered" :key="k.id" class="office-popover-group agency-macro-group" :data-skill="k.id" :open="k.id === assignedId || ordered.length === 1">' +
    '<summary><span class="agency-skill-name">{{ k.name }}</span><small v-if="k.id === assignedId" class="agency-assigned-mark">이 문서</small></summary>' +
    '<AgencySkillMacros :skill="k" :automation="automation" :writable="writable" @applied="$emit(\'applied\')"/>' +
    '</details>' +
    '<div class="office-popover-group agency-macro-foot">' +
    '<button type="button" data-testid="agency-learn-open" :disabled="busy" @click="$emit(\'learn-skill\')">예시로 기관 서식 학습…</button>' +
    '<button type="button" data-testid="agency-macro-learn" :disabled="busy" @click="$emit(\'learn\')">AI로 매크로 만들기…</button></div>',
  setup() {
    const doc = inject('doc');
    const skills = ref([]), error = ref(''), busy = macroBusy, loading = ref(true), assigned = ref(null);
    const assignedId = computed(() => assigned.value?.id);
    const requests = new AbortController();
    const ordered = computed(() => {
      const list = skills.value.map(k => documentSkill(k, assigned.value, doc.s.id)).filter(k => k.agency?.format !== 'pptx' && k.macros?.length);
      const i = list.findIndex(k => k.id === assignedId.value);
      if (i > 0) list.unshift(...list.splice(i, 1));
      return list;
    });
    onMounted(async () => {
      try {
        const { skills: list } = await api('/api/chat/skills', { signal: requests.signal });
        skills.value = list;
      } catch (e) { if (!requests.signal.aborted) error.value = e.message; }
      finally { loading.value = false; }
    });
    // [hwpx-cowork] 2026-12-15 패널이 열려 있는 동안 skill 목록이 바뀌면 다시 읽는다
    const offSkills = onSkillsChanged(doc, async () => { try { skills.value = (await api('/api/chat/skills', { signal: requests.signal })).skills || []; } catch { /* 그대로 */ } });
    onBeforeUnmount(() => { requests.abort(); offSkills(); });
    return { skills, ordered, assigned, assignedId, loading, error, busy };
  },
};

