// [hwpx-cowork] 2026-12-19 기관 서식 엔진 평가 — skill 묶음들을 예시 답변 되살리기로 재고 한 줄 요약 표를 낸다(server/agency-eval-worker.js 를 묶음마다 자식 프로세스로).
//   node scripts/agency-eval.mjs <묶음.skill | 폴더> [--out <폴더>] [--tree <다른 후보 나무>] [--only 01,18] [--concurrency 2] [--timeout 600000] [--keep-rebuilt] [--recompare] [--per region|all] [--no-pages]
// --recompare = 서버 없이 견주기만 다시(out 의 <번호>.json·<번호>.rebuilt.hwpx 로 — 비교 규칙을 고친 뒤)
// 폴더면 그 아래 '<번호>/learned.skill' 과 '*.skill' 을 찾는다(번호 = 하위 폴더 이름 또는 파일 이름). 큰 묶음은 뒤로.
// --tree = 그 나무의 서버 코드로 되살린다(견주는 엔진 모듈은 이 나무 것 — 고침 전후를 같은 자로 잰다). 임시 서버만 쓴다(운영 data/·config.json 을 읽지 않는다).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const VALUED = new Set(['--out', '--tree', '--only', '--concurrency', '--timeout', '--per']);
const opt = (k, d = null) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const input = argv.find((a, i) => !a.startsWith('--') && !(i > 0 && VALUED.has(argv[i - 1])));
if (!input || !fs.existsSync(input)) { console.error('쓰는 법: node scripts/agency-eval.mjs <묶음.skill | 폴더> [--out 폴더] [--tree 나무] [--only 01,18] [--concurrency 2] [--timeout ms] [--keep-rebuilt]'); process.exit(2); }
const out = path.resolve(opt('out', path.join(process.cwd(), 'agency-eval-out')));
const only = opt('only') ? new Set(opt('only').split(',').map((s) => s.trim())) : null;
const conc = Math.max(1, Math.min(2, Number(opt('concurrency', '2')) || 2));   // CPU 상한 — 동시 2개까지
const timeout = Number(opt('timeout', '600000')) || 600000;
const tree = opt('tree') ? path.resolve(opt('tree')) : null;
const keep = argv.includes('--keep-rebuilt');
const per = opt('per') === 'all' ? 'all' : 'region';   // all = 예시 답변을 편집 호출 하나로(큰 묶음에서 빠르다 — 24 번: 같은 결과 219초 ↔ 영역마다 350초)
fs.mkdirSync(out, { recursive: true });

// 묶음 찾기
const items = [];
if (fs.statSync(input).isDirectory()) {
  for (const e of fs.readdirSync(input, { withFileTypes: true })) {
    const p = path.join(input, e.name);
    if (e.isDirectory() && fs.existsSync(path.join(p, 'learned.skill'))) items.push({ no: e.name, file: path.join(p, 'learned.skill') });
    else if (e.isFile() && /\.skill$/i.test(e.name)) items.push({ no: e.name.replace(/\.skill$/i, ''), file: p });
  }
} else items.push({ no: path.basename(input).replace(/\.skill$/i, ''), file: path.resolve(input) });
const list = items.filter((x) => !only || only.has(x.no)).map((x) => ({ ...x, size: fs.statSync(x.file).size })).sort((a, b) => a.size - b.size || a.no.localeCompare(b.no));
if (!list.length) { console.error('평가할 묶음이 없습니다'); process.exit(2); }

const worker = path.join(root, 'server', 'agency-eval-worker.js');
function runOne(it) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const args = [worker, it.file, '--out', path.join(out, `${it.no}.json`), '--log', path.join(out, `${it.no}.server.log`), '--timeout', String(timeout), ...(tree ? ['--tree', tree] : []), ...(keep ? ['--rebuilt', path.join(out, `${it.no}.rebuilt.hwpx`)] : []), '--per', per];
    const child = spawn(process.execPath, args, { cwd: root, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let err = ''; child.stderr.setEncoding('utf8'); child.stderr.on('data', (s) => { err = (err + s).slice(-2000); });
    // 작업자가 시간 한도 + 1분 안에 끝나지 않으면 끈다
    const hard = setTimeout(() => { try { child.kill(); } catch { /* 이미 끝남 */ } }, timeout + 60000);
    child.on('exit', (code) => {
      clearTimeout(hard);
      let r = null; try { r = JSON.parse(fs.readFileSync(path.join(out, `${it.no}.json`), 'utf8')); } catch { r = null; }
      resolve({ ...it, ms: Date.now() - t0, code, result: r, stderr: err.trim() });
    });
  });
}
/** 서버 없이 견주기만 다시 — 앞 결과(<번호>.json)·되살린 문서(<번호>.rebuilt.hwpx)로 */
let recompareSaved = null;
async function recompareOne(it) {
  recompareSaved ??= (await import('../server/agency-eval.js')).recompareSaved;
  const jf = path.join(out, `${it.no}.json`); const rf = path.join(out, `${it.no}.rebuilt.hwpx`);
  const prev = fs.existsSync(jf) ? JSON.parse(fs.readFileSync(jf, 'utf8')) : null;
  if (!prev || !fs.existsSync(rf)) return { ...it, code: 'skip', result: prev, stderr: '앞 결과·되살린 문서 없음' };
  if (!prev.engine?.ok) return { ...it, code: 'skip', result: prev, stderr: '' };
  const r = await recompareSaved(fs.readFileSync(it.file), fs.readFileSync(rf), prev, { pages: !argv.includes('--no-pages') });
  fs.writeFileSync(jf, JSON.stringify(r, null, 1) + '\n');
  return { ...it, code: 0, result: r, stderr: '' };
}

const KINDS = ['text', 'style', 'shape', 'table', 'object', 'code', 'page_part'];
const row = (x) => {
  const r = x.result;
  if (!r) return `${x.no}\t실패(작업자 끝 코드 ${x.code})\t${String(x.stderr || '').slice(-160).replace(/\s+/g, ' ')}`;
  if (!r.engine?.ok) return `${x.no}\t실패\t${String(r.engine?.error || '').slice(0, 160)}`;
  const s = r.summary; const d = s.diff_counts || {}; const mj = s.major_counts || d;
  const fail = r.replay?.failed?.length || 0;
  // 칸 = 큰 차이 수(작은 차이 — 빈 줄 스타일 이름·빈 줄 빈칸 — 까지 센 수가 다르면 괄호)
  return `${x.no}\t${s.regions_same}/${s.regions}${s.regions_same_but_minor ? `(+${s.regions_same_but_minor})` : ''}\t${KINDS.map((k) => `${mj[k] || 0}${(d[k] || 0) !== (mj[k] || 0) ? `(${d[k]})` : ''}`).join('\t')}\t${fail}\t${r.document?.pages?.example ?? '-'}/${r.document?.pages?.rebuilt ?? '-'}\t${Math.round(r.engine.ms / 1000)}s\t${r.skill?.name || ''}`;
};
const head = `번호\t같은 영역(+작은 차이만)\t${KINDS.join('\t')}\top 거절\t쪽(예시/되살림·참고)\t시간\t이름`;
const recompare = argv.includes('--recompare');
console.log(`${list.length}개 · ${recompare ? '견주기만 다시' : `동시 ${conc}`} · 결과 ${out}${tree ? ` · 서버 나무 ${tree}` : ''}`);
console.log(head);
const done = [];
let next = 0;
async function lane() { while (next < list.length) { const it = list[next++]; const x = recompare ? await recompareOne(it) : await runOne(it); done.push(x); console.log(row(x)); fs.appendFileSync(path.join(out, 'summary.txt'), row(x) + '\n'); } }
fs.writeFileSync(path.join(out, 'summary.txt'), head + '\n');
await Promise.all(Array.from({ length: recompare ? 1 : Math.min(conc, list.length) }, lane));
done.sort((a, b) => a.no.localeCompare(b.no));
const summary = done.map((x) => ({ no: x.no, ok: !!x.result?.engine?.ok, error: x.result?.engine?.error ?? (x.result ? null : `작업자 끝 코드 ${x.code}`), ms: x.result?.engine?.ms ?? x.ms,
  regions: x.result?.summary?.regions ?? null, regions_same: x.result?.summary?.regions_same ?? null, regions_same_but_minor: x.result?.summary?.regions_same_but_minor ?? null,
  diff_counts: x.result?.summary?.diff_counts ?? null, major_counts: x.result?.summary?.major_counts ?? null, op_failed: x.result?.replay?.failed?.length ?? null, pages: x.result?.document?.pages ?? null, name: x.result?.skill?.name ?? '' }));
fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 1) + '\n');
console.log('\n' + head); for (const x of done) console.log(row(x));
process.exit(0);
