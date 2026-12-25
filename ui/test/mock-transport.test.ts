import { describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { isOneEmoji } from '../src/protocol/mock/chat.js';
import { messageBody } from '../src/protocol/model.js';
import { TackyApi } from '../src/protocol/api.js';
import { routeHold } from '../src/state/route-hold.js';
import { Store } from '../src/state/store.js';

async function boot() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    return backend;
}

describe('MockTransport', () => {
    it('answers every token, including one for a method it does not have', async () => {
        const backend = await boot();
        await expect(backend.request('nonesuch', 'method')).rejects.toThrow(/unimplemented method nonesuch.method/);
        await backend.stop();
    });

    it('refuses a push enable or target without a node, as tacky\'s push does, and keeps one with', async () => {
        const backend = await boot();
        await expect(backend.request('push', 'enable', { acc: ACCOUNT, serviceJid: 'push.x' })).rejects.toThrow(
            'push enable: -node is required',
        );
        await expect(backend.request('push', 'set_target', { acc: ACCOUNT, serviceJid: 'push.x', node: '' })).rejects.toThrow(
            'push set_target: -node is required',
        );
        await expect(backend.request('push', 'set_target', { acc: ACCOUNT, serviceJid: 'push.x', node: 'N' })).resolves.toBe('');
        await expect(backend.request('push', 'enable', { acc: ACCOUNT, serviceJid: 'push.x', node: 'N' })).resolves.toBe('');
        await backend.stop();
    });

    it('has OMEMO on by default for a room and for a peer with OMEMO, off for one without, until switched, as tacky does', async () => {
        const backend = await boot();
        const api = new TackyApi(backend);
        const ROOM = 'tacky@conference.another.im';
        await expect(api.omemoChatState(ACCOUNT, ROOM)).resolves.toMatchObject({ enabled: true });
        await expect(api.omemoChatState(ACCOUNT, 'pavel@another.im')).resolves.toMatchObject({ enabled: true });
        await expect(api.omemoChatState(ACCOUNT, 'reed@example.net')).resolves.toEqual({
            jid: 'reed@example.net',
            enabled: false,
            explicit: false,
            peer_supports: 'no',
            reason: 'peer_unsupported',
            profiles: [],
            legacy_jids: [],
        });
        api.omemoSetEnabled(ACCOUNT, ROOM, false);
        await expect(api.omemoChatState(ACCOUNT, ROOM)).resolves.toMatchObject({ enabled: false });
        api.omemoSetEnabled(ACCOUNT, 'pavel@another.im', false);
        await expect(api.omemoChatState(ACCOUNT, 'pavel@another.im')).resolves.toMatchObject({ enabled: false, explicit: true, reason: 'off_by_user' });
        await backend.stop();
    });

    it('refuses an avatar that is not a PNG unless a PNG comes beside it, as tacky does', async () => {
        const backend = await boot();
        await expect(backend.request('avatar', 'publish', { acc: ACCOUNT, data: '/9j/', type: 'image/jpeg' })).rejects.toThrow(
            /XEP-0084 needs an image\/png/,
        );
        await expect(backend.request('avatar', 'publish', { acc: ACCOUNT, data: '/9j/', type: 'image/jpeg', png: 'iVBOR' })).resolves.toBeNull();
        await expect(backend.request('avatar', 'publish', { acc: ACCOUNT, data: 'iVBOR', type: 'image/png' })).resolves.toBeNull();
        await backend.stop();
    });

    it('never shares an object with the app, a result or what the app sent, as the wire would not', async () => {
        const backend = await boot();
        const jid = 'pavel@another.im';
        type Row = { id: string; timestamp: number; retracted?: boolean };
        const held = (await backend.request('message', 'history', { acc: ACCOUNT, chat: jid })) as Row[];
        const row = held[held.length - 1]!;
        expect(row.retracted).toBeFalsy();
        await backend.request('message', 'retract', { acc: ACCOUNT, chat: jid, id: row.id });
        // The row the app holds is its own; a re-read is what says the mock changed it.
        expect(row.retracted).toBeFalsy();
        const again = (await backend.request('message', 'history', { acc: ACCOUNT, chat: jid })) as Row[];
        expect(again.find((m) => m.timestamp === row.timestamp)?.retracted).toBe(true);
        // The other way: what the app sent, changed after the send, is not what the mock reads.
        const sent = { acc: ACCOUNT, chat: jid, body: 'as sent' };
        const ts = backend.request('message', 'send', sent);
        sent.body = 'changed after';
        const stamp = (await ts) as number;
        const after = (await backend.request('message', 'history', { acc: ACCOUNT, chat: jid })) as Array<Row & { content?: { body?: string } }>;
        expect(after.find((m) => m.timestamp === stamp)?.content?.body).toBe('as sent');
        await backend.stop();
    });

    it('never replies synchronously inside send', async () => {
        const backend = await boot();
        let settled = false;
        // Stopping below rejects it, which is the point: it had not settled.
        const inflight = backend.request('account', 'list').then(
            () => (settled = true),
            () => undefined,
        );
        expect(settled).toBe(false);
        await backend.stop();
        await inflight;
    });

    it('serves the account, the chat list and a history', async () => {
        const backend = await boot();
        const api = new TackyApi(backend);
        await expect(api.accountList()).resolves.toEqual([ACCOUNT]);
        const chats = await api.chatList(ACCOUNT);
        expect(chats.map((c) => c.jid)).toContain('pavel@another.im');
        // Newest first, which is the order the list draws without sorting.
        expect(chats[0]!.last_activity).toBeGreaterThanOrEqual(chats[1]!.last_activity);
        const history = await api.messageHistory(ACCOUNT, 'pavel@another.im');
        expect(history.length).toBeGreaterThan(0);
        expect(history.at(-1)!.timestamp).toBeGreaterThan(history[0]!.timestamp);
        await backend.stop();
    });

    it('takes an outgoing message through pending -> confirmed -> delivered', async () => {
        const backend = await boot();
        // Two different events, as the backend sends them: the server's own
        // acknowledgement is `<Confirmed>` with an empty `server_status`, and
        // the peer's receipt is `<Status>` with a `remote_status`.
        const steps: string[] = [];
        backend.on('message', 'Confirmed', (a) => steps.push(`confirmed:${String(a.server_status)}`));
        backend.on('message', 'Status', (a) => steps.push(`status:${String(a.remote_status)}`));
        const seen: Array<{ timestamp: number }> = [];
        backend.on('message', 'New', (a) => seen.push(a.message as unknown as { timestamp: number }));
        const ts = await new TackyApi(backend).messageSend(ACCOUNT, 'pavel@another.im', 'hello');
        // The reply is the row's key, and its <New> came first.
        expect(seen.map((m) => m.timestamp)).toEqual([ts]);
        await new Promise((r) => setTimeout(r, 1500));
        expect(seen).toHaveLength(1);
        expect(steps).toEqual(['confirmed:', 'status:delivered']);
        await backend.stop();
    });

    it('serves a registration form with one field of every control, after connect and <Form>', async () => {
        const backend = await boot();
        const api = new TackyApi(backend);
        // No session, no form: `form` without `connect` is an error, as in tacky.
        await expect(api.registerForm('tok-1')).rejects.toThrow(/No registration session/);
        const ready = new Promise<void>((resolve) =>
            backend.on('register', 'Form', (a) => {
                if (a.token === 'tok-1') resolve();
            }),
        );
        api.registerConnect('tok-1', 'another.im');
        await ready;
        const form = await api.registerForm('tok-1');
        const types = form.fields.map((f) => f.type);
        expect(types).toEqual(
            expect.arrayContaining(['fixed', 'text-single', 'text-private', 'list-single', 'list-multi', 'text-multi', 'boolean']),
        );
        // Keyed by `var`, as tacky's form dict is on the wire.
        expect(form.fields.some((f) => f.var === 'username')).toBe(true);
        await expect(api.registerMedia('tok-1', 'ocr')).resolves.toMatch(/^iVBOR/);
        api.registerCancel('tok-1');
        await backend.stop();
    });
});

describe('Store against the mock', () => {
    it('clears the storage gate, loads the account and opens a chat', async () => {
        const backend = await boot();
        const store = new Store(backend);
        await store.begin();
        expect(store.state.storageBlocked).toBe(false);
        expect(store.state.accounts).toEqual([ACCOUNT]);
        expect(store.state.activeAccount).toBe(ACCOUNT);
        expect(store.state.chats.length).toBeGreaterThan(0);

        await store.openChat('pavel@another.im');
        expect(store.state.openChat).toBe('pavel@another.im');
        expect(store.state.messages.length).toBeGreaterThan(0);
        await backend.stop();
    });

    it('shows a message once even when the event and a re-read both report it', async () => {
        const backend = await boot();
        const store = new Store(backend);
        await store.begin();
        await store.openChat('pavel@another.im');
        const before = store.state.messages.length;

        store.send('raced');
        await new Promise((r) => setTimeout(r, 50));
        // `conn <State> connected` re-reads the history, which now holds the
        // row the `message <New>` event already delivered.
        await new Promise((r) => setTimeout(r, 700));
        expect(store.state.messages.length).toBe(before + 1);
        expect(store.state.messages.filter((m) => messageBody(m) === 'raced')).toHaveLength(1);
        await backend.stop();
    });

    it('appends an incoming message only for the chat that is open', async () => {
        const backend = await boot();
        const store = new Store(backend);
        await store.begin();
        await store.openChat('pavel@another.im');
        const before = store.state.messages.length;

        store.send('a reply');
        await new Promise((r) => setTimeout(r, 50));
        expect(store.state.messages.length).toBe(before + 1);

        // The same event for a different chat must not touch the open one.
        await store.openChat('mira@example.org');
        const other = store.state.messages.length;
        store.send('second');
        await new Promise((r) => setTimeout(r, 50));
        expect(store.state.messages.length).toBe(other + 1);
        await backend.stop();
    });

    it('follows the delivery status onto the message it belongs to', async () => {
        const backend = await boot();
        const store = new Store(backend);
        await store.begin();
        await store.openChat('pavel@another.im');
        store.send('status please');
        // `send` is a notify; the row arrives on `message <New>`.
        await new Promise((r) => setTimeout(r, 100));
        expect(store.state.messages.at(-1)!.server_status).toBe('pending');
        await new Promise((r) => setTimeout(r, 1500));
        const done = store.state.messages.at(-1)!;
        // Confirmed empties `server_status` -- the store must keep that empty
        // string rather than falling back to the `pending` it replaces.
        expect(done.server_status).toBe('');
        expect(done.remote_status).toBe('delivered');
        await backend.stop();
    });

    it('keeps an account\'s WebSocket URL, and an empty one puts it back on TCP', async () => {
        const backend = await boot();
        const api = new TackyApi(backend);
        expect((await api.accountGet(ACCOUNT)).websocket_url).toBe('');

        api.accountAdd({ acc: ACCOUNT, password: 'pw', websocket_url: 'wss://another.im/xmpp-websocket' });
        expect((await api.accountGet(ACCOUNT)).websocket_url).toBe('wss://another.im/xmpp-websocket');

        // A password-only add leaves the URL alone: the key is what counts.
        api.accountAdd({ acc: ACCOUNT, password: 'pw2' });
        expect((await api.accountGet(ACCOUNT)).websocket_url).toBe('wss://another.im/xmpp-websocket');

        api.accountSet(ACCOUNT, { websocket_url: '' });
        expect((await api.accountGet(ACCOUNT)).websocket_url).toBe('');
        await backend.stop();
    });

    it('keeps an account\'s custom server, refuses a bad port, and "" clears each column', async () => {
        const backend = await boot();
        const api = new TackyApi(backend);
        let info = await api.accountGet(ACCOUNT);
        expect([info.host, info.port, info.tls]).toEqual(['', null, '']);

        api.accountAdd({ acc: ACCOUNT, password: 'pw', host: 'xmpp.another.im', port: 5223, tls: 'direct' });
        info = await api.accountGet(ACCOUNT);
        expect([info.host, info.port, info.tls]).toEqual(['xmpp.another.im', 5223, 'direct']);

        // A password-only add leaves them alone.
        api.accountAdd({ acc: ACCOUNT, password: 'pw2' });
        info = await api.accountGet(ACCOUNT);
        expect([info.host, info.port, info.tls]).toEqual(['xmpp.another.im', 5223, 'direct']);

        api.accountSet(ACCOUNT, { port: '', tls: '' });
        info = await api.accountGet(ACCOUNT);
        expect([info.host, info.port, info.tls]).toEqual(['xmpp.another.im', null, '']);
        api.accountSet(ACCOUNT, { host: '' });
        expect((await api.accountGet(ACCOUNT)).host).toBe('');

        // What `account.tcl` says to a port that is not one.
        api.accountSet(ACCOUNT, { port: 70000 });
        await expect(api.accountGet(ACCOUNT)).resolves.toMatchObject({ port: null });
        await backend.stop();
    });

    it('signs in with a custom server only when one was typed', async () => {
        const backend = await boot();
        const sent: unknown[][] = [];
        const store = new Store(backend);
        store.api.accountAdd = (fields) => void sent.push(['add', fields]);
        store.api.accountEnable = () => undefined;
        store.signIn('me@another.im', 'pw', '', { host: ' ', port: 0, directTls: false });
        store.signIn('me@another.im', 'pw', '', { host: ' xmpp.another.im ', port: 5223, directTls: true });
        store.signIn('me@another.im', 'pw', 'wss://another.im/ws', { port: 70000, directTls: true });
        expect(sent).toEqual([
            ['add', { acc: 'me@another.im', password: 'pw' }],
            ['add', { acc: 'me@another.im', password: 'pw', host: 'xmpp.another.im', port: 5223, tls: 'direct' }],
            ['add', { acc: 'me@another.im', password: 'pw', websocket_url: 'wss://another.im/ws', tls: 'direct' }],
        ]);
        await backend.stop();
    });

    it('signs in with a URL only when one was typed', async () => {
        const backend = await boot();
        const sent: unknown[][] = [];
        const store = new Store(backend);
        store.api.accountAdd = (fields) => void sent.push(['add', fields]);
        store.api.accountEnable = (acc) => void sent.push(['enable', acc]);
        // Which accounts wait for a route, read as the app's start reads it.
        await routeHold(store).load();
        store.signIn('me@another.im', 'pw', '  ');
        store.signIn('me@another.im', 'pw', ' wss://another.im/ws ');
        expect(sent).toEqual([
            ['add', { acc: 'me@another.im', password: 'pw' }],
            ['enable', 'me@another.im'],
            ['add', { acc: 'me@another.im', password: 'pw', websocket_url: 'wss://another.im/ws' }],
            ['enable', 'me@another.im'],
        ]);
        await backend.stop();
    });

    it('records a connection state per account', async () => {
        const backend = await boot();
        const store = new Store(backend);
        await store.begin();
        await new Promise((r) => setTimeout(r, 600));
        expect(store.state.connState[ACCOUNT]).toBe('connected');
        await backend.stop();
    });
});

describe('the mock\'s one-emoji rule, tacky\'s reaction_is_one_emoji', () => {
    it('takes one emoji, a ZWJ sequence, a skin tone, a flag, a keycap and a variation selector', () => {
        for (const e of ['\u{1f44d}', '❤️', '\u{1f468}‍\u{1f469}‍\u{1f467}', '\u{1f44d}\u{1f3fd}', '\u{1f1ea}\u{1f1ea}', '1️⃣', '\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}']) {
            expect(isOneEmoji(e), e).toBe(true);
        }
    });

    it('refuses text, two emoji, a bare digit, a lone modifier or joiner, and the empty string', () => {
        for (const e of ['', '+1', 'ok', ':)', '\u{1f44d}\u{1f44d}', '7', '‍', '\u{1f3fd}', '\u{1f44d}‍', '\u{1f44d} ', '\u{1f1ea}\u{1f1ea}\u{1f1eb}']) {
            expect(isOneEmoji(e), JSON.stringify(e)).toBe(false);
        }
    });
});
