// 검토 전용 Studio 입력기. DOM, 그리기, 확인창과 클립보드의 운반만 메모리로 대체한다.
// 본문 이동·선택·입력·조합·복사/붙여넣기·명령 이력은 실제 Studio 소스와 WASM에서 처리한다.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { strict as assert } from 'node:assert';
import { coworkBuildPlugins, patchesForStudio } from '../../studio/build/patches.mjs';
import { digest, hashFile } from './inventory.mjs';

class MemoryElement extends EventTarget {
  constructor(tag = 'div') {
    super();
    Object.assign(this, { tagName: tag.toUpperCase(), style: {}, value: '', dataset: {}, scrollTop: 0,
      scrollLeft: 0, clientWidth: 1280, clientHeight: 900, classList: { add() {}, remove() {}, toggle() {}, contains: () => false } });
  }
  appendChild(el) { el.parentElement = this; return el; }
  append() {}
  remove() {}
  removeChild() {}
  replaceChildren() {}
  hasAttribute() { return false; }
  setAttribute() {}
  removeAttribute() {}
  get ownerDocument() { return globalThis.document; }
  getAttribute() { return null; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  closest() { return null; }
  focus() { document.activeElement = this; }
  blur() { document.activeElement = null; }
  contains(el) { return el === this; }
  getBoundingClientRect() { return { x:0, y:0, top:0, left:0, width:1280, height:900, right:1280, bottom:900 }; }
}
const attachSurface = () => {
  const body = new MemoryElement('body');
  const document = Object.assign(new MemoryElement('html'), { body, documentElement:body, activeElement:null,
    createElement: tag => new MemoryElement(tag), createElementNS: (_,tag) => new MemoryElement(tag),
    getElementById: () => null, hasFocus: () => true });
  const window = Object.assign(new EventTarget(), { document, setTimeout, clearTimeout, navigator,
    matchMedia: () => Object.assign(new EventTarget(), {matches:false}),
    requestAnimationFrame: () => 1, cancelAnimationFrame() {}, devicePixelRatio:1,
    getSelection: () => null, getComputedStyle: () => ({}) });
  document.defaultView=window;
  Object.assign(globalThis, { window, document, HTMLElement: MemoryElement, HTMLTextAreaElement:MemoryElement,
    requestAnimationFrame:window.requestAnimationFrame, cancelAnimationFrame:window.cancelAnimationFrame,
    getComputedStyle:window.getComputedStyle, Element: MemoryElement });
};

export async function loadStudio() {
  const root = process.cwd();
  const pkg = path.resolve('vendor/rhwp/pkg');
  globalThis.measureTextWidth ??= (_font,text) => String(text).length*10;
  const build = JSON.parse(fs.readFileSync('studio/dist/cowork-build.json','utf8'));
  const studio = path.resolve(build.source.replaceAll('\\','/'), 'rhwp-studio');
  const { createServer } = await import(pathToFileURL(path.join(studio, 'node_modules/vite/dist/node/index.js')));
  const patches = patchesForStudio(studio);
  const ids = patches.map(p => p.id);
  assert.deepEqual(ids, build.patches.map(p => p.id), '현재 Studio 빌드 패치의 이름 또는 순서가 달라졌습니다.');
  const plugin = coworkBuildPlugins({ studioSrc: studio, patches })[0];
  const loaded = {};
  const vite = await createServer({
    root: studio, configFile:false, appType:'custom', logLevel:'silent',
    server:{ middlewareMode:true, hmr:false, watch:null },
    resolve:{ alias:{ '@':path.join(studio,'src'), '@wasm':pkg, '@cowork/performance':path.join(root,'studio/performance'),
      '@cowork/web':path.join(root,'web'), '@cowork/engine':path.join(root,'engine') } },
    plugins:[{ name:'review-studio-memory', enforce:'pre', load:plugin.load,
      transform(src, name) {
        const transformed = plugin.transform.call(this,src,name);
        const code = transformed?.code ?? transformed ?? src;
        const file = path.relative(root,name.split('?')[0]).replaceAll('\\','/');
        loaded[file] = digest(code);
        // 확인 응답을 넘기는 접점만 바꾼다. 부호 선택, 재확인 및 삭제는 실제 코드가 처리한다.
        if (file.endsWith('/ui/code-delete-dialog.ts')) {
          return { code: code.replace('export function confirmCodeControlDelete(', 'function showCodeControlDelete(')
            + '\nexport function confirmCodeControlDelete(label:string,remove:()=>void) { (globalThis as any).reviewDialog(label); remove(); }\n', map:null };
        }
        return transformed;
      } }],
  });
  try {
    const { WasmBridge } = await vite.ssrLoadModule('/src/core/wasm-bridge.ts');
    // 붙여넣기에서 Studio가 다시 여는 조각도 같은 WASM 인스턴스를 써야 한다.
    const { HwpDocument, initSync } = await vite.ssrLoadModule('@wasm/rhwp.js');
    initSync({module: fs.readFileSync(path.join(pkg,'rhwp_bg.wasm'))});
    const { InputHandler } = await vite.ssrLoadModule('/src/engine/input-handler.ts');
    const { EventBus } = await vite.ssrLoadModule('/src/core/event-bus.ts');
    attachSurface();
    const info = { studio: path.relative(root, studio), wasm:hashFile(path.join(pkg,'rhwp_bg.wasm')),
      build:hashFile('studio/dist/cowork-build.json'), patches:ids, loaded };
    function open(bytes,show) {
      const doc = new HwpDocument(bytes);
      const w = new WasmBridge();
      w.doc=doc;
      w.setShowControlCodes(show);
      const dialogs = [];
      globalThis.reviewDialog = label => dialogs.push({ label, response:'y' });
      const bus = new EventBus();
      const container = new MemoryElement();
      const scroll = { getPageOffset: () => 0, getScrollContent: () => container, getPageLeft:() => 0 };
      const viewport = { getZoom:() => 1 };
      let ih;
      try {
        ih = new InputHandler(container,w,bus,scroll,viewport);
        Object.assign(ih,{ active:true, updateCaret() {}, updateSelection() {}, updateCaretNoScroll() {},
          updateViewportOverlayPositions() {}, scrollToCursor() {} });
        ih.textarea.focus();
      } catch (e) { doc.free(); throw e; }
      const c = ih.cursor;
      function position(para) {
        c.clearSelection();
        c.moveTo({ sectionIndex:0, paragraphIndex:para, charOffset:0 });
        if (show) c.setCodeGap(0);
      }
      function state() {
        const p=c.getPosition();
        return {para:p.paragraphIndex,off:p.charOffset,gap:c.currentCodeGap()??null,cell:p.cellPath??p.parentParaIndex??null,
          sel:c.hasSelection(), fx:ih.fieldStartExitKey?'s':ih.fieldEndExitKey?'e':''};
      }
      function press(key, shift=false) {
        const event={key, code:key, shiftKey:shift, ctrlKey:false, altKey:false, metaKey:false, isComposing:false,
          target:ih.textarea, preventDefault(){this.defaultPrevented=true;},stopPropagation(){},getModifierState:()=>false};
        ih.onKeyDown(event);
      }
      function input(value, composing=false) {
        ih.textarea.value = value;
        ih.onInput({data:value,inputType:composing?'insertCompositionText':'insertText',isComposing:composing, target:ih.textarea});
      }
      function apply(op,row) {
        if (op==='type') input('Z');
        else if (op==='ime') {
          ih.onCompositionStart();
          assert.ok(ih.isComposing, '조합 시작이 거절됐습니다.');
          input('ㄱ',true);
          input('가',true);
          ih.onCompositionEnd();
          assert.equal(ih.isComposing,false);
          row.composition=['ㄱ','가','확정'];
        } else if (op==='paste') {
          press('ArrowRight',true);
          if (!c.hasSelection()) { row.emptySelection=true; return; }
          const data=new Map();
          const clipboardData={setData:(k,v)=>data.set(k,v), getData:k=>data.get(k)??'', items:[],files:[]};
          const ev={clipboardData,preventDefault(){},stopPropagation(){}};
          ih.onCopy(ev);
          row.formats=Object.fromEntries([...data].map(([k,v])=>[k,v.length]));
          assert.ok(data.size,'복사 직렬화 결과가 없습니다.');
          press('End');
          ih.onPaste(ev);
        } else {
          const key={bs:'Backspace',del:'Delete',enter:'Enter',tab:'Tab'}[op];
          assert.ok(key,'알 수 없는 입력 동작');
          press(key);
        }
      }
      function gaps(para) {
        const n=doc.getLogicalLength(0,para);
        return Array.from({length:n+1},(_,i)=>JSON.parse(doc.getCodeGap(JSON.stringify({sec:0,para,charOffset:i})))
          .codes.map(k=>k.kind||k.label||JSON.stringify(k)));
      }
      function close() {
        try { ih.history.clear(w); } finally { doc.free(); }
      }
      return { doc,w,ih,c,position,state,press,apply,gaps,dialogs,close,output:()=>Buffer.from(doc.exportHwpx()) };
    }
    return { info,open,close:()=>vite.close() };
  } catch (e) { await vite.close();throw e; }
}
