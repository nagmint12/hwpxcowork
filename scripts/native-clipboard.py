"""Read the Win32 clipboard for an explicit browser paste."""
import base64
import hashlib
import json
import re
import sys
import time


def open_clipboard(window=0):
    import win32clipboard as cb
    for attempt in range(20):
        try:
            cb.OpenClipboard(window)
            return
        except Exception:
            if attempt == 19:
                raise
            time.sleep(0.025)


def read_native(payload):
    """Read one paste-authorized native block without changing the clipboard."""
    import win32clipboard as cb
    expected = payload.get('textHash', '')
    if not re.fullmatch(r'[0-9a-f]{64}', expected):
        return {'ok': False, 'reason': 'INVALID_REQUEST'}
    open_clipboard()
    try:
        text = cb.GetClipboardData(cb.CF_UNICODETEXT) if cb.IsClipboardFormatAvailable(cb.CF_UNICODETEXT) else ''
        normalized = text.replace('\r\n', '\n').replace('\r', '\n').strip()
        if hashlib.sha256(normalized.encode('utf-8')).hexdigest() != expected:
            return {'ok': False, 'reason': 'CLIPBOARD_CHANGED'}
        if payload.get('modelHash'):
            html_fmt = cb.RegisterClipboardFormat('HTML Format')
            html = cb.GetClipboardData(html_fmt).decode('utf-8') if cb.IsClipboardFormatAvailable(html_fmt) else ''
            marker = html.find('[data-hwpjson]')
            start = html.find('{', marker) if marker >= 0 else -1
            end = html.find('-->', start) if start >= 0 else -1
            model = html[start:end].strip() if start >= 0 and end >= 0 else ''
            if hashlib.sha256(model.encode('utf-8')).hexdigest() != payload['modelHash']:
                return {'ok': False, 'reason': 'CLIPBOARD_CHANGED'}
        fmt = cb.RegisterClipboardFormat('Hwp Native')
        if not cb.IsClipboardFormatAvailable(fmt):
            return {'ok': False, 'reason': 'NO_NATIVE_FORMAT'}
        native = cb.GetClipboardData(fmt)
        if not isinstance(native, bytes) or len(native) > 32 * 1024 * 1024:
            return {'ok': False, 'reason': 'FRAGMENT_TOO_LARGE'}
        return {'ok': True, 'native': base64.b64encode(native).decode('ascii')}
    finally:
        cb.CloseClipboard()


if __name__ == '__main__':
    try:
        result = read_native(json.load(sys.stdin)) if sys.argv[1:] == ['--read'] else {
            'ok': False, 'reason': 'INVALID_REQUEST'}
    except Exception:
        result = {'ok': False, 'reason': 'CLIPBOARD_READ_FAILED'}
    print(json.dumps(result))
