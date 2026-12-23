// [hwpx-cowork] 2026-12-10 서식 점검(docs/FORMAT_WORK_PLAN_2026-12-09.md §5.3 — 표준서식 스킬 validate.py 의 WARN 을 서버에).
// 서식별 금지 목록이 아니라 문서에서 셀 수 있는 어긋남만 낸다 — 막지 않는다(저장·반영은 그대로, done 은 넘침·번호가 남았을 때 한 번만 되돌려 준다 — server/format-check-service.js).
// 문서 하나(보통 '이 요청의 대기 제안을 모두 반영한 사본' — server/page-estimate.js)를 읽기만 하는 순수 함수다. 쪽 조판이 필요한 항목(거의 빈 쪽)은 쪽 수 어림의 결과를 받는다.
//
// 갈래(계획 §5.3 표 그대로)와 항목 kind:
//   overflow(넘침)  table_width · picture_width(본문 폭을 넘는 표·그림) · tall_inline(한 쪽보다 긴 글자처럼 표) · sparse_page(거의 빈 쪽 — 쪽 수 어림 결과)
//                   · cell_wrap(좁은 칸에서 글이 한두 자씩 갈려 줄이 바뀜 — 쪽 수 어림 결과, 2026-12-20, 막지 않는다)
//                   · img_box(배경 그림 칸의 세로 여유가 지정 서식 예시의 같은 칸보다 크게 줄어 글이 그림 틀에 닿음 — 쪽 수 어림 결과, 2026-12-21, 막지 않는다)
//   number(번호)    ref_mismatch(본문의 '표 N'·'그림 N' 이 캡션 번호에 없음) · numbered_no_caption(번호를 차지하는 캡션 없는 표·그림) · bullet_overlap(자동 글머리와 글의 같은 기호)
//   format(서식 일치 — 지정된 서식이나 문서 다수가 있을 때만) no_role(역할 스타일 없는 글 문단) · role_section(지정 서식의 예시가 다른 구역에만 쓰는 역할 — 2026-12-11) · style_override(스타일과 다르게 덧준 서식) · object_minority(다수와 옵션이 다른 표·그림) · paper(용지·여백이 서식과 다름)
//                       · cell_share(지정 서식의 예시는 그 구역 글이 거의 표 칸 안인데 본문으로 풀어 씀) · lead_hang(글 앞 공백이 내어쓰기보다 넓어 둘째 줄이 첫 줄 글보다 왼쪽) · break_hang(내어쓰기 문단 안에서 줄 나눔으로 이은 목록) — 2026-12-12, 뒤의 둘은 서식 지정이 없어도 센다
//   render(그리기)  font_missing(서버에 없는 글꼴 — 알림만, 한컴 HFT 글꼴은 빼고)
//   page(쪽 채움)   sparse_page(위 — 2026-12-14 이 갈래로) · orphan_head(쪽 끝에 홀로 남은 제목 — 쪽 수 어림 결과, 2026-12-19) — 둘 다 막지 않는다
// 항목마다 고치는 길 한 줄(fix — 오류 글 꼴: 사실·하는 법 — 글은 모두 아래 FIX 한 곳). done 을 되돌려 주는 항목은 BLOCKING(넘침 가운데 거의 빈 쪽을 뺀 것 · 글머리 겹침)
// — 그것도 이 요청의 제안을 모두 반영한 사본에 새로 생긴 것만(markFresh — server/format-check-service.js).
import { sectionTextWidth, sectionTextHeight, scanTables } from '../engine/table.js';
import { scanPictures } from '../engine/picture.js';
import { Section, isObjectAnchor } from '../engine/section.js';
import { styleDefinitions, formattingCatalogReadOnly, sameShapeValues } from '../engine/formatting.js';
import { captionIn } from '../engine/caption-place.js';
import { attr } from '../engine/xmlscan.js';
import { tocRegions, physicalParas } from '../engine/toc.js';
import { paraMarker } from '../engine/table-edit.js';
import { headingMarker, captionShower } from './mcp2/views.js';
import { TableOpSchemaV3, TableOpSchemaAgency } from './table-schema.js';
import { agencySkillOn } from './agency-flag.js';
import { standardStyleSource } from '../engine/page-layout.js';
import { openObjectStyles, onlyFontDiffers, OWN_OBJECT_STYLES } from '../engine/agency/object-look.js';   // [hwpx-cowork] 2026-12-22 서버가 고른 단위 줄·주석의 예시 글꼴

// [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 거의 빈 쪽(sparse_page)은 '넘침'이 아니라 따로 '쪽 채움' 갈래(page)다: 넘침 갈래로 영수증에 나와 AI 가 고쳐야 할
// 넘침(본문 폭을 넘는 표 같은)으로 읽었다. 막지 않는 것은 그대로(BLOCKING 밖), 셈·고치는 길(FIX.sparse_page)도 그대로
export const CHECK_GROUPS = Object.freeze({ overflow: '넘침', page: '쪽 채움', number: '번호', format: '서식 일치', render: '그리기' });
const GROUP_ORDER = Object.keys(CHECK_GROUPS);
// done 을 한 번 되돌려 주는 항목(사용자 결정 7 — 넘침·번호). 거의 빈 쪽은 장마다 새 쪽 같은 서식의 결과일 때가 많아 넣지 않는다(카드·영수증에는 보인다).
// 2026-12-10 독립 검토: 번호를 차지하는 캡션 없는 표(numbered_no_caption)는 지금 고치는 길이 캡션 넣기뿐이라(표지 표에 제목을 넣으라는 셈) 보고만,
// 본문 '표 N'(ref_mismatch)은 셈이 글에 기대 오탐이 있어 보고만 한다
export const BLOCKING = Object.freeze(new Set(['table_width', 'picture_width', 'tall_inline', 'bullet_overlap']));
const HU_MM = 7200 / 25.4;
const mm = (hu) => Math.round(Number(hu) / HU_MM);
const TOL = Math.round(HU_MM * 0.5);   // 0.5mm — 한/글이 표 폭을 반올림해 저장하는 차이는 넘침으로 보지 않는다
const LIST_MAX = 60;                    // 자세히 보기에 싣는 항목 수(셈은 모두)
const GROUP_MAX = 20;                   // 갈래 하나가 자세히 보기에 싣는 항목 수
const REFS_MAX = 8;                     // 묶음 항목(역할 없는 문단 등)의 주소 수
const attrOf = (s, k) => (new RegExp(`\\s${k}="([^"]*)"`).exec(s || '') || [])[1];
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return [...t].length > n ? `${[...t].slice(0, n - 1).join('')}…` : t; };

// ── 고치는 길(fix) 글 — 모두 여기 한 곳(op 가 늘면 이곳만 고친다) ──
// 번호 종류 칸(numbering — 레인 A 의 table_edit {op:'table', numbering}): 운영 스키마에 그 칸이 있을 때만 그 길을 알린다(없으면 캡션 넣기만)
// 모델이 받는 table 꼴에 numbering 칸이 있을 때만(레인 A — 지금은 기관 서식 켬의 꼴에만 있다) 그 길을 싣는다
const canNumberingNone = () => !!(agencySkillOn() ? TableOpSchemaAgency : TableOpSchemaV3)?.shape?.numbering;
export const FIX = Object.freeze({
  table_width: (key, w) => `table_edit {table:'${key}', ops:[{op:'table', width_mm:${w}}]} — 칸 너비는 비율대로 준다`,
  tall_inline: (key) => `table_edit {table:'${key}', ops:[{op:'table', treat_as_char:false, page_break:'CELL'}]} — 쪽 경계에서 나뉜다`,
  picture_width: (key, w) => `figure 의 replace:'${key}' 에 width_mm:${w} 이하(같은 그림은 attachment_id 로)`,
  numbered_no_caption: (what, key) => (what === '표'
    ? `${canNumberingNone() ? `번호가 필요 없는 배치용 표면 번호 종류를 없음으로(table_edit {table:'${key}', ops:[{op:'table', numbering:'none'}]}), 자료 표면 ` : ''}캡션을 넣는다(table_edit {table:'${key}', ops:[{op:'table', caption:'제목'}]}) — 뒤 표의 캡션 번호가 맞춰진다`
    : `캡션을 넣는다(figure_edit {figure:'${key}', caption:'제목'}) — 뒤 그림의 캡션 번호는 이 그림 몫을 센다`),
  ref_mismatch: (label) => `캡션 번호를 밀어낸 개체(번호를 차지하는 캡션 없는 ${label})를 고치거나, 본문의 번호를 replace 로 캡션에 맞춘다`,
  bullet_overlap: () => 'replace 로 글 앞의 기호를 지운다(자동 글머리는 문단 모양이 그린다)',
  no_role: () => "format {at:[주소…], style:'역할 이름'} — 같은 역할 문단을 한 op 에",
  role_section: (here) => `${here.length ? `그 구역의 역할(${here.slice(0, 8).map((n) => `「${n}」`).join('·')})로 ` : ''}format {at:[주소…], style:'역할 이름'} — 예시의 그 구역이 같은 내용을 표 칸에 두면 그 꼴을 본뜬다. 이 구역에 쓰는 것이 내용에 맞으면 그대로 둔다`,  // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 판단 자료(cell_share 와 같은 맺음)
  style_override: (name) => `같은 꼴로 맞출 것이면 format {at:[주소…], style:'${name}'}(덧준 서식을 걷는다), 덧준 꼴이 맞으면 styles 의 define 으로 스타일을 그 꼴로`,
  object_minority: (label, top) => `${label} 속성을 다수(${top})에 맞춘다`,
  paper: (si) => `{op:'paper', section:${si}, ...}에 서식 값(skill 의 용지 줄)을 준다`,
  font_missing: () => '알림만 — 한/글에서는 그 PC 의 글꼴로 그린다(글꼴을 바꾸려면 format·styles). 한컴 HFT 글꼴은 알리지 않는다(같은 계열 Noto 로 그림)',
  // 2026-12-12 30쪽 공고문 실험 8 평가(사용자 지시 3번): 서식이 표 칸에 두는 내용을 본문으로 풀어 씀 · 앞 공백과 내어쓰기 어긋남 · 내어쓰기 칸의 줄 나눔 목록
  cell_share: () => "예시의 그 구역 표를 본뜬다 — 같은 구조의 표는 table 의 like, 칸 안 여러 줄(글머리·내어쓰기)까지는 뼈대(skeleton)나 insert_document 의 fill 로 칸 글을 바꾼다. 내용이 서식과 다른 짜임이라 본문으로 쓴 것이면 그대로 둔다",
  lead_hang: () => '글 앞 공백 수를 그 꼴의 내어쓰기에 맞게 고친다(replace 로 앞 공백만 — 예시의 같은 스타일 문단이 쓰는 수) 또는 그 앞 공백에 맞는 내어쓰기의 스타일로 바꾼다(format {at:[주소…], style})',
  break_hang: () => "항목마다 문단으로 나눈다 — 표 칸이면 replace {at:{table,row,col}, whole:true, with:'항목마다 한 줄'}(with 의 줄마다 한 문단), 본문이면 항목마다 insert 문단으로. 줄 나눔 뒤 줄을 일부러 들여 둔 것이면 그대로 둔다",
  // 2026-12-10 측정 S1: 문단 간격을 스타일과 다르게 덧줘 쪽을 맞춘 AI 가 서식 일치 항목을 새로 만들었다 — 두 항목의 관계를 사실로 싣는다
  // 2026-12-19 쪽 끝에 홀로 남은 제목(쪽 사실표와 같은 판정 — 쪽 수 어림의 heads): 바로 낼 고치기는 영수증 pages.heads[].fix
  orphan_head: (fix) => (fix?.op ? `format {at:'${fix.op.at}', paragraph:{pageBreakBefore:true}} — 그 제목이 다음 쪽에서 시작한다` : fix?.patch ? '영수증 pages.heads[].fix 의 patch(그 제목 앞에서 새 쪽)' : "format {at:'<그 제목 문단>', paragraph:{pageBreakBefore:true}} — 그 제목이 다음 쪽에서 시작한다") + '. 서식이 그 자리에서 쪽을 나누지 않는 것이 맞으면 그대로 둔다',
  // 2026-12-20 좁은 칸 줄 바뀜(쪽 수 어림의 cellWraps — 칸 폭은 글자 수에 맞춰 늘지 않고 높이만 는다): 고르는 길은 나열만(어느 것이 맞는지는 내용과 서식이 정한다)
  cell_wrap: (key, c) => `글을 칸 폭에 드는 길이로 줄이거나(replace {at:{table:'${key}', row:${c.row}, col:${c.col}}}) · 글자 장평을 줄이거나(format 의 char.ratioPct) · 칸 너비를 넓힌다(table_edit {table:'${key}', ops:[{op:'col_widths', widths:[…]}]}). 지정 서식 예시에 같은 칸 폭·글자 크기의 줄 바뀜이 있으면 세지 않는다`,
  // 2026-12-21 배경 그림 칸의 세로 여유(쪽 수 어림의 imgBoxes — 그림은 칸 크기에 맞춰 그려지고 글은 칸 높이만큼 는다): 고르는 길은 나열만
  img_box: (c) => `${c.cut ? `약 ${c.cut}줄(${c.cutChars}자쯤)을 줄이면 예시만큼 자리가 남는다 — ` : ''}그 칸의 글을 예시의 줄 수 안으로 줄이거나(replace {at:{table:'${c.ref}', row:${c.row}, col:${c.col}}}) · 글을 다른 칸·본문으로 나눈다. 칸 위아래에 남는 자리가 그대로여도 괜찮으면 그대로 둔다`,
  sparse_page: () => '앞 쪽에서 넘친 몇 줄이면 그 글을 줄이거나 쪽 나눔 자리를 옮긴다 — 서식이 정한 새 쪽이면 그대로 둔다. 문단 간격·줄 간격을 스타일과 다르게 덧주면 서식 일치(style_override)로 센다(허용 범위 안의 tighten 은 세지 않는다)',
});

/** 다단 나누기 전 본문 폭(HWPUNIT) — 쪽 기준 배치는 단을 가로질러 놓인다 */
const fullTextWidth = (sec) => {
  const pp = /<hp:pagePr\b[^>]*>/.exec(sec.xml)?.[0]; const mg = /<hp:pagePr\b[^>]*>\s*<hp:margin\b[^>]*>/.exec(sec.xml)?.[0];
  if (!pp || !mg) return sectionTextWidth(sec);
  const w = Number(attrOf(pp, 'width')) || 0; const h = Number(attrOf(pp, 'height')) || 0;
  const pageW = attrOf(pp, 'landscape') === 'NARROWLY' ? Math.max(w, h) : w;
  const m = mg.slice(mg.indexOf('<hp:margin'));
  const tw = pageW - (Number(attrOf(m, 'left')) || 0) - (Number(attrOf(m, 'right')) || 0) - (Number(attrOf(m, 'gutter')) || 0);
  return tw > 2000 ? tw : sectionTextWidth(sec);
};

/**
 * [hwpx-cowork] 2026-12-22 지시 글이 이름을 적은 스타일(실제 AI 확인 W3 — '스타일 「핵심 요약」을 새로 만들어서 써 줘'를 그대로 한 문단 11개를 '역할 스타일 아님'으로 셌다):
 * names 가운데 text 에 그 이름이 그대로 있는 것만(두 글자부터, 긴 이름 먼저 — '핵심 요약'이 있으면 그 안의 '요약'은 세지 않는다). 비슷한 이름은 찾지 않는다.
 * 문서 요소를 부르는 보통 낱말과 같은 이름('본문'·'제목'·'각주' — 한/글 기본 스타일 등)은 스타일로 부른 꼴(따옴표·괄호로 싸거나 바로 옆에 '스타일')일 때만:
 * '본문을 고쳐 줘'가 「본문」 스타일을 시킨 것이 되지 않게
 */
const COMMON_WORD_STYLE = /^(?:바탕글|본문|개요\s*\d*|머리말|꼬리말|각주|미주|메모|쪽\s*번호|캡션|차례(?:\s*제목|\s*\d+)?|목차|제목(?:\s*\d+)?|소제목|부제목|표|그림)$/u;
export function askedStyleNames(text, names) {
  let rest = String(text ?? '').normalize('NFC'); const out = [];
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const list = [...new Set((names || []).filter((n) => typeof n === 'string' && [...n.trim()].length >= 2))].sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
  for (const name of list) {
    const n = esc(name.trim().normalize('NFC'));
    const word = `(?<![\\p{L}\\p{N}])${n}${/[A-Za-z0-9]$/.test(name.trim()) ? '(?![A-Za-z0-9])' : ''}`;
    const re = COMMON_WORD_STYLE.test(name.trim()) ? new RegExp(`(?<=[「『“‘"'<〈《\\[(]\\s*)${n}(?=\\s*[」』”’"'>〉》\\])])|(?<=스타일\\s*)${word}|${word}(?=\\s*스타일)`, 'gu') : new RegExp(word, 'gu');
    let hit = false; rest = rest.replace(re, () => { hit = true; return '\u0000'; });
    if (hit) out.push(name);
  }
  return out.sort();
}

/**
 * 문서 → 점검 결과 { items:[{group, kind, ref?, text, fix}], counts:{group:n}, total, blocking }.
 * ctx: { roles?:Set(지정 기관 서식의 역할 스타일 이름), paper?:[paper op](지정 서식의 용지 — skill manifest),
 *        fonts?:Set(서버에 있는 글꼴 이름 — 소문자, 없으면 그리기 항목을 내지 않는다), known?:[안내 문구](학습 때 표시한 것), skill?: 서식 이름 }
 */
export function formatCheck(doc, ctx = {}) {
  const items = [];
  const add = (group, kind, o) => items.push({ group, kind, ...o });
  const styles = styleDefinitions(doc); const styleById = new Map(styles.map((s) => [s.id, s]));
  const marker = headingMarker(doc);
  const shower = captionShower(doc);
  const bodyText = [];   // 본문 글 문단 { ref, text, sec, p }
  const captionRefs = new Set();
  const placed = [];     // 놓임 꼴(앞 공백·내어쓰기·줄 나눔)을 볼 글 문단(본문·칸·글상자 — 차례 항목 빼고) { ref, text, sec, p }
  const tables = []; const pictures = [];
  // 차례 필드 안 문단(차례 항목)은 한/글이 만든 꼴·제목의 되풀이다 — 서식 일치·번호에서 뺀다
  const tocRefs = tocRefsOf(doc);

  for (const sec of doc.sections) {
    const tw = sectionTextWidth(sec); const th = sectionTextHeight(sec); const fw = fullTextWidth(sec);   // tw = 단 폭(다단이면 한 단), fw = 다단 나누기 전 본문 폭
    const pageW = (() => { const pp = /<hp:pagePr\b[^>]*>/.exec(sec.xml)?.[0]; const w = Number(attrOf(pp, 'width')) || 0; const h = Number(attrOf(pp, 'height')) || 0; return attrOf(pp, 'landscape') === 'NARROWLY' ? Math.max(w, h) : w; })();
    const ti = scanTables(sec);
    for (const t of ti.tables) {
      if (t.hidden || !Section.visibleParagraph(t.owner, 'final')) continue;
      const sz = t.parts['hp:sz'] || ''; const pos = t.parts['hp:pos'] || '';
      const cap = t.captionParas.filter((p) => p.container !== 'hp:fieldBegin');
      for (const p of cap) captionRefs.add(p.ref);
      tables.push({ key: t.key, body: !t.owner.parent, width: Number(attrOf(sz, 'width')) || 0, height: Number(attrOf(sz, 'height')) || 0,
        tac: attrOf(pos, 'treatAsChar') === '1', relTo: attrOf(pos, 'horzRelTo') || '', horz: attrOf(pos, 'horzAlign') || '',
        numbering: t.attrs.get('numberingType') ?? 'TABLE', caption: cap[0]?.ref || null, side: t.captionTag ? captionIn(t.captionTag)?.placement?.side || null : null,
        si: sec.index, start: t.start, tw, fw, th, pageW });
    }
    const seen = new Map();
    for (const pic of scanPictures(sec)) {
      // 숨은 그림(변경 추적으로 지운 것)을 먼저 거른 뒤 센다 — 주소 '문단#n' 이 doc.figures()·read 의 것과 같게
      if (!pic.owner || (typeof doc._hiddenPicture === 'function' && doc._hiddenPicture(pic))) continue;
      const n = (seen.get(pic.owner.ref) || 0) + 1; seen.set(pic.owner.ref, n);
      const head = pic.head; const pos = /<hp:pos\b[^>]*>/.exec(head)?.[0] || '';
      const sz = /<hp:curSz width="(\d+)" height="(\d+)"/.exec(head);
      if (pic.cap) captionRefs.add(pic.cap.ref);
      pictures.push({ key: `${pic.owner.ref}#${n}`, body: pic.body, width: sz ? Number(sz[1]) : 0, tac: attrOf(pos, 'treatAsChar') === '1', relTo: attrOf(pos, 'horzRelTo') || '',
        horz: attrOf(pos, 'horzAlign') || '', wrap: attrOf(pic.open, 'textWrap') || '', numbering: attrOf(pic.open, 'numberingType') ?? 'NONE',
        caption: pic.cap?.ref || null, side: captionIn(head)?.placement?.side || null, si: sec.index, start: pic.start, tw, fw, pageW });
    }
    for (const p of sec.paras) {
      if (p.container === 'hp:fieldBegin' || !Section.visibleParagraph(p, 'final') || tocRefs.has(p.ref)) continue;
      const text = Section.text(p, 'final');
      if (!text.trim()) continue;
      if (!p.parent) bodyText.push({ ref: p.ref, text, sec, p });
      placed.push({ ref: p.ref, text, sec, p });
    }
  }

  // ── 넘침 ──
  // [hwpx-cowork] 2026-12-18 지정 서식 예시에도 같은 넘침(같은 종류·같은 폭·같은 본문 폭 — ctx.wideLooks, exampleWideLooks)이면 서식대로 옮긴 것이다 — 세지 않는다.
  // 기관서식 샘플 30개 평가: 막는 넘침 7건이 모두 예시를 그대로 옮긴 표·그림이었고(예시도 본문보다 1~10mm 넓다) 한/글 인쇄에서 넘친 글이 없었는데,
  // 막는 종류라 끝맺음을 한 번 미루고 '막는 점검이 남은 채 완료'로 보였다(artifacts/check-wide-example-20261218)
  const wideLooks = ctx.wideLooks instanceof Set && ctx.wideLooks.size ? ctx.wideLooks : null;
  const addOverflow = (kind, o) => { if (wideLooks && wideLooks.has(wideKey(kind, o.text))) return; add('overflow', kind, o); };
  for (const t of tables) {
    if (!t.body) continue;   // 칸 안 표는 칸 폭을 따른다(본문 폭과 견주지 않는다)
    // 종이 기준이면 용지 폭, 쪽 기준(단을 가로지르는 배치)이면 다단 나누기 전 본문 폭, 그 밖(글자처럼·단·문단 기준)은 단 폭
    const limit = !t.tac && t.relTo === 'PAPER' ? t.pageW : !t.tac && t.relTo === 'PAGE' ? t.fw : t.tw;
    if (t.width > limit + TOL) addOverflow('table_width', { ref: t.key, text: `${t.key} 표 폭 ${mm(t.width)} > 본문 ${mm(limit)}mm`, fix: FIX.table_width(t.key, mm(limit)), limitMm: Number(mm(limit)) });
    if (t.tac && t.height > t.th + TOL) addOverflow('tall_inline', { ref: t.key, text: `${t.key} 글자처럼 취급한 표 높이 ${mm(t.height)} > 쪽 본문 ${mm(t.th)}mm — 쪽에서 나뉘지 않는다`, fix: FIX.tall_inline(t.key) });
  }
  for (const f of pictures) {
    if (!f.body || (!f.tac && (f.relTo === 'PAPER' || f.wrap === 'BEHIND_TEXT' || f.wrap === 'IN_FRONT_OF_TEXT'))) continue;   // 쪽 배경·글 앞뒤 그림은 일부러 넓게 둔다
    const limit = !f.tac && f.relTo === 'PAGE' ? f.fw : f.tw;
    if (f.width > limit + TOL) addOverflow('picture_width', { ref: f.key, text: `${f.key} 그림 폭 ${mm(f.width)} > 본문 ${mm(limit)}mm`, fix: FIX.picture_width(f.key, mm(limit)) });
  }

  // ── 번호 ──
  const shown = { 표: new Set(), 그림: new Set() };
  const numOf = (ref, label) => {
    const parts = shower(ref); const s = parts?.shown || '';
    const auto = /⟪번호 [^\d⟫]*(\d+)[^⟫]*⟫/.exec(s);
    if (auto) return Number(auto[1]);
    const typed = new RegExp(`^[\\s<\\[〈(（【]*${label}\\s*(\\d{1,3})(?![\\d])`).exec(s);
    return typed ? Number(typed[1]) : null;
  };
  for (const t of tables) if (t.caption) { const n = numOf(t.caption, '표'); if (n != null) shown.표.add(n); }
  for (const f of pictures) if (f.caption) { const n = numOf(f.caption, '그림'); if (n != null) shown.그림.add(n); }
  // 번호를 차지하는 캡션 없는 개체: 같은 번호 종류의 캡션 달린 개체가 뒤에 있을 때만(뒤 번호가 밀린다)
  const after = (a, b) => a.si < b.si || (a.si === b.si && a.start < b.start);
  for (const [list, label, type] of [[tables, '표', 'TABLE'], [pictures, '그림', 'PICTURE']]) {
    for (const o of list) {
      if (o.caption || o.numbering !== type) continue;
      if (!list.some((x) => x.caption && x.numbering === type && after(o, x))) continue;
      add('number', 'numbered_no_caption', { ref: o.key, text: `${o.key} 캡션 없는 ${label}가 ${label} 번호 하나를 차지한다 — 뒤 캡션 번호가 하나씩 밀린다`, fix: FIX.numbered_no_caption(label, o.key) });
    }
  }
  // 뒤에 셈 단위(개·장·가지·건·종·쪽·줄·칸·행·열)가 오면 개체 번호가 아니다('표 3개') · 손으로 쓴 캡션 문단('<표 3> 제목' 으로 시작)은 참조가 아니다
  const REF = /(?<![가-힣A-Za-z])(표|그림)\s*(\d{1,3})(?![\d]|[-.·]\d|\s*(?:개|장|가지|건|종|쪽|줄|칸|행|열))/gu;
  const TYPED_CAPTION = /^[\s<\[〈(（【]*(?:표|그림)\s*\d{1,3}\s*[>\]〉)）】.:]/u;
  const mismatched = [];
  for (const b of bodyText) {
    if (captionRefs.has(b.ref) || TYPED_CAPTION.test(b.text)) continue;
    for (const m of b.text.matchAll(REF)) {
      const set = shown[m[1]]; const n = Number(m[2]);
      if (!set.size || set.has(n)) continue;
      mismatched.push({ ref: b.ref, label: m[1], n });
    }
  }
  for (const x of mismatched) add('number', 'ref_mismatch', { ref: x.ref, text: `[${x.ref}] 본문의 '${x.label} ${x.n}' — 캡션 번호에 없다(캡션: ${[...shown[x.label]].sort((a, b) => a - b).join('·')})`,
    fix: FIX.ref_mismatch(x.label) });
  for (const b of bodyText) {
    let m = ''; try { m = marker(b.ref, b.text); } catch { m = ''; }
    if (m.includes('글과 겹침')) {
      const sym = /⟪자동 ([^·⟫]+)/.exec(m)?.[1]?.trim() || '';
      add('number', 'bullet_overlap', { ref: b.ref, text: `[${b.ref}] 자동 글머리(${sym})와 글 앞 기호가 겹친다 — '${clip(b.text, 24)}'`,
        fix: FIX.bullet_overlap() });
    }
  }

  // [hwpx-cowork] 2026-12-18 '남은 틀 글'(○○○·{{…}}·[ ]·작성 안내 문장) 갈래를 뺐다(사용자 지시 — 샘플 30개 평가: 서식 점검 항목 252개 중 201개가 이 갈래였고,
  // AI 가 이 경고를 따라 고친 결과물은 없었다(남은 수가 경고 뒤에 줄지 않음). 넘침·빈 쪽 같은 진짜 경고를 가렸다. 채우지 않은 서버 자리 {{…}}는 넣을 때의
  // 영수증(unfilled_slots — engine/page-layout.js)이 알린다. engine/agency/leftover.js 는 학습 초안(engine/agency/draft.js)이 그대로 쓴다
  // ── 서식 일치(지정된 서식·문서 다수가 있을 때) ──
  const textParas = bodyText.filter((b) => !captionRefs.has(b.ref) && !(b.p.anchors || []).some((a) => !a.del && isObjectAnchor(a)));
  const styleOf = (b) => attr(b.sec.xml, b.sec.tokens[b.p.openTok], 'styleIDRef') ?? '0';
  const paraPrOf = (b) => attr(b.sec.xml, b.sec.tokens[b.p.openTok], 'paraPrIDRef') ?? '0';
  const roles = ctx.roles instanceof Set && ctx.roles.size ? ctx.roles : null;
  const styled = textParas.filter((b) => styleOf(b) !== '0');
  const majority = textParas.length >= 5 && styled.length / textParas.length >= 0.6;
  if (roles || majority) {
    // 지정 서식의 뼈대가 역할 없이 쓰는 줄의 꼴(ctx.freeLooks — server/format-check-service.js)과 같은 문단은 서식대로다(레인 K — 아래 lineLookKey)
    const free = roles && ctx.freeLooks instanceof Set && ctx.freeLooks.size ? ctx.freeLooks : null;
    const asked = roles && ctx.askedStyles?.length ? new Set(ctx.askedStyles) : null;
    const noRole = textParas.filter((b) => {
      if (!roles) return styleOf(b) === '0';
      const name = styleById.get(styleOf(b))?.name;
      if (asked?.has(name)) return false;   // [hwpx-cowork] 2026-12-22 지시 글이 이름을 적어 시킨 스타일
      return !roles.has(name) && !(free && free.has(lineLookKey(doc, b.sec, b.p, name)));
    });
    if (noRole.length) add('format', 'no_role', { refs: noRole.slice(0, REFS_MAX).map((b) => b.ref), count: noRole.length,
      text: `역할 스타일이 아닌 글 문단 ${noRole.length}개(${roles ? `서식 「${ctx.skill || '지정 서식'}」의 역할 밖` : `문서 다수(${styled.length}/${textParas.length})는 역할 스타일`}) — ${noRole.slice(0, REFS_MAX).map((b) => b.ref).join(' · ')}${noRole.length > REFS_MAX ? ' …' : ''}`,
      fix: FIX.no_role() });
  }
  // [hwpx-cowork] 2026-12-11 역할의 구역(30쪽 공고문 실험 r07 — 본문 장의 「사업 개요 항목」(○ 15pt)을 첨부(RFP) 구역 본문에 썼다):
  // ctx.roleSections = { sections, only: Map(역할 이름 → 예시에서 그 꼴이 놓인 구역 하나) }(server/format-check-service.js — exampleRoleSections). 예시와 구역 수가 같을 때만 센다
  const rs = roles ? ctx.roleSections : null;
  if (rs?.only instanceof Map && rs.only.size && rs.sections === doc.sections.length) {
    const groups = new Map();
    for (const b of textParas) {
      if (styleOf(b) === '0') continue;   // 문서의 첫 스타일(바탕글)은 역할로 가르지 않는다
      const name = styleById.get(styleOf(b))?.name; const home = rs.only.get(name);
      if (home == null || home === b.sec.index) continue;
      const k = `${name}\u0000${b.sec.index}`;
      if (!groups.has(k)) groups.set(k, { name, si: b.sec.index, home, list: [] });
      groups.get(k).list.push(b);
    }
    for (const g of groups.values()) {
      const here = [...rs.only].filter(([, s]) => s === g.si).map(([n]) => n);
      add('format', 'role_section', { refs: g.list.slice(0, REFS_MAX).map((b) => b.ref), count: g.list.length,
        text: `「${g.name}」 문단 ${g.list.length}개가 구역 ${g.si + 1}에 있다 — 서식 「${ctx.skill || '지정 서식'}」의 예시는 이 역할을 구역 ${g.home + 1}에만 쓴다 — ${g.list.slice(0, REFS_MAX).map((b) => b.ref).join(' · ')}${g.list.length > REFS_MAX ? ' …' : ''}`,
        fix: FIX.role_section(here) });
    }
  }
  if (styled.length) {
    const over = [];
    // [hwpx-cowork] 2026-12-20 지정 서식 예시에도 있는 '스타일과 장평·자간만 다른' 꼴(ctx.widthLooks — exampleWidthLooks)이면 서식대로 옮긴 것 — 세지 않는다
    const widthLooks = ctx.widthLooks instanceof Set && ctx.widthLooks.size ? ctx.widthLooks : null;
    const faceOf = widthLooks ? fontFaces(doc) : null;
    // [hwpx-cowork] 2026-12-22 서버가 스스로 고른 단위 줄·주석(아무도 정하지 않은 틀 스타일)에 예시 글꼴을 입힌 것(engine/agency/object-look.js)은 세지 않는다
    const own = styled.some((b) => OWN_OBJECT_STYLES.includes(styleById.get(styleOf(b))?.name)) ? openObjectStyles(doc, standardStyleSource(doc)) : new Map();
    for (const b of styled) {
      const def = styleById.get(styleOf(b)); if (!def) continue;
      const main = mainCharOf(b.p);
      // [hwpx-cowork] 2026-12-10 쪽 맞추기 조이기(허용 범위 안의 줄 간격·장평·자간)로만 다른 모양은 스타일대로로 본다(engine/formatting.js tightenedOnly)
      // [hwpx-cowork] 2026-12-14 번호가 아니라 값으로 견준다 — 값이 같은 다른 번호의 모양·강조(굵게·밑줄·색 — 문단 일부에 주는 글자 모양, 사용자 지시: 어긋남이 아니다)는
      // 스타일대로(engine/formatting.js sameShapeValues — 글자 모양은 바탕 값만)
      const paraDiff = !sameShapeValues(doc.header, 'paraPr', paraPrOf(b), def.paraPrId);
      const charDiff = main != null && !sameShapeValues(doc.header, 'charPr', main, def.charPrId) && !(own.has(String(def.id)) && onlyFontDiffers(doc, main, def));
      if (!paraDiff && charDiff && widthLooks && widthLooks.has(widthLookKey(doc.header, faceOf, main, def))) continue;
      if (paraDiff || charDiff) over.push({ ref: b.ref, what: [paraDiff ? '문단 모양' : '', charDiff ? '글자 모양' : ''].filter(Boolean).join('·'), style: def.name });
    }
    // 덧준 서식이 문단 몇 개뿐이면 일부러 준 강조일 수 있다 — 같은 스타일 문단의 1/4 이상이 덧준 꼴일 때만 알린다(스타일을 고치는 편이 맞는 경우)
    const byStyle = new Map();
    for (const o of over) { if (!byStyle.has(o.style)) byStyle.set(o.style, []); byStyle.get(o.style).push(o); }
    for (const [name, list] of byStyle) {
      const total = styled.filter((b) => styleById.get(styleOf(b))?.name === name).length;
      if (list.length < 2 || list.length * 4 < total) continue;
      add('format', 'style_override', { refs: list.slice(0, REFS_MAX).map((o) => o.ref), count: list.length,
        text: `「${name}」 문단 ${list.length}/${total}개가 스타일과 다른 ${[...new Set(list.flatMap((o) => o.what.split('·')))].join('·')}을 덧줬다 — ${list.slice(0, REFS_MAX).map((o) => o.ref).join(' · ')}${list.length > REFS_MAX ? ' …' : ''}`,
        fix: FIX.style_override(name) });
    }
  }
  // 다수와 옵션이 다른 표·그림(캡션 달린 자료 개체끼리 — 배치용 표는 견주지 않는다)
  for (const [list, label, editOf] of [[tables.filter((t) => t.body && t.caption), '표', (k, o) => `table_edit {table:'${k}', ops:[{op:'table', ${o}}]}`],
    [pictures.filter((f) => f.body && f.caption), '그림', (k, o) => (o.startsWith('caption_position') ? `figure_edit {figure:'${k}', ${o}}` : null)]]) {
    if (list.length < 3) continue;
    const SIDE = { TOP: '위', BOTTOM: '아래', LEFT: '왼쪽', RIGHT: '오른쪽' };
    for (const [prop, name, show, opt] of [['side', '캡션 자리', (v) => SIDE[v] || v, (v) => `caption_position:'${v}'`], ['tac', '글자처럼 취급', (v) => (v ? '켬' : '끔'), (v) => `treat_as_char:${v}`],
      ['horz', '가로 정렬', (v) => v || '없음', (v) => `align:'${v}'`]]) {
      const tally = new Map(); for (const o of list) tally.set(o[prop], (tally.get(o[prop]) || 0) + 1);
      const [top, n] = [...tally].sort((a, b) => b[1] - a[1])[0];
      if (tally.size < 2 || n * 3 < list.length * 2 || top == null || top === '') continue;
      for (const o of list.filter((x) => x[prop] !== top)) {
        const how = prop === 'horz' && !['LEFT', 'CENTER', 'RIGHT'].includes(top) ? null : editOf(o.key, opt(top));
        add('format', 'object_minority', { ref: o.key, text: `${o.key} ${label} ${name} ${show(o[prop])} — 다수(${n}/${list.length})는 ${show(top)}`, fix: how || FIX.object_minority(label, show(top)) });
      }
    }
  }
  // [hwpx-cowork] 2026-12-12 표 안 글의 몫(30쪽 공고문 실험 8 — 예시의 첨부(RFP) 구역은 글의 86%가 표 칸 안인데 쓴 문서는 30%: 칸용 글을 본문 문단으로 풀어 썼다).
  // ctx.cellShare = { sections, share:[구역마다 0~1|null] }(server/format-check-service.js — exampleCellShare). 예시와 구역 수가 같을 때만, 예시 몫이 CELL_SHARE_MIN 이상인 구역만 센다
  const cs = roles ? ctx.cellShare : null;
  if (cs && Array.isArray(cs.share) && cs.sections === doc.sections.length) {
    const now = sectionCellShares(doc, captionRefs, tocRefs);
    doc.sections.forEach((sec, si) => {
      const want = cs.share[si]; const got = now[si];
      if (want == null || want < CELL_SHARE_MIN || !got || got.body + got.cell < CELL_SHARE_CHARS) return;
      const share = got.cell / (got.body + got.cell);
      if (share > want - CELL_SHARE_GAP) return;
      const list = textParas.filter((b) => b.sec === sec);
      add('format', 'cell_share', { refs: list.slice(0, REFS_MAX).map((b) => b.ref), count: list.length,
        text: `구역 ${si + 1} 글의 ${Math.round(share * 100)}%만 표 칸 안에 있다(본문 글 문단 ${list.length}개) — 서식 「${ctx.skill || '지정 서식'}」의 예시는 그 구역 글의 ${Math.round(want * 100)}%가 표 칸 안이다 — ${list.slice(0, REFS_MAX).map((b) => b.ref).join(' · ')}${list.length > REFS_MAX ? ' …' : ''}`,
        fix: FIX.cell_share() });
    });
  }
  // [hwpx-cowork] 2026-12-12 놓임 꼴(같은 실험 — ※ 주석 19문단: 앞 공백 5칸(약 32pt)인데 스타일의 내어쓰기는 27pt 라 둘째 줄이 첫 줄 글보다 왼쪽에서 시작했다 ·
  // 동점 기준 상자: 내어쓰기 51pt 칸 문단 하나에 '①…⏎②…' 를 줄 나눔으로 이어 ②부터 51pt 들여 놓였다). 서식 지정이 없어도 센다(문단 모양과 글만 본다 — 조판 없이)
  {
    const cat = formattingCatalogReadOnly(doc);
    const paraById = new Map(cat.paragraphProperties.map((x) => [String(x.id), x.props]));
    const charById = new Map(cat.charProperties.map((x) => [String(x.id), x.props]));
    const lead = new Map(); const breaks = [];
    const widths = new Map(); const widthOf = (sec) => { if (!widths.has(sec)) widths.set(sec, sectionTextWidth(sec) / 100); return widths.get(sec); };   // 본문 폭(pt)
    const leadLooks = roles && ctx.leadLooks instanceof Set && ctx.leadLooks.size ? ctx.leadLooks : null;
    for (const b of placed) {
      if (captionRefs.has(b.ref)) continue;
      const hang = -(Number(paraById.get(paraPrOf(b))?.indentPt) || 0);
      if (hang < HANG_MIN_PT) continue;
      // 한 줄짜리 문단은 어긋남이 보이지 않는다 — 저장된 줄 정보(hp:linesegarray)가 한 줄이면 세지 않는다(줄 정보가 없는 새 글은 줄 수를 모르므로 센다).
      // 지정 서식의 예시에도 있는 꼴(ctx.leadLooks — 예시를 그대로 옮긴 줄)은 서식대로다
      const over = leadExcess(b.p, hang, charById);
      // 줄 정보가 없는 본문 문단은 글 폭 어림으로 한 줄인지 본다(칸·글상자 안 문단은 줄 폭을 몰라 그대로 센다)
      const lines = over ? storedLines(b.sec, b.p) : 0;
      const oneLine = lines === 1 || (lines === 0 && !b.p.parent && fitsOneLine(b, paraById.get(paraPrOf(b)), charById, widthOf(b.sec)));
      if (over && !oneLine && !(leadLooks && leadLooks.has(leadKey(over)))) {
        const { n, width } = over;
        const name = styleById.get(styleOf(b))?.name ?? '';
        const k = `${name}\u0000${n}`;
        if (!lead.has(k)) lead.set(k, { name, n, width, hang, list: [] });
        lead.get(k).list.push(b.ref);
      }
      // 줄 나눔으로 이은 목록: 줄 나눔 뒤 줄이 첫 줄과 같은 갈래의 글머리로 시작(①…⏎②… · □…⏎□… — 같은 층의 항목인데 첫 항목만 내어쓰기 자리 밖에 놓인다).
      // 첫 줄 아래의 딸린 줄(□…⏎·…)·덧붙임 줄('가. 필요성⏎(15)')은 내어쓰기 자리에 놓이는 것이 맞아 세지 않는다
      if (b.text.includes('\n')) {
        const lines = b.text.split('\n').filter((l) => l.trim());
        const first = lines.length > 1 ? markerClass(lines[0]) : null;
        if (first && lines.slice(1).some((l) => markerClass(l) === first)) breaks.push({ ref: b.ref, hang });
      }
    }
    for (const g of lead.values()) {
      add('format', 'lead_hang', { refs: g.list.slice(0, REFS_MAX), count: g.list.length,
        text: `${g.name ? `「${g.name}」 ` : ''}문단 ${g.list.length}개의 글 앞 공백 ${g.n}칸(약 ${Math.round(g.width)}pt)이 내어쓰기 ${Math.round(g.hang)}pt 보다 넓다 — 둘째 줄부터가 첫 줄 글보다 왼쪽에서 시작한다 — ${g.list.slice(0, REFS_MAX).join(' · ')}${g.list.length > REFS_MAX ? ' …' : ''}`,
        fix: FIX.lead_hang() });
    }
    if (breaks.length) {
      const hangs = [...new Set(breaks.map((x) => Math.round(x.hang)))].sort((a, b) => a - b);
      add('format', 'break_hang', { refs: breaks.slice(0, REFS_MAX).map((x) => x.ref), count: breaks.length,
        text: `내어쓰기 문단 ${breaks.length}개가 목록 항목을 줄 나눔으로 이었다 — 줄 나눔 뒤 항목이 첫 항목보다 내어쓰기(${hangs.slice(0, 3).join('·')}pt)만큼 들여 놓인다 — ${breaks.slice(0, REFS_MAX).map((x) => x.ref).join(' · ')}${breaks.length > REFS_MAX ? ' …' : ''}`,
        fix: FIX.break_hang() });
    }
  }
  if (Array.isArray(ctx.paper) && ctx.paper.length) {
    doc.sections.forEach((sec, si) => {
      const want = ctx.paper.find((p) => p.section === si) || ctx.paper[0];
      const pageXml = /<hp:pagePr\b[\s\S]*?<\/hp:pagePr>/.exec(sec.xml)?.[0] || '';
      const page = /<hp:pagePr\b[^>]*>/.exec(pageXml)?.[0]; const margin = /<hp:margin\b[^>]*>/.exec(pageXml)?.[0];
      if (!page || !margin || !want) return;
      const now = { 폭: Number(attrOf(page, 'width')), 높이: Number(attrOf(page, 'height')), 왼쪽: Number(attrOf(margin, 'left')), 오른쪽: Number(attrOf(margin, 'right')), 위: Number(attrOf(margin, 'top')), 아래: Number(attrOf(margin, 'bottom')) };
      const goal = { 폭: want.width_mm, 높이: want.height_mm, 왼쪽: want.margins?.left, 오른쪽: want.margins?.right, 위: want.margins?.top, 아래: want.margins?.bottom };
      const diff = Object.keys(goal).filter((k) => goal[k] != null && Number.isFinite(now[k]) && Math.abs(now[k] / HU_MM - goal[k]) > 0.5);
      if (diff.length) add('format', 'paper', { text: `구역 ${si}(화면의 '구역 ${si + 1}') 용지·여백이 서식과 다르다 — ${diff.map((k) => `${k} ${Math.round(now[k] / HU_MM * 10) / 10} → ${Math.round(goal[k] * 10) / 10}mm`).join(', ')}`,
        fix: FIX.paper(si) });
    });
  }

  // ── 그리기(알림만): 본문에 쓰인 글자 모양의 한글·영문 글꼴 가운데 서버에 없는 것 ──
  if (ctx.fonts instanceof Set && ctx.fonts.size) {
    const used = new Set();
    for (const sec of doc.sections) for (const m of sec.xml.matchAll(/<hp:run\b[^>]*\bcharPrIDRef="(\d+)"/g)) used.add(m[1]);
    const cat = formattingCatalogReadOnly(doc);
    const faces = new Set();
    for (const c of cat.charProperties) if (used.has(String(c.id))) for (const lang of ['hangul', 'latin']) { const f = c.props?.fonts?.[lang]; if (f) faces.add(f); }
    const norm = (s) => String(s).toLowerCase().replace(/\s+/g, '');
    // [hwpx-cowork] 2026-12-17 사용자 지시: 한컴 HFT 글꼴(머리 글 hh:font type="HFT" — HCI Poppy·휴먼명조 등)은 한/글 밖에는 없는 것이
    // 당연하다. 엔진은 HFT 실측 폭으로 자리를 잡고 같은 계열 Noto(명조 → Noto Serif KR)로 그리므로 '없는 글꼴'로 알리지 않는다.
    const hft = hftFaces(doc);
    const missing = [...faces].filter((f) => !ctx.fonts.has(norm(f)) && !hft.has(norm(f)));
    for (const f of missing.slice(0, 10)) add('render', 'font_missing', { text: `글꼴 「${f}」 — 서버 PC 에 없어 쪽 그림·쪽 수 어림은 대체 글꼴로 잰다`, fix: FIX.font_missing() });
  }

  const counts = {}; for (const g of GROUP_ORDER) { const n = items.filter((x) => x.group === g).length; if (n) counts[g] = n; }
  return { items, counts, total: items.length, blocking: items.filter((x) => BLOCKING.has(x.kind)).length };
}

/** 머리 글에 type="HFT" 로 적힌 글꼴 이름(소문자·공백 없음) — 한컴 HFT 는 한/글 전용 글꼴이라 서버·브라우저에 없는 것이 정상이다 */
export function hftFaces(doc) {
  const out = new Set();
  let xml = ''; try { xml = doc.header?.xml || ''; } catch { xml = ''; }
  for (const m of xml.matchAll(/<hh:font\b[^>]*>/g)) {
    if (!/\btype="HFT"/i.test(m[0])) continue;
    const face = /\bface="([^"]*)"/.exec(m[0])?.[1];
    if (face) out.add(face.replace(/&amp;/g, '&').toLowerCase().replace(/\s+/g, ''));
  }
  return out;
}

// [hwpx-cowork] 2026-12-12 표 안 글의 몫·놓임 꼴 점검의 문턱(실험 8·9 실측에 맞춘 값 — 바꾸면 tests/format_placement_check.test.mjs 를 본다)
const CELL_SHARE_MIN = 0.6;      // 예시의 그 구역 글 가운데 표 칸 안 몫이 이 이상일 때만 견준다(예시 첨부 구역 0.86)
const CELL_SHARE_GAP = 0.3;      // 쓴 문서의 몫이 예시보다 이만큼 넘게 낮을 때(실험 8 0.30 · 실험 9 0.52)
const CELL_SHARE_CHARS = 300;    // 그 구역의 글(빈칸 뺀 글자)이 이보다 적으면 세지 않는다
const HANG_MIN_PT = 6;           // 이보다 작은 내어쓰기는 놓임 꼴로 보지 않는다(어긋남이 글자 반 칸 안 — 독립 검증: 3pt 내어쓰기 + 앞 공백 1칸이 잡혔다)
const ONE_LINE_FILL = 0.85;      // 글 폭 어림이 줄 폭의 이만큼 안이면 한 줄로 본다(어림의 여유)
const LEAD_TOL_PT = 1;           // 앞 공백 폭 어림의 여유
// 목록 글머리로 시작하는 줄인가(번호 '1.'·'(1)'·'가.'·'(가)'·'①' 또는 글머리 기호) — 괄호로 시작하는 덧붙임 줄 '(주관기관 → 전문기관)' 은 항목이 아니다
const BULLET_START = /^[○●◎◦❍◯□■▪▫◆◇▶▷▸▹➤➢∙•·‧・ㆍㅇㅁ※*\-–—]/u;
/**
 * 줄 머리의 목록 글머리 갈래: 번호 꼴('1.'·'(1)'·'가.'·'(가)'·'①') 또는 글머리 기호 한 글자 | null(글머리 아님 — 글·괄호 덧붙임).
 * 수치·날짜로 시작하는 줄은 항목이 아니다(독립 검증의 오탐): '2026. 3. 1.'·'3. 1.(월)'(날짜) · '1.5배'(소수 — 번호 뒤에 공백이 없다) · '-10%'·'*2'(기호 바로 뒤 숫자).
 * 알려진 가장자리: 공백 없는 '1.항목'·전각 숫자·세 자리 번호는 항목으로 보지 않는다(누락 쪽)
 */
const markerClass = (line) => {
  const t = String(line).trim(); const m = paraMarker(t);
  if (m === '1.') {
    // 번호(두 자리까지) + 공백 + 글. 그 글이 '숫자 + 점(뒤에 숫자 아님)'으로 시작하면 날짜('3. 1.(월)'·'3.  1.')다 — '1. 1.5배 늘림'·'1. 2026. 3. 1. 접수' 는 항목
    const item = /^\d{1,2}[.)]\s+(.*)$/su.exec(t);
    return item && !/^\d{1,2}\.(?!\d)/u.test(item[1]) ? m : null;
  }
  if (['(1)', '가.', '(가)', '①'].includes(m)) return m;
  const b = BULLET_START.exec(t)?.[0] ?? null;
  return b && /[*\-–—]/u.test(b) && /^.\d/u.test(t) ? null : b;   // 기호 바로 뒤 숫자('-10%'·'*2')만 수치 — '- 2026년 계획' 은 항목
};
/** 차례 필드 안 문단(차례 항목)의 주소 모음 — 읽지 못하면 빈 모음(빼지 않는다) */
function tocRefsOf(doc) {
  const out = new Set();
  try { for (const reg of tocRegions(doc)) { const phys = physicalParas(doc.sections[reg.sec]); for (let i = reg.start; i <= reg.end; i++) out.add(phys[i].rec.ref); } } catch { /* 차례를 읽지 못하면 빼지 않는다 */ }
  return out;
}
/**
 * 본문 문단의 글이 한 줄에 드는가(어림 — 저장된 줄 정보가 없을 때만 쓴다): 글자 폭 = 글자 크기 × 장평 × (한글·한자·전각 1, 그 밖 0.5)의 합이
 * 줄 폭(본문 폭 − 문단 왼쪽·오른쪽 여백)의 ONE_LINE_FILL 안. 줄 나눔이 든 글은 한 줄이 아니다
 */
function fitsOneLine(b, para, charById, textWidthPt) {
  if (b.text.includes('\n')) return false;
  const room = textWidthPt - (Number(para?.leftMarginPt) || 0) - (Number(para?.rightMarginPt) || 0);
  if (!(room > 0)) return false;
  let width = 0;
  for (const c of Section.visibleChars(b.p, 'final')) {
    const pr = charById.get(String(c.run?.charPr ?? '0')); const size = Number(pr?.sizePt) || 0;
    if (!size) return false;
    width += size * ((Number(pr?.ratioPct) || 100) / 100) * (c.ch.codePointAt(0) >= 0x1100 ? 1 : 0.5);
    if (width > room * ONE_LINE_FILL) return false;
  }
  return true;
}
/**
 * 글 앞 공백의 폭 어림이 내어쓰기(hang, pt)보다 넓은가 → { n(공백 수), width(pt), hang } | null(넓지 않다·공백 없음·폭을 모름).
 * 반각 공백 = 그 글자 크기의 절반 × 장평, 전각 공백 = 글자 크기 × 장평. 앞머리에 탭이 있으면 폭을 모른다(세지 않는다)
 */
function leadExcess(p, hang, charById) {
  let width = 0; let n = 0;
  for (const c of Section.visibleChars(p, 'final')) {
    if (c.ch !== ' ' && c.ch !== '\u3000') { if (c.ch === '\t') return null; break; }
    const pr = charById.get(String(c.run?.charPr ?? '0')); const size = Number(pr?.sizePt) || 0;
    if (!size) return null;
    width += size * (c.ch === ' ' ? 0.5 : 1) * ((Number(pr?.ratioPct) || 100) / 100); n++;
  }
  return n && width > hang + LEAD_TOL_PT ? { n, width, hang } : null;
}
// [hwpx-cowork] 2026-12-18 넘침 항목의 꼴 열쇠 — 종류 + 주소를 뺀 글('표 폭 171 > 본문 170mm' 등, 폭은 mm 반올림)
const wideKey = (kind, text) => `${kind}|${String(text || '').replace(/^\S+ /, '')}`;
/**
 * [hwpx-cowork] 2026-12-18 지정 서식 예시(예시 1)의 넘침 꼴 열쇠 모음(wideKey) — 예시를 그대로 옮긴 표·그림의 넘침은 서식대로다(formatCheck 의 ctx.wideLooks). 없으면 null
 */
export function exampleWideLooks(doc) {
  if (!doc?.sections?.length) return null;
  try {
    const out = new Set(formatCheck(doc, {}).items.filter((x) => x.group === 'overflow').map((x) => wideKey(x.kind, x.text)));
    return out.size ? out : null;
  } catch { return null; }
}
// [hwpx-cowork] 2026-12-20 문단의 주된 글자 모양(빈칸 뺀 글자 수로 가장 많은 조각) — style_override 와 예시 꼴(exampleWidthLooks)이 같은 셈
function mainCharOf(p) {
  const tally = new Map();
  for (const c of Section.visibleChars(p, 'final')) { if (/\s/.test(c.ch)) continue; const k = c.run?.charPr ?? '0'; tally.set(k, (tally.get(k) || 0) + 1); }
  return [...tally].sort((x, y) => y[1] - x[1])[0]?.[0];
}
/** 글꼴 참조 번호 → 이름(언어마다) — 번호가 달라도 같은 이름이면 같은 글꼴 */
function fontFaces(doc) {
  let fonts = []; try { fonts = formattingCatalogReadOnly(doc).fonts || []; } catch { fonts = []; }
  return (lang, fid) => fonts.find((x) => x.lang === String(lang).toUpperCase() && String(x.id) === String(fid))?.name ?? `#${fid}`;
}
/**
 * [hwpx-cowork] 2026-12-20 글자 모양 cur 가 스타일 def 의 글자 모양과 장평·자간(과 강조)만 다르면 꼴 열쇠 '스타일 이름|장평|자간', 아니면 null.
 * (engine/agency/style-from.js widthOnlyApart 와 같은 견줌 — 학습이 조이기 범위 밖 장평·자간을 예시 문단에 남긴다: 레인 L10)
 */
function widthLookKey(header, faceOf, cur, def) {
  if (cur == null || def?.charPrId == null) return null;
  const a = header.block('charPr', cur); const b = header.block('charPr', def.charPrId); if (!a || !b) return null;
  const norm = (x) => x.replace(/^(<hh:charPr\b[^>]*?)\sid="[^"]*"/, '$1')
    .replace(/\s(?:textColor|shadeColor|borderFillIDRef)="[^"]*"/g, '')
    .replace(/<hh:(?:italic|bold|underline|strikeout|outline|shadow|emboss|engrave|ratio|spacing)\b[^>]*\/>/g, '')
    .replace(/<hh:fontRef\b[^>]*\/>/, (tag) => tag.replace(/\b(hangul|latin|hanja|japanese|other|symbol|user)="([^"]*)"/g, (m, lang, id) => `${lang}="@${faceOf(lang, id)}"`));
  if (norm(a) !== norm(b)) return null;
  const tag = (x, n) => (new RegExp(`<hh:${n}\\b[^>]*\\/>`).exec(x)?.[0] || '').replace(/\s+/g, ' ');
  return `${def.name}|${tag(a, 'ratio')}|${tag(a, 'spacing')}`;
}
/**
 * [hwpx-cowork] 2026-12-20 지정 서식 예시(예시 1)에서 스타일과 장평·자간만 다른 글 문단의 꼴 열쇠 모음(widthLookKey) — 예시 답변을 옮긴 문단은 서식대로다
 * (formatCheck 의 ctx.widthLooks — style_override 에서 뺀다). 예시에 없는 값은 그대로 센다. 없으면 null
 */
export function exampleWidthLooks(doc) {
  if (!doc?.sections?.length) return null;
  const out = new Set();
  try {
    const byId = new Map(styleDefinitions(doc).map((x) => [x.id, x]));
    const faceOf = fontFaces(doc);
    for (const sec of doc.sections) for (const p of sec.paras) {
      if (p.container === 'hp:fieldBegin' || !Section.visibleParagraph(p, 'final')) continue;
      const sid = attr(sec.xml, sec.tokens[p.openTok], 'styleIDRef') ?? '0';
      if (sid === '0') continue;
      const def = byId.get(sid); const main = mainCharOf(p);
      if (!def || main == null || sameShapeValues(doc.header, 'charPr', main, def.charPrId)) continue;
      const k = widthLookKey(doc.header, faceOf, main, def); if (k) out.add(k);
    }
  } catch { return null; }
  return out.size ? out : null;
}
const leadKey = (x) => `${x.n}|${Math.round(x.width)}|${Math.round(x.hang)}`;
/**
 * [hwpx-cowork] 2026-12-12 지정 서식 예시(예시 1)에서 글 앞 공백이 내어쓰기보다 넓은 문단의 꼴 열쇠 모음(공백 수|폭|내어쓰기 — leadKey).
 * 예시가 스스로 그렇게 쓴 줄(한 줄짜리 들여 쓴 줄)을 뼈대·insert_document 로 옮긴 문단은 서식대로다 — lead_hang 에서 뺀다. 없으면 null
 */
export function exampleLeadLooks(doc) {
  if (!doc?.sections?.length) return null;
  const out = new Set();
  try {
    const cat = formattingCatalogReadOnly(doc);
    const paraById = new Map(cat.paragraphProperties.map((x) => [String(x.id), x.props]));
    const charById = new Map(cat.charProperties.map((x) => [String(x.id), x.props]));
    for (const sec of doc.sections) for (const p of sec.paras) {
      if (p.container === 'hp:fieldBegin' || !Section.visibleParagraph(p, 'final')) continue;
      const hang = -(Number(paraById.get(attr(sec.xml, sec.tokens[p.openTok], 'paraPrIDRef') ?? '0')?.indentPt) || 0);
      if (hang < HANG_MIN_PT) continue;
      const over = leadExcess(p, hang, charById);
      if (over) out.add(leadKey(over));
    }
  } catch { return null; }
  return out.size ? out : null;
}
/** 문단에 저장된 줄 수(hp:linesegarray 의 hp:lineseg 수 — 한/글·편집기가 마지막으로 조판한 값) | 0(줄 정보 없음) */
const storedLines = (sec, p) => { let n = 0; for (const ls of Section.linesegs(p)) n += (sec.xml.slice(ls.start, ls.end).match(/<hp:lineseg\b/g) || []).length; return n; };
const inkCount = (text) => { let n = 0; for (const ch of text) if (ch.trim()) n++; return n; };
/** 구역마다 { body, cell } — 보이는 글 문단의 빈칸 뺀 글자 수(본문 문단 / 표 칸 안 문단 — 캡션·차례 항목·글상자만 있는 문단은 어느 쪽에도 세지 않는다) */
function sectionCellShares(doc, captionRefs = new Set(), tocRefs = new Set()) {
  return doc.sections.map((sec) => {
    let body = 0; let cell = 0;
    for (const p of sec.paras) {
      if (p.container === 'hp:fieldBegin' || !Section.visibleParagraph(p, 'final') || tocRefs.has(p.ref) || captionRefs.has(p.ref)) continue;
      const n = inkCount(Section.text(p, 'final'));
      if (!n) continue;
      if (!p.parent) { body += n; continue; }
      let inCell = false;
      for (let q = p; q && q.parent; q = q.parent) if (q.container === 'hp:tbl') { inCell = true; break; }
      if (inCell) cell += n;
    }
    return { body, cell };
  });
}
/**
 * [hwpx-cowork] 2026-12-12 지정 서식 예시(예시 1)의 구역마다 글 가운데 표 칸 안 몫 → { sections, share:[0~1|null(글이 적은 구역)] } | null(견줄 구역이 없다)
 * (server/format-check-service.js cellShareOf — 쓴 문서의 같은 구역과 견준다: cell_share)
 */
export function exampleCellShare(doc) {
  if (!doc?.sections?.length) return null;
  const captionRefs = new Set();
  try { for (const sec of doc.sections) for (const t of scanTables(sec).tables) for (const p of t.captionParas) captionRefs.add(p.ref); } catch { /* 캡션을 못 읽으면 빼지 않는다 */ }
  const share = sectionCellShares(doc, captionRefs, tocRefsOf(doc)).map((x) => (x.body + x.cell >= CELL_SHARE_CHARS ? Math.round((x.cell / (x.body + x.cell)) * 1000) / 1000 : null));
  return share.some((v) => v != null && v >= CELL_SHARE_MIN) ? { sections: doc.sections.length, share } : null;
}

// [hwpx-cowork] 2026-12-10 뼈대 줄 꼴(레인 K — 측정 S1 재측정: 표지·인준지 줄 4~9개가 '역할 스타일 없음'으로 잡혔다).
// skill 을 배운 AI 가 예시의 몇 줄(제출 연월·학과·성명·인준 문구 등)에 역할을 주지 않으면 skill 예시에서 그 줄은 바탕글이고, 뼈대(skeleton)는 예시를 그대로 옮기므로
// 쓴 문서에서도 바탕글이다 — 서식대로 쓴 줄이라 역할 없음으로 세지 않는다. 다른 문서끼리 견주는 꼴 열쇠: 스타일 이름 + 문단 모양 값(번호·id·'앞에서 쪽 나눔'을 뗀 XML —
// 뼈대의 page_break_before 가 첫 줄에 쪽 나눔을 더한다) + 주된 글자 모양의 크기·굵기. 초안 본문이 바탕글로 남은 문단은 문단 모양(기본)이 뼈대 줄과 달라 그대로 센다
export function lineLookKey(doc, sec, p, styleName) {
  const tok = sec.tokens[p.openTok];
  let para = ''; try { para = doc.header.block('paraPr', attr(sec.xml, tok, 'paraPrIDRef') ?? '0') || ''; } catch { para = ''; }
  para = para.replace(/\s(?:id|\w*IDRef|pageBreakBefore)="[^"]*"/gi, '').replace(/\s+/g, ' ');
  const tally = new Map();
  for (const c of Section.visibleChars(p, 'final')) { if (/\s/.test(c.ch)) continue; const k = c.run?.charPr ?? '0'; tally.set(k, (tally.get(k) || 0) + 1); }
  const main = [...tally].sort((x, y) => y[1] - x[1])[0]?.[0];
  let ch = ''; try { ch = main != null ? doc.header.block('charPr', main) || '' : ''; } catch { ch = ''; }
  return JSON.stringify([styleName ?? null, para, /\sheight="(\d+)"/.exec(ch)?.[1] ?? null, /<hh:bold\b/.test(ch)]);
}

/** 예시 문서(doc)의 뼈대 범위([{from, to}] — 본문 주소 s<n>/p<n>) 안에서 역할 스타일(roles) 밖인 글 문단의 꼴 열쇠 모음(lineLookKey) */
/**
 * [hwpx-cowork] 2026-12-11 지정 서식 예시의 역할이 놓이는 구역: 구역마다 본문 글 문단의 줄 꼴(lineLookKey — 스타일 이름 없이)을 모으고,
 * 역할마다 그 정의 문단(styles[].from — 예시 1의 본문 주소)의 꼴이 놓인 구역이 하나뿐이면 담는다(여러 구역에 있는 꼴·예시의 첫 스타일(바탕글) 이름은 구역으로 가르지 않는다).
 * @returns {{ sections:number, only: Map<string, number> } | null} 구역이 하나이거나 가를 역할이 없으면 null
 */
export function exampleRoleSections(doc, styles) {
  if (!doc?.sections || doc.sections.length < 2 || !Array.isArray(styles)) return null;
  const looks = doc.sections.map((sec) => {
    const set = new Set();
    for (const p of sec.paras) if (!p.parent && Section.visibleParagraph(p, 'final') && Section.text(p, 'final').trim()) set.add(lineLookKey(doc, sec, p, null));
    return set;
  });
  const only = new Map();
  let base = null; try { base = styleDefinitions(doc).find((x) => String(x.id) === '0')?.name ?? null; } catch { base = null; }
  for (const s of styles) {
    if (typeof s?.name !== 'string' || s.name === base || !/^s\d+\/p\d+$/.test(s.from || '') || (Number(s.example) || 1) !== 1) continue;
    const sec = doc.sections[Number(/^s(\d+)/.exec(s.from)[1])];
    const p = sec?.paras.find((x) => !x.parent && x.ref === s.from);
    if (!p || !Section.text(p, 'final').trim()) continue;
    const k = lineLookKey(doc, sec, p, null);
    const at = looks.map((set, i) => (set.has(k) ? i : -1)).filter((i) => i >= 0);
    if (at.length === 1) only.set(s.name, at[0]);
  }
  return only.size ? { sections: doc.sections.length, only } : null;
}

export function skeletonFreeLooks(doc, ranges, roles) {
  const out = new Set();
  const styleById = new Map(styleDefinitions(doc).map((st) => [st.id, st]));
  for (const r of ranges || []) {
    const a = /^s(\d+)\/p(\d+)$/.exec(String(r?.from || '')); if (!a) continue;
    const z = /^s(\d+)\/p(\d+)$/.exec(String(r?.to || r.from)); if (!z || z[1] !== a[1]) continue;
    const sec = doc.sections[Number(a[1])]; if (!sec) continue;
    for (let i = Number(a[2]); i <= Math.min(Number(z[2]), sec.bodyParas.length - 1); i++) {
      const p = sec.bodyParas[i];
      if (!Section.visibleChars(p, 'final').some((c) => !/\s/.test(c.ch))) continue;
      const name = styleById.get(attr(sec.xml, sec.tokens[p.openTok], 'styleIDRef') ?? '0')?.name;
      if (!roles.has(name)) out.add(lineLookKey(doc, sec, p, name));
    }
  }
  return out;
}

// [hwpx-cowork] 2026-12-11 그 쪽에 놓인 본문 문단(쪽 그림을 넘겨 찾지 않게 — server/layout-worker.js sparseWhere)
const sparseWhereText = (s) => (s.at?.length ? ` — 그 쪽 본문 문단 ${s.at.join('~')}${s.continued ? '(첫 문단은 앞 쪽에서 이어짐)' : ''}` : '');
/**
 * 쪽 수 어림의 거의 빈 쪽([{page, fill, at?, continued?}] — 1부터)을 쪽 채움 항목(넘침 갈래 바로 뒤)으로 더한 새 결과(조판 뒤에야 안다 — server/page-estimate.js)
 * [hwpx-cowork] 2026-12-19 heads = 쪽 끝에 홀로 남은 제목([{page, at, text, style?, fix}]) — 같은 '쪽 채움' 갈래의 orphan_head(막지 않는다 — BLOCKING 밖)
 */
export function addSparse(res, sparse, heads = null, cells = null, imgs = null) {
  const hs = Array.isArray(heads) ? heads : [];
  const cs = Array.isArray(cells) ? cells : [];
  const ims = Array.isArray(imgs) ? imgs : [];
  if (!res || res.skipped || ((!Array.isArray(sparse) || !sparse.length) && !hs.length && !cs.length && !ims.length)) return res;
  const items = [...res.items];
  // [hwpx-cowork] 2026-12-21 배경 그림 칸의 세로 여유(쪽 수 어림의 imgBoxes — server/layout-worker.js imgSlacksOf, 예시와 견줌은 server/page-estimate.js) → 칸마다 항목(넘침 갈래 끝, 막지 않는다 — BLOCKING 밖).
  // 재시험 18 적용범위 상자: 예시 10줄(여유 2430 HU)이 11줄(390 HU)이 되어 글이 꼬리표 그림 밑·틀선에 붙었다(엔진 = 한/글 줄 자리). 칸 넷까지
  for (const c of ims.slice(0, 4)) {
    const item = { group: 'overflow', kind: 'img_box', page: c.page + 1, ref: c.ref, ...(c.fresh ? { fresh: true } : {}),
      text: `배경 그림 칸 ${c.ref} (${c.row},${c.col}) 의 위아래 남는 자리가 ${c.slack} HU 로 지정 서식 예시의 같은 칸(${c.example} HU)의 1/4 아래 — 글 ${c.lines}줄이 칸 배경 그림의 틀·꼬리표에 닿거나 겹칠 수 있다`, fix: FIX.img_box(c) };
    const end = items.findIndex((x) => x.group !== 'overflow');
    items.splice(end < 0 ? items.length : end, 0, item);
  }
  // [hwpx-cowork] 2026-12-20 좁은 칸 줄 바뀜(쪽 수 어림의 cellWraps — server/layout-worker.js cellWrapsOf) → 항목 하나(넘침 갈래 끝, 막지 않는다 — BLOCKING 밖).
  // 칸이 많아도 한 줄(다른 경고를 가리지 않게 — 12-19 '남은 틀 글' 갈래를 뺀 까닭): 칸 넷까지 보이고 refs 는 표 열쇠. 이 요청이 새로 만든 칸이 있으면 fresh(done 은 붙잡지 않는다)
  if (cs.length) {
    const tables = [...new Set(cs.map((c) => c.ref))];
    const one = (c) => `${c.ref} (${c.row},${c.col}) 「${c.text}」 칸 폭 ${c.widthMm}mm·${c.n}자 → ${c.lines}줄(${c.kind === 'stack' ? `줄마다 ${c.most}자 이하` : `한 줄 ${c.least}자`})${c.fits ? ` · 한 줄에 ${c.fits}자까지 든다${c.fits90 ? `(장평·자간 90%면 ${c.fits90}자)` : ''}` : ''}`;
    const show = [...cs.filter((c) => c.fresh), ...cs.filter((c) => !c.fresh)].slice(0, 4);
    const item = { group: 'overflow', kind: 'cell_wrap', page: cs[0].page + 1, refs: tables.slice(0, REFS_MAX), count: cs.length, ...(cs.some((c) => c.fresh) ? { fresh: true } : {}),
      text: `좁은 칸에서 글이 한두 자씩 갈려 줄이 바뀐 칸 ${cs.length}곳(표 ${tables.length}개) — ${show.map(one).join(' · ')}${cs.length > show.length ? ' …' : ''}`, fix: FIX.cell_wrap(show[0].ref, show[0]) };
    const end = items.findIndex((x) => x.group !== 'overflow');
    items.splice(end < 0 ? items.length : end, 0, item);
  }
  const at = items.findIndex((x) => x.group !== 'overflow'); const extra = (Array.isArray(sparse) ? sparse : []).map((s) => ({ group: 'page', kind: 'sparse_page', page: s.page, ...(s.at ? { refs: s.at } : {}), text: `${s.page}쪽이 거의 비었다(찬 비율 ${Math.round((s.fill || 0) * 100)}%)${sparseWhereText(s)}`, fix: FIX.sparse_page() }));
  for (const h of hs) extra.push({ group: 'page', kind: 'orphan_head', page: h.page, ref: h.at, text: `${h.page}쪽 맨 아래에 제목 [${h.at}] 「${h.text}」${h.style ? `(${h.style})` : ''} 가 홀로 남음 — 다음 글${h.next ? ` [${h.next}]` : ''}은 다음 쪽`, fix: FIX.orphan_head(h.fix) });
  items.splice(at < 0 ? items.length : at, 0, ...extra);
  const counts = {}; for (const g of GROUP_ORDER) { const n = items.filter((x) => x.group === g).length; if (n) counts[g] = n; }
  return { ...res, items, counts, total: items.length };
}

/** 영수증의 한 줄: '넘침 1(s0/p12#t0 표 폭 168 > 본문 130mm) · 번호 1 · 자세히 read(view='check')' | null(항목 없음) */
export function checkLine(res, { rid = null, dryRunId = null } = {}) {
  if (!res || !res.total) return null;
  const parts = [];
  for (const g of GROUP_ORDER) {
    const list = res.items.filter((x) => x.group === g); if (!list.length) continue;
    const first = g === 'overflow' || g === 'page' || g === 'number' ? list[0].text.replace(/ — .*$/, '') : '';
    parts.push(`${CHECK_GROUPS[g]} ${list.length}${first ? `(${clip(first, 70)}${list.length > 1 ? ' …' : ''})` : ''}`);
  }
  const ref = dryRunId ? `, dry_run_id='${dryRunId}'` : (rid != null ? `, id='${rid}'` : '');
  return `${parts.join(' · ')} · 자세히 read(view='check'${ref})`;
}

/** 자세히 보기의 항목 목록(group 은 한국어 이름, 많으면 LIST_MAX 개까지) */
export function checkList(res) {
  if (!res) return [];
  // 갈래마다 GROUP_MAX 개까지(한 갈래가 많아도 다른 갈래가 목록에서 밀려나지 않게), 모두 LIST_MAX 개까지
  const per = new Map(); const picked = [];
  for (const x of res.items) { const n = per.get(x.group) || 0; if (n >= GROUP_MAX) continue; per.set(x.group, n + 1); picked.push(x); }
  return picked.slice(0, LIST_MAX).map(({ group, kind, ref, refs, count, text, fix, fresh }) => ({ group: CHECK_GROUPS[group] || group, kind, ...(ref ? { ref } : {}), ...(refs ? { refs } : {}), ...(count ? { count } : {}), ...(fresh ? { fresh: true } : {}), text, fix }));
}

// 주소를 뺀 항목 꼴 — 제안 반영으로 문단이 밀려 주소만 바뀐 같은 문제를 같은 것으로 본다
const sigOf = (x) => `${x.kind}\u0000${String(x.text).replace(/s\d+\/p\d+(?:\/n\d+)*(?:#t\d+|#\d+)?/g, '@')}`;
/**
 * after(이 요청의 대기 제안을 모두 반영한 사본의 점검) 가운데 before(지금 문서의 점검)에 없던 항목 → fresh:true,
 * fresh_blocking = 새로 생긴 BLOCKING 항목 수(done 되돌림은 이것만 본다 — 원래 있던 항목으로 요청을 붙잡지 않는다)
 */
export function markFresh(after, before) {
  if (!after || after.skipped) return after;
  const left = new Map();
  for (const x of before?.items || []) { const k = sigOf(x); left.set(k, (left.get(k) || 0) + 1); }
  let fresh = 0;
  const items = after.items.map((x) => {
    const k = sigOf(x); const n = left.get(k) || 0;
    if (n) { left.set(k, n - 1); return x; }
    if (BLOCKING.has(x.kind)) fresh++;
    return { ...x, fresh: true };
  });
  return { ...after, items, fresh_blocking: fresh };
}
