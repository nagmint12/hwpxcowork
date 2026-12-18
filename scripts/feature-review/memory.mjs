// 직접 실행해도 Windows의 CPU 상한과 별도 데스크톱을 적용한다.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { strict as assert } from 'node:assert';

const start=performance.now();
process.chdir(fileURLToPath(new URL('../../',import.meta.url)));
const options=process.argv.slice(2);
if (options[0]==='memory') options.shift();
const [mode='product',size]=options;
if (!['caret','product'].includes(mode) || (size && (mode!=='caret' || !['7','679'].includes(size))) || options.length>2) {
  throw new Error('memory.mjs product 또는 memory.mjs caret [7|679]');
}
const digest = data => createHash('sha256').update(data).digest('hex');
const hashFile = name => digest(fs.readFileSync(name));
const hashIds = ids => digest([...ids].sort().join('\n'));
const ms = () => performance.now() - start;
const seconds = t => Math.round(t)/1000;
async function main() {
  if (process.platform==='win32' && process.env.REVIEW_CAPPED_PID!==String(process.ppid)) {
    const child=spawnSync('py',['-3.11','-B','-I','scripts/hidden-desktop.py','--timeout','1200','--',
      'powershell.exe','-NoProfile','-File','scripts/feature-review/capped.ps1','memory',...options],{windowsHide:true,stdio:'inherit'});
    if (child.error) throw child.error;
    console.log('호출부터 종료까지',seconds(ms()),'초');
    return child.status??2;
  }
  for (const key of Object.keys(process.env)) {
    if (/^(?:HWPX_COWORK_|RHWP_|NODE_OPTIONS|OPENAI_|ANTHROPIC_|AZURE_OPENAI_|GEMINI_|GOOGLE_API_|BAZE_|CLAUDE_|CODEX_API_|.*_API_KEY$)/i.test(key)) delete process.env[key];
  }
  fs.mkdirSync('artifacts',{recursive:true});
  const stamp=new Date().toISOString().replace(/[-:.]/g,'').slice(0,15);
  const out=path.resolve(fs.mkdtempSync('artifacts/feature-review-'+stamp+'-memory-'+mode+'-'));
  console.log(out);
  const save=(file,data)=>fs.writeFileSync(path.join(out,file),JSON.stringify(data,null,2)+'\n',{flag:'wx'});
  const emit=(file,row)=>fs.appendFileSync(path.join(out,file),JSON.stringify(row)+'\n');
  const hashes = {hashFile,hashIds,digest};
  const t={ms,seconds};
  const spec = mode==='caret' ? await import('./memory-caret.mjs') : await import('./memory-product.mjs');
  const result=await spec.run({out,save,emit,hashes,t,limit:Number(size??679)});
  const { cases, ids, environment }=result;
  const actual=cases.map(r=>r.id);
  const missing=ids.filter(k=>!actual.includes(k));
  const extra=actual.filter(k=>!ids.includes(k));
  const complete=!!ids.length && new Set(ids).size===ids.length && actual.length===new Set(actual).size && !missing.length && !extra.length;
  const counts={pass:0,fail:0,unverified:0};
  for(const row of cases) { assert.ok(Object.hasOwn(counts,row.status)); counts[row.status]++; }
  const summary={...result.summary,mode:'node-memory-'+mode,planned:ids.length,total:cases.length,counts,complete,missing,extra,
    idSha:hashIds(actual),plannedSha:hashIds(ids),wasm:environment.wasm,wallSeconds:seconds(ms())};
  assert.equal(summary.wasm,hashFile('vendor/rhwp/pkg/rhwp_bg.wasm'),'실행 도중 WASM 변경');
  save('environment.json',environment);
  save('summary.json',summary);
  save('receipt.json',Object.fromEntries(fs.readdirSync(out).map(f=>[f,hashFile(path.join(out,f))])));
  console.log(JSON.stringify(summary,null,2));
  return counts.fail ? 1 : counts.unverified||!complete ? 2 : 0;
}
try { process.exitCode=await main(); }
catch (e) { console.error(e.stack??String(e)); process.exitCode=2; }
