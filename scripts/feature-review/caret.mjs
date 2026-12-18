import { spawnSync } from 'node:child_process';
import path from 'node:path';

export function replay(output, result) {
  const file = path.resolve(result ?? 'artifacts/caret-codes-20261215/save-cmp/out/r14/x.json');
  const relative = path.relative(path.resolve('artifacts'), file);
  if (relative.startsWith('..') || path.isAbsolute(relative) || !file.endsWith('.json')) throw new Error('artifacts 아래의 시험 결과 JSON만 사용하세요.');
  const win = process.platform === 'win32';
  const child = spawnSync(win ? 'py' : 'python3', [...(win ? ['-3.11'] : []), '-I','-B','scripts/feature-review/caret.py', output, file],
    { windowsHide: true, stdio: 'inherit' });
  if (child.error) throw child.error;
  return child.status ?? 2;
}
