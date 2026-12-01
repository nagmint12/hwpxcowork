# vendor/ — 외부 소스(독자 개선)

## vendor/rhwp — 2026-11-10 부터 rhwp v0.9.0 + 우리 fork 병합(브랜치 `merge-090`), 2026-10-27 부터 독자 개선

- 지금(2026-11-10~): rhwp v0.9.0 에 우리 fork 를 git 3-way 병합한 저장소. 원격 `origin` = https://github.com/edwardkim/rhwp(읽기 전용, push 없음),
  브랜치 `merge-090`. 경위·다음 판 받는 법: `docs/RHWP_0.9.0_UPGRADE_2026-11-09.md` §5. 아래 첫 항목들은 0.8.7 시절 기록이다.
- 처음 출처: https://github.com/edwardkim/rhwp (MIT, Edward Kim) · 태그 `v0.8.7` · 커밋 `1a76570e833917d15817415a53c09ad61ab3203f`
- 2026-10-22 에 한 번 내려받아 고정했고(그때는 GitHub 원격을 지웠다 — 0.9.0 병합 때 다시 붙임), **2026-10-27 부터 우리가 직접 고친다**(사용자 결정 — rhwp 를 독자적으로 개선).
- 받은 경로(sparse checkout): `rhwp-studio/`(편집기 TS 소스), `npm/editor/`(호스트 SDK), `npm/hwpctrl-ocx/`(hwpctrl 플러그인), `assets/fonts/`(웹 글꼴), `src/`·`crates/`(Rust 엔진 소스), 루트 파일들(LICENSE, THIRD_PARTY_LICENSES.md, Cargo.* 등). 빌드에 필요해 2026-10-27 에 같은 커밋에서 `saved/blank2010.hwp`(새 문서 틀, `include_bytes!`)를 더 받았다.
- `pkg/` — WASM 엔진 빌드 결과(rhwp.js, rhwp_bg.wasm, *.d.ts, `cowork-engine.json` = 빌드 시각·프로필·고친 파일). `npm run build:engine` 이 만든다. 원본 저장소의 .gitignore 대상이라 git 에는 안 보인다. 원래 npm 배포본 `@rhwp/core@0.8.7` 의 pkg 는 `old/backups/rhwp_pkg_npm_0.8.7_2026-10-27/`.
- `rhwp-studio/node_modules/` — 빌드 도구(vite, typescript 등). `rhwp-studio/package-lock.json` 그대로 `npm ci` 로 설치.

### 고치는 법

- 2026-11-26 원격 클립보드·구역 편집: HTML 본문 표의 쪽 분할(CELL, 셀 안 표와 소속 구분), fixed-layout 명시 열 폭,
  하이퍼링크의 필드 ID/UTF-16 길이·저장 왕복을 엔진에서 바로잡았다. 편집기는 hwpjson 또는 HTML+RTF의 용지를 가져오고,
  본문 교차 구역 편집을 허용한다. 제품의 Python/OS 클립보드 보조는 제거했다. 실제 한/글 2022 Copy → Chromium Ctrl+V,

- Rust 엔진: `vendor/rhwp/src` 를 직접 고치고 자리마다 `// [hwpx-cowork]` 주석(왜·한글 실측 근거)을 단다. 바뀐 것은 `git -C vendor/rhwp diff`.
- 빌드: `npm run build:engine`(release, LTO — 수 분) 또는 `npm run build:engine -- --fast`(release-test — 약 2분) → `vendor/rhwp/pkg` → `npm run build:studio` → `studio/dist/`.
  - 필요 도구: rustup(툴체인은 `rust-toolchain.toml` 고정 1.93.1 + wasm32-unknown-unknown), `cargo install wasm-bindgen-cli --version 0.2.127 --locked`(Cargo.lock 의 wasm-bindgen 과 같은 판).
  - `Cargo.toml` 은 스냅샷에 없는 workspace 멤버(tools/·bindings/)와 `vendor/svg2pdf` patch(네이티브 PDF 전용)를 주석으로 뺐다. `Cargo.lock` 은 그에 맞춰 cargo 가 정리했다.
  - 단위 시험(`cargo test`)은 스냅샷에 없는 samples/·tests/ 자료를 `include_bytes!` 로 읽어 컴파일되지 않는다 — 조판 회귀는 `npm run test:layout`(한글 PDF 줄 기준)으로 본다.
- 편집기 TS 쪽은 `studio/`(cowork 통합 층)도 계속 쓴다: 빌드 설정(`scripts/build-studio.mjs`), 빌드 시점 패치(`studio/build/patches.mjs`, 기준 글이 없으면 빌드 실패), studio 플러그인(`studio/plugin/`). 패치 기준 글만 확인: `node scripts/build-studio.mjs --check`.

### 2026-11-24 개체 차지 상자(옆·위·아래 캡션, 바깥 여백)와 글자처럼 표 줄의 위 간격 (23:41 운영 편집기 반영, 엔진 `e46f187139`, WASM `033edf2a`)

반영: `py -3.11 -B artifacts/engine-merge-20261124/publish-night.py publish`(로컬·공개 주소 파일 92개 대조, `release-night.json`), 되돌리기 `… publish-night.py rollback`(이전 운영 WASM `d8d2219e`·merge-090 `545cf6e3fa`). 확인(릴리스 WASM `033edf2a…`): 한/글 기준 회귀 29,949건 — 같은 재기 도구로 운영 대비 20261104 의 228건이 '같음'으로 바뀌고 나빠진 판정 0, newOrWorse 32·38 그대로 / `npm run test:rhwp091` 7묶음 통과(알려진 차이 1) / `tests/layout_fidelity.test.mjs` 10/10(운영 엔진은 새 시험 둘 실패) / `tests/layout_*` 279/280(남은 1개는 운영에서도 나는 기존 실패) / 편집 차례 403문서 조판 기억 검증 불일치 0 / 반영 뒤 Rust lib 3,877 통과·57 실패·12 제외(실패 57개 이름이 기준 목록과 같음 — 새 실패 0). 검증 자료 `artifacts/engine-merge-20261124/check5/`.

한/글 2022 에서 개체가 차지하는 상자 = 안쪽 크기 + 바깥 여백 네 변 + 캡션(옆 캡션은 폭에, 위·아래 캡션은 높이에)이고, 정렬은 이 상자로 하며 개체는 상자에서 바깥 여백(왼 캡션이면 캡션 폭 + 간격도)만큼 들어가 그린다. 문단 첫 줄은 쪽·단 맨 위에서도 문단 위 간격 아래에 놓인다.

- 옆 캡션(시험지 `tests/fixtures/layout/probe_objects_captalign*`): 가운데 정렬 문단의 글자처럼 그림·표, 단 기준 가운데·오른쪽 자리차지 그림·표가 캡션 폭 + 간격(8503 + 850)을 넣은 상자로 정렬된다(오른 캡션 그림 x 201·표 194px, 왼 캡션 326·319px). 왼 캡션이면 개체는 캡션 뒤(양쪽 정렬 줄 시작 + 8503 + 850 = 238px). 글자처럼 표·그림의 줄 나눔 폭, 그리기 자리, 저장 줄 펜 모두 같은 폭(`composer::tac_caption_extra_width_hu`)을 쓴다. 글자처럼 도형·묶음은 구성(`inline_shape_width_hu`)이 이미 넣고 있어 그리기에서 다시 더하지 않는다(rhwp 0.9.1 비교 묶음 `tac-side-caption-isolated`: 묶음 x 83·캡션 484px).
- 위·아래 캡션과 바깥 여백(시험지 `probe_objects_capvalign*`, 새로 잼): 쪽 기준 세로 가운데 표는 아래 캡션 532px·위 캡션 556px, 쪽 아래 + 위 캡션 표의 아래끝 = 본문 아래끝 1009px(종전 엔진: 캡션을 빼고 정렬해 가운데는 12px 아래, 아래 정렬은 본문 밖 1033px). 단 기준 가운데 자리차지 표 + 바깥 왼 1700·오른 850 + 옆 캡션은 200px(종전 194.5 — 여백을 상자에서 뺐다). 그림은 같은 규칙을 이미 따르고 있었다.
- 위 간격: 저장 줄 없는 'TAC 표 줄 + 글 줄' 문단의 계산 개체 줄은 쪽·단 맨 위에서도 위 간격 아래에서 시작하고(종전 가드 제거), 한/글이 저장한 같은 꼴 문단이 다음 쪽·단 첫머리로 넘어가 첫 줄 vpos 가 위 간격과 같으면 그 간격을 둔다(`float_placement::stored_opening_object_line_top_spacing` — 조판·그리기가 같은 기록을 쓴다). 한/글 기준 회귀 20261104 W 'straddle'·'textPrev'(위 간격 830): 표 줄 vertpos 830, 글 줄 31710, 다음 문단 33690.
- 시험 도구 고침: `scripts/layout-regression.mjs` 의 앵커 줄 재기에서 투명 래퍼(1×1 표)의 안쪽 표는 래퍼 Cell 상자 위끝으로 잰다. 종전에는 안쪽 표 위끝을 줄 위끝으로 읽어, 엔진 래퍼 위끝(23763)이 한/글 첫 줄(23760)과 같은데도 `anchor-y +280~283` 으로 셌다(운영 엔진에도 132건, Neon 반영 뒤 240건). 판정 기준·허용치는 그대로다.

### 2026-11-24 같은 본문 문단에 붙은 표·그림의 겹침과 다음 글줄

한 단의 빈 본문 줄에서 뒤 개체의 본문 제한이 켜져 있고 양쪽 모두 겹침을 불허하면, 앞 개체의 실제 외곽 아래까지 내린다. 표는 칸 격자의 폭을 사용하고, 위치는 문서 제어 순서로 결정한다. 겹친 그림을 표시하는 순서는 `zOrder`를 사용한다.

한/글 2022 12.0.0.3146과 로컬 검증 WASM `8bde12be`를 비교했다. 42문서의 다음 글줄 위치는 수정 전 23개, 수정 후 42개가 재저장 좌표와 맞았다. 개체 간 위끝 차이를 96dpi 색 경계와 대조하면 39개가 같고 3개는 1~2px 차이다. 쪽 경계, 다단, 캡션 있는 개체는 이 수정 범위 밖이다. 회귀 입력은 `tests/fixtures/layout/sibling-objects-20261124/`에 있다.

### 2026-11-24 저장 줄이 없는 HWPX의 본문·표 흐름 (21:19 운영 편집기 반영, WASM `d8d2219e`)

단독 검증 빌드 `3c5562fe`의 변경 전체가 커밋 `f68a983b46`에 들어갔다. 운영 빌드 `431423e971`은 이 커밋과 쪽 끝에서 마지막 줄이 들어가는지 판단하는 수정을 함께 담았다. 한/글 회귀 29,949건의 결과가 단독 후보와 같았다. 로컬·공개 주소의 편집기와 엔진 패키지에서 받은 WASM의 SHA-256이 운영 배포 기록과 일치했다. [운영 배포 기록](../artifacts/engine-merge-20261124/release-astra.json) · [운영 빌드 검증](../artifacts/engine-merge-20261124/V2/summary.json)

글이 있는 문단에 붙은 긴 표는 현재 쪽에 들어가는 행부터 배치한다. 같은 빈 문단에 붙은 여러 표는 가로 범위가 겹칠 때만 아래로 쌓는다. 공백 줄이나 뒤 본문은 실제 줄 높이가 표 위 틈에 들어가면 거기서 시작한다. 표가 나뉘어도 마지막 글줄의 문단 아래 간격은 한 번만 적용한다.

비교 기준은 한/글 2022(12.0.0.3146)의 실제 물리 쪽 번호, 다시 저장한 HWPX의 본문 첫 줄 위치, 96dpi 쪽 그림에서 잰 표 경계다. 엔진 쪽에서는 같은 원본을 편집용으로 열어 각 쪽의 렌더 트리를 읽었다. 합성 문서와 한/글 기준값은 `tests/fixtures/layout/body-table-flow-20261124/`에 있다.

- 줄 정보가 없는 실문서는 직전 운영 WASM `8eb94b4b`에서 128쪽, 후보 `3c5562fe`에서 한/글과 같은 127쪽이다. 글이 있어 첫 줄을 대조한 본문 513개 문단 중 쪽이 맞은 문단은 238개에서 506개로, 같은 쪽이면서 첫 줄의 세로 위치도 113 HWPUNIT(약 1.5px) 이내인 문단은 141개에서 413개로 늘었다. 기존에 두 조건을 만족한 문단은 모두 계속 맞았고, 후보는 513개 문단을 모두 그렸다.
- 페이지 경계에 걸친 긴 표 6개에서 마지막 열의 행 조각 70개를 추적했다. 같은 쪽에서 확인한 행 조각은 44개에서 70개로 늘었다. 후보의 51개는 위·아래 경계도 각각 1.5px 이내였다. 빈 첫 문단도 행의 첫 줄로 세고 셀 안 여백까지 들어가는 경우에 앞쪽 조각의 공간을 예약했다. 다음 쪽에서는 이미 배치한 줄과 높이를 차감한다.
- 한 쪽에 들어간 표 뒤에 글이 이어지면 마지막 글줄의 문단 아래 간격을 다음 본문의 쪽 계산에 반영한다. 실문서의 여섯 줄 문단이 이전에는 두 쪽에 5줄과 1줄로 나뉘었고, 후보에서는 한/글과 같이 4줄과 2줄로 나뉘었다. 표의 마지막 행이 앞쪽 조각에서 끝날 때 뒤 글줄이 누락되던 별도 경계도 수정했다. 단·문단 기준 가로 배치 44개에서 뒤 글이 한 번씩 나온 사례는 38개에서 44개로 늘었다. 그중 39개는 한/글과 같은 쪽이었다.
- 실문서에 남은 차이는 첫 줄의 쪽이 다른 7개 문단과, 쪽은 같지만 세로 위치가 허용 범위 밖인 93개 문단이다. 셀 안의 긴 문단에 ‘문단 보호’를 지정한 별도 경계 시험에서는 10개 중 6개에서 표 경계나 뒤 본문 위치가 한/글과 달랐다. 이 차이는 이전 운영 엔진에서도 재현됐다.
- 같은 실문서를 한/글에서 다시 저장해 줄 정보가 들어간 사본도 비교했다. 두 엔진 모두 127쪽이고, 712개 본문 문단의 그려진 줄·개체 좌표가 전부 같았다. 원본과 재저장 사본의 비교 결과는 `artifacts/body-table-flow-20261124/`에 있다.
- 후보 WASM과 로컬 편집기 빌드의 SHA-256은 `3c5562fe0e7c910a78c10ceb658e7a1d96472aaa7c59bc22f24d0f3d31aa3998`이다. 본문·표 집중 시험은 운영 엔진 72/122에서 후보 122/122로 바뀌었다. 조판·편집 비교 묶음 7개가 통과했다. 관련 Node 시험은 267/268개 통과했고, 남은 1개는 운영 엔진에서도 같은 이유로 실패하는 저장 조판 시험이다.
- 기존 한/글 기준 회귀 29,949건은 운영 엔진과 후보에서 판정과 차이 항목이 모두 같았다. 원시 관측값이 달라진 36건의 최대 변화는 상자 좌표 0.3px, 다음 문단 위치 15 HWPUNIT(0.2px)였다. 기준과 허용 범위는 기존 값을 사용했다.
- Rust 라이브러리 전체 시험은 3,877개 통과, 57개 실패, 12개 제외였다. 실패한 시험 57개의 이름은 직전 운영 엔진의 기록과 일치했다. 단독 후보의 측정 방법·빌드 해시·남은 차이는 `artifacts/body-table-flow-20261124/verification.json`에, 검증한 엔진 변경은 같은 폴더의 `c9/source.patch`에 남겼다.

### 2026-11-24 글상자 안 복사·붙여넣기·클릭 자리와 늘린 글상자 줄 높이(운영 웹 편집기 16:26 반영, 엔진 `0ec9845767`, WASM `8eb94b4b`)

사용자 문서(`mwu5yimae6429e` — 한글 2018 저장 xmlVersion 1.2, 줄 정보를 지운 사본)와 그 문서를 한/글 2022 가 그대로 다시 저장한 `mwu6clou7c9b45` 의 1쪽 제목 글상자.
- **저장 꼴 비교**: 1.2 는 문단 모양의 여백·줄 간격을 `hp:switch` 없이 직접 적고 줄 정보(linesegarray)가 없다. 한/글 2022 재저장본은 제목 줄을 높이 2200·간격 660(130%)으로 적는다. 엔진이 읽은 문단 모양은 두 파일이 712문단 모두 같았다(1.2 읽기 문제 아님). 글자 모양은 번호만 다시 매겨지고 그림자 꺼짐 값(0,0 ↔ 10,10)만 다르다.
- **줄 간격 원인**: 늘린 글상자(15541×7024 → 39960×16426, 2.57×·2.34×) 안 글자를 2/늘림 배로 줄여 줄을 짜는 규칙(#874/#930, shortcut.hwp 쪽 번호 근거)이 저장 줄 없는 문단의 줄 높이만 바꿨다(글자는 22pt 그대로 그림 — 줄 사이 29.7px, 한/글 38.1px). 한/글 2022(12.0.0.3146) 재저장 줄로 잰 세 경우(사용자 문서·합성 문서의 글만/자동 번호 글상자·shortcut.hwp 쪽 번호 글상자 25400)가 모두 원래 크기라 규칙을 걷었다(`renderer/layout/shape_layout.rs`). 이 규칙은 우리 엔진에서 그려지는 글자 크기를 바꾸지 않았다(shortcut '1' 338.67px 그대로).
- **복사 원인**: ① 편집기는 한 단계 경로(표 칸·글상자) 선택을 `copySelectionInCell`·`exportSelectionInCellHtml` 로 복사하는데 엔진이 글상자를 '표가 아님'으로 거절해 클립보드가 비었다 → 표가 아니면 경로 함수로 넘김(`document_core/commands/clipboard.rs`). ② 글상자 안 글자 밖(가운데 정렬 줄 옆·줄 사이)을 누르면 늘 글상자 첫 자리라 드래그가 빈 선택이 됐다 → 그 글상자의 가장 가까운 줄·자리(`document_core/queries/cursor_rect.rs`, 표 칸 클릭과 같은 규칙). ③ 붙여넣기: 한/글이 문단 끝에 남기는 다른 모양의 빈 run(`<hp:run charPrIDRef="52"/>`)이 붙인 글 전체를 덮어 22pt 제목이 17pt 로 붙었다(`apply_clipboard_char_shapes_to_para` 의 `unwrap_or(0)` → 글 끝) — 같은 문서·다른 문서 조각·한/글 문서모델 읽기 모두 이 함수를 지난다. 1.2 판과는 관계없다(한/글 2022 재저장본도 같았다).
- **기준·시험**: 합성 문서 `tests/helpers/scaled-textbox-doc.mjs`(늘린 글상자·늘리지 않은 글상자·자동 번호 글상자, 저장 줄 없음, 문단 끝 빈 run) → 한/글 기준 `tests/fixtures/layout/scaled-textbox-20261124/hangul.json`(다시 재기 `node artifacts/lineinfo-copy-20261124/tools/measure-scaled-textbox.mjs`), 시험 `tests/textbox_copy_scaled.test.mjs` 5개(이전 운영 엔진 4개 실패 — 줄 높이·'표가 아님'·클릭 자리, 후보 5/5). 사용자 문서 사본(`artifacts/lineinfo-copy-20261124/` — 공개 금지)의 1·2쪽 줄이 한/글 재저장본과 ±1px 같아졌다. 나머지 쪽은 줄 정보 없는 본문 조판 차이가 남는다(128쪽 대 한/글 127쪽, 이전 운영 엔진 기준 47쪽만 같음 — 이 작업 밖).
- 16:26에 파일 18개를 반영하고 `merge-090`을 `0ec9845767`까지 옮겼다. 검증 뒤 반영된 테마 설정을 보존하려고 `office-tabs/build-studio-embed.mjs`로 기준·후보의 `cowork-embed.html`을 각각 재생성했다. 기준은 당시 운영 파일과 바이트가 같았고, 후보는 그 파일에서 모듈 주소 한 줄만 바뀌었다.
- 로컬과 공개 HTTPS에서 주소별 68개의 SHA-256이 배포 기록과 일치했다. 공개 편집기가 참조하는 WASM을 내려받아 Node에서 글상자 시험 5개를 모두 통과했다. 서버 프로세스에 이미 올라간 WASM은 다음 재시작 때 전환된다. 검증 기록은 `artifacts/lineinfo-copy-20261124/V/summary.json`, 배포 기록은 같은 폴더의 상위에 있는 `release.json`이다. 백업은 `backups/textbox_copy_deploy_2026-11-24_162635/`이며 되돌리기 명령은 `py -3.11 -B artifacts/lineinfo-copy-20261124/publish.py rollback`이다.

### 2026-11-24 바탕·굴림 등 내장 비트맵(EBLC) 글꼴 배율별 모양 불일치 해결(엔진 커밋 `0d9991ac28`, 운영 반영 11-24 12:53 — WASM `3e863550`)

문서(`mwu30tgd600152` 9쪽 등)를 140%와 150%로 볼 때 `바탕` 글꼴의 모양 자체가 달라지던 현상.
- **원인**: Windows `batang.ttc`(바탕·바탕체·궁서·궁서체)·`gulim.ttc`(굴림·굴림체·돋움·돋움체)·`NGULIM.TTF`(새굴림) 등은 SFNT `EBLC`/`EBDT`에 11~25 ppem 1-bit 비트맵을 내장하고 `gasp={10:2, 25:1, 65535:3}`(11~25 ppem은 `GRIDFIT` 전용·안티앨리어싱 없음)을 선언한다. Chromium Canvas2D(Skia + DirectWrite)는 축 정렬 CTM(`|m21| < 1/2048`)에서 물리 크기 약 26.0px 이하를 내장 1-bit 비트맵(또는 리샘플링)으로, 26.5px 이상을 TrueType 벡터 외곽선으로 전환한다. 이로 인해 11pt 바탕 본문이 DPR 1.25의 140%(25.67px)↔150%(27.50px)에서, 9pt 각주가 DPR 1.50의 140%(25.20px)↔150%(27.00px)에서 모양이 급변했고, DPR 1.0의 100%~150%(14.67~22.00px)는 전부 1-bit 도트 비트맵으로 그려졌다. 한/글 2022(12.0.0.3146) 실측: 96~144 DPI에서는 GDI 역시 1-bit 비트맵을 쓰나, 192 DPI(200% 배율 화면)에서는 100%부터 29.33px 이상이라 전 배율에서 ClearType 벡터 외곽선으로 균일했다.
- **수정**:
  - `src/renderer/canvas_embedded_bitmap.rs`(신규) · `src/renderer/web_canvas.rs`: Windows 레거시 EBLC CJK 패밀리(바탕·바탕체·궁서·궁서체·굴림·굴림체·돋움·돋움체·새굴림·MS Mincho/Gothic·SimSun·MingLiU)가 축 정렬 CTM이고 유효 물리 크기가 `max_ppem + 2.0` 이하일 때만 글자 원점 `(0, 0)`에서 장치 공간 수평 전단 `|m21| = 0.0008`(`TARGET_DEVICE_SHEAR / dev_scale_x`, DirectWrite 임계치 `1/2048 ≈ 0.000488` 초과, 27px 기준 꼭대기 이동 ~0.022 물리 px·기준선 이동 0px)을 기존 scale transform에 합쳐 DirectWrite가 `NATURAL_SYMMETRIC` 벡터 외곽선을 일관 사용하게 했다. 비대상 글꼴(`휴먼명조`·`맑은 고딕`·`함초롬바탕`·`한컴바탕`·`HY*`·`KoPub*` 등)은 `get_transform()` 호출 없이 즉시 건너뛴다. `paint_override`/`measured_glyph_supplier`/`old_hangul_font` 적용 뒤의 실제 패밀리를 판별한다.
  - `rhwp-studio/src/view/canvaskit/glyph-run-fonts.ts`: CanvasKit 경로도 `font.setEmbeddedBitmaps?.(false)` 로 일관 처리.
- **검증**: Rust 단위 시험 `renderer::canvas_embedded_bitmap` 3/3, `rhwp-studio` 글꼴 단위 시험 19/19, 조판 회귀(`test:layout` 48/48, `test:layout:pagesplit` 2/2 새 차이 0, `layout_float_host` 16/16), 임시 서버 + Playwright Chromium 9쪽 DPR 1.0/1.25/1.5/2.0 × 100%~150% 전 배율에서 비트맵↔외곽선 단차 해소 및 대조 글꼴(`HY견명조`) 무영향 확인. 되돌리기 백업 `backups/eblc_batang_deploy_2026-11-24_125314/`.

### 2026-11-24 저장 줄 없는 공백뿐 문단의 표 — 제목 띠 가로 자리·위아래 표 쌓기(엔진 커밋 `dd2255cf3d`·`da498cdd9a`, 편집기 `3e37c753b9`, 운영 반영 11-24 12:04 — WASM `a997dfda`)

사용자 문서(한컴 12.90 리눅스판이 저장한 HWPX — 처음부터 `linesegarray` 없음) 3·5쪽 제목 띠가 한/글보다 10.5px 오른쪽, 7쪽 위아래 표 셋이 5.3px 아래·표 사이 간격 0·뒤 문단 6.9px 위였다.
- **제목 띠**: 글자처럼 취급 표 뒤에 공백만 있는 문단에 엔진이 `viewtext_first_rowbreak_table_left_inset`(#7365 메인터너 보정 — '안쪽 여백 + 바깥 왼 여백' 만큼 오른쪽)을 걸었다. 한/글 2022(12.0.0.3146)는 공백 1·2칸, 안쪽 여백 141/510/1000 모두 '본문 왼쪽 + 바깥 왼 여백'. 규칙의 근거 문서 `samples/task1768/distribution_doc.hwpx` 에는 지금 이 조건에 드는 문단이 없다 → 규칙을 지웠다(한/글 기준 회귀에서 글자처럼 래퍼 표 48건이 고쳐졌다).
- **공백뿐 host 의 문단 기준 위아래 표**: 저장 줄이 없고 글이 공백뿐인 문단은, 그 줄이 첫 표의 세로 오프셋 안(표 위 틈)에 **들어가지 않을 때** '글 있는 host' 로 본다(`float_placement::para_float_host_has_text` — 조판·그리기의 자리차지 표 결정 자리에서 `para_has_non_whitespace_text` 대신). 한/글 2022 실측: 그런 host 는 표 1~3개·공백 자리(표 앞·뒤)와 관계없이 글 있는 host 와 같은 자리(첫 표 = 문단 위 + 오프셋 + 바깥 위 여백, 뒤 표 = 앞 표 바깥 상자 아래 + 바깥 위 여백, host 줄은 마지막 표 아래). 줄이 틈에 들어가는 경우(오프셋 2000·3000)는 종전 경로가 한/글 기준 회귀(anchor=space·offset-positive)와 맞아서 그대로 둔다 — 처음 후보(`dd2255cf3d`)는 그 경우까지 넓혀 회귀 78건(뒤 문단 +1980HU)이 났고 `da498cdd9a` 에서 좁혔다. 저장 줄이 있는 문단은 종전대로(#5871·#7687).
- 시험: `tests/layout_float_host.test.mjs`(합성 문서 `tests/helpers/float-host-doc.mjs`, 한/글 기준 `tests/fixtures/layout/float-host-20261124/hangul.json` — 다시 재기 `node artifacts/layout-banner-20261124/tools/measure-float-host.mjs`). 운영 엔진 9 통과·7 실패, 후보 16 통과·todo 2. 한/글 기준 회귀 newOrWorse 그대로(32·38, 같은 집합), fixed 817→829·2860→2932.
- **남은 차이(todo, 운영 엔진도 같음)**: ① 공백뿐 host 의 줄이 표 위 틈에 들어가고 뒤 문단도 틈에 들어갈 수 있을 때(오프셋 3000) 엔진은 뒤 문단을 표 아래로 보낸다. ② 빈 host 에 표 둘(오프셋 524)이면 host 줄 전진이 빠져 뒤 문단이 한 줄 위 — 빈 host 다중 표의 다른 형상 근거가 모자라 이번에는 고치지 않았다.
- 이후 같은 날 본문·표 흐름 후보 `3c5562fe`에서 두 사례를 모두 수정했다. `layout_float_host.test.mjs`의 18개 시험이 모두 일반 시험으로 통과했다. 위의 16개 통과·2개 보류는 12:04 배포 때의 기록이다.
- 편집기 눈금자: 가로는 본문 왼쪽 끝, 세로는 본문 위 끝(위 여백 + 머리말 아래 — 렌더러 머리말 영역의 아래 끝)이 0, 여백 쪽은 0 에서 멀어질수록 커진다(`rhwp-studio/src/view/ruler-scale.ts rulerTicks`, 단위 시험 `rhwp-studio/tests/ruler-scale.test.ts`). 여백 핀 자리는 종전대로.

### 2026-11-23 HWPX 본문 줄 정보 복원과 빈 문단의 쪽 나눔

- 한/글 2022는 복원한 줄이 뒤의 저장 원점과 정확히 이어지면 다음 쪽 경계를 유지한다. 실제 삽입이나 줄 점유 증가로 원점이 어긋나면 후속 흐름을 다시 계산한다.
- 본문 글줄에서 높이와 글 높이가 갈리면 글 높이와 저장 간격으로 전진한다. 큰 글 높이·기준선·간격이 실제로 들어 있는 줄은 저장에도 보존한다. 단독 글자 취급 표의 줄 높이는 본체와 바깥 여백에서 다시 계산한다.
- 2쪽 마지막 빈 줄과 3쪽 제목 이동의 원인, 한/글 쪽 그림·재저장 HWPX 실측, 구역 첫 줄의 가로 폭 대조를 보고서에 기록했다. [실측 보고서](../reports/line-information-hancom-2026-11-23.html)

### 2026-10-27 엔진 개선(조판 충실도 — 저장 LINE_SEG 없는 생성계 HWPX)
`testdata/데이터 분석계획서_재수강분석.hwpx` 가 한글에서는 2쪽(표가 1쪽을 채우고 서명란이 2쪽), rhwp 에서는 표가 한 쪽에 눌리고 칸 글이 겹치던 문제.
1. `height_measurer.rs` — 저장 조판이 전혀 없는 TAC 표는 낡은 `hp:sz height` 로 비례 축소하지 않는다(행은 셀 선언 높이를 최소로 내용만큼 자람).
2. `mod.rs` `kopub_face()` + 사용처(`text_measurement.rs`·`font_metrics_data.rs`·`composer.rs`·`typeset/paragraph.rs`) — `KoPubWorld돋움체/바탕체` 를 KoPub 폭 표로(hmtx 동일). 종전에는 한글 1.0em 휴리스틱.
3. `text_measurement.rs` KoPub 폭 — 전각 기호·※·한자 900, CJK 괄호 450, 바탕 한글 0.94→0.936(hmtx).
4. `paragraph_layout.rs` — 저장 줄 없는 문단은 쪽 맨 위에서도 문단 앞 간격 유지(한글 PDF 실측).
5. `paragraph_layout.rs` 글머리표 Wingdings `q`/`r` → ❑/❒(종전 □ 근사).

### 2026-10-27 엔진 개선 2 — 설치 글꼴 폭 + 한/글 격자 셈법(`tests/samples/2025년_전체종합보고서.hwpx` 59쪽)
한/글 PDF 와 줄(행) 1,293개를 견주어 줄 나눔 불일치·세로 어긋남 2,290 → 0(표지 1쪽 4행 제외)으로 맞췄다.
6. **설치 글꼴 폭 표** `src/renderer/font_metrics_local.rs`(+ 같은 이름 `.json` 목록) — `scripts/gen-font-metrics.mjs`(`npm run gen:font-metrics`)가
   이 PC 의 글꼴 파일(Windows Fonts·사용자 Fonts·한/글 동봉 `HNC/*/Shared/TTF`)의 cmap·hmtx 를 읽어 만든다. 한글 글꼴 전부 + 흔한 영문 글꼴,
   가족 이름은 '보통' 글꼴에(한/글은 진하게도 보통 글꼴 폭으로 전진). **생성물이므로 손으로 고치지 않는다** — 글꼴을 새로 설치했으면 다시 돌리고 엔진을 빌드한다.
7. **한/글 4 HWPUNIT 격자 셈법** `src/renderer/local_font_width.rs` — 보정 문서(`tests/fixtures/layout/calib_widths.hwpx`, 글꼴 5종 × 크기·장평·자간·진하게·공백폭,
   1,428줄)의 한/글 PDF 실측으로 확정. `S=floor(크기HU/4)`, 장평 100% 는 `round(g·S)`, 그 밖은 `floor(g·S·장평)`, 공백은 반각 `round(floor(S/2)·장평)`
   (글꼴 공백폭 사용이면 글꼴 공백 글리프), 자간은 `round_half_away(자연폭·자간%)`, 전진폭 = 4×(자연폭+자간몫). 표에 있는 글꼴은 `char_width_decision` 이
   이 셈법으로 잰다(종전 KoPub 휴리스틱·글자 폭 비례 자간은 표에 없는 글꼴에만). 글꼴에 없는 글자는 한컴바탕 폭(한/글 대체 글꼴).
8. `line_breaking.rs` — 줄 끝 맞춤 판정이 빼는 마지막 글자 자간을 같은 격자 값으로(`local_grid_letter_spacing_px`). ASCII `'` 를 줄 머리·꼬리 금칙에서 뺐고,
   글자 단위 문단의 기호 낱자(`▲` `▼` `'` 등) 뒤도 줄 끝 후보(한/글 `…역량'(▼` | `0.07)임`).
9. `document.rs` — 저장 줄 없는 위/아래 캡션(표·그림) 문단도 로드 때 줄을 합성(종전 400HU 로 쳐서 캡션과 표가 9px 겹쳤다).
   합성 vpos 사다리에 문단 위·아래 간격을 넣는다(한/글 재저장본의 vertpos 규약).
10. `height_cursor.rs` — 앞뒤 문단이 모두 합성 줄이면 vpos 스냅을 하지 않는다(합성 사다리는 한/글 좌표가 아니다 — 자리차지 표가 100~200HU 올라갔다).
- 남은 차이: 표지(1쪽) 첫 문단(자리차지 그림 + 글)의 높이 약 -35px, 글자처럼 취급한 그림 줄 뒤 줄간격(110% 의 10%) 누락으로 그 뒤 1~2px, 대체 글꼴 선택(맑은 고딕의 `◦`).
- 시험: `npm run test:layout` 7건(계획서·기초통계·59쪽 보고서 행 비교·보정 문서 1,428줄 폭·조판 시험지·매크로테스트용 문서 2판).

### 2026-10-28 엔진 개선 3 — 그림 배치·빈 줄·쪽 끝(`testdata/매크로테스트용_다운.hwpx`, 조판 시험지 `tests/fixtures/layout/probe_objects.hwpx`)
편집기·AI 가 넣은 그림(저장 줄 없음)이 한/글은 다음 쪽으로 넘기는데 rhwp 는 쪽 끝에 눌러 담던 문제와, 그림을 글자처럼 취급하지
않을 때 글이 놓이는 자리. 한/글 COM 으로 연 시험지 30쪽(사례 18개)의 재저장 linesegarray·PDF 로 규칙을 확인했다.
11. **글자처럼 그림 줄 높이** `line_breaking.rs` `picture_flow_extra_height_hu` — 그림 + 바깥 위·아래 여백 + 위/아래 캡션(간격+캡션 줄).
    한/글 vertsize 23393 = 21260+850+1000+283. 캡션 줄 합성을 본문 줄보다 먼저(`document.rs`).
    **2026-11-17 도형·차트·OLE 로 넓힘**(`tac_caption_extra_height_hu` — 그림과 같은 셈, `tac_shape_box_hu` 가 더한다): 저장 줄 없는
    글자처럼 도형도 줄 높이 = 높이 + 바깥 위·아래 여백 + 위/아래 캡션(간격 + 캡션 줄, 마지막 줄간격 뺌), 기준선 = 그 85%. 왼/오른 캡션은
    더하지 않는다(캡션이 개체보다 높아도). 로드 때 도형 캡션 문단 줄도 합성한다(9번의 연장 — `reflow_synthetic_caption`·
    `reflow_unstored_caption_paragraphs`, lastWidth 4294967295 는 개체 폭). 빈 앵커의 자리차지 그림·도형 띠
    (`generated_empty_anchor_band_extra_hu`)도 위/아래 캡션을 넣는다. 한/글 2022 실측(시험지 `probe_objects_captions`, 10pt 캡션 줄 1000·
    줄간격 500): 사각형 8000 + 아래/위 캡션 = 9850(기준선 8373), 간격 0 → 9000, 2000 → 11000, 캡션 세 줄 → 12850, 바깥 여백 283 사방 →
    10416, 글 사이 6000×3000 → 4850(기준선 4123), 차트 17008 → 18858, 왼/오른 캡션(1500 사각형·세 줄 캡션) → 1500, 자리차지 사각형·그림
    + 아래/위 캡션 → 다음 글 1980 + 9850. 실문서 X08(차트 + 11pt 캡션): 한/글 18958 = 17008 + 850 + 1100, 종전 엔진 17008(5쪽 ↔ 한/글 6쪽).
12. **쪽 끝 판정** `paragraph/overflow.rs` — 합성 줄의 글자처럼 그림은 60px 넘침 허용(#409, 저장 줄 증거) 대신 엄격히:
    줄 끝이 본문 끝보다 **작아야** 들어간다(시험지 `tac-fit-1` 그 쪽 / `tac-fit+0` 다음 쪽).
13. **끼운 뒤 낡은 저장 줄** `document.rs` — 저장 줄 있는 구역에 저장 줄 없는 문단이 끼면, 그 뒤 저장 줄에 합성 표시를 붙여
    옛 vpos 되감김(쪽 시작)·스냅 근거에서 뺀다(한/글은 열 때 다시 조판). 줄 나눔·높이는 그대로 쓴다. 저장할 때 이 줄들은
    linesegarray 를 내지 않는다(합성 줄과 같은 #5847 규칙 — 낡은 캐시 대신 한/글이 다시 조판).
14. **자동 번호** `parser/hwpx/mod.rs` — HWPX 도 `assign_auto_numbers`(한/글은 열 때 [그림 n]·[표 n] 을 다시 매긴다).
15. **빈 앵커 문단 + 문단 기준 자리차지 개체** — 문단 머리(글머리표·번호)가 있으면 앵커 줄은 개체 **아래** 한 줄(lh+ls)을 차지하고
    글머리표가 그려진다. 머리가 없으면 개체 띠 위에 겹쳐 자리를 차지하지 않는다(한/글은 폭 0 으로 저장 → 로드 때 같은 표지
    `mark_absorbed_empty_anchor_line`). `float_placement.rs` `empty_host_trailing_line_px`·`stored_empty_anchor_band_host_line_advance_hu`,
    쪽을 넘긴 표는 마지막 조각 뒤(`emit_table_fragment`·`layout` PartialTable), 그리기 `layout.rs` `place_headed_empty_anchor_lines`.
16. **쪽 끝의 자리차지 그림** `float_placement.rs` `computed_picture_next_page_placement` — 들어가지 않으면 **그림만** 다음 쪽 맨 위로,
    앵커 줄·뒤 글은 이 쪽에 계속, 다음 쪽 글은 그림 띠 아래부터(저장 증거판 `stored_picture_next_page_placement` 의 합성 짝).
    쪽나누기 문단을 만나면 이월 그림만 있는 쪽을 먼저 닫는다(`section/entry.rs`).
17. **글 뒤 그림** `layout.rs` — 글 있는 host 의 글뒤로 그림이 흐름을 문단 첫 줄로 되감아 다음 문단이 겹치던 것.
18. **그림 크기를 바꾼 뒤 남은 낡은 줄** `document.rs` `drop_stale_tac_picture_line` — 글자처럼 그림 하나뿐인 문단의 저장 줄 높이가
    그림 줄 높이(그림+여백+캡션)와 100HU 넘게 다르면 버리고 다시 잰다(매크로테스트용_저장 v19: 저장 36269 ↔ 한/글 29442, 종전 7쪽 ↔ 한/글 6쪽).
19. **빈 앵커 줄의 글머리표 자리** `layout.rs` `empty_line_marker_x` — 문단 정렬대로 마커 영역을 둔다(가운데 정렬 = 단 가운데, 한/글 385.7px).
    쪽을 넘긴 표는 마지막 조각 뒤에 그 줄을 새로 그린다(`push_trailing_anchor_marker_line`).
- 한/글 확인(v19, 2026-10-28): 글자처럼 취급하지 않은 표(문단 기준·왼쪽 정렬·오프셋 0)는 문단 정렬과 무관하게 **문단 왼쪽 여백 자리**에 놓인다 —
  가운데 정렬 + 여백 0 으로 바꾸면 표가 단 왼쪽(113.06px)으로 8px 옮겨 갈 뿐 가운데로 가지 않는다(rhwp 도 같다).
  가운데 정렬 문단의 글자처럼 그림은 바깥 여백 포함 상자가 가운데에 온다 — 왼쪽 여백 4252 를 같이 주면 28px 오른쪽(앱 `replacePicture` 를 고침).
- 남은 차이(시험지 knownCases): 어울림(Square) 그림 옆 줄 폭·줄 수, 쪽 기준(vertRelTo=PAGE) 자리차지 그림 띠를 글이 건너뛰지 않음.
- 진단 도구: `npm run layout:trace -- <hwpx> --run-hangul|--hangul <폴더>|--oracle <json> [--decisions]` — 문단별 rhwp↔한/글 쪽·y·줄·x/폭,
  그림 상자, 처음 갈라진 문단의 남은 높이·요구 높이, `--decisions` 는 엔진의 쪽 나눔 결정(흐름 높이를 바꾼 소스 줄). 엔진 API
  `getLayoutTrace()`(문단 줄·개체 속성·쪽 항목, `document_core/queries/layout_trace.rs`)·`getLayoutDecisions()`(`renderer/layout_trace_log.rs`,
  `TypesetState` 의 흐름 변경 메서드에 `#[track_caller]`). 시험지 `npm run layout:probe -- --hangul`.

### 2026-10-28 편집 개선 — 조판 부호(자동 번호·새 번호로 시작 등) 지우기·고치기, 표 캡션 경로 편집
rhwp 의 글자 지우기(`Paragraph::delete_text_at`)는 컨트롤을 건드리지 않아 조판 부호를 지울 길이 없었다. 캡션 '[표 1]' 에서 번호 뒤 Backspace 는
자동 번호의 자리표 공백만 지워 저장기가 앞 공백을 자리표로 오인했고(→ '[표1]'), 선택 지우기는 번호를 글 끝으로 옮겼다('…기초통계1').
20. `model/paragraph.rs` — `code_slots`(지울 수 있는 부호 = 자동 번호·새 번호·쪽 번호 위치·감추기·책갈피·찾아보기 표식·홀짝 쪽 시작 — 표·그림·
    구역/단 정의·필드는 아님, 자리표 판별은 저장기와 같은 글자 — 자리표 뒤에 메모 필드가 이어지는 꼴 포함), `remove_code_control`(자리표 글자 + 8유닛
    자리를 함께 닫고 글자 모양·줄·영역 태그·필드 번호를 옮김), `delete_text_with_codes[_at]`(선택 지우기 — 범위 안 자리표·범위 한가운데 부호를 뺀다,
    여러 문단이면 끝 문단 머리·첫 문단 꼬리 부호도). `delete_text_at` 자체는 그대로(미주 번호 그리기 등 내부 호출이 자리표를 글자로 다룬다).
21. `document_core/commands/code_controls.rs`(새) + `wasm_api.rs` — `getCodeControlAt`(캐럿 옆 부호: Backspace 는 앞 글자가 자리표이거나 캐럿 자리
    틈의 부호, 문단 맨 앞이면 부호 대신 문단 합치기 / Delete 는 뒤 글자·캐럿 자리 틈) · `getCodeControls` · `deleteCodeControl` · `setNewNumber`
    (새 번호로 시작 — 쪽·각주·미주·그림·표·수식, 있는 부호 고치기). 번호 부호를 넣고 빼면 캡션 번호를 다시 매긴다(`assign_caption_auto_numbers`).
22. `delete_range_native`(본문·셀)·`delete_range_in_cell_by_path` — 선택 지우기가 21 의 규칙으로 부호를 함께 뺀다.
23. 경로(…ByPath) 접근자 `get_cell_paragraphs_mut_by_path`·`resolve_paragraph_by_path`·`resolve_container_para_count_by_path` 가 표 캡션 센티널
    (cellIndex 65534 — 적중 판정이 캡션 글에 주는 cellPath)을 받는다. 종전에는 표 캡션에서 선택 지우기·Enter·문단 합치기가 '셀 65534 범위 초과'로 실패했다.
24. 편집기 `engine/input-handler.ts` executeOperation `record` — 이미 적용된 변경(그림 끌어 크기·위치 바꾸기, Shift+방향키 크기, 표 옮기기)을
    기록만 하고 `document-mutated` 를 내지 않아 cowork 플러그인이 편집을 몰랐다(자동 저장·실시간 밀어 넣기 없음 → 그림 크기를 줄이고 [저장]·[한글로 저장]
    해도 서버에 안 감). 기록 뒤 `document-mutated('record')` 를 낸다. 서버 쪽 짝은 diffDocs 'object' 덩어리(engine/doc.js — 그림 속성·조판 부호).
25. 캡션 자동 번호 그리기 `layout/paragraph_layout.rs` `apply_auto_numbers_to_composed` — 종전에는 연속 공백("  ") 사이에 번호를 **끼워** 넣어
    자리표 공백이 남았다(캡션이 '[표 1 ]', 글자가 하나 늘어 캐럿·클릭이 한 칸씩 밀림 → ']' 앞 Backspace 가 ']' 를 지움, 앞 공백을 지운 '[표1]' 은
    번호가 안 그려짐). 이제 `code_slots` 의 자리표 글자를 찾아 그 run 을 [앞][자리표][뒤]로 나누고 자리표의 display_text 만 번호로(각주 번호·
    머리말 쪽 번호와 같은 방식 — `show_auto_number_at`). 캐럿·적중의 글자 자리 `cursor_rect.rs`·`cursor_nav.rs` `cursor_positions_for_render_run` 은
    표시 글로 바뀐 한 글자 런을 런 폭 전체로 본다(종전 필드 표식만).
26. 캡션 복사·편집: `clipboard.rs` `copy_selection_in_cell_native` 가 표 캡션(65534)을 받고, 복사 글(바깥에 붙일 글자)은 원문 문단에서 자동 번호를
    번호로 바꿔 센다(`code_controls.rs` `text_range_with_auto_numbers` — 자른 사본은 메모 필드 경계가 바뀌어 자리표를 못 찾는다). `split_/merge_paragraph_in_cell_by_path`
    는 공용 접근자(`get_cell_paragraphs_mut_by_path` — 표 칸·표 캡션·그림 캡션·글상자)로(종전 표 칸만 → 캡션 Enter '셀 범위 초과').
27. 캡션 번호 셈 `parser/mod.rs` `assign_caption_auto_numbers`(HWPX) — 한/글은 캡션의 번호 부호가 아니라 **개체**가 번호를 센다: 번호 종류
    (`numberingType`)가 그림·표·수식인 개체는 캡션이 없어도 번호 하나를 차지하고, 캡션의 hp:autoNum 은 제 개체 번호를 보인다(`NumScope`·
    `object_number_scope`). 종전 rhwp 는 번호 부호만 세어, 캡션 없는 표가 앞에 있거나 캡션 번호를 지우면 뒤 번호가 한/글보다 하나씩 작았다.
    한/글 PDF 실측(매크로테스트용_저장 — 캡션 표 넷·캡션 그림 셋): 첫 표 캡션 통째 빼기 → 남은 표 2·3·4, 번호 부호만 지우기 → 2·3·4,
    첫 표 번호 종류 NONE → 그 캡션 1·다음 표도 1(번호 종류가 다른 개체의 캡션 번호는 셈을 늘리지 않고 다음 번호), 캡션 없는 그림·번호 종류
    그림인 사각형을 앞에 → 뒤 그림 2·3·4. 편집 뒤에도 같게 — `paginate_pass` 가 HWPX 면 캡션 번호를 다시 매기고(표·그림을 넣고 지우면
    뒤 번호가 당겨진다), 캡션 넣기·빼기 뒤의 `assign_auto_numbers`(쪽·각주 번호까지 다시 매김)는 `renumber_auto_numbers` 로(HWPX 는 캡션만).
    서버 `engine/doc.js` `_autoNumberAt`(새 캡션 번호 초깃값)도 같은 셈. HWP·HWP3 는 종전 셈 그대로.
    (2026-11-03) 한/글 2022 COM 실측 시험지(`tests/fixtures/numbering/` — 표 번호 종류 × 캡션 번호 종류 × 본문·칸·글상자 번호 × 새 번호,
    한/글이 다시 저장한 `num` = `hangul_numbers.json`): 개체 **안**(캡션·표 칸·글상자)의 그림·표·수식 번호는 종류와 상관없이 제 개체 번호
    (표 캡션의 그림 번호 = 그 표 번호, 번호 종류 그림인 표의 '표' 번호 = 그 그림 번호), 번호 종류 없음 개체 안은 늘 1(저장값 무시),
    개체 밖 본문 번호는 셈을 늘리지 않는 **지금** 번호(앞에 그 종류가 없으면 0 — 종전 '다음 번호'). 새 표·HTML 붙인 표 = 번호 종류 표,
    새 그림 = 그림, 새 수식 = 수식(종전 표·그림 '없음' — 웹에서 만든 표 캡션이 모두 '표 1'). 캡션 넣기 글은 번호 종류를 따라
    `표 N `·`그림 N `·`수식 N `, 없음이면 빈 캡션(`object_ops/common.rs` `fill_new_caption_paragraph`). 개체 속성 '번호 종류'는
    `numberingType`(NONE·PICTURE·TABLE·EQUATION)으로 get/set(표·그림·도형·수식) — 바꾸면 캡션 번호를 다시 매긴다. 수식 직렬화도
    IR 번호 종류를 쓴다(종전 EQUATION 고정). 편집기 창: `rhwp-studio/src/ui/object-numbering.ts`(표·그림·수식 속성 창의 '번호 종류').
28. (2026-10-29) 표·그림도 조판 부호로 지운다 — `code_controls.rs` `getCodeControlAt` 가 부호가 없으면 개체(`object_at`: 표·그림·도형·수식)를
    돌려준다(`kind:"object"`, `objectType`, `inline`, `label`). 글자처럼 취급한 개체는 캐럿 논리 자리 앞 칸(Backspace)·뒤 칸(Delete), 자리를
    차지하는 개체의 부호는 캐럿 자리 틈 — 한/글은 숨은 부호 뒤에 캐럿을 두므로 Backspace 만 그 부호를 지운다(표 아래 빈 줄에서 Backspace =
    '[표] 를 지울까요?', Delete 는 다음 문단 합치기). 부호 자리는 글자 번호라 캐럿 논리 자리를 `logical_to_text_offset` 으로 바꿔 견준다.
    한/글 COM 실측(2026-10-29, 매크로테스트용_저장): 표 host 문단(s0/p19)에 `SetPos(0,19,0)` 해도 캐럿은 부호 뒤 8 로 붙고 MoveLeft 는 앞 문단
    끝으로 간다(부호 앞 자리가 없다) · 거기서 DeleteBack 은 묻고(아니오면 그대로) 표를 지움 · Delete 는 다음 문단 합치기(표 그대로) ·
    글자처럼 취급한 그림(s0/p12) 뒤 DeleteBack·앞 Delete 는 묻고 지움.
    `label` 은 한/글 이름(`hwpctrl_sets::control_identity` 실측표: 표·그림·수식·번호 넣기·새 번호 지정 …).
    표 아래 빈 줄의 캐럿 자리: 글머리표가 있는 글 없는 표 host 문단은 `place_headed_empty_anchor_lines` 가 빈 글조각(캐럿 자리)을 글머리표로
    **바꿔** 캐럿을 둘 수 없었다(←·클릭이 그 줄을 건너뛰고 표 칸·앞 문단으로 갔다) — 글머리표는 사본으로 그리고 빈 글조각은 본문 시작 자리
    (`empty_line_text_x`)에 남긴다. 쪽을 넘긴 표의 앵커 줄(`push_trailing_anchor_marker_line`)에도 빈 글조각을 넣고, `get_cursor_rect_native`
    폴백·`find_text_scan_pages_for_paragraph` 가 그 줄이 있는 마지막 조각 쪽을 본다.
- 편집기(rhwp-studio): `engine/input-handler-code-delete.ts`(Backspace/Delete 가 부호·개체에 닿으면 한/글 '지우기' 창 —
  `ui/code-delete-dialog.ts` 경고 아이콘 · '[그림] 을 지울까요?'(받침에 따라 을/를) · [지움(Y)] [취소(N)], Y·Enter=지움, N·Esc=취소 — 뒤
  스냅샷 편집 하나로 지운다(되돌리기 한 번). 부호 하나를 지울 때는 조판 부호 보기가 켜져 있어도 늘 묻고, 끌어 고른 범위를 한꺼번에 지울 때만 묻지 않는다
  (사용자 확인 2026-10-29). 캡션처럼 칸 경로가 없는 캐럿의 범위 지우기는 `engine/command.ts` `cellPathJson` 이 flat 필드로 경로를 합성한다(종전 빈 경로라 지워지지 않음). 숨은 부호(자리 차지 개체·새 번호 등)를 [취소]하면 같은
  자리의 다음 지우기는 부호를 건너뛴다 — 한/글이 캐럿을 부호 너머로 옮기는 것과 같은 효과로, 문단 합치기·앞 글자 지우기를 막지 않는다.
  각주 지우기(`input-handler-text.ts`)도 같은 창),
  `ui/new-number-dialog.ts`(번호 종류 고르기 · 캐럿 자리 새 번호 고치기). 한/글 확인(2026-10-28, 매크로테스트용_저장): 첫 표 번호를 지우고 그림 뒤에
  새 번호(표 5)를 넣은 문서를 한/글이 '[표 ] 표' · '[표 5]'·'[표 6]'·'[표 7]' 로 보이고 그대로 다시 저장한다.

### 2026-10-29 쪽·단 나누기 — 한/글 Ctrl+Enter·Backspace 규칙과 나눈 뒤 조판
29. 한/글 COM 실측(2026-10-29, `testdata/매크로테스트용_저장.hwpx` 33문단 7쪽 · `tests/samples/2025년_전체종합보고서.hwpx` 479문단 59쪽,
    `HAction.Run("BreakPage"/"BreakColumn"/"DeleteBack"/"Delete")` 뒤 다시 저장한 HWPX·`PageCount`·문단마다 `CurrentPage`):
    - **넣기**(`text_editing.rs` `insert_break_like_hangul_native` — WASM `insertPageBreak`·`insertColumnBreak` 가 이리로. CLI 의
      `insert_page_break_native` 는 그대로 늘 가른다): 문단 처음(구역·단 정의 문단 아님 — 한/글은 그 문단 처음에 캐럿을 못 둔다, SetPos 0 → 16)이고
      그 문단에 같은 나누기가 없으면 **가르지 않고 그 문단에** 건다(캐럿 그대로) · 문단 끝(뒤로 옮길 글·개체 없음 — `Paragraph::split_tail_is_empty`)이고
      다음 문단에 같은 나누기가 없으면 **다음 문단에** 건다(캐럿 = 다음 문단 처음) · 그 밖(글 가운데·구역 첫 문단·이미 나누기가 있는 자리·마지막 문단
      끝)은 갈라 새 문단에 건다(같은 자리 두 번째 Ctrl+Enter 는 빈 문단 + 나누기 둘). 종전에는 늘 갈라 문단 처음·끝마다 빈 문단이 하나씩 생겨
      쪽 수가 한/글보다 늘었다(세 곳 나누기: 편집기 10쪽 · 한/글 8쪽).
    - **지우기**(`clear_paragraph_break_native` · WASM `getParagraphBreak`·`clearParagraphBreak`, 편집기 `input-handler-text.ts`
      `tryClearParagraphBreak`): 나눈 쪽 첫 문단 처음에서 Backspace · 앞 문단 끝에서 Delete 는 **문단을 합치지 않고 나누기만** 지운다(다음 번이
      합친다). 묻지 않는다(메시지 상자 '아니오' 모드에서도 지워짐). COM 의 DeleteBack 은 문단 처음에서 첫 번은 아무것도 안 하고 둘째에 동작한다
      (나누기 없는 문단 합치기도 같음 — COM 버릇).
    - **나눈 뒤 조판**(`rechain_vpos_from_break`): 한/글은 나누기 문단을 vpos 0 에서 시작해 그 뒤를 새로 조판해 저장한다. 엔진은 저장 vpos 리셋을
      쪽 경계 근거로 쓰므로 옛 자연 쪽 경계가 남으면 가짜 쪽 나눔이 생긴다(글 가운데 나누기 하나에 +1쪽), 나누기를 지워도 vpos 0 이 남아 계속 새 쪽.
      그래서 나누기 문단부터 다음 흐름 경계(다른 나누기·구역/다단 정의 — `Paragraph::starts_flow_zone`) 앞까지: 나누기 문단은 0, 뒤는 저장 간격이
      0 이상이면 그대로(자리차지 표 host 처럼 개체 높이를 담은 간격), 리셋이면 문단 여백으로 잇고 **합성 줄(bit31)로 표시**해 조판이 저장 좌표 근거
      (#409 글자처럼 그림 60px 넘침 허용 등)로 쓰지 않고 높이로 가르게 한다. 나누기 자리가 이미 저장 쪽 맨 위(리셋)였으면 조판이 그대로이므로
      건드리지 않는다(`starts_at_stored_page_top` — 구역 첫 문단 처음에서 가른 경우 등).
      결과(편집기 화면 = 한/글): 매크로테스트용 처음·끝·가운데·셋·두 번·마지막 끝·구역 첫 문단·단 나누기·넣고 지우기 12경우 쪽 수와 문단별 쪽이 같다,
      표본 보고서 넣기·지우기 11경우 쪽 수가 같고 4경우는 문단별 쪽(479문단)까지 같다. 실시간 저장 뒤 다른 창이 여는 서버 작업본(서버는 나누기 문단의
      줄 캐시만 지움)도 같다. **남은 차이**: 합성 줄만인 문단은 저장기가 줄 캐시를 내지 않으므로 편집기 내보내기를 그대로 다시 열면(승인 방식의
      내 수정본 다시 열기) 앞쪽 저장 문단의 쪽 끝 판정이 달라질 수 있다(매크로테스트용: 쪽 끝 글자처럼 그림 하나가 앞 쪽에 남아 7 → 6쪽).
    시험 `tests/page_break.test.mjs`(엔진 규칙·쪽 수 = 한/글 실측, 서버 작업본 다시 열기 = 보낸 편집기).

### 2026-10-29 차례 만들기 — 한/글 '도구 > 차례/색인'(차례 만들기·새로 고침·제목 차례 표시·차례 숨기기)
한/글 2022 차례 만들기 대화상자를 UI 자동화(PowerShell UIAutomation + 가속키)로 선택 사항마다 돌려 만든 차례(`tests/fixtures/toc_hangul.json`,
시험지 `tests/fixtures/toc_source.hwpx`)를 정답으로 맞췄다. COM `HAction.Execute("MakeContents")` 는 제목 차례에서 한/글이 죽어서 쓸 수 없다.
30. `document_core/commands/toc.rs`(새) + `wasm_api.rs` `makeTableOfContents`·`getTableOfContentsAt`·`listTablesOfContents`·`updateTableOfContents`·
    `updateAllTablesOfContents`·`setTitleMark`·`getTitleMark`·`findHyperlinkTarget`. 한/글 꼴 그대로의 HWPX 조각을 만들어 엔진 파서로 읽어 끼운다.
    실측 규칙: 캐럿 문단 **뒤**에 넣고(필드로 넣기 + 빈 캐럿 문단이면 그 자리), 첫 문단 '차례 제목'(TABLEOFCONTENTS 필드 시작·`<제목 차례>`),
    목록마다 [`<표 차례>` 등 머리][항목 '차례 N'(개요 수준+1, 코드·스타일로 모은 제목은 1)][바탕글 빈 문단], 마지막 빈 문단에 필드 끝.
    모든 차례 문단은 같은 탭 정의(첫 문단 스타일의 왼쪽 끝 자동 탭 + 단 너비 오른쪽 탭·채움 3 점선 / 또는 오른쪽 끝 자동 탭) — 문단 모양은 스타일
    문단 모양 + 그 탭. 차례 스타일이 없는 문서는 바탕글. 쪽 번호는 넣은 뒤의 보이는 쪽 번호(새 번호로 시작 반영 — 쪽이 맞을 때까지 최대 3번).
    하이퍼링크 `?#<문단 id|개체 id>;0;<1 개요·2 표·3 그림·4 수식>;0;` — 개요로 모은 제목과 표·그림·수식만(코드·스타일로 모은 제목은 링크 없음 —
    한/글 UpdateAllContents 실측), 고유 id 없는 문단은 새 id(최댓값+1). 필드 Command 의 ContentsMake 비트 1 제목·2 표·4 그림·8 수식·16 개요·
    32 스타일·64 코드, ContentsStyles `이름;이름;`(UTF-16 길이). 제목 차례 표시 = `<hp:titleMark ignore="1"/>`(HWP5 Mtit), 차례 숨김 = `ignore="0"`.
    새로 고침은 필드 Command 로 같은 차례를 다시 만든다(차례 안에서 고친 글은 사라진다 — 한/글과 같다). 한/글 확인: 이 엔진이 만든 차례를
    한/글이 열고 UpdateAllContents 하면 같은 차례가 나온다(편집기에서 새로 만든 제목의 id 링크 포함).
31. `serializer/hwpx/context.rs` — 본문 문단의 읽어 온 고유 `<hp:p id>` 를 저장해도 그대로 낸다(`body_para_id`, 카운터는 그 값을 건너뜀). 종전에는
    0,1,2… 로 다시 매겨 한/글이 만든 차례 하이퍼링크(`?#159318310`)도 rhwp 저장 뒤 끊겼다.
32. 수식 캡션 — `Equation.caption`(파서 `parse_equation`·저장기 `render_equation`·캡션 번호 셈 `assign_caption_auto_numbers`). 종전에는 읽지 않아
    편집기에서 저장하면 수식 캡션이 사라졌다. 그리기는 아직 하지 않는다(보존·수식 차례·번호만).
33. 개요·문단 번호 `renderer/layout.rs` `NumberingState::advance` — 건너뛴 상위 수준은 첫 번호(1)로 친다. 한/글 실측: 개요 1·2·2·1·3·2 →
    `1. 가. 나. 2. 1) 나.`, 개요 2·1·3·1·2 → `가. 2. 1) 3. 가.`(종전 rhwp 는 빠진 수준을 0 으로 두어 `가.`·`1.` — 본문 번호와 차례 글이 달랐다).
- 편집기(rhwp-studio): `ui/toc-dialog.ts`(한/글과 같은 항목 — 차례 형식·만들 차례·개요 수준·스타일 여러 개·탭 모양·하이퍼링크, 지난 선택 기억,
  차례 필드가 있으면 '고침/필드 추가'), `command/commands/tool.ts`(도구 > 차례/색인: 차례 만들기·차례 새로 고침·모든 차례 새로 고침·제목 차례 표시·
  차례 숨기기, 우클릭 '차례 고치기'), 우클릭 메뉴(`engine/input-handler-mouse.ts` — 차례 안이면 새로 고침·고치기),
  문서 안 링크 누르면 그 자리로(`engine/input-handler-hyperlink.ts` `followInternalLink`).
- 서버(`engine/doc.js`): 차례·하이퍼링크 필드 시작/끝과 제목 차례 표시를 조판 부호로 옮기고(`paragraphCodes`), 링크가 가리키는 문단 id 를
  옮긴다(`_objectInfo().pid`). 글로 넣은 문단의 탭은 `copyFormattingFrom` 이 source 탭(종류·채움)으로 맞춘다(`<hp:tab/>` 은 한/글이 왼쪽 탭으로 그린다).
- 시험: `npm run test:toc`(엔진 + 서버, 수 초), `npm run test:ui:toc`(화면, :8777).

### 2026-10-29 차례 지우기 · 만들 위치 '새 구역'
34. 다단락 필드 끝(`Paragraph.orphan_field_ends` — 차례 필드 끝)이 문단 편집에서 사라지던 것: `merge_from` 이 이어 받지 않아(빈 마지막 줄은
    통째로 버림) 차례 마지막 줄에서 Backspace 하면 차례 시작만 남았고, `split_at` 은 나눈 뒤쪽으로 옮기지 않았고, `delete_text_at` 은 글자 번호를
    당기지 않았다. 셋 다 고치고 `merge_from`·`split_at` 의 `char_count` 에 컨트롤 없는 칸(필드 끝·제목 차례 표시)도 센다.
    새 메서드 `remove_unclosed_field_begin`·`remove_orphan_field_end`·`add_orphan_field_end`(8유닛 칸째 빼고 넣기)·`insert_leading_extended_controls`.
35. `toc.rs` `toc_marker_ids`·`settle_toc_markers` + `wasm_api.rs` `deleteRange`·`mergeParagraph` 래퍼: 지우기·합치기 전에 범위 안 차례 표지의 필드
    id 를 모으고, 뒤에 지운 자리가 모인 문단 하나만 고친다 — 시작·끝이 그 문단에 있고 사이에 글이 없으면 둘 다 뺀다(차례를 다 골라 지우면 필드째
    없어진다), 끝이 사라졌으면 시작이 그 문단이면 빼고 앞이면 지운 자리에 끝을 둔다(차례가 거기까지로 줄어든다), 시작이 사라졌으면 그 문단의 끝을
    뺀다. 그 문단만 고치므로 선택 지우기의 되돌리기 조각(`restoreDeleteFragment`)이 그대로 맞는다. 짝 시작이 없는 다른 문단의 끝은 저장기가 내지
    않는다(`emit_orphan_field_end` — 문단 머리에 그런 끝이 있으면 한/글이 파일을 못 연다). 종전에는 차례를 끌어 골라 지우면 필드 시작이 남아
    서버 문서에 깨진 차례(»«TABLEOFCONTENTS)가 남았다.
36. 만들 위치 '현재 문서의 새 구역'(`makeTableOfContents` 요청 `newSection`): 한/글 2022 실측(UI 자동화 `out_ns`) — 캐럿 문단 뒤에서 구역을 나눠
    차례만 든 구역을 만들고 그 뒤 문단부터 다시 새 구역(구역 0 ~ 캐럿 문단 · 구역 1 차례 · 구역 2 나머지, 모두 `startNum page="0"` 이어서).
    rhwp 는 한 구역 안의 구역 나누기 문단(SectionDef·ColumnDef 컨트롤 + 나누기 종류 구역)으로 둔다 — 저장하면 같은 section0.xml 안의 둘째·셋째
    `hp:secPr` 이고 한/글은 그것을 구역 셋·5쪽으로 연다(다시 저장하면 section0~2.xml). 쪽 번호는 한/글이 만든 직후 값(구역을 나누기 전 쪽)이 아니라
    한/글 새로 고침 값과 같다. 새로 고침·다시 만들기는 차례 첫 문단의 구역·단 정의를 새 첫 문단으로 옮긴다(`splice_toc_paragraphs`). '새 탭'은
    새 문서와 같아 두지 않는다.

### 2026-10-29 생성계 문서 세로 조판 — 표 아래 주석·쪽 끝·다음 문단과 함께·행 나눔, 큰 그림 복사
저장 줄(linesegarray)이 없는 보고서 생성 문서(`재수강 분석보고서_v4`, 65쪽·표 60·그림 30)를 한/글 2022 재저장본·PDF 와 문단 단위로
견줘 고쳤다(`npm run layout:trace -- <문서> --run-hangul`). 종전: 64쪽(한/글 65), 본문 1쪽 끝 줄이 2쪽으로, 표 아래 주석마다 한 줄 빈칸,
그림 캡션 위에 주석 겹침. 지금: 65쪽, 41쪽(표 40 캡션)까지 모든 문단의 쪽·줄 위치가 한/글과 같다(±5HU).
37. **줄 바꿈만 있는 줄의 글자 크기** `line_breaking.rs` `line_break_char_font_size_px` — 그 줄 바꿈 글자의 글자 모양. `[표][줄 바꿈](1pt)` +
    `주: …(9pt)` 문단의 첫 줄을 9pt(900+92)로 재어 표와 주석 사이에 13px 가 비었다(한/글 textheight 100 · 다음 줄 +112).
38. **앵커 줄의 높이** — 자리차지 개체 앵커 + 줄 바꿈만 있는 줄은 한/글이 vertsize 를 문단 글자(900), 전진을 그 줄 글자(100+12)로 둔다.
    쪽 끝 판정은 vertsize — 표는 들어가도 앵커 줄이 안 들어가면 앵커 줄·글이 다음 쪽 맨 위로. 줄높이 900 + 음수 줄간격(-788)으로 나타낸다.
39. **글 있는 문단의 글자처럼 그림 줄** — 빈 문단과 같이 바깥 여백·캡션(`picture_flow_extra_height_hu`)을 줄 높이에 넣는다(주석이 캡션 위에 겹치던 것).
40. **쪽 끝 4px 여유** `paragraph/fit.rs` — 저장 줄이 하나도 없는 구역은 1HU 만(typeset 과 layout 이 같은 합성 줄이라 드리프트가 없다).
    본문 끝까지 20HU 남은 줄을 다음 쪽으로 넘기던 것. 줄 끝 = 본문 끝이면 넘긴다(`tac-fit+0`).
41. **다음 문단과 함께·문단 보호** `section/heading.rs` `keep_synthetic_paragraph_together` — 저장 줄 없는 문단에만(저장 줄은 한/글의 쪽 나눔을
    따른다). 다음 문단 첫 줄(표 문단이면 위 캡션 + 첫 행)까지 이 쪽에 안 들어가면 이 문단부터 다음 쪽. 종전에는 두 속성을 아예 보지 않았다.
42. **생성계 표를 선언 높이로 누르지 않음** `height_measurer.rs` `table_without_stored_cell_layout` — `fit_measured_table_to_declared_height` 의
    축소와 #5757 비례 축소를 칸에 저장 줄이 없는 표에서 끈다(머리행이 두 줄로 자라 모든 행이 0.967배로 눌려 한 쪽에 담기던 것, 한/글은 행 1112 그대로).
43. **행 단위(CELL) 표 + 글 host**(표가 문단 첫머리, 저장 줄 없음 — `synthetic_rowbreak_host_text_after_px`): 표를 다 놓은 뒤 아래 바깥 여백을 두고
    host 줄을 줄마다 쪽 끝을 보며 놓는다(`emit_synthetic_host_lines_after_table`, 통째 표·끝 조각·typeset 표 뒤 글 세 경로, host 는 '이미 그림'
    표시로 그리기 쪽 대체 그리기를 막는다). 종전에는 쪽 나눔이 끝 조각 뒤 글줄을 세지 않아(그리기만 함) 뒤 흐름이 50px 어긋나 쪽 끝 밖에 그렸다.
    조각마다 아래 바깥 여백까지 쪽 안에 두고(`partial_rowbreak_fragment_spacing_px` 반복 여백), 쪽 맨 위 통째 표의 2px 드리프트 허용을 끄며,
    통째 표는 끝이 본문 끝보다 1pt(100HU) 넘게 위여야 담는다(`synthetic_rowbreak_row_guard_px`). 한/글 실측(조판 시험 73사례, 2026-10-29):
    마지막 행 끝이 본문 끝 X HU 앞일 때 여백 57 → X≤156 다음 쪽·X≥160 이 쪽 / 여백 0 → X≤100·X≥130, 앵커 글자 크기·칸 줄간격·세로 병합과 무관.
44. **글 없는 host 표 뒤 아래 여백** — 저장 줄 없는 host 의 자리차지 행 단위 표는 통째·끝 조각 모두 표 뒤에 아래 바깥 여백(한/글 +57)
    (`synthetic_rowbreak_terminal_margin_px`, typeset 표 배치·`emit`·layout `PageItem::Table`/`PartialTable` 이 같은 값).
45. **본문보다 큰 그림의 복사** `clipboard.rs` `mark_oversized_pictures_size_protected` — 한/글은 붙여넣을 때 단 폭보다 큰 그림을 단 폭으로 줄인다
    (한/글 자체 복사·붙여넣기도 같다: 2025 보고서 75668×59865 → 42519×33632). 크기 고정 그림은 줄이지 않으므로(실측) 원본 본문보다 큰 그림만
    복사 조각(Hwp Native 변환 입력·한글 문서모델 둘 다)에서 '크기 고정'으로 싣는다. 결과: 두 경로 모두 원본 쪽과 화소 같음, 나머지 쪽은 한/글 자체
    복사 결과와 화소 같음(15쪽).
- 남은 차이: 표 40 캡션(KoPubWorld바탕체 Light 11pt + 라틴 글자) 한 줄 — 한/글은 두 줄로 나누고 rhwp 는 한 줄(폭 0.4px 차이, 줄바꿈 여유 50HU 안)이라
  그 뒤 쪽이 한 줄씩 어긋난다. 표지 첫 문단 -35px, 차례 표. 다른 생성 문서(착수미팅 71쪽)는 표 하나가 본문 끝 0.5px 밖까지 통째로 놓인다.
- 조판 시험지: `scripts/layout-probe-rowsplit.mjs <틀.hwpx> <out.hwpx>`(보고서 생성 스킬 서식 틀 필요 — 사용자 문서라 저장소에 두지 않았다) →
  `tests/hangul_roundtrip.py` → `layout-trace --hangul`. 고정 시험(`test:layout`)으로 옮기는 것은 다음 일.

### 2026-10-30 메모(MEMO 필드) 지우기

46. `paragraph.rs` `memo_slots`·`remove_memo_field`(시작·끝 표지 8유닛씩 — 끝 틈부터 닫는다, 글은 남김)·`memos_in_deleted_range`. 선택 지우기
    `delete_text_with_codes` 가 붙은 글이 모두 범위 안인 메모(빈 메모는 범위 한가운데·lead/trail 경계 틈)를 먼저 뺀다. `remove_code_control` 은 메모도 받는다.
47. `code_controls.rs` `code_control_at_native`: 붙은 글 없는 메모는 캐럿 자리 틈의 부호(`kind:"memo"`, `memoEnd`, 같은 자리 빈 메모 수 `memoCount`) —
    문단 맨 앞 Backspace 는 다른 부호처럼 합치기가 먼저. 붙은 글이 있는 메모는 조판 부호 보기일 때만(끝 표지 뒤 Backspace·시작 표지 앞 Delete).
48. `paragraph_layout.rs` `layout_click_here_and_bookmark_markers`: 조판 부호 보기에서 붙은 글 없는 메모를 `[메모 시작][메모 끝]`(한/글 2022 표시,
    누름틀 표지와 같은 길). 붙은 글이 있는 메모는 그리지 않는다 — 줄 글 조각이 필드 경계에서 나뉘지 않아 표지가 글과 겹친다.
49. `merge_from`: 글 없이 부호만 있는 문단(메모만 남은 빈 줄)의 글자 모양은 받지 않는다 — 빈 글 조각이 남아 빈 문단의 글자 모양(마지막 조각)이
    바뀌고 공유 문서와 서식이 어긋났다.

59. `serializer/hwpx/field.rs` `field_begin_open_tag`: 메모는 늘 `zorder`(순번 memo_index, 없으면 parameters 의 Number)·`metaTag=""` —
    zorder 가 없으면 한/글이 저장할 때 메모 끝(fieldEnd)을 모두 버린다(실측 19 → 0, 2026-10-30). `text_editing.rs` 세 범위 지우기: 선택이 빈 줄에서
    시작하면 그 줄의 메모를 뺀다(`Paragraph::remove_empty_line_memos` — 한/글: 메모 부호가 든 선택 = 메모째).

### 2026-10-30 도형(그리기 개체) 저장 — 한/글 COM 실측(`tests/fixtures/shapes_hangul.hwpx`·`shapes_hangul_edits.json`)

50. `object_ops/shape.rs` `release_removed_control_slot`: 도형·그림 지우기(`delete_shape_control_native`·`delete_picture_control_native`)가 글자 위치만
    8 당기고 글자 모양 경계(`char_shapes`)·영역 태그·형광펜은 그대로 둬, 지운 개체 뒤 8글자가 앞 run 의 글자 모양을 받았다(보고서 표지 선을 지우면
    공백 8칸이 다른 글꼴로 — 공유 문서에 서식 덩어리가 함께 생김). 같은 자리를 함께 당긴다.
51. `set_shape_properties_native`(본문·칸 경로): 사각형 꼭짓점(`x_coords`·`y_coords`)을 바뀐 크기(sz)가 아니라 로컬 좌표(orgSz, 없으면 sz)로 다시 쓴다.
    한/글은 꼭짓점에 크기/orgSz 배율을 걸어 그리므로 크기를 바꾼 사각형·글상자를 배율 두 번으로 크게 그렸다(9500→12500 이 16447 로). 렌더러는 이 좌표를 쓰지 않는다.
52. `serializer/hwpx/shape.rs` `write_rendering_info`: 행렬이 없는 묶음 안 개체(편집기 '개체 묶기'로 만든 자식)는 transMatrix e3·e6 에 묶음 안 자리
    (offset)를 싣는다. 한/글은 자식 자리·범위를 이 행렬로 재서, 단위 행렬이면 자식들을 묶음 원점에 겹쳐 묶음 크기로 늘여 그렸다(한/글 저장본 실측과 같은 꼴).
남은 것: 범위 지우기(`deleteRange`)는 떠 있는 도형을 지우지 않고 남은 문단으로 옮긴다(공유 문서도 그대로 따라감). 글맵시(hp:textart)는 읽지 못해
내보내기에서 빠진다(서버는 지우지 않고 지킨다). curSz 0 인 묶음을 다시 열면 자식을 늘이지 않는다(서버는 크기 바꾼 묶음에 curSz 를 채워 피한다).

### 2026-10-30 차트(hp:chart + Chart/chartN.xml) — 한글 COM 실측(`tests/fixtures/chart_hangul*.hwpx`, `tests/chart_fidelity.test.mjs`)

한/글은 차트를 `<hp:switch><hp:case …ooxmlchart><hp:chart chartIDRef="Chart/chartN.xml"/></hp:case><hp:default><hp:ole binaryItemIDRef="oleN"/></hp:default></hp:switch>`
와 꾸러미 `Chart/chartN.xml`(매니페스트에 안 올림)·`BinData/oleN.ole`(application/ole)로 쓴다. 맨 hp:chart 도 열고, 다시 저장할 때 대체 OLE 를 만든다.

53. `serializer/hwpx/context.rs` `ole_part_plan`: 지운 차트의 `Chart/chartN.xml`·대체 OLE BinData·매니페스트 항목을 내보내지 않는다(종전엔 개체만 빠지고
    부분이 남았다). 남은 차트 부분은 한/글처럼 문서 차례로 chart1·chart2… 로 다시 매기고(`shape.rs` `write_chart_element` 의 chartIDRef 도), OLE 는
    `oleN`·`.ole`·`application/ole` 로 쓴다. 문서 모델(bin_data_content)은 그대로라 되돌리기 스냅숏·순번 참조가 안전하다.
54. `shape.rs` `write_chart_switch`: 대체 OLE 의 배치·크기·글 감싸기·캡션을 차트와 같게 쓴다(편집기 옮기기·크기가 차트에만 걸려 hp:ole 가 옛 자리로 남았다).
55. `parser/hwpx/mod.rs`: `Chart/chart*.xml` 을 꾸러미 목록으로 다 읽는다(종전 chart1..64 를 차례로 읽다 빠진 번호에서 멈춰 뒤 차트가 빈 개체).
56. `object_ops/chart.rs` `insert_chart_native`(wasm `insertChart`): 차트 넣기 — 맨 hp:chart(글자처럼·위아래·그림 번호, 32250×18750) + 한/글이 다시
    저장하는 꼴 그대로의 Chart/chartN.xml(막대·가로 막대·꺾은선·원형 — 다시 저장본과 바이트 같음). 기본 자료는 한/글(엑셀) 기본 차트(항목 4 × 계열 3).
    값 고치기는 대체 OLE 가 없으면 ①(zip 부분)만 쓴다(종전 `nestedCopyNotFound` 거부).
57. `object_ops/table.rs` `delete_cell_shape_control_by_path_native`(wasm `deleteCellShapeControlByPath`): 표 셀 안 차트·도형 지우기(편집기가 본문 주소로
    보내 표를 가리켜 실패하던 것 — studio `deleteObjectControl`·잘라내기·메뉴 지우기가 셀 경로로).
58. `crates/rhwp-ooxml-chart` 그리기: 값축 고정 최소·최대(`c:scaling`)의 눈금(축 길이에 맞는 1·2·5 간격 — 0~5→1, 0~3→0.5, −5~5→2 …), 범위 밖 값은
    그림 영역 끝에서 자름(막대·누적·꺾은선 — 한/글: 최대 5 에 15 인 막대는 위 끝까지, 선은 끊김), 막대는 0 에서(음수는 아래로), 항목축은 값 0 자리
    (`c:crosses autoZero`), 꺾은선도 고정 범위, 자동 범위는 범위 5% 여유 + 축 길이에 따른 칸 수(세로 약 27px·가로 약 14px 에 한 칸, 3~10칸 — 같은 값
    1·2·5 가 높이 16000 이하 간격 2, 17000 이상 1), 10억 이상 지수 표기(1.0E+09), 눈금 글 폭을 모두 재 왼쪽 여백, 빈 칸(점 생략 `c:pt idx`)은 제자리.
    코퍼스 기준 시험 4개는 400×300px 합성 크기 대신 400×200px(높이 ≈15000)로 그린다(같은 값, 크기만 — 한/글이 크기에 따라 눈금을 바꾸므로).
남은 것: 값 칸이 빈 차트(희소 idx)는 데이터 편집 창이 거부한다(그리기·저장은 됨). 표 셀 안에는 차트를 넣지 못한다(본문만). 항목이 많거나 이름이 길면
한/글은 항목 이름을 기울이거나 건너뛰고 범례를 줄바꿈하는데 편집기는 가로로 겹친다. 계열 12개처럼 범례가 긴 차트는 한/글이 위 여유를 더 둔다
(0~20 대 0~15). 매니페스트 OLE 의 isEmbeded 는 한/글 0, 편집기 1(둘 다 열림), 지운 뒤 남은 OLE 번호는 다시 매기지 않는다(한/글은 ole1 부터).

### 2026-10-30 조판 부호 보기·부호 지우기 — 한/글 2022 실측(숨긴 한글 HAction, `tests/codes_view.test.mjs`)

60. `model/code_gaps.rs`(새): 글자 사이 틈의 폭 없는 부호 목록 `Paragraph::gap_codes`(논리 자리 = 틈 뒤 캐럿 자리, 틈 안 차례 = 글 붙은 필드 끝 먼저,
    그다음 컨트롤 차례 — `control_text_positions` 규약)·숨은 부호 여부·표지/창 이름, 칸 뒤 표지 `slot_labels`(글자처럼 취급한 개체·각주·자동 번호).
61. `renderer/layout/code_labels.rs`(새) `insert_code_labels`: 조판 부호 보기에서 줄을 다 놓은 뒤(줄 나눔은 그대로) 표지를 끼운다 — 틈 부호는 다음 칸
    앞, 칸 표지는 개체 뒤. 부호 자리를 가운데 품은 글 조각은 그 자리에서 나누고(글자 경계값을 `layout_positions` 로 옮김) 논리 차례가 뒤인 노드(글
    조각·그림·수식·각주 표지, 단 노드의 글자처럼 취급한 표·인라인 도형 자리)를 표지 폭만큼 민다. ↵ 는 끝 표지 뒤 빈 조각으로, 틈 끝 캐럿 자리에는
    폭 없는 자리 조각. 표지: #FF8000, 부호 run 의 글자 모양(자간·색 무시), 한글 1em·ASCII 0.5em, `editor_only`. `paragraph_layout.rs` 의 종전 표지
    (`collect_shape_marker_labels`·`layout_click_here_and_bookmark_markers` 의 [누름틀]/[메모]/[책갈피] — 47·48 을 대신함)는 끄고 안내문 자리만
    넘긴다. 글자처럼 취급한 표 문단(`layout_inline_table_paragraph`)은 같은 y 의 조각을 한 줄로 묶어 끼운다.
62. `render_tree.rs` `FieldMarkerType::CodeLabel(논리 자리, 틈 차례)`·`SlotLabel(논리 자리)`(`paint/json.rs` 도). `control_code_label` 은 표·그림·수식·
    사각형·글상자 개체에 붉은 `[표]` 를 개체 왼쪽 위에 더 그리지 않는다(`paint/builder.rs` 그림·수식 표지도) — 글자처럼 취급한 표의 첫 칸 글과 겹쳤고,
    한/글은 부호 자리(앵커·개체 뒤)에만 표지를 그린다. 머리말·꼬리말·각주 영역 표지는 그대로.
63. `cursor_rect.rs`: 보기 켬 기본 캐럿(틈 끝)은 앞 칸 표지·틈 표지 뒤(`get_cursor_rect_native` 뒤처리), 글자처럼 취급한 개체 문단의 캐럿 자리
    (`find_inline_flow_cursor_hit`)를 보기 켬에서도 쓰고 개체 뒤 자리는 표지 뒤, `hit_test_native` 는 표지를 누르면 앞/뒤 틈 자리(`codeGap`).
64. `code_controls.rs`: `getCodeGap`(틈 부호·글머리표 여부·문단 논리 길이), `getCodeDeleteTarget`(한/글 규칙 — 켬: 틈 안 바로 앞/뒤 부호, 끔: 숨은 부호
    건너뜀·글머리표 문단 첫 자리는 부호, 문단 첫 자리 Backspace·끝 Delete 는 부호 아님, 틈 자리를 모르는 캐럿은 글 붙은 메모 표지 건너뜀,
    [지움] 뒤 캐럿 틈 자리), `getCodeGapCaret`(틈 자리 캐럿 = 뒤 표지 왼쪽). 종전 `getCodeControlAt` 은 그대로(메모 시험 등).
65. rhwp-studio: `cursor.ts` 캐럿 틈 자리(`codeGap` — 화살표 한 번에 부호 하나, 끔이면 늘 보이는 부호 앞만), `input-handler-code-delete.ts`
    (엔진 규칙대로 묻고 지움, `skipOnce` 없앰, 머리말/꼬리말은 `deleteHeaderFooter`), `input-handler-text.ts` 합치기 뒤 캐럿(켬: 옮겨 온 부호 앞),
    `code-delete-dialog.ts` 조사(한글 아닌 끝 글자 → 를), `view.ts` 보기 바꿀 때 캐럿 다시 잼, `core/types.ts`·`wasm-bridge.ts`.
66. 표 칸·캡션·글상자: `getCodeGapCaretAt`(경로 틈 캐럿 — 칸 안 표지 왼쪽/오른쪽), `code_label_hit` 이 칸 표지도(칸 경로를 실은 적중),
    studio `cursor.ts` 틈 자리 상태·화살표가 칸 경로에도(`codeControlTarget`). 칸 안 지우기는 본문과 같은 `getCodeDeleteTarget`(숨긴 한/글 실측: 같다).
67. 틈 가운데 글 넣기 `insertTextAtCodeGap`(`code_gaps.rs` `code_gap_insert` — 새 글 스트림 자리 = 틈 끝 − 8 × 캐럿 뒤 부호 수, 캐럿 뒤 필드 시작·캐럿 앞 필드
    끝은 새 글 밖): 넣기 직전 thread_local 로 걸어 두고 `Paragraph::insert_text_at_caret` 이 한 번 꺼내 쓴다(본문·칸·경로 칸 넣기 경로·필드·리플로우 그대로).
    gap 없음(누른 자리)은 글 붙은 필드 끝이 없는 틈이면 틈 끝(종전에는 자리차지 도형 앞 — `inserts_before_inline_control` 이 글자처럼 취급 여부를 보지 않음).
    studio: `insertTextWithMutationEffects`·`replaceTextWithMutationEffects`(IME 조합), 넣은 뒤 캐럿 틈 0, `DeleteTextCommand` 되넣기는 지우기 전 틈 자리,
    `MergeParagraphCommand`·`MergeNextParagraphCommand` 는 이음매에 부호·글자처럼 취급한 개체가 있으면 두 문단 조각(captureDeleteRange)으로 되돌린다.
68. studio `input-handler-text.ts` `removeParagraphHeadAtStart`: 글머리표·문단 번호 문단 첫 자리 Backspace 는 머리 없음(applyParaFormat), 개요는 바탕글
    스타일(applyStyle 0) — 숨긴 한/글 실측, 다음 Backspace 가 합친다.
남은 것: 누름틀 표지 지우기는 종전 길, 각주 문단 끝 캐럿(보기와 상관없는 종전 어긋남), 좁은 칸에서 표지가 칸 밖으로 민 글 위 캐럿은 칸 끝으로 묶인다,
서버(engine/doc.js)는 받은 글을 틈 부호 앞에 넣는다(편집기 머리와 부호 차례가 다를 수 있음 — clean), 붙여넣기는 틈 자리를 따르지 않는다.

69. 문단 모양 '한 줄로 입력'(`hh:breakSetting lineWrap="SQUEEZE"` = ParaShape attr2 bits 0-1 == 1, 2026-10-30): 종전에는 칸(셀)만 보고 문단은
    무시해 표준서식 차례1·차례2 항목(한 줄로 입력)이 줄 정보 없는 문서에서 두 줄로 나뉘고, 한/글이 저장한 한 줄 정보가 있으면 넘친 글이 쪽 번호와
    겹쳤다. `style_resolver.rs` `ResolvedParaStyle.line_wrap_squeeze`, `line_breaking.rs` `squeeze_to_single_line`(다시 나눈 줄을 첫 줄 하나로 —
    강제 줄 바꿈·자리를 차지하는 개체가 든 문단은 그대로, 메모·필드 같은 폭 없는 부호는 괜찮다), `paragraph_layout.rs` 넘친 줄은 글자 폭은 두고
    자간을 고르게 줄인다(오른쪽 탭 줄은 탭을 뺀 글 폭 + 반 칸으로 잼). 한/글 2022 PDF 실측: 글자 상자 폭은 그대로, 글자 사이만 좁아진다(차례
    `[표 46] …` 줄 −1.8pt/글자, 빈칸은 덜). 한/글과 같은 압축량(빈칸 비율·탭 몫)까지는 맞추지 않았다 — 한 줄에 담기고 쪽 번호가 오른쪽 끝에 선다.

70. 표준서식 문서(2026-10-31, 따라하기 설명서를 표준서식으로 만들며 찾음):
    - HWPX 읽기 `parser/hwpx/mod.rs`: 구역의 `<hp:masterPage idRef>` 가 없을 때 매니페스트 차례로 바탕쪽을 짐작해 붙이는 대체 규칙이
      `masterPageCnt="0"`(바탕쪽 없음)을 밝힌 구역에도 걸려, 표준서식 앞부분 구역(표지·차례)이 본문 바탕쪽(머리 띠)을 얻어 차례 둘째 쪽부터
      띠가 그려지고 HWPX 로 저장하면 `masterPageCnt="2"` 가 되었다 → `section.rs` `section_declares_no_master_pages` 면 대체 규칙을 건너뛴다.
    - 차례 새로 고침 `toc.rs` `splice_toc_paragraphs`: 새 차례 문단으로 바꿔 끼울 때 첫 차례 문단의 쪽·단 나누기를 남긴다(구역 정의가 없는
      문단만). 종전에는 `<제목 차례>` 문단의 `pageBreak="1"` 이 사라져 차례가 표지 쪽에 붙어 그려졌다(한/글 새로 고침은 남긴다 — 표준서식
      템플릿의 한/글 저장본이 그 증거). 시험 `tests/manual_seed.test.mjs`.
71. 캔버스 글꼴 치환 기억(2026-10-31, studio `core/wasm-bridge.ts`·`core/local-fonts.ts`): `ctx.font` 를 칠 때마다(글자 조각마다 — 한 쪽에 수천 번)
    `substituteCssFontFamily` 가 대체 글꼴 사슬(`fontFamilyCandidatesForDisplay` → 규칙 셈)을 새로 셈했다. 호스트 글꼴로 바로 잡히지 않는 글꼴
    (빈 새 문서의 함초롬바탕·돋움)은 글자 하나 칠 때마다 쪽을 다시 그리는 데 수백 ms(프로파일: 3.3초 중 2.4초가 이 셈) — 14쪽 322문단 문서
    글자당 240~380ms. 같은 글꼴 문자열·같은 글꼴 상태(`fontLookupStateKey` = 설치 목록 판·호스트 글꼴 세대·수, 감지한 OS 글꼴 수)면 결과를
    다시 쓴다(4000개까지) → 33ms(보통 문서와 같음). 문단 하나에 줄 나눔 321개가 든 같은 문서도 280~490 → 83ms.
72. 그릇(표 칸·글상자) 안 떠 있는 표의 자리(2026-11-03, upstream #8322 칸·#8513 글상자) — 한/글 2022 실측 시험지(바깥 1×1 표 칸·글상자 ×
    자리차지/어울림/글 앞/글 뒤 × 문단/단/쪽/종이 × 왼쪽/가운데/오른쪽 × 오프셋 0·12774, 세로 기준·정렬·넘침·음수·문단 여백 추가 사례, 약 450개):
    - 세로 기준이 문단이면 가로 기준 영역은 문단 = 그릇 글 영역 − 문단 왼·오른 여백, 단·쪽 = 그릇 글 영역, 종이 = 그릇 상자(칸 안 여백·글상자
      안 여백 포함). 왼쪽 = 왼끝 + 바깥 왼여백 + 오프셋, 가운데 = 가운데 + 오프셋, 오른쪽 = 오른끝 − 폭 − 바깥 오른여백 − 오프셋. 배치 방식과
      무관하고, 그릇을 넘어도 당기지 않는다(넘친 부분은 잘린다). 세로 = 문단 위 + 오프셋 + 바깥 위여백(세로 정렬 무시).
    - 자리차지 표가 기준 문단 첫 줄과 겹치면 문단 글(표 앞에 쓴 글까지)이 표 띠 아래에서 시작한다 — 한/글 저장 줄도 그 자리(칸: 1980 + 769 + 283
      + 3400 + 283 = 6715). 글 앞/글 뒤 표는 흐름을 밀지 않는다. 어울림 표는 글이 옆으로 흐른다(미구현).
    - 세로 기준이 쪽·종이이면 그릇을 벗어나 쪽 좌표(가로 단·쪽·종이도 본문 단·본문·용지)로 놓는다(미구현 — 종전 갈래 그대로).
    - 종전 `compute_table_x_position` 중첩 분기의 "칸보다 좁으면 오프셋을 버리고 가운데"(#3308/#3820)와 그 예외들(#5787·#6787·글 앞/뒤)을
      `float_placement.rs` `nested_float_origin_x` 하나로 바꿨다(칸: `nested_float_frame` 을 `layout_horizontal_cell_paragraphs`·
      `layout_partial_table_cells` 가 문단마다 설정, 글상자: `shape_layout.rs` `layout_textbox_content`). 76076(HWP·한/글 재저장 HWPX) 칸 안 표
      15개가 한/글 PDF 와 맞는다(종전 HWPX 는 2.5~4.4px 오른쪽). 남은 일: 측정(`height_measurer`)은 글 앞/뒤 표 높이를 여전히 칸 내용에 넣는다.
73. 실문서A 각주 18·`<표 10>`(2026-11-04, 한/글 2022 쪽 그림·재저장 줄 대조, 본문 16·17·39쪽):
    - 표시가 든 본문 문단이 쪽을 넘고 그 각주의 저장 줄이 다음 쪽에서 다시 시작하면(각주 18: vpos 0·0·1172) 한/글은 앞 조각(첫 줄)을 표시 쪽
      각주 영역 맨 아래에, 나머지를 다음 쪽 각주 맨 위에 둔다. 종전에는 표시 쪽 수용을 각주 **전체** 높이로 견주어 통째로 다음 쪽에 놓았고,
      저장 줄 재시작 때문에 첫째·둘째 줄이 같은 높이에 겹쳤다 → `typeset/notes/footnotes/body.rs` 가 저장 재시작 조각이 있으면 앞 조각 높이로 견준다.
    - 글자 없는 앵커 문단의 문단 기준 어울림 표가 옆에 글이 흐를 자리를 남기지 않으면(표 폭 37133 > 단 36848) 한/글은 빈 줄을 표 바깥 상자 아래로
      내려 저장한다(캡션 끝 7740 → 50862 = 7740 + 283 + 42556 + 283). 표 원점은 문단 위(캡션 바로 아래 315px). 종전에는 저장 줄 스냅을 원점으로
      써서 표가 575px 내려가 쪽 밖으로 잘렸다 → `layout.rs` `stored_empty_square_table_pushdown_hu`(저장 사다리가 거리를 정확히 증명할 때만).
    - 단 기준 왼쪽 정렬 어울림 표도 자리차지 표처럼 바깥 왼쪽 여백만큼 안쪽(155 = 151.2 + 3.8) → `float_placement.rs`
      `square_column_left_outer_margin_left_hu`. 조판 회귀 17,467회: 같음 15,376 → 15,398(B 어울림 표 바깥 여백 사례 22, 같음→차이 0).
    - 남은 차이: 각주와 각주 사이 간격이 한/글보다 약 4px 좁다(한/글 줄 위 간격 16px, 엔진 12px — 종전부터).
74. 각주 줄 겹침(2026-11-04, 보강 회귀 F 96사례·실문서A 한/글 2022 PDF 대조):
    - 각주 문단을 그릴 때 표지 번호(`usize::MAX - 2000 - n`)가 `endnote_para_base` 보다 커서 미주 가상 문단으로 다뤄졌다 — 여러 줄 각주가 저장
      vpos 사다리로 놓여(쪽 첫머리 `0·0` 재시작이면 두 줄이 같은 높이) 겹치고, 마지막 줄간격이 두 번 빠져 다음 각주가 위로 올라왔다 →
      `layout.rs` `is_endnote_virtual_para`(각주 표지 범위 제외), `layout/paragraph_layout.rs` 다섯 곳.
    - 본문 각주 예약 높이를 그리는 값(`estimate_footnote_area_height_with_metrics`)으로 잰다. 저장 줄 높이 합만 쓰면 줄 사이 간격이 빠져
      여러 줄 각주의 실제 영역이 예약보다 커지고 본문 끝 줄과 겹쳤다(`typeset/notes/footnotes/body.rs`; rhwp 단위 시험
      `footnote_area_reserve_uses_section_shape_metrics` 의 기대값도 이 값으로).
    - HWPX 는 빈 꼬리말 밴드 회수와 각주 안전 여백(40px)을 쓰지 않는다 — 둘이 서로를 상쇄하던 보정이고, 그리기는 각주 영역을 본문
      바닥에서 위로 잡으므로 본문이 각주 영역 안으로 들어갔다. 한/글 2022 는 각주 끝 줄이 본문 바닥에 닿고 본문 줄은 그 위에 들어갈 때만
      둔다(`typeset/state/notes.rs`, `typeset/section.rs`; HWP5·HWP3 는 종전).
    - 표시 줄을 놓는 때에 각주 자리를 잡는다: 표시 줄 아래 들어가는 만큼(되도록 통째, 아니면 앞 몇 줄) 각주를 두고 표시 문단 뒤 줄은 그 위에
      들어갈 때만 이 쪽(채움 26·각주 3줄 → 각주 3줄 0쪽, 표시 문단 둘째 줄부터 1쪽; 채움 28 → 각주 첫 줄만 0쪽). 한 각주가 나뉘면 같은 쪽
      뒤 각주는 다음 쪽 → `boundary.rs` `first_footnote_reserve_break_line`, 표시 쪽이 이미 끝났으면 `body.rs` 가 그 쪽에 통째 또는 앞 조각.
    - 표시 문단 마지막 줄 뒤 줄간격·문단 아래 간격은 각주 영역과 겹쳐도 된다(F 채움 28 단일 줄, 실문서A 각주 13). 각주 첫 줄도 안 들어가면
      글만 있는 각주는 표시를 두고 통째로 다음 쪽(실문서A 108쪽 제목 문단 표시 78 → 109쪽).
    - 한/글 재저장본에서 각주 저장 줄이 쪽 첫머리 `0 → 0` 으로 다시 시작하면 표시 쪽 경계를 앞 조각 높이로 한 번 더 찾는다(F 채움 28·여러 줄
      표시·각주 3·5줄 재저장본의 겹침).
    - 회귀: 20261103 같음 15,600 그대로, 20261104 같음 7,419 → 7,507. F 겹침 84사례 → 0(본문·각주 영역, 각주 줄끼리), 실문서A 본문·각주 겹침 11쪽 → 4쪽,
      각주 줄 수가 한/글과 다른 쪽 15 → 5(쪽 수 127 = 한/글). 남은 4쪽(12·55·75·81)은 본문 줄 위치가 한/글보다 2~40px 아래인 종전 본문 흐름 차이다.
      각주 안 표가 쪽 끝에 걸린 사례(footNote/tbl straddle 재저장 69)는 한/글이 표를 두 쪽에 나누는데 엔진은 못 나눈다 — 종전에는 각주 영역이
      본문을 덮었고 지금은 표가 다음 쪽 각주로 간다(둘 다 차이, 기록 다시 고정). → 75 에서 나눔 구현.
75. 4차 조판 수정(2026-11-04, 한/글 2022 COM 시험지·재저장 vpos·실문서A PDF, 상세 `docs/LAYOUT_FIX_2026-11-03.md` 7장):
    - 각주 안 쪽 끝 표: HWPX CELL = 행 가운데서도(칸 글은 줄 경계, 한 줄도 안 들면 행 위 경계), TABLE = 행 경계만(첫 행이 안 들면 통째 다음 쪽 각주),
      NONE = 통째. 제목 줄은 다음 쪽 조각에 반복, 뒤 조각은 다음 쪽 각주 맨 위(구분선 아래 + 바깥 위 여백), 세로 오프셋은 앞 조각만, 나뉘는 표 문단은
      위 간격 없음. 칸 안에 개체가 든 행(상자표)은 자르지 않고 통째. 한/글은 나뉜 표의 저장 sz 에 첫 조각 높이를 적는다(예약에 쓰면 안 됨).
      엔진 이름 주의: `CellBreak` = HWPX TABLE, `RowBreak` = HWPX CELL. → `FootnoteFragment.float_cut`, `picture_footnote.rs` `split_footnote_for_capacity`.
    - 본문 쪽 끝 CELL 표 재저장본: 첫 조각 = 본문 끝 − 표 윗변 − 아래 바깥 여백 − 101HU, 밀린 앵커 줄은 끝 조각 끝 + 아래 여백 자리(앞 간격 없음),
      공백만 있는 host 도 한 줄 차지. 앞 간격(textPrev)은 같은 단에 같은 문단 표가 줄보다 먼저 놓였을 때만 뺀다(표만 넘어가는 상자표는 둔다).
    - 쪽 나누기 문단('제X장')이 쪽을 열면 앞 간격을 둔다(쪽 원점 기준). 쪽 넘긴 표의 host 글줄은 표 끝 + 아래 여백 140 + 글줄 + 뒤 간격 한 번.
      글 없는 표 host 의 앵커 줄은 줄 너비 0 이면 표 위 겹침(아래 여백 0 표는 표 뒤 아래 간격 생략), 너비 > 0 이면 표 뒤.
      문단 기준 자리차지 표는 첫 줄 들여쓰기를 더하지 않는다. 본문 각주 번호 = 번호가 든 글자 모양 × 0.75(기준선 줄 위 + 0.643em).
    - 회귀: 20261103 같음 15,615 → 15,806, 20261104 7,532 → 7,914(바탕 대비 같음→차이 0), 기록 다시 고정. 실문서A 본문 줄 dy>1px 253 → 111,
      각주 줄 5 → 0, 겹침 4쪽 → 0. 남은 것: 표 쪽 나눔 연쇄(65~79·111~114쪽), 표 위 −1.8px, 쪽 걸친 어울림 셀 나눔 표.
76. 나뉜 칸(HWPX CELL = 엔진 `RowBreak`)의 쪽 끝 마지막 줄(2026-11-11, 한/글 12.0.0.3146 숨은 COM — `CreatePageImage` 빨간 표지 줄 쪽 +
    재저장 칸 문단 vertpos 되감김, PDF 안 씀. 시험지 `scripts/layout-probe-cellcut.mjs`, 결과 `tests/fixtures/layout/cellcut-20261111/hangul_summary.json` 496사례):
    줄 윗끝에서 본문 끝까지 남은 높이 ≥ **줄 높이(vertsize) + 칸 아래 안여백 + 101HU** 이면 그 줄은 앞 쪽에 남는다(+100 은 다음 쪽).
    줄간격(160·180·300%)과 문단 뒤 간격(0·500)은 필요 없다. 글자 1000·1100·2000, 안여백 0·141·500, 문단 끝 줄 / 문단 가운데 줄(강제 줄 나눔),
    다음이 빈 문단 / 글 문단, 옆 칸이 같이 나뉨(공유) / 안 나뉨, **칸·표의 마지막 줄**(빈 host — 표가 통째로 들어갈 높이여도 나눈다) 모두 같은 문턱.
    75 의 '− 101HU', #7095·#8101 의 비끝 조각 inset 100HU 와 같은 상수.
    고치기 전 엔진(`1a692a7e…`): 저장 줄 없는 입력은 문턱이 1~100HU 이르고(비공유 11pt 는 정확히 +100 에서 남김, 20pt·공유 칸은 inset 없이 줄 높이만),
    표의 마지막 줄은 한/글 재저장본에서도 통째 수용(본문 끝 − 50HU 까지)으로 앞 쪽에 남겼다. Rust `empty_reset_shares_…`(비공유 기대 2)는 실측과 어긋나 3 으로 고침.
    고침(2026-11-11): `rowbreak_page_end_guard_applies`(문단 기준 자리차지·비 TAC·RowBreak·inset>0·native HWP5 저장 조판 제외) 표는
    ① 통째 수용도 표 끝이 본문 끝 − 100.5HU 안이어야 한다(`block/entry.rs` `page_end_guard_rejects_whole`, host 글 표의 기존 `available` 경계와 중복 없음),
    ② 조각 내용 수용 하단 = 본문 끝 − 바깥 아래 여백 − inset − 0.5HU(`rowbreak_fragment_bounds` — 일반 격자도, 저장 줄 표도; NO_LS 글줄은 HWP5 에서도).
    결과: 496/496(입력·재저장 모두), 회귀 시험 `tests/layout_cellcut_hangul.test.mjs`(경계 28쌍). 조판 회귀 두 묶음 29,949검사·pagesplit·`test:layout`
    은 고치기 전 엔진과 판정이 같다(새 차이 0). 표본 문서 74개 중 쪽 수 변화 0, 그림 트리 차이 4문서(REAL-police 65·113쪽, table-options 2개)는 모두
    조각 상자 하단 0.5HU(0.007px) 이동으로 생긴 0.1px 반올림 차이다. 운영 반영 2026-11-11 10:08(`ad6283b0…`).
77. 따옴표 줄 끝·run 없는 빈 문단·없는 글꼴·그림 선(2026-11-11, 한/글 12.0.0.3146 숨은 COM 재저장 줄·쪽 그림, PDF 안 씀 — `artifacts/test-failures-20261111/`,
    회귀 `tests/layout_hangul_probes_20261111.test.mjs` + `tests/fixtures/layout/hangul-probes-20261111/`). HWPX `breakNonLatinWord` 이름은 화면과 반대(KEEP_WORD = 글자 단위).
    - ASCII `"` 는 줄 꼬리 금칙이 아니다(v0.9.0 과 같음): 글자 단위 `가…가 "나다…` 는 `"` 까지 앞 줄(엔진은 `"` 까지 넘겨 1자 일찍 끊었다), 붙은 `가"나` 도 `"` 가 줄 끝.
      단 뒤에 붙은 영문 낱말과는 한 덩이(`가…가 "ABC…` → `"A…` 통째로 넘김, `char_mode_allows_break_after`). 줄 머리 금칙은 그대로(`가"` 는 앞 글자와 함께),
      `(`·`“` 는 꼬리 금칙, `'` 는 금칙 아님(fork 규칙 확인). 어절 단위(BREAK_WORD)는 `"나다…` 낱말을 통째로 넘긴다. 따옴표 57사례 57/57(고치기 전 56/57).
    - run 없는 빈 문단: 바탕글·글자 모양 0 이 7pt·20pt, 문단 스타일이 30pt 여도 줄은 10pt(vertsize 1000) — 한/글 재저장은 run 없이 두고 기본 글자 모양(10pt,
      글꼴 0)을 새로 만든다. 바탕글을 따르지 않으므로 엔진의 암묵 10pt(`materialize_missing_paragraph_defaults`) 유지, Rust `task1592` 기대를 10pt 로 고침.
    - 설치 안 된 글꼴(`Tom's Handwriting`)을 한/글은 한컴바탕 계열 명조로 그린다 — 엔진 체인(요청 face → 한/글 FontDB 기본 대체 → 일반 대체) 기준으로 시험을 고침.
    - 그림 lineShape `DASH` = 코드 3(촘촘한 점, 주기 4px), `DOT` = 코드 2(파선, 주기 7px) — 엔진이 맞고 시험 기대를 고침.
78. 글자처럼 취급한 표 + 줄 바꿈 + 글줄 문단의 쪽 나눔(2026-11-16, 한/글 12.0.0.3146 숨은 COM 쪽 그림 + 재저장 줄, PDF 안 씀 — 시험지
    `scripts/layout-probe-tachost.mjs` → `tests/fixtures/layout/tachost-20261116/`, 회귀 `tests/layout_tac_host_text.test.mjs`(test:layout)).
    저장 줄 없는 생성 문서(표준서식 보고서 생성기 출력)의 「표(캡션 위) + <줄 바꿈> + 주: … n줄」 문단에서, 조판(쪽 나눔) 흐름은 표 뒤 글줄만큼
    전진한 뒤 TAC 높이 상한(`typeset/controls/tac_reconcile.rs`)이 그 글줄을 도로 되감았다 — 저장 줄 경로(#8095 "표 줄 뒤 같은 저장 프레임의 글줄")는
    합성 줄(bit31)에서 멈추고 재구성 줄(`computed_host_lines`)이면 아예 돌지 않는다. 그리기는 글줄을 제자리에 놓으므로 뒤 문단부터 조판이 그리기보다
    위에 있어, 쪽 끝 문단이 본문 아래로 넘치고 쪽 수가 줄었다(사용자 보고서 한/글 76쪽 ↔ 엔진 73쪽, 시험지 6 ↔ 5). 또 표 줄과 첫 글줄 사이 줄간격을
    그리기·한/글은 지나는데(표 줄 vpos + lh + ls = 다음 줄 vpos) 조판만 빼서 문단마다 그 간격(9pt 110% 는 92HU)이 짧았다.
    고침: 합성 줄 문단은 상한에 현재 줄 구성의 표 줄(`tac_table_line_index`) 뒤 글줄 전부와 표 줄 줄간격 전량을 넣고(`measure`), 조판은
    `composed_tac_line_spacing_before_post_text` 로 표 줄 줄간격을 흐름에 더한다. 상한이 흐름을 되감으면 결정 기록에 `tacCap`(입력값 포함)이 남는다
    — 종전에는 기록 없이 덮어써 `layout:trace --decisions` 에 보이지 않았다. 줄 단위 분할도 `splitScan`(예산·끝 줄)을 남긴다.
    결과: 사용자 보고서(생성본) 한/글 76쪽 ↔ 엔진 76쪽, 본문 문단 520개의 쪽이 모두 같다(고치기 전 73쪽·323개 다름). 시험지 흐름 6쪽 문단·줄 위치 ±1.5px,
    쪽 끝 3종 57사례·캡션 번호 8사례 모두 한/글과 같다(`tests/layout_tac_host_text.test.mjs`). 조판 회귀 두 묶음은 고치기 전 엔진과 판정이 같다.
    쪽 끝 규칙(시험지 `--pageend` 19사례 × 강제 줄 바꿈 / 저절로 접힘 / 문단 보호, 사례마다 새 쪽에서 빈 줄로 높이를 맞추고 문턱에서 250HU 이상 떨어뜨림):
    - 표 줄이 안 들어가면 문단 통째 다음 쪽. 표가 들어가면 표는 그 쪽, 주석은 **줄마다** 들어가는 데까지 그 쪽(줄 윗변 + 줄 높이 ≤ 본문, 줄간격 제외)
      — 강제 줄 바꿈이든 저절로 접힌 줄이든 같다. 0.9.0 경로는 주석이 다 안 들어가면 주석 전부를 넘겼다 → 저장 줄 없는 문단은 `composed_tac_line_split`
      로 0.9.0 #7678 줄 단위 분할을 글자처럼 표에도 쓴다(저장 줄 문단은 그대로 — 미측정).
    - 문단 보호(keepLines)면 문단이 다 들어가지 않을 때 통째로 다음 쪽(빈 쪽에 들어갈 때). 종전 `keep_synthetic_paragraph_together` 는 컨트롤 없는
      문단만 보았다 → 글자처럼 취급한 표·그림·도형(과 폭 없는 표지)만 든 문단도 본다. 표준서식 보고서의 표 문단 모양(paraPr 30)이 문단 보호다.
    - 다음 문단이 쪽 나누기여도, 저장 줄 없는 문단의 한 줄 미만 넘침은 통째 수용하지 않는다(#1537 '글꼴 차이' 허용은 저장 줄 문단만) — 한/글은
      7줄 문단의 마지막 줄 하나를 다음 쪽에 두고(그 쪽에는 그 한 줄뿐) 쪽 나누기 문단을 그다음 쪽에 놓았다(보고서 본문 245·246번).
    - 줄 끝(참고): 한/글 줄 끝 시험(`artifacts/pagefix-20261116/lb-probe.mjs`, 보고서 글꼴 KoPubWorld바탕체 Light 11pt, 글 3종 × 양쪽·왼쪽 정렬 ×
      상자 = 엔진 자연 폭 − d, d −40~+160)에서 엔진(고친 뒤) 줄 수가 78/78 한/글과 같다 — 본문 글줄의 줄 끝은 맞는다.
    - **자동 번호의 줄 나눔 폭**(`composer/line_breaking.rs` `apply_auto_number_tokens_with_storage`): HWPX 파서는 자동 번호 자리에 공백 한 칸을 두고,
      그리기는 그 자리에 번호 글자를 투영한다(`auto_number_projection`). 줄 나눔은 그 칸을 공백 폭으로 재어, 한/글이 두 줄로 나누는 캡션을 한 줄로
      남겼다(보고서 [그림 16] 캡션 → 그림 줄 1,980HU 낮음 → 뒤 쪽이 모두 하나씩 당겨짐 — 위 37 '남은 차이' 표 40 캡션도 같은 까닭으로 보인다).
      한/글 캡션 시험(`artifacts/pagefix-20261116/capnum-probe.mjs`, 보고서 글꼴, 한 자리·두 자리 × 상자 = 번호를 글자로 쓴 자연 폭 − d, d −800~+400):
      한/글은 d > 0 이면(두 자리는 d = 0 부터) 나눈다 = 번호를 표시 숫자 폭으로 잰다. 고친 뒤 그 자리를 표시 문자열 폭의 나눌 수 없는 글자 토큰으로 바꾼다
      (쪽 번호·총 쪽수는 `resolved_fields` 의 한 글자 상자 규칙 그대로, 위 첨자 번호도 그대로). 저장소 시험지 `--capnum`(틀 글꼴 10pt, d ±150·±400).
      남은 차이: 상자와 자연 폭이 꼭 같은 경계(d = 0)는 엔진 글자 폭 오차(−2~+5HU) 안이라 갈릴 수 있다(보고서 글꼴 두 자리 d = 0: 한/글 두 줄, 엔진 한 줄).
      커닝을 켠 글자 모양은 커닝 측정이 토큰 폭을 다시 정하므로 이 보정이 닿지 않을 수 있다(미측정).
    언제부터: 이 보고서의 엔진 쪽 경계는 저장해 둔 빌드 11-01 → 11-12(운영 3324762a) 모두 같다(0.9.0 병합 11-10 에 51~54쪽 경계만 바뀜, 10-27 npm 0.8.7 은
    74쪽) — 최근 수정이 만든 회귀가 아니라 저장 줄 없는 문서 경로의 오래된 빈틈이다. 한/글이 다시 저장한 판(줄 정보 있음)은 고치기 전에도 76쪽·문단 520개의 쪽이
    한/글과 모두 같았다. 같은 날 `layout:trace` 의 한/글 문단 쪽이 인쇄 쪽 번호(구역 첫머리 '새 번호로 시작'에서 1로 되감김)였던 것을 물리 쪽으로 바꿨다
    (`scripts/hangul-oracle.mjs` `physicalParaPages`).
79. 끼운 문단 뒤 한/글 줄 나눔 보존 + HFT 글꼴 공백(2026-11-16, 한/글 12.0.0.3146 숨은 COM 재저장 줄 — 시험지 `scripts/layout-probe-fontspace.mjs`
    · `layout-probe-fontspace-inserted.mjs` → `tests/fixtures/layout/fontspace-20261116/`, 회귀 `tests/layout_fontspace_hft.test.mjs`(test:layout)).
    사용자 문서 「고등교육법 전부개정안 의안원문」(한/글 저장본에 편집기·AI 가 저장 줄 없는 문단 38개를 끼움) 엔진 80쪽 ↔ 한/글 81쪽: 27개 문단이
    한/글보다 한 줄씩 짧았다. 원인 둘이 겹쳤다.
    - **줄 나눔을 버림(11-10 0.9.0 병합 회귀)**: 끼운 문단 뒤 '복원 구간'(document.rs, 강제 쪽 나눔까지)의 한/글 저장 줄에 우리가 합성 표시(bit31)를
      붙이는데(낡은 세로 좌표만 근거에서 빼려는 뜻 — 줄 나눔·줄 높이는 유효), 0.9.0 `composer/stored_cell_reflow.inc.rs` `fresh_body` 는 합성 줄만인
      문단을 '로더가 만든 줄'로 보고 줄을 비운 뒤 다시 나눴다. 병합 전 엔진은 줄 나눔을 지켜 81쪽이었다. 고침: 그런 문단에
      `Paragraph::layout_source_text_partition`(IR 전용)을 달고 `fresh_body` 가 비우지 않는다. 편집 경로(text_editing.rs 쪽 나눔 고친 뒤 세로 좌표
      옮기기)도 같은 규칙. 글이 바뀐 문단(`stored_text_partition_dirty`)·새 줄 벡터(`replace_line_segs`)는 표시가 없다.
    - **HFT 글꼴 공백**: 한/글은 영문 슬롯이 HFT 인 글자의 '글꼴에 어울리는 빈칸'(useFontSpace=1)을 반각으로 잰다 — 한양신명조·한양중고딕·한양견명조
      × 10/12/14pt × 본문·표 칸 모두 14pt 697.7~702.1HU(useFontSpace=0 과 같음, 시험지 700칸). 엔진은 #7387 갈래(`style_resolver.rs`)가 HFT 영문
      프로그램(ENSMJ.HFT 등, 범위 33~126 — 공백 글리프 없음)의 공백을 표시용 TTF(HY신명조 ≈0.333em)로 읽어 줄에 글자가 더 들어갔다(시험지 280칸
      다름). 고침: 영문 슬롯이 공백을 갖지 않는 HFT 프로그램이면 글꼴 공백 없음(= 반각). upstream 의 "14pt 한양신명조 표 안은 기존 메트릭" 규칙은
      한/글과 맞지 않는다(표 칸도 반각) — 이 갈래 뒤에는 닿지 않는다. TTF 글꼴의 글꼴 공백(#7387 한컴 2024 확인)은 그대로, 재지 않았다.
    결과(엔진 계산값): 고등교육법 문서 81쪽 = 한/글, 문단 690개 쪽·줄 수 차이 0. 시험지 700칸·끼운 판 본문 420칸 모두 한/글과 같음(고치기 전 280·140
    다름). 문서함 사본 16개 중 바뀐 것은 이 문서뿐.

줄바꿈: 이 PC 의 git 설정(core.autocrlf=true) 때문에 작업 폴더 파일은 CRLF 다. 패치는 줄바꿈을 LF 로 맞춘 뒤 비교한다.

### 2026-11-07 HFT 윤곽 배포 종료 — TTF + 차이 있는 위치 정보

현재 웹은 HFT 추출 OTF를 배포하거나 로딩하지 않습니다. 기존 Studio·native 검색·CanvasKit 공급과
빌드 입력의 `fonts/hft`를 제거하고 원본/이전 자산은 `artifacts/hft-ttf-mapping-20261106/preserved/`에 보존했습니다.
`fontdata/`와 `artifacts/hft-native-*` 원본은 유지합니다. 이 작업 완료 당시에는 APK1.0.7을 철회하고 공개1.0.6을 유지했습니다.
그 뒤 사용자 후속 지시로 같은 TTF 위치 정보 엔진의 새 APK1.0.7/versionCode9를 빌드·게시했습니다.
추출 윤곽 없는37,544,484바이트 빌드이며 기존 코드8과 구분합니다. 검증·공개 해시는
`artifacts/apk-1.0.7-ttf-20261107/REPORT.md`에 기록했습니다.

`scripts/gen-hft-ttf-mapping.py`가 기존 Studio/엔진 대응표·FontDB·TTF 메트릭·읽기 전용 추출 자료로
491슬롯 바인딩/280메트릭 조합을 생성합니다. `renderer/hft_ttf_data.json`은 차이 있는370,999행만 가지며,
전진폭·왼쪽 여백 오프셋·기준선 오프셋·표시 문자만 저장합니다. 일치181행은 생략했습니다.
`renderer/hft_ttf.rs`는 측정과 최종 render tree의 공통 결정을 담당하고 TTF 윤곽 크기는 바꾸지 않습니다.
31프로그램의 U+2024는 TTF U+00B7로, SPMJ.HFT의 실제 위 방향 U+21DF는 TTF U+21DE로 그립니다.
원문과 저장 글꼴은 유지합니다. 추출 OTF의 hhea850/−150은 포장용 수치이므로 줄 높이 기준으로 쓰지 않습니다.

운영 WASM SHA256 `8bd810df506b25d366bbfe5fd2646fbd98fc633aaac55858788f4cd37d6d11e4`.
관리 API 정상 재시작과 공개 index→JS→해시 WASM,83파일 무결성, 이전 OTF326주소404를 확인했습니다.
Rust3/3·Node4/4·KoPub14/14동일·4경로20쪽 통과. 한/글2022 저장 기준29,949비교에 기존 차이5,927개가 남으며,
실패로 표시된12사례24경로는 작업 시작 엔진과 동일합니다. 전체 위치값 독립대조·실제 브라우저·native 출력은 미검증입니다.
자세한 수치·대응표·61미지원HFT/266누락TTF/44복합화살표 등 한계는 `artifacts/hft-ttf-mapping-20261106/REPORT.md`를 봅니다.

### 2026-11-06 HFT 원본 기반 오프라인 SFNT — 아래는 철회 전 이력

**당시 배포 상태(2026-11-06 22:13 KST; 현재 상태는 위 11-07 절 참조).** 아래 보류 기록 뒤 사용자가 이 후보의 운영 반영·재시작과 APK 배포를
명시적으로 요청했다. 최종 `bc68af03…`를 운영에 반영하고 관리 API로 정상 재시작했으며,
공개 409파일(추출 OTF326개 포함)의 SHA256을 전부 대조했다. 같은 엔진의 APK1.0.7/versionCode8도 게시했다.
Android15의 실제 오프라인 WebView에서5쪽 로딩·native60개 로딩·그리기·SPJGT/SPSMJ U+2024 중간 높이를 확인했다.
기존 한/글 차이5,927개와 미지원61개 등 한계는 그대로다. 최종 배포/공개 다운로드 근거는
`artifacts/hft-native-20261106/release-check/deploy/completion.json`이다. 아래 미배포·보류 문장은 그때의 이력이다.

HFT 변환 도구로 설치된 한/글 2022 HFT 중 326개에서 Unicode 전진폭 항목
388,461개와 기준선 좌표의 원곡선을 추출했다. `assets/fonts/hft/*.otf`는 3차 곡선을 그대로 보존한 OpenType CFF이며,
`renderer/native_hft_data.json`과 같은 폭을 쓴다.
선택은 명시적 HFT 슬롯·실제 glyph coverage·변형 프로그램으로 결정한다. 미지원 음절은 기존 SFNT 대체를 유지하고,
HY중고딕 TTF에 없는 기호는 사용자 지정 `fontdata/hft-font-policy.json`에 따라 추출 SPJGT를 선택한다.
문서에 저장되는 원래 글꼴 선언은 바꾸지 않는다.

HFT 영문 구두점·합성 Bold·부분 Italic coverage의 측정/paint 연결과, 표의 no-space Justify 말미 공백/N−1 간격을 수정했다.
2022 COM 기준 곡선·폭 360/360, 9쪽 456글자·문맥 77글자·표 132글자의 시작점 모두 1px 이내다.
Rust 29/29, 조판·쪽 나눔 18/18, SFNT 공급 3/3 통과. 전체 29,949 회귀의 새 악화는 작업 전 대비 0이며,
저장 기준 대비 기존 12개 실패는 남아 있다. 미지원 61개·힌팅·전체 glyph COM/실제 브라우저·native Skia는 미검증이다.
후보 WASM `46ba3b1f…`, Studio와 매핑표·무결성 결과는 `artifacts/hft-native-20261106/complete/`,
`extracted/runtime-mapping.csv`, `verification.json`에 있다. 상세 규칙·재생성·검증과 한계는
`docs/FONT_SYMBOL_MATCHING_2026-11-06.md`의 HFT 원본 기반 오프라인 SFNT 절을 본다.

**서버 반영 전 추가 검증 정정(당시 상태).** 후보는 `release-check/ready/engine-pkg`의 `bc68af03…`이며 당시 운영 미반영이었다.
폭 표의 font design 단위와 outline block 단위를 분리하고, Hanja/Symbol의 누락 폭 표와 명시적 0을 구분했다.
현재 326개 SFNT에 389,095개 Unicode 폭이 있다. HFT 누락 글자는 원문 FontDB의 H 경로를 따르며,
`±`의 영문 슬롯을 중립 상속으로 덮던 조판 경로와 `※`의 기호 슬롯을 고쳤다.
새 48개 특수문자 시작점은 저장/재조판 모두 2022 기준 1px 이내이고, 기존 665개 시작점도 통과했다.
29,949개 회귀의 작업 전 대비 새 악화는 0이지만 한/글과의 기존 차이 5,927개(그중 기존 실패 표시 12개)는 남는다.
작업공간 소실 후 사용자 승인으로 새 Ego 작업공간에서 최종 후보를 실제 Chrome156으로 확인했다.
Studio5쪽 로딩 오류0, 실제 Canvas195개 원점 최대 x0.0000151px/y0.0000041px 차이, 추출6개 바이트 해시 일치다.
120항목 중119개 원본 폭 차이는1/64px 이내이며 HY중고딕12pt •의 한컴바탕 내장 bitmap 폭 차이는 구분해 기록했다.
조건부 배포·재시작 요청의 무결성 조건을 충족하지 못해 운영 WASM·Studio·서버 인스턴스를 유지했다.
최신 근거는 `artifacts/hft-native-20261106/release-check/ready/verification.json`과 위 상세 문서의 마지막 절에 있다.

### 2026-11-03 조판 회귀 수정 — 한/글 2022 기준 17,467회 비교(`tests/fixtures/layout/regression-20261103`)

같음 6,144 → 12,948(같음→차이 0). 원인 유형별 수정·근거·남은 차이·측정 문제 후보는 `docs/LAYOUT_FIX_2026-11-03.md`, 축별 근거(한/글 COM 실험 경로)는 `artifacts/layout-fix-20261103/reports/`. 이번에 확인한 한/글 규칙 요약:
- 그리기 채움 `alpha` 는 정수 바이트(128 = 50%). 설치 안 된(폭 표에도 없는) 요청 글꼴은 한컴바탕 폭으로 줄을 나눈다.
- 글상자 `protect=0` 은 넘친 글에 맞춰 위·아래 안 여백 + 글 높이로 늘어난다(줄이지는 않음, 저장 sz=지정·curSz=늘린 높이, HWP 도 같은 짝). 묶음 높이는 자식 범위.
- 한/글 재저장 첫 줄은 문단 첫머리 자리차지 개체 아래로 밀린 줄이다 — 문단 기준 개체 원점은 문단 위. 자리차지·어울림 개체의 음수 세로 오프셋, 단·문단 기준 왼쪽 음수 가로 오프셋은 0.
- 각주 안 개체: 가로는 각주 글 상자 안에서 정렬, 세로 문단 위 + 오프셋, 자리차지 띠가 글을 밀고 각주 높이는 개체 바닥까지. 개체만 넘치면 개체만 다음 쪽 각주 맨 위. 미주는 쪽 첫 미주 줄~본문 바닥 틀.
- 머리말·꼬리말 개체는 모든 기준(종이 포함)을 머리말·꼬리말 틀로 잰다. 바탕쪽은 문단·단·쪽 = 본문, 종이 = 종이, 바탕쪽 글은 본문 위 기준.
- 표 칸·글상자 안 세로 쪽·종이 기준(또는 '쪽 영역 안 제한' 끈) 개체는 그릇을 벗어나 쪽 좌표에 놓이고 그릇 글을 밀지 않는다(본문 글은 민다).
- 쪽(단) 끝에 걸린 나누지 않는 표·그림은 개체만 다음 쪽(단) 맨 위(세로 오프셋 버림), 앵커·뒤 글은 이 쪽. 나뉜 칸에서도 개체만 다음 조각으로.
- 표 pageBreak: HWPX TABLE = HWP 1 = 행 경계에서만(첫 행이 안 들어가면 표만 다음 쪽), CELL = 2 = 행 가운데서도, NONE = 0 = 통째로. 표의 TIGHT/THROUGH 는 SQUARE 와 같이 다뤄진다(엔진 미반영).

### 2026-11-06 글꼴 선택 — 한글 2022 FontDB 우선

`renderer/hancom_fontdb.rs`는 `scripts/gen-hancom-fontdb.py`가 만든 FontDB와 실제 설치 SFNT 정보를 사용한다.
설치 글꼴/글리프 우선, 언어별 2022 대체 경로, KOR 기본 후보를 구분하며 Tahoma 등의 무조건 치환을 제거했다.
문서 substFont는 whole-font 부재와 missing-glyph를 구분하고, Bold 윤곽/일반 advance, Italic,
OS/2 width class를 유지한다. 실제 SFNT의 Canvas/SVG glyph-fit 압축을 중지하고,
전체 스타일명·가족명·실제 굵기/폭 등급을 함께 전달한다. 원본 문서의 fontRef를 고쳐 저장하지 않는다.

같은 857항목 U+2024 입력에서 한글 2022 폭 오차 0.01em 이내는 729 → 822, 새 악화 0건.
추출 가능한 PDF 원본 glyph 윤곽 818건은 선택 파일과 일치한다. HFT 원본 37건과 PDF 추출 실패 2건은 미검증이다.
세부 조건·새 표본 45건·재생성/검증 명령·2024 원본 부재의 한계는
`docs/FONT_SYMBOL_MATCHING_2026-11-06.md` 후속 절, 최종 WASM 해시와 매핑은
`artifacts/fontdb-2022-20261106/verification/engine.json`, `font-map-2022.csv`에 있다.

**2026-11-06 저녁 정정(웹 편집기 글꼴 회귀).** 위 변경의 `missing_glyph_policy::paint_override` 가
요청 글꼴이 가진 글자까지 모두 물리 전체 이름('KoPubWorld돋움체 Light' → 'KoPubWorldDotum Light',
'맑은 고딕' → 'Malgun Gothic', '한컴 고딕' → 'Hancom Gothic Regular')으로 바꿔 그렸다. 웹 글꼴 공급은 문서 이름으로만
글꼴을 준비하므로 편집기가 Noto Sans/Serif KR 로 그렸다. 이제 요청 글꼴의 GDI 가족(Regular/Bold/Italic 연결) 안에서 고른
글자는 문서 이름 그대로 그리고(`GlyphSelection.requested_family`), 요청 글꼴에 없는 글자만 FontDB 물리 이름을 쓴다.
또 `gen-hancom-fontdb.py` 의 `getDebugName(1)` 이 Mac 이름(=타이포 가족)을 골라 38개 face(KoPub*·Nanum*·Candara Light·
SamsungOneUI 등)의 굵기를 한 가족으로 묶었다 — KoPubWorld 돋움체 Light 굵게가 Bold 파일로, 나눔스퀘어 Bold 가 다른 굵기 폭으로
잡혔다. 생성기가 Windows(GDI) 이름 1 을 읽도록 고쳐 다시 생성했다(`full` 은 그대로, `family` 38행만 바뀜).
고친 엔진 `147810ef…`: 857항목 2022 폭 0.01em 이내 822(같음, 새 악화 0), 윤곽 818/0/39(같음), FontDB 표본 45/45,
그리는 글꼴 이름·글자 폭은 아침(07:14) 엔진과 같다(`artifacts/kopub-font-fix-20261106/probe-before.json`·`probe-after.json`).
남은 한계: 요청 글꼴에 없는 글자의 FontDB 대체 글꼴은 여전히 물리 이름('Haansoft Batang' 등)으로 그리며, 웹이 그 이름을 준비하지
않으면 Canvas2D 에서는 Noto 로 보일 수 있다(아침 엔진도 같았음, 미검증).

### 2026-11-12 편집기가 쓰는 값 = 한/글 2022 재저장 값(`research/edit-preservation-20261112/preserve/hangul_values.md`)
편집기 엔진 API 37사례의 내보내기를 한/글 2022 COM 으로 다시 저장해 secPr·그림·표·도형·수식 속성을 견줬다. 한/글이 다시 쓰는 값 중 편집기가 틀리게 쓴 것을 고침:
구역 기본 탭 간격(한/글은 `tabStopVal`(HWPUNIT)을 읽고 `tabStop`=2배 — 직렬화 tabStopVal=tabStop/2, 파서 tabStopVal 우선), 첫 쪽 테두리/배경 감추기 HIDE_FIRST(옛 HIDE_ALL 도 읽음),
회전·배율 행렬 f32 소수 6자리(끝 0 뺌), 타원 intervalDirty·hasArcPr·arcType(HWP5 attr 비트), 연결선 isReverseHV=0 생략, 수식 `hp:sz protect="0"`,
묶음 자식의 `hp:sz`·`hp:pos`·`hp:outMargin` 생략·id 0(한/글 저장본 223개의 묶음 자식 32개 모두 이 꼴 — 옛 꼴은 엔진이 자식 pos 를 offset 위에 한 번 더 더해 그렸다).
고치지 않음(한/글이 다시 계산·같은 뜻): 크기 바꾼 개체의 curSz·배율·회전 중심, 표 hp:sz(E1), 설명 글 CR 표기, 높이 0 선의 -nan 행렬.
남은 것: 이미 저장된 옛 꼴 묶음(자식 hp:pos 있음)은 편집기가 여전히 어긋나 그린다 — 한/글이 그 꼴을 어떻게 그리는지 실측 전(미수정).

### 2026-11-18~19 입력·편집 속도 — 조판 결과는 그대로(기억과 재사용)
조판 규칙은 바꾸지 않고 같은 계산을 되풀이하지 않게 한 변경 넷이다. 한/글 실측 근거가 새로 필요한 변경이 아니며, 모두 '고치기 전 엔진과 결과가 같다'로 검증했다. 수치·도구·배포 기록은 `CLAUDE.md` 의 '큰 표 문서의 타이핑 지연'·'표·그림을 끌 때의 지연'·'뒤 쪽이 밀리는 편집의 지연', 다시 재는 법은 `benchmarks/typing-latency/README.md`.
- `8b9ebafa73`(11-18): 표 전체를 훑는 판정 `table_has_reflow_block_cell_host` 를 표마다 한 번만(쪽 나눔 O(칸²) → O(칸)).
- `44f21eaf9c`(11-18): 칸 문단 줄 구성 기억(`renderer/composer/cell_compose_memo.rs`) — 글·폭·서식·측정 환경이 같은 칸 문단은 측정과 배치가 같은 줄 구성을 쓴다. 재개형 쪽 나눔을 시작할 수 없는 표는 구역 측정 전에 판정한다.
- `4c50a5a530`(11-18, 편집기 TS): 표·그림을 끄는 동안은 윤곽만 움직이고 놓을 때 문서를 고친다.
- `6376b2e312`·`7fd47902fd`(11-19): 문단 내용 지문으로 찾는 조판 기억(`renderer/layout_memo.rs`) — 문단 구성, 저장 줄 투영, 프레임 재구성(측정·쪽 나무 공용), 캔버스 글꼴 폭 요청. 칸 문단 줄 구성 기억도 구조·서식 편집 뒤에 남긴다.
- `dbf5972e3d`(11-19): 쪽 힌트 없는 표 칸 선택 사각형 질의(편집기 플러그인의 강조·캐럿 자리)가 표가 걸친 모든 쪽 대신 칸이 놓인 쪽만 렌더 트리를 짓는다(`document_core/queries/cursor_nav.rs` — #4128 의 `find_pages_for_cell_position` 행 겹침 수준, 종전 후보 차례를 지킨 부분집합, 줄 조각을 다 못 찾으면 종전 전체 후보로 다시 계산, 한 행짜리 표·투명 래퍼는 그대로). 642행 표 질의 한 번 89 → 5.5ms. 문서 1,236개의 질의 272,751개가 고치기 전 엔진과 같다(`artifacts/reflow-perf-20261118/selrect/summary.json`). 11-19 07:31 운영 반영.
- `cc938becf5`(11-20): 글자처럼 취급 표의 줄 점유·본체 높이 측정(`renderer/composer/inline_table_frame.rs measure_tac_table_with_storage` — 문단 구성의 표 높이 목록, 줄 나눔의 개체 크기, 쪽 나무)이 쪽 나눔·쪽 나무를 만드는 동안 문서의 칸 문단 줄 구성 기억을 쓰고(스레드 지역 범위 `reflow_table_memo_scope`), 구역 조판 한 번 안에서는 그 구역 문단의 표를 한 번만 잰다. 줄 나눔이 쓰는 줄 비운 사본 문단의 표는 사본이 사는 동안만 원본 표와 대응시킨다(`alias_reflow_tables`). 저장 줄 없는 TAC 표 163개의 86쪽 문서에서 Enter 1,866 → 112ms. 문서 403개 편집 차례·한/글 기준 29,949건이 고치기 전 엔진과 같다(`artifacts/enter-perf-20261120/H/summary.json`). 11-20 18:45 운영 반영.
- `0ecfd36dd8`(11-20): 구역 조판 체크포인트 — 편집한 자리 앞의 쪽부터 다시 조판한다(`renderer/typeset/section/checkpoints.rs`). 닫힌 쪽 두 개마다 `SectionTypesetJob` 사본을 남기고, 다음 쪽 나눔은 바뀐 문단보다 3문단 이상 앞이면서 뒤 문단을 가리키는 보류가 없는 사본(`is_quiet`)에서 하나 더 앞의 것에서 잇는다. 구역 전체에서 정한 값(`begin_summary`)·머리말 목록(뒤는 문단 수 차이만큼 옮겨 견줌)·문서가 아는 바뀐 자리(`typeset_unchanged_before`)·목록 주소·측정 환경·조판 기억 세대가 같을 때만. 조판 결과는 바뀌지 않는다: 검증 모드가 이어 간 구역마다 처음부터 한 조판과 견주고(HashMap 순서와 무관한 `canonical_pagination`), 운영 대비 편집 차례 403문서·한/글 기준 29,949건·비교 묶음 310 모두 같다. 문제 문서 80쪽 Enter 93 → 33ms, 86쪽 89 → 25ms(2쪽은 그대로 — 그 뒤 쪽이 모두 밀린다). CLAUDE.md '편집한 자리 앞 체크포인트에서 이어 조판'.
- `fb937d5aaf`·`5bec7337aa`·`0fed994531`(11-20): 뒤쪽 미루기 — 편집기가 켰을 때만(`setTypesetTailDeferral`), 편집한 문단이 끝난 쪽 뒤 2쪽까지 조판하고 새 조판의 열린 쪽 첫 항목이 지난 조판의 쪽 첫 항목(문단 수 차이만큼 옮김)과 같은 경계에서 멈춰 지난 쪽을 잠정으로 잇는다(`document_core/typeset_tail.rs`, `PageContent::into_shifted`). 남은 작업은 `stepTypesetTail` 로 쉬는 동안 끝내고 보통 후처리에 넘긴다. 맞는 경계가 없거나 8쪽보다 적게 남으면 끝까지 바로. 끝낸 결과는 운영과 같다(편집 차례 403문서·한/글 기준 29,949건·비교 묶음). 체크포인트 목록은 사본을 함께 쓴다(Arc). CLAUDE.md '뒤쪽 미루기'.
지켜야 할 것: **조판이 읽는 입력을 새로 더하면 해당 기억의 열쇠나 환경 표지(`DocumentCore::layout_environment_stamp`)에도 넣는다.** 문단 밖 상태를 읽는 문단(개체·누름틀·동적 필드)은 기억하지 않는다. 검증 모드 `setLayoutMemoVerify(true)` 는 기억에서 찾은 결과마다 새로 계산해 견준다 — 문서 403개 × 편집 36단계를 씨앗 둘로 돌려 대조 약 1,378만 번에 차이가 없었고, 저장된 한/글 기준 14,976 사례의 판정·관측값도 고치기 전 엔진과 사례별로 같았다(`artifacts/reflow-perf-20261118/seq/r4`·`r5`, `oracle/comparison.json`).
남은 것: 큰 표는 쪽 나눔 한 번이 표의 모든 줄을 다시 훑는다(재개는 '문서가 표 하나'일 때만), 중첩 표, 흐름이 바뀔 때 보이는 쪽 전체 다시 칠하기.

### 2026-11-19 rhwp 0.9.1 비교에서 확인한 결함 수정

`merge-090`에서 쪽 나눔과 개체 배치, 글줄·글꼴·그림 효과, 편집·저장 결함을 직접 수정했다. 비교는 한/글 2022 12.0.0.3146의 96dpi COM 쪽 그림과 재저장 HWPX, 두 엔진의 계산값으로 수행했다. 엔진 소스는 `d30da4150d`, Studio 대화상자는 `c976bce686`에 있다. [원 비교표](../artifacts/rhwp-091-com-20261119/comparison.html)

- 조판 42건과 기존 조판·저장 회귀 32건이 통과했다. 쪽 끝 빈 쪽, 저장된 첫 행 조각과 100·101HU 경계, 글상자 안 표와 앞뒤 개체 위치를 확인했다. 공동 앵커 표는 편집 직후와 HWP·HWPX 재개방에서 모두 2쪽이고 본문 표의 시작은 y=187.7px이다. 수정본 HWPX를 한/글로 열어 얻은 두 장의 COM 이미지도 한/글에서 직접 편집한 기준 이미지와 픽셀이 같다. [조판 결과](../artifacts/rhwp-091-fixes-20261119/layout-candidate-05.json) · [기존 회귀](../artifacts/rhwp-091-fixes-20261119/existing-candidate-05.log) · [공동 앵커 결과](../artifacts/rhwp-091-fixes-20261119/candidate-05/coanchor-roundtrip/result.json) · [한/글 재개방 첫 쪽](../artifacts/rhwp-091-fixes-20261119/candidate-05/coanchor-roundtrip/hancom-reopen/page-1.png)
- 편집·저장 129개 검사와 필드·표 29개, 메모 13개가 통과했다. 그림 삭제 뒤 원래부터 참조가 없던 자료와 Undo를 유지하고, 일반 HWPX와 무압축 저장에서 삭제한 그림 자료를 정리한다. 메모는 HWP·HWPX에서 부모 관계를 유지한다. [편집·저장 결과](../artifacts/rhwp-091-fixes-20261119/editing-v6/result.json) · [필드·표 결과](../artifacts/rhwp-091-fixes-20261119/field-controls-v4/result.json) · [메모 결과](../artifacts/rhwp-091-fixes-20261119/memo-v4/result.json)
- 표시 12개 입력의 23개 검사가 통과했다. 옆·아래 캡션, 각주 번호, 그림 가장자리와 반사, 연속 공백을 확인했다. 좁은 뷰포트는 실제 브라우저에서 대화상자 네 종류를 열어 10개 조건을 확인했다. [표시 결과](../artifacts/rhwp-091-fixes-20261119/rendering-runs/045f273cbce02189e4a5a43d532b0d404af009ab3a0eaee3c6cb1b93029d9af6/check-WJKg5C/report.json) · [뷰포트 결과](../artifacts/rhwp-091-fixes-20261119/mobile-dialogs.json) · [글자 모양 결과](../artifacts/rhwp-091-fixes-20261119/mobile-char-shape.json)
- MS_WORD 새 일반 줄은 실제 글꼴의 높이·기준선을 사용한다. 탭 쪽 그림과 재저장 기준을 통과했고, 두 추가 COM 문서의 글꼴·크기·간격·혼합 서식 49줄에서도 줄 높이와 기준선은 3HU 이내였다. 새 줄의 세로 글꼴 데이터도 `npm run gen:font-metrics`에서 함께 갱신한다. [Word 메트릭 결과](../artifacts/rhwp-091-fixes-20261119/candidate-07/word-line-metrics.json) · [최종 탭 검사](../artifacts/rhwp-091-fixes-20261119/editing-v7-word/result.json)

1차 격리 WASM의 SHA-256은 `2e3fef1f31ae98afc83b7ca2758f27aff16dbfc7fc7e113de222bb30e5566c0b`이며, 같은 WASM으로 Studio 빌드 패치 147개를 적용했다. 네이티브 기본 기능 라이브러리의 `cargo check`도 통과했다. 이 빌드의 마지막 변경은 Word 줄 글꼴 데이터였으며 다른 항목은 위 중간 검증 결과를 재사용했다. 인쇄 전용 표본과 복합 개체가 있는 MS_WORD 줄, 실제 휴대폰은 미검증이다. [Studio 빌드 로그](../artifacts/rhwp-091-fixes-20261119/studio-07.out.log) · [네이티브 검사](../artifacts/rhwp-091-fixes-20261119/native-check.err.log)

배포 전 회귀에서 중첩 표 분할로 달라진 36건을 발견했다. 중첩 표 안에 실제로 저장된 쪽 재시작이 있을 때 #8715의 행 절단 정보를 사용하도록 바꿨다(`2b6a4171fe`). 이어지는 일반 중첩 표의 하단이 8px 줄어든 12건은 표 격자의 높이와 셀 내용의 오프셋을 종전대로 계산하도록 고쳤다(`dc6868ada4`). HWPX 저장에서는 정리할 그림 자료가 있을 때만 문서를 복제하고, 남는 차트의 OLE 대체 자료 참조를 함께 갱신한다(`9910ba6d5c`). 일반 저장과 무압축 저장에서 차트와 대체 자료의 바이트를 확인했다. [1차 회귀](../artifacts/rhwp-091-deploy-20261119/candidate-07/versus-live.json) · [2차 회귀](../artifacts/rhwp-091-deploy-20261119/release-regression/versus-live.json) · [차트 저장](../artifacts/rhwp-091-deploy-20261119/chart-bindata-final.json)

운영용 릴리스 `dc6868ada4`의 WASM SHA-256은 `0cbf391b95389688526579dbb0a564fb5b489f6b6c13025e2cae63fb396382b4`다. 이전 운영본 `dbf5972e3d`과 한/글 2022 기준 14,976개 사례의 29,949건을 같은 입력으로 비교했다. 102건이 기준에 새로 일치했고 29,847건은 결과가 같았다. 기존 차이 2,338건이 남아 있다. 마지막 릴리스의 #8715·#8984 검증 7건과 조판·편집·저장 시험 47건이 통과했다. 수식 속성의 실시간 반영 시험 2건은 이전 운영본에서도 같은 값으로 실패한 기존 항목이다. [최종 회귀](../artifacts/rhwp-091-deploy-20261119/release-verified/regression/versus-live.json) · [조판 실측 대조](../artifacts/rhwp-091-deploy-20261119/release-verified/layout-cases.json) · [시험 로그](../artifacts/rhwp-091-deploy-20261119/release-verified/node-test.log) · [빌드 출처 확인](../artifacts/rhwp-091-deploy-20261119/release-verified/source-provenance.json)

11-19 15:04 KST 웹 편집기와 엔진 패키지를 운영에 반영한 뒤 붙여넣기의 판본 혼합을 추가 확인했다. 기존 글이 있는 1.5 문서에 1.2 문단을 붙여넣고 다시 열면 고정 줄간격이 이전 운영본 13.3px에서 후보 26.7px로 커졌다. 일반·무압축 저장 모두 같은 결과다. 기존 운영본에도 왼쪽 여백이 21.3px에서 42.7px로 바뀌는 문제가 있었다. 15:10 KST에 이전 WASM `10882820d8b5384984fd9120bf74b2ae63beea7e7818a3992bf58d1fa364571c`를 복구하고 공개 HTTPS 응답 11개를 확인했다. 서버 프로세스는 기존 상태다. 판본별 서식 변환 수정이 끝난 빌드에서 재검증한다. [붙여넣기 이전 운영본](../artifacts/rhwp-091-deploy-20261119/paste-previous-live.json) · [철회한 후보](../artifacts/rhwp-091-deploy-20261119/paste-withdrawn.json) · [배포 기록](../artifacts/rhwp-091-deploy-20261119/deployment.json) · [복구 기록](../artifacts/rhwp-091-deploy-20261119/rollback.json)

통합 릴리스는 문단의 길이를 출력 HWPX 판본에 맞춰 저장한다(`5586d8c00b`). 서버 판본 변환에서는 호환 줄간격 분기에 앞서는 평문 길이를 보존하고, 홀수 고정 길이의 여는·닫는 태그 쌍을 호환 분기의 빈 요소로 쓴다. 일반·무압축 저장과 재열기 8건에서 고정 줄간격 13.3px와 왼쪽 여백 21.3px가 유지됐다. 편집기와 격리 서버의 붙여넣기·저장·편집 시험 37건과 한/글 2022 기준의 1.2·1.4 원본 줄간격 대조 24건이 통과했다. 이전 운영본과 조판 29,949건을 대조한 결과 102건이 새로 일치했고 나머지 29,847건은 같았다. [붙여넣기 재열기](../artifacts/rhwp-091-deploy-20261119/combined/paste-verification.json) · [서버·편집기 시험](../artifacts/rhwp-091-deploy-20261119/combined/node-test.log) · [한/글 줄간격 대조](../artifacts/rhwp-091-deploy-20261119/combined/spacing-oracle/result.json) · [통합 대조](../artifacts/rhwp-091-deploy-20261119/combined/regression/versus-live.json)

11-19 15:52 KST에 통합 릴리스 `655bc694d8`을 운영에 반영했다. WASM SHA-256은 `1e4ed178e784cdb19934e462e32848ef37d4bacb6d789930280fb16fc365a19a`다. 공개 HTTPS 응답 11개를 확인했고, 15:53 KST에 관리 API로 서버를 재시작해 새 인스턴스와 같은 빌드가 공개 주소에서 응답하는 것을 확인했다. [통합 릴리스 배포·백업 경로](../artifacts/rhwp-091-deploy-20261119/combined/deployment.json) · [서버 재시작 결과](../artifacts/rhwp-091-deploy-20261119/combined/server-restart.json)

인계받은 실문서A원 목차 사본으로 배포된 WASM을 추가 확인했다. 61문단과 121문단을 각각 새 문서, 기존 문서의 빈 문단, 기존 텍스트 뒤에 붙여넣는 여섯 조합에서 서식과 탭 보존, 저장·재전송·재열기가 모두 통과했다. [실문서 검증 결과](../artifacts/rhwp-091-deploy-20261119/combined/toc-verification.json)

네이티브 `rhwp` 패키지의 HWPX 헤더 직렬화 시험 50건이 통과했다. 문단 호환성 기본값이 빠진 시험 생성자 6곳을 보완했다(`655bc694d8`). Rust 작업공간 전체 시험은 로컬 사본에 `rhwp-contracts` 시험이 읽는 `version_policy.md`가 없어 중단됐다. [헤더 시험](../artifacts/rhwp-091-deploy-20261119/combined/native-rhwp.out.log) · [전체 시험 중단 기록](../artifacts/rhwp-091-deploy-20261119/combined/native-header.err.log)

#### 2026-11-19 저녁 재검 — 반영 여부 다시 확인(`artifacts/rhwp-091-audit-20261119/`)

위 비교 결과가 운영 엔진에 제대로 들어갔는지 다시 확인했다. 검증은 모두 하위 검증 에이전트(Opus 5.5 high)가 했다.

- 판정 스크립트 전체를 15:52 운영 WASM `1e4ed178…` 에 처음으로 다 돌렸다(그 전에는 중간 후보에만 전부, 최종본에는 #8715·#8984·줄간격만). 조판 42·편집 저장 142·필드 29·MS_WORD 줄 49·공동 앵커 4 는 통과, 표시 23개 중 **차트 값 축 1건이 실패**했다(값 290·300 → 한/글 288~302, 운영 0~350). 소스 `655bc694d8` 에는 수정이 있고 WASM 에만 없었다. 그 빌드는 작업 폴더 `artifacts/rhwp-091-release-src` 에서 공유 캐시 `target/pr-review` 로 돌았고, 15:25:37 에 다른 작업 폴더(수정 전 소스)가 같은 캐시에 컴파일해 둔 `rhwp-ooxml-chart` 를 cargo 가 최신으로 보아 재사용했다(빌드 로그에 그 crate 의 Compiling 줄이 없다 — cargo 는 작업공간 crate 의 지문을 작업공간 기준 상대 경로로 매긴다). 17:21 에 다른 작업이 `--fast`(release-test) 빌드를 운영에 올리면서 차트는 다시 맞았다. `scripts/build-engine.mjs` 는 이제 캐시마다 마지막으로 쓴 소스 폴더를 적어 두고 다르면 작업공간 crate 를 다시 컴파일하게 한다. [판정 재실행](../artifacts/rhwp-091-audit-20261119/A/summary.json)
- 조판 기억: 운영 WASM 에서 비교 입력 95개 × 씨앗 2, 넓은 묶음 403개(모두 21,348단계)의 켬·끔·검증 모드 지문이 같고 불일치 0. Rust lib 시험 3,860 통과·57 실패(실패 목록은 11-19 새벽 기준과 같음), `npm test` 에 엔진 탓 새 실패 없음. [조판 기억](../artifacts/rhwp-091-audit-20261119/B/summary.json) · [Rust·Node](../artifacts/rhwp-091-audit-20261119/C/summary.json)
- 처음 비교 때 준비만 하고 재지 않은 입력 11개를 한/글 2022(12.0.0.3146) COM 쪽 그림으로 쟀다. 8개는 엔진과 같고 3개가 달랐다(셋 다 rhwp 0.9.1 은 한/글과 같다). [실측 대조](../artifacts/rhwp-091-audit-20261119/D/summary.json)
  - `8686-offset`(HWP·HWPX): 세로 오프셋이 있는 칸 안 자리차지 표 위 공간에 한/글은 뒤 문단 줄을 앞 줄 바로 아래(779 → 801px, 1692HU)에 두고 표 윗선은 834·878px 다. 엔진은 그 줄을 첫 표 아래(856px)로 보냈다. upstream `4a9405f981`·`c9833393d2` 를 옮겼다(`6b2a7ca083`/`2a2a208001`): 저장 호스트 줄이 인증한 배제(Exclusion) 프레임은 흐름을 표 아래로 전진시키지 않고, 뒤 문단의 첫 줄이 띠와 겹칠 때만 띠 끝으로 보낸다(`clear_topbottom_bands`). 행 높이·세로 정렬은 띠 끝을 칸 내용 끝으로 센다(`stored_host_exclusion_bottom` — 측정과 배치가 같은 프레임). upstream 의 뒤 정리 `9d49c7719e` 는 받지 않았다(우리 갈래는 나란히 무리를 먼저 본다).
  - `pk40987-center-2000`: 저장 줄 없는 세로 가운데 정렬 글상자에서 한/글은 문단 기준 자리차지 표를 글과 함께 내린다(T1 308, 표 378~454, A1 460px). 엔진은 글만 내리고 표는 위 정렬 자리(209px)에 두었다. 배치한 흐름을 옮길 때 떠 있는 개체의 앵커(문단 위 y, `hc_para_tops`)도 같은 양만큼 옮긴다(`c2731e8534`/`640511ef10`).
  - **남은 차이** `float-cell-empty` 6쪽: 그림만 든 칸의 저장 줄 없는 빈 문단. 한/글 그림 행 135·132px, 엔진 143.3·141.6px. upstream `6fbe40034a`(자리 줄을 400HU 가 아니라 실은 값만큼 뺀다)를 옮기면 행 높이는 135.3·132.3px 로 맞지만, 표의 측정 높이가 선언 높이와 같아지면서 글자처럼 취급 표가 다른 쪽 나눔 갈래를 타 표가 24px 내려간다(255.2 → 279.2px, 한/글 윗선 259px). 함께 고쳐야 해서 받지 않았다 — 변경은 브랜치 `audit/rhwp-091-8971-pending`(`affeeabe44`). 같은 쪽의 6×8 표(글자처럼 취급, 저장 줄 없음) 윗선도 한/글 713px 에 엔진 752.5px 다(원인 미조사).
- 보충 판정 `artifacts/rhwp-091-audit-20261119/check-layout-extra.mjs`(기대값은 위 한/글 실측)와 기존 판정을 한 번에 돌리는 명령: `npm run test:rhwp091 -- --pkg <후보>`.
- 배포 `cand-2`(11-20 11:41 운영 반영, 사용자 승인, 재시작 없음 — 이전 운영본 `backups/rhwp_091_audit_deploy_2026-11-20_114143/`): 그때 운영 소스 `72755da255` 에 위 두 커밋을 더해 전용 캐시로 만든 release 빌드, WASM SHA-256 `95faf36538935d6209dab93a73dea186d36203aa11175a4e2a2c5f64398f5845`. 그때 운영 `a4575cab…`(17:21 의 `--fast` 빌드)과 견줘 판정 묶음 7개가 통과하고(알려진 차이 1 = 위 #8971), 한/글 2022 기준 14,976사례 29,949검사가 모두 그대로이며(새 차이·악화 0, 새로 일치 0), 편집 차례 403문서 14,508단계의 켬·검증 모드 지문이 같다. 표준 회귀 묶음에는 이 두 변경이 작동하는 조건(세로 오프셋이 있는 칸 안 자리차지 표, 저장 줄 없는 세로 가운데·아래 글상자 안 개체)의 사례가 없다 — 고친 효과의 근거는 위 한/글 실측 입력이다. 실제 브라우저와 앱은 미검증이다. [후보 검증](../artifacts/rhwp-091-audit-20261119/E/final/summary.json) · [반영 도구](../artifacts/rhwp-091-audit-20261119/publish-candidate.py)

#### 2026-11-20 쪽 끝을 채운 표 뒤 문단 — 11-19 #8984 수정의 빈틈

11-19 의 #8984 수정(끝 조각이 쪽 끝에서 끝나고 넘길 꼬리가 없으면 다음 쪽으로 넘기지 않는다)이 뒤에 놓을 문단이 남아 있을 때도 쓰여, 쪽 끝을 채운 표 뒤의 표·문단이 같은 쪽의 그 표 위에 겹쳐 놓였다. 11-19 15:52 배포부터 11-20 12:26 까지 운영에 있었다.

- 발견: Codex 의 표 성능 작업 보고서(`artifacts/codex-engine-20261119/REPORT.md`)가 합성 문서 `benchmarks/typing-latency/03_분할표_2400칸.hwpx`(25행 × 4열 표 24개, 저장 줄 없음)의 쪽 수가 오전 엔진 20, 이후 운영 19 라고 적었다(어느 쪽이 한/글과 같은지는 그 작업의 범위 밖).
- 한/글 2022(12.0.0.3146) COM 쪽 그림 96dpi + 재저장 HWPX: 20쪽. 표 22 는 12쪽 291~1040px(56250HU, 본문 남은 높이보다 14HU 넘침)을 채우고 표 23 은 13쪽 맨 위(vpos 0, 81~831px)에서 시작한다. 11-19 오전 엔진(`dbf5972e3d`)은 모든 문단·표 상자가 한/글과 같았고, 운영 엔진은 표 23 을 12쪽 310.7px 에 놓고(표 22 와 겹침) 뒤 표가 한 쪽씩 당겨져 19쪽이었다. 대조군(표 하나 600행)은 세 쪽 모두 20쪽. [실측과 표 24개 위치](../artifacts/rhwp-091-audit-20261119/post-deploy/split03/tables.md) · [기준 JSON](../artifacts/rhwp-091-audit-20261119/oracles/split-tables-03.json)
- 원인: 쪽 끝 컷 경로(`typeset/table/continuation/fragment/emit.rs`)는 중간 조각으로 끝나므로 끝 조각이 남기는 배제 띠(`add_visible_float_exclusion`)와 문단 흐름 끝(`record_stored_paragraph_flow_end`)을 남기지 않는다. 종전에는 그 뒤 반드시 쪽을 넘겨 문제가 없었다. 넘김을 미루자, 저장 줄 없는 빈 호스트(`ParagraphFloatFlow::ComputedEmptyHost`)가 문단을 닫으며 흐름을 `앵커 + 한 줄`(210 → 229.3px)로 되돌렸고(`finish_paragraph_float_flow`), 뒤 표는 띠 없이 그 자리에서 시작했다. #8984 의 한/글 실측 세 문서는 모두 표가 마지막 내용이었다.
- 수정(`d867486d1d`): 미루기 조건에 "아직 놓을 뒤 문단이 없다"(`st.table_flow_successor(...)` 없음)를 더했다. 뒤 문단이 있으면 11-19 오전까지와 같이 다음 쪽으로 넘긴다(한/글: 뒤 표는 다음 쪽 vpos 0). 같은 문단의 뒤 개체(공동 앵커 둘째 표)는 11-19 규칙 그대로다. `finish_paragraph_float_flow` 가 흐름을 옮기면 쪽 나눔 결정 기록에 `floatFlowEnd` 를 남긴다.
- 검증(하위 검증 에이전트, 최종 WASM `b99afe7db114d2de…`): 03 문서 20쪽·모든 문단이 한/글 기준과 같고 오전 엔진과 쪽 나무가 글자 그대로 같다. 판정 묶음 7개 통과(보충 판정에 03·02 문서 6개 추가), 한/글 기준 회귀 29,949건이 직전 운영과 모두 같고(오전 엔진 대비 fixed 102·newOrWorse 0), 편집 차례 403문서의 켬·검증 지문이 같다. 편집 차례에서 직전 운영과 달라진 문서 2개는 모두 이 경우였다(`01_작은표_64칸` 은 34단계에서 표가 쪽 끝을 채우자 뒤 문단 "표 끝"이 표 위 586.4px 에 겹쳤고, 후보·오전 엔진은 2쪽 맨 위에 둔다). [검증 요약](../artifacts/rhwp-091-audit-20261119/F/summary.json)
- 11-20 12:26 운영 반영(`cand-3`, 사용자 승인, 재시작 없음 — 이전 운영본 `backups/rhwp_091_audit_deploy_2026-11-20_122644/`). `merge-090` = `d867486d1d`.
- 남은 것: 표가 마지막 흐름 내용이라 미룬 경우에도 계산 빈 호스트의 흐름은 앵커 줄로 되돌아간다. 그 뒤 구역 끝 미주처럼 본문 끝 흐름을 읽는 내용이 있는 경우는 한/글로 재지 않았다. 표준 회귀 묶음에는 "쪽 끝을 채운 표 + 뒤 문단" 사례가 없다 — 위 두 합성 문서 판정이 그 자리를 지킨다.

#### 2026-11-20 중첩 표의 일부 저장 줄과 셀 안에 떠 있는 표의 열 경계

한/글 2022 12.0.0.3146으로 실문서의 편집용 HWPX를 열었다. 96dpi 쪽 그림에서 1·2쪽은 픽셀 단위로 같았다. 이전 엔진은 1쪽에서 안쪽 6행 표 두 개의 첫 행만 그렸고 바깥 표의 아래선도 약 115px 위에 두었다. 3쪽 가장 안쪽 표의 가운데 세로선은 엔진에서 x326.1px, 한/글에서 x335px였다. [한/글 쪽 그림·재저장본](../artifacts/layout-mwonrmype829b3-20261120/baseline-verification/hangul) · [수정 전 엔진 좌표](../artifacts/layout-mwonrmype829b3-20261120/baseline-verification/baseline-measurements.json)

- `4fb9e1a1ad`에서 글자처럼 취급하는 중첩 표의 호스트 문단에 저장 줄이 없으면 안쪽 행을 다시 측정하도록 했다. 한/글에서 같은 높이로 그린 두 합성 문서 중 한쪽에만 뒤 문단의 저장 줄 한 개가 있었다. 이전 엔진에서 이 줄 하나로 가장 안쪽 5행 표가 160px에서 15.4px로 줄었다. 문단의 줄 높이와 표를 그리는 경로가 같은 측정 결과를 사용한다. [합성 문서 한/글 실측](../artifacts/layout-mwonrmype829b3-20261120/regression/hangul-deep-final/measurements.json)
- HWPX 표의 각 행이 같은 물리 폭으로 닫힐 때는 셀 안 여백, 최소 내용 폭과 칸 간격을 포함한 폭을 문단과 테두리에 적용한다. 한/글에서 좌우 안 여백이 각각 510HU인 두 셀은 각각 최소 1,303HU를 차지했다. 떠 있는 표도 열 경계를 유지하고 부모 셀 밖에서 그리기가 잘렸다. 표 선언 폭, 셀 폭, 글자처럼 취급 여부를 바꾼 합성 문서에서 확인했다. [합성 문서 한/글 실측](../artifacts/layout-mwonrmype829b3-20261120/regression/hangul-width-final/measurements.json)
- `npm run test:layout`에 저장 줄의 유무와 중첩 표의 폭·열 경계·부모 셀 클립을 검사하는 9건을 추가했다. 기준값은 합성 문서의 한/글 2022 재저장본과 쪽 그림에서 읽었다. [회귀시험](../tests/layout_nested_tables.test.mjs)
- 격리 릴리스 WASM `6e5d71b8419a33ed59cd9e4c7e188eca335f944a9af0bfcb7377639af4c602fe`에서 실문서의 표 15개를 대조했다. 1·2쪽 표의 위치와 크기가 같고 1쪽 바깥 표의 아래선은 y715.3px, 3쪽 안쪽 세로선은 x335.0px였다. 한/글 96dpi 쪽 그림과의 최대 편차는 가로 경계 63개에서 1.2px, 세로 경계 42개에서 1.4px, 부모 셀 클립 12개에서 0.5px였다. 무편집 내보내기 후 다시 열어도 세 쪽 렌더 트리의 해시가 각각 일치했다. 웹 표시는 편집기의 WASM 렌더 좌표로 확인했다. [원본 대조](../artifacts/layout-mwonrmype829b3-20261120/release/verify/original-comparison.json) · [재열기 대조](../artifacts/layout-mwonrmype829b3-20261120/release/verify/roundtrip-comparison.json) · [2쪽 수정 전후](../artifacts/layout-mwonrmype829b3-20261120/release/verify/control-comparison.json)
- 셀이 행·열 순서이면 임시 배열 없이 너비를 계산한다. 600행·4열 문서를 두 릴리스에서 각각 4회 열어 얻은 열기·20쪽 렌더 트리 계산 시간의 중앙값은 443ms와 433ms였고, 20쪽의 렌더 트리 해시가 모두 같았다. 다른 세션이 동시에 빌드하던 단일 PC의 측정값이다. [측정 원자료](../artifacts/layout-mwonrmype829b3-20261120/regression/benchmark-table-release.json)
- 최종 릴리스에서 기본 조판 34건과 표 전용 61건이 통과했다. 쪽 나눔 288사례의 두 경로에서 새 차이는 0건이었다. 기존 한/글 회귀 14,976사례의 29,949개 관측값과 판정은 이전 운영 WASM `b99afe7d…`와 모두 일치했다. 한/글과의 기존 차이 2,338건이 남아 있다. [전체 비교 결과](../artifacts/layout-mwonrmype829b3-20261120/regression-suite-6e5d71b8419a/full/versus-live.json)
- 2026-11-20 17:40 KST 운영 웹 편집기에 반영했다. Rust 표 모듈 81건이 통과했다. 17개 파일을 교체하고 공개 HTTPS 다운로드 10건의 내용을 확인했다. 공개 편집기의 JS와 WASM, 공개 작업본으로 다시 계산한 세 쪽의 렌더 트리가 각각 한/글과 대조한 릴리스 결과와 바이트 단위로 일치했다. 교체 전 파일은 `backups/rhwp_091_audit_deploy_2026-11-20_174012/`에 보관했다. [Rust 시험](../artifacts/layout-mwonrmype829b3-20261120/release/verify/native-table-result.json) · [운영 배포 기록](../artifacts/layout-mwonrmype829b3-20261120/release/deployment.json) · [공개 문서와 엔진 검증](../artifacts/layout-mwonrmype829b3-20261120/release/public-verification-20261120084107329/summary.json)
- 공개 WASM의 rhwp 0.9.1 비교시험 7묶음에서 310개가 통과했다. 기존 차이 #8971 한 건이 남았고 실패와 미검증은 각각 0건이었다. [7묶음 결과](../artifacts/layout-mwonrmype829b3-20261120/release/rhwp091-verification-6e5d71b8419a/summary.json)
- 18:08 KST 같은 커밋을 전용 캐시로 빌드한 `1389174865d03d71…`를 운영에 반영했다. 이전 WASM과의 512바이트 차이는 JPEG 소스 경로, 경로 길이, 정렬과 주소 이동에서 나왔다. 14,976사례·29,949개 관측과 판정은 이전 두 공개판과 각각 같았다. 공개 HTTPS 10건의 파일 무결성을 확인했다. [전용 빌드 배포 기록](../artifacts/layout-mwonrmype829b3-20261120/reproducible/deployment.json) · [회귀시험](../artifacts/layout-mwonrmype829b3-20261120/reproducible/regression-suite-1389174865d0/summary.json) · [바이너리 비교](../artifacts/layout-mwonrmype829b3-20261120/reproducible/wasm-data-address-proof.json)
- 18:11에 받은 공개 작업본에는 1쪽 바깥 표의 본문 배치·안 여백과 일부 셀 내용 등이 바뀌어 있었다. 배포된 JS·WASM과 이 작업본으로 세 쪽을 다시 계산하고, 같은 입력을 한/글 2022에서 열어 96dpi 테두리·부모 클립을 비교했다. 세 쪽 15개 표 모두 1.5px 기준 이내였다. [두 작업본의 변경점](../artifacts/layout-mwonrmype829b3-20261120/reproducible/public-verification-20261120091155745/zip-and-section-diff.json) · [현재 작업본 한/글 대조](../artifacts/layout-mwonrmype829b3-20261120/reproducible/public-verification-20261120091155745/live-hancom-comparison.json)

#### 2026-11-23 한 칸에 놓인 표의 쪽 영역 제한과 캡션

- 운영 작업본 30판의 두 번째와 세 번째 표는 병합 칸 하나에 일반 표 두 개가 있었다. 한/글 2022 12.0.0.3146의 `CreatePageImage`에서 쪽 영역 제한을 켠 표는 칸 안에 놓였고, 제한을 해제한 표는 바깥 본문 문단에 앵커를 두었다. 제한된 표 아래의 빈 줄은 칸 높이에 포함됐다. 제한 전환, 오프셋, 컨트롤 순서, 저장 줄 유무를 바꾼 사본으로 대조했다. [실제 문서 쪽 그림](../artifacts/table-2-3-oracle-20261123/hancom-reference/page-1.png) · [표별 표시색 쪽 그림](../artifacts/table-2-3-oracle-20261123/variants/marked-both-com/page-1.png)
- `318f558037`의 `reflow_block_cell_flow`가 칸 안의 점유와 본문 기준 원점을 만들고, 행 높이 측정과 표 배치가 같은 결과를 사용한다. 표 위아래 캡션을 칸의 세로 정렬에 포함했다. 캡션 표 앞의 단일 단 정의를 뺀 사본은 한/글 쪽 그림이 픽셀 단위로 같았다. HWPX 빈 문단에서는 같은 위치에 겹친 0길이 run 중 문단 끝의 글자 모양을 적용한다.
- 운영 릴리스 `d2f20f82127f72621e23826faee7a9bdea258cd71bd7468eb1b5129f8f9ef643`에서 원본과 한/글 재저장본의 표 경계 45개를 각각 비교했다. 최대 편차는 96dpi 기준 0.5px였다. 조판·붙여넣기·저장 시험 97개가 통과했고, 관련 조판 384사례의 768개 관측에는 운영 이전판 대비 새 차이와 악화가 없었다. 공개 웹에서 받은 WASM으로 30판을 다시 계산한 결과도 0.5px 이내였다. 같은 입력에서 바깥 표를 글자처럼 취급으로 전환한 대조본에는 세로 배치 차이가 남아 있다. [쪽 그림 대조](../artifacts/table-2-3-oracle-20261123/comparison-release-resaved-com.json) · [조판 회귀](../artifacts/table-2-3-oracle-20261123/frame-audit/versus-production.json) · [공개 검증](../artifacts/table-2-3-oracle-20261123/comparison-public-com.json) · [배포 기록](../artifacts/table-2-3-oracle-20261123/deployed.json)
