# 제3자 구성 요소 고지

## rhwp (MIT)

이 저장소의 `vendor/rhwp`(엔진·편집기 빌드에 필요한 원본 — `src`·`crates`·`vendor`·`rhwp-studio`·`rhwp-shared`·`npm`·`assets/fonts` 등)와
그 빌드 결과(`vendor/rhwp/pkg`, `studio/dist` 안의 WASM·편집기)는 [rhwp](https://github.com/edwardkim/rhwp)(Copyright (c) 2025-2026 Edward Kim, MIT)를
바탕으로 **고친 판**입니다. `vendor/rhwp/vendor/` 의 crate 들은 rhwp 가 들여온 제3자 코드로 각자의 라이선스를 따릅니다(각 폴더의 LICENSE).

- 바탕: rhwp v0.9.0(커밋 `c9095c5f67`)에 hwpx-cowork 의 수정(한/글 2022 동작 맞춤 — 소스에 `// [hwpx-cowork]` 표시)을 git 3-way 병합한 fork.
- rhwp 원저작자와 upstream 프로젝트는 이 수정판을 만들거나 보증하지 않았습니다. 문제는 이 저장소로 알려 주세요.
- 라이선스 전문: `vendor/rhwp/LICENSE`, rhwp 가 쓰는 구성 요소: `vendor/rhwp/THIRD_PARTY.md`·`vendor/rhwp/THIRD_PARTY_LICENSES.md`.

## GenOffice (Apache License 2.0)

office 문서 기능(DOCX·PPTX·XLSX·PDF·Markdown·HTML 편집과 그 AI 도구)은 [GenOffice](https://github.com/genspark-ai/genoffice)
(Copyright 2026 Mainfunc, Inc., Apache License 2.0)를 씁니다. GenOffice 의 NOTICE 는 다음과 같습니다.

> GenOffice
> Copyright 2026 Mainfunc, Inc.
>
> This product includes software developed at Mainfunc, Inc.

- 이 저장소에는 GenOffice 소스를 넣지 않았습니다. `integrations/genoffice/` 는 hwpx-cowork 가 만든 연결 코드(Apache-2.0)이고,
  `node scripts/prepare-genoffice.mjs` 가 정한 커밋(`2c17f6a8ec`)의 GenOffice 를 `vendor/genoffice` 에 받아 빌드합니다.
- 웹 편집기(GitHub Pages)의 PPT 기능에 쓰는 빌드는 `deploy/github-pages/office-dist/` 에 있습니다(PPT 편집기 화면과 엔진만). GenOffice 의 LICENSE·NOTICE·제3자 고지와
  바꾼 점은 그 안의 `notices/` 에 있고, 웹 편집기에서는 `office-notices/genoffice.md` 로 볼 수 있습니다.
- Windows 앱 설치 파일에는 그 빌드(GenOffice CLI·Excel 계산 엔진 xlsx-sidecar·편집기 화면과 앱 메인 코드)가 들어 있고,
  설치 폴더의 `resources\payload\NOTICES\` 에 GenOffice 의 LICENSE·NOTICE, GenOffice 가 묶은 제3자 구성 요소 고지(`genoffice-THIRD-PARTY-NOTICES.txt`),
  바꾼 점(`genoffice.md`)을 함께 둡니다.
- 바꾼 점: GenOffice 원본 소스 파일은 고치지 않았습니다. 편집기 화면과 앱 메인 코드를 웹 서버용으로 빌드하면서 Electron 대신 연결 코드를 끼웠고,
  편집기 안 GenOffice 자체 AI 단추를 숨겼습니다.
- 글꼴: GenOffice 원본에 든 글꼴(문서 편집기의 Liberation·Carlito·Caladea 와 그 폭 맞춤 글꼴, GenOffice 한글 폭 맞춤 글꼴, Noto CJK 일부, KaTeX, pdf.js 표준 글꼴 —
  SIL OFL 1.1·Apache-2.0 등)을 고치지 않은 그대로 office 편집기와 함께 싣습니다. 목록과 지문은 `scripts/genoffice-approved-fonts.json`,
  라이선스는 `genoffice-THIRD-PARTY-NOTICES.txt` 3절과 pdf.js `standard_fonts/LICENSE_FOXIT`·`LICENSE_LIBERATION` 에 있습니다.
- GenOffice 의 상용 라이선스 부분(`ee/`)은 쓰지 않습니다.

## PaddleOCR 한국어 글자 인식 모델 (Apache License 2.0) · ONNX Runtime Web (MIT)

PDF → HWPX 변환의 'OCR 로 글자 읽기'(글자를 윤곽으로 그린 PDF)는 `vendor/paddleocr/korean/` 의 korean_PP-OCRv5_mobile_rec 모델을 씁니다.
원본은 [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) PP-OCRv5(Copyright (c) PaddlePaddle Authors, Apache License 2.0)이고,
ONNX 변환본은 Hugging Face `monkt/paddleocr-onnx`(Apache License 2.0, paddle2onnx 로 변환)에서 받아 고치지 않고 그대로 넣었습니다 — 파일·지문: `vendor/paddleocr/README.md`.
실행은 npm `onnxruntime-web`(Copyright (c) Microsoft Corporation, MIT)의 WASM 으로 합니다. Windows 앱·Android 앱에는 이 모델과
`onnxruntime-web` 의 Node 실행 파일만 싣습니다. onnxruntime 라이선스 전문: `vendor/paddleocr/onnxruntime-web-LICENSE.txt`(설치 폴더에는 `resources\payload\NOTICES\`).

## Adobe-Korea1 cMap (BSD 꼴 조건)

PDF → HWPX 변환은 유니코드 표가 없는 한국어 PDF 글꼴을 읽을 때 Adobe 의 한국어 cMap 을 씁니다. `engine/pdf2/cmaps.js` 는
[pdf.js](https://github.com/mozilla/pdf.js)(`pdfjs-dist` 의 `cmaps` 폴더)가 싣는 파일을 고치지 않고 base64 로 옮긴 것입니다(`scripts/gen-pdf-cmaps.mjs`).
Windows·Android 앱, 웹 편집기, 크롬 확장에도 들어 있습니다. 조건 전문:

> Copyright 1990-2009 Adobe Systems Incorporated.
> All rights reserved.
>
> Redistribution and use in source and binary forms, with or
> without modification, are permitted provided that the
> following conditions are met:
>
> Redistributions of source code must retain the above
> copyright notice, this list of conditions and the following
> disclaimer.
>
> Redistributions in binary form must reproduce the above
> copyright notice, this list of conditions and the following
> disclaimer in the documentation and/or other materials
> provided with the distribution.
>
> Neither the name of Adobe Systems Incorporated nor the names
> of its contributors may be used to endorse or promote
> products derived from this software without specific prior
> written permission.
>
> THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND
> CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES,
> INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF
> MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
> DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR
> CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
> SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT
> NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
> LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
> HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
> CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR
> OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
> SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

## OpenJPEG (BSD 2-Clause) — pdf.js 의 JPEG 2000 해독기

PDF 변환은 pdf.js 가 풀지 못한 JPEG 2000 그림을 읽을 때 OpenJPEG 를 씁니다. `engine/pdf2/openjpeg.js` 는
[pdf.js](https://github.com/mozilla/pdf.js)(`pdfjs-dist` 의 `wasm/openjpeg_nowasm_fallback.js`)를 고치지 않고 옮긴 것이고, 고지는 `engine/pdf2/openjpeg.LICENSE.txt` 에도 있습니다.
Windows·Android 앱, 웹 편집기, 크롬 확장에도 들어 있습니다(크롬 확장은 그 안의 자료 글만 `pdf-tables/openjpeg.json` 으로 나눠 둡니다). 조건 전문:

> Copyright (c) 2024, Mozilla Foundation
>
> Redistribution and use in source and binary forms, with or without
> modification, are permitted provided that the following conditions are met:
>
> 1. Redistributions of source code must retain the above copyright notice, this
> list of conditions and the following disclaimer.
>
> 2. Redistributions in binary form must reproduce the above copyright notice,
> this list of conditions and the following disclaimer in the documentation
> and/or other materials provided with the distribution.
>
> THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
> AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
> IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
> DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
> FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
> DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
> SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
> CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
> OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
> OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
>
> The copyright in this software is being made available under the 2-clauses
> BSD License, included below. This software may be subject to other third
> party and contributor rights, including patent rights, and no such rights
> are granted under this license.
>
> Copyright (c) 2002-2014, Universite catholique de Louvain (UCL), Belgium
> Copyright (c) 2002-2014, Professor Benoit Macq
> Copyright (c) 2003-2014, Antonin Descampe
> Copyright (c) 2003-2009, Francois-Olivier Devaux
> Copyright (c) 2005, Herve Drolon, FreeImage Team
> Copyright (c) 2002-2003, Yannick Verschueren
> Copyright (c) 2001-2003, David Janssens
> Copyright (c) 2011-2012, Centre National d'Etudes Spatiales (CNES), France
> Copyright (c) 2012, CS Systemes d'Information, France
>
> All rights reserved.
>
> Redistribution and use in source and binary forms, with or without
> modification, are permitted provided that the following conditions
> are met:
> 1. Redistributions of source code must retain the above copyright
> notice, this list of conditions and the following disclaimer.
> 2. Redistributions in binary form must reproduce the above copyright
> notice, this list of conditions and the following disclaimer in the
> documentation and/or other materials provided with the distribution.
>
> THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS `AS IS'
> AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
> IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
> ARE DISCLAIMED.  IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE
> LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
> CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
> SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
> INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
> CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
> ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
> POSSIBILITY OF SUCH DAMAGE.

## 글꼴에서 잰 수치 표

조판 엔진과 PDF 변환에는 글꼴을 재서 만든 표가 들어 있습니다. **글꼴 파일과 글자 윤곽은 들어 있지 않습니다.**

- `vendor/rhwp/src/renderer/font_metrics_local.*` 등: 글꼴 이름과 글자마다의 진행 폭. 줄을 나누는 데 씁니다.
- `engine/pdf2/fontwidths.js`·`fontnames.js`: 글꼴 이름, PDF 에 적히는 이름, 글자 진행 폭. PDF 의 글꼴을 알아보고 글자 간격을 맞추는 데 씁니다.
- `engine/pdf2/glyphrefs.js`·`otfshapes.js`: 글자마다의 진행 폭·상자 크기·넓이와 10×10 또는 5×5 칸의 농도. 그림으로 저장된 글자를 알아보는 데 쓰며, 글자를 그릴 수는 없습니다.

표에 적힌 글꼴의 이름과 글꼴 자체의 권리는 각 권리자에게 있습니다. 표에 이름이 있다고 그 글꼴이 이 프로그램에 들어 있거나 재배포가 허락된 것은 아닙니다.
잰 글꼴 가운데 Pretendard 와 페이퍼로지(Paperlogy)는 글꼴 파일에 SIL Open Font License 1.1 로 적혀 있고, 나눔스퀘어 네오는 글꼴 파일에 저작권 표시(NAVER Corp.)만 있습니다.
함께 싣는 글꼴은 아래 '편집기 글꼴' 과 위 GenOffice 절에 적은 것뿐입니다.

## 편집기 글꼴

`studio/dist/fonts/` 의 웹 글꼴은 각 글꼴의 배포 허용 라이선스(SIL OFL 등)를 따릅니다 — 목록과 라이선스: `studio/dist/fonts/FONTS.md`, `studio/dist/fonts/licenses/`.
배포가 허용되지 않은 글꼴 파일은 넣지 않았습니다(`scripts/font-distribution-policy.*` 로 검사).
문서가 쓰는 글꼴이 PC 에 설치돼 있으면 그 글꼴로 그리고, 없을 때만 이 웹 글꼴로 대신 그립니다.

## npm 의존성

`package.json` 의 의존성은 `npm ci` 로 받으며 각 패키지의 라이선스를 따릅니다(Vue·Express·MCP SDK 등).
