import { Buffer } from 'buffer/';
import process from 'process/browser.js';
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
