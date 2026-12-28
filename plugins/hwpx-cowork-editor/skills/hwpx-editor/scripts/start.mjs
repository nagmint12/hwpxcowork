// Hwpx Cowork Editor 준비 — 편집 엔진을 받아 확인하고 풀어, 부르는 법을 알려 준다.
//   node start.mjs [--dir <둘 폴더>] [--from <주소 또는 폴더>]
// 플러그인의 파일은 클라우드 작업의 디스크에 놓이지 않으므로, 엔진은 공개 저장소의 릴리스(codex-plugin)에서 받는다.
// latest.json 이 지금 판의 파일 이름·크기·SHA-256 을 알려 준다 → 새 판을 내면 플러그인을 다시 올리지 않아도 따라온다.
// 이미 받은 판이면 다시 받지 않고, 연결이 안 되면 받아 둔 판을 쓴다. 문서는 어디로도 보내지 않는다(받기만 한다).
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const SOURCE = 'https://github.com/nagmint12/hwpxcowork/releases/download/codex-plugin';
const FOLDER = '.hwpx-cowork-editor'; const MARK = 'engine.json';
const option = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const from = (option('--from') || SOURCE).replace(/[\\/]+$/, '');
class Stop extends Error {}

/** 파일 하나 받기. 회사 망·클라우드의 프록시 설정을 그대로 따르는 curl 을 먼저 쓴다 */
async function get(name) {
  if (!/^https?:/.test(from)) return fs.readFileSync(path.join(from, name));
  const url = `${from}/${name}`;
  try { return execFileSync('curl', ['-fsSL', '--retry', '2', '--connect-timeout', '20', '--max-time', '300', url], { maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) {
    if (e.code !== 'ENOENT') throw new Error(`${url} — ${String(e.stderr || e.message).trim()}`);
  }
  const r = await fetch(url); if (!r.ok) throw new Error(`${url} — HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

/** 둘 자리: 사용자 폴더 → 임시 폴더 → 작업 폴더. 남이 만든 폴더는 쓰지 않는다 */
function places() {
  const given = option('--dir'); if (given) return [path.resolve(given)];
  let home = null; try { home = os.homedir(); } catch { /* 계정 정보가 없는 환경 */ }
  return [...new Set([home, os.tmpdir(), '/dev/shm', process.cwd()].filter((d) => d && fs.existsSync(d)).map((d) => path.join(d, FOLDER)))];
}
const mine = (d) => { const s = fs.lstatSync(d); return s.isDirectory() && (!process.getuid || s.uid === process.getuid()); };
const usable = (d) => {
  try { fs.mkdirSync(d, { recursive: true, mode: 0o700 }); if (!mine(d)) return false; const t = path.join(d, `.w${process.pid}`); fs.writeFileSync(t, ''); fs.unlinkSync(t); return true; } catch { return false; }
};
const main = (dir) => path.join(dir, 'scripts', 'hwpx.mjs');
/** 다 풀린 판들(새 것부터) */
function ready() {
  const found = [];
  for (const base of places()) {
    try {
      if (!mine(base)) continue;
      for (const v of fs.readdirSync(base)) { const dir = path.join(base, v); const mark = path.join(dir, MARK); if (fs.existsSync(mark) && fs.existsSync(main(dir))) found.push({ dir, ...JSON.parse(fs.readFileSync(mark, 'utf8')) }); }
    } catch { /* 없는 자리 */ }
  }
  return found.sort((a, b) => String(b.version).localeCompare(String(a.version), 'en', { numeric: true }));
}

/** ZIP 풀기(우리 빌드가 만든 꼴: 저장·deflate). 폴더 밖으로 나가는 이름은 거절한다 */
function unzip(bytes, to) {
  let end = bytes.length - 22; while (end >= 0 && bytes.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('ZIP 이 아닙니다');
  let at = bytes.readUInt32LE(end + 16);
  for (let n = bytes.readUInt16LE(end + 10); n > 0; n--) {
    if (bytes.readUInt32LE(at) !== 0x02014b50) throw new Error('ZIP 목록이 깨졌습니다');
    const method = bytes.readUInt16LE(at + 10); const size = bytes.readUInt32LE(at + 20); const nameLen = bytes.readUInt16LE(at + 28); const local = bytes.readUInt32LE(at + 42);
    const name = bytes.toString('utf8', at + 46, at + 46 + nameLen);
    at += 46 + nameLen + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
    if (name.endsWith('/')) continue;
    const file = path.resolve(to, name); if (!file.startsWith(path.resolve(to) + path.sep)) throw new Error(`폴더 밖의 이름: ${name}`);
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28); const raw = bytes.subarray(start, start + size);
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, method === 0 ? raw : zlib.inflateRawSync(raw));
  }
}

async function install(latest) {
  const base = places().find(usable); if (!base) throw new Stop(`쓸 수 있는 폴더가 없습니다: ${places().join(' · ')}`);
  const bytes = await get(latest.file); const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  if (bytes.length !== latest.size || sha !== latest.sha256) throw new Stop(`받은 엔진이 알려진 값과 다릅니다(크기 ${bytes.length}/${latest.size}, SHA-256 ${sha.slice(0, 16)}/${latest.sha256.slice(0, 16)}). 쓰지 않고 멈춥니다`);
  const dir = path.join(base, latest.version); const part = `${dir}.part${process.pid}`;
  try {
    unzip(bytes, part); fs.writeFileSync(path.join(part, MARK), JSON.stringify({ version: latest.version, sha256: sha }));
    if (fs.existsSync(dir)) fs.renameSync(dir, `${dir}.old${Date.now()}`);   // 같은 판인데 내용이 바뀐 것
    fs.renameSync(part, dir);
  } catch (e) { fs.rmSync(part, { recursive: true, force: true }); if (!fs.existsSync(main(dir))) throw e; }   // 다른 작업이 먼저 풀었으면 그것을 쓴다
  return { dir, version: latest.version };
}

async function start() {
  if (Number(process.versions.node.split('.')[0]) < 20) throw new Stop(`Node.js 20 이상이 필요합니다(지금 ${process.version})`);
  const have = ready(); let use = null; let latest = null;
  try { latest = JSON.parse((await get('latest.json')).toString('utf8')); } catch (e) {
    if (!have.length) throw new Stop(`엔진을 받지 못했습니다: ${e.message}`);
    use = have[0]; console.log(`새 판을 확인하지 못해 받아 둔 ${use.version} 을 씁니다`);
  }
  if (latest) {
    if (latest.schema !== 1 || !/^\d+\.\d+\.\d+$/.test(latest.version) || !/^[\w.-]+\.zip$/.test(latest.file) || !/^[0-9a-f]{64}$/.test(latest.sha256)) throw new Stop('이 플러그인이 모르는 꼴의 판입니다 — 플러그인을 새 ZIP 으로 다시 올려야 합니다');
    use = have.find((h) => h.sha256 === latest.sha256) || await install(latest);
  }
  const cli = main(use.dir); const check = execFileSync(process.execPath, [cli, 'check'], { encoding: 'utf8' });
  if (!JSON.parse(check).ok) throw new Stop(`엔진 점검에서 빠진 파일이 있습니다:\n${check}`);
  let node = process.execPath; try { if (execFileSync('node', ['-v'], { encoding: 'utf8' }).trim() === process.version) node = 'node'; } catch { /* PATH 에 없다 — 전체 경로로 알린다 */ }
  const q = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s}'`); const p = (s) => (process.platform === 'win32' ? s.replaceAll('\\', '/') : s);
  console.log(`준비됨: Hwpx Cowork Editor ${use.version}\n명령: ${q(p(node))} ${q(p(cli))} <명령>\n안내: ${p(path.join(use.dir, 'GUIDE.md'))}\n이제 안내 파일을 끝까지 읽고 그 순서대로 한다. 안내의 $H 는 위 '명령' 줄에서 <명령> 앞까지다.`);
}
start().catch((e) => { console.error(`준비하지 못했습니다: ${e instanceof Stop ? e.message : e.stack}`); process.exitCode = 1; });
