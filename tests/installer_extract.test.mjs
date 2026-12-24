// 설치 프로그램이 7z 를 설치 폴더에 바로 풀고(임시 폴더 → 복사 두 번 쓰기 없앰) 단계 글을 보이는지(2026-12-18).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { patchExtractTemplate, MARK } from '../scripts/nsis-extract-patch.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// electron-builder 26 의 extractAppPackage.nsh 에서 고칠 자리 앞뒤(CRLF·LF 둘 다)
const SAMPLE = [
  '!macro decompress',
  '    !insertmacro extractUsing7za "$PLUGINSDIR\\app-$packageArch.7z"',
  '!macroend',
  '',
  '!macro extractUsing7za FILE',
  '  Push $OUTDIR',
  '  CreateDirectory "$PLUGINSDIR\\7z-out"',
  '  DoneExtract7za:',
  '!macroend',
  '',
].join('\n');

test('틀 고치기: extractUsing7za 맨 앞에 한 줄, 두 번 불러도 그대로', () => {
  for (const eol of ['\n', '\r\n']) {
    const src = SAMPLE.replace(/\n/g, eol);
    const a = patchExtractTemplate(src);
    assert.equal(a.changed, true);
    const lines = a.text.split(eol);
    const at = lines.indexOf('!macro extractUsing7za FILE');
    assert.ok(lines[at + 1].startsWith('  ' + MARK), lines[at + 1]);
    assert.equal(lines[at + 2], '  Push $OUTDIR');
    assert.equal(a.text.split(MARK).length - 1, 1);
    assert.ok(!/\r(?!\n)|[^\r]\n/.test(eol === '\r\n' ? a.text : ''), '줄 끝을 섞지 않는다');
    const b = patchExtractTemplate(a.text);
    assert.equal(b.changed, false);
    assert.equal(b.text, a.text);
  }
});

test('틀 고치기: 찾을 자리가 없거나 둘이면 멈춘다', () => {
  assert.throws(() => patchExtractTemplate(SAMPLE.replace('  Push $OUTDIR', '  Push $R0')), /0번/);
  assert.throws(() => patchExtractTemplate(SAMPLE + SAMPLE), /2번/);
});

test('update.nsh: 바로 풀기 매크로와 단계 글', () => {
  const nsh = fs.readFileSync(path.join(root, 'deploy/installer/update.nsh'), 'utf8');
  const start = nsh.indexOf('!macro coworkExtract7z FILE');
  assert.ok(start > 0, 'coworkExtract7z 매크로');
  const body = nsh.slice(start, nsh.indexOf('!macroend', start));
  assert.match(body, /Nsis7z::ExtractWithDetails "\$\{FILE\}" "[^"%]*%s[^"%]*"/);   // %s 하나만
  assert.match(body, /Goto DoneExtract7za/);                                         // 남은 복사를 건너뜀
  assert.match(body, /StrCmp \$R8 "uninstallerIcon\.ico"/);                         // 비어 있는지 볼 때 아이콘은 뺀다
  for (const f of ['${APP_EXECUTABLE_FILENAME}', 'resources\\app\\main.mjs', 'resources\\runtime\\node.exe', 'resources\\payload\\app\\server\\index.js']) {
    assert.ok(body.includes(`IfFileExists "$OUTDIR\\${f}"`), '풀고 나서 확인: ' + f);
  }
  assert.match(body, /Abort /);                                                      // 실패면 .onInstFailed 가 되돌린다
  // 넣은 Push 와 꺼내는 Pop 이 길마다 맞는다(바로 풀기·원래 길·실패 셋)
  const pushes = (body.match(/^\s*Push \$R\d/gm) || []).length;
  const pops = (body.match(/^\s*Pop \$R\d/gm) || []).length;
  assert.equal(pushes, 4);
  assert.equal(pops, 12);
  // LogicLib 은 아직 없다(update.nsh 가 먼저 include 된다)
  assert.ok(!/\$\{(If|IfNot|if)\}/.test(body));
  // 단계 글은 모두 textonly(설치 화면의 진행 막대 위 한 줄)로
  assert.ok(!/^\s*DetailPrint /m.test(nsh.replace(/!macro coworkStatus[\s\S]*?!macroend/, '').replace(/!macro customRemoveFiles[\s\S]*?!macroend/, '')), '맨 DetailPrint 는 보이지 않는다');
  for (const step of ['설치 1/3', '설치 2/3', '설치 3/3']) assert.ok(nsh.includes(step), step);
  // 멈추면 상태 줄에 [취소]로 마친다는 글(electron-builder 가 꺼 둔 상태 줄을 Abort 앞에서 켠다)
  assert.match(body, /SetDetailsPrint textonly\s+Abort "[^"]*\[취소\]/);
});

test('update.nsh: 실패 뒤 되돌리기와 setup.log', () => {
  const nsh = fs.readFileSync(path.join(root, 'deploy/installer/update.nsh'), 'utf8');
  // 2026-12-18 시험 틀: 설치 프로그램과 nsExec 자식의 현재 폴더가 설치 폴더면 Restore 가 그 폴더를 옮기지 못했다(win32=32)
  const failed = nsh.slice(nsh.indexOf('Function .onInstFailed'), nsh.indexOf('FunctionEnd', nsh.indexOf('Function .onInstFailed')));
  const out = failed.indexOf('SetOutPath "$TEMP"');
  assert.ok(out > 0 && out < failed.indexOf("-Action Restore"), 'Restore 전에 설치 폴더에서 나온다');
  // FileOpen "a" 는 내용을 두고 맨 앞에서 쓴다 — 끝으로 옮기지 않으면 setup.log 의 앞 줄을 덮는다
  const log = nsh.slice(nsh.indexOf('!macro coworkLog'), nsh.indexOf('!macroend', nsh.indexOf('!macro coworkLog')));
  assert.match(log, /FileOpen \$0 [^\n]+ a\s+IfErrors \+4\s+FileSeek \$0 0 END/);
});

test('package-windows-desktop.mjs 가 빌드 전에 틀을 고친다', () => {
  const src = fs.readFileSync(path.join(root, 'scripts/package-windows-desktop.mjs'), 'utf8');
  const at = src.indexOf('patchExtractTemplateFile(tools)');
  assert.ok(at > 0);
  assert.ok(at < src.indexOf('await builder.build('));
});
