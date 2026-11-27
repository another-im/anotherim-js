// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import {
    deltaChat,
    isDeltaInvite,
    isMailContactJid,
    joinStepOf,
    mailAddressOf,
    mailShaped,
    pgpRowTrust,
} from '../src/state/deltachat.js';
import { gateways } from '../src/state/gateways.js';
import { MucRoom } from '../src/state/muc-room.js';
import { RoomConfig } from '../src/state/room-config.js';
import '../src/views/deltachat-card.js';
import '../src/views/deltachat-sheets.js';
import '../src/views/deltachat-bar.js';
import '../src/views/add-contact-sheet.js';
import '../src/views/room-sheet.js';
import { menuItems } from '../src/views/menus.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * Delta Chat in the app (round dg, lane APP) against a mocked library:
 * the controller's reading of `chatmail status` and SecureJoin's events,
 * the account page's card, the invite and join sheets, Add contact by mail
 * address, the Delta Chat group in New private group, and the menus.
 */

const ACC = 'ann@another.im';
const GW = 'delta.another.im';
const BOB = `bob\\40example.org@${GW}`;
const FPR = 'D3A8C2F1B07E6E44A1F0C9B2E5D7A3C1F8E2B4D6';
const INVITE = `https://i.delta.chat/#${FPR}&a=ann%40another.im&n=Ann&i=inv&s=auth`;

const STATUS = { built: true, enabled: true, gateway: GW, fpr: FPR, key_state: 'ready' };

async function world(status: Record<string, unknown> | null = STATUS) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const dc = deltaChat(store);
    dc.ensure(ACC);
    if (status) transport.answer('chatmail', 'status', status as never);
    else transport.fail('chatmail', 'status', 'no such module');
    await flush();
    return { transport, backend, store, dc };
}

afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

describe('the words and shapes', () => {
    it('tells an invite, a gateway contact, its address and a mail address', () => {
        expect(isDeltaInvite(INVITE)).toBe(true);
        expect(isDeltaInvite(`OPENPGP4FPR:${FPR}#a=x%40y.z&i=1&s=2`)).toBe(true);
        expect(isDeltaInvite('xmpp:ann@another.im')).toBe(false);
        expect(isMailContactJid(BOB)).toBe(true);
        expect(isMailContactJid(`abcDEF12345@${GW}`)).toBe(false);
        expect(mailAddressOf(BOB)).toBe('bob@example.org');
        expect(mailAddressOf(`abcDEF12345@${GW}`)).toBe('');
        expect(mailShaped('bob@example.org')).toBe(true);
        expect(mailShaped('bob@localhost')).toBe(false);
        expect(mailShaped('two words@x.org')).toBe(false);
        expect(joinStepOf('request')).toBe('verifying');
        expect(joinStepOf('done')).toBe('verified');
        expect(joinStepOf('failed')).toBe('failed');
    });
});

describe('a Delta Chat row’s trust', () => {
    it('is verified only on positive evidence', () => {
        // A row the library served without the flag is never verified by itself.
        expect(pgpRowTrust({ is_outgoing: false }, false)).toBe('unverified');
        expect(pgpRowTrust({ is_outgoing: false, untrusted_sender: false }, false)).toBe('verified');
        expect(pgpRowTrust({ is_outgoing: false, untrusted_sender: true }, true)).toBe('unverified');
        expect(pgpRowTrust({ is_outgoing: false }, true)).toBe('verified');
        expect(pgpRowTrust({ is_outgoing: true }, false)).toBe('unverified');
        expect(pgpRowTrust({ is_outgoing: true, untrusted_sender: false }, false)).toBe('unverified');
        expect(pgpRowTrust({ is_outgoing: true }, true)).toBe('verified');
    });
});

describe('the controller', () => {
    it('is available only with a gateway, built and enabled', async () => {
        expect((await world()).dc.available(ACC)).toBe(true);
        expect((await world({ ...STATUS, gateway: '' })).dc.available(ACC)).toBe(false);
        expect((await world({ ...STATUS, built: false })).dc.available(ACC)).toBe(false);
        expect((await world(null)).dc.available(ACC)).toBe(false);
    });

    // review13 APP-16: a listed gateway is nothing until chatmail status says this build speaks to it.
    it('offers nothing for a listed gateway until chatmail status answers, and nothing when the build has no OpenPGP', async () => {
        for (const built of [false, true]) {
            const { transport, backend } = await fakeBackend();
            const store = new Store(backend);
            store.state.activeAccount = ACC;
            const dc = deltaChat(store);
            gateways(store).apply(ACC, [
                { jid: GW, name: 'Delta Chat', category: 'gateway', type: 'smtp', features: ['jabber:iq:gateway', 'https://ns.another.im/mail/0'], identities: [{ category: 'gateway', type: 'smtp', name: 'Delta Chat' }] },
            ] as never);
            await flush();
            const labels = () => menuItems('compose', {}, store).map((i) => i.label);
            expect(dc.available(ACC)).toBe(false);
            expect(labels()).not.toContain('Join a Delta Chat invite…');
            transport.answer('chatmail', 'status', { ...STATUS, built } as never);
            await flush();
            expect(dc.available(ACC)).toBe(built);
            expect(labels().includes('Join a Delta Chat invite…')).toBe(built);
        }
    });

    it('knows the gateway’s contacts and rooms', async () => {
        const { dc } = await world();
        expect(dc.isGatewayJid(ACC, BOB)).toBe(true);
        expect(dc.isGroup(ACC, BOB)).toBe(false);
        expect(dc.isGroup(ACC, `abcDEF12345@${GW}`)).toBe(true);
        expect(dc.isGatewayJid(ACC, 'bob@another.im')).toBe(false);
        // The gateway itself is neither a contact nor a group.
        expect(dc.isGatewayJid(ACC, GW)).toBe(false);
        expect(dc.isGroup(ACC, GW)).toBe(false);
    });

    // review13 APP-15: a mail that went in the clear to a contact who prefers encryption is said, not silent.
    it('says a send that went unencrypted for want of the contact’s key', async () => {
        const { transport, store } = await world();
        transport.event('chatmail', 'NoKey', { acc: ACC, jid: BOB });
        expect(store.ui.state.toast).toBe("Sent unencrypted: bob@example.org's key is not known yet");
    });

    it('follows SecureJoin to verified, with the group’s room too', async () => {
        const { transport, dc } = await world();
        transport.event('chatmail', 'SecureJoin', { acc: ACC, jid: BOB, group: 'abcDEF12345', role: 'joiner', step: 'auth-required' });
        expect(dc.joinStep(ACC, BOB)).toBe('verifying');
        expect(dc.joinStep(ACC, `abcDEF12345@${GW}`)).toBe('verifying');
        // `done` alone words the line; only <Verified> (or chatmail contact) verifies the contact.
        transport.event('chatmail', 'SecureJoin', { acc: ACC, jid: BOB, group: '', role: 'joiner', step: 'done' });
        expect(dc.joinStep(ACC, BOB)).toBe('verified');
        expect(dc.knownVerified(ACC, BOB)).toBe(false);
        transport.event('chatmail', 'Verified', { acc: ACC, jid: BOB, fpr: FPR });
        expect(dc.joinStep(ACC, BOB)).toBe('verified');
        expect(dc.verified(ACC, BOB)).toBe(true);
        transport.event('chatmail', 'SecureJoin', { acc: ACC, jid: BOB, group: '', role: 'joiner', step: 'failed' });
        expect(dc.joinStep(ACC, BOB)).toBe('failed');
        dc.clearJoin(ACC, BOB);
        expect(dc.joinStep(ACC, BOB)).toBeUndefined();
    });

    it('makes the key before an invite when the account has none', async () => {
        const { transport, dc } = await world({ ...STATUS, fpr: '', key_state: 'none' });
        const got = dc.invite(ACC);
        await flush();
        expect(transport.calls('chatmail', 'invite')).toEqual([]);
        transport.answer('ox', 'ensure', FPR);
        await flush();
        transport.answer('chatmail', 'status', STATUS as never);
        await flush();
        transport.answer('chatmail', 'invite', { code: `OPENPGP4FPR:${FPR}#x`, link: INVITE, fpr: FPR, expires: 1 });
        expect((await got).link).toBe(INVITE);
    });

    it('refuses to invite while the key is on another device', async () => {
        const { dc } = await world({ ...STATUS, key_state: 'elsewhere' });
        await expect(dc.invite(ACC)).rejects.toThrow(/another device/);
    });
});

describe('the account page’s card', () => {
    async function card(status: Record<string, unknown> = STATUS) {
        const w = await world(status);
        const el = document.createElement('aim-deltachat-card');
        el.store = w.store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        return { ...w, el, root: el.shadowRoot! };
    }

    it('is hidden without a gateway', async () => {
        const { el, root } = await card({ ...STATUS, gateway: '' });
        expect(el.hidden).toBe(true);
        expect(root.querySelector('.card')).toBeNull();
    });

    it('shows the address, the key and the gateway’s settings, and sets one', async () => {
        const { transport, el, root } = await card();
        transport.answer('chatmail', 'prefs', { classic: 'contacts', strangers: true, mdn: false });
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.dc-address .value')!.textContent).toBe(ACC);
        expect(root.querySelector('.dc-key .value')!.textContent).toBe('D3A8C2F1 B07E6E44 A1F0C9B2 E5D7A3C1 F8E2B4D6');
        expect(root.querySelector('.dc-make-key')).toBeNull();
        expect(root.querySelector('.dc-mdn')!.getAttribute('aria-checked')).toBe('false');
        root.querySelector<HTMLButtonElement>('[data-group="dc-classic"] [data-value="all"]')!.click();
        await el.updateComplete;
        expect(transport.calls('chatmail', 'prefs').at(-1)![0]).toEqual({ acc: ACC, classic: 'all' });
        expect(root.querySelector('[data-group="dc-classic"] [data-value="all"]')!.getAttribute('aria-checked')).toBe('true');
    });

    it('offers Make key and Restore while there is no key, and makes one', async () => {
        const { transport, el, root } = await card({ ...STATUS, fpr: '', key_state: 'none' });
        expect(root.querySelector('.dc-backup')).toBeNull();
        expect(root.querySelector('.dc-restore')).not.toBeNull();
        root.querySelector<HTMLButtonElement>('.dc-make-key')!.click();
        await el.updateComplete;
        expect(transport.calls('ox', 'ensure')).toHaveLength(1);
        expect(root.querySelector('.dc-make-key .title')!.textContent).toBe('Making a key…');
    });

    it('opens the invite and the join sheets', async () => {
        const { store, root } = await card();
        root.querySelector<HTMLButtonElement>('.dc-invite')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'deltachat-invite', props: { acc: ACC } });
        root.querySelector<HTMLButtonElement>('.dc-join')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'deltachat-join', props: { acc: ACC } });
    });
});

describe('the invite sheet', () => {
    it('draws the code and copies the link', async () => {
        const { transport, store } = await world();
        const el = document.createElement('aim-deltachat-invite');
        el.store = store;
        el.acc = ACC;
        el.room = `abcDEF12345@${GW}`;
        document.body.appendChild(el);
        await flush();
        expect(transport.calls('chatmail', 'invite').at(-1)![0]).toEqual({ acc: ACC, room: `abcDEF12345@${GW}` });
        transport.answer('chatmail', 'invite', { code: `OPENPGP4FPR:${FPR}#x`, link: INVITE, fpr: FPR, expires: 1 });
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('aim-qr-code')!.value).toBe(INVITE);
        const copy = vi.spyOn(store.ui, 'copy').mockResolvedValue();
        root.querySelector<HTMLButtonElement>('.copy')!.click();
        expect(copy).toHaveBeenCalledWith(INVITE, 'Link copied');
    });
});

describe('the join sheet', () => {
    async function sheet() {
        const w = await world();
        const el = document.createElement('aim-deltachat-join');
        el.store = w.store;
        el.acc = ACC;
        const done = vi.fn();
        el.done = done;
        document.body.appendChild(el);
        await el.updateComplete;
        return { ...w, el, done, root: el.shadowRoot! };
    }

    it('says so for what is no invite, asking nothing', async () => {
        const { transport, el, root } = await sheet();
        expect(await el.use('xmpp:bob@example.org')).toBe(false);
        await el.updateComplete;
        expect(root.querySelector('.error')!.textContent).toBe('That is not a Delta Chat invite.');
        expect(transport.calls('chatmail', 'join')).toEqual([]);
    });

    it('joins with a pasted link, opens the chat and its line says Verifying…', async () => {
        const { transport, store, el, done, root } = await sheet();
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        const input = root.querySelector<HTMLInputElement>('#dc-join-paste')!;
        input.value = INVITE;
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await flush();
        expect(transport.calls('chatmail', 'join').at(-1)![0]).toEqual({ acc: ACC, code: INVITE });
        transport.answer('chatmail', 'join', BOB);
        await flush();
        expect(open).toHaveBeenCalledWith(BOB, ACC);
        expect(done).toHaveBeenCalled();

        const bar = document.createElement('aim-securejoin-bar');
        bar.store = store;
        bar.acc = ACC;
        bar.jid = BOB;
        document.body.appendChild(bar);
        await bar.updateComplete;
        expect(bar.shadowRoot!.querySelector('.what')!.textContent).toBe('Verifying…');
        // Closable even while it waits: a refused or expired step sends no `failed`.
        expect(bar.shadowRoot!.querySelector('.close')).not.toBeNull();
        transport.event('chatmail', 'SecureJoin', { acc: ACC, jid: BOB, group: '', role: 'joiner', step: 'done' });
        await bar.updateComplete;
        expect(bar.shadowRoot!.querySelector('.what')!.textContent).toBe('Verified');
        bar.shadowRoot!.querySelector<HTMLButtonElement>('.close')!.click();
        await bar.updateComplete;
        expect(bar.shadowRoot!.querySelector('.bar')).toBeNull();
    });

    it('shows the library’s refusal', async () => {
        const { transport, el, root } = await sheet();
        const tried = el.use(INVITE);
        await flush();
        transport.fail('chatmail', 'join', 'not a Delta Chat invite: an invite needs i');
        expect(await tried).toBe(false);
        await el.updateComplete;
        expect(root.querySelector('.error')!.textContent).toBe('not a Delta Chat invite: an invite needs i');
    });

    it('opens no camera for a refusal that comes after the sheet closed', async () => {
        (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector = class {
            detect = async () => [];
        };
        const getUserMedia = vi.fn(async () => Object.assign(new MediaStream(), { getTracks: () => [{ stop() {} }] }));
        Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true });
        try {
            const { transport, el } = await sheet();
            await flush();
            expect(getUserMedia).toHaveBeenCalledTimes(1);
            const tried = el.use(INVITE);
            await flush();
            el.remove();
            transport.fail('chatmail', 'join', 'expired');
            expect(await tried).toBe(false);
            await flush();
            expect(getUserMedia).toHaveBeenCalledTimes(1);
        } finally {
            delete (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector;
            delete (navigator as { mediaDevices?: unknown }).mediaDevices;
        }
    });
});

describe('the key sheet', () => {
    it('makes a backup code only on the press, and shows it once', async () => {
        const { transport, store } = await world();
        const el = document.createElement('aim-deltachat-key');
        el.store = store;
        el.acc = ACC;
        el.mode = 'backup';
        document.body.appendChild(el);
        await flush();
        // Nothing is made until the press: a new code replaces the one written down before.
        expect(transport.calls('ox', 'backup')).toEqual([]);
        expect(el.shadowRoot!.querySelector('.copy')).toBeNull();
        el.shadowRoot!.querySelector<HTMLButtonElement>('.make-code')!.click();
        await flush();
        transport.answer('ox', 'backup', { code: 'ABCD-EFGH-IJKL-MNOP-QRST-UVWX', fpr: FPR });
        await flush();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.code')!.textContent).toBe('ABCD-EFGH-IJKL-MNOP-QRST-UVWX');
    });

    it('restores with a code', async () => {
        const { transport, store } = await world({ ...STATUS, key_state: 'elsewhere', fpr: '' });
        const el = document.createElement('aim-deltachat-key');
        el.store = store;
        el.acc = ACC;
        el.mode = 'restore';
        const done = vi.fn();
        el.done = done;
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        const input = root.querySelector<HTMLInputElement>('#dc-key-code')!;
        input.value = 'abcd efgh ijkl mnop qrst uvwx';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await flush();
        expect(transport.calls('ox', 'restore').at(-1)![0]).toEqual({ acc: ACC, code: 'abcd efgh ijkl mnop qrst uvwx' });
        transport.answer('ox', 'restore', FPR);
        await flush();
        transport.answer('chatmail', 'status', STATUS as never);
        await flush();
        expect(done).toHaveBeenCalled();
    });
});

describe('Add contact', () => {
    it('offers a mail address’s Delta Chat contact, looked up at the gateway', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-add-contact-sheet');
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        transport.answer('search', 'services', [
            {
                jid: GW,
                name: 'Delta Chat',
                category: 'gateway',
                type: 'smtp',
                features: ['jabber:iq:gateway', 'https://ns.another.im/mail/0'],
                identities: [{ category: 'gateway', type: 'smtp', name: 'Delta Chat' }],
            },
        ] as never);
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('.reach')!.textContent).toContain('Delta Chat address');
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const input = root.querySelector<HTMLInputElement>('#add-text')!;
        input.value = 'bob@example.org';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect([...root.querySelectorAll<HTMLElement>('.hit')].map((h) => h.dataset.kind)).toEqual(['xmpp', 'deltachat']);
        await vi.advanceTimersByTimeAsync(1000);
        expect(transport.calls('gateway', 'translate').at(-1)![0]).toEqual({ acc: ACC, jid: GW, address: 'bob@example.org' });
        transport.answer('gateway', 'translate', BOB);
        await vi.advanceTimersByTimeAsync(0);
        await el.updateComplete;
        expect(root.querySelector<HTMLElement>('.hit[data-kind="deltachat"]')!.dataset.jid).toBe(BOB);
        vi.useRealTimers();

        // An address of the account's own domain is its XMPP address alone.
        input.value = 'carol@another.im';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect([...root.querySelectorAll<HTMLElement>('.hit')].map((h) => h.dataset.kind)).toEqual(['xmpp']);
    });
});

describe('New room, a Delta Chat group', () => {
    it('makes a Delta Chat group when asked, of the gateway’s contacts and the server’s people', async () => {
        const { transport, store } = await world();
        const el = document.createElement('aim-room-sheet');
        el.store = store;
        el.acc = ACC;
        el.mode = 'create';
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        root.querySelector<HTMLButtonElement>('.advanced')!.click();
        await el.updateComplete;
        const box = root.querySelector<HTMLInputElement>('.delta-group')!;
        box.checked = true;
        box.dispatchEvent(new Event('change'));
        const name = root.querySelector<HTMLInputElement>('#create-room-name')!;
        name.value = 'Tea';
        name.dispatchEvent(new Event('input'));
        (el as unknown as { members: string[] }).members = [BOB, 'dave@elsewhere.org'];
        await el.updateComplete;
        expect(root.querySelector('.delta-members')).not.toBeNull();
        expect(root.querySelector<HTMLButtonElement>('.create')!.disabled).toBe(true);
        (el as unknown as { members: string[] }).members = [BOB, 'carol@another.im'];
        await el.updateComplete;
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await flush();
        expect(transport.calls('chatmail', 'create_group').at(-1)![0]).toEqual({ acc: ACC, name: 'Tea', members: [BOB, 'carol@another.im'] });
        transport.answer('chatmail', 'create_group', `abcDEF12345@${GW}`);
        await flush();
        expect(open).toHaveBeenCalled();
    });

    it('has no Delta Chat choice without a gateway', async () => {
        const { store } = await world({ ...STATUS, gateway: '' });
        const el = document.createElement('aim-room-sheet');
        el.store = store;
        el.acc = ACC;
        el.mode = 'create';
        document.body.appendChild(el);
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('.advanced')!.click();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.delta-group')).toBeNull();
    });
});

describe('the menus', () => {
    it('invite on a gateway contact and room, join in the pencil’s', async () => {
        const { store } = await world();
        store.state.activeAccount = ACC;
        const contact = { jid: BOB, name: 'Bob' } as never;
        const room = { jid: `abcDEF12345@${GW}`, name: 'Tea', groupchat: true } as never;
        const plain = { jid: 'carol@another.im', name: 'Carol' } as never;
        const labels = (items: Array<{ label: string }>) => items.map((i) => i.label);
        expect(labels(menuItems('chat-header', { acc: ACC, chat: contact }, store))).toContain('Invite to Delta Chat');
        expect(labels(menuItems('chat-header', { acc: ACC, chat: room }, store))).toContain('Invite to Delta Chat');
        expect(labels(menuItems('chat-header', { acc: ACC, chat: plain }, store))).not.toContain('Invite to Delta Chat');
        expect(labels(menuItems('compose', {}, store))).toContain('Join a Delta Chat invite…');
    });
});

describe('a Delta Chat row’s lock', () => {
    it('is the shield, verified or not by the chat view’s reading', async () => {
        await import('../src/views/message-row.js');
        const el = document.createElement('aim-message-row');
        el.message = {
            timestamp: 1,
            is_outgoing: false,
            edited: false,
            edited_ts: 0,
            retracted: false,
            reply_to_ts: 0,
            reactions: {},
            content: { type: 'text', body: 'hi' },
            encryption: 'openpgp',
        } as never;
        el.senderTrust = 'unverified';
        document.body.appendChild(el);
        await el.updateComplete;
        const mark = () => el.shadowRoot!.querySelector<HTMLElement>('.meta .omemo.pgp')!;
        expect(mark().dataset.pgpTrust).toBe('unverified');
        expect(mark().getAttribute('aria-label')).toBe('Encrypted, not verified (OpenPGP)');
        el.senderTrust = 'verified';
        await el.updateComplete;
        expect(mark().dataset.pgpTrust).toBe('verified');
        expect(mark().querySelector('svg.shield')!.getAttribute('data-trust')).toBe('verified');
    });
});

describe('a Delta Chat group’s members, name and picture', () => {
    const ROOM = `abcDEF12345@${GW}`;

    it('adds and removes members by the library’s mail, never the room’s invite or kick', async () => {
        const { transport, store } = await world();
        const room = new MucRoom(store, ACC, ROOM);
        room.invite(BOB);
        await flush();
        expect(transport.calls('chatmail', 'add_member').at(-1)![0]).toEqual({ acc: ACC, room: ROOM, jid: BOB });
        expect(transport.calls('muc', 'direct_invite')).toEqual([]);
        const all = room.inviteAll(['carol@another.im']);
        await flush();
        transport.answer('chatmail', 'add_member', '');
        expect((await all).sent).toEqual(['carol@another.im']);
        room.setAffiliation(BOB, 'outcast');
        await flush();
        expect(transport.calls('chatmail', 'remove_member').at(-1)![0]).toEqual({ acc: ACC, room: ROOM, jid: BOB });
        expect(transport.calls('muc', 'affiliation')).toEqual([]);
    });

    it('renames through chatmail rename_group, the gateway’s fixed name made editable', async () => {
        const { transport, store, dc } = await world();
        const cfg = new RoomConfig(store.backend, ACC, ROOM, (name) => dc.renameGroup(ACC, ROOM, name));
        cfg.load();
        await flush();
        transport.answer('muc', 'get_config', {
            type: 'form',
            fields: [
                { var: 'FORM_TYPE', type: 'hidden', value: ['http://jabber.org/protocol/muc#roomconfig'] },
                { var: 'muc#roomconfig_roomname', type: 'fixed', label: 'Name', value: ['Tea'] },
            ],
        } as never);
        await flush();
        expect(cfg.state.form!.fields.find((f) => f.var === 'muc#roomconfig_roomname')!.type).toBe('text-single');
        const saved = cfg.save({ 'muc#roomconfig_roomname': ['Tea time'] });
        await flush();
        expect(transport.calls('chatmail', 'rename_group').at(-1)![0]).toEqual({ acc: ACC, room: ROOM, name: 'Tea time' });
        transport.answer('chatmail', 'rename_group', '');
        expect(await saved).toBe(true);
        expect(transport.calls('muc', 'set_config')).toEqual([]);
    });

    it('refuses a picture over 64 KiB before asking the library', async () => {
        const { transport, dc } = await world();
        await expect(dc.setGroupAvatar(ACC, ROOM, new Uint8Array(65_537))).rejects.toThrow();
        expect(transport.calls('chatmail', 'set_group_avatar')).toEqual([]);
    });
});

// review13 APP-2 / r13 FIXAPP-3: the contact card and Encryption information say a Delta Chat
// contact's OpenPGP state, never the gateway's "not end-to-end encrypted"; OMEMO stays off for it.
describe('a Delta Chat contact’s card and Encryption information', () => {
    async function listed() {
        const w = await world();
        gateways(w.store).apply(ACC, [
            { jid: GW, name: 'Delta Chat', category: 'gateway', type: 'smtp', features: ['jabber:iq:gateway', 'https://ns.another.im/mail/0'], identities: [{ category: 'gateway', type: 'smtp', name: 'Delta Chat' }] },
        ] as never);
        await flush();
        return w;
    }

    async function shown(tag: 'aim-contact-info' | 'aim-encryption-info', store: Store) {
        await import('../src/views/contact-info.js');
        await import('../src/views/encryption-info.js');
        const el = document.createElement(tag) as HTMLElement & { store: Store; acc: string; jid: string; updateComplete: Promise<unknown> };
        el.store = store;
        el.acc = ACC;
        el.jid = BOB;
        document.body.appendChild(el);
        await el.updateComplete;
        return el;
    }

    const redraw = async (el: { updateComplete: Promise<unknown> }) => {
        await flush();
        await el.updateComplete;
    };

    // A gateway contact's JID is XEP-0106-escaped: shown unescaped, kept whole for the protocol and the copy.
    it('names the contact by the unescaped address, copying the real JID', async () => {
        const { store } = await listed();
        const copy = vi.spyOn(store.ui, 'copy').mockImplementation(() => Promise.resolve() as never);
        const card = await shown('aim-contact-info', store);
        await redraw(card);
        const root = card.shadowRoot!;
        expect(root.querySelector('.name')!.textContent!.trim()).toBe('bob@example.org');
        const address = root.querySelector<HTMLButtonElement>('.copyable.jid')!;
        expect(address.textContent).toBe(`bob@example.org@${GW}`);
        expect(root.textContent).not.toContain('\\40');
        address.click();
        expect(copy).toHaveBeenCalledWith(BOB, expect.any(String));
    });

    it('says no key yet, then the key known, then verified', async () => {
        const { transport, store } = await listed();
        // OMEMO stays off for the gateway's chat, as before.
        const { encryptionGateway } = await import('../src/state/gateway-chat.js');
        expect(encryptionGateway(store, ACC, BOB)).not.toBeNull();

        const card = await shown('aim-contact-info', store);
        const tile = () => card.shadowRoot!.querySelector<HTMLElement>('.tile.encryption')!;
        transport.answer('chatmail', 'contact', { fpr: '', verified: false } as never);
        await redraw(card);
        expect(tile().classList.contains('openpgp')).toBe(true);
        expect(tile().classList.contains('gateway')).toBe(false);
        expect(tile().textContent).toContain('No key yet (OpenPGP)');
        expect(tile().title).toBe('Encrypted once their key is known.');
        expect(card.shadowRoot!.textContent).not.toContain('Not encrypted');

        const info = await shown('aim-encryption-info', store);
        const status = () => info.shadowRoot!.querySelector<HTMLElement>('.card.status')!;
        expect(status().dataset.pgpTrust).toBe('none');
        expect(status().querySelector('.title')!.textContent).toBe('No key yet (OpenPGP)');
        expect(info.shadowRoot!.textContent).not.toMatch(/not end-to-end encrypted/i);
        expect(info.shadowRoot!.querySelector('aim-trust-list')).toBeNull();
        expect(info.shadowRoot!.querySelector('.openpgp-key')).toBeNull();
    });

    it('takes the fingerprint <Verified> names, for a contact asked about before', async () => {
        const { transport, store } = await listed();
        const info = await shown('aim-encryption-info', store);
        transport.answer('chatmail', 'contact', { fpr: '', verified: false } as never);
        await redraw(info);
        expect(info.shadowRoot!.querySelector('.openpgp-key')).toBeNull();
        transport.event('chatmail', 'Verified', { acc: ACC, jid: BOB, fpr: FPR });
        await redraw(info);
        expect(info.shadowRoot!.querySelector<HTMLElement>('.card.status')!.dataset.pgpTrust).toBe('verified');
        expect(info.shadowRoot!.querySelector('.openpgp-key aim-fingerprint')).not.toBeNull();
    });

    it('draws the key and the verified shield from chatmail contact', async () => {
        const { transport, store } = await listed();
        const info = await shown('aim-encryption-info', store);
        transport.answer('chatmail', 'contact', { fpr: FPR, verified: false } as never);
        await redraw(info);
        const status = () => info.shadowRoot!.querySelector<HTMLElement>('.card.status')!;
        expect(status().dataset.pgpTrust).toBe('key');
        expect(status().querySelector('.title')!.textContent).toBe('Encrypted, not verified (OpenPGP)');
        expect(info.shadowRoot!.querySelector('.openpgp-key aim-fingerprint')).not.toBeNull();

        // SecureJoin verified them meanwhile.
        transport.event('chatmail', 'Verified', { acc: ACC, jid: BOB });
        await redraw(info);
        expect(status().dataset.pgpTrust).toBe('verified');
        expect(status().querySelector('svg.shield')!.getAttribute('data-trust')).toBe('verified');

        const card = await shown('aim-contact-info', store);
        await redraw(card);
        const tile = card.shadowRoot!.querySelector<HTMLElement>('.tile.encryption')!;
        expect(tile.classList.contains('verified')).toBe(true);
        expect(tile.textContent).toContain('Verified (OpenPGP)');
    });
});
