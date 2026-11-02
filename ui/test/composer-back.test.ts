// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../src/views/composer.js';
import type { AimComposer } from '../src/views/composer.js';
import type { MentionSource } from '../src/state/mentions.js';
import { dismissTopLayer } from '../src/state/shell.js';
import type { Store } from '../src/state/store.js';
import { pointer, stubMedia } from './views1-cov-helpers.js';

/*
 * The Android back gesture (and the document's Esc) inside the composer's
 * own layers (the UI audit of 2026-10-27, C6): `dismissTopLayer` asks the
 * composer, through `onDismissLayer`, before the shell closes the chat --
 * a recording, the bot commands, the mention list, the reply banner and the
 * tray go one a step, innermost first, and nothing is left to answer after.
 */

/** A store with nothing floating: no menu, dialog, certificate question or sheet. */
const store = {
    feature: () => ({ pending: null }),
    ui: { state: { menu: null }, cancelDialog: () => false, back: () => false, closeMenu: () => undefined },
} as unknown as Store;

async function composer(set: Partial<AimComposer> = {}): Promise<AimComposer> {
    const el = document.createElement('aim-composer') as AimComposer;
    Object.assign(el, { voice: true, ...set });
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

const q = (el: AimComposer, sel: string) => el.shadowRoot!.querySelector(sel);
const area = (el: AimComposer) => q(el, 'textarea') as HTMLTextAreaElement;

async function typed(el: AimComposer, text: string) {
    const a = area(el);
    a.value = text;
    a.setSelectionRange(text.length, text.length);
    a.dispatchEvent(new Event('input'));
    await el.updateComplete;
}

const source: MentionSource = {
    acc: 'ann@another.im',
    room: 'tea@rooms.example.net',
    people: () => [{ nick: 'Reed' }, { nick: 'Rowan' }],
    subscribe: () => () => {},
};
const file = { id: 'q-1', file: new File(['x'], 'x.txt'), name: 'x.txt', size: 1, mime: 'text/plain', preview: '' };

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

describe('a step back with a composer layer up', () => {
    it('drops a recording, and leaves the chat alone', async () => {
        stubMedia();
        const el = await composer();
        const sent = vi.fn();
        el.addEventListener('voice-note', sent);
        pointer(q(el, '.mic')!, 'pointerdown');
        await vi.advanceTimersByTimeAsync(300);
        await el.updateComplete;
        expect(q(el, '.recording')).not.toBeNull();
        expect(dismissTopLayer(store)).toBe(true);
        await vi.advanceTimersByTimeAsync(0);
        await el.updateComplete;
        expect(q(el, '.recording')).toBeNull();
        expect(sent).not.toHaveBeenCalled();
        expect(dismissTopLayer(store)).toBe(false);
    });

    it('closes the bot commands, then the reply banner, then empties the tray, one a step', async () => {
        const banner = { title: 'Reply to Pavel', body: 'the line', cancel: 'Cancel reply' };
        const el = await composer({ commands: [{ command: '/start', description: 'Begin' }], banner, tray: [file] });
        const cancelled = vi.fn(() => (el.banner = null));
        const unattached = vi.fn(() => (el.tray = []));
        el.addEventListener('cancel-banner', cancelled);
        el.addEventListener('unattach', unattached);
        await typed(el, '/');
        expect(q(el, '#command-picker')).not.toBeNull();

        expect(dismissTopLayer(store)).toBe(true);
        await el.updateComplete;
        expect(q(el, '#command-picker')).toBeNull();
        expect(cancelled).not.toHaveBeenCalled();

        expect(dismissTopLayer(store)).toBe(true);
        await el.updateComplete;
        expect(cancelled).toHaveBeenCalledTimes(1);
        expect(unattached).not.toHaveBeenCalled();

        expect(dismissTopLayer(store)).toBe(true);
        expect(unattached).toHaveBeenCalledTimes(1);
        expect((unattached.mock.calls[0] as unknown as [CustomEvent<{ id: string }>])[0].detail.id).toBe('q-1');
        await el.updateComplete;
        expect(dismissTopLayer(store)).toBe(false);
    });

    it('closes the mention list before the banner', async () => {
        const el = await composer({ mentionSource: source, banner: { title: 'Edit', body: 'x', cancel: 'Cancel edit' } });
        const cancelled = vi.fn();
        el.addEventListener('cancel-banner', cancelled);
        await typed(el, 'hi @r');
        expect(q(el, '#mention-picker')).not.toBeNull();
        expect(dismissTopLayer(store)).toBe(true);
        await el.updateComplete;
        expect(q(el, '#mention-picker')).toBeNull();
        expect(cancelled).not.toHaveBeenCalled();
    });

    it('answers nothing once the composer has left the page', async () => {
        const el = await composer({ banner: { title: 'Reply', body: 'x', cancel: 'Cancel reply' } });
        el.remove();
        expect(dismissTopLayer(store)).toBe(false);
    });

    it("leaves the step to the shell's add-account sheet over everything", async () => {
        const el = await composer({ banner: { title: 'Reply', body: 'x', cancel: 'Cancel reply' } });
        const cancelled = vi.fn();
        el.addEventListener('cancel-banner', cancelled);
        const shell = document.createElement('aim-app-shell-stub');
        shell.attachShadow({ mode: 'open' }).append(document.createElement('aim-add-account'));
        // The query is by tag: a stand-in under the shell's own name.
        const real = document.querySelector.bind(document);
        vi.spyOn(document, 'querySelector').mockImplementation(((sel: string) => (sel === 'aim-app-shell' ? shell : real(sel))) as typeof document.querySelector);
        expect(dismissTopLayer(store)).toBe(false);
        expect(cancelled).not.toHaveBeenCalled();
    });
});
