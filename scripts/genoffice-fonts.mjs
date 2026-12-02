#!/usr/bin/env node
// [hwpx-cowork] 2026-12-02 GenOffice 원본 글꼴 허용 목록(scripts/genoffice-approved-fonts.json)을 만들고 검사한다.
// 사용자 결정(2026-12-02): office 편집기와 함께 GenOffice 원본에 든 글꼴을 '고치지 않은 그대로' 배포한다. 글꼴을 싣거나 더할 때는
// 저작권(재배포가 허용된 라이선스인지)에 문제가 없는지 주의한다. 그래서 허용 목록에는 GenOffice 빌드 결과에 든 글꼴 가운데
// vendor/genoffice(소스·그 node_modules)에 바이트가 똑같은 원본이 있는 것만 올린다.
//
//   node scripts/genoffice-fonts.mjs check    빌드 결과의 글꼴이 모두 허용 목록에 있는지(없으면 종료 코드 1 — GenOffice 판을 바꾼 뒤)
//   node scripts/genoffice-fonts.mjs write    허용 목록을 다시 만든다(원본이 없는 글꼴이 하나라도 있으면 쓰지 않는다)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GO = path.join(ROOT, 'vendor', 'genoffice');
const LIST = path.join(ROOT, 'scripts', 'genoffice-approved-fonts.json');
export const GENOFFICE_FONT_FILE = /\.(?:ttf|otf|ttc|otc|woff2?|eot|pf[abm]|fnt|fon)$/i;
// 배포 묶음 안에서 GenOffice 글꼴이 있어도 되는 자리는 scripts/font-distribution-policy.mjs 의 GENOFFICE_FONT_PLACES(그 밖의 같은 글꼴은 허용하지 않는다)
// 묶음에 실리는 GenOffice 빌드 결과(package-portable.mjs OFFICE_TREES·OFFICE_CLI_LAYOUT 과 같은 자리)
const TREES = ['integrations/genoffice/electron-host/dist', 'integrations/genoffice/web-docs/dist',
  ...['html', 'markdown', 'pdf', 'sheets', 'slides'].map((app) => `integrations/genoffice/web-apps/${app}/dist`),
  'vendor/genoffice/packages/cli/dist', 'vendor/genoffice/skills/genoffice'];
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const walk = (dir, visit) => { if (!fs.existsSync(dir)) return; for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p, visit); else if (e.isFile()) visit(p); } };
const rel = (from, p) => path.relative(from, p).split(path.sep).join('/');

function license(origin) {
  if (origin.startsWith('node_modules/katex/')) return 'OFL-1.1 (KaTeX)';
  if (/^node_modules\/pdfjs-dist\/standard_fonts\/Foxit/.test(origin)) return 'pdf.js standard_fonts/LICENSE_FOXIT';
  if (origin.startsWith('node_modules/pdfjs-dist/standard_fonts/')) return 'OFL-1.1 (pdf.js standard_fonts/LICENSE_LIBERATION)';
  return 'OFL-1.1 또는 Apache-2.0 — GenOffice 글꼴 README(apps/docs/src/renderer/fonts·packages/ui/src/fonts)';
}

export function scan() {
  const shipped = new Map();
  for (const tree of TREES) walk(path.join(ROOT, tree), (p) => {
    if (!GENOFFICE_FONT_FILE.test(p)) return;
    const bytes = fs.readFileSync(p); const h = sha(bytes);
    if (!shipped.has(h)) shipped.set(h, { bytes: bytes.length, paths: [] });
    shipped.get(h).paths.push(rel(ROOT, p));
  });
  // 원본: vendor/genoffice 의 소스와 node_modules(빌드 결과 dist·out·release·target 은 원본이 아니다)
  const origin = new Map();
  walk(GO, (p) => {
    if (!GENOFFICE_FONT_FILE.test(p)) return;
    const r = rel(GO, p);
    if (!r.includes('node_modules/') && /(^|\/)(dist|out|release|target)\//.test(r)) return;
    const h = sha(fs.readFileSync(p)); if (!origin.has(h)) origin.set(h, r);
  });
  return [...shipped].map(([h, v]) => ({ sha256: h, bytes: v.bytes, origin: origin.get(h) || null, shipped: v.paths }));
}

function main() {
  const mode = process.argv[2];
  if (!['check', 'write'].includes(mode)) { console.error('사용법: node scripts/genoffice-fonts.mjs check|write'); process.exit(2); }
  if (!fs.existsSync(path.join(GO, 'package.json'))) { console.error('vendor/genoffice 가 없습니다 — node scripts/prepare-genoffice.mjs 를 먼저'); process.exit(1); }
  const rows = scan();
  if (!rows.length) { console.error('GenOffice 빌드 결과에 글꼴이 없습니다 — node scripts/prepare-genoffice.mjs 를 먼저'); process.exit(1); }
  const orphan = rows.filter((r) => !r.origin);
  if (mode === 'write') {
    if (orphan.length) { console.error(`GenOffice 원본에 같은 바이트가 없는 글꼴 ${orphan.length}개 — 허용 목록에 올리지 않습니다:\n  ${orphan.map((r) => r.shipped[0]).join('\n  ')}`); process.exit(1); }
    const head = fs.existsSync(path.join(GO, '.git')) ? fs.readFileSync(path.join(GO, '.git', 'HEAD'), 'utf8').trim() : null;
    const commit = /^[0-9a-f]{40}$/.test(head || '') ? head : /GENOFFICE_COMMIT = '([0-9a-f]{40})'/.exec(fs.readFileSync(path.join(ROOT, 'scripts/prepare-genoffice.mjs'), 'utf8'))?.[1];
    const out = {
      format: 'cowork.genoffice-approved-fonts', schema: 1,
      authorization: '2026-12-02 사용자 승인: GenOffice(Apache-2.0) 원본에 든 글꼴 파일을 고치지 않은 그대로 office 편집기와 함께 배포한다(GenOffice 빌드 결과 안 자리만). 글꼴을 싣거나 더할 때는 저작권(재배포 허용 라이선스)에 문제가 없는지 주의한다.',
      genoffice: { repo: 'https://github.com/genspark-ai/genoffice', commit },
      places: 'integrations/genoffice/{electron-host,web-docs,web-apps/<앱>}/dist · vendor/genoffice-cli (scripts/font-distribution-policy.mjs GENOFFICE_FONT_PLACES)',
      fonts: rows.map((r) => ({ file: path.basename(r.origin), bytes: r.bytes, sha256: r.sha256, origin: r.origin, license: license(r.origin) }))
        .sort((a, b) => a.origin.localeCompare(b.origin)),
    };
    fs.writeFileSync(LIST, JSON.stringify(out, null, 2) + '\n');
    console.log(`${path.relative(ROOT, LIST)}: ${out.fonts.length}개(${(out.fonts.reduce((a, f) => a + f.bytes, 0) / 1e6).toFixed(1)}MB), GenOffice ${String(commit).slice(0, 10)}`);
    return;
  }
  const approved = new Set(JSON.parse(fs.readFileSync(LIST, 'utf8')).fonts.map((f) => f.sha256));
  const unknown = rows.filter((r) => !approved.has(r.sha256));
  if (unknown.length) {
    console.error(`허용 목록에 없는 GenOffice 글꼴 ${unknown.length}개(GenOffice 판이 바뀌었으면 원본을 확인한 뒤 write):\n  ${unknown.map((r) => `${r.shipped[0]}${r.origin ? '' : ' (GenOffice 원본에 같은 바이트 없음)'}`).join('\n  ')}`);
    process.exit(1);
  }
  console.log(`GenOffice 글꼴 ${rows.length}개 모두 허용 목록에 있음`);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
