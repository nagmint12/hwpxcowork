import { objectConventions, objectMajority, conventionLine, placeText, MAJORITY_MIN } from '../engine/object-conventions.js';   // [hwpx-cowork] 2026-12-10 §39.2
// 문서의 서식 안내 글(read view='guide' — server/service.js formatGuide). 2026-12-09 지침 구조(docs/MCP_REDESIGN_2026-11-16.md §35).
// 서식의 관례(빈 줄·쪽 나눔·캡션 자리·번호 꼴·숫자 표기 …)는 서식마다 다르다 — 표준서식의 관례는 표준서식 문서에만 주고,
// 지정된 서식이 없는 문서(다른 기관 양식·개인 보고서·논문·영문 문서)에는 '그 문서를 본뜨는 법'만 준다. 이 글에는 특정 서식의 값을 적지 않는다.

/** 지정된 서식이 없는 문서: 문서에 이미 있는 스타일·관례가 기준. agency = 기관 서식 skill 이 켜진 서버(style_profile 보기·첨부 스타일 들여오기가 있다) */
export function documentFormatGuide({ agency = false, doc = null } = {}) {
  const counted = doc ? countedObjectLines(doc) : [];
  return [
    '# 이 문서의 서식 안내 — 지정된 서식 없음(문서 자체가 기준)',
    '',
    '이 문서는 표준서식 문서가 아니고 따로 지정된 서식도 없다. 서식의 기준은 이 문서에 이미 있는 스타일과 관례다 — 새 글은 같은 역할의 기존 글을 본뜬다.',
    '지시가 다른 서식(다른 기관의 양식·학위논문·학술지 투고 양식·영문 원고 등)을 정하면 지시와 함께 준 서식 자료(첨부)를 따른다.',
    '',
    "- 문단: 같은 역할(제목·장·절·본문·항목·주석)의 기존 문단과 같은 스타일로 쓴다 — 스타일 이름과 쓰임 수는 read(view='styles'), 한 문단의 모양은 read(view='format', at). 새 문단은 insert 의 paragraphs[].style 에 그 이름을 준다.",
    "- 세로 간격: 제목·표·그림 앞뒤의 빈 줄 수와 새 쪽에서 시작하는 자리를 본문에서 보고 같은 수로 둔다 — 빈 줄은 insert 의 text:''(빈 줄의 글자 크기로 간격을 맞춘 문서면 그 빈 줄과 같은 style·format 으로), 새 쪽은 format:{paragraph:{pageBreakBefore:true}}.",
    "- 번호·글머리: 장·절 번호의 꼴과 띄어쓰기('제 1 장'·'1.1'·'Ⅰ.' 등), 글머리 기호가 글에 든 글자인지 스타일의 자동 글머리인지를 기존 문단에서 확인해 같게 쓴다(자동 글머리 스타일이면 글에는 기호 없이 내용만).",
    "- 표·그림: 같은 꼴의 기존 표는 table 의 like 로 본뜬다. 캡션의 자리와 꼴(위·아래, '[표 1]'·'Table 1.' 등 — read 의 '캡션(위치: …)'), 단위·주석을 두는 자리도 기존 표·그림을 따른다.",
    '- 문장: 문서의 언어와 문체(끝맺음·높임), 숫자·날짜·인용 표기를 그대로 따른다.',
    ...counted,
    ...(agency ? [
      "- 구조·서식·작성 관례를 관찰 횟수와 근거 주소로 한 번에 보려면 read(view='style_profile')(첨부한 HWP·HWPX 서식은 id=첨부 aid).",
      "- 첨부한 서식 파일의 스타일을 쓰려면 {op:'styles', import:{attachment_id}} 로 들여온 뒤 style 로 준다.",
    ] : []),
    '',
    "표준서식으로 바꾸라는 지시일 때만: {op:'styles', import:'standard'} 로 스타일을 들여오고 read(view='guide', id='standard') 의 지침을 따른다.",
  ].join('\n');
}

/**
 * [hwpx-cowork] 2026-12-10 §39.2 이 문서에서 센 표·그림 꼴(사실) — 새 표·그림의 값을 주지 않은 항목은 서버가 다수 꼴로 낸다(server/object-defaults.js)
 * → 줄 목록(센 개체가 없으면 빈 목록)
 */
function countedObjectLines(doc) {
  let c;
  try { c = objectConventions(doc); } catch { return []; }
  const lines = [];
  for (const [k, ko] of [['tables', '표'], ['figures', '그림']]) {
    const s = c[k]; if (!s?.count) continue;
    const g = s.groups.items[0];
    const line = conventionLine(s);
    let basisAll = false; try { basisAll = objectMajority(doc, k === 'tables' ? 'table' : 'figure')?.basis === 'all'; } catch { basisAll = false; }
    lines.push(`- 이 문서의 ${ko} ${s.count}개 가운데 ${g.count}개: ${line || '항목마다 꼴이 갈린다'}${s.data_basis === 'numbered' ? `(번호 캡션 ${ko} 기준 — 번호 없는 ${ko} ${s.all - s.count}개는 따로)` : ''}${basisAll ? `(번호 캡션 ${ko}가 없는 문서 — 새 ${ko}는 캡션 자리·빈 문단만 다수를 따르고 모양·폭은 기존 ${ko} 본보기)` : ''}`);
  }
  const extra = [c.footnotes.count ? `각주 ${c.footnotes.count}` : '', c.endnotes.count ? `미주 ${c.endnotes.count}` : '', c.equations.count ? `수식 ${c.equations.count}(글자처럼 ${c.equations.inline})` : '', c.textboxes.count ? `글상자 ${c.textboxes.count}` : ''].filter(Boolean);
  if (extra.length) lines.push(`- 그 밖의 개체: ${extra.join(' · ')}`);
  if (lines.length) lines.unshift('- 이 문서에서 센 표·그림 꼴(새 표·그림에서 값을 생략한 항목은 서버가 다수 꼴로 내고 영수증에 알린다):');
  return lines;
}

// 표준서식 지침(skill/hwpx-standard-report/reference/AI_작성지침.md §2·§4)의 표·그림 꼴 — 문서의 다수와 견줄 값
const STANDARD_OBJECT = { table: { side: 'TOP', after: 1 }, figure: { side: 'BOTTOM', after: 1 } };
const OBJECT_KO = { table: '표', figure: '그림' };

/**
 * [hwpx-cowork] 2026-12-10 표준서식 문서의 안내 머리(server/service.js formatGuide): 이 문서에서 센 표·그림의 다수 꼴(캡션 자리·뒤 빈 문단)이
 * 표준서식 지침의 값과 다를 때만 그 사실과 '기본:' 한 줄. 서버의 새 개체 기본값 차례(지정 기관 서식 → 문서 다수 → 표준서식 — server/object-defaults.js)와
 * 안내가 같게 한다. 측정 S5-B(artifacts/format-stages-20261210/measure — 표준서식 스타일 문서, 표 20개 모두 왼쪽 캡션·뒤 빈 문단 0)에서 AI 가
 * 지침의 '캡션은 표 위'·'표 뒤 빈 문단 하나'를 따라 caption_position TOP 과 빈 문단을 직접 줘 문서 다수와 어긋났다.
 * → 안내 머리 글('' = 다른 곳 없음)
 */
export function standardObjectNote(doc) {
  const lines = [];
  for (const kind of ['table', 'figure']) {
    let m; try { m = objectMajority(doc, kind); } catch { m = null; }
    if (!m || m.of < MAJORITY_MIN) continue;
    const std = STANDARD_OBJECT[kind];
    const mine = []; const theirs = [];
    const seen = (x) => (x.count === x.of ? `센 ${x.of}개 모두` : `센 ${x.of}개 가운데 ${x.count}개`);   // 뒤 빈 문단은 새 쪽이 바로 뒤따르는 개체를 세지 않는다(engine/object-conventions.js blankAround)
    const cap = m.caption?.agree && m.caption.value !== 'none' ? String(m.caption.value) : null;
    if (cap && cap.split(':')[0] !== std.side) { mine.push(`캡션 ${placeText(cap)}(${seen(m.caption)})`); theirs.push(`캡션 ${placeText(std.side)}`); }
    const after = m.blank_after?.agree ? Number(m.blank_after.value) : null;
    if (after != null && after !== std.after) { mine.push(`뒤 빈 문단 ${after}(${seen(m.blank_after)})`); theirs.push(`뒤 빈 문단 ${std.after}`); }
    if (mine.length) lines.push(`- ${OBJECT_KO[kind]}: 이 문서는 ${mine.join(' · ')} — 지침의 값은 ${theirs.join(' · ')}`);
  }
  if (!lines.length) return '';
  return [
    '## 이 문서의 표·그림 꼴 — 아래 지침과 다른 곳',
    '이 문서에서 센 표·그림의 다수 꼴이 아래 표준서식 지침(§2 표·그림 뒤 빈 줄 · §4 캡션 자리)과 다르다.',
    ...lines,
    '기본: 새 표·그림의 캡션 자리와 앞뒤 빈 문단은 이 문서의 다수 꼴이다 — caption_position 과 빈 문단을 생략하면 서버가 이 꼴로 내고 영수증에 알린다. 지시가 다른 꼴을 정하면 지시를 따른다.',
    '', '',
  ].join('\n');
}

// [hwpx-cowork] 2026-12-21 사용자 지시 — 이름을 다시 '기관 서식'으로: 요청 내용 format·이 안내의 머리 = '기관 서식 「이름」'(12-20 전 글과 같다)
export const AGENCY_FORMAT_LABEL = '기관 서식';
/** 문서에 지정된 기관 서식 skill: 그 skill 의 지침(SKILL.md)이 기준. aid = 그 묶음이 이 문서 첨부로 있을 때의 첨부 번호(없으면 null) */
export function agencyFormatGuide(name, aid = null) {
  return [
    `# 이 문서의 서식 안내 — ${AGENCY_FORMAT_LABEL} 「${name}」`,
    '',
    `이 문서에는 기관 서식 skill 「${name}」 이 지정돼 있다. 서식의 기준은 그 skill 의 지침(SKILL.md — 역할 스타일·뼈대·표 꼴·작성 관례·예시 자료)이다.`,
    aid
      ? `- 지침: read_skill_resource {attachment_id:'${aid}', resource:'SKILL.md'}(요청 내용의 chat.instructions 에 이미 실려 있으면 다시 읽지 않아도 된다).`
      : "- 지침은 요청 내용의 chat.instructions 에 실려 온다. 묶음 첨부는 read(view='attachments') 의 .skill 첨부다.",
    "- 쓰는 op 꼴(스타일 들여오기·뼈대·표 꼴·역할 스타일의 새 쪽·빈 줄)은 read(view='guide', id='skill:write')(빈 문서·새 내용 쓰기) · id='skill:convert'(이미 쓴 글을 이 서식으로 바꾸기).",
    '- skill 이 정하지 않은 것은 이 문서에 이미 있는 스타일과 관례를 따른다. 지시가 다르게 정하면 지시를 따른다.',
  ].join('\n');
}
