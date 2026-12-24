// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { render } from 'lit';
import { icon, type IconName } from '../src/views/icon.js';
import { Backend } from '../src/protocol/backend.js';
import type { Args, InboundFrame, JsonValue } from '../src/protocol/frames.js';
import type { OmemoMemberKeys, OmemoRoomStatus } from '../src/protocol/generated/api.js';
import { keyOf } from '../src/protocol/message-key.js';
import type { Message } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MOCK_GATEWAY_ROOM } from '../src/protocol/mock/rooms.js';
import { omemoRooms, roomOmemoImpossible, roomStateFrom, roomSwitchable } from '../src/state/omemo-room.js';
import { roomWord } from '../src/state/room-word.js';
import { Store } from '../src/state/store.js';
import { canEnable, roomEncryptionReason, roomEncryptionTitle } from '../src/views/encryption-info.js';
import { unreachableReason } from '../src/state/omemo-room.js';
import type { AimEncryptionInfo } from '../src/views/encryption-info.js';
import type { AimMucDetails } from '../src/views/muc-details.js';
import { viewXml } from '../src/views/chat-actions.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/composer.js';
import '../src/views/encryption-info.js';
import '../src/views/muc-details.js';
import '../src/views/overlays.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { WAIT } from './timing.js';

/*
 * OMEMO in a room (XEP-0384 §5.7, libtacky's `omemo room_status`): the
 * composer's padlock, the "not encrypted" line, the room's Encryption
 * information window, the room page's row, and the line that names who a
 * send that failed closed could not be encrypted to. The mock's `tacky`
 * room is members-only and non-anonymous, so eligible and on by default;
 * a room that is not is the status stubbed.
 */

const ACC = 'ann@another.im';
const ROOM = 'tacky@conference.another.im';
const GATEWAY_ROOM = MOCK_GATEWAY_ROOM;
const PUBLIC_LINE = 'Anyone can join: end-to-end encryption is impossible here';
const ANON_LINE = "Members' addresses are hidden: end-to-end encryption is impossible here";
/** A public, semi-anonymous room, as libtacky reports one (issue #221). */
const PUBLIC_ROOM = { eligible: false, enabled: false, offered: false, reasons: ['not_members_only', 'anonymous'], members: [], member_list: 'none' };

const settle = () => new Promise((r) => setTimeout(r, 20));

type Shadowed = HTMLElement & { updateComplete: Promise<unknown>; shadowRoot: ShadowRoot };

/** One member's keys as room_status counts them: one trusted key by default. */
function keys(jid: string, over: Partial<OmemoMemberKeys> = {}): OmemoMemberKeys {
    return { jid, keys: 1, trusted: 1, undecided: 0, untrusted: 0, compromised: 0, attention: false, reason: '', guest: false, ...over };
}

function status(over: Partial<OmemoRoomStatus>): OmemoRoomStatus {
    return {
        jid: ROOM,
        channel: false,
        eligible: true,
        enabled: true,
        reasons: [],
        members: [keys('mira@example.org'), keys('pavel@another.im')],
        attention: 0,
        offered: true,
        member_list: 'complete',
        profile: '',
        unreachable: [],
        unreachable_sent: false,
        ...over,
    };
}

/** The mock backend with the room open, every frame the page sent kept, and a way to deliver an event. */
async function page(stub?: OmemoRoomStatus, room = ROOM, mux = false, chatState?: { enabled: boolean; explicit: boolean }) {
    const transport = new MockTransport({ autoScript: false });
    let inject: (f: InboundFrame) => void = () => undefined;
    const start = transport.start.bind(transport);
    transport.start = (fn) => {
        inject = fn;
        return start(fn);
    };
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    if (stub) vi.spyOn(store.api, 'omemoRoomStatus').mockResolvedValue(stub);
    if (chatState) vi.spyOn(store.api, 'omemoChatState').mockResolvedValue(chatState as never);
    // The mock's Telegram group is in the chat list only once asked for.
    if (room === GATEWAY_ROOM) {
        backend.notify('mock', 'gateway_room', {});
        await settle();
    }
    // A MUX room and its channels' rows (mock/mux.ts).
    if (mux) {
        backend.notify('mock', 'mux_room', {});
        for (let i = 0; i < 100 && !store.state.chats.some((c) => c.jid === room); i++) await settle();
    }
    await store.openChat(room);
    const sent: Array<[string, string, Args]> = [];
    const notify = backend.notify.bind(backend);
    vi.spyOn(backend, 'notify').mockImplementation((m, n, a) => {
        sent.push([m, n, a ?? {}]);
        notify(m, n, a);
    });
    // Requests too (`omemo set_mode` is one).
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation((m, n, a) => {
        sent.push([m, n, a ?? {}]);
        return request(m, n, a);
    });
    const frames = (m: string, n: string) => sent.filter((f) => f[0] === m && f[1] === n).map((f) => f[2]);
    const view = document.createElement('aim-chat-view') as AimChatView;
    const draw = () => {
        const s = store.state;
        view.acc = s.activeAccount;
        view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
        view.messages = s.messages;
    };
    view.store = store;
    draw();
    store.subscribe(draw);
    document.body.appendChild(view);
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.appendChild(overlays);
    await settle();
    await view.updateComplete;
    const composer = view.shadowRoot!.querySelector('aim-composer') as Shadowed;
    await composer.updateComplete;
    const lock = () => view.shadowRoot!.querySelector<HTMLButtonElement>('header .tools .lock');
    // The padlock is drawn once the room's encryption is known.
    for (let i = 0; i < 100 && !lock(); i++) {
        await settle();
        await view.updateComplete;
    }
    const notice = () => view.shadowRoot!.querySelector<HTMLElement>('.plain-notice');
    const event = (name: string, args: Record<string, JsonValue>) => inject(['event', 'omemo', name, args]);
    /** The session's word: `disconnected`, then `connected` is a connection made anew. */
    const conn = (state: string) => inject(['event', 'conn', 'State', { acc: ACC, state }]);
    const redraw = async () => {
        await settle();
        await view.updateComplete;
        await composer.updateComplete;
    };
    const done = async () => {
        await backend.stop();
        view.remove();
        overlays.remove();
    };
    return { store, view, overlays, frames, lock, notice, event, conn, redraw, done };
}

/** The room's Encryption information window, its reads answered by the mock. */
async function info(store: Store, room = ROOM) {
    const el = document.createElement('aim-encryption-info') as AimEncryptionInfo;
    el.store = store;
    el.acc = ACC;
    el.jid = room;
    el.room = true;
    document.body.appendChild(el);
    await settle();
    await el.updateComplete;
    return el;
}

describe('the room state line', () => {
    it('reads a room_status reply; a room on without being eligible was encrypted before (libtacky 1.4.3)', () => {
        expect(roomStateFrom(status({}))).toMatchObject({ known: true, eligible: true, enabled: true, memberList: 'complete' });
        expect(roomStateFrom(status({ eligible: false, enabled: true, reasons: ['anonymous'] }))).toMatchObject({ enabled: true, held: true });
        expect(roomStateFrom(status({ eligible: false, enabled: false, reasons: ['anonymous'] }))).toMatchObject({ enabled: false, held: false });
        // Not told yet what the room is: nothing is refused, and nothing is claimed, whatever `enabled` says.
        for (const enabled of [true, false]) {
            expect(roomStateFrom(status({ eligible: false, enabled, reasons: ['unknown'] }))).toMatchObject({ known: false, waiting: true, enabled: false, held: false });
        }
    });

    it('says what a room that cannot use OMEMO is missing', () => {
        const s = (over: Partial<OmemoRoomStatus>) => roomStateFrom(status(over));
        expect(roomEncryptionTitle(s({}))).toBe('Encrypted with OMEMO');
        expect(roomEncryptionTitle(s({ eligible: false, enabled: false, reasons: ['anonymous'] }))).toBe('Not encrypted');
        expect(roomEncryptionReason(s({ eligible: false, enabled: false, reasons: ['not_members_only'] }))).toBe(PUBLIC_LINE);
        expect(roomEncryptionReason(s({ eligible: false, enabled: false, reasons: ['anonymous'] }))).toBe(ANON_LINE);
        expect(roomEncryptionReason(s({ eligible: false, enabled: false, reasons: ['not_members_only', 'anonymous'] }))).toBe(PUBLIC_LINE);
        expect(roomEncryptionReason(s({ eligible: false, enabled: false, reasons: ['unknown'] }))).toBe('Join the room to see whether it can be encrypted.');
        expect(roomEncryptionReason(s({ enabled: false }))).toMatch(/^Turned off by you/);
        expect(unreachableReason('no_devices')).toBe('no device with OMEMO keys');
    });
});

describe('the padlock in a room', () => {
    it('is closed in an eligible room, opens the OMEMO keys window on a tap, and switches nothing', async () => {
        const { store, frames, lock, notice, done } = await page();
        expect(lock()).not.toBeNull();
        expect(lock()!.classList.contains('lock--off')).toBe(false);
        expect(notice()).toBeNull();
        lock()!.click();
        expect(frames('omemo', 'set_enabled')).toEqual([]);
        expect(store.ui.state.menu).toBeNull();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'encryption-info', props: { acc: ACC, jid: ROOM, room: true } });
        await done();
    });

    it('shows no "not encrypted" line in a room switched off, only the open padlock', async () => {
        const { store, lock, notice, redraw, done } = await page();
        omemoRooms(store).setEnabled(ACC, ROOM, false);
        await redraw();
        expect(lock()!.classList.contains('lock--off')).toBe(true);
        expect(notice()).toBeNull();
        omemoRooms(store).setEnabled(ACC, ROOM, true);
        await redraw();
        expect(lock()!.classList.contains('lock--off')).toBe(false);
        expect(notice()).toBeNull();
        await done();
    });

    for (const enabled of [true, false])
        it(`claims nothing while the room has not said what it is (libtacky's enabled ${enabled}): no padlock, one line, writing allowed; its answer draws it`, async () => {
            const SILENT = status({ eligible: false, enabled, offered: false, reasons: ['unknown'], members: [], member_list: 'none' });
            const { store, view, lock, notice, event, redraw, done } = await page(SILENT);
            expect(lock()).toBeNull();
            expect(notice()!.textContent!.trim()).toBe('Waiting for the room to answer…');
            expect(view.shadowRoot!.textContent).not.toMatch(/not end-to-end encrypted/i);
            expect((view.shadowRoot!.querySelector('aim-composer') as unknown as { disabled: boolean }).disabled).toBe(false);
            const el = await info(store);
            expect(el.shadowRoot!.querySelector('.status .title')!.textContent).toBe('Checking encryption…');
            expect(el.shadowRoot!.querySelector('.status')!.classList.contains('on')).toBe(false);
            expect(el.shadowRoot!.querySelector('.status')!.classList.contains('off')).toBe(false);
            el.remove();
            event('RoomStatus', { acc: ACC, jid: ROOM, status: status({}) as unknown as JsonValue });
            await redraw();
            expect(notice()).toBeNull();
            expect(lock()!.classList.contains('lock--off')).toBe(false);
            await done();
        });

    it('shows the user\'s own off in a room not heard yet: the open padlock and its ordinary words, no line; its answer draws the room', async () => {
        const OFF = status({ eligible: false, enabled: false, offered: false, reasons: ['unknown'], members: [], member_list: 'none' });
        const { store, lock, notice, event, redraw, done } = await page(OFF, ROOM, false, { enabled: false, explicit: true });
        expect(lock()!.classList.contains('lock--off')).toBe(true);
        expect(lock()!.title).toBe('Not end-to-end encrypted');
        expect(notice()).toBeNull();
        const el = await info(store);
        expect(el.shadowRoot!.querySelector('.status .title')!.textContent).toBe('Not encrypted');
        expect(el.shadowRoot!.querySelector('.status .why')!.textContent).toBe('Turned off by you. Messages in this room are sent without end-to-end encryption.');
        expect(el.shadowRoot!.querySelector('.status')!.classList.contains('off')).toBe(true);
        el.remove();
        // The upload guard goes by libtacky's word alone: it still waits.
        expect(await roomWord(store.api, ACC, ROOM)).toBe('unknown');
        event('RoomStatus', { acc: ACC, jid: ROOM, status: status({ enabled: false }) as unknown as JsonValue });
        await redraw();
        expect(lock()!.classList.contains('lock--off')).toBe(true);
        expect(roomSwitchable(omemoRooms(store).get(ACC, ROOM))).toBe(true);
        await done();
    });

    it('draws no padlock for an off nobody chose, nor for one asked about before the room answered', async () => {
        const SILENT = status({ eligible: false, enabled: false, offered: false, reasons: ['unknown'], members: [], member_list: 'none' });
        const { store, lock, notice, event, redraw, done } = await page(SILENT, ROOM, false, { enabled: false, explicit: false });
        expect(lock()).toBeNull();
        expect(notice()!.textContent!.trim()).toBe('Waiting for the room to answer…');
        let say: (v: unknown) => void = () => undefined;
        vi.spyOn(store.api, 'omemoChatState').mockReturnValue(new Promise((r) => (say = r as typeof say)) as never);
        event('RoomStatus', { acc: ACC, jid: ROOM, status: SILENT as unknown as JsonValue });
        event('RoomStatus', { acc: ACC, jid: ROOM, status: status({}) as unknown as JsonValue });
        say({ enabled: false, explicit: true });
        await redraw();
        expect(lock()!.classList.contains('lock--off')).toBe(false);
        await done();
    });

    it('a message of ours waiting in it wears no shield and names no version, though its row says omemo; the answer brings both', async () => {
        const { store, view, event, redraw, done } = await page(status({ eligible: false, enabled: true, offered: false, reasons: ['unknown'], members: [], member_list: 'none' }));
        const own = { ...store.state.messages.find((m) => m.is_outgoing && m.content?.type === 'text')!, encryption: 'omemo', omemo_profiles: ['v2'] } as Message;
        const theirs = { ...store.state.messages.find((m) => !m.is_outgoing && m.content?.type === 'text')!, encryption: 'omemo', omemo_profiles: ['v2'] } as Message;
        const at = (m: Message) => ({ shield: !!view.shadowRoot!.querySelector(`aim-message-row[data-key="${keyOf(m)}"]`)!.shadowRoot!.querySelector('.meta .omemo') });
        const show = async (m: Message, server_status: string) => {
            view.messages = [theirs, { ...m, server_status } as Message];
            await redraw();
            const row = view.shadowRoot!.querySelector(`aim-message-row[data-key="${keyOf(m)}"]`) as unknown as { updateComplete: Promise<unknown> };
            await row.updateComplete;
            viewXml(store, ACC, ROOM, { ...m, server_status } as Message);
            const version = (store.ui.state.sheets.at(-1)!.props as { version: string }).version;
            store.ui.close();
            return { ...at(m), version };
        };
        expect(await show(own, 'pending')).toEqual({ shield: false, version: '' });
        expect(await show(own, 'failed')).toEqual({ shield: false, version: '' });
        // What is sent, and what came, is as its row says.
        expect((await show(own, '')).shield).toBe(true);
        expect(at(theirs).shield).toBe(true);
        event('RoomStatus', { acc: ACC, jid: ROOM, status: status({}) as unknown as JsonValue });
        expect(await show(own, 'pending')).toEqual({ shield: true, version: 'OMEMO 2' });
        await done();
    });

    it('a row whose encryption is not known yet (`unknown`, libtacky 1.5) is drawn neither encrypted nor in the clear', async () => {
        const { store, view, redraw, done } = await page();
        const own = store.state.messages.find((m) => m.is_outgoing && m.content?.type === 'text')!;
        const draw = async (encryption: string) => {
            const mine = [{ ...own, encryption, server_status: 'pending' } as Message];
            // What the start still reads (a switch, a version) hands the view the store's own rows again: ours are put back until they stand.
            do {
                view.messages = mine;
                await redraw();
            } while (view.messages !== mine);
            const row = view.shadowRoot!.querySelector(`aim-message-row[data-key="${keyOf(own)}"]`) as unknown as { exposed: boolean; updateComplete: Promise<unknown>; shadowRoot: ShadowRoot };
            await row.updateComplete;
            return [!!row.shadowRoot.querySelector('.meta .omemo'), row.exposed];
        };
        expect(await draw('omemo')).toEqual([true, false]);
        expect(await draw('unknown')).toEqual([false, false]);
        expect(await draw('')).toEqual([false, true]);
        await done();
    });

    it('stays as it was known while the room has not answered a new connection', async () => {
        const { store, lock, notice, conn, redraw, done } = await page();
        expect(lock()!.classList.contains('lock--off')).toBe(false);
        const asked = vi.spyOn(store.api, 'omemoRoomStatus').mockResolvedValue(status({ eligible: false, enabled: true, offered: false, reasons: ['unknown'], members: [], member_list: 'none' }));
        conn('disconnected');
        conn('connected');
        for (let i = 0; i < 4; i++) await redraw();
        expect(asked).toHaveBeenCalled();
        expect(lock()!.classList.contains('lock--off')).toBe(false);
        expect(notice()).toBeNull();
        await done();
    });

    it('is open in a room that cannot use OMEMO, with no line over the composer', async () => {
        const { lock, notice, done } = await page(status({ eligible: false, enabled: false, reasons: ['not_members_only'], members: [], member_list: 'none' }));
        expect(lock()!.classList.contains('lock--off')).toBe(true);
        expect(notice()).toBeNull();
        await done();
    });

    it('says that a room encrypted before can no longer be, and turns encryption off only after a question', async () => {
        const HELD = { eligible: false, enabled: true, offered: true, reasons: ['not_members_only'], member_list: 'none' };
        const { store, overlays, frames, lock, notice, event, redraw, done } = await page(status(HELD));
        expect(lock()!.classList.contains('lock--off')).toBe(false);
        expect(lock()!.title).not.toBe(PUBLIC_LINE);
        expect(notice()!.querySelector('span')!.textContent).toBe('This room can no longer be encrypted, so nothing is sent');
        const el = await info(store);
        expect(el.shadowRoot!.querySelector('.status .why')!.textContent).toBe('This room can no longer be encrypted, so nothing is sent');
        el.remove();
        const ask = async () => {
            notice()!.querySelector('button')!.click();
            await settle();
            await overlays.updateComplete;
            return overlays.shadowRoot!.querySelector<HTMLElement>('.dialog')!;
        };
        let dlg = await ask();
        expect(dlg.querySelector('h2')!.textContent).toBe('Disable encryption?');
        // Enter leaves encryption on: the safe answer has the focus.
        const focused = (overlays.shadowRoot as ShadowRoot).activeElement as HTMLButtonElement;
        expect(focused.textContent!.trim()).toBe('Cancel');
        focused.click();
        await settle();
        expect(frames('omemo', 'set_enabled')).toEqual([]);
        expect(notice()).not.toBeNull();
        dlg = await ask();
        dlg.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
        await settle();
        expect(frames('omemo', 'set_enabled')).toEqual([{ acc: ACC, jid: ROOM, value: 0 }]);
        await redraw();
        expect(notice()).toBeNull();
        expect(lock()!.classList.contains('lock--off')).toBe(true);
        // libtacky's word after it: a room like any other that cannot be encrypted.
        event('RoomStatus', { acc: ACC, jid: ROOM, status: status(PUBLIC_ROOM) as unknown as JsonValue });
        await redraw();
        expect(lock()!.title).toBe(PUBLIC_LINE);
        await done();
    });

    it('takes no room encrypted before for a gateway\'s, whatever its service says', async () => {
        const { store, notice, done } = await page(status({ eligible: false, enabled: true, offered: true, reasons: ['gateway'] }));
        expect(omemoRooms(store).gatewayOf(ACC, ROOM)).toBeNull();
        expect(notice()).not.toBeNull();
        await done();
    });

    it('offers OMEMO and No encryption on a right click, nothing else; No encryption only after a confirm', async () => {
        const { store, overlays, frames, lock, redraw, done } = await page();
        const menu = () => {
            lock()!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: 5, clientY: 5 }));
            return store.ui.state.menu!.items;
        };
        let items = menu();
        expect(items.map((i) => [i.label, i.checked])).toEqual([
            ['OMEMO', true],
            ['No encryption', false],
        ]);
        expect(store.ui.state.sheets).toHaveLength(0);
        items[1]!.run();
        await settle();
        await overlays.updateComplete;
        const dlg = overlays.shadowRoot!.querySelector<HTMLElement>('.dialog')!;
        expect(dlg.querySelector('h2')!.textContent).toBe('Disable encryption?');
        dlg.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
        await settle();
        expect(frames('omemo', 'set_enabled')).toEqual([{ acc: ACC, jid: ROOM, value: 0 }]);
        await redraw();
        items = menu();
        expect(items.map((i) => [i.label, i.checked])).toEqual([
            ['OMEMO', false],
            ['No encryption', true],
        ]);
        // On again at once, with no confirm.
        items[0]!.run();
        expect(frames('omemo', 'set_enabled').at(-1)).toEqual({ acc: ACC, jid: ROOM, value: 1 });
        expect(frames('omemo', 'set_mode')).toEqual([]);
        await done();
    });

    it('keeps a room that cannot use OMEMO as it was: a right click opens the window', async () => {
        const { store, lock, done } = await page(status({ eligible: false, enabled: false, reasons: ['not_members_only'], members: [], member_list: 'none' }));
        lock()!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: 5, clientY: 5 }));
        expect(store.ui.state.menu).toBeNull();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'encryption-info', props: { acc: ACC, jid: ROOM, room: true } });
        await done();
    });

    it('says only why in a room that cannot use OMEMO, one line with nothing to choose (#221)', async () => {
        const { store, lock, done } = await page(status({ eligible: false, enabled: false, reasons: ['not_members_only'], members: [], member_list: 'none' }));
        expect(lock()!.title).toBe(PUBLIC_LINE);
        lock()!.click();
        const { items, title, subtitle, titleOnly } = store.ui.state.menu!;
        expect(title).toBe(PUBLIC_LINE);
        expect(titleOnly).toBe(true);
        expect(subtitle).toBeUndefined();
        expect(items).toEqual([]);
        await done();
    });

    it('names the members a send that failed closed could not be encrypted to', async () => {
        const { store, notice, event, redraw, done } = await page();
        store.state.roster.push({ jid: 'mira@example.org', name: 'Mira' } as never);
        event('MembersUnreachable', { acc: ACC, jid: ROOM, members: [{ jid: 'mira@example.org', reason: 'no_devices' }] });
        await redraw();
        const line = notice()!;
        expect(line.classList.contains('unreachable')).toBe(true);
        expect(line.getAttribute('role')).toBe('alert');
        expect(line.textContent).toContain('Not sent: it could not be encrypted for Mira (no device with OMEMO keys)');
        // The status that follows a message that went out clears it.
        event('RoomStatus', { acc: ACC, jid: ROOM, status: status({}) as unknown as JsonValue });
        await redraw();
        expect(notice()).toBeNull();
        await done();
    });

    it('says nothing above a send that went to the others, the row naming whom it left out (libtacky #12)', async () => {
        const { store, notice, event, redraw, done } = await page();
        store.state.roster.push({ jid: 'mira@example.org', name: 'Mira' } as never);
        event('MembersUnreachable', { acc: ACC, jid: ROOM, sent: true, members: [{ jid: 'mira@example.org', reason: 'no_devices' }] });
        await redraw();
        expect(notice()).toBeNull();
        // Nor once the status that follows says the same.
        event('RoomStatus', { acc: ACC, jid: ROOM, status: status({ unreachable: [{ jid: 'mira@example.org', reason: 'no_devices' }], unreachable_sent: true }) as unknown as JsonValue });
        await redraw();
        expect(notice()).toBeNull();
        expect(omemoRooms(store).get(ACC, ROOM).unreachableSent).toBe(true);
        // A send they stopped says "Not sent" again.
        event('RoomStatus', { acc: ACC, jid: ROOM, status: status({ unreachable: [{ jid: 'mira@example.org', reason: 'no_devices' }], unreachable_sent: false }) as unknown as JsonValue });
        await redraw();
        expect(notice()!.textContent).toContain('Not sent: it could not be encrypted for Mira');
        await done();
    });

    it("names the left-out members of our own row by their roster names, bare JIDs otherwise", async () => {
        const { store, view, redraw, done } = await page();
        store.state.roster.push({ jid: 'mira@example.org', name: 'Mira' } as never);
        store.backend.notify('mock', 'message', {
            jid: ROOM,
            message: { is_outgoing: true, nick: 'ann', encryption: 'omemo', server_status: '', omemo_left_out: ['mira@example.org', 'zed@example.net'], content: { type: 'text', body: 'partial' } },
        });
        const partial = () => [...view.shadowRoot!.querySelectorAll<Shadowed>('aim-message-row')].find((r) => (r as unknown as { message: { content: { body?: string } } }).message?.content?.body === 'partial');
        await vi.waitFor(() => expect(partial()).toBeTruthy(), WAIT);
        await redraw();
        const row = partial()!;
        await row.updateComplete;
        expect(row.shadowRoot.querySelector('.left-out-line')!.textContent).toBe('Not delivered to Mira, zed@example.net');
        await done();
    });
});

describe('the room\'s Encryption information window', () => {
    it('lists each member\'s devices, and neither ours nor the switch', async () => {
        const { store, done } = await page();
        const el = await info(store);
        const root = el.shadowRoot!;
        expect(root.querySelector('.status .title')!.textContent).toBe('Encrypted with OMEMO');
        const members = [...root.querySelectorAll<HTMLElement>('.members .member')].map((m) => m.dataset.jid);
        // The mock room's admin and member; the owner is us.
        expect(members).toEqual(['mira@example.org', 'pavel@another.im']);
        const lists = [...root.querySelectorAll<Shadowed>('.members aim-trust-list')];
        expect(lists.map((l) => (l as unknown as { jid: string }).jid)).toEqual(members);
        // Each list asks for its devices once it is on the page.
        await vi.waitFor(() => expect(lists[0]!.shadowRoot.querySelectorAll('.device').length).toBeGreaterThan(0), WAIT);
        // Ours are "My OMEMO keys"; the mode is the padlock's menu.
        expect(root.querySelector('aim-trust-list.ours')).toBeNull();
        expect(root.querySelector('.toggle')).toBeNull();
        el.remove();
        await done();
    });

    it('counts each member\'s keys, and says why one needs attention (libtacky v1.0.0-alpha10)', async () => {
        const { store, done } = await page(
            status({
                members: [
                    keys('pavel@another.im', { keys: 2, trusted: 1, undecided: 1, attention: true }),
                    keys('mira@example.org', { keys: 3, trusted: 2, compromised: 1, attention: true }),
                    keys('zed@example.org', { keys: 2, trusted: 2 }),
                ],
                attention: 2,
            }),
        );
        const el = await info(store);
        const root = el.shadowRoot!;
        // libtacky's order: attention first.
        const members = [...root.querySelectorAll<HTMLElement>('.members .member')];
        expect(members.map((m) => m.dataset.jid)).toEqual(['pavel@another.im', 'mira@example.org', 'zed@example.org']);
        expect(members.map((m) => m.querySelector('.key-counts')!.textContent)).toEqual([
            'Keys: 2, trusted: 1',
            'Keys: 3, trusted: 2',
            'Keys: 2, trusted: 2',
        ]);
        expect(members.map((m) => m.classList.contains('attention'))).toEqual([true, true, false]);
        expect(members[0]!.querySelector('.member-attention')!.textContent).toBe('Undecided keys are not encrypted to: trust or distrust them');
        expect(members[1]!.querySelector('.member-attention')!.textContent).toBe('Compromised keys: 1');
        expect(members[2]!.querySelector('.member-attention')).toBeNull();
        expect(root.querySelector('.attention-count')!.textContent).toBe('Need attention: 2');
        el.remove();
        await done();
    });

    it('reads a status from before alpha10, whose members are bare JIDs', () => {
        const st = roomStateFrom({ ...status({}), members: ['mira@example.org'], attention: undefined, offered: undefined });
        expect(st.members).toEqual([keys('mira@example.org', { keys: 0, trusted: 0 })]);
        expect(st.attention).toBe(0);
        expect(st.offered).toBe(true);
    });

    it('takes the chat list\'s ?join form of the room', async () => {
        const { store, done } = await page();
        const el = document.createElement('aim-encryption-info') as AimEncryptionInfo;
        el.store = store;
        el.acc = ACC;
        el.jid = `${ROOM}?join`;
        document.body.appendChild(el);
        await settle();
        await el.updateComplete;
        expect(el.room).toBe(true);
        expect(el.jid).toBe(ROOM);
        el.remove();
        await done();
    });

    it('explains a room that cannot use OMEMO', async () => {
        const { store, done } = await page(status({ eligible: false, enabled: false, reasons: ['anonymous'], members: [], member_list: 'none' }));
        const el = await info(store);
        const root = el.shadowRoot!;
        expect(root.querySelector('.status .title')!.textContent).toBe('Not encrypted');
        expect(root.querySelector('.status .why')!.textContent).toMatch(/Members' addresses are hidden/);
        expect(root.querySelector('.members')).toBeNull();
        el.remove();
        await done();
    });

    it('tells a send that went to the others from one they stopped', async () => {
        const left = [{ jid: 'pavel@another.im', reason: 'no_usable_device' }];
        const { store, done } = await page(status({ unreachable: left, unreachable_sent: true }));
        const el = await info(store);
        const card = el.shadowRoot!.querySelector('.unreachable')!;
        expect(card.getAttribute('data-sent')).toBe('true');
        expect(card.querySelector('h3')!.textContent).toBe('The last message did not reach everyone');
        expect(card.querySelector('.caption')!.textContent!.trim()).toBe('It went to the other members, but could not be encrypted to these.');
        expect(card.querySelector('.who li')!.textContent).toContain('no device that can be used: trust one of their keys');
        el.remove();
        await done();
    });

    it('lists who stopped the last send', async () => {
        const { store, done } = await page(status({ unreachable: [{ jid: 'pavel@another.im', reason: 'no_usable_device' }] }));
        const el = await info(store);
        const card = el.shadowRoot!.querySelector('.unreachable')!;
        expect(card.getAttribute('data-sent')).toBe('false');
        expect(card.querySelector('h3')!.textContent).toBe('The last message was not sent');
        const who = card.querySelector('.who li')!;
        expect(who.textContent).toContain('no device that can be used: trust one of their keys');
        el.remove();
        await done();
    });
});

describe('room details', () => {
    it('has an Encryption information row that opens the room\'s window', async () => {
        const { store, done } = await page();
        const el = document.createElement('aim-muc-details') as AimMucDetails;
        el.store = store;
        el.acc = ACC;
        el.jid = ROOM;
        document.body.appendChild(el);
        await settle();
        await el.updateComplete;
        const row = el.shadowRoot!.querySelector<HTMLButtonElement>('.row-button.encryption-info')!;
        expect(row).not.toBeNull();
        expect(row.querySelector('.encryption-state')!.textContent).toBe('Encrypted with OMEMO');
        row.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'encryption-info', props: { acc: ACC, jid: ROOM, room: true } });
        el.remove();
        await done();
    });
});

// The user, 2026-11-07: "Only devices with modern encryption", the room's OMEMO mode as one switch.
describe("room details' modern-only switch", () => {
    async function details(store: Store, room = ROOM, ready = room === ROOM) {
        const el = document.createElement('aim-muc-details') as AimMucDetails;
        el.store = store;
        el.acc = ACC;
        el.jid = room;
        document.body.appendChild(el);
        await settle();
        await el.updateComplete;
        const sw = () => el.shadowRoot!.querySelector<HTMLButtonElement>('.encryption .switch.modern-only');
        const redraw = async () => {
            await settle();
            await el.updateComplete;
        };
        // The room's status, the mode and the connection come in their own time; a loaded run takes longer than one settle.
        if (ready) await vi.waitFor(async () => {
            await el.updateComplete;
            if (!sw() || sw()!.disabled) throw new Error('switch not ready');
        }, { timeout: 3000, interval: 20 });
        return { el, sw, redraw };
    }

    it('is under the Encryption information row of an encrypted room, and sets modern then auto by the bare JID', async () => {
        const { store, frames, done } = await page();
        const { el, sw, redraw } = await details(store);
        expect(sw()).not.toBeNull();
        expect(sw()!.getAttribute('aria-checked')).toBe('false');
        expect(sw()!.disabled).toBe(false);
        const row = el.shadowRoot!.querySelector('.encryption .row.toggle')!;
        expect(row.querySelector('.title')!.textContent).toBe('Only devices with modern encryption');
        expect(row.querySelector('.sub')!.textContent).toBe(
            "Members on older apps won't be able to read your messages.",
        );
        sw()!.click();
        await redraw();
        expect(frames('omemo', 'set_mode').at(-1)).toEqual({ acc: ACC, jid: ROOM, mode: 'modern' });
        expect(sw()!.getAttribute('aria-checked')).toBe('true');
        expect(await store.api.omemoMode(ACC, ROOM)).toBe('modern');
        sw()!.click();
        await redraw();
        expect(frames('omemo', 'set_mode').at(-1)).toEqual({ acc: ACC, jid: ROOM, mode: 'auto' });
        expect(sw()!.getAttribute('aria-checked')).toBe('false');
        el.remove();
        await done();
    });

    it('reads legacy as off; not there for a room OMEMO cannot use, nor a gateway room', async () => {
        const legacy = await page();
        await legacy.store.api.omemoSetMode(ACC, ROOM, 'legacy');
        const a = await details(legacy.store);
        expect(a.sw()!.getAttribute('aria-checked')).toBe('false');
        a.el.remove();
        await legacy.done();
        const open = await page(status({ eligible: false, enabled: false, reasons: ['not_members_only'], offered: false }));
        const b = await details(open.store, ROOM, false);
        // Known by now (the row says why), and still no switch.
        await vi.waitFor(() => expect(b.el.shadowRoot!.querySelector('.encryption-state')!.textContent).not.toBe('Checking…'));
        expect(b.sw()).toBeNull();
        b.el.remove();
        await open.done();
        const gw = await page(undefined, GATEWAY_ROOM);
        await gw.redraw();
        const c = await details(gw.store, GATEWAY_ROOM);
        expect(c.sw()).toBeNull();
        c.el.remove();
        await gw.done();
    });

    it('draws no padlock while the room has not said its state, in the room info and in the window', async () => {
        const p = await page();
        vi.spyOn(p.store.api, 'omemoRoomStatus').mockReturnValue(new Promise(() => undefined));
        const other = 'unread@conference.another.im';
        const d = await details(p.store, other, false);
        const row = d.el.shadowRoot!.querySelector('.encryption-info')!;
        expect(row.querySelector('.encryption-state')!.textContent).toBe('Checking…');
        const drawn = (n: IconName) => {
            const box = document.createElement('div');
            render(icon(n, 20), box);
            return box.querySelector('svg')!.innerHTML.replace(/<!--.*?-->/g, '');
        };
        const shape = (el: Element) => el.querySelector('svg')!.innerHTML.replace(/<!--.*?-->/g, '');
        expect(shape(row)).toBe(drawn('info'));
        const win = Object.assign(document.createElement('aim-encryption-info'), { store: p.store, acc: ACC, jid: other, room: true });
        document.body.append(win);
        await (win as unknown as { updateComplete: Promise<unknown> }).updateComplete;
        expect(shape(win.shadowRoot!.querySelector('.card.status .glyph')!)).toBe(drawn('info'));
        win.remove();
        d.el.remove();
        await p.done();
    });

    it('says a refusal and puts the switch back', async () => {
        const { store, done } = await page();
        vi.spyOn(store.api, 'omemoSetMode').mockRejectedValue(new Error('item-not-found'));
        const { el, sw, redraw } = await details(store);
        sw()!.click();
        await redraw();
        expect(sw()!.getAttribute('aria-checked')).toBe('false');
        expect(store.ui.state.toast).toBe('Could not change the encryption: Not found');
        el.remove();
        await done();
    });
});

describe("the members' cards", () => {
    // Shown in the order the window opened with: the backend lists those
    // needing attention first, so trusting or refusing a member's keys moved
    // that member's card and the page jumped (the user, 2026-10-16: "I trust
    // all tlasol keys and untrust then I got scrolled to the end of the page").
    const order = (el: HTMLElement) => [...el.shadowRoot!.querySelectorAll<HTMLElement>('.members .member')].map((m) => m.dataset.jid);

    it('keep their places while the window is open, a newcomer at the end, and start over when it opens again', async () => {
        const first = status({ members: [keys('mira@example.org', { attention: true, trusted: 0, undecided: 1 }), keys('pavel@another.im')] });
        const { store, event, done } = await page(first);
        let el = await info(store);
        expect(order(el)).toEqual(['mira@example.org', 'pavel@another.im']);
        const miraCard = el.shadowRoot!.querySelector('.member[data-jid="mira@example.org"]');
        // Mira's keys trusted, Pavel's refused: the backend now puts Pavel first.
        const second = status({
            members: [keys('pavel@another.im', { attention: true, trusted: 0, untrusted: 1 }), keys('mira@example.org'), keys('zoe@example.org')],
        });
        event('RoomStatus', { acc: ACC, jid: ROOM, status: second as unknown as JsonValue });
        await settle();
        await el.updateComplete;
        expect(order(el)).toEqual(['mira@example.org', 'pavel@another.im', 'zoe@example.org']);
        // The very card, not another member's drawn into its place.
        expect(el.shadowRoot!.querySelector('.member[data-jid="mira@example.org"]')).toBe(miraCard);
        el.remove();
        vi.spyOn(store.api, 'omemoRoomStatus').mockResolvedValue(second);
        el = await info(store);
        expect(order(el)).toEqual(['pavel@another.im', 'mira@example.org', 'zoe@example.org']);
        el.remove();
        await done();
    });
});

/*
 * A gateway's room (the user, 2026-10-26: the padlock says "No end-to-end
 * encryption", and no OMEMO toggle where OMEMO is impossible): a Telegram
 * group at a gateway's domain. libtacky's groups branch says so (room_status
 * eligible 0, reason `gateway`, as the mock does), and only its word counts.
 */
describe('a gateway room', () => {
    const TG_WHY = 'Not end-to-end encrypted: the Telegram gateway at telegram.example.org reads your messages to pass them on.';

    it("has the open padlock, saying Not encrypted, and a menu with no OMEMO switch, naming the gateway", async () => {
        const { store, frames, lock, notice, redraw, done } = await page(undefined, GATEWAY_ROOM);
        await redraw();
        expect(omemoRooms(store).get(ACC, GATEWAY_ROOM)).toMatchObject({ known: true, eligible: false, enabled: false, reasons: ['gateway'] });
        expect(lock()!.classList.contains('lock--off')).toBe(true);
        expect(lock()!.querySelector('svg')!.dataset.icon).toBe('lockOpen');
        expect(lock()!.getAttribute('title')).toBe('Not end-to-end encrypted');
        expect(notice()).toBeNull();
        lock()!.click();
        // The line alone (the user, 2026-11-04): nothing to switch, nothing to start, nothing to inform about.
        const menu = store.ui.state.menu!;
        expect(menu).toMatchObject({ title: 'Not end-to-end encrypted', titleOnly: true, items: [] });
        expect(menu.subtitle).toBeUndefined();
        // The gateway's why is the window's, on a right click.
        lock()!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: 5, clientY: 5 }));
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'encryption-info', props: { acc: ACC, jid: GATEWAY_ROOM, room: true } });
        expect(frames('omemo', 'set_enabled')).toEqual([]);
        await done();
    });

    it('explains itself in its Encryption information window, with no members to list and nothing to switch', async () => {
        const { store, redraw, done } = await page(undefined, GATEWAY_ROOM);
        await redraw();
        const el = await info(store, GATEWAY_ROOM);
        const root = el.shadowRoot!;
        expect(root.querySelector('.status.gateway .title')!.textContent).toBe('Not encrypted');
        expect(root.querySelector('.status.gateway .why')!.textContent).toContain(TG_WHY);
        expect(root.querySelector('.members')).toBeNull();
        expect(root.querySelector('[data-group=omemo-mode]')).toBeNull();
        el.remove();
        await done();
    });

    it("says it on the room page's Encryption information row", async () => {
        const { store, redraw, done } = await page(undefined, GATEWAY_ROOM);
        await redraw();
        const el = document.createElement('aim-muc-details') as AimMucDetails;
        el.store = store;
        el.acc = ACC;
        el.jid = GATEWAY_ROOM;
        document.body.appendChild(el);
        await settle();
        await el.updateComplete;
        const row = el.shadowRoot!.querySelector<HTMLButtonElement>('.row-button.encryption-info')!;
        expect(row.classList.contains('off')).toBe(true);
        expect(row.querySelector('.encryption-state')!.textContent).toBe('Not encrypted');
        el.remove();
        await done();
    });

    it('never turns OMEMO on there, and the mock refuses as libtacky does', async () => {
        const { store, frames, redraw, done } = await page(undefined, GATEWAY_ROOM);
        await redraw();
        omemoRooms(store).setEnabled(ACC, GATEWAY_ROOM, true);
        expect(frames('omemo', 'set_enabled')).toEqual([]);
        await expect(store.backend.request('omemo', 'set_enabled', { acc: ACC, jid: GATEWAY_ROOM, value: 1 })).rejects.toThrow(/ROOM_NOT_ELIGIBLE gateway/);
        await done();
    });

    it("stays encrypted where libtacky says it is, whatever its service's domain claims to be", async () => {
        const { store, frames, redraw, done } = await page(
            status({ jid: GATEWAY_ROOM, members: [keys('100200300@telegram.example.org')] }),
            GATEWAY_ROOM,
        );
        await redraw();
        await redraw();
        expect(omemoRooms(store).get(ACC, GATEWAY_ROOM)).toMatchObject({ known: true, eligible: true, enabled: true });
        expect(omemoRooms(store).gatewayOf(ACC, GATEWAY_ROOM)).toBeNull();
        expect(frames('omemo', 'set_enabled')).toEqual([]);
        await done();
    });

    it('leaves a room on another service alone', async () => {
        const { store, lock, done } = await page();
        expect(omemoRooms(store).gatewayOf(ACC, ROOM)).toBeNull();
        expect(lock()!.getAttribute('title')).not.toBe('Not end-to-end encrypted');
        await done();
    });
});

/*
 * A MUX channel (not its lobby) is an OMEMO room that is always encrypted
 * (lane OM, 2026-11-28): its padlock opens its keys on a tap and on a hold
 * alike, with no OMEMO / No encryption selector, and a send that failed
 * closed is not told to turn encryption off.
 */
describe('the padlock in a MUX channel', () => {
    const CHANNEL = 'another.dev@mux.another.im';

    it('is closed and opens the OMEMO keys on a tap and a right click, never a selector', async () => {
        const { store, frames, lock, done } = await page(status({ jid: CHANNEL }), CHANNEL, true);
        expect(lock()).not.toBeNull();
        expect(lock()!.classList.contains('channel-lock')).toBe(true);
        expect(lock()!.classList.contains('lock--off')).toBe(false);
        lock()!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'encryption-info', props: { acc: ACC, jid: CHANNEL, room: true } });
        lock()!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: 5, clientY: 5 }));
        expect(store.ui.state.menu).toBeNull();
        expect(frames('omemo', 'set_enabled')).toEqual([]);
        await done();
    });

    it('says "Not end-to-end encrypted" on an open padlock, never "Encrypted with OMEMO" (FR13 A3)', async () => {
        const { lock, done } = await page(status({ jid: CHANNEL, enabled: false }), CHANNEL, true);
        expect(lock()!.classList.contains('channel-lock')).toBe(true);
        expect(lock()!.classList.contains('lock--off')).toBe(true);
        expect(lock()!.getAttribute('title')).toBe('Not end-to-end encrypted');
        expect(lock()!.querySelector('.sr-only')!.textContent).toBe('Not end-to-end encrypted');
        await done();
    });

    it('says a send that failed closed in its window without "turn encryption off"', async () => {
        const { store, done } = await page(status({ jid: CHANNEL, unreachable: [{ jid: 'mira@example.org', reason: 'no_devices' }], unreachable_sent: false }), CHANNEL, true);
        const el = await info(store, CHANNEL);
        const caption = el.shadowRoot!.querySelector('.unreachable .caption')!.textContent!.trim();
        expect(caption).toBe('Not sent: it could not be encrypted to every member. Try again later.');
        el.remove();
        await done();
    });

    it("marks a guest's keys as a guest's, never as needing attention (lane OM G2), and takes libtacky's channel flag", async () => {
        const guest = keys('guest-7f3a@anon.another.im', { trusted: 0, undecided: 1, attention: true, reason: 'undecided', guest: true });
        const st = roomStateFrom({ ...status({ jid: CHANNEL, members: [keys('pavel@another.im'), guest] }), channel: true });
        expect(st.channel).toBe(true);
        expect(st.attention).toBe(0);
        expect(st.members.find((m) => m.guest)).toMatchObject({ jid: 'guest-7f3a@anon.another.im', attention: false });
        const { store, done } = await page(status({ jid: CHANNEL, members: [keys('pavel@another.im'), guest] }), CHANNEL, true);
        const el = await info(store, CHANNEL);
        const card = el.shadowRoot!.querySelector('.member[data-jid="guest-7f3a@anon.another.im"]')!;
        expect(card.querySelector('.guest-mark')!.textContent).toBe('Guest');
        expect(card.classList.contains('attention')).toBe(false);
        expect(el.shadowRoot!.querySelector('.member[data-jid="pavel@another.im"] .guest-mark')).toBeNull();
        expect(el.shadowRoot!.querySelector('.attention-count')).toBeNull();
        el.remove();
        await done();
    });

    it("keeps the lobby's padlock as any room's", async () => {
        const { lock, done } = await page(status({ jid: 'another@mux.another.im', eligible: false, enabled: false, reasons: ['not_members_only', 'anonymous'], members: [], member_list: 'none' }), 'another@mux.another.im', true);
        expect(lock()?.classList.contains('channel-lock') ?? false).toBe(false);
        await done();
    });
});

/*
 * Issue #221: a public, semi-anonymous room (OMEMO needs muc_membersonly and
 * muc_nonanonymous, XEP-0384 §5.6) offers no encryption switch anywhere, and
 * follows the room's configuration live.
 */
describe('a public semi-anonymous room (#221)', () => {
    const rightClick = (el: HTMLElement) =>
        el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: 5, clientY: 5 }));

    it('has no switch: the padlock says one line, a right click opens the window, the room page has no switch', async () => {
        const { store, lock, frames, done } = await page(status(PUBLIC_ROOM));
        expect(lock()!.classList.contains('lock--off')).toBe(true);
        expect(lock()!.title).toBe(PUBLIC_LINE);
        expect(lock()!.getAttribute('aria-haspopup')).toBe('menu');
        rightClick(lock()!);
        expect(store.ui.state.menu).toBeNull();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'encryption-info', props: { acc: ACC, jid: ROOM, room: true } });
        const el = await info(store);
        expect(el.shadowRoot!.querySelector('.status .why')!.textContent).toBe(PUBLIC_LINE);
        expect(el.shadowRoot!.querySelector('.members, .toggle')).toBeNull();
        el.remove();
        expect(frames('omemo', 'set_enabled')).toEqual([]);
        await done();
    });

    it('is not made switchable by a stray <Enabled>', async () => {
        const { store, lock, event, redraw, done } = await page(status(PUBLIC_ROOM));
        event('Enabled', { acc: ACC, jid: ROOM, value: 1 });
        await redraw();
        expect(omemoRooms(store).get(ACC, ROOM)).toMatchObject({ enabled: false, eligible: false });
        expect(lock()!.classList.contains('lock--off')).toBe(true);
        rightClick(lock()!);
        expect(store.ui.state.menu).toBeNull();
        await done();
    });

    it('follows the room live: made members-only and non-anonymous it can be switched, opened again it cannot', async () => {
        const { store, lock, event, redraw, done } = await page(status(PUBLIC_ROOM));
        event('RoomStatus', { acc: ACC, jid: ROOM, status: status({}) as unknown as JsonValue });
        await redraw();
        expect(lock()!.classList.contains('lock--off')).toBe(false);
        expect(lock()!.title).not.toBe(PUBLIC_LINE);
        rightClick(lock()!);
        expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual(['OMEMO', 'No encryption']);
        store.ui.closeMenu();
        // Status 172 then 173 (semi-anonymous again): libtacky re-reads disco#info and says so.
        event('RoomStatus', { acc: ACC, jid: ROOM, status: status({ eligible: false, enabled: false, offered: false, reasons: ['anonymous'] }) as unknown as JsonValue });
        await redraw();
        expect(lock()!.classList.contains('lock--off')).toBe(true);
        expect(lock()!.title).toBe(ANON_LINE);
        rightClick(lock()!);
        expect(store.ui.state.menu).toBeNull();
        await done();
    });

    it('reads the line and the switch from the room status alone', () => {
        const s = (over: Partial<OmemoRoomStatus>) => roomStateFrom(status(over));
        expect(roomOmemoImpossible(s(PUBLIC_ROOM))).toBe(PUBLIC_LINE);
        expect(roomSwitchable(s(PUBLIC_ROOM))).toBe(false);
        expect(roomSwitchable(s({}))).toBe(true);
        expect(roomSwitchable(s({ enabled: false }))).toBe(true);
        // Not known yet: nothing said, nothing switched.
        expect(roomOmemoImpossible(s({ eligible: false, enabled: false, offered: false, reasons: ['unknown'] }))).toBe('');
        expect(roomSwitchable(s({ eligible: false, enabled: false, offered: false, reasons: ['unknown'] }))).toBe(false);
        // A MUX channel is the component's: always encrypted, no switch, no line.
        expect(roomOmemoImpossible(s({ channel: true, offered: false }))).toBe('');
        expect(roomSwitchable(s({ channel: true, offered: false }))).toBe(false);
        // A gateway's room keeps its own words.
        expect(roomOmemoImpossible(s({ eligible: false, enabled: false, offered: false, reasons: ['gateway'] }))).toBe('');
    });

    it('offers no switch where the room is drawn as a one-to-one chat (room_not_eligible)', () => {
        const chat = { known: true, enabled: false, explicit: false, peerSupports: 'unknown', reason: 'room_not_eligible', profiles: [], legacyJids: [] };
        expect(canEnable(chat)).toBe(false);
        expect(canEnable({ ...chat, reason: 'peer_unsupported' })).toBe(true);
    });
});
