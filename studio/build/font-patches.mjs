import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FONT_SELECTION_PATCHES } from './font-selection-patches.mjs';

const localFaces = fileURLToPath(new URL('../fonts/exact-local-faces.ts', import.meta.url)).replaceAll('\\', '/');
// 설치 글꼴의 PostScript 이름 → 한국어 이름(이름표에서 뽑은 표 — local-font-korean-names.json 의 _about)
const KOREAN_FONT_NAMES = JSON.parse(fs.readFileSync(new URL('./local-font-korean-names.json', import.meta.url), 'utf8')).names;

// Supply exact local faces before the existing, awaited font preparation.
// This changes no document font declarations, metrics policy, LineSegs or WASM.
export const FONT_PATCHES = [
  ...FONT_SELECTION_PATCHES,
  {
    id: 'exact-local-face-import', file: 'src/core/font-loader.ts',
    why: 'CSS 가족명과 다른 HWP 전체 글꼴명은 local(fullName/PostScriptName)으로 확인한다',
    anchor: 'type FontEntry = ProjectedWebFontEntry;',
    replace: () => `import { isExactLocalFaceName, loadExactLocalFaces, setDocumentFontNames } from ${JSON.stringify(localFaces)};
import { getLocalFontRecords, getLocalFontState } from './local-fonts.ts';
type FontEntry = ProjectedWebFontEntry & { weight?: string; style?: string };`,
  },
  {
    id: 'exact-local-faces-before-webfonts', file: 'src/core/font-loader.ts',
    why: '첫 화면 측정 전에 설치된 KoPubWorld·나눔바른고딕의 요청 굵기를 확정한다',
    anchor: '  detectOSFonts(detectionNames);',
    replace: () => `  setDocumentFontNames(docFonts ?? []);
  detectOSFonts(detectionNames.filter(name => !isExactLocalFaceName(name)));
  const exactTargets = [...(docFonts ?? []), ...(docFonts ?? []).flatMap(name => projectedSubstituteTargets(name).map(target => target.face))];
  const clientFontRecords = getLocalFontRecords();
  const clientFontNames = new Set(clientFontRecords.filter(record => record.detectionSource === 'local-font-access')
    .flatMap(record => record.aliases).map(normalizeFontFamily));
  // [hwpx-cowork] 2026-11-27: 저장한 Local Font Access 목록이 권위이면 표시 정책은 폭 탐지만으로 찾은 글꼴을 '확인 안 됨'으로 버린다.
  // 그 목록에 없는 문서 글꼴(예: 목록을 만든 뒤 보이게 된 한/글 동봉 한컴 윤고딕 240)도 정확한 local() 로 확인해야 Noto 로 떨어지지 않는다.
  // 실패한 local() 은 등록하지 않으므로 폭 탐지의 헛것(LastResort)은 여전히 원본이 되지 않는다.
  const clientCatalogAuthority = getLocalFontState().stored && getLocalFontState().source === 'local-font-access';
  for (const name of await loadExactLocalFaces(exactTargets.filter(name => clientFontNames.has(normalizeFontFamily(name))
    || (!isRegisteredFontFamily(name) && (!isDetectedOSFont(name) || clientCatalogAuthority))), undefined, clientFontRecords)) {
    detectedOSFonts.add(name);
    detectedOSFontFamilies.add(normalizeFontFamily(name));
  }`,
  },
  {
    id: 'local-font-catalog-targets-import', file: 'src/core/local-fonts.ts',
    why: '현재 문서의 사용 글꼴과 KoPub 한영 별칭으로 파일 읽기 대상을 제한한다',
    anchor: "import { REGISTERED_FONTS } from './font-loader.ts';",
    replace: a => `${a}\nimport { catalogKoreanFaceName, exactLocalFaceNames, getDocumentFontNames } from ${JSON.stringify(localFaces)};`,
  },
  {
    id: 'local-font-catalog-lazy-signature', file: 'src/core/local-fonts.ts',
    why: '전체 설치 목록의 이름 테이블을 읽지 않고 문서 후보를 명시적으로 받는다',
    anchor: 'async function collectLocalFontRecords(fontDataList: readonly FontData[]): Promise<LocalFontRecord[]> {',
    replace: () => `async function collectLocalFontRecords(fontDataList: readonly FontData[], candidateFamilies: readonly string[]): Promise<LocalFontRecord[]> {
  const requested = new Set(candidateFamilies.flatMap(name => [name, ...exactLocalFaceNames(name)]).map(normalizeFontAlias));`,
  },
  {
    id: 'local-font-catalog-lazy-name-tables', file: 'src/core/local-fonts.ts',
    why: '목록에는 FontData 메타데이터만 사용하고 현재 문서가 요청한 face만 SFNT 별칭을 보강한다',
    anchor: "      records[index] = makeLocalFontRecord(fontData, await readSfntFontNames(fontData), 'local-font-access');",
    replace: () => `      const metadata = makeLocalFontRecord(fontData);
      const needed = metadata?.aliases.some(name => requested.has(normalizeFontAlias(name))) ?? false;
      // [hwpx-cowork] 2026-12-15 목록의 나머지 글꼴은 파일을 읽지 않고 아는 한국어 이름만 더한다(굴림체·맑은 고딕 …)
      records[index] = needed
        ? makeLocalFontRecord(fontData, await readSfntFontNames(fontData), 'local-font-access')
        : (knownKoreanFontNames(fontData) ? makeLocalFontRecord(fontData, knownKoreanFontNames(fontData), 'local-font-access') : null) ?? metadata;`,
  },
  // [hwpx-cowork] 2026-12-15 사용자 보고: 로컬 글꼴 감지를 허락해도 목록에 '굴림체'가 없었다. 브라우저(Local Font Access)는 영어 이름
  // ('GulimChe')만 주고 한국어 이름은 글꼴 파일의 이름표에만 있는데, 이름표는 문서가 쓰는 글꼴만 읽는다(위 lazy 패치). 모든 파일을
  // 읽어 보니 이 PC(659개·약 2GB)에서 약 250개를 읽은 뒤 브라우저가 NotReadableError 로 읽기를 거절했다(편집기가 이미 든 글꼴과
  // 함께 blob 저장 한도) → 읽지 않고, 설치 글꼴 이름표에서 미리 뽑은 표(studio/build/local-font-korean-names.json)로 한국어 이름을 더한다.
  {
    id: 'local-font-catalog-known-korean-names', file: 'src/core/local-fonts.ts',
    why: '파일을 읽지 않은 설치 글꼴에도 아는 한국어 이름(이름표에서 뽑은 표)을 별칭·표시 이름으로 더한다',
    anchor: 'async function collectLocalFontRecords(',
    replace: a => `// var: 저장 목록 정리(normalizeLocalFontRecords)가 이 줄보다 먼저 불려도 TDZ 오류 없이 '모름'이 되게
var KNOWN_KOREAN_FONT_NAMES: Record<string, readonly [string, string]> | undefined = ${JSON.stringify(KOREAN_FONT_NAMES)};
function knownKoreanFontNames(fontData: Pick<FontData, 'postscriptName'>): SfntFontNames | null {
  const known = fontData.postscriptName ? KNOWN_KOREAN_FONT_NAMES?.[fontData.postscriptName] : undefined;
  if (!known) return null;
  return { families: known[0] ? [known[0]] : [], fullNames: known[1] ? [known[1]] : [], postscriptNames: [], styles: [] };
}

${a}`,
  },
  {
    id: 'local-font-catalog-document-coverage', file: 'src/core/local-fonts.ts',
    why: '수동 목록 갱신 시 현재 문서 후보를 제한적인 존재 검사에도 전달한다',
    anchor: '    ...(options.candidateFamilies ?? []),',
    replace: () => '    ...(options.candidateFamilies ?? getDocumentFontNames()),',
  },
  {
    id: 'local-font-catalog-document-only-reads', file: 'src/core/local-fonts.ts',
    why: '이전에 열었던 문서의 후보를 현재 문서의 파일 읽기 범위로 누적하지 않는다',
    anchor: '    const enumeratedRecords = await collectLocalFontRecords(fontDataList);',
    replace: () => '    const enumeratedRecords = await collectLocalFontRecords(fontDataList, options.candidateFamilies ?? getDocumentFontNames());',
  },
  {
    id: 'bundled-noto-bold-face', file: 'src/core/font-loader.ts',
    why: '미설치 환경에서도 Noto Sans KR의 진하게 표시는 번들 Bold 파일을 쓴다',
    anchor: 'const FONT_LIST: readonly FontEntry[] = FONT_RULE_WEBFONT_ENTRIES;',
    replace: () => `const FONT_LIST: readonly FontEntry[] = [
  ...FONT_RULE_WEBFONT_ENTRIES,
  { name: 'Noto Sans KR', file: 'fonts/NotoSansKR-Bold.woff2', format: 'woff2', weight: '700', ruleId: 'cowork.noto-bold' },
];`,
  },
  {
    id: 'webfont-key-includes-weight', file: 'src/core/font-loader.ts',
    why: '같은 가족 이름의 보통·진하게 등록 상태를 구분한다',
    anchor: "return [normalizeFontFamily(entry.name), entry.file, entry.format ?? 'woff2', entry.unicodeRange ?? ''].join('\\u0000');",
    replace: a => a.replace("entry.unicodeRange ?? ''", "entry.unicodeRange ?? '', entry.weight ?? '400', entry.style ?? 'normal'"),
  },
  {
    id: 'webfont-css-weight', file: 'src/core/font-loader.ts',
    why: 'CSS도 FontFace와 같은 굵기 정보를 사용한다',
    anchor: 'font-display: swap;${ur}',
    replace: () => "font-display: swap; font-weight: ${f.weight ?? '400'}; font-style: ${f.style ?? 'normal'};${ur}",
  },
  {
    id: 'webfont-api-weight', file: 'src/core/font-loader.ts',
    why: 'Noto Bold 파일을 보통 굵기로 잘못 등록하지 않는다',
    anchor: "new FontFace(entry.name, `url(${entry.file}) format('${fmt}')`)",
    replace: a => a.slice(0, -1) + ", { weight: entry.weight ?? '400', style: entry.style ?? 'normal' })",
  },
  {
    id: 'local-font-catalog-known-korean-names-stored', file: 'src/core/local-fonts.ts',
    why: '이미 저장된 감지 목록(영어 이름만)을 읽을 때도 아는 한국어 이름을 더한다 — 다시 감지하지 않아도 목록이 한글 이름',
    anchor: `      style: typeof data.style === 'string' ? data.style : '',
    }, {
      families: [],
      fullNames: [],`,
    replace: () => `      style: typeof data.style === 'string' ? data.style : '',
    }, {
      families: knownKoreanFontNames({ postscriptName: typeof data.postscriptName === 'string' ? data.postscriptName : '' })?.families ?? [],
      fullNames: knownKoreanFontNames({ postscriptName: typeof data.postscriptName === 'string' ? data.postscriptName : '' })?.fullNames ?? [],`,
  },
  // [hwpx-cowork] 2026-12-30 사용자 신고(글꼴을 바꿔도 안 바뀜): 이름표에 한국어 가족 이름만 있고 전체 이름은 영어인 글꼴(페이퍼로지 —
  // 가족 '페이퍼로지', 전체 'Paperlogy 7 Bold')은 문서가 쓰는 굵기들이 목록에서 '페이퍼로지' 하나로 합쳐져 굵기를 고를 수 없었다 →
  // 설치 글꼴 목록(installed-local-faces.json)에 오른 그 face 의 한국어 이름('페이퍼로지 7 Bold' — 문서·엔진 폭 표와 같은 이름)을 먼저 쓴다. 이름을 지어내지 않는다.
  {
    id: 'local-font-display-name-keeps-weight', file: 'src/core/local-fonts.ts',
    why: '한국어 가족 이름만 있는 글꼴도 굵기마다 따로 목록에 보인다',
    anchor: `    ?? families.find(name => HANGUL_RE.test(name))
`,
    replace: a => `    ?? fullNames.map(name => catalogKoreanFaceName(name)).find(Boolean)
${a}`,
  },
  // [hwpx-cowork] 2026-12-15 같은 보고: 글꼴 메뉴의 '시스템' 목록은 대체 웹 글꼴이 등록된 이름(굴림체 → D2Coding 등, REGISTERED_FONTS)을
  // 뺐다 — 이 PC 에 실제로 설치된 굴림체·바탕체·궁서까지 숨었다. 메뉴에는 설치된 글꼴을 모두 보인다('모두'는 같은 이름을 한 번만).
  {
    id: 'font-menu-system-includes-installed-substituted', file: 'src/ui/toolbar.ts',
    why: "글꼴 메뉴 '시스템'은 대체 웹 글꼴이 있는 이름이어도 설치된 글꼴이면 보인다",
    anchor: "        return getLocalFonts().map(name => ({ value: name, label: name }));",
    replace: () => "        return getLocalFonts({ includeRegistered: true }).map(name => ({ value: name, label: name }));",
  },
  {
    id: 'font-menu-all-includes-installed-substituted', file: 'src/ui/toolbar.ts',
    why: "글꼴 메뉴 '모두'도 같은 설치 글꼴 목록을 쓴다",
    anchor: "          ...getLocalFonts().map(name => ({ value: name, label: name })),",
    replace: () => "          ...getLocalFonts({ includeRegistered: true }).map(name => ({ value: name, label: name })),",
  },
];
