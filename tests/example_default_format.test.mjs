// 표준서식과 나란히 기본으로 들어 있는 보고서 서식 '데이터 풀이 보고서 서식'(2026-12-30 사용자 지시).
// 목적: 새로 깐 앱의 서식 목록에 보고서 서식이 한 번 들어가 새 문서를 시작할 수 있고, 새 문서의 기본은 표준서식 그대로이며, 중앙 서버에는 저절로 들어가지 않는지 지킨다
// 임시 data 폴더만 쓰고 실제 AI·웹을 부르지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { Service } from '../server/service.js';
import { TutorialStore as Store } from '../server/tutorial-store.js';
import { createChat } from '../server/chat.js';
import { createNewDocStyles } from '../server/new-doc-style.js';
import { installedExamplesConfig } from '../server/config.js';
import { seedExampleDocs, seedFormats, EXAMPLES_DIR, SEED_MARK } from '../server/example-docs.js';
import { setAgencySkill } from '../server/agency-flag.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'); const NAME = '데이터 풀이 보고서 서식';
const admin = { name: '홍길동', role: 'admin', token: 'admin-token' }; const other = { name: '임꺽정', role: 'editor', token: 'other-token' };
function setup(t, examples) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-default-format-'));
  t.after(() => { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); setAgencySkill(false); });
  const config = { root: ROOT, configFile: path.join(tmp, 'config.json'), dataDir: path.join(tmp, 'data'), ai: {}, agents: {}, users: [admin, other], tutorial: { enabled: false }, examples: { ids: [], ...examples }, experiments: { agencySkill: true } };
  fs.mkdirSync(config.dataDir, { recursive: true }); setAgencySkill(true);
  const store = new Store(path.join(tmp, 'store')); const service = new Service({ store, config, hub: { broadcast() {}, broadcastAll() {} }, ai: { enabled: false } });
  service.chat = createChat({ config, service }); service.newDocStyle = createNewDocStyles({ dataDir: config.dataDir, service });
  return { config, service, store };
}

test('설정: 설치한 앱은 서식까지, 중앙 서버는 적은 그대로', () => {
  assert.deepEqual(installedExamplesConfig({ installation: { guided: true } }), { seed: true, formats: true });
  assert.deepEqual(installedExamplesConfig({ installation: { guided: true }, examples: { seed: true } }), { seed: true, formats: true });
  assert.deepEqual(installedExamplesConfig({ installation: { guided: true }, examples: { seed: true, formats: false } }), { seed: true, formats: false });
  assert.deepEqual(installedExamplesConfig({ examples: { seed: true } }), { seed: true }, '운영처럼 설치 표시가 없는 서버');
  const f = seedFormats(); assert.deepEqual(f.map((x) => x.name), [NAME]); assert.ok(fs.existsSync(path.join(EXAMPLES_DIR, f[0].file)));
});

test('한 번 들어가 모두에게 보이고, 새 문서의 기본은 표준서식 · 골라서 새 문서를 시작할 수 있다', async (t) => {
  const { config, service, store } = setup(t, { seed: true, formats: true });
  const out = await seedExampleDocs({ service, config }); assert.deepEqual(out.errors, []); assert.deepEqual(out.formats.map((x) => x.name), [NAME]);
  for (const u of [admin, other]) { const v = await service.newDocStyle.view(u); assert.equal(v.effective, 'standard', '기본은 표준서식'); assert.deepEqual(v.bundles.map((b) => b.name), [NAME]); }
  const [b] = service.chat.formatBundles(other);
  const plain = await service.createBlankDocument({ title: '기본', user: other, location: { space: 'private' } }); const made = await service.createBlankDocument({ title: '보고서', user: other, location: { space: 'private' }, style: `skill:${b.id}` });
  const styles = async (id) => (await store.doc(id)).formattingCatalog().styles.map((s) => s.name);
  assert.ok(!(await styles(plain.id)).some((n) => n.startsWith('보고서상세'))); assert.ok((await styles(made.id)).includes('보고서상세 표지 제목'), '보고서 서식의 스타일 목록');
  assert.equal(service.chat.docAgencySkill(made.id, other).skill?.name, NAME, '그 문서에 서식이 지정된다');
  // 글꼴은 KoPub돋움체 한 계열(2026-12-30 사용자 지시) — 이 서식으로 시작한 새 문서의 글꼴 목록에 예전 글꼴이 되살아나지 않는다
  const head = await (await JSZip.loadAsync(await (await store.doc(made.id)).save())).file('Contents/header.xml').async('string');
  assert.deepEqual([...new Set([...head.matchAll(/<hh:font [^>]*face="([^"]+)"/g)].map((m) => m[1]))].filter((f) => !f.startsWith('KoPub돋움체 ')), []);
  // 다시 켜도, 지운 뒤에도 더 넣지 않는다
  assert.equal((await seedExampleDocs({ service, config })).formats.length, 0); service.chat.deleteSkill(admin, b.id);
  assert.equal((await seedExampleDocs({ service, config })).formats.length, 0); assert.equal(service.chat.formatBundles(admin).length, 0);
  assert.ok(JSON.parse(fs.readFileSync(path.join(config.dataDir, SEED_MARK), 'utf8')).formats['data-report'].id);
});

test('중앙 서버(formats 를 적지 않음)에는 예시를 넣어도 서식은 들어가지 않는다', async (t) => {
  const { config, service } = setup(t, { seed: true }); const out = await seedExampleDocs({ service, config });
  assert.deepEqual(out.errors, []); assert.equal(out.formats, undefined); assert.equal(service.chat.formatBundles(admin).length, 0);
});
