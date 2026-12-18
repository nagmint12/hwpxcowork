// [hwpx-cowork] GenOffice Docs 웹 탭 시험 서버 — 운영 서버(server/)와 따로 도는 시험용. 127.0.0.1 만, 빈 포트.
//   runtime\node.exe integrations/genoffice/web-docs/server.mjs --data <빈 임시 폴더> [--port 0]
//   → 'READY http://127.0.0.1:<port>' 한 줄. 편집기: /docs/?doc=<id>&title=<이름>&author=<이름>
// API(시험판 — 2단계에서 server/routes 로 옮길 꼴):
//   POST /api/office?name=a.docx  (본문 = 파일)            → 문서 만들기 {id,…}
//   GET  /api/office/:id                                    → 문서·제안 목록
//   GET  /api/office/:id/file  ·  PUT /api/office/:id/file  → 작업 파일 읽기 · 편집기 저장(replaceFile)
//   POST /api/office/:id/tool/:name  (JSON 인자)            → AI 도구 한 번(callOfficeTool — 모의 AI 자리)
//   POST /api/office/:id/proposals/:pid/(apply|reject|undo) → 제안 처리
import http from 'node:http';
import { promises as fs, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OfficeStore, OfficeError } from '../office-store.mjs';
import { callOfficeTool } from '../ai-tools.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(HERE, 'dist');
const MAX_BODY = 100 * 1024 * 1024;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.dic': 'text/plain; charset=utf-8', '.aff': 'text/plain; charset=utf-8' };

function argValue(name, fallback = null) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : fallback;
}
const known = new Set(['--data', '--port']);
for (let i = 2; i < process.argv.length; i += 2) {
  if (!known.has(process.argv[i])) { console.error(`모르는 인자: ${process.argv[i]} (쓸 수 있는 것: --data <폴더> --port <번호>)`); process.exit(1); }
}
const dataDir = argValue('--data');
if (!dataDir) { console.error('--data <빈 임시 폴더> 가 필요합니다(운영 data/ 를 쓰지 않는다)'); process.exit(1); }
if (!existsSync(path.join(DIST, 'index.html'))) { console.error('web-docs/dist 가 없습니다 — build.mjs 먼저'); process.exit(1); }
await fs.mkdir(dataDir, { recursive: true });
const store = new OfficeStore({ dir: dataDir });

const readBody = (req) => new Promise((resolve, reject) => {
  const chunks = []; let n = 0;
  req.on('data', (c) => { n += c.length; if (n > MAX_BODY) { reject(new OfficeError('TOO_LARGE', '파일이 너무 큽니다', 413)); req.destroy(); } else chunks.push(c); });
  req.on('end', () => resolve(Buffer.concat(chunks)));
  req.on('error', reject);
});
const send = (res, status, body, type = 'application/json; charset=utf-8') => {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};
const who = (req) => { try { return decodeURIComponent(req.headers['x-author'] || '사용자'); } catch { return '사용자'; } };

async function serveStatic(res, rel) {
  const file = path.resolve(DIST, '.' + path.posix.normalize('/' + rel));
  if (!file.startsWith(DIST)) return send(res, 403, { error: 'FORBIDDEN' });
  const target = rel === '' || rel.endsWith('/') ? path.join(file, 'index.html') : file;
  if (!existsSync(target)) return send(res, 404, { error: 'NOT_FOUND' });
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(target).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  res.end(await fs.readFile(target));
}

async function api(req, res, parts, url) {
  // parts: ['api','office', id?, ...]
  const [, , id, sub, pid, action, extra] = parts;
  if (!id) {
    if (req.method !== 'POST') return send(res, 405, { error: 'METHOD' });
    const name = url.searchParams.get('name') || 'document.docx';
    return send(res, 201, await store.create({ name, bytes: await readBody(req), by: who(req) }));
  }
  if (!sub) return send(res, 200, await store.get(id));
  if (sub === 'file') {
    if (req.method === 'GET') {
      const bytes = await fs.readFile(await store.filePath(id));
      return send(res, 200, bytes, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    }
    if (req.method === 'PUT') return send(res, 200, await store.replaceFile(id, await readBody(req), who(req)));
    return send(res, 405, { error: 'METHOD' });
  }
  if (sub === 'tool' && req.method === 'POST' && pid) {
    const args = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    const r = await callOfficeTool(store, pid, { ...args, doc: id }, { by: who(req) });
    return send(res, r.isError ? 422 : 200, r);
  }
  if (sub === 'proposals' && req.method === 'POST' && pid && !extra) {
    const fn = { apply: 'apply', reject: 'reject', undo: 'undo' }[action];
    if (!fn) return send(res, 404, { error: 'NOT_FOUND' });
    return send(res, 200, await store[fn](id, pid, who(req)));
  }
  return send(res, 404, { error: 'NOT_FOUND' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  try {
    if (parts[0] === 'docs') return await serveStatic(res, url.pathname.slice('/docs/'.length));
    if (parts[0] === 'api' && parts[1] === 'office') return await api(req, res, parts, url);
    if (url.pathname === '/') { res.writeHead(302, { Location: '/docs/' }); return res.end(); }
    return send(res, 404, { error: 'NOT_FOUND' });
  } catch (e) {
    const status = e instanceof OfficeError ? e.status : 500;
    if (status >= 500) console.error(e);
    return send(res, status, { error: e.code || 'ERROR', message: e.message, ...(e.envelope ? { genoffice: e.envelope } : {}) });
  }
});

// 빈 포트(0)를 받으면 Chromium 이 막는 포트(ERR_UNSAFE_PORT — 6666 등, 이 PC 의 동적 포트 범위가 낮아 실제로 걸렸다)는 피한다
const UNSAFE = new Set([1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);
const wanted = Number(argValue('--port', '0'));
const listen = (tries) => {
  server.listen(wanted, '127.0.0.1', () => {
    const port = server.address().port;
    if (!wanted && UNSAFE.has(port) && tries > 0) { server.close(() => listen(tries - 1)); return; }
    console.log(`READY http://127.0.0.1:${port}`);
  });
};
listen(20);
const stop = async () => { server.close(); await store.close(); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
if (process.env.HWPX_STOP_ON_STDIN_END === '1') { // 시험이 띄울 때: 부모가 stdin 을 닫으면(죽어도) 끝
  process.stdin.on('end', stop);
  process.stdin.resume();
}
