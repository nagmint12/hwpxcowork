import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { buildSeed } from './build-seed.mjs';
import { buildWorker } from './build-worker.mjs';
import { pagesDownloads } from './downloads.mjs';
import { buildConnector } from '../web-connector/build.mjs';
import { woff2ToSfnt, renameFamily } from '../../server/woff2.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const require = createRequire(import.meta.url);
export async function buildPersonal(out, base, { office = null } = {}) {
  const from = (...parts) => path.join(root, ...parts);
  const dest = (...parts) => path.join(out, ...parts);
  const prefix = base.slice(0, -1);
  const staticNames = /(["'`(=]|\$\{location\.origin\})\/(?=(?:api|studio|vendor|icons|teaser3?|tutorial-assets|tutorial-media|onboarding-assets|manual-resources|help-assets|rhwp-fonts|cowork-[\w.-]+|app-[0-9a-f]+)(?:[/?#'"`])|(?:manual\.md|[\w.-]+\.(?:html|css|js|ico))(?:\$\{|[?#'"`])|\?teaser=)/g;
  const release = process.env.PAGES_RELEASE_JSON ? JSON.parse(fs.readFileSync(process.env.PAGES_RELEASE_JSON, 'utf8')) : null;
  const { links, packages } = pagesDownloads(release, base);
  fs.writeFileSync(dest('personal-downloads.json'), JSON.stringify({ packages }));
  function rebase(s) {
    return s.replace(staticNames, (_, left) => left + base)
      // The server generates a custom ZIP. Pages distributes the published Windows installer.
      .replace(/`\/download\/windows-setup\.zip\?[^`]*`/g, () => JSON.stringify(links.get('/download#windows')))
      .replace(/(["'`])(\/download(?:[#/][\w./-]*)?)\1/g, (_, quote, url) => {
        if (!links.has(url)) throw Error(`Pages 다운로드 경로를 지정하세요: ${url}`);
        return quote + links.get(url) + quote;
      });
  }
  const jsStyles = /\.(?:js|mjs|css|html)$/i;
  function copyWeb(src, dst) {
    const stat = fs.statSync(src);
    if (stat.isDirectory()) {
      fs.mkdirSync(dst, { recursive: true });
      for (const child of fs.readdirSync(src)) copyWeb(path.join(src, child), path.join(dst, child));
    } else if (jsStyles.test(src)) {
      const text = fs.readFileSync(src, 'utf8');
      const name = path.basename(src);
      let output = name === 'help.html' ? text.replace('<html lang="ko">', '<html lang="ko" data-browser-personal>') : text;
      if (name === 'intro.js' ? path.dirname(src) === web : name === 'app.js' && path.dirname(src) !== web) output = webEdition(name, output);
      // 화면 판 폴더(app-<해시>/)의 CSS 사본은 한 단계 아래에 있다 — 상대 주소로 적힌 글꼴 자리를 맞춘다
      if (name.endsWith('.css') && path.dirname(path.dirname(src)) === web && /^app-/.test(path.basename(path.dirname(src)))) output = output.replaceAll('url("studio/', 'url("../studio/');
      fs.writeFileSync(dst, rebase(output));
    } else fs.copyFileSync(src,dst);
  }
  const web = from('web');
  /** 설치 앱과 함께 쓰는 화면에서 웹 편집기만 다른 자리: 저장 안내는 AI 를 연결해도 보이고, [실행기 관리]가 있어도 Windows 앱의 말([사용 방식]·'최신 버전 받기')은 쓰지 않는다.
   *  소개 영상은 PC 연결 프로그램이 연 주소(#connect=)에서는 건너뛴다 — 짝짓기 토큰을 다른 주소로 옮기지 않는다 */
  const EDITION = {
    'intro.js': [["here.hash.startsWith('#/t/')", '/^#(?:\\/t\\/|connect=)/.test(here.hash)']],
    'app.js': [['v-if="me.browserPersonal" class="pages-storage-note"', 'v-if="config?.browserPersonal" class="pages-storage-note"'], ["{{ desktop ? '최신 버전 받기' : '앱 다운로드' }}", '앱 다운로드'], ['return window.hwpxDesktopEnvironment ? ', 'return window.hwpxDesktopEnvironment?.openApplicationMenu ? ']],
  };
  function webEdition(name, text) {
    for (const [a, b] of EDITION[name]) {
      if (text.split(a).length !== 2) throw Error('웹 편집기 화면의 바꿀 자리를 확인하세요: ' + a);
      text = text.replace(a, () => b);
    }
    return text;
  }
  const allowedDirs = new Set(['icons','teaser','teaser3','help-assets','onboarding-assets','tutorial-assets','tutorial-modules','motion-themes']);
  const index = fs.readFileSync(path.join(web,'index.html'),'utf8');
  const entry = /import\(['"](\/[^'"]*app\.js)['"]\)/.exec(index)?.[1];
  if (!entry) throw Error('개인용 앱 시작 모듈을 찾지 못했습니다.');
  if (entry.split('/').length > 2) allowedDirs.add(entry.split('/')[1]);
  for (const item of fs.readdirSync(web, { withFileTypes: true })) {
    if (item.isDirectory() ? !allowedDirs.has(item.name) : !/\.(js|css|ico)$/.test(item.name) && !['onboarding.html','help.html'].includes(item.name)) continue;
    copyWeb(path.join(web,item.name), dest(item.name));
  }
  fs.mkdirSync(dest('vendor'), { recursive: true });
  fs.copyFileSync(require.resolve('vue/dist/vue.esm-browser.prod.js'), dest('vendor/vue.esm-browser.prod.js'));
  fs.cpSync(from('vendor/rhwp/npm/editor'), dest('vendor/rhwp-editor'), { recursive: true, filter: p => fs.statSync(p).isDirectory() ? path.basename(p) !== 'tests' : /(?:\.js|LICENSE)$/.test(p) });
  // 2026-12-18 user request (PDF → HWPX on Pages): the page draws PDF pages with pdf.js for the page-picture fallback (web pdf-open-choice.js,
  // /vendor/pdfjs/ — the installed server serves the same files), and the worker's PDF engine loads resvg's wasm for vector art (build-worker.mjs).
  fs.mkdirSync(dest('vendor/pdfjs'), { recursive: true });
  fs.copyFileSync(from('node_modules/unpdf/dist/pdfjs.mjs'), dest('vendor/pdfjs/pdfjs.mjs'));
  for (const part of ['cmaps', 'standard_fonts', 'wasm']) {
    const dir = from('integrations', 'genoffice', 'web-apps', 'pdf', 'dist', 'pdfjs', part);
    if (fs.existsSync(dir)) fs.cpSync(dir, dest('vendor/pdfjs', part), { recursive: true });
  }
  fs.mkdirSync(dest('vendor/resvg'), { recursive: true });
  fs.copyFileSync(require.resolve('@resvg/resvg-wasm/index_bg.wasm'), dest('vendor/resvg/index_bg.wasm'));
  fs.mkdirSync(dest('manual-resources'),{recursive:true});
  for (const name of ['AGENT_SETUP.md', 'MCP_EVENTS_GUIDE.md', 'CHATGPT_WORK_FILES.md', 'AUTOMATIC_AI_GUIDE.md', 'SERVER_MIGRATION.md']) {
    const markdown = fs.readFileSync(from('docs', name), 'utf8');
    const repoDocs = 'https://github.com/nagmint12/hwpxcowork/blob/main/docs/';
    const linked = markdown.replace(/\]\((?:\.\/)?([\w.-]+\.md)(#[^)]+)?\)/g,
      (_, file, hash = '') => '](' + repoDocs + file + hash + ')');
    fs.writeFileSync(dest('manual-resources', name), linked);
  }
  fs.copyFileSync(from('deploy', 'Caddyfile.example'), dest('manual-resources', 'Caddyfile.example'));
  // Relative links work in both the rendered help and the downloadable Markdown.
  const manual = fs.readFileSync(from('docs', 'DEPLOYMENT_AND_AI_GUIDE.md'), 'utf8')
    .replace(/\]\(\/manual-resources\//g, '](./manual-resources/')
    .replace(/\]\((AGENT_SETUP\.md|SERVER_MIGRATION\.md|\.\.\/deploy\/Caddyfile\.example)\)/g,
      (_, file) => '](./manual-resources/' + path.posix.basename(file) + ')');
  fs.writeFileSync(dest('manual.md'), manual);
  fs.copyFileSync(path.join(here,'browser/start.js'), dest('personal-start.js'));
  fs.copyFileSync(path.join(here,'browser/ai-bridge.js'), dest('ai-bridge.js'));
  // 내 PC의 AI 를 잇는 연결 프로그램 — 이 사이트와 같은 판을 사이트에 싣는다
  const connector = await buildConnector(out);
  console.log('[pages] PC 연결 프로그램', JSON.stringify({ name: connector.name, bytes: connector.bytes, sha256: connector.sha256 }));
  fs.writeFileSync(dest('ai-panel.js'), fs.readFileSync(path.join(here,'browser/ai-panel.js'), 'utf8').replace('__CONNECTOR_URL__', () => JSON.stringify('./' + connector.name)));
  // AI 가 보는 쪽 그림·새로 그린 그림의 글꼴(편집기에 든 Noto, OFL) — 그림 엔진이 woff2 를 읽지 못해 미리 푼다
  fs.mkdirSync(dest('fonts'), { recursive: true });
  for (const [file, family] of [['NotoSansKR-Regular', 'Noto Sans KR'], ['NotoSansKR-Bold', 'Noto Sans KR'], ['NotoSerifKR-Regular', 'Noto Serif KR'], ['NotoSerifKR-Bold', 'Noto Serif KR']])
    fs.writeFileSync(dest('fonts', file + '.ttf'), renameFamily(woff2ToSfnt(fs.readFileSync(from('studio/dist/fonts', file + '.woff2'))), family));
  fs.copyFileSync(path.join(here,'browser/personal.css'), dest('personal.css'));
  // 제3자 고지(PDF 변환의 Adobe cMap 등) — 서비스 워커는 줄여 묶여 소스 머리의 고지가 남지 않는다. 공개 저장소에서는 루트에, 개발 폴더에서는 deploy/github/ 에 있다
  fs.copyFileSync([from('NOTICE.md'), from('deploy/github/NOTICE.md')].find((p) => fs.existsSync(p)), dest('NOTICE.md'));
  for (const name of ['about.html', 'privacy.html', 'terms.html', 'site.css', 'hwpx-cowork-logo-purple.png', 'google9ca4ee124be68f95.html']) {
    fs.copyFileSync(path.join(here, name), dest(name));
  }
  // 2026-12-18 user request: Pages shows the teaser on the first visit too, like the live site (web/intro.js — rebased to the site path below;
  // browser/start.js waits while intro.js is moving to the teaser)
  const html = index
    .replace('</head>', '<link rel="stylesheet" href="./personal.css"><link rel="help" href="./about.html"><link rel="privacy-policy" href="./privacy.html"><link rel="terms-of-service" href="./terms.html"></head>')
    .replace(/<script type="module">[\s\S]*?<\/script>/, '<meta name="hwpx-personal-app" content="' + prefix + entry + '"><script type="module" src="./personal-start.js"></script>')
    .replace('<div id="app"></div>', '<noscript><a href="./about.html">HWPX Cowork 앱 소개와 이용 안내</a></noscript><div id="app"><p role="status" style="padding:1rem">개인 문서함을 여는 중…</p></div>');
  fs.writeFileSync(dest('index.html'), rebase(html));
  let engine = null;
  if (office) {
    // PPT(build-office.mjs 의 묶음): 엔진은 서비스 워커가, 화면은 PPT 탭의 틀이 읽는다
    const bytes = fs.readFileSync(path.join(office, 'engine.js'));
    engine = { script: 'personal-office-' + createHash('sha256').update(bytes).digest('hex').slice(0, 12) + '.js' };
    fs.writeFileSync(dest(engine.script), bytes);
    fs.cpSync(path.join(office, 'slides'), dest('genoffice/slides'), { recursive: true });
    fs.cpSync(path.join(office, 'notices'), dest('office-notices'), { recursive: true });
    const screen = name => dest('genoffice/slides', name);
    const swap = (text, a, b) => { if (text.split(a).length !== 2) throw Error('PPT 편집기 화면의 바꿀 자리를 확인하세요: ' + a); return text.replace(a, () => b); };
    // 화면 다리: 되살린 수정 알림을 받고, 서비스 워커가 다시 시작돼 세션이 없어지면 화면을 새로 열어 이어 간다(남겨 둔 수정이 되살아난다)
    let bridge = fs.readFileSync(screen('hwpx-preload.js'), 'utf8');
    bridge = swap(bridge, 'if (e.ch === "hwpx:pick") {', 'if (e.ch === "hwpx:recovered") {\n            window.__hwpxPagesRecovered?.(e.args?.[0] || {});\n            continue;\n          }\n          if (e.ch === "hwpx:pick") {');
    // 이 탭이 쓰던 복구 사본의 번호를 기억해 다시 열 때 함께 보낸다(탭마다 따로인 sessionStorage)
    bridge = swap(bridge, '`${BASE}/session`, { method: "POST", headers: headers() }', '`${BASE}/session`, { method: "POST", headers: headers({ "X-Hwpx-Copy": sessionStorage.getItem("hwpx.pptxCopy:" + DOC) || "" }) }');
    bridge = swap(bridge, 'canEdit: !!j.canEdit });', 'canEdit: !!j.canEdit });\n    if (j.copy) sessionStorage.setItem("hwpx.pptxCopy:" + DOC, j.copy);\n    await window.__hwpxPagesFonts?.(j.fonts);');
    bridge = bridge.replace(/state\.dead = true;\s*showNotice\([^\n]*\);\s*return;/, () => 'state.dead = true;\n          location.reload();\n          return;');
    if (!bridge.includes('state.dead = true;\n          location.reload();')) throw Error('PPT 편집기 화면의 세션 끝 자리를 확인하세요');
    fs.writeFileSync(screen('hwpx-preload.js'), rebase(bridge + '\n' + fs.readFileSync(path.join(here, 'browser/office-screen.js'), 'utf8')));
    fs.appendFileSync(screen('hwpx-bridge.css'), '\n' + fs.readFileSync(path.join(here, 'browser/office-screen.css'), 'utf8'));
  }
  const worker = await buildWorker(dest('personal-worker.js'), { office: engine });
  console.log('[pages] 서비스 워커', JSON.stringify(worker));
  await buildSeed(root, dest('personal-seed.zip'), { office: !!engine });
}
