import { Buffer } from 'buffer/';
import process from 'process/browser.js';
globalThis.Buffer = Buffer;
globalThis.process = process;
// GitHub Pages 는 출처를 격리하지 않아 SharedArrayBuffer 가 없다 — 스레드 사이에 나눌 일도 없으니 보통 버퍼로 둔다(server/activity.js 의 차례 번호)
globalThis.SharedArrayBuffer ??= class SharedArrayBuffer extends ArrayBuffer {};
globalThis.setImmediate ??= (callback, ...args) => setTimeout(callback, 0, ...args);
export { Buffer, process };
export const global = globalThis;
