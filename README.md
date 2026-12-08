# HWPX Cowork

**한/글 문서를 웹에서 함께 편집하고, 각자의 구독 AI로 검토하는 도구입니다.**

[![개인 구독 AI로 검토하고 반영하는 흐름, 한/글과 HWPX Cowork 사이의 양방향 복사, 줄·쪽 나눔과 편집 성능 개선](docs/assets/readme-overview.svg)](docs/assets/readme-overview.svg?raw=1)

**[다운로드](#1-다운로드)** · **[설치 없이 웹에서 열기](https://nagmint12.github.io/hwpxcowork/)** · **[데모](#2-데모)** · [앱 소개](https://nagmint12.github.io/hwpxcowork/about.html) · [개인정보처리방침](https://nagmint12.github.io/hwpxcowork/privacy.html) · [서비스 이용약관](https://nagmint12.github.io/hwpxcowork/terms.html)

## 1. 다운로드

| 플랫폼 | 받기 |
|---|---|
| Windows 10·11 (64비트) | **[최신 설치 파일 `HwpxCowork-Setup-<판>.exe`](https://github.com/nagmint12/hwpxcowork/releases/latest)** |
| 웹 브라우저(설치 없음) | **[개인 편집기 열기](https://nagmint12.github.io/hwpxcowork/)** — 내 HWP·HWPX를 열어 메모하고 HWPX로 저장 |

### (1) 설치

1. 받은 설치 파일을 실행합니다. 관리자 권한은 필요 없습니다.
2. **Windows의 PC 보호** 창이 뜨면 [**추가 정보**] → [**실행**]을 누릅니다(설치 파일에 아직 코드 서명이 없습니다).
3. [**다음**] → [**설치**] → [**마침**]을 누르고, 바탕화면의 **Hwpx Cowork**를 엽니다.
4. 처음 실행할 때 사용 방식을 고릅니다.
   - **혼자 쓰기** — 이 PC의 문서를 혼자 편집합니다.
   - **여러 사람과 함께 쓰기** — 이 PC가 공동 작업 서버가 됩니다.
   - **AI 실행기만** — 이미 있는 서버에 내 구독 AI만 연결합니다.

0.7.2부터는 앱이 GitHub 릴리스에서 바뀐 파일만 받아 업데이트합니다. 켤 때 조용히 받아 두고 알림으로 알려 드리며, 다음에 켤 때 적용됩니다(**도움말 → 업데이트 확인…**). 앱 본체가 바뀐 판과 0.7.1 이전 판에서는 새 설치 파일을 다시 실행합니다. 지울 때는 **설정 → 앱 → Hwpx Cowork → 제거**를 누릅니다.

## 2. 데모

[rhwp](https://github.com/edwardkim/rhwp) 편집기를 바탕으로 다음 기능을 더했습니다.

### (1) AI 반영

<img src="docs/assets/readme-ai-apply.webp" width="100%" alt="AI 제안을 [모두 반영]하자 본문의 21,199명이 21,135명으로 글자 모핑되고, 새 문장이 한 글자씩 입력되는 화면">

AI에게 요청하고 받은 제안을 [**반영**]하여 바로 본문에 적용 가능합니다. 
이는 내 구독 AI로 검토가 가능하며 AI에게 맡기면 제안과 메모가 돌아오고, 반영과 거절은 사람이 정합니다. Codex(ChatGPT 구독)나 Claude Code(Claude 구독)를 연결하므로 API 키나 별도 요금이 필요 없습니다.

### (2) 한/글 편집 경험 향상 

글자 서식·표·그림·캡션을 한/글과 컨트롤+C,V로 주고받습니다. 지원 범위는 복사 방향과 환경에 따라 다릅니다.
줄·쪽 나눔과 표·그림 배치를 한/글에 맞추고, 긴 문서의 편집 지연을 줄였습니다.

### (3) AI로 Office 문서 편집 

HWPX와 함께 DOCX·PPTX·XLSX·PDF·Markdown·HTML을 탭으로 열어 편집합니다([GenOffice](https://github.com/genspark-ai/genoffice) 사용).

### (4) 함께 쓰기

PC를 공동 작업 서버로 열고 참여자를 추가합니다. 참여자는 각자의 토큰과 구독 AI로 참여합니다. 구독 AI는 서버에 공유되지 않고 각자 MCP로 접속하여 본인의 요청만 해결합니다. 


## 3. AI 연결

**Windows 앱**: 메뉴 [**AI → 실행기 관리…**]에서 실행기를 더하고 Codex 또는 Claude Code를 고른 뒤, 브라우저에서 본인 계정으로 로그인합니다. 다른 서버에 참여할 때는 서버를 **다른 서버**로 고르고 서버 주소와 내 토큰을 넣습니다.

**명령줄**(Windows·macOS·Linux, Node.js 22 이상): 저장소 폴더에서 실행합니다.

```powershell
npm ci
setx HWPX_COWORK_TOKEN "내-개인-토큰"    # macOS·Linux: export HWPX_COWORK_TOKEN=…
codex login                               # Claude Code: claude auth login
npm run worker -- --provider codex --url "https://서버주소/mcp"   # Claude Code: --provider claude-code
```

`setx` 뒤에는 터미널을 새로 엽니다. 이 PC의 서버에 연결할 때는 `--url`을 뺍니다.

자세한 안내: [운영·AI 연결 매뉴얼](docs/DEPLOYMENT_AND_AI_GUIDE.md) · [개인 에이전트 연결](docs/AGENT_SETUP.md) · [API 실행기](docs/API_MCP_AGENT.md) · [문서함 권한](docs/LIBRARY_SPEC.md)

## 4. 개발

엔진(`vendor/rhwp/pkg`)과 편집기(`studio/dist`)는 미리 빌드되어 있어 Rust 없이 실행됩니다.

```powershell
npm ci
npm test                                   # 임시 폴더·모의 AI — 유료 API를 부르지 않음
node scripts/prepare-genoffice.mjs         # (선택) office 문서 기능 — git·Rust 필요, 처음 5~20분
node scripts/package-windows-desktop.mjs   # → artifacts/windows-desktop-<날짜>/installer/HwpxCowork-Setup-<판>.exe
```

- 엔진을 고쳐 빌드하려면 Rust 1.93.1(`wasm32-unknown-unknown`)과 `wasm-bindgen-cli 0.2.127`을 설치하고 `npm run build:engine` → `npm run build:studio`를 실행합니다.
- 엔진은 [rhwp](https://github.com/edwardkim/rhwp) v0.9.0에 우리 수정(`// [hwpx-cowork]` 표시)을 병합한 fork입니다. 새 판을 합치는 절차는 [docs/RHWP_0.9.0_UPGRADE_2026-11-09.md](docs/RHWP_0.9.0_UPGRADE_2026-11-09.md)에 있습니다.
- 설치 파일을 만들 때 Electron·Node·NSIS를 공식 배포처에서 받습니다(인터넷 필요). 코드 서명은 하지 않습니다. Google Drive 연결 키는 저장소에 없으며, 직접 만든 OAuth 클라이언트를 `.env.local`에 넣으면 함께 묶습니다([설정 안내](integrations/google-drive/SETUP_REFERENCE.md)).
- 명령줄 MCP 클라이언트: `node cli/hwpx-mcp.mjs --help`([예제](cli/README.md)). Windows 앱에는 `resources\payload\app\cli\hwpx-mcp.cmd`로 들어 있습니다.
- 실제 문서로 만든 조판 회귀 자료와 그 자료를 읽는 일부 Rust 시험은 저장소에 없습니다. 작업 원칙은 `AGENTS.md`·`CLAUDE.md`에 있습니다.

<details>
<summary>폴더 구성</summary>

| 폴더 | 내용 |
|---|---|
| `server/` | 서버(REST·WebSocket·MCP·AI 실행) |
| `engine/` | Node 쪽 HWPX 처리(메모·변경 추적·표·서식) |
| `web/` | 웹 화면(Vue 3, 빌드 없음) |
| `studio/` | 편집기 패치·협업 플러그인과 빌드 결과 `dist/` |
| `vendor/rhwp/` | 엔진·편집기 원본(rhwp fork)과 엔진 WASM `pkg/` |
| `integrations/` | GenOffice(office 문서)·Google Drive 연결 코드 |
| `deploy/` | Windows 앱(`desktop/`)·설치형 묶음(`portable/`)·GitHub Pages |
| `cli/` | 명령줄 MCP 클라이언트 |
| `scripts/` · `tests/` | 빌드·묶음·실행기 도구 · 시험 |

</details>

## 5. 라이선스

Apache License 2.0 — [`LICENSE`](LICENSE) (Copyright 2026 nagmint12). 고치거나 다시 배포할 때는 [`NOTICE`](NOTICE) 의 원작자 표기를 함께 실어야 합니다. 제3자 고지: [`NOTICE.md`](NOTICE.md).
제3자 구성 요소: rhwp(MIT, `vendor/rhwp/LICENSE`·`THIRD_PARTY*.md`), [GenOffice](https://github.com/genspark-ai/genoffice)(Apache-2.0 — office 문서 기능, 저장소에는 없고 `scripts/prepare-genoffice.mjs` 로 받으며 Windows 앱에는 빌드가 들어 있음), 편집기 글꼴(`studio/dist/fonts/FONTS.md` — 각 글꼴의 라이선스), npm 의존성(각 패키지 라이선스).

**저작자와 출처 표시**

- HWPX Cowork(hwpx-cowork)의 저작자는 nagmint12이며, 2026-11-18부터 이 저장소에서 공개하고 있습니다. 공개 이력은 커밋과 [릴리스](https://github.com/nagmint12/hwpxcowork/releases) 기록에서 확인할 수 있습니다.
- 누구나 Apache License 2.0에 따라 쓰고, 고치고, 다시 배포할 수 있습니다. 다시 배포하거나 게시할 때는 [`LICENSE`](LICENSE) 사본과 [`NOTICE`](NOTICE)의 원작자 표기, 소스의 저작권 고지를 그대로 싣고, 고친 파일에는 고쳤다는 표시를 해야 합니다(제4조).
- 이 라이선스는 이용을 허락할 뿐 저작자를 바꾸지 않습니다. 원작자 표기를 지우거나 빼고 다시 배포·게시하는 것, 이 프로그램이나 고친 판을 자신이 처음 만든 것으로 표시하는 것은 이 라이선스가 허락하지 않습니다.
- 'HWPX Cowork'·'hwpx-cowork'라는 제품 이름은 출처를 밝히는 데 필요한 범위에서만 쓸 수 있습니다(제6조).
- 표기 예: "이 프로그램은 [hwpx-cowork](https://github.com/nagmint12/hwpxcowork)(Copyright 2026 nagmint12, Apache License 2.0)를 바탕으로 합니다."

### (1) rhwp

HWPX 엔진·편집기(`vendor/rhwp`, 빌드 결과 `vendor/rhwp/pkg`·`studio/dist`)는 [rhwp](https://github.com/edwardkim/rhwp)를 바탕으로 고친 판입니다.

- 라이선스: MIT License, Copyright (c) 2025-2026 Edward Kim — 전문 [`vendor/rhwp/LICENSE`](vendor/rhwp/LICENSE)
- rhwp가 쓰는 구성 요소: [`vendor/rhwp/THIRD_PARTY.md`](vendor/rhwp/THIRD_PARTY.md)·[`vendor/rhwp/THIRD_PARTY_LICENSES.md`](vendor/rhwp/THIRD_PARTY_LICENSES.md)
- rhwp 원저작자와 upstream 프로젝트는 이 수정판을 만들거나 보증하지 않았습니다.

### (2) GenOffice

office 문서 기능(DOCX·PPTX·XLSX·PDF·Markdown·HTML)은 [GenOffice](https://github.com/genspark-ai/genoffice)를 씁니다.

- 라이선스: Apache License 2.0, Copyright 2026 Mainfunc, Inc.
- 저장소에는 GenOffice 소스가 없고, `scripts/prepare-genoffice.mjs`가 정한 커밋을 받아 빌드합니다. GenOffice 원본 소스 파일은 고치지 않았습니다.
- Windows 앱에는 그 빌드가 들어 있고, 설치 폴더의 `resources\payload\NOTICES\`에 GenOffice의 LICENSE·NOTICE·제3자 고지와 바꾼 점을 함께 둡니다.

### (3) 글꼴

문서가 쓰는 글꼴이 PC 에 설치돼 있으면 그 글꼴을 쓰고, 없을 때만 함께 실린 공개 라이선스 글꼴로 대신 그립니다. HWPX 편집기는 문서가 쓰는 글꼴이 PC 에 있으면 그 글꼴로 그리고, 없으면(예: 한/글이 없는 PC 의 함초롬·HY 글꼴) 함께 실린 공개 라이선스 웹 글꼴(`studio/dist/fonts/` — Noto·나눔·Pretendard 등)로 대신 그립니다.
줄·쪽 나눔은 엔진에 든 글자 폭 표로 계산하므로 글꼴이 대신 그려져도 같습니다(글자 모양만 달라집니다).
office 편집기(GenOffice)는 문서가 쓰는 글꼴이 PC 에 없으면 GenOffice 가 원본에 넣어 둔 공개 라이선스 글꼴(Word 기본 글꼴과 폭이 같은 Liberation·Carlito·Caladea, GenOffice 한글 폭 맞춤 글꼴, Noto CJK 일부, 수식용 KaTeX, PDF 표준 글꼴)로 대신 그립니다(글꼴을 고르는 차례는 GenOffice 규칙 그대로).
이 글꼴들은 Windows 앱에 고치지 않은 그대로 들어 있고(목록 `scripts/genoffice-approved-fonts.json`), 저장소에서 쓸 때는 `scripts/prepare-genoffice.mjs` 가 GenOffice 와 함께 받습니다.

### (4) 한글과컴퓨터 권리 고지

본 제품은 한컴의 HWP 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다. [한컴 HWP·OWPML 문서 형식 공개](https://www.hancom.com/support/downloadCenter/hwpOwpml)

한컴오피스 한/글 프로그램의 저작권은 주식회사 한글과컴퓨터(Hancom Inc.)에 있습니다. [한/글 사용권](https://help.hancom.com/hoffice/multi/ko_kr/hwp/rights/rights.htm)

‘한글’, ‘한컴’, ‘HWP’, ‘HWPX’는 주식회사 한글과컴퓨터의 상표입니다. HWPX는 OWPML(KS X 6101)을 따르는 개방형 문서 형식입니다. [한컴의 HWPX 형식 설명](https://tech.hancom.com/hwpxformat/)
