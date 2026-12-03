// 문서 대화의 skill(2026-11-29): 기본 제공 · 공용 · 내 skill. 저장·가져오기(.skill·SKILL.md)·내보내기의 꼴 규칙.
// skill 하나 = 이름 · /명령 · 설명 · 지침(AI 가 따를 글 — chat.instructions 에 들어간다) · 시작 문장(입력 칸에 채울 글) · 기본 모드 · 태그,
// 가져온 .skill 이면 원본 묶음(참조 자료 — 대화에 쓰면 그 문서의 첨부로 붙여 read_skill_resource 로 읽힌다).
import JSZip from 'jszip';
import { openSkillArchive } from './skill-archive.js';
import { agencySkillOn } from './agency-flag.js';

export const SKILL_MODES = Object.freeze(['ask', 'edit', 'review']);
export const SKILL_LIMITS = Object.freeze({ name: 40, command: 20, description: 300, instructions: 20000, starter: 2000, tags: 8, tag: 20 });
const COMMAND_RE = /^[0-9a-z가-힣_-]{1,20}$/u;

export class SkillError extends Error {
  constructor(message, code = 'INVALID_SKILL', status = 400) { super(message); this.code = code; this.status = status; }
}

/** 기본 제공 skill — 고칠 수 없다(복사해서 내 skill 로 고친다). id 는 'b:' 로 시작 */
export const BUILTIN_SKILLS = Object.freeze([
  {
    id: 'b:proofread', command: '교정', name: '맞춤법·띄어쓰기 교정', mode: 'edit', tags: ['교정'],
    description: '맞춤법·띄어쓰기·문장부호만 고칩니다. 내용과 문체는 그대로 둡니다.',
    instructions: '- 맞춤법·띄어쓰기·문장부호·오탈자만 고친다. 내용·순서·문체·용어 선택은 바꾸지 않는다.\n- 고칠 곳마다 바꿈 제안 하나로 낸다(문장 전체를 다시 쓰지 않는다).\n- 표기 기준은 국립국어원 한글 맞춤법·표준어 규정. 고유명사·법령 이름·인용문은 원문 그대로 둔다.\n- 답에는 고친 곳 수와 대표 예 두세 개만 적는다.',
    starter: '{{대상}}의 맞춤법과 띄어쓰기를 고쳐 줘',
  },
  {
    id: 'b:summary', command: '요약', name: '요약', mode: 'ask', tags: ['읽기'],
    description: '문서나 고른 글의 핵심을 개조식으로 요약해 답합니다. 문서는 고치지 않습니다.',
    instructions: '- 대상 글만 근거로 요약한다. 없는 내용·수치를 더하지 않는다.\n- 개조식 3~7줄, 줄마다 한 가지 핵심. 수치·기한·담당은 빠뜨리지 않는다.\n- 맨 끝에 한 줄로 "확인 필요:" 항목(근거가 약하거나 앞뒤가 다른 곳)을 적는다(없으면 생략).',
    starter: '{{대상}}을 핵심만 5줄로 요약해 줘',
  },
  {
    id: 'b:bullets', command: '개조식', name: '개조식으로 바꾸기', mode: 'edit', tags: ['문체'],
    description: '서술형 문장을 보고서 개조식(…함·…임)으로 바꿉니다.',
    instructions: '- 서술형 문장을 개조식으로 바꾼다: 끝맺음은 명사형(…함·…임·…됨), 한 줄에 한 가지 내용.\n- 문서에 이미 쓰는 글머리(○·-·□ 등)와 들여쓰기 수준을 따른다. 새 글머리 체계를 만들지 않는다.\n- 내용·수치는 그대로 두고 말투만 바꾼다.',
    starter: '{{대상}}을 개조식으로 바꿔 줘',
  },
  {
    id: 'b:official', command: '공문체', name: '공문서 문체로 다듬기', mode: 'edit', tags: ['문체'],
    description: '공문서·보고서에 맞게 문장을 간결하고 정확하게 다듬습니다.',
    instructions: '- 공문서 작성 원칙(정확·간결·쉬움)에 맞춰 다듬는다: 불필요한 수식어·중복 표현 삭제, 주어와 서술어 호응, 피동 남용 줄이기.\n- 문서 전체의 높임·끝맺음(…함/…합니다)을 지금 쓰는 쪽으로 통일한다.\n- 뜻이 바뀌는 고침은 하지 않는다. 바뀌는 곳마다 이유를 짧게 단다.',
    starter: '{{대상}}을 공문서 문체로 다듬어 줘',
  },
  {
    id: 'b:plain', command: '쉬운말', name: '쉬운 우리말로', mode: 'edit', tags: ['문체'],
    description: '어려운 한자어·외래어·행정 용어를 쉬운 말로 바꿉니다.',
    instructions: '- 어려운 한자어·외래어·행정 용어를 쉬운 우리말로 바꾼다(예: 제고 → 높임, 수립 → 세움, 니즈 → 요구).\n- 법령·제도 이름처럼 바꾸면 뜻이 달라지는 말은 그대로 두고, 처음 나올 때만 괄호로 풀이를 붙인다.\n- 바꾼 낱말 목록을 답에 적는다.',
    starter: '{{대상}}의 어려운 말을 쉬운 말로 바꿔 줘',
  },
  {
    id: 'b:review', command: '검토', name: '내용 검토 의견', mode: 'review', tags: ['검토'],
    description: '사실·수치·논리·일관성을 검토해 의견 메모로 남깁니다. 글은 고치지 않습니다.',
    instructions: '- 글을 고치지 않고 검토 의견을 메모로 그 자리에 남긴다.\n- 볼 것: 수치·날짜의 앞뒤 일치, 근거 없는 단정, 용어 불일치, 빠진 항목(목적·근거·일정·예산·담당), 논리 비약.\n- 의견마다 무엇이 문제인지와 고치는 방향을 한두 문장으로 쓴다. 사소한 표기 문제는 모아 한 메모로.\n- 답에는 중요한 것부터 의견 수와 핵심을 적는다.',
    starter: '{{대상}}을 검토하고 의견을 메모로 남겨 줘',
  },
  {
    id: 'b:table', command: '표로', name: '표로 정리', mode: 'edit', tags: ['구성'],
    description: '고른 내용을 표로 정리하는 새 표를 제안합니다.',
    instructions: '- 대상 글의 항목을 비교·정리하기 좋은 표로 만든다(첫 행은 머리 행). 원문 내용·수치만 쓴다.\n- 문서에 비슷한 표가 있으면 그 표의 꼴(열 구성·캡션 꼴)을 따른다.\n- 표는 대상 문단 바로 뒤에 넣고, 원문 문단은 지우지 않는다(지울지는 사용자가 정한다).',
    starter: '{{대상}}을 표로 정리해 줘',
  },
  {
    id: 'b:translate', command: '번역', name: '영어로 번역', mode: 'ask', tags: ['읽기'],
    description: '고른 글을 영어로 번역해 답합니다. 문서는 고치지 않습니다.',
    instructions: '- 대상 글을 자연스러운 업무용 영어로 번역해 답에 쓴다. 문서는 고치지 않는다.\n- 기관·제도 이름은 공식 영문 명칭이 확실할 때만 쓰고, 아니면 로마자 표기 뒤 괄호로 뜻을 단다.',
    starter: '{{대상}}을 영어로 번역해 줘',
  },
].map((k) => Object.freeze({ ...k, scope: 'builtin', owner: null, archive: null, version: 1, uses: 0, createdAt: null, updatedAt: null })));
// [hwpx-cowork] 2026-12-03 기관 서식 skill(v3 실험 — server/agency-flag.js 가 켰을 때만 목록에 보인다). 꺼지면 기본 제공 목록은 기능 전 그대로
export const AGENCY_BUILTIN_SKILLS = Object.freeze([
  // [hwpx-cowork] 2026-12-03 기관 서식 skill 핵심판(server/agency-skill.js): 예시 문서를 배워 skill 로 저장하는 절차. 수치는 내지 않고 예시 문단 주소만 고른다
  {
    id: 'b:agency-learn', command: '서식학습', name: '기관 서식 skill 만들기', mode: 'edit', tags: ['기관 서식'],
    description: '지금 문서를 예시로 이 기관의 서식(역할 스타일·제목 상자·표·확정 문구)을 배워 내 skill 로 저장합니다. 문서는 고치지 않습니다.',
    instructions: [
      '- 이 문서는 예시다. 문서를 고치지 않고 edit 의 skill_save 하나로 끝낸다(꼴: read(view=\'guide\', id=\'skill\')). 수치(크기·여백·선 굵기·색)는 쓰지 않는다 — 서버가 예시에서 복사한다.',
      '- 볼 것(읽기 보기): ① 용지·여백·머리말/꼬리말/바탕쪽 — read(view=\'page\') ② 역할 문단의 글꼴·크기·장평·자간·줄 간격·들여쓰기·글머리 — read(view=\'format\', at=문단) 와 view=\'styles\' ③ 표의 선·배경·머리행·칸 여백·칸 글 모양 — view=\'tables\'·\'format\' ④ 제목 상자·로고 머리 = 대개 문서 맨 앞 표 + 칸 안 그림 — view=\'objects\'·\'figures\' ⑤ 반드시 쓰는 문구·끝 표시·붙임 꼴·날짜 꼴 — 본문 글.',
      '- 역할(있는 것만): 제목·소제목·1수준(□ 등)·2수준(○)·3수준(-)·4수준·주석(*)·참고(※)·본문·요약·표 머리·표 본문·붙임. 역할마다 그 역할의 대표 예시 문단 하나(글이 있는 문단)를 골라 styles:[{name:\'<기관 이름> 1수준\', from:\'s0/p5\'}]. 표 머리·표 본문은 칸 문단 주소(s0/p13/n0 꼴)도 된다.',
      '- 구성 요소(제목 상자·로고 머리·요약 상자·결재란·기관 표)는 예시의 본문 문단 범위로 instructions 에 적는다: 「제목 상자 = s0/p1..s0/p1」. 쓸 때 insert_document {resource:\'agency/example.hwpx\', from, to} 로 그대로 넣는다 — 다시 그리라고 적지 않는다.',
      '- instructions(SKILL.md 본문) 절: ## 역할과 스타일(역할 ↔ 스타일 이름 ↔ 글머리 기호) · ## 구성 요소(이름 = 문단 범위, 넣을 자리) · ## 표 규칙(예시 표 범위, 머리행·단위 줄·열 구성) · ## 반드시 쓰는 문구(예시에 늘 나오는 고정 문구·끝 표시) · ## 문서 뼈대(차례) · ## 쓰는 절차.',
      '- ## 쓰는 절차 에 넣을 틀: 1) {op:\'styles\', import:{attachment_id:<이 skill 첨부>, resource:\'agency/example.hwpx\'}, apply_now:true} 2) 제목 상자 등은 insert_document {resource, from, to}(1 과 한 호출에) 3) 다음 호출에서 글은 insert {style:\'역할 스타일\'} 4) 표는 예시 표 범위를 넣고 replace·table_edit 로 칸을 채운다 5) 반드시 쓰는 문구 확인.',
      '- 예시 글(이름·숫자·내용)은 지침에 옮겨 적지 않는다. 이름은 사용자가 준 것, 없으면 \'<기관> 서식\'.',
    ].join('\n'),
    starter: '이 문서를 예시로 기관 서식 skill 을 만들어 줘. 이름: ',
  },
].map((k) => Object.freeze({ ...k, scope: 'builtin', owner: null, archive: null, version: 1, uses: 0, createdAt: null, updatedAt: null })));
/** 지금 보이는 기본 제공 skill — 기관 서식 skill 이 켜졌으면 /서식학습 까지 */
export const builtinSkills = () => (agencySkillOn() ? [...BUILTIN_SKILLS, ...AGENCY_BUILTIN_SKILLS] : BUILTIN_SKILLS);

const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const clipTo = (s, n) => [...s].slice(0, n).join('');

/** /명령 꼴 정리: 앞 '/'·공백을 걷고 소문자로. 빈 값이면 null */
export function normCommand(v) {
  const c = str(v).trim().replace(/^\/+/, '').replace(/\s+/g, '').toLowerCase();
  return c || null;
}

/**
 * skill 입력 정리·검사. partial = 고치기(준 칸만). 결과는 저장할 칸만 담은 새 객체
 * @returns {{ name?, command?, description?, instructions?, starter?, mode?, tags? }}
 */
export function cleanSkill(body, { partial = false } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new SkillError('skill 내용이 필요합니다');
  const out = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
  if (!partial || has('name')) {
    const name = str(body.name).replace(/\s+/g, ' ').trim();
    if (!name) throw new SkillError('skill 이름이 필요합니다');
    if ([...name].length > SKILL_LIMITS.name) throw new SkillError(`skill 이름은 ${SKILL_LIMITS.name}자까지입니다`);
    out.name = name;
  }
  if (!partial || has('command')) {
    const c = normCommand(body.command);
    if (c && !COMMAND_RE.test(c)) throw new SkillError('명령은 한글·영문 소문자·숫자·_·- 로 20자까지입니다(띄어쓰기 없이)');
    out.command = c;
  }
  if (!partial || has('description')) {
    const d = str(body.description).trim();
    if ([...d].length > SKILL_LIMITS.description) throw new SkillError(`설명은 ${SKILL_LIMITS.description}자까지입니다`);
    out.description = d;
  }
  if (!partial || has('instructions')) {
    const t = str(body.instructions).replace(/\r\n/g, '\n').trim();
    if ([...t].length > SKILL_LIMITS.instructions) throw new SkillError(`지침은 ${SKILL_LIMITS.instructions}자까지입니다`);
    out.instructions = t;
  }
  if (!partial || has('starter')) {
    const t = str(body.starter).replace(/\r\n/g, '\n').trim();
    if ([...t].length > SKILL_LIMITS.starter) throw new SkillError(`시작 문장은 ${SKILL_LIMITS.starter}자까지입니다`);
    out.starter = t;
  }
  if (!partial || has('mode')) {
    const m = body.mode == null || body.mode === '' ? null : str(body.mode);
    if (m != null && !SKILL_MODES.includes(m)) throw new SkillError('기본 모드는 ask·edit·review 중 하나입니다');
    out.mode = m;
  }
  if (!partial || has('tags')) {
    const list = Array.isArray(body.tags) ? body.tags : str(body.tags).split(/[,，]/);
    const tags = [...new Set(list.map((t) => clipTo(str(t).trim().replace(/^#/, ''), SKILL_LIMITS.tag)).filter(Boolean))];
    if (tags.length > SKILL_LIMITS.tags) throw new SkillError(`태그는 ${SKILL_LIMITS.tags}개까지입니다`);
    out.tags = tags;
  }
  if (!partial && !out.instructions && !out.starter) throw new SkillError('지침이나 시작 문장 중 하나는 있어야 합니다');
  return out;
}

/** SKILL.md 앞머리(--- name: … description: … ---)와 본문 */
export function parseSkillMarkdown(text) {
  const src = str(text).replace(/^﻿/, '').replace(/\r\n/g, '\n');
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(src);
  const meta = {};
  let body = src;
  if (m) {
    body = m[2];
    for (const line of m[1].split('\n')) {
      const kv = /^([A-Za-z_-]+)\s*:\s*(.*)$/.exec(line);
      if (kv) meta[kv[1].toLowerCase()] = kv[2].trim().replace(/^["']|["']$/g, '');
    }
  }
  // 우리가 내보낸 꼴의 '## 시작 문장' 절은 starter 로 되돌린다
  let starter = '';
  const sm = /\n## 시작 문장\n+([\s\S]*?)(?=\n## |\s*$)/.exec(`\n${body}`);
  if (sm) { starter = sm[1].trim(); body = `\n${body}`.replace(sm[0], '').trim(); }
  const tags = meta.tags ? meta.tags.replace(/^\[|\]$/g, '').split(',').map((t) => t.trim()).filter(Boolean) : [];
  return {
    name: meta.name || '', description: meta.description || '', command: meta.command || null,
    mode: SKILL_MODES.includes(meta.mode) ? meta.mode : null, tags, instructions: body.trim(), starter,
  };
}

/** skill → SKILL.md 글(앞머리 + 지침 + 시작 문장 절) */
export function skillMarkdown(k) {
  const esc = (s) => str(s).replace(/\n/g, ' ');
  const head = ['---', `name: ${esc(k.name)}`, `description: ${esc(k.description)}`];
  if (k.command) head.push(`command: ${k.command}`);
  if (k.mode) head.push(`mode: ${k.mode}`);
  if (k.tags?.length) head.push(`tags: [${k.tags.map(esc).join(', ')}]`);
  head.push('---', '');
  return `${head.join('\n')}${str(k.instructions).trim()}\n${k.starter ? `\n## 시작 문장\n\n${k.starter.trim()}\n` : ''}`;
}

/**
 * 올린 파일에서 skill 내용 뽑기: .skill(zip — SKILL.md 하나) 또는 .md(SKILL.md 글 그대로)
 * @returns {{ fields, archive: Buffer|null }}
 */
export async function importSkillFile(name, bytes) {
  const lower = str(name).toLowerCase();
  if (!bytes || !bytes.length) throw new SkillError('빈 파일입니다');
  if (bytes.length > 16 * 1048576) throw new SkillError('skill 파일은 16MB까지 가져올 수 있습니다', 'TOO_LARGE', 413);
  let parsed; let archive = null;
  if (lower.endsWith('.md') || lower.endsWith('.txt')) {
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new SkillError('UTF-8 글 파일이 아닙니다'); }
    parsed = parseSkillMarkdown(text);
  } else {
    let main;
    try { const zip = await openSkillArchive(bytes); main = await zip.read('SKILL.md'); } catch (e) { throw new SkillError(e?.code === 'SKILL_RESOURCE' ? e.message : '.skill(zip) 파일을 열 수 없습니다'); }
    parsed = parseSkillMarkdown(main.text);
    archive = Buffer.from(bytes);
  }
  const base = str(name).replace(/\.(skill|zip|md|txt)$/i, '').replace(/^SKILL$/i, '').trim();
  const fields = {
    name: clipTo((parsed.name || base || '가져온 skill').trim(), SKILL_LIMITS.name),
    command: normCommand(parsed.command) && COMMAND_RE.test(normCommand(parsed.command)) ? normCommand(parsed.command) : null,
    description: clipTo(parsed.description, SKILL_LIMITS.description),
    instructions: clipTo(parsed.instructions, SKILL_LIMITS.instructions),
    starter: clipTo(parsed.starter, SKILL_LIMITS.starter),
    mode: parsed.mode, tags: parsed.tags.slice(0, SKILL_LIMITS.tags).map((t) => clipTo(t, SKILL_LIMITS.tag)),
  };
  if (!fields.instructions && !fields.starter) throw new SkillError('SKILL.md 에 지침 글이 없습니다');
  return { fields, archive };
}

/** 내보낼 .skill(zip): 원본 묶음이 있으면 그 파일들 + 지금 SKILL.md, 없으면 SKILL.md 하나. 폴더 이름은 명령 또는 이름 */
export async function exportSkillArchive(k, archiveBytes = null) {
  const folder = (k.command || k.name || 'skill').replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40) || 'skill';
  const out = new JSZip();
  if (archiveBytes) {
    const src = await JSZip.loadAsync(archiveBytes);
    const files = Object.values(src.files).filter((f) => !f.dir);
    const main = files.find((f) => /(^|\/)SKILL\.md$/i.test(f.name));
    const root = main ? main.name.slice(0, main.name.lastIndexOf('/') + 1) : '';
    for (const f of files) {
      if (!f.name.startsWith(root) || f === main) continue;
      out.file(`${folder}/${f.name.slice(root.length)}`, await f.async('nodebuffer'));
    }
  }
  out.file(`${folder}/SKILL.md`, skillMarkdown(k));
  return out.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
