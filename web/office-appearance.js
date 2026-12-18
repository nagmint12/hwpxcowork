// 로그인·문서함·편집기·시작 안내에서 같은 기본 select를 쓴다.
import { followOfficeTheme, readOfficeThemeMode, setOfficeThemeMode } from './office-theme.js';

// 2026-12-02 Windows 화면 글꼴: 이 모듈은 첫 그리기 전에 도는(blocking="render") 공통 모듈이라 여기서 OS 를 표시한다.
// (0.7.1 부터 글꼴은 모든 OS 에서 Pretendard 9굵기 — office-appearance.css. 표시는 OS 별 꾸밈이 필요할 때를 위해 남긴다.)
try {
  const platform = navigator.userAgentData?.platform || navigator.platform || '';
  if (/^win/i.test(platform) || /Windows/.test(navigator.userAgent)) document.documentElement.dataset.clientOs = 'windows';
} catch { /* 표시 실패는 기본 글꼴 그대로 */ }

const markup = `
  <svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
    <g class="theme-system"><rect x="2" y="3" width="16" height="11" rx="2"/><path d="M10 14v3m-4 0h8"/></g>
    <g class="theme-light"><circle cx="10" cy="10" r="3.6"/><path d="M10 1.5v2m0 13v2m8-8.5h-2m-12 0h-2m13.7-5.7-1.4 1.4m-8.6 8.6-1.4 1.4m11.4 0-1.4-1.4M5.7 5.7 4.3 4.3"/></g>
    <path class="theme-dark" d="M16.8 12.1a7.6 7.6 0 0 1-9-9 7.7 7.7 0 1 0 9 9Z"/>
  </svg>
  <select aria-label="화면 테마">
    <option value="system" title="기기(운영체제)의 밝은·어두운 화면 설정을 따릅니다">기본</option><option value="light">라이트</option><option value="dark">다크</option>
  </select>`;

class OfficeThemePicker extends HTMLElement {
  connectedCallback() {
    if (!this.firstElementChild) {
      this.innerHTML = markup;
      this.querySelector('select').addEventListener('change', event => setOfficeThemeMode(event.target.value));
    }
    this.sync(readOfficeThemeMode());
  }

  sync(mode) {
    const select = this.querySelector('select');
    select.value = mode;
    // 2026-12-07: '시스템 설정' → '기본'(기기의 밝은·어두운 화면 설정을 따름 — 뜻은 제목에서 밝힌다)
    select.title = '화면 테마 · ' + (mode === 'system' ? '기본(기기 화면 설정을 따름)' : select.selectedOptions[0].text);
  }
}

customElements.define('office-theme-picker', OfficeThemePicker);
followOfficeTheme(mode => {
  for (const picker of document.querySelectorAll('office-theme-picker')) picker.sync(mode);
});

