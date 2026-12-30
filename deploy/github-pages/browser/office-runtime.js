// integrations/genoffice/runtime.mjs 자리 — 설치판은 GenOffice CLI 를 하위 프로세스(genoffice mcp)로 띄우지만, 여기서는 같은 도구 서버를 서비스 워커 안에서 바로 부른다.
// 도구 정의·결과·오류 꼴이 설치판과 같다(PPT 도구만 있다).
import { engine } from './office-engine.js';
export const genofficeAvailable = () => true;
export const genofficeCli = () => '';
export class GenofficeError extends Error {
  constructor(envelope, tool) { super(envelope?.message || envelope?.error || 'GenOffice 오류'); this.name = 'GenofficeError'; this.tool = tool; this.envelope = envelope; this.code = envelope?.error || 'genoffice_error'; }
}
export class GenofficeMcp {
  constructor({ cwd, roots, home, compactSchemas = false }) { Object.assign(this, { cwd, roots: roots || [cwd], home: home || cwd + '/.genoffice', compactSchemas, instructions: '', info: null, waits: new Map(), seq: 0, ready: null }); }
  start() { return (this.ready ||= this.#open().catch(error => { this.ready = null; throw error; })); }
  async #open() {
    const { createMcpServer, createContext } = engine();
    const env = { GENOFFICE_ALLOWED_ROOTS: this.roots.join(':'), GENOFFICE_HOME: '/tmp/office-app/home', GENOFFICE_USER_DATA: '/tmp/office-app/user-data', GENOFFICE_AUDIT_LOG: 'off' };
    this.server = await createMcpServer(createContext({ cwd: this.cwd, env, log() {} }), { compactSchemas: this.compactSchemas });
    this.link = { start: async () => {}, close: async () => {}, send: async message => { const wait = this.waits.get(message.id); if (!wait) return; this.waits.delete(message.id); if (message.error) wait.reject(new Error(`GenOffice MCP ${message.error.code}: ${message.error.message}`)); else wait.resolve(message.result); } };
    await this.server.connect(this.link);
    const init = await this.#rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'hwpx-cowork', version: '0' } });
    this.link.onmessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
    this.info = init.serverInfo; this.instructions = init.instructions || '';
    this.names = new Set((await this.#rpc('tools/list', {})).tools.map(tool => tool.name));
    return this;
  }
  #rpc(method, params) { const id = ++this.seq; return new Promise((resolve, reject) => { this.waits.set(id, { resolve, reject }); this.link.onmessage({ jsonrpc: '2.0', id, method, params }); }); }
  async listTools() { await this.start(); return (await this.#rpc('tools/list', {})).tools; }
  async listResources() { await this.start(); return (await this.#rpc('resources/list', {})).resources || []; }
  async readResource(uri) { await this.start(); return this.#rpc('resources/read', { uri }); }
  async callRaw(name, args) {
    await this.start();
    // 다른 문서 종류의 첨부(Word·Excel·PDF)는 글로 읽는다
    if (!this.names.has(name)) throw new GenofficeError({ status: 'error', code: 1, error: 'not_in_browser', message: `웹 편집기에서는 Word·Excel·PDF 첨부를 글로 읽습니다 — read(view='attachment', id='<첨부 id>')` }, name);
    return this.#rpc('tools/call', { name, arguments: args });
  }
  async call(name, args) {
    const result = await this.callRaw(name, args);
    const text = (result.content || []).find(part => part.type === 'text')?.text ?? '';
    let envelope; try { envelope = JSON.parse(text); } catch { envelope = { status: result.isError ? 'error' : 'ok', summary: text }; }
    if (result.isError || envelope.status === 'error') throw new GenofficeError(envelope, name);
    return envelope;
  }
  async close() { this.ready = null; }
}
