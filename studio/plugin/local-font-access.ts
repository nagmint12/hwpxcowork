import type { CommandServices } from '@/command/types';
import { changedLocalFontNames, detectLocalFonts, getLocalFontRecords, getLocalFontState, isLocalFontAccessSupported } from '@/core/local-fonts';
import { showToast } from '@/ui/toast';

const noticeKey = 'cowork.local-font-access.offered';

// [hwpx-cowork] 공동 편집기는 문서를 자동으로 다시 열기도 한다. 첫 화면이 준비된 뒤
// 권한을 물어야 선택을 기다리는 동안에도 문서 열기와 서버 동기화가 계속된다.
export async function offerLocalFontAccess(services: CommandServices): Promise<void> {
  if (!isLocalFontAccessSupported()) return;

  let permission: PermissionState = 'prompt';
  try {
    permission = (await navigator.permissions.query({ name: 'local-fonts' as PermissionName })).state;
  } catch {
    if (getLocalFontState().source === 'local-font-access') return;
  }
  if (permission === 'denied') return;
  if (permission === 'granted' && getLocalFontState().source === 'local-font-access') return;

  const detect = async () => {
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
    }
  };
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
