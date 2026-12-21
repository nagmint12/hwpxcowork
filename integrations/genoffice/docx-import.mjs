// [hwpx-cowork 2026-12-18] 예시(source) DOCX 의 스타일·번호 매기기·각주·관계를 대상(target) DOCX 로 들이는 문맥 하나.
// 스타일 규칙은 HWPX 와 같다(engine/formatting.js copyStyleDefinitions rename — 사용자 지시 2026-12-09):
//  - 같은 이름이 없으면 들인다(id 가 겹치면 새 id).
//  - 같은 이름·같은 값이면 대상 것을 쓴다.
//  - 같은 이름·다른 값이면 대상 스타일 이름을 「이름_이전」(겹치면 「이름_이전(2)」…)으로 바꿔 남기고 예시 스타일을 원래 이름으로 들인다
//    (그 스타일을 쓰던 대상 문단은 같은 정의를 가리켜 모양이 그대로). 지우거나 덮어쓰지 않는다.
//  - 대상의 기본 스타일(w:default="1" — 한/글 첫 스타일 자리, 보통 Normal)은 이름을 바꾸지 않고 kept 로 알린다.
//    단 빈 문서(글 없음)에 서식을 들일 때(adoptDefaults)는 예시의 문서 기본값·기본 스타일 값을 그대로 쓴다(새 문서 = 예시 바탕).
// 예시 문서 기본값(docDefaults)·부모 스타일이 대상과 다르면, 들인 스타일 사슬의 뿌리에 그 값을 채워 넣어 예시 모양을 지킨다.
import {
  W_NS, R_NS, kids, kid, all, wAll, wa, setWa, wEl, remove, unwrap, putOrdered, canon, domOf, touch, mainParts, ensureMainPart,
  nsid, themeFonts, sameFonts, resolveThemeFonts, partCopier, parseXml, serializeXml,
} from './docx-package.mjs';

const MERGE_ATTRS = new Set(['rFonts', 'spacing', 'ind', 'lang']);
/** base 의 속성 요소를 dst 에 없는 것만 채운다(rFonts·spacing·ind·lang 은 속성 단위) */
function fillMissing(dst, base, kind) {
  if (!base) return;
  for (const b of kids(base)) {
    if (['rPrChange', 'pPrChange', 'sectPr', 'numPr'].includes(b.localName)) continue;
    const have = kid(dst, b.localName);
    if (!have) { putOrdered(dst, dst.ownerDocument.importNode(b, true), kind); continue; }
    if (MERGE_ATTRS.has(b.localName)) for (const a of Array.from(b.attributes)) if (!have.hasAttributeNS(a.namespaceURI, a.localName)) have.setAttributeNS(a.namespaceURI, a.name, a.value);
    if (b.localName === 'rPr' && kind === 'pPr') fillMissing(have, b, 'rPr');
  }
}
const styleName = (s) => wa(kid(s, 'name'), 'val') || wa(s, 'styleId');
const nameKey = (n) => String(n).trim().toLowerCase();
const styleType = (s) => wa(s, 'type') || 'paragraph';

export class DocxImporter {
  /**
   * @param {object} target 대상 패키지(openDocx)
   * @param {object} source 예시 패키지
   * @param {{adoptDefaults?:boolean}} o
   */
  constructor(target, source, { adoptDefaults = false } = {}) {
    this.target = target; this.source = source; this.adoptDefaults = adoptDefaults;
    this.styleMap = new Map(); this.importedIds = new Set(); this.numMap = new Map(); this.absMap = new Map();
    this.added = []; this.renamed = []; this.kept = []; this.notes = [];
    // 머리말·꼬리말 사본도 본문처럼 다시 잇는다(스타일·번호·그림 관계·책갈피)
    this.copier = partCopier(source, target, { prepareStory: async (dom, srcPath, dstPath) => this.prepare(kids(dom.documentElement), { srcPart: srcPath, dstPart: dstPath, ids: await idState(this.target, dom) }) });
    this.noteMap = { footnote: new Map(), endnote: new Map() };
  }
  async init() {
    if (this.ready) return this;
    this.sp = await mainParts(this.source); this.tp = await mainParts(this.target);
    this.sStyles = this.sp.styles ? await domOf(this.source, this.sp.styles) : null;
    this.tStylesPath = await ensureMainPart(this.target, 'styles');
    this.tStyles = await domOf(this.target, this.tStylesPath);
    const sf = await themeFonts(this.source), tf = await themeFonts(this.target);
    this.themeDiff = !sameFonts(sf, tf); this.sourceFonts = sf;
    const dd = (d) => canon(d && all(d, 'docDefaults')[0]);
    this.defaultsDiff = dd(this.sStyles) !== dd(this.tStyles);
    if (this.adoptDefaults && this.sStyles) this._adoptDefaults();
    this.ready = true;
    return this;
  }
  _sourceStyle(id) { return this.sStyles && wAll(this.sStyles, 'style').find((s) => wa(s, 'styleId') === id); }
  _targetStyles() { return wAll(this.tStyles, 'style'); }
  _sourceDefault(type) { return this.sStyles && wAll(this.sStyles, 'style').find((s) => styleType(s) === type && ['1', 'true', 'on'].includes(wa(s, 'default'))); }
  _targetDefault(type) { return this._targetStyles().find((s) => styleType(s) === type && ['1', 'true', 'on'].includes(wa(s, 'default'))); }
  /** 빈 문서 — 예시의 docDefaults·기본 스타일 값을 대상에 그대로 */
  _adoptDefaults() {
    const sdd = all(this.sStyles, 'docDefaults')[0], tdd = all(this.tStyles, 'docDefaults')[0];
    if (sdd) {
      const copy = this.tStyles.importNode(sdd, true);
      if (this.themeDiff) resolveThemeFonts(copy, this.sourceFonts);
      if (tdd) tdd.parentNode.replaceChild(copy, tdd); else this.tStyles.documentElement.insertBefore(copy, this.tStyles.documentElement.firstChild);
    }
    for (const type of ['paragraph', 'character', 'table']) {
      const s = this._sourceDefault(type), t = this._targetDefault(type);
      if (!s || !t) continue;
      for (const name of ['pPr', 'rPr', 'tblPr', 'trPr', 'tcPr']) {
        const had = kid(t, name); if (had) remove(had);
        const src = kid(s, name);
        if (src) { const c = this.tStyles.importNode(src, true); this._fixStyleContent(c); putOrdered(t, c, 'style'); }
      }
      this.styleMap.set(wa(s, 'styleId'), wa(t, 'styleId'));
    }
    this.defaultsDiff = false; this.adopted = true;
    touch(this.target, this.tStylesPath);
  }
  /** 스타일 안 테마 글꼴·번호(나중에 map 으로) 고치기 */
  _fixStyleContent(node) { if (this.themeDiff) resolveThemeFonts(node, this.sourceFonts); }
  /** 예시 스타일 id → 대상 스타일 id(필요하면 들인다) */
  async style(srcId) {
    if (!srcId) return srcId;
    await this.init();
    if (this.styleMap.has(srcId)) return this.styleMap.get(srcId);
    const s = this._sourceStyle(srcId);
    if (!s) { this.styleMap.set(srcId, srcId); return srcId; }
    const type = styleType(s), name = styleName(s);
    const same = this._targetStyles().find((t) => styleType(t) === type && nameKey(styleName(t)) === nameKey(name));
    const isDefault = ['1', 'true', 'on'].includes(wa(s, 'default'));
    if (isDefault) {
      // 예시의 기본 스타일 ↔ 대상의 기본 스타일(이름이 달라도 — 기본 자리끼리)
      const t = this._targetDefault(type) || same;
      if (t) {
        this.styleMap.set(srcId, wa(t, 'styleId'));
        if (!this.adopted && (await this._differs(s, t))) this.kept.push({ name: styleName(t), first: true });
        return wa(t, 'styleId');
      }
    }
    if (same && !(await this._differs(s, same))) { this.styleMap.set(srcId, wa(same, 'styleId')); return wa(same, 'styleId'); }
    // 같은 이름이 여럿이면(예시 자체에 같은 이름 스타일이 둘 이상인 문서 — PDF·HWP 에서 바꾼 Word 문서에 흔하다) 값이 같은 것을 쓴다
    const sameAll = this._targetStyles().filter((t) => styleType(t) === type && nameKey(styleName(t)) === nameKey(name));
    for (const t of sameAll.slice(1)) if (!(await this._differs(s, t))) { this.styleMap.set(srcId, wa(t, 'styleId')); return wa(t, 'styleId'); }
    // 그 같은 이름 스타일이 이 예시에서 들인 것이면(예시 자체의 같은 이름 스타일) 이름을 바꾸지 않고 같은 이름으로 하나 더 들인다
    const fromExample = same && (this.importedIds.has(wa(same, 'styleId')) || await this._isSourceTwin(same, type, name));
    if (same && ['1', 'true', 'on'].includes(wa(same, 'default'))) {
      this.styleMap.set(srcId, wa(same, 'styleId')); this.kept.push({ name, first: true });
      return wa(same, 'styleId');
    }
    // 들인다 — 같은 이름이면 대상 것을 「이름_이전」으로
    const taken = new Set(this._targetStyles().map(styleName));
    if (same && !fromExample) {
      let as = `${name}_이전`; for (let i = 2; taken.has(as); i++) as = `${name}_이전(${i})`;
      setWa(kid(same, 'name') || putOrdered(same, wEl(this.tStyles, 'name'), 'style'), 'val', as);
      this.renamed.push({ name, as, id: wa(same, 'styleId') });
    }
    const ids = new Set(this._targetStyles().map((t) => wa(t, 'styleId')));
    let id = srcId; for (let k = 2; ids.has(id); k++) id = `${srcId}${k}`;
    this.styleMap.set(srcId, id); this.importedIds.add(id);
    const copy = this.tStyles.importNode(s, true);
    setWa(copy, 'styleId', id);
    copy.removeAttributeNS(W_NS, 'default');
    for (const n of kids(copy, 'rsid')) remove(n);
    this._fixStyleContent(copy);
    this.tStyles.documentElement.appendChild(copy);
    touch(this.target, this.tStylesPath);
    if (!same || fromExample) this.added.push(name);
    // 사슬 — 부모·다음·짝 스타일
    for (const ref of ['basedOn', 'next', 'link']) {
      const r = kid(copy, ref);
      if (!r) continue;
      const v = wa(r, 'val');
      const mapped = await this.style(v);
      if (mapped) setWa(r, 'val', mapped); else remove(r);
    }
    // 부모가 대상에 원래 있던 (다른 값) 스타일로 이어지거나 문서 기본값이 다르면 — 예시 사슬의 값을 채워 모양을 지킨다
    if (type === 'paragraph' || type === 'character') {
      const parentId = wa(kid(s, 'basedOn'), 'val');
      let needs = this.defaultsDiff;
      if (!needs && parentId) { const mapped = this.styleMap.get(parentId); if (mapped && !this.importedIds.has(mapped)) needs = await this._chainDiffers(parentId); }
      if (needs) this._flatten(copy, s);
    }
    // 스타일 안 번호
    for (const np of wAll(copy, 'numId')) { const v = wa(np, 'val'); if (v && v !== '0') setWa(np, 'val', await this.num(v)); }
    return id;
  }
  /** 대상 스타일 t 가 예시의 같은 이름 스타일(예시에 같은 이름이 둘 이상일 때) 하나와 값이 같은가 — 앞서 이 예시에서 들인 것 */
  async _isSourceTwin(t, type, name) {
    const twins = wAll(this.sStyles, 'style').filter((x) => styleType(x) === type && nameKey(styleName(x)) === nameKey(name));
    if (twins.length < 2) return false;
    for (const x of twins) if (!(await this._differs(x, t))) return true;
    return false;
  }
  async _differs(s, t) {
    const parts = (x) => ['pPr', 'rPr', 'tblPr', 'trPr', 'tcPr'].map((n) => canon(kid(x, n))).join('|') + kids(x, 'tblStylePr').map(canon).join('');
    if (parts(s) !== parts(t)) return true;
    const pn = (x, sheet) => { const b = wa(kid(x, 'basedOn'), 'val'); const p = b && wAll(sheet, 'style').find((y) => wa(y, 'styleId') === b); return p ? nameKey(styleName(p)) : ''; };
    if (pn(s, this.sStyles) !== pn(t, this.tStyles)) return true;
    return this.defaultsDiff && !kid(s, 'basedOn');
  }
  async _chainDiffers(parentId) {
    const s = this._sourceStyle(parentId); const t = this._targetStyles().find((x) => wa(x, 'styleId') === this.styleMap.get(parentId));
    if (!s || !t) return true;
    return this._differs(s, t);
  }
  /** 예시 사슬(부모들 + 문서 기본값)의 값을 copy 에 채운다 */
  _flatten(copy, s) {
    const chain = []; const seen = new Set();
    for (let b = wa(kid(s, 'basedOn'), 'val'); b && !seen.has(b); ) { seen.add(b); const p = this._sourceStyle(b); if (!p) break; chain.push(p); b = wa(kid(p, 'basedOn'), 'val'); }
    const dd = all(this.sStyles, 'docDefaults')[0];
    for (const [name, kind] of [['pPr', 'pPr'], ['rPr', 'rPr']]) {
      let dst = kid(copy, name);
      const bases = [...chain.map((p) => kid(p, name)), dd && kid(kid(dd, name === 'pPr' ? 'pPrDefault' : 'rPrDefault'), name)].filter(Boolean);
      if (!bases.length) continue;
      if (!dst) { dst = wEl(this.tStyles, name); putOrdered(copy, dst, 'style'); }
      for (const b of bases) { const c = this.tStyles.importNode(b, true); this._fixStyleContent(c); fillMissing(dst, c, kind); }
      if (!kids(dst).length) remove(dst);
    }
  }
  /** 예시 번호(numId) → 대상 번호(새로 만든다 — 같은 예시 번호는 한 번만) */
  async num(srcNumId) {
    if (!srcNumId || srcNumId === '0') return srcNumId;
    await this.init();
    if (this.numMap.has(srcNumId)) return this.numMap.get(srcNumId);
    const sd = this.sp.numbering && await domOf(this.source, this.sp.numbering);
    const num = sd && wAll(sd, 'num').find((n) => wa(n, 'numId') === srcNumId);
    if (!num) { this.numMap.set(srcNumId, '0'); return '0'; }
    const absId = wa(kid(num, 'abstractNumId'), 'val');
    let abs = wAll(sd, 'abstractNum').find((a) => wa(a, 'abstractNumId') === absId);
    // numStyleLink — 번호 스타일이 가리키는 실제 정의
    const link = abs && wa(kid(abs, 'numStyleLink'), 'val');
    if (link) {
      const st = this._sourceStyle(link); const inner = st && wa(all(st, 'numId')[0], 'val');
      const n2 = inner && wAll(sd, 'num').find((n) => wa(n, 'numId') === inner);
      const a2 = n2 && wAll(sd, 'abstractNum').find((a) => wa(a, 'abstractNumId') === wa(kid(n2, 'abstractNumId'), 'val'));
      if (a2) abs = a2;
    }
    if (!abs) { this.numMap.set(srcNumId, '0'); return '0'; }
    const tPath = await ensureMainPart(this.target, 'numbering');
    const td = await domOf(this.target, tPath);
    const root = td.documentElement;
    const tNums = wAll(td, 'num'), tAbs = wAll(td, 'abstractNum');
    const newNum = String(Math.max(0, ...tNums.map((n) => Number(wa(n, 'numId')) || 0)) + 1);
    this.numMap.set(srcNumId, newNum);
    let newAbs = this.absMap.get(wa(abs, 'abstractNumId'));
    if (!newAbs) {
      newAbs = String(Math.max(-1, ...tAbs.map((a) => Number(wa(a, 'abstractNumId')) || 0)) + 1);
      this.absMap.set(wa(abs, 'abstractNumId'), newAbs);
      const copy = td.importNode(abs, true);
      setWa(copy, 'abstractNumId', newAbs);
      for (const n of kids(copy)) if (['nsid', 'tmpl', 'numStyleLink', 'styleLink'].includes(n.localName)) remove(n);
      copy.insertBefore(wEl(td, 'nsid', { val: nsid() }), copy.firstChild);
      for (const lvl of kids(copy, 'lvl')) {
        const pb = kid(lvl, 'lvlPicBulletId'); if (pb) { remove(pb); this.notes.push('그림 글머리표는 보통 글머리표로 옮겼다'); }
        const ps = kid(lvl, 'pStyle'); if (ps) setWa(ps, 'val', await this.style(wa(ps, 'val')));
        if (this.themeDiff) resolveThemeFonts(lvl, this.sourceFonts);
      }
      const firstNum = kids(root, 'num')[0] || kids(root, 'numIdMacAtCleanup')[0];
      if (firstNum) root.insertBefore(copy, firstNum); else root.appendChild(copy);
    }
    const n = wEl(td, 'num', { numId: newNum });
    n.appendChild(wEl(td, 'abstractNumId', { val: newAbs }));
    for (const o of kids(num, 'lvlOverride')) n.appendChild(td.importNode(o, true));
    const cleanup = kids(root, 'numIdMacAtCleanup')[0];
    if (cleanup) root.insertBefore(n, cleanup); else root.appendChild(n);
    touch(this.target, tPath);
    return newNum;
  }
  /** 각주·미주 하나를 옮긴다 → 새 id */
  async note(kind, srcId) {
    await this.init();
    const memo = this.noteMap[kind];
    if (memo.has(srcId)) return memo.get(srcId);
    const plural = kind + 's';
    const sPath = this.sp[plural]; const sd = sPath && await domOf(this.source, sPath);
    const src = sd && wAll(sd, kind).find((n) => wa(n, 'id') === srcId);
    if (!src) { memo.set(srcId, null); return null; }
    let tPath = (await mainParts(this.target))[plural];
    if (!tPath) {
      tPath = await ensureMainPart(this.target, plural);
      const td0 = await domOf(this.target, tPath);
      for (const sep of wAll(sd, kind).filter((n) => wa(n, 'type') && wa(n, 'type') !== 'normal')) td0.documentElement.appendChild(td0.importNode(sep, true));
    }
    const td = await domOf(this.target, tPath);
    const id = String(Math.max(0, ...wAll(td, kind).map((n) => Number(wa(n, 'id')) || 0)) + 1);
    memo.set(srcId, id);
    const copy = td.importNode(src, true);
    setWa(copy, 'id', id);
    await this.prepare([copy], { srcPart: sPath, dstPart: tPath, ids: await idState(this.target, td) });
    td.documentElement.appendChild(copy);
    touch(this.target, tPath);
    return id;
  }
  /**
   * 옮길 노드들(예시에서 가져온 사본 — 대상 문서의 DOM 에 import 된 것)을 대상에 맞게 고친다:
   * 변경 추적 받아들이기 · 메모 빼기 · 스타일·번호·관계·각주 다시 잇기 · 책갈피·그림 id 새로 · 테마 글꼴
   */
  async prepare(nodes, { srcPart, dstPart, ids, keepSections = false } = {}) {
    await this.init();
    for (const root of nodes) {
      acceptRevisions(root);
      stripComments(root);
      for (const el of [root, ...all(root, '*')]) {
        for (const a of Array.from(el.attributes || [])) if ((a.localName === 'paraId' || a.localName === 'textId') && /word\/2010\/wordml/.test(a.namespaceURI || '')) el.removeAttributeNode(a);
      }
      if (!keepSections) for (const sp of wAll(root, 'sectPr')) if (sp.parentNode?.localName === 'pPr') remove(sp);
      for (const id of wAll(root, 'id')) if (id.parentNode?.localName === 'sdtPr') remove(id);
      for (const n of wAll(root, 'pStyle').concat(wAll(root, 'rStyle'), wAll(root, 'tblStyle'))) { const v = wa(n, 'val'); if (v) setWa(n, 'val', await this.style(v)); }
      for (const n of wAll(root, 'numId')) { const v = wa(n, 'val'); if (v && v !== '0') setWa(n, 'val', await this.num(v)); }
      for (const kind of ['footnote', 'endnote']) {
        for (const ref of wAll(root, kind + 'Reference')) { const id = await this.note(kind, wa(ref, 'id')); if (id) setWa(ref, 'id', id); else remove(ref.parentNode?.localName === 'r' && kids(ref.parentNode).filter((k) => k.localName !== 'rPr').length === 1 ? ref.parentNode : ref); }
      }
      if (this.themeDiff) resolveThemeFonts(root, this.sourceFonts);
      // 관계(그림·차트·하이퍼링크·머리말 …)
      for (const el of [root, ...all(root, '*')]) {
        for (const a of Array.from(el.attributes || [])) {
          if (a.namespaceURI !== R_NS) continue;
          const id = await this.copier.rel(srcPart, a.value, dstPart);
          if (id) a.value = id; else el.removeAttributeNode(a);
        }
      }
      // 책갈피 — id 새로, 이름 겹치면 바꿈, _GoBack 은 뺀다
      if (ids) {
        const bmap = new Map();
        for (const b of wAll(root, 'bookmarkStart')) {
          const name = wa(b, 'name');
          if (name === '_GoBack') { bmap.set(wa(b, 'id'), null); remove(b); continue; }
          const nid = String(++ids.bookmark); bmap.set(wa(b, 'id'), nid); setWa(b, 'id', nid);
          let nn = name; for (let k = 2; ids.names.has(nn); k++) nn = `${name}_${k}`;
          ids.names.add(nn); if (nn !== name) setWa(b, 'name', nn);
        }
        for (const b of wAll(root, 'bookmarkEnd')) { const v = bmap.get(wa(b, 'id')); if (v === null) remove(b); else if (v) setWa(b, 'id', v); }
        for (const d of all(root, 'docPr')) d.setAttribute('id', String(++ids.drawing));
      }
    }
  }
  /** 받은 알림 줄 */
  report() {
    const out = [];
    if (this.renamed.length) out.push(`같은 이름 다른 값 스타일 ${this.renamed.length}개는 문서의 것을 「…_이전」으로 남기고 예시 것을 들였다(${this.renamed.slice(0, 6).map((r) => `${r.name} → ${r.as}`).join(', ')})`);
    const kept = [...new Set(this.kept.map((k) => k.name))];
    if (kept.length) out.push(`문서 기본 스타일(${kept.join(', ')})은 그대로 두었다 — 예시와 값이 다르다`);
    return [...out, ...new Set(this.notes)];
  }
}
/** 대상 문서의 책갈피·그림 id 상태(새 id 를 이어 매긴다) */
export async function idState(pkg, extraDom = null) {
  const xml = extraDom ? serializeXml(extraDom) : '';
  const doc = (pkg.doms.has(pkg.main) ? serializeXml(pkg.doms.get(pkg.main)) : (pkg.texts.get(pkg.main) ?? '')) + xml;
  const max = (re) => { let m = 0; for (const x of doc.matchAll(re)) m = Math.max(m, Number(x[1]) || 0); return m; };
  return {
    bookmark: max(/<w:bookmark(?:Start|End)\b[^>]*?\bw:id="(\d+)"/g) + 100,
    drawing: max(/<wp:docPr\b[^>]*?\bid="(\d+)"/g) + 100,
    names: new Set([...doc.matchAll(/<w:bookmarkStart\b[^>]*?\bw:name="([^"]*)"/g)].map((m) => m[1])),
  };
}
/** 변경 추적 받아들이기(지운 글·옮긴 원래 자리는 빼고, 넣은 글은 그대로) */
export function acceptRevisions(root) {
  const W = (n) => n.namespaceURI === W_NS;
  for (const el of [...all(root, '*')]) {
    if (!el.parentNode || !W(el)) continue;
    const ln = el.localName, parent = el.parentNode.localName;
    if (/Change$/.test(ln) && ln !== 'cellChange') { remove(el); continue; }
    if (/^(moveFromRange|moveToRange|customXml(?:Ins|Del|MoveFrom|MoveTo)Range)(Start|End)$/.test(ln)) { remove(el); continue; }
    if (ln === 'del' || ln === 'moveFrom') {
      if (parent === 'trPr') { const tr = el.parentNode.parentNode; remove(tr); continue; }
      if (parent === 'rPr' || parent === 'tcPr' || parent === 'cellDel') { remove(el); continue; }
      remove(el); continue;
    }
    if (ln === 'ins' || ln === 'moveTo') { if (parent === 'rPr' || parent === 'trPr' || parent === 'tcPr') remove(el); else unwrap(el); continue; }
    if (ln === 'cellIns' || ln === 'cellDel' || ln === 'cellMerge') remove(el);
  }
}
export function stripComments(root) {
  for (const el of [...all(root, '*')]) {
    if (el.namespaceURI !== W_NS || !el.parentNode) continue;
    if (el.localName === 'commentRangeStart' || el.localName === 'commentRangeEnd') remove(el);
    else if (el.localName === 'commentReference') { const r = el.parentNode; if (r.localName === 'r' && kids(r).filter((k) => k.localName !== 'rPr').length === 1) remove(r); else remove(el); }
  }
}
export { fillMissing, styleName, styleType, nameKey, parseXml };
