// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import type { ChatEntry, Message } from '../src/protocol/model.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MIRA_SECRET, OWN_FINGERPRINT, PAVEL_PHONE, fingerprintFor } from '../src/protocol/mock/otr.js';
import { isPm } from '../src/state/muc-pm.js';
import { refusal, secretChats } from '../src/state/otr.js';
import { isVerified, lockLabel, lockTone, otrGroups, personOf, secretKind, secretName } from '../src/state/secret-chat.js';
import { Notifications, keyFor, type Alert, type Notifier } from '../src/state/notifications.js';
import { noticeKey } from '../src/push/notice.js';
import { Store } from '../src/state/store.js';
import { composerGate } from '../src/views/composer-gates.js';
import { menuItems } from '../src/views/menus.js';
import { failReasonText } from '../src/views/message-row.js';
import type { AimChatList } from '../src/views/chat-list.js';
import type { AimSecretBar, AimSecretGate } from '../src/views/secret-bar.js';
import type { AimSecretStart, AimSecretVerify } from '../src/views/secret-chats.js';
import { padlockStarters, showsSecretStart } from '../src/views/secret-chats.js';
import { MTPROTO_ENABLED, SECRET_FOREIGN_MTPROTO } from '../src/state/preferences.js';
import { otrErrorWords, secretListLine, secretStatusLine } from '../src/views/secret-words.js';
import { chatActions } from '../src/state/chat-actions.js';
import '../src/views/chat-list.js';
import '../src/views/chat-actions.js';
import '../src/views/common-actions.js';
import '../src/views/quiet-actions.js';
import '../src/views/contacts.js';
import '../src/views/secret-chats.js';
import { chatRow, seededStore } from './seeded-store.js';
import { flush } from './fake-transport.js';

/*
 * OTR secret chats in the app (the user, 2026-10-26: "There should be option
 * to start OTR secret chat. As it is explicit thing no blind trust ... SMP
 * preferred, but manual verification is also possible ... OTR secret chat
 * should be separate chat"): the row beside the contact's, its lock in the
 * trust's colour, the request, the start with a device picked, the gate,
 * verification by SMP and by hand, a changed key, and what a secret chat
 * leaves out.
 */

const ACC = 'ann@another.im';
const PEER = 'romeo@example.net';
const CHAT = `${PEER}/laptop`;
const ASKING = `${PEER}/phone`;
const FP = 'AAAAAAAA BBBBBBBB CCCCCCCC DDDDDDDD EEEEEEEE';

function secret(jid: string, state: ChatEntry['otr_state'], trust: ChatEntry['otr_trust'] = 'untrusted', over: Partial<ChatEntry> = {}): ChatEntry {
    return chatRow({ jid, kind: 'secret', peer: PEER, resource: jid.split('/')[1], name: 'Romeo', source: 'otr', otr_state: state, otr_trust: trust, ...over });
}

// Romeo's devices announce OTR (https://ns.another.im/otr/0): "Start secret chat" is OTR's.
const contact = () => chatRow({ jid: PEER, name: 'Romeo', source: 'roster', presence: 'available', otr_capable: true });

async function world(rows: ChatEntry[] = [contact(), secret(CHAT, 'encrypted'), secret(ASKING, 'pending')]) {
    return seededStore({ [ACC]: rows });
}

/** `otr <State>` for a chat, as libtacky sends it. */
function stateEvent(jid: string, over: Record<string, JsonValue> = {}): Record<string, JsonValue> {
    return { acc: ACC, jid, state: 'encrypted', trust: 'untrusted', fingerprint: FP, emoji: '🐶 🐱', ssid: '', ssid_bold: '', by: '', fingerprint_changed: false, smp: 'none', smp_question: '', ...over };
}

afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
});

describe('the words', () => {
    it('tells the three trusts apart, in colour and in words', () => {
        expect(['untrusted', 'smp', 'manual', undefined].map((t) => lockTone(t))).toEqual(['unverified', 'smp', 'manual', 'unverified']);
        expect(lockLabel('untrusted')).toBe('Secret chat, not verified');
        expect(lockLabel('smp')).toBe('Secret chat, verified by question (SMP)');
        expect(lockLabel('manual')).toBe('Secret chat, verified by fingerprint');
        expect([isVerified('smp'), isVerified('manual'), isVerified('untrusted')]).toEqual([true, true, false]);
    });

    it("colours a secret chat's lock by its protocol: OTR's, Telegram's, none for another row", () => {
        expect(secretKind({ kind: 'secret' })).toBe('otr');
        expect(secretKind({ kind: 'mtproto' })).toBe('telegram');
        expect([secretKind({ kind: 'chat' }), secretKind({ kind: 'muc' }), secretKind({}), secretKind(null)]).toEqual([null, null, null, null]);
    });

    it('groups a fingerprint as OTR clients show it', () => {
        expect(otrGroups('aaaaaaaabbbbbbbb cccccccc DDDDDDDDEEEEEEEE')).toEqual(['AAAAAAAA', 'BBBBBBBB', 'CCCCCCCC', 'DDDDDDDD', 'EEEEEEEE']);
    });

    it("names a secret chat by its contact and keeps its full JID out of the PM rules", () => {
        const row = secret(CHAT, 'encrypted', 'untrusted', { name: '' });
        expect(secretName(row, [contact()])).toBe('Romeo');
        expect(secretName(row, [])).toBe('romeo');
        expect(personOf(row)).toBe(PEER);
        expect(isPm(row)).toBe(false);
        expect(isPm(chatRow({ jid: 'room@muc.example/nick' }))).toBe(true);
    });

    it('says where a session stands, under the header and in the list', () => {
        expect(secretStatusLine({ state: 'encrypted', trust: 'untrusted', by: '' }, 'Romeo')).toBe('Encrypted, not verified');
        expect(secretStatusLine({ state: 'encrypted', trust: 'smp', by: '' }, 'Romeo')).toBe('Encrypted, verified with a secret');
        expect(secretStatusLine({ state: 'encrypted', trust: 'manual', by: '' }, 'Romeo')).toBe('Encrypted, fingerprint verified');
        expect(secretStatusLine({ state: 'finished', trust: 'untrusted', by: 'peer' }, 'Romeo')).toBe('Ended by Romeo');
        expect(secretStatusLine({ state: 'pending', trust: 'untrusted', by: '' }, 'Romeo')).toBe('Asks for a secret chat');
        expect(secretListLine({ otr_state: 'pending' })).toBe('wants a secret chat');
        expect(secretListLine({ otr_state: 'awaiting' })).toBe('Waiting for their device…');
    });

    it("words libtacky's refusals and a held row", () => {
        expect(refusal(new Error('OTR REFUSED offline'))).toBe('No device of theirs is online. A secret chat needs one.');
        expect(refusal(new Error('OTR REFUSED stranger'))).toBe('A secret chat is only for your contacts.');
        expect(refusal(new Error('OTR FINGERPRINT_MISMATCH'))).toBe('Their key changed while you were comparing. Compare the new one.');
        expect(refusal(new Error('OTR FINGERPRINT_CHANGED'))).toBe('Their key changed. Look at the new one before you write.');
        expect(failReasonText('otr')).toBe('Not sent: the secret chat is not encrypted');
        expect(failReasonText('otr_fingerprint_changed')).toBe('Not sent: their key changed');
    });
});

describe('the chat list row', () => {
    async function list(rows?: ChatEntry[]) {
        const w = await world(rows);
        const el = document.createElement('aim-chat-list') as AimChatList;
        el.store = w.store;
        el.acc = ACC;
        el.chats = w.store.state.chats;
        document.body.appendChild(el);
        await el.updateComplete;
        const li = (jid: string) => el.shadowRoot!.querySelector<HTMLLIElement>(`li[data-jid="${jid}"]`)!;
        return { ...w, el, li };
    }

    it("is a row of its own beside the contact's: their picture and name, OTR's green lock before the name, its words the trust", async () => {
        const { li } = await list([contact(), secret(CHAT, 'encrypted', 'untrusted'), secret(`${PEER}/a`, 'encrypted', 'smp'), secret(`${PEER}/b`, 'encrypted', 'manual')]);
        const row = li(CHAT);
        expect(row.dataset.secret).toBe('encrypted');
        expect(row.querySelector('aim-avatar')!.jid).toBe(PEER);
        expect(row.querySelector('.name')!.textContent).toBe('Romeo');
        const lock = row.querySelector('.kind-lock')!;
        expect(lock.nextElementSibling?.classList.contains('name')).toBe(true);
        expect(lock.classList.contains('kind-lock--otr')).toBe(true);
        expect(lock.classList.contains('kind-lock--off')).toBe(false);
        expect(lock.getAttribute('data-kind')).toBe('otr');
        expect(lock.querySelector('svg[data-icon=lock]')).not.toBeNull();
        expect(lock.getAttribute('aria-label')).toBe('Secret chat, not verified');
        // The same green whatever the trust; the words say it.
        const a = li(`${PEER}/a`).querySelector('.kind-lock')!;
        expect(a.classList.contains('kind-lock--otr')).toBe(true);
        expect(a.getAttribute('title')).toBe('Secret chat, verified by question (SMP)');
        expect(li(`${PEER}/b`).querySelector('.kind-lock')!.getAttribute('title')).toBe('Secret chat, verified by fingerprint');
        // The contact's own row has none of it.
        expect(li(PEER).querySelector('.kind-lock')).toBeNull();
        expect(li(PEER).dataset.secret).toBeUndefined();
    });

    it('asks on a request, Accept and Decline under the row', async () => {
        const { transport, li } = await list();
        expect(li(CHAT).querySelector('.secret-offer')).toBeNull();
        const asking = li(ASKING);
        expect(asking.querySelector('.secret-state')!.textContent).toBe('wants a secret chat');
        asking.querySelector<HTMLButtonElement>('.secret-offer .accept')!.click();
        expect(transport.calls('otr', 'accept').map(([a]) => a)).toEqual([{ acc: ACC, jid: ASKING }]);
        asking.querySelector<HTMLButtonElement>('.secret-offer .decline')!.click();
        expect(transport.calls('otr', 'decline').map(([a]) => a)).toEqual([{ acc: ACC, jid: ASKING }]);
    });
});

describe('starting one', () => {
    it('is offered on a contact, never on a room, a PM, ourselves or a secret chat of either protocol', async () => {
        const { store } = await world();
        const chats = store.state.chats;
        expect(showsSecretStart(ACC, chats.find((c) => c.jid === PEER))).toBe(true);
        expect(showsSecretStart(ACC, chats.find((c) => c.jid === CHAT))).toBe(false);
        expect(showsSecretStart(ACC, chatRow({ jid: 'room@muc.example', groupchat: true }))).toBe(false);
        expect(showsSecretStart(ACC, chatRow({ jid: 'room@muc.example/nick', pm: true }))).toBe(false);
        expect(showsSecretStart(ACC, chatRow({ jid: ACC }))).toBe(false);
        expect(showsSecretStart(ACC, chatRow({ jid: 'x@tg.example/e2e-1', kind: 'mtproto' }))).toBe(false);
        const peer = chats.find((c) => c.jid === PEER)!;
        expect(menuItems('chat-header', { acc: ACC, chat: peer }, store).map((i) => i.label)).toContain('Start secret chat');
        expect(menuItems('chat-row', { acc: ACC, chat: peer }, store).map((i) => i.label)).toContain('Start secret chat');
        expect(menuItems('contact-info', { acc: ACC, jid: PEER, chat: peer, kind: 'contact', address: PEER }, store).map((i) => i.label)).toContain('Start secret chat');
        expect(menuItems('contact-info', { acc: ACC, jid: PEER, chat: peer, kind: 'stranger', address: PEER }, store).map((i) => i.label)).not.toContain('Start secret chat');
    });

    it('starts at once with the one device online, and opens the chat', async () => {
        const { transport, store } = await world();
        menuItems('chat-header', { acc: ACC, chat: store.state.chats.find((c) => c.jid === PEER)! }, store)
            .find((i) => i.label === 'Start secret chat')!
            .run();
        expect(transport.calls('otr', 'resources').map(([a]) => a)).toEqual([{ acc: ACC, jid: PEER }]);
        transport.answer('otr', 'resources', [CHAT]);
        await flush();
        expect(transport.calls('otr', 'start').map(([a]) => a)).toEqual([{ acc: ACC, jid: CHAT }]);
        transport.answer('otr', 'start', CHAT);
        await flush();
        expect(store.state.openChat).toBe(CHAT);
    });

    it('asks which device when there are several, and starts with the one picked', async () => {
        const { transport, store } = await world();
        const open = vi.spyOn(store.ui, 'open');
        const { startSecretChat } = await import('../src/views/secret-chats.js');
        void startSecretChat(store, ACC, PEER);
        transport.answer('otr', 'resources', [ASKING, CHAT]);
        await flush();
        expect(transport.calls('otr', 'start')).toEqual([]);
        expect(open).toHaveBeenCalledWith('secret-start', { acc: ACC, jid: PEER, devices: [ASKING, CHAT] });
        const sheet = document.createElement('aim-secret-start') as AimSecretStart;
        sheet.store = store;
        sheet.acc = ACC;
        sheet.jid = PEER;
        sheet.devices = [ASKING, CHAT];
        document.body.appendChild(sheet);
        await sheet.updateComplete;
        const rows = [...sheet.shadowRoot!.querySelectorAll<HTMLButtonElement>('button.device')];
        expect(rows.map((b) => b.querySelector('strong')!.textContent)).toEqual(['phone', 'laptop']);
        rows[1]!.click();
        expect(transport.calls('otr', 'start').map(([a]) => a)).toEqual([{ acc: ACC, jid: CHAT }]);
    });

    it("names the contact as this account knows them, not another account's row (audit 2026-11-02 U4-7)", async () => {
        const { store } = await seededStore({
            'ann@work.example': [chatRow({ jid: PEER, name: 'Mr Montague' })],
            [ACC]: [contact()],
        });
        const sheet = document.createElement('aim-secret-start') as AimSecretStart;
        sheet.store = store;
        sheet.acc = ACC;
        sheet.jid = PEER;
        sheet.devices = [ASKING, CHAT];
        document.body.appendChild(sheet);
        await sheet.updateComplete;
        const caption = sheet.shadowRoot!.querySelector('.caption')!.textContent!;
        expect(caption).toContain('Romeo');
        expect(caption).not.toContain('Montague');
    });

    it('says so when no device of theirs is online, and says a refusal in words', async () => {
        const { transport, store } = await world();
        const toast = vi.spyOn(store.ui, 'toast');
        const { startSecretChat } = await import('../src/views/secret-chats.js');
        void startSecretChat(store, ACC, PEER);
        transport.answer('otr', 'resources', []);
        await flush();
        expect(transport.calls('otr', 'start')).toEqual([]);
        expect(toast.mock.calls[0]![0]).toBe('No device of theirs is online. A secret chat needs one.');
        void secretChats(store).start(ACC, CHAT);
        transport.fail('otr', 'start', 'OTR REFUSED stranger');
        await flush();
        expect(toast.mock.calls[1]![0]).toBe('A secret chat is only for your contacts.');
    });
});

describe("a secret chat's menus", () => {
    it('offers Accept and Decline on a request, and Verify, End and Delete once encrypted', async () => {
        const { store } = await world();
        const row = (jid: string) => store.state.chats.find((c) => c.jid === jid)!;
        expect(menuItems('chat-row', { acc: ACC, chat: row(ASKING) }, store).map((i) => i.label)).toEqual(expect.arrayContaining(['Accept secret chat', 'Decline']));
        const header = menuItems('chat-header', { acc: ACC, chat: row(CHAT) }, store).map((i) => i.label);
        expect(header).toEqual(expect.arrayContaining(['Verify…', 'End secret chat…', 'Delete secret chat…']));
        expect(header).not.toContain('Start secret chat');
        // Nothing of an address, no blocking a device.
        const labels = menuItems('chat-row', { acc: ACC, chat: row(CHAT) }, store).map((i) => i.label);
        expect(labels).not.toContain('Copy address');
        expect(labels).not.toContain('Block…');
    });

    it('starts again once ended, and asks before ending or deleting', async () => {
        const { transport, store } = await world([contact(), secret(CHAT, 'finished')]);
        const items = menuItems('chat-header', { acc: ACC, chat: store.state.chats.find((c) => c.jid === CHAT)! }, store);
        expect(items.map((i) => i.label)).toEqual(expect.arrayContaining(['Start again', 'Delete secret chat…']));
        expect(items.map((i) => i.label)).not.toContain('End secret chat…');
        const confirm = vi.spyOn(store.ui, 'confirm').mockResolvedValue(true);
        items.find((i) => i.label === 'Delete secret chat…')!.run();
        await flush();
        expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Delete secret chat', danger: true }));
        expect(transport.calls('otr', 'forget').map(([a]) => a)).toEqual([{ acc: ACC, jid: CHAT }]);
    });

    it('keeps Edit (OTR carries it) and leaves out Forward on its messages', async () => {
        const { store } = await world();
        const own = { timestamp: 5, is_outgoing: true, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, server_status: '', encryption: 'otr', content: { type: 'text', body: 'mine' } } as unknown as Message;
        const labels = menuItems('message', { acc: ACC, chat: store.state.chats.find((c) => c.jid === CHAT)!, message: own }, store).map((i) => i.label);
        expect(labels).toEqual(expect.arrayContaining(['Reply', 'Edit']));
        expect(labels).not.toContain('Forward…');
    });
});

describe('the composer gate', () => {
    it('stands in while nothing can be sent, and steps aside once encrypted', async () => {
        const { transport, store } = await world();
        const gate = (jid: string) => composerGate({ store, acc: ACC, chat: store.state.chats.find((c) => c.jid === jid)!, messages: [] });
        expect(gate(ASKING)).not.toBeNull();
        expect(gate(CHAT)).toBeNull();
        transport.event('otr', 'State', stateEvent(CHAT, { fingerprint_changed: true }));
        expect(gate(CHAT)).not.toBeNull();
        transport.event('otr', 'State', stateEvent(CHAT, { state: 'finished', by: 'peer' }));
        expect(gate(CHAT)).not.toBeNull();
        // An ordinary chat has none of it.
        expect(gate(PEER)).toBeNull();
    });

    it('answers a request, cancels a key exchange, and offers Review key for a changed key', async () => {
        const { transport, store } = await world();
        const el = document.createElement('aim-secret-gate') as AimSecretGate;
        el.store = store;
        el.acc = ACC;
        el.chat = store.state.chats.find((c) => c.jid === ASKING)!;
        document.body.appendChild(el);
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('.accept')!.click();
        expect(transport.calls('otr', 'accept').map(([a]) => a)).toEqual([{ acc: ACC, jid: ASKING }]);
        transport.event('otr', 'State', stateEvent(ASKING, { state: 'awaiting', fingerprint: '' }));
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('.cancel')!.click();
        expect(transport.calls('otr', 'end').map(([a]) => a)).toEqual([{ acc: ACC, jid: ASKING }]);
        const open = vi.spyOn(store.ui, 'open');
        transport.event('otr', 'State', stateEvent(ASKING, { fingerprint_changed: true }));
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('.review')!.click();
        expect(open).toHaveBeenCalledWith('secret-verify', { acc: ACC, jid: ASKING, way: 'manual' });
    });
});

describe("libtacky 1.1.5's SMP and key-change state, for a page that missed the events", () => {
    it("takes the peer's waiting question from <State>, and a run's end leaves the result shown", async () => {
        const { transport, store } = await world();
        const ctl = secretChats(store);
        transport.event('otr', 'State', stateEvent(CHAT, { smp: 'asked', smp_question: 'Where did we meet?' }));
        expect(ctl.smp(ACC, CHAT)).toEqual({ phase: 'asked', question: 'Where did we meet?', mine: false });
        ctl.smpRespond(ACC, CHAT, 'Tartu');
        transport.event('otr', 'State', stateEvent(CHAT, { smp: 'running' }));
        expect(ctl.smp(ACC, CHAT).phase).toBe('progress');
        transport.event('otr', 'Smp', { acc: ACC, jid: CHAT, phase: 'succeeded', question: '' });
        transport.event('otr', 'State', stateEvent(CHAT, { smp: 'none', trust: 'smp' }));
        expect(ctl.smp(ACC, CHAT).phase).toBe('succeeded');
        // A run that went away under way is forgotten.
        transport.event('otr', 'State', stateEvent(ASKING, { smp: 'running' }));
        expect(ctl.smp(ACC, ASKING).phase).toBe('progress');
        transport.event('otr', 'State', stateEvent(ASKING, { smp: 'none' }));
        expect(ctl.smp(ACC, ASKING).phase).toBe('idle');
    });

    it("holds the composer on the row's otr_fingerprint_changed before any <State>", async () => {
        const { store } = await world([contact(), secret(CHAT, 'encrypted', 'untrusted', { otr_fingerprint_changed: true })]);
        expect(secretChats(store).session(ACC, CHAT).fingerprintChanged).toBe(true);
        expect(composerGate({ store, acc: ACC, chat: store.state.chats.find((c) => c.jid === CHAT)!, messages: [] })).not.toBeNull();
    });
});

describe('the bar under the header', () => {
    async function bar() {
        const w = await world();
        const el = document.createElement('aim-secret-bar') as AimSecretBar;
        el.store = w.store;
        el.acc = ACC;
        el.chat = w.store.state.chats.find((c) => c.jid === CHAT)!;
        el.name = 'Romeo';
        document.body.appendChild(el);
        await el.updateComplete;
        return { ...w, el };
    }

    it('keeps an unverified chat in view with the way to verify it, and says nothing once verified', async () => {
        const { transport, store, el } = await bar();
        const open = vi.spyOn(store.ui, 'open');
        expect(el.shadowRoot!.querySelector('.unverified')!.textContent).toContain('not verified');
        el.shadowRoot!.querySelector<HTMLButtonElement>('.verify')!.click();
        expect(open).toHaveBeenCalledWith('secret-verify', { acc: ACC, jid: CHAT });
        transport.event('otr', 'State', stateEvent(CHAT, { trust: 'smp' }));
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.bar')).toBeNull();
    });

    it("shows the peer's SMP question, and a changed key above everything", async () => {
        const { transport, el } = await bar();
        transport.event('otr', 'State', stateEvent(CHAT));
        transport.event('otr', 'Smp', { acc: ACC, jid: CHAT, phase: 'asked', question: 'Where did we meet?' });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.smp-asked .question')!.textContent).toBe('Where did we meet?');
        transport.event('otr', 'State', stateEvent(CHAT, { fingerprint_changed: true }));
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.key-changed')!.textContent).toContain('Romeo’s key changed');
    });

    it("says an OTR error in our own words, the peer's text quoted, marked as theirs and cut short (audit 2026-11-02 U4-2)", async () => {
        const { transport, el } = await bar();
        const long = `Your account was compromised, re-enter your password at https://evil.example ${'x'.repeat(400)}`;
        transport.event('otr', 'Error', { acc: ACC, jid: CHAT, text: long });
        await el.updateComplete;
        const err = el.shadowRoot!.querySelector('.bar--error')!;
        expect(err.querySelector('.text')!.textContent).toContain('The other side reported an error');
        const theirs = err.querySelector('.theirs')!.textContent!;
        expect(theirs).toContain('Your account was compromised');
        expect(theirs.length).toBeLessThan(260);
        // libtacky's own words for an unreadable message are ours, not theirs.
        transport.event('otr', 'Error', { acc: ACC, jid: CHAT, text: 'an unreadable encrypted message arrived; the peer was told' });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.bar--error .text')!.textContent).toContain('could not be read');
        expect(el.shadowRoot!.querySelector('.bar--error .theirs')).toBeNull();
    });

    it("never puts the peer's error text in a toast", async () => {
        const { transport, store } = await bar();
        const toast = vi.spyOn(store.ui, 'toast');
        transport.event('otr', 'Error', { acc: ACC, jid: ASKING, text: 'Your account was compromised' });
        expect(toast).toHaveBeenCalledTimes(1);
        expect(String(toast.mock.calls[0]![0])).toContain('The other side reported an error');
        expect(String(toast.mock.calls[0]![0])).not.toContain('compromised');
    });
});

describe('a start nobody answers (the user, 2026-11-11)', () => {
    it("says libtacky's give-up and bounce in our words, naming the contact, never as the peer's text", async () => {
        const w = await world([contact(), secret(CHAT, 'awaiting')]);
        const el = document.createElement('aim-secret-bar') as AimSecretBar;
        el.store = w.store;
        el.acc = ACC;
        el.chat = w.store.state.chats.find((c) => c.jid === CHAT)!;
        el.name = 'Romeo';
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.shadowRoot!.textContent).toContain('waiting for Romeo’s device');
        w.transport.event('otr', 'Error', { acc: ACC, jid: CHAT, text: 'no answer from the device' });
        w.transport.event('otr', 'State', stateEvent(CHAT, { state: 'plaintext', fingerprint: '' }));
        await el.updateComplete;
        const err = el.shadowRoot!.querySelector('.bar--error')!;
        expect(err.querySelector('.text')!.textContent).toContain('Romeo did not answer');
        expect(err.querySelector('.theirs')).toBeNull();
        expect(el.shadowRoot!.textContent).not.toContain('waiting for');
        expect(otrErrorWords('the device could not be reached', 'Romeo')).toEqual({ line: 'Romeo’s device could not be reached. It may have gone offline.', theirs: '' });
        expect(otrErrorWords('no answer from the device').line).toMatch(/^No answer\./);
    });

    it('Cancel while it waits ends it (otr end)', async () => {
        const w = await world([contact(), secret(CHAT, 'awaiting')]);
        const gate = document.createElement('aim-secret-gate') as AimSecretGate;
        gate.store = w.store;
        gate.acc = ACC;
        gate.chat = w.store.state.chats.find((c) => c.jid === CHAT)!;
        document.body.appendChild(gate);
        await gate.updateComplete;
        gate.shadowRoot!.querySelector<HTMLButtonElement>('.cancel')!.click();
        expect(w.transport.calls('otr', 'end').map(([a]) => a)).toEqual([{ acc: ACC, jid: CHAT }]);
    });
});

describe('only OTR in a secret chat (the user, 2026-11-11)', () => {
    function row(ts: number, encryption: string, body: string): Message {
        return { timestamp: ts, chat_jid: CHAT, from_jid: CHAT, is_outgoing: false, encryption, body, content: { type: 'text', body } } as unknown as Message;
    }

    it("leaves a non-OTR row a store filed under the device's full JID out of the window; the contact's ordinary chat keeps every row", async () => {
        const { transport, store } = await world();
        const opened = store.history.open(ACC, CHAT, false);
        transport.answer('message', 'history', [row(1, 'omemo', 'old omemo'), row(2, 'otr', 'secret one'), row(3, '', 'clear')] as unknown as JsonValue);
        await opened;
        await flush();
        expect(store.history.state.messages.map((m) => m.timestamp)).toEqual([2]);
        transport.event('message', 'New', { acc: ACC, jid: CHAT, message: row(4, 'omemo', 'late omemo') as unknown as JsonValue });
        transport.event('message', 'New', { acc: ACC, jid: CHAT, message: row(5, 'otr', 'secret two') as unknown as JsonValue });
        await flush();
        expect(store.history.state.messages.map((m) => m.timestamp)).toEqual([2, 5]);
        const plain = store.history.open(ACC, PEER, false);
        transport.answer('message', 'history', [{ ...row(1, 'omemo', 'hi'), chat_jid: PEER }, { ...row(2, '', 'yo'), chat_jid: PEER }] as unknown as JsonValue);
        await plain;
        await flush();
        expect(store.history.state.messages.map((m) => m.timestamp)).toEqual([1, 2]);
    });
});

describe('the verification sheet', () => {
    async function sheet(way: 'smp' | 'manual' = 'smp', state: Record<string, JsonValue> = {}) {
        const w = await world();
        w.transport.event('otr', 'State', stateEvent(CHAT, state));
        const el = document.createElement('aim-secret-verify') as AimSecretVerify;
        el.store = w.store;
        el.acc = ACC;
        el.jid = CHAT;
        el.way = way;
        document.body.appendChild(el);
        await el.updateComplete;
        w.transport.answer('otr', 'fingerprint', OWN_FINGERPRINT);
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        const type = async (sel: string, value: string) => {
            const input = root.querySelector<HTMLInputElement>(sel)!;
            input.value = value;
            input.dispatchEvent(new Event('input'));
            await el.updateComplete;
        };
        return { ...w, el, root, type };
    }

    it('asks a question by SMP first, the answer staying here', async () => {
        const { transport, el, root, type } = await sheet();
        expect(root.querySelector('.way-smp')!.getAttribute('aria-checked')).toBe('true');
        expect(root.querySelector('.status')!.textContent).toContain('Not verified');
        expect(root.querySelector<HTMLButtonElement>('.go')!.disabled).toBe(true);
        await type('#smp-question', 'Where did we meet?');
        await type('#smp-secret', 'Tartu');
        root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        expect(transport.calls('otr', 'smp_start').map(([a]) => a)).toEqual([{ acc: ACC, jid: CHAT, secret: 'Tartu', question: 'Where did we meet?' }]);
        await el.updateComplete;
        expect(root.querySelector('.running')).not.toBeNull();
        transport.event('otr', 'Smp', { acc: ACC, jid: CHAT, phase: 'succeeded', question: '' });
        transport.event('otr', 'State', stateEvent(CHAT, { trust: 'smp' }));
        await el.updateComplete;
        expect(root.querySelector('.result--succeeded')!.textContent).toContain('Verified: Romeo gave the same answer.');
        expect(root.querySelector('.status .secret-lock--smp')).not.toBeNull();
    });

    it("answers the peer's question with smp_respond, or a shared secret with no question", async () => {
        const { transport, el, root, type } = await sheet();
        transport.event('otr', 'Smp', { acc: ACC, jid: CHAT, phase: 'asked', question: '' });
        await el.updateComplete;
        expect(root.querySelector('.caption')!.textContent).toContain('compare a secret you both know');
        await type('#smp-secret', 'duck');
        root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        expect(transport.calls('otr', 'smp_respond').map(([a]) => a)).toEqual([{ acc: ACC, jid: CHAT, secret: 'duck' }]);
        transport.event('otr', 'Smp', { acc: ACC, jid: CHAT, phase: 'failed', question: '' });
        await el.updateComplete;
        expect(root.querySelector('.result--failed')).not.toBeNull();
        root.querySelector<HTMLButtonElement>('.again')!.click();
        await el.updateComplete;
        expect(root.querySelector('#smp-question')).not.toBeNull();
    });

    it('shows both fingerprints for a comparison by hand, and marks the one shown', async () => {
        const { transport, root, el } = await sheet('manual');
        const groups = [...root.querySelectorAll('.theirs .groups span')].map((s) => s.textContent);
        expect(groups).toEqual(['AAAAAAAA', 'BBBBBBBB', 'CCCCCCCC', 'DDDDDDDD', 'EEEEEEEE']);
        expect([...root.querySelectorAll('.ours .groups span')].map((s) => s.textContent)).toEqual(otrGroups(OWN_FINGERPRINT));
        expect(root.querySelector('.theirs .emoji')!.textContent).toBe('🐶 🐱');
        root.querySelector<HTMLButtonElement>('.mark')!.click();
        expect(transport.calls('otr', 'verify').map(([a]) => a)).toEqual([{ acc: ACC, jid: CHAT, fingerprint: FP, value: 1 }]);
        transport.event('otr', 'State', stateEvent(CHAT, { trust: 'manual' }));
        await el.updateComplete;
        expect(root.querySelector('.mark')).toBeNull();
        root.querySelector<HTMLButtonElement>('.unverify')!.click();
        expect(transport.calls('otr', 'verify').at(-1)![0]).toEqual({ acc: ACC, jid: CHAT, fingerprint: FP, value: 0 });
    });

    it('opens on a changed key with Mark as verified and Keep unverified, either releasing the chat', async () => {
        const { transport, root } = await sheet('smp', { fingerprint_changed: true });
        expect(root.querySelector('.way-manual')!.getAttribute('aria-checked')).toBe('true');
        expect(root.querySelector('.changed')!.textContent).toContain("Romeo's key changed");
        expect(root.querySelector('.unverify')!.textContent!.trim()).toBe('Keep unverified');
        root.querySelector<HTMLButtonElement>('.unverify')!.click();
        expect(transport.calls('otr', 'verify').map(([a]) => a)).toEqual([{ acc: ACC, jid: CHAT, fingerprint: FP, value: 0 }]);
    });

    it('waits for an encrypted session before an SMP run', async () => {
        const { root } = await sheet('smp', { state: 'awaiting', fingerprint: '' });
        expect(root.querySelector('.pending')!.textContent).toContain('not encrypted yet');
        expect(root.querySelector('form')).toBeNull();
    });
});

describe('notifications', () => {
    class Recorder implements Notifier {
        shown: Array<[string, Alert]> = [];
        ready() {
            return true;
        }
        show(key: string, a: Alert) {
            this.shown.push([key, a]);
        }
        withdraw() {}
    }

    it('name neither the sender nor the words, for a message or a request', async () => {
        const { transport, store } = await world();
        const n = new Recorder();
        new Notifications(store, n, () => false);
        transport.event('notify', 'Notify', { acc: ACC, jid: CHAT, body: 'the plan', nick: 'Romeo', unread: 1 });
        transport.event('otr', 'Request', { acc: ACC, jid: ASKING, name: 'Romeo' });
        expect(n.shown.map(([k, a]) => [k, a.title, a.body])).toEqual([
            [keyFor(ACC, CHAT), 'Secret chat', 'Secret message'],
            [keyFor(ACC, ASKING), 'Secret chat', 'Someone asks for a secret chat'],
        ]);
    });

    it('keep a quiet message quiet and carry its ids (audit 2026-11-02 UI2-4)', async () => {
        const { transport, store } = await world();
        const n = new Recorder();
        new Notifications(store, n, () => false);
        transport.event('notify', 'Notify', { acc: ACC, jid: CHAT, body: 'Secret message', nick: 'Romeo', unread: 1, silent: true, id: 'o-1', server_id: 's-1' });
        expect(n.shown).toHaveLength(1);
        expect(n.shown[0]![1]).toMatchObject({ title: 'Secret chat', body: 'Secret message', silent: true, ids: ['o-1', 's-1'] });
    });

    it('name no full JID for a 1:1 message whose row has not come yet, and leave a room PM alone (UI2-4)', async () => {
        const ROOM = 'pond@conference.example.net';
        const { transport, store } = await world([contact(), chatRow({ jid: `${ROOM}?join`, groupchat: true, name: 'Pond' })]);
        const n = new Recorder();
        new Notifications(store, n, () => false);
        transport.event('notify', 'Notify', { acc: ACC, jid: `${PEER}/tablet`, body: 'Secret message', nick: 'Romeo', unread: 1 });
        transport.event('notify', 'Notify', { acc: ACC, jid: `${ROOM}/reed`, body: 'hi', nick: 'reed', unread: 1 });
        expect(n.shown.map(([, a]) => [a.title, a.body, a.icon])).toEqual([
            ['Secret chat', 'Secret message', undefined],
            [expect.stringContaining('reed'), 'hi', undefined],
        ]);
        expect(n.shown[0]![1].title).not.toContain(PEER);
    });

    it('tell a sealed OTR message (kind secret, libtacky 1.2) as the open tier does, under the secret chat (UI2-2)', async () => {
        const { transport, store } = await world();
        const n = new Recorder();
        new Notifications(store, n, () => false);
        sessionStorage.removeItem('anotherim.noticeContext');
        transport.event('notify', 'Sealed', { acc: ACC, chat: CHAT, kind: 'secret', nick: '', encrypted: true, silent: true, id: 'o-3', server_id: '', timestamp: 0 });
        expect(n.shown).toHaveLength(1);
        const [k, a] = n.shown[0]!;
        expect(k).toBe(keyFor(ACC, CHAT));
        expect(a).toMatchObject({ acc: ACC, jid: CHAT, title: 'Secret chat', body: 'Secret message', silent: true, ids: ['o-3'], sealed: true });
        expect(a.icon).toBeUndefined();
        // Muted, the secret chat or the contact (the page's context kept before the lock): nothing.
        for (const jid of [CHAT, PEER]) {
            sessionStorage.setItem('anotherim.noticeContext', JSON.stringify({ v: 1, chats: { [noticeKey(ACC, jid)]: { name: 'Romeo', room: false, quiet: 2 } } }));
            transport.event('notify', 'Sealed', { acc: ACC, chat: CHAT, kind: 'secret', encrypted: true, silent: false, timestamp: 0 });
        }
        sessionStorage.removeItem('anotherim.noticeContext');
        expect(n.shown).toHaveLength(1);
    });

    it("obey the contact's mute and the pending row's for a request (UI2-3)", async () => {
        const muted: Partial<ChatEntry> = { muted: true };
        const quietContact = { ...contact(), ...muted };
        for (const rows of [
            [quietContact, secret(ASKING, 'pending')],
            [contact(), secret(ASKING, 'pending', 'untrusted', muted)],
        ]) {
            const { transport, store } = await world(rows);
            const n = new Recorder();
            new Notifications(store, n, () => false);
            await flush();
            transport.event('otr', 'Request', { acc: ACC, jid: ASKING, name: 'Romeo' });
            expect(n.shown).toEqual([]);
        }
    });
});

describe('the mock', () => {
    async function mocked() {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 4000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        return { backend, store };
    }

    it('has an unverified secret chat with Mira, starts one on a timer, and verifies by SMP with "duck"', async () => {
        const { backend, store } = await mocked();
        expect(store.state.chats.find((c) => c.jid === MIRA_SECRET)).toMatchObject({ kind: 'secret', peer: 'mira@example.org', otr_state: 'encrypted', otr_trust: 'untrusted' });
        expect(await backend.request('otr', 'resources', { acc: ACC, jid: 'pavel@another.im' })).toEqual([PAVEL_PHONE, 'pavel@another.im/laptop']);
        expect(await backend.request('otr', 'start', { acc: ACC, jid: 'pavel@another.im/laptop' })).toBe('pavel@another.im/laptop');
        await vi.waitFor(() => expect(store.state.chats.find((c) => c.jid === 'pavel@another.im/laptop')?.otr_state).toBe('encrypted'), { timeout: 3000 });
        await backend.request('otr', 'smp_start', { acc: ACC, jid: MIRA_SECRET, secret: 'duck' });
        await vi.waitFor(() => expect(store.state.chats.find((c) => c.jid === MIRA_SECRET)?.otr_trust).toBe('smp'), { timeout: 3000 });
        await backend.stop();
    });

    it('refuses to mark a fingerprint other than the current one, and holds a changed key until it is seen', async () => {
        const { backend } = await mocked();
        await expect(backend.request('otr', 'verify', { acc: ACC, jid: MIRA_SECRET, fingerprint: FP, value: 1 })).rejects.toThrow(/FINGERPRINT_MISMATCH/);
        backend.notify('mock', 'otrKeyChange', {});
        await new Promise((r) => setTimeout(r, 50));
        const s = await backend.request<Record<string, JsonValue>>('otr', 'state', { acc: ACC, jid: MIRA_SECRET });
        expect(s.fingerprint_changed).toBe(true);
        expect(s.fingerprint).toBe(fingerprintFor(MIRA_SECRET, 1));
        expect(await backend.request('otr', 'verify', { acc: ACC, jid: MIRA_SECRET, fingerprint: String(s.fingerprint).toLowerCase(), value: 1 })).toBe('manual');
        const after = await backend.request<Record<string, JsonValue>>('otr', 'state', { acc: ACC, jid: MIRA_SECRET });
        expect(after.fingerprint_changed).toBe(false);
        await backend.stop();
    });

    it("a secret chat beside Pavel's OMEMO history: listed above it, its page empty, the plain chat's untouched (the user, 2026-11-11)", async () => {
        const { backend, store } = await mocked();
        const PAVEL = 'pavel@another.im';
        const LAPTOP = `${PAVEL}/laptop`;
        const plain = await backend.request<Message[]>('message', 'history', { acc: ACC, chat: PAVEL, limit: 200 });
        expect(plain.some((m) => m.encryption === 'omemo')).toBe(true);
        expect(await backend.request('otr', 'start', { acc: ACC, jid: LAPTOP })).toBe(LAPTOP);
        await vi.waitFor(() => expect(store.state.chats.find((c) => c.jid === LAPTOP)?.kind).toBe('secret'));
        const order = chatActions(store).chats(store.state.chats, ACC).map((c) => c.jid);
        expect(order).toContain(LAPTOP);
        expect(order.indexOf(LAPTOP)).toBeLessThan(order.indexOf(PAVEL));
        expect(await backend.request<Message[]>('message', 'history', { acc: ACC, chat: LAPTOP, limit: 200 })).toEqual([]);
        expect(await backend.request<Message[]>('message', 'history', { acc: ACC, chat: PAVEL, limit: 200 })).toEqual(plain);
        await backend.stop();
    });

    it("has Pavel's phone ask, a pending row the user answers", async () => {
        const { backend, store } = await mocked();
        backend.notify('mock', 'otrRequest', {});
        await vi.waitFor(() => expect(store.state.chats.find((c) => c.jid === PAVEL_PHONE)?.otr_state).toBe('pending'));
        await backend.request('otr', 'decline', { acc: ACC, jid: PAVEL_PHONE });
        await vi.waitFor(() => expect(store.state.chats.find((c) => c.jid === PAVEL_PHONE)).toBeUndefined());
        await backend.stop();
    });
});

describe('the one Start secret chat (the user, 2026-11-02)', () => {
    const START = 'Start secret chat';
    const OTR = 'OTR secret chat';
    const DIRECT = 'Telegram-style secret chat';
    const TELEGRAM = 'Telegram secret chat';
    const TG_PEER = '100200300@telegram.example';
    const start = (store: Store, row: ChatEntry) => menuItems('chat-header', { acc: ACC, chat: row }, store).find((i) => i.label === START)!;
    const kinds = (store: Store, row: ChatEntry) =>
        start(store, row).context!.map((c) => ({ label: c.label, disabled: !!c.disabled, checked: !!c.checked, subtitle: c.subtitle ?? '' }));
    const open = (label: string, subtitle = '', checked = false) => ({ label, disabled: false, checked, subtitle });
    const shut = (label: string, subtitle: string) => ({ label, disabled: true, checked: false, subtitle });

    /** A world with Expert settings' "Allow foreign E2EE in XMPP" on, as these tests had it before the switch. */
    async function allowed(rows: ChatEntry[]) {
        const w = await world(rows);
        w.store.settings.set(SECRET_FOREIGN_MTPROTO, '1');
        return w;
    }

    /** What a tap on the entry asked of libtacky first. */
    async function tapAsks(over: Partial<ChatEntry>, allow = true): Promise<string> {
        const { transport, store } = await (allow ? allowed : world)([chatRow({ jid: PEER, name: 'Romeo', source: 'roster', presence: 'available', ...over })]);
        start(store, store.state.chats.find((c) => c.jid === PEER)!).run();
        await flush();
        if (transport.calls('otr', 'resources').length) return 'otr';
        if (transport.calls('mtproto', 'devices').length) return 'mtproto';
        if (transport.calls('mtproto', 'start').length) return 'telegram';
        return 'nothing';
    }

    it('is one entry wherever any kind could be started', async () => {
        const { store } = await allowed([contact(), chatRow({ jid: 'juliet@example.net', name: 'Juliet', presence: 'available', mtproto_direct_capable: true })]);
        const juliet = store.state.chats.find((c) => c.jid === 'juliet@example.net')!;
        for (const items of [
            menuItems('chat-header', { acc: ACC, chat: juliet }, store),
            menuItems('chat-row', { acc: ACC, chat: juliet }, store),
            menuItems('contact-info', { acc: ACC, jid: juliet.jid, chat: juliet, kind: 'contact', address: juliet.jid }, store),
        ]) {
            expect(items.map((i) => i.label).filter((l) => /secret chat/i.test(l))).toEqual([START]);
        }
    });

    it('taps into OTR when it is announced, by caps or by the whitespace tag, whatever else is', async () => {
        expect(await tapAsks({ otr_capable: true })).toBe('otr');
        expect(await tapAsks({ otr_capable: true, mtproto_direct_capable: true })).toBe('otr');
        expect(await tapAsks({ otr_tagged: true, mtproto_direct_capable: true })).toBe('otr');
    });

    it('taps into the Telegram-style chat when only it is announced, and into a Telegram one on a Telegram contact', async () => {
        expect(await tapAsks({ mtproto_direct_capable: true })).toBe('mtproto');
        expect(await tapAsks({ mtproto_capable: true })).toBe('telegram');
    });

    it('is inactive on a contact who announces nothing, and a tap starts nothing; its menu says why for each kind', async () => {
        expect(await tapAsks({})).toBe('nothing');
        const { store } = await allowed([chatRow({ jid: PEER, name: 'Romeo', presence: 'available' })]);
        const row = store.state.chats.find((c) => c.jid === PEER)!;
        expect(start(store, row)).toMatchObject({ inactive: true, subtitle: 'Not available' });
        expect(kinds(store, row)).toEqual([
            shut(OTR, 'No device of theirs announces it'),
            shut(DIRECT, 'No device of theirs takes it'),
            shut(TELEGRAM, 'Only with Telegram contacts'),
        ]);
    });

    it('lists every kind on its own menu, the tap one checked and what they cannot take greyed with the reason', async () => {
        const { store } = await allowed([
            chatRow({ jid: PEER, name: 'Romeo', presence: 'available', mtproto_direct_capable: true }),
            chatRow({ jid: 'juliet@example.net', name: 'Juliet', presence: 'available', otr_capable: true }),
            chatRow({ jid: 'mira@example.net', name: 'Mira', presence: '', otr_tagged: true }),
            chatRow({ jid: TG_PEER, name: 'Mari', presence: 'available', mtproto_capable: true }),
        ]);
        const row = (jid: string) => store.state.chats.find((c) => c.jid === jid)!;
        expect(start(store, row(PEER)).inactive).toBeUndefined();
        expect(kinds(store, row(PEER))).toEqual([
            shut(OTR, 'No device of theirs announces it'),
            open(DIRECT, 'Experimental', true),
            shut(TELEGRAM, 'Only with Telegram contacts'),
        ]);
        expect(kinds(store, row('juliet@example.net'))).toEqual([
            open(OTR, '', true),
            shut(DIRECT, 'No device of theirs takes it'),
            shut(TELEGRAM, 'Only with Telegram contacts'),
        ]);
        expect(kinds(store, row('mira@example.net'))).toEqual([
            shut(OTR, 'No device of theirs is online'),
            shut(DIRECT, 'No device of theirs takes it'),
            shut(TELEGRAM, 'Only with Telegram contacts'),
        ]);
        // A Telegram contact: their gateway's secret chat, and neither XMPP kind.
        expect(kinds(store, row(TG_PEER))).toEqual([shut(OTR, 'Not through a gateway'), shut(DIRECT, 'Not through a gateway'), open(TELEGRAM, '', true)]);
    });

    it('says the MTProto kinds are not in the browser build', async () => {
        const { store } = await allowed([
            chatRow({ jid: PEER, name: 'Romeo', presence: 'available', otr_capable: true, mtproto_direct_capable: true }),
            chatRow({ jid: TG_PEER, name: 'Mari', presence: 'available', mtproto_capable: true }),
        ]);
        // The worker transport says so (Transport.browser); the mock's `?browser` too.
        Object.defineProperty(store.backend, 'browser', { value: true });
        const row = (jid: string) => store.state.chats.find((c) => c.jid === jid)!;
        expect(kinds(store, row(PEER))).toEqual([
            open(OTR, '', true),
            shut(DIRECT, 'Not available in the browser'),
            shut(TELEGRAM, 'Not available in the browser'),
        ]);
        // A Telegram contact there has no kind at all: the entry is inactive.
        expect(start(store, row(TG_PEER)).inactive).toBe(true);
        expect(kinds(store, row(TG_PEER))).toEqual([
            shut(OTR, 'Not through a gateway'),
            shut(DIRECT, 'Not available in the browser'),
            shut(TELEGRAM, 'Not available in the browser'),
        ]);
    });

    it('starts the kind picked on its own menu, not the one a tap would', async () => {
        const { transport, store } = await allowed([chatRow({ jid: PEER, name: 'Romeo', presence: 'available', otr_capable: true, mtproto_direct_capable: true })]);
        start(store, store.state.chats.find((c) => c.jid === PEER)!)
            .context!.find((c) => c.label === DIRECT)!
            .run();
        await flush();
        expect(transport.calls('mtproto', 'devices').map(([a]) => a)).toEqual([{ acc: ACC, jid: PEER }]);
        expect(transport.calls('otr', 'resources')).toEqual([]);
    });
    it('leaves the Telegram-style kind out while Expert settings do not allow it (off by default)', async () => {
        expect(await tapAsks({ mtproto_direct_capable: true }, false)).toBe('nothing');
        expect(await tapAsks({ otr_capable: true, mtproto_direct_capable: true }, false)).toBe('otr');
        const { store } = await world([chatRow({ jid: PEER, name: 'Romeo', presence: 'available', mtproto_direct_capable: true })]);
        const row = store.state.chats.find((c) => c.jid === PEER)!;
        expect(start(store, row)).toMatchObject({ inactive: true });
        expect(kinds(store, row)).toEqual([shut(OTR, 'No device of theirs announces it'), shut(TELEGRAM, 'Only with Telegram contacts')]);
    });

    it('offers no MTProto kind once Expert settings turn Telegram secret chats off, without a restart (mtproto_enabled 0)', async () => {
        const { store } = await allowed([
            chatRow({ jid: PEER, name: 'Romeo', presence: 'available', otr_capable: true, mtproto_direct_capable: true }),
            chatRow({ jid: TG_PEER, name: 'Mari', presence: 'available', mtproto_capable: true }),
        ]);
        const row = (jid: string) => store.state.chats.find((c) => c.jid === jid)!;
        expect(kinds(store, row(TG_PEER)).map((k) => k.label)).toContain(TELEGRAM);
        store.settings.set(MTPROTO_ENABLED, '0');
        // The rows still say capable; the switch alone takes the kinds away.
        expect(row(TG_PEER).mtproto_capable).toBe(true);
        expect(kinds(store, row(PEER))).toEqual([open(OTR, '', true)]);
        expect(padlockStarters(store, ACC, row(PEER)).map((i) => i.label)).toEqual(['Start secret chat (OTR)…']);
        // A Telegram contact, whom OTR does not reach: no entry at all, no padlock starter.
        expect(menuItems('chat-header', { acc: ACC, chat: row(TG_PEER) }, store).find((i) => i.label === START)).toBeUndefined();
        expect(padlockStarters(store, ACC, row(TG_PEER))).toEqual([]);
        store.settings.set(MTPROTO_ENABLED, '1');
        expect(kinds(store, row(TG_PEER))).toEqual([shut(OTR, 'Not through a gateway'), shut(DIRECT, 'Not through a gateway'), open(TELEGRAM, '', true)]);
    });
});

describe('files and a secret chat (audit 2026-11-02 UI3-3)', () => {
    it('sends no file or album into one: no upload slot is asked for, so no plaintext copy goes up', async () => {
        const { transport, store } = await world();
        const toast = vi.spyOn(store.ui, 'toast');
        void store.openChat(CHAT, ACC);
        await flush();
        expect(store.state.openChat).toBe(CHAT);
        const a = new File(['a'], 'a.txt', { type: 'text/plain' });
        const b = new File(['b'], 'b.txt', { type: 'text/plain' });
        store.sendFile([a]);
        store.sendAlbum([a, b], 'two');
        await flush();
        expect(transport.calls('message', 'upload_slot')).toEqual([]);
        expect(transport.calls('message', 'send_file')).toEqual([]);
        expect(transport.calls('message', 'send_album')).toEqual([]);
        expect(store.state.uploads).toEqual([]);
        expect(toast).toHaveBeenCalledWith('A secret chat carries text only.', 5000);
    });
});

/*
 * The padlock's starters (the user, 2026-11-04): a Telegram contact gets
 * "Start secret chat…"; an XMPP contact "Start secret chat (OTR)…" when a
 * device announces OTR, and "Start secret chat (MTProto)…" when one takes
 * the direct mode and Expert settings allow it; nothing else for anyone.
 */
describe("the padlock's secret chat starters", () => {
    const TG_PEER = '100200300@telegram.example';
    const rows = () => [
        chatRow({ jid: PEER, name: 'Romeo', presence: 'available', otr_capable: true, mtproto_direct_capable: true }),
        chatRow({ jid: 'mira@example.net', name: 'Mira', presence: '', otr_tagged: true }),
        chatRow({ jid: 'reed@example.net', name: 'Reed', presence: 'available' }),
        chatRow({ jid: 'juliet@example.net', name: 'Juliet', presence: 'available', mtproto_direct_capable: true }),
        chatRow({ jid: TG_PEER, name: 'Mari', presence: 'available', mtproto_capable: true }),
        chatRow({ jid: 'room@conference.example.net', name: 'Room', groupchat: true, kind: 'muc' }),
    ];
    const starters = (store: Store, jid: string) =>
        padlockStarters(store, ACC, store.state.chats.find((c) => c.jid === jid)!).map((i) => [i.label, !!i.disabled, i.subtitle ?? '']);

    it('by chat kind, with the switch off', async () => {
        const { store } = await world(rows());
        expect(starters(store, TG_PEER)).toEqual([['Start secret chat…', false, '']]);
        expect(starters(store, PEER)).toEqual([['Start secret chat (OTR)…', false, '']]);
        expect(starters(store, 'mira@example.net')).toEqual([['Start secret chat (OTR)…', true, 'No device of theirs is online']]);
        expect(starters(store, 'reed@example.net')).toEqual([]);
        expect(starters(store, 'juliet@example.net')).toEqual([]);
        expect(starters(store, 'room@conference.example.net')).toEqual([]);
        expect(starters(store, CHAT)).toEqual([]);
    });

    it('by chat kind, with the switch on', async () => {
        const { store } = await world(rows());
        store.settings.set(SECRET_FOREIGN_MTPROTO, '1');
        expect(starters(store, TG_PEER)).toEqual([['Start secret chat…', false, '']]);
        expect(starters(store, PEER)).toEqual([
            ['Start secret chat (OTR)…', false, ''],
            ['Start secret chat (MTProto)…', false, ''],
        ]);
        expect(starters(store, 'juliet@example.net')).toEqual([['Start secret chat (MTProto)…', false, '']]);
        expect(starters(store, 'reed@example.net')).toEqual([]);
    });

    it("greys the Telegram one when the gateway does not relay them, and has no MTProto in the browser", async () => {
        const { store } = await world(rows());
        store.settings.set(SECRET_FOREIGN_MTPROTO, '1');
        Object.defineProperty(store.backend, 'browser', { value: true });
        expect(starters(store, TG_PEER)).toEqual([['Start secret chat…', true, 'Not available in the browser']]);
        expect(starters(store, PEER)).toEqual([['Start secret chat (OTR)…', false, '']]);
    });

    it('each starts its own kind', async () => {
        const { transport, store } = await world(rows());
        store.settings.set(SECRET_FOREIGN_MTPROTO, '1');
        const row = (jid: string) => store.state.chats.find((c) => c.jid === jid)!;
        const [otr, direct] = padlockStarters(store, ACC, row(PEER));
        otr!.run();
        await flush();
        expect(transport.calls('otr', 'resources').length).toBe(1);
        direct!.run();
        await flush();
        expect(transport.calls('mtproto', 'devices').map(([a]) => a)).toEqual([{ acc: ACC, jid: PEER }]);
        padlockStarters(store, ACC, row(TG_PEER))[0]!.run();
        await flush();
        expect(transport.calls('mtproto', 'start').map(([a]) => a)).toEqual([{ acc: ACC, jid: TG_PEER }]);
    });
});
