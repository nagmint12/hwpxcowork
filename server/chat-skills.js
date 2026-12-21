// 문서 대화의 skill(2026-11-29): 기본 제공 · 공용 · 내 skill. 저장·가져오기(.skill·SKILL.md)·내보내기의 꼴 규칙.
// skill 하나 = 이름 · /명령 · 설명 · 지침(AI 가 따를 글 — chat.instructions 에 들어간다) · 시작 문장(입력 칸에 채울 글) · 기본 모드 · 태그,
// 가져온 .skill 이면 원본 묶음(참조 자료 — 대화에 쓰면 그 문서의 첨부로 붙여 read_skill_resource 로 읽힌다).
import JSZip from 'jszip';
import { openSkillArchive } from './skill-archive.js';
import { agencySkillOn } from './agency-flag.js';

export const SKILL_MODES = Object.freeze(['ask', 'edit', 'review']);
// [hwpx-cowork] 2026-12-11 agencyInstructions = 기관 서식 skill 의 SKILL.md 전체(AI·사람이 쓴 지침 instructions 20,000자 + 서버가 예시에서 적는 서식 자료).
// 30쪽 공고문의 skill 저장이 서버 자료 14,639자 때문에 지침을 6,041 → 4,381자로 줄이며 장별 내용 지도를 잃었다 — 두 몫을 따로 센다
// [hwpx-cowork] 2026-12-11 사용자 지시('2만 자 넘게 10만 자까지 적을 수 있게'): 기관 서식 skill 의 지침 몫 agencyOwn 100,000자 · SKILL.md 전체 140,000자 —
// 30쪽 같은 긴 서식의 장별 내용 지도·톤앤매너를 줄이지 않게. 보통 skill(instructions)은 20,000자 그대로(한 요청에 8개까지 겹쳐 실린다)
export const SKILL_LIMITS = Object.freeze({ name: 40, command: 20, description: 300, instructions: 20000, agencyOwn: 100000, agencyInstructions: 140000, starter: 2000, tags: 8, tag: 20 });
const COMMAND_RE = /^[0-9a-z가-힣_-]{1,20}$/u;

export class SkillError extends Error {
  constructor(message, code = 'INVALID_SKILL', status = 400) { super(message); this.code = code; this.status = status; }
}

/** 기본 제공 skill — 고칠 수 없다(복사해서 내 skill 로 고친다). id 는 'b:' 로 시작 */
// [hwpx-cowork] 2026-12-15 사용자 지시(배포의 skill 정리): 일반 기본 제공 skill 은 /개조식 하나만 둔다 — /교정·/요약·/공문체·/쉬운말·/검토·/표로·/번역은 지웠다.
// 지난 대화 차례는 저장된 skill 이름 그대로 보이고, 늘 쓰는 skill·요청 지침(resolveSkills)에서는 없는 id 로 빠진다. 기관 서식 skill(/서식학습·/서식고치기·/매크로)은 아래 AGENCY_BUILTIN_SKILLS 그대로.
export const BUILTIN_SKILLS = Object.freeze([
  {
    id: 'b:bullets', command: '개조식', name: '개조식으로 바꾸기', mode: 'edit', tags: ['문체'],
    description: '서술형 문장을 보고서 개조식(…함·…임)으로 바꿉니다.',
    instructions: '- 서술형 문장을 개조식으로 바꾼다: 끝맺음은 명사형(…함·…임·…됨), 한 줄에 한 가지 내용.\n- 문서에 이미 쓰는 글머리(○·-·□ 등)와 들여쓰기 수준을 따른다(문서에 글머리가 없을 때만 새로 정한다).\n- 내용·수치는 그대로 두고 말투만 바꾼다.',
    starter: '{{대상}}을 개조식으로 바꿔 줘',
  },
].map((k) => Object.freeze({ ...k, scope: 'builtin', owner: null, archive: null, version: 1, uses: 0, createdAt: null, updatedAt: null })));
// [hwpx-cowork] 2026-12-03 기관 서식 skill(v3 실험 — server/agency-flag.js 가 켰을 때만 목록에 보인다). 꺼지면 기본 제공 목록은 기능 전 그대로
// [hwpx-cowork] 2026-12-03 학습 글·guide·저장된 쓰기 절차가 동일한 작성·완료 방법을 가리키게 한다.
export const AGENCY_FINISH_LINE = '긴 보고서는 연속 본문을 insert.paragraphs 한 배열에 절별로 모은다. 마지막 edit에 done을 함께 주고 completed를 확인한다. apply_failed가 있으면 해당 제안만 고친다. 쪽 수는 pages.all_applied가 있을 때 확인한다. 쓰기가 이미 끝났으면 finish로 요약을 등록한다.';
export const AGENCY_LAYOUT_LINE = '머리말·꼬리말·바탕쪽은 read(view=\'page\')에서 구역별 내용·첫 쪽 숨김을 확인하고 별도 설정으로 기록한다. 각주·글상자·캡션은 소유 본문 범위, 문단 번호는 역할 스타일, 새 쪽 시작은 본문 문단의 pageBreakBefore를 확인한다. 구역을 나눌 때는 반영된 첫 문단 주소를 사용한다.';
// [hwpx-cowork] 2026-12-13 서식을 배우는 관점과 목적(사용자 지시 — 'AI 가 문서를 바라보는 방향·관점을 먼저 제시한다'): 기본 제공 /서식학습 과
// skill 안내(read view='guide' id='skill:learn' — server/agency-skill.js)가 같은 글로 시작한다
export const AGENCY_VIEW_LINE = '관점: 한/글 문서는 위에서 아래로 이어진 한 장의 긴 종이다. 서식을 배우는 일은 ① 그 종이를 차례대로 큰 덩어리(0수준 영역 — 표지·차례·본문의 큰 묶음·참고·붙임 …)로 자르고 ② 영역마다 그 안의 글이 어떤 수준(1수준·2수준 … — 수준마다 글머리·앞 공백·글자 모양이 정해진 역할)과 개체(표·그림·상자)로 짜이는지 적는 일이다. 수준은 숫자로만 부른다(\'장·절\' 같은 이 문서의 말에 묶이지 않게). 이 틀이 서식이고 글은 그 틀에 담기는 내용이다 — 같은 내용도 서식에 따라 표 안에, 들여 쓴 줄에, 그림과 함께 놓인다.';
export const AGENCY_GOAL_LINE = '목적: 한 문서로도 같은 기관의 다른 주제에 쓸 수 있게 배운다. 대상 기관과 문서 종류를 먼저 확인하고, 다른 기관이나 다른 종류의 서식은 그 대상의 자료에서 새로 배운다. 예시에서 관찰한 모양·반복·문체와 양식에 명시된 작성 지침, 추정한 활용법을 구분한다. 한 번 나온 내용·순서·분량을 기관 규칙으로 단정하지 않는다. 빈 양식이면 보이는 서식과 빈 자리의 쓰임을 배우고, 드러나지 않는 구성·문체는 작성 시 보완할 수 있게 남긴다. 선택 사항인 frame.basis에는 kind(form 양식·example 작성 사례·mixed 혼합), observed(확인한 근거), suggested(새 문서에 응용할 제안)를 구분해 적을 수 있다. 자동으로 나눈 영역 이름에 예시의 주제·날짜가 남으면 다른 주제에서도 뜻이 통하는 역할 이름을 고려한다. 예시 원문과 개인정보는 싣지 않는다.';
export const AGENCY_ADAPT_LINE = '새 문서의 구성과 분량은 사용자의 목적·자료와 대상 기관의 명시된 지침을 기준으로 판단한다. 예시의 영역·순서·개수는 참고다. 필요한 장을 새로 만들거나 옮기고 합치고 생략해도 된다. 예시보다 자료가 많다면 핵심 주장과 근거, 사례, 한계 등 독자에게 필요한 내용을 충분히 전개한다. 서식 차이는 검토 자료이며 의도한 차이는 유지할 수 있다. 내용이나 문체가 드러나지 않는 양식이면 문서 종류·독자에 맞는 일반 지식으로 구성과 어조를 보완한다. 예컨대 표지만 있는 학위논문도 연구에 맞게 연구 문제·방법·결과 등을 전개할 수 있다. 기관 고유 규정이나 실제 수치·연구 결과는 근거 없이 만들지 않는다.';
export const AGENCY_REVIEW_LINE = "점검은 판단 자료다. 필요하면 read(view='check')와 read(view='pages')로 위치를 찾고 read(view='preview', id='flagged')나 id='changed'로 살핀다. 의도한 차이는 유지할 수 있다. 경고를 없애려고 내용을 줄이거나 서식을 일괄 변경할 필요는 없다.";
// [hwpx-cowork] 2026-12-20 '서식묶음'·'기관 서식' 두 말 모두 알아듣게: 판정은 넷(서식묶음·서식 묶음·기관 서식·기관서식) 가운데 하나만 있어도 참(빈칸을 걷고 견준다)
// [hwpx-cowork] 2026-12-21 사용자 지시 — 이름을 다시 '기관 서식'으로: 새로 만드는 skill 의 태그는 '기관 서식' 하나(이미 '서식묶음' 태그로 저장된 skill 도 판정은 참 — 고쳐 쓰지 않는다)
export const AGENCY_TAGS = Object.freeze(['기관 서식']);
const AGENCY_TAG_KEYS = new Set(['서식묶음', '기관서식']);
export const isAgencyTag = (t) => typeof t === 'string' && AGENCY_TAG_KEYS.has(t.replace(/\s+/g, ''));
export const hasAgencyTag = (tags) => Array.isArray(tags) && tags.some(isAgencyTag);
export const AGENCY_BUILTIN_SKILLS = Object.freeze([
  // [hwpx-cowork] 2026-12-03 기관 서식 skill 핵심판(server/agency-skill.js): 예시 문서를 배워 skill 로 저장하는 절차. 수치는 내지 않고 예시 문단 주소만 고른다
  {
    id: 'b:agency-learn', command: '서식학습', name: '기관 서식 skill 만들기', mode: 'edit', tags: ['기관 서식'],
    description: '지금 문서나 첨부 파일, 요청하신 기관의 공식 양식에서 구조·역할·모양·문체를 배워 내 skill로 저장합니다. 원본은 그대로 둡니다.',
    // [hwpx-cowork] 2026-12-13 다시 설계(사용자 지시 — '문서를 보는 관점을 먼저: 위에서 아래로 0수준 영역 → 영역 안 수준. 학습의 산출물에 예시를 그대로 다시 짓는 예시 답변이 들어야 한다'):
    // 관점 → 목적 → 서버가 만드는 것(예시 답변) → 두 걸음 → 고칠 것 넷(문서 틀·역할·개체·지침) → 회차 값 → 확인. 12-03~12-12 의 실측 줄(뼈대·빈 줄·그림·관례)은
    // 이 차례 안에 줄여 넣고, 자세한 인자 꼴은 read(view='guide', id='skill:learn') 에 둔다(server/agency-skill.js SAVE_LINES)
    instructions: [
      `- ${AGENCY_VIEW_LINE}`,
      `- ${AGENCY_GOAL_LINE}`,
      '- 사용자가 지정한 문서·첨부가 예시다. 찾아 달라고 하면 대상 기관과 문서 종류에 맞는 공식 HWP·HWPX를 찾아 save_result_file {url}로 받은 첨부를 쓴다(출처를 알리고 skill_draft.id와 skill_save.source에 같은 aid). 자료를 구하지 못하면 확인된 범위와 필요한 자료를 알려 준다. 이때 지금 열린 문서를 대신 학습하지 않는다. 문서를 고치지 않고 edit 의 skill_save 하나로 끝낸다. 값(크기·여백·선 굵기·색)은 쓰지 않는다 — 서버가 예시에서 읽는다. 서버는 저장할 때 영역마다 \'예시 답변\'도 만든다: 그대로 내고 모두 반영하면 예시의 그 영역이 위에서 아래로 다시 지어지는 edit ops(글 문단 = 역할 스타일의 insert, 빈 줄 = 그 크기의 빈 줄, 표·상자·그림·조판 부호가 든 문단 = 예시 XML 을 옮기고 안 글마다 fill 한 줄). 새 글에는 필요한 영역(frame)과 역할(styles)을 골라 쓸 수 있게 한다.',
      '- 두 걸음: ① read(view="skill_draft")(예시가 HWP·HWPX 첨부면 id=첨부 aid) — 서버가 예시에서 센 초안: 그대로 낼 수 있는 skill_save 인자와 후보마다의 근거(candidates — why·sample). ② 그 인자를 고쳐 edit 의 skill_save 하나로 낸다(고칠 것은 아래 넷 — 인자 꼴: read(view="guide", id="skill:learn")). 초안은 스타일 이름의 접두어·칸 자리 이름을 문서 이름·\'자리 n\'으로 붙였다 — skill 이름·칸 내용에 맞게 고친다. 초안에 없는 관찰은 read(view="text"|"outline"|"format"|"page"|"images"|"style_profile") 로 필요한 만큼만 본다.',
      '- 고칠 것 1 — 문서 틀 frame:{regions:[{from, name, note?, optional?, varies?, repeat?}]}: 초안의 영역(서버가 구역 시작·맨 위 제목 꼴·되풀이하는 머리 개체에서 자른 것)을 문서의 큰 흐름대로 합치거나 나눈다. from = 영역의 첫 본문 문단 주소이고 다음 영역의 from 앞까지가 그 영역이다(문서의 첫 문단부터, 차례대로). name 은 그 영역이 서식에서 맡는 자리(예: \'표지\'·\'차례\'·\'본문 1 개요\'·\'참고\'·\'붙임 서식\' — 예시 제목을 옮길 때 이 예시만의 주제 낱말은 뺀다), note 는 관찰한 배치와 활용 예를 한두 문장으로. 생략 가능한 영역은 optional, 주제에 따라 이름·수가 바뀌면 varies, 같은 틀을 반복할 수 있으면 repeat 로 표시한다. 표시는 활용 단서다.',
      '- 고칠 것 2 — 역할 styles: 꼴(글머리·앞 공백 수·글자 모양·들여쓰기)이 같아도 쓰임이 다르면 역할을 따로 둔다. 초안의 역할 이름을 쓰임이 드러나게 고치고(제목·1수준 항목·2수준 항목·주석·참고·표 머리·표 본문·캡션 …, 스타일 이름의 접두어는 skill 이름으로), candidates 의 in_skill:false 꼴 가운데 실제로 쓰인 것은 styles 에 더한다 — 역할이 없는 글 문단은 예시 답변에서 예시 문단을 통째로 옮기는 op 가 되어 쓰는 AI 가 새 문단으로 늘리기 어렵다. 같은 글머리라도 앞 공백 수·내어쓰기가 다르면 역할을 나누고(대표 문단은 흔한 꼴로), 예시마다 고유한 역할(날짜·서명·수신처·붙임 머리 등)도 역할로 둔다. 크기가 정해진 빈 줄은 크기마다 빈 줄 스타일(from = 그 크기의 빈 문단)로 두고, writing_roles 는 초안 것을 빼지 않는다(빈 줄의 수·크기와 새 쪽 시작이 여기서 남는다 — 역할 이름을 고치면 name 도 같게).',
      '- 고칠 것 3 — 표·상자·그림: 예시의 표·상자·그림은 예시 답변이 자리마다 예시에서 그대로 옮기므로 모두 적을 필요가 없다. 다른 자리·다른 수로 다시 쓸 것에만 이름을 붙인다: 고정 글·로고가 든 띠·제목 상자·표지처럼 되풀이하는 개체는 tables(표 꼴)가 아니라 skeletons(XML 뼈대)로 = skeletons:[{name, from, to?, use}](use = 언제 쓰고 무엇을 바꾸는지 — 표 꼴은 모양만 담고 글은 담지 않는다), 줄 수가 바뀌는 자료 표의 모양 = tables:[{name, from}], 늘 들어가는 로고·상징 그림 = images:[{name, from}](read(view="images") 로 보고 고른다 — 그 회차만의 사진은 고르지 않는다).',
      '- 고칠 것 4 — instructions(SKILL.md 본문 = 쓰는 법): ## 톤앤매너(문체·끝맺음, 수준별 쓰임새 예, 핵심어 굵게·괄호 덧말, 숫자·날짜 꼴 — 작성용 원문이 주어지면 원문을 그대로 옮기고 이 규칙은 원문에 없는 새 글에만 쓴다고 적는다) · ## 내용과 서식(영역마다 주제가 바뀌어도 남는 것과 바뀌는 것: 고정 문구, 새 문서의 것으로 한결같이 바꿀 기관·사업·연도 낱말, 근거가 있는 공통 규정) · ## 반드시 쓰는 문구(명시된 경우에만). 관찰 근거가 부족하면 그 범위를 밝히고, 일반 관례를 제안할 때는 추천임을 밝힌다. 예시 글(내용·이름·숫자)은 옮겨 적지 않는다 — 영역 차례·분량·넣는 op 는 서버가 문서 틀과 예시 답변으로 싣는다. 예시 답변의 글만으로 드러나지 않는 관례는 적는다: 자동 글머리가 있는 역할(그 역할은 글에 기호를 쓰지 않는다 — 글에 \'-\' 를 또 쓰면 \'- -\' 가 된다) · 블록(장·항목 묶음) 사이 빈 문단을 두는 자리 · 쪽 번호 감추기(어느 쪽).',
      '- 회차 값·개인정보: 회차마다 바뀌는 칸(제목·번호·날짜·담당자)은 slots:[{name, at}](날짜만 든 칸은 type:"date" — 표기까지 배운다, 누름틀은 style_profile.form_fields 의 #c 주소), 사람 이름·개인 연락처는 mask:["홍길동", …](전화·이메일 꼴은 서버가 가린다). 초안의 guide_phrases 는 양식에 글로 적힌 짧은 서식 지정(\'(16pt)\'·\'줄간격 170이상\')이다 — 서버가 그 지정만 든 문단을 역할·작성 관례 근거에서 뺐고(예시 사본에는 남는다) 저장하면 SKILL.md 의 ## 양식의 작성 안내 절에 적는다. 실제 내용이면 목록에서 빼고, 빠진 지정은 더한다.',
      '- 다른 회차 예시가 함께 붙었으면(HWP·HWPX 첨부) examples:[aid…] 로 예시 2~5 로 함께 저장하고(styles·skeletons·tables·images·slots 항목의 example 번호가 그 예시의 주소를 읽는다) read(view="style_profile", comparison_ids:[aid…]) 로 견주어 예시마다 다른 것은 그 서식을 쓸 조건으로 적는다.',
      '- prompts:[{label, text}] 2~4개 — 사람이 [예시 만들기]로 이 skill 을 시험할 요청(주제가 다른 문서로, 쪽 수·들어갈 표를 밝혀 — 실제 기관·사람·수치는 쓰지 않는다). 이름은 사용자가 준 것, 없으면 \'<기관> <문서 종류> 서식\'.',
      // [hwpx-cowork] 2026-12-15 사용자 지시 — '/서식학습은 새 skill 을 만드는 명령, 업데이트를 요청했어도 반드시 묻고 판을 올린다(아니면 skill 2개)'(서버도 server/agency-skill.js skillToChange 로 지킨다)
      '- /서식학습은 새 skill 을 만든다: skill_save 는 늘 새 skill 이다(내 skill 에 같은 이름이 있으면 서버가 「이름 (2)」로 만든다). 사용자가 기존 skill 을 고치거나 새 판으로 올려 달라고 했으면 저장하기 전에 ask 로 묻는다 — options 는 [\'기존 서식 「<그 skill 이름>」의 새 판으로 올림\', \'새 서식으로 따로 만듦\'] 그대로(서버는 사용자가 첫 보기를 고른 답만 판 올림으로 받는다) — 첫 보기를 고르면 skill_update {skill:<그 skill>}, 아니면 skill_save.',
      '- 저장 영수증을 읽는다: frame(영역 수·이름)과 notes(역할 스타일이 없는 글 문단·놓임 꼴이 갈린 역할·스타일 없는 작성 역할). 실제로 학습을 잘못한 부분이 있으면 skill_update 로 이번에 저장한 skill(영수증 skill.id)의 그 항목만 고친 뒤 끝낸다(영역 차례는 read(view="frame", id=<영수증 file.aid>) 로 볼 수 있다). 문장(문체)만 배우라는 지시면 styles·frame 없이 {op:"skill_save", name, instructions:<## 톤앤매너만>, sentences:[{role, at:[…]}]}, 매크로·단추를 만들라는 지시면 read(view="guide", id="skill:macro").',
      AGENCY_FINISH_LINE,
    ].join('\n'),
    starter: '이 문서를 예시로 기관 서식 skill 을 만들어 줘. 이름: ',
  },
  // [hwpx-cowork] 2026-12-03(사용자 지시 — '마음에 안 드는 부분은 처음부터 학습하지 말고 어떤 부분을 고칠지 프롬프트로 재학습'): 고쳐 배우기
  {
    id: 'b:agency-relearn', command: '서식고치기', name: '기관 서식 skill 고쳐 학습', mode: 'edit', tags: ['기관 서식'],
    description: '만든 기관 서식 skill 에서 마음에 안 드는 곳을 말로 적으면 그 부분만 고친 새 판을 저장합니다(처음부터 다시 배우지 않음 — 앞 판은 남음).',
    instructions: [
      '- 이미 만든 기관 서식 skill 을 고친다. 처음부터 다시 배우지 않는다 — 사람이 말한 곳만 고치고 나머지는 앞 판 그대로 둔다. 문서는 고치지 않고 edit 의 skill_update 하나로 끝낸다(꼴: read(view=\'guide\', id=\'skill:learn\')).',   // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 통째 안내(2만여 자) 대신 고치기가 든 장면 절
      '- 고칠 skill: 지시의 「이름」, 없으면 이 문서에 붙은 .skill 첨부 중 기관 서식 것(read(view=\'attachments\')). 그 지침은 read_skill_resource(resource:\'SKILL.md\'), 표 꼴·그림·역할 스타일·예시 요청은 resource:\'agency/manifest.json\'·\'agency/looks.json\' 에서 필요한 만큼만 읽는다.',
      // [hwpx-cowork] 2026-12-04 스타일을 주면 지금 문서 또는 source에서 전체 목록을 다시 배운다.
      '- 이 문서가 그 skill 로 만든 결과면 이 문서와 예시(resource:\'agency/example.hwpx\')를 견주어 사람이 말한 차이의 원인을 찾는다: 글 모양(역할 스타일)이 다름 → 유지할 역할을 포함한 styles 전체를 준다(원본 첨부의 source 또는 지금 열린 예시 문서) · 표·상자 모양이 다름 → 유지할 꼴까지 tables 전체를 준다(이름과 새 from, tables만 주면 저장된 예시) · 상자·표지 뼈대가 다름 → 유지할 뼈대까지 skeletons 전체 · 로고 → images · 차례·고정 문구·톤이 틀림 → 그 절만 append·remove · 시험 요청 → prompts.',
      '- 같은 예시의 스타일만 갱신하면 영역과 학습 메모가 유지된다. 영역 이름과 쓰임을 고칠 때는 기존 frame.spec과 새 요청을 대조하고 유지할 영역을 포함해 frame.regions를 준다. 자료가 바뀌면 새로 확인한 사실과 활용 제안을 구분한다. 이전 판은 비교에만 쓰고 새 문서에는 최신판을 적용한다.',
      '- 사람이 다른 회차 문서를 함께 붙였으면 examples:[aid…] 로 함께 배울 예시를 바꾼다(주지 않으면 앞 판 예시 그대로).',
      '- 문장 본보기를 더하거나 바꾸라면 sentences:[{role, at:[…]}] 전체를 준다(지금 문서에서 고르면 sentences_source:\'document\', 첨부면 그 aid · [] = 지움).',
      '- 수치(글자 크기·간격·여백·선)를 지어내지 않는다 — 값은 서버가 예시에서 읽는다.',
      // [hwpx-cowork] 2026-12-04 운영 실측 뒤 고쳐 배우기의 흔한 원인
      '- 흔한 원인: 고정 글·로고가 든 띠가 표 꼴로만 있어 글이 빠짐 → 그 범위를 skeletons 로 · 자동 글머리 역할에 기호가 겹침(\'- -\') → 역할 줄의 \'자동 글머리\' 표시를 확인하고 ## 역할과 스타일 에 \'글에 기호를 쓰지 않는다\' append · 문단 앞 빈칸·블록 사이 빈 문단·쪽 번호 감추기를 빠뜨림 → 그 절에 append · 원문을 고쳐 씀 → ## 톤앤매너 에 \'원문은 그대로 옮긴다\' append.',
      '- 끝낼 때 요약에 무엇을 바꿨는지(절·스타일·표 꼴·그림·예시 요청)와 새 판 번호를 한두 줄로. 결과 문서의 글은 고치지 않는다 — 사람이 [예시 만들기]로 다시 시험한다.',
    ].join('\n'),
    starter: '「skill 이름」 에서 고칠 점: ',
  },
  {
    id: 'b:agency-macro', command: '매크로', name: '기관서식 매크로 만들기', mode: 'edit', tags: ['기관 서식'],
    description: '예시의 제목 상자·표·장 머리를 XML 뼈대로, 표 모양을 표 꼴로 저장해 편집기 매크로 단추로 씁니다.',
    // [hwpx-cowork] 2026-12-04(사용자 지시 — 'XML 뼈대별로 매크로'): 매크로 = 뼈대(skeletons)·표 꼴(tables). 뼈대마다 단추가 저절로 생긴다
    // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — '매크로 절'을 가리키면서 통째 안내(id="skill")로 보내던 것 → 매크로 장면 절(id="skill:macro")
    instructions: '사용자가 지정한 예시와 선택 영역을 읽고 read(view="guide", id="skill:macro")(매크로 절)에 따라 매크로를 저장한다. 매크로 = XML 뼈대(skeletons — 범위를 그대로 넣는 단추, 뼈대마다 저절로 단추가 된다)와 표 꼴(tables — 있는 표에 입히는 단추). 기존 skill 에 더하면 skill_update.skeletons·tables(주지 않은 목록은 앞 판 그대로 — 더할 때는 앞 판 항목도 함께 준다), skill 없이 단추만이면 skill_save {name, macros_only:true, skeletons, tables}. 사용자가 셀 크기·안여백·선·배경 값을 말하면 그 값으로 꼴 JSON 을 적어 표를 고치거나(table_edit {op:"look", look:<꼴 JSON>}) 예시 표를 그 값으로 고친 뒤 tables 로 배운다. 예전 꼴 단추(빈 표·차례·표 한 줄 맞춤·그림 너비)는 skill_save.macros 또는 skill_update.macros 로 둔다. 지금 문서는 사용자가 고치라고 할 때만 바꾼다.',
    starter: '이 서식을 다시 쓸 수 있는 매크로를 만들어 줘. ',
  },
].map((k) => Object.freeze({ ...k, scope: 'builtin', owner: null, archive: null, version: 1, uses: 0, createdAt: null, updatedAt: null })));
/** 지금 보이는 기본 제공 skill — 기관 서식 skill 이 켜졌으면 /서식학습 까지 */
export const builtinSkills = () => (agencySkillOn() ? [...BUILTIN_SKILLS, ...AGENCY_BUILTIN_SKILLS] : BUILTIN_SKILLS);

const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const clipTo = (s, n) => [...s].slice(0, n).join('');

/** /명령 꼴 정리: 앞 '/'·공백을 걷고 소문자로. 빈 값이면 null */
export function normCommand(v) {
  const c = str(v).trim().replace(/^\/+/, '').replace(/\s+/g, '').toLowerCase();
  return c || null;
}

/**
 * skill 입력 정리·검사. partial = 고치기(준 칸만). 결과는 저장할 칸만 담은 새 객체
 * @returns {{ name?, command?, description?, instructions?, starter?, mode?, tags? }}
 */
export function cleanSkill(body, { partial = false, max = SKILL_LIMITS.instructions } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new SkillError('skill 내용이 필요합니다');
  const out = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
  if (!partial || has('name')) {
    const name = str(body.name).replace(/\s+/g, ' ').trim();
    if (!name) throw new SkillError('skill 이름이 필요합니다');
    if ([...name].length > SKILL_LIMITS.name) throw new SkillError(`skill 이름은 ${SKILL_LIMITS.name}자까지입니다`);
    out.name = name;
  }
  if (!partial || has('command')) {
    const c = normCommand(body.command);
    if (c && !COMMAND_RE.test(c)) throw new SkillError('명령은 한글·영문 소문자·숫자·_·- 로 20자까지입니다(띄어쓰기 없이)');
    out.command = c;
  }
  if (!partial || has('description')) {
    const d = str(body.description).trim();
    if ([...d].length > SKILL_LIMITS.description) throw new SkillError(`설명은 ${SKILL_LIMITS.description}자까지입니다`);
    out.description = d;
  }
  if (!partial || has('instructions')) {
    const t = str(body.instructions).replace(/\r\n/g, '\n').trim();
    if ([...t].length > max) throw new SkillError(`지침은 ${max}자까지입니다(지금 ${[...t].length}자)`);
    out.instructions = t;
  }
  if (!partial || has('starter')) {
    const t = str(body.starter).replace(/\r\n/g, '\n').trim();
    if ([...t].length > SKILL_LIMITS.starter) throw new SkillError(`시작 문장은 ${SKILL_LIMITS.starter}자까지입니다`);
    out.starter = t;
  }
  if (!partial || has('mode')) {
    const m = body.mode == null || body.mode === '' ? null : str(body.mode);
    if (m != null && !SKILL_MODES.includes(m)) throw new SkillError('기본 모드는 ask·edit·review 중 하나입니다');
    out.mode = m;
  }
  if (!partial || has('tags')) {
    const list = Array.isArray(body.tags) ? body.tags : str(body.tags).split(/[,，]/);
    const tags = [...new Set(list.map((t) => clipTo(str(t).trim().replace(/^#/, ''), SKILL_LIMITS.tag)).filter(Boolean))];
    if (tags.length > SKILL_LIMITS.tags) throw new SkillError(`태그는 ${SKILL_LIMITS.tags}개까지입니다`);
    out.tags = tags;
  }
  if (!partial && !out.instructions && !out.starter) throw new SkillError('지침이나 시작 문장 중 하나는 있어야 합니다');
  return out;
}

/** SKILL.md 앞머리(--- name: … description: … ---)와 본문 */
export function parseSkillMarkdown(text) {
  const src = str(text).replace(/^﻿/, '').replace(/\r\n/g, '\n');
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(src);
  const meta = {};
  let body = src;
  if (m) {
    body = m[2];
    for (const line of m[1].split('\n')) {
      const kv = /^([A-Za-z_-]+)\s*:\s*(.*)$/.exec(line);
      if (kv) meta[kv[1].toLowerCase()] = kv[2].trim().replace(/^["']|["']$/g, '');
    }
  }
  // 우리가 내보낸 꼴의 '## 시작 문장' 절은 starter 로 되돌린다
  let starter = '';
  const sm = /\n## 시작 문장\n+([\s\S]*?)(?=\n## |\s*$)/.exec(`\n${body}`);
  if (sm) { starter = sm[1].trim(); body = `\n${body}`.replace(sm[0], '').trim(); }
  const tags = meta.tags ? meta.tags.replace(/^\[|\]$/g, '').split(',').map((t) => t.trim()).filter(Boolean) : [];
  return {
    name: meta.name || '', description: meta.description || '', command: meta.command || null,
    mode: SKILL_MODES.includes(meta.mode) ? meta.mode : null, tags, instructions: body.trim(), starter,
  };
}

/** skill → SKILL.md 글(앞머리 + 지침 + 시작 문장 절) */
export function skillMarkdown(k) {
  const esc = (s) => str(s).replace(/\n/g, ' ');
  const head = ['---', `name: ${esc(k.name)}`, `description: ${esc(k.description)}`];
  if (k.command) head.push(`command: ${k.command}`);
  if (k.mode) head.push(`mode: ${k.mode}`);
  if (k.tags?.length) head.push(`tags: [${k.tags.map(esc).join(', ')}]`);
  head.push('---', '');
  return `${head.join('\n')}${str(k.instructions).trim()}\n${k.starter ? `\n## 시작 문장\n\n${k.starter.trim()}\n` : ''}`;
}

/**
 * 올린 파일에서 skill 내용 뽑기: .skill(zip — SKILL.md 하나) 또는 .md(SKILL.md 글 그대로)
 * @returns {{ fields, archive: Buffer|null, agency: boolean }} agency = 기관 서식 묶음(agency/manifest.json)
 */
export async function importSkillFile(name, bytes) {
  const lower = str(name).toLowerCase();
  if (!bytes || !bytes.length) throw new SkillError('빈 파일입니다');
  if (bytes.length > 16 * 1048576) throw new SkillError('skill 파일은 16MB까지 가져올 수 있습니다', 'TOO_LARGE', 413);
  let parsed; let archive = null; let agency = false;
  if (lower.endsWith('.md') || lower.endsWith('.txt')) {
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new SkillError('UTF-8 글 파일이 아닙니다'); }
    parsed = parseSkillMarkdown(text);
  } else {
    let main;
    try { const zip = await openSkillArchive(bytes); main = await zip.read('SKILL.md'); agency = zip.resources.some((r) => r.path === 'agency/manifest.json'); } catch (e) { throw new SkillError(e?.code === 'SKILL_RESOURCE' ? e.message : '.skill(zip) 파일을 열 수 없습니다'); }
    parsed = parseSkillMarkdown(main.text);
    archive = Buffer.from(bytes);
  }
  const base = str(name).replace(/\.(skill|zip|md|txt)$/i, '').replace(/^SKILL$/i, '').trim();
  const fields = {
    name: clipTo((parsed.name || base || '가져온 skill').trim(), SKILL_LIMITS.name),
    command: normCommand(parsed.command) && COMMAND_RE.test(normCommand(parsed.command)) ? normCommand(parsed.command) : null,
    description: clipTo(parsed.description, SKILL_LIMITS.description),
    instructions: clipTo(parsed.instructions, agency ? SKILL_LIMITS.agencyInstructions : SKILL_LIMITS.instructions),   // [hwpx-cowork] 2026-12-11 기관 서식 묶음은 서버 자료까지 든 SKILL.md
    starter: clipTo(parsed.starter, SKILL_LIMITS.starter),
    mode: parsed.mode, tags: parsed.tags.slice(0, SKILL_LIMITS.tags).map((t) => clipTo(t, SKILL_LIMITS.tag)),
  };
  if (!fields.instructions && !fields.starter) throw new SkillError('SKILL.md 에 지침 글이 없습니다');
  return { fields, archive, agency };
}

/** 내보낼 .skill(zip): 원본 묶음이 있으면 그 파일들 + 지금 SKILL.md, 없으면 SKILL.md 하나. 폴더 이름은 명령 또는 이름 */
export async function exportSkillArchive(k, archiveBytes = null) {
  const folder = (k.command || k.name || 'skill').replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40) || 'skill';
  const out = new JSZip();
  if (archiveBytes) {
    const src = await JSZip.loadAsync(archiveBytes);
    const files = Object.values(src.files).filter((f) => !f.dir);
    const main = files.find((f) => /(^|\/)SKILL\.md$/i.test(f.name));
    const root = main ? main.name.slice(0, main.name.lastIndexOf('/') + 1) : '';
    for (const f of files) {
      if (!f.name.startsWith(root) || f === main) continue;
      out.file(`${folder}/${f.name.slice(root.length)}`, await f.async('nodebuffer'));
    }
  }
  out.file(`${folder}/SKILL.md`, skillMarkdown(k));
  return out.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
