// 실제 Vue 템플릿과 저장 요청을 SSR로 검사한다. 브라우저·사용자 설정·실제 API는 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createSSRApp, compile } from 'vue';
import { renderToString } from '@vue/server-renderer';

const source = fs.readFileSync(new URL('../web/personal-ai.js', import.meta.url), 'utf8')
  .replace("from '/vendor/vue.esm-browser.prod.js'", `from '${import.meta.resolve('vue')}'`)
  .replace("import { state, api, toast, toastError, fmt } from './util.js';", `
    export const harness = { state: { me: { personalAi: { configured: false } } }, calls: [], models: [] };
    const state = harness.state, toast = () => {}, toastError = e => { throw e; }, fmt = v => v;
    const api = async (url, options = {}) => {
      harness.calls.push({ url, ...options });
      if (options.method === 'PUT') return { ...options.body, key: undefined, configured: true, active: true, keyHint: null };
      if (url === '/api/me/ai/models') return { models: harness.models };
      return {};
    };`)
  .replace("import { AdminCreditsPanel } from './admin-credits.js';", 'const AdminCreditsPanel = {};')
  .replace("import { PAGES_HOST } from './pages-host.js';", "const PAGES_HOST = false; const location = new URL('http://localhost');");
const ui = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
async function renderPanel(status = { configured: false }) {
  ui.harness.state.me.personalAi = status;
  let panel;
  const component = { ...ui.PersonalAiPanel, setup() { panel = ui.PersonalAiPanel.setup(); return panel; } };
  return { html: await renderToString(createSSRApp(component)), panel };
}

test('내 AI 패널: 로컬 연결 선택 후 주소·선택 키 표시와 저장 payload', async () => {
  assert.doesNotThrow(() => compile(ui.PersonalAiPanel.template, { onError: e => { throw e; } }));
  ui.harness.calls.length = 0;
  const { panel, html } = await renderPanel();
  assert.match(html, /로컬 AI · OpenAI 호환 API/);
  panel.f.key = 'cloud-key-should-clear';
  panel.f.choice = 'local-openai'; panel.pick();
  assert.equal(panel.f.baseUrl, 'http://localhost:1234/v1');
  assert.equal(panel.f.key, '');
  panel.f.model = 'qwen/qwen3.8-27b';
  await panel.save();
  assert.deepEqual(ui.harness.calls[0], { url: '/api/me/ai', method: 'PUT', body: { gateway: 'local', provider: 'openai', baseUrl: 'http://localhost:1234/v1', model: 'qwen/qwen3.8-27b', effort: null } });
  const saved = await renderPanel(ui.harness.state.me.personalAi);
  assert.match(saved.html, /aria-label="로컬 API 주소"/);
  assert.match(saved.html, /API 키\(선택\)/);
  assert.match(saved.html, /서버가 실행되는 PC/);
  assert.doesNotMatch(saved.html, /키 null/);
  assert.equal(saved.panel.f.model, 'qwen/qwen3.8-27b');
});

test('로컬에서 API 연결로 바꾸면 주소·키를 전송하지 않고 기존 형식 유지', async () => {
  const { panel } = await renderPanel({ gateway: 'local', provider: 'openai', baseUrl: 'http://localhost:4321/v1', model: 'm', configured: true, keyHint: null });
  panel.f.choice = 'baze-openai'; panel.pick();
  ui.harness.calls.length = 0;
  await panel.save();
  // 2026-12-21 연결마다 미리 넣어 두던 모델 ID 는 없다 — 고르지 않았으면 빈 값(서버가 '모델을 고르세요'로 거절)
  assert.deepEqual(ui.harness.calls.find((c) => c.method === 'PUT').body, { gateway: 'baze', provider: 'openai', model: '', effort: 'medium' });
});

test('모델 ID 를 코드에 두지 않고, 저장 전에도 넣은 키로 목록을 받아 고르게 한다(2026-12-21 사용자 지시)', async () => {
  assert.doesNotMatch(source, /gpt-\d|claude-(opus|sonnet|haiku|fable)-|gemini-\d|qwen/i, '모델 ID 예시·기본값 없음');
  assert.equal(ui.PERSONAL_AI_CHOICES.some((c) => 'model' in c), false);
  ui.harness.calls.length = 0; ui.harness.models = [];
  const { panel, html } = await renderPanel({ configured: false });
  assert.match(html.match(/<button[^>]*data-testid="personal-ai-models"[^>]*>/)?.[0] || '', /\sdisabled/, '키를 넣기 전에는 목록 단추를 누를 수 없다');
  assert.equal(panel.canList.value, false);
  panel.f.choice = 'baze-anthropic'; panel.pick();
  panel.f.key = 'typed-key-1234';
  assert.equal(panel.canList.value, true);
  ui.harness.models = [{ id: 'model-b', label: '모델 B' }, { id: 'model-a' }];
  await panel.loadModels();
  assert.deepEqual(ui.harness.calls[0], { url: '/api/me/ai/models', method: 'POST', body: { gateway: 'baze', provider: 'anthropic', key: 'typed-key-1234' } });
  assert.deepEqual(panel.models.value.map((m) => m.id), ['model-b', 'model-a']);
  assert.equal(panel.f.model, '', '받은 목록에서 저절로 고르지 않는다');
  panel.pickModel('model-a'); assert.equal(panel.f.model, 'model-a');
  panel.pickModel('__custom__'); assert.equal(panel.typing.value, true, '직접 입력으로 바꿀 수 있다');
  // 저장된 키를 같은 곳으로 보낼 때는 키 없이도 목록(키는 보내지 않는다)
  ui.harness.calls.length = 0;
  const saved = await renderPanel({ configured: true, active: true, gateway: 'baze', provider: 'openai', model: 'model-a', keyHint: '…1234' });
  assert.equal(saved.panel.canList.value, true);
  await saved.panel.loadModels();
  assert.deepEqual(ui.harness.calls[0].body, { gateway: 'baze', provider: 'openai' });
  const rendered = await renderToString(createSSRApp({ ...ui.PersonalAiPanel, setup() { const p = ui.PersonalAiPanel.setup(); p.models.value = [{ id: 'model-b', label: '모델 B' }]; return p; } }));
  assert.match(rendered, /data-testid="personal-ai-model-select"/); assert.match(rendered, /모델 B — model-b/); assert.match(rendered, /직접 입력/);
  ui.harness.models = [];
});

test('튜토리얼 공유 로컬 API는 관리자 연결로 표시하며 설정 폼을 숨긴다', async () => {
  const { html } = await renderPanel({ configured: true, shared: true, active: true, gateway: 'local', provider: 'openai', model: 'qwen/qwen3.8-27b' });
  assert.match(html, /관리자가 공유한 API/); assert.match(html, /로컬 AI/);
  assert.doesNotMatch(html, /personal-ai-save/);
});

test('내 AI 키는 선택·사용료 별도로 접어 두고, 기본(내 PC의 Codex·Claude Code)을 먼저 말한다(2026-11-13)', async () => {
  const { html } = await renderPanel({ configured: false });
  const details = html.match(/<details[^>]*data-testid="personal-ai"[^>]*>/)?.[0] || '';
  assert.ok(details, html.slice(0, 200));
  assert.doesNotMatch(details, /\sopen/, '등록 전이어도 처음부터 펼치지 않는다');
  assert.match(html, /선택 · 사용료 별도/);
  const text = html.replace(/<[^>]+>/g, '');
  assert.ok(text.indexOf('Codex·Claude Code') >= 0 && text.indexOf('Codex·Claude Code') < text.indexOf('API 키'), '구독 AI 를 먼저 안내');
});
