// [hwpx-cowork] 2026-12-19 없앤 writing 칸의 안내 — 12-18 까지 저장한 기관 서식 skill 의 SKILL.md(지침)에는 그때 서버가 적은 문장이 그대로 남아 있다
// (2차 작성 평가: 30개 skill 모두에 'insert 문단의 writing:{attachment_id…}'·'writing.dates'·'역할 문단에 writing:{role} 을 주면' 이 남음 — 쓰는 AI 가 없는 칸을 따를 수 있다).
// 저장된 skill 은 서버가 고쳐 쓰지 않는다(사용자 결정 — 다시 배울 때만 바뀐다) — 대신 AI 에게 보여 줄 때(요청 지침·read_skill_resource 의 SKILL.md) 그 문장만
// 지금 서버가 적는 문장으로 바꾼다. 서버가 적던 글과 글자까지 같은 문장만 바꾼다(사람·AI 가 쓴 지침은 건드리지 않는다). 지금 문장은 server/agency-skill.js autoSection·
// server/agency-writing.js blankSizeLine 과 같게 둔다.
const RETIRED = [
  // server/agency-skill.js autoSection '역할별 작성 관례' 머리(12-18 판)
  ['새 글의 앞 공백·끝 문장부호는 insert 문단의 writing:{attachment_id:<이 skill 첨부>, role, example?, fields?}, 새 표 주석의 끝 문장부호는 table의 notes_writing:{attachment_id, role, example?}으로 적용한다. 명시한 날짜에 writing.dates:[{find:"{{날짜}}",date:"2028-02-29"}]를 쓸 수 있다. 글머리와 끝맺음은 새 글을 쓸 때 문맥과 함께 참고한다.',
    '앞 공백·끝 문장부호·날짜 표기·글머리·끝맺음은 새 글을 쓸 때 이 관찰대로 글에 쓴다.'],
  ['의 새 쪽·앞뒤 빈 문단·번호 꼴·글자 벌림도 같은 writing 이 근거가 일치할 때 맞춘다(이 문서에 지정한 skill 이면 attachment_id 생략 가능).',
    '의 새 쪽·앞뒤 빈 문단은 그 역할 스타일로 넣은 문단에 서버가 근거가 일치할 때 맞추고, 번호 꼴·글자 벌림은 이 꼴대로 글에 쓴다.'],
  ['writing 은 그 자리에 쪽 나눔을 넣는다(빈 문단을 채우지 않는다).',
    '그 역할 스타일로 넣은 문단에는 서버가 쪽 나눔을 넣는다(빈 문단을 채우지 않는다).'],
  // server/agency-writing.js blankSizeLine '넣는 길'(12-18 판)
  ["{text:'', style:<그 크기의 빈 줄 스타일>} 또는 {text:'', format:{char:{sizePt:n}}} 로 직접 넣어도 되고, 역할 문단에 writing:{role} 을 주면 서버가 모자란 수만큼 그 크기로 더한다 — 어느 길이든 결과는 같다.",
    "역할 스타일로 넣은 문단 앞뒤는 서버가 모자란 수만큼 그 크기로 더한다. 직접 넣을 때는 {text:'', style:<그 크기의 빈 줄 스타일>} 또는 {text:'', format:{char:{sizePt:n}}}."],
];

/** 지침 글 → 없앤 writing 칸 안내를 지금 문장으로 바꾼 글(해당 문장이 없으면 같은 글 그대로) */
export function retireWritingText(text) {
  if (typeof text !== 'string' || !text.includes('writing')) return text;
  let out = text;
  for (const [old, now] of RETIRED) if (out.includes(old)) out = out.split(old).join(now);
  return out;
}
