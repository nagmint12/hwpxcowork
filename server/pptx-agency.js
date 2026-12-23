import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { preparePptxExample, resolvePptxMacros, pptxExampleSlides } from '../integrations/genoffice/pptx-agency.mjs';
import { maskFixedLength, maskText, skillUpdateGate } from './agency-skill.js';
import { skillMarkdown, cleanSkill, SKILL_LIMITS, normCommand, AGENCY_TAGS } from './chat-skills.js';
import { ServiceError } from './service.js';
import { learnPptxSchema, parsePptxManifest, pptxResource, pptxManifestPath, readPptxSkill, pptxAgencyInfo, pptxButtons } from './pptx-skill-format.js';
import { openSkillArchive } from './skill-archive.js';
import { agencySkillOn } from './agency-flag.js';
import { quote, withWhere } from '../engine/errors.js';

const fail = message => new ServiceError('PPTX_SKILL', message);
const DEFAULT_RULE = '이 기관의 테마·슬라이드 마스터·레이아웃을 적용하고, 요청에 맞는 매크로로 슬라이드와 요소를 구성한다.';
const RESOURCE_SECTION = '\n\n[PPTX 서식 자료]\n';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

export async function pptxDoc(office, user, doc, perm = 'read') {
  if (!agencySkillOn()) throw new ServiceError('NOT_FOUND', '기관 서식 기능이 꺼져 있습니다.', 404);
  const meta = await office._meta(user, doc, perm);
  if (meta.kind !== 'pptx') throw fail('PPTX 문서에서 사용할 수 있습니다.');
  return meta;
}

// 요청 소유자와 현재 판을 문서 쓰기 차례 안에서 다시 확인한다. 학습은 원본 PPTX를 수정하지 않는다.
export async function learnPptxSkill(office, user, doc, input, { dryRun = false, claim, baseVersion } = {}) {
  await pptxDoc(office, user, doc, 'edit');
  const parsed = learnPptxSchema.safeParse(input);
  if (!parsed.success) throw fail('PPT 서식 정의를 확인하세요. ' + parsed.error.issues.map(i => i.path.join('.') + ' ' + i.message).join(', '));
  const op = parsed.data;
  if (op.op === 'skill_save' ? !op.name : !op.skill) throw fail(`저장할 스킬의 이름 또는 고칠 스킬의 ID가 필요합니다. (${op.op === 'skill_save' ? 'skill_save 에 name' : 'skill_update 에 skill(고칠 skill id·이름)'}이 없습니다)`);
  const masks = op.mask || [], mask = s => maskText(s, masks);
  // [hwpx-cowork 2026-12-04] 가림 글자는 예시에 실제로 있는 글자여야 한다 — 실측에서 AI 가 '작성자'·'날짜' 같은 분류 이름을 줘
  // 실명은 그대로 남고 AI 가 쓴 지침의 낱말이 ○○○ 로 깨졌다. 예시 글에서 한 번도 걸리지 않은 가림 글자가 있으면 저장하지 않는다.
  const hits = new Set();
  const maskExample = s => { for (const t of masks) if (!hits.has(t) && String(s).includes(t)) hits.add(t); return maskFixedLength(s, masks); };
  return office.store.withDoc(doc, async (meta, io) => {
    if (!office.perms(user, meta).includes('edit')) throw new ServiceError('FORBIDDEN', '이 PPT의 편집 권한이 필요합니다.', 403);
    const req = claim && office._workingRequest(meta, claim.rid, user, claim.session, claim.attempt);
    if (claim && (claim.attempt == null || req.mode !== 'edit')) throw fail('맡은 편집 요청과 시도 번호가 필요합니다.');
    if (baseVersion != null && baseVersion !== meta.version) throw new ServiceError('STALE', 'PPT가 바뀌었습니다. 다시 선택해 주세요.', 409);
    const opHash = sha(JSON.stringify(op));
    if (req && !dryRun && req.agencySaveHash === opHash && req.agencySkill) return { skill: req.agencySkill };
    const update = op.op === 'skill_update', chat = office.chat;
    // [hwpx-cowork] 2026-12-15 HWPX 와 같은 규칙(server/agency-skill.js skillToChange) — skill_save 는 늘 새 skill(같은 이름이면 「이름 (2)」),
    // 판 올리기는 이 요청이 만든 skill 이거나, 지시에 적혔거나 요청에 고른 skill 의 skill_update 만(/서식학습 요청이면 ask 의 답 뒤)
    const rid = claim?.rid ?? null;
    let prev = chat.requestOwnSkill?.(user, doc, rid, update ? op.skill : mask(op.name), 'pptx') || null;
    if (!prev && update) {
      prev = chat.findOwnSkill(user, op.skill, { format: 'pptx' });
      if (req) skillUpdateGate(chat, meta, req, prev.skill);
    }
    if (prev && prev.skill.agency?.format !== 'pptx') throw fail(`고칠 PPT 기관 서식을 선택해 주세요. (${quote(prev.skill.name)}(${prev.skill.id})은 PPT 기관 서식이 아닙니다)`);
    const renamed = !update && !prev && chat.freeSkillName ? chat.freeSkillName(user, mask(op.name), op.command || null, 'pptx') : null;
    const old = prev?.skill;
    const bundle = prev && update ? await readPptxSkill(prev.archive) : null;
    const copies = [], infos = [], sources = new Map(), hashes = new Map();
    const macros = new Map();
    if (bundle) {
      for (const [i, info] of bundle.manifest.examples.entries()) {
        const original = await bundle.example(i + 1);
        const cleaned = masks.length ? await preparePptxExample(original, maskExample) : null;
        const b = cleaned?.bytes || original;
        copies.push(b); infos.push({ ...info, ...(cleaned?.info || {}), label: mask(info.label), masked: info.masked + (cleaned?.info.masked || 0) });
        hashes.set(sha(b), i + 1);
      }
      for (const m of bundle.manifest.macros) macros.set(mask(m.name), { ...m, name: mask(m.name) });
    }
    async function addSource(key, forMacro = false) {
      if (sources.has(key)) {
        const n = sources.get(key);
        if (!forMacro) delete infos[n - 1].macroSource;
        return n;
      }
      const file = key === 'document' ? { file: io.work, entry: { name: meta.title + '.pptx' } } : office.store._attachmentFile(meta, key);
      // [hwpx-cowork] 2026-12-11 오류 자리 — 어느 source·첨부인지
      const where = key === 'document' ? '이 문서' : `첨부 ${key}`;
      if (!/\.pptx$/i.test(file.entry.name)) throw fail(`예시로 사용할 PPTX 첨부를 선택하세요. (${where} 는 ${quote(mask(file.entry.name))})`);
      const cleaned = await preparePptxExample(await fs.readFile(file.file), maskExample);
      const hash = sha(cleaned.bytes);
      let n = hashes.get(hash);
      if (!n) {
        if (copies.length >= 8 + (bundle?.manifest.examples.length || 0)) throw fail(`PPT 예시는 8개까지 등록할 수 있습니다. (새 예시가 이미 ${copies.length - (bundle?.manifest.examples.length || 0)}개 — ${where}를 더하면 넘습니다)`);
        n = copies.push(cleaned.bytes); hashes.set(hash, n);
        infos.push({ ...cleaned.info, label: mask(file.entry.name.replace(/\.pptx$/i, '')).slice(0, 80) || 'PPT 예시', ...(forMacro ? { macroSource: true } : {}) });
      }
      if (!forMacro) delete infos[n - 1].macroSource;
      sources.set(key, n);
      return n;
    }
    if (!bundle || op.source) {
      const n = await addSource(op.source || 'document');
      if (n !== 1) {
        [copies[0], copies[n - 1]] = [copies[n - 1], copies[0]];
        [infos[0], infos[n - 1]] = [infos[n - 1], infos[0]];
        infos[n - 1].macroSource = true;
        for (const m of macros.values()) m.example = m.example === 1 ? n : m.example === n ? 1 : m.example;
        hashes.set(sha(copies[n - 1]), n); hashes.set(sha(copies[0]), 1);
        sources.set(op.source, 1);
      }
    }
    for (const source of op.examples || []) await addSource(source);
    for (const name of op.remove_macros || []) macros.delete(mask(name));
    const groups = new Map(), seen = new Set();
    for (const [i, m] of (op.macros || []).entries()) {
      // [hwpx-cowork] 2026-12-11 오류 자리 — 어느 매크로인지(macros[i] 이름)
      const at = `macros[${i}] ${quote(mask(m.name))}`;
      if (m.source && m.example) throw fail(`매크로의 source와 example 중 하나를 지정하세요. (${at})`);
      const n = m.source ? await addSource(m.source, true) : m.example || 1;
      if (!copies[n - 1]) throw fail(`예시 ${n}이 없습니다. (${at} — 있는 예시 1~${copies.length}, 새 예시는 examples·source 로 더한다)`);
      const name = mask(m.name);
      if (seen.has(name)) throw fail(`같은 요청에 중복된 매크로 이름이 있습니다. (${at})`);
      seen.add(name);
      if (!groups.has(n)) groups.set(n, []);
      groups.get(n).push({ ...m, name, example: n });
    }
    for (const [n, specs] of groups) {
      let resolved;
      try { resolved = await resolvePptxMacros(copies[n - 1], specs); }
      catch (e) {
        // [hwpx-cowork] 2026-12-11 오류 자리 — 묶어 푼 매크로 가운데 어느 것이 슬라이드·요소를 못 찾았는지 하나씩 다시 풀어 찾는다(실패 길에서만)
        for (const spec of specs.length > 1 ? specs : []) {
          try { await resolvePptxMacros(copies[n - 1], [spec]); }
          catch (one) { throw withWhere(one, `macros[${(op.macros || []).findIndex((x) => mask(x.name) === spec.name)}] ${quote(spec.name)}(예시 ${n} · slide ${quote(spec.slide)})`); }
        }
        throw specs.length === 1 ? withWhere(e, `macros[${(op.macros || []).findIndex((x) => mask(x.name) === specs[0].name)}] ${quote(specs[0].name)}(예시 ${n} · slide ${quote(specs[0].slide)})`) : e;
      }
      for (const m of resolved) macros.set(m.name, m);
    }
    // 고쳐 배우기(skill_update)의 앞 판 예시는 이미 가려져 있어 같은 가림 글자가 다시 걸리지 않는다 — 새 예시를 들일 때만 본다
    const missing = sources.size ? masks.filter(t => !hits.has(t)) : [];
    if (missing.length) throw fail(`가림 글자 ${missing.slice(0, 8).map(t => `「${t}」`).join(', ')}${missing.length > 8 ? ` 외 ${missing.length - 8}개` : ''}는 예시에 없습니다. mask 에는 예시에 실제로 보이는 글자(사람 이름·연락처·메일·회차 날짜 등)를 그대로 줍니다 — "작성자"·"날짜" 같은 분류 이름이 아닙니다. read(view="slides")로 글을 확인한 뒤 다시 저장하세요.`);
    // 갈아 끼운 대표 예시와 매크로 전용 예시는 이를 참조하는 단추가 남아 있을 때만 새 판에도 보관한다.
    const used = new Set([...macros.values()].map(m => m.example));
    const kept = Array.from(infos.keys(), i => i + 1).filter(n => n === 1 || !infos[n - 1].macroSource || used.has(n));
    if (kept.length > 8) throw fail(`PPT 예시는 8개까지 등록할 수 있습니다. (이 판에 남는 예시 ${kept.length}개 — 대표 예시 1개와 매크로가 쓰는 예시${old ? '·앞 판 예시' : ''}; remove_macros 로 안 쓰는 매크로를 빼면 그 예시도 빠진다)`);
    const currentInfos = kept.map(n => infos[n - 1]);
    for (const m of macros.values()) m.example = kept.indexOf(m.example) + 1;
    const macrosOnly = op.macros_only ?? (update && !!old?.macrosOnly);
    if (macrosOnly && !macros.size) throw fail('매크로 묶음에 넣을 슬라이드나 요소를 선택해 주세요.');
    // [hwpx-cowork 2026-12-15] 문서 틀 — 준 영역의 시작 슬라이드가 대표 예시에 있는지 보고 담는다. 주지 않으면 앞 판 틀을 잇는다(대표 예시를 갈아 끼우면 버린다)
    let frame = op.frame ? { ...op.frame, regions: op.frame.regions.map((r) => ({ ...r, name: mask(r.name), ...(r.note ? { note: mask(r.note) } : {}) })) } : (bundle && !op.source ? bundle.manifest.frame : undefined);
    if (op.frame) {
      const ex = await pptxExampleSlides(copies[kept[0] - 1]);
      const have = new Set(ex.slides.map((s) => s.id));
      const bad = op.frame.regions.map((r, i) => [r, i]).filter(([r]) => !have.has(r.from) || (r.to && !have.has(r.to)));
      if (bad.length) throw fail(`frame.regions 의 슬라이드가 대표 예시에 없습니다. (${bad.slice(0, 6).map(([r, i]) => `regions[${i}] ${quote(r.name)} ${r.from}${r.to ? '~' + r.to : ''}`).join(' · ')} — 대표 예시 슬라이드 ${ex.slides[0]?.id}~${ex.slides.at(-1)?.id}, read(view="slides")·read(view="skill_draft") 의 id 를 쓴다)`);
    }
    if (frame === undefined) frame = null;
    const manifest = parsePptxManifest({ version: 1, format: 'pptx', macrosOnly, examples: currentInfos, macros: [...macros.values()], ...(frame ? { frame } : {}) });
    const primary = infos[0], theme = primary.themes?.[0];
    const resources = ['pptx/manifest.json에 예시와 매크로의 위치가 있습니다. 대표 예시는 pptx/example-1.pptx입니다.',
      primary.layouts.slice(0, 12).join(', '),
      theme && [theme.titleFont && '테마 제목 글꼴 ' + theme.titleFont, theme.bodyFont && '테마 본문 글꼴 ' + theme.bodyFont, theme.accents.length && '강조색 ' + theme.accents.join(' ')].filter(Boolean).join(' · '),
      macros.size && '매크로 ' + [...macros.keys()].join(', '),
      frame && '문서 틀(영역) ' + frame.regions.map((r) => r.name).join(' · ') + " — read(view='frame')",
    ].filter(Boolean).join('\n').slice(0, 1700);
    const instructions = mask(op.instructions ?? old?.instructions?.split(RESOURCE_SECTION)[0] ?? DEFAULT_RULE) || DEFAULT_RULE;
    const room = SKILL_LIMITS.instructions - [...instructions].length - RESOURCE_SECTION.length;
    const fields = cleanSkill({ name: renamed?.name || mask(op.name || old.name), command: renamed ? renamed.command : op.command ?? old?.command,
      description: mask(op.description ?? old?.description ?? 'PPT 기관 서식'), mode: 'edit', tags: [...AGENCY_TAGS, 'PPTX'],   // [hwpx-cowork] 2026-12-21 이름을 다시 '기관 서식'(사용자 지시 — 태그도 '기관 서식' 하나)
      instructions: room > 0 ? instructions + RESOURCE_SECTION + [...resources].slice(0, room).join('') : instructions });
    const zip = new JSZip();
    zip.file('SKILL.md', skillMarkdown(fields)); zip.file(pptxManifestPath, JSON.stringify(manifest));
    kept.forEach((n, i) => zip.file(pptxResource(i + 1), copies[n - 1]));
    const archive = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    if (archive.length > 16 * 1048576) throw fail(`스킬 묶음은 16MB까지 저장할 수 있습니다. (${Math.ceil(archive.length / 1048576)}MB — 예시 ${kept.length}개)`);
    await openSkillArchive(archive);
    const buttons = pptxButtons(manifest);
    const result = { macros: buttons, examples: kept.length, skill: { name: fields.name } };
    if (renamed && (renamed.name !== mask(op.name) || (op.command && renamed.command !== normCommand(op.command))))
      result.notes = [`내 skill 에 같은 이름·/명령이 있어 새 skill 을 「${renamed.name}」${renamed.command ? `(/${renamed.command})` : ''} 로 만든다 — skill_save 는 늘 새 skill 이다(기존 skill 의 판은 사용자가 지시에 그 skill 을 적었을 때 skill_update 로만 올린다)`];
    const expectedVersion = op.expected_version ?? old?.version ?? 0;
    if (expectedVersion !== (old?.version ?? 0)) throw new ServiceError('STALE_SKILL', `스킬이 바뀌었습니다. 최신 판을 다시 열어 주세요. (expected_version ${expectedVersion} · 지금 판 ${old?.version ?? 0})`, 409);
    if (dryRun) return { ...result, dry_run: true };
    // 새 skill 에는 만든 요청을 적는다(origin — 같은 요청 안에서만 skill_save 다시 내기·skill_update 가 그 skill 의 판을 올린다)
    const origin = !old && rid != null ? { doc: String(doc), rid, name: mask(op.name) } : null;
    const saved = chat.putSkillVersion(user, fields, { sid: old?.id, newOnly: !old, archive, macros: buttons, expectedVersion,
      agency: pptxAgencyInfo(manifest), extra: { macrosOnly, ...(origin ? { origin } : {}) } });
    result.skill = { id: saved.id, name: saved.name, version: saved.version, previous: saved.previous };
    // [hwpx-cowork] 2026-12-21 E2 PPT 서식 평가(server/pptx-eval.js — Word 와 같은 agency-eval-service afterSave): 뒤에서 평가한다 — 기다리지 않고 막지 않는다(판단 자료)
    try {
      const ev = office.service?.agencyEval?.afterSave?.({ id: saved.id, version: saved.version, archive, macrosOnly, by: user.name, name: saved.name });
      if (ev) result.evaluation = { ...ev, ...(ev.status === 'queued' ? { note: '서식 평가(예시 답변을 빈 덱에 되살려 예시와 슬라이드 영역마다 견줌)를 뒤에서 돌린다 — 사람이 skill 확인 창([확인·예시])의 서식 평가에서 본다' } : {}) };
    } catch { /* 평가는 저장과 무관 */ }
    if (req) { req.agencySkill = result.skill; req.agencySaveHash = opHash; await io.save(); }
    // 묶음 바이트는 결과 파일(요청 첨부 .skill — HWPX runSkillOp 의 addRequestFile 과 같은 뜻)용으로만 — 영수증 JSON 에는 싣지 않는다
    Object.defineProperty(result, 'archive', { value: archive, enumerable: false });
    return result;
  }).catch(e => {
    if (['OfficeError', 'TemplateError', 'SkillError', 'ZodError'].includes(e.name) || e.code === 'SKILL_RESOURCE')
      throw new ServiceError(e.code || 'PPTX_SKILL', e.message, e.status || 400);
    throw e;
  });
}
