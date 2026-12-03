// MCP 도구 목록의 입력 스키마 줄이기(2026-12-03 — MCP 는 v3 하나, 예전 server/lean.js 에서 이것만 옮겼다. 얇은 흐름(lean) 자체는 지웠다 —
// 사본 backups/mcp-v3-only_2026-12-03/server/lean.js). 서버(server/mcp.js — v3 도구 목록)와 API 실행기(server/api-mcp-tools.js — 모델에 넘기는 쪽)가 같은 함수를 쓴다.

/**
 * 도구 입력 스키마(JSON Schema)에서 'null 허용' 가지를 접고(anyOf [X, null] → X, type [T, 'null'] → T) 값 범위(최소·최대·길이)를 뺀다.
 * 선택 속성은 생략하면 되므로 모델에게 null 가지는 글자 수만 늘린다(서식 속성 하나마다 두 번 적힌다). 범위는 받는 쪽 zod 가 검사해 틀리면 오류 글로
 * 알려 준다(무늬 pattern·고를 값 enum·필수 required 는 남긴다). 서버 검사는 바뀌지 않는다.
 */
const SCHEMA_BOUNDS = new Set(['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'minLength', 'maxLength', 'maxItems']);
export function compactToolSchema(node) {
  if (Array.isArray(node)) return node.map(compactToolSchema);
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === '$schema' || SCHEMA_BOUNDS.has(key)) continue;
    // 빈 스키마({} = 무엇이든)는 true 로 적는다 — 같은 뜻이고, 빈 스키마에 type 을 지어 붙이는 클라이언트가 있다(edit 의 ops 항목)
    if (key === 'additionalProperties' && value && typeof value === 'object' && !Array.isArray(value) && !Object.keys(value).length) { out.additionalProperties = true; continue; }
    if (key === 'properties' && value && typeof value === 'object') { out.properties = Object.fromEntries(Object.entries(value).map(([name, item]) => [name, compactToolSchema(item)])); continue; }
    out[key] = compactToolSchema(value);
  }
  if (Array.isArray(out.type) && out.type.includes('null')) {
    const rest = out.type.filter((t) => t !== 'null');
    if (rest.length === 1) out.type = rest[0]; else if (rest.length) out.type = rest;
  }
  if (Array.isArray(out.anyOf) && out.anyOf.some((x) => x?.type === 'null')) {
    const rest = out.anyOf.filter((x) => x?.type !== 'null');
    if (rest.length === 1) { const { anyOf, ...siblings } = out; return { ...rest[0], ...siblings }; }
    if (rest.length) out.anyOf = rest;
  }
  return out;
}
