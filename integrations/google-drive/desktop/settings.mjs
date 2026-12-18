import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';

// The packaged app reads an external, per-user file. No credential is a build input.
export function loadDesktopSettings(file, environment = process.env, { readFile = true } = {}) {
  const local = readFile && fs.existsSync(file) ? parseEnv(fs.readFileSync(file, 'utf8')) : {};
  const env = { ...local, ...environment };
  let clientId = env.GOOGLE_DESKTOP_CLIENT_ID;
  let secret = env.GOOGLE_DESKTOP_CLIENT_SECRET;
  if (env.GOOGLE_DESKTOP_CREDENTIALS_FILE) {
    const filename = path.resolve(path.dirname(file), env.GOOGLE_DESKTOP_CREDENTIALS_FILE);
    let installed;
    try { installed = JSON.parse(fs.readFileSync(filename, 'utf8')).installed; }
    catch { throw Error('Desktop OAuth JSON 파일의 경로와 형식을 확인해 주세요.'); }
    if (!installed?.client_id || (clientId && installed.client_id !== clientId)) {
      throw Error('선택한 JSON의 Desktop OAuth 클라이언트 ID가 설정과 다릅니다.');
    }
    clientId ||= installed.client_id;
    secret ||= installed.client_secret;
  }
  const projectNumber = env.GOOGLE_CLOUD_PROJECT_NUMBER;
  const pickerKey = env.GOOGLE_DESKTOP_PICKER_API_KEY || env.GOOGLE_PICKER_API_KEY;
  if (!/^\d+$/.test(projectNumber) || !/^[\w-]+\.apps\.googleusercontent\.com$/.test(clientId || '') ||
      !clientId.startsWith(projectNumber + '-') || !secret || !/^AIza[\w-]{35}$/.test(pickerKey || '')) {
    throw Error('Desktop 클라이언트 ID·보안 비밀번호·프로젝트 번호·Picker 키를 설정해 주세요. 설정 파일: ' + file);
  }
  return { clientId, secret, projectNumber, pickerKey };
}

// Windows 설치 묶음에만 들어가는 기본 열쇠(2026-11-24 사용자 결정 — scripts/stage-desktop-drive.mjs bundleDesktopDriveKeys).
// 설치형(Desktop) 클라이언트의 비밀값은 Google 이 기밀로 보지 않는다(PKCE + 127.0.0.1 응답). 이 파일은 payload 의
// integrations/ 아래에 있어 서버가 HTTP 로 내보내지 않는다(서버는 web/·studio/ 만 내보낸다).
export const BUNDLED_SETTINGS = 'bundled-settings.json';

// 고르는 차례: HWPX_GOOGLE_DRIVE_ENV → 설정 폴더의 경로 파일(npm run google-drive:desktop-configure)
//   → 설정 폴더의 .env.local → 앱에 넣어 배포한 기본 열쇠. 사용자가 둔 설정이 늘 앞선다.
export function resolveDesktopSettings({ folder, moduleDir, environment = process.env }) {
  if (environment.HWPX_GOOGLE_DRIVE_ENV) return loadDesktopSettings(environment.HWPX_GOOGLE_DRIVE_ENV, environment);
  const location = path.join(folder, 'google-drive-location.json');
  if (fs.existsSync(location)) {
    const { envFile, credentialsFile } = JSON.parse(fs.readFileSync(location, 'utf8'));
    if (!path.isAbsolute(envFile)) throw Error('데스크톱 Google Drive 설정 경로를 확인하세요.');
    return loadDesktopSettings(envFile, { ...(credentialsFile ? { GOOGLE_DESKTOP_CREDENTIALS_FILE: credentialsFile } : {}), ...environment });
  }
  const local = path.join(folder, '.env.local');
  const bundled = path.join(moduleDir, BUNDLED_SETTINGS);
  if (!fs.existsSync(local) && fs.existsSync(bundled)) {
    let keys;
    try { keys = JSON.parse(fs.readFileSync(bundled, 'utf8')); }
    catch { throw Error('앱에 들어 있는 Google Drive 설정을 읽지 못했습니다. 앱을 다시 설치해 주세요.'); }
    const pick = name => typeof keys?.[name] === 'string' ? keys[name] : '';
    // 파일 경로 항목은 받지 않는다 — 들어 있는 값 넷만 쓴다.
    return loadDesktopSettings(bundled, {
      GOOGLE_DESKTOP_CLIENT_ID: pick('GOOGLE_DESKTOP_CLIENT_ID'), GOOGLE_DESKTOP_CLIENT_SECRET: pick('GOOGLE_DESKTOP_CLIENT_SECRET'),
      GOOGLE_CLOUD_PROJECT_NUMBER: pick('GOOGLE_CLOUD_PROJECT_NUMBER'), GOOGLE_DESKTOP_PICKER_API_KEY: pick('GOOGLE_DESKTOP_PICKER_API_KEY'),
    }, { readFile: false });
  }
  return loadDesktopSettings(local);
}
