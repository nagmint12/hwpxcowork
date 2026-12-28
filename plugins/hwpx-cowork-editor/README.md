# Hwpx Cowork Editor 0.4.4 · ChatGPT·Codex 용

한컴 한글 문서(HWPX·HWP)를 읽고, 고치고, 새로 만들어 HWPX 로 저장하는 플러그인입니다.
서버·로그인·한글 프로그램 설치가 필요 없고, 사용자의 컴퓨터가 꺼져 있어도 ChatGPT·Codex 의 작업 환경 안에서 처리합니다.

## 웹에서 연결하기

1. [저장소의 codex-plugin 릴리스](https://github.com/nagmint12/hwpxcowork/releases/tag/codex-plugin)에서 `hwpx-cowork-editor-codex-….zip` 을 받습니다(압축을 풀지 않습니다).
2. ChatGPT 웹의 **Plugins** 에서 **+ → Add ZIP file** 로 그 파일을 고르고 설치합니다.
3. 새 대화에서 `@Hwpx Cowork Editor` 를 고르고 한글 파일을 첨부해 부탁합니다. Codex 에서는 **Work in → Cloud** 를 고릅니다.

예전의 `hwpx-editor` 플러그인이 있으면 지우고 이것만 씁니다.

- **Business·Enterprise·Edu 워크스페이스**: 관리자가 Admin → Plugins → Add → Import marketplace 에 `https://github.com/nagmint12/hwpxcowork` 을 넣으면 모두가 쓸 수 있고 날마다 저절로 맞춰집니다.
- **Codex CLI·데스크톱 앱**: `codex plugin marketplace add nagmint12/hwpxcowork --sparse .agents --sparse plugins` 뒤에 `codex plugin add hwpx-cowork-editor@hwpx-cowork`.

## 어떻게 도는가

- 플러그인에는 준비하는 순서만 들어 있습니다. 작업을 시작하면 편집 엔진(약 20MB)을 저장소의 릴리스에서 작업 환경으로 받아 크기와 SHA-256 을 확인하고 실행합니다. 새 판이 나오면 플러그인을 다시 올리지 않아도 새 엔진을 씁니다.
- 그래서 작업 환경이 github.com 에 닿아야 합니다. 막혀 있으면 ChatGPT 는 Settings → Data controls → Work network access 의 **Allow public internet access** 를, Codex Cloud 의 저장된 환경은 Network access 의 **Allow package manager domains** 를 켭니다. 켤 수 없으면 릴리스의 `hwpx-cowork-editor-engine-….zip` 을 대화에 첨부합니다.
- 받기만 하고 보내지 않습니다. 문서는 그 작업 환경 안에서만 처리합니다.
- 전체 기능은 Node.js 20 이상에서 돕니다. 없는 곳에서는 Python 3.9 이상으로 본문·표 읽기, 간단한 새 문서, 같은 글 일괄 치환만 합니다.

## 이렇게 시켜 보세요

- "첨부한 HWP 파일에서 사업 목적과 주요 일정을 찾아 줘."
- "이 내용으로 한글 보고서를 새로 만들어 줘. 표와 그래프도 넣어 줘."
- "첨부한 HWPX 에서 2025년을 2026년으로 바꾸고 표 3의 합계를 고쳐 새 파일로 저장해 줘."
- "이 문서 서식을 배워서 같은 서식으로 새 계획서를 써 줘."

## 알아 둘 것

- 원본 파일은 바꾸지 않고 새 파일로 저장합니다. 작업 환경은 작업마다 새로 만들어지므로 결과는 저장한 파일로 받습니다.
- 배운 서식은 작업 폴더의 `hwpx-formats/` 에 `.skill` 파일로 남습니다. 새 작업에서도 쓰려면 계정의 비공개 플러그인 `hwpx-formats` 에 남기거나(플러그인 만들기 도구가 있을 때) 그 파일을 받아 두었다가 다음 작업에 첨부합니다.
- 쪽 그림과 쪽 수는 이 플러그인의 조판 결과라 한글과 조금 다를 수 있습니다. 제출하기 전에 한글에서 열어 확인하세요.
- 새 문서의 글꼴은 KoPubWorld 바탕체·돋움체를 이름으로 씁니다. 이 글꼴이 없는 PC 에서는 한글이 다른 글꼴로 바꿔 보여 줍니다.
- PDF 변환과 여러 사람이 함께 편집하는 기능은 없습니다.

## 출처

[hwpx-cowork](https://github.com/nagmint12/hwpxcowork) 기반, Copyright 2026 nagmint12. 한컴의 제품이 아닙니다. Apache License 2.0 — `LICENSE`, `NOTICE`. 엔진에 든 다른 꾸러미의 고지는 엔진 ZIP 의 `NOTICES.txt`.
