// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MUX_ROOM } from '../src/protocol/mock/mux.js';
import { roomOf } from '../src/protocol/model.js';
import { forgetLocal } from '../src/state/local-keys.js';
import { mux } from '../src/state/mux.js';
import '../src/views/features.js';
import '../src/views/room-sheet.js';
import type { AimRoomSheet } from '../src/views/room-sheet.js';
import { waitUntil } from './timing.js';

/*
 * New room on a MUX service that can make a room's own chat end-to-end
 * encrypted (mux-0 §6.4, `policy.encrypted_lobby`): asked for a private
 * group and a team, on unless turned off, fixed at the making; and what is
 * said when the room says otherwise than asked, or than it did.
 */

const ACC = 'ann@another.im';

afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
    localStorage.clear();
});

async function world(o: { on?: boolean } = {}) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 4000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    backend.notify('mock', 'encryptedLobby', { on: o.on ?? true });
    const sent: Array<Record<string, unknown>> = [];
    const request = backend.request.bind(backend);
    backend.request = ((module: string, method: string, args: Record<string, unknown> = {}) => {
        if (module === 'mux' && method === 'create') sent.push(args);
        return request(module, method, args as never);
    }) as typeof backend.request;
    await waitUntil(() => mux(store).services(ACC) !== null);
    return { backend, store, sent };
}

async function sheet(store: Store) {
    const el = document.createElement('aim-room-sheet') as AimRoomSheet;
    Object.assign(el, { store, acc: ACC, mode: 'create', prefill: 'Family' });
    let closed = 0;
    el.addEventListener('close', () => closed++);
    document.body.append(el);
    await el.updateComplete;
    const root = el.shadowRoot!;
    const toggle = () => root.querySelector<HTMLInputElement>('label.encryption input');
    const set = async (sel: string, value: string | boolean) => {
        if (!root.querySelector('#room-advanced')) {
            root.querySelector<HTMLButtonElement>('.advanced')!.click();
            await el.updateComplete;
        }
        const f = root.querySelector<HTMLInputElement>(sel)!;
        if (typeof value === 'boolean') f.checked = value;
        else f.value = value;
        f.dispatchEvent(new Event('change'));
        await el.updateComplete;
    };
    return {
        el,
        root,
        toggle,
        set,
        line: () => root.querySelector('.encryption-note')?.textContent!.trim() ?? '',
        create: () => void root.querySelector<HTMLFormElement>('#create-room')!.dispatchEvent(new Event('submit', { cancelable: true })),
        closed: () => closed,
    };
}

describe('a new private room and its encryption', () => {
    it('is encrypted unless turned off, and says before that the members see the addresses', async () => {
        const { store, sent } = await world();
        const s = await sheet(store);
        expect(s.toggle()!.checked).toBe(true);
        expect(s.line()).toBe("Every member sees every member's address.");
        s.create();
        await waitUntil(() => s.closed() === 1);
        expect(sent[0]).toMatchObject({ template: 'private-group', encryption: 'omemo' });
        const room = String(store.ui.state.sheets.at(-1)!.props.jid);
        await waitUntil(() => store.state.chats.some((c) => roomOf(c.jid) === room && c.mux_encryption === 'omemo'));
    });

    it('turned off, says what that means and is made in the clear', async () => {
        const { store, sent } = await world();
        const s = await sheet(store);
        s.toggle()!.click();
        await s.el.updateComplete;
        expect(s.line()).toBe("The server and everyone let in can read it. Can't be changed later.");
        s.create();
        await waitUntil(() => s.closed() === 1);
        expect(sent[0]).toMatchObject({ encryption: 'none' });
    });

    it('is asked for a team too, not for a community, a public or an open room, and nothing about it is sent then', async () => {
        const { store, sent } = await world();
        const s = await sheet(store);
        await s.set('select.template', 'team');
        expect(s.toggle()).not.toBeNull();
        await s.set('select.template', 'community');
        expect(s.toggle()).toBeNull();
        await s.set('select.template', 'team');
        await s.set('input.listed', true);
        expect(s.toggle()).toBeNull();
        await s.set('input.listed', false);
        await s.set('select.join-model', 'open');
        expect(s.toggle()).toBeNull();
        expect(s.line()).toBe('');
        s.create();
        await waitUntil(() => s.closed() === 1);
        expect(sent[0]).not.toHaveProperty('encryption');
    });

    it('is not asked where the service does not say it can, and nothing is sent', async () => {
        const { store, sent } = await world({ on: false });
        const s = await sheet(store);
        expect(s.toggle()).toBeNull();
        s.create();
        await waitUntil(() => s.closed() === 1);
        expect(sent[0]).not.toHaveProperty('encryption');
    });

    for (const [asked, makes, words] of [
        ['omemo', 'none', 'The room was made, but it is not encrypted.'],
        ['none', 'omemo', 'The room was made, but it is encrypted.'],
        ['omemo', 'unsupported', "The room was made, but the server didn't say whether it is encrypted."],
    ] as const) {
        it(`made ${makes} where ${asked} was asked: says what it is, and offers to open it`, async () => {
            const { backend, store } = await world();
            const s = await sheet(store);
            if (asked === 'none') {
                s.toggle()!.click();
                await s.el.updateComplete;
            }
            backend.notify('mock', 'encryptedLobby', { makes });
            s.create();
            await waitUntil(() => !!s.root.querySelector('.made'));
            expect(s.root.querySelector('.made')!.textContent).toBe(words);
            expect(s.root.querySelector('form')).toBeNull();
            const buttons = [...s.root.querySelectorAll('button')];
            expect(buttons.map((b) => b.textContent!.trim())).toEqual(['Close', 'Open']);
            buttons[1]!.click();
            expect(s.closed()).toBe(1);
            const page = store.ui.state.sheets.at(-1)!;
            expect(page.kind).toBe('mux-room');
            // The room exists and is ours, its chat in the list.
            await waitUntil(() => store.state.chats.some((c) => roomOf(c.jid) === String(page.props.jid)));
        });
    }

    it("says that the server makes none in the app's words when the service changed its mind", async () => {
        const { backend, store } = await world();
        const s = await sheet(store);
        backend.notify('mock', 'encryptedLobby', { on: false });
        s.create();
        await waitUntil(() => !!s.root.querySelector('p.error'));
        expect(s.root.querySelector('p.error')!.textContent).toBe('This server has no encrypted rooms');
        expect(s.closed()).toBe(0);
    });
});

describe('a room that says another encryption than it did', () => {
    const conflict = (backend: Backend, claimed: string) =>
        backend.notify('mock', 'emit', { module: 'mux', name: 'ModeConflict', args: { acc: ACC, room: MUX_ROOM, channel: MUX_ROOM, kept: 'encrypted', claimed } });

    it('is told once on this device, by its name, and offers to open it', async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.some((c) => c.mux_room));
        conflict(backend, 'clear');
        await waitUntil(() => !!store.ui.state.dialog);
        const d = store.ui.state.dialog as { title: string; confirm?: string; resolve: (ok: boolean) => void };
        expect(d.title).toBe('Another IM changed its encryption. Messages here are encrypted.');
        expect(d.confirm).toBe('Open');
        d.resolve(true);
        await waitUntil(() => roomOf(store.state.openChat ?? '') === MUX_ROOM);
        // libtacky tells it again at each start.
        conflict(backend, 'clear');
        await new Promise((r) => setTimeout(r, 30));
        expect(store.ui.state.dialog).toBeNull();
        // What it was told of goes with the account.
        expect(localStorage.getItem('aim.mux.conflicts')).toContain(MUX_ROOM);
        forgetLocal(ACC);
        expect(localStorage.getItem('aim.mux.conflicts')).toBeNull();
    });
});
