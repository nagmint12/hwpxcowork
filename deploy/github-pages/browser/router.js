// 서버 라우터(express 꼴)를 브라우저의 Request → Response 로 부른다. 이어 쓰는 응답(알림 줄·첨부 내려받기)도 낸다.
import { Buffer } from 'buffer/';
import files from './files.js';
import { ServiceError } from '../../../server/service.js';

export function errorResponse(error) {
  if (error instanceof ServiceError) return Response.json({ error: error.code, message: error.message, ...(error.extra || {}) }, { status: error.status || 500 });
  if (error?.type === 'entity.too.large') return Response.json({ error: 'TOO_LARGE', message: '파일이 너무 큽니다' }, { status: 413 });
  if (error?.code === 'BAD_ARG') return Response.json({ error: error.code, message: error.message }, { status: 400 });
  console.error('[server]', error);
  return Response.json({ error: 'internal', message: error?.message || String(error) }, { status: error?.status || 500 });
}

export function createRouter(user) {
  const routes = [];
  const app = { disable() {}, set() {} };
  const add = (method, pattern, handlers) => { for (const one of [pattern].flat()) routes.push({ method, parts: one.split('/'), prefix: method === '*', handlers: handlers.flat().filter(Boolean) }); };
  for (const method of ['get', 'post', 'patch', 'put', 'delete']) app[method] = (pattern, ...handlers) => add(method.toUpperCase(), pattern, handlers);
  app.use = (pattern, ...handlers) => (typeof pattern === 'string' ? add('*', pattern, handlers) : add('*', '', [pattern, ...handlers]));

  async function dispatch(request, pathname) {
    const url = new URL(request.url);
    const parts = pathname.split('/');
    const query = {}; for (const [k, v] of url.searchParams) query[k] = Object.hasOwn(query, k) ? [query[k], v].flat() : v;
    const listeners = {};
    const emit = (event, value) => { for (const fn of (listeners[event] || []).splice(0)) try { fn(value); } catch (error) { console.error('[server] 응답 정리', error); } };
    const req = { method: request.method, user, authKind: 'token', path: pathname, url: pathname + url.search, originalUrl: pathname + url.search, query, headers: Object.fromEntries(request.headers), ip: '127.0.0.1', socket: {},
      on() { return req; }, once() { return req; } };
    // 문서를 떠나며 보내는 저장도 끝까지 붙잡는다(편집기는 완료 응답을 받아들인다)
    if (request.method === 'PUT' && /\/(?:live|drafts\/mine)$/.test(pathname)) delete query.departure;
    req.get = req.header = name => request.headers.get(name) ?? undefined;
    if (!['GET', 'HEAD'].includes(request.method)) {
      const bytes = Buffer.from(await request.arrayBuffer());
      if (request.headers.get('content-type')?.includes('application/json')) {
        try { req.body = bytes.length ? JSON.parse(bytes.toString('utf8')) : {}; } catch { return Response.json({ error: 'BAD_JSON', message: 'JSON 본문을 읽지 못했습니다' }, { status: 400 }); }
      } else req.body = bytes;
    }
    const headers = new Headers({ 'Cache-Control': 'no-store' });
    let status = 200, result = null, stream = null, settle;
    const answered = new Promise(resolve => { settle = resolve; });
    const respond = response => { if (!result) { result = response; res.headersSent = true; settle(response); } return res; };
    const open = () => {
      if (stream) return;
      const body = new ReadableStream({ start(controller) { stream = controller; }, cancel() { res.destroyed = true; emit('close'); } });
      respond(new Response(body, { status, headers }));
    };
    const res = {
      headersSent: false, writableEnded: false, destroyed: false, locals: {}, get statusCode() { return status; }, set statusCode(value) { status = value; },
      on(event, fn) { (listeners[event] ||= []).push(fn); return res; }, once(event, fn) { return res.on(event, fn); }, off() { return res; }, removeListener() { return res; }, emit(event, value) { emit(event, value); return true; },
      setHeader(key, value) { headers.set(key, String(value)); return res; }, getHeader: key => headers.get(key), removeHeader(key) { headers.delete(key); return res; },
      set(key, value) { if (typeof key === 'object') for (const [k, v] of Object.entries(key)) headers.set(k, String(v)); else headers.set(key, String(value)); return res; },
      append(key, value) { headers.append(key, value); return res; },
      vary(name) { headers.append('Vary', name); return res; },
      type(value) { return res.set('Content-Type', value.includes('/') ? value : { json: 'application/json', html: 'text/html; charset=utf-8', text: 'text/plain; charset=utf-8' }[value] || 'application/octet-stream'); },
      status(code) { status = code; return res; }, sendStatus(code) { status = code; return res.send(String(code)); },
      writeHead(code, values = {}) { status = code; for (const [k, v] of Object.entries(values)) if (!/^connection$/i.test(k)) headers.set(k, v); return res; },
      flushHeaders() { open(); },
      write(chunk) { open(); if (res.destroyed) return false; try { stream.enqueue(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : new Uint8Array(chunk)); } catch { res.destroyed = true; emit('close'); return false; } return true; },
      end(chunk) {
        if (res.writableEnded) return res; if (chunk != null && stream) res.write(chunk); res.writableEnded = true;
        if (stream) { try { stream.close(); } catch { /* 이미 닫힘 */ } } else respond(new Response([204, 205, 304].includes(status) ? null : chunk ?? null, { status, headers }));
        emit('finish'); emit('close'); return res;
      },
      json(value) { if (!headers.has('Content-Type')) res.type('application/json; charset=utf-8'); return res.send(JSON.stringify(value)); },
      send(value) { if (value != null && typeof value === 'object' && !ArrayBuffer.isView(value)) return res.json(value); return res.end(value); },
      sendFile(file) { return res.send(files.readFileSync(file)); },
      destroy(error) { res.destroyed = true; if (stream) { try { stream.error(error || new Error('closed')); } catch { /* 이미 닫힘 */ } } else respond(errorResponse(error || new Error('closed'))); emit('close'); return res; },
    };
    const run = async () => {
      for (const route of routes) {
        if (route.prefix ? route.parts.length > parts.length : route.method !== request.method || route.parts.length !== parts.length) continue;
        const params = {};
        if (!route.parts.every((part, index) => {
          if (!part.startsWith(':')) return part === parts[index];
          try { params[part.slice(1)] = decodeURIComponent(parts[index]); } catch { return false; } return true;
        })) continue;
        req.params = params;
        for (const handler of route.handlers) {
          let next = false;
          await handler(req, res, error => { if (error) throw error; next = true; });
          if (!next) return;
        }
      }
      respond(Response.json({ error: 'PAGES_UNAVAILABLE', message: '웹 편집기에는 없는 기능입니다.' }, { status: 404 }));
    };
    run().catch(error => { if (res.headersSent) res.destroy(error); else { respond(errorResponse(error)); emit('close'); } });
    return answered;
  }
  return { app, dispatch };
}
