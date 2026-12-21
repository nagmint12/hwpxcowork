// [hwpx-cowork] 2026-12-19 서식 평가 화면 시험(tests/ui_skill_eval.py)용 임시 서버: 빈 포트·임시 data·AI 끔·기관 서식 켬 + 가상기관 A skill 씨앗(agency-ui-seed.mjs).
//   node tests/helpers/skill-eval-ui-server.mjs [--no-eval] [--share] [--fail-fast]  → 첫 줄 JSON { base, tokens, doc, skill, docB? } · stdin 이 닫히면 서버를 끄고 나간다
//   --no-eval  = config.agencyEval.enabled:false(features.skillEval 이 없는 서버 — 화면이 기능 전과 같은지)
//   --share    = 관리자가 씨앗을 만들고 공용으로 올림 + 편집자(a)의 문서 하나(docB) — 남의 공용 skill 을 보기만 하는 화면
//   --fail-fast = 자동 평가 시간 한도 1초(agencyEval.autoTimeoutMs·graceMs) — 시간 넘김 실패 → [다시 평가](30분 한도)로 끝남
// 실제 AI·운영 서버·data/ 를 쓰지 않는다.
import fs from 'node:fs';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer, uploadDoc } from './server.mjs';
import { makeAgency } from './agency-fixtures.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const has = (f) => process.argv.includes(f);
const noEval = has('--no-eval'); const share = has('--share'); const failFast = has('--fail-fast');
// [hwpx-cowork] 2026-12-19 INT 통합: 받침 서버(tests/helpers/server.mjs)가 자동 평가를 기본으로 끄므로 이 화면 시험은 auto:true 를 직접 준다(① 저장 뒤 자동 평가를 본다)
const agencyEval = noEval ? { enabled: false } : failFast ? { auto: true, autoTimeoutMs: 1000, graceMs: 0 } : { auto: true };
const srv = await startServer({ ai: 'off', config: { experiments: { agencySkill: true }, tutorial: { enabled: false }, agencyEval } });
const owner = share ? srv.tokens.admin : srv.tokens.a;
let seed = {};
const out = spawnSync(process.execPath, [path.join(here, 'agency-ui-seed.mjs'), srv.base, owner], { encoding: 'utf8', env: process.env });
try { seed = JSON.parse((out.stdout || '').trim().split('\n').at(-1)); } catch { seed = { error: (out.stderr || out.stdout || '').slice(0, 2000) }; }
let docB = null;
if (share && seed.skill) {
  const r = await fetch(`${srv.base}/api/chat/skills/${seed.skill}`, { method: 'PUT', headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ scope: 'shared' }) });
  if (!r.ok) seed.error = `공용 올리기 실패 ${r.status} ${(await r.text()).slice(0, 300)}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-eval-ui-'));
  try { const f = path.join(tmp, 'b.hwpx'); fs.writeFileSync(f, makeAgency('A').bytes); docB = (await uploadDoc(srv.base, srv.tokens.a, f, '편집자 문서.hwpx')).id; }
  finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
process.stdout.write(JSON.stringify({ base: srv.base, tokens: srv.tokens, doc: seed.doc, skill: seed.skill, docB, seedError: seed.error || null }) + '\n');
const stop = async () => { try { await srv.stop(); } finally { process.exit(0); } };
process.stdin.on('end', stop); process.stdin.on('close', stop); process.stdin.resume();
process.on('SIGINT', stop); process.on('SIGTERM', stop);
