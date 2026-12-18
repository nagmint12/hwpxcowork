# GenOffice 연결 (2026-11-30)

DOCX·PPTX·PDF 문서를 hwpx-cowork 의 AI 제안 흐름([반영]·[거절]·[되돌리기]·메모)으로 다루는 연결부다. 편집은 GenOffice 엔진이 하고, AI 에게 주는 도구는 GenOffice MCP 의 도구 정의를 그대로 쓴다. 운영 앱 연결은 `server/office.js`·`server/routes/office.js`·`web/cowork-…/genoffice-*.js` 이고 **`config.office.enabled: true` 일 때만 켜진다(기본 꺼짐)**. 설계·호환표·남은 일은 [docs/GENOFFICE_INTEGRATION_2026-11-30.md](../../docs/GENOFFICE_INTEGRATION_2026-11-30.md) §7.2.

| 운영 앱 시험 | 실행 |
| --- | --- |
| OfficeService(권한·요청·MCP) | `runtime\node.exe --test integrations/genoffice/tests/office-service.test.mjs` |
| 실제 서버(꺼짐·켬, MCP v3) | `runtime\node.exe --test integrations/genoffice/tests/server-office.test.mjs` |
| 실제 Chromium(문서함 → 탭 → AI → 반영) | `python -I integrations/genoffice/tests/ui_office_app.py <결과 폴더>` |
| 모의 AI 실행기(MCP v3 office 도구) | `runtime\node.exe integrations/genoffice/tests/fake-agent.mjs <주소> <토큰> <이름> <ops.json>` |

| 파일 | 하는 일 |
| --- | --- |
| `runtime.mjs` | `vendor/genoffice` 번들 CLI 를 `genoffice mcp`(stdio)로 상주시켜 부른다. 저장 폴더 밖 경로·사용자 PC 의 GenOffice 설정·감사 기록을 쓰지 않게 환경을 막는다 |
| `office-store.mjs` | 문서·제안 저장소. DOCX = 제안마다 작성자가 다른 Word 변경 추적, PPTX = ops 를 붙잡아 두는 제안, PDF = 읽기만. 단계(steps)마다 사본 |
| `ai-tools.mjs` | GenOffice `tools/list` → 우리 도구(`file` → `doc`, `docs_apply`·`slides_apply` → 제안 하나) |
| `tests/bridge.test.mjs` | 실제 GenOffice 로 도는 시험 6개(모델·네트워크 호출 없음). 루트 `npm test` 에는 들지 않는다 |
| `web-docs/build.mjs` | GenOffice Docs 화면을 웹용으로 빌드(vite 그대로 + 다리). 결과 `web-docs/dist/`(생성물, 27MB) |
| `patches.mjs` | 빌드할 때만 덧대는 GenOffice 고침 표(원본 파일은 그대로) — 2026-12-02 PC 글꼴: Docs 는 설치된 한글 이름 글꼴을 그 글꼴로, Slides 메인은 시스템 글꼴도 이름표로 찾기. `electron-host/build.mjs`·`web-docs/build.mjs` 가 쓰고, 찾을 글이 원본에 정확히 한 번 없으면 빌드를 멈춘다. 시험 `tests/office-fonts.test.mjs`, 앱 묶음의 `NOTICES/genoffice.md` 에 자동으로 적힌다 |
| `overlays/` | GenOffice 원본에 없는 새 파일(2026-12-07~) — `overlays/<GenOffice 상대 경로>` 가 빌드 때 그 자리에 있는 것처럼 묶인다(`patches.mjs` 의 두 플러그인). 지금은 Slides 글 스타일(홈 리본 스타일 모음, PPTX 안 customXml 저장) |
| `web-docs/bridge-template.js` | Electron preload(`window.desktop`, 155개)를 웹에서 대신하는 다리 — 열기·저장은 서버로, 나머지는 꼴에 맞는 빈 답, GenOffice 안 AI·클라우드는 끔. 호스트 손잡이 `window.__hwpxBridge`(저장 안 한 고침 확인·저장·다시 열기·판 확인) |
| `web-docs/bridge.css` | GenOffice 자체 AI 단추 숨김 |
| `web-docs/server.mjs` | 시험 서버(127.0.0.1·빈 포트·임시 폴더 — 운영 서버와 따로). `/docs/?doc=<id>` 편집기, `/api/office/…` |
| `web-docs/tests/ui_docs_tab.py` | 실제 Chromium 화면 시험 14개(열기·제안 표시·입력·저장·바깥 반영/거절/되돌리기 뒤 다시 열기·저장 안 한 고침 보호) |

## 준비

GenOffice 원본은 `vendor/genoffice`(github.com/genspark-ai/genoffice 얕은 복제, 커밋 `2c17f6a8`, Apache-2.0)이고 저장소에는 들어 있지 않다.
**한 번에 준비(2026-12-02)**: 저장소 루트에서 `node scripts/prepare-genoffice.mjs` — 정한 커밋을 받고(없을 때만), 의존성(설치 스크립트 없이)·CLI·Excel 계산 엔진(xlsx-sidecar, Rust)·아래 세 생성물(`electron-host/dist`·`web-apps/*/dist`·`web-docs/dist`)·GenOffice 제3자 고지(`apps/shell/build/THIRD-PARTY-NOTICES.txt`)까지 만든다(git·Node 22+·cargo 필요, 처음 5~20분). 시험만 할 때 CLI 만 빌드하려면(1분 + 4초):

```powershell
cd <repo>\vendor\genoffice
npm ci --ignore-scripts --no-audit --no-fund
npm run build -w @genoffice/cli
```

## 시험

```powershell
cd <repo>
runtime\node.exe --test --test-concurrency=2 integrations/genoffice/tests/bridge.test.mjs
```

번들이 없으면 시험은 건너뛰고(SKIP = 미검증) 끝난다.

## PPT 기관 서식과 매크로

PPT 편집기와 기관 서식을 켠 서버(`office.enabled`, `experiments.agencySkill`)에서 사용한다.

1. 기관의 예시 `.pptx`를 열고 오른쪽 **기관 서식 → 이 PPT에서 서식 학습**에서 이름과 작성 지침을 저장한다. 스킬은 예시의 테마·마스터·레이아웃을 보관한다. 여러 발표자료로 학습하려면 **AI로 기관 서식 학습**에서 문서함이나 파일의 예시를 추가한다.
2. 편집기에서 제목 상자, 그림, 표 등 필요한 요소를 고른 뒤 **선택한 슬라이드·요소로 매크로 만들기**를 연다. 기존 개인 스킬에 추가하거나 새 매크로 묶음에 저장한다. 슬라이드의 빈 곳을 눌러 선택을 풀면 현재 장 전체가 매크로가 된다.
3. 적용할 PPT를 열어 **이 문서의 기관 서식**을 지정한다. **테마·마스터 적용**은 현재 발표자료에 서식을 입힌다. 각 매크로는 현재 장에 요소를 삽입하거나 다음 위치에 장을 추가한다. 표 매크로에서 **선택 표에 서식 입히기**를 누르면 대상 표의 글과 행·열·병합을 유지한다. 편집기 위쪽의 **되돌리기**로 마지막 반영을 취소할 수 있다.

지정한 서식은 이 PPT의 AI 요청에도 함께 전달된다. 대화의 `/서식학습`, `/서식고치기`, `/매크로`를 쓰거나 스킬 관리에서 `.skill`로 내보내고 가져올 수 있다. 매크로는 공동편집기에서 실행하며 결과는 일반 PPTX의 편집 가능한 슬라이드와 요소로 저장한다. 테마색·테마 글꼴을 사용하는 요소는 적용할 PPT의 테마를 따른다. 기관 고유 색과 글꼴을 사용하려면 먼저 **테마·마스터 적용**을 누른다.

스킬 한 개에 예시 최대 8개, 예시 하나는 8MB, 내보내는 묶음은 16MB까지 지원한다. 예시 사본에는 슬라이드의 글·그림·차트 데이터가 들어간다. 발표자 노트·댓글·문서 속성·미리보기는 제외한다.

## Docs 웹 탭 (2단계 시험)

```powershell
cd <repo>
runtime\node.exe integrations/genoffice/web-docs/build.mjs
python -I integrations/genoffice/web-docs/tests/ui_docs_tab.py artifacts\genoffice-docs-tab-20261130
```

빌드는 25초 안팎(vite, `--bridge-only` 면 다리만 몇 초). 화면 시험은 시험 서버를 빈 포트로 띄우고 끝나면 끈다(6초). 직접 보려면 `runtime\node.exe integrations/genoffice/web-docs/server.mjs --data <빈 임시 폴더>` 뒤 문서를 `POST /api/office?name=a.docx` 로 올리고 `/docs/?doc=<id>&title=a&author=<이름>&watch=1000` 을 연다.
