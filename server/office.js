// [hwpx-cowork] DOCX·PPTX·XLSX 문서(GenOffice 엔진) — 문서함·권한·AI 요청·제안을 HWPX 문서와 같은 뜻으로 (2026-11-30, 시험 기능)
//
// 설계 docs/GENOFFICE_INTEGRATION_2026-11-30.md. HWPX 의 service.js 를 고치지 않고 따로 둔다:
//  - 파일·제안·되돌리기 = integrations/genoffice/office-store.mjs(<dataDir>/office/<id>/), 편집은 GenOffice 엔진(종류마다 따로 띄운 프로세스)
//  - 권한 = HWPX 문서와 같은 문서함 규칙(service.library.docPerms — meta 의 space·spaceOwner·folderId·createdBy·access)
//  - AI 요청 = meta.requests(pending → working → done/failed, 시도 번호·맡은 시간 — HWPX 요청과 같은 뜻)
//  - AI MCP = 종류마다 따로인 MCP 서버(/mcp/docx·/mcp/pptx·/mcp/xlsx — server/office-mcp.js, HWPX v3 와 같은 네 도구 task·read·edit·finish,
//    op 는 GenOffice 그대로). HWPX 의 /mcp 에는 싣지 않는다(2026-12-01 사용자 결정 — 섞지 않는다). PDF·MD·HTML 은 AI 요청 없음
//  - 켜기 = config.office.enabled(기본 끔) + GenOffice CLI 번들이 있을 때. 꺼져 있으면 라우트·MCP 가 없는 것처럼 군다
import path from 'node:path';
import crypto from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { OfficeStore, OfficeError, OFFICE_KINDS, officeKindOf, commentOnly, officeAiOn, officeReviewActions } from '../integrations/genoffice/office-store.mjs';
import { readOfficeObjects } from '../integrations/genoffice/office-objects.mjs';
import { createChat } from './chat.js';
import { GenofficeMcp, genofficeAvailable } from '../integrations/genoffice/runtime.mjs';
import { callOfficeTool } from '../integrations/genoffice/ai-tools.mjs';
import { ServiceError } from './service.js';
import { normAcl } from './library.js';
import { Attachments } from './attachments.js';
import { imageForModel } from './image-convert.js';

export const OFFICE_EXTS = Object.values(OFFICE_KINDS).flatMap((k) => [k.ext, ...(k.alt || [])]);
/** AI MCP 가 있는 종류(종류마다 따로인 MCP 서버·GenOffice 프로세스 — server/office-mcp.js) */
export const OFFICE_AI_KINDS = ['docx', 'pptx', 'xlsx'];
/** office 요청을 맡는 실행기 종류(server/worker.js 의 office 갈래 — CLI 실행기만. API·Gemini CLI·Antigravity 는 아직 맡지 않는다) */
export const OFFICE_RUN_KINDS = ['codex', 'claude-code'];
/** 첨부 한 번 읽기 기본 글자 수(read(view='attachment') — HWPX 처럼 길면 next_from 으로 이어 읽는다) */
const ATTACH_READ_CHARS = 40000;
/** 요청 모드 — 대화 모드와 같다(server/chat.js CHAT_MODES): 질문 = 쓰기 없음, 편집 = 제안, 검토 = 메모만 */
const MODES = ['ask', 'edit', 'review'];

/** 켜졌는가: 설정 + GenOffice CLI 번들 */
export function officeEnabled(cfg) {
  return cfg?.office?.enabled === true && genofficeAvailable();
}

const nowIso = () => new Date().toISOString();
const resultIds = (meta, rid) => (meta.attachments || []).filter((a) => a.result && a.rid === rid).map((a) => a.aid);
const clip = (s, n) => { const t = String(s ?? ''); return t.length > n ? `${t.slice(0, n)}…` : t; };
/** 문서 제목(이름 바꾸기·새 문서): 제어 문자·파일 이름에 못 쓰는 글자를 고르고, 끝의 확장자는 떼고, 100자까지 */
const officeTitle = (title, ext = '') => String(title ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim()
  .replace(ext ? new RegExp(`\\${ext}$`, 'i') : /$^/, '').trim().replace(/^[\s\S]*$/, (t) => [...t].slice(0, 100).join('')).trim();

// ── 새 문서(2026-12-01 — 문서함 [새 문서로 시작]에서 한글 말고도 고르기) ──
// 빈 DOCX·PPTX·XLSX 는 GenOffice 앱이 '새 문서'에 쓰는 생성기 그대로(integrations/genoffice/electron-host/build.mjs blank → dist/blank.cjs).
// DOCX 선택지는 Docs 앱의 blankDocxBytes 와 같게 하되 UI 언어 = 한국어(defaultEastAsiaFontFor('ko') = Malgun Gothic), 종이 = A4(우리 사용자 지역)
const BLANK_BUNDLE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'integrations', 'genoffice', 'electron-host', 'dist', 'blank.cjs');
let blankMod = null;
const blankBuilders = () => (blankMod ||= createRequire(import.meta.url)(BLANK_BUNDLE));
const escHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
/** 새로 만들 수 있는 종류 → 빈 파일 바이트(PDF 는 만들지 않는다 — GenOffice PDF 는 열린 PDF 에 메모·서명을 더하는 편집기) */
export const OFFICE_BLANK = {
  docx: async () => Buffer.from(await blankBuilders().buildBlankDocx({ eastAsiaFont: 'Malgun Gothic', lang: 'en-US', paperSize: 'A4', wordDefaults: true })),
  pptx: async () => Buffer.from(await blankBuilders().createBlankPptx()),
  xlsx: async () => Buffer.from(await blankBuilders().blankXlsxBuffer('Sheet1')),
  md: async () => Buffer.from('\n', 'utf8'),
  html: async (title) => Buffer.from(`<!DOCTYPE html>\n<html lang="ko">\n<head>\n<meta charset="utf-8">\n<title>${escHtml(title)}</title>\n</head>\n<body>\n<p></p>\n</body>\n</html>\n`, 'utf8'),
};
/** 빈 DOCX·PPTX·XLSX 생성기 묶음이 있는가(없으면 그 셋은 새로 만들 수 없다 — md·html 은 늘 된다) */
export const officeBlankAvailable = (kind) => (['md', 'html'].includes(kind) ? true : !!OFFICE_BLANK[kind] && existsSync(BLANK_BUNDLE));

/** OfficeError·GenOffice 오류 → ServiceError(라우트의 오류 꼴) */
function asServiceError(e) {
  if (e instanceof ServiceError) return e;
  if (e instanceof OfficeError) return new ServiceError(e.code, e.message, e.status || 400, e.detail ? { detail: e.detail } : null);
  if (e?.name === 'GenofficeError') return new ServiceError(e.code || 'GENOFFICE', e.message, 422, e.envelope ? { genoffice: e.envelope } : null);
  return e;
}

export class OfficeService {
  /**
   * @param {import('./service.js').Service} service  HWPX 서비스(문서함 권한·작성자 이름·사용자 목록만 빌린다)
   * @param {{broadcast:Function}|null} hub
   * @param {object} cfg
   */
  constructor(service, hub, cfg) {
    this.service = service; this.hub = hub; this.cfg = cfg;
    this._store = null;
  }

  get enabled() { return officeEnabled(this.cfg); }

  get store() {
    if (!this._store) {
      const dir = path.join(this.cfg.dataDir, 'office');
      // 도구 정의는 GenOffice 의 compact 꼴(op 마다의 스키마 대신 배열 — GenOffice 가 '문맥이 작은 클라이언트용'으로 둔 것, 1.1만 자 ↔ 4.8만 자).
      // op 꼴은 AI 가 필요할 때 guide 로 읽는다(2026-11-30 '필요할 때 읽기' 규칙). config.office.compactSchemas:false 면 전체 꼴
      const compactSchemas = this.cfg.office?.compactSchemas !== false;
      const mcp = new GenofficeMcp({ cwd: dir, roots: [dir], home: path.join(dir, '.genoffice'), compactSchemas });
      // 종류마다 따로 띄운 GenOffice(서로 기다리지 않게 — 2026-12-01 실측: 한 프로세스면 docx 무거운 읽기 동안 pptx 읽기가 7.4초 기다림).
      // 처음 쓸 때 뜬다(GenofficeMcp.start). 공용 mcp 는 도구 목록·guide·PDF·MD·HTML 의 info
      const runtimes = Object.fromEntries(OFFICE_AI_KINDS.map((k) => [k, new GenofficeMcp({ cwd: dir, roots: [dir], home: path.join(dir, `.genoffice-${k}`), compactSchemas })]));
      this._store = new OfficeStore({ dir, mcp, runtimes });
      // PC 폴더 문서(2026-12-02 — server/local-folders.js): 저장할 때마다 판이 PC 파일에 쓴 판과 다르면 그 파일에 다시 쓴다(반영·되돌리기·편집기 저장 모두)
      this._store.afterSave = (meta) => this.service.local?.officeSaved?.(meta);
    }
    return this._store;
  }

  /** PC 폴더 연결(개인용 앱 — config.local.enabled 일 때만 service.local 이 있다) */
  get local() { return this.service.local || null; }
  /** 목록에 싣는 문서인가: PC 폴더 문서는 연결이 살아 있고 파일이 제자리에 있을 때만(HWPX service._listed 와 같은 뜻) */
  _listed(meta) { return !meta?.local || !this.local || this.local.visible(meta); }

  async close() { if (this.mcpEndpoints) await this.mcpEndpoints.close(); if (this.apps) await this.apps.close(); if (this._store) await this._store.close(); }

  /** 첨부 저장(문서 폴더 안 attachments/ — HWPX 문서 첨부와 같은 server/attachments.js: 원본 + 뽑은 글) */
  get attach() {
    if (!this._attach) this._attach = new Attachments({ docDir: (id) => this.store._docDir(id) });
    return this._attach;
  }

  /**
   * office 문서의 대화 — server/chat.js 를 그대로 쓴다(고치지 않음). chat 이 부르는 서비스 함수(hub·_metaView·canEdit·_reqView·addAttachment·
   * createRequest·cancelRequest·retryRequest)를 office 쪽으로 잇는 어댑터를 넘긴다. 대화 파일·skill·내 설정·조직 설정은 HWPX 대화와 같은 곳(<dataDir>/chat —
   * 대화 파일은 문서 ID 해시로 갈려 섞이지 않는다)
   */
  get chat() {
    if (!this._chat) this._chat = createChat({ config: this.cfg, service: this.chatFacade() });
    return this._chat;
  }

  /** chat.js 가 읽는 문서 꼴로: 요청 지시 = instruction, 대상 = 문서 전체, 첨부 = office 문서 첨부(2026-12-01 — 그 전 없음), 결과 파일 없음 */
  adaptMeta(m) {
    if (!m) return null;
    return {
      ...m, attachments: (m.attachments || []).map((a) => ({ ...a })),
      requests: (m.requests || []).map((r) => ({ ...r, instruction: r.text || '', target: { scope: 'document' }, attachments: (r.attachments || []).map((a) => a.aid), comments: r.comments || [], resultAttachments: resultIds(m, r.rid), label: null })),
    };
  }

  chatFacade() {
    const self = this;
    return {
      get hub() { return self.hub; },
      _metaView(docId) { return /^o[0-9a-f]{12}$/.test(String(docId)) && self.enabled ? self.adaptMeta(self.store.peekMeta(docId)) : null; },
      canEdit(user, meta) { return !!meta && self.perms(user, meta).includes('edit'); },
      _reqView(meta, r, user) { return { instructionHidden: !self._canSeeInstruction(user, r) }; },
      // 대화의 skill 묶음(.skill)·첨부도 office 문서 첨부로(2026-12-01 — 그 전 NO_ATTACH)
      addAttachment(docId, { name, bytes }, user) { return self.addAttachment(user, docId, { name, bytes }); },
      async createRequest(docId, body, user, { chat = null } = {}) {
        const r = await self.createRequest(user, docId, { text: body?.instruction || '', mode: chat?.mode || 'edit', chat, attachments: body?.attachments || [], runSettings: body?.options?.runSettings || null });
        return { request: r, route: 'queue', queued: true };
      },
      cancelRequest(docId, rid, user) { return self.cancelRequest(user, docId, rid); },
      retryRequest(docId, rid, user) { return self.retryRequest(user, docId, rid); },
    };
  }

  /**
   * 앞 대화 읽기(AI 가 필요할 때 — office MCP 의 read(view='chat', id=요청 번호), HWPX v3 와 같은 꼴이라 이어 읽기 안내 글도 그대로).
   * 그 요청의 지시를 볼 수 있는 사람(요청한 사람의 실행기·관리자)만
   */
  readChat(user, agent, { doc, rid, cursor = null }) {
    return this._run(async () => {
      await this._meta(user, doc);
      const meta = this.adaptMeta(this.store.peekMeta(doc));
      const r = (meta?.requests || []).find((q) => q.rid === Number(rid));
      if (!r) throw new ServiceError('NOT_FOUND', `요청 #${rid} 이 없습니다`, 404);
      if (!this._canSeeInstruction(user, r)) throw new ServiceError('FORBIDDEN', '그 요청의 대화를 읽을 수 없습니다', 403);
      const h = this.chat.readHistory(meta, r, user, { cursor });
      if (!h) return { text: '이 요청은 대화에서 온 것이 아닙니다', earlier: 0, more: false };
      return h;
    });
  }

  /** office MCP 가 부를 때마다 보는 문서 종류·첨부 목록(읽기 권한) — 제안·요청 전체를 꾸리는 view() 보다 가볍게 */
  docInfo(user, id) {
    return this._run(async () => {
      const meta = await this._meta(user, id);
      return { id: meta.id, kind: meta.kind, title: meta.title, attachments: (meta.attachments || []).map((a) => this._attView(a)) };
    });
  }

  _assertOn() {
    if (!this.enabled) throw new ServiceError('OFFICE_OFF', 'DOCX·PPTX·PDF 문서 기능이 꺼져 있습니다(config.office.enabled)', 404);
  }

  async _run(fn) {
    this._assertOn();
    try { return await fn(); } catch (e) { throw asServiceError(e); }
  }

  perms(user, meta) { return this.service.library.docPerms(user, meta); }

  async _meta(user, id, perm = 'read') {
    // PC 폴더의 아직 열지 않은 office 파일은 그 id 로 처음 부를 때 등록하고, 등록된 PC 폴더 문서는 PC 파일이 밖에서 바뀌었는지 먼저 본다(2026-12-02 — HWPX local.ensure 와 같은 뜻)
    if (this.local?.ensureOffice) await this.local.ensureOffice(id, user);
    let meta;
    try { meta = await this.store.get(id); } catch (e) { if (e instanceof OfficeError && e.status === 404) throw new ServiceError('NO_DOC', `문서가 없습니다: ${clip(id, 64)}`, 404); throw e; }
    const perms = this.perms(user, meta);
    // 볼 수 없는 문서는 없는 것처럼(HWPX 의 assertDocRead 와 같음)
    if (!perms.includes('read')) throw new ServiceError('NO_DOC', `문서가 없습니다: ${clip(id, 64)}`, 404);
    if (perm !== 'read' && !perms.includes(perm)) throw new ServiceError('FORBIDDEN', perm === 'delete' ? '이 문서를 지울 권한이 없습니다' : '이 문서를 고칠 권한이 없습니다', 403);
    return meta;
  }

  /** 화면·API 에 내보내는 꼴 — 제안의 ops 는 싣지 않는다(크다), 서버 경로 없음 */
  view(meta, user) {
    const perms = this.perms(user, meta);
    return {
      id: meta.id, kind: meta.kind, title: meta.title, name: meta.name, version: meta.version, summary: meta.summary || '',
      createdAt: meta.createdAt, updatedAt: meta.updatedAt || meta.createdAt, createdBy: meta.createdBy || meta.by || null,
      space: meta.space || 'public', spaceOwner: meta.spaceOwner || null, folderId: meta.folderId || null,
      perms,
      // 이 문서만 따로 정한 접근 목록(HWPX 요약과 같은 꼴 — 목록은 '관리' 권한이 있을 때만)
      access: meta.access?.acl ? (perms.includes('manage') ? { custom: true, acl: meta.access.acl.map((e) => ({ name: e.name, perms: [...e.perms] })) } : { custom: true }) : { custom: false },
      editable: !!OFFICE_KINDS[meta.kind]?.apply,
      // AI 요청을 받는 종류인가(Markdown·HTML 은 GenOffice AI 도구가 없어 받지 않는다 — office-store OFFICE_KINDS)
      ai: officeAiOn(meta.kind),
      // PC 폴더 문서(2026-12-02 — HWPX 요약의 local 과 같은 꼴: { state, path?(주인·관리자만), syncedAt })
      ...(meta.local && this.local ? { local: this.local.docView(meta, user) } : {}),
      proposals: (meta.proposals || []).map((p) => ({
        pid: p.pid, rid: p.rid ?? null, by: p.by, at: p.at, tool: p.tool, mode: p.mode, reason: p.reason || '', status: p.status,
        actions: perms.includes('edit') ? officeReviewActions(p.status) : [],
        author: p.author || null, changes: p.changes || [], appliedAt: p.appliedAt || null, log: p.log || [],
      })),
      // 남의 요청 지시는 관리자·요청한 사람만 본다(HWPX _reqView 의 instructionHidden 과 같은 규칙) — AI 답(aiSummary)은 공유
      requests: (meta.requests || []).map((r) => {
        const { claim, ...rest } = r;   // 실행기 세션은 내보내지 않는다
        rest.resultAttachments = resultIds(meta, r.rid);
        return this._canSeeInstruction(user, r) ? { ...rest, textHidden: false } : { ...rest, text: null, textHidden: true, attachments: [], options: undefined };
      }),
      memos: meta.memos || [],
      // 첨부(요청에 붙이는 자료 — 문서를 볼 수 있는 사람이 본다, HWPX 첨부함과 같음)
      attachments: (meta.attachments || []).map((a) => this._attView(a)),
    };
  }

  // ---------------------------------------------------------------- 첨부(2026-12-01 — HWPX 문서의 첨부와 같은 뜻: AI 요청에 붙이는 자료)

  _attView(a) {
    return { aid: a.aid, name: a.name, size: a.size, kind: a.kind, mime: a.mime, by: a.by || null, at: a.at || null,
      text: a.text ? { chars: a.text.chars, truncated: !!a.text.truncated } : null, ...(a.error ? { error: a.error } : {}),
      ...(a.result ? { result: true, rid: a.rid ?? null } : {}) };
  }

  _attOf(meta, aid) {
    const a = (meta.attachments || []).find((x) => x.aid === String(aid));
    if (!a) throw new ServiceError('NO_ATTACHMENT', `첨부가 없습니다: ${clip(aid, 40)}`, 404);
    return a;
  }

  /** 첨부 올리기 — 문서를 볼 수 있으면(HWPX 첨부와 같음 — 질문 요청에도 붙인다). 크기·개수 한도도 HWPX 설정(config.attachments) 그대로 */
  addAttachment(user, id, { name, bytes }) {
    return this._run(async () => {
      if (!bytes?.length) throw new ServiceError('EMPTY', '빈 파일입니다');
      const max = this.cfg.attachments?.maxBytes || 52428800;
      if (bytes.length > max) throw new ServiceError('TOO_LARGE', `파일이 너무 큽니다(최대 ${Math.round(max / 1048576)}MB)`, 413);
      await this._meta(user, id, 'read');
      const aid = await this.store.update(id, (m) => {
        m.attachments = m.attachments || [];
        if (m.attachments.length >= (this.cfg.attachments?.maxPerDoc || 100)) throw new ServiceError('TOO_MANY', '첨부는 문서당 100개까지입니다', 409);
        m.nextAid = (m.nextAid || 0) + 1;
        return `a${m.nextAid}`;
      });
      const entry = await this.attach.save(id, aid, String(name || 'file'), bytes);   // 글 뽑기는 차례 밖에서
      entry.by = user.name; entry.at = nowIso();
      await this.store.update(id, (m) => { m.attachments = [...(m.attachments || []), entry]; return null; });
      this._broadcast(id, { action: 'attachment', aid, by: user.name });
      return this._attView(entry);
    });
  }

  /**
   * 실행기 결과 파일 올리기(2026-12-02 — HWPX 의 upload_result_file 과 같은 뜻: POST /api/office/:id/requests/:rid/files).
   * 맡은 요청·시도·실행기 세션이 맞을 때만(_working). 이 문서 첨부로 저장하고(by = AI 이름, rid, result) — 그 aid 를 op 의 'attachment:<aid>' 로 쓴다.
   * 같은 시도에 같은 내용·이름이면 있던 첨부를 돌려준다(되풀이 호출로 첨부가 쌓이지 않게)
   */
  agentUpload(user, agent, { doc, rid, name, bytes }, { session = null, attempt = null } = {}) {
    return this._run(async () => {
      const { by, r } = await this._working(user, agent, doc, rid, { session, attempt });
      if (!bytes?.length) throw new ServiceError('EMPTY', '빈 파일입니다');
      const max = this.cfg.attachments?.maxBytes || 52428800;
      if (bytes.length > max) throw new ServiceError('TOO_LARGE', `파일이 너무 큽니다(최대 ${Math.round(max / 1048576)}MB)`, 413);
      const sha = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 32);
      const attemptNo = Number(r.attempt) || 1;
      // 같은 내용이 동시에 두 번 오면 하나만 저장한다(검사와 저장 사이가 갈라져 있어 — 같은 열쇠는 처리 중인 것을 기다려 그 결과를 쓴다)
      const key = `${doc}|${rid}|${attemptNo}|${sha}|${String(name || 'file')}`;
      this._uploadsInFlight ||= new Map();
      const pending = this._uploadsInFlight.get(key);
      if (pending) return { ...(await pending), reused: true };
      const job = this._agentUploadSave({ doc, rid, name, bytes, by, attemptNo, sha });
      this._uploadsInFlight.set(key, job);
      try { return await job; } finally { this._uploadsInFlight.delete(key); }
    });
  }

  async _agentUploadSave({ doc, rid, name, bytes, by, attemptNo, sha }) {
    {
      const meta0 = await this.store.get(doc);
      const same = (meta0.attachments || []).find((a) => a.result && a.rid === Number(rid) && a.attempt === attemptNo && a.sha === sha && a.name === String(name || 'file'));
      if (same) return { ...this._attView(same), reused: true, use: `op 의 파일 칸에 'attachment:${same.aid}'` };
      const aid = await this.store.update(doc, (m) => {
        m.attachments = m.attachments || [];
        if (m.attachments.length >= (this.cfg.attachments?.maxPerDoc || 100)) throw new ServiceError('TOO_MANY', '첨부는 문서당 100개까지입니다', 409);
        m.nextAid = (m.nextAid || 0) + 1;
        return `a${m.nextAid}`;
      });
      const entry = await this.attach.save(doc, aid, String(name || 'file'), bytes);
      Object.assign(entry, { by, at: nowIso(), result: true, rid: Number(rid), attempt: attemptNo, sha });
      await this.store.update(doc, (m) => { m.attachments = [...(m.attachments || []), entry]; return null; });
      this._broadcast(doc, { action: 'attachment', aid, by, rid: Number(rid) });
      return { ...this._attView(entry), use: `op 의 파일 칸에 'attachment:${aid}'` };
    }
  }

  /** 첨부 원본(받기) — 문서를 볼 수 있으면 */
  attachmentFile(user, id, aid) {
    return this._run(async () => {
      const meta = await this._meta(user, id, 'read');
      const entry = this._attOf(meta, aid);
      let bytes; try { bytes = this.attach.bytes(id, entry); } catch { throw new ServiceError('NO_FILE', '첨부 파일이 없습니다', 404); }
      return { entry, bytes };
    });
  }

  /** 첨부 지우기 — 올린 사람·문서 관리 권한(HWPX deleteAttachment 와 같은 뜻). 그 첨부를 붙인 요청에는 '지워짐'으로 남는다 */
  deleteAttachment(user, id, aid) {
    return this._run(async () => {
      const meta = await this._meta(user, id, 'read');
      const entry = this._attOf(meta, aid);
      if (entry.by !== user.name && !this.perms(user, meta).includes('manage') && user.role !== 'admin') throw new ServiceError('FORBIDDEN', '올린 사람·문서 관리자만 첨부를 지울 수 있습니다', 403);
      await this.store.update(id, (m) => {
        m.attachments = (m.attachments || []).filter((a) => a.aid !== entry.aid);
        for (const r of m.requests || []) for (const a of r.attachments || []) if (a.aid === entry.aid) a.deleted = true;
        return null;
      });
      this.attach.remove(id, entry);
      this._broadcast(id, { action: 'attachment', aid: entry.aid, removed: true, by: user.name });
      return { ok: true };
    });
  }

  /**
   * AI 가 첨부를 읽는다(read(view='attachment', id=aid) — HWPX read(view='attachment') 와 같은 뜻: 문서를 볼 수 있으면 그 문서의 첨부).
   * 그림은 그림 그대로, 그 밖은 뽑은 글(from·max_chars 로 나눠 — 남으면 next_from)
   */
  readAttachment(user, { doc, aid, from = 0, max_chars = ATTACH_READ_CHARS } = {}) {
    return this._run(async () => {
      const meta = await this._meta(user, doc);
      const entry = this._attOf(meta, aid);
      if (entry.kind === 'image') {
        let bytes; try { bytes = this.attach.bytes(doc, entry); } catch { throw new ServiceError('NO_FILE', '첨부 파일이 없습니다', 404); }
        const image = imageForModel(bytes, entry.mime);
        if (!image) throw new ServiceError('BAD_IMAGE', '이 그림 형식은 미리 볼 수 없습니다.', 400);
        return { image: { data: image.bytes.toString('base64'), mimeType: image.mime }, aid: entry.aid, name: entry.name };
      }
      const full = await this.attach.fullText(doc, entry);
      if (full.text == null) return { aid: entry.aid, name: entry.name, kind: entry.kind, text: null, error: full.error || entry.error || '이 첨부에서 글을 뽑지 못했습니다' };
      const start = Math.max(0, Math.trunc(Number(from) || 0));
      const next = Math.min(full.text.length, start + Math.max(1, Math.min(200000, Number(max_chars) || ATTACH_READ_CHARS)));
      return { aid: entry.aid, name: entry.name, kind: entry.kind, text: full.text.slice(start, next), from: start, next_from: next < full.text.length ? next : null, chars: full.text.length,
        ...(full.sheets ? { sheets: full.sheets } : {}) };
    });
  }

  /**
   * 첨부를 문서로 읽는다(2026-12-02 — read(view=…, attachment=aid)): 첨부가 DOCX·PPTX·XLSX·PDF 면 그 종류의 GenOffice 읽기 도구를 그 파일에 그대로 부른다.
   * 뽑은 글(readAttachment)로는 PPTX 의 테마·마스터·레이아웃·자리·서식을 볼 수 없어 '원본처럼 고쳐 줘'를 못 했다. 결과의 서버 경로는 첨부 이름으로 바꾼다
   * @param {{doc:string, aid:string, tool:string, args?:object}} o tool = slides_read·slides_audit·docs_read·docs_check·sheet_read·sheet_check·pdf_read·info
   */
  readAttachmentDoc(user, { doc, aid, tool, args = {} }) {
    return this._run(async () => {
      const meta = await this._meta(user, doc);
      const entry = this._attOf(meta, aid);
      const kind = officeKindOf(entry.name);
      const allowed = kind ? [...(OFFICE_KINDS[kind].read || [])] : [];
      if (!allowed.length) throw new ServiceError('NOT_OFFICE', `첨부 ${entry.aid}(${clip(entry.name, 60)}) 는 DOCX·PPTX·XLSX·PDF 가 아닙니다 — read(view='attachment', id='${entry.aid}') 로 글을 읽는다`, 400);
      if (!allowed.includes(tool)) throw new ServiceError('BAD_VIEW', `첨부 ${entry.aid} 는 ${kind.toUpperCase()} 라 이 보기를 쓸 수 없습니다(쓸 수 있는 도구: ${allowed.join(', ')})`, 400);
      let file; try { file = this.attach.filePath(doc, entry); } catch { file = null; }
      if (!file || !existsSync(file)) throw new ServiceError('NO_FILE', '첨부 파일이 없습니다', 404);
      const env = await this.store._mcp(kind).call(tool, { ...args, file });
      // GenOffice 결과의 서버 경로 → 첨부 이름(서버 폴더를 AI 에 보이지 않는다 — office-store _scrub 과 같은 셈)
      const pat = (p) => new RegExp(p.split(/[\\/]+/).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\\\/]+'), 'gi');
      const fileRe = pat(file); const rootRe = pat(this.store.dir);
      const walk = (v) => (typeof v === 'string' ? v.replace(fileRe, entry.name).replace(rootRe, '')
        : Array.isArray(v) ? v.map(walk) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v);
      return { attachment: { id: entry.aid, name: entry.name, kind }, ...walk(env) };
    });
  }

  readObjects(user, { doc, aid, view, id, from, maxRows }) {
    // DOCX의 패키지와 편집기 블록 번호를 읽는 동안 같은 문서의 저장이 끼어들지 않게 한다.
    return this._run(() => this.store._tx(doc, async () => {
      const meta = await this._meta(user, doc);
      const entry = aid == null ? null : this._attOf(meta, String(aid).replace(/^attachment:/, ''));
      const kind = entry ? officeKindOf(entry.name) : meta.kind;
      if (!OFFICE_AI_KINDS.includes(kind)) throw new ServiceError('INVALID_VIEW', 'DOCX·PPTX·XLSX 문서에서 그림과 차트를 조회할 수 있습니다.');
      const file = entry ? this.attach.filePath(doc, entry) : await this.store.filePath(doc);
      return readOfficeObjects(file, kind, view, id, { from, maxRows, readBlocks: async () => {
        const env = await this.store._mcp(kind).call('docs_read', { file, max_chars: 1 });
        return env.detail?.items || [];
      } });
    }));
  }

  _broadcast(id, msg) { try { this.hub?.broadcast?.(id, { type: 'office', ...msg }); } catch { /* 알림 실패는 무시 */ } }

  // ---------------------------------------------------------------- 문서

  list(user) {
    return this._run(async () => {
      // PC 폴더(2026-12-02): 훑은 결과로 — 파일이 사라진 문서는 숨기고, 아직 열지 않은 office 파일도 문서로 싣는다(그 id 로 부르면 그때 등록 — _meta)
      if (this.local) await this.local.scan();
      const metas = (await this.store.list()).filter((m) => this._listed(m));
      for (const m of this.local?.officePseudoMetas?.() || []) metas.push(m);
      return metas.filter((m) => this.perms(user, m).includes('read')).map((m) => this.view(m, user));
    });
  }

  /** 올리기 — 자리(target {space, folderId?})에 'write' 권한이 있어야 한다(HWPX 올리기와 같음) */
  upload(user, { name, bytes, target = null }) {
    return this._run(async () => {
      if (!officeKindOf(name)) throw new ServiceError('KIND', `지원하지 않는 파일입니다(${OFFICE_EXTS.join('·')}): ${clip(name, 80)}`);
      const lib = this.service.library;
      const loc = lib.resolveTarget(user, target || { space: 'private' });
      lib.assertAt(user, loc, 'write', '이 폴더에 문서를 올릴 권한이 없습니다');
      // PC 폴더 안이면 그 폴더에 실제 파일을 만들고 그 파일과 이어진 문서로(2026-12-02 — HWPX createDocument 와 같은 뜻. 그 전에는 LOCAL_ONLY 로 거절)
      const folder = loc.folderId ? lib.folder(loc.folderId) : null;
      if (folder?.local) return this._createLocal(user, folder, loc, { name, bytes });
      const made = await this.store.create({ name, bytes, by: user.name });
      return this._placed(user, made.id, loc);
    });
  }

  /**
   * PC 폴더 안에 office 문서 만들기(올리기·새 문서 — 2026-12-02): 그 폴더에 파일을 쓰고(같은 이름이 있으면 '이름 (2)') 그 파일과 이어진 문서로 등록한다.
   * 제목 = 실제 파일 이름. GenOffice 가 못 여는 파일이면 쓴 파일을 지우고 거절한다(OPEN 422)
   */
  async _createLocal(user, folder, loc, { name, bytes }) {
    const local = this.local;
    if (!local?.createFile) throw new ServiceError('LOCAL_OFF', 'PC 폴더 연결이 꺼져 있습니다', 409);
    const made = local.createFile(folder, name, bytes, 1);
    let meta;
    try {
      meta = await this.store.create({
        id: made.id, name: made.fileName, title: made.title, bytes, by: user.name,
        extra: { space: loc.space, spaceOwner: loc.owner, folderId: loc.folderId, createdBy: user.name, requests: [], nextRid: 1, local: made.local },
      });
    } catch (e) { local.dropFile(made); throw e; }
    local.adopted(meta);
    this._broadcast(meta.id, { action: 'created', id: meta.id, by: user.name });
    return this.view(meta, user);
  }

  /** 막 만든 문서를 문서함 자리에 둔다(올리기·새 문서) */
  async _placed(user, id, loc) {
    const meta = await this.store.update(id, (m) => {
      m.space = loc.space; m.spaceOwner = loc.owner; m.folderId = loc.folderId; m.createdBy = user.name;
      m.requests = []; m.nextRid = 1;
    });
    this._broadcast(id, { action: 'created', id, by: user.name });
    return this.view(meta, user);
  }

  /**
   * 새 문서 POST /api/office/new { kind, title, space?, owner?, folderId? } — 자리에 '작성' 권한(HWPX createBlankDocument 와 같은 뜻).
   * 같은 자리에 같은 제목(한글·office 문서 모두)이 있으면 '제목 (2)'·'(3)'…(HWPX 새 문서와 같은 규칙).
   * PC 폴더 안이면 그 폴더에 파일로 만든다(2026-12-02 — 그 전에는 LOCAL_ONLY 로 거절)
   */
  createBlank(user, { kind, title, target = null }) {
    return this._run(async () => {
      const k = String(kind || '').toLowerCase();
      if (!Object.hasOwn(OFFICE_BLANK, k) || !officeBlankAvailable(k)) throw new ServiceError('KIND', `새로 만들 수 없는 종류입니다: ${clip(kind, 20)}`);
      const lib = this.service.library;
      const loc = lib.resolveTarget(user, target || { space: 'private' });
      lib.assertAt(user, loc, 'write', '이 자리에 문서를 만들 권한이 없습니다');
      const ext = OFFICE_KINDS[k].ext;
      const base = officeTitle(title, ext) || '새 문서';
      const here = (m) => { const l = lib.locOf(m); return l.space === loc.space && (l.owner || null) === (loc.owner || null) && (l.folderId || null) === (loc.folderId || null); };
      // PC 폴더의 아직 열지 않은 파일(HWPX·office)도 같은 자리의 제목으로 센다
      const pc = this.local ? [...(this.local.pseudoMetas?.() || []), ...(this.local.officePseudoMetas?.() || [])] : [];
      const taken = new Set([...this.service.store.list(), ...this.store.peekAll(), ...pc].filter(here).map((m) => String(m.title || '').trim()));
      let name = base;
      for (let i = 2; taken.has(name); i++) name = `${[...base].slice(0, 100 - String(i).length - 3).join('').trim()} (${i})`;
      const bytes = await OFFICE_BLANK[k](name);
      const folder = loc.folderId ? lib.folder(loc.folderId) : null;
      if (folder?.local) return this._createLocal(user, folder, loc, { name: `${name}${ext}`, bytes });
      const made = await this.store.create({ name: `${name}${ext}`, bytes, title: name, by: user.name });
      return this._placed(user, made.id, loc);
    });
  }

  get(user, id) { return this._run(async () => this.view(await this._meta(user, id), user)); }

  /** 작업 파일 경로(내려받기·편집기 열기) */
  filePath(user, id) { return this._run(async () => { await this._meta(user, id); return this.store.filePath(id); }); }
  /** 편집기 그림 폴더(Markdown·HTML) — 없는 종류는 null */
  assetsDir(user, id) { return this._run(async () => { await this._meta(user, id); return this.store.assetsDir(id); }); }
  /** 편집기 세션의 그림 폴더를 저장소로(편집기 저장 직후 — 수정 권한) */
  syncAssets(user, id, fromDir) { return this._run(async () => { await this._meta(user, id, 'edit'); return this.store.syncAssets(id, fromDir); }); }

  /** 편집기 저장(사람) */
  /** 편집기 저장 — baseVersion(편집기가 연 판)이 지금 판과 다르면 CONFLICT(409, 덮어쓰지 않음) */
  save(user, id, bytes, { baseVersion } = {}) {
    return this._run(async () => {
      await this._meta(user, id, 'edit');
      const meta = await this.store.replaceFile(id, bytes, user.name, { baseVersion });
      this._broadcast(id, { action: 'saved', version: meta.version, by: user.name });
      return this.view(await this.store.get(id), user);
    });
  }

  remove(user, id) {
    return this._run(async () => {
      const local = this.local;
      // PC 폴더의 아직 열지 않은 office 파일(등록 전): 등록하지 않고 파일만 지운다(휴지통으로 — HWPX deleteDocument 와 같음, 2026-12-02)
      if (local?.isOfficePseudo?.(id) && !this.store.has(id)) {
        local.removePseudo(id, user);
        this._broadcast(id, { action: 'deleted', id, by: user.name });
        return { ok: true };
      }
      const meta = await this._meta(user, id, 'delete');
      // PC 폴더 문서는 PC 파일도 지운다(Windows 휴지통 — 다른 프로그램이 잡고 있으면 409 로 멈추고 문서도 지우지 않는다)
      if (meta.local && local?.linked(meta)) local.trashDocFile(meta);
      await this.store.remove(id);
      this._broadcast(id, { action: 'deleted', id, by: user.name });
      return { ok: true };
    });
  }

  // ── 문서함 관리(2026-11-30 오후 — 사용자 지적 '문서함에서 office 문서의 권한·삭제·수정이 모두 안 된다').
  //    HWPX 문서와 같은 규칙·같은 문서함 자리(server/service.js renameDocument·moveDocument·setDocAccess 와 같은 뜻) ──

  /** 이름 바꾸기 — 수정 또는 관리 권한(HWPX renameDocument 의 canEdit·canConfigure 와 같은 뜻 — 폴더 관리자도 된다). 받는 파일 이름도 이 제목을 쓴다 */
  rename(user, id, title) {
    return this._run(async () => {
      const m0 = await this._meta(user, id, 'read');
      const perms = this.perms(user, m0);
      if (!perms.includes('edit') && !perms.includes('manage')) throw new ServiceError('FORBIDDEN', '이 문서의 이름을 바꿀 권한이 없습니다', 403);
      const name = officeTitle(title, OFFICE_KINDS[m0.kind]?.ext || '');
      if (!name) throw new ServiceError('BAD_TITLE', '문서 이름을 적어 주세요');
      const local = this.local;
      const after = await this.store.update(id, (m) => {
        if (m.title === name) return;
        // PC 폴더 문서는 PC 파일 이름도 함께 바꾼다(제목 = 파일 이름 — 파일 이름에 못 쓰는 글자는 _ 로, 2026-12-02 — HWPX renameDocument 와 같음)
        const next = m.local && local?.linked(m) ? local.renameFile(m, name) : name;
        (m.log ||= []).push({ at: nowIso(), by: user.name, action: 'rename', detail: `${m.title} → ${next}` });
        m.title = next;
      });
      this._broadcast(id, { action: 'renamed', title: after.title, by: user.name });
      return this.view(await this.store.get(id), user);
    });
  }

  /** 옮기기 — 문서 '관리' 권한 + 옮길 자리의 '작성' 권한. 개인 문서함으로 옮기면 따로 정한 접근 목록에서 주인을 뺀다 */
  move(user, id, target) {
    return this._run(async () => {
      const m0 = await this._meta(user, id, 'read');
      if (!this.perms(user, m0).includes('manage')) throw new ServiceError('FORBIDDEN', '이 문서를 옮길 권한이 없습니다(올린 사람·폴더 관리자·관리자)', 403);
      const lib = this.service.library;
      const loc = lib.resolveTarget(user, target || {});
      lib.assertAt(user, loc, 'write', '옮길 폴더에 문서를 둘 권한이 없습니다');
      const dest = loc.folderId ? lib.folder(loc.folderId) : null;
      // PC 폴더(2026-12-02 — HWPX moveDocument 와 같은 규칙): PC 폴더끼리는 파일을 옮기고, 문서함 문서를 PC 폴더로 옮기면 그 폴더에 파일로 쓰고 잇는다.
      // PC 폴더 문서를 서버 문서함으로는 옮기지 않는다(파일이 기준이라 — 서버에 두려면 사본을 올린다)
      const local = this.local;
      if (m0.local && local?.linked(m0) && !dest?.local) throw new ServiceError('LOCAL_ONLY', 'PC 폴더의 문서는 PC 폴더 안에서만 옮깁니다(서버 문서함에 두려면 사본을 올리세요)', 409);
      if (dest?.local && !local) throw new ServiceError('LOCAL_OFF', 'PC 폴더 연결이 꺼져 있습니다', 409);
      await this.store.withDoc(id, async (m, io) => {
        const prev = lib.locOf(m);
        if (prev.space === loc.space && prev.owner === loc.owner && prev.folderId === loc.folderId) return;
        if (dest?.local) {
          if (m.local && local.linked(m)) local.moveDocFile(m, dest);
          else local.attach(m, dest, readFileSync(io.work), OFFICE_KINDS[m.kind].ext);
        }
        m.space = loc.space;
        if (loc.space === 'private') m.spaceOwner = loc.owner; else delete m.spaceOwner;
        if (loc.folderId) m.folderId = loc.folderId; else delete m.folderId;
        if (m.access?.acl && loc.space === 'private') m.access = { acl: normAcl(m.access.acl, { everyone: false, skip: loc.owner }) };
        (m.log ||= []).push({ at: nowIso(), by: user.name, action: 'move', detail: `${prev.space}/${prev.folderId || '-'} → ${loc.space}/${loc.folderId || '-'}` });
        await io.save();
      });
      this._broadcast(id, { action: 'access', by: user.name });
      return this.view(await this.store.get(id), user);
    });
  }

  /** 접근 권한 { inherit: true } | { acl: [{ name, perms }] } — 문서 '관리' 권한 */
  setAccess(user, id, body) {
    return this._run(async () => {
      const m0 = await this._meta(user, id, 'read');
      if (!this.perms(user, m0).includes('manage')) throw new ServiceError('FORBIDDEN', '이 문서의 권한을 바꿀 권한이 없습니다(올린 사람·폴더 관리자·관리자)', 403);
      const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
      const loc = this.service.library.locOf(m0);
      let next;
      if (b.inherit === true) next = null;
      else if (b.acl !== undefined) next = { acl: normAcl(b.acl, { strict: true, everyone: loc.space === 'public', skip: loc.space === 'private' ? loc.owner : null }) };
      else throw new ServiceError('BAD_ACL', '{ inherit: true } 또는 { acl: [...] } 를 보내세요');
      await this.store.update(id, (m) => {
        if (next) m.access = next; else delete m.access;
        (m.log ||= []).push({ at: nowIso(), by: user.name, action: 'access', detail: next ? `이 문서만 따로(${next.acl.length}줄)` : '폴더 권한 따름' });
      });
      this._broadcast(id, { action: 'access', by: user.name });
      return this.view(await this.store.get(id), user);
    });
  }

  /** 폴더 안 office 문서 수(볼 수 없는 문서도 — 폴더 지우기 검사, 동기) */
  folderDocCount(fid) {
    if (!this.enabled) return 0;
    // PC 폴더의 아직 열지 않은 office 파일도 세고, 파일이 사라진 PC 폴더 문서(목록에서 숨은 것)는 세지 않는다(2026-12-02 — HWPX folderDocCount 와 같음)
    const pc = (this.local?.officePseudoMetas?.() || []).filter((m) => m.folderId === fid).length;
    return pc + this.store.peekAll().filter((m) => this._listed(m) && this.service.library.locOf(m).folderId === fid).length;
  }

  /** 제안 [반영]·[거절]·[되돌리기] — 사람(수정 권한) */
  proposalAction(user, id, pid, action, expected) {
    return this._run(async () => {
      await this._meta(user, id, 'edit');
      if (!['apply', 'reject', 'undo'].includes(action)) throw new ServiceError('BAD_ACTION', `모르는 동작: ${clip(action, 20)}`);
      const p = await this.store[action](id, Number(pid), user.name, expected);
      await this._settleRequest(id, p.rid);
      const meta = await this.store.get(id);
      this._broadcast(id, { action: 'proposal', pid: p.pid, status: p.status, version: meta.version, by: user.name });
      return this.view(meta, user);
    });
  }

  // ---------------------------------------------------------------- AI 요청

  /** 요청 만들기(사람) — HWPX 요청과 같은 뜻: 수정 권한, 글은 지시 */
  _canSeeInstruction(user, r) { return !!user && (user.role === 'admin' || r.by === user.name); }

  /** chat = { thread, turn, mode, memo } — 대화 한 차례에서 온 요청(server/chat.js send → 이 서비스의 chatFacade.createRequest) */
  // attachments = 이 문서 첨부 aid 목록(HWPX 요청의 attachments 와 같은 뜻 — 2026-12-01), runSettings = 이 요청의 실행기·모델·추론 강도
  // (HWPX 요청의 options.runSettings 와 같은 검사 server/ai-run.js requestSettings — 그 실행기만 맡는다)
  createRequest(user, id, { text, mode = 'edit', chat = null, attachments = [], runSettings = null } = {}) {
    return this._run(async () => {
      if (!MODES.includes(mode)) mode = 'edit';
      const meta0 = await this._meta(user, id, mode === 'ask' ? 'read' : 'edit');
      const t = String(text || '').trim();
      const aids = [...new Set((Array.isArray(attachments) ? attachments : []).map(String))];
      if (aids.length > 20) throw new ServiceError('TOO_MANY', '첨부는 한 요청에 20개까지입니다');
      // 지시가 비어도 첨부가 있으면 받는다(HWPX '요청'처럼 — 첨부를 보고 처리)
      if (!t && !aids.length) throw new ServiceError('EMPTY', '지시를 적어 주세요');
      if (!officeAiOn(meta0.kind)) throw new ServiceError('NO_AI', `${meta0.kind === 'md' ? 'Markdown' : meta0.kind.toUpperCase()} 문서는 아직 AI 요청을 받지 않습니다 — 편집기에서 고치세요`);
      if (mode !== 'ask' && !OFFICE_KINDS[meta0.kind]?.apply) throw new ServiceError('READ_ONLY', `${meta0.kind.toUpperCase()} 문서는 지금 읽기·질문만 됩니다`);
      const info = aids.map((aid) => { const a = this._attOf(meta0, aid); return { aid: a.aid, name: a.name, kind: a.kind }; });
      const run = runSettings ? this.service.aiRun?.requestSettings(user, runSettings) : null;
      if (runSettings && !run) throw new ServiceError('BAD_AI_RUN', '이 서버에서는 실행기 모델·추론 강도를 지정할 수 없습니다', 400);
      if (run && !OFFICE_RUN_KINDS.includes(run.kind)) throw new ServiceError('BAD_AI_RUN', 'DOCX·PPTX·XLSX 요청은 Codex·Claude Code 실행기만 맡습니다', 400);
      const r = await this.store.update(id, (m) => {
        m.requests = m.requests || []; m.nextRid = m.nextRid || m.requests.length + 1;
        const req = { rid: m.nextRid++, by: user.name, text: clip(t, 8000), mode, status: 'pending', at: nowIso(), attempt: 1, proposals: [],
          ...(info.length ? { attachments: info } : {}), ...(run ? { options: { runSettings: run } } : {}),
          ...(chat && typeof chat === 'object' ? { chat: { thread: String(chat.thread || ''), turn: String(chat.turn || ''), mode, memo: !!chat.memo } } : {}) };
        m.requests.push(req);
        return { ...req };
      });
      this._broadcast(id, { action: 'request', rid: r.rid, status: r.status, by: user.name });
      // 실행기 깨우기: 그 종류(지정 없으면 office 를 맡는 종류마다)의 실행기 연결 하나씩에 'office_request'(HWPX 의 ai_request 와 다른 이름 —
      // 채널 에이전트·HWPX 처리는 이 이름을 모른다). 실행기는 30초마다도 본다
      for (const kind of run ? [run.kind] : OFFICE_RUN_KINDS) {
        try { this.service.agents?.deliver?.(user.name, 'office_request', { docId: id, rid: r.rid }, { runKind: kind }); } catch { /* 알림 실패는 무시 */ }
      }
      return r;
    });
  }

  /** 다시 요청(같은 지시로) — 끝난(done·failed·cancelled) 요청을 대기로. 요청한 사람·관리자만(HWPX retryRequest 와 같은 뜻) */
  retryRequest(user, id, rid) {
    return this._run(async () => {
      await this._meta(user, id, 'read');
      const r = await this.store.update(id, (m) => {
        const x = (m.requests || []).find((q) => q.rid === Number(rid));
        if (!x) throw new ServiceError('NOT_FOUND', `요청 #${rid} 이 없습니다`, 404);
        if (!this._canSeeInstruction(user, x)) throw new ServiceError('FORBIDDEN', '요청한 사람·관리자만 다시 요청할 수 있습니다', 403);
        if (!['done', 'failed', 'cancelled'].includes(x.status)) throw new ServiceError('STATE', `끝난 요청만 다시 요청합니다(지금: ${x.status})`, 409);
        x.log = [...(x.log || []), { at: nowIso(), by: user.name, action: 'retry', from: x.status }];
        // 시도 번호를 올린다 — 앞 시도의 연결(expected_attempt)은 ATTEMPT_CHANGED 로 멈춘다(HWPX retryRequest 와 같은 뜻)
        x.attempt = (Number(x.attempt) || 1) + 1; delete x.takeovers;
        x.status = 'pending'; delete x.handledBy; delete x.claimedAt; delete x.doneAt; delete x.aiSummary; delete x.error; delete x.claim;
        return { ...x };
      });
      this._broadcast(id, { action: 'request', rid: r.rid, status: r.status, by: user.name });
      return { request: r };
    });
  }

  cancelRequest(user, id, rid) {
    return this._run(async () => {
      await this._meta(user, id, 'edit');
      const r = await this.store.update(id, (m) => {
        const x = (m.requests || []).find((q) => q.rid === Number(rid));
        if (!x) throw new ServiceError('NOT_FOUND', `요청 #${rid} 이 없습니다`, 404);
        if (!['pending', 'working'].includes(x.status)) throw new ServiceError('REQUEST_CLOSED', '끝난 요청입니다', 409);
        x.status = 'cancelled'; x.doneAt = nowIso(); delete x.claim;
        return { ...x };
      });
      this._broadcast(id, { action: 'request', rid: r.rid, status: r.status, by: user.name });
      return r;
    });
  }

  /** 요청의 제안이 모두 처리됐으면 끝난 요청의 '남은 제안' 표시만 맞춘다(상태는 AI 가 finish 로 정함) */
  async _settleRequest(id, rid) {
    if (rid == null) return;
    await this.store.update(id, (m) => {
      const r = (m.requests || []).find((q) => q.rid === rid);
      if (!r) return null;
      r.open = (m.proposals || []).filter((p) => p.rid === rid && p.status === 'pending').length;
      return null;
    });
  }

  // ── 맡기·선점(2026-12-01 — HWPX 요청과 같은 뜻: 시도 번호 attempt, 맡은 시간 claim.expires(config.agents.leaseMinutes, 기본 15분),
  //    맡은 시간이 끝난 처리 중 요청은 다른 연결이 이어받고 그 횟수가 config.agents.maxTakeovers(기본 3)를 넘으면 실패로 닫는다) ──

  _leaseMs() { const m = Number(this.cfg?.agents?.leaseMinutes); return Math.round((m > 0 ? m : 15) * 60000); }
  _maxTakeovers() { const n = this.cfg?.agents?.maxTakeovers; return Number.isInteger(n) && n >= 0 ? n : 3; }
  _claimExpired(c, now = Date.now()) { const t = Date.parse(c?.expires || ''); return !(t > now); }
  _newClaim(user, agent, session, now = Date.now()) {
    return { session: String(session || `${user.name}|${agent || ''}`), agent: agent || null, by: user.name, at: new Date(now).toISOString(), expires: new Date(now + this._leaseMs()).toISOString() };
  }
  /** 이 연결(같은 사용자·같은 세션)이 맡은 요청인가 */
  _holds(r, user, session) { return !!(r.claim && session && r.claim.session === String(session) && r.by === user.name); }

  /**
   * AI(에이전트)가 요청을 맡는다 — doc·rid 를 주면 그 요청, 아니면 그 사용자의 가장 오래된 대기 요청(맡은 시간이 끝난 처리 중 요청 포함). 없으면 null.
   * kind = 그 MCP 서버의 종류(docx·pptx·xlsx — 종류마다 따로인 MCP 서버, server/office-mcp.js). 실행기 REST 는 종류 없이(모든 종류)
   * runKind = 맡는 실행기 종류(모델을 지정한 요청은 그 종류의 실행기만, HWPX claimNextRequest 와 같은 규칙 — MCP 직접 연결은 종류 없음 → 지정 요청은 건너뜀)
   * session = 맡은 연결의 세션(X-Hwpx-Agent-Session — 실행기가 띄운 모델의 연결도 같은 값이라 이어 처리한다)
   * 돌려주는 것: { doc, kind, rid } — 요청 내용은 brief() 가 만든다
   */
  claimNext(user, agent = null, { runKind = null, session = null, kind = null, doc = null, rid = null } = {}) {
    return this._run(async () => {
      const by = this.service.authorName(user, agent);
      const now = Date.now();
      const docs = (await this.store.list()).filter((m) => this.perms(user, m).includes('read') && OFFICE_AI_KINDS.includes(m.kind) && (!kind || m.kind === kind) && (!doc || m.id === doc));
      if (doc && !docs.length) throw new ServiceError('NO_DOC', `문서가 없습니다: ${clip(doc, 64)}`, 404);
      const cands = [];
      for (const m of docs) for (const r of m.requests || []) {
        if (rid != null && r.rid !== Number(rid)) continue;
        // 이 연결이 이미 맡은 처리 중 요청은 그 요청을 짚어 부를 때만(맡은 시간 늘리기) — 인자 없는 맡기는 대기·맡은 시간이 끝난 요청만(HWPX claimNextRequest 와 같음)
        if (r.status === 'pending' || (r.status === 'working' && (this._claimExpired(r.claim, now) || (rid != null && this._holds(r, user, session))))) cands.push({ m, r });
        else if (rid != null) throw new ServiceError(r.status === 'working' ? 'CLAIMED' : 'REQUEST_CLOSED', r.status === 'working' ? `요청 #${r.rid} 은 다른 연결이 맡아 처리 중입니다 — 이 요청은 그만두세요` : `요청 #${r.rid} 은 이미 ${r.status === 'done' ? '완료' : r.status === 'cancelled' ? '취소' : '실패'}된 요청입니다`, 409);
      }
      if (rid != null && !cands.length) throw new ServiceError('NOT_FOUND', `요청 #${rid} 이 없습니다`, 404);
      cands.sort((a, b) => String(a.r.at).localeCompare(String(b.r.at)));
      for (const { m, r } of cands) {
        // 실행기는 그 사용자(토큰 주인)가 맡긴 요청만 맡는다 — 남의 지시는 그 사람의 AI 몫이고, 지시 글도 남에게 보이지 않는다
        if (r.by !== user.name) { if (rid != null) throw new ServiceError('NOT_OWNER', `요청 #${r.rid} 은 ${r.by} 님의 요청입니다 — 이 요청은 그만두세요`, 403); continue; }
        if (r.options?.runSettings && r.options.runSettings.kind !== runKind && !this._holds(r, user, session)) { if (rid != null) throw new ServiceError('AI_RUN_REQUIRED', '모델을 지정한 요청은 해당 실행기만 맡을 수 있습니다', 409); continue; }
        if (r.mode !== 'ask' && !this.perms(user, m).includes('edit')) continue;
        const got = await this.store.update(m.id, (meta) => {
          const x = (meta.requests || []).find((q) => q.rid === r.rid);
          if (!x) return null;
          const t = Date.now();
          if (x.status === 'working' && this._holds(x, user, session)) {   // 같은 연결이 다시 부름 = 맡은 시간 늘리기
            x.claim = { ...x.claim, expires: new Date(t + this._leaseMs()).toISOString() };
            return { ...x, renew: true };
          }
          if (!(x.status === 'pending' || (x.status === 'working' && this._claimExpired(x.claim, t)))) return null;
          const takeover = x.status === 'working';
          if (takeover && (x.takeovers || 0) >= this._maxTakeovers()) {
            x.status = 'failed'; x.doneAt = nowIso(); delete x.claim;
            x.error = `처리 도중 ${(x.takeovers || 0) + 1}번 멈췄습니다(완료·실패 보고 없이 맡은 시간이 끝남). 같은 일을 되풀이하지 않도록 자동으로 다시 맡지 않습니다 — 원인을 확인한 뒤 다시 요청해 주세요`;
            return { ...x, closed: true };
          }
          if (takeover) x.takeovers = (x.takeovers || 0) + 1;
          x.status = 'working'; x.handledBy = by; x.claimedAt = nowIso(); x.attempt = Number(x.attempt) || 1;
          x.claim = this._newClaim(user, agent, session, t);
          return { ...x };
        });
        if (!got) { if (rid != null) throw new ServiceError('CLAIMED', '그 사이 다른 연결이 이 요청을 맡았습니다 — 이 요청은 그만두세요', 409); continue; }
        if (got.closed) {
          this._broadcast(m.id, { action: 'request', rid: got.rid, status: got.status, by: '서버' });
          if (rid != null) throw new ServiceError('REQUEST_CLOSED', got.error, 409);
          continue;
        }
        if (!got.renew) this._broadcast(m.id, { action: 'request', rid: got.rid, status: got.status, by });
        return { doc: m.id, kind: m.kind, rid: got.rid, by: got.by ?? null, attempt: got.attempt, expires: got.claim?.expires || null, runSettings: got.options?.runSettings || null };   // by: 실행기가 본인 요청일 때만 개인 지침을 쓴다(2026-12-02)
      }
      return null;
    });
  }

  /** 맡은 시간 늘리기(실행기 REST — 모델이 오래 생각할 때) — 이 연결이 맡은 처리 중 요청만 */
  renew(user, { doc, rid, session = null, attempt = null }) {
    return this._run(async () => {
      await this._meta(user, doc);
      const r = await this.store.update(doc, (m) => {
        const x = (m.requests || []).find((q) => q.rid === Number(rid));
        if (!x) throw new ServiceError('NOT_FOUND', `요청 #${rid} 이 없습니다`, 404);
        if (x.status !== 'working') throw new ServiceError('REQUEST_CLOSED', `요청 #${rid} 은 처리 중이 아닙니다(${x.status})`, 409);
        if (attempt != null && Number(attempt) !== (Number(x.attempt) || 1)) throw new ServiceError('ATTEMPT_CHANGED', `요청 #${rid} 이 다시 요청되어 시도 번호가 바뀌었습니다`, 409);
        if (!this._holds(x, user, session)) throw new ServiceError('NOT_OWNER', `요청 #${rid} 은 이 연결이 맡은 요청이 아닙니다`, 409);
        x.claim = { ...x.claim, expires: new Date(Date.now() + this._leaseMs()).toISOString() };
        return { status: x.status, attempt: x.attempt || 1, expires: x.claim.expires };
      });
      return r;
    });
  }

  /** 맡은 요청 확인(NOT_OWNER·REQUEST_CLOSED·ATTEMPT_CHANGED — HWPX MCP 와 같은 오류 이름). renew = 맡은 시간 늘리기(쓰기 때) */
  async _working(user, agent, id, rid, { session = null, attempt = null, renew = false } = {}) {
    const meta = await this._meta(user, id);
    const r = (meta.requests || []).find((q) => q.rid === Number(rid));
    if (!r) throw new ServiceError('NOT_FOUND', `요청 #${rid} 이 없습니다`, 404);
    if (r.status !== 'working') throw new ServiceError('REQUEST_CLOSED', `요청 #${rid} 은 처리 중이 아닙니다(${r.status}) — 이 요청은 그만두세요`, 409);
    if (attempt != null && Number(attempt) !== (Number(r.attempt) || 1)) throw new ServiceError('ATTEMPT_CHANGED', `요청 #${rid} 이 다시 요청되어 시도 번호가 바뀌었습니다(지금 ${r.attempt || 1}) — 이 요청은 그만두세요`, 409);
    const by = this.service.authorName(user, agent);
    // 같은 사용자·같은 연결 세션이 맡은 요청만(실행기가 띄운 모델의 연결은 실행기와 같은 세션). 맡은 시간이 끝나 다른 연결이 이어받았으면 NOT_OWNER
    if (!this._holds(r, user, session)) throw new ServiceError('NOT_OWNER', `요청 #${rid} 은 ${r.handledBy || r.by} 이(가) 맡았습니다 — 이 요청은 그만두세요`, 409);
    if (renew) await this.store.update(id, (m) => { const x = (m.requests || []).find((q) => q.rid === Number(rid)); if (x?.claim) x.claim = { ...x.claim, expires: new Date(Date.now() + this._leaseMs()).toISOString() }; return null; });
    return { meta, r, by };
  }

  /**
   * AI 의 GenOffice 도구 한 번(문서 = doc). 요청(rid)을 주면 그 요청에 묶고, 묻기 요청이면 편집 도구를 막는다.
   * 결과는 GenOffice 꼴 그대로(MCP content)
   */
  tool(user, agent, { doc, rid = null, name, args = {} }, { session = null, attempt = null } = {}) {
    return this._run(async () => {
      let by = this.service.authorName(user, agent);
      let mode = 'edit';
      if (rid != null) { const w = await this._working(user, agent, doc, rid, { session, attempt, renew: name.endsWith('_apply') }); by = w.by; mode = w.r.mode; }
      else await this._meta(user, doc, name.endsWith('_apply') ? 'edit' : 'read');
      const err = (code, message) => ({ isError: true, content: [{ type: 'text', text: JSON.stringify({ status: 'error', error: code, message }) }] });
      if (mode === 'ask' && name.endsWith('_apply') && !args.dry_run) return err('ASK_MODE', '질문 요청에서는 문서를 고치지 않습니다 — 답만 finish 의 summary 로 남기세요');
      // AI 는 변경 추적을 반영·거절하지 않는다(2026-12-01 사용자 지시 — GenOffice 의 accept_changes·reject_changes 를 묶음에 넣으면 남의 제안까지 반영·거절됐다).
      // 반영·거절은 사람이 제안 카드에서 한다(서버 저장소의 [반영]·[거절]은 이 길을 거치지 않는다). 검사만(dry_run)도 막는다
      if (name === 'docs_apply') {
        let ops = args.ops;
        if (typeof ops === 'string') { try { ops = JSON.parse(ops); } catch { ops = null; } }
        const bad = Array.isArray(ops) ? ops.findIndex((o) => ['accept_changes', 'reject_changes'].includes(o?.op)) : -1;
        if (bad >= 0) return err('DECISION_OP', `ops[${bad}] ${ops[bad].op}: 변경 추적의 반영·거절은 사람이 합니다 — AI 는 이 op 를 쓸 수 없습니다`);
      }
      // 메모 op 만 든 묶음(add_comment·reply_comment·resolve_comment·addComment)은 제안이 아니라 바로 메모로(HWPX 의 AI 메모와 같음).
      // 검토 요청은 메모만 남긴다(server/chat.js 의 검토 모드와 같은 뜻)
      if (name.endsWith('_apply') && !args.dry_run) {
        const meta0 = await this.store.get(doc);
        const memoOnly = commentOnly(meta0.kind, args.ops);
        if (mode === 'review' && !memoOnly) return err('REVIEW_MODE', '검토 요청에서는 메모 op(add_comment·reply_comment·resolve_comment, PPTX addComment)만 씁니다 — 본문은 고치지 않습니다');
        if (memoOnly) {
          const done = await this.store.applyComments(doc, { tool: name, ops: args.ops, by, rid: rid == null ? null : Number(rid) });
          this._broadcast(doc, { action: 'memo', version: done.version, rid, by });
          return { content: [{ type: 'text', text: JSON.stringify({ status: 'ok', command: name, summary: `${done.memos} comment(s) added to the document (no proposal — comments are left directly)`, detail: done }) }] };
        }
      }
      const out = await callOfficeTool(this.store, name, { ...args, doc }, { by, rid: rid == null ? null : Number(rid) });
      if (name.endsWith('_apply') && !out.isError && !args.dry_run) {
        const pid = JSON.parse(out.content[0].text)?.detail?.proposal?.pid;
        if (pid != null) {
          if (rid != null) {
            await this.store.update(doc, (m) => {
              const r = (m.requests || []).find((q) => q.rid === Number(rid));
              if (r) { r.proposals = [...new Set([...(r.proposals || []), pid])]; r.open = (m.proposals || []).filter((p) => p.rid === r.rid && p.status === 'pending').length; }
              return null;
            });
          }
          const meta = await this.store.get(doc);
          this._broadcast(doc, { action: 'proposal', pid, status: 'pending', version: meta.version, rid, by });
        }
      }
      return out;
    });
  }

  /** 요청 끝(AI) — summary = 공유 요약(답). 제안이 없어도 끝낼 수 있다(질문·검토). failed = 실패로 닫기 */
  finish(user, agent, { doc, rid, summary = '', failed = false }, { session = null, attempt = null } = {}) {
    return this._run(async () => {
      const { by } = await this._working(user, agent, doc, rid, { session, attempt });
      const r = await this.store.update(doc, (m) => {
        const x = (m.requests || []).find((q) => q.rid === Number(rid));
        x.status = failed ? 'failed' : 'done'; x.doneAt = nowIso(); x.aiSummary = clip(summary, 4000); x.handledBy = by;
        if (failed && !x.error) x.error = clip(summary, 400);
        delete x.claim;
        x.open = (m.proposals || []).filter((p) => p.rid === x.rid && p.status === 'pending').length;
        return { ...x };
      });
      this._broadcast(doc, { action: 'request', rid: r.rid, status: r.status, by });
      const { claim: _c, ...out } = r;
      return out;
    });
  }

  /**
   * 요청 내용(task 응답) — HWPX v3 task 와 같은 칸(2026-12-01): 지시·대상(문서 전체)·문서 얼개(map — 종류별 GenOffice 읽기 결과, server/office-mcp.js 가 만든다)·
   * 할 일(todo)·첨부 목록(글은 read(view='attachment'))·대화 맥락(앞 대화는 보내기를 켠 차례만)·이미 낸 결과
   */
  async brief(user, { doc, rid, map = null, more = null, todo = '' }) {
    const meta = await this._meta(user, doc);
    const r = (meta.requests || []).find((q) => q.rid === Number(rid));
    if (!r) throw new ServiceError('NOT_FOUND', `요청 #${rid} 이 없습니다`, 404);
    const hidden = !this._canSeeInstruction(user, r);
    let chat = null;
    if (r.chat && !hidden) { try { chat = this.chat.contextFor(this.adaptMeta(this.store.peekMeta(doc)), r); } catch { chat = null; } }
    const atts = (r.attachments || []).map((a) => {
      const e = (meta.attachments || []).find((x) => x.aid === a.aid);
      return dropEmpty({ id: a.aid, name: a.name, kind: a.kind, size: e?.size, chars: e?.text?.chars ?? null, deleted: e ? null : true });
    });
    // 이 요청에 붙지 않은 문서 첨부(앞 요청에 올린 자료 — 2026-12-02: 운영 o61374b670cbf #3 '첨부의 원본 테마…'는 앞 요청 #2 의 PPTX 를 가리켰는데
    // 요청 내용에 그 첨부가 없어 AI 가 '첨부를 찾을 수 없다'로 실패했다). 이름·종류·어느 요청에 붙었는지만 — 읽기는 read
    const mine = new Set((r.attachments || []).map((a) => a.aid));
    const firstReq = (aid) => (meta.requests || []).find((q) => (q.attachments || []).some((a) => a.aid === aid))?.rid ?? null;
    const others = (meta.attachments || []).filter((a) => !mine.has(a.aid)).map((a) => dropEmpty({ id: a.aid, name: a.name, kind: a.kind, size: a.size, chars: a.text?.chars ?? null, request: firstReq(a.aid) }));
    const props = (meta.proposals || []).filter((p) => p.rid === r.rid && !['rejected', 'undone'].includes(p.status));
    const files = resultIds(meta, r.rid);
    return dropEmpty({
      surface: 'office', kind: meta.kind, doc_id: doc, request_id: r.rid, attempt: Number(r.attempt) || 1, title: meta.title, status: r.status, mode: r.mode,
      ...(hidden ? { instruction_hidden: true } : { instruction: r.text || '' }),
      target: { scope: '문서 전체' },
      chat: chat ? dropEmpty({ thread: chat.thread, mode: chat.mode, instructions: chat.instructions || null, history: chat.history?.length ? chat.history : null,
        earlier: !chat.history?.length && chat.earlier ? chat.earlier : null }) : null,
      attachments: atts,
      doc_attachments: others.length ? others : null,
      existing: props.length || (r.comments || []).length || files.length ? { proposals: props.length, memos: (r.comments || []).length, files, note: "이어받은 요청은 proposals와 attachments 보기에서 이미 낸 결과를 확인한다" } : null,
      summary: meta.summary || null, map, more, todo,
    });
  }

  /** 이 문서의 제안 목록(read view='proposals') — 요청 번호를 주면 그 요청의 것만 */
  async proposalList(user, { doc, rid = null }) {
    const meta = await this._meta(user, doc);
    return (meta.proposals || []).filter((p) => rid == null || p.rid === Number(rid)).map((p) => dropEmpty({
      pid: p.pid, rid: p.rid ?? null, status: p.status, mode: p.mode, tool: p.tool, reason: p.reason || null, changes: (p.changes || []).length, at: p.at,
    }));
  }

  // ---------------------------------------------------------------- 실행기(server/worker.js office 갈래 — REST, 2026-12-01)

  /** 실행기가 맡은 요청의 상태만 { status, mine, attempt } — 처리 중 취소 확인·끝난 뒤 확인 */
  agentState(user, { doc, rid, session = null }) {
    return this._run(async () => {
      const meta = await this._meta(user, doc);
      const r = (meta.requests || []).find((q) => q.rid === Number(rid));
      if (!r) throw new ServiceError('NOT_FOUND', `요청 #${rid} 이 없습니다`, 404);
      return { status: r.status, mine: this._holds(r, user, session), attempt: Number(r.attempt) || 1 };
    });
  }

  /** 실행기가 처리하지 못했을 때(모델이 끝내기 없이 끝남·실행 실패) — 그 실행기 세션이 맡은 처리 중 요청만 실패로 */
  agentFail(user, agent, { doc, rid, session = null, error = '' }) {
    return this._run(async () => {
      const meta = await this._meta(user, doc);
      const x0 = (meta.requests || []).find((q) => q.rid === Number(rid));
      if (!x0) throw new ServiceError('NOT_FOUND', `요청 #${rid} 이 없습니다`, 404);
      if (x0.status !== 'working') return { status: x0.status, changed: false };
      if (!this._holds(x0, user, session)) throw new ServiceError('NOT_OWNER', `요청 #${rid} 은 이 실행기가 맡은 요청이 아닙니다`, 409);
      const r = await this.store.update(doc, (m) => {
        const x = (m.requests || []).find((q) => q.rid === Number(rid));
        if (!x || x.status !== 'working') return null;
        x.status = 'failed'; x.doneAt = nowIso(); x.error = clip(String(error || '실행기가 요청을 처리하지 못했습니다'), 400); delete x.claim;
        x.open = (m.proposals || []).filter((p) => p.rid === x.rid && p.status === 'pending').length;
        return { ...x };
      });
      if (r) this._broadcast(doc, { action: 'request', rid: r.rid, status: r.status, by: this.service.authorName(user, agent) });
      return { status: r ? r.status : 'unknown', changed: !!r };
    });
  }

  /** 실행기가 잰 사용량·모델(HWPX 실행기의 complete_request usage 와 같은 뜻) — 요청한 사람의 실행기만, 그 시도의 값으로 덮는다 */
  agentUsage(user, { doc, rid, usage = null, model = null, execution = null }) {
    return this._run(async () => {
      await this._meta(user, doc);
      const out = await this.store.update(doc, (m) => {
        const x = (m.requests || []).find((q) => q.rid === Number(rid));
        if (!x) throw new ServiceError('NOT_FOUND', `요청 #${rid} 이 없습니다`, 404);
        if (x.by !== user.name) throw new ServiceError('NOT_OWNER', `요청 #${rid} 은 ${x.by} 님의 요청입니다`, 403);
        const num = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.round(Number(v)) : 0);
        if (usage && typeof usage === 'object') x.usage = { input: num(usage.input), output: num(usage.output), ...(usage.cacheRead != null ? { cacheRead: num(usage.cacheRead) } : {}), ...(usage.cacheWrite != null ? { cacheWrite: num(usage.cacheWrite) } : {}), attempt: Number(x.attempt) || 1 };
        if (model) x.model = clip(String(model), 200);
        if (execution) x.execution = clip(String(execution), 40);
        return { ok: true };
      });
      return out;
    });
  }
}

/** 비었거나 null 인 칸을 뺀다(HWPX brief 의 dropEmpty 와 같은 뜻) */
function dropEmpty(o) {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== '' && !(Array.isArray(v) && !v.length)));
}
