// [hwpx-cowork] GenOffice 연결부 — vendor/genoffice 의 번들 CLI(`packages/cli/dist/genoffice.cjs`)를
// MCP stdio 서버(`genoffice mcp`)로 한 번 띄워 두고 그 도구를 부른다(GenOffice 가 코딩 에이전트에게 주는 길 그대로).
// 상주 프로세스라 docx 읽기가 40~140ms(한 번짜리 CLI 는 jsdom 적재로 1~10초). 모델 호출은 없다 — GenOffice 안에서
// 모델을 부르지 않고(그쪽 README 'No model call happens inside genoffice'), 클라우드 도구(search·image·media)는 여기서 쓰지 않는다.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');

/** 번들 CLI 위치 — HWPX_GENOFFICE_CLI 가 있으면 그것, 개발 나무(vendor/genoffice 빌드)가 있으면 그것,
 *  아니면 앱 묶음의 GenOffice 'packaged' 꼴(vendor/genoffice-cli/{cli/genoffice.cjs, cli/node_modules, wasm/pdfium.wasm} —
 *  scripts/package-portable.mjs --with-office, 2026-12-02). packaged 꼴이라야 GenOffice 가 jsdom·pdfium 을 찾는다 */
export function genofficeCli() {
  if (process.env.HWPX_GENOFFICE_CLI) return process.env.HWPX_GENOFFICE_CLI;
  const dev = path.join(ROOT, 'vendor', 'genoffice', 'packages', 'cli', 'dist', 'genoffice.cjs');
  const packaged = path.join(ROOT, 'vendor', 'genoffice-cli', 'cli', 'genoffice.cjs');
  return existsSync(dev) || !existsSync(packaged) ? dev : packaged;
}
/** Excel 엔진(xlsx-sidecar) — 앱 화면(server/office-host.js·electron-host/host-process.cjs)과 같은 자리 */
const XLSX_SIDECAR = path.join(ROOT, 'vendor', 'genoffice', 'apps', 'sheets', 'native', 'xlsx-engine', 'target', 'release', process.platform === 'win32' ? 'xlsx-sidecar.exe' : 'xlsx-sidecar');

export function genofficeAvailable() {
  return existsSync(genofficeCli());
}

/**
 * GenOffice 가 우리 바깥을 보지 않게 하는 환경:
 *  - GENOFFICE_ALLOWED_ROOTS = 문서 저장 폴더만(그 밖의 경로를 읽고 쓰면 GenOffice 가 거절한다)
 *  - GENOFFICE_HOME·GENOFFICE_USER_DATA = 빈 작업 폴더(사용자 PC 의 GenOffice 로그인·열린 탭 목록·AI 설정을 읽지 않는다)
 *  - GENOFFICE_AUDIT_LOG=off(~/.genoffice 에 감사 기록을 쓰지 않는다 — 우리 기록은 store 의 steps)
 */
export function isolatedEnv({ roots, home }) {
  mkdirSync(path.join(home, 'home'), { recursive: true });
  mkdirSync(path.join(home, 'user-data'), { recursive: true });
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('GENOFFICE_')) delete env[k];
  env.GENOFFICE_ALLOWED_ROOTS = roots.join(path.delimiter);
  env.GENOFFICE_HOME = path.join(home, 'home');
  env.GENOFFICE_USER_DATA = path.join(home, 'user-data');
  env.GENOFFICE_AI_SETTINGS = path.join(home, 'home', 'no-ai-settings.json');
  env.GENOFFICE_AUDIT_LOG = 'off';
  // packaged 꼴 CLI 는 Excel 엔진을 <묶음>/native 에서만 찾는다 — 앱 화면과 같은 실행 파일을 알려 준다
  if (!env.XLSX_SIDECAR_PATH && existsSync(process.env.HWPX_XLSX_SIDECAR || XLSX_SIDECAR)) env.XLSX_SIDECAR_PATH = process.env.HWPX_XLSX_SIDECAR || XLSX_SIDECAR;
  return env;
}

export class GenofficeError extends Error {
  constructor(envelope, tool) {
    super(envelope?.message || envelope?.error || 'GenOffice 오류');
    this.name = 'GenofficeError';
    this.tool = tool;
    this.envelope = envelope; // { status:'error', code, error, message, suggestion?, detail? } — GenOffice 의 안내 오류 그대로
    this.code = envelope?.error || 'genoffice_error';
  }
}

/** GenOffice MCP stdio 손님. 한 저장 폴더에 하나 — 경로 허용 범위가 프로세스 환경이라서 */
export class GenofficeMcp {
  constructor({ cwd, roots, home, cli = genofficeCli(), compactSchemas = false, timeoutMs = 120000 }) {
    this.cwd = cwd; this.roots = roots || [cwd]; this.home = home || path.join(cwd, '.genoffice');
    this.cli = cli; this.compactSchemas = compactSchemas; this.timeoutMs = timeoutMs;
    this.proc = null; this.seq = 0; this.waits = new Map(); this.buf = '';
    this.info = null; this.instructions = ''; this.stderr = '';
  }

  async start() {
    if (this.proc) return this;
    if (!existsSync(this.cli)) throw new Error(`GenOffice CLI 가 없습니다: ${this.cli} (vendor/genoffice 에서 npm run build -w @genoffice/cli)`);
    const env = isolatedEnv({ roots: this.roots, home: this.home });
    if (this.compactSchemas) env.GENOFFICE_MCP_COMPACT_SCHEMAS = '1';
    const proc = spawn(process.execPath, [this.cli, 'mcp'], { cwd: this.cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    // [hwpx-cowork] 2026-12-23 이 자식의 문제가 서버를 끄지 않게 한다: 띄우기 실패(proc 'error')와 자식이 요청을 받다 죽을 때의 쓰기 오류(stdin 'error' — EOF·EPIPE)는
    // 듣는 곳이 없으면 처리 안 된 예외가 되어 서버 프로세스가 통째로 끝난다(재현 — 30만 자 요청을 받다 죽으면 4/4). 그 자식에 맡긴 일만 실패로 돌리고 다음 호출이 새로 띄운다
    const gone = (message) => {
      for (const [id, w] of this.waits) if (w.proc === proc) { this.waits.delete(id); clearTimeout(w.timer); w.reject(new Error(message)); }
      if (this.proc === proc) this.proc = null;
    };
    proc.on('error', (e) => { if (proc.pid == null) gone(`GenOffice MCP 를 띄우지 못했습니다(${e.code || e.message})`); });   // 떠 있는 자식의 오류(끄기 실패 등)는 exit 나 시간 제한이 맡는다
    proc.on('exit', (code) => gone(`GenOffice MCP 가 끝났습니다(code ${code}) ${this.stderr.slice(-500)}`));
    this.proc = proc; this.buf = ''; this.stderr = '';   // 앞 자식이 답을 쓰다 죽으며 남긴 반쪽 줄이 새 자식의 첫 답에 붙지 않게
    proc.stdin?.on('error', () => { try { proc.kill(); } catch { /* 이미 끝남 */ } });   // 곧 exit 가 와서 위에서 정리한다
    for (const s of [proc.stdout, proc.stderr]) { s?.setEncoding('utf8'); s?.on('error', () => { /* 끝난 자식 — exit 가 알린다 */ }); }
    proc.stdout?.on('data', (d) => { if (!this.proc || this.proc === proc) this._onData(d); });
    proc.stderr?.on('data', (d) => { this.stderr = (this.stderr + d).slice(-8000); });
    const init = await this._rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'hwpx-cowork', version: '0' } });
    this._send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    this.info = init.serverInfo; this.instructions = init.instructions || '';
    return this;
  }

  _onData(d) {
    this.buf += d;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1);
      if (!line.trim()) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.id == null || !this.waits.has(m.id)) continue;
      const w = this.waits.get(m.id); this.waits.delete(m.id); clearTimeout(w.timer);
      if (m.error) w.reject(new Error(`GenOffice MCP ${m.error.code}: ${m.error.message}`)); else w.resolve(m.result);
    }
  }

  _send(msg) { this.proc?.stdin?.write(JSON.stringify(msg) + '\n'); }

  _rpc(method, params) {
    if (!this.proc) return Promise.reject(new Error('GenOffice MCP 가 꺼져 있습니다'));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waits.delete(id); reject(new Error(`GenOffice MCP 시간 초과: ${method}`)); }, this.timeoutMs);
      this.waits.set(id, { resolve, reject, timer, proc: this.proc });
      this._send({ jsonrpc: '2.0', id, method, params });
    });
  }

  async listTools() { await this.start(); return (await this._rpc('tools/list', {})).tools; }
  async listResources() { await this.start(); return (await this._rpc('resources/list', {})).resources || []; }
  async readResource(uri) { await this.start(); return this._rpc('resources/read', { uri }); }

  /** 도구 결과 그대로(MCP content) */
  async callRaw(name, args) { await this.start(); return this._rpc('tools/call', { name, arguments: args }); }

  /** 도구를 불러 JSON 봉투({status, command, summary, output_path?, detail?})를 돌려준다. 오류 봉투면 GenofficeError */
  async call(name, args) {
    const r = await this.callRaw(name, args);
    const text = (r.content || []).find((c) => c.type === 'text')?.text ?? '';
    let env; try { env = JSON.parse(text); } catch { env = { status: r.isError ? 'error' : 'ok', summary: text }; }
    if (r.isError || env.status === 'error') throw new GenofficeError(env, name);
    return env;
  }

  async close() {
    const p = this.proc; if (!p) return;
    this.proc = null;
    try { p.stdin.end(); } catch { /* 이미 닫힘 */ }
    await new Promise((res) => { const t = setTimeout(() => { try { p.kill(); } catch { /* 끝남 */ } res(); }, 2000); p.once('exit', () => { clearTimeout(t); res(); }); });
  }
}
