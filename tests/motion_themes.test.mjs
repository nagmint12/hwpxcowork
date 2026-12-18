import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { startServer, root } from './helpers/server.mjs';
import { discoverThemes } from '../server/motion-themes.js';
import { validManifest, installed, INTENTS, OUTCOMES, MODES, SCOPES, PHASES, STRENGTHS, DEFAULT_THEME, DEFAULT_OPTIONS, OBJECT_STYLES, SPEED_MIN, SPEED_MAX, normalizeOptions, validOptions, sceneOf, classify } from '../web/motion-themes/contract.js';
import { sanitizeSvgText, mergeCollinearLines, buildChartSvgFromSpec, prefetchObjectSvg, prepareObjectDrawStage } from '../web/motion-themes/object-draw.js';
import { toPageSpaceRects, fromPageSpaceRects, orderByDistance, PRE_VEIL_CSS } from '../web/motion-themes/pre-veil.js';
import { answerFor } from '../server/tutorial-advanced.js';
import { TUTORIAL_MODULES } from '../web/tutorial-definition.js';
import { graphemes, matchGlyphs, prepareTextTransition, sameVisualLine, textFocus, typingFromFinal, typingTimes } from '../web/motion-themes/text-transition.js';
import { decorate } from '../web/motion-themes/runtime.js';
import { FRAME_CSS, playThemeFinish } from '../web/motion-themes/basic/theme.js';
import { play, travelMs } from '../web/motion-themes/geometry.js';
import { editorGlyphs } from '../web/motion-themes/editor-text.js';
import { manualZoom, restoreManualZoom } from '../web/motion-themes/editor-viewport.js';
import { createAppliedObserver } from '../web/motion-themes/observed.js';
import { observeEditorToc } from '../web/motion-themes/editor-toc.js';

test('자동 반영이 먼저 끝나도 바뀌지 않은 글자는 원래 보이는 자리에 두고 새 글자만 입력한다', () => {
  const glyphs = graphemes('가🦋나가').map((text,i) => ({text,x:i*10,y:12,w:10,h:12}));
  const change = typingFromFinal('가나가',glyphs);
  assert.deepEqual(glyphs.filter((_,j) => !change.matches.byNew.has(j)).map(g => g.text), ['🦋']);
  for (const [j,i] of change.matches.byNew) assert.equal(change.before[i],glyphs[j]);
  assert.equal(change.morph,false);
  assert.deepEqual(change.matches.removed,[]);
});

test('편집기 차례 명령은 선택한 필드 또는 모든 필드를 한 번 보여 주고 다른 편집과 되돌리기는 건너뛴다', () => {
  let notify, top = {}, redo = false;
  const fields = [{sec:0,start:2,end:5}, {sec:1,start:4,end:12}];
  const history = {peekUndoTop:() => top, canRedo:() => redo};
  const input = { history, getCursorPosition:() => ({sectionIndex:1,paragraphIndex:6}) };
  const services = { getInputHandler:() => input, wasm:{listTablesOfContents:() => fields},
    eventBus:{on(type, fn) { assert.equal(type,'document-mutated'); notify=fn; return () => { notify=null; }; }} };
  const shown = [];
  const unsubscribe = observeEditorToc(services, rows => shown.push(rows));
  top = {type:'insertText'}; notify('input-handler-edit');
  const first = top = {type:'snapshot:updateTableOfContents'}; notify('input-handler-edit'); notify('input-handler-edit');
  top = {type:'snapshot:updateAllTablesOfContents'}; notify('input-handler-edit');
  top = first; redo = true; notify('input-handler-edit');
  assert.deepEqual(shown, [[fields[1]], fields]);
  unsubscribe(); assert.equal(notify,null);
});

test('새로 확정된 서버 반영만 재생하고 초기·재접속 이력, 중복 알림, 직접 누른 반영과 실패 건을 뺀다', () => {
  const observer = createAppliedObserver();
  const row = (pid, status, appliedVersion) => ({ pid, status, appliedVersion });
  const prior = row(1, 'applied', 2), pending = row(2, 'pending'), auto = row(2, 'applied', 3);
  const local = row(3, 'applied', 3), other = row(4, 'applied', 3);
  assert.deepEqual(observer.read([prior, pending]), []);
  const endOne = observer.deciding([3]), endTwo = observer.deciding([3, 5]);
  endOne();
  assert.deepEqual(observer.read([prior, auto, local, other, row(6, 'rejected')]), [auto, other]);
  endTwo();
  assert.deepEqual(observer.read([prior, auto, local, other]), []);
  assert.deepEqual(observer.read([prior, row(2,'undone'), local, other]), []);
  const reapplied = row(2, 'applied', 7);
  assert.deepEqual(observer.read([prior, reapplied, local, other]), [reapplied]);
  observer.reset();
  assert.deepEqual(observer.read([prior, reapplied, local, other, row(7,'applied',8)]), []);
});

test('모핑은 한글·이모지 묶음과 중복 글자의 각 출현을 한 번씩만 이어 준다', () => {
  const letters = str => graphemes(str).map(text => ({text}));
  assert.deepEqual(graphemes('한👩🏽‍💻e\u0301'), ['한','👩🏽‍💻','e\u0301']);
  const before = letters('앞라마바사👩🏽‍💻바끝'), after = letters('앞바가마👩🏽‍💻바끝');
  const { byNew, removed } = matchGlyphs(before,after);
  assert.equal(byNew.get(0),0); assert.equal(byNew.get(after.length-1),before.length-1);
  assert.equal(new Set(byNew.values()).size,byNew.size);
  for (const [j,i] of byNew) assert.equal(after[j].text,before[i].text);
  assert.deepEqual(after.filter((_,j) => !byNew.has(j)),letters('가'));
  assert.deepEqual(removed,letters('라사'));
  const long = '가나'.repeat(1100);
  assert.equal(matchGlyphs(letters(long+'끝'),letters('끝'+long)).byNew.size,2201);
});

test('실제 줄과 글자 폭을 배율대로 읽고 반복되는 구절은 선택 위치에서 찾는다', () => {
  const run = {text:'가나 가나', charX:[0,10,20,24,34,44], fontSize:10};
  for (const zoom of [.5,1,2]) {
    const layout=[{run, x:8, y:10, w:44*zoom, h:12*zoom, zoom}];
    const area=[{x:8+24*zoom, y:10, w:20*zoom, h:12*zoom}];
    const found=editorGlyphs(layout,area,'가나');
    assert.deepEqual(found.map(g => [g.text,g.x,g.w]),[['가',8+24*zoom,10*zoom],['나',8+34*zoom,10*zoom]]);
    assert.equal(editorGlyphs(layout,area,'존재하지 않는 글'),null);
  }
});

test('문서 재열기는 이전 수치 배율을 새 뷰포트에 복원하고 폭·쪽 맞춤은 편집기에 맡긴다', () => {
  let command, view;
  const frame={contentWindow:{rhwpStudio:{automation:{
    registerCommand(c) { command=c; }, execute() { command.execute({getViewportManager:()=>view}); }, unregisterCommand() { command=null; },
  }}}};
  const viewport=(value,mode)=>({getZoom:()=>value,getZoomFitMode:()=>mode,setZoom(z) { value=z; mode='none'; }});
  for (const zoom of [.5,1,2]) {
    view=viewport(zoom,'none');
    const saved=manualZoom(frame);
    view=viewport(.467,'fitWidth');
    restoreManualZoom(frame,saved);
    assert.equal(view.getZoom(),zoom); assert.equal(view.getZoomFitMode(),'none');
  }
  for (const mode of ['fitWidth','fitPage']) {
    view=viewport(.467,mode);
    const saved=manualZoom(frame);
    view=viewport(.62,mode);
    restoreManualZoom(frame,saved);
    assert.equal(view.getZoom(),.62); assert.equal(view.getZoomFitMode(),mode);
  }
});

test('포인터는 화면 거리와 동작에 맞춰 이동하고 타이핑은 줄바꿈과 재생 속도를 따른다', () => {
  const from={x:0,y:0};
  for (const view of [{innerWidth:390,innerHeight:844},{innerWidth:1440,innerHeight:960}]) {
    for (const kind of ['flight','drag','sweep']) {
      assert.ok(travelMs(from,{x:150,y:80},kind,view)<travelMs(from,{x:320,y:300},kind,view));
    }
    assert.ok(travelMs(from,{x:320,y:300},'drag',view)>travelMs(from,{x:320,y:300},'flight',view));
  }
  const text=[{text:'가',y:0,h:12},{text:'나',y:18,h:12}];
  const wrapped=typingTimes(text);
  assert.ok(wrapped.starts[1]>typingTimes(text.map(g=>({...g,y:0}))).starts[1]);
  assert.equal(typingTimes(text,2).duration,wrapped.duration/2);
});

test('합성기가 늦게 시작해도 다음 단계는 포인터가 도착한 위치에서 시작한다', async () => {
  let position = '출발';
  const node = {animate() { return {finished:new Promise(()=>{}),finish() {position='도착';}}; }};
  await play(node,[{opacity:0},{opacity:1}],{duration:1});
  assert.equal(position,'도착');
});

test('긴 삽입은 화면에 보이는 줄 단위로 가리고 실제 글자마다 캐럿을 이동한다', async () => {
  const animations=[];
  const doc={createElement() { return {
    ownerDocument:doc, style:{}, dataset:{}, children:[], classList:{add() {}}, setAttribute() {}, remove() {},
    append(...nodes) { this.children.push(...nodes); },
    animate(keys, options) { animations.push({node:this,keys,options}); return {finished:Promise.resolve()}; },
  }; }};
  const parent=doc.createElement('div'), cursor=doc.createElement('i');
  const after=Array.from({length:900},(_,i)=>({text:'가',x:(i%30)*8,y:Math.floor(i/30)*16,w:8,h:16}));
  const stage=prepareTextTransition(parent,[],after,{typing:true,viewport:{x:0,y:0,w:240,h:64}});
  assert.equal(parent.children[0].children.length,4);
  await stage.reveal(cursor);
  const caret=animations.find(a=>a.node===cursor);
  assert.equal(caret.keys.length,121);
  assert.deepEqual(stage.end,{x:240,y:65}); // 마지막 보이는 줄의 글자 아래 1px
  assert.equal(animations.filter(a=>a.node.dataset.motionGlyph==='add').length,4);
  const before=after.map(g=>({...g}));
  after[835]={...after[835],text:'나'};
  const focus=textFocus(before,after,matchGlyphs(before,after));
  assert.deepEqual(focus,{x:200,y:432,w:8,h:16});
});

test('이중 레이어: 테마 덮개는 바뀌는 글자 조각만 덮고 타이핑 캐럿과 같은 시계로 걷힌다(2026-11-30)', async () => {
  const animations=[];
  const doc={createElement() { return {
    ownerDocument:doc, style:{}, dataset:{}, children:[], classList:{add() {}}, setAttribute() {}, remove() { this.removed=true; },
    append(...nodes) { this.children.push(...nodes); },
    animate(keys, options) { animations.push({node:this,keys,options}); return {finished:Promise.resolve()}; },
  }; }};
  const parent=doc.createElement('div'), cursor=doc.createElement('i');
  // 두 줄: 첫 줄 앞 두 글자는 그대로, 뒤 세 글자 + 둘째 줄 네 글자는 새로 친다
  const line=(t,y,x0=0)=>Array.from(t).map((text,i)=>({text,x:x0+i*10,y,w:10,h:16}));
  const before=line('가나',0);
  const after=[...line('가나다라마',0),...line('바사아자',20)];
  const stage=prepareTextTransition(parent,before,after,{typing:true});
  assert.equal(stage.spans.length,2,'시각 줄마다 한 조각');
  const [a,b]=stage.spans;
  assert.deepEqual([a.x,a.y,a.w,a.h],[20,0,30,16],'첫 조각 = 새로 친 세 글자 자리(그대로인 앞 두 글자는 덮지 않는다)');
  assert.deepEqual([b.x,b.y,b.w,b.h],[0,20,40,16]);
  const timing=typingTimes(after.slice(2));
  assert.ok(Math.abs(b.delayMs-a.delayMs-timing.starts[3])<1e-6,'둘째 줄 덮개는 그 줄 첫 글자가 나타날 때 걷히기 시작');
  assert.ok(a.steps.every((s,i,xs)=>!i||(s.offset>xs[i-1].offset&&s.pct>=xs[i-1].pct)),'앞머리는 글자 차례로만 나아간다');
  assert.ok(Math.abs(a.steps.at(-1).pct-100)<1e-6 && a.steps[0].pct>0 && a.steps[0].pct<=100/3+1e-6,'글자 오른쪽 끝까지 걷힌다');
  // reveal 은 같은 틱에 덮개 걷기를 시작한다
  let peeled=0;
  const done=stage.reveal(cursor,()=>{ peeled++; return Promise.resolve(); });
  assert.equal(peeled,1);
  await done;
  // 모핑만: 바뀐 글자 조각을 glide 동안 왼쪽부터 걷는다
  const p2=doc.createElement('div');
  const morph=prepareTextTransition(p2,line('가나다',0),line('다가나',0),{morph:true});
  assert.ok(morph.spans.length>=1 && morph.spans.every(s=>!s.typing && s.durMs>=280));
});

test('설치된 여덟 스튜디오 테마의 장면표와 누락 검출', () => {
  const packs = discoverThemes();
  assert.deepEqual(packs.map(p => p.id).sort(), ['basic', 'flow', 'ink', 'kinetic', 'marker', 'prism', 'silk', 'zen']);
  for (const m of packs) {
    assert.equal(m.painting.order, installed.find(t => t.id === m.id).order);
    for (const key of ['text', 'draftInsert', 'order']) {
      const bad = structuredClone(m); delete bad.painting[key]; assert.equal(validManifest(bad, m.id), false);
    }
    let n = 0;
    for (const a of INTENTS) for (const o of OUTCOMES) for (const v of MODES) for (const scale of SCOPES) for (const ph of PHASES) for (const str of STRENGTHS) {
      assert.ok(sceneOf(m, a, o, v, scale, ph, str).every(x => typeof x === 'string' && x.length)); n++;
    }
    assert.equal(n, 324);
    for (const [axis, keys] of [['mode', MODES], ['scope', SCOPES], ['phase', PHASES]]) for (const key of keys) {
      const bad = structuredClone(m); delete bad.scenes[axis][key]; assert.equal(validManifest(bad, m.id), false);
    }
    for (const a of INTENTS) for (const o of OUTCOMES) {
      const bad = structuredClone(m); delete bad.scenes.actions[a][o]; assert.equal(validManifest(bad, m.id), false);
    }
    for (const k of STRENGTHS) { const bad = structuredClone(m); delete bad.strengths[k]; assert.equal(validManifest(bad, m.id), false); }
  }
});
test('타이핑과 모핑은 독립적으로 재생하고 밑줄은 줄바꿈 뒤 새 글자의 폭과 아래쪽을 따른다', async () => {
  const before = [{text:'가',x:8,y:0,w:8,h:12},{text:'끝',x:16,y:0,w:8,h:12}];
  const after = [{text:'새',x:0,y:0,w:8,h:12},{text:'끝',x:8,y:0,w:8,h:12},{text:'말',x:0,y:18,w:12,h:16}];
  for (const morph of [false,true]) for (const typing of [false,true]) {
    const seen=[];
    const doc={createElement() { return {
      ownerDocument:doc, dataset:{}, style:{}, children:[], append(...nodes) {this.children.push(...nodes);},
      remove() {}, setAttribute() {}, animate(keys) {seen.push({node:this,keys}); return {finished:Promise.resolve()};},
    }; }};
    const parent=doc.createElement(); parent.dataset.fxTheme='prism';
    const stage=prepareTextTransition(parent,before,after,{morph,typing});
    if (!morph && !typing) {assert.equal(stage,null);continue;}
    const glyphs=parent.children[0].children.map(n=>n.dataset.motionGlyph);
    assert.equal(glyphs.includes('move'),morph); assert.equal(glyphs.includes('remove'),morph);
    await stage.reveal(null); // 포인터를 숨겨도 입력과 밑줄은 작동한다.
    const underline=seen.find(a=>a.node.className==='cfx-writing-underline');
    assert.equal(!!underline,typing);
    if (typing) assert.deepEqual(underline.keys.slice(0,2).map(k=>[k.width,k.transform,k.easing]),[
      ['8px','translate3d(0.0px,13.0px,0)','steps(1,end)'], ['12px','translate3d(0.0px,35.0px,0)','steps(1,end)'],
    ]);
  }
});
test('글씨 크기가 섞인 한 줄은 같은 시각 줄로 묶여 밑줄이 한 직선으로 정렬되고 줄바꿈 쉼이 끼지 않는다', async () => {
  const mixed = [
    { text:'작', x:0, y:14, w:10, h:12 },
    { text:'큰', x:10, y:0, w:24, h:28 },
    { text:'글', x:34, y:14, w:10, h:12 },
  ];
  assert.equal(sameVisualLine(mixed[0], mixed[1]), true);
  assert.equal(sameVisualLine(mixed[1], mixed[2]), true);
  const uniform = mixed.map((g, i) => ({ ...g, y: 0, h: 12, x: i * 10, w: 10 }));
  assert.equal(typingTimes(mixed).duration, typingTimes(uniform).duration);
  const seen = [];
  const doc = { createElement() { return {
    ownerDocument:doc, dataset:{}, style:{}, children:[], append(...nodes) { this.children.push(...nodes); },
    remove() {}, setAttribute() {}, animate(keys) { seen.push({ node:this, keys }); return { finished:Promise.resolve() }; },
  }; } };
  const parent = doc.createElement(); parent.dataset.fxTheme = 'marker';
  const stage = prepareTextTransition(parent, [], mixed, { typing:true, morph:false });
  await stage.reveal(null);
  const underline = seen.find(a => a.node.className === 'cfx-writing-underline');
  assert.ok(underline, '형광펜 마커 테마에서도 타이핑 밑줄이 그려져야 한다');
  assert.deepEqual(underline.keys.slice(0, 3).map(k => k.transform), [
    'translate3d(0.0px,29.0px,0)',
    'translate3d(10.0px,29.0px,0)',
    'translate3d(34.0px,29.0px,0)',
  ]);
  const focus = textFocus([], mixed, matchGlyphs([], mixed));
  assert.deepEqual(focus, { x:0, y:0, w:44, h:28 });
});
test('기본 테마 RGB·정중앙 16px ✓ 에셋·흰 바탕 레터링 + 완료 스파클·키네틱 충격파 계약', () => {
  assert.equal(DEFAULT_THEME, 'basic');   // 2026-11-30 사용자 지시로 기본 테마 = 기본(그 전 flow)
  assert.equal(DEFAULT_OPTIONS.speed, 1.3);
  assert.equal(DEFAULT_OPTIONS.objectStyle, 'flow');
  assert.deepEqual(OBJECT_STYLES, ['flow', 'inplace', 'mask']);
  assert.equal(SPEED_MIN, 0.5);
  assert.equal(SPEED_MAX, 3);
  assert.equal(DEFAULT_OPTIONS.cursorCap, 12);
  assert.equal(DEFAULT_OPTIONS.palette, 'theme');
  assert.equal(DEFAULT_OPTIONS.morph, true);
  assert.equal(DEFAULT_OPTIONS.typing, true);
  // 테마 기본 RGB 반영 확인
  const props = new Map();
  const node = {
    dataset: {},
    style: { setProperty: (k, v) => props.set(k, v), removeProperty: (k) => props.delete(k) },
  };
  decorate(node, { pack: { id: 'flow' }, o2: { st: 'full', opts: { ...DEFAULT_OPTIONS } }, textEffect: true });
  assert.equal(props.get('--cfx-rgb'), '139,92,246');
  assert.equal(node.dataset.fxLettering, '1');
  decorate(node, { pack: { id: 'marker' }, o2: { st: 'full', opts: { ...DEFAULT_OPTIONS } } });
  assert.equal(props.get('--cfx-rgb'), '234,179,8');
  // 정중앙 16px ✓ 에셋 및 흰 바탕 레터링 덮개 숨김 유지 확인
  assert.match(FRAME_CSS, /\.cfx-mk\s*\{[^}]*width:\s*16px;\s*height:\s*16px;[^}]*display:\s*inline-flex;[^}]*align-items:\s*center;[^}]*justify-content:\s*center;[^}]*border:\s*0;/);
  // 2026-11-30 사용자 지시: 레터링(모핑·타이핑) 때도 테마 대기 틀·덮개를 그대로 쓴다(예전 계약 = 밑줄 하나로 줄이고 장식 숨김).
  // 덮개는 글자 가리개(z 3) 위층(z 4)에 놓여야 바탕색 가리개가 덮개에 구멍을 내지 않는다.
  assert.doesNotMatch(FRAME_CSS, /data-fx-lettering="1"/);
  assert.match(FRAME_CSS, /\.cfx-text-stage\s*\{[^}]*z-index:\s*3;/);
  assert.match(FRAME_CSS, /\.cfx-g\s*>\s*\.cfx-wash\.cfx-wash-text\s*\{[^}]*z-index:\s*4;/);
  const prismCss = fs.readFileSync(path.join(root, 'web', 'motion-themes', 'prism', 'theme.css'), 'utf8');
  assert.match(prismCss, /\[data-fx-theme="prism"\]\s*\.cfx-mk\s*\{[^}]*border:\s*0;/);
  const flowCss = fs.readFileSync(path.join(root, 'web', 'motion-themes', 'flow', 'theme.css'), 'utf8');
  const flowMk = flowCss.match(/\[data-fx-theme="flow"\]\s*\.cfx-mk\s*\{([^}]*)\}/);
  assert.ok(flowMk && !/box-shadow/.test(flowMk[1]), '흐르는 빛 ✓는 1차 흰 외곽 링 box-shadow를 유지해야 한다');
  // textStage 활성 상태에서도 키네틱 충격파 링 + 스파클 입자 동작, 젠은 0개
  const makeHost = () => {
    const doc = { createElement() { return { ownerDocument: doc, className: '', style: {}, children: [], remove() {}, animate() { return { finished: Promise.resolve() }; } }; } };
    const g = { ownerDocument: doc, children: [], append(...xs) { this.children.push(...xs); } };
    return g;
  };
  const gk = makeHost();
  playThemeFinish({ pack: { id: 'kinetic' }, textStage: { end: { x: 40, y: 20 } }, o2: { st: 'full', opts: { ...DEFAULT_OPTIONS } }, g: gk, dead: false }, { x: 40, y: 20 });
  assert.equal(gk.children.filter(c => c.className === 'cfx-k-ring').length, 1);
  assert.equal(gk.children.filter(c => c.className === 'cfx-spark').length, 9);
  const gz = makeHost();
  playThemeFinish({ pack: { id: 'zen' }, textStage: { end: { x: 40, y: 20 } }, o2: { st: 'full', opts: { ...DEFAULT_OPTIONS } }, g: gz, dead: false }, { x: 40, y: 20 });
  assert.equal(gz.children.length, 0);
});
test('파일이 없거나 형식이 잘못된 꾸러미는 목록에서 빠진다', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'motion-assets-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const supplied = path.join(root, 'web', 'motion-themes', 'flow'), folder = path.join(dir, 'flow');
  fs.cpSync(supplied, folder, { recursive: true });
  assert.equal(discoverThemes(dir).length, 1);
  fs.unlinkSync(path.join(folder, 'preview.svg')); assert.deepEqual(discoverThemes(dir), []);
  fs.copyFileSync(path.join(supplied, 'preview.svg'), path.join(folder, 'preview.svg'));
  const m = JSON.parse(fs.readFileSync(path.join(folder, 'theme.json')));
  m.module = '../theme.js'; fs.writeFileSync(path.join(folder, 'theme.json'), JSON.stringify(m)); assert.deepEqual(discoverThemes(dir), []);
});
test('생성·교체·편집 분류와 동일한 M1·M2 예시 답', () => {
  for (const [p, kind] of [[{ type: 'figure' }, 'create'], [{ type: 'figure', figure: { replace: { n: 1 } } }, 'replace'], [{ type: 'table_edit' }, 'replace'], [{ type: 'para_move' }, 'edit'], [{ type: 'format' }, 'edit'], [{ type: 'replace', find: '제목', replace: '' }, 'edit']]) assert.equal(classify(p), kind);
  assert.equal(TUTORIAL_MODULES.find(m => m.id === 'motion-themes').ai, 'example');
  for (const [p, expected] of [
    [{ type: 'table_edit', tableEdit: { ops: [{ op: 'table', caption: '새 캡션' }] } }, 'create'],
    [{ type: 'table_edit', tableEdit: { caption: '기존', ops: [{ op: 'table', caption: '새 캡션' }] } }, 'replace'],
    [{ type: 'page_layout', pageLayout: { ops: [{ op: 'figure_edit', caption: '그림 설명' }] } }, 'create'],
    [{ type: 'page_layout', pageLayout: { ops: [{ op: 'restyle' }] } }, 'edit'],
    [{ type: 'replace', find: '본문', replace: '본문', format: { char: { bold: true } } }, 'edit'],
    [{ type: 'toc', toc: { create: true } }, 'create'],
    [{ type: 'toc', toc: { fieldId: '목차' } }, 'replace'],
    [{ type: 'edit_batch', batch: { features: ['note', 'insert'] } }, 'create'],
    [{ type: 'edit_batch', batch: { features: ['replace', 'fill_field'] } }, 'replace'],
    [{ type: 'edit_batch', batch: { features: ['format', 'insert'] } }, 'edit'],
  ]) assert.equal(classify(p), expected);
  // 2026-12-03: 예시 답은 MCP v3 호출(edit 의 op) — 회차마다 넣을 자리(insert.after·replace/format.at)만 다르다
  const rounds = ['M1', 'M2'].map(id => answerFor(root, id));
  assert.notEqual(rounds[0].calls[0].args.ops[0].after, rounds[1].calls[0].args.ops[0].after);
  for (const answer of rounds) for (const call of answer.calls) for (const op of call.args.ops || []) { delete op.after; delete op.at; }
  assert.deepEqual(...rounds);
  assert.deepEqual(answerFor(root, 'M1').calls.map(c => [c.name, ...c.args.ops.map(o => o.op)]), [['edit', 'insert'], ['edit', 'replace'], ['edit', 'format'], ['edit', 'insert']]);
});
test('사용자별 저장·세부 옵션·동시 사용자·재시작·관리자 허용 목록과 판 충돌', async t => {
  const srv = await startServer({ ai: 'mock' }); t.after(() => srv.stop());
  console.log('임시 서버', srv.port);
  const a = srv.api('a'), b = srv.api('b'), admin = srv.api('admin'), anon = srv.api(null);
  assert.equal((await a('/api/me')).features.motionThemes, true);
  const catalog = await anon('/api/motion/themes');
  assert.equal(catalog.themes.length, 8);
  assert.equal(catalog.defaultTheme, 'basic');
  assert.equal((await anon.res('/api/me/motion')).status, 401);
  const put = (api, theme, strength, options) => api('/api/me/motion', { method: 'PUT', body: options !== undefined ? { theme, strength, options } : { theme, strength } });
  assert.deepEqual(await a('/api/me/motion'), { theme: 'basic', strength: 'full', options: { ...DEFAULT_OPTIONS }, saved: false });
  assert.equal((await put(b,'type','full')).theme,'basic');
  assert.equal((await b('/api/me/motion')).options.morph,true);
  assert.equal((await b('/api/me/motion')).options.typing,true);
  assert.equal((await put(b,'zen','full',{typing:false})).options.typing,false);
  const conf = fs.readFileSync(srv.configPath);
  await Promise.all([
    put(a, 'prism', 'full', { speed: 2.65, objectStyle: 'inplace', cursor: 'ring', palette: 'cobalt', particles: false, cursorCap: 6, typing:true, morph:false }),
    put(b, 'ink', 'reduced'),
  ]);
  // 구형 클라이언트처럼 options 생략 시 기존 세부 옵션 유지
  await put(a, 'flow', 'off');
  assert.deepEqual(fs.readFileSync(srv.configPath), conf);
  assert.equal(fs.readdirSync(path.join(srv.dataDir, 'motion')).length, 2);
  await srv.restart({ ai: 'mock' });
  const aAfter = await a('/api/me/motion');
  assert.equal(aAfter.theme, 'flow');
  assert.equal(aAfter.options.typing, true);
  assert.equal(aAfter.options.morph, false);
  assert.equal('demoPointer' in aAfter.options, false);
  assert.equal(aAfter.options.speed, 2.65);
  assert.equal(aAfter.options.objectStyle, 'inplace');
  assert.equal(aAfter.options.cursor, 'ring');
  assert.equal(aAfter.options.palette, 'cobalt');
  assert.equal(aAfter.options.particles, false);
  assert.equal(aAfter.options.cursorCap, 6);
  assert.equal((await b('/api/me/motion')).strength, 'reduced');
  assert.equal((await a.res('/api/me/motion', { method: 'PUT', body: { theme: 'prism', strength: 'full', options: { speed: 3, objectStyle: 'mask' } } })).status, 200);
  assert.equal((await a.res('/api/me/motion', { method: 'PUT', body: { theme: 'prism', strength: 'full', options: { speed: 0.5, objectStyle: 'flow' } } })).status, 200);
  assert.equal((await a.res('/api/me/motion', { method: 'PUT', body: { theme: 'prism', strength: 'full', options: { speed: 3.1 } } })).status, 400);
  assert.equal((await a.res('/api/me/motion', { method: 'PUT', body: { theme: 'prism', strength: 'full', options: { speed: 0.4 } } })).status, 400);
  assert.equal((await a.res('/api/me/motion', { method: 'PUT', body: { theme: 'prism', strength: 'full', options: { objectStyle: 'spotlight' } } })).status, 400);
  assert.equal((await a.res('/api/me/motion', { method: 'PUT', body: { theme: 'prism', strength: 'full', options: { cursor: 'invalid' } } })).status, 400);
  assert.equal((await a.res('/api/me/motion', { method: 'PUT', body: { theme: 'prism', strength: 'full', options: { unknownKey: true } } })).status, 400);
  assert.equal((await a.res('/api/me/motion', { method: 'PUT', body: { theme: 'basic', strength: 'full', options: { demoPointer: true } } })).status, 400);
  const f = await admin('/api/admin/features');
  const patch = (api, revision, motionThemes) => api.res('/api/admin/features', { method: 'PATCH', body: { features: { motionThemes }, revision } });
  assert.equal((await patch(a, f.revision, { defaultTheme: 'type', allowed: ['type'] })).status, 403);
  assert.equal((await patch(admin, f.revision, { defaultTheme: 'basic', allowed: ['type'] })).status, 400);
  assert.equal((await patch(admin, f.revision, { defaultTheme: 'type', allowed: ['type', 'demo'] })).status, 200);
  assert.equal((await patch(admin, f.revision, { defaultTheme: 'basic', allowed: ['basic'] })).status, 409);
  assert.deepEqual((await a('/api/motion/themes')).themes.map(t => t.id), ['basic']);
  const aNorm = await a('/api/me/motion');
    assert.equal(aNorm.theme, 'basic');
    assert.equal(aNorm.strength, 'full');
    assert.equal(aNorm.saved, true);
    assert.equal(aNorm.options.cursor, 'ring');
  assert.equal((await a.res('/api/me/motion', { method: 'PUT', body: { theme: 'zen', strength: 'full' } })).status, 400);
  assert.equal((await a.res('/api/me/motion', { method: 'PUT', body: { theme: 'basic', strength: 'full', options: {demoPointer:1} } })).status, 400);
  assert.equal((await a.res('/api/me/motion', { method: 'PUT', body: { theme: 'demo', strength: 'unknown' } })).status, 400);
  assert.equal((await admin('/api/admin/features')).selfIssue.enabled, f.selfIssue.enabled);
});
test('모션 체험에서 두 편집 방식은 연습자 본인만 전환한다', async t => {
  const srv = await startServer({ ai: 'mock', config: { tutorial: { enabled: true } } }); t.after(() => srv.stop());
  const a = srv.api('a'), b = srv.api('b');
  const intro = await a('/api/tutorial/entry', { method: 'POST', body: {} });
  if (intro.docId) await a('/api/tutorial/' + intro.docId + '/complete', { method: 'POST', body: {} });
  const { docId } = await a('/api/tutorial/start', { method: 'POST', body: { tutorialId: 'motion-themes' } });
  const url = '/api/docs/' + docId + '/settings';
  const patch = (api, body) => api.res(url, { method: 'PATCH', body });
  assert.equal((await patch(a, { editMode: 'review' })).status, 200);
  assert.ok([403, 404].includes((await patch(b, { editMode: 'realtime' })).status));
  assert.equal((await patch(a, { editMode: 'realtime', allowDirectApply: true })).status, 403);
  console.log('연습 문서 권한 시험 포트', srv.port);
});
test('구판 설치의 타자 기본값과 기존 계정 파일을 읽을 때 원본을 보존한다', async t => {
  const srv=await startServer({ai:'mock',config:{motionThemes:{defaultTheme:'type',allowed:['type','ink']}}});
  t.after(()=>srv.stop());
  const api=srv.api('a');
  const initial=await api('/api/me/motion');
  assert.deepEqual([initial.theme,initial.options.morph,initial.options.typing,initial.saved],['basic',true,true,false]);
  const dir=path.join(srv.dataDir,'motion');
  fs.mkdirSync(dir,{recursive:true});
  const user=await api('/api/me');
  const file=path.join(dir,createHash('sha256').update(user.name).digest('hex')+'.json');
  for (const [theme,extra,morph,typing] of [
    ['type',{},true,true], ['morph',{typing:false},true,false],
    ['morph',{morph:false,typing:false},false,false], ['demo',{demoPointer:true},true,true],
  ]) {
    const raw=JSON.stringify({theme,strength:'full',options:{speed:1.25,...extra}});
    fs.writeFileSync(file,raw);
    const saved=await api('/api/me/motion');
    assert.deepEqual([saved.theme,saved.options.morph,saved.options.typing,saved.options.speed],['basic',morph,typing,1.25]);
    assert.equal('demoPointer' in saved.options,false);
    assert.equal(fs.readFileSync(file,'utf8'),raw);
  }
});
test('옛 서버·로그인 전·개인 편집기는 브라우저 설정을 쓴다', async () => {
  const { connectMotion, chooseMotion, motionPrefs } = await import('../web/motion-themes/preferences.js');
  for (const [user, visible] of [[{}, false], [null, true], [{ browserPersonal: true }, true]]) {
    let calls = 0; await connectMotion(user, () => { calls++; throw Error('호출하면 안 됨'); });
    await chooseMotion({ theme: 'basic', strength: 'reduced', options: { speed: 1.25 } });
    assert.equal(calls, 0);
    assert.equal(motionPrefs().visible, visible);
    assert.equal(motionPrefs().strength, 'reduced');
    assert.equal(motionPrefs().options.speed, 1.25);
  }
});

test('타자 테마를 보낸 구판 서버에서도 모핑과 독립 타이핑 선택을 사용할 수 있다', async () => {
  const { connectMotion, chooseMotion, motionPrefs, disconnectMotion } = await import('../web/motion-themes/preferences.js');
  let wire;
  const legacy = async (url,options) => {
    if (options?.method==='PUT') { wire=options.body; return {}; }
    if (url==='/api/motion/themes') return {themes:[{id:'type'},{id:'ink'}]};
    return {theme:'type',strength:'full',options:{speed:1.25},saved:true};
  };
  try {
    await connectMotion({name:'legacy',features:{motionThemes:true}},legacy);
    assert.deepEqual(motionPrefs().themes.map(t=>t.id),['basic','ink']);
    assert.equal(motionPrefs().theme,'basic'); assert.equal(motionPrefs().options.morph,true); assert.equal(motionPrefs().options.typing,true);
    await chooseMotion({theme:'ink',options:{typing:false}});
    assert.equal(wire.theme,'ink'); assert.equal('typing' in wire.options,false);
    assert.equal('morph' in wire.options,false); assert.equal('demoPointer' in wire.options,false);
    assert.equal(motionPrefs().options.typing,false);
  } finally { disconnectMotion(); }
});

test('구판 서버의 모핑·시연 항목을 하나로 묶고 다른 테마에서 고른 스위치를 같은 계정에만 복원한다', async () => {
  const { connectMotion, chooseMotion, motionPrefs, disconnectMotion } = await import('../web/motion-themes/preferences.js');
  const cache = new Map(), previous = Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:key=>cache.get(key) ?? null, setItem:(key,val)=>cache.set(key,val),
  }});
  let wire, remote = {theme:'demo',strength:'full',options:{typing:false},saved:true};
  const oldServer = async (url, req) => {
    if (req?.method === 'PUT') {
      wire=req.body; remote={...wire,saved:true};
      assert.ok(!('demoPointer' in wire.options) && !('morph' in wire.options)); return remote;
    }
    if (url==='/api/motion/themes') return {themes:['basic','morph','demo','flow'].map(id=>({id}))};
    return remote;
  };
  try {
    const me = {name:'첫 사용자',features:{motionThemes:true}};
    await connectMotion(me,oldServer);
    assert.deepEqual(motionPrefs().themes.map(t=>t.id),['basic','flow']);
    assert.deepEqual([motionPrefs().theme,'demoPointer' in motionPrefs().options],['basic',false]);
    assert.equal(await chooseMotion({theme:'flow',options:{morph:true,typing:true}}),true);
    assert.equal(wire.theme,'flow'); assert.equal(wire.options.typing,true);
    await connectMotion(me,oldServer);
    const opts = motionPrefs().options;
    assert.deepEqual([opts.morph,opts.typing],[true,true]);
    remote={theme:'demo',strength:'full',options:{typing:false},saved:true};
    await connectMotion({...me,name:'다른 사용자'},oldServer);
    const other=motionPrefs().options;
    assert.deepEqual([other.morph,other.typing],[true,false]);
  } finally {
    if (previous) Object.defineProperty(globalThis,'localStorage',previous); else delete globalThis.localStorage;
    disconnectMotion();
  }
});

test('개체 드로잉 유틸: SVG 정화·표 선분 병합·차트 SVG·첨부 프리페치·옵션 정규화', async () => {
  assert.equal(normalizeOptions({ speed: 4, objectStyle: 'bad' }).speed, 3);
  assert.equal(normalizeOptions({ speed: 0.1, objectStyle: 'bad' }).speed, 0.5);
  assert.equal(normalizeOptions({ speed: 0.1, objectStyle: 'bad' }).objectStyle, 'flow');
  assert.equal(validOptions({ speed: 3, objectStyle: 'flow' }), true);
  assert.equal(validOptions({ speed: 1.3, objectStyle: 'inplace' }), true);
  assert.equal(validOptions({ speed: 0.5, objectStyle: 'mask' }), true);
  assert.equal(validOptions({ speed: 3.05 }), false);
  assert.equal(validOptions({ objectStyle: 'other' }), false);

  assert.equal(sanitizeSvgText('<!DOCTYPE svg><svg></svg>'), '');
  const safe = sanitizeSvgText('<svg viewBox="0 0 10 10"><script>alert(1)</script><foreignObject>x</foreignObject><rect x="0" y="0" width="5" height="5"/></svg>');
  assert.doesNotMatch(safe, /script|foreignObject/i);
  assert.match(safe, /<rect\b/);

  const merged = mergeCollinearLines([
    { x1: 0, y1: 10, x2: 50, y2: 10, stroke: '#1e3a5f', sw: 1 },
    { x1: 50, y1: 10, x2: 100, y2: 10, stroke: '#1e3a5f', sw: 1 },
    { x1: 0, y1: 10, x2: 0, y2: 40, stroke: '#94a3b8', sw: 1 },
    { x1: 0, y1: 40, x2: 0, y2: 80, stroke: '#94a3b8', sw: 1 },
  ]);
  assert.equal(merged.length, 2);
  assert.deepEqual([merged[0].x1, merged[0].x2], [0, 100]);
  assert.deepEqual([merged[1].y1, merged[1].y2], [10, 80]);

  const barSvg = buildChartSvgFromSpec({ type: 'bar', categories: ['2024', '2025'], series: [{ name: '실적', values: [10, 20] }] });
  assert.match(barSvg, /^<svg\b.*<rect\b.*<\/svg>$/);
  const lineSvg = buildChartSvgFromSpec({ type: 'line', categories: ['A', 'B'], series: [{ name: '추이', values: [3, 7] }] });
  assert.match(lineSvg, /<path\b.*<circle\b/);

  const got = await prefetchObjectSvg({ attachmentText: async ({ aid }) => ({ aid, text: '<svg viewBox="0 0 10 10"></svg>' }) }, { type: 'figure', figure: { svgAid: 'a7' } });
  assert.match(got, /^<svg/);
  assert.equal(prefetchObjectSvg({}, { type: 'figure', figure: { aid: 'a1' } }), null);

  // mask 옵션이면 개체 드로잉 무대를 만들지 않고 기존 덮개 경로로 둔다
  assert.equal(await prepareObjectDrawStage({}, {}, { p: { type: 'figure' }, g: {}, o2: { st: 'full', opts: { objectStyle: 'mask', speed: 1.3 } } }, [{ x: 0, y: 0, w: 100, h: 60 }]), null);
});

test('사전 종이 가리개(Pre-Veil): 엔진 페이지 좌표 배율·폭 불변 투영 및 양방향 거리 정렬', () => {
  assert.match(PRE_VEIL_CSS, /\.cfx-defer-veil\.cfx-veil-add/);
  const makeEng = (zoom, cw) => {
    const pageW = 794 * zoom, pageH = 1122 * zoom, gap = 24 * zoom;
    return {
      zoom, cw, hasPages: true,
      pageAtPoint: (_x, y) => Math.max(0, Math.floor(y / (pageH + gap))),
      pageLeft: (_p, width = cw) => Math.max(0, (width - pageW) / 2),
      pageTop: (p) => p * (pageH + gap),
    };
  };
  const eng100 = makeEng(1.0, 1000);
  const abs = [{ x: eng100.pageLeft(2) + 113.4, y: eng100.pageTop(2) + 240, w: 566.9, h: 150 }];
  const pageRects = toPageSpaceRects(abs, eng100);
  assert.equal(pageRects.length, 1);
  assert.equal(pageRects[0].page, 2);
  assert.ok(Math.abs(pageRects[0].px - 113.4) < 0.01);
  assert.ok(Math.abs(pageRects[0].py - 240) < 0.01);

  // 확대(150%) + 창 폭 변경(1360px) 시 정확한 새 엔진 좌표로 동기 투영
  const eng150 = makeEng(1.5, 1360);
  const projected150 = fromPageSpaceRects(pageRects, eng150);
  assert.ok(Math.abs(projected150[0].x - (eng150.pageLeft(2) + 113.4 * 1.5)) < 0.05);
  assert.ok(Math.abs(projected150[0].y - (eng150.pageTop(2) + 240 * 1.5)) < 0.05);
  assert.ok(Math.abs(projected150[0].w - 566.9 * 1.5) < 0.05);
  assert.ok(Math.abs(projected150[0].h - 150 * 1.5) < 0.05);

  // 축소(70%) + 좁은 창(860px)에서도 오차 0
  const eng70 = makeEng(0.7, 860);
  const projected70 = fromPageSpaceRects(pageRects, eng70);
  assert.ok(Math.abs(projected70[0].x - (eng70.pageLeft(2) + 113.4 * 0.7)) < 0.05);
  assert.ok(Math.abs(projected70[0].y - (eng70.pageTop(2) + 240 * 0.7)) < 0.05);

  // 양방향 대칭 거리 정렬 (위·아래 스크롤 모두 인접 제안 우선 가리기)
  assert.deepEqual(orderByDistance([10, 20, 30, 40, 50], 2), [30, 40, 20, 50, 10]);
  assert.deepEqual(orderByDistance([10, 20, 30, 40], 0), [10, 20, 30, 40]);
});
