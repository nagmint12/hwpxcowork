/** [hwpx-cowork] 2026-12-22 조판 작업자의 입구. 몸통은 `layout-worker-replay.ts`, 화면 쪽은 `layout-worker-client.ts`. */
import init, { HwpDocument } from '@wasm/rhwp.js';
import { LayoutReplica, type DocumentOpening, type FromWorker, type ReplicaDocument, type ToWorker } from './layout-worker-replay';

const scope = self as unknown as {
  postMessage(message: FromWorker, transfer?: ArrayBuffer[]): void;
  onmessage: ((event: MessageEvent<ToWorker>) => void) | null;
};
const turn = new MessageChannel();
let next: (() => void) | null = null;
turn.port1.onmessage = () => { const work = next; next = null; work?.(); };

const replica = new LayoutReplica({
  open(opening: DocumentOpening): ReplicaDocument {
    const api = HwpDocument as unknown as (new (...args: unknown[]) => ReplicaDocument)
      & Record<string, (...args: unknown[]) => ReplicaDocument>;
    return opening.method === 'new' ? new api(...opening.args) : api[opening.method](...opening.args);
  },
  send: (message, transfer) => scope.postMessage(message, transfer ?? []),
  later(work) { next = work; turn.port2.postMessage(null); },
});

const waiting: ToWorker[] = [];
let starting = false;
scope.onmessage = ({ data }) => {
  waiting.push(data);
  if (starting || data.type !== 'open') return;
  starting = true;
  // 화면 쪽이 이미 컴파일한 엔진을 받으면 다시 내려받거나 컴파일하지 않는다.
  init(data.module ? { module_or_path: data.module } : undefined).then(() => {
    scope.onmessage = ({ data: message }) => replica.receive(message);
    for (const message of waiting.splice(0)) replica.receive(message);
  }, (error: unknown) => scope.postMessage({ type: 'broken', reason: String(error).slice(0, 300) }));
};
