# [hwpx-cowork] 2026-12-10 사용자 지시 — 한/글·창을 띄우는 시험을 사용자 작업을 방해하지 않게 별도 Windows 데스크톱에서 돌린다.
#
#   py -3.11 -I scripts/hidden-desktop.py [--timeout 초] [--watch hwp.exe,chrome.exe] [--cwd 폴더] -- <명령> [인자...]
#
# 명령을 보이지 않는 별도 데스크톱(WinSta0\HwpxCoworkHidden)에서 띄운다. 그 데스크톱은 입력 데스크톱으로 바꾸지 않으므로
# 그 안의 창(명령이 띄운 프로그램·COM 이 띄운 Hwp.exe·headed 브라우저)은 사용자 화면에 나오지 않고 키보드·마우스·포커스를
# 받지도 빼앗지도 못한다. 보통 하위 프로세스로 띄운 숨은 한/글(DispatchEx)도 전경 창을 순간 가져간다(12-10 실측 —
# artifacts/cell-block-hangul-20261210/hangul-run1-fgsteal/).
# 도는 동안 20ms 마다 사용자 데스크톱의 전경 창을 보고, 명령의 프로세스 나무나 시작 뒤에 생긴 --watch 이름(기본 hwp.exe)의 창이
# 전경이 되면(사용자가 미리 연 한/글 창은 세지 않는다)
# 표준 오류에 'FOREGROUND-TAKEN' 줄로 알리고 끝 코드를 97 로 한다(명령 자체가 0 으로 끝났어도 — 방해가 있었다는 뜻).
# 명령의 표준 출력·오류는 이 프로세스의 것을 그대로 물려받는다. 끝 코드 = 명령의 끝 코드(시간 넘김 124).
# 명령과 그 자식은 작업 개체(KILL_ON_JOB_CLOSE)로 묶어 이 스크립트가 끝나면 함께 끝난다.
# COM 이 띄운 Hwp.exe 는 그 자식이 아니다 — 명령 쪽에서 owned_hwp(tests/helpers/hangul_com.py)로 닫는다.
import argparse
import msvcrt
import os
import subprocess
import sys
import threading
import time

import psutil
import win32con
import win32event
import win32gui
import win32job
import win32process
import win32service

DESKTOP = 'HwpxCoworkHidden'


def main():
    ap = argparse.ArgumentParser(add_help=True)
    ap.add_argument('--timeout', type=float, default=600)
    ap.add_argument('--watch', default='hwp.exe')
    ap.add_argument('--cwd', default=os.getcwd())
    ap.add_argument('cmd', nargs=argparse.REMAINDER)
    a = ap.parse_args()
    cmd = a.cmd[1:] if a.cmd[:1] == ['--'] else a.cmd
    if not cmd:
        ap.error('명령이 없습니다: -- <명령> [인자...]')
    watch_names = {n.strip().lower() for n in a.watch.split(',') if n.strip()}

    desk = win32service.CreateDesktop(DESKTOP, 0, win32con.GENERIC_ALL, None)
    job = win32job.CreateJobObject(None, '')
    lim = win32job.QueryInformationJobObject(job, win32job.JobObjectExtendedLimitInformation)
    lim['BasicLimitInformation']['LimitFlags'] = win32job.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    win32job.SetInformationJobObject(job, win32job.JobObjectExtendedLimitInformation, lim)

    si = win32process.STARTUPINFO()
    si.lpDesktop = 'WinSta0\\' + DESKTOP
    si.dwFlags = win32con.STARTF_USESHOWWINDOW | win32con.STARTF_USESTDHANDLES
    si.wShowWindow = win32con.SW_HIDE
    sys.stdout.flush(); sys.stderr.flush()
    handles = []
    for f in (sys.stdin, sys.stdout, sys.stderr):
        try:
            os.set_inheritable(f.fileno(), True)
            handles.append(msvcrt.get_osfhandle(f.fileno()))
        except Exception:  # noqa: BLE001 — 콘솔이 없으면 물려주지 않는다
            handles.append(None)
    si.hStdInput, si.hStdOutput, si.hStdError = handles

    taken = []
    stop = threading.Event()
    # 긴 시험에서 Windows가 끝난 시험 프로세스의 PID를 다른 앱에 다시 줄 수 있다.
    # psutil.Process의 동일성(PID와 생성 시각)으로 구분한다. --watch 이름 감시는 별도로 유지한다.
    tree = set()
    root_process = None
    t0 = time.time()

    def watch():
        last = None
        refresh = 0.0
        while not stop.is_set():
            now = time.time()
            if root_process is not None and now - refresh > 0.2:
                refresh = now
                try:
                    tree.update(root_process.children(recursive=True))
                except Exception:  # noqa: BLE001
                    pass
            fg = win32gui.GetForegroundWindow()
            if fg != last:
                last = fg
                try:
                    pid = win32process.GetWindowThreadProcessId(fg)[1]
                    proc = psutil.Process(pid) if pid else None
                    name = proc.name().lower() if proc else ''
                    fresh = bool(proc) and proc.create_time() >= t0 - 1   # 시작 뒤에 생긴 프로세스만 — 사용자가 연 한/글 창은 세지 않는다
                except Exception:  # noqa: BLE001
                    proc, pid, name, fresh = None, 0, '?', False
                if proc in tree or (fresh and name in watch_names):
                    t = round(now - t0, 3)
                    taken.append(t)
                    print(f'FOREGROUND-TAKEN {t}s pid={pid} {name} «{win32gui.GetWindowText(fg)[:60]}»', file=sys.stderr, flush=True)
            time.sleep(0.02)

    th = threading.Thread(target=watch, daemon=True)
    th.start()
    hp, ht, pid, _ = win32process.CreateProcess(None, subprocess.list2cmdline(cmd), None, None, True,
                                                win32con.CREATE_NO_WINDOW, None, a.cwd, si)
    try:
        root_process = psutil.Process(pid)
        tree.add(root_process)
    except psutil.NoSuchProcess:
        pass
    code = 1
    try:
        win32job.AssignProcessToJobObject(job, hp)
        rc = win32event.WaitForSingleObject(hp, int(a.timeout * 1000))
        if rc != win32event.WAIT_OBJECT_0:
            print(f'hidden-desktop: 시간 넘김 {a.timeout}s — 명령을 끝냄', file=sys.stderr, flush=True)
            win32job.TerminateJobObject(job, 124)
            win32event.WaitForSingleObject(hp, 5000)
            code = 124
        else:
            code = win32process.GetExitCodeProcess(hp)
    finally:
        stop.set()
        th.join(1)
        hp.Close(); ht.Close(); job.Close(); desk.CloseDesktop()
    if taken:
        print(f'hidden-desktop: 전경 빼앗김 {len(taken)}번 — 사용자 작업을 방해했을 수 있음', file=sys.stderr, flush=True)
        if code == 0:
            code = 97
    sys.exit(code)


if __name__ == '__main__':
    main()
