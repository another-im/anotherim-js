// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { details } from '../src/state/details.js';
import { connectivity } from '../src/state/connectivity.js';
import { dismissTopLayer } from '../src/state/shell.js';
import { AimAppShell } from '../src/views/app-shell.js';
import { cardAction } from '../src/state/content.js';
import type { Message } from '../src/protocol/model.js';
import { historySync } from '../src/state/history-sync.js';
import { flush } from './fake-transport.js';
import { chatRow, seededStore } from './seeded-store.js';

/*
 * The window's own doings that the other shell tests leave: the details
 * column drawn beside a room and put away by Esc, a row's context menu, a
 * tapped attachment, an `xmpp:` link clicked in a message, and what the
 * shell says after a QR link verified (or failed to verify) two devices.
 */

const ACC = 'ann@another.im';
const REED = 'reed@example.net';
const ROOM = 'tea@rooms.example.net';

async function mounted() {
    const seeded = await seededStore({
        [ACC]: [chatRow({ jid: REED, name: 'Reed' }), chatRow({ jid: ROOM, name: 'Tea', groupchat: true, source: 'bookmark' })],
    });
    const shell = new AimAppShell();
    shell.store = seeded.store;
    document.body.replaceChildren(shell);
    await shell.updateComplete;
    return { ...seeded, shell, root: shell.shadowRoot! };
}

async function settle(shell: AimAppShell) {
    await flush();
    await shell.updateComplete;
}

afterEach(() => {
    document.body.replaceChildren();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('the details column in the window', () => {
    it('draws a room’s people beside the room, its page on the preference, and Esc puts it away', async () => {
        // No measure of the window here: the column is taken to fit.
        vi.stubGlobal('ResizeObserver', undefined);
        // A window that meets Auto's 1100 px.
        vi.stubGlobal('innerWidth', 1280);
        const { store, shell, root } = await mounted();
        void store.openChat(ROOM);
        await settle(shell);
        // A room on a wide window brings its people up by itself.
        expect(details(store).panel).toBe('people');
        const aside = root.querySelector('aside.details')!;
        expect(aside.classList.contains('members')).toBe(true);
        expect(aside.querySelector('aim-muc-details')!.hasAttribute('people')).toBe(true);

        // A contact's chat has no people: no column for it.
        void store.openChat(REED);
        await settle(shell);
        expect(root.querySelector('aside.details')).toBeNull();

        // Esc with the people panel up over a contact's chat: the column draws nothing, so Esc leaves it.
        expect(dismissTopLayer(store)).toBe(false);

        // The room again, its page in the column under the side-panel preference.
        void store.openChat(ROOM);
        await settle(shell);
        details(store).open(ACC, ROOM, true);
        await settle(shell);
        const page = root.querySelector('aside.details aim-muc-details')!;
        expect(page.hasAttribute('people')).toBe(false);
        expect(root.querySelector('aside.details')!.classList.contains('members')).toBe(false);

        // Esc takes the column down: it is the topmost layer.
        expect(dismissTopLayer(store)).toBe(true);
        await settle(shell);
        expect(details(store).shown).toBe(false);
        expect(root.querySelector('aside.details')).toBeNull();
    });
});

describe('the chat list’s and the chat’s requests to the window', () => {
    it('opens the row menu for a row in the list, titled by its name, and none for a row that is gone', async () => {
        const { store, root } = await mounted();
        const list = root.querySelector('aim-chat-list')!;
        list.dispatchEvent(new CustomEvent('row-menu', { detail: { acc: '', jid: 'nobody@example.net', x: 1, y: 2 } }));
        expect(store.ui.state.menu).toBeNull();
        list.dispatchEvent(new CustomEvent('row-menu', { detail: { acc: ACC, jid: REED, x: 10, y: 20 } }));
        const menu = store.ui.state.menu!;
        expect(menu).not.toBeNull();
        expect(menu.title).toBe('Reed');
        expect(menu.x).toBe(10);
        expect(menu.y).toBe(20);
    });

    it('shows a tapped picture in the viewer, and asks to open or save a file the viewer does not show', async () => {
        const { store, root } = await mounted();
        const view = root.querySelector('aim-chat-view')!;
        view.dispatchEvent(new CustomEvent('open-attachment', { detail: { url: 'data:image/png;base64,iVBORw0KGgo=', mime: 'image/png' } }));
        const sheet = store.ui.state.sheets.at(-1)!;
        expect(sheet.kind).toBe('media-viewer');
        expect((sheet.props as { items: Array<{ url: string }> }).items.map((i) => i.url)).toEqual(['data:image/png;base64,iVBORw0KGgo=']);

        view.dispatchEvent(new CustomEvent('open-attachment', { detail: { url: 'https://up.example.net/paper.pdf', mime: 'application/pdf' } }));
        await flush();
        const dialog = store.ui.state.dialog!;
        // A link's file has no name of its own.
        expect(dialog.title).toBe('file');
        expect(dialog.type === 'confirm' && dialog.confirm).toBe('Open');
        store.ui.cancelDialog();
        store.ui.closeKind('media-viewer');
        await flush();
    });
});

describe('a contact card’s Message for someone with no chat (#72)', () => {
    it('opens a chat with them, drawn by the card’s name, not the empty screen; nothing goes into the roster', async () => {
        const { store, shell, root, transport } = await mounted();
        const card = { timestamp: 9, from: REED, body: '', content: { type: 'contact', jid: 'lena@example.org', name: 'Lena' } } as unknown as Message;
        void cardAction(store, ACC, REED, card, { action: 'open-chat', jid: 'lena@example.org', name: 'Lena' });
        await settle(shell);
        const view = root.querySelector('aim-chat-view')!;
        expect(view.chat).toMatchObject({ acc: ACC, jid: 'lena@example.org', name: 'Lena', source: 'free' });
        expect(transport.calls('roster', 'add')).toHaveLength(0);

        // A chat the list already has is drawn by its own row.
        void cardAction(store, ACC, REED, card, { action: 'open-chat', jid: REED, name: 'Someone else' });
        await settle(shell);
        expect(view.chat).toMatchObject({ jid: REED, name: 'Reed' });
    });
});

describe('an xmpp: link clicked in the app', () => {
    it('says it cannot open a link that names nothing it knows', async () => {
        const { store, shell } = await mounted();
        shell.followUri('xmpp:juliet@example.net?frobnicate');
        expect(store.ui.state.toast).toBe('The link is not one this app can open: xmpp:juliet@example.net?frobnicate');
    });

    it('turns a sign-in code away on a signed-in device, unless the account can only be linked again', async () => {
        const { store, shell, transport } = await mounted();
        const code = `xmpp:${ACC}?login;token=abc;ua=web;mech=HT-SHA-256-NONE`;
        shell.followUri(code);
        expect(store.ui.state.toast).toBe('This device is already signed in; sign-in codes are for a fresh install.');
        expect(store.ui.state.sheets).toEqual([]);

        connectivity(store);
        transport.event('conn', 'AuthError', { acc: ACC, message: 'token revoked', relink: 1 });
        await flush();
        shell.followUri(code);
        expect(store.ui.state.sheets.map((s) => [s.kind, s.props])).toEqual([['relink-device', { acc: ACC, code }]]);
    });

    it('asks before adding a contact a link names without a name, and sends nothing on no', async () => {
        const { store, shell, transport } = await mounted();
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        transport.sent = [];
        shell.followUri('xmpp:juliet@example.net?roster');
        await flush();
        const dialog = store.ui.state.dialog!;
        expect(dialog.title).toBe('Add juliet@example.net as a contact?');
        expect(dialog.type === 'confirm' && dialog.confirm).toBe('Add contact');
        if (dialog.type === 'confirm') dialog.resolve(false);
        await flush();
        expect(transport.calls('roster', 'add')).toEqual([]);
        expect(store.state.openChat).toBe('');
    });

    it('says why an invitation it was told to accept could not be', async () => {
        const { store, shell, transport } = await mounted();
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        const uri = 'xmpp:mallory@example.org?roster;preauth=Q';
        shell.followUri(uri);
        await flush();
        const dialog = store.ui.state.dialog!;
        expect(dialog.title).toBe('Add mallory@example.org as a contact?');
        if (dialog.type === 'confirm') dialog.resolve(true);
        await flush();
        expect(transport.calls('roster', 'accept_invite').map(([a]) => a)).toEqual([{ acc: ACC, uri }]);
        transport.fail('roster', 'accept_invite', 'the token has expired');
        await flush();
        expect(store.ui.state.toast).toBe('The invitation could not be accepted: the token has expired');
    });
});

describe('an xmpp: link to a chat, with two accounts (#109)', () => {
    const BOB = 'bob@another.im';
    const CAROL = 'carol@example.org';

    async function two() {
        const seeded = await seededStore({ [ACC]: [chatRow({ jid: REED })], [BOB]: [chatRow({ jid: CAROL })] });
        const shell = new AimAppShell();
        shell.store = seeded.store;
        document.body.replaceChildren(shell);
        await shell.updateComplete;
        return { ...seeded, shell };
    }

    it('opens the chat on the account whose chat held the link, though another has a chat with the address', async () => {
        const { store, shell } = await two();
        expect(store.state.activeAccount).toBe(ACC);
        shell.followUri(`xmpp:${CAROL}?message`, ACC);
        await settle(shell);
        expect(store.state.activeAccount).toBe(ACC);
        expect(store.state.openChat).toBe(CAROL);
    });

    it('opens a link from outside the app where a chat with the address is', async () => {
        const { store, shell } = await two();
        shell.followUri(`xmpp:${CAROL}?message`);
        await settle(shell);
        expect(store.state.activeAccount).toBe(BOB);
        expect(store.state.openChat).toBe(CAROL);
    });
});

describe('a QR link between two devices', () => {
    const own = (device: number, trust: string, verified: boolean) => ({
        device,
        jid: ACC,
        trust,
        verified,
        active: true,
        fingerprint: `${device}`.repeat(64).slice(0, 64),
    });

    it('says the devices verified each other, and asks about an own device left undecided', async () => {
        const { store, transport } = await mounted();
        transport.event('omemo', 'LinkVerified', { acc: ACC, device: 7, role: 'scanner' });
        await flush();
        expect(store.ui.state.toast).toBe('Your devices verified each other through the QR code.');
        transport.answer('omemo', 'trust_list', [own(1, 'trusted', true), own(2, 'undecided', false)] as never);
        await flush();
        await flush();
        expect(store.ui.state.sheets.map((s) => [s.kind, s.props])).toEqual([['own-review', { acc: ACC }]]);
    });

    it('asks nothing when the list does not come within four seconds', async () => {
        const { store, transport } = await mounted();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        transport.event('omemo', 'LinkVerified', { device: 7 });
        await vi.advanceTimersByTimeAsync(0);
        expect(transport.calls('omemo', 'trust_list').at(-1)![0]).toEqual({ acc: ACC, jid: ACC });
        await vi.advanceTimersByTimeAsync(4000);
        expect(store.ui.state.sheets).toEqual([]);
    });

    it('says when they could not verify each other, and asks nothing', async () => {
        const { store, transport } = await mounted();
        transport.event('omemo', 'LinkVerifyFailed', { acc: ACC, device: 7 });
        await flush();
        expect(store.ui.state.toast).toBe(
            'Your devices could not verify each other. Compare their keys in the encryption settings.',
        );
        expect(transport.calls('omemo', 'trust_list')).toEqual([]);
    });
});

describe('a sign-in', () => {
    it('asks no history question by itself, unreadable messages or not; a device that asks gets one', async () => {
        const { store, shell, root, transport } = await mounted();
        shell.dispatchEvent(new CustomEvent('signed-in', { detail: { acc: ACC } }));
        transport.event('message', 'New', { acc: ACC, jid: REED, message: { unreadable: 'run', content: { type: 'unreadable' } } });
        await settle(shell);
        expect(historySync(store).pending).toBeNull();
        const ask = root.querySelector('aim-history-ask')!;
        expect(ask.shadowRoot!.querySelector('aim-sheet')).toBeNull();
        // The fetching is libtacky's: the app neither allows nor denies anything by itself.
        expect(transport.calls('history', 'allow')).toHaveLength(0);
        expect(transport.calls('history', 'deny')).toHaveLength(0);

        transport.event('history', 'Asked', { acc: ACC, device: 4242, label: 'Laptop', fingerprint: 'ab'.repeat(32) });
        await settle(shell);
        await ask.updateComplete;
        expect(ask.shadowRoot!.querySelector('aim-sheet')?.getAttribute('heading')).toBe('Allow this device to fetch encrypted history?');
    });
});
