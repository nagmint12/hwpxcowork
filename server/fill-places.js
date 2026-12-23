// [hwpx-cowork] 2026-12-22 한 줄 지시의 근거 자료 — 두 가지를 한 곳에:
//   ① 자료(요청 칸 options.facts): 사실·수치를 어디서 가져올지 요청자가 고른 값과, 고른 때만 요청 내용에 싣는 한 줄(FACTS)
//   ② 채울 곳: AI 가 새로 쓴 글에 남긴 자리 표시(○○ · [시행일] · {{이름}} · 20XX …)를 사람에게 보이는 목록으로 모은다(placesOf).
// ②는 사람에게만 보인다 — 영수증·서식 점검(server/format-check.js)·read(view='check') 에 싣지 않고 완료를 미루지 않는다
// (12-19 에 지운 서식 점검 '남은 틀 글' 갈래가 아니다). 이 파일은 순수 함수만 둔다(문서·meta 를 읽는 일은 server/fill-places-service.js).

// ───────── ① 자료 ─────────
export const FACTS = Object.freeze({
  given: { label: '첨부·문서만', line: '자료(요청자가 고름): 첨부·문서만 — 사실·수치는 첨부와 이 문서에서 가져오고, 거기 없는 것은 [[채울 내용]] 꼴의 자리 표시로 둔다(예: [[시행일]]).' },
  web: { label: '웹에서 찾기', line: '자료(요청자가 고름): 웹에서 찾기 — 사실·수치는 웹에서 찾아 쓰고 찾은 곳(기관·자료 이름·날짜)을 끝맺는 요약에 적는다. 찾지 못한 것은 [[채울 내용]] 꼴의 자리 표시로 둔다(예: [[시행일]]).' },
  blank: { label: '비워 두기', line: '자료(요청자가 고름): 비워 두기 — 모르는 사실·수치는 찾지 않고 바로 [[채울 내용]] 꼴의 자리 표시로 둔다(예: [[시행일]]).' },
});
/** 요청 본문의 자료 값 → 'given' | 'web' | 'blank' | null(자동). 모르는 값이면 undefined(부르는 쪽이 받는 값을 알린다) */
export const normFacts = (v) => (v == null || v === '' || v === 'auto' ? null : Object.hasOwn(FACTS, String(v)) ? String(v) : undefined);
export const factsLine = (v) => (v && Object.hasOwn(FACTS, v) ? FACTS[v].line : null);

/** 기관 서식으로 문서를 쓰는 요청(자료를 고르지 않은 때)의 할 일 한 줄 — 기관 서식 층에만 */
export const BLANK_PLACE_LINE = '기본: 비워 둔 자리는 [[채울 내용]] 꼴로 두고(예: [[시행일]]), 끝맺는 요약에 무엇을 채워야 하는지 적는다.';

// ───────── ② 자리 표시 찾기 ─────────
/**
 * [hwpx-cowork] 2026-12-23 사용자 지시: 비워 둔 자리는 [[시행일]] — 한 겹 [이름]은 단추 이름·소제목에도 쓰는 너무 흔한 표식이다({{이름}}은 학습한 서식의 자리 이름).
 * 이 꼴로 안내받은 요청에 표를 남기고(request.placeMark — server/service.js), 그 요청이 쓴 한 겹 대괄호는 세지 않는다(single:false).
 * 표가 없는 예전 요청은 [시행일]로 안내받았으므로 예전처럼 센다.
 */
export const PLACE_MARK = 2;
const CIRCLE = '○◯〇';
// 빠른 거르기 — 이 글자가 하나도 없는 문단은 보지 않는다
const HINT = /[○◯〇[［]|\{\{|OO|XX|xx|oo|△△|□□|◇◇|☆☆|(?:기재|필요|확정)\s*\)/u;
const TOKEN = new RegExp([
  '\\{\\{[^{}\\n]{1,60}\\}\\}',                                   // {{이름}} — 서버의 자리 이름(학습한 예시·뼈대)
  '\\[\\[(?!skill:)[^\\[\\]\\n]{0,59}[^\\s\\[\\]][^\\[\\]\\n]{0,59}\\]\\]',   // [[시행일]] — [[skill:이름]] 은 요청의 스킬 지정
  '[\\[［][^\\[\\]［］\\n]{1,40}[\\]］]',                          // [시행일](예전 요청)
  `[${CIRCLE}]+`,                                                // ○○ · ○
  '(?<![A-Za-z])(?:O{2,}|X{2,}|x{2,}|o{2,}(?=[가-힣]))(?![A-Za-z])',   // OO부 · 20XX
  '(?<=[가-힣\\s(]|^)(?:△{2,}|□{2,}|◇{2,}|☆{2,})(?=[가-힣])',      // △△기관
  '\\([^()\\n]{0,24}(?:후 기재|추후 기재|기재 필요|확인 필요|입력 필요|작성 필요|추후 확정)\\s*\\)',   // (확인 필요)
].join('|'), 'gu');
// 홑 ○ 뒤에 붙는 단위 — 줄머리 글머리 '○사업개요' 와 '○명'·'○월' 을 가른다
const UNIT = /^(?:개월|개국|개소|개사|공구|등급|단계|학년|학기|학점|일차|년차|년도|억|만|천|백|년|월|일|시|분|명|인|개|건|회|차|호|급|원|팀|종|곳|점|층|세|주|배|위|조|항|대|권|매|쪽|번)(?![가-힣])|^(?:개월|개국|개소|개사|공구|등급|억\s?원|만\s?원|천\s?원|백만\s?원|명|년|월|일|시|회|호|급)|^[%％㎡]/u;
// 대괄호가 자리 표시가 아닌 것: 붙임 이름·법령 이력·체크 칸·숫자 인용
const LABEL = /^(?:가상|가칭|초안|대외비|붙임|별첨|첨부|별지|별표|서식|양식|참고|참조|그림|표|예시|예|주|비고|출처|자료|부록|단위|전문|본조|제목|종전|시행|법률|대통령령|총리령|부령|고시|훈령|예규|공고|사진|이미지|영상|단독|속보|서식\s*\d|굵게|밑줄)(?![가-힣])|^(?:전문개정|본조신설|제목개정|종전의|타법개정|일부개정|서식\d|붙임\d|별지\d|별표\d|그림\d|표\d)/u;
const MERGE_GAP = /^(?:[\s\d.,:()~∼〜\-–—'’‘/%％△XO]|년|월|일|시|분|오전|오후|부터|까지)*$/u;
const DATE_GAP_MAX = 16;

const isDouble = (t) => t.startsWith('[[');
const isBracket = (t) => t[0] === '[' || t[0] === '［';
function bracketIsPlace(tok) {
  const inner = tok.slice(1, -1).trim();
  if (!/[가-힣]{2,}/u.test(inner)) return new RegExp(`^[${CIRCLE}OX\\s.]{2,}$`, 'u').test(inner) && !/^[OX]$/u.test(inner);   // [ ]·[√]·[1]·[a] 는 체크 칸·인용
  if (LABEL.test(inner)) return false;
  if (/\d{4}\s*\.|제\s*\d+\s*(?:호|조|항|장|절)|\d+\s*(?:g|mm|㎡|cm)/iu.test(inner)) return false;   // 날짜·번호가 정해진 이름(법령 이력·용지)
  return true;
}
// 줄 전체가 대괄호인 제목([공간 개선형]·[제출용]) — 채울 이름([공고일])과 끝 낱말로 가른다. 본문 줄에만 쓴다: 표 칸에 대괄호만 든 것은 그 칸에 채울 값이다([지원 내용]·[접수 방법] — 12-22 재시험 D17)
const HEADING = /(?:용|형|(?<!우)편|부문|분야|유형|개요|현황|목록|공고문|보도자료|안내|기준|방법|서식|양식)\s*[\]］]$/u;
/** 줄 전체가 대괄호여도 채울 값의 이름인 것([발행 연월]·[담당 부서]) — 제목([보조금 반환])을 대괄호로 쓰는 서식에서도 자리로 본다 */
const VALUE = /(?:연월일?|일자|날짜|시행일|공고일|기한|기간|시각|금액|번호|이름|성명|직위|주소|장소|부서|담당자|비율|배점|점수|횟수|인원)\s*[\]］]$/u;
/**
 * [hwpx-cowork] 2026-12-23 화면의 단추·메뉴 이름은 채울 곳이 아니다 — 사용법을 쓴 글의 [다음]→[설치]→[마침]을 비워 둔 자리로 세던 것.
 * 진짜 자리를 빠뜨리는 쪽이 더 나쁘므로 글에 근거가 있을 때만 뺀다: ① 값의 이름이 될 수 없는 명령([저장]·[취소] …) ② 바로 뒤가 누르다·클릭하다·메뉴·단추
 * ③ 바로 앞이 '메뉴의'·'단추' ④ ②③과 화살표로 이어진 것(메뉴 경로). 끝 낱말이 값의 이름([내선번호]를 누르면)이면 그대로 자리다.
 * → 그 줄에서 단추·메뉴 이름인 대괄호의 시작 자리 모음
 */
const COMMAND = /^(?:반영|취소|저장|열기|닫기|다음|이전|마침)$/u;
const PRESSED = /^\s*(?:(?:을|를)\s*)?(?:누르|누른|누릅|눌러|눌렀|클릭)|^\s*(?:메뉴|단추|버튼)/u;
const IN_MENU = /(?:메뉴|단추|버튼)(?:의|에서|인)?\s*$/u;
const ARROW = /^\s*(?:→|⇒|▸|▶|>)\s*$/u;
function screenNames(line) {
  const all = [...line.matchAll(/[[［]([^[\]［］\n]{1,40})[\]］]/gu)].map((m) => ({ start: m.index, end: m.index + m[0].length, value: VALUE.test(m[0]), name: m[1].trim() }));
  for (const x of all) x.ui = !x.value && (COMMAND.test(x.name) || PRESSED.test(line.slice(x.end)) || IN_MENU.test(line.slice(0, x.start)));
  const paths = []; for (const x of all) { const last = paths.at(-1); if (last && ARROW.test(line.slice(last.at(-1).end, x.start))) last.push(x); else paths.push([x]); }
  // 메뉴 경로([설정]→[개인 정보]에서 [열기]를 누른다)는 뒤에 이어지는 단추까지 한 길로 본다
  for (let i = paths.length - 1; i >= 0; i--) {
    const p = paths[i]; const next = paths[i + 1];
    const on = p.some((x) => x.ui) || (p.length > 1 && next?.[0].ui && /^\s*(?:에서|의)\s*$/u.test(line.slice(p.at(-1).end, next[0].start)));
    if (on && p.length > 1) for (const x of p) x.ui ||= !x.value;
  }
  return new Set(all.filter((x) => x.ui).map((x) => x.start));
}
const asTitle = (m) => m.kind === 'bracket' && !m.cell && !m.b && !m.a && !VALUE.test(m.chunk);
/** 홑 ○ 하나가 자리 표시인가(글머리·해당 표시가 아니라) — line: 그 줄, i: 줄 안 자리 */
function loneIsPlace(line, i) {
  const before = line.slice(0, i); const after = line.slice(i + 1); const prev = before.at(-1) || '';
  if (/^\s*\(?$/u.test(before)) return UNIT.test(after);                  // 줄머리: '○명' 은 자리, '○ 사업개요'·'○사업개요' 는 글머리
  if (/^표(?:시|를|로|한|하|[^가-힣]|$)/u.test(after)) return false;                  // 해당란에 ○표
  if (/^[가-힣]/u.test(after) || UNIT.test(after)) return true;            // 줄 가운데에서 글에 바로 붙은 ○(○배수 · 제○차)
  if (/[0-9제]$/u.test(prev)) return true;                               // 20○ · 제○
  if (/[가-힣]$/u.test(prev) && /^[>」』.)\]]/u.test(after)) return true;   // <별표○>
  return /^\.\s*[\d○◯〇(]/u.test(after) || (prev === '.' && /^[\d%.]/u.test(after));   // ○. ○. · ○.○
}

/**
 * 글 하나(문단)의 자리 표시 → [{start, end, chunk, named}] — 이어진 날짜·전화·금액(20○○. ○. ○.(○) · ○○○-○○○○)은 한 자리로 묶는다.
 * named = 무엇을 채울지 이름이 적힌 자리([[시행일]]·[시행일]·{{이름}}). cell = 표 칸의 글(제목 꼴로 빼지 않는다). single:false = 한 겹 대괄호는 보지 않는다
 */
export function findMarks(text, { cell = false, single = true } = {}) {
  const s = String(text ?? ''); if (!HINT.test(s)) return [];
  const out = []; let at = 0;
  for (const line of s.split('\n')) {
    const raw = []; const screen = /[[［]/u.test(line) ? screenNames(line) : null; const only = new RegExp(`^[\\s${CIRCLE}]+$`, 'u').test(line) && (line.match(new RegExp(`[${CIRCLE}]`, 'gu')) || []).length >= 2;
    for (const m of line.matchAll(TOKEN)) {
      const t = m[0]; const start = m.index; const end = start + t.length;
      const kind = t.startsWith('{{') ? 'slot' : isDouble(t) ? 'mark' : isBracket(t) ? 'bracket' : t[0] === '(' ? 'paren' : 'blank';
      if (kind === 'bracket' && (!single || screen.has(start) || !bracketIsPlace(t) || (!cell && line.trim() === t && HEADING.test(t)))) continue;
      if (/(?:예시|\(예|예\s*[:)])/u.test(line.slice(Math.max(0, start - 14), start))) continue;   // (예시) ○○기업 — 쓰는 법을 보인 것
      let sure = true;
      if (kind === 'blank' && t.length === 1) sure = only || loneIsPlace(line, start);
      raw.push({ kind, start, end, sure });
    }
    const groups = [];
    for (const m of raw) {
      const g = groups.at(-1);
      if (g && g.kind === 'blank' && m.kind === 'blank') {
        const gap = line.slice(g.end, m.start);
        if (gap.length <= DATE_GAP_MAX && MERGE_GAP.test(gap) && (only || gap.trim() || g.sure === m.sure)) { g.end = m.end; g.sure ||= m.sure; continue; }
      }
      groups.push({ ...m });
    }
    // ○○구청장 (직인) — 서명란은 그 서식을 내는 사람의 칸이다
    const list = groups.filter((g) => g.sure && !(g.kind === 'blank' && /^\S{0,12}\s*\((?:직인|인|서명|서명 또는 인|날인)\)/u.test(line.slice(g.end))));
    for (const g of list) out.push({ start: at + g.start, end: at + g.end, chunk: line.slice(g.start, g.end), named: g.kind === 'slot' || g.kind === 'mark' || g.kind === 'bracket', kind: g.kind });
    at += line.length + 1;
  }
  return out.some((m) => m.kind !== 'paren') ? out.filter((m) => m.kind !== 'paren') : out;   // ○○○(확정 후 기재) 는 한 자리
}

const squash = (s) => String(s ?? '').replace(/\s+/gu, '');
const CTX = 8;
/** 자리의 앞뒤 글(그 줄 안, 공백 빼고 8자까지) — 사람이 옆을 고쳐도 한쪽이 맞으면 같은 자리로 본다 */
function around(text, m) {
  const ls = text.lastIndexOf('\n', m.start - 1) + 1; let le = text.indexOf('\n', m.end); if (le < 0) le = text.length;
  return { b: squash(text.slice(ls, m.start)).slice(-CTX), a: squash(text.slice(m.end, le)).slice(0, CTX) };
}
export const marksWithContext = (text, { cell = false, single = true } = {}) => findMarks(text, { cell, single }).map((m) => ({ ...m, cell, ...around(String(text), m) }));

/**
 * 지시 글에 이름으로 쓴 표기인가: 지시가 '○○부 보도자료'라고 했으면 '○○부' 는 채울 곳이 아니다.
 * '이름은 ○○○ 로 둬'처럼 비워 두는 꼴을 정한 것(바로 뒤가 로·으로·처럼·쉼표)은 이름이 아니다 — 그 자리는 사람이 채운다.
 */
function inInstruction(instruction, m) {
  if (!instruction) return false;
  const key = m.named ? squash(m.chunk) : /^[가-힣]/u.test(m.a) ? squash(m.chunk) + m.a[0] : /[가-힣]$/u.test(m.b) ? m.b.at(-1) + squash(m.chunk) : null;
  if (!key || /^[^가-힣]+[로으처]$/u.test(key)) return false;
  for (let i = instruction.indexOf(key); i >= 0; i = instruction.indexOf(key, i + 1)) if (!/^(?:으?로(?:둬|두|남|표|쓰|써|적|해|비|처)|처럼|꼴|같은|[,)）])/u.test(instruction.slice(i + key.length))) return true;
  return false;
}

/** 자리에 바로 붙은 낱말까지('oo기업'·'○○구청장') — 예시가 쓰는 표기인지 본다. 단위 하나('○명')만 붙은 것은 낱말로 치지 않는다 */
const wordOf = (m) => { const w = /^[가-힣]{2,}/u.exec(m.a)?.[0]; return m.kind === 'blank' && w && !UNIT.test(m.a) ? squash(m.chunk) + w : null; };

/** 견줄 글 모음(예시·바꾸기 전 글): 같은 글이거나 앞뒤 글까지 같은 자리면 '거기서 온 것' */
export function knownText(texts) {
  const whole = new Set(); const spots = new Set(); const heads = new Set(); const words = new Set(); let headline = false;
  for (const t of texts) {
    const s = String(t ?? ''); if (!HINT.test(s)) { continue; }
    whole.add(squash(s));
    for (const m of marksWithContext(s)) { spots.add(`${m.b}|${squash(m.chunk)}|${m.a}`); const w = wordOf(m); if (w) words.add(w); }
    // 줄 전체가 대괄호인 제목을 자유로운 이름으로 쓰는 서식([사업 추진체계])인가. [서식 1]·[자치구용]은 이름만으로 제목인 줄 아니 근거가 아니다(그것 때문에 표지의 [발행 연월]까지 빠졌다 — 12-22)
    const solo = /^\s*([[［][^\]］\n]{1,40}[\]］])\s*$/u.exec(s)?.[1]; if (solo && bracketIsPlace(solo) && !HEADING.test(solo)) headline = true;
    // 예시가 같은 자리에 대괄호 이름을 쓰는 짜임(제출안내 공고[용역 이름])이면 대괄호는 그 서식의 글이다
    for (const x of s.matchAll(/[[［][^\]］\n]{1,40}[\]］]/gu)) { const b = squash(s.slice(0, x.index)).slice(-4); if (b.length === 4) heads.add(b); }
  }
  return { headline, has: (text, m) => m.kind !== 'slot' && ((headline && asTitle(m)) || (m.kind === 'blank' && words.has(wordOf(m))) || whole.has(squash(text)) || spots.has(`${m.b}|${squash(m.chunk)}|${m.a}`) || (m.kind === 'bracket' && m.b.length >= 4 && heads.has(m.b.slice(-4)))) };
}

const TEXT_KEYS = new Set(['text', 'with', 'replace', 'rows', 'values', 'cells', 'caption', 'notes', 'unit', 'title', 'value', 'lines', 'options']);
const SKIP_KEYS = new Set(['find', 'reason', 'note', 'svg', 'xml', 'style', 'styleName', 'define', 'base', 'batchSnapshot', 'formatSnapshot', 'formatFingerprint', 'log', 'state', 'labels', 'like', 'look', 'name', 'resource', 'image', 'data']);
const CELL_KEYS = new Set(['rows', 'values', 'cells', 'tableEdit']); const one = (v) => Array.isArray(v) && v.length === 1 && (!Array.isArray(v[0]) || v[0].length === 1);   // 1×1 표 = 제목 상자
const inCell = (at, isCell) => (typeof at === 'string' ? /\/n\d+/u.test(at) && (isCell ? isCell(at) : true) : !!at && typeof at === 'object' && at.table != null);
/** 제안(또는 edit 인자) 하나에서 AI 가 쓴 글만 → 글 목록. runs 는 한 문단으로 잇는다. xml(고친 예시 문단)은 그 안의 글만. where { cells, slots, isCell }: 표 칸에 쓴 글은 cells(Set)에, 예시의 자리를 채워 어디에 들어갈지 모르는 글(fill 의 find → with)은 slots(Set)에도 담는다. isCell = 지금 문서의 주소가 표 칸인가 */
export function writtenTexts(value, out = [], key = '', where = null, cell = false, slot = false) {
  if (value == null) return out;
  const add = (t) => { out.push(t); if (cell) where?.cells?.add(t); else if (slot) where?.slots?.add(t); };
  if (typeof value === 'string') { if (TEXT_KEYS.has(key) && HINT.test(value)) add(value); return out; }
  if (Array.isArray(value)) { for (const x of value) writtenTexts(x, out, key, where, cell, slot); return out; }
  if (typeof value !== 'object') return out;
  if (inCell(value.at) || inCell(value.ref, where?.isCell)) cell = true;
  if (typeof value.find === 'string' && value.with != null && value.at == null) slot = true;
  if (Array.isArray(value.runs)) { const t = value.runs.map((r) => (typeof r === 'string' ? r : r?.text ?? '')).join(''); if (HINT.test(t)) add(t); }
  for (const [k, x] of Object.entries(value)) {
    if (k === 'runs') continue;
    if (k === 'xml' && typeof x === 'string') { for (const p of x.split(/<\/hp:p>/u)) { const t = p.replace(/<[^>]*>/gu, ''); if (HINT.test(t)) out.push(t); } continue; }
    if (SKIP_KEYS.has(k)) continue;
    writtenTexts(x, out, k, where, cell || (CELL_KEYS.has(k) && !one(x)), slot);
  }
  return out;
}

/**
 * 요청 하나가 쓴 자리 표시 모음. texts = AI 가 쓴 글(writtenTexts), known = 예시·바꾸기 전 글(knownText), instruction = 지시 글.
 * → { has(m) : 지금 문서의 자리가 이 요청이 쓴 것인가 } — 앞뒤 글 한쪽이 같으면 맞다(사람이 옆 글을 고쳐도 남는다)
 * single:false = 이 요청은 [[이름]] 으로 안내받았다(PLACE_MARK) — 한 겹 대괄호는 그냥 글
 * cells = 표 칸에 쓴 글(writtenTexts), slots = 예시의 자리를 채운 글(반영한 것만 준다): 칸인지 여기서 알 수 없어 넣어 두고, 제목 꼴인지는 문서의 자리(placesOf)에서 가린다
 */
export function writtenMarks(texts, { known = null, instruction = '', cells = null, slots = null, single = true } = {}) {
  const ins = squash(instruction); const named = new Set(); const bare = new Set(); const before = new Set(); const after = new Set(); const list = [];
  for (const t of texts) for (const m of marksWithContext(t, { cell: !!(cells?.has(t) || slots?.has(t)), single })) {
    if (known?.has(t, m) || inInstruction(ins, m)) continue;
    list.push({ ...m, text: t });
    if (m.named) named.add(squash(m.chunk));
    else if (!m.b && !m.a) bare.add(squash(m.chunk));
    if (m.b) before.add(`${m.b}|`); if (m.a) after.add(`|${m.a}`);
  }
  return { list, bare, headline: !!known?.headline, has: (m) => (m.named ? named.has(squash(m.chunk)) : !m.b && !m.a ? bare.has(squash(m.chunk)) : (!!m.b && before.has(`${m.b}|`)) || (!!m.a && after.has(`|${m.a}`))) };
}

const cut = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);
/** 목록에 보일 글: 이름이 있으면 그 자리 글, 없으면 앞뒤 낱말과 함께('접수기간 : 20○○. ○. ○.'). 칸에 자리만 있으면 앞 칸 글(label)과 함께 */
export function placeLabel(text, m, label = '') {
  if (m.named) return m.chunk;
  const ls = text.lastIndexOf('\n', m.start - 1) + 1; let le = text.indexOf('\n', m.end); if (le < 0) le = text.length;
  const one = (t) => t.replace(/\s+/gu, ' ');
  let b = one(text.slice(ls, m.start)).trimStart().replace(new RegExp(`^[${CIRCLE}□■•·ㆁ◦*※-]\\s+`, 'u'), ''); const a = one(text.slice(m.end, le));
  if (b.length > 24) { const c = b.slice(-24); const sp = c.indexOf(' '); b = `…${sp >= 0 && sp < 16 ? c.slice(sp + 1) : c}`; }
  const own = `${b}${m.chunk.replace(/\s+/gu, ' ')}${cut(/^[^\s(（]*/u.exec(a)[0], 10)}`.trim();
  return !/[가-힣]{2,}/u.test(b + a) && label ? `${cut(one(label).trim(), 20)} · ${own}` : own;
}

const boxOf = (ref) => /^(.*)\/n\d+$/u.exec(ref)?.[1] || '';
/**
 * 지금 문서의 문단(paras: [{ref, text}])에서 요청들이 남긴 채울 곳을 찾는다.
 * writers: [{ rid, marks(writtenMarks), slots(뼈대·예시를 넣은 요청 — {{이름}} 은 채우지 않은 자리) }] 새 요청부터. 한 자리는 요청 하나에만.
 * isCell(ref) = 표 칸의 문단인가(칸 하나짜리 제목 상자는 아니다 — 없으면 같은 틀 안에 문단이 둘 이상이면 표로 본다)
 * → Map(rid → [{ text, refs, n }]) — 같은 표시는 한 줄, n = 자리 수
 */
export function placesOf(paras, writers, { max = 200, isCell = null } = {}) {
  const out = new Map(); if (!writers.length) return out;
  if (!isCell) { const n = new Map(); for (const p of paras) { const b = boxOf(p.ref); if (b) n.set(b, (n.get(b) || 0) + 1); } isCell = (ref) => (n.get(boxOf(ref)) || 0) >= 2; }
  let prev = { box: '', text: '' };   // 같은 표 안에서 앞서 본 이름 칸(자리 표시가 없는 글)
  for (const p of paras) {
    const text = String(p.text ?? '');
    if (HINT.test(text)) for (const m of marksWithContext(text, { cell: !!boxOf(p.ref) && isCell(p.ref) })) {
      const w = writers.find((x) => x.marks.has(m) && !(x.marks.headline && asTitle(m))) || (m.kind === 'slot' ? writers.find((x) => x.slots) : null);
      if (!w) continue;
      const box = boxOf(p.ref); const label = box && prev.box === box ? prev.text : '';
      const shown = placeLabel(text, m, label); const rows = out.get(w.rid) || out.set(w.rid, new Map()).get(w.rid);
      const row = rows.get(shown); if (row) { row.n++; if (row.refs.length < 50 && row.refs.at(-1) !== p.ref) row.refs.push(p.ref); } else if (rows.size < max) rows.set(shown, { text: shown, refs: [p.ref], n: 1 });
    }
    if (/[가-힣]{2,}/u.test(text) && !findMarks(text).length) prev = { box: boxOf(p.ref), text };
  }
  return new Map([...out].map(([rid, rows]) => [rid, [...rows.values()]]));
}
