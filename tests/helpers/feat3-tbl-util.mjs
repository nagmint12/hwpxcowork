// MCP v3 시험 받침(2026-12-03 — 예전 v1 도구로 몰던 기능 시험을 v3 로 옮기며): edit 영수증의 제안 번호 펼치기, 웹 REST 로 제안 꺼내기, 요청 내용(brief) REST.
//   const rc = await m.edit(docId, ops, { rid, attempt: 1 }); assertSaved(rc);
//   const [p] = await proposalsOf(srv.api('a'), docId, receiptPids(rc));
import assert from 'node:assert/strict';

/** 영수증(saved 의 pid · 줄인 pids:'12-15,17' · structure.pid)의 제안 번호를 차례대로 */
export function receiptPids(rc) {
  const out = [];
  const add = (s) => {
    for (const part of String(s).split(',')) {
      const [a, b] = part.split('-').map(Number);
      if (!Number.isInteger(a)) continue;
      for (let k = a; k <= (Number.isInteger(b) ? b : a); k++) out.push(k);
    }
  };
  for (const x of rc?.saved || []) { if (Number.isInteger(x.pid)) out.push(x.pid); else if (x.pids) add(x.pids); }
  if (rc?.structure?.pid != null) out.push(rc.structure.pid);
  return out;
}

/** 이 호출이 저장됐는가(failed 없음) — 영수증 그대로 돌려준다 */
export function assertSaved(rc, msg = '') {
  assert.ok(rc && typeof rc === 'object', `영수증이 JSON 이 아닙니다: ${rc}`);
  assert.ok(!rc.failed?.length, `${msg} 저장 실패: ${JSON.stringify(rc).slice(0, 1500)}`);
  assert.ok((rc.saved?.length || 0) + (rc.structure ? 1 : 0) > 0, `${msg} 저장된 것이 없습니다: ${JSON.stringify(rc).slice(0, 800)}`);
  return rc;
}

/** 웹 REST 의 제안 목록에서 그 번호들(차례대로) */
export async function proposalsOf(api, docId, pids) {
  const all = await api(`/api/docs/${encodeURIComponent(docId)}/proposals`);
  return pids.map((pid) => all.find((p) => p.pid === pid));
}

/** 요청 내용(task 와 같은 JSON — 맡지 않는다): GET /api/docs/:id/requests/:rid/brief */
export async function briefRest(srv, who, docId, rid, session = 'briefRestSession1') {
  const r = await fetch(`${srv.base}/api/docs/${encodeURIComponent(docId)}/requests/${rid}/brief`, { headers: { Authorization: `Bearer ${srv.tokens[who]}`, 'X-Hwpx-Agent-Session': session } });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw Object.assign(new Error(data?.message || `HTTP ${r.status}`), { code: data?.error, status: r.status });
  return data;
}
