// [hwpx-cowork] 2026-12-10 학습 초안 보기 read(view='skill_draft', id?=<HWP·HWPX 첨부 aid>) — 계획 docs/FORMAT_WORK_PLAN_2026-12-09.md §5.4-2.
// 서버가 예시에서 센 것으로 그대로 낼 수 있는 skill_save 인자를 만든다(engine/agency/draft.js). /서식학습은 두 걸음: 초안 읽기 → 이름·use·뺄 것·톤앤매너를 고쳐 skill_save.
// 기관 서식 스위치가 켜졌을 때만 부른다(server/mcp2/service.js readView — 꺼지면 이 보기는 없다).
// 주소는 skill_save 가 읽는 사본(server/agency-skill.js exampleDoc — 변경 추적 수락·메모 지움)에서 센다: 추적 삭제 문단·메모가 있어도 같은 문단을 가리킨다.
import { skillDraft } from '../engine/agency/draft.js';
import { frameDraft } from '../engine/agency/frame.js';   // [hwpx-cowork] 2026-12-13 문서 틀 후보(0수준 영역)
import { exampleDoc, maskText } from './agency-skill.js';
import { ServiceError } from './service-error.js';

// 남은 틀 글 판정(서식 점검 §5.3 — engine/agency/leftover.js 의 findLeftovers([{ref,text}], {known, limit}) → [{ref, kind, match, index, why}]).
// 그 모듈이 없는 판(서식 점검 반영 전)에서는 null — 초안의 칸 자리는 누름틀만, 안내 문구 후보는 비어 있다.
// 모듈이 없다는 오류만 기억하고, 그 밖의 오류(모듈 안 오류)는 기록하고 다음 호출에 다시 읽는다.
let leftover;
export async function leftoverFinder(load = () => import('../engine/agency/leftover.js')) {
  if (leftover === undefined) {
    try { leftover = await load(); } catch (error) {
      if (error?.code === 'ERR_MODULE_NOT_FOUND' && /leftover\.js/.test(String(error.message))) leftover = null;
      else { console.warn('[agency-draft] 남은 틀 글 판정 모듈을 읽지 못했습니다:', error?.message || error); return null; }
    }
  }
  return typeof leftover?.findLeftovers === 'function' ? leftover.findLeftovers : null;
}
/** 시험용 — 기억을 비운다 */
export function resetLeftoverFinder() { leftover = undefined; }

// [hwpx-cowork] 2026-12-11 긴 예시(30쪽 공고문 실측)의 장별 내용 지도 — 다른 주제로 같은 구성을 쓰는 데 쓴다
// [hwpx-cowork] 2026-12-21 S4 — peers 를 적는 갈래에 '줄 간격·여백만 다른 꼴 여럿을 묶은 역할'을 더함(engine/agency/draft.js autoCovers — 학습의 자동 표본이 덮지 못하는 문단)
export const DRAFT_NEXT = "skill_save 는 그대로 낼 수 있는 인자다 — 고쳐서 edit {op:'skill_save', …} 하나로 낸다. ① frame.regions(문서 틀 — 서버가 구역 시작·맨 위 제목 꼴·되풀이하는 머리 개체에서 자른 0수준 영역): 문서의 큰 흐름대로 합치거나 나누고(from = 영역의 첫 본문 문단, 문서의 첫 문단부터 차례대로), name 을 그 영역이 서식에서 맡는 자리로 고치고(초안은 첫 글을 붙였다 — 이 예시만의 주제 낱말은 뺀다), 주제에 따라 이름·수가 바뀌는 영역은 varies:true, 내용이 없으면 빠지는 영역은 optional:true, 되풀이해 쓸 수 있으면 repeat:true, 관찰한 배치와 활용 예는 note 에 적는다. 빈 양식에서 알 수 없는 구성·문체는 작성할 때 문서 종류에 맞게 보완하도록 둔다. 한 예시의 내용·분량을 의무로 만들지 않는다. 관찰하지 못한 장이나 어조도 대상 독자와 자료에 맞게 넓혀 쓸 수 있다. 필요하면 frame.basis에 kind(form·example·mixed), observed(관찰한 근거), suggested(일반 지식에 따른 활용 제안)를 나눠 적는다. ② 이름(name)과 역할: candidates 의 근거(why·sample)로 역할 이름을 쓰임이 드러나게 고치고(스타일 이름의 접두어와 칸 자리 이름(slots.name)은 초안이 문서 이름·'자리 n'으로 붙인 것이라 skill 이름·칸 내용에 맞게 고친다), in_skill:false 꼴 가운데 실제로 쓰인 것은 styles 에 더한다(역할이 없는 글 문단은 예시 답변에서 예시 문단을 통째로 옮기는 op 가 된다). 꼴이 같아도 역할이 다르면 스타일을 따로 둔다(차례는 스타일로 모은다) — 초안이 같은 꼴에서 가른 역할(제목·장 제목·주석 등)과 줄 간격·여백만 다른 꼴 여럿을 묶은 역할은 peers 에 그 역할의 문단을 적어 두었으니 역할이 다른 문단이 섞였으면 옮겨 적는다. writing_roles 는 빼지 않는다 — 빈 줄의 수·크기와 새 쪽 시작(빈 문단을 채워 쪽을 넘긴 자리도 새 쪽 시작으로)이 여기서 skill 에 남는다(역할 이름을 고치면 writing_roles 의 name 도 같게). ③ 뼈대 use·뺄 항목을 예시에 맞게 고치고 빠진 표 꼴·그림·칸 자리는 더한다. ④ instructions 에는 관찰한 문체·표현 방식과 다른 주제에 응용할 방법을 구분해 적는다. 예시 문장은 옮기지 않는다. skill_save 가 null 이면 역할을 찾지 못한 예시다. 서버는 저장할 때 영역마다 예시 답변(그대로 내면 예시가 다시 지어지는 edit ops)을 만들어 묶음에 담는다.";

export async function readSkillDraft(service, docId, { item }, user) {
  const meta = service._metaView(docId);
  if (!meta || !service.library.canReadDoc(user, meta)) throw new ServiceError('NO_DOC', '문서가 없거나 읽을 권한이 없습니다', 404);
  const findLeftovers = await leftoverFinder();
  const { doc, label } = await exampleDoc(service, docId, item || null);
  const title = maskText(item ? label : (meta.title || meta.fileName || ''));
  const out = service._engine(() => skillDraft(doc, { label: title, source: item || null, findLeftovers }));
  // [hwpx-cowork] 2026-12-13 문서 틀 후보 — 서버가 고른 0수준 영역(역할 스타일은 아직 없다: 자를 곳·첫 글·개수만). 초안 인자에 그대로 실어 AI 가 고쳐 낸다
  try {
    const fd = service._engine(() => frameDraft(doc));
    if (fd.regions.length) {
      out.candidates = { ...out.candidates, frame: fd.regions.map((r) => ({ from: r.from, to: r.to, name: maskText(r.name), why: r.why, items: r.items, ...(r.diagrams ? { diagrams: r.diagrams } : {}) })) };
      if (out.skill_save) out.skill_save = { ...out.skill_save, frame: { regions: fd.regions.map((r) => ({ from: r.from, name: maskText(r.name).replace(/[{}<>]/gu, '').slice(0, 40) || '영역' })) } };
    }
  } catch (e) { (out.notes ||= []).push(`문서 틀 후보를 만들지 못했습니다(${String(e?.message || e).slice(0, 120)}) — frame 없이 저장하면 서버가 저장할 때 영역을 나눈다`); }
  const source = item ? { attachment_id: item, format: /\.hwp$/i.test(label) ? 'hwp' : 'hwpx' } : { format: 'hwpx' };
  return { text: JSON.stringify({ source, ...out, next: DRAFT_NEXT }) };
}
