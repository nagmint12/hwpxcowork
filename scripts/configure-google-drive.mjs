import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const root = fileURLToPath(new URL('../', import.meta.url));
const envFile = path.join(root, '.env.local');
const settings = { ...(fs.existsSync(envFile) ? parseEnv(fs.readFileSync(envFile, 'utf8')) : {}), ...process.env };
const config = { clientId: settings.GOOGLE_WEB_CLIENT_ID || '', projectNumber: settings.GOOGLE_CLOUD_PROJECT_NUMBER || '', pickerKey: settings.GOOGLE_PICKER_API_KEY || '' };
if (!/^\d+$/.test(config.projectNumber) || !config.clientId.startsWith(config.projectNumber + '-') || !/^[\w-]+\.apps\.googleusercontent\.com$/.test(config.clientId)) throw Error('같은 프로젝트의 웹 OAuth 클라이언트 ID와 프로젝트 번호를 입력하세요.');
if (!/^AIza[\w-]{35}$/.test(config.pickerKey)) throw Error('.env.local의 GOOGLE_PICKER_API_KEY에 브라우저용 Google API 키를 입력하세요.');
// 웹에서 사용하는 공개 식별자만 명시적으로 복사한다. Desktop secret은 이 경로로 내보내지 않는다.
const target = path.join(root, 'web', 'google-drive-config.json');
const pending = target + '.' + randomUUID() + '.tmp';
try {
  fs.writeFileSync(pending, JSON.stringify(config) + '\n', { flag: 'wx' });
  fs.renameSync(pending, target);
} finally { fs.rmSync(pending, { force: true }); }
console.log('운영 웹의 Google Drive 브라우저 설정을 갱신했습니다.');
