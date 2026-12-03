// [hwpx-cowork] 기관 서식 skill — 핵심판(2026-12-03, artifacts/agency-skill-macro-20261203 · tracks/format/CORE.md).
// AI 가 예시 문서를 '학습'해 skill 을 저장하고(skill_save), 사용자의 말로 고친다(skill_update) — MCP v3 edit 의 op(문서는 고치지 않는다).
// 원칙: 수치는 AI 가 내지 않는다 = 예시에서 복사. AI 는 역할 스타일의 이름과 예시 문단 주소(from)만 내고, 서버가 그 문단의 실제 문단·글자 모양으로
// 스타일을 정의한다(engine/agency/style-from.js). 제목 상자·로고·표는 예시 사본(agency/example.hwpx)의 문단 범위를 insert_document {resource, from, to} 로 그대로 끼운다.
// 묶음(.skill) = SKILL.md(AI·사람이 읽는 지침 + 서버가 적는 '예시 자료' 절) + agency/example.hwpx(예시 사본 + 역할 스타일 — 로고 바이트는 여기에만) + agency/manifest.json.
// 저장 = 요청자의 내 skill(server/chat.js putSkillVersion — 같은 이름이면 새 판, 앞 판은 history 에 남김).
import { z } from 'zod';
import JSZip from 'jszip';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync, docBytesSync } from '../engine/toc.js';
import { defineRoleStyles, markRoleParagraphs } from '../engine/agency/style-from.js';
import { skillMarkdown, SKILL_LIMITS } from './chat-skills.js';

export const SKILL_OPS = Object.freeze(['skill_save', 'skill_update']);
export const EXAMPLE_RESOURCE = 'agency/example.hwpx';
const RESOURCE_MAX = 8 * 1048576;
const ARCHIVE_MAX = 16 * 1048576;
const PARA_REF = /^s\d+\/p\d+(?:\/n\d+)*$/;
const styleItem = z.object({ name: z.string().trim().min(1).max(60), from: z.string().regex(PARA_REF) }).strict();
const lines = z.array(z.string().trim().min(1).max(500)).min(1).max(50);
// 숫자 칸 없음 — 모양 값은 서버가 예시 문단에서 읽는다
export const SkillSaveSchema = z.object({
  op: z.literal('skill_save'), name: z.string().trim().min(1).max(SKILL_LIMITS.name), command: z.string().trim().max(SKILL_LIMITS.command).optional(),
  description: z.string().max(SKILL_LIMITS.description).optional(), instructions: z.string().trim().min(1).max(SKILL_LIMITS.instructions),
  styles: z.array(styleItem).max(30).optional(), source: z.string().min(1).max(64).optional(), reason: z.string().max(500).optional(),
}).strict();
export const SkillUpdateSchema = z.object({
  op: z.literal('skill_update'), skill: z.string().trim().min(1).max(60),
  instructions: z.string().trim().min(1).max(SKILL_LIMITS.instructions).optional(),
  append: z.object({ section: z.string().trim().min(1).max(60), lines }).strict().optional(),
  remove: z.object({ section: z.string().trim().min(1).max(60).optional(), lines }).strict().optional(),
  description: z.string().max(SKILL_LIMITS.description).optional(),
  styles: z.array(styleItem).max(30).optional(), source: z.string().min(1).max(64).optional(), reason: z.string().max(500).optional(),
}).strict().refine((o) => o.instructions || o.append || o.remove || o.styles || o.description != null, { message: 'instructions·append·remove·styles·description 가운데 하나는 있어야 합니다' });

export const SKILL_BRIEF = [
  "{op:'skill_save', name, command?, description?, instructions, styles?:[{name, from:'s0/p3'}], source?} — (실험) 지금 문서(또는 source 첨부 HWPX)를 예시로 기관 서식 skill 을 내 skill 로 저장(문서는 그대로). 꼴: read(view='guide', id='skill')",
  "{op:'skill_update', skill, instructions? | append?:{section, lines[]} | remove?:{section?, lines[]}, styles?, source?} — (실험) 내 skill 을 말로 고친 새 판으로. 꼴: read(view='guide', id='skill')",
];

// 2026-12-03 실제 Codex 실행: 모델이 예시를 내려받아 파이썬으로 문단 XML 을 고친 HWPX 를 올려 끼웠다 → 로고·그림·스타일 이름이 빠졌다(역할 스타일 쓰임 0/7)
const FILL_LINE = '넣은 대기 제안(상자·표) 안 주소는 아직 문서에 없다 — 상자 안 글은 넣을 때 insert_document 의 fill 로 바꾸고, 새 표는 table {like:{attachment_id, resource, table}} 로 만든 뒤 칸을 채운다.';
const NO_FILE_LINE = "이 skill 로 쓸 때 HWPX 파일을 직접 만들거나 고쳐 올리지 않는다(로고·그림이 빠지고 스타일 이름이 사라진다) — 상자·표는 insert_document {resource:'agency/example.hwpx', from, to}, 글은 insert {style}.";
export const SKILL_GUIDE = [
  '기관 서식 skill(실험 — v3): 예시 문서를 배워 skill 로 저장하고, 그 skill 로 같은 서식의 문서를 쓴다. 수치(글꼴 크기·여백·선 굵기)는 내지 않는다 — 예시에서 복사된다.',
  '',
  '■ 저장 {op:\'skill_save\', name, command?, description?, instructions, styles?, source?}',
  '· styles:[{name:\'<기관> 1수준\', from:\'s0/p5\'}] — 역할마다 스타일 이름과 그 역할의 예시 문단 주소(글이 있는 문단). 서버가 그 문단의 글꼴·크기·장평·자간·줄 간격·들여쓰기·글머리로 스타일을 만든다.',
  '· source: 예시가 이 문서가 아니라 첨부 HWPX 면 그 aid(없으면 지금 문서). styles 의 from 은 그 예시의 주소다.',
  '· instructions: SKILL.md 본문(마크다운, 20,000자 안). 절 제목은 \'## \'. 권하는 절: ## 역할과 스타일 · ## 구성 요소(예시 문단 범위) · ## 표 규칙 · ## 반드시 쓰는 문구 · ## 문서 뼈대 · ## 쓰는 절차.',
  '· 서버가 SKILL.md 끝에 \'## 예시 자료(서버가 적음)\' 절(묶음 안 example.hwpx 경로·스타일 목록)을 붙이고 agency/example.hwpx(예시 사본 + 역할 스타일)를 넣어 요청자의 내 skill 로 저장한다. 같은 이름이 있으면 새 판(앞 판은 남는다). 결과 .skill 은 이 요청의 결과 파일로도 붙는다.',
  '',
  '■ 고치기 {op:\'skill_update\', skill:\'이름\'|\'/명령\'|\'k…\', instructions?(새 본문) | append?:{section:\'반드시 쓰는 문구\', lines:[\'문서 끝에 「끝.」\']} | remove?:{section?, lines[]}, styles?, source?}',
  '· 요청자의 내 skill 만(공용·기본 제공은 거절). 새 판으로 저장, 앞 판은 남는다. styles 를 주면 예시를 다시 뜬다(source 또는 지금 문서).',
  '',
  '■ 쓰기(이 skill 이 대화에 쓰이면 .skill 이 문서 첨부로 붙는다 — read(view=\'attachments\')의 aid)',
  '1. {op:\'styles\', import:{attachment_id:<.skill aid>, resource:\'agency/example.hwpx\'}, apply_now:true} — 역할 스타일 정의만 문서로 바로 들인다(없는 이름만, 본문은 그대로). 같은 호출에 2 를 함께 내도 된다. insert 의 style 은 다음 호출부터 쓴다.',
  '2. {op:\'insert_document\', after, attachment_id:<.skill aid>, resource:\'agency/example.hwpx\', from, to} — 제목 상자·로고 머리·표처럼 복잡한 덩어리는 예시 문단 범위를 그대로(그림·표 모양째). 다시 그리지 않는다.',
  "   상자 안 글(제목 등)은 넣을 때 바꾼다: fill:[{find:'예시 글 그대로', with:'새 글'}] — 넣은 대기 제안 안 주소는 아직 문서에 없어 뒤에 replace 로 고칠 수 없다.",
  "3. 글은 {op:'insert', after, paragraphs:[{text, style:'<기관> 1수준'}]}. 새 표는 {op:'table', after, like:{attachment_id:<.skill aid>, resource:'agency/example.hwpx', table:'s0/p13'}, rows:[[…]…]} — 예시 표의 선·배경·칸 너비·머리행·칸 글 모양(줄이 많으면 본문 줄 꼴을 이어 씀).",
  '4. SKILL.md 의 \'반드시 쓰는 문구\'를 확인한다(끝 표시·붙임 꼴 등).',
  '',
  '로고 그림은 AI 가 다루지 않는다 — 묶음의 example.hwpx 안에만 있고 insert_document 가 서버에서 옮긴다(첨부 id 만 쓴다).',
  NO_FILE_LINE,
].join('\n');

const folderOf = (k) => (k.command || k.name || 'skill').replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40) || 'skill';
const AUTO_HEAD = '## 예시 자료(서버가 적음)';
const stripAuto = (text) => { const t = String(text || ''); const i = t.indexOf(AUTO_HEAD); return (i < 0 ? t : t.slice(0, i)).trimEnd(); };
/**
 * 2026-12-03(2차 실제 실행 뒤): 구성 요소 범위마다 그 범위의 글과 쓰는 꼴 한 줄 — 지침 글에 적힌 범위('s0/p1..s0/p1'·'s0/p13')를 예시 사본에서 읽는다.
 * 모델이 넣은 상자 안 글을 나중에 replace 로 고치려다(대기 제안 안 주소는 아직 문서에 없다) 상자를 버리고 새로 그린 일이 있어, 넣을 때 fill 로 바꾸는 꼴을 적는다
 */
export function partLines(doc, instructions, styles) {
  const styleRefs = new Set((styles || []).map((s) => s.from).filter((r) => /^s\d+\/p\d+$/.test(r)));   // 본문 글 문단만(칸 문단 's0/p13/n0' 의 표는 구성 요소다)
  const seen = new Set(); const out = [];
  const clip = (t, n = 40) => { const a = [...String(t).replace(/\s+/g, ' ').trim()]; return a.length > n ? `${a.slice(0, n - 1).join('')}…` : a.join(''); };
  const paras = doc.paragraphs({ nested: true });
  for (const m of String(instructions || '').matchAll(/s(\d+)\/p(\d+)(?:\s*(?:\.\.|~|–)\s*(?:s(\d+)\/)?p(\d+))?/g)) {
    const si = Number(m[1]); const a = Number(m[2]); const b = m[4] != null && (m[3] == null || Number(m[3]) === si) ? Number(m[4]) : a;
    const lo = Math.min(a, b); const hi = Math.max(a, b);
    const key = `${si}/${lo}/${hi}`; if (seen.has(key) || out.length >= 30) continue; seen.add(key);
    if (lo === hi && styleRefs.has(`s${si}/p${lo}`)) continue;   // 역할 스타일의 예시 문단(글 문단)은 구성 요소가 아니다
    const sec = doc.sections[si]; if (!sec || !sec.bodyParas[hi]) continue;
    const xml = sec.xml.slice(sec.bodyParas[lo].start, sec.bodyParas[hi].end);
    const tables = (xml.match(/<hp:tbl\b/g) || []).length; const pictures = (xml.match(/<hp:pic\b/g) || []).length;
    const inRange = (ref) => { const mm = /^s(\d+)\/p(\d+)/.exec(ref); return mm && Number(mm[1]) === si && Number(mm[2]) >= lo && Number(mm[2]) <= hi; };
    const texts = [...new Set(paras.filter((p) => inRange(p.ref) && p.text.trim()).map((p) => clip(p.text)))].slice(0, 4);
    const range = `from:'s${si}/p${lo}', to:'s${si}/p${hi}'`;
    const first = texts[0] ? `, fill:[{find:'${texts[0].replace(/…$/, '')}', with:'<새 글>'}]` : '';
    out.push(`- s${si}/p${lo}..s${si}/p${hi}(${[tables ? `표 ${tables}` : '', pictures ? `그림 ${pictures}` : ''].filter(Boolean).join(' · ') || '글'}): ${texts.length ? texts.map((t) => `「${t}」`).join(' ') : '(글 없음)'}`);
    out.push(`  → 그대로 넣기: insert_document {after, attachment_id:<이 skill 첨부>, resource:'${EXAMPLE_RESOURCE}', ${range}${first}}`);
    if (lo === hi && tables === 1 && !pictures) out.push(`  → 같은 모양 새 표: table {after, like:{attachment_id:<이 skill 첨부>, resource:'${EXAMPLE_RESOURCE}', table:'s${si}/p${lo}'}, rows:[[…]…]}`);
  }
  return out;
}

function autoSection(styles, example, parts = []) {
  const out = [AUTO_HEAD, `- 묶음 안 예시: \`${EXAMPLE_RESOURCE}\`(${Math.round(example.length / 1024)}KB) — insert_document {resource:'${EXAMPLE_RESOURCE}', from, to} 의 주소는 이 예시의 주소다.`];
  if (styles.length) out.push(`- 역할 스타일(styles import 로 들인다 — 예시의 역할 문단에도 입혀 두었다): ${styles.map((s) => `「${s.name}」 ← ${s.from}`).join(' · ')}`);
  if (parts.length) out.push('- 구성 요소(예시 범위 — 그 범위의 글과 쓰는 꼴):', ...parts);
  out.push(`- ${FILL_LINE}`);
  out.push(`- ${NO_FILE_LINE}`);
  return out.join('\n');
}

/** 섹션(## 제목) 안에 줄 더하기 / 줄 지우기 */
export function editSections(text, { append, remove } = {}) {
  let t = String(text || '').replace(/\r\n/g, '\n');
  const find = (sec) => { const lines_ = t.split('\n'); const i = lines_.findIndex((l) => l.replace(/^#+\s*/, '').trim() === sec && /^##\s/.test(l)); return { lines_, i }; };
  if (append) {
    const { lines_, i } = find(append.section);
    const add = append.lines.map((l) => (/^\s*[-*·]/.test(l) ? l : `- ${l}`));
    if (i < 0) t = `${t.trimEnd()}\n\n## ${append.section}\n${add.join('\n')}`;
    else {
      let j = i + 1; while (j < lines_.length && !/^##\s/.test(lines_[j])) j++;
      while (j > i + 1 && !lines_[j - 1].trim()) j--;
      lines_.splice(j, 0, ...add); t = lines_.join('\n');
    }
  }
  if (remove) {
    const norm = (l) => l.replace(/^\s*[-*·]\s*/, '').trim();
    const drop = new Set(remove.lines.map(norm));
    const { lines_, i } = remove.section ? find(remove.section) : { lines_: t.split('\n'), i: -1 };
    let end = lines_.length; let start = 0;
    if (remove.section) { if (i < 0) throw Object.assign(new Error(`절 「${remove.section}」 이 없습니다`), { code: 'NO_SECTION' }); start = i + 1; end = i + 1; while (end < lines_.length && !/^##\s/.test(lines_[end])) end++; }
    t = lines_.filter((l, k) => !(k >= start && k < end && drop.has(norm(l)))).join('\n');
  }
  return t;
}

/** 남길 본문 문단(구역·차례): 역할 스타일의 예시 문단 + 지침 글에 적힌 범위 's0/p1..s0/p3'·'s0/p1..p3'·'s0/p5' */
export function keepParagraphs(styles, instructions) {
  const keep = new Set();
  for (const s of styles) { const m = /^s(\d+)\/p(\d+)/.exec(s.from); if (m) keep.add(`${m[1]}/${m[2]}`); }
  for (const m of String(instructions || '').matchAll(/s(\d+)\/p(\d+)(?:\s*(?:\.\.|~|–|-)\s*(?:s(\d+)\/)?p(\d+))?/g)) {
    const si = m[1]; const a = Number(m[2]); const b = m[4] != null && (m[3] == null || m[3] === si) ? Number(m[4]) : a;
    for (let i = Math.min(a, b); i <= Math.max(a, b) && i - Math.min(a, b) < 500; i++) keep.add(`${si}/${i}`);
  }
  return keep;
}
/** keep 밖 본문 문단의 그림(<hp:pic>)을 걷고 안 쓰는 그림 파일을 거둔다 → 걷은 그림 수 */
export function dropPicturesOutside(doc, keep) {
  let n = 0;
  doc.sections.forEach((sec, si) => {
    const paras = sec.bodyParas; let xml = ''; let last = 0;
    paras.forEach((p, i) => {
      if (keep.has(`${si}/${i}`)) return;
      const body = sec.xml.slice(p.start, p.end);
      const next = body.replace(/<hp:pic\b[\s\S]*?<\/hp:pic>/g, () => { n++; return ''; });
      if (next !== body) { xml += sec.xml.slice(last, p.start) + next.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, ''); last = p.end; }
    });
    if (last) sec.load(xml + sec.xml.slice(last));
  });
  const hpf = doc.container.getText('Contents/content.hpf') || '';
  for (const m of hpf.matchAll(/<opf:item\b[^>]*\bid="([^"]+)"[^>]*\bhref="BinData\/[^"]+"/g)) doc.removeUnusedBinary(m[1]);
  return n;
}

/** 예시 사본(변경 추적 수락·메모 지움) — source = 첨부 aid 면 그 HWPX, 아니면 지금 문서 */
async function exampleDoc(service, docId, source) {
  if (source) {
    const { entry, bytes } = await service.getAttachment(docId, source);
    try {
      const d = new HwpxDoc(containerFromBytesSync(bytes)); if (d.changes().length) d.acceptAll();
      for (const m of d.memos().filter((x) => !x.hidden)) { try { d.deleteMemo(m.id); } catch { /* 남은 메모는 그대로 */ } }
      return { doc: d, label: entry.name };
    }
    catch (e) { throw Object.assign(new Error(`첨부 ${source}(${entry.name})는 HWPX 문서가 아닙니다`), { code: 'BAD_DOCUMENT' }); }
  }
  return service._read(docId, async () => {
    const { doc, meta } = await service._load(docId);
    const c = new HwpxDoc(containerFromBytesSync(docBytesSync(doc)));
    if (c.changes().length) c.acceptAll();
    for (const m of c.memos().filter((x) => !x.hidden)) { try { c.deleteMemo(m.id); } catch { /* 남은 메모는 그대로 */ } }
    return { doc: c, label: meta.title || docId };
  });
}

async function buildArchive(k, instructions, exampleBytes, manifest) {
  const zip = new JSZip(); const folder = folderOf(k);
  zip.file(`${folder}/SKILL.md`, skillMarkdown({ ...k, instructions }));
  zip.file(`${folder}/${EXAMPLE_RESOURCE}`, exampleBytes);
  zip.file(`${folder}/agency/manifest.json`, JSON.stringify(manifest, null, 1));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

/** 요청자(요청이 있으면 요청한 사람, 없으면 부른 사람) — skill 은 그 사람의 내 skill 로 저장된다 */
function ownerOf(service, docId, rid, user) {
  let name = user.name;
  if (rid != null) { try { name = service._req(service._metaView(docId), rid)?.by || name; } catch { /* 요청을 못 읽으면 부른 사람 */ } }
  const u = (service.config?.users || []).find((x) => x.name === name);
  return { name, role: u?.role || (name === user.name ? user.role : 'editor') };
}

/**
 * skill op 하나를 처리한다. dryRun 이면 검사·스타일 값 읽기까지만(저장하지 않는다).
 * → { op, skill:{id,name,command,version,previous?}, styles:[{name, from, sizePt?, font?}], example_bytes, archive_bytes, file?:{aid}, dry_run? }
 */
export async function runSkillOp(service, docId, { op, rid = null, dryRun = false }, user, agent) {
  const chat = service.chat;
  if (!chat?.putSkillVersion) throw Object.assign(new Error('이 서버에는 skill 저장소가 없습니다'), { code: 'NO_SKILL_STORE' });
  const owner = ownerOf(service, docId, rid, user);
  let base = null; let archiveOld = null;
  if (op.op === 'skill_update') {
    const found = chat.findOwnSkill(owner, op.skill);
    base = found.skill; archiveOld = found.archive;
  }
  let instructions = op.op === 'skill_save' ? op.instructions : (op.instructions ?? stripAuto(base.instructions));
  if (op.op === 'skill_update' && (op.append || op.remove)) instructions = editSections(stripAuto(instructions), { append: op.append, remove: op.remove });
  instructions = stripAuto(instructions);
  // 예시: save 는 늘 새로 뜬다, update 는 styles·source 를 줄 때만 다시 뜨고 아니면 앞 판의 것
  let exampleBytes; let styles; let source; let dropped = 0; let marked = 0; let parts = [];
  const rebuild = op.op === 'skill_save' || op.styles || op.source;
  if (rebuild) {
    const ex = await exampleDoc(service, docId, op.source);
    const made = service._engine(() => defineRoleStyles(ex.doc, op.styles || []));
    // 예시 사본의 역할 문단(과 같은 모양 문단)에 그 스타일을 입혀 둔다(모양 id 그대로, styleIDRef 만) — 범위를 끼우면 스타일 이름이 따라간다
    marked = service._engine(() => markRoleParagraphs(ex.doc, made));
    parts = service._engine(() => partLines(ex.doc, instructions, op.styles || []));
    exampleBytes = Buffer.from(docBytesSync(ex.doc));
    if (exampleBytes.length > RESOURCE_MAX) {
      // 예시가 자료 한도를 넘으면(큰 붙임 그림 등) 역할 문단·구성 요소 범위(지침 글의 's0/p1..s0/p3' 꼴) 밖 본문 문단의 그림만 걷는다 — 문단 주소는 그대로
      const keep = keepParagraphs(op.styles || [], instructions);
      dropped = service._engine(() => dropPicturesOutside(ex.doc, keep));
      exampleBytes = Buffer.from(docBytesSync(ex.doc));
    }
    styles = made.map((s) => ({ name: s.name, from: s.from, font: s.values.char?.font, sizePt: s.values.char?.sizePt }));
    source = { doc: docId, attachment: op.source || null, label: ex.label };
  } else {
    if (!archiveOld) throw Object.assign(new Error('이 skill 에는 예시 묶음이 없습니다 — styles 와 source(또는 지금 문서)를 함께 주세요'), { code: 'NO_EXAMPLE' });
    const z = await JSZip.loadAsync(archiveOld);
    const f = Object.values(z.files).find((x) => !x.dir && x.name.endsWith(`/${EXAMPLE_RESOURCE}`));
    if (!f) throw Object.assign(new Error('앞 판 묶음에 example.hwpx 가 없습니다'), { code: 'NO_EXAMPLE' });
    exampleBytes = await f.async('nodebuffer');
    const mf = Object.values(z.files).find((x) => !x.dir && x.name.endsWith('/agency/manifest.json'));
    const old = mf ? JSON.parse(await mf.async('string')) : {};
    styles = old.styles || []; source = old.source || null; parts = old.parts || [];
  }
  if (exampleBytes.length > RESOURCE_MAX) throw Object.assign(new Error(`예시 문서가 ${Math.round(exampleBytes.length / 1048576)}MB 로 skill 자료 한도 8MB 를 넘습니다 — 쪽 수를 줄인 예시를 쓰세요`), { code: 'TOO_LARGE' });
  const full = `${instructions}\n\n${autoSection(styles, exampleBytes, parts)}`;
  if ([...full].length > SKILL_LIMITS.instructions) throw Object.assign(new Error(`지침이 ${SKILL_LIMITS.instructions}자를 넘습니다`), { code: 'TOO_LONG' });
  const fields = { name: op.op === 'skill_save' ? op.name : base.name, command: op.op === 'skill_save' ? (op.command || null) : base.command, description: op.description ?? (op.op === 'skill_save' ? '' : base.description), instructions: full, mode: 'edit', tags: ['기관 서식'] };
  const manifest = { schema: 1, kind: 'agency', styles, source, parts, savedAt: new Date().toISOString() };
  const archive = await buildArchive(fields, full, exampleBytes, manifest);
  if (archive.length > ARCHIVE_MAX) throw Object.assign(new Error('skill 묶음이 16MB 를 넘습니다'), { code: 'TOO_LARGE' });
  const out = { op: op.op, styles, example_bytes: exampleBytes.length, archive_bytes: archive.length, ...(dropped ? { pictures_dropped: dropped } : {}), ...(marked ? { styled_paragraphs: marked } : {}) };
  if (dryRun) return { ...out, dry_run: true, skill: { name: fields.name, command: fields.command } };
  const saved = chat.putSkillVersion(owner, fields, { archive, sid: base?.id || null });
  out.skill = { id: saved.id, name: saved.name, command: saved.command, version: saved.version, ...(saved.previous ? { previous: saved.previous } : {}), owner: owner.name };
  if (rid != null) {
    try {
      const f = await service.addRequestFile(docId, { rid, name: `${folderOf(fields)}.skill`, bytes: archive, sourceFileId: `skill:${saved.id}:v${saved.version}` }, user, agent);
      out.file = { aid: String(f.aid) };
    } catch (e) { out.file_error = String(e?.message || e).slice(0, 200); }
  }
  return out;
}
