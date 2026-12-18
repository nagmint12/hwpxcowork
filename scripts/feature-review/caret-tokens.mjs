// save-cmp/tok.py와 같은 독립 판독을 Node에서도 실행한다.
// export한 HWPX의 실제 구역 XML과 스타일을 읽는다. 검증 실행 뒤 tok.py로 전 건을 교차 확인할 수 있다.
import { DOMParser } from '@xmldom/xmldom';
import { readZipSync } from '../../engine/zip-sync.js';
import { digest } from './inventory.mjs';

const element = n => n.nodeType === 1;
const kids = n => Array.from(n.childNodes).filter(element);
const named = (el,name) => kids(el).filter(n => n.localName === name);
const descendants = (el,name) => Array.from(el.getElementsByTagNameNS('*',name));
const attr = (el,k) => el.getAttribute(k) ?? '';
const sub = el => {
  const block = descendants(el,'subList')[0];
  return block ? named(block,'p').map(tokens).join('¶') : '';
};
function control(el) {
  const name = el.localName, type=attr(el,'type')||'?';
  switch(name) {
    case 'colPr': return 'COL';
    case 'fieldBegin': return 'FB:'+type+(type==='MEMO'?'('+sub(el)+')':'');
    case 'fieldEnd': return 'FE';
    case 'header': case 'footer': return name.toUpperCase()+'['+attr(el,'applyPageType')+']('+sub(el)+')';
    case 'footNote': case 'endNote': return name.toUpperCase()+'('+sub(el)+')';
    case 'hiddenComment': return 'HCOMMENT('+sub(el)+')';
    case 'autoNum': case 'newNum': return name.toUpperCase()+':'+attr(el,'numType');
    case 'pageNum': return 'PAGENUM';
    case 'pageHiding': return 'HIDE';
    case 'pageNumCtrl': return 'PNCTRL';
    case 'indexmark': return 'IDX('+descendants(el,'firstKey').map(n=>n.textContent).join('')+')';
    case 'bookmark': return 'BM:'+attr(el,'name');
    default: return '?'+name;
  }
}
function object(el) {
  const name=el.localName;
  if (name==='tbl') return 'TBL{'+descendants(el,'tc').map(sub).join(' | ')+'}';
  if (name==='compose') return 'COMPOSE:'+attr(el,'composeText');
  const body=['rect','ellipse','polygon','curve','arc','container'].includes(name)?sub(el):'';
  return name.toUpperCase()+(body?'('+body+')':'');
}
function tokens(p) {
  let buf='';
  const ts=[];
  const flush=()=>{if(buf) ts.push('T:'+buf);buf='';};
  const push=s=>{flush();ts.push(s);};
  for (const run of named(p,'run')) for (const entry of kids(run)) {
    if (entry.localName==='secPr') push('SEC');
    else if (entry.localName==='ctrl') for (const c of kids(entry)) push(control(c));
    else if (entry.localName==='t') {
      for (const n of Array.from(entry.childNodes)) {
        if (n.nodeType===3 || n.nodeType===4) buf+=n.data;
        if (!element(n)) continue;
        const k=n.localName;
        const ch={nbSpace:'\u00a0',fwSpace:'\u2007',hyphen:'\u00ad'}[k];
        if (ch) buf+=ch;
        else push(({tab:'TAB',lineBreak:'LB',markpenBegin:'MARKPENBEGIN',markpenEnd:'MARKPENEND'})[k] || '?'+k);
      }
    } else push(object(entry));
  }
  flush();
  return ts.join(' ');
}
export const normalise = ps => ps.map(s=>s.replace(/\d{4}년 \d{1,2}월 \d{1,2}일/g,'<날짜>').replace(/[A-Za-z]:\\+[^ ]*?\.hwpx/g,'<경로>'));
export function reader() {
  const cache=new Map();
  return bytes => {
    const file=readZipSync(bytes);
    const sections=file.order.filter(n=>/^Contents\/section\d+\.xml$/.test(n)).sort().map(n=>file.getText(n));
    if (!sections.length) throw new Error('구역 XML 없음');
    const header=file.getText('Contents/header.xml') || '';
    const styles=new Map([...header.matchAll(/<hh:style\b[^>]*\bid="(\d+)"[^>]*\bname="([^"]*)"/g)].map(m=>[m[1],m[2]]));
    const key=digest(JSON.stringify([[...styles],sections]));
    if (!cache.has(key)) {
      const parsed = sections.flatMap(xml=>{
        const doc = new DOMParser({ onError(level, message) { throw new Error(level+' '+message); } }).parseFromString(xml,'application/xml');
        return named(doc.documentElement,'p').map(p=>{
          const id=attr(p,'styleIDRef');
          const br=(attr(p,'pageBreak')==='1'?'P':'')+(attr(p,'columnBreak')==='1'?'C':'');
          return '〔'+(styles.get(id)??'#'+id)+'〕'+(br?'<'+br+'>':'')+' '+tokens(p);
        });
      });
      if (!parsed.length) throw new Error('문단 없음');
      cache.set(key,normalise(parsed));
    }
    return cache.get(key);
  };
}
