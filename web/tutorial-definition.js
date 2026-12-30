// 브라우저와 서버가 함께 사용하는 튜토리얼 구성 계약. 실행 코드는 모듈 빌더에만 둔다.
import { normalizeTutorialActionParams } from './tutorial-action-definition.js';
export const TUTORIAL_SOURCES = [
  { id: 'report', title: '결과보고서' },
  { id: 'overview', title: '기본 편집 연습 문서' },
  { id: 'clipboard', title: '복사·편집 명령 연습 문서' },
  { id: 'ai-requests', title: 'AI 요청·검토 예시 문서' },
  { id: 'ai-connect', title: 'AI 연결 안내 문서' },
  { id: 'ai-advanced', title: 'AI 활용 심화 연습 보고서' },
  { id: 'example-doc', title: '예시 문서 작성 연습 문서(빈 문서)' },
  { id: 'agency-skill', title: '기관 서식 기능 연습 문서(빈 문서 — 기관 서식 기능이 켜진 서버)' },
  { id: 'agency-pptx', title: 'PPT 기관 서식 기능 연습 문서(빈 발표자료 — 기관 서식과 PowerPoint 문서가 켜진 서버)' },
  { id: 'pdf-convert', title: 'PDF 변환 연습 문서(PDF 변환이 켜진 서버)' },
  { id: 'admin', title: '관리자 참고 문서' },
];

/**
 * 모듈마다의 AI 계약(ai) — 튜토리얼은 실제 AI(관리자·본인 연결·유료 API)를 부르지 않는다(2026-11-12 사용자 결정, 서버 service._exampleDoc).
 *  example  : 요청을 보낸다. 서버가 연습 문서의 요청을 늘 '예시 답변'(route example)으로 끝낸다 — 준비된 답(tutorial/*-answers.json)이 있어야 한다.
 *             안내 글은 '미리 준비한 예시 답변'이라고 말한다. '연결된 AI·관리자 API 가 처리'처럼 말하지 않는다.
 *  prepared : 요청을 보내지 않는다. 미리 넣어 둔 요청·제안으로만 연습한다. 요청 창을 보여 줄 때는 tutorialPreview 로 [보내기]를 잠근다.
 *  connect  : 실제 연결 방법을 글로 안내만 한다(이 모듈 안에서 요청을 보내지 않는다).
 *  none     : AI 요청과 관계없다.
 * 시험 tests/tutorial_ai_contract.test.mjs, 설명 docs/TUTORIAL_MODULES.md '튜토리얼의 AI 계약'.
 */
export const TUTORIAL_AI_MODES = Object.freeze(['example', 'prepared', 'connect', 'none']);

export const TUTORIAL_MODULES = [
  { id:'motion-themes', title:'AI 적용 방식과 반영 효과', description:'같은 예시를 실시간 문서와 내 수정본에서 반영하고 효과를 고릅니다.', sourceId:'ai-advanced', version:1, ai:'example' },
  { id: 'report-flow', title: '보고서로 AI 협업 시작', description: '글 선택부터 AI 요청, 메모, 차례 갱신까지 전체 흐름을 실습합니다.', sourceId: 'report', version: 1, ai: 'example' },
  // 2026-11-24: 결과보고서의 독립 묶음 4개를 개별 모듈로도 조합·삭제할 수 있게 분리(기존 report-flow 완전 호환)
  { id: 'report-ai-edit', title: 'AI 문장 수정 (결과보고서)', description: '문장을 골라 AI에게 맡기고 제안을 반영합니다(5단계).', sourceId: 'report', version: 1, ai: 'example' },
  { id: 'report-memo-ai', title: '메모와 답글 AI 요청 (결과보고서)', description: '메모를 남기고 답글로 AI에게 요청해 반영합니다(7단계).', sourceId: 'report', version: 1, ai: 'example' },
  { id: 'report-toc', title: '차례 새로 고침 (결과보고서)', description: '제목 차례를 AI에게 맡겨 자동으로 갱신합니다(2단계).', sourceId: 'report', version: 1, ai: 'example' },
  { id: 'report-export', title: '한/글 파일로 저장 (결과보고서)', description: '고친 문서를 한/글 파일(HWPX)로 내려받습니다(1단계).', sourceId: 'report', version: 1, ai: 'none' },
  { id: 'editor-basics', title: '기본 편집과 메모', description: '글 고치기, 되돌리기, 메모와 답글, 저장을 실습합니다.', sourceId: 'overview', version: 1, ai: 'none' },
  { id: 'clipboard-transfer', title: '한글과 복사·붙여넣기', description: '표·그림을 포함한 영역을 복사하고 붙여넣은 결과를 확인합니다.', sourceId: 'clipboard', version: 2, ai: 'none' },
  { id: 'editing-commands', title: '편집 명령', description: '표·그림, 조판 부호, 글자·문단 모양, 표 단축키와 모양 복사를 익힙니다.', sourceId: 'clipboard', version: 1, ai: 'none' },
  { id: 'ai-review', title: 'AI 요청과 제안 검토', description: '준비된 제안을 반영·거절·되돌리며 판단을 연습합니다.', sourceId: 'ai-requests', version: 1, ai: 'prepared' },
  { id: 'ai-connections', title: '내 AI 연결', description: '앱의 실행기 관리에서 구독하는 AI(Codex·Claude Code·Gemini CLI·Antigravity)를 켜는 순서를 봅니다.', sourceId: 'ai-connect', version: 3, ai: 'connect' },
  { id: 'image-create', title: '그림 생성', description: '분석 기준 표를 바탕으로 그림을 생성하는 요청과 반영을 연습합니다.', sourceId: 'ai-advanced', version: 1, ai: 'example' },
  { id: 'image-replace', title: '그림 변경', description: '기존 그림의 값과 위치를 유지하며 색을 바꾸는 연습입니다.', sourceId: 'ai-advanced', version: 1, ai: 'example' },
  { id: 'table-format', title: '표 서식과 오탈자', description: '표 서식을 맞추고 문서의 오탈자를 고칩니다.', sourceId: 'ai-advanced', version: 1, ai: 'example' },
  { id: 'document-proofread', title: '문서 교정', description: '표와 본문의 수치를 대조하고 과도한 해석을 검토합니다.', sourceId: 'ai-advanced', version: 1, ai: 'example' },
  { id: 'conclusion', title: '결론 쓰기', description: '자료를 근거로 시사점과 정책 제언을 작성합니다.', sourceId: 'ai-advanced', version: 1, ai: 'example' },
  // 'AI로 보고서 만들기'(2026-11-12): AI 작업 카드 3개(같은 연습 보고서·첨부 엑셀·예시 .skill)와 어느 튜토리얼에나 넣는 그림 장면 모듈 3개
  { id: 'topic-research', title: '주제 조사해 문단 쓰기', description: '주제를 조사해 출처와 함께 보고서 문체의 문단으로 넣습니다.', sourceId: 'ai-advanced', version: 1, ai: 'example' },
  { id: 'excel-report', title: '엑셀로 절 쓰기', description: '첨부한 엑셀로 절 하나(본문·표 2개·그래프)를 한 번에 씁니다.', sourceId: 'ai-advanced', version: 1, ai: 'example' },
  { id: 'skill-conclusion', title: '내 skill로 결론 쓰기', description: '첨부한 .skill의 작성 규칙대로 시사점·정책제언을 쓰고 차례를 새로 고칩니다. ‘결론 쓰기’와 같은 자리에 쓰므로 둘 중 하나만 넣으세요.', sourceId: 'ai-advanced', version: 1, ai: 'example' },
  { id: 'ai-place', title: '한자리에서 하는 AI 작업', description: '자료·내 AI·제안·한/글 파일이 한 화면에서 이어지는 흐름을 그림으로 봅니다.', sourceId: null, version: 1, ai: 'none' },
  { id: 'hangul-export', title: '한/글 파일로 가져가기', description: '반영한 문서를 한/글 파일로 저장하는 흐름을 그림으로 보고 [한글로 저장]을 누릅니다.', sourceId: null, version: 1, ai: 'none' },
  { id: 'own-ai', title: '내 AI와 skill 그대로', description: '내가 쓰는 AI와 그 AI의 skill을 연결해 같은 작업을 맡기는 방법을 그림으로 봅니다.', sourceId: null, version: 1, ai: 'none' },
  // 2026-12-15 사용자 지시: 빈 문서에 지시 하나 → 5쪽 예시 문서(지시 입력 → 진행 → 예시 답변). 답 tutorial/example-doc-answers.json
  { id: 'example-doc', title: '예시 문서 작성', description: '빈 문서에 지시 하나를 보내 5쪽 예시 논문이 제안으로 만들어지는 흐름을 봅니다(지시 입력 → 진행 → 예시 답변).', sourceId: 'example-doc', version: 1, ai: 'example' },
  // 2026-12-15 사용자 지시: 누리집의 기관 문서를 기관 서식 skill 로 배우고(G1) 그 서식으로 새 문서 쓰기(G2). 답 tutorial/agency-skill-answers.json
  { id: 'agency-skill', title: '기관 서식 기능', description: '누리집의 기관 문서를 기관 서식 skill 로 배우고, 그 서식으로 새 문서를 쓰는 흐름을 봅니다(학습 지시 → 학습 → 작성 지시 → 예시 답변).', sourceId: 'agency-skill', version: 1, ai: 'example' },
  // 2026-12-29 사용자 지시: 발표자료(PPTX) 하나를 기관 서식 skill 로 배우고(P1) 그 서식으로 새 발표자료를 써 [반영]까지(P2). 답은 앱에 실리는 예시 묶음 server/examples/tutorial-agency-pptx
  { id: 'agency-pptx', title: 'PPT 기관 서식 기능', description: '발표자료를 기관 서식 skill 로 배우고, 그 서식으로 새 발표자료를 만들어 [반영]하는 흐름을 봅니다(학습 지시 → 학습 → 작성 지시 → 제안 → 반영).', sourceId: 'agency-pptx', version: 1, ai: 'example' },
  // 2026-12-30 사용자 지시: 연습용 PDF 를 [파일 열기] → PDF 열기 창에서 HWPX 나 PPTX 로 실제로 바꿔 고쳐 본다(변환은 서버 엔진 — AI 없음)
  { id: 'pdf-convert', title: 'PDF를 한글 문서·PPT로 바꾸기', description: '연습용 PDF를 한글 문서(HWPX)나 프레젠테이션(PPTX)으로 바꾸고, 바뀐 글과 표를 고쳐 봅니다.', sourceId: 'pdf-convert', version: 1, ai: 'none' },
  { id: 'admin-reference', title: '관리자 참고', description: '관리자 문서의 내용을 확인합니다.', sourceId: 'admin', version: 1, ai: 'none' },
  { id: 'guide', title: '직접 작성한 안내', description: '어느 위치에나 제목과 설명을 직접 작성해 넣습니다.', sourceId: null, version: 1, ai: 'none' },
  { id: 'custom', title: '직접 구성한 행동', description: '클릭·입력·글 선택·등록된 custom 동작을 단계별로 조합합니다.', sourceId: null, version: 1, ai: 'example' },
];

const refs = (...ids) => ids.map(moduleId => ({ key: moduleId, moduleId }));
export const DEFAULT_TUTORIAL_DEFINITION = {
  version: 1,
  entryCourseId: 'report',
  courses: [
    { id: 'report', title: '결과보고서', description: 'AI 요청·제안 반영·메모·차례 갱신을 화면 안내로 연습합니다(3~5분).', sourceId: 'report', enabled: true, modules: refs('report-flow') },
    // 2026-11-12: AI 작업 중심으로 재구성 — 조사·엑셀·검토·skill 결론을 준비된 예시 답변으로 맡기고 한/글 파일로 가져간다(유료 호출 없음)
    { id: 'ai-work', title: 'AI로 보고서 만들기 — 조사·엑셀·검토', description: '주제 조사, 엑셀로 절 쓰기, 문서 교정, 내 skill로 결론 쓰기를 AI에게 맡기고 반영해 한/글 파일로 가져갑니다. 작업마다 [보내기]·[남은 n건 반영] 두 번이면 됩니다(약 5분).', sourceId: 'ai-advanced', enabled: true, modules: refs('ai-place', 'topic-research', 'excel-report', 'document-proofread', 'skill-conclusion', 'hangul-export', 'own-ai') },
    { id:'motion-themes', title:'AI 적용 방식과 반영 효과', description:'문단·제목·서식에 두 가지 적용 방식과 반영 효과를 체험합니다.', sourceId:'ai-advanced', enabled:true, modules:refs('motion-themes') },
    { id: 'ai-requests', title: 'AI 작업 맡기기', description: 'AI 요청, 제안 검토와 반영, 메모와 답글을 연습합니다.', sourceId: 'ai-requests', enabled: true, modules: refs('ai-review') },
    // 2026-12-30 사용자 지시: Windows 앱을 혼자 쓰는 기준으로 다시 씀(web/tutorial-connect.js)
    { id: 'ai-connect', title: 'AI 연결 — 내가 구독하는 AI 쓰기', description: 'ChatGPT·Claude·Google 가운데 구독하는 AI를 앱에 연결합니다. 설정 파일이나 명령어 없이 앱에서 누르기만 하면 됩니다(약 3분).', sourceId: 'ai-connect', enabled: true, modules: refs('ai-connections') },
    { id: 'ai-advanced', title: 'AI 활용 심화 — 시각화·표·보고서', description: '그림 만들기·그림 바꾸기·표 서식과 오탈자·문서 교정·결론 쓰기 5가지를 준비된 AI 답변으로 맡기고 반영해 봅니다.', sourceId: 'ai-advanced', enabled: true, modules: refs('image-create', 'image-replace', 'table-format', 'document-proofread', 'conclusion') },
    // 2026-12-15 사용자 지시: 빈 문서에 지시 하나 → 5쪽 예시 문서(개인용 앱 구성에서는 결과보고서 다음 — server/tutorial.js APP_TUTORIAL_COURSES)
    { id: 'example-doc', title: '예시 문서 작성', description: '빈 문서에 지시 하나를 보내 5쪽 예시 논문(표·그림·참고문헌)이 만들어지는 흐름을 봅니다 — 지시 입력 → 진행 → 예시 답변(약 1분).', sourceId: 'example-doc', enabled: true, modules: refs('example-doc') },
    { id: 'agency-skill', title: '기관 서식 기능', description: '누리집의 기관 문서를 기관 서식 skill 로 배우고, 그 서식으로 가상의 업무보고를 쓰는 흐름을 봅니다 — 학습 지시 → 학습 → 작성 지시 → 예시 답변(약 2분).', sourceId: 'agency-skill', enabled: true, modules: refs('agency-skill') },
    { id: 'agency-pptx', title: 'PPT 기관 서식 기능', description: '우리 기관의 발표자료를 기관 서식 skill 로 배우고, 그 서식으로 가상의 추진계획 12장을 만들어 반영해 봅니다(2~3분).', sourceId: 'agency-pptx', enabled: true, modules: refs('agency-pptx') },
    { id: 'pdf-convert', title: 'PDF를 한글 문서·PPT로 바꾸기', description: 'PDF를 열어 고칠 수 있는 한글 문서(HWPX)나 프레젠테이션(PPTX)으로 바꾸고, 바뀐 글과 표를 고쳐 봅니다(약 2분).', sourceId: 'pdf-convert', enabled: true, modules: refs('pdf-convert') },
    // 한/글 편집 기능 소개는 AI 튜토리얼 뒤(부록)로 옮겼다(2026-11-12)
    { id: 'overview', title: '처음 쓰기 — 화면부터', description: '문서 열기와 편집, 메모, 저장을 둘러봅니다.', sourceId: 'overview', enabled: true, modules: refs('editor-basics') },
    { id: 'clipboard', title: '한글과 복사·붙여넣기', description: '한글과 복사·붙여넣기, 표와 그림 편집을 연습합니다.', sourceId: 'clipboard', enabled: true, modules: refs('clipboard-transfer', 'editing-commands') },
    // 2026-12-30 사용자 지시: 기본 구성(앱·서버)의 메뉴에서 뺐다 — 관리자가 [튜토리얼 구성]에서 켤 수 있게 목록에만 둔다
    { id: 'admin', title: '관리자 참고', description: '관리자 앱, 계정과 문서함 관리를 알아봅니다.', sourceId: 'admin', enabled: false, modules: refs('admin-reference') },
  ],
};

export const defaultTutorialDefinition = () => JSON.parse(JSON.stringify(DEFAULT_TUTORIAL_DEFINITION));
const fail = message => { throw new Error(message); };
const object = (value, at) => value && typeof value === 'object' && !Array.isArray(value) ? value : fail(`${at}: 객체가 필요합니다.`);
const keys = (value, allowed, at) => { for (const key of Object.keys(value)) if (!allowed.includes(key)) fail(`${at}: 지원하지 않는 항목 ${key}`); };
const text = (value, at, max, required = true) => {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) fail(`${at}: ${required ? '비어 있지 않은 ' : ''}${max}자 이내의 글이 필요합니다.`);
  return value.trim();
};
const id = (value, at) => {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(value)) fail(`${at}: 영문 소문자·숫자·하이픈으로 1~64자 입력하세요.`);
  return value;
};

function optionalBoolean(value, field, at) {
  if (value[field] === undefined) return {};
  if (typeof value[field] !== 'boolean') fail(`${at}: ${field}는 true 또는 false여야 합니다.`);
  return { [field]: value[field] };
}

export function normalizeTutorialStepRefs(steps, sourceId, moduleId) {
  if (!Array.isArray(steps) || !steps.length || steps.length > 128) fail('모듈의 행동 단계를 1~128개 구성하세요.');
  const used = new Set(); const builtins = new Set();
  const result = steps.map((step, index) => {
    const at = `행동 단계 ${index + 1}`; object(step, at);
    const common = ['key', 'kind', 'enabled', 'title', 'text', 'next', 'motion'];
    if (step.kind !== 'builtin' && step.kind !== 'custom') fail(`${at}: builtin 또는 custom 행동이어야 합니다.`);
    keys(step, [...common, ...(step.kind === 'builtin' ? ['stepId'] : ['actionId', 'params'])], at);
    const key = id(step.key, `${at} 키`);
    if (used.has(key)) fail(`${at}: 행동 키가 중복되었습니다: ${key}`);
    used.add(key);
    const required = step.kind === 'custom';
    const title = text(step.title, `${at} 제목`, 160, required);
    const body = text(step.text, `${at} 안내 문구`, 6000, required);
    const next = text(step.next, `${at} 다음 버튼`, 100, false);
    const base = { key, kind: step.kind, ...optionalBoolean(step, 'enabled', at), ...(title ? { title } : {}), ...(body ? { text: body } : {}), ...(next ? { next } : {}), ...optionalBoolean(step, 'motion', at) };
    if (step.kind === 'builtin') {
      if (['guide', 'custom'].includes(moduleId)) fail(`${at}: 직접 작성한 모듈에는 custom 행동을 추가하세요.`);
      const stepId = id(step.stepId, `${at} 내장 행동 ID`);
      if (builtins.has(stepId)) fail(`${at}: 같은 내장 행동을 두 번 넣을 수 없습니다.`);
      builtins.add(stepId);
      return { ...base, stepId };
    }
    const params = normalizeTutorialActionParams(step.actionId, step.params);
    if (step.actionId === 'registered-handler') {
      const handlerModule = TUTORIAL_MODULES.find(item => item.id === params.handlerId.split(':')[0]);
      if (!handlerModule || !handlerModule.sourceId || handlerModule.sourceId !== sourceId) fail(`${at}: 이 연습 문서에서 사용할 수 없는 등록 동작입니다.`);
    }
    return { ...base, actionId: step.actionId, params };
  });
  if (!result.some(step => step.enabled !== false)) fail('모듈에 사용할 행동을 하나 이상 남겨 주세요.');
  return result;
}

// 잘못된 조합은 저장 전에 거절한다. 모듈의 연습 대상이 없는 문서에서 안내가 멈추지 않도록 한다.
export function normalizeTutorialDefinition(input) {
  object(input, '구성'); keys(input, ['version', 'entryCourseId', 'courses'], '구성');
  if (input.version !== 1) fail('지원하지 않는 튜토리얼 구성 버전입니다.');
  if (!Array.isArray(input.courses) || input.courses.length > 50) fail('튜토리얼은 최대 50개까지 구성할 수 있습니다.');
  const courseIds = new Set();
  const courses = input.courses.map((value, index) => {
    const at = `튜토리얼 ${index + 1}`; object(value, at);
    keys(value, ['id', 'title', 'description', 'sourceId', 'enabled', 'modules'], at);
    const courseId = id(value.id, `${at} ID`);
    if (courseIds.has(courseId)) fail(`튜토리얼 ID가 중복되었습니다: ${courseId}`);
    courseIds.add(courseId);
    if (!TUTORIAL_SOURCES.some(source => source.id === value.sourceId)) fail(`${at}: 알 수 없는 연습 문서입니다.`);
    if (value.enabled !== undefined && typeof value.enabled !== 'boolean') fail(`${at}: 사용 여부는 true 또는 false여야 합니다.`);
    if (!Array.isArray(value.modules) || !value.modules.length || value.modules.length > 64) fail(`${at}: 모듈을 1~64개 선택하세요.`);
    const used = new Set(); const actions = new Set();
    const modules = value.modules.map((ref, n) => {
      const where = `${at}의 모듈 ${n + 1}`; object(ref, where);
      keys(ref, ['key', 'moduleId', 'title', 'text', 'motion', 'steps'], where);
      const key = id(ref.key, `${where} 키`);
      if (used.has(key)) fail(`${where}: 모듈 키가 중복되었습니다: ${key}`);
      used.add(key);
      const module = TUTORIAL_MODULES.find(item => item.id === ref.moduleId);
      if (!module) fail(`${where}: 알 수 없는 모듈 ${String(ref.moduleId)}`);
      if (!['guide', 'custom'].includes(module.id) && actions.has(module.id)) fail(`${where}: 같은 실습 모듈은 한 튜토리얼에 한 번만 넣을 수 있습니다.`);
      actions.add(module.id);
      if (module.sourceId && module.sourceId !== value.sourceId) fail(`${where}: ${module.title} 모듈은 ${TUTORIAL_SOURCES.find(source => source.id === module.sourceId).title}에서 사용하세요.`);
      const title = text(ref.title, `${where} 제목`, 160, module.id === 'guide');
      const body = text(ref.text, `${where} 안내 문구`, 6000, module.id === 'guide');
      if (module.id === 'guide' && ref.steps !== undefined) fail(`${where}: 안내 모듈의 행동을 편집하려면 직접 구성한 행동 모듈을 사용하세요.`);
      const steps = ref.steps === undefined && module.id !== 'custom' ? {} : { steps: normalizeTutorialStepRefs(ref.steps, value.sourceId, module.id) };
      return { key, moduleId: module.id, ...(title ? { title } : {}), ...(body ? { text: body } : {}), ...optionalBoolean(ref, 'motion', where), ...steps };
    });
    return { id: courseId, title: text(value.title, `${at} 제목`, 160), description: text(value.description, `${at} 설명`, 1000, false), sourceId: value.sourceId, enabled: value.enabled !== false, modules };
  });
  const entryCourseId = input.entryCourseId == null ? null : id(input.entryCourseId, '첫 접속 튜토리얼');
  if (entryCourseId && !courses.some(course => course.id === entryCourseId && course.enabled)) fail('첫 접속 튜토리얼은 사용 중인 항목에서 선택하세요.');
  return { version: 1, entryCourseId, courses };
}
