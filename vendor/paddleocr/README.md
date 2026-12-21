# PaddleOCR 한국어 글자 인식 모델 (PDF → HWPX 변환의 'OCR 로 글자 읽기')

2026-12-21 사용자 지시('PaddleOCR 한국어 모델(cls 끔)을 별도로 넣어줘 … PDF 불러올 때 OCR 로 불러올지 개인이 선택')로 넣었다.
`engine/pdf2/paddleocr.js` 가 읽고, `engine/pdf2/ocrrows.js` 가 글자를 윤곽 경로로 그린 PDF 의 줄을 그려 이 모델로 읽는다.
글자 찾기(det)·줄 방향(cls) 모델은 넣지 않았다 — 줄은 PDF 윤곽에서 알고, cls(중국어 모델)는 멀쩡한 한글 줄을 뒤집어
깨진 글을 냈다(평가 `artifacts/ocr-eval-20261221/README.md` — cls 끄면 글자 재현율 0.70 → 0.99).

| 파일 | 내용 | sha256 |
|---|---|---|
| `korean/rec.onnx` | korean_PP-OCRv5_mobile_rec (ONNX, opset 11, 13.4MB) | `322f140154c820fcb83c3d24cfe42c9ec70dd1a1834163306a7338136e4f1eaa` |
| `korean/dict.txt` | 글자 사전 ppocrv5_korean_dict (11,945자 — 0 = blank, 끝 = 빈칸) | `a88071c68c01707489baa79ebe0405b7beb5cca229f4fc94cc3ef992328802d7` |
| `korean/config.json` | 모델 설명 | `aeba2e8f35dd5ca266490e71c42ba9092cc13b80ffc7d2983756279dc7d03029` |

- 원본: PaddlePaddle/PaddleOCR PP-OCRv5 (https://github.com/PaddlePaddle/PaddleOCR) — **Apache License 2.0**.
- ONNX 변환본: Hugging Face `monkt/paddleocr-onnx` 의 `languages/korean/` (2026-12-21 받음, 사용자 승인).
- 실행 런타임: npm `onnxruntime-web` 1.31.1 (MIT, Microsoft) — WASM 이라 서버·설치 앱·APK 에서 같다(네이티브 바이너리 없음).
- 이 파일들은 손으로 고치지 않는다. 판을 바꾸면 이 표의 sha256 과 평가(`artifacts/ocr-eval-20261221/`)를 다시 한다.

Copyright (c) PaddlePaddle Authors. Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0).
Distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND.
