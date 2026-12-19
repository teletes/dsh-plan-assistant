"""Capture README screenshots of the Plan panel from the running DSH desktop window.

The script drives the real panel through UI Automation (finding the sidebar
entry, the tabs, the layout switch) and real mouse clicks, and captures the
window with PrintWindow, cropped to the panel. Nothing in the list is
modified. Chromium only renders while its window is in front, and real
clicks must never land on another application, so `wait-tour` runs the tour
only while the DSH window is the foreground window and the mouse is idle.

Usage (the DSH desktop app must be running):
  python testkit\readme-shots.py discover [out.txt]        dump the UIA tree
  python testkit\readme-shots.py tour [outdir]             tour the tabs now (DSH in front)
  python testkit\readme-shots.py wait-tour [outdir] [min]  wait until DSH is in front, then tour
  python testkit\readme-shots.py shot <out.png>            capture the panel as it is

Requires pywin32, Pillow and pywinauto (pip install pywinauto).
"""
import ctypes
import os
import sys
import time

import win32con
import win32gui
import win32ui
from PIL import Image
from pywinauto import Desktop

try:
    ctypes.windll.shcore.SetProcessDpiAwareness(2)  # physical pixels everywhere
except Exception:  # noqa: BLE001
    pass

TITLE = 'DeepSeek Harness'
TABS = ('今天', '日历', '计划', '全部', '统计')


class Reject(Exception):
    """The window is not in a state where the tour may run."""


def find_window():
    wins = [w for w in Desktop(backend='uia').windows() if TITLE in (w.window_text() or '')]
    return wins[0] if wins else None


def rect_of(elm):
    r = elm.rectangle()
    return (r.left, r.top, r.right, r.bottom)


def find_button(win, name, exact=True, within=None):
    """The first button whose name matches; with `within`, only one inside that rect
    (the sidebar's 计划 entry and the Plans tab share a name)."""
    for elm in win.descendants(control_type='Button'):
        try:
            text = elm.window_text()
            r = elm.rectangle()
        except Exception:  # noqa: BLE001
            continue
        if (text == name) if exact else (name in text):
            if within is not None and not (within[0] <= r.left and r.right <= within[2] and within[1] <= r.top and r.bottom <= within[3]):
                continue
            return elm
    return None


def click(win, name, exact=True, settle=0.9, within=None):
    """Real-click the first button whose name matches; None when absent."""
    elm = find_button(win, name, exact, within)
    if elm is None:
        return None
    elm.click_input()
    time.sleep(settle)
    return rect_of(elm)


def panel_rect(win):
    """The Plan panel's rectangle, or None when the panel is not open."""
    for elm in win.descendants(control_type='Group'):
        try:
            if elm.window_text() == '计划':
                return rect_of(elm)
        except Exception:  # noqa: BLE001
            continue
    return None


def capture(hwnd, path, rect=None):
    """PrintWindow the whole window into path, cropped to rect (physical pixels)."""
    left, top, right, bottom = win32gui.GetWindowRect(hwnd)
    width, height = right - left, bottom - top
    hwnd_dc = win32gui.GetWindowDC(hwnd)
    mfc_dc = win32ui.CreateDCFromHandle(hwnd_dc)
    save_dc = mfc_dc.CreateCompatibleDC()
    bitmap = win32ui.CreateBitmap()
    bitmap.CreateCompatibleBitmap(mfc_dc, width, height)
    save_dc.SelectObject(bitmap)
    ctypes.windll.user32.PrintWindow(hwnd, save_dc.GetSafeHdc(), 0x2)  # PW_RENDERFULLCONTENT
    info = bitmap.GetInfo()
    image = Image.frombuffer('RGB', (info['bmWidth'], info['bmHeight']), bitmap.GetBitmapBits(True), 'raw', 'BGRX', 0, 1)
    win32gui.DeleteObject(bitmap.GetHandle())
    save_dc.DeleteDC()
    mfc_dc.DeleteDC()
    win32gui.ReleaseDC(hwnd, hwnd_dc)
    if rect is not None:
        l, t, r, b = rect
        image = image.crop((max(0, l - left), max(0, t - top), min(width, r - left), min(height, b - top)))
    image.save(path, optimize=True)
    return image.size


def shot(hwnd, path, rect, width=1200):
    capture(hwnd, path, rect)
    image = Image.open(path)
    if image.width > width:
        image = image.resize((width, round(image.height * width / image.width)), Image.LANCZOS)
        image.save(path, optimize=True)
    return image.size, os.path.getsize(path)


def hero(hwnd, path, panel, width=1400):
    """Sidebar entry beside the panel: the sidebar's top (new-session button and
    the global-panels group) is placed next to the panel on the panel's own
    background, so the session list below never appears in the picture."""
    left, top, right, bottom = win32gui.GetWindowRect(hwnd)
    temp = path + '.full.png'
    capture(hwnd, temp)
    full = Image.open(temp)
    full.load()  # PIL reads lazily; the temp file cannot go until the pixels are in memory
    os.remove(temp)
    panel_image = full.crop((panel[0] - left, panel[1] - top, panel[2] - left, panel[3] - top))
    pr = panel[0] - left  # the panel's left edge, relative to the window
    side_top = panel[1] - top + 20
    side = full.crop((pr - 412, side_top, pr - 12, side_top + 455))
    gap = 24
    canvas = Image.new('RGB', (side.width + gap + panel_image.width, max(side.height, panel_image.height)), panel_image.getpixel((4, 4)))
    canvas.paste(side, (0, 0))
    canvas.paste(panel_image, (side.width + gap, 0))
    if canvas.width > width:
        canvas = canvas.resize((width, round(canvas.height * width / canvas.width)), Image.LANCZOS)
    canvas.save(path, optimize=True)
    return canvas.size, os.path.getsize(path)


def idle_seconds():
    class LastInput(ctypes.Structure):
        _fields_ = [('cbSize', ctypes.c_uint), ('dwTime', ctypes.c_uint)]
    info = LastInput(ctypes.sizeof(LastInput), 0)
    ctypes.windll.user32.GetLastInputInfo(ctypes.byref(info))
    return (ctypes.windll.kernel32.GetTickCount() - info.dwTime) / 1000


def in_front(hwnd):
    return win32gui.GetForegroundWindow() == hwnd


def tour(hwnd, win, out_dir):
    os.makedirs(out_dir, exist_ok=True)
    if not in_front(hwnd):
        raise Reject('DSH is not the foreground window')
    was_open = panel_rect(win) is not None and os.environ.get('PLAN_SHOTS_CLOSE') != '1'
    if not was_open:
        if click(win, '计划', settle=1.5) is None:
            raise Reject('sidebar entry 计划 not found')
    panel = panel_rect(win)
    if panel is None:
        raise Reject('panel did not open')
    results = {}

    def tab(name):
        for attempt in range(3):  # the tree lags a moment behind a tab switch
            if click(win, name, within=panel, settle=0.6) is not None:
                break
            time.sleep(1.0)
        else:
            raise Reject('tab not found: ' + name)
        if not in_front(hwnd):
            raise Reject('DSH lost the foreground')

    def day(prefix):
        for elm in win.descendants(control_type='Button'):
            try:
                if elm.window_text().startswith(prefix):
                    elm.click_input()
                    time.sleep(0.8)
                    return
            except Exception:  # noqa: BLE001
                continue

    # Tomorrow: the example items live there and the day is still ahead of us.
    tab('今天')
    day('周日 12/20')
    click(win, '时间轴', settle=0.8)
    results['today-timeline'] = shot(hwnd, os.path.join(out_dir, 'today-timeline.png'), panel)
    click(win, '四象限', settle=0.8)
    results['today-quadrant'] = shot(hwnd, os.path.join(out_dir, 'today-quadrant.png'), panel)
    click(win, '时间轴', settle=0.4)
    tab('日历')
    results['calendar'] = shot(hwnd, os.path.join(out_dir, 'calendar.png'), panel)
    tab('计划')
    click(win, '统计演示计划', exact=False, settle=0.8, within=panel)  # expand the example plan's steps
    results['plans'] = shot(hwnd, os.path.join(out_dir, 'plans.png'), panel)
    tab('全部')
    results['all'] = shot(hwnd, os.path.join(out_dir, 'all.png'), panel)
    tab('统计')
    results['stats'] = shot(hwnd, os.path.join(out_dir, 'stats.png'), panel)
    # The sidebar entry and the panel together, for the top of the README.
    tab('今天')
    day('周六 12/19')
    results['hero'] = hero(hwnd, os.path.join(out_dir, 'hero.png'), panel)

    # Leave the panel as it was: Today, today, quadrant layout; back to the chat.
    click(win, '四象限', settle=0.4)
    if not was_open:
        for elm in win.descendants(control_type='TreeItem'):
            try:
                if elm.window_text().startswith('进行中'):
                    elm.click_input()
                    break
            except Exception:  # noqa: BLE001
                continue
    for name, info in results.items():
        print(name, info, flush=True)
    return 0


def wait_tour(hwnd, win, out_dir, minutes):
    deadline = time.time() + minutes * 60
    print(f'waiting up to {minutes} min for DSH to be in front with the mouse idle', flush=True)
    while time.time() < deadline:
        if in_front(hwnd) and idle_seconds() >= 4:
            try:
                return tour(hwnd, win, out_dir)
            except Reject as error:
                print('tour postponed:', error, flush=True)
                time.sleep(3)
        time.sleep(2)
    print('timed out', flush=True)
    return 2


def walk(elm, depth, out, max_depth=14):
    if depth > max_depth:
        return
    try:
        name = elm.window_text()
        ctype = elm.element_info.control_type
        rect = elm.rectangle()
        auto = elm.element_info.automation_id
    except Exception:  # noqa: BLE001
        return
    if name or ctype in ('Button', 'TabItem', 'ListItem', 'Edit', 'CheckBox', 'Custom'):
        out.append(f"{'  ' * depth}{ctype} name={name!r} auto={auto!r} rect=({rect.left},{rect.top},{rect.right},{rect.bottom})")
    for child in elm.children():
        walk(child, depth + 1, out, max_depth)


def dump(win, out_path):
    out = []
    walk(win, 0, out)
    text = '\n'.join(out)
    if out_path:
        with open(out_path, 'w', encoding='utf-8') as fh:
            fh.write(text)
        print('lines:', len(out), '->', out_path)
    else:
        print(text)


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else 'discover'
    win = find_window()
    if win is None:
        print('window not found')
        return 1
    hwnd = win.handle
    if cmd == 'discover':
        dump(win, sys.argv[2] if len(sys.argv) > 2 else None)
    elif cmd == 'tour':
        return tour(hwnd, win, sys.argv[2] if len(sys.argv) > 2 else 'docs/screenshots')
    elif cmd == 'wait-tour':
        out_dir = sys.argv[2] if len(sys.argv) > 2 else 'docs/screenshots'
        minutes = int(sys.argv[3]) if len(sys.argv) > 3 else 180
        return wait_tour(hwnd, win, out_dir, minutes)
    elif cmd == 'shot':
        print(capture(hwnd, sys.argv[2], panel_rect(win)))
    return 0


if __name__ == '__main__':
    sys.exit(main())
