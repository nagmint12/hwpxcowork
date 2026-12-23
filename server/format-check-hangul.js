// [hwpx-cowork] 2026-12-10 서식 점검의 한/글 대조(계획 §5.3 마지막 줄 — 관리자가 [점검 보기]의 [한/글 대조]를 누를 때만, 자동으로 돌지 않는다).
// 반영한 사본을 이 서버 PC 의 숨은 한/글(새로 띄운 자기 인스턴스만 — scripts/format-check-hangul.py · scripts/hangul_owned.py owned_hwp)로 열어
//  ① 쪽 수: 한/글 PageCount(차례를 새로 고치기 전 — 서버 어림과 같은 문서) ↔ 서버 쪽 수 어림
//  ② 차례 쪽 번호: 문서의 차례 항목 쪽 번호 ↔ 한/글이 차례를 새로 고친 쪽 번호(UpdateAllContents — hwpx_finalize.py 와 같은 셈)
// 를 견준다. 한/글이 없거나(Windows 의 HWPFrame.HwpObject 등록) 도우미 파일·파이썬이 없으면 단추를 보이지 않는다(hangulCheckAvailable — 서버 시작 때 뒤에서 잰다).
// 동시에 하나만 돈다(한/글 시작 차례는 도우미의 뮤텍스가 지킨다). 한/글에 넘기는 사본은 문서 매크로(Scripts/)와 바깥 연결(UNC·URL 그림·연결 파일)을 걷어낸 것이다
// (2026-12-10 독립 검토 — 숨은 한/글은 확인 창에 자동으로 '예'를 하므로 매크로 실행 묻기·바깥 경로 열기를 사본에서 없앤다).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync, tocRegions, physicalParas } from '../engine/toc.js';
import { readZipSync, writeZipSync } from '../engine/zip-sync.js';
import { HwpxContainer } from '../engine/container.js';
import { ServiceError } from './service-error.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(root, 'scripts', 'format-check-hangul.py');
const HELPER = path.join(root, 'scripts', 'hangul_owned.py');
const python = () => process.env.HWPX_COWORK_PYTHON || 'python';
// 파이썬 표준 입출력을 UTF-8 로(한/글 오류 글이 깨지지 않게)
const pyEnv = () => ({ ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' });

// ── 한/글이 있나(서버 시작 때 뒤에서 재고 기억 — 요청 처리 중에 프로세스를 기다리지 않는다) ──
let available = null; let probing = null; let probedAt = 0; let reprobed = false;
const REPROBE_MS = 10 * 60e3;   // 없다고 잰 뒤 한 번만 다시 잰다(서버가 한/글 설치보다 먼저 뜬 경우)
const forced = () => (process.env.HWPX_COWORK_HANGUL_CHECK === '0' || process.platform !== 'win32' ? false : process.env.HWPX_COWORK_HANGUL_CHECK === '1' ? true : null);
const run = (cmd, args, timeout) => new Promise((resolve) => {
  execFile(cmd, args, { timeout, windowsHide: true, env: pyEnv() }, (err) => resolve(!err));
});

/** 뒤에서 한 번 잰다(이미 재는 중이면 그 약속) → Promise<boolean> */
export function startHangulProbe() {
  const f = forced(); if (f != null) return Promise.resolve(f);
  if (probing) return probing;
  probing = (async () => {
    let ok = fs.existsSync(SCRIPT) && fs.existsSync(HELPER);
    if (ok) ok = await run('reg', ['query', 'HKCR\\HWPFrame.HwpObject\\CLSID'], 5000);
    if (ok) ok = await run(python(), ['-I', '-c', 'import win32com.client, psutil, win32job'], 15000);
    available = ok; probedAt = Date.now();
    return ok;
  })().catch(() => { available = false; probedAt = Date.now(); return false; }).finally(() => { probing = null; });
  return probing;
}

/** 이 서버 PC 에서 한/글 대조를 할 수 있나(기억한 값 — 아직 재지 않았으면 재기를 시작하고 false. 끄기 HWPX_COWORK_HANGUL_CHECK=0) */
export function hangulCheckAvailable() {
  const f = forced(); if (f != null) return f;
  if (available === true) return true;
  if (available == null) { if (!probing) startHangulProbe(); return false; }
  if (!reprobed && !probing && Date.now() - probedAt > REPROBE_MS) { reprobed = true; startHangulProbe(); }
  return false;
}

/** 문서의 차례 항목 [{title, page}] — 차례 필드 안 문단 가운데 탭 뒤에 쪽 번호가 있는 줄 */
export function tocPages(doc) {
  const out = [];
  for (const reg of tocRegions(doc)) {
    const phys = physicalParas(doc.sections[reg.sec]);
    for (let i = reg.start; i <= reg.end; i++) {
      let text = ''; try { text = doc.text(phys[i].rec.ref); } catch { continue; }
      const m = /^(.*\S)\s*\t\s*(\d+)\s*$/.exec(text.replace(/\r?\n/g, ' '));
      if (m) out.push({ title: m[1].replace(/\t/g, ' ').replace(/\s+/g, ' ').trim(), page: Number(m[2]) });
    }
  }
  return out;
}

// ── 한/글에 넘길 사본 다듬기 ──
// 바깥 주소: 스킴이 있는 것(file:·http:·smb: …)·UNC(\\host\…, //host/…)·드라이브 절대 경로(C:\…)·위로 오르는 상대 경로
const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|[\\/]{2}|[a-z]:[\\/]|\.\.[\\/])/i;
const UNC_OR_FILE = /^(?:[\\/]{2}[^\\/]|file:)/i;
const attrIn = (tag, k) => (new RegExp(`\\s${k}="([^"]*)"`).exec(tag) || [])[1];
/**
 * HWPX 바이트 → { bytes, removed:[까닭] } — 문서 매크로(Scripts/ 아래 항목과 그 매니페스트 줄)와
 * 바깥 연결(매니페스트의 바깥 주소·끼워 넣지 않은 BinData 항목, XML 속성값의 UNC·file: 경로)을 걷어낸 사본. 그 밖의 바이트는 그대로
 */
export function hangulSafeCopy(bytes) {
  const c = readZipSync(bytes);
  const removed = [];
  const files = new Map(); const order = [];
  const dropIds = new Set();
  for (const name of c.order) {
    if (/^scripts\//i.test(name)) { removed.push(`매크로 ${name}`); continue; }
    files.set(name, c.files.get(name)); order.push(name);
  }
  const dec = (b) => Buffer.from(b).toString('utf8');
  for (const name of order) {
    if (!/\.(xml|hpf|rdf)$/i.test(name)) continue;
    let xml = dec(files.get(name)); const before = xml;
    // 매니페스트 항목: Scripts/ 를 가리키거나 바깥 주소이거나 끼워 넣지 않은(isEmbeded="0") 것
    xml = xml.replace(/<(?:[\w-]+:)?(?:item|file-entry)\b[^>]*?\/>/g, (tag) => {
      const href = attrIn(tag, 'href') ?? attrIn(tag, '(?:[\\w-]+:)?full-path') ?? '';
      const linked = attrIn(tag, 'isEmbeded') === '0' || attrIn(tag, 'isEmbedded') === '0';
      if (/^scripts\//i.test(href) || (href && EXTERNAL.test(href)) || linked) {
        const id = attrIn(tag, 'id'); if (id) dropIds.add(id);
        removed.push(`연결 ${href || id || '항목'}`); return '';
      }
      return tag;
    });
    // 속성값의 UNC·file: 경로(연결 그림·연결 개체의 바깥 파일) — 값만 비운다
    xml = xml.replace(/(\s[\w:-]+=")([^"]*)(")/g, (all, a, v, z) => {
      const raw = v.replace(/&amp;/g, '&');
      if (UNC_OR_FILE.test(raw)) { removed.push(`바깥 경로 ${a.trim().replace(/="$/, '')}`); return `${a}${z}`; }
      return all;
    });
    if (xml !== before) files.set(name, Buffer.from(xml, 'utf8'));
  }
  // 걷어낸 매니페스트 항목을 가리키는 차례 줄(itemref)도
  if (dropIds.size) {
    for (const name of order) {
      if (!/\.hpf$/i.test(name)) continue;
      const xml = dec(files.get(name));
      const next = xml.replace(/<(?:[\w-]+:)?itemref\b[^>]*?\/>/g, (tag) => (dropIds.has(attrIn(tag, 'idref')) ? '' : tag));
      if (next !== xml) files.set(name, Buffer.from(next, 'utf8'));
    }
  }
  if (!removed.length) return { bytes, removed };
  return { bytes: writeZipSync(new HwpxContainer(files, order)), removed };
}

let running = null;
/**
 * bytes(반영한 사본 HWPX) → { pages:{server, hangul}, toc:{rows, differ:[{title, server, hangul}]}, items:[글], removed? }.
 * runner(시험용) = async (workDir) => 결과 JSON(파이썬 스크립트와 같은 꼴) — 주면 한/글을 띄우지 않는다
 */
export async function hangulCompare(bytes, { serverPages = null, timeoutMs = 180000, runner = null } = {}) {
  if (running) throw new ServiceError('BUSY', '한/글 대조가 이미 돌고 있습니다 — 끝난 뒤 다시 누르세요', 409);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx_fc_'));
  const job = (async () => {
    const safe = hangulSafeCopy(bytes);
    fs.writeFileSync(path.join(work, 'in.hwpx'), safe.bytes);
    const res = runner ? await runner(work) : await runScript(work, timeoutMs);
    if (res.error || !res.open) throw new ServiceError('HANGUL_FAILED', `한/글 대조 실패: ${res.error || '문서를 열지 못했습니다'}`, 502);
    const ours = tocPages(new HwpxDoc(containerFromBytesSync(bytes)));
    let theirs = [];
    const outFile = path.join(work, 'out.hwpx');
    if (res.saved && fs.existsSync(outFile)) { try { theirs = tocPages(new HwpxDoc(containerFromBytesSync(fs.readFileSync(outFile)))); } catch { theirs = []; } }
    const differ = [];
    const used = new Set();
    for (const r of ours) {
      const k = theirs.findIndex((t, i) => !used.has(i) && t.title === r.title);
      if (k < 0) continue; used.add(k);
      if (theirs[k].page !== r.page) differ.push({ title: r.title, server: r.page, hangul: theirs[k].page });
    }
    const items = [];
    // 서버 어림은 차례를 새로 고치기 전 문서의 쪽 수다 — 한/글도 같은 때(pages)와 견준다
    const hp = res.pages ?? null;
    if (serverPages != null && hp != null && hp !== serverPages) items.push(`쪽 수: 서버 어림 ${serverPages}쪽 · 한/글 ${hp}쪽`);
    for (const d of differ.slice(0, 30)) items.push(`차례 「${d.title}」 쪽 번호: 문서 ${d.server} · 한/글 ${d.hangul}`);
    if (ours.length && !theirs.length) items.push('한/글이 새로 고친 차례를 읽지 못했다 — 차례 쪽 번호는 견주지 못했다');
    return { pages: { server: serverPages, hangul: hp }, toc: { rows: ours.length, compared: used.size, differ }, items, same: !items.length, hangul_version: res.hwp_version || null,
      ...(safe.removed.length ? { removed: safe.removed.length } : {}) };
  })();
  running = job;
  try { return await job; } finally {
    running = null;
    // 한/글이 in.hwpx 를 아직 잡고 있으면(EBUSY) 지우기를 몇 번 다시 해 본다 — 지우지 못해도 결과·오류를 덮지 않는다
    try { await fs.promises.rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) { console.error('[한/글 대조] 임시 폴더를 지우지 못했습니다:', e?.code || e?.message); }
  }
}

function runScript(work, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(python(), ['-I', '-B', SCRIPT, work, HELPER], { windowsHide: true, env: pyEnv() });
    let out = ''; let err = '';
    const timer = setTimeout(() => { try { child.kill(); } catch { /* 이미 끝남 */ } }, timeoutMs);   // 파이썬이 죽으면 도우미의 Job 이 자기 한/글만 끝낸다
    child.stdout.on('data', (b) => { out += b.toString('utf8'); });
    child.stderr.on('data', (b) => { err += b.toString('utf8'); });
    child.on('close', () => {
      clearTimeout(timer);
      const line = out.trim().split(/\r?\n/).at(-1) || '';
      try { resolve(JSON.parse(line)); } catch { resolve({ error: (err.trim().split(/\r?\n/).at(-1) || '한/글 대조 스크립트가 결과를 내지 않았습니다').slice(0, 300) }); }
    });
    child.on('error', (e) => { clearTimeout(timer); resolve({ error: e.message }); });
  });
}
