// node --test tests/standard_restyle.test.mjs — 표준서식 다시 만들기(skill/hwpx-standard-report/scripts/hwpx_restyle.py, 2026-12-10 고침)
//  ① 한 구역·쪽 나누기·쪽 새 번호·장 제목이 없는 한 쪽짜리 원본이 IndexError 로 멈추지 않는다(모두 본문)
//  ② 변경 추적으로 지운 글·지운 개체는 옮기지 않는다(최종본 글만) — hp:t 안 표식 · 문단을 넘는 범위(paraend="1") · run 직속 표식으로 감싼 표
// 가상 문서(tests/helpers/agency-fixtures.mjs 가상기관 A)만 쓴다. skill 폴더(공개 사본·앱 묶음에는 scripts 가 없다)나 Python lxml 이 없으면 건너뛴다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync, docBytesSync } from '../engine/toc.js';
import JSZip from 'jszip';
import { makeAgency } from './helpers/agency-fixtures.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKILL = path.join(root, 'skill', 'hwpx-standard-report');
const SCRIPT = path.join(SKILL, 'scripts', 'hwpx_restyle.py');
const TEMPLATE = path.join(SKILL, 'assets', '표준서식_템플릿.hwpx');
const PY = process.platform === 'win32' ? 'python' : 'python3';
const ready = fs.existsSync(SCRIPT) && fs.existsSync(TEMPLATE) && spawnSync(PY, ['-I', '-c', 'import lxml'], { timeout: 20000 }).status === 0;

/** 가상기관 A 문서(한 구역·쪽 나누기 없음). tracked 면 변경 추적 표식 셋을 손으로 넣는다 */
function source(tracked) {
  const doc = new HwpxDoc(containerFromBytesSync(makeAgency('A').bytes));
  if (tracked) {
    const sec = doc.sections[0];
    const B = (id) => `<hp:deleteBegin Id="${id}" TcId="${id}"/>`;
    const E = (id, end = 0) => `<hp:deleteEnd Id="${id}" TcId="${id}" paraend="${end}"/>`;
    let xml = sec.xml;
    // hp:t 안: '4단계' 지움 + '다섯 단계' 넣음
    xml = xml.replace('신청 절차를 4단계에서', `신청 절차를 ${B(1)}4단계${E(1)}<hp:insertBegin Id="2" TcId="2"/>다섯 단계<hp:insertEnd Id="2" TcId="2" paraend="0"/>에서`);
    // 문단을 넘는 범위: p4 의 ', 기간 3개월' 부터 p5 머리까지
    xml = xml.replace(', 기간 3개월</hp:t>', `${B(3)}, 기간 3개월</hp:t>`).replace('<hp:t>※ 세부 자료', `<hp:t>${E(3, 1)}※ 세부 자료`);
    sec.load(xml);
    // run 직속 표식으로 감싼 표(자료 표 s0/p13)
    const { p } = doc.resolve('s0/p13'); const t = p.anchors.find((a) => a.name === 'hp:tbl');
    sec.load(sec.xml.slice(0, t.start) + B(4) + sec.xml.slice(t.start, t.end) + E(4) + sec.xml.slice(t.end));
  }
  return Buffer.from(docBytesSync(doc));
}

async function restyle(dir, name, bytes) {
  const src = path.join(dir, name + '.hwpx'); const out = path.join(dir, name + '_표준.hwpx');
  fs.writeFileSync(src, bytes);
  const r = spawnSync(PY, ['-I', SCRIPT, src, TEMPLATE, out], { timeout: 120000, encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
  assert.equal(r.status, 0, `hwpx_restyle.py 실패: ${(r.stderr || '').slice(-600)}`);
  const zip = await JSZip.loadAsync(fs.readFileSync(out));
  const xml = (await Promise.all(Object.keys(zip.files).filter((n) => /^Contents\/section\d+\.xml$/.test(n)).sort().map((n) => zip.file(n).async('string')))).join('');
  const paras = [...xml.matchAll(/<hp:p\b[\s\S]*?<\/hp:p>/g)].map((m) => [...m[0].matchAll(/<hp:t>([^<]*)/g)].map((x) => x[1]).join(''));
  return { paras, text: paras.join('\n'), tables: (xml.match(/<hp:tbl\b/g) || []).length, marks: (xml.match(/<hp:(?:delete|insert)(?:Begin|End)\b/g) || []).length };
}

test('표준서식 다시 만들기: 한 쪽짜리 원본 · 최종본 글만', { skip: ready ? false : 'skill scripts 또는 Python lxml 없음' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'restyle-'));
  try {
    const plain = await restyle(dir, 'plain', source(false));   // ① 예전에는 split() 에서 IndexError
    for (const want of ['추진 배경', '신청 절차를 4단계에서 2단계로 줄임', '대상 기관 12곳, 기간 3개월', '세부 자료는 붙임 참조', '2026. 7. 1. 전면 시행']) assert.match(plain.text, new RegExp(want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), want);

    const tracked = await restyle(dir, 'tracked', source(true));
    assert.ok(tracked.paras.some((t) => t.includes('신청 절차를 다섯 단계에서 2단계로 줄임')), '지운 글은 빠지고 넣은 글은 남는다');
    assert.doesNotMatch(tracked.text, /4단계다섯|기간 3개월/, '지운 글(문단을 넘는 범위 포함)');
    assert.ok(tracked.paras.some((t) => /대상 기관 12곳$/.test(t.trim())) && /세부 자료는 붙임 참조/.test(tracked.text), '범위 밖 글은 그대로');
    assert.equal(tracked.tables, plain.tables - 1, '지운 표는 옮기지 않는다');
    assert.equal(tracked.marks, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
