#!/usr/bin/env python3
"""Render the UI in WebKitGTK -- the engine the Tauri shell is on Linux -- and
check what came out.

Chromium is not the target that breaks. The desktop app draws with
WebKitGTK, which disagrees with Chromium about enough small things (a <button>
as a flex container, an inline <img> in a grid cell, what an emoji font
covers) that "it looks right in `make dev`" says little about the window
people use. So this loads `ui/dist` against the mock backend in WebKit2GTK
4.1 -- the exact library Tauri links -- walks a few screens, and asserts on
the finished layout from inside the page:

- every custom element and icon has a real, positive size;
- nothing scrolls sideways that should not;
- every <img> decoded (naturalWidth > 0), which is how a data URL WebKit
  refused to draw shows up;
- the scenario's own checks (below).

It needs no display: GTK's broadway backend is a display server with no
screen. Broadway reports -1 DPI, which WebKit turns into a negative
devicePixelRatio and every length into nonsense, so the resolution is pinned
to 96 before the window exists.

    python3 tools/smoke-webkit.py [--shots DIR] [--edition plain|eesti] [ui/dist]

`--edition` says which product the dist was built as (`make build` or
`make build-eesti`): both run every screen below, and each adds its own -- the
Estonian edition's welcome screen, sign-in, profile sheet and presence gate,
or the plain edition's proof that none of those appear.

Needs python-gobject, webkit2gtk-4.1 and broadwayd (gtk3).
"""
import atexit
import gc
import http.server
import json
import os
import pathlib
import socket
import subprocess
import sys
import threading
import time

args = sys.argv[1:]
shots = None
if '--shots' in args:
    i = args.index('--shots')
    shots = pathlib.Path(args[i + 1])
    shots.mkdir(parents=True, exist_ok=True)
    del args[i:i + 2]
edition = 'plain'
if '--edition' in args:
    i = args.index('--edition')
    edition = args[i + 1]
    del args[i:i + 2]
if edition not in ('plain', 'eesti'):
    sys.exit(f'--edition is plain or eesti, not {edition}')
# --lang XX renders the screens in that language pack: a user script stores the
# pick before the page's own scripts run, the way Preferences would have. The
# checks that read English words off the screen are skipped then; what is being
# looked at is the layout under longer words and another alphabet.
lang = None
if '--lang' in args:
    i = args.index('--lang')
    lang = args[i + 1]
    del args[i:i + 2]
root = pathlib.Path(args[0] if args else 'ui/dist').resolve()
if not (root / 'index.html').exists():
    sys.exit(f'{root}/index.html is missing; run `make build` first')

# -- a display with no screen ---------------------------------------------------

def free_display() -> int:
    for n in range(20, 60):
        with socket.socket() as s:
            if s.connect_ex(('127.0.0.1', 8080 + n)) != 0:
                return n
    sys.exit('no free broadway display')

display = free_display()
broadway = subprocess.Popen(['broadwayd', f':{display}'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
# Gone with this process however it ends: a run that aborted used to leave
# its broadwayd behind, and the next run's free_display skipped past it.
def stop_broadway():
    broadway.kill()
    # And gone, not merely dying: a run started right after this one picks
    # its display by the port, and a port a corpse still holds is not free.
    try:
        broadway.wait(timeout=5)
    except subprocess.TimeoutExpired:
        pass


atexit.register(stop_broadway)
# Until the display answers: half a second was enough on an idle machine and
# not under load, where Gtk.init then aborted the whole run before the first
# screen (a core dump with nothing printed).
for _ in range(100):
    with socket.socket() as s:
        if s.connect_ex(('127.0.0.1', 8080 + display)) == 0:
            break
    time.sleep(0.1)
else:
    sys.exit(f'broadwayd :{display} did not come up')
os.environ['GDK_BACKEND'] = 'broadway'
os.environ['BROADWAY_DISPLAY'] = f':{display}'

# -- the page, served over http as the shell serves it over tauri:// ------------

class Quiet(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(root), **kw)

    def log_message(self, *a):
        pass

Quiet.extensions_map['.js'] = 'text/javascript'
server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Quiet)
threading.Thread(target=server.serve_forever, daemon=True).start()
# `quiet`: the mock's timed script off (boot.ts), so nothing arrives, rings or
# opens a sheet by itself while a check runs; the screens that want such an
# event ask the mock for it (`anotherim.backend.notify('mock', ...)`).
base = f'http://127.0.0.1:{server.server_address[1]}/?backend=mock&quiet'

import gi  # noqa: E402  (after GDK_BACKEND is set)

gi.require_version('Gtk', '3.0')
gi.require_version('Gdk', '3.0')
gi.require_version('WebKit2', '4.1')
from gi.repository import Gdk, GLib, Gtk, WebKit2  # noqa: E402

Gtk.init([])
# The cycle collector runs on whichever thread allocates, and here that can be
# the file server's: it once finalised a finished screen's WebView there and
# WebKit, which insists on its main thread, aborted the whole run (a core
# dump between screens, or at exit). So no automatic collection; every screen
# collects on the main thread once its window is gone (run_screen).
gc.disable()
Gtk.Settings.get_default().set_property('gtk-xft-dpi', 96 * 1024)
Gdk.Screen.get_default().set_resolution(96.0)

# -- what is checked -------------------------------------------------------------

# Collects, from every shadow root, the facts the checks below are about.
PROBE = r"""
(() => {
    const out = { dpr: devicePixelRatio, width: innerWidth, bad: [], imgs: [], icons: 0, overflow: [] };
    const walk = (root) => {
        for (const el of root.querySelectorAll('*')) {
            const tag = el.tagName.toLowerCase();
            const cs = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            if (r.width < 0 || r.height < 0) out.bad.push(`${tag} ${r.width}x${r.height}`);
            if (tag.includes('-') && cs.display !== 'none' && el.offsetParent !== null && (r.width === 0 || r.height === 0))
                out.bad.push(`${tag} has no size`);
            if (tag === 'img' && cs.display !== 'none')
                out.imgs.push({ ok: el.complete && el.naturalWidth > 0, src: (el.getAttribute('src') || '').slice(0, 40) });
            // An <svg> has no offsetParent, so an icon inside a hidden subtree
            // (the list at phone width) is told apart by having no boxes.
            if (tag === 'svg' && el.classList.contains('icon') && el.getClientRects().length) {
                out.icons++;
                if (r.width <= 0) out.bad.push('icon without a size: ' + (el.getAttribute('data-icon') || '?') + ' in ' + (el.getRootNode().host ? el.getRootNode().host.tagName.toLowerCase() : 'document'));
            }
            // Text that should ellipsise but spills out of its box instead.
            if (cs.textOverflow === 'ellipsis' && cs.display.startsWith('inline') && el.textContent.trim())
                out.overflow.push(`${tag}.${el.className} is inline, so its ellipsis never applies`);
            if (el.shadowRoot) walk(el.shadowRoot);
        }
    };
    walk(document);
    out.pageScrollsSideways = document.scrollingElement.scrollWidth > innerWidth + 1;
    return JSON.stringify(out);
})()
"""

# The screens: (name, width, height, steps[, query]). A step is JS run in the
# page (then 600ms to settle; "" just waits), or (label, js) for a check that
# must evaluate to true. `query` is added to the mock's URL, to start it
# somewhere else -- behind the storage gate, say.
SHELL = "document.querySelector('aim-app-shell').shadowRoot"
LIST = f"{SHELL}.querySelector('aim-chat-list').shadowRoot"
OVERLAYS = f"{SHELL}.querySelector('aim-overlays').shadowRoot"
ACCOUNT_SHEET = f"{OVERLAYS}.querySelector('aim-account-settings').shadowRoot"
TRUST = f"{ACCOUNT_SHEET}.querySelector('aim-trust-list').shadowRoot"
PREFS = f"{OVERLAYS}.querySelector('aim-preferences').shadowRoot"
PICKER = f"{PREFS}.querySelector('aim-palette-picker').shadowRoot"
PIN_SHEET = f"{OVERLAYS}.querySelector('aim-pin-setup').shadowRoot"
GATE = f"{SHELL}.querySelector('aim-storage-gate').shadowRoot"
ADD = f"{SHELL}.querySelector('aim-add-account').shadowRoot"
CHAT = f"{SHELL}.querySelector('aim-chat-view').shadowRoot"
ROWS = f"[...{CHAT}.querySelectorAll('aim-message-row')]"
OPEN_PAVEL = f"{LIST}.querySelectorAll('li button')[0].click()"
# The row that carries XEP-0393 spans, and a right-click on the newest bubble.
MARKUP_ROW = f"{ROWS}.find((r) => r.shadowRoot.querySelector('.m-bold'))"
MENU_ON_LAST = (f"{ROWS}.filter((r) => r.message && !r.message.retracted).at(-2).shadowRoot.querySelector('.bubble')"
                ".dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, composed: true, clientX: 700, clientY: 420}))")
DRAFTS = "anotherim.store.feature('drafts')"
REQUESTS = f"{LIST}.querySelector('aim-requests-card').shadowRoot"
HITS = f"{LIST}.querySelector('aim-message-hits').shadowRoot"


def sheet(tag):
    """The shadow root of the sheet element `tag` on top of the overlays."""
    return f"{OVERLAYS}.querySelector('{tag}').shadowRoot"


CALLHOST = f"{SHELL}.querySelector('aim-call-host').shadowRoot"
CALLVIEW = f"{OVERLAYS}.querySelector('[data-kind=call] aim-call-view').shadowRoot"
SCREENS = [
    ('chat list', 1100, 720, [
        ('five rows, the channel among them', f"{LIST}.querySelectorAll('li').length === 5"),
        ('the channel wears its badge', f"{LIST}.querySelectorAll('li .kind').length === 1"),
        ('the preview sits under the name, not beside it', f"(() => {{ const r = {LIST}.querySelector('li .who'); const n = r.querySelector('.name').getBoundingClientRect(); const p = r.querySelector('.preview').getBoundingClientRect(); return p.top >= n.bottom - 1; }})()"),
        ('the list does not scroll sideways', f"{LIST}.querySelector('ul').scrollWidth <= {LIST}.querySelector('ul').clientWidth + 1"),
    ]),
    ('room', 1100, 720, [
        f"{LIST}.querySelectorAll('li button')[1].click()",
        ('messages drawn', f"{SHELL}.querySelector('aim-chat-view').shadowRoot.querySelectorAll('aim-message-row').length > 0"),
    ]),
    ('menu', 1100, 720, [
        f"{LIST}.querySelectorAll('li button')[0].dispatchEvent(new MouseEvent('contextmenu', {{bubbles: true, composed: true, clientX: 1050, clientY: 700}}))",
        ('the row menu opens with its entries', f"{OVERLAYS}.querySelectorAll('.menu button.item').length >= 2"),
        ('and stays on screen at the corner', f"(() => {{ const r = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(); return r.right <= innerWidth && r.bottom <= innerHeight && r.left >= 0; }})()"),
    ]),
    ('dialog', 1100, 720, [
        "anotherim.store.ui.prompt({ title: 'Rename', label: 'Name', value: 'Pavel' })",
        ('the prompt has its field, filled', f"{OVERLAYS}.querySelector('.dialog input').value === 'Pavel'"),
        ('and its field has the focus', f"{OVERLAYS}.activeElement === {OVERLAYS}.querySelector('.dialog input')"),
    ]),
    ('room paging', 1100, 720, [
        f"{LIST}.querySelectorAll('li button')[1].click()",
        ('a room opens at its newest message', f"(() => {{ const e = {CHAT}.querySelector('.scroll'); return e.scrollHeight - e.scrollTop - e.clientHeight < 40; }})()"),
        f"{CHAT}.querySelector('.scroll').scrollTop = 0",
        ('scrolling to the top pages older rows in', f"{ROWS}.length > 50"),
        ('and the row read before stays in view', f"{CHAT}.querySelector('.scroll').scrollTop > 0"),
        ('the way back to the latest is offered', f"!!{CHAT}.querySelector('.latest')"),
    ]),
    ('chat wallpaper', 1100, 720, [
        OPEN_PAVEL,
        ('the pattern is behind the conversation by default', f"{CHAT}.querySelector('.wallpaper').dataset.kind === 'pattern'"),
        ('drawn in the palette\'s fill, under the rows', f"(() => {{ const p = {CHAT}.querySelector('.wallpaper'); const cs = getComputedStyle(p); return cs.backgroundColor === getComputedStyle(document.documentElement).getPropertyValue('--wallpaper-fill').trim().replace(/^#(..)(..)(..)$/, (_, r, g, b) => `rgb(${{parseInt(r, 16)}}, ${{parseInt(g, 16)}}, ${{parseInt(b, 16)}})`) && cs.zIndex === '-1'; }})()"),
        ('and its drawing is a mask, tiled', f"(() => {{ const cs = getComputedStyle({CHAT}.querySelector('.wallpaper'), '::after'); const mask = cs.webkitMaskImage || cs.maskImage; return /url\\(/.test(mask) && (cs.webkitMaskSize || cs.maskSize) === '600px 600px'; }})()"),
        "localStorage.setItem('anotherim.wallpaper', 'plain')",
    ]),
    ('chat markup', 1100, 720, [
        OPEN_PAVEL,
        ('the styled message draws its spans', f"!!{MARKUP_ROW}"),
        ('bold lands on the word, counted in code points', f"{MARKUP_ROW}.shadowRoot.querySelector('.m-bold').textContent === 'bold'"),
        ('monospace too', f"{MARKUP_ROW}.shadowRoot.querySelector('.m-monospace').textContent === 'code'"),
        ('a forward says where from', f"{ROWS}.some((r) => (r.shadowRoot.querySelector('.forwarded') || {{}}).textContent?.includes('Forwarded from mira@example.org'))"),
        ('a reply carries its quote', f"{ROWS}.some((r) => r.shadowRoot.querySelector('.quote .who')?.textContent === 'You')"),
        ('bubble avatars are drawn', f"{ROWS}.some((r) => r.shadowRoot.querySelector('.gutter aim-avatar'))"),
    ]),
    ('message menu', 1100, 720, [
        OPEN_PAVEL,
        MENU_ON_LAST,
        ('the menu opens with Reply and View XML', f"(() => {{ const t = [...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()); return t.includes('Reply') && t.includes('View XML'); }})()"),
        ('and the reaction bar above it', f"{OVERLAYS}.querySelectorAll('.quick button').length === 6"),
        ('and stays on screen', f"(() => {{ const r = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(); return r.bottom <= innerHeight && r.right <= innerWidth; }})()"),
    ]),
    ('reply banner', 1100, 720, [
        OPEN_PAVEL,
        MENU_ON_LAST,
        f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].find((b) => b.textContent.trim() === 'Reply').click()",
        ('the composer shows who is being answered', f"{CHAT}.querySelector('aim-composer').shadowRoot.querySelector('.banner strong').textContent.startsWith('Reply to')"),
        ('with one line of the target, cut short', f"(() => {{ const b = {CHAT}.querySelector('aim-composer').shadowRoot.querySelector('.banner span'); return b && b.scrollWidth >= b.clientWidth; }})()"),
    ]),
    ('search bar', 1100, 720, [
        OPEN_PAVEL,
        f"{CHAT}.querySelector('button[title=\"Search this chat\"]').click()",
        f"(() => {{ const i = {CHAT}.querySelector('aim-chat-search-bar').shadowRoot.querySelector('input'); i.value = 'the'; i.dispatchEvent(new Event('input')); }})()",
        ('the bar replaces the header, with a counter', f"/^\\d+\\/\\d+\\+?$/.test({CHAT}.querySelector('aim-chat-search-bar').shadowRoot.querySelector('.count').textContent.trim())"),
        ('the Server leg is offered', f"!!{CHAT}.querySelector('aim-chat-search-bar').shadowRoot.querySelector('.server')"),
        ('the hit wears its marks', f"{ROWS}.some((r) => r.shadowRoot.querySelector('.m-match'))"),
    ]),
    ('selection', 1100, 720, [
        OPEN_PAVEL,
        f"anotherim.store.feature('selection').toggle(anotherim.store.state.messages[0])",
        ('the header counts the selection', f"{CHAT}.querySelector('header .count').textContent.trim() === '1 selected'"),
    ]),
    ('tray', 1100, 720, [
        OPEN_PAVEL,
        f"{DRAFTS}.attach('ann@another.im', 'pavel@another.im', [new File(['x'], 'a-rather-long-file-name.pdf', {{type: 'application/pdf'}})])",
        ('the queued file sits over the field', f"{CHAT}.querySelector('aim-composer').shadowRoot.querySelectorAll('.tray .tile').length === 1"),
        ('the padlock is drawn for a 1:1', f"!!{CHAT}.querySelector('aim-composer').shadowRoot.querySelector('.lock')"),
    ]),
    ('forward sheet', 1100, 720, [
        "anotherim.store.openChat('pavel@another.im')",
        "anotherim.store.ui.open('forward', { acc: 'ann@another.im', chat: 'pavel@another.im', timestamp: (anotherim.store.state.messages[0] || { timestamp: 1 }).timestamp })",
        ('Saved messages first, then every other chat', f"(() => {{ const r = [...{sheet('aim-chat-picker')}.querySelectorAll('.picker-row')]; return r.length === anotherim.store.state.chats.filter((c) => c.jid !== 'pavel@another.im').length + 1 && r[0].querySelector('.name').textContent === 'Saved messages' && !r.some((b) => b.dataset.jid === 'pavel@another.im'); }})()"),
        ('one account in the row, ringed', f"(() => {{ const a = {sheet('aim-chat-picker')}.querySelectorAll('.picker-account'); return a.length === 1 && a[0].getAttribute('aria-pressed') === 'true' && a[0].querySelector('aim-avatar').getBoundingClientRect().width === 52; }})()"),
        ('the card is 560 wide and 80% high', f"(() => {{ const c = {sheet('aim-chat-picker')}.querySelector('aim-sheet').shadowRoot.querySelector('.card').getBoundingClientRect(); return Math.round(c.width) === 560 && Math.abs(c.height - (innerHeight - 48) * 0.8) < 2; }})()"),
        ('Select chats waits, disabled, along the bottom', f"(() => {{ const b = {sheet('aim-chat-picker')}.querySelector('.picker-action'); const c = {sheet('aim-chat-picker')}.querySelector('aim-sheet').shadowRoot.querySelector('.card').getBoundingClientRect(); return b.disabled && b.textContent.trim() === 'Select chats' && b.getBoundingClientRect().width > c.width - 60; }})()"),
        f"{sheet('aim-chat-picker')}.querySelectorAll('.picker-row')[1].click()",
        f"{sheet('aim-chat-picker')}.querySelectorAll('.picker-row')[2].click()",
        ('two ticked, and the button counts them', f"(() => {{ const s = {sheet('aim-chat-picker')}; return s.querySelectorAll('.picker-row[aria-pressed=true]').length === 2 && s.querySelector('.picker-action').textContent.trim() === 'Send to 2 chats' && !s.querySelector('.picker-action').disabled; }})()"),
        ('the checks are round and the ticked ones filled', f"(() => {{ const c = [...{sheet('aim-chat-picker')}.querySelectorAll('.picker-check')]; return c.every((e) => Math.round(e.getBoundingClientRect().width) === 22) && c.slice(1, 3).every((e) => getComputedStyle(e).backgroundColor !== 'rgba(0, 0, 0, 0)'); }})()"),
    ]),
    ('forward sheet phone', 380, 720, [
        "anotherim.store.openChat('pavel@another.im')",
        "anotherim.store.ui.open('forward', { acc: 'ann@another.im', chat: 'pavel@another.im', timestamp: (anotherim.store.state.messages[0] || { timestamp: 1 }).timestamp })",
        ('the picker takes the whole window', f"(() => {{ const c = {sheet('aim-chat-picker')}.querySelector('aim-sheet').shadowRoot.querySelector('.card').getBoundingClientRect(); return c.width === innerWidth && c.height === innerHeight; }})()"),
        ('the rows do not scroll sideways', f"(() => {{ const l = {sheet('aim-chat-picker')}.querySelector('.picker-list'); return l.scrollWidth <= l.clientWidth + 1; }})()"),
        ('the action button spans the bottom', f"(() => {{ const b = {sheet('aim-chat-picker')}.querySelector('.picker-action').getBoundingClientRect(); return b.width > innerWidth - 60 && b.bottom <= innerHeight && b.bottom > innerHeight - 80; }})()"),
    ]),
    ('threads sheet', 1100, 720, [
        "anotherim.store.openChat('mira@example.org')",
        "anotherim.store.ui.open('threads', { acc: 'ann@another.im', chat: 'mira@example.org' })",
        ('the thread of the mallard is listed with its count', f"(() => {{ const s = {OVERLAYS}.querySelector('aim-threads-sheet'); return !!s && s.shadowRoot.querySelectorAll('li').length === 1 && s.shadowRoot.querySelector('.count').textContent.includes('2 replies in thread'); }})()"),
    ]),
    ('thread pane', 1100, 720, [
        "anotherim.store.openChat('mira@example.org')",
        "anotherim.store.feature('threads').openPane('oid-mallard', '', anotherim.store.state.messages.find((m) => m.own_id === 'oid-mallard'))",
        ('the pane sits over the chat with the root pinned', f"(() => {{ const p = {CHAT}.querySelector('aim-thread-pane'); return !!p && p.shadowRoot.querySelector('.root .body').textContent.startsWith('Lovely'); }})()"),
        ('the replies are the thread\'s, without the root\'s quote', f"(() => {{ const p = {CHAT}.querySelector('aim-thread-pane'); const rows = [...p.shadowRoot.querySelectorAll('aim-message-row')]; return rows.length === 2 && rows.every((r) => !r.shadowRoot.querySelector('.quote')); }})()"),
    ]),
    ('webxdc card', 1100, 720, [
        OPEN_PAVEL,
        ('the newest row is the app\'s card, with its name and the launcher\'s line', f"(() => {{ const c = {ROWS}.at(-1).shadowRoot.querySelector('aim-webxdc-card'); if (!c) return false; const t = c.shadowRoot.textContent; return t.includes('Poll.xdc') && t.includes('Lunch on Friday?') && t.includes('3 votes'); }})()"),
        ('and a Start button that is drawn', f"(() => {{ const b = {ROWS}.at(-1).shadowRoot.querySelector('aim-webxdc-card').shadowRoot.querySelector('button.start'); return !!b && b.getBoundingClientRect().width > 0; }})()"),
    ]),
    ('message xml', 1100, 720, [
        OPEN_PAVEL,
        "anotherim.store.ui.open('message-xml', { acc: 'ann@another.im', chat: 'pavel@another.im', timestamp: anotherim.store.state.messages[0].timestamp })",
        ('the stanza is laid out one element a line', f"{OVERLAYS}.querySelector('aim-message-xml').shadowRoot.querySelector('pre').textContent.split('\\n').length > 3"),
    ]),
    ('requests card', 1100, 720, [
        ('a contact request sits over the list', f"{REQUESTS}.querySelectorAll('.row:not(.gateway)').length === 1"),
        ('with Accept and Decline beside the name, or under it when they are wide', f"(() => {{ const r = {REQUESTS}.querySelector('.row'); const n = r.querySelector('.name').getBoundingClientRect(); const a = r.querySelector('.accept').getBoundingClientRect(); return (a.left >= n.right || a.top >= n.bottom - 1) && a.width > 0; }})()"),
    ]),
    ('message search', 1100, 720, [
        f"(() => {{ const i = {LIST}.querySelector('#chat-filter'); i.value = 'the'; i.dispatchEvent(new Event('input')); }})()",
        ('hits are listed under the chats', f"{HITS}.querySelectorAll('button.hit').length > 0"),
        ('with the match in bold', f"{HITS}.querySelector('.preview b') !== null"),
    ]),
    ('room details', 1100, 720, [
        "anotherim.store.ui.open('muc-details', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        ('everyone in the room is listed', f"{sheet('aim-muc-details')}.querySelectorAll('.occupant').length === 6"),
        ('grouped by role', f"{sheet('aim-muc-details')}.querySelectorAll('.group').length === 3"),
        ('each picture carries its presence dot', f"[...{sheet('aim-muc-details')}.querySelectorAll('.dot')].every((d) => d.getBoundingClientRect().width === 14)"),
        ('the card fits the sheet', f"(() => {{ const r = {sheet('aim-muc-details')}; const b = r.querySelector('aim-sheet'); return b.shadowRoot.querySelector('.body').scrollWidth <= b.shadowRoot.querySelector('.body').clientWidth + 1; }})()"),
    ]),
    ('occupant menu', 1100, 720, [
        "anotherim.store.ui.open('muc-details', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        f"{sheet('aim-muc-details')}.querySelector('[data-nick=mira] .occupant-menu').click()",
        ('the menu offers what the caps allow', f"{OVERLAYS}.querySelectorAll('.menu button.item').length >= 5"),
    ]),
    ('channel details', 1100, 720, [
        "anotherim.store.ui.open('muc3-details', { acc: 'ann@another.im', jid: 'team@channels.another.im' })",
        ('every member is listed', f"{sheet('aim-muc3-details')}.querySelectorAll('.member').length === 5"),
        ('the semi-anonymity notice is there', f"{sheet('aim-muc3-details')}.querySelector('.semi').textContent.includes('hides members')"),
        ('a timed mute says until when', f"!!{sheet('aim-muc3-details')}.querySelector('[data-nick=bob] .expires')"),
        ('the card fits the sheet', f"(() => {{ const r = {sheet('aim-muc3-details')}; const b = r.querySelector('aim-sheet'); return b.shadowRoot.querySelector('.body').scrollWidth <= b.shadowRoot.querySelector('.body').clientWidth + 1; }})()"),
    ]),
    ('channel member menu', 1100, 720, [
        "anotherim.store.ui.open('muc3-details', { acc: 'ann@another.im', jid: 'team@channels.another.im' })",
        f"{sheet('aim-muc3-details')}.querySelector('[data-nick=mira] .member-menu').click()",
        ('the menu offers the moderation verbs', f"{OVERLAYS}.querySelectorAll('.menu button.item').length >= 5"),
        f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].find((b) => b.textContent.trim() === 'Mute…').click()",
        ('the mute dialog carries a reason line and the expiry picker', f"!!{sheet('aim-muc3-details')}.querySelector('#pending-reason') && {sheet('aim-muc3-details')}.querySelectorAll('#pending-expiry option').length === 4"),
    ]),
    ('channel chat', 1100, 720, [
        f"[...{LIST}.querySelectorAll('li button')].find((b) => b.querySelector('.kind')).click()",
        ('the header wears the badge', f"!!{CHAT}.querySelector('header .kind')"),
        ('the semi-anonymity line is over the feed', f"{CHAT}.querySelector('aim-muc3-notice').shadowRoot.querySelector('.semi').textContent.includes('hides members')"),
        ('no padlock for a channel', f"!{CHAT}.querySelector('aim-composer').shadowRoot.querySelector('.lock')"),
    ]),
    ('find people', 1100, 720, [
        "anotherim.store.ui.open('find-people', { acc: 'ann@another.im' })",
        ('the directory form is drawn', f"{sheet('aim-find-people-sheet')}.querySelector('aim-data-form') !== null"),
        f"{sheet('aim-find-people-sheet')}.querySelector('.search').click()",
        ('the directory answered', f"{sheet('aim-find-people-sheet')}.querySelectorAll('.person').length === 3"),
        ('the gateway is offered', f"{sheet('aim-find-people-sheet')}.querySelector('.gateway .l1').textContent.startsWith('Telegram')"),
        ('three gateways, each with its network icon', f"[...{sheet('aim-find-people-sheet')}.querySelectorAll('.gateway [data-icon]')].map((i) => i.dataset.icon).join() === 'telegram,matrix,sip'"),
        ('the Telegram gateway says it is locked, with Unlock beside it', f"{sheet('aim-find-people-sheet')}.querySelector('.gateway .status').textContent.startsWith('locked') && !!{sheet('aim-find-people-sheet')}.querySelector('.unlock')"),
        ('the Unlock sits on the row, not under it', f"(() => {{ const r = {sheet('aim-find-people-sheet')}.querySelector('.gateway').getBoundingClientRect(); const u = {sheet('aim-find-people-sheet')}.querySelector('.unlock').getBoundingClientRect(); return u.left >= r.right - 1 && Math.abs((u.top + u.height / 2) - (r.top + r.height / 2)) < 8; }})()"),
    ]),
    ('gateway search', 1100, 720, [
        "anotherim.store.ui.open('find-people', { acc: 'ann@another.im' })",
        f"{sheet('aim-find-people-sheet')}.querySelector('.gateway[data-kind=telegram]').click()",
        ('the Telegram gateway is searched with its own form: a username field', f"(() => {{ const s = {sheet('aim-find-people-sheet')}; return s.querySelector('.gateway[data-kind=telegram]').getAttribute('aria-current') === 'true' && !!s.querySelector('aim-data-form').shadowRoot.querySelector('input[name=username]'); }})()"),
        ('and the directory picker names it', f"{sheet('aim-find-people-sheet')}.querySelector('#directory').value === 'telegram.another.im'"),
        f"(() => {{ const i = {sheet('aim-find-people-sheet')}.querySelector('aim-data-form').shadowRoot.querySelector('input[name=username]'); i.value = '@alice_example'; i.dispatchEvent(new Event('input')); }})()",
        f"{sheet('aim-find-people-sheet')}.querySelector('.search').click()",
        ('the username answers with the address at the gateway', f"(() => {{ const p = {sheet('aim-find-people-sheet')}.querySelectorAll('.person'); return p.length === 1 && p[0].querySelector('.l2').textContent === '100200300@telegram.another.im'; }})()"),
    ]),
    ('new chat address', 1100, 720, [
        "anotherim.store.ui.open('new-chat', { acc: 'ann@another.im' })",
        ('the chats and the contact without one are listed, Saved messages first', f"(() => {{ const r = [...{sheet('aim-chat-picker')}.querySelectorAll('.picker-row')]; return r.length >= 6 && r[0].querySelector('.name').textContent === 'Saved messages' && r.some((b) => b.dataset.jid === 'reed@example.net'); }})()"),
        f"(() => {{ const i = {sheet('aim-chat-picker')}.querySelector('#new-chat-jid'); i.value = '@alice:matrix.org'; i.dispatchEvent(new Event('input')); }})()",
        ('a Matrix id typed leads the list as the address row, chosen', f"(() => {{ const r = {sheet('aim-chat-picker')}.querySelector('.picker-row'); return r.classList.contains('picker-address') && r.getAttribute('aria-pressed') === 'true' && r.querySelector('.name').textContent.includes('@alice:matrix.org'); }})()"),
        ('and resolves to Matrix via the gateway, with the network icon', f"(() => {{ const r = {sheet('aim-chat-picker')}.querySelector('.resolution'); return !!r && r.dataset.kind === 'matrix' && r.textContent.includes('via matrix.another.im') && !!r.querySelector('[data-icon=matrix]'); }})()"),
        ('Start chat is enabled and no roster tick is offered', f"!{sheet('aim-chat-picker')}.querySelector('.start').disabled && !{sheet('aim-chat-picker')}.querySelector('#new-chat-add')"),
        f"(() => {{ const i = {sheet('aim-chat-picker')}.querySelector('#new-chat-jid'); i.value = '+372 5550 0001'; i.dispatchEvent(new Event('input')); }})()",
        ('a number resolves by telephone, with the roster tick inside the address row', f"(() => {{ const s = {sheet('aim-chat-picker')}; const r = s.querySelector('.resolution'); return !!r && r.dataset.kind === 'sip' && r.textContent.includes('by telephone') && !!s.querySelector('.picker-list li:first-child #new-chat-add'); }})()"),
    ]),
    ('transports', 1100, 720, [
        "anotherim.store.ui.open('transports', { acc: 'ann@another.im' })",
        ('the server card comes first, with its commands', f"(() => {{ const c = {sheet('aim-transports-sheet')}.querySelectorAll('.card'); return c.length === 4 && c[0].classList.contains('server') && c[0].querySelector('.commands').textContent.includes('(3)'); }})()"),
        ('one card per gateway, in kind order', f"[...{sheet('aim-transports-sheet')}.querySelectorAll('.card.gateway')].map((c) => c.dataset.kind).join() === 'telegram,matrix,sip'"),
        ('the Telegram card has its four verbs and says it is locked', f"(() => {{ const c = {sheet('aim-transports-sheet')}.querySelector('.card.gateway[data-kind=telegram]'); return c.querySelectorAll('.command').length === 4 && c.querySelector('.chip').textContent === 'Linked, locked'; }})()"),
        f"{sheet('aim-transports-sheet')}.querySelector('.card.gateway[data-kind=telegram] .browse').click()",
        ('browsing lists the Telegram chats', f"{sheet('aim-transports-sheet')}.querySelectorAll('.card.gateway[data-kind=telegram] .items li').length === 3"),
        ('the cards fit the sheet', f"(() => {{ const b = {sheet('aim-transports-sheet')}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1; }})()"),
    ]),
    ('command', 1100, 720, [
        "anotherim.store.ui.open('adhoc', { acc: 'ann@another.im', jid: 'telegram.another.im', name: 'Telegram', node: 'register' })",
        f"(() => {{ const f = {sheet('aim-command-sheet')}.querySelector('aim-data-form').shadowRoot.querySelector('#f-passphrase'); f.value = 'correct horse'; f.dispatchEvent(new Event('input')); }})()",
        f"{sheet('aim-command-sheet')}.querySelector('[data-action=next]').click()",
        ('the second stage draws its QR image under its label', f"(() => {{ const d = {sheet('aim-command-sheet')}.querySelector('aim-data-form').shadowRoot; const i = d.querySelector('img.media'); return !!i && i.naturalWidth > 0 && d.querySelector('.fixed .label').textContent === 'QR code'; }})()"),
        ('with Next alone', f"[...{sheet('aim-command-sheet')}.querySelectorAll('.action')].map((b) => b.textContent.trim()).join() === 'Next'"),
    ]),
    ('command result', 1100, 720, [
        "anotherim.store.ui.open('adhoc', { acc: 'ann@another.im', jid: 'another.im', name: 'another.im', node: 'http://jabber.org/protocol/admin#get-online-users-list' })",
        f"{sheet('aim-command-sheet')}.querySelector('[data-action=complete]').click()",
        ('the result is a read-only table', f"(() => {{ const f = {sheet('aim-command-sheet')}.querySelector('aim-data-form'); return f.readonly && f.shadowRoot.querySelectorAll('table.result tbody tr').length === 2 && !f.shadowRoot.querySelector('input:not([hidden]), select, textarea'); }})()"),
        ('with Back to the list beside Close', f"!!{sheet('aim-command-sheet')}.querySelector('.back') && {sheet('aim-command-sheet')}.querySelector('.dismiss').textContent.trim() === 'Close'"),
    ]),
    ('invite', 1100, 720, [
        "anotherim.store.ui.open('invite', { acc: 'ann@another.im' })",
        ('the code is drawn', f"{sheet('aim-invite-sheet')}.querySelector('aim-qr-code').shadowRoot.querySelector('path').getAttribute('d').length > 100"),
        ('square, and filling its white box', f"(() => {{ const r = {sheet('aim-invite-sheet')}.querySelector('aim-qr-code').getBoundingClientRect(); return Math.abs(r.width - r.height) < 1 && r.width >= 200; }})()"),
    ]),
    ('join room', 1100, 720, [
        "anotherim.store.ui.open('join-room', { acc: 'ann@another.im' })",
        f"{sheet('aim-join-room-sheet')}.querySelector('.discover').click()",
        ('the service lists its rooms', f"{sheet('aim-join-room-sheet')}.querySelectorAll('.listed').length === 4"),
    ]),
    ('contact details', 1100, 720, [
        "anotherim.store.ui.open('contact-details', { acc: 'ann@another.im', jid: 'pavel@another.im' })",
        ('the sharing note is there', f"{sheet('aim-contact-details')}.querySelector('.sharing').textContent.includes('each see')"),
    ]),
    ('phone room details', 380, 720, [
        "anotherim.store.ui.open('muc-details', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        ('the sheet takes the whole window', f"{sheet('aim-muc-details')}.querySelector('aim-sheet').shadowRoot.querySelector('.card').getBoundingClientRect().width === innerWidth"),
    ]),
    ('notifications', 1100, 720, [
        "anotherim.store.ui.open('notifications')",
        ('the sheet is up', f"!!{OVERLAYS}.querySelector('aim-notifications-sheet')"),
        ('it offers to turn them on, or says why it cannot', f"(() => {{ const r = {OVERLAYS}.querySelector('aim-notifications-sheet').shadowRoot; return !!r.querySelector('button.btn') || /cannot/.test(r.textContent); }})()"),
    ]),
    ('pwa', 1100, 720, [
        ('the page names its manifest', "!!document.querySelector('link[rel=manifest]')"),
        ('the manifest parses and has a 512px icon', "(() => { const x = new XMLHttpRequest(); x.open('GET', 'manifest.webmanifest', false); x.send(); const m = JSON.parse(x.responseText); return m.display === 'standalone' && m.icons.some((i) => i.sizes === '512x512'); })()"),
        ('the service worker script is served at the root', "(() => { const x = new XMLHttpRequest(); x.open('GET', 'sw.js', false); x.send(); return x.status === 200 && /showNotification/.test(x.responseText); })()"),
    ]),
    ('incoming call', 1100, 720, [
        "anotherim.backend.notify('mock', 'incomingCall', { from: 'pavel@another.im', video: 1 })",
        ('the dialog is up, over everything', f"{CALLHOST}.querySelectorAll('.dialog').length === 1"),
        ('it names a video call', f"{CALLHOST}.querySelector('.dialog .lead').textContent.includes('video call')"),
        ('and has the focus, so Esc declines', f"{CALLHOST}.activeElement === {CALLHOST}.querySelector('.dialog')"),
        ('Answer and Decline are round and sized', f"[...{CALLHOST}.querySelectorAll('.disc')].every((d) => d.getBoundingClientRect().width === 52)"),
    ]),
    ('call view', 1100, 720, [
        "anotherim.store.startCall('pavel@another.im')",
        "anotherim.store.callAction(Object.keys(anotherim.store.state.calls)[0], 'expand')",
        ('the call opens as a sheet', f"!!{OVERLAYS}.querySelector('[data-kind=call] aim-call-view')"),
        ('with its device rows', f"{CALLVIEW}.querySelectorAll('aim-audio-level-row').length >= 2"),
        ('each picker offers the system default first', f"[...{CALLVIEW}.querySelectorAll('aim-audio-level-row')].every((r) => !r.shadowRoot.querySelector('select') || r.shadowRoot.querySelector('option').textContent.trim() === 'System default')"),
        ('no row spills out of the sheet', f"[...{CALLVIEW}.querySelectorAll('aim-audio-level-row')].every((r) => r.getBoundingClientRect().right <= {OVERLAYS}.querySelector('aim-sheet').shadowRoot.querySelector('.card').getBoundingClientRect().right + 0.5)"),
    ]),
    ('call view phone', 380, 720, [
        "anotherim.store.startCall('pavel@another.im')",
        "anotherim.store.callAction(Object.keys(anotherim.store.state.calls)[0], 'expand')",
        ('the sheet takes the window', f"{OVERLAYS}.querySelector('aim-sheet').shadowRoot.querySelector('.card').getBoundingClientRect().width === innerWidth"),
        ('and every picker still fits', f"[...{CALLVIEW}.querySelectorAll('aim-audio-level-row')].every((r) => {{ const s = r.shadowRoot.querySelector('select'); return !s || s.getBoundingClientRect().right <= innerWidth; }})"),
    ]),
    ('voice note', 1100, 720, [
        OPEN_PAVEL,
        ('a voice note draws as a player', f"{ROWS}.some((r) => r.shadowRoot.querySelector('aim-voice-note'))"),
        ('with its length, and a round play button', f"(() => {{ const v = {ROWS}.map((r) => r.shadowRoot.querySelector('aim-voice-note')).find(Boolean).shadowRoot; const b = v.querySelector('.play').getBoundingClientRect(); return v.querySelector('.time').textContent.trim() === '0:07' && b.width === 36 && b.height === 36; }})()"),
    ]),
    ('phone', 380, 720, [
        f"{LIST}.querySelectorAll('li button')[0].click()",
        ('one pane: the list gives way to the chat', f"getComputedStyle({SHELL}.querySelector('aim-chat-list')).display === 'none'"),
    ]),
    ('account settings', 1100, 720, [
        "anotherim.store.ui.open('account-settings', { acc: 'ann@another.im' })",
        ('the address is shown', f"{ACCOUNT_SHEET}.querySelector('.jid').textContent === 'ann@another.im'"),
        ('the picture chip hangs over the avatar', f"(() => {{ const r = {ACCOUNT_SHEET}; const a = r.querySelector('.tap').getBoundingClientRect(); const c = r.querySelector('.chip').getBoundingClientRect(); return c.top < a.bottom && c.bottom > a.bottom; }})()"),
        ('this device apart, two others listed', f"{TRUST}.querySelector('.own aim-fingerprint') !== null && {TRUST}.querySelectorAll('.device').length === 2"),
        ('fingerprints sit in 8-character groups', f"[...{TRUST}.querySelector('aim-fingerprint').shadowRoot.querySelectorAll('.groups span')].every((g) => g.textContent.length === 8)"),
        ('the trust picker segments line up', f"(() => {{ const b = [...{TRUST}.querySelector('.device aim-trust-picker').shadowRoot.querySelectorAll('button')].map((x) => x.getBoundingClientRect()); return b.length === 3 && Math.abs(b[0].top - b[2].top) < 1 && b[0].right <= b[1].left + 1; }})()"),
    ]),
    ('preferences', 1100, 720, [
        "anotherim.store.ui.open('preferences')",
        ('nine palette swatches, one pressed', f"{PICKER}.querySelectorAll('.swatch').length === 9 && {PICKER}.querySelectorAll('.swatch[aria-pressed=\"true\"]').length === 1"),
        ('each swatch in its own colours', f"getComputedStyle({PICKER}.querySelector('.swatch[data-palette=\"plum\"]')).backgroundColor !== getComputedStyle({PICKER}.querySelector('.swatch[data-palette=\"duck\"]')).backgroundColor"),
        ('the swatches are round and 36px', f"(() => {{ const r = {PICKER}.querySelector('.swatch').getBoundingClientRect(); return Math.round(r.width) === 36 && Math.round(r.height) === 36; }})()"),
        ('the preview is drawn in the palette in force', f"{PICKER}.querySelector('.preview').dataset.theme === document.documentElement.dataset.theme"),
        ('the log level select shows the stored level', f"{PREFS}.querySelector('select[data-group=\"log-level\"]').value === 'warning'"),
        ('the chosen segment is pressed', f"{PREFS}.querySelector('.seg[data-group=\"autofetch\"] [aria-checked=\"true\"]').dataset.value === 'contacts'"),
        ('the cards sit in one column no wider than 640px', f"[...{PREFS}.querySelectorAll('.card')].every((c) => c.getBoundingClientRect().width <= 640)"),
        ('the rows are one height', f"(() => {{ const h = [...{PREFS}.querySelectorAll('.row.toggle')].map((r) => r.getBoundingClientRect().height); return h.length > 1 && h.every((x) => x >= 52); }})()"),
        ('no log file in a browser', f"{PREFS}.querySelector('.log-to-file') === null"),
    ]),
    ('preferences phone', 380, 720, [
        "anotherim.store.ui.open('preferences')",
        ('the sheet takes the whole window', f"(() => {{ const c = {OVERLAYS}.querySelector('aim-preferences').shadowRoot.querySelector('aim-sheet').shadowRoot.querySelector('.card').getBoundingClientRect(); return c.width >= innerWidth - 1; }})()"),
        ('the cards keep a 16px gutter', f"(() => {{ const c = {PREFS}.querySelector('.card').getBoundingClientRect(); return Math.round(c.left) === 16 && Math.round(innerWidth - c.right) === 16; }})()"),
        ('the swatches wrap without overflowing', f"(() => {{ const p = {PICKER}.querySelector('.swatches'); return p.scrollWidth <= p.clientWidth + 1; }})()"),
    ]),
    ('pin setup', 1100, 720, [
        "anotherim.store.ui.open('pin-setup', { mode: 'create' })",
        ('a keypad of eleven keys', f"{PIN_SHEET}.querySelector('aim-pin-pad').shadowRoot.querySelectorAll('.keys button').length === 11"),
        ('six dots', f"{PIN_SHEET}.querySelector('aim-pin-pad').shadowRoot.querySelectorAll('.dots span').length === 6"),
        ('WebCrypto is there to hash the PIN', "typeof crypto.subtle === 'object'"),
    ]),
    ('app lock', 1100, 720, [
        "const l = anotherim.store.feature('app-lock'); l.setPin('482915').then(() => l.lock())",
        "",
        ('the gate is over everything', f"(() => {{ const g = {SHELL}.querySelector('aim-app-lock'); const r = g.getBoundingClientRect(); return !g.hidden && r.width === innerWidth && r.height === innerHeight; }})()"),
        ('and asks for the PIN', f"{SHELL}.querySelector('aim-app-lock').shadowRoot.textContent.includes('Enter your PIN')"),
    ]),
    ('storage gate', 1100, 720, [
        ('the gate, and nothing behind it', f"{SHELL}.querySelector('aim-storage-gate') !== null && {SHELL}.querySelector('aim-chat-list') === null"),
        ('the no-recovery warning', f"{GATE}.textContent.includes('no way to recover')"),
        ('a passphrase field and Cancel', f"{GATE}.querySelector('#pass') !== null && {GATE}.querySelector('.cancel') !== null"),
    ], '&storage=pending-encrypt'),
    ('wallet', 1100, 720, [
        "anotherim.store.ui.open('wallet')",
        "",
        ('the balance card shows the mock\'s balance', f"{sheet('aim-wallet-sheet')}.querySelector('.balance .main').textContent.startsWith('1.25')"),
        ('the sync line names the height', f"{sheet('aim-wallet-sheet')}.querySelector('.sync').textContent.includes('height')"),
        ('three history rows, each with a glyph that has a size', f"(() => {{ const rows = [...{sheet('aim-wallet-sheet')}.querySelectorAll('.tx')]; return rows.length === 3 && rows.every((r) => r.querySelector('.glyph svg').getBoundingClientRect().width > 0); }})()"),
        ('the memo ellipsises in a block box, not inline', f"getComputedStyle({sheet('aim-wallet-sheet')}.querySelector('.tx .l2')).display === 'block'"),
        ('the settings cards are all there', f"['.publish', '.lightning', '.mweb', '.electrum', '.keys'].every((c) => !!{sheet('aim-wallet-sheet')}.querySelector(c))"),
    ]),
    ('wallet receive', 1100, 720, [
        "anotherim.store.ui.open('wallet-receive')",
        "",
        ('the code is drawn, square, and fills its white box', f"(() => {{ const q = {sheet('aim-wallet-receive')}.querySelector('aim-qr-code'); const r = q.getBoundingClientRect(); return q.shadowRoot.querySelector('path').getAttribute('d').length > 100 && Math.abs(r.width - r.height) < 1 && r.width >= 200; }})()"),
        ('the address is under it, in one piece', f"{sheet('aim-wallet-receive')}.querySelector('.address').textContent.startsWith('ltc1q')"),
    ]),
    ('wallet send', 1100, 720, [
        "anotherim.store.ui.open('wallet-send', { text: 'litecoin:ltc1qd8kqz2ghzn9k2cf2rz7t3t3w8snhkv3q3l2xqd?amount=0.5&label=Shop' })",
        "",
        ('the form adapts to the parsed URI: kind, beneficiary, a locked amount', f"(() => {{ const r = {sheet('aim-wallet-send')}; return r.querySelector('.kind').textContent === 'Litecoin' && r.querySelector('.beneficiary').textContent.startsWith('ltc1q') && r.querySelector('#send-amount').readOnly; }})()"),
        ('three fee speeds side by side', f"(() => {{ const b = [...{sheet('aim-wallet-send')}.querySelectorAll('.speeds button')].map((x) => x.getBoundingClientRect()); return b.length === 3 && Math.abs(b[0].top - b[2].top) < 1 && b[0].right <= b[1].left + 1; }})()"),
        f"{sheet('aim-wallet-send')}.querySelector('.review').click()",
        ('the Review names amount, fee, total and the beneficiary from the URI', f"(() => {{ const r = {sheet('aim-wallet-send')}; return ['.amount', '.fee', '.total', '.beneficiary'].every((c) => r.querySelector('.facts ' + c) && r.querySelector('.facts ' + c).textContent.length > 0); }})()"),
    ]),
    ('payment required', 1100, 720, [
        "anotherim.backend.notify('mock', 'paymentRequired', {})",
        "",
        ('the sheet opened by itself on the <Required>', f"!!{OVERLAYS}.querySelector('aim-payment-sheet')"),
        ('two option cards, in the service\'s order', f"(() => {{ const c = [...{sheet('aim-payment-sheet')}.querySelectorAll('.option')]; return c.length === 2 && c[0].dataset.kind === 'bolt11' && c[1].dataset.kind === 'unknown'; }})()"),
        ('each card draws its code with a size', f"[...{sheet('aim-payment-sheet')}.querySelectorAll('.option aim-qr-code')].every((q) => q.getBoundingClientRect().width > 80)"),
        ('the countdown is running', f"/^Expires in \\d+:\\d\\d$/.test({sheet('aim-payment-sheet')}.querySelector('.expires').textContent.trim())"),
        ('the SEPA card offers Open and I have paid', f"(() => {{ const c = {sheet('aim-payment-sheet')}.querySelector('.option[data-index=\"1\"]'); return !!c.querySelector('.open') && !!c.querySelector('.paid-elsewhere'); }})()"),
        "anotherim.store.openChat('pavel@another.im')",
        ('the chip is a sized button on the failed row', f"(() => {{ const chip = {ROWS}.map((r) => r.shadowRoot.querySelector('.payment-required')).find(Boolean); return !!chip && chip.getBoundingClientRect().width > 0; }})()"),
    ]),
    ('send money', 1100, 720, [
        "anotherim.store.ui.open('send-money', { acc: 'ann@another.im', jid: 'pavel@another.im' })",
        "",
        f"(() => {{ const i = {sheet('aim-send-money')}.querySelector('#money-amount'); i.value = '0.5'; i.dispatchEvent(new Event('input')); }})()",
        f"{sheet('aim-send-money')}.querySelector('.review').click()",
        "",
        ('the Review shows the method Pavel published', f"(() => {{ const m = {sheet('aim-send-money')}.querySelector('.method'); return !!m && m.dataset.via === 'pep' && m.querySelector('.to').textContent.startsWith('ltcmweb1'); }})()"),
        ('and Send is live', f"!{sheet('aim-send-money')}.querySelector('.confirm').disabled"),
    ]),
]

# The Estonian edition's screens (docs/eesti-edition.md). The mock always has
# an account, so the welcome screen is reached the way a fresh install is:
# by removing it.
WELCOME = f"{SHELL}.querySelector('aim-eesti-welcome').shadowRoot"
FORGET_ACCOUNT = "anotherim.store.api.accountRemove('ann@another.im')"
STRANGER = "kadri.kask@another.im"
MEET_STRANGER = f"anotherim.backend.notify('mock', 'stranger', {{}}); setTimeout(() => anotherim.store.openChat('{STRANGER}'), 100)"
PRESENCE_GATE = f"{CHAT}.querySelector('aim-presence-gate').shadowRoot"
PROFILE = sheet('aim-profile-setup')
# A picture the broker would have sent: the mock's round logo.
OPEN_PROFILE = ("const p = anotherim.store.feature('profile-setup'); p.loadProfile({ display_name: 'Mari Maasikas', "
                "given_name: 'Mari', family_name: 'Maasikas', photo: { type: 'image/png', data: "
                "'iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAAAeklEQVR42u2ZyQ0AIAjAHMcRndg1dAUTbmwT/+0PYQwAAMjCXvO8vpLS6WI05EMiNMXdQyzlzSM85M0iPOVNIkoHRMirRUTKq0QQEBmQQV4UQQABBBBAAAEEME4wjRYPKP8j41P/62qFzVzb3WiL7XSb+0CLCw0AgIgL4GPkqbYdKvsAAAAASUVORK5CYII=' } }); "
                "anotherim.store.ui.open('profile-setup', { acc: 'ann@another.im' })")
EESTI_SCREENS = [
    ('eesti welcome', 1100, 720, [
        FORGET_ACCOUNT,
        ('the welcome screen covers the window', f"(() => {{ const w = {SHELL}.querySelector('aim-eesti-welcome'); const r = w.getBoundingClientRect(); return w.phase === 'signin' && r.width === innerWidth && r.height === innerHeight; }})()"),
        ('in the Eesti gradient', f"getComputedStyle({SHELL}.querySelector('aim-eesti-welcome')).backgroundImage.includes('linear-gradient')"),
        ('the logo is drawn', f"(() => {{ const i = {WELCOME}.querySelector('.brand img'); return i.naturalWidth > 0 && i.offsetWidth === 132; }})()"),
        ('Estonian ID is the one way in, the broker fold under it', f"(() => {{ const a = {WELCOME}.querySelector('.sso').getBoundingClientRect(); const b = {WELCOME}.querySelector('.custom-broker').getBoundingClientRect(); return a.height === 52 && b.top > a.bottom && {WELCOME}.querySelector('.xmpp') === null; }})()"),
        ('and they say what they do', f"{WELCOME}.querySelector('.sso').textContent.trim() === 'Sign in with Estonian ID' && {WELCOME}.querySelector('.custom-broker').textContent.trim() === 'Use custom SSO broker address'"),
    ]),
    ('eesti welcome phone', 380, 640, [
        FORGET_ACCOUNT,
        ('the buttons fit the width', f"(() => {{ const r = {WELCOME}.querySelector('.sso').getBoundingClientRect(); return r.left >= 24 && r.right <= innerWidth - 24; }})()"),
        ('and the window', f"{WELCOME}.querySelector('.custom-broker').getBoundingClientRect().bottom <= innerHeight"),
    ]),
    ('eesti custom broker', 1100, 720, [
        FORGET_ACCOUNT,
        f"{WELCOME}.querySelector('.custom-broker').click()",
        ('the fold opens on the build\'s address', f"(() => {{ const f = {WELCOME}.querySelector('.broker-field'); return f !== null && f.placeholder === f.value && f.value.startsWith('http'); }})()"),
        ('and closes with the other label', f"{WELCOME}.querySelector('.custom-broker').textContent.trim() === 'Use the default SSO broker'"),
        ('the field fits the buttons', f"(() => {{ const a = {WELCOME}.querySelector('.sso').getBoundingClientRect(); const f = {WELCOME}.querySelector('.broker-field').getBoundingClientRect(); return Math.abs(a.width - f.width) < 2 && f.bottom <= innerHeight; }})()"),
    ]),
    ('eesti add-account sheet', 1100, 720, [
        # The rail's "+" for a second account: the state sign-in and no Jabber ID form.
        f"{SHELL}.querySelector('aim-account-rail').dispatchEvent(new CustomEvent('add-account'))",
        ('no JID form, no Register tab', f"{ADD}.querySelector('#jid') === null && {ADD}.querySelector('#pw') === null && {ADD}.querySelector('[role=tablist]') === null"),
        ('the state sign-in leads', f"(() => {{ const s = {ADD}.querySelector('.sso-link'); return s !== null && s.textContent.trim() === 'Sign in with Estonian ID' && s.getBoundingClientRect().width > 0; }})()"),
        ('with the broker fold under it', f"(() => {{ const s = {ADD}.querySelector('.sso-link').getBoundingClientRect(); const t = {ADD}.querySelector('.custom-broker').getBoundingClientRect(); return t.top >= s.bottom; }})()"),
    ]),
    ('eesti profile sheet', 1100, 720, [
        OPEN_PROFILE,
        ('the sheet is up, headed "This is you"', f"{PROFILE}.querySelector('aim-sheet').getAttribute('heading') === 'This is you'"),
        ('the picture is round and 112px', f"(() => {{ const b = {PROFILE}.querySelector('.photo'); const r = b.getBoundingClientRect(); return r.width === 112 && r.height === 112 && getComputedStyle(b).borderRadius === '50%'; }})()"),
        ('the broker\'s photo decoded', f"{PROFILE}.querySelector('.photo img').naturalWidth > 0"),
        ('and is said to be the document photo', f"!!{PROFILE}.querySelector('.broker')"),
        ('the name is filled', f"{PROFILE}.querySelector('.name').value === 'Mari Maasikas'"),
        ('unlisted to begin with', f"{PROFILE}.querySelector('.listed').checked === false"),
        ('Later and Save at the foot', f"(() => {{ const l = {PROFILE}.querySelector('.later').getBoundingClientRect(); const s = {PROFILE}.querySelector('.save').getBoundingClientRect(); return l.width > 0 && s.left > l.right && Math.abs(s.top - l.top) < 1; }})()"),
    ]),
    ('eesti profile phone', 380, 720, [
        OPEN_PROFILE,
        ('the sheet takes the window', f"{PROFILE}.querySelector('aim-sheet').shadowRoot.querySelector('.card').getBoundingClientRect().width === innerWidth"),
        ('and the name field fits it', f"{PROFILE}.querySelector('.name').getBoundingClientRect().right <= innerWidth"),
    ]),
    ('eesti presence gate', 1100, 720, [
        MEET_STRANGER,
        "",
        ('a stranger\'s chat has no composer', f"{CHAT}.querySelector('aim-composer') === null"),
        ('but the gate, saying why', f"{PRESENCE_GATE}.querySelector('.text').textContent.startsWith('Kadri Kask is not a contact yet.')"),
        ('with Send request beside the line', f"(() => {{ const t = {PRESENCE_GATE}.querySelector('.text').getBoundingClientRect(); const b = {PRESENCE_GATE}.querySelector('.ask').getBoundingClientRect(); return b.left >= t.right && b.width > 0 && b.right <= {CHAT}.host.getBoundingClientRect().right; }})()"),
        ('where the composer would be, at the foot', f"Math.abs({CHAT}.querySelector('aim-presence-gate').getBoundingClientRect().bottom - innerHeight) < 1"),
    ]),
    ('eesti presence gate asked', 1100, 720, [
        MEET_STRANGER,
        "",
        f"{PRESENCE_GATE}.querySelector('.ask').click()",
        ('once asked, it waits', f"{PRESENCE_GATE}.querySelector('.text').textContent.startsWith('Waiting for Kadri Kask to accept')"),
        ('with nothing more to ask', f"{PRESENCE_GATE}.querySelector('.ask') === null"),
    ]),
    ('eesti contact', 1100, 720, [
        OPEN_PAVEL,
        ('a contact keeps the composer', f"{CHAT}.querySelector('aim-composer') !== null && {CHAT}.querySelector('aim-presence-gate') === null"),
    ]),
    ('eesti presence gate phone', 380, 720, [
        MEET_STRANGER,
        "",
        ('the line wraps rather than pushing the button off', f"{PRESENCE_GATE}.querySelector('.ask').getBoundingClientRect().right <= innerWidth"),
    ]),
    ('eesti preferences', 1100, 720, [
        "anotherim.store.ui.open('preferences')",
        f"{PREFS}.querySelector('.chats').scrollIntoView()",
        ('the contacts-first switch, on', f"{PREFS}.querySelector('.contacts-first').getAttribute('aria-checked') === 'true'"),
    ]),
]

# In-band registration is the plain edition's: the Estonian sheet has no Register tab.
PLAIN_SCREENS = [
    ('registration', 1100, 720, [
        f"{SHELL}.querySelector('aim-account-rail').shadowRoot.querySelector('.add').click()",
        f"{ADD}.querySelectorAll('.tab')[1].click()",
        f"(() => {{ const h = {ADD}.querySelector('#host'); h.value = 'another.im'; h.dispatchEvent(new Event('input')); }})()",
        f"{ADD}.querySelector('form').requestSubmit()",
        "",
        ('the server\'s form, with its CAPTCHA', f"{ADD}.querySelector('aim-data-form').shadowRoot.querySelector('img.media') !== null"),
        ('no hidden field drawn', f"{ADD}.querySelector('aim-data-form').shadowRoot.querySelector('#f-FORM_TYPE') === null"),
    ]),
    ('plain edition', 1100, 720, [
        FORGET_ACCOUNT,
        ('no welcome screen with no account', f"{SHELL}.querySelector('aim-eesti-welcome') === null"),
        f"{SHELL}.querySelector('aim-account-rail').shadowRoot.querySelector('.add').click()",
        ('the add-account sheet has no state sign-in', f"{ADD}.querySelector('.sso-link') === null && !{ADD}.textContent.includes('Estonian')"),
    ]),
    ('plain stranger', 1100, 720, [
        MEET_STRANGER,
        "",
        ('a stranger\'s chat keeps its composer', f"{CHAT}.querySelector('aim-composer') !== null && {CHAT}.querySelector('aim-presence-gate') === null"),
        "anotherim.store.ui.open('preferences')",
        ('Preferences has no contacts-first switch', f"{PREFS}.querySelector('.contacts-first') === null"),
    ]),
]

SCREENS += EESTI_SCREENS if edition == 'eesti' else PLAIN_SCREENS

failures = 0

def check(name, ok, detail=''):
    global failures
    print(f"{' ok ' if ok else 'FAIL'}  {name}{f' -- {detail}' if detail else ''}")
    if not ok:
        failures += 1


def run_screen(name, width, height, steps, query=''):
    loop = GLib.MainLoop()
    win = Gtk.Window()
    win.set_default_size(width, height)
    view = WebKit2.WebView()
    if lang:
        view.get_user_content_manager().add_script(WebKit2.UserScript(
            f"try {{ localStorage.setItem('anotherim.language', {json.dumps(lang)}) }} catch (e) {{}}",
            WebKit2.UserContentInjectedFrames.TOP_FRAME, WebKit2.UserScriptInjectionTime.START, None, None))
    win.add(view)
    win.show_all()
    results = {}

    def evaluate(js, then):
        def done(v, res):
            try:
                then(v.evaluate_javascript_finish(res).to_string())
            except GLib.Error as e:
                then(f'JSERR {e.message}')
        view.evaluate_javascript(js, -1, None, None, None, done)

    queue = list(steps)

    def next_step():
        if not queue:
            evaluate(PROBE, probed)
            return False
        step = queue.pop(0)
        if lang and not isinstance(step, tuple) and ('textContent' in step or '[title=' in step or '[aria-label=' in step):
            # An action that finds its button by its English caption cannot run
            # in another language; the rest of the screen depends on it.
            print(f' --   {name}: the remaining steps find a button by its English caption; skipped under --lang {lang}')
            queue.clear()
            GLib.timeout_add(50, next_step)
            return False
        if isinstance(step, tuple):
            label, js = step
            if lang and ('.includes(' in js or 'textContent' in js):
                print(f' --   {name}: {label} (reads English; skipped under --lang {lang})')
                GLib.timeout_add(50, next_step)
                return False
            evaluate(f'String(!!({js}))', lambda v: (check(f'{name}: {label}', v == 'true', '' if v in ('true', 'false') else v), GLib.timeout_add(50, next_step)))
        else:
            evaluate(f'(() => {{ {step}; return "" }})()', lambda v: GLib.timeout_add(600, next_step))
        return False

    def probed(text):
        results['probe'] = text
        if shots:
            view.get_snapshot(WebKit2.SnapshotRegion.VISIBLE, WebKit2.SnapshotOptions.NONE, None, shot)
        else:
            loop.quit()

    def shot(v, res):
        v.get_snapshot_finish(res).write_to_png(str(shots / f"{name.replace(' ', '-')}.png"))
        loop.quit()

    # load-changed can report FINISHED more than once for one page (a
    # service-worker or a hash change), and a poll timer must not touch the
    # view once the screen is over: both used to abort the process.
    started = [False]
    alive = [True]

    def poll_shell():
        if alive[0]:
            evaluate("String(!!document.querySelector('aim-app-shell'))", shell_up)
        return False

    waited = [0]

    def shell_up(v):
        if not alive[0]:
            return
        if v == 'true' or waited[0] > 100:
            GLib.timeout_add(1500, next_step)
        else:
            waited[0] += 1
            GLib.timeout_add(100, poll_shell)

    def loaded(v, ev):
        if ev == WebKit2.LoadEvent.FINISHED and not started[0]:
            started[0] = True
            # Boot is two stages (main.ts awaits the language pack, then
            # imports boot.js), so wait for the shell to exist before the
            # clock starts: the mock connects 400ms after that and answers
            # avatars 30ms after a mark.
            poll_shell()

    view.connect('load-changed', loaded)
    view.load_uri(base + query)
    GLib.timeout_add(30000, loop.quit)
    loop.run()
    alive[0] = False
    win.destroy()
    # The WebView and every closure over it, freed here and now, on the main
    # thread, while there is still a main loop to finish their teardown in.
    del view
    del win
    gc.collect()
    while GLib.MainContext.default().pending():
        GLib.MainContext.default().iteration(False)

    try:
        p = json.loads(results.get('probe', '{}'))
    except json.JSONDecodeError:
        check(f'{name}: the probe ran', False, results.get('probe', ''))
        return
    check(f'{name}: sane pixel ratio', p.get('dpr') == 1, str(p.get('dpr')))
    check(f'{name}: every element has a real size', not p['bad'], '; '.join(p['bad'][:5]))
    bad_imgs = [i['src'] for i in p['imgs'] if not i['ok']]
    check(f"{name}: every image decoded ({len(p['imgs'])})", not bad_imgs, ', '.join(bad_imgs))
    check(f"{name}: icons drawn ({p['icons']})", p['icons'] > 0)
    check(f'{name}: no inline ellipsis', not p['overflow'], '; '.join(p['overflow'][:3]))
    check(f'{name}: the page does not scroll sideways', not p['pageScrollsSideways'])


try:
    for s in SCREENS:
        run_screen(*s)
finally:
    server.shutdown()
    stop_broadway()

# Straight out, without GTK's and WebKit's teardown: that has aborted after
# the last check (a core dump at exit) and made a run with every check green
# look like a failure. Everything this run had to say is printed already.
sys.stdout.flush()
sys.stderr.flush()
os._exit(1 if failures else 0)
