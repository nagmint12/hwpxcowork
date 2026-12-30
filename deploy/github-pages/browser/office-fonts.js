// PPT 편집기의 글자 폭 — 엔진은 PC 의 글꼴 파일을 읽지 못해 사이트의 Noto Sans KR 로 폭을 재는데, 화면은 PC 에 있는 글꼴로 그린다. 폭이 달라 숫자와 한글이 겹쳤다('800명').
// 서비스 워커의 캔버스는 화면과 똑같은 폭을 잰다(PC 글꼴 이름으로 — 글꼴 파일을 읽거나 허락을 묻지 않는다) → 배치할 때 그 폭을 쓴다.
//  · PC 에 있는 글꼴: 그 이름 그대로. 화면이 쓰는 글꼴 목록(konva-adapter displayFontFamily)과 같은 목록으로 잰다
//  · PC 에 없는 글꼴: PowerPoint 처럼 맑은 고딕(없으면 Apple SD 산돌고딕 → 사이트의 Noto Sans KR)으로 재고, 화면에도 그 글꼴로 그리게 한다
// 이 파일은 PPT 묶음(build-office.mjs)에 들어간다. AI 가 보는 쪽 그림은 글꼴 파일이 있어야 그릴 수 있어 여기를 거치지 않는다(Noto 로 재고 Noto 로 그린다).
import { displayFontFamily } from 'office-source:apps/slides/src/renderer/konva-adapter.ts';

const SITE_FONT = 'Noto Sans KR', SUBSTITUTES = ['Malgun Gothic', '맑은 고딕', 'Apple SD Gothic Neo'], PROBE = 'mmwwiill0가나힣', SIZE = 100, FINE = 1000, MAX = 50000;
// 줄 사이 여백(hhea lineGap, 글꼴 크기의 비율) — 캔버스가 알려 주지 않는다. 흔한 글꼴 가운데 0 이 아닌 것(Windows 글꼴 파일에서 읽은 값)
const GAPS = new Map(Object.entries({ .0327: 'arial', .0425: 'times new roman', .2207: 'calibri|calibri light|candara|candara light|constantia', .1709: 'consolas', .2075: 'corbel|corbel light', .333: 'palatino linotype', .0044: 'segoe ui|segoe ui semibold', .5: 'yu gothic|yu gothic light|yu gothic medium', .1406: 'simsun',
  .1484: 'batang|바탕|batangche|바탕체|dotum|돋움|dotumche|돋움체|gulim|굴림|gulimche|굴림체|gungsuh|궁서|gungsuhche|궁서체|hygothic-extra|hy견고딕|hygothic-medium|hy중고딕|hyheadline-medium|hy헤드라인m|hymyeongjo-extra|hy견명조|hysinmyeongjo-medium|hy신명조|hygraphic-medium|hy그래픽m|hygungso-bold|hy궁서b|hypmokgak-bold|hy목각파임b|hypost-light|hy엽서l|hypost-medium|hy엽서m|hyshortsamul-medium|hy얕은샘물m',
  .03: 'nanumsquare|나눔스퀘어|nanumsquare light|nanumsquare bold|nanumsquare extrabold', .1055: '휴먼둥근헤드라인', .1445: '휴먼매직체', .0938: '휴먼명조', .0332: '휴먼모음t|휴먼엑스포', .0684: '휴먼아미체', .0898: '휴먼옛체' }).flatMap(([gap, names]) => names.split('|').map(name => [name, Number(gap)])));

export function screenMetrics(base) {
  const pen = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(1, 1).getContext('2d') : null;
  if (!pen) return base;   // 캔버스가 없는 브라우저 — 앞 방식 그대로
  const quote = name => `'${String(name).replace(/['\\]/g, '')}'`, key = name => String(name || '').normalize('NFKC').trim().toLowerCase();
  let now = '';
  const use = font => { if (now !== font) { pen.font = font; now = font; } };
  const width = (font, text) => { use(font); return pen.measureText(text).width; };
  const present = new Map(), BACKS = ['monospace', 'serif', quote(SITE_FONT), quote(SUBSTITUTES[0])];
  /** 이 PC 에 있는 글꼴인가, text 를 주면 그 글자가 든 글꼴인가 — 없으면 뒤에 적은 글꼴로 그려지므로 어느 것을 뒤에 적어도 그 글꼴만 적은 것과 폭이 같다 */
  const has = (name, text = PROBE) => {
    const id = key(name) + '|' + text; if (!key(name)) return false;
    if (!present.has(id)) { if (present.size >= MAX) present.clear(); present.set(id, BACKS.some(back => width(`${SIZE}px ${quote(name)}, ${back}`, text) !== width(`${SIZE}px ${back}`, text))); }
    return present.get(id);
  };
  let spare = null;
  const substitute = () => (spare ||= SUBSTITUTES.find(has) || SITE_FONT);
  /** 그릴 글꼴. 글꼴은 있는데 그 글자가 없으면(Calibri 의 한글) 브라우저가 고르게 두지 않고 정해 준다 — 화면과 서비스 워커가 다른 글꼴을 고른다 */
  const family = (style, text = '') => {
    if (!has(style.fontFamily)) return substitute();
    const all = [...text].filter(ch => ch.trim()), odd = all.filter(ch => ch > '\u024f' && !has(style.fontFamily, ch) && has(substitute(), ch));
    if (!odd.length) return style.fontFamily;
    // 한 조각에 섞였으면('3개') 두 글꼴을 차례로 적는다 — 화면은 이 이름을 따옴표로 싸서 글꼴 목록 맨 앞에 둔다
    return odd.length === all.length ? substitute() : `${style.fontFamily}', '${substitute()}`;
  };
  const face = (style, size, text) => `${style.italic ? 'italic ' : ''}${style.bold ? 'bold ' : ''}${size}px ${displayFontFamily(family(style, text))}`;
  const widths = new Map(), lines = new Map();
  return {
    measure(text, style) {
      const font = face(style, SIZE, text), kerning = style.kerning === false ? 'none' : 'normal', id = font + '|' + kerning + '|' + text;
      let value = widths.get(id);
      if (value === undefined) {
        use(font); pen.fontKerning = kerning; value = pen.measureText(text).width;
        if (widths.size >= MAX) widths.clear(); widths.set(id, value);
      }
      return value * style.fontSizePx / SIZE;
    },
    metrics(style) {
      const name = family(style); if (name === SITE_FONT) return base.metrics({ ...style, fontFamily: name });
      const font = face(style, FINE); let line = lines.get(font);
      if (!line) {
        use(font); const m = pen.measureText('가'), gap = GAPS.get(key(name)) || 0;
        if (!(m.fontBoundingBoxAscent > 0)) return base.metrics(style);
        lines.set(font, line = [m.fontBoundingBoxAscent / FINE, m.fontBoundingBoxDescent / FINE, gap]);
      }
      const [ascent, descent, gap] = line.map(v => v * style.fontSizePx);
      return { ascent, descent, lineHeight: ascent + descent, ...(gap > 0 ? { externalLeading: gap } : {}) };
    },
    displayFamily: (style, text) => family(style, text),
    substituted: style => !has(style.fontFamily),
  };
}
