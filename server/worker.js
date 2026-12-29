// 개인 PC의 구독 AI(Codex·Claude Code·Gemini CLI·Antigravity) 또는 API 키로 내 AI 작업 요청을 처리한다. 결과는 모델이 MCP v3 작업 도구(edit·finish)로 직접 저장한다.
// 2026-12-03: MCP 는 v3 하나다. 실행기 자신의 대기열 맡기·맡은 시간 늘리기·실패 기록·사용량은 예전 연결(v1)의 도구(claim_next_request·start_request·
// get_request·complete_request·fail_request) 대신 실행기 제어 REST(POST /api/agent/requests/claim · /api/docs/:id/requests/:rid/start·finish,
// GET …/claim — server/routes/documents.js)로 한다. 예전 연결의 API 길(최종 JSON + propose_* 저장)·내용·형식 실험 길은 지웠다(사본 backups/mcp-v3-only_2026-12-03/)
import crypto from 'node:crypto';
import { isOwnRequest } from './personal-instructions.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { apiBaseFrom, createSseParser, eventsUrlFrom } from './bridge.js';
import { MCP_SURFACE } from './tool-profiles.js';
import { createApiToolContext } from './api-mcp-tools.js';
import { officeMcpUrl } from './codex-mcp.js';
import { officeSystemInstructions } from './office-agent-prompt.js';
import { validateImage } from './image-integrity.js';
import { quote, withWhere } from '../engine/errors.js';
import { withAiDebug, debugRecord, debugError } from './ai-debug.js';
import { runnerFailure, withSource } from './provider-error.js';   // 2026-12-29 실패 글에 실제 까닭, 원문은 따로(요청한 사람에게만)
import { SESSION_KINDS } from './runner-sessions.js';
import { TOOL_CALL_TIMEOUT_MS, toolCallOptions } from './client-limits.js';
import { runnerSaveToolResult } from './runner-web-file.js';   // [hwpx-cowork] 2026-12-11 웹 파일은 이 PC 에서 받는다

// modelsMs: 쓸 수 있는 모델 목록을 다시 읽어 웹에 알리는 간격(2026-11-18 — 켤 때만 알리면 새 모델(예: gpt-6.2)이 실행기를 다시 켤 때까지 웹에 안 보였다)
// cliUpdateMs·cliRetryMs·cliWaitMs(2026-12-23): CLI 새 판을 보는 간격 · CLI 를 누가 쓰는 중이라 미뤘을 때 · 다른 실행기가 바꾸는 동안 다시 보는 간격(maintainCli)
// settleMs·settleCheckMs(2026-12-16): 서버에서 끝난 요청의 마무리를 기다리는 한도와 확인 간격(server/worker.js settle)
const DEFAULT_TIMING = { pollMs: 30000, backoffMs: 1000, maxBackoffMs: 30000, connectTimeoutMs: 15000, callTimeoutMs: TOOL_CALL_TIMEOUT_MS, deadMs: 50000, modelsMs: 30 * 60 * 1000,
  settleMs: 120000, settleCheckMs: 60000, cliUpdateMs: 6 * 60 * 60 * 1000, cliRetryMs: 30 * 60 * 1000, cliWaitMs: 3000 };
// 선점 확인이 이 오류면 그 요청은 이 실행기 것이 아니다(지워졌거나 닫혔거나 다른 연결·시도로 넘어감)
const SETTLE_GONE = new Set(['NOT_FOUND', 'REQUEST_CLOSED', 'NOT_OWNER', 'ATTEMPT_CHANGED', 'CLAIMED', 'CLAIM_REQUIRED']);
const DEFAULT_LOG = (line) => process.stderr.write(`[hwpx 개인 AI] ${line}\n`);
const stopError = () => Object.assign(new Error('작업 중단'), { code: 'ABORTED' });
const checkSignal = (signal) => { if (signal?.aborted) throw stopError(); };
const identity = (r) => `${r.docId}:${r.rid}`;

function abortable(promise, signal) {
  if (signal.aborted) return Promise.reject(stopError());
  return new Promise((resolve, reject) => {
    const cancel = () => reject(stopError());
    signal.addEventListener('abort', cancel, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
  });
}

/** 실행기 제어 REST 의 선점 상태(server/mcp2/service.js agentClaimState) → 실행기 안의 요청 표 */
// [hwpx-cowork] 2026-12-13 두 실행(끊긴 실행 + 다시 시작한 실행)의 사용량 더하기 — 수는 더하고 '모델 호출 수 미확인'은 어느 한쪽이면 참(server/edit-usage.js 의 칸)
function addUsage(a, b) {
  if (!a) return b; if (!b) return a;
  const out = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (k === 'modelCallsUnknown') { if (a[k] || b[k]) out[k] = true; continue; }
    const x = Number.isSafeInteger(a[k]) ? a[k] : 0; const y = Number.isSafeInteger(b[k]) ? b[k] : 0;
    if (Number.isSafeInteger(a[k]) || Number.isSafeInteger(b[k])) out[k] = x + y;
  }
  return out;
}
const requestOf = (state) => ({ docId: state.doc_id, rid: state.request_id, attempt: Number(state.attempt) || 1, claim: { expires: state.expires ?? null } });

/**
 * createApiWorker({ url, token, ai, agent, fetchImpl, timing, log })
 * ai.runMcp(job, ctx)(CLI 실행기 — 모델이 브리지로 MCP v3 에 붙는다) 또는 ai.runV2({ brief }, { toolContext })(API 실행기)가 요청 하나를 처리한다. 테스트에서는 가짜 AI 를 넣는다.
 * SSE 는 알림 힌트이며 실제 권한·대상·순서는 맡기 REST(POST /api/agent/requests/claim — 내 요청만)로 매번 확인한다.
 */
export function createApiWorker(options) { return new ApiWorker(options); }

class ApiWorker {
  constructor({ url = 'http://localhost:8787/mcp', token, ai, agent = '개인 API AI', clientName = 'hwpx-api-worker', tutorialOnly = false, fetchImpl = globalThis.fetch, timing = {}, log = DEFAULT_LOG, webDownload = null, sessions = null, cliUpdate = false } = {}) {
    this.cliUpdate = cliUpdate === true; this.cliUpdateAt = 0;   // [2026-12-23] 쉬는 동안 CLI 업데이트(scripts/ai-worker.mjs 가 켠다)
    this.sessions = sessions;   // [2026-12-23] 이 PC 의 AI 세션(server/runner-sessions.js RunnerSessions). 없으면 예전처럼 요청마다 임시 폴더
    this.webDownload = webDownload;   // [2026-12-11] 시험이 웹 받기를 바꿔 끼운다(server/runner-web-file.js)
    let parsed;
    try { parsed = new URL(url); } catch { throw new Error('중앙 MCP 주소 형식이 올바르지 않습니다'); }
    if (!['http:', 'https:'].includes(parsed.protocol) || !/\/mcp\/?$/.test(parsed.pathname) || parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new Error('중앙 MCP 주소는 인증정보가 없는 http(s)://서버/mcp 형식으로 적어 주세요');
    }
    if (!String(token || '').trim()) throw new Error('HWPX_COWORK_TOKEN 이 필요합니다');
    // MCP v3 로 처리하는 실행기만 받는다 — 예전 연결의 API 길(ai.run: 최종 JSON 을 실행기가 propose_* 로 저장)은 2026-12-03 지웠다
    if (typeof ai?.runMcp !== 'function' && typeof ai?.runV2 !== 'function') throw new Error('AI 실행기(runMcp 또는 runV2 — MCP v3)가 필요합니다');
    this.url = parsed; this.token = token; this.ai = ai; this.agent = agent; this.clientName = clientName; this.fetch = fetchImpl; this.log = log;
    this.tutorialOnly = tutorialOnly === true;
    this.timing = { ...DEFAULT_TIMING, ...timing };
    this.session = crypto.randomBytes(18).toString('base64url');
    this.active = null; this.running = false; this.stopped = false;
    this.wakeRequested = false; this.drainTask = null; this.sseTask = null; this.waiters = new Set();
    this.shutdown = new AbortController();
    this.statsValue = { completed: 0, failed: 0, cancelled: 0, reconnects: 0, duplicated: 0 };
    // 웹의 연결별 모델·추론 강도(server/ai-run.js): 실행할 때 준 값(--model·--effort)을 기본으로 두고, 요청마다 웹 값으로 바꿔 끼운다
    this.runKind = ai.runKind || null; this.baseRun = ai.runSettings ? { ...ai.runSettings } : null; this.lastRun = null;
    this.webRun = {};
    this.requestRunKind = this.baseRun && typeof ai.setRunSettings === 'function' ? this.runKind : null;
  }

  /** 요청 설정이 우선한다. 통신 오류가 나도 직전 요청의 임시 설정을 다음 요청에 재사용하지 않는다. */
  async applyRunSettings(signal, requested = null) {
    const invalid = () => Object.assign(new Error('지정한 모델·추론 강도를 이 실행기에 적용할 수 없습니다'), { code: 'BAD_REQUEST_RUN' });
    if (requested && requested.kind !== this.requestRunKind) throw invalid();
    if (!this.requestRunKind) return;
    try {
      const res = await this.fetch(`${apiBaseFrom(this.url)}/api/me/ai-run`, { headers: { Authorization: `Bearer ${this.token}` }, signal, redirect: 'error' });
      if (res.ok) this.webRun = (await res.json())?.settings?.[this.runKind] || {};
    } catch { /* 마지막으로 읽은 계정 설정으로 돌아간다 */ }
    checkSignal(signal);
    // [hwpx-cowork] 2026-12-08 실행기만 고정한 요청(모델·추론 강도 모두 비움 — pin)은 그 실행기의 서버/계정 기본값으로 처리한다
    if (requested && !requested.model && !requested.effort) requested = null;
    let web = this.webRun;
    let run = { model: requested?.model || web.model || this.baseRun.model || null,
      effort: requested ? requested.effort || null : web.effort || this.baseRun.effort || null };
    if (this.runKind === 'codex') run.modelSelection = requested ? 'manual' : web.modelSelection || this.baseRun.modelSelection || 'manual';
    try { this.ai.setRunSettings(run); }
    catch {
      if (requested) throw invalid();
      web = {}; run = this.baseRun;
      try { this.ai.setRunSettings(run); } catch { throw invalid(); }
    }
    const sig = `${run.model || ''}|${run.effort || ''}|${run.modelSelection || ''}`;
    if (sig !== this.lastRun) { this.lastRun = sig; this.say(`모델 ${run.model || '기본'} · 추론 강도 ${run.effort || '기본'}${run.modelSelection === 'auto' ? ' · Codex 자동 선택' : ''}${requested ? ' (요청 설정)' : web.model || web.effort || web.modelSelection ? ' (웹 설정)' : ''}`); }
  }

  /** 이 계정으로 쓸 수 있는 모델 목록을 웹에 알린다(PUT /api/me/ai-run/catalog — 목록 조회만, 모델 호출 없음) */
  //   켤 때 한 번, 그 뒤 timing.modelsMs 마다 다시 알린다(목록이 같아도 알려 웹의 '목록 시각'을 새로 한다). 로그는 처음과 목록이 바뀐 때만.
  async reportModels() {
    if (!this.runKind || typeof this.ai.listModels !== 'function') return null;
    if (this.modelsBusy) return null;
    this.modelsBusy = true;
    try {
      const models = await this.ai.listModels({ signal: this.shutdown.signal });
      if (!Array.isArray(models) || !models.length) return null;
      const res = await this.fetch(`${apiBaseFrom(this.url)}/api/me/ai-run/catalog`, { method: 'PUT', headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: this.runKind, models }), redirect: 'error', signal: this.shutdown.signal });
      if (res.ok) {
        const ids = models.map((m) => m.id);
        const before = this.reportedModels;
        this.reportedModels = ids;
        if (!before) this.say(`쓸 수 있는 모델 ${models.length}개를 웹에 알렸습니다(웹의 'AI 모델·추론 강도'에서 고릅니다).`);
        else if (before.join('\n') !== ids.join('\n')) {
          const added = ids.filter((id) => !before.includes(id)); const removed = before.filter((id) => !ids.includes(id));
          this.say(`모델 목록이 바뀌어 웹에 알렸습니다(${models.length}개${added.length ? ` · 새 모델 ${added.join('·')}` : ''}${removed.length ? ` · 빠진 모델 ${removed.join('·')}` : ''}).`);
        }
        return models.length;
      }
    } catch { /* 목록은 없어도 처리에는 지장 없다 */ }
    finally { this.modelsBusy = false; }
    return null;
  }

  say(line) { try { this.log(line); } catch { /* 로그 실패는 작업과 무관 */ } }
  /** 로그·실패 문구에 쓸 처리자 이름(Codex·Claude Code·Gemini CLI·Antigravity·API 실행기가 같은 MCP 경로를 쓴다) */
  who() {
    const a = String(this.agent || '');
    return /claude/i.test(a) ? 'Claude Code' : /codex/i.test(a) ? 'Codex' : /antigravity|\bagy\b/i.test(a) ? 'Antigravity' : /gemini/i.test(a) ? 'Gemini CLI' : (a || 'AI');
  }
  // 실행기 자신의 대기열 맡기·선점 갱신·실패·사용량은 실행기 제어 REST 로 한다(this.rest — 2026-12-03, 예전 연결의 도구 대신). 모델이 쓰는 연결은 따로 — 브리지·API 도구(MCP v3).
  /**
   * 이 실행기 토큰의 사용자 이름(GET /api/me — 한 번 읽고 기억). 개인 지침은 이 사람이 맡긴 요청에만 쓴다(server/personal-instructions.js, 2026-12-02).
   * 읽지 못하면 null — 그러면 어느 요청도 본인 요청으로 보지 않는다
   */
  async ownerName(signal) {
    if (this._ownerName !== undefined) return this._ownerName;
    try {
      const res = await this.fetch(`${apiBaseFrom(this.url)}/api/me`, { headers: { Authorization: `Bearer ${this.token}` }, signal, redirect: 'error' });
      const name = res.ok ? (await res.json())?.name : null;
      this._ownerName = typeof name === 'string' && name ? name : null;
    } catch { if (signal?.aborted) return null; this._ownerName = null; }
    if (this._ownerName === null) setTimeout(() => { if (this._ownerName === null) this._ownerName = undefined; }, 60000).unref?.();   // 잠깐의 실패는 1분 뒤 다시 묻는다
    return this._ownerName;
  }
  async isPersonal(requester, signal) { return isOwnRequest(requester, await this.ownerName(signal)); }

  // ── AI 세션(2026-12-23 사용자 지시 — server/runner-sessions.js · 서버 쪽 server/ai-sessions.js) ──
  get sessionCapable() { return !!this.sessions && !this.tutorialOnly && typeof this.ai.runMcp === 'function' && SESSION_KINDS.includes(this.runKind); }
  /** 세션 설정(요청마다 읽는다) → 설정 | null(세션을 모르는 옛 서버). 읽지 못하면 두 번 더 해 보고 던진다 — 앞서 읽은 값을 쓰면 그새 사용자가 끈 권한이 되살아난다 */
  async sessionPrefs(signal) {
    for (let n = 0; ; n++) try {
      const res = await this.fetch(`${apiBaseFrom(this.url)}/api/me/ai-sessions/runner`, { headers: this.headers(), signal, redirect: 'error' });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const got = await res.json(); this.sessions.setOwner(got.serverId, got.user); return got.prefs;
    } catch { checkSignal(signal); if (n >= 2 || this.stopped) throw Object.assign(new Error('AI 세션 설정을 읽지 못했습니다'), { code: 'SESSION_PREFS' }); await this.pause(700); }
  }
  /** 본인 요청이면 그 문서의 세션을 연다. 남의 요청·API 실행기·옛 서버는 null(예전처럼 임시 폴더) */
  async openWorkspace(personal, { docId, title, thread }, signal) {
    if (!personal || !this.sessionCapable) return null;
    const prefs = await this.sessionPrefs(signal); if (!prefs) return null;
    let ws;
    try { ws = await this.sessions.open({ prefs, kind: this.runKind, docId, title, thread: thread || 'main' }); }
    catch (e) { debugRecord('worker.session.error', debugError(e)); throw Object.assign(new Error('작업 폴더를 열지 못했습니다'), { code: 'SESSION_FOLDER' }); }
    ws.permissions = prefs.permissions;
    this.say(`작업 폴더 ${ws.work}${ws.conversation ? ' — 앞 대화를 이어갑니다' : ''}${this.sessions.rootError ? ` (지정한 자리: ${this.sessions.rootError})` : ''}`);
    return ws;
  }
  /** 요청이 끝난 세션: 기록을 남기고 닫는다. 실패해도 요청 결과에는 영향이 없다 */
  async closeWorkspace(ws, { rid, brief, answer }) {
    if (!ws) return;
    // 답 조회가 붙잡혀도 15초까지만 — 그동안 잠금이 남고 다음 요청이 밀린다
    try { const a = await Promise.race([answer().catch(() => null), new Promise((r) => { setTimeout(r, 15000, null).unref?.(); })]); ws.record({ rid, instruction: brief?.instruction, title: brief?.title || ws.title, label: this.who(), answer: a?.answer, status: a?.status }); }
    catch (e) { debugRecord('worker.session.error', debugError(e)); this.say('세션 기록을 남기지 못했습니다.'); }
    finally { try { await ws.close(); } catch (e) { debugRecord('worker.session.error', debugError(e)); } }
    void this.sessionCommands();   // 목록을 알리고, 작업 중이라 미룬 기억 지우기를 이어 한다
  }
  async reportSessions() {
    if (!this.sessionCapable || this.stopped) return;
    try { const prefs = await this.sessionPrefs(this.shutdown.signal); if (prefs) await this.rest('PUT', '/api/me/ai-sessions/runner', { ...this.sessions.list(prefs), kind: this.runKind }); }
    catch (e) { debugRecord('worker.session.error', debugError(e)); }
  }
  /** 웹의 [폴더 열기]·[기억 지우기]·[삭제] 를 이 PC 에서 처리하고 목록을 알린다. 요청 처리와 따로 돈다 */
  async sessionCommands() {
    if (!this.sessionCapable || this.stopped) return;
    if (this.commandTask) { this.commandAgain = true; return this.commandTask; }
    this.commandTask = (async () => {
      do {
        this.commandAgain = false; let changed = false;
        try {
          const prefs = await this.sessionPrefs(this.shutdown.signal); if (!prefs) return;
          await this.reportSessions();   // 서버가 이 실행기의 PC 를 알게 먼저 알린다
          const tried = [];
          for (let n = 0; n < 50 && !this.stopped; n++) {
            const c = await this.rest('POST', '/api/me/ai-sessions/runner/claim', { host: this.sessions.host, skip: tried }); if (!c?.id) break;
            let error = null; let busy = false; tried.push(c.id);
            try {
              if (c.action === 'open') await this.sessions.openFolder(prefs, c.key, { root: c.root });
              else {
                const key = c.key || `${c.docId}-${this.sessions.owner}`;
                const { left } = await this.sessions.remove(prefs, key, { what: c.action === 'delete' ? 'all' : 'memory', thread: c.thread || null, root: c.root ?? null });
                if (left.length) error = `작업 폴더와 기록은 정리했지만 ${left.join('·')} 에 저장된 대화는 지우지 못했습니다`;
              }
            } catch (e) { busy = e.code === 'SESSION_BUSY'; if (c.thread && e.code === 'NO_SESSION') error = null; else error = ['NO_SESSION', 'SESSION_BUSY', 'SESSION_IN_USE', 'ROOT_CHANGED'].includes(e.code) ? e.message : '처리하지 못했습니다'; debugRecord('worker.session.error', debugError(e)); }
            await this.rest('POST', '/api/me/ai-sessions/runner/done', { id: c.id, host: this.sessions.host, ok: !error, error, busy });
            changed = changed || c.action !== 'open';
          }
          if (changed) await this.reportSessions();
        } catch (e) { debugRecord('worker.session.error', debugError(e)); return; }
      } while (this.commandAgain && !this.stopped);
    })().finally(() => { this.commandTask = null; });
    return this.commandTask;
  }

  headers() { return { Authorization: `Bearer ${this.token}`, 'X-Hwpx-Agent-Session': this.session }; }
  stats() { return { ...this.statsValue, active: this.active ? { docId: this.active.request.docId, rid: this.active.request.rid } : null }; }

  start() {
    if (this.stopped) throw new Error('종료한 AI 실행기는 다시 시작할 수 없습니다');
    if (this.running) return this;
    this.running = true;
    this.poll = setInterval(() => this.wake(), this.timing.pollMs);
    this.sseTask = this.listen();
    this.wake();
    void this.reportModels();
    void this.sessionCommands();
    if (this.runKind && typeof this.ai.listModels === 'function' && this.timing.modelsMs > 0) {
      this.modelsTimer = setInterval(() => void this.reportModels(), this.timing.modelsMs);
      this.modelsTimer.unref?.();
    }
    return this;
  }

  async stop() {
    if (this.stopped) return;
    this.stopped = true; this.running = false; clearInterval(this.poll); clearInterval(this.modelsTimer); clearTimeout(this.cliWait);
    this.shutdown.abort();
    this.sseController?.abort(); this.active?.controller.abort();
    this.sseReader?.cancel().catch(() => {});
    for (const wake of [...this.waiters]) wake();
    await Promise.allSettled([this.drainTask, this.sseTask]);
  }

  async pause(ms) {
    if (this.stopped) return;
    await new Promise((resolve) => {
      const done = () => { clearTimeout(timer); this.waiters.delete(done); resolve(); };
      const timer = setTimeout(done, ms); this.waiters.add(done);
    });
  }

  /**
   * 실행기 제어 REST 하나(server/routes/documents.js — 실행기 세션 머리글로 선점을 잡는다). 2xx 가 아니면 서버의 오류 이름(code)으로 던진다.
   * 404 인 맡기는 이 판 실행기를 모르는 옛 서버 — SERVER_UPDATE_REQUIRED
   */
  async rest(method, path, body = null, signal = null) {
    signal = signal ? AbortSignal.any([signal, this.shutdown.signal]) : this.shutdown.signal;
    checkSignal(signal);
    debugRecord('worker.rest.call', { method, path, body });
    const res = await this.fetch(`${apiBaseFrom(this.url)}${path}`, { method, headers: { ...this.headers(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify({ ...body, agent: this.agent }) } : {}), redirect: 'error', signal });
    let value = null; try { value = await res.json(); } catch { value = null; }
    debugRecord('worker.rest.result', value, { status: res.status, path });
    if (!res.ok) {
      const code = typeof value?.error === 'string' && /^[A-Z_]+$/.test(value.error) ? value.error : res.status === 404 && path === '/api/agent/requests/claim' ? 'SERVER_UPDATE_REQUIRED' : 'TOOL_FAILED';
      throw Object.assign(new Error('중앙 서버가 작업을 받지 못했습니다'), { code });
    }
    return value;
  }
  /** 요청 하나의 선점 상태(GET …/claim — 문서를 읽지 않는다) */
  async state(request, signal) {
    return this.rest('GET', `/api/docs/${encodeURIComponent(request.docId)}/requests/${request.rid}/claim`, null, signal);
  }

  wake() {
    if (this.stopped || !this.running) return;
    this.wakeRequested = true;
    if (this.drainTask) return;
    this.drainTask = this.drain().catch(() => this.say('중앙 서버 연결을 확인한 뒤 다시 시도합니다.')).finally(() => {
      this.drainTask = null;
      if (this.wakeRequested && !this.stopped) this.wake();
    });
  }

  async drain() {
    do {
      this.wakeRequested = false;
      if (await this.cliBusyElsewhere()) return;
      while (!this.stopped) {
        const got = await this.rest('POST', '/api/agent/requests/claim', { ...(this.tutorialOnly ? { tutorial_only: true } : {}), ...(this.requestRunKind ? { run_kind: this.requestRunKind } : {}) });
        if (!got || got.none) break;
        const request = requestOf(got);
        await this.settle(request, this.process(request), async () => {
          const s = await this.state(request);
          return !(s.status === 'working' && s.mine === true && s.expired === false);
        });
      }
      // [office] HWPX 대기열이 빈 뒤에만 office(DOCX·PPTX·XLSX) 요청 하나 — 처리한 뒤에는 HWPX 대기열부터 다시 본다(HWPX 처리 순서·도구는 그대로, 2026-12-01)
      if (!this.stopped && await this.drainOffice()) this.wakeRequested = true;
      if (!this.wakeRequested) await this.maintainCli();
    } while (this.wakeRequested && !this.stopped);
  }

  /** [2026-12-23] 다른 실행기가 이 PC 의 CLI 를 바꾸는 중이면 요청을 맡지 않고 잠시 뒤 다시 본다 */
  async cliBusyElsewhere() {
    if (!this.cliUpdate || typeof this.ai.cliUpdating !== 'function' || !await this.ai.cliUpdating()) return false;
    clearTimeout(this.cliWait); this.cliWait = setTimeout(() => this.wake(), this.timing.cliWaitMs); this.cliWait.unref?.();
    return true;
  }
  /**
   * [2026-12-23 사용자 지시] 맡을 요청이 없을 때 CLI 를 새 판으로 올리고 모델 목록을 다시 알린다 — 새 모델마다 실행기를 배포하지 않게.
   * drain 안에서만 부른다: 바꾸는 동안 새 요청을 맡지 않고, 그새 온 알림(wake)은 끝난 뒤 이어진다. 실패해도 요청 처리에는 영향이 없다
   */
  async maintainCli() {
    if (!this.cliUpdate || this.stopped || typeof this.ai.updateCli !== 'function' || Date.now() < this.cliUpdateAt || this.modelsBusy) return;
    this.cliUpdateAt = Date.now() + this.timing.cliUpdateMs;
    this.modelsBusy = true;   // 목록 받기도 같은 CLI 를 띄운다 — 겹치지 않게
    let res = null;
    try { res = await this.ai.updateCli({ signal: this.shutdown.signal }); }
    catch (e) { debugRecord('worker.cli.update.error', debugError(e)); }
    finally { this.modelsBusy = false; }
    debugRecord('worker.cli.update', res);
    if (res?.status === 'busy') this.cliUpdateAt = Date.now() + this.timing.cliRetryMs;
    const line = res?.status === 'updated' ? `${this.who()} 를 ${res.from} 에서 ${res.to} 로 업데이트했습니다.`
      : res?.status === 'busy' && res.to ? `${this.who()} 새 판(${res.to})이 있지만 다른 곳에서 쓰는 중이라 나중에 업데이트합니다.`
        : res?.status === 'failed' ? `${this.who()} 를 업데이트하지 못했습니다${res.reason ? ` — ${res.reason}` : ''}.` : null;
    if (line && line !== this.cliLine) this.say(line);
    this.cliLine = line;
    if (res?.status === 'updated') await this.reportModels();
  }

  // ── office(GenOffice 문서) 요청 — 2026-12-01 사용자 결정 '실행기가 office 도 맡기'. HWPX 의 MCP 도구·대기열·프롬프트는 쓰지 않는다:
  //    맡기·상태·맡은 시간 늘리기·사용량·실패는 REST(/api/office-agent/…, 이 실행기 세션 머리글), 모델은 office 작업 꼴(job.type 'office', job.kind)로 띄워
  //    그 종류의 MCP 서버(/mcp/docx·pptx·xlsx — server/office-mcp.js, HWPX v3 와 같은 다섯 도구)에 같은 세션으로 붙인다(server/codex-mcp.js)

  /** [hwpx-cowork 2026-12-02] office 요청도 맡는가 — MCP v3 로 모델을 띄우는 모든 CLI 실행기(Codex·Claude Code·Gemini CLI·Antigravity)와 API 실행기(OpenAI·Claude·Gemini). 튜토리얼 전용 실행기는 맡지 않는다 */
  get officeCapable() {
    if (this.tutorialOnly) return false;
    if (typeof this.ai.runMcp === 'function' && ['codex', 'claude-code', 'gemini-cli', 'antigravity'].includes(this.runKind)) return true;
    return this.apiV2;
  }

  /**
   * [hwpx-cowork] 2026-12-16 요청 하나의 처리(task)가 끝나기를 기다리되, 그 요청이 서버에서 이미 끝났거나(done·failed·취소·질문 대기)
   * 이 실행기 것이 아니게 된 뒤(isClosed) timing.settleMs 가 지나도 처리가 끝나지 않으면 멈추고(abort) 다음 요청으로 넘어간다.
   * 사례: Codex 가 끝낸 요청의 임시 폴더 정리가 남은 한/글 파일에 막혀 몇 시간 끝나지 않아, 실행기가 켜져 있는데도 다음 요청을 맡지 않았다
   * (docs/CLAUDE_HISTORY.md#r20261216-runner-cleanup). 처리 중(working·내 선점)인 동안은 기다린다 — 모델 실행 시간은 제한하지 않는다
   */
  async settle(request, task, isClosed) {
    let finished = false;
    const end = task.then(() => {}, () => {}).finally(() => { finished = true; });
    let closedAt = null;
    while (!finished && !this.stopped) {
      let timer;
      await Promise.race([end, new Promise((resolve) => { timer = setTimeout(resolve, this.timing.settleCheckMs); timer.unref?.(); })]);
      clearTimeout(timer);
      if (finished || this.stopped) break;
      let closed = false;
      try { closed = await isClosed(); }
      catch (e) { closed = SETTLE_GONE.has(e?.code); }   // 연결 오류는 다음 확인 때 다시
      if (!closed) { closedAt = null; continue; }
      closedAt ??= Date.now();
      if (Date.now() - closedAt < this.timing.settleMs) continue;
      this.say(`요청 #${request.rid}은 서버에서 끝났는데 실행기 마무리가 ${Math.round(this.timing.settleMs / 1000)}초 넘게 끝나지 않아, 마무리를 멈추고 다음 요청으로 넘어갑니다.`);
      if (this.active && identity(this.active.request) === identity(request)) { this.active.controller.abort(); this.active = null; }
      this.statsValue.abandoned = (this.statsValue.abandoned || 0) + 1;
      return;
    }
    await task;   // 끝난 처리의 오류는 예전처럼 drain 으로
  }

  /** office 요청 하나를 맡아 처리했으면 true. 서버가 office 를 모르거나 꺼져 있으면(404) 10분 동안 묻지 않는다. 오류는 HWPX 처리를 막지 않는다 */
  async drainOffice() {
    if (!this.officeCapable || Date.now() < (this.officeRetryAt || 0)) return false;
    let task;
    try {
      const res = await this.fetch(`${apiBaseFrom(this.url)}/api/office-agent/claim`, { method: 'POST', headers: { ...this.headers(), 'Content-Type': 'application/json' },
        // format 2 = 맡기 응답 { doc, kind, rid, attempt, expires, run_settings, brief }(종류별 MCP 서버 — 12-01 저녁). 서버는 이 표시가 없는 옛 실행기에 맡기지 않는다
        body: JSON.stringify({ format: 2, ...(this.requestRunKind ? { run_kind: this.requestRunKind } : {}), agent: this.agent }), redirect: 'error', signal: this.shutdown.signal });
      if (res.status === 404) { this.officeRetryAt = Date.now() + 10 * 60 * 1000; return false; }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      task = await res.json();
    } catch { if (!this.stopped) { this.officeRetryAt = Date.now() + 60 * 1000; this.say('DOCX·PPTX·XLSX 요청 확인에 실패해 1분 뒤 다시 봅니다.'); } return false; }
    if (!task || task.none || !task.doc || !Number.isSafeInteger(task.rid) || !task.brief) return false;
    // 맡기 응답이 예전 꼴(종류별 MCP 서버가 없는 서버)이면 처리하지 않는다 — 그 요청은 맡은 시간이 끝나면 다른 연결이 이어받는다
    if (!['docx', 'pptx', 'xlsx'].includes(task.kind)) { this.officeRetryAt = Date.now() + 10 * 60 * 1000; return false; }
    // 2026-12-16 끝난 요청의 마무리가 멈추면 넘어간다(settle — HWPX 요청과 같게)
    const attempt = Number(task.attempt) || 1;
    await this.settle({ docId: task.doc, rid: task.rid }, this.processOffice(task), async () => {
      const res = await this.fetch(`${apiBaseFrom(this.url)}/api/office-agent/${encodeURIComponent(task.doc)}/requests/${task.rid}`, { headers: this.headers(), redirect: 'error', signal: this.shutdown.signal });
      if (res.status === 404) return true;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const s = await res.json();
      return !(s.status === 'working' && s.mine && Number(s.attempt) === attempt);
    });
    return true;
  }

  async processOffice(task) {
    return withAiDebug({ context: { route: 'worker-office', docId: task.doc, requestId: task.rid, attempt: task.attempt, agent: this.agent, session: this.session } }, () => this.processOfficeRecorded(task));
  }

  async processOfficeRecorded(task) {
    debugRecord('worker.office', { doc: task.doc, rid: task.rid, kind: task.kind, attempt: task.attempt });
    const attempt = Number(task.attempt) || 1;
    const request = { docId: task.doc, rid: task.rid, attempt, office: true };
    const controller = new AbortController(); const signal = AbortSignal.any([controller.signal, this.shutdown.signal]);
    const active = { request, controller }; this.active = active;
    const base = `${apiBaseFrom(this.url)}/api/office-agent/${encodeURIComponent(task.doc)}/requests/${task.rid}`;
    const post = (sub, body) => this.fetch(`${base}/${sub}`, { method: 'POST', headers: { ...this.headers(), 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, attempt }), redirect: 'error', signal: this.shutdown.signal });
    const state = async (detail = false) => {
      const res = await this.fetch(detail ? `${base}?detail=1` : base, { headers: this.headers(), redirect: 'error', signal: this.shutdown.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    };
    const fail = async (error, source = null) => { try { await post('fail', { error, ...(source ? { error_source: source } : {}), agent: this.agent }); } catch { this.say('실패 상태를 전송하지 못했습니다.'); } };
    const label = { docx: 'Word', pptx: 'PowerPoint', xlsx: 'Excel' }[task.kind] || 'office';
    // 맡은 시간 늘리기(HWPX 실행기와 같은 박자 — 남은 시간의 1/3, 많아야 30초마다). 사람이 [취소]했거나 시도가 바뀌었거나 다른 연결이 맡았으면 모델을 멈춘다.
    // 모델이 끝낸(done·failed) 직후 CLI 가 끝나기까지는 늘리지도 멈추지도 않는다
    let timer = null;
    const schedule = (expires) => {
      const remaining = Date.parse(expires || '') - Date.now();
      const delay = Number.isFinite(remaining) ? Math.max(10, Math.min(30000, remaining / 3)) : 30000;
      timer = setTimeout(async () => {
        try {
          const s = await state();
          if (['done', 'failed', 'awaiting_answer'].includes(s.status)) return;
          if (s.status !== 'working' || !s.mine || Number(s.attempt) !== attempt) { controller.abort(); return; }
          const res = await post('renew', { attempt });
          if (res.ok) { schedule((await res.json()).expires); return; }
          const s2 = await state().catch(() => null);
          if (!s2 || !['done', 'failed'].includes(s2.status)) controller.abort();
        } catch { if (!signal.aborted && !this.stopped) schedule(null); }
      }, delay);
      timer.unref?.();
    };
    schedule(task.expires);
    let completed; let workspace = null;
    try {
      await this.applyRunSettings(signal, task.run_settings);
      this.say(`${this.who()}가 ${label} 문서 요청 #${task.rid}을 작업 도구(task·read·ask·edit·finish — GenOffice op)로 처리합니다.`);
      if (typeof this.ai.runMcp === 'function') {
        const personal = await this.isPersonal(task.by, signal);
        if (personal && this.sessionCapable) { const s = await state(true); workspace = await this.openWorkspace(personal, { docId: task.doc, title: s.title, thread: s.thread }, signal); }
        completed = await this.ai.runMcp({ type: 'office', kind: task.kind, docId: task.doc, requestId: task.rid, attempt, surface: 'v3' },
          { url: this.url.href, token: this.token, session: this.session, signal, brief: task.brief, personal, ...(workspace ? { workspace } : {}) });
      } else {
        const tools = await this.officeApiTools(task, attempt, state, signal);
        try {
          completed = await abortable(this.ai.runV2({ brief: task.brief, office: true, system: officeSystemInstructions(task.brief) }, { signal, toolContext: tools.context }), signal);
        } finally { await tools.close(); }
      }
      this.codexFailStreak = 0;   // [hwpx-cowork] 2026-12-19 실행이 끝까지 돌았다 — 잇단 CODEX_FAILED 셈을 비운다(stopOnFailure)
      this.reportModelSelection(completed);
      this.reportUsage(completed?.usage, completed?.execution);
      const s = await state();
      if (s.askedAttempt === attempt) {
        this.say('질문을 보냈습니다. 답변이 도착하면 같은 요청을 이어서 처리합니다.');
      } else if (s.attempt !== attempt) { return; }
      else if (s.status === 'working') {
        await fail(`${this.who()}가 요청을 끝내는 도구(edit 의 done 또는 finish)를 부르지 않고 멈췄습니다. 남은 제안을 확인한 뒤 다시 요청해 주세요.`);
        this.statsValue.failed++; this.say(`${this.who()}가 ${label} 요청의 완료를 등록하지 않아 실패로 표시했습니다.`);
      } else {
        this.statsValue[s.status === 'done' ? 'completed' : s.status === 'failed' ? 'failed' : 'cancelled']++;
        this.say(s.status === 'done' ? `${label} 문서 요청을 완료했습니다. 결과는 편집기에서 확인할 수 있습니다.` : `${label} 문서 요청이 ${s.status === 'failed' ? '실패로' : '취소로'} 끝났습니다.`);
      }
      await this.persistOfficeUsage(post, completed);
    } catch (e) {
      debugRecord('worker.office.error', debugError(e));
      this.reportModelSelection(e);
      let final = null; try { final = await state(); } catch { /* 아래 공통 처리 */ }
      if (final?.askedAttempt === attempt) { await this.persistOfficeUsage(post, completed || e); return; }
      if (final && final.attempt !== attempt) return;
      if (final && ['done', 'failed', 'cancelled'].includes(final.status)) {
        this.statsValue[final.status === 'done' ? 'completed' : final.status === 'failed' ? 'failed' : 'cancelled']++;
        if (final.status !== 'cancelled') await this.persistOfficeUsage(post, completed || e);
        return;
      }
      if (signal.aborted || this.stopped || e?.code === 'ABORTED') { this.statsValue.cancelled++; return; }
      this.statsValue.failed++;
      if (e?.usage) this.reportUsage(e.usage, e.execution);
      const { error: cause, source } = runnerFailure(e, { secrets: [this.token, this.ai?.key] });
      const message = e?.code === 'SESSION_FOLDER' || e?.code === 'SESSION_PREFS' ? `${e.message}. 웹 [AI 대화·작업 폴더]의 폴더 위치와 실행기 연결을 확인한 뒤 다시 요청해 주세요.` : e?.code === 'BAD_REQUEST_RUN' ? '지정한 모델·추론 강도를 이 실행기에 적용할 수 없습니다. 실행기에서 지원하는 값을 골라 주세요.'
        : cause;
      await fail(message, source);
      await this.persistOfficeUsage(post, e);
      this.say(`${message === cause ? '개인 AI 처리에 실패했습니다: ' : ''}${withSource(message, source)}`);
      if (this.stopOnFailure(e, ['CODEX_NOT_FOUND', 'CODEX_UNSUPPORTED', 'CODEX_AUTH_REQUIRED', 'CODEX_API_AUTH', 'CODEX_FAILED', 'GOOGLE_CLI_FAILED', 'GOOGLE_CLI_NOT_FOUND', 'GOOGLE_CLI_UNSUPPORTED', 'GOOGLE_CLI_AUTH_REQUIRED'])) {
        this.say('개인 AI 실행기를 중지합니다. 로그인·사용 권한·모델 설정을 점검하고 다시 켜 주세요. 남은 대기 요청은 유지됩니다.');
        void this.stop();
      }
    } finally {
      clearTimeout(timer);
      await this.closeWorkspace(workspace, { rid: task.rid, brief: task.brief, answer: () => state(true) });
      if (this.active === active) this.active = null;
    }
  }

  /**
   * [hwpx-cowork] 2026-12-11 사용자 지시(공동 서버는 AI 를 대신해 웹에 접속하지 않는다): save_result_file {url} 이면 서버로 넘기지 않고 이 PC 에서 받아
   * 그 요청의 결과 첨부로 올린다(server/runner-web-file.js — 올릴 수 있는 종류만, 압축은 이 실행기에 풀 작업 폴더가 없어 올리지 않는다). 아니면 null(서버 도구 그대로)
   */
  webFileCall(api, name, args, signal) {
    if (name !== 'save_result_file' || args?.url == null || args?.file != null) return null;
    const rid = Number(args.request_id);
    const upload = async (fileName, bytes) => {
      const files = new URL(`${apiBaseFrom(this.url)}/api/${api}/${encodeURIComponent(String(args.doc_id))}/requests/${rid}/files`);
      if (Number.isInteger(Number(args.expected_attempt)) && Number(args.expected_attempt) > 0) files.searchParams.set('attempt', String(args.expected_attempt));
      files.searchParams.set('agent', this.agent);
      const response = await this.fetch(files, { method: 'POST', body: bytes, headers: { ...this.headers(), 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(fileName) }, redirect: 'error', signal });
      let body = null; try { body = await response.json(); } catch { /* 글 아님 */ }
      if (!response.ok) throw Object.assign(new Error(String(body?.message || `서버가 ${response.status} 로 답했습니다`).slice(0, 300)), { code: String(body?.error || `HTTP_${response.status}`).slice(0, 40), mine: true });
      return body;
    };
    return runnerSaveToolResult({ url: args.url, file_name: args.file_name }, { upload, signal, ...(this.webDownload ? { download: this.webDownload } : {}) });
  }

  /** [hwpx-cowork] 2026-12-28 이 서버가 오래 걸리는 도구의 진행 알림을 보내는가(features.toolProgress). 모르면 고정 시간으로 기다린다(server/client-limits.js toolCallOptions) */
  async serverProgress(signal) {
    try { const res = await this.fetch(`${apiBaseFrom(this.url)}/api/config`, { signal: AbortSignal.any([signal, AbortSignal.timeout(this.timing.connectTimeoutMs)]), redirect: 'error' }); return res.ok && !!(await res.json()).features?.toolProgress; }
    catch { return false; }
  }

  /** [hwpx-cowork 2026-12-02] API v3 실행기가 office(DOCX·PPTX·XLSX) 요청을 처리할 때 여는 MCP 도구 연결(/mcp/<kind>) */
  async officeApiTools(task, attempt, state, signal) {
    const live = (s) => AbortSignal.any([s || signal, this.shutdown.signal]);
    const url = new URL(officeMcpUrl(this.url.href, task.kind)); url.searchParams.set('agent', this.agent);
    const client = new Client({ name: this.clientName, version: '0.4.1' }, { capabilities: {} });
    const transport = new StreamableHTTPClientTransport(url, { fetch: this.fetch, requestInit: { headers: { ...this.headers(), 'X-Hwpx-Mcp': '3', 'X-Hwpx-Tools': 'core' }, redirect: 'error' } });
    await client.connect(transport, { timeout: this.timing.connectTimeoutMs, signal: live(signal) });
    try {
      const progress = await this.serverProgress(live(signal));
      const context = await createApiToolContext({
        docId: task.doc, requestId: task.rid, attempt, extraTools: ['create_file'],   // office MCP 의 새 파일 만들기(2026-12-03)
        listTools: async () => { const tools = []; let cursor; do { const page = await client.listTools(cursor ? { cursor } : undefined, { signal: live(signal) }); tools.push(...page.tools); cursor = page.nextCursor; } while (cursor); return tools; },
        callTool: (name, args, toolSignal) => (this.webFileCall('office', name, args, live(toolSignal))
          ?? client.callTool({ name, arguments: args }, undefined, toolCallOptions({ progress, signal: live(toolSignal), timing: this.timing }))),
        assertCurrent: async () => {
          const s = await state();
          if (Number(s.attempt) !== attempt) throw Object.assign(stopError(), { code: 'ATTEMPT_CHANGED' });
          if (s.status !== 'working') throw Object.assign(stopError(), { code: 'REQUEST_CLOSED' });
          if (!s.mine) throw Object.assign(stopError(), { code: 'CLAIMED' });
        },
        requestStatus: () => state(),
      });
      return { context, close: () => client.close().catch(() => {}) };
    } catch (e) { await client.close().catch(() => {}); throw e; }
  }

  /** office 요청의 사용량·모델(HWPX 실행기의 persistNativeUsage 와 같은 뜻 — 모델이 끝낸 뒤 실행기가 덧붙인다). 실패해도 요청 처리에는 영향 없음 */
  async persistOfficeUsage(post, result) {
    if (!result?.usage && !result?.model && !result?.execution) return;
    try { await post('usage', { ...(result.usage ? { usage: result.usage } : {}), ...(result.model ? { model: result.model } : {}), execution: result.execution || 'tool-agent' }); }
    catch { /* 사용량 기록 실패는 무시 */ }
  }

  async listen() {
    let attempts = 0;
    while (!this.stopped) {
      const controller = new AbortController(); this.sseController = controller;
      const url = eventsUrlFrom(this.url, { channel: '1', session: this.session, agent: this.agent, client: this.clientName, run_kind: this.requestRunKind });
      let watchdog; const arm = (ms) => { clearTimeout(watchdog); watchdog = setTimeout(() => controller.abort(), ms); };
      const connectedAt = Date.now();
      try {
        arm(this.timing.connectTimeoutMs);
        const res = await this.fetch(url, { headers: { Authorization: `Bearer ${this.token}` }, signal: controller.signal, redirect: 'error' });
        if (!res.ok || !/text\/event-stream/i.test(res.headers.get('content-type') || '')) throw new Error('SSE 연결 실패');
        arm(this.timing.deadMs);
        const parser = createSseParser(({ event, data }) => {
          let value; try { value = JSON.parse(data); } catch { return; }
          if (event === 'snapshot' || event === 'ai_request' || (event === 'office_request' && this.officeCapable)) this.wake();
          if (event === 'snapshot' || event === 'ai_session') void this.sessionCommands();
          if (event === 'ai_request_cancelled' && this.active && identity(value) === identity(this.active.request)
            && Number(value.attempt || 1) === Number(this.active.request.attempt || 1)) this.active.controller.abort();
        });
        const reader = res.body.getReader(); this.sseReader = reader; const decoder = new TextDecoder();
        try {
          while (!this.stopped) {
            const { value, done } = await abortable(reader.read(), controller.signal); if (done) break;
            arm(this.timing.deadMs); parser(decoder.decode(value, { stream: true }));
          }
        } finally {
          reader.cancel().catch(() => {});
          try { reader.releaseLock(); } catch { /* fetch 가 pending read 를 정리한 뒤 lock 이 풀린다 */ }
          if (this.sseReader === reader) this.sseReader = null;
        }
      } catch { if (!this.stopped) this.say('요청 알림 연결을 다시 시도합니다.'); }
      finally { clearTimeout(watchdog); controller.abort(); }
      if (!this.stopped) {
        this.statsValue.reconnects++;
        if (Date.now() - connectedAt > 60000) attempts = 0;
        await this.pause(Math.min(this.timing.maxBackoffMs, this.timing.backoffMs * 2 ** Math.min(attempts++, 10)));
      }
    }
  }

  /** MCP v3 의 요청 내용(GET /api/docs/:id/requests/:rid/brief — server/mcp2/service.js agentBrief). 옛 서버면 SERVER_UPDATE_REQUIRED */
  async brief(request, signal) {
    const res = await this.fetch(`${apiBaseFrom(this.url)}/api/docs/${encodeURIComponent(request.docId)}/requests/${request.rid}/brief`, { headers: { ...this.headers(), 'X-Hwpx-Mcp': '3' }, signal, redirect: 'error' });
    if (res.status === 404) throw Object.assign(new Error('중앙 서버가 MCP v3 요청 내용을 지원하지 않습니다'), { code: 'SERVER_UPDATE_REQUIRED' });
    if (!res.ok) throw Object.assign(new Error('요청 내용을 읽지 못했습니다'), { code: 'TOOL_FAILED' });
    const brief = await res.json();
    if (brief.surface !== MCP_SURFACE) throw Object.assign(new Error('서버가 v3 TSV 요청 내용을 반환하지 않았습니다'), { code: 'SERVER_UPDATE_REQUIRED' });
    if (brief.doc_id !== request.docId || brief.request_id !== request.rid || Number(brief.attempt ?? 1) !== Number(request.attempt ?? 1)) throw Object.assign(stopError(), { code: 'ATTEMPT_CHANGED' });
    return brief;
  }

  /** API 모델(server/ai.js AiProposer)을 MCP v3 작업 도구로 돌리는가 — runV2 가 있고 도구를 쓰는 처리자. CLI 실행기(runMcp)는 따로 */
  get apiV2() { return typeof this.ai.runMcp !== 'function' && typeof this.ai.runV2 === 'function' && this.ai.supportsTools !== false; }

  /** 요청의 선점 상태만(REST …/claim — server/mcp2/service.js agentClaimState, 문서를 읽지 않는다) → { attempt, status, mine, expired, … }. 시도가 바뀌었으면 ATTEMPT_CHANGED */
  async claimState(request, signal) {
    let state;
    try { state = await this.state(request, signal); }
    catch (e) { if (e?.code === 'NO_DOC' || e?.code === 'NOT_FOUND') throw Object.assign(new Error('요청을 찾지 못했습니다'), { code: 'REQUEST_CLOSED' }); throw e; }
    this.assertAttempt(request, state);
    return state;
  }

  /**
   * API 모델 도구(server/api-mcp-tools.js): 이 요청 동안만 여는 MCP v3 연결 — 머리글 X-Hwpx-Tools: core, 같은 실행기 세션(X-Hwpx-Agent-Session)이라 선점이 같다.
   * 도구를 부르기 직전 확인과 끝내는 호출 뒤 요청 상태는 선점 상태 REST(claimState — Codex 실행기의 연결과 같다)
   */
  async apiToolsV2(request, signal) {
    const live = (s) => AbortSignal.any([s || signal, this.shutdown.signal]);
    const url = new URL(this.url); url.searchParams.set('agent', this.agent);
    const client = new Client({ name: this.clientName, version: '0.4.1' }, { capabilities: {} });
    const transport = new StreamableHTTPClientTransport(url, { fetch: this.fetch, requestInit: { headers: { ...this.headers(), 'X-Hwpx-Mcp': '3', 'X-Hwpx-Tools': 'core' }, redirect: 'error' } });
    await client.connect(transport, { timeout: this.timing.connectTimeoutMs, signal: live(signal) });
    try {
      const progress = await this.serverProgress(live(signal));
      const context = await createApiToolContext({
        docId: request.docId, requestId: request.rid, attempt: request.attempt ?? 1,
        listTools: async () => { const tools = []; let cursor; do { const page = await client.listTools(cursor ? { cursor } : undefined, { signal: live(signal) }); tools.push(...page.tools); cursor = page.nextCursor; } while (cursor); return tools; },
        callTool: (name, args, toolSignal) => (this.webFileCall('docs', name, args, live(toolSignal))
          ?? client.callTool({ name, arguments: args }, undefined, toolCallOptions({ progress, signal: live(toolSignal), timing: this.timing }))),
        assertCurrent: async (toolSignal) => {
          const state = await this.claimState(request, live(toolSignal));
          if (state.status !== 'working') throw Object.assign(stopError(), { code: 'REQUEST_CLOSED' });
          if (state.mine !== true || state.expired !== false) throw Object.assign(stopError(), { code: 'CLAIMED' });
        },
        requestStatus: (toolSignal) => this.claimState(request, live(toolSignal)),
        // OpenAI hosted 작업공간이 만든 파일을 요청 결과 첨부로(REST — 선점 세션·시도 검사)
        uploadFile: async ({ bytes, name }, toolSignal) => {
          if (/\.(png|jpe?g|gif|bmp)$/i.test(name)) { try { validateImage(bytes); } catch (e) { throw withWhere(e, `결과 파일 ${quote(name, 60)}`); } }   // [2026-12-11] 오류 자리 — 어느 파일인지
          const files = new URL(`${apiBaseFrom(this.url)}/api/docs/${encodeURIComponent(request.docId)}/requests/${request.rid}/files`);
          files.searchParams.set('attempt', String(request.attempt ?? 1)); files.searchParams.set('agent', this.agent);
          const response = await this.fetch(files, { method: 'POST', body: bytes, headers: { ...this.headers(), 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(name) }, redirect: 'error', signal: live(toolSignal) });
          if (!response.ok) {
            // [hwpx-cowork] 2026-12-11 오류 자리 — 어느 파일을 서버가 왜 거절했는지(HTTP 상태·서버 오류 코드·글)
            let body = null; try { body = await response.json(); } catch { /* 글 아님 */ }
            const why = body?.error || body?.message ? ` — ${String(body.error || '')}${body.error && body.message ? ': ' : ''}${String(body.message || '').slice(0, 240)}` : '';
            throw Object.assign(new Error(`API 결과 파일 저장 실패: ${quote(name, 60)} (HTTP ${response.status}${why})`), { code: 'API_FILE_SAVE' });
          }
          return response.json();
        },
      });
      return { context, close: () => client.close().catch(() => {}) };
    } catch (e) { await client.close().catch(() => {}); throw e; }
  }

  /**
   * 맡을 수 있는 MCP v3 도구가 있는지 본다(scripts/ai-worker.mjs --check — 요청을 맡거나 모델을 부르지 않는다): 같은 실행기 세션으로 /mcp 에 도구 범위 core 로 붙어 목록만 읽는다
   */
  async probeTools() {
    const url = new URL(this.url); url.searchParams.set('agent', this.agent);
    const client = new Client({ name: this.clientName, version: '0.4.1' }, { capabilities: {} });
    const transport = new StreamableHTTPClientTransport(url, { fetch: this.fetch, requestInit: { headers: { ...this.headers(), 'X-Hwpx-Mcp': '3', 'X-Hwpx-Tools': 'core' }, redirect: 'error' } });
    await client.connect(transport, { timeout: this.timing.connectTimeoutMs, signal: this.shutdown.signal });
    try {
      const tools = []; let cursor; const seen = new Set();
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined);
        tools.push(...page.tools); cursor = page.nextCursor;
        if (cursor && seen.has(cursor)) throw Object.assign(new Error('중앙 서버 도구 목록을 확인하지 못했습니다.'), { code: 'PREFLIGHT_FAILED' });
        if (cursor) seen.add(cursor);
      } while (cursor);
      return tools;
    } finally { await client.close().catch(() => {}); }
  }

  assertAttempt(request, current) {
    if (Number(current.attempt ?? 1) !== Number(request.attempt ?? 1)) throw Object.assign(stopError(), { code: 'ATTEMPT_CHANGED' });
  }

  /** 이 실행기가 맡아 처리 중인 요청인가(아니면 멈춘다) → 선점 상태 */
  async current(request, signal) {
    const current = await this.claimState(request, signal);
    if (current.status !== 'working' || current.mine !== true || current.expired !== false || current.instruction_hidden) throw stopError();
    return current;
  }

  /** 맡은 시간 늘리기(REST …/start). 모델이 끝낸(done·failed)·질문한 요청은 늘리지 않고 그 상태를 돌려준다 */
  async renew(request, signal) {
    const state = await this.claimState(request, signal);
    // 모델이 MCP 로 완료한 직후 CLI 가 종료되기까지의 짧은 구간에는 lease 를 갱신하지 않는다.
    if (['done', 'failed', 'awaiting_answer'].includes(state.status)) return state;
    if (state.status !== 'working' || state.mine !== true || state.expired !== false || state.instruction_hidden) throw stopError();
    const renewed = await this.rest('POST', `/api/docs/${encodeURIComponent(request.docId)}/requests/${request.rid}/start`, { attempt: request.attempt ?? 1, ...(this.requestRunKind ? { run_kind: this.requestRunKind } : {}) }, signal);
    this.assertAttempt(request, renewed);
    return renewed;
  }

  async process(request) {
    return withAiDebug({ context: { route: 'worker', docId: request.docId, requestId: request.rid, attempt: request.attempt ?? 1, agent: this.agent, session: this.session } }, () => this.processRecorded(request));
  }

  async processRecorded(request) {
    debugRecord('worker.request', request);
    const controller = new AbortController(); const signal = controller.signal;
    const active = { request, controller }; this.active = active;
    let timer; let renewal; let nativeResult; let workspace = null; let firstBrief = null;
    const schedule = (claim) => {
      const remaining = Date.parse(claim?.expires || '') - Date.now();
      const delay = Number.isFinite(remaining) ? Math.max(10, Math.min(30000, remaining / 3)) : 30000;
      timer = setTimeout(() => {
        renewal = this.renew(request, signal).then((r) => { checkSignal(signal); if (!['done', 'failed', 'awaiting_answer'].includes(r.status)) schedule({ expires: r.expires }); })
          .catch(() => controller.abort());
      }, delay);
    };
    schedule(request.claim);
    try {
      const current = await this.current(request, signal);
      await this.applyRunSettings(signal, current.run_settings);
      if (typeof this.ai.runMcp === 'function') {
        // CLI 실행기: 짧은 요청 내용(brief)을 받아 모델의 첫 입력에 싣고, 모델은 브리지로 MCP v3 작업 도구 다섯(task·read·ask·edit·finish)을 쓴다
        this.say(`${this.who()}가 작업 도구(task·read·ask·edit·finish)로 필요한 범위만 읽고 결과를 직접 등록합니다.`);
        const brief = await this.brief(request, signal);
        const personal = await this.isPersonal(current.by, signal);
        firstBrief = brief; workspace = await this.openWorkspace(personal, { docId: request.docId, title: brief.title, thread: current.thread }, signal);
        const runOnce = (b, resumed = null) => this.ai.runMcp({ type: 'request', docId: request.docId, requestId: request.rid, attempt: request.attempt ?? 1, surface: MCP_SURFACE },
          { url: this.url.href, token: this.token, session: this.session, signal, brief: b, personal, ...(workspace ? { workspace } : {}), ...(resumed ? { resumed } : {}) });
        let completed;
        try { completed = await runOnce(brief); }
        catch (e) {
          // [hwpx-cowork] 2026-12-13 사례 e5-cc-fail1: 결과 기록 없이 끊긴 실행(e.restartable — server/claude-cli-ai.js CLAUDE_CUT_OFF)은 요청이 아직 이 실행기 것으로
          // 처리 중이면 한 번 다시 시작한다(같은 시도·같은 선점, 새 요청 내용 — 앞 실행이 저장한 결과는 existing 으로 온다). 두 실행의 사용량은 더한다
          const again = await this.restartAfterCutOff(request, e, signal);
          if (!again) throw e;
          try { completed = await runOnce(again.brief, { why: e.cutOff }); }
          catch (e2) { throw Object.assign(e2, { usage: addUsage(e.usage, e2.usage), restarted: true }); }
          completed = { ...completed, usage: addUsage(e.usage, completed?.usage), restarted: true };
        }
        nativeResult = completed;
        this.cutOffStreak = 0; this.codexFailStreak = 0;
        this.reportModelSelection(completed);
        this.reportUsage(completed?.usage, completed?.execution);
        let finished = await this.claimState(request, signal);
        if (await this.questionPaused(request, finished, nativeResult)) return;
        // [hwpx-cowork] 2026-12-19 W6(2차 작성 평가 14번 첫 작성 — dry_run 둘 뒤 task 를 다시 부르고 결과 줄로 끝남, 저장한 것이 없어 '완료·실패를 등록하지 않았습니다'로 실패, 9.5분):
        // Claude Code 실행이 결과 줄은 냈는데 완료(edit 의 done·finish)도 저장한 결과도 없이 끝났으면, 결과 줄 없이 끊긴 실행처럼 같은 요청을 한 번 다시 시작한다
        // (restartAfterCutOff — 요청이 아직 이 실행기 것으로 처리 중일 때만). 저장한 결과가 있으면 예전처럼 CODEX_MCP_INCOMPLETE(부분 결과를 사람이 본다). Codex 는 그 길이 없다
        if (!['done', 'failed'].includes(finished.status) && this.runKind === 'claude-code' && !completed?.restarted) {
          let saved = true; try { saved = !!(await this.brief(request, signal)).existing; } catch { saved = true; }
          const why = '결과 줄은 냈지만 완료(edit 의 done·finish)도 저장한 결과도 없이 끝남';
          const again = saved ? null : await this.restartAfterCutOff(request, { restartable: true, cutOff: why }, signal);
          if (again) {
            let second;
            try { second = await runOnce(again.brief, { why }); }
            catch (e2) { throw Object.assign(e2, { usage: addUsage(completed?.usage, e2.usage), restarted: true }); }
            completed = { ...second, usage: addUsage(completed?.usage, second?.usage), restarted: true }; nativeResult = completed;
            this.reportUsage(second?.usage, second?.execution);
            finished = await this.claimState(request, signal);
            if (await this.questionPaused(request, finished, nativeResult)) return;
          }
        }
        if (!['done', 'failed'].includes(finished.status)) throw Object.assign(new Error('MCP 완료 등록이 없습니다.'), { code: 'CODEX_MCP_INCOMPLETE' });
        await this.persistNativeUsage(request, finished, completed, signal);
        this.statsValue[finished.status === 'done' ? 'completed' : 'failed']++;
        this.say(finished.status === 'done' ? `${this.who()} MCP 작업을 완료했습니다. 결과는 편집기에서 확인할 수 있습니다.` : `${this.who()}가 수행하지 못한 사유를 MCP에 등록했습니다.`);
        return;
      }
      // API 실행기(OpenAI·Claude·Gemini): 요청 내용(brief)을 첫 입력에 받고 작업 도구(read·ask·edit·finish)로 처리한다.
      // 결과 저장과 완료·실패는 모델의 edit(done)·finish 가 서버에서 한다 — 실행기는 완료를 다시 등록하지 않고 사용량·모델만 덧붙인다(persistNativeUsage)
      this.say('API 모델이 작업 도구(read·ask·edit·finish)로 필요한 범위만 읽고 결과를 직접 등록합니다.');
      const brief = await this.brief(request, signal);
      const tools = await this.apiToolsV2(request, signal);
      try { nativeResult = await abortable(this.ai.runV2({ brief }, { signal, toolContext: tools.context }), signal); }
      finally { await tools.close(); }
      this.codexFailStreak = 0;   // [hwpx-cowork] 2026-12-19 끝까지 돈 실행 — 잇단 실패 셈을 비운다(stopOnFailure)
      this.reportUsage(nativeResult?.usage, nativeResult?.execution);
      const finished = await this.claimState(request, signal);
      if (await this.questionPaused(request, finished, nativeResult)) return;
      if (!['done', 'failed'].includes(finished.status)) throw Object.assign(new Error('MCP 완료 등록이 없습니다.'), { code: 'API_MCP_INCOMPLETE' });
      await this.persistNativeUsage(request, finished, nativeResult, signal);
      this.statsValue[finished.status === 'done' ? 'completed' : 'failed']++;
      this.say(finished.status === 'done' ? '내 AI 작업 한 건을 완료했습니다. 결과는 편집기에서 확인할 수 있습니다.' : 'AI가 수행하지 못한 사유를 등록했습니다.');
    } catch (e) {
      debugRecord('worker.error', debugError(e), { stage: 'execute-save-complete' });
      this.reportModelSelection(e);
      // 완료 응답 직후 프로세스가 끊겼더라도 서버에 등록된 성공을 실패로 바꾸지 않는다(모델이 완료를 직접 등록한다)
      if (!this.stopped) {
        try {
          const final = await this.claimState(request);
          if (await this.questionPaused(request, final, nativeResult || e)) return;
          if (['done', 'failed'].includes(final.status)) { await this.persistNativeUsage(request, final, nativeResult || e); this.statsValue[final.status === 'done' ? 'completed' : 'failed']++; return; }
        } catch { /* 취소·재시도·연결 오류는 아래 공통 처리에서 확인한다. */ }
      }
      if (signal.aborted || this.stopped || ['ABORTED', 'ATTEMPT_CHANGED', 'REQUEST_CLOSED', 'CLAIMED', 'CLAIM_REQUIRED', 'NOT_OWNER'].includes(e?.code)) this.statsValue.cancelled++;
      else {
        this.statsValue.failed++;
        // [hwpx-cowork] 2026-12-29 누구나 보는 실패 글에는 사실만(까닭을 짐작해 바꿔 적지 않는다), AI 회사·CLI 가 적은 원문은 error_source 로 따로 보낸다 — 서버가 요청한 사람·관리자에게만
        // 붙여 보인다(server/provider-error.js). 원문에는 지시·첨부 조각이 섞일 수 있고, 키·토큰·메일·경로는 가린다
        if (e?.usage) this.reportUsage(e.usage, e.execution);
        const { error: cause, source } = runnerFailure(e, { secrets: [this.token, this.ai?.key] });
        const message = e?.code === 'CODEX_MCP_INCOMPLETE' ? `${this.who()}가 서버에 작업 결과의 완료·실패를 등록하지 않았습니다. 저장된 부분 결과를 확인한 뒤 다시 요청해 주세요.`
          : e?.code === 'API_MCP_INCOMPLETE' ? 'AI가 요청을 끝내는 도구(edit 의 done 또는 finish)를 부르지 않고 멈췄습니다. 저장된 부분 결과를 확인한 뒤 다시 요청해 주세요.'
          : e?.code === 'SERVER_UPDATE_REQUIRED' ? '개인 AI 자동 처리에는 최신 중앙 서버가 필요합니다.'
          : e?.code === 'SESSION_FOLDER' || e?.code === 'SESSION_PREFS' ? `${e.message}. 웹 [AI 대화·작업 폴더]의 폴더 위치와 실행기 연결을 확인한 뒤 다시 요청해 주세요.`
          : e?.code === 'BAD_REQUEST_RUN' ? '지정한 모델·추론 강도를 이 실행기에 적용할 수 없습니다. 실행기에서 지원하는 값을 골라 주세요.'
          // [hwpx-cowork] 2026-12-13 사례 e5-cc-fail1: 결과 기록 없이 끊긴 실행 — 마지막 기록 요약(종료 코드·기록 종류·사용 한도 상태)을 실패 글에(원인이 보이게)
          : e?.code === 'CLAUDE_CUT_OFF' ? `${this.who()} 실행이 결과 기록 없이 끝났습니다(${e.cutOff || '마지막 기록 미확인'})${e.restarted ? ' — 한 번 다시 시작했지만 다시 끊겼습니다' : ''}. 저장된 부분 결과를 확인한 뒤 다시 요청해 주세요.`
            : cause;
        let closed = null;
        try { await this.current(request, signal); closed = await this.finishRest(request, { status: 'failed', error: message, ...(source ? { error_source: source } : {}),
          ...(e.usage ? { usage: e.usage, execution: e.execution || 'tool-agent' } : {}), ...(e.model ? { model: e.model } : {}) }, signal); }
        catch { this.say('실패 상태를 전송하지 못했습니다. 저장된 결과는 유지되며 선점 만료 뒤 다시 확인합니다.'); }
        // [hwpx-cowork] 2026-12-10 서식 점검(2026-12-12 skill 저장 알림)이 되돌린 done 이 있으면 서버가 그 요약으로 완료한다(server/format-check-service.js _completeBounced)
        if (closed?.status === 'done') { this.statsValue.failed--; this.statsValue.completed++; this.say(`${this.who()} 작업을 완료했습니다(되돌린 끝맺음 요약으로). 결과는 편집기에서 확인할 수 있습니다.`); return; }
        this.say(`${message === cause ? '개인 AI 처리에 실패했습니다: ' : ''}${withSource(message, source)}`);
        // [hwpx-cowork] 2026-12-13 끊긴 실행(CLAUDE_CUT_OFF)은 실행기를 멈추지 않는다(다음 요청은 처리) — 다만 요청 3건이 잇달아 끊기면 CLI 쪽 문제로 보고 멈춘다(남은 대기열은 그대로)
        if (e?.code === 'CLAUDE_CUT_OFF' && (this.cutOffStreak = (this.cutOffStreak || 0) + 1) >= 3) {
          this.say(`${this.who()} 실행이 요청 ${this.cutOffStreak}건 잇달아 결과 기록 없이 끝나 개인 AI 실행기를 중지합니다. CLI 판·사용 한도·연결을 점검하고 다시 켜 주세요. 남은 대기 요청은 유지됩니다.`);
          void this.stop();
        }
        if (this.stopOnFailure(e, ['CODEX_NOT_FOUND', 'CODEX_UNSUPPORTED', 'CODEX_AUTH_REQUIRED', 'CODEX_API_AUTH', 'CODEX_FAILED', 'GOOGLE_CLI_FAILED', 'GOOGLE_CLI_NOT_FOUND', 'GOOGLE_CLI_UNSUPPORTED', 'GOOGLE_CLI_AUTH_REQUIRED', 'API_TOOLS_UNAVAILABLE', 'API_FILE_DOWNLOAD', 'API_FILE_UPLOAD'])) {
          this.say('개인 AI 실행기를 중지합니다. 로그인·사용 권한·모델·API 도구 설정을 점검하고 다시 켜 주세요. 남은 대기 요청은 유지됩니다.');
          // process() 안에서 drainTask를 기다리면 자기 자신을 기다리므로 종료를 시작만 한다.
          void this.stop();
        }
      }
    } finally {
      clearTimeout(timer); controller.abort(); await renewal?.catch(() => {});
      await this.closeWorkspace(workspace, { rid: request.rid, brief: firstBrief, answer: async () => { const r = await this.rest('GET', `/api/docs/${encodeURIComponent(request.docId)}/requests/${request.rid}`); return { answer: r.aiSummary || r.error, status: r.status }; } });
      if (this.active === active) this.active = null;
    }
  }

  /**
   * [hwpx-cowork] 2026-12-19 실패 뒤 실행기를 멈출까 — codes 의 오류면 멈춘다. 다만 CODEX_FAILED(까닭을 모르는 Codex CLI 실패)는 한 번으로 멈추지 않고
   * 요청 2건이 잇달아 그렇게 끝날 때만(12-18 20:22 한 번 실패로 실행기가 밤새 멈춤). 로그인 만료·CLI 없음 같은 고칠 수 없는 오류는 예전처럼 바로 멈춘다
   */
  stopOnFailure(e, codes) {
    if (e?.code === 'CODEX_FAILED' || e?.code === 'GOOGLE_CLI_FAILED') {   // 구글 쪽도 2026-12-29 부터(사용 한도에 걸리면 대기 요청이 차례로 모두 실패했다)
      this.codexFailStreak = (this.codexFailStreak || 0) + 1;
      if (this.codexFailStreak < 2) { this.say(`${this.who()} 실행이 실패했습니다(잇달아 ${this.codexFailStreak}번) — 다음 요청은 계속 처리합니다. 2번 잇달아 실패하면 실행기를 멈춥니다.`); return false; }
      return true;
    }
    return codes.includes(e?.code);
  }

  /**
   * [hwpx-cowork] 2026-12-13 결과 기록 없이 끊긴 실행 뒤 다시 시작할 수 있는가(사례 e5-cc-fail1) → { brief } | null.
   * 실행기 오류가 restartable 이고, 요청이 아직 이 실행기 것으로 처리 중(working·내 선점·만료 전)일 때만. 다시 맡기(REST …/start)에 까닭을 실어
   * 작업 기록에 한 줄('실행기가 결과 없이 끊겨 다시 시작 — …')을 남기고 맡은 시간을 늘린 뒤, 새 요청 내용(앞 실행이 저장한 결과 existing 포함)을 받는다.
   * 확인·다시 맡기에서 무엇이든 어긋나면 null(원래 오류로 닫는다)
   */
  async restartAfterCutOff(request, e, signal) {
    if (!e?.restartable || signal?.aborted || this.stopped) return null;
    try {
      const state = await this.claimState(request, signal);
      if (state.status !== 'working' || state.mine !== true || state.expired !== false || state.instruction_hidden) return null;
      this.say(`${this.who()} 실행이 결과 기록 없이 끝났습니다(${e.cutOff || '마지막 기록 미확인'}) — 같은 요청을 한 번 다시 시작합니다. 앞 실행이 저장한 결과는 그대로입니다.`);
      const renewed = await this.rest('POST', `/api/docs/${encodeURIComponent(request.docId)}/requests/${request.rid}/start`,
        { attempt: request.attempt ?? 1, ...(this.requestRunKind ? { run_kind: this.requestRunKind } : {}), restart: String(e.cutOff || '결과 기록 없이 끝남').slice(0, 200) }, signal);
      this.assertAttempt(request, renewed);
      return { brief: await this.brief(request, signal) };
    } catch { return null; }
  }

  /** 실행기가 요청을 닫는다(REST …/finish) — status 'failed'(error) 또는 'done'(모델이 이미 닫은 요청에 사용량·모델만 덧붙일 때도) */
  async finishRest(request, body, signal) {
    return this.rest('POST', `/api/docs/${encodeURIComponent(request.docId)}/requests/${request.rid}/finish`, { attempt: request.attempt ?? 1, ...body }, signal);
  }

  async questionPaused(request, state, result) {
    const attempt = request.attempt || 1;
    if (state.asked_attempt !== attempt && result?.finished?.status !== 'awaiting_answer') return false;
    if (result?.usage) {
      const url = `${apiBaseFrom(this.url)}/api/docs/${encodeURIComponent(request.docId)}/requests/${request.rid}/question-usage`;
      try { await this.fetch(url, { method: 'POST', headers: { ...this.headers(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ attempt, usage: result.usage, model: result.model }), redirect: 'error', signal: this.shutdown.signal }); }
      catch { /* 사용량 전송 실패로 대기 요청을 닫지 않는다 */ }
    }
    this.say('질문을 보냈습니다. 답변이 도착하면 같은 요청을 이어서 처리합니다.');
    return true;
  }

  async persistNativeUsage(request, finished, result, signal) {
    if (!result?.usage && !result?.model && !result?.execution) return;
    await this.finishRest(request, { status: finished.status === 'done' ? 'done' : 'failed', ...(finished.status === 'done' ? {} : { error: finished.error }),
      ...(result.usage ? { usage: result.usage } : {}), ...(result.model ? { model: result.model } : {}), execution: result.execution || 'tool-agent' }, signal);
  }

  reportUsage(usage) {
    if (!usage) return;
    this.say(`AI 사용량: 입력 ${usage.input ?? '미확인'}, 캐시 ${usage.cacheRead || 0}, 출력 ${usage.output ?? '미확인'}${usage.modelCalls != null ? `, 확인된 모델 ${usage.modelCalls}회, 도구 ${usage.toolCalls || 0}회` : ''}${usage.modelCallsUnknown ? ' (native 내부 모델 호출 횟수 미확인)' : ''}`);
  }

  reportModelSelection(result) {
    if (result?.selection) this.say(`Codex ${result.selection.fallback ? '판단 실패로 기본 설정 사용' : '자동 선택'}: ${result.model} · 추론 강도 ${result.effort || '기본'}`);
  }
}
