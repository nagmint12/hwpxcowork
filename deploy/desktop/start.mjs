// 앱의 첫 파일(package.json main, 2026-12-24). 앱 본체(main.mjs)를 부르기만 한다.
// 본체도 업데이트로 바뀌므로, 본체를 불러오지 못하면(바꾸다가 전원이 꺼짐·받은 판이 잘못됨) 바꾸기 전 파일로 되돌리고 다시 시작한다(file-swap.mjs rescue).
// 이 파일이 깨지면 스스로 되돌릴 길이 없다 — 여기에는 다른 일을 넣지 않는다.
import { app, dialog } from 'electron';

try { await import('./main.mjs'); }
catch (error) {
  let restored = false;
  if (process.platform === 'win32' && app.isPackaged) {
    try { restored = (await import('./file-swap.mjs')).rescue(process.resourcesPath); } catch { /* 되돌리지 못하면 아래 안내 */ }
  }
  if (restored) app.relaunch();
  else dialog.showErrorBox('HWPX Cowork를 열지 못했습니다', `설치 파일로 다시 설치하면 문서와 설정을 그대로 두고 고칠 수 있습니다.\n\n${error?.stack || error}`);
  app.exit(restored ? 0 : 1);
}
