import { ref } from '/vendor/vue.esm-browser.prod.js';

// Google Drive 메뉴는 Windows·Mac 앱 창에서만 보인다(2026-11-24 사용자 결정 — 웹(cowork-server 등)에서는 메뉴 자체를 없앤다).
// 앱이 window.hwpxGoogleDrive 를 건네고, 로그인은 앱이 이 PC 의 브라우저로 한다(Desktop 클라이언트·127.0.0.1 응답).
// 그래서 웹 서버로 들어온 사람(앱이 띄운 서버에 다른 PC 로 들어온 참여자 포함)에게는 메뉴가 없다.
export function driveProviders(DoorayDrive) {
  return {
    components: { DoorayDrive },
    props: ['library', 'libraryLocation'], emits: ['imported'],
    setup() {
      return { provider: ref('dooray'), googleAvailable: !!window.hwpxGoogleDrive };
    },
    template: `<div>
      <nav v-if="googleAvailable" class="drive-provider-nav" aria-label="드라이브 선택">
        <button type="button" :aria-pressed="provider==='dooray'" @click="provider='dooray'">두레이 드라이브</button>
        <button type="button" :aria-pressed="provider==='google'" @click="provider='google'">Google Drive</button>
      </nav>
      <div v-show="provider==='dooray' || !googleAvailable"><DoorayDrive :library="library" :library-location="libraryLocation" @imported="$emit('imported',$event)"/></div>
      <section v-if="googleAvailable && provider==='google'" class="google-drive-card" aria-label="Google Drive">
        <h2>Google Drive</h2>
        <p>Google에서 직접 선택한 HWPX 문서를 새 창에서 편집하고 같은 Drive 파일에 저장합니다.</p>
        <a class="google-drive-link" href="./google-drive.html" target="_blank" rel="noopener">Google Drive 편집기 열기</a>
      </section></div>`,
  };
}
