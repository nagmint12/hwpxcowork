// [hwpx-cowork] 예시 문서 넣기(2026-12-02 — 사용자 지시 '앱이 켜졌을 때 예시 문서가 올라가 있어 처음 설치한 사용자가 [반영]을 눌러 볼 수 있게')
//
// 개인용 앱(Windows 앱·설치 도우미 — deploy/portable/personal.mjs 의 첫 설정이 config.examples.seed = true, 칸이 없는 예전 판 프로필도
// server/config.js installedExamplesConfig 가 seed = true 로 읽는다. examples: { seed: false } 면 끔)이 처음 켜질 때,
// 서버가 문서함을 열기 전에(server/index.js — listen 앞) 관리자의 개인 문서함에 예시 문서를 한 번 넣는다.
//  - 묶음: server/examples/<예시 id>/example.json(제목·문서 설정·제안·AI 작업 기록·첨부 목록) + attachments/(그림 제안이 읽는 첨부).
//    사람 이름 자리는 '{{OWNER}}' — 넣을 때 앱 주인(관리자) 이름으로 바꾼다. AI 이름은 '예시 AI · <모델>'. 다른 사람 이름·계정은 넣지 않는다
//    (배포 묶음의 개인 정보 검사 scripts/package-portable.mjs auditPrivate 를 지나야 한다).
//  - 본문은 빈 문서(server/templates/blank.hwpx) — 묶음의 제안은 모두 빈 문서를 기준으로 만들어졌다. 제안은 반영하지 않은 대기 상태로 들어간다.
//  - 문서는 보통 문서처럼 service.createDocument 로 만들고(문서 id·기록 번호·문서함 자리는 서버가 정한다), 제안·요청·첨부를 meta 에 옮긴 뒤
//    service.refreshRequests 로 AI 작업 기록 메모를 새로 쓴다(메모 작성자 = 앱 주인).
//  - 한 번만: 데이터 폴더의 표지 파일(.examples-seeded.json)에 넣은 예시를 적는다. 사용자가 그 문서를 지워도 다시 넣지 않고,
//    표지가 없어도 같은 예시(meta.exampleId)가 이미 있으면 넣지 않는다(이미 있는 문서를 덮어쓰지 않는다).
//  - 실패해도 서버 시작을 막지 않는다(오류 글만 돌려준다).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic } from './store.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const EXAMPLES_DIR = path.join(HERE, 'examples');
const BLANK_HWPX = path.join(HERE, 'templates', 'blank.hwpx');
export const SEED_MARK = '.examples-seeded.json';
const OWNER = '{{OWNER}}';
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const SAFE_FILE = /^[A-Za-z0-9_-]{1,64}(?:\.[A-Za-z0-9]{1,8}){1,2}$/;

/** 묶음 폴더에 있는 예시 id(폴더 이름 차례) */
export function exampleIds(dir = EXAMPLES_DIR) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^[a-z0-9-]{1,40}$/.test(d.name) && fs.existsSync(path.join(dir, d.name, 'example.json')))
      .map((d) => d.name).sort();
  } catch { return []; }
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
async function seedOne({ service, owner, exampleId, dir, now }) {
  const bundle = JSON.parse(fs.readFileSync(path.join(dir, exampleId, 'example.json'), 'utf8'));
  if (bundle.format !== 1) throw new Error(`모르는 묶음 꼴입니다(format ${bundle.format})`);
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
    fileName: b.fileName, title: b.title, bytes: fs.readFileSync(BLANK_HWPX), user: owner,
    location: { space: 'private', owner: owner.name }, note: '예시 문서', extra: { exampleId },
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
 * config.examples.seed 가 켜져 있으면 아직 넣지 않은 예시를 관리자의 개인 문서함에 넣는다 → { seeded: [{ exampleId, id }], skipped, errors } | null(꺼짐)
 * service: server/service.js Service, config: loadConfig 결과(dataDir·users)
 */
export async function seedExampleDocs({ service, config, dir = EXAMPLES_DIR, now = Date.now() }) {
  if (config?.examples?.seed !== true) return null;
  const owner = (config.users || []).find((u) => u.role === 'admin') || null;
  if (!owner?.name) return { seeded: [], skipped: [], errors: ['관리자 사용자가 없어 예시 문서를 넣지 않았습니다'] };
  const markFile = path.join(config.dataDir, SEED_MARK);
  const mark = readMark(markFile);
  const out = { seeded: [], skipped: [], errors: [] };
  let present = null;
  let changed = false;
  for (const exampleId of exampleIds(dir)) {
    if (mark.seeded[exampleId]) { out.skipped.push(exampleId); continue; }
    present ??= new Map(service.store.list().filter((m) => m.exampleId).map((m) => [m.exampleId, m.id]));
    if (present.has(exampleId)) {   // 표지 파일을 잃었어도 같은 예시가 이미 있으면 다시 넣지 않는다
      mark.seeded[exampleId] = { at: new Date(now).toISOString(), id: present.get(exampleId) };
      out.skipped.push(exampleId); changed = true; continue;
    }
    try {
      const id = await seedOne({ service, owner, exampleId, dir, now });
      mark.seeded[exampleId] = { at: new Date(now).toISOString(), id };
      out.seeded.push({ exampleId, id }); changed = true;
    } catch (e) {
      out.errors.push(`${exampleId}: ${e.message}`);
    }
  }
  if (changed) {
    try { fs.mkdirSync(config.dataDir, { recursive: true }); writeFileAtomic(markFile, `${JSON.stringify(mark, null, 1)}\n`); }
    catch (e) { out.errors.push(`표지 파일을 쓰지 못했습니다: ${e.message}`); }
  }
  return out;
}
