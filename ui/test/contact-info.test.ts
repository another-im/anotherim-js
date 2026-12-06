// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import type { JsonValue } from '../src/protocol/frames.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { menuItems } from '../src/views/menus.js';
import { byLastInteraction, formIcon, peerPresence, type PeerPresenceState } from '../src/state/peer-presence.js';
import { occupantOf, sharingNote, type AimContactInfo } from '../src/views/contact-info.js';
import { mediaRows } from '../src/views/media-browser.js';
import '../src/views/contacts.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import type { AimChatView } from '../src/views/chat-view.js';
import { fakeBackend, flush } from './fake-transport.js';
import { readEyes } from '../src/state/read-eyes.js';

/*
 * Contact info (contact-info.ts): one page for every person -- a contact, a
 * stranger, a gateway's peer, ourselves, a room's member -- each part only
 * where it applies (the user, 2026-10-12).
 */

const ACC = 'ann@another.im';

function entry(over: Partial<ChatEntry>): ChatEntry {
    return {
        jid: 'reed@example.net',
        name: 'Reed',
        source: 'roster',
        groupchat: false,
        autojoin: false,
        last_activity: 0,
        unread: 0,
        unread_mentions: 0,
        approved: false,
        groups: [],
        ...over,
    };
}

/** A store holding one chat row, and contact info open on `jid`. */
async function mounted(row: ChatEntry | null, jid = 'reed@example.net') {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const begun = store.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    transport.answerSettings();
    await flush();
    transport.answer('audio', 'engine', 'native');
    await flush();
    transport.answer('account', 'list', [ACC]);
    await flush();
    transport.answer('chatlist', 'get', (row ? [row] : []) as never);
    transport.answer('roster', 'get', []);
    await flush();
    transport.answer('calls', 'list', []);
    await begun;
    transport.sent = [];
    const el = document.createElement('aim-contact-info') as AimContactInfo;
    el.store = store;
    el.acc = ACC;
    el.jid = jid;
    document.body.appendChild(el);
    await el.updateComplete;
    const q = (sel: string) => el.shadowRoot!.querySelector<HTMLElement>(sel);
    const qa = (sel: string) => [...el.shadowRoot!.querySelectorAll<HTMLElement>(sel)];
    const redraw = async () => {
        await flush();
        await el.updateComplete;
    };
    return { transport, store, el, q, qa, redraw };
}

const MATRIX_GATEWAY = {
    jid: 'matrix.another.im',
    name: 'Matrix',
    category: 'gateway',
    type: 'matrix',
    features: [],
    identities: [{ category: 'gateway', type: 'matrix', name: 'Matrix' }],
};

const tiles = (qa: (s: string) => HTMLElement[]) => qa('.tiles .tile').map((t) => t.classList[1]);
const checked = (el: HTMLElement | null) => el?.getAttribute('aria-checked');

describe('sharingNote', () => {
    it('words each subscription as ContactDetailsPage.qml does', () => {
        expect(sharingNote('both')).toBe("You can each see the other's status.");
        expect(sharingNote('to')).toBe('You see their status. They cannot see yours.');
        expect(sharingNote('from')).toBe('They see your status. You cannot see theirs.');
        expect(sharingNote('none', 'subscribe')).toBe('Waiting for them to approve your request.');
        expect(sharingNote('none')).toBe("Neither of you can see the other's status.");
    });
});

describe('occupantOf', () => {
    it('is the room and nick given, or a private message JID read back, else nobody', () => {
        expect(occupantOf('', 'r@muc', 'mira', [])).toEqual({ room: 'r@muc', nick: 'mira' });
        expect(occupantOf('reed@example.net', '', '', [])).toBeNull();
        const pm = entry({ jid: 'tacky@conference.another.im/Kalev', pm: true, room: 'tacky@conference.another.im', nick: 'Kalev' } as Partial<ChatEntry>);
        expect(occupantOf(pm.jid, '', '', [pm])).toEqual({ room: 'tacky@conference.another.im', nick: 'Kalev' });
    });
});

describe('mediaRows', () => {
    it('keeps the kinds with something in them, in the page order, with Telegram-like words', () => {
        const rows = mediaRows({ media: 2, image: 2, video: 0, file: 3, audio: 1, link: 0 });
        expect(rows.map((r) => [r.row.kind, r.row.tab, r.row.words(r.n)])).toEqual([
            ['image', 'photo', '2 photos'],
            ['file', 'file', '3 files'],
            ['audio', 'audio', '1 voice message or audio'],
        ]);
        expect(mediaRows(undefined)).toEqual([]);
        expect(mediaRows({})).toEqual([]);
    });
});

describe('<aim-contact-info> about a contact', () => {
    it('draws the head, the four tiles, the facts, the status switches and the last card; no keys on the page', async () => {
        const { transport, q, qa, el } = await mounted(entry({ subscription: 'from', callable: true }));
        expect(q('.head .name .name-text')!.textContent).toBe('Reed');
        expect(q('.head .status-line')!.textContent!.trim()).toBe('Not available');
        expect(tiles(qa)).toEqual(['message', 'call', 'encryption', 'more']);
        expect(q('.fact.address .jid')!.textContent!.trim()).toBe('reed@example.net');
        expect(q('.fact.address .caption')!.textContent).toBe('XMPP address');
        // The caption is above the value.
        expect(q('.fact.address .text')!.firstElementChild!.classList.contains('caption')).toBe(true);
        // Our name for them is the head's; the facts are what was published.
        expect(q('.roster-name')).toBeNull();
        expect(q('.card.sharing h3')!.textContent).toBe('In your contacts');
        expect(q('.card.sharing .desc')!.textContent).toBe('They see your status. You cannot see theirs.');
        expect(q('.card.last .remove-contact')).not.toBeNull();
        // The keys, ours and theirs, are the Encryption window's.
        expect(q('aim-trust-list')).toBeNull();
        expect(transport.calls('omemo', 'own_fingerprint')).toEqual([]);
        // A desktop window: the preferences' bare dialog card.
        expect(q('aim-sheet')!.hasAttribute('bare')).toBe(true);
        expect((q('aim-sheet') as HTMLElement & { heading: string }).heading).toBe('Contact info');
        el.remove();
    });

    it("beside the chat: the sheet's own bar with its close, the page in its scrolling body, no floating close", async () => {
        const { q, el } = await mounted(entry({ subscription: 'both' }));
        el.inline = true;
        await el.updateComplete;
        const sheet = q('aim-sheet') as HTMLElement & { heading: string; updateComplete: Promise<unknown> };
        await sheet.updateComplete;
        // 2026-12-07: the bare card's close floated over the page's lines once the column scrolled.
        expect(sheet.hasAttribute('inline')).toBe(true);
        expect(sheet.hasAttribute('bare')).toBe(false);
        expect(sheet.heading).toBe('Contact info');
        expect(sheet.shadowRoot!.querySelector('header .x')).not.toBeNull();
        expect(q('.scroll')).toBeNull();
        expect(q('aim-sheet > .page .head .cover')).not.toBeNull();
        el.remove();
    });

    it('says the presence line from the device used last, as the chat header does', async () => {
        const { transport, q, el, redraw } = await mounted(entry({ subscription: 'both' }));
        transport.answer('presence', 'resources', {
            phone: { show: 'away', status: 'On the bus', priority: 0, idle_since: 0, client_form: 'phone', client: {} },
        });
        await redraw();
        expect(q('.head .status-line')!.textContent!.trim()).toBe('On the bus');
        el.remove();
    });

    it('opens the chat from Open chat and calls from Call, closing the sheet; Call is greyed when nothing online takes one', async () => {
        const { store, q, el } = await mounted(entry({ callable: true }));
        store.ui.open('contact-info', { acc: ACC, jid: 'reed@example.net' });
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        expect(q('.tile.message')!.textContent!.trim()).toBe('Open chat');
        q('.tile.message')!.click();
        expect(open).toHaveBeenCalledWith('reed@example.net', ACC);
        expect(store.ui.state.sheets).toHaveLength(0);
        const call = vi.spyOn(store, 'startCall').mockImplementation(() => {});
        q('.tile.call')!.click();
        expect(call).toHaveBeenCalledWith('reed@example.net');
        el.remove();
        const off = await mounted(entry({ callable: false }));
        expect(off.q('.tile.call')!.getAttribute('aria-disabled')).toBe('true');
        off.el.remove();
    });

    // The user, 2026-11-20 (owl, "Not available", the Call tile greyed and
    // dead): "I can't call that appears offline, however I should be able to
    // call with confirmation that it appears to be offline".
    it('keeps Call pressable for a contact who appears offline, drawn inactive; dead only where their devices take no call', async () => {
        const { transport, store, q, el, redraw } = await mounted(entry({ callable: false }));
        // Our account down: nothing can be placed.
        expect(q('.tile.call')!.getAttribute('aria-disabled')).toBe('true');
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await redraw();
        const tile = q('.tile.call') as HTMLButtonElement;
        expect(tile.disabled).toBe(false);
        expect(tile.classList.contains('away')).toBe(true);
        expect(tile.title).toBe('Reed appears to be offline');
        // The reason read as its description, not only a title (RV18 M4).
        expect((tile.getRootNode() as ShadowRoot).getElementById(tile.getAttribute('aria-describedby')!)?.textContent).toBe('Reed appears to be offline');
        const call = vi.spyOn(store, 'startCall').mockImplementation(() => {});
        tile.click();
        expect(call).toHaveBeenCalledWith('reed@example.net');
        el.remove();

        const online = await mounted(entry({ callable: false, presence: 'available' }));
        online.transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await online.redraw();
        // Dead, yet focusable: the reason is its description and a press says it (RV18 M4).
        const dead = online.q('.tile.call') as HTMLButtonElement;
        expect(dead.disabled).toBe(false);
        expect(dead.getAttribute('aria-disabled')).toBe('true');
        expect(dead.classList.contains('away')).toBe(false);
        expect((dead.getRootNode() as ShadowRoot).getElementById(dead.getAttribute('aria-describedby')!)?.textContent).toBe('This contact cannot take a call right now.');
        const rang = vi.spyOn(online.store, 'startCall').mockImplementation(() => {});
        dead.click();
        expect(rang).not.toHaveBeenCalled();
        expect(online.store.ui.state.toast).toBe('This contact cannot take a call right now.');
        online.el.remove();
    });

    it('opens Encryption information on them from the Encryption tile, its padlock open while unencrypted', async () => {
        const { transport, store, q, el, redraw } = await mounted(entry({}));
        transport.answer('omemo', 'chat_state', { jid: 'reed@example.net', enabled: false, explicit: false, peer_supports: 'no', reason: 'peer_unsupported' });
        await redraw();
        expect(q('.tile.encryption')!.classList.contains('off')).toBe(true);
        expect(q('.tile.encryption svg')!.getAttribute('data-icon')).toBe('lockOpen');
        q('.tile.encryption')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'encryption-info', props: { acc: ACC, jid: 'reed@example.net' } });
        el.remove();
    });

    // The user, 2026-10-25: "move 'mute' to 'more'. so the 4 buttons remains".
    it('has Mute on More for a contact, ahead of the pin: Mute… opens the durations, Unmute is at once', async () => {
        const { transport, store, q, el, redraw } = await mounted(entry({}));
        expect(q('.tile.mute, .tile.unmute')).toBeNull();
        q('.tile.more')!.click();
        const items = () => store.ui.state.menu!.items;
        expect(items().map((i) => [i.label, i.icon])).toEqual([
            ['Start secret chat', 'lock'],
            ['Mute…', 'notificationsOff'],
            ['Pin chat', 'pushPin'],
            // Not on the chat list's row for a person: here, with what is done to a contact.
            ['Refresh avatar', 'refresh'],
            // Reed is no mutual contact: his files can be trusted to come by themselves.
            ['Always download files', 'download'],
            ['Share contact…', 'share'],
            ['Chat appearance…', 'image'],
        ]);
        items()[1]!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'mute-chat', props: { acc: ACC, jid: 'reed@example.net', name: 'Reed' } });
        // The row comes back muted: the entry turns to Unmute.
        transport.event('chatlist', 'Item', { acc: ACC, item: entry({ muted: 1, muted_until: 'never' }) } as never);
        await redraw();
        store.ui.closeMenu();
        q('.tile.more')!.click();
        expect(items()[1]!.label).toBe('Unmute');
        transport.sent = [];
        items()[1]!.run();
        expect(transport.calls('chats', 'unmute')[0]![0]).toEqual({ acc: ACC, jid: 'reed@example.net' });
        el.remove();
    });

    it('offers Pin chat on More, the chat menus’ own entry, and Unpin chat once pinned', async () => {
        // The user, 2026-10-23: "no pin in contact menu.. there is a 'more' menu, why its not that".
        const { transport, store, q, el, redraw } = await mounted(entry({}));
        q('.tile.more')!.click();
        expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual(['Start secret chat', 'Mute…', 'Pin chat', 'Refresh avatar', 'Always download files', 'Share contact…', 'Chat appearance…']);
        transport.sent = [];
        store.ui.state.menu!.items[2]!.run();
        expect(transport.calls('chatlist', 'pin')[0]![0]).toEqual({ acc: ACC, jid: 'reed@example.net' });
        transport.event('chatlist', 'Item', { acc: ACC, item: entry({ pinned: 1 }) } as never);
        await redraw();
        q('.tile.more')!.click();
        expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual(['Start secret chat', 'Mute…', 'Unpin chat', 'Refresh avatar', 'Always download files', 'Share contact…', 'Chat appearance…']);
        store.ui.state.menu!.items[2]!.run();
        expect(transport.calls('chatlist', 'unpin')[0]![0]).toEqual({ acc: ACC, jid: 'reed@example.net' });
        el.remove();
        // No chat, nothing to pin or mute: a secret chat to start, the avatar, their files and Share contact….
        expect(menuItems('contact-info', { acc: ACC, jid: 'reed@example.net', chat: null, kind: 'contact', address: 'reed@example.net' }, store).map((i) => i.label)).toEqual(['Start secret chat', 'Refresh avatar', 'Always download files', 'Share contact…']);
    });

    it('offers Commands… as a row of the last card where they advertise commands', async () => {
        const { transport, store, q, el, redraw } = await mounted(entry({}));
        expect(q('.card.last .commands')).toBeNull();
        peerPresence(store).track(ACC, 'reed@example.net');
        transport.answer('presence', 'get', { show: 'available', status: '' });
        transport.answer('presence', 'resources', {
            desk: { show: '', status: '', priority: 5, idle_since: 0, client_form: 'pc', client: { features: ['http://jabber.org/protocol/commands'] } },
        });
        await redraw();
        q('.card.last .commands')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'adhoc', props: { acc: ACC, jid: 'reed@example.net', name: 'Reed' } });
        el.remove();
    });

    it('renames a contact in place: a click on the name, Enter saves with roster item', async () => {
        const { transport, q, el } = await mounted(entry({}));
        const name = q('.head .rename') as HTMLButtonElement;
        expect(name.title).toBe('Rename');
        expect(name.querySelector('.pencil-mark svg')).not.toBeNull();
        name.click();
        await el.updateComplete;
        const input = q('.head .name-input') as HTMLInputElement;
        expect(input.value).toBe('Reed');
        expect(el.shadowRoot!.activeElement).toBe(input);
        input.value = '  Reed Moss ';
        input.dispatchEvent(new Event('input'));
        transport.sent = [];
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        await el.updateComplete;
        expect(transport.calls('roster', 'item')[0]![0]).toEqual({ acc: ACC, jid: 'reed@example.net', name: 'Reed Moss' });
        // Back to the name, focus on it.
        expect(q('.head .name-input')).toBeNull();
        expect(el.shadowRoot!.activeElement).toBe(q('.head .rename'));
        el.remove();
    });

    it('puts the name back on Escape, writing nothing, and keeps the sheet open', async () => {
        const { transport, store, q, el } = await mounted(entry({}));
        store.ui.open('contact-info', { acc: ACC, jid: 'reed@example.net' });
        q('.head .rename')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2' }));
        await el.updateComplete;
        const input = q('.head .name-input') as HTMLInputElement;
        input.value = 'Someone';
        input.dispatchEvent(new Event('input'));
        transport.sent = [];
        const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true });
        input.dispatchEvent(esc);
        await el.updateComplete;
        // The blur that follows finds nothing to save.
        input.dispatchEvent(new Event('blur'));
        expect(transport.calls('roster', 'item')).toEqual([]);
        expect(q('.head .name-input')).toBeNull();
        expect(q('.head .name-text')!.textContent).toBe('Reed');
        expect(store.ui.state.sheets).toHaveLength(1);
        el.remove();
    });

    it('saves on leaving the field, writes nothing when unchanged, and an empty name drops ours for theirs', async () => {
        const { transport, q, el, redraw } = await mounted(entry({}));
        transport.answer('vcard', 'get', { fn: 'Reed Moss', given: '', family: '', nickname: '', email: [], tel: [] });
        await redraw();
        q('.head .rename')!.click();
        await el.updateComplete;
        let input = q('.head .name-input') as HTMLInputElement;
        // Their own name is the hint of what an empty one comes to.
        expect(input.placeholder).toBe('Reed Moss');
        transport.sent = [];
        input.dispatchEvent(new Event('blur'));
        await el.updateComplete;
        expect(transport.calls('roster', 'item')).toEqual([]);
        q('.head .rename')!.click();
        await el.updateComplete;
        input = q('.head .name-input') as HTMLInputElement;
        input.value = '';
        input.dispatchEvent(new Event('input'));
        input.dispatchEvent(new Event('blur'));
        expect(transport.calls('roster', 'item')[0]![0]).toEqual({ acc: ACC, jid: 'reed@example.net', name: '' });
        el.remove();
    });

    it('draws the address QR code behind its tool, and copies the address on a tap', async () => {
        const { store, q, el } = await mounted(entry({}));
        expect(q('aim-qr-code')).toBeNull();
        q('.qr-toggle')!.click();
        await el.updateComplete;
        expect((q('aim-qr-code') as HTMLElement & { value: string }).value).toBe('xmpp:reed@example.net');
        const copy = vi.spyOn(store.ui, 'copy').mockResolvedValue(undefined as never);
        q('.fact.address .jid')!.click();
        expect(copy).toHaveBeenCalledWith('reed@example.net', 'Address copied');
        expect(q('.fact.address .jid')!.title).toBe('Copy address');
        // And its copy glyph beside the QR code's.
        copy.mockClear();
        expect(q('.fact.address .copy-address svg')!.getAttribute('data-icon')).toBe('contentCopy');
        q('.fact.address .copy-address')!.click();
        expect(copy).toHaveBeenCalledWith('reed@example.net', 'Address copied');
        el.remove();
    });

    it('lists their online resources under "Devices", one line each as the header\'s popover has them, the device used last first', async () => {
        const { transport, el, redraw } = await mounted(entry({ subscription: 'both' }));
        expect(transport.calls('presence', 'resources')).toEqual([[{ acc: ACC, jid: 'reed@example.net' }, expect.any(Number)]]);
        transport.answer('presence', 'resources', {
            'another.im.xac1wFQW-x': { show: 'away', status: 'On the bus', priority: 0, idle_since: 0, client_form: 'phone', client: { name: 'another.im', features: [] } },
            'Desktop.fbf0e0e2': { show: 'dnd', status: '', priority: 0, idle_since: 0, client_form: 'pc', client: { features: [] } },
            'web.vIRz': { show: 'chat', status: '', priority: 0, idle_since: 0, client_form: 'web', client: { name: 'another.im (Js)', features: [] } },
            'laptop': { show: '', status: 'Writing tests', priority: 0, idle_since: 0, client_form: '', client: {} },
            'zz': { show: 'away', status: '', priority: 0, idle_since: 1_700_000_000_000_000, client_form: '', client: {} },
        });
        await redraw();
        // The user, 2026-11-01: "rename 'Online on' to 'Devices'".
        expect(el.shadowRoot!.querySelector('.fact.devices .caption')!.textContent).toBe('Devices');
        const rows = [...el.shadowRoot!.querySelectorAll<HTMLElement>('ul.devices > li.res')];
        const line = (r: HTMLElement) => ({
            cells: [...r.children].map((c) => (c.getAttribute('class') ?? '').split(' ')[0] || c.tagName.toLowerCase()),
            name: r.querySelector('.res-name')!.textContent!.replace(/\s+/g, ' ').trim(),
            time: r.querySelector('.res-time')?.textContent!.trim() ?? '',
        });
        expect(rows.map(line)).toEqual([
            // One line a device, as the header's popover draws it
            // (views/device-rows.ts; the user, 2026-11-01: "no traffic
            // lights, same styling"): the glyph, the name with the
            // resource tinted after it, and when it was seen if idle; no
            // dot, no state, no status.
            { cells: ['icon', 'res-name'], name: 'another.im (Js) web.vIRz', time: '' },
            { cells: ['icon', 'res-name'], name: 'laptop', time: '' },
            { cells: ['icon', 'res-name'], name: 'another.im xac1wFQW-x', time: '' },
            { cells: ['icon', 'res-name'], name: 'Desktop.fbf0e0e2', time: '' },
            { cells: ['icon', 'res-name', 'res-time'], name: 'zz', time: expect.stringMatching(/^was seen /) },
        ]);
        expect(el.shadowRoot!.querySelector('.fact.devices')!.textContent).not.toMatch(/Writing tests|On the bus|Do not disturb|Free to chat/);
        expect(el.shadowRoot!.querySelector('.fact.devices .dot')).toBeNull();
        expect(rows.map((r) => r.querySelector('svg')!.getAttribute('data-icon'))).toEqual(['globe', 'desktop', 'smartphone', 'desktop', 'desktop']);
        expect(formIcon('phone')).toBe('smartphone');
        // A resource going away redraws the list.
        transport.sent = [];
        transport.event('presence', 'Changed', { acc: ACC, jid: 'reed@example.net', show: 'away', status: '' });
        transport.answer('presence', 'resources', { zz: { show: 'away', status: '', priority: 0, idle_since: 0, client_form: '', client: {} } });
        await redraw();
        expect(el.shadowRoot!.querySelectorAll('ul.devices > li.res')).toHaveLength(1);
        // Every presence wiped (libtacky 1.2.26 says so at a fresh session that
        // could not resume): read again, so a device gone meanwhile goes too.
        transport.sent = [];
        transport.event('presence', 'Changed', { acc: ACC, action: 'clear' });
        expect(transport.calls('presence', 'resources')).toEqual([[{ acc: ACC, jid: 'reed@example.net' }, expect.any(Number)]]);
        transport.answer('presence', 'resources', {});
        await redraw();
        expect(el.shadowRoot!.querySelectorAll('ul.devices > li.res')).toHaveLength(0);
        el.remove();
    });

    it("draws the devices as the chat header's popover does, row for row: one line each, when seen, no dot", async () => {
        // The user, 2026-10-21: the hover said "Last seen 9 minutes ago" in
        // amber, the card a green "Online" for every device.
        const now = Date.UTC(2026, 9, 21, 12, 0, 0);
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(now);
        try {
            const us = (msAgo: number) => (now - msAgo) * 1000;
            const raw = {
                'Monal-iOS.e6235b77': { show: 'away', status: '', idle_since: us(9 * 60_000), client_form: 'phone', client: { name: 'Monal' } },
                'web.vIRz': { show: 'available', status: '', idle_since: us(3600_000), client_form: 'pc', client: { name: 'another.im (Js)' } },
                'Monal-macOS.4e1f94d9': { show: 'xa', status: '', idle_since: us(3 * 24 * 3600_000), client_form: 'phone', client: { name: 'Monal' } },
            };
            const { transport, el, redraw } = await mounted(entry({ subscription: 'both' }));
            transport.answer('presence', 'resources', raw as never);
            await redraw();
            const cardRows = [...el.shadowRoot!.querySelectorAll<HTMLElement>('ul.devices > li.res')];
            const card = cardRows.map((r) => r.title);

            // The header's popover, on the same three resources.
            const view = document.createElement('aim-chat-view') as AimChatView;
            view.acc = ACC;
            view.chat = entry({ subscription: 'both' });
            view.messages = [];
            (view as unknown as { peer: PeerPresenceState }).peer = {
                acc: ACC,
                jid: 'reed@example.net',
                show: 'away',
                status: '',
                deviceStatus: '',
                oneStatus: '',
                idleSince: us(9 * 60_000),
                resources: Object.entries(raw)
                    .map(([resource, r]) => ({
                        resource,
                        show: r.show as PeerPresenceState['show'],
                        status: r.status,
                        idleSince: r.idle_since,
                        form: r.client_form,
                        client: r.client.name,
                        commands: false,
                    }))
                    .sort(byLastInteraction),
            };
            document.body.appendChild(view);
            await view.updateComplete;
            const popRows = [...view.shadowRoot!.querySelectorAll<HTMLElement>('header .presence-pop .res')];
            const pop = popRows.map((r) => ({
                dot: !!r.querySelector('.dot'),
                show: !!r.querySelector('.res-show'),
                time: r.querySelector('.res-time')?.textContent!.trim() ?? '',
            }));
            const popHtml = popRows.map((r) => r.innerHTML.replace(/<!--[^>]*-->/g, ''));
            view.remove();

            // The card in the same order as the header (byLastInteraction).
            expect(card).toEqual(['Monal-iOS.e6235b77', 'web.vIRz', 'Monal-macOS.4e1f94d9']);
            // The popover (the user, 2026-11-01): no dot, no state line, when
            // each was seen; past a day the date and the time.
            expect(pop.map((r) => [r.dot, r.show])).toEqual([
                [false, false],
                [false, false],
                [false, false],
            ]);
            expect(pop.map((r) => r.time)).toEqual(['was seen 9 minutes ago', 'was seen 1 hour ago', expect.stringMatching(/^was seen .*18.* at \d{1,2}:\d{2}/)]);
            // And the contact page's "Devices" the very same rows ("in the
            // same style as while hovering: no traffic lights").
            expect(cardRows.map((r) => r.innerHTML.replace(/<!--[^>]*-->/g, ''))).toEqual(popHtml);
            el.remove();
        } finally {
            vi.useRealTimers();
        }
    });

    it('shows the vCard names that are set and not the roster name again', async () => {
        const { transport, q, el, redraw } = await mounted(entry({}));
        expect(transport.calls('vcard', 'get')).toEqual([[{ acc: ACC, jid: 'reed@example.net' }, expect.any(Number)]]);
        transport.answer('vcard', 'get', { fn: 'Reed Moss', given: 'Reed', family: 'Moss', nickname: '', email: [], tel: [] });
        await redraw();
        expect(q('.vcard-fn .value')!.textContent).toBe('Reed Moss');
        expect(q('.vcard-fn .caption')!.textContent).toBe('Full name');
        expect(q('.vcard-given')).toBeNull();
        expect(q('.vcard-family .value')!.textContent).toBe('Moss');
        expect(q('.vcard-nickname')).toBeNull();
        el.remove();
    });

    it("shows their PEP nickname (XEP-0172) from libtacky's cache, read only, beside the vCard names", async () => {
        const { transport, q, el, redraw } = await mounted(entry({}));
        expect(transport.calls('nick', 'get').map(([a]) => a)).toEqual([{ acc: ACC, jid: 'reed@example.net' }]);
        transport.answer('nick', 'get', 'reedy');
        transport.answer('vcard', 'get', { fn: 'Reed Moss', given: '', family: '', nickname: '', email: [], tel: [] });
        await redraw();
        expect(q('.pep-nick .caption')!.textContent).toBe('Nickname');
        expect(q('.pep-nick .value')!.textContent).toBe('reedy');
        expect(q('.pep-nick input, .pep-nick .pencil')).toBeNull();
        // Cached: nothing asked of their server.
        expect(transport.calls('nick', 'fetch')).toEqual([]);
        expect(q('.vcard-fn .value')!.textContent).toBe('Reed Moss');
        el.remove();
    });

    it('fetches their PEP nickname from their server when nothing is cached', async () => {
        const { transport, q, el, redraw } = await mounted(entry({}));
        transport.answer('nick', 'get', '');
        await redraw();
        expect(transport.calls('nick', 'fetch').map(([a]) => a)).toEqual([{ acc: ACC, jid: 'reed@example.net' }]);
        expect(q('.pep-nick')).toBeNull();
        transport.answer('nick', 'fetch', 'Moss');
        await redraw();
        expect(q('.pep-nick .value')!.textContent).toBe('Moss');
        el.remove();
    });

    it('reads it again on nick <Changed> for them, and leaves out a nickname already shown', async () => {
        const { transport, q, el, redraw } = await mounted(entry({}));
        transport.answer('nick', 'get', 'reedy');
        await redraw();
        transport.sent = [];
        transport.event('nick', 'Changed', { acc: ACC, jid: 'someone@else' });
        transport.event('nick', 'Changed', { acc: 'other@another.im', jid: 'reed@example.net' });
        await redraw();
        expect(transport.calls('nick', 'get')).toEqual([]);
        transport.event('nick', 'Changed', { acc: ACC, jid: 'reed@example.net' });
        await redraw();
        expect(transport.calls('nick', 'get').map(([a]) => a)).toEqual([{ acc: ACC, jid: 'reed@example.net' }]);
        transport.answer('nick', 'get', 'Reed Moss Jr');
        await redraw();
        expect(q('.pep-nick .value')!.textContent).toBe('Reed Moss Jr');
        // The same as the roster name under the picture: not said twice. A
        // <Changed> reads the cache only, never their server.
        transport.event('nick', 'Changed', { acc: ACC, jid: 'reed@example.net' });
        await redraw();
        transport.answer('nick', 'get', 'Reed');
        await redraw();
        expect(q('.pep-nick')).toBeNull();
        expect(transport.calls('nick', 'fetch')).toEqual([]);
        el.remove();
    });

    it('lists the chat media by kind, leaving out the empty ones, each opening the browser on its tab', async () => {
        const { transport, store, el, redraw } = await mounted(entry({}));
        transport.answer('message', 'media_counts', { media: 2, image: 2, video: 0, file: 3, audio: 1, link: 0 });
        await redraw();
        const media = el.shadowRoot!.querySelector('aim-media-rows')! as HTMLElement & { updateComplete: Promise<unknown> };
        await media.updateComplete;
        expect(media.hidden).toBe(false);
        const rows = [...media.shadowRoot!.querySelectorAll<HTMLElement>('.media-row')];
        expect(rows.map((r) => r.dataset.kind)).toEqual(['image', 'file', 'audio']);
        expect(rows.map((r) => r.textContent!.replace(/\s+/g, ' ').trim())).toEqual(['2 photos', '3 files', '1 voice message or audio']);
        rows[1]!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'media-browser', props: { acc: ACC, jid: 'reed@example.net', tab: 'file' } });
        rows[0]!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'media-browser', props: { tab: 'photo' } });
        el.remove();
    });

    it('hides the media card while there is nothing', async () => {
        const { transport, el, redraw } = await mounted(entry({}));
        transport.answer('message', 'media_counts', { media: 0, image: 0, video: 0, file: 0, audio: 0, link: 0 });
        await redraw();
        const media = el.shadowRoot!.querySelector('aim-media-rows')! as HTMLElement & { updateComplete: Promise<unknown> };
        await media.updateComplete;
        expect(media.hidden).toBe(true);
        el.remove();
    });

    it('removes the contact after a confirm, and blocks in red after one; Unblock once blocked', async () => {
        const { transport, store, q, el, redraw } = await mounted(entry({}));
        // No Block where the server blocks nothing.
        expect(q('.card.last .block-contact')).toBeNull();
        transport.event('blocking', 'Changed', { acc: ACC, list: [] });
        await redraw();
        const block = q('.card.last .block-contact')!;
        expect(block.classList.contains('danger')).toBe(true);
        // Not settings-rows' `.row.block`, which stacks the glyph over the words.
        expect(block.classList.contains('block')).toBe(false);
        transport.sent = [];
        q('.remove-contact')!.click();
        let d = store.ui.state.dialog;
        expect(d?.type === 'confirm' && d.title).toBe('Remove contact');
        if (d?.type === 'confirm') d.resolve(true);
        await flush();
        expect(transport.calls('roster', 'remove')[0]![0]).toMatchObject({ acc: ACC, jid: 'reed@example.net' });
        // Its chat closes with it.
        expect(transport.calls('chatlist', 'close').map(([x]) => x)).toEqual([{ acc: ACC, jid: 'reed@example.net' }]);
        block.click();
        await flush();
        // Block… asks whether the server takes spam reports (XEP-0377); this one does not: no box.
        transport.answer('caps', 'server_features', ['urn:xmpp:blocking']);
        await flush();
        d = store.ui.state.dialog;
        expect(d?.type === 'confirm' && d.confirm).toBe('Block');
        expect(d?.type === 'confirm' && d.option).toBeUndefined();
        if (d?.type === 'confirm') d.resolve(true);
        await redraw();
        expect(transport.calls('blocking', 'block')).toHaveLength(1);
        expect(q('.card.last .unblock')).not.toBeNull();
        q('.card.last .unblock')!.click();
        expect(transport.calls('blocking', 'unblock')).toHaveLength(1);
        el.remove();
    });

    it("reads the open account's row, not another account's chat with the same address", async () => {
        const { el } = await mounted(entry({ name: 'Someone else' }));
        expect(el.shadowRoot!.textContent).toContain('Someone else');
        el.acc = 'other@another.im';
        await el.updateComplete;
        expect(el.shadowRoot!.textContent).not.toContain('Someone else');
        el.remove();
    });
});

describe('Show who read', () => {
    it("a 1:1 chat's eyes on by default, off for this chat alone (state/read-eyes.ts)", async () => {
        const { q, el, store, redraw } = await mounted(entry({ subscription: 'both' }));
        const sw = () => q('.eyes-switch')!;
        expect(sw().closest('.row')!.textContent).toContain('Show who read');
        expect(checked(sw())).toBe('true');
        sw().click();
        await redraw();
        expect(readEyes(store).shown(ACC, 'reed@example.net')).toBe(false);
        expect(readEyes(store).shown(ACC, 'other@example.net')).toBe(true);
        expect(checked(sw())).toBe('false');
        el.remove();
    });
});

describe('status sharing switches', () => {
    const cases: Array<[string, Partial<ChatEntry>, string, string, string]> = [
        ['none', { subscription: 'none' }, "Neither of you can see the other's status.", 'false', 'false'],
        ['none, our request out', { subscription: 'none', ask: 'subscribe' }, 'Waiting for them to approve your request.', 'true', 'false'],
        ['to', { subscription: 'to' }, 'You see their status. They cannot see yours.', 'true', 'false'],
        ['from', { subscription: 'from' }, 'They see your status. You cannot see theirs.', 'false', 'true'],
        ['both', { subscription: 'both' }, "You can each see the other's status.", 'true', 'true'],
        ['none, approved ahead', { subscription: 'none', approved: true }, "Neither of you can see the other's status.", 'false', 'true'],
    ];

    for (const [label, over, note, see, share] of cases) {
        it(`${label}: says so, See their status ${see}, Allow them to see my status ${share}`, async () => {
            const { q, el } = await mounted(entry(over));
            expect(q('.card.sharing .desc')!.textContent).toBe(note);
            expect(checked(q('.see-theirs'))).toBe(see);
            expect(checked(q('.share'))).toBe(share);
            if (over.ask === 'subscribe') expect(q('.see-theirs')!.closest('.row')!.querySelector('.sub')!.textContent).toBe('Request sent');
            if (over.approved) expect(q('.share')!.closest('.row')!.querySelector('.sub')!.textContent).toBe('They will see your status as soon as they ask.');
            el.remove();
        });
    }

    it('asks with roster subscribe, and withdraws a waiting request with roster unsubscribe at once', async () => {
        const { transport, q, el } = await mounted(entry({ subscription: 'none' }));
        transport.sent = [];
        q('.see-theirs')!.click();
        expect(transport.sent).toEqual([['roster', 'subscribe', { acc: ACC, jid: 'reed@example.net' }]]);
        el.remove();
        const out = await mounted(entry({ subscription: 'none', ask: 'subscribe' }));
        out.transport.sent = [];
        out.q('.see-theirs')!.click();
        expect(out.transport.sent).toEqual([['roster', 'unsubscribe', { acc: ACC, jid: 'reed@example.net' }]]);
        out.el.remove();
    });

    it('stops seeing with roster unsubscribe and stops sharing with roster deny, each after a destructive confirm', async () => {
        for (const [cls, method, title, confirm] of [
            ['see-theirs', 'unsubscribe', 'Stop seeing their status?', 'Stop seeing'],
            ['share', 'deny', 'Stop sharing your status?', 'Stop sharing'],
        ] as const) {
            const { transport, store, q, el } = await mounted(entry({ subscription: 'both' }));
            transport.sent = [];
            q(`.${cls}`)!.click();
            let d = store.ui.state.dialog;
            expect(d?.type).toBe('confirm');
            if (d?.type === 'confirm') {
                expect(d.title).toBe(title);
                expect(d.text).toContain('Reed');
                expect(d.confirm).toBe(confirm);
                expect(d.danger).toBe(true);
                expect(d.safeFocus).toBe(true);
                d.resolve(false);
            }
            await flush();
            expect(transport.sent).toEqual([]);
            q(`.${cls}`)!.click();
            d = store.ui.state.dialog;
            if (d?.type === 'confirm') d.resolve(true);
            await flush();
            expect(transport.sent).toEqual([['roster', method, { acc: ACC, jid: 'reed@example.net' }]]);
            el.remove();
        }
    });

    it('shares ours ahead with roster preapprove, and says so when the server cannot', async () => {
        const { transport, store, q, el } = await mounted(entry({ subscription: 'to' }));
        const toasts: string[] = [];
        vi.spyOn(store.ui, 'toast').mockImplementation((text) => void toasts.push(text));
        q('.share')!.click();
        expect(transport.calls('roster', 'preapprove')).toEqual([[{ acc: ACC, jid: 'reed@example.net' }, expect.any(Number)]]);
        transport.answer('roster', 'preapprove', '');
        await flush();
        expect(toasts).toEqual([]);
        q('.share')!.click();
        transport.fail('roster', 'preapprove', 'the server does not support subscription pre-approval');
        await flush();
        expect(toasts).toEqual(['Your server shares your status only once they ask. Ask to see theirs first.']);
        el.remove();
    });

    it('approves their waiting request with roster approve, saying they ask', async () => {
        const { transport, q, el, redraw } = await mounted(entry({ subscription: 'to' }));
        transport.event('roster', 'Subscribe', { acc: ACC, jid: 'reed@example.net', type: 'subscribe', nick: '', status: '', preauth: false });
        await redraw();
        expect(q('.share')!.closest('.row')!.querySelector('.sub')!.textContent).toBe('They ask to see your status.');
        transport.sent = [];
        q('.share')!.click();
        expect(transport.sent).toEqual([['roster', 'approve', { acc: ACC, jid: 'reed@example.net', reciprocate: false }]]);
        el.remove();
    });
});

describe('<aim-contact-info> about a stranger', () => {
    it('offers the contact request (roster add) and, while they ask, sharing ours; no Remove contact', async () => {
        const { transport, q, qa, el, redraw } = await mounted(entry({ source: 'free', name: '', subscription: undefined }));
        expect(q('.card.sharing h3')!.textContent).toBe('Not in your contacts');
        expect(q('.card.sharing .desc')!.textContent).toBe('You have a conversation with them but have never added them.');
        // Not ours to rename: no roster item, as Rename… on the list.
        expect(q('.head .rename')).toBeNull();
        expect(q('.head .name')!.textContent).toBe('reed');
        expect(q('.see-theirs')).toBeNull();
        expect(q('.share')).toBeNull();
        expect(q('.remove-contact')).toBeNull();
        expect(tiles(qa)).toEqual(['message', 'call', 'encryption', 'more']);
        transport.sent = [];
        q('.ask')!.click();
        // What the address is comes first (roster identify), then the request.
        await redraw();
        expect(transport.sent.filter((f) => f[1] !== 'identify')).toEqual([['roster', 'add', { acc: ACC, jid: 'reed@example.net' }]]);
        transport.event('roster', 'Subscribe', { acc: ACC, jid: 'reed@example.net', type: 'subscribe', nick: '', status: '', preauth: false });
        await redraw();
        expect(checked(q('.share'))).toBe('false');
        el.remove();
    });
});

describe('<aim-contact-info> about a gateway peer', () => {
    it('names the network, and offers no status switch to a Matrix peer: the gateway shares none', async () => {
        const peer = 'alice%matrix.org@matrix.another.im';
        const { transport, q, el, redraw } = await mounted(entry({ jid: peer, name: '@alice:matrix.org', subscription: 'none' }), peer);
        // Before the gateway is known it looks like anyone else.
        expect(q('.see-theirs')).not.toBeNull();
        transport.event('search', 'Services', { acc: ACC, services: [MATRIX_GATEWAY] });
        await redraw();
        expect(q('.see-theirs')).toBeNull();
        expect(q('.network .value')!.textContent).toBe('Matrix via matrix.another.im');
        expect(q('.card.sharing .matrix')!.textContent).toContain('Matrix gateway');
        el.remove();
    });
});

describe('<aim-contact-info> about ourselves', () => {
    it('is My profile: our name with a pencil, Open chat, Encryption on our keys, More; no Call, switches or Block', async () => {
        const { store, q, qa, el } = await mounted(null, ACC);
        expect((q('aim-sheet') as HTMLElement & { heading: string }).heading).toBe('My profile');
        expect(tiles(qa)).toEqual(['message', 'encryption', 'more']);
        expect(q('.tile.message')!.textContent!.trim()).toBe('Open chat');
        expect(q('.fact.address .jid')!.textContent!.trim()).toBe(ACC);
        expect(q('.fact.own-name .pencil')).not.toBeNull();
        expect(q('.chip-bar .set-avatar')).not.toBeNull();
        expect(q('.card.sharing')).toBeNull();
        expect(q('.card.last')).toBeNull();
        // The account's settings are its page from Settings, Accounts alone.
        expect(q('aim-account-fields')).toBeNull();
        // Encryption opens the window on our own account: our devices.
        q('.tile.encryption')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'encryption-info', props: { acc: ACC, jid: ACC } });
        // Open chat opens the chat with ourselves.
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        q('.tile.message')!.click();
        expect(open).toHaveBeenCalledWith(ACC, ACC);
        // More: our presence, an invitation, the connection, our picture asked for again (no Account settings); the address copies from its fact.
        q('.tile.more')!.click();
        expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual(['Set status…', 'Invite a contact…', 'Connection info', 'Refresh avatar']);
        // Our own name is the pencil's, not the head's.
        expect(q('.head .rename')).toBeNull();
        el.remove();
    });

    it('has the Sessions card (own-sessions.ts) in place of a contact\'s "Online on"', async () => {
        const { transport, q, el, redraw } = await mounted(null, ACC);
        await redraw();
        const sessions = q('aim-own-sessions') as HTMLElement & { acc: string };
        expect(sessions).not.toBeNull();
        expect(sessions.acc).toBe(ACC);
        // The card reads our resources itself; the page draws no "Online on" of ours.
        expect(q('.fact.devices')).toBeNull();
        expect(transport.calls('clients', 'list').length + transport.calls('conn', 'bound_jid').length).toBeGreaterThan(0);
        el.remove();
    });

    it('has a phone number, a personal code and "Listed in the people directory" under our name, off until the directory says listed', async () => {
        const { transport, store, q, el, redraw } = await mounted(null, ACC);
        await redraw();
        // Greyed until the domain has said it has a directory.
        expect((q('.switch.listed') as HTMLButtonElement).disabled).toBe(true);
        transport.answer('search', 'services', [{ jid: 'people.another.im', name: 'People', category: 'directory', type: 'user', features: ['jabber:iq:search'], identities: [] }]);
        await redraw();
        expect((q('.switch.listed') as HTMLButtonElement).disabled).toBe(false);
        expect(q('.fact.listing-phone .caption')!.textContent).toBe('Phone number');
        expect(q('.fact.listing-code .caption')!.textContent).toBe('Personal code');
        const sw = q('.switch.listed')!;
        expect(sw.getAttribute('aria-checked')).toBe('false');
        const phone = q('#listing-phone') as HTMLInputElement;
        phone.value = '+372 5123 4567';
        phone.dispatchEvent(new Event('change'));
        await redraw();
        expect(store.settings.get('directory_listing:' + ACC)).toBe(JSON.stringify({ phone: '+37251234567', code: '', listed: false }));
        // Not in the vCard: nothing about the number goes anywhere but the listing.
        expect(transport.calls('vcard', 'set')).toEqual([]);
        sw.click();
        await redraw();
        expect((q('.switch.listed') as HTMLButtonElement).disabled).toBe(true);
        transport.answer('search', 'services', [{ jid: 'people.another.im', name: 'People', category: 'directory', type: 'user', features: ['jabber:iq:search'], identities: [] }]);
        await flush();
        transport.answer('adhoc', 'execute', { status: 'completed', notes: [{ type: 'info', body: 'You are listed.' }] });
        await redraw();
        expect(transport.calls('adhoc', 'execute')[0]![0]).toEqual({ acc: ACC, jid: 'people.another.im', node: 'list' });
        expect(q('.switch.listed')!.getAttribute('aria-checked')).toBe('true');
        el.remove();
    });

    it('offers no listing where the server has no people directory: no fields, the switch greyed with the reason, nothing sent (#44)', async () => {
        const { transport, q, el, redraw } = await mounted(null, ACC);
        await redraw();
        expect(transport.calls('search', 'services')).toHaveLength(1);
        transport.answer('search', 'services', []);
        await redraw();
        expect(q('#listing-phone')).toBeNull();
        expect(q('#listing-code')).toBeNull();
        const sw = q('.switch.listed') as HTMLButtonElement;
        expect(sw.disabled).toBe(true);
        expect(sw.getAttribute('aria-checked')).toBe('false');
        expect(el.shadowRoot!.textContent).toContain('another.im has no people directory.');
        sw.click();
        await redraw();
        expect(transport.calls('adhoc', 'execute')).toEqual([]);
        expect(q('.listing-error')).toBeNull();
        el.remove();
    });

    it("never shows the server's DNS words: a directory that cannot be reached says there is none (#44)", async () => {
        const { transport, q, el, redraw } = await mounted(null, ACC);
        await redraw();
        transport.answer('search', 'services', [{ jid: 'people.another.im', name: 'People', category: 'directory', type: 'user', features: ['jabber:iq:search'], identities: [] }]);
        await redraw();
        q('.switch.listed')!.click();
        await redraw();
        transport.answer('search', 'services', [{ jid: 'people.another.im', name: 'People', category: 'directory', type: 'user', features: ['jabber:iq:search'], identities: [] }]);
        await flush();
        transport.fail('adhoc', 'execute', 'DNS lookup failed: unknown POSIX error: enoname');
        await redraw();
        expect(q('.listing-error')!.textContent).toContain('This server has no people directory.');
        expect(el.shadowRoot!.textContent).not.toContain('enoname');
        expect(q('.switch.listed')!.getAttribute('aria-checked')).toBe('false');
        el.remove();
    });

    it('saves our name from the pencil, the stored credential untouched', async () => {
        const { transport, q, el } = await mounted(null, ACC);
        q('.fact.own-name .pencil')!.click();
        await el.updateComplete;
        const input = q('#nick') as HTMLInputElement;
        input.value = 'Ann';
        input.dispatchEvent(new Event('input'));
        transport.sent = [];
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        expect(transport.calls('nick', 'set')[0]?.[0]).toMatchObject({ acc: ACC, nick: 'Ann' });
        el.remove();
    });
});

describe('<aim-contact-info> about a room member', () => {
    const ROOM = 'tacky@conference.another.im';
    async function card(nick: string, occupantId = '') {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        await store.openChat(ROOM);
        const el = document.createElement('aim-contact-info') as AimContactInfo;
        el.store = store;
        el.acc = ACC;
        el.room = ROOM;
        el.nick = nick;
        el.occupantId = occupantId;
        document.body.appendChild(el);
        await new Promise((r) => setTimeout(r, 20));
        await el.updateComplete;
        const root = el.shadowRoot!;
        const done = async () => {
            await backend.stop();
            el.remove();
        };
        return { store, el, root, done };
    }

    it('shows what the occupant list knows, the real JID, and a private message; no Call, Encryption, switches or Block', async () => {
        const { store, root, done } = await card('mira');
        expect(root.querySelector('.head .name')!.textContent).toBe('mira');
        expect(root.querySelector('.chips .role')!.textContent).toBe('Participant');
        expect(root.querySelector('.chips .affiliation')!.textContent).toBe('Member');
        expect(root.querySelector('.status-line')!.textContent!.trim()).toBe('Away · At the pond');
        expect(root.querySelector('.real-jid .jid')!.textContent!.trim()).toBe('mira@example.org');
        expect(root.querySelector('.tile.call, .tile.encryption, .card.sharing, .card.last')).toBeNull();
        // No More: the real JID copies from its fact, and there is no private chat to mute yet.
        expect(root.querySelector('.tile.more, .tile.mute')).toBeNull();
        expect(root.querySelector('.real-jid .copy-address')).not.toBeNull();
        expect(root.querySelector('.head .rename')).toBeNull();
        expect((root.querySelector('aim-sheet') as HTMLElement & { heading: string }).heading).toBe('Room member');
        store.ui.open('contact-info', { acc: ACC, room: ROOM, nick: 'mira' });
        // Open chat: the private chat with them in that room.
        expect(root.querySelector('.tile.message')!.textContent!.trim()).toBe('Open chat');
        root.querySelector<HTMLButtonElement>('.tile.message')!.click();
        await new Promise((r) => setTimeout(r, 20));
        expect(store.state.openChat).toBe(`${ROOM}/mira`);
        expect(store.ui.state.sheets).toHaveLength(0);
        await done();
    });

    it('leaves out a real JID the room withholds, and the private message to oneself', async () => {
        const kalev = await card('Kalev');
        expect(kalev.root.querySelector('.real-jid')).toBeNull();
        expect(kalev.root.querySelector('.tile.message')).not.toBeNull();
        // The private chat with them is there to mute, from its tile.
        expect(kalev.root.querySelector('.tile.mute')).not.toBeNull();
        await kalev.done();
        const me = await card('ann');
        expect(me.root.querySelector('.chips .role')!.textContent).toBe('Moderator');
        expect(me.root.querySelector('.tile.message')).toBeNull();
        await me.done();
    });

    it('says someone who left is not in the room now, and still offers a private message', async () => {
        const { root, done } = await card('gone', 'occ-1');
        expect(root.querySelector('.head .name')!.textContent).toBe('gone');
        expect(root.querySelector('.status-line')!.textContent!.trim()).toBe('Not in the room now.');
        expect(root.querySelector('.occupant-id .value')!.textContent).toBe('occ-1');
        expect(root.querySelector('.tile.message')).not.toBeNull();
        await done();
    });
});

describe('the chat header', () => {
    it('opens contact info for a 1:1 chat and the room page for a room', async () => {
        const { store, el } = await mounted(entry({}));
        el.remove();
        const one = menuItems('chat-header', { acc: ACC, chat: entry({}) }, store);
        one.find((i) => i.label === 'Details')!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'contact-info', props: { acc: ACC, jid: 'reed@example.net' } });
        const room = menuItems('chat-header', { acc: ACC, chat: entry({ jid: 'r@x?join', groupchat: true }) }, store);
        room.find((i) => i.label === 'Room details')!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'muc-details', props: { acc: ACC, jid: 'r@x?join' } });
        expect(one.map((i) => i.label)).not.toContain('Invite…');
    });

    it("offers a room's Invite… right after Room details…, opening the invite picker on the bare room", async () => {
        const { store, el } = await mounted(entry({}));
        el.remove();
        const room = menuItems('chat-header', { acc: ACC, chat: entry({ jid: 'r@x?join', name: 'Rx', groupchat: true }) }, store);
        const labels = room.map((i) => i.label);
        expect(labels.indexOf('Invite…')).toBe(labels.indexOf('Room details') + 1);
        room.find((i) => i.label === 'Invite…')!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'muc-invite', props: { acc: ACC, jid: 'r@x', name: 'Rx' } });
    });

    it('offers Commands… for a contact whose online resource advertises commands, beside Details…', async () => {
        const { transport, store, el } = await mounted(entry({}));
        el.remove();
        const labels = () => menuItems('chat-header', { acc: ACC, chat: entry({}) }, store).map((i) => i.label);
        expect(labels()).not.toContain('Commands');
        transport.sent = [];
        peerPresence(store).track(ACC, 'reed@example.net');
        transport.answer('presence', 'get', { show: 'available', status: '' });
        transport.answer('presence', 'resources', {
            desk: { show: '', status: '', priority: 5, idle_since: 0, client_form: 'pc', client: { features: ['http://jabber.org/protocol/commands'] } },
        });
        await flush();
        const items = menuItems('chat-header', { acc: ACC, chat: entry({}) }, store);
        const cmd = items.find((i) => i.label === 'Commands')!;
        expect(items.indexOf(cmd)).toBe(items.findIndex((i) => i.label === 'Details') + 1);
        cmd.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'adhoc', props: { acc: ACC, jid: 'reed@example.net', name: 'Reed' } });
        // Contact info has it as a row of its own, not in a menu.
        expect(menuItems('contact-info', { acc: ACC, jid: 'reed@example.net', chat: entry({}), kind: 'contact', address: 'reed@example.net' }, store).map((i) => i.label)).toEqual(['Start secret chat', 'Mute…', 'Pin chat', 'Refresh avatar', 'Always download files', 'Share contact…', 'Chat appearance…']);
        const service = menuItems('chat-header', { acc: ACC, chat: entry({ jid: 'irc.example.net', name: '' }) }, store);
        service.find((i) => i.label === 'Commands')!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'adhoc', props: { acc: ACC, jid: 'irc.example.net', name: 'irc.example.net' } });
    });
});

// The user, 2026-11-07: "Only devices with modern encryption", a chat's OMEMO mode as one switch.
describe('<aim-contact-info> modern-only switch', () => {
    const ON = { jid: 'reed@example.net', enabled: true, explicit: false, peer_supports: 'yes', reason: 'default' };

    /** Contact info on Reed with the account connected, the chat's state and mode answered. */
    async function encrypted(state: Record<string, JsonValue> = ON, mode = 'auto') {
        const m = await mounted(entry({ subscription: 'both' }));
        m.transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await m.redraw();
        m.transport.answer('omemo', 'chat_state', state);
        await m.redraw();
        if (state.enabled) m.transport.answer('omemo', 'mode', mode);
        await m.redraw();
        return m;
    }

    it('is on the page while the chat is encrypted with OMEMO, off for auto, and sets modern then auto', async () => {
        const { transport, q, el, redraw } = await encrypted();
        const sw = q('.modern-only-card .switch.modern-only') as HTMLButtonElement;
        expect(sw).not.toBeNull();
        expect(q('.modern-only-card .title')!.textContent).toBe('Only devices with modern encryption');
        expect(q('.modern-only-card .sub')!.textContent).toBe(
            "Older apps of theirs won't be able to read your messages.",
        );
        expect(checked(sw)).toBe('false');
        expect(sw.disabled).toBe(false);
        sw.click();
        await redraw();
        expect(transport.calls('omemo', 'set_mode').at(-1)![0]).toEqual({ acc: ACC, jid: 'reed@example.net', mode: 'modern' });
        expect(checked(q('.switch.modern-only'))).toBe('true');
        transport.answer('omemo', 'set_mode', '');
        await redraw();
        q('.switch.modern-only')!.click();
        await redraw();
        expect(transport.calls('omemo', 'set_mode').at(-1)![0]).toEqual({ acc: ACC, jid: 'reed@example.net', mode: 'auto' });
        expect(checked(q('.switch.modern-only'))).toBe('false');
        el.remove();
    });

    it('reads a legacy mode set elsewhere as off, and never writes legacy', async () => {
        const { transport, q, el, redraw } = await encrypted(ON, 'legacy');
        expect(checked(q('.switch.modern-only'))).toBe('false');
        q('.switch.modern-only')!.click();
        await redraw();
        expect(transport.calls('omemo', 'set_mode').map(([a]) => a.mode)).toEqual(['modern']);
        el.remove();
    });

    it('is not there while the chat is not encrypted', async () => {
        const { q, el } = await encrypted({ jid: 'reed@example.net', enabled: false, explicit: true, peer_supports: 'yes', reason: 'off_by_user' });
        expect(q('.modern-only-card')).toBeNull();
        el.remove();
    });

    it('is greyed while the account is offline', async () => {
        const { transport, q, el, redraw } = await encrypted(ON, 'modern');
        expect(checked(q('.switch.modern-only'))).toBe('true');
        transport.event('conn', 'State', { acc: ACC, state: 'disconnected' });
        await redraw();
        const sw = q('.switch.modern-only') as HTMLButtonElement;
        expect(sw.disabled).toBe(true);
        expect(q('.modern-only-card .row.toggle')!.classList.contains('disabled')).toBe(true);
        el.remove();
    });

    it('says a refusal and puts the switch back', async () => {
        const { transport, store, q, el, redraw } = await encrypted();
        q('.switch.modern-only')!.click();
        await redraw();
        expect(checked(q('.switch.modern-only'))).toBe('true');
        transport.fail('omemo', 'set_mode', 'not connected');
        await redraw();
        expect(checked(q('.switch.modern-only'))).toBe('false');
        expect(store.ui.state.toast).toBe('Could not change the encryption: not connected');
        el.remove();
    });
});
