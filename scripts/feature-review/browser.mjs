import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { startServer, uploadDoc } from '../../tests/helpers/server.mjs';
import { sourceInfo, hashFile } from './inventory.mjs';
import { save, loadLines, loadJson } from './report.mjs';

export async function browser(out) {
  const mode = process.env.REVIEW_CARET || 'ui';
  if (!['7','679','ui'].includes(mode)) throw new Error('REVIEW_CARET 값은 7, 679 또는 ui입니다.');
  console.log(out);
  for (const key of Object.keys(process.env)) {
    if (/^(?:HWPX_COWORK_|RHWP_|OPENAI_|ANTHROPIC_|GEMINI_|BAZE_|.*_API_KEY$)/i.test(key)) delete process.env[key];
  }
  const env = sourceInfo();
  const svc = await startServer({ ai: 'mock', config: { tutorial: { enabled: false } } });
  try {
    if (svc.port === 8787 || svc.port < 1 || !svc.base.startsWith('http://127.0.0.1:')) throw new Error('임시 서버 주소 확인 실패');
    const doc = mode === 'ui' ? await svc.api('a')('/api/library/docs', { method: 'POST', body: { title: '공동 검토 연습' } })
      : await uploadDoc(svc.base, svc.tokens.a, 'artifacts/caret-codes-20261215/save-cmp/fx-codes2.hwpx');
    const sources = ['browser.mjs', 'browser.py', 'caret.py', 'caret_browser.py'].map(f => 'scripts/feature-review/' + f);
    if (mode !== 'ui') sources.push('artifacts/caret-codes-20261215/save-cmp/tok.py');
    const scripts = Object.fromEntries(sources.map(f => [f, hashFile(f)]));
    save(out,'environment.json', { ...env, mode, scripts, mock: true });
    const win = process.platform === 'win32';
    const child = spawn(win ? 'py' : 'python3', [...(win ? ['-3.11'] : []), '-I', '-B', 'scripts/feature-review/browser.py', out, mode],
      { windowsHide: true, stdio: ['pipe','inherit','inherit'] });
    const done = new Promise((resolve,reject) => { child.on('error',reject); child.on('close',resolve); });
    child.stdin.end(JSON.stringify({ base: svc.base, token: svc.tokens.a, user: svc.users.a.name, id: doc.id, wasm: env.wasm }));
    const code = await done;
    if (!fs.existsSync(path.join(out,'summary.json'))) return 2;
    const summary = loadJson(path.join(out,'summary.json'));
    const cases = loadLines(path.join(out,'cases.jsonl'));
    if (code == null || !cases.length || !summary.complete || summary.error || summary.plannedSha !== summary.idSha ||
        new Set(cases.map(c => c.id)).size !== cases.length ||
        summary.total !== cases.length || summary.planned !== cases.length || env.wasm !== hashFile('vendor/rhwp/pkg/rhwp_bg.wasm')) return 2;
    save(out, 'receipt.json', Object.fromEntries(fs.readdirSync(out).map(f => [f,hashFile(path.join(out,f))])));
    if (cases.some(c => c.status === 'fail')) return 1;
    return code || (cases.some(c => c.status !== 'pass') ? 2 : 0);
  } finally { await svc.stop(); }
}
