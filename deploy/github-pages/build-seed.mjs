import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { normSvg, renderSvg } from '../../server/figure-svg.js';
import { normChart, renderChart } from '../../server/chart.js';
import { seedIds, exampleKind } from '../../server/example-docs.js';
export async function buildSeed(root, target, { office = false } = {}) {
  const zip = new JSZip();
  const add = name => zip.file(name, fs.readFileSync(path.join(root, name)), { createFolders: false });
  for (const file of ['결과보고서.hwpx', 'AI 연결 — 사용자 가이드.hwpx', 'AI 활용 심화 — 연습 보고서.hwpx',
    '재수강 경험자 설문 결과(가상).xlsx', '보고서 작성 규칙(예시).skill', 'report-answers.json', 'ai-advanced-answers.json', 'motion-answers.json',
    'PDF 변환 연습.hwpx', '데이터로 읽는 대학과 AI(가상보고서).pdf',   // 2026-12-30 튜토리얼 「PDF를 한글 문서·PPT로 바꾸기」
    '예시 문서 작성.hwpx', 'example-doc-answers.json',   // 2026-12-15 튜토리얼 「예시 문서 작성」
    // 2026-12-15 오후 튜토리얼 「기관 서식 기능」(Pages 도 기관 서식 켬 — browser/service.js): 연습 문서·예시 답·G1 이 결과 첨부로 올리는 원문 사본
    '기관 서식 기능.hwpx', 'agency-skill-answers.json', 'agency-skill/[0805]문체부보도자료-2026년 문체부 하반기 업무보고.hwpx']) add('tutorial/' + file);
  add('docs/manuals/manifest.json');
  const manuals = JSON.parse(fs.readFileSync(path.join(root, 'docs/manuals/manifest.json'), 'utf8'));
  for (const { file } of manuals.documents) {
    if (path.basename(file) !== file || !file.endsWith('.hwpx')) throw Error('잘못된 설명서 파일 이름');
    add('docs/manuals/' + file);
  }
  add('server/templates/blank.hwpx');
  // 2026-12-04 예시 문서 묶음(server/example-docs.js — 설치 앱과 같은 예시 문서를 브라우저 문서함에도 한 번 넣는다)
  // 2026-12-15 오후: 처음 넣는 묶음과 차례는 seed.json(server/example-docs.js seedIds — 반영 직전 튜토리얼 문서 둘)이 정한다 — 그 묶음만 싣는다.
  // 기관 서식 묶음(requires agencySkill)도 싣는다: Pages 도 기관 서식을 켠다(browser/service.js experiments.agencySkill)
  const examples = path.join(root, 'server/examples');
  if (fs.existsSync(path.join(examples, 'seed.json'))) add('server/examples/seed.json');
  for (const id of seedIds(examples)) {
    const kind = exampleKind(examples, id);
    if (kind !== 'hwpx' && !(office && kind === 'pptx')) continue;   // 2026-12-29 PPTX 예시는 PPT 를 함께 지을 때만(--with-office)
    add(`server/examples/${id}/example.json`);
    // 예시를 만든 때의 빈 문서(server/example-docs.js exampleBase) — 없으면 지금 틀로 넣어 첫 제안이 서식 지문 충돌로 반영되지 않는다
    if (fs.existsSync(path.join(examples, id, 'base.hwpx'))) add(`server/examples/${id}/base.hwpx`);
    if (kind === 'pptx') { add(`server/examples/${id}/base.pptx`); for (const name of fs.readdirSync(path.join(examples, id, 'preview'))) add(`server/examples/${id}/preview/${name}`); }
    const dir = path.join(examples, id, 'attachments');
    if (fs.existsSync(dir)) for (const name of fs.readdirSync(dir)) add(`server/examples/${id}/attachments/${name}`);
  }
  for (const name of ['AI_작성지침.md', '서식명세.md']) add('skill/hwpx-standard-report/reference/' + name);
  // 반영 효과 목록(server/motion-themes.js 는 폴더의 이름을 본다 — 그림·소리는 화면이 사이트에서 직접 연다)
  const themes = path.join(root, 'web/motion-themes');
  for (const name of fs.readdirSync(themes)) if (fs.existsSync(path.join(themes, name, 'theme.json'))) for (const file of fs.readdirSync(path.join(themes, name)))
    if (fs.statSync(path.join(themes, name, file)).isFile()) zip.file(`web/motion-themes/${name}/${file}`, file === 'theme.json' ? fs.readFileSync(path.join(themes, name, file)) : '', { createFolders: false });
  // Pages 에는 SVG 를 그리는 엔진이 없어 예시 답의 그림을 미리 그려 둔다(browser/figures.js). 2026-12-03 부터 예시 답은 MCP v3 edit 의 figure op —
  // 예전 propose_figure 만 보던 것을 넓혔다(2026-12-15 「예시 문서 작성」 그림 포함)
  const figureCalls = [];
  for (const file of ['ai-advanced-answers.json', 'report-answers.json', 'motion-answers.json', 'example-doc-answers.json', 'agency-skill-answers.json']) {
    const answers = JSON.parse(fs.readFileSync(path.join(root, 'tutorial', file), 'utf8'));
    for (const step of Object.values(answers.steps || {})) for (const call of step.calls || []) {
      if (call.name === 'propose_figure') figureCalls.push(call.args);
      if (call.name === 'edit') for (const op of call.args?.ops || []) if (op?.op === 'figure' && op.svg) figureCalls.push(op);
    }
  }
  for (const args of figureCalls) {
    const { svg, chart, width_mm: widthMm } = args;
    if (!svg && !chart) continue;
    const source = svg ? normSvg(svg) : JSON.stringify(normChart(chart));
    const name = 'figures/' + createHash('sha256').update(source).digest('hex');
    if (zip.file(name + '.png')) continue;
    const figure = svg ? await renderSvg(source, { widthMm }) : { png: await renderChart(JSON.parse(source)) };
    const { png, ...metadata } = figure;
    zip.file(name + '.png', png); zip.file(name + '.json', JSON.stringify(metadata));
  }
  fs.writeFileSync(target, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}
