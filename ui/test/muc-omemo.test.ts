// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args, InboundFrame, JsonValue } from '../src/protocol/frames.js';
import type { OmemoMemberKeys, OmemoRoomStatus } from '../src/protocol/generated/api.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { omemoRooms, roomStateFrom } from '../src/state/omemo-room.js';
import { Store } from '../src/state/store.js';
import { roomEncryptionReason, roomEncryptionTitle } from '../src/views/encryption-info.js';
import { unreachableReason } from '../src/state/omemo-room.js';
import type { AimEncryptionInfo } from '../src/views/encryption-info.js';
import type { AimMucDetails } from '../src/views/muc-details.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/composer.js';
import '../src/views/encryption-info.js';
import '../src/views/muc-details.js';
import '../src/views/overlays.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimOverlays } from '../src/views/overlays.js';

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

const settle = () => new Promise((r) => setTimeout(r, 20));

type Shadowed = HTMLElement & { updateComplete: Promise<unknown>; shadowRoot: ShadowRoot };

/** One member's keys as room_status counts them: one trusted key by default. */
function keys(jid: string, over: Partial<OmemoMemberKeys> = {}): OmemoMemberKeys {
    return { jid, keys: 1, trusted: 1, undecided: 0, untrusted: 0, compromised: 0, attention: false, reason: '', ...over };
}

function status(over: Partial<OmemoRoomStatus>): OmemoRoomStatus {
    return {
        jid: ROOM,
        eligible: true,
        enabled: true,
        reasons: [],
        members: [keys('mira@example.org'), keys('pavel@another.im')],
        attention: 0,
        offered: true,
        member_list: 'complete',
        profile: '',
        unreachable: [],
        ...over,
    };
}

/** The mock backend with the room open, every frame the page sent kept, and a way to deliver an event. */
async function page(stub?: OmemoRoomStatus) {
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
    await store.openChat(ROOM);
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
    const notice = () => view.shadowRoot!.querySelector<HTMLElement>('.plain-notice');
    const event = (name: string, args: Record<string, JsonValue>) => inject(['event', 'omemo', name, args]);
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
    return { store, view, overlays, frames, lock, notice, event, redraw, done };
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
    it('reads a room_status reply, and an ineligible room is never enabled', () => {
        expect(roomStateFrom(status({}))).toMatchObject({ known: true, eligible: true, enabled: true, memberList: 'complete' });
        expect(roomStateFrom(status({ eligible: false, enabled: true, reasons: ['anonymous'] })).enabled).toBe(false);
    });

    it('says what a room that cannot use OMEMO is missing', () => {
        const s = (over: Partial<OmemoRoomStatus>) => roomStateFrom(status(over));
        expect(roomEncryptionTitle(s({}))).toBe('Encrypted with OMEMO');
        expect(roomEncryptionTitle(s({ eligible: false, enabled: false, reasons: ['anonymous'] }))).toBe('Not encrypted');
        expect(roomEncryptionReason(s({ eligible: false, enabled: false, reasons: ['not_members_only'] }))).toMatch(/^Anyone may join this room, so/);
        expect(roomEncryptionReason(s({ eligible: false, enabled: false, reasons: ['anonymous'] }))).toMatch(/needs a non-anonymous room/);
        expect(roomEncryptionReason(s({ eligible: false, enabled: false, reasons: ['not_members_only', 'anonymous'] }))).toMatch(
            /members-only, non-anonymous room\.$/,
        );
        expect(roomEncryptionReason(s({ eligible: false, enabled: false, reasons: ['unknown'] }))).toMatch(/^It isn't known yet/);
        expect(roomEncryptionReason(s({ enabled: false }))).toMatch(/^Turned off by you/);
        expect(unreachableReason('no_devices')).toBe('no device with OMEMO keys');
    });
});

describe('the padlock in a room', () => {
    it('is closed in an eligible room, opens its menu on a tap, and switches nothing', async () => {
        const { store, frames, lock, notice, done } = await page();
        expect(lock()).not.toBeNull();
        expect(lock()!.classList.contains('lock--off')).toBe(false);
        expect(notice()).toBeNull();
        lock()!.click();
        expect(frames('omemo', 'set_enabled')).toEqual([]);
        expect(store.ui.state.sheets).toHaveLength(0);
        expect(store.ui.state.menu!.title).toBe('Encrypted with OMEMO');
        store.ui.state.menu!.items.at(-1)!.run();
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

    it('is open in a room that cannot use OMEMO, with no line over the composer', async () => {
        const { lock, notice, done } = await page(status({ eligible: false, enabled: false, reasons: ['not_members_only'], members: [], member_list: 'none' }));
        expect(lock()!.classList.contains('lock--off')).toBe(true);
        expect(notice()).toBeNull();
        await done();
    });

    it('switches modes from its menu on a tap: the three OMEMO modes and No encryption, off only after a confirm', async () => {
        const { store, overlays, frames, lock, redraw, done } = await page();
        const menu = () => {
            lock()!.click();
            return store.ui.state.menu!.items;
        };
        let items = menu();
        expect(items.map((i) => [i.label, i.checked])).toEqual([
            ['Prefer OMEMO 2', true],
            ['Require OMEMO 2', false],
            ['OMEMO 0.3 only (for debugging)', false],
            ['No encryption', false],
            ['Encryption information…', undefined],
        ]);
        // The room's mode is kept under its bare JID.
        items[1]!.run();
        await settle();
        expect(frames('omemo', 'set_mode')).toEqual([{ acc: ACC, jid: ROOM, mode: 'modern' }]);
        expect(menu().map((i) => i.checked)).toEqual([false, true, false, false, undefined]);
        items = menu();
        items[3]!.run();
        await settle();
        await overlays.updateComplete;
        const dlg = overlays.shadowRoot!.querySelector<HTMLElement>('.dialog')!;
        expect(dlg.querySelector('h2')!.textContent).toBe('Disable encryption?');
        dlg.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
        await settle();
        expect(frames('omemo', 'set_enabled')).toEqual([{ acc: ACC, jid: ROOM, value: 0 }]);
        await redraw();
        items = menu();
        expect(items.map((i) => i.checked)).toEqual([false, false, false, true, undefined]);
        // On again at once, with no confirm, in the mode kept.
        items[1]!.run();
        expect(frames('omemo', 'set_enabled').at(-1)).toEqual({ acc: ACC, jid: ROOM, value: 1 });
        expect(frames('omemo', 'set_mode')).toHaveLength(1);
        await done();
    });

    it('opens the room\'s Encryption information on a right-click of the padlock', async () => {
        const { store, lock, done } = await page();
        lock()!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: 5, clientY: 5 }));
        expect(store.ui.state.menu).toBeNull();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'encryption-info', props: { acc: ACC, jid: ROOM, room: true } });
        await done();
    });

    it('greys the OMEMO modes in its menu in a room that cannot use it, saying why', async () => {
        const { store, lock, done } = await page(status({ eligible: false, enabled: false, reasons: ['not_members_only'], members: [], member_list: 'none' }));
        lock()!.click();
        const { items, subtitle } = store.ui.state.menu!;
        expect(items.slice(0, 3).map((i) => [i.disabled, i.checked])).toEqual([
            [true, false],
            [true, false],
            [true, false],
        ]);
        expect(items[3]).toMatchObject({ label: 'No encryption', checked: true });
        expect(subtitle).toContain('Anyone may join this room');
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
        await lists[0]!.updateComplete;
        expect(lists[0]!.shadowRoot.querySelectorAll('.device').length).toBeGreaterThan(0);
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
        expect(root.querySelector('.status .why')!.textContent).toMatch(/does not show its members' addresses/);
        expect(root.querySelector('.members')).toBeNull();
        el.remove();
        await done();
    });

    it('lists who stopped the last send', async () => {
        const { store, done } = await page(status({ unreachable: [{ jid: 'pavel@another.im', reason: 'no_usable_device' }] }));
        const el = await info(store);
        const who = el.shadowRoot!.querySelector('.unreachable .who li')!;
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
