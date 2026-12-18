import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import JSZip from 'jszip';
import { HwpxDoc, diffDocs } from '../engine/doc.js';
import { sameBodyTexts, liveDrift } from '../server/live.js';

async function caseDocs(changeColor = false) {
  const input=fs.readFileSync(new URL('./fixtures/h2022_table/widths_3x3.hwpx',import.meta.url));
  const zip=await JSZip.loadAsync(input);
  let xml=await zip.file('Contents/section0.xml').async('string');
  let header=await zip.file('Contents/header.xml').async('string');
  const cell=/<hp:tc\b[^>]*\bborderFillIDRef="(\d+)"/.exec(xml);
  assert.ok(cell);
  const id=cell[1], definitions=[...header.matchAll(/<hh:borderFill\b[^>]*\bid="(\d+)"[^>]*>[\s\S]*?<\/hh:borderFill>/g)];
  const original=definitions.find(m=>m[1]===id);assert.ok(original);
  const newId=Math.max(...definitions.map(m=>Number(m[1])))+1;
  let duplicate=original[0].replace(/\bid="\d+"/,`id="${newId}"`);
  if(changeColor){const before=duplicate;duplicate=duplicate.replace(/color="#[0-9a-fA-F]{6}"/,'color="#123456"');assert.notEqual(duplicate,before);}
  header=header.replace('</hh:borderFills>',duplicate+'</hh:borderFills>')
    .replace(/(<hh:borderFills\b[^>]*itemCnt=")(\d+)(")/,(_m,a,n,b)=>a+(Number(n)+1)+b);
  xml=xml.replace(/(<hp:tc\b[^>]*\bborderFillIDRef=")\d+("[^>]*>)/,`$1${newId}$2`);
  zip.file('Contents/header.xml',header);zip.file('Contents/section0.xml',xml);
  return [await HwpxDoc.load(input),await HwpxDoc.load(await zip.generateAsync({type:'nodebuffer'}))];
}

test('clipboard sharing compares the referenced border definition, while persisted v2 fingerprints retain their contract',async()=>{
  const [a,b]=await caseDocs();
  const index=a.bodyEntries()[0].findIndex((_p,i)=>a._objectInfo(`s0/p${i}`).tables.length);assert.ok(index>=0);
  const ref=`s0/p${index}`;
  assert.notEqual(a.objectPrint(ref),b.objectPrint(ref),'old stored ID-sensitive fingerprints are unchanged');
  assert.equal(a.objectPrint(ref,true),b.objectPrint(ref,true),'comparison uses equal definitions');
  assert.equal(sameBodyTexts(a,b),true);
  assert.deepEqual(liveDrift(a,b),{paras:0,text:0,format:0,object:0,picMore:0,secDef:0,tableHead:0});
  const diff=await diffDocs(a,b);assert.equal(diff.hunks.filter(h=>h.type==='object').length,0);
});

test('a real border-color change remains different after renumbering',async()=>{
  const [a,b]=await caseDocs(true);
  assert.equal(sameBodyTexts(a,b),false);
  const diff=await diffDocs(a,b);assert.ok(diff.hunks.length>0,'the changed definition is still detected');
});

test('a definition edit invalidates cached comparison even when section references stay unchanged',async()=>{
  const [a,b]=await caseDocs();
  const index=b.bodyEntries()[0].findIndex((_p,i)=>b._objectInfo(`s0/p${i}`).tables.length),ref=`s0/p${index}`;
  const before=b.objectPrint(ref,true);
  const id=/<hp:tc\b[^>]*\bborderFillIDRef="(\d+)"/.exec(b.sections[0].xml)[1];
  const block=new RegExp(`<hh:borderFill\\b[^>]*\\bid="${id}"[^>]*>[\\s\\S]*?<\\/hh:borderFill>`);
  b.header.xml=b.header.xml.replace(block,s=>s.replace(/color="#[0-9a-fA-F]{6}"/,'color="#345678"'));
  assert.notEqual(b.objectPrint(ref,true),before);
  assert.equal(sameBodyTexts(a,b),false);
});
