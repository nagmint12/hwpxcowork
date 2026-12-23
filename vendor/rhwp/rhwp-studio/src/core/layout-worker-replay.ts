/**
 * [hwpx-cowork] 2026-12-22 조판 작업자의 몸통 — 사본 문서를 열고, 화면 쪽 호출을 따라 하고, 맡은 구역을 끝까지 짠다.
 *
 * Worker 와 시험(Node)이 함께 쓰도록 엔진과 보내는 길을 밖에서 받는다.
 */

/** 문서를 연 방법. 같은 엔진·같은 인자로 다시 열면 같은 문서가 된다. */
export interface DocumentOpening { method: 'new' | 'openProgressive' | 'createEmpty'; args: unknown[] }

/** 되돌리기 객체처럼 값으로 보낼 수 없는 것은 그것을 돌려준 호출의 번호로 가리킨다. */
export interface ObjectRef { layoutWorkerRef: number }
/** 엔진이 부른 함수 인자의 답을 차례대로 적은 것. */
export interface RecordedFunction { layoutWorkerReplies: unknown[] }

export interface RecordedCall {
  seq: number;
  name: string;
  args: unknown[];
  /** 화면 쪽에서 오류로 끝났다 — 사본에서도 오류여야 한다. */
  threw: boolean;
  /** 이 호출이 객체를 돌려줬다(번호는 `seq`). */
  returnsObject: boolean;
  /** 조판을 바꾸지 않았다(캐럿 자리 저장·바뀌지 않은 측정값) — 짜던 조판을 그대로 잇는다. */
  quiet: boolean;
}

export type ToWorker =
  | { type: 'open'; opening: DocumentOpening; calls: RecordedCall[]; module?: WebAssembly.Module }
  | { type: 'calls'; calls: RecordedCall[] }
  | { type: 'release'; ref: number }
  | { type: 'layout'; seq: number; sections: number[] };

export type FromWorker =
  | { type: 'ready'; seq: number }
  | { type: 'progress'; seq: number }
  | { type: 'package'; seq: number; bytes: Uint8Array }
  | { type: 'unsupported'; seq: number }
  | { type: 'broken'; reason: string };

export interface ReplicaDocument {
  setLayoutWorkerMode(enabled: boolean): void;
  prepareLayoutPackage(sections: Uint32Array, budgetMs: number): string;
  takeLayoutPackage(sections: Uint32Array): Uint8Array | undefined;
  dropLayoutPackage(): void;
  free(): void;
  [method: string]: unknown;
}

export interface ReplicaEngine {
  open(opening: DocumentOpening): ReplicaDocument;
  send(message: FromWorker, transfer?: ArrayBuffer[]): void;
  /** 그 사이 온 전갈을 받을 틈을 준 뒤 부른다. */
  later(work: () => void): void;
}

/** 한 번에 짜는 시간. 길면 새 호출을 늦게 받고, 짧으면 오가는 값이 는다. */
const SLICE_MS = 24;

export class LayoutReplica {
  private doc: ReplicaDocument | null = null;
  private readonly objects = new Map<number, unknown>();
  /** 조판을 바꾼 마지막 호출의 번호. */
  private seq = 0;
  private wanted: { seq: number; sections: Uint32Array } | null = null;
  private running = false;
  private broken = false;

  private readonly engine: ReplicaEngine;

  constructor(engine: ReplicaEngine) { this.engine = engine; }

  receive(message: ToWorker): void {
    if (this.broken) return;
    try {
      if (message.type === 'open') {
        this.doc = this.engine.open(message.opening);
        this.doc.setLayoutWorkerMode(true);
        for (const call of message.calls) this.replay(call);
        this.engine.send({ type: 'ready', seq: this.seq });
      } else if (message.type === 'calls') {
        for (const call of message.calls) this.replay(call);
      } else if (message.type === 'release') {
        (this.objects.get(message.ref) as { free?(): void } | undefined)?.free?.();
        this.objects.delete(message.ref);
      } else {
        this.wanted = { seq: message.seq, sections: Uint32Array.from(message.sections) };
        if (!this.running) { this.running = true; this.engine.later(() => this.work()); }
      }
    } catch (error) {
      this.stop(error);
    }
  }

  private replay(call: RecordedCall): void {
    const doc = this.doc;
    if (!doc) throw new Error('열지 않은 문서');
    const method = doc[call.name];
    if (typeof method !== 'function') throw new Error(`없는 호출 ${call.name}`);
    const args = call.args.map(argument => {
      if (argument && typeof argument === 'object') {
        if ('layoutWorkerRef' in argument) {
          const ref = (argument as ObjectRef).layoutWorkerRef;
          if (!this.objects.has(ref)) throw new Error(`없는 객체 ${call.name}`);
          return this.objects.get(ref);
        }
        if ('layoutWorkerReplies' in argument) {
          const replies = [...(argument as RecordedFunction).layoutWorkerReplies];
          return () => {
            if (!replies.length) throw new Error(`답이 모자란 함수 ${call.name}`);
            return replies.shift();
          };
        }
      }
      return argument;
    });
    if (!call.quiet) doc.dropLayoutPackage(); // 앞 호출 때의 조판을 보내지 않는다.
    let threw = false;
    let result: unknown;
    let failure: unknown;
    try { result = method.apply(doc, args); } catch (error) { threw = true; failure = error; }
    // 엔진이 멈춘(panic) 뒤에는 어떤 결과도 믿을 수 없다.
    if (failure instanceof WebAssembly.RuntimeError) throw failure;
    if (threw !== call.threw) throw new Error(`호출 결과가 갈라짐 ${call.name}: ${String(failure ?? '성공')}`);
    if (!threw && call.returnsObject) this.objects.set(call.seq, result);
    if (!call.quiet) this.seq = call.seq;
  }

  private work(): void {
    const wanted = this.wanted;
    // 그 뒤 새 호출이 왔으면 이 요청의 답은 쓸 수 없다. 화면 쪽이 다시 부탁한다.
    if (this.broken || !wanted || !this.doc || wanted.seq !== this.seq) {
      this.wanted = null;
      this.running = false;
      return;
    }
    try {
      const state = this.doc.prepareLayoutPackage(wanted.sections, SLICE_MS);
      if (state === 'pending') {
        this.engine.send({ type: 'progress', seq: wanted.seq });
        this.engine.later(() => this.work());
        return;
      }
      this.wanted = null;
      this.running = false;
      const bytes = state === 'ready' ? this.doc.takeLayoutPackage(wanted.sections) : undefined;
      if (bytes) this.engine.send({ type: 'package', seq: wanted.seq, bytes }, [bytes.buffer as ArrayBuffer]);
      else this.engine.send({ type: 'unsupported', seq: wanted.seq });
    } catch (error) {
      this.stop(error);
    }
  }

  private stop(error: unknown): void {
    this.broken = true;
    this.wanted = null;
    this.objects.clear();
    this.doc = null;
    this.engine.send({ type: 'broken', reason: String((error as Error)?.message ?? error).slice(0, 300) });
  }
}
