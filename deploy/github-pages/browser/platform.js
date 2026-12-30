import { Buffer } from 'buffer/';
import process from 'process/browser.js';
// Node 의 base64url 이 이 Buffer 대역에는 없다(서버가 이어 읽기 표·파일 링크·세션 번호에 쓴다) — 읽기는 base64 가 두 꼴을 다 받는다
if (!Buffer.isEncoding('base64url')) {
  const { from, isEncoding } = Buffer, text = Buffer.prototype.toString, URL64 = 'base64url';
  Buffer.isEncoding = name => name === URL64 || isEncoding(name);
  Buffer.from = (value, encoding, length) => from(value, encoding === URL64 ? 'base64' : encoding, length);
  Buffer.prototype.toString = function (encoding, ...range) { return encoding === URL64 ? text.call(this, 'base64', ...range).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '') : text.call(this, encoding, ...range); };
}
globalThis.Buffer = Buffer;
globalThis.process = process;
process.memoryUsage ??= () => ({ rss: 0, heapUsed: 0, heapTotal: 0, external: 0 });
process.hrtime ??= () => { const t = performance.now(); return [Math.floor(t / 1000), Math.floor((t % 1000) * 1e6)]; };
process.pid ??= 1;
// GitHub Pages 는 출처를 격리하지 않아 SharedArrayBuffer 가 없다 — 스레드 사이에 나눌 일도 없으니 보통 버퍼로 둔다(server/activity.js 의 차례 번호)
globalThis.SharedArrayBuffer ??= class SharedArrayBuffer extends ArrayBuffer {};
globalThis.setImmediate ??= (callback, ...args) => setTimeout(callback, 0, ...args);
globalThis.clearImmediate ??= clearTimeout;
export { Buffer, process };
export const global = globalThis;
