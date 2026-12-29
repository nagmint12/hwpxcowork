// 문서 대화(채팅, 2026-11-29 — docs/CHAT_2026-11-29.md): 문서마다 대화 기록, 대화 한 차례 = AI 요청 하나.
// · 대화는 <dataDir>/chat/threads/<문서 해시>/<대화 id>.json(주인 것 — shared 면 그 문서를 볼 수 있는 사람이 읽기만)
// · 요청에는 가리키는 값만 둔다: r.chat = { thread, turn, mode, memo } — 앞 대화·지침은 이 파일에서 읽어 요청 내용(brief)의 chat 에 싣는다
//   (meta.json 은 문서 열기의 뜨거운 길이라 대화 글을 넣지 않는다 — docs/OPEN_PERF_2026-11-24.md)
// · AI 의 답은 그 요청의 aiSummary(edit 의 done·finish 의 summary)다. 제안·메모는 보통 요청처럼 그 요청에 붙는다
// · 기본 프롬프트는 네 겹: 조직(관리자) → 내 기본 → 이 문서(문서 편집자) → 이 대화, 그 뒤에 고른 skill 지침·답변 방식
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { writeFileAtomic } from './store.js';
import { removeFile } from './fs-safe.js';
import { ServiceError } from './service.js';
import { builtinSkills, SkillError, cleanSkill, importSkillFile, exportSkillArchive, normCommand, SKILL_LIMITS, hasAgencyTag } from './chat-skills.js';   // [2026-12-20] hasAgencyTag = 태그 '서식묶음'·'기관 서식'(별칭 넷)
import { agencySkillOn } from './agency-flag.js';
import { retireWritingText } from './retired-writing.js';
import { currentSkillText } from './agency-frame.js';   // [hwpx-cowork] 2026-12-22 지침의 '문서 틀' 줄 = read(view='frame') 의 영역 번호
import { squash } from './format-index.js';
import { findSkillRefs, similarSkills, splitSkillKey } from './skill-refs.js';
import { pptxAgencyInfo, pptxButtons, pptxBuiltin, readPptxSkill } from './pptx-skill-format.js';
// [hwpx-cowork 2026-12-18] Word(DOCX) 기관 서식 — PPT 와 같은 자리마다 docx 갈래
import { docxAgencyInfo, docxButtons, docxBuiltin, readDocxSkill } from './docx-skill-format.js';
const OFFICE_AGENCY = new Set(['pptx', 'docx']);
import { loadMacros, macroButtons, macroPayload, deriveMacros, skeletonFragment, lookOfEntry, restyledTableFragment, tableCreateFragment, cachedMacroFragment, cachedMacroLook, roleStyleCarrier, MACRO_SET } from './agency-macros.js';
import { TableLookSchema } from './agency-look.js';
import { sentencesBlock } from './agency-sentences.js';
import { quote, someOf } from '../engine/errors.js';
import { withSource } from './provider-error.js';   // 2026-12-29 AI 회사가 보낸 오류 원문

export const CHAT_MODES = Object.freeze(['ask', 'edit', 'review']);
export const MODE_LABEL = Object.freeze({ ask: '질문', edit: '편집', review: '검토' });
export const REPLY_STYLES = Object.freeze(['auto', 'brief', 'detail', 'bullets']);
// 앞 대화 보내기(2026-11-30 사용자 지시 — 대화 맥락을 늘 다 보낼 필요는 없다, 요청하면 보낼 수 있어야 한다):
// read = 보내지 않고 AI 가 필요할 때 read(view='chat')로 읽는다(기본), send = 함께 보낸다(그 차례만 켜는 것은 보내기 body.history)
export const HISTORY_MODES = Object.freeze(['read', 'send']);
const REPLY_GUIDE = {
  brief: '답은 짧게 — 핵심만 3문장 안쪽으로 쓴다.',
  detail: '답은 자세히 — 근거(문서의 어느 곳인지)와 판단 이유까지 쓴다.',
  bullets: '답은 개조식 목록으로 쓴다(한 줄에 한 가지).',
};
const ROUTES = ['auto', 'agent', 'server', 'queue'];
// agencyComposed(2026-12-11): 기관 서식 skill 이 든 요청 지침 = SKILL.md 140,000자 + 문서·대화 지침 몫 8,000자(composeInstructions) — 그 밖의 요청 지침(instructions)은 24,000자 그대로
export const CHAT_LIMITS = Object.freeze({ text: 8000, prompt: 8000, title: 60, instructions: 24000, agencyComposed: 148000, turnHistory: 1500, threadsPerUser: 500, turns: 500, skillsPerTurn: 8, personalSkills: 200, sharedSkills: 500 });
const ORG_DEFAULTS = Object.freeze({ enabled: true, prompt: '', sharedSkills: 'everyone', historyTurns: 10, historyChars: 12000, memo: false });
const USER_DEFAULTS = Object.freeze({ prompt: '', mode: 'edit', reply: 'auto', historyTurns: null, historyMode: 'read', memo: null, enterSends: true, favorites: [] });

const fail = (code, message, status = 400) => new ServiceError(code, message, status);
const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 32);
const nowIso = () => new Date().toISOString();
const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const chars = (s) => [...str(s)].length;
/** [hwpx-cowork] 2026-12-03 기관 서식 skill 의 기본 예시 요청 — 한 쪽에 다 담지 못하는 서식(붙임·참고 표)도 쪽 수를 밝혀 시험해 보게 */
export function defaultAgencyPrompts(name) {
  const n = String(name || '이 서식');
  const tail = '주제는 가상의 사업 하나로 정하고, 실제 기관·사람 이름이나 수치는 지어내지 말고 ○○ 로 비워 둬.';
  return [
    { label: '1쪽 짧게', text: `「${n}」 서식으로 1쪽 분량의 예시 문서를 써 줘. ${tail}` },
    { label: '3쪽', text: `「${n}」 서식으로 3쪽 분량의 예시 문서를 써 줘. 본문 절 3개 이상과 표 1개를 넣어 줘. ${tail}` },
    { label: '5쪽 · 붙임까지', text: `「${n}」 서식으로 5쪽 분량의 예시 문서를 써 줘. 본문 절, 표 2개, 붙임(참고 자료)까지 예시의 모든 구성 요소를 한 번씩 써 줘. ${tail}` },
  ];
}
const clip = (s, n) => { const a = [...str(s)]; return a.length > n ? `${a.slice(0, n - 1).join('')}…` : a.join(''); };
const intIn = (v, lo, hi, d) => (Number.isInteger(v) && v >= lo && v <= hi ? v : d);
const TID = /^t[0-9a-f]{12}$/;
const SID = /^k[0-9a-f]{12}$/;
// 차례 id: u<n> = 대화에서 보낸 차례, r<rid> = 문서 대화에 들어온 AI 작업(AI 작업 탭·메모에서 맡김 — 요청 번호)
const UID = /^[ur]\d{1,7}$/;
/** 문서 대화(2026-11-29 두 번째 요청): 문서마다 하나, 문서에 속한다 — 그 문서의 AI 작업이 모두 차례로 들어온다 */
export const MAIN = 'main';
export const MAIN_TITLE = '문서 대화';
const newId = (p) => `${p}${crypto.randomBytes(6).toString('hex')}`;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, JSON.stringify(value));
}

/** 같은 열쇠의 읽고-고쳐-쓰기를 차례대로(대화 파일 — 요청 만들기 같은 긴 await 는 잠금 밖에서) */
function lockSet() {
  const locks = new Map();
  return (key, fn) => {
    const prev = locks.get(key) || Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    const tail = run.catch(() => {});
    locks.set(key, tail);
    tail.then(() => { if (locks.get(key) === tail) locks.delete(key); });
    return run;
  };
}

/** 대상 꼴(요청 target) → 대화에 보일 짧은 글 */
export function targetLabel(t) {
  if (!t || t.scope === 'document') return { scope: 'document', label: '문서 전체' };
  const ref = str(t.ref);
  const text = str(t.text).replace(/\s+/g, ' ').trim();
  return { scope: 'range', ref, label: text ? `「${clip(text, 40)}」` : ref, refs: Array.isArray(t.refs) ? t.refs.length : 1 };
}

/** 겹친 지침 글(브리프의 chat.instructions). 빈 겹은 빼고 이름표를 단다 */
export function composeInstructions({ org = '', mine = '', doc = '', thread = '', skills = [], reply = 'auto' } = {}) {
  const parts = []; const seen = new Set();
  // 같은 글은 한 번만(조직·문서 지침이 같거나, 대화에 늘 쓰는 skill 과 고른 skill 이 같은 글일 때)
  const add = (label, text) => { const t = str(text).trim(); if (t && !seen.has(t)) { seen.add(t); parts.push(`[${label}]\n${t}`); } };
  add('조직 공통 지침', org);
  add('내 기본 지침', mine);
  add('이 문서 지침', doc);
  add('이 대화 지침', thread);
  for (const k of skills) {
    const from = k.scope === 'builtin' ? '기본 제공' : k.scope === 'shared' ? `공용${k.owner ? ` · ${k.owner}` : ''}` : '내 skill';
    add(`skill: ${k.name} (${from})`, retireWritingText(k.instructions));   // [hwpx-cowork] 2026-12-19 12-18 판 SKILL.md 의 없앤 writing 칸 안내 → 지금 문장(server/retired-writing.js)
  }
  if (REPLY_GUIDE[reply]) add('답변 방식', REPLY_GUIDE[reply]);
  const text = parts.join('\n\n');
  // [hwpx-cowork] 2026-12-11 기관 서식 skill(묶음이 있는 agency·'기관 서식' 태그)이 들면 그 SKILL.md 가 잘리지 않는 한도
  const agency = skills.some((k) => k && k.scope !== 'builtin' && k.archive && (k.agency || hasAgencyTag(k.tags)));
  const max = agency ? CHAT_LIMITS.agencyComposed : CHAT_LIMITS.instructions;
  return chars(text) > max ? `${clip(text, max - 40)}\n(지침이 길어 뒷부분을 줄였습니다)` : text;
}

/** 요청의 AI 답(대화에 보일 글). 사람이 고친 요약은 답이 아니다 */
export function replyOf(r) {
  if (!r) return '';
  if (r.aiSummary) return str(r.aiSummary);
  return r.summaryBy === 'ai' ? str(r.summary) : '';
}

/** 요청 결과 수(제안 — 대기·반영·거절, 메모, 파일) */
export function resultCounts(r, meta) {
  const ps = [...new Set(r?.proposals || [])].map((pid) => (meta?.proposals || []).find((p) => p.pid === pid)).filter(Boolean)
    .filter((p) => !['superseded', 'undone'].includes(p.status));
  // 승인 방식의 '반영됨'(내 수정본에 넣음 — server/memotext.js isAdopted 와 같은 판정)
  const adopted = (p) => { const m = p?.adoptedBy; return (!!m && typeof m === 'object' && !Array.isArray(m) && Object.keys(m).length > 0) || !!p?.adopted?.by; };
  return {
    proposals: ps.length,
    pending: ps.filter((p) => p.status === 'pending' && !adopted(p)).length,
    applied: ps.filter((p) => p.status === 'applied' || (p.status === 'pending' && adopted(p))).length,
    rejected: ps.filter((p) => p.status === 'rejected').length,
    memos: (r?.comments || []).length,
    files: (r?.resultAttachments || []).length,
  };
}
const countsText = (c) => {
  const out = [];
  if (c.proposals) out.push(`제안 ${c.proposals}건(${[c.applied ? `반영 ${c.applied}` : '', c.pending ? `대기 ${c.pending}` : '', c.rejected ? `거절 ${c.rejected}` : ''].filter(Boolean).join('·') || '대기'})`);
  if (c.memos) out.push(`메모 ${c.memos}건`);
  if (c.files) out.push(`파일 ${c.files}개`);
  return out.join(' · ');
};

/** 앞 대화 한 차례의 AI 쪽 글(브리프·내보내기) */
function aiTurnText(r, meta) {
  if (!r) return '(보내지 못함)';
  if (r.status === 'awaiting_answer') return '(요청자의 답변 대기)';
  if (r.status === 'pending' || r.status === 'working') return '(아직 답하지 않음)';
  if (r.status === 'cancelled') return '(멈춤)';
  if (r.status === 'failed') return `(실패: ${clip(r.error || '', 200)})`;
  const counts = countsText(resultCounts(r, meta));
  return [replyOf(r) || '(답 없음)', counts ? `〔결과: ${counts}〕` : ''].filter(Boolean).join('\n');
}

export function createChat({ config, service, withLock = lockSet() }) {   // [hwpx-cowork] 2026-12-22 문서 작업자(server/doc-workers.js) — 작업자는 메인의 대화 잠금을 받아 쓴다
  const root = path.join(config.dataDir, 'chat');
  const files = {
    org: path.join(root, 'org.json'),
    user: (name) => path.join(root, 'users', `${hash(name)}.json`),
    doc: (docId) => path.join(root, 'docs', `${hash(docId)}.json`),
    threads: (docId) => path.join(root, 'threads', hash(docId)),
    thread: (docId, tid) => path.join(root, 'threads', hash(docId), `${tid}.json`),
    skills: path.join(root, 'skills'),
    skill: (sid) => path.join(root, 'skills', `${sid}.json`),
    archive: (sid) => path.join(root, 'skills', `${sid}.skill`),
    // [hwpx-cowork] 2026-12-04 기본 제공 skill 삭제(사용자 지시): 관리자 = 서버 전체(builtins.json), 그 밖 = 나만 숨김(users/<해시>.builtins.json)
    builtins: path.join(root, 'builtins.json'),
    userBuiltins: (name) => path.join(root, 'users', `${hash(name)}.builtins.json`),
  };
  const broadcast = (docId, t, action) => { try { service.hub?.broadcast(docId, { type: 'chat', action, thread: t.id, owner: t.owner, shared: !!t.shared }); } catch { /* 알림 실패는 무시 */ } };
  const metaOf = (docId) => { try { return service._metaView(docId); } catch { return null; } };
  const isAdmin = (user) => user?.role === 'admin';

  // ───────── 조직(관리자) 설정 ─────────
  function normOrg(raw) {
    const o = isObj(raw) ? raw : {};
    return {
      enabled: o.enabled !== false, prompt: clip(o.prompt, CHAT_LIMITS.prompt), sharedSkills: o.sharedSkills === 'admin' ? 'admin' : 'everyone',
      historyTurns: intIn(o.historyTurns, 0, 30, ORG_DEFAULTS.historyTurns), historyChars: intIn(o.historyChars, 1000, 40000, ORG_DEFAULTS.historyChars),
      memo: o.memo === true, by: o.by || null, at: o.at || null,
    };
  }
  const org = () => normOrg(readJson(files.org));
  function saveOrg(user, body) {
    if (!isAdmin(user)) throw fail('FORBIDDEN', '관리자만 조직 공통 설정을 바꿀 수 있습니다', 403);
    if (!isObj(body)) throw fail('INVALID_CHAT', '설정 내용이 필요합니다');
    const cur = org(); const next = { ...cur };
    for (const [k, v] of Object.entries(body)) {
      if (k === 'enabled' || k === 'memo') { if (typeof v !== 'boolean') throw fail('INVALID_CHAT', `${k} 는 true·false 입니다`); next[k] = v; }
      else if (k === 'prompt') { if (typeof v !== 'string' || chars(v) > CHAT_LIMITS.prompt) throw fail('INVALID_CHAT', `조직 공통 지침은 ${CHAT_LIMITS.prompt}자까지입니다`); next.prompt = v.replace(/\r\n/g, '\n').trim(); }
      else if (k === 'sharedSkills') { if (!['everyone', 'admin'].includes(v)) throw fail('INVALID_CHAT', '공용 skill 올리기는 everyone·admin 중 하나입니다'); next.sharedSkills = v; }
      else if (k === 'historyTurns') { if (!Number.isInteger(v) || v < 0 || v > 30) throw fail('INVALID_CHAT', '앞 대화는 0~30차례입니다'); next.historyTurns = v; }
      else if (k === 'historyChars') { if (!Number.isInteger(v) || v < 1000 || v > 40000) throw fail('INVALID_CHAT', '앞 대화 글자 수는 1000~40000입니다'); next.historyChars = v; }
      else throw fail('INVALID_CHAT', `바꿀 수 없는 항목입니다: ${k} — 바꿀 수 있는 것: enabled · memo · prompt · sharedSkills · historyTurns · historyChars`);
    }
    next.by = user.name; next.at = nowIso();
    writeJson(files.org, next);
    return normOrg(next);
  }
  const assertOn = () => { if (!org().enabled) throw fail('CHAT_OFF', '관리자가 문서 대화를 꺼 두었습니다', 403); };

  // ───────── 내 설정 ─────────
  function normMe(raw) {
    const o = isObj(raw) ? raw : {};
    return {
      prompt: clip(o.prompt, CHAT_LIMITS.prompt), mode: CHAT_MODES.includes(o.mode) ? o.mode : USER_DEFAULTS.mode,
      reply: REPLY_STYLES.includes(o.reply) ? o.reply : 'auto', historyTurns: intIn(o.historyTurns, 0, 30, null), historyMode: HISTORY_MODES.includes(o.historyMode) ? o.historyMode : 'read',
      memo: typeof o.memo === 'boolean' ? o.memo : null, enterSends: o.enterSends !== false,
      favorites: Array.isArray(o.favorites) ? o.favorites.filter((x) => typeof x === 'string').slice(0, 50) : [],
    };
  }
  const me = (name) => normMe(readJson(files.user(name)));
  function saveMe(user, body) {
    if (!isObj(body)) throw fail('INVALID_CHAT', '설정 내용이 필요합니다');
    const next = me(user.name);
    for (const [k, v] of Object.entries(body)) {
      if (k === 'prompt') { if (typeof v !== 'string' || chars(v) > CHAT_LIMITS.prompt) throw fail('INVALID_CHAT', `내 기본 지침은 ${CHAT_LIMITS.prompt}자까지입니다`); next.prompt = v.replace(/\r\n/g, '\n').trim(); }
      else if (k === 'mode') { if (!CHAT_MODES.includes(v)) throw fail('INVALID_CHAT', '모드는 ask·edit·review 중 하나입니다'); next.mode = v; }
      else if (k === 'reply') { if (!REPLY_STYLES.includes(v)) throw fail('INVALID_CHAT', `답변 방식이 올바르지 않습니다 — 받은 값 ${quote(v)} · 고를 수 있는 것: ${REPLY_STYLES.join('·')}`); next.reply = v; }
      else if (k === 'historyTurns') { if (v !== null && !(Number.isInteger(v) && v >= 0 && v <= 30)) throw fail('INVALID_CHAT', '앞 대화는 0~30차례(null = 조직 기본)입니다'); next.historyTurns = v; }
      else if (k === 'memo') { if (v !== null && typeof v !== 'boolean') throw fail('INVALID_CHAT', 'memo 는 true·false·null 입니다'); next.memo = v; }
      else if (k === 'historyMode') { if (!HISTORY_MODES.includes(v)) throw fail('INVALID_CHAT', '앞 대화 보내기는 read·send 중 하나입니다'); next.historyMode = v; }
      else if (k === 'enterSends') { if (typeof v !== 'boolean') throw fail('INVALID_CHAT', 'enterSends 는 true·false 입니다'); next.enterSends = v; }
      else if (k === 'favorites') { if (!Array.isArray(v) || v.length > 50 || v.some((x) => typeof x !== 'string' || x.length > 40)) throw fail('INVALID_CHAT', '즐겨찾기 skill 은 50개까지입니다(skill id 글자 배열, 하나에 40자까지)'); next.favorites = [...new Set(v)]; }
      else throw fail('INVALID_CHAT', `바꿀 수 없는 항목입니다: ${k} — 바꿀 수 있는 것: prompt · mode · reply · historyTurns · memo · historyMode · enterSends · favorites`);
    }
    writeJson(files.user(user.name), next);
    return next;
  }

  // ───────── 문서 지침 ─────────
  const docPrompt = (docId) => { const o = readJson(files.doc(docId)); return { prompt: clip(o?.prompt, CHAT_LIMITS.prompt), by: o?.by || null, at: o?.at || null }; };
  function saveDocPrompt(docId, user, prompt) {
    const meta = metaOf(docId);
    if (!meta) throw fail('NO_DOC', '문서가 없습니다', 404);
    if (!service.canEdit(user, meta)) throw fail('FORBIDDEN', '이 문서를 고칠 수 있는 사람만 문서 지침을 바꿀 수 있습니다', 403);
    if (typeof prompt !== 'string' || chars(prompt) > CHAT_LIMITS.prompt) throw fail('INVALID_CHAT', `문서 지침은 ${CHAT_LIMITS.prompt}자까지입니다`);
    const value = { prompt: prompt.replace(/\r\n/g, '\n').trim(), by: user.name, at: nowIso() };
    writeJson(files.doc(docId), value);
    try { service.hub?.broadcast(docId, { type: 'chat', action: 'prompt', by: user.name }); } catch { /* 무시 */ }
    return { ...value, canEdit: true };
  }

  // ───────── skill ─────────
  const readSkill = (sid) => (SID.test(sid) ? readJson(files.skill(sid)) : null);
  function storedSkills() {
    let names = [];
    try { names = fs.readdirSync(files.skills).filter((n) => n.endsWith('.json')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const out = [];
    for (const n of names) { try { const k = readJson(path.join(files.skills, n)); if (k && SID.test(k.id)) out.push(k); } catch { /* 망가진 파일은 건너뜀 */ } }
    return out;
  }
  const historyFile = (sid, v, ext) => path.join(files.skills, 'history', `${sid}.v${v}.${ext}`);
  // archive:false = 묶음이 그대로인 저장(이름·범위·지침만 고침) — 묶음 사본을 두지 않고, 그 판을 읽을 때 같은 sha 의 묶음(지금 것 또는 뒤 판 사본)을 쓴다
  function keepVersion(prev, { archive = true } = {}) {
    const ver = prev.version || 1;
    writeJson(historyFile(prev.id, ver, 'json'), prev);
    if (archive) { try { fs.copyFileSync(files.archive(prev.id), historyFile(prev.id, ver, 'skill')); } catch (e) { if (e.code !== 'ENOENT') throw e; } }
    return ver;
  }
  /** 판 v(남긴 기록 old)의 묶음 파일 — 그 판 사본, 없으면 sha 가 같은 지금 묶음 또는 뒤 판 사본. 못 찾으면 null */
  function versionArchive(k, old, v) {
    const own = historyFile(k.id, v, 'skill');
    if (fs.existsSync(own)) return own;
    const sha = old.archive?.sha; if (!sha) return null;
    if (k.archive?.sha === sha) return files.archive(k.id);
    for (let n = v + 1; n < (k.version || 1); n++) {
      const j = readJson(historyFile(k.id, n, 'json'));
      if (j?.archive?.sha === sha && fs.existsSync(historyFile(k.id, n, 'skill'))) return historyFile(k.id, n, 'skill');
    }
    return null;
  }
  function previousSkill(k, version) {
    if (!Number.isSafeInteger(version) || version < 1 || version >= (k.version || 1)) return null;
    const old = readJson(historyFile(k.id, version, 'json'));
    if (!old || old.id !== k.id || (old.version || 1) !== version) return null;
    return { ...old, version, archiveFile: old.archive ? versionArchive(k, old, version) : null };
  }
  const canReadDoc = (user, meta) => !!meta && !!(typeof service.canRead === 'function' ? service.canRead(user, meta) : service.canEdit(user, meta));
  function requireCurrent(k, version, message = '기관 서식이 바뀌었습니다. 목록을 다시 열어 주세요.') {
    if (version != null && version !== (k.version || 1)) {
      throw fail('STALE_SKILL', message + ' 이전 판은 비교용입니다. (받은 판 ' + version + ' · 최신판 ' + (k.version || 1) + ')', 409);
    }
    return k;
  }
  function checkAssignmentVersion(k, version) {
    if (version != null && version !== (k.version || 1) && !versionsOf(k).includes(version)) {
      throw fail('NO_SKILL_VERSION', '해당 판이 없습니다 — 있는 판: ' + versionsOf(k).join(', '), 404);
    }
    requireCurrent(k, version);
  }
  function versionInDoc(user, k, docId, version, stale) {
    const meta = metaOf(docId);
    if (!meta) throw fail('NO_DOC', '문서가 없습니다', 404);
    if (!canReadDoc(user, meta)) throw fail('FORBIDDEN', '이 문서를 볼 수 있는 사람만 기관 서식을 엽니다', 403);
    if (version == null && mainThread(docId).settings.agencySkill !== k.id) throw fail('STALE_SKILL', stale, 409);
    return requireCurrent(k, version, stale);
  }
  // 요청 내용(brief)마다 skill 이름을 맞춰 보므로 가벼운 목록을 기억한다 — skill 파일의 이름·바뀐 시각·크기와 남긴 판 목록이 같으면 다시 읽지 않는다
  let slim = { key: null, list: [] };
  function slimAgencySkills() {
    let names = []; try { names = fs.readdirSync(files.skills).filter((n) => n.endsWith('.json')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    let hist = []; try { hist = fs.readdirSync(path.join(files.skills, 'history')).filter((n) => /\.v\d+\.json$/.test(n)); } catch { hist = []; }
    const key = names.map((n) => { try { const st = fs.statSync(path.join(files.skills, n)); return `${n}:${st.mtimeMs}:${st.size}`; } catch { return n; } }).join('|') + '#' + hist.join('|');
    if (key === slim.key) return slim.list;
    const kept = new Map();
    for (const h of hist) { const m = /^(k[0-9a-f]{12})\.v(\d+)\.json$/.exec(h); if (m) { if (!kept.has(m[1])) kept.set(m[1], []); kept.get(m[1]).push(Number(m[2])); } }
    const list = [];
    for (const k of storedSkills()) {
      if (!isAgency(k)) continue;
      const v = k.version || 1;
      list.push({ id: k.id, name: k.name, command: k.command || null, scope: k.scope, owner: k.owner, format: k.agency?.format || 'hwpx', macrosOnly: !!k.macrosOnly,
        version: v, versions: [...new Set([...(kept.get(k.id) || []), v])].sort((a, b) => a - b) });
    }
    slim = { key, list };
    return list;
  }
  const versionsOf = (k) => slimAgencySkills().find((x) => x.id === k.id)?.versions || [k.version || 1];
  const visible = (k, user) => k.scope === 'builtin' || k.scope === 'shared' || k.owner === user.name;
  const canManage = (k, user) => k.scope !== 'builtin' && (k.owner === user.name || (isAdmin(user) && k.scope === 'shared'));
  const canPublish = (user) => isAdmin(user) || org().sharedSkills === 'everyone';
  function skillView(k, user, { full = true } = {}) {
    const v = {
      id: k.id, scope: k.scope, owner: k.owner || null, mine: !!k.owner && k.owner === user.name, canEdit: canManage(k, user),
      name: k.name, command: k.command || null, description: k.description || '', mode: k.mode || null, tags: k.tags || [],
      archive: k.archive ? { name: k.archive.name, size: k.archive.size } : null, version: k.version || 1, uses: k.uses || 0,
      createdAt: k.createdAt || null, updatedAt: k.updatedAt || null,
    };
    if (agencySkillOn() && k.macros?.length) v.macros = k.macros;
    // [hwpx-cowork] 2026-12-04 매크로만 담은 묶음(skill 지침 없이 — 입력 칸 skill 고르기·/명령·AI skill 목록에는 보이지 않는다)
    if (agencySkillOn() && k.macrosOnly) v.macrosOnly = true;
    if (full) { v.instructions = k.instructions || ''; v.starter = k.starter || ''; }
    // [hwpx-cowork] 2026-12-03 기관 서식 skill(server/agency-skill.js 가 저장 때 적은 요약) — 기능이 꺼지면 싣지 않는다(목록이 기능 전과 같게)
    // 요약 기록이 생기기 전(2026-12-03 15:50~)에 저장한 기관 서식 skill 은 태그·묶음으로 알아본다
    const ag = k.agency || (k.scope !== 'builtin' && k.archive && hasAgencyTag(k.tags) ? { examples: 1 } : null);
    if (ag && agencySkillOn()) v.agency = agencySummary(ag, k);
    return v;
  }
  /** 기관 서식 요약(화면용): 예시 수·예시 요청(AI 가 적은 것, 없으면 1·3·5쪽 기본)·칸 자리 */
  function agencySummary(a, k) {
    let prompts = (Array.isArray(a.prompts) ? a.prompts : []).filter((p) => p && p.text).slice(0, 8).map((p) => ({ label: clip(String(p.label || p.text), 24), text: String(p.text).slice(0, 2000) }));
    if (!prompts.length) prompts = defaultAgencyPrompts(k.name);
    // [hwpx-cowork] 2026-12-06 문장 본보기가 있을 때만 역할·줄 수(없으면 칸이 없다 — 요약이 기능 전과 같게)
    const sentences = (Array.isArray(a.sentences) ? a.sentences : []).filter((s) => s && Array.isArray(s.lines)).map((s) => ({ role: String(s.role), lines: s.lines.length }));
    return { ...(OFFICE_AGENCY.has(a.format) ? { format: a.format } : {}), examples: Math.max(1, Number(a.examples) || 1), prompts, slots: (Array.isArray(a.slots) ? a.slots : []).slice(0, 40).map(String), ...(sentences.length ? { sentences } : {}) };
  }
  // ── 기본 제공 skill 삭제·되살리기(2026-12-04 사용자 지시 '서버엔진이 기본적으로 제공하는 기본 skill을 삭제 가능하도록') ──
  // 삭제 = 목록·고르기·/명령·resolveSkills(늘 쓰는 skill·AI 요청 지침)에서 빠짐. 지난 차례는 저장된 이름 그대로 보인다(차례에 이름이 적혀 있다).
  // 삭제한 것이 없으면 모든 응답이 기능 전과 같다(파일을 만들지 않는다)
  const removedList = (raw) => (Array.isArray(raw?.removed) ? raw.removed.filter((x) => isObj(x) && typeof x.id === 'string' && x.id.startsWith('b:')) : []);
  const serverRemoved = () => removedList(readJson(files.builtins));
  const userRemoved = (name) => removedList(readJson(files.userBuiltins(name)));
  /** 이 사용자에게 보이지 않는 기본 제공 skill id(서버 전체 + 나만) */
  function removedIds(user) {
    const out = new Set(serverRemoved().map((x) => x.id));
    if (user?.name) for (const x of userRemoved(user.name)) out.add(x.id);
    return out;
  }
  /** 이 사용자에게 보이는 기본 제공 skill(기능 스위치 + 삭제 반영) */
  function shownBuiltins(user) {
    const gone = removedIds(user);
    const all = builtinSkills();
    return gone.size ? all.filter((b) => !gone.has(b.id)) : all;
  }
  const builtinById = (sid) => builtinSkills().find((b) => b.id === sid) || null;
  // [hwpx-cowork] 2026-12-15 사용자 보고(AI 가 대화에서 기관 서식을 배워도 리본 [기관 서식] 고르기에 문서를 다시 열어야 보였다): skill 목록이 바뀌면
  // 열린 모든 문서에 { type:'chat', action:'skills' } 를 한 번 알린다(웹 리본·대화 탭 skill 창이 목록을 다시 읽는다). 이름·내용은 싣지 않는다.
  // 한 호출의 여러 쓰기(만들기 뒤 agency 칸 덧쓰기 등)는 0.2초 안에서 한 번으로 묶는다. 쓰임 셈(uses)·만든 예시(samples)는 목록을 바꾸지 않아 알리지 않는다
  let skillsTimer = null;
  function skillsChanged() {
    if (skillsTimer) return;
    skillsTimer = setTimeout(() => { skillsTimer = null; try { service.hub?.broadcastAll?.({ type: 'chat', action: 'skills' }); } catch { /* 알림 실패는 저장과 무관 */ } }, 200);
    skillsTimer.unref?.();
  }
  function removeBuiltin(user, b) {
    const at = nowIso();
    if (isAdmin(user)) {
      const list = serverRemoved();
      if (!list.some((x) => x.id === b.id)) { list.push({ id: b.id, by: user.name, at }); writeJson(files.builtins, { removed: list }); skillsChanged(); }
      return { deleted: b.id, builtin: 'server' };
    }
    if (serverRemoved().some((x) => x.id === b.id)) throw fail('NO_SKILL', 'skill 이 없습니다', 404);
    const list = userRemoved(user.name);
    if (!list.some((x) => x.id === b.id)) { list.push({ id: b.id, at }); writeJson(files.userBuiltins(user.name), { removed: list }); skillsChanged(); }
    return { deleted: b.id, builtin: 'me' };
  }
  /** 삭제한 기본 제공 skill 되살리기 — 관리자는 서버 전체 삭제(와 자기 숨김)를, 그 밖은 자기 숨김만 */
  function restoreBuiltin(user, sid) {
    const b = builtinById(String(sid));
    if (!b) throw fail('NO_SKILL', 'skill 이 없습니다', 404);
    const srv = serverRemoved(); const mine = userRemoved(user.name);
    const inSrv = srv.some((x) => x.id === b.id); const inMine = mine.some((x) => x.id === b.id);
    if (!inSrv && !inMine) throw fail('NOT_REMOVED', '삭제한 기본 skill 이 아닙니다', 404);
    if (inSrv && !isAdmin(user)) throw fail('FORBIDDEN', '관리자가 삭제한 기본 skill 은 관리자만 되살릴 수 있습니다', 403);
    if (inSrv) writeJson(files.builtins, { removed: srv.filter((x) => x.id !== b.id) });
    if (inMine) writeJson(files.userBuiltins(user.name), { removed: mine.filter((x) => x.id !== b.id) });
    skillsChanged();
    return { restored: b.id, skill: { ...skillView(b, user), favorite: me(user.name).favorites.includes(b.id) } };
  }
  /** 이 사용자에게서 빠진 기본 제공 skill(지금 기능 스위치로 보일 것만) — removedBy: 'server'(관리자 삭제) | 'me'(나만 숨김) */
  function removedBuiltins(user) {
    const srv = new Map(serverRemoved().map((x) => [x.id, x]));
    const mine = new Map(userRemoved(user.name).map((x) => [x.id, x]));
    const out = [];
    for (const b of builtinSkills()) {
      const s = srv.get(b.id); const m = mine.get(b.id);
      if (!s && !m) continue;
      out.push({ id: b.id, name: b.name, command: b.command || null, description: b.description || '', mode: b.mode || null,
        removedBy: s ? 'server' : 'me', by: s ? s.by || null : user.name, at: (s || m).at || null, canRestore: s ? isAdmin(user) : true });
    }
    return out;
  }
  function getSkill(sid, user) {
    const k = String(sid).startsWith('b:') ? shownBuiltins(user).find((b) => b.id === sid) : readSkill(String(sid));
    if (!k || !visible(k, user)) throw fail('NO_SKILL', `skill ${quote(sid)} 이 없습니다(지웠거나 이 사람에게 보이지 않는 skill)`, 404);
    return k;
  }
  function listSkills(user) {
    const fav = new Set(me(user.name).favorites);
    const order = { personal: 0, shared: 1, builtin: 2 };
    return [...shownBuiltins(user), ...storedSkills().filter((k) => visible(k, user))]
      .map((k) => ({ ...skillView(k, user), favorite: fav.has(k.id) }))
      .sort((a, b) => (b.favorite - a.favorite) || (order[a.scope] - order[b.scope]) || a.name.localeCompare(b.name, 'ko'));
  }
  function countLimit(user, scope) {
    const all = storedSkills();
    if (scope === 'shared' && all.filter((k) => k.scope === 'shared').length >= CHAT_LIMITS.sharedSkills) throw fail('TOO_MANY', `공용 skill 은 ${CHAT_LIMITS.sharedSkills}개까지입니다`, 409);
    if (scope === 'personal' && all.filter((k) => k.scope === 'personal' && k.owner === user.name).length >= CHAT_LIMITS.personalSkills) throw fail('TOO_MANY', `내 skill 은 ${CHAT_LIMITS.personalSkills}개까지입니다`, 409);
  }
  const wrapSkill = (fn) => { try { return fn(); } catch (e) { if (e instanceof SkillError) throw fail(e.code, e.message, e.status); throw e; } };
  // [hwpx-cowork] 2026-12-11 기관 서식 skill 의 SKILL.md 는 서버가 적는 서식 자료까지 든다 — 한도 SKILL_LIMITS.agencyInstructions(사람·AI 가 쓰는 지침 몫은 그대로 instructions)
  const agencyMax = SKILL_LIMITS.agencyInstructions;
  function createSkill(user, body, { archive = null, macros = [], extra = null, max } = {}) {
    const fields = wrapSkill(() => cleanSkill(body, { max }));
    const scope = body?.scope === 'shared' ? 'shared' : 'personal';
    if (scope === 'shared' && !canPublish(user)) throw fail('FORBIDDEN', '관리자만 공용 skill 을 올릴 수 있게 설정되어 있습니다', 403);
    countLimit(user, scope);
    const at = nowIso();
    const k = { id: newId('k'), scope, owner: user.name, ...fields, archive: null, version: 1, uses: 0, createdAt: at, updatedAt: at };
    if (macros.length) k.macros = macros;
    if (extra) for (const [key, val] of Object.entries(extra)) { if (val) k[key] = val; }
    if (archive) {
      fs.mkdirSync(files.skills, { recursive: true });
      fs.writeFileSync(files.archive(k.id), archive);
      try { service.warmSkillArchive?.(archive); } catch { /* [hwpx-cowork] 2026-12-11 마스터 캐시 미리 데움(skill 저장) — 실패해도 저장은 그대로 */ }
      k.archive = { name: `${(k.command || k.name).replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40)}.skill`, size: archive.length, sha: crypto.createHash('sha256').update(archive).digest('hex') };
    }
    writeJson(files.skill(k.id), k);
    skillsChanged();
    return skillView(k, user);
  }
  function updateSkill(user, sid, body) {
    const k = getSkill(sid, user);
    if (!canManage(k, user)) throw fail('FORBIDDEN', k.scope === 'builtin' ? '기본 제공 skill 은 고칠 수 없습니다 — 복사해서 고치세요' : '만든 사람(공용은 관리자도)만 고칠 수 있습니다', 403);
    const fields = wrapSkill(() => cleanSkill(body, { partial: true, ...(isAgency(k) ? { max: agencyMax } : {}) }));
    const next = { ...k, ...fields };
    if (body?.scope !== undefined) {
      if (!['personal', 'shared'].includes(body.scope)) throw fail('INVALID_SKILL', 'scope 는 personal·shared 입니다');
      if (body.scope === 'shared' && k.scope !== 'shared') { if (!canPublish(user)) throw fail('FORBIDDEN', '관리자만 공용 skill 을 올릴 수 있게 설정되어 있습니다', 403); countLimit(user, 'shared'); }
      if (body.scope === 'personal' && k.scope === 'shared' && k.owner !== user.name) throw fail('FORBIDDEN', '남이 만든 공용 skill 은 내 skill 로 내릴 수 없습니다 — 복사하세요', 403);
      next.scope = body.scope;
    }
    if (!next.instructions && !next.starter) throw fail('INVALID_SKILL', '지침이나 시작 문장 중 하나는 있어야 합니다');
    next.version = (k.version || 1) + 1; next.updatedAt = nowIso();
    if (isAgency(k)) keepVersion(k, { archive: false });   // [2026-12-10 레인 L] 지침·이름·범위만 고쳐도 판이 오르므로 앞 판을 남긴다(묶음은 그대로라 사본 없이)
    writeJson(files.skill(k.id), next);
    skillsChanged();
    return skillView(next, user);
  }
  function deleteSkill(user, sid) {
    // 기본 제공 skill(b:…): 관리자 = 서버 전체에서, 그 밖 = 나에게서만 빠진다(되살리기 restoreBuiltin). 지금 기능 스위치로 없는 id 는 404
    if (String(sid).startsWith('b:')) {
      const b = builtinById(String(sid));
      if (!b) throw fail('NO_SKILL', 'skill 이 없습니다', 404);
      return removeBuiltin(user, b);
    }
    const k = getSkill(sid, user);
    if (!canManage(k, user)) throw fail('FORBIDDEN', '만든 사람(공용은 관리자도)만 삭제할 수 있습니다', 403);
    removeFile(files.skill(k.id));
    removeFile(files.archive(k.id));
    skillsChanged();
    // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 앞 판 기록(history/<id>.v<판>.json·.skill — 가린 예시 사본이 든 묶음)도 함께 지운다. 남기면 지운 skill 의 예시 사본이 data 에 남았다
    const histDir = path.join(files.skills, 'history');
    let hist = [];
    // 기록 정리는 지우기를 막지 않는다(skill 은 위에서 이미 지웠다 — 읽기·지우기 오류는 건너뛴다)
    try { hist = fs.readdirSync(histDir); } catch { hist = []; }
    for (const n of hist) if (n.startsWith(`${k.id}.v`) && /^\d+\.(?:json|skill)$/.test(n.slice(k.id.length + 2))) { try { removeFile(path.join(histDir, n)); } catch { /* 다음 것 */ } }
    // [hwpx-cowork] 2026-12-19 L6 — 엔진 평가 기록(skills/eval/<id>.v<판>.json)·사용자 평가(<id>.review.json)도 지우고 도는 평가를 멈춘다(server/agency-eval-service.js forget).
    // 평가 서비스가 없는 서버(기관 서식 끔)에도 앞서 남은 기록이 있으면 지운다. 기록 정리는 지우기를 막지 않는다
    try { if (service.agencyEval?.forget) service.agencyEval.forget(k.id); else for (const n of fs.readdirSync(path.join(files.skills, 'eval'))) if (n.startsWith(`${k.id}.`)) fs.unlinkSync(path.join(files.skills, 'eval', n)); } catch { /* 없거나 지우지 못한 기록은 건너뛴다 */ }
    return { deleted: k.id };
  }
  /**
   * [hwpx-cowork] 2026-12-19 L6 엔진 평가(server/agency-eval-service.js): 이 사람이 볼 수 있는 skill 의 평가 대상 정보(묶음은 읽지 않는다 — 경로만).
   * 볼 수 없으면 getSkill 의 404. supported = 예시 묶음이 있는 한글(HWPX)·Word(DOCX — 2026-12-21 Q2 4-B, server/docx-eval.js) 기관 서식 skill(매크로만 담은 묶음·PPT 서식은 아님)
   */
  function skillEvalTarget(user, sid) {
    const k = getSkill(String(sid), user);
    const format = k.agency?.format || 'hwpx';
    const reason = !isAgency(k) ? '예시 묶음이 있는 기관 서식 skill 이 아닙니다' : format !== 'hwpx' && format !== 'docx' && format !== 'pptx' ? `${format.toUpperCase()} 기관 서식은 엔진 평가를 하지 않습니다` : k.macrosOnly ? '매크로만 담은 묶음에는 예시 문서가 없습니다' : null;
    return { id: k.id, name: k.name, version: k.version || 1, sha256: k.archive?.sha || null, canEdit: canManage(k, user), supported: !reason, reason, archive: reason ? null : files.archive(k.id) };
  }
  function copySkill(user, sid) {
    const k = getSkill(sid, user);
    let archive = null;
    if (k.archive) { try { archive = fs.readFileSync(files.archive(k.id)); } catch { archive = null; } }
    const name = clip(k.scope === 'builtin' || k.owner !== user.name ? k.name : `${k.name} 사본`, 40);
    const v = createSkill(user, { name, command: k.command, description: k.description, instructions: k.instructions, starter: k.starter, mode: k.mode, tags: k.tags, scope: 'personal' }, { archive, macros: k.macros, extra: { macrosOnly: k.macrosOnly, macroSet: k.macroSet }, ...(isAgency(k) ? { max: agencyMax } : {}) });
    // [hwpx-cowork] 2026-12-03 기관 서식 요약도 함께(만든 예시 기록은 옮기지 않는다)
    if (k.agency) { const cur = readSkill(v.id); if (cur) { cur.agency = { ...k.agency, samples: [] }; writeJson(files.skill(v.id), cur); return skillView(cur, user); } }
    return v;
  }
  /**
   * [hwpx-cowork] 2026-12-03 기관 서식 skill(server/agency-skill.js): 묶음째 내 skill 로 저장 — sid 가 있거나 같은 이름의 내 skill 이 있으면 새 판.
   * 앞 판은 skills/history/<id>.v<판>.{json,skill} 로 남긴다(지우지 않음 — 되돌릴 수 있게). → skillView + previous(앞 판 번호)
   */
  function putSkillVersion(user, body, { archive = null, sid = null, newOnly = false, agency = null, macros = [], expectedVersion, extra = null } = {}) {
    const fields = wrapSkill(() => cleanSkill(body, { partial: false, ...(agency ? { max: agencyMax } : {}) }));
    // [hwpx-cowork] 2026-12-15 newOnly — 기관 서식 skill_save 는 늘 새 skill(같은 이름으로 기존 skill 을 찾지 않는다 — server/agency-skill.js skillToChange)
    const prev = sid ? readSkill(String(sid)) : newOnly ? null : storedSkills().find((k) => k.scope === 'personal' && k.owner === user.name && k.name === fields.name && (k.agency?.format || 'hwpx') === (agency?.format || 'hwpx')) || null;
    // [hwpx-cowork] 2026-12-11 오류 자리 — 어느 skill·어느 판인지
    if (sid && !prev) throw fail('NO_SKILL', `skill ${quote(sid)} 이 없습니다`, 404);
    if (prev && !(prev.scope === 'personal' && prev.owner === user.name)) throw fail('FORBIDDEN', `내 skill 만 새 판으로 저장할 수 있습니다(공용·기본 제공은 복사해서) (${quote(prev.name)}(${prev.id})은 ${prev.scope === 'shared' ? '공용' : prev.scope === 'builtin' ? '기본 제공' : '다른 사람의'} skill)`, 403);
    if (expectedVersion != null && expectedVersion !== (prev?.version ?? 0)) throw fail('STALE_SKILL', `skill이 바뀌었습니다. 최신 판을 읽고 다시 시도해 주세요. (${prev ? `${quote(prev.name)} 기대한 판 ${expectedVersion} · 지금 판 ${prev.version ?? 0}` : `기대한 판 ${expectedVersion} · 그 skill 이 없어짐`})`, 409);
    if (!prev) {
      const v = createSkill(user, { ...fields, scope: 'personal' }, { archive, macros, extra, ...(agency ? { max: agencyMax } : {}) });
      if (agency) { const cur = readSkill(v.id); if (cur) { cur.agency = agency; writeJson(files.skill(v.id), cur); return { ...skillView(cur, user), previous: null }; } }
      return { ...v, previous: null };
    }
    const ver = keepVersion(prev);
    const at = nowIso();
    // 만든 예시(samples)는 판을 넘어 이어 둔다 — 고쳐 배운 뒤에도 앞 판으로 만든 예시를 다시 열어 견줄 수 있게
    const next = { ...prev, ...fields, version: ver + 1, updatedAt: at, ...(agency ? { agency: { ...agency, samples: prev.agency?.samples || [] } } : {}) };
    if (macros.length) next.macros = macros; else delete next.macros;
    if (extra) for (const [key, val] of Object.entries(extra)) { if (val) next[key] = val; else delete next[key]; }
    if (archive) {
      fs.writeFileSync(files.archive(prev.id), archive);
      try { service.warmSkillArchive?.(archive); } catch { /* [hwpx-cowork] 2026-12-11 마스터 캐시 미리 데움(skill 고침) */ }
      next.archive = { name: `${(next.command || next.name).replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40)}.skill`, size: archive.length, sha: crypto.createHash('sha256').update(archive).digest('hex') };
    }
    writeJson(files.skill(prev.id), next);
    skillsChanged();
    return { ...skillView(next, user), previous: ver };
  }
  function skillWithArchive(user, sid, { docId = null, version = null } = {}) {
    const k = getSkill(String(sid), user);
    const d = docId == null || docId === '' ? null : String(docId);
    const v = version == null || version === '' ? null : Number(version);
    if (v != null && !(Number.isInteger(v) && v >= 1)) throw fail('INVALID_CHAT', `version 은 1 이상의 판 번호입니다(받은 값: ${quote(version)})`);
    const stale = '기관 서식이 바뀌었습니다. 목록을 다시 열어 주세요.';
    if (d != null) versionInDoc(user, k, d, v, stale);
    else requireCurrent(k, v, stale);
    let archive = null;
    if (k.archive) { try { archive = fs.readFileSync(files.archive(k.id)); } catch { archive = null; } }
    const canEdit = canManage(k, user);
    const previousVersions = canEdit && isAgency(k) ? versionsOf(k).filter(n => n > 0 && n < (k.version || 1)) : [];
    return { skill: k, archive, canEdit, previousVersions, view: skillView(k, user) };
  }
  function skillForComparison(user, sid, version, previous) {
    const k = getSkill(String(sid), user);
    if (!canManage(k, user) || !isAgency(k)) throw fail('FORBIDDEN', '서식을 관리하는 사람만 판을 비교할 수 있습니다', 403);
    requireCurrent(k, version);
    const old = previousSkill(k, previous);
    if (!old) throw fail('NO_SKILL_VERSION', '비교할 이전 판이 없습니다', 404);
    let archive = null;
    if (old.archiveFile) { try { archive = fs.readFileSync(old.archiveFile); } catch { archive = null; } }
    if (!archive || (old.archive.sha && crypto.createHash('sha256').update(archive).digest('hex') !== old.archive.sha)) {
      throw fail('NO_SKILL_VERSION', '비교할 이전 판의 묶음을 확인할 수 없습니다', 404);
    }
    return { archive, instructions: old.instructions || '', name: old.name, version: previous };
  }
  /** 이 skill 로 만든 예시 문서를 적어 둔다(사람마다 최근 10개 — 판은 올리지 않는다) */
  function noteAgencySample(sid, user, sample) {
    const cur = readSkill(String(sid)); if (!cur) return;
    if (!cur.agency) { if (!(cur.archive && hasAgencyTag(cur.tags))) return; cur.agency = { examples: 1 }; }
    const list = [{ ...sample, by: user.name, at: nowIso() }, ...(cur.agency.samples || []).filter((x) => x.doc !== sample.doc)];
    const mine = list.filter((x) => x.by === user.name).slice(0, 10);
    cur.agency.samples = [...mine, ...list.filter((x) => x.by !== user.name)].slice(0, 60);
    writeJson(files.skill(cur.id), cur);
  }
  /** 내 skill 하나(id·이름·/명령으로) + 묶음 바이트 — 공용·기본 제공·남의 것은 거절 */
  function findOwnSkill(user, key, { exactName = false, format } = {}) {
    const want = String(key || '').trim(); const cmd = normCommand(want);
    const candidates = storedSkills().filter(k => (k.agency?.format || 'hwpx') === (format || 'hwpx'));
    const k = exactName ? candidates.find(x => x.owner === user.name && x.scope === 'personal' && x.name === want) :
      candidates.find(x => x.id === want) || candidates.find((x) => x.owner === user.name && x.scope === 'personal' && (x.name === want || (cmd && x.command === cmd)))
      || candidates.find((x) => x.name === want || (cmd && x.command === cmd)) || shownBuiltins(user).find((b) => b.name === want || b.command === cmd);
    if (!k && exactName) return null;
    // [hwpx-cowork] 2026-12-11 오류 자리 — 고칠 수 있는 내 skill 후보·막힌 skill 이 누구 것인지
    if (!k) {
      const mine = candidates.filter((x) => x.owner === user.name && x.scope === 'personal');
      throw fail('NO_SKILL', `skill 「${want}」 이 없습니다 — 고칠 수 있는 내 ${format === 'pptx' ? 'PPT ' : format === 'docx' ? 'Word ' : ''}skill: ${someOf(mine.map((x) => `${quote(x.name)}(${x.id}${x.command ? ` ${x.command}` : ''})`), 8) || '(없음)'} (id·이름·/명령으로 고른다)`, 404);
    }
    if (!(k.scope === 'personal' && k.owner === user.name)) throw fail('FORBIDDEN', `${k.scope === 'builtin' ? '기본 제공 skill 은 고칠 수 없습니다 — 복사해서 고치세요' : '요청한 사람의 내 skill 만 고칠 수 있습니다(공용은 복사해서)'} (${quote(k.name)}(${k.id})은 ${k.scope === 'builtin' ? '기본 제공' : k.scope === 'shared' ? '공용' : '다른 사람의'} skill)`, 403);
    let archive = null; if (k.archive) { try { archive = fs.readFileSync(files.archive(k.id)); } catch { archive = null; } }
    return { skill: k, archive };
  }
  async function importSkill(user, { name, bytes, scope }) {
    let parsed;
    try { parsed = await importSkillFile(name, bytes); } catch (e) { if (e instanceof SkillError) throw fail(e.code, e.message, e.status); throw e; }
    let macros = [];
    if (parsed.archive) {
      const pptx = await readPptxSkill(parsed.archive, { optional: true, verifyExamples: true }).catch(e => { throw fail('INVALID_SKILL', e.message); });
      if (pptx) {
        const m = pptx.manifest;
        return createSkill(user, { ...parsed.fields, scope }, { archive: parsed.archive, macros: pptxButtons(m),
          extra: { agency: pptxAgencyInfo(m), macrosOnly: m.macrosOnly } });
      }
      const docx = await readDocxSkill(parsed.archive, { optional: true, verifyExamples: true }).catch(e => { throw fail('INVALID_SKILL', e.message); });
      if (docx) {
        const m = docx.manifest;
        return createSkill(user, { ...parsed.fields, scope }, { archive: parsed.archive, macros: docxButtons(m),
          extra: { agency: docxAgencyInfo(m), macrosOnly: m.macrosOnly } });
      }
      try { await loadMacros(parsed.archive); macros = (await deriveMacros(parsed.archive)).buttons; }
      catch (e) { throw fail('INVALID_MACRO', '매크로 묶음을 읽을 수 없습니다. ' + e.message, 400); }
    }
    return createSkill(user, { ...parsed.fields, scope }, { archive: parsed.archive, macros, extra: parsed.archive ? { macroSet: MACRO_SET } : null, ...(parsed.agency ? { max: agencyMax } : {}) });
  }
  const isAgency = (k) => !!(k && k.scope !== 'builtin' && k.archive && (k.agency || hasAgencyTag(k.tags)));
  /**
   * [hwpx-cowork] 2026-12-04 매크로 재설계: 단추 목록 = 뼈대마다 하나 + 꼴 단추 + 예전 매크로(server/agency-macros.js deriveMacros).
   * 저장할 때 적어 두고(macroSet = MACRO_SET — 12-04 용지·여백·쪽 번호 단추를 더해 3), 그보다 낮은 판의 기관 서식 skill 은 목록을 열 때 한 번 다시 만든다
   */
  async function refreshMacroButtons(user) {
    if (!agencySkillOn()) return;
    for (const k of storedSkills()) {
      if (!visible(k, user) || !isAgency(k) || OFFICE_AGENCY.has(k.agency?.format) || k.macroSet >= MACRO_SET) continue;
      try {
        const { buttons } = await deriveMacros(fs.readFileSync(files.archive(k.id)));
        const cur = readSkill(k.id); if (!cur || cur.version !== k.version) continue;
        if (buttons.length) cur.macros = buttons; else delete cur.macros;
        cur.macroSet = MACRO_SET;
        writeJson(files.skill(cur.id), cur);
      } catch { /* 묶음을 읽지 못하면 예전 단추 그대로 */ }
    }
  }
  async function macroEntry(user, sid, index, version, { needArchive = true, docId = null } = {}) {
    const k = getSkill(sid, user);
    if (k.agency?.format === 'pptx') throw fail('WRONG_KIND', 'PPT 매크로는 PPT 편집기에서 사용합니다.', 400);
    if (k.agency?.format === 'docx') throw fail('WRONG_KIND', 'Word 매크로는 Word 편집기에서 사용합니다.', 400);
    const stale = '매크로가 변경되었습니다. 목록을 다시 열어 주세요.';
    if (docId != null) versionInDoc(user, k, String(docId), version, stale);
    else requireCurrent(k, version, stale);
    if (!Number.isInteger(index) || index < 0 || !k.macros?.[index]) throw fail('NO_MACRO', `매크로를 찾을 수 없습니다. (받은 번호 ${index} · 매크로 ${k.macros?.length || 0}개 — 0부터)`, 404);
    const sha = k.archive?.sha || null;
    const file = files.archive(k.id);
    let bytes = null;
    const getBytes = () => (bytes ??= fs.readFileSync(file));
    if (!(k.macroSet >= 2)) return { k, sha, getBytes, legacy: index };
    const d = await deriveMacros(sha && !needArchive ? null : getBytes(), { sha, needArchive }).catch(() => deriveMacros(getBytes(), { sha, needArchive }));
    const e = d.entries[index];
    if (!e || e.name !== k.macros[index].name || e.kind !== k.macros[index].kind) throw fail('STALE_SKILL', '매크로가 변경되었습니다. 목록을 다시 열어 주세요.', 409);
    let archive = d.archive;
    const getArchive = async () => (archive ??= (await deriveMacros(getBytes(), { sha, needArchive: true })).archive);
    return { k, sha, getBytes, entry: e, getArchive };
  }
  const macroFail = (e) => { if (e?.code === 'INVALID_MACRO' || e?.code === 'SKILL_RESOURCE' || e?.code === 'TABLE_LOOK' || e?.name === 'EngineError') throw fail(e.code || 'INVALID_MACRO', e.message, 400); throw e; };
  async function readMacro(user, sid, index, version, { create = false, docId = null } = {}) {
    const m = await macroEntry(user, sid, index, version, { needArchive: false, docId });
    try {
      if (m.legacy != null) return await macroPayload(m.getBytes(), m.legacy);
      if (m.entry.kind === 'skeleton') return await cachedMacroFragment(m.sha, `sk:${index}`, async () => ({ bytes: skeletonFragment((await (await m.getArchive()).read('agency/skeletons/' + m.entry.file)).bytes, m.entry.slots) }));
      if (m.entry.kind === 'table_look') return { kind: 'table_look', source: m.entry.source };
      // [hwpx-cowork] 2026-12-04 표 단추: ?create=1 = 표 밖에서 누름 → 그 표를 만드는 붙여넣기 조각(server/agency-macros.js tableCreateFragment)
      if (m.entry.kind === 'table' && m.entry.source) return create ? await cachedMacroFragment(m.sha, `tc:${index}`, async () => tableCreateFragment(await m.getArchive(), m.entry)) : { kind: 'table', source: m.entry.source, insert: m.entry.insert };
      // [hwpx-cowork] 2026-12-04 용지·여백·쪽 번호: 예시의 HWPUNIT 그대로(편집기가 setPageDef·setPageNumbering 으로 넣고 다시 읽어 맞춘다)
      if (m.entry.kind === 'page_setup' || m.entry.kind === 'page_number') return { ...m.entry.value, label: m.entry.label };
      return await macroPayload(m.getBytes(), m.entry.legacy);
    } catch (e) { return macroFail(e); }
  }
  /** 꼴 단추: 문서(바이트)의 표에 꼴을 입힌 붙여넣기 조각(표 하나) — 줄·칸·병합·칸 글 그대로 */
  async function applyMacro(user, sid, index, version, docBytes, table, { docId = null } = {}) {
    const m = await macroEntry(user, sid, index, version, { needArchive: false, docId });
    if (m.entry?.kind !== 'table_look' && !(m.entry?.kind === 'table' && m.entry?.source)) throw fail('NOT_LOOK', '표 꼴 매크로만 표에 입힐 수 있습니다.', 400);
    try {
      const look = await cachedMacroLook(m.sha, `lk:${index}`, async () => lookOfEntry(await m.getArchive(), m.entry, { parse: (x) => TableLookSchema.parse(x) }));
      return { bytes: restyledTableFragment(docBytes, String(table || ''), look) };
    } catch (e) { return macroFail(e); }
  }
  /**
   * [hwpx-cowork] 2026-12-07 문서에 기관 서식을 지정할 때 편집기가 들일 역할 스타일 — { names, hwpx(base64) | null }.
   * 지정할 수 있는 사람(그 문서 편집 권한)·그 문서 종류의 skill 만(agencySkillFor). version 이 다르면 409(목록을 다시 열게)
   */
  async function agencyRoleStyles(user, sid, docId, version) {
    const meta = metaOf(docId);
    if (!meta) throw fail('NO_DOC', '문서가 없습니다', 404);
    if (!service.canEdit(user, meta)) throw fail('FORBIDDEN', '이 문서를 고칠 수 있는 사람만 기관 서식 스타일을 넣을 수 있습니다', 403);
    const k = agencySkillFor(sid, user, docId);
    if (OFFICE_AGENCY.has(k.agency?.format)) return { names: [], hwpx: null };
    requireCurrent(k, version);
    const file = files.archive(k.id);
    const sha = k.archive?.sha || null;
    const out = await cachedMacroFragment(sha, 'role-styles', async () => {
      const archive = (await deriveMacros(fs.readFileSync(file), { sha, needArchive: true })).archive;
      return roleStyleCarrier(archive);
    }).catch(macroFail);
    return { skill: { id: k.id, version: k.version || 1 }, names: out.names || [], hwpx: out.bytes ? Buffer.from(out.bytes).toString('base64') : null };
  }
  /** 이 사람이 쓸 수 있는 기관 서식 skill(문서 지정·AI 첨부) */
  function agencySkillFor(sid, user, docId) {
    let k; try { k = getSkill(String(sid), user); } catch { k = null; }
    const kind = metaOf(docId)?.kind || 'hwpx';
    if (!isAgency(k) || (k.agency?.format || 'hwpx') !== kind) {
      // [hwpx-cowork] 2026-12-11 오류 자리 — 무엇이 맞지 않았는지
      const why = !k ? `skill ${quote(sid)} 이 없거나 볼 수 없습니다` : !isAgency(k) ? `${quote(k.name)}(${k.id})은 예시 묶음이 있는 기관 서식 skill 이 아닙니다`
        : `${quote(k.name)}(${k.id})은 ${(k.agency?.format || 'hwpx').toUpperCase()} 서식이라 이 ${kind.toUpperCase()} 문서에 쓰지 않습니다`;
      throw fail('NO_SKILL', `이 문서에서 쓸 수 있는 기관 서식 skill 이 아닙니다 — ${why}`, 404);
    }
    return k;
  }
  // [hwpx-cowork] 2026-12-25(9) 문서에 지정된 기관 서식 skill 의 id 를 읽는 한 곳. withPlannedSkill 이 도는 호출 안에서는 그 호출이 지정하려는 skill 을 읽는다 —
  // dry_run 은 문서의 지정을 바꾸지 않으면서, 같은 호출의 skill_assign 이 적용된 결과(역할 문단의 빈 줄·새 쪽, 표 꼴 기본, 서식 점검)를 미리 보여야 한다.
  // 그 전에는 지정 전 모습으로 미리 보고 저장 때는 지정이 먼저라 쪽 수가 달랐다(6차 운영 실험 E1 7쪽 → 8쪽). 문서의 설정 파일은 쓰지 않는다(다른 사람·다른 호출에는 보이지 않는다)
  const planned = new AsyncLocalStorage();
  const assignedId = (docId, t = null) => { const p = planned.getStore(); return p && p.docId === String(docId) ? p.skill : (t || mainThread(docId)).settings.agencySkill; };
  /**
   * fn 이 도는 동안(그 안의 모든 비동기 일까지) 이 문서에 그 skill 이 지정된 것으로 본다(skillId null = 지정을 푼 것으로). 묶음이 아직 문서에 붙지 않았으면 붙인다
   * (지정할 때와 같은 첨부 — 붙이지 못하면 묶음 없이). → fn({ aid, added }) 의 결과. 부르는 쪽이 먼저 권한을 본다(assignAgencySkill dryRun)
   */
  async function withPlannedSkill(docId, user, skillId, fn) {
    let aid = null; let added = false;
    if (skillId) {
      try { const k = agencySkillFor(skillId, user, docId); const had = k.archive ? bundleAid(metaOf(docId), k) : null; aid = had ?? await skillAttachment(docId, k, user); added = had == null && aid != null; } catch { aid = null; }
    }
    return planned.run({ docId: String(docId), skill: skillId || null }, () => fn({ aid, added }));
  }
  /** [hwpx-cowork] 2026-12-04 문서에 지정한 기관 서식 skill(문서 대화 main 의 settings.agencySkill) */
  // [hwpx-cowork] 2026-12-20 사용자 지시 — 표준서식도 서식묶음 하나: 문서에 표준서식을 서식묶음으로 지정하면 settings.formatBundle = 'standard'
  // (기관 서식 지정 settings.agencySkill 과 함께 두지 않는다 — 하나를 지정하면 다른 하나를 지운다). 응답의 standard = 그 지정이 있는가
  function docAgencySkill(docId, user) {
    const t = mainThread(docId);
    const id = assignedId(docId, t);
    const standard = !id && t.settings.formatBundle === 'standard';
    if (!id) return { skill: null, standard };
    let k; try { k = agencySkillFor(id, user, docId); } catch { return { skill: null, standard: false }; }
    const latest = k.version || 1;
    const n = sentenceCount(k);
    return { skill: { id: k.id, name: k.name, version: latest,
      ...(k.macrosOnly ? { macrosOnly: true } : {}), ...(n ? { sentences: { roles: n, on: sentencesOn(docId) } } : {}) }, standard: false };
  }
  /**
   * [hwpx-cowork] 2026-12-20 사용자 지시 — 만든 서식묶음으로 새 문서를 시작: 이 사람이 볼 수 있는 HWPX 서식묶음(예시 문서가 든 기관 서식 skill — 매크로만 담은 묶음 빼고)
   * → [{ id, name, version, description? }](내 것 → 공용, 이름 차례). 기관 서식이 꺼진 서버는 빈 목록(GET /api/me/new-doc-style 은 칸을 싣지 않는다)
   */
  function formatBundles(user) {
    if (!agencySkillOn() || !user) return [];
    const order = { personal: 0, shared: 1 };
    return storedSkills().filter((k) => visible(k, user) && isAgency(k) && (k.agency?.format || 'hwpx') === 'hwpx' && !k.macrosOnly)
      .sort((a, b) => (order[a.scope] ?? 2) - (order[b.scope] ?? 2) || String(a.name).localeCompare(String(b.name), 'ko'))
      .map((k) => ({ id: k.id, name: k.name, version: k.version || 1, ...(k.description ? { description: [...String(k.description)].slice(0, 200).join('') } : {}) }));
  }
  /** [hwpx-cowork] 2026-12-20 고른 skill 목록([{id,name}]·id 글) → [{id, name, bundle}](요청 기록 r.skillNames — 이름은 그때 이름, bundle = 서식묶음인가). 8개까지 */
  function skillNamesOf(list) {
    const out = [];
    for (const x of (Array.isArray(list) ? list : []).slice(0, 8)) {
      const id = typeof x === 'string' ? x : x?.id; if (!id) continue;
      let k = null; try { k = String(id).startsWith('b:') ? builtinSkills().find((b) => b.id === id) || null : readSkill(String(id)); } catch { k = null; }
      const name = (typeof x === 'object' && x?.name) || k?.name || String(id);
      out.push({ id: String(id), name: String(name), bundle: isAgency(k) });
    }
    return out;
  }
  /** [hwpx-cowork] 2026-12-20 문서에 지정한 서식묶음이 표준서식인가(요청 내용 format·read(view='guide') — server/service.js briefFormat·formatGuide) */
  function docStandardBundle(docId) {
    try { const t = mainThread(docId); return !assignedId(docId, t) && t.settings.formatBundle === 'standard'; } catch { return false; }
  }
  async function setDocAgencySkill(docId, user, sid, opts = {}) {
    const meta = metaOf(docId);
    if (!meta) throw fail('NO_DOC', '문서가 없습니다', 404);
    if (!service.canEdit(user, meta)) throw fail('FORBIDDEN', '이 문서를 고칠 수 있는 사람만 기관 서식을 지정할 수 있습니다', 403);
    // sid === undefined = 지정은 그대로 두고 문장 본보기 켬/끔만 바꾼다
    if (sid != null && typeof sid !== 'string') throw fail('INVALID_CHAT', `sid 는 기관 서식(skill) id·'standard' 또는 null 입니다(받은 값의 꼴: ${typeof sid})`);
    if (sid === '') sid = null;
    // [hwpx-cowork] 2026-12-20 'standard' = 표준서식 서식묶음(HWPX 문서만 — 표준서식 틀은 한/글 문서다)
    const standard = sid === 'standard';
    if (standard && (meta.kind || 'hwpx') !== 'hwpx') throw fail('INVALID_CHAT', `표준서식은 한/글(HWPX) 문서에만 지정합니다(이 문서는 ${String(meta.kind).toUpperCase()})`);
    if (standard && opts.version != null) throw fail('INVALID_CHAT', `표준서식에는 판(version)이 없습니다(받은 값: ${quote(opts.version)})`);
    if (opts.sentences != null && typeof opts.sentences !== 'boolean') throw fail('INVALID_CHAT', `sentences 는 true·false 입니다(받은 값의 꼴: ${typeof opts.sentences})`);
    if (opts.version != null && !(Number.isInteger(opts.version) && opts.version >= 1)) throw fail('INVALID_CHAT', `version 은 1 이상의 판 번호입니다(받은 값: ${quote(opts.version)})`);
    if (opts.version != null && !sid) throw fail('INVALID_CHAT', 'version 은 확인할 서식의 sid 와 함께 보냅니다');
    const k = sid && !standard ? agencySkillFor(sid, user, docId) : null;
    if (k) checkAssignmentVersion(k, opts.version);
    await withLock(`${docId}/${MAIN}`, () => {
      const t = mainThread(docId);
      if (sid !== undefined) {
        if (k) t.settings.agencySkill = k.id;
        else delete t.settings.agencySkill;
        if (standard) t.settings.formatBundle = 'standard'; else delete t.settings.formatBundle;   // [2026-12-20] 하나만 — 진짜 skill·null 은 표준서식 지정을 지운다
      }
      // 기본은 켬 — 끈 것만 적는다(설정 파일이 기능 전과 같게)
      if (opts.sentences === false) t.settings.agencySentences = false; else if (opts.sentences === true) delete t.settings.agencySentences;
      saveThread(t);
    });
    try { service.hub?.broadcast(docId, { type: 'chat', action: 'agency-skill', by: user.name }); } catch { /* 무시 */ }
    // [hwpx-cowork] 2026-12-11 마스터 캐시 미리 데움(skill 지정 — 그 판의 묶음 예시를 읽고 서식 들이기 원본 셈까지, 서버 스레드의 다음 차례에)
    if (k?.archive) { try { service.warmSkillArchive?.(() => fs.readFileSync(files.archive(k.id))); } catch {} }
    return docAgencySkill(docId, user);
  }
  /**
   * [hwpx-cowork] 2026-12-09 MCP skill_assign(server/agency-skill.js runSkillAssign): 이 사람이 볼 수 있는 기관 서식 skill 을 id·이름·/명령으로 찾아 문서에 지정하고
   * 그 묶음을 문서 첨부로 붙인다(뒤 op 의 attachment_id 생략 — assignedSkillAid). key null = 지정 풀기. 권한은 setDocAgencySkill 과 같다(그 문서를 고칠 수 있는 사람)
   */
  async function assignAgencySkill(docId, user, key, { dryRun = false, version = null, prefer = null } = {}) {
    const meta = metaOf(docId);
    if (!meta) throw fail('NO_DOC', '문서가 없습니다', 404);
    if (!service.canEdit(user, meta)) throw fail('FORBIDDEN', '이 문서를 고칠 수 있는 사람의 요청만 기관 서식을 지정할 수 있습니다', 403);
    const before = docAgencySkill(docId, user).skill;
    const previous = before ? { id: before.id, name: before.name, version: before.version } : null;
    if (key == null) {
      if (!dryRun) await setDocAgencySkill(docId, user, null);
      return { assigned: null, previous };
    }
    const want = String(key).trim(); const kind = meta.kind || 'hwpx';
    const list = storedSkills().filter((k) => visible(k, user) && isAgency(k) && (k.agency?.format || 'hwpx') === kind);
    // [2026-12-10 레인 L] 이름이 비슷한 skill 이 여럿일 때: 정확히 같은 이름만 고르고, 같은 이름이 여럿이면 id 로 고르게 알린다.
    // 글 끝의 판('… 판 3'·'3판'·'v3')과 따옴표는 글 전체로 못 찾았을 때만 뗀다(이름에 'v2' 가 든 skill 도 있다)
    // [hwpx-cowork] 2026-12-15 skill_save 는 늘 새 skill(같은 이름이면 「이름 (2)」) — 이 문서에서 그 이름으로 저장하라고 한 새 skill(origin.name)이 있으면 그것을(가장 나중 것). 튜토리얼을 두 번 하면 작성 단계가 옛 skill 을 지정하던 것(검증 지적)
    // [hwpx-cowork] 2026-12-21 id 로 준 skill 은 그대로(검토 — 이 편의 길이 id 를 준 지정보다 앞서지 않게), 이 요청에 고른 skill(prefer)의 이름이면 그것을 먼저
    const byId = list.find((x) => x.id === want);
    const preferred = !byId && prefer?.length ? list.filter((x) => prefer.includes(x.id) && x.name === want) : [];
    const made = byId || preferred.length ? null : list.filter((x) => x.owner === user.name && x.origin?.doc === String(docId) && x.origin?.name === want).sort((x, y) => String(y.createdAt).localeCompare(String(x.createdAt)))[0];
    let got = byId ? { k: byId } : preferred.length === 1 ? { k: preferred[0] } : made ? { k: made } : pickSkill(list, user, want);
    // [hwpx-cowork 2026-12-16] 이 문서에 붙은 skill 묶음 첨부의 id('a3'·'attachment:a3')도 그 skill 로(실제 평가: 두 실행에서 AI 가 첨부 id 로 지정했다).
    // 첨부가 적은 skill(PPT = 묶음 sha · HWPX = skillRef.id)과 같은 skill 이 있을 때만 — 없으면 예전대로 이름으로 찾는다
    if (!got.k && !got.many && /^(?:attachment:)?a\d+$/.test(want)) {
      const att = (meta.attachments || []).find((x) => x.aid === want.replace(/^attachment:/, ''));
      const byAtt = att && list.find((k) => (att.skillRef?.id && k.id === att.skillRef.id) || (att.skillArchiveSha && k.archive?.sha === att.skillArchiveSha));
      if (byAtt) got = { k: byAtt };
    }
    let ver = version;
    if (!got.k && !got.many) {
      const sp = splitSkillKey(want);
      if (sp.key && sp.key !== want) { const again = pickSkill(list, user, sp.key); if (again.k || again.many) { got = again; if (ver == null && sp.version) ver = sp.version; } }
    }
    const label = (x) => `「${x.name}」(${x.id}${x.scope === 'shared' ? ' 공용' : x.owner !== user.name ? ` ${x.owner}` : ''} 판 ${x.version || 1})`;
    if (got.many) throw fail('AMBIGUOUS_SKILL', `이름이 같은 기관 서식 skill 이 여럿입니다 — skill 에 id 를 준다: ${got.many.slice(0, 10).map(label).join(' · ')}`, 409);
    const k = got.k;
    if (!k) {
      const slimList = slimAgencySkills().filter((x) => list.some((y) => y.id === x.id));
      const near = similarSkills(want, slimList).map((c) => list.find((y) => y.id === c.id)).filter(Boolean);
      throw fail('NO_SKILL', `이 문서에 지정할 수 있는 기관 서식 skill 「${want}」 이 없습니다 — ${near.length ? `비슷한 것: ${near.map(label).join(' · ')} · ` : ''}있는 것: ${list.slice(0, 20).map((x) => x.name).join(' · ') || '(없음)'}`, 404);
    }
    if (ver != null && !(Number.isInteger(ver) && ver >= 1)) throw fail('INVALID_CHAT', 'version 은 1 이상의 판 번호입니다');
    checkAssignmentVersion(k, ver);
    const assigned = { id: k.id, name: k.name, version: k.version || 1 };
    if (dryRun) return { assigned, previous };
    await setDocAgencySkill(docId, user, k.id, { version: ver });
    let aid = null; try { aid = await skillAttachment(docId, k, user); } catch { aid = null; }
    return { assigned, previous, ...(aid ? { attachment_id: aid } : {}) };
  }
  /** 이름·/명령·id 로 skill 하나 → { k } | { many:[…] } | {} — id → 내 skill 의 이름·/명령(예전 차례) → 정확히 같은 이름·/명령 → 빈칸·부호를 뺀 이름 */
  function pickSkill(list, user, want) {
    if (!want) return {};
    const cmd = normCommand(want);
    const byId = list.find((x) => x.id === want); if (byId) return { k: byId };
    const mine = list.find((x) => x.owner === user.name && x.scope === 'personal' && (x.name === want || (cmd && x.command === cmd))); if (mine) return { k: mine };
    const exact = list.filter((x) => x.name === want || (cmd && x.command === cmd));
    if (exact.length) return exact.length === 1 ? { k: exact[0] } : { many: exact };
    const sq = squash(want); if (!sq) return {};
    const loose = list.filter((x) => squash(x.name) === sq);
    if (loose.length <= 1) return loose.length ? { k: loose[0] } : {};
    const own = loose.filter((x) => x.owner === user.name && x.scope === 'personal');
    return own.length === 1 ? { k: own[0] } : { many: loose };
  }
  /**
   * [hwpx-cowork] 2026-12-10 지시가 가리킨 기관 서식 skill(레인 L — server/skill-refs.js): 요청자에게 보이는 이 문서 종류의 기관 서식 가운데
   * 지시에 id·/명령·「이름」·이름 전체가 보이는 것(refs, 판 포함)과 비슷한 것(candidates). 이미 이 문서의 서식인 것(같은 판)은 뺀다. 없으면 null
   */
  function skillRefs(docId, by, text) {
    if (!agencySkillOn() || !String(text || '').trim()) return null;
    const kind = metaOf(docId)?.kind || 'hwpx';
    const user = userNamed(by);
    const list = slimAgencySkills().filter((k) => k.format === kind && !k.macrosOnly && visible(k, user));
    if (!list.length) return null;
    const found = findSkillRefs(text, list);
    if (!found.refs.length && !found.candidates.length) return null;
    const t = mainThread(docId); const assigned = t.settings.agencySkill || null;
    const byId = new Map(list.map((k) => [k.id, k]));
    const who = (k) => (k.scope === 'shared' ? { shared: true } : k.owner !== user.name ? { owner: k.owner } : {});
    const refs = [];
    for (const r of found.refs) {
      const k = byId.get(r.id);
      if (k.id === assigned && (r.version == null || r.version === k.version)) continue;
      refs.push({ skill: k.id, name: k.name, latest: k.version, ...(r.version != null ? { version: r.version, ...(k.versions.includes(r.version) ? {} : { versions: k.versions }) } : {}), ...who(k) });
    }
    const candidates = found.candidates.filter((c) => c.id !== assigned).map((c) => { const k = byId.get(c.id); return { skill: k.id, name: k.name, latest: k.version, ...(c.why === 'same_name' ? { same_name: true } : {}), ...who(k) }; });
    return refs.length || candidates.length ? { refs, candidates } : null;
  }
  /** 문서에 지정한 기관 서식 skill 의 묶음이 이미 그 문서 첨부로 있으면 그 aid(AI 가 attachment_id 를 생략했을 때) */
  function assignedSkillAid(docId, user) {
    const t = mainThread(docId);
    const id = assignedId(docId, t);
    const k0 = id ? readSkill(String(id)) : null;
    if (!k0?.archive) return null;
    const meta = metaOf(docId);
    if (OFFICE_AGENCY.has(meta?.kind)) return user && visible(k0, user) && k0.agency?.format === meta.kind
      ? (meta.attachments || []).find(a => a.skillArchiveSha === k0.archive.sha)?.aid ?? null : null;
    return bundleAid(meta, k0);
  }
  /**
   * [hwpx-cowork] 2026-12-23 이 문서를 예시로 배워 저장한 기관 서식(지정은 하지 않은 학습 문서) → { id, name, aid(가장 나중 묶음 첨부), others? } | null.
   * 서식(기관 서식·표준서식)이 지정된 문서면 null — 지정이 먼저다. 틀이 없는 매크로만 담은 묶음은 고르지 않는다. 학습한 AI 가 방금 만든 서식을 되읽을 때만 쓴다(계획 문서 실험 — read(view='frame'·'skill_eval') 이 '지정된 skill 이 없다'로 거절). 배운 서식이 둘 이상이면 가장 나중 것이고 others 에 나머지를 싣는다
   */
  function learnedSkill(docId, user) {
    if (!agencySkillOn()) return null;
    const meta = metaOf(docId); if (!meta || !canReadDoc(user, meta)) return null;
    const t = mainThread(docId); if (assignedId(docId, t) || t.settings?.formatBundle) return null;
    const got = new Map();   // skill id → 가장 나중에 붙은 묶음
    for (const a of meta.attachments || []) {
      const ref = a.generated ? bundleRef(a) : null; if (!ref) continue;
      const k = readSkill(ref.id); if (!isAgency(k) || k.macrosOnly || !visible(k, user) || k.origin?.doc !== String(docId)) continue;
      got.delete(ref.id); got.set(ref.id, { id: k.id, name: k.name, aid: String(a.aid) });
    }
    const list = [...got.values()]; if (!list.length) return null;
    return { ...list.at(-1), ...(list.length > 1 ? { others: list.slice(0, -1) } : {}) };
  }
  /**
   * [hwpx-cowork] 2026-12-14 서식 점검(검토용 — _formatCheckCtx 가 assignedSkillAid 가 null 일 때만): 문서에 지정한 기관 서식 묶음이 아직 첨부되지 않았을 때
   * 동기 · 읽기만(문서 첨부·대화 파일을 쓰지 않는다 — 경로로 내보내지 않는 서버 안 점검용). 기관 서식이 꺼져 있으면 null.
   * 공개 범위: user 를 주면 그 사람이 그 문서를 볼 수 있고 그 skill 이 보일 때만. user 없이는 공용 skill, 또는 개인 skill 이면 주인이 그 문서를 고칠 수 있을 때만
   * (개인 skill 은 주인만 지정할 수 있다 — 주인이 그 문서에서 손을 뗀 뒤에는 쓰지 않는다)
   */
  function assignedAgencyArchive(docId, user = null) {
    if (!agencySkillOn()) return null;
    const meta = metaOf(docId);
    if (!meta) return null;
    if (user && !canReadDoc(user, meta)) return null;
    // 읽는 사이 skill 이 새 판이 되면(묶음을 갈아 씀) sha 가 맞지 않는다 — 한 번 더 읽는다
    for (let tries = 0; tries < 2; tries++) {
      const id = assignedId(docId);
      const k0 = id ? readSkill(String(id)) : null;
      if (!isAgency(k0) || (k0.agency?.format || 'hwpx') !== (meta.kind || 'hwpx')) return null;
      const allowed = user ? visible(k0, user)
        : k0.scope === 'shared' || (k0.scope === 'personal' && !!k0.owner && !!service.canEdit(userNamed(k0.owner), meta));
      if (!allowed) return null;
      if (!k0.archive) return null;
      const file = files.archive(k0.id);
      let bytes; try { bytes = fs.readFileSync(file); } catch { continue; }
      const sha = crypto.createHash('sha256').update(bytes).digest('hex');
      if (!k0.archive.sha || k0.archive.sha === sha) return { bytes, sha };
    }
    return null;
  }
  function bundleRef(entry) {
    if (entry?.skillRef) return entry.skillRef;
    const result = entry?.generated;
    if (!result?.sha256) return null;
    const match = /^skill:(k[0-9a-f]{12}):v([1-9]\d*)$/.exec(result.sourceFileId);
    return match ? { id: match[1], version: Number(match[2]), sha: result.sha256 } : null;
  }
  function matchesBundle(ref, k) {
    if (!k?.archive || ref?.id !== k.id) return false;
    return k.archive.sha && ref.sha ? ref.sha === k.archive.sha : ref.version === (k.version || 1);
  }
  function isPastAgencyBundle(entry) {
    const ref = bundleRef(entry);
    if (!ref) return false;
    const k = readSkill(String(ref.id));
    return isAgency(k) && !matchesBundle(ref, k);
  }
  /** [hwpx-cowork] 2026-12-24 이전 판 묶음 첨부 → 그 skill 의 지금 판과 이 문서에 붙은 지금 판 첨부 번호(없으면 aid null) — 오류·영수증이 바꿀 번호를 바로 알린다 */
  function currentBundleOf(docId, entry) {
    const ref = bundleRef(entry); const k = ref ? readSkill(String(ref.id)) : null;
    if (!isAgency(k)) return null;
    return { id: k.id, name: k.name, version: k.version || 1, aid: bundleAid(metaOf(docId), k) };
  }
  function bundleAid(meta, k) {
    return (meta?.attachments || []).findLast(a => matchesBundle(bundleRef(a), k))?.aid ?? null;
  }
  /** 지정한 기관 서식 skill 을 skill 목록 앞에 더한다(늘 쓰는 skill 과 겹치면 한 번) */
  const withAssigned = (docId, ids) => {
    if (!agencySkillOn()) return ids || [];
    const a = docId ? mainThread(docId).settings.agencySkill : null;
    return a ? [...new Set([...(ids || []), a])] : (ids || []);
  };
  // [hwpx-cowork] 2026-12-06 문장 본보기 — skill 지침(SKILL.md)에는 넣지 않고, 문서 설정이 켜졌을 때만 요청 지침 끝에 짧게(SENTENCE_BUDGET) 붙인다.
  // 본보기가 없는 skill·끈 문서는 지침이 기능 전과 같다(토큰 0)
  const sentenceCount = (k) => (Array.isArray(k?.agency?.sentences) ? k.agency.sentences.length : 0);
  const sentencesOn = (docId) => !!docId && mainThread(docId).settings.agencySentences !== false;
  const withSentences = (docId, skills) => {
    if (!agencySkillOn() || !sentencesOn(docId)) return skills;
    return skills.map((k) => {
      if (!isAgency(k) || !sentenceCount(k)) return k;
      const block = sentencesBlock(k.agency.sentences);
      return block ? { ...k, instructions: `${k.instructions || ''}\n\n${block}` } : k;
    });
  };
  // [hwpx-cowork] 2026-12-22 요청 지침에 싣는 기관 서식 SKILL.md 의 '문서 틀' 줄을 지금 틀의 번호·수준으로(저장된 지침·묶음은 그대로 — server/agency-frame.js currentSkillText)
  const withFrames = (skills) => (!agencySkillOn() ? skills : skills.map((k) => {
    if (!isAgency(k) || !k.archive || (k.agency?.format || 'hwpx') !== 'hwpx') return k;
    const instructions = currentSkillText(service, k.instructions, { sha: k.archive.sha || null, bytes: () => fs.readFileSync(files.archive(k.id)) });
    return instructions === k.instructions ? k : { ...k, instructions };
  }));
  async function exportSkill(user, sid) {
    const k = getSkill(sid, user);
    let archive = null;
    if (k.archive) { try { archive = fs.readFileSync(files.archive(k.id)); } catch { archive = null; } }
    return { name: `${(k.command || k.name).replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40) || 'skill'}.skill`, bytes: await exportSkillArchive(k, archive) };
  }
  /** 이 사용자가 쓸 skill 목록(보이는 것만, 차례 유지). 못 찾은 id 는 건너뛴다 */
  function resolveSkills(ids, user, docId) {
    const out = [];
    const kind = docId ? metaOf(docId)?.kind || 'hwpx' : null;
    for (const id of [...new Set((ids || []).map(String))].slice(0, CHAT_LIMITS.skillsPerTurn)) {
      try {
        const k = getSkill(id, user);
        if (kind && isAgency(k) && ((k.agency?.format || 'hwpx') !== kind || (OFFICE_AGENCY.has(kind) && !agencySkillOn()))) continue;
        out.push(kind === 'pptx' ? pptxBuiltin(k) : kind === 'docx' ? docxBuiltin(k) : k);
      } catch { /* 지워졌거나 볼 수 없음 */ }
    }
    return out;
  }
  function noteUses(skills) {
    for (const k of skills) {
      if (k.scope === 'builtin') continue;
      try { const cur = readSkill(k.id); if (cur) writeJson(files.skill(k.id), { ...cur, uses: (cur.uses || 0) + 1 }); } catch { /* 셈 실패는 무시 */ }
    }
  }
  async function skillAttachment(docId, k, user) {
    if (!k.archive) return null;
    const meta = metaOf(docId);
    const pptx = OFFICE_AGENCY.has(k.agency?.format);   // PPT·Word 묶음은 sha 로 찾는다(skillArchiveSha)
    const same = pptx ? (meta?.attachments || []).find((a) => a.skillArchiveSha === k.archive.sha)?.aid : bundleAid(meta, k);
    if (same) return same;
    const file = files.archive(k.id);
    let bytes; try { bytes = fs.readFileSync(file); } catch { return null; }
    // [2026-12-10 레인 L] 붙인 묶음이 어느 skill 의 몇 판인지 적는다(skillRef) — 문서가 자기 판을 찾는다(assignedSkillAid)
    const view = await service.addAttachment(docId, { name: k.archive.name, bytes, ...(pptx ? { skillArchiveSha: k.archive.sha } : { skillRef: { id: k.id, version: k.version || 1, ...(k.archive.sha ? { sha: k.archive.sha } : {}) } }) }, user);
    return view?.aid || null;
  }

  // ───────── 대화 ─────────
  /**
   * 문서 대화(id 'main'): 문서에 속한 대화 하나 — 그 문서를 볼 수 있는 사람 모두가 보고 보낸다.
   * 파일(main.json)에는 대화 탭에서 보낸 차례의 기록(글·skill·지침 해시)과 거둔 AI 작업(hidden)·대화 설정만 두고,
   * 차례 목록은 그 문서의 요청에서 만든다(effectiveTurns) — AI 작업 탭·메모에서 맡긴 요청도 그대로 차례가 된다(예전 요청 포함)
   */
  function mainThread(docId) {
    const saved = readJson(files.thread(docId, MAIN));
    const base = { v: 1, docId, createdAt: null, updatedAt: null, seq: 0, turns: [], prompts: {}, hidden: [],
      settings: { mode: 'edit', prompt: '', skills: [], route: 'auto', runSettings: null, reply: null, memo: null, historyMode: null } };
    const t = { ...base, ...(isObj(saved) ? saved : {}) };
    if (isObj(t.settings)) delete t.settings.agencySkillVersion;
    return { ...t, id: MAIN, main: true, docId, owner: null, title: MAIN_TITLE, titleBy: 'fixed', pinned: true, archived: false, shared: true,
      settings: { ...base.settings, ...(isObj(t.settings) ? t.settings : {}) }, turns: Array.isArray(t.turns) ? t.turns : [], hidden: Array.isArray(t.hidden) ? t.hidden : [], prompts: isObj(t.prompts) ? t.prompts : {} };
  }
  const readThread = (docId, tid) => (String(tid) === MAIN ? mainThread(docId) : TID.test(String(tid)) ? readJson(files.thread(docId, tid)) : null);
  /** 요청의 지시를 이 사람이 볼 수 있는가(AI 작업 탭과 같은 규칙 — service._reqView 의 instructionHidden) */
  const instructionHidden = (meta, r, user) => { try { return !!service._reqView(meta, r, user).instructionHidden; } catch { return r.by !== user.name; } };
  const userNamed = (name) => (config.users || []).find((u) => u.name === name) || { name, role: 'editor' };
  /**
   * 대화의 차례 목록. 보통 대화 = 파일의 차례. 문서 대화 = 그 문서의 요청(대화 차례가 아니거나 문서 대화로 보낸 것)을 요청 차례대로 +
   * 아직 요청이 생기기 전의 보낸 차례. AI 작업 차례는 origin 'ai'(메모 답장에서 맡긴 것은 'memo'), 글 = 지시(없으면 작업 종류 이름)
   */
  function effectiveTurns(t, meta) {
    if (!t.main) return t.turns;
    const stored = new Map(t.turns.map((u) => [u.id, u]));
    const hidden = new Set(t.hidden || []);
    const out = []; const used = new Set();
    for (const r of [...(meta?.requests || [])].sort((a, b) => a.rid - b.rid)) {
      if (r.chat && r.chat.thread !== MAIN) continue;
      const u = r.chat ? stored.get(r.chat.turn) : null;
      if (u) { used.add(u.id); out.push({ ...u, rid: r.rid, origin: 'chat' }); continue; }
      out.push({ id: `r${r.rid}`, at: r.at, by: r.by, text: r.instruction || '', mode: r.chat?.mode || null, origin: r.followUp ? 'memo' : 'ai', kindLabel: r.label || null,
        target: targetLabel(r.target), attachments: r.attachments || [], skills: Array.isArray(r.skills) ? r.skills : [], prompt: null, rid: r.rid, superseded: hidden.has(r.rid) });
    }
    for (const u of t.turns) if (!used.has(u.id) && !u.superseded) out.push({ ...u, origin: 'chat' });   // 요청이 아직 없는 차례(보내는 중)
    return out;
  }
  /** 차례 글(앞 대화·목록용): 지시가 없으면 작업 종류 이름 */
  const turnText = (u) => str(u.text) || (u.kindLabel ? `[${u.kindLabel}]` : '');
  function saveThread(t) {
    // 어느 차례도 가리키지 않는 지침 글은 지운다
    const used = new Set(t.turns.map((u) => u.prompt).filter(Boolean));
    for (const h of Object.keys(t.prompts || {})) if (!used.has(h)) delete t.prompts[h];
    writeJson(files.thread(t.docId, t.id), t);
  }
  function threadFiles(docId) {
    let names = [];
    try { names = fs.readdirSync(files.threads(docId)).filter((n) => /^t[0-9a-f]{12}\.json$/.test(n)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const out = [];
    for (const n of names) { try { const t = readJson(path.join(files.threads(docId), n)); if (t?.docId === docId) out.push(t); } catch { /* 건너뜀 */ } }
    return out;
  }
  const readable = (t, user) => t.main || t.owner === user.name || t.shared === true;
  /** own: 보내기·고치기 권한 — 보통 대화는 주인만, 문서 대화는 그 문서를 볼 수 있는 사람 모두(문서 읽기는 경로 문이 먼저 본다) */
  function threadFor(docId, tid, user, { own = false } = {}) {
    const t = readThread(docId, tid);
    if (!t || t.docId !== docId || !readable(t, user)) throw fail('NO_THREAD', '대화가 없습니다', 404);
    if (own && !t.main && t.owner !== user.name) throw fail('FORBIDDEN', '대화를 시작한 사람만 고칠 수 있습니다 — 공유받은 대화는 [이어서 대화]로 내 대화를 만드세요', 403);
    return t;
  }
  const canEditDoc = (docId, user) => { const meta = metaOf(docId); return !!meta && service.canEdit(user, meta); };
  const mainFixed = () => fail('MAIN_FIXED', '문서 대화는 문서에 속한 대화라 이름 바꾸기·고정·공유·보관·삭제를 하지 않습니다', 400);
  function newThread(docId, user, { title = '', mode = null, settings = {} } = {}) {
    const at = nowIso();
    return {
      v: 1, id: newId('t'), docId, owner: user.name, title: clip(title || '새 대화', CHAT_LIMITS.title), titleBy: title ? 'user' : 'auto',
      createdAt: at, updatedAt: at, pinned: false, archived: false, shared: false,
      settings: { mode: CHAT_MODES.includes(mode) ? mode : me(user.name).mode, prompt: '', skills: [], route: 'auto', runSettings: null, reply: null, memo: null, historyMode: null, ...settings },
      seq: 0, turns: [], prompts: {},
    };
  }
  const requestOf = (meta, t, u) => {
    if (!meta) return null;
    if (u.rid != null) return meta.requests.find((r) => r.rid === u.rid) || null;
    return meta.requests.find((r) => r.chat?.thread === t.id && r.chat?.turn === u.id) || null;
  };
  function reqBrief(r, meta, user) {
    if (!r) return null;
    return {
      rid: r.rid, by: r.by, status: r.status, ...(r.clarifications?.length && !instructionHidden(meta, r, user) ? { clarifications: r.clarifications } : {}), route: r.route ?? null, handledBy: r.handledBy || null, at: r.at, doneAt: r.doneAt || null,
      reply: replyOf(r), error: (r.status === 'failed' && !instructionHidden(meta, r, user) ? withSource(r.error, r.errorSource) : r.error) || null, results: resultCounts(r, meta), attempt: 1 + (r.log || []).filter((l) => l.action === 'retry' || l.action === 'answer').length,
      model: r.model || null,
    };
  }
  /**
   * 차례 하나를 이 사람에게 보일 꼴로. 문서 대화의 남의 요청 지시는 AI 작업 탭처럼 숨긴다(hidden — 글 없음).
   * 주인이 공유한 따로 대화는 주인이 보이려고 공유한 것이라 그대로 보인다
   */
  function turnView(t, u, user, meta) {
    const r = requestOf(meta, t, u);
    const by = u.by || t.owner || null;
    const hidden = !!t.main && (r ? instructionHidden(meta, r, user) : (!!by && by !== user.name));
    return { id: u.id, at: u.at, by, mine: by === user.name, text: hidden ? null : u.text, hidden, mode: u.mode || null, origin: u.origin || 'chat', kindLabel: u.kindLabel || null, history: !!u.history,
      target: u.target, attachments: u.attachments || [], skills: u.skills || [], superseded: !!u.superseded, rid: r?.rid ?? u.rid ?? null,
      request: reqBrief(r, meta, user), error: u.error || null, editOf: u.editOf || null };
  }
  function threadView(t, user, meta = metaOf(t.docId)) {
    const turns = effectiveTurns(t, meta);
    return {
      id: t.id, docId: t.docId, title: t.title, titleBy: t.titleBy, owner: t.owner, main: !!t.main,
      // mine = 이 대화에 보낼 수 있는가(문서 대화는 누구나), canEditSettings = 대화 설정을 바꿀 수 있는가(문서 대화는 문서를 고칠 수 있는 사람)
      mine: t.main ? true : t.owner === user.name, canEditSettings: t.main ? canEditDoc(t.docId, user) : t.owner === user.name, shared: !!t.shared,
      pinned: !!t.pinned, archived: !!t.archived, createdAt: t.createdAt || turns[0]?.at || null, updatedAt: t.updatedAt || turns.at(-1)?.at || null, settings: { ...t.settings },
      turns: turns.map((u) => turnView(t, u, user, meta)),
    };
  }
  function threadSummary(t, user, meta) {
    const live = effectiveTurns(t, meta).filter((u) => !u.superseded);
    const last = live.at(-1);
    const lv = last ? turnView(t, last, user, meta) : null;
    const lastText = !lv ? '' : lv.hidden ? `${lv.by} 님의 AI 작업` : turnText(lv);
    return { id: t.id, title: t.title, owner: t.owner, main: !!t.main, mine: t.main ? true : t.owner === user.name, shared: !!t.shared, pinned: !!t.pinned, archived: !!t.archived,
      createdAt: t.createdAt || live[0]?.at || null, updatedAt: (t.main ? last?.at : t.updatedAt) || t.updatedAt || null, count: live.length, mode: t.settings?.mode || 'edit',
      last: clip(lastText.replace(/\s+/g, ' '), 80), status: lv?.request?.status || null };
  }
  function listThreads(docId, user, { q = '', archived = false } = {}) {
    const meta = metaOf(docId);
    const needle = str(q).trim().toLowerCase();
    const hit = (t) => {
      if (!needle || t.title.toLowerCase().includes(needle)) return true;
      return effectiveTurns(t, meta).some((u) => {
        if (u.superseded) return false;
        const v = turnView(t, u, user, meta);
        return (!v.hidden && turnText(v).toLowerCase().includes(needle)) || replyOf(requestOf(meta, t, u)).toLowerCase().includes(needle);
      });
    };
    const list = threadFiles(docId).filter((t) => readable(t, user))
      .filter((t) => (archived ? t.archived : !t.archived))
      .filter(hit)
      .sort((a, b) => (Number(!!b.pinned) - Number(!!a.pinned)) || String(b.updatedAt).localeCompare(String(a.updatedAt)));
    // 문서 대화는 늘 맨 앞(보관함에는 없다)
    const main = mainThread(docId);
    return [...(!archived && hit(main) ? [main] : []), ...list].map((t) => threadSummary(t, user, meta));
  }
  function overview(docId, user) {
    const meta = metaOf(docId);
    return { threads: listThreads(docId, user), archivedCount: threadFiles(docId).filter((t) => readable(t, user) && t.archived).length,
      docPrompt: { ...docPrompt(docId), canEdit: !!meta && service.canEdit(user, meta) } };
  }
  async function createThread(docId, user, body = {}) {
    assertOn();
    const mine = threadFiles(docId).filter((t) => t.owner === user.name).length;
    if (mine >= CHAT_LIMITS.threadsPerUser) throw fail('TOO_MANY', `한 문서에 대화는 ${CHAT_LIMITS.threadsPerUser}개까지입니다 — 오래된 대화를 삭제하세요`, 409);
    const t = newThread(docId, user, { title: str(body.title).trim(), mode: body.mode });
    if (isObj(body.settings)) Object.assign(t.settings, cleanSettings(body.settings, user));
    await withLock(`${docId}/${t.id}`, () => saveThread(t));
    broadcast(docId, t, 'create');
    return threadView(t, user);
  }
  function cleanSettings(s, user) {
    const out = {};
    for (const [k, v] of Object.entries(s)) {
      if (k === 'mode') { if (!CHAT_MODES.includes(v)) throw fail('INVALID_CHAT', '모드는 ask·edit·review 중 하나입니다'); out.mode = v; }
      else if (k === 'prompt') { if (typeof v !== 'string' || chars(v) > CHAT_LIMITS.prompt) throw fail('INVALID_CHAT', `대화 지침은 ${CHAT_LIMITS.prompt}자까지입니다`); out.prompt = v.replace(/\r\n/g, '\n').trim(); }
      else if (k === 'skills') {
        if (!Array.isArray(v) || v.length > CHAT_LIMITS.skillsPerTurn || v.some((x) => typeof x !== 'string')) throw fail('INVALID_CHAT', `대화에 늘 쓰는 skill 은 ${CHAT_LIMITS.skillsPerTurn}개까지입니다`);
        out.skills = resolveSkills(v, user).map((k2) => k2.id);
      } else if (k === 'route') { if (!ROUTES.includes(v)) throw fail('INVALID_CHAT', '보낼 곳은 auto·agent·server·queue 중 하나입니다'); out.route = v; }
      else if (k === 'runSettings') { if (v !== null && !isObj(v)) throw fail('INVALID_CHAT', 'runSettings 는 객체 또는 null 입니다'); out.runSettings = v ? { kind: str(v.kind).slice(0, 40), model: str(v.model).slice(0, 200), effort: str(v.effort).slice(0, 40) } : null; }
      else if (k === 'reply') { if (v !== null && !REPLY_STYLES.includes(v)) throw fail('INVALID_CHAT', `답변 방식이 올바르지 않습니다 — 받은 값 ${quote(v)} · 고를 수 있는 것: ${REPLY_STYLES.join('·')}·null`); out.reply = v; }
      else if (k === 'memo') { if (v !== null && typeof v !== 'boolean') throw fail('INVALID_CHAT', 'memo 는 true·false·null 입니다'); out.memo = v; }
      else if (k === 'historyMode') { if (v !== null && !HISTORY_MODES.includes(v)) throw fail('INVALID_CHAT', '앞 대화 보내기는 read·send·null 입니다'); out.historyMode = v; }
      else if (k === 'agencySkill') { /* 문서 지정 기관 서식 — PUT /api/docs/:id/agency-skill 로만 바꾼다 */ }
      else throw fail('INVALID_CHAT', `바꿀 수 없는 대화 설정입니다: ${k} — 바꿀 수 있는 것: mode · prompt · skills · route · runSettings · reply · memo · historyMode`);
    }
    return out;
  }
  async function patchThread(docId, tid, user, body = {}) {
    if (!isObj(body)) throw fail('INVALID_CHAT', '바꿀 내용이 필요합니다');
    const t = await withLock(`${docId}/${tid}`, () => {
      const t0 = threadFor(docId, tid, user, { own: true });
      // 문서 대화: 설정만, 문서를 고칠 수 있는 사람만
      if (t0.main) {
        if (Object.keys(body).some((k) => k !== 'settings')) throw mainFixed();
        if (!canEditDoc(docId, user)) throw fail('FORBIDDEN', '문서 대화 설정은 이 문서를 고칠 수 있는 사람만 바꿉니다', 403);
      }
      for (const [k, v] of Object.entries(body)) {
        if (k === 'title') { const s = str(v).replace(/\s+/g, ' ').trim(); if (!s || chars(s) > CHAT_LIMITS.title) throw fail('INVALID_CHAT', `대화 이름은 1~${CHAT_LIMITS.title}자입니다`); t0.title = s; t0.titleBy = 'user'; }
        else if (['pinned', 'archived', 'shared'].includes(k)) { if (typeof v !== 'boolean') throw fail('INVALID_CHAT', `${k} 는 true·false 입니다`); t0[k] = v; }
        else if (k === 'settings') { if (!isObj(v)) throw fail('INVALID_CHAT', 'settings 는 객체입니다'); Object.assign(t0.settings, cleanSettings(v, user)); }
        else throw fail('INVALID_CHAT', `바꿀 수 없는 항목입니다: ${k} — 바꿀 수 있는 것: title · pinned · archived · shared · settings`);
      }
      t0.updatedAt = nowIso();
      saveThread(t0);
      return t0;
    });
    broadcast(docId, t, 'update');
    return threadView(t, user);
  }
  async function deleteThread(docId, tid, user) {
    if (String(tid) === MAIN) throw mainFixed();
    const t = await withLock(`${docId}/${tid}`, () => { const t0 = threadFor(docId, tid, user, { own: true }); removeFile(files.thread(docId, t0.id)); return t0; });
    broadcast(docId, t, 'delete');
    try { service?.aiSessions?.forgetThread(user, docId, t.id); } catch (e) { console.error('[AI 세션] 대화 기억 지우기를 맡기지 못했습니다:', e.message); }   // 2026-12-23 실행기 PC 의 이어지는 대화도
    return { deleted: t.id };
  }
  /** 대화 복제(이어서 대화): 공유받은 대화나 내 대화의 한 차례까지를 내 새 대화로. 앞 차례의 요청·답은 그대로 가리킨다 */
  async function duplicateThread(docId, tid, user, { upTo = null } = {}) {
    assertOn();
    const src = threadFor(docId, tid, user);
    const meta = metaOf(docId);
    let turns = effectiveTurns(src, meta).filter((u) => !u.superseded);
    if (upTo) { const i = turns.findIndex((u) => u.id === upTo); if (i < 0) throw fail('NO_TURN', `그 차례가 없습니다(받은 upTo ${quote(upTo)})`, 404); turns = turns.slice(0, i + 1); }
    // 지시를 볼 수 없는 남의 차례는 옮기지 않는다(문서 대화)
    turns = turns.filter((u) => !turnView(src, u, user, meta).hidden);
    const t = newThread(docId, user, { title: clip(`${src.title} (이어서)`, CHAT_LIMITS.title), mode: src.settings?.mode });
    t.titleBy = 'user';
    t.settings = { ...t.settings, ...src.settings, skills: resolveSkills(src.settings?.skills, user).map((k) => k.id) };
    t.turns = turns.map((u, i) => ({ ...u, id: `u${i + 1}`, text: u.origin === 'chat' || !u.origin ? u.text : turnText(u), mode: u.mode || 'edit',
      rid: requestOf(meta, src, u)?.rid ?? u.rid ?? null, copiedFrom: { thread: src.id, turn: u.id } }));
    t.seq = t.turns.length;
    t.prompts = Object.fromEntries(Object.entries(src.prompts || {}).filter(([h]) => t.turns.some((u) => u.prompt === h)));
    await withLock(`${docId}/${t.id}`, () => saveThread(t));
    broadcast(docId, t, 'create');
    return threadView(t, user);
  }

  /**
   * 한 차례 보내기: 차례를 먼저 적고(화면이 바로 보인다) → 요청 만들기(서버 AI 면 처리까지 기다린다) → 요청 번호를 적는다.
   * body = { thread?, text, mode?, target?, attachments?, skills?, route?, runSettings?, replace?(고쳐 다시 보낼 차례 id), title? }
   */
  async function send(docId, user, body = {}) {
    assertOn();
    if (!isObj(body)) throw fail('INVALID_CHAT', '보낼 내용이 필요합니다');
    const text = str(body.text).replace(/\r\n/g, '\n').trim();
    if (!text) throw fail('NO_TEXT', '보낼 글이 필요합니다');
    if (chars(text) > CHAT_LIMITS.text) throw fail('TOO_LONG', `한 번에 ${CHAT_LIMITS.text}자까지 보낼 수 있습니다`);
    if (body.mode != null && !CHAT_MODES.includes(body.mode)) throw fail('INVALID_CHAT', '모드는 ask·edit·review 중 하나입니다');
    if (body.route != null && body.route !== '' && !ROUTES.includes(body.route)) throw fail('INVALID_CHAT', '보낼 곳은 auto·agent·server·queue 중 하나입니다');
    if (body.replace != null && !UID.test(String(body.replace))) throw fail('INVALID_CHAT', `고칠 차례가 올바르지 않습니다(받은 값 ${quote(body.replace)} — u<번호>·r<요청 번호> 꼴)`);
    if (body.attachments != null && (!Array.isArray(body.attachments) || body.attachments.length > 20)) throw fail('INVALID_CHAT', '첨부는 20개까지입니다');
    if (body.history != null && typeof body.history !== 'boolean') throw fail('INVALID_CHAT', 'history 는 true·false 입니다');
    const meta0 = metaOf(docId);
    if (!meta0) throw fail('NO_DOC', '문서가 없습니다', 404);
    const known = new Set((meta0.attachments || []).map((a) => a.aid));
    const aids = [...new Set((body.attachments || []).map(String))].filter((a) => known.has(a));
    let created = false; const cancel = []; const marked = [];
    // [hwpx-cowork] 2026-12-20 같은 차례 두 번 막기: 웹이 보낸 차례 열쇠(clientKey)가 이 사람의 앞 차례에 있으면 차례·요청을 새로 만들지 않고 그 차례를 돌려준다
    // (응답을 못 받고 다시 보냄 — 요청 창의 service.createRequest clientKey 와 같은 규칙). 대화를 처음 여는 보내기(thread 없음)는 내 대화들에서 찾는다
    const clientKey = typeof body.clientKey === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(body.clientKey) ? body.clientKey : null;
    const keyed = (t0) => (clientKey ? (t0.turns || []).find((x) => x.clientKey === clientKey && x.by === user.name) || null : null);
    const step1 = await withLock(`${docId}/${body.thread || 'new'}`, () => {
      let t = body.thread ? threadFor(docId, String(body.thread), user, { own: true }) : null;
      if (clientKey) {
        for (const t0 of t ? [t] : threadFiles(docId).filter((x) => x.owner === user.name)) { const u0 = keyed(t0); if (u0) return { reused: { t: t0, u: u0 } }; }
      }
      if (!t) {
        if (threadFiles(docId).filter((x) => x.owner === user.name).length >= CHAT_LIMITS.threadsPerUser) throw fail('TOO_MANY', `한 문서에 대화는 ${CHAT_LIMITS.threadsPerUser}개까지입니다`, 409);
        t = newThread(docId, user, { title: str(body.title).trim(), mode: body.mode });
        if (!body.title) { t.title = clip(text.replace(/\s+/g, ' '), 30); t.titleBy = 'auto'; }
        created = true;
      }
      if (t.turns.filter((u) => !u.superseded).length >= CHAT_LIMITS.turns) throw fail('TOO_MANY', `한 대화는 ${CHAT_LIMITS.turns}차례까지입니다 — 새 대화를 시작하세요`, 409);
      let editOf = null;
      if (body.replace && t.main) {
        // 문서 대화: 여러 사람이 함께 쓰므로 고친 그 차례(내 것)만 거둔다 — 뒤 차례는 그대로
        const meta = metaOf(docId);
        const u = effectiveTurns(t, meta).find((x) => x.id === body.replace && !x.superseded);
        if (!u) throw fail('NO_TURN', `고칠 차례가 없습니다(받은 차례 ${quote(body.replace)} — 없거나 이미 고쳐 다시 보낸 차례)`, 404);
        if ((u.by || '') !== user.name) throw fail('FORBIDDEN', '내가 보낸 차례만 고쳐 다시 보낼 수 있습니다', 403);
        editOf = u.id;
        const stored = t.turns.find((x) => x.id === u.id);
        if (stored) { stored.superseded = true; marked.push(u.id); }
        else if (u.rid != null && !t.hidden.includes(u.rid)) { t.hidden.push(u.rid); marked.push(`r:${u.rid}`); }
        const r = requestOf(meta, t, u);
        if (r && ['pending', 'working', 'awaiting_answer'].includes(r.status)) cancel.push(r.rid);
      } else if (body.replace) {
        const i = t.turns.findIndex((u) => u.id === body.replace && !u.superseded);
        if (i < 0) throw fail('NO_TURN', `고칠 차례가 없습니다(받은 차례 ${quote(body.replace)} — 없거나 이미 고쳐 다시 보낸 차례)`, 404);
        editOf = t.turns[i].id;
        const meta = metaOf(docId);
        for (const u of t.turns.slice(i)) {
          if (u.superseded) continue;
          u.superseded = true; marked.push(u.id);
          const r = requestOf(meta, t, u);
          if (r && ['pending', 'working', 'awaiting_answer'].includes(r.status)) cancel.push(r.rid);
        }
      }
      const mine = me(user.name);
      const mode = body.mode || t.settings.mode || mine.mode;
      if (!t.main) t.settings.mode = mode;   // 문서 대화의 모드는 함께 쓰는 설정이라 보낸 모드로 바꾸지 않는다
      const skills = resolveSkills(withAssigned(docId, [...(t.settings.skills || []), ...(Array.isArray(body.skills) ? body.skills : [])]), user, docId);
      const instructions = composeInstructions({ org: org().prompt, mine: mine.prompt, doc: docPrompt(docId).prompt, thread: t.settings.prompt, skills: withSentences(docId, withFrames(skills)), reply: t.settings.reply || mine.reply });
      const ph = instructions ? hash(instructions).slice(0, 16) : null;
      if (ph) t.prompts[ph] = instructions;
      t.seq += 1;
      // 앞 대화를 이 차례에 함께 보내는가: 보낼 때 고른 것(body.history) → 대화 설정 → 내 기본(read = 보내지 않음 — AI 가 필요하면 read(view='chat')로 읽는다)
      const history = typeof body.history === 'boolean' ? body.history : (t.settings.historyMode ?? mine.historyMode) === 'send';
      const turn = { id: `u${t.seq}`, at: nowIso(), by: user.name, text, mode, history, target: targetLabel(body.target), attachments: aids,
        skills: skills.map((k) => ({ id: k.id, name: k.name, scope: k.scope, command: k.command || null })), prompt: ph, rid: null, ...(editOf ? { editOf } : {}), ...(clientKey ? { clientKey } : {}) };
      t.turns.push(turn);
      t.updatedAt = turn.at;
      saveThread(t);
      return { t, turn, skills, memo: t.settings.memo ?? mine.memo ?? org().memo };
    });
    if (step1.reused) {
      const { t: t0, u: u0 } = step1.reused;
      let request = null;
      if (u0.rid != null) { try { request = await service.getRequestView(docId, u0.rid, user); } catch { request = null; } }
      return { thread: threadView(t0, user), turn: u0.id, request, route: request?.route || null, queued: false, failed: false, hint: null, reused: true };
    }
    const { t, turn, skills, memo } = step1;
    broadcast(docId, t, created ? 'create' : 'turn');
    // skill 참조 자료(.skill 묶음)는 첨부로 함께
    const all = [...aids];
    for (const k of skills) { try { const aid = await skillAttachment(docId, k, user); if (aid && !all.includes(aid)) all.push(aid); } catch { /* 첨부 한도 등 — 지침 글만 간다 */ } }
    const route = body.route || t.settings.route || 'auto';
    const runSettings = isObj(body.runSettings) ? body.runSettings : t.settings.runSettings || null;
    let res;
    try {
      res = await service.createRequest(docId, {
        kind: 'instruct', instruction: text, target: body.target && isObj(body.target) ? body.target : { scope: 'document' }, attachments: all, route,
        options: { ...(runSettings && route !== 'server' ? { runSettings } : {}), ...(body.facts ? { facts: body.facts } : {}) },
      }, user, { detach: body.detach === true, chat: { thread: t.id, turn: turn.id, mode: turn.mode, memo: !!memo }, ...(agencySkillOn() && turn.skills.length ? { skillNames: turn.skills } : {}) });   // [2026-12-20] 요청 기록 r.skillNames(서식묶음 켬일 때만)
    } catch (e) {
      // 요청을 만들지 못했으면(대상이 바뀜 등) 그 차례를 거둔다 — 글은 화면 입력 칸에 남아 있다
      await withLock(`${docId}/${t.id}`, () => {
        const cur = readThread(docId, t.id); if (!cur) return;
        cur.turns = cur.turns.filter((u) => u.id !== turn.id);
        for (const u of cur.turns) if (marked.includes(u.id)) delete u.superseded;   // 고쳐 다시 보내기가 거둔 차례를 되살린다(그 요청은 아직 멈추지 않았다)
        if (cur.main) cur.hidden = cur.hidden.filter((rid) => !marked.includes(`r:${rid}`));
        if (created && !cur.turns.length) removeFile(files.thread(docId, t.id)); else saveThread(cur);
      });
      broadcast(docId, t, created ? 'delete' : 'turn');
      throw e;
    }
    // 고쳐 다시 보낸 차례 뒤의 진행 중 요청은 새 요청이 생긴 뒤에 멈춘다
    for (const rid0 of cancel) { try { await service.cancelRequest(docId, rid0, user); } catch { /* 이미 끝남 */ } }
    noteUses(skills);
    const rid = res?.request?.rid ?? null;
    const t2 = await withLock(`${docId}/${t.id}`, () => {
      const cur = readThread(docId, t.id); if (!cur) return t;
      const u = cur.turns.find((x) => x.id === turn.id);
      if (u && rid != null) { u.rid = rid; saveThread(cur); }
      return cur;
    });
    broadcast(docId, t2, 'turn');
    return { thread: threadView(t2, user), turn: turn.id, request: res?.request || null, route: res?.route || null, queued: !!res?.queued, failed: !!res?.failed, hint: res?.hint || null };
  }
  function turnRequest(docId, tid, uid, user) {
    const t = threadFor(docId, tid, user, { own: true });
    const meta = metaOf(docId);
    const u = effectiveTurns(t, meta).find((x) => x.id === uid);
    if (!u) throw fail('NO_TURN', `그 차례가 없습니다(받은 차례 ${quote(uid)})`, 404);
    const r = requestOf(meta, t, u);
    if (!r) throw fail('NO_REQUEST', '이 차례의 AI 요청이 없습니다', 404);
    // 문서 대화의 남의 차례: 멈추기·다시는 요청한 사람·관리자만(서비스도 막는다 — 여기서는 알아보기 쉬운 말로)
    if (t.main && r.by !== user.name && user.role !== 'admin') throw fail('FORBIDDEN', '요청한 사람·관리자만 멈추거나 다시 보낼 수 있습니다', 403);
    return { t, u, r };
  }
  async function stopTurn(docId, tid, uid, user) {
    const { t, r } = turnRequest(docId, tid, uid, user);
    if (['pending', 'working', 'awaiting_answer'].includes(r.status)) await service.cancelRequest(docId, r.rid, user);
    broadcast(docId, t, 'turn');
    return threadView(readThread(docId, tid) || t, user);
  }
  async function retryTurn(docId, tid, uid, user, { detach = false } = {}) {
    assertOn();
    const { t, r } = turnRequest(docId, tid, uid, user);
    const out = await service.retryRequest(docId, r.rid, user, null, { detach });   // [2026-12-20] 웹이 detach 를 주면 서버 AI 는 뒤에서(응답을 붙잡지 않는다 — service._runAiDetached)
    broadcast(docId, t, 'turn');
    return { thread: threadView(readThread(docId, tid) || t, user), request: out?.request || null };
  }
  function getThread(docId, tid, user) { return threadView(threadFor(docId, tid, user), user); }

  /** 내보내기: Markdown(사람이 읽는 꼴) 또는 JSON(대화 파일 꼴 + 답) */
  function exportThread(docId, tid, user, format = 'md') {
    const t = threadFor(docId, tid, user);
    const meta = metaOf(docId);
    const v = threadView(t, user, meta);
    const safe = t.title.replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 40) || '대화';
    if (format === 'json') return { name: `${safe}.json`, type: 'application/json', body: JSON.stringify({ title: v.title, doc: meta?.title || '', owner: v.owner, createdAt: v.createdAt, turns: v.turns.filter((u) => !u.superseded) }, null, 2) };
    const fmt = (s) => (s ? new Date(s).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', hour12: false }) : '');
    const lines = [`# ${v.title}`, '', `- 문서: ${meta?.title || ''}`, v.main ? '- 문서에 속한 대화(이 문서의 AI 작업 모두)' : `- 시작: ${v.owner} · ${fmt(v.createdAt)}`, ''];
    for (const u of v.turns.filter((x) => !x.superseded)) {
      const kind = u.origin && u.origin !== 'chat' ? (u.kindLabel || 'AI 작업') : (MODE_LABEL[u.mode] || '');
      lines.push(`## ${u.by || v.owner || ''} · ${fmt(u.at)} · ${kind}${u.target?.label ? ` · ${u.target.label}` : ''}`, '', u.hidden ? '(지시 비공개)' : turnText(u), '');
      if (u.skills?.length) lines.push(`> skill: ${u.skills.map((k) => k.name).join(', ')}`, '');
      const r = requestOf(meta, t, u);
      lines.push(`## AI${r?.handledBy ? ` · ${r.handledBy}` : ''}`, '', aiTurnText(r, meta), '');
    }
    return { name: `${safe}.md`, type: 'text/markdown; charset=utf-8', body: lines.join('\n') };
  }

  /** 그 요청 차례 앞의 대화 차례들(거둔 차례 빼고) — { t, turns 앞 차례, u 그 차례 } | null */
  function priorTurns(meta, r) {
    if (!r?.chat?.thread || !meta) return null;
    let t; try { t = readThread(meta.id, r.chat.thread); } catch { t = null; }
    if (!t) return null;
    const turns = effectiveTurns(t, meta);
    const idx = turns.findIndex((u) => u.id === r.chat.turn || (t.main && u.rid === r.rid));
    return { t, u: idx >= 0 ? turns[idx] : null, prev: (idx >= 0 ? turns.slice(0, idx) : turns).filter((x) => !x.superseded) };
  }
  /** 앞 차례 하나 → [사람, AI] 글(남의 문서 대화 차례는 AI 작업 탭처럼 지시 비공개 — 답(공유 요약)은 싣는다) */
  function pairOf(t, pu, meta, asker, { full = false } = {}) {
    const pr = requestOf(meta, t, pu);
    const said = t.main && pr && instructionHidden(meta, pr, asker) ? `(${pu.by || '다른 사람'} 님의 AI 작업 — 지시 비공개)`
      : `${t.main && pu.by && pu.by !== asker.name ? `(${pu.by}) ` : ''}${turnText(pu)}`;
    const ai = aiTurnText(pr, meta);
    return [{ role: 'user', text: full ? said : clip(said, CHAT_LIMITS.turnHistory) }, { role: 'ai', text: full ? ai : clip(ai, CHAT_LIMITS.turnHistory * 2) }];
  }
  /** 겹치는 차례 빼기: 같은 사람 글·같은 답이 잇달아 나온 차례(다시 보내기·같은 질문 되풀이)는 뒤의 것 하나만 */
  function dedupePairs(pairs) {
    const out = [];
    for (const p of pairs) {
      const last = out.at(-1);
      if (last && last[0].text === p[0].text && last[1].text === p[1].text) continue;
      if (last && last[0].text === p[0].text) { out[out.length - 1] = p; continue; }
      out.push(p);
    }
    return out;
  }

  /**
   * 요청 내용(brief)·서버 AI 입력에 실을 대화 맥락 — 요청이 대화 차례가 아니면 null.
   * 앞 대화(history)는 그 차례에 '앞 대화 보내기'를 켰을 때만 싣는다(2026-11-30 사용자 지시 — 늘 다 보낼 필요는 없다).
   * 켜지 않았으면 earlier(앞 차례 수)만 — v3 AI 는 필요할 때 read(view='chat', id=요청 번호)로 읽는다.
   * 실을 때 한도: 요청한 사람의 앞 대화 차례 수(없으면 조직 기본)·조직 글자 수, 겹치는 차례는 뺀다
   */
  /**
   * [hwpx-cowork] 2026-12-03(결정 A2 — 사용자 승인): 대화 차례가 아닌 요청(AI 작업 탭·우클릭·메모 답장)의 지침 = 문서 대화(main)에 걸어 둔
   * 늘 쓰는 skill + 대화 지침 + 이 문서 지침. 없으면 null(요청 내용이 예전과 같다). 모드 강제는 하지 않는다(대화 차례가 아니므로)
   */
  // [hwpx-cowork] 2026-12-15 사용자 지시 'AI 작업 메뉴에서도 대화처럼 skill 첨부': 요청 창에서 고른 skill(r.skills — requestSkills 가 적은 것)도
  // 늘 쓰는 skill 뒤에 겹쳐 싣는다. 기관 서식이 꺼진 서버는 예전처럼 늘 쓰는 skill·문서 지침을 싣지 않고 고른 skill 만(고른 것이 없으면 null — 예전과 같다)
  function docContextFor(meta, r) {
    const docId = meta?.id; if (!docId) return null;
    const on = agencySkillOn();
    const chosen = (Array.isArray(r?.skills) ? r.skills : []).map((k) => (typeof k === 'string' ? k : k?.id)).filter(Boolean);
    if (!on && !chosen.length) return null;
    const t = mainThread(docId);
    const skills = resolveSkills(withAssigned(docId, [...(on ? t.settings.skills || [] : []), ...chosen]), userNamed(r.by), docId);
    const instructions = composeInstructions({ doc: on ? docPrompt(docId).prompt : '', thread: on ? t.settings.prompt : '', skills: withSentences(docId, withFrames(skills)) });
    return instructions ? { source: 'document', mode: 'edit', instructions, history: [], earlier: 0, omitted: 0 } : null;
  }
  /**
   * [hwpx-cowork] 2026-12-15 AI 작업 탭(요청 창)에서 고른 skill — 대화 차례와 같은 resolveSkills(볼 수 있는 것·문서 종류에 맞는 것·8개까지).
   * → { skills: 요청에 적을 [{id,name,scope,command}], attachments: 묶음(.skill)을 문서 첨부로 붙인 aid, full: skill 원본(쓴 횟수 셈용) }.
   * 대화가 꺼진 서버는 고르지 않은 것처럼 빈 목록(웹도 그때는 skill 칸을 보이지 않는다)
   */
  async function requestSkills(docId, user, ids) {
    if (!org().enabled || !Array.isArray(ids) || !ids.length) return { skills: [], attachments: [], full: [] };
    const full = resolveSkills(ids.filter((x) => typeof x === 'string'), user, docId).filter((k) => !k.macrosOnly);
    const attachments = [];
    for (const k of full) { try { const aid = await skillAttachment(docId, k, user); if (aid && !attachments.includes(aid)) attachments.push(aid); } catch { /* 첨부 한도 등 — 지침 글만 간다 */ } }
    return { skills: full.map((k) => ({ id: k.id, name: k.name, scope: k.scope, command: k.command || null })), attachments, full };
  }
  /**
   * [hwpx-cowork] 2026-12-09 이 요청에 고른(대화 차례의 skill·문서 대화의 늘 쓰는 skill) 기관 서식 skill 가운데 문서에 지정되지 않은 것 → [{id,name}]
   * (요청 내용의 할 일 한 줄 — server/mcp2/service.js agentBrief: 문서 전체를 그 서식으로 바꾸는 지시면 skill_assign 으로 지정한다는 사실)
   */
  /**
   * [hwpx-cowork] 2026-12-15 사용자 지시 '기존 skill 판 올리기는 사용자가 skill 로 명시한 것에만, /서식학습은 새 skill 을 만드는 명령':
   * 이 요청이 가리킨 skill — named = 지시 글에 id·/명령·「이름」·이름 전체가 보이는 skill(server/skill-refs.js — 문서에 지정된 것도 빼지 않는다),
   * picked = 요청 창·대화 차례에서 고른 skill id(기본 제공 b:… 포함). 문서 대화에 늘 쓰는 skill·문서 지정은 '명시'로 세지 않는다
   */
  function requestSkillUse(meta, r) {
    const picked = new Set();
    for (const k of !r?.chat && Array.isArray(r?.skills) ? r.skills : []) { const id = typeof k === 'string' ? k : k?.id; if (id) picked.add(String(id)); }
    const p = r?.chat && meta?.id ? priorTurns(meta, r) : null;
    for (const k of p?.u?.skills || []) { const id = typeof k === 'string' ? k : k?.id; if (id) picked.add(String(id)); }
    const named = new Set();
    // office 요청(server/office.js createRequest)은 지시를 text 에 둔다
    const text = String(r?.instruction ?? r?.text ?? '');
    if (text.trim()) {
      const kind = meta?.kind || 'hwpx';
      const user = userNamed(r.by);
      const list = slimAgencySkills().filter((k) => k.format === kind && visible(k, user));
      for (const x of findSkillRefs(text, list).refs) named.add(String(x.id));
    }
    return { named, picked, learn: picked.has('b:agency-learn') || /(^|\s)\/서식학습(?=\s|$)/u.test(text) };
  }
  /** [hwpx-cowork] 2026-12-15 이 요청(문서·요청 번호)이 만든 내 skill 가운데 key(id·이름·/명령·만들 때 AI 가 준 이름)에 맞는 것 — 없으면 null */
  function requestOwnSkill(user, docId, rid, key, format = 'hwpx') {
    if (rid == null) return null;
    const want = String(key || '').trim(); const cmd = normCommand(want);
    const k = storedSkills().find((x) => x.scope === 'personal' && x.owner === user.name && (x.agency?.format || 'hwpx') === format
      && x.origin?.doc === String(docId) && x.origin?.rid === rid && (x.id === want || x.name === want || x.origin.name === want || (cmd && x.command === cmd)));
    if (!k) return null;
    let archive = null; if (k.archive) { try { archive = fs.readFileSync(files.archive(k.id)); } catch { archive = null; } }
    return { skill: k, archive };
  }
  /** [hwpx-cowork] 2026-12-15 새 skill 의 이름·/명령이 내 skill 과 겹치면 뒤에 번호(「이름 (2)」·/명령2) — 같은 이름 둘이면 이름으로 고를 수 없게 된다 */
  function freeSkillName(user, name, command, format = 'hwpx') {
    const mine = storedSkills().filter((k) => k.scope === 'personal' && k.owner === user.name && (k.agency?.format || 'hwpx') === format);
    const names = new Set(mine.map((k) => k.name)); const cmds = new Set(mine.map((k) => k.command).filter(Boolean));
    let n = name; for (let i = 2; names.has(n); i++) n = `${name} (${i})`;
    const c0 = command ? normCommand(command) : null; let c = c0; for (let i = 2; c && cmds.has(c); i++) c = `${c0}${i}`;
    return { name: n, command: c };
  }
  function chosenAgencySkills(meta, r) {
    if (!agencySkillOn() || !meta?.id) return [];
    const main = mainThread(meta.id);
    const ids = [...(main.settings.skills || []), ...(!r?.chat && Array.isArray(r?.skills) ? r.skills.map((k) => (typeof k === 'string' ? k : k?.id)) : [])];   // 2026-12-15 요청 창에서 고른 skill 도
    const p = r?.chat ? priorTurns(meta, r) : null;
    for (const k of p?.u?.skills || []) ids.push(typeof k === 'string' ? k : k?.id);
    const assigned = main.settings.agencySkill || null;
    const user = userNamed(r?.by);
    const out = [];
    for (const id of [...new Set(ids.filter(Boolean).map(String))]) {
      if (id === assigned) continue;
      let k; try { k = agencySkillFor(id, user, meta.id); } catch { continue; }
      if (!k.macrosOnly) out.push({ id: k.id, name: k.name });
    }
    return out;
  }
  /** 문서 대화의 늘 쓰는 skill 가운데 묶음(.skill)이 있는 것을 그 문서 첨부로 → aid 목록 */
  async function docSkillAttachments(docId, user) {
    const t = mainThread(docId);
    const out = [];
    for (const k of resolveSkills(withAssigned(docId, t.settings.skills), user, docId)) { try { const aid = await skillAttachment(docId, k, user); if (aid) out.push(aid); } catch { /* 첨부 한도 등 — 지침 글만 간다 */ } }
    return out;
  }
  function contextFor(meta, r) {
    const p = priorTurns(meta, r);
    if (!p) return null;
    const { t, u, prev } = p;
    const asker = userNamed(r.by);
    const mode = u?.mode || r.chat.mode || 'edit';
    const out = { thread: t.title, mode, mode_label: MODE_LABEL[mode], instructions: u?.prompt ? str(t.prompts?.[u.prompt]) : '', earlier: prev.length, history: [], omitted: 0 };
    if (!u?.history || !prev.length) return out;
    const o = org(); const mine = me(t.main ? r.by : t.owner);
    const maxTurns = mine.historyTurns ?? o.historyTurns;
    const pairs = dedupePairs(prev.map((pu) => pairOf(t, pu, meta, asker)));
    let used = 0; let i = pairs.length - 1;
    for (; i >= 0; i--) {
      if (out.history.length / 2 >= maxTurns) break;
      const size = chars(pairs[i][0].text) + chars(pairs[i][1].text);
      if (used + size > o.historyChars && out.history.length) break;
      used += size; out.history.unshift(...pairs[i]);
    }
    out.omitted = i + 1;
    return out;
  }

  /**
   * AI 가 필요할 때 읽는 앞 대화(v3 read(view='chat', id=요청 번호)): 그 차례 앞의 차례를 뒤에서부터 글자 한도까지, 더 앞은 cursor 로.
   * 글은 줄이지 않는다(차례마다 그대로). 읽는 사람 = 그 요청을 맡은 사람(=요청한 사람의 토큰) — 문서 대화의 남의 지시는 숨긴다
   */
  function readHistory(meta, r, user, { maxChars = 20000, cursor = null } = {}) {
    const p = priorTurns(meta, r);
    if (!p) return null;
    const { t, prev } = p;
    const pairs = dedupePairs(prev.map((pu) => pairOf(t, pu, meta, user, { full: true })));
    let end = pairs.length;
    if (cursor != null) {
      const m = /^chat:(\d+):(\d+)$/.exec(String(cursor));
      if (!m || Number(m[1]) !== r.rid) throw fail('BAD_CURSOR', `이 대화의 cursor 가 아닙니다 — 응답에 적힌 cursor 를 같은 id 와 함께 보내세요(받은 cursor ${quote(cursor)} · 이 요청의 cursor 꼴 'chat:${r.rid}:<번호>' — 맨 뒤부터는 cursor 없이)`);
      end = Math.min(pairs.length, Number(m[2]));
    }
    const blocks = []; let used = 0; let i = end - 1;
    for (; i >= 0; i--) {
      const b = `[앞 차례 ${i + 1}/${pairs.length}]\n사람: ${pairs[i][0].text}\nAI: ${pairs[i][1].text}`;
      if (used + b.length > maxChars && blocks.length) break;
      used += b.length; blocks.unshift(b);
    }
    const head = `대화 「${t.title}」 — 요청 #${r.rid} 앞의 차례 ${pairs.length}개${pairs.length ? '' : '(없음)'}`;
    const more = i >= 0 ? `\n(더 앞 차례 ${i + 1}개 — read(view='chat', id='${r.rid}', cursor='chat:${r.rid}:${i + 1}'))` : '';
    return { text: `${head}\n\n${blocks.join('\n\n')}${more}`, earlier: pairs.length, more: i >= 0 };
  }

  function config_(user) {
    const o = org();
    return { enabled: o.enabled, canPublishShared: canPublish(user), isAdmin: isAdmin(user), limits: CHAT_LIMITS, modes: CHAT_MODES, replyStyles: REPLY_STYLES,
      org: { prompt: isAdmin(user) ? o.prompt : (o.prompt ? o.prompt : ''), historyTurns: o.historyTurns, historyChars: o.historyChars, memo: o.memo, sharedSkills: o.sharedSkills, by: isAdmin(user) ? o.by : null, at: o.at },
      me: me(user.name) };
  }

  return {
    withLock, config: config_, org, saveOrg, me, saveMe, docPrompt, saveDocPrompt,
    listSkills, getSkill: (sid, user) => skillView(getSkill(sid, user), user), createSkill, updateSkill, deleteSkill, copySkill, importSkill, exportSkill, putSkillVersion, findOwnSkill,
    removedBuiltins, restoreBuiltin, skillEvalTarget, skillsChanged,   // [hwpx-cowork] 2026-12-19 L6 엔진 평가(server/agency-eval-service.js)
    skillWithArchive, learnedSkill, skillForComparison, noteAgencySample, readMacro, applyMacro, agencyRoleStyles, refreshMacroButtons, docAgencySkill, docStandardBundle, formatBundles, skillNamesOf, setDocAgencySkill, assignedSkillAid, withPlannedSkill, isPastAgencyBundle, currentBundleOf, assignedAgencyArchive, assignAgencySkill, chosenAgencySkills, skillRefs, requestSkillUse, freeSkillName, requestOwnSkill,
    attachAgencySkill: (docId, user, sid) => skillAttachment(docId, agencySkillFor(sid, user, docId), user),
    overview, listThreads, getThread, createThread, patchThread, deleteThread, duplicateThread, exportThread,
    send, stopTurn, retryTurn, contextFor, docContextFor, docSkillAttachments, requestSkills, noteSkillUses: noteUses, readHistory, normCommand,
  };
}
