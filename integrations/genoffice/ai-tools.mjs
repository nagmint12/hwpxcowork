// [hwpx-cowork] DOCX·PPTX·PDF 문서용 AI 도구 — GenOffice MCP 의 도구 정의(이름·설명·op 스키마)를 그대로 가져온다.
// 사용자 결정(2026-11-30): PDF·DOCX·PPT 를 고치는 MCP·프롬프트는 새로 만들지 않고 GenOffice 가 쓰는 방식을 그대로 쓴다.
// 바꾸는 것은 셋뿐이다.
//  1) 파일 경로 `file` 자리에 우리 문서 ID `doc`(GenOffice 는 경로, 우리는 문서함 ID — 서버 폴더를 AI 에 보이지 않는다)
//  2) 편집 도구(docs_apply·slides_apply)의 결과는 파일 쓰기 대신 '제안 하나'(사람이 반영·거절). 그래서 track·author·out·force 는 뺀다
//     (우리가 정한다 — docx 는 늘 변경 추적, 작성자 = 제안마다 하나). dry_run 은 그대로 검사만.
//  3) GenOffice 앱 탭과 관련된 문장(열린 탭이면 force) 은 우리에게 해당이 없어 뺀다.
// 다른 도구(create_*·convert·render·search·image·media·open·deck_*·sheet_*)는 싣지 않는다 — 새 문서 만들기·앱 창·클라우드(유료) 호출이라서.
import { OfficeError } from './office-store.mjs';
import { GenofficeError } from './runtime.mjs';

export const OFFICE_READ_TOOLS = ['docs_read', 'docs_check', 'slides_read', 'slides_audit', 'sheet_read', 'sheet_check', 'pdf_read', 'info', 'guide'];
export const OFFICE_EDIT_TOOLS = ['docs_apply', 'slides_apply', 'sheet_apply'];
const DROP = { docs_apply: ['track', 'author', 'out', 'force'], slides_apply: ['out', 'force'], sheet_apply: ['out', 'force'] };
// 'A file open in a GenOffice tab is refused without force (the editor would overwrite the edit on its next save).'
const GUI_SENTENCE = /\s*A file open in a GenOffice tab[^().]*(?:\([^)]*\))?[^.]*\./g;
const PROPOSAL_NOTE = ' In hwpx-cowork the whole batch becomes one proposal that a person applies or rejects (docx: Word tracked changes under the proposal\'s own author; pptx/xlsx: held and applied on approval); the file is not edited until then. dry_run validates only.';
const clone = (v) => JSON.parse(JSON.stringify(v));

const BY_KIND = {
  docx: ['docs_read', 'docs_check', 'docs_apply', 'info', 'guide'],
  pptx: ['slides_read', 'slides_audit', 'slides_apply', 'info', 'guide'],
  xlsx: ['sheet_read', 'sheet_check', 'sheet_apply', 'info', 'guide'],
  pdf: ['pdf_read', 'info'],
};

/**
 * GenOffice tools/list → 우리 도구 목록(같은 이름·설명·op 스키마)
 * @param {{kind?: 'docx'|'pptx'|'pdf'}} [o] kind 를 주면 그 문서 종류의 도구만(맡은 문서가 docx 면 slides_* 를 싣지 않는다)
 */
export async function officeToolset(store, { kind = null } = {}) {
  const tools = await store.mcp.listTools();
  const out = [];
  for (const t of tools) {
    const edit = OFFICE_EDIT_TOOLS.includes(t.name);
    if (!edit && !OFFICE_READ_TOOLS.includes(t.name)) continue;
    if (kind && !(BY_KIND[kind] || []).includes(t.name)) continue;
    const schema = clone(t.inputSchema || { type: 'object', properties: {} });
    const props = schema.properties || (schema.properties = {});
    const hadFile = 'file' in props;
    for (const k of ['file', ...(DROP[t.name] || [])]) delete props[k];
    let required = (schema.required || []).filter((k) => k in props);
    if (hadFile) {
      schema.properties = { doc: { type: 'string', description: 'hwpx-cowork document id (in place of a file path)' }, ...props };
      required = ['doc', ...required];
    }
    if (edit) schema.properties.reason = { type: 'string', description: 'one line shown on the proposal card' };
    schema.required = required;
    let description = String(t.description || '').replace(GUI_SENTENCE, '').trim();
    if (edit) description += PROPOSAL_NOTE;
    out.push({ name: t.name, description, inputSchema: schema, ...(t.annotations ? { annotations: t.annotations } : {}) });
  }
  return out;
}

/** GenOffice 서버 지침 중 편집 줄만 + 제안 한 줄 (새 문서·탭·클라우드 줄은 우리에게 해당 없음) */
export function officeInstructions(store) {
  const lines = String(store.mcp.instructions || '').split('\n').filter((l) => /^Editing:/.test(l.trim()) || /Edits to an existing deck/.test(l));
  const keep = lines.map((l) => l.replace(/^.*?(Edits to an existing deck[^.]*\.).*$/, '$1'));
  return [...keep, 'Each *_apply batch becomes one proposal in hwpx-cowork; a person applies or rejects it. Address documents by doc id.'].join('\n');
}

const text = (v) => ({ content: [{ type: 'text', text: JSON.stringify(v) }] });
const fail = (v) => ({ isError: true, content: [{ type: 'text', text: JSON.stringify(v) }] });

/**
 * AI 의 도구 호출 하나. 결과 꼴은 GenOffice 와 같다({status, command, summary, detail} 봉투, 오류는 isError + 안내 오류 그대로)
 * @param {import('./office-store.mjs').OfficeStore} store
 */
export async function callOfficeTool(store, name, args = {}, { by = 'AI', rid = null, guard = null } = {}) {
  try {
    if (name === 'guide') return await store.mcp.callRaw('guide', args);
    const { doc, reason, ...rest } = args || {};
    if (OFFICE_READ_TOOLS.includes(name)) return text(await store.read(doc, name, rest));
    if (!OFFICE_EDIT_TOOLS.includes(name)) return fail({ status: 'error', error: 'unknown_tool', message: `알 수 없는 도구: ${name}` });
    // sheet_apply 는 칸 목록(cells)·통합 문서 op(ops)·시트 이름(sheet)을 함께 받는다 — 묶어 넘긴다
    const payload = name === 'sheet_apply' ? Object.fromEntries(['sheet', 'cells', 'ops'].filter((k) => rest[k] !== undefined).map((k) => [k, rest[k]])) : rest.ops;
    if (rest.dry_run) return text(await store.dryRun(doc, name, payload));
    const p = await store.propose(doc, { tool: name, ops: payload, reason, by, rid, guard });
    return text({
      status: 'ok', command: name,
      summary: `proposal #${p.pid} (${p.mode}) waits for a person to apply or reject it`,
      detail: { proposal: { pid: p.pid, mode: p.mode, changes: p.changes, plan: p.plan } },
    });
  } catch (e) {
    if (e instanceof GenofficeError) {
      const doc = args?.doc; let env = e.envelope;
      try { if (doc) env = store._scrub(await store._load(doc), env); } catch { /* 문서 없음 */ }
      return fail(env);
    }
    if (e instanceof OfficeError) return fail({ status: 'error', error: e.code, message: e.message, ...(e.detail ? { detail: e.detail } : {}) });
    throw e;
  }
}
