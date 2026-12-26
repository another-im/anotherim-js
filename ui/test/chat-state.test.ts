import { describe, expect, it, vi } from 'vitest';
import { mockId } from '../src/protocol/mock/ids.js';
import { keyOf } from '../src/protocol/message-key.js';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import type { Message } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { HISTORY } from '../src/protocol/mock/fixtures.js';
import { AuthorNames } from '../src/state/authors.js';
import { ChatSearch, DEBOUNCE_MS } from '../src/state/chat-search.js';
import { Drafts } from '../src/state/drafts.js';
import { OmemoChats, omemoChats } from '../src/state/omemo-chat.js';
import { DEAD_MS, REGISTERED, gatewayChats } from '../src/state/gateway-chat.js';
import { gateways } from '../src/state/gateways.js';
import { unheardRow } from '../src/state/omemo-room.js';
import { Selection } from '../src/state/selection.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';

/** A store on the mock, with a chat open and every frame it sends kept. */
async function onMock(chat = PAVEL) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await store.openChat(chat);
    const sent: Array<[string, string, Args]> = [];
    const keep = (m: string, n: string, a: Args = {}) => void sent.push([m, n, a]);
    const notify = backend.notify.bind(backend);
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'notify').mockImplementation((m, n, a) => {
        keep(m, n, a);
        notify(m, n, a);
    });
    vi.spyOn(backend, 'request').mockImplementation(((m: string, n: string, a?: Args) => {
        keep(m, n, a);
        return request(m, n, a);
    }) as typeof backend.request);
    const frames = (m: string, n: string) => sent.filter((f) => f[0] === m && f[1] === n).map((f) => f[2]);
    return { backend, store, frames };
}

/** A store on the fake transport, begun so its connected hooks run. */
async function begun() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    void store.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    return { transport, store };
}

function mine(over: Partial<Message> = {}): Message {
    return {
        timestamp: 42,
        is_outgoing: true,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: 'the old words' },
        ...over,
    };
}

describe('Drafts', () => {
    it('sends a reply with reply_to_id and the body unquoted, and takes the banner down', async () => {
        const { backend, store, frames } = await onMock();
        const drafts = new Drafts(store);
        // The row as the store serves it, with its id.
        const target = { ...HISTORY[PAVEL]![0]!, id: mockId(HISTORY[PAVEL]![0]!.timestamp) };
        drafts.replyTo(ACC, PAVEL, target);
        expect(drafts.get(ACC, PAVEL).reply).toMatchObject({ key: target.id, outgoing: false });
        drafts.setText(ACC, PAVEL, '  yes, it did  ');
        drafts.send(ACC, PAVEL);
        expect(frames('message', 'send')).toEqual([
            { acc: ACC, chat: PAVEL, body: 'yes, it did', reply_to_id: target.id },
        ]);
        expect(drafts.get(ACC, PAVEL)).toMatchObject({ text: '', reply: null });
        await backend.stop();
    });

    it('edits an own message, and gives the displaced draft back afterwards', async () => {
        const { backend, store, frames } = await onMock();
        const drafts = new Drafts(store);
        drafts.setText(ACC, PAVEL, 'half a thought');
        drafts.replyTo(ACC, PAVEL, HISTORY[PAVEL]![0]!);
        drafts.edit(ACC, PAVEL, mine({ id: 'r42' }));
        // The row is named by its id (libtacky 1.3.0: -id alone).
        expect(drafts.get(ACC, PAVEL)).toMatchObject({ editing: 'r42', text: 'the old words', reply: null });
        drafts.setText(ACC, PAVEL, 'the new words');
        drafts.send(ACC, PAVEL);
        expect(frames('message', 'edit')).toEqual([{ acc: ACC, chat: PAVEL, id: 'r42', body: 'the new words' }]);
        expect(frames('message', 'send')).toEqual([]);
        expect(drafts.get(ACC, PAVEL)).toMatchObject({ editing: '', text: 'half a thought' });
        // Cancelling restores it the same way.
        drafts.edit(ACC, PAVEL, mine());
        drafts.cancelEdit(ACC, PAVEL);
        expect(drafts.get(ACC, PAVEL).text).toBe('half a thought');
        await backend.stop();
    });

    it('keeps each chat its own draft', async () => {
        const { backend, store } = await onMock();
        const drafts = new Drafts(store);
        drafts.setText(ACC, PAVEL, 'for pavel');
        drafts.setText(ACC, 'mira@example.org', 'for mira');
        expect(drafts.get(ACC, PAVEL).text).toBe('for pavel');
        expect(drafts.get(ACC, 'mira@example.org').text).toBe('for mira');
        await backend.stop();
    });

    it('queues files in a tray and sends one with the words as its caption (libtacky 1.1.5)', async () => {
        const { backend, store, frames } = await onMock();
        const drafts = new Drafts(store);
        const upload = vi.spyOn(store, 'sendFile').mockImplementation(() => {});
        const a = new File(['a'], 'a.txt', { type: 'text/plain' });
        const b = new File(['b'], 'b.txt', { type: 'text/plain' });
        drafts.attach(ACC, PAVEL, [a, b]);
        expect(drafts.get(ACC, PAVEL).tray.map((f) => f.name)).toEqual(['a.txt', 'b.txt']);
        drafts.unattach(ACC, PAVEL, drafts.get(ACC, PAVEL).tray[0]!.id);
        expect(drafts.canSend(ACC, PAVEL)).toBe(true);
        drafts.setText(ACC, PAVEL, 'here');
        drafts.send(ACC, PAVEL);
        expect(upload).toHaveBeenCalledWith([b], { caption: 'here', replyTo: '', mentions: [] });
        // The words ride under the file, not as a message of their own.
        expect(frames('message', 'send')).toEqual([]);
        expect(drafts.get(ACC, PAVEL).tray).toEqual([]);
        await backend.stop();
    });
});

describe('Selection', () => {
    it('copies bodies oldest first, and clears on a switch', async () => {
        const { backend, store } = await onMock();
        const sel = new Selection(store);
        const [first, second] = HISTORY[PAVEL]!;
        sel.toggle(second!);
        sel.toggle(first!);
        // Telegram's export shape: who, the local stamp in brackets, the
        // words; a blank line between messages. Ours are signed with the
        // account's own address.
        const stamp = (ts: number) => {
            const d = new Date(ts / 1000);
            const two = (n: number) => String(n).padStart(2, '0');
            return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
        };
        expect(sel.text()).toBe(
            `pavel@another.im, [${stamp(first!.timestamp)}]\nDid the archive relink after the another-zippy trim?\n\n` +
                `${store.state.activeAccount}, [${stamp(second!.timestamp)}]\nIt did, once I deleted the old one. Five megabytes smaller.`,
        );
        expect(store.state.activeAccount).toBe('ann@another.im');
        expect(sel.text()).toMatch(/^pavel@another\.im, \[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\]\n/);
        sel.clear();
        expect(sel.count).toBe(0);
        sel.toggle(first!);
        expect(sel.lone).toBe(first);
        await store.openChat('mira@example.org');
        expect(sel.count).toBe(0);
        await backend.stop();
    });
});

describe('AuthorNames', () => {
    it('asks once per chat, takes <Changed> for one sender, and asks again after a reconnect', async () => {
        const { transport, store } = await begun();
        const names = new AuthorNames(store);
        expect(names.name(ACC, 'room@muc', 'room@muc/reed')).toBe('room@muc/reed');
        names.names(ACC, 'room@muc');
        expect(transport.calls('author', 'get')).toEqual([[{ acc: ACC, chat: 'room@muc' }, expect.any(Number)]]);
        transport.answer('author', 'get', { 'room@muc/reed': 'Reed' });
        await flush();
        expect(names.name(ACC, 'room@muc', 'room@muc/reed')).toBe('Reed');
        transport.event('author', 'Changed', { acc: ACC, chat: 'room@muc', from: 'room@muc/reed', name: 'Reed W.' });
        expect(names.name(ACC, 'room@muc', 'room@muc/reed')).toBe('Reed W.');
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        names.names(ACC, 'room@muc');
        expect(transport.calls('author', 'get')).toHaveLength(2);
    });
});

describe('OmemoChats', () => {
    it('reads chat_state, prepares an encrypted chat once, switches by request, and follows <Enabled> and <ChatState>', async () => {
        const { transport, store } = await begun();
        const omemo = new OmemoChats(store);
        expect(omemo.get(ACC, PAVEL)).toMatchObject({ known: false, enabled: false });
        expect(transport.calls('omemo', 'chat_state')[0]![0]).toEqual({ acc: ACC, jid: PAVEL });
        transport.answer('omemo', 'chat_state', { jid: PAVEL, enabled: true, explicit: false, peer_supports: 'yes', reason: 'default' });
        await flush();
        expect(omemo.get(ACC, PAVEL)).toEqual({ known: true, enabled: true, explicit: false, peerSupports: 'yes', reason: 'default', profiles: [], legacyJids: [] });
        expect(transport.calls('omemo', 'prepare_chat')).toEqual([[{ acc: ACC, jid: PAVEL }, undefined]]);
        omemo.setEnabled(ACC, PAVEL, false);
        expect(transport.calls('omemo', 'set_enabled').map(([a]) => a)).toEqual([{ acc: ACC, jid: PAVEL, value: 0 }]);
        expect(omemo.get(ACC, PAVEL)).toMatchObject({ enabled: false, explicit: true, reason: 'off_by_user' });
        transport.event('omemo', 'Enabled', { acc: ACC, jid: PAVEL, value: true });
        expect(omemo.get(ACC, PAVEL)).toMatchObject({ enabled: true, reason: 'explicit' });
        transport.event('omemo', 'ChatState', {
            acc: ACC,
            jid: PAVEL,
            state: { jid: PAVEL, enabled: false, explicit: false, peer_supports: 'no', reason: 'peer_unsupported' },
        });
        expect(omemo.get(ACC, PAVEL)).toEqual({
            known: true,
            enabled: false,
            explicit: false,
            peerSupports: 'no',
            reason: 'peer_unsupported',
            profiles: [],
            legacyJids: [],
        });
        // Once per chat per session: no second warm-up.
        expect(transport.calls('omemo', 'prepare_chat')).toHaveLength(1);
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        // Asked again; what was known stays drawn meanwhile, and only drawn.
        expect(omemo.get(ACC, PAVEL)).toMatchObject({ known: true, reason: 'peer_unsupported' });
        expect(omemo.settled(ACC, PAVEL)).toBe(false);
        expect(transport.calls('omemo', 'chat_state')).toHaveLength(2);
    });

    it("prepares only a chat a view looks at: a catch-up's <ChatState> for any other chat fetches nothing", async () => {
        const { transport, store } = await begun();
        const omemo = new OmemoChats(store);
        const MIRA = 'mira@another.im';
        const unknown = { enabled: true, explicit: false, peer_supports: 'unknown', reason: 'default' };
        transport.event('omemo', 'ChatState', { acc: ACC, jid: MIRA, state: { jid: MIRA, ...unknown } });
        await flush();
        expect(transport.calls('omemo', 'prepare_chat')).toEqual([]);
        // Opened: its state is known already, and now it is fetched ahead, once.
        expect(omemo.get(ACC, MIRA)).toMatchObject({ reason: 'looking', peerSupports: 'unknown' });
        await flush();
        expect(transport.calls('omemo', 'prepare_chat')).toEqual([[{ acc: ACC, jid: MIRA }, undefined]]);
        omemo.get(ACC, MIRA);
        await flush();
        expect(transport.calls('omemo', 'prepare_chat')).toHaveLength(1);
    });

    it('fetches no keys for a gateway\'s user, nor for anyone on a domain no server answers for, and does for a plain server once it has answered', async () => {
        const { transport, store } = await begun();
        const omemo = new OmemoChats(store);
        const unknown = (jid: string) => ({ jid, enabled: true, explicit: false, peer_supports: 'unknown', reason: 'default' });
        const open = async (jid: string, info: (() => void) | null) => {
            omemo.get(ACC, jid);
            if (info) info();
            transport.answer('omemo', 'chat_state', unknown(jid));
            await flush();
            await flush();
        };
        // A user at a gateway our server lists.
        const identities = [{ category: 'gateway', type: 'telegram', name: 'Telegram' }];
        gateways(store).apply(ACC, [{ jid: 'telegram.example', name: 'Telegram', category: 'gateway', type: 'telegram', features: [], identities }]);
        await open('100200300@telegram.example', null);
        // A gateway that is gone: no server answers for it.
        await open('4242@tg.example', () => transport.fail('disco', 'info', 'remote-server-not-found: tg.example'));
        expect(transport.calls('omemo', 'prepare_chat')).toEqual([]);
        // A person on another server: asked of once its domain is known for one.
        const BOB = 'bob@elsewhere.example';
        omemo.get(ACC, BOB);
        transport.answer('omemo', 'chat_state', unknown(BOB));
        await flush();
        expect(transport.calls('omemo', 'prepare_chat')).toEqual([]);
        transport.answer('disco', 'info', { identities: [{ category: 'server', type: 'im', name: '' }], features: [] });
        await flush();
        expect(transport.calls('omemo', 'prepare_chat')).toEqual([[{ acc: ACC, jid: BOB }, undefined]]);
    });

    /*
     * libtacky keeps no empty device list over a restart, so a contact without OMEMO is "not known" at every start:
     * what was last written in the chat says how it goes till the lists are in.
     */
    describe('a contact whose devices are not known at a start', () => {
        const REED = 'reed@example.net';
        const UNKNOWN = { jid: REED, enabled: true, explicit: false, peer_supports: 'unknown', reason: 'default' };
        const row = (over: Record<string, unknown> = {}) => ({ id: `m${Math.random()}`, timestamp: 1, is_outgoing: false, server_status: '', encryption: '', content: { type: 'text', body: 'hi' }, ...over }) as unknown as Message;
        const own = (over: Record<string, unknown> = {}) => row({ is_outgoing: true, server_status: 'sent', ...over });
        async function reed(last: Message | undefined, messages: Message[] = [], state: Record<string, unknown> = UNKNOWN) {
            const { transport, store } = await begun();
            Object.assign(store.state, { activeAccount: ACC, openChat: messages.length ? REED : '', messages, chats: [{ acc: ACC, jid: REED, groupchat: false, last_message: last }] });
            const omemo = omemoChats(store);
            omemo.get(ACC, REED);
            transport.answer('omemo', 'chat_state', state as never);
            await flush();
            return { transport, store, omemo, now: () => omemo.get(ACC, REED) };
        }
        const OPEN = { known: true, enabled: false, reason: 'last_clear' };
        const KEY = { known: false, reason: 'looking' };
        const waiting = own({ server_status: 'pending', encryption: 'omemo' });

        it.each([
            ['theirs in the clear', row(), [], OPEN],
            ['ours, sent in the clear', own(), [], OPEN],
            ['ours, as another device of ours sent it', own({ server_status: '' }), [], OPEN],
            ['the newest ones loaded, all in the clear, our waiting line stamped by the default after them', waiting, [row(), own(), waiting], OPEN],
            ['a call, with words in the clear before it', row({ content: { type: 'call' } }), [row(), row({ content: { type: 'call' } })], OPEN],
            ['one under OMEMO', row({ encryption: 'omemo' }), [], KEY],
            ['in the clear, with one under OMEMO not long before', row(), [row({ encryption: 'omemo' }), row()], KEY],
            ['one of another encryption', row({ encryption: 'unreadable:urn:xmpp:openpgp:0' }), [], KEY],
            ['nothing', undefined, [], KEY],
            ['only ours, which has not gone', waiting, [], KEY],
            ['only ours, which failed', own({ server_status: 'failed' }), [], KEY],
            ['a call alone', row({ content: { type: 'call' } }), [], KEY],
            ['one that does not say how it came', row({ encryption: undefined }), [], KEY],
        ] as const)('the last written there: %s', async (_what, last, messages, drawn) => {
            const { store, omemo, now } = await reed(last as Message | undefined, [...messages] as Message[]);
            expect(now()).toMatchObject(drawn);
            // Whatever is drawn, how a line written now goes is not known: no shield on it, a file waits.
            expect(omemo.looking(ACC, REED)).toBe(true);
            expect(omemo.settled(ACC, REED)).toBe(false);
            expect(unheardRow(store, ACC, REED, { is_outgoing: true, server_status: 'pending' })).toBe(true);
        });

        it('is overruled by all that is known: their devices, the person\'s own choice, the gateway', async () => {
            const has = (over: Record<string, unknown>) => reed(row(), [row()], { ...UNKNOWN, ...over });
            expect((await has({ peer_supports: 'yes' })).now()).toMatchObject({ known: true, enabled: true });
            expect((await has({ explicit: true, reason: 'explicit' })).now()).toMatchObject({ known: true, enabled: true });
            // Encrypted before, then switched off by the person: his choice, whatever the history has.
            expect((await reed(row({ encryption: 'omemo' }), [], { ...UNKNOWN, enabled: false, explicit: true, reason: 'off_by_user' })).now()).toMatchObject({ known: true, enabled: false, reason: 'off_by_user' });
            const g = await has({});
            gateways(g.store).apply(ACC, [{ jid: 'example.net', name: '', category: 'gateway', type: 'xyz', features: [], identities: [{ category: 'gateway', type: 'xyz', name: '' }] }]);
            expect(g.now()).toMatchObject({ reason: 'gateway' });
        });

        it('claims nothing while he is asked once more as the first line is written, though his own came in the clear (libtacky 1.5)', async () => {
            const { transport, now } = await reed(row(), [row()], { ...UNKNOWN, enabled: false, peer_supports: 'no', reason: 'peer_unsupported' });
            expect(now()).toMatchObject({ known: true, enabled: false });
            transport.event('omemo', 'Enabled', { acc: ACC, jid: REED, value: true });
            expect(now()).toMatchObject({ ...KEY, again: true });
            transport.event('omemo', 'ChatState', { acc: ACC, jid: REED, state: UNKNOWN });
            expect(now()).toMatchObject({ ...KEY, again: true });
            transport.event('omemo', 'ChatState', { acc: ACC, jid: REED, state: { ...UNKNOWN, enabled: false, peer_supports: 'no', reason: 'peer_unsupported' } });
            expect(now()).toMatchObject({ known: true, enabled: false });
            expect(now().again).toBeUndefined();
        });

        it('draws what the answer says, closed where they have OMEMO by now', async () => {
            const { transport, now } = await reed(row());
            transport.event('omemo', 'ChatState', { acc: ACC, jid: REED, state: { ...UNKNOWN, peer_supports: 'yes' } });
            expect(now()).toMatchObject({ known: true, enabled: true });
        });

        it.each([
            ['closed', { ...UNKNOWN, peer_supports: 'yes' }, { known: true, enabled: true }],
            ['open', { ...UNKNOWN, enabled: false, peer_supports: 'no', reason: 'peer_unsupported' }, { known: true, enabled: false }],
            ['not known', UNKNOWN, KEY],
        ] as const)('once drawn (%s), stays while everything is asked anew by a connect, never back to nothing', async (_how, state, drawn) => {
            const { transport, store, omemo, now } = await reed(undefined, [], state);
            expect(now()).toMatchObject(drawn);
            const seen: unknown[] = [];
            omemo.subscribe(() => seen.push(now()));
            transport.event('conn', 'State', { acc: ACC, state: 'connecting' });
            transport.event('conn', 'State', { acc: ACC, state: 'connected' });
            await flush();
            transport.event('search', 'Services', { acc: ACC, services: [] });
            await flush();
            expect(now()).toMatchObject(drawn);
            // Drawn only: what a file or a first line goes by is what libtacky says now.
            expect(omemo.settled(ACC, REED)).toBe(false);
            transport.answer('omemo', 'chat_state', state as never);
            await flush();
            expect(seen.length).toBeGreaterThan(0);
            for (const s of [...seen, now()]) expect(s).toMatchObject(drawn);
            // Gone with the account.
            transport.event('account', 'Removed', { acc: ACC });
            expect(omemo.get(ACC, REED).known).toBe(false);
            expect(store.state).toBeTruthy();
        });
    });

    it("asks for a room's state by its chat's address, which libtacky knows for a room's before it has heard it", async () => {
        const { transport, store } = await begun();
        const omemo = new OmemoChats(store);
        omemo.getRoom(ACC, 'new@conference.example');
        expect(transport.calls('omemo', 'chat_state').map(([a]) => a.jid)).toEqual(['new@conference.example?join']);
        transport.answer('omemo', 'chat_state', { jid: 'new@conference.example', enabled: true, explicit: false, peer_supports: 'yes', reason: 'channel', profiles: ['v2'] });
        await flush();
        expect(omemo.getRoom(ACC, 'new@conference.example').profiles).toEqual(['v2']);
    });

    // The 2026-10-30 audit of 0.7.16, L1: a domain marked down was left
    // unprobed until the next connect; libtacky's own mark lasts ten minutes.
    it('asks a domain that no server answered for again once its mark lapses, and then fetches the chat ahead', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
            const { transport, store } = await begun();
            const omemo = new OmemoChats(store);
            const BOB = 'bob@elsewhere.example';
            omemo.get(ACC, BOB);
            transport.fail('disco', 'info', 'Сервер не отвечает', { condition: 'remote-server-timeout', type: 'wait' });
            transport.answer('omemo', 'chat_state', { jid: BOB, enabled: true, explicit: false, peer_supports: 'unknown', reason: 'default' });
            await flush();
            await flush();
            expect(transport.calls('omemo', 'prepare_chat')).toEqual([]);
            expect(gatewayChats(store).unreachable(ACC, BOB)).toBe(true);
            // Within the ten minutes: nothing asked again, however often the chat is drawn.
            omemo.get(ACC, BOB);
            await flush();
            expect(transport.calls('disco', 'info')).toHaveLength(1);
            let told = 0;
            omemo.subscribe(() => told++);
            await vi.advanceTimersByTimeAsync(DEAD_MS + 5);
            expect(told).toBeGreaterThan(0);
            expect(gatewayChats(store).unreachable(ACC, BOB)).toBe(false);
            omemo.get(ACC, BOB);
            await flush();
            expect(transport.calls('disco', 'info')).toHaveLength(2);
            transport.answer('disco', 'info', { identities: [{ category: 'server', type: 'im', name: '' }], features: [] });
            await flush();
            await flush();
            expect(transport.calls('omemo', 'prepare_chat')).toEqual([[{ acc: ACC, jid: BOB }, undefined]]);
        } finally {
            vi.useRealTimers();
        }
    });

    // The 2026-10-30 audit of 0.7.16, L2: a gateway whose disco#info failed
    // for a passing reason (restarting, an IQ timeout) became a plain chat
    // whose users' keys were fetched again.
    it('takes a domain whose disco#info failed as a gateway when the account is linked to it, and fetches no keys for its users', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const booted = store.begin();
        transport.answer('storage', 'status', 'plaintext');
        await flush();
        transport.answerSettings();
        await flush();
        transport.answer('audio', 'engine', 'native');
        await flush();
        transport.answer('account', 'list', [ACC]);
        await flush();
        transport.answer('chatlist', 'get', [] as never);
        transport.answer('roster', 'get', [{ jid: 'tg.example', name: 'Telegram', subscription: 'both', approved: true, groups: [] }] as never);
        await flush();
        transport.answer('calls', 'list', []);
        await booted;
        expect(store.state.activeAccount).toBe(ACC);
        expect(store.state.roster.map((r) => r.jid)).toContain('tg.example');
        store.settings.set(REGISTERED, JSON.stringify([`${ACC} tg.example`]));
        const omemo = new OmemoChats(store);
        const USER = '4242@tg.example';
        omemo.get(ACC, USER);
        transport.fail('disco', 'info', 'service-unavailable');
        transport.answer('omemo', 'chat_state', { jid: USER, enabled: true, explicit: false, peer_supports: 'unknown', reason: 'default' });
        await flush();
        await flush();
        expect(gatewayChats(store).encryptionGateway(ACC, USER)).toMatchObject({ jid: 'tg.example' });
        expect(omemo.get(ACC, USER)).toMatchObject({ known: true, enabled: false });
        await flush();
        expect(transport.calls('omemo', 'prepare_chat')).toEqual([]);
        // Any other domain stays a plain chat after a failure, as before.
        const CAROL = 'carol@other.example';
        omemo.get(ACC, CAROL);
        transport.fail('disco', 'info', 'service-unavailable');
        await flush();
        expect(gatewayChats(store).encryptionGateway(ACC, CAROL)).toBeNull();
    });

    it('switches a chat on by hand even when it is already on by default, making the choice the user\'s', async () => {
        const { transport, store } = await begun();
        const omemo = new OmemoChats(store);
        omemo.get(ACC, PAVEL);
        transport.answer('omemo', 'chat_state', { jid: PAVEL, enabled: true, explicit: false, peer_supports: 'yes', reason: 'default' });
        await flush();
        omemo.setEnabled(ACC, PAVEL, true);
        expect(transport.calls('omemo', 'set_enabled').map(([a]) => a)).toEqual([{ acc: ACC, jid: PAVEL, value: 1 }]);
        omemo.setEnabled(ACC, PAVEL, true);
        expect(transport.calls('omemo', 'set_enabled')).toHaveLength(1);
    });

    it('puts the padlock back when the switch is refused, not over a newer word from libtacky (AUD-J B-4)', async () => {
        const { transport, store } = await begun();
        const omemo = new OmemoChats(store);
        omemo.get(ACC, PAVEL);
        transport.answer('omemo', 'chat_state', { jid: PAVEL, enabled: false, explicit: false, peer_supports: 'yes', reason: 'peer_unsupported' });
        await flush();
        omemo.setEnabled(ACC, PAVEL, true);
        expect(omemo.get(ACC, PAVEL)).toMatchObject({ enabled: true, explicit: true });
        transport.fail('omemo', 'set_enabled', 'not-allowed');
        await flush();
        expect(omemo.get(ACC, PAVEL)).toMatchObject({ known: true, enabled: false, explicit: false, reason: 'peer_unsupported' });
        // A refusal that comes after libtacky said more leaves what it said.
        omemo.setEnabled(ACC, PAVEL, true);
        transport.event('omemo', 'ChatState', { acc: ACC, jid: PAVEL, state: { jid: PAVEL, enabled: true, explicit: true, peer_supports: 'yes', reason: 'explicit' } });
        transport.fail('omemo', 'set_enabled', 'not-allowed');
        await flush();
        expect(omemo.get(ACC, PAVEL)).toMatchObject({ enabled: true, reason: 'explicit' });
    });
});

describe('ChatSearch', () => {
    it('asks whether the archive can search, debounces the query and jumps to the first hit with its marks', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
            const { backend, store, frames } = await onMock();
            const search = new ChatSearch(store);
            search.open();
            expect(frames('mam', 'fulltext_supported')).toEqual([{ acc: ACC, chat: PAVEL }]);
            await vi.advanceTimersByTimeAsync(5);
            expect(search.state.remoteAvailable).toBe(true);
            search.setQuery('the');
            expect(frames('message', 'search')).toHaveLength(0);
            await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 5);
            const [asked] = frames('message', 'search');
            expect(asked).toEqual({ acc: ACC, chat: PAVEL, query: 'the', limit: 30, tag: expect.stringMatching(/^another_js\/search\/\d+$/), source: 'local' });
            await vi.advanceTimersByTimeAsync(5);
            const first = search.state.hits[0]!;
            expect(search.state.hitIndex).toBe(0);
            expect(store.history.state.marks.key).toBe(keyOf(first));
            expect(frames('message', 'goto').at(-1)).toMatchObject({ date: first.timestamp, source: 'local', limit: 50, tag: `${PAVEL}/goto` });
            search.older();
            expect(search.state.hitIndex).toBe(1);
            search.newer();
            expect(search.state.hitIndex).toBe(0);
            search.toggleServer();
            expect(frames('message', 'search').at(-1)).toMatchObject({ source: 'both' });
            expect(search.close()).toBe(true);
            expect(store.history.state.marks.key).toBe('');
            await backend.stop();
        } finally {
            vi.useRealTimers();
        }
    });

    it('takes a refused archive as no Server leg, and a rejected search as failed', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        await store.openChat(PAVEL);
        // libtacky rejects both now; neither answers an error-shaped value.
        const request = backend.request.bind(backend);
        vi.spyOn(backend, 'request').mockImplementation(((m: string, n: string, a?: Args) =>
            (m === 'mam' && n === 'fulltext_supported') || (m === 'message' && n === 'search')
                ? Promise.reject(new Error('This server keeps no message archive'))
                : request(m, n, a)) as typeof backend.request);
        const search = new ChatSearch(store);
        search.open();
        await new Promise((r) => setTimeout(r, 20));
        expect(search.state.remoteAvailable).toBe(false);
        search.setQuery('pond');
        search.step(false);
        await new Promise((r) => setTimeout(r, 20));
        expect(search.state).toMatchObject({ searching: false, failed: true, hits: [] });
        await backend.stop();
    });

    it('searches at once on Enter before the pause is over', async () => {
        const { backend, store, frames } = await onMock();
        const search = new ChatSearch(store);
        search.open();
        search.setQuery('pond');
        search.step(false);
        expect(frames('message', 'search')).toHaveLength(1);
        await backend.stop();
    });
});

describe('chat-scoped controllers made while a chat is open', () => {
    it('keep their state through store changes that are not a switch', async () => {
        const { backend, store } = await onMock();
        const search = new ChatSearch(store);
        const sel = new Selection(store);
        search.open();
        sel.toggle(HISTORY[PAVEL]![0]!);
        store.send('anything that patches the store');
        await new Promise((r) => setTimeout(r, 20));
        expect(search.state.open).toBe(true);
        expect(sel.count).toBe(1);
        await backend.stop();
    });
});
