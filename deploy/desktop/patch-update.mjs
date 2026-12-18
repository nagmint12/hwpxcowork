// [hwpx-cowork] 2026-12-02 Windows 앱 패치 업데이트 — GitHub 릴리스에서 바뀐 파일만 받는다.
// GitHub 최신 릴리스의 첨부 파일 두 개로 동작한다(서버 없음):
//   hwpx-cowork-patch.json            서명된 목록 { schema, body: "<JSON 글>", signature }
//   hwpx-cowork-patch-<판>-from-<기준>.bin  바뀐 payload 파일 묶음(gzip)
// 패치는 '전체 설치 판(기준) → 새 판'의 누적 차이다. 기준이 다르거나 Electron·런타임·앱 본체가 바뀐 판(full)은 설치 파일로 안내한다.
// 적용은 다음 실행의 맨 앞(서버를 띄우기 전)에서 한다 — 바뀌는 payload 파일은 지우지 않고 <프로필>/updates/backup-… 으로 옮기고,
// 하나라도 실패하면 옮긴 것을 되돌린다. 적용 기록은 payload 안(.hwpx-patch/applied.json)이라 전체 재설치 때 함께 사라진다(새 기준).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

export const PATCH_MANIFEST = 'hwpx-cowork-patch.json';
export const PATCH_APP = 'hwpx-cowork-windows';
// 서명용 비밀 열쇠는 저장소·묶음 밖에 둔다 — 공개 열쇠만 앱에 싣는다
export const PATCH_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA6Wu7a8ys5UYcvYIv7sDIfgzkDHJ798AR7XUHa3ExVEc=
-----END PUBLIC KEY-----
`;
const MAGIC = 'HWPXPATCH1\n';
const STATE_DIR = '.hwpx-patch';

export const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');

/** 판 비교: 0.7.10 > 0.7.9, 숫자 아닌 꼬리는 무시 */
export function compareVersion(a, b) {
  const pa = String(a).split(/[.-]/).map(n => Number.parseInt(n, 10) || 0);
  const pb = String(b).split(/[.-]/).map(n => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
}

/** payload 안의 상대 경로만 받는다(절대 경로·..·역슬래시·드라이브·적용 기록 폴더 거절) */
export function safePatchPath(rel) {
  if (typeof rel !== 'string' || !rel || rel.length > 400 || /[\\:\0]/.test(rel) || rel.startsWith('/')) return false;
  const parts = rel.split('/');
  return parts.every(p => p && p !== '.' && p !== '..') && parts[0] !== STATE_DIR;
}
function inside(root, rel) {
  if (!safePatchPath(rel)) throw new Error(`패치 경로가 올바르지 않습니다: ${rel}`);
  const full = path.resolve(root, ...rel.split('/'));
  if (!full.startsWith(path.resolve(root) + path.sep)) throw new Error(`패치 경로가 payload 밖입니다: ${rel}`);
  return full;
}

export function packPatch(entries) {
  const files = entries.map(e => ({ path: e.path, bytes: e.data.length, sha256: sha256(e.data) }));
  return zlib.gzipSync(Buffer.concat([Buffer.from(MAGIC + JSON.stringify({ files }) + '\n'), ...entries.map(e => e.data)]), { level: 9 });
}
export function unpackPatch(buffer) {
  const raw = zlib.gunzipSync(buffer);
  if (raw.subarray(0, MAGIC.length).toString() !== MAGIC) throw new Error('패치 파일 형식이 아닙니다.');
  const end = raw.indexOf(10, MAGIC.length);
  const { files } = JSON.parse(raw.subarray(MAGIC.length, end).toString());
  let at = end + 1;
  const out = files.map(f => { const data = raw.subarray(at, at + f.bytes); at += f.bytes; return { ...f, data }; });
  if (at !== raw.length) throw new Error('패치 파일 길이가 맞지 않습니다.');
  for (const f of out) if (sha256(f.data) !== f.sha256) throw new Error(`패치 안 파일이 손상되었습니다: ${f.path}`);
  return out;
}

export function signManifest(body, privateKeyPem) {
  const text = JSON.stringify(body);
  return { schema: 1, body: text, signature: crypto.sign(null, Buffer.from(text), privateKeyPem).toString('base64') };
}
export function verifyManifest(manifest, publicKeyPem = PATCH_PUBLIC_KEY) {
  if (manifest?.schema !== 1 || typeof manifest.body !== 'string' || typeof manifest.signature !== 'string') throw new Error('업데이트 목록 형식이 아닙니다.');
  if (!crypto.verify(null, Buffer.from(manifest.body), publicKeyPem, Buffer.from(manifest.signature, 'base64'))) throw new Error('업데이트 목록의 서명이 맞지 않습니다.');
  const body = JSON.parse(manifest.body);
  if (body.app !== PATCH_APP) throw new Error('이 앱의 업데이트 목록이 아닙니다.');
  return body;
}

/** 적용된 패치 판(없으면 null) */
export function appliedPatch(payload) {
  try { return JSON.parse(fs.readFileSync(path.join(payload, STATE_DIR, 'applied.json'), 'utf8')); } catch { return null; }
}
/** 지금 실제 판: 패치가 있으면 패치 판, 없으면 설치 판 */
export function effectiveVersion(appVersion, payload) {
  const applied = appliedPatch(payload);
  return applied && applied.base === appVersion ? applied.version : appVersion;
}

/** 'none' = 최신, 'full' = 설치 파일 필요, 'patch' = 패치로 됨 */
export function planPatch(body, { appVersion, current }) {
  if (compareVersion(body.version, current || appVersion) <= 0) return 'none';
  if (body.full || body.base !== appVersion) return 'full';
  return 'patch';
}

const updatesDir = profile => path.join(profile, 'updates');
const pendingFile = profile => path.join(updatesDir(profile), 'pending.json');
const unique = (dir, name) => { let out = path.join(dir, name); for (let i = 2; fs.existsSync(out) || fs.existsSync(out + '.part'); i++) out = path.join(dir, name + '-' + i); return out; };
const stamp = now => new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

/**
 * GitHub 최신 릴리스에서 목록을 읽고, 패치면 받아 검사한 뒤 <프로필>/updates 에 준비해 둔다(적용은 다음 실행).
 * 돌려줌: { action: 'none'|'full'|'patch'|'unknown', version?, notes?, bytes? }
 */
export async function downloadPatch({ repo, appVersion, payload, profile, fetchImpl = fetch, publicKey = PATCH_PUBLIC_KEY, now = new Date() }) {
  const get = async (url, ms) => {
    const response = await fetchImpl(url, { cache: 'no-store', redirect: 'follow', signal: AbortSignal.timeout(ms) });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`GitHub 응답 ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  };
  const listed = await get(`${repo}/releases/latest/download/${PATCH_MANIFEST}`, 20000);
  if (!listed) return { action: 'unknown' };
  const body = verifyManifest(JSON.parse(listed.toString('utf8')), publicKey);
  const current = effectiveVersion(appVersion, payload);
  const action = planPatch(body, { appVersion, current });
  const info = { action, version: body.version, notes: body.notes || '', current };
  if (action !== 'patch') return info;
  // 이미 같은 판을 받아 둔 상태면 다시 받지 않는다
  try { if (JSON.parse(fs.readFileSync(pendingFile(profile), 'utf8')).version === body.version) return { ...info, bytes: body.bytes, ready: true }; } catch { /* 없음 */ }
  const asset = await get(`${repo}/releases/download/${encodeURIComponent(body.tag)}/${encodeURIComponent(body.asset)}`, 10 * 60000);
  if (!asset) throw new Error('패치 파일을 찾지 못했습니다.');
  if (asset.length !== body.bytes || sha256(asset) !== body.sha256) throw new Error('받은 패치 파일이 목록과 다릅니다.');
  const files = unpackPatch(asset);
  const want = new Map(body.files.map(f => [f.path, f.sha256]));
  if (files.length !== want.size || files.some(f => want.get(f.path) !== f.sha256)) throw new Error('패치 파일 내용이 목록과 다릅니다.');
  for (const rel of [...want.keys(), ...(body.removed || [])]) if (!safePatchPath(rel)) throw new Error(`패치 경로가 올바르지 않습니다: ${rel}`);
  // 임시 폴더에 풀고 이름 바꾸기로 준비 완료(중간에 끊겨도 반쯤 준비된 패치는 쓰지 않는다)
  fs.mkdirSync(updatesDir(profile), { recursive: true });
  const staged = unique(updatesDir(profile), `staged-${body.version}-${stamp(now)}`);
  const temp = `${staged}.part`;
  fs.mkdirSync(temp, { recursive: true });
  for (const f of files) { const to = inside(temp, f.path); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, f.data); }
  fs.renameSync(temp, staged);
  const pending = { version: body.version, base: body.base, tag: body.tag, staged, files: body.files, removed: body.removed || [], notes: body.notes || '', at: now.toISOString() };
  fs.writeFileSync(`${pendingFile(profile)}.tmp`, JSON.stringify(pending, null, 1));
  fs.renameSync(`${pendingFile(profile)}.tmp`, pendingFile(profile));
  return { ...info, bytes: body.bytes, ready: true };
}

const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * 받아 둔 패치를 적용한다 — 앱 시작 맨 앞(서버·실행기를 띄우기 전)에서만 부른다.
 * 돌려줌: null(받아 둔 패치 없음) | { ok: true, version, backup } | { ok: false, version, error, backup } | { skipped: true, reason }
 */
export function applyPendingPatch({ profile, payload, appVersion, now = new Date(), retries = 20, retryMs = 250, rename = fs.renameSync, copy = fs.copyFileSync }) {
  let pending;
  try { pending = JSON.parse(fs.readFileSync(pendingFile(profile), 'utf8')); } catch { return null; }
  const backup = unique(updatesDir(profile), `backup-${pending.version}-${stamp(now)}`);   // 같은 초에도 앞 보관 폴더를 덮지 않는다
  fs.mkdirSync(backup, { recursive: true });
  const park = (name) => { try { rename(pendingFile(profile), path.join(backup, name)); } catch { /* 다음 실행에서 다시 본다 */ } };
  const current = effectiveVersion(appVersion, payload);
  if (pending.base !== appVersion || compareVersion(pending.version, current) <= 0) {
    park('pending-skipped.json');
    return { skipped: true, reason: pending.base !== appVersion ? `설치 판(${appVersion})이 패치 기준(${pending.base})과 다릅니다.` : '이미 같은 판이거나 더 새 판입니다.' };
  }
  const retry = (fn) => {
    for (let attempt = 0; ; attempt++) {
      try { return fn(); } catch (error) {
        if (attempt >= retries || !['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
        sleep(retryMs);
      }
    }
  };
  const journal = [];
  const mv = (from, to) => { fs.mkdirSync(path.dirname(to), { recursive: true }); retry(() => rename(from, to)); journal.push({ from, to }); };
  const previous = appliedPatch(payload);
  try {
    // 1) 앞 패치를 거둬 기준 상태로(앞 패치 파일은 backup/undo 로, 기준 파일은 앞 보관 폴더에서 제자리로)
    if (previous && previous.base === appVersion && previous.backup) {
      for (const rel of [...previous.files.map(f => f.path), ...(previous.removed || [])]) {
        const cur = inside(payload, rel);
        if (fs.existsSync(cur)) mv(cur, inside(path.join(backup, 'undo'), rel));
        const base = inside(path.join(previous.backup, 'base'), rel);
        if (fs.existsSync(base)) mv(base, cur);
      }
    }
    // 2) 새 패치: 기준 파일은 backup/base 로 옮기고 받은 파일을 넣는다, 지울 파일도 backup/base 로 옮기기만
    for (const f of pending.files) {
      const cur = inside(payload, f.path);
      if (fs.existsSync(cur)) mv(cur, inside(path.join(backup, 'base'), f.path));
      fs.mkdirSync(path.dirname(cur), { recursive: true });
      retry(() => copy(inside(pending.staged, f.path), cur));
      journal.push({ copied: cur, rel: f.path });
    }
    for (const rel of pending.removed) {
      const cur = inside(payload, rel);
      if (fs.existsSync(cur)) mv(cur, inside(path.join(backup, 'base'), rel));
    }
    for (const f of pending.files) if (sha256(fs.readFileSync(inside(payload, f.path))) !== f.sha256) throw new Error(`적용한 파일이 목록과 다릅니다: ${f.path}`);
    const stateDir = path.join(payload, STATE_DIR);
    fs.mkdirSync(stateDir, { recursive: true });
    if (previous) fs.writeFileSync(path.join(backup, 'applied-previous.json'), JSON.stringify(previous, null, 1));
    const applied = { version: pending.version, base: pending.base, tag: pending.tag, backup, files: pending.files, removed: pending.removed, at: now.toISOString() };
    fs.writeFileSync(path.join(stateDir, 'applied.json.tmp'), JSON.stringify(applied, null, 1));
    fs.renameSync(path.join(stateDir, 'applied.json.tmp'), path.join(stateDir, 'applied.json'));
    park('pending.json');
    try { rename(pending.staged, path.join(backup, 'staged')); } catch { /* 받은 파일은 남아도 된다 */ }
    return { ok: true, version: pending.version, backup };
  } catch (error) {
    // 되돌리기: 넣은 파일은 backup/failed 로 옮기고(지우지 않음), 옮긴 것은 거꾸로 제자리로
    const left = [];
    for (const step of journal.reverse()) {
      try {
        if (step.copied) { const to = inside(path.join(backup, 'failed'), step.rel); fs.mkdirSync(path.dirname(to), { recursive: true }); retry(() => rename(step.copied, to)); }
        else retry(() => rename(step.to, step.from));
      } catch (undoError) { left.push(`${step.copied || step.from}: ${undoError.code || undoError.message}`); }
    }
    park('pending-failed.json');   // 같은 패치를 매번 다시 시도하지 않는다 — 다음 확인 때 다시 받는다
    return { ok: false, version: pending.version, error: error.code ? `${error.code} ${error.path || ''}`.trim() : error.message, backup, notRestored: left };
  }
}
