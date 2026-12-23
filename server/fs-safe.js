// 지우기·복사 도우미. Node 24.11 의 Windows fs.rmSync(·rmdirSync recursive)와 폴더를 복사하는 fs.cpSync 는 경로에 한글 등 비ASCII 가 있으면
// try/catch 로 못 잡는 강제 종료(0xC0000409)로 프로세스를 죽인다(24.22·22.x 는 정상, 2026-10-30·cpSync 는 2026-12-24 실측 — fs.promises.rm·cp 는 괜찮다).
// 서버를 '바탕 화면\새 폴더'·한글 사용자 폴더에 풀어도 문서 삭제·기록 정리에서 죽지 않게 unlink·rmdir·copyFile 만 쓴다.
// server/·engine/ 에서는 rmSync·cpSync 를 직접 부르지 않는다(시험 tests/server_crash_guard.test.mjs ④)
import fs from 'node:fs';
import path from 'node:path';

/** 파일 하나 지우기 — 없으면 조용히 넘어간다(rmSync force 와 같음) */
export function removeFile(file) {
  try { fs.unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

/** 폴더(또는 파일)를 통째로 지우기 — 없으면 조용히 넘어간다. 심볼릭 링크는 따라가지 않고 링크만 지운다 */
export function removeTree(target) {
  let stat;
  try { stat = fs.lstatSync(target); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
  if (!stat.isDirectory()) { removeFile(target); return; }
  for (const name of fs.readdirSync(target)) removeTree(path.join(target, name));
  fs.rmdirSync(target);
}

/** 폴더를 통째로 새 자리에 복사 — to 가 이미 있으면 던진다. 심볼릭 링크는 따라가지 않고 링크로 만든다 */
export function copyTree(from, to) {
  fs.mkdirSync(to);
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name); const b = path.join(to, e.name);
    if (e.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(a), b);
    else if (e.isDirectory()) copyTree(a, b);
    else fs.copyFileSync(a, b, fs.constants.COPYFILE_EXCL);
  }
}
