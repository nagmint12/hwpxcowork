// PDF 전용 WASM이 만든 XML만 입력으로 받는다. 원본 run·문단 스타일은 유지하고,
// PDF에서 잰 위치마다 필요한 문단 모양·글머리·테두리만 추가한다.
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';

export const parse = xml => new DOMParser().parseFromString(xml, 'application/xml');
export const serialize = xml => new XMLSerializer().serializeToString(xml);
export const children = (n, tag) => Array.from(n?.childNodes ?? []).filter(c => c.nodeType === 1 && (!tag || c.tagName === tag));
export const child = (n, tag) => children(n, tag)[0];
export const all = (n, tag) => Array.from(n.getElementsByTagName(tag));
export const attr = (n, k) => n?.getAttribute(k);
export const num = (n, k) => Number(attr(n, k) || 0);

export function set(n, props) {
  for (const [key, value] of Object.entries(props)) n.setAttribute(key, String(value));
  return n;
}
export function add(parent, tag, props = {}) {
  const xml = parent.ownerDocument;
  const ns = xml.documentElement.lookupNamespaceURI(tag.split(':')[0]);
  return parent.appendChild(set(xml.createElementNS(ns, tag), props));
}
export function remove(n) { n?.parentNode?.removeChild(n); }

// PDF BaseFont의 6자 subset 접두는 글꼴 이름에 포함되지 않는다. 확인된 PostScript 이름만
// family로 해석한다. 굵게·기울임·Tz·Tc는 기존 charPr이 소유한다.
const families = new Map([
  ['ArialMT', 'Arial'], ['TimesNewRomanPSMT', 'Times New Roman'],
  ['MalgunGothic', '맑은 고딕'], ['Pretendard-Regular', 'Pretendard'], ['Pretendard-Bold', 'Pretendard'],
  ['HCRBatang', 'HCR Batang'], ['HCRDotum', 'HCR Dotum'],
]);

export class FlowStyles {
  constructor(container) {
    this.container = container;
    this.head = parse(container.getText('Contents/header.xml'));
    this.refs = child(this.head.documentElement, 'hh:refList');
    this.pp = child(this.refs, 'hh:paraProperties');
    this.cp = child(this.refs, 'hh:charProperties');
    this.bf = child(this.refs, 'hh:borderFills');
    this.bullets = child(this.refs, 'hh:bullets');
    this.para = new Map(children(this.pp).map(p => [num(p, 'id'), p]));
    this.chars = new Map(children(this.cp).map(p => [num(p, 'id'), p]));
    this.cache = new Map();
    this.counters = new Map();
    for (const f of all(this.refs, 'hh:font')) {
      const name = attr(f, 'face').replace(/^[A-Z]{6}\+/, '');
      if (attr(f, 'isEmbedded') !== '1') set(f, { face: families.get(name) || name });
    }
    // 한/글의 임의 고정 공백 대신 PDF의 글꼴이 제공하는 공백 폭을 사용한다.
    for (const c of this.chars.values()) set(c, { useFontSpace: 1 });
  }

  define(group, key, build) {
    const cacheKey = group.tagName + JSON.stringify(key);
    if (!this.cache.has(cacheKey)) {
      if (!this.counters.has(group)) {
        const nodes = children(group);
        const last = nodes.reduce((v, n) => Math.max(v, num(n, 'id')), group === this.bullets ? 0 : -1);
        this.counters.set(group, { last, count: nodes.length });
      }
      const counter = this.counters.get(group);
      const id = ++counter.last;
      if (id >= 65535) throw new Error('PDF 서식 수가 HWPX 범위를 넘었습니다.');
      build(id);
      set(group, { itemCnt: ++counter.count });
      this.cache.set(cacheKey, id);
    }
    return this.cache.get(cacheKey);
  }

  // [hwpx-cowork] 2026-12-16 글맵시로 옮길 run 의 글꼴 이름(그 글자의 언어 칸)과 글자 색.
  textLook(id, ch = '') {
    const cp = this.chars.get(id) || this.chars.get(0);
    const lang = /[A-Za-z0-9]/.test(ch) ? 'latin' : 'hangul';
    const fontId = num(child(cp, 'hh:fontRef'), lang);
    const face = all(this.refs, 'hh:fontface').find(f => attr(f, 'lang') === lang.toUpperCase());
    const font = children(face, 'hh:font').find(f => num(f, 'id') === fontId);
    return { face: attr(font, 'face') || '함초롬돋움', color: attr(cp, 'textColor') || '#000000' };
  }

  // 그림/빈 문단을 받치는 run이 실제 내용보다 높아지지 않도록 별도 최소 글자 모양을 쓴다.
  small() {
    return this.define(this.cp, ['small'], id => {
      this.cp.appendChild(set(child(this.cp, 'hh:charPr').cloneNode(true), { id, height: 100 }));
    });
  }

  onBaseline(base) {
    const cp = this.chars.get(base);
    if (!num(child(cp, 'hh:offset'), 'hangul')) return base;
    return this.define(this.cp, ['baseline', base], id => {
      const c = this.cp.appendChild(set(cp.cloneNode(true), { id }));
      const offset = child(c, 'hh:offset');
      for (const a of Array.from(offset.attributes)) offset.setAttribute(a.name, '0');
      this.chars.set(id, c);
    });
  }

  role(p, name) {
    const styles = child(this.refs, 'hh:styles');
    if (!styles) return;
    const id = this.define(styles, [name], id => {
      add(styles, 'hh:style', { id, type: 'PARA', name, engName: '', paraPrIDRef: num(p, 'paraPrIDRef'),
        charPrIDRef: num(child(p, 'hp:run'), 'charPrIDRef'), nextStyleIDRef: id, langID: 1042, lockForm: 0 });
    });
    set(p, { styleIDRef: id });
  }

  paragraph({ left = 0, line, next = 0, align = 'LEFT', bullet = 0, border, base = 0 }) {
    return this.define(this.pp, [left, line, next, align, bullet, border, base], id => {
      const model = this.para.get(base) || this.para.get(0);
      const p = this.pp.appendChild(set(model.cloneNode(true), { id, snapToGrid: 0 }));
      set(child(p, 'hh:align'), { horizontal: align });
      set(child(p, 'hh:heading'), { type: bullet ? 'BULLET' : 'NONE', idRef: bullet, level: 0 });
      if (border) set(child(p, 'hh:border'), border);
      // PDF WASM의 hp:default는 옛 반 HWPUNIT, hp:case는 HWPUNIT (저장본과 대조).
      for (const margin of all(p, 'hh:margin')) {
        const scale = margin.parentNode.tagName === 'hp:default' ? 2 : 1;
        for (const [side, value] of Object.entries({ left, right: 0, intent: 0, prev: 0, next })) {
          set(child(margin, 'hc:' + side), { value: Math.round(value * scale) });
        }
        set(child(margin.parentNode, 'hh:lineSpacing'), { type: 'FIXED', value: Math.round(line * scale), unit: 'HWPUNIT' });
      }
    });
  }

  bullet({ mark, cp, advance, height, image }) {
    if (!this.bullets) {
      this.bullets = add(this.refs, 'hh:bullets');
      this.refs.insertBefore(this.bullets, this.pp);
    }
    return this.define(this.bullets, [mark, cp, advance, height, image], id => {
      const b = add(this.bullets, 'hh:bullet', { id, char: image ? '●' : mark, useImage: image ? 1 : 0 });
      if (image) add(b, 'hc:img', { binaryItemIDRef: image, bright: 0, contrast: 0, effect: 'REAL_PIC', alpha: 0 });
      const extra = advance - height;
      add(b, 'hh:paraHead', { level: 0, align: 'LEFT', useInstWidth: 0, autoIndent: 1,
        widthAdjust: Math.min(0, extra), textOffsetType: 'HWPUNIT', textOffset: Math.max(0, extra),
        numFormat: 'DIGIT', charPrIDRef: image ? 4294967295 : cp, checkable: 0 });
    });
  }

  borderWidth(width) {
    const widths = [0.1, 0.12, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.7, 1, 1.5, 2, 3, 4, 5];
    const mm = width * 25.4 / 7200;
    return widths.reduce((v, w) => Math.abs(w - mm) < Math.abs(v - mm) ? w : v);
  }

  leftBorder(color, width) {
    const best = this.borderWidth(width);
    return this.define(this.bf, [color, best], id => {
      const b = this.bf.appendChild(set(child(this.bf, 'hh:borderFill').cloneNode(true), { id }));
      set(child(b, 'hh:leftBorder'), { type: 'SOLID', width: best + ' mm', color });
    });
  }

  cellFrame(base, edges) {
    const model = children(this.bf, 'hh:borderFill').find(b => num(b, 'id') === base);
    if (!model || edges.some(e => attr(child(model, e.tag), 'type') !== 'NONE')) return null;
    return this.define(this.bf, ['frame', base, edges], id => {
      const b = this.bf.appendChild(set(model.cloneNode(true), { id }));
      for (const e of edges) {
        set(child(b, e.tag), { type: 'SOLID', width: this.borderWidth(e.width) + ' mm', color: e.color });
      }
    });
  }

  cellFill(base, color) {
    return this.define(this.bf, ['fill', base, color], id => {
      const model = children(this.bf, 'hh:borderFill').find(b => num(b, 'id') === base);
      const b = this.bf.appendChild(set(model.cloneNode(true), { id }));
      remove(child(b, 'hc:fillBrush'));
      add(add(b, 'hc:fillBrush'), 'hc:winBrush', { faceColor: color, hatchColor: '#999999', alpha: 0 });
    });
  }

  save() { this.container.setText('Contents/header.xml', serialize(this.head)); }
}

