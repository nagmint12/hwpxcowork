// [hwpx-cowork] 2026-12-24 tests/doc_workers.test.mjs 받침 — 문서 작업자가 뜨는 단계(준비됨을 알리기 전)에서 고장 난다(서버 코드는 바꾸지 않고 --import 로 끼운다)
//   DW_START = crash(늘 뜨다 죽음) · hang(늘 뜨다 멈춤) · hang-first(첫 번째만 멈춤 — DW_MARK 파일로 센다) · late(DW_MARK 파일이 생길 때까지 늦음) · no-thread(처음 두 번은 스레드를 만들지 못함)
//              die-then-crash(첫 번째는 잘 뜨고 'DIE' 메모에서 죽음, 그 뒤로는 늘 뜨다 죽음)
import fs from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { isMainThread, workerData } from 'node:worker_threads';
const mode = process.env.DW_START; const mark = process.env.DW_MARK;
const forever = async () => { setInterval(() => {}, 1000); await new Promise(() => {}); };
if (!isMainThread && workerData?.activitySeq) {
  if (mode === 'crash') throw new Error('뜨다 죽음(시험)');
  if (mode === 'hang') await forever();
  if (mode === 'hang-first') { let first = true; try { fs.writeFileSync(mark, '', { flag: 'wx' }); } catch { first = false; } if (first) await forever(); }
  if (mode === 'die-then-crash') {
    try { fs.writeFileSync(mark, '', { flag: 'wx' }); } catch { throw new Error('다시 뜨다 죽음(시험)'); }
    const { HwpxDoc } = await import('../../engine/doc.js'); const add = HwpxDoc.prototype.addMemo; HwpxDoc.prototype.addMemo = function (...a) { if (JSON.stringify(a).includes('DIE')) process.exit(7); return add.apply(this, a); };
  }
  if (mode === 'late') while (!fs.existsSync(mark)) await new Promise((r) => setTimeout(r, 50));
}
if (isMainThread && mode === 'no-thread') {
  const threads = createRequire(import.meta.url)('node:worker_threads'); const Real = threads.Worker; let n = 0;
  threads.Worker = class extends Real {
    constructor(file, opts) { if (/doc-worker\.js$/.test(String(file)) && n++ < 2) throw Object.assign(new Error('Worker initialization failure: EAGAIN'), { code: 'ERR_WORKER_INIT_FAILED' }); super(file, opts); }
  };
  syncBuiltinESMExports();
}
