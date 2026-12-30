// PPT 묶음(build-office.mjs 의 engine.js)을 서비스 워커 안에서 켠다. 묶음은 함수 하나로 실려 있고 PPT 를 처음 쓸 때 한 번 부른다 — HWPX 만 쓰는 사람은 값을 치르지 않는다.
// 묶음이 부르는 Node 모듈은 브라우저 안 서버와 같은 대역을 준다: 파일은 같은 메모리 파일 시스템(files.js)이라 서로의 파일을 본다.
import { Buffer } from 'buffer/';
import files from './files.js';
import crypto from './crypto.js';
import zlib from './zlib.js';
import path from 'path-browserify';
import * as stream from 'readable-stream';
import events from 'events/';
import util from 'util/';
import assert from 'assert/';
import * as os from 'node:os';
import * as url from 'node:url';
import baseProcess from 'process/browser.js';

// 서비스 워커의 setTimeout(0) 은 이어 부를수록 4ms 이상 밀린다. ZIP 묶기(JSZip)는 조각마다 '바로 다음 차례'를 불러 12장짜리 PPT 하나에 22초가 걸렸다
// → 통로(MessageChannel)로 바로 다음 차례를 준다(같은 일이 1.9초).
const turns = [], skipped = new Set(), channel = new MessageChannel(); let last = 0;
channel.port1.onmessage = () => { const [id, fn, args] = turns.shift(); if (!skipped.delete(id)) fn(...args); };
export const setImmediate = (fn, ...args) => { turns.push([++last, fn, args]); channel.port2.postMessage(0); return last; };
globalThis.setImmediate = setImmediate; globalThis.clearImmediate = id => { if (turns.some(([one]) => one === id)) skipped.add(id); };

/** 처리기 하나를 부르는 동안의 문맥(electron.cjs host.als — 파일 고르기·내보내기 창이 어느 일의 것인지). 브라우저에는 비동기 문맥이 없어,
 *  끝나지 않은 일들을 쌓아 두고 창을 쓸 수 있는 가장 가까운 것을 준다(사용자는 한 명이다) */
class AsyncLocalStorage {
  live = [];
  run(store, fn, ...args) {
    const entry = { store }; this.live.push(entry);
    const end = () => { const at = this.live.indexOf(entry); if (at >= 0) this.live.splice(at, 1); };
    let result; try { result = fn(...args); } catch (error) { end(); throw error; }
    if (typeof result?.then !== 'function') { end(); return result; }
    return result.then(value => { end(); return value; }, error => { end(); throw error; });
  }
  getStore() { const list = this.live; return (list.findLast(({ store }) => store?.openDialog || store?.saveDialog || store?.outDir) || list.at(-1))?.store; }
  exit(fn, ...args) { return fn(...args); }
  enterWith() {}
}
/** 글꼴 폴더 훑기가 묻는 통로 — 새 스레드는 없다(오류를 보면 같은 스레드에서 훑는다) */
class Port { queue = []; on() { return this; } once() { return this; } off() { return this; } removeListener() { return this; } ref() {} unref() {} start() {} close() {} postMessage(value) { this.other.queue.push(value); } }
const threads = { isMainThread: true, parentPort: null, workerData: null, threadId: 0, MessagePort: Port, receiveMessageOnPort: port => (port.queue.length ? { message: port.queue.shift() } : undefined),
  MessageChannel: class { constructor() { this.port1 = new Port(); this.port2 = new Port(); this.port1.other = this.port2; this.port2.other = this.port1; } }, Worker: class { constructor() { throw new Error('웹 편집기에는 스레드가 없습니다'); } } };

const none = name => { const fail = () => { throw Object.assign(new Error('웹 편집기에는 없는 기능입니다: ' + name), { code: 'NOT_IN_BROWSER' }); }; return new Proxy(fail, { get: (_, key) => (key === '__esModule' ? false : key === 'then' ? undefined : fail) }); };
const NODE = {
  fs: files, 'fs/promises': files.promises, path, crypto, stream, events, util, assert, os, url, worker_threads: threads, buffer: { Buffer },
  zlib: { ...zlib, brotliDecompressSync: none('brotli') }, async_hooks: { AsyncLocalStorage, AsyncResource: class {} },
  'stream/promises': { pipeline: none('stream') }, 'timers/promises': { setTimeout: (ms, value) => new Promise(done => setTimeout(() => done(value), ms)) },
  module: { createRequire: () => Object.assign(none('module'), { resolve: none('module') }) },
  net: { isIP: () => 0, isIPv4: () => false, isIPv6: () => false, connect: none('net'), BlockList: class { addAddress() {} addSubnet() {} addRange() {} check() { return false; } } },
  child_process: Object.fromEntries(['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'].map(name => [name, none('프로세스')])),
};
const nodeRequire = name => { const id = String(name).replace(/^node:/, ''); return Object.hasOwn(NODE, id) ? NODE[id] : (NODE[id] = none(id)); };

const listeners = new Map();
/** 묶음이 보는 process — 편집기 메인 코드(host-process.cjs)는 자기를 띄운 쪽과 process.send·on('message') 로 말한다(office-fork.js 가 듣는다) */
export const hostProcess = Object.assign(Object.create(baseProcess), {
  platform: 'browser', pid: 1, version: 'v22.0.0', versions: {}, argv: [], execPath: '', resourcesPath: '/office/resources', type: 'service-worker', cwd: () => '/tmp', uptime: () => performance.now() / 1000,
  env: { HWPX_GENOFFICE_HOST_DIR: '/tmp/office-app', GENOFFICE_AUDIT_LOG: 'off' }, stdout: { write() {} }, stderr: { write(text) { console.warn('[office]', text); } },
  hrtime: Object.assign(() => { const t = performance.now(); return [Math.floor(t / 1000), Math.floor((t % 1000) * 1e6)]; }, { bigint: () => BigInt(Math.floor(performance.now() * 1e6)) }),
  on(event, fn) { if (!listeners.has(event)) listeners.set(event, []); listeners.get(event).push(fn); return hostProcess; }, once(event, fn) { return hostProcess.on(event, fn); }, off() { return hostProcess; }, emitWarning() {}, exit() {},
  deliver(event, value) { for (const fn of listeners.get(event) || []) fn(value); },
  send() {},
});
const page = { createElement: tag => (String(tag).toLowerCase() === 'canvas' && globalThis.HTMLCanvasElement ? new globalThis.HTMLCanvasElement() : {}) };

let made = null;
export function engine() {
  if (!made) {
    if (typeof self.hwpxOfficeEngine !== 'function') throw new Error('PPT 묶음을 읽지 못했습니다. 새로 고쳐 주세요.');
    files.mkdirSync('/tmp/office-app', { recursive: true });
    made = self.hwpxOfficeEngine(nodeRequire, hostProcess, setImmediate, page);
  }
  return made;
}
/** 서버 코드의 createRequire(…)('…/<묶음>.cjs') 자리(build-worker.mjs 의 module 대역이 부른다) */
export function nativeModule(id) { if (/(?:blank|pptx-transfer)\.cjs$/.test(id)) return engine(); if (/slide-render\.cjs$/.test(id)) return engine().slideRender(); return null; }
