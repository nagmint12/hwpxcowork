// 목적: PPT 를 만드는 AI 가 처음 받는 두 안내(실행기 지침 · /mcp/pptx 서버 안내)에 글자 크기 기본(되도록 1pt, 필요하면 0.5pt)이 있고, 권하는 글일 뿐 Word·Excel 이나 도구 설명에는 붙지 않는지 지킨다
import test from 'node:test';
import assert from 'node:assert/strict';
import { officeSystemInstructions, PPTX_FONT_SIZE_NOTE } from '../server/office-agent-prompt.js';
import { officeMcpInstructions } from '../server/office-mcp.js';

test('PPT 글자 크기 기본: 실행기 지침과 MCP 서버 안내에 같은 글이 한 번씩, Word·Excel 에는 없다', () => {
  const user = { name: '시험' }; const count = (s) => s.split(PPTX_FONT_SIZE_NOTE).length - 1;
  assert.deepEqual([count(officeSystemInstructions({ kind: 'pptx' })), count(officeSystemInstructions({ kind: 'pptx' }, { web: false })), count(officeMcpInstructions('pptx', user))], [1, 1, 1]);
  for (const kind of ['docx', 'xlsx']) assert.deepEqual([count(officeSystemInstructions({ kind })), count(officeMcpInstructions(kind, user))], [0, 0], kind);
  // 권하는 글: '기본:' 갈래이고, 지시·기관 서식·기존 글의 크기는 소수여도 그대로 따른다고 밝힌다
  assert.match(PPTX_FONT_SIZE_NOTE, /^기본: .*되도록 1pt 단위.*0\.5pt 단위.*지시·기관 서식·이 덱의 기존 글이 정한 크기는 14\.6pt 같은 값이라도 그대로/); assert.doesNotMatch(PPTX_FONT_SIZE_NOTE, /금지|경고|않는다|반드시/);
});
