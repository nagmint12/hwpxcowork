// [hwpx-cowork] 2026-12-28 미리 해 본 편집(dry_run)의 op 원문을 다시 읽는 보기 — read(view='dry_run')(사용자 지시 '요약 뒤 복구 길 만들기').
//   까닭: AI 프로그램이 대화를 요약으로 바꾸면 모델은 자기가 낸 op 원문을 잃는다. 그 뒤 일부만 고치려면(dry_run_id + patch) 원문이 필요해, 12-28 실험에서는 모델이
//   자기 세션 파일을 Bash·python 으로 뒤졌다(명령을 끈 요청에서는 그 길도 없다). op 원문은 서버가 이미 기억하고 있으므로(server/mcp2/dry-run-store.js) 그대로 보여 준다.
//   HWPX(server/mcp2/service.js)와 office(server/office-mcp.js)가 함께 쓴다. 읽기만 한다 — 저장소의 op 를 고치지 않는다.
import { DRY_RUN_LIMITS, lookupDryRun } from './dry-run-store.js';

const LIST_MAX = 10;
const LINE_TEXT = 24;   // 목차 한 줄에 싣는 글 앞부분
const bad = (message) => Object.assign(new Error(message), { code: 'BAD_ARGS', status: 400 });

/** 'op 번호' 글('26' · '3,8-10' · 'all') → 번호 목록(0부터). 범위 밖이면 있는 범위를 알린다 */
export function opNumbers(spec, count) {
  const s = String(spec ?? '').trim(); if (!s) return null;
  if (s === 'all') return [...Array(count).keys()];
  const out = new Set();
  for (const part of s.split(/[\s,]+/).filter(Boolean)) {
    const m = /^(\d{1,4})(?:-(\d{1,4}))?$/.exec(part);
    if (!m) throw bad(`op 번호는 '26'·'3,8-10'·'all' 꼴이다(받은 id: '${s.slice(0, 40)}')`);
    const a = Number(m[1]); const b = Number(m[2] ?? m[1]);
    if (a > b || b >= count) throw bad(`op 번호 ${part} 가 범위 밖이다 — 이 dry_run 의 op 는 0-${count - 1}`);
    for (let i = a; i <= b; i++) out.add(i);
  }
  return [...out].sort((x, y) => x - y);
}
/** 자를 자리 — 그림 글자(대리쌍)의 가운데면 한 칸 앞 */
const wholeChar = (s, at) => (at < s.length && /[\uD800-\uDBFF]/.test(s[at - 1]) ? at - 1 : at);
/** 이어진 번호를 '3,8-10' 꼴로 */
const ranges = (list) => { const out = []; for (const n of list) { const last = out.at(-1); if (last && last[1] === n - 1) last[1] = n; else out.push([n, n]); } return out.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(','); };

/** 목차 한 줄: 번호 · op · 자리 · 글 앞부분 · 크기 */
function indexLine(op, i) {
  const where = ['at', 'after', 'before_ref', 'from', 'table'].map((k) => (op?.[k] == null ? null : typeof op[k] === 'string' ? op[k] : JSON.stringify(op[k]))).find(Boolean);
  const strings = []; const walk = (v, k, depth) => { if (strings.length > 2 || depth > 6) return; if (typeof v === 'string') { if (/^(text|with|caption|title|name|content)$/.test(k) && v.trim()) strings.push(v.trim()); } else if (Array.isArray(v)) v.forEach((x) => walk(x, k, depth + 1)); else if (v && typeof v === 'object') for (const [key, x] of Object.entries(v)) walk(x, key, depth + 1); };
  walk(op, '', 0);
  const t = (strings[0] || '').replace(/\s+/g, ' ');
  return `${i} ${op?.op ?? '?'}${where ? ` · ${String(where).slice(0, 40)}` : ''}${t ? ` · 「${t.length > LINE_TEXT ? `${t.slice(0, LINE_TEXT)}…` : t}」` : ''} · ${JSON.stringify(op).length}자`;
}

/**
 * → { text }. service = 저장소를 가진 쪽(HWPX 서비스 · office 서비스), docId, user.
 * dryRunId 가 없으면 이 문서에서 이 사람이 낸 dry_run 목록(최근 것부터), item(op 번호)이 없으면 목차, 있으면 그 op 의 원문.
 * limit = 한 응답 글자 수, cursor = '<op 번호>:<글자 자리>'(op 하나가 한도보다 길 때 이어 읽기),
 * dryParam·idParam = 이 연결에서 dry_run 번호·op 번호를 주는 칸 이름(HWPX dry_run_id·id, office id·op_numbers)
 */
export function dryRunView(service, docId, { dryRunId = null, item = null, cursor = null, limit = 20000, user = null, dryParam = 'dry_run_id', idParam = 'id' } = {}) {
  const call = "read(view='dry_run'";
  const by = user?.name ?? null; const id = String(dryRunId ?? '').trim();
  if (!id) {
    const now = Date.now();
    const mine = [...(service._dryRunStore?.map.values() || [])].filter((e) => e.docId === String(docId) && (e.by ?? null) === by && now - e.at < DRY_RUN_LIMITS.ttlMs).reverse().slice(0, LIST_MAX);
    if (!mine.length) return { text: '이 문서에 남아 있는 dry_run 이 없다(2시간이 지났거나 서버가 다시 켜졌다) — 저장된 제안은 view=\'proposals\' 로 본다' };
    return { text: [`이 문서의 dry_run ${mine.length}개(최근 것부터) — op 목차는 ${call}, ${dryParam}='dr…')`, ...mine.map((e) => `${e.id} · ${e.rid != null ? `요청 #${e.rid} · ` : ''}op ${e.ops.length}개 · ${Math.max(0, Math.round((now - e.at) / 60000))}분 전${e.committedAt != null ? ' · 저장함' : ''}`)].join('\n') };
  }
  const found = lookupDryRun(service, docId, id, { by, allowCommitted: true });
  if (found.error) throw bad(found.error === 'OTHER_DOC' ? `dry_run_id ${id.slice(0, 20)} 는 다른 문서의 결과입니다` : `dry_run_id ${id.slice(0, 20)} 를 찾지 못했습니다(모르는 id 이거나 2시간이 지났거나 서버가 다시 켜졌습니다) — ${call}) 로 남아 있는 것을 본다`);
  const e = found.entry; const n = e.ops.length;
  const head = `dry_run ${e.id} · ${e.rid != null ? `요청 #${e.rid} · ` : ''}op ${n}개(0-${n - 1})${e.committedAt != null ? ' · 저장함' : ' · 저장 전'}`;
  const again = (more) => `${call}, ${dryParam}='${e.id}', ${more})`;
  const list = opNumbers(item, n);
  if (!list) {
    const lines = e.ops.map(indexLine); const out = []; let size = 0;
    for (const l of lines) { if (size + l.length > limit && out.length) break; out.push(l); size += l.length + 1; }
    return { text: [`${head} — 번호는 patch 의 op 번호. 원문은 ${again(`${idParam}='${n > 1 ? '0-1' : '0'}'`)}`, ...out, ...(out.length < n ? [`…외 ${n - out.length}개`] : [])].join('\n') };
  }
  const parts = []; let size = 0; let rest = [];
  const given = String(cursor ?? '').trim(); const cur = /^(\d{1,4}):(\d{1,9})$/.exec(given);
  if (given && !cur) throw bad(`cursor 는 앞 응답이 준 '<op 번호>:<글자 자리>' 꼴이다(받은 cursor: '${given.slice(0, 20)}') — 처음부터 읽으려면 cursor 를 뺀다`);
  const start = cur ? list.indexOf(Number(cur[1])) : 0; if (cur && start < 0) throw bad(`cursor '${String(cursor).slice(0, 20)}' 가 이 ${idParam} 의 op 번호와 맞지 않는다`);
  let tail = '';
  for (let k = start; k < list.length; k++) {
    const i = list[k]; const json = JSON.stringify(e.ops[i]); const from = cur && k === start ? Number(cur[2]) : 0; const room = limit - size;
    if (from && from >= json.length) throw bad(`cursor 의 글자 자리 ${from} 이 op ${i} 의 길이(${json.length}자)를 넘는다`);
    if (parts.length && json.length > room) { rest = list.slice(k); break; }
    const cut = json.slice(from, wholeChar(json, from + Math.max(1000, room))); parts.push(`[${i}]${from ? ` (${from + 1}번째 글자부터)` : ''} ${cut}`); size += cut.length;
    if (from + cut.length < json.length) { tail = `…op ${i} 이어 읽기: ${again(`${idParam}='${ranges(list.slice(k))}', cursor='${i}:${from + cut.length}'`)}`; break; }
  }
  if (rest.length) tail = `…남은 op ${ranges(rest)}: ${again(`${idParam}='${ranges(rest)}'`)}`;
  return { text: [`${head} — 일부만 고치기: edit({dry_run_id:'${e.id}', patch:[{op:번호, set|merge:{…}}]})`, ...parts, ...(tail ? [tail] : [])].join('\n') };
}
