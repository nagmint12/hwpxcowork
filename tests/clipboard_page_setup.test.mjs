import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import JSZip from 'jszip';
import { HwpDocument } from './helpers/rhwp.mjs';
import { readRtfPageSetup, clipboardBodyWidth, inspectClipboardDocument, prepareClipboardDocument, pasteClipboardWithPage } from '../vendor/rhwp/rhwp-studio/src/engine/clipboard-page-setup.ts';

const fixture = name => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const blank = fs.readFileSync(new URL('../server/templates/blank.hwpx', import.meta.url));
const sections = fixture('sections/base.hwpx');

test('Cowork partial copy keeps original paper only for the internal fragment and restores the destination after it', () => {
  const src = new HwpDocument(blank);
  const dst = new HwpDocument(blank);
  try {
    const target = JSON.parse(dst.getPageDef(0));
    const paper = { ...target, width: 59528, marginLeft: 5669, marginRight: 5669,
      marginTop: 4251, marginBottom: 4251, marginHeader: 2834, marginFooter: 2834 };
    src.setPageDef(0, JSON.stringify(paper));
    src.insertText(0, 0, 0, '앞대상영역뒤');
    src.copySelection(0, 0, 1, 0, 5);
    const bytes = src.exportClipboardHwpx();
    assert.deepEqual(inspectClipboardDocument(HwpDocument, bytes).page, paper);
    // 한/글 부분 복사용 조각은 새 구역 기본값을 유지한다.
    const native = inspectClipboardDocument(HwpDocument, src.exportClipboardHwpxHancom());
    assert.notEqual(clipboardBodyWidth(native.page), clipboardBodyWidth(paper));
    assert.equal(native.page.marginLeft, target.marginLeft);
    dst.insertText(0, 0, 0, 'AB');
    const result = JSON.parse(pasteClipboardWithPage(HwpDocument, dst, 0, 0, '[]', 1, bytes, 'source'));
    assert.equal(result.ok, true);
    assert.deepEqual([result.secIdx, result.paraIdx, result.charOffset], [1, 0, 4]);
    assert.equal(JSON.parse(dst.getCursorRect(result.secIdx, result.paraIdx, result.charOffset)).pageIndex, 1);
    const reopened = new HwpDocument(dst.exportHwpx());
    try {
      assert.equal(reopened.getSectionCount(), 3);
      assert.deepEqual([0, 1, 2].map(s => JSON.parse(reopened.getPageDef(s))), [target, paper, target]);
      assert.deepEqual([0, 1, 2].map(s => reopened.getTextRange(s, 0, 0, reopened.getParagraphLength(s, 0))),
        ['A', '대상영역', 'B']);
    } finally { reopened.free(); }
  } finally { src.free(); dst.free(); }
});

test('RTF first-section page settings: twips, landscape, body/header bands, escaped text and nested destinations', () => {
  // Hancom 2022 Copy of the supplied landscape document. Only the page control
  // words are retained here; no private document text is a test fixture.
  const rtf = '{\\rtf1{\\fonttbl{\\f0 \\paperw1;}}\\landscape\\paperw16837\\paperh11906\\margl1701\\margr1701\\margt1984\\margb1700\\headery1134\\footery850\\lndscpsxn\\pgwsxn16837\\pghsxn11906\\marglsxn1701\\margrsxn1701 text \\\\paperw1\\sect\\pgwsxn1}';
  assert.deepEqual(readRtfPageSetup(rtf), {width:59530,height:84185,landscape:true,
    marginLeft:8505,marginRight:8505,marginTop:5670,marginHeader:4250,marginBottom:4250,marginFooter:4250});
  assert.equal(readRtfPageSetup('{\\rtf1 text \\\\paperw1234}'), null);
  assert.equal(readRtfPageSetup('not rtf'), null);
  assert.equal(readRtfPageSetup('{\\rtf1\\paperw11906\\paperh16838}').landscape, false);
});

test('source paper: empty destination adopts saved Hancom two-section definitions', () => {
  const d = new HwpDocument(blank);
  try {
    const r = JSON.parse(pasteClipboardWithPage(HwpDocument,d,0,0,'[]',0,sections,'source'));
    assert.equal(r.ok,true); assert.equal(d.getSectionCount(),2);
    assert.equal(JSON.parse(d.getPageDef(0)).landscape,false);
    assert.equal(JSON.parse(d.getPageDef(1)).landscape,true);
  } finally { d.free(); }
});

test('source paper: insert in the middle preserves preceding/following destination frames and all text', () => {
  const d = new HwpDocument(sections);
  try {
    const beforePage = JSON.parse(d.getPageDef(0));
    const r = JSON.parse(pasteClipboardWithPage(HwpDocument,d,0,0,'[]',1,sections,'source'));
    assert.equal(r.ok,true); assert.equal(d.getSectionCount(),5);
    assert.equal(r.secIdx, 2);
    assert.equal(r.paraIdx, d.getParagraphCount(r.secIdx) - 1);
    assert.equal(r.charOffset, d.getLogicalLength(r.secIdx, r.paraIdx));
    assert.deepEqual(JSON.parse(d.getPageDef(0)),beforePage);
    assert.deepEqual(JSON.parse(d.getPageDef(3)),beforePage);
    assert.equal(JSON.parse(d.getPageDef(2)).landscape,true);
    const texts = Array.from({length:d.getSectionCount()},(_,s)=>Array.from({length:d.getParagraphCount(s)},(_,p)=>d.getTextRange(s,p,0,d.getParagraphLength(s,p))).join('\n'));
    assert.equal(texts[0],'A');
    assert.ok(texts[1].includes('AAAA one')); assert.ok(texts[2].includes('BBBB two'));
    assert.ok(texts[3].startsWith('AAA one')); assert.ok(texts[4].includes('BBBB one'));
  } finally { d.free(); }
});

test('ordinary insertion retains later explicit source section breaks and their landscape paper', () => {
  const d=new HwpDocument(sections);
  try {
    pasteClipboardWithPage(HwpDocument,d,0,0,'[]',1,sections,'destination');
    assert.equal(d.getSectionCount(),3);
    assert.equal(JSON.parse(d.getPageDef(0)).landscape,false);
    assert.equal(JSON.parse(d.getPageDef(1)).landscape,true);
    assert.equal(JSON.parse(d.getPageDef(2)).landscape,true);
  }finally{d.free();}
});

test('fit is an explicit resize; source bytes remain unchanged and the prepared table fits', () => {
  const bytes=fixture('h2022_table/widths_3x3.hwpx'), saved=Buffer.from(bytes);
  const d=new HwpDocument(blank);
  try {
    const source=inspectClipboardDocument(HwpDocument,bytes);assert.ok(source.width>0,'a real table is exercised');
    const page={...JSON.parse(d.getPageDef(0)),width:Math.floor(source.width*0.75),marginLeft:0,marginRight:0,marginGutter:0,landscape:false};
    const prepared=prepareClipboardDocument(HwpDocument,bytes,'fit',page,false);
    assert.ok(inspectClipboardDocument(HwpDocument,prepared).width<=clipboardBodyWidth(page));
    assert.deepEqual(bytes,saved);
  } finally {d.free();}
});

test('HTML anchors become distinct hyperlink fields in separate table cells and survive save/reopen', async () => {
  const d=new HwpDocument(blank);
  try {
    d.pasteHtml(0,0,0,'<div><table><tr><td><p><a href="https://example.org/a?x=1&amp;y=2">첫 링크</a></p></td><td><p><a href="https://example.org/b">둘째 링크</a></p></td></tr><tr><td>값</td><td>값</td></tr></table></div>');
    const bytes=d.exportHwpx(), z=await JSZip.loadAsync(bytes), xml=await z.file('Contents/section0.xml').async('string');
    const ids=[...xml.matchAll(/<hp:fieldBegin\b[^>]*id="(\d+)"[^>]*type="HYPERLINK"/g)].map(m=>m[1]);
    assert.equal(ids.length,2); assert.equal(new Set(ids).size,2);
    assert.match(xml,/pageBreak="CELL"/);
    const table=JSON.parse(d.getControls()).find(c=>c.ctrlId==='tbl');
    const target=JSON.stringify({section:0,para:0,cellPath:[[table.controlIndex,0,0]]});
    const expected={start:0,end:4,text:'첫 링크',uri:'https://example.org/a?x=1&y=2'};
    const first=JSON.parse(d.getHyperlinkContext(target)).links[0];
    for(const key of Object.keys(expected))assert.equal(first[key],expected[key],key);
    const reopened=new HwpDocument(bytes); try{
      const link=JSON.parse(reopened.getHyperlinkContext(target)).links[0];
      for(const key of Object.keys(expected))assert.equal(link[key],expected[key],'reopen '+key);
    }finally{reopened.free();}
  } finally {d.free();}
});

test('HTML fixed table layout preserves declared text columns and still reserves a real child object',()=>{
  const d=new HwpDocument(blank);
  try {
    d.pasteHtml(0,0,0,'<table style="table-layout:fixed"><tr><td style="width:40pt"><p>https://example.org/averylongunbreakablelinkthatmustnotwidenthegrid</p></td><td style="width:40pt">text</td></tr></table>');
    assert.equal(inspectClipboardDocument(HwpDocument,d.exportHwpx()).width,8000,'2 declared 40pt columns');
  }finally{d.free();}
  const nested=new HwpDocument(blank);
  try {
    nested.pasteHtml(0,0,0,'<table style="table-layout:fixed"><tr><td style="width:40pt"><table><tr><td style="width:120pt">child</td></tr></table></td></tr></table>');
    assert.ok(inspectClipboardDocument(HwpDocument,nested.exportHwpx()).width>=12000,'child-object extent is retained');
  }finally{nested.free();}
});
