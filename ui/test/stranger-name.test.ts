// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { REGISTERED, gatewayChats } from '../src/state/gateway-chat.js';
import { gateways } from '../src/state/gateways.js';
import { addressHint, addressText, chatTitle, hinted, matrixUserId, plainName, strangerAddress, strangerHint, unvouchedName, withAddress } from '../src/state/stranger-name.js';
import { Notifications, type Alert, type Notifier } from '../src/state/notifications.js';
import { keepNoticeContext, noticeContext } from '../src/state/notice-context.js';
import { gateText } from '../src/state/presence-gate.js';
import { shortcutRows } from '../src/state/shell-shortcuts.js';
import { render } from 'lit';
import { addressTag, fitAddress, splitAddress } from '../src/views/address-tag.js';
import '../src/views/chat-list.js';
import type { AimChatList } from '../src/views/chat-list.js';
import '../src/views/chat-view.js';
import type { AimChatView } from '../src/views/chat-view.js';
import '../src/views/contact-info.js';
import type { AimContactInfo } from '../src/views/contact-info.js';
import '../src/views/message-hits.js';
import type { AimMessageHits } from '../src/views/message-hits.js';
import { chatRow, seededStore } from './seeded-store.js';
import { fakeBackend, flush } from './fake-transport.js';
import { WAIT } from './timing.js';

/*
 * A stranger's self-chosen name never stands alone (state/stranger-name.ts;
 * the user, 2026-10-26: "yes, show the address beside a stranger's name"):
 * a carried nick, or a published one of someone outside the roster, comes
 * with the address; the roster's own names, and a contact's published
 * nick, stand alone as before.
 */

const ACC = 'ann@another.im';
const MOM = 'mom@another.im';
const EVIL = 'mallory@evil.example';
const TG = '100200399@telegram.example.org';
const MX = 'mallory%matrix.org@matrix.another.im';

const GATEWAYS = [
    { jid: 'telegram.example.org', name: 'Telegram', category: 'gateway', type: 'telegram', features: [], identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }] },
    { jid: 'matrix.another.im', name: '', category: 'gateway', type: 'matrix', features: [], identities: [{ category: 'gateway', type: 'matrix', name: '' }] },
];

const mom = chatRow({ jid: MOM, name: 'Mom', name_source: 'roster', source: 'roster', subscription: 'both' });
const impostor = chatRow({ jid: EVIL, name: 'Mom', name_source: 'carried', source: 'free' });
const published = chatRow({ jid: EVIL, name: 'Mom', name_source: 'pep', source: 'free' });
const contactNick = chatRow({ jid: 'kati@another.im', name: 'Kati', name_source: 'pep', source: 'roster', subscription: 'both' });

afterEach(() => {
    document.body.innerHTML = '';
});

describe('whose names need the address', () => {
    it('a carried nick, and a published one of someone not in the roster; never the roster name, a contact nick, a room or a PM', () => {
        expect(unvouchedName(impostor)).toBe(true);
        expect(unvouchedName(published)).toBe(true);
        expect(unvouchedName(mom)).toBe(false);
        expect(unvouchedName(contactNick)).toBe(false);
        // A carried nick on a roster item the user left unnamed: still nobody vouched for the name.
        expect(unvouchedName({ ...impostor, source: 'roster' })).toBe(true);
        expect(unvouchedName({ ...impostor, groupchat: true })).toBe(false);
        expect(unvouchedName({ ...impostor, pm: true })).toBe(false);
        expect(unvouchedName({ ...impostor, name: '' })).toBe(false);
        // An older backend says nothing: as before, the name alone.
        expect(unvouchedName({ ...impostor, name_source: undefined })).toBe(false);
    });

    it("gives the bare address, a gateway network's mark (no words), the Matrix ID for a Matrix user", () => {
        expect(addressHint('Mallory@Evil.example/phone', null)).toEqual({ address: EVIL, network: null, label: '' });
        expect(addressHint(TG, { jid: 'telegram.example.org', kind: 'telegram', name: 'Telegram' })).toEqual({ address: '', network: 'telegram', label: 'Telegram' });
        expect(addressHint(MX, { jid: 'matrix.another.im', kind: 'matrix', name: '' })).toEqual({ address: '@mallory:matrix.org', network: null, label: '' });
        // Any other gateway's user: its mark too, titled by the gateway's name.
        expect(addressHint('x@irc.another.im', { jid: 'irc.another.im', kind: 'irc', name: 'IRC' })).toEqual({ address: '', network: 'irc', label: 'IRC' });
        expect(addressHint('x@gw.another.im', { jid: 'gw.another.im', kind: 'xyz', name: 'Bridge' })).toEqual({ address: '', network: 'bridge', label: 'Bridge' });
        // A gateway of no type yet (known by its roster item alone): no mark until it says, the bridge's least of all.
        const guessed = addressHint(TG, { jid: 'telegram.example.org', kind: '', name: 'Telegram' });
        expect(guessed).toEqual({ address: '', network: null, label: 'Telegram' });
        expect(hinted(guessed)).toBe(false);
        // In plain text the mark is the network's name.
        expect(addressText(TG, { jid: 'telegram.example.org', kind: 'telegram', name: 'Telegram' })).toBe('Telegram');
        expect(addressText(MX, { jid: 'matrix.another.im', kind: 'matrix', name: '' })).toBe('@mallory:matrix.org');
        expect(matrixUserId('plain@matrix.another.im')).toBe('');
    });

    it('puts it in brackets after the name for plain text, and leaves a vouched name alone', async () => {
        const { store } = await seededStore({ [ACC]: [] });
        expect(withAddress('Mom', EVIL)).toBe(`Mom (${EVIL})`);
        expect(withAddress('Mom', '')).toBe('Mom');
        // No name known: the address is the name, and is not repeated.
        expect(withAddress(EVIL, EVIL)).toBe(EVIL);
        expect(withAddress(EVIL.toUpperCase(), EVIL)).toBe(EVIL.toUpperCase());
        expect(plainName(store, ACC, { ...impostor, name: '' })).toBe(EVIL);
        expect(plainName(store, ACC, { ...impostor, name: EVIL })).toBe(EVIL);
        expect(plainName(store, ACC, impostor)).toBe(`Mom (${EVIL})`);
        expect(plainName(store, ACC, mom)).toBe('Mom');
        // One of the roster with no name is called as the chat list calls them.
        expect(plainName(store, ACC, { ...mom, name: '', name_source: '' } as never)).toBe(mom.jid.split('@')[0]);
        expect(chatTitle(store, ACC, { ...mom, name: '', name_source: '' } as never)).toBe(mom.jid.split('@')[0]);
        // A name that is the address already says it once.
        expect(strangerAddress(store, ACC, { ...impostor, name: EVIL })).toBe('');
    });

    it("marks a Telegram stranger with the network, no words, once the gateway is known; plain text names it", async () => {
        const { store } = await seededStore({ [ACC]: [] });
        gateways(store).apply(ACC, GATEWAYS);
        const tg = chatRow({ jid: TG, name: 'Mari Kask', name_source: 'carried', source: 'free' });
        expect(strangerHint(store, ACC, tg)).toEqual({ address: '', network: 'telegram', label: 'Telegram' });
        expect(strangerAddress(store, ACC, tg)).toBe('Telegram');
        expect(plainName(store, ACC, tg)).toBe('Mari Kask (Telegram)');
    });

    it("keeps the address of someone at a domain that only calls itself a gateway; linked to it, the network's mark", async () => {
        const { store, transport } = await seededStore({ [ACC]: [] });
        const eve = chatRow({ jid: EVIL, name: 'Mari Kask', name_source: 'carried', source: 'free' });
        expect(strangerAddress(store, ACC, eve)).toBe(EVIL);
        transport.answer('disco', 'info', { identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }] });
        await flush();
        expect(gatewayChats(store).gatewayFor(ACC, EVIL)).toBeNull();
        expect(strangerHint(store, ACC, eve)).toEqual({ address: EVIL, network: null, label: '' });
        expect(plainName(store, ACC, eve)).toBe(`Mari Kask (${EVIL})`);
        const domain = EVIL.slice(EVIL.indexOf('@') + 1);
        store.settings.set(REGISTERED, JSON.stringify([`${ACC} ${domain}`]));
        expect(strangerAddress(store, ACC, eve)).toBe('Telegram');
    });

    it('takes a gateway contact with a roster item as vouched, whatever its name says (the transport owns the identity)', async () => {
        const { store } = await seededStore({ [ACC]: [] });
        gateways(store).apply(ACC, GATEWAYS);
        for (const name_source of ['carried', 'pep'] as const) {
            const tg = chatRow({ jid: TG, name: 'Mari Kask', name_source, source: 'roster', subscription: 'both' });
            expect(strangerHint(store, ACC, tg)).toEqual({ address: '', network: null, label: '' });
            expect(plainName(store, ACC, tg)).toBe('Mari Kask');
            const mx = chatRow({ jid: MX, name: 'Mallory', name_source, source: 'roster', subscription: 'both' });
            expect(strangerAddress(store, ACC, mx)).toBe('');
        }
        // A carried nick on a plain roster item, no gateway: still the address.
        expect(strangerAddress(store, ACC, { ...impostor, source: 'roster' })).toBe(EVIL);
    });

    it("leaves a contact's carried nick alone where it is their address's short form, never a stranger's", async () => {
        const { store } = await seededStore({ [ACC]: [] });
        const same = chatRow({ jid: 'tlasol@server.example', name: 'Tlasol', name_source: 'carried', source: 'roster', subscription: 'both' });
        expect(strangerHint(store, ACC, same)).toEqual({ address: '', network: null, label: '' });
        expect(chatTitle(store, ACC, same)).toBe('Tlasol');
        expect(chatTitle(store, ACC, { ...same, source: 'free' })).toBe('Tlasol (tlasol@server.example)');
        expect(chatTitle(store, ACC, { ...same, name: 'tlaso1' })).toBe('tlaso1 (tlasol@server.example)');
    });

    it("keeps a Matrix stranger's Matrix ID beside the name", async () => {
        const { store } = await seededStore({ [ACC]: [] });
        gateways(store).apply(ACC, GATEWAYS);
        const mx = chatRow({ jid: MX, name: 'Mallory', name_source: 'carried', source: 'free' });
        expect(strangerHint(store, ACC, mx)).toEqual({ address: '@mallory:matrix.org', network: null, label: '' });
        expect(plainName(store, ACC, mx)).toBe('Mallory (@mallory:matrix.org)');
    });

    it("cuts an address at its '@', the name part, the domain's front and the domain's end, its last ten characters at least (K54, RVK-2); anything else in the middle", () => {
        expect(splitAddress('a@b.example')).toEqual(['a@b.example', '', '']);
        expect(splitAddress('kadri.kask@another.im')).toEqual(['kadri.kask', '@', 'another.im']);
        expect(splitAddress('mallory.the.long.one@evil.example')).toEqual(['mallory.the.long.one', '@', 'evil.example']);
        // A look-alike: the registrable end stays, the front that copies another.im gives way.
        expect(splitAddress('support@another.im.evil.example')).toEqual(['support', '@another.im.', 'evil.example']);
        expect(splitAddress('someone@a-very-long-subdomain.of.an.evil.example')).toEqual(['someone', '@a-very-long-subdomain.of.an.', 'evil.example']);
        expect(splitAddress('security@another.im.verify.co.uk')).toEqual(['security', '@another.im.', 'verify.co.uk']);
        // A long end: whole labels (RVL-5); only one long label, its last sixteen characters.
        expect(splitAddress('security@another.im.login-verify.co.uk')).toEqual(['security', '@another.im.', 'login-verify.co.uk']);
        expect(splitAddress('admin@another-im-official-support-team.example')).toEqual(['admin', '@another-im-official-supp', 'ort-team.example']);
        // A domain of up to sixteen characters is all end (RVL-5): no front to give way to "@…another.im".
        expect(splitAddress('another-im-support@evil-another.im')).toEqual(['another-im-support', '@', 'evil-another.im']);
        expect(splitAddress('security-department@notanother.im')).toEqual(['security-department', '@', 'notanother.im']);
        expect(splitAddress('someone@mail.evil-another.im')).toEqual(['someone', '@mail.', 'evil-another.im']);
        // Not a name and a domain (a Matrix ID): its last ten characters stay.
        expect(splitAddress('@mallory.long:matrix.org')).toEqual(['@mallory.long:', '', 'matrix.org']);
        for (const a of ['support@another.im.evil.example', 'kadri.kask@another.im', '@mallory.long:matrix.org', 'x@y']) expect(splitAddress(a).join('')).toBe(a);
    });

    // RVL-6: an address too short to cut was allowed down to eight
    // characters and drawn "x@another…", the .in that tells it from
    // another.im gone. It may not get narrower than itself.
    it('never lets an address too short to cut get narrower than itself', () => {
        const floor = (a: string) => {
            const box = document.createElement('div');
            render(addressTag(a), box);
            return parseFloat(box.querySelector<HTMLElement>('.addr')!.style.getPropertyValue('--addr-min'));
        };
        for (const a of ['x@another.in', 'bob@another.in', 'pd@another.io', 'abcdefghi@x.io']) {
            expect(splitAddress(a)).toEqual([a, '', '']);
            expect(floor(a)).toBeGreaterThan(a.length);
        }
    });

    // RVL-5: the domain's end was cut inside a label, so a look-alike's own
    // prefix went: "anothe…@…another.im" for evil-another.im. A domain of up
    // to sixteen characters is never cut; a longer one keeps whole labels,
    // its last two at least; the name part gives way first, to three letters.
    describe('squeezed (fitAddress, 7 px a character)', () => {
        const PX = 7;
        /** The address drawn in a box `room` px wide: what fitAddress keeps of the domain's end, and the floor. */
        function squeeze(address: string, room: number) {
            const box = document.createElement('div');
            document.body.append(box);
            render(addressTag(address), box);
            const a = box.querySelector<HTMLElement>('.addr')!;
            const head = a.querySelector<HTMLElement>('.addr-head')!;
            const tail = a.querySelector<HTMLElement>('.addr-tail')!;
            const front = a.querySelector<HTMLElement>('.addr-domain');
            // The name part takes what the "@", the front's ellipsis and the whole end leave.
            const rest = (1 + (front ? 1 : 0) + tail.textContent!.length) * PX;
            const headW = Math.max(0, room - rest);
            Object.defineProperty(head, 'clientWidth', { value: headW });
            Object.defineProperty(head, 'scrollWidth', { value: head.textContent!.length * PX });
            Object.defineProperty(a, 'clientWidth', { value: room });
            Object.defineProperty(a, 'scrollWidth', { value: room + Math.max(0, 3 * PX - headW) });
            const create = document.createRange.bind(document);
            const spy = vi.spyOn(document, 'createRange').mockImplementation(() => {
                const r = create();
                let from = 0;
                let to = 0;
                r.setStart = (_n: Node, o: number) => void (from = o);
                r.setEnd = (_n: Node, o: number) => void (to = o);
                r.getBoundingClientRect = () => ({ width: (to - from) * PX }) as DOMRect;
                return r;
            });
            try {
                fitAddress(a);
            } finally {
                spy.mockRestore();
            }
            const end = tail.textContent!;
            const cut = a.classList.contains('addr--cut') ? Math.round(parseFloat(tail.style.getPropertyValue('--addr-cut')) / PX) : 0;
            const floor = parseFloat(a.style.getPropertyValue('--addr-min'));
            const tight = a.classList.contains('addr--tight');
            box.remove();
            return { kept: end.slice(cut), floor, tight };
        }

        it('never cuts a domain of up to sixteen characters, however narrow', () => {
            for (const [addr, domain] of [
                ['another-im-support@evil-another.im', 'evil-another.im'],
                ['security-department@notanother.im', 'notanother.im'],
                ['kadri.kask@another.im', 'another.im'],
            ] as const) {
                for (const room of [60, 100, 144, 200]) expect(squeeze(addr, room).kept).toBe(domain);
                // Its floor: the name part's first letters, the "@" and its ellipsis, and the whole domain.
                expect(squeeze(addr, 144).floor).toBe(8 + 1.5 + domain.length);
            }
        });

        it('cuts a longer domain only at a label, never below its registrable domain', () => {
            expect(squeeze('support@another.im.evil.example', 60).kept).toBe('evil.example');
            expect(squeeze('support@another.im.evil.example', 60).floor).toBe(7 + 3.5 + 'evil.example'.length);
            expect(squeeze('someone@mail.evil-another.im', 60).kept).toBe('evil-another.im');
            expect(squeeze('security@another.im.login-verify.co.uk', 300).kept).toBe('login-verify.co.uk');
            // Never below the registrable domain: co.uk is a public suffix, login-verify.co.uk the name.
            expect(squeeze('security@another.im.login-verify.co.uk', 100)).toMatchObject({ kept: 'login-verify.co.uk', tight: true });
            expect(squeeze('support@another.im.secure-login.com.au', 100).kept).toBe('secure-login.com.au');
            expect(squeeze('support@mail.secure.example.co.jp', 60).kept).toBe('example.co.jp');
            // Above it, whole labels still go: a.b.evil.co.uk down to evil.co.uk.
            expect(squeeze('support@another.im.mail.evil-login.co.uk', 100).kept).toBe('evil-login.co.uk');
            // The name part gives way first: room for three of its letters, the end stays whole.
            expect(squeeze('security@another.im.login-verify.co.uk', (3 + 1 + 2 + 18) * PX).kept).toBe('login-verify.co.uk');
        });

        it('lets the name part go before any of last two labels that do not fit', () => {
            expect(squeeze('pavel.ivanov.the.real.one@another.im.accounts.example', 100)).toMatchObject({ kept: 'accounts.example', tight: true });
            expect(squeeze('pavel.ivanov.the.real.one@another.im.accounts.example', 300)).toMatchObject({ kept: 'accounts.example', tight: false });
        });

        it('cuts inside only an end that is one label too long for any line, to its last ten characters', () => {
            expect(squeeze('admin@another-im-official-support-team.example', 60).kept).toBe('-team.example'.slice(-10));
        });
    });
});

describe('the chat list row', () => {
    async function list(rows: ChatEntry[]) {
        const el = document.createElement('aim-chat-list') as AimChatList;
        el.chats = rows;
        document.body.appendChild(el);
        await el.updateComplete;
        const row = (jid: string) => el.shadowRoot!.querySelector(`li[data-jid="${jid}"]`)!;
        return { el, row };
    }

    it("draws the stranger's address after the name, on the name's line; the roster's Mom has none", async () => {
        const wrote = { timestamp: 5, is_outgoing: false, content: { type: 'text', body: 'hi' } } as unknown as ChatEntry['last_message'];
        const { row } = await list([mom, { ...impostor, last_message: wrote }, contactNick]);
        const addr = row(EVIL).querySelector('.title .addr')!;
        expect(addr).not.toBeNull();
        expect(addr.getAttribute('data-address')).toBe(EVIL);
        expect(addr.getAttribute('dir')).toBe('ltr');
        expect(addr.textContent!.replace(/\s+/g, '')).toBe(EVIL);
        expect(row(EVIL).querySelector('.title .name')!.textContent).toBe('Mom');
        expect(row(EVIL).querySelector('.title .name')!.classList.contains('name--stranger')).toBe(true);
        // Still the row's two lines: the address is in the title, not a third.
        expect(row(EVIL).querySelectorAll('.who > .line').length).toBe(2);
        expect(row(MOM).querySelector('.addr')).toBeNull();
        expect(row('kati@another.im').querySelector('.addr')).toBeNull();
    });

    it("marks a Telegram stranger with the network's glyph before the name, no words; a Telegram contact with none; a Matrix stranger with the Matrix ID", async () => {
        const tgStranger = chatRow({ jid: TG, name: 'Mari Kask', name_source: 'carried', source: 'free' });
        const tgContact = chatRow({ jid: '100200300@telegram.example.org', name: 'Mari Kask', name_source: 'carried', source: 'roster', subscription: 'both' });
        const mxStranger = chatRow({ jid: MX, name: 'Mallory', name_source: 'carried', source: 'free' });
        const { store } = await seededStore({ [ACC]: [tgStranger, tgContact, mxStranger, impostor] });
        gateways(store).apply(ACC, GATEWAYS);
        const el = document.createElement('aim-chat-list') as AimChatList;
        el.store = store;
        el.chats = [tgStranger, tgContact, mxStranger, impostor].map((c) => ({ ...c, acc: ACC }));
        document.body.appendChild(el);
        await el.updateComplete;
        const row = (jid: string) => el.shadowRoot!.querySelector(`li[data-jid="${jid}"]`)!;
        const glyph = row(TG).querySelector('.title .net-glyph')!;
        expect(glyph).not.toBeNull();
        expect(glyph.getAttribute('data-network')).toBe('telegram');
        expect(glyph.getAttribute('title')).toBe('Telegram');
        // Before the name, and no words beside it.
        expect(glyph.nextElementSibling!.classList.contains('name')).toBe(true);
        expect(row(TG).querySelector('.addr')).toBeNull();
        expect(row(TG).querySelector('.title')!.textContent).not.toMatch(/via|Telegram/);
        expect(row(TG).querySelector('.title .name')!.classList.contains('name--stranger')).toBe(true);
        // The roster's Telegram contact: the name alone.
        expect(row(tgContact.jid).querySelector('.net-glyph')).toBeNull();
        expect(row(tgContact.jid).querySelector('.addr')).toBeNull();
        // A Matrix stranger: the Matrix ID beside the name, no glyph.
        expect(row(MX).querySelector('.net-glyph')).toBeNull();
        expect(row(MX).querySelector('.addr')!.getAttribute('data-address')).toBe('@mallory:matrix.org');
        // A plain stranger: the address, as before.
        expect(row(EVIL).querySelector('.net-glyph')).toBeNull();
        expect(row(EVIL).querySelector('.addr')!.getAttribute('data-address')).toBe(EVIL);
    });

    it('cuts a long address at its @: a name part and a domain, which gives way first', async () => {
        const long = chatRow({ jid: 'mallory.the.long.one@evil.example', name: 'Mom', name_source: 'carried', source: 'free' });
        const { row } = await list([long]);
        const r = row(long.jid);
        expect(r.querySelector('.addr-head')!.textContent).toBe('mallory.the.long.one');
        expect(r.querySelector('.addr-at')!.textContent).toBe('@');
        expect(r.querySelector('.addr-tail')!.textContent).toBe('evil.example');
        expect(r.querySelector('.addr-domain')).toBeNull();
    });

    it("keeps a look-alike's real domain end in the part that never gives way, its '@' too; only the front between them is cut (RVK-2)", async () => {
        const evil = chatRow({ jid: 'support@another.im.evil.example', name: 'Another IM Support', name_source: 'carried', source: 'free' });
        const { row } = await list([evil]);
        const a = row(evil.jid).querySelector('.addr')!;
        expect(a.getAttribute('title')).toBe(evil.jid);
        expect(a.textContent!.replace(/\s+/g, '')).toBe(evil.jid);
        expect(a.querySelector('.addr-head')!.textContent).toBe('support');
        expect(a.querySelector('.addr-at')!.textContent).toBe('@');
        expect(a.querySelector('.addr-domain')!.textContent).toBe('another.im.');
        expect(a.querySelector('.addr-tail')!.textContent).toBe('evil.example');
        expect([...a.children].map((c) => c.className)).toEqual(['addr-head', 'addr-at', 'addr-domain', 'addr-tail']);
    });
});

describe('the chat header', () => {
    async function header(chat: ChatEntry) {
        const { store, transport } = await seededStore({ [ACC]: [chat] });
        const view = document.createElement('aim-chat-view') as AimChatView;
        view.store = store;
        view.acc = ACC;
        view.chat = chat;
        document.body.appendChild(view);
        await view.updateComplete;
        return { store, transport, view, q: (sel: string) => view.shadowRoot!.querySelector<HTMLElement>(sel) };
    }

    it("leads the line under a stranger's name with the address, then the presence", async () => {
        const { q } = await header(impostor);
        expect(q('header .who .name')!.textContent).toBe('Mom');
        const line = q('header .who .stranger-line')!;
        expect(line).not.toBeNull();
        expect(line.querySelector('.addr')!.getAttribute('data-address')).toBe(EVIL);
        expect(line.querySelector('.rest .presence')).not.toBeNull();
        // The address comes first.
        expect(line.firstElementChild!.classList.contains('addr')).toBe(true);
    });

    it("keeps a contact's header as it was", async () => {
        const { q } = await header(mom);
        expect(q('header .who .stranger-line')).toBeNull();
        expect(q('header .who .addr')).toBeNull();
        expect(q('header .who .presence')).not.toBeNull();
    });
});

describe('the contact page', () => {
    async function page(row: ChatEntry) {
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
        transport.answer('chatlist', 'get', [row] as never);
        transport.answer('roster', 'get', []);
        await flush();
        transport.answer('calls', 'list', []);
        await begun;
        const el = document.createElement('aim-contact-info') as AimContactInfo;
        el.store = store;
        el.acc = ACC;
        el.jid = row.jid;
        document.body.appendChild(el);
        await el.updateComplete;
        return (sel: string) => el.shadowRoot!.querySelector<HTMLElement>(sel);
    }

    it('puts the whole address under the name a stranger chose, saying why on hover', async () => {
        const q = await page(impostor);
        expect(q('.head .name')!.textContent!.trim()).toBe('Mom');
        const a = q('.head .stranger-address')!;
        expect(a.textContent!.trim()).toBe(EVIL);
        expect(a.getAttribute('title')).toBe('The name is their own choice; the address is who they are');
    });

    it("has no such line under a contact's name", async () => {
        const q = await page(mom);
        expect(q('.head .stranger-address')).toBeNull();
    });
});

class Recorder implements Notifier {
    shown: Alert[] = [];
    ready() {
        return true;
    }
    show(_key: string, a: Alert) {
        this.shown.push(a);
    }
    withdraw() {}
}

describe('notifications', () => {
    it('title a stranger\'s message "Mom (mallory@evil.example)", the roster\'s Mom "Mom"', async () => {
        const { transport, store } = await seededStore({ [ACC]: [mom, impostor] });
        const n = new Recorder();
        new Notifications(store, n, () => false);
        transport.event('notify', 'Notify', { acc: ACC, jid: EVIL, nick: 'Mom', body: 'send money', unread: 1 });
        transport.event('notify', 'Notify', { acc: ACC, jid: MOM, nick: 'Mom', body: 'dinner?', unread: 1 });
        expect(n.shown.map((a) => a.title)).toEqual([`Mom (${EVIL})`, 'Mom']);
    });

    it('name the address beside the nick a message carried when the list has no row yet', async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        const n = new Recorder();
        new Notifications(store, n, () => false);
        transport.event('notify', 'Notify', { acc: ACC, jid: EVIL, nick: 'Mom', body: 'hi', unread: 1 });
        expect(n.shown.map((a) => a.title)).toEqual([`Mom (${EVIL})`]);
    });

    // The user's Android notice of 2026-11-19: "tlasol@another.im" over
    // "tlasol (tlasol@another.im)" over the messages. The shade titles a
    // chat's conversation by its shortcut (shell-shortcuts.ts), and a 1:1's
    // notice under another name drew that name again as a line: a chat
    // with a row is named by the row in both, the nick a message carried
    // only standing in where there is no row.
    it('title a 1:1 with a nameless row as its shortcut names it, never by the nick its message carried', async () => {
        const nameless = chatRow({ jid: 'tlasol@another.im', name: '', source: 'roster', subscription: 'both' });
        const room = chatRow({ jid: 'team@conference.another.im?join', name: '', groupchat: true });
        const { transport, store } = await seededStore({ [ACC]: [nameless, impostor, mom, room] });
        const n = new Recorder();
        new Notifications(store, n, () => false);
        transport.event('notify', 'Notify', { acc: ACC, jid: 'tlasol@another.im', nick: 'tlasol', body: 'hi', unread: 1 });
        transport.event('notify', 'Notify', { acc: ACC, jid: EVIL, nick: 'Mom', body: 'send money', unread: 1 });
        transport.event('notify', 'Notify', { acc: ACC, jid: MOM, nick: 'Mom', body: 'dinner?', unread: 1 });
        transport.event('notify', 'Notify', { acc: ACC, jid: 'team@conference.another.im?join', nick: 'carol', body: 'yo', unread: 1 });
        expect(n.shown.map((a) => a.title)).toEqual(['tlasol', `Mom (${EVIL})`, 'Mom', 'team@conference.another.im']);
        const names = new Map(shortcutRows(store.state.chats, ACC, (acc, c) => chatTitle(store, acc, c), () => '').map((r) => [r.jid, r.name]));
        expect([names.get('tlasol@another.im'), names.get(EVIL), names.get(MOM), names.get('team@conference.another.im?join')]).toEqual(
            n.shown.map((a) => a.title),
        );
    });

    it('keep the address with the name for the locked time and the push worker', async () => {
        const { store } = await seededStore({ [ACC]: [mom, impostor] });
        const kept = new Map<string, string>();
        const storage = { setItem: (k: string, v: string) => kept.set(k, v), getItem: (k: string) => kept.get(k) ?? null };
        keepNoticeContext(store, storage);
        const names = Object.values(noticeContext(storage)).map((c) => c.name);
        expect(names).toContain(`Mom (${EVIL})`);
        expect(names).toContain('Mom');
    });

    it('word the contacts-first gate with the address', () => {
        expect(gateText('ask', withAddress('Mom', EVIL))).toBe(`Mom (${EVIL}) is not a contact yet. Send a request first.`);
    });
});

describe('message search hits', () => {
    it("draw the stranger's address after the chat's name", async () => {
        const { transport, store } = await seededStore({ [ACC]: [mom, impostor] });
        const el = document.createElement('aim-message-hits') as AimMessageHits;
        el.store = store;
        el.acc = ACC;
        el.query = 'money';
        document.body.appendChild(el);
        await el.updateComplete;
        // The search goes out after the query's debounce: answered once asked.
        await vi.waitFor(() => expect(transport.calls('message', 'search').length).toBeGreaterThan(0), WAIT);
        const hit = (ts: number, jid: string) => ({ timestamp: ts, jid, chat_jid: jid, from_jid: jid, is_outgoing: false, body: 'money', content: { type: 'text', body: 'money', matches: [] } });
        transport.answer('message', 'search', { messages: [hit(2, EVIL), hit(1, MOM)], complete: true, last: 0 } as never);
        await flush();
        await el.updateComplete;
        const rows = [...el.shadowRoot!.querySelectorAll('.hit')];
        expect(rows.length).toBe(2);
        expect(rows[0]!.querySelector('.addr')!.getAttribute('data-address')).toBe(EVIL);
        expect(rows[1]!.querySelector('.addr')).toBeNull();
    });
});
