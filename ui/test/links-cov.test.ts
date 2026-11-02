// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearMocks, mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import { emit } from '@tauri-apps/api/event';
import { decide, installLinkGuard, platformOpener, type LinkHost } from '../src/state/links.js';
import { installOsLinks, tauriOsLinks } from '../src/state/os-links.js';
import { until } from './state-cov-helpers.js';

/*
 * Links past what linkify.test.ts and os-links.test.ts walk: an address
 * that does not parse, a click that is no link's, window.open in the
 * shells with an xmpp: link, a broken address or a page's own blob, the
 * openers failing (the Android shell's error, the desktop shell's refusal)
 * and the desktop shell's own invoke; the system's xmpp: links through
 * Tauri's IPC mock, a take that fails included.
 */

let remove: (() => void) | null = null;

afterEach(() => {
    remove?.();
    remove = null;
    clearMocks();
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    delete (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

function guard(shell: boolean): LinkHost & { open: ReturnType<typeof vi.fn>; onXmpp: ReturnType<typeof vi.fn> } {
    const h = { shell, open: vi.fn(async () => true), onXmpp: vi.fn() };
    remove = installLinkGuard(window, h);
    return h;
}

describe('the link guard', () => {
    it('lets an address that does not parse be, and a click on no link', () => {
        const a = document.createElement('a');
        a.setAttribute('href', 'http://[not an address');
        expect(decide(a, true)).toEqual({ what: 'native', url: '' });

        const h = guard(true);
        const div = document.createElement('div');
        document.body.appendChild(div);
        const click = new MouseEvent('click', { bubbles: true, cancelable: true, composed: true });
        div.dispatchEvent(click);
        expect(click.defaultPrevented).toBe(false);
        expect(h.open).not.toHaveBeenCalled();
    });

    it('a tel: link of digits alone goes to the shell’s opener, or the browser’s own; any other tel: is blocked', () => {
        const a = document.createElement('a');
        a.setAttribute('href', 'tel:+37255550101');
        expect(decide(a, true)).toEqual({ what: 'open', url: 'tel:+37255550101' });
        expect(decide(a, false)).toEqual({ what: 'native', url: 'tel:+37255550101' });
        // Marked to ask (a vCard's number), a tab asks first too instead of following it.
        a.setAttribute('data-ask', '');
        expect(decide(a, false)).toEqual({ what: 'open', url: 'tel:+37255550101' });
        a.setAttribute('href', 'tel:+372 5555');
        expect(decide(a, true).what).toBe('block');
        a.setAttribute('href', 'tel:*100%23');
        expect(decide(a, false).what).toBe('block');
    });

    it('in a shell, window.open hands an xmpp: link to the app and a web link to the opener, and opens nothing else', () => {
        const original = vi.fn(() => null);
        window.open = original as unknown as typeof window.open;
        const h = guard(true);
        expect(window.open('xmpp:pavel@another.im?message')).toBeNull();
        expect(h.onXmpp).toHaveBeenCalledWith('xmpp:pavel@another.im?message');
        expect(window.open('https://another.im/')).toBeNull();
        expect(h.open).toHaveBeenCalledWith('https://another.im/');
        // Nothing to make of it: nothing opens.
        expect(window.open('http://[broken')).toBeNull();
        expect(window.open('file:///etc/passwd')).toBeNull();
        expect(original).not.toHaveBeenCalled();
        // The page's own blob, and an empty window, are the browser's.
        window.open('blob:https://app/1234', '_blank');
        window.open();
        expect(original.mock.calls).toEqual([['blob:https://app/1234', '_blank', undefined], [undefined, undefined, undefined]]);
        // Removed: the browser's own window.open again.
        remove!();
        remove = null;
        expect(window.open).toBe(original);
    });
});

describe('the platform’s opener', () => {
    it('opens nothing for an address that does not parse', async () => {
        const win = { open: vi.fn() };
        expect(await platformOpener({ tauri: false, android: null, win })('not a url')).toBe(false);
        expect(win.open).not.toHaveBeenCalled();
    });

    it('says the Android shell’s refusal and the desktop shell’s failure as not opened', async () => {
        const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const android = platformOpener({ tauri: false, android: { openLink: () => 'error: no browser' } as never, win: { open: vi.fn() } });
        expect(await android('https://another.im/')).toBe(false);
        const desktop = platformOpener({ tauri: true, android: null, win: { open: vi.fn() } }, async () => async () => {
            throw new Error('link_open: not allowed');
        });
        expect(await desktop('https://another.im/')).toBe(false);
        expect(err).toHaveBeenCalledTimes(2);
        // A geo: place opens through the Android shell alone.
        const geo = platformOpener({ tauri: true, android: null, win: { open: vi.fn() } }, async () => async () => null);
        expect(await geo('geo:59.437,24.7536')).toBe(false);
    });

    it('opens a profile card’s tel: of digits alone, and no other', async () => {
        const win = { open: vi.fn() };
        const open = platformOpener({ tauri: false, android: null, win });
        expect(await open('tel:+37255550101')).toBe(true);
        expect(win.open).toHaveBeenCalledWith('tel:+37255550101', '_blank', 'noopener,noreferrer');
        expect(await open('tel:+372;phone-context=x')).toBe(false);
        const links: string[] = [];
        const android = platformOpener({ tauri: false, android: { openLink: (u: string) => (links.push(u), 'ok') } as never, win });
        expect(await android('tel:112')).toBe(true);
        expect(links).toEqual(['tel:112']);
    });

    it('in the desktop app goes to the shell’s link_open by Tauri’s own invoke', async () => {
        mockWindows('main');
        const asked: Array<[string, unknown]> = [];
        mockIPC((cmd, args) => void asked.push([cmd, args]));
        (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
        const open = platformOpener();
        expect(await open('https://another.im/download')).toBe(true);
        expect(asked).toEqual([['link_open', { url: 'https://another.im/download' }]]);
    });
});

describe('an xmpp: link the system opened the desktop app with', () => {
    it('is taken at start and at each deep-link event, through the shell; a take that fails takes nothing', async () => {
        mockWindows('main');
        const waiting = ['xmpp:pavel@another.im?message'];
        let fail = false;
        mockIPC(
            (cmd) => {
                if (cmd !== 'deep_link_take') return null;
                if (fail) throw new Error('shell gone');
                return waiting.shift() ?? null;
            },
            { shouldMockEvents: true },
        );
        const followed: string[] = [];
        installOsLinks({ tauri: tauriOsLinks, android: null }, (u) => followed.push(u));
        await until(() => followed.length === 1, 'the waiting link');
        expect(followed).toEqual(['xmpp:pavel@another.im?message']);
        await new Promise((r) => setTimeout(r, 5));

        waiting.push('xmpp:tcl@conference.another.im?join');
        await emit('deep-link', null);
        await until(() => followed.length === 2, 'the announced link');
        expect(followed[1]).toBe('xmpp:tcl@conference.another.im?join');

        fail = true;
        await emit('deep-link', null);
        await new Promise((r) => setTimeout(r, 5));
        expect(followed).toHaveLength(2);
    });
});
