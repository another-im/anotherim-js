// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Backend, BackendError } from '../src/protocol/backend.js';
import type { Args, JsonValue } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import type { Message } from '../src/protocol/model.js';
import { mlsRefusal, mlsRooms } from '../src/state/mls-rooms.js';
import { plainTargets } from '../src/state/forward.js';
import { Store } from '../src/state/store.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimMucDetails } from '../src/views/muc-details.js';
import type { AimOverlays } from '../src/views/overlays.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/composer.js';
import '../src/views/muc-details.js';
import '../src/views/message-row.js';
import '../src/views/overlays.js';

/*
 * MLS beside a room (mls/0; libtacky's `mls`, the mock's mls.ts and
 * state/mls-rooms.ts), as interop #39 section 9 found it on 0.9.0-beta7:
 * the padlock's selector offers MLS (group) between OMEMO and No
 * encryption; a room another member turned it on for (this device joined
 * by their welcome) says MLS in the padlock and on its details page, not
 * OMEMO; its MLS lines are not "Not encrypted"; and No encryption turns
 * MLS off for this device (`mls disable`), OMEMO with it.
 */

const ACC = 'ann@another.im';
const ROOM = 'tacky@conference.another.im';

const settle = () => new Promise((r) => setTimeout(r, 20));

/** Waits for `ok`, a step at a time, up to ten seconds (no fixed sleep). */
async function until<T>(ok: () => T | null | undefined | false): Promise<T> {
    for (let i = 0; i < 500; i++) {
        const v = ok();
        if (v) return v;
        await settle();
    }
    throw new Error('timed out');
}

/** The mock with the room open (`build` false: a build without MLS), every request the page made kept. */
async function page(build = true) {
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    if (!build) backend.notify('mock', 'mls_build', { on: false });
    // The session up first: its `connected` marks every room's state for a re-read (state/mls-rooms.ts),
    // which coming mid-test would read the mock's room over the <Status> a test emitted.
    await until(() => store.state.connState[ACC] === 'connected');
    await store.openChat(ROOM);
    const sent: Array<[string, string, Args]> = [];
    const notify = backend.notify.bind(backend);
    vi.spyOn(backend, 'notify').mockImplementation((m, n, a) => {
        sent.push([m, n, a ?? {}]);
        notify(m, n, a);
    });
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
    const lock = () => view.shadowRoot!.querySelector<HTMLButtonElement>('header .tools .lock');
    const menu = async () => {
        await until(() => lock());
        lock()!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: 5, clientY: 5 }));
        return store.ui.state.menu!.items;
    };
    const labels = async () => (await menu()).map((i) => [i.label, i.checked]);
    /** The dialog asked now, once drawn. */
    const dialog = () =>
        until(() => {
            const asked = store.ui.state.dialog;
            const form = overlays.shadowRoot!.querySelector<HTMLElement>('.dialog');
            return asked && form && form.querySelector('h2')?.textContent === asked.title ? form : null;
        });
    const answered = () => until(() => !store.ui.state.dialog);
    const redraw = async () => {
        await settle();
        await view.updateComplete;
    };
    const mock = (name: string, args: Record<string, JsonValue> = {}) => backend.notify('mock', name, args);
    const done = async () => {
        store.ui.closeMenu();
        await backend.stop();
        view.remove();
        overlays.remove();
    };
    return { store, view, frames, lock, menu, labels, dialog, answered, redraw, mock, done };
}

async function details(store: Store) {
    const el = document.createElement('aim-muc-details') as AimMucDetails;
    el.store = store;
    el.acc = ACC;
    el.jid = ROOM;
    document.body.appendChild(el);
    await settle();
    await el.updateComplete;
    const word = () => el.shadowRoot!.querySelector('.encryption-info .encryption-state')?.textContent?.trim();
    return { el, word };
}

describe('the padlock of a room with MLS beside it', () => {
    it('has no MLS where the build has none', async () => {
        const { labels, done } = await page(false);
        expect(await labels()).toEqual([
            ['OMEMO', true],
            ['No encryption', false],
        ]);
        await done();
    });

    it('offers MLS (group) between OMEMO and No encryption, asks first, and then says MLS', async () => {
        const { store, frames, lock, menu, labels, dialog, answered, redraw, done } = await page();
        expect(await labels()).toEqual([
            ['OMEMO', true],
            ['MLS (group)', false],
            ['No encryption', false],
        ]);
        (await menu())[1]!.run();
        let dlg = await dialog();
        expect(dlg.querySelector('h2')!.textContent).toBe('Turn on MLS?');
        expect(dlg.querySelector('p')!.textContent).toBe('Members without MLS cannot read what you send; devices added later read from then on.');
        dlg.querySelector<HTMLButtonElement>('.cancel')!.click();
        await answered();
        expect(frames('mls', 'enable')).toEqual([]);

        (await menu())[1]!.run();
        dlg = await dialog();
        dlg.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
        await answered();
        await until(() => frames('mls', 'enable').length);
        expect(frames('mls', 'enable')).toEqual([{ acc: ACC, jid: ROOM }]);
        // OMEMO's switch is left alone: libtacky never seals inside MLS.
        expect(frames('omemo', 'set_enabled')).toEqual([]);
        await until(() => mlsRooms(store).status(ACC, ROOM)?.ready);
        await redraw();
        expect(lock()!.classList.contains('lock--off')).toBe(false);
        expect(lock()!.title).toMatch(/^MLS · /);
        expect(await labels()).toEqual([
            ['OMEMO', false],
            ['MLS (group)', true],
            ['No encryption', false],
        ]);
        await done();
    });

    it('tells a refusal in words, the members by name', async () => {
        const { store, menu, dialog, mock, done } = await page();
        mock('mls_room', { jid: ROOM, refuse: 'members_without_mls', jids: ['mira@example.org'] });
        await settle();
        (await menu())[1]!.run();
        (await dialog()).querySelector<HTMLButtonElement>('button[type=submit]')!.click();
        expect(await until(() => store.ui.state.toast)).toMatch(/^Not everyone has an app with MLS: (Mira|mira)/);
        await done();
    });

    it("says MLS in a room another member turned it on for, its lines sealed, OMEMO's padlock word gone", async () => {
        const { store, view, lock, labels, redraw, mock, done } = await page();
        mock('mls_room', { jid: ROOM });
        await until(() => mlsRooms(store).status(ACC, ROOM)?.on);
        await until(() => view.messages.some((m) => m.encryption === 'mls'));
        await redraw();
        expect(lock()!.title).toMatch(/^MLS · /);
        expect(await labels()).toEqual([
            ['OMEMO', false],
            ['MLS (group)', true],
            ['No encryption', false],
        ]);
        store.ui.closeMenu();
        const rows = [...view.shadowRoot!.querySelectorAll('aim-message-row')] as Array<HTMLElement & { message: Message; exposed: boolean }>;
        const mls = rows.filter((r) => r.message?.encryption === 'mls');
        expect(mls.length).toBe(2);
        expect(mls.map((r) => r.exposed)).toEqual([false, false]);
        // The shield's line names MLS, not an OMEMO version.
        const shield = mls[0]!.shadowRoot!.querySelector<HTMLElement>('.meta .omemo');
        expect(shield?.getAttribute('aria-label')).toMatch(/\(MLS\)$/);
        const { el, word } = await details(store);
        expect(await until(() => (el.requestUpdate(), word() === 'Encrypted with MLS'))).toBe(true);
        el.remove();
        await done();
    });

    it('No encryption under MLS asks, turns MLS off for this device and OMEMO with it', async () => {
        const { store, view, frames, lock, menu, labels, dialog, answered, redraw, mock, done } = await page();
        mock('mls_room', { jid: ROOM });
        await until(() => mlsRooms(store).status(ACC, ROOM)?.on);
        await redraw();
        (await menu())[2]!.run();
        const dlg = await dialog();
        expect(dlg.querySelector('h2')!.textContent).toBe('Disable encryption?');
        expect(dlg.querySelector('p')!.textContent).toMatch(/go unencrypted, and you stop reading MLS messages there\.$/);
        dlg.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
        await answered();
        await until(() => frames('mls', 'disable').length && frames('omemo', 'set_enabled').length);
        expect(frames('mls', 'disable')).toEqual([{ acc: ACC, jid: ROOM }]);
        expect(frames('omemo', 'set_enabled').at(-1)).toMatchObject({ jid: ROOM, value: 0 });
        await until(() => mlsRooms(store).status(ACC, ROOM)?.on === false);
        await redraw();
        await until(() => lock()?.classList.contains('lock--off'));
        expect(await labels()).toEqual([
            ['OMEMO', false],
            ['MLS (group)', false],
            ['No encryption', true],
        ]);
        // The MLS lines stay sealed: they were, when they came.
        const rows = [...view.shadowRoot!.querySelectorAll('aim-message-row')] as Array<HTMLElement & { message: Message; exposed: boolean }>;
        expect(rows.filter((r) => r.message?.encryption === 'mls').every((r) => !r.exposed)).toBe(true);
        await done();
    });

    it('OMEMO under MLS asks, then leaves the group and keeps OMEMO on', async () => {
        const { store, frames, menu, labels, dialog, answered, redraw, mock, done } = await page();
        mock('mls_room', { jid: ROOM });
        await until(() => mlsRooms(store).status(ACC, ROOM)?.on);
        await redraw();
        (await menu())[0]!.run();
        const dlg = await dialog();
        expect(dlg.querySelector('h2')!.textContent).toBe('Switch to OMEMO?');
        dlg.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
        await answered();
        await until(() => frames('mls', 'disable').length);
        await until(() => mlsRooms(store).status(ACC, ROOM)?.on === false);
        await redraw();
        // OMEMO was on underneath all along: nothing to switch.
        expect(frames('omemo', 'set_enabled')).toEqual([]);
        expect(await labels()).toEqual([
            ['OMEMO', true],
            ['MLS (group)', false],
            ['No encryption', false],
        ]);
        await done();
    });

    it('draws an unreadable MLS row as sealed, not as sent in the clear', async () => {
        const { view, redraw, mock, done } = await page();
        await until(() => view.messages.length);
        const last = view.messages.at(-1)!;
        const row = (body: string, encryption: string, at: number): Message => ({
            ...last,
            id: body,
            retracted: false,
            is_outgoing: false,
            from_jid: `${ROOM}/pavel`,
            nick: 'pavel',
            encryption,
            content: { type: 'text', body },
            timestamp: last.timestamp + at,
        });
        for (const m of [row('sealed-away', 'unreadable:https://ns.another.im/mls/0', 1), row('their-clear', '', 2)])
            mock('emit', { module: 'message', name: 'New', args: { acc: ACC, jid: ROOM, message: m as unknown as JsonValue } });
        await until(() => view.messages.some((m) => m.content?.body === 'their-clear'));
        await redraw();
        const rows = [...view.shadowRoot!.querySelectorAll('aim-message-row')] as Array<HTMLElement & { message: Message; exposed: boolean }>;
        const by = (body: string) => rows.find((r) => r.message?.content?.body === body)!;
        expect(by('sealed-away').exposed).toBe(false);
        expect(by('their-clear').exposed).toBe(true);
        await done();
    });

    it('keeps our own corrected MLS line sealed, not "Not encrypted · edited" (interop #39 section 11)', async () => {
        const { view, redraw, mock, done } = await page();
        await until(() => view.messages.length);
        const last = view.messages.at(-1)!;
        const mine: Message = {
            ...last,
            id: 'mine',
            retracted: false,
            is_outgoing: true,
            from_jid: `${ROOM}/ann`,
            nick: 'ann',
            encryption: 'mls',
            content: { type: 'text', body: 'sealed mine' },
            timestamp: last.timestamp + 1,
        };
        mock('emit', { module: 'message', name: 'New', args: { acc: ACC, jid: ROOM, message: mine as unknown as JsonValue } });
        await until(() => view.messages.some((m) => m.content?.body === 'sealed mine'));
        // libtacky's <Edited> after our correction went out sealed: the row keeps encryption mls (lt fix/mls-correction-label).
        const fixed: Message = { ...mine, edited: true, edited_ts: mine.timestamp + 1, content: { type: 'text', body: 'sealed fixed' } };
        mock('emit', { module: 'message', name: 'Edited', args: { acc: ACC, jid: ROOM, timestamp: mine.timestamp, message: fixed as unknown as JsonValue } });
        await until(() => view.messages.some((m) => m.content?.body === 'sealed fixed'));
        await redraw();
        const rows = [...view.shadowRoot!.querySelectorAll('aim-message-row')] as Array<HTMLElement & { message: Message; exposed: boolean }>;
        const row = rows.find((r) => r.message?.content?.body === 'sealed fixed')!;
        expect(row.message.edited).toBe(true);
        expect(row.exposed).toBe(false);
        expect(row.shadowRoot!.textContent).not.toContain('Not encrypted');
        await done();
    });
});

describe('a file in a room with MLS beside it', () => {
    const KEYED = 'aesgcm://up.another.im/upload/abc/notes.pdf#' + '0a'.repeat(12) + '1b'.repeat(32);

    it('goes up encrypted whatever OMEMO says, and its row is drawn sealed, not in the clear', async () => {
        const { store, view, redraw, mock, done } = await page();
        await store.backend.request('omemo', 'set_enabled', { acc: ACC, jid: ROOM, value: 0 });
        expect(await store.api.messageUploadEncrypt(ACC, ROOM)).toBe(false);
        mock('mls_room', { jid: ROOM });
        await until(() => mlsRooms(store).status(ACC, ROOM)?.on);
        // libtacky 1.3.0 (MlsFiles): a room MLS seals encrypts every file.
        expect(await store.api.messageUploadEncrypt(ACC, ROOM)).toBe(true);
        await store.backend.request('message', 'send_file', { acc: ACC, chat: ROOM, url: KEYED, name: 'notes.pdf', size: 4, mime: 'application/pdf' });
        await until(() => view.messages.some((m) => m.content?.attachments?.[0]?.url === KEYED));
        await redraw();
        const rows = [...view.shadowRoot!.querySelectorAll('aim-message-row')] as Array<HTMLElement & { message: Message; exposed: boolean }>;
        const file = await until(() => rows.find((r) => r.message?.content?.attachments?.[0]?.url === KEYED));
        expect(file.message.encryption).toBe('mls');
        expect(file.exposed).toBe(false);
        await done();
    });

    it('takes an encrypted file forwarded in for sealed: no "send unencrypted" question while MLS is on', async () => {
        const { store, mock, done } = await page();
        await store.backend.request('omemo', 'set_enabled', { acc: ACC, jid: ROOM, value: 0 });
        const target = [{ jid: ROOM, name: 'tacky', groupchat: true }];
        expect((await plainTargets(store, ACC, target)).map((t) => t.jid)).toEqual([ROOM]);
        mock('mls_room', { jid: ROOM });
        await until(() => mlsRooms(store).status(ACC, ROOM)?.on);
        expect(await plainTargets(store, ACC, target)).toEqual([]);
        mock('mls_room', { jid: ROOM, on: false });
        await until(() => mlsRooms(store).status(ACC, ROOM)?.on === false);
        expect((await plainTargets(store, ACC, target)).map((t) => t.jid)).toEqual([ROOM]);
        await done();
    });
});

describe('the room state', () => {
    it('keeps saying what it knew across a reconnect, and reads the room again', async () => {
        const { store, frames, mock, done } = await page();
        mock('mls_room', { jid: ROOM });
        await until(() => mlsRooms(store).status(ACC, ROOM)?.on);
        const before = frames('mls', 'status').length;
        mock('emit', { module: 'conn', name: 'State', args: { acc: ACC, state: 'connected' } });
        await settle();
        // Still on while it is read again: the padlock does not blink.
        expect(mlsRooms(store).status(ACC, ROOM)?.on).toBe(true);
        await until(() => frames('mls', 'status').length > before);
        expect(frames('mls', 'status').at(-1)).toEqual({ acc: ACC, jid: ROOM });
        await done();
    });

    it('takes a <Status> that came while a read was out over the read', async () => {
        const { store, mock, done } = await page();
        const QUIET = 'quiet@conference.another.im';
        // The read's answer (the mock's room: off) held until the <Status> is in, so it is the older one.
        let heard = false;
        store.backend.on('mls', 'Status', (a) => {
            if (a.jid === QUIET) heard = true;
        });
        // page()'s spy, wrapped: the read still goes to the mock and is still kept in its frames.
        const spy = vi.mocked(store.backend.request);
        const request = spy.getMockImplementation()!;
        let answered = false;
        spy.mockImplementation((m, n, a) => {
            const r = request(m, n, a);
            if (m !== 'mls' || n !== 'status' || a?.jid !== QUIET) return r;
            return r.then(async (v) => {
                await until(() => heard);
                answered = true;
                return v;
            });
        });
        mlsRooms(store).status(ACC, QUIET);
        mock('emit', { module: 'mls', name: 'Status', args: { acc: ACC, jid: QUIET, on: true, ready: false, members: 0, people: 0, epoch: 0, strangers: 0, full: false } });
        await until(() => answered);
        await until(() => mlsRooms(store).status(ACC, QUIET)?.on);
        await settle();
        expect(mlsRooms(store).status(ACC, QUIET)?.on).toBe(true);
        await done();
    });
});

describe('the composer while the group is being made', () => {
    const note = (view: AimChatView) => view.shadowRoot!.querySelector('.mls-checking')?.textContent?.trim() ?? null;

    it('says "Setting up encryption…" while MLS is on and this device is not in the group, then nothing; the field stays (libtacky holds what is sent)', async () => {
        const { store, view, redraw, mock, done } = await page();
        await redraw();
        expect(note(view)).toBeNull();
        mock('mls_room', { jid: ROOM, ready: false });
        await until(() => mlsRooms(store).status(ACC, ROOM)?.on);
        await redraw();
        expect(note(view)).toBe('Setting up encryption…');
        expect(view.shadowRoot!.querySelector('.mls-checking')!.getAttribute('role')).toBe('status');
        expect(view.shadowRoot!.querySelector('aim-composer')).not.toBeNull();
        mock('mls_room', { jid: ROOM });
        await until(() => mlsRooms(store).status(ACC, ROOM)?.ready);
        await redraw();
        expect(note(view)).toBeNull();
        await done();
    });

    it('says it again while the group is repaired, and nothing once MLS is off', async () => {
        const { store, view, redraw, mock, done } = await page();
        mock('mls_room', { jid: ROOM });
        await until(() => mlsRooms(store).status(ACC, ROOM)?.ready);
        mock('emit', { module: 'mls', name: 'Status', args: { acc: ACC, jid: ROOM, on: true, ready: false, members: 0, people: 0, epoch: 0, strangers: 0, full: false } });
        await until(() => mlsRooms(store).status(ACC, ROOM)?.ready === false);
        await redraw();
        expect(note(view)).toBe('Setting up encryption…');
        mock('mls_room', { jid: ROOM, on: false });
        await until(() => mlsRooms(store).status(ACC, ROOM)?.on === false);
        await redraw();
        expect(note(view)).toBeNull();
        await done();
    });
});

describe('mlsRefusal', () => {
    const err = (text: string) => new BackendError('mls', 'enable', text);
    it("says each of libtacky's reasons in words", () => {
        expect(mlsRefusal(err('not_available'))).toBe('This device is not ready for MLS yet.');
        expect(mlsRefusal(err('not_private'))).toBe('MLS needs a members-only room that shows who is who.');
        expect(mlsRefusal(err('members_without_mls\nmira@example.org\nreed@example.net'), (j) => j.split('@')[0]!)).toBe('Not everyone has an app with MLS: mira, reed');
        expect(mlsRefusal(err('members_untrusted\npavel@another.im'))).toBe('No trusted device for: pavel@another.im');
        expect(mlsRefusal(err('too_many_devices'))).toBe('Too many devices for MLS in this room.');
        expect(mlsRefusal(err('offline'))).toBe('Could not change the encryption: offline');
    });
});
