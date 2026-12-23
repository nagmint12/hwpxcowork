// [hwpx-cowork] 2026-12-11 사용자 지시 '최대 파일 제한 2기가로 두고 관리자 어딘가에 옵션으로':
// 첨부 한 파일의 최대 크기(config.attachments.maxBytes — 관리자 [기능 설정]에서 바꾼다, 재시작 없이 다음 올리기부터)와
// 큰 파일 여러 개가 한꺼번에 들어와 서버 메모리를 다 쓰지 않게 하는 받기 예산(공동 서버의 파일 경계 — docs/MCP_REDESIGN_2026-11-16.md §41.3).
//   · 한 파일 최대: 1MB~2GB(기본 2GB). 문서 첨부·요청 결과 파일·office 첨부가 함께 쓴다(문서 올리기 300MB 는 따로).
//   · 받기 예산: 한꺼번에 받는 첨부 바이트의 합(기본 한 파일 최대의 2배)과 한 사람의 합(한 파일 최대). 넘으면 503 — 잠시 뒤 다시.
//   · 서버가 메모리에 올려 여는 첨부(글 뽑기·HWP 바꾸기·그림 넣기·AI 에 보내기)는 OPEN_MAX_BYTES(128MB)까지 — 더 큰 첨부는 저장·내려받기만.
import express from 'express';
import fs from 'node:fs';

const MiB = 1024 * 1024;
export const ATTACH_MAX_CEILING = 2048 * MiB;
export const ATTACH_MAX_DEFAULT = ATTACH_MAX_CEILING;
export const ATTACH_MAX_MB_RANGE = Object.freeze([1, 2048]);
export const OPEN_MAX_BYTES = 128 * MiB;
/** 받기 예산에서 빼는 작은 올리기(메모리 위협이 없다 — 큰 파일이 예산을 채워도 작은 첨부는 받는다) */
const SMALL_BYTES = MiB;
/** 한 요청을 받는 시간(머리·본문 합) — 2GB 를 느린 바깥 회선으로 올려도 끊기지 않게(Node 기본 5분) */
export const UPLOAD_TIMEOUT_MS = 60 * 60 * 1000;

const pos = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };
/** 지금 적용되는 첨부 한 파일 최대(바이트) — 설정값을 2GB 안으로 */
export const attachMaxBytes = (cfg) => Math.min(pos(cfg?.attachments?.maxBytes) ?? ATTACH_MAX_DEFAULT, ATTACH_MAX_CEILING);
/** 서버가 메모리에 올려 여는 첨부의 최대 */
export const openMaxBytes = (cfg) => pos(cfg?.attachments?.openMaxBytes) ?? OPEN_MAX_BYTES;
/** 한꺼번에 받는 첨부 바이트의 합 */
export const inflightBudget = (cfg) => pos(cfg?.attachments?.inflightBytes) ?? 2 * attachMaxBytes(cfg);
/** 크기를 사람이 읽는 글로(1.5GB · 300MB · 12KB) */
export function sizeText(n) {
  const v = Number(n) || 0;
  if (v >= 1024 * MiB) return `${Number((v / (1024 * MiB)).toFixed(v % (1024 * MiB) ? 1 : 0))}GB`;
  if (v >= MiB) return `${Math.round(v / MiB)}MB`;
  return `${Math.max(1, Math.round(v / 1024))}KB`;
}

/** 받는 중인 첨부(모듈 하나 — 문서 첨부와 office 첨부가 함께 센다) */
const inflight = { total: 0, byUser: new Map() };
export const uploadStats = () => ({ total: inflight.total, users: inflight.byUser.size });

const refuse = (res, status, error, message, extra = {}) => {
  res.set('Connection', 'close');   // 읽지 않은 본문이 다음 요청으로 섞이지 않게
  return res.status(status).set(extra).json({ error, message });
};

/**
 * 첨부 본문 받기(express 미들웨어 — auth 뒤에). 한도는 부를 때마다 설정에서 읽는다(관리자가 바꾸면 다음 올리기부터).
 * slack = 한도에 더하는 여유(office 첨부처럼 본문에 조금 더 싣는 길)
 */
export function attachmentBody(cfg, { slack = 0, spool = null } = {}) {
  const parsers = new Map();
  const parserFor = (limit) => {
    let p = parsers.get(limit);
    if (!p) { if (parsers.size >= 8) parsers.clear(); p = express.raw({ type: () => true, limit }); parsers.set(limit, p); }
    return p;
  };
  return (req, res, next) => {
    const max = attachMaxBytes(cfg); const limit = max + slack;
    const declared = Number(req.headers['content-length']);
    const known = req.headers['content-length'] != null && Number.isFinite(declared) && declared >= 0;
    if (known && declared > limit) return refuse(res, 413, 'TOO_LARGE', `파일이 너무 큽니다(한 파일 최대 ${sizeText(max)})`);
    const need = known ? declared : limit;
    if (need > SMALL_BYTES) {
      const user = String(req.user?.name ?? '');
      const mine = inflight.byUser.get(user) || 0;
      if (mine + need > limit) return refuse(res, 503, 'UPLOAD_BUSY', '이미 큰 파일을 올리는 중입니다. 그 올리기가 끝난 뒤 다시 올리세요.', { 'Retry-After': '30' });
      if (inflight.total + need > Math.max(inflightBudget(cfg), limit)) return refuse(res, 503, 'UPLOAD_BUSY', '서버가 다른 큰 파일을 받는 중입니다. 잠시 뒤 다시 올리세요.', { 'Retry-After': '30' });
      inflight.total += need; inflight.byUser.set(user, mine + need);
      let done = false;
      // 받기·검사·저장이 끝나 응답을 마치거나 연결이 끊기면 돌려준다(본문 버퍼는 그때까지 메모리에 있다)
      res.once('close', () => {
        if (done) return; done = true;
        inflight.total = Math.max(0, inflight.total - need);
        const left = (inflight.byUser.get(user) || 0) - need;
        if (left > 0) inflight.byUser.set(user, left); else inflight.byUser.delete(user);
      });
    }
    return spool ? spool.receive(req, res, next, limit, parserFor(limit)) : parserFor(limit)(req, res, next);   // [hwpx-cowork] 2026-12-22 디스크로 바로(server/upload-spool.js)
  };
}

/**
 * [2026-12-11] 들어오는 파일 검사(server/upload-guard.js)의 묶음 한도를 첨부 한도에 맞춘다 — 2GB 까지 받는 서버에서 큰 PPTX·DOCX(그림·영상 묶음)가
 * 기본 한도(풀린 합 512MB)에 걸려 거절되지 않게. 압축률·실제 풀림 검사는 그대로라 압축 폭탄은 같은 자리에서 걸린다
 */
export function guardLimitsFor(cfg, base) {
  const max = attachMaxBytes(cfg);
  return { ...base, entry: Math.max(base.entry, max), total: Math.max(base.total, 2 * max) };
}

/** 첨부 파일을 응답으로 흘려 보낸다(통째로 메모리에 올리지 않는다 — 2GB 첨부 여러 개를 한꺼번에 받아도) */
export function streamFile(res, file, { onError } = {}) {
  return new Promise((resolve) => {
    let st;
    try { st = fs.statSync(file); } catch (e) { onError?.(e); return resolve(false); }
    res.setHeader('Content-Length', String(st.size));
    const rs = fs.createReadStream(file);
    rs.on('error', (e) => { if (!res.headersSent) onError?.(e); else res.destroy(e); resolve(false); });
    res.on('close', () => { rs.destroy(); resolve(true); });
    rs.pipe(res);
  });
}
