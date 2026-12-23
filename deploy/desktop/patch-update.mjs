// [hwpx-cowork] 2026-12-02 Windows 앱 패치 업데이트 — GitHub 릴리스에서 바뀐 파일만 받는다.
// GitHub 최신 릴리스의 첨부 파일 두 개로 동작한다(서버 없음):
//   hwpx-cowork-patch.json            서명된 목록 { schema: 1, body: "<JSON 글>", signature(Ed25519), signature_mldsa(ML-DSA-65) }
//   hwpx-cowork-patch-<판>-from-<기준>.bin  바뀐 payload 파일 묶음(gzip)
// 패치는 '전체 설치 판(기준) → 새 판'의 누적 차이다. 기준이 다르거나 Electron·런타임·앱 본체가 바뀐 판(full)은 설치 파일로 안내한다.
// 2026-12-24: 설치 파일이 필요한 판도 목록의 installer(이름·크기·해시)를 보고 앱이 받아 확인한 뒤 사용자가 누르면 설치 창을 연다(downloadInstaller).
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
// [hwpx-cowork] 2026-12-07 두 번째 서명 ML-DSA-65(NIST FIPS 204, 양자 내성) — 2026-12 Anthropic·OpenAI·미 정부 성명이 고전 공개키 암호의
// 약점과 PQC 이전을 알렸다. 목록은 Ed25519 와 ML-DSA-65 **두 서명이 모두** 맞아야 받는다(한쪽이 뚫려도 위조 패치를 막는다).
// 옛 앱(0.7.9 이하)은 schema 1 의 Ed25519 signature 만 보고 새 칸 signature_mldsa 를 무시하므로 같은 목록을 함께 읽는다 — schema 를 올리지 않는다.
// Electron 43.8.10(BoringSSL)에서 ML-DSA-65 검증을 실측했다(SLH-DSA 는 그 Electron 에 없다). Electron 을 바꾸면 scripts/check-patch-signature-electron.mjs.
export const PATCH_SIGNATURE_PQ = 'ml-dsa-65';
export const PATCH_PUBLIC_KEY_MLDSA = `-----BEGIN PUBLIC KEY-----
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
he/4EYLn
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

const keyType = (key, make) => { try { return make(key).asymmetricKeyType; } catch { return null; } };
/** 같은 목록 글에 Ed25519 와 ML-DSA-65 로 두 번 서명한다(두 열쇠 모두 필요) */
export function signManifest(body, privateKeyPem, pqPrivateKeyPem) {
  if (keyType(privateKeyPem, crypto.createPrivateKey) !== 'ed25519') throw new Error('첫 서명 열쇠는 Ed25519 비밀 열쇠여야 합니다.');
  if (keyType(pqPrivateKeyPem, crypto.createPrivateKey) !== PATCH_SIGNATURE_PQ) throw new Error('두 번째 서명 열쇠는 ML-DSA-65 비밀 열쇠여야 합니다(--pq-key).');
  const text = Buffer.from(JSON.stringify(body));
  return { schema: 1, body: text.toString(), signature: crypto.sign(null, text, privateKeyPem).toString('base64'),
    signature_mldsa: crypto.sign(null, text, pqPrivateKeyPem).toString('base64') };
}
export function verifyManifest(manifest, publicKeyPem = PATCH_PUBLIC_KEY, pqPublicKeyPem = PATCH_PUBLIC_KEY_MLDSA) {
  if (manifest?.schema !== 1 || typeof manifest.body !== 'string' || typeof manifest.signature !== 'string') throw new Error('업데이트 목록 형식이 아닙니다.');
  if (typeof manifest.signature_mldsa !== 'string') throw new Error('업데이트 목록에 두 번째(ML-DSA) 서명이 없습니다.');
  if (keyType(pqPublicKeyPem, crypto.createPublicKey) !== PATCH_SIGNATURE_PQ) throw new Error('앱의 두 번째 공개 열쇠가 ML-DSA-65 가 아닙니다.');
  const text = Buffer.from(manifest.body);
  if (!crypto.verify(null, text, publicKeyPem, Buffer.from(manifest.signature, 'base64'))) throw new Error('업데이트 목록의 서명이 맞지 않습니다.');
  if (!crypto.verify(null, text, pqPublicKeyPem, Buffer.from(manifest.signature_mldsa, 'base64'))) throw new Error('업데이트 목록의 두 번째(ML-DSA) 서명이 맞지 않습니다.');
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
export async function downloadPatch({ repo, appVersion, payload, profile, fetchImpl = fetch, publicKey = PATCH_PUBLIC_KEY, pqPublicKey = PATCH_PUBLIC_KEY_MLDSA, now = new Date() }) {
  const get = async (url, ms) => {
    const response = await fetchImpl(url, { cache: 'no-store', redirect: 'follow', signal: AbortSignal.timeout(ms) });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`GitHub 응답 ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  };
  const listed = await get(`${repo}/releases/latest/download/${PATCH_MANIFEST}`, 20000);
  if (!listed) return { action: 'unknown' };
  const body = verifyManifest(JSON.parse(listed.toString('utf8')), publicKey, pqPublicKey);
  const current = effectiveVersion(appVersion, payload);
  const action = planPatch(body, { appVersion, current });
  const info = { action, version: body.version, notes: body.notes || '', current };
  if (action === 'full') { const installer = installerInfo(body); if (installer) info.installer = installer; }
  if (action === 'none') cleanInstallers(profile);   // 설치를 마친 판의 설치 파일(약 250MB)은 더 쓰지 않는다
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

/** 목록에 실린 설치 파일(없거나 꼴이 다르면 null — 그때는 내려받기 페이지로 안내한다) */
export function installerInfo(body) {
  const i = body?.installer;
  if (!i || typeof body.tag !== 'string' || !body.tag) return null;
  if (typeof i.asset !== 'string' || !/^HwpxCowork-Setup-[0-9A-Za-z._-]{1,80}\.exe$/.test(i.asset)) return null;
  if (!Number.isSafeInteger(i.bytes) || i.bytes <= 0 || i.bytes > 2 ** 31 || typeof i.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(i.sha256)) return null;
  return { tag: body.tag, asset: i.asset, bytes: i.bytes, sha256: i.sha256 };
}
const installerDir = profile => path.join(updatesDir(profile), 'installer');
/** 받은 설치 파일이 서명된 목록과 같은지 — 받은 직후와 실행 직전에 모두 본다 */
export async function checkInstaller(file, installer) {
  const hash = crypto.createHash('sha256'); let bytes = 0;
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 1 << 20 })) { hash.update(chunk); bytes += chunk.length; }
  if (bytes !== installer.bytes || hash.digest('hex') !== installer.sha256) throw new Error('설치 파일이 서명된 목록과 다릅니다.');
}
/** 이 앱이 받아 둔 설치 파일만 지운다(keep 빼고). 쓰는 중이면 남겨 두고 다음에 다시 본다 */
export function cleanInstallers(profile, keep = '') {
  let names = [];
  try { names = fs.readdirSync(installerDir(profile)); } catch { return; }
  for (const name of names) if (name !== keep && /^HwpxCowork-Setup-[0-9A-Za-z._-]+\.exe(\.part)?$/.test(name)) { try { fs.unlinkSync(path.join(installerDir(profile), name)); } catch { /* 다음에 */ } }
}
/**
 * 설치 파일을 <프로필>/updates/installer 에 받아 크기·해시를 확인하고 그 경로를 돌려준다. 이미 받아 둔 같은 파일은 다시 받지 않는다.
 * onProgress(0~1), signal 로 멈춤, stallMs 동안 아무것도 오지 않으면 멈춘다(느린 연결을 위해 전체 시간은 재지 않는다).
 */
export async function downloadInstaller({ repo, installer, profile, fetchImpl = fetch, onProgress = () => {}, signal, stallMs = 60000 }) {
  const dir = installerDir(profile), file = path.join(dir, installer.asset), part = file + '.part';
  fs.mkdirSync(dir, { recursive: true });
  cleanInstallers(profile, installer.asset);
  if (fs.existsSync(file)) { try { await checkInstaller(file, installer); return file; } catch { fs.unlinkSync(file); } }
  const stop = new AbortController(); let timer;
  const alive = () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(new Error('설치 파일을 받다가 연결이 멈췄습니다.')), stallMs); };
  const cancel = () => stop.abort(signal.reason);
  if (signal?.aborted) throw signal.reason; signal?.addEventListener('abort', cancel, { once: true });
  let out = null;
  try {
    alive();
    const response = await fetchImpl(`${repo}/releases/download/${encodeURIComponent(installer.tag)}/${encodeURIComponent(installer.asset)}`, { cache: 'no-store', redirect: 'follow', signal: stop.signal });
    if (!response.ok || !response.body) throw new Error(`설치 파일을 받지 못했습니다(GitHub 응답 ${response.status}).`);
    out = await fs.promises.open(part, 'w');
    let bytes = 0;
    for await (const chunk of response.body) {
      alive(); bytes += chunk.length;
      if (bytes > installer.bytes) throw new Error('받은 설치 파일이 목록보다 큽니다.');
      await out.write(chunk); onProgress(bytes / installer.bytes);
    }
    await out.close(); out = null;
    await checkInstaller(part, installer);
    fs.renameSync(part, file);
    return file;
  } catch (error) {
    try { await out?.close(); } catch { /* 이미 닫힘 */ }
    try { fs.unlinkSync(part); } catch { /* 없음 */ }
    throw stop.signal.aborted && stop.signal.reason instanceof Error ? stop.signal.reason : error;
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', cancel); }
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
