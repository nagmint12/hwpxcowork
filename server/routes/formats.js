// [hwpx-cowork] 2026-12-10 관리자 [기관 서식 모음](서식 색인 — server/format-index.js). config.experiments.agencySkill 일 때만 server/index.js 가 단다.
//   GET    /api/admin/formats            { revision, formats, skills(고를 수 있는 기관 서식 skill), limits }
//   POST   /api/admin/formats            { format:{ id?, name, aliases, skill, url, note }, revision } → 같은 꼴(id 가 있으면 고치기)
//   DELETE /api/admin/formats/:fid       { revision } → 같은 꼴
// 모두 관리자만(화면을 숨기는 것과 별개로 경로마다 검사).
export function installFormatRoutes({ app, auth, wrap, formats }) {
  const admin = (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.user?.role !== 'admin') return res.status(403).json({ error: 'ADMIN_REQUIRED', message: '관리자만 기관 서식 모음을 고칠 수 있습니다.' });
    next();
  };
  app.get('/api/admin/formats', auth, admin, wrap(async (req, res) => res.json(formats.list(req.user))));
  app.post('/api/admin/formats', auth, admin, wrap(async (req, res) => res.json(formats.save(req.user, req.body?.format, req.body?.revision))));
  app.delete('/api/admin/formats/:fid', auth, admin, wrap(async (req, res) => res.json(formats.remove(req.user, req.params.fid, req.body?.revision ?? req.query.revision))));
}
