// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import { accountsState } from '../src/state/accounts.js';
import { SEND_OFFLINE } from '../src/state/preferences.js';
import { askOfflineSend, notConnectedTitle, sendHold } from '../src/state/offline-send.js';
import { react } from '../src/views/chat-actions.js';
import type { AimComposer } from '../src/views/composer.js';
import '../src/views/composer.js';
import { fakeBackend, flush } from './fake-transport.js';
import { stubMedia } from './views1-cov-helpers.js';

/*
 * Sends while the account is not connected (the user, 2026-11-22): an
 * enabled account on its way (back) up holds every send behind a question,
 * "Send when back online?", whose "Don't ask again" turns Settings' "Send
 * while offline" on; an account switched off sends nothing and says why.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';

async function rig(state?: string) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    // Wired to the backend's events; the storage answer it waits for never comes.
    void store.begin();
    if (state) transport.event('conn', 'State', { acc: ACC, state });
    return { transport, store };
}

/** The rail's state made, with `enabled` as the accounts switched on. */
async function accounts(transport: Awaited<ReturnType<typeof rig>>['transport'], store: Store, enabled: string[]) {
    const a = accountsState(store);
    for (const [args, token] of transport.calls('account', 'list')) {
        transport.deliver(['result', token!, args.enabled === 1 ? enabled : [ACC]]);
    }
    await flush();
    expect(a.known(ACC)).toBe(true);
    return a;
}

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

describe('sendHold', () => {
    it('holds nothing while connected', async () => {
        const { store } = await rig('connected');
        expect(sendHold(store, ACC)).toBeNull();
    });

    it('holds an enabled account that is not connected, softly, saying which way it is', async () => {
        const { transport, store } = await rig('waiting');
        expect(sendHold(store, ACC)).toEqual({ why: 'Reconnecting…', hard: false });
        for (const state of ['connecting', 'authenticating', 'binding']) {
            transport.event('conn', 'State', { acc: ACC, state });
            expect(sendHold(store, ACC)).toEqual({ why: 'Connecting…', hard: false });
        }
        for (const state of ['offline', 'disconnected', 'conn-error']) {
            transport.event('conn', 'State', { acc: ACC, state });
            expect(sendHold(store, ACC)).toEqual({ why: 'Offline', hard: false });
        }
    });

    it('holds nothing with Send while offline on', async () => {
        const { store } = await rig('connecting');
        store.settings.set(SEND_OFFLINE, '1');
        expect(sendHold(store, ACC)).toBeNull();
    });

    it('holds an account switched off hard, the setting notwithstanding', async () => {
        const { transport, store } = await rig('disconnected');
        await accounts(transport, store, []);
        store.settings.set(SEND_OFFLINE, '1');
        expect(sendHold(store, ACC)).toEqual({ why: 'Account is off', hard: true });
        // Switched on again: on its way up, the soft hold is the setting's.
        transport.event('account', 'Enabled', { acc: ACC });
        expect(sendHold(store, ACC)).toBeNull();
        store.settings.set(SEND_OFFLINE, '0');
        expect(sendHold(store, ACC)?.hard).toBe(false);
    });

    it('calls a state it was never told Offline, and connected nothing', () => {
        expect(notConnectedTitle(undefined)).toBe('Offline');
        expect(notConnectedTitle('connected')).toBe('');
    });
});

describe('askOfflineSend', () => {
    it('lets a send go at once while connected: no question', async () => {
        const { store } = await rig('connected');
        await expect(askOfflineSend(store, ACC)).resolves.toBe(true);
        expect(store.ui.state.dialog).toBeNull();
    });

    it('asks while connecting: Send lets it go, the setting untouched', async () => {
        const { store } = await rig('connecting');
        const asked = askOfflineSend(store, ACC);
        const d = store.ui.state.dialog;
        expect(d?.type).toBe('confirm');
        if (d?.type !== 'confirm') return;
        expect(d.title).toBe('Not connected');
        expect(d.text).toBe('Send when back online?');
        expect(d.confirm).toBe('Send');
        expect(d.option?.label).toBe("Don't ask again");
        expect(d.option?.on).toBe(false);
        d.resolve(true);
        await expect(asked).resolves.toBe(true);
        expect(store.settings.get(SEND_OFFLINE)).toBe('');
    });

    it("turns Send while offline on with Don't ask again, and asks no more", async () => {
        const { store } = await rig('waiting');
        const asked = askOfflineSend(store, ACC);
        const d = store.ui.state.dialog;
        if (d?.type !== 'confirm') throw new Error('no question');
        d.option!.on = true;
        d.resolve(true);
        await expect(asked).resolves.toBe(true);
        expect(store.settings.get(SEND_OFFLINE)).toBe('1');
        await expect(askOfflineSend(store, ACC)).resolves.toBe(true);
        expect(store.ui.state.dialog).toBeNull();
    });

    it("keeps the send on Cancel, Don't ask again or not", async () => {
        const { store } = await rig('waiting');
        const asked = askOfflineSend(store, ACC);
        const d = store.ui.state.dialog;
        if (d?.type !== 'confirm') throw new Error('no question');
        d.option!.on = true;
        d.resolve(false);
        await expect(asked).resolves.toBe(false);
        expect(store.settings.get(SEND_OFFLINE)).toBe('');
    });

    it('says why and asks nothing for an account switched off', async () => {
        const { transport, store } = await rig('disconnected');
        await accounts(transport, store, []);
        await expect(askOfflineSend(store, ACC)).resolves.toBe(false);
        expect(store.ui.state.dialog).toBeNull();
        expect(store.ui.state.toast).toBe('Account is off');
    });
});

describe('a reaction while not connected', () => {
    it('is asked about first, and goes on Send', async () => {
        const { transport, store } = await rig('connecting');
        react(store, ACC, PAVEL, { id: 'm1', ts: 1 } as never, '\u{1F44D}');
        expect(transport.calls('message', 'react')).toHaveLength(0);
        const d = store.ui.state.dialog;
        if (d?.type !== 'confirm') throw new Error('no question');
        d.resolve(true);
        await flush();
        expect(transport.calls('message', 'react')).toHaveLength(1);
    });

    it('goes nowhere on Cancel', async () => {
        const { transport, store } = await rig('waiting');
        react(store, ACC, PAVEL, { id: 'm1', ts: 1 } as never, '\u{1F44D}');
        const d = store.ui.state.dialog;
        if (d?.type !== 'confirm') throw new Error('no question');
        d.resolve(false);
        await flush();
        expect(transport.calls('message', 'react')).toHaveLength(0);
    });

    it('goes at once while connected', async () => {
        const { transport, store } = await rig('connected');
        react(store, ACC, PAVEL, { id: 'm1', ts: 1 } as never, '\u{1F44D}');
        expect(store.ui.state.dialog).toBeNull();
        expect(transport.calls('message', 'react')).toHaveLength(1);
    });

    // libtacky 1.5 encrypts it as the chat's messages, and puts ours back itself (`message <Reactions>`).
    it('that could not be encrypted says why once', async () => {
        const { transport, store } = await rig('connected');
        react(store, ACC, PAVEL, { id: 'm1', ts: 1 } as never, '\u{1F44D}');
        transport.fail('message', 'react', 'the reaction was not sent: no usable recipients for pavel: none of its devices is trusted');
        await flush();
        expect(store.ui.state.toast).toBe('Reaction not sent: no usable recipients for pavel: none of its devices is trusted');
    });
});

describe('<aim-composer> held', () => {
    async function composer(set: Partial<AimComposer> = {}) {
        const el = document.createElement('aim-composer') as AimComposer;
        Object.assign(el, set);
        document.body.appendChild(el);
        await el.updateComplete;
        return el;
    }
    const q = <T extends Element = HTMLElement>(el: AimComposer, sel: string) => el.shadowRoot!.querySelector<T>(sel);
    async function typed(el: AimComposer, text: string) {
        const a = q<HTMLTextAreaElement>(el, 'textarea')!;
        a.value = text;
        a.dispatchEvent(new Event('input'));
        await el.updateComplete;
    }
    const enter = (el: AimComposer) =>
        q(el, 'textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, composed: true }));

    it('draws Send inactive yet pressable, titled why', async () => {
        const el = await composer({ hold: { why: 'Connecting…', hard: false } });
        await typed(el, 'hi');
        const send = q<HTMLButtonElement>(el, '.send')!;
        expect(send.disabled).toBe(false);
        expect(send.classList.contains('held')).toBe(true);
        expect(send.getAttribute('aria-disabled')).toBe('true');
        expect(send.title).toBe('Connecting…');
        expect(send.getAttribute('aria-description')).toBe('Connecting…');
        el.hold = null;
        await el.updateComplete;
        expect(send.classList.contains('held')).toBe(false);
        expect(send.hasAttribute('aria-disabled')).toBe(false);
        expect(send.title).toBe('Send');
    });

    it('asks before Enter sends, the words kept in the field on a no and sent on a yes', async () => {
        let answer!: (ok: boolean) => void;
        const gate = vi.fn(() => new Promise<boolean>((r) => (answer = r)));
        const el = await composer({ hold: { why: 'Reconnecting…', hard: false }, sendGate: gate });
        const sent = vi.fn();
        el.addEventListener('compose', sent);
        await typed(el, 'hello');
        enter(el);
        // A second Enter while the question is up asks nothing more.
        enter(el);
        expect(gate).toHaveBeenCalledTimes(1);
        answer(false);
        await flush();
        expect(sent).not.toHaveBeenCalled();
        expect(q<HTMLTextAreaElement>(el, 'textarea')!.value).toBe('hello');

        enter(el);
        expect(gate).toHaveBeenCalledTimes(2);
        answer(true);
        await flush();
        expect(sent).toHaveBeenCalledTimes(1);
        expect((sent.mock.calls[0]![0] as CustomEvent<{ body: string }>).detail.body).toBe('hello');
        expect(q<HTMLTextAreaElement>(el, 'textarea')!.value).toBe('');
    });

    it('asks the Send button and the send menu too (a silent send)', async () => {
        const gate = vi.fn(async () => true);
        const el = await composer({ hold: { why: 'Offline', hard: false }, sendGate: gate, sendMenu: true });
        const sent = vi.fn();
        el.addEventListener('compose', sent);
        let menu: { send: (o: { silent?: boolean }) => void } | null = null;
        el.addEventListener('send-menu', (e) => (menu = (e as CustomEvent).detail));
        await typed(el, 'one');
        q<HTMLButtonElement>(el, '.send')!.click();
        await flush();
        expect(gate).toHaveBeenCalledTimes(1);
        expect(sent).toHaveBeenCalledTimes(1);
        await typed(el, 'two');
        q<HTMLButtonElement>(el, '.send')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
        menu!.send({ silent: true });
        await flush();
        expect(gate).toHaveBeenCalledTimes(2);
        expect((sent.mock.calls[1]![0] as CustomEvent<{ silent?: boolean }>).detail.silent).toBe(true);
    });

    it('asks before a tray of files already going up is sent, an album too, and leaves their uploads alone', async () => {
        // Upload-on-pick (state/staging.ts) starts a file's upload while the
        // account connects; the question comes at Send, as for words.
        let answer!: (ok: boolean) => void;
        const gate = vi.fn(() => new Promise<boolean>((r) => (answer = r)));
        const file = (id: string, name: string) => ({ id, file: new File(['x'], name), name, size: 1, mime: 'image/png', preview: '' });
        const el = await composer({
            hold: { why: 'Connecting…', hard: false },
            sendGate: gate,
            tray: [file('q-1', 'a.png'), file('q-2', 'b.png')],
            staged: {
                'q-1': { state: 'done', loaded: 100, total: 100, error: '' },
                'q-2': { state: 'uploading', loaded: 40, total: 100, error: '' },
            },
        });
        const sent = vi.fn();
        el.addEventListener('compose', sent);
        q<HTMLButtonElement>(el, '.send')!.click();
        expect(gate).toHaveBeenCalledTimes(1);
        answer(false);
        await flush();
        expect(sent).not.toHaveBeenCalled();
        // Still in the tray, the second one's ring still going.
        expect(el.shadowRoot!.querySelectorAll('.tray .tile').length).toBe(2);
        expect(q(el, '.tray .tile .up[role=progressbar]')?.getAttribute('aria-valuenow')).toBe('40');

        q<HTMLButtonElement>(el, '.send')!.click();
        expect(gate).toHaveBeenCalledTimes(2);
        answer(true);
        await flush();
        expect(sent).toHaveBeenCalledTimes(1);
    });

    it('sends without asking when nothing holds it', async () => {
        const gate = vi.fn(async () => false);
        const el = await composer({ sendGate: gate });
        const sent = vi.fn();
        el.addEventListener('compose', sent);
        await typed(el, 'hi');
        enter(el);
        expect(gate).not.toHaveBeenCalled();
        expect(sent).toHaveBeenCalledTimes(1);
    });

    it('greys the record button too, and an account switched off records nothing', async () => {
        stubMedia();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
        const gate = vi.fn(async () => false);
        const el = await composer({ voice: true, hold: { why: 'Account is off', hard: true }, sendGate: gate });
        const mic = q<HTMLButtonElement>(el, '.mic')!;
        expect(mic.classList.contains('held')).toBe(true);
        expect(mic.getAttribute('aria-disabled')).toBe('true');
        expect(mic.title).toBe('Account is off');
        mic.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1 }));
        await vi.advanceTimersByTimeAsync(400);
        await el.updateComplete;
        expect(gate).toHaveBeenCalledTimes(1);
        expect(q(el, '.mic--on')).toBeNull();
        // The keyboard's press likewise.
        mic.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
        await el.updateComplete;
        expect(gate).toHaveBeenCalledTimes(2);
        expect(q(el, '.mic--on')).toBeNull();
    });

    it('records while connecting, and asks before the note goes: a no throws it away', async () => {
        stubMedia();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
        const answers = [false, true];
        const gate = vi.fn(async () => answers.shift()!);
        const el = await composer({ voice: true, hold: { why: 'Connecting…', hard: false }, sendGate: gate });
        const sent = vi.fn();
        el.addEventListener('voice-note', sent);
        // A note's length is read off performance.now: long enough to keep.
        let now = performance.now();
        vi.spyOn(performance, 'now').mockImplementation(() => now);
        for (let i = 0; i < 2; i++) {
            const mic = q<HTMLButtonElement>(el, '.mic')!;
            mic.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
            await vi.advanceTimersByTimeAsync(0);
            now += 1500;
            await vi.advanceTimersByTimeAsync(1500);
            await el.updateComplete;
            expect(q(el, '.mic--on')).not.toBeNull();
            q<HTMLButtonElement>(el, '.mic')!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
            await vi.advanceTimersByTimeAsync(50);
            await el.updateComplete;
        }
        expect(gate).toHaveBeenCalledTimes(2);
        expect(sent).toHaveBeenCalledTimes(1);
    });
});
