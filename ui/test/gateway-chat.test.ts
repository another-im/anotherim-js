// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { Backend } from '../src/protocol/backend.js';
import type { Message } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { offersRetry, retry } from '../src/views/chat-actions.js';
import { menuItems } from '../src/views/menus.js';
import { gateways } from '../src/state/gateways.js';
import { REGISTERED, encryptionGateway, gatewayCardText, gatewayChats, gatewayExplanation, gatewayFor, gatewayLine, gatewayName, gatewayOf } from '../src/state/gateway-chat.js';
import { DECIDE_MS, omemoChats } from '../src/state/omemo-chat.js';
import type { AimContactInfo } from '../src/views/contact-info.js';
import '../src/views/contact-info.js';
import '../src/views/encryption-info.js';
import '../src/views/command-sheet.js';
import { linkSession } from '../src/state/gateway-register.js';
import type { AimEncryptionInfo } from '../src/views/encryption-info.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * A 1:1 chat through a gateway (state/gateway-chat.ts) says so, naming the
 * bridge, where it would offer OMEMO (the user, 2026-10-25: "how do you
 * differ telegram gateway from matrix gateway?"): its disco identity.
 */

const ACC = 'ann@another.im';
const TG = '911323@telegram.example.org';
const MX = 'alice%matrix.org@matrix.another.im';

const service = (jid: string, type: string, name: string) => ({
    jid,
    name,
    category: 'gateway',
    type,
    features: [],
    identities: [{ category: 'gateway', type, name }],
});

const LISTED = [
    service('telegram.example.org', 'telegram', 'Telegram'),
    // mod_matrix_gw names nothing.
    service('matrix.another.im', 'matrix', ''),
    service('irc.another.im', 'irc', 'IRC'),
    service('xyz.another.im', 'xyz', ''),
];

/** `linked`: gateways of other servers the person linked the account to here. */
async function bare(linked: string[] = []) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    gatewayFor(store, ACC, 'someone@elsewhere.example');
    transport.answerSettings((k) => (k === REGISTERED && linked.length ? JSON.stringify(linked.map((d) => `${ACC} ${d}`)) : ''));
    await flush();
    transport.sent = [];
    return { transport, store };
}

describe('gatewayFor', () => {
    it('names the bridge by the listed gateway identity: Telegram, Matrix, else its name, else its domain', async () => {
        const { store } = await bare();
        gateways(store).apply(ACC, LISTED);
        const tg = gatewayFor(store, ACC, TG)!;
        expect(tg).toEqual({ jid: 'telegram.example.org', kind: 'telegram', name: 'Telegram' });
        expect(gatewayName(tg)).toBe('Telegram');
        // The padlock's words name no network (the user, 2026-10-26); the why does.
        expect(gatewayLine()).toBe('Not encrypted');
        expect(gatewayCardText(tg)).toBe('Not end-to-end encrypted: through the Telegram gateway');
        expect(gatewayExplanation(tg)).toBe(
            'Not end-to-end encrypted: the Telegram gateway at telegram.example.org reads your messages to pass them on.',
        );
        const mx = gatewayFor(store, ACC, MX)!;
        expect(gatewayName(mx)).toBe('Matrix');
        expect(gatewayExplanation(mx)).toContain('the Matrix gateway at matrix.another.im');
        expect(gatewayExplanation(mx)).toContain('the Matrix gateway at');
        expect(gatewayCardText(mx)).toBe('Not end-to-end encrypted: through the Matrix gateway');
        const irc = gatewayFor(store, ACC, 'nick@irc.another.im')!;
        expect(gatewayName(irc)).toBe('IRC');
        expect(gatewayCardText(irc)).toBe('Not end-to-end encrypted: through the IRC gateway');
        expect(gatewayExplanation(irc)).toBe(
            'Not end-to-end encrypted: the IRC gateway at irc.another.im reads your messages to pass them on.',
        );
        // A mail gateway goes by its own name.
        expect(gatewayName({ jid: 'delta.x', kind: 'smtp', name: 'Delta Chat' })).toBe('Delta Chat');
        expect(gatewayName(gatewayFor(store, ACC, 'someone@xyz.another.im')!)).toBe('xyz.another.im');
    });

    it('is nobody for a plain contact, ourselves, our server, a room member or the gateway itself', async () => {
        const { store, transport } = await bare();
        gateways(store).apply(ACC, LISTED);
        expect(gatewayFor(store, ACC, 'pavel@another.im')).toBeNull();
        expect(gatewayFor(store, ACC, ACC)).toBeNull();
        expect(gatewayFor(store, ACC, 'telegram.example.org')).toBeNull();
        expect(gatewayFor(store, ACC, 'room@telegram.example.org/nick')).toBeNull();
        // Our own server's people are never asked about.
        expect(await gatewayOf(store, ACC, 'pavel@another.im')).toBeNull();
        expect(transport.calls('disco', 'info')).toEqual([]);
    });

    it('asks a domain the server does not list, once, and keeps the answer for the session', async () => {
        const { store, transport } = await bare(['tg.example.net']);
        let told = 0;
        gatewayChats(store).subscribe(() => told++);
        const peer = '42@tg.example.net';
        // A gateway from the start, the account being linked to it; its network not known while asked.
        expect(gatewayChats(store).want(ACC, peer)).toEqual({ jid: 'tg.example.net', kind: '', name: '' });
        expect(transport.calls('disco', 'info').map(([a]) => a)).toEqual([{ acc: ACC, jid: 'tg.example.net' }]);
        transport.answer('disco', 'info', { identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }], features: [] });
        await flush();
        expect(told).toBe(1);
        expect(gatewayName(gatewayFor(store, ACC, peer)!)).toBe('Telegram');
        // Another of its users: no second question.
        expect(await gatewayOf(store, ACC, '43@tg.example.net')).toEqual({ jid: 'tg.example.net', kind: 'telegram', name: 'Telegram' });
        expect(transport.calls('disco', 'info')).toHaveLength(1);

        // A plain server: asked once too, and nobody.
        const p = gatewayOf(store, ACC, 'mira@example.org');
        transport.answer('disco', 'info', { identities: [{ category: 'server', type: 'im', name: 'ejabberd' }], features: [] });
        expect(await p).toBeNull();
        expect(await gatewayOf(store, ACC, 'olga@example.org')).toBeNull();
        expect(transport.calls('disco', 'info')).toHaveLength(2);
    });
});

describe('OmemoChats for a gateway chat', () => {
    it('reads as off whatever libtacky says, switches libtacky off once, and never turns it on', async () => {
        const { store, transport } = await bare();
        gateways(store).apply(ACC, LISTED);
        const chats = omemoChats(store);
        expect(chats.get(ACC, TG)).toMatchObject({ known: true, enabled: false, reason: 'gateway', peerSupports: 'no' });
        // libtacky had it on (its default while the peer's lists are to come).
        transport.answer('omemo', 'chat_state', { enabled: true, explicit: false, peer_supports: 'unknown', reason: 'default' });
        await flush();
        expect(transport.calls('omemo', 'set_enabled').map(([a]) => a)).toEqual([{ acc: ACC, jid: TG, value: 0 }]);
        expect(chats.get(ACC, TG).enabled).toBe(false);
        chats.setEnabled(ACC, TG, true);
        expect(transport.calls('omemo', 'set_enabled')).toHaveLength(1);
        expect(chats.get(ACC, TG).reason).toBe('gateway');
    });
});

/*
 * The first line to a contact just opened: libtacky has the chat on by
 * default while it knows nothing of the peer and parks the line under OMEMO;
 * the chat then turned out to be a gateway's, was switched off, and the line
 * failed ("encryption was turned off before it could be sent").
 */
describe('the first line of a chat not known for what it is yet', () => {
    const DEFAULT = { enabled: true, explicit: false, peer_supports: 'unknown', reason: 'default' };
    const PEER = '42@tg.example.net';
    const GATEWAY = { identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }], features: [] };

    /** A line written now: what went to the backend, in order, by the switch and the send. */
    async function writing(jid = PEER, linked: string[] = []) {
        const { store, transport } = await bare(linked);
        const chats = omemoChats(store);
        const wire = () => transport.sent.filter((f) => (f[0] === 'omemo' && f[1] === 'set_enabled') || (f[0] === 'message' && f[1] === 'send')).map((f) => `${f[1]} ${String((f[2] as { value?: unknown; body?: unknown }).value ?? (f[2] as { body?: unknown }).body)}`);
        const write = (body: string) => {
            const send = () => void store.api.messageSend(ACC, jid, body).catch(() => undefined);
            if (!chats.holdFirst(ACC, jid, send)) send();
        };
        return { store, transport, chats, wire, write };
    }

    it('waits, no padlock drawn, till our server has said which gateways it has, and goes after the switch; the next in their order', async () => {
        const w = await writing(TG);
        w.write('one');
        w.transport.answer('omemo', 'chat_state', DEFAULT);
        await flush();
        // Nothing is claimed of the chat, so nothing written can be taken for encrypted.
        expect(w.chats.get(ACC, TG).known).toBe(false);
        w.write('two');
        // An empty answer while the server is still being asked is no list.
        w.transport.answer('search', 'services', []);
        await flush();
        expect(w.wire()).toEqual([]);
        w.transport.event('search', 'Services', { acc: ACC, services: LISTED });
        await flush();
        expect(w.wire()).toEqual(['set_enabled 0', 'send one', 'send two']);
        expect(w.chats.get(ACC, TG)).toMatchObject({ known: true, enabled: false, reason: 'gateway' });
        w.write('three');
        expect(w.wire().at(-1)).toBe('send three');
    });

    it('the same where our server lists the gateway and only the chat\'s state is still out', async () => {
        const w = await writing(TG);
        gateways(w.store).apply(ACC, LISTED);
        w.write('one');
        expect(w.wire()).toEqual([]);
        w.transport.answer('omemo', 'chat_state', DEFAULT);
        await flush();
        expect(w.wire()).toEqual(['set_enabled 0', 'send one']);
    });

    it('the same at a gateway of another server the account is linked to, whatever its domain answers', async () => {
        const w = await writing(PEER, ['tg.example.net']);
        w.write('one');
        w.transport.answer('omemo', 'chat_state', DEFAULT);
        await flush();
        expect(w.wire()).toEqual(['set_enabled 0', 'send one']);
    });

    it.each([
        ['a stranger', null],
        ['one the person has in the roster', { jid: 'tg.example.net', name: 'Telegram', subscription: 'both' }],
    ])("a domain's own word that it is a gateway switches nothing off, neither the first line nor a later one: %s", async (_who, item) => {
        const w = await writing();
        if (item) w.store.state.roster.push(item as never);
        Object.assign(w.store.state, { activeAccount: ACC });
        w.write('one');
        w.transport.answer('omemo', 'chat_state', DEFAULT);
        await flush();
        w.transport.answer('disco', 'info', GATEWAY);
        w.transport.event('search', 'Services', { acc: ACC, services: [] });
        await flush();
        w.write('two');
        expect(w.wire()).toEqual(['send one', 'send two']);
        // The padlock and the header as for anyone whose devices are not known yet.
        expect(w.chats.get(ACC, PEER)).toMatchObject({ known: false, reason: 'looking' });
        expect(encryptionGateway(w.store, ACC, PEER)).toBeNull();
        expect(gatewayFor(w.store, ACC, PEER)).toBeNull();
        // Off is still the person's to choose.
        w.chats.setEnabled(ACC, PEER, false);
        expect(w.wire().at(-1)).toBe('set_enabled 0');
        expect(w.chats.get(ACC, PEER)).toMatchObject({ enabled: false, explicit: true });
    });

    it('goes as ever once a plain server has answered; the padlock is drawn once the contact\'s devices are known, as they say', async () => {
        const w = await writing('mira@example.org');
        w.write('one');
        w.transport.answer('omemo', 'chat_state', DEFAULT);
        await flush();
        expect(w.wire()).toEqual([]);
        let told = 0;
        w.chats.subscribe(() => told++);
        w.transport.answer('disco', 'info', { identities: [{ category: 'server', type: 'im', name: '' }], features: [] });
        await flush();
        expect(w.wire()).toEqual(['send one']);
        expect(told).toBeGreaterThan(0);
        // On by default alone: the line goes in the clear by itself should there be no device.
        expect(w.chats.get(ACC, 'mira@example.org')).toMatchObject({ known: false, enabled: false, reason: 'looking' });
        for (const [has, on] of [['yes', true], ['no', false]] as const) {
            w.transport.event('omemo', 'ChatState', { acc: ACC, jid: 'mira@example.org', state: { ...DEFAULT, enabled: on, peer_supports: has, reason: on ? 'default' : 'peer_unsupported' } });
            expect(w.chats.get(ACC, 'mira@example.org')).toMatchObject({ known: true, enabled: on });
        }
    });

    it('waits for nothing where the padlock says what is so: devices known, the person\'s own choice, our own server', async () => {
        for (const state of [{ ...DEFAULT, peer_supports: 'yes' }, { ...DEFAULT, explicit: true, reason: 'explicit' }]) {
            const w = await writing();
            expect(w.chats.get(ACC, PEER).known).toBe(false);
            w.transport.answer('omemo', 'chat_state', state);
            await flush();
            expect(w.chats.get(ACC, PEER)).toMatchObject({ known: true, enabled: true });
            w.write('one');
            expect(w.wire()).toEqual(['send one']);
        }
        const w = await writing('pavel@another.im');
        w.write('one');
        expect(w.wire()).toEqual(['send one']);
    });

    it('waits DECIDE_MS at the latest', async () => {
        const w = await writing();
        vi.useFakeTimers();
        try {
            w.write('one');
            w.transport.answer('omemo', 'chat_state', DEFAULT);
            await vi.advanceTimersByTimeAsync(DECIDE_MS - 1);
            expect(w.wire()).toEqual([]);
            await vi.advanceTimersByTimeAsync(1);
            expect(w.wire()).toEqual(['send one']);
        } finally {
            vi.useRealTimers();
        }
    });

    it('its DECIDE_MS run from the connect: while the account is on its way up our server cannot have said', async () => {
        const w = await writing(TG);
        void w.store.begin();
        const conn = (state: string) => w.transport.event('conn', 'State', { acc: ACC, state });
        vi.useFakeTimers();
        try {
            conn('connecting');
            w.write('one');
            w.transport.answer('omemo', 'chat_state', DEFAULT);
            await vi.advanceTimersByTimeAsync(DECIDE_MS * 3);
            expect(w.wire()).toEqual([]);
            conn('connected');
            await vi.advanceTimersByTimeAsync(DECIDE_MS - 100);
            expect(w.wire()).toEqual([]);
            // The list in time: the line goes after the switch, not into a failure.
            w.chats.get(ACC, TG);
            w.transport.answer('omemo', 'chat_state', DEFAULT);
            w.transport.event('search', 'Services', { acc: ACC, services: LISTED });
            await vi.advanceTimersByTimeAsync(1);
            expect(w.wire()).toEqual(['set_enabled 0', 'send one']);
        } finally {
            vi.useRealTimers();
        }
        // One that does not come up holds nothing.
        const x = await writing(TG);
        void x.store.begin();
        x.transport.event('conn', 'State', { acc: ACC, state: 'connecting' });
        x.write('one');
        expect(x.wire()).toEqual([]);
        x.transport.event('conn', 'State', { acc: ACC, state: 'waiting' });
        await flush();
        expect(x.wire()).toEqual(['send one']);
    });

    it('waits for nothing offline, where our server\'s list cannot come: the line is libtacky\'s to keep, seen as waiting at once', async () => {
        const w = await writing();
        w.transport.event('conn', 'State', { acc: ACC, state: 'waiting' });
        Object.assign(w.store.state, { connState: { [ACC]: 'waiting' } });
        w.write('one');
        w.transport.answer('omemo', 'chat_state', DEFAULT);
        await flush();
        expect(w.wire()).toEqual(['send one']);
    });

    it('is asked for a chat we never wrote in alone', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        await store.openChat('pavel@another.im');
        const hold = vi.spyOn(omemoChats(store), 'holdFirst').mockReturnValue(true);
        expect(store.state.messages.some((m) => m.is_outgoing)).toBe(true);
        store.send('again');
        expect(hold).not.toHaveBeenCalled();
        Object.assign(store.state, { messages: [], chats: store.state.chats.map((c) => ({ ...c, last_message: undefined })) });
        store.send('for the first time');
        expect(hold).toHaveBeenCalledTimes(1);
        await backend.stop();
    });
});

describe('a message that was to be encrypted, to a contact behind a gateway', () => {
    const failed = { id: 'm1', timestamp: 1, is_outgoing: true, server_status: 'failed', fail_reason: 'encrypt', encryption: 'omemo', reactions: {}, content: { type: 'text', body: 'hi' } } as unknown as Message;
    const chat = { jid: TG, groupchat: false } as ChatEntry;

    it('offers no Retry, which keeps it encrypted and fails for ever, but Send without encryption, asked first', async () => {
        const { store, transport } = await bare();
        gateways(store).apply(ACC, LISTED);
        omemoChats(store).get(ACC, TG);
        const labels = () => menuItems('failed-message', { acc: ACC, chat, message: failed }, store).map((i) => i.label);
        // libtacky has not said that the chat is off: Retry may still do.
        expect(offersRetry(store, ACC, chat, failed)).toBe(true);
        transport.answer('omemo', 'chat_state', { enabled: false, explicit: true, peer_supports: 'unknown', reason: 'off_by_user' });
        await flush();
        expect(labels()).toContain('Send without encryption…');
        expect(labels()).not.toContain('Retry');
        const ask = vi.spyOn(store.ui, 'confirm').mockResolvedValue(false);
        retry(store, ACC, TG, failed);
        await flush();
        expect(ask).toHaveBeenCalledTimes(1);
        expect(transport.calls('message', 'resend')).toEqual([]);
        ask.mockResolvedValue(true);
        retry(store, ACC, TG, failed);
        await flush();
        expect(transport.calls('message', 'resend').map(([a]) => a)).toEqual([expect.objectContaining({ chat: TG, plaintext: 1 })]);
        // Another kind of encryption, and any other failure, keep their Retry.
        expect(offersRetry(store, ACC, chat, { ...failed, encryption: 'openpgp' })).toBe(true);
        expect(offersRetry(store, ACC, chat, { ...failed, fail_reason: 'delivery' })).toBe(true);
        expect(offersRetry(store, ACC, { jid: 'mira@example.org', groupchat: false } as ChatEntry, failed)).toBe(true);
    });
});

/*
 * That a domain is a gateway is its own word (disco#info), and a bare domain in the roster may be anyone's who got the
 * person to add it: what counts beside our server's list is that the person linked the account to it here.
 */
describe('a gateway the account is linked to from here', () => {
    const GW = 'tg.example.net';
    const INFO = { identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }], features: [] };
    const kept = (t: { calls(m: string, n: string): Array<[Record<string, unknown>, unknown]> }) => t.calls('setting', 'set').filter(([a]) => a.key === REGISTERED).map(([a]) => a.value);

    it('is kept, and dropped once it leaves the roster; what says it is no gateway is not kept', async () => {
        const { store, transport } = await bare();
        const chats = gatewayChats(store);
        void chats.linked(ACC, GW, true);
        transport.answer('disco', 'info', INFO);
        await flush();
        transport.answerSettings();
        await flush();
        expect(kept(transport)).toEqual([JSON.stringify([`${ACC} ${GW}`])]);
        expect(gatewayFor(store, ACC, `42@${GW}`)).toEqual({ jid: GW, kind: 'telegram', name: 'Telegram' });
        // Another account is not linked by that.
        expect(gatewayFor(store, 'bob@another.im', `42@${GW}`)).toBeNull();
        transport.event('roster', 'Changed', { acc: ACC, action: 'remove', jid: `42@${GW}` });
        await flush();
        expect(gatewayFor(store, ACC, `42@${GW}`)).not.toBeNull();
        transport.event('roster', 'Changed', { acc: ACC, action: 'remove', jid: GW });
        await flush();
        transport.answerSettings((k) => (k === REGISTERED ? JSON.stringify([`${ACC} ${GW}`]) : ''));
        await flush();
        expect(kept(transport).at(-1)).toBe('');
        expect(gatewayFor(store, ACC, `42@${GW}`)).toBeNull();

        void chats.linked(ACC, 'rooms.example.net', true);
        transport.answer('disco', 'info', { identities: [{ category: 'conference', type: 'text', name: '' }], features: [] });
        await flush();
        expect(kept(transport)).toHaveLength(2);
    });

    it.each([
        ['register', true],
        ['list', false],
    ])('by its ad-hoc command %s: %s', async (node, counts) => {
        const { store, transport } = await bare();
        const linked = vi.spyOn(gatewayChats(store), 'linked').mockResolvedValue(undefined);
        const sheet = Object.assign(document.createElement('aim-command-sheet'), { store, acc: ACC, jid: GW, node });
        document.body.appendChild(sheet);
        transport.answer('adhoc', 'execute', { status: 'completed', node, notes: [{ type: 'info', body: 'Done' }] });
        await flush();
        expect(linked.mock.calls).toEqual(counts ? [[ACC, GW, true]] : []);
        sheet.remove();
    });

    it('by registering with it in the Link sheet (XEP-0077)', async () => {
        const { store, transport } = await bare();
        const linked = vi.spyOn(gatewayChats(store), 'linked').mockResolvedValue(undefined);
        linkSession(store, ACC, GW);
        transport.answer('gateway', 'registration', { registered: true });
        await flush();
        expect(linked.mock.calls).toEqual([[ACC, GW, true]]);
    });
});

describe('a server that calls itself a gateway', () => {
    const info = { identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }], features: [] };
    const EVE = 'mari@other.example';

    it.each([
        ['the peer has OMEMO devices', { enabled: true, explicit: false, peer_supports: 'yes', reason: 'default' }],
        ['the person switched it on', { enabled: true, explicit: true, peer_supports: 'unknown', reason: 'explicit' }],
    ])('never turns OMEMO off where %s', async (_why, state) => {
        for (const first of ['state', 'info']) {
            const { store, transport } = await bare();
            const chats = omemoChats(store);
            chats.get(ACC, EVE);
            const answers = { state: () => transport.answer('omemo', 'chat_state', state), info: () => transport.answer('disco', 'info', info) };
            answers[first as 'state' | 'info']();
            await flush();
            answers[first === 'state' ? 'info' : 'state']();
            await flush();
            expect(transport.calls('omemo', 'set_enabled')).toEqual([]);
            expect(chats.get(ACC, EVE)).toMatchObject({ known: true, enabled: true });
            expect(encryptionGateway(store, ACC, EVE)).toBeNull();
        }
    });

    it('lets a chat it once turned off be turned on again', async () => {
        const { store, transport } = await bare();
        const chats = omemoChats(store);
        chats.get(ACC, EVE);
        transport.answer('disco', 'info', info);
        transport.answer('omemo', 'chat_state', { enabled: false, explicit: true, peer_supports: 'yes', reason: 'off_by_user' });
        await flush();
        chats.setEnabled(ACC, EVE, true);
        expect(transport.calls('omemo', 'set_enabled').map(([a]) => a)).toEqual([{ acc: ACC, jid: EVE, value: 1 }]);
    });
});

// The chat with the gateway itself (#60, bmt: "After unlinking Telegram, all messages in the chat with the Telegram
// gateway are shown as red bubbles marked "Not encrypted""): known by its listing or its disco identity, not by a
// registration, so it reads as no end-to-end chat linked or not.
describe('the chat with the gateway itself (#60)', () => {
    const GW = 'telegram.example.org';

    it('is a gateway for what is said of encryption, by its listing, linked or not; nobody else is', async () => {
        const { store } = await bare();
        gateways(store).apply(ACC, LISTED);
        const tg = { jid: GW, kind: 'telegram', name: 'Telegram' };
        expect(encryptionGateway(store, ACC, GW)).toEqual(tg);
        // Unlinked: its registration says no, and it is the same gateway.
        gateways(store).setRegistered(ACC, GW, false);
        expect(encryptionGateway(store, ACC, GW)).toEqual(tg);
        // Its users as before; the rest of the app's "behind a gateway" is unchanged for the gateway itself.
        expect(encryptionGateway(store, ACC, TG)).toEqual(tg);
        expect(gatewayFor(store, ACC, GW)).toBeNull();
        // Our server, a plain contact, ourselves and a room's occupant are none.
        expect(encryptionGateway(store, ACC, 'another.im')).toBeNull();
        expect(encryptionGateway(store, ACC, 'pavel@another.im')).toBeNull();
        expect(encryptionGateway(store, ACC, ACC)).toBeNull();
        expect(encryptionGateway(store, ACC, 'room@telegram.example.org/nick')).toBeNull();
    });

    it('reads as off whatever libtacky says once unlinked, switches libtacky off once, and never turns it on', async () => {
        const { store, transport } = await bare();
        gateways(store).apply(ACC, LISTED);
        gateways(store).setRegistered(ACC, GW, false);
        const chats = omemoChats(store);
        expect(chats.get(ACC, GW)).toMatchObject({ known: true, enabled: false, reason: 'gateway', peerSupports: 'no' });
        // libtacky's default, with no OMEMO list from the gateway on record: on.
        transport.answer('omemo', 'chat_state', { enabled: true, explicit: false, peer_supports: 'unknown', reason: 'default' });
        await flush();
        expect(transport.calls('omemo', 'set_enabled').map(([a]) => a)).toEqual([{ acc: ACC, jid: GW, value: 0 }]);
        expect(chats.get(ACC, GW).enabled).toBe(false);
        chats.setEnabled(ACC, GW, true);
        expect(transport.calls('omemo', 'set_enabled')).toHaveLength(1);
    });

    it('names a linked gateway on another server by its own disco info, and a plain server stays plain', async () => {
        const { store, transport } = await bare(['tg.example.net']);
        const chats = omemoChats(store);
        expect(chats.get(ACC, 'tg.example.net').reason).toBe('gateway');
        expect(transport.calls('disco', 'info').map(([a]) => a)).toEqual([{ acc: ACC, jid: 'tg.example.net' }]);
        transport.answer('disco', 'info', { identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }], features: [] });
        await flush();
        expect(chats.get(ACC, 'tg.example.net')).toMatchObject({ enabled: false, reason: 'gateway' });
        expect(gatewayName(encryptionGateway(store, ACC, 'tg.example.net')!)).toBe('Telegram');
        chats.get(ACC, 'example.org');
        transport.answer('disco', 'info', { identities: [{ category: 'server', type: 'im', name: 'ejabberd' }], features: [] });
        await flush();
        expect(encryptionGateway(store, ACC, 'example.org')).toBeNull();
        expect(transport.calls('disco', 'info')).toHaveLength(2);
    });
});

// -- the contact card and the window it opens ----------------------------------

function entry(jid: string, name: string): ChatEntry {
    return {
        jid,
        name,
        source: 'roster',
        subscription: 'both',
        groupchat: false,
        autojoin: false,
        last_activity: 0,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
    };
}

async function mounted(row: ChatEntry, services = LISTED) {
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
    gateways(store).apply(ACC, services);
    transport.sent = [];
    const el = document.createElement('aim-contact-info') as AimContactInfo;
    el.store = store;
    el.acc = ACC;
    el.jid = row.jid;
    document.body.appendChild(el);
    await el.updateComplete;
    const q = (sel: string) => el.shadowRoot!.querySelector<HTMLElement>(sel);
    const redraw = async () => {
        await flush();
        await el.updateComplete;
    };
    return { transport, store, el, q, redraw };
}

async function encryptionWindow(store: Store, jid: string) {
    const w = document.createElement('aim-encryption-info') as AimEncryptionInfo;
    w.store = store;
    w.acc = ACC;
    w.jid = jid;
    document.body.appendChild(w);
    await w.updateComplete;
    return w;
}

describe('<aim-contact-info> for someone behind a gateway', () => {
    it('says "Not encrypted" on the Encryption tile, naming Telegram in its hover, and its window explains instead of listing devices', async () => {
        const { store, el, q } = await mounted(entry(TG, '911323'));
        const tile = q('.tiles .tile.encryption')!;
        expect(tile.classList.contains('gateway')).toBe(true);
        expect(tile.querySelector('.word')!.textContent).toBe('Not encrypted');
        // Kept out of the fitting: where the tile is narrow it wraps at its space, and the other tiles' words keep their size.
        expect(tile.querySelector('.word')!.classList.contains('long')).toBe(true);
        expect(tile.querySelector('svg')!.dataset.icon).toBe('lockOpen');
        expect(tile.getAttribute('title')).toBe('Not end-to-end encrypted: through the Telegram gateway');
        tile.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'encryption-info', props: { acc: ACC, jid: TG } });
        el.remove();

        const w = await encryptionWindow(store, TG);
        const root = w.shadowRoot!;
        expect(root.querySelector('.status.gateway .title')!.textContent).toBe('Not encrypted');
        expect(root.querySelector('.status.gateway .why')!.textContent).toContain('the Telegram gateway at telegram.example.org');
        expect(root.querySelector('aim-trust-list')).toBeNull();
        w.remove();
    });

    it('says the same for a Matrix user, naming Matrix in its hover', async () => {
        const { el, q } = await mounted(entry(MX, 'alice'));
        expect(q('.tile.encryption .word')!.textContent).toBe('Not encrypted');
        expect(q('.tile.encryption')!.getAttribute('title')).toBe('Not end-to-end encrypted: through the Matrix gateway');
        el.remove();
    });

    it('a server that only calls itself a gateway keeps the plain tile', async () => {
        const peer = '7@telegram.example.net';
        const { transport, el, q, redraw } = await mounted(entry(peer, 'Seven'), []);
        await redraw();
        expect(q('.tile.encryption .word')!.textContent).toBe('Encryption');
        expect(transport.calls('disco', 'info').map(([a]) => a)).toEqual([{ acc: ACC, jid: 'telegram.example.net' }]);
        transport.answer('disco', 'info', { identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }], features: [] });
        await redraw();
        expect(q('.tile.encryption .word')!.textContent).toBe('Encryption');
        el.remove();
    });

    it('leaves a plain contact as it was: Encryption, and the devices in its window', async () => {
        const { store, transport, el, q, redraw } = await mounted(entry('mira@example.org', 'Mira'));
        await redraw();
        transport.answer('disco', 'info', { identities: [{ category: 'server', type: 'im', name: 'ejabberd' }], features: [] });
        await redraw();
        const tile = q('.tile.encryption')!;
        expect(tile.classList.contains('gateway')).toBe(false);
        expect(tile.querySelector('.word')!.textContent).toBe('Encryption');
        el.remove();
        const w = await encryptionWindow(store, 'mira@example.org');
        expect(w.shadowRoot!.querySelector('.status.gateway')).toBeNull();
        expect(w.shadowRoot!.querySelector('aim-trust-list')).not.toBeNull();
        w.remove();
    });
});
