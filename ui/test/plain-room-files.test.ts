// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { CONFIRM_PLAIN_SEND, FILE_NEVER_PLAIN, migrateConfirmPlainSend, preferences } from '../src/state/preferences.js';
import { confirmPlainForward } from '../src/state/forward.js';
import { askPlainRoomFiles } from '../src/state/plain-room-files.js';
import type { AimComposer } from '../src/views/composer.js';
import '../src/views/composer.js';
import { flush } from './fake-transport.js';

/*
 * libtacky issue #79 (the owner, 2026-12-11, and his design of 2026-12-15):
 * with "Always encrypt files before sending" on, a file sent into a room or
 * a one-to-one chat whose message goes in the clear is asked first, as a
 * forward into such a chat is: Cancel or Send unencrypted, which sends it
 * as a plain https upload. Off, nothing is asked. Words alone never are.
 * The raw `confirm_plain_send` is folded into that one setting.
 */

const ACC = 'ann@another.im';
const ROOM = 'tacky@conference.another.im';
const PAVEL = 'pavel@another.im';

async function seeded() {
    const backend = new Backend(new MockTransport({ autoScript: false, accounts: [ACC] }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    expect(store.state.chats.find((c) => c.jid === ROOM)?.groupchat).toBeTruthy();
    return store;
}

/** The room's OMEMO as `on` says, asked by its chat's address (libtacky takes a bare one it has not heard for a person's), every other chat's off. */
function omemo(store: Store, on: boolean) {
    return vi.spyOn(store.api, 'omemoChatState').mockImplementation(async (_acc, jid) => ({ jid, enabled: on && jid === `${ROOM}?join` }) as never);
}

afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

describe('askPlainRoomFiles', () => {
    it('asks once for the batch in a room without OMEMO, and answers as the user does', async () => {
        const store = await seeded();
        omemo(store, false);
        const confirm = vi.spyOn(store.ui, 'confirm').mockResolvedValue(false);
        expect(await askPlainRoomFiles(store, ACC, ROOM, 2)).toBe(false);
        expect(confirm).toHaveBeenCalledTimes(1);
        const ask = confirm.mock.calls[0]![0];
        expect(ask.title).toBe('Send these files unencrypted?');
        expect(ask.text).toBe('tacky is not end-to-end encrypted: the files can be read by the server.');
        expect(ask.confirm).toBe('Send unencrypted');
        confirm.mockResolvedValue(true);
        expect(await askPlainRoomFiles(store, ACC, ROOM, 1)).toBe(true);
        expect(confirm.mock.calls[1]![0].title).toBe('Send this file unencrypted?');
    });

    it('asks when the room state cannot be read', async () => {
        const store = await seeded();
        vi.spyOn(store.api, 'omemoChatState').mockRejectedValue(new Error('not connected'));
        const confirm = vi.spyOn(store.ui, 'confirm').mockResolvedValue(false);
        expect(await askPlainRoomFiles(store, ACC, ROOM, 1)).toBe(false);
        expect(confirm).toHaveBeenCalledTimes(1);
    });

    it('does not ask in an OMEMO room', async () => {
        const store = await seeded();
        omemo(store, true);
        const confirm = vi.spyOn(store.ui, 'confirm');
        expect(await askPlainRoomFiles(store, ACC, ROOM, 1)).toBe(true);
        expect(confirm).not.toHaveBeenCalled();
    });

    it('asks in a one-to-one chat without OMEMO, and not in one under OMEMO (the owner, 2026-12-11)', async () => {
        const store = await seeded();
        const state = vi.spyOn(store.api, 'omemoChatState').mockImplementation(async (_acc, jid) => ({ jid, enabled: false }) as never);
        const confirm = vi.spyOn(store.ui, 'confirm').mockResolvedValue(false);
        expect(await askPlainRoomFiles(store, ACC, PAVEL, 1)).toBe(false);
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(confirm.mock.calls[0]![0].title).toBe('Send this file unencrypted?');
        expect(confirm.mock.calls[0]![0].text).toMatch(/is not end-to-end encrypted: the file can be read by the server\.$/);
        state.mockImplementation(async (_acc, jid) => ({ jid, enabled: true }) as never);
        expect(await askPlainRoomFiles(store, ACC, PAVEL, 1)).toBe(true);
        expect(confirm).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['a contact never written to', 'new@example.net'],
        ['a room that has not said', ROOM],
    ])('asks at once in an app that is not connected, where the word is unknown: %s', async (_n, jid) => {
        const store = await seeded();
        vi.spyOn(store.api, 'omemoChatState').mockResolvedValue({ enabled: true, explicit: false, peer_supports: 'unknown' } as never);
        vi.spyOn(store.api, 'omemoRoomStatus').mockResolvedValue({ enabled: true, reasons: ['unknown'] } as never);
        const owe = vi.spyOn(store, 'oweAsk');
        const confirm = vi.spyOn(store.ui, 'confirm').mockResolvedValue(false);
        // Connected, a row asks once it is known: it goes, the question owed.
        Object.defineProperty(store.backend, 'hostUploads', { value: true });
        store.state.connState[ACC] = 'connected';
        expect(await askPlainRoomFiles(store, ACC, jid, 1)).toBe(true);
        expect(owe).toHaveBeenLastCalledWith(ACC, jid, true, false);
        expect(confirm).not.toHaveBeenCalled();
        store.state.connState[ACC] = 'disconnected';
        expect(await askPlainRoomFiles(store, ACC, jid, 1)).toBe(false);
        expect(confirm.mock.calls[0]![0].text).toMatch(/^Whether .+ is encrypted is not known yet: the server may be able to read this\.$/);
        // Nothing in it states as a fact that the file goes in the clear.
        expect(confirm.mock.calls[0]![0]).toMatchObject({ title: 'Send this file?', confirm: 'Send' });
        expect(owe).toHaveBeenLastCalledWith(ACC, jid, false, false);
        confirm.mockResolvedValue(true);
        expect(await askPlainRoomFiles(store, ACC, jid, 1)).toBe(true);
        expect(owe).toHaveBeenLastCalledWith(ACC, jid, false, true);
    });

    it('does not ask in a secret chat or a gateway contact\'s chat', async () => {
        const store = await seeded();
        omemo(store, false);
        const confirm = vi.spyOn(store.ui, 'confirm');
        expect(await askPlainRoomFiles(store, ACC, '123+e2e-5@telegram.example.org', 1)).toBe(true);
        const gw = await import('../src/state/gateway-chat.js');
        vi.spyOn(gw.gatewayChats(store), 'gatewayFor').mockImplementation(((_a: string, j: string) => (j === PAVEL ? { kind: 'telegram' } : null)) as never);
        expect(await askPlainRoomFiles(store, ACC, PAVEL, 1)).toBe(true);
        expect(confirm).not.toHaveBeenCalled();
    });

    it('does not ask with "Always encrypt files before sending" off', async () => {
        const store = await seeded();
        store.settings.set(FILE_NEVER_PLAIN, '0');
        const state = omemo(store, false);
        const confirm = vi.spyOn(store.ui, 'confirm');
        expect(await askPlainRoomFiles(store, ACC, ROOM, 3)).toBe(true);
        expect(confirm).not.toHaveBeenCalled();
        expect(state).not.toHaveBeenCalled();
    });
});

describe('"Always encrypt files before sending" (file_never_plain) is the one switch', () => {
    const target = { jid: ROOM, name: 'tacky', groupchat: true };

    it('asks by default, for a file and for a forward, which says the file goes up unencrypted', async () => {
        const store = await seeded();
        omemo(store, false);
        const confirm = vi.spyOn(store.ui, 'confirm').mockResolvedValue(false);
        expect(await askPlainRoomFiles(store, ACC, ROOM, 1)).toBe(false);
        expect(await confirmPlainForward(store, [target], 1)).toBe(false);
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(confirm.mock.calls[1]![0].title).toBe('Send this file unencrypted?');
        expect(confirm.mock.calls[1]![0].text).toBe('tacky is not end-to-end encrypted: the file is re-uploaded unencrypted, readable by the server.');
        expect(confirm.mock.calls[1]![0].confirm).toBe('Send unencrypted');
    });

    it('off sends unasked, for a file and for a forward', async () => {
        const store = await seeded();
        store.settings.set(FILE_NEVER_PLAIN, '0');
        omemo(store, false);
        const confirm = vi.spyOn(store.ui, 'confirm').mockResolvedValue(false);
        expect(await askPlainRoomFiles(store, ACC, ROOM, 2)).toBe(true);
        expect(await confirmPlainForward(store, [target], 2)).toBe(true);
        expect(confirm).not.toHaveBeenCalled();
    });

    it('a stored confirm_plain_send no longer matters once read, and is moved into it: 0 turns the question off, 1 keeps it on', async () => {
        const store = await seeded();
        omemo(store, false);
        store.settings.set(CONFIRM_PLAIN_SEND, '0');
        migrateConfirmPlainSend(store);
        expect(store.settings.get(FILE_NEVER_PLAIN)).toBe('0');
        expect(store.settings.get(CONFIRM_PLAIN_SEND)).toBe('');
        const confirm = vi.spyOn(store.ui, 'confirm').mockResolvedValue(false);
        expect(await askPlainRoomFiles(store, ACC, ROOM, 1)).toBe(true);
        expect(confirm).not.toHaveBeenCalled();

        store.settings.set(CONFIRM_PLAIN_SEND, '1');
        migrateConfirmPlainSend(store);
        expect(store.settings.get(FILE_NEVER_PLAIN)).toBe('1');
        expect(store.settings.get(CONFIRM_PLAIN_SEND)).toBe('');
        expect(await askPlainRoomFiles(store, ACC, ROOM, 1)).toBe(false);
        expect(confirm).toHaveBeenCalledTimes(1);
    });

    it('an unset confirm_plain_send leaves the setting as it was', async () => {
        const store = await seeded();
        store.settings.set(FILE_NEVER_PLAIN, '0');
        migrateConfirmPlainSend(store);
        expect(store.settings.get(FILE_NEVER_PLAIN)).toBe('0');
    });

    it('the store moves it when it opens (Preferences.refresh)', async () => {
        const store = await seeded();
        store.settings.set(CONFIRM_PLAIN_SEND, '0');
        await preferences(store).refresh();
        expect(store.settings.get(FILE_NEVER_PLAIN)).toBe('0');
        expect(store.settings.get(CONFIRM_PLAIN_SEND)).toBe('');
    });
});

describe('the composer’s fileGate', () => {
    async function composer(set: Partial<AimComposer>) {
        const el = document.createElement('aim-composer') as AimComposer;
        Object.assign(el, set);
        document.body.appendChild(el);
        await el.updateComplete;
        return el;
    }
    const q = <T extends Element = HTMLElement>(el: AimComposer, sel: string) => el.shadowRoot!.querySelector<T>(sel);
    const file = (id: string, name: string) => ({ id, file: new File(['x'], name), name, size: 1, mime: 'image/png', preview: '' });

    it('asks before the tray goes, with how many: Cancel sends nothing and keeps the tray and the words', async () => {
        let answer!: (ok: boolean) => void;
        const gate = vi.fn((_n: number) => new Promise<boolean>((r) => (answer = r)));
        const el = await composer({ fileGate: gate, tray: [file('q-1', 'a.png'), file('q-2', 'b.png')] });
        const sent = vi.fn();
        el.addEventListener('compose', sent);
        const area = q<HTMLTextAreaElement>(el, 'textarea')!;
        area.value = 'look';
        area.dispatchEvent(new Event('input'));
        await el.updateComplete;
        q<HTMLButtonElement>(el, '.send')!.click();
        // A second press while the question is up asks nothing more.
        q<HTMLButtonElement>(el, '.send')!.click();
        expect(gate).toHaveBeenCalledTimes(1);
        expect(gate).toHaveBeenCalledWith(2);
        answer(false);
        await flush();
        await el.updateComplete;
        expect(sent).not.toHaveBeenCalled();
        expect(el.shadowRoot!.querySelectorAll('.tray .tile').length).toBe(2);
        expect(q<HTMLTextAreaElement>(el, 'textarea')!.value).toBe('look');

        q<HTMLButtonElement>(el, '.send')!.click();
        expect(gate).toHaveBeenCalledTimes(2);
        answer(true);
        await flush();
        expect(sent).toHaveBeenCalledTimes(1);
        expect((sent.mock.calls[0]![0] as CustomEvent<{ body: string }>).detail.body).toBe('look');
    });

    it('does not ask for words alone', async () => {
        const gate = vi.fn(async () => false);
        const el = await composer({ fileGate: gate });
        const sent = vi.fn();
        el.addEventListener('compose', sent);
        const area = q<HTMLTextAreaElement>(el, 'textarea')!;
        area.value = 'hi';
        area.dispatchEvent(new Event('input'));
        await el.updateComplete;
        q<HTMLButtonElement>(el, '.send')!.click();
        expect(gate).not.toHaveBeenCalled();
        expect(sent).toHaveBeenCalledTimes(1);
    });

    it('asks after the offline question, and only when that one lets it go', async () => {
        const order: string[] = [];
        const sendGate = vi.fn(async () => (order.push('offline'), false));
        const fileGate = vi.fn(async () => (order.push('file'), true));
        const el = await composer({ hold: { why: 'Connecting…', hard: false }, sendGate, fileGate, tray: [file('q-1', 'a.png')] });
        const sent = vi.fn();
        el.addEventListener('compose', sent);
        q<HTMLButtonElement>(el, '.send')!.click();
        await flush();
        expect(order).toEqual(['offline']);
        expect(sent).not.toHaveBeenCalled();
        sendGate.mockImplementation(async () => (order.push('offline'), true));
        q<HTMLButtonElement>(el, '.send')!.click();
        await flush();
        expect(order).toEqual(['offline', 'offline', 'file']);
        expect(sent).toHaveBeenCalledTimes(1);
    });
});
