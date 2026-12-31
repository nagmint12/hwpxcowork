// 웹 편집기의 PPT — 설치판의 office 코드(server/office*.js·routes/office.js)를 그대로 쓰고, 여기서는 브라우저에서 달라지는 것만 정한다.
//  · PPT(.pptx)만 연다(Word·Excel 은 설치판). PDF 는 PPTX 로 바꿔 연다(pdf-pptx.js)
//  · 저장하지 않은 수정을 고칠 때마다 이 브라우저에 남겨, 서비스 워커가 멈추거나 창이 닫혀도 다시 열 때 되살린다
//  · AI 도구의 끝점은 /mcp/pptx 하나
import path from 'path-browserify';
import files from './files.js';
import crypto from './crypto.js';
import { createMcp } from './mcp.js';
import { engine } from './office-engine.js';
import { pcFonts } from './office-pc-fonts.js';
import { installOfficeRoutes } from '../../../server/routes/office.js';
import { createOfficeMcpServer } from '../../../server/office-mcp.js';
import { ServiceError } from '../../../server/service.js';

const RECOVERY = '/personal/office-recovery', WORK = '/tmp/office-host', LINK = '/project/integrations/genoffice';
const ONLY = '웹 편집기에서는 PPTX 파일만 열 수 있습니다. Word·Excel 문서는 설치판에서 여세요.';

export function installOffice(ctx, { user, scope, aiOn, version, fonts, trackOperation }) {
  const { app, service, config, wrap } = ctx;
  // 서버 코드는 묶음 파일이 있는지 보고 기능을 켠다 — 묶음은 서비스 워커에 실려 있으니 자리만 둔다
  for (const name of ['electron-host/dist/slides-main.cjs', 'electron-host/dist/blank.cjs', 'electron-host/dist/slide-render.cjs', 'web-apps/slides/dist/index.html']) {
    const file = path.join(LINK, name); files.mkdirSync(path.dirname(file), { recursive: true }); if (!files.existsSync(file)) files.writeFileSync(file, '');
  }
  app.all ||= () => {};   // 설치판의 /mcp/<종류> 문 — 여기서는 아래 mcp 가 받는다
  app.get('/api/office/config', (_req, res) => res.set('Cache-Control', 'no-store').json({ enabled: true, exts: ['.pptx'], editable: ['pptx'], docsEditor: null, chat: aiOn(), files: true, library: true,
    editors: { pptx: new URL('genoffice/slides/', scope).pathname }, create: ['pptx'], pptxAgency: true }));
  app.use('/api/office', (req, _res, next) => {
    if (req.path === '/api/office' && req.method === 'POST' && !(String(req.headers['x-convert'] || '').toLowerCase() === 'pptx' ? /\.pdf$/i : /\.pptx$/i).test(ctx.safeDecode(req.headers['x-file-name'] || '', ''))) throw new ServiceError('KIND', ONLY, 400);
    // 내 AI 를 연결하기 전에는 준비된 답이 있는 튜토리얼 문서에서만 요청을 받는다(service.js 의 HWPX 와 같은 규칙)
    const ask = /^\/api\/office\/(o[0-9a-f]{12})\/(?:requests(?:\/\d+\/(?:retry|answer))?|chat\/(?:send|threads\/[^/]+\/turns\/[^/]+\/retry))$/.exec(req.path);
    if (ask && req.method === 'POST' && !aiOn()) {
      const meta = service.office.store.peekMeta(ask[1]);
      if (meta && !meta.tutorialSession && !meta.tutorialOwnAi) throw new ServiceError('PAGES_AI_OFF', '내 AI를 쓰려면 왼쪽 위 메뉴의 [실행기 관리]에서 연결하세요. 준비된 예시 답변은 튜토리얼 문서에서 사용할 수 있습니다.', 422);
    }
    next();
  });
  // 설치판의 같은 길보다 먼저 받는다 — 이 탭이 쓰던 사본을 함께 본다
  app.post('/api/office/:id/app/session', wrap(async (req, res) => res.set('Cache-Control', 'no-store').json(await openSession(req.user, req.params.id, String(req.headers['x-hwpx-copy'] || '') || null))));
  const office = installOfficeRoutes({ ...ctx, version });
  service.office = office;
  const create = office.agentCreateFile.bind(office);
  office.agentCreateFile = async (who, agent, args, options) => {
    if (String(args?.format || '').toLowerCase() !== 'pptx') throw new ServiceError('BAD_FORMAT', '웹 편집기에서는 PPTX 파일만 만들 수 있습니다(format:\'pptx\')', 400);
    return create(who, agent, args, options);
  };

  // ── 저장하지 않은 수정 남기기 ──
  const { apps } = office;
  apps.dir = WORK;   // 편집 사본은 문서함(브라우저 저장소)에 쓰지 않는다
  // 남긴 사본은 탭(편집 세션)마다 따로다: <문서>/<사본>.pptx·.json. 한 탭의 저장·되돌리기·버리기가 다른 탭의 수정이나 되살리지 않은 옛 수정을 건드리지 않게 — 저마다 자기 사본만 쓰고 지운다
  const home = id => path.join(RECOVERY, path.basename(id)), place = (id, copy) => path.join(home(id), path.basename(copy));
  const read = (id, copy) => { try { return { copy, ...JSON.parse(files.readFileSync(place(id, copy) + '.json', 'utf8')) }; } catch { return null; } };
  const bytesOf = (id, copy) => files.readFileSync(place(id, copy) + '.pptx');
  const list = id => (files.existsSync(home(id)) ? files.readdirSync(home(id)).filter(name => name.endsWith('.json')).map(name => read(id, name.slice(0, -5))).filter(Boolean).sort((a, b) => (a.at < b.at ? 1 : -1)) : []);
  const clear = id => { if (files.existsSync(home(id))) files.rmSync(home(id), { recursive: true, force: true }); };
  const drop = (id, copy) => { for (const end of ['.json', '.pptx']) if (files.existsSync(place(id, copy) + end)) files.unlinkSync(place(id, copy) + end); if (files.existsSync(home(id)) && !files.readdirSync(home(id)).length) clear(id); };
  const exists = id => files.existsSync(path.join(config.dataDir, 'office', path.basename(id), 'meta.json'));
  if (files.existsSync(RECOVERY)) for (const id of files.readdirSync(RECOVERY)) if (!exists(id)) clear(id);   // 지운 문서의 것
  const deck = s => [...engine().sessions.values()].find(one => one.path === s.file);
  // 판 충돌로 저장이 막힌 수정은 편집기가 '저장됨'으로 알지만 문서에는 없다 — 저장하지 않은 것으로 본다(설치판 dirty 와 같은 뜻)
  const dirty = async s => !!s.conflict || !!(await apps._req(s.user, 'dirty', { sid: s.sid }));
  async function keep(s) {
    s.keeping = null;
    const open = deck(s), saves = s.saves || 0, base = s.version; if (!open || open.masterEdit || s.revive || !apps.sessions.has(s.sid)) return;
    if (!await dirty(s)) { drop(s.docId, s.copy); return; }   // 모두 되돌렸거나 저장했다
    const started = performance.now();
    const bytes = await engine().savePptx(open.opened);
    if ((s.saves || 0) !== saves || !exists(s.docId)) return;   // 만드는 사이에 저장했거나 문서를 지웠다 — 낡은 사본을 남기지 않는다
    await trackOperation(async () => { files.mkdirSync(home(s.docId), { recursive: true }); files.writeFileSync(place(s.docId, s.copy) + '.pptx', bytes); files.writeFileSync(place(s.docId, s.copy) + '.json', JSON.stringify({ version: base, at: new Date().toISOString() })); });
    s.keepCost = performance.now() - started;
  }
  const failed = error => console.error('[office] 수정 남기기', error);
  // 큰 문서는 남기는 데도 시간이 든다 — 걸린 시간의 다섯 배는 쉬고 다시 남긴다(편집이 밀리지 않게)
  const later = s => { clearTimeout(s.keeping); s.keeping = setTimeout(() => keep(s).catch(failed), Math.max(800, (s.keepCost || 0) * 5)); };
  const QUIET = /^slides:(?:get-|has-|is-dirty|clipboard-|consume-|recent|font-|private-font|media-|model3d-data|find$|save$|export-|print|copy-|hwpx-text-styles$|chart-color|audience-|presenter-|autosave-)|^(?:ai|app|project|user):/;

  const open = apps.open.bind(apps);
  /** mine = 이 탭이 앞에서 쓰던 사본(화면이 기억한다 — 서비스 워커가 멈춘 뒤 탭 둘이 서로의 수정을 되살리지 않게) */
  async function openSession(who, id, mine = null) {
    const made = await open(who, id), s = apps.sessions.get(made.sid), fonts = () => pcFonts(files.readFileSync(s.file)).catch(error => { console.warn('[office] PC 글꼴', error); return []; }), used = new Set([...apps.sessions.values()].map(one => one.copy));
    s.copy = crypto.randomUUID();
    if (!s.canEdit) return { ...made, fonts: await fonts() };
    const left = list(id).filter(one => !used.has(one.copy)), same = left.filter(one => one.version === s.version), back = same.find(one => one.copy === mine) || same[0];
    if (back) { files.writeFileSync(s.file, bytesOf(id, back.copy)); Object.assign(s, { copy: back.copy, revive: back.at }); }
    // 그 뒤 문서가 바뀌었거나 다른 탭의 것 — 덮지 않고 파일로만 준다
    // 같은 판의 것은 다른 탭이 곧 스스로 되살릴 수 있다(서비스 워커가 멈춘 뒤) — 잠깐 기다려 그래도 임자가 없을 때만 알린다
    const tell = one => { if (apps.sessions.has(s.sid) && read(id, one.copy) && ![...apps.sessions.values()].some(other => other.copy === one.copy)) apps._push(s.sid, 'hwpx:recovered', [{ copy: one.copy, at: one.at, stale: true, changed: one.version !== s.version }]); };
    for (const one of left) if (one !== back) { if (one.version !== s.version) tell(one); else setTimeout(tell, 5000, one); }
    return { ...made, copy: s.copy, fonts: await fonts() };
  }
  const invoke = apps.invoke.bind(apps);
  apps.invoke = async (who, id, sid, channel, args) => {
    let result;
    try { result = await invoke(who, id, sid, channel, args); }
    catch (error) { const s = apps.sessions.get(sid); if (s?.conflict) later(s); throw error; }
    const s = apps.sessions.get(sid);
    if (!s) return result;
    if (channel === 'slides:consume-pending-open' && s.revive) {
      const at = s.revive, opened = deck(s); s.revive = null;
      if (opened) { engine().markMetaDirty(opened); apps._push(sid, 'hwpx:recovered', [{ copy: s.copy, at, stale: false }]); }
    } else if (s.canEdit && !QUIET.test(channel)) later(s);
    return result;
  };
  const synced = apps._syncSaved.bind(apps);
  apps._syncSaved = async s => { await synced(s); s.saves = (s.saves || 0) + 1; clearTimeout(s.keeping); s.keeping = null; drop(s.docId, s.copy); if (await dirty(s)) later(s); };   // 저장하는 사이에 더 고친 것은 다시 남긴다
  const closing = apps.closeSession.bind(apps);
  apps.closeSession = async sid => { const s = apps.sessions.get(String(sid || '')); if (s?.keeping) { clearTimeout(s.keeping); await keep(s).catch(failed); } return closing(sid); };
  const remove = office.remove.bind(office);
  office.remove = async (who, id) => { const done = await remove(who, id); for (const s of apps.sessions.values()) if (s.docId === id) { clearTimeout(s.keeping); s.keeping = null; } clear(id); return done; };
  const A = '/api/office/:id/app/recovery';
  app.get(A, wrap(async (req, res) => { await office.get(req.user, req.params.id); res.set('Cache-Control', 'no-store').json({ copies: list(req.params.id) }); }));
  app.get(A + '/:copy', wrap(async (req, res) => {
    const doc = await office.get(req.user, req.params.id), kept = read(req.params.id, req.params.copy);
    if (!kept) return res.status(404).json({ error: 'NO_FILE', message: '남겨 둔 수정이 없습니다' });
    res.set({ 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(doc.title + ' (저장 안 한 수정).pptx')}` }).send(bytesOf(req.params.id, kept.copy));
  }));
  app.post(A + '/:copy/discard', wrap(async (req, res) => {
    const { id, copy } = req.params; await office.get(req.user, id);
    const using = [...apps.sessions.values()].filter(s => s.docId === id && s.copy === copy);
    if (using.length && req.query.own !== '1') return res.status(409).json({ error: 'IN_USE', message: '다른 탭에서 열어 고치는 중이라 버리지 않았습니다.' });
    // 그 수정을 되살려 연 화면이 스스로 버릴 때는 화면도 끝낸다(저장된 판으로 곧 새로 연다)
    for (const s of using) { clearTimeout(s.keeping); s.keeping = null; await closing(s.sid); }
    drop(id, copy); res.json({ ok: true });
  }));

  let faces = null;
  const mcp = createMcp({ service, user, version, trackOperation, serve: ({ agentName, agentSession }) => createOfficeMcpServer({ office, user, kind: 'pptx', agentName, agentSession, version }) });
  /** 이 길을 부르기 전에 글꼴이 있어야 하는가(줄 나눔·쪽 그림이 글꼴 폭으로 정해진다) */
  const needsFonts = pathname => pathname === '/mcp/pptx' || /^\/api\/office\/o[0-9a-f]{12}\/(?:app\/session|agency|proposals)/.test(pathname) || /^\/api\/chat\/skills\/[^/]+\/agency/.test(pathname);
  return { office, mcp, needsFonts, async prepare() {
    const list = await fonts(); files.mkdirSync('/usr/share/fonts', { recursive: true });
    for (const file of list) { const to = '/usr/share/fonts/' + path.basename(file); if (!files.existsSync(to)) files.writeFileSync(to, files.readFileSync(file)); }
    // PC 에 한글 글꼴이 없을 때 화면이 쓰는 사이트의 글꼴을 폭을 재는 캔버스에도(office-fonts.js)
    if (typeof FontFace === 'function' && self.fonts) await (faces ||= Promise.all(list.map(async file => self.fonts.add(await new FontFace('Noto Sans KR', new Uint8Array(files.readFileSync(file)), { weight: /Bold/.test(file) ? '700' : '400' }).load()))).catch(error => { faces = null; console.warn('[office] 글꼴', error); }));
  } };
}
