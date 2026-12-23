// [hwpx-cowork] 2026-12-22 tests/doc_workers.test.mjs 받침 — 서버 AI 가 도는 중에 그 작업자가 죽는다
import { isMainThread } from 'node:worker_threads'; const T = '../../server/';
const { AiProposer } = await import(new URL(T + 'ai.js', import.meta.url).href); const { Service } = await import(new URL(T + 'service.js', import.meta.url).href);
Service.prototype._serverAiTaskSurface = () => 'v3'; let runs = 0;
AiProposer.prototype.runV2 = async function () { await new Promise((r) => setTimeout(r, 800)); if (!isMainThread) process.exit(9); return {}; };
