#!/usr/bin/osascript -l JavaScript
// [hwpx-cowork] 2026-12-31 Mac 판 PDF 보기의 [텍스트 인식] 도우미. macOS 에 든 Vision 을 부른다 — 컴파일한 vision-ocr(Swift) 과 같은 약속이라 GenOffice 의 createVisionOcrEngine 이 그대로 띄운다.
//   입력: 표준 입력의 PNG · 출력: {"lines":[{"t","c","b":[x0,y0,x1,y1],"chars":[{"t","b"}]}]} — 자리는 0~1, 왼쪽 아래가 원점
//   첫 인자(없어도 됨): 쉼표로 나눈 언어. 없으면 한국어·영어. 한국어를 모르는 macOS 12 에서는 틀린 글을 돌려주지 않고 실패로 끝낸다(부르는 쪽은 '읽은 글 없음'으로 본다).
// scripts/package-macos-personal.mjs 가 앱의 integrations/genoffice/electron-host/resources/ocr/vision-ocr 로 넣는다(줄 끝은 LF 여야 첫 줄이 먹는다).
ObjC.import('Foundation');
ObjC.import('Vision');

function reason(err, fallback) {
  try { return err[0] && !err[0].isNil() ? ObjC.unwrap(err[0].localizedDescription) : fallback; } catch (e) { return fallback; }
}
function box(rect) {
  const x = rect.origin.x, y = rect.origin.y;
  return [x, y, x + rect.size.width, y + rect.size.height];
}

function run(argv) {
  const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  if (data.isNil() || Number(data.length) === 0) throw new Error('그림이 비었습니다');
  const request = $.VNRecognizeTextRequest.alloc.init;
  request.recognitionLevel = 0;   // VNRequestTextRecognitionLevelAccurate
  request.usesLanguageCorrection = true;
  const wanted = argv && argv[0] ? String(argv[0]).split(',') : ['ko-KR', 'en-US'];
  let err = Ref();
  const supported = ObjC.deepUnwrap(request.supportedRecognitionLanguagesAndReturnError(err)) || [];
  const languages = wanted.filter((name) => supported.indexOf(name) >= 0);
  if (languages.indexOf(wanted[0]) < 0) throw new Error('이 macOS 는 ' + wanted[0] + ' 글자를 읽지 못합니다');
  request.recognitionLanguages = $(languages);

  const handler = $.VNImageRequestHandler.alloc.initWithDataOptions(data, $.NSDictionary.dictionary);
  err = Ref();
  if (!handler.performRequestsError($([request]), err)) throw new Error(reason(err, '글자를 읽지 못했습니다'));

  const lines = [];
  const found = request.results.isNil() ? [] : request.results.js;
  for (const observation of found) {
    const best = observation.topCandidates(1).js[0];
    if (!best) continue;
    const text = ObjC.unwrap(best.string);
    if (!text) continue;
    const chars = [];
    let at = 0;
    for (const ch of Array.from(text)) {
      let place = [0, 0, 0, 0];
      try { const part = best.boundingBoxForRangeError($.NSMakeRange(at, ch.length), Ref()); if (!part.isNil()) place = box(part.boundingBox); } catch (e) { /* 이 글자의 자리만 모른다 */ }
      chars.push({ t: ch, b: place });
      at += ch.length;
    }
    lines.push({ t: text, c: Number(best.confidence), b: box(observation.boundingBox), chars: chars });
  }
  $.NSFileHandle.fileHandleWithStandardOutput.writeData($(JSON.stringify({ lines: lines })).dataUsingEncoding($.NSUTF8StringEncoding));
}
