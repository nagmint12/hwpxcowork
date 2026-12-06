// 문서 대화의 skill(2026-11-29): 기본 제공 · 공용 · 내 skill. 저장·가져오기(.skill·SKILL.md)·내보내기의 꼴 규칙.
// skill 하나 = 이름 · /명령 · 설명 · 지침(AI 가 따를 글 — chat.instructions 에 들어간다) · 시작 문장(입력 칸에 채울 글) · 기본 모드 · 태그,
// 가져온 .skill 이면 원본 묶음(참조 자료 — 대화에 쓰면 그 문서의 첨부로 붙여 read_skill_resource 로 읽힌다).
import JSZip from 'jszip';
import { openSkillArchive } from './skill-archive.js';
import { agencySkillOn } from './agency-flag.js';

export const SKILL_MODES = Object.freeze(['ask', 'edit', 'review']);
export const SKILL_LIMITS = Object.freeze({ name: 40, command: 20, description: 300, instructions: 20000, starter: 2000, tags: 8, tag: 20 });
const COMMAND_RE = /^[0-9a-z가-힣_-]{1,20}$/u;

export class SkillError extends Error {
  constructor(message, code = 'INVALID_SKILL', status = 400) { super(message); this.code = code; this.status = status; }
}

/** 기본 제공 skill — 고칠 수 없다(복사해서 내 skill 로 고친다). id 는 'b:' 로 시작 */
export const BUILTIN_SKILLS = Object.freeze([
  {
    id: 'b:proofread', command: '교정', name: '맞춤법·띄어쓰기 교정', mode: 'edit', tags: ['교정'],
    description: '맞춤법·띄어쓰기·문장부호만 고칩니다. 내용과 문체는 그대로 둡니다.',
    instructions: '- 맞춤법·띄어쓰기·문장부호·오탈자만 고친다. 내용·순서·문체·용어 선택은 바꾸지 않는다.\n- 고칠 곳마다 바꿈 제안 하나로 낸다(문장 전체를 다시 쓰지 않는다).\n- 표기 기준은 국립국어원 한글 맞춤법·표준어 규정. 고유명사·법령 이름·인용문은 원문 그대로 둔다.\n- 답에는 고친 곳 수와 대표 예 두세 개만 적는다.',
    starter: '{{대상}}의 맞춤법과 띄어쓰기를 고쳐 줘',
  },
  {
    id: 'b:summary', command: '요약', name: '요약', mode: 'ask', tags: ['읽기'],
    description: '문서나 고른 글의 핵심을 개조식으로 요약해 답합니다. 문서는 고치지 않습니다.',
    instructions: '- 대상 글만 근거로 요약한다. 없는 내용·수치를 더하지 않는다.\n- 개조식 3~7줄, 줄마다 한 가지 핵심. 수치·기한·담당은 빠뜨리지 않는다.\n- 맨 끝에 한 줄로 "확인 필요:" 항목(근거가 약하거나 앞뒤가 다른 곳)을 적는다(없으면 생략).',
    starter: '{{대상}}을 핵심만 5줄로 요약해 줘',
  },
  {
    id: 'b:bullets', command: '개조식', name: '개조식으로 바꾸기', mode: 'edit', tags: ['문체'],
    description: '서술형 문장을 보고서 개조식(…함·…임)으로 바꿉니다.',
    instructions: '- 서술형 문장을 개조식으로 바꾼다: 끝맺음은 명사형(…함·…임·…됨), 한 줄에 한 가지 내용.\n- 문서에 이미 쓰는 글머리(○·-·□ 등)와 들여쓰기 수준을 따른다. 새 글머리 체계를 만들지 않는다.\n- 내용·수치는 그대로 두고 말투만 바꾼다.',
    starter: '{{대상}}을 개조식으로 바꿔 줘',
  },
  {
    id: 'b:official', command: '공문체', name: '공문서 문체로 다듬기', mode: 'edit', tags: ['문체'],
    description: '공문서·보고서에 맞게 문장을 간결하고 정확하게 다듬습니다.',
    instructions: '- 공문서 작성 원칙(정확·간결·쉬움)에 맞춰 다듬는다: 불필요한 수식어·중복 표현 삭제, 주어와 서술어 호응, 피동 남용 줄이기.\n- 문서 전체의 높임·끝맺음(…함/…합니다)을 지금 쓰는 쪽으로 통일한다.\n- 뜻이 바뀌는 고침은 하지 않는다. 바뀌는 곳마다 이유를 짧게 단다.',
    starter: '{{대상}}을 공문서 문체로 다듬어 줘',
  },
  {
    id: 'b:plain', command: '쉬운말', name: '쉬운 우리말로', mode: 'edit', tags: ['문체'],
    description: '어려운 한자어·외래어·행정 용어를 쉬운 말로 바꿉니다.',
    instructions: '- 어려운 한자어·외래어·행정 용어를 쉬운 우리말로 바꾼다(예: 제고 → 높임, 수립 → 세움, 니즈 → 요구).\n- 법령·제도 이름처럼 바꾸면 뜻이 달라지는 말은 그대로 두고, 처음 나올 때만 괄호로 풀이를 붙인다.\n- 바꾼 낱말 목록을 답에 적는다.',
    starter: '{{대상}}의 어려운 말을 쉬운 말로 바꿔 줘',
  },
  {
    id: 'b:review', command: '검토', name: '내용 검토 의견', mode: 'review', tags: ['검토'],
    description: '사실·수치·논리·일관성을 검토해 의견 메모로 남깁니다. 글은 고치지 않습니다.',
    instructions: '- 글을 고치지 않고 검토 의견을 메모로 그 자리에 남긴다.\n- 볼 것: 수치·날짜의 앞뒤 일치, 근거 없는 단정, 용어 불일치, 빠진 항목(목적·근거·일정·예산·담당), 논리 비약.\n- 의견마다 무엇이 문제인지와 고치는 방향을 한두 문장으로 쓴다. 사소한 표기 문제는 모아 한 메모로.\n- 답에는 중요한 것부터 의견 수와 핵심을 적는다.',
    starter: '{{대상}}을 검토하고 의견을 메모로 남겨 줘',
  },
  {
    id: 'b:table', command: '표로', name: '표로 정리', mode: 'edit', tags: ['구성'],
    description: '고른 내용을 표로 정리하는 새 표를 제안합니다.',
    instructions: '- 대상 글의 항목을 비교·정리하기 좋은 표로 만든다(첫 행은 머리 행). 원문 내용·수치만 쓴다.\n- 문서에 비슷한 표가 있으면 그 표의 꼴(열 구성·캡션 꼴)을 따른다.\n- 표는 대상 문단 바로 뒤에 넣고, 원문 문단은 지우지 않는다(지울지는 사용자가 정한다).',
    starter: '{{대상}}을 표로 정리해 줘',
  },
  {
    id: 'b:translate', command: '번역', name: '영어로 번역', mode: 'ask', tags: ['읽기'],
    description: '고른 글을 영어로 번역해 답합니다. 문서는 고치지 않습니다.',
    instructions: '- 대상 글을 자연스러운 업무용 영어로 번역해 답에 쓴다. 문서는 고치지 않는다.\n- 기관·제도 이름은 공식 영문 명칭이 확실할 때만 쓰고, 아니면 로마자 표기 뒤 괄호로 뜻을 단다.',
    starter: '{{대상}}을 영어로 번역해 줘',
  },
].map((k) => Object.freeze({ ...k, scope: 'builtin', owner: null, archive: null, version: 1, uses: 0, createdAt: null, updatedAt: null })));
// [hwpx-cowork] 2026-12-03 기관 서식 skill(v3 실험 — server/agency-flag.js 가 켰을 때만 목록에 보인다). 꺼지면 기본 제공 목록은 기능 전 그대로
// [hwpx-cowork] 2026-12-03 학습 글·guide·저장된 쓰기 절차가 동일한 작성·완료 방법을 가리키게 한다.
export const AGENCY_FINISH_LINE = '긴 보고서는 연속 본문을 insert.paragraphs 한 배열에 절별로 모은다. 마지막 edit에 done을 함께 주고 completed를 확인한다. apply_failed가 있으면 해당 제안만 고친다. 쪽 수는 pages.all_applied가 있을 때 확인한다. 쓰기가 이미 끝났으면 finish로 요약을 등록한다.';
export const AGENCY_LAYOUT_LINE = '머리말·꼬리말·바탕쪽은 read(view=\'page\')에서 구역별 내용·첫 쪽 숨김을 확인하고 별도 설정으로 기록한다. 각주·글상자·캡션은 소유 본문 범위, 문단 번호는 역할 스타일, 새 쪽 시작은 본문 문단의 pageBreakBefore를 확인한다. 구역을 나눌 때는 반영된 첫 문단 주소를 사용한다.';
export const AGENCY_BUILTIN_SKILLS = Object.freeze([
  // [hwpx-cowork] 2026-12-03 기관 서식 skill 핵심판(server/agency-skill.js): 예시 문서를 배워 skill 로 저장하는 절차. 수치는 내지 않고 예시 문단 주소만 고른다
  {
    id: 'b:agency-learn', command: '서식학습', name: '기관 서식 skill 만들기', mode: 'edit', tags: ['기관 서식'],
    description: '지금 문서를 예시로 이 기관의 서식(XML 뼈대·역할 스타일·표와 상자의 꼴·로고·톤앤매너)을 배워 내 skill 로 저장합니다. 문서는 고치지 않습니다.',
    instructions: [
      '- 이 문서는 예시다. 문서를 고치지 않고 edit 의 skill_save 하나로 끝낸다(꼴: read(view=\'guide\', id=\'skill\')). 수치(크기·여백·선 굵기·색)는 쓰지 않는다 — 서버가 예시에서 복사한다.',
      '- 매크로나 실행 단추를 요청하면 read(view="guide", id="skill")의 매크로 정의를 따라 macros에 담는다. 요청한 표·차례·그림과 선택 범위를 먼저 확인한다.',
      '- 먼저 read(view="style_profile")로 구역·개체 순서·실제 사용 서식·글머리와 날짜·문장 끝의 관찰값을 본다. HWP·HWPX 첨부는 id=첨부 aid, 특정 구역이나 본문 범위는 at="s0" 또는 "s0/p2..p20"처럼 지정한다. comparison_ids:[첨부 aid,…]의 예시별 최빈값과 근거를 대조하여 관례를 기록한다. 의미와 톤은 원문 문맥으로 확인한다.',
      '- 제목·본문·표 주석처럼 쓰임이 다른 문단의 관례는 writing_roles로 나눈다. 예를 들어 {name:"본문", samples:[{at:["s0/p2","s0/p5"]},{example:2,at:["s0/p3","s0/p7"]}]}처럼 같은 쓰임의 문단들을 예시별로 지정한다. 원문이 없는 새 글에는 묶음의 예시 자료에 적힌 역할과 관례를 쓴다.',
      '- style_profile의 nested_conventions에서 표 칸·캡션·글상자·각주 등의 관찰과 주소를 찾아, 실제로 같은 쓰임의 문단을 writing_roles의 근거로 고른다.',
      '- 날짜만 있는 양식 입력 자리는 slots에서 type:"date"를 주면 원래 표기까지 배운다. 문장 안의 날짜 표기는 같은 쓰임의 문단 두 개 이상을 writing_roles로 고른다.',
      '- 원래 누름틀이 있는 양식은 style_profile.form_fields의 쓰기 가능한 #c 주소를 slots의 at에 넣어 그 칸만 등록한다.',
      '- 볼 것(읽기 보기): ① 용지·여백·머리말/꼬리말/바탕쪽 — read(view=\'page\') ② 역할 문단의 글꼴·크기·글머리 — read(view=\'format\', at=문단) 와 view=\'styles\' ③ 표·상자의 모양 — view=\'tables\'·\'objects\' ④ 로고·상징 그림 — view=\'figures\' ⑤ 문체·고정 문구·끝 표시·날짜 꼴 — 본문 글.',
      '- skill = XML 뼈대 + 서식의 묘사 + 톤앤매너(2026-12-04 사용자 결정): 학습은 뼈대 중심이다(뼈대로 다루기 비효율적인 큰 범위는 쓸 때 예시 범위를 그대로 넣을 수도 있다). 값(크기·선·색·너비)은 쓰지 않는다 — 서버가 예시에서 뽑는다. AI 는 무엇을 뼈대로 둘지, 역할 이름과 예시 주소만 고른다.',
      '- 뼈대: 예시에서 그대로 다시 쓸 개체(표지 제목 상자·장 머리 띠·결론·참고 상자·로고 머리처럼 여러 겹 표·글상자·그림이 얽힌 것)는 skeletons:[{name:\'장 머리\', from:\'s0/p16\', to?, use:\'언제 쓰는지 — 어떤 자리에, 무엇을 바꿔\'}] 로 고른다. 뼈대에 서식을 남길지는 판단한다(본문 글 문단은 뼈대로 두지 않고 역할 스타일로). use 는 꼭 적는다. 서버가 반복해 넣으면 안 되는 조판 부호(새 번호로 시작 등)는 뼈대에서 빼고 \'뺀 조판 부호\'로 알린다 — 그 부호를 어디에 넣는지(예: 본문 1장 첫 문단에 새 번호로 시작)는 ## 쓰는 절차 에 적는다.',
      '- 역할(있는 것만): 제목·장 제목·절 제목·요약·1수준(□ 등)·2수준(○)·3수준(-)·주석(*)·참고(※)·상자 제목·상자 본문·표 머리·표 본문·캡션. 역할마다 대표 예시 문단 하나(글이 있는 문단 — 괄호 주석이 섞인 특이한 문단 말고 흔한 꼴)를 골라 styles:[{name:\'<기관 이름> 1수준\', from:\'s0/p5\'}]. 서버가 같은 글머리 문단을 모두 모아 바탕 모양을 고르고, 핵심어만 굵게 쓴 역할은 \'핵심어 굵게\'로 적는다. 표·상자 안 글의 역할은 칸 문단 주소(s0/p13/n0 꼴).',
      '- 표·상자(뼈대로 두지 않은 것): 서식에 쓰는 표마다(같은 모양은 하나) tables:[{name:\'예산 표\', from:\'s0/p231\'}] — 자료 표(줄 수가 바뀜: 머리행·본문·합계 줄)는 grid, 장 머리 띠·표지 제목 상자·절 요약 상자·참고 상자·결론 상자처럼 모양이 정해진 장식 표는 fixed(생략하면 서버가 고른다). 머리행이 둘 이상이면 header_rows. 서버가 칸 너비·선·배경(그러데이션)·높이·칸 글 모양을 꼴로 뽑는다.',
      // [hwpx-cowork] 2026-12-04 운영 실측(문체부·교육부·동대문 작성본 — artifacts/agency-skill-macro-20261203/private/compare-20261204): 학습이 놓친 것
      '- 고정 글(기관명·\'보도자료\' 같은 문서 종류)이나 로고가 든 띠·상자는 tables(표 꼴)가 아니라 skeletons(XML 뼈대)로 저장한다 — 꼴은 모양만 담고 글은 담지 않아, 꼴로만 두면 고정 글이 쓰는 쪽에 전달되지 않는다.',
      '- 예시의 관례도 SKILL.md 에 적는다: 문단 앞 공백 들여쓰기(예: 본문 문단 앞 빈칸 두 칸)·블록(장·항목 묶음) 사이 빈 문단·자동 글머리가 있는 역할(그 역할은 글에 기호를 쓰지 않는다 — 글에 \'-\' 를 또 쓰면 \'- -\' 가 된다)·쪽 번호 감추기(어느 쪽).',
      '- 예시마다 고유한 역할(날짜·서명·수신처·붙임 머리 등)도 역할 스타일로 저장한다. 예시 2에만 있는 역할은 styles에 example:2와 그 예시 문단 주소를 지정한다.',
      // [hwpx-cowork] 2026-12-04 그림 학습(사용자 지시 — 길이가 다른 예시에서도 끝 로고를 정확히): 글 보기로는 그림이 무엇인지 안 보여 고정 로고까지 '회차 그림'으로 뺐다(round5 문체부·교육부)
      '- 그림: 먼저 read(view=\'images\')(예시 1 — 첨부한 다른 예시와 모양·크기로 대조한 목록 + 번호 붙은 그림 모음)를 본다. 모든 예시에 같은 모양으로 든 그림(기관 로고·상징·띠)은 고정 그림이다 — 예시마다 문서 길이가 달라 자리 번호가 달라도 같은 그림이다. 고정 그림이 든 표(머리 띠·끝 로고 띠 — 한 문단에 표가 둘이면 \'s0/p25#t1\' 처럼 그 표)는 tables(고정 꼴 — 칸 그림째 저장) 또는 skeletons 로, 표 밖 고정 그림은 images:[{name:\'로고\', from:\'s0/p14\'}] 로 저장하고, ## 서식 구성 에 그 자리(예: 본문 끝 담당 부서 표 뒤 — 쪽 수와 무관)를 적는다. 한 예시에만 든 사진·배너는 그 회차의 것이라 고르지 않는다(그림 모음에서 보고 정한다).',
      '- 용지·여백·쪽 번호 수치는 지침에 옮겨 적지 않는다 — 서버가 \'예시 자료\' 절에 그 op 를 적는다.',
      '- instructions(SKILL.md 본문)는 톤앤매너와 쓰는 법이다 — 예시 글(내용·이름·숫자)을 옮겨 적지 않는다. 절: ## 톤앤매너(문체·끝맺음 — 예: 명사형 \'~ 추진\', 글머리 단계마다 무엇을 쓰는지, 핵심어 굵게, 한 줄 길이, 숫자·날짜 꼴) · ## 역할과 스타일(역할 ↔ 스타일 이름 ↔ 글머리 기호) · ## 뼈대와 표(어떤 내용을 어떤 뼈대·꼴로 — skeletons·tables 의 이름, 뼈대의 어느 글을 무엇으로 바꾸는지) · ## 반드시 쓰는 문구 · ## 문서 뼈대(장 차례·장마다 대략 분량·어떤 장이 새 쪽에서 시작하는지·이어 쓰는 장) · ## 쓰는 절차.',
      '- ## 쓰는 절차 에 넣을 틀: 1) 첫 edit 한 호출에 {op:\'styles\', import:{attachment_id:<이 skill 첨부>, resource:\'agency/example.hwpx\'}, apply_now:true} + \'예시 자료\' 절의 paper·page_number op 그대로 2) 다음 호출부터 문서 차례대로 같은 after 로: 뼈대 = skeleton {attachment_id, name, fill:[{find, with}], edits?} · 상자 = table {rows, header_rows, look:{attachment_id, name}} · 로고 = figure {attachment_id, image} · 글 = insert {paragraphs:[{text 또는 runs, style}]}(핵심어 굵게 역할은 runs) · 자료 표 = table {rows, header_rows, look, merges?, unit?, notes?} 3) 뼈대에서 뺀 조판 부호 중 필요한 것은 code op 로(예: 본문 1장 첫 문단에 새 번호로 시작) 4) 차례가 있으면 마지막에 toc {create_if_missing, after, collect_styles:[장 제목 스타일, {style:절 제목 스타일, level:2}]} 5) 반드시 쓰는 문구 확인.',
      AGENCY_LAYOUT_LINE,
      AGENCY_FINISH_LINE,
      // [hwpx-cowork] 2026-12-04 쓰는 원칙(빌려쓰기·원문 보존 — 서버가 SKILL.md '예시 자료' 절에도 적는다). 톤 규칙이 원문을 고쳐 쓰게 하지 않게
      '- ## 톤앤매너 에는 그 규칙을 원문에 없는 새 글에만 쓴다고 적는다 — 작성용 원문(평문)을 주면 문장·순서·구두점을 그대로 옮긴다(오타도 고치지 않는다). 글자·문단 모양은 역할 스타일 이름으로만(insert 에 format 을 덧붙이지 않는다).',
      '- 이름은 사용자가 준 것, 없으면 \'<기관> 서식\'.',
      // [hwpx-cowork] 2026-12-06 문장 본보기(사용자 지시 — 실제 문장 저장 옵션, 문장만 배우기)
      '- 문장 본보기(선택): 역할마다 흔한 꼴의 예시 문단 1~4개를 sentences:[{role, at:[…]}] 로 고르면 서버가 가린 예시에서 그 문장을 저장한다(쓸 때 문서 설정으로 켜고 끈다). 사람이 \'문장(문체)만 배우라\'고 하면 styles·skeletons·tables·images·slots 없이 {op:\'skill_save\', name, instructions:<## 톤앤매너만>, sentences} 로 끝낸다.',
      '- 예시 속 사람 이름·개인 연락처는 mask:[\'홍길동\', …] 에 모두 적는다(전화·이메일 꼴은 서버가 알아서 가린다) — 개인정보가 서버의 skill 묶음(확인용 예시 사본)에 남지 않게. 회차마다 바뀌는 칸(제목·날짜·담당자)은 slots:[{name, at}] 로 고르면 예시 사본에서 {{이름}} 으로 지운다.',
      '- ## 반드시 쓰는 문구 에 넣을 줄: 「새 자료에 없는 회차 값(담당자·연락처 등)은 ○○○·000-0000-0000 같은 자리 표시로 채운다 — 칸을 비우지 않는다」.',
      '- 이 요청에 HWP·HWPX 첨부가 함께 붙었으면 read(view="style_profile", id=aid)로 견준다. skill_save의 examples:[그 aid…] 순서대로 예시 2–5이며 styles·tables·images·skeletons에 example:번호를 쓰면 해당 예시의 주소를 사용한다. 예시별 차이는 각 서식을 쓸 조건으로 기록한다.',
      '- prompts:[{label, text}] 2~4개 — 사람이 이 skill 을 [예시 만들기]로 시험할 예시 요청. 쪽 수와 쓰는 표 꼴을 밝힌다(예: 1쪽 요약형 · 3쪽 표 포함 · 5쪽 붙임까지). 실제 기관·사람·수치는 쓰지 않는다.',
    ].join('\n'),
    starter: '이 문서를 예시로 기관 서식 skill 을 만들어 줘. 이름: ',
  },
  // [hwpx-cowork] 2026-12-03(사용자 지시 — '마음에 안 드는 부분은 처음부터 학습하지 말고 어떤 부분을 고칠지 프롬프트로 재학습'): 고쳐 배우기
  {
    id: 'b:agency-relearn', command: '서식고치기', name: '기관 서식 skill 고쳐 학습', mode: 'edit', tags: ['기관 서식'],
    description: '만든 기관 서식 skill 에서 마음에 안 드는 곳을 말로 적으면 그 부분만 고친 새 판을 저장합니다(처음부터 다시 배우지 않음 — 앞 판은 남음).',
    instructions: [
      '- 이미 만든 기관 서식 skill 을 고친다. 처음부터 다시 배우지 않는다 — 사람이 말한 곳만 고치고 나머지는 앞 판 그대로 둔다. 문서는 고치지 않고 edit 의 skill_update 하나로 끝낸다(꼴: read(view=\'guide\', id=\'skill\')).',
      '- 고칠 skill: 지시의 「이름」, 없으면 이 문서에 붙은 .skill 첨부 중 기관 서식 것(read(view=\'attachments\')). 그 지침은 read_skill_resource(resource:\'SKILL.md\'), 표 꼴·그림·역할 스타일·예시 요청은 resource:\'agency/manifest.json\'·\'agency/looks.json\' 에서 필요한 만큼만 읽는다.',
      // [hwpx-cowork] 2026-12-04 스타일을 주면 지금 문서 또는 source에서 전체 목록을 다시 배운다.
      '- 이 문서가 그 skill 로 만든 결과면 이 문서와 예시(resource:\'agency/example.hwpx\')를 견주어 사람이 말한 차이의 원인을 찾는다: 글 모양(역할 스타일)이 다름 → 유지할 역할을 포함한 styles 전체를 준다(원본 첨부의 source 또는 지금 열린 예시 문서) · 표·상자 모양이 다름 → 유지할 꼴까지 tables 전체를 준다(이름과 새 from, tables만 주면 저장된 예시) · 상자·표지 뼈대가 다름 → 유지할 뼈대까지 skeletons 전체 · 로고 → images · 차례·고정 문구·톤이 틀림 → 그 절만 append·remove · 시험 요청 → prompts.',
      '- 예전 판이 \'구성 요소(예시 범위를 끼워 넣기)\'로 배운 skill 이면 그 절을 remove 하고 skeletons(개체 뼈대 — use 를 적어)·tables·images 로 다시 배운다(2026-12-04 사용자 결정 — 학습은 뼈대 중심).',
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
    instructions: '사용자가 지정한 예시와 선택 영역을 읽고 read(view="guide", id="skill")의 매크로 절에 따라 매크로를 저장한다. 매크로 = XML 뼈대(skeletons — 범위를 그대로 넣는 단추, 뼈대마다 저절로 단추가 된다)와 표 꼴(tables — 있는 표에 입히는 단추). 기존 skill 에 더하면 skill_update.skeletons·tables(주지 않은 목록은 앞 판 그대로 — 더할 때는 앞 판 항목도 함께 준다), skill 없이 단추만이면 skill_save {name, macros_only:true, skeletons, tables}. 사용자가 셀 크기·안여백·선·배경 값을 말하면 그 값으로 꼴 JSON 을 적어 표를 고치거나(table_edit {op:"look", look:<꼴 JSON>}) 예시 표를 그 값으로 고친 뒤 tables 로 배운다. 예전 꼴 단추(빈 표·차례·표 한 줄 맞춤·그림 너비)는 skill_save.macros 또는 skill_update.macros 로 둔다. 지금 문서는 사용자가 고치라고 할 때만 바꾼다.',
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
export function cleanSkill(body, { partial = false } = {}) {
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
    if ([...t].length > SKILL_LIMITS.instructions) throw new SkillError(`지침은 ${SKILL_LIMITS.instructions}자까지입니다`);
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
 * @returns {{ fields, archive: Buffer|null }}
 */
export async function importSkillFile(name, bytes) {
  const lower = str(name).toLowerCase();
  if (!bytes || !bytes.length) throw new SkillError('빈 파일입니다');
  if (bytes.length > 16 * 1048576) throw new SkillError('skill 파일은 16MB까지 가져올 수 있습니다', 'TOO_LARGE', 413);
  let parsed; let archive = null;
  if (lower.endsWith('.md') || lower.endsWith('.txt')) {
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new SkillError('UTF-8 글 파일이 아닙니다'); }
    parsed = parseSkillMarkdown(text);
  } else {
    let main;
    try { const zip = await openSkillArchive(bytes); main = await zip.read('SKILL.md'); } catch (e) { throw new SkillError(e?.code === 'SKILL_RESOURCE' ? e.message : '.skill(zip) 파일을 열 수 없습니다'); }
    parsed = parseSkillMarkdown(main.text);
    archive = Buffer.from(bytes);
  }
  const base = str(name).replace(/\.(skill|zip|md|txt)$/i, '').replace(/^SKILL$/i, '').trim();
  const fields = {
    name: clipTo((parsed.name || base || '가져온 skill').trim(), SKILL_LIMITS.name),
    command: normCommand(parsed.command) && COMMAND_RE.test(normCommand(parsed.command)) ? normCommand(parsed.command) : null,
    description: clipTo(parsed.description, SKILL_LIMITS.description),
    instructions: clipTo(parsed.instructions, SKILL_LIMITS.instructions),
    starter: clipTo(parsed.starter, SKILL_LIMITS.starter),
    mode: parsed.mode, tags: parsed.tags.slice(0, SKILL_LIMITS.tags).map((t) => clipTo(t, SKILL_LIMITS.tag)),
  };
  if (!fields.instructions && !fields.starter) throw new SkillError('SKILL.md 에 지침 글이 없습니다');
  return { fields, archive };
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
