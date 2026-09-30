// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { JsonValue } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import type { ChatEntry } from '../src/protocol/model.js';
import {
    SecretChats,
    composerRule,
    decodeState,
    encryptedLabel,
    fingerprintGroups,
    resourceOf,
    rowTone,
    secretChats,
    smpResultText,
    stateLabel,
    stateTone,
    trustLabel,
} from '../src/state/secret-chats.js';
import { Store } from '../src/state/store.js';
import { menuItems } from '../src/views/menus.js';
import { canStartSecretChat, startSecretChat } from '../src/views/secret-chat-flow.js';
import type { AimSecretChatBar } from '../src/views/secret-chat-bar.js';
import type { AimSecretChatSmp } from '../src/views/secret-chat-smp.js';
import type { AimSecretChatFingerprints } from '../src/views/secret-chat-fingerprints.js';
import type { AimSecretChatStart } from '../src/views/secret-chat-start.js';
import type { AimChatList } from '../src/views/chat-list.js';
import '../src/views/features.js';
import '../src/views/chat-list.js';
import '../src/views/secret-chat-actions.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';
const PEER = 'pavel@another.im/phone';
const FP = '7A3F0B1C9E2D4F601B5C8A7D3E9F2C416D0A8B5E';

function entry(over: Partial<ChatEntry> = {}): ChatEntry {
    return {
        jid: PEER,
        name: 'Pavel',
        kind: 'secret',
        source: 'free',
        groupchat: false,
        autojoin: false,
        last_activity: 1,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        otr_state: 'encrypted',
        otr_trust: 'untrusted',
        ...over,
    };
}

async function setup() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    void store.begin();
    transport.sent = [];
    return { transport, store };
}

async function mount<T extends HTMLElement>(el: T): Promise<T> {
    document.body.appendChild(el);
    await (el as HTMLElement & { updateComplete?: Promise<unknown> }).updateComplete;
    return el;
}

// -- the pure rules --------------------------------------------------------

describe('the secret chat rules', () => {
    it('decodes <State> and a chat-list row alike, refusing words it does not know', () => {
        expect(decodeState({ state: 'encrypted', fingerprint: FP, emoji: '🐶 🐱 🦁 🐎 🦄 🐷 🐘', trust: 'verified', ssid: 'abc' })).toEqual({
            state: 'encrypted',
            fingerprint: FP,
            emoji: '🐶 🐱 🦁 🐎 🦄 🐷 🐘',
            trust: 'verified',
            ssid: 'abc',
            known: true,
        });
        expect(decodeState({ otr_state: 'awaiting', otr_trust: 'untrusted' }, false)).toMatchObject({
            state: 'awaiting',
            trust: 'untrusted',
            known: false,
        });
        expect(decodeState({ state: 'weird', trust: 'maybe' })).toMatchObject({ state: 'plaintext', trust: 'untrusted', emoji: '' });
    });

    it('words and colours each state', () => {
        const s = (state: string, trust = 'untrusted') => decodeState({ state, trust });
        expect(stateLabel(s('awaiting'))).toBe('Waiting for the other side');
        expect(stateLabel(s('encrypted'))).toBe('Encrypted, not verified');
        expect(stateLabel(s('encrypted', 'verified'))).toBe('Encrypted, verified');
        expect(stateLabel(s('finished'))).toBe('Ended');
        expect(stateLabel(s('plaintext'))).toBe('Not encrypted');
        // The strip's own line once encrypted, and the verdict beside it.
        expect(encryptedLabel({ emoji: '🐶 🐱 🦁 🐎 🦄 🐷 🐘' })).toBe('Encrypted (OTRv3) · 🐶 🐱 🦁 🐎 🦄 🐷 🐘');
        expect(encryptedLabel({ emoji: '' })).toBe('Encrypted (OTRv3)');
        expect(trustLabel('verified')).toBe('Verified');
        expect(trustLabel('untrusted')).toBe('Not verified');
        expect(['awaiting', 'encrypted', 'finished', 'plaintext'].map((x) => stateTone(s(x)))).toEqual([
            'awaiting',
            'encrypted',
            'finished',
            'plain',
        ]);
        expect(stateTone(s('encrypted', 'verified'))).toBe('verified');
        expect(rowTone(entry({ otr_state: 'finished' }))).toBe('finished');
        expect(rowTone(entry({ otr_trust: 'verified' }))).toBe('verified');
    });

    it('gates the composer: only an encrypted secret chat may send, and ordinary chats are never gated', () => {
        const s = (state: string) => decodeState({ state });
        expect(composerRule(entry(), s('encrypted'))).toEqual({ disabled: false, reason: '' });
        expect(composerRule(entry(), s('awaiting'))).toEqual({
            disabled: true,
            reason: 'Waiting for phone to accept the secret chat…',
        });
        expect(composerRule(entry(), s('finished'))).toMatchObject({ disabled: true, reason: expect.stringMatching(/ended/) });
        expect(composerRule(entry(), s('plaintext'))).toMatchObject({ disabled: true });
        expect(composerRule(entry({ kind: 'chat', jid: 'pavel@another.im' }), s('finished'))).toEqual({ disabled: false, reason: '' });
        expect(composerRule(null, s('awaiting')).disabled).toBe(false);
    });

    it('splits a fingerprint into five groups of eight, whatever spacing it came with', () => {
        expect(fingerprintGroups('7A3F0B1C 9E2D4F60 1B5C8A7D 3E9F2C41 6D0A8B5E')).toEqual([
            '7A3F0B1C',
            '9E2D4F60',
            '1B5C8A7D',
            '3E9F2C41',
            '6D0A8B5E',
        ]);
        expect(fingerprintGroups(FP)).toHaveLength(5);
        expect(fingerprintGroups('')).toEqual([]);
    });

    it('names the resource and words an SMP outcome', () => {
        expect(resourceOf(PEER)).toBe('phone');
        expect(resourceOf('pavel@another.im')).toBe('');
        expect(smpResultText('succeeded', 'phone')).toMatch(/verified/);
        expect(smpResultText('failed', 'phone')).toMatch(/did not match/);
        expect(smpResultText('aborted', 'phone')).toMatch(/cancelled/);
    });

    it('offers Start secret chat for a 1:1 only', () => {
        expect(canStartSecretChat(entry({ kind: 'chat', jid: 'pavel@another.im' }))).toBe(true);
        expect(canStartSecretChat(entry({ kind: undefined, jid: 'pavel@another.im' }))).toBe(true);
        expect(canStartSecretChat(entry())).toBe(false);
        expect(canStartSecretChat(entry({ kind: 'muc', groupchat: true, jid: 'r@conf.x' }))).toBe(false);
        expect(canStartSecretChat(null)).toBe(false);
    });
});

// -- the controller --------------------------------------------------------

describe('SecretChats', () => {
    it('pulls otr state once when a secret chat opens, and the row stands in until it answers', async () => {
        const { transport, store } = await setup();
        const sc = new SecretChats(store);
        expect(sc.stateOf(ACC, PEER, entry({ otr_state: 'awaiting' }))).toMatchObject({ state: 'awaiting', known: false });
        sc.open(ACC, PEER);
        sc.open(ACC, PEER);
        expect(transport.calls('otr', 'state')).toEqual([[{ acc: ACC, jid: PEER }, expect.any(Number)]]);
        transport.answer('otr', 'state', { state: 'encrypted', fingerprint: FP, trust: 'untrusted', ssid: 's1' });
        await flush();
        expect(sc.stateOf(ACC, PEER)).toEqual({ state: 'encrypted', fingerprint: FP, emoji: '', trust: 'untrusted', ssid: 's1', known: true });
        // A new connection means new sessions: the next open asks again.
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        sc.open(ACC, PEER);
        expect(transport.calls('otr', 'state')).toHaveLength(2);
    });

    it('follows <State>, <Ended> and <Error> for the JID they name', async () => {
        const { transport, store } = await setup();
        const sc = new SecretChats(store);
        let ticks = 0;
        sc.subscribe(() => ticks++);
        transport.event('otr', 'State', { acc: ACC, jid: PEER, state: 'awaiting', fingerprint: '', trust: 'untrusted' });
        expect(sc.stateOf(ACC, PEER).state).toBe('awaiting');
        transport.event('otr', 'State', { acc: ACC, jid: PEER, state: 'encrypted', fingerprint: FP, trust: 'untrusted' });
        expect(sc.stateOf(ACC, PEER)).toMatchObject({ state: 'encrypted', fingerprint: FP });
        expect(sc.stateOf(ACC, 'other@x/r').state).toBe('plaintext');
        transport.event('otr', 'Ended', { acc: ACC, jid: PEER, by: 'peer' });
        expect(sc.stateOf(ACC, PEER).state).toBe('finished');
        expect(sc.noticeOf(ACC, PEER)).toEqual({ kind: 'ended', text: 'phone ended the secret chat.' });
        sc.dismissNotice(ACC, PEER);
        expect(sc.noticeOf(ACC, PEER)).toBeNull();
        transport.event('otr', 'Error', { acc: ACC, jid: PEER, text: 'bad MAC' });
        expect(sc.noticeOf(ACC, PEER)).toEqual({ kind: 'error', text: 'bad MAC' });
        // Ending it ourselves leaves no notice: we know.
        transport.event('otr', 'State', { acc: ACC, jid: PEER, state: 'encrypted', fingerprint: FP, trust: 'untrusted' });
        expect(sc.noticeOf(ACC, PEER)).toBeNull();
        transport.event('otr', 'Ended', { acc: ACC, jid: PEER, by: 'us' });
        expect(sc.noticeOf(ACC, PEER)).toBeNull();
        expect(ticks).toBeGreaterThan(4);
    });

    it('runs our SMP: smpStart with and without a question, then the result, then Abort', async () => {
        const { transport, store } = await setup();
        const sc = new SecretChats(store);
        void sc.smpStart(ACC, PEER, 'duck', 'What bird?');
        expect(transport.calls('otr', 'smp_start').at(-1)![0]).toEqual({ acc: ACC, jid: PEER, secret: 'duck', question: 'What bird?' });
        expect(sc.smpOf(ACC, PEER)).toEqual({ kind: 'running', question: 'What bird?', initiator: true });
        transport.answer('otr', 'smp_start', null);
        transport.event('otr', 'SmpResult', { acc: ACC, jid: PEER, result: 'succeeded' });
        expect(sc.smpOf(ACC, PEER)).toEqual({ kind: 'result', result: 'succeeded' });
        // Success verifies the fingerprint on the module's side; say so at once.
        expect(sc.stateOf(ACC, PEER).trust).toBe('verified');
        sc.clearSmp(ACC, PEER);
        expect(sc.smpOf(ACC, PEER)).toEqual({ kind: 'idle' });

        void sc.smpStart(ACC, PEER, 'shared');
        expect(transport.calls('otr', 'smp_start').at(-1)![0]).toEqual({ acc: ACC, jid: PEER, secret: 'shared' });
        void sc.smpAbort(ACC, PEER);
        expect(transport.calls('otr', 'smp_abort')).toHaveLength(1);
        expect(sc.smpOf(ACC, PEER)).toEqual({ kind: 'result', result: 'aborted' });
    });

    it('takes the peer\'s SMP: <SmpRequest> asks, smpAnswer runs, a failure is reported', async () => {
        const { transport, store } = await setup();
        const sc = new SecretChats(store);
        transport.event('otr', 'SmpRequest', { acc: ACC, jid: PEER, question: 'Where did we meet?' });
        expect(sc.smpOf(ACC, PEER)).toEqual({ kind: 'asked', question: 'Where did we meet?' });
        void sc.smpAnswer(ACC, PEER, 'Tallinn');
        expect(transport.calls('otr', 'smp_answer')[0]![0]).toEqual({ acc: ACC, jid: PEER, secret: 'Tallinn' });
        expect(sc.smpOf(ACC, PEER)).toEqual({ kind: 'running', question: 'Where did we meet?', initiator: false });
        transport.event('otr', 'SmpResult', { acc: ACC, jid: PEER, result: 'failed' });
        expect(sc.smpOf(ACC, PEER)).toEqual({ kind: 'result', result: 'failed' });
        // A refusal puts the question back.
        transport.event('otr', 'SmpRequest', { acc: ACC, jid: PEER, question: '' });
        void sc.smpAnswer(ACC, PEER, 'x').catch(() => undefined);
        transport.fail('otr', 'smp_answer', 'not encrypted');
        await flush();
        expect(sc.smpOf(ACC, PEER)).toEqual({ kind: 'asked', question: '' });
        // The session ending takes the exchange with it.
        transport.event('otr', 'Ended', { acc: ACC, jid: PEER, by: 'peer' });
        expect(sc.smpOf(ACC, PEER)).toEqual({ kind: 'idle' });
    });

    it('verifies by hand with value 1/0, optimistically, and rolls back a refusal', async () => {
        const { transport, store } = await setup();
        const sc = new SecretChats(store);
        transport.event('otr', 'State', { acc: ACC, jid: PEER, state: 'encrypted', fingerprint: FP, trust: 'untrusted' });
        void sc.verify(ACC, PEER, true);
        expect(transport.calls('otr', 'verify')[0]![0]).toEqual({ acc: ACC, jid: PEER, value: 1 });
        expect(sc.stateOf(ACC, PEER).trust).toBe('verified');
        transport.answer('otr', 'verify', null);
        await flush();
        void sc.verify(ACC, PEER, false).catch(() => undefined);
        expect(transport.calls('otr', 'verify')[1]![0]).toEqual({ acc: ACC, jid: PEER, value: 0 });
        transport.fail('otr', 'verify', 'no such session');
        await flush();
        expect(sc.stateOf(ACC, PEER).trust).toBe('verified');
    });

    it('starts, ends and forgets as requests, and lists resources', async () => {
        const { transport, store } = await setup();
        const sc = new SecretChats(store);
        void sc.start(ACC, PEER);
        void sc.end(ACC, PEER);
        const forgotten = sc.forget(ACC, PEER);
        expect(transport.calls('otr', 'start')[0]![0]).toEqual({ acc: ACC, jid: PEER });
        expect(transport.calls('otr', 'end')[0]![0]).toEqual({ acc: ACC, jid: PEER });
        expect(transport.calls('otr', 'forget')[0]![0]).toEqual({ acc: ACC, jid: PEER });
        transport.event('otr', 'State', { acc: ACC, jid: PEER, state: 'finished', fingerprint: FP, trust: 'untrusted' });
        transport.answer('otr', 'forget', null);
        await forgotten;
        expect(sc.stateOf(ACC, PEER).known).toBe(false);
        const listed = sc.resources(ACC, 'pavel@another.im');
        expect(transport.calls('otr', 'resources')[0]![0]).toEqual({ acc: ACC, jid: 'pavel@another.im' });
        transport.answer('otr', 'resources', ['pavel@another.im/phone', 'pavel@another.im', 'pavel@another.im/laptop']);
        await expect(listed).resolves.toEqual(['pavel@another.im/phone', 'pavel@another.im/laptop']);
        expect(sc.ownFingerprint(ACC)).toBe('');
        sc.ownFingerprint(ACC);
        expect(transport.calls('otr', 'fingerprint')).toEqual([[{ acc: ACC }, expect.any(Number)]]);
        transport.answer('otr', 'fingerprint', FP);
        await flush();
        expect(sc.ownFingerprint(ACC)).toBe(FP);
        expect(secretChats(store)).toBe(secretChats(store));
    });
});

// -- the start flow ----------------------------------------------------------

describe('startSecretChat', () => {
    it('explains when nobody is online', async () => {
        const { transport, store } = await setup();
        const done = startSecretChat(store, ACC, 'pavel@another.im');
        transport.answer('otr', 'resources', []);
        await flush();
        expect(store.ui.state.dialog).toMatchObject({ type: 'confirm', title: 'Nobody online' });
        (store.ui.state.dialog as { resolve: (ok: boolean) => void }).resolve(true);
        await done;
        expect(transport.calls('otr', 'start')).toHaveLength(0);
    });

    it('goes straight in with one resource and opens the chat', async () => {
        const { transport, store } = await setup();
        const done = startSecretChat(store, ACC, 'pavel@another.im');
        transport.answer('otr', 'resources', [PEER]);
        await flush();
        expect(transport.calls('otr', 'start')[0]![0]).toEqual({ acc: ACC, jid: PEER });
        transport.answer('otr', 'start', null);
        await done;
        expect(store.state.openChat).toBe(PEER);
    });

    it('opens the picker with several, and a pick is otr start with that one', async () => {
        const { transport, store } = await setup();
        const done = startSecretChat(store, ACC, 'pavel@another.im');
        transport.answer('otr', 'resources', [PEER, 'pavel@another.im/laptop']);
        await done;
        const sheet = store.ui.state.sheets.at(-1)!;
        expect(sheet).toMatchObject({ kind: 'secret-chat-start', props: { acc: ACC, jid: 'pavel@another.im' } });
        const el = document.createElement('aim-secret-chat-start') as AimSecretChatStart;
        el.store = store;
        el.acc = ACC;
        el.jid = 'pavel@another.im';
        el.resources = sheet.props.resources as string[];
        await mount(el);
        const rows = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('button.resource')];
        expect(rows.map((r) => r.querySelector('strong')!.textContent)).toEqual(['phone', 'laptop']);
        rows[1]!.click();
        expect(transport.calls('otr', 'start')[0]![0]).toEqual({ acc: ACC, jid: 'pavel@another.im/laptop' });
        el.remove();
    });

    it('is on a contact\'s row and header menus, and a secret chat gets its own verbs', async () => {
        const { store } = await setup();
        const contact = entry({ kind: 'chat', jid: 'pavel@another.im' });
        expect(menuItems('chat-header', { acc: ACC, chat: contact }, store).map((i) => i.label)).toContain('Start secret chat');
        expect(menuItems('chat-row', { acc: ACC, chat: contact }, store).map((i) => i.label)).toContain('Start secret chat');
        const room = entry({ kind: 'muc', groupchat: true, jid: 'r@conf.x' });
        expect(menuItems('chat-row', { acc: ACC, chat: room }, store).map((i) => i.label)).not.toContain('Start secret chat');
        const secret = menuItems('chat-header', { acc: ACC, chat: entry() }, store).map((i) => i.label);
        expect(secret).toEqual(expect.arrayContaining(['Verify…', 'Fingerprints…', 'End secret chat…']));
        expect(secret).not.toContain('Start secret chat');
        const ended = menuItems('chat-row', { acc: ACC, chat: entry({ otr_state: 'finished' }) }, store).map((i) => i.label);
        expect(ended).toContain('Forget secret chat…');
        expect(ended).not.toContain('Verify…');
        expect(ended).not.toContain('End secret chat…');
    });
});

// -- the views -----------------------------------------------------------------

describe('<aim-chat-list> with a secret chat', () => {
    it('draws the lock badge, the resource under the name and the state colour', async () => {
        const el = (await mount(document.createElement('aim-chat-list'))) as AimChatList;
        el.chats = [entry(), entry({ jid: 'pavel@another.im/laptop', otr_state: 'awaiting' }), entry({ jid: 'mira@example.org/desk', otr_state: 'finished' })];
        await el.updateComplete;
        const rows = [...el.shadowRoot!.querySelectorAll('li')];
        expect(rows).toHaveLength(3);
        expect(rows[0]!.querySelector('.kind--secret')!.textContent!.trim()).toBe('Secret');
        expect(rows[0]!.querySelector('.preview')!.textContent!.trim()).toBe('phone');
        expect(rows[0]!.querySelector('.name')!.classList.contains('name--encrypted')).toBe(true);
        expect(rows[1]!.querySelector('.name')!.classList.contains('name--awaiting')).toBe(true);
        expect(rows[2]!.querySelector('.name')!.classList.contains('name--finished')).toBe(true);
        el.remove();
    });
});

describe('<aim-secret-chat-bar>', () => {
    async function bar(chat: ChatEntry) {
        const { transport, store } = await setup();
        const el = document.createElement('aim-secret-chat-bar') as AimSecretChatBar;
        el.store = store;
        el.acc = ACC;
        el.chat = chat;
        await mount(el);
        const q = (sel: string) => el.shadowRoot!.querySelector<HTMLElement>(sel);
        const labels = () => [...el.shadowRoot!.querySelectorAll('.verbs button')].map((b) => b.textContent!.trim());
        return { transport, store, el, q, labels };
    }

    it('draws nothing for an ordinary chat, and pulls the state for a secret one', async () => {
        const plain = await bar(entry({ kind: 'chat', jid: 'pavel@another.im' }));
        expect(plain.el.shadowRoot!.querySelector('.bar')).toBeNull();
        expect(plain.transport.calls('otr', 'state')).toHaveLength(0);
        plain.el.remove();
        const secret = await bar(entry({ otr_state: 'awaiting' }));
        expect(secret.transport.calls('otr', 'state')).toEqual([[{ acc: ACC, jid: PEER }, expect.any(Number)]]);
        expect(secret.q('.state')!.textContent!.trim()).toBe('Waiting for the other side');
        expect(secret.q('.state--awaiting')).not.toBeNull();
        expect(secret.labels()).toEqual(['End secret chat']);
        secret.el.remove();
    });

    it('says Encrypted (OTRv3) with the key\'s emoji and Not verified, offers Verify and Fingerprints until verified, then End alone; Forget once ended; shows the peer ending it', async () => {
        const { transport, store, el, q, labels } = await bar(entry());
        transport.answer('otr', 'state', { state: 'encrypted', fingerprint: FP, emoji: '🐶 🐱 🦁 🐎 🦄 🐷 🐘', trust: 'untrusted', ssid: 's' });
        await flush();
        await el.updateComplete;
        expect(q('.state--encrypted .label')!.textContent!.trim()).toBe('Encrypted (OTRv3) · 🐶 🐱 🦁 🐎 🦄 🐷 🐘');
        expect(q('.state .trust--untrusted')!.textContent!.trim()).toBe('Not verified');
        expect(labels()).toEqual(['Verify', 'Fingerprints', 'End secret chat']);
        q('.verify')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'secret-chat-smp', props: { acc: ACC, jid: PEER, mode: 'start' } });
        q('.fingerprints')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'secret-chat-fingerprints', props: { acc: ACC, jid: PEER } });
        // Verified: the verdict changes colour, the emoji stay, End is all that is left.
        transport.event('otr', 'State', { acc: ACC, jid: PEER, state: 'encrypted', fingerprint: FP, emoji: '🐶 🐱 🦁 🐎 🦄 🐷 🐘', trust: 'verified' });
        await el.updateComplete;
        expect(q('.state--verified .label')!.textContent!.trim()).toBe('Encrypted (OTRv3) · 🐶 🐱 🦁 🐎 🦄 🐷 🐘');
        expect(q('.state .trust--verified')!.textContent!.trim()).toBe('Verified');
        expect(q('.state .trust--untrusted')).toBeNull();
        expect(labels()).toEqual(['End secret chat']);
        // An older module without the field: the words alone.
        transport.event('otr', 'State', { acc: ACC, jid: PEER, state: 'encrypted', fingerprint: FP, trust: 'verified' });
        await el.updateComplete;
        expect(q('.state .label')!.textContent!.trim()).toBe('Encrypted (OTRv3)');
        transport.event('otr', 'Ended', { acc: ACC, jid: PEER, by: 'peer' });
        await el.updateComplete;
        expect(q('.state--finished')!.textContent!.trim()).toBe('Ended');
        expect(q('.state .trust')).toBeNull();
        expect(labels()).toEqual(['Fingerprints', 'Forget']);
        expect(q('.notice')!.textContent!.trim()).toBe('phone ended the secret chat.');
        q('.notice')!.click();
        await el.updateComplete;
        expect(q('.notice')).toBeNull();
        // End asks first; Forget too.
        el.chat = entry();
        transport.event('otr', 'State', { acc: ACC, jid: PEER, state: 'encrypted', fingerprint: FP, trust: 'verified' });
        await el.updateComplete;
        q('.end')!.click();
        expect(store.ui.state.dialog).toMatchObject({ type: 'confirm', title: 'End secret chat' });
        (store.ui.state.dialog as { resolve: (ok: boolean) => void }).resolve(true);
        await flush();
        expect(transport.calls('otr', 'end')[0]![0]).toEqual({ acc: ACC, jid: PEER });
        el.remove();
    });

    it('shows the peer\'s SMP prompt with and without a question; Answer opens the dialog, Ignore aborts', async () => {
        const { transport, store, el, q } = await bar(entry());
        transport.event('otr', 'SmpRequest', { acc: ACC, jid: PEER, question: 'What bird?' });
        await el.updateComplete;
        expect(q('.asked span')!.textContent!.trim()).toBe('phone asks you to verify: “What bird?”');
        q('.answer')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'secret-chat-smp', props: { mode: 'answer' } });
        transport.event('otr', 'SmpRequest', { acc: ACC, jid: PEER, question: '' });
        await el.updateComplete;
        expect(q('.asked span')!.textContent!.trim()).toBe('phone wants to verify you with a shared secret.');
        q('.asked .btn--quiet')!.click();
        expect(transport.calls('otr', 'smp_abort')).toHaveLength(1);
        await el.updateComplete;
        expect(q('.asked')).toBeNull();
        el.remove();
    });
});

describe('<aim-secret-chat-smp>', () => {
    async function sheet(mode: 'start' | 'answer') {
        const { transport, store } = await setup();
        const el = document.createElement('aim-secret-chat-smp') as AimSecretChatSmp;
        el.store = store;
        el.acc = ACC;
        el.jid = PEER;
        el.mode = mode;
        await mount(el);
        const q = (sel: string) => el.shadowRoot!.querySelector<HTMLElement>(sel);
        const type = (sel: string, text: string) => {
            const input = q(sel) as HTMLInputElement;
            input.value = text;
            input.dispatchEvent(new Event('input'));
        };
        return { transport, store, el, q, type };
    }

    it('asks with a question and answer, waits, and reports success', async () => {
        const { transport, el, q, type } = await sheet('start');
        expect((q('.go') as HTMLButtonElement).disabled).toBe(true);
        type('#smp-question', 'What bird?');
        type('#smp-secret', 'duck');
        await el.updateComplete;
        expect((q('.go') as HTMLButtonElement).disabled).toBe(false);
        q('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        expect(transport.calls('otr', 'smp_start')[0]![0]).toEqual({ acc: ACC, jid: PEER, secret: 'duck', question: 'What bird?' });
        await el.updateComplete;
        expect(q('.running')!.textContent).toContain('Verifying with phone');
        expect(q('.abort')).not.toBeNull();
        transport.event('otr', 'SmpResult', { acc: ACC, jid: PEER, result: 'succeeded' });
        await el.updateComplete;
        expect(q('.result--succeeded')!.textContent).toMatch(/verified/);
        expect(q('.done')).not.toBeNull();
        el.remove();
    });

    it('asks with a shared secret alone, and Abort is smpAbort', async () => {
        const { transport, el, q, type } = await sheet('start');
        (q('input[value=secret]') as HTMLInputElement).click();
        q('input[value=secret]')!.dispatchEvent(new Event('change'));
        await el.updateComplete;
        expect(q('#smp-question')).toBeNull();
        type('#smp-secret', 'rubber');
        await el.updateComplete;
        q('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        expect(transport.calls('otr', 'smp_start')[0]![0]).toEqual({ acc: ACC, jid: PEER, secret: 'rubber' });
        await el.updateComplete;
        q('.abort')!.click();
        expect(transport.calls('otr', 'smp_abort')).toHaveLength(1);
        await el.updateComplete;
        expect(q('.result--aborted')).not.toBeNull();
        el.remove();
    });

    it('answers the peer\'s question, and says when the answers did not match', async () => {
        const { transport, el, q, type } = await sheet('answer');
        transport.event('otr', 'SmpRequest', { acc: ACC, jid: PEER, question: 'Where did we meet?' });
        await el.updateComplete;
        expect(q('.question')!.textContent).toBe('Where did we meet?');
        type('#smp-secret', 'Tartu');
        await el.updateComplete;
        q('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        expect(transport.calls('otr', 'smp_answer')[0]![0]).toEqual({ acc: ACC, jid: PEER, secret: 'Tartu' });
        transport.event('otr', 'SmpResult', { acc: ACC, jid: PEER, result: 'failed' });
        await el.updateComplete;
        expect(q('.result--failed')!.textContent).toMatch(/did not match/);
        el.remove();
    });

    it('shows a refusal in the backend\'s words', async () => {
        const { transport, el, q, type } = await sheet('start');
        type('#smp-question', 'q');
        type('#smp-secret', 'a');
        await el.updateComplete;
        q('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        transport.fail('otr', 'smp_start', 'the secret chat is not encrypted');
        await flush();
        await el.updateComplete;
        expect(q('.error')!.textContent).toBe('the secret chat is not encrypted');
        expect(q('.running')).toBeNull();
        el.remove();
    });
});

describe('<aim-secret-chat-fingerprints>', () => {
    it('shows both keys in five groups, and the manual switch is otr verify', async () => {
        const { transport, store } = await setup();
        const el = document.createElement('aim-secret-chat-fingerprints') as AimSecretChatFingerprints;
        el.store = store;
        el.acc = ACC;
        el.jid = PEER;
        await mount(el);
        const q = (sel: string) => el.shadowRoot!.querySelector<HTMLElement>(sel);
        expect(q('.pending')).not.toBeNull();
        expect(transport.calls('otr', 'fingerprint')).toEqual([[{ acc: ACC }, expect.any(Number)]]);
        transport.answer('otr', 'fingerprint', '11111111 22222222 33333333 44444444 55555555');
        transport.event('otr', 'State', { acc: ACC, jid: PEER, state: 'encrypted', fingerprint: FP, trust: 'untrusted' });
        await flush();
        await el.updateComplete;
        const groups = (sel: string) => [...el.shadowRoot!.querySelectorAll(`${sel} .groups span`)].map((s) => s.textContent);
        expect(groups('.theirs')).toEqual(['7A3F0B1C', '9E2D4F60', '1B5C8A7D', '3E9F2C41', '6D0A8B5E']);
        expect(groups('.ours')).toEqual(['11111111', '22222222', '33333333', '44444444', '55555555']);
        const box = q('.verified') as HTMLInputElement;
        expect(box.checked).toBe(false);
        box.checked = true;
        box.dispatchEvent(new Event('change'));
        expect(transport.calls('otr', 'verify')[0]![0]).toEqual({ acc: ACC, jid: PEER, value: 1 });
        await el.updateComplete;
        expect((q('.verified') as HTMLInputElement).checked).toBe(true);
        el.remove();
    });
});

// -- the mock backend ------------------------------------------------------------

describe('the mock otr module', () => {
    async function boot() {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        return backend;
    }

    it('lists resources per contact and refuses a bare JID', async () => {
        const backend = await boot();
        await expect(backend.request('otr', 'resources', { acc: ACCOUNT, jid: 'pavel@another.im' })).resolves.toEqual([
            'pavel@another.im/phone',
            'pavel@another.im/laptop',
        ]);
        await expect(backend.request('otr', 'resources', { acc: ACCOUNT, jid: 'reed@example.net' })).resolves.toEqual([]);
        await expect(backend.request('otr', 'start', { acc: ACCOUNT, jid: 'pavel@another.im' })).rejects.toThrow(/full JID/);
        await backend.stop();
    });

    it('starts a secret chat as a kind secret row that becomes encrypted, verifies by SMP, ends and forgets', async () => {
        const backend = await boot();
        const items: ChatEntry[] = [];
        const states: string[] = [];
        const results: string[] = [];
        backend.on('chatlist', 'Item', (a) => items.push(a.item as unknown as ChatEntry));
        backend.on('otr', 'State', (a) => states.push(String(a.state)));
        backend.on('otr', 'SmpResult', (a) => results.push(String(a.result)));
        await backend.request('otr', 'start', { acc: ACCOUNT, jid: PEER });
        expect(items.at(-1)).toMatchObject({ jid: PEER, kind: 'secret', otr_state: 'awaiting', name: 'Pavel' });
        await new Promise((r) => setTimeout(r, 1000));
        expect(states).toEqual(['awaiting', 'encrypted']);
        const state = (await backend.request('otr', 'state', { acc: ACCOUNT, jid: PEER })) as Record<string, JsonValue>;
        expect(state.state).toBe('encrypted');
        expect(String(state.fingerprint).replace(/ /g, '')).toHaveLength(40);
        expect(String(state.emoji).split(' ')).toHaveLength(7);
        await backend.request('otr', 'smp_start', { acc: ACCOUNT, jid: PEER, secret: 'duck', question: 'q' });
        await new Promise((r) => setTimeout(r, 1300));
        expect(results).toEqual(['succeeded']);
        expect(items.at(-1)).toMatchObject({ otr_trust: 'verified' });
        await backend.request('otr', 'end', { acc: ACCOUNT, jid: PEER });
        expect(items.at(-1)).toMatchObject({ otr_state: 'finished' });
        const chats = (await backend.request('chatlist', 'get', { acc: ACCOUNT })) as ChatEntry[];
        expect(chats.some((c) => c.jid === PEER)).toBe(true);
        await backend.request('otr', 'forget', { acc: ACCOUNT, jid: PEER });
        const after = (await backend.request('chatlist', 'get', { acc: ACCOUNT })) as ChatEntry[];
        expect(after.some((c) => c.jid === PEER)).toBe(false);
        await backend.stop();
    });
});
