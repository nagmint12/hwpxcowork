// 첫 브라우저 방문의 티저만 여기서 결정한다. 튜토리얼 완료·진행은 서버의 토큰별 기록을 사용한다.
(() => {
  const here = new URL(window.location.href);
  // 초대 링크는 앱이 브라우저 안에서 바로 처리한다. 자격 증명을 안내 요청의 next로 옮기지 않는다.
  if (here.hash.startsWith('#/t/')) return;
  if (here.searchParams.get('teaser') === '0') return;
  try {
    // hwpx.pages.exampleOpened: GitHub Pages 개인 편집기를 이미 써 본 브라우저(2026-12-18 Pages 에도 첫 방문 소개 영상 — 그 전에 들른 사람은 건너뛴다)
    if (localStorage.getItem('hwpx-cowork.teaserSeen') || localStorage.getItem('hwpx-cowork.teaser3Seen') || localStorage.getItem('hwpx.token') || localStorage.getItem('hwpx.pages.exampleOpened')) return;
    localStorage.setItem('hwpx-cowork.teaserSeen', new Date().toISOString());
  } catch {
    // 저장소가 차단돼도 영상을 한 번 보여 준다. 돌아오는 주소에만 우회 표시를 넣어 무한 이동을 막는다.
    here.searchParams.set('teaser', '0');
  }
  const intro = new URL('/teaser/', here.origin);
  intro.searchParams.set('intro', '1');
  intro.searchParams.set('next', `${here.pathname}${here.search}${here.hash}`);
  document.documentElement.dataset.introRedirect = '1';
  window.location.replace(`${intro.pathname}${intro.search}`);
})();
