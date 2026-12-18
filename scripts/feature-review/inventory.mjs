import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { OP_NAMES, HIDDEN_OPS } from '../../server/mcp2/ops.js';
import { TASK_TOOLS } from '../../server/mcp2.js';
import { OFFICE_MCP_SPEC } from '../../server/office-mcp.js';
import { catalog, testDirs } from './catalog.mjs';

export const digest = value => createHash('sha256').update(value).digest('hex');
export const hashFile = file => digest(fs.readFileSync(file));
export const hashIds = ids => digest([...ids].sort().join('\n'));
const read = file => fs.readFileSync(file, 'utf8');
const quoted = str => [...str.matchAll(/['"]([\w-]+)['"]/g)].map(m => m[1]);
const portal = () => 'web/' + read('web/index.html').match(/['"]\/(cowork-[\w.-]+)\/app\.js['"]/)[1];

function walk(dir, deep = true) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const name = dir + '/' + entry.name;
    if (entry.isFile()) return [name];
    if (deep && entry.isDirectory() && !['node_modules', 'dist', 'out', 'target'].includes(entry.name)) return walk(name);
    return [];
  });
}

export function sourceInfo() {
  const web = portal();
  const dirs = ['engine', 'server', 'tests/helpers', 'studio/plugin', 'studio/build', 'studio/performance',
    'integrations/genoffice', 'vendor/rhwp/rhwp-studio/src', web];
  const files = new Set(['package.json', 'package-lock.json', 'config.example.json', 'studio/dist/index.html',
    'studio/dist/cowork-build.json', 'vendor/rhwp/pkg/rhwp.js', 'vendor/rhwp/pkg/cowork-engine.json', 'scripts/feature-review/studio-scope.json',
    ...['catalog', 'inventory', 'execute', 'observe', 'report'].map(f => 'scripts/feature-review/' + f + '.mjs'),
    ...dirs.flatMap(d => walk(d)), ...['web', 'deploy/desktop', 'scripts'].flatMap(d => walk(d, false))]);
  const index = read('studio/dist/index.html');
  const asset = 'studio/dist/assets/' + index.match(/src="(?:\/studio\/|\.\/)?assets\/(index-[\w-]+\.js)"/)[1];
  files.add(asset);
  const studioWasm = read(asset).match(/rhwp_bg-[\w-]+\.wasm/)?.[0];
  const hashes = {};
  for (const file of [...files].sort()) {
    if (/\.(?:[cm]?js|ts|css|html|py|json)$/.test(file) && !/\/(?:config|google-drive-config)\.json$/.test(file)) hashes[file] = hashFile(file);
  }
  return { node: process.version, platform: process.platform, web, asset, studioWasm,
    studioSha: studioWasm && fs.existsSync('studio/dist/assets/' + studioWasm) ? hashFile('studio/dist/assets/' + studioWasm) : null,
    wasm: hashFile('vendor/rhwp/pkg/rhwp_bg.wasm'), sourceSha: digest(JSON.stringify(hashes)), hashes };
}

export function registered() {
  const files = catalog.flatMap(g => [...g.quick, ...g.more]);
  const found = testDirs.flatMap(d => walk(d, false)).filter(f => f.endsWith('.test.mjs'));
  const ui = testDirs.flatMap(d => walk(d, false)).filter(f => /\/(?:ui_[^/]+|[^/]+_ui)\.(py|mjs)$/.test(f));
  const follow = catalog.flatMap(g => g.follow.split(' '));
  const issues = [];
  for (const g of catalog) {
    if (!g.quick.length || catalog.filter(o => o.id === g.id).length !== 1) issues.push('빈 묶음 또는 중복 ' + g.id);
    for (const name of g.follow.split(' ').filter(Boolean)) {
      if (!testDirs.some(d => ['py','mjs'].some(ext => fs.existsSync(d + '/' + name + '.' + ext)))) issues.push('후속 시험 없음 ' + name);
    }
  }
  for (const f of files) {
    if (!fs.existsSync(f)) issues.push('파일 없음 ' + f);
    if (files.filter(x => x === f).length !== 1) issues.push('중복 등록 ' + f);
  }
  for (const f of found) if (!files.includes(f)) issues.push('미등록 시험 ' + f);
  for (const f of ui) if (!follow.includes(path.parse(f).name)) issues.push('미등록 화면 시험 ' + f);
  return { files, issues, ui };
}

const menuGroup = { edit: 'editing', file: 'save', view: 'studio', review: 'review', insert: 'codes',
  page: 'page', object: 'objects', format: 'format', table: 'table', tool: 'editing',
  chart: 'chart', ext: 'review', field: 'codes', hyperlink: 'clipboard', picture: 'objects', ai: 'chat' };
function commandGroup(id) {
  if (/^edit:(undo|redo|move-|select-)/.test(id)) return 'caret';
  if (/^edit:(cut|copy|paste)/.test(id)) return 'clipboard';
  if (/^file:open/.test(id)) return 'open';
  if (/^file:new/.test(id)) return 'new';
  if (id.includes('ctrl-mark')) return 'codes';
  if (id.includes('memo')) return 'memo';
  if (id.includes('agency')) return 'agency';
  return menuGroup[id.split(':')[0]];
}
function groupForRoute(url) {
  const pairs = [
    [/^\/mcp\/(docx|pptx|xlsx)|^\/api\/office/, 'office-ai'], [/^\/mcp/, 'mcp'], [/^\/download/, 'install'],
    [/\/admin|\/users/, 'admin'], [/\/tutorial/, 'tutorial'], [/\/drive/, 'drive'], [/\/local/, 'local'],
    [/\/chat/, 'chat'], [/\/agency|\/skills/, 'agency'], [/\/folders|\/library/, 'library'],
    [/\/auth|self-token/, 'access'], [/\/oauth|\/connections/, 'connect'], [/\/me\/ai/, 'personal-ai'],
    [/\/agent|\/automation|worker-package/, 'queue'], [/\/work-files/, 'web-file'], [/\/attachments/, 'upload'],
    [/\/change-requests|\/drafts/, 'cr'], [/\/live|\/departure|\/editing|\/settings/, 'live'], [/\/memos/, 'memo'],
    [/\/changes/, 'changes'], [/\/requests|\/proposals/, 'proposal'], [/\/formatting/, 'format'],
    [/\/file|\/upload/, 'save'], [/\/docs/, 'storage'], [/\/clipboard/, 'clipboard'],
  ];
  return pairs.find(([re]) => re.test(url))?.[1] ?? 'runtime';
}

// Express 경로 상수와 템플릿을 펼친다. 해석할 수 없는 등록문은 누락으로 보고한다.
export function routes(src) {
  const out = [], vars = {};
  const expand = s => s.replace(/\$\{(\w+)\}/g, (m, key) => vars[key] ?? m);
  for (const m of src.matchAll(/\bconst\s+([A-Z]+)\s*=\s*['"`]([^'"`]+)['"`]/g)) vars[m[1]] = expand(m[2]);
  for (const [, verb, arg] of src.matchAll(/^\s*(?:if\s*\([^\n]*?\)\s*)?app\.(get|put|post|patch|delete|all)\(\s*([^,\n]+)/gm)) {
    if (arg.startsWith('[') && arg.includes('${intro}')) continue;
    const m = arg.match(/^(?:([A-Z]+)(?:\s*\+\s*)?)?(?:['"`]([^'"`]*)['"`])?\s*$/);
    if (!m || (m[1] && !vars[m[1]])) throw new Error('경로 등록문 확인 필요 ' + arg);
    const route = expand((vars[m[1]] || '') + (m[2] || ''));
    if (!/^\/(?:api\/|mcp(?:\/|$)|download(?:\/|$))/.test(route)) continue;
    const paths = route.includes('${kind}') ? Object.keys(OFFICE_MCP_SPEC).map(k => route.replace('${kind}', k)) : [route];
    for (const url of paths) {
      if (url.includes('${')) throw new Error('경로 상수 확인 필요 ' + url);
      out.push({ key: 'http:' + verb.toUpperCase() + ' ' + url, group: groupForRoute(url) });
    }
  }
  return out;
}

export async function inventory() {
  const list = new Map();
  function add(key, group, source, label = '') {
    if (!catalog.some(g => g.id === group)) throw new Error('미등록 기능 묶음 ' + group + ' ' + key);
    if (!list.has(key) || label) list.set(key, { key, group, source, label });
  }
  for (const file of walk('server').filter(f => f.endsWith('.js'))) {
    for (const r of routes(read(file))) add(r.key, r.group, file);
  }
  const html = 'studio/dist/index.html';
  const scope = 'scripts/feature-review/studio-scope.json';
  const studio = JSON.parse(read(scope));
  for (const id of studio.commands) add('studio:' + id, commandGroup(id), scope);
  for (const id of studio.menus) add('top:' + id, menuGroup[id], scope);
  const panels = { ai: 'queue', chat: 'chat', review: 'memo', cr: 'cr', change: 'changes', attach: 'upload', history: 'storage' };
  for (const id of studio.tabs) add('panel:' + id, panels[id], scope);
  for (const [, id, tail] of read(html).matchAll(/data-cmd="([^"]+)"([^\r\n]*)/g)) {
    const label = tail.match(/class="md-label"[^>]*>([^<]+)</)?.[1] || '';
    add('studio:' + id, commandGroup(id), html, label);
  }
  const web = portal();
  const menu = await import(pathToFileURL(path.resolve(web, 'menumodel.js')));
  for (const k of [...menu.MENU_ACTIONS, ...menu.REVIEW_MENU_ACTIONS]) add('menu:' + k, 'review', web + '/menumodel.js');
  const { TUTORIAL_MODULES } = await import(pathToFileURL(path.resolve(web, 'tutorial-definition.js')));
  for (const t of TUTORIAL_MODULES) add('tutorial:' + t.id, 'tutorial', web + '/tutorial-definition.js', t.title);
  const mcp = read('server/mcp2.js');
  const values = name => quoted(mcp.match(new RegExp('const ' + name + ' = \\[([^\\]]+)\\]'))[1]);
  for (const name of [...TASK_TOOLS, ...values('CORE_KEEP'), ...values('ALL_KEEP')]) add('hwpx:tool:' + name, 'mcp', 'server/mcp2.js');
  const agency = quoted(mcp.match(/z\.enum\(\[\.\.\.VIEWS,([^\]]+)\]/)[1]);
  for (const name of [...values('VIEWS'), ...agency]) add('hwpx:view:' + name, agency.includes(name) ? (name === 'diagram' ? 'diagram' : 'agency') : 'mcp', 'server/mcp2.js');
  for (const name of OP_NAMES) add('hwpx:op:' + name, 'mcp', 'server/mcp2/ops.js', HIDDEN_OPS.includes(name) ? '내부 또는 조건부' : '');
  const common = [...read('server/office-mcp.js').match(/const COMMON_VIEWS = \{([^\n]+)\};/)[1].matchAll(/(?:^|, )\s*(\w+): ['"]/g)].map(m => m[1]);
  for (const [kind, spec] of Object.entries(OFFICE_MCP_SPEC)) {
    for (const name of TASK_TOOLS) add(kind + ':tool:' + name, 'office-ai', 'server/office-mcp.js');
    for (const name of Object.keys(spec.views).concat(common)) add(kind + ':view:' + name, 'office-ai', 'server/office-mcp.js');
  }
  if (!list.size) throw new Error('기능 목록이 비었습니다.');
  return [...list.values()].sort((a,b) => a.key.localeCompare(b.key));
}
