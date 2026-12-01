// [hwpx-cowork] DOCX·PPTX·PDF 문서의 AI 제안 → [반영]·[거절]·[되돌리기] (GenOffice 엔진, 시험판 — 운영 서버에 붙이지 않음)
//
// hwpx-cowork 의 제안 흐름(server/service.js _proposalAction)을 GenOffice 의 편집 방식 그대로 옮긴 것이다.
// AI 는 GenOffice 도구(docs_apply·slides_apply)의 ops 를 그대로 내고, 여기서 그것을 '제안'으로 붙잡는다.
//  - DOCX = 변경 추적 제안(mode 'tracked'): GenOffice `docs_apply --track --author "<이름> · 제안 #n"` 으로 문서에 Word 변경 추적으로
//    넣는다. 제안마다 작성자 이름이 하나라(정확히 일치 — #1 이 #12 를 잡지 않음, 실측) [반영] = accept_changes{author},
//    [거절] = reject_changes{author}. 문서 안에 제안이 들어가 있으므로 뒤 제안의 문단 번호가 앞 제안 때문에 어긋나지 않고,
//    Word·GenOffice 편집기에서도 그대로 변경 추적으로 보인다. 추적으로 남지 않는 op(그 결과 변경 추적 0건)는 'held' 로 되돌려 붙잡는다.
//  - PPTX = 붙잡은 제안(mode 'held'): PowerPoint 에는 변경 추적이 없다. ops 를 dry-run 으로 검사하고 사본(preview)에 적용해 둔다.
//    [반영] = 그 ops 를 작업 파일에 적용. 슬라이드 s_n·요소 e_* 는 GenOffice 의 고정 ID 라 다른 제안이 먼저 반영돼도 대상이 밀리지 않는다.
//    같은 요소를 그새 바꿨으면 STALE(우리 제안의 STALE 과 같은 뜻).
//  - XLSX = 붙잡은 제안(mode 'held'): Excel 에도 변경 추적이 없다. GenOffice sheet_apply 의 cells(칸 주소) 또는 ops(통합 문서 DSL)를
//    PPTX 처럼 붙잡는다. 칸 주소만 쓰는 제안은 그 칸이 그새 바뀌었으면 STALE, 범위·행열·서식 같은 다른 op 가 든 제안은
//    문서가 그새 바뀌었으면 STALE(DOCX 위치 기준 op 와 같은 판단 — 칸이 밀렸을 수 있다).
//  - PDF = 읽기만(pdf_read). GenOffice 도 PDF 편집은 앱 안 AI 도구(PDFium)로만 하고, 헤드리스 CLI·MCP 에는 없다.
//  - 되돌리기 = 반영 직전 사본 + 그 뒤 단계(steps)의 ops 다시 적용. GenOffice 에 역연산이 없어서다(그쪽 slides-op-journal.md 도
//    snapshot 되돌리기). 뒤에 파일 통째 저장·다른 되돌리기·(DOCX) 위치 기준 op 가 있으면 STALE — 우리 '적용 뒤 파일 교체' 규칙과 같다.
import { promises as fs, existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { GenofficeMcp, GenofficeError } from './runtime.mjs';

export const OFFICE_KINDS = {
  docx: { ext: '.docx', read: ['docs_read', 'docs_check', 'info'], apply: 'docs_apply', mode: 'tracked' },
  pptx: { ext: '.pptx', read: ['slides_read', 'slides_audit', 'info'], apply: 'slides_apply', mode: 'held' },
  // PDF: AI 요청은 받지 않는다(2026-12-01 사용자 결정 — PDF·MD·HTML 은 실험 단계라 AI MCP 를 만들지 않는다. 그 전에는 HWPX /mcp 에 섞인 office 도구로 질문만 됐다)
  pdf: { ext: '.pdf', read: ['pdf_read', 'info'], apply: null, mode: null, ai: false },
  // Excel: GenOffice sheet_apply(칸 목록 cells 또는 통합 문서 ops — 둘 다 받는다). 변경 추적이 없어 PPTX 처럼 붙잡는 제안(2026-11-30)
  xlsx: { ext: '.xlsx', read: ['sheet_read', 'sheet_check', 'info'], apply: 'sheet_apply', mode: 'held' },
  // Markdown·HTML(2026-11-30 오후 — 사용자 지시 'Markdown·HTML 앱도 탭으로'): GenOffice MCP 에는 이 둘을 고치는 도구가 없다(info 만).
  // 그래서 편집기 탭에서 사람이 고치고 AI 요청은 받지 않는다(ai:false — 새 op 를 만들지 않는다는 사용자 결정).
  // 편집기가 붙여 넣은 그림은 문서 옆 assets/ 에 둔다(GenOffice asset-lifecycle) — 저장소도 문서 폴더의 assets/ 로 함께 보관한다
  md: { ext: '.md', alt: ['.markdown'], read: ['info'], apply: null, mode: null, ai: false, assets: true },
  html: { ext: '.html', alt: ['.htm'], read: ['info'], apply: null, mode: null, ai: false, assets: true },
};

export function officeKindOf(name) {
  const ext = path.extname(String(name || '')).toLowerCase();
  return Object.keys(OFFICE_KINDS).find((k) => OFFICE_KINDS[k].ext === ext || (OFFICE_KINDS[k].alt || []).includes(ext)) || null;
}

/** 이 종류에 AI 요청(질문·고치기)을 받는가 — GenOffice 읽기 도구가 있는 종류만 */
export const officeAiOn = (kind) => OFFICE_KINDS[kind]?.ai !== false;

export class OfficeError extends Error {
  constructor(code, message, status = 400, detail = undefined) {
    super(message); this.name = 'OfficeError'; this.code = code; this.status = status; if (detail !== undefined) this.detail = detail;
  }
}

const nowIso = () => new Date().toISOString();
const clone = (v) => JSON.parse(JSON.stringify(v));

/** 메모(댓글) op 만 든 묶음인가 — DOCX add_comment·reply_comment·resolve_comment, PPTX addComment */
const COMMENT_OPS = { docx: new Set(['add_comment', 'reply_comment', 'resolve_comment']), pptx: new Set(['addComment']) };
export function commentOnly(kind, ops) {
  return Array.isArray(ops) && ops.length > 0 && ops.every((o) => COMMENT_OPS[kind]?.has(o?.op));
}

/** PPTX op 의 대상 요소(slide·el) — 같은 요소 겹침 판정용 */
function pptxTargets(ops) {
  const out = [];
  if (!Array.isArray(ops)) return out;
  for (const o of ops) {
    const t = o?.target; if (!t) continue;
    if (t.el != null) out.push({ slide: String(t.slide), el: String(t.el) });
  }
  return out;
}

/** ops 가 비지 않았는가 — op 배열, 또는(sheet_apply) { sheet?, cells?, ops? } 묶음 */
function hasOps(ops) {
  if (Array.isArray(ops)) return ops.length > 0;
  return !!(ops && typeof ops === 'object' && ((Array.isArray(ops.cells) && ops.cells.length) || (Array.isArray(ops.ops) && ops.ops.length)));
}

/** XLSX: 칸 하나만 바꾸는 op — 이것만 든 제안은 칸 값으로 겹침을 판정한다 */
const XLSX_CELL_OPS = new Set(['set_cell', 'set_formula', 'clear_cell']);
/**
 * XLSX 제안의 대상 칸 'sheet!A1'(시트 이름이 없으면 '' = 활성 시트)과, 칸 주소로 판정할 수 없는 op 가 있는지(positional).
 * cells 의 style 은 서식이라 값 비교 대상은 아니지만 칸은 같은 칸이다.
 */
function xlsxTargets(ops) {
  const pack = Array.isArray(ops) ? { ops } : (ops || {});
  const sheetOf = (x) => String(x?.sheet || pack.sheet || '');
  const refs = []; let positional = false;
  for (const c of Array.isArray(pack.cells) ? pack.cells : []) if (c?.cell) refs.push(`${sheetOf(c)}!${String(c.cell).toUpperCase().replace(/\$/g, '')}`);
  for (const o of Array.isArray(pack.ops) ? pack.ops : []) {
    if (XLSX_CELL_OPS.has(o?.op) && o.address) refs.push(`${sheetOf(o)}!${String(o.address).toUpperCase().replace(/\$/g, '')}`);
    else positional = true;
  }
  return { refs: [...new Set(refs)], positional };
}

/** 'B12' → { col: 2, row: 12 } (1부터) */
function a1(ref) {
  const m = /^([A-Z]+)(\d+)$/.exec(ref);
  if (!m) return null;
  let col = 0;
  for (const ch of m[1]) col = col * 26 + (ch.charCodeAt(0) - 64);
  return { col, row: Number(m[2]) };
}
const colName = (n) => { let s = ''; while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; };

/** 단계의 ops 가 DOCX 위치(문단 번호)에 기대는가 — accept/reject_changes 를 작성자로 고른 것만 위치와 무관하다 */
function docxPositional(step) {
  if (!step.ops?.length) return false;
  return step.ops.some((o) => !((o.op === 'accept_changes' || o.op === 'reject_changes') && o.author && o.ids == null && o.blockIndex == null && o.blockRange == null));
}

export class OfficeStore {
  /**
   * @param {{dir:string, mcp?:GenofficeMcp, authorLabel?:(by:string,pid:number)=>string}} o
   *  dir = 문서 저장 폴더(GenOffice 는 이 폴더 밖을 읽고 쓰지 못한다)
   */
  // runtimes = { docx, pptx, xlsx } → 종류마다 따로 띄운 GenOffice(2026-12-01 — 한 프로세스에 함께 두면 무거운 docx 읽기 8초 동안
  // 9ms 짜리 pptx 읽기가 7.4초 기다렸다(실측). 종류마다 따로면 12ms). 없는 종류(pdf·md·html)와 도구 목록·guide 는 공용 mcp
  constructor({ dir, mcp = null, runtimes = null, authorLabel = null }) {
    this.dir = path.resolve(dir);
    this.mcp = mcp || new GenofficeMcp({ cwd: this.dir, roots: [this.dir], home: path.join(this.dir, '.genoffice') });
    this.runtimes = runtimes || {};
    this.authorLabel = authorLabel || ((by, pid) => `${by || 'AI'} · 제안 #${pid}`);
    this.queues = new Map();
  }

  /** 그 종류의 GenOffice(따로 띄운 것이 있으면 그것, 없으면 공용) */
  _mcp(kind) { return this.runtimes[kind] || this.mcp; }

  async close() { await Promise.allSettled([this.mcp.close(), ...Object.values(this.runtimes).map((m) => m.close())]); }

  /** 문서마다 차례대로(우리 service._tx 와 같은 뜻) */
  _tx(id, fn) {
    const prev = this.queues.get(id) || Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    this.queues.set(id, run.catch(() => {}));
    return run;
  }

  _docDir(id) {
    if (!/^o[0-9a-f]{12}$/.test(String(id))) throw new OfficeError('BAD_ID', `문서 ID 가 아닙니다: ${id}`, 404);
    return path.join(this.dir, id);
  }
  _work(meta) { return path.join(this._docDir(meta.id), `work${OFFICE_KINDS[meta.kind].ext}`); }
  _snap(meta, v) { return path.join(this._docDir(meta.id), 'snap', `v${v}${OFFICE_KINDS[meta.kind].ext}`); }
  _preview(meta, pid) { return path.join(this._docDir(meta.id), 'preview', `p${pid}${OFFICE_KINDS[meta.kind].ext}`); }

  async _load(id) {
    const file = path.join(this._docDir(id), 'meta.json');
    if (!existsSync(file)) throw new OfficeError('NOT_FOUND', `문서가 없습니다: ${id}`, 404);
    return JSON.parse(await fs.readFile(file, 'utf8'));
  }

  async _save(meta) {
    meta.updatedAt = nowIso();
    const file = path.join(this._docDir(meta.id), 'meta.json');
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(meta, null, 1));
    await fs.rename(tmp, file);
  }

  /** GenOffice 결과의 서버 경로를 문서 이름으로 — AI·화면에 서버 폴더를 내보이지 않는다 */
  _scrub(meta, value) {
    // GenOffice 는 경로를 실제 경로로 풀어 돌려준다(Windows 는 드라이브 글자 대소문자가 달라질 수 있음 — 'c:\…' → 'C:\…')
    const pat = (p) => new RegExp(p.split(/[\\/]+/).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\\\/]+'), process.platform === 'win32' ? 'gi' : 'g');
    const workRe = pat(this._work(meta)); const docRe = pat(this._docDir(meta.id) + path.sep); const rootRe = pat(this.dir);
    const name = `${meta.title || meta.id}${OFFICE_KINDS[meta.kind].ext}`;
    const walk = (v) => {
      if (typeof v === 'string') return v.replace(workRe, name).replace(docRe, '').replace(rootRe, '');
      if (Array.isArray(v)) return v.map(walk);
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
      return v;
    };
    return walk(value);
  }

  /** 작업 파일을 바꾸기 직전 사본 + 판 올림 + 단계 기록 */
  async _mutate(meta, step, fn) {
    const before = meta.version;
    await fs.mkdir(path.dirname(this._snap(meta, before)), { recursive: true });
    await fs.copyFile(this._work(meta), this._snap(meta, before));
    try { await fn(); }
    catch (e) { await fs.copyFile(this._snap(meta, before), this._work(meta)); throw e; }
    meta.version = before + 1;
    meta.steps.push({ v: meta.version, at: nowIso(), snap: path.basename(this._snap(meta, before)), ...step });
  }

  /** ops = op 배열, 또는(sheet_apply) { sheet?, cells?, ops? } 묶음 — 묶음이면 그 칸들을 그대로 도구 인자로 */
  async _apply(meta, file, ops, extra = {}) {
    const payload = Array.isArray(ops) ? { ops } : { ...(ops || {}) };
    const tool = OFFICE_KINDS[meta.kind].apply;
    if (extra.dry_run && meta.kind === 'xlsx' && Array.isArray(payload.cells) && payload.cells.length) {
      // GenOffice sheet_apply 의 cells 꼴은 dry_run 을 무시하고 파일을 실제로 쓴다(2026-11-30 실측 — ops 꼴은 지킴).
      // 검사는 버릴 사본(out)에 써 보는 것으로 한다. 원본·작업 파일은 그대로다.
      const { dry_run: _d, ...rest } = extra;
      const tmp = path.join(this._docDir(meta.id), 'tmp', `dry-${crypto.randomBytes(6).toString('hex')}.xlsx`);
      await fs.mkdir(path.dirname(tmp), { recursive: true });
      try {
        const r = await this._mcp(meta.kind).call(tool, { file, ...payload, ...rest, out: tmp, force: true });
        const n = payload.cells.length;
        return { ...r, summary: `dry run: ${n} cell(s) validated, nothing written`, output_path: undefined, detail: { ...(r.detail || {}), plan: [`${n} cell change(s)`] } };
      } finally { await fs.rm(tmp, { force: true }); }
    }
    return this._mcp(meta.kind).call(tool, { file, ...payload, ...extra });
  }

  async _revisions(meta, file = this._work(meta)) {
    if (meta.kind !== 'docx') return [];
    const env = await this._mcp('docx').call('docs_read', { file, revisions: true, range: '0-0' }).catch(async (e) => {
      // 빈 문서 등 range 가 없으면 전체
      if (e instanceof GenofficeError && e.code === 'out_of_range') return this._mcp('docx').call('docs_read', { file, revisions: true });
      throw e;
    });
    return env.detail?.revisions || [];
  }

  _public(meta) {
    const m = clone(meta);
    delete m.steps;
    return m;
  }

  // ---------------------------------------------------------------- 문서

  async create({ name, bytes, title, by = '사용자' }) {
    const kind = officeKindOf(name);
    if (!kind) throw new OfficeError('KIND', `지원하지 않는 파일입니다(${Object.values(OFFICE_KINDS).map((k) => k.ext).join('·')}): ${name}`);
    const id = `o${crypto.randomBytes(6).toString('hex')}`;
    const meta = {
      id, kind, name: path.basename(name), title: title || path.basename(name, path.extname(name)),
      version: 1, createdAt: nowIso(), by, nextPid: 1, proposals: [], memos: [], steps: [{ v: 1, at: nowIso(), kind: 'create', by }],
    };
    await fs.mkdir(this._docDir(id), { recursive: true });
    await fs.writeFile(this._work(meta), bytes);
    try {
      const info = await this._mcp(kind).call('info', { file: this._work(meta) });
      meta.summary = info.summary;
    } catch (e) {
      await fs.rm(this._docDir(id), { recursive: true, force: true });
      throw new OfficeError('OPEN', `GenOffice 가 파일을 열지 못했습니다: ${e.message}`, 422, e.envelope);
    }
    await this._save(meta);
    return this._public(meta);
  }

  async get(id) { return this._public(await this._load(id)); }

  /** 모든 문서 meta(동기 — 폴더 지우기 검사처럼 동기 셈이 필요한 곳. 깨진 폴더는 건너뜀) */
  peekAll() {
    if (!existsSync(this.dir)) return [];
    const out = [];
    for (const e of readdirSync(this.dir, { withFileTypes: true })) {
      if (!e.isDirectory() || !/^o[0-9a-f]{12}$/.test(e.name)) continue;
      const m = this.peekMeta(e.name);
      if (m) out.push(m);
    }
    return out;
  }

  /** 동기로 meta 읽기(대화 모듈처럼 동기 조회가 필요한 곳 — 없거나 깨졌으면 null) */
  peekMeta(id) {
    try {
      const file = path.join(this._docDir(id), 'meta.json');
      return this._public(JSON.parse(readFileSync(file, 'utf8')));
    } catch { return null; }
  }
  async filePath(id) { return this._work(await this._load(id)); }

  /** 편집기가 문서 옆에 두는 그림 폴더(Markdown·HTML 의 assets/) — 판과 따로 하나만 둔다. 없는 종류는 null */
  async assetsDir(id) {
    const meta = await this._load(id);
    return OFFICE_KINDS[meta.kind]?.assets ? path.join(this._docDir(id), 'assets') : null;
  }

  /** 편집기 세션의 assets/ 를 저장소로 그대로 옮겨 둔다(지운 그림은 지운다). 파일·폴더 이름은 GenOffice 가 정한 안전한 이름만 받는다 */
  async syncAssets(id, fromDir) {
    return this._tx(id, async () => {
      const meta = await this._load(id);
      if (!OFFICE_KINDS[meta.kind]?.assets) return { files: 0 };
      const to = path.join(this._docDir(id), 'assets');
      const tmp = path.join(this._docDir(id), 'tmp', `assets-${crypto.randomBytes(6).toString('hex')}`);
      let files = 0;
      const copy = async (src, dst) => {
        await fs.mkdir(dst, { recursive: true });
        for (const e of await fs.readdir(src, { withFileTypes: true })) {
          if (e.isSymbolicLink() || /[\\/]/.test(e.name) || e.name === '..' || e.name === '.') continue;
          if (e.isDirectory()) await copy(path.join(src, e.name), path.join(dst, e.name));
          else if (e.isFile()) { await fs.copyFile(path.join(src, e.name), path.join(dst, e.name)); files++; }
        }
      };
      if (existsSync(fromDir)) await copy(fromDir, tmp);
      await fs.rm(to, { recursive: true, force: true });
      if (existsSync(tmp)) await fs.rename(tmp, to);
      return { files };
    });
  }

  /** 저장 폴더의 문서 전부(meta 요약) — 문서함 목록용 */
  async list() {
    if (!existsSync(this.dir)) return [];
    const out = [];
    for (const e of await fs.readdir(this.dir, { withFileTypes: true })) {
      if (!e.isDirectory() || !/^o[0-9a-f]{12}$/.test(e.name)) continue;
      try { out.push(this._public(await this._load(e.name))); } catch { /* 깨진 폴더는 건너뜀 */ }
    }
    return out.sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)));
  }

  /** 문서 meta 를 차례 안에서 고친다(요청·소유자 등 바깥 층의 기록용 — 파일은 건드리지 않음). fn(meta) 의 반환값을 돌려준다 */
  update(id, fn) {
    return this._tx(id, async () => {
      const meta = await this._load(id);
      const out = await fn(meta);
      await this._save(meta);
      return out === undefined ? this._public(meta) : out;
    });
  }

  /** 문서 지우기(폴더째) */
  remove(id) {
    return this._tx(id, async () => { await this._load(id); await fs.rm(this._docDir(id), { recursive: true, force: true }); });
  }

  /** 읽기 도구(GenOffice 그대로) — file 은 이 문서의 작업 파일 */
  async read(id, tool, args = {}) {
    const meta = await this._load(id);
    if (!OFFICE_KINDS[meta.kind].read.includes(tool)) throw new OfficeError('TOOL', `${meta.kind} 문서에는 ${tool} 를 쓸 수 없습니다(${OFFICE_KINDS[meta.kind].read.join(', ')})`);
    const env = await this._mcp(meta.kind).call(tool, { ...args, file: this._work(meta) });
    return this._scrub(meta, env);
  }

  // ---------------------------------------------------------------- 제안

  /** dry_run — GenOffice 검사만(아무것도 쓰지 않음) */
  async dryRun(id, tool, ops) {
    const meta = await this._load(id);
    if (tool !== OFFICE_KINDS[meta.kind].apply) throw new OfficeError('TOOL', `${meta.kind} 문서의 편집 도구는 ${OFFICE_KINDS[meta.kind].apply || '(없음 — 읽기만)'} 입니다(받음: ${tool})`);
    return this._scrub(meta, await this._apply(meta, this._work(meta), ops, { dry_run: true }));
  }

  /**
   * AI 의 GenOffice ops 를 제안으로. 잘못된 op 는 GenOffice 의 안내 오류(GenofficeError — index·이유·suggestion)를 그대로 던진다
   * @param {{tool:string, ops:any[], reason?:string, by?:string, rid?:number|null}} o
   */
  propose(id, { tool, ops, reason = '', by = 'AI', rid = null }) {
    return this._tx(id, async () => {
      const meta = await this._load(id);
      const kind = OFFICE_KINDS[meta.kind];
      if (!kind.apply) throw new OfficeError('READ_ONLY', `${meta.kind} 문서는 읽기만 됩니다(GenOffice 헤드리스에 PDF 편집 도구가 없음)`);
      if (tool !== kind.apply) throw new OfficeError('TOOL', `${meta.kind} 문서의 편집 도구는 ${kind.apply} 입니다(받음: ${tool})`);
      const sheetPack = !Array.isArray(ops) && ops && typeof ops === 'object' && ((Array.isArray(ops.cells) && ops.cells.length) || (Array.isArray(ops.ops) && ops.ops.length));
      if (!sheetPack && (!Array.isArray(ops) || !ops.length)) throw new OfficeError('EMPTY', 'ops 가 비었습니다');
      const work = this._work(meta);
      // GenOffice 그대로 먼저 검사(원자적 — 하나라도 틀리면 아무것도 바뀌지 않음)
      const dry = await this._apply(meta, work, ops, { dry_run: true });
      const pid = meta.nextPid++;
      const p = {
        pid, rid, by, at: nowIso(), tool, ops: clone(ops), reason: String(reason || ''), status: 'pending',
        baseVersion: meta.version, plan: dry.detail?.plan || null, log: [{ at: nowIso(), by, action: 'propose' }],
      };
      let held = kind.mode === 'held';
      if (kind.mode === 'tracked') {
        p.mode = 'tracked'; p.author = this.authorLabel(by, pid);
        await this._mutate(meta, { kind: 'propose', pid, tool, ops: clone(ops), track: true, author: p.author, by }, async () => {
          await this._apply(meta, work, ops, { track: true, author: p.author });
        });
        p.changes = (await this._revisions(meta)).filter((r) => r.author === p.author).map(({ type, text, blockIndex, kind: k }) => ({ type, kind: k, text, blockIndex }));
        if (!p.changes.length) {
          // 변경 추적으로 남지 않은 op(머리말·속성 등) — 문서를 되돌리고 붙잡은 제안으로
          await fs.copyFile(this._snap(meta, meta.version - 1), work);
          meta.steps.pop(); meta.version -= 1;
          held = true; delete p.author; delete p.changes;
        }
      }
      if (held) {
        p.mode = 'held';
        const preview = this._preview(meta, pid);
        await fs.mkdir(path.dirname(preview), { recursive: true });
        const out = await this._apply(meta, work, ops, { out: preview, force: true });
        p.preview = path.basename(preview);
        if (meta.kind === 'pptx') {
          const targets = pptxTargets(ops);
          const before = await this._elementTexts(work); const after = await this._elementTexts(preview);
          p.targets = targets.map((t) => ({ ...t, before: before.get(`${t.slide}/${t.el}`) ?? null }));
          p.changes = [
            ...targets.map((t) => ({ type: 'element', slide: t.slide, el: t.el, before: before.get(`${t.slide}/${t.el}`) ?? null, after: after.get(`${t.slide}/${t.el}`) ?? null })),
            ...(out.detail?.records || []).filter((r) => r.created?.length || /^add|duplicate|delete/i.test(r.op)).map((r) => ({ type: r.op, slide: r.slide, created: r.created || [] })),
          ];
        } else if (meta.kind === 'xlsx') {
          // 칸마다 '시트!칸 = 값/식', 통합 문서 op 는 이름(카드에 보일 글)
          const pack = Array.isArray(ops) ? { ops } : ops;
          const at = (c) => `${c.sheet || pack.sheet ? `${c.sheet || pack.sheet}!` : ''}${c.cell}`;
          const { refs, positional } = xlsxTargets(ops);
          const before = await this._cellValues(work, refs);
          p.targets = refs.map((ref) => ({ ref, before: before.get(ref) ?? null }));
          p.positional = positional;
          // GenOffice 요약('wrote n cells to <사본>')은 사본 파일 이름이라 싣지 않는다 — 칸·op 줄이 없을 때만 dry-run 계획
          p.changes = [
            ...(pack.cells || []).slice(0, 50).map((c) => ({ type: 'cell', text: `${at(c)} = ${c.formula != null ? c.formula : c.value ?? ''}${c.style ? ' (서식)' : ''}` })),
            ...(pack.ops || []).slice(0, 30).map((o) => ({ type: 'op', text: [o?.op, o?.sheet && `${o.sheet}!`, o?.address || o?.range || o?.start || o?.target || ''].filter(Boolean).join(' ').replace('! ', '!') })),
          ];
          if (!p.changes.length) p.changes.push({ type: 'summary', text: (dry.detail?.plan || []).join(', ') || 'workbook change' });
        } else {
          // DOCX 인데 변경 추적으로 남지 않는 op — 사본만(빨간 줄 비교 `docs compare` 는 CLI 에만 있고 MCP 도구에는 없다)
          p.changes = [{ type: 'summary', text: this._scrub(meta, out.summary) }];
        }
      }
      meta.proposals.push(p);
      await this._save(meta);
      return clone(p);
    });
  }

  /** XLSX 칸 값 지도 'sheet!A1' → '값|식' — 시트마다 대상 칸을 감싸는 범위를 한 번 읽는다(sheet_read) */
  async _cellValues(file, refs) {
    const map = new Map();
    const bySheet = new Map();
    for (const ref of refs) {
      const i = ref.lastIndexOf('!'); const sheet = ref.slice(0, i); const pos = a1(ref.slice(i + 1));
      if (!pos) continue;
      if (!bySheet.has(sheet)) bySheet.set(sheet, []);
      bySheet.get(sheet).push({ ref, ...pos });
    }
    for (const [sheet, cells] of bySheet) {
      const c0 = Math.min(...cells.map((c) => c.col)); const c1 = Math.max(...cells.map((c) => c.col));
      const r0 = Math.min(...cells.map((c) => c.row)); const r1 = Math.max(...cells.map((c) => c.row));
      const env = await this._mcp('xlsx').call('sheet_read', { file, ...(sheet ? { sheet } : {}), range: `${colName(c0)}${r0}:${colName(c1)}${r1}` });
      const rows = env.detail?.rows || []; const formulas = env.detail?.formulas || {};
      for (const c of cells) {
        const local = `${colName(c.col)}${c.row}`;
        const v = rows[c.row - r0]?.[c.col - c0];
        map.set(c.ref, JSON.stringify([v ?? null, formulas[local] ?? null]));
      }
    }
    return map;
  }

  /** PPTX 요소 글 지도 'slide/el' → text (s_n 과 차례 둘 다 열쇠로) */
  async _elementTexts(file) {
    const env = await this._mcp('pptx').call('slides_read', { file, full: true });
    const map = new Map();
    for (const page of env.detail?.pages || []) {
      for (const el of page.elements || []) {
        const text = el.text ?? (el.paragraphs ? JSON.stringify(el.paragraphs) : null);
        map.set(`${page.id}/${el.id}`, text); map.set(`${page.index}/${el.id}`, text);
      }
    }
    return map;
  }

  _prop(meta, pid) {
    const p = meta.proposals.find((x) => x.pid === Number(pid));
    if (!p) throw new OfficeError('NOT_FOUND', `제안 #${pid} 이 없습니다`, 404);
    return p;
  }

  apply(id, pid, by = '사용자') {
    return this._tx(id, async () => {
      const meta = await this._load(id); const p = this._prop(meta, pid);
      if (p.status !== 'pending') throw new OfficeError('STATE', `대기 중인 제안만 반영합니다(지금: ${p.status})`, 409);
      const work = this._work(meta);
      if (p.mode === 'tracked') {
        const mine = (await this._revisions(meta)).filter((r) => r.author === p.author);
        if (!mine.length) throw new OfficeError('GONE', `제안 #${p.pid} 의 변경 추적이 문서에 없습니다(편집기에서 이미 처리됨)`, 409);
        const ops = [{ op: 'accept_changes', author: p.author }];
        await this._mutate(meta, { kind: 'apply', pid: p.pid, tool: p.tool, ops, by }, () => this._apply(meta, work, ops));
      } else {
        if (meta.version !== p.baseVersion && meta.kind === 'pptx') {
          // 같은 요소가 그새 바뀌었으면 STALE — 고정 ID 라 대상이 밀리지는 않는다
          const now = await this._elementTexts(work);
          const moved = (p.targets || []).filter((t) => (now.get(`${t.slide}/${t.el}`) ?? null) !== t.before);
          if (moved.length) throw new OfficeError('STALE', `제안 #${p.pid} 을 만든 뒤 같은 요소가 바뀌었습니다: ${moved.map((t) => `${t.slide}/${t.el}`).join(', ')}`, 409, { moved });
        }
        if (meta.version !== p.baseVersion && meta.kind === 'xlsx') {
          if (p.positional) throw new OfficeError('STALE', `제안 #${p.pid} 을 만든 뒤 통합 문서가 바뀌었습니다(범위·행열·서식 op 는 칸이 밀렸을 수 있음) — AI 에게 다시 맡기세요`, 409);
          const now = await this._cellValues(work, (p.targets || []).map((t) => t.ref));
          const moved = (p.targets || []).filter((t) => (now.get(t.ref) ?? null) !== t.before);
          if (moved.length) throw new OfficeError('STALE', `제안 #${p.pid} 을 만든 뒤 같은 칸이 바뀌었습니다: ${moved.map((t) => t.ref.replace(/^!/, '')).join(', ')}`, 409, { moved });
        }
        if (meta.version !== p.baseVersion && meta.kind === 'docx') {
          throw new OfficeError('STALE', `제안 #${p.pid} 을 만든 뒤 문서가 바뀌었습니다(위치 기준 op) — AI 에게 다시 맡기세요`, 409);
        }
        await this._apply(meta, work, p.ops, { dry_run: true });
        await this._mutate(meta, { kind: 'apply', pid: p.pid, tool: p.tool, ops: clone(p.ops), by }, () => this._apply(meta, work, p.ops));
      }
      p.status = 'applied'; p.appliedVersion = meta.version; p.appliedAt = nowIso();
      p.log.push({ at: nowIso(), by, action: 'apply' });
      await this._dropPreview(meta, p);
      await this._save(meta);
      return clone(p);
    });
  }

  reject(id, pid, by = '사용자') {
    return this._tx(id, async () => {
      const meta = await this._load(id); const p = this._prop(meta, pid);
      if (p.status !== 'pending') throw new OfficeError('STATE', `대기 중인 제안만 거절합니다(지금: ${p.status})`, 409);
      if (p.mode === 'tracked') {
        const mine = (await this._revisions(meta)).filter((r) => r.author === p.author);
        if (mine.length) {
          const ops = [{ op: 'reject_changes', author: p.author }];
          await this._mutate(meta, { kind: 'reject', pid: p.pid, tool: p.tool, ops, by }, () => this._apply(meta, this._work(meta), ops));
        }
      }
      p.status = 'rejected'; p.log.push({ at: nowIso(), by, action: 'reject' });
      await this._dropPreview(meta, p);
      await this._save(meta);
      return clone(p);
    });
  }

  async _dropPreview(meta, p) {
    if (p.preview) await fs.rm(path.join(this._docDir(meta.id), 'preview', p.preview), { force: true });
    delete p.preview;
  }

  undo(id, pid, by = '사용자') {
    return this._tx(id, async () => {
      const meta = await this._load(id); const p = this._prop(meta, pid);
      if (p.status !== 'applied') throw new OfficeError('STATE', `반영된 제안만 되돌립니다(지금: ${p.status})`, 409);
      const at = meta.steps.findIndex((s) => s.kind === 'apply' && s.pid === p.pid);
      if (at < 0) throw new OfficeError('STATE', `제안 #${p.pid} 의 반영 기록이 없습니다`, 409);
      // 반영 뒤에 들어왔다가 거절된 변경 추적 제안(propose + reject 가 둘 다 뒤에 있음)은 문서에 남긴 것이 없다 — 다시 적용하지 않는다
      const after = meta.steps.slice(at + 1);
      const proposedAfter = new Set(after.filter((s) => s.kind === 'propose').map((s) => s.pid));
      const cancelled = new Set(meta.proposals.filter((x) => x.status === 'rejected' && x.mode === 'tracked' && proposedAfter.has(x.pid)).map((x) => x.pid));
      const later = after.filter((s) => !(cancelled.has(s.pid) && (s.kind === 'propose' || s.kind === 'reject')));
      const barrier = later.find((s) => s.kind === 'save' || s.kind === 'undo' || s.kind === 'create');
      if (barrier) throw new OfficeError('STALE', `반영 뒤 ${barrier.kind === 'save' ? '편집기에서 파일을 저장해' : '다른 되돌리기가 있어'} 되돌릴 수 없습니다`, 409);
      if (meta.kind === 'docx') {
        const pos = later.find(docxPositional);
        if (pos) throw new OfficeError('STALE', `반영 뒤 문단 위치를 기준으로 한 단계(${pos.kind}${pos.pid ? ` #${pos.pid}` : ''})가 있어 되돌릴 수 없습니다 — 그것을 먼저 되돌리거나 거절하세요`, 409);
      } else if (meta.kind === 'xlsx') {
        const me = xlsxTargets(p.ops); const mine = new Set(me.refs);
        const withOps = later.filter((s) => hasOps(s.ops));
        const pos = withOps.find((s) => xlsxTargets(s.ops).positional);
        if (pos || (me.positional && withOps.length)) {
          const s0 = pos || withOps[0];
          throw new OfficeError('STALE', `반영 뒤 ${pos ? '범위·행열·서식 op 가 든' : '다른'} 단계(${s0.kind}${s0.pid ? ` #${s0.pid}` : ''})가 있어 되돌릴 수 없습니다 — 그것을 먼저 되돌리세요`, 409);
        }
        const clash = withOps.find((s) => xlsxTargets(s.ops).refs.some((r) => mine.has(r)));
        if (clash) throw new OfficeError('STALE', `반영 뒤 같은 칸을 고친 단계(${clash.kind}${clash.pid ? ` #${clash.pid}` : ''})가 있어 되돌릴 수 없습니다`, 409);
      } else {
        const mine = new Set(pptxTargets(p.ops).map((t) => `${t.slide}/${t.el}`));
        const clash = later.find((s) => pptxTargets(s.ops).some((t) => mine.has(`${t.slide}/${t.el}`)));
        if (clash) throw new OfficeError('STALE', `반영 뒤 같은 요소를 고친 단계(${clash.kind}${clash.pid ? ` #${clash.pid}` : ''})가 있어 되돌릴 수 없습니다`, 409);
      }
      const work = this._work(meta);
      const tmp = path.join(this._docDir(meta.id), 'tmp', `undo${OFFICE_KINDS[meta.kind].ext}`);
      await fs.mkdir(path.dirname(tmp), { recursive: true });
      await fs.copyFile(path.join(this._docDir(meta.id), 'snap', meta.steps[at].snap), tmp);
      try {
        if (p.mode === 'tracked') await this._apply(meta, tmp, [{ op: 'reject_changes', author: p.author }]);
        for (const s of later) {
          if (!hasOps(s.ops)) continue;
          await this._apply(meta, tmp, s.ops, s.track ? { track: true, author: s.author } : {});
        }
      } catch (e) {
        await fs.rm(tmp, { force: true });
        throw new OfficeError('STALE', `뒤 단계를 다시 적용하지 못해 되돌리지 않았습니다: ${e.message}`, 409, e.envelope);
      }
      await this._mutate(meta, { kind: 'undo', pid: p.pid, by }, () => fs.copyFile(tmp, work));
      await fs.rm(tmp, { force: true });
      p.status = 'undone'; p.log.push({ at: nowIso(), by, action: 'undo' });
      await this._save(meta);
      return clone(p);
    });
  }

  /**
   * 메모 op 만 든 묶음을 바로 적용(제안이 아님 — HWPX 의 AI 메모처럼). DOCX add_comment·reply_comment·resolve_comment, PPTX addComment.
   * 그 밖의 op 가 섞여 있으면 거절(호출하는 쪽이 commentOnly 로 먼저 가린다)
   */
  applyComments(id, { tool, ops, by = 'AI' }) {
    return this._tx(id, async () => {
      const meta = await this._load(id);
      if (tool !== OFFICE_KINDS[meta.kind].apply || !commentOnly(meta.kind, ops)) throw new OfficeError('NOT_COMMENTS', '메모 op 만 바로 적용합니다');
      await this._apply(meta, this._work(meta), ops, { dry_run: true });
      await this._mutate(meta, { kind: 'memo', tool, ops: clone(ops), by }, () => this._apply(meta, this._work(meta), ops));
      for (const o of ops) meta.memos.push({ mid: meta.memos.length + 1, at: nowIso(), by, where: o.blockIndex != null ? { blockIndex: o.blockIndex } : o.target || {}, comment: String(o.comment || o.text || '') });
      await this._save(meta);
      return { version: meta.version, memos: ops.length };
    });
  }

  // ---------------------------------------------------------------- 메모·편집기 저장

  /**
   * 메모 = Word 메모(add_comment) · PowerPoint 쪽 메모(addComment). 제안이 아니라 바로 남긴다(우리 메모와 같음)
   * @param {{at:object, comment:string, by?:string}} o  docx at = {blockIndex, text?, occurrence?} · pptx at = {slide}
   */
  memo(id, { at = {}, comment, by = '사용자' }) {
    return this._tx(id, async () => {
      const meta = await this._load(id);
      if (!String(comment || '').trim()) throw new OfficeError('EMPTY', '메모 글이 없습니다');
      let ops;
      if (meta.kind === 'docx') ops = [{ op: 'add_comment', blockIndex: Number(at.blockIndex ?? 0), ...(at.text ? { text: at.text } : {}), ...(at.occurrence != null ? { occurrence: at.occurrence } : {}), comment: String(comment), author: by }];
      else if (meta.kind === 'pptx') ops = [{ op: 'addComment', target: { slide: at.slide ?? 0 }, text: String(comment), author: by }];
      else throw new OfficeError('READ_ONLY', 'PDF 메모는 아직 없습니다(GenOffice 헤드리스에 PDF 주석 도구가 없음)');
      await this._mutate(meta, { kind: 'memo', tool: OFFICE_KINDS[meta.kind].apply, ops, by }, () => this._apply(meta, this._work(meta), ops));
      const m = { mid: meta.memos.length + 1, at: nowIso(), by, where: at, comment: String(comment) };
      meta.memos.push(m);
      await this._save(meta);
      return m;
    });
  }

  /**
   * 사람이 편집기에서 저장한 파일로 바꾼다(GenOffice 편집기 → 서버). 변경 추적 제안이 그새 편집기에서 처리됐으면 'settled'
   */
  /**
   * 편집기 저장 = 파일 통째 바꿈. baseVersion 을 주면(편집기가 연 판) 그새 다른 곳(반영·되돌리기·다른 사람 저장)에서 판이 올랐을 때
   * 덮어쓰지 않고 CONFLICT(409) — 남이 반영한 고침을 옛 화면의 저장이 지우지 않게(2026-11-30).
   */
  replaceFile(id, bytes, by = '사용자', { baseVersion } = {}) {
    return this._tx(id, async () => {
      const meta = await this._load(id);
      if (baseVersion != null && Number(baseVersion) !== meta.version) {
        throw new OfficeError('CONFLICT', `다른 곳에서 문서가 바뀌어(판 ${baseVersion} → ${meta.version}) 저장하지 않았습니다 — 편집기의 고침은 그대로 있습니다`, 409, { version: meta.version, baseVersion: Number(baseVersion) });
      }
      await this._mutate(meta, { kind: 'save', by }, () => fs.writeFile(this._work(meta), bytes));
      if (meta.kind === 'docx') {
        const authors = new Set((await this._revisions(meta)).map((r) => r.author));
        for (const p of meta.proposals) {
          if (p.status === 'pending' && p.mode === 'tracked' && !authors.has(p.author)) {
            p.status = 'settled'; p.log.push({ at: nowIso(), by, action: 'settled', detail: '편집기에서 변경 추적을 처리함' });
          }
        }
      }
      await this._save(meta);
      return this._public(meta);
    });
  }
}
