// [hwpx-cowork] 예시 문서 넣기(2026-12-02 — 사용자 지시 '앱이 켜졌을 때 예시 문서가 올라가 있어 처음 설치한 사용자가 [반영]을 눌러 볼 수 있게')
//
// 개인용 앱(Windows 앱·설치 도우미 — deploy/portable/personal.mjs 의 첫 설정이 config.examples.seed = true, 칸이 없는 예전 판 프로필도
// server/config.js installedExamplesConfig 가 seed = true 로 읽는다. examples: { seed: false } 면 끔)이 처음 켜질 때,
// 서버가 문서함을 열기 전에(server/index.js — listen 앞) 관리자의 개인 문서함에 예시 문서를 한 번 넣는다.
//  - 묶음: server/examples/<예시 id>/example.json(제목·문서 설정·제안·AI 작업 기록·첨부 목록) + attachments/(그림 제안이 읽는 첨부).
//    사람 이름 자리는 '{{OWNER}}' — 넣을 때 앱 주인(관리자) 이름으로 바꾼다. AI 이름은 '예시 AI · <모델>'. 다른 사람 이름·계정은 넣지 않는다
//    (배포 묶음의 개인 정보 검사 scripts/package-portable.mjs auditPrivate 를 지나야 한다).
//  - 본문은 빈 문서 — 묶음의 제안은 모두 빈 문서를 기준으로 만들어졌다. 제안은 반영하지 않은 대기 상태로 들어간다.
//    [hwpx-cowork] 2026-12-12 빈 문서는 그 예시를 만들 때의 본보기 사본 server/examples/<id>/base.hwpx(없으면 server/templates/blank.hwpx).
//    본보기가 바뀌면(12-10 바탕글 글꼴·&참고문헌) 첫 문단 서식 지문이 달라져 예시의 첫 제안이 FORMAT_CONFLICT 로 반영되지 않았다.
//  - 문서는 보통 문서처럼 service.createDocument 로 만들고(문서 id·기록 번호·문서함 자리는 서버가 정한다), 제안·요청·첨부를 meta 에 옮긴 뒤
//    service.refreshRequests 로 AI 작업 기록 메모를 새로 쓴다(메모 작성자 = 앱 주인).
//  - 한 번만: 데이터 폴더의 표지 파일(.examples-seeded.json)에 넣은 예시를 적는다. 사용자가 그 문서를 지워도 다시 넣지 않고,
//    표지가 없어도 같은 예시(meta.exampleId)가 이미 있으면 넣지 않는다(이미 있는 문서를 덮어쓰지 않는다).
//  - 실패해도 서버 시작을 막지 않는다(오류 글만 돌려준다).
//  - [hwpx-cowork] 2026-12-15 묶음의 requires:['agencySkill'] = 기관 서식 기능(config.experiments.agencySkill)이 켜진 서버에만 넣는다(표 꼴·뼈대·skill 묶음
//    제안은 꺼진 서버에서 반영되지 않는다 — '[튜토리얼] 기관서식기능'). 꺼진 서버에서는 건너뛰기만 하고 표지에 적지 않는다(나중에 켜면 넣는다)
//  - [hwpx-cowork] 2026-12-29 묶음의 kind:'pptx' = PowerPoint 문서 예시(사용자 지시 — PPT 기관 서식의 '반영 직전' 예시). office 문서 저장소(service.office.store)에
//    base.pptx 로 만들고 제안·요청·첨부와 반영 뒤 사본(preview/)을 옮긴다. requires 에 'office' 를 싣는다 — office 문서가 없는 서버(Pages)에서는 건너뛴다.
//    GenOffice 를 띄워야 해서 서버가 접속을 받은 뒤에 넣는다(server/index.js — kinds:'office')
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic } from './store.js';
import { agencySkillOn } from './agency-flag.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const EXAMPLES_DIR = path.join(HERE, 'examples');
const BLANK_HWPX = path.join(HERE, 'templates', 'blank.hwpx');
export const SEED_MARK = '.examples-seeded.json';
const OWNER = '{{OWNER}}';
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const SAFE_FILE = /^[A-Za-z0-9_-]{1,64}(?:\.[A-Za-z0-9]{1,8}){1,2}$/;

/** 이 서버에서 넣을 수 있는 예시인가 — 묶음의 requires('agencySkill'·'office')가 모두 켜져 있으면 참 */
export function exampleAvailable(dir, exampleId, service = null) {
  let requires = [];
  try { requires = JSON.parse(fs.readFileSync(path.join(dir, exampleId, 'example.json'), 'utf8')).requires || []; } catch { return true; }   // 읽기 오류는 넣기에서 알린다
  return requires.every((r) => (r === 'agencySkill' ? agencySkillOn() : r === 'office' ? service?.office?.enabled === true : false));
}
/** 예시의 문서 종류 — 'hwpx'(kind 칸 없음) 또는 office 종류('pptx') */
export function exampleKind(dir, exampleId) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, exampleId, 'example.json'), 'utf8')).kind || 'hwpx'; } catch { return 'hwpx'; }
}
/** 예시의 빈 문서 — 예시를 만들 때의 본보기 사본(base.hwpx)이 있으면 그것, 없으면 지금 본보기 */
export function exampleBase(dir, exampleId) {
  const own = path.join(dir, exampleId, 'base.hwpx');
  return fs.existsSync(own) ? own : BLANK_HWPX;
}

/**
 * [hwpx-cowork] 2026-12-15 사용자 지시('Pages 나 Windows 최초 설치 때 반영을 눌러 보기 직전 문서 2개'): 처음 넣을 예시와 차례.
 * config.examples.ids(배열)가 있으면 그것, 없으면 묶음 폴더의 seed.json {seed:[…]}, 그것도 없으면 폴더의 모든 예시(이름 차례).
 * 배포하는 seed.json(2026-12-30) = '[튜토리얼] 예시 문서 작성'·'[튜토리얼] 기관서식기능'·'[예시] HWPX Cowork 소개 논문'·
 * '[예시] 데이터로 읽는 대학과 AI (가상보고서)'·'[튜토리얼] PPT 기관서식기능'(office 가 켜진 앱만) — '[예시] 5페이지 논문작성'(paper-5p)은 묶음에 남지만 넣지 않는다.
 * 넣는 차례 = 표지 파일의 차례 — Pages 첫 방문에 여는 문서(/api/pages/example)는 그 첫 것.
 */
export function seedIds(dir = EXAMPLES_DIR, config = null) {
  const all = exampleIds(dir);
  let pick = Array.isArray(config?.examples?.ids) ? config.examples.ids : null;
  if (!pick) {
    try { const m = JSON.parse(fs.readFileSync(path.join(dir, 'seed.json'), 'utf8')); if (Array.isArray(m?.seed)) pick = m.seed; } catch { /* 없음 = 모두 */ }
  }
  if (!pick) return all;
  const have = new Set(all);
  return [...new Set(pick.map(String))].filter((id) => have.has(id));
}

/**
 * [hwpx-cowork] 2026-12-30 사용자 지시('hwpx 는 표준서식이 기본세팅이고 보고서서식이 추가된다'): seed.json 의 formats [{id, name, file}] = 표준서식과 나란히 기본으로 들어 있는 기관 서식.
 * 새 저장소를 두지 않고 지금 있는 서식 보관함(server/chat.js importSkill)에 공용 기관 서식으로 한 번 넣는다 — 새 문서의 서식 고르기·문서의 서식 지정·관리 창에 보통 서식처럼 나온다.
 * 새 문서의 기본은 표준서식 그대로다. config.examples.formats 가 참일 때만(설치 앱 server/config.js·웹판 — 중앙 서버는 넣지 않는다), 표지 formats 에 적어 지운 뒤에는 다시 넣지 않는다.
 * 같은 이름의 기관 서식이 이미 보이면 넣지 않는다. file 은 이 폴더 안의 .skill(예시 묶음의 첨부를 함께 쓴다 — 파일을 두 벌 두지 않는다)
 */
export function seedFormats(dir = EXAMPLES_DIR) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'seed.json'), 'utf8'));
    return (Array.isArray(m?.formats) ? m.formats : []).filter((f) => f && /^[a-z0-9-]{1,40}$/.test(f.id) && typeof f.name === 'string' && /^[a-z0-9-]{1,40}\/attachments\/[A-Za-z0-9_-]{1,64}\.skill$/.test(f.file));
  } catch { return []; }
}
async function addSeedFormats({ service, config, owner, dir, now, mark, out }) {
  if (config.examples.formats !== true || !agencySkillOn() || !service.chat?.importSkill) return false;
  let changed = false; out.formats = [];
  for (const f of seedFormats(dir)) {
    if (mark.formats?.[f.id]) continue;
    try {
      const had = service.chat.formatBundles(owner).find((k) => k.name === f.name);
      const id = had?.id || (await service.chat.importSkill(owner, { name: `${f.name}.skill`, bytes: fs.readFileSync(path.join(dir, f.file)), scope: 'shared' })).id;
      mark.formats = { ...(mark.formats || {}), [f.id]: { at: new Date(now).toISOString(), id } }; changed = true;
      if (!had) out.formats.push({ id: f.id, skill: id, name: f.name });
    } catch (e) { out.errors.push(`서식 「${f.name}」: ${e.message}`); }
  }
  return changed;
}

/** 묶음 폴더에 있는 예시 id(폴더 이름 차례) */
export function exampleIds(dir = EXAMPLES_DIR) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^[a-z0-9-]{1,40}$/.test(d.name) && fs.existsSync(path.join(dir, d.name, 'example.json')))
      .map((d) => d.name).sort();
  } catch { return []; }
}

/**
 * [hwpx-cowork] 2026-12-18 묶음의 판(example.json rev — 없으면 1). 넣은 뒤에 묶음을 고쳐 이미 넣은 설치·브라우저에도 새 판을 넣어야 하면 올린다:
 * 표지에 적힌 판이 더 낮은 예시는 retireExampleDocs 가 문서함에서 빼(examples-retired/ 로 옮김 — 지우지 않음) 새 판을 다시 넣게 한다.
 */
export function exampleRev(dir, exampleId) {
  try {
    const rev = JSON.parse(fs.readFileSync(path.join(dir, exampleId, 'example.json'), 'utf8')).rev;
    return Number.isInteger(rev) && rev > 0 ? rev : 1;
  } catch { return 1; }
}

/** 묶음 값 안의 '{{OWNER}}' → 주인 이름, ISO 시각 → shiftMs 만큼 옮긴 시각(깊은 사본) */
export function personalize(value, { owner, shiftMs = 0 }) {
  const walk = (v) => {
    if (typeof v === 'string') {
      if (shiftMs && ISO.test(v)) return new Date(Date.parse(v) + shiftMs).toISOString();
      return v.includes(OWNER) ? v.split(OWNER).join(owner) : v;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value);
}

function readMark(file) {
  try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); return v && typeof v === 'object' && v.seeded && typeof v.seeded === 'object' ? v : { seeded: {} }; }
  catch { return { seeded: {} }; }
}

/** 예시 하나 넣기 → 새 문서 id */
async function seedOne({ service, owner, exampleId, dir, now, space = 'private' }) {
  const bundle = JSON.parse(fs.readFileSync(path.join(dir, exampleId, 'example.json'), 'utf8'));
  if (bundle.format !== 1) throw new Error(`모르는 묶음 꼴입니다(format ${bundle.format})`);
  if (bundle.kind && bundle.kind !== 'hwpx') return seedOffice({ service, owner, exampleId, dir, now, space, bundle });
  // 묶음의 마지막 기록 시각이 지금이 되게 모든 시각을 함께 옮긴다(AI 작업이 문서를 만든 뒤에 있었던 일로 보이게)
  const shiftMs = Date.parse(bundle.baseTime) ? now - Date.parse(bundle.baseTime) : 0;
  const b = personalize(bundle, { owner: owner.name, shiftMs });
  const files = [];
  for (const a of b.attachments || []) {
    for (const f of [a.file, `${a.aid}.text.txt`]) {
      if (typeof f !== 'string' || !SAFE_FILE.test(f)) continue;
      const from = path.join(dir, exampleId, 'attachments', f);
      if (fs.existsSync(from)) files.push([f, from]);
      else if (f === a.file) throw new Error(`첨부 파일이 없습니다: ${f}`);
    }
  }
  const made = await service.createDocument({
    fileName: b.fileName, title: b.title, bytes: fs.readFileSync(exampleBase(dir, exampleId)), user: owner,
    // 2026-12-15 사용자 지시: Pages 는 처음 보는 공용 문서함에(config.examples.space 'public') — 그 밖(설치 앱)은 관리자의 개인 문서함 그대로
    location: space === 'public' ? { space: 'public' } : { space: 'private', owner: owner.name }, note: '예시 문서', extra: { exampleId, exampleRev: exampleRev(dir, exampleId) },
  });
  const id = made.id;
  const attDir = path.join(service.store._docDir(id), 'attachments');
  fs.mkdirSync(attDir, { recursive: true });
  for (const [f, from] of files) fs.copyFileSync(from, path.join(attDir, f));
  await service._tx(id, async () => {
    const meta = service._meta(id);
    const created = Date.parse(b.createdAt) ? b.createdAt : meta.createdAt;
    meta.createdAt = created;
    if (meta.versions?.[0]) meta.versions[0].at = created;
    if (meta.milestones?.[0]) meta.milestones[0].at = created;
    if (meta.activity?.[0]?.type === 'create') meta.activity[0].at = created;
    meta.settings = service._normSettings({ ...(meta.settings || {}), ...(b.settings || {}) });
    meta.proposals = b.proposals || [];
    // [hwpx-cowork] 2026-12-21 12-20 까지 만든 묶음의 제안은 칸 글이 예전 뜻('\n' = 문단 안 줄바꿈)이다 — 표시를 지워 처음 열 때 한 번 옮기게 한다(service._migrateCellBreaks).
    // 그 뒤에 만든 묶음(cellBreaks: 1 — scripts/build-example-tutorial-doc.mjs)은 처음부터 지금 뜻이라 표시를 둔다
    if (b.cellBreaks !== 1) delete meta.cellBreaks;
    meta.requests = (b.requests || []).map((r) => ({ ...r, memoId: null, claim: null }));
    meta.attachments = b.attachments || [];
    meta.activity = [...(meta.activity || []), ...(b.activity || [])];
    meta.seq = { ...meta.seq, ...(b.seq || {}) };
    service.store.saveMeta(meta);
  });
  service.store.cache.delete(id);
  // AI 작업 기록 메모(작성자 = 앱 주인)를 새로 쓴다 — 원본의 메모는 다른 사람 이름이 남아 옮기지 않았다
  const rids = (b.requests || []).map((r) => r.rid);
  if (rids.length) await service.refreshRequests(id, rids, { by: owner.name, note: '예시 AI 작업 기록' });
  return id;
}

/**
 * [hwpx-cowork] 2026-12-29 office(PPTX) 예시 하나 넣기 → 새 문서 id. 제안은 대기 그대로이고, 반영 뒤 사본(preview/p<번호>)을 함께 두어
 * [반영]이 만들 때와 같은 파일을 쓴다(사본이 없으면 저장소가 ops 를 다시 적용한다 — 그때 읽는 .skill·첨부도 attachments/ 에 있다)
 */
async function seedOffice({ service, owner, exampleId, dir, now, space, bundle }) {
  const store = service.office.store;
  const shiftMs = Date.parse(bundle.baseTime) ? now - Date.parse(bundle.baseTime) : 0;
  const b = personalize(bundle, { owner: owner.name, shiftMs });
  const from = path.join(dir, exampleId);
  const copies = [];
  const need = (sub, f) => {
    if (typeof f !== 'string' || !SAFE_FILE.test(f)) throw new Error(`묶음의 파일 이름이 이상합니다: ${sub}/${f}`);
    const file = path.join(from, sub, f);
    if (!fs.existsSync(file)) throw new Error(`묶음의 파일이 없습니다: ${sub}/${f}`);
    copies.push([sub, f, file]);
  };
  for (const a of b.attachments || []) {
    need('attachments', a.file);
    if (fs.existsSync(path.join(from, 'attachments', `${a.aid}.text.txt`))) need('attachments', `${a.aid}.text.txt`);
  }
  for (const p of b.proposals || []) if (p.preview) need('preview', p.preview);
  const made = await store.create({ name: b.fileName, title: b.title, bytes: fs.readFileSync(path.join(from, `base.${b.kind}`)), by: owner.name,
    extra: { space: space === 'public' ? 'public' : 'private', spaceOwner: space === 'public' ? null : owner.name, folderId: null, createdBy: owner.name, requests: [], nextRid: 1,
      exampleId, exampleRev: exampleRev(dir, exampleId) } });
  const home = store._docDir(made.id);
  for (const [sub, f, file] of copies) { fs.mkdirSync(path.join(home, sub), { recursive: true }); fs.copyFileSync(file, path.join(home, sub, f)); }
  await store.update(made.id, (m) => {
    if (Date.parse(b.createdAt)) { m.createdAt = b.createdAt; if (m.steps?.[0]) m.steps[0].at = b.createdAt; }
    m.proposals = b.proposals || []; m.nextPid = b.nextPid || m.proposals.length + 1;
    m.requests = b.requests || []; m.nextRid = b.nextRid || m.requests.length + 1;
    m.attachments = b.attachments || []; m.nextAid = b.nextAid || m.attachments.length;   // nextAid 는 마지막에 쓴 번호다(server/office.js addAttachment)
    return null;
  });
  return made.id;
}

export const RETIRED_DIR = 'examples-retired';

/** 문서 id 의 저장소 — office 문서(o + 16진 12자)와 HWPX 문서는 폴더가 다르다(2026-12-29) */
function docHome(service, id) {
  if (!/^o[0-9a-f]{12}$/.test(id)) return { meta: () => (service.store.has(id) ? service.store.readMeta(id) : null), dir: () => service.store._docDir(id), drop: () => { service.store.cache?.delete?.(id); service.store.dropPeek?.(id); } };
  const store = service.office?.enabled ? service.office.store : null;
  if (!store) return null;   // office 를 끈 서버 — 지웠는지 알 수 없으니 건드리지 않는다
  return { meta: () => (store.has(id) ? store.peekMeta(id) : null), dir: () => store._docDir(id), drop: () => {} };
}

/**
 * [hwpx-cowork] 2026-12-15 사용자 지시('pc앱에는 정확히 2개의 문서가 예시로 들어있어야하며 이는 기존 문서랑은 다른문서임', 'pages 도 동일해야함'):
 * 앞 판이 넣었지만 지금 넣을 목록(seedIds)에 없는 예시 — 0.8.2 까지의 '[예시] 5페이지 논문작성'(paper-5p) — 는 문서함에서 뺀다.
 * 지우지 않는다: 문서 폴더째 데이터 폴더의 examples-retired/<문서 id>/ 로 옮기고 표지에 retired 를 적는다(다시 넣지도, 다시 빼지도 않는다).
 * 대상은 이 앱이 넣은 예시(표지에 적힌 문서 id)이고 그 문서가 아직 그 예시(meta.exampleId)일 때만 — 사용자가 고쳐 쓴 판이어도 옮긴다
 * (예시 문서다 — 되살리기 = 그 폴더를 문서 폴더로 다시 옮기기). 실패해도 서버 시작을 막지 않는다 → { retired: [{ exampleId, id, to, rev? }], errors }
 * [hwpx-cowork] 2026-12-18 목록 안 예시라도 표지에 적힌 판(rev)이 묶음의 판보다 낮으면 같은 길로 빼고 표지의 그 예시 기록을 지운다 —
 * 이어지는 seedExampleDocs 가 새 판을 다시 넣는다(뺀 기록은 표지 replaced 에). 사용자가 이미 지운 예시는 다시 넣지 않는다(판만 적는다).
 */
export function retireExampleDocs({ service, config, dir = EXAMPLES_DIR, now = Date.now() }) {
  const out = { retired: [], errors: [] };
  if (config?.examples?.seed !== true || !config.dataDir) return out;
  const markFile = path.join(config.dataDir, SEED_MARK);
  const mark = readMark(markFile);
  const listed = new Set(seedIds(dir, config));
  let changed = false;
  for (const [exampleId, entry] of Object.entries(mark.seeded)) {
    if (!entry || entry.retired || typeof entry.id !== 'string') continue;
    const rev = listed.has(exampleId) ? exampleRev(dir, exampleId) : 0;
    const stale = rev > (Number(entry.rev) || 1);   // 목록 안 예시의 새 판
    if (listed.has(exampleId) && !stale) continue;
    try {
      const home = docHome(service, entry.id);
      if (!home) continue;
      const meta = home.meta();
      if (!meta) {   // 사용자가 이미 지웠다
        if (stale) entry.rev = rev;
        else entry.retired = { at: new Date(now).toISOString(), missing: true };
        changed = true; continue;
      }
      if (meta.exampleId !== exampleId) continue;
      const to = path.join(config.dataDir, RETIRED_DIR, entry.id);
      if (fs.existsSync(to)) throw new Error(`옮길 자리가 이미 있습니다: ${RETIRED_DIR}/${entry.id}`);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.renameSync(home.dir(), to);
      home.drop();
      const moved = { at: new Date(now).toISOString(), to: `${RETIRED_DIR}/${entry.id}` };
      if (stale) {
        mark.replaced = [...(Array.isArray(mark.replaced) ? mark.replaced : []), { exampleId, id: entry.id, rev: Number(entry.rev) || 1, ...moved }];
        delete mark.seeded[exampleId];
      } else entry.retired = moved;
      out.retired.push({ exampleId, id: entry.id, to: moved.to, ...(stale ? { rev } : {}) });
      changed = true;
    } catch (e) {
      out.errors.push(`${exampleId}: 앞 판 예시를 문서함에서 빼지 못했습니다 — ${e.message}`);
    }
  }
  if (changed) {
    try { writeFileAtomic(markFile, `${JSON.stringify(mark, null, 1)}\n`); }
    catch (e) { out.errors.push(`표지 파일을 쓰지 못했습니다: ${e.message}`); }
  }
  return out;
}

/**
 * config.examples.seed 가 켜져 있으면 아직 넣지 않은 예시를 관리자의 개인 문서함(config.examples.space 'public' 이면 공용 문서함 맨 위)에 넣는다 → { seeded: [{ exampleId, id }], skipped, errors } | null(꺼짐)
 * service: server/service.js Service, config: loadConfig 결과(dataDir·users)
 * kinds: 'hwpx' = 한글 예시만(접속을 받기 전), 'office' = PPTX 예시만(접속을 받은 뒤 — GenOffice 를 띄운다), 없으면 모두
 */
export async function seedExampleDocs({ service, config, dir = EXAMPLES_DIR, now = Date.now(), kinds = null }) {
  if (config?.examples?.seed !== true) return null;
  const owner = (config.users || []).find((u) => u.role === 'admin') || null;
  if (!owner?.name) return { seeded: [], skipped: [], errors: ['관리자 사용자가 없어 예시 문서를 넣지 않았습니다'] };
  const space = config.examples.space === 'public' ? 'public' : 'private';
  // 2026-12-15: 앞 판의 예시(지금 목록에 없는 것)를 먼저 문서함에서 뺀다 — 처음 넣는 예시는 정확히 seedIds 의 것만 남는다
  const retiredOut = retireExampleDocs({ service, config, dir, now });
  const markFile = path.join(config.dataDir, SEED_MARK);
  const mark = readMark(markFile);
  const out = { seeded: [], skipped: [], errors: [...retiredOut.errors], retired: retiredOut.retired };
  let present = null;
  let changed = false;
  for (const exampleId of seedIds(dir, config)) {
    if (kinds && (exampleKind(dir, exampleId) === 'hwpx') !== (kinds === 'hwpx')) continue;
    if (mark.seeded[exampleId]) { out.skipped.push(exampleId); continue; }
    if (!exampleAvailable(dir, exampleId, service)) { out.skipped.push(exampleId); continue; }
    present ??= new Map([...service.store.list(), ...(service.office?.enabled ? service.office.store.peekAll() : [])].filter((m) => m.exampleId).map((m) => [m.exampleId, m]));
    if (present.has(exampleId)) {   // 표지 파일을 잃었어도 같은 예시가 이미 있으면 다시 넣지 않는다(판이 낮으면 다음 시작 때 retireExampleDocs 가 바꾼다)
      const m = present.get(exampleId);
      mark.seeded[exampleId] = { at: new Date(now).toISOString(), id: m.id, rev: Number(m.exampleRev) || 1 };
      out.skipped.push(exampleId); changed = true; continue;
    }
    try {
      const id = await seedOne({ service, owner, exampleId, dir, now, space });
      mark.seeded[exampleId] = { at: new Date(now).toISOString(), id, rev: exampleRev(dir, exampleId) };
      out.seeded.push({ exampleId, id }); changed = true;
    } catch (e) {
      out.errors.push(`${exampleId}: ${e.message}`);
    }
  }
  if (kinds !== 'office' && await addSeedFormats({ service, config, owner, dir, now, mark, out })) changed = true;
  if (changed) {
    try { fs.mkdirSync(config.dataDir, { recursive: true }); writeFileAtomic(markFile, `${JSON.stringify(mark, null, 1)}\n`); }
    catch (e) { out.errors.push(`표지 파일을 쓰지 못했습니다: ${e.message}`); }
  }
  return out;
}
