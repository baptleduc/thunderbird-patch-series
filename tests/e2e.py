#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Baptiste Le Duc <baptiste.leduc@etik.com>
"""End-to-end tests: the extension in a real Thunderbird."""

import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

from thunderbird import profile


class Marionette:
    """The least of a Marionette client: commands as "length:json" packets"""

    def __init__(self, tb, profile, timeout=60):
        # With port 0, Marionette takes a free port and writes it there
        active = profile / 'MarionetteActivePort'
        deadline = time.time() + timeout
        while not active.exists():
            if tb.poll() is not None:
                raise RuntimeError(f'Thunderbird exited with {tb.returncode}')
            if time.time() > deadline:
                raise TimeoutError('Marionette did not start')
            time.sleep(0.5)
        self.sock = socket.create_connection(('127.0.0.1', int(active.read_text())),
                                             timeout=timeout)
        self.buf, self.id = b'', 0
        self.read()  # the greeting
        self.call('WebDriver:NewSession', {'capabilities': {}})
        self.call('Marionette:SetContext', {'value': 'chrome'})

    def recv(self):
        data = self.sock.recv(65536)
        if not data:
            raise ConnectionError('Marionette closed the connection')
        return data

    def read(self):
        while b':' not in self.buf:
            self.buf += self.recv()
        size, _, rest = self.buf.partition(b':')
        while len(rest) < int(size):
            rest += self.recv()
        self.buf = rest[int(size):]
        return json.loads(rest[:int(size)])

    def call(self, name, params):
        self.id += 1
        data = json.dumps([0, self.id, name, params]).encode()
        self.sock.sendall(b'%d:%s' % (len(data), data))
        _, _, error, result = self.read()
        if error:
            raise AssertionError(f"{error['error']}: {error['message']}\n{error.get('stacktrace', '')}")
        return result['value'] if isinstance(result, dict) and 'value' in result else result

    def js(self, script, *args):
        """Run an async function body in the main window; its result"""
        value = self.call('WebDriver:ExecuteAsyncScript', {
            'script': f'const [resolve] = [arguments[arguments.length - 1]];'
                      f'(async (...args) => {{ {script} }})(...arguments).then(resolve,'
                      f' e => resolve({{ error: String(e) + "\\n" + e.stack }}));',
            'args': list(args), 'scriptTimeout': 30000,
        })
        if isinstance(value, dict) and 'error' in value:
            raise AssertionError(value['error'])
        return value


# Helpers for the scripts run in the main window
HELPERS = '''
const { MailServices } = ChromeUtils.importESModule('resource:///modules/MailServices.sys.mjs');
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(f, what = f) {
  for (let i = 0; i < 100; i++, await sleep(100)) {
    const v = await f();
    if (v) return v;
  }
  throw new Error(`timed out: ${what}`);
}
const about3Pane = () => gTabmail.currentAbout3Pane;
const aboutMessage = () => about3Pane().messageBrowser.contentWindow;
const selected = () => about3Pane().gDBView.hdrForFirstSelectedMessage?.messageId;
const folder = () => MailServices.accounts.localFoldersServer.rootFolder.getChildNamed('net-dev');
// The document of the message displayed
const pane = () => aboutMessage().getMessagePaneBrowser().contentDocument;
const shown = msgid =>
  until(() => selected() === msgid && pane().readyState === 'complete',
        `${msgid} shown`);
async function open(msgid) {
  about3Pane().displayFolder(folder().URI);
  // The summary of the folder is out of date until Thunderbird has read the mbox
  const hdr = await until(() => {
    try {
      return folder().msgDatabase.getMsgHdrForMessageID(msgid);
    } catch {}
  }, `${msgid} in the folder`);
  about3Pane().threadTree.selectedIndex = about3Pane().gDBView.findIndexOfMsgHdr(hdr, true);
  await shown(msgid);
}
// Run code in the popup, a page of another process, through a frame script
function inPopup(browser, code) {
  return new Promise(resolve => {
    const mm = browser.messageManager;
    const name = `e2e-${Math.random()}`;
    mm.addMessageListener(name, function done(m) {
      mm.removeMessageListener(name, done);
      resolve(m.data);
    });
    mm.loadFrameScript(
      'data:,' + encodeURIComponent(`sendAsyncMessage(${JSON.stringify(name)}, (() => { ${code} })())`),
      false,
    );
  });
}
// The browser of the settings, in the Add-ons Manager
const settings = () =>
  gTabmail.currentTabInfo.browser?.contentDocument?.querySelector('inline-options-browser browser');
async function popup(code) {
  aboutMessage().document
    .getElementById('patch-series_etik_com-messageDisplayAction-toolbarbutton').click();
  const browser = await until(() => document.querySelector('.webextension-popup-browser'), 'popup');
  // Filled in once the series is found
  await until(() => inPopup(browser, 'return content.document.querySelector("li") !== null'),
              'popup filled');
  return inPopup(browser, code);
}
'''


class Thunderbird(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(tempfile.mkdtemp(prefix='patch-series-e2e-'))
        profile(cls.tmp / 'profile', {'marionette.port': 0})
        cls.log = open(cls.tmp / 'log', 'w')
        cls.start()

    @classmethod
    def start(cls):
        prof = cls.tmp / 'profile'
        # Written again once Marionette listens
        (prof / 'MarionetteActivePort').unlink(missing_ok=True)
        # Marionette may run scripts in the windows of Thunderbird itself
        env = dict(os.environ, MOZ_HEADLESS='1', MOZ_REMOTE_ALLOW_SYSTEM_ACCESS='1')
        cls.tb = subprocess.Popen(['thunderbird', '--headless', '--marionette',
                                   '--no-remote',
                                   '--profile', str(prof)], env=env, stdout=cls.log,
                                  stderr=subprocess.STDOUT)
        try:
            cls.m = Marionette(cls.tb, prof)
        except BaseException:
            cls.log.flush()
            print((cls.tmp / 'log').read_text(), file=sys.stderr)
            cls.tearDownClass()
            raise

    @classmethod
    def stop(cls):
        # Quit as a user would, so that Thunderbird saves the state of the profile
        try:
            cls.m.call('Marionette:Quit', {'flags': ['eAttemptQuit']})
            cls.tb.wait(30)
            return
        except Exception:
            pass
        cls.tb.terminate()
        try:
            cls.tb.wait(10)
        except subprocess.TimeoutExpired:
            cls.tb.kill()

    @classmethod
    def tearDownClass(cls):
        cls.stop()
        cls.log.close()
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def js(self, script, *args):
        return self.m.js(HELPERS + script, *args)

    def keys(self, *keys):
        down = [{'type': 'keyDown', 'value': k} for k in keys]
        up = [{'type': 'keyUp', 'value': k} for k in reversed(keys)]
        self.m.call('WebDriver:PerformActions',
                    {'actions': [{'type': 'key', 'id': 'kb', 'actions': down + up}]})
        self.m.call('WebDriver:ReleaseActions', {})

    def test_popup_shows_the_series_in_patch_order(self):
        text = self.js("""
            await open('b2@example.org');
            return popup('return content.document.body.innerText');""")
        patches = [line for line in text.splitlines() if line.startswith('[PATCH')]
        self.assertEqual(patches, [
            '[PATCH v3 0/3] net: add a fast path for small packets',
            '[PATCH v3 1/3] net: move the checksum out of the hot loop',
            '[PATCH v3 2/3] net: add the fast path',
            '[PATCH v3 3/3] net: test the fast path',
        ])
        self.assertIn('R-b: Carol Diaz', text)
        self.assertIn('A-b: Bob Keller (whole series)', text)
        self.assertIn('· 3/3 reviewed', text)

    def test_popup_opens_the_patch_clicked(self):
        self.assertEqual(self.js("""
            await open('b2@example.org');
            await popup(`[...content.document.querySelectorAll('li')]
              .find(li => li.textContent.startsWith('[PATCH v3 1/3]')).click()`);
            await shown('b1@example.org');
            return selected();"""), 'b1@example.org')

    def test_popup_has_the_focus_on_the_message_displayed(self):
        # Ready for the arrows and Enter, which the functional tests check: the
        # keys of Marionette, sent to the main window, do not reach the popup
        self.assertEqual(self.js("""
            await open('b2@example.org');
            return popup(`const d = content.document;
              const s = content.getComputedStyle(d.activeElement);
              return [d.hasFocus(), d.activeElement.classList.contains('current'),
                      // Its ring inside: around it, it covers half of the next row
                      parseFloat(s.outlineWidth) + parseFloat(s.outlineOffset) <= 0]`);"""),
            [True, True, True])

    def assertDiffColored(self):
        # The script colors the messages shown once the extension has started,
        # which may be after Marionette: show the message again until then
        self.assertTrue(self.js("""
            const span = await until(async () => {
              const span = pane().querySelector('.pd-addition');
              if (!span) {
                await open('b0@example.org');
                await open('b1@example.org');
              }
              return span;
            }, 'colored diff');
            return span.textContent.startsWith('+');"""))

    def test_diff_is_colored(self):
        self.assertDiffColored()

    def test_diff_is_colored_after_a_restart(self):
        self.stop()
        self.start()
        self.assertDiffColored()

    def test_keyboard_next_and_previous_patch(self):
        # WebDriver key codes
        alt, shift, down, up = '\ue00a', '\ue008', '\ue015', '\ue013'
        self.js("await open('b2@example.org');")
        # Each step waits for the message, as the next one starts from it
        for key, msgid in [(down, 'b3'), (up, 'b2'), (up, 'b1'), (up, 'b0')]:
            self.keys(alt, shift, key)
            self.js('await shown(args[0]);', f'{msgid}@example.org')

    def test_keyboard_shows_the_series(self):
        alt, shift = '\ue00a', '\ue008'
        self.js("await open('b2@example.org');")
        self.keys(alt, shift, 'p')
        self.assertIn('[PATCH v3 1/3]', self.js("""
            const browser = await until(() => document.querySelector('.webextension-popup-browser'),
                                        'popup');
            return until(() => inPopup(browser, 'return content.document.body.innerText')
                           .then(t => t.includes('[PATCH') && t), 'popup filled');"""))
        self.keys('\ue00c')

    def settings(self, code):
        """Run code in the settings page; its result"""
        return self.js('return inPopup(settings(), args[0]);', code)

    def until_settings(self, code, what):
        """Wait for code in the settings page to be true: the page handles the keys
        sent after Marionette returns"""
        self.js('await until(() => inPopup(settings(), args[0]), args[1]);', code, what)

    def open_settings(self):
        """Open the settings in the Add-ons Manager, once read; the theme shown"""
        self.js("""
            await until(() => WebExtensionPolicy.getByID('patch-series@etik.com'), 'extension');
            openAddonsMgr('addons://detail/patch-series%40etik.com/preferences');
            const browser = await until(settings, 'settings shown');
            await until(() => browser.currentURI.spec.startsWith('moz-extension:') &&
                              !browser.webProgress.isLoadingDocument, 'settings loaded');
            await until(() => inPopup(browser,
              'return content.document.getElementById("themeButton").textContent.length > 2'),
              'settings read');""")
        return self.settings('return content.document.getElementById("diffTheme").value')

    def open_themes(self):
        # A click of the mouse focuses the button before it opens the list
        self.settings('const b = content.document.getElementById("themeButton");'
                      'b.focus(); b.click()')
        # The keys go to the focused element of the window, the page's browser
        self.js("""settings().focus();
                  await until(() => inPopup(settings(),
                  'return content.document.activeElement?.id === "diffTheme"'), 'themes open');""")

    def test_settings_theme_saved_on_enter_only(self):
        # An open list of themes changes on each arrow key: previewed, saved on Enter
        down, enter, escape = '', '', ''
        theme = 'return content.document.getElementById("diffTheme").value'
        close = 'gTabmail.closeTab(gTabmail.currentTabInfo);'
        self.assertEqual(self.open_settings(), 'auto')
        self.open_themes()
        self.keys(down)
        self.keys(down)
        self.assertEqual(self.settings(theme), 'dark')
        self.keys(escape)
        self.assertEqual(self.settings(theme), 'auto', 'back to the saved theme')
        self.js(close)
        self.assertEqual(self.open_settings(), 'auto', 'not saved')

        self.open_themes()
        self.keys(down)
        self.keys(enter)
        # Not opened again by the Enter on its button, where the focus goes back
        self.js('await sleep(1000);')
        self.assertFalse(self.settings(
            'return content.document.getElementById("diffTheme").matches(":popover-open")'))
        self.js(close)
        self.assertEqual(self.open_settings(), 'light')
        self.js(close)

    def test_settings_size_of_the_text_under_the_minimum(self):
        # Zoomed as typed, under the minimum size of the fonts that a font-size keeps
        width = ('return content.document.getElementById("preview")'
                 '.getBoundingClientRect().width')
        zoom = 'return content.document.getElementById("textZoom").value'
        left = ('return content.document.activeElement.id !== "textZoom" && '
                'content.document.getElementById("textZoom").value')
        minimum = 'font.minimum-size.x-western'
        self.js('Services.prefs.setIntPref(args[0], 16);', minimum)
        try:
            self.open_settings()
            before = self.settings(width)
            self.settings('content.document.getElementById("textZoom").focus()')
            self.js('settings().focus();')
            # The arrows step from the 100 shown, not from the minimum of the field
            self.keys('\ue013')
            self.until_settings(f'{zoom} === "101"', 'stepped to 101')
            # Emptied then left, it takes 100 back and the arrows step from it again
            self.keys('\ue009', 'a')
            self.keys('\ue003')
            self.keys('\ue004')
            self.until_settings(f'{left} === "100"', 'left with 100')
            self.settings('content.document.getElementById("textZoom").focus()')
            self.keys('\ue013')
            self.until_settings(f'{zoom} === "101"', 'stepped to 101 again')
            self.keys('\ue009', 'a')
            for key in '50':
                self.keys(key)
            self.until_settings(f'{width} < {before * 0.7}', 'zoomed out')
            # Zoomed in, it does not cover the settings beside it
            self.keys('\ue009', 'a')
            for key in '300':
                self.keys(key)
            self.until_settings(
                'const d = content.document;'
                'return d.getElementById("themeButton").getBoundingClientRect().right <='
                ' d.getElementById("preview").getBoundingClientRect().left', 'beside the settings')
            self.js('gTabmail.closeTab(gTabmail.currentTabInfo);')
        finally:
            self.js('Services.prefs.clearUserPref(args[0]);', minimum)


if __name__ == '__main__':
    unittest.main()
