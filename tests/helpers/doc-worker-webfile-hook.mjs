// [hwpx-cowork] 2026-12-23 tests/doc_workers.test.mjs 받침 — 작업자 안 서버 AI 가 웹 파일을 요청 첨부로 받는다(save_result_file {url}).
// 시험용: 서버 AI 를 '웹 파일 받기 → 끝내기'로 흉내(외부 호출 없음). 파일 받기는 메인의 것(service.workFiles)이라 메인에서만 가짜 내려받기로 바꾼다
import fs from 'node:fs';
import { isMainThread } from 'node:worker_threads';
const T = '../../server/';
const { AiProposer } = await import(new URL(T + 'ai.js', import.meta.url).href); const { Service } = await import(new URL(T + 'service.js', import.meta.url).href);
Service.prototype._serverAiTaskSurface = () => 'v3';
AiProposer.prototype.runV2 = async function (input, { toolContext: c }) {
  const r = await c.call('save_result_file', { url: 'https://files.example.org/form.hwpx', file_name: '받은 서식.hwpx' });
  console.error('AI-SAVE ' + JSON.stringify(r).slice(0, 800));
  await c.call('finish', { summary: '서식 파일을 받았습니다' });
  return { finished: { status: 'done', tool: 'finish' }, model: 'm', usage: { input: 1, output: 1 }, execution: 'tool-agent' };
};
if (isMainThread) {
  const { createWorkFiles } = await import(new URL(T + 'work-files.js', import.meta.url).href);
  const bytes = fs.readFileSync(new URL('../fixtures/tool_memo_tracked.hwpx', import.meta.url));
  Object.defineProperty(Service.prototype, 'workFiles', { configurable: true, get() { return this._testWorkFiles; },
    set() { this._testWorkFiles = createWorkFiles({ config: this.cfg, service: this, download: async (url) => ({ bytes, mime: 'application/octet-stream', name: null, url }) }); } });
}
