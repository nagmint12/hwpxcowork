// [hwpx-cowork] GenOffice Docs 화면의 Electron preload(window.desktop)를 웹에서 대신한다 — 시험판.
// build.mjs 가 이 파일에 DesktopApi 의 메서드 목록·반환 꼴(GenOffice shared/ipc.ts 를 TypeScript 검사기로 읽은 것)을 넣어
// dist/hwpx-bridge.js 로 낸다. 모듈 스크립트(편집기)보다 먼저 도는 보통 스크립트다(CSP script-src 'self' — 같은 곳에서 내려준다).
//
// 이어 주는 것: 문서 열기(consumePendingOpenDocx → 우리 서버의 작업 파일), 저장(saveDocx → PUT), 언어·테마·작성자.
// 나머지는 꼴에 맞는 빈 답(목록 → [], {ok} → {ok:false}, 구독 → 풀기 함수, …). GenOffice 안 AI(aiStream·aiChat …)는 일부러 막는다
// — AI 는 hwpx-cowork 의 AI 작업 창·대화로만(사용자 결정 '내 방식 그대로').
(function () {
  'use strict';
  var API = /*__API__*/ {};
  var DEFAULTS = /*__DEFAULTS__*/ {};
  var OFF = 'hwpx-cowork 웹에서는 쓰지 않는 기능입니다';
  // GenOffice 의 AI 옆 창·선택 글 AI 단추는 숨긴다(DEFAULT_AI_PANEL_PREFS 에서 둘만 끔)
  var PANEL = { side: 'left', fontSize: 'default', customFontSize: 14, spellcheck: true, openInNewDocs: false, showAiSidebar: false, showAiAskTrigger: false };
  function resolved(v) { return function () { return Promise.resolve(typeof v === 'function' ? v() : v); }; }
  var q = new URLSearchParams(location.search);
  var docId = q.get('doc') || '';
  var author = q.get('author') || '사용자';
  var base = (q.get('api') || '/api/office').replace(/\/$/, '');
  var calls = Object.create(null);
  var listeners = Object.create(null);

  function note(name) { calls[name] = (calls[name] || 0) + 1; }
  function unsubscribeFor(name) {
    return function (handler) {
      (listeners[name] = listeners[name] || []).push(handler);
      return function () { listeners[name] = (listeners[name] || []).filter(function (h) { return h !== handler; }); };
    };
  }
  function empty(kind) {
    switch (kind) {
      case 'array': return [];
      case 'false': return false;
      case 'zero': return 0;
      case 'string': return '';
      case 'object': return {};
      case 'notok': return { ok: false, error: 'hwpx-cowork 웹에서는 아직 쓸 수 없는 기능입니다' };
      case 'void': return undefined;
      default: return null;
    }
  }

  var title = q.get('title') || 'document';
  var docPath = '/office/' + docId + '/' + title + '.docx';
  var opened = false;
  // 서버 판 — 편집기가 연 판·저장한 판. 서버 판이 이것과 다르면 바깥(AI 제안 반영·거절 등)에서 바뀐 것
  var state = { version: null, reopened: 0, conflict: false, lastSave: null };
  var waits = { closeCheck: [], save: [] };
  // 로그인 토큰: 같은 곳(origin)의 부모 창이 주는 손잡이 → 없으면 hwpx-cowork 웹이 쓰는 localStorage 'hwpx.token'. 주소(URL)에는 싣지 않는다
  function authHeaders(extra) {
    var h = extra || {};
    var t = null;
    try { t = window.parent && window.parent !== window && typeof window.parent.__hwpxOfficeToken === 'function' ? window.parent.__hwpxOfficeToken() : null; } catch (e) { t = null; }
    if (!t) { try { t = localStorage.getItem('hwpx.token'); } catch (e) { t = null; } }
    if (t) h.Authorization = 'Bearer ' + t;
    return h;
  }
  // ── 설치 글꼴(2026-12-02 사용자 보고 'office 에서 내 PC 글꼴이 렌더링되지 않는다') — GenOffice Docs 메인의 docs:font-metrics·docs:font-aliases 대신.
  //   서버(그 사람의 GenOffice 하위 프로세스)가 서버 PC 글꼴 이름표로 답하고(GenOffice @genoffice/font-metrics 그대로), 이 브라우저가 실제로 그 이름을
  //   그릴 때만 받는다 — 다른 PC 에서 연 사람에게 서버에만 있는 글꼴을 '설치됨'으로 알리지 않게(그때는 예전처럼 대체 글꼴).
  //   예전 다리는 늘 '설치 안 됨'·'다른 이름 없음'으로 답해 PC 에 있는 한글 이름 글꼴(함초롬바탕·HY견고딕 등)이 바탕으로 바뀌었다.
  var fontSeen = Object.create(null);
  var metricsAsked = Object.create(null);
  // GenOffice Docs 의 isFontAvailable 과 같은 셈(섞인 글자 폭을 두 기본 글꼴과 견줌 — 폭이 그대로면 없는 글꼴)
  function browserHasFont(name) {
    var key = String(name || '');
    if (key in fontSeen) return fontSeen[key];
    var ok = false;
    try {
      var c = document.createElement('canvas').getContext('2d');
      if (c) {
        var sample = '한글あア中文abcWXYmm123', quoted = '"' + key.replace(/"/g, '') + '"';
        var width = function (f) { c.font = '32px ' + f; return c.measureText(sample).width; };
        ok = width(quoted + ', monospace') !== width('monospace') || width(quoted + ', serif') !== width('serif');
      }
    } catch (e) { ok = false; }
    fontSeen[key] = ok;
    return ok;
  }
  // [hwpx-cowork] 2026-12-07 'KoPub돋움체 Bold' 처럼 Windows 가 굵은꼴로 묶어 이름만으로는 못 찾는 PC 글꼴: 같은 이름의 local() 글꼴로 등록해 본다
  //   (local() 은 글꼴의 전체 이름·PostScript 이름으로 찾는다 — 한/글 편집기가 같은 길로 그린다). 등록에 성공하면 그 이름으로 그린다.
  var localTried = Object.create(null);
  function ensureLocalFace(name) {
    var key = String(name || '');
    if (browserHasFont(key)) return Promise.resolve(true);
    if (key in localTried) return localTried[key];
    var p = Promise.resolve(false);
    try {
      if (typeof FontFace === 'function' && document.fonts) {
        var q = key.replace(/["\\]/g, '');
        var face = new FontFace(q, 'local("' + q + '"), local("' + q.replace(/\s+/g, '') + '")');
        p = face.load().then(function (f) { document.fonts.add(f); delete fontSeen[key]; return true; }, function () { return false; });
      }
    } catch (e) { p = Promise.resolve(false); }
    localTried[key] = p;
    return p;
  }
  function fontFetch(url, init) {
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 15000) : null;
    return fetch(url, Object.assign({ cache: 'no-store', signal: ctl ? ctl.signal : undefined }, init))
      .then(function (r) { return r.ok ? r.json() : null; }, function () { return null; })
      .then(function (j) { if (timer) clearTimeout(timer); return j; }, function () { if (timer) clearTimeout(timer); return null; });
  }
  function metaVersion() {
    return fetch(base + '/' + docId, { cache: 'no-store', headers: authHeaders() }).then(function (r) { return r.ok ? r.json() : null; }).then(function (m) { return m ? m.version : null; }, function () { return null; });
  }
  // ── 파일 기능 도우미 ──
  function notifyParent(cmd, extra) {
    try { if (window.parent && window.parent !== window) { window.parent.postMessage(Object.assign({ hwpxOffice: cmd, doc: docId, app: 'docs' }, extra || {}), location.origin); return true; } } catch (e) { /* 부모 없음 */ }
    return false;
  }
  function flash(text) {
    var el = document.getElementById('hwpx-docs-notice');
    if (!el) { el = document.createElement('div'); el.id = 'hwpx-docs-notice'; el.setAttribute('role', 'status'); el.style.cssText = 'position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:99999;background:#fff4e5;color:#7a3e00;border:1px solid #f0c27b;border-radius:8px;padding:8px 14px;font:14px sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.15)'; (document.body || document.documentElement).appendChild(el); }
    el.textContent = text; clearTimeout(el._t); el._t = setTimeout(function () { el.remove(); }, 5000);
  }
  function withExt(name, ext) { var n = String(name || 'document').split(/[\\/]/).pop().replace(/[\u0000-\u001f<>:"|?*]/g, '_').trim() || 'document'; return n.toLowerCase().endsWith(ext) ? n : n.replace(/\.(docx|html?|md|pdf)$/i, '') + ext; }
  function saveBlob(blob, name) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a'); a.href = url; a.download = name; a.style.display = 'none';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
    flash('내려받기: ' + name);
    return name;
  }
  function later(fn) { return new Promise(function (ok) { setTimeout(function () { ok(fn()); }, 0); }); }
  function b64(u8) { var s = ''; for (var i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
  function pickFile(accept) {
    return new Promise(function (resolve) {
      var input = document.createElement('input'); input.type = 'file'; input.accept = accept || ''; input.style.display = 'none';
      var done = false;
      function finish(f) { if (done) return; done = true; input.remove(); resolve(f || null); }
      input.addEventListener('change', function () { finish(input.files && input.files[0]); });
      input.addEventListener('cancel', function () { finish(null); });
      document.body.appendChild(input); input.click();
    });
  }

  // 편집기는 dataUrl 을 머리글 없이 한 번 읽는다 — 토큰을 붙여 먼저 받아 blob: 주소로 넘긴다(build.mjs 가 CSP connect-src 에 blob: 을 더함)
  function openResult() {
    return fetch(base + '/' + docId + '/file', { cache: 'no-store', headers: authHeaders() }).then(function (r) {
      if (!r.ok) throw new Error('문서를 받지 못했습니다(HTTP ' + r.status + ')');
      return r.blob();
    }).then(function (blob) {
      var url = URL.createObjectURL(blob);
      setTimeout(function () { URL.revokeObjectURL(url); }, 120000);
      return { path: docPath, name: title + '.docx', dataUrl: url, hash: '' };
    });
  }

  var own = {
    getLanguage: function () { return Promise.resolve(q.get('lang') || 'ko'); },
    getSystemLocale: function () { return Promise.resolve('ko-KR'); },
    getTheme: function () { return Promise.resolve('light'); },
    getDocumentTheme: function () { return Promise.resolve('follow'); },
    getAuthorName: function () { return Promise.resolve(author); },
    consumeNewBlankDoc: function () { return Promise.resolve(false); },
    // ── 파일 기능(2026-11-30 오후): 데스크톱의 운영체제 대화상자·인쇄를 브라우저 길로 ──
    // 열기 = 부모(hwpx-cowork)의 [파일 열기] — 고른 파일을 문서함에 올려 새 탭으로(서버 경로를 고르지 않는다)
    openDocx: function () { if (!notifyParent('file:open')) flash('hwpx-cowork 문서함에서 파일을 여세요'); return Promise.resolve(null); },
    // 다른 이름으로 저장 = 이 문서에 저장한 뒤 같은 내용을 파일로 받기(편집기는 이 문서를 계속 고친다 — 경로는 그대로)
    saveDocxAs: function (defaultName, data) {
      return own.saveDocx(docPath, data, false).then(function (r) {
        if (!r || !r.ok) return { ok: false, error: (r && r.error) || '저장하지 못했습니다' };
        saveBlob(new Blob([data], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), withExt(defaultName || title, '.docx'));
        return { ok: true, path: docPath };
      });
    },
    // 인쇄·PDF 로 내보내기 = 브라우저 인쇄(데스크톱도 이 화면을 그대로 인쇄한다 — 편집기의 인쇄용 꼴). PDF 는 인쇄 창의 'PDF로 저장'
    print: function () { flash('인쇄 창을 엽니다'); return later(function () { window.print(); return { ok: true }; }); },
    exportPdf: function () { flash('인쇄 창을 엽니다 — PDF 로 받으려면 대상에서 ‘PDF로 저장’을 고르세요'); return later(function () { window.print(); return { ok: true, path: '브라우저 인쇄' }; }); },
    exportHtml: function (defaultName, html) { return Promise.resolve({ ok: true, path: saveBlob(new Blob([String(html || '')], { type: 'text/html;charset=utf-8' }), withExt(defaultName || title, '.html')) }); },
    exportMarkdown: function (defaultName, markdown, images) {
      var n = (images || []).length;
      if (n) flash('Markdown 글만 받습니다 — 그림 ' + n + '개는 함께 받지 않습니다');
      return Promise.resolve({ ok: true, path: saveBlob(new Blob([String(markdown || '')], { type: 'text/markdown;charset=utf-8' }), withExt(defaultName || title, '.md')), imagesDropped: n });
    },
    // 그림 넣기 = 브라우저 파일 고르기
    pickImage: function () {
      return pickFile('image/png,image/jpeg,image/gif').then(function (f) {
        if (!f) return null;
        if (!/^image\/(png|jpeg|gif)$/.test(f.type)) { flash('PNG·JPEG·GIF 그림만 넣을 수 있습니다'); return null; }
        return f.arrayBuffer().then(function (ab) { return { base64: b64(new Uint8Array(ab)), mime: f.type, name: f.name, path: '', url: '' }; });
      });
    },
    saveImageAs: function (src) {
      return fetch(String(src || ''), { cache: 'no-store' }).then(function (r) {
        if (!r.ok) return { ok: false, error: 'HTTP ' + r.status };
        return r.blob().then(function (b) { var ext = (b.type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace(/[^a-z0-9]/g, ''); return { ok: true, path: saveBlob(b, 'image.' + ext) }; });
      }, function (e) { return { ok: false, error: String(e && e.message || e) }; });
    },
    consumePendingOpenDocx: function () {
      // 한 번만 — 편집기가 다시 물으면 null(같은 탭에 두 번 열지 않는다)
      if (opened || !docId) return Promise.resolve(null);
      opened = true;
      return metaVersion().then(function (v) { state.version = v; return openResult(); });
    },
    saveDocx: function (path, data, auto) {
      state.saving = (state.saving || 0) + 1;
      // 이 편집기가 연 판을 함께 보낸다 — 그새 다른 곳(반영·되돌리기·다른 사람 저장)에서 판이 올랐으면 서버가 덮어쓰지 않고 409
      var h = { 'Content-Type': 'application/octet-stream', 'X-Author': encodeURIComponent(author), 'X-Auto-Save': auto ? '1' : '0' };
      if (state.version != null) h['X-Base-Version'] = String(state.version);
      var done = fetch(base + '/' + docId + '/file', {
        method: 'PUT', body: data,
        headers: authHeaders(h),
      }).then(function (r) {
        if (r.status === 409) {
          return r.json().catch(function () { return {}; }).then(function (j) {
            state.conflict = true; showConflict(j.message, data);
            return { ok: false, error: j.message || '다른 곳에서 문서가 바뀌어 저장하지 않았습니다' };
          });
        }
        if (!r.ok) return r.text().then(function (t) { return { ok: false, error: t || ('HTTP ' + r.status) }; });
        return r.json().then(function (m) { state.version = m.version; state.lastSave = m.version; state.conflict = false; hideConflict(); return { ok: true }; });
      }, function (e) { return { ok: false, error: String(e && e.message || e) }; });
      return done.then(function (res) { state.saving--; var w = waits.save.splice(0); w.forEach(function (f) { f(res); }); return res; });
    },
    reportCloseCheck: function (s) {
      var w = waits.closeCheck.splice(0); w.forEach(function (f) { f(s || { dirty: false }); });
    },
    writeRecoveryCopy: function () { return Promise.resolve({ ok: true }); },
    confirmDocumentReplace: function () { return Promise.resolve(true); },
    // 설치 글꼴의 세로 크기 — 이 브라우저가 그 이름을 그리지 못하면 묻지 않고 '설치 안 됨'(null)
    fontMetrics: function (family) {
      var key = String(family || '');
      if (!key || key.length > 256 || !docId) return Promise.resolve(null);
      if (!metricsAsked[key]) {
        metricsAsked[key] = ensureLocalFace(key).then(function (ok) {
          if (!ok) return null;
          return fontFetch(base + '/' + docId + '/fonts/metrics?family=' + encodeURIComponent(key), { headers: authHeaders() })
            .then(function (j) { return (j && j.metrics) || null; });
        });
      }
      return metricsAsked[key];
    },
    // 지역 이름 → 같은 글꼴의 다른 이름(영문 이름 먼저) — 이 브라우저가 그리는 이름만 남긴다
    fontAliases: function (names) {
      var list = (Array.isArray(names) ? names : []).filter(function (n) { return typeof n === 'string' && n && n.length <= 256; }).slice(0, 512);
      if (!list.length || !docId) return Promise.resolve({});
      return fontFetch(base + '/' + docId + '/fonts/aliases', { method: 'POST', headers: authHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ names: list }) })
        .then(function (j) {
          var got = (j && j.aliases) || {}, out = {};
          Object.keys(got).forEach(function (n) {
            var a = (Array.isArray(got[n]) ? got[n] : []).filter(function (x) { return typeof x === 'string' && browserHasFont(x); });
            if (a.length) out[n] = a;
          });
          return out;
        });
    },
    getKeyOverrides: resolved({}),
    getMeasurementUnit: resolved(null),
    setMeasurementUnit: resolved(null),
    getAutoSaveDefault: resolved({ on: false, updatedAt: 0 }),
    getAiPanelPrefs: resolved(PANEL),
    setAiPanelPrefs: resolved(PANEL),
    spellLanguages: resolved({ active: [], available: [] }),
    spellSetLanguages: resolved({ active: [], available: [] }),
    pickTheme: resolved(null),
    pickLinkFile: resolved(null),
    claimLinkSource: resolved(null),
    kbRead: resolved({ text: '', totalChars: 0, offset: 0 }),
    addAttachmentPaths: resolved({ accepted: [], rejected: [OFF] }),
    addPastedImage: resolved({ accepted: [], rejected: [OFF] }),
    // GenOffice 안 AI·클라우드는 끈다 — AI 는 hwpx-cowork 의 AI 작업 창에서
    getAiSettings: resolved(function () { return JSON.parse(JSON.stringify(DEFAULTS.aiSettings || {})); }),
    aiGskStatus: resolved({ loggedIn: false }),
    webSearch: resolved({ results: [], method: 'off', error: OFF }),
    imageSearch: resolved({ images: [], method: 'off', error: OFF }),
    analyzeMedia: resolved({ error: OFF }),
    aiGenerateImage: resolved({ error: OFF }),
    aiStream: function () { return Promise.reject(new Error(OFF)); },
    aiChat: resolved({ ok: false, error: OFF }),
  };

  var desktop = {};
  Object.keys(API).forEach(function (name) {
    var spec = API[name];
    if (own[name]) { desktop[name] = function () { note(name); return own[name].apply(null, arguments); }; return; }
    if (spec.kind === 'unsubscribe') { var sub = unsubscribeFor(name); desktop[name] = function (h) { note(name); return sub(h); }; return; }
    if (spec.kind === 'value') return;
    desktop[name] = function () {
      note(name);
      var v = empty(spec.kind);
      return spec.promise === false ? v : Promise.resolve(v);
    };
  });

  window.desktop = desktop;
  // 이름 짓기·프로젝트(GenOffice 문서함) 다리 — 쓰지 않는다. 부르면 null
  function nullBridge(prefix) {
    return new Proxy({}, { get: function (_t, k) { return k === 'then' ? undefined : function () { note(prefix + String(k)); return Promise.resolve(null); }; } });
  }
  window.aiNamingApi = nullBridge('aiNamingApi.');
  window.projectApi = nullBridge('projectApi.');
  function emit(name, payload) {
    (listeners[name] || []).forEach(function (h) { try { h(payload); } catch (e) { console.error(e); } });
    return (listeners[name] || []).length;
  }
  /** 편집기에 아직 저장 안 한 고침이 있는가 — main 의 닫기 전 확인(onCloseCheck → reportCloseCheck)과 같은 길 */
  function isDirty() {
    return new Promise(function (resolve) {
      waits.closeCheck.push(function (s) { resolve(!!s.dirty); });
      if (!emit('onCloseCheck')) { waits.closeCheck.length = 0; resolve(false); }
      setTimeout(function () { resolve(false); }, 3000);
    });
  }
  /**
   * 판 충돌 알림 — 서버가 저장을 막았다(덮어쓰지 않음). 편집기의 고침은 그대로이고, 막힌 저장 바이트가 있으면 파일로 받을 수 있다.
   * [새 판 다시 열기] = 내 고침을 버리고 서버 판을 같은 탭에.
   */
  function showConflict(message, bytes) {
    var show = function () {
      var el = document.getElementById('hwpx-docs-conflict');
      if (!el) {
        el = document.createElement('div'); el.id = 'hwpx-docs-conflict'; el.setAttribute('role', 'alert');
        el.style.cssText = 'position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:99999;max-width:min(680px,94vw);background:#fff4e5;color:#7a3e00;border:1px solid #f0c27b;border-radius:8px;padding:10px 14px;font:14px/1.5 sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.15);display:flex;gap:10px;align-items:center;flex-wrap:wrap';
        var msg = document.createElement('span'); msg.className = 'hwpx-conflict-msg'; msg.style.flex = '1 1 240px';
        var mk = function (label, id, fn) { var b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.setAttribute('data-hwpx', id); b.style.cssText = 'border:1px solid #d9a35c;background:#fff;color:#7a3e00;border-radius:6px;padding:4px 10px;font:inherit;cursor:pointer'; b.addEventListener('click', fn); return b; };
        el.appendChild(msg);
        el.appendChild(mk('내 고침 파일로 받기', 'conflict-copy', function () {
          if (!state.rejectedBytes) return;
          var url = URL.createObjectURL(new Blob([state.rejectedBytes], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }));
          var a = document.createElement('a'); a.href = url; a.download = title + ' (내 고침).docx'; document.body.appendChild(a); a.click(); a.remove();
          setTimeout(function () { URL.revokeObjectURL(url); }, 30000);
        }));
        el.appendChild(mk('새 판 다시 열기', 'conflict-reopen', function () {
          if (confirm('저장하지 못한 고침을 버리고 서버의 새 판을 엽니다. 계속할까요?')) reopen();
        }));
        document.body.appendChild(el);
      }
      if (bytes) state.rejectedBytes = bytes;
      el.querySelector('[data-hwpx="conflict-copy"]').style.display = state.rejectedBytes ? '' : 'none';
      el.querySelector('.hwpx-conflict-msg').textContent = message || '다른 곳에서 문서가 바뀌었습니다 — 저장하면 덮어쓰지 않고 막습니다. 내 고침을 버리려면 새 판을 다시 여세요.';
    };
    if (document.body) show(); else addEventListener('DOMContentLoaded', show);
  }
  function hideConflict() { var el = document.getElementById('hwpx-docs-conflict'); if (el) el.remove(); state.rejectedBytes = null; }

  /** 편집기 저장 — 메뉴 명령 'save'(Ctrl+S 와 같음)를 보내고 saveDocx 가 끝나기를 기다린다 */
  function save() {
    return new Promise(function (resolve) {
      waits.save.push(resolve);
      if (!emit('onMenuCommand', 'save')) { waits.save.length = 0; resolve({ ok: false, error: 'no listener' }); }
    });
  }
  /** 서버 판을 같은 탭에 다시 연다 — main 의 'docs:opened' 와 같은 길 */
  function reopen() {
    return metaVersion().then(function (v) {
      state.version = v;
      return openResult().then(function (r) { state.reopened++; state.conflict = false; hideConflict(); return emit('onOpenDocx', r); });
    });
  }
  /** 바깥에서 판이 바뀌었으면: 저장 안 한 고침이 없을 때만 다시 열고, 있으면 conflict 로 표시(그 고침을 버리지 않는다) */
  function check() {
    if (state.saving) return Promise.resolve('saving'); // 내 저장이 도는 동안의 판 차이는 바깥 변경이 아니다
    return metaVersion().then(function (v) {
      if (state.saving) return 'saving';
      if (v == null || state.version == null || v === state.version) return 'same';
      return isDirty().then(function (dirty) {
        if (dirty) { if (!state.conflict) showConflict(); state.conflict = true; return 'conflict'; }
        return reopen().then(function () { return 'reopened'; });
      });
    });
  }
  var watchMs = Number(q.get('watch') || 0);
  if (watchMs > 0) {
    var busy = false;
    setInterval(function () { if (busy) return; busy = true; check().then(function () { busy = false; }, function () { busy = false; }); }, Math.max(300, watchMs));
  }
  // 바깥(호스트 탭·시험)에서 쓰는 손잡이: 저장 안 한 고침 확인·저장·다시 열기·판 확인, 다리 호출 수
  window.__hwpxBridge = { calls: calls, docId: docId, state: state, emit: emit, isDirty: isDirty, save: save, reopen: reopen, check: check };
})();
