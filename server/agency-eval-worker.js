// [hwpx-cowork] 2026-12-19 기관 서식 엔진 평가 작업자 — 서버가 자식 프로세스로 부르는 진입점.
//   node server/agency-eval-worker.js <묶음.skill> [--tree <후보 나무>] [--timeout <ms>] [--log <서버 출력 파일>] [--out <결과.json>] [--rebuilt <되살린 문서.hwpx>] [--detail] [--per region|all] [--no-pages]
// stdout 에 EvalResult JSON 한 덩이(server/agency-eval.js). 평가가 실패해도 { engine:{ ok:false, error } } 를 내고 끝 코드 0 — 인자·파일 오류만 끝 코드 2.
import fs from 'node:fs';
import path from 'node:path';
import { evaluateSkillArchive, EVAL_TIMEOUT_MS, killEvalServers } from './agency-eval.js';
import { evaluateDocxSkillArchive } from './docx-eval.js';   // [hwpx-cowork] 2026-12-21 Q2 4-B Word(DOCX) 기관 서식 평가
import { evaluatePptxSkillArchive } from './pptx-eval.js';   // [hwpx-cowork] 2026-12-21 E2 PPT(PPTX) 기관 서식 평가
import { removeTree } from './fs-safe.js';

const argv = process.argv.slice(2);
const opt = (k, d = null) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const flag = (k) => argv.includes(`--${k}`);
const VALUED = new Set(['--tree', '--timeout', '--log', '--out', '--rebuilt', '--per']);
const file = argv.find((a, i) => !a.startsWith('--') && !(i > 0 && VALUED.has(argv[i - 1])));
if (!file || !fs.existsSync(file)) { process.stderr.write(`묶음 파일이 없습니다: ${file ?? '(없음)'}\n`); process.exit(2); }

// [hwpx-cowork] 2026-12-19 L6 — 서버가 띄운 평가(server/agency-eval-service.js — IPC 통로가 있다): 서버가 끝나거나(통로 끊김 — 강제 종료도) 멈추라고
// 통로를 끊으면 띄운 임시 서버를 pid 로 끄고 끝낸다(남는 자식이 없게). 부모 pid 도 2초마다 본다(통로가 늦게 끊기는 경우). 임시 서버 pid 는 서버에 알린다
const ipc = typeof process.send === 'function' && process.connected;
// 서버가 끝나 정리할 사람이 없으면 서버가 만든 작업 폴더(hwpx-evalsvc-…: 이 묶음 사본·임시 서버 폴더)도 지운다 — 잠긴 파일은 짧게만 다시 시도하고 남긴다(다음 서버 시작 때 정리)
const parentGone = () => {
  killEvalServers();
  const jobDir = path.dirname(path.resolve(file));
  // removeTree = unlink·rmdir 만(server/fs-safe.js — Node 24.11 의 rmSync 는 한글 경로에서 프로세스를 죽인다). 막 끈 임시 서버의 파일 손잡이가 풀리도록 세 번까지
  if (/^hwpx-evalsvc-/.test(path.basename(jobDir))) for (let i = 0; i < 3; i++) { try { removeTree(jobDir); break; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150); } }
  process.exit(3);
};
if (ipc) {
  process.once('disconnect', parentGone);
  const ppid = process.ppid;
  setInterval(() => { try { process.kill(ppid, 0); } catch (e) { if (e.code !== 'EPERM') parentGone(); } }, 2000).unref();
}
const onServer = ipc ? (pid) => { try { if (process.connected) process.send({ type: 'server', pid }); } catch { /* 통로가 끊겼다 — 위에서 정리 */ } } : null;

// [hwpx-cowork] 2026-12-21 Q2 4-B Word skill 묶음(docx/manifest.json — HWPX 예시가 없는 묶음)은 서버 없이 Word 평가(server/docx-eval.js — 임시 서버를 띄우지 않는다)
const bytes = fs.readFileSync(file);
const isDocx = bytes.includes('docx/manifest.json') && !bytes.includes('agency/example.hwpx');
// [hwpx-cowork] 2026-12-21 E2 PPT skill 묶음(pptx/manifest.json)도 서버 없이(server/pptx-eval.js — 임시 서버를 띄우지 않는다)
const isPptx = !isDocx && bytes.includes('pptx/manifest.json') && !bytes.includes('agency/example.hwpx');
const result = isPptx ? await evaluatePptxSkillArchive(bytes, { timeoutMs: Number(opt('timeout')) || EVAL_TIMEOUT_MS, tree: opt('tree') || path.resolve(path.dirname(path.resolve(process.argv[1])), '..'), keepRebuilt: !!opt('rebuilt') }) : isDocx ? await evaluateDocxSkillArchive(bytes, { timeoutMs: Number(opt('timeout')) || EVAL_TIMEOUT_MS, tree: opt('tree') || path.resolve(path.dirname(path.resolve(process.argv[1])), '..'), keepRebuilt: !!opt('rebuilt') }) : await evaluateSkillArchive(bytes, {
  onServer,
  timeoutMs: Number(opt('timeout')) || EVAL_TIMEOUT_MS,
  // 서버 코드 자리: 앱 묶음(scripts/bundle-app.mjs)에서는 이 파일의 로직이 묶음 조각으로 옮겨져 import.meta.url 이 그 조각을 가리킨다 — 띄운 경로(argv[1] = server/agency-eval-worker.js)로 정한다
  tree: opt('tree') || path.resolve(path.dirname(path.resolve(process.argv[1])), '..'), log: opt('log'), detail: flag('detail'), per: opt('per', 'region'), keepRebuilt: !!opt('rebuilt'), pages: !flag('no-pages'),
});
const text = JSON.stringify(result);
if (opt('out')) { fs.mkdirSync(path.dirname(path.resolve(opt('out'))), { recursive: true }); fs.writeFileSync(opt('out'), JSON.stringify(result, null, 1) + '\n'); }
if (opt('rebuilt') && result.$rebuilt) fs.writeFileSync(opt('rebuilt'), result.$rebuilt);
process.stdout.write(text + '\n');
// 남은 손잡이(MCP 연결 등)가 프로세스를 붙잡지 않게
setTimeout(() => process.exit(0), 200).unref();
