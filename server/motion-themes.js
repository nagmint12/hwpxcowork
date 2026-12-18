import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './store.js';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ServiceError } from './service.js';
import { validManifest, STRENGTHS, THEME_ORDER, DEFAULT_THEME, normalizeOptions, validOptions, themeId, savedOptions, legacyEffects } from '../web/motion-themes/contract.js';

const stock = fileURLToPath(new URL('../web/motion-themes/', import.meta.url));
const invalid = message => new ServiceError('INVALID_MOTION', message, 400);
const rankOf = id => {
  const i = THEME_ORDER.indexOf(id);
  return i >= 0 ? i : 999;
};

export function discoverThemes(dir = stock) {
  const list = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || themeId(entry.name) !== entry.name) continue;
    try {
      const folder = path.join(dir, entry.name);
      const m = JSON.parse(fs.readFileSync(path.join(folder, 'theme.json'), 'utf8'));
      if (validManifest(m, entry.name) && [m.css, m.module, m.preview].every(n => fs.lstatSync(path.join(folder, n)).isFile())) list.push(m);
    } catch { /* 불완전한 테마는 설치 목록에 올리지 않는다. */ }
  }
  return list.sort((a, b) => rankOf(a.id) - rankOf(b.id) || a.id.localeCompare(b.id));
}
export function motionPolicy(raw, themes, strict = false) {
  const ids = themes.map(t => t.id);
  const list = raw?.allowed ?? ids;
  const allowed = Array.isArray(list) ? list.map(themeId) : list;
  const def = themeId(raw?.defaultTheme) ?? (ids.includes(DEFAULT_THEME) ? DEFAULT_THEME : ids.includes('basic') ? 'basic' : ids[0]);
  if (strict && (!raw || Object.keys(raw).some(k => !['allowed','defaultTheme'].includes(k)) ||
      !Array.isArray(allowed) || !allowed.length || allowed.some(k => !ids.includes(k)) ||
      new Set(list).size !== list.length || !allowed.includes(def) ||
      (raw.defaultTheme != null && !list.includes(raw.defaultTheme)))) throw invalid('허용한 설치 테마 중에서 기본 테마를 고르세요.');
  const usable = ids.filter(id => Array.isArray(allowed) && allowed.includes(id));
  return { allowed: usable, defaultTheme: usable.includes(def) ? def : usable[0] || null };
}
export function installMotionRoutes({ app, auth, wrap, config }) {
  const themes = discoverThemes();
  const policy = () => motionPolicy(config.motionThemes, themes);
  const dir = path.join(config.dataDir, 'motion');
  const file = name => path.join(dir, createHash('sha256').update(name).digest('hex') + '.json');
  const readSaved = name => {
    try { return JSON.parse(fs.readFileSync(file(name), 'utf8')); }
    catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  };
  const view = name => {
    const saved = readSaved(name);
    const p = policy();
    return {
      theme: p.allowed.includes(themeId(saved?.theme)) ? themeId(saved.theme) : p.defaultTheme,
      strength: STRENGTHS.includes(saved?.strength) ? saved.strength : 'full',
      options: savedOptions(saved?.theme ?? (themeId(config.motionThemes?.defaultTheme) === p.defaultTheme ? config.motionThemes.defaultTheme : p.defaultTheme), saved?.options),
      saved: !!saved,
    };
  };
  app.get('/api/motion/themes', wrap(async (_req, res) => {
    const p = policy();
    res.set('Cache-Control', 'no-store').json({ themes: themes.filter(t => p.allowed.includes(t.id)), defaultTheme: p.defaultTheme });
  }));
  app.get('/api/me/motion', auth, wrap(async (req, res) => res.set('Cache-Control','no-store').json(view(req.user.name))));
  app.put('/api/me/motion', auth, wrap(async (req, res) => {
    const { theme: requested, strength, options } = req.body || {};
    const theme = themeId(requested);
    if (!policy().allowed.includes(theme) || !STRENGTHS.includes(strength)) throw invalid('허용된 테마와 모션 강도를 고르세요.');
    if (!validOptions(options)) throw invalid('세부 모션 옵션 형식이 올바르지 않습니다.');
    const nextOptions = normalizeOptions({ ...view(req.user.name).options, ...legacyEffects(requested), ...options });
    fs.mkdirSync(dir, { recursive:true });
    writeFileAtomic(file(req.user.name), JSON.stringify({ theme, strength, options: nextOptions }));
    res.set('Cache-Control','no-store').json(view(req.user.name));
  }));
}
