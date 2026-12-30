# -*- coding: utf-8 -*-
"""튜토리얼 「PDF를 한글 문서·PPT로 바꾸기」의 연습 자료 만들기.

원본  예시 묶음 server/examples/example-data-ai-report 를 모두 반영하고 메모를 뺀 문서(2026-12-30 사용자 지시 — 마지막 보고서 예시를 PDF 로)
결과  tutorial/데이터로 읽는 대학과 AI(가상보고서).pdf   튜토리얼이 실제 변환 엔진에 넣는 PDF(한/글 2022 가 저장한 것)
      tutorial/PDF 변환 연습.hwpx                       첫 화면 — 그 PDF 의 쪽을 그림으로 보여 주는 연습 문서(server/pdf-pages.js 와 같은 꼴)
쓰는 법  py -3.11 scripts/build-tutorial-pdf.py          첫 화면 문서만 지금 PDF 로 다시(PyMuPDF, 창 없음)
         py -3.11 scripts/build-tutorial-pdf.py --pdf    PDF 부터 다시 — 숨은 한/글(tests/helpers/hangul_com.py owned_hwp)이 있는 PC 에서만
PDF 의 글을 바꾸면 web/tutorial-modules/pdf-convert.js 의 문구(쪽 수·고쳐 볼 글·표의 칸)도 함께 본다 — tests/tutorial_pdf_convert.test.mjs 가 견준다.
"""
import io, json, shutil, struct, subprocess, sys, tempfile, time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PDF = ROOT / 'tutorial' / '데이터로 읽는 대학과 AI(가상보고서).pdf'
DOC = ROOT / 'tutorial' / 'PDF 변환 연습.hwpx'
SOURCE = """import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { Service } from './server/service.js'; import { TutorialStore as Store } from './server/tutorial-store.js'; import { seedExampleDocs } from './server/example-docs.js'; import { setAgencySkill } from './server/agency-flag.js'; import { HwpxDoc } from './engine/doc.js';
const id0 = 'example-data-ai-report', admin = { name: '홍길동', role: 'admin', token: 'admin-token' }, tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-pdf-doc-'));
const config = { root: process.cwd(), configFile: path.join(tmp, 'config.json'), dataDir: path.join(tmp, 'data'), ai: {}, agents: {}, users: [admin], tutorial: { enabled: false }, examples: { seed: true, ids: [id0] }, experiments: { agencySkill: true } };
fs.mkdirSync(config.dataDir, { recursive: true }); const store = new Store(path.join(tmp, 'store')), service = new Service({ store, config, hub: { broadcast() {}, broadcastAll() {} }, ai: { enabled: false } }); setAgencySkill(true);
const { id } = (await seedExampleDocs({ service, config })).seeded[0]; await service.resolveRequest(id, service._meta(id).requests[0].rid, { apply: 'rest' }, admin);
const doc = await (await HwpxDoc.load(store.currentBytes(id))).flattened(); for (const m of doc.memos()) doc.deleteMemo(m.id);
fs.writeFileSync(process.argv[1], await doc.save()); fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); process.exit(0);"""


def node(code, *args):
    if subprocess.run(['node', '--input-type=module', '-e', code, *map(str, args)], cwd=ROOT).returncode:
        sys.exit('node 단계가 실패했습니다')


def make_pdf(tmp):
    sys.path.insert(0, str(ROOT / 'tests' / 'helpers'))
    from hangul_com import owned_hwp
    src, out = tmp / 'a.hwpx', tmp / 'a.pdf'
    node(SOURCE, src)
    with owned_hwp({}) as h:
        if not h.Open(str(src), 'HWPX', 'forceopen:true'): sys.exit('한/글이 문서를 열지 못했습니다')
        h.SaveAs(str(out), 'PDF', '')
        for _ in range(20):
            if out.exists() and out.stat().st_size: break
            time.sleep(.5)
        h.Clear(1)
    shutil.copy(out, PDF)


def make_doc(tmp):
    import pymupdf; from PIL import Image
    pages, shots = [], []
    with pymupdf.open(PDF) as d:
        if any(d.metadata.get(k) for k in ('author', 'title', 'subject', 'keywords')): sys.exit(f'PDF 문서 정보에 글이 있습니다(사람 이름일 수 있음): {d.metadata}')
        for p in d:
            m = p.get_pixmap(dpi=144, alpha=False); out = io.BytesIO()   # 평평한 색이라 128색이면 눈에 같고 크기는 절반 아래
            Image.frombytes('RGB', (m.width, m.height), m.samples).quantize(128, dither=Image.Dither.NONE).save(out, 'PNG', optimize=True); b = out.getvalue()
            pages.append({'w': round(p.rect.width, 3), 'h': round(p.rect.height, 3), 'px': [m.width, m.height], 'type': 'png', 'len': len(b)}); shots.append(b)
    head = json.dumps({'v': 1, 'pages': pages}).encode(); pack = tmp / 'pages.bin'
    pack.write_bytes(struct.pack('>I', len(head)) + head + b''.join(shots))
    node("import fs from 'node:fs'; import { parsePagesPayload, pagesToHwpx } from './server/pdf-pages.js';"
         "fs.writeFileSync(process.argv[2], pagesToHwpx(parsePagesPayload(fs.readFileSync(process.argv[1])))); process.exit(0);", pack, DOC)
    return len(pages)


with tempfile.TemporaryDirectory() as t:
    if '--pdf' in sys.argv[1:]: make_pdf(Path(t))
    n = make_doc(Path(t))
print(f'{PDF.name} {PDF.stat().st_size:,}B · {DOC.name} {DOC.stat().st_size:,}B · {n}쪽')
