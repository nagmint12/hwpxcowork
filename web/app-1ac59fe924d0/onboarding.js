// 시작 페이지(2026-12-22 한 화면으로) — 글과 단추는 onboarding.html 에 모두 있고, 여기서는 들어갈 주소만 맞춘다.
import { appDestination } from './onboarding-model.js';

const $ = id => document.getElementById(id);
const next = new URLSearchParams(location.search).get('next');
const appBase = new URL('./', import.meta.url);
const go = intent => appDestination(next, intent, appBase);
// GitHub Pages 빌드는 이 주소를 personal-downloads.json 으로 바꾼다 — 그곳에서는 이 사이트가 곧 웹 편집기다
const pages = new URL('/download/release.json', location.href).pathname.endsWith('/personal-downloads.json');

$('skip').href = go('start');

/** 이 주소로 바로 쓸 수 있는 사람(웹 편집기 · 혼자 쓰는 앱 · 로그인한 사람 · 초대 링크)은 바깥으로 보내지 않는다 */
function startHere(label) {
  $('hero-start').textContent = $('skip').textContent = label;
  $('hero-start').href = go('start');
  $('tutorial-start').href = go('tutorial');
}
function signedIn() {
  try { return !!(localStorage.getItem('hwpx.token') || sessionStorage.getItem('hwpx.token')); } catch { return false; }
}
if (pages) startHere('웹에서 바로 시작');
else if (signedIn() || /#\/t\/./.test(next || '')) startHere('문서함 열기');
else fetch('/api/config').then(r => (r.ok ? r.json() : null)).then(config => {
  if (config?.personal === true) startHere('문서함 열기');
}).catch(() => { /* 기본 안내 그대로 */ });
