// 문서함 경로(docs/LIBRARY_SPEC.md): 폴더 만들기·바꾸기·지우기, 폴더·공용 문서함 맨 위 권한, 문서 옮기기·문서 권한.
// 문서 읽기 문(볼 수 없는 문서는 404 NO_DOC)은 index.js 의 /api/docs/:id 앞 미들웨어가 맡는다.
import { isSameMachine } from './local.js';

export function installLibraryRoutes({ app, service, auth, wrap }) {
  const lib = () => service.library;
  const folderView = (user, f) => lib().foldersFor(user).find((x) => x.id === f.id) || { id: f.id, name: f.name };

  // PC 폴더 연결이 켜져 있으면(개인용 앱) local = { canLink, links, remotes } 을 함께 싣는다(server/local-folders.js view)
  app.get('/api/library', auth, wrap(async (req, res) => {
    const view = await service.libraryView(req.user, { includeTutorialTemplates: req.query.includeTutorialTemplates === '1' });
    if (service.local) view.local = service.local.view(req.user, { sameMachine: isSameMachine(req) });
    res.set('Cache-Control', 'no-store').json(view);
  }));

  // { name, parentId?, space? } → 폴더
  app.post('/api/folders', auth, wrap(async (req, res) => {
    const f = lib().createFolder(req.user, req.body || {});
    res.json(folderView(req.user, f));
  }));
  // { name?, parentId? } → 폴더(이름 바꾸기·같은 문서함 안에서 옮기기)
  app.patch('/api/folders/:fid', auth, wrap(async (req, res) => {
    const b = req.body || {};
    const f = lib().updateFolder(req.user, req.params.fid, { name: b.name, parentId: b.parentId });
    res.json(folderView(req.user, f));
  }));
  // { inherit?, acl? } → 폴더
  app.put('/api/folders/:fid/access', auth, wrap(async (req, res) => {
    const b = req.body || {};
    const f = lib().setFolderAccess(req.user, req.params.fid, { inherit: b.inherit, acl: b.acl });
    res.json(folderView(req.user, f));
  }));
  // ?recursive=1(2026-12-18): 안의 문서·하위 폴더까지 지운다 — 화면이 비어 있지 않은 폴더(409 NOT_EMPTY)를 한 번 더 물은 뒤에만 보낸다
  app.delete('/api/folders/:fid', auth, wrap(async (req, res) => {
    if (req.query.recursive === '1') return res.json(await service.deleteFolderTree(req.user, req.params.fid));
    const ok = lib().deleteFolder(req.user, req.params.fid, service.folderDocCount(req.params.fid));
    res.json({ ok });
  }));
  // 공용 문서함 맨 위 권한 { acl } → { perms, acl }
  app.put('/api/library/public/access', auth, wrap(async (req, res) => {
    lib().setPublicRootAccess(req.user, req.body?.acl);
    res.json(lib().publicRootFor(req.user));
  }));

  // 새 문서로 시작 { title?, space?, owner?, folderId?, style? } → 문서 요약(빈 한/글 문서 — 같은 자리 같은 제목은 '제목 (2)').
  // style(2026-12-10) = 'mine'|'server'|'standard' — 주지 않으면 내 기본 → 서버 기본 → 표준서식(server/new-doc-style.js)
  app.post('/api/library/docs', auth, wrap(async (req, res) => {
    const b = req.body || {};
    const location = b.space || b.folderId ? { space: b.space || undefined, owner: b.owner || undefined, folderId: b.folderId || undefined } : null;
    res.json(await service.createBlankDocument({ title: b.title, user: req.user, location, style: b.style ?? null }));
  }));
  // 문서 옮기기 { space?, owner?, folderId? } · 문서 권한 { inherit: true } | { acl }
  app.patch('/api/docs/:id/location', auth, wrap(async (req, res) => { const out = await service.moveDocument(req.params.id, req.body || {}, req.user); res.json(out); }));
  app.put('/api/docs/:id/access', auth, wrap(async (req, res) => { const out = await service.setDocAccess(req.params.id, req.body || {}, req.user); res.json(out); }));
}
