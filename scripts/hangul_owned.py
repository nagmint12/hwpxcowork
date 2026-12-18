"""[hwpx-cowork] 2026-12-10 제품이 쓰는 숨은 한/글 소유 도우미(서식 점검의 한/글 대조 — scripts/format-check-hangul.py 가 runpy 로 읽는다).

tests/helpers/hangul_com.py 의 owned_hwp·find_security_module 과 같은 내용이다(제품 코드가 tests/ 를 읽지 않게 옮겨 둔 것 —
시험 쪽 파일은 시험이 그대로 쓴다). 새로 띄운 자기 한/글만 Job 에 넣어 끝내고, 확인 창을 끄고 파일 접근 보안 모듈을 등록한다.
"""
from contextlib import contextmanager
from pathlib import Path
import threading
import time


def find_security_module():
    """Use an explicitly installed Automation module; never disable global checks."""
    import winreg
    names = ['HwpxCoworkFilePathCheck', 'FilePathCheckerModuleExample', 'FilePathCheckerModule']
    for view in [winreg.KEY_WOW64_32KEY, winreg.KEY_WOW64_64KEY]:
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r'Software\HNC\HwpAutomation\Modules', 0, winreg.KEY_READ | view) as key:
                for name in names:
                    try:
                        path, kind = winreg.QueryValueEx(key, name)
                        if kind == winreg.REG_SZ and Path(path).is_file():
                            return name
                    except OSError:
                        pass
        except OSError:
            pass
    return None


# [hwpx-cowork] 2026-12-10 사용자 지시 — 숨은 한/글도 보통으로 띄우면 전경 창(키보드 포커스)을 순간 가져가 사용자 작업을 방해한다.
# 새 한/글은 늘 보이지 않는 별도 Windows 데스크톱(WinSta0\\HwpxCoworkHidden)에 띄운다: COM 이 띄우는 Hwp.exe 는 DispatchEx 를 부른
# 스레드의 데스크톱에 생기므로, 창이 없는 새 스레드를 그 데스크톱으로 옮겨 거기서 DispatchEx 하고 그 객체를 부른 스레드로 넘긴다
# (pythoncom 을 들여온 스레드는 SetThreadDesktop 이 막힌다 — 오류 170). 그 데스크톱의 창은 사용자 화면에 나오지 않고 입력을 받지도
# 빼앗지도 않는다. 사람이 일부러 보며 고칠 때만(사용자 허락) HWPX_HANGUL_DESKTOP=user 로 예전처럼 이 데스크톱에 띄운다.
HIDDEN_DESKTOP = 'HwpxCoworkHidden'


def open_hidden_desktop():
    """별도 데스크톱 손잡이(한/글을 끝낸 뒤 CloseDesktop). HWPX_HANGUL_DESKTOP=user 면 None."""
    import os
    import win32con
    import win32service
    if os.environ.get('HWPX_HANGUL_DESKTOP', '').strip().lower() == 'user':
        return None
    return win32service.CreateDesktop(HIDDEN_DESKTOP, 0, win32con.GENERIC_ALL, None)


def dispatch_hidden(progid='HWPFrame.HwpObject', desk=None):
    """새 한/글 COM 객체를 desk(별도 데스크톱)에 띄워 이 스레드에서 쓸 수 있게 돌려준다. desk 가 None 이면 이 스레드에서 바로."""
    import pythoncom
    import win32com.client
    if desk is None:
        return win32com.client.DispatchEx(progid, clsctx=pythoncom.CLSCTX_LOCAL_SERVER)
    box = {}

    def make():
        try:
            desk.SetThreadDesktop()
            pythoncom.CoInitializeEx(pythoncom.COINIT_APARTMENTTHREADED)
            try:
                obj = win32com.client.DispatchEx(progid, clsctx=pythoncom.CLSCTX_LOCAL_SERVER)
                box['stream'] = pythoncom.CoMarshalInterThreadInterfaceInStream(pythoncom.IID_IDispatch, obj._oleobj_)
                obj = None
            finally:
                pythoncom.CoUninitialize()
        except BaseException as error:  # noqa: BLE001 — 부른 스레드에서 다시 던진다(0x80080005 다시 시도 포함)
            box['error'] = error

    worker = threading.Thread(target=make, name='hwpx-hidden-desktop-dispatch', daemon=True)
    worker.start()
    worker.join()
    if 'error' in box:
        raise box['error']
    return win32com.client.Dispatch(pythoncom.CoGetInterfaceAndReleaseStream(box['stream'], pythoncom.IID_IDispatch))


@contextmanager
def owned_hwp(result):
    import psutil
    import pythoncom
    import win32api
    import win32com.client
    import win32con
    import win32event
    import win32job
    import win32process

    hwp = window = None
    owned = False
    desk = open_hidden_desktop()
    result['hwp_desktop'] = HIDDEN_DESKTOP if desk is not None else 'user'
    job = win32job.CreateJobObject(None, '')
    limits = win32job.QueryInformationJobObject(job, win32job.JobObjectExtendedLimitInformation)
    limits['BasicLimitInformation']['LimitFlags'] = win32job.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    win32job.SetInformationJobObject(job, win32job.JobObjectExtendedLimitInformation, limits)
    pythoncom.CoInitializeEx(pythoncom.COINIT_APARTMENTTHREADED)
    try:
        mutex = win32event.CreateMutex(None, False, r'Local\HwpxCoworkHancomAutomationStart')
        locked = False
        try:
            status = win32event.WaitForSingleObject(mutex, 60000)
            if status not in (win32event.WAIT_OBJECT_0, win32event.WAIT_ABANDONED):
                raise TimeoutError('한/글 COM 시작 차례를 60초 안에 얻지 못했습니다')
            locked = True
            for attempt in range(1, 4):
                before = {p.pid for p in psutil.process_iter(['name'])
                          if (p.info.get('name') or '').lower() == 'hwp.exe'}
                result['hwp_start_attempts'] = attempt
                try:
                    hwp = dispatch_hidden('HWPFrame.HwpObject', desk)
                    break
                except pythoncom.com_error as error:
                    if (error.hresult & 0xFFFFFFFF) != 0x80080005 or attempt == 3:
                        raise
                    result.setdefault('hwp_start_retries', []).append(hex(error.hresult & 0xFFFFFFFF))
                    time.sleep(2 * attempt)
            window = hwp.XHwpWindows.Item(0)
            pid = win32process.GetWindowThreadProcessId(int(window.WindowHandle))[1]
            if pid in before or psutil.Process(pid).name().lower() != 'hwp.exe':
                raise RuntimeError(f'시험이 새로 만든 한/글인지 확인하지 못했습니다(PID {pid})')
            handle = win32api.OpenProcess(win32con.PROCESS_SET_QUOTA | win32con.PROCESS_TERMINATE, False, pid)
            try:
                win32job.AssignProcessToJobObject(job, handle)
            finally:
                handle.Close()
            owned = True
            result['hwp_pid'] = pid
            result['hwp_version'] = str(hwp.Version)
            window.Visible = False
            hwp.SetMessageBoxMode(0x00011011)
            module_name = find_security_module()
            if not module_name:
                raise RuntimeError('한/글 Automation 파일 접근 보안 모듈이 없습니다. HKCU\\Software\\HNC\\HwpAutomation\\Modules 등록을 확인하세요')
            result['security_module'] = module_name
            result['security_registered'] = bool(hwp.RegisterModule('FilePathCheckDLL', module_name))
            if not result['security_registered']:
                raise RuntimeError(f'FilePathCheckDLL 등록 실패: {module_name}. 승인창을 띄우지 않도록 파일을 열지 않았습니다')
        finally:
            if locked:
                win32event.ReleaseMutex(mutex)
            mutex.Close()
        yield hwp
    finally:
        if owned:
            # Quit가 멈춰도 소유한 Job의 한/글만 종료한다. 다른 시험의 새 PID는 건드리지 않는다.
            finished = threading.Event()
            def deadline():
                if not finished.wait(8):
                    result['forced_hwp_cleanup'] = True
                    win32job.TerminateJobObject(job, 1)
            watch = threading.Thread(target=deadline, daemon=True)
            watch.start()
            try:
                try:
                    hwp.Clear(1)
                except Exception:
                    pass
                try:
                    hwp.Quit()
                except Exception:
                    pass
            finally:
                finished.set()
                watch.join(1)
        window = hwp = None
        job.Close()
        if desk is not None:
            try:
                desk.CloseDesktop()
            except Exception:
                pass
        pythoncom.CoUninitialize()
