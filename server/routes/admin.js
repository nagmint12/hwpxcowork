import { createAdminSettings } from '../admin-settings.js';
import { createAdminAccounts } from '../admin-accounts.js';
import { tutorialConfig } from '../tutorial.js';
import { createAdminTutorialAi } from '../admin-tutorial-ai.js';
import { adminSharer } from '../service.js';
import { usageReport } from '../usage-report.js';

/** UI를 숨기는 것과 별개로 모든 관리 경로에 관리자 권한을 검사한다. */
export function installAdminRoutes({ app, config, auth, wrap, restartControl, instanceId = '', adminSettings, adminAccounts, service, personalAi, browserSessions = null, onBrowserSessionChange = null, health = null }) {
  const settings = adminSettings || createAdminSettings({ config, restartControl, instanceId });
  const accounts = adminAccounts || createAdminAccounts({ config, serverAiStatus: service?.serverAiStatus ? () => service.serverAiStatus() : null, knownNames: () => namesInRecords(service), onBrowserSessionChange });
  const admin = (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.user?.role !== 'admin') return res.status(403).json({ error: 'ADMIN_REQUIRED', message: '관리자만 서버 설정을 변경할 수 있습니다.' });
    next();
  };
  app.get('/api/admin/server', auth, admin, wrap(async (req, res) => res.json(settings.snapshot())));
  app.post('/api/admin/stop', auth, admin, wrap(async (req, res) => {
    const ticket = settings.prepareStop(req.body?.revision);
    let finished = false;
    res.once('finish', () => { finished = true; setImmediate(() => ticket.commit()); });
    res.once('close', () => { if (!finished) ticket.cancel(); });
    try { res.status(202).json({ accepted: true, stopId: ticket.stopId }); }
    catch (error) { ticket.cancel(); throw error; }
  }));
  app.patch('/api/admin/server', auth, admin, wrap(async (req, res) => res.json(settings.save(req.body?.settings, req.body?.revision))));
  app.post('/api/admin/restart', auth, admin, wrap(async (req, res) => {
    const ticket = await settings.prepareRestart(req.body?.revision);
    let finished = false;
    const onFinish = () => { finished = true; setImmediate(() => ticket.commit()); };
    const onClose = () => { if (!finished) ticket.cancel?.(); };
    try {
      const response = { ...settings.snapshot(), accepted: true, restartId: ticket.restartId };
      res.once('finish', onFinish);
      res.once('close', onClose);
      res.status(202).json(response);
    } catch (error) {
      res.off('finish', onFinish); res.off('close', onClose);
      ticket.cancel?.(); throw error;
    }
  }));
  // AI 응답 크기 한도(재시작 없이 바로 적용)
  app.get('/api/admin/limits', auth, admin, wrap(async (req, res) => res.json(accounts.limits())));
  app.patch('/api/admin/limits', auth, admin, wrap(async (req, res) => res.json(accounts.saveLimits(req.body?.limits, req.body?.revision))));
  // 사용자 관리(재시작 없이 바로 적용 — 토큰은 만들 때·새로 발급할 때 한 번만 응답에 실린다)
  const name = (req) => String(req.params.name ?? '');
  app.get('/api/admin/users', auth, admin, wrap(async (req, res) => res.json(accounts.users(undefined, req.user.name))));
  app.post('/api/admin/users', auth, admin, wrap(async (req, res) => res.json(accounts.addUser(req.body?.user, req.body?.revision, req.user.name))));
  app.put('/api/admin/server-ai-key', auth, admin, wrap(async (req, res) => res.json(accounts.setServerAiKey(req.body?.useKeyOf ?? null, req.body?.revision, req.user.name))));
  app.patch('/api/admin/users/:name', auth, admin, wrap(async (req, res) => res.json(accounts.updateUser(name(req), req.body?.user, req.body?.revision, req.user.name))));
  app.post('/api/admin/users/:name/token', auth, admin, wrap(async (req, res) => {
    const target = name(req);
    const out = accounts.resetToken(target, req.body?.revision, req.user.name, req.body?.token);
    if (browserSessions) {
      let nextSession = null;
      if (target === req.user.name && req.authKind === 'session' && req.browserSession) {
        const updated = (config.users || []).find((u) => u.name === target);
        nextSession = updated ? browserSessions.reissueForRotatedToken(updated, req.browserSession) : null;
      }
      browserSessions.revokeUser(target, { keepTokenHash: nextSession?.tokenHash || null });
      onBrowserSessionChange?.();
      if (nextSession) {
        out.session = { token: nextSession.token, createdAt: nextSession.createdAt, expiresAt: nextSession.expiresAt, ttlMinutes: nextSession.ttlMinutes };
      }
    }
    res.json(out);
  }));
  app.delete('/api/admin/users/:name', auth, admin, wrap(async (req, res) => {
    const target = name(req);
    const out = accounts.deleteUser(target, req.body?.revision ?? req.query.revision, req.user.name);
    if (browserSessions) { browserSessions.revokeUser(target); onBrowserSessionChange?.(); }
    res.json(out);
  }));
  // [hwpx-cowork] 2026-12-11 성능 캐시 셈(마스터 캐시·서식 들이기 기억·내용 열쇠 기억 — 맞은 수·연 수·한도·바이트). 읽기만, 관리자만
  app.get('/api/admin/perf-cache', auth, admin, wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    await service?.refreshPerf?.();   // [hwpx-cowork] 2026-12-22 문서 작업자의 셈까지
    res.json(typeof service?.perfCacheStats === 'function' ? service.perfCacheStats() : {});
  }));
  // [hwpx-cowork] 2026-12-21 운영 상태(관리자 [상태] 탭 — server/health.js): 힙·이벤트 루프·연결·대기열·PDF·실행기·감독 재시작·디스크·경고. 읽기만, 관리자만.
  // 화면이 10초마다 읽는다 — 같은 순간의 거듭된 조회는 2초 동안 앞의 답을 쓴다(모든 문서 meta 를 훑는다)
  let healthHit = null;
  app.get('/api/admin/health', auth, admin, wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!health) return res.status(404).json({ error: 'NOT_AVAILABLE', message: '이 서버는 운영 상태를 모으지 않습니다' });
    if (!healthHit || Date.now() - healthHit.at > 2000) healthHit = { at: Date.now(), value: await health.snapshot() };
    res.json(healthHit.value);
  }));
  // 기능 설정(바로 적용): 개인 토큰 스스로 발급 켜기·발급 계정 역할·발급 한도 — 2026-11-18
  app.get('/api/admin/features', auth, admin, wrap(async (req, res) => res.json(accounts.features())));
  app.patch('/api/admin/features', auth, admin, wrap(async (req, res) => res.json(accounts.saveFeatures(req.body?.features, req.body?.revision))));
  // 개인 토큰 스스로 발급(로그인 전 — 관리자가 켰을 때만). 토큰은 이 응답에 한 번만 실린다
  app.post('/api/self-token', wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ issued: accounts.issueSelf({ name: req.body?.name }) });
  }));
  // AI 크레딧: 체험에 공유하는 키(tutorial.shareFrom)와 내 키의 API 잔액·이번 달 사용량(조회는 과금 없음)
  app.get('/api/admin/ai-credits', auth, admin, wrap(async (req, res) => res.json(await aiCredits(personalAi || service?.personalAi, config, req.user.name, req.query.refresh === '1'))));
  // AI 사용량: 모든 문서의 요청 기록 토큰 → 예상 API 비용(읽기만 — 화면이 10초마다 다시 읽는다. 같은 순간의 거듭된 조회는 2초 동안 앞의 답을 쓴다)
  let usageHit = null;
  app.get('/api/admin/usage-report', auth, admin, wrap(async (req, res) => {
    // 읽기 전용 meta(service._metaViews — 화면이 10초마다 읽는다. 모든 meta.json 을 그때마다 다시 해석하지 않는다)
    if (!usageHit || Date.now() - usageHit.at > 2000) usageHit = { at: Date.now(), value: usageReport(typeof service?._metaViews === 'function' ? service._metaViews() : service?.store?.list() || []) };
    res.json(usageHit.value);
  }));
  // 튜토리얼 AI: 체험 요청을 처리할 연결(API·로컬 AI·ChatGPT·Codex·Claude Code — 재시작 없이 바로 적용)
  const tutorialAi = createAdminTutorialAi({ config, service });
  app.get('/api/admin/tutorial-ai', auth, admin, wrap(async (req, res) => res.json(tutorialAi.snapshot())));
  app.put('/api/admin/tutorial-ai', auth, admin, wrap(async (req, res) => res.json(tutorialAi.save(req.body?.provider ?? null, req.body?.revision, { examples: req.body?.examples }))));
  return settings;
}

/**
 * 문서·문서함 기록에 남은 사람 이름(지운 사용자 포함) — 개인 문서함 주인·폴더와 문서의 접근 목록·문서를 만든 사람.
 * 개인 토큰 스스로 발급이 이 이름을 다시 주면 그 사람의 개인 문서함과 권한을 이어받으므로 막는다(admin-accounts.js issueSelf)
 */
export function namesInRecords(service) {
  const names = new Set();
  const add = (n) => { if (typeof n === 'string' && n) names.add(n); };
  try {
    for (const m of service?.store?.list() || []) { add(m.createdBy); add(m.spaceOwner); for (const e of m.access?.acl || []) add(e?.name); }
  } catch { /* 문서 목록을 못 읽어도 사용자 목록 검사는 한다 */ }
  try {
    for (const f of service?.library?.data?.folders || []) { add(f.owner); add(f.createdBy); for (const e of f.acl || []) add(e?.name); }
  } catch { /* 문서함 파일이 없거나 망가졌다 */ }
  return names;
}

/**
 * → { accounts: [{ balance, apiCredits, otherCredits, keys }], others: [키 없음·조회 실패·API 아닌 키], checkedAt }
 * 월 할당은 계정 단위라 잔액이 같은 키끼리 한 계정으로 묶는다. otherCredits = 이번 달 쓴 양 − 그 계정의 API 키 사용(API 화면 등)
 */
export async function aiCredits(personal, config, me, refresh = false, { ownOnly = false } = {}) {
  // ownOnly: 내 키만(누구나 — 웹 '내 AI 키'의 /api/me/ai/credits). 아니면 체험 공유 키와 내 키(관리자)
  // [2026-12-14] 체험에 공유하는 키는 관리자 계정의 것만(service._sharedKeyAllowed) — 편집자 키의 잔액·사용량도 여기 싣지 않는다
  const t0 = tutorialConfig(config);
  const t = { ...t0, shareFrom: ownOnly ? [] : t0.shareFrom.filter((n) => adminSharer(config, n)) };
  const status = (owner) => { try { return personal?.status({ name: owner }) || { configured: false }; } catch { return { configured: false }; } };
  const owners = [...new Set([...t.shareFrom, me].filter(Boolean))];
  const sharing = t.on ? t.shareFrom.find((owner) => status(owner).configured && status(owner).active) || null : null;
  const keys = await Promise.all(owners.map(async (owner) => {
    const st = status(owner);
    const key = { owner, me: owner === me, shared: t.shareFrom.includes(owner), sharing: owner === sharing, configured: !!st.configured, keyHint: st.keyHint || null, gateway: st.gateway || null, model: st.model || null };
    if (!st.configured) return key;
    try { return { ...key, ...(await personal.credits(owner, { refresh })) }; }
    catch (e) { return { ...key, error: e.message }; }
  }));
  const accounts = [];
  for (const k of keys) {
    if (!k.balance) continue;
    const sig = JSON.stringify(k.balance);
    let a = accounts.find((x) => x.sig === sig);
    if (!a) {
      const api = Math.round(k.usage.account.credits * 100) / 100;
      accounts.push(a = { sig, balance: k.balance, from: k.usage.from, to: k.usage.to, apiCredits: api, otherCredits: Math.max(0, Math.round((k.balance.monthly.used - api) * 100) / 100), keys: [] });
    }
    a.keys.push({ owner: k.owner, keyHint: k.keyHint, model: k.model, me: k.me, shared: k.shared, sharing: k.sharing, usage: { calls: k.usage.key.calls, credits: k.usage.key.credits, days: k.usage.days }, checkedAt: k.checkedAt });
  }
  return { accounts: accounts.map(({ sig, ...a }) => a), others: keys.filter((k) => !k.balance).map(({ owner, me, shared, sharing, configured, keyHint, gateway, error }) => ({ owner, me, shared, sharing, configured, keyHint, gateway, error: error || null })), checkedAt: new Date().toISOString() };
}
