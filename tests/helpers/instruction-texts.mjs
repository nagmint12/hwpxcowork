// 모델이 늘 읽는 글(시스템 지침·서버 안내·도구 설명·에이전트 CLAUDE.md)을 모으고, 그 안의 부정 꼴 문장을 찾는다 — tests/instruction_structure.test.mjs 와
// 조사 도구(artifacts/negative-rules-20261209/tools)가 함께 쓴다. 2026-12-09 지침 구조(docs/MCP_REDESIGN_2026-11-16.md §35).
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** 부정 꼴(…하지 않는다·말고·금지·마세요 …). 글 속 어디든 이 꼴이 든 문장은 tests/instruction_structure.test.mjs 의 목록에 갈래와 까닭이 적혀 있어야 한다 */
export const NEGATIVE = /않(?:는다|습니다|고|으며|아야|도록|게|는|은|을|음|기)|지\s*말(?:고|아|라|것)|마세요|마십시오|금지|안\s*(?:된다|됩니다)|못\s*(?:한다|합니다)/;

/** 글 → 문장(마침표·줄 끝에서 자른다. 목록 표·코드 꼴은 줄 단위) */
export function sentences(text) {
  return String(text ?? '').split(/\n/).flatMap((line) => line.split(/(?<=[.。])\s+(?=[^)\]}]*(?:[(\[{]|$))/)).map((s) => s.trim()).filter(Boolean);
}
/** 글에서 부정 꼴이 든 문장들 */
export const negativeSentences = (text) => sentences(text).filter((s) => NEGATIVE.test(s));

/**
 * 늘 실리는 글을 이름과 함께 모은다(root = 나무 루트). agency 스위치는 호출 전에 맞춘다(server/agency-flag.js setAgencySkill).
 * → [{ name, text }]: 실행기 시스템 지침(CLI·API) · MCP 서버 안내(all·core) · 작업 도구 설명(task·read·edit·finish) · 에이전트 CLAUDE.md
 */
export async function alwaysOnTexts(root) {
  const imp = (rel) => import(pathToFileURL(path.join(root, rel)).href);
  const ei = await imp('server/editor-instructions.js');
  const mcp2 = await imp('server/mcp2.js');
  const out = [
    { name: '시스템 지침(실행기)', text: ei.taskEditorInstructions('v3') },
    { name: '시스템 지침(API 실행기)', text: ei.taskEditorInstructions('v3', { api: true }) },
    { name: '서버 안내(all)', text: mcp2.taskInstructions('홍길동') },
    { name: '서버 안내(core)', text: mcp2.taskInstructions('홍길동', { toolset: 'core' }) },
  ];
  mcp2.registerTaskTools({ register: (name, def) => out.push({ name: `도구 설명 ${name}`, text: def.description }),
    service: {}, user: { name: 'x' }, wrap: (f) => f, text: (v) => v, actor: () => ({}), agent: () => null, sessionId: () => null });
  out.push({ name: 'agent/CLAUDE.md', text: fs.readFileSync(path.join(root, 'agent', 'CLAUDE.md'), 'utf8') });
  return out;
}
