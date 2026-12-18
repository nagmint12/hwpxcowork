import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { buildStudioEmbed } from '../office-tabs/build-studio-embed.mjs';
import { BUNDLED_SETTINGS, loadDesktopSettings } from '../integrations/google-drive/desktop/settings.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
export const driveWebFiles = ['drive.js','drive-providers.js','drive.css','google-drive.html','google-drive.css',
  'google-drive-editor.js','google-drive-api.js','google-picker.js'];

export async function stageDesktopDrive(payload) {
  const modules = 'integrations/google-drive/desktop';
  fs.mkdirSync(path.join(payload,modules), {recursive:true});
  const stale = path.join(payload, modules, BUNDLED_SETTINGS);
  if (fs.existsSync(stale)) fs.unlinkSync(stale);   // 열쇠는 bundleDesktopDriveKeys(Windows) 만 넣는다
  for (const name of ['electron.mjs','settings.mjs','session.mjs','preload.cjs']) {
    fs.copyFileSync(path.join(root,modules,name),path.join(payload,modules,name));
  }
  for (const name of driveWebFiles) fs.copyFileSync(path.join(root,'web',name),path.join(payload,'web',name));
  // Cached base packages can contain a published browser key. Only native settings are used here.
  for (const name of fs.readdirSync(path.join(payload, 'web'))) {
    if (/^google-drive-config\.json(?:\.|$)/i.test(name)) fs.unlinkSync(path.join(payload, 'web', name));
  }
  const studio = path.join(payload, 'studio/dist');
  if (!fs.existsSync(path.join(studio, 'cowork-embed.html'))) await buildStudioEmbed(studio);
}

// Windows 앱에만 Google Drive 기본 열쇠를 넣는다(2026-11-24 사용자 결정 — Mac 묶음은 부르지 않는다).
// 원본은 이 소스 폴더의 .env.local(+ googledrive/client_secret_*.json) — 소스 트리·공개 저장소에는 생기지 않고
// 묶음 payload 의 integrations/google-drive/desktop/bundled-settings.json 에만 쓴다. 값은 기록·로그에 남기지 않는다.
export function bundleDesktopDriveKeys(payload, { envFile = path.join(root, '.env.local') } = {}) {
  if (!fs.existsSync(envFile)) return { bundled: false, reason: '.env.local 없음' };
  const env = parseEnv(fs.readFileSync(envFile, 'utf8'));
  const extra = {};
  if (!env.GOOGLE_DESKTOP_CLIENT_SECRET && !env.GOOGLE_DESKTOP_CREDENTIALS_FILE) {
    const directory = path.join(path.dirname(envFile), 'googledrive');
    const matches = (fs.existsSync(directory) ? fs.readdirSync(directory) : [])
      .filter(name => /^client_secret_.*\.json$/i.test(name)).map(name => path.join(directory, name))
      .filter(file => { try { const i = JSON.parse(fs.readFileSync(file, 'utf8')).installed; return i?.client_id === env.GOOGLE_DESKTOP_CLIENT_ID && i?.client_secret; } catch { return false; } });
    if (matches.length > 1) throw Error('Desktop OAuth JSON 이 여럿입니다. .env.local 의 GOOGLE_DESKTOP_CREDENTIALS_FILE 로 하나를 정해 주세요.');
    if (matches.length === 1) extra.GOOGLE_DESKTOP_CREDENTIALS_FILE = matches[0];
  }
  const settings = loadDesktopSettings(envFile, extra);   // 형식이 틀리면 여기서 멈춘다
  const target = path.join(payload, 'integrations/google-drive/desktop', BUNDLED_SETTINGS);
  fs.writeFileSync(target, JSON.stringify({
    GOOGLE_DESKTOP_CLIENT_ID: settings.clientId, GOOGLE_DESKTOP_CLIENT_SECRET: settings.secret,
    GOOGLE_CLOUD_PROJECT_NUMBER: settings.projectNumber, GOOGLE_DESKTOP_PICKER_API_KEY: settings.pickerKey,
  }, null, 2) + '\n');
  return { bundled: true, projectNumber: settings.projectNumber };
}
