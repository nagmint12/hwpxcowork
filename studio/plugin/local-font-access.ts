import type { CommandServices } from '@/command/types';
import { changedLocalFontNames, detectLocalFonts, getLocalFontRecords, getLocalFontState, isLocalFontAccessSupported } from '@/core/local-fonts';
import { showToast } from '@/ui/toast';

const noticeKey = 'cowork.local-font-access.offered';

// [hwpx-cowork] 2026-12-21 권한이 나중에 '허용'으로 바뀌면 그때 한 번 감지하는 동작(2026-12-02 추가)은 개인 편집기(GitHub Pages)에서만 켠다.
// 그 변경은 공동 서버(운영)에 승인되지 않아, 운영 편집기를 빌드할 때마다 이 파일을 12-02 전 판으로 바꿔 끼웠다가 되돌렸다
// (빠뜨리면 미승인 동작이 운영에 나가는 손작업) → 한 파일이 실행 환경을 보고 가른다. Pages 는 맨 위 창이 `window.hwpxPages` 를 둔다
// (deploy/github-pages/browser/start.js). 그 표지가 없으면(공동 서버·설치 앱) 12-02 전과 똑같이 동작한다.
function watchesPermissionChange(): boolean {
  for (const pick of [() => window, () => window.parent, () => window.top]) {
    try {
      if ((pick() as (Window & { hwpxPages?: unknown }) | null)?.hwpxPages) return true;
    } catch { /* 다른 출처 창 */ }
  }
  return false;
}

// [hwpx-cowork] 공동 편집기는 문서를 자동으로 다시 열기도 한다. 첫 화면이 준비된 뒤
// 권한을 물어야 선택을 기다리는 동안에도 문서 열기와 서버 동기화가 계속된다.
export async function offerLocalFontAccess(services: CommandServices): Promise<void> {
  if (!isLocalFontAccessSupported()) return;
  const watch = watchesPermissionChange();

  let permission: PermissionState = 'prompt';
  let status: PermissionStatus | null = null;
  try {
    status = await navigator.permissions.query({ name: 'local-fonts' as PermissionName });
    permission = status.state;
  } catch {
    if (getLocalFontState().source === 'local-font-access') return;
  }

  let detecting = false;
  const detect = async () => {
    // 권한 변화 감시와 안내 단추가 겹쳐 두 번 도는 것을 막는다 — 감시가 켜진 곳에서만(그 밖은 12-02 전과 같게)
    if (watch && detecting) return;
    detecting = true;
    try {
      const before = getLocalFontRecords({ includeRegistered: true });
      const fonts = await detectLocalFonts({ force: true, candidateFamilies: services.wasm.getDocumentFontCandidates() });
      const changedNames = changedLocalFontNames(before, getLocalFontRecords({ includeRegistered: true }));
      services.eventBus.emit('local-fonts-changed', { fonts, changedNames, source: 'cowork-document-open' });
    } catch (error) {
      const blocked = error instanceof DOMException && error.name === 'NotAllowedError';
      showToast({ message: blocked
        ? '로컬 글꼴을 사용하려면 주소 표시줄의 사이트 설정에서 글꼴 접근을 허용해 주세요.'
        : '로컬 글꼴을 읽지 못했습니다. 도구 → 환경 설정 → 글꼴에서 다시 감지할 수 있습니다.' });
    } finally {
      detecting = false;
    }
  };

  // [hwpx-cowork] 2026-12-02 안내 단추 대신 주소 표시줄의 사이트 설정에서 허용하면(위 안내 글이 그렇게 권한다) 권한만 바뀌고
  // 감지는 문서를 다시 열 때까지 돌지 않아 '허용해도 로컬 글꼴을 못 읽는다'로 보였다(GitHub Pages 개인 편집기에서 재현)
  // → 권한이 허용으로 바뀌는 대로 한 번 감지한다.
  if (watch && status && permission !== 'granted') {
    const watched = status;
    watched.onchange = () => {
      if (watched.state !== 'granted') return;
      watched.onchange = null;
      void detect();
    };
  }
  if (permission === 'denied') return;
  if (permission === 'granted' && getLocalFontState().source === 'local-font-access') return;

  if (permission === 'granted') {
    await detect();
    return;
  }

  try {
    if (sessionStorage.getItem(noticeKey)) return;
    sessionStorage.setItem(noticeKey, '1');
  } catch { /* 탭 저장소가 꺼져도 이 편집기에서는 한 번만 안내한다. */ }
  showToast({
    message: '이 PC에 설치된 글꼴을 편집기에서 사용할까요?',
    durationMs: 0,
    action: { label: '로컬 글꼴 사용', onClick: () => { void detect(); } },
  });
}
