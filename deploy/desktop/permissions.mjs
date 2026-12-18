const allowed = new Set(['local-fonts', 'clipboard-read', 'clipboard-sanitized-write']);
const STUDIO_IFRAME_PATHS = new Set(['/studio/', '/studio/index.html', '/studio/cowork-embed.html']);
const GENOFFICE_IFRAME_RE = /^\/genoffice\/(?:docs|slides|pdf|sheets|markdown|html)\/(?:index\.html)?$/;
export function desktopPermission(owned, contents, permission, origin, details = {}, port, portless = false) {
  if (!owned || contents !== owned || !allowed.has(permission) || (!portless && (!Number.isInteger(port) || port <= 0))) return false;
  const local = value => {
    try { const u = new URL(value); const expected = portless ? u.origin === 'http://localhost'
      : ['localhost', '127.0.0.1'].includes(u.hostname) && Number(u.port) === port;
      return u.protocol === 'http:' && expected && !u.username && !u.password ? u : null; } catch { return null; }
  };
  const top = local(contents.getURL());
  if (!top || (origin && local(origin)?.origin !== top.origin)) return false;
  const requesting = details.requestingUrl ? local(details.requestingUrl) : details.isMainFrame === false ? null : top;
  if (!requesting || requesting.origin !== top.origin) return false;
  return details.isMainFrame === false
    ? (STUDIO_IFRAME_PATHS.has(requesting.pathname) || GENOFFICE_IFRAME_RE.test(requesting.pathname))
    : ['/', '/index.html'].includes(requesting.pathname);
}
