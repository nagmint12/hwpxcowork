// 문서 대화(채팅) 경로(2026-11-29 — docs/CHAT_2026-11-29.md, 모듈 server/chat.js).
// /api/chat/…            : 내 설정·조직 설정(관리자)·skill(내 것·공용·기본 제공)
// /api/docs/:id/chat/…   : 그 문서의 대화 목록·대화·보내기·문서 지침 — 문서 읽기 권한은 index.js 의 /api/docs/:id 문이 먼저 본다
import express from 'express';
import { agencySkillOn } from '../agency-flag.js';
const SKILL_FILE_MAX = 16 * 1048576;

export function installChatRoutes({ app, auth, wrap, chat, raw, bodyBytes, safeDecode }) {
  const nostore = (res) => res.set('Cache-Control', 'no-store');
  const admin = (req, res, next) => (req.user?.role === 'admin' ? next() : res.status(403).json({ error: 'FORBIDDEN', message: '관리자만 쓸 수 있습니다' }));
  const attachmentName = (name) => `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;

  // ── 설정 ──
  app.get('/api/chat/config', auth, wrap(async (req, res) => nostore(res).json(chat.config(req.user))));
  app.put('/api/chat/me', auth, wrap(async (req, res) => nostore(res).json(chat.saveMe(req.user, req.body || {}))));
  app.get('/api/chat/org', auth, admin, wrap(async (req, res) => nostore(res).json(chat.org())));
  app.put('/api/chat/org', auth, admin, wrap(async (req, res) => nostore(res).json(chat.saveOrg(req.user, req.body || {}))));

  // ── skill ──
  app.get('/api/chat/skills', auth, wrap(async (req, res) => {
    // [hwpx-cowork] 2026-12-04 예전에 저장한 기관 서식 skill 의 매크로 단추(뼈대·꼴)를 한 번 다시 만든다(켬일 때만)
    if (agencySkillOn()) await chat.refreshMacroButtons(req.user);
    nostore(res).json({ skills: chat.listSkills(req.user) });
  }));
  app.post('/api/chat/skills', auth, wrap(async (req, res) => nostore(res).json(chat.createSkill(req.user, req.body || {}))));
  // 가져오기: 몸통 = 파일 그대로(.skill zip 또는 SKILL.md), 머리글 x-file-name, ?scope=shared|personal
  app.post('/api/chat/skills/import', auth, raw, wrap(async (req, res) => {
    const bytes = bodyBytes(req);
    if (bytes.length > SKILL_FILE_MAX) return res.status(413).json({ error: 'TOO_LARGE', message: 'skill 파일은 16MB까지 가져올 수 있습니다' });
    const name = safeDecode(req.headers['x-file-name'] || 'skill.skill', 'skill.skill');
    nostore(res).json(await chat.importSkill(req.user, { name, bytes, scope: req.query.scope === 'shared' ? 'shared' : 'personal' }));
  }));
  // 기본 제공 skill 삭제(2026-12-04): DELETE /api/chat/skills/b:… = 관리자는 서버 전체·그 밖은 나만 숨김, 아래 둘 = 빠진 목록·되살리기
  app.get('/api/chat/builtins/removed', auth, wrap(async (req, res) => nostore(res).json({ removed: chat.removedBuiltins(req.user) })));
  app.post('/api/chat/skills/:sid/restore', auth, wrap(async (req, res) => nostore(res).json(chat.restoreBuiltin(req.user, req.params.sid))));
  app.get('/api/chat/skills/:sid', auth, wrap(async (req, res) => nostore(res).json(chat.getSkill(req.params.sid, req.user))));
  const docQuery = (req) => (req.query.doc == null || req.query.doc === '' ? null : String(req.query.doc));
  app.get('/api/chat/skills/:sid/macros/:index', auth, wrap(async (req, res) => {
    if (!agencySkillOn()) return res.sendStatus(404);
    const macro = await chat.readMacro(req.user, req.params.sid, Number(req.params.index), Number(req.query.version), { create: req.query.create === '1', docId: docQuery(req) });
    return macro.bytes ? nostore(res).type('application/octet-stream').send(macro.bytes) : nostore(res).json(macro);
  }));
  // [hwpx-cowork] 2026-12-04 꼴 단추: 몸통 = 지금 문서 HWPX 바이트(32MB 까지), ?table=s0/p5#t0 → 그 표에 꼴을 입힌 붙여넣기 조각(표 하나)
  const docBody = express.raw({ type: () => true, limit: '32mb' });
  app.post('/api/chat/skills/:sid/macros/:index/apply', auth, (req, res, next) => (agencySkillOn() ? next() : res.sendStatus(404)), docBody, wrap(async (req, res) => {
    const bytes = bodyBytes(req);
    if (!bytes.length) return res.status(400).json({ error: 'NO_DOC', message: '문서 HWPX 바이트가 필요합니다' });
    const out = await chat.applyMacro(req.user, req.params.sid, Number(req.params.index), Number(req.query.version), bytes, req.query.table, { docId: docQuery(req) });
    nostore(res).type('application/octet-stream').send(out.bytes);
  }));
  // [hwpx-cowork] 2026-12-04 문서에 지정한 기관 서식 skill(그 문서의 모든 AI 요청에 실린다)
  app.get('/api/docs/:id/agency-skill', auth, (req, res, next) => (agencySkillOn() ? next() : res.sendStatus(404)), wrap(async (req, res) => nostore(res).json(chat.docAgencySkill(req.params.id, req.user))));
  // [hwpx-cowork] 2026-12-07 지정하기 전에 편집기가 문서에 들일 그 skill 의 역할 스타일(나르개 HWPX base64 + 이름 차례)
  app.get('/api/docs/:id/agency-skill/:sid/styles', auth, (req, res, next) => (agencySkillOn() ? next() : res.sendStatus(404)), wrap(async (req, res) => {
    const v = req.query.version == null ? null : Number(req.query.version);
    if (v != null && (!Number.isSafeInteger(v) || v < 1)) return res.status(400).json({ error: 'INVALID_CHAT', message: 'version 은 1 이상의 판 번호입니다' });
    nostore(res).json(await chat.agencyRoleStyles(req.user, req.params.sid, req.params.id, v));
  }));
  app.put('/api/docs/:id/agency-skill', auth, (req, res, next) => (agencySkillOn() ? next() : res.sendStatus(404)), wrap(async (req, res) => {
    // [hwpx-cowork] 2026-12-06 sid 없이 sentences 만 보내면 지정은 그대로(문장 본보기 켬/끔만)
    const b = req.body || {};
    // [hwpx-cowork] 2026-12-20 서식묶음 계약(artifacts/format-bundle-20261220/COMMON.md §5): 'skill' 칸도 sid 와 같은 뜻으로 받는다('standard' = 표준서식 — HWPX 만)
    const sid = 'sid' in b ? (b.sid ?? null) : 'skill' in b ? (b.skill ?? null) : ('sentences' in b ? undefined : null);
    nostore(res).json(await chat.setDocAgencySkill(req.params.id, req.user, sid, { sentences: b.sentences, version: b.version ?? null }));
  }));
  app.put('/api/chat/skills/:sid', auth, wrap(async (req, res) => nostore(res).json(chat.updateSkill(req.user, req.params.sid, req.body || {}))));
  app.delete('/api/chat/skills/:sid', auth, wrap(async (req, res) => nostore(res).json(chat.deleteSkill(req.user, req.params.sid))));
  app.post('/api/chat/skills/:sid/copy', auth, wrap(async (req, res) => nostore(res).json(chat.copySkill(req.user, req.params.sid))));
  app.get('/api/chat/skills/:sid/export', auth, wrap(async (req, res) => {
    const out = await chat.exportSkill(req.user, req.params.sid);
    nostore(res).set({ 'Content-Type': 'application/zip', 'Content-Disposition': attachmentName(out.name) }).send(out.bytes);
  }));

  // ── 문서의 대화 ──
  const D = '/api/docs/:id/chat';
  app.get(D, auth, wrap(async (req, res) => nostore(res).json(chat.overview(req.params.id, req.user))));
  app.get(`${D}/threads`, auth, wrap(async (req, res) => nostore(res).json({ threads: chat.listThreads(req.params.id, req.user, { q: req.query.q || '', archived: req.query.archived === '1' }) })));
  app.post(`${D}/threads`, auth, wrap(async (req, res) => nostore(res).json(await chat.createThread(req.params.id, req.user, req.body || {}))));
  app.get(`${D}/threads/:tid`, auth, wrap(async (req, res) => nostore(res).json(chat.getThread(req.params.id, req.params.tid, req.user))));
  app.patch(`${D}/threads/:tid`, auth, wrap(async (req, res) => nostore(res).json(await chat.patchThread(req.params.id, req.params.tid, req.user, req.body || {}))));
  app.delete(`${D}/threads/:tid`, auth, wrap(async (req, res) => nostore(res).json(await chat.deleteThread(req.params.id, req.params.tid, req.user))));
  app.post(`${D}/threads/:tid/duplicate`, auth, wrap(async (req, res) => nostore(res).json(await chat.duplicateThread(req.params.id, req.params.tid, req.user, { upTo: req.body?.upTo || null }))));
  app.get(`${D}/threads/:tid/export`, auth, wrap(async (req, res) => {
    const out = chat.exportThread(req.params.id, req.params.tid, req.user, req.query.format === 'json' ? 'json' : 'md');
    nostore(res).set({ 'Content-Type': out.type, 'Content-Disposition': attachmentName(out.name) }).send(out.body);
  }));
  app.post(`${D}/threads/:tid/turns/:uid/stop`, auth, wrap(async (req, res) => nostore(res).json(await chat.stopTurn(req.params.id, req.params.tid, req.params.uid, req.user))));
  app.post(`${D}/threads/:tid/turns/:uid/retry`, auth, wrap(async (req, res) => nostore(res).json(await chat.retryTurn(req.params.id, req.params.tid, req.params.uid, req.user, { detach: req.body?.detach === true }))));
  app.post(`${D}/send`, auth, wrap(async (req, res) => nostore(res).json(await chat.send(req.params.id, req.user, req.body || {}))));
  app.put(`${D}/prompt`, auth, wrap(async (req, res) => nostore(res).json(chat.saveDocPrompt(req.params.id, req.user, req.body?.prompt ?? ''))));
}
