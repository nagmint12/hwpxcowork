// [hwpx-cowork] GenOffice 원본(vendor/genoffice — 정한 커밋 그대로)을 고치지 않고 빌드할 때만 덧대는 고침(2026-12-02).
// electron-host/build.mjs(esbuild — 메인 프로세스 묶음)·web-docs/build.mjs(vite — Docs 화면)가 같은 표를 쓴다.
// 고침마다 찾을 글(find)이 그 파일에 정확히 한 번 있어야 한다 — GenOffice 판이 바뀌어 자리가 사라지면 빌드를 멈춘다(조용히 빠지지 않게).
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PATCHES = [
  {
    id: 'pptx-transfer-default-ct-order',
    file: 'packages/pptx-engine/src/slide-transfer.ts',
    summary: '장 옮기기 — 원본 [Content_Types].xml 의 Default 가 ContentType 을 Extension 앞에 적어도 그림 종류를 가져온다(빠지면 PowerPoint 가 못 여는 파일)',
    // 2026-12-16 실측: 국립현대미술관 발표 양식(공공누리 제1유형)을 배운 skill 의 장 매크로를 넣자 PowerPoint 가 열지 못했다(E_FAIL).
    // 예시의 <Default ContentType="image/jpeg" Extension="jpg"/> 를 defaultContentType 정규식(Extension 다음 ContentType 차례만)이 놓쳐
    // 옮긴 ppt/media/image1.jpg 의 종류가 대상 덱에 생기지 않았다. 속성 차례는 XML 에서 뜻이 없다 — 두 차례 모두 읽는다.
    edits: [
      {
        find: "  return re.exec(ct)?.[1]\n}\n\nfunction defaultContentType",
        replace: [
          '  // [hwpx-cowork] 2026-12-16 ContentType 이 PartName 앞에 적힌 Override 도(속성 차례와 상관없이)',
          "  const hit = re.exec(ct)?.[1]",
          '  if (hit) return hit',
          "  const want = '/' + partPath",
          "  for (const m of ct.matchAll(/<Override\\b[^>]*>/g)) {",
          "    if (/\\bPartName=[\"']([^\"']+)[\"']/.exec(m[0])?.[1] === want) return /\\bContentType=[\"']([^\"']+)[\"']/.exec(m[0])?.[1]",
          '  }',
          '  return undefined',
          '}',
          '',
          'function defaultContentType',
        ].join('\n'),
      },
      {
        find: "  return new RegExp(`<Default[^>]*Extension=\"${ext}\"[^>]*ContentType=\"([^\"]+)\"`, 'i').exec(ct)?.[1]",
        replace: [
          '  // [hwpx-cowork] 2026-12-16 속성 차례와 상관없이(ContentType 이 앞이어도)',
          "  for (const m of ct.matchAll(/<Default\\b[^>]*>/gi)) {",
          "    if (m[0].toLowerCase().includes(' extension=\"' + ext.toLowerCase() + '\"')) return /\\sContentType=\"([^\"]+)\"/i.exec(m[0])?.[1]",
          '  }',
          '  return undefined',
        ].join('\n'),
      },
    ],
  },
  {
    id: 'docs-installed-localized-face',
    file: 'packages/font-metrics/src/resolve.ts',
    summary: 'Docs 글꼴 판단 — 한글·한자 이름으로 적힌 글꼴이 이 PC 에 설치돼 있으면 대체 글꼴 대신 그 글꼴로 조판(Windows Word 처럼)',
    // 사용자 보고 2026-12-02 'office 에서 내 PC 글꼴이 렌더링되지 않는다':
    // GenOffice Docs 의 글꼴 판단은 macOS Word 에 맞춰 한글·한자 이름으로 적힌 글꼴을 설치 목록에서 찾지 않는다(direct() 의 localizedName 제외).
    // 그래서 PC 에 있는 함초롬바탕·HY견고딕·KoPubWorld돋움체 같은 글꼴이 '없는 글꼴'로 바탕 대체가 됐다(Chromium 은 그 이름을 그대로 그린다).
    // Windows Word 는 지역 이름으로도 설치 글꼴을 찾는다 → 설치 목록이 그 이름을 정확히(이름표 nameID 1/16 모든 언어) 찾으면 그 글꼴로 조판한다.
    // Word 자체 글꼴(맑은 고딕·바탕·굴림 등 word-faces.json 에 있는 것)은 기존 규칙 그대로. 설치 목록은 화면 다리(web-docs/bridge-template.js fontMetrics)가 준다.
    edits: [
      {
        find: '/** null when the chain ends in a face the context has no metrics for */',
        replace: [
          '// [hwpx-cowork] 2026-12-02 한글·한자 이름으로 적힌 글꼴이 설치돼 있으면 그 글꼴(Windows Word 처럼). Word 자체 글꼴·macOS 목록(source system)은 제외',
          'function hwpxInstalledLocalized(key: string, display: string, ctx: ResolveContext): StoredFace | null {',
          '  if (!localizedName(key) || ctx.wordFace(key)) return null',
          '  const hit = ctx.installed(key)',
          "  if (!hit || hit.source !== 'installed') return null",
          '  return hit.family === key ? { ...hit, family: display } : hit',
          '}',
          '',
          '/** null when the chain ends in a face the context has no metrics for */',
        ].join('\n'),
      },
      {
        find: '    const found = batangAltNamed(key, hints) ? null : direct(key, display, ctx)',
        replace: [
          '    // [hwpx-cowork] 2026-12-02 설치된 지역 이름 글꼴이 먼저(altName 바탕 규칙은 macOS Word 의 것 — Windows Word 는 설치 글꼴을 쓴다)',
          '    const found =',
          '      (depth === 0 ? hwpxInstalledLocalized(key, display, ctx) : null) ??',
          '      (batangAltNamed(key, hints) ? null : direct(key, display, ctx))',
        ].join('\n'),
      },
    ],
  },
  {
    id: 'slides-system-family-index',
    file: 'apps/slides/src/main/fonts.ts',
    summary: 'Slides 글꼴 찾기 — 시스템 글꼴 폴더의 글꼴도 글꼴 이름표(모든 언어 이름)로 찾음(파일 이름이 글꼴 이름과 다른 PC 글꼴)',
    // GenOffice Slides 메인의 글꼴 찾기는 시스템 글꼴 폴더를 파일 이름으로만 찾고, 글꼴 이름표(모든 언어 이름) 색인은 Office·클라우드 같은
    // 전용 폴더에만 만든다 → 파일 이름이 글꼴 이름과 다른 PC 글꼴(H2GTRE.TTF = HY견고딕, HANBatang.ttf = 함초롬바탕,
    // 사용자 글꼴 폴더의 KoPubWorld Dotum Medium.ttf = KoPubWorld돋움체 Medium)이 '없는 글꼴'로 바탕·맑은 고딕 대체가 됐다.
    // 이름표 색인에 시스템 폴더 글꼴도 넣는다(파일마다 이름표만 읽는다 — 첫 빗나감 때 한 번). 찾은 글꼴은 시스템 글꼴이라 그리기는 CSS 이름(영문 이름)으로 그대로.
    edits: [
      {
        find: '      if (!this.isPrivate(path) || path.startsWith(EMBEDDED_FONT_DIR)) continue',
        replace: [
          '      // [hwpx-cowork] 2026-12-02 시스템 폴더 글꼴도 이름표로 찾는다(파일 이름 ≠ 글꼴 이름인 PC 글꼴) — 문서에 든 글꼴만 뺀다',
          '      if (path.startsWith(EMBEDDED_FONT_DIR)) continue',
        ].join('\n'),
      },
    ],
  },
  {
    id: 'slides-bold-in-name-face',
    file: 'apps/slides/src/main/fonts.ts',
    summary: "Slides 글꼴 그리기 — 이름 끝이 'Bold' 인 글꼴(KoPub돋움체 Bold 등)도 잰 글꼴 파일 그대로 그 이름으로 그림",
    // 사용자 보고 2026-12-07 'kopub돋움체 글꼴·글자 폭이 웹에서 정상인지': 'X Light'·'X Medium' 같은 굵기 이름 요청은 잰 글꼴 파일을 그 이름의
    // FontFace 로 등록해 그리는데(원본의 weightTargetOf 길), 'Bold' 는 굵게 표시(b=1)로만 온다고 보고 그 길에서 뺐다. 그래서 b=0 인
    // 'KoPub돋움체 Bold'·'KoPubWorld돋움체 Bold' 는 KoPub Bold 파일로 재고 이름표의 영문 이름('KoPubDotum Bold' — Windows 가 'KoPubDotum'
    // 굵은꼴로 묶어 그 이름으로는 못 찾음 → 맑은 고딕, 'KoPubWorldDotum' — 굵기 없이 → Medium)으로 그렸다. 잰 글꼴과 그린 글꼴이 달라 글자 사이가 벌어지거나 굵기가 틀렸다.
    // 요청 이름 끝이 Bold 이고(b=0) 찾은 글꼴이 실제 굵은꼴(OS/2 굵기 ≥ 600 이거나 이름표 이름에 bold)일 때만, 그 파일을 요청 이름으로 등록한다.
    edits: [
      {
        find: '    if (raw && registry.isPrivate(raw.path)) {',
        replace: [
          "    // [hwpx-cowork] 2026-12-07 'X Bold' 이름 요청(b=0)도 잰 굵은꼴 파일을 그 이름으로 그린다(Light·Medium 과 같게)",
          '    if (raw && !raw.substituted && !style.bold && /\\sbold$/i.test(style.fontFamily.trim()) && !registry.isPrivate(raw.path)) {',
          '      const os2B = (raw.font as { tables?: { os2?: { usWeightClass?: number } } }).tables?.os2?.usWeightClass',
          "      if ((typeof os2B === 'number' && os2B >= 600) || /bold/i.test(raw.family)) {",
          '        raw.family = style.fontFamily.trim()',
          '        privateFaces.set(`${raw.family}|0${style.italic ? 1 : 0}`, { family: raw.family, bold: false, italic: style.italic, path: raw.path, offset: raw.offset })',
          '      }',
          '    }',
          '    if (raw && registry.isPrivate(raw.path)) {',
        ].join('\n'),
      },
    ],
  },
  // ── 2026-12-07 PPTX 글 스타일(사용자 지시 '홈 리본에 스타일 모음… PPTX 파일 안에 저장') — 본체는 overlays/apps/slides/src/{main,renderer}/hwpx-text-styles.*
  {
    id: 'slides-text-styles-main',
    file: 'apps/slides/src/main/slides-main.ts',
    summary: 'Slides 메인 — 글 스타일 IPC(slides:hwpx-text-styles: 읽기·저장·선택 서식 읽기) 등록',
    edits: [
      {
        find: "import { registerAttachmentIpc } from './attachments-ipc'",
        replace: "import { registerAttachmentIpc } from './attachments-ipc'\nimport { registerHwpxTextStylesIpc } from './hwpx-text-styles' // [hwpx-cowork] 2026-12-07",
      },
      {
        find: 'export function registerSlidesIpc(): void {\n  if (ipcRegistered) return\n  ipcRegistered = true\n',
        replace: 'export function registerSlidesIpc(): void {\n  if (ipcRegistered) return\n  ipcRegistered = true\n  registerHwpxTextStylesIpc() // [hwpx-cowork] 2026-12-07 글 스타일\n',
      },
    ],
  },
  {
    id: 'slides-text-styles-preload',
    file: 'apps/slides/src/preload/index.ts',
    summary: 'Slides preload — window.slidesApi.hwpxTextStyles(글 스타일 IPC)',
    edits: [
      {
        find: "  applyTxn: (op: ApplyTxnOp) => ipcRenderer.invoke('slides:apply-txn', op),",
        replace: "  applyTxn: (op: ApplyTxnOp) => ipcRenderer.invoke('slides:apply-txn', op),\n  // [hwpx-cowork] 2026-12-07 글 스타일(main/hwpx-text-styles.ts)\n  hwpxTextStyles: (req: unknown) => ipcRenderer.invoke('slides:hwpx-text-styles', req),",
      },
    ],
  },
  {
    id: 'slides-text-styles-ctx',
    file: 'apps/slides/src/renderer/App.tsx',
    summary: 'Slides 화면 — 스타일 모음이 편집기 상태(선택·편집 중 글 상자)를 읽도록 ctxRef 를 건네줌',
    edits: [
      {
        find: "import * as styleActions from './style-actions'",
        replace: "import * as styleActions from './style-actions'\nimport { hwpxTextStylesCtx } from './hwpx-text-styles' // [hwpx-cowork] 2026-12-07",
      },
      {
        find: '  const onFormat = useCallback((cmd: FormatCmd) => styleActions.onFormat(cmd), [])',
        replace: '  hwpxTextStylesCtx.ref = ctxRef // [hwpx-cowork] 2026-12-07 홈 리본 스타일 모음이 같은 ActionCtx 로 적용\n  const onFormat = useCallback((cmd: FormatCmd) => styleActions.onFormat(cmd), [])',
      },
    ],
  },
  {
    id: 'slides-text-styles-ribbon',
    file: 'apps/slides/src/renderer/components/RibbonHomeTab.tsx',
    summary: "Slides 홈 리본 — '문단' 다음에 '스타일' 모음(적용·선택한 글로 만들기·고치기·지우기)",
    edits: [
      {
        find: "import { saveEditSelection } from '../TextEditOverlay'",
        replace: "import { saveEditSelection } from '../TextEditOverlay'\nimport { HwpxStylesGroup } from '../hwpx-text-styles' // [hwpx-cowork] 2026-12-07",
      },
      {
        find: "      <div className=\"ribbon-sep\" />\n      <Group label={t('ribbonGroupPanes')}>",
        replace: "      <div className=\"ribbon-sep\" />\n      <HwpxStylesGroup rb={rb} />\n      <div className=\"ribbon-sep\" />\n      <Group label={t('ribbonGroupPanes')}>",
      },
    ],
  },
  {
    id: 'pdf-no-auto-ocr',
    file: 'apps/pdf/src/renderer/App.tsx',
    summary: 'PDF 보기 — 문서를 열 때 글자 층 없는 쪽을 스스로 OCR 하지 않는다(수동 [보기] → 텍스트 인식 단추는 그대로)',
    // 사용자 지시 2026-12-21 '자동 OCR 끄기': PDF 를 '그대로 보기'로 올렸는데 OCR 이 적용돼 있었다.
    // GenOffice PDF 보기는 열 때마다 글자 층 없는 쪽을 서버 PC 의 Windows OCR(win-ocr.exe)로 읽고, 그 화면에서 저장하면
    // 읽은 글을 보이지 않는 글자 층으로 PDF 에 굽는다. 자동 시작만 빼고, 여는 효과의 상태 초기화·정리는 그대로 둔다.
    edits: [
      {
        find: '    if (!doc || sizes.length !== doc.numPages) return\n    startOcrPass(null)\n    return () => {',
        replace: '    if (!doc || sizes.length !== doc.numPages) return\n    // [hwpx-cowork] 2026-12-21 열 때 자동 OCR 하지 않는다(수동 텍스트 인식 단추만)\n    return () => {',
      },
    ],
  },
];

/** 원본에 없는 새 파일(덧붙임) — overlays/<GenOffice 상대 경로> 가 그 자리에 있는 것처럼 묶는다(그 파일의 import 는 GenOffice 자리 기준으로 풀린다) */
export const OVERLAY_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'overlays');
const OVERLAY_EXTS = ['', '.ts', '.tsx', '.css'];

const norm = (p) => p.replace(/\\/g, '/');

/** GenOffice 자리의 절대 경로 → 그 자리를 대신하는 overlays 파일(없으면 null). 원본에 같은 파일이 생기면 빌드를 멈춘다 */
export function overlayFor(absPath, goRoot) {
  const rel = norm(path.relative(goRoot, absPath));
  if (rel.startsWith('../') || path.isAbsolute(rel)) return null;
  const src = path.join(OVERLAY_DIR, rel);
  if (!existsSync(src)) return null;
  if (existsSync(absPath)) throw new Error(`[hwpx-cowork 덧붙임] ${rel} 이 GenOffice 원본에도 생겼습니다 — overlays 의 같은 파일과 겹칩니다`);
  return src;
}

/** 상대 import(확장자 없어도) → overlays 가 맡은 GenOffice 자리의 절대 경로 */
function resolveOverlay(spec, fromDir, goRoot) {
  if (!/^\.\.?\//.test(spec)) return null;
  const base = path.resolve(fromDir, spec);
  for (const ext of OVERLAY_EXTS) if (overlayFor(base + ext, goRoot)) return base + ext;
  return null;
}

/** 이 파일에 해당하는 고침들(GenOffice 뿌리 기준 상대 경로로 견준다) */
export function patchesFor(absPath, goRoot) {
  const rel = norm(path.relative(goRoot, absPath));
  return PATCHES.filter((p) => p.file === rel);
}

/** 고침을 적용한 글. 찾을 글이 정확히 한 번이 아니면 오류(빌드 멈춤) */
export function applyPatches(code, patches) {
  let out = code;
  for (const p of patches) {
    for (const e of p.edits) {
      const n = out.split(e.find).length - 1;
      if (n !== 1) throw new Error(`[hwpx-cowork 고침 ${p.id}] ${p.file} 에서 찾을 글이 ${n}번 있습니다(1번이어야 함) — GenOffice 판이 바뀌었으면 patches.mjs 를 다시 맞추세요`);
      out = out.replace(e.find, () => e.replace);
    }
  }
  return out;
}

/** 빌드가 끝난 뒤: 이 빌드에서 꼭 적용됐어야 하는 고침이 빠지지 않았는지 */
export function assertApplied(applied, ids) {
  const missing = ids.filter((id) => !applied.has(id));
  if (missing.length) throw new Error(`[hwpx-cowork] 적용되지 않은 고침: ${missing.join(', ')} — 묶음이 그 파일을 읽지 않았거나 경로가 바뀌었습니다`);
}

/** esbuild 플러그인 — 해당 .ts 파일을 읽을 때 고침을 넣는다 */
export function esbuildPatchPlugin(goRoot, applied = new Set()) {
  const files = new Set(PATCHES.map((p) => p.file));
  return {
    name: 'hwpx-genoffice-patches',
    setup(b) {
      b.onResolve({ filter: /^\.\.?\// }, (a) => {
        const hit = resolveOverlay(a.path, a.resolveDir, goRoot);
        return hit ? { path: hit } : undefined;
      });
      b.onLoad({ filter: /\.(ts|tsx|css)$/ }, async (a) => {
        const over = overlayFor(a.path, goRoot);
        if (over) {
          applied.add(`overlay:${norm(path.relative(goRoot, a.path))}`);
          const loader = a.path.endsWith('.tsx') ? 'tsx' : a.path.endsWith('.css') ? 'css' : 'ts';
          return { contents: readFileSync(over, 'utf8'), loader, resolveDir: path.dirname(a.path) };
        }
        if (!/\.(ts|tsx)$/.test(a.path)) return undefined;
        const rel = norm(path.relative(goRoot, a.path));
        if (!files.has(rel)) return undefined;
        const fs = await import('node:fs/promises');
        const ps = patchesFor(a.path, goRoot);
        const contents = applyPatches(await fs.readFile(a.path, 'utf8'), ps);
        for (const p of ps) applied.add(p.id);
        return { contents, loader: a.path.endsWith('.tsx') ? 'tsx' : 'ts' };
      });
    },
  };
}

/** vite(rollup) 플러그인 — 같은 고침을 transform 으로 */
export function vitePatchPlugin(goRoot, applied = new Set()) {
  const files = new Set(PATCHES.map((p) => p.file));
  return {
    name: 'hwpx-genoffice-patches',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!importer) return null;
      return resolveOverlay(source, path.dirname(importer.split('?')[0]), goRoot);
    },
    load(id) {
      const clean = id.split('?')[0];
      const over = overlayFor(clean, goRoot);
      if (!over) return null;
      applied.add(`overlay:${norm(path.relative(goRoot, clean))}`);
      return readFileSync(over, 'utf8');
    },
    transform(code, id) {
      const clean = id.split('?')[0];
      if (!/\.(ts|tsx)$/.test(clean)) return null;
      const rel = norm(path.relative(goRoot, clean));
      if (!files.has(rel)) return null;
      const ps = patchesFor(clean, goRoot);
      const out = applyPatches(code, ps);
      for (const p of ps) applied.add(p.id);
      return { code: out, map: null };
    },
  };
}
