// [hwpx-cowork] 2026-12-02 (0.7.1) 사용자 지시 '모든 사용 내역 초기화(서버 옵션 포함) — 파일은 절대 지우지 않는다'.
// 관리자 화면의 [모든 사용 내역 초기화]가 <프로필>/.reset-pending 을 남기고 앱을 다시 시작하면, 다음 실행이 Chromium 이 저장소 파일을
// 열기 전(app ready 전)에 이 함수를 부른다. 앱 상태(사용 방식·방식별 서버 설정·문서함 기록·실행기·Drive 위치·로그)와
// 브라우저 저장소(로그인 토큰·쿠키·localStorage·IndexedDB)를 <프로필>/reset-backup-<시각>/ 으로 옮긴다 — rename 만 하고 지우지 않는다.
// PC 폴더의 파일과 CLI 구독 로그인(~/.codex·~/.claude)은 건드리지 않는다.
import fs from 'node:fs';
import path from 'node:path';

export const RESET_MARK = '.reset-pending';
export const RESET_APP_STATE = ['desktop-app.json', 'google-drive-location.json', 'personal', 'shared', 'runner', 'logs'];
export const RESET_BROWSER_STATE = ['Local Storage', 'Session Storage', 'IndexedDB', 'WebStorage', 'Network', 'Partitions', 'blob_storage',
  'SharedStorage', 'DIPS', 'Shared Dictionary', 'Preferences'];

export function requestReset(profile) {
  fs.writeFileSync(path.join(profile, RESET_MARK), JSON.stringify({ at: new Date().toISOString() }), { mode: 0o600 });
}

const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const localStamp = now => new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

// 표지가 없으면 null. 있으면 { backup, moved, failed } — backup 이 null 이면 보관 폴더를 못 만든 것(표지를 남겨 다음 실행에서 다시 시도)
export function runPendingReset({ profile, sessionData = profile, now = new Date(), retries = 20, retryMs = 250, rename = fs.renameSync } = {}) {
  const mark = path.join(profile, RESET_MARK);
  if (!fs.existsSync(mark)) return null;
  const stamp = localStamp(now);
  let backup = path.join(profile, `reset-backup-${stamp}`);
  for (let i = 2; fs.existsSync(backup); i++) backup = path.join(profile, `reset-backup-${stamp}-${i}`);
  const moved = []; const failed = [];
  try { fs.mkdirSync(backup, { recursive: true, mode: 0o700 }); }
  catch (error) { return { backup: null, moved, failed: [`보관 폴더를 만들지 못했습니다: ${error.message}`] }; }
  const move = (from, name, sub) => {
    const source = path.join(from, name);
    if (!fs.existsSync(source)) return;
    const target = path.join(backup, sub, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    for (let attempt = 0; ; attempt++) {   // 앞 실행이 막 끝나 잠금이 남아 있을 수 있다 — 기본 5초까지 다시 시도
      try { rename(source, target); moved.push(name); return; }
      catch (error) {
        if (attempt >= retries || !['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) { failed.push(`${name}: ${error.code || error.message}`); return; }
        sleep(retryMs);
      }
    }
  };
  for (const name of RESET_APP_STATE) move(profile, name, 'app');
  for (const name of RESET_BROWSER_STATE) move(sessionData, name, 'browser');
  try {
    fs.writeFileSync(path.join(backup, 'README.txt'), `HWPX Cowork 모든 사용 내역 초기화 (${now.toString()})\r\n`
      + '지우지 않고 옮겨 둔 이전 기록입니다. app\\ = 사용 방식·설정·문서함 기록·실행기·로그, browser\\ = 로그인·화면 저장소.\r\n'
      + '되돌리려면 앱을 닫고 이 폴더 안의 항목을 앱 설정 폴더로 다시 옮기면 됩니다.\r\n'
      + `옮김: ${moved.join(', ') || '없음'}\r\n${failed.length ? `옮기지 못함: ${failed.join(', ')}\r\n` : ''}`);
  } catch { /* 안내 글만 못 씀 */ }
  try { rename(mark, path.join(backup, RESET_MARK)); } catch { try { fs.unlinkSync(mark); } catch { /* 다음 실행에서 다시 시도 */ } }
  return { backup, moved, failed };
}
