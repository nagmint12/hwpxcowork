// 기관 서식 skill(v3 실험)이 꺼졌을 때(config.experiments.agencySkill 없음 — 기본) 운영 동작이 기능 전(기준 043dbbf)과 같은지.
// ① 모델에게 보이는 글(op 꼴 목록·guide·도구 설명·지침)과 새 꼴의 거절 글 = 기준 나무에서 잰 지문(tests/helpers/agency-off-snapshot.mjs)
// ② 임시 서버(설정 없음): /api/config 에 agencySkill 없음, guide id='skill' 없음, /서식학습 없음, skill_save 는 모르는 op, A2(늘 쓰는 skill 을 AI 작업 탭 요청에도) 꺼짐
// 켬은 tests/agency_core.test.mjs. 기준 지문 다시 재기: git archive 043dbbf server engine web package.json → 폴더(+ node_modules 연결) → node tests/helpers/agency-off-snapshot.mjs <폴더>
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { offSnapshot } from './helpers/agency-off-snapshot.mjs';
import { setAgencySkill, agencySkillOn } from '../server/agency-flag.js';

// 기준 043dbbf(기능 전) 나무에서 잰 지문 — 2026-12-03. MCP 를 v3 하나로 하며(같은 날) 예전 연결 v2 의 지문은 뺐다 — v3 지문은 그대로(예전 연결을 지운 뒤에도 같다)
const BASE = {
  // 2026-12-04 일반 기능(기관 서식 스위치와 무관 — 켬·끔 공통)으로 다시 잼: 조판 부호 op code(§31 — op 목록 끝 CODE_BRIEF 한 줄·파서의 code 꼴),
  // 차례 수준(§32 — toc 줄의 collect_styles). 다시 잰 꺼짐 글에 기관 서식 낱말(skeleton·look:·skill_save·기관 서식·gradient·뼈대·agency/)이 하나도 없음을 확인했다
  // 2026-12-07 일반 기능(스위치와 무관) 그림 미리보기 id: figure 줄(OPS.figure.sig·BRIEF.figure)에 'svg|attachment_id|preview'·'본 그대로면 svg 대신 preview:id' 한 마디 —
  // 그 글에 기관 서식 낱말 없음(앞 값 opsBrief f32fc61e23cae559 · opsGuide.ops 1ffadadc5b9a888d · tools.v3 05bfed7ba3a7b939 — 12-07 운영 폴더에서 잰 값과 같았다)
  // 2026-12-09 일반 기능(스위치와 무관 — 지침 구조 §35): op 설명의 조건 없는 금지문을 사실·하는 법으로(format·objects_to_body·figure·delete_objects·table 주석 줄),
  // 서버 안내에 따르는 차례 한 줄·경계 한 줄, edit·read 설명 두 구절 — 그 글에 기관 서식 낱말 없음(앞 값 opsBrief 19cc1b36a7e42d8f · opsGuide.ops a78591c59cf3918b ·
  // tools.v3 8954b81eba2f21fc · instructions 72447d14e129ed62 = 고치기 전 기준 사본에서 다시 잰 값과 같음)
  // 2026-12-10 일반 기능(스위치와 무관 — 서식 작업 1단계 §39.1): format 줄의 같은 꼴 고르기 {same_as, in?}·문단 탭(tabs)·쪽 나눔 '본문 문단 하나씩만' → '본문 문단만'(서식 일괄도 받음), paper 줄의 fit?(본문 폭 맞추기)와
  // paper 입력 꼴의 fit 칸 — 그 글에 기관 서식 낱말 없음(앞 값 opsBrief a25e3ae19240e986 · opsGuide.ops d28dc1f7e88bcf48 · opsGuide.page d85b93d72ce1bfba ·
  // tools.v3 302ce57686df036c — 레인 A 3-way 기준 사본 artifacts/format-stages-20261210/A/base 와 글을 견줘 바뀐 줄이 이 셋뿐임을 확인, lab/offdiff.mjs)
  // 2026-12-10 일반 기능(스위치와 무관 — 서식 묶음 §5.4-4, 사용자 결정 3): edit 입력 꼴에 bundle:'format' 한 칸(설명 '이 호출의 제안을 묶음 하나로 반영·거절·되돌림') —
  // 그 글에 기관 서식 낱말 없음, op 꼴(opsBrief)·안내는 그대로(앞 값 tools.v3 aca68f467d9c69d4)
  // 2026-12-10 일반 기능(스위치와 무관 — 쪽 맞추기 tighten, 사용자 지시): op 목록·guide 'ops' 에 tighten 한 줄, 파서의 tighten 꼴(거절 글의 op 목록) — 그 글에 기관 서식 낱말 없음
  // (앞 값 opsBrief f10231fb52fcae23 · opsGuide.ops 0a0d919f19fec306 · parseOps a99e866305f3b2cc — 운영 폴더에서 잰 값과 같았고, 운영 → 후보 글을 견줘 바뀐 줄이 tighten 줄뿐임을 확인)
  // 2026-12-20 일반 기능(스위치와 무관 — 사용자 결정: TSV 칸 안 문단 경계 = 줄바꿈, 문단 안 줄바꿈 = ⏎, 쓰기도 같은 뜻): 표 op 꼴의 '칸 글 줄바꿈 = 칸 안 줄 나눔' →
  // '칸 안 문단(⏎ = 문단 안 줄바꿈)'·안내의 같은 구절, 서버 안내 TSV 한 구절 '안쪽 줄바꿈은 칸 안 글이다' → '칸 안 문단, ⏎ 는 줄바꿈' —
  // 그 글에 기관 서식 낱말 없음(앞 값 ec11b8a203d64273 = 운영 폴더에서 잰 값, 운영 → 후보 글을 견줘 바뀐 줄이 이 구절들뿐임을 확인)
  // 2026-12-21 일반 기능(스위치와 무관 — 사용자 지시: 손 목차를 한 호출로 한/글 차례로): toc 꼴에 replace?·lists?·styles?, format 꼴에 keep_look? 한 칸 —
  // 그 글에 기관 서식 낱말 없음(앞 값 a5aa184d8144e5e7 = 운영 폴더에서 잰 값, 운영 → 후보 글을 견줘 바뀐 줄이 toc·format 줄뿐임을 확인)
  // 2026-12-25(9) 일반 기능(스위치와 무관 — 사용자 물음 '스타일 없는 문단을 왜 만들도록 지시했나'): insert 줄의 style 에 뺐을 때의 뜻 한마디 'style?(빼면 앞 문단 꼴)', 길이 한도를 지키려 끝말 '놓인다'와 table 줄의 '(고를 수 있음)'(꼴의 ? 와 같은 말)을 뺌
  // (자세한 뜻은 guide 'insert') — 그 글에 기관 서식 낱말 없음(앞 값 6ca2e94635d3d0c5 = 운영 폴더에서 잰 값, 운영 → 후보 글의 차이는 insert 줄의 이 구절뿐)
  // 2026-12-30 일반 기능(스위치와 무관 — 클라우드 플러그인 두 번째 실험): toc 꼴에 heading?(차례 제목 글)과 그 설명 한 줄, format 줄에 내어쓰기의 뜻 한 구절, table_edit 줄에 줄 높이 op 꼴 한 구절 —
  // 그 글에 기관 서식 낱말 없음(앞 값 5b3c1e2210d2d10c = 운영과 같은 사본 base2 에서 잰 값, 글의 차이는 이 줄들뿐)
  "opsBrief.v3": "84df40353bc57893",
  // 2026-12-10 쪽 맞추기 2차 사양(사용자 지시 — 스타일 값 −30%p·위험 점수·넓히지 않기·빈 문단 그대로): guide 'ops' 의 tighten 줄 하나 — 그 글에 기관 서식 낱말 없음
  // (앞 값 ece840fedffb37d8 = 운영 폴더에서 잰 값, 운영 → 후보 지문의 차이는 이 칸뿐, 글의 차이는 tighten 줄뿐임을 확인)
  // 2026-12-11 일반 기능(스위치와 무관 — 실험 9 의 tighten 꼴 오류): format·tighten 의 at 설명에 칸·글상자 안 범위 's0/p3/n2..n9' 한 구절 —
  // 그 글에 기관 서식 낱말 없음(앞 값 641bde39ed06b6bf = 운영 폴더에서 잰 값, 운영 → 후보 지문의 차이는 이 칸뿐, 글의 차이는 format·tighten 두 줄뿐)
  // 2026-12-20 일반 기능(스위치와 무관 — 사용자 결정: TSV 칸 안 문단 경계 = 줄바꿈, 문단 안 줄바꿈 = ⏎, 쓰기도 같은 뜻): 표 op 꼴의 '칸 글 줄바꿈 = 칸 안 줄 나눔' →
  // '칸 안 문단(⏎ = 문단 안 줄바꿈)'·안내의 같은 구절, 서버 안내 TSV 한 구절 '안쪽 줄바꿈은 칸 안 글이다' → '칸 안 문단, ⏎ 는 줄바꿈' —
  // 그 글에 기관 서식 낱말 없음(앞 값 68cc60ce56d8a857 = 운영 폴더에서 잰 값, 운영 → 후보 글을 견줘 바뀐 줄이 이 구절들뿐임을 확인)
  // 2026-12-21 일반 기능(스위치와 무관 — 사용자 지시: 표 안에 그림을 넣고 그림이라 부르는 문서 등 번호 종류를 확인하고 차례를 만든다): guide 'ops' 의 figure_edit 줄에
  // numbering?:'none'|'picture' 와 한 구절 'numbering = 번호 종류(none 은 캡션 없는 그림만 — 그림 번호를 먹지 않게)' — 그 글에 기관 서식 낱말 없음
  // (앞 값 52a48dc656b6960e = 운영 폴더에서 잰 값, 운영 → 후보 글을 견줘 바뀐 줄이 이 줄뿐임을 확인)
  // 2026-12-21 일반 기능(스위치와 무관 — 사용자 지시: 손 목차를 한 호출로 한/글 차례로): toc 꼴에 replace?·lists?·styles?, format 꼴에 keep_look? 한 칸 —
  // 그 글에 기관 서식 낱말 없음(앞 값 6429d0a75d8cdd8d = 운영 폴더에서 잰 값, 운영 → 후보 글을 견줘 바뀐 줄이 toc·format 줄뿐임을 확인)
  // 2026-12-25 일반 기능(스위치와 무관 — 사용자 지시: runs 만 준 replace 가 거절되던 결함): guide 'ops' 의 replace 줄 꼴 머리 'with' → 'with|runs' 와 한 문장
  // '새 글의 일부만 굵게 등은 with 대신 runs:[…](이은 글이 새 글 …)' — 그 글에 기관 서식 낱말 없음(앞 값 3bd0e3d1be44c3d1 = 고치기 전 사본에서 잰 값,
  // 고치기 전 → 후보 지문의 차이는 이 칸뿐 의 base·wt 를 tests/helpers/agency-off-snapshot.mjs 로 잼. 늘 실리는 짧은 꼴 opsBrief 는 그대로)
  // 2026-12-25(2) 일반 기능(스위치와 무관 — 사용자 지시 'AI 가 잘못 쓴 길이 합리적이면 서버에 더하고 설명을 정확히'): guide 'ops' 의 split_section 줄에 before_ref 의 뜻 한 문장
  // ('문서에 있는 문단, 또는 이 요청이 새로 넣는 문단이면 넣기를 반영한 사본의 주소 …') — 그 글에 기관 서식 낱말 없음(앞 값 a140b5c59d332b82 = 운영 폴더에서 잰 값,
  // 운영 → 후보 지문의 차이는 이 칸과 opsGuide.page 둘뿐 — tests/helpers/agency-off-snapshot.mjs 로 두 나무를 잼)
  // 2026-12-25(8) 일반 기능(스위치와 무관 — 사용자 결정: 쪽 끝에 홀로 남은 제목 알림의 고침을 쪽 나눔 대신 '다음 문단과 함께'로): guide 'ops' 의 format 줄 paragraph 꼴에
  // keepWithNext:true|false 와 한 구절('다음 문단과 함께 — 뒤 글이 다음 쪽으로 넘어갈 때만 이 문단도 함께 넘어간다 …') — 그 글에 기관 서식 낱말 없음(앞 값 58c1bd9af8b4a42d = 운영 폴더에서 잰 값,
  // 운영 → 후보 지문의 차이는 이 칸뿐·글의 차이는 format 줄의 그 구절뿐 — tests/helpers/agency-off-snapshot.mjs 로 두 나무를 잼. 늘 실리는 짧은 꼴 opsBrief·도구 정의는 그대로)
  // 2026-12-25(9) 일반 기능(스위치와 무관 — 사용자 물음 '스타일 없는 문단을 왜 만들도록 지시했나'): insert 줄에 style 을 뺐을 때의 뜻('빼면 앞 문단의 꼴을 잇는다(앞 문단에만 준 format 은 빼고, 제목 뒤면 본문 꼴)
  // … 맞는 스타일이 없으면 바탕글이나 styles.define 으로 만든 이름') — 그 글에 기관 서식 낱말 없음,
  // 그리고 format 줄에서 12-25(8) 의 keepWithNext 구절을 뺐다(사용자 결정 — '다음 문단과 함께' 기능 삭제)(앞 값 440e8c5d3d31a871 = 운영 폴더에서 잰 값, 차이는 이 두 줄뿐)
  // 2026-12-30 일반 기능(스위치와 무관 — 클라우드 플러그인 두 번째 실험): toc 꼴에 heading?(차례 제목 글)과 그 설명 한 줄, format 줄에 내어쓰기의 뜻 한 구절, table_edit 줄에 줄 높이 op 꼴 한 구절 —
  // 그 글에 기관 서식 낱말 없음(앞 값 85831cfa7f500042 = 운영과 같은 사본 base2 에서 잰 값, 글의 차이는 이 줄들뿐)
  "opsGuide.ops.v3": "79da81860a2f28b2",
  // 2026-12-11 일반 기능(스위치와 무관 — AI 오류 자리 점검): 표 고치기 values 설명의 옛 도구 이름 propose_changes → '같은 호출의 replace' 한 마디(guide 'table_edit' 의 JSON Schema) —
  // 그 글에 기관 서식 낱말 없음(앞 값 4d2669b8f10c5302 = 운영 폴더에서 잰 값, 운영 → 후보 지문의 차이는 이 칸과 opsGuide.page 뿐)
  // 2026-12-11 일반 기능(스위치와 무관 — 30쪽 공고문 실험 r04: insert_rows 의 values 만 준 여러 줄이 1줄로 보여 거절됨): table_edit 안내의 count 설명
  // '넣을 개수(기본 1)' → '넣을 개수(기본 1 — values 를 주면 그 줄·칸 수)'(server/table-schema.js) — 그 글에 기관 서식 낱말 없음(앞 값 e62680cdd03192e9 = 운영 폴더에서 잰 값)
  "opsGuide.table_edit.v3": "e3219e6503c376eb",
  "opsGuide.chart.v3": "fc4fae0d757e3177",
  // 2026-12-11 같은 점검: 쪽 구성 op 의 style 설명의 옛 도구 이름 get_formatting → read(view='styles')(앞 값 23f51a897bd10d02)
  // 2026-12-25(2) 같은 일: 쪽 구성 op 꼴(JSON Schema)의 split_section.before_ref 에 설명 한 칸(앞 값 2941b93ded472d52 = 운영 폴더에서 잰 값). 서버만 다는 표지 late 는 이 꼴에 싣지 않는다
  "opsGuide.page.v3": "ab9c54446b163511",
  "opsGuide.styles.v3": "fc5a5eaa8fad6fc2",
  "opsGuide.document.v3": "77be3e8eb62588c9",
  "opGuide.insert_document.v3": "e9f2a3de1d702ab8",
  // 2026-12-20 일반 기능(스위치와 무관 — 사용자 결정: TSV 칸 안 문단 경계 = 줄바꿈, 문단 안 줄바꿈 = ⏎, 쓰기도 같은 뜻): 표 op 꼴의 '칸 글 줄바꿈 = 칸 안 줄 나눔' →
  // '칸 안 문단(⏎ = 문단 안 줄바꿈)'·안내의 같은 구절, 서버 안내 TSV 한 구절 '안쪽 줄바꿈은 칸 안 글이다' → '칸 안 문단, ⏎ 는 줄바꿈' —
  // 그 글에 기관 서식 낱말 없음(앞 값 fce861b122c572ba = 운영 폴더에서 잰 값, 운영 → 후보 글을 견줘 바뀐 줄이 이 구절들뿐임을 확인)
  "opGuide.table.v3": "7922404fb1b5e982",
  "opGuide.styles.v3": "93e5f4229fbdcfe4",
  "opGuide.skill_save.v3": "74234e98afe7498f",
  "opGuide.table_like.v3": "74234e98afe7498f",
  // 2026-12-20 일반 기능(스위치와 무관 — 사용자 결정: TSV 칸 안 문단 경계 = 줄바꿈, 문단 안 줄바꿈 = ⏎, 쓰기도 같은 뜻): 표 op 꼴의 '칸 글 줄바꿈 = 칸 안 줄 나눔' →
  // '칸 안 문단(⏎ = 문단 안 줄바꿈)'·안내의 같은 구절, 서버 안내 TSV 한 구절 '안쪽 줄바꿈은 칸 안 글이다' → '칸 안 문단, ⏎ 는 줄바꿈' —
  // 그 글에 기관 서식 낱말 없음(앞 값 f38bf5e398cf0c07 = 운영 폴더에서 잰 값, 운영 → 후보 글을 견줘 바뀐 줄이 이 구절들뿐임을 확인)
  "parseOps.v3": "a285359b13b4e3e2",
  // 2026-12-04 일반 기능(스위치와 무관) 쪽 그림 보기: read 의 view 목록에 'preview'·설명 한 마디(server/mcp2.js) — 그 글에 기관 서식 낱말 없음(앞 값 38b85cb4586d29dc)
  // 2026-12-04 일반 기능 그림 목록 보기: view 목록에 'images'·설명 한 마디('images(그림 목록·모음 — id=HWPX 첨부, 다른 첨부와 같은 그림 대조)') — 기관 서식 낱말 없음(앞 값 857b043d2e2b737c)
  // 2026-12-10 일반 기능(스위치와 무관) 서식 점검(레인 C): read 의 view 목록에 'check'·설명 한 마디('check(서식 점검 항목·고치는 길, id=요청 번호면 모두 반영한 사본)') —
  // 그 글에 기관 서식 낱말 없음(레인 C 만의 값 788138f9dd1d1371, 레인 A 만의 운영 값 aca68f467d9c69d4 — 레인 A 의 바뀐 글은 위 §39.1 줄).
  // 두 레인을 합친 나무(C\tt, 03:00 sync)에서 다시 잰 값
  // 2026-12-10 서식 묶음(레인 G — edit 입력 꼴의 bundle 칸, 아래 opsBrief 앞 줄)과 합친 나무(G/tt, 레인 C sync 뒤)에서 다시 잰 값(레인 C 까지의 값 35158af7fa68a516)
  // 2026-12-10 일반 기능(스위치와 무관 — dry_run 결과 그대로 저장·부분 수정, 13:12 운영 docs/CLAUDE_HISTORY.md#r20261210-dry-run-commit): edit 입력 꼴에 dry_run_id·patch 두 칸,
  // ops 는 필수에서 뺌(dry_run_id 만으로 저장), edit 설명 한 구절 'failed면 고쳐서 ops 전체 재전송' → 'failed면 dry_run_id+patch로 틀린 op만 고치거나 ops 전체 재전송' —
  // 그 글에 기관 서식 낱말 없음, 다른 지문(opsBrief·안내·instructions)은 그대로(앞 값 ac66be482cce397c = 레인 K 3-way 기준 사본 artifacts/format-stages-20261210/K/base 에서 다시 잰 값과 같음 —
  // 그 사본과 도구 글을 견줘 바뀐 것이 이 셋뿐임을 확인)
  // 2026-12-10 쪽 맞추기(tighten): read 의 view 목록에 'tighten', edit 설명의 op 목록에 tighten 한 줄 — 그 글에 기관 서식 낱말 없음. 운영 폴더 값은 이미 2da04c96acbc9ad8 로
  // 이 시험이 운영에서 실패하고 있었다(12-10 13:47 dry_run 사본 점검 반영 — read 입력 꼴의 dry_run_id·view 'check' 설명, 다른 세션). 운영 → 후보 글의 차이는 tighten 두 곳뿐
  // 2026-12-11 일반 기능(스위치와 무관 — 사용자 지시 '첨부를 볼 수 있게 넓힌다'): read 설명에 한 구절 'id=HWP·HWPX 첨부 aid 면 text·layout·outline·map·tables·objects·styles·format 이
  // 그 첨부 문서를 보인다(주소는 첨부의 것)' — 그 글에 기관 서식 낱말 없음(앞 값 a4955f51c0b01af3 = 운영 폴더에서 잰 값, 운영 → 후보 server/mcp2.js 의 차이는 이 구절뿐)
  // 2026-12-11 일반 기능(스위치와 무관 — 30쪽 공고문 실험의 patch 실수): edit 입력 꼴 patch 설명 끝에 'merge 는 맨 윗 키 단위(값이 객체·배열인 키는 통째로 바뀐다, null = 그 키 지우기)' —
  // 그 글에 기관 서식 낱말 없음(앞 값 a328d651a5dd52f4 = 운영 폴더에서 잰 값, 운영 → 후보 server/mcp2.js 의 차이는 이 구절뿐)
  // 2026-12-11 일반 기능(스위치와 무관 — 쪽 맞추기 dry_run 안, 사용자 지시): read 입력 꼴 dry_run_id 설명 "view='preview'|'check'" → "view='preview'|'check'|'tighten'" —
  // 그 글에 기관 서식 낱말 없음(앞 값 b239083b54bd969d = 후보 나무에서 server/mcp2.js 를 바꾸기 전 판으로 되돌려 다시 잰 값과 같음, 차이는 이 설명뿐)
  // 2026-12-14 일반 기능(스위치와 무관 — 사용자 지시: 여러 쪽 그림 보기·쪽 사실표): read 의 view 목록에 'pages', 설명의 preview 한 마디(쪽 범위 '9-12'·모아 보기·detail=자세히)와
  // pages 한 마디, dry_run_id 설명에 'pages' — 그 글에 기관 서식 낱말 없음(앞 값 912dd5306fff2249 = 후보 나무에서 server/mcp2.js 만 바꾸기 전 판으로 되돌려 다시 잰 값과 같음, 차이는 이 셋뿐)
  // 2026-12-14 일반 기능(스위치와 무관 — Claude API 실측: read(view='targets', id=<첨부>) 가 id 를 무시하고 0건): read 설명의 첨부 보기 목록에 'targets' 한 낱말
  // ('…objects·styles·format 이' → '…objects·styles·format·targets 가') — 그 글에 기관 서식 낱말 없음(앞 값 8cc049720745458a = 운영 폴더에서 잰 값, 운영 → 후보 server/mcp2.js 의 차이는 이 구절뿐)
  // 2026-12-20 일반 기능(스위치와 무관 — 사용자 결정: TSV 칸 안 문단 경계 = 줄바꿈, 문단 안 줄바꿈 = ⏎, 쓰기도 같은 뜻): 표 op 꼴의 '칸 글 줄바꿈 = 칸 안 줄 나눔' →
  // '칸 안 문단(⏎ = 문단 안 줄바꿈)'·안내의 같은 구절, 서버 안내 TSV 한 구절 '안쪽 줄바꿈은 칸 안 글이다' → '칸 안 문단, ⏎ 는 줄바꿈' —
  // 그 글에 기관 서식 낱말 없음(앞 값 c7c5b8e297b4d63a = 운영 폴더에서 잰 값, 운영 → 후보 글을 견줘 바뀐 줄이 이 구절들뿐임을 확인)
  // 2026-12-21 일반 기능(스위치와 무관 — 같은 사용자 지시): read 의 view 목록에 'numbering', 설명에 한 마디 'numbering(표·그림·수식 번호 종류·캡션 점검 — 번호를 먹는 캡션 없는 개체·라벨과
  // 다른 번호 종류, 고치는 op)' — 그 글에 기관 서식 낱말 없음(앞 값 62fa9e28fd843054 = 운영 폴더에서 잰 값, 운영 → 후보 차이는 이 둘뿐)
  // 2026-12-21 일반 기능(스위치와 무관 — 사용자 지시: 손 목차를 한 호출로 한/글 차례로): toc 꼴에 replace?·lists?·styles?, format 꼴에 keep_look? 한 칸 —
  // 그 글에 기관 서식 낱말 없음(앞 값 f7f3d0cd367633bc = 운영 폴더에서 잰 값, 운영 → 후보 글을 견줘 바뀐 줄이 toc·format 줄뿐임을 확인)
  // 2026-12-25(9) 위 opsBrief 의 insert 줄이 edit 도구 설명에 실린다(앞 값 7f9094be46506f98 = 운영 폴더에서 잰 값)
  // 2026-12-29 일반 기능 둘(스위치와 무관 — 사용자 지시): ① 요약 뒤 복구 길 — read 의 보기 dry_run(미리 해 본 편집의 op 원문)과 dry_run_id 설명의 그 이름
  // ② 배열은 두고 긴 글만 문자열 칸으로 — edit 입력 꼴의 texts 칸과 ops 의 {t:번호} 꼴 설명. 그 글에 기관 서식 낱말 없음(앞 값 6b94f50a6c8b3715 = 운영 폴더에서 잰 값,
  // 운영 → 후보 지문의 차이는 이 칸뿐·글의 차이는 이 구절들뿐 — tests/helpers/agency-off-snapshot.mjs 로 두 나무를 잼. op 꼴 opsBrief·안내는 그대로)
  // 2026-12-29 저녁 첨부 문서의 쪽 보기(위와 같은 까닭의 일반 기능): read 설명의 첨부 보기 목록에 preview·pages 와 쪽 꼴, images 의 "한글 첨부"(앞 값 2ce5c52d1c4fc772)
  // 2026-12-30 일반 기능(스위치와 무관 — 사용자 결정: 구분 줄과 헷갈리는 글은 배열로): edit 입력 꼴 texts 설명에 '그런 줄·끝 빈 줄이 든 글은 ops에 바로' 한 구절, 앞 글은 그만큼 줄임(+8자).
  // 그 글에 기관 서식 낱말 없음(앞 값 7d3582492a53cf4c = 공개 0.9.9 사본에서 다시 잰 값과 같음, server/mcp2.js 의 차이는 이 설명 한 줄뿐)
  // 2026-12-30 일반 기능(스위치와 무관 — 클라우드 플러그인 두 번째 실험): toc 꼴에 heading?(차례 제목 글)과 그 설명 한 줄, format 줄에 내어쓰기의 뜻 한 구절, table_edit 줄에 줄 높이 op 꼴 한 구절 —
  // 그 글에 기관 서식 낱말 없음(앞 값 cc9d048d973758e9 = 운영과 같은 사본 base2 에서 잰 값, 글의 차이는 이 줄들뿐)
  "tools.v3": "bfc9fc6d3bf7cf96",
  // 2026-12-03 MCP v3 하나: 서버 안내는 v3 글만(예전 꼴은 v2·v3 두 글을 함께 잼) — 기능 전·예전 연결을 지우기 전 나무(14:55 운영 사본)에서 잰 값
  // 2026-12-09 일반 기능(스위치와 무관 — 사용자 지시: 모든 경로에서 웹 검색·웹 파일 첨부): 서버 안내의 한 줄 '수치·사실은 사용자 지시·문서·첨부에서 가져온다' →
  // '수치·사실은 지시·문서·첨부·웹 검색에서 가져온다' — 그 글에 기관 서식 낱말 없음(앞 값 018e7ea820fbf763 = 기준 사본에서 다시 잰 값과 같음)
  // 2026-12-20 일반 기능(스위치와 무관 — 사용자 결정: TSV 칸 안 문단 경계 = 줄바꿈, 문단 안 줄바꿈 = ⏎, 쓰기도 같은 뜻): 표 op 꼴의 '칸 글 줄바꿈 = 칸 안 줄 나눔' →
  // '칸 안 문단(⏎ = 문단 안 줄바꿈)'·안내의 같은 구절, 서버 안내 TSV 한 구절 '안쪽 줄바꿈은 칸 안 글이다' → '칸 안 문단, ⏎ 는 줄바꿈' —
  // 그 글에 기관 서식 낱말 없음(앞 값 165c565c0b86cb97 = 운영 폴더에서 잰 값, 운영 → 후보 글을 견줘 바뀐 줄이 이 구절들뿐임을 확인)
  "instructions": "4d155f365ea718c9",
  // 2026-12-15 사용자 지시(배포의 skill 정리 — 일반 기본 제공 skill 은 /개조식 하나): 목록 [id, command, name] 이 개조식 하나로(기관 서식 낱말 없음, 꺼짐 목록 = BUILTIN_SKILLS 그대로)
  "builtins": "de68fe10c4be30a7",
};

test('꺼짐(기본): 모델에게 보이는 글·새 꼴 거절 글이 기능 전(043dbbf)과 같다 · 켜면 달라진다', async () => {
  assert.equal(agencySkillOn(), false, '기본은 꺼짐');
  const now = await offSnapshot(root);
  assert.deepEqual(Object.keys(now).filter((k) => now[k] !== BASE[k]), [], '기능 전과 달라진 글');
  setAgencySkill(true);
  try {
    const on = await offSnapshot(root);
    for (const k of ['opsBrief.v3', 'opsGuide.ops.v3', 'opsGuide.document.v3', 'parseOps.v3', 'tools.v3', 'builtins']) assert.notEqual(on[k], BASE[k], `켜면 달라져야: ${k}`);
  } finally { setAgencySkill(false); }
});

test('꺼짐(기본) 임시 서버: features 없음 · guide skill 없음 · /서식학습 없음 · skill_save 모르는 op · A2 꺼짐', { timeout: 120000 }, async () => {
  const srv = await startServer({ ai: 'off' });
  const client = new Client({ name: 'agency-off', version: '1' });
  const textOf = (r) => (r.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  try {
    assert.equal(srv.config.features.agencySkill, undefined);
    const A = srv.api('a');
    const d = await uploadDoc(srv.base, srv.tokens.a, path.join(root, 'server', 'templates', 'blank.hwpx'), '꺼짐.hwpx');
    const D = `/api/docs/${d.id}`;
    const skills = await A('/api/chat/skills');
    assert.ok(!(skills.skills || skills).some((k) => k.id === 'b:agency-learn' || k.command === '서식학습'), '기본 제공 /서식학습 없음');
    // A2: 문서 대화에 늘 쓰는 skill 을 걸어도 AI 작업 탭 요청(대화 차례 아님)에는 싣지 않는다(기능 전)
    await A(`${D}/chat/threads/main`, { method: 'PATCH', body: { settings: { skills: ['b:bullets'] } } });
    const r = (await A(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '첫 문단을 다듬어 줘', target: { scope: 'document' }, route: 'queue' } })).request;
    await client.connect(new StreamableHTTPClientTransport(new URL(`${srv.base}/mcp?v=3`), { requestInit: { headers: { Authorization: `Bearer ${srv.tokens.a}` } } }));
    const call = (name, args) => client.callTool({ name, arguments: args });
    const task = textOf(await call('task', { doc_id: d.id, request_id: r.rid }));
    assert.doesNotMatch(task, /\[skill:|agency_skill/, 'A2 꺼짐 · brief 에 agency_skill 없음');
    const g1 = textOf(await call('read', { doc_id: d.id, view: 'guide', id: 'skill' }));
    const g0 = textOf(await call('read', { doc_id: d.id, view: 'guide', id: 'zz-none' }));
    // [hwpx-cowork] 2026-12-14 도식 표 읽기 view='diagram' 은 기관 서식 켬에만 — 꺼지면 보기 이름부터 받지 않는다
    const dv = await call('read', { doc_id: d.id, view: 'diagram' });
    assert.ok(dv.isError && /view/.test(textOf(dv)) && !/"diagram"/.test(textOf(dv)), textOf(dv));
    // [hwpx-cowork] 2026-12-04 꼴·그림·그러데이션은 꺼진 서버의 안내·v3 입력·일반 표 저장에 나타나지 않는다.
    assert.equal(textOf(await call('read',{doc_id:d.id,view:'guide',id:'look'})),g0);
    const refused = JSON.parse(textOf(await call('edit',{doc_id:d.id,request_id:r.rid,expected_attempt:1,ops:[
      {op:'table',after:'s0/p0',rows:[['칸']],look:{kind:'grid',body:{cells:[{}]}},total_row:false},
      {op:'figure',after:'s0/p0',attachment_id:'a1',image:'로고'},
      {op:'table_edit',table:'s0/p1#t0',ops:[{op:'fill',gradient:{colors:['#000000','#FFFFFF']}}]},
      {op:'section',section:0,page_parts_from:{attachment_id:'a1',section:0}},
      {op:'insert',after:'s0/p0',paragraphs:[{text:'새 글',writing:{attachment_id:'a1',role:'본문'}}]},
      {op:'table',after:'s0/p0',rows:[['칸']],notes:'주: 내용',notes_writing:{attachment_id:'a1',role:'주석'}},
    ]})));
    assert.equal(refused.failed.length,6);
    const simple = await A(`${D}/proposals`,{method:'POST',body:{type:'table',afterRef:'s0/p0',table:{rows:[['보통 표']],look:{kind:'fixed',header_rows:0},pageBreakBefore:true}}});
    assert.equal(simple.table.headerRows,1);
    assert.equal(simple.table.look,undefined);
    assert.equal(simple.table.pageBreakBefore,undefined);
    // [hwpx-cowork] 2026-12-04 직접 제안에서도 스위치를 확인하고 사용할 수 없는 후속 편집을 성공으로 내놓지 않는다.
    for (const body of [{ type:'table', afterRef:'s0/p0',table:{rows:[['칸']],edits:[{op:'fill',color:'#FF0000'}]} },
      { type:'page_layout',pageLayout:{ops:[{op:'skeleton',after:'s0/p0',name:'상자',attachment_id:'a1',resource:'agency/skeletons/skeleton-1.hwpx'}]} },
      { type:'page_layout',pageLayout:{ops:[{op:'section',section:0,page_parts_from:{attachment_id:'a1',section:0}}]} }]) {
      const denied = await A.res(`${D}/proposals`, { method:'POST', body });
      assert.ok(denied.status >= 400 && denied.status < 500);
      assert.match(JSON.stringify(denied.data), /기관 서식 기능이 꺼져/);
    }
    assert.equal(g1, g0, "guide id='skill' 은 모르는 id 와 같다(기능 전)");
    const e = JSON.parse(textOf(await call('edit', { doc_id: d.id, request_id: r.rid, expected_attempt: 1, ops: [{ op: 'skill_save', name: 'x', instructions: 'y' }] })));
    assert.match(e.failed.map((f) => f.error).join(), /모르는 op "skill_save"/);
  } finally { await client.close().catch(() => {}); await srv.stop(); }
});
