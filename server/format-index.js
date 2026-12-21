// [hwpx-cowork] 2026-12-10 서식 색인(공용 기관 서식 모음 — 사용자 결정 4 '예', 서식 작업 계획 docs/FORMAT_WORK_PLAN_2026-12-09.md §5.4-1).
// 관리자가 한 번 배워 공용으로 올린 기관 서식 skill(server/chat.js 의 scope 'shared' — 새 권한 체계 없이 있는 공용 skill 을 쓴다)과
// 그 서식의 원천 주소를 이름(+ 다른 이름)과 함께 <dataDir>/formats.json 에 둔다. 지시에 그 이름이 보이면 요청 내용(brief)에
// format_sources:[{name, skill, skill_name, url}] 를 실어 준다 — 웹 검색도 학습도 없이 skill_assign 으로 바로 간다.
// 서버에는 주소와 학습 결과(skill)만 — 양식 파일 자체는 두지 않는다(배포 묶음·공개판·앱에는 이 파일이 없다 = 색인이 빈 채로).
// 기관 서식 기능(config.experiments.agencySkill)이 꺼지면 server/index.js 가 이 모듈을 만들지 않는다(경로·features·brief 칸 모두 없음).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { writeFileAtomic } from './store.js';
import { ServiceError } from './service.js';
import { webFileUrl } from './work-file-download.js';

export const FORMAT_LIMITS = Object.freeze({ entries: 200, name: 40, aliases: 8, url: 2000, note: 200, matches: 3 });
const fail = (code, message, status = 400) => new ServiceError(code, message, status);
const chars = (s) => [...String(s ?? '')].length;
const oneLine = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

/** 맞춰 보기용 글: NFC · 소문자 · 빈칸과 흔한 문장부호를 뺀 것 */
export const PUNCT = String.raw`\s·.,:;!?()[\]{}<>「」『』《》〈〉"'‘’“”` + '`' + String.raw`_\-/\\|~`;   // 문자 집합 [..] 안의 글(server/skill-refs.js 도 쓴다)
export const squash = (s) => String(s ?? '').normalize('NFC').toLowerCase().replace(new RegExp(`[${PUNCT}]+`, 'g'), '');
// [2026-12-10 검토] 맞춤 최소 길이 — 빈칸·부호 뺀 글자 수(한글·영문 모두 3자: 두 글자 이름은 다른 낱말 속에서 너무 쉽게 맞았다)
export const MIN_NAME = 3;
const ASCII = /[a-z0-9]/;
const esc = (c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * 지시 글에 이 이름이 보이는가 → 맞은 길이(0 = 아님). [2026-12-10 검토 고침 — 'GS' 가 'settings' 에, '가상 기관 보도자료' 가 '가상화폐 … 금융기관 보도자료' 에 맞던 오탐]
 * ① 이름 전체: 글자 사이 빈칸·부호를 건너뛰며 이어 맞고(빈칸이 달라도 같은 이름), 이름 끝이 영문·숫자면 그 바깥은 영문·숫자가 아니어야(ASCII 낱말 경계).
 * ② 두 낱말 이상: 낱말마다 지시의 어떤 낱말의 **앞머리**여야(한국어 조사·'대학교' 꼴 — '○○대' ↔ '○○대학교'), 영문 낱말은 그 뒤가 영문·숫자가 아니어야. 차례는 묻지 않는다.
 * 이름(빈칸·부호 뺀 것)이 MIN_NAME 자보다 짧으면 맞추지 않는다
 */
// [hwpx-cowork] 2026-12-20 사용자 지시 — '서식묶음'(새 이름)과 '기관 서식'(옛 이름)을 같은 말로: 별칭 넷(서식묶음·서식 묶음·기관 서식·기관서식)을
// 한 꼴로 바꾼 뒤 견준다('○○부 기관서식' 을 '○○부 서식묶음' 으로 불러도 맞게 — server/skill-refs.js 도 쓴다)
const ALIAS = /기관\s*서식|서식\s*묶음/g;
export const aliasNorm = (s) => String(s ?? '').normalize('NFC').replace(ALIAS, '서식묶음');
export function nameHit(text, name0) {
  const t = aliasNorm(text).toLowerCase();
  const name = aliasNorm(name0);
  const whole = squash(name);
  if (!t.trim() || chars(whole) < MIN_NAME) return 0;
  const cs = [...whole];
  const re = new RegExp(`${ASCII.test(cs[0]) ? '(?<![a-z0-9])' : ''}${cs.map(esc).join(`[${PUNCT}]*`)}${ASCII.test(cs.at(-1)) ? '(?![a-z0-9])' : ''}`, 'u');
  if (re.test(t)) return cs.length;
  const words = String(name).normalize('NFC').toLowerCase().split(new RegExp(`[${PUNCT}]+`)).filter((w) => chars(w) >= 2);
  if (words.length < 2) return 0;
  const tokens = t.split(new RegExp(`[${PUNCT}]+`)).filter(Boolean);
  const hit = (w) => tokens.some((k) => k.startsWith(w) && !(ASCII.test(w.at(-1)) && ASCII.test(k[w.length] || '')));
  return words.every(hit) ? words.reduce((n, w) => n + chars(w), 0) : 0;
}

/** 입력 한 줄 정리·검사 → 저장할 칸 */
export function cleanEntry(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail('INVALID_FORMAT', '서식 항목이 필요합니다');
  const name = oneLine(body.name);
  if (!name) throw fail('INVALID_FORMAT', '서식 이름이 필요합니다');
  if (chars(name) > FORMAT_LIMITS.name) throw fail('INVALID_FORMAT', `서식 이름은 ${FORMAT_LIMITS.name}자까지입니다`);
  const list = Array.isArray(body.aliases) ? body.aliases : String(body.aliases ?? '').split(/[,，\n]/);
  const aliases = [...new Set(list.map(oneLine).filter(Boolean))].filter((a) => squash(a) !== squash(name));
  if (aliases.length > FORMAT_LIMITS.aliases) throw fail('INVALID_FORMAT', `다른 이름은 ${FORMAT_LIMITS.aliases}개까지입니다`);
  if (aliases.some((a) => chars(a) > FORMAT_LIMITS.name)) throw fail('INVALID_FORMAT', `다른 이름은 하나에 ${FORMAT_LIMITS.name}자까지입니다`);
  let url = oneLine(body.url) || null;
  if (url) {
    if (chars(url) > FORMAT_LIMITS.url) throw fail('INVALID_FORMAT', `원천 주소는 ${FORMAT_LIMITS.url}자까지입니다`);
    try { url = webFileUrl(url).href; } catch { throw fail('INVALID_FORMAT', '원천 주소는 공개 http·https 주소여야 합니다(내부·사설 주소는 받지 않습니다)'); }
  }
  const skill = body.skill == null || body.skill === '' ? null : String(body.skill).trim();
  if (skill && !/^k[0-9a-f]{6,40}$/i.test(skill)) throw fail('INVALID_FORMAT', 'skill 은 공용 기관 서식 skill 의 id 입니다');
  const note = oneLine(body.note);
  if (chars(note) > FORMAT_LIMITS.note) throw fail('INVALID_FORMAT', `메모는 ${FORMAT_LIMITS.note}자까지입니다`);
  if (!skill && !url) throw fail('INVALID_FORMAT', 'skill 이나 원천 주소 가운데 하나는 있어야 합니다');
  const short = [name, ...aliases].find((n) => chars(squash(n)) < MIN_NAME);
  if (short != null) throw fail('INVALID_FORMAT', `「${short}」 — 이름·다른 이름은 빈칸·부호를 빼고 ${MIN_NAME}자 이상이어야 지시 글에서 찾습니다`);
  return { name, aliases, skill, url, note };
}

/**
 * @param {{ config: { dataDir: string }, chat: object }} deps — chat = server/chat.js createChat 결과(공용 skill 목록·보기·공용으로 올리기)
 */
export function createFormatIndex({ config, chat }) {
  const file = path.join(config.dataDir, 'formats.json');
  function read() {
    let raw = null;
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const formats = Array.isArray(raw?.formats) ? raw.formats.filter((f) => f && typeof f.id === 'string' && f.name) : [];
    return { revision: Number(raw?.revision) || 0, formats };
  }
  function write(state) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeFileAtomic(file, JSON.stringify({ revision: state.revision, formats: state.formats }, null, 1));
  }
  const admin = (user) => { if (user?.role !== 'admin') throw fail('ADMIN_REQUIRED', '관리자만 기관 서식 모음을 고칠 수 있습니다', 403); };
  const same = (state, revision) => { if (revision != null && Number(revision) !== state.revision) throw fail('CONFIG_CHANGED', '다른 곳에서 기관 서식 모음이 바뀌었습니다. 다시 읽은 뒤 저장하세요.', 409); };
  /** 이 사람에게 보이는 skill 하나(보기) — 없거나 볼 수 없으면 null */
  const skillOf = (sid, user) => { if (!sid) return null; try { return chat.getSkill(sid, user); } catch { return null; } };
  /** 고를 수 있는 skill: 공용 기관 서식 skill + 관리자 자신의 기관 서식 skill(고르면 공용으로 올린다) */
  const choosable = (user) => (chat.listSkills(user) || []).filter((k) => k.agency && !k.macrosOnly && k.scope !== 'builtin' && (k.scope === 'shared' || k.mine));
  /** 화면용 한 줄: 연결한 skill 의 지금 상태(지워짐·공용 아님) */
  function view(f, user) {
    const k = skillOf(f.skill, user);
    const skill = f.skill ? (k ? { id: k.id, name: k.name, shared: k.scope === 'shared', format: k.agency?.format || 'hwpx' } : { id: f.skill, missing: true }) : null;
    return { id: f.id, name: f.name, aliases: f.aliases || [], skill, url: f.url || null, note: f.note || '', by: f.by || null, at: f.at || null };
  }
  function list(user) {
    admin(user);
    const state = read();
    return { revision: state.revision, formats: state.formats.map((f) => view(f, user)),
      skills: choosable(user).map((k) => ({ id: k.id, name: k.name, shared: k.scope === 'shared', format: k.agency?.format || 'hwpx' })), limits: FORMAT_LIMITS };
  }
  /** 고른 skill 확인 — 공용 기관 서식 skill 이거나 관리자 자신의 기관 서식 skill 이어야 한다 → 그 skill(공용으로 올릴지는 부른 쪽이 scope 로 본다) */
  function checkSkill(user, sid) {
    const k = choosable(user).find((x) => x.id === sid);
    if (!k) throw fail('NO_SKILL', `공용으로 쓸 수 있는 기관 서식 skill 이 아닙니다 — 기관 서식 skill(관리자가 만든 것 또는 공용)을 고르세요(받은 skill ${String(sid).slice(0, 40)})`, 404);
    return k;
  }
  function save(user, body, revision) {
    admin(user);
    const entry = cleanEntry(body);
    const state = read(); same(state, revision);
    const id = body?.id ? String(body.id) : null;
    const old = id ? state.formats.find((f) => f.id === id) : null;
    if (id && !old) throw fail('NO_FORMAT', `그 서식 항목이 없습니다(받은 id ${id.slice(0, 40)} — 목록을 다시 읽는다)`, 404);
    const keys = new Set([entry.name, ...entry.aliases].map(squash));
    const clash = state.formats.find((f) => f.id !== id && [f.name, ...(f.aliases || [])].some((n) => keys.has(squash(n))));
    if (clash) throw fail('DUPLICATE_FORMAT', `같은 이름이 이미 「${clash.name}」 항목에 있습니다`, 409);
    if (!old && state.formats.length >= FORMAT_LIMITS.entries) throw fail('TOO_MANY', `기관 서식 모음은 ${FORMAT_LIMITS.entries}개까지입니다`, 409);
    // [2026-12-10 검토] 연결한 skill 은 고치기 때도(같은 skill 이어도) 지금 고를 수 있는지 다시 본다 — 그새 공용에서 내려갔으면 다시 공용으로.
    //   차례: 확인 → 색인 쓰기 → 공용으로 올리기(이 색인은 모든 사람의 요청에 실리므로). 올리기가 실패하면 색인을 앞 판으로 되돌린다(공용만 남거나 색인만 남지 않게)
    const skill = entry.skill ? checkSkill(user, entry.skill) : null;
    const prev = { revision: state.revision, formats: state.formats };
    const at = new Date().toISOString();
    const next = { id: old?.id || `f${crypto.randomBytes(5).toString('hex')}`, ...entry, by: user.name, at };
    state.formats = old ? state.formats.map((f) => (f.id === old.id ? next : f)) : [...state.formats, next];
    state.revision += 1; write(state);
    if (skill && skill.scope !== 'shared') {
      try { chat.updateSkill(user, skill.id, { scope: 'shared' }); } catch (e) { write(prev); throw e; }
    }
    return list(user);
  }
  function remove(user, id, revision) {
    admin(user);
    const state = read(); same(state, revision);
    if (!state.formats.some((f) => f.id === String(id))) throw fail('NO_FORMAT', `그 서식 항목이 없습니다(받은 id ${String(id).slice(0, 40)} — 목록을 다시 읽는다)`, 404);
    state.formats = state.formats.filter((f) => f.id !== String(id));
    state.revision += 1; write(state);
    return list(user);
  }
  /**
   * 지시 글에 이름이 보이는 항목 → brief 의 format_sources(맞은 길이 차례, 3개까지).
   * skill 은 요청자에게 보이고 그 문서 종류(hwpx·pptx)의 기관 서식일 때만 싣는다(지워졌거나 공용에서 내려간 것은 주소만). 둘 다 없으면 뺀다.
   * assignedSkill = 이 문서에 이미 지정된 기관 서식 skill id(같으면 assigned:true)
   */
  function match(text, user, { kind = 'hwpx', assignedSkill = null } = {}) {
    if (!String(text || '').trim()) return [];
    const { formats } = read();
    if (!formats.length) return [];
    const hits = [];
    for (const f of formats) {
      const score = Math.max(...[f.name, ...(f.aliases || [])].map((n) => nameHit(text, n)));
      if (score > 0) hits.push({ f, score });
    }
    hits.sort((a, b) => b.score - a.score);
    const out = [];
    for (const { f } of hits) {
      const k = skillOf(f.skill, user);
      const ok = k && k.agency && k.scope === 'shared' && (k.agency.format || 'hwpx') === kind ? k : null;
      if (!ok && !f.url) continue;
      out.push({ name: f.name, ...(ok ? { skill: ok.id, skill_name: ok.name } : {}), ...(f.url ? { url: f.url } : {}), ...(ok && ok.id === assignedSkill ? { assigned: true } : {}) });
      if (out.length >= FORMAT_LIMITS.matches) break;
    }
    return out;
  }
  return { file, read, list, save, remove, match, todo: formatSourcesTodo };
}

/** brief 의 할 일 한 줄(format_sources 가 있을 때만 — 사실과 하는 법). 이미 지정된 것만이면 빈 글 */
export function formatSourcesTodo(sources, { kind = 'hwpx' } = {}) {
  const open = (sources || []).filter((s) => !s.assigned);
  if (!open.length) return '';
  // [2026-12-10] office PPTX(server/office-mcp.js 의 요청 내용): skill_assign op 가 없다 — 원천 주소는 받아서 applyTemplate, skill 지정은 편집기에서 사람이
  if (kind === 'pptx') {
    return [
      'format_sources 는 지시에 든 이름과 맞는 공용 기관 서식(관리자가 배워 둔 것)이다.',
      open.some((s) => s.url) ? "url 은 그 서식의 원천 주소다 — save_result_file {url} 로 받은 PPTX 는 op applyTemplate(read(view='guide', id='applyTemplate'))로 들인다." : '',
      open.some((s) => s.skill) ? 'skill 항목은 편집기 [기관 서식]에서 이 문서에 지정하는 기관 서식이다(지정은 사람이 한다 — 지정되면 그 지침이 요청 내용에 실린다).' : '',
    ].filter(Boolean).join(' ');
  }
  const withSkill = open.find((s) => s.skill);
  // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — '쓰기' 절을 가리키면서 통째 안내(id='skill')로 보내던 것 → 쓰기 장면 절(id='skill:write')
  return [
    `format_sources 는 지시에 든 이름과 맞는 공용 기관 서식(관리자가 배워 둔 것)이다.`,
    withSkill ? `skill 이 있으면 첫 edit 에 {op:'skill_assign', skill:'${withSkill.skill}'} 로 이 문서에 지정하고 read(view='guide', id='skill:write')('쓰기' 절)대로 고친다 — 서식 파일 찾기·학습 없이 바로 쓰는 길이다.` : '',
    open.some((s) => !s.skill && s.url) ? 'skill 이 없는 항목의 url 은 그 서식의 원천 주소다(save_result_file {url} 로 받는다).' : '',
  ].filter(Boolean).join(' ');
}
