// 실제 모델 없이 Codex 프로세스와 설정된 stdio MCP를 실행하는 시험용 CLI.
// mode: inspect(기본 — 입력만 기록) · slow · fail · overflow · old·api·logout(준비 검사) · v3(읽고 edit(done)) · v2(옛 이름 — v3 서버에 read(view='map') 로)
//   · mcp·features·mcp-fail-after(MCP v3 작업 도구로 task → read → edit → finish, features 는 표 칸 합치기·서식·그림 교체까지 — 2026-12-03 예전 연결 도구에서 바꿈).
//   'workspace'(내용·서식 나눠 처리 실험의 edit_workspace)는 그 실험 실행기와 함께 지웠다(2026-12-03).
import fs from 'node:fs/promises';
import path from 'node:path';

export async function fakeCodex(base, { mode = 'inspect', auth = '-', receipt = path.join(base, 'receipt.json'), catalog = [], selection = null, selectionMode = 'ok', skills = [] } = {}) {
  const script = path.join(base, 'fake-codex.mjs');
  const client = new URL('../../node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js', import.meta.url).href;
  const stdio = new URL('../../node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js', import.meta.url).href;
  const image = new URL('./image.mjs', import.meta.url).href;
  await fs.writeFile(script, `
import fs from 'node:fs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Client } from ${JSON.stringify(client)};
import { StdioClientTransport } from ${JSON.stringify(stdio)};
import { makePng } from ${JSON.stringify(image)};
const [mode, receipt, auth, ...args] = process.argv.slice(2);
if(args[0]==='app-server') {
 const lines=(await import('node:readline')).createInterface({input:process.stdin});
 for await(const line of lines) {
  const req=JSON.parse(line);
  if(req.method==='skills/list') {
   const result=${JSON.stringify({ data: [{ skills }] })};
   console.log(JSON.stringify({id:req.id,result})); break;
  }
  // 2026-12-27 진짜 CLI 처럼(0.180 실측: 설정 읽기 약 0.5초, 모르는 질문은 곧바로 오류 -32600) — 답하지 않으면 실행기가 요청마다 20초를 기다린다
  if(req.method==='config/read') { console.log(JSON.stringify({id:req.id,result:{config:{mcp_servers:{}},origins:{}}})); break; }
  if(req.id!=null && req.method!=='initialize') { console.log(JSON.stringify({id:req.id,error:{code:-32600,message:'unknown method: '+req.method}})); break; }
 }
 process.exit(0);
}
if(args[0]==='debug' && args[1]==='models') { console.log(${JSON.stringify(JSON.stringify({ models: catalog }))}); process.exit(0); }
if(args.includes('--version')) { console.log('codex-cli 0.164.0-test'); process.exit(0); }
if(args.includes('--help')) { console.log(mode==='old' ? '--sandbox' : '--no-daemon --strict-config --ignore-user-config --sandbox --skip-git-repo-check --json --output-schema --ephemeral'); process.exit(0); }
if(args[0]==='features') { console.log('apps plugins remote_plugin goals image_generation'.split(' ').map(n=>n+' stable true').join('\\n')); process.exit(0); }
if(args[0]==='login') { const ready=mode!=='logout' && (auth==='-' || fs.readFileSync(auth,'utf8')==='ready'); console.log(mode==='api'?'Logged in using an API key':ready?'Logged in using ChatGPT':'Not logged in'); process.exit(ready?0:1); }
const promptChunks=[];for await(const chunk of process.stdin) promptChunks.push(chunk);const prompt=Buffer.concat(promptChunks).toString('utf8');
const config=Object.fromEntries(args.filter((s,i)=>args[i-1]==='-c').map(s=>[s.slice(0,s.indexOf('=')),s.slice(s.indexOf('=')+1)]));
const state={pid:process.pid,args,prompt,cwd:process.cwd(),env:process.env,config};
if(config.model_instructions_file) { try { state.instructions=fs.readFileSync(JSON.parse(config.model_instructions_file),'utf8'); } catch {} }
if(args.includes('--output-schema')) {
 state.schema=JSON.parse(fs.readFileSync(args[args.indexOf('--output-schema')+1],'utf8'));
 state.instructions=fs.readFileSync(JSON.parse(config.model_instructions_file),'utf8');
 fs.writeFileSync(receipt+'.selection.json',JSON.stringify(state));
 if(${JSON.stringify(selectionMode)}==='slow') await new Promise(r=>setTimeout(r,20000));
 console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(${JSON.stringify(selection)})}}));
 console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:30,output_tokens:10,cached_input_tokens:5}}));
 process.exit(${selectionMode === 'fail' ? 2 : 0});
}
if(mode==='v3') {
 state.requestContext=JSON.parse(prompt.split('<request_brief>')[1].split('</request_brief>')[0]);
 state.documentContext=prompt.split('<document_context>')[1].split('</document_context>')[0];
} else if(prompt.includes('<request_brief>')) { state.requestContext=JSON.parse(prompt.split('<request_brief>')[1].split('</request_brief>')[0]); state.documentContext=prompt.split('<document_context>')[1]?.split('</document_context>')[0]; // v3 두 부분(요청 내용 JSON + 본문 글) — 본문 글은 JSON 이 아니다
} else if(prompt.includes('<document_context>')) state.requestContext=JSON.parse(prompt.split('<document_context>')[1].split('</document_context>')[0]);
const failure=e=>{state.error=e?.stack || String(e);fs.writeFileSync(receipt,JSON.stringify(state));process.exit(2);};
process.on('uncaughtException',failure);process.on('unhandledRejection',failure);
fs.writeFileSync(receipt,JSON.stringify(state));
if(mode==='slow') await new Promise(r=>setTimeout(r,20000));
if(mode==='fail') {console.error('private provider secret-token');process.exit(2);}
// 출력 기록의 메모리 보호 한도(128MB — 2026-12-12 16MB 에서 올림)를 넘는 글: 1MB 줄 132개
if(mode==='overflow') { const line='X'.repeat(1024*1024-1)+String.fromCharCode(10); for(let i=0;i<132;i++){ if(!process.stdout.write(line)) await new Promise(r=>process.stdout.once('drain',r)); } await new Promise(r=>setTimeout(r,1000)); }
if(mode==='v2' || mode==='v3') {
 // 새 MCP 연결은 brief를 받은 뒤 필요한 문서를 읽고 edit(done)으로 끝낸다.
 const c=new Client({name:'codex-cli-test',version:'test'});
 const transport=new StdioClientTransport({command:JSON.parse(config['mcp_servers.hwpx.command']),args:JSON.parse(config['mcp_servers.hwpx.args']),env:process.env,stderr:'pipe'});
 transport.stderr?.on('data',()=>{});
 try {
  await c.connect(transport);
  let toolCount=0;const nativeCall=c.callTool.bind(c);c.callTool=async(...args)=>{try{return await nativeCall(...args);}finally{console.log(JSON.stringify({type:'item.completed',item:{id:'tool-'+(++toolCount),type:'mcp_tool_call'}}));}};
  state.tools=(await c.listTools()).tools.map(t=>t.name).sort();
  state.instructions=fs.readFileSync(JSON.parse(config.model_instructions_file),'utf8');
  const brief=state.requestContext;
  assert.ok((await c.callTool({name:'read_document',arguments:{}})).isError,'예전 도구는 새 연결에 없다');
  assert.ok((await c.callTool({name:'edit',arguments:{doc_id:'another-document',ops:[{op:'memo',at:'s0/p0',text:'x'}]}})).isError,'다른 문서는 거절');
  assert.ok((await c.callTool({name:'finish',arguments:{expected_attempt:999,summary:'wrong attempt'}})).isError,'다른 시도는 거절');
  const reading=await c.callTool({name:'read',arguments:{view:mode==='v3'?'text':'map'}});assert.ok(!reading.isError,JSON.stringify(reading));
  if(mode==='v3') state.documentRead=reading.content[0].text; else state.map=reading.content[0].text;
  const ops=mode==='v2' && String(brief.map || '').includes('⚠')?[{op:'objects_to_body'}]:[{op:'replace',at:mode==='v3'?'s0/p1':brief.target.ref,whole:true,with:'자동 검토한 문장'}];
  const r=await c.callTool({name:'edit',arguments:{ops,done:'새 연결로 처리했습니다.'}});assert.ok(!r.isError,JSON.stringify(r));state.receipt=JSON.parse(r.content[0].text);
  if(mode==='v3') assert.equal(state.receipt.completed,true,JSON.stringify(state.receipt));
  state.toolCount=toolCount;fs.writeFileSync(receipt,JSON.stringify(state));
 } finally {await c.close();}
 console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:300,output_tokens:30,cached_input_tokens:100}}));process.exit(0);
}
if(mode==='mcp' || mode==='features' || mode==='mcp-fail-after') {
 // MCP v3 작업 도구로 배정된 요청 하나를 끝까지(2026-12-03 — 예전 연결의 get_request·propose_*·add_memo·complete_request 흐름을 v3 로):
 // task(요청 내용 다시 받기) → read(본문·작성 지침) → edit(제안·메모 — features 는 표 칸 합치기·서식·그림 교체까지) → finish(요약)
 const c=new Client({name:'codex-cli-test',version:'test'});
 const transport=new StdioClientTransport({command:JSON.parse(config['mcp_servers.hwpx.command']),args:JSON.parse(config['mcp_servers.hwpx.args']),env:process.env,stderr:'pipe'});
 transport.stderr?.on('data',()=>{});
 try {
  await c.connect(transport);
  let toolCount=0;const nativeCall=c.callTool.bind(c);c.callTool=async(...args)=>{try{return await nativeCall(...args);}finally{console.log(JSON.stringify({type:'item.completed',item:{id:'tool-'+(++toolCount),type:'mcp_tool_call'}}));}};
  const texts=r=>(r.content||[]).filter(x=>x.type==='text').map(x=>x.text);
  const parse=t=>{try{return JSON.parse(t);}catch{return t;}};
  const call=async(name,args={})=>{const r=await c.callTool({name,arguments:args});assert.ok(!r.isError,name+': '+texts(r)[0]);const [first='',...rest]=texts(r);const v=parse(first);if(rest.length&&v&&typeof v==='object')v.$context=rest.join('\\n');return v;};
  const rejected=async(name,args={})=>(await c.callTool({name,arguments:args})).isError;
  const listed=(await c.listTools()).tools;
  state.tools=listed.map(t=>t.name);state.toolDescriptions=Object.fromEntries(listed.map(t=>[t.name,t.description||'']));
  for(const n of ['task','read','ask','edit','finish','export_figure','download_attachment_file','upload_result_file']) assert.ok(state.tools.includes(n),'v3 도구 '+n);
  for(const n of ['apply_proposal','get_request','propose_changes','complete_request']) assert.ok(!state.tools.includes(n),'없어야 할 도구 '+n);
  // 맡기(인자 없이 — 브리지가 배정된 문서·요청·시도를 묶는다): 첫 입력의 요청 내용과 같은 요청
  const r=await call('task');state.request=r;state.requestText=r.$context;
  assert.ok(state.requestContext,'worker must supply full initial request context');
  assert.equal(state.requestContext.surface,'v3');assert.equal(state.requestContext.request_id,r.request_id);assert.equal(state.requestContext.attempt,r.attempt);
  state.instructions=fs.readFileSync(JSON.parse(config.model_instructions_file),'utf8');
  const reading=await c.callTool({name:'read',arguments:{view:'text',max_chars:200000}});assert.ok(!reading.isError);state.document=reading.content;
  const guide=await c.callTool({name:'read',arguments:{view:'guide'}});assert.ok(!guide.isError);state.guide=guide.content;
  assert.ok(await rejected('task',{doc_id:'another-document'}),'다른 문서는 거절');
  assert.ok(await rejected('finish',{expected_attempt:999,summary:'wrong attempt'}),'다른 시도는 거절');
  assert.ok(await rejected('apply_proposal',{pid:1}),'반영 도구는 없다');
  assert.ok(await rejected('get_request',{}),'예전 도구는 없다');
  // 대상 글: 선택 글이면 target.text, 문단·칸 전체면 targets 보기의 text(칸·캡션 등) 또는 본문 읽기의 '[주소] 〔스타일〕 글' 줄
  const at=r.target.ref;
  const between=out=>String(out).split('<document_context>')[1]?.split('</document_context>')[0]||'';
  const textAt=async ref=>{
   for(const line of between(await call('read',{view:'targets',at:ref})).split('\\n')){const t=parse(line);if(t&&t.at===ref)return t.text;}
   const head='['+ref+'] ';const line=between(await call('read',{view:'text',at:ref})).split('\\n').find(l=>l.startsWith(head));
   return line?line.slice(head.length).replace(/^〔[^〕]*〕 /,''):'';
  };
  const find=r.target.text||await textAt(at);state.targetText=find;assert.ok(find,'대상 글');
  const ops=[r.target.whole?{op:'replace',at,whole:true,with:find+' 자동 검토',reason:'표현 보완'}:{op:'replace',at,find,with:find+' 자동 검토',reason:'표현 보완'},{op:'memo',at,text:'자동 검토 의견입니다.'}];
  if(mode==='features') {
   assert.match(r.follow_up.memo_text,/표 1/);
   assert.ok((await call('read',{view:'memos'})).length);
   const table=r.target.cell?.table||r.target.table;assert.ok(table,'target table missing');
   ops.push({op:'table_edit',table,ops:[{op:'merge',range:{row_from:0,row_to:0,col_from:0,col_to:1}}],reason:'셀 합치기'});
   ops.push({op:'format',at,char:{bold:true},reason:'강조'});
   const figs=await call('read',{view:'figures'});assert.ok(figs.length);
   const source=await call('export_figure',{figure:figs[0].figure});
   const downloaded=await call('download_attachment_file',{attachment_id:source.aid});assert.ok(fs.statSync(downloaded.path).isFile());
   const out=path.join(process.cwd(),'work','out','replacement.png');fs.writeFileSync(out,makePng(320,200));
   const uploaded=await call('upload_result_file',{path:out});
   ops.push({op:'figure',replace:figs[0].figure,attachment_id:uploaded.aid});
  }
  state.receipt=await call('edit',{ops});
  assert.ok(!state.receipt.failed?.length&&!state.receipt.stopped,JSON.stringify(state.receipt));
  await call('finish',{summary:'표현 보완안과 확인 의견을 남겼습니다.'});
  state.toolCount=toolCount;fs.writeFileSync(receipt,JSON.stringify(state));
 }finally{await c.close();}
}
console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:200,output_tokens:20}}));
if(mode==='mcp-fail-after') process.exit(2);
`, 'utf8');
  return { file: process.execPath, args: [script, mode, receipt, auth] };
}
