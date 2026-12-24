// [hwpx-cowork] 2026-12-24 Windows 앱의 파일 목록 — 만든 앱 폴더에 resources/app-files.json 을 넣는다(package-windows-desktop.mjs 가 부른다).
// 앱은 이 목록과 새 판의 목록(scripts/make-desktop-patch.mjs)을 견줘 바뀐 파일만 받는다(deploy/desktop/patch-update.mjs · file-swap.mjs).
//   files = resources 의 app(앱 본체)·payload(서버·편집기·엔진·화면)·runtime(Node) — 파일 단위로 업데이트되는 것
//   shell = 나머지(Electron 의 실행 파일과 그 라이브러리·자료)의 해시. 이것이 다른 판만 설치 파일이 필요하다
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { APP_LIST, hashFile } from '../deploy/desktop/file-swap.mjs';
import { appListText } from '../deploy/desktop/patch-update.mjs';

export const APP_DIR = path.join('app', 'Hwpx Cowork-win32-x64');
const EXE = 'Hwpx Cowork.exe';

function walk(root, dir = root, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(root, full, out); else if (entry.isFile()) out.push(path.relative(root, full).split(path.sep).join('/'));
  }
  return out.sort();
}
/** exe 의 내용 해시 — .rsrc 구역(판 번호·아이콘)은 뺀다: 판마다 그 자리 수십 바이트만 달라 227MB 를 통째로 받게 된다 */
export function exeHash(file) {
  const data = fs.readFileSync(file), pe = data.readUInt32LE(0x3c), hash = createHash('sha256');
  if (data.toString('latin1', pe, pe + 4) !== 'PE\0\0') throw new Error('Windows 실행 파일이 아닙니다: ' + file);
  const sections = data.readUInt16LE(pe + 6), table = pe + 24 + data.readUInt16LE(pe + 20);
  for (let at = table; at < table + sections * 40; at += 40) {
    const name = data.toString('latin1', at, at + 8).replace(/\0+$/, ''), start = data.readUInt32LE(at + 20);
    if (name !== '.rsrc') hash.update(name + '\n').update(data.subarray(start, start + data.readUInt32LE(at + 16)));
  }
  return hash.digest('hex');
}
/** Electron 부분(resources 밖의 모든 파일)의 해시 */
export function shellId(appDir) {
  const lines = walk(appDir).filter(rel => !rel.startsWith('resources/')).map(rel => `${rel} ${rel === EXE ? exeHash(path.join(appDir, rel)) : hashFile(path.join(appDir, rel))}`);
  if (!lines.some(line => line.startsWith(EXE + ' '))) throw new Error('앱 실행 파일이 없습니다: ' + appDir);
  return createHash('sha256').update(lines.join('\n')).digest('hex');
}
/** resources 의 폴더들에 든 파일: 경로 → { bytes, sha } */
export function readFiles(appDir, areas) {
  const resources = path.join(appDir, 'resources'), files = new Map();
  for (const area of areas) for (const rel of walk(path.join(resources, area))) {
    const file = path.join(resources, area, ...rel.split('/')); files.set(`${area}/${rel}`, { bytes: fs.statSync(file).size, sha: hashFile(file) });
  }
  return files;
}
/** 앱 폴더를 읽어 만든 목록 { version, shell, files: 경로 → { bytes, sha } } */
export function readAppFiles(appDir, version) {
  const files = readFiles(appDir, ['app', 'payload', 'runtime']);
  for (const need of ['app/package.json', 'app/start.mjs', 'app/main.mjs', 'app/file-swap.mjs', 'payload/app/server/index.js', 'runtime/node.exe']) if (!files.has(need)) throw new Error('앱에 빠진 파일: resources/' + need);
  return { version, shell: shellId(appDir), files };
}
/** 만든 앱 폴더에 목록을 넣는다(설치 프로그램을 만들기 전에) */
export function writeAppFiles(appDir, version) {
  const list = readAppFiles(appDir, version);
  fs.writeFileSync(path.join(appDir, 'resources', APP_LIST), appListText(list));
  return list;
}
