# 튜토리얼 모듈 구성

관리자로 로그인한 뒤 **튜토리얼 → 구성 편집**을 엽니다.

## 튜토리얼의 AI 계약 — 고치기 전에 먼저 읽기(2026-11-24)

튜토리얼은 **실제 AI를 부르지 않습니다**(2026-11-12 사용자 결정). 관리자 공유 AI·학습자 본인 연결·유료 API 어느 것도 쓰지 않고, 연습 문서의 요청은 서버가 늘 **미리 준비한 예시 답변**으로 끝냅니다(`server/service.js` `_exampleDoc` → 요청 `route: 'example'`, 실행기 '예시 답변' `server/tutorial-advanced.js`). 이 약속이 화면 연출을 고치다가 거듭 깨졌으므로(11-24: 'AI 작업 맡기기'가 요청 창에 지시를 대신 쳐 넣고 가상 커서로 창을 눌러 실제로 보내는 단계처럼 보였다) 모듈마다 계약을 코드에 적고 시험이 지킵니다.

| `ai` (`web/tutorial-definition.js` `TUTORIAL_MODULES`) | 뜻 | 모듈 | 지켜야 할 것 |
| --- | --- | --- | --- |
| `example` | 요청을 보낸다. 서버가 예시 답변으로 끝낸다 | 결과보고서(`report-flow`·`report-ai-edit`·`report-memo-ai`·`report-toc`), AI 활용 심화 5개, AI 작업 카드 3개, 예시 문서 작성(`example-doc`), 기관 서식 기능(`agency-skill`), PPT 기관 서식 기능(`agency-pptx`), `custom` | 보내는 요청마다 준비된 답이 있어야 한다 — 결과보고서는 `tutorial/report-answers.json`의 `when`(글 고치기 T1·메모 답글 T2·차례 T3), 작업 카드는 `tutorial/ai-advanced-answers.json`의 단계 답. 안내 글은 '미리 준비한 예시 답변'이라고 말하고 '연결된 AI·관리자 API가 처리'라고 말하지 않는다 |
| `prepared` | 요청을 보내지 않는다. 미리 넣어 둔 요청·제안으로만 연습 | `ai-review`(AI 작업 맡기기) | 요청 창을 보여 줄 때 `s.composer.tutorialPreview = true`로 [보내기]를 잠근다(`web/ui.js` `canSend`). 지시를 대신 쳐 넣거나 [대신 예시 작성하기]·가상 커서로 창을 누르는 연출을 하지 않는다(`motionMode: 'none'`). [보내기]를 누르라는 `press`를 두지 않는다 |
| `connect` | 실제 연결 방법을 글로만 안내 | `ai-connections` | 이 모듈 안에서 요청을 보내지 않는다 |
| `none` | AI 요청과 관계없음 | 기본 편집·복사·편집 명령·한글로 저장·그림 장면·PDF 바꾸기(`pdf-convert`)·관리자 참고·직접 쓴 안내 | [보내기]·[AI에게 요청]을 누르라는 단계를 두지 않는다 |

- **PDF를 한글 문서·PPT로 바꾸기**(`pdf-convert`, 2026-12-30): AI 없이 **실제 변환 엔진**으로 연습용 PDF 를 바꾼다. 첫 문서(PDF 쪽을 그림으로 보여 줌)에서 [파일 열기] → PDF 열기 창 → 형식 고르기, 그다음 `POST /api/tutorial/:id/convert` 가 만든 새 연습 문서에서 그 형식의 단계만 잇는다(모듈 항목의 `stage: 'hwpx'|'pptx'` — 단계 설명의 `conditional: 'stage'`). 끝에서 다른 형식으로도 바꿔 볼 수 있다. PDF 변환이 꺼진 서버에는 과정이 없고, PPTX 를 못 하는 서버(웹판 등)에서는 HWPX 만 권한다. 연습 자료 두 파일은 `py -3.11 scripts/build-tutorial-pdf.py` 로 만든다(원본 `scripts/example-sources/pdf-tutorial.html`). 시험 `tests/tutorial_pdf_convert.test.mjs`, 화면 `test-lab/cases/web/pdf-tutorial-walk.py`·`pdf-tutorial-first-pptx.py`.
- **예시 문서 작성**(`example-doc`, 2026-12-15): 빈 문서(`tutorial/예시 문서 작성.hwpx`)에 지시 하나 → 5쪽 예시 논문. 단계는 지시 입력([보내기]) → 진행(기다림) → 예시 답변 생성(살펴보기 — 반영은 고르게 둔다, 가상 커서 없음). 요청은 단계 번호 `E1` 을 실어 지시를 고쳐 써도 `tutorial/example-doc-answers.json` 의 같은 답이 들어간다. 같은 답으로 만든 '반영 직전' 문서가 개인용 앱·Pages 문서함에 처음부터 들어간다(`server/examples/tutorial-example-doc` — 답이나 빈 문서 틀이 바뀌면 `node scripts/build-example-tutorial-doc.mjs`). 시험 `tests/tutorial_example_doc.test.mjs`.
- **기관 서식 기능**(`agency-skill`, 2026-12-15): 빈 문서(`tutorial/기관 서식 기능.hwpx`)에 ① 학습 지시(G1 — 'OO부의 … 업무보고 hwpx 를 … 기관서식 스킬로 저장해줘') → 원문 첨부·.skill 저장 ② 작성 지시(G2 — '학습한 기관서식으로 2026년 12월 특별 OO부 업무보고 …') → 가상 업무보고 제안 41건. 단계는 학습 지시 입력 → 학습 진행 → 기관 서식 저장 → 작성 지시 입력 → 작성 진행 → 예시 답변 생성. 답 `tutorial/agency-skill-answers.json`(원문 첨부는 가짜 호출 `result_file` 이 `tutorial/agency-skill/` 의 가린 사본을 올린다). 기관 서식이 켜진 서버에만 보인다(`server/tutorial-catalog.js agencySkillCatalog`), 묶음 `server/examples/tutorial-agency-skill` 도 그 서버에만. 시험 `tests/tutorial_agency_skill.test.mjs`.
- **PPT 기관 서식 기능**(`agency-pptx`, 2026-12-29): PowerPoint 연습 문서(빈 발표자료 + 첨부 '솔빛시_야간도서관_추진계획.pptx')에 ① 학습 지시(P1) → 내 skill 저장·이 문서의 기관 서식으로 지정 ② [기관 서식] 탭에서 배운 장 보기 ③ 작성 지시(P2) → 12장 제안 한 건 ④ [반영]. 답은 앱에 실리는 예시 묶음 `server/examples/tutorial-agency-pptx`(실제 AI 의 학습·작성 그대로)에서 꺼낸다(`server/tutorial-office.js`). 안내 카드·진행 저장·다시 하기는 HWPX 와 같은 실행기(`web/tutorial.js`)이고, PowerPoint 화면에 잇는 부분은 `web/office-tutorial.js`(단계는 `d.desk` 로 오른쪽 AI 작업 탭을 다룬다), 단계는 `web/tutorial-modules/agency-pptx.js`. 기관 서식과 office 문서가 둘 다 켜진 서버에만 메뉴에 나온다(웹판에는 없음). 시험 `tests/tutorial_agency_pptx.test.mjs`(서버)·`tutorial_agency_pptx_steps.test.mjs`(단계).
- 화면 공통: 예시 답변 문서(`docWorkEnv(...).ownAi`)에서는 요청 창의 보낼 곳이 '예시 답변' 하나이고, 보낼 곳 설명(`routeTip`·`routeHelp`)도 예시 답변이라고 말합니다. 기다리는 글(`web/request-wait.js` `tutorialWaitText`)은 대기·처리 모두 '미리 준비한 예시 답변을 문서에 넣고 있습니다'입니다. 결과보고서 시작 안내의 '관리자가 공유한 API' 문구는 서버가 예시를 끈 시험용 설정(`config.tutorial.examples: false`)을 `apiOnly`로 알릴 때만 나옵니다 — 문서 정보를 읽기 전에도 예시 답변으로 말합니다.
- **AI 적용 방식과 반영 효과**(`motion-themes`)는 `example`입니다. AI 활용 심화 연습 보고서에서 같은 준비 답(`tutorial/motion-answers.json`, M1·M2)을 사용합니다. 실시간 문서와 내 수정본에서 제목 변경, 서식 거절, 일괄 반영을 체험합니다. 여섯 테마에서 ‘글자 모핑’, ‘새 글 한 글자씩 입력’, ‘도구 메뉴 포인터 시연’을 각각 켜고 끌 수 있습니다. 마지막에 선택한 테마와 세 옵션을 함께 저장합니다.
- **차례 반영**은 결과보고서의 즉시 새로고침, 보고서 만들기·AI 활용 심화의 [모두 반영], 편집기의 [차례 새로 고침]과 [모든 차례 새로 고침]에서 확인할 수 있습니다. 본문과 차례를 함께 반영하는 실습은 본문 효과가 끝나면 차례 위치를 보여 줍니다. 전체 동작에서는 보이는 항목 아래에 줄을 차례로 긋고, 동작 줄이기에서는 짧은 테두리를 표시합니다. 차례 제안이 승인 대기로 남으면 안내 카드가 [반영]을 가리킵니다.
- **제안 되돌리기**는 복구한 위치에 점선과 ‘되돌림’을 표시합니다. 처음 연 문서의 과거 반영이나 같은 제안의 중복 알림은 재생하지 않습니다. AI 연결 안내에서는 입력 예시만 보여 주고 문서를 바꾸지 않습니다.
- 새 모듈을 더할 때: `ai`를 꼭 적고, `example`이면 답 파일에 그 요청의 답을 먼저 넣습니다(없으면 학습자는 '이 요청에 맞는 예시가 없다'는 안내만 받습니다). 계약을 바꿔야 하면(예: 어떤 튜토리얼에서 실제 AI를 쓰기) 사용자에게 먼저 묻습니다.
- 시험: `node --test tests/tutorial_ai_contract.test.mjs`(모듈 계약·예시 답 파일·`prepared` 잠금·안내 글·대기 글·요청 창 잠금·서버의 모든 기본 코스와 모듈 일부 시작이 예시 답변 문서인지 — 수 초). 서버 쪽 끝까지는 `tests/tutorial_report_examples.test.mjs`·`tests/tutorial_example_isolation.test.mjs`.
- 안내 카드의 글자 크기는 11-18 카드와 같게 둡니다(제목 15px·글 13.5px·예시 13px·단추는 앱 기본 — `web/tutorial.css` 머리 주석). 11-24 에 커졌던 크기를 되돌렸습니다(사용자 요청). 키우려면 먼저 묻습니다. 카드 폭은 CSS 가 아니라 `web/tutorial-layout.js` `tutorialDock`(보통 520px·큰 카드 640px, 11-18 과 같음)이 정합니다.
- **운영 화면이 여는 JS 는 판 폴더에 있습니다.** `web/index.html` 이 `web/cowork-<판>-<해시>/app.js` 를 열고(`office-tabs/release-0613/web_release.py` 가 만든 사본), `web/` 바로 아래 JS 는 그 판 폴더를 다시 만들기 전까지 화면에 닿지 않습니다(CSS 는 `/tutorial.css` 를 바로 읽음). 튜토리얼 JS 를 고치면 판 폴더의 같은 파일도 고칩니다 — 위 시험이 두 곳이 같은지 봅니다. `ui.js` 처럼 판 폴더 쪽이 다른 판인 파일은 통째로 복사하지 말고 같은 수정만 넣습니다.

## 각 행동 단계 편집

모듈 아래에 **행동 단계** 목록이 펼쳐집니다. 결과보고서는 1~15단계가 각각 한 행으로 표시됩니다. 한 모듈로 묶인 기존 구성을 읽어도 이 목록이 자동으로 나타나므로 기본 구성을 다시 저장할 필요가 없습니다.

- 각 행에서 행동 종류, 대상, 완료 조건과 필요한 준비 단계를 확인합니다.
- **문구·행동 편집**에서 해당 단계의 제목·안내 문구를 수정합니다. 모듈의 도입 설명과 별개로 실제 실행 단계의 문구를 교체합니다. **기본 문구 복원**은 상태에 따라 바뀌는 원래 안내로 되돌립니다.
- 사용 체크, 위·아래, 제거로 단계를 편집합니다. 삭제한 내장 행동은 **기본 행동 다시 추가**로 복구합니다. 전체 단계 편집은 **기본 단계로 되돌리기**로 취소할 수 있습니다.
- 보고서의 AI 요청→대기→반영, 메모→답글 등은 앞선 결과를 사용합니다. 필요한 준비 단계를 빼거나 뒤로 옮기면 저장 전에 누락된 단계 이름을 알려줍니다. 보고서의 문장 AI 실습(1~5), 메모 실습(6~12), 차례 실습(13~14), 다운로드(15)는 독립 묶음으로 구성할 수 있습니다.
- **등록된 custom 동작으로 전환**은 현재 행동의 대상·실행 함수·완료 조건을 유지하면서 custom 항목으로 편집합니다. 요청 대기·제안 반영처럼 단순한 클릭 설정만으로 표현하기 어려운 동작에 사용합니다.

**custom 행동 추가**는 현재 모듈 안에 새 행동을 넣습니다. 여러 행동을 별도 모듈로 관리하려면 아래 모듈 목록에서 **직접 구성한 행동**을 추가합니다.

| 행동 | 편집하는 값 | 진행 방식 |
| --- | --- | --- |
| 안내 읽기 | 제목, 설명, 다음 버튼 문구 | 다음 버튼 |
| 대상 클릭 | 앱 화면/편집기, CSS 선택자 | 사용자의 실제 클릭 |
| 예시 입력 | 대상 위치·선택자, 입력 예시 | 예시 입력 버튼으로 타이핑, 값 확인 |
| 문서의 글 선택 | 선택할 문구 | 실제 선택 확인 |
| 등록된 custom 동작 | 등록된 기존 행동 | 해당 행동의 원래 완료 조건 |

custom의 선택자는 앱 내부 요소를 가리킵니다. 예를 들어 AI 요청의 입력 칸은 앱 화면의 `.composer-win .cmp-instr`입니다. 해당 창을 여는 준비 단계가 앞에 있어야 합니다. 등록된 동작은 같은 연습 문서의 행동만 선택할 수 있으며, 임의 JavaScript를 설정에 넣어 실행하지 않습니다. 새로운 프로그램 동작 자체가 필요하면 아래의 빌더 등록 절차로 코드를 추가합니다.

## 포인터·타자 효과(2026-11-24 개선)

모든 튜토리얼에서 강조 대상에 움직이는 가상 포인터(반복 접근·클릭 파문·끌어 선택 궤적·타이핑 모션)와 실시간 타이핑 효과를 **모든 사용자에게 기본 활성화**합니다. Windows/OS의 동작 줄이기 설정(`prefers-reduced-motion`)만으로 안내 효과를 잠그지 않으며, 사용자가 원할 때 잠시 멈춤(`×`) 메뉴 또는 진행 목차(`1 / N ▾`)에서 언제든 **동작 예시 켜기/끄기**로 전환할 수 있습니다.

- 버튼·도구 막대 대상에는 클릭 예시만 사용하고 끌어 선택 모션을 쓰지 않으며, 초록 `press` 강조 배지와 가상 포인터 이름표가 겹치지 않게 표시합니다.
- 보고서·기본 편집·복사·AI 활용 심화의 입력 시연은 `{ instant: true }`를 제거해 글자가 차례로 입력되는 타이핑 애니메이션을 재생합니다. AI 작업 맡기기(`ai-review`, 계약 `prepared`)의 요청 창은 보내지 않는 창이라 타이핑·가상 커서 없이 [보내기]를 잠급니다(위 'AI 계약'). 사용자가 직접 입력을 고치거나 단계를 이동하면 타이핑은 즉시 중단됩니다.
- 글 선택 단계에는 **[예시 문구/문단/영역 바로 선택하기]**와 **[AI 요청 창/메모 창 바로 열기]** 보조 단추를 두어, 직접 드래그와 원클릭 진행 모두 끊김 없이 이어지도록 했습니다.
- 모듈의 **포인터·타자 효과 사용**을 끄면 해당 모듈 전체에 적용됩니다. 관리자 구성 편집 화면에 꺼진 모듈·단계가 있으면 **[모든 모듈 커서·타이핑 효과 켜기]** 한 번으로 복원할 수 있습니다.

## 모듈 안정성과 학습자 모듈 선택(2026-11-24 개선)

- **결과보고서 독립 모듈 4종 추가**: 기존 `report-flow`(15단계 전체)는 유지하면서, `report-ai-edit`(AI 문장 수정 1~5), `report-memo-ai`(메모·답글 AI 6~12), `report-toc`(차례 갱신 13~14), `report-export`(한글로 저장 15)를 독립 모듈로 등록해 원하는 묶음만 골라 조합하거나 제거할 수 있습니다.
- **모듈 경계 자동 정리 및 의존성 검증 확대**: 다른 모듈로 넘어갈 때 앞 모듈이 열어 둔 떠 있는 창(`composer`·`popover`·`reply`·편집기 대화상자)을 자동 정리합니다(`compose.js`). 저장 전 선행 단계 의존성 검증을 `editor-basics`·`ai-review`·`clipboard-transfer`까지 확대했고, 단계 편집기(`tutorial-step-editor.js`)에서 선행 단계를 끄면 후속 단계를 함께 끄고 후속 단계를 켜면 선행 단계를 함께 켜는 연쇄 토글과 묶음별 일괄 토글을 제공합니다.
- **과도한 길이 안내 및 학습자 선택 실행**: 관리자 구성 편집기에 총 모듈·활성 단계·예상 시간 안내 배너(14단계 초과 시 경고)를 표시합니다. 학습자 메뉴에서 모듈을 고르던 ‘실습 모듈 선택’은 2026-12-30 사용자 지시로 뺐습니다(되살리지 않습니다 — 서버의 `moduleKeys`는 앞 판 화면을 위해 받기만 합니다). 실행 중 상단 진행 배지(`1 / N ▾`)를 눌러 전체 목차 확인 및 **이 모듈 건너뛰기**를 할 수 있습니다.

## 그림 장면(촬영 영상 대신, 2026-11-12)

복사 모듈의 빈 입력창 검사 단계와 그 뒤의 실제 한/글 촬영 영상(5초)은 **웹 요소로 그린 그림 장면**으로 바뀌었습니다(`web/tutorial-scenes.js`, 장면 `hangul-paste`). 같은 단계 참조(`1s3lf9h`)를 유지하므로 기존 설정과 진행 위치가 이어집니다. 제목은 '한/글에 붙여넣는 흐름', 첫 단계의 바로가기는 **붙여넣기 흐름 보기**입니다. 장면은 영상 파일·바깥 라이브러리 없이 단계별로 움직이고 [다시 보기]로 다시 재생합니다. 동작 줄이기·[동작 예시 끄기]에서는 마지막 장면을 정지 그림으로 보여 주며, 시청 완료를 요구하지 않습니다. 다음 단계·닫기 때 타이머를 정리합니다. 촬영 원본(`web/tutorial-media/hangul-paste.mp4`·포스터)은 보관만 하고 부르지 않습니다.

같은 방식의 장면 모듈 셋 — **한자리에서 하는 AI 작업**(`ai-place`), **한/글 파일로 가져가기**(`hangul-export`, 실제 [한글로 저장]을 초록 테두리로 가리킴), **내 AI와 skill 그대로**(`own-ai`) — 은 연습 문서에 기대지 않아 어느 튜토리얼에나 넣을 수 있습니다. 구성과 근거는 [AI로 보고서 만들기](TUTORIAL_AI_WORK_2026-11-12.md)를 참고합니다.

## AI 작업 카드(2026-11-12)

**주제 조사해 문단 쓰기**(`topic-research`), **엑셀로 절 쓰기**(`excel-report`), **내 skill로 결론 쓰기**(`skill-conclusion`)는 AI 활용 심화와 같은 연습 보고서를 씁니다. 작업마다 [보내기] → [모두 반영] 두 단계입니다. 카드 데이터(대상·첨부·요청 예시·손으로 할 일·확인할 결과·예시 답변)는 `web/tutorial-advanced-tasks.js`의 `AI_WORK_TASKS`에 있습니다. 첨부가 있는 카드는 요청 창에 엑셀·`.skill`을 미리 붙이고, 입력하는 동안 첨부 칸을 금빛으로 강조합니다. `skill-conclusion`과 `conclusion`은 같은 자리에 쓰므로 한 코스에 하나만 넣습니다.

단계를 해제하면 기본 다음 버튼도 남은 단계에 맞춰 바뀝니다. 조판 부호 단계는 사용자가 충분히 살펴본 뒤 다음으로 이동하며, 이동·닫기 때 원래 표시 상태로 복구합니다.

## AI 연결 모듈(2026-12-30 다시 씀 — Windows 앱을 혼자 쓰는 기준)

사용자 지시('지금 상황과 너무 동떨어져 있다, Windows PC 판·혼자 쓰기 기준으로')로 토큰 저장·VS Code 설정 파일·PowerShell 명령·ChatGPT 웹 등록을 모두 뺐습니다. 다시 넣지 않습니다 — 그 길은 사용 설명서 2.1의 접힌 칸에 있습니다.

1. 단계 여덟: 쓸 AI 고르기 → 실행기 관리 열기 → AI 추가하고 켜기 → 처음 한 번 로그인하기 → 연결 확인하기 → 첫 일 맡기기 → 잘 안 될 때 → 다른 연결 방법. 연결하지 않아도 끝까지 볼 수 있습니다.
2. 글은 `web/tutorial-connect.js`(`connectGuide()`) 하나에 있고 화면(`web/tutorial-modules/ai-connections.js`)과 연습 문서(`node scripts/build-tutorial-connection.mjs`)가 함께 씁니다. 단추·상태 이름은 앱의 실행기 창(`deploy/desktop/runners.*`)과 같은 글이어야 하고 시험이 견줍니다.
3. 앱에서는 [실행기 관리 열기]가 진짜 창을 엽니다(`window.hwpxDesktopEnvironment.openRunnerManager`). 브라우저에서는 그 단추 대신 앱에서 열라고 알립니다. '연결 확인하기'는 지금 연결된 AI 이름을 보입니다(`env.connectedAi`). 웹 편집기(Pages)는 두 단계의 글이 다릅니다(`connectGuide({ web: true })`).
4. 그림은 앱의 실제 실행기 창을 찍은 것입니다(`py -3.11 scripts/build-connect-guide-assets.py`). 창이 바뀌면 다시 찍습니다. 화면 확인 `test-lab/cases/web/ai-connect-walk.py`.

## 메뉴 번호와 문서 제목

메뉴 번호는 `/api/tutorial`이 저장한 구성의 차례대로 매깁니다(`server/tutorial.js` `number: i + 1`). 그래서 안내 제목·연습 문서 표지·설명서 본문에는 **메뉴 번호를 쓰지 않습니다**(2026-11-13 — 메뉴 차례를 바꾼 뒤 '5. 내 AI 연결', '6. 튜토리얼 — AI 활용 심화'가 실제 차례와 어긋났습니다).

- 모듈 안내 첫 제목에서 번호를 뺐습니다(처음 쓰기·한글과 복사·붙여넣기·AI 작업 맡기기·AI 연결). 결과보고서 단계 제목의 `1.`~`15.`는 그 코스 안 단계 차례이고, 단계 ID(`stepToken`)가 이 제목으로 정해져 그대로 둡니다. 조합 실행기가 화면에 낼 때 번호를 뗍니다(`displayTitle`).
- `docs/manuals`의 파일 이름 `00`~`04`는 파일 차례일 뿐이고(서버가 제목에서 뗌), 본문은 다른 설명서를 튜토리얼 이름('한글과 복사·붙여넣기' 등)으로 가리킵니다. `node scripts/build-manuals.mjs --only 0,3,4`로 그 셋만 다시 만들었습니다. 01(복사·붙여넣기 시험 자료)·02(예시 기록이 기대는 글)는 그대로입니다.
- 'AI 활용 심화 — 연습 보고서'는 'AI 활용 심화'와 'AI로 보고서 만들기'가 함께 쓰므로 표지를 「튜토리얼 연습 보고서」로 바꿨습니다. 다시 만들면 수치와 예시 답변이 바뀌므로 `node scripts/build-tutorial-refresh.mjs`로 표지·안내 글만 고칩니다(생성기에도 같은 글).
- **미리보기 글**(`Preview/PrvText.txt`): 표준서식 템플릿의 미리보기 글이 그대로 따라오던 생성기(`build-tutorial-advanced.mjs`·`build-tutorial-doc.py`)도 이제 그 문서 본문으로 다시 씁니다(`build-tutorial-refresh.mjs`의 `previewText`). `tests/tutorial_guides.test.mjs`가 표지·본문의 메뉴 번호와 미리보기 글을 검사합니다.

## 튜토리얼과 모듈 편집

1. 왼쪽에서 튜토리얼을 고릅니다. 위·아래 버튼으로 메뉴 순서를 바꿀 수 있습니다.
2. 오른쪽의 진행 순서에서 모듈을 제거하거나 위·아래로 이동합니다.
3. 아래 모듈 목록에서 필요한 실습을 추가합니다. **직접 작성한 안내**는 원하는 위치에 여러 번 넣을 수 있습니다.
4. **안내 문구 편집**에서 실습 앞에 보여 줄 제목과 설명을 적습니다. 튜토리얼 제목·목록 설명·메뉴 표시 여부·첫 접속 안내도 변경할 수 있습니다.
5. **구성 저장**을 누릅니다. 저장하지 않은 수정은 **변경 취소**, 초기 조합은 **기본 구성 불러오기**로 복구할 수 있습니다. 기본 구성을 불러온 뒤에도 저장을 눌러야 적용됩니다.

새 튜토리얼은 연습 문서를 선택하고 **튜토리얼 추가**로 만듭니다. 예를 들어 AI 활용 심화 원본으로 새 항목을 만든 뒤 그림 생성·그림 변경만 남겨 그림 연습을 구성할 수 있습니다. 복사·편집 원본에서는 편집 명령만 남기는 것도 가능합니다.

모듈마다 연습에 쓰는 문장·표·그림이 있으므로 같은 연습 문서를 사용하는 실습끼리 조합합니다. 다른 원본의 실습은 별도 튜토리얼로 추가하고 메뉴 순서로 이어 붙입니다. 모듈을 뺐다고 원본 HWPX의 본문까지 삭제되지는 않습니다. 같은 원문을 다시 수정하는 문제를 막기 위해 실습 모듈은 코스당 한 번만 넣고, 자유 안내는 여러 번 넣을 수 있습니다.

## 구성과 실행의 분리

| 역할 | 파일 |
| --- | --- |
| 모듈 ID·설명·호환 원본·버전, 기본 코스, 검증 규칙 | `web/tutorial-definition.js` |
| custom 행동의 인수 계약 | `web/tutorial-action-definition.js` |
| 개별 단계 편집 UI | `web/tutorial-step-editor.js` |
| 모듈별 안내·실습 동작 | `web/tutorial-modules/*.js` |
| 모듈 등록, 상태 격리, 단계 조합과 이동 변환 | `web/tutorial-modules/compose.js` |
| 강조 표시·안내창·진행 저장 등 공통 실행기 | `web/tutorial.js` |
| 촬영 영상 대신 쓰는 그림 장면 | `web/tutorial-scenes.js`, 장면 모듈 `web/tutorial-modules/ai-work.js` |
| AI 작업 카드(심화 5작업 + 조사·엑셀·skill) | `web/tutorial-advanced-tasks.js` |
| 이전 세션용 진입점 | `web/tutorial-steps.js` |
| 관리자 편집 UI | `web/tutorial-editor.js` |
| 관리자 구성 저장·수정 충돌 검사 | `server/tutorial-definition-store.js` |
| 코스 목록·원본 준비·세션 snapshot | `server/tutorial.js` |

설정은 `<dataDir>/tutorial-definition.json`에 저장합니다. 파일이 없으면 기본 구성을 메모리에서 사용하며, 조회만으로 파일을 만들지 않습니다. 기존 `config.json`의 AI 연결·접근 제한과 원본 HWPX는 별도로 유지합니다.

```json
{
  "version": 1,
  "entryCourseId": null,
  "courses": [
    {
      "id": "picture-practice",
      "title": "그림 연습",
      "description": "기존 그림을 바꾸고 새 그림을 만듭니다.",
      "sourceId": "ai-advanced",
      "enabled": true,
      "modules": [
        { "key": "welcome", "moduleId": "guide", "title": "시작 전", "text": "원본 그림과 표를 먼저 살펴보세요." },
        { "key": "replace", "moduleId": "image-replace" },
        { "key": "create", "moduleId": "image-create", "text": "이번에는 표를 시각화합니다." }
      ]
    }
  ]
}
```

`id`는 코스 식별자, `sourceId`는 연습 원본, `modules` 배열은 실행 순서입니다. `moduleId`는 기능 종류, `key`는 코스 안에서 모듈 상태를 구분하는 고유 키입니다. `title`·`text`는 실습 앞의 사용자 안내입니다. `guide`에서는 둘 다 필수입니다. ID·키는 영문 소문자·숫자·하이픈 1~64자, 코스 최대 50개, 코스별 모듈 최대 64개입니다. `entryCourseId: null`이면 첫 접속 자동 안내를 생략합니다.

모듈의 `motion: false`는 포인터·타자 효과를 끕니다. `steps`를 생략하면 기존 모든 행동을 사용합니다. `steps`를 지정하면 배열 순서가 실행 순서가 되며, 최대 128개까지 넣을 수 있습니다.

```json
{
  "key": "my-actions",
  "moduleId": "custom",
  "motion": false,
  "steps": [
    { "key": "before", "kind": "custom", "actionId": "notice", "title": "시작 전 확인", "text": "연습 문서를 살펴보세요.", "params": {} },
    { "key": "pick", "kind": "custom", "actionId": "select-text", "title": "글 선택", "text": "학생 만족도 문구를 선택하세요.", "params": { "text": "학생 만족도" } }
  ]
}
```

내장 단계 참조는 `{ key, kind: 'builtin', stepId, title?, text?, next?, enabled?, motion? }`, custom은 `{ key, kind: 'custom', actionId, title, text, params, enabled?, motion? }`입니다. 내장 ID와 `handlerId`는 `describeTutorialModule(moduleId).steps`에서 얻습니다. 등록 동작은 `params.handlerId`에 그 값을 넣습니다. `next`는 기존 다음 버튼의 문구만 바꾸며 완료 조건을 우회하는 새 버튼을 만들지 않습니다.

새 세션에는 원본 ID, 모듈 배열, 제목·설명, 구성 revision을 복사해 보관합니다. 관리자가 이후 구성을 바꾸어도 진행 중인 연습은 바뀌지 않습니다. 진행 위치는 모듈 키와 단계 ID로 저장하고, 이전 세션의 숫자 인덱스도 지원합니다. 다음 코스는 서버의 현재 메뉴 순서를 따릅니다.

## 새 기능 모듈을 코드로 추가하기

1. `tutorial-definition.js`의 `TUTORIAL_MODULES`에 `id`, `title`, `description`, `sourceId`, `version`을 등록합니다. 기능 변경으로 단계 의미가 달라지면 버전을 올립니다.
2. `tutorial-modules/`에 빌더를 작성합니다. 빌더는 `env`로 문서·선택·화면 함수·자기 모듈의 `ctx`를 받으며, 소개·실습·완료 단계 배열을 반환합니다. 실제 동작은 `enter`, `action.run`, `until`, `leave` 등 기존 단계 계약을 사용합니다.
3. `compose.js`의 `buildTutorialModule()`에 빌더와 실습 단계 `indexes`를 연결합니다. 소개와 완료는 조합 실행기가 코스 전체에서 한 번만 붙입니다. 내부 숫자 이동 및 `nextTo`는 조합 후 위치로 변환되므로 다른 모듈의 위치를 하드코딩하지 않습니다.
4. 새 원본이 필요하면 공통 `TUTORIAL_SOURCES`와 서버 원본 카탈로그에 등록하고, 해당 원본의 기본 코스도 추가합니다. 단순 조합 변경은 코드 수정 없이 관리 화면에서 합니다.
5. 독립 실행, 순서 변경, 중간 안내 삽입, 새로고침 이어하기를 검증합니다. 이전 완료 요청을 이어받는 동작과 새 모듈 요청을 구별합니다.

공통 구성은 JSON 데이터만 받습니다. 실행 함수·임의 스크립트는 구성에서 받지 않으며, 새 동작은 검토 가능한 빌더 코드로 추가합니다.

## API와 검증

관리자 `GET /api/tutorial/definition`은 `{ definition, revision, modules, sources }`를 반환합니다. 원본 목록의 `available`은 파일 준비 여부입니다. `PUT`은 `{ definition, revision }`을 받으며 다른 관리자가 먼저 저장했으면 409를 반환합니다. 일반 계정은 403, 잘못된 조합은 400입니다.

주요 검사: `tests/tutorial_definition.test.mjs`, `tests/tutorial_definition_api.test.mjs`, `tests/tutorial_modules_runtime.test.mjs`. 기존 guide·entry·session·progress·navigation·motion·advanced 검사를 함께 유지합니다. UI 검증에서는 임시 데이터 서버에서 추가·제거·재정렬·안내 편집·저장·새로고침·실제 실행과 이어하기를 확인했습니다. 실제 사용자 데이터나 유료 AI는 검증에 사용하지 않았습니다.

단계 편집 추가 검사: `tests/tutorial_step_definition.test.mjs`, `tests/tutorial_step_runtime.test.mjs`, `tests/tutorial_all_motion.test.mjs`. 전체 회귀검사 결과와 기존 실패의 비교 근거는 `docs/TUTORIAL_STEP_REGRESSION_2026-11-05.md`를 참고합니다.
