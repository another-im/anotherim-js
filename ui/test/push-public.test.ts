// @vitest-environment happy-dom
/*
 * r12 FP-1: an account whose own server speaks standard XEP-0357 but lists
 * no App Server of ours pushes through another.im's public one
 * (push.another.im, libtacky's `push set_public_target` since 1.2.17);
 * fallback order own server's -> public -> none.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import { APUSH_NS, FCM_NS, KEY_NODE, PUBLIC_SERVICE, Push, SERVER_MUTE_LISTS, WEBPUSH_NS, encodeNode, type PushEnv, type ShellPush } from '../src/state/push.js';
import type { PushRecord } from '../src/push/keystore.js';
import type { JsonValue } from '../src/protocol/frames.js';
import { fromBase64 } from '../src/push/envelope.js';
import { pushNotice } from '../src/push/handle.js';
import { fakeBackend, flush } from './fake-transport.js';

const VAPID = 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U';
const ACC = 'ann@foreign.example';

function fakeRegistration(endpoint = 'https://push.example.net/wpush/abc') {
    let current: { endpoint: string; key: string } | null = null;
    const sub = () => ({
        endpoint: current!.endpoint,
        options: { applicationServerKey: fromBase64(current!.key).buffer },
        toJSON: () => ({ endpoint: current!.endpoint, keys: { p256dh: 'BP256', auth: 'AUTH' } }),
        unsubscribe: vi.fn(async () => {
            current = null;
            return true;
        }),
    });
    const subscribe = vi.fn(async ({ applicationServerKey }: { applicationServerKey: Uint8Array }) => {
        current = { endpoint, key: Buffer.from(applicationServerKey).toString('base64url') };
        return sub();
    });
    return { subscribe, reg: { pushManager: { subscribe, getSubscription: async () => (current ? sub() : null) } } as unknown as ServiceWorkerRegistration };
}

async function setup(over: Partial<PushEnv> = {}, enabledAtStart: boolean | null = true) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    // The server filter's switch as a backend answers it: off, never set.
    transport.event('setting', 'Changed', { key: SERVER_MUTE_LISTS, value: '0' });
    // What a session coming up runs (Store's conn State `connected`).
    const connected: Array<(acc: string) => void> = [];
    vi.spyOn(store, 'onConnected').mockImplementation((fn) => (connected.push(fn), () => undefined));
    const records = new Map<string, PushRecord>();
    let enabled = enabledAtStart;
    const e: PushEnv = {
        supported: () => true,
        permission: () => 'granted',
        requestPermission: async () => 'granted',
        registration: async () => fakeRegistration().reg,
        x25519: async () => true,
        keystore: {
            get: async (acc) => records.get(acc),
            put: async (r) => (records.set(r.acc, r), r.acc),
            remove: async (acc) => void records.delete(acc),
            all: async () => [...records.values()],
        },
        enabled: { get: () => enabled, set: (on) => (enabled = on) },
        ...over,
    };
    const push = new Push(store, e);
    const connect = (acc: string) => connected.forEach((fn) => fn(acc));
    return { transport, store, push, records, connect };
}

async function settle(n = 20) {
    for (let i = 0; i < n; i++) await flush();
}

type T = Awaited<ReturnType<typeof setup>>['transport'];

/** The account's own server lists nothing of ours, before and after a fresh sweep. */
async function noOwnService(transport: T, acc = ACC) {
    transport.answer('search', 'services', [{ jid: 'upload.foreign.example', features: ['urn:xmpp:http:upload:0'] }]);
    await settle();
    transport.answer('search', 'services', []);
    transport.event('search', 'Services', { acc, services: [] });
    await settle();
}

/** Everything the page sent to the public App Server, by any way. */
function toPublic(transport: T) {
    return transport.sent.filter(
        ([m, method, args]) =>
            (m === 'push' && (method === 'support' || method === 'set_public_target')) ||
            ((m === 'adhoc' || m === 'disco') && (args as { jid?: string } | undefined)?.jid === PUBLIC_SERVICE),
    );
}

afterEach(() => {
    vi.useRealTimers();
});

describe('Push through the public App Server', () => {
    it('with none of ours on its server, registers at push.another.im with its key, the node and the tag, and says so', async () => {
        const { transport, push, records } = await setup();
        const done = push.register(ACC);
        await settle();
        await noOwnService(transport);
        expect(transport.calls('push', 'support').at(-1)?.[0]).toEqual({ acc: ACC });
        transport.answer('push', 'support', { standard: 'supported', tacky: [] });
        await settle();
        expect(transport.calls('adhoc', 'execute').at(-1)?.[0]).toEqual({ acc: ACC, jid: PUBLIC_SERVICE, node: KEY_NODE });
        transport.answer('adhoc', 'execute', {
            status: 'completed',
            form: { fields: [{ var: 'vapid-public-key', value: [VAPID] }, { var: 'push-module', value: ['webpush'] }] },
        });
        await settle();
        const rec = records.get(ACC)!;
        expect(transport.calls('push', 'set_public_target').at(-1)?.[0]).toEqual({
            acc: ACC,
            serviceJid: PUBLIC_SERVICE,
            node: encodeNode('https://push.example.net/wpush/abc', 'BP256', 'AUTH', rec.tag),
            module: 'webpush',
            tag: rec.tag,
            // for libtacky to send to an account server with a mod_apush alone
            options: { apushCalls: 'also', ...(rec.publicKey ? { apushEncryptionPublicKey: rec.publicKey } : {}) },
            muteLists: false,
        });
        // Never set_target: the apush fields go with set_public_target, which
        // keeps them from a server without a mod_apush (libtacky 1.5.0).
        expect(transport.calls('push', 'set_target')).toHaveLength(0);
        transport.answer('push', 'set_public_target', '');
        await done;
        expect(push.state.accounts[ACC]).toEqual({ status: 'on', detail: '', service: PUBLIC_SERVICE, public: true });
        expect(records.get(ACC)).toMatchObject({ service: PUBLIC_SERVICE, public: true, module: 'webpush', muteLists: false });
    });

    it('with the server filter on, a public target asks for the mute lists too (sent only where a mod_apush runs)', async () => {
        const { transport, push } = await setup();
        transport.event('setting', 'Changed', { key: SERVER_MUTE_LISTS, value: '1' });
        await settle();
        const done = push.register(ACC);
        await settle();
        await noOwnService(transport);
        transport.answer('push', 'support', { standard: 'supported', tacky: [], apush: true });
        await settle();
        transport.answer('adhoc', 'execute', {
            status: 'completed',
            form: { fields: [{ var: 'vapid-public-key', value: [VAPID] }, { var: 'push-module', value: ['webpush'] }] },
        });
        await settle();
        expect(transport.calls('push', 'set_public_target').at(-1)?.[0]).toMatchObject({ muteLists: true, options: { apushCalls: 'also' } });
        transport.answer('push', 'set_public_target', '');
        await done;
    });

    it("the account's own App Server comes first: no public path asked", async () => {
        const { transport, push } = await setup();
        const done = push.register(ACC);
        await settle();
        transport.answer('search', 'services', [{ jid: 'push.foreign.example', features: [WEBPUSH_NS] }]);
        await settle();
        transport.answer('adhoc', 'execute', { status: 'completed', form: { fields: [{ var: 'vapid-public-key', value: [VAPID] }] } });
        await settle();
        transport.answer('push', 'set_target', '');
        await done;
        expect(toPublic(transport)).toEqual([]);
        expect(push.state.accounts[ACC]).toEqual({ status: 'on', detail: '', service: 'push.foreign.example' });
    });

    const answers: Array<[string, JsonValue]> = [
        ['a server without XEP-0357', { standard: 'unsupported', tacky: [] }],
        ['a server with an App Server of ours for another way', { standard: 'supported', tacky: [{ jid: 'push.foreign.example', features: [FCM_NS] }] }],
    ];
    for (const [why, answer] of answers) {
        it(`${why} is no service, and push.another.im is never asked`, async () => {
            const { transport, push } = await setup();
            const done = push.register(ACC);
            await settle();
            await noOwnService(transport);
            transport.answer('push', 'support', answer);
            await done;
            expect(push.state.accounts[ACC]).toEqual({ status: 'no-service', detail: 'This server offers no web push service.', service: '' });
            expect(transport.calls('adhoc', 'execute')).toHaveLength(0);
            expect(transport.calls('push', 'set_public_target')).toHaveLength(0);
        });
    }

    it('a disco that misses the own App Server once never moves a registration made there to the public path (M17)', async () => {
        const { transport, push, records } = await setup();
        records.set(ACC, { acc: ACC, tag: 'TAG', privateKey: null, publicKey: 'K', node: 'OWN-NODE', service: 'push.foreign.example', module: 'webpush' });
        const done = push.register(ACC);
        await settle();
        await noOwnService(transport);
        if (transport.calls('push', 'support').length) transport.answer('push', 'support', { standard: 'supported', tacky: [] });
        await settle();
        expect(toPublic(transport).filter(([, method]) => method !== 'support')).toEqual([]);
        await done;
        expect(transport.calls('push', 'remove_target')).toHaveLength(0);
        expect(push.state.accounts[ACC]).toMatchObject({ status: 'on', service: 'push.foreign.example' });
        expect(records.get(ACC)?.service).toBe('push.foreign.example');
    });

    it('a libtacky without `push support` (before 1.2.17) is no service, as before', async () => {
        const { transport, push } = await setup();
        const done = push.register(ACC);
        await settle();
        await noOwnService(transport);
        transport.fail('push', 'support', 'unknown method push support');
        await done;
        expect(push.state.accounts[ACC]?.status).toBe('no-service');
        expect(transport.calls('adhoc', 'execute')).toHaveLength(0);
        expect(transport.calls('push', 'set_public_target')).toHaveLength(0);
    });

    it('an account on another.im itself never takes the public path', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const { transport, push } = await setup();
        const done = push.register('ann@another.im');
        await settle();
        transport.answer('search', 'services', []);
        await settle();
        transport.answer('search', 'services', []);
        await vi.advanceTimersByTimeAsync(16_000);
        await done;
        expect(transport.calls('push', 'support')).toHaveLength(0);
        expect(push.state.accounts['ann@another.im']?.status).toBe('no-service');
    });

    it('a refused register command is the error it names', async () => {
        const { transport, push } = await setup();
        const done = push.register(ACC);
        await settle();
        await noOwnService(transport);
        transport.answer('push', 'support', { standard: 'unknown', tacky: [] });
        await settle();
        transport.answer('adhoc', 'execute', { status: 'completed', form: { fields: [{ var: 'vapid-public-key', value: [VAPID] }] } });
        await settle();
        transport.fail('push', 'set_public_target', 'push set_public_target: the App Server refused (resource-constraint)');
        await done;
        expect(push.state.accounts[ACC]?.status).toBe('error');
        expect(push.state.accounts[ACC]?.detail).toContain('The server is busy');
    });

    it('contacts nothing, push.another.im least of all, before the reader turns push on', async () => {
        const { transport, push, connect } = await setup({ optIn: true }, null);
        expect(push.state.enabled).toBe(false);
        connect(ACC);
        await settle();
        expect(transport.sent.filter(([m]) => m === 'push' || m === 'adhoc' || m === 'search' || m === 'disco')).toEqual([]);
        // Turned on: now it registers, and only then asks.
        const on = push.enable([ACC]);
        await settle();
        await noOwnService(transport);
        expect(transport.calls('push', 'support')).toHaveLength(1);
        transport.answer('push', 'support', { standard: 'unsupported', tacky: [] });
        await on;
    });

    it('turning push off withdraws the public target', async () => {
        const { transport, push, records } = await setup();
        records.set(ACC, { acc: ACC, tag: 'TAG', privateKey: null, publicKey: '', node: 'NODE', service: PUBLIC_SERVICE, module: 'webpush', public: true });
        await push.disable();
        expect(transport.calls('push', 'remove_target')).toEqual([[{ acc: ACC, serviceJid: PUBLIC_SERVICE, node: 'NODE' }, undefined]]);
        expect(records.get(ACC)).toMatchObject({ node: '', service: '' });
    });

    it("over FCM, takes the module from push.another.im's disco and declares the token, and tells the shell the way under it", async () => {
        const shell: ShellPush = {
            subscribe: vi.fn(async () => ({ endpoint: '', p256dh: '', auth: '', envelope_key: 'X25519PUB=', token: 'fcm-token-1' })),
            map: vi.fn(async () => {}),
            unsubscribe: vi.fn(async () => {}),
            via: () => 'fcm',
            reads: true,
            registered: vi.fn(),
        };
        const { transport, push, records } = await setup({ shell, x25519: async () => false });
        const done = push.register(ACC);
        await settle();
        await noOwnService(transport);
        transport.answer('push', 'support', { standard: 'supported', tacky: [] });
        await settle();
        expect(transport.calls('disco', 'info').at(-1)?.[0]).toEqual({ acc: ACC, jid: PUBLIC_SERVICE });
        transport.answer('disco', 'info', {
            identities: [],
            features: [FCM_NS],
            forms: [{ fields: [{ var: 'FORM_TYPE', value: [FCM_NS] }, { var: 'push-module', value: ['android'] }] }],
        });
        await settle();
        const tag = records.get(ACC)!.tag;
        const apush = { apushCalls: 'also', apushEncryptionPublicKey: 'X25519PUB=', apushRead: '1' };
        expect(transport.calls('push', 'set_public_target').at(-1)?.[0]).toEqual({
            acc: ACC,
            serviceJid: PUBLIC_SERVICE,
            node: 'fcm-token-1',
            module: 'android',
            tag,
            options: apush,
            muteLists: false,
        });
        transport.answer('push', 'set_public_target', '');
        await done;
        // The tag maps to the account: FCM's contentless push carries it as apushTag.
        expect(shell.map).toHaveBeenCalledWith(tag, ACC);
        expect(shell.registered).toHaveBeenCalledWith(
            expect.objectContaining({ acc: ACC, service: PUBLIC_SERVICE, node: 'fcm-token-1', options: { pushModule: 'android', ...apush }, muteLists: false, via: 'public', way: 'fcm' }),
        );
        expect(push.state.accounts[ACC]).toMatchObject({ status: 'on', public: true });
    });

    // The one build, 0.11: a reader moved from a push app to Google push has records made the other way.
    const upNode = encodeNode('https://push.example/old', 'K', 'A', 'TAG');

    it("a public registration made through a push app is made afresh over FCM: its module is Web Push's, not Google's", async () => {
        const shell: ShellPush = {
            subscribe: vi.fn(async () => ({ endpoint: '', p256dh: '', auth: '', envelope_key: 'X25519PUB=', token: 'fcm-token-1' })),
            map: vi.fn(async () => {}),
            unsubscribe: vi.fn(async () => {}),
            via: () => 'fcm',
        };
        const { transport, push, records } = await setup({ shell, x25519: async () => false });
        records.set(ACC, { acc: ACC, tag: 'TAG', privateKey: null, publicKey: '', node: upNode, service: PUBLIC_SERVICE, module: 'webpush', vapid: 'V', public: true, registeredAt: Date.now() });
        const done = push.register(ACC);
        await settle();
        await noOwnService(transport);
        transport.answer('push', 'support', { standard: 'supported', tacky: [] });
        await settle();
        transport.answer('disco', 'info', {
            identities: [],
            features: [FCM_NS],
            forms: [{ fields: [{ var: 'FORM_TYPE', value: [FCM_NS] }, { var: 'push-module', value: ['android'] }] }],
        });
        await settle();
        expect(transport.calls('push', 'set_public_target').at(-1)?.[0]).toMatchObject({ node: 'fcm-token-1', module: 'android' });
        // The old one goes only once the new one stands.
        expect(transport.calls('push', 'remove_target')).toEqual([]);
        transport.answer('push', 'set_public_target', '');
        await done;
        expect(transport.calls('push', 'remove_target').at(-1)?.[0]).toEqual({ acc: ACC, serviceJid: PUBLIC_SERVICE, node: upNode });
    });

    it('in the call tier, a registration made the other way stands until the unlock: the token is not declared with its module', async () => {
        for (const pub of [true, false]) {
            const shell: ShellPush = {
                subscribe: vi.fn(async () => Promise.reject(new Error('no subscribe while locked'))),
                map: vi.fn(async () => {}),
                unsubscribe: vi.fn(async () => {}),
                via: () => 'fcm',
                current: async () => ({ token: 'fcm-token-1', envelope_key: 'X25519PUB=' }),
                registered: vi.fn(),
            };
            const t = await setup({ shell, x25519: async () => false });
            const real = t.store.state;
            vi.spyOn(t.store, 'state', 'get').mockReturnValue({ ...real, storageStatus: 'call' });
            t.records.set(ACC, { acc: ACC, tag: 'TAG', privateKey: null, publicKey: '', node: upNode, service: 'push.x', module: 'webpush', public: pub });
            const before = t.transport.sent.length;
            await t.push.register(ACC);
            expect(t.transport.sent.slice(before).filter(([m]) => m === 'push')).toEqual([]);
            expect(shell.registered).not.toHaveBeenCalled();
            expect(t.push.state.accounts[ACC]).toMatchObject({ status: 'on' });
        }
    });

    // Forge #264: the new token waited for the unlock; the register command is a plain IQ the call tier sends.
    it('in the call tier, a new node is registered at the public App Server again, never with set_target', async () => {
        const shell: ShellPush = {
            subscribe: vi.fn(async () => Promise.reject(new Error('no subscribe while locked'))),
            map: vi.fn(async () => {}),
            unsubscribe: vi.fn(async () => {}),
            via: () => 'fcm',
            current: async () => ({ token: 'fcm-token-2', envelope_key: 'X25519PUB=' }),
            registered: vi.fn(),
        };
        const t = await setup({ shell, x25519: async () => false });
        const real = t.store.state;
        vi.spyOn(t.store, 'state', 'get').mockReturnValue({ ...real, storageStatus: 'call' });
        t.records.set(ACC, { acc: ACC, tag: 'TAG', privateKey: null, publicKey: '', node: 'fcm-token-1', service: PUBLIC_SERVICE, module: 'android', public: true });
        const done = t.push.register(ACC);
        await settle();
        expect(t.transport.calls('push', 'set_target')).toHaveLength(0);
        // With the apush fields and the reader's choice of the mute lists, as the full registration's
        // (libtacky keeps them from a server without a mod_apush): a new node must not lose them.
        const apush = { apushCalls: 'also', apushEncryptionPublicKey: 'X25519PUB=' };
        expect(t.transport.calls('push', 'set_public_target').at(-1)?.[0]).toEqual({
            acc: ACC,
            serviceJid: PUBLIC_SERVICE,
            node: 'fcm-token-2',
            module: 'android',
            tag: 'TAG',
            options: apush,
            muteLists: false,
        });
        t.transport.answer('push', 'set_public_target', '');
        await done;
        await settle();
        expect(t.transport.calls('push', 'remove_target').at(-1)?.[0]).toEqual({ acc: ACC, serviceJid: PUBLIC_SERVICE, node: 'fcm-token-1' });
        expect(t.records.get(ACC)).toMatchObject({ node: 'fcm-token-2', public: true });
        expect(shell.registered).toHaveBeenCalledWith(
            expect.objectContaining({ acc: ACC, node: 'fcm-token-2', via: 'public', way: 'fcm', options: { pushModule: 'android', ...apush }, muteLists: false }),
        );
        expect(t.push.state.accounts[ACC]).toMatchObject({ status: 'on', service: PUBLIC_SERVICE, public: true });
        // The same node again: nothing asked.
        const before = t.transport.sent.length;
        await t.push.register(ACC);
        await settle();
        expect(t.transport.sent.slice(before).filter(([m]) => m === 'push')).toEqual([]);
    });

    it('in the call tier, a refused public registration backs off and keeps the old one', async () => {
        let token = 'fcm-token-2';
        const shell: ShellPush = {
            subscribe: vi.fn(async () => Promise.reject(new Error('no subscribe while locked'))),
            map: vi.fn(async () => {}),
            unsubscribe: vi.fn(async () => {}),
            via: () => 'fcm',
            current: async () => ({ token, envelope_key: 'X25519PUB=' }),
            registered: vi.fn(),
        };
        const t = await setup({ shell, x25519: async () => false });
        const real = t.store.state;
        vi.spyOn(t.store, 'state', 'get').mockReturnValue({ ...real, storageStatus: 'call' });
        t.records.set(ACC, { acc: ACC, tag: 'TAG', privateKey: null, publicKey: '', node: 'fcm-token-1', service: PUBLIC_SERVICE, module: 'android', public: true });
        const done = t.push.register(ACC);
        await settle();
        t.transport.fail('push', 'set_public_target', 'Too many requests (resource-constraint)');
        await done;
        await settle();
        expect(t.transport.calls('push', 'remove_target')).toHaveLength(0);
        expect(t.records.get(ACC)).toMatchObject({ node: 'fcm-token-1' });
        expect(shell.registered).not.toHaveBeenCalled();
        // Within its backoff: push.another.im is not asked again.
        token = 'fcm-token-3';
        await t.push.register(ACC);
        await settle();
        expect(t.transport.calls('push', 'set_public_target')).toHaveLength(1);
        expect(t.push.state.accounts[ACC]).toMatchObject({ status: 'on', public: true });
    });
});

describe("a chat app's distributor never delivered (Android, moved to Google push)", () => {
    const upNode = btoa(JSON.stringify({ e: 'https://up.example/x', k: 'K', a: 'A', t: 'TAG' })).replace(/=+$/, '');
    const fcmShell = (dead: boolean): ShellPush => ({
        subscribe: vi.fn(async () => ({ endpoint: '', p256dh: '', auth: '', token: 'fcm-token-1', envelope_key: 'X25519PUB=' })),
        map: vi.fn(async () => {}),
        unsubscribe: vi.fn(async () => {}),
        via: () => 'fcm',
        dead: () => dead,
        registered: vi.fn(),
    });

    it('its registration is not push that is on where the server has no service for Google push; a working push app\'s is', async () => {
        for (const dead of [true, false]) {
            const t = await setup({ shell: fcmShell(dead), x25519: async () => false });
            t.records.set(ACC, { acc: ACC, tag: 'TAG', privateKey: null, publicKey: '', node: upNode, service: 'push.own.example', module: 'webpush' });
            void t.push.register(ACC);
            await settle();
            await noOwnService(t.transport);
            await settle();
            expect(t.push.state.accounts[ACC]?.status === 'on').toBe(!dead);
        }
    });

    it('in the call tier it is not said to be on', async () => {
        for (const dead of [true, false]) {
            const shell = { ...fcmShell(dead), current: async () => ({ token: 'fcm-token-1', envelope_key: 'X25519PUB=' }) };
            const t = await setup({ shell, x25519: async () => false });
            const real = t.store.state;
            vi.spyOn(t.store, 'state', 'get').mockReturnValue({ ...real, storageStatus: 'call' });
            t.records.set(ACC, { acc: ACC, tag: 'TAG', privateKey: null, publicKey: '', node: upNode, service: 'push.own.example', module: 'webpush' });
            await t.push.register(ACC);
            await settle();
            expect(t.push.state.accounts[ACC]?.status === 'on').toBe(!dead);
        }
    });
});

describe('a public registration is made once, then left to libtacky', () => {
    /** One registration through to its end, answering what it asks; returns what was asked of push.another.im. */
    async function run(transport: T, push: Push, answerKey = true) {
        const before = transport.sent.length;
        const done = push.register(ACC);
        await settle();
        await noOwnService(transport);
        transport.answer('push', 'support', { standard: 'supported', tacky: [] });
        await settle();
        const asked = () => transport.sent.slice(before);
        if (answerKey && asked().some(([m, method]) => m === 'adhoc' && method === 'execute')) {
            transport.answer('adhoc', 'execute', { status: 'completed', form: { fields: [{ var: 'vapid-public-key', value: [VAPID] }, { var: 'push-module', value: ['webpush'] }] } });
            await settle();
        }
        if (asked().some(([m, method]) => m === 'push' && method === 'set_public_target')) transport.answer('push', 'set_public_target', '');
        await done;
        return asked().filter(([m, method, args]) => (m === 'push' && method === 'set_public_target') || (args as { jid?: string } | undefined)?.jid === PUBLIC_SERVICE);
    }

    it('N connects, one register', async () => {
        const { transport, push } = await setup();
        const first = await run(transport, push);
        expect(first.map(([m, method]) => `${m} ${method}`)).toEqual(['adhoc execute', 'push set_public_target']);
        for (let i = 0; i < 5; i++) {
            expect(await run(transport, push)).toEqual([]);
            expect(push.state.accounts[ACC]).toMatchObject({ status: 'on', service: PUBLIC_SERVICE, public: true });
        }
        expect(transport.calls('push', 'set_public_target')).toHaveLength(1);
        expect(transport.calls('adhoc', 'execute')).toHaveLength(1);
    });

    it('registers again when the reader turns the server filter, so libtacky hears the choice', async () => {
        const { transport, push } = await setup();
        await run(transport, push);
        expect(transport.calls('push', 'set_public_target').at(-1)?.[0]).toMatchObject({ muteLists: false });
        transport.event('setting', 'Changed', { key: SERVER_MUTE_LISTS, value: '1' });
        await settle();
        // The flip registers by itself or not: either way the next registration carries it.
        if (transport.calls('push', 'set_public_target').length === 1) await run(transport, push);
        else transport.answer('push', 'set_public_target', '');
        await settle();
        expect(transport.calls('push', 'set_public_target').at(-1)?.[0]).toMatchObject({ muteLists: true });
        expect(transport.calls('push', 'set_public_target').length).toBeGreaterThan(1);
    });

    it('registers again for a new subscription, and a day on', async () => {
        const { transport, push, records } = await setup();
        await run(transport, push);
        // The browser's subscription rotated: a new node needs its own secret.
        records.set(ACC, { ...records.get(ACC)!, stale: true });
        expect((await run(transport, push)).map(([, method]) => method)).toEqual(['execute', 'set_public_target']);
        expect(await run(transport, push)).toEqual([]);
        // A day after: once more, so a rotated key heals.
        records.set(ACC, { ...records.get(ACC)!, registeredAt: Date.now() - 25 * 3600_000 });
        expect((await run(transport, push)).map(([, method]) => method)).toEqual(['execute', 'set_public_target']);
        expect(transport.calls('push', 'set_public_target')).toHaveLength(3);
    });

    it('a refused register backs off: not asked again before its time, once after', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const { transport, push } = await setup();
        const done = push.register(ACC);
        await settle();
        await noOwnService(transport);
        transport.answer('push', 'support', { standard: 'supported', tacky: [] });
        await settle();
        transport.answer('adhoc', 'execute', { status: 'completed', form: { fields: [{ var: 'vapid-public-key', value: [VAPID] }] } });
        await settle();
        transport.fail('push', 'set_public_target', 'The push service refused the registration (resource-constraint)');
        await done;
        expect(push.state.accounts[ACC]?.status).toBe('error');
        // Connects within the minute: nothing asked of push.another.im.
        for (let i = 0; i < 3; i++) expect(await run(transport, push)).toEqual([]);
        expect(push.state.accounts[ACC]).toMatchObject({ status: 'error', detail: expect.stringContaining('The server is busy') });
        await vi.advanceTimersByTimeAsync(61_000);
        expect((await run(transport, push)).map(([, method]) => method)).toEqual(['execute', 'set_public_target']);
        expect(push.state.accounts[ACC]?.status).toBe('on');
    });
});

describe('push.another.im listed by another server as its own', () => {
    const LISTED = [{ jid: PUBLIC_SERVICE, features: [WEBPUSH_NS] }];
    const NODE = (tag: string) => encodeNode('https://push.example.net/wpush/abc', 'BP256', 'AUTH', tag);
    const old = (over: Partial<PushRecord> = {}): PushRecord => ({ acc: ACC, tag: 'TAG', privateKey: null, publicKey: 'K', node: NODE('TAG'), service: PUBLIC_SERVICE, module: 'webpush', ...over });

    /** One registration; `features` of the account's own disco#info, null for no answer. */
    async function run(t: Awaited<ReturnType<typeof setup>>, features: string[] | null, refused = false) {
        const { transport, push } = t;
        const before = transport.sent.length;
        const asked = () => transport.sent.slice(before).filter(([m]) => m !== 'search' && m !== 'setting');
        const has = (m: string, method: string) => asked().some(([a, b]) => a === m && b === method);
        const done = push.register(ACC);
        await settle();
        transport.answer('search', 'services', LISTED);
        await settle();
        expect(transport.calls('disco', 'info').at(-1)?.[0]).toEqual({ acc: ACC, jid: ACC });
        if (features) transport.answer('disco', 'info', { identities: [], features, forms: [] });
        else transport.fail('disco', 'info', 'remote-server-timeout');
        await settle();
        // Its services name push.another.im: that is no App Server of its own.
        if (has('push', 'support')) transport.answer('push', 'support', { standard: 'supported', tacky: LISTED });
        await settle();
        if (has('adhoc', 'execute')) transport.answer('adhoc', 'execute', { status: 'completed', form: { fields: [{ var: 'vapid-public-key', value: [VAPID] }, { var: 'push-module', value: ['webpush'] }] } });
        await settle();
        if (has('push', 'set_target')) transport.answer('push', 'set_target', '');
        if (has('push', 'set_public_target')) {
            if (refused) transport.fail('push', 'set_public_target', 'forbidden');
            else transport.answer('push', 'set_public_target', '');
        }
        await done;
        return asked().filter(([m]) => m === 'push').map(([, method]) => method);
    }

    it('without a mod_apush there it takes the public path, never set_target', async () => {
        const t = await setup();
        expect(await run(t, ['urn:xmpp:push:0'])).toEqual(['support', 'set_public_target']);
        expect(t.push.state.accounts[ACC]).toMatchObject({ status: 'on', service: PUBLIC_SERVICE, public: true });
        expect(t.records.get(ACC)).toMatchObject({ service: PUBLIC_SERVICE, public: true });
    });

    it('with a mod_apush there it is its own App Server, as before', async () => {
        const t = await setup();
        t.records.set(ACC, old());
        expect(await run(t, ['urn:xmpp:push:0', APUSH_NS])).toEqual(['set_target']);
        expect(t.push.state.accounts[ACC]).toEqual({ status: 'on', detail: '', service: PUBLIC_SERVICE });
    });

    it('a registration an older version made with set_target is withdrawn and moved, once', async () => {
        const t = await setup();
        t.records.set(ACC, old());
        expect(await run(t, ['urn:xmpp:push:0'])).toEqual(['remove_target', 'support', 'set_public_target']);
        expect(t.transport.calls('push', 'remove_target').at(-1)?.[0]).toEqual({ acc: ACC, serviceJid: PUBLIC_SERVICE, node: NODE('TAG') });
        expect(t.records.get(ACC)).toMatchObject({ node: NODE('TAG'), public: true });
        expect(await run(t, ['urn:xmpp:push:0'])).toEqual(['support']);
    });

    it('withdrawn it stays so when the public path refuses', async () => {
        const t = await setup();
        t.records.set(ACC, old());
        await run(t, ['urn:xmpp:push:0'], true);
        expect(t.push.state.accounts[ACC]?.status).toBe('error');
        expect(t.records.get(ACC)).toMatchObject({ node: '', service: '' });
        expect(t.transport.calls('push', 'set_target')).toHaveLength(0);
    });

    it("withdrawn, the phone's shell declares it for no new endpoint either", async () => {
        const withdrawn = vi.fn();
        const shell: ShellPush = {
            subscribe: vi.fn(async () => ({ endpoint: 'https://up.example/1', p256dh: 'BP', auth: 'AU', envelope_key: 'K' })),
            map: vi.fn(async () => {}),
            unsubscribe: vi.fn(async () => {}),
            via: () => 'unifiedpush',
            registered: vi.fn(),
            withdrawn,
        };
        const t = await setup({ shell });
        t.records.set(ACC, old());
        expect(await run(t, ['urn:xmpp:push:0'], true)).toContain('remove_target');
        expect(withdrawn.mock.calls).toEqual([[ACC]]);
        expect(shell.registered).not.toHaveBeenCalled();
    });

    it('without an answer a registration made before stands and is asked again; a new one takes the public path', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const t = await setup();
        t.records.set(ACC, old());
        expect(await run(t, null)).toEqual([]);
        expect(t.push.state.accounts[ACC]).toMatchObject({ status: 'on', service: PUBLIC_SERVICE });
        const asked = t.transport.calls('search', 'services').length;
        await vi.advanceTimersByTimeAsync(61_000);
        expect(t.transport.calls('search', 'services').length).toBeGreaterThan(asked);
        // libtacky keeps the apush fields until the server has named its mod_apush.
        expect(await run(await setup(), null)).toEqual(['support', 'set_public_target']);
    });
});

describe("the public App Server's contentless push in the service worker", () => {
    it('says New message and the account, no sender, and opens the app', async () => {
        const rec: PushRecord = { acc: ACC, tag: 'TAG', privateKey: null, publicKey: '', node: 'N', service: PUBLIC_SERVICE, public: true };
        const none = { get: async () => undefined };
        const { title, options } = await pushNotice({ v: 2, kind: 'message', t: 'TAG' }, rec, { names: none, mutes: none });
        expect(title).toBe('another.im');
        expect(options.body).toBe(`New message (${ACC})`);
        expect(options.data).toEqual({ acc: ACC, jid: '' });
    });
});
