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

## Docs 웹 탭 (2단계 시험)

```powershell
cd <repo>
runtime\node.exe integrations/genoffice/web-docs/build.mjs
python -I integrations/genoffice/web-docs/tests/ui_docs_tab.py artifacts\genoffice-docs-tab-20261130
```

빌드는 25초 안팎(vite, `--bridge-only` 면 다리만 몇 초). 화면 시험은 시험 서버를 빈 포트로 띄우고 끝나면 끈다(6초). 직접 보려면 `runtime\node.exe integrations/genoffice/web-docs/server.mjs --data <빈 임시 폴더>` 뒤 문서를 `POST /api/office?name=a.docx` 로 올리고 `/docs/?doc=<id>&title=a&author=<이름>&watch=1000` 을 연다.
