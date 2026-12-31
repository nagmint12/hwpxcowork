# HWPX Cowork

**한/글 문서를 웹에서 함께 편집하고, 각자의 구독 AI로 검토하는 도구입니다.**

**[다운로드](#1-다운로드)** · **[설치 없이 웹에서 열기](https://nagmint12.github.io/hwpxcowork/)**

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme-top-dark.webp"><img src="docs/assets/readme-top.webp" width="100%" alt="여섯 가지 하는 일을 차례로 보여 주는 그림. AI에게 맡긴 제안을 반영해 예산을 표로 바꾸기, 예시 문서의 서식을 배워 새 문서에 쓰기, 기관의 발표 서식으로 쓴 PPT 12장을 반영해 빈 슬라이드를 표지·일정표·예산 차트로 채우기, PDF를 고칠 수 있는 한글 문서로 바꾸기, 표와 문장을 한/글과 서로 복사하기, 줄과 쪽이 나뉘는 자리를 한/글에 맞추고 1,002쪽 문서의 정렬을 바로 바꾸기"></picture>

**[데모](#2-데모)** · [앱 소개](https://nagmint12.github.io/hwpxcowork/about.html) · [개인정보처리방침](https://nagmint12.github.io/hwpxcowork/privacy.html) · [서비스 이용약관](https://nagmint12.github.io/hwpxcowork/terms.html)

## 1. 다운로드

| 플랫폼 | 받기 |
|---|---|
| Windows 10·11 (64비트) | **[최신 설치 파일 `HwpxCowork-Setup-<판>.exe`](https://github.com/nagmint12/hwpxcowork/releases/latest)** |
| Mac (macOS 12.1 이상, Intel·Apple Silicon 공용) | **[1.0.1 ZIP `HwpxCowork-macOS-1.0.1-20261231.zip`](https://github.com/nagmint12/hwpxcowork/releases/tag/windows-app-1.0.0-20261231)** — 시험판입니다. 설치는 [아래 (2)](#2-mac-설치시험판)를 보세요 |
| Android 휴대폰(64비트 ARM) | **[1.0.4 APK `HwpxCowork-Android-1.0.4-arm64.apk`](https://github.com/nagmint12/hwpxcowork/releases/tag/windows-app-1.0.0-20261231)** — 설치할 때 '출처를 알 수 없는 앱' 허용이 필요합니다 |
| 웹 브라우저(설치 없음) | **[개인 편집기 열기](https://nagmint12.github.io/hwpxcowork/)** — 내 HWP·HWPX와 PPTX를 열어 편집하고 저장, PDF를 HWPX나 PPTX로 바꾸기, 내 PC의 Claude Code·Codex·Antigravity 연결([방법](#웹-편집기에서-연결하기)) |
| Claude 플러그인 | **[0.6.2 ZIP `hwpx-cowork-editor-0.6.2-claude.zip`](https://github.com/nagmint12/hwpxcowork/releases/tag/claude-plugin)** — Claude 대화에서 한글 문서와 PPT를 만들고 고치기, PDF를 한글 문서나 PPT로 바꾸기, 우측 창에서 직접 편집([방법](#claude에서-쓰기)) |
| ChatGPT·Codex 플러그인 | **[0.6.3 ZIP `hwpx-cowork-editor-codex-0.6.3.zip`](https://github.com/nagmint12/hwpxcowork/releases/tag/codex-plugin)** — ChatGPT·Codex 대화에서 한글 문서와 PPT를 만들고 고치기, PDF를 한글 문서나 PPT로 바꾸기([방법](#chatgptcodex에서-쓰기)) |

### (1) Windows 설치

1. 받은 설치 파일을 실행합니다. 관리자 권한은 필요 없습니다.
2. **Windows의 PC 보호** 창이 뜨면 [**추가 정보**] → [**실행**]을 누릅니다(설치 파일에 아직 코드 서명이 없습니다).
3. [**다음**] → [**설치**] → [**마침**]을 누르고, 바탕화면의 **Hwpx Cowork**를 엽니다.
4. 처음 실행할 때 사용 방식을 고릅니다.
   - **혼자 쓰기** — 이 PC의 문서를 혼자 편집합니다.
   - **여러 사람과 함께 쓰기** — 이 PC가 공동 작업 서버가 됩니다.
   - **AI 실행기만** — 이미 있는 서버에 내 구독 AI만 연결합니다.

> **스마트 앱 컨트롤 때문에 설치가 막힐 때**
> Windows 11에서 **스마트 앱 컨트롤**이 켜져 있으면 코드 서명이 없는 프로그램은 [**실행**] 단추 없이 막힙니다. 이 앱은 아직 코드 서명이 없어 설치되지 않습니다(코드 서명은 준비하고 있습니다). 이럴 때는 둘 중 하나를 고르세요.
> - **설치 없이 쓰기**: [웹에서 열기](https://nagmint12.github.io/hwpxcowork/)를 누르면 브라우저에서 바로 열립니다. 한글 문서와 PPT를 편집하고, PDF를 HWPX나 PPTX로 바꿉니다. 문서는 그 브라우저 안에만 저장됩니다.
> - **스마트 앱 컨트롤 끄기**: [**시작**] → **Windows 보안** → **앱 및 브라우저 컨트롤** → **스마트 앱 컨트롤 설정** → **끄기**를 고른 뒤 설치 파일을 다시 실행합니다. 끄면 서명이 없는 다른 프로그램도 막지 않으니 믿을 수 있는 프로그램만 설치하세요. 2026년 4월 이후 업데이트한 Windows 11은 같은 곳에서 다시 켤 수 있지만, 다시 켜면 이 앱도 실행할 때 다시 막힐 수 있습니다.
>
> 회사·학교에서 관리하는 PC는 이 설정을 바꿀 수 없을 수 있습니다. 그때는 웹에서 열어 쓰세요.

앱은 GitHub 릴리스에서 **바뀐 파일만** 받아 업데이트합니다. 켤 때 조용히 받아 두고 알림으로 알려 드리며, 다음에 켤 때 적용됩니다(**도움말 → 업데이트 확인…**). 몇 판을 건너뛰어도 되고, 엔진·서버·편집기·앱 본체가 바뀌어도 다시 설치하지 않습니다. 새 판이 열리지 않으면 쓰던 판으로 돌아갑니다. 설치 파일이 필요한 때는 창 프로그램(Electron)이 바뀐 판뿐이고, 그때도 앱이 받아 확인한 뒤 설치 창을 엽니다.

**0.9.2 이하에서 올릴 때**: 한 번만 올리면 됩니다. 0.9.2에서는 앱에 뜨는 [받아서 설치]를 누릅니다. 0.9.1 이하에서는 [최신 설치 파일](https://github.com/nagmint12/hwpxcowork/releases/latest)을 받아 실행합니다. 쓰던 앱을 지우지 않고 실행하면 문서와 설정이 남습니다. 0.9.3부터는 앱이 바뀐 파일만 받아 스스로 업데이트합니다. 앱을 지울 때는 **설정 → 앱 → Hwpx Cowork → 제거**를 누릅니다.

### (2) Mac 설치(시험판)

1. 받은 ZIP을 두 번 눌러 풀고, **Hwpx Cowork.app**을 [**응용 프로그램**] 폴더로 옮깁니다.
2. 처음 열 때는 앱을 **Control-클릭**(또는 오른쪽 클릭) → [**열기**] → 확인 창에서 [**열기**]를 누릅니다(Apple 공증을 받지 않은 앱이라 첫 실행만 이렇게 엽니다). macOS 15부터는 한 번 열려다 막힌 뒤 **시스템 설정 → 개인정보 보호 및 보안** → [**그래도 열기**]를 누릅니다.
3. 처음 실행할 때 Windows 앱과 같이 사용 방식(혼자 쓰기·여러 사람과 함께 쓰기·AI 실행기만)을 고릅니다.

- AI 실행기는 macOS 12에서 Codex·Gemini CLI, macOS 13 이상에서 Claude Code·Antigravity까지 쓸 수 있습니다.
- Windows 앱과 달리 Excel 편집, [**외부 접속 열기**], 자동 업데이트가 없습니다. PDF 보기 화면의 [**텍스트 인식**]은 macOS 13 이상에서 됩니다. 새 판은 새 ZIP을 받아 앱을 바꿉니다(설정·문서 기록은 남습니다).
- 1.0.0과 그 이전 버전은 ZIP을 Finder에서 풀면 앱이 "손상되었습니다"라며 열리지 않을 수 있습니다. 1.0.1을 받으세요.
- 시험판입니다. macOS 15(Intel)와 macOS 26(Apple Silicon)에서 설치와 문서 열기·저장·PDF 변환을 확인했고, AI에 로그인해서 맡기는 것은 확인하지 못했습니다. 문제가 있으면 [Issues](https://github.com/nagmint12/hwpxcowork/issues)로 알려 주세요.

## 2. 데모

HWPX 문서를 한/글과 호환되게 편집하고, AI의 제안을 검토해 반영하며, 여러 사람이 함께 고치는 프로그램입니다.

### (1) AI 반영

<img src="docs/assets/readme-ai-apply.webp" width="100%" alt="소개 논문 예시에서 AI 제안의 [남은 1건 반영]을 누르자 4.4 기관 서식 쪽의 제목과 본문, 그림이 반영 모션과 함께 채워지는 화면">

AI에게 요청하고 받은 제안을 [**반영**]하여 바로 본문에 적용 가능합니다. 
이는 내 구독 AI로 검토가 가능하며 AI에게 맡기면 제안과 메모가 돌아오고, 반영과 거절은 사람이 정합니다. Codex(ChatGPT 구독)나 Claude Code(Claude 구독)를 연결하므로 API 키나 별도 요금이 필요 없습니다.

AI는 파일마다 앞 대화를 이어 가고, 만든 코드와 자료를 내 PC의 작업 폴더에 남깁니다. 모르는 내용을 첨부에서만 찾을지, 웹에서 찾을지, 비워 둘지도 요청할 때 고릅니다. 비워 둔 자리는 `[[시행일]]`처럼 표시하고 목록으로 모아 보여 줍니다.

**요청하고 반영하기**

글을 고르고 할 일을 적어 보냅니다. AI는 문서를 직접 고치지 않고 제안을 돌려주며, 반영한 뒤에도 처음 상태로 되돌릴 수 있습니다.

<picture><source media="(prefers-color-scheme: dark)" srcset="web/help-assets/anim/ai-work-dark.webp"><img src="web/help-assets/anim/ai-work.webp" width="100%" alt="할 일 적기, skill 고르기, 보내기, 제안 반영, 모두 되돌리기 순서로 AI에게 맡기는 과정"></picture>

**기관 서식 배우기**

예시 문서 하나로 기관의 서식을 배워 두면, 주제가 다른 새 문서도 같은 모양으로 씁니다.

<picture><source media="(prefers-color-scheme: dark)" srcset="web/help-assets/anim/agency-dark.webp"><img src="web/help-assets/anim/agency.webp" width="100%" alt="예시 문서로 서식을 학습하고 새 문서에 지정해 주제만 바꿔 쓰는 과정"></picture>

### (2) 한/글 편집 경험 향상 

Windows에서는 탐색기에서 HWPX·HWP를 두 번 눌러 앱으로 엽니다. HWPX는 고친 내용을 그 파일에 저장하고, HWP는 원본을 두고 같은 폴더에 HWPX로 저장합니다.
글자 서식·표·그림·캡션을 한/글과 컨트롤+C,V로 주고받습니다. 지원 범위는 복사 방향과 환경에 따라 다릅니다.
줄·쪽 나눔과 표·그림 배치를 한/글에 맞추고, 긴 문서의 편집 지연을 줄였습니다.

<img src="docs/assets/readme-1000p.webp" width="100%" alt="1,002쪽 보고서에서 전체를 골라 가운데로 맞추고 스타일을 바꾼 뒤 바로 글을 치고 쪽을 넘기는 화면">

가상 자료로 만든 1,002쪽 보고서입니다. 전체에 정렬이나 스타일을 적용하면 보이는 쪽은 0.1초쯤 만에 바뀌고, 나머지 쪽 나눔은 편집하는 동안 뒤에서 이어집니다. 화면은 실제 속도이고, 쪽 나눔이 이어지는 18초만 8배속으로 줄였습니다.

### (3) AI로 Office 문서 편집 

HWPX와 함께 DOCX·PPTX·XLSX·PDF·Markdown·HTML을 탭으로 열어 편집합니다([GenOffice](https://github.com/genspark-ai/genoffice) 사용).

PPT도 기관 서식을 배웁니다. 예시 발표자료 하나로 서식을 배워 두면 새 발표자료를 같은 모양으로 쓰고, [**반영**]을 누르면 슬라이드가 차례로 채워집니다.

<img src="docs/assets/readme-ppt-apply.webp" width="100%" alt="빈 발표자료에서 AI 제안의 [반영]을 누르자 표지의 제목이 써지고 뒤 장이 차례로 지나가며 슬라이드 12장이 채워지는 화면">

PDF를 PPTX로도 바꿉니다. 글과 표를 고칠 수 있는 슬라이드가 됩니다. 카드뉴스나 인포그래픽처럼 꾸민 쪽은 그림과 글 상자를 제자리에 놓습니다. 글이 사진이나 스캔 그림으로만 든 쪽은 글을 고칠 수 없고, 원본 글꼴이 PC에 없으면 다른 글꼴로 바뀝니다.

설치 없이 쓰는 웹 브라우저판에서도 PPTX 편집, AI 제안, 기관 서식, PDF를 PPTX로 바꾸기가 됩니다. DOCX·XLSX·PDF·Markdown·HTML 편집과 글자가 그림인 PDF의 글자 읽기(OCR)는 설치 앱에서 씁니다.

### (4) 함께 쓰기

PC를 공동 작업 서버로 열고 참여자를 추가합니다. 참여자는 각자의 토큰과 구독 AI로 참여합니다. 구독 AI는 서버에 공유되지 않고 각자 MCP로 접속하여 본인의 요청만 해결합니다. 

## 3. AI 연결

**Windows 앱**: 메뉴 [**AI → 실행기 관리…**]에서 실행기를 더하고 Codex 또는 Claude Code를 고른 뒤, 브라우저에서 본인 계정으로 로그인합니다. 다른 서버에 참여할 때는 서버를 **다른 서버**로 고르고 서버 주소와 내 토큰을 넣습니다.

### 웹 편집기에서 연결하기

PC의 Chrome·Edge·Brave에서 됩니다. Safari와 휴대전화에서는 연결할 수 없습니다.

1. PC에 Claude Code, Codex, Antigravity CLI 가운데 쓸 것을 설치하고 내 계정으로 로그인합니다(`claude auth login`, `codex login`, `agy`). Windows에서는 Codex·Claude 데스크톱 앱에 든 것도 찾습니다.
2. [웹 편집기](https://nagmint12.github.io/hwpxcowork/) 왼쪽 위 메뉴의 [**실행기 관리**] → [**연결 프로그램 받기**]를 누르고, 받은 ZIP의 압축을 풉니다.
3. **AI 연결 시작**을 두 번 누릅니다. 웹 편집기가 열리고, 브라우저가 '이 기기의 다른 앱 및 서비스에 액세스'를 물으면 [**허용**]을 누릅니다.
4. [**실행기 관리**]에서 쓸 AI의 [**켜기**]를 누릅니다. 쓰는 동안 연결 프로그램 창과 웹 편집기 탭을 열어 둡니다.

설치했는데 'PC에 설치되지 않음'으로 나오면 그 실행 파일(`claude.exe`, `codex.exe`, `agy.exe`)을 **AI 연결 시작** 위로 끌어다 놓으세요. 한 번 하면 기억합니다.

연결 프로그램은 이 PC 안에서만 열리는 주소를 쓰고 문서를 따로 저장하지 않습니다. macOS·Linux에서는 [Node.js](https://nodejs.org) 22 이상을 설치하고 `sh start.sh`로 켭니다(실제 기기에서는 아직 확인하지 못했습니다).

### 명령줄

Windows·macOS·Linux, Node.js 22 이상. 저장소 폴더에서 실행합니다.

```powershell
npm ci
setx HWPX_COWORK_TOKEN "내-개인-토큰"    # macOS·Linux: export HWPX_COWORK_TOKEN=…
codex login                               # Claude Code: claude auth login
npm run worker -- --provider codex --url "https://서버주소/mcp"   # Claude Code: --provider claude-code
```

`setx` 뒤에는 터미널을 새로 엽니다. 이 PC의 서버에 연결할 때는 `--url`을 뺍니다.

### Claude에서 쓰기

앱을 설치하지 않고 Claude 대화에서 한글 문서(HWPX·HWP)와 발표자료(PPTX)를 읽고, 고치고, 새로 만들고, PDF를 한글 문서나 PPT로 바꾸는 플러그인입니다.

1. [claude-plugin 릴리스](https://github.com/nagmint12/hwpxcowork/releases/tag/claude-plugin)에서 `hwpx-cowork-editor-<판>-claude.zip`을 받습니다. 압축은 풀지 않습니다.
2. [Claude의 플러그인 화면](https://claude.ai/customize/plugins)에서 [**Add**] → [**Upload plugin**]을 누르고 그 파일을 고른 뒤 [**Upload**]를 누릅니다.
3. 새 대화에 한글 파일이나 PPT, PDF를 첨부해 부탁합니다. 원본은 그대로 두고 새 파일로 저장합니다.

표준서식과 보고서서식이 기본으로 들어 있고, 예시 문서나 PPT의 서식을 배워 다시 쓸 수도 있습니다.

문서를 대화 옆 우측 창의 편집기로 띄워 직접 고칠 수도 있습니다. 고친 뒤 "고친 문서를 파일로 줘"라고 하면 HWPX 파일로 받습니다. Team·Enterprise 계정에서 [**Upload plugin**]이 보이지 않으면 조직 소유자가 막아 둔 것입니다.

### ChatGPT·Codex에서 쓰기

앱을 설치하지 않고 ChatGPT·Codex 대화에서 한글 문서(HWPX·HWP)와 발표자료(PPTX)를 읽고, 고치고, 새로 만들고, PDF를 한글 문서나 PPT로 바꾸는 플러그인입니다.

1. [codex-plugin 릴리스](https://github.com/nagmint12/hwpxcowork/releases/tag/codex-plugin)에서 `hwpx-cowork-editor-codex-<판>.zip`을 받습니다. 압축은 풀지 않습니다.
2. ChatGPT 웹의 [**Plugins**] → [**+**] → [**Add ZIP file**]로 그 파일을 올립니다.
3. 새 대화에서 `@Hwpx Cowork Editor`를 고르고 한글 파일이나 PPT, PDF를 첨부해 부탁합니다. 원본은 그대로 두고 새 파일로 저장합니다.

편집 엔진은 ZIP 안에 들어 있어 따로 받지 않습니다. 결과는 HWPX·PPTX 파일로 받으며, 화면에서 직접 고치는 편집기는 없습니다. 표준서식과 보고서서식이 기본으로 들어 있습니다. 엔진을 준비하지 못한다고 나오면 같은 ZIP을 대화에도 첨부합니다. 예전 판을 올려 두었다면 지우고 새 ZIP을 올립니다.

자세한 안내: [운영·AI 연결 매뉴얼](docs/DEPLOYMENT_AND_AI_GUIDE.md) · [개인 에이전트 연결](docs/AGENT_SETUP.md) · [API 실행기](docs/API_MCP_AGENT.md) · [문서함 권한](docs/LIBRARY_SPEC.md)

## 4. 자주 묻는 질문

### Q. 파일은 어디에 저장되나요?

**내 기기 안에만 저장됩니다.** HWPX Cowork에는 문서를 맡아 두는 인터넷 저장소(클라우드)가 없습니다. 편집 화면은 웹 페이지처럼 보이지만, 실제로는 내 PC나 휴대폰 안에서 작은 프로그램(로컬 서버)이 돌면서 그 화면을 보여 주는 구조입니다. 그래서 문서를 열고 고치고 저장하는 일이 모두 기기 안에서 끝나고, 일체의 외부로 전송하지 않습니다.

| 쓰는 방식 | 문서가 저장되는 곳 | 기기 밖으로 나가는지 |
|---|---|---|
| Windows 앱 — 혼자 쓰기 | 내 PC(`%APPDATA%\Hwpx Cowork` 폴더, 두 번 눌러 연 파일은 그 파일, PC 폴더를 연결했다면 그 폴더) | 나가지 않음 |
| Android 앱 | 내 휴대폰(앱 저장 공간, 연결한 휴대폰 문서 폴더) | 나가지 않음 |
| 웹 브라우저(설치 없음) | 지금 쓰는 브라우저 안의 저장 공간(IndexedDB) | 나가지 않음 — 연 파일을 웹사이트로 올리지 않음(내 AI를 연결해 맡긴 내용은 그 AI 회사로 감) |
| 여러 사람과 함께 쓰기 | 공동 작업 서버로 정한 PC | 내 기기에서 **그 서버로만** 전송 |

- **'로컬 서버'라서 괜찮은가요?** 서버라는 이름이 붙었지만 내 기기 안에서만 도는 프로그램입니다. 편집 화면은 '이 기기 자신'을 가리키는 주소(`localhost`)로 열리므로 인터넷을 거치지 않습니다.
- **함께 쓰기는 어떻게 되나요?** 한 사람의 PC가 공동 작업 서버가 되고, 참여자는 그 서버 주소로 접속합니다. 문서는 참여자의 기기와 그 서버 사이에서만 오가며 개발자나 다른 곳으로 가지 않습니다. 문서는 서버를 연 사람(관리자)의 PC에 보관되므로 보관·삭제는 그 관리자가 맡습니다.
  - 인터넷 너머의 사람과 쓸 때는 암호화된 연결(`https://`로 시작하는 주소)을 쓰는 것이 안전합니다. 앱 메뉴의 [**외부 접속 열기…**]를 쓰면 Cloudflare의 중계를 거쳐 그 서버로 연결됩니다(암호화된 연결).
- **바깥 저장소를 직접 연결하면?** Google Drive 같은 저장소를 사용자가 직접 연결해 문서를 열고 저장하면, 그 파일은 그 저장소와 주고받습니다.

### Q. 내 정보가 개발자에게 보고되나요?

**아니요. 개인 PC(Windows)나 Android에 설치해 쓸 때 개발자(저)에게 보내는 정보는 일체 없습니다.** 사용 통계, 오류 자동 보고, 광고·분석 도구(이른바 '텔레메트리')를 넣지 않았고, 회원 가입이나 개발자 서버 로그인도 없습니다. 소스가 모두 공개되어 있어 누구나 확인할 수 있습니다.

인터넷에 연결되는 경우는 아래와 같으며, 어느 것도 개발자에게 가지 않습니다.

- **업데이트 확인**: Windows 앱은 켤 때 이 저장소의 GitHub 릴리스에서 새 판이 있는지 보고 바뀐 파일이나 설치 파일을 받습니다. 보통의 파일 내려받기와 같아서 GitHub에 접속 기록이 남을 수 있지만, 내 문서나 사용 내용은 보내지 않습니다.
- **AI 프로그램 설치·로그인**: Codex·Claude Code를 연결할 때 그 공식 배포처에서 프로그램을 받고, 각 회사 계정으로 로그인합니다.
- **웹 브라우저판**: 페이지 자체는 GitHub Pages에서 받아 옵니다(보통의 웹사이트 접속과 같습니다).
- 공동 작업 서버의 관리자가 따로 켜는 AI 작업 기록 내보내기(기본 꺼짐)는 그 관리자가 정한 곳으로만 갑니다.

**AI를 쓰면 문서가 내가 쓰는 AI 플랫폼으로 전송됩니다.** AI는 문서를 읽어야 검토하고 고칠 수 있으므로, AI에게 일을 맡기면 요청문과 문서 정보(문서 전체가 될 수 있습니다)·첨부 파일이 내가 연결한 AI 플랫폼으로 전송됩니다. 예를 들어 Codex(ChatGPT 구독)는 OpenAI, Claude Code(Claude 구독)는 Anthropic으로 갑니다.

- 전송된 내용을 얼마나 보관하는지, AI 학습에 쓰는지는 그 AI 회사의 약관과 계정 설정을 따릅니다. 각 서비스의 설정에서 확인하고 바꿀 수 있습니다.
- 회사나 기관의 민감한 문서는 AI를 쓰지 않거나, 소속 기관이 허락한 AI 계정으로만 쓰세요.
- AI에게 맡기지 않으면 문서는 AI 플랫폼으로 가지 않습니다.
- 함께 쓰기에서는 참여자마다 자기 PC에서 자기 AI를 돌립니다. 내가 요청한 작업만 내 AI로 가고, 내 AI 계정은 서버나 다른 참여자와 공유되지 않습니다.

## 5. 개발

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

## 6. 라이선스

Apache License 2.0 — [`LICENSE`](LICENSE) (Copyright 2026 nagmint12). 고치거나 다시 배포할 때는 [`NOTICE`](NOTICE) 의 원작자 표기를 함께 실어야 합니다. 제3자 고지: [`NOTICE.md`](NOTICE.md).
제3자 구성 요소: rhwp(MIT, `vendor/rhwp/LICENSE`·`THIRD_PARTY*.md`), [GenOffice](https://github.com/genspark-ai/genoffice)(Apache-2.0 — office 문서 기능, 저장소에는 없고 `scripts/prepare-genoffice.mjs` 로 받으며 Windows 앱에는 빌드가 들어 있음), 편집기 글꼴(`studio/dist/fonts/FONTS.md` — 각 글꼴의 라이선스), PDF의 JPEG 2000 그림을 푸는 OpenJPEG(BSD 2-Clause, `engine/pdf2/openjpeg.LICENSE.txt`), npm 의존성(각 패키지 라이선스).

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
- 웹 브라우저판의 PPT 기능에 쓰는 빌드는 `deploy/github-pages/office-dist/`에 있고(고지는 그 안의 `notices/`), `deploy/github-pages/build-office.mjs`로 다시 만듭니다.
- Windows 앱에는 그 빌드가 들어 있고, 설치 폴더의 `resources\payload\NOTICES\`에 GenOffice의 LICENSE·NOTICE·제3자 고지와 바꾼 점을 함께 둡니다.

### (3) 글꼴

문서가 쓰는 글꼴이 PC 에 설치돼 있으면 그 글꼴을 쓰고, 없을 때만 함께 실린 공개 라이선스 글꼴로 대신 그립니다. HWPX 편집기는 문서가 쓰는 글꼴이 PC 에 있으면 그 글꼴로 그리고, 없으면(예: 한/글이 없는 PC 의 함초롬·HY 글꼴) 함께 실린 공개 라이선스 웹 글꼴(`studio/dist/fonts/` — Noto·나눔·Pretendard 등)로 대신 그립니다.
줄·쪽 나눔은 엔진에 든 글자 폭 표로 계산하므로 글꼴이 대신 그려져도 같습니다(글자 모양만 달라집니다). 이 표와 PDF 변환의 글꼴 표에는 글꼴에서 잰 수치와 이름만 있고, 글꼴 파일이나 글자 윤곽은 없습니다([`NOTICE.md`](NOTICE.md)).
office 편집기(GenOffice)는 문서가 쓰는 글꼴이 PC 에 없으면 GenOffice 가 원본에 넣어 둔 공개 라이선스 글꼴(Word 기본 글꼴과 폭이 같은 Liberation·Carlito·Caladea, GenOffice 한글 폭 맞춤 글꼴, Noto CJK 일부, 수식용 KaTeX, PDF 표준 글꼴)로 대신 그립니다(글꼴을 고르는 차례는 GenOffice 규칙 그대로).
이 글꼴들은 Windows 앱에 고치지 않은 그대로 들어 있고(목록 `scripts/genoffice-approved-fonts.json`), 저장소에서 쓸 때는 `scripts/prepare-genoffice.mjs` 가 GenOffice 와 함께 받습니다.

### (4) 한글과컴퓨터 권리 고지

본 제품은 한컴의 HWP 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다. [한컴 HWP·OWPML 문서 형식 공개](https://www.hancom.com/support/downloadCenter/hwpOwpml)

한컴오피스 한/글 프로그램의 저작권은 주식회사 한글과컴퓨터(Hancom Inc.)에 있습니다. [한/글 사용권](https://help.hancom.com/hoffice/multi/ko_kr/hwp/rights/rights.htm)

‘한글’, ‘한컴’, ‘HWP’, ‘HWPX’는 주식회사 한글과컴퓨터의 상표입니다. HWPX는 OWPML(KS X 6101)을 따르는 개방형 문서 형식입니다. [한컴의 HWPX 형식 설명](https://tech.hancom.com/hwpxformat/)

## 7. 문의

프로그램 사용·오류에 관한 문의와 저작권 관련 문의·제보는 **[arinshwith@gmail.com](mailto:arinshwith@gmail.com)** 으로 보내 주세요.

- 오류를 알려 주실 때는 쓰신 방식(Windows 앱·Android 앱·웹 브라우저), 판 번호(**도움말 → Hwpx Cowork 정보**), 어떤 순서로 무엇을 했는지를 함께 적어 주시면 빨리 확인할 수 있습니다.
- 메일에 문서 원본·개인 토큰·비밀번호를 붙이지 마세요. 문서가 필요하면 개인정보를 지운 사본을 보내 주세요.
