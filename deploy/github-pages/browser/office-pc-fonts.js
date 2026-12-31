// PC 에 있는데 브라우저가 이름만으로는 찾지 못하는 글꼴 — 'KoPub돋움체 Bold' 처럼 굵기가 이름에 든 한글 이름. PowerPoint 와 설치 앱은 찾는데 웹판은 맑은 고딕으로 그려 줄이 넘쳤다(2026-12-31).
// local() 은 이런 이름도 찾는다(글꼴 파일을 읽거나 허락을 묻지 않는다). 폭을 재는 캔버스(서비스 워커)와 그리는 화면(office-screen.js)이 같은 글꼴을 같은 이름으로 불러야 글자가 겹치지 않는다.
import JSZip from 'jszip';

const PROBE = 'mmwwiill0가나힣', tried = new Map();
const unescape = text => text.replace(/&(amp|lt|gt|quot|apos|#(\d+)|#x([0-9a-f]+));/gi, (all, name, dec, hex) => (dec ? String.fromCodePoint(+dec) : hex ? String.fromCodePoint(parseInt(hex, 16)) : { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[name.toLowerCase()]));
async function find(name, pen) {
  const width = font => { pen.font = font; return pen.measureText(PROBE).width; };
  if (['monospace', 'serif'].some(back => width(`100px '${name}', ${back}`) !== width(`100px ${back}`))) return [];   // 이름만으로 찾는다
  const load = async (source, weight) => { const face = { family: name, source: `local("${source}")`, weight }; try { self.fonts.add(await new FontFace(name, face.source, { weight }).load()); return face; } catch { return null; } };
  const plain = await load(name, '400'); if (!plain) return [];   // PC 에 없다 — 앞 방식대로 맑은 고딕(office-fonts.js)
  return [plain, await load(name + ' Bold', '700')].filter(Boolean);
}
/** 발표자료가 쓰는 글꼴 가운데 따로 불러야 하는 것을 불러 두고, 화면이 부를 목록을 준다 */
export async function pcFonts(bytes) {
  if (typeof FontFace !== 'function' || !self.fonts || typeof OffscreenCanvas !== 'function') return [];
  const zip = await JSZip.loadAsync(bytes), names = new Set();
  await Promise.all(zip.file(/^ppt\/(?:slides|slideLayouts|slideMasters|theme)\/[^/]+\.xml$/).map(async part => { for (const [, name] of (await part.async('string')).matchAll(/<a:(?:latin|ea)\b[^>]*?\btypeface="([^"+][^"]*)"/g)) names.add(unescape(name).trim()); }));
  const pen = new OffscreenCanvas(1, 1).getContext('2d');
  return (await Promise.all([...names].filter(name => name && !/["'\\\n]/.test(name)).map(name => { if (!tried.has(name)) tried.set(name, find(name, pen)); return tried.get(name); }))).flat();
}
