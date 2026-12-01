# HWPX Cowork Google Drive 연결 설정

문서함의 **드라이브 → Google Drive → Google Drive 편집기 열기**에서 Google 계정에 연결한다. Google Picker로 선택한 HWPX를 브라우저에서 내려받아 사이트의 WASM 편집기로 연다. **Drive 원본에 저장**과 Ctrl+S 또는 ⌘S는 편집본을 같은 Drive 파일 ID에 저장한다. 두레이 연결 설정은 같은 드라이브 화면의 **두레이 드라이브**에 있다.

## Windows·macOS 데스크톱 앱

문서함에서 **드라이브 → Google Drive → Google Drive 편집기 열기 → Google Drive에서 열기**를 누른다. 기본 브라우저에서 계정을 선택하고 권한에 동의한 뒤 Picker에서 HWPX 파일을 고른다. 브라우저에 완료 안내가 나오면 앱으로 돌아간다. **Drive 원본에 저장**, Windows의 **Ctrl+S**, Mac의 **⌘S**가 같은 파일을 갱신한다.

1. Drive API와 Google Picker API를 켠 같은 Cloud 프로젝트에서 **데스크톱 앱** 유형의 OAuth 클라이언트를 사용한다. 요청 범위는 `https://www.googleapis.com/auth/drive.file` 하나다. 시스템 브라우저 로그인은 PKCE(S256)를 쓰고, 앱은 작업 동안만 `127.0.0.1`의 임의 포트에서 응답을 받는다. 웹 클라이언트의 승인된 JavaScript 원본 등록은 이 로그인에 필요하지 않다.
2. 프로젝트의 `.env.local`에 `GOOGLE_CLOUD_PROJECT_NUMBER`, `GOOGLE_DESKTOP_CLIENT_ID`, `GOOGLE_PICKER_API_KEY`를 넣는다. Desktop 클라이언트 인증에는 `GOOGLE_DESKTOP_CLIENT_SECRET` 또는 `GOOGLE_DESKTOP_CREDENTIALS_FILE` 중 하나를 사용한다. 후자는 Google에서 받은 **Desktop 앱** JSON의 경로다. 둘 다 비웠을 때 설정 명령은 프로젝트의 `googledrive/client_secret_*.json` 중 ID가 일치하는 파일 하나를 찾는다.
3. **Picker 키의 웹사이트 제한은 OAuth 원본 등록과 별개다.** 운영 사이트로만 제한한 키에서 Picker 오류가 나면, 같은 프로젝트의 데스크톱 전용 키를 `GOOGLE_DESKTOP_PICKER_API_KEY`에 입력한다. 전용 키의 API 제한에 Google Picker API를 지정한다. 이 앱의 Drive 다운로드·저장은 OAuth 토큰을 사용한다. 키의 **애플리케이션 제한사항 → 웹사이트**에는 `http://127.0.0.1`, `http://127.0.0.1/*`, `https://docs.google.com`, `https://docs.google.com/*`를 등록한다. 루프백 주소에서 포트를 생략하면 실행할 때마다 바뀌는 포트에 적용된다. [Google Picker 키 제한 안내](https://developers.google.com/workspace/drive/picker/guides/web-picker) · [Google Cloud 웹사이트·포트 제한 규칙](https://docs.cloud.google.com/docs/authentication/api-keys)
4. 프로젝트 폴더에서 `npm run google-drive:desktop-configure`를 실행한다. 이 명령은 입력의 형식을 검사하고 사용자 설정 폴더에 **경로만** 기록한다. 비밀번호와 키는 로컬 파일에 보관한다. 파일을 옮긴 경우 경로를 갱신해 `npm run google-drive:desktop-configure -- --replace`를 실행한다. 세션이 만료되면 저장할 때 기본 브라우저를 통해 다시 로그인할 수 있다.

**Windows 앱 배포본에는 기본 열쇠가 들어 있다(2026-11-24 사용자 결정).** `scripts/package-windows-desktop.mjs`가 이 소스 폴더의 `.env.local`(과 `googledrive/client_secret_*.json`)에서 Desktop 클라이언트 ID·비밀값·프로젝트 번호·Picker 키를 읽어 설치 묶음의 `resources/payload/app/integrations/google-drive/desktop/bundled-settings.json`에만 쓴다. 소스 트리와 공개 저장소에는 생기지 않는다. 서버는 `web/`·`studio/`만 내보내므로 이 파일은 HTTP로 나가지 않는다. 설치형 클라이언트의 비밀값은 Google이 기밀로 보지 않는 값이고(PKCE·`127.0.0.1` 응답), 대신 Picker 키는 API 제한(Picker·Drive)과 웹사이트 제한(`http://127.0.0.1`·`https://docs.google.com`)을 걸어 둔다. 앱은 `HWPX_GOOGLE_DRIVE_ENV` → 설정 폴더의 경로 파일 → 설정 폴더의 `.env.local` → 묶은 열쇠 순서로 고른다(`settings.mjs resolveDesktopSettings`). 빼고 만들 때는 `--no-google-drive-keys`. Mac 묶음에는 넣지 않는다. 빌드 기록 `BUILD-INFO.json`의 `googleDriveKeys`에 넣었는지만 적힌다.

**Google Drive 메뉴는 앱 창에서만 보인다(2026-11-24 사용자 결정).** 문서함 드라이브 화면의 Google Drive 메뉴는 앱이 건네는 `window.hwpxGoogleDrive`가 있을 때만 그린다(`web/drive-providers.js`). 운영 웹(cowork.example.com)과, 앱이 띄운 개인·공동 서버에 다른 PC 브라우저로 들어온 참여자에게는 메뉴가 없다. 앱 묶음에는 웹 설정(`google-drive-config.json`)이 없으므로 그런 참여자는 `google-drive.html`을 직접 열어도 로그인할 수 없다. 운영 웹의 `google-drive.html` 페이지와 웹 설정은 남아 있어 주소를 직접 알면 열린다 — 아래 '운영 웹 설정'은 그 페이지용이다.

소스가 없는 PC에서는 Windows의 `%APPDATA%\HWPX Cowork\.env.local` 또는 Mac의 `~/Library/Application Support/HWPX Cowork/.env.local`에 위 변수를 넣는다. JSON 경로를 입력하면 이 파일의 위치를 기준으로 해석한다. 별도 환경 파일을 쓸 때는 `HWPX_GOOGLE_DRIVE_ENV`에 절대 경로를 지정하고 앱을 실행한다.

### 데스크톱 시험

- 프로젝트 루트에서 `node --test tests/desktop_google_drive.test.mjs`를 실행한다. 모의 OAuth 코드 교환, 권한 범위, 임시 포트 종료, 취소·거부·시간 초과를 확인한다.
- 실제 패키지로 시험하려면 Playwright Core의 설치 경로를 `PLAYWRIGHT_CORE`에, 별도 Chromium 계열 실행 파일 경로를 `TEST_CHROMIUM`에 지정하고 `node tests/ui_desktop_google_drive.mjs "<앱 실행 파일 경로>"`를 실행한다. macOS 실행 파일은 앱의 `Contents/MacOS` 안에 있다. 새 프로필과 시험용 HWPX로 드라이브 메뉴, Google 응답 모의 처리, 실제 WASM 편집, 같은 ID에 대한 PATCH, 저장 충돌을 검증한다.
- 실제 계정으로 확인할 때는 Drive에 시험용 HWPX를 올리고 앱에서 열어 한 줄을 입력한다. 원본에 저장한 뒤 Drive에서 같은 파일을 다시 열어 그 줄을 확인한다.

## 운영 웹 설정

1. 같은 Google Cloud 프로젝트에서 Google Drive API와 Google Picker API를 사용 설정한다. OAuth 데이터 액세스에는 `https://www.googleapis.com/auth/drive.file` 하나만 등록한다.
2. 웹 애플리케이션 OAuth 클라이언트의 **승인된 JavaScript 원본**에 `https://cowork.example.com`를 등록한다. 브라우저의 Google Identity Services 토큰 팝업을 사용한다.
3. [프로젝트의 사용자 인증 정보](https://console.cloud.google.com/apis/credentials?project=hwpx-cowork)에서 Picker용 **API 키**를 연다. 전용 키가 없으면 **사용자 인증 정보 만들기 → API 키**에서 만든다. **애플리케이션 제한사항 → 웹사이트**를 선택하고 `https://cowork.example.com/*`와 `https://docs.google.com/*`를 각각 추가한다. 두 번째 주소는 파일 선택 창을 제공하는 Google 도메인이다. **API 제한사항 → 키 제한**에서 Google Picker API와 Google Drive API를 선택해 저장하고 **키 표시 → 복사**를 누른다. 이 설정은 앱이 요청하는 OAuth 범위 `drive.file`을 변경하지 않는다.
4. 프로젝트 폴더의 `.env.local`에 `GOOGLE_WEB_CLIENT_ID`, `GOOGLE_CLOUD_PROJECT_NUMBER`, `GOOGLE_PICKER_API_KEY`를 입력한다. 프로젝트 번호는 숫자다. 새 설치에는 루트의 `.env.example`을 참고한다. 웹 연결에는 OAuth 클라이언트 보안 비밀번호가 필요하지 않다.
5. 프로젝트 폴더에서 `npm run google-drive:configure`를 실행하고 Google Drive 화면을 새로고침한다. 설정을 변경할 때도 같은 명령을 사용한다. 이 명령은 위 세 가지 브라우저용 값만 `web/google-drive-config.json`에 쓴다. 이 설치에서는 정적 파일을 즉시 제공하므로 서버 재시작이 필요하지 않다.

## 저장 동작과 검증

- 열기에서 파일의 이름·형식·크기·권한을 검사하고 `GET /drive/v3/files/{id}?alt=media`로 다운로드한다. 열기 전후의 버전이 같고 WASM이 HWPX로 인식해야 원본 저장을 허용한다.
- 저장은 WASM에서 내보낸 HWPX 바이트를 `PATCH /upload/drive/v3/files/{id}?uploadType=media`로 보낸다. 저장 직전 버전을 비교하며 응답에서 ETag를 읽을 수 있으면 `If-Match`도 보낸다. 충돌이 발생하면 **사본 내려받기**로 편집본을 보존할 수 있다.
- 가상 데이터 시험은 Python Playwright와 Chromium이 설치된 환경에서 `python tests/ui_google_drive.py`로 실행한다. 설치된 실행 파일을 지정하려면 `--chromium <실행파일 경로>`를 추가한다. 임시 서버·시험용 HWPX·모의 Google OAuth/Picker/Drive·모의 두레이를 쓴다. 실제 계정의 로그인을 확인하려면 운영 웹에서 시험용 HWPX를 선택하고 저장 후 같은 파일을 다시 연다.

[Google 데스크톱 OAuth](https://developers.google.com/identity/protocols/oauth2/native-app) · [Google Picker 설정](https://developers.google.com/workspace/drive/picker/guides/web-picker) · [Google 브라우저 토큰 클라이언트](https://developers.google.com/identity/oauth2/web/reference/js-reference) · [Drive 파일 업데이트](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/update)
