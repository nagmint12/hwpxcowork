import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseEnv } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadDesktopSettings } from '../integrations/google-drive/desktop/settings.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const appData = process.platform === 'win32' ? process.env.APPDATA :
  process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support') :
  process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');

export async function configureDesktop({ envFile = path.join(root, '.env.local'), folder = path.join(appData, 'HWPX Cowork'), replace = false } = {}) {
  envFile = path.resolve(envFile);
  const settings = parseEnv(await fs.readFile(envFile, 'utf8'));
  const location = { envFile };
  if (!settings.GOOGLE_DESKTOP_CLIENT_SECRET && !settings.GOOGLE_DESKTOP_CREDENTIALS_FILE) {
    const directory = path.join(path.dirname(envFile), 'googledrive');
    let entries;
    try { entries = await fs.readdir(directory); }
    catch (error) { if (error.code !== 'ENOENT') throw error; entries = []; }
    const matches = [];
    for (const name of entries.filter(name => /^client_secret_.*\.json$/i.test(name))) {
      const filename = path.join(directory, name);
      let installed;
      try { installed = JSON.parse(await fs.readFile(filename, 'utf8')).installed; }
      catch { continue; }
      if (installed?.client_id === settings.GOOGLE_DESKTOP_CLIENT_ID && installed?.client_secret) matches.push(filename);
    }
    if (matches.length > 1) throw Error('.env.local의 GOOGLE_DESKTOP_CREDENTIALS_FILE에 사용할 Desktop OAuth JSON 경로를 입력해 주세요.');
    if (matches.length === 1) location.credentialsFile = matches[0];
  }
  loadDesktopSettings(envFile, location.credentialsFile ? { GOOGLE_DESKTOP_CREDENTIALS_FILE: location.credentialsFile } : {});
  await fs.mkdir(folder, { recursive: true, mode: 0o700 });
  const file = path.join(folder, 'google-drive-location.json');
  const contents = JSON.stringify(location, null, 2) + '\n';
  try {
    if (await fs.readFile(file, 'utf8') === contents) return file;
    if (!replace) throw Error('다른 데스크톱 설정 경로가 이미 있습니다. 경로를 교체하려면 --replace를 지정해 주세요.');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const temporary = path.join(folder, '.google-drive-' + randomUUID() + '.tmp');
  try {
    await fs.writeFile(temporary, contents, { mode: 0o600, flag: 'wx' });
    if (replace) await fs.rename(temporary, file);
    else await fs.link(temporary, file);
  } finally { await fs.rm(temporary, { force: true }); }
  return file;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const file = await configureDesktop({ replace: process.argv.includes('--replace') });
    console.log('데스크톱 설정 연결 완료. 경로 정보만 저장했습니다.\n' + file);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
