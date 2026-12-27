import { afterEach, describe, expect, it, vi } from 'vitest';
import { installOsLinks } from '../src/state/os-links.js';
import { askToOpen } from '../src/state/links.js';
import { androidCallbacks } from '../src/state/android-shell.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
    delete androidCallbacks().__anotherDeepLink;
});

describe('an xmpp: link the system opened the app with', () => {
    it('in the desktop shell, is taken at start and again each time the shell says one waits', async () => {
        const waiting = ['xmpp:romeo@montague.net?message', null, 'xmpp:club@conf.example?join', 'https://example.com/'];
        const invoke = vi.fn(async (cmd: string) => (cmd === 'deep_link_take' ? waiting.shift() : null));
        let announce: () => void = () => {};
        const listen = vi.fn(async (event: string, fn: () => void) => {
            expect(event).toBe('deep-link');
            announce = fn;
        });
        const follow = vi.fn();
        installOsLinks({ tauri: { invoke: async () => invoke, listen: async () => listen }, android: null }, follow);
        await tick();
        expect(follow).toHaveBeenCalledWith('xmpp:romeo@montague.net?message');
        announce();
        await tick();
        announce();
        await tick();
        announce();
        await tick();
        // Nothing waiting, then a room, then something that is not xmpp: at all.
        expect(follow.mock.calls).toEqual([['xmpp:romeo@montague.net?message'], ['xmpp:club@conf.example?join']]);
    });

    it('in the Android app, is taken from the shell at start and on __anotherDeepLink', () => {
        const waiting = ['', 'xmpp:juliet@capulet.lit'];
        const follow = vi.fn();
        installOsLinks({ tauri: null, android: { takeDeepLink: () => waiting.shift() ?? '' } }, follow);
        expect(follow).not.toHaveBeenCalled();
        androidCallbacks().__anotherDeepLink!();
        expect(follow).toHaveBeenCalledWith('xmpp:juliet@capulet.lit');
    });

    it('in a browser tab, there is no such way in', () => {
        const follow = vi.fn();
        installOsLinks({ tauri: null, android: null }, follow);
        expect(follow).not.toHaveBeenCalled();
    });
});

describe('askToOpen', () => {
    it('names the whole address and its host, and says no to what is not one', async () => {
        const confirm = vi.fn(async () => true);
        const store = { ui: { confirm } } as unknown as Parameters<typeof askToOpen>[0];
        await expect(askToOpen(store, 'https://example.com/a?b=1')).resolves.toBe(true);
        expect(confirm).toHaveBeenCalledWith({
            title: 'Open link?',
            text: 'This opens https://example.com/a?b=1 on example.com in your browser.',
            confirm: 'Open',
        });
        await expect(askToOpen(store, 'not a url')).resolves.toBe(false);
        expect(confirm).toHaveBeenCalledTimes(1);
    });

    it('warns of an external site where the link is a WebXDC app’s', async () => {
        const confirm = vi.fn(async () => true);
        const store = { ui: { confirm } } as unknown as Parameters<typeof askToOpen>[0];
        await expect(askToOpen(store, 'https://example.com/a?b=1', false, true)).resolves.toBe(true);
        expect(confirm).toHaveBeenCalledWith({
            title: 'Open link?',
            text: 'This opens https://example.com/a?b=1 on example.com, an external website. It may compromise your privacy.',
            confirm: 'Open',
        });
    });

    it('asks before a tel: link calls, the number in the question', async () => {
        const confirm = vi.fn(async () => false);
        const store = { ui: { confirm } } as unknown as Parameters<typeof askToOpen>[0];
        await expect(askToOpen(store, 'tel:+37255550101')).resolves.toBe(false);
        expect(confirm).toHaveBeenCalledWith({
            title: 'Call +37255550101?',
            text: 'This opens +37255550101 in your phone or calling app.',
            confirm: 'Call',
        });
    });
});
