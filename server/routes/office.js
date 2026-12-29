// [hwpx-cowork] DOCX·PPTX·PDF 문서 경로(2026-11-30, 시험 기능 — server/office.js, docs/GENOFFICE_INTEGRATION_2026-11-30.md).
// config.office.enabled 가 아니면 /api/office/config 만 { enabled:false } 로 답하고 나머지는 404 — 화면은 그것을 보고 숨는다.
//   GET    /api/office/config                    켜짐·받는 확장자
//   GET    /api/office                           내가 볼 수 있는 문서(문서함 권한)
//   POST   /api/office?space=&folderId=          올리기(본문 = 파일 바이트, 머리글 x-file-name)
//          + x-convert: pptx  PDF 를 PPTX 로 바꿔 올린다 → 응답에 converted { engine, pages, ms } (features.pdfPptx)
//   POST   /api/office/new {kind,title,space,owner,folderId}  새 문서(빈 DOCX·PPTX·XLSX·MD·HTML — config 의 create)
//   GET    /api/office/:id                       문서·제안·요청
//   GET    /api/office/:id/file  PUT …/file      작업 파일 받기 · 편집기 저장
//   DELETE /api/office/:id
//   POST   /api/office/:id/proposals/:pid/(apply|reject|undo)
//   POST   /api/office/:id/requests {text, mode}  ·  POST …/requests/:rid/cancel
//   GET    /genoffice/docs/…                     GenOffice Docs 편집기(웹 탭 — integrations/genoffice/web-docs/dist)
//   ALL    /mcp/docx · /mcp/pptx · /mcp/xlsx (+ /t/<토큰>)  종류마다 따로인 AI MCP 서버(task·read·edit·finish — server/office-mcp.js, 2026-12-01)
//   POST   /api/office-agent/claim · …/:id/requests/:rid/(renew|usage|fail) · GET …/:id/requests/:rid   실행기(server/worker.js office 갈래)
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { OfficeService, OFFICE_EXTS, OFFICE_BLANK, officeBlankAvailable } from '../office.js';
import { OfficeAppHost, officeAppsAvailable, encodeWire, decodeWire } from '../office-host.js';
import { OFFICE_KINDS, officeExt } from '../../integrations/genoffice/office-store.mjs';
import { createOfficeMcpEndpoints, officeBrief, OFFICE_MCP_KINDS } from '../office-mcp.js';
import { withAiDebug, debugRecord, currentAiDebug } from '../ai-debug.js';
import { agencySkillOn } from '../agency-flag.js';
import { attachmentBody, streamFile } from '../upload-limits.js';   // [2026-12-11] 첨부 한도(관리자 [기능 설정] — 재시작 없이)·받기 예산·흘려 보내기
import { learnPptxSkill, pptxDoc } from '../pptx-agency.js';
import { learnDocxSkill, docxDoc } from '../docx-agency.js';   // [hwpx-cowork 2026-12-18] Word 기관 서식(PPT 와 같은 길)
import { ServiceError } from '../service.js';
import { pdfToPptx } from '../pdf-pptx.js';   // [hwpx-cowork] 2026-12-29 PDF → PPTX 로 바꿔 올리기(머리글 x-convert: pptx)

const MAX_UPLOAD = 100 * 1024 * 1024;
const MIME = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  // 받기(attachment)로만 내려준다 — HTML 을 이 주소에서 화면으로 열지 않게 nosniff·sandbox 도 함께(아래 /file)
  md: 'text/markdown; charset=utf-8',
  html: 'text/html; charset=utf-8',
};
// 편집기 화면(웹 탭)이 있는 종류 → GenOffice 앱 이름(integrations/genoffice/web-apps/<앱>)
const EDITOR_APPS = { pptx: 'slides', pdf: 'pdf', xlsx: 'sheets', md: 'markdown', html: 'html' };

export function installOfficeRoutes({ app, service, hub, config, wrap, auth, raw, bodyBytes, safeDecode, root, oauth = null, version = '0', trackOperation = null }) {
  // 편집기 화면 빌드 자리(시험 서버만 HWPX_GENOFFICE_WEB_APPS 로 따로 빌드한 폴더를 본다 — integrations/genoffice/web-apps/build.mjs --out)
  const webDocsDist = process.env.HWPX_GENOFFICE_WEB_DOCS ? path.resolve(process.env.HWPX_GENOFFICE_WEB_DOCS) : path.join(root, 'integrations', 'genoffice', 'web-docs', 'dist');
  const webAppsRoot = process.env.HWPX_GENOFFICE_WEB_APPS ? path.resolve(process.env.HWPX_GENOFFICE_WEB_APPS) : path.join(root, 'integrations', 'genoffice', 'web-apps');
  const office = new OfficeService(service, hub, config);
  const nostore = (res) => res.set('Cache-Control', 'no-store');
  const on = (req, res, next) => (office.enabled ? next() : res.status(404).json({ error: 'OFFICE_OFF', message: 'DOCX·PPTX·PDF 문서 기능이 꺼져 있습니다' }));
  const author = (req) => req.user;

  // 편집기 화면이 있는 종류(DOCX = Docs 웹 빌드, 나머지 = GenOffice 앱 메인 묶음 + 화면 빌드)
  const editorKinds = () => {
    if (!office.enabled) return {};
    const out = fs.existsSync(path.join(webDocsDist, 'index.html')) ? { docx: '/genoffice/docs/' } : {};
    if (config.office?.apps === false) return out;
    for (const [k, a] of Object.entries(EDITOR_APPS)) if (officeAppsAvailable()[a] && fs.existsSync(path.join(webAppsRoot, a, 'dist', 'index.html'))) out[k] = `/genoffice/${a}/`;
    return out;
  };
  // 새로 만들 수 있는 종류 = 빈 파일을 만들 수 있고(officeBlankAvailable) 편집기 화면으로 열 수 있는 것(빈 문서를 만들어 놓고 못 고치면 쓸모없다)
  // config.office.create:false 면 새 문서 종류 고르기만 끈다(창은 한글만 — 되돌리기 스위치)
  const creatable = () => (config.office?.create === false ? [] : Object.keys(editorKinds()).filter((k) => Object.hasOwn(OFFICE_BLANK, k) && officeBlankAvailable(k)));

  app.get('/api/office/config', auth, (req, res) => nostore(res).json({
    enabled: office.enabled,
    exts: office.enabled ? OFFICE_EXTS : [],
    // 2026-12-05 글 파일(.py 등)도 [파일 열기]로 받아 Markdown 편집기의 텍스트 모드로 연다(config.office.textFiles — Android 앱만 켠다). 없으면 웹은 지금 그대로
    ...(office.textFiles ? { textFiles: true } : {}),
    editable: office.enabled ? Object.entries(OFFICE_KINDS).filter(([, k]) => k.apply).map(([k]) => k) : [],
    docsEditor: office.enabled && fs.existsSync(path.join(webDocsDist, 'index.html')) ? '/genoffice/docs/' : null,
    // 문서 대화 경로(/api/office/:id/chat — 2026-11-30)를 이 서버가 안다. 웹은 이것이 있어야 office 탭에 대화 탭을 띄운다
    // config.office.chat:false 면 대화 탭만 끈다(대화 경로는 남아 있어도 화면이 쓰지 않는다)
    chat: office.enabled && config.office?.chat !== false,
    // 파일 기능(2026-11-30 오후): 앱 [파일 열기]가 office 파일도 받아 새 탭으로, office 탭의 [파일] 메뉴(저장·받기·내보내기·인쇄).
    // 웹은 이 표시가 있을 때만 그 길을 쓴다(옛 서버에서는 지금 그대로)
    files: office.enabled,
    // 문서함 관리(이름 바꾸기·옮기기·권한·삭제 — PATCH /api/office/:id · /location · PUT /access · DELETE). 웹은 이것이 있을 때만 그 단추를 보인다
    library: office.enabled,
    // GenOffice Slides·PDF 편집기 화면(웹 탭) — 메인 묶음과 화면 빌드가 둘 다 있을 때만. config.office.apps:false 면 끈다
    editors: office.enabled && config.office?.apps !== false ? Object.fromEntries(Object.entries(editorKinds()).filter(([k]) => k !== 'docx')) : {},
    // 문서함 [새 문서로 시작]에서 한글 말고도 고를 수 있는 종류(POST /api/office/new, 2026-12-01). 웹은 이것이 있을 때만 고르기를 보인다
    create: office.enabled ? creatable() : [],
    ...(office.enabled && agencySkillOn() ? { pptxAgency: true, docxAgency: true } : {}),
    // [hwpx-cowork] 2026-12-21 office 문서도 허브 WebSocket(/ws?doc=<office id>)으로 가벼운 알림을 받는다(server/office.js canWatch·_broadcast).
    // 웹은 이것이 있을 때만 붙고 2초 폴링을 멈춘다(느린 안전망 폴링만) — 옛 서버면 지금 그대로 2초 폴링
    ...(office.enabled && hub?.broadcast ? { realtime: true } : {}),
  }));

  app.get('/api/office', auth, on, wrap(async (req, res) => nostore(res).json({ docs: await office.list(req.user) })));
  app.post('/api/office', auth, on, raw, wrap(async (req, res) => {
    const bytes = bodyBytes(req);
    if (!bytes.length) return res.status(400).json({ error: 'EMPTY', message: '파일이 비었습니다' });
    if (bytes.length > MAX_UPLOAD) return res.status(413).json({ error: 'TOO_LARGE', message: '100MB 까지 올릴 수 있습니다' });
    const name = safeDecode(req.headers['x-file-name'] || 'document.docx', 'document.docx');
    const target = req.query.folderId ? { folderId: String(req.query.folderId) } : { space: req.query.space === 'public' ? 'public' : 'private' };
    // [hwpx-cowork] 2026-12-29 PDF 를 PPTX 로 바꿔 올린다(server/pdf-pptx.js — 우리 엔진 하나. 머리글 x-pdf-pptx-engine 은 앞 판 화면이 보내던 것: pdf2 만 받는다)
    if (String(req.headers['x-convert'] || '').toLowerCase() === 'pptx' && /\.pdf$/i.test(name)) {
      // 바꾸기는 무거우니 올릴 자리의 권한을 먼저 본다(HWPX 변환과 같음 — office.upload 가 다시 본다)
      service.library.assertAt(req.user, service.library.resolveTarget(req.user, target), 'write', '이 폴더에 문서를 올릴 권한이 없습니다');
      let out;
      try { out = await pdfToPptx(bytes, { engine: String(req.headers['x-pdf-pptx-engine'] || '').toLowerCase() || null }); }
      catch (e) { if (e.detail) console.error(`[pdf-pptx] ${e.code}: ${e.detail}`); throw new ServiceError(e.code || 'CONVERT_FAILED', e.message, e.status || 500); }
      const doc = await office.upload(req.user, { name: name.replace(/\.pdf$/i, '.pptx'), bytes: out.bytes, target });
      return nostore(res).status(201).json({ ...doc, converted: { engine: out.engine, pages: out.pages, ms: out.ms } });
    }
    nostore(res).status(201).json(await office.upload(req.user, { name, bytes, target }));
  }));
  // 새 문서(빈 DOCX·PPTX·XLSX·MD·HTML — 문서함 [새 문서로 시작], 2026-12-01). 자리 꼴은 HWPX POST /api/library/docs 와 같다
  app.post('/api/office/new', auth, on, wrap(async (req, res) => {
    const b = req.body || {};
    if (!creatable().includes(String(b.kind || '').toLowerCase())) return res.status(400).json({ error: 'KIND', message: '이 서버에서 새로 만들 수 없는 종류입니다' });
    const target = b.folderId ? { folderId: String(b.folderId) } : { space: b.space === 'public' ? 'public' : 'private', ...(b.owner ? { owner: String(b.owner) } : {}) };
    nostore(res).status(201).json(await office.createBlank(req.user, { kind: b.kind, title: b.title, target }));
  }));
  app.get('/api/office/:id', auth, on, wrap(async (req, res) => nostore(res).json(await office.get(req.user, req.params.id))));
  app.get('/api/office/:id/file', auth, on, wrap(async (req, res) => {
    const doc = await office.get(req.user, req.params.id);
    const file = await office.filePath(req.user, req.params.id);
    nostore(res).set({ 'Content-Type': MIME[doc.kind] || 'application/octet-stream', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`${doc.title}${officeExt(doc)}`)}`,
      'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox' });
    res.send(fs.readFileSync(file));
  }));
  app.put('/api/office/:id/file', auth, on, raw, wrap(async (req, res) => {
    const bytes = bodyBytes(req);
    if (!bytes.length) return res.status(400).json({ error: 'EMPTY', message: '저장할 파일이 비었습니다' });
    if (bytes.length > MAX_UPLOAD) return res.status(413).json({ error: 'TOO_LARGE', message: '100MB 까지 저장할 수 있습니다' });
    const bv = String(req.get('x-base-version') || '').trim();
    nostore(res).json(await office.save(author(req), req.params.id, bytes, { baseVersion: /^\d+$/.test(bv) ? Number(bv) : undefined }));
  }));
  app.delete('/api/office/:id', auth, on, wrap(async (req, res) => nostore(res).json(await office.remove(req.user, req.params.id))));
  // 문서함 관리(HWPX 의 PATCH /api/docs/:id · /location · PUT /access 와 같은 꼴 — 2026-11-30 오후)
  app.patch('/api/office/:id', auth, on, wrap(async (req, res) => nostore(res).json(await office.rename(req.user, req.params.id, req.body?.title))));
  app.patch('/api/office/:id/location', auth, on, wrap(async (req, res) => nostore(res).json(await office.move(req.user, req.params.id, req.body || {}))));
  app.put('/api/office/:id/access', auth, on, wrap(async (req, res) => nostore(res).json(await office.setAccess(req.user, req.params.id, req.body || {}))));
  // 폴더 지우기 검사(비어 있어야)가 office 문서도 세게 — service.folderDocCount 는 HWPX 문서만 센다(service.js 는 고치지 않고 여기서 감싼다)
  if (typeof service.folderDocCount === 'function' && !service.__officeFolderCount) {
    const hwpxCount = service.folderDocCount.bind(service);
    service.folderDocCount = (fid) => { let n = 0; try { n = office.folderDocCount(fid); } catch { /* office 저장소 없음 */ } return hwpxCount(fid) + n; };
    service.__officeFolderCount = true;
  }
  // 폴더 안까지 지우기(2026-12-18 — service.deleteFolderTree)도 office 문서를 함께 지우게
  if (typeof service.folderDocs === 'function' && !service.__officeFolderDocs) {
    const hwpxDocs = service.folderDocs.bind(service);
    service.folderDocs = (fids) => {
      const out = hwpxDocs(fids);
      if (!office.enabled) return out;
      try {
        const metas = office.store.peekAll().filter((m) => office._listed(m));
        for (const m of office.local?.officePseudoMetas?.() || []) metas.push(m);
        for (const m of metas) {
          if (!fids.has(service.library.locOf(m).folderId)) continue;
          out.push({ id: m.id, title: m.title, meta: m, remove: (user) => office.remove(user, m.id) });
        }
      } catch { /* office 저장소 없음 */ }
      return out;
    };
    service.__officeFolderDocs = true;
  }
  app.post('/api/office/:id/proposals/:pid/:action', auth, on, wrap(async (req, res) => nostore(res).json(await office.proposalAction(req.user, req.params.id, req.params.pid, req.params.action, req.body))));
  // 대화 차례 표시(chat)는 대화 경로(send)만 붙인다 — 여기서 받은 chat 은 버린다.
  // attachments(첨부 aid)·options.runSettings(실행기·모델·추론 강도) — HWPX 요청 몸과 같은 이름(2026-12-01)
  app.post('/api/office/:id/requests', auth, on, wrap(async (req, res) => nostore(res).status(201).json(await office.createRequest(req.user, req.params.id, {
    text: req.body?.text, mode: req.body?.mode, attachments: Array.isArray(req.body?.attachments) ? req.body.attachments : [], runSettings: req.body?.options?.runSettings || null, facts: req.body?.options?.facts ?? null,
    // target = 요청할 때 편집기에서 고른 곳(2026-12-03 — server/office.js normalizeTarget 이 종류별로 검사)
    target: req.body?.target && typeof req.body.target === 'object' ? req.body.target : null,
    tutorialStep: req.body?.tutorialStep ?? null,   // 튜토리얼 연습 문서의 단계(2026-12-29 — server/tutorial-office.js, 보통 문서에서는 버린다)
    // skills = 요청 창에서 고른 skill id(2026-12-15 — HWPX POST /api/docs/:id/requests 의 skills 와 같은 이름)
    skills: Array.isArray(req.body?.skills) ? req.body.skills.filter((x) => typeof x === 'string') : null }))));
  // 답의 인용 링크로 편집기를 옮길 때 쓰는 얼개(PPTX 슬라이드 id ↔ 차례 — 2026-12-03)
  app.get('/api/office/:id/outline', auth, on, wrap(async (req, res) => nostore(res).json(await office.outline(req.user, req.params.id))));
  // ── 첨부(HWPX /api/docs/:id/attachments 와 같은 꼴 — 2026-12-01) ──
  // [2026-12-11] 한도는 부를 때마다 설정에서(HWPX 첨부와 같은 값·같은 받기 예산 — server/upload-limits.js)
  const rawAttach = attachmentBody(config, { slack: 1024 });
  app.post('/api/office/:id/attachments', auth, on, rawAttach, wrap(async (req, res) => {
    const name = safeDecode(req.headers['x-file-name'] || 'file', 'file');
    nostore(res).json(await office.addAttachment(req.user, req.params.id, { name, bytes: bodyBytes(req) }));
  }));
  app.get('/api/office/:id/attachments/:aid', auth, on, wrap(async (req, res) => {
    const { entry, file } = await office.attachmentPath(req.user, req.params.id, req.params.aid);
    const inline = entry.kind === 'image' || entry.kind === 'pdf';
    nostore(res).set({ 'Content-Type': inline ? entry.mime : 'application/octet-stream', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(entry.name)}`,
      'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" });
    // [2026-12-11] 파일에서 흘려 보낸다(2GB 첨부를 메모리에 올리지 않는다)
    await streamFile(res, file, { onError: () => res.status(404).json({ error: 'NO_FILE', message: '첨부 파일이 없습니다' }) });
  }));
  app.delete('/api/office/:id/attachments/:aid', auth, on, wrap(async (req, res) => nostore(res).json(await office.deleteAttachment(req.user, req.params.id, req.params.aid))));
  // ── 실행기(server/worker.js 의 office 갈래 — 2026-12-01, 사용자 결정 '실행기가 office 도 맡기'). HWPX 대기열(claim_next_request)과 따로, 실행기 세션 머리글로 묶는다 ──
  const runnerSession = (req) => { const s = String(req.headers['x-hwpx-agent-session'] ?? '').trim(); return /^[A-Za-z0-9_-]{1,64}$/.test(s) ? s : null; };
  const runnerAgent = (req) => String(req.body?.agent ?? req.query.agent ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 40) || null;
  // 맡기: { doc, kind, rid, attempt, expires, run_settings, brief } — brief 는 그 종류 MCP 서버의 task 응답과 같다(server/office-mcp.js officeBrief).
  // 실행기는 brief 를 모델 첫 입력에 싣고 모델을 그 종류의 MCP 서버(/mcp/<kind>)에 같은 세션으로 붙인다
  app.post('/api/office-agent/claim', auth, on, wrap(async (req, res) => {
    // config.office.runners:false 면 실행기가 office 요청을 맡지 않는다(되돌리기 스위치 — 실행기는 404 를 보고 10분 동안 묻지 않는다)
    if (config.office?.runners === false) return res.status(404).json({ error: 'OFFICE_RUNNERS_OFF', message: '실행기의 office 요청 처리가 꺼져 있습니다' });
    const session = runnerSession(req);
    if (!session) return res.status(400).json({ error: 'BAD_SESSION', message: '실행기 세션(X-Hwpx-Agent-Session)이 필요합니다' });
    // 옛 실행기(12-01 12:22 판 — 응답 꼴 { doc, request, tools } 을 기대)는 맡지 않게 한다: 맡아 놓고 처리하지 못하면 그 요청이 맡은 시간마다 잡혔다 풀리며
    // 이어받기 한도로 실패한다. 새 실행기는 format:2 를 보낸다. 옛 실행기는 다시 켜면 된다(HWPX 처리는 그대로)
    if (Number(req.body?.format) !== 2) return nostore(res).json({ none: true, update: '이 실행기는 DOCX·PPTX·XLSX 요청을 맡지 않습니다 — 실행기를 다시 켜 주세요' });
    const kind = String(req.body?.run_kind || '').trim() || null;
    const agent = runnerAgent(req);
    const t = await office.claimNext(req.user, agent, { runKind: kind, session });
    if (!t) return nostore(res).json({ none: true });
    const brief = await officeBrief(office, { user: req.user, agent, kind: t.kind, doc: t.doc, rid: t.rid });
    nostore(res).json({ doc: t.doc, kind: t.kind, rid: t.rid, by: t.by ?? null, attempt: t.attempt, expires: t.expires || null, run_settings: t.runSettings || null, brief });
  }));
  app.get('/api/office-agent/:id/requests/:rid', auth, on, wrap(async (req, res) => nostore(res).json(await office.agentState(req.user, { doc: req.params.id, rid: req.params.rid, session: runnerSession(req), detail: req.query.detail === '1' }))));
  app.post('/api/office-agent/:id/requests/:rid/fail', auth, on, wrap(async (req, res) => nostore(res).json(await office.agentFail(req.user, runnerAgent(req), { doc: req.params.id, rid: req.params.rid, session: runnerSession(req), attempt: req.body?.attempt, error: req.body?.error, source: req.body?.error_source }))));
  // 맡은 시간 늘리기(실행기가 맡은 시간의 1/3 마다 — HWPX 실행기의 start_request 갱신과 같은 뜻) · 사용량·모델(HWPX complete_request 의 usage·model 과 같은 뜻)
  app.post('/api/office-agent/:id/requests/:rid/renew', auth, on, wrap(async (req, res) => nostore(res).json(await office.renew(req.user, { doc: req.params.id, rid: req.params.rid, session: runnerSession(req), attempt: req.body?.attempt ?? null }))));
  // 실행기 결과 파일(브리지 upload_result_file — 2026-12-02, HWPX POST /api/docs/:id/requests/:rid/files 와 같은 뜻): 맡은 요청·시도·실행기 세션일 때만 이 문서 첨부로
  app.post('/api/office/:id/requests/:rid/files', auth, on, rawAttach, wrap(async (req, res) => {
    const name = safeDecode(req.headers['x-file-name'] || 'file', 'file');
    const attempt = req.query.attempt != null && /^\d+$/.test(String(req.query.attempt)) ? Number(req.query.attempt) : null;
    nostore(res).status(201).json(await office.agentUpload(req.user, runnerAgent(req), { doc: req.params.id, rid: req.params.rid, name, bytes: bodyBytes(req) }, { session: runnerSession(req), attempt }));
  }));
  app.post('/api/office-agent/:id/requests/:rid/usage', auth, on, wrap(async (req, res) => nostore(res).json(await office.agentUsage(req.user, { doc: req.params.id, rid: req.params.rid, attempt: req.body?.attempt, usage: req.body?.usage || null, model: req.body?.model || null, execution: req.body?.execution || null }))));

  // ── 종류마다 따로인 MCP 서버(2026-12-01 사용자 결정 — HWPX /mcp 와 섞지 않음, HWPX v3 와 같은 네 도구 task·read·edit·finish, op 는 GenOffice 그대로).
  // 인증은 HWPX /mcp 와 같다(토큰 머리글·?token·경로 /t/<토큰>·OAuth). 꺼진 서버면 404
  const officeMcp = createOfficeMcpEndpoints({ office, config, oauth, version });
  // AI 원문 진단 기록 — HWPX /mcp 의 recordedMcpHttp 와 같은 꼴(<dataDir>/runtime/ai-debug/<문서>/r<요청>-a<시도>/…), 경로 이름만 office-mcp-http
  const recorded = (req, res, kind, handle) => (req.method !== 'POST' ? handle() : withAiDebug({
    directory: path.join(config.dataDir, 'runtime', 'ai-debug'),
    context: { route: 'office-mcp-http', kind, rpcId: req.body?.id, tool: req.body?.params?.name,
      docId: req.body?.params?.arguments?.doc_id, requestId: req.body?.params?.arguments?.request_id, attempt: req.body?.params?.arguments?.expected_attempt },
  }, async () => {
    debugRecord('http.mcp.body', req.aiDebugRaw ?? req.body);
    const trace = currentAiDebug(); const json = res.json.bind(res);
    res.json = (value) => { trace.record('http.mcp.result', value, { status: res.statusCode }); return json(value); };
    await handle();
    debugRecord('http.mcp.finished', { status: res.statusCode });
  }));
  for (const kind of OFFICE_MCP_KINDS) {
    const route = (req, res) => {
      const run = () => recorded(req, res, kind, () => officeMcp.handle(req, res, kind, req.params.token || null));
      const go = req.method === 'GET' || typeof trackOperation !== 'function' ? run() : trackOperation(run);
      return Promise.resolve(go).catch((e) => { console.error(e); if (!res.headersSent) res.status(500).end(); });
    };
    app.all(`/mcp/${kind}`, route);
    app.all(`/mcp/${kind}/t/:token`, route);
  }
  office.mcpEndpoints = officeMcp;
  app.post('/api/office/:id/requests/:rid/answer', auth, on, wrap(async (req, res) => nostore(res).json(await office.retryRequest(req.user, req.params.id, req.params.rid, req.body || {}))));
  app.post('/api/office/:id/requests/:rid/retry', auth, on, wrap(async (req, res) => nostore(res).json(await office.retryRequest(req.user, req.params.id, req.params.rid))));
  app.post('/api/office/:id/requests/:rid/cancel', auth, on, wrap(async (req, res) => nostore(res).json(await office.cancelRequest(req.user, req.params.id, req.params.rid))));

  // ── 문서 대화(server/chat.js 그대로 — office.chat 은 office 쪽 어댑터를 단 같은 모듈). 경로 꼴은 /api/docs/:id/chat/… 와 같다(웹 대화 탭이 base 만 바꿔 쓴다).
  // 문서 읽기 권한은 여기서 먼저 본다(HWPX 는 index.js 의 /api/docs/:id 문이 본다). 설정·skill(/api/chat/…)은 HWPX 경로를 함께 쓴다
  const D = '/api/office/:id/chat';
  const gate = (fn) => wrap(async (req, res) => { await office.get(req.user, req.params.id); nostore(res).json(await fn(req)); });
  if (agencySkillOn()) {
    const P = '/api/office/:id';
    // PPT·Word 문서(종류는 문서에서) — 다른 종류는 각 guard 의 거절 글
    const AGENCY_DOC = { pptx: pptxDoc, docx: docxDoc };
    const KIND_LABEL = { pptx: 'PPT', docx: 'Word 문서' };
    const agencyDoc = async (user, id, perm = 'read') => {
      let kind = 'pptx';
      try { kind = office.store.peekMeta(id)?.kind || 'pptx'; } catch { kind = 'pptx'; }
      return (AGENCY_DOC[kind] || pptxDoc)(office, user, id, perm);
    };
    app.get(P + '/agency-skill', auth, on, wrap(async (req, res) => {
      const meta = await agencyDoc(req.user, req.params.id);
      nostore(res).json({ ...office.chat.docAgencySkill(req.params.id, req.user),
        skills: office.chat.listSkills(req.user).filter(k => k.agency?.format === meta.kind) });
    }));
    app.put(P + '/agency-skill', auth, on, wrap(async (req, res) => {
      await agencyDoc(req.user, req.params.id, 'edit');
      // [hwpx-cowork] 2026-12-06 sid 없이 sentences 만 보내면 지정은 그대로(문장 본보기 켬/끔만)
      const b = req.body || {};
      // [hwpx-cowork] 2026-12-20 서식묶음 계약(artifacts/format-bundle-20261220/COMMON.md §5): 'skill' 칸도 sid 와 같은 뜻으로 받는다('standard' = 표준서식 — HWPX 만)
      const sid = 'sid' in b ? (b.sid ?? null) : 'skill' in b ? (b.skill ?? null) : ('sentences' in b ? undefined : null);
      nostore(res).json(await office.chat.setDocAgencySkill(req.params.id, req.user, sid, { sentences: b.sentences }));
    }));
    app.post(P + '/agency-learn', auth, on, wrap(async (req, res) => {
      const meta = await agencyDoc(req.user, req.params.id);
      const learn = meta.kind === 'docx' ? learnDocxSkill : learnPptxSkill;
      nostore(res).json(await learn(office, req.user, req.params.id, req.body?.definition, { baseVersion: req.body?.baseVersion }));
    }));
    app.post(P + '/agency-macro', auth, on, wrap(async (req, res) => {
      const { id } = req.params, { skill, name, version, baseVersion, target } = req.body || {};
      const meta = await agencyDoc(req.user, id, 'edit');
      const label = KIND_LABEL[meta.kind];
      const k = office.chat.getSkill(skill, req.user);
      if (k.agency?.format !== meta.kind || k.version !== version) throw new ServiceError('STALE_SKILL', `${label} 서식 목록을 다시 열어 주세요.`, 409);
      if (name == null && k.macrosOnly) throw new ServiceError('INVALID_MACRO', '실행할 매크로를 선택하세요.');
      const attachment = await office.chat.attachAgencySkill(id, req.user, skill);
      // Word 범위 매크로는 블록 번호 뒤(빼면 문서 끝) — target.after
      const op = name == null ? { op: 'applyTemplate', attachment }
        : meta.kind === 'docx' ? { op: 'agency_macro', attachment, name, after: target?.after ?? 'end' } : { op: 'agency_macro', attachment, name, target };
      const p = await office._run(() => office.store.propose(id, { tool: meta.kind === 'docx' ? 'docs_apply' : 'slides_apply', ops: [op], by: req.user.name, reason: name || k.name,
        guard: m => { if (baseVersion !== m.version) throw new ServiceError('STALE', `${label}가 바뀌었습니다. 다시 선택해 주세요.`, 409); } }));
      nostore(res).json(await office.proposalAction(req.user, id, p.pid, 'apply'));
    }));
    app.post(P + '/attachments/from-doc', auth, on, wrap(async (req, res) => {
      const { id } = req.params, src = String(req.body?.doc || '');
      const meta = await agencyDoc(req.user, id);
      if (src === id) throw new ServiceError('SAME_DOC', `추가할 다른 예시 ${KIND_LABEL[meta.kind]}를 선택하세요.`);
      const other = await (AGENCY_DOC[meta.kind])(office, req.user, src);
      const bytes = await office.store.withDoc(src, (_m, io) => fs.promises.readFile(io.work));
      nostore(res).json(await office.addAttachment(req.user, id, { name: `${other.title}.${meta.kind}`, bytes }));
    }));
  }
  const attachmentName = (name) => `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;
  app.get(D, auth, on, gate((req) => office.chat.overview(req.params.id, req.user)));
  app.get(`${D}/threads`, auth, on, gate((req) => ({ threads: office.chat.listThreads(req.params.id, req.user, { q: req.query.q || '', archived: req.query.archived === '1' }) })));
  app.post(`${D}/threads`, auth, on, gate((req) => office.chat.createThread(req.params.id, req.user, req.body || {})));
  app.get(`${D}/threads/:tid`, auth, on, gate((req) => office.chat.getThread(req.params.id, req.params.tid, req.user)));
  app.patch(`${D}/threads/:tid`, auth, on, gate((req) => office.chat.patchThread(req.params.id, req.params.tid, req.user, req.body || {})));
  app.delete(`${D}/threads/:tid`, auth, on, gate((req) => office.chat.deleteThread(req.params.id, req.params.tid, req.user)));
  app.post(`${D}/threads/:tid/duplicate`, auth, on, gate((req) => office.chat.duplicateThread(req.params.id, req.params.tid, req.user, { upTo: req.body?.upTo || null })));
  app.get(`${D}/threads/:tid/export`, auth, on, wrap(async (req, res) => {
    await office.get(req.user, req.params.id);
    const out = office.chat.exportThread(req.params.id, req.params.tid, req.user, req.query.format === 'json' ? 'json' : 'md');
    nostore(res).set({ 'Content-Type': out.type, 'Content-Disposition': attachmentName(out.name) }).send(out.body);
  }));
  app.post(`${D}/threads/:tid/turns/:uid/stop`, auth, on, gate((req) => office.chat.stopTurn(req.params.id, req.params.tid, req.params.uid, req.user)));
  app.post(`${D}/threads/:tid/turns/:uid/retry`, auth, on, gate((req) => office.chat.retryTurn(req.params.id, req.params.tid, req.params.uid, req.user)));
  app.post(`${D}/send`, auth, on, gate((req) => office.chat.send(req.params.id, req.user, req.body || {})));
  app.put(`${D}/prompt`, auth, on, gate((req) => office.chat.saveDocPrompt(req.params.id, req.user, req.body?.prompt ?? '')));

  // ── GenOffice Slides·PDF 편집기 화면(웹 탭) — 메인 코드는 하위 프로세스(server/office-host.js), 화면과는 HTTP IPC ──
  const apps = new OfficeAppHost(office, config);
  office.apps = apps;
  const A = '/api/office/:id/app';
  // Docs 화면(web-docs 다리)의 설치 글꼴 물음 — 문서 읽기 권한이 있는 사람만, 답은 글꼴 이름·세로 크기뿐(2026-12-02)
  app.get('/api/office/:id/fonts/metrics', auth, on, gate((req) => apps.fonts(req.user, 'metrics', String(req.query.family || '')).then((metrics) => ({ metrics: metrics || null }))));
  app.post('/api/office/:id/fonts/aliases', auth, on, gate((req) => apps.fonts(req.user, 'aliases', req.body?.names).then((aliases) => ({ aliases: aliases || {} }))));
  app.post(`${A}/session`, auth, on, wrap(async (req, res) => nostore(res).json(await apps.open(req.user, req.params.id))));
  app.post(`${A}/ipc`, auth, on, wrap(async (req, res) => {
    const { sid, ch, args = [], send = false } = req.body || {};
    const a = decodeWire(Array.isArray(args) ? args : []);
    const out = send ? await apps.send(req.user, req.params.id, sid, String(ch || ''), a) : await apps.invoke(req.user, req.params.id, sid, String(ch || ''), a);
    // 이진 결과(파일 바이트 등)는 그대로 — JSON base64 보다 가볍다
    if (out instanceof ArrayBuffer || ArrayBuffer.isView(out)) {
      const buf = out instanceof ArrayBuffer ? Buffer.from(out) : Buffer.from(out.buffer, out.byteOffset, out.byteLength);
      return nostore(res).set({ 'Content-Type': 'application/octet-stream', 'X-Hwpx-Binary': out instanceof ArrayBuffer ? 'ab' : 'u8' }).send(buf);
    }
    nostore(res).json({ result: encodeWire(out) });
  }));
  // 오래 기다리기(long-poll) — 재시작 때 기다리는 작업으로 세지 않게 wrap(trackOperation) 밖에서
  app.get(`${A}/events`, auth, on, async (req, res) => {
    try { nostore(res).json(encodeWire(await apps.events(req.user, req.params.id, req.query.sid, Number(req.query.since) || 0, 20000))); }
    catch (e) { res.status(e.status || 500).json({ error: e.code || 'ERROR', message: e.message }); }
  });
  app.get(`${A}/dirty`, auth, on, wrap(async (req, res) => nostore(res).json(await apps.dirty(req.user, req.params.id, req.query.sid))));
  app.post(`${A}/save`, auth, on, wrap(async (req, res) => nostore(res).json(await apps.save(req.user, req.params.id, req.body?.sid))));
  // 판 충돌로 저장이 막힌 뒤 내 고침(세션 사본)을 파일로
  app.get(`${A}/copy`, auth, on, wrap(async (req, res) => {
    const { bytes, name } = await apps.copy(req.user, req.params.id, req.query.sid);
    nostore(res).set({ 'Content-Type': MIME[path.extname(name).slice(1)] || 'application/octet-stream', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name.replace(/(\.[a-z]+)$/i, ' (내 고침)$1'))}`,
      'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox' }).send(bytes);
  }));
  // 편집기 안 '내보내기·다른 이름으로 저장'이 만든 파일(세션 폴더 out/ — server/office-host.js _offerDownload) — 받기로만
  app.get(`${A}/download`, auth, on, wrap(async (req, res) => {
    const d = apps.download(req.user, req.params.id, req.query.sid, req.query.token);
    nostore(res).set({ 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(d.name)}`,
      'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox' });
    res.send(fs.readFileSync(d.file));
  }));
  // 편집기 안 '그림 넣기' 같은 열기 대화상자 → 브라우저가 고른 파일을 하나씩 올리고(pick) 끝을 알린다(pick-done)
  app.post(`${A}/pick`, auth, on, raw, wrap(async (req, res) => {
    const bytes = bodyBytes(req);
    if (bytes.length > MAX_UPLOAD) return res.status(413).json({ error: 'TOO_LARGE', message: '100MB 까지 올릴 수 있습니다' });
    const name = safeDecode(req.headers['x-file-name'] || 'file', 'file');
    nostore(res).json(await apps.pickFile(req.user, req.params.id, req.query.sid, req.query.token, name, bytes));
  }));
  app.post(`${A}/pick-done`, auth, on, wrap(async (req, res) => nostore(res).json(await apps.pickDone(req.user, req.params.id, req.body?.sid, req.body?.token, !!req.body?.cancel))));
  // 브라우저 인쇄(인쇄·PDF 로 내보내기): 화면이 만든 인쇄용 HTML(본문 그대로 — 슬라이드 SVG·글꼴이 커서 JSON 한도 밖일 수 있다)을 맡기고 토큰을 받는다
  app.post(`${A}/print`, auth, on, raw, wrap(async (req, res) => {
    const html = bodyBytes(req).toString('utf8');
    nostore(res).json(apps.print(req.user, req.params.id, String(req.query.sid || ''), html, { asset: req.query.asset === '1', title: safeDecode(String(req.query.title || ''), '') }));
  }));
  // PDF 인쇄용 세션 사본(브라우저 PDF 보기로 연다 — PDF 보기는 격리 틀에서 막히므로 sandbox 머리글 없이, PDF 앱 세션만)
  app.get('/api/office-app/file', on, wrap(async (req, res) => {
    const file = apps.sessionPdf(String(req.query.sid || ''));
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': 'inline', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' }).send(fs.readFileSync(file));
  }));
  // 인쇄 문서 — 스크립트를 돌리지 않는 격리(sandbox: allow-scripts 없음)로만. 같은 출처라 편집기 화면이 이 틀의 print() 를 부를 수 있다
  // (출처 없는 격리 틀은 일부 브라우저 환경이 요청째 막는다 — 앱 안 브라우저에서 확인, 2026-11-30)
  app.get('/api/office-app/print', on, wrap(async (req, res) => {
    const html = apps.printDoc(String(req.query.sid || ''), String(req.query.token || ''));
    res.set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': 'sandbox allow-same-origin allow-modals', 'Referrer-Policy': 'no-referrer' }).send(html);
  }));
  // 세션 ID 가 열쇠(토큰 머리글을 실을 수 없는 <img>·sendBeacon) — 세션은 그 사람·그 문서에 묶인 192비트 무작위 값
  // 전용 주소의 답은 '문서 내용'이다 — 문서에 든 스크립트가 우리 출처(토큰·부모 창)에 닿지 않게 늘 격리(sandbox, 출처 없음)로 내보낸다.
  // HTML 미리보기(html-preview:)는 GenOffice 도 출처 없는 틀(sandbox="allow-scripts …")에서 돌린다 — 주소창으로 바로 열어도 같게(헤더)
  const sendMedia = (res, r, sid) => {
    if (!r || r.status !== 200 || !r.body) return res.status(r?.status || 404).end();
    let body = Buffer.from(r.body.buffer ? r.body.buffer : r.body, r.body.byteOffset || 0, r.body.byteLength);
    const html = /^text\/html/i.test(r.type || '');
    // 미리보기 문서의 <base href="html-asset://local/…"> 는 브라우저가 못 읽는다 → 같은 자리를 가리키는 서버 주소(경로꼴이라 상대 주소가 그대로 풀린다)
    if (html && r.base) body = Buffer.from(body.toString('utf8').split(r.base.from).join(r.base.to), 'utf8');
    res.set({
      'Content-Type': r.type, 'Cache-Control': html ? 'no-store' : 'private, max-age=300', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': html ? 'sandbox allow-scripts allow-forms allow-popups allow-modals' : 'sandbox', 'Referrer-Policy': 'no-referrer',
    }).send(body);
  };
  // 열쇠 = 그림 열쇠 k(세션을 열 때 받는 mediaKey — 읽기 전용, 세션 ID 와 따로). 옛 화면 다리는 sid 로 부른다
  app.get('/api/office-app/media', on, wrap(async (req, res) => {
    const key = String(req.query.k || req.query.sid || '');
    sendMedia(res, await apps.media(key, String(req.query.u || '')), key);
  }));
  // 경로꼴 전용 주소(HTML 미리보기·인쇄의 상대 주소 — 그림·CSS): /api/office-app/a/<그림 열쇠>/<세션 문서 폴더 안 상대 경로>
  //   서버 경로를 주소에 싣지 않는다. 주소 원문을 그대로 쓴다(풀어 쓰면 %2F 같은 글자가 바뀐다). GET 만
  app.use('/api/office-app/a/', on, wrap(async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).end();
    const m = /^\/api\/office-app\/a\/([0-9a-f]{48})\/([^?#]*)/.exec(req.originalUrl);
    if (!m) return res.status(404).end();
    sendMedia(res, await apps.assetMedia(m[1], m[2]), m[1]);
  }));
  app.post('/api/office-app/close', on, wrap(async (req, res) => nostore(res).json(await apps.closeSession(String(req.query.sid || '')))));

  const appStatic = (name) => {
    const dir = path.join(webAppsRoot, name, 'dist');
    const st = express.static(dir, { setHeaders: (res, file) => res.setHeader('Cache-Control', /[\\/]assets[\\/]/.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache') });
    app.use(`/genoffice/${name}`, (req, res, next) => (office.enabled && fs.existsSync(path.join(dir, 'index.html')) ? st(req, res, next) : res.status(404).type('text/plain').send('Not found')));
  };
  for (const a of new Set(Object.values(EDITOR_APPS))) appStatic(a);

  // GenOffice Docs 편집기(앱 코드 — 사용자 자료 없음, /studio 처럼 인증 없이 내려준다. 문서 바이트는 위 API 가 토큰으로 지킨다)
  const dist = webDocsDist;
  const docsStatic = express.static(dist, { setHeaders: (res, file) => res.setHeader('Cache-Control', /[\\/]assets[\\/]/.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache') });
  app.use('/genoffice/docs', (req, res, next) => (office.enabled && fs.existsSync(path.join(dist, 'index.html')) ? docsStatic(req, res, next) : res.status(404).type('text/plain').send('Not found')));

  return office;
}
