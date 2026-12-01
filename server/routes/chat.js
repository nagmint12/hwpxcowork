// 문서 대화(채팅) 경로(2026-11-29 — docs/CHAT_2026-11-29.md, 모듈 server/chat.js).
// /api/chat/…            : 내 설정·조직 설정(관리자)·skill(내 것·공용·기본 제공)
// /api/docs/:id/chat/…   : 그 문서의 대화 목록·대화·보내기·문서 지침 — 문서 읽기 권한은 index.js 의 /api/docs/:id 문이 먼저 본다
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
  app.get('/api/chat/skills', auth, wrap(async (req, res) => nostore(res).json({ skills: chat.listSkills(req.user) })));
  app.post('/api/chat/skills', auth, wrap(async (req, res) => nostore(res).json(chat.createSkill(req.user, req.body || {}))));
  // 가져오기: 몸통 = 파일 그대로(.skill zip 또는 SKILL.md), 머리글 x-file-name, ?scope=shared|personal
  app.post('/api/chat/skills/import', auth, raw, wrap(async (req, res) => {
    const bytes = bodyBytes(req);
    if (bytes.length > SKILL_FILE_MAX) return res.status(413).json({ error: 'TOO_LARGE', message: 'skill 파일은 16MB까지 가져올 수 있습니다' });
    const name = safeDecode(req.headers['x-file-name'] || 'skill.skill', 'skill.skill');
    nostore(res).json(await chat.importSkill(req.user, { name, bytes, scope: req.query.scope === 'shared' ? 'shared' : 'personal' }));
  }));
  app.get('/api/chat/skills/:sid', auth, wrap(async (req, res) => nostore(res).json(chat.getSkill(req.params.sid, req.user))));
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
  app.post(`${D}/threads/:tid/turns/:uid/retry`, auth, wrap(async (req, res) => nostore(res).json(await chat.retryTurn(req.params.id, req.params.tid, req.params.uid, req.user))));
  app.post(`${D}/send`, auth, wrap(async (req, res) => nostore(res).json(await chat.send(req.params.id, req.user, req.body || {}))));
  app.put(`${D}/prompt`, auth, wrap(async (req, res) => nostore(res).json(chat.saveDocPrompt(req.params.id, req.user, req.body?.prompt ?? ''))));
}
