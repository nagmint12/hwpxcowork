// 기관 서식 skill 화면 확인용 임시 서버(2026-12-03): 빈 포트·임시 data·AI 끔·기관 서식 켬 + 후보 편집기 묶음(리본 단추) → 씨앗(agency-ui-seed.mjs).
//   node tests/helpers/agency-ui-server.mjs [후보 studio-dist 폴더]  → 주소·토큰 링크를 찍고 끌 때까지 띄워 둔다(logs/agency-ui-server.stop 을 만들면 끔)
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const studio = process.argv[2] || null;
const srv = await startServer({ ai: 'off', config: { experiments: { agencySkill: true }, tutorial: { enabled: false } }, env: studio ? { HWPX_COWORK_STUDIO_DIR: studio } : {}, log: path.join(here, '..', '..', '..', 'logs', 'agency-ui-server.log') });
const seed = spawnSync(process.execPath, [path.join(here, 'agency-ui-seed.mjs'), srv.base, srv.tokens.a], { encoding: 'utf8', env: process.env });
console.log(JSON.stringify({ base: srv.base, link: `${srv.base}/#/t/${srv.tokens.a}`, adminLink: `${srv.base}/#/t/${srv.tokens.admin}`, seed: (seed.stdout || '').trim(), seedErr: (seed.stderr || '').trim().slice(0, 2000) }));
// 끄기: logs/agency-ui-server.stop 파일을 만들면 서버를 끄고 나간다(백그라운드 실행 — stdin 이 없다)
const stopFile = path.join(here, '..', '..', '..', 'logs', 'agency-ui-server.stop');
const stop = async () => { try { await srv.stop(); } finally { try { (await import('node:fs')).rmSync(stopFile, { force: true }); } catch { /* 없음 */ } process.exit(0); } };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
setInterval(async () => { if ((await import('node:fs')).existsSync(stopFile)) await stop(); }, 1000);
