// 브라우저 확장(extension/) ↔ PC 앱 다리(2026-12-22). 크롬·Brave 가 native-host.cmd 로 띄우고, 표준 입출력으로 말한다
// (크롬 네이티브 메시징: 4바이트 길이(리틀 엔디언) + JSON). 요청 하나에 답 하나를 내고 끝난다.
//   { type: 'ping' }          → { ok: true }
//   { type: 'open', path }    → { ok: true } | { ok: false, error }
// 부를 수 있는 확장은 native-host.json 의 allowed_origins 뿐이다(브라우저가 막는다). 여기서는 문서 파일인지 보고 앱 실행 파일에
// 경로를 인자로 넘기기만 한다 — 이미 켜져 있으면 그 창이 받는다(deploy/desktop/main.mjs second-instance). 셸을 거치지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** 여는 종류 — 설치 프로그램이 등록하는 종류(deploy/installer/update.nsh coworkEachDocument)와 같다. HTML 은 브라우저의 것이라 뺀다 */
export const DOCUMENT_TYPES = ['hwpx', 'hwp', 'docx', 'pptx', 'xlsx', 'pdf', 'md'];
const MAX_MESSAGE = 64 * 1024;
const here = path.dirname(fileURLToPath(import.meta.url));
/** <설치 폴더>/resources/payload/app/integrations/browser-open → <설치 폴더>/Hwpx Cowork.exe */
export const appExecutable = () => path.resolve(here, '../../../../..', 'Hwpx Cowork.exe');

export function handle(message, { exe = appExecutable(), launch = start } = {}) {
  const installed = fs.existsSync(exe);
  if (message?.type === 'ping') return installed ? { ok: true } : { ok: false, error: 'NO_APP' };
  if (message?.type !== 'open') return { ok: false, error: 'BAD_REQUEST' };
  const file = message.path;
  if (typeof file !== 'string' || file.includes('\0') || !path.isAbsolute(file)) return { ok: false, error: 'BAD_PATH' };
  if (!DOCUMENT_TYPES.includes(path.extname(file).slice(1).toLowerCase())) return { ok: false, error: 'KIND' };
  let stat; try { stat = fs.statSync(file); } catch { return { ok: false, error: 'NO_FILE' }; }
  if (!stat.isFile()) return { ok: false, error: 'NO_FILE' };
  if (!installed) return { ok: false, error: 'NO_APP' };
  launch(exe, path.resolve(file));
  return { ok: true };
}

function start(exe, file) {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  spawn(exe, [file], { detached: true, stdio: 'ignore', cwd: path.dirname(exe), env }).unref();
}

export function encode(value) {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  const head = Buffer.alloc(4); head.writeUInt32LE(body.length);
  return Buffer.concat([head, body]);
}

function serve() {
  let buffer = Buffer.alloc(0); let done = false;
  const reply = (value) => { if (done) return; done = true; process.stdout.write(encode(value), () => process.exit(0)); };
  process.stdin.on('data', (chunk) => {
    if (done) return;
    buffer = Buffer.concat([buffer, chunk]);
    if (buffer.length < 4) return;
    const size = buffer.readUInt32LE(0);
    if (size > MAX_MESSAGE) { reply({ ok: false, error: 'BAD_REQUEST' }); return; }
    if (buffer.length < 4 + size) return;
    try { reply(handle(JSON.parse(buffer.subarray(4, 4 + size).toString('utf8')))); } catch (error) { reply({ ok: false, error: error?.code || 'FAILED' }); }
  });
  process.stdin.on('end', () => { if (!done) process.exit(0); });
}
if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) serve();
