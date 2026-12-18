# Google Drive 연동

데스크톱 앱과 운영 웹은 문서함의 드라이브에서 Google Picker로 선택한 HWPX를 WASM 편집기로 열고 같은 파일에 저장한다. 데스크톱 앱의 기본 브라우저 OAuth·루프백·Electron 연결 코드는 `desktop/`에 있다. 두 환경의 설정 및 시험 절차는 [SETUP_REFERENCE.md](SETUP_REFERENCE.md)에 있다. 아래 파일은 이전 브라우저 확장 방식의 보관본이다.

- `extension/google.js`: OAuth 및 목록·다운로드·업로드 어댑터 원본
- `extension/settings.*`, `extension/support.js`: 확장 계정 설정·지원 여부 검사
- `provider.js`: 공급자 정보·확장 권한·대상 검사·커서 페이지 이동
- `tests/adapter.test.mjs`: 모의 HTTP 어댑터 검증(현재 제품 테스트와 별도)

이 폴더는 웹 정적 제공 경로와 확장 ZIP에 포함하지 않는다. 서버 공급자 허용 목록·API·AI 문맥에서도 비활성 공급자를 거절한다. 기존 Google 계정 권한을 해제하거나 기존에 가져온 문서·파일을 삭제하지 않는다.

현재 웹 편집기는 `web/google-drive-editor.js`, Picker와 OAuth 연결은 `web/google-picker.js`, 선택한 파일의 다운로드와 원본 저장은 `web/google-drive-api.js`를 사용한다.
