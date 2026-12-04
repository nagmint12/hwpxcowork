// 설치를 마친 뒤 설치 폴더의 파일을 한 번씩 끝까지 읽는다(2026-12-03).
// 백신(Windows 보안 등)은 파일을 처음 열 때 검사하고, 검사한 내용은 기억해 두었다가 다음에는 건너뛴다.
// 설치 중에 미리 열어 두면 설치 뒤 첫 실행이 그 검사를 기다리지 않는다(시험 PC: 문서함 2.2초 → 1.15초).
// 보안 설정은 바꾸지 않는다 — 읽기만 한다. 실패해도 설치는 그대로 끝난다(늘 종료 코드 0).
//   node warm-files.mjs <설치 폴더> [--seconds 120] [--jobs n] [--log <파일>]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args.splice(i, 2)[1] : fallback; };
const seconds = Number(opt('--seconds', '120'));
const jobs = Math.max(1, Math.min(8, Number(opt('--jobs', String(Math.floor((os.availableParallelism?.() || os.cpus().length) / 2))))));
const logFile = opt('--log', process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Hwpx Cowork Setup', 'setup.log') : '');
const root = args[0];

// 앱을 켤 때 먼저 여는 것부터: 앱 본체 → 실행 환경 → 서버 → 화면 → 엔진·나머지
const RANK = [
  /^[^/]+$/, /^resources\/[^/]+$/, /^resources\/runtime\//,
  /^resources\/payload\/app\/server\//, /^resources\/payload\/app\/web\//, /^resources\/payload\/app\/studio\//,
  /^resources\/payload\/app\/engine\//, /^resources\/payload\/app\/vendor\//, /^resources\/payload\/app\/node_modules\//,
];
const rank = (rel) => { const i = RANK.findIndex((re) => re.test(rel)); return i < 0 ? RANK.length : i; };

const started = Date.now();
const result = { files: 0, read: 0, mb: 0, failed: 0, stopped: false, jobs, ms: 0 };
try {
  if (!root || !fs.statSync(root).isDirectory()) throw new Error('설치 폴더가 없습니다: ' + root);
  const files = [];
  (function walk(dir) {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);   // 정션·바로 가기는 따라가지 않는다(isDirectory 가 false)
      else if (e.isFile()) files.push({ full, rank: rank(path.relative(root, full).split(path.sep).join('/')) });
    }
  })(root);
  files.sort((a, b) => a.rank - b.rank);
  result.files = files.length;
  const deadline = started + seconds * 1000;
  let next = 0; let bytes = 0;
  const worker = async () => {
    const buf = Buffer.alloc(1 << 20);
    for (;;) {
      if (Date.now() > deadline) { result.stopped = true; return; }
      const f = files[next++]; if (!f) return;
      try {
        const h = await fs.promises.open(f.full, 'r');
        try { for (;;) { const { bytesRead } = await h.read(buf, 0, buf.length, null); if (!bytesRead) break; bytes += bytesRead; } } finally { await h.close(); }
        result.read++;
      } catch { result.failed++; }
    }
  };
  await Promise.all(Array.from({ length: jobs }, worker));
  result.mb = Math.round(bytes / 1048576);
} catch (error) {
  result.error = error.message;
}
result.ms = Date.now() - started;
const line = `${new Date().toISOString()} warm-files ${JSON.stringify(result)}`;
console.log(line);
if (logFile) { try { fs.mkdirSync(path.dirname(logFile), { recursive: true }); fs.appendFileSync(logFile, line + '\r\n'); } catch { /* 기록 못 해도 그만 */ } }
process.exitCode = 0;
