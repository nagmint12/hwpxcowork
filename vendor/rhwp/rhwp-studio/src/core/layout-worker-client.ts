/**
 * [hwpx-cowork] 2026-12-22 조판 작업자의 화면 쪽.
 *
 * 문서 핸들에 들어온 바꾸는 호출을 차례대로 적어 작업자의 사본에 보내고, 뒤쪽 조판이 남으면 작업자에게 맡긴다.
 * 작업자가 없거나 늦거나 갈라지면 `poll` 이 'self' 를 돌려주고 화면 쪽이 종전처럼 쉬는 동안 스스로 짠다.
 * 편집 함수는 작업자가 있는지 모른다 — 문서 핸들의 메서드를 감싸는 이 한 곳에서만 갈린다.
 */
import { DERIVED_ONLY, READERS } from './layout-worker-methods.ts';
import type { DocumentOpening, FromWorker, ObjectRef, RecordedCall, RecordedFunction, ToWorker } from './layout-worker-replay';

export interface LayoutWorkerPort {
  postMessage(message: ToWorker): void;
  terminate(): void;
  onmessage: ((event: { data: FromWorker }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

interface HostDocument {
  pageCount(): number;
  layoutWorkRequest?(): Uint32Array;
  offerLayoutPackage?(bytes: Uint8Array): boolean;
  dropLayoutPackage?(): void;
  free(): void;
  [method: string]: unknown;
}

/** 'self' = 화면 쪽이 짠다, 'wait' = 작업자를 기다린다, 'take' = 받은 조판을 확인하며 넣는다. */
export type LayoutTurn = 'self' | 'wait' | 'take';

/** 이보다 쪽이 적으면 화면 쪽이 바로 끝낸다 — 사본의 메모리가 더 비싸다. */
const MIN_PAGES = 24;
/** 작업자에게서 이만큼 소식이 없으면 이번 조판은 스스로 한다. */
const SILENCE_MS = 4000;
/** 이만큼 되풀이해 늦으면 그 문서에서는 작업자를 쓰지 않는다. */
const MAX_SILENCES = 2;
/** 작업자를 띄우기 전에 모아 두는 인자 크기의 한도. */
const MAX_LOG_BYTES = 64 * 1024 * 1024;

/** 돌려준 값과 상관없이 조판을 바꾸지 않는다. */
const QUIET = new Set(['setCaretPosition', 'setActiveField', 'setActiveFieldInCell', 'setActiveFieldInCellEx', 'setActiveFieldByPath',
  'clearActiveField', 'setFileName', 'collectCanvasMetricRequests', 'collectCanvasMetricRequestsForParagraph',
  'discardSnapshot', 'discardDeleteFragment', 'discardSectionRaw', 'discardPictureTransform', 'discardBorderPaintUndo']);
/** `false` 를 돌려주면 바뀐 것이 없다. */
const QUIET_IF_FALSE = new Set(['registerCanvasMetricReplies', 'selectCanvasMetrics']);
/** `false` 면 아무것도 바꾸지 않은 호출 — 글꼴 바이트를 편집마다 다시 보내지 않는다. */
const SKIP_IF_FALSE = new Set(['prepareNativeOtfFonts']);

const PASS_THROUGH = new Set<string>([...READERS, ...DERIVED_ONLY, 'free', 'constructor']);

function weight(value: unknown): number {
  if (typeof value === 'string') return value.length * 2;
  if (ArrayBuffer.isView(value)) return value.byteLength;
  return 8;
}

export class LayoutWorkerClient {
  private port: LayoutWorkerPort | null = null;
  private log: RecordedCall[] = [];
  private logBytes = 0;
  private outbox: RecordedCall[] = [];
  private seq = 0;
  /** 조판을 바꾼 마지막 호출의 번호. 묶음은 이 번호로 가린다. */
  private loud = 0;
  private ready = false;
  private off = false;
  private asked = -1;
  private heardAt = 0;
  private refused = -1;
  private silences = 0;
  private arrived: Uint8Array | null = null;
  private offered = false;
  private depth = 0;
  private readonly refs = new WeakMap<object, number>();
  /** 진단용. */
  readonly stats = { packages: 0, bytes: 0, refused: 0, stopped: '' };

  private readonly doc: HostDocument;
  private readonly opening: DocumentOpening;
  private readonly spawn: () => LayoutWorkerPort;
  private readonly now: () => number;
  private readonly minPages: number;
  private readonly module: () => WebAssembly.Module | undefined;

  constructor(doc: HostDocument, opening: DocumentOpening, spawn: () => LayoutWorkerPort,
    options: { now?: () => number; minPages?: number; module?: () => WebAssembly.Module | undefined } = {}) {
    this.module = options.module ?? (() => undefined);
    this.doc = doc;
    this.opening = opening;
    this.spawn = spawn;
    this.now = options.now ?? (() => performance.now());
    this.minPages = options.minPages ?? MIN_PAGES;
    if (typeof doc.layoutWorkRequest !== 'function' || typeof doc.offerLayoutPackage !== 'function') {
      this.off = true;
      return;
    }
    for (let proto = Object.getPrototypeOf(doc); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
      for (const name of Object.getOwnPropertyNames(proto)) {
        if (PASS_THROUGH.has(name) || name.startsWith('__') || Object.prototype.hasOwnProperty.call(doc, name)) continue;
        const method = Object.getOwnPropertyDescriptor(proto, name)?.value;
        if (typeof method === 'function') this.wrap(name, method as (...args: unknown[]) => unknown);
      }
    }
    const free = doc.free;
    doc.free = () => { this.stop('문서 닫음'); free.call(doc); };
  }

  /** 뒤쪽 조판이 남았을 때 이번 차례를 누가 하는가. 화면을 멈추지 않는 값싼 확인이다. */
  poll(): LayoutTurn {
    if (this.off) return 'self';
    if (this.offered) return 'take';
    if (this.arrived) {
      const bytes = this.arrived;
      this.arrived = null;
      this.offered = this.doc.offerLayoutPackage!(bytes);
      if (this.offered) return 'take';
      this.refused = this.loud;
    }
    if (this.refused === this.loud) return 'self';
    if (this.asked !== this.loud) {
      const sections = Array.from(this.doc.layoutWorkRequest!());
      if (!sections.length) return 'self';
      if (!this.port) {
        // 첫 편집은 스스로 짠다. 그동안 작업자가 문서를 열어 다음 편집부터 맡는다.
        if (this.doc.pageCount() >= this.minPages) this.start();
        return 'self';
      }
      if (!this.ready) return 'self';
      this.flush();
      this.post({ type: 'layout', seq: this.loud, sections });
      this.asked = this.loud;
      this.heardAt = this.now();
      return this.off ? 'self' : 'wait';
    }
    if (this.now() - this.heardAt < SILENCE_MS) return 'wait';
    this.refused = this.loud;
    if (++this.silences >= MAX_SILENCES) this.stop('작업자 응답 없음');
    return 'self';
  }

  /** 받은 조판을 다 넣었거나 엔진이 버렸다. */
  settled(): void {
    this.offered = false;
    this.refused = this.loud;
  }

  /** 화면 쪽이 지금 끝내기로 했다(저장·인쇄). 늦게 온 답은 쓰지 않는다. */
  takeOver(): void {
    this.arrived = null;
    this.refused = this.loud;
  }

  stop(reason: string): void {
    if (!this.off) this.stats.stopped = reason;
    this.off = true;
    this.port?.terminate();
    this.port = null;
    this.log = [];
    this.outbox = [];
    this.arrived = null;
  }

  private wrap(name: string, method: (...args: unknown[]) => unknown): void {
    this.doc[name] = (...args: unknown[]): unknown => {
      // 감싼 메서드가 안에서 다른 메서드를 부르면(JS 보조 메서드) 바깥 호출 하나만 되풀이한다.
      if (this.off || this.depth > 0) return method.apply(this.doc, args);
      const seq = ++this.seq;
      const maybeQuiet = QUIET.has(name) || QUIET_IF_FALSE.has(name) || SKIP_IF_FALSE.has(name);
      if (!maybeQuiet) this.disturb(seq);
      const recorded = this.record(name, args);
      let threw = true;
      let result: unknown;
      this.depth += 1;
      try {
        result = method.apply(this.doc, recorded?.actual ?? args);
        threw = false;
        return result;
      } finally {
        this.depth -= 1;
        const unchanged = !threw && result === false;
        const quiet = QUIET.has(name) || (QUIET_IF_FALSE.has(name) && unchanged);
        if (maybeQuiet && !quiet && !(SKIP_IF_FALSE.has(name) && unchanged)) this.disturb(seq);
        const returnsObject = !threw && typeof result === 'object' && result !== null && '__wbg_ptr' in result;
        if (returnsObject) this.own(seq, result as { free(): void });
        if (recorded && !(SKIP_IF_FALSE.has(name) && unchanged)) {
          this.push({ seq, name, args: recorded.sent, threw, returnsObject, quiet });
        }
      }
    };
  }

  /** 조판이 달라지는 호출이다 — 받던 조판을 버리고, 부탁한 답도 쓰지 않는다. */
  private disturb(seq: number): void {
    this.loud = seq;
    this.arrived = null;
    if (this.offered) { this.offered = false; this.doc.dropLayoutPackage?.(); }
  }

  /** 보낼 인자를 만든다. 보낼 수 없는 인자가 있으면 사본이 따라올 수 없으므로 작업자를 끈다. */
  private record(name: string, args: unknown[]): { sent: unknown[]; actual: unknown[] } | null {
    const actual = [...args];
    const sent: unknown[] = [];
    for (const [index, argument] of args.entries()) {
      if (typeof argument === 'function') {
        const replies: unknown[] = [];
        actual[index] = (...inner: unknown[]) => {
          const reply = (argument as (...values: unknown[]) => unknown)(...inner);
          replies.push(reply);
          return reply;
        };
        sent.push({ layoutWorkerReplies: replies } satisfies RecordedFunction);
      } else if (typeof argument === 'object' && argument !== null && '__wbg_ptr' in argument) {
        const ref = this.refs.get(argument);
        if (ref === undefined) { this.stop(`따라 할 수 없는 인자 ${name}`); return null; }
        sent.push({ layoutWorkerRef: ref } satisfies ObjectRef);
      } else {
        // 부르는 쪽이 뒤에 고쳐 쓸 수 있는 배열은 지금 값을 떠 둔다.
        sent.push(ArrayBuffer.isView(argument) ? (argument as Uint8Array).slice() : argument);
      }
    }
    return { sent, actual };
  }

  private own(seq: number, result: { free(): void }): void {
    this.refs.set(result, seq);
    const free = result.free;
    result.free = () => {
      free.call(result);
      if (this.port) { this.flush(); this.post({ type: 'release', ref: seq }); }
    };
  }

  private push(call: RecordedCall): void {
    if (this.off) return;
    if (this.port) {
      this.outbox.push(call);
      // 한 동작이 여러 번 부르는 호출을 한 전갈로 묶는다.
      if (this.outbox.length === 1) queueMicrotask(() => this.flush());
      return;
    }
    this.log.push(call);
    this.logBytes += call.args.reduce<number>((sum, argument) => sum + weight(argument), 64);
    if (this.logBytes > MAX_LOG_BYTES) this.stop('기록이 너무 큼');
  }

  private flush(): void {
    if (!this.outbox.length) return;
    const calls = this.outbox;
    this.outbox = [];
    this.post({ type: 'calls', calls });
  }

  private start(): void {
    try {
      const port = this.spawn();
      this.port = port;
      port.onmessage = ({ data }) => this.receive(data);
      port.onerror = () => this.stop('작업자 오류');
      const calls = this.log;
      this.log = [];
      this.post({ type: 'open', opening: this.opening, calls, module: this.module() });
    } catch (error) {
      this.stop(`작업자를 띄우지 못함: ${String(error)}`);
    }
  }

  private post(message: ToWorker): void {
    try { this.port?.postMessage(message); } catch (error) { this.stop(`보낼 수 없는 전갈: ${String(error)}`); }
  }

  private receive(message: FromWorker): void {
    if (this.off) return;
    this.heardAt = this.now();
    if (message.type === 'ready') this.ready = true;
    else if (message.type === 'broken') this.stop(message.reason);
    else if (message.type === 'unsupported') {
      if (message.seq === this.loud) this.refused = this.loud;
      this.stats.refused += 1;
    } else if (message.type === 'package') {
      this.silences = 0;
      this.stats.packages += 1;
      this.stats.bytes = message.bytes.byteLength;
      if (message.seq === this.loud && this.refused !== this.loud) this.arrived = message.bytes;
    }
  }
}
