// Windows 앱 [모든 사용 내역 초기화](0.7.1): 표지가 있을 때만, 앱 상태·브라우저 저장소를 보관 폴더로 옮기고 아무것도 지우지 않는다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { runPendingReset, requestReset, RESET_MARK } from '../deploy/desktop/reset-profile.mjs';

function tree(dir) {
  const out = {};
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(dir, p).replaceAll('\\', '/')] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    }
  })(dir);
  return out;
}
function put(file, text) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); }
function profileWithHistory() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-reset-'));
  put(path.join(profile, 'desktop-app.json'), '{"mode":"personal"}');
  put(path.join(profile, 'google-drive-location.json'), '{}');
  put(path.join(profile, 'personal/config.json'), '{"users":[{"name":"owner","token":"secret"}]}');
  put(path.join(profile, 'personal/data/docs/d1/working.hwpx'), 'doc-bytes');
  put(path.join(profile, 'shared/config.json'), '{}');
  put(path.join(profile, 'runner/runners.json'), '[]');
  put(path.join(profile, 'logs/app.log'), 'log');
  put(path.join(profile, 'Local Storage/leveldb/000003.log'), 'token');
  put(path.join(profile, 'IndexedDB/x/1'), 'idb');
  put(path.join(profile, 'Network/Cookies'), 'cookie');
  put(path.join(profile, 'GPUCache/data_0'), 'gpu');   // 목록 밖 — 그대로 둔다
  return profile;
}

test('표지가 없으면 아무것도 옮기지 않는다', () => {
  const profile = profileWithHistory();
  try {
    const before = tree(profile);
    assert.equal(runPendingReset({ profile }), null);
    assert.deepEqual(tree(profile), before);
  } finally { fs.rmSync(profile, { recursive: true, force: true }); }
});

test('초기화는 옮겨 보관만 한다 — 파일 수·내용이 그대로 남는다', () => {
  const profile = profileWithHistory();
  try {
    const before = tree(profile);
    requestReset(profile);
    const report = runPendingReset({ profile, now: new Date(2026, 11, 2, 15, 4, 5) });
    assert.deepEqual(report.failed, []);
    assert.equal(path.basename(report.backup), 'reset-backup-20261202-150405');
    for (const name of ['desktop-app.json', 'google-drive-location.json', 'personal', 'shared', 'runner', 'logs', 'Local Storage', 'IndexedDB', 'Network']) {
      assert.ok(report.moved.includes(name), name);
      assert.equal(fs.existsSync(path.join(profile, name)), false, `${name} 이 프로필에 남음`);
    }
    assert.ok(fs.existsSync(path.join(profile, 'GPUCache/data_0')), '목록 밖 항목은 그대로');
    assert.equal(fs.existsSync(path.join(profile, RESET_MARK)), false, '표지는 보관 폴더로');
    // 지운 파일이 없다: 옮기기 전 모든 파일이 보관 폴더(또는 제자리)에 같은 내용으로 있다
    const after = tree(profile);
    const rel = path.relative(profile, report.backup).replaceAll('\\', '/');
    for (const [file, hash] of Object.entries(before)) {
      const top = file.split('/')[0];
      const sub = ['Local Storage', 'IndexedDB', 'Network'].includes(top) ? 'browser' : (top === 'GPUCache' ? null : 'app');
      const where = sub ? `${rel}/${sub}/${file}` : file;
      assert.equal(after[where], hash, `${file} 이 ${where} 에 없음`);
    }
    assert.match(fs.readFileSync(path.join(report.backup, 'README.txt'), 'utf8'), /지우지 않고 옮겨 둔/);
    // 같은 초에 다시 해도 앞 보관 폴더를 덮지 않는다
    requestReset(profile);
    put(path.join(profile, 'desktop-app.json'), '{"mode":"shared"}');
    const again = runPendingReset({ profile, now: new Date(2026, 11, 2, 15, 4, 5) });
    assert.equal(path.basename(again.backup), 'reset-backup-20261202-150405-2');
    assert.equal(fs.readFileSync(path.join(report.backup, 'app/desktop-app.json'), 'utf8'), '{"mode":"personal"}');
  } finally { fs.rmSync(profile, { recursive: true, force: true }); }
});

test('잠긴 항목은 다시 시도하고, 끝내 못 옮기면 남겨 두고 알린다(지우지 않음)', () => {
  const profile = profileWithHistory();
  try {
    requestReset(profile);
    let busy = 2;
    const rename = (from, to) => {
      if (path.basename(from) === 'personal' && busy-- > 0) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      if (path.basename(from) === 'logs') throw Object.assign(new Error('locked'), { code: 'EPERM' });
      fs.renameSync(from, to);
    };
    const report = runPendingReset({ profile, retries: 3, retryMs: 1, rename });
    assert.ok(report.moved.includes('personal'), '두 번 막힌 뒤 옮김');
    assert.deepEqual(report.failed, ['logs: EPERM']);
    assert.ok(fs.existsSync(path.join(profile, 'logs/app.log')), '못 옮긴 항목은 제자리에 그대로');
  } finally { fs.rmSync(profile, { recursive: true, force: true }); }
});
