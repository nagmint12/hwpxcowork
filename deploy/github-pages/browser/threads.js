// node:worker_threads 자리 — 서비스 워커는 새 스레드를 만들 수 없어 같은 스레드에서 돌린다(시간 제한은 일이 끝난 뒤에야 걸린다).
import * as layout from 'inprocess:server/layout-worker.js';
import * as figure from 'inprocess:server/figure-svg-worker.js';
import * as preview from 'inprocess:server/mcp2/preview.js';
import * as pictures from 'inprocess:server/mcp2/pictures.js';
import * as attach from 'inprocess:server/attach-parse-worker.js';
import * as slim from 'inprocess:server/picture-slim-worker.js';

const jobs = { 'attach-parse-worker.js': attach, 'picture-slim-worker.js': slim, 'layout-worker.js': layout, 'figure-svg-worker.js': figure, 'preview.js': preview, 'pictures.js': pictures };

function port() {
  const on = new Map();
  return {
    on(event, fn) { if (!on.has(event)) on.set(event, []); on.get(event).push(fn); return this; },
    once(event, fn) { const wrap = value => { this.off(event, wrap); fn(value); }; return this.on(event, wrap); },
    off(event, fn) { on.set(event, (on.get(event) || []).filter(x => x !== fn)); return this; },
    emit(event, value) { for (const fn of [...(on.get(event) || [])]) fn(value); },
    has(event) { return !!on.get(event)?.length; },
  };
}

export class Worker {
  constructor(file, { workerData = null } = {}) {
    const name = String(file?.href ?? file).split(/[\\/]/).pop();
    const job = jobs[name];
    if (!job) throw new Error('Native worker unavailable: ' + name);
    const outer = port(), inner = port(); let dead = false; const waiting = [];
    const send = (to, value) => setTimeout(() => { if (!dead) try { to.emit('message', value); } catch (error) { if (to === inner) this.#fail(error); else throw error; } }, 0);
    this.outer = outer; this.stop = () => { dead = true; };
    this.#fail = error => { if (!dead) { dead = true; outer.emit('error', error); } };
    this.toInner = value => (inner.has('message') ? send(inner, value) : waiting.push(value));
    const parentPort = { on(event, fn) { inner.on(event, fn); for (const value of waiting.splice(0)) send(inner, value); return parentPort; }, once: inner.once.bind(inner),
      postMessage: value => send(outer, value), close() {} };
    queueMicrotask(() => { if (!dead) job.run(parentPort, workerData).catch(error => this.#fail(error)); });
  }
  #fail = () => {};
  on(event, fn) { this.outer.on(event, fn); return this; }
  once(event, fn) { this.outer.once(event, fn); return this; }
  off(event, fn) { this.outer.off(event, fn); return this; }
  removeListener(event, fn) { return this.off(event, fn); }
  postMessage(value) { this.toInner(value); }
  async terminate() { this.stop(); return 0; }
  ref() {} unref() {}
}
export const isMainThread = true, parentPort = null, workerData = null, threadId = 0;
export default { Worker, isMainThread, parentPort, workerData, threadId };
