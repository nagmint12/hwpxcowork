// [hwpx-cowork] 2026-12-22 복구 감시 작업은 보통 우선순위(4)로 등록한다 — 적지 않으면 Windows 가 7 로 등록해 launcher·서버·HTTPS 중계가 낮은 CPU·디스크·메모리 우선순위를 물려받는다
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
test('복구 감시 작업의 등록 명령에 보통 우선순위가 있다', () => {
  const src = fs.readFileSync(new URL('../server/install-watchdog.js', import.meta.url), 'utf8'); const line = /\$settings=New-ScheduledTaskSettingsSet[^\n]*/.exec(src)?.[0]; assert.match(line || '', / -Priority 4 /);
});
