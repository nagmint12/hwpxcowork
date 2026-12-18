/**
 * [hwpx-cowork] 2026-12-03 기관 서식 skill(v3 실험)의 켬/끔 — config.experiments.agencySkill(기본 false).
 *
 * 서버가 시작할 때(Service 를 만들 때) 한 번 읽는다 — 바꾸면 서버를 다시 켠다. 꺼져 있으면 운영 동작은 기능을 넣기 전과 같다:
 * v3 의 skill_save·skill_update 는 모르는 op, styles 의 import 객체·apply_now, insert_document 의 resource·from·to·fill,
 * table 의 외부 like 는 꼴 오류, read(view='guide', id='skill') 없음, op 목록·guide 'ops' 의 새 줄 없음, 기본 제공 /서식학습 없음,
 * 결정 A2(문서 대화의 늘 쓰는 skill·문서 지침을 AI 작업 탭 요청에도) 꺼짐. 엔진 서식 들여오기 고침(engine/formatting.js)은 버그 고침이라 늘 켬.
 *
 * 모듈 값 하나라 한 프로세스에 Service 가 여럿이면 마지막에 만든 것의 설정을 따른다(서버는 하나). 실행기(server/worker.js — 서버 설정이 없는
 * 다른 프로세스)는 요청 내용(brief)의 agency_skill 로 Codex 첫 입력의 op 꼴을 고른다(server/codex-ai.js).
 */
let on = false;
export const agencySkillOn = () => on;
export const agencySkillFromConfig = (cfg) => cfg?.experiments?.agencySkill === true;
export function setAgencySkill(value) { on = value === true; return on; }
