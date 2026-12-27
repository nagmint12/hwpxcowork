// [hwpx-cowork] 2026-12-10 서식 점검의 서비스 몫(계획 docs/FORMAT_WORK_PLAN_2026-12-09.md §5.3 — 셈은 server/format-check.js, 사본은 server/page-estimate.js).
// Service.prototype 에 섞는다(server/mcp2/service.js 가 agentServiceMethods 에 더한다 — page-estimate 와 같은 길).
//  · _formatCheckCtx(id, { rid, steps, asked }): 지정된 기관 서식(역할 스타일 이름·용지 — skill 묶음의 agency/manifest.json)과 서버 PC 글꼴 이름, 이 요청의 지시 글이 이름을 적은 스타일(_askedStyles)
//  · _liftCheck(id, rid, res): 영수증의 pages.format_check → 맨 위(apply_check 다음) 한 줄 check(자세히는 read(view='check')), 요청에 딸린 저장이면 요청 카드용 요약(r.formatCheck)을 남긴다
//  · _formatCheckBounce(id, rid, est, summary): 이 요청의 제안을 모두 반영한 사본에 새로 생긴 넘침·글머리 겹침이 있으면 done(끝맺음)을 그 시도에서 한 번만 되돌려 준다
//    (사용자 결정 7 — 두 번째 done 은 끝낸다, 되돌린 뒤 모델이 멈추면 _completeBounced 가 그 요약으로 완료한다)
//  · formatCheckView(id, { rid }, user): read(view='check') 와 화면 [점검 보기]의 목록(반영 흉내는 고칠 수 있는 사람만)
//  · formatCheckHangul: [한/글 대조] — 관리자만, 사람마다 쿨다운
import fs from 'node:fs';
import path from 'node:path';
import { readZipSync } from '../engine/zip-sync.js';
import { SKILL_ARCHIVE_LIMITS } from './skill-archive.js';
import { agencySkillOn } from './agency-flag.js';
import { askedStyleNames, checkLine, checkList, CHECK_GROUPS, BLOCKING, skeletonFreeLooks, exampleRoleSections, exampleCellShare, exampleLeadLooks, exampleWideLooks, exampleWidthLooks } from './format-check.js';
import { fontDirs } from './figure-svg.js';
import { hangulCheckAvailable, hangulCompare } from './format-check-hangul.js';
import { docBytesSync, containerFromBytesSync } from '../engine/toc.js';
import { styleDefinitions } from '../engine/formatting.js';
import { standardStyleNames } from '../engine/page-layout.js';
import { HwpxDoc } from '../engine/doc.js';
import { Section } from '../engine/section.js';
import { ServiceError } from './service-error.js';
import { lookupDryRun, redoOpen, redoPlan } from './mcp2/dry-run-store.js';
import { trailBack } from './para-trail.js';
import { checkFixField } from './check-fix.js';   // [hwpx-cowork] 2026-12-22 확인된 고침을 patch·ops 꼴로

// 끝맺음 되돌림 글(사실·하는 법 — 금지문이 아니다)
// (2026-12-10 독립 검토: 이 요청의 제안을 반영하면 새로 생기는 항목만 싣는다 — 원래 있던 항목으로 범위 밖 편집을 이끌지 않게)
const bounceNote = (lines) => `요청을 아직 완료하지 않았습니다(저장은 됐다) — 이 요청의 제안을 모두 반영하면 서식 점검에 새 넘침·글머리 겹침이 생긴다:\n${lines.join('\n')}\n고칠 것은 edit 로 고친 뒤 done 을 다시 준다. 그대로 두는 것이 맞으면 같은 done 을 다시 주면(edit 의 done 만 또는 finish 의 summary) 완료된다(이 되돌림은 요청의 시도마다 한 번) — 남은 항목은 요약에 적는다.`;

// ── 서버 PC 글꼴 이름(그리기 항목) — 글꼴 파일의 name 표(가족 이름 1·전체 이름 4)만 읽는다. 처음 한 번 뒤에서 모으고 기억한다 ──
let fontNames = null; let fontNamesAt = 0;
const norm = (s) => String(s).toLowerCase().replace(/\s+/g, '');
function hncDirs() {
  const out = [];
  if (process.platform !== 'win32') return out;
  for (const pf of [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].filter(Boolean)) {
    const hnc = path.join(pf, 'HNC');
    let offices = []; try { offices = fs.readdirSync(hnc); } catch { continue; }
    for (const o of offices) { let subs = []; try { subs = fs.readdirSync(path.join(hnc, o)); } catch { continue; } for (const s of subs) out.push(path.join(hnc, o, s, 'Shared', 'TTF')); }
  }
  return out;
}
async function readFontNames(file, into) {
  let fh; try {
    fh = await fs.promises.open(file, 'r');
    const head = Buffer.alloc(12); await fh.read(head, 0, 12, 0);
    const offsets = head.toString('latin1', 0, 4) === 'ttcf' ? await (async () => {
      const n = Math.min(head.readUInt32BE(8), 16); const b = Buffer.alloc(4 * n); await fh.read(b, 0, b.length, 12);
      return Array.from({ length: n }, (_, i) => b.readUInt32BE(i * 4));
    })() : [0];
    for (const off of offsets) {
      const h = Buffer.alloc(12); await fh.read(h, 0, 12, off);
      const nt = Math.min(h.readUInt16BE(4), 64); const dir = Buffer.alloc(nt * 16); await fh.read(dir, 0, dir.length, off + 12);
      let name = null;
      for (let i = 0; i < nt; i++) if (dir.toString('latin1', i * 16, i * 16 + 4) === 'name') name = { off: dir.readUInt32BE(i * 16 + 8), len: Math.min(dir.readUInt32BE(i * 16 + 12), 262144) };
      if (!name) continue;
      const b = Buffer.alloc(name.len); await fh.read(b, 0, b.length, name.off);
      const count = b.readUInt16BE(2); const strOff = b.readUInt16BE(4);
      for (let i = 0; i < count; i++) {
        const r = 6 + i * 12; if (r + 12 > b.length) break;
        const platform = b.readUInt16BE(r); const encoding = b.readUInt16BE(r + 2); const nameId = b.readUInt16BE(r + 6); const len = b.readUInt16BE(r + 8); const o = strOff + b.readUInt16BE(r + 10);
        if (![1, 4].includes(nameId) || o + len > b.length) continue;
        let s = null;
        if (platform === 3 || platform === 0) { const u = Buffer.alloc(len); for (let k = 0; k + 1 < len; k += 2) { u[k] = b[o + k + 1]; u[k + 1] = b[o + k]; } s = u.toString('utf16le'); }
        else if (platform === 1 && encoding === 0) s = b.toString('latin1', o, o + len);
        if (s && s.replace(/\0/g, '').trim()) into.add(norm(s.replace(/\0/g, '')));
      }
    }
  } catch { /* 읽지 못한 글꼴 파일은 건너뛴다 */ } finally { await fh?.close().catch(() => {}); }
}
/** 서버 PC 글꼴 이름 Set(소문자·공백 없음) | null(모으는 중·끔). 첫 부름은 모으기를 시작만 하고 null — 그 응답에는 그리기 항목이 없다 */
export function serverFontNames(cfg) {
  if (cfg?.formatCheck?.fonts === false) return null;
  if (fontNames && fontNames !== 'loading' && Date.now() - fontNamesAt < 6 * 3600e3) return fontNames;
  if (fontNames === 'loading') return null;
  fontNames = 'loading';
  (async () => {
    const set = new Set(); const files = [];
    const walk = (dir, depth) => { let es; try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; } for (const e of es) { const f = path.join(dir, e.name); if (e.isDirectory()) { if (depth < 4) walk(f, depth + 1); } else if (/\.(ttf|otf|ttc)$/i.test(e.name)) files.push(f); } };
    for (const d of [...fontDirs(), ...hncDirs()]) walk(d, 0);
    for (let i = 0; i < files.length; i += 16) await Promise.all(files.slice(i, i + 16).map((f) => readFontNames(f, set)));
    fontNames = set; fontNamesAt = Date.now();
  })().catch(() => { fontNames = null; });
  return null;
}

/** 점검 보기에 싣는 확인된 고침(모두) → { check_fix } | {} */
const fixOf = (plan, o) => { try { const f = checkFixField(plan, { ...o, view: true }); return f ? { check_fix: f } : {}; } catch (e) { console.error('[서식 점검의 고침]', e?.stack || e); return {}; } };

// 지정된 기관 서식 묶음의 manifest(묶음 첨부 aid·크기로 기억)
const manifests = new Map();
// [한/글 대조] 사람마다 마지막으로 누른 때(쿨다운 — 동시에 하나는 server/format-check-hangul.js 가 지킨다)
const hangulLast = new Map();
// 이 요청의 대기 제안 번호(카드 요약이 언제 센 것인지 — 반영·거절·취소 뒤 낡았는지 가린다)
const pendingPids = (meta, rid) => (meta.proposals || []).filter((p) => p.rid === Number(rid) && p.status === 'pending').map((p) => p.pid).sort((a, b) => a - b);
const sameList = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]);
// 질문·검토 모드 대화 차례는 문서를 고치지 않는다 — 되돌리지 않는다
const readOnlyChat = (r) => ['ask', 'review'].includes(r?.chat?.mode);

// [hwpx-cowork] 2026-12-14 평가 뒤 고침(4-4) — 묶음 안 예시 n(1 = agency/example.hwpx, n = example-<n>.hwpx)을 한 번만 풀어 둔다. 없으면 null
function plainExDoc(zip, manifestName) {
  const dir = manifestName.slice(0, manifestName.length - 'manifest.json'.length);
  const docs = new Map();
  return (n) => {
    if (!docs.has(n)) {
      const file = zip.files.get(dir + (n === 1 ? 'example.hwpx' : 'example-' + n + '.hwpx'));
      docs.set(n, file ? new HwpxDoc(containerFromBytesSync(new Uint8Array(file))) : null);
    }
    return docs.get(n);
  };
}

// [hwpx-cowork] 2026-12-10 뼈대 줄 꼴(레인 K — server/format-check.js lineLookKey): skill 예시(agency/example.hwpx · example-<n>.hwpx)의 뼈대 범위에서
// 역할 스타일 밖인 글 문단의 꼴 — 뼈대가 그 줄을 그대로 옮기므로 쓴 문서의 같은 꼴 문단은 '역할 없음'으로 세지 않는다. 읽지 못하면 빈 모음(그 항목만 예전대로)
function freeLooksOf(zip, manifestName, exDoc = plainExDoc(zip, manifestName)) {
  const out = new Set();
  try {
    const m = JSON.parse(Buffer.from(zip.files.get(manifestName)).toString('utf8'));
    const roles = new Set((Array.isArray(m.styles) ? m.styles : []).map((s) => s?.name).filter((x) => typeof x === 'string' && x));
    const skel = (Array.isArray(m.skeletons) ? m.skeletons : []).filter((k) => k && typeof k.from === 'string');
    if (!roles.size || !skel.length) return out;
    for (const n of new Set(skel.map((k) => Number(k.example) || 1))) {
      const doc = exDoc(n); if (!doc) continue;
      for (const k of skeletonFreeLooks(doc, skel.filter((x) => (Number(x.example) || 1) === n), roles)) out.add(k);
    }
  } catch { /* 예시를 못 읽으면 모두 예전대로 센다 */ }
  return out;
}

// [hwpx-cowork] 2026-12-11 역할이 놓이는 구역(server/format-check.js exampleRoleSections — 예시 1 agency/example.hwpx). 읽지 못하면 null(그 항목만 빠진다)
function roleSectionsOf(zip, manifestName, m, exDoc = plainExDoc(zip, manifestName)) {
  try {
    const doc = exDoc(1);
    return doc ? exampleRoleSections(doc, m.styles) : null;
  } catch { return null; }
}

// [hwpx-cowork] 2026-12-12 예시 1 의 구역마다 글 가운데 표 칸 안 몫(cell_share)과 앞 공백이 내어쓰기보다 넓은 줄의 꼴(lead_hang 에서 뺄 것) —
// server/format-check.js exampleCellShare·exampleLeadLooks. 읽지 못하면 null(그 항목만 예전대로·빠진다)
function placementOf(zip, manifestName, exDoc = plainExDoc(zip, manifestName)) {
  try {
    const doc = exDoc(1);
    if (!doc) return { cells: null, leads: null, wides: null, widths: null };
    // [hwpx-cowork] 2026-12-20 widths = 예시의 '스타일과 장평·자간만 다른' 문단 꼴(style_override 에서 뺄 것 — server/format-check.js exampleWidthLooks)
    return { cells: exampleCellShare(doc), leads: exampleLeadLooks(doc), wides: exampleWideLooks(doc), widths: exampleWidthLooks(doc) };   // [hwpx-cowork] 2026-12-18 예시의 넘침 꼴
  } catch { return { cells: null, leads: null, wides: null, widths: null }; }
}

// [hwpx-cowork] 2026-12-19 첨부 문서의 넘침 꼴(2차 작성 평가 14 — 원 공고 HWPX 첨부의 법정 서식 표(글자처럼 취급, 높이 242 > 본문 240mm)를 insert_document 로
// 그대로 옮겼는데 '새 넘침'으로 막혔다. 한/글은 한 쪽에 그린다 — 지정 skill 예시와 같은 까닭으로, 첨부 문서에도 같은 넘침이면 그 문서대로 옮긴 것이다).
// 문서의 HWPX·HWP(올릴 때 바꿔 둔 HWPX) 첨부만, .skill 은 뺀다(위 예시 길). 열쇠 = 문서·첨부 번호·크기, 32개까지 기억
const attachmentWides = new Map();
const ATTACH_WIDE_MAX_BYTES = 64 << 20, ATTACH_WIDE_MAX_FILES = 12;
function attachmentWideLooks(service, id) {
  let meta; try { meta = service._metaView(id); } catch { return null; }
  const list = (meta?.attachments || []).filter((a) => /\.(hwpx|hwp)$/i.test(String(a?.name || '')) && !(Number(a?.size) > ATTACH_WIDE_MAX_BYTES)).slice(-ATTACH_WIDE_MAX_FILES);
  let out = null;
  for (const a of list) {
    const key = `${id}\u0000${a.aid}\u0000${a.size}`;
    let got = attachmentWides.get(key);
    if (got === undefined) {
      got = null;
      try {
        const src = typeof service.attach?.engineBytes === 'function' ? service.attach.engineBytes(id, a) : { bytes: service.attach.bytes(id, a) };
        const b = src?.bytes;
        if (b?.length > 4 && b[0] === 0x50 && b[1] === 0x4b) got = exampleWideLooks(new HwpxDoc(containerFromBytesSync(new Uint8Array(b))));   // HWPX(zip)만 — 바꾸지 못한 HWP 는 건너뛴다
      } catch { got = null; }
      attachmentWides.set(key, got); while (attachmentWides.size > 32) attachmentWides.delete(attachmentWides.keys().next().value);
    }
    if (got?.size) out = out ? new Set([...out, ...got]) : new Set(got);
  }
  return out;
}

export const formatCheckMethods = {
  /** 점검 맥락 { roles?, paper?, known?, skill?, fonts? } — 실패해도 던지지 않는다(그 항목만 빠진다) */
  // [hwpx-cowork] 2026-12-22 rid = 이 점검이 보는 요청, steps = dry_run 이 만들어 볼 ops, asked = dry_run 이 이미 찾은 이름(저장 때 상태 지문을 견줄 때 — page-estimate.js)
  async _formatCheckCtx(id, { rid = null, steps = null, asked = null } = {}) {
    const ctx = {};
    const fonts = serverFontNames(this.cfg); if (fonts?.size) ctx.fonts = fonts;
    const attWides = attachmentWideLooks(this, id); if (attWides) ctx.wideLooks = attWides;   // [hwpx-cowork] 2026-12-19 첨부 문서에도 있는 넘침
    if (!agencySkillOn()) return ctx;
    let aid = null; try { aid = this.chat?.assignedSkillAid?.(id) ?? null; } catch { aid = null; }
    const a = aid == null ? null : this._metaView(id)?.attachments?.find((x) => x.aid === String(aid));
    // 지정 직후에도 문서에 묶음을 붙이지 않고 같은 판으로 점검한다. 완성 문서의 첨부가 있으면 그 판을 우선한다.
    let assigned;
    if (!a) {
      try { assigned = this.chat?.assignedAgencyArchive?.(id); } catch { return ctx; }
      if (!assigned?.sha || !assigned.bytes) return ctx;
    }
    // [hwpx-cowork] 2026-12-14 평가 뒤 고침(4-4) — 열쇠 = 묶음 내용(sha). 같은 skill 을 쓰는 문서마다 묶음을 다시 풀지 않게. sha 를 모르는 예전 첨부만 문서·첨부 번호로
    const key = a ? (a.skillRef?.sha ? `sha\u0000${a.skillRef.sha}` : `${id}\u0000${a.aid}\u0000${a.size}`) : `sha\u0000${assigned.sha}`;
    let got = manifests.get(key);
    if (got === undefined) {
      got = null;
      try {
        const zip = readZipSync(a ? this.attach.bytes(id, a) : assigned.bytes, SKILL_ARCHIVE_LIMITS);
        const name = [...zip.files.keys()].find((n) => /(^|\/)agency\/manifest\.json$/.test(n));
        // [hwpx-cowork] 2026-12-14 평가 뒤 고침(4-4) — 예시 HWPX 를 넷이 저마다 다시 풀던 것을 한 번만(읽기만 하는 셈들이라 함께 쓴다)
        if (name) {
          const m = JSON.parse(Buffer.from(zip.files.get(name)).toString('utf8')); const exDoc = plainExDoc(zip, name); got = { m, free: freeLooksOf(zip, name, exDoc), sections: roleSectionsOf(zip, name, m, exDoc), ...placementOf(zip, name, exDoc) };
          // [hwpx-cowork] 2026-12-19 예시 1 의 바이트 — 좁은 칸 줄 바뀜·배경 그림 칸을 셀 때 예시에도 같은 꼴이 있는지(조판이 필요해 server/page-estimate.js exampleLooks 가 그런 칸이 보일 때만 잰다)
          const ex1 = zip.files.get(name.slice(0, name.length - 'manifest.json'.length) + 'example.hwpx');
          if (ex1) got.lookEx = { key, bytes: Buffer.from(ex1) };
        }
      } catch { got = null; }
      manifests.set(key, got); while (manifests.size > 32) manifests.delete(manifests.keys().next().value);
    }
    const m = got?.m;
    if (!m) return ctx;
    const roles = (Array.isArray(m.styles) ? m.styles : []).map((s) => s?.name).filter((x) => typeof x === 'string' && x);
    if (roles.length) ctx.roles = new Set(roles);
    if (roles.length && rid != null) { try { const names = await this._askedStyles(id, rid, { steps, asked }); if (names.length) ctx.askedStyles = names; } catch (e) { console.error('[서식 점검의 지시한 스타일]', e?.stack || e); } }
    if (got.free?.size) ctx.freeLooks = got.free;
    if (got.sections) ctx.roleSections = got.sections;
    if (got.cells) ctx.cellShare = got.cells;   // [hwpx-cowork] 2026-12-12 예시의 구역별 표 안 글 몫
    if (got.leads) ctx.leadLooks = got.leads;   // 예시가 스스로 쓴 '앞 공백 > 내어쓰기' 줄의 꼴
    if (got.widths) ctx.widthLooks = got.widths;   // [hwpx-cowork] 2026-12-20 예시에도 있는 장평·자간 꼴(학습이 범위 밖 값을 예시에 남긴다 — 레인 L10)
    if (got.wides) ctx.wideLooks = ctx.wideLooks ? new Set([...ctx.wideLooks, ...got.wides]) : got.wides;   // [hwpx-cowork] 2026-12-18 예시에도 있는 넘침(표·그림 폭) — 서식대로 옮긴 것은 세지 않는다
    if (Array.isArray(m.paper) && m.paper.length) ctx.paper = m.paper;
    if (got.lookEx) ctx.lookExample = got.lookEx;   // [hwpx-cowork] 2026-12-19 좁은 칸 줄 바뀜·배경 그림 칸 — 예시에도 같은 꼴이면 세지 않는다(server/page-estimate.js)
    // [hwpx-cowork] 2026-12-18 '남은 틀 글' 갈래를 뺐다(server/format-check.js) — 그 갈래만 쓰던 안내 문구·예시 글·남은 틀 글 설정은 싣지 않는다
    let name = null; try { name = this.chat?.docAgencySkill?.(id, null)?.skill?.name || null; } catch { name = null; }
    ctx.skill = name || a?.name?.replace(/\.skill$/i, '') || '지정 서식';
    return ctx;
  },

  /**
   * [hwpx-cowork] 2026-12-22 이 요청의 지시 글(대화 차례면 그 차례의 글 — 같은 r.instruction, 이어 맡긴 메모면 그 메모의 글도)이 이름을 적은 스타일 이름들.
   * 후보 = 문서에 있는 스타일 + 이 요청의 대기 제안이 더할 스타일 + 이번 dry_run 의 ops 가 더할 스타일(asked = dry_run 때 찾은 것 — 저장하기 전이라 문서에도 제안에도 아직 없다).
   * 이름 목록만 돌려준다 — 지시 글은 점검 문맥·영수증·카드 어디에도 싣지 않는다(지시를 볼 수 없는 사람이 있다)
   */
  async _askedStyles(id, rid, { steps = null, asked = null } = {}) {
    const r = this._metaView(id)?.requests?.find((x) => x.rid === Number(rid));
    const text = [r?.instruction, r?.followUp?.instruction].filter((x) => typeof x === 'string' && x).join('\n');
    if (!text.trim()) return [];
    const names = await this._read(id, async () => {
      const { doc, meta } = await this._load(id);
      const ops = [
        ...(meta.proposals || []).filter((p) => p.status === 'pending' && !p.lost && p.rid === Number(rid) && p.type === 'page_layout').flatMap((p) => p.pageLayout?.ops || []),
        ...(steps || []).filter((s) => s.kind === 'structure' || s.kind === 'solo_layout').flatMap((s) => s.ops || []),
      ].filter((o) => o?.op === 'styles');
      const out = [...styleDefinitions(doc).map((s) => s.name), ...(asked || []), ...ops.flatMap((o) => (o.define || []).map((d) => d?.name))];
      if (ops.some((o) => o.import === 'standard')) { try { out.push(...standardStyleNames(doc).map((s) => s.name)); } catch { /* 원본을 못 읽으면 반영 때 오류로 알린다 */ } }
      if (ops.some((o) => o.import && typeof o.import === 'object')) out.push(...this._incomingStyles(id, meta, ops.map((op, index) => ({ index, name: 'styles', op }))).styles.map((s) => s.name));
      return out;
    });
    return askedStyleNames(text, names);
  },

  /**
   * 영수증(res — pages.format_check 를 품은 것)의 점검을 한 줄 check 로 올린다 — 영수증 맨 위(반영 검사 apply_check 가 있으면 그 바로 다음).
   * remember(요청에 딸린 저장)면 요청 카드용 요약을 남긴다. 항목이 없으면 check 칸을 싣지 않는다(pages 안의 format_check 는 늘 뗀다 — 자세히는 read(view='check'))
   */
  async _liftCheck(id, rid, res, { remember = true, dryRunId = null, readAt = null } = {}) {
    const pages = res?.pages && typeof res.pages === 'object' ? res.pages : null;
    const fc = pages?.format_check;
    if (!fc) return res;
    const { format_check: _drop, ...rest } = pages;
    // [hwpx-cowork] 2026-12-11 레인 W: 대기 제안을 반영해 보지 못하고 지금 문서에서 센 점검이면 그 사실을 줄 끝에(모두 반영한 사본의 점검으로 읽지 않게)
    const base = checkLine(fc, { rid, dryRunId });
    const line = base && (fc.basis === 'now_many' || fc.basis === 'now_partial') ? `${base} — 지금 문서에서 센 것(대기 제안은 들지 않음)` : base;
    const out = {};
    // [hwpx-cowork] 2026-12-22 점검 줄 바로 다음에 확인된 고침(check_fix — 그대로 낼 수 있는 patch·ops). 고침이 없으면 칸을 싣지 않는다
    let fix = null; try { fix = line && res.completed !== true ? checkFixField(pages.fixPlan, { dryRunId, saved: remember, back: pages.fixPlan ? this._refsBack(id, pages.fixPlan.version, readAt) : null }) : null; } catch (e) { console.error('[서식 점검의 고침]', e?.stack || e); }
    const put = () => { out.check = line; if (fix) out.check_fix = fix; };
    if (line && !('apply_check' in res)) put();
    for (const [k, v] of Object.entries(res)) {
      if (k === 'check') continue;
      out[k] = k === 'pages' ? rest : v;
      if (k === 'apply_check' && line) put();
    }
    if (remember && rid != null) await this._rememberCheck(id, rid, fc);
    return out;
  },

  /**
   * [hwpx-cowork] 2026-12-22 서버가 '그대로 내면 된다'고 적어 주는 본문 주소: 판 version(지금 문서)의 주소 → 받을 AI 가 읽은 판 readAt 의 주소 함수(그 판에 없던 문단은 null). 옮길 것이 없으면 null.
   * edit 는 AI 의 주소를 읽은 판 → 지금으로 옮긴다(문단 변화 이력) — 지금 주소를 그대로 적어 주면 두 번 옮겨져 이웃 문단에 들어간다. 점검의 고침·거의 빈 쪽의 고치는 안이 쓴다
   */
  _refsBack(id, version, readAt) {
    if (readAt == null || version == null || readAt === version) return null;
    const meta = this._metaView(id); return meta.version === version ? trailBack(meta, readAt) : () => null;
  },
  /** 사본 주소 → { now } 표(server/tighten-fix.js mapAfterRefs)의 지금 주소를 그렇게 바꾼다 */
  _readerRefs(id, map, version, readAt) {
    const back = this._refsBack(id, version, readAt); if (!back) return map;
    for (const [k, v] of map) if (v.now) { const ref = back(v.now); if (ref) map.set(k, { ...v, now: ref }); else map.delete(k); }
    return map;
  },

  /**
   * 요청 카드용 요약 r.formatCheck = { n, blocking, counts(한국어 갈래 이름), basis, attempt, pids(센 때의 대기 제안), version, at }.
   * 값이 바뀔 때만 meta 를 쓰고 방송한다(같으면 문서 대기열에도 들어가지 않는다)
   */
  async _rememberCheck(id, rid, fc) {
    const counts = Object.fromEntries(Object.entries(fc.counts || {}).map(([g, n]) => [CHECK_GROUPS[g] || g, n]));
    const next = { n: fc.total || 0, blocking: fc.blocking || 0, counts, basis: fc.basis || null };
    const same = (r, meta) => {
      const prev = r.formatCheck;
      if (!prev) return !next.n;
      return prev.n === next.n && prev.blocking === next.blocking && JSON.stringify(prev.counts) === JSON.stringify(next.counts)
        && prev.attempt === this._attempt(r) && sameList(prev.pids, pendingPids(meta, rid));
    };
    try { const meta = this._metaView(id); const r = (meta.requests || []).find((x) => x.rid === Number(rid)); if (!r || same(r, meta)) return; } catch { return; }
    let changed = false;
    try {
      await this._tx(id, async () => {
        const meta = this._meta(id); const r = (meta.requests || []).find((x) => x.rid === Number(rid));
        if (!r || same(r, meta)) return;
        r.formatCheck = { ...next, attempt: this._attempt(r), pids: pendingPids(meta, rid), version: meta.version, at: new Date().toISOString() };
        this.store.saveMeta(meta); changed = true;
      });
    } catch (e) { if (!e?.code) console.error('[서식 점검]', e?.stack || e); return; }
    if (changed) { try { this.hub.broadcast(id, { type: 'request', action: 'update', rid: Number(rid), by: '서버', owner: this._reqOwner(id, Number(rid)) }); } catch { /* 방송 실패는 무시 */ } }
  },

  /**
   * 카드 요약(r.formatCheck)이 아직 맞나 — 센 뒤 같은 시도이고, 그때의 대기 제안이 반영으로만 줄었고 새 대기 제안이 없을 때.
   * 거절·거둠·취소·다시 요청 뒤에는 false(server/service.js _reqView 가 요약을 싣지 않는다 — 다시 세면 다시 생긴다)
   */
  _formatCheckFresh(meta, r, proposals = null) {
    const fc = r?.formatCheck;
    if (!fc) return false;
    if (r.status === 'cancelled' || fc.attempt !== this._attempt(r)) return false;
    const was = new Set(fc.pids || []);
    for (const p of proposals || this._reqProposals(meta, r)) {
      if (p.status === 'pending' && !was.has(p.pid)) return false;
      if (was.has(p.pid) && p.status !== 'pending' && p.status !== 'applied') return false;
    }
    return true;
  },

  /**
   * 끝맺음 되돌림(사용자 결정 7 + 2026-12-10 독립 검토): est(agentEstimate 결과 — formatCheck:true)가 이 요청의 대기 제안을 모두 반영한 사본에서 셌고
   * 지금 문서에 없던 넘침·글머리 겹침(fresh_blocking)이 생겼고, 이 시도에서 아직 되돌리지 않았으면 그 사실과 done 요약을 요청에 적고 되돌림 글을 돌려준다.
   * 질문·검토 모드 대화 차례, 대기 제안이 없는 요청은 되돌리지 않는다. 아니면 null(완료해도 된다)
   */
  async _formatCheckBounce(id, rid, est, summary = null) {
    const fc = est?.format_check;
    if (!fc || fc.basis !== 'all_applied' || !fc.fresh_blocking || rid == null) return null;
    let first = false;
    try {
      await this._tx(id, async () => {
        const meta = this._meta(id); const r = (meta.requests || []).find((x) => x.rid === Number(rid));
        if (!r || readOnlyChat(r) || r.formatCheckBounced?.attempt === this._attempt(r) || !pendingPids(meta, rid).length) return;
        r.formatCheckBounced = { attempt: this._attempt(r), at: new Date().toISOString(), items: fc.fresh_blocking, ...(summary != null && String(summary).trim() ? { summary: String(summary).trim().slice(0, 4000) } : {}) };
        this.store.saveMeta(meta); first = true;
      });
    } catch (e) { if (!e?.code) throw e; return null; }
    if (!first) return null;
    const lines = fc.items.filter((x) => x.fresh && BLOCKING.has(x.kind)).slice(0, 12).map((x) => `- ${x.text} → ${x.fix}`);
    return bounceNote(lines);
  },

  /**
   * [hwpx-cowork] 2026-12-12 skill 저장의 끝맺음 한 번 미룸: 저장 영수증에 고칠 수 있는 알림(count — 표본·정의 문단의 놓임 꼴 갈림·스타일 없는 역할)이 있고
   * 이 시도에서 아직 되돌리지 않았으면 그 사실과 done 요약을 요청에 적고 되돌림 글을 돌려준다(서식 점검의 되돌림과 같은 칸 — 시도마다 한 번, 모델이 멈추면 _completeBounced 가 완료).
   * 아니면 null(완료해도 된다). 저장은 이미 됐다 — 막는 것이 아니라 고칠 차례를 한 번 주는 것이다.
   * 되돌림은 한 시도에 통틀어 한 번이다(일부러): 여기서 미뤘으면 그 시도의 뒤 edit(done)에서 서식 점검 되돌림은 없고, 서식 점검이 먼저 되돌렸으면 여기서 미루지 않는다
   */
  async _skillNotesBounce(id, rid, count, summary = null) {
    if (rid == null || !count) return null;
    let first = false;
    try {
      await this._tx(id, async () => {
        const meta = this._meta(id); const r = (meta.requests || []).find((x) => x.rid === Number(rid));
        if (!r || r.formatCheckBounced?.attempt === this._attempt(r)) return;
        r.formatCheckBounced = { attempt: this._attempt(r), at: new Date().toISOString(), items: count, kind: 'skill_notes', ...(summary != null && String(summary).trim() ? { summary: String(summary).trim().slice(0, 4000) } : {}) };
        this.store.saveMeta(meta); first = true;
      });
    } catch (e) { if (!e?.code) throw e; return null; }
    return first ? `요청을 아직 완료하지 않았습니다(skill 은 저장됐다) — 저장 영수증(skills 의 notes)에 고칠 수 있는 알림이 ${count}건 있다(표본·정의 문단의 놓임 꼴 갈림·스타일 없는 역할·역할을 정하지 못한 문단·역할 없는 본문 글·스타일과 꼴이 다른 역할 문단). 고칠 것은 skill_update 로 고친 뒤 done 을 다시 준다. 그대로 두는 것이 맞으면 같은 done 을 다시 주면(edit 의 done 만 또는 finish 의 summary) 완료된다(이 되돌림은 요청의 시도마다 한 번).` : null;
  },

  /** finish(summary) 의 같은 되돌림: 대기 제안을 남긴 요청이고 이 시도에서 아직 되돌리지 않았으면 점검해 본다 → 되돌림 응답 | null */
  async _finishCheck(id, rid, { user = null, agent = null, session = null, summary = null } = {}) {
    let go = false;
    try {
      const meta = this._metaView(id); const r = (meta.requests || []).find((x) => x.rid === Number(rid));
      // 완료할 수 있는 사람의 부름만(권한·차례 오류는 뒤의 completeRequest 가 그대로 낸다)
      const own = !!r && !!user && (r.by === user.name || user.role === 'admin' || this._holdsClaim(r, user, this._sessionOf(user, agent, session)));
      if (own) this._assertRequestAttempt(r, user);
      go = own && !['done', 'failed', 'cancelled'].includes(r.status) && !readOnlyChat(r) && r.formatCheckBounced?.attempt !== this._attempt(r)
        && (meta.proposals || []).some((p) => p.rid === Number(rid) && p.status === 'pending');
    } catch (e) { if (!e?.code) throw e; go = false; }
    if (!go) return null;
    const est = await this.agentEstimate(id, { rid, formatCheck: true });
    const note = await this._formatCheckBounce(id, rid, est, summary);
    if (!note) return null;
    return { request_id: Number(rid), completed: false, complete_note: note, check: checkLine(est.format_check, { rid }) };
  },

  /**
   * 되돌린 뒤 모델이 멈췄을 때(실행이 끝났는데 요청이 아직 처리 중): 이 시도에서 되돌린 done 의 요약이 있으면 그 요약으로 완료한다 → true | false.
   * 서버 AI(server/service.js _runAiV2)·실행기 REST 닫기(server/routes/documents.js …/finish 의 status:'failed')가 실패로 닫기 전에 부른다
   */
  async _completeBounced(id, rid, actor, agent, extra = {}) {
    let summary = null;
    try {
      const meta = this._metaView(id); const r = (meta.requests || []).find((x) => x.rid === Number(rid));
      const b = r?.formatCheckBounced;
      if (r && r.status === 'working' && b?.summary && b.attempt === this._attempt(r)) summary = b.summary;
    } catch { return false; }
    if (!summary) return false;
    try { const view = await this.completeRequest(id, rid, { ...extra, summary }, actor, agent); return view?.status === 'done'; }
    catch (e) { if (!e?.code) console.error('[서식 점검]', e?.stack || e); return false; }
  },

  /**
   * read(view='check', id?=요청 번호)·화면 [점검 보기]: 이 요청의 대기 제안을 모두 반영한 사본(요청 번호가 없으면 지금 문서)의 점검.
   * 반영 흉내는 이 문서를 고칠 수 있는 사람만 — 보기만 하는 사람은 지난 점검의 셈(요청 카드 요약)만 받는다
   */
  async formatCheckView(id, { rid = null, dryRunId = null, fixes = false } = {}, user = null) {
    if (user) {
      this.assertDocRead(id, user);
      if (!(user.role === 'admin' || this.canEdit(user, this._metaView(id)))) return this._lastCheckView(id, rid);
    }
    // [hwpx-cowork] 2026-12-10 dry_run 결과의 서식 점검 상세(read(view='check', dry_run_id='dr…'))
    if (dryRunId != null && String(dryRunId).trim() !== '') {
      const found = lookupDryRun(this, id, dryRunId, { rid, by: user?.name ?? null, allowCommitted: true });
      if (found.error) {
        const msg = found.error === 'OTHER_DOC' ? `dry_run_id ${dryRunId} 는 다른 문서의 결과입니다`
          : found.error === 'OTHER_REQUEST' ? `dry_run_id ${dryRunId} 는 다른 요청의 결과입니다`
            : `dry_run_id ${dryRunId} 를 찾지 못했습니다(모르는 id 이거나 2시간이 지났거나 서버가 다시 켜졌습니다)`;
        throw new ServiceError('BAD_ARGS', msg);
      }
      const entry = found.entry;
      const curVer = this._metaView(id)?.version ?? null;
      let fc = entry.docVersion === curVer ? entry.formatCheck : null;
      let pages = entry.docVersion === curVer ? entry.pages : null; const open = !entry.committedAt || (redoOpen(this._metaView(id), entry) && redoPlan(entry, this._metaView(id).proposals).settled?.length === 0); const plan = fc && fixes && open ? entry.fixPlan : null;   // open = 아직 저장 전이거나, 요청이 열려 있고 사람이 정한 것이 없다(있으면 그때의 고침은 싣지 않는다)
      if (!fc && typeof this._simulateDryRun === 'function') {
        const sim = await this._simulateDryRun(id, entry, user, { wantCheck: true });
        fc = sim.formatCheck;
        pages = sim.pages;
      }
      if (!fc || fc.skipped) return { checked: false, note: fc?.skipped || 'dry_run 사본을 점검하지 못했습니다' };
      const list = checkList(fc);
      return {
        basis: `dry_run('${entry.id}') 결과를 반영한 사본${entry.committedAt ? '(저장됨)' : '(아직 저장 안 됨)'}`,
        dry_run_id: entry.id,
        total: fc.total,
        counts: Object.fromEntries(Object.entries(fc.counts).map(([g, n]) => [CHECK_GROUPS[g] || g, n])),
        ...(fc.total ? { check: checkLine(fc, { dryRunId: entry.id }) } : { check: '항목 없음' }),
        ...fixOf(plan, { dryRunId: entry.id, saved: !!entry.committedAt }),
        items: list,
        ...(fc.items.length > list.length ? { more: `${fc.items.length - list.length}건 더(갈래마다 앞 20건) — 앞 항목을 고친 뒤 다시 본다` } : {}),
        ...(pages ? { pages } : {}),
      };
    }
    const est = await this.agentEstimate(id, { rid, formatCheck: true, fixAll: fixes, viewer: user?.name ?? null });
    const fc = est?.format_check;
    if (!fc || fc.skipped) return { checked: false, note: fc?.skipped || est?.skipped || '점검하지 못했습니다' };
    const BASIS = { all_applied: rid != null ? `요청 #${rid} 의 대기 제안을 모두 반영한 사본` : '대기 제안을 모두 반영한 사본', now: '지금 문서', now_big: '지금 문서(문서가 커 반영한 사본을 만들지 않았다)', now_many: '지금 문서(대기 제안이 많아 반영한 사본을 만들지 않았다)', now_partial: '지금 문서(반영 흉내가 끝까지 가지 못했다)' };
    if (rid != null) await this._rememberCheck(id, rid, fc);
    const list = checkList(fc);
    return {
      basis: BASIS[fc.basis] || fc.basis, total: fc.total, counts: Object.fromEntries(Object.entries(fc.counts).map(([g, n]) => [CHECK_GROUPS[g] || g, n])),
      ...(fc.total ? { check: checkLine(fc, { rid }) } : { check: '항목 없음' }),
      ...(fixes ? fixOf(est.fixPlan, { saved: true }) : {}),   // [hwpx-cowork] 2026-12-22 확인된 고침 — read(view='check') 만(화면 [점검 보기]의 응답은 예전 그대로)
      items: list, ...(fc.items.length > list.length ? { more: `${fc.items.length - list.length}건 더(갈래마다 앞 20건) — 앞 항목을 고친 뒤 다시 본다` } : {}),
      pages: { now: est.now ?? null, ...(est.all_applied != null ? { all_applied: est.all_applied } : {}), basis: est.basis },
      ...(user?.role === 'admin' && this._hangulCheckOn() ? { hangul: true } : {}),
    };
  },

  /** 보기만 하는 사람의 점검 보기: 요청 카드에 남은 지난 셈(목록 없이) */
  _lastCheckView(id, rid) {
    const meta = this._metaView(id);
    const r = rid != null ? (meta.requests || []).find((x) => x.rid === Number(rid)) : null;
    const fc = r && this._formatCheckFresh(meta, r) ? r.formatCheck : null;
    const note = '항목 목록은 이 문서를 고칠 수 있는 사람이 셉니다';
    if (!fc) return { checked: false, note };
    return { basis: '지난 점검', total: fc.n, counts: fc.counts, items: [], note };
  },

  /**
   * [한/글 대조](관리자가 누를 때만 — 서버 PC 의 한/글로 문서를 연다): 점검과 같은 사본(요청의 대기 제안을 모두 반영한 것, 없으면 지금 문서)을
   * 매크로·바깥 연결을 걷어낸 뒤 숨은 한/글로 열어 쪽 수·차례 쪽 번호를 견준다. 사람마다 쿨다운(config.formatCheck.hangulCooldownSec, 기본 60초) · 동시에 하나
   */
  async formatCheckHangul(id, { rid = null, runner = null } = {}, user) {
    this.assertDocRead(id, user);
    if (user?.role !== 'admin') throw new ServiceError('FORBIDDEN', '한/글 대조는 관리자만 할 수 있습니다(서버 PC 의 한/글로 문서를 엽니다)', 403);
    if (!runner && !this._hangulCheckOn()) throw new ServiceError('NO_HANGUL', '이 서버 PC 에는 한/글 대조에 쓸 한/글이 없습니다', 404);
    const wait = Math.max(0, Number(this.cfg?.formatCheck?.hangulCooldownSec ?? 60)) * 1000;
    const last = hangulLast.get(user.name) || 0; const left = last + wait - Date.now();
    if (left > 0) throw new ServiceError('RATE_LIMITED', `한/글 대조는 한 사람이 ${Math.round(wait / 1000)}초에 한 번입니다 — ${Math.ceil(left / 1000)}초 뒤 다시 누르세요`, 429);
    hangulLast.set(user.name, Date.now());
    const est = await this.agentEstimate(id, { rid, keepBytes: true });
    let bytes = est?.applied_bytes || null; const basis = bytes ? 'all_applied' : 'now';
    if (!bytes) bytes = await this._read(id, async () => { const { doc } = await this._load(id); return Buffer.from(docBytesSync(doc)); });
    const serverPages = basis === 'all_applied' ? (est.all_applied ?? null) : (est.now ?? null);
    const out = await hangulCompare(bytes, { serverPages, runner: runner || this._hangulRunner || null });
    return { basis: basis === 'all_applied' ? `요청 #${rid} 의 대기 제안을 모두 반영한 사본` : '지금 문서', ...out };
  },

  /** 한/글 대조 단추를 보일까(한/글이 있는 PC 의 개인 앱·이 서버 — server/format-check-hangul.js, 서버 시작 때 잰 값) */
  _hangulCheckOn() {
    if (this.cfg?.formatCheck?.hangul === false) return false;
    try { return hangulCheckAvailable(); } catch { return false; }
  },
};
