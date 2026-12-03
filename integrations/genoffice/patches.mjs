// [hwpx-cowork] GenOffice 원본(vendor/genoffice — 정한 커밋 그대로)을 고치지 않고 빌드할 때만 덧대는 고침(2026-12-02).
// electron-host/build.mjs(esbuild — 메인 프로세스 묶음)·web-docs/build.mjs(vite — Docs 화면)가 같은 표를 쓴다.
// 고침마다 찾을 글(find)이 그 파일에 정확히 한 번 있어야 한다 — GenOffice 판이 바뀌어 자리가 사라지면 빌드를 멈춘다(조용히 빠지지 않게).
import path from 'node:path';

export const PATCHES = [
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
];

const norm = (p) => p.replace(/\\/g, '/');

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
      b.onLoad({ filter: /\.(ts|tsx)$/ }, async (a) => {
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
