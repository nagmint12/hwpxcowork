// [hwpx-cowork] GenOffice 원본(vendor/genoffice — 정한 커밋 그대로)을 고치지 않고 빌드할 때만 덧대는 고침(2026-12-02).
// electron-host/build.mjs(esbuild — 메인 프로세스 묶음 · 2026-12-30 부터 CLI 묶음 genoffice.cjs 도)·web-docs/build.mjs(vite — Docs 화면)·deploy/github-pages/build-office.mjs(웹판)가 같은 표를 쓴다.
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
  // ── 2026-12-30 PPT 버그 고침(1.0.0 — 플러그인 실험에서 찾은 것 가운데 오류만). 서버 AI 도구(CLI)·편집 화면(slides)·쪽 그림(slide-render)·웹판이 모두 이 표로 짓는다
  {
    id: 'pptx-find-replace-element-ref',
    file: 'packages/pptx-engine/src/index.ts',
    summary: "글 바꾸기(findReplace) — elementId 로 읽기가 알려 준 요소 이름('e_6')도 받는다(엔진 안의 번호만 견줘 '찾을 글이 없다'고 답하던 것)",
    // 다른 op 는 matchesElementRef 로 e_* 를 풀지만 이 함수만 열 때 매긴 번호(el.id)와 견줬다 → slides_read 가 준 id 를 그대로 주면 "was not found anywhere in the deck".
    // 'e_<번호>' 는 장마다 다시 매겨지므로 장 번호(slideIndex)와 함께일 때만 푼다(안내도 'with slideIndex'). 묶음 안 요소도 그 요소만 바꾼다.
    edits: [
      {
        find: '/**\n * Deck-wide replace (a match may span consecutive runs of a paragraph: the',
        replace: [
          "/** [hwpx-cowork] 2026-12-30 ReplaceOptions.elementId 가 가리키는 요소(묶음 안이면 child 도). 다른 op 와 같은 이름 규칙 — e_* 는 장을 정했을 때만 */",
          'function hwpxReplaceTarget(',
          '  slide: Slide,',
          '  ref: string,',
          '  onSlide: boolean,',
          '): { el: SlideElement; child?: SlideElement } | null {',
          '  const top = slide.elements.find((e) => e.id === ref || (onSlide && matchesElementRef(e, ref)))',
          '  if (top) return { el: top }',
          '  for (const el of slide.elements) {',
          "    if (el.type !== 'group') continue",
          '    const child = (el as GroupElement).children.find(',
          '      (c) =>',
          '        c.id === ref ||',
          '        (onSlide && (groupChildDurableId(el, c) === ref || matchesElementRef(c, ref))),',
          '    )',
          '    if (child) return { el, child }',
          '  }',
          '  return null',
          '}',
          '',
          '/**',
          ' * Deck-wide replace (a match may span consecutive runs of a paragraph: the',
        ].join('\n'),
      },
      {
        find: "import { ensureCreationId, matchesElementRef } from './identity'",
        replace: "import { ensureCreationId, groupChildDurableId, matchesElementRef } from './identity' // [hwpx-cowork] 2026-12-30 groupChildDurableId",
      },
      {
        find: '    for (const el of slide.elements) {\n      if (budget <= 0) break\n      if (opts.elementId != null && el.id !== opts.elementId) continue\n',
        replace: [
          "    // [hwpx-cowork] 2026-12-30 elementId 를 다른 op 처럼 푼다('e_6')",
          '    const only =',
          '      opts.elementId == null',
          '        ? null',
          '        : hwpxReplaceTarget(slide, opts.elementId, opts.slideIndex != null)',
          '    if (opts.elementId != null && !only) return',
          '    for (const el of slide.elements) {',
          '      if (budget <= 0) break',
          '      if (only && el !== only.el) continue',
          '',
        ].join('\n'),
      },
      {
        find: "        for (const child of (el as GroupElement).children) {\n          if (budget <= 0) break\n",
        replace: "        for (const child of (el as GroupElement).children) {\n          if (budget <= 0) break\n          if (only?.child && child !== only.child) continue // [hwpx-cowork] 2026-12-30\n",
      },
    ],
  },
  {
    id: 'pptx-layout-master-placeholder',
    file: 'packages/pptx-engine/src/layout.ts',
    summary: '레이아웃의 자리(개체 틀)에 좌표가 없으면 마스터의 자리를 쓴다 — PowerPoint 로 만든 덱에서 레이아웃으로 장을 더하면 제목·본문 자리가 사라지던 것',
    // PowerPoint 의 '제목 및 내용'·'제목만' 레이아웃은 제목·본문에 <a:xfrm> 을 적지 않고 마스터를 잇는다. 이 함수는 좌표가 없는 자리를 버려 새 장에 제목 자리가 없었다.
    // 읽을 때 쓰는 것과 같은 규칙(placeholder.ts resolvePlaceholderTransform — 종류·idx → idx → 종류 → 같은 무리)으로 마스터의 좌표를 얻는다. 좌표가 있는 레이아웃은 그대로다.
    edits: [
      {
        find: "import type { SlideDeck } from './types'\n",
        replace: "import type { SlideDeck } from './types'\nimport { parsePlaceholderMap, resolvePlaceholderTransform, type PlaceholderMap } from './placeholder' // [hwpx-cowork] 2026-12-30\n",
      },
      {
        find: '/** Parse all placeholder geometry from the layout XML (only non-functional placeholders with an xfrm) */\nexport function parseLayoutPlaceholders(xml: string): LayoutPlaceholder[] {\n',
        replace: [
          '/** [hwpx-cowork] 2026-12-30 그 레이아웃이 잇는 마스터의 자리 — 좌표를 적지 않은 자리가 있을 때만 읽는다(cache: 마스터마다 한 번) */',
          'export function hwpxMasterPlaceholders(',
          '  archive: PackageArchive,',
          '  layoutPath: string,',
          '  cache: Map<string, PlaceholderMap> = new Map(),',
          '): () => PlaceholderMap | undefined {',
          '  return () => {',
          "    const rel = [...archive.readRels(layoutPath).values()].find((r) => r.type.endsWith('/slideMaster'))",
          '    if (!rel) return undefined',
          '    const path = resolveTarget(layoutPath, rel.target)',
          "    if (!cache.has(path)) cache.set(path, parsePlaceholderMap(archive.readText(path) ?? ''))",
          '    return cache.get(path)',
          '  }',
          '}',
          '',
          '/** Parse all placeholder geometry from the layout XML (only non-functional placeholders with an xfrm; without one, the master placeholder\'s) */',
          'export function parseLayoutPlaceholders(',
          '  xml: string,',
          '  master?: () => PlaceholderMap | undefined, // [hwpx-cowork] 2026-12-30',
          '): LayoutPlaceholder[] {',
          '',
        ].join('\n'),
      },
      {
        find: '    if (!xfrmM) continue\n',
        replace: [
          '    if (!xfrmM) {',
          '      // [hwpx-cowork] 2026-12-30 좌표가 없는 자리는 마스터의 것(PowerPoint 와 같게)',
          '      const at = resolvePlaceholderTransform(undefined, master?.(), type, idx)?.offset',
          "      if (at?.cx && at.cy) results.push({ type, idx, x: at.x, y: at.y, cx: at.cx, cy: at.cy, hint: PH_HINT_MAP[type] ?? 'Click to add text' })",
          '      continue',
          '    }',
          '',
        ].join('\n'),
      },
      {
        find: '  return paths.map((path) => {\n',
        replace: '  const masters = new Map<string, PlaceholderMap>() // [hwpx-cowork] 2026-12-30\n  return paths.map((path) => {\n',
      },
      {
        find: '    const placeholders = parseLayoutPlaceholders(xml)\n',
        replace: '    const placeholders = parseLayoutPlaceholders(xml, hwpxMasterPlaceholders(archive, path, masters))\n',
      },
      {
        find: '    placeholders: parseLayoutPlaceholders(layoutXml),\n',
        replace: '    placeholders: parseLayoutPlaceholders(layoutXml, hwpxMasterPlaceholders(archive, layoutPath)),\n',
      },
    ],
  },
  {
    id: 'pptx-set-layout-master-placeholder',
    file: 'packages/pptx-engine/src/index.ts',
    summary: '장의 레이아웃 바꾸기 — 레이아웃에 좌표가 없는 제목·본문 자리도 더한다(위와 같은 까닭)',
    edits: [
      {
        find: "import { parseLayoutPlaceholders, placeholderSpXml, prepareInsertSlideWithLayout } from './layout'",
        replace: "import { hwpxMasterPlaceholders, parseLayoutPlaceholders, placeholderSpXml, prepareInsertSlideWithLayout } from './layout' // [hwpx-cowork] 2026-12-30",
      },
      {
        find: "  const layoutPhs = parseLayoutPlaceholders(opened.archive.readText(layoutPath) ?? '')\n",
        replace: "  const layoutPhs = parseLayoutPlaceholders(\n    opened.archive.readText(layoutPath) ?? '',\n    hwpxMasterPlaceholders(opened.archive, layoutPath), // [hwpx-cowork] 2026-12-30\n  )\n",
      },
    ],
  },
  {
    id: 'pptx-new-chart-defaults',
    file: 'packages/pptx-engine/src/chart-insert.ts',
    summary: '새 그래프 — 적지 않으면 PowerPoint 가 규격의 기본값으로 읽는 것(촘촘한 눈금 · 곡선 · 음수 막대는 흰색)을 PowerPoint 새 그래프의 값으로 적고, 색을 정한 선의 점도 그 색으로',
    // 규격의 기본값: majorTickMark·minorTickMark = cross, smooth = 1, invertIfNegative = 1. 화면 미리보기는 그렇게 그리지 않아 파일을 PowerPoint 로 열어야 보였다.
    // PowerPoint 가 새로 만드는 그래프는 눈금 없음 · 직선 · 음수도 제 색이다. 이 함수는 그래프 XML 을 새로 쓸 때(넣기 · 종류 바꾸기 · 편집 화면에서 고치기)만 쓴다 — 열기·읽기와 AI 의 setChart(원래 XML 을 지킨다 — office-objects.mjs)는 그대로다.
    edits: [
      {
        find: '  /** Doughnut hole size (percent, c:holeSize, default 50) */\n  holeSizePct?: number\n}\n',
        replace: '  /** Doughnut hole size (percent, c:holeSize, default 50) */\n  holeSizePct?: number\n  /** [hwpx-cowork] 2026-12-30 곡선으로 그릴 꺾은선 계열(있던 곡선 그래프를 다시 만들 때 — 기본은 모두 직선) */\n  hwpxSmooth?: boolean[]\n}\n',
      },
      {
        find: '  // Per-point <c:dPt> fills (schema position: after tx/spPr, before dLbls/cat/val)\n',
        replace: [
          '  // [hwpx-cowork] 2026-12-30 막대 = 음수도 제 색(invertIfNegative 0), 꺾은선 = 직선(smooth 0) — 적지 않으면 PowerPoint 는 반대로 읽는다',
          '  const hwpxLine = (i: number) =>',
          "    opts.kind === 'line' || (opts.kind === 'comboBarLine' && opts.series.length >= 2 && i === opts.series.length - 1)",
          "  const hwpxInvert = (i: number) => (/^(?:bar|combo)/.test(opts.kind) && !hwpxLine(i) ? '<c:invertIfNegative val=\"0\"/>' : '')",
          '  // Per-point <c:dPt> fills (schema position: after tx/spPr, before dLbls/cat/val)',
          '',
        ].join('\n'),
      },
      {
        find: '        `<c:dPt><c:idx val="${pi}"/><c:bubble3D val="0"/>` +\n',
        replace: '        `<c:dPt><c:idx val="${pi}"/>${hwpxInvert(i)}<c:bubble3D val="0"/>` +\n',
      },
      {
        find: "      txXml(ser.name, i) +\n      dPtXml(i) +\n",
        replace: "      txXml(ser.name, i) +\n      hwpxInvert(i) +\n      dPtXml(i) +\n",
      },
      {
        find: "`)}</c:val>` +\n      '</c:ser>'\n",
        replace: "`)}</c:val>` +\n      (hwpxLine(i) ? `<c:smooth val=\"${opts.hwpxSmooth?.[i] ? 1 : 0}\"/>` : '') +\n      '</c:ser>'\n",
      },
      {
        find: '  return injectSeriesColors(xml, opts)\n',
        replace: "  // [hwpx-cowork] 2026-12-30 축 눈금 없음 — PowerPoint 새 그래프와 같게(적지 않으면 주·보조 눈금이 모두 교차로 나온다)\n  return injectSeriesColors(\n    xml.replaceAll('<c:crossAx ', '<c:majorTickMark val=\"none\"/><c:minorTickMark val=\"none\"/><c:crossAx '),\n    opts,\n  )\n",
      },
      {
        find: '          ? `<c:spPr><a:ln w="28575">${fill}</a:ln></c:spPr>`\n',
        replace: '          ? // [hwpx-cowork] 2026-12-30 점에 색을 적지 않으면 점만 테마 색으로 남는다\n            `<c:spPr><a:ln w="28575">${fill}</a:ln></c:spPr><c:marker><c:spPr>${fill}<a:ln w="9525">${fill}</a:ln></c:spPr></c:marker>`\n',
      },
    ],
  },
  {
    id: 'pptx-edit-chart-smooth',
    file: 'packages/pptx-engine/src/index.ts',
    summary: '그래프를 편집 화면에서 고쳐 다시 만들 때 곡선이던 꺾은선은 곡선으로 둔다(위 고침이 새 꺾은선을 직선으로 적으므로)',
    edits: [
      {
        find: '    ...(holeSizePct != null ? { holeSizePct } : {}),\n  }\n  const workbookRId = writeChartWorkbook(opened, chartPath, opts)\n',
        replace: [
          '    ...(holeSizePct != null ? { holeSizePct } : {}),',
          '    // [hwpx-cowork] 2026-12-30',
          '    hwpxSmooth: series.map((_, i) =>',
          '      patch.switchRowCol ? !!existing.series[0]?.smooth : !!(existing.series[i] ?? existing.series[0])?.smooth,',
          '    ),',
          '  }',
          '  const workbookRId = writeChartWorkbook(opened, chartPath, opts)',
          '',
        ].join('\n'),
      },
    ],
  },
  {
    id: 'pptx-pie-palette',
    file: 'packages/pptx-engine/src/chart-insert.ts',
    summary: '새 원형·도넛 그래프의 colorScheme 을 조각마다 돌아가며 칠한다(계열 색 하나로 적어 PowerPoint 에서 모든 조각이 첫 색이던 것)',
    // 원형은 계열이 하나라 계열 색(c:ser/c:spPr)을 적으면 varyColors 가 켜져 있어도 PowerPoint 가 조각을 모두 그 색으로 그린다. 조각 색은 c:dPt 로 적는다. 따로 정한 조각 색(pointColors)이 앞선다.
    edits: [
      {
        find: "    const colors = opts.pointColors?.[i]\n    if (!colors) return ''\n",
        replace: [
          '    // [hwpx-cowork] 2026-12-30 원형·도넛의 팔레트는 조각마다',
          '    const palette = hwpxPieKind(opts.kind) && opts.colorScheme?.length ? opts.colorScheme : null',
          '    const colors = palette',
          "      ? Array.from({ length: rows }, (_, pi) => opts.pointColors?.[i]?.[pi] ?? palette[pi % palette.length]!.replace('#', '').slice(0, 6))",
          '      : opts.pointColors?.[i]',
          "    if (!colors) return ''",
          '',
        ].join('\n'),
      },
      {
        find: '/**\n * Per-series <c:spPr> solid colors, inserted at the CT_*Ser schema position\n',
        replace: '/** [hwpx-cowork] 2026-12-30 조각마다 색을 주는 종류 */\nconst hwpxPieKind = (kind: NewChartKind): boolean => kind === \'pie\' || kind === \'pie3D\' || kind === \'doughnut\'\n\n/**\n * Per-series <c:spPr> solid colors, inserted at the CT_*Ser schema position\n',
      },
      {
        find: '  const scheme = opts.colorScheme\n  if (!scheme?.length) return xml\n',
        replace: '  const scheme = opts.colorScheme\n  if (!scheme?.length || hwpxPieKind(opts.kind)) return xml // [hwpx-cowork] 2026-12-30 원형은 위에서 조각마다\n',
      },
    ],
  },
  {
    id: 'pptx-edit-pie-palette',
    file: 'packages/pptx-engine/src/index.ts',
    summary: '그래프를 고쳐 다시 만들 때도 원형·도넛의 색은 조각마다: 새로 준 팔레트가 전 조각 색보다 앞서고, 막대에서 바꾼 원형은 한 색이 되지 않게 테마 색으로',
    edits: [
      {
        find: '  const colorScheme =\n    patch.colorScheme ??\n    (existingColors.every((c): c is string => !!c) ? existingColors : undefined)\n',
        replace: [
          "  // [hwpx-cowork] 2026-12-30 원형·도넛: 새 팔레트를 주면 전 조각 색 대신 그것(이번에 따로 준 조각 색만 앞선다), 안 주면 원형이던 그래프의 계열 색만 조각에 남긴다",
          "  const hwpxPie = kind === 'pie' || kind === 'pie3D' || kind === 'doughnut'",
          '  // 막대로 바꾼 원형처럼 막대마다 모두 제 색이 있는 계열도 새 팔레트가 앞선다(그 색이 남으면 새 색이 보이지 않는다). 몇 개만 강조한 색은 남긴다',
          '  if (patch.colorScheme) {',
          '    pointColors = series.map((_, si) => {',
          '      const old = pointColors[si]',
          '      if (!hwpxPie && !(old && categories.length > 0 && categories.every((_c, pi) => old[pi] != null))) return old',
          '      const row: Array<string | undefined> = []',
          '      for (const [pi, c] of Object.entries(patch.pointColors?.[si] ?? {})) row[Number(pi)] = c ?? undefined',
          '      return row',
          '    })',
          "  } else if (hwpxPie && existing.kind === 'pie' && !patch.switchRowCol) {",
          '    existing.series.forEach((s, si) => {',
          '      if (!s.color) return',
          '      const row = (pointColors[si] ??= [])',
          '      categories.forEach((_, pi) => (row[pi] ??= s.color))',
          '    })',
          '  }',
          '  const colorScheme =',
          '    patch.colorScheme ??',
          '    (!hwpxPie && existingColors.every((c): c is string => !!c) ? existingColors : undefined)',
          '',
        ].join('\n'),
      },
    ],
  },
  {
    id: 'pptx-pie-legend-size',
    file: 'packages/pptx-render/src/build-chart.ts',
    summary: '원형·도넛 그래프 그리기 — 범례에 준 글자 크기로 그린다(막대·꺾은선과 같게)',
    // 원형만 범례를 그래프 기본 크기로 그렸다(막대·꺾은선은 model.legendPt). PowerPoint 는 어느 종류든 범례의 크기를 쓴다. 값 이름표의 기본 크기는 그대로 그래프 기본 크기다.
    edits: [
      {
        find: '    wedges: [],\n  }\n\n  const labelSizePx = ptToPx(chartTextPt(model), vp.scale)\n',
        replace: [
          '    wedges: [],',
          '  }',
          '',
          '  // [hwpx-cowork] 2026-12-30 범례의 글자 크기(c:legend/c:txPr sz) — 아래에서 labelSizePx 는 범례에만 쓴다',
          '  const hwpxTextPx = ptToPx(chartTextPt(model), vp.scale)',
          '  const labelSizePx = ptToPx(model.legendPt ?? chartTextPt(model), vp.scale)',
          '',
        ].join('\n'),
      },
      {
        find: '      const dlSize = dlPt ? ptToPx(dlPt, vp.scale) : labelSizePx * 0.9\n      const dlBold = ov?.text != null',
        replace: '      const dlSize = dlPt ? ptToPx(dlPt, vp.scale) : hwpxTextPx * 0.9 // [hwpx-cowork] 2026-12-30\n      const dlBold = ov?.text != null',
      },
      {
        find: '  const node = emptyChartNode(id, sourceId, box)\n  const labelSizePx = ptToPx(chartTextPt(model), vp.scale)\n  const labelColor = model.valAxis?.labelColor ?? chartLabelDefault(model)\n',
        replace: '  const node = emptyChartNode(id, sourceId, box)\n  const labelSizePx = ptToPx(model.legendPt ?? chartTextPt(model), vp.scale) // [hwpx-cowork] 2026-12-30 원형 대 원형의 범례도\n  const labelColor = model.valAxis?.labelColor ?? chartLabelDefault(model)\n',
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

/** esbuild 플러그인 — 해당 .ts 파일을 읽을 때 고침을 넣는다. want = 이 묶음에 넣을 고침만 고르기(기본 모두) */
export function esbuildPatchPlugin(goRoot, applied = new Set(), want = () => true) {
  const files = new Set(PATCHES.filter(want).map((p) => p.file));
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
        const ps = patchesFor(a.path, goRoot).filter(want);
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
