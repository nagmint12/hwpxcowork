"use strict";
(() => {
  // vendor/genoffice/packages/ui/src/measurement.ts
  var TWIPS_PER = {
    in: 1440,
    cm: 1440 / 2.54,
    mm: 144 / 2.54,
    pt: 20,
    pi: 240
  };
  var MEASUREMENT_UNIT_CHANNELS = {
    get: "app:get-measurement-unit",
    set: "app:set-measurement-unit",
    changed: "app:measurement-unit-changed"
  };

  // integrations/genoffice/web-apps/electron-renderer.js
  var q = new URLSearchParams(location.search);
  var DOC = q.get("doc") || "";
  var APP = q.get("app") || "";
  var BASE = `/api/office/${encodeURIComponent(DOC)}/app`;
  if (typeof globalThis.process === "undefined") {
    globalThis.process = { platform: /Mac/i.test(navigator.platform) ? "darwin" : "win32", env: {}, versions: {}, type: "renderer" };
  }
  function token() {
    let t = null;
    try {
      t = window.parent && window.parent !== window && typeof window.parent.__hwpxOfficeToken === "function" ? window.parent.__hwpxOfficeToken() : null;
    } catch {
      t = null;
    }
    if (!t) {
      try {
        t = localStorage.getItem("hwpx.token");
      } catch {
        t = null;
      }
    }
    return t;
  }
  var headers = (extra = {}) => {
    const t = token();
    return t ? { ...extra, Authorization: `Bearer ${t}` } : extra;
  };
  var B = "\0b";
  var AB = "\0ab";
  var MAP = "\0map";
  var SET = "\0set";
  var DATE = "\0date";
  var b64 = (u8) => {
    let s = "";
    for (let i = 0; i < u8.length; i += 32768) s += String.fromCharCode.apply(null, u8.subarray(i, i + 32768));
    return btoa(s);
  };
  var unb64 = (s) => {
    const bin = atob(s);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8;
  };
  function encode(v) {
    if (v === null || v === void 0) return null;
    if (v instanceof ArrayBuffer) return { [AB]: b64(new Uint8Array(v)) };
    if (ArrayBuffer.isView(v)) return { [B]: b64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)), t: v.constructor.name };
    if (v instanceof Map) return { [MAP]: [...v.entries()].map(([k, x]) => [encode(k), encode(x)]) };
    if (v instanceof Set) return { [SET]: [...v].map(encode) };
    if (v instanceof Date) return { [DATE]: v.toISOString() };
    if (typeof File !== "undefined" && v instanceof File) return { name: v.name, size: v.size, type: v.type };
    if (Array.isArray(v)) return v.map(encode);
    if (typeof v === "object") {
      const o = {};
      for (const [k, x] of Object.entries(v)) if (x !== void 0 && typeof x !== "function") o[k] = encode(x);
      return o;
    }
    return v;
  }
  function decode(v) {
    if (v === null || typeof v !== "object") return v;
    if (Array.isArray(v)) return v.map(decode);
    if (B in v) return unb64(v[B]);
    if (AB in v) return unb64(v[AB]).buffer;
    if (MAP in v) return new Map(v[MAP].map(([k, x]) => [decode(k), decode(x)]));
    if (SET in v) return new Set(v[SET].map(decode));
    if (DATE in v) return new Date(v[DATE]);
    const o = {};
    for (const [k, x] of Object.entries(v)) o[k] = decode(x);
    return o;
  }
  var state = { sid: null, version: null, canEdit: false, dead: false, saving: 0, error: null, conflict: false };
  var listeners = /* @__PURE__ */ new Map();
  var dispatch = (ch, args) => {
    for (const fn of [...listeners.get(ch) || []]) {
      try {
        fn({ sender: ipcRenderer, ports: [] }, ...args);
      } catch (e) {
        console.error(e);
      }
    }
  };
  var ready = fetch(`${BASE}/session`, { method: "POST", headers: headers() }).then(async (r) => {
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.message || `\uD3B8\uC9D1\uAE30 \uC138\uC158\uC744 \uC5F4\uC9C0 \uBABB\uD588\uC2B5\uB2C8\uB2E4(HTTP ${r.status})`);
    Object.assign(state, { sid: j.sid, mediaKey: j.mediaKey || j.sid, version: j.version, canEdit: !!j.canEdit });
    pump();
    return j;
  });
  ready.catch((e) => {
    state.error = e.message;
    showNotice(e.message);
  });
  async function pump() {
    let since = 0;
    while (!state.dead) {
      try {
        const r = await fetch(`${BASE}/events?sid=${state.sid}&since=${since}`, { headers: headers(), cache: "no-store" });
        if (r.status === 404) {
          state.dead = true;
          showNotice("\uD3B8\uC9D1\uAE30 \uC138\uC158\uC774 \uB05D\uB0AC\uC2B5\uB2C8\uB2E4 \u2014 \uD0ED\uC744 \uB2E4\uC2DC \uC5EC\uC138\uC694");
          return;
        }
        if (!r.ok) {
          await new Promise((ok) => setTimeout(ok, 1500));
          continue;
        }
        const j = decode(await r.json());
        for (const e of j.events || []) {
          since = Math.max(since, e.seq);
          if (e.ch === "hwpx:saved") {
            state.version = e.args?.[0]?.version ?? state.version;
            state.conflict = false;
            hideConflict();
            settleSave({ ok: true, version: state.version });
            continue;
          }
          if (e.ch === "hwpx:conflict") {
            state.conflict = true;
            showConflict(e.args?.[0] || {});
            settleSave({ ok: false, error: e.args?.[0]?.message || "CONFLICT" });
            continue;
          }
          if (e.ch === "hwpx:download") {
            const d = e.args?.[0] || {};
            downloadUrl(`${BASE}/download?sid=${state.sid}&token=${encodeURIComponent(d.token || "")}`, d.name).catch((x) => showNotice(`\uB0B4\uB824\uBC1B\uC9C0 \uBABB\uD588\uC2B5\uB2C8\uB2E4: ${x.message}`));
            continue;
          }
          if (e.ch === "hwpx:pick") {
            answerPick(e.args?.[0] || {});
            continue;
          }
          dispatch(e.ch, e.args || []);
        }
      } catch {
        await new Promise((ok) => setTimeout(ok, 1500));
      }
    }
  }
  async function call(ch, args, send = false) {
    const own = !send && INTERCEPT[APP]?.[ch];
    if (own) return own(...args || []);
    return callRemote(ch, args, send);
  }
  async function callRemote(ch, args, send = false) {
    const s = await ready;
    const r = await fetch(`${BASE}/ipc`, { method: "POST", headers: headers({ "Content-Type": "application/json" }), body: JSON.stringify({ sid: s.sid, ch, args: encode(args), ...send ? { send: true } : {} }) });
    const bin = r.headers.get("x-hwpx-binary");
    if (!r.ok) {
      const e = await r.json().catch(() => ({}));
      throw new Error(`Error invoking remote method '${ch}': ${e.message || `HTTP ${r.status}`}`);
    }
    if (bin) {
      const ab = await r.arrayBuffer();
      return bin === "ab" ? ab : new Uint8Array(ab);
    }
    return decode((await r.json()).result);
  }
  var ipcRenderer = {
    invoke: (ch, ...args) => call(ch, args),
    send: (ch, ...args) => {
      call(ch, args, true).catch(() => {
      });
    },
    sendSync: () => void 0,
    sendToHost: () => {
    },
    postMessage: () => {
    },
    on(ch, fn) {
      if (!listeners.has(ch)) listeners.set(ch, /* @__PURE__ */ new Set());
      listeners.get(ch).add(fn);
      return ipcRenderer;
    },
    once(ch, fn) {
      const w = (...a) => {
        ipcRenderer.removeListener(ch, w);
        fn(...a);
      };
      return ipcRenderer.on(ch, w);
    },
    removeListener(ch, fn) {
      listeners.get(ch)?.delete(fn);
      return ipcRenderer;
    },
    off(ch, fn) {
      return ipcRenderer.removeListener(ch, fn);
    },
    removeAllListeners(ch) {
      if (ch) listeners.delete(ch);
      else listeners.clear();
      return ipcRenderer;
    }
  };
  var contextBridge = { exposeInMainWorld(key, api2) {
    window[key] = api2;
  }, exposeInIsolatedWorld() {
  } };
  var webUtils = { getPathForFile: () => "" };
  var SCHEME = /^(genoffice-[a-z-]+|md-asset|html-asset|html-preview):/i;
  var mediaUrl = (u) => state.mediaKey && typeof u === "string" && SCHEME.test(u) ? `/api/office-app/media?k=${state.mediaKey}&u=${encodeURIComponent(u)}` : u;
  for (const C of [window.HTMLImageElement, window.HTMLVideoElement, window.HTMLAudioElement, window.HTMLSourceElement, window.HTMLIFrameElement]) {
    const d = C && Object.getOwnPropertyDescriptor(C.prototype, "src");
    if (d?.set) Object.defineProperty(C.prototype, "src", { ...d, set(v) {
      d.set.call(this, mediaUrl(v));
    } });
  }
  var setAttr = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function(name, value) {
    return setAttr.call(this, name, name === "src" || name === "href" || name === "xlink:href" ? mediaUrl(value) : value);
  };
  var realFetch = window.fetch.bind(window);
  window.fetch = (input, init) => typeof input === "string" && SCHEME.test(input) ? realFetch(mediaUrl(input), init) : realFetch(input, init);
  var xhrOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function(m, u, ...rest) {
    return xhrOpen.call(this, m, mediaUrl(String(u)), ...rest);
  };
  var MENU_KEYS = {
    slides: { ch: "slides:menu", keys: { s: "save", z: "undo", y: "redo", "shift+z": "redo", "=": "zoom-in", "+": "zoom-in", "-": "zoom-out", "0": "zoom-reset" } },
    sheets: { ch: "menu:action", keys: { s: "save", z: "undo", y: "redo", "shift+z": "redo" } },
    // sheets-main.ts 앱 메뉴(sendMenuAction)
    // Markdown·HTML: GenOffice 셸 메뉴의 [저장](requestMarkdownSave → 화면에 save-request 알림). 되돌리기는 편집기(TipTap·CodeMirror)가 스스로 받는다
    markdown: { ch: "markdown:save-request", keys: { s: "save" } },
    html: { ch: "html:save-request", keys: { s: "save" } }
  };
  var SAVE_EVENT = { sheets: ["menu:action", "save"], markdown: ["markdown:save-request", "save"], html: ["html:save-request", "save"] };
  addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const key = (e.shiftKey ? "shift+" : "") + String(e.key || "").toLowerCase();
    if (APP === "pdf" && key === "s") {
      e.preventDefault();
      dispatch("pdf:close-save-request", [{ flushAll: false }]);
      return;
    }
    const menu = MENU_KEYS[APP];
    const cmd = menu?.keys[key];
    if (!cmd) return;
    const t = e.target;
    if ((cmd === "undo" || cmd === "redo") && t && (t.isContentEditable || /^(INPUT|TEXTAREA)$/.test(t.tagName))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    dispatch(menu.ch, [cmd]);
  }, true);
  window.__hwpxBridge = {
    app: APP,
    state,
    ready,
    async isDirty() {
      const s = await ready;
      const r = await fetch(`${BASE}/dirty?sid=${s.sid}`, { headers: headers() });
      return r.ok ? !!(await r.json()).dirty : false;
    },
    async save() {
      const s = await ready;
      if (SAVE_EVENT[APP]) return saveViaMenu();
      state.saving++;
      try {
        const r = await fetch(`${BASE}/save`, { method: "POST", headers: headers({ "Content-Type": "application/json" }), body: JSON.stringify({ sid: s.sid }) });
        const j = await r.json();
        if (j.version != null) state.version = j.version;
        return r.ok ? j : { ok: false, error: j.message };
      } finally {
        state.saving--;
      }
    }
  };
  var saveWaits = [];
  function settleSave(r) {
    for (const f of saveWaits.splice(0)) f(r);
  }
  async function saveViaMenu() {
    if (!await window.__hwpxBridge.isDirty()) return { ok: true, version: state.version, unchanged: true };
    state.saving++;
    try {
      return await new Promise((resolve) => {
        const timer = setTimeout(() => {
          const i = saveWaits.indexOf(done);
          if (i >= 0) saveWaits.splice(i, 1);
          resolve({ ok: false, error: "\uC800\uC7A5\uC774 30\uCD08 \uC548\uC5D0 \uB05D\uB098\uC9C0 \uC54A\uC558\uC2B5\uB2C8\uB2E4" });
        }, 3e4);
        function done(r) {
          clearTimeout(timer);
          resolve(r);
        }
        saveWaits.push(done);
        dispatch(SAVE_EVENT[APP][0], [SAVE_EVENT[APP][1]]);
      });
    } finally {
      state.saving--;
    }
  }
  addEventListener("pagehide", () => {
    if (state.sid) {
      try {
        navigator.sendBeacon(`/api/office-app/close?sid=${state.sid}`);
      } catch {
      }
    }
  });
  function showConflict({ version, message } = {}) {
    const show = () => {
      let el = document.getElementById("hwpx-app-conflict");
      if (!el) {
        el = document.createElement("div");
        el.id = "hwpx-app-conflict";
        el.setAttribute("role", "alert");
        el.style.cssText = "position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:99999;max-width:min(680px,94vw);background:#fff4e5;color:#7a3e00;border:1px solid #f0c27b;border-radius:8px;padding:10px 14px;font:14px/1.5 sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.15);display:flex;gap:10px;align-items:center;flex-wrap:wrap";
        const msg = document.createElement("span");
        msg.className = "hwpx-conflict-msg";
        msg.style.flex = "1 1 240px";
        const btn = (label, id, fn) => {
          const b = document.createElement("button");
          b.type = "button";
          b.textContent = label;
          b.dataset.hwpx = id;
          b.style.cssText = "border:1px solid #d9a35c;background:#fff;color:#7a3e00;border-radius:6px;padding:4px 10px;font:inherit;cursor:pointer";
          b.addEventListener("click", fn);
          return b;
        };
        el.append(
          msg,
          btn("\uB0B4 \uACE0\uCE68 \uD30C\uC77C\uB85C \uBC1B\uAE30", "conflict-copy", () => downloadCopy().catch((e) => {
            msg.textContent = `\uBC1B\uC9C0 \uBABB\uD588\uC2B5\uB2C8\uB2E4: ${e.message}`;
          })),
          btn("\uC0C8 \uD310 \uB2E4\uC2DC \uC5F4\uAE30", "conflict-reopen", () => {
            if (confirm("\uC800\uC7A5\uD558\uC9C0 \uBABB\uD55C \uACE0\uCE68\uC744 \uBC84\uB9AC\uACE0 \uC11C\uBC84\uC758 \uC0C8 \uD310\uC744 \uC5FD\uB2C8\uB2E4. \uACC4\uC18D\uD560\uAE4C\uC694?")) location.reload();
          })
        );
        document.body.appendChild(el);
      }
      el.querySelector(".hwpx-conflict-msg").textContent = `${message || "\uB2E4\uB978 \uACF3\uC5D0\uC11C \uBB38\uC11C\uAC00 \uBC14\uB00C\uC5B4 \uC800\uC7A5\uD558\uC9C0 \uC54A\uC558\uC2B5\uB2C8\uB2E4."}${version != null ? ` (\uC9C0\uAE08 \uD310 ${version})` : ""}`;
    };
    if (document.body) show();
    else addEventListener("DOMContentLoaded", show);
  }
  function hideConflict() {
    document.getElementById("hwpx-app-conflict")?.remove();
  }
  async function downloadCopy() {
    const s = await ready;
    const r = await fetch(`${BASE}/copy?sid=${s.sid}`, { headers: headers(), cache: "no-store" });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).message || `HTTP ${r.status}`);
    const cd = r.headers.get("content-disposition") || "";
    const m = /filename\*=UTF-8''([^;]+)/i.exec(cd);
    const url = URL.createObjectURL(await r.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = m ? decodeURIComponent(m[1]) : "copy";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3e4);
  }
  function showNotice(text, ms = 0) {
    const show = () => {
      let el = document.getElementById("hwpx-app-notice");
      if (!el) {
        el = document.createElement("div");
        el.id = "hwpx-app-notice";
        el.setAttribute("role", "status");
        el.style.cssText = "position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:99999;background:#fff4e5;color:#7a3e00;border:1px solid #f0c27b;border-radius:8px;padding:8px 14px;font:14px sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.15)";
        document.body.appendChild(el);
      }
      el.textContent = text;
      clearTimeout(el._t);
      if (ms) el._t = setTimeout(() => el.remove(), ms);
    };
    if (document.body) show();
    else addEventListener("DOMContentLoaded", show);
  }
  var OFFICE_KIND = { slides: "pptx", pdf: "pdf", sheets: "xlsx", markdown: "md", html: "html" }[APP] || "";
  function notifyParent(cmd, extra = {}) {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ hwpxOffice: cmd, doc: DOC, app: APP, ...extra }, location.origin);
        return true;
      }
    } catch {
    }
    return false;
  }
  var cleanName = (n, fallback) => String(n || "").split(/[\\/]/).pop().replace(/[\u0000-\u001f<>:"|?*]/g, "_").trim().slice(0, 150) || fallback;
  function saveBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = cleanName(name, "download");
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 6e4);
    showNotice(`\uB0B4\uB824\uBC1B\uAE30: ${a.download}`, 3500);
    return a.download;
  }
  async function downloadUrl(url, name) {
    const r = await fetch(url, { headers: headers(), cache: "no-store" });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).message || `HTTP ${r.status}`);
    const m = /filename\*=UTF-8''([^;]+)/i.exec(r.headers.get("content-disposition") || "");
    return saveBlob(await r.blob(), m ? decodeURIComponent(m[1]) : name);
  }
  async function saveCopy() {
    const r = await window.__hwpxBridge.save().catch((e) => ({ ok: false, error: e.message }));
    if (r && r.ok === false && !r.unchanged) {
      showNotice(`\uC800\uC7A5\uD558\uC9C0 \uBABB\uD574 \uBC1B\uC9C0 \uC54A\uC558\uC2B5\uB2C8\uB2E4: ${r.error || ""}`, 6e3);
      return null;
    }
    return downloadUrl(`/api/office/${encodeURIComponent(DOC)}/file`, `document.${OFFICE_KIND}`);
  }
  async function printViaBrowser(html, { asset = false, title = "" } = {}) {
    const s = await ready;
    const r = await fetch(`${BASE}/print?sid=${s.sid}${asset ? "&asset=1" : ""}&title=${encodeURIComponent(String(title || ""))}`, { method: "POST", headers: headers({ "Content-Type": "text/html; charset=utf-8" }), body: String(html || "") });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.message || `HTTP ${r.status}`);
    showNotice("\uC778\uC1C4 \uCC3D\uC744 \uC5FD\uB2C8\uB2E4 \u2014 PDF \uB85C \uBC1B\uC73C\uB824\uBA74 \uB300\uC0C1\uC5D0\uC11C \u2018PDF\uB85C \uC800\uC7A5\u2019\uC744 \uACE0\uB974\uC138\uC694", 6e3);
    return new Promise((resolve) => {
      const f = document.createElement("iframe");
      f.setAttribute("aria-hidden", "true");
      f.tabIndex = -1;
      f.dataset.hwpx = "print";
      f.style.cssText = "position:fixed;right:100%;bottom:100%;width:900px;height:1200px;border:0;visibility:hidden";
      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        setTimeout(() => f.remove(), 1e3);
        resolve(ok);
      };
      f.onload = async () => {
        try {
          const w = f.contentWindow;
          await Promise.race([w.document.fonts?.ready, new Promise((ok) => setTimeout(ok, 3e3))]);
          await Promise.all([...w.document.images].map((i) => i.complete ? null : new Promise((ok) => {
            i.onload = i.onerror = ok;
            setTimeout(ok, 5e3);
          })));
          await new Promise((ok) => setTimeout(ok, 200));
          w.focus();
          w.print();
          finish(true);
        } catch (e) {
          showNotice(`\uC778\uC1C4 \uCC3D\uC744 \uC5F4\uC9C0 \uBABB\uD588\uC2B5\uB2C8\uB2E4: ${e.message}`, 6e3);
          finish(false);
        }
      };
      setTimeout(() => finish(false), 10 * 60 * 1e3);
      f.src = `/api/office-app/print?sid=${s.sid}&token=${encodeURIComponent(j.token)}`;
      document.body.appendChild(f);
    });
  }
  var printOk = (name) => ({ ok: true, path: name || "\uBE0C\uB77C\uC6B0\uC800 \uC778\uC1C4" });
  function slidesPrintHtml(pages, widthPx, heightPx, fontCss = "") {
    const ratio = Number.isFinite(widthPx / heightPx) && heightPx > 0 ? Math.min(Math.max(widthPx / heightPx, 0.2), 5) : 16 / 9;
    const h = 7.5;
    const w = Math.round(ratio * h * 1e3) / 1e3;
    const page = (p) => typeof p === "string" ? `<img src="data:image/png;base64,${p}">` : p && p.svg ? p.svg : p && p.png ? `<img src="data:image/png;base64,${p.png}">` : "";
    const css = String(fontCss || "").replace(/<\/style/gi, "");
    return `<!doctype html><html><head><meta charset="utf-8"><style>${css}
@page { size: ${w}in ${h}in; margin: 0; } html, body { margin: 0; padding: 0; }
.page { position: relative; width: ${w}in; height: ${h}in; overflow: hidden; page-break-after: always; } .page:last-child { page-break-after: auto; }
.page img, .page > svg { display: block; width: 100%; height: 100%; }</style></head><body>${(pages || []).map((p) => `<div class="page">${page(p)}</div>`).join("")}</body></html>`;
  }
  function sheetPrintHtml(req) {
    const size = typeof req.pageSize === "string" ? `${req.pageSize}${req.landscape ? " landscape" : ""}` : req.pageSize ? `${req.pageSize.width}in ${req.pageSize.height}in` : "A4";
    const m = req.margins || {};
    const margin = ["top", "right", "bottom", "left"].map((k) => Number.isFinite(m[k]) ? `${m[k]}in` : "0.5in").join(" ");
    const css = `<style>@page { size: ${size}; margin: ${margin}; }</style>`;
    const html = String(req.html || "");
    return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (x) => x + css) : css + html;
  }
  function pickFiles({ accept = "", multiple = false, title = "" } = {}) {
    return new Promise((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      if (accept) input.accept = accept;
      input.multiple = !!multiple;
      input.style.display = "none";
      let done = false;
      const finish = (files) => {
        if (done) return;
        done = true;
        input.remove();
        box?.remove();
        resolve(files);
      };
      input.addEventListener("change", () => finish([...input.files || []]));
      input.addEventListener("cancel", () => finish([]));
      document.body.appendChild(input);
      let box = null;
      const active = navigator.userActivation ? navigator.userActivation.isActive : false;
      if (active) {
        input.click();
        return;
      }
      box = document.createElement("div");
      box.setAttribute("role", "dialog");
      box.dataset.hwpx = "pick";
      box.style.cssText = "position:fixed;left:50%;top:18%;transform:translateX(-50%);z-index:99999;background:#fff;color:#222;border:1px solid #ccc;border-radius:10px;padding:14px 16px;font:14px/1.5 sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.2);display:flex;gap:10px;align-items:center;flex-wrap:wrap;max-width:min(520px,92vw)";
      const label = document.createElement("span");
      label.textContent = title || "\uB123\uC744 \uD30C\uC77C\uC744 \uACE0\uB974\uC138\uC694";
      label.style.flex = "1 1 200px";
      const mk = (text, id, fn) => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = text;
        b.dataset.hwpx = id;
        b.style.cssText = "border:1px solid #bbb;background:#f6f6f6;border-radius:6px;padding:4px 12px;font:inherit;cursor:pointer";
        b.addEventListener("click", fn);
        return b;
      };
      box.append(label, mk("\uD30C\uC77C \uACE0\uB974\uAE30", "pick-choose", () => input.click()), mk("\uCDE8\uC18C", "pick-cancel", () => finish([])));
      document.body.appendChild(box);
    });
  }
  async function answerPick({ token: token2, accept, multiple, title }) {
    const files = await pickFiles({ accept, multiple, title });
    const s = await ready;
    try {
      for (const f of files) {
        const r = await fetch(`${BASE}/pick?sid=${s.sid}&token=${encodeURIComponent(token2)}`, { method: "POST", headers: headers({ "Content-Type": "application/octet-stream", "x-file-name": encodeURIComponent(f.name) }), body: f });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).message || `HTTP ${r.status}`);
      }
      await fetch(`${BASE}/pick-done`, { method: "POST", headers: headers({ "Content-Type": "application/json" }), body: JSON.stringify({ sid: s.sid, token: token2, cancel: !files.length }) });
    } catch (e) {
      showNotice(`\uD30C\uC77C\uC744 \uC62C\uB9AC\uC9C0 \uBABB\uD588\uC2B5\uB2C8\uB2E4: ${e.message}`, 6e3);
      await fetch(`${BASE}/pick-done`, { method: "POST", headers: headers({ "Content-Type": "application/json" }), body: JSON.stringify({ sid: s.sid, token: token2, cancel: true }) }).catch(() => {
      });
    }
  }
  var askOpen = () => {
    if (!notifyParent("file:open")) showNotice("hwpx-cowork \uBB38\uC11C\uD568\uC5D0\uC11C \uD30C\uC77C\uC744 \uC5EC\uC138\uC694", 4e3);
    return null;
  };
  var askNew = () => {
    showNotice("\uC0C8 \uBB38\uC11C\uB294 hwpx-cowork \uBB38\uC11C\uD568\uC5D0\uC11C \uB9CC\uB4E4\uAC70\uB098 \uD30C\uC77C\uC744 \uC62C\uB824 \uC5EC\uC138\uC694", 5e3);
    return null;
  };
  var notYet = (what) => () => {
    showNotice(`${what}\uC740(\uB294) \uC6F9 \uD0ED\uC5D0\uC11C \uC544\uC9C1 \uC4F8 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4`, 5e3);
    return { ok: false, error: `${what}\uC740(\uB294) \uC6F9 \uD0ED\uC5D0\uC11C \uC544\uC9C1 \uC4F8 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4` };
  };
  var b64Blob = (b642, type) => new Blob([unb64(String(b642 || ""))], { type });
  var saveAsThenCopy = (ch) => async (req) => {
    if (req?.mode !== "saveAs") return callRemote(ch, [req]);
    const r = await callRemote(ch, [{ ...req, mode: "save" }]);
    if (r && r.ok !== false && !r.canceled) await downloadUrl(`/api/office/${encodeURIComponent(DOC)}/file`, `document.${OFFICE_KIND}`).catch((e) => showNotice(`\uBC1B\uC9C0 \uBABB\uD588\uC2B5\uB2C8\uB2E4: ${e.message}`, 6e3));
    return r;
  };
  var INTERCEPT = {
    slides: {
      "slides:open": askOpen,
      "slides:open-path": askOpen,
      "slides:new-blank": askNew,
      // 다른 이름으로 저장 = 지금 판을 파일로 받기(편집기는 같은 문서를 계속 고친다 — ok:false·오류 없음 = '취소'로 읽는다)
      "slides:save-as": async () => {
        await saveCopy();
        return { ok: false };
      },
      "slides:pick-export-pdf-path": (name) => `hwpx-print:${cleanName(name, "slides.pdf")}`,
      "slides:export-pdf": async (op) => {
        await printViaBrowser(slidesPrintHtml(op?.pages, op?.widthPx, op?.heightPx, op?.fontCss));
        return printOk();
      },
      "slides:print": async (op) => {
        await printViaBrowser(slidesPrintHtml(op?.pngsBase64, op?.widthPx, op?.heightPx));
        return { ok: true };
      },
      "slides:save-picture": (op) => ({ ok: true, path: saveBlob(b64Blob(op?.pngBase64, "image/png"), `${cleanName(op?.defaultName, "picture")}.png`) }),
      "slides:native-clipboard": (op) => {
        try {
          document.execCommand(op);
        } catch {
        }
        return null;
      },
      "slides:pick-export-video-path": () => {
        notYet("\uB3D9\uC601\uC0C1\uC73C\uB85C \uB0B4\uBCF4\uB0B4\uAE30")();
        return null;
      }
    },
    sheets: {
      // 처음 열 때도 이 채널로 '대기 중인 통합 문서'를 받는다 — 서버에 먼저 묻고, 열 것이 없을 때(= 사람이 [열기])만 앱 [파일 열기]로
      "workbook:select": async () => {
        const r = await callRemote("workbook:select", []);
        if (r) return r;
        askOpen();
        return null;
      },
      "workbook:export-csv": (req) => {
        if (req?.hasFormulas && !confirm("CSV \uC5D0\uB294 \uC218\uC2DD\uC774 \uB0A8\uC9C0 \uC54A\uACE0 \uAC12\uB9CC \uC800\uC7A5\uB429\uB2C8\uB2E4. \uACC4\uC18D\uD560\uAE4C\uC694?")) return { canceled: true };
        const name = cleanName(req?.fileName, "sheet.csv");
        const bom = new Uint8Array([239, 187, 191]);
        return { canceled: false, path: saveBlob(new Blob([bom, String(req?.content ?? "")], { type: "text/csv;charset=utf-8" }), /\.csv$/i.test(name) ? name : `${name}.csv`) };
      },
      "workbook:export-pdf": async (req) => {
        await printViaBrowser(sheetPrintHtml(req || {}));
        return { canceled: false, path: "\uBE0C\uB77C\uC6B0\uC800 \uC778\uC1C4" };
      },
      "workbook:print": async (req) => {
        await printViaBrowser(sheetPrintHtml(req || {}));
        return { ok: true };
      }
    },
    pdf: {
      // PDF 인쇄 = 지금 판(저장 안 한 주석은 먼저 저장)을 브라우저 PDF 보기로 열어 그 인쇄
      "pdf:print": async () => {
        await printPdfFile();
        return { ok: true };
      },
      "pdf:print-file": async () => {
        await printPdfFile();
        return { ok: true };
      }
    },
    markdown: {
      "markdown:save": saveAsThenCopy("markdown:save"),
      "markdown:export-docx": async (req) => {
        const name = `${cleanName(req?.suggestedName, "\uBB38\uC11C")}.docx`;
        const blob = b64Blob(req?.base64, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
        if (req?.mode === "openInDocs") {
          if (notifyParent("file:import", { name, bytes: await blob.arrayBuffer() })) return { ok: true, path: name };
        }
        return { ok: true, path: saveBlob(blob, name) };
      },
      "markdown:export-pdf": async (req) => {
        await printViaBrowser(req?.html, { title: req?.suggestedName });
        return printOk();
      },
      "markdown:prepare-image-export": () => ({ ok: false, error: "\uADF8\uB9BC\uC73C\uB85C \uB0B4\uBCF4\uB0B4\uAE30\uB294 \uC6F9 \uD0ED\uC5D0\uC11C \uC544\uC9C1 \uC4F8 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4 \u2014 PDF \uB85C \uB0B4\uBCF4\uB0B4\uAE30\uB97C \uC4F0\uC138\uC694" }),
      "markdown:save-image-as": async (src) => {
        const r = await fetch(mediaUrl(String(src || "")), { cache: "no-store" });
        if (!r.ok) return { ok: false, error: `HTTP ${r.status}` };
        const base = String(src || "").split(/[?#]/)[0].split("/").pop() || "image.png";
        return { ok: true, path: saveBlob(await r.blob(), decodeURIComponent(base)) };
      }
    },
    html: {
      "html:save": saveAsThenCopy("html:save"),
      "html:export-pdf": async (req) => {
        await printViaBrowser(req?.html, { asset: true, title: req?.suggestedName });
        return printOk();
      },
      "html:print-html": async (req) => {
        await printViaBrowser(req?.html, { asset: true });
        return { ok: true };
      },
      "html:export-docx": notYet("HTML \u2192 Word \uBCC0\uD658")
    }
  };
  async function printPdfFile() {
    const s = await ready;
    await window.__hwpxBridge.save().catch(() => null);
    const f = document.createElement("iframe");
    f.setAttribute("aria-hidden", "true");
    f.tabIndex = -1;
    f.style.cssText = "position:fixed;right:100%;bottom:100%;width:900px;height:1200px;border:0;visibility:hidden";
    f.onload = () => {
      setTimeout(() => {
        try {
          f.contentWindow.focus();
          f.contentWindow.print();
        } catch (e) {
          showNotice(`\uC778\uC1C4 \uCC3D\uC744 \uC5F4\uC9C0 \uBABB\uD588\uC2B5\uB2C8\uB2E4: ${e.message}`, 6e3);
        }
      }, 600);
    };
    f.src = `/api/office-app/file?sid=${s.sid}&v=${Date.now()}`;
    document.body.appendChild(f);
    setTimeout(() => f.remove(), 10 * 60 * 1e3);
    showNotice("\uC778\uC1C4 \uCC3D\uC744 \uC5FD\uB2C8\uB2E4", 3e3);
  }
  var MENU = {
    slides: { open: askOpen, save: () => window.__hwpxBridge.save(), "save-as": saveCopy, "export-pdf": () => dispatch("slides:menu", ["export-pdf"]), print: () => dispatch("slides:menu", ["print"]) },
    sheets: { open: askOpen, save: () => window.__hwpxBridge.save(), "save-as": saveCopy, "export-csv": () => dispatch("menu:action", ["export-csv"]), "export-pdf": () => dispatch("menu:action", ["export-pdf"]), print: () => dispatch("menu:action", ["print"]) },
    pdf: { open: askOpen, save: () => window.__hwpxBridge.save(), "save-as": saveCopy, print: printPdfFile },
    markdown: { open: askOpen, save: () => window.__hwpxBridge.save(), "save-as": saveCopy, "export-docx": () => dispatch("markdown:export-request", ["docx"]), "open-in-docs": () => dispatch("markdown:export-request", ["docs"]), "export-pdf": () => dispatch("markdown:export-request", ["pdf"]), print: () => dispatch("markdown:print-request", []) },
    html: { open: askOpen, save: () => window.__hwpxBridge.save(), "save-as": saveCopy, "export-html": () => dispatch("html:export-request", ["html"]), "export-pdf": () => dispatch("html:export-request", ["pdf"]), print: () => dispatch("html:print-request", []) }
  };
  window.__hwpxBridge.menu = (cmd) => {
    const fn = MENU[APP]?.[cmd];
    if (!fn) return Promise.resolve({ ok: false, error: `\uBAA8\uB974\uB294 \uBA85\uB839: ${cmd}` });
    return Promise.resolve().then(fn).catch((e) => {
      showNotice(`${e.message}`, 6e3);
      return { ok: false, error: e.message };
    });
  };
  window.__hwpxBridge.menuItems = Object.keys(MENU[APP] || {});
  addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const key = (e.shiftKey ? "shift+" : "") + String(e.key || "").toLowerCase();
    const cmd = { o: "open", "shift+s": "save-as", p: "print" }[key];
    if (!cmd || !MENU[APP]?.[cmd]) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    window.__hwpxBridge.menu(cmd);
  }, true);

  // vendor/genoffice/packages/electron-utils/src/drop-open.ts
  var DROP_OPEN_CHANNEL = "app:open-dropped-files";
  var USER_FILE_PATHS_SEEN_CHANNEL = "app:user-file-paths-seen";
  var OPENABLE_DOC_RE = /\.(docx|odt|ott|xlsx|xlsm|xls|csv|tsv|ods|ots|pptx|ppt|odp|otp|pdf|md|markdown|html|htm)$/i;
  var KNOWN_UNSUPPORTED_DOC_RE = /\.(doc|rtf|pps|xlsb|pages|key|numbers)$/i;
  var MAX_DROPPED_FILES = 20;
  function tryResolvePath(file, getPathForFile) {
    try {
      return getPathForFile(file).trim();
    } catch {
      return "";
    }
  }
  var MAX_RESOLVED_DROP_PATHS = 100;
  var MAX_DROP_PATH_CHARS = 4096;
  function droppableFilePaths(ev, getPathForFile) {
    const transfer = ev.dataTransfer;
    if (!transfer || !transfer.types.includes("Files")) return null;
    const paths = [];
    for (const file of Array.from(transfer.files)) {
      if (paths.length >= MAX_RESOLVED_DROP_PATHS) break;
      const path = tryResolvePath(file, getPathForFile);
      if (!path || path.length > MAX_DROP_PATH_CHARS) continue;
      paths.push(path);
    }
    return paths;
  }
  var INSTALLED = Symbol.for("genoffice.drop-open-installed");
  function installDropOpenBridge() {
    const holder = globalThis;
    if (typeof window === "undefined" || holder[INSTALLED]) return;
    holder[INSTALLED] = true;
    window.addEventListener("dragover", (ev) => {
      if (ev.defaultPrevented) return;
      if (!ev.dataTransfer?.types.includes("Files")) return;
      ev.preventDefault();
    });
    window.addEventListener(
      "drop",
      (ev) => {
        const paths = droppableFilePaths(ev, (file) => webUtils.getPathForFile(file));
        if (paths && paths.length > 0) {
          ipcRenderer.send(USER_FILE_PATHS_SEEN_CHANNEL, paths.slice(0, MAX_RESOLVED_DROP_PATHS));
        }
      },
      // capture: page zones stopPropagation on their own handlers, and the
      // record must not depend on where the drop landed
      true
    );
    window.addEventListener(
      "paste",
      (ev) => {
        const files = ev.clipboardData?.files;
        if (!files || files.length === 0) return;
        const paths = [];
        for (const file of Array.from(files)) {
          if (paths.length >= MAX_RESOLVED_DROP_PATHS) break;
          const path = tryResolvePath(file, (f) => webUtils.getPathForFile(f));
          if (path && path.length <= MAX_DROP_PATH_CHARS) paths.push(path);
        }
        if (paths.length > 0) {
          ipcRenderer.send(USER_FILE_PATHS_SEEN_CHANNEL, paths.slice(0, MAX_RESOLVED_DROP_PATHS));
        }
      },
      true
    );
    window.addEventListener("drop", (ev) => {
      if (ev.defaultPrevented) return;
      const paths = droppableFilePaths(ev, (file) => webUtils.getPathForFile(file));
      if (!paths) return;
      const payload = paths.filter((p) => OPENABLE_DOC_RE.test(p) || KNOWN_UNSUPPORTED_DOC_RE.test(p));
      ev.preventDefault();
      if (payload.length === 0) return;
      ipcRenderer.send(DROP_OPEN_CHANNEL, payload.slice(0, MAX_DROPPED_FILES));
    });
  }

  // vendor/genoffice/apps/slides/src/preload/index.ts
  var api = {
    getLanguage: () => ipcRenderer.invoke("app:get-language"),
    onLanguageChanged: (handler) => {
      const listener = (_event, lang) => handler(lang);
      ipcRenderer.on("app:language-changed", listener);
      return () => ipcRenderer.removeListener("app:language-changed", listener);
    },
    getTheme: () => ipcRenderer.invoke("app:get-theme"),
    onThemeChanged: (handler) => {
      const listener = (_event, theme) => handler(theme);
      ipcRenderer.on("app:theme-changed", listener);
      return () => ipcRenderer.removeListener("app:theme-changed", listener);
    },
    getMeasurementUnit: () => ipcRenderer.invoke(MEASUREMENT_UNIT_CHANNELS.get),
    onMeasurementUnitChanged: (handler) => {
      const listener = (_event, state2) => handler(state2);
      ipcRenderer.on(MEASUREMENT_UNIT_CHANNELS.changed, listener);
      return () => ipcRenderer.removeListener(MEASUREMENT_UNIT_CHANNELS.changed, listener);
    },
    getAutoSaveDefault: () => ipcRenderer.invoke("app:get-auto-save-default"),
    onAutoSaveDefaultChanged: (handler) => {
      const listener = (_event, value) => handler(value);
      ipcRenderer.on("app:auto-save-default-changed", listener);
      return () => ipcRenderer.removeListener("app:auto-save-default-changed", listener);
    },
    getAiPanelPrefs: () => ipcRenderer.invoke("app:get-ai-panel-prefs"),
    setAiPanelPrefs: (patch) => ipcRenderer.invoke("app:set-ai-panel-prefs", patch),
    onAiPanelPrefsChanged: (handler) => {
      const listener = (_event, prefs) => handler(prefs);
      ipcRenderer.on("app:ai-panel-prefs-changed", listener);
      return () => ipcRenderer.removeListener("app:ai-panel-prefs-changed", listener);
    },
    onChromePressed: (handler) => {
      const listener = () => handler();
      ipcRenderer.on("app:chrome-pressed", listener);
      return () => ipcRenderer.removeListener("app:chrome-pressed", listener);
    },
    setShowFullScreen: (on) => ipcRenderer.invoke("slides:show-fullscreen", on),
    privateFontFaces: () => ipcRenderer.invoke("slides:private-font-faces"),
    privateFontData: (id) => ipcRenderer.invoke("slides:private-font-data", id),
    fontCatalog: () => ipcRenderer.invoke("slides:font-catalog"),
    fontDownload: (family) => ipcRenderer.invoke("slides:font-download", family),
    fontInstallLocal: () => ipcRenderer.invoke("slides:font-install-local"),
    fontMissing: () => ipcRenderer.invoke("slides:font-missing"),
    onFontsChanged: (handler) => {
      const listener = () => handler();
      ipcRenderer.on("slides:fonts-changed", listener);
      return () => ipcRenderer.removeListener("slides:fonts-changed", listener);
    },
    openPptx: (fitWidthPx) => ipcRenderer.invoke("slides:open", fitWidthPx),
    openPptxPath: (path, fitWidthPx) => ipcRenderer.invoke("slides:open-path", path, fitWidthPx),
    consumePendingOpen: (fitWidthPx) => ipcRenderer.invoke("slides:consume-pending-open", fitWidthPx),
    consumeHeadlessExport: () => ipcRenderer.invoke("slides:consume-headless-export"),
    headlessExportDone: (result) => ipcRenderer.send("slides:headless-export-done", result),
    newBlank: (fitWidthPx, size) => ipcRenderer.invoke("slides:new-blank", fitWidthPx, size),
    landGeneratedPages: (pageMarkers, fitWidthPx, mode, atIndex, deckName) => ipcRenderer.invoke(
      "slides:land-generated-pages",
      pageMarkers,
      fitWidthPx,
      mode,
      atIndex,
      deckName
    ),
    localGeneratePage: (op) => ipcRenderer.invoke("slides:local-page-generate", op),
    editText: (op) => ipcRenderer.invoke("slides:edit-text", op),
    setElementFont: (op) => ipcRenderer.invoke("slides:set-element-font", op),
    setElementParagraphFormat: (op) => ipcRenderer.invoke("slides:set-element-paragraph-format", op),
    findReplace: (op) => ipcRenderer.invoke("slides:find-replace", op),
    setSlideLayout: (op) => ipcRenderer.invoke("slides:set-slide-layout", op),
    setSlideSize: (op) => ipcRenderer.invoke("slides:set-slide-size", op),
    getSlideSize: () => ipcRenderer.invoke("slides:get-slide-size"),
    editTransform: (op) => ipcRenderer.invoke("slides:edit-transform", op),
    cancelTransformPreview: (op) => ipcRenderer.invoke("slides:cancel-transform-preview", op),
    editTransformMulti: (op) => ipcRenderer.invoke("slides:edit-transform-multi", op),
    editConnectorEndpoints: (op) => ipcRenderer.invoke("slides:edit-connector-endpoints", op),
    editPictureSrcRect: (op) => ipcRenderer.invoke("slides:edit-picture-src-rect", op),
    editPictureOpacity: (op) => ipcRenderer.invoke("slides:edit-picture-opacity", op),
    editImageFill: (op) => ipcRenderer.invoke("slides:edit-image-fill", op),
    changeShape: (op) => ipcRenderer.invoke("slides:change-shape", op),
    setShapeAdjust: (op) => ipcRenderer.invoke("slides:set-shape-adjust", op),
    setShapeGeometry: (op) => ipcRenderer.invoke("slides:set-shape-geometry", op),
    setTextAnchor: (op) => ipcRenderer.invoke("slides:set-text-anchor", op),
    setTextBodyProps: (op) => ipcRenderer.invoke("slides:set-text-body-props", op),
    setEffects: (op) => ipcRenderer.invoke("slides:set-effects", op),
    clipboardExternal: () => ipcRenderer.invoke("slides:clipboard-external"),
    groupElements: (op) => ipcRenderer.invoke("slides:group-elements", op),
    ungroupElement: (op) => ipcRenderer.invoke("slides:ungroup-element", op),
    batchEditTransform: (op) => ipcRenderer.invoke("slides:batch-edit-transform", op),
    getRenderSlides: () => ipcRenderer.invoke("slides:get-render-slides"),
    addElement: (op) => ipcRenderer.invoke("slides:add-element", op),
    deleteElement: (op) => ipcRenderer.invoke("slides:delete-element", op),
    deleteElements: (op) => ipcRenderer.invoke("slides:delete-elements", op),
    addSlide: (op) => ipcRenderer.invoke("slides:add-slide", op),
    addBlankSlide: (op) => ipcRenderer.invoke("slides:add-blank-slide", op),
    addSlideWithLayout: (op) => ipcRenderer.invoke("slides:add-slide-with-layout", op),
    getLayouts: () => ipcRenderer.invoke("slides:get-layouts"),
    masterEnter: (fitWidthPx) => ipcRenderer.invoke("slides:master-enter", fitWidthPx),
    masterOpen: (partPath) => ipcRenderer.invoke("slides:master-open", partPath),
    masterClose: () => ipcRenderer.invoke("slides:master-close"),
    masterEditText: (op) => ipcRenderer.invoke("slides:master-edit-text", op),
    masterEditTransform: (op) => ipcRenderer.invoke("slides:master-edit-transform", op),
    masterEditFill: (op) => ipcRenderer.invoke("slides:master-edit-fill", op),
    masterEditStroke: (op) => ipcRenderer.invoke("slides:master-edit-stroke", op),
    masterDeleteElement: (op) => ipcRenderer.invoke("slides:master-delete-element", op),
    masterAddElement: (op) => ipcRenderer.invoke("slides:master-add-element", op),
    editFill: (op) => ipcRenderer.invoke("slides:edit-fill", op),
    editStroke: (op) => ipcRenderer.invoke("slides:edit-stroke", op),
    flipElements: (op) => ipcRenderer.invoke("slides:flip-elements", op),
    editBackground: (op) => ipcRenderer.invoke("slides:edit-background", op),
    pickPictureFile: () => ipcRenderer.invoke("slides:pick-picture-file"),
    insertImage: (slideIndex, fitWidthPx) => ipcRenderer.invoke("slides:insert-image", slideIndex, fitWidthPx),
    copySlides: (op) => ipcRenderer.invoke("slides:copy-slides", op),
    pasteSlide: (op) => ipcRenderer.invoke("slides:paste-slide", op),
    repasteSlide: (op) => ipcRenderer.invoke("slides:repaste-slide", op),
    hasSlideClipboard: () => ipcRenderer.invoke("slides:has-slide-clipboard"),
    clipboardProbe: () => ipcRenderer.invoke("slides:clipboard-probe"),
    deleteSlide: (slideIndex) => ipcRenderer.invoke("slides:delete-slide", slideIndex),
    deleteSlides: (op) => ipcRenderer.invoke("slides:delete-slides", op),
    duplicateSlides: (op) => ipcRenderer.invoke("slides:duplicate-slides", op),
    reorderElement: (op) => ipcRenderer.invoke("slides:reorder-element", op),
    editTableCell: (op) => ipcRenderer.invoke("slides:edit-table-cell", op),
    tableStructure: (op) => ipcRenderer.invoke("slides:table-structure", op),
    tableMerge: (op) => ipcRenderer.invoke("slides:table-merge", op),
    setTableColWidth: (op) => ipcRenderer.invoke("slides:set-table-col-width", op),
    setTableRowHeight: (op) => ipcRenderer.invoke("slides:set-table-row-height", op),
    setTableCellAnchor: (op) => ipcRenderer.invoke("slides:set-table-cell-anchor", op),
    editTableStyle: (op) => ipcRenderer.invoke("slides:edit-table-style", op),
    editChart: (op) => ipcRenderer.invoke("slides:edit-chart", op),
    getChartColorSchemes: () => ipcRenderer.invoke("slides:chart-color-schemes"),
    getChartData: (slideIndex, sourceId) => ipcRenderer.invoke("slides:get-chart-data", slideIndex, sourceId),
    copyElements: (op) => ipcRenderer.invoke("slides:copy-elements", op),
    copyElementsImage: (clipboardToken, pngBase64) => ipcRenderer.invoke("slides:copy-elements-image", clipboardToken, pngBase64),
    pasteElements: (op) => ipcRenderer.invoke("slides:paste-elements", op),
    duplicateElements: (op) => ipcRenderer.invoke("slides:duplicate-elements", op),
    addTable: (op) => ipcRenderer.invoke("slides:add-table", op),
    addInk: (op) => ipcRenderer.invoke("slides:add-ink", op),
    addChart: (op) => ipcRenderer.invoke("slides:add-chart", op),
    addSmartArt: (op) => ipcRenderer.invoke("slides:add-smartart", op),
    addImageBytes: (op) => ipcRenderer.invoke("slides:add-image-bytes", op),
    replacePictureBytes: (op) => ipcRenderer.invoke("slides:replace-picture-bytes", op),
    insertMedia: (slideIndex, kind, fitWidthPx) => ipcRenderer.invoke("slides:insert-media", slideIndex, kind, fitWidthPx),
    addMediaBytes: (op) => ipcRenderer.invoke("slides:add-media-bytes", op),
    getMediaData: (slideIndex, sourceId) => ipcRenderer.invoke("slides:media-data", slideIndex, sourceId),
    pickModel3d: () => ipcRenderer.invoke("slides:pick-model3d"),
    addModel3d: (op) => ipcRenderer.invoke("slides:add-model3d", op),
    getModel3dData: (slideIndex, sourceId) => ipcRenderer.invoke("slides:model3d-data", slideIndex, sourceId),
    setModel3dView: (op) => ipcRenderer.invoke("slides:set-model3d-view", op),
    setLink: (op) => ipcRenderer.invoke("slides:set-link", op),
    getLink: (slideIndex, sourceId) => ipcRenderer.invoke("slides:get-link", slideIndex, sourceId),
    getSlideLinks: (slideIndex) => ipcRenderer.invoke("slides:get-slide-links", slideIndex),
    getRunLinks: (slideIndex) => ipcRenderer.invoke("slides:get-run-links", slideIndex),
    applyHeaderFooter: (op) => ipcRenderer.invoke("slides:apply-header-footer", op),
    getHeaderFooter: (slideIndex) => ipcRenderer.invoke("slides:get-header-footer", slideIndex),
    applyTheme: (op) => ipcRenderer.invoke("slides:apply-theme", op),
    setTransition: (op) => ipcRenderer.invoke("slides:set-transition", op),
    getTransition: (slideIndex) => ipcRenderer.invoke("slides:get-transition", slideIndex),
    getShowTiming: (slideIndex) => ipcRenderer.invoke("slides:get-show-timing", slideIndex),
    setAdvanceTimes: (op) => ipcRenderer.invoke("slides:set-advance-times", op),
    saveRecording: (op) => ipcRenderer.invoke("slides:save-recording", op),
    clearNarration: (slideIndexes) => ipcRenderer.invoke("slides:clear-narration", slideIndexes),
    microphoneAccess: () => ipcRenderer.invoke("slides:microphone-access"),
    getAnimations: (slideIndex) => ipcRenderer.invoke("slides:get-animations", slideIndex),
    getShapeKeys: (slideIndex) => ipcRenderer.invoke("slides:get-shape-keys", slideIndex),
    setAnimations: (op) => ipcRenderer.invoke("slides:set-animations", op),
    setSlideHidden: (op) => ipcRenderer.invoke("slides:set-hidden", op),
    setSlidesHidden: (op) => ipcRenderer.invoke("slides:set-slides-hidden", op),
    getSections: () => ipcRenderer.invoke("slides:get-sections"),
    setSections: (sections) => ipcRenderer.invoke("slides:set-sections", sections),
    addSection: (op) => ipcRenderer.invoke("slides:add-section", op),
    renameSection: (op) => ipcRenderer.invoke("slides:rename-section", op),
    removeSection: (op) => ipcRenderer.invoke("slides:remove-section", op),
    removeSectionSlides: (op) => ipcRenderer.invoke("slides:remove-section-slides", op),
    moveSection: (op) => ipcRenderer.invoke("slides:move-section", op),
    moveSlide: (op) => ipcRenderer.invoke("slides:move-slide", op),
    moveSlides: (op) => ipcRenderer.invoke("slides:move-slides", op),
    getNotes: (slideIndex) => ipcRenderer.invoke("slides:get-notes", slideIndex),
    setNotes: (op) => ipcRenderer.invoke("slides:set-notes", op),
    getComments: (slideIndex) => ipcRenderer.invoke("slides:get-comments", slideIndex),
    addComment: (op) => ipcRenderer.invoke("slides:add-comment", op),
    deleteComment: (op) => ipcRenderer.invoke("slides:delete-comment", op),
    nativeClipboard: (op) => ipcRenderer.invoke("slides:native-clipboard", op),
    beginHistoryBatch: () => ipcRenderer.invoke("slides:history-batch-begin"),
    endHistoryBatch: () => ipcRenderer.invoke("slides:history-batch-end"),
    applyEditScript: (op) => ipcRenderer.invoke("slides:apply-edit-script", op),
    applyTxn: (op) => ipcRenderer.invoke("slides:apply-txn", op),
    // [hwpx-cowork] 2026-12-07 글 스타일(main/hwpx-text-styles.ts)
    hwpxTextStyles: (req) => ipcRenderer.invoke("slides:hwpx-text-styles", req),
    aiSnapshotRestore: (id) => ipcRenderer.invoke("slides:ai-snapshot-restore", id),
    undo: () => ipcRenderer.invoke("slides:undo"),
    redo: () => ipcRenderer.invoke("slides:redo"),
    pickExportDir: () => ipcRenderer.invoke("slides:pick-export-dir"),
    exportImages: (op) => ipcRenderer.invoke("slides:export-images", op),
    pickExportPdfPath: (defaultName) => ipcRenderer.invoke("slides:pick-export-pdf-path", defaultName),
    pickExportVideoPath: (defaultName) => ipcRenderer.invoke("slides:pick-export-video-path", defaultName),
    videoFileOpen: (path) => ipcRenderer.invoke("slides:video-file-open", path),
    videoFileWrite: (op) => ipcRenderer.invoke("slides:video-file-write", op),
    videoFileClose: (id, discard) => ipcRenderer.invoke("slides:video-file-close", id, discard),
    savePicture: (op) => ipcRenderer.invoke("slides:save-picture", op),
    exportPdf: (op) => ipcRenderer.invoke("slides:export-pdf", op),
    printSlides: (op) => ipcRenderer.invoke("slides:print", op),
    listPrinters: async () => {
      const result = await ipcRenderer.invoke("slides:printers");
      if (!Array.isArray(result)) throw new Error("Invalid printers response.");
      return result.map((entry) => {
        if (typeof entry !== "object" || entry === null || typeof entry.name !== "string" || typeof entry.displayName !== "string") {
          throw new Error("Invalid printers entry.");
        }
        const { name, displayName } = entry;
        return { name, displayName };
      });
    },
    printerOptions: async (queue) => {
      const result = await ipcRenderer.invoke("slides:printer-options", queue);
      if (!Array.isArray(result)) throw new Error("Invalid printer-options response.");
      return result.map((entry) => {
        const shape = entry;
        if (typeof entry !== "object" || entry === null || typeof shape.name !== "string" || typeof shape.translation !== "string" || !Array.isArray(shape.values) || !shape.values.every((v) => typeof v === "string")) {
          throw new Error("Invalid printer-option entry.");
        }
        return {
          name: shape.name,
          translation: shape.translation,
          values: shape.values,
          ...typeof shape.defaultValue === "string" ? { defaultValue: shape.defaultValue } : {}
        };
      });
    },
    save: () => ipcRenderer.invoke("slides:save"),
    saveAs: (defaultName) => ipcRenderer.invoke("slides:save-as", defaultName),
    onCloseSaveRequest: (handler) => {
      const listener = () => handler();
      ipcRenderer.on("slides:close-save-request", listener);
      return () => ipcRenderer.removeListener("slides:close-save-request", listener);
    },
    onHistoryChanged: (handler) => {
      const listener = (_e, state2) => handler(state2);
      ipcRenderer.on("slides:history-changed", listener);
      return () => ipcRenderer.removeListener("slides:history-changed", listener);
    },
    onDeckChanged: (handler) => {
      const listener = (_e, state2) => handler(state2);
      ipcRenderer.on("slides:deck-changed", listener);
      return () => ipcRenderer.removeListener("slides:deck-changed", listener);
    },
    reportCloseSaveResult: (ok) => ipcRenderer.send("slides:close-save-result", ok === true),
    setAutoSavePref: (on) => ipcRenderer.send("slides:autosave-pref", on === true),
    isDirty: () => ipcRenderer.invoke("slides:is-dirty"),
    getRecentFiles: () => ipcRenderer.invoke("slides:recent"),
    onMenuCommand: (handler) => {
      const listener = (_e, cmd) => handler(cmd);
      ipcRenderer.on("slides:menu", listener);
      return () => ipcRenderer.removeListener("slides:menu", listener);
    },
    onOpened: (handler) => {
      const listener = (_e, result) => handler(result);
      ipcRenderer.on("slides:opened", listener);
      return () => ipcRenderer.removeListener("slides:opened", listener);
    },
    onRenamed: (handler) => {
      const listener = (_e, newPath) => handler(newPath);
      ipcRenderer.on("slides:renamed", listener);
      return () => ipcRenderer.removeListener("slides:renamed", listener);
    },
    getAiSettings: () => ipcRenderer.invoke("ai:get-settings"),
    setAiSettings: (settings) => ipcRenderer.invoke("ai:set-settings", settings),
    onAiSettingsChanged: (handler) => {
      const listener = () => handler();
      ipcRenderer.on("ai:settings-changed", listener);
      return () => ipcRenderer.removeListener("ai:settings-changed", listener);
    },
    openAiModelSettings: () => ipcRenderer.invoke("ai:open-model-settings"),
    openSkillsSettings: () => ipcRenderer.invoke("ai:open-skills-settings"),
    skillsList: () => ipcRenderer.invoke("ai:skills-list"),
    skillText: (name) => ipcRenderer.invoke("ai:skill-text", name),
    aiStream: (request) => ipcRenderer.invoke("ai:stream", request),
    aiStreamCancel: (requestId) => ipcRenderer.invoke("ai:stream-cancel", requestId),
    aiGskStatus: (withEmail) => ipcRenderer.invoke("ai:gsk-status", withEmail),
    aiGskLogin: () => ipcRenderer.invoke("ai:gsk-login"),
    onGskLoginLanded: (handler) => {
      const listener = () => handler();
      ipcRenderer.on("ai:gsk-login-landed", listener);
      return () => ipcRenderer.removeListener("ai:gsk-login-landed", listener);
    },
    aiLogRunFailure: (entry) => ipcRenderer.invoke("ai:log-run-failure", entry),
    webSearch: (query, maxResults) => ipcRenderer.invoke("ai:web-search", query, maxResults),
    imageSearch: (query, maxResults) => ipcRenderer.invoke("ai:image-search", query, maxResults),
    insertImageUrl: (op) => ipcRenderer.invoke("ai:insert-image-url", op),
    replacePictureUrl: (op) => ipcRenderer.invoke("ai:replace-picture-url", op),
    generateImage: (op) => ipcRenderer.invoke("ai:generate-image", op),
    analyzeMedia: (op) => ipcRenderer.invoke("ai:analyze-media", op),
    gskStatus: () => ipcRenderer.invoke("ai:gsk-status"),
    onAiStream: (handler) => {
      const listener = (_e, chunk) => handler(chunk);
      ipcRenderer.on("ai:stream-chunk", listener);
      return () => ipcRenderer.removeListener("ai:stream-chunk", listener);
    },
    saveStyleSidecar: (data) => ipcRenderer.invoke("ai:save-sidecar", data),
    saveStyleTemplate: (name, data) => ipcRenderer.invoke("ai:save-style-template", name, data),
    listStyleTemplates: () => ipcRenderer.invoke("ai:list-style-templates"),
    loadStyleTemplate: (name) => ipcRenderer.invoke("ai:load-style-template", name),
    presenterStart: () => ipcRenderer.invoke("slides:presenter-start"),
    presenterSync: (state2) => ipcRenderer.send("slides:presenter-sync", state2),
    presenterInk: (ev) => ipcRenderer.send("slides:presenter-ink", ev),
    presenterSwap: () => ipcRenderer.invoke("slides:presenter-swap"),
    presenterEnd: () => ipcRenderer.invoke("slides:presenter-end"),
    audienceReady: () => ipcRenderer.invoke("slides:audience-ready"),
    audienceNav: (action) => ipcRenderer.send("slides:audience-nav", action),
    onShowSync: (handler) => {
      const listener = (_e, state2) => handler(state2);
      ipcRenderer.on("slides:show-sync", listener);
      return () => ipcRenderer.removeListener("slides:show-sync", listener);
    },
    onShowInk: (handler) => {
      const listener = (_e, ev) => handler(ev);
      ipcRenderer.on("slides:show-ink", listener);
      return () => ipcRenderer.removeListener("slides:show-ink", listener);
    },
    onAudienceNav: (handler) => {
      const listener = (_e, action) => handler(action);
      ipcRenderer.on("slides:audience-nav", listener);
      return () => ipcRenderer.removeListener("slides:audience-nav", listener);
    }
  };
  var aiNamingApi = {
    suggestFileName: (input) => ipcRenderer.invoke("ai:suggest-file-name", input)
  };
  contextBridge.exposeInMainWorld("slidesApi", api);
  contextBridge.exposeInMainWorld("aiNamingApi", aiNamingApi);
  var filesApi = {
    pickAttachments: () => ipcRenderer.invoke("slides:files-pick"),
    addAttachmentPaths: (paths) => ipcRenderer.invoke("slides:files-add", paths),
    addPastedImage: (data, ext) => ipcRenderer.invoke("slides:files-add-pasted-image", data, ext),
    readAttachment: (path, offset, maxChars) => ipcRenderer.invoke("slides:files-read", path, offset, maxChars),
    readAttachmentImage: (path) => ipcRenderer.invoke("slides:files-read-image", path),
    getPathForFile: (file) => webUtils.getPathForFile(file)
  };
  contextBridge.exposeInMainWorld("desktop", filesApi);
  var projectApi = {
    resolveChat: (args) => ipcRenderer.invoke("project:resolveChat", args),
    appendChat: (args) => ipcRenderer.invoke("project:appendChat", args),
    loadChat: (args) => ipcRenderer.invoke("project:loadChat", args),
    rebindChat: (args) => ipcRenderer.invoke("project:rebindChat", args),
    listChats: (args) => ipcRenderer.invoke("project:listChats", args),
    deleteChat: (args) => ipcRenderer.invoke("project:deleteChat", args)
  };
  contextBridge.exposeInMainWorld("projectApi", projectApi);
  installDropOpenBridge();
})();
