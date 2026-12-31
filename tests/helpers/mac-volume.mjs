// 시험용 미리 싣기(NODE_OPTIONS=--import): server/local-folders.js 에만 platform 을 darwin 으로 보이고, HWPX_TEST_CASE_ROOT 아래를 대소문자를 구분하는 디스크처럼 만든다.
// 실제 디스크에는 대문자를 '^x' 로 적는다(Report.hwpx → ^report.hwpx) — Windows 에서도 Report.hwpx 와 report.hwpx 를 함께 둘 수 있다. 실제 APFS 가 아니라 이름 규칙만 흉내 낸다.
import fs from 'node:fs'; import path from 'node:path'; import { syncBuiltinESMExports } from 'node:module';
const real = process.platform;
Object.defineProperty(process, 'platform', { configurable: true, get: () => (/local-folders\.js/.test(new Error().stack.split('\n')[2] || '') ? 'darwin' : real) });
const root = process.env.HWPX_TEST_CASE_ROOT ? path.resolve(process.env.HWPX_TEST_CASE_ROOT) : null;
const enc = (p) => { if (typeof p !== 'string' || !root || !path.resolve(p).startsWith(root + path.sep)) return p; return root + path.resolve(p).slice(root.length).replace(/[A-Z]/g, (c) => '^' + c.toLowerCase()); };
const dec = (n) => n.replace(/\^([a-z])/g, (_, c) => c.toUpperCase());
const names = (r) => (Array.isArray(r) ? r.map((x) => { if (typeof x === 'string') return dec(x); if (x?.name) x.name = dec(x.name); return x; }) : r);
if (root) for (const box of [fs, fs.promises]) for (const key of Object.keys(box)) {
  const fn = box[key]; if (typeof fn !== 'function' || /^[A-Z]|^(close|fstat|read|write|fsync|ftruncate|futimes|fchmod|fchown|readv|writev)(Sync)?$/.test(key)) continue;
  const wrapped = function (...a) { a[0] = enc(a[0]); if (/^(rename|copyFile|link)/.test(key)) a[1] = enc(a[1]); if (key === 'readdir' && typeof a.at(-1) === 'function') { const cb = a.pop(); a.push((e, r) => cb(e, names(r))); } const r = fn.apply(this, a); return /^readdir/.test(key) ? (r?.then ? r.then(names) : names(r)) : r; };
  box[key] = Object.assign(wrapped, fn);
}
syncBuiltinESMExports();
