// [hwpx-cowork] 2026-12-10 §5.4-3 장면 안내를 요청 내용이 고른다 — 지시가 '서식을 찾아·첨부한 서식으로 … 고쳐/써'면
// 요청 내용(agentBrief)의 할 일에 skill 안내의 그 장면 절 하나(read(view='guide', id='skill:<장면>') — server/agency-skill.js skillGuide)만 가리킨다.
// 순수 함수(읽기만). 기관 서식이 켜졌을 때만 부른다(server/agency-flag.js — 꺼지면 할 일 줄은 기능 전 그대로).

const MACRO = /매크로/;
const BORROW = /(?:표\s*꼴|표\s*모양|스타일)[^.。\n]{0,30}(?:만|몇\s*개|일부)[^.。\n]{0,12}(?:가져|들여|빌려|옮겨)/;
const LEARN = /\/서식학습|(?:서식|양식|예시|skill)[^.。\n]{0,24}(?:배워|배우|학습)/i;
// [hwpx-cowork] 2026-12-13 'skill 을 만들어 줘'·/서식학습 = 배우기(실험: '이 문서를 예시로 기관 서식 skill 을 만들어 줘'가 '기관 서식'+'만들어'로 쓰기 장면에 걸려
// 할 일이 쓰기 안내(skill:write)를 가리켰다). skill 로 문서를 만들라는 지시('… skill 로 보고서를 만들어 줘')는 들지 않는다
// [hwpx-cowork] 2026-12-20 이름 '서식묶음'(= 기관 서식) — '서식묶음을 만들어 줘'·'서식묶음(기관 서식)을 만들어 줘'·'기관서식을 만들어 줘'도 배우기
const LEARN_MAKE = /\/서식학습|(?:skill|스킬|서식\s*묶음(?:\s*\(\s*기관\s*서식\s*\))?|기관\s*서식)\s*(?:을|를)\s*(?:새로\s*)?(?:만들|생성|저장)/i;
// '서식으로·양식에 맞춰·서식 파일·기관 서식' — '이 문단 서식을 굵게'처럼 글자 모양을 말하는 지시는 들지 않는다
const FORMAT = /(?:서식|양식|템플릿|틀)\s*(?:으로|로|에\s*맞|대로|파일)|기관\s*서식|서식\s*묶음|skill/i;   // [2026-12-20] 서식묶음 = 기관 서식
const STANDARD = /표준\s*서식/;
const CHANGE = /고쳐|고치|바꿔|바꾸|맞춰|맞추|맞게|적용|입혀|입히|변환|옮겨/;
const WRITE = /써\s*줘|써\s*주|쓰기|작성|만들어|만들기/;

/**
 * 지시와 문서 사정 → 장면('learn'|'write'|'convert'|'borrow'|'macro') 또는 null.
 * @param {{ instruction?: string, blank?: boolean }} o  blank = 빈 문서(_formatKind 'blank')
 * 서식의 원천(지정·고른 skill, 첨부, 웹)은 묻지 않는다 — '○○ 학술지 서식으로 고쳐 줘'처럼 이름만 대는 지시도 같은 장면이다(§1 S2·S3)
 */
export function skillScene({ instruction = '', blank = false } = {}) {
  const t = String(instruction || '');
  if (!t.trim()) return null;
  if (MACRO.test(t)) return 'macro';
  if (BORROW.test(t)) return 'borrow';
  if (LEARN_MAKE.test(t)) return 'learn';
  const change = CHANGE.test(t); const write = WRITE.test(t);
  if (FORMAT.test(t) && !STANDARD.test(t) && (change || write)) return change && !blank ? 'convert' : 'write';
  if (LEARN.test(t)) return 'learn';
  return null;
}

const SCENE_TODO = {
  learn: '예시로 기관 서식을 배우는 일이다',
  write: '기관 서식으로 새로 쓰는 일이다(그 서식의 skill 이 없으면 서식을 배워 지정한 뒤)',
  convert: '이미 쓴 글을 기관 서식으로 바꾸는 일이다(그 서식의 skill 이 없으면 서식을 배워 지정한 뒤)',
  borrow: '다른 기관 서식의 표 꼴·스타일 몇 개만 가져오는 일이다',
  macro: '기관 서식 매크로를 만드는 일이다',
};
/** 할 일 한 줄 — 사실과 하는 법 */
export const sceneTodo = (scene) => (SCENE_TODO[scene] ? `이 지시는 ${SCENE_TODO[scene]} — 하는 법은 read(view='guide', id='skill:${scene}') 한 절이다.` : '');
