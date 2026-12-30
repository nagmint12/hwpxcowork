// [hwpx-cowork] PDF → HWPX 새 엔진: PDF 글꼴 이름 → 한/글 글꼴 이름·굵게·기울임.
// PDF 의 BaseFont 는 'ABCDEF+HCRBatang-Bold' 처럼 부분집합 머리 + PostScript 이름이다. 한/글은 글꼴을 가족 이름(함초롬바탕)으로 찾는다.
//  1) 부분집합 머리를 뗀다. 2) CP949 바이트가 Latin-1 로 읽힌 이름(ÈÞ¸Õ¸íÁ¶ = 휴먼명조)을 되돌린다.
//  3) 알려진 PostScript 이름은 표로, 나머지는 굵기·기울임 꼬리를 떼어 가족 이름으로. 4) 이름으로 알 수 없으면 PDF 가 알려 주는
//     글꼴 갈래(세리프 여부)로 바탕·돋움 계열을 고른다.

import { PDF_NAMES } from './fontnames.js';   // 실측한 PDF 이름 표(생성물)

const KNOWN = new Map(Object.entries({
  hcrbatang: '함초롬바탕', hcrdotum: '함초롬돋움', hcrbatanglvt: '함초롬바탕', hcrdotumlvt: '함초롬돋움',
  haansoftbatang: '한컴바탕', haansoftdotum: '한컴돋움', hancombatang: '한컴바탕', hancomdotum: '한컴돋움',
  malgungothic: '맑은 고딕', malgungothicbold: '맑은 고딕', malgungothicsemilight: '맑은 고딕 Semilight',
  batang: '바탕', batangche: '바탕체', dotum: '돋움', dotumche: '돋움체', gulim: '굴림', gulimche: '굴림체', gungsuh: '궁서', gungsuhche: '궁서체',
  nanumgothic: '나눔고딕', nanumgothicbold: '나눔고딕', nanumgothicextrabold: '나눔고딕 ExtraBold', nanumgothiclight: '나눔고딕 Light',
  nanummyeongjo: '나눔명조', nanummyeongjobold: '나눔명조', nanummyeongjoextrabold: '나눔명조 ExtraBold',
  nanumbarungothic: '나눔바른고딕', nanumbarungothicbold: '나눔바른고딕', nanumsquare: '나눔스퀘어', nanumsquareb: '나눔스퀘어 Bold', nanumsquareeb: '나눔스퀘어 ExtraBold',
  nanumsquarer: '나눔스퀘어', nanumsquarel: '나눔스퀘어 Light', nanumsquareroundr: '나눔스퀘어라운드 Regular', nanumsquareroundb: '나눔스퀘어라운드 Bold',
  hyheadlinemedium: 'HY헤드라인M', hygothicextra: 'HY견고딕', hygothicmedium: 'HY중고딕', hysinmyeongjomedium: 'HY신명조', hygraphicmedium: 'HY그래픽',
  hymyeongjoextra: 'HY견명조', hygungsobold: 'HY궁서B', hypostlight: 'HY엽서L', hypostmedium: 'HY엽서M', hygtre: 'HY견고딕', hygothicbold: 'HY견고딕',
  kopubworlddotumlight: 'KoPubWorld돋움체 Light', kopubworlddotummedium: 'KoPubWorld돋움체 Medium', kopubworlddotumbold: 'KoPubWorld돋움체 Bold',
  kopubworldbatanglight: 'KoPubWorld바탕체 Light', kopubworldbatangmedium: 'KoPubWorld바탕체 Medium', kopubworldbatangbold: 'KoPubWorld바탕체 Bold',
  kopubdotumlight: 'KoPub돋움체 Light', kopubdotummedium: 'KoPub돋움체 Medium', kopubdotumbold: 'KoPub돋움체 Bold',
  kopubbatanglight: 'KoPub바탕체 Light', kopubbatangmedium: 'KoPub바탕체 Medium', kopubbatangbold: 'KoPub바탕체 Bold',
  arialmt: 'Arial', arial: 'Arial', timesnewromanpsmt: 'Times New Roman', timesnewromanps: 'Times New Roman', couriernewpsmt: 'Courier New',
  helvetica: 'Arial', helveticaneue: 'Arial', times: 'Times New Roman', timesroman: 'Times New Roman', courier: 'Courier New',
  calibri: 'Calibri', cambria: 'Cambria', cambriamath: 'Cambria Math', tahoma: 'Tahoma', verdana: 'Verdana', georgia: 'Georgia', segoeui: 'Segoe UI',
  symbolmt: 'Symbol', symbol: 'Symbol', wingdingsregular: 'Wingdings', wingdings: 'Wingdings', wingdings2: 'Wingdings 2', wingdings3: 'Wingdings 3',
  notosanskr: 'Noto Sans KR', notosanscjkkr: 'Noto Sans KR', notoserifkr: 'Noto Serif KR', notoserifcjkkr: 'Noto Serif KR',
  spoqahansansneo: 'Spoqa Han Sans Neo', applesdgothicneo: 'Apple SD Gothic Neo', pretendard: 'Pretendard', suit: 'SUIT',
  hancomeqn: 'HancomEQN',
  // HY 글꼴의 PostScript 이름(한/글 PDF 의 BaseFont): H2hdrM = HY헤드라인M 등(시험 문서 표지·띠 제목 — 함초롬돋움으로 바뀌던 것)
  // 보통 굵기 TimesNewRomanPSMT 는 꼬리(PSMT)를 떼면 'timesnewroman' — 표에 없어 바탕·돋움으로 갔다(시험 문서들·[예시]). 한컴 소망(시험 문서) — 이름은 이 PC 글꼴 파일 name 표(HANSomaB/M.ttf: '한컴 소망 B'·'한컴 소망 M')
  timesnewroman: 'Times New Roman', haansomangb: '한컴 소망 B', haansomangm: '한컴 소망 M',
  h2hdrm: 'HY헤드라인M', h2gtre: 'HY견고딕', h2gtrm: 'HY중고딕', h2mjre: 'HY견명조', h2mjsm: 'HY신명조', h2mjrm: 'HY중명조', h2gsrb: 'HY궁서B', h2gprm: 'HY그래픽', h2porl: 'HY엽서L', h2porm: 'HY엽서M', h2sa1m: 'HY얕은샘물M', h2db1m: 'HY둥근고딕', hyhwpeq: 'HYhwpEQ',
}));
// 한/글이 쓰는 한글 이름 → 그대로
const WEIGHTS = [
  [/(extra|ultra)[\s_-]?bold$/i, 800], [/(semi|demi)[\s_-]?bold$/i, 600], [/heavy$/i, 900], [/black$/i, 900], [/bold$/i, 700],
  [/medium$/i, 500], [/regular$/i, 400], [/normal$/i, 400], [/roman$/i, 400], [/book$/i, 400], [/(extra|ultra)[\s_-]?light$/i, 200], [/thin$/i, 100], [/light$/i, 300],
];

const SHORT_WEIGHTS = [
  [/[-_ ][a-i]?(UltLt|ULt|ExLt|XLt)$/, 200], [/[-_ ][a-i]?Th$/, 100], [/[-_ ][a-i]?Lt$/, 300], [/[-_ ][a-i]?(Rg|Reg)$/, 400], [/[-_ ][a-i]?(Md|Med)$/, 500],
  [/[-_ ][a-i]?(Sm|Sb|SmBd|DmBd|Db)$/, 600], [/[-_ ][a-i]?(Eb|ExBd|XBd|UBd)$/, 800], [/[-_ ][a-i]?Bd$/, 700], [/[-_ ][a-i]?(Hv|Blk|Bk)$/, 900],
  [/(?<=[a-z])(EB|UB|XB)$/, 800], [/(?<=[a-z])(SB|DB)$/, 600], [/(?<=[a-z])(H|HV)$/, 900], [/(?<=[a-z])B$/, 700], [/(?<=[a-z])M$/, 500], [/(?<=[a-z])L$/, 300],
];
// 바탕·명조 계열 이름(대체 글꼴 고르기 — hwpx.js 도 쓴다)
export const serifFace = face => /명조|바탕|궁서|부리|myeong|myung|batang|gungsuh|serif|times|georgia|garamond|ming|song|buri/i.test(face) && !/sans/i.test(face);

// [hwpx-cowork] 2026-12-18 고침 AF-글꼴이름: cairo 는 한글 글꼴 이름을 UTF-8 바이트로 적는다(시험 문서 '휴먼명조' = #ED#9C#B4…) — CP949 로만 풀어
//   이름을 못 읽고 대체 글꼴(굴림체)로 갔다. UTF-8 로 먼저 풀어 본다(CP949 한글 바이트 B0~C8 는 UTF-8 이음 바이트라 UTF-8 로는 풀리지 않는다 — 서로 헷갈리지 않는다).
function decodeCp949(name) {
  if (!/[\u0080-ÿ]/.test(name) || /[Ā-￿]/.test(name)) return name;
  const bytes = Uint8Array.from([...name].map(c => c.charCodeAt(0)));
  try { const u = new TextDecoder('utf-8', { fatal: true }).decode(bytes); if (/[가-힣]/.test(u)) return u; } catch { /* UTF-8 아님 */ }
  try {
    const s = new TextDecoder('euc-kr', { fatal: true }).decode(bytes);
    return /[가-힣]/.test(s) ? s : name;
  } catch { return name; }
}

// [hwpx-cowork] 2026-12-18 고침 AF-굵기: 이름으로 알 수 없는 글꼴(cairo 대체 글꼴 'CairoFont-1-1')을 글자 윤곽으로 가린 결과(docfonts.js) — 변환 하나 동안만.
//   { face, bold } — 이름 풀이보다 먼저 쓴다. index.js 가 변환 처음·끝에 비운다.
const aliases = new Map();
export function setFontAliases(map) { aliases.clear(); if (map) for (const [k, v] of map) aliases.set(k, v); }

const cache = new Map();
/**
 * PDF 글꼴 이름(+ pdf.js 가 준 갈래 정보) → { face(한/글 글꼴 이름), bold, italic, known }
 */
export function resolveFont(pdfName, info = {}, opts = {}) {
  const al = aliases.get(pdfName);
  if (al) return { face: al.face, bold: !!al.bold || !!info.bold || !!info.black, italic: !!info.italic, known: true, alias: true };
  if (info.face) return { face: info.face, bold: !!info.bold, italic: !!info.italic, known: true };   // [hwpx-cowork] 2026-12-30 글자 그림의 모양으로 알아낸 글꼴(otfmatch.js)
  const key = pdfName + '|' + (info.serif ? 1 : 0) + (info.bold ? 1 : 0) + (info.italic ? 1 : 0) + (opts.keepUnknown ? 1 : 0) + '|' + (info.weight || 0);
  if (cache.has(key)) return cache.get(key);
  let name = decodeCp949(String(pdfName || '').replace(/^[A-Z]{6}\+/, '')).trim();
  let italic = !!info.italic, bold = !!info.bold || !!info.black, weight = 400;
  let base = name.replace(/,/g, '-');
  // 기울임 꼬리
  const it = /[\s_-]?(italic|oblique|it)$/i;
  if (/(italic|oblique)$/i.test(base)) { italic = true; base = base.replace(it, ''); }
  if (/(bold)?(italic|oblique)mt$/i.test(base)) { italic = true; }
  base = base.replace(/(PS)?MT$/, m => (m === 'MT' || m === 'PSMT' ? '' : m));
  if (/(italic|oblique)$/i.test(base)) { italic = true; base = base.replace(it, ''); }
  // 굵기 꼬리
  let stem = base, weighed = false;
  for (const [re, w] of WEIGHTS) {
    if (re.test(stem)) { weight = w; weighed = true; stem = stem.replace(re, '').replace(/[\s_-]+$/, ''); break; }
  }
  // 줄임 꼬리(대소문자 그대로): 'SDGothicNeoa-gBd'(a Th · b UltLt · c Lt · d Rg · e Md · f Sm · g Bd · h Eb · i Hv), 'TTOmniGothicH'·'…EB'
  if (!weighed) for (const [re, w] of SHORT_WEIGHTS) {
    if (re.test(stem)) { weight = w; stem = stem.replace(re, '').replace(/[\s_-]+$/, ''); break; }
  }
  const norm = s => s.toLowerCase().replace(/[\s_-]+/g, '');
  let face = null, known = true;
  const full = norm(base), short = norm(stem);
  // [hwpx-cowork] 2026-12-30 이 PC 의 글꼴을 여러 인쇄 길로 찍어 실측한 이름 표 — 아래 짧은 표보다 먼저(한 글자까지 같은 이름만). 굵은체가 없는 글꼴에 붙은 꼬리('NanumPen,Bold')는 줄기로 찾는다
  const hit = PDF_NAMES[norm(name)] || PDF_NAMES[full], root = hit || KNOWN.has(full) || KNOWN.has(short) ? null : PDF_NAMES[short];
  if (hit) { face = hit[0]; weight = hit[1] & 1 ? 700 : 400; if (hit[1] & 2) italic = true; if (!(hit[1] & 1) && /,.*bold/i.test(name)) weight = 700; }
  else if (root) { face = root[0]; if (root[1] & 1) weight = 700; }
  else if (KNOWN.has(full)) { face = KNOWN.get(full); if (/ (Bold|ExtraBold|Light|Medium)$/.test(face) || /[BM]$/.test(face)) weight = 400; }
  else if (KNOWN.has(short)) face = KNOWN.get(short);
  else if (/[가-힣]/.test(name)) { face = name; weight = /(bold|B)$/i.test(name) ? weight : 400; }      // 한글 이름은 그대로(휴먼명조·HY헤드라인M 등)
  else if (opts.keepUnknown && /^[A-Za-z][A-Za-z0-9 ._-]{2,40}$/.test(stem) && !/^(font|f|t|tt|cid|g)\d+$/i.test(stem) && !/[0-9a-f]{8}/i.test(stem)) {
    // 낙타 표기 띄우기: 'NotoSansKR' → 'Noto Sans KR' (그 글꼴이 설치된 PC 에서 쓸 때)
    face = stem.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim();
  } else known = false;
  // 표에 없는 글꼴(상용 글꼴 등)은 한/글에 없을 수 있다 — 이름·PDF 갈래 정보로 바탕·돋움 계열을 고른다(한/글의 기본 대체는 늘 바탕이다)
  if (!face) {
    const serif = /myeong|myung|batang|serif|ming|song|buri|명조|바탕/i.test(name) || (!!info.serif && !/gothic|sans|dotum|gulim|고딕|돋움|굴림/i.test(name));
    face = info.mono ? '굴림체' : serif ? '함초롬바탕' : '함초롬돋움';
  }
  // 이름으로 굵기를 모르는 글꼴(표에 없는 상용 글꼴 등)은 PDF 글꼴 설명의 굵기 단서(scene.js fontInfo.weight — pdfdesc.js)
  if (!known && weight === 400 && info.weight >= 600) weight = info.weight;
  if (weight >= 600) bold = true;
  const out = { face, bold, italic, known };
  cache.set(key, out);
  return out;
}
