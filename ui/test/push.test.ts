// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import { APUSH_NS, FCM_NS, KEY_NODE, Push, SERVER_MUTE_LISTS, WEBPUSH_NS, encodeNode, serverMuteListsShown, type PushEnv, type ShellPush } from '../src/state/push.js';
import { AccountsState } from '../src/state/accounts.js';
import { derivedTagFor, type PushRecord } from '../src/push/keystore.js';
import type { JsonValue } from '../src/protocol/frames.js';
import { fromBase64, toBase64 as toB64 } from '../src/push/envelope.js';
import { newMessages, notice } from '../src/push/notice.js';
import type { Summary } from '../src/push/envelope.js';
import { Notifications, keyFor, type Alert, type Notifier } from '../src/state/notifications.js';
import { seededStore } from './seeded-store.js';
import { waitUntil } from './timing.js';
import { fakeBackend, flush } from './fake-transport.js';

const VAPID = 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U';

/** A PushManager and its subscription, as far as push.ts touches them. */
function fakeRegistration(endpoint = 'https://push.example.net/wpush/abc') {
    let current: { endpoint: string; key: string } | null = null;
    const subscribe = vi.fn(async ({ applicationServerKey }: { applicationServerKey: Uint8Array }) => {
        current = { endpoint, key: Buffer.from(applicationServerKey).toString('base64url') };
        return sub();
    });
    const sub = () => ({
        endpoint: current!.endpoint,
        options: { applicationServerKey: fromBase64(current!.key).buffer },
        toJSON: () => ({ endpoint: current!.endpoint, keys: { p256dh: 'BP256', auth: 'AUTH' } }),
        unsubscribe: vi.fn(async () => {
            current = null;
            return true;
        }),
    });
    return {
        subscribe,
        reg: { pushManager: { subscribe, getSubscription: async () => (current ? sub() : null) } } as unknown as ServiceWorkerRegistration,
    };
}

function env(over: Partial<PushEnv> = {}, reg = fakeRegistration().reg) {
    const records = new Map<string, PushRecord>();
    let enabled = false;
    const e: PushEnv = {
        supported: () => true,
        permission: () => 'granted',
        requestPermission: async () => 'granted',
        registration: async () => reg,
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
    return { e, records };
}

/** Leave the server filter's switch unread, to see a registration read it first. */
const seedFilter = { unread: false };

/** Let the controller's awaits and the fake backend's answers interleave. */
async function settle(n = 20) {
    for (let i = 0; i < n; i++) await flush();
}

async function setup(over: Partial<PushEnv> = {}, reg?: ServiceWorkerRegistration) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    // The server filter's switch as a backend answers it: off, never set.
    if (!seedFilter.unread) transport.event('setting', 'Changed', { key: SERVER_MUTE_LISTS, value: '0' });
    const { e, records } = env(over, reg);
    const push = new Push(store, e);
    return { transport, store, push, records };
}

/** Answer the discovery a registration begins with. */
function answerDiscovery(transport: Awaited<ReturnType<typeof fakeBackend>>['transport'], features = [WEBPUSH_NS], jid = 'push.another.im') {
    transport.answer('search', 'services', [
        { jid: 'upload.another.im', features: ['urn:xmpp:http:upload:0'] },
        { jid, category: 'pubsub', type: 'push', features },
    ]);
}

describe('Push', () => {
    it('finds the service, takes its key, subscribes, and declares the target', async () => {
        const { reg, subscribe } = fakeRegistration();
        const { transport, push, records } = await setup({}, reg);
        const done = push.register('ann@another.im');
        await settle();
        answerDiscovery(transport);
        await settle();
        expect(transport.calls('adhoc', 'execute')[0]?.[0]).toEqual({ acc: 'ann@another.im', jid: 'push.another.im', node: KEY_NODE });
        transport.answer('adhoc', 'execute', {
            status: 'completed',
            form: { fields: [{ var: 'vapid-public-key', value: [VAPID] }, { var: 'push-module', value: ['webpush'] }] },
        });
        await settle();
        expect(subscribe).toHaveBeenCalledOnce();
        const [args] = transport.calls('push', 'set_target').at(-1)!;
        const rec = records.get('ann@another.im')!;
        expect(args).toEqual({
            acc: 'ann@another.im',
            serviceJid: 'push.another.im',
            node: encodeNode('https://push.example.net/wpush/abc', 'BP256', 'AUTH', rec.tag),
            options: { pushModule: 'webpush', apushCalls: 'also', apushEncryptionPublicKey: rec.publicKey },
            // "Filter notifications on the server" is off by default: no mute lists.
            muteLists: false,
        });
        // The key tacky is given is the raw 32-byte X25519 public key.
        expect(fromBase64(rec.publicKey)).toHaveLength(32);
        expect(rec.privateKey?.extractable).toBe(false);
        transport.answer('push', 'set_target', '');
        await done;
        expect(push.state.accounts['ann@another.im']?.status).toBe('on');
        expect(records.get('ann@another.im')?.node).toBe(args.node);
    });

    it('keeps the key as a JWK where IndexedDB refuses the key object, as WebKit on iOS does', async () => {
        const { reg } = fakeRegistration();
        const records = new Map<string, PushRecord>();
        const put = vi.fn(async (r: PushRecord) => {
            if (r.privateKey) throw new DOMException('Failed to store record in an IDBObjectStore: An object could not be cloned.', 'DataCloneError');
            records.set(r.acc, r);
            return r.acc;
        });
        const keystore = { get: async (acc: string) => records.get(acc), put, remove: async (acc: string) => void records.delete(acc), all: async () => [...records.values()] };
        const { transport, push } = await setup({ keystore }, reg);
        const done = push.register('ann@another.im');
        await settle();
        answerDiscovery(transport);
        await settle();
        transport.answer('adhoc', 'execute', { status: 'completed', form: { fields: [{ var: 'vapid-public-key', value: [VAPID] }] } });
        await settle();
        transport.answer('push', 'set_target', '');
        await done;
        expect(push.state.accounts['ann@another.im']).toMatchObject({ status: 'on', detail: '' });
        const rec = records.get('ann@another.im')!;
        expect(rec.privateKey).toBeNull();
        expect(rec.privateJwk).toMatchObject({ kty: 'OKP', crv: 'X25519' });
        // The JWK is the private half of the public key the server seals to.
        const pub = await crypto.subtle.importKey('jwk', { ...rec.privateJwk!, d: undefined }, { name: 'X25519' }, true, []);
        expect(toB64(await crypto.subtle.exportKey('raw', pub))).toBe(rec.publicKey);
        const [args] = transport.calls('push', 'set_target').at(-1)!;
        expect((args as { options: Record<string, string> }).options.apushEncryptionPublicKey).toBe(rec.publicKey);
        // The next registration reuses the kept key rather than making another.
        const again = push.register('ann@another.im');
        await settle();
        answerDiscovery(transport);
        await settle();
        transport.answer('adhoc', 'execute', { status: 'completed', form: { fields: [{ var: 'vapid-public-key', value: [VAPID] }] } });
        await settle();
        transport.answer('push', 'set_target', '');
        await again;
        expect(records.get('ann@another.im')!.privateJwk).toEqual(rec.privateJwk);
    });

    it('withdraws a removed account before it goes, and keeps nothing of it', async () => {
        const maps: Array<[string, string]> = [];
        const shell: ShellPush = {
            subscribe: async () => Promise.reject(new Error('not here')),
            map: async (tag, acc) => void maps.push([tag, acc]),
            unsubscribe: async () => undefined,
        };
        const { transport, store, push, records } = await setup({ shell });
        store.feature('push', () => push);
        records.set('ann@another.im', { acc: 'ann@another.im', tag: 'T', privateKey: null, publicKey: '', node: 'NODE', service: 'push.another.im' });
        Object.assign(push.state.accounts, { 'ann@another.im': { status: 'on', detail: '', service: 'push.another.im' } });
        new AccountsState(store).remove('ann@another.im');
        await settle();
        // The disable goes out while the account still exists to send it.
        const order = transport.sent.map(([m, method]) => `${m} ${method}`);
        expect(order.filter((x) => x === 'push remove_target' || x === 'account remove')).toEqual(['push remove_target', 'account remove']);
        expect(transport.calls('push', 'remove_target')[0]?.[0]).toEqual({ acc: 'ann@another.im', serviceJid: 'push.another.im', node: 'NODE' });
        expect(records.has('ann@another.im')).toBe(false);
        expect(maps).toEqual([['T', '']]);
        expect(push.state.accounts['ann@another.im']).toBeUndefined();
    });

    it('declares nothing for an account removed while its registration ran', async () => {
        const { transport, push, records } = await setup();
        const done = push.register('ann@another.im');
        await settle();
        void push.forget('ann@another.im');
        answerDiscovery(transport);
        await settle();
        transport.answer('adhoc', 'execute', { form: { fields: [{ var: 'vapid-public-key', value: [VAPID] }] } });
        await done;
        expect(transport.calls('push', 'set_target')).toEqual([]);
        expect(records.has('ann@another.im')).toBe(false);
        expect(push.state.accounts['ann@another.im']).toBeUndefined();
    });

    it('leaves no listener or timer behind once a fresh sweep answers', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const { transport, push } = await setup();
        const done = push.register('ann@another.im');
        await settle();
        transport.answer('search', 'services', []);
        await settle();
        answerDiscovery(transport);
        await settle();
        transport.answer('adhoc', 'execute', { form: { fields: [{ var: 'vapid-public-key', value: [VAPID] }] } });
        await settle();
        transport.answer('push', 'set_target', '');
        await done;
        expect(push.state.accounts['ann@another.im']?.status).toBe('on');
        expect(vi.getTimerCount()).toBe(0);
        vi.useRealTimers();
    });

    it('puts the mute lists on the registrations only once the server filter is on, and registers every account again when it is flipped', async () => {
        const { transport, store, push, records } = await setup({ enabled: { get: () => true, set: () => undefined } });
        records.set('ann@another.im', { acc: 'ann@another.im', tag: 'T', privateKey: null, publicKey: '', node: 'OLD', service: 'push.another.im', stale: false });
        void push.setServerMuteLists(true);
        expect(transport.calls('setting', 'set').at(-1)?.[0]).toMatchObject({ key: 'push_server_mute_lists', value: '' });
        await settle();
        answerDiscovery(transport);
        await settle();
        transport.answer('adhoc', 'execute', { status: 'completed', form: { fields: [{ var: 'vapid-public-key', value: [VAPID] }] } });
        await settle();
        // On is where the account's server runs our module.
        transport.answer('disco', 'info', { identities: [], features: [APUSH_NS], forms: [] });
        await settle();
        expect(transport.calls('push', 'set_target').at(-1)?.[0].muteLists).toBe(true);
        transport.answer('push', 'set_target', '');
        await settle();
        expect(store.settings.get('push_server_mute_lists')).toBe('');
        // And off again: the next registration declines them.
        void push.setServerMuteLists(false);
        await settle();
        answerDiscovery(transport);
        await settle();
        transport.answer('adhoc', 'execute', { status: 'completed', form: { fields: [{ var: 'vapid-public-key', value: [VAPID] }] } });
        await settle();
        expect(transport.calls('push', 'set_target').at(-1)?.[0].muteLists).toBe(false);
        expect(transport.calls('push', 'set_target')).toHaveLength(2);
    });

    it('declares the lists again once the server filter is read: a cold start registration does not take an unread switch for off', async () => {
        seedFilter.unread = true;
        try {
            const { transport, push, records } = await setup({ enabled: { get: () => true, set: () => undefined } });
            records.set('ann@another.im', { acc: 'ann@another.im', tag: 'T', privateKey: null, publicKey: '', node: 'OLD', service: 'push.another.im', stale: false, muteLists: false });
            // The early read is out, not answered yet; the registration goes
            // with what it said before.
            expect(transport.calls('setting', 'get').some(([a]) => a.key === SERVER_MUTE_LISTS)).toBe(true);
            const first = push.register('ann@another.im');
            await settle();
            answerDiscovery(transport);
            await settle();
            transport.answer('adhoc', 'execute', { status: 'completed', form: { fields: [{ var: 'vapid-public-key', value: [VAPID] }] } });
            await settle();
            expect(transport.calls('push', 'set_target').at(-1)?.[0].muteLists).toBe(false);
            // The switch reads on: once the first is done, it goes again, with the lists.
            transport.answerSettings((k) => (k === SERVER_MUTE_LISTS ? '1' : ''));
            await settle();
            transport.answer('push', 'set_target', '');
            await first;
            await settle();
            answerDiscovery(transport);
            await settle();
            transport.answer('adhoc', 'execute', { status: 'completed', form: { fields: [{ var: 'vapid-public-key', value: [VAPID] }] } });
            await settle();
            expect(transport.calls('push', 'set_target')).toHaveLength(2);
            expect(transport.calls('push', 'set_target').at(-1)?.[0].muteLists).toBe(true);
            transport.answer('push', 'set_target', '');
            await settle();
            expect(records.get('ann@another.im')?.muteLists).toBe(true);
        } finally {
            seedFilter.unread = false;
        }
    });

    it('reads the server filter again as an account connects, its early read refused by a store not open yet', async () => {
        seedFilter.unread = true;
        const connected: Array<(acc: string) => void> = [];
        const spy = vi.spyOn(Store.prototype, 'onConnected').mockImplementation((fn) => {
            connected.push(fn);
            return () => undefined;
        });
        try {
            const { transport, store, push } = await setup({ enabled: { get: () => true, set: () => undefined } });
            const reads = () => transport.calls('setting', 'get').filter(([a]) => a.key === SERVER_MUTE_LISTS).length;
            expect(reads()).toBe(1);
            transport.fail('setting', 'get', 'the store is not open');
            await settle();
            const real = store.state;
            vi.spyOn(store, 'state', 'get').mockReturnValue({ ...real, storageStatus: 'unlocked' });
            for (const fn of connected) fn('ann@another.im');
            await settle();
            expect(reads()).toBe(2);
            transport.answerSettings();
            answerDiscovery(transport);
            await settle();
            transport.answer('adhoc', 'execute', { status: 'completed', form: { fields: [{ var: 'vapid-public-key', value: [VAPID] }] } });
            await settle();
            transport.answer('disco', 'info', { features: [APUSH_NS] });
            await settle();
            expect(transport.calls('push', 'set_target').at(-1)?.[0].muteLists).toBe(true);
            expect(push.state.enabled).toBe(true);
        } finally {
            spy.mockRestore();
            seedFilter.unread = false;
        }
    });

    it('says so when the server offers no web push service', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const { transport, push } = await setup();
        const done = push.register('ann@another.im');
        await settle();
        answerDiscovery(transport, ['urn:xmpp:push:0']);
        await settle();
        transport.answer('search', 'services', []);
        await vi.advanceTimersByTimeAsync(16_000);
        await done;
        expect(push.state.accounts['ann@another.im']?.status).toBe('no-service');
        vi.useRealTimers();
    });

    it('withdraws the old registration when the browser rotated the subscription', async () => {
        const { transport, push, records } = await setup();
        records.set('ann@another.im', {
            acc: 'ann@another.im',
            tag: 'T',
            privateKey: null,
            publicKey: '',
            node: 'OLDNODE',
            service: 'push.another.im',
        });
        const done = push.register('ann@another.im');
        await settle();
        answerDiscovery(transport);
        await settle();
        transport.answer('adhoc', 'execute', { form: { fields: [{ var: 'vapid-public-key', value: [VAPID] }] } });
        await settle();
        // Withdrawn only once the new one is declared.
        expect(transport.calls('push', 'remove_target')).toHaveLength(0);
        transport.answer('push', 'set_target', '');
        await done;
        expect(transport.calls('push', 'remove_target')[0]?.[0]).toEqual({
            acc: 'ann@another.im',
            serviceJid: 'push.another.im',
            node: 'OLDNODE',
        });
    });

    it('registers again on every connect once turned on, and never before', async () => {
        const { transport, push, store } = await setup();
        void store.begin();
        transport.answer('storage', 'status', 'plaintext');
        await settle();
        expect(push.state.enabled).toBe(false);
        transport.event('conn', 'State', { acc: 'ann@another.im', state: 'connected' });
        await settle();
        expect(transport.calls('search', 'services')).toHaveLength(0);
        await push.enable([]);
        transport.event('conn', 'State', { acc: 'ann@another.im', state: 'connecting' });
        transport.event('conn', 'State', { acc: 'ann@another.im', state: 'connected' });
        await settle();
        expect(transport.calls('search', 'services')).toHaveLength(1);
    });

    it('asks nothing when the reader declines the permission', async () => {
        const { transport, push } = await setup({ requestPermission: async () => 'denied', permission: () => 'denied' });
        await push.enable(['ann@another.im']);
        expect(push.state.permission).toBe('denied');
        expect(push.state.enabled).toBe(false);
        expect(transport.sent).toHaveLength(0);
    });

    it('turning off withdraws every target and the subscription', async () => {
        const { transport, push, records } = await setup();
        records.set('a@x', { acc: 'a@x', tag: 't', privateKey: null, publicKey: '', node: 'N', service: 'push.x' });
        await push.disable();
        expect(transport.calls('push', 'remove_target')[0]?.[0]).toEqual({ acc: 'a@x', serviceJid: 'push.x', node: 'N' });
        expect(records.get('a@x')?.node).toBe('');
    });

    it('on the desktop, takes the subscription and the envelope key from the shell', async () => {
        const shell = {
            subscribe: vi.fn(async () => ({
                endpoint: 'https://up.example.org/UP?token=abc',
                p256dh: 'BSHELL',
                auth: 'SAUTH',
                envelope_key: 'X25519PUB=',
            })),
            map: vi.fn(async () => {}),
            unsubscribe: vi.fn(async () => {}),
        };
        const { transport, push, records } = await setup({ shell, x25519: async () => false, enabled: { get: () => true, set: () => {} } });
        const done = push.register('ann@another.im');
        await settle();
        answerDiscovery(transport);
        await settle();
        transport.answer('adhoc', 'execute', { form: { fields: [{ var: 'vapid-public-key', value: [VAPID] }] } });
        await settle();
        expect(shell.subscribe).toHaveBeenCalledWith(VAPID);
        const tag = records.get('ann@another.im')!.tag;
        expect(shell.map).toHaveBeenCalledWith(tag, 'ann@another.im');
        const [args] = transport.calls('push', 'set_target').at(-1)!;
        expect(args).toEqual({
            acc: 'ann@another.im',
            serviceJid: 'push.another.im',
            node: encodeNode('https://up.example.org/UP?token=abc', 'BSHELL', 'SAUTH', tag),
            options: { pushModule: 'webpush', apushCalls: 'also', apushEncryptionPublicKey: 'X25519PUB=' },
            muteLists: false,
        });
        transport.answer('push', 'set_target', '');
        await done;
        expect(push.state.accounts['ann@another.im']?.status).toBe('on');
        await push.disable();
        expect(shell.unsubscribe).toHaveBeenCalled();
    });

    // The native audit 2026-12-07, B5-M1: a tag any server could derive from the address let one of
    // the user's servers push in the name of another of their accounts.
    it('moves a registration off an address-derived tag to a random one, and the shell forgets the old', async () => {
        const shell = {
            subscribe: vi.fn(async () => ({ endpoint: 'https://up.example.org/UP?token=abc', p256dh: 'BSHELL', auth: 'SAUTH', envelope_key: 'X25519PUB=' })),
            map: vi.fn(async () => {}),
            unsubscribe: vi.fn(async () => {}),
        };
        const { transport, push, records } = await setup({ shell, x25519: async () => false, enabled: { get: () => true, set: () => {} } });
        const old = await derivedTagFor('ann@another.im');
        const oldNode = encodeNode('https://up.example.org/UP?token=abc', 'BSHELL', 'SAUTH', old);
        records.set('ann@another.im', { acc: 'ann@another.im', tag: old, node: oldNode, service: 'push.another.im', publicKey: 'X25519PUB=', privateKey: null });
        const done = push.register('ann@another.im');
        await settle();
        answerDiscovery(transport);
        await settle();
        transport.answer('adhoc', 'execute', { form: { fields: [{ var: 'vapid-public-key', value: [VAPID] }] } });
        await settle();
        const tag = records.get('ann@another.im')!.tag;
        expect(tag).not.toBe(old);
        expect(tag).toMatch(/^[A-Za-z0-9_-]{12}$/);
        expect(shell.map).toHaveBeenCalledWith(tag, 'ann@another.im');
        const [args] = transport.calls('push', 'set_target').at(-1)!;
        expect(args).toMatchObject({ node: encodeNode('https://up.example.org/UP?token=abc', 'BSHELL', 'SAUTH', tag) });
        // Not before the new registration is in.
        expect(shell.map).not.toHaveBeenCalledWith(old, '');
        transport.answer('push', 'set_target', '');
        await done;
        await settle();
        expect(transport.calls('push', 'remove_target').map(([a]) => a)).toContainEqual({ acc: 'ann@another.im', serviceJid: 'push.another.im', node: oldNode });
        expect(shell.map).toHaveBeenCalledWith(old, '');
        expect(records.get('ann@another.im')!.retiredTag).toBeUndefined();
        expect(push.state.accounts['ann@another.im']?.status).toBe('on');
    });

    // The user, 2026-10-13: "when Android app wakes from sleep it says that push is not enabled but
    // they are ... failed to connect - timeout 30s".
    it('keeps a standing registration on when its refresh fails, and tries once more a minute on', async () => {
        // The minute's retry, caught rather than waited for; every other timer runs as it would.
        const later: Array<() => void> = [];
        const real = globalThis.setTimeout;
        const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
            if (ms === 60_000) {
                later.push(fn);
                return 0 as unknown as ReturnType<typeof setTimeout>;
            }
            return real(fn, ms);
        }) as typeof setTimeout);
        try {
            let fail = true;
            const shell = {
                subscribe: vi.fn(async () => {
                    if (fail) throw new Error('the UnifiedPush distributor gave no endpoint');
                    return { endpoint: 'https://up.example.org/UP?token=abc', p256dh: 'BSHELL', auth: 'SAUTH', envelope_key: 'X25519PUB=' };
                }),
                map: vi.fn(async () => {}),
                unsubscribe: vi.fn(async () => {}),
            };
            const { transport, push, records } = await setup({ shell, x25519: async () => false, enabled: { get: () => true, set: () => {} } });
            // What this device registered before the phone slept.
            records.set('ann@another.im', { acc: 'ann@another.im', tag: 't1', node: 'old-node', service: 'push.another.im', publicKey: 'X25519PUB=' } as PushRecord);
            const answer = async () => {
                await settle();
                answerDiscovery(transport);
                await settle();
                transport.answer('adhoc', 'execute', { form: { fields: [{ var: 'vapid-public-key', value: [VAPID] }] } });
                await settle();
            };
            const done = push.register('ann@another.im');
            await answer();
            await done;
            expect(push.state.accounts['ann@another.im']).toMatchObject({ status: 'on', service: 'push.another.im' });
            expect(transport.calls('push', 'set_target')).toEqual([]);
            expect(later).toHaveLength(1);
            // The minute on: the distributor is awake now.
            fail = false;
            later[0]!();
            await answer();
            expect(shell.subscribe).toHaveBeenCalledTimes(2);
            expect(transport.calls('push', 'set_target')).toHaveLength(1);
        } finally {
            spy.mockRestore();
        }
    });

    it("in the apps, registers nothing while the reader has push off, and withdraws every account's registration as it goes off", async () => {
        const shell = { subscribe: vi.fn(), map: vi.fn(async () => {}), unsubscribe: vi.fn(async () => {}) };
        let kept: boolean | null = true;
        const { transport, store, push, records } = await setup({ shell, x25519: async () => false, enabled: { get: () => kept, set: (on) => (kept = on) } });
        for (const acc of ['ann@another.im', 'ann@work.example']) {
            records.set(acc, { acc, tag: `t-${acc}`, publicKey: 'PUB', privateKey: {} as CryptoKey, service: 'push.another.im', node: `node-${acc}` } as PushRecord);
        }
        await push.disable();
        expect(kept).toBe(false);
        expect(push.state).toMatchObject({ enabled: false, off: true });
        expect(transport.calls('push', 'remove_target').map(([a]) => a)).toEqual([
            { acc: 'ann@another.im', serviceJid: 'push.another.im', node: 'node-ann@another.im' },
            { acc: 'ann@work.example', serviceJid: 'push.another.im', node: 'node-ann@work.example' },
        ]);
        expect(shell.unsubscribe).toHaveBeenCalledOnce();
        await push.register('ann@another.im');
        await settle();
        expect(shell.subscribe).not.toHaveBeenCalled();
        expect(transport.calls('search', 'services')).toEqual([]);
        // A page started afresh: still off, and a connect registers nothing.
        const again = new Push(store, env({ shell, enabled: { get: () => kept, set: (on) => (kept = on) } }).e);
        expect(again.state).toMatchObject({ enabled: false, off: true });
    });

        it('says the error when a registration fails with none made before', async () => {
        const shell = {
            subscribe: vi.fn(async () => Promise.reject(new Error('the UnifiedPush distributor gave no endpoint'))),
            map: vi.fn(async () => {}),
            unsubscribe: vi.fn(async () => {}),
            // Named once the failure is said: the reader's words name it (push-errors.ts).
            distributor: vi.fn(() => 'ntfy'),
        };
        const { transport, push } = await setup({ shell, x25519: async () => false, enabled: { get: () => true, set: () => {} } });
        const done = push.register('ann@another.im');
        await settle();
        answerDiscovery(transport);
        await settle();
        transport.answer('adhoc', 'execute', { form: { fields: [{ var: 'vapid-public-key', value: [VAPID] }] } });
        await done;
        expect(push.state.accounts['ann@another.im']).toMatchObject({ status: 'error', detail: 'the UnifiedPush distributor gave no endpoint' });
        expect(push.state.distributor).toBe('ntfy');
    });

    /** apushd's disco#info with its FCM form naming `module`. */
    const fcmInfo = (module: string): JsonValue => ({
        identities: [{ category: 'pubsub', type: 'push', name: 'apushd', lang: '' }],
        features: [WEBPUSH_NS, FCM_NS],
        forms: [
            { type: 'result', fields: [{ var: 'FORM_TYPE', type: 'hidden', value: [WEBPUSH_NS] }, { var: 'push-module', type: 'text-single', value: ['anotherimWeb'] }] },
            { type: 'result', fields: [{ var: 'FORM_TYPE', type: 'hidden', value: [FCM_NS] }, { var: 'push-module', type: 'text-single', value: [module] }] },
        ],
    });

    function fcmShell() {
        return {
            subscribe: vi.fn(async () => ({ endpoint: '', p256dh: '', auth: '', envelope_key: 'X25519PUB=', token: 'fcm-token-1' })),
            map: vi.fn(async () => {}),
            unsubscribe: vi.fn(async () => {}),
            via: () => 'fcm',
        };
    }

    it('over FCM, a shell that withdraws on a read push declares apushRead; one that does not, nothing more', async () => {
        for (const reads of [true, false]) {
            const shell = { ...fcmShell(), ...(reads ? { reads } : {}) };
            const { transport, push } = await setup({ shell, x25519: async () => false, enabled: { get: () => true, set: () => {} } });
            const done = push.register('ann@another.im');
            await settle();
            answerDiscovery(transport, [WEBPUSH_NS, FCM_NS]);
            await settle();
            transport.answer('disco', 'info', fcmInfo('androidFromDisco'));
            await settle();
            const [args] = transport.calls('push', 'set_target').at(-1)!;
            expect(args.options).toEqual({
                pushModule: 'androidFromDisco',
                apushCalls: 'also',
                apushEncryptionPublicKey: 'X25519PUB=',
                ...(reads ? { apushRead: '1' } : {}),
            });
            transport.answer('push', 'set_target', '');
            await done;
        }
    });

    it('a shell that connects for sealed wakes asks for them with every target, and libtacky says where they are in force', async () => {
        const ACC = 'ann@another.im';
        for (const able of [true, false]) {
            const shell = { ...fcmShell(), ...(able ? { sealedMentions: true } : {}) };
            const { transport, push } = await setup({ shell, x25519: async () => false, enabled: { get: () => true, set: () => {} } });
            expect(push.sealedWakes(ACC)).toBe(false);
            const done = push.register(ACC);
            await settle();
            answerDiscovery(transport, [WEBPUSH_NS, FCM_NS]);
            await settle();
            transport.answer('disco', 'info', fcmInfo('androidFromDisco'));
            await settle();
            expect(transport.calls('push', 'set_target').at(-1)![0].sealedMentions).toBe(able ? true : undefined);
            transport.answer('push', 'set_target', '');
            await done;
            const asked = () => transport.calls('push', 'target_states').length;
            if (!able) {
                expect(push.sealedWakes(ACC)).toBe(false);
                expect(asked()).toBe(0);
                continue;
            }
            const now = vi.spyOn(Date, 'now');
            const later = () => now.mockReturnValue(Date.now() + 60_000);
            const says = async (rows: JsonValue) => {
                later();
                push.sealedWakes(ACC);
                transport.answer('push', 'target_states', rows);
                await settle();
                return push.sealedWakes(ACC);
            };
            const heard = vi.fn();
            push.subscribe(heard);
            const row = { serviceJid: 'push.another.im', node: 'fcm-token-1', public: false };
            // Not known until asked, nor while the server has not answered the enable.
            expect(push.sealedWakes(ACC)).toBe(null);
            expect(await says([{ ...row, state: 'pending', sealedMentions: false }])).toBe(null);
            expect(await says([{ ...row, state: 'registered', sealedMentions: true }])).toBe(true);
            expect(heard).toHaveBeenCalled();
            // A new session: the last word stands until the next.
            expect(await says([{ ...row, state: 'pending', sealedMentions: false }])).toBe(true);
            expect(await says([{ ...row, state: 'registered', sealedMentions: false }])).toBe(false);
            // An older libtacky says nothing of it, pending or not.
            expect(await says([{ ...row, state: 'pending' }])).toBe(false);
            // Drawn many times over, asked once.
            later();
            const before = asked();
            for (let i = 0; i < 5; i++) push.sealedWakes(ACC);
            expect(asked()).toBe(before + 1);
            now.mockRestore();
        }
    });

    describe('"Filter notifications on the server", by what the person said and what the server runs', () => {
        const ANN = 'ann@another.im';
        const BOB = 'bob@far.example';
        const OURS = ['urn:xmpp:push:0', APUSH_NS];
        const PLAIN = ['urn:xmpp:push:0'];
        /** Prosody's mod_cloud_notify_filters. */
        const TIGASE = ['urn:xmpp:push:0', 'tigase:push:filter:muted:0'];

        async function filtered(value: string, records: Array<Partial<PushRecord> & { acc: string }> = []) {
            const shell = { ...fcmShell(), registered: vi.fn() };
            const t = await setup({ shell, x25519: async () => false, enabled: { get: () => true, set: () => {} } });
            t.transport.event('setting', 'Changed', { key: SERVER_MUTE_LISTS, value });
            for (const r of records) t.records.set(r.acc, { tag: 'TAG', privateKey: null, publicKey: 'X25519PUB=', node: 'fcm-token-1', service: 'push.another.im', module: 'androidFromDisco', ...r });
            /** One connect's registration; `features` the account's server's, null for no answer. Whether it asked the server. */
            const connect = async (acc: string, features: string[] | null, registering?: Promise<void>) => {
                const asked = () => t.transport.calls('disco', 'info').filter(([a]) => a.jid === acc).length;
                const before = asked();
                const done = registering ?? t.push.register(acc);
                await settle();
                // Each server's own App Server: push.another.im at another's is push-public.test.ts.
                answerDiscovery(t.transport, [WEBPUSH_NS, FCM_NS], `push.${acc.split('@')[1]}`);
                await settle();
                t.transport.answer('disco', 'info', fcmInfo('androidFromDisco'));
                await settle();
                const did = asked() > before;
                if (did && features) t.transport.answer('disco', 'info', { identities: [], features, forms: [] });
                else if (did) t.transport.fail('disco', 'info', 'remote-server-timeout');
                await settle();
                t.transport.answer('push', 'set_target', '');
                await done;
                return did;
            };
            const lists = () => t.transport.calls('push', 'set_target').map(([a]) => [a.acc, a.muteLists]);
            const shown = () => serverMuteListsShown(t.store, t.push.state);
            return { ...t, shell, connect, lists, shown };
        }

        it('never touched it is on where our module is alone; a choice stands on every server, which is not asked', async () => {
            for (const [value, features, on] of [
                ['', OURS, true], ['', PLAIN, false], ['', TIGASE, false],
                ['1', OURS, true], ['1', PLAIN, true], ['1', TIGASE, true],
                ['0', OURS, false], ['0', PLAIN, false], ['0', TIGASE, false],
            ] as const) {
                const w = await filtered(value);
                expect(await w.connect(ANN, [...features]), `${value} ${features}`).toBe(value === '');
                expect(w.lists()).toEqual([[ANN, on]]);
                expect(w.records.get(ANN)!.muteLists).toBe(on);
                // What the shell declares a new token with (PushTargets.kt).
                expect(w.shell.registered.mock.lastCall![0].muteLists).toBe(on);
                expect(w.shown()).toEqual({ on, servers: [], ...(value === '' && !on ? { none: true } : {}) });
            }
        });

        it('two accounts are judged each by its own server, and the switch says for whom', async () => {
            const w = await filtered('');
            await w.connect(ANN, OURS);
            await w.connect(BOB, TIGASE);
            expect(w.lists()).toEqual([[ANN, true], [BOB, false]]);
            expect(w.shown()).toEqual({ on: true, servers: ['another.im'] });
            // The person turns it off: both, and no server named.
            w.transport.event('setting', 'Changed', { key: SERVER_MUTE_LISTS, value: '0' });
            expect(w.shown()).toEqual({ on: false, servers: [] });
            // On again is by the server, as never touched: a foreign one learns nothing.
            void w.push.setServerMuteLists(true);
            expect(w.transport.calls('setting', 'set').at(-1)![0]).toMatchObject({ key: SERVER_MUTE_LISTS, value: '' });
            await settle();
            expect(w.shown()).toEqual({ on: true, servers: [] });
        });

        it('says that none filters once the account whose server did is gone', async () => {
            const w = await filtered('');
            await w.connect(ANN, OURS);
            await w.connect(BOB, TIGASE);
            await w.push.forget(ANN);
            expect(w.shown()).toEqual({ on: false, servers: [], none: true });
        });

        it('turned on by hand it stays on until the server has said that it does not filter', async () => {
            const w = await filtered('');
            await w.connect(BOB, TIGASE);
            expect(w.shown()).toEqual({ on: false, servers: [], none: true });
            const none = w.push.setServerMuteLists(true);
            expect(w.shown()).toEqual({ on: true, servers: [] });
            await w.connect(BOB, null, none);
            expect(w.shown()).toEqual({ on: true, servers: [] });
            await w.connect(BOB, TIGASE);
            expect(w.shown()).toEqual({ on: false, servers: [], none: true });
        });

        it('an old installation is registered again with the lists at its first connect, the registration never withdrawn', async () => {
            const w = await filtered('', [{ acc: ANN, muteLists: false }]);
            await settle();
            expect(w.shown()).toEqual({ on: false, servers: [] });
            await w.connect(ANN, OURS);
            await w.connect(ANN, OURS);
            expect(w.lists()).toEqual([[ANN, true], [ANN, true]]);
            expect(new Set(w.transport.calls('push', 'set_target').map(([a]) => a.node))).toEqual(new Set(['fcm-token-1']));
            expect(w.transport.calls('push', 'remove_target')).toHaveLength(0);
            // One whose switch was turned off stays as it was.
            const off = await filtered('0', [{ acc: ANN, muteLists: false }]);
            await off.connect(ANN, OURS);
            expect(off.lists()).toEqual([[ANN, false]]);
        });

        it('follows a server that gets our module, or loses it; no answer changes nothing', async () => {
            const w = await filtered('');
            for (const f of [PLAIN, null, OURS, null, PLAIN]) await w.connect(ANN, f);
            expect(w.lists().map(([, on]) => on)).toEqual([false, false, true, true, false]);
        });

        it('a registration made before the switch was read goes again once it is, never touched', async () => {
            seedFilter.unread = true;
            try {
                const { transport, store, push, records } = await setup({ shell: fcmShell(), x25519: async () => false, enabled: { get: () => true, set: () => {} } });
                records.set(ANN, { acc: ANN, tag: 'TAG', privateKey: null, publicKey: 'X25519PUB=', node: 'fcm-token-1', service: 'push.another.im', module: 'androidFromDisco', muteLists: false });
                const real = store.state;
                vi.spyOn(store, 'state', 'get').mockReturnValue({ ...real, connState: { [ANN]: 'connected' } });
                const own = { identities: [], features: OURS, forms: [] };
                const discovered = async () => {
                    answerDiscovery(transport, [WEBPUSH_NS, FCM_NS]);
                    await settle();
                    transport.answer('disco', 'info', fcmInfo('androidFromDisco'));
                    await settle();
                };
                const first = push.register(ANN);
                await settle();
                await discovered();
                expect(transport.calls('push', 'set_target').map(([a]) => a.muteLists)).toEqual([false]);
                transport.answer('push', 'set_target', '');
                await first;
                // The switch reads as never touched: the server is asked, and the registration goes again.
                transport.answerSettings(() => '');
                await settle();
                transport.answer('disco', 'info', own);
                await settle();
                await discovered();
                transport.answer('disco', 'info', own);
                await settle();
                expect(transport.calls('push', 'set_target').map(([a]) => a.muteLists)).toEqual([false, true]);
                transport.answer('push', 'set_target', '');
                await settle();
                // Once: the second look finds it as it should be.
                transport.answer('disco', 'info', own);
                await settle();
                expect(transport.calls('push', 'set_target')).toHaveLength(2);
                expect(records.get(ANN)!.muteLists).toBe(true);
            } finally {
                seedFilter.unread = false;
            }
        });
    });

    it('over FCM, a server whose apushd lists no FCM module is no service: nothing registers, and the delivery check falls back', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const shell = fcmShell();
        const { transport, push } = await setup({ shell, x25519: async () => false, enabled: { get: () => true, set: () => {} } });
        const done = push.register('ann@another.im');
        await settle();
        // apushd with its Web Push module only, before and after a fresh sweep
        answerDiscovery(transport, [WEBPUSH_NS]);
        await settle();
        answerDiscovery(transport, [WEBPUSH_NS]);
        await vi.advanceTimersByTimeAsync(16_000);
        await done;
        vi.useRealTimers();
        expect(transport.calls('disco', 'info')).toHaveLength(0);
        expect(shell.subscribe).not.toHaveBeenCalled();
        expect(transport.calls('push', 'set_target')).toHaveLength(0);
        expect(push.state.accounts['ann@another.im']?.status).toBe('no-service');
    });

    it('over FCM, the feature without a module named in its form is no service either', async () => {
        const shell = fcmShell();
        const { transport, push } = await setup({ shell, x25519: async () => false, enabled: { get: () => true, set: () => {} } });
        const done = push.register('ann@another.im');
        await settle();
        answerDiscovery(transport, [WEBPUSH_NS, FCM_NS]);
        await settle();
        transport.answer('disco', 'info', { identities: [], features: [FCM_NS], forms: [] });
        await done;
        expect(shell.subscribe).not.toHaveBeenCalled();
        expect(transport.calls('push', 'set_target')).toHaveLength(0);
        expect(push.state.accounts['ann@another.im']?.status).toBe('no-service');
    });

    it("over FCM, declares Firebase's token as the node, with apushd's FCM module, and asks for no VAPID key", async () => {
        let token = 'fcm-token-1';
        const shell = {
            subscribe: vi.fn(async () => ({ endpoint: '', p256dh: '', auth: '', envelope_key: 'X25519PUB=', token })),
            map: vi.fn(async () => {}),
            unsubscribe: vi.fn(async () => {}),
            via: () => 'fcm',
            registered: vi.fn(),
        };
        let changed: (() => void) | undefined;
        const { transport, push, records } = await setup({
            shell,
            x25519: async () => false,
            enabled: { get: () => true, set: () => {} },
            onSubscriptionChange: (cb) => (changed = cb),
        });
        const done = push.register('ann@another.im');
        await settle();
        answerDiscovery(transport, [WEBPUSH_NS, FCM_NS]);
        await settle();
        // The module is the one apushd's disco names, not a name the app assumes.
        expect(transport.calls('disco', 'info').at(-1)?.[0]).toEqual({ acc: 'ann@another.im', jid: 'push.another.im' });
        transport.answer('disco', 'info', fcmInfo('androidFromDisco'));
        // Until the target is out: a fixed number of turns was outrun on a loaded machine.
        await waitUntil(() => transport.calls('push', 'set_target').length > 0);
        expect(transport.calls('adhoc', 'execute')).toHaveLength(0);
        expect(shell.subscribe).toHaveBeenCalledWith('');
        const [args] = transport.calls('push', 'set_target').at(-1)!;
        expect(args).toEqual({
            acc: 'ann@another.im',
            serviceJid: 'push.another.im',
            node: 'fcm-token-1',
            muteLists: false,
            options: { pushModule: 'androidFromDisco', apushCalls: 'also', apushEncryptionPublicKey: 'X25519PUB=' },
        });
        transport.answer('push', 'set_target', '');
        await done;
        expect(push.state.accounts['ann@another.im']?.status).toBe('on');
        // What a session of the call tier declares a new token with.
        expect(records.get('ann@another.im')).toMatchObject({ module: 'androidFromDisco', muteLists: false });
        // And what the Android shell declares one with while no page is up (android-10, PushTargets.kt).
        expect(shell.registered).toHaveBeenCalledWith({
            acc: 'ann@another.im',
            service: 'push.another.im',
            node: 'fcm-token-1',
            options: { pushModule: 'androidFromDisco', apushCalls: 'also', apushEncryptionPublicKey: 'X25519PUB=' },
            muteLists: false,
            tag: records.get('ann@another.im')!.tag,
            via: 'fcm',
        });
        // A new token: registered again, the old node withdrawn.
        token = 'fcm-token-2';
        changed!();
        await settle();
        answerDiscovery(transport, [WEBPUSH_NS, FCM_NS]);
        await settle();
        transport.answer('disco', 'info', fcmInfo('androidFromDisco'));
        await settle();
        expect(transport.calls('push', 'set_target').at(-1)?.[0].node).toBe('fcm-token-2');
        transport.answer('push', 'set_target', '');
        await settle();
        expect(transport.calls('push', 'remove_target').at(-1)?.[0]).toEqual({ acc: 'ann@another.im', serviceJid: 'push.another.im', node: 'fcm-token-1' });
    });

    it('encodes the node the way fpush-webpush decodes it', () => {
        const node = encodeNode('https://p.example/x', 'K', 'A', 'T');
        expect(node).not.toMatch(/[+/=]/);
        expect(JSON.parse(Buffer.from(node, 'base64url').toString())).toEqual({ e: 'https://p.example/x', k: 'K', a: 'A', t: 'T' });
    });
});

describe('notice (the service worker)', () => {
    it('names the sender and counts, from a sealed summary, never quoting', () => {
        const n = notice({ kind: 'message', t: 'T' }, { acc: 'ann@another.im' }, { sender: 'pavel@another.im', count: 1, kind: 'message' });
        expect(n.title).toBe('pavel@another.im');
        expect(n.options.body).toBe('1 new message');
        expect(n.options.tag).toBe('ann@another.im\u001fpavel@another.im');
        // The page's notice for the same chat carries the same tag, so it replaces
        // this summary once the session has the message itself.
        expect(n.options.tag).toBe(keyFor('ann@another.im', 'pavel@another.im'));
        expect(n.options.data).toEqual({ acc: 'ann@another.im', jid: 'pavel@another.im' });
        const three = notice({ kind: 'message' }, { acc: 'ann@another.im' }, { sender: 'pavel@another.im', count: 3, kind: 'message' }, { name: 'Pavel' });
        expect([three.title, three.options.body]).toEqual(['Pavel', '3 new messages']);
    });

    // The owner, 2026-12-04: a room's notice opened a 1:1 chat with the
    // room's bare address, full of the room's old words.
    it("opens a room's message as the room's own chat, its tag the bare address's", () => {
        const room = notice({ kind: 'message' }, { acc: 'ann@another.im' }, { sender: 'team@conf.another.im', count: 1, kind: 'message', name: 'Team', nick: 'carol' });
        expect(room.title).toBe('carol · Team');
        expect(room.options.data).toEqual({ acc: 'ann@another.im', jid: 'team@conf.another.im?join' });
        expect(room.options.tag).toBe(keyFor('ann@another.im', 'team@conf.another.im?join'));
        // a room's private message stays itself
        const pm = notice({ kind: 'message' }, { acc: 'ann@another.im' }, { sender: 'team@conf.another.im/carol', count: 1, kind: 'message', nick: 'carol' });
        expect(pm.options.data).toEqual({ acc: 'ann@another.im', jid: 'team@conf.another.im/carol' });
    });

    it('shows no text even when an older summary object carries one', () => {
        const old = { sender: 'pavel@another.im', count: 2, kind: 'message', body: 'Tea?' } as Summary;
        const n = notice({ kind: 'message' }, { acc: 'ann@another.im' }, old);
        expect(n.options.body).toBe('2 new messages');
        expect(JSON.stringify(n)).not.toContain('Tea');
    });

    it("tags an upper-case account's push as the page keys the chat", () => {
        // the page's account as typed; the summary's sender as the server writes it
        const n = notice({ kind: 'message', t: 'T' }, { acc: 'Ann@Another.IM' }, { sender: 'pavel@another.im', count: 1, kind: 'message' });
        expect(n.options.tag).toBe('ann@another.im\u001fpavel@another.im');
        expect(n.options.tag).toBe(keyFor('Ann@Another.IM', 'Pavel@Another.im'));
    });

    it('words the count', () => {
        expect([0, 1, 2, 21, NaN].map(newMessages)).toEqual(['1 new message', '1 new message', '2 new messages', '21 new messages', '1 new message']);
    });

    it('says only that something came, and for whom, without one', () => {
        const n = notice({ kind: 'message' }, { acc: 'ann@another.im' }, null);
        expect(n.title).toBe('another.im');
        expect(n.options.body).toBe('New message (ann@another.im)');
    });

    it('rings for a call until it is answered or dismissed', () => {
        const n = notice({ kind: 'call' }, undefined, { sender: 'mira@example.org', count: 1, kind: 'call' });
        expect(n.title).toBe('Call from mira@example.org');
        expect(n.options.requireInteraction).toBe(true);
        // the summary's kind alone is a call too
        const k = notice({ kind: 'message' }, undefined, { sender: 'mira@example.org', count: 1, kind: 'call' });
        expect([k.title, k.options.body]).toEqual(['Call from mira@example.org', 'Open another.im to answer.']);
        expect(notice({ kind: 'call' }, undefined, null).title).toBe('Incoming call');
    });

    it('replaces the call notice silently when the call is over elsewhere (callend)', () => {
        // The user, 2026-11-18: the PC answered, the phone rang on. The call's
        // notice (tag acc\u001fcaller) is replaced, quiet, not left asking.
        const call = notice({ kind: 'call' }, { acc: 'ann@another.im' }, { sender: 'mira@example.org', count: 1, kind: 'call' });
        const ended = notice({ kind: 'callend' }, { acc: 'ann@another.im' }, { sender: 'mira@example.org', count: 1, kind: 'callend', reason: 'elsewhere' });
        expect(ended.options.tag).toBe(call.options.tag);
        expect([ended.title, ended.options.body]).toEqual(['mira@example.org', 'Answered on another device']);
        expect([ended.options.silent, ended.options.renotify, ended.options.requireInteraction]).toEqual([true, false, false]);
        const missed = notice({ kind: 'message' }, { acc: 'ann@another.im' }, { sender: 'mira@example.org', count: 1, kind: 'callend', reason: 'retracted' });
        expect(missed.options.body).toBe('Missed call');
    });
});

class RecordingNotifier implements Notifier {
    shown: Array<[string, Alert]> = [];
    withdrawn: string[] = [];
    ready() {
        return true;
    }
    show(key: string, a: Alert) {
        this.shown.push([key, a]);
    }
    withdraw(key: string) {
        this.withdrawn.push(key);
    }
}

describe('Notifications', () => {
    it('shows one notice per chat for <Notify>, in either spelling, and withdraws it on <OwnRead>', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const n = new RecordingNotifier();
        new Notifications(store, n, () => false);
        transport.event('notify', 'Notify', { acc: 'a@x', jid: 'b@x', nick: 'Bea', body: 'hi', unread: 1, mention: false });
        transport.event('notify', '<Notify>', { acc: 'a@x', jid: 'b@x', nick: '', body: 'again', unread: 2, mention: true });
        expect(n.shown.map(([k, a]) => [k, a.title, a.body, a.mention])).toEqual([
            // With no chat row the nick is the one her message carried: her address beside it (state/stranger-name.ts).
            [keyFor('a@x', 'b@x'), 'Bea (b@x)', 'hi', false],
            // With no chat row and a blank nick, the JID names the chat; the
            // count no longer rides in the title (Gajim's and Dino's way).
            [keyFor('a@x', 'b@x'), 'b@x', 'again', true],
        ]);
        transport.event('message', 'OwnRead', { acc: 'a@x', jid: 'b@x' });
        expect(n.withdrawn).toEqual([keyFor('a@x', 'b@x')]);
    });

    it('opens the chat a notice was clicked for, once the accounts and their chat lists are in', async () => {
        // A tap waits for the store (a room's row, the account as typed): a
        // store never begun would hold it for good (notifications.test.ts
        // walks the wait itself).
        const { store, transport } = await seededStore({ 'a@x': [] });
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        new Notifications(store, new RecordingNotifier()).activate('a@x', 'b@x');
        // No row for b@x: the account's bookmarks say it is no room.
        transport.answer('bookmarks', 'get', []);
        await flush();
        expect(open).toHaveBeenCalledWith('b@x', 'a@x');
    });
});

describe('Push with no app-wide offline mode (2026-11-02: Disconnect per account is the one offline mode)', () => {
    it('registers though an old installation setting `offline` is still 1', async () => {
        const { transport, store, push } = await setup();
        void store.begin();
        transport.answer('storage', 'status', 'plaintext');
        await settle();
        await push.enable([]);
        store.settings.set('offline', '1');
        // Its first step asks the server for push services; the answer is not needed here.
        void push.register('ann@another.im');
        await settle();
        expect(transport.calls('search', 'services')).toHaveLength(1);
    });
});

describe('Push in the call tier (storage `call`: the messages locked)', () => {
    const ANN = 'ann@another.im';
    async function locked(current: { token?: string; endpoint?: string; p256dh?: string; auth?: string; envelope_key?: string }, rec: Partial<PushRecord> = {}, via = 'fcm', reads = false) {
        const shell: ShellPush = {
            ...(reads ? { reads } : {}),
            subscribe: vi.fn(async () => Promise.reject(new Error('no subscribe while locked'))),
            map: vi.fn(async () => {}),
            unsubscribe: vi.fn(async () => {}),
            via: () => via,
            current: async () => current,
            registered: vi.fn(),
        };
        const t = await setup({ shell, x25519: async () => false, enabled: { get: () => true, set: () => {} } });
        const real = t.store.state;
        vi.spyOn(t.store, 'state', 'get').mockReturnValue({ ...real, storageStatus: 'call' });
        t.records.set(ANN, {
            acc: ANN,
            tag: 'TAG',
            privateKey: null,
            publicKey: 'X25519PUB=',
            node: 'fcm-token-1',
            service: 'push.another.im',
            module: 'androidFromDisco',
            muteLists: false,
            ...rec,
        });
        return { ...t, shell };
    }

    it('declares a token that changed while locked with the module kept, withdraws the old one, and asks the server nothing else', async () => {
        const { transport, push, records, shell } = await locked({ token: 'fcm-token-2', envelope_key: 'X25519PUB=' });
        const done = push.register(ANN);
        await settle();
        expect(transport.calls('search', 'services')).toHaveLength(0);
        expect(transport.calls('disco', 'info')).toHaveLength(0);
        expect(shell.subscribe).not.toHaveBeenCalled();
        expect(transport.calls('push', 'set_target').at(-1)?.[0]).toEqual({
            acc: ANN,
            serviceJid: 'push.another.im',
            node: 'fcm-token-2',
            muteLists: false,
            options: { pushModule: 'androidFromDisco', apushCalls: 'also', apushEncryptionPublicKey: 'X25519PUB=' },
        });
        transport.answer('push', 'set_target', '');
        await done;
        expect(transport.calls('push', 'remove_target').at(-1)?.[0]).toEqual({ acc: ANN, serviceJid: 'push.another.im', node: 'fcm-token-1' });
        expect(records.get(ANN)?.node).toBe('fcm-token-2');
        expect(push.state.accounts[ANN]?.status).toBe('on');
        expect(shell.registered).toHaveBeenCalledWith(expect.objectContaining({ acc: ANN, service: 'push.another.im', node: 'fcm-token-2', tag: 'TAG', via: 'fcm' }));
    });

    it('with the token as registered, sends nothing: libtacky enables the kept targets itself', async () => {
        const { transport, push } = await locked({ token: 'fcm-token-1', envelope_key: 'X25519PUB=' });
        await push.register(ANN);
        await settle();
        expect(transport.calls('push', 'set_target')).toHaveLength(0);
        expect(transport.calls('search', 'services')).toHaveLength(0);
        expect(push.state.accounts[ANN]?.status).toBe('on');
    });

    it('a UnifiedPush endpoint that changed is declared as its node', async () => {
        const { transport, push } = await locked(
            { endpoint: 'https://up.example/new', p256dh: 'BP', auth: 'AU', envelope_key: 'K=' },
            { node: encodeNode('https://up.example/old', 'BP', 'AU', 'TAG'), module: 'webpush' },
            'unifiedpush',
        );
        const done = push.register(ANN);
        await settle();
        expect(transport.calls('push', 'set_target').at(-1)?.[0].node).toBe(encodeNode('https://up.example/new', 'BP', 'AU', 'TAG'));
        transport.answer('push', 'set_target', '');
        await done;
    });

    it("a shell that withdraws on a read push asks for them in the locked tier's declaration too", async () => {
        const { transport, push } = await locked({ token: 'fcm-token-2', envelope_key: 'X25519PUB=' }, {}, 'fcm', true);
        const done = push.register(ANN);
        await settle();
        expect(transport.calls('push', 'set_target').at(-1)?.[0].options).toEqual({
            pushModule: 'androidFromDisco',
            apushCalls: 'also',
            apushEncryptionPublicKey: 'X25519PUB=',
            apushRead: '1',
        });
        transport.answer('push', 'set_target', '');
        await done;
    });

    it('locked, a new token goes as the registration was, and asks the server nothing', async () => {
        const { transport, push, shell } = await locked({ token: 'fcm-token-2', envelope_key: 'X25519PUB=' }, { muteLists: true });
        transport.event('setting', 'Changed', { key: SERVER_MUTE_LISTS, value: '' });
        const done = push.register(ANN);
        await settle();
        expect(transport.calls('disco', 'info')).toHaveLength(0);
        expect(transport.calls('push', 'set_target').at(-1)![0]).toMatchObject({ node: 'fcm-token-2', muteLists: true });
        transport.answer('push', 'set_target', '');
        await done;
        expect((shell.registered as ReturnType<typeof vi.fn>).mock.lastCall![0].muteLists).toBe(true);
    });

    it('a record from an older page, with no module kept, waits for the unlock', async () => {
        const { transport, push } = await locked({ token: 'fcm-token-2' }, { module: undefined });
        await push.register(ANN);
        await settle();
        expect(transport.calls('push', 'set_target')).toHaveLength(0);
        expect(transport.calls('search', 'services')).toHaveLength(0);
    });

    it('nothing registered yet: nothing to do until the unlock', async () => {
        const { transport, push } = await locked({ token: 'fcm-token-2' }, { node: '', service: '' });
        await push.register(ANN);
        await settle();
        expect(transport.sent.filter(([m]) => m === 'push' || m === 'search')).toHaveLength(0);
    });
});
