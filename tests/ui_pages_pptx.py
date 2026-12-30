"""웹 편집기(GitHub Pages)의 PPT: 올리기 → 편집기에서 열림 → 제안 반영 → PDF 를 PPTX 로 바꾸기. 자동 빌드가 올리기 전에 돌린다.
  python tests/ui_pages_pptx.py <지은 사이트 폴더 또는 공개 주소> [--channel chrome]"""
import argparse
import base64
import re

from playwright.sync_api import sync_playwright
from ui_pages_personal import ROOT, site

SAMPLE = ROOT / 'server/examples/tutorial-agency-pptx/preview/p1.pptx'
CALL = """async ([path, method, headers, data]) => { const response = await fetch(new URL('api/' + path, document.baseURI), { method, headers, ...(data ? { body: Uint8Array.from(atob(data), c => c.charCodeAt(0)) } : {}) });
  return [response.status, await response.json()]; }"""
encode = lambda data: base64.b64encode(data).decode()


def small_pdf():
    text = 'BT /F1 24 Tf 72 400 Td (Pages PDF to PPTX) Tj ET'
    objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [4 0 R] /Count 1 >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
               '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 720 540] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>', f'<< /Length {len(text)} >>\nstream\n{text}\nendstream']
    out, at = '%PDF-1.4\n', []
    for i, body in enumerate(objects):
        at.append(len(out)); out += f'{i + 1} 0 obj\n{body}\nendobj\n'
    start = len(out); rows = ''.join(f'{n:010d} 00000 n \n' for n in at)
    return (out + f'xref\n0 6\n0000000000 65535 f \n{rows}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{start}\n%%EOF\n').encode('latin1')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('site')
    parser.add_argument('--channel')
    args = parser.parse_args()
    with site(args.site) as url, sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True, **({'channel': args.channel} if args.channel else {}))
        page = browser.new_context(locale='ko-KR', viewport={'width': 1440, 'height': 900}).new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(url + '?teaser=0#/')
        page.get_by_test_id('office-app-menu').wait_for(timeout=60000)
        call = lambda path, method='GET', headers=None, data=None: page.evaluate(CALL, [path, method, headers or {}, encode(data) if data else None])

        def opened(doc, slides):
            page.goto(url + '?teaser=0#/doc/' + doc)
            frame = page.frame_locator(f'iframe[src*="genoffice/slides"][src*="{doc}"]')
            frame.locator('canvas').first.wait_for(timeout=60000)
            frame.get_by_text(re.compile(rf'슬라이드 1/{slides}\b')).first.wait_for(timeout=30000)

        status, doc = call('office?space=private', 'POST', {'x-file-name': 'sample.pptx'}, SAMPLE.read_bytes())
        assert status == 201, doc
        opened(doc['id'], 12)
        print('PASS a PPTX opens in the editor', flush=True)
        for _ in range(60):
            example = next((d for d in call('office')[1]['docs'] if d['proposals']), None)
            if example:
                break
            page.wait_for_timeout(500)
        assert example, 'the PPT example document is missing'
        status, done = call(f"office/{example['id']}/proposals/{example['proposals'][0]['pid']}/apply", 'POST', {'content-type': 'application/json'}, b'{}')
        assert status == 200 and done['proposals'][0]['status'] == 'applied', done
        opened(example['id'], 12)
        print('PASS an AI proposal is applied', flush=True)
        status, made = call('office?space=private', 'POST', {'x-file-name': 'small.pdf', 'x-convert': 'pptx'}, small_pdf())
        assert status == 201 and made['converted']['pages'] == 1, made
        opened(made['id'], 1)
        print('PASS a PDF becomes a PPTX', flush=True)
        assert not errors, errors
        browser.close()


if __name__ == '__main__':
    main()
