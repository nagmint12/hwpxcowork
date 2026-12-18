// 시험 자식 프로세스 전용. 요청 본문·URL·인증 정보·문서 글은 기록하지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { channel } from 'node:diagnostics_channel';
import { createHash } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';

const dir = process.env.REVIEW_TRACE_DIR;
if (dir && path.isAbsolute(dir)) {
  const root = process.env.REVIEW_PROJECT;
  const unit = process.env.REVIEW_UNIT ||= path.basename(process.argv[1] || '');
  const log = path.join(dir, process.pid + '.jsonl');
  const seen = new Set();
  const record = data => {
    const json = JSON.stringify({ unit, ...data });
    if (seen.has(json)) return;
    seen.add(json);
    fs.appendFileSync(log, json + '\n');
  };

  // 가짜 fetch/CLI가 실제 연결로 빠지면 중지한다. 서버와 시험용 대역은 루프백으로만 연결한다.
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (...args) {
    const a = Array.isArray(args[0]) ? args[0] : args;
    const opts = typeof a[0] === 'object' ? a[0] : { port: a[0], host: typeof a[1] === 'string' ? a[1] : '' };
    if (opts?.port != null && (!/^(?:localhost|127(?:\.\d{1,3}){3}|::1|::ffff:127\.0\.0\.1|\[::1\])?$/i.test(opts.host || '') || Number(opts.port) === 8787)) {
      record({ blocked: 'non-test socket' });
      throw new Error('기능 검토에서 외부 또는 운영 포트 연결을 차단했습니다.');
    }
    return connect.apply(this, args);
  };

  const rel = file => typeof file === 'string' ? path.relative(root, file).replaceAll('\\', '/') : '';
  function guard(file) {
    const name = rel(file instanceof URL && file.protocol === 'file:' ? fileURLToPath(file) : file);
    if (/^(?:data(?:\/|$)|config\.json$|\.hwpx-cowork-secret$|\.env(?:\.local)?$)/i.test(name)) {
      record({ blocked: 'protected path' });
      throw new Error('기능 검토에서 운영 자료 접근을 차단했습니다.');
    }
    return name;
  }
  function input(name, bytes, encoding) {
    if (!/^(?:tests\/(?:fixtures|samples)|server\/templates|testdata|tutorial)\//.test(name)) return;
    if (typeof bytes !== 'string' && !Buffer.isBuffer(bytes)) return;
    const enc = typeof bytes === 'string' ? (typeof encoding === 'string' ? encoding : encoding?.encoding) || 'utf8' : null;
    record({ input: name, encoding: enc, sha256: createHash('sha256').update(bytes).digest('hex') });
  }
  const read = fs.readFileSync, readPromise = fs.promises.readFile;
  fs.readFileSync = function (file, ...args) {
    const name = guard(file);
    const bytes = read.call(this, file, ...args);
    input(name, bytes, args[0]);
    return bytes;
  };
  fs.promises.readFile = async function (file, ...args) {
    const name = guard(file);
    const bytes = await readPromise.call(this, file, ...args);
    input(name, bytes, args[0]);
    return bytes;
  };
  syncBuiltinESMExports();

  channel('http.server.response.finish').subscribe(({ request, response }) => {
    const route = request?.route?.path;
    if (typeof route !== 'string' || !/^\/(?:api\/|mcp(?:\/|$)|download(?:\/|$))/.test(route)) return;
    const method = request.route.methods?._all ? 'ALL' : request.method;
    record({ key: 'http:' + method + ' ' + route, status: response.statusCode });
    if (!route.startsWith('/mcp') || request.body?.method !== 'tools/call') return;
    const { name, arguments: arg } = request.body.params || {};
    const kind = /^\/mcp\/(docx|pptx|xlsx)\b/.exec(route)?.[1] || 'hwpx';
    const mark = (action, value) => {
      if (typeof value === 'string' && /^[a-z][a-z0-9_]{0,63}$/i.test(value)) record({ key: kind + ':' + action + ':' + value, status: response.statusCode });
    };
    mark('tool', name);
    if (name === 'read') mark('view', arg?.view);
    if (name === 'edit' && Array.isArray(arg?.ops)) for (const op of arg.ops) mark('op', op?.op);
  });
}
