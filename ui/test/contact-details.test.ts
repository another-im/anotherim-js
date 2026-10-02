// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { menuItems } from '../src/views/menus.js';
import { peerPresence } from '../src/state/peer-presence.js';
import { deviceGlyph, sharingNote } from '../src/views/contact-details.js';
import '../src/views/contacts.js';
import { fakeBackend, flush } from './fake-transport.js';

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

/** A store holding one chat row, and the details sheet open on it. */
async function mounted(row: ChatEntry | null, jid = 'reed@example.net') {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const begun = store.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    for (const [, t] of transport.calls('setting', 'get')) transport.deliver(['result', t!, '']);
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
    const el = document.createElement('aim-contact-details');
    el.store = store;
    el.acc = ACC;
    el.jid = jid;
    document.body.appendChild(el);
    await el.updateComplete;
    const q = (sel: string) => el.shadowRoot!.querySelector<HTMLElement>(sel);
    return { transport, store, el, q };
}

const MATRIX_GATEWAY = {
    jid: 'matrix.another.im',
    name: 'Matrix',
    category: 'gateway',
    type: 'matrix',
    features: [],
    identities: [{ category: 'gateway', type: 'matrix', name: 'Matrix' }],
};

describe('sharingNote', () => {
    it('words each subscription as ContactDetailsPage.qml does', () => {
        expect(sharingNote('both')).toBe("You can each see the other's status.");
        expect(sharingNote('to')).toBe('You see their status. They cannot see yours.');
        expect(sharingNote('from')).toBe('They see your status. You cannot see theirs.');
        expect(sharingNote('none', 'subscribe')).toBe('Waiting for them to approve your request.');
        expect(sharingNote('none')).toBe("Neither of you can see the other's status.");
    });
});

describe('<aim-contact-details>', () => {
    it('shows the roster name and the sharing note, and no OMEMO details but the Encryption information row', async () => {
        const { transport, store, el, q } = await mounted(entry({ subscription: 'from' }));
        expect(q('.jid')!.textContent).toBe('reed@example.net');
        expect(q('.name')!.textContent).toBe('Reed');
        expect(q('.standing')!.textContent).toBe('In your contacts');
        expect(q('.sharing')!.textContent!.trim()).toBe('They see your status. You cannot see theirs.');
        expect(q('.request')!.textContent!.trim()).toBe('Ask to see their status');
        // The keys, ours and theirs, live in the Encryption information window now.
        expect(q('aim-trust-list')).toBeNull();
        expect(q('aim-fingerprint')).toBeNull();
        expect(q('.keys')).toBeNull();
        expect(transport.calls('omemo', 'own_fingerprint')).toEqual([]);
        expect(transport.calls('omemo', 'trust_list')).toEqual([]);
        // The row says the state once chat_state answers, with the padlock.
        const row = q('.encryption-info')!;
        expect(row.textContent).toContain('Encryption information');
        expect(q('.encryption-state')!.textContent).toBe('Checking…');
        expect(transport.calls('omemo', 'chat_state')[0]![0]).toEqual({ acc: ACC, jid: 'reed@example.net' });
        transport.answer('omemo', 'chat_state', {
            jid: 'reed@example.net',
            enabled: false,
            explicit: false,
            peer_supports: 'no',
            reason: 'peer_unsupported',
        });
        await flush();
        await el.updateComplete;
        expect(q('.encryption-state')!.textContent).toBe('Not encrypted');
        expect(row.classList.contains('off')).toBe(true);
        row.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'encryption-info', props: { acc: ACC, jid: 'reed@example.net' } });
        el.remove();
    });

    it('offers a contact request to someone never added, and sends roster add', async () => {
        const { transport, el, q } = await mounted(entry({ source: 'free', name: '', subscription: undefined }));
        expect(q('.standing')!.textContent).toBe('Not in your contacts');
        expect(q('.name')!.textContent).toBe('Not set');
        transport.sent = [];
        q('.request')!.click();
        expect(transport.sent).toEqual([['roster', 'add', { acc: ACC, jid: 'reed@example.net' }]]);
        el.remove();
    });

    it('offers no request while one is waiting, or once they share', async () => {
        const waiting = await mounted(entry({ subscription: 'none', ask: 'subscribe' }));
        expect(waiting.q('.request')).toBeNull();
        waiting.el.remove();
        const both = await mounted(entry({ subscription: 'both' }));
        expect(both.q('.request')).toBeNull();
        both.el.remove();
    });

    it('lists their online resources, and has no commands section (the header menu has Commands…)', async () => {
        const { transport, el, q } = await mounted(entry({ subscription: 'both' }));
        expect(transport.calls('presence', 'resources')).toEqual([[{ acc: ACC, jid: 'reed@example.net' }, expect.any(Number)]]);
        transport.answer('presence', 'resources', {
            phone: { show: '', status: '', priority: 0, idle_since: 0, client_form: 'phone', client: { features: ['urn:xmpp:jingle:1'] } },
            desk: { show: '', status: '', priority: 5, idle_since: 0, client_form: 'pc', client: { features: ['http://jabber.org/protocol/commands'] } },
        });
        await flush();
        await el.updateComplete;
        // Each online resource, with the glyph its client identity type earns:
        // a phone for phone/tablet, a globe for web, a desktop otherwise.
        const devices = [...el.shadowRoot!.querySelectorAll('.device')];
        expect(devices.map((d) => d.textContent?.trim())).toEqual(['phone', 'desk']);
        expect(deviceGlyph('phone')).toBe('smartphone');
        expect(deviceGlyph('tablet')).toBe('smartphone');
        expect(deviceGlyph('web')).toBe('globe');
        expect(deviceGlyph('pc')).toBe('desktop');
        expect(deviceGlyph('')).toBe('desktop');
        // Commands are offered, yet the page has no section for them.
        expect(q('.commands')).toBeNull();
        expect(q('.no-commands')).toBeNull();
        const headings = [...el.shadowRoot!.querySelectorAll('h3')].map((h) => h.textContent?.trim());
        expect(headings).not.toContain('Commands');
        expect(el.shadowRoot!.textContent).not.toContain('Commands…');
        el.remove();
    });

    it('offers no contact request to a Matrix peer, and says the gateway shares no status', async () => {
        const peer = 'alice%matrix.org@matrix.another.im';
        const { transport, el, q } = await mounted(entry({ jid: peer, name: '@alice:matrix.org', subscription: 'none' }), peer);
        // Before the gateway is known it looks like anyone else.
        expect(q('.request')).toBeTruthy();
        transport.event('search', 'Services', { acc: ACC, services: [MATRIX_GATEWAY] });
        await el.updateComplete;
        expect(q('.request')).toBeNull();
        expect(q('.network')!.textContent).toBe('Matrix via matrix.another.im');
        expect(q('.sharing')!.textContent).toContain('Matrix gateway');
        el.remove();
    });

    it('shows the vCard names out of the VcardCard under the JID once fetched, or says none was published', async () => {
        const { transport, el, q } = await mounted(entry({}));
        expect((q('aim-sheet') as HTMLElement & { heading: string }).heading).toBe('Contact info');
        expect(transport.calls('vcard', 'fetch')).toEqual([[{ acc: ACC, jid: 'reed@example.net' }, expect.any(Number)]]);
        expect(q('.vcard')).toBeNull();
        // The whole card, as `vcard fetch` answers since 1.0.0-beta2: email and tel are lists.
        transport.answer('vcard', 'fetch', {
            fn: 'Reed Moss',
            given: 'Reed',
            family: 'Moss',
            nickname: '',
            email: ['reed@example.net', 'moss@example.org'],
            tel: ['+372 555 0100'],
            org: 'Moss & Co',
            orgunit: '',
            title: '',
            role: '',
            url: '',
            bday: '',
            desc: '',
        });
        await flush();
        await el.updateComplete;
        expect(q('.vcard-fn')!.textContent).toBe('Reed Moss');
        expect(q('.vcard-given')!.textContent).toBe('Reed');
        expect(q('.vcard-family')!.textContent).toBe('Moss');
        expect(q('.vcard-nickname')).toBeNull();
        el.remove();
        const none = await mounted(entry({}));
        none.transport.answer('vcard', 'fetch', { fn: '', given: '', family: '', nickname: '', email: [], tel: [] });
        await flush();
        await none.el.updateComplete;
        expect(none.q('.vcard-none')!.textContent!.trim()).toBe('They have published no profile.');
        none.el.remove();
    });

    it('says "Encrypted with OMEMO" on the row for an encrypted chat, and follows <ChatState>', async () => {
        const { transport, el, q } = await mounted(entry({}));
        transport.answer('omemo', 'chat_state', { jid: 'reed@example.net', enabled: true, explicit: false, peer_supports: 'yes', reason: 'default' });
        await flush();
        await el.updateComplete;
        expect(q('.encryption-state')!.textContent).toBe('Encrypted with OMEMO');
        transport.event('omemo', 'ChatState', {
            acc: ACC,
            jid: 'reed@example.net',
            state: { jid: 'reed@example.net', enabled: false, explicit: true, peer_supports: 'yes', reason: 'off_by_user' },
        });
        await el.updateComplete;
        expect(q('.encryption-state')!.textContent).toBe('Not encrypted');
        el.remove();
    });
});

describe('the chat header', () => {
    it('opens the contact page for a 1:1 chat and the room page for a room', async () => {
        const { store, el } = await mounted(entry({}));
        el.remove();
        const one = menuItems('chat-header', { acc: ACC, chat: entry({}) }, store);
        expect(one.map((i) => i.label)).toContain('Details…');
        one.find((i) => i.label === 'Details…')!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'contact-details', props: { acc: ACC, jid: 'reed@example.net' } });
        const room = menuItems('chat-header', { acc: ACC, chat: entry({ jid: 'r@x?join', groupchat: true }) }, store);
        room.find((i) => i.label === 'Room details…')!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'muc-details', props: { acc: ACC, jid: 'r@x?join' } });
    });

    it('offers Commands… for a contact whose online resource advertises commands, and opens the command sheet on them', async () => {
        const { transport, store, el } = await mounted(entry({}));
        el.remove();
        const labels = () => menuItems('chat-header', { acc: ACC, chat: entry({}) }, store).map((i) => i.label);
        // Not tracked yet, then tracked with nothing online: no entry.
        expect(labels()).not.toContain('Commands…');
        transport.sent = [];
        peerPresence(store).track(ACC, 'reed@example.net');
        transport.answer('presence', 'get', { show: 'available', status: '' });
        transport.answer('presence', 'resources', {});
        await flush();
        expect(labels()).not.toContain('Commands…');
        // A resource that offers commands comes online.
        transport.sent = [];
        transport.event('presence', 'Changed', { acc: ACC, jid: 'reed@example.net', show: 'available', status: '' });
        transport.answer('presence', 'resources', {
            desk: { show: '', status: '', priority: 5, idle_since: 0, client_form: 'pc', client: { features: ['http://jabber.org/protocol/commands'] } },
        });
        await flush();
        const items = menuItems('chat-header', { acc: ACC, chat: entry({}) }, store);
        const cmd = items.find((i) => i.label === 'Commands…')!;
        expect(cmd.icon).toBe('terminal');
        // Next to Details…, not in a room's menu.
        expect(items.indexOf(cmd)).toBe(items.findIndex((i) => i.label === 'Details…') + 1);
        cmd.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'adhoc', props: { acc: ACC, jid: 'reed@example.net', name: 'Reed' } });
        const room = menuItems('chat-header', { acc: ACC, chat: entry({ jid: 'r@x?join', groupchat: true }) }, store);
        expect(room.map((i) => i.label)).not.toContain('Commands…');
        // A service is not tracked; its entry is always there.
        const service = menuItems('chat-header', { acc: ACC, chat: entry({ jid: 'irc.example.net', name: '' }) }, store);
        service.find((i) => i.label === 'Commands…')!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'adhoc', props: { acc: ACC, jid: 'irc.example.net', name: 'irc.example.net' } });
    });
});
