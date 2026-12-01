// Windows clipboard input for Hancom paste.
// Reading the host clipboard remains limited to direct loopback requests.
import { execFile } from 'node:child_process';
import { localPeer } from './desktop-pipe.js';
import { fileURLToPath } from 'node:url';

const helper = fileURLToPath(new URL('../scripts/native-clipboard.py', import.meta.url));
const localHosts = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
export function isLocalClipboardRequest(req) {
  if (!req.socket?.[localPeer] && !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress)) return false;
  if (!localHosts.has(String(req.hostname).toLowerCase())) return false;
  if (req.headers['x-forwarded-for'] || req.headers['x-forwarded-host'] || req.headers.forwarded) return false;
  if (req.headers.origin) {
    try { if (new URL(req.headers.origin).host !== req.headers.host) return false; }
    catch { return false; }
  }
  return true;
}

function runHelper(args, input) {
  return new Promise((resolve, reject) => {
    const child = execFile(process.env.HWPX_COWORK_PYTHON || 'python', ['-I', helper, ...args],
      { windowsHide: true, timeout: 45000, maxBuffer: 48 * 1024 * 1024, encoding: 'utf8' }, (error, stdout) => {
        if (error) return reject(new Error('한글 원본 클립보드 데이터를 처리하지 못했습니다'));
        try { resolve(JSON.parse(stdout)); } catch { reject(new Error('클립보드 응답을 읽지 못했습니다')); }
      });
    child.stdin.on('error', () => {});
    child.stdin.end(input ? JSON.stringify(input) : '');
  });
}

export function createNativeClipboard({ platform = process.platform, run = runHelper } = {}) {
  return {
    async read(body) {
      if (!/^[0-9a-f]{64}$/.test(body?.textHash || '')) return { ok: false, reason: 'INVALID_REQUEST' };
      if (body.modelHash !== undefined && !/^[0-9a-f]{64}$/.test(body.modelHash)) return { ok: false, reason: 'INVALID_REQUEST' };
      if (platform !== 'win32') return { ok: false, reason: 'WINDOWS_REQUIRED' };
      return run(['--read'], { textHash: body.textHash, modelHash: body.modelHash });
    },
  };
}
