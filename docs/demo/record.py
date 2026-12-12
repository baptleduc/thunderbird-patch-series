#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Baptiste Le Duc <baptiste.leduc@etik.com>
"""Record docs/demo.gif: the extension in a real Thunderbird.

Thunderbird runs with a throwaway profile, holding only the made-up mailing
list of mailbox.js and the extension, on a virtual screen: a headless sway
running a rootful Xwayland. Nothing of your own profile or desktop is used or
shown.
"""

import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from Xlib import X, XK, display
from Xlib.ext import xtest

from thunderbird import profile

OUT = Path('docs/demo.gif')
W, H = 1100, 860
DPY = ':77'
# The toolbar of the message header, where the "Patch series" button is
BAR = H - 455
ROW = lambda i: 136 + 28 * i  # noqa: E731, row i of the message list

LAYOUT = {
    'messengerWindow': {'screenX': '0', 'screenY': '0', 'width': str(W),
                        'height': str(H), 'sizemode': 'normal'},
    'folderPaneBox': {'width': '165'},
    'messagepaneboxwrapper': {'collapsed': 'false', 'height': '449'},
    'columns': {'widths': 'subjectCol:432'},
}


class Screen:
    """The pointer and keyboard of the virtual screen, through XTEST"""

    def __init__(self, shots):
        self.d = display.Display(DPY)
        self.x, self.y = W - 40, H - 40
        self.shots, self.n = shots, 0

    def focus(self):
        # No window manager: X focus follows the pointer, and Thunderbird
        # closes its popups when the pointer moves into one. Give the main
        # window the focus for good.
        root = self.d.screen().root
        for w in root.query_tree().children:
            if w.get_attributes().map_state == X.IsViewable and w.get_geometry().width > 400:
                w.set_input_focus(X.RevertToParent, X.CurrentTime)
        self.d.sync()

    def move(self, x, y, steps=18):
        x0, y0 = self.x, self.y
        for i in range(1, steps + 1):
            t = i / steps
            t = t * t * (3 - 2 * t)  # ease in and out
            xtest.fake_input(self.d, X.MotionNotify,
                             x=round(x0 + (x - x0) * t), y=round(y0 + (y - y0) * t))
            self.d.sync()
            time.sleep(0.025)
        self.x, self.y = x, y

    def click(self, x, y, pause=0.3):
        self.move(x, y)
        time.sleep(pause)
        xtest.fake_input(self.d, X.ButtonPress, 1)
        xtest.fake_input(self.d, X.ButtonRelease, 1)
        self.d.sync()

    def drag(self, x1, y1, x2, y2):
        self.move(x1, y1, 4)
        xtest.fake_input(self.d, X.ButtonPress, 1)
        self.move(x2, y2)
        xtest.fake_input(self.d, X.ButtonRelease, 1)
        self.d.sync()

    def key(self, *names):
        codes = [self.d.keysym_to_keycode(XK.string_to_keysym(k)) for k in names]
        for c in codes:
            xtest.fake_input(self.d, X.KeyPress, c)
        for c in reversed(codes):
            xtest.fake_input(self.d, X.KeyRelease, c)
        self.d.sync()

    def wait(self, seconds, what=''):
        time.sleep(seconds)
        if self.shots:
            self.n += 1
            grab(self.shots / f'{self.n:02}-{what}.png')


def grab(png):
    subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-f', 'x11grab', '-draw_mouse', '1',
                    '-video_size', f'{W}x{H}', '-i', DPY, '-frames:v', '1', str(png)],
                   check=True)


def scenario(s):
    # Set up, not recorded: open the list, without threads, dates in full
    s.focus()
    s.click(59, 114)
    s.wait(1, 'folders')
    s.click(141, 203)
    s.wait(2, 'list')
    s.click(228, 106)  # threads off
    s.drag(977, 106, 890, 106)  # narrower Correspondents
    s.move(W - 40, H - 40)
    s.wait(1, 'ready')
    yield

    # The patches came in out of order: open patch 2/3
    s.wait(1.5)
    s.click(450, ROW(5))
    s.wait(1.2, 'patch2')
    # Patch series: the series in order, with its replies and reviews
    s.click(950, BAR, 0.5)
    s.wait(3, 'popup')
    # Open patch 1/3 from it
    s.move(700, BAR + 149)
    s.wait(0.6, 'hover')
    s.click(700, BAR + 149, 0.2)
    s.wait(1.5, 'patch1')
    # Then the last reply to patch 1/3, which is no longer unread after
    s.click(950, BAR, 0.5)
    s.wait(2, 'popup2')
    s.click(700, BAR + 242, 0.4)
    s.wait(1.5, 'reply')
    s.click(950, BAR, 0.5)
    s.wait(3, 'popup3')
    s.key('Escape')
    s.wait(1, 'end')


def main():
    shots = None
    if '--shots' in sys.argv:
        shots = Path(sys.argv[sys.argv.index('--shots') + 1])
        shots.mkdir(parents=True, exist_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix='patch-series-demo-'))
    run = tmp / 'run'
    run.mkdir(mode=0o700)
    profile(tmp / 'profile', layout=LAYOUT)
    (tmp / 'sway.conf').write_text('output HEADLESS-1 resolution 1280x900\n')
    env = dict(os.environ, XDG_RUNTIME_DIR=str(run), WLR_BACKENDS='headless',
               WLR_RENDERER='pixman', WLR_LIBINPUT_NO_DEVICES='1', TZ='UTC')
    for k in ('WAYLAND_DISPLAY', 'DISPLAY', 'SWAYSOCK'):
        env.pop(k, None)
    log = open(tmp / 'log', 'w')
    procs = []
    start = lambda cmd, **kw: procs.append(  # noqa: E731
        subprocess.Popen(cmd, env=env, stdout=log, stderr=log, **kw)) or procs[-1]
    try:
        start(['sway', '-c', str(tmp / 'sway.conf')])
        time.sleep(2)
        env['WAYLAND_DISPLAY'] = 'wayland-1'
        start(['Xwayland', DPY, '-geometry', f'{W}x{H}', '-noreset'])
        time.sleep(2)
        env.update(DISPLAY=DPY, MOZ_ENABLE_WAYLAND='0', GDK_BACKEND='x11')
        start(['thunderbird', '--no-remote', '--profile', str(tmp / 'profile')])
        time.sleep(12)

        s = Screen(shots)
        steps = scenario(s)
        next(steps)
        video = tmp / 'demo.mkv'
        rec = start(['ffmpeg', '-loglevel', 'error', '-f', 'x11grab', '-draw_mouse', '1',
                     '-framerate', '15', '-video_size', f'{W}x{H}', '-i', DPY,
                     '-c:v', 'libx264rgb', '-crf', '0', '-preset', 'ultrafast', str(video)],
                    stdin=subprocess.PIPE)
        next(steps, None)
        rec.communicate(b'q')
        subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-i', str(video), '-vf',
                        'fps=10,scale=880:-1:flags=lanczos,split[a][b];'
                        '[a]palettegen=stats_mode=diff[p];'
                        '[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle',
                        '-loop', '0', str(OUT)], check=True)
        print(f'{OUT}: {OUT.stat().st_size // 1024} KiB')
    finally:
        for p in reversed(procs):
            p.terminate()
        for p in reversed(procs):
            try:
                p.wait(10)
            except subprocess.TimeoutExpired:
                p.kill()
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == '__main__':
    main()
