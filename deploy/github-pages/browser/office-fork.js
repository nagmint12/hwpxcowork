// server/office-host.js 가 띄우는 하위 프로세스(편집기 메인 코드) 자리 — 같은 코드를 서비스 워커 안에서 돌리고, 프로세스 사이 말(process.send·message)만 이어 준다.
import { engine, hostProcess } from './office-engine.js';
let started = false, child = null;
export function fork() {
  const on = {};
  const emit = (event, value) => { for (const fn of on[event] || []) fn(value); };
  const made = { pid: 1, on(event, fn) { (on[event] ||= []).push(fn); return made; },
    send(message, done) { queueMicrotask(() => { try { hostProcess.deliver('message', message); done?.(null); } catch (error) { done?.(error); } }); return true; },
    kill() { if (child === made) child = null; setTimeout(() => emit('exit', 0), 0); return true; } };
  child = made;
  hostProcess.send = message => { const to = child; if (to) queueMicrotask(() => to === child && to.emit(message)); return true; };
  made.emit = message => emit('message', message);
  setTimeout(() => {
    try { if (!started) { engine().startHost(); started = true; } else made.emit({ event: 'ready' }); }
    catch (error) { console.error('[office]', error); emit('exit', 1); }
  }, 0);
  return made;
}
export const spawn = () => { throw new Error('웹 편집기에는 프로세스가 없습니다'); };
export default { fork, spawn };
