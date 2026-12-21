// [hwpx-cowork 2026-12-18] Word(DOCX) 기관 서식 학습 — PPT(server/pptx-agency.js)와 같은 흐름(사용자 지시 2026-12-18 '기관서식기능도 동일하게').
// skill_save 는 늘 새 skill, 판 올리기는 skillToChange 규칙(이 요청이 만든 skill · 지시에 적힌·요청에 고른 skill 의 skill_update)
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { prepareDocxExample, docxExampleBlocks, blockNo, bRef } from '../integrations/genoffice/docx-agency.mjs';
import { maskFixedLength, maskText, skillUpdateGate } from './agency-skill.js';
import { skillMarkdown, cleanSkill, SKILL_LIMITS, normCommand, AGENCY_TAGS } from './chat-skills.js';
import { ServiceError } from './service.js';
import { learnDocxSchema, parseDocxManifest, docxResource, docxManifestPath, readDocxSkill, docxAgencyInfo, docxButtons } from './docx-skill-format.js';
import { openSkillArchive } from './skill-archive.js';
import { agencySkillOn } from './agency-flag.js';
import { quote } from '../engine/errors.js';

const fail = message => new ServiceError('DOCX_SKILL', message);
const DEFAULT_RULE = '이 기관의 스타일·용지·머리말을 적용하고, 문서 틀(영역)과 역할 스타일로 요청에 맞는 문서를 구성한다.';
const RESOURCE_SECTION = '\n\n[DOCX 서식 자료]\n';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

export async function docxDoc(office, user, doc, perm = 'read') {
  if (!agencySkillOn()) throw new ServiceError('NOT_FOUND', '기관 서식 기능이 꺼져 있습니다.', 404);
  const meta = await office._meta(user, doc, perm);
  if (meta.kind !== 'docx') throw fail('Word(DOCX) 문서에서 사용할 수 있습니다.');
  return meta;
}

const DOCX_EVAL_RECEIPT_NOTE = '서식 평가(예시 답변을 빈 Word 문서에 되살려 예시와 영역마다 견줌)를 뒤에서 돌린다 — 사람이 skill 확인 창([확인·예시])의 서식 평가에서 본다';

export async function learnDocxSkill(office, user, doc, input, { dryRun = false, claim, baseVersion } = {}) {
  await docxDoc(office, user, doc, 'edit');
  const parsed = learnDocxSchema.safeParse(input);
  if (!parsed.success) throw fail('Word 서식 정의를 확인하세요. ' + parsed.error.issues.map(i => i.path.join('.') + ' ' + i.message).join(', '));
  const op = parsed.data;
  if (op.op === 'skill_save' ? !op.name : !op.skill) throw fail(`저장할 스킬의 이름 또는 고칠 스킬의 ID가 필요합니다. (${op.op === 'skill_save' ? 'skill_save 에 name' : 'skill_update 에 skill(고칠 skill id·이름)'}이 없습니다)`);
  const masks = op.mask || [], mask = s => maskText(s, masks);
  const hits = new Set();
  const maskExample = s => { for (const t of masks) if (!hits.has(t) && String(s).includes(t)) hits.add(t); return maskFixedLength(s, masks); };
  return office.store.withDoc(doc, async (meta, io) => {
    if (!office.perms(user, meta).includes('edit')) throw new ServiceError('FORBIDDEN', '이 Word 문서의 편집 권한이 필요합니다.', 403);
    const req = claim && office._workingRequest(meta, claim.rid, user, claim.session, claim.attempt);
    if (claim && (claim.attempt == null || req.mode !== 'edit')) throw fail('맡은 편집 요청과 시도 번호가 필요합니다.');
    if (baseVersion != null && baseVersion !== meta.version) throw new ServiceError('STALE', 'Word 문서가 바뀌었습니다. 다시 선택해 주세요.', 409);
    const opHash = sha(JSON.stringify(op));
    if (req && !dryRun && req.agencySaveHash === opHash && req.agencySkill) return { skill: req.agencySkill };
    const update = op.op === 'skill_update', chat = office.chat;
    const rid = claim?.rid ?? null;
    let prev = chat.requestOwnSkill?.(user, doc, rid, update ? op.skill : mask(op.name), 'docx') || null;
    if (!prev && update) {
      prev = chat.findOwnSkill(user, op.skill, { format: 'docx' });
      if (req) skillUpdateGate(chat, meta, req, prev.skill);
    }
    if (prev && prev.skill.agency?.format !== 'docx') throw fail(`고칠 Word 기관 서식을 선택해 주세요. (${quote(prev.skill.name)}(${prev.skill.id})은 Word 기관 서식이 아닙니다)`);
    const renamed = !update && !prev && chat.freeSkillName ? chat.freeSkillName(user, mask(op.name), op.command || null, 'docx') : null;
    const old = prev?.skill;
    const bundle = prev && update ? await readDocxSkill(prev.archive) : null;
    const copies = [], infos = [], sources = new Map(), hashes = new Map();
    const macros = new Map();
    let roles = bundle && !op.source ? bundle.manifest.roles : [];
    if (bundle) {
      for (const [i, info] of bundle.manifest.examples.entries()) {
        const original = await bundle.example(i + 1);
        const cleaned = masks.length ? await prepareDocxExample(original, { mask: maskExample }) : null;
        const b = cleaned?.bytes || original;
        copies.push(b); infos.push({ ...info, label: mask(info.label), masked: info.masked + (cleaned?.masked || 0) });
        hashes.set(sha(b), i + 1);
      }
      for (const m of bundle.manifest.macros) macros.set(mask(m.name), { ...m, name: mask(m.name) });
    }
    const roleNotes = [];
    async function addSource(key, { forMacro = false, styles = null } = {}) {
      if (sources.has(key) && !styles) {
        const n = sources.get(key);
        if (!forMacro) delete infos[n - 1].macroSource;
        return n;
      }
      const file = key === 'document' ? { file: io.work, entry: { name: meta.title + '.docx' } } : office.store._attachmentFile(meta, key);
      const where = key === 'document' ? '이 문서' : `첨부 ${key}`;
      if (!/\.docx$/i.test(file.entry.name)) throw fail(`예시로 사용할 DOCX 첨부를 선택하세요. (${where} 는 ${quote(mask(file.entry.name))})`);
      let cleaned;
      try { cleaned = await prepareDocxExample(await fs.readFile(file.file), { mask: maskExample, roles: styles || [] }); }
      catch (e) { throw fail(`${where}: ${e.message}`); }
      if (styles) { roles = cleaned.roles; roleNotes.push(...cleaned.notes); }
      const hash = sha(cleaned.bytes);
      let n = hashes.get(hash);
      if (!n) {
        if (copies.length >= 8 + (bundle?.manifest.examples.length || 0)) throw fail(`Word 예시는 8개까지 등록할 수 있습니다. (${where}를 더하면 넘습니다)`);
        const ex = await docxExampleBlocks(cleaned.bytes);
        n = copies.push(cleaned.bytes); hashes.set(hash, n);
        infos.push({ label: mask(file.entry.name.replace(/\.docx$/i, '')).slice(0, 80) || 'Word 예시', blocks: ex.blocks.length, page: ex.page, masked: cleaned.masked, ...(forMacro ? { macroSource: true } : {}) });
      }
      if (!forMacro) delete infos[n - 1].macroSource;
      sources.set(key, n);
      return n;
    }
    if (!bundle || op.source) {
      const n = await addSource(op.source || 'document', { styles: op.styles || [] });
      if (n !== 1) {
        [copies[0], copies[n - 1]] = [copies[n - 1], copies[0]];
        [infos[0], infos[n - 1]] = [infos[n - 1], infos[0]];
        infos[n - 1].macroSource = true;
        for (const m of macros.values()) m.example = m.example === 1 ? n : m.example === n ? 1 : m.example;
        hashes.set(sha(copies[n - 1]), n); hashes.set(sha(copies[0]), 1);
        sources.set(op.source, 1);
      }
    } else if (op.styles) {
      // 대표 예시는 그대로, 역할 스타일만 다시 — 앞 판 사본(이미 가림)에 입힌다
      let cleaned;
      try { cleaned = await prepareDocxExample(copies[0], { roles: op.styles }); } catch (e) { throw fail(`대표 예시: ${e.message}`); }
      copies[0] = cleaned.bytes; roles = cleaned.roles; roleNotes.push(...cleaned.notes);
    }
    for (const s of op.examples || []) await addSource(s);
    for (const name of op.remove_macros || []) macros.delete(mask(name));
    const seen = new Set();
    for (const [i, m] of (op.macros || []).entries()) {
      const at = `macros[${i}] ${quote(mask(m.name))}`;
      if (m.source && m.example) throw fail(`매크로의 source와 example 중 하나를 지정하세요. (${at})`);
      const n = m.source ? await addSource(m.source, { forMacro: true }) : m.example || 1;
      if (!copies[n - 1]) throw fail(`예시 ${n}이 없습니다. (${at} — 있는 예시 1~${copies.length})`);
      const name = mask(m.name);
      if (seen.has(name)) throw fail(`같은 요청에 중복된 매크로 이름이 있습니다. (${at})`);
      seen.add(name);
      const ex = await docxExampleBlocks(copies[n - 1]);
      const body = ex.blocks.filter((b) => b.kind !== 'section').length;
      const a = blockNo(m.from), b = m.to == null ? a : blockNo(m.to);
      if (a == null || a >= body || b == null || b < a || b >= body) throw fail(`${at}: 범위 ${quote(String(m.from))}~${quote(String(m.to ?? m.from))} 가 예시 ${n} 의 블록이 아니다(b0~b${body - 1})`);
      macros.set(name, { name, example: n, from: bRef(a), to: bRef(b) });
    }
    const missing = sources.size ? masks.filter(t => !hits.has(t)) : [];
    if (missing.length) throw fail(`가림 글자 ${missing.slice(0, 8).map(t => `「${t}」`).join(', ')}${missing.length > 8 ? ` 외 ${missing.length - 8}개` : ''}는 예시에 없습니다. mask 에는 예시에 실제로 보이는 글자(사람 이름·연락처·메일·회차 날짜 등)를 그대로 줍니다 — "작성자"·"날짜" 같은 분류 이름이 아닙니다. read(view="blocks")로 글을 확인한 뒤 다시 저장하세요.`);
    const used = new Set([...macros.values()].map(m => m.example));
    const kept = Array.from(infos.keys(), i => i + 1).filter(n => n === 1 || !infos[n - 1].macroSource || used.has(n));
    if (kept.length > 8) throw fail(`Word 예시는 8개까지 등록할 수 있습니다. (이 판에 남는 예시 ${kept.length}개)`);
    const currentInfos = kept.map(n => infos[n - 1]);
    for (const m of macros.values()) m.example = kept.indexOf(m.example) + 1;
    const macrosOnly = op.macros_only ?? (update && !!old?.macrosOnly);
    if (macrosOnly && !macros.size) throw fail('매크로 묶음에 넣을 블록 범위를 선택해 주세요.');
    let frame = op.frame ? { ...op.frame, regions: op.frame.regions.map((r) => ({ ...r, from: bRef(blockNo(r.from)), ...(r.to != null ? { to: bRef(blockNo(r.to)) } : {}), name: mask(r.name), ...(r.note ? { note: mask(r.note) } : {}) })) } : (bundle && !op.source ? bundle.manifest.frame : undefined);
    const primary = await docxExampleBlocks(copies[kept[0] - 1]);
    if (op.frame) {
      const body = primary.blocks.filter((b) => b.kind !== 'section').length;
      const bad = op.frame.regions.map((r, i) => [r, i]).filter(([r]) => { const a = blockNo(r.from), b = r.to == null ? a : blockNo(r.to); return a == null || a >= body || b == null || b >= body || b < a; });
      if (bad.length) throw fail(`frame.regions 의 블록이 대표 예시에 없습니다. (${bad.slice(0, 6).map(([r, i]) => `regions[${i}] ${quote(r.name)} ${r.from}${r.to != null ? '~' + r.to : ''}`).join(' · ')} — 대표 예시 블록 b0~b${body - 1}, read(view="skill_draft")·read(view="blocks") 의 번호를 쓴다)`);
    }
    if (frame === undefined) frame = null;
    const manifest = parseDocxManifest({ version: 1, format: 'docx', macrosOnly, examples: currentInfos, roles, macros: [...macros.values()], ...(frame ? { frame } : {}) });
    const p = primary.page, f = primary.fonts;
    const resources = ['docx/manifest.json에 예시·역할 스타일·매크로의 위치가 있습니다. 대표 예시는 docx/example-1.docx입니다.',
      p && `용지 ${p.width_mm}×${p.height_mm}mm${p.margin_mm ? ` · 여백 위 ${p.margin_mm.top} 아래 ${p.margin_mm.bottom} 왼쪽 ${p.margin_mm.left} 오른쪽 ${p.margin_mm.right}mm` : ''}`,
      (f?.normal?.font || f?.defaults?.font) && `본문 글꼴 ${f.normal?.font || f.defaults?.font}${(f.normal?.size_pt || f.defaults?.size_pt) ? ` ${f.normal?.size_pt || f.defaults?.size_pt}pt` : ''}`,
      roles.length && '역할 스타일 ' + roles.map((r) => r.name).join(', ') + " — insert·format 의 style 에 이름으로",
      macros.size && '매크로 ' + [...macros.keys()].join(', '),
      frame && '문서 틀(영역) ' + frame.regions.map((r) => r.name).join(' · ') + " — read(view='frame')",
    ].filter(Boolean).join('\n').slice(0, 1700);
    const instructions = mask(op.instructions ?? old?.instructions?.split(RESOURCE_SECTION)[0] ?? DEFAULT_RULE) || DEFAULT_RULE;
    const room = SKILL_LIMITS.instructions - [...instructions].length - RESOURCE_SECTION.length;
    const fields = cleanSkill({ name: renamed?.name || mask(op.name || old.name), command: renamed ? renamed.command : op.command ?? old?.command,
      description: mask(op.description ?? old?.description ?? 'Word 기관 서식'), mode: 'edit', tags: [...AGENCY_TAGS, 'DOCX'],   // [hwpx-cowork] 2026-12-21 이름을 다시 '기관 서식'(사용자 지시 — 태그도 '기관 서식' 하나)
      instructions: room > 0 ? instructions + RESOURCE_SECTION + [...resources].slice(0, room).join('') : instructions });
    const zip = new JSZip();
    zip.file('SKILL.md', skillMarkdown(fields)); zip.file(docxManifestPath, JSON.stringify(manifest));
    kept.forEach((n, i) => zip.file(docxResource(i + 1), copies[n - 1]));
    const archive = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    if (archive.length > 16 * 1048576) throw fail(`스킬 묶음은 16MB까지 저장할 수 있습니다. (${Math.ceil(archive.length / 1048576)}MB — 예시 ${kept.length}개)`);
    await openSkillArchive(archive);
    const buttons = docxButtons(manifest);
    const result = { macros: buttons, examples: kept.length, roles: roles.map((r) => ({ name: r.name, from: r.from, paragraphs: r.count })), skill: { name: fields.name } };
    const notes = [...new Set(roleNotes)];
    if (renamed && (renamed.name !== mask(op.name) || (op.command && renamed.command !== normCommand(op.command))))
      notes.push(`내 skill 에 같은 이름·/명령이 있어 새 skill 을 「${renamed.name}」${renamed.command ? `(/${renamed.command})` : ''} 로 만든다 — skill_save 는 늘 새 skill 이다(기존 skill 의 판은 사용자가 지시에 그 skill 을 적었을 때 skill_update 로만 올린다)`);
    if (notes.length) result.notes = notes;
    const expectedVersion = op.expected_version ?? old?.version ?? 0;
    if (expectedVersion !== (old?.version ?? 0)) throw new ServiceError('STALE_SKILL', `스킬이 바뀌었습니다. 최신 판을 다시 열어 주세요. (expected_version ${expectedVersion} · 지금 판 ${old?.version ?? 0})`, 409);
    if (dryRun) return { ...result, dry_run: true };
    const origin = !old && rid != null ? { doc: String(doc), rid, name: mask(op.name) } : null;
    const saved = chat.putSkillVersion(user, fields, { sid: old?.id, newOnly: !old, archive, macros: buttons, expectedVersion,
      agency: docxAgencyInfo(manifest), extra: { macrosOnly, ...(origin ? { origin } : {}) } });
    result.skill = { id: saved.id, name: saved.name, version: saved.version, previous: saved.previous };
    // [hwpx-cowork] 2026-12-21 Q2 4-B Word 서식 평가(server/docx-eval.js — agency-eval-service afterSave): 저장한 묶음을 서버가 뒤에서 평가한다 — 기다리지 않고 막지 않는다(판단 자료).
    // 같은 묶음(sha)의 결과가 있으면 다시 돌리지 않는다(cached). 평가 대기열 오류는 저장과 무관
    try {
      const ev = office.service?.agencyEval?.afterSave?.({ id: saved.id, version: saved.version, archive, macrosOnly, by: user.name, name: saved.name });
      if (ev) result.evaluation = { ...ev, ...(ev.status === 'queued' ? { note: DOCX_EVAL_RECEIPT_NOTE } : {}) };
    } catch { /* 평가는 저장과 무관 */ }
    if (req) { req.agencySkill = result.skill; req.agencySaveHash = opHash; await io.save(); }
    Object.defineProperty(result, 'archive', { value: archive, enumerable: false });
    return result;
  }).catch(e => {
    if (['OfficeError', 'TemplateError', 'SkillError', 'ZodError', 'DocxError'].includes(e.name) || e.code === 'SKILL_RESOURCE' || e instanceof Error && e.constructor?.name === 'DocxError')
      throw new ServiceError(e.code || 'DOCX_SKILL', e.message, e.status || 400);
    throw e;
  });
}
