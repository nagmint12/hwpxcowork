// node --test tests/example_seed_space.test.mjs — 처음 넣는 예시의 문서함(server/example-docs.js config.examples.space).
// 2026-12-15 사용자 지시: Pages 는 처음 보는 공용 문서함에 반영 직전 예시 둘을 넣는다(deploy/github-pages/browser/service.js examples.space 'public').
// 칸이 없으면(설치 앱) 예전처럼 관리자의 개인 문서함. 임시 data 폴더만 쓴다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Service } from '../server/service.js';
import { TutorialStore as Store } from '../server/tutorial-store.js';
import { seedExampleDocs } from '../server/example-docs.js';
import { setAgencySkill } from '../server/agency-flag.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const admin = { name: '관리자', role: 'admin', token: 'admin-token' };
const FIRST = ['[튜토리얼] 예시 문서 작성', '[튜토리얼] 기관서식기능', '[예시] HWPX Cowork 소개 논문', '[예시] 데이터로 읽는 대학과 AI (가상보고서)'];   // 2026-12-21 셋째, 2026-12-30 넷째 더함

function setup(t, examples) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-example-space-'));
  t.after(() => { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); setAgencySkill(false); });
  const config = { root: ROOT, configFile: path.join(tmp, 'config.json'), dataDir: path.join(tmp, 'data'), ai: {}, agents: {}, users: [admin],
    experiments: { agencySkill: true }, examples };
  fs.mkdirSync(config.dataDir, { recursive: true });
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, config, hub: { broadcast() {}, broadcastAll() {} }, ai: { enabled: false } });
  setAgencySkill(true);
  return { config, service };
}

for (const [label, examples, space] of [['칸이 없으면 관리자의 개인 문서함', { seed: true }, 'private'], ["space 'public' 이면 공용 문서함 맨 위(Pages)", { seed: true, space: 'public' }, 'public']]) {
  test(`처음 넣는 예시 넷(seed.json) — ${label}`, async (t) => {
    const s = setup(t, examples);
    const out = await seedExampleDocs({ service: s.service, config: s.config });
    assert.deepEqual(out.errors, []);
    assert.equal(out.seeded.length, 4);
    for (const { id } of out.seeded) {
      const meta = s.service._meta(id);
      assert.ok(FIRST.includes(meta.title), meta.title);
      assert.equal(meta.space || 'public', space);
      if (space === 'private') assert.equal(meta.spaceOwner, admin.name);
      else { assert.ok(!meta.spaceOwner); assert.ok(!meta.folderId); }
      assert.ok(meta.proposals.some((p) => p.status === 'pending'), `${meta.title}: 반영 직전`);
    }
    // 다시 불러도 더 넣지 않는다
    assert.equal((await seedExampleDocs({ service: s.service, config: s.config })).seeded.length, 0);
  });
}
