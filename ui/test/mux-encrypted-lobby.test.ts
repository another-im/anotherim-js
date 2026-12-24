// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../src/state/store.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MUX_ROOM } from '../src/protocol/mock/mux.js';
import { roomOf, type ChatEntry } from '../src/protocol/model.js';
import { isEncryptedChannel } from '../src/protocol/mux.js';
import { isClearRoom, roomStateFrom, roomSwitchable } from '../src/state/omemo-room.js';
import { markGuestAccount } from '../src/state/guest-link.js';
import { guestCannotWrite } from '../src/views/guest.js';
import { canResendPlain } from '../src/views/chat-actions.js';
import type { Message } from '../src/protocol/model.js';
import '../src/views/features.js';
import '../src/views/muc-details.js';
import type { AimMucDetails } from '../src/views/muc-details.js';
import { roomEncryptionReason, type AimEncryptionInfo } from '../src/views/encryption-info.js';
import '../src/views/chat-view.js';
import '../src/views/chat-list.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimChatList } from '../src/views/chat-list.js';
import { waitUntil } from './timing.js';

/*
 * A MUX room whose own chat (its lobby) is end-to-end encrypted, or not, or
 * has not said (mux-0 §6.4, libtacky 1.5's `mux_encryption` on its row).
 */

const ACC = 'ann@another.im';

afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
});

async function world(encryption?: string) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 4000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    backend.notify('mock', 'mux_room', {});
    await waitUntil(() => store.state.chats.some((c) => c.mux_room));
    const lobby = () => store.state.chats.find((c) => c.groupchat && roomOf(c.jid) === MUX_ROOM)!;
    const says = async (e: string) => {
        backend.notify('mock', 'muxEncryption', { jid: MUX_ROOM, encryption: e });
        await waitUntil(() => lobby().mux_encryption === e);
    };
    if (encryption) await says(encryption);
    return { backend, store, lobby, says };
}

async function view(store: Store, jid: string) {
    await store.openChat(jid, ACC);
    const el = document.createElement('aim-chat-view') as AimChatView;
    const draw = () => {
        const s = store.state;
        el.acc = s.activeAccount;
        el.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
        el.messages = s.messages;
    };
    el.store = store;
    draw();
    store.subscribe(draw);
    document.body.append(el);
    await el.updateComplete;
    const root = el.shadowRoot!;
    return {
        el,
        lock: () => root.querySelector<HTMLButtonElement>('header .tools .lock'),
        composer: () => root.querySelector('aim-composer') as (HTMLElement & { note: string }) | null,
        gate: () => root.querySelector('.room-mode')?.textContent!.trim() ?? '',
    };
}

describe("the encryption of a room's own chat", () => {
    it('omemo: a closed padlock without a switch, no way out in the clear, a composer without a note', async () => {
        const { store, lobby } = await world('omemo');
        const v = await view(store, lobby().jid);
        await waitUntil(() => !!v.lock());
        expect(v.lock()!.classList.contains('channel-lock')).toBe(true);
        expect(v.lock()!.classList.contains('lock--off')).toBe(false);
        expect(v.composer()!.note).toBe('');
        const failed = { is_outgoing: true, server_status: 'failed', fail_reason: 'encrypt', encryption: 'omemo', content: { type: 'text', body: 'x' } } as unknown as Message;
        expect(canResendPlain(store, ACC, lobby(), failed)).toBe(false);
    });

    it('none, in a private room: an open padlock, the note over the field and the mark on its row', async () => {
        const { store, lobby } = await world('none');
        store.api.omemoRoomStatus = () => Promise.resolve({ jid: MUX_ROOM, eligible: true, enabled: false, offered: true, reasons: [], members: [] } as never);
        const v = await view(store, lobby().jid);
        await waitUntil(() => !!v.lock());
        expect(v.lock()!.classList.contains('lock--off')).toBe(true);
        await waitUntil(() => v.composer()?.note === 'Not end-to-end encrypted');
        const list = document.createElement('aim-chat-list') as AimChatList;
        Object.assign(list, { store, chats: [lobby()], state: 'connected' });
        document.body.append(list);
        await list.updateComplete;
        expect(list.shadowRoot!.querySelectorAll('.state.clear')).toHaveLength(1);
    });

    it('none, in a room anyone can join: the padlock alone, no note and no mark', async () => {
        const { store, lobby } = await world('none');
        store.api.omemoRoomStatus = () => Promise.resolve({ jid: MUX_ROOM, eligible: false, enabled: false, offered: false, reasons: ['not_members_only'], members: [] } as never);
        const v = await view(store, lobby().jid);
        await waitUntil(() => !!v.lock());
        expect(v.lock()!.classList.contains('lock--off')).toBe(true);
        expect(v.composer()!.note).toBe('');
        expect(isClearRoom(store, ACC, lobby())).toBe(false);
    });

    it('none, but we encrypt there all the same: nothing says it is not encrypted', async () => {
        const { store, lobby } = await world('none');
        store.api.omemoRoomStatus = () => Promise.resolve({ jid: MUX_ROOM, eligible: true, enabled: true, offered: true, reasons: [], members: [] } as never);
        const v = await view(store, lobby().jid);
        await waitUntil(() => !!v.lock());
        expect(v.lock()!.classList.contains('lock--off')).toBe(false);
        expect(v.composer()!.note).toBe('');
        expect(isClearRoom(store, ACC, lobby())).toBe(false);
    });

    it('unknown: one line says so and what is written waits for the answer, no padlock meanwhile', async () => {
        const w = await world('unknown');
        const v = await view(w.store, w.lobby().jid);
        const line = () => v.el.shadowRoot!.querySelector('.plain-notice')?.textContent!.trim() ?? '';
        await waitUntil(() => line() === 'Waiting for the room to answer…');
        expect(v.gate()).toBe('');
        expect((v.composer() as unknown as { disabled: boolean }).disabled).toBe(false);
        expect(v.lock()).toBeNull();
        await w.says('omemo');
        await waitUntil(() => line() === '');
        expect(v.composer()).not.toBeNull();
    });

    for (const [says, line] of [['unsupported', "This room's encryption needs a newer app."]] as const) {
        it(`${says}: no field to write in and no padlock, one line instead; the draft is back once the room says what it is`, async () => {
            const w = await world(says);
            const v = await view(w.store, w.lobby().jid);
            expect(v.gate()).toBe(line);
            expect(v.composer()).toBeNull();
            expect(v.lock()).toBeNull();
            await w.says('omemo');
            await v.el.updateComplete;
            expect(v.gate()).toBe('');
            expect(v.composer()).not.toBeNull();
        });
    }
});

describe('the room page and the encryption window', () => {
    it('say what the room says, not that it is encrypted with OMEMO', async () => {
        const { store, says } = await world('unsupported');
        const page = document.createElement('aim-muc-details') as AimMucDetails;
        Object.assign(page, { store, acc: ACC, jid: `${MUX_ROOM}` });
        const jid = store.state.chats.find((c) => roomOf(c.jid) === MUX_ROOM)!.jid;
        page.jid = jid;
        const win = document.createElement('aim-encryption-info') as AimEncryptionInfo;
        Object.assign(win, { store, acc: ACC, jid: MUX_ROOM, room: true });
        document.body.append(page, win);
        const line = "This room's encryption needs a newer app.";
        const row = () => page.shadowRoot!.querySelector('.encryption-info .encryption-state')?.textContent!.trim();
        await waitUntil(() => row() === line);
        expect(win.shadowRoot!.querySelector('.status .title')!.textContent).toBe(line);
        await says('omemo');
        await waitUntil(() => row() === 'Encrypted with OMEMO');
    });

    it('keeps the padlock closed where the room says otherwise than libtacky holds it: nothing goes in the clear there', () => {
        const s = roomStateFrom({ channel: 1, eligible: 0, enabled: 1, offered: 0, reasons: ['not_members_only'], members: [] });
        expect(s).toMatchObject({ enabled: true, held: false });
        expect(roomSwitchable(s)).toBe(false);
        expect(roomEncryptionReason(s)).toBe("Messages in this room are end-to-end encrypted to every member's devices.");
    });
});

describe('what a row takes in the clear', () => {
    const c = (over: Partial<ChatEntry>) => ({ jid: `${MUX_ROOM}?join`, groupchat: true, mux_room: MUX_ROOM, ...over }) as ChatEntry;
    it('goes by the word of the room, a channel being encrypted unless it says none', () => {
        expect(isEncryptedChannel(c({}))).toBe(false);
        expect(isEncryptedChannel(c({ mux_encryption: 'none' }))).toBe(false);
        for (const e of ['omemo', 'unknown', 'unsupported']) expect(isEncryptedChannel(c({ mux_encryption: e }))).toBe(true);
        expect(isEncryptedChannel(c({ jid: 'another.dev@mux.another.im?join' }))).toBe(true);
        // A room on a MUX service nothing is known of yet has no mux_room.
        expect(isEncryptedChannel(c({ mux_room: undefined, mux_encryption: 'unknown' }))).toBe(true);
        expect(isEncryptedChannel(c({ mux_room: undefined }))).toBe(false);
    });

    it("tells a guest without an account that it cannot write in a room that is encrypted", async () => {
        const { store } = await world();
        const guest = 'guest-7f3a@anon.another.im';
        markGuestAccount(guest, true);
        expect(guestCannotWrite(store, guest, c({ mux_encryption: 'none' }))).toBe(false);
        expect(guestCannotWrite(store, guest, c({ mux_encryption: 'omemo' }))).toBe(true);
    });
});
