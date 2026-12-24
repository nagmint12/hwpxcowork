// 가짜 빌드·가짜 GitHub·시험 열쇠 — Windows 앱 업데이트 시험(tests/desktop_patch.test.mjs · desktop_from_asar.test.mjs)이 함께 쓴다
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { buildUpdate } from '../../scripts/make-desktop-patch.mjs';
import { APP_DIR, writeAppFiles } from '../../scripts/desktop-files.mjs';
import { PATCH_MANIFEST, downloadUpdate, sha256 } from '../../deploy/desktop/patch-update.mjs';
import { copyTree, removeTree } from '../../server/fs-safe.js';   // fs.cpSync·rmSync 는 한글 경로에서 Node 24.11 을 죽인다

export const pair = (type) => { const k = crypto.generateKeyPairSync(type); return [k.privateKey.export({ type: 'pkcs8', format: 'pem' }), k.publicKey.export({ type: 'spki', format: 'pem' })]; };
// 시험 열쇠 두 벌: Ed25519 + ML-DSA-65(2026-12-07 두 겹 서명)
export const keys = () => { const [priv, pub] = pair('ed25519'); const [pqPriv, pqPub] = pair('ml-dsa-65'); return { priv, pub, pqPriv, pqPub }; };
export const KEYS = keys(), SIGN = { keyPem: KEYS.priv, pqKeyPem: KEYS.pqPriv, publicKey: KEYS.pub, pqPublicKey: KEYS.pqPub }, OPEN = { publicKey: KEYS.pub, pqPublicKey: KEYS.pqPub };
export const REPO = 'https://github.com/example/repo';
export const put = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); };
export const work = async (t, name = '업데이트 시험') => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), `hwpx ${name} `)); t.after(() => removeTree(dir)); return dir; };   // 한글·빈칸이 든 경로

/** 구역 둘(.text·.rsrc)짜리 작은 exe — 판 번호가 든 .rsrc 만 다르면 같은 Electron 으로 본다 */
export function exe(code, resource) {
  const data = Buffer.alloc(512); data.writeUInt32LE(0x80, 0x3c); data.write('PE\0\0', 0x80, 'latin1'); data.writeUInt16LE(2, 0x86);
  [['.text', 256, code], ['.rsrc', 384, resource]].forEach(([name, at, text], i) => { const o = 0x98 + i * 40; data.write(name, o, 'latin1'); data.writeUInt32LE(64, o + 16); data.writeUInt32LE(at, o + 20); data.write(text, at, 'latin1'); });
  return data;
}
export const noise = (seed, bytes) => { const out = []; for (let i = 0; i * 32 < bytes; i++) out.push(crypto.createHash('sha256').update(seed + i).digest()); return Buffer.concat(out).subarray(0, bytes); };   // 압축되지 않는 내용
export const ENGINE = noise('engine', 700_000);
export const BASE = { 'payload/app/server/index.js': 'server-v1', 'payload/app/scripts/old.mjs': 'old', 'payload/app/web/app-aaa/ui.js': noise('ui', 40_000), 'payload/app/vendor/engine.wasm': ENGINE, 'runtime/node.exe': 'node-v1',
  'app/start.mjs': 'start-v1', 'app/main.mjs': 'main-v1', 'app/file-swap.mjs': 'swap-v1' };
/** 빌드 폴더 하나. changes: 경로 → 내용(null 이면 뺀다) */
export function build(root, version, changes = {}, { electron = 'electron-43', setup = null } = {}) {
  const appDir = path.join(root, APP_DIR), files = { ...BASE, 'app/package.json': JSON.stringify({ name: 'hwpx', version }), ...changes };
  put(path.join(appDir, 'Hwpx Cowork.exe'), exe(electron, `version ${version}`)); put(path.join(appDir, 'ffmpeg.dll'), 'dll');
  for (const [rel, data] of Object.entries(files)) if (data !== null) put(path.join(appDir, 'resources', ...rel.split('/')), data);
  writeAppFiles(appDir, version);
  const info = { version };
  if (setup) { const file = `HwpxCowork-Setup-${version}-20261230.exe`; put(path.join(root, 'installer', file), setup); info.installer = { file, bytes: Buffer.byteLength(setup), sha256: sha256(setup) }; }
  put(path.join(root, 'BUILD-INFO.json'), JSON.stringify(info));
  return root;
}
export const release = (target, out, more = {}) => buildUpdate({ target, tag: 'windows-app-test', out, ...SIGN, ...more });
/** 설치된 앱 = 빌드의 앱 폴더 사본. 그 resources 를 돌려준다 */
export function install(from, to) { copyTree(path.join(from, APP_DIR), to); return path.join(to, 'resources'); }
export function tree(dir) {
  const out = {};
  (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name), rel = path.relative(dir, p).split(path.sep).join('/'); if (rel === 'update') continue; if (e.isDirectory()) { if (!fs.readdirSync(p).length) out[rel + '/'] = 'empty'; walk(p); } else out[rel] = sha256(fs.readFileSync(p)); } })(dir);
  return out;
}
/** 가짜 GitHub: latest/download/<목록> 과 download/<태그>/<파일>. log 에 [이름, 보낸 바이트]. ranges=false 면 구간을 모르는 프록시처럼 통째로 */
export function github(dir, { ranges = true, log = [], answer = null } = {}) {
  return async (url, init = {}) => {
    const name = decodeURIComponent(url.split('/').pop()), file = path.join(dir, name);
    if (!(url === `${REPO}/releases/latest/download/${PATCH_MANIFEST}` || url.startsWith(`${REPO}/releases/download/windows-app-test/`)) || !fs.existsSync(file)) return new Response('Not Found', { status: 404 });
    const data = fs.readFileSync(file), want = /^bytes=(\d+)-(\d+)$/.exec(init.headers?.Range || ''), special = answer?.({ name, data, want, init }); if (special) return special;
    if (!want || !ranges) { log.push([name, data.length]); return new Response(data); }
    const part = data.subarray(Number(want[1]), Number(want[2]) + 1); log.push([name, part.length]);
    return new Response(part, { status: 206, headers: { 'content-range': `bytes ${want[1]}-${want[2]}/${data.length}` } });
  };
}
export const check = (resources, profile, fetchImpl, more = {}) => downloadUpdate({ repo: REPO, resources, profile, appVersion: '0.0.0', fetchImpl, waitMs: 1, ...OPEN, ...more });
export const sent = log => log.filter(([name]) => name.endsWith('.bin')).reduce((n, [, bytes]) => n + bytes, 0);
