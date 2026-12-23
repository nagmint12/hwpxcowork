// [hwpx-cowork] 2026-12-18 고침 AF-OCR: 윤곽(채운 패스)으로 그린 한글 글자를 Windows 내장 OCR(Windows.Media.Ocr, 한국어)로 읽는다.
// 굵은 제목('이의신청서' 같은)을 PDF 가 글꼴 글자가 아니라 채운 윤곽으로 그리면 글자 정보가 없어 그림이 되던 것을, 그 윤곽을 그린 PNG 를 읽어 글로 되살리기 위함.
// - 부를 때마다 PowerShell(Windows PowerShell 5.1 — pwsh 는 WinRT 형식을 못 불러 안 된다) 한 번으로 그림 여러 장을 한꺼번에 읽는다.
// - 그림은 os.tmpdir() 아래 새 폴더(pdf2-ocr-XXXXXX)에 0.png, 1.png … 로 쓰고, 끝나면 그 폴더 하나만(정확한 경로로) 지운다.
// - 결과는 그림마다 { text, lines:[{ text, words:[{ text, x, y, w, h }] }] } (상자는 그림 픽셀 단위). 글자 하나하나의 상자는 Windows OCR 이 주지 않는다 — 낱말 단위뿐.
// - 못 쓰면(win32 아님, PDF2_OCR=0, PowerShell 실패, 'ko' 인식기 없음, 시간 넘김) null — 부르는 쪽은 예전처럼 그림으로 둔다. 예외는 던지지 않는다.
// - 한 번 못 쓴다고 판정되면(첫 성공 전의 실패) 이 프로세스 안에서는 다시 PowerShell 을 띄우지 않고 바로 null.
// - 그림 손질(여백·확대)은 여기서 하지 않는다 — 부르는 쪽이 흰 바탕·넉넉한 크기로 그려 준다. 다만 투명 바탕 PNG 는 PowerShell 안에서 흰 바탕에 얹어 읽는다(아래 PS 글 참고).
// - PDF2_OCR_DEBUG 가 있으면 stderr 로 까닭을 적는다.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// PowerShell 글(ASCII 만 — 경로·언어는 환경 변수로 넘겨 따옴표 처리 걱정이 없다).
// 출력은 'PDF2OCR:' 뒤 JSON 한 덩이. 비ASCII 는 \uXXXX 로 바꿔 콘솔 코드 페이지(CP949 등)와 상관없이 그대로 읽힌다.
// ConvertTo-Json 은 -InputObject 로 넘긴다(파이프로 넘기면 PS 5.1 이 1개짜리 배열을 풀어 버린다 — Node 쪽에서도 다시 맞춘다).
const PS_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
function Emit($o) {
  $j = ConvertTo-Json -InputObject $o -Depth 12 -Compress
  $j = [regex]::Replace($j, '[^\x00-\x7f]', [System.Text.RegularExpressions.MatchEvaluator]{ param($m) '\u{0:x4}' -f [int]($m.Value[0]) })
  [Console]::Out.Write('PDF2OCR:' + $j)
  [Console]::Out.Flush()
}
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  Add-Type -AssemblyName System.Drawing
  $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
  $null = [Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]
  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -match '^IAsyncOperation.1$' })[0]
  function Await($op, [Type]$t) { $task = $asTask.MakeGenericMethod($t).Invoke($null, @($op)); $null = $task.Wait(-1); $task.Result }
  $lang = [Windows.Globalization.Language]::new($env:PDF2_OCR_LANG)
  if (-not [Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($lang)) { Emit ([ordered]@{ ok = $false; err = 'nolang' }); exit 0 }
  $eng = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
  if ($null -eq $eng) { Emit ([ordered]@{ ok = $false; err = 'nolang' }); exit 0 }
  $max = [Windows.Media.Ocr.OcrEngine]::MaxImageDimension
  $dir = $env:PDF2_OCR_DIR
  $n = [int]$env:PDF2_OCR_COUNT
  $alpha = @{}
  foreach ($k in ([string]$env:PDF2_OCR_ALPHA).Split(',')) { if ($k -ne '') { $alpha[[int]$k] = $true } }
  $results = New-Object System.Collections.Generic.List[object]
  for ($i = 0; $i -lt $n; $i++) {
    $stream = $null; $bmp = $null
    try {
      $p = Join-Path $dir ([string]$i + '.png')
      if ($alpha.ContainsKey($i)) {
        # 투명 바탕 PNG: 투명한 곳의 색 값이 보통 검정이라 그대로 읽으면 온통 검다 -> 흰 바탕에 얹은 BMP 로 바꿔 읽는다.
        $src = [System.Drawing.Image]::FromFile($p)
        try {
          if ($src.Width -gt $max -or $src.Height -gt $max) { throw 'image too large' }
          $flat = New-Object System.Drawing.Bitmap $src.Width, $src.Height, ([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
          $g = [System.Drawing.Graphics]::FromImage($flat)
          $g.Clear([System.Drawing.Color]::White)
          $g.DrawImage($src, 0, 0, $src.Width, $src.Height)
          $g.Dispose()
          $ms = New-Object System.IO.MemoryStream
          $flat.Save($ms, [System.Drawing.Imaging.ImageFormat]::Bmp)
          $flat.Dispose()
        } finally { $src.Dispose() }
        $ms.Position = 0
        $stream = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($ms)
      } else {
        $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($p)) ([Windows.Storage.StorageFile])
        $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
      }
      $dec = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
      if ($dec.PixelWidth -gt $max -or $dec.PixelHeight -gt $max) { throw 'image too large' }
      $bmp = Await ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
      $res = Await ($eng.RecognizeAsync($bmp)) ([Windows.Media.Ocr.OcrResult])
      $lines = New-Object System.Collections.Generic.List[object]
      foreach ($l in $res.Lines) {
        $words = New-Object System.Collections.Generic.List[object]
        foreach ($w in $l.Words) {
          $r = $w.BoundingRect
          $words.Add([ordered]@{ text = $w.Text; x = $r.X; y = $r.Y; w = $r.Width; h = $r.Height })
        }
        $lines.Add([ordered]@{ text = $l.Text; words = $words.ToArray() })
      }
      $results.Add([ordered]@{ text = $res.Text; lines = $lines.ToArray() })
    } catch {
      $results.Add([ordered]@{ text = ''; lines = @(); error = [string]$_.Exception.Message })
    } finally {
      if ($null -ne $bmp) { try { $bmp.Dispose() } catch { } }
      if ($null -ne $stream) { try { $stream.Dispose() } catch { } }
    }
  }
  Emit ([ordered]@{ ok = $true; results = $results.ToArray() })
} catch {
  Emit ([ordered]@{ ok = $false; err = [string]$_.Exception.Message })
}
`;

const MARK = 'PDF2OCR:';
let encoded = null;          // -EncodedCommand 값(UTF-16LE base64) — 한 번만 만든다
let broken = false;          // PowerShell·WinRT 를 못 쓴다고 판정됨 → 이후 바로 null
let okOnce = false;          // 한 번이라도 성공했나(그 뒤의 실패는 일시적인 것으로 보고 끄지 않는다)
const noLang = new Set();    // 인식기가 없는 언어

function dbg(...a) { if (process.env.PDF2_OCR_DEBUG) { try { console.error('[winocr]', ...a); } catch { } } }

function psExe() {
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  const p = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try { if (fs.existsSync(p)) return p; } catch { }
  return 'powershell.exe';
}

/** PNG 에 투명(알파) 정보가 있나 — 색 형식 4·6(알파 채널) 또는 IDAT 앞의 tRNS 조각 */
function hasAlpha(png) {
  if (!(png instanceof Uint8Array) || png.length < 33) return false;
  const ct = png[25];
  if (ct === 4 || ct === 6) return true;
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  for (let at = 8; at + 8 <= png.length;) {
    const len = dv.getUint32(at), type = String.fromCharCode(png[at + 4], png[at + 5], png[at + 6], png[at + 7]);
    if (type === 'tRNS') return true;
    if (type === 'IDAT' || type === 'IEND') return false;
    at += 12 + len;
  }
  return false;
}

/** 이 모듈이 만든 임시 폴더 하나만 지운다(경로 꼴을 다시 확인한 뒤) */
async function removeDir(dir, base) {
  try {
    if (typeof dir !== 'string' || !dir || !base) return;
    if (path.dirname(dir) !== path.resolve(base) || !path.basename(dir).startsWith('pdf2-ocr-')) { dbg('skip rm', dir); return; }
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });   // rmSync 는 한글 사용자 폴더의 임시 자리에서 Node 24.11 을 죽인다(server/fs-safe.js)
  } catch (e) { dbg('rm failed', dir, e?.message); }
}

/** PowerShell 한 번 띄워 기다린다 → { code, stdout, stderr } | { timedOut } | { spawnError } */
function runPs(env, timeoutMs) {
  return new Promise(resolve => {
    let child;
    try {
      encoded ??= Buffer.from(PS_SCRIPT, 'utf16le').toString('base64');
      child = spawn(psExe(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
        { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, ...env } });
    } catch (e) { resolve({ spawnError: e }); return; }
    const out = [], err = [];
    let done = false, timedOut = false, grace = null;
    const finish = r => { if (done) return; done = true; clearTimeout(timer); if (grace) clearTimeout(grace); resolve(r); };
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill(); } catch { }                       // 우리가 띄운 그 프로세스만
      grace = setTimeout(() => finish({ timedOut: true }), 3000);   // 'close' 가 끝내 안 오면
    }, Math.max(1000, Number(timeoutMs) || 20000));
    child.stdout.on('data', d => out.push(d));
    child.stderr.on('data', d => err.push(d));
    child.on('error', e => finish({ spawnError: e }));
    child.on('close', code => finish(timedOut ? { timedOut: true }
      : { code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') }));
  });
}

const list = v => (v == null ? [] : Array.isArray(v) ? v : [v]);   // PS 5.1 이 1개짜리 배열을 풀어 버린 경우까지
const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
const str = v => (v == null ? '' : String(v));

function normResult(e, i) {
  if (!e || typeof e !== 'object') return { text: '', lines: [] };
  if (e.error) dbg(`image ${i}:`, e.error);
  const lines = list(e.lines).filter(l => l && typeof l === 'object').map(l => ({
    text: str(l.text),
    words: list(l.words).filter(w => w && typeof w === 'object').map(w => ({ text: str(w.text), x: num(w.x), y: num(w.y), w: num(w.w), h: num(w.h) })),
  }));
  return { text: str(e.text), lines };
}

/**
 * PNG 여러 장을 Windows OCR 로 읽는다(PowerShell 한 번).
 * @param {Uint8Array[]} pngs  흰 바탕·넉넉한 크기로 그린 PNG(투명 바탕이면 흰 바탕에 얹어 읽는다)
 * @param {{ lang?: string, timeoutMs?: number }} [opt]
 * @returns {Promise<null | Array<{ text: string, lines: Array<{ text: string, words: Array<{ text: string, x: number, y: number, w: number, h: number }> }> }>>}
 *   그림마다 하나(같은 차례). 상자는 그림 픽셀 단위. 못 쓰면 null. 그림 하나가 실패하면 그 자리는 { text: '', lines: [] }.
 */
export async function ocrImages(pngs, { lang = 'ko', timeoutMs = 20000 } = {}) {
  let dir = null, base = null;
  try {
    if (process.env.PDF2_OCR === '0' || process.platform !== 'win32' || broken) return null;
    if (!Array.isArray(pngs)) return null;
    lang = str(lang || 'ko');
    if (!/^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/.test(lang) || noLang.has(lang.toLowerCase())) return null;
    if (pngs.length === 0) return [];

    base = os.tmpdir();
    dir = fs.mkdtempSync(path.join(base, 'pdf2-ocr-'));
    const alpha = [];
    pngs.forEach((png, i) => {
      if (!(png instanceof Uint8Array)) return;          // 없는 파일 → 그 자리만 빈 결과
      fs.writeFileSync(path.join(dir, `${i}.png`), png);
      if (hasAlpha(png)) alpha.push(i);
    });

    const t0 = Date.now();
    const r = await runPs({ PDF2_OCR_DIR: dir, PDF2_OCR_COUNT: String(pngs.length), PDF2_OCR_LANG: lang, PDF2_OCR_ALPHA: alpha.join(',') }, timeoutMs);
    dbg(`${pngs.length} image(s), ${Date.now() - t0} ms`);
    if (r.spawnError) { broken = true; dbg('spawn failed:', r.spawnError?.message); return null; }
    if (r.timedOut) { if (!okOnce) broken = true; dbg('timeout'); return null; }

    const s = r.stdout.replace(/^\uFEFF/, '');
    const k = s.indexOf(MARK);
    if (k < 0) { if (!okOnce) broken = true; dbg('no output; exit', r.code, r.stderr.slice(0, 2000)); return null; }
    let obj;
    try { obj = JSON.parse(s.slice(k + MARK.length).trim()); } catch (e) { if (!okOnce) broken = true; dbg('bad json:', e?.message); return null; }
    if (!obj || obj.ok !== true) {
      if (obj?.err === 'nolang') noLang.add(lang.toLowerCase());
      else if (!okOnce) broken = true;
      dbg('unavailable:', obj?.err);
      return null;
    }
    okOnce = true;
    const res = list(obj.results);
    return pngs.map((_, i) => normResult(res[i], i));
  } catch (e) {
    dbg('error:', e?.message);
    return null;
  } finally {
    if (dir) await removeDir(dir, base);
  }
}
