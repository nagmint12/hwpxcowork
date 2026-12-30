import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPersonal } from './build-personal.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = path.resolve(process.argv[2] || '_site');
// PPT 묶음(build-office.mjs 가 만든 것)은 이 폴더의 office-dist/ 에 두면 저절로 함께 싣는다. --with-office <폴더> 로 다른 묶음을, --without-office 로 PPT 없이 짓는다
const at = process.argv.indexOf('--with-office'), kept = fileURLToPath(new URL('./office-dist/', import.meta.url));
const office = at > 0 ? path.resolve(process.argv[at + 1] || '') : !process.argv.includes('--without-office') && fs.existsSync(path.join(kept, 'engine.js')) ? kept : null;
if (office && !fs.existsSync(path.join(office, 'engine.js'))) throw Error('PPT 묶음이 없습니다: ' + office + ' — node deploy/github-pages/build-office.mjs <빈 폴더>');
const repo = process.env.GITHUB_REPOSITORY?.split('/')[1] || 'hwpxcowork';
const studioBase = process.env.PAGES_BASE || `/${repo}/studio/`;
if (!/^\/([\w.-]+\/)*studio\/$/.test(studioBase)) throw Error('올바르지 않은 Pages 경로');
const base = studioBase.slice(0,-'studio/'.length);
if (fs.existsSync(out) && fs.readdirSync(out).length) throw Error('비어 있는 출력 폴더를 지정하세요.');
fs.mkdirSync(out, { recursive: true });
const dist = path.join(root, 'studio/dist');
const studio = path.join(out,'studio');
fs.cpSync(dist,studio,{ recursive: true, filter: src => path.relative(dist,src).split(path.sep)[0] !== 'samples' });
let keyGuard = false, assistantGuard = false;
function patch(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const target = path.join(dir,entry.name);
    if (entry.isDirectory()) { patch(target); continue; }
    if (!/\.(?:html|js|mjs|css)$/.test(entry.name)) continue;
    let text = fs.readFileSync(target,'utf8');
    if (entry.name.endsWith('.js')) { keyGuard ||= text.includes('hwpx-ai-key-storage'); assistantGuard ||= text.includes('hwpx-ai-assistant'); }
    text = text.replaceAll('/studio/', studioBase).replace(/(["'`])\/api\//g, '$1' + base + 'api/');
    if (['index.html','cowork-embed.html'].includes(entry.name)) {
      const editor = /<script type="module" crossorigin src="([^"]+)"><\/script>/g;
      if ([...text.matchAll(editor)].length !== 1) throw Error(`편집기 시작 모듈을 확인하세요: ${entry.name}`);
      text = text.replace(/<head>/i, '<head>\n<meta name="hwpx-ai-key-storage" content="off"><meta name="hwpx-ai-assistant" content="off">')
        .replace(editor, '<link rel="modulepreload" href="$1"><script type="module" src="./pages-editor-start.js" data-pages-editor="$1"></script>');
    }
    fs.writeFileSync(target,text);
  }
}
patch(studio);
for (const family of ['NotoSerifKR', 'NotoSansKR']) {
  for (const weight of ['Regular', 'Bold']) {
    const font = path.join(studio, 'fonts', `${family}-${weight}.woff2`);
    if (fs.readFileSync(font).toString('ascii', 0, 4) !== 'wOF2') throw Error(`유효한 WOFF2 글꼴이 필요합니다: ${font}`);
  }
}
fs.copyFileSync(new URL('./browser/editor-start.js', import.meta.url), path.join(studio, 'pages-editor-start.js'));
if (!keyGuard || !assistantGuard) throw Error('공개용 AI 키 저장 및 도우미 차단이 포함된 편집기 빌드가 필요합니다.');
await buildPersonal(out,base,{ office });
fs.writeFileSync(path.join(out,'.nojekyll'),'');
console.log('[pages] 개인용 앱과 편집기 생성 완료', out);
