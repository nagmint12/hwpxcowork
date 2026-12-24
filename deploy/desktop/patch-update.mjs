// [hwpx-cowork] Windows 앱 업데이트 — GitHub 최신 릴리스에서 바뀐 파일만 받는다(2026-12-02 패치 → 2026-12-24 파일 단위로 고침).
// GitHub 릴리스의 첨부 파일로 동작한다(서버 없음):
//   hwpx-cowork-patch.json        서명된 목록 { schema: 1, body: "<JSON 글>", signature(Ed25519), signature_mldsa(ML-DSA-65) }
//   hwpx-cowork-files-<판>.bin    그 판의 모든 앱 파일. 앞에 파일 목록, 뒤에 파일마다 따로 압축한 내용 — 필요한 구간만 받는다(HTTP Range)
// 예전 패치는 '기준 설치 판 하나 → 새 판'의 차이라서 다른 판을 설치한 사람과 앱 본체(app.asar)가 바뀐 판은 늘 전체 설치였다.
// 이제는 설치된 파일 목록(app-files.json)과 새 판의 목록을 견줘 내용이 다른 파일만 받는다 — 어느 판에서든 되고, 앱 본체·Node 도 함께 바뀐다.
// 설치 파일이 필요한 때는 창 프로그램(Electron — 실행 파일과 그 라이브러리)이 바뀐 판뿐이다(목록의 shell 이 다름). 그때는 앱이 설치 파일을 받아 연다(downloadInstaller).
// 받은 파일은 file-swap.mjs 가 다음 실행의 맨 앞에서 넣는다. 0.9.2 이하의 앱은 같은 목록의 full·installer 칸만 읽는다(설치 파일로 한 번 올라온다).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { APP_LIST, MAX_FAILS, compareVersion, hashFile, inside, installedList, linkOrCopy, readState, safePath, storeDir, writeState } from './file-swap.mjs';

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
MIIHsjALBglghkgBZQMEAxIDggehAAFrNFya1NdAuhWWakqa+3+eI22vEdZsXlu3
6di3FPhTmp2poBjQCqUzdnLLpU3SSTMzgvRZQG6WYEHC7JJUQEMWf1PiNoruMQaP
fZoHj5zzt0O0RZ56JRAUULQ2WBhnqAqTVkmpU6nZeY4ke1ezPGftmE6/K5IvriA5
5QN4zLuV2VW8YLHBqMmll+olTG8MyoOmxQNpK9xRxUUMudrMkPSuqe0gyYyu1cAj
H02MHZIHFMAAlR0U1vxcL+pWNL8pKcWUnifBgfu0qgj3u1y93nxAwhBDTit1ZBLz
x5iTdVfpDXjHwiP8A6qEiHAVfdS0kSXiXQUr0ZKv2zaTd0zXP2rHGl3kNnqMEJcW
5ySTq2YMliZ4scqiasphl6Z3SzOCNZMPmn3nCTu3JgGxZ6gglY03HWbA1BEbBAqg
6QG9NqhCRBbZdzXDR+9Lpvo8M8sqMp6SZTAnzb/utJaLVGYXHYqRvGKH7uLoUJmD
GL+FFgWkZ0tKyDnr0fnOuFMsDEGqCi24BUx+piyRgjutLF9K9b5zYfYIfKVxVIKw
ISpgC3p3iyEApl3y84aJCflJhyHafdpsgSsmtlzP2Gh0wskvoHegI04lFMDdIt1K
xufQkUB3+04sOrteOlbPaEo2y4AbQ+2uILmk1Vv0QDumzf52FS+Z0ZlV2AqRGvYx
bG039JaAQ1SlUfZ+zNWWzx8qHSw6iy8hHAPvaUHVLjUHqifrF0misnpIAAWJFukY
4bQOY+ZZXH9JezttwgQ08ftP/vlrWIMvckTxR+3bEaGD8jNcWn57EjYc3sZa9L7v
kYf7/ST0T/mgSl8I/bBgUJQVCuWYKIr2+IO5IwmuRFLVcSkOES5UIQFhEG26qTMe
8FyqSq9rLEToB3lSxMO1D1yismq2W6jT1RTeh4BMljOjSFIXuTZTV6qgv7X9AQxP
T9RL9zYmm+oiNxgta3fhb3Xbd2PGfbucFGOqPpM4wb92XWDiUF3Brw5j0+t5zURp
hKu+4yKW4IbxnjyrUojBwlJgN88o/+Yp6zkVHAljBhEkxA2ouDHeFWUfe6Kr/3t0
1khMR/B2MpADR/JXDzjE9W2ECKr/IHk99fDuIYCm2NC48C3gTvMigi97bVq+IzLv
89yAO8aJXaTq/sHUfZKYYkoe/vBZxSp8XEWe1D7B9QE02htXijraAS2QjOcvwA+l
OhFJLc9UaWuUiN7L0T2/nyDs3A+8Mp6i6ew5Hsz14x//lveiNGx+MItSm9q3+LIg
RSmSxwa3v4NZEccky1OXZ//SmGHq0gcwFjML2aMUuy2n7+8JDpvrqvX2ygWC1rav
Su+NL0/xe/W32L/1C+5Nv6HPSAwcBIcdzC6VeWACvvU6ioCJQ0RFmET5IG28VjdJ
TGj8Mv/gP+qhidAzMKolWE7U5vBJcl5F9N3eqhr0z/2FPIrdbQNawlsbuBG6GU+z
HhzIKXal7UL884S55zMnbv3J9dHrPfwcADVbOp1fC+cwCOy5TcAjzUuR3fuF6K65
E3rGLvdBAvKK/w5CDnZnO/OMdruihA1e5fBCafeuWF7Xk6I65RtzGZoREkuwWbtv
P95Ingc7kYVYDdxpDpstky96+YFRXjlfj6VabekNlrr3kAAjXdOLe9QZKOP+WfzB
fQmU3GEo4E/kOT+BYfNURXnroS5uUwEkE9L3ib6DuK/2VHxzo7+yveEIuR7fzEVU
D8m9CCbo/yniIv3LH3z7T0Zu/ruDCpFIVY6G75tN26bYfG0FsWbdeDeGZZUbihfQ
IghSX3uhR9q5oih01kwB8nulKg2EWrQDcve81qnMXaxIfdFBKAEjNYHMqPuj/d4K
mc4jJRU5rk88CWEM+rkbFay7ySN4lqrjN8bTypjxk+tj7QMJ2ACSOB9RkU9F/8di
O2HKfhNmET8hDOHWDcq0RtfRl5zpZBhhn5tLPxisiFIb0Fkphy4THKQPGUSYZOTn
ZfLuKeaE3ntglC2HBJUBfiatYAs++hTDZNDr9QHbtdSjyLa7UOs4TN8s/bs8zNMW
9zOOwdrwRhlvNlvhGJF4YX0/N8NOdzk1QV9SgMNT42xv4MSljEVA8aeQj5detBSg
qJPfcTJqV6Vxy+WQhJozq13liD21dNZyUj+nCP0ARS3dZUZ9Segqg+kiDdPzUfYq
VYuzINVGnh3SvNDqtyxOS0P24SFoboiR2/tq0w1pPjpG9btWoqnD3e4wJKsUpcSA
ZE7XHudY85OTk1pWP/AIQPJc3z9AKhXBT9XomThj8nyJul1StkB2I1deVXSn+0uZ
LWnrB8OCXPxuLcUPFG9NALO9Uber6MrZhoGwzlIvK0duUhihnFMGhUIEULNIKejZ
Mnzeg5v8zTJLddRnIB83rArjhD0Ac2y9kTGSfQ+qsZqkm5LETiQGhEHGd624Lfg6
JepZAUiFDA/p8Qhxp8Ap7PyMSOrlfVRCeozqGGWo9WILqThgxaYUSoILZSG0lRTU
5OCa9JaoT6YGA8w7ZOcuzwMMlMAJsZ4zopbfIEqt6S9MNELComp1UCyJrn4FJ5AO
ALez216laHMKQzLhXK/UkJleR9S/hL1O6JIrtOACSm02hBpfyz/+AVe8jjdrj1Id
he/4EYLn
-----END PUBLIC KEY-----
`;
const unbrotli = promisify(zlib.brotliDecompress);

export const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');
export { compareVersion };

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

const updatesDir = profile => path.join(profile, 'updates');
const count = n => Number.isSafeInteger(n) && n >= 0;
const hex = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);

/** 목록에 실린 새 판의 파일 묶음(없거나 꼴이 다르면 null — 그때는 설치 파일로 안내한다) */
export function filesInfo(body) {
  const t = body?.tree, list = t?.list;
  if (!list || typeof body.tag !== 'string' || !body.tag || !/^hwpx-cowork-files-[0-9A-Za-z._-]{1,60}\.bin$/.test(t.asset)) return null;
  if (!hex(t.shell) || !hex(list.sha256) || !count(t.bytes) || !count(list.bytes) || !list.bytes || list.bytes > t.bytes) return null;
  return { tag: body.tag, asset: t.asset, bytes: t.bytes, shell: t.shell, list: { bytes: list.bytes, sha256: list.sha256 } };
}
/** 새 판의 파일 목록 글 → 경로마다 { bytes, sha, at, packed } (at = 목록 뒤에서 센 자리, packed 가 bytes 와 같으면 압축하지 않은 것) */
export function parseFileList(text, { version, shell, room }) {
  const list = JSON.parse(text), files = new Map();
  if (list.version !== version || list.shell !== shell || !Array.isArray(list.files)) throw new Error('업데이트 파일 목록이 이 판의 것이 아닙니다.');
  for (const [rel, bytes, sha, at, packed] of list.files) {
    if (!safePath(rel) || rel === APP_LIST || files.has(rel) || !hex(sha) || ![bytes, at, packed].every(count) || packed > bytes || at + packed > room) throw new Error(`업데이트 파일 목록이 올바르지 않습니다: ${rel}`);
    files.set(rel, { bytes, sha, at, packed });
  }
  if (!files.has('app/package.json')) throw new Error('업데이트 파일 목록에 앱 본체가 없습니다.');
  return files;
}
/** 설치된 파일의 목록 글(app-files.json) — 빌드(scripts/desktop-files.mjs)와 업데이트가 같은 꼴로 쓴다 */
export const appListText = ({ version, shell, files }) => JSON.stringify({ version, shell, files: [...files].map(([rel, f]) => [rel, f.bytes, f.sha]) });

/** 설치된 목록 → 새 목록에서 바꿀 것 { 경로: sha256 | null }. broken(경로, 크기) 이 true 면 목록은 같아도 다시 넣는다(백신이 격리한 파일 등) */
export function changedFiles(installed, next, broken = () => false) {
  const want = {};
  for (const [rel, f] of next) if (installed.files.get(rel)?.sha !== f.sha || broken(rel, f.bytes)) want[rel] = f.sha;
  for (const rel of installed.files.keys()) if (!next.has(rel)) want[rel] = null;
  return want;
}
/** 받을 자리를 요청 몇 개로 묶는다: 사이가 가까우면(gap) 함께 받고, 한 요청은 max 까지(파일 하나가 더 크면 그 파일만) */
export function planRanges(items, { gap = 256 * 1024, max = 8 * 1024 * 1024 } = {}) {
  const out = [];
  for (const item of [...items].sort((a, b) => a.at - b.at)) {
    const last = out.at(-1), end = item.at + item.packed;
    if (last && item.at - last.end <= gap && end - last.start <= max) { last.items.push(item); last.end = Math.max(last.end, end); } else out.push({ start: item.at, end, items: [item] });
  }
  return out;
}

/** 한동안 아무것도 오지 않으면 멈추는 신호(느린 연결을 위해 전체 시간은 재지 않는다) */
function stallGuard(signal, stallMs, message) {
  if (signal?.aborted) throw signal.reason;
  const stop = new AbortController(); let timer;
  const alive = () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(new Error(message)), stallMs); };
  const cancel = () => stop.abort(signal.reason);
  signal?.addEventListener('abort', cancel, { once: true }); alive();
  return { signal: stop.signal, alive, done: () => { clearTimeout(timer); signal?.removeEventListener('abort', cancel); }, reason: error => stop.signal.aborted && stop.signal.reason instanceof Error ? stop.signal.reason : error };
}
/** 묶음의 [start, end) 를 읽어 items 를 차례로 넘긴다. 구간 받기를 못 하는 프록시(응답 200)면 처음부터 읽으며 필요한 자리만 고른다 */
async function readRange({ url, start, end, items, onItem, onBytes = () => {}, fetchImpl, signal, stallMs }) {
  const guard = stallGuard(signal, stallMs, '업데이트를 받다가 연결이 멈췄습니다.');
  try {
    const response = await fetchImpl(url, { cache: 'no-store', redirect: 'follow', headers: { Range: `bytes=${start}-${end - 1}` }, signal: guard.signal });
    const ranged = response.status === 206;
    if ((!ranged && response.status !== 200) || !response.body) throw new Error(`업데이트 파일을 받지 못했습니다(GitHub 응답 ${response.status}).`);
    if (ranged && !String(response.headers.get('content-range')).startsWith(`bytes ${start}-`)) throw new Error('받은 구간이 요청과 다릅니다.');
    let at = ranged ? start : 0, next = 0, parts = [];
    for await (const chunk of response.body) {
      guard.alive(); onBytes(chunk.length);
      for (; next < items.length; next++) {
        const item = items[next], stop = item.at + item.packed;
        if (at + chunk.length <= item.at) break;
        parts.push(chunk.subarray(Math.max(0, item.at - at), Math.min(chunk.length, stop - at)));
        if (at + chunk.length < stop) break;
        await onItem(item, Buffer.concat(parts)); parts = [];
      }
      at += chunk.length;
      if (next === items.length) break;   // 나머지는 받지 않는다(200 으로 통째로 오는 때)
    }
    if (next < items.length) throw new Error('업데이트를 받다가 연결이 끊겼습니다.');
    return ranged;
  } catch (error) { throw guard.reason(error); } finally { guard.done(); }
}
/** 내용을 store 에 넣는다 — 해시가 맞는 것만, 디스크에 내려쓴 뒤 제 이름으로 */
async function putStore(store, sha, data) {
  if (sha256(data) !== sha) throw new Error('받은 파일이 서명된 목록과 다릅니다.');
  const temp = path.join(store, `${sha}.part`), handle = await fs.promises.open(temp, 'w');
  try { await handle.writeFile(data); await handle.sync(); } finally { await handle.close(); }
  for (let i = 0; ; i++) {   // 백신이 방금 쓴 파일을 읽는 동안은 이름을 바꾸지 못한다
    try { await fs.promises.rename(temp, path.join(store, sha)); return; } catch (error) { if (i >= 20 || !['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error; }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}
async function downloadFiles({ url, base, items, ranged, store, fetchImpl, signal, stallMs, onProgress, tries = 4, lanes = 4, waitMs = 1000 }) {
  const left = new Map(items.filter(i => i.packed).map(i => [i.sha, { ...i, at: base + i.at }]));
  for (const i of items) if (!i.packed) await putStore(store, i.sha, Buffer.alloc(0));
  const total = planRanges(left.values()).reduce((n, r) => n + r.end - r.start, 0); let got = 0;
  const onItem = async (item, data) => { await putStore(store, item.sha, item.packed === item.bytes ? data : await unbrotli(data, { maxOutputLength: Math.max(1, item.bytes) })); left.delete(item.sha); };
  for (let attempt = 1; left.size; attempt++) {
    const queue = ranged ? planRanges(left.values()) : planRanges(left.values(), { gap: Infinity, max: Infinity });
    const lane = async () => { for (let r; (r = queue.shift());) await readRange({ url, ...r, onItem, onBytes: n => { got += n; if (ranged) onProgress(Math.min(1, got / total)); }, fetchImpl, signal, stallMs }); };
    const failed = (await Promise.allSettled(Array.from({ length: Math.min(lanes, queue.length) }, lane))).find(r => r.status === 'rejected')?.reason;
    if (!left.size) break;
    if (signal?.aborted || attempt >= tries) throw failed || new Error('업데이트 파일을 모두 받지 못했습니다.');
    await new Promise(resolve => setTimeout(resolve, waitMs * attempt));   // 끊긴 연결 — 이미 받은 파일은 빼고 다시
  }
}

/**
 * GitHub 최신 릴리스를 보고, 파일 단위로 되는 판이면 바뀐 파일만 받아 준비해 둔다(넣기는 다음 실행 — file-swap.mjs startUpdates).
 * 돌려줌: { action: 'none'|'files'|'full'|'unknown', version, notes, current, count?, bytes?, installer?, failed? }
 *   files = 받아 둠(count 개, 실제로 받은 bytes), full = 설치 파일 필요(failed 면 이 PC 에서 파일 단위로 넣지 못한 판)
 */
export async function downloadUpdate({ repo, resources, profile, appVersion, fetchImpl = fetch, publicKey = PATCH_PUBLIC_KEY, pqPublicKey = PATCH_PUBLIC_KEY_MLDSA, signal, stallMs = 60000, waitMs, onProgress = () => {}, now = new Date() }) {
  const response = await fetchImpl(`${repo}/releases/latest/download/${PATCH_MANIFEST}`, { cache: 'no-store', redirect: 'follow', signal: AbortSignal.timeout(20000) });
  if (response.status === 404) return { action: 'unknown' };
  if (!response.ok) throw new Error(`GitHub 응답 ${response.status}`);
  const body = verifyManifest(await response.json(), publicKey, pqPublicKey), installed = installedList(resources);
  const current = installed?.version || appVersion, info = { version: body.version, notes: body.notes || '', current };
  if (compareVersion(body.version, current) <= 0) { cleanInstallers(profile); return { ...info, action: 'none' }; }   // 설치를 마친 판의 설치 파일(약 250MB)은 더 쓰지 않는다
  const pack = filesInfo(body), before = readState(resources, 'failed'), failed = before?.version === body.version && before.count >= MAX_FAILS;
  if (!pack || pack.shell !== installed?.shell || failed) { const installer = installerInfo(body); return { ...info, action: 'full', failed, ...(installer ? { installer } : {}) }; }
  const pending = readState(resources, 'pending');
  if (pending?.version === body.version) return { ...info, action: 'files', count: pending.count, bytes: pending.bytes };   // 이미 받아 둠

  const store = storeDir(resources), url = `${repo}/releases/download/${encodeURIComponent(pack.tag)}/${encodeURIComponent(pack.asset)}`, net = { url, fetchImpl, signal, stallMs };
  fs.mkdirSync(store, { recursive: true });
  let listed;
  const ranged = await readRange({ ...net, start: 0, end: pack.list.bytes, items: [{ at: 0, packed: pack.list.bytes }], onItem: async (_item, data) => { listed = await unbrotli(data, { maxOutputLength: 64 * 1024 * 1024 }); } });
  if (sha256(listed) !== pack.list.sha256) throw new Error('업데이트 파일 목록이 서명과 다릅니다.');
  const next = parseFileList(listed.toString('utf8'), { version: body.version, shell: pack.shell, room: pack.bytes - pack.list.bytes });

  const size = new Map(await Promise.all([...next.keys()].map(async rel => [rel, await fs.promises.stat(inside(resources, rel)).then(s => s.isFile() ? s.size : -1, () => -1)])));
  const want = changedFiles(installed, next, (rel, bytes) => size.get(rel) !== bytes);
  // 내용이 이 PC 에 이미 있으면(폴더 이름만 바뀐 화면 파일, 지난번에 받다 만 것) 받지 않고 그대로 쓴다
  const local = new Map([...installed.files].map(([rel, f]) => [f.sha, rel])), need = new Map();
  for (const [rel, sha] of Object.entries(want)) {
    if (sha === null || need.has(sha) || hashFile(path.join(store, sha)) === sha) continue;
    const from = local.get(sha);
    if (from && hashFile(inside(resources, from)) === sha) linkOrCopy(inside(resources, from), path.join(store, sha)); else need.set(sha, next.get(rel));
  }
  let bytes = 0; for (const f of need.values()) bytes += f.packed;
  await downloadFiles({ ...net, base: pack.list.bytes, items: [...need.values()], ranged, store, onProgress, ...(waitMs === undefined ? {} : { waitMs }) });
  const text = Buffer.from(appListText({ version: body.version, shell: pack.shell, files: next }));
  await putStore(store, sha256(text), text); want[APP_LIST] = sha256(text);   // 파일 목록도 함께 바꿔 끼운다
  writeState(resources, 'pending', { version: body.version, want, count: Object.keys(want).length - 1, bytes, at: now.toISOString() });
  return { ...info, action: 'files', count: Object.keys(want).length - 1, bytes };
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
  const guard = stallGuard(signal, stallMs, '설치 파일을 받다가 연결이 멈췄습니다.');
  let out = null;
  try {
    const response = await fetchImpl(`${repo}/releases/download/${encodeURIComponent(installer.tag)}/${encodeURIComponent(installer.asset)}`, { cache: 'no-store', redirect: 'follow', signal: guard.signal });
    if (!response.ok || !response.body) throw new Error(`설치 파일을 받지 못했습니다(GitHub 응답 ${response.status}).`);
    out = await fs.promises.open(part, 'w');
    let bytes = 0;
    for await (const chunk of response.body) {
      guard.alive(); bytes += chunk.length;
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
    throw guard.reason(error);
  } finally { guard.done(); }
}
