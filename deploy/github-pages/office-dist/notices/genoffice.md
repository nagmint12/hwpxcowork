# GenOffice (Apache License 2.0)

웹 편집기의 PPT 기능은 GenOffice(https://github.com/genspark-ai/genoffice, Copyright 2026 Mainfunc, Inc.)를 빌드한 것을 씁니다.

- 라이선스 전문: genoffice-LICENSE.txt · NOTICE: genoffice-NOTICE.txt · 유니코드 자료: genoffice-LICENSE-UNICODE.txt
- 제3자 구성 요소 고지: genoffice-THIRD-PARTY-NOTICES.txt

HWPX Cowork 가 바꾼 점(GenOffice 원본 소스는 고치지 않았고, 아래는 빌드할 때만 넣습니다):
- Electron 대신 HWPX Cowork 의 연결 코드를 끼워 브라우저의 서비스 워커에서 돌게 했습니다. Word·Excel·PDF 처리와 클라우드·데스크톱 명령은 뺐습니다.
- 편집 화면의 글자 폭을 브라우저가 잰 폭으로 배치합니다. PPTX 저장을 한 번에 쓰는 함수로 바꾸고, 30초마다 만드는 복구 사본 대신 고칠 때마다 남기게 했습니다.
- packages/pptx-engine/src/slide-transfer.ts: 장 옮기기 — 원본 [Content_Types].xml 의 Default 가 ContentType 을 Extension 앞에 적어도 그림 종류를 가져온다(빠지면 PowerPoint 가 못 여는 파일).
- apps/slides/src/main/fonts.ts: Slides 글꼴 찾기 — 시스템 글꼴 폴더의 글꼴도 글꼴 이름표(모든 언어 이름)로 찾음(파일 이름이 글꼴 이름과 다른 PC 글꼴).
- apps/slides/src/main/fonts.ts: Slides 글꼴 그리기 — 이름 끝이 'Bold' 인 글꼴(KoPub돋움체 Bold 등)도 잰 글꼴 파일 그대로 그 이름으로 그림.
- apps/slides/src/main/slides-main.ts: Slides 메인 — 글 스타일 IPC(slides:hwpx-text-styles: 읽기·저장·선택 서식 읽기) 등록.
