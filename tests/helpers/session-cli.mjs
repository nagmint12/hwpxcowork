// 세션 시험용 CLI(2026-12-23) — Claude Code·Codex·Antigravity·Gemini CLI 의 명령줄 꼴만 흉내 낸다. 모델·로그인 없음.
// 대화는 <base>/conv/<번호> 파일로 저장해 이어 가기(--resume · exec resume · --conversation)와 '없는 대화' 오류를 실제 CLI(2.1.327·0.174·1.6.1·0.66 에서 확인한 글)처럼 낸다.
// 배정된 MCP 브리지로 finish 를 불러 요청을 끝내고, 받은 인자·첫 입력·본 파일을 <base>/runs.jsonl 에 한 줄씩 남긴다. <base>/act.json = 이번 실행이 할 일({ write: {경로: 글}, answer })
import fs from 'node:fs/promises';
import path from 'node:path';

export async function sessionCli(base, provider) {
  const script = path.join(base, `cli-${provider}.mjs`); const at = (p) => new URL(`../../node_modules/@modelcontextprotocol/sdk/dist/esm/client/${p}`, import.meta.url).href;
  await fs.mkdir(path.join(base, 'conv'), { recursive: true });
  await fs.writeFile(script, `
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
import { Client } from ${JSON.stringify(at('index.js'))}; import { StdioClientTransport } from ${JSON.stringify(at('stdio.js'))};
const provider=${JSON.stringify(provider)}, base=${JSON.stringify(base)}, args=process.argv.slice(2), say=(o)=>console.log(JSON.stringify(o)), val=(f)=>{const i=args.indexOf(f);return i<0?null:args[i+1];};
if(args.includes('--version')){console.log('9.9.9');process.exit(0);}
if(args.includes('--help')){console.log('--print --output-format --mcp-config --strict-mcp-config --restricted --tools --allowedTools --permission-mode --no-session-persistence --system-prompt --append-system-prompt[-file] --disable-slash-commands --effort --resume --session-id --system-prompt-snapshot --add-dir --no-daemon --strict-config --ignore-user-config --sandbox --skip-git-repo-check --json --input-format --mode --settings --conversation --prompt --extensions --allowed-mcp-server-names --include-directories');process.exit(0);}
if(args[0]==='auth'){console.log(JSON.stringify({loggedIn:true,authMethod:'claude.ai',apiProvider:'firstParty',subscriptionType:'max'}));process.exit(0);}
if(args[0]==='login'){console.log('Logged in using ChatGPT');process.exit(0);}
if(args[0]==='features'){console.log('apps stable true\\nplugins stable true\\nremote_plugin stable true');process.exit(0);}
if(args[0]==='debug'||args[0]==='models'||args.includes('--acp')){console.log('{"models":[]}');process.exit(0);}
if(args[0]==='app-server'){
 let t='';for await(const c of process.stdin){t+=c;if(['config/read','skills/list','thread/read'].some(method=>t.includes(method)))break;}
 say({id:1,result:{}});
 if(t.includes('skills/list'))say({id:2,result:{data:[{skills:[{name:'hidden-note',scope:'user',enabled:false,path:path.join(base,'hidden-note','SKILL.md')}]}]}});
 else if(t.includes('thread/read'))say({id:2,result:{thread:{}}});
 else say({id:2,result:{config:{mcp_servers:{mine:{command:'node',args:['x','비밀'],env:{TOKEN_X:'비밀'},disabled_tools:['send_mail'],default_tools_approval_mode:'prompt'}}}}});
 process.exit(0);
}
let input='';for await(const c of process.stdin)input+=c;
const cfg=(k)=>{const h=args.filter((a,i)=>args[i-1]==='-c'&&a.startsWith(k+'=')).at(-1);return h?h.slice(k.length+1):null;};
let resume=provider==='codex'?(args.includes('resume')?args[args.indexOf('resume')+1]:null):provider==='antigravity'?val('--conversation'):val('--resume');
let id=resume||val('--session-id')||crypto.randomUUID(); const keep=!args.includes('--no-session-persistence'); const conv=path.join(base,'conv',id);
const log=(o)=>fs.appendFileSync(path.join(base,'runs.jsonl'),JSON.stringify({provider,args,cwd:process.cwd(),input,id,resume,...o})+'\\n');
if(resume&&!fs.existsSync(conv)){log({gone:true});
 if(provider==='codex')console.error('Error: thread/resume: thread/resume failed: no rollout found for thread id '+id+' (code -32600)');
 else if(provider==='antigravity')say({event:'result',result:{conversation_id:id,status:'ERROR',error:'conversation "'+id+'" not found'}});
 else {const m=(provider==='claude-code'?'No conversation found with session ID: ':'Invalid session identifier "')+id;console.error(m);if(provider==='claude-code')say({type:'result',subtype:'error_during_execution',is_error:true,errors:[m]});}
 process.exit(1);}
if(keep)fs.appendFileSync(conv,'x');
const servers=provider==='claude-code'?JSON.parse(fs.readFileSync(val('--mcp-config'),'utf8')).mcpServers:provider==='antigravity'?JSON.parse(fs.readFileSync('.agents/mcp_config.json','utf8')).mcpServers:provider==='gemini-cli'?JSON.parse(fs.readFileSync('.gemini/settings.json','utf8')).mcpServers:null;
const name=servers?Object.keys(servers)[0]:'hwpx'; const server=servers?servers[name]:{command:JSON.parse(cfg('mcp_servers.hwpx.command')),args:JSON.parse(cfg('mcp_servers.hwpx.args'))};
if(provider==='claude-code')say({type:'system',subtype:'init',session_id:id,mcp_servers:[{name,status:'connected'}],model:'m'});
else if(provider==='codex')say({type:'thread.started',thread_id:id}); else if(provider==='antigravity')say({event:'init',conversation_id:id,init:{cwd:process.cwd()}}); else say({type:'init',session_id:id});
const act=fs.existsSync(path.join(base,'act.json'))?JSON.parse(fs.readFileSync(path.join(base,'act.json'),'utf8')):{};
const seen=[];const walk=(d)=>{for(const x of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,x.name);x.isDirectory()?walk(p):seen.push(path.relative(process.cwd(),p).replaceAll('\\\\','/'));}};walk(process.cwd());
const read=Object.fromEntries((act.read||[]).map(f=>[f,fs.existsSync(f)?fs.readFileSync(f,'utf8'):null]));
for(const[f,t]of Object.entries(act.write||{})){fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,t);}
fs.writeFileSync(path.join(process.env.TEMP,'scratch.txt'),'tmp');
const system=provider==='claude-code'?val('--system-prompt'):fs.readFileSync(provider==='codex'?JSON.parse(cfg('model_instructions_file')):provider==='antigravity'?'AGENTS.md':'GEMINI.md','utf8');
log({seen,read,system,temp:process.env.TEMP,settings:val('--settings')&&provider==='antigravity'?JSON.parse(fs.readFileSync(val('--settings'),'utf8')):null});
if(act.wait)await new Promise(r=>setTimeout(r,act.wait));
const c=new Client({name:'session-cli',version:'1'});await c.connect(new StdioClientTransport({command:server.command,args:server.args,env:process.env,stderr:'ignore'}));
const r=await c.callTool({name:'finish',arguments:{summary:act.answer||provider+' 답',no_changes_reason:'시험'}});await c.close();
if(r.isError){console.error(JSON.stringify(r.content));process.exit(3);}
if(provider==='claude-code')say({type:'result',subtype:'success',is_error:false,result:'ok',usage:{input_tokens:1,output_tokens:1}});
else if(provider==='codex'){const n=fs.readFileSync(conv,'utf8').length;say({type:'turn.completed',usage:{input_tokens:100*n,output_tokens:10*n}});} else if(provider==='antigravity')say({event:'result',result:{status:'SUCCESS',response:'ok',usage:{input_tokens:100*fs.readFileSync(conv,'utf8').length,output_tokens:10}}}); else say({type:'result',stats:{input_tokens:1,output_tokens:1}});
`);
  return { resolveCommand: async () => ({ file: process.execPath, args: [script] }) };
}
