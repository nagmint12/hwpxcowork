"""브라우저 로그인 세션 만료(2026-12-06) 실제 브라우저 E2E 검증:
1) 로그인 화면의 최대 유지 시간 안내 및 세션 토큰(hwpxs_...) 발급·저장 확인
2) 관리자 [기능 설정] 탭에서 만료 시간(1~120분) 유효성 검사·저장·즉시 반영 및 좁은 화면(390px) 레이아웃 확인
3) 관리자 [사용자] 탭에서 세션 로그인 시 임시 세션 토큰 복사 버튼 숨김 확인
4) 만료 시간 경과 시 자동 로그아웃 + 안내 문구 표시 + 원래 접속 토큰 재로그인 + 탭 간 로그아웃 동기화 확인
"""
import atexit, json, os, secrets, shutil, socket, subprocess, sys, tempfile, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8', errors='replace')
ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'tests' / 'out'
CHROME = '%USERPROFILE%/AppData/Local/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-win64/chrome-headless-shell.exe'


def free_port():
    sock = socket.socket()
    sock.bind(('127.0.0.1', 0))
    port = sock.getsockname()[1]
    sock.close()
    return port


def start_isolated(tmp, name, extra_env=None):
    admin_token = 'admin-' + secrets.token_hex(12)
    editor_token = 'editor-' + secrets.token_hex(12)
    port = free_port()
    base = f'http://127.0.0.1:{port}'
    sub = tmp / name
    sub.mkdir(parents=True, exist_ok=True)
    cfg = {
        'host': '127.0.0.1',
        'port': port,
        'dataDir': './data',
        'tutorial': {'enabled': False},
        'users': [
            {'name': '관리시험', 'role': 'admin', 'token': admin_token},
            {'name': '편집시험', 'role': 'editor', 'token': editor_token},
        ],
        'ai': {'enabled': False, 'keyFile': str(sub / 'no-key')},
    }
    config_file = sub / 'config.json'
    config_file.write_text(json.dumps(cfg), encoding='utf-8')
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith('HWPX_COWORK_')}
    env.update(HWPX_COWORK_CONFIG=str(config_file), HWPX_COWORK_DATA_DIR=str(sub / 'data'), HWPX_COWORK_AI='off')
    if extra_env:
        env.update(extra_env)
    log_file = (OUT / f'browser_session_{name}.log').open('w', encoding='utf-8')
    proc = subprocess.Popen(['node', 'server/index.js'], cwd=ROOT, env=env, stdout=log_file, stderr=subprocess.STDOUT)
    for _ in range(150):
        if proc.poll() is not None:
            log_file.close()
            raise RuntimeError(f'격리 서버({name}) 시작 실패')
        try:
            urllib.request.urlopen(base + '/api/config', timeout=1).close()
            break
        except Exception:
            time.sleep(0.1)
    else:
        proc.terminate()
        log_file.close()
        raise RuntimeError(f'격리 서버({name}) 준비 시간 초과')
    return proc, log_file, base, config_file, admin_token, editor_token


def stop_proc(proc, log_file):
    try:
        proc.terminate()
        proc.wait(timeout=10)
    except Exception:
        try:
            proc.kill()
            proc.wait(timeout=5)
        except Exception:
            pass
    try:
        log_file.close()
    except Exception:
        pass


def main():
    OUT.mkdir(exist_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix='hwpx_bsess_ui_'))
    atexit.register(lambda: shutil.rmtree(tmp, ignore_errors=True) if tmp.name.startswith('hwpx_bsess_ui_') else None)
    count = 0
    errors = []

    def ok(value, message):
        nonlocal count
        assert value, message
        count += 1
        print('  ✓ ' + message, flush=True)

    proc1, log1, base1, cfg1, admin1, editor1 = start_isolated(tmp, 'main')
    proc2, log2, base2, _cfg2, admin2, _editor2 = start_isolated(tmp, 'short', {'HWPX_COWORK_BROWSER_SESSION_TTL_MS': '2500'})
    try:
        with sync_playwright() as p:
            br = p.chromium.launch(executable_path=CHROME)

            # 1) 공용 서버 로그인·세션 저장·관리자 기능 설정 UI·좁은 화면·다중 탭 동기화
            ctx1 = br.new_context(viewport={'width': 1280, 'height': 900})
            page = ctx1.new_page()
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.goto(base1 + '/?teaser=0')
            hint = page.locator('[data-testid="login-session-hint"]')
            hint.wait_for()
            ok('2시간' in hint.inner_text(), '로그인 화면에 최대 2시간 유지 안내 표시')
            page.screenshot(path=str(OUT / 'bsess_01_login.png'))

            page.locator('input[aria-label="접속 토큰"]').fill(admin1)
            page.get_by_role('button', name='들어가기', exact=True).click()
            page.locator('.listpage').wait_for()

            stored_token = page.evaluate("localStorage.getItem('hwpx.token')")
            stored_exp = page.evaluate("localStorage.getItem('hwpx.sessionExpiresAt')")
            ok(stored_token and stored_token.startswith('hwpxs_') and stored_token != admin1, '브라우저 저장소에 원문 토큰 대신 만료되는 세션 토큰(hwpxs_) 저장')
            ok(bool(stored_exp), '브라우저 저장소에 세션 만료 시각(hwpx.sessionExpiresAt) 저장')

            # 메뉴 진입: 앱 아이콘 → 관리자 → 기능 설정
            page.get_by_test_id('office-app-menu').click()
            page.locator('[data-testid="admin-list"]').click()
            page.locator('[data-testid="admin-server"]').wait_for()
            page.locator('[data-testid="admin-tab-features"]').click()
            page.locator('[data-testid="admin-browser-session"]').wait_for()
            ttl_input = page.locator('[data-testid="admin-browser-session-ttl"]')
            ok(ttl_input.input_value() == '120', '관리자 [기능 설정] 기본 만료 시간은 120분')

            # 범위 초과(121) 입력 → 검증 오류
            ttl_input.fill('121')
            page.locator('[data-testid="admin-features-save"]').click()
            page.locator('.admin-message.err').wait_for()
            ok('1–120분' in page.locator('.admin-message.err').inner_text(), '120분 초과(2시간 초과) 입력 시 저장 거부 및 안내')

            # 유효값 60 저장
            ttl_input.fill('60')
            page.locator('[data-testid="admin-features-save"]').click()
            notice = page.locator('[data-testid="admin-features-notice"]')
            notice.wait_for()
            ok('60분(1시간)' in notice.inner_text(), '60분 저장 시 즉시 적용 안내 표시')
            ok('지금 적용 60분(1시간)' in page.locator('[data-testid="admin-browser-session-help"]').inner_text(), '현재 적용 시간 안내 갱신')
            ok(json.loads(cfg1.read_text(encoding='utf-8'))['accounts']['browserSession']['ttlMinutes'] == 60, 'config.json 에 browserSession.ttlMinutes = 60 저장')
            page.screenshot(path=str(OUT / 'bsess_02_admin_features_wide.png'))

            # 좁은 화면(390px) 레이아웃 확인
            page.set_viewport_size({'width': 390, 'height': 844})
            page.wait_for_timeout(150)
            ok(page.evaluate('document.documentElement.scrollWidth <= innerWidth'), '좁은 화면(390px) 기능 설정 탭 가로 넘침 없음')
            page.screenshot(path=str(OUT / 'bsess_03_admin_features_narrow.png'))
            page.set_viewport_size({'width': 1280, 'height': 900})

            # 관리자 [사용자] 탭: 세션 로그인 중에는 임시 세션 토큰 복사 버튼 숨김
            page.locator('[data-testid="admin-tab-users"]').click()
            page.locator('[data-testid="admin-user-list"]').wait_for()
            ok(page.locator('[data-testid="admin-user-copy-mine"]').count() == 0, '세션 로그인 상태에서는 임시 세션 토큰 복사 버튼 숨김')

            # 같은 브라우저 다른 탭에서 나가기 → 첫 탭도 자동 로그아웃 동기화
            page2 = ctx1.new_page()
            page2.on('pageerror', lambda e: errors.append(str(e)))
            page2.goto(base1 + '/?teaser=0')
            page2.locator('.listpage').wait_for()
            page2.get_by_test_id('office-app-menu').click()
            page2.get_by_text('나가기', exact=True).click()
            page2.locator('.login').wait_for()
            page.locator('.login').wait_for(timeout=10000)
            ok(page.locator('[data-testid="login-session-notice"]').is_visible(), '다른 탭 로그아웃 시 기존 탭도 로그인 화면으로 전환')
            ok('1시간' in page2.locator('[data-testid="login-session-hint"]').inner_text(), '변경된 만료 시간(1시간)이 로그인 화면 안내에도 즉시 반영')
            ctx1.close()

            # 2) 짧은 만료(2.5초) 서버: 로그인 후 자동 만료 → 로그인 화면 전환 + 안내 + 원래 접속 토큰 재로그인
            ctx2 = br.new_context(viewport={'width': 1280, 'height': 900})
            spage = ctx2.new_page()
            spage.on('pageerror', lambda e: errors.append(str(e)))
            spage.goto(base2 + '/?teaser=0')
            spage.locator('input[aria-label="접속 토큰"]').fill(admin2)
            spage.get_by_role('button', name='들어가기', exact=True).click()
            spage.locator('.listpage').wait_for()
            first_session = spage.evaluate("localStorage.getItem('hwpx.token')")
            ok(first_session and first_session.startswith('hwpxs_'), '짧은 만료 서버에서 세션 로그인 성공')

            # 2.5초 만료 후 자동 로그아웃 대기
            spage.locator('.login').wait_for(timeout=10000)
            exp_notice = spage.locator('[data-testid="login-session-notice"]')
            exp_notice.wait_for()
            ok('만료' in exp_notice.inner_text(), '만료 시간 경과 시 자동 로그아웃 및 만료 안내 표시')
            ok(spage.evaluate("localStorage.getItem('hwpx.token')") is None and spage.evaluate("localStorage.getItem('hwpx.sessionExpiresAt')") is None, '만료 후 localStorage 세션 토큰·만료시각 제거')
            spage.screenshot(path=str(OUT / 'bsess_04_expired_login.png'))

            # 같은 접속 토큰으로 재로그인 가능
            spage.locator('input[aria-label="접속 토큰"]').fill(admin2)
            spage.get_by_role('button', name='들어가기', exact=True).click()
            spage.locator('.listpage').wait_for()
            second_session = spage.evaluate("localStorage.getItem('hwpx.token')")
            ok(second_session and second_session.startswith('hwpxs_') and second_session != first_session, '만료 후 원래 접속 토큰으로 새 세션 재로그인 성공')
            ctx2.close()

            ok(not errors, f'브라우저 JavaScript 오류 없음: {errors}')
            br.close()
        print(f'결과: {count}/{count} 통과', flush=True)
    finally:
        stop_proc(proc1, log1)
        stop_proc(proc2, log2)


if __name__ == '__main__':
    main()
