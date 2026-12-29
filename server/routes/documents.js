import crypto from 'node:crypto';
import { withUpload } from '../upload-spool.js';   // [hwpx-cowork] 2026-12-22 디스크로 바로 받은 본문
import { streamFile } from '../upload-limits.js';   // [2026-12-11] 첨부 내려받기는 파일에서 흘려 보낸다
import { ServiceError } from '../service.js';
import { cleanName } from '../mcp.js';
import { fmtTime } from '../memotext.js';
import { acceptedEncoding, etagMatches } from '../json-compress.js';

export function installDocumentRoutes(routeCtx) {
  const { app, service, store, wrap, auth, raw, rawDocument, rawAttachment, bodyBytes, safeDecode } = routeCtx;
  // ── 문서 ──
  app.get('/api/docs', auth, wrap(async (req, res) => res.json(await service.listDocuments(req.user))));
  app.post('/api/docs', auth, rawDocument, wrap(async (req, res) => {
    const fileName = safeDecode(req.headers['x-file-name'] || 'document.hwpx', 'document.hwpx');
    // 올릴 자리(문서함·폴더): x-space public|private, x-folder-id — 없으면 공용 문서함 맨 위(작성 권한이 없으면 내 개인 문서함)
    const head = (k) => (req.headers[k] ? safeDecode(String(req.headers[k]), '') : '');
    const location = head('x-folder-id') || head('x-space') ? { space: head('x-space') || undefined, owner: head('x-space-owner') || undefined, folderId: head('x-folder-id') || undefined } : null;
    // x-convert: hwpx — PDF 를 HWPX 로 바꿔 올린다(2026-12-08, server/pdf-convert.js — features.pdfConvert 일 때)
    // x-convert: pages — 브라우저가 그린 PDF 쪽 그림 묶음으로 '쪽마다 그림 한 장' HWPX 를 만든다(2026-12-08, server/pdf-pages.js — 변환이 실패한 PDF 의 마지막 길)
    const how = String(req.headers['x-convert'] || '').toLowerCase();
    const convertPdf = how === 'hwpx' ? true : how === 'pages' ? 'pages' : false;
    // x-pdf-ocr: 1 — 바꿀 때 글자를 그림(윤곽)으로 그린 PDF 의 글을 PaddleOCR 로 읽는다(2026-12-21, 사용자가 PDF 열기 창에서 고른다 — features.pdfOcr 일 때)
    const pdfOcr = convertPdf === true && /^(1|true|paddle)$/i.test(String(req.headers['x-pdf-ocr'] || ''));
    res.json(await withUpload(req, bodyBytes, ({ bytes, file }) => service.createDocument({ fileName, bytes, file, user: req.user, location, convertPdf, pdfOcr })));
  }));
  app.get('/api/docs/:id', auth, wrap(async (req, res) => res.json(await service.getDocument(req.params.id, req.user))));
  app.delete('/api/docs/:id', auth, wrap(async (req, res) => res.json({ ok: await service.deleteDocument(req.params.id, req.user) })));
  // 문서 이름(제목) 바꾸기 { title } → 문서 요약
  app.patch('/api/docs/:id', auth, wrap(async (req, res) => res.json(await service.renameDocument(req.params.id, req.body?.title, req.user))));
  app.get('/api/docs/:id/file', auth, wrap(async (req, res) => {
    const kind = req.query.kind || 'working';
    // 한글로 저장 단추 하나(V4 §3): 문서 설정 exportKind 대로 — final = 최종본 + 메모(최종본을 못 만들면 변경 추적 포함으로 바꿔 내고
    // X-Export-Fallback: tracked), tracked = 변경 추적 + 메모. 메모 = 문서의 메모 전부 + 승인 방식이면 진행 중 변경 요청의 검토 메모(V3 §3.7).
    // 파일 이름 <제목>.hwpx, 머리글 X-Export-Kind = 실제로 낸 것(final|tracked)
    if (kind === 'export' && routeCtx.collab?.crs) {
      const meta = service._meta(req.params.id);
      const s = service._settings(meta);
      const reviews = s.editMode === 'review';
      let out; let fallback = null; let made = s.exportKind;
      if (s.exportKind === 'final') {
        try { out = await routeCtx.collab.crs.exportWithReviews(req.params.id, 'final', { reviews, strict: true }); } catch (e) {
          if (!(e instanceof ServiceError) || e.code !== 'CANNOT_FLATTEN') throw e;
          out = await routeCtx.collab.crs.exportWithReviews(req.params.id, 'tracked', { reviews }); fallback = 'tracked'; made = 'tracked';
        }
      } else out = await routeCtx.collab.crs.exportWithReviews(req.params.id, 'tracked', { reviews });
      res.setHeader('Content-Type', 'application/vnd.hancom.hwpx');
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`${out.title || meta.title || 'document'}.hwpx`)}`);
      res.setHeader('X-Doc-Version', String(out.version));
      res.setHeader('X-Review-Memos', String(out.memos));
      res.setHeader('X-Export-Kind', made);
      if (fallback) res.setHeader('X-Export-Fallback', fallback);
      return res.send(Buffer.from(out.bytes));
    }
    // 한글로 저장(V3 §3.7): tracked|final + reviews=1 → 진행 중인 변경 요청 덩어리마다 검토 메모를 더한 사본(원본·버전은 그대로)
    if (req.query.reviews === '1' && (kind === 'tracked' || kind === 'final') && routeCtx.collab?.crs) {
      const out = await routeCtx.collab.crs.exportWithReviews(req.params.id, kind);
      res.setHeader('Content-Type', 'application/vnd.hancom.hwpx');
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(out.fileName)}`);
      res.setHeader('X-Doc-Version', String(out.version));
      res.setHeader('X-Review-Memos', String(out.memos));
      return res.send(Buffer.from(out.bytes));
    }
    // working(final 도 같음): 사본과 버전을 같은 커밋 상태에서 함께 뽑는다(X-Doc-Version 이 바이트와 어긋나지 않게)
    let bytes; let version = null; let tag = null;
    // 편집기가 여는 작업본(kind=working)에는 ETag(기록 번호 + 바이트의 내용 지문)를 주고, 브라우저가 가진 것이 그대로면 보내지 않고 304 로 답한다
    // (2026-11-24: 같은 문서를 다시 열 때마다 수 MB 를 다시 받았다). 서버가 그 기록의 작업본을 기억하고 있으면 사본을 만들지도 문서 큐를 기다리지도
    // 않는다. ETag 는 **내용**으로 정한다 — 같은 id·같은 기록 번호가 다른 내용일 수 있어도(PC 폴더 문서를 지우고 같은 자리에 다시 만든 경우) 옛 사본에
    // 304 를 주지 않는다. 옛 화면(no-store)은 If-None-Match 를 보내지 않는다
    const workingTag = (v, t) => `W/"w${v}-${t}"`;
    const workingHead = (v, t) => { if (t) res.setHeader('ETag', workingTag(v, t)); res.setHeader('Cache-Control', 'private, no-cache'); res.setHeader('X-Doc-Version', String(v)); };
    if (kind === 'working' && req.headers['if-none-match'] && typeof service.workingTag === 'function') {
      const known = service.workingTag(req.params.id);
      if (known && etagMatches(req, workingTag(known.version, known.tag))) { workingHead(known.version, known.tag); return res.status(304).end(); }
    }
    if (kind === 'tracked') bytes = service.trackedCopy(req.params.id);
    else if (kind === 'version') bytes = service.versionCopy(req.params.id, req.query.n);
    else ({ bytes, version, tag = null } = await service.workingSnapshot(req.params.id));
    const meta = typeof store.peekMeta === 'function' ? store.peekMeta(req.params.id) : store.readMeta(req.params.id);   // 제목·버전만 본다
    // 기록(kind=version&n=기록 번호) 내려받기 이름은 웹과 같은 꼴(V3 §9.7): 그 기록이 사람용 버전이면 '_v3', 아니면 '_10-23_0116' —
    // 기록 번호(내부 판)를 'v' 로 이름에 쓰지 않는다
    const versionTag = () => {
      const m = service._meta(req.params.id); const n = Number(req.query.n);
      const ms = (m.milestones || []).find((x) => x.n === n);
      if (ms) return `_v${ms.v}`;
      const at = (m.versions || []).find((x) => x.n === n)?.at;
      return `_${(at ? fmtTime(at).replace(' ', '_').replace(':', '') : '') || '기록'}`;
    };
    res.setHeader('Content-Type', 'application/vnd.hancom.hwpx');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent((meta?.title || 'document') + (kind === 'tracked' ? '_변경추적' : kind === 'version' ? versionTag() : kind === 'final' ? '_최종' : '_최종본') + '.hwpx')}`);
    res.setHeader('X-Doc-Version', String(version ?? meta?.version ?? 0));
    if (kind === 'working' && version != null) {
      workingHead(version, tag);
      if (tag && etagMatches(req, workingTag(version, tag))) return res.status(304).end();   // 방금 뽑은 것이 브라우저가 가진 것과 같다
    }
    res.send(Buffer.from(bytes));
  }));
  // 문단 목록: 기록마다 한 번만 만든 본문(service.paragraphsPayload)을 압축본으로 보낸다. ETag = 기록 번호 + 보기 + 본문의 내용 지문 —
  // 브라우저가 가진 것이 그대로면 보내지 않고 304(서버가 그 기록의 본문을 기억하고 있으면 만들지도 문서 큐를 기다리지도 않는다).
  // X-Doc-Version = 이 목록의 기록 번호(같은 문서 큐에서 읽은 값)
  app.get('/api/docs/:id/paragraphs', auth, wrap(async (req, res) => {
    const opts = { view: req.query.view || 'final', nested: req.query.nested !== '0' };
    if (typeof service.paragraphsPayload !== 'function') return res.json(await service.paragraphs(req.params.id, opts));
    const tagged = /^[a-z]{1,16}$/.test(String(opts.view));   // 머리글에 그대로 실어도 되는 보기 이름일 때만 ETag
    const tagOf = (v, t) => (tagged && t ? `W/"p${v}-${opts.view}-${opts.nested ? 1 : 0}-${t}"` : null);
    const head = (v, etag) => { res.setHeader('Cache-Control', 'private, no-cache'); res.setHeader('X-Doc-Version', String(v)); res.vary('Accept-Encoding'); if (etag) res.setHeader('ETag', etag); };
    if (tagged && req.headers['if-none-match'] && typeof service.paragraphsTag === 'function') {
      const known = service.paragraphsTag(req.params.id, opts);
      const etag = known ? tagOf(known.version, known.tag) : null;
      if (etag && etagMatches(req, etag)) { head(known.version, etag); return res.status(304).end(); }
    }
    const { version, item } = await service.paragraphsPayload(req.params.id, opts);
    const etag = tagOf(version, item.tag);
    head(version, etag);
    if (etag && etagMatches(req, etag)) return res.status(304).end();   // 방금 만든 본문이 브라우저가 가진 것과 같다
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    let body = item.buf;
    const enc = body.length >= 1024 ? acceptedEncoding(req) : null;
    if (enc) { try { body = await service.payloadEncoded(item, enc); res.setHeader('Content-Encoding', enc); } catch { body = item.buf; } }
    res.send(body);
  }));
  app.get('/api/docs/:id/tables', auth, wrap(async (req, res) => res.json(await service.tables(req.params.id))));
  app.get('/api/docs/:id/search', auth, wrap(async (req, res) => res.json(await service.search(req.params.id, req.query.q))));
  app.get('/api/docs/:id/history', auth, wrap(async (req, res) => res.json(await service.history(req.params.id))));
  // [버전 저장](V3 §9.4): 지금 기록에 사람용 버전 하나 { note? } → { milestone } / 409 NO_CHANGES — 로그인한 사람 누구나(글을 바꾸지 않음)
  app.post('/api/docs/:id/milestones', auth, wrap(async (req, res) => res.json(await service.saveMilestone(req.params.id, req.body || {}, req.user))));
  app.put('/api/docs/:id/upload', auth, raw, wrap(async (req, res) => res.json(await service.uploadEdited(req.params.id, bodyBytes(req), { baseVersion: req.query.base, user: req.user, live: req.query.live === '1' }))));
  app.post('/api/docs/:id/versions/:n/restore', auth, wrap(async (req, res) => res.json(await service.restoreVersion(req.params.id, Number(req.params.n), req.user))));

  // ── 첨부 ──
  app.get('/api/docs/:id/attachments', auth, wrap(async (req, res) => res.json(await service.listAttachments(req.params.id))));
  app.post('/api/docs/:id/attachments', auth, rawAttachment, wrap(async (req, res) => {
    const name = safeDecode(req.headers['x-file-name'] || 'file', 'file');
    res.json(await withUpload(req, bodyBytes, ({ bytes, file }) => service.addAttachment(req.params.id, { name, bytes, file }, req.user)));
  }));
  app.get('/api/docs/:id/attachments/:aid', auth, wrap(async (req, res) => {
    // MCP v3 실험(2026-11-20 — docs/MCP_REDESIGN_2026-11-16.md §21): 'template' = 이 문서의 스타일·쪽 설정만 가진 빈 서식, 'document' = 이 문서 사본(최종본).
    // 개인 브리지의 download_attachment_file 이 그대로 받는다(첨부 aid 는 a1·a2… 이라 겹치지 않는다). 읽기 권한은 위 /api/docs/:id 문이 본다
    if (req.params.aid === 'template' || req.params.aid === 'document') {
      const f = await service.documentFile(req.params.id, req.params.aid);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      return res.send(f.bytes);
    }
    const { entry, file } = service.attachmentPath(req.params.id, req.params.aid);
    const inline = entry.kind === 'image' || entry.kind === 'pdf';
    res.setHeader('Content-Type', inline ? entry.mime : 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(entry.name)}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    // [2026-12-11] 파일에서 흘려 보낸다(2GB 첨부를 메모리에 올리지 않는다 — server/upload-limits.js streamFile)
    await streamFile(res, file, { onError: () => res.status(404).json({ error: 'NO_FILE', message: '첨부 파일이 없습니다' }) });
  }));
  // 개인 브리지의 로컬 파일 도구(upload_result_file)가 내 PC 작업 폴더의 결과 파일을 요청 결과 첨부로 올린다.
  // 요청자·현재 시도(?attempt=)·선점 세션(X-Hwpx-Agent-Session — 브리지의 MCP 호출과 같은 값) 검사는 MCP save_result_file 과 같다. 같은 시도·같은 내용은 한 번만
  app.post('/api/docs/:id/requests/:rid/files', auth, rawAttachment, wrap(async (req, res) => {
    const rawSession = String(req.headers['x-hwpx-agent-session'] ?? '').trim();
    if (rawSession && !/^[A-Za-z0-9_-]{1,64}$/.test(rawSession)) return res.status(400).json({ error: 'BAD_SESSION', message: '에이전트 세션 id 가 올바르지 않습니다' });
    const attempt = Number(req.query.attempt);
    const user = { ...req.user, ...(rawSession ? { agentSession: rawSession } : {}), ...(Number.isInteger(attempt) && attempt > 0 ? { agentAttempt: attempt } : {}) };
    const name = safeDecode(String(req.headers['x-file-name'] || ''), '') || '결과 파일';
    res.json(await withUpload(req, bodyBytes, ({ bytes, file, sha256 }) => {
      const sourceFileId = `local:${sha256 || crypto.createHash('sha256').update(bytes).digest('hex')}`;
      return service.addRequestFile(req.params.id, { rid: Number(req.params.rid), sourceFileId, name, bytes, file }, user, cleanName(req.query.agent) || 'AI');
    }));
  }));
  app.get('/api/docs/:id/attachments/:aid/text', auth, wrap(async (req, res) => res.json(await service.attachmentText(req.params.id, req.params.aid, Number(req.query.max) || 20000))));
  app.delete('/api/docs/:id/attachments/:aid', auth, wrap(async (req, res) => res.json({ ok: await service.deleteAttachment(req.params.id, req.params.aid, req.user) })));

  // ── 메모 ──
  app.get('/api/docs/:id/memos', auth, wrap(async (req, res) => res.json(await service.memos(req.params.id, req.user))));
  app.post('/api/docs/:id/memos', auth, wrap(async (req, res) => res.json(await service.addMemo(req.params.id, req.body || {}, req.user))));
  app.patch('/api/docs/:id/memos/:memoId', auth, wrap(async (req, res) => res.json(await service.patchMemo(req.params.id, req.params.memoId, req.body?.text, req.user))));
  app.delete('/api/docs/:id/memos/:memoId', auth, wrap(async (req, res) => res.json({ ok: await service.deleteMemo(req.params.id, req.params.memoId, req.user) })));

  // ── 제안 ──
  app.get('/api/docs/:id/proposals', auth, wrap(async (req, res) => res.json(await service.listProposals(req.params.id, req.query.status))));
  app.post('/api/docs/:id/proposals', auth, wrap(async (req, res) => {
    const b = req.body || {};
    // 그림 제안은 그림 출처(첨부 aid·imageBase64·chart)를 먼저 첨부로 만든다(service.proposeFigure)
    if (b.type === 'figure') return res.json(await service.proposeFigure(req.params.id, { ...b, ...(b.figure || {}) }, req.user));
    res.json(await service.propose(req.params.id, b, req.user));
  }));
  app.patch('/api/docs/:id/proposals/:pid', auth, wrap(async (req, res) => res.json(await service.patchProposal(req.params.id, req.params.pid, req.body || {}, req.user))));
  app.post('/api/docs/:id/proposals/:pid/apply', auth, wrap(async (req, res) => res.json(await service.applyProposal(req.params.id, req.params.pid, req.user))));
  app.post('/api/docs/:id/proposals/:pid/reject', auth, wrap(async (req, res) => res.json(await service.rejectProposal(req.params.id, req.params.pid, req.user))));
  // [hwpx-cowork] 2026-12-10 서식 묶음 검토 — 반영 앞·뒤 쪽 그림(server/format-bundle.js bundlePreview)
  app.get('/api/docs/:id/proposals/:pid/bundle-preview', auth, wrap(async (req, res) => res.json(await service.bundlePreview(req.params.id, req.params.pid, { side: req.query.side || 'after', page: req.query.page ?? null }, req.user))));
  app.post('/api/docs/:id/proposals/:pid/undo', auth, wrap(async (req, res) => res.json(await service.undoProposal(req.params.id, req.params.pid, req.user))));
  app.post('/api/docs/:id/proposals/:pid/reopen', auth, wrap(async (req, res) => res.json(await service.reopenProposal(req.params.id, req.params.pid, req.user))));
  // [hwpx-cowork] 2026-12-16 대상을 잃은 대기 제안을 문단 변화 이력의 자리에 새 문단으로(server/collab-safety.js _reinsertCore — 사람이 누를 때만)
  app.post('/api/docs/:id/proposals/:pid/reinsert', auth, wrap(async (req, res) => res.json(await service.reinsertProposal(req.params.id, req.params.pid, req.user))));

  // ── 변경 추적 ──
  app.get('/api/docs/:id/changes', auth, wrap(async (req, res) => res.json(await service.changes(req.params.id))));
  app.post('/api/docs/:id/changes/accept-all', auth, wrap(async (req, res) => res.json({ accepted: await service.acceptAll(req.params.id, req.user) })));
  // [hwpx-cowork] 2026-12-03 변경 내용 모두 거절(한/글 2022 검토 > 문서에서 변경 내용 모두 취소 — 편집기 상단 '검토' 메뉴)
  app.post('/api/docs/:id/changes/reject-all', auth, wrap(async (req, res) => res.json({ rejected: await service.rejectAll(req.params.id, req.user) })));
  // 묶음(교체·개체 짝)을 한 번에: { ids: number[], mode: 'accept'|'reject' } → { ok, done, gone } — 번호 다시 매김을 서버가 따라간다
  app.post('/api/docs/:id/changes/resolve', auth, wrap(async (req, res) => res.json(await service.resolveChangeList(req.params.id, req.body?.ids, req.body?.mode, req.user))));
  app.post('/api/docs/:id/changes/:cid/accept', auth, wrap(async (req, res) => res.json({ ok: await service.resolveChange(req.params.id, Number(req.params.cid), 'accept', req.user) })));
  app.post('/api/docs/:id/changes/:cid/reject', auth, wrap(async (req, res) => res.json({ ok: await service.resolveChange(req.params.id, Number(req.params.cid), 'reject', req.user) })));

  // ── AI 작업(요청) / 잠금 ──
  app.get('/api/docs/:id/requests', auth, wrap(async (req, res) => res.json(await service.listRequests(req.params.id, { status: req.query.status }, req.user))));
  // [hwpx-cowork] 2026-12-22 AI 가 비워 둔 채울 곳(카드의 '채울 곳 n' — server/fill-places-service.js)
  app.get('/api/docs/:id/fill-places', auth, wrap(async (req, res) => res.set('Cache-Control', 'no-store').json(await service.fillPlaces(req.params.id))));
  app.post('/api/docs/:id/requests', auth, wrap(async (req, res) => res.json(await service.createRequest(req.params.id, req.body || {}, req.user))));
  app.get('/api/docs/:id/requests/:rid', auth, wrap(async (req, res) => res.json(await service.getRequestView(req.params.id, req.params.rid, req.user))));
  app.get('/api/docs/:id/requests/:rid/workspace-file', auth, wrap(async (req, res) => {
    const kind = req.query.kind || 'hwpx';
    const bytes = await service.editWorkspaceFile(req.params.id, req.params.rid, { kind, attempt: req.query.attempt, revision: req.query.revision }, req.user);
    res.set('Cache-Control', 'no-store').type(kind === 'markdown' ? 'text/markdown; charset=utf-8' : 'application/vnd.hancom.hwpx');
    res.set('Content-Disposition', `attachment; filename="request-${Number(req.params.rid)}-draft.${kind === 'markdown' ? 'md' : 'hwpx'}"`).send(bytes);
  }));
  // AI 작업 진행 기록(server/activity.js — AI 가 부른 도구를 한 줄씩. 새 줄은 WebSocket { type:'activity' } 로 온다)
  app.get('/api/docs/:id/requests/:rid/activity', auth, wrap(async (req, res) => res.json(service.requestActivity(req.params.id, req.params.rid, req.user))));
  // MCP v3 의 요청 내용(task 응답과 같다 — server/mcp2/service.js agentBrief): 실행기가 모델의 첫 입력에 실어 task 호출 한 번을 아낀다.
  // MCP 는 v3 하나다(2026-12-03) — 머리글 X-Hwpx-Mcp 는 보지 않는다(옛 실행기가 2 를 보내도 v3 꼴)
  const runnerSession = (req) => (/^[A-Za-z0-9_-]{1,64}$/.test(String(req.headers['x-hwpx-agent-session'] || '')) ? String(req.headers['x-hwpx-agent-session']) : null);
  app.get('/api/docs/:id/requests/:rid/brief', auth, wrap(async (req, res) => {
    service.assertDocRead(req.params.id, req.user);
    res.set('Cache-Control', 'no-store').json(await service.agentBrief(req.params.id, Number(req.params.rid), req.user, { session: runnerSession(req), surface: 'v3' }));
  }));
  // 요청의 선점 상태만(문서를 읽지 않는다 — server/mcp2/service.js agentClaimState): 실행기(server/worker.js)와 실행기 도구 연결(server/codex-mcp.js)이 본다
  app.get('/api/docs/:id/requests/:rid/claim', auth, wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store').json(service.agentClaimState(req.params.id, Number(req.params.rid), req.user, runnerSession(req)));
  }));
  // ── 실행기 제어 REST(2026-12-03 — MCP 를 v3 하나로 하며 예전 연결의 claim_next_request·start_request·complete_request·fail_request 를 대신한다).
  //    실행기(server/worker.js)만 쓴다 — 모델에게 주는 도구가 아니다. 선점은 실행기 세션(X-Hwpx-Agent-Session, 꼭 있어야 한다)으로 잡고,
  //    모델이 같은 세션으로 붙은 MCP v3 연결(task·read·edit·finish)이 그 선점을 쓴다. 응답은 모두 선점 상태(agentClaimState 꼴)
  //    작업 기록(server/activity.js)에는 예전 도구 이름의 줄(요청을 맡음·완료·실패로 기록)을 남긴다 — 예전 MCP 맡기·끝내기가 남기던 것과 같다(늘리기는 noteActivity 가 거른다)
  const runnerNote = (docId, rid, session, user, tool, extra = null) => { try { service.noteActivity(docId, { rid, session, user, tool, args: { request_id: rid, ...(extra || {}) } }); } catch { /* 기록 실패는 맡기·끝내기에 영향 없음 */ } };
  const runnerArgs = (req) => {
    const session = runnerSession(req);
    if (!session) throw new ServiceError('SESSION_REQUIRED', '실행기 세션 머리글(X-Hwpx-Agent-Session)이 필요합니다', 400);
    const b = req.body || {};
    const agent = cleanName(b.agent ?? req.query?.agent) || 'AI';
    const attempt = b.attempt == null ? null : Number(b.attempt);
    if (attempt != null && !(Number.isSafeInteger(attempt) && attempt >= 1)) throw new ServiceError('INVALID', 'attempt 는 1 이상의 정수입니다', 400);
    const runKind = typeof b.run_kind === 'string' && b.run_kind.trim() ? b.run_kind.trim().slice(0, 30) : undefined;
    return { session, agent, attempt, runKind, actor: { ...req.user, agentSession: session, ...(attempt != null ? { agentAttempt: attempt } : {}) } };
  };
  // 가장 오래된 내 대기 요청(또는 선점이 끝난 처리 중 요청) 하나를 맡는다 → { none: true } | 선점 상태. run_kind = 실행 설정이 있는 요청을 맡을 실행기 종류,
  // tutorial_only = 튜토리얼 요청만(관리자 공유 실행기), doc_id = 그 문서에서만
  app.post('/api/agent/requests/claim', auth, wrap(async (req, res) => {
    const { session, agent, runKind } = runnerArgs(req);
    const b = req.body || {};
    const out = await service.claimNextRequest(req.user, agent, session, typeof b.doc_id === 'string' && b.doc_id ? b.doc_id : undefined, { light: true, runKind, tutorialOnly: b.tutorial_only === true });
    if (!out.none) runnerNote(out.docId, out.rid, session, req.user, 'claim_next_request');
    res.set('Cache-Control', 'no-store').json(out.none ? { none: true } : service.agentClaimState(out.docId, out.rid, req.user, session));
  }));
  // 맡기·맡은 시간 늘리기(같은 세션이 다시 부르면 lease 가 늘어난다). attempt 를 주면 그 시도인지 본다(ATTEMPT_CHANGED)
  app.post('/api/docs/:id/requests/:rid/start', auth, wrap(async (req, res) => {
    const { session, agent, runKind, actor } = runnerArgs(req);
    await service.startRequest(req.params.id, Number(req.params.rid), actor, agent, { session, runKind });
    runnerNote(req.params.id, Number(req.params.rid), session, req.user, 'start_request');
    // [hwpx-cowork] 2026-12-13 사례 e5-cc-fail1: 실행기가 결과 기록 없이 끊긴 실행 뒤 같은 요청을 다시 시작하면(server/worker.js restartAfterCutOff) restart = 까닭 한 줄 →
    // 작업 기록에 '실행기가 결과 없이 끊겨 다시 시작 — …'(글은 server/activity.js 가 기록 종류·수 같은 글자만 남겨 줄인다)
    if (typeof req.body?.restart === 'string' && req.body.restart.trim()) runnerNote(req.params.id, Number(req.params.rid), session, req.user, 'runner_restart', { why: req.body.restart.slice(0, 200) });
    res.set('Cache-Control', 'no-store').json(service.agentClaimState(req.params.id, Number(req.params.rid), req.user, session));
  }));
  // 실행기가 닫기: status 'failed'(+ error) = 실패 기록, 'done' = 완료(모델이 이미 edit(done)·finish 로 닫은 요청에 사용량·모델만 덧붙일 때도 — 같은 완료는 다시 만들지 않는다).
  // usage·model·execution 은 사용량 기록(server/usage-report.js)
  app.post('/api/docs/:id/requests/:rid/finish', auth, wrap(async (req, res) => {
    const { session, agent, actor } = runnerArgs(req);
    const b = req.body || {}; const id = req.params.id; const rid = Number(req.params.rid);
    // 예전 complete_request·fail_request 의 꼴 검사와 같다(사용량 자체는 service 의 validEditUsage 가 본다)
    if (b.model != null && !(typeof b.model === 'string' && b.model.length >= 1 && b.model.length <= 200)) throw new ServiceError('INVALID', 'model 은 1~200자 글입니다', 400);
    if (b.execution != null && !['text-edit', 'tool-agent', 'progressive-edit', 'deterministic'].includes(b.execution)) throw new ServiceError('INVALID', 'execution 값이 올바르지 않습니다', 400);
    if (b.error != null && !(typeof b.error === 'string' && b.error.length <= 4000)) throw new ServiceError('INVALID', 'error 는 4000자 이하 글입니다', 400);
    const extra = { session, ...(b.usage != null ? { usage: b.usage } : {}), ...(b.model != null ? { model: b.model } : {}), ...(b.execution != null ? { execution: b.execution } : {}) };
    // [hwpx-cowork] 2026-12-10 서식 점검이 done 을 되돌린 뒤 모델이 멈춰 실행기가 실패로 닫으려 하면 그 done 요약으로 완료한다(server/format-check-service.js _completeBounced)
    if (b.status === 'failed') { if (!(await service._completeBounced(id, rid, actor, agent, extra))) await service.failRequest(id, rid, { ...extra, error: typeof b.error === 'string' ? b.error : undefined, source: b.error_source }, actor, agent); }
    else if (b.status === 'done') await service.completeRequest(id, rid, { ...extra, summary: typeof b.summary === 'string' ? b.summary : undefined, noChangesReason: typeof b.no_changes_reason === 'string' ? b.no_changes_reason : undefined }, actor, agent);
    else throw new ServiceError('INVALID', "status 는 'done' 또는 'failed' 입니다", 400);
    runnerNote(id, rid, session, req.user, b.status === 'failed' ? 'fail_request' : 'complete_request');
    res.set('Cache-Control', 'no-store').json(service.agentClaimState(id, rid, req.user, session));
  }));
  app.patch('/api/docs/:id/requests/:rid', auth, wrap(async (req, res) => res.json(await service.patchRequest(req.params.id, req.params.rid, req.body || {}, req.user))));
  app.post('/api/docs/:id/requests/:rid/cancel', auth, wrap(async (req, res) => res.json(await service.cancelRequest(req.params.id, req.params.rid, req.user))));
  app.post('/api/docs/:id/requests/:rid/question-usage', auth, wrap(async (req, res) => res.json(await service.questionUsage(req.params.id, req.params.rid, req.body || {}, req.user))));
  app.post('/api/docs/:id/requests/:rid/answer', auth, wrap(async (req, res) => res.json(await service.retryRequest(req.params.id, req.params.rid, req.user, req.body || {}, { detach: req.body?.detach === true }))));
  app.post('/api/docs/:id/requests/:rid/retry', auth, wrap(async (req, res) => res.json(await service.retryRequest(req.params.id, req.params.rid, req.user, null, { detach: req.body?.detach === true }))));
  app.post('/api/docs/:id/requests/:rid/recover', auth, wrap(async (req, res) => res.json(await service.recoverRequest(req.params.id, req.params.rid, req.user))));
  app.post('/api/docs/:id/requests/:rid/final-review', auth, wrap(async (req, res) => res.json(await service.requestFinalReview(req.params.id, req.params.rid, req.body?.after, req.user))));
  // AI 작업 하나를 한 번에 정하기(V3 §9.5): { adopt?, apply?: pid[]|'rest', reject?: pid[]|'rest', cid? } → { request, results, counts, version, milestone }
  app.post('/api/docs/:id/requests/:rid/resolve', auth, wrap(async (req, res) => res.json(await service.resolveRequest(req.params.id, req.params.rid, req.body || {}, req.user))));
  // 요청 하나의 반영 모두 되돌리기(2026-11-30 — [모두 반영]의 짝, server/service.js undoRequest)
  // [hwpx-cowork] 2026-12-10 서식 점검(server/format-check-service.js): 요청 카드의 [점검 보기] 목록 · [한/글 대조](한/글이 있는 서버 PC 만 — 누를 때만 돈다)
  app.get('/api/docs/:id/requests/:rid/check', auth, wrap(async (req, res) => res.set('Cache-Control', 'no-store').json(await service.formatCheckView(req.params.id, { rid: Number(req.params.rid) }, req.user))));
  app.post('/api/docs/:id/requests/:rid/check/hangul', auth, wrap(async (req, res) => res.json(await service.formatCheckHangul(req.params.id, { rid: Number(req.params.rid) }, req.user))));
  app.post('/api/docs/:id/requests/:rid/undo', auth, wrap(async (req, res) => res.json(await service.undoRequest(req.params.id, req.params.rid, req.user))));
  app.post('/api/docs/:id/locks', auth, wrap(async (req, res) => res.json(await service.lock(req.params.id, req.body?.ref, req.user))));
  app.delete('/api/docs/:id/locks', auth, wrap(async (req, res) => res.json({ ok: await service.unlock(req.params.id, req.query.ref, req.user) })));
}
