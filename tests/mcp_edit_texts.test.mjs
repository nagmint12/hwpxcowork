// 목적: edit 의 글 칸 texts({t:번호})가 글을 ops 에 바로 적은 호출과 같은 결과를 내고, 번호가 어긋나면 저장하지 않으며 그 글만 다시 받아 이어지는지 지킨다(모델을 부르지 않는다)
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import path from 'node:path';
import JSZip from 'jszip';
import { claudeMcpPrompt } from '../server/claude-cli-ai.js';
import { AiProposer } from '../server/ai.js';
import { apiTaskPromptV2, CLAUDE_TEXTS_NOTE } from '../server/editor-instructions.js';
import { splitTexts, parseTsv, editTexts, textRef } from '../server/mcp2/edit-texts.js';

const root = path.resolve(import.meta.dirname, '..');
const REPORT = path.join(root, 'tutorial', 'AI 활용 심화 — 연습 보고서.hwpx');
const BLANK = path.join(root, 'server', 'templates', 'blank.hwpx');

test('글 모음 나누기: 번호 줄 · CRLF · 글 안의 빈 줄 · 두 번 나온 번호 · 앞에 붙은 글', () => {
  const a = splitTexts('=== 1\r\n첫 글\r\n\r\n둘째 문단\r\n\r\n=== 2 ===\n  들여 쓴 글\n');
  assert.deepEqual([...a.map], [[1, '첫 글\n\n둘째 문단'], [2, '  들여 쓴 글']]); assert.equal(a.stray, ''); assert.equal(a.dups.size, 0);
  const b = splitTexts('머리\n=== 1\n가\n=== 1\n나'); assert.equal(b.stray, '머리'); assert.deepEqual([...b.dups], [1]);
  assert.equal(splitTexts('=== 1\n식은 a === 2 이다').map.get(1), '식은 a === 2 이다', '줄 가운데의 === 는 글이다');
  // 검증에서 나온 결함(12-28): 끝 빈칸을 떼어 낱말이 붙던 것
  assert.equal(splitTexts('=== 1\n굵은 말 \n\n=== 2\n보통').map.get(1), '굵은 말 ');
});

// 2026-12-30 사용자 결정: 구분 줄과 헷갈리는 글은 texts 가 아니라 배열에 바로 적는다(SQL 의 값 묶기처럼 — 배열의 글은 나누지 않는다).
// 0.9.9 결함: '\=== 가' 의 역슬래시가 알림 없이 빠졌고 '\=== 3' 은 부호인지 원문인지 가릴 수 없었다
test('구분 줄과 헷갈리는 글: 번호가 아닌 줄은 적은 그대로, 번호 줄 꼴은 벗기지도 저장하지도 않고 배열에 바로 적게 한다', () => {
  for (const line of ['\\=== 가', '\\===', '\\\\=== 제목 ===', '\\====', '\\=== 3 장', '\\=== 1234567', ' \\=== 3', ' === 3', '=== 가', '===', '=== 3.', '=== /1', '\\']) {
    const r = splitTexts('=== 1\n앞\n' + line + '\n뒤'); assert.equal(r.map.get(1), '앞\n' + line + '\n뒤'); assert.deepEqual([r.unsure.size, r.dups.size, r.stray], [0, 0, ''], line);
  }
  const at = (texts, ops = [{ op: 'insert', text: { t: 1 } }]) => { const box = editTexts(texts); const out = box.fill(ops); return { out, errors: box.check(out) }; };
  for (const line of ['\\=== 3', '\\\\=== 3', '\\=== 3 ===', '\\===1']) {
    const { out, errors } = at('=== 1\n앞\n' + line + '\n뒤'); assert.deepEqual(out[0].text, { t: 1 }, '글을 넣지 않고 남긴다'); assert.equal(errors.length, 1); assert.equal(errors[0].index, 0); assert.ok(errors[0].error.includes('「' + line + '」') && /patch 로 그 글의 자리에 바로 적는다/.test(errors[0].error), errors[0].error);
  }
  // 배열에 바로 적은 글은 무엇이 들어 있어도 나누지 않는다
  const raw = '=== 1\n\\=== 2\n=== 3\n\n'; const mixed = at('=== 1\n보통 글', [{ op: 'insert', text: raw }, { op: 'insert', text: { t: 1 } }]); assert.deepEqual(mixed, { out: [{ op: 'insert', text: raw }, { op: 'insert', text: '보통 글' }], errors: [] });
  // 본문의 '=== 3' 때문에 번호가 겹치면 그 앞 글들도 잘렸을 수 있어 넣지 않는다 — 3번만 다시 받아 잘린 글이 저장되지 않게
  const twice = at('=== 1\n앞\n=== 3\n뒤\n=== 2\n둘\n=== 3\n셋', [1, 2, 3].map((n) => ({ op: 'insert', text: { t: n } }))); assert.deepEqual(twice.out.map((o) => o.text), [{ t: 1 }, { t: 2 }, { t: 3 }]); assert.match(twice.errors[0].error, /1번 글은 두 번 있는 '=== 3' 줄 앞에서 잘렸을 수 있다/);
  assert.deepEqual(at('=== 1\n가\n=== 2\n나\n=== 1\n다', [{ op: 'insert', text: { t: 2 } }]).out[0].text, { t: 2 }); assert.equal(at('=== 4\n멀쩡\n=== 1\n가\n=== 2\n나\n=== 2\n다', [{ op: 'insert', text: { t: 4 } }]).out[0].text, '멀쩡', '겹친 줄 바로 앞이 아닌 글은 그대로 쓴다');
  // 가리키는 op 가 없는 번호는 본문의 줄일 수 있다 — 어느 글이 거기서 잘렸는지 알린다(이어진 남는 번호는 그 앞의 쓰는 글 하나)
  const loose = at('=== 1\n앞\n=== 7\n중간\n=== 8\n뒤\n=== 2\n둘', [1, 2].map((n) => ({ op: 'insert', text: { t: n } }))); assert.equal(loose.errors.length, 1); assert.match(loose.errors[0].error, /7·8번 글을 가리키는 op 가 없어.*본문에 있는 줄이면 1번 글이 거기서 잘린 것이다.*버릴 글일 때만/);
  // 줄을 마구 섞은 글 3,000개: 저장되는 글은 원문과 한 글자도 다르지 않고, 다를 수 있는 것은 모두 걸린다(끝 빈 줄만 예외 — 배열에 적을 몫)
  let seed = 20261230; const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); }; let kept = 0; let held = 0;
  const LINES = ['', ' ', '글', '굵은 말 ', '=== 1', '=== 2 ===', '===3', '=== 9', '\\=== 1', '\\\\=== 2', '\\=== 가', '\\===', '\\', '가\t"나 ""다"""', '식은 a === 2 이다'];
  for (let i = 0; i < 3000; i++) {
    const src = [1, 2, 3].map(() => Array.from({ length: 1 + rnd(4) }, () => LINES[rnd(rnd(3) ? 4 : LINES.length)]).join('\n').replace(/(?:\n *)+$/, '')); if (src.some((x) => !x)) continue;
    const { out, errors } = at(src.map((x, k) => '=== ' + (k + 1) + '\n' + x).join(rnd(2) ? '\n' : '\n\n'), [1, 2, 3].map((n) => ({ op: 'insert', text: { t: n } }))); if (errors.length) { held++; assert.ok(src.some((x) => /^\\*===[ \t]*\d/m.test(x)), '걸릴 까닭이 없는 글: ' + JSON.stringify(src)); continue; }
    kept++; assert.deepEqual(out.map((o) => o.text), src);
  }
  assert.ok(kept > 500 && held > 300, kept + '·' + held);
});

test('가리키는 꼴과 TSV: {t:n} 만 받고, rows·values 자리는 표로 푼다', () => {
  assert.equal(textRef({ t: 1 }), 1); assert.equal(textRef({ t: '2' }), 2); assert.equal(textRef({ t: 1, x: 1 }), null); assert.equal(textRef('t'), null);
  assert.deepEqual(parseTsv('구분\t"가 ""나""\n다"\n합계\t'), [['구분', '가 "나"\n다'], ['합계', '']]);
  // 칸 전체를 감싼 따옴표만 벗긴다 — 뒤에 글이 있거나 닫지 않은 칸은 글자 그대로
  assert.deepEqual(parseTsv('"가" 등급\t나\n"다 등급\t라\n마\t'), [['"가" 등급', '나'], ['"다 등급', '라'], ['마', '']]); assert.deepEqual(parseTsv(''), [['']]);
  const box = editTexts('=== 1\n가\t나\n1\t2\n=== 2\n글'); const ops = [{ op: 'table', rows: { t: 1 }, caption: { t: 2 } }];
  const out = box.fill(ops); assert.deepEqual(out, [{ op: 'table', rows: [['가', '나'], ['1', '2']], caption: '글' }]); assert.deepEqual(box.check(out), []);
  assert.deepEqual(ops[0].rows, { t: 1 }, '받은 값은 바꾸지 않는다');
  // [2026-12-29] 행마다 글 한 덩이({t} 하나 = 그 글의 줄들), 칸 자리의 {t} 는 칸 글 그대로 — 없는 번호는 남겨 알린다
  const rowsBox = editTexts('=== 1\n가\t나\n=== 2\n1\t2\n3\t4\n=== 3\n탭\t든 칸'); const mixed = [{ op: 'table', rows: [{ t: 1 }, { t: 2 }, ['끝', { t: 3 }]] }];
  const filled = rowsBox.fill(mixed); assert.deepEqual(filled[0].rows, [['가', '나'], ['1', '2'], ['3', '4'], ['끝', '탭\t든 칸']]); assert.deepEqual(rowsBox.check(filled), []);
  const lack = editTexts('=== 1\n가\t나'); const part = lack.fill([{ op: 'table', rows: [{ t: 1 }, { t: 7 }] }]); assert.deepEqual(part[0].rows, [['가', '나'], { t: 7 }]); assert.match(JSON.stringify(lack.check(part)), /7번 글이 없다/);
});

test('임시 서버: texts 로 낸 edit = 글을 바로 적은 edit, 번호가 어긋나면 저장하지 않고 그 글만 받아 이어진다', { timeout: 120000 }, async (t) => {
  const srv = await startServer({ ai: 'mock' }); t.after(() => srv.stop());
  const m = await connectV3(srv, 'a', { agent: 'Claude' }); t.after(() => m.close());
  const make = async () => (await uploadDoc(srv.base, srv.tokens.a, REPORT)).id;
  const probe = await make(); const text = await m.read(probe);
  const lines = String(text).split('\n').map((l) => /^\[(s\d+\/p\d+)\] ?(.{25,})$/.exec(l)).filter(Boolean); assert.ok(lines.length >= 2, '글이 든 문단');
  const [A, B] = [lines[0][1], lines.at(-1)[1]];
  const long = '새로 쓴 문단입니다. "따옴표"와 숫자 12.5%, 줄 끝까지 그대로 들어가야 합니다.';
  const plain = [{ op: 'replace', at: A, whole: true, with: long }, { op: 'insert', after: B, paragraphs: [{ text: '첫째 새 문단' }, { text: '둘째 새 문단' }] }, { op: 'table', after: B, rows: [['구분', '값'], ['가나', '1,000'], ['다라', '2,000']], caption: '시험 표' }];
  const refs = [{ op: 'replace', at: A, whole: true, with: { t: 1 } }, { op: 'insert', after: B, paragraphs: [{ text: { t: 2 } }, { text: { t: 3 } }] }, { op: 'table', after: B, rows: { t: 4 }, caption: '시험 표' }];
  const texts = `=== 1\n${long}\n=== 2\n첫째 새 문단\n=== 3\n둘째 새 문단\n=== 4\n구분\t값\n가나\t1,000\n다라\t2,000\n`;
  const shown = async (id) => { const p = await m.read(id, { view: 'proposals' }); return JSON.stringify(p).replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '').replaceAll(id, 'DOC'); };
  const d1 = await make(); const r1 = await m.edit(d1, plain); assert.ok(!r1.failed?.length, JSON.stringify(r1.failed));
  const d2 = await make(); const r2 = await m.call('edit', { doc_id: d2, ops: refs, texts }); assert.ok(!r2.failed?.length, JSON.stringify(r2.failed));
  assert.equal(r2.saved.length, r1.saved.length); assert.equal(await shown(d2), await shown(d1));

  // 없는 번호 → 아무것도 저장하지 않는다 → 같은 dry_run_id 에 그 글만 주면 저장된다
  const d3 = await make(); const bad = await m.call('edit', { doc_id: d3, ops: refs, texts: texts.replace(/=== 3\n.*\n/, '') });
  assert.equal(bad.saved.length, 0); assert.equal(bad.failed[0].op, 1); assert.match(bad.failed[0].error, /3번 글이 없다/); assert.ok(bad.dry_run_id);
  const fixed = await m.call('edit', { doc_id: d3, dry_run_id: bad.dry_run_id, texts: '=== 3\n둘째 새 문단' });
  assert.ok(!fixed.failed?.length, JSON.stringify(fixed.failed)); assert.equal(await shown(d3), await shown(d1));

  // 쓰지 않은 번호 · 두 번 적힌 번호 · 앞에 붙은 글 · texts 없이 가리키기 → 저장하지 않는다
  const d4 = await make();
  for (const [tx, re] of [[`${texts}=== 9\n남는 글`, /9번 글을 가리키는 op 가 없어/], [`${texts}=== 2\n다른 글`, /2번 글이 두 번/], [`앞글\n${texts}`, /줄 앞에 글이 있다/], [texts.replace(long, ''), /1번 글이 비어 있다/], [undefined, /1번 글이 없다/]]) {
    const r = await m.call('edit', { doc_id: d4, ops: refs, ...(tx ? { texts: tx } : {}) }); assert.equal(r.saved.length, 0); assert.match(JSON.stringify(r.failed), re);
  }
  // 남는 번호는 뜻을 확인한 뒤 dry_run_id 로 그대로 저장할 수 있다
  const extra = await m.call('edit', { doc_id: d4, ops: refs, texts: `${texts}=== 9\n남는 글` }); const kept = await m.call('edit', { doc_id: d4, dry_run_id: extra.dry_run_id });
  assert.ok(!kept.failed?.length, JSON.stringify(kept.failed)); assert.equal(await shown(d4), await shown(d1));

  // 나중에 채운 글은 저장한 뒤의 다시 내기에서도 그대로다 — 같은 번호로 다른 op 를 고쳐도 덮이지 않는다
  const again = await m.call('edit', { doc_id: d3, dry_run_id: bad.dry_run_id, patch: [{ op: 0, merge: { with: { t: 3 } } }], texts: '=== 3\n다시 고친 글' });
  assert.ok(!again.failed?.length, JSON.stringify(again.failed)); const seen = await shown(d3); assert.ok(seen.includes('다시 고친 글') && seen.includes('둘째 새 문단'), seen.slice(0, 1500));
  // 아직 비어 있는 자리의 번호를 patch 가 다른 글에 쓰면 저장하지 않는다
  const d6 = await make(); const gap = await m.call('edit', { doc_id: d6, ops: refs, texts: texts.replace(/=== 3\n.*\n/, '') });
  const clash = await m.call('edit', { doc_id: d6, dry_run_id: gap.dry_run_id, patch: [{ op: 0, merge: { with: { t: 3 } } }], texts: '=== 3\n다른 글' }); assert.equal(clash.saved.length, 0); assert.match(JSON.stringify(clash.failed), /다른 번호를 쓴다/);

  // patch 의 set·merge 도 같은 꼴을 받는다
  const d5 = await make(); const dry = await m.call('edit', { doc_id: d5, ops: refs, texts: texts.replace(long, '초안 글'), dry_run: true }); assert.ok(!dry.failed?.length, JSON.stringify(dry.failed));
  const patched = await m.call('edit', { doc_id: d5, dry_run_id: dry.dry_run_id, patch: [{ op: 0, merge: { with: { t: 1 } } }], texts: `=== 1\n${long}` });
  assert.ok(!patched.failed?.length, JSON.stringify(patched.failed)); assert.equal(await shown(d5), await shown(d1));
});

/**
 * 내려받은 HWPX 의 파일 모두 { '<보기>:<파일>': 내용 }. 저장할 때마다 새로 뽑는 값만 고정한다 — 표·메모 필드의 난수 id(차례 번호로 바꿔 짝은 남는다)와 메모·변경 추적의 시각(작업 기록 메모의 상태·이력 줄은 분까지 적는다).
 * 배열끼리 견준 대조군이 같아야 이 고정이 충분한 것이고, 글을 한 글자 바꾼 대조군은 달라야 한다
 */
const steady = (xml) => { const ids = new Map(); const no = (v) => { if (!ids.has(v)) ids.set(v, 'R' + (ids.size + 1)); return ids.get(v); };
  return xml.replace(/(<hp:(?:fieldBegin|tbl) id=|\bfieldid=|\bbeginIDRef=)"(\d+)"/g, (_, k, v) => k + '"' + no(v) + '"').replace(/(MEMO\/\d+\/\d+\/)\d+\/\d+\//g, '$1T/').replace(/(?<=상태: [^<]*)\d\d-\d\d \d\d:\d\d|(?<=이력: [^<]*)\d\d:\d\d/g, 'TIME').replace(/\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?Z/g, 'TIME'); };
async function savedHwpx(srv, id) {
  const A = srv.api('a'); for (const p of (await A('/api/docs/' + id + '/proposals')).filter((x) => x.status === 'pending')) await A('/api/docs/' + id + '/proposals/' + p.pid + '/apply', { method: 'POST', body: {} });
  const out = {}; for (const kind of ['tracked', 'final']) { const zip = await JSZip.loadAsync(await A('/api/docs/' + id + '/file?kind=' + kind)); for (const name of Object.keys(zip.files).filter((n) => !zip.files[n].dir).sort()) { const b = await zip.file(name).async('nodebuffer'); out[kind + ':' + name] = /\.(?:xml|hpf)$/.test(name) ? steady(b.toString('utf8')) : b.toString('base64'); } }
  return out;
}
/** 본문 XML 의 문단마다 글(메모 글은 뺀다). 문단 안 줄바꿈은 ⏎ */
const paragraphsOf = (files) => { const xml = files['final:Contents/section0.xml'].replace(/<hp:fieldBegin [\s\S]*?<\/hp:fieldBegin>/g, ''); return [...xml.matchAll(/<hp:p [\s\S]*?(?=<hp:p |<\/hs:sec>)/g)].map((p) => [...p[0].matchAll(/<hp:t(?:\/>|>([\s\S]*?)<\/hp:t>)/g)].map((x) => x[1] ?? '').join('').replaceAll('<hp:lineBreak/>', '⏎').replaceAll('&quot;', '"')); };

test('저장한 HWPX: 배열로 적은 글과 texts 로 적은 글의 파일이 모두 같고, 구분 줄과 헷갈리는 글은 배열로만 원문 그대로 들어간다', { timeout: 240000 }, async (t) => {
  const srv = await startServer({ ai: 'mock' }); t.after(() => srv.stop()); const m = await connectV3(srv, 'a', { agent: 'Claude' }); t.after(() => m.close());
  const upload = async (file = BLANK) => (await uploadDoc(srv.base, srv.tokens.a, file, '비교.hwpx')).id; const okay = (r) => { assert.ok(!r.failed?.length, JSON.stringify(r.failed)); return r; };
  const save = async (args, { file = BLANK, then = null } = {}) => { const id = await upload(file); let r = okay(await m.call('edit', { doc_id: id, ...args, ...(then ? { dry_run: true } : {}) })); if (then) r = okay(await m.call('edit', { doc_id: id, dry_run_id: r.dry_run_id, ...then })); assert.ok(r.saved.length); return savedHwpx(srv, id); };
  const same = (a, b, what) => { assert.deepEqual(Object.keys(b), Object.keys(a), what); const off = Object.keys(a).filter((k) => a[k] !== b[k]); const k = off[0]; let i = 0; while (k && a[k][i] === b[k][i]) i++; assert.deepEqual(off, [], what + ' — 다른 파일' + (k ? ': ' + a[k].slice(Math.max(0, i - 80), i + 80) + ' ↔ ' + b[k].slice(Math.max(0, i - 80), i + 80) : '')); };
  const one = (x) => [{ op: 'insert', after: 's0/p0', paragraphs: [{ text: x }] }];
  // 대조군: 배열 ↔ 배열은 같고, 한 글자가 다르면 다르다(시각·난수 고정이 글의 차이를 가리지 않는다)
  const base = await save({ ops: one('\\=== 가') }); same(base, await save({ ops: one('\\=== 가') }), '대조군'); assert.notEqual((await save({ ops: one('=== 가') }))['final:Contents/section0.xml'], base['final:Contents/section0.xml']);

  const PLAIN = '앞 글\n\\=== 가\n\\\\=== 나\n=== 다 ===\n\n뒷 글'; const RISKY = '앞 글\n=== 3\n\\=== 3\n\\\\=== 3\n\n끝 글\n\n';
  const where = {
    '문단 넣기': one, '문단 바꾸기': (x) => [{ op: 'replace', at: 's0/p0', whole: true, with: x }], '표 칸': (x) => [{ op: 'table', after: 's0/p0', rows: [['구분', '값'], ['가', x]] }], '메모': (x) => [{ op: 'memo', at: 's0/p0', text: x }],
    '서식 조각': (x) => [{ op: 'insert', after: 's0/p0', paragraphs: [{ runs: [{ text: '굵은 말 ', char: { bold: true } }, { text: x.t ? x : x.replaceAll('\n', ' ') }] }] }],
  };
  for (const [name, op] of Object.entries(where)) { const src = name === '서식 조각' ? '\\=== 가 끝 빈칸 ' : PLAIN; same(await save({ ops: op(src) }), await save({ ops: op({ t: 1 }), texts: '=== 1\n' + src + '\n\n' }), name); }
  // 배열로 적은 위험한 글은 저장된 문단이 원문과 같다. 끝 빈 줄은 한 문단 글에서만 줄바꿈으로 남는다(여러 문단 글의 끝 빈 줄은 0.9.9 의 배열도 뗀다 — test-lab 실행 2170)
  const hard = paragraphsOf(await save({ ops: one(RISKY) })); const from = hard.indexOf('앞 글'); assert.deepEqual(hard.slice(from, from + 6), ['앞 글', '=== 3', '\\=== 3', '\\\\=== 3', '', '끝 글']); assert.ok(paragraphsOf(await save({ ops: one('한 문단\n\n') })).includes('한 문단⏎⏎'));

  // 섞어 쓰기: 위험한 글만 배열에, 나머지는 texts 에 — 모두 배열로 낸 것과 같다(바꾸기·까닭·문단·표, 미리 해 본 뒤 저장, CRLF)
  const rows = [['구분', '설명'], ['\\=== 가', '큰 "따옴표"\n둘째 줄'], ['끝', '']]; const tsv = '구분\t설명\n\\=== 가\t"큰 ""따옴표""\n둘째 줄"\n끝\t'; const file = REPORT;
  const ops = (a, b, c, d) => [{ op: 'replace', at: 's0/p0', whole: true, with: a, reason: b }, { op: 'insert', after: 's0/p1', paragraphs: [{ text: c }, { text: '보통 문단' }] }, { op: 'table', after: 's0/p1', rows: d, caption: '비교 표' }];
  const refs = ops({ t: 1 }, { t: 2 }, RISKY, { t: 4 }); const texts = '=== 1\n' + PLAIN + '\n\n=== 2\n까닭\n\n=== 4\n' + tsv + '\n'; const full = await save({ ops: ops(PLAIN, '까닭', RISKY, rows) }, { file });
  same(full, await save({ ops: refs, texts }, { file }), '섞어 쓰기'); same(full, await save({ ops: refs, texts: texts.replaceAll('\n', '\r\n') }, { file }), 'CRLF'); same(full, await save({ ops: refs, texts }, { file, then: {} }), 'dry_run 뒤 저장');

  // 위험한 글을 texts 로 내면 저장하지 않고, 같은 dry_run_id 에 그 글만 patch 로 바로 적으면 배열로 낸 것과 같아진다
  const all = '=== 1\n' + PLAIN + '\n=== 2\n까닭\n=== 3\n' + RISKY + '=== 4\n' + tsv; const slash = all.replace('앞 글\n=== 3\n', '앞 글\n');
  for (const [what, tx] of [['번호가 겹침', all], ['역슬래시 번호 줄', slash.replace('끝 글\n\n', '끝 글\n')]]) {
    const id = await upload(file); const bad = await m.call('edit', { doc_id: id, ops: ops({ t: 1 }, { t: 2 }, { t: 3 }, { t: 4 }), texts: tx }); assert.equal(bad.saved.length, 0, what); assert.match(JSON.stringify(bad.failed), /patch 로 그 글의 자리에 바로 적는다/, what);
    const half = await m.call('edit', { doc_id: id, dry_run_id: bad.dry_run_id }); assert.equal(half.saved.length, 0, what + ': 고치지 않고 그대로 저장할 수 없다');
    okay(await m.call('edit', { doc_id: id, dry_run_id: bad.dry_run_id, patch: [{ op: 1, paragraph: 0, merge: { text: RISKY } }], ...(what === '번호가 겹침' ? { texts: '=== 2\n까닭' } : {}) })); same(full, await savedHwpx(srv, id), what);
  }
  // 표 전체를 texts 로 냈다가 거절되면 안내대로 칸 배열을 그 자리에 적는다
  { const cells = [['=== 3', '\\=== 3'], ['앞\n=== 3\n뒤', '값']]; const id = await upload(); const bad = await m.call('edit', { doc_id: id, ops: [{ op: 'table', after: 's0/p0', rows: { t: 1 } }], texts: '=== 1\n=== 3\t\\=== 3\n"앞\n\\=== 3\n뒤"\t값' }); assert.equal(bad.saved.length, 0); assert.match(JSON.stringify(bad.failed), /표의 rows·values 는 \[\[칸 글,…\],…\]/);
    okay(await m.call('edit', { doc_id: id, dry_run_id: bad.dry_run_id, patch: [{ op: 0, merge: { rows: cells } }] })); same(await save({ ops: [{ op: 'table', after: 's0/p0', rows: cells }] }), await savedHwpx(srv, id), '표 전체'); }
  // 표의 행 고치기에서도 까닭과 길을 알린다
  const id = await upload(); const dry = okay(await m.call('edit', { doc_id: id, dry_run: true, ops: [{ op: 'table', after: 's0/p0', rows: [['가', '나'], ['1', '2']] }] })); const row = await m.call('edit', { doc_id: id, dry_run_id: dry.dry_run_id, patch: [{ op: 0, row: 1, set: { t: 5 } }], texts: '=== 5\n"앞\n\\=== 3\n뒤"\t나' }); assert.equal(row.saved.length, 0); assert.match(JSON.stringify(row.failed), /그런 줄이 든 글은 이 자리에 바로 적습니다/);
});

test('요청 끝내기: ops 없이 texts 와 done 만 온 호출은 완료로 처리하지 않는다', { timeout: 60000 }, async (t) => {
  const srv = await startServer({ ai: 'mock' }); t.after(() => srv.stop());
  const m = await connectV3(srv, 'a', { agent: 'Claude' }); t.after(() => m.close());
  const id = (await uploadDoc(srv.base, srv.tokens.a, REPORT)).id;
  const req = (await srv.api('a')(`/api/docs/${id}/requests`, { method: 'POST', body: { route: 'queue', kind: 'instruct', instruction: '고쳐 줘', target: { scope: 'document', ref: 's0/p0' } } })).request;
  await m.task(id, req.rid);
  const r = await m.call('edit', { doc_id: id, request_id: req.rid, expected_attempt: 1, ops: [], texts: '=== 1\n잃으면 안 되는 글', done: '끝' });
  assert.equal(r.saved.length, 0); assert.match(JSON.stringify(r.failed), /가리키는 op 가 없어/); assert.ok(!r.completed);
});

// [hwpx-cowork] 2026-12-29 네 경로 실험 1라운드 — Claude Code 가 표의 한 행을 {op, row:1, set:{t:11}}(탭으로 나눈 글)로 고치려다 '배열이 아니다'로 거절됐다. 새 표의 rows:{t} 와 같은 뜻이라 받는다
test('미리 해 본 표의 행 고치기: 행 하나·더하는 행들을 글 한 덩이(TSV)로 — 배열로 준 것과 같고, 칸 수가 다르거나 글이 없으면 알린다', { timeout: 60000 }, async (t) => {
  const srv = await startServer({ ai: 'mock' }); t.after(() => srv.stop()); const m = await connectV3(srv, 'a', { agent: 'Claude' }); t.after(() => m.close());
  const make = async () => { const id = (await uploadDoc(srv.base, srv.tokens.a, REPORT)).id; const at = /\[(s\d+\/p\d+)\]/.exec(String(await m.read(id)))[1]; const r = await m.call('edit', { doc_id: id, dry_run: true, ops: [{ op: 'table', after: at, rows: [['분석 결과', '시사점', '과제'], ['가', '나', '다'], ['라', '마', '바']] }] }); assert.ok(!r.failed?.length, JSON.stringify(r.failed)); return { id, dry: r.dry_run_id }; };
  const rowsOf = async (id, dry) => { const v = String(await m.read(id, { view: 'text', dry_run_id: dry })); const at = v.indexOf('분석 결과\t'); return at < 0 ? [] : v.slice(at).split('\n').slice(0, 5); };
  const patchA = [{ op: 0, row: 1, set: ['학습 시간이 길수록 높음', '꾸준한 학습 지원', 'AI 기초 교육'] }, { op: 0, after_row: 2, add: [['더한 줄 1', '나', ''], ['끝 줄 2', '"따옴표"', '다']] }];
  const a = await make(); const ra = await m.call('edit', { doc_id: a.id, dry_run: true, dry_run_id: a.dry, patch: patchA }); assert.ok(!ra.failed?.length, JSON.stringify(ra.failed)); const want = await rowsOf(a.id, ra.dry_run_id); assert.equal(want.length, 5, want.join('|'));
  const b = await make(); const rb = await m.call('edit', { doc_id: b.id, dry_run: true, dry_run_id: b.dry, patch: [{ op: 0, row: 1, set: { t: 11 } }, { op: 0, after_row: 2, add: { t: 12 } }], texts: '=== 11\n학습 시간이 길수록 높음\t꾸준한 학습 지원\tAI 기초 교육\n=== 12\n더한 줄 1\t나\t\n끝 줄 2\t"""따옴표"""\t다' });
  assert.ok(!rb.failed?.length, JSON.stringify(rb.failed)); assert.deepEqual(await rowsOf(b.id, rb.dry_run_id), want);
  // 더하는 행마다 번호 하나({t:3},{t:4}) = 행 둘 — 예전에는 탭이 든 칸 둘로 말없이 들어갔다(독립 검증) · texts 없이 바로 준 글 끝의 줄바꿈은 뗀다
  const d = await make(); const rd = await m.call('edit', { doc_id: d.id, dry_run: true, dry_run_id: d.dry, patch: [{ op: 0, row: 1, set: '학습 시간이 길수록 높음\t꾸준한 학습 지원\tAI 기초 교육\n' }, { op: 0, after_row: 2, add: [{ t: 3 }, { t: 4 }] }], texts: '=== 3\n더한 줄 1\t나\t\n=== 4\n끝 줄 2\t"""따옴표"""\t다' });
  assert.ok(!rd.failed?.length, JSON.stringify(rd.failed)); assert.deepEqual(await rowsOf(d.id, rd.dry_run_id), want);
  const c = await make(); const bad = async (patch, texts) => JSON.stringify((await m.call('edit', { doc_id: c.id, dry_run: true, dry_run_id: c.dry, patch, ...(texts ? { texts } : {}) }).catch((e) => ({ failed: String(e.message) }))).failed);
  assert.match(await bad([{ op: 0, row: 1, set: { t: 1 } }], '=== 1\n탭이 빠진 글'), /1번째 줄이 1칸입니다 — 이 표는 3칸/); assert.match(await bad([{ op: 0, row: 1, set: { t: 1 } }], '=== 1\n가\t나\t다\n라\t마\t바'), /2줄입니다/);
  assert.match(await bad([{ op: 0, row: 1, set: { t: 5 } }], '=== 1\n가\t나\t다'), /texts 의 5번 글이 없거나 비어/); assert.match(await bad([{ op: 0, after_row: 1, add: { t: 5 } }]), /add 가 가리키는 texts 의 5번 글이 없거나/); assert.match(await bad([{ op: 0, row: 1, set: { a: 1 } }]), /문자열 배열\(칸 글 목록\)이나 탭으로 나눈 글 한 줄/);
});

test('글을 texts 에 먼저 적으라는 말은 Claude 연결과 Claude Code·Claude API 첫 입력에만, 칸과 꼴은 모두에게 보인다', { timeout: 60000 }, async (t) => {
  const srv = await startServer({ ai: 'mock' }); t.after(() => srv.stop());
  for (const [agent, first] of [['Claude Code', true], ['Codex', false]]) {
    const m = await connectV3(srv, 'a', { agent, tools: 'core' }); const e = (await m.tools()).find((x) => x.name === 'edit'); await m.close();
    assert.equal(/texts 에 번호로 적고/.test(e.description), first, agent); assert.ok(e.inputSchema.properties.texts && e.inputSchema.properties.ops.type === 'array', '배열은 그대로'); assert.match(e.inputSchema.properties.texts.description, /그런 줄·끝 빈 줄이 든 글은 ops에 바로/, agent);
  }
  assert.ok(claudeMcpPrompt({ docId: 'd', requestId: 1, attempt: 1 }, {}).includes(CLAUDE_TEXTS_NOTE)); assert.match(CLAUDE_TEXTS_NOTE, /edit 의 texts 에 '=== 번호'/); assert.match(CLAUDE_TEXTS_NOTE, /그 글만 그 자리에 바로 적습니다/);
  // [2026-12-29] Claude API 도 — 도구 설명에만 있던 때에는 실제 실행 네 번의 edit 31번에서 한 번도 쓰지 않았다. 다른 제공자와 office(texts 칸이 없다)에는 가지 않는다
  const brief = { surface: 'v3', doc_id: 'd', request_id: 1, instruction: '써 줘', context: '본문' }; assert.ok(apiTaskPromptV2(brief, { claude: true }).includes(CLAUDE_TEXTS_NOTE)); assert.ok(!apiTaskPromptV2(brief).includes(CLAUDE_TEXTS_NOTE)); assert.ok(!apiTaskPromptV2({ ...brief, surface: 'office' }, { claude: true }).includes(CLAUDE_TEXTS_NOTE));
  const sent = async (provider, model) => { const bodies = []; const ai = new AiProposer({ ai: { provider, model, enabled: true } }, { key: 'fake-key', fetch: async (url, init) => { bodies.push(String(init.body)); return new Response('{}', { status: 401 }); } });
    await assert.rejects(ai.runV2({ brief }, { toolContext: { surface: 'v3', tools: [{ name: 'finish', description: '', parameters: { type: 'object', properties: {} } }], call: async () => ({}) } })); assert.ok(bodies.length, provider + ' 요청을 보냈다'); return bodies[0].includes(JSON.stringify(CLAUDE_TEXTS_NOTE).slice(1, -1)); };
  assert.deepEqual([await sent('anthropic', 'claude-x'), await sent('openai', 'gpt-x'), await sent('gemini', 'gemini-x')], [true, false, false]);
});
