// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import { ASK_AGAIN_MS, browserEnv, encodeNode, Push, shellEnv, WEBPUSH_NS, type PushEnv } from '../src/state/push.js';
import type { PushRecord } from '../src/push/keystore.js';
import { fromBase64 } from '../src/push/envelope.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';
import { begunStore } from './state-cov-helpers.js';
import { waitUntil } from './timing.js';

/*
 * Push registration's other roads (state/push.ts), beside push.test.ts's
 * happy one: a registration joined while in flight, a service found only by
 * a fresh sweep, every way it fails and what the account's row then says,
 * a browser subscription made for another server's key, a browser without
 * X25519, and the desktop shell's UnifiedPush environment end to end through
 * Tauri's own API.
 */

const ACC = 'ann@another.im';
const VAPID = 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U';
const OTHER_KEY = 'BOtherServerKeyAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

/** A PushManager holding one subscription, made for whichever key it was asked with. */
function fakeManager(have?: { key: string; endpoint: string }, json?: { endpoint?: string; keys?: { p256dh?: string; auth?: string } }) {
    let current = have ?? null;
    const unsubscribed: string[] = [];
    const sub = () => ({
        endpoint: current!.endpoint,
        options: { applicationServerKey: fromBase64(current!.key).buffer },
        toJSON: () => json ?? { endpoint: current!.endpoint, keys: { p256dh: 'BP256', auth: 'AUTH' } },
        unsubscribe: async () => {
            unsubscribed.push(current!.endpoint);
            current = null;
            return true;
        },
    });
    const subscribe = vi.fn(async ({ applicationServerKey }: { applicationServerKey: Uint8Array }) => {
        current = { endpoint: 'https://push.example.net/new', key: Buffer.from(applicationServerKey).toString('base64url') };
        return sub();
    });
    const reg = { pushManager: { subscribe, getSubscription: async () => (current ? sub() : null) } } as unknown as ServiceWorkerRegistration;
    return { reg, subscribe, unsubscribed };
}

function env(over: Partial<PushEnv> = {}) {
    const records = new Map<string, PushRecord>();
    let enabled: boolean | null = true;
    const e: PushEnv = {
        supported: () => true,
        permission: () => 'granted',
        requestPermission: async () => 'granted',
        registration: async () => fakeManager().reg,
        x25519: async () => false,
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

async function settle(n = 20) {
    for (let i = 0; i < n; i++) await flush();
}

async function setup(over: Partial<PushEnv> = {}) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const { e, records } = env(over);
    const push = new Push(store, e);
    return { transport, store, push, records, status: () => push.state.accounts[ACC] };
}

const SERVICE = { jid: 'push.another.im', features: [WEBPUSH_NS] };

/** Walk a registration up to the VAPID key's answer. */
async function throughKey(transport: FakeTransport, fields: Array<{ var: string; value: string[] | string }>) {
    // Each request answered once it is out: a fixed number of turns was outrun on a loaded machine.
    await waitUntil(() => transport.calls('search', 'services').length > 0);
    transport.answer('search', 'services', [SERVICE]);
    await waitUntil(() => transport.calls('adhoc', 'execute').length > 0);
    transport.answer('adhoc', 'execute', { status: 'completed', form: { fields } });
    await settle();
}

afterEach(() => {
    vi.useRealTimers();
});

describe('Push.register, the other roads', () => {
    it('joins a registration already in flight for the account rather than starting another', async () => {
        const { transport, push, status } = await setup();
        const one = push.register(ACC);
        const two = push.register(ACC);
        expect(two).toBe(one);
        expect(status()?.status).toBe('working');
        await throughKey(transport, [{ var: 'vapid-public-key', value: [VAPID] }]);
        transport.answer('push', 'set_target', '');
        await one;
        expect(transport.calls('search', 'services')).toHaveLength(1);
        expect(transport.calls('push', 'set_target')).toHaveLength(1);
        // Once done, a new registration starts afresh.
        void push.register(ACC);
        await settle();
        expect(transport.calls('search', 'services')).toHaveLength(2);
    });

    it("finds the service from a fresh sweep's report when neither list has it yet, ignoring another account's", async () => {
        const { transport, push, status } = await setup();
        const done = push.register(ACC);
        await settle();
        transport.answer('search', 'services', []);
        await settle();
        expect(transport.calls('search', 'services').at(-1)![0]).toEqual({ acc: ACC, refresh: 1 });
        transport.answer('search', 'services', []);
        await settle();
        transport.event('search', 'Services', { acc: 'mole@example.net', services: [{ jid: 'push.example.net', features: [WEBPUSH_NS] }] });
        transport.event('search', 'Services', { acc: ACC, services: [SERVICE] });
        await settle();
        expect(status()).toMatchObject({ status: 'working', service: 'push.another.im' });
        expect(transport.calls('adhoc', 'execute')[0]![0].jid).toBe('push.another.im');
        transport.answer('adhoc', 'execute', { form: { fields: [{ var: 'vapid-public-key', value: VAPID }] } });
        await settle();
        transport.answer('push', 'set_target', '');
        await done;
        expect(status()?.status).toBe('on');
    });

    it('fails when the service gives no key, saying so on the account', async () => {
        const { transport, push, status } = await setup();
        const done = push.register(ACC);
        await throughKey(transport, [{ var: 'push-module', value: ['webpush'] }]);
        await done;
        expect(status()).toEqual({ status: 'error', detail: 'the push service did not give its key', service: 'push.another.im' });
        expect(transport.calls('push', 'set_target')).toHaveLength(0);
    });

    it('names the push module the service asks for, webpush when it names none', async () => {
        const { transport, push } = await setup();
        const done = push.register(ACC);
        await throughKey(transport, [
            { var: 'vapid-public-key', value: [VAPID] },
            { var: 'push-module', value: ['webpush-fcm'] },
        ]);
        expect(transport.calls('push', 'set_target')[0]![0].options).toEqual({ pushModule: 'webpush-fcm', apushCalls: 'also' });
        transport.answer('push', 'set_target', '');
        await done;
    });

    it('without X25519 registers unsealed, and the account says notices will not name who wrote', async () => {
        const { transport, push, status, records } = await setup({ x25519: async () => false });
        const done = push.register(ACC);
        await throughKey(transport, [{ var: 'vapid-public-key', value: [VAPID] }]);
        await waitUntil(() => transport.calls('push', 'set_target').length > 0);
        const [args] = transport.calls('push', 'set_target')[0]!;
        expect(args.options).toEqual({ pushModule: 'webpush', apushCalls: 'also' });
        transport.answer('push', 'set_target', '');
        await done;
        expect(status()?.status).toBe('on');
        expect(status()?.detail).toBe('In this browser, notifications will not say who wrote.');
        expect(records.get(ACC)).toMatchObject({ privateKey: null, publicKey: '', node: args.node, service: 'push.another.im', stale: false });
    });

    it('fails when the service worker is not running', async () => {
        const { transport, push, status } = await setup({ registration: async () => null });
        const done = push.register(ACC);
        await throughKey(transport, [{ var: 'vapid-public-key', value: [VAPID] }]);
        await done;
        expect(status()).toMatchObject({ status: 'error', detail: 'the service worker is not running' });
    });

    it('fails on a subscription that comes back without its keys', async () => {
        const { reg } = fakeManager(undefined, { endpoint: 'https://push.example.net/x', keys: {} });
        const { transport, push, status } = await setup({ registration: async () => reg });
        const done = push.register(ACC);
        await throughKey(transport, [{ var: 'vapid-public-key', value: [VAPID] }]);
        await done;
        expect(status()).toMatchObject({ status: 'error', detail: 'the push subscription is incomplete' });
    });

    it('fails, and says why, when the server refuses the target', async () => {
        const { transport, push, status, records } = await setup();
        const done = push.register(ACC);
        await throughKey(transport, [{ var: 'vapid-public-key', value: [VAPID] }]);
        transport.fail('push', 'set_target', 'forbidden');
        await done;
        expect(status()?.status).toBe('error');
        expect(status()?.detail).toContain('Not allowed');
        // Nothing is recorded as registered.
        expect(records.get(ACC)?.node ?? '').toBe('');
    });

    it("replaces a subscription made with another server's key, and keeps one made with this key", async () => {
        const other = fakeManager({ key: OTHER_KEY, endpoint: 'https://push.example.net/old' });
        const first = await setup({ registration: async () => other.reg });
        const done = first.push.register(ACC);
        await throughKey(first.transport, [{ var: 'vapid-public-key', value: [VAPID] }]);
        expect(other.unsubscribed).toEqual(['https://push.example.net/old']);
        expect(other.subscribe).toHaveBeenCalledOnce();
        first.transport.answer('push', 'set_target', '');
        await done;

        const same = fakeManager({ key: VAPID, endpoint: 'https://push.example.net/kept' });
        const second = await setup({ registration: async () => same.reg });
        const again = second.push.register(ACC);
        await throughKey(second.transport, [{ var: 'vapid-public-key', value: [VAPID] }]);
        expect(same.subscribe).not.toHaveBeenCalled();
        expect(same.unsubscribed).toEqual([]);
        const tag = second.records.get(ACC)!.tag;
        expect(second.transport.calls('push', 'set_target')[0]![0].node).toBe(encodeNode('https://push.example.net/kept', 'BP256', 'AUTH', tag));
        second.transport.answer('push', 'set_target', '');
        await again;
    });

    it("keeps a subscription another account's server still pushes to, and subscribes another key through a registration of its own (M16)", async () => {
        // Bob's server's key holds the browser's one subscription; Ann's server has another key.
        const main = fakeManager({ key: OTHER_KEY, endpoint: 'https://push.example.net/bob' });
        const own = fakeManager();
        const registrationFor = vi.fn(async () => own.reg);
        const { transport, push, records } = await setup({ registration: async () => main.reg, registrationFor });
        records.set('bob@other.example', {
            acc: 'bob@other.example', tag: 'TB', privateKey: null, publicKey: '',
            node: encodeNode('https://push.example.net/bob', 'BP256', 'AUTH', 'TB'), service: 'push.other.example',
        });
        const done = push.register(ACC);
        await throughKey(transport, [{ var: 'vapid-public-key', value: [VAPID] }]);
        expect(main.unsubscribed).toEqual([]);
        expect(main.subscribe).not.toHaveBeenCalled();
        expect(registrationFor).toHaveBeenCalledWith(VAPID);
        expect(own.subscribe).toHaveBeenCalledOnce();
        const tag = records.get(ACC)!.tag;
        expect(transport.calls('push', 'set_target')[0]![0].node).toBe(encodeNode('https://push.example.net/new', 'BP256', 'AUTH', tag));
        transport.answer('push', 'set_target', '');
        await done;
        expect(push.state.accounts[ACC]?.status).toBe('on');
    });

    it('withdraws the old target when the service moved, even with the same subscription', async () => {
        const same = fakeManager({ key: VAPID, endpoint: 'https://push.example.net/kept' });
        const { transport, push, records } = await setup({ registration: async () => same.reg });
        records.set(ACC, { acc: ACC, tag: 'T', privateKey: null, publicKey: '', node: encodeNode('https://push.example.net/kept', 'BP256', 'AUTH', 'T'), service: 'push.old.example' });
        const done = push.register(ACC);
        await throughKey(transport, [{ var: 'vapid-public-key', value: [VAPID] }]);
        // Not before the new one is declared.
        expect(transport.calls('push', 'remove_target')).toHaveLength(0);
        transport.answer('push', 'set_target', '');
        await done;
        expect(transport.calls('push', 'remove_target').map(([a]) => a.serviceJid)).toEqual(['push.old.example']);
        expect(records.get(ACC)?.service).toBe('push.another.im');
    });

    it('keeps the old target when the new one is refused, so the account is never left with none', async () => {
        const mgr = fakeManager({ key: VAPID, endpoint: 'https://push.example.net/rotated' });
        const { transport, push, records } = await setup({ registration: async () => mgr.reg });
        const old = encodeNode('https://push.example.net/before', 'BP256', 'AUTH', 'T');
        records.set(ACC, { acc: ACC, tag: 'T', privateKey: null, publicKey: '', node: old, service: 'push.another.im' });
        const done = push.register(ACC);
        await throughKey(transport, [{ var: 'vapid-public-key', value: [VAPID] }]);
        transport.fail('push', 'set_target', 'backend went away');
        await done;
        expect(transport.calls('push', 'remove_target')).toHaveLength(0);
        // The registration made before stands, and is what the row says.
        expect(records.get(ACC)?.node).toBe(old);
        expect(push.state.accounts[ACC]?.status).toBe('on');
    });
});

describe('Push, turning on and off', () => {
    it('does nothing to enable where push is unsupported, not even ask', async () => {
        const requestPermission = vi.fn(async () => 'granted' as NotificationPermission);
        const { push, transport } = await setup({ supported: () => false, requestPermission });
        expect(push.state.permission).toBe('unsupported');
        expect(push.state.enabled).toBe(false);
        await push.enable([ACC]);
        expect(requestPermission).not.toHaveBeenCalled();
        expect(transport.sent).toHaveLength(0);
    });

    it('tells its subscribers each step, and stops telling one that left', async () => {
        const { push } = await setup({ requestPermission: async () => 'denied' });
        const seen: string[] = [];
        const off = push.subscribe((s) => void seen.push(`${s.permission}/${s.enabled}`));
        await push.enable([]);
        expect(seen).toEqual(['denied/true']);
        off();
        await push.disable();
        expect(seen).toHaveLength(1);
    });

    it('turning off unsubscribes the browser, and leaves records with no target alone at the server', async () => {
        const mgr = fakeManager({ key: VAPID, endpoint: 'https://push.example.net/kept' });
        const { push, records, transport } = await setup({ registration: async () => mgr.reg });
        records.set(ACC, { acc: ACC, tag: 'T', privateKey: null, publicKey: '', node: '', service: '' });
        await push.disable();
        expect(mgr.unsubscribed).toEqual(['https://push.example.net/kept']);
        expect(transport.calls('push', 'remove_target')).toHaveLength(0);
        expect(push.state.accounts[ACC]?.status).toBe('off');
        expect(push.state.enabled).toBe(false);
    });

    it('registers nothing again after the subscription changed while push is off', async () => {
        let changed: (() => void) | undefined;
        const { push, records } = await setup({ onSubscriptionChange: (cb) => (changed = cb) });
        records.set(ACC, { acc: ACC, tag: 'T', privateKey: null, publicKey: '', node: 'N', service: 'push.another.im' });
        await push.disable();
        const register = vi.spyOn(push, 'register');
        changed!();
        await settle();
        expect(register).not.toHaveBeenCalled();
    });
});

describe('the browser environment', () => {
    afterEach(() => {
        localStorage.clear();
    });

    it('is unsupported in a page with no push manager, and asks for no registration', async () => {
        const web = browserEnv();
        expect(web.supported()).toBeFalsy();
        await expect(web.registration()).resolves.toBeNull();
        // Nothing to listen to without a service worker.
        expect(() => web.onSubscriptionChange!(() => undefined)).not.toThrow();
    });

    it("keeps the reader's choice in this browser, and none made reads as undecided", () => {
        const web = browserEnv();
        expect(web.enabled.get()).toBeNull();
        web.enabled.set(false);
        expect(localStorage.getItem('anotherim.push')).toBe('0');
        expect(web.enabled.get()).toBe(false);
        web.enabled.set(true);
        expect(browserEnv().enabled.get()).toBe(true);
    });
});

/**
 * Tauri's page-side internals, as @tauri-apps/api's own `invoke` and
 * `listen` reach them: commands answered by `commands`, event handlers kept
 * so the test can emit to them.
 */
function fakeTauri(commands: Record<string, (args: Record<string, unknown>) => unknown>) {
    const callbacks = new Map<number, (e: unknown) => void>();
    const listeners = new Map<string, number[]>();
    const calls: Array<[string, Record<string, unknown>]> = [];
    let next = 1;
    const g = globalThis as Record<string, unknown>;
    g.__TAURI_INTERNALS__ = {
        transformCallback: (fn: (e: unknown) => void) => {
            const id = next++;
            callbacks.set(id, fn);
            return id;
        },
        invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
            calls.push([cmd, args]);
            if (cmd === 'plugin:event|listen') {
                const event = String(args.event);
                listeners.set(event, [...(listeners.get(event) ?? []), args.handler as number]);
                return args.handler;
            }
            if (cmd === 'plugin:event|unlisten') return undefined;
            const answer = commands[cmd];
            if (!answer) throw new Error(`no command ${cmd}`);
            return answer(args);
        },
    };
    g.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
        unregisterListener: (event: string, id: number) => {
            listeners.set(event, (listeners.get(event) ?? []).filter((x) => x !== id));
            callbacks.delete(id);
        },
    };
    const emit = (event: string, payload: unknown) => {
        for (const id of listeners.get(event) ?? []) callbacks.get(id)?.({ event, id, payload });
    };
    return { calls, emit, listening: (event: string) => (listeners.get(event) ?? []).length };
}

describe("the desktop shell's environment (UnifiedPush)", () => {
    const ENDPOINT = { endpoint: 'https://ntfy.example.net/up123', p256dh: 'BSHELL', auth: 'SAUTH', envelope_key: 'X25519PUB=' };

    beforeEach(() => {
        localStorage.clear();
    });

    afterEach(() => {
        const g = globalThis as Record<string, unknown>;
        delete g.__TAURI_INTERNALS__;
        delete g.__TAURI_EVENT_PLUGIN_INTERNALS__;
        localStorage.clear();
    });

    it('is supported when a distributor is on the bus, granted without asking, and keeps the choice', async () => {
        fakeTauri({ unifiedpush_status: () => ({ available: true }) });
        const shell = await shellEnv();
        expect(shell.supported()).toBe(true);
        expect(shell.permission()).toBe('granted');
        await expect(shell.requestPermission()).resolves.toBe('granted');
        await expect(shell.registration()).resolves.toBeNull();
        await expect(shell.x25519()).resolves.toBe(false);
        expect(shell.enabled.get()).toBeNull();
        shell.enabled.set(false);
        expect(shell.enabled.get()).toBe(false);
        expect(localStorage.getItem('anotherim.push')).toBe('0');
    });

    it('is unsupported when the status cannot be read', async () => {
        fakeTauri({});
        const shell = await shellEnv();
        expect(shell.supported()).toBe(false);
    });

    /** The shell answering `answers` in turn (an Error for none), the last one from then on. */
    function shellSays(...answers: (Error | { available: boolean })[]) {
        return fakeTauri({
            unifiedpush_status: () => {
                const a = answers.length > 1 ? answers.shift()! : answers[0]!;
                if (a instanceof Error) throw a;
                return a;
            },
        });
    }
    const asked = (tauri: ReturnType<typeof fakeTauri>) => tauri.calls.filter(([c]) => c === 'unifiedpush_status').length;

    it('asks again when the shell could not say, and a distributor there after all turns push on and registers the accounts already up (issue #344)', async () => {
        const { transport, store } = await begunStore('unlocked');
        vi.useFakeTimers();
        const tauri = shellSays(
            new Error('pushes are not set up yet'),
            // The Push's own question, for the last push.
            new Error('pushes are not set up yet'),
            new Error('the session bus did not answer'),
            { available: true },
        );
        const env = await shellEnv();
        const push = new Push(store, env);
        expect(push.state).toMatchObject({ enabled: false, permission: 'unsupported' });
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await vi.advanceTimersByTimeAsync(ASK_AGAIN_MS[0]!);
        expect(env.supported()).toBe(false);
        expect(transport.calls('search', 'services')).toEqual([]);
        await vi.advanceTimersByTimeAsync(ASK_AGAIN_MS[1]!);
        expect(push.state).toMatchObject({ enabled: true, permission: 'granted', route: 'unifiedpush' });
        await vi.waitFor(() => expect(transport.calls('search', 'services').map(([a]) => a.acc)).toEqual([ACC]));
        const n = asked(tauri);
        await vi.advanceTimersByTimeAsync(600_000);
        expect(asked(tauri)).toBe(n);
    });

    it('takes a no as a no, and gives up on a shell that never says', async () => {
        vi.useFakeTimers();
        const no = shellSays({ available: false });
        await shellEnv();
        await vi.advanceTimersByTimeAsync(600_000);
        expect(asked(no)).toBe(1);
        const later = shellSays(new Error('x'), { available: false });
        const env = await shellEnv();
        await vi.advanceTimersByTimeAsync(600_000);
        expect(asked(later)).toBe(2);
        expect(env.supported()).toBe(false);
        const never = shellSays(new Error('the push keys do not read'));
        await shellEnv();
        await vi.advanceTimersByTimeAsync(600_000);
        expect(asked(never)).toBe(1 + ASK_AGAIN_MS.length);
    });

    it('registers the key with the distributor and resolves with the endpoint it sends, an empty one ignored', async () => {
        const tauri = fakeTauri({ unifiedpush_status: () => ({ available: true }), unifiedpush_register: () => undefined });
        const shell = await shellEnv();
        const sub = shell.shell!.subscribe(VAPID);
        await settle(5);
        expect(tauri.calls.find(([c]) => c === 'unifiedpush_register')?.[1]).toEqual({ vapid: VAPID });
        tauri.emit('unifiedpush://endpoint', { ...ENDPOINT, endpoint: '' });
        tauri.emit('unifiedpush://endpoint', ENDPOINT);
        await expect(sub).resolves.toEqual(ENDPOINT);
        await settle(5);
        // The listener is gone once answered.
        expect(tauri.listening('unifiedpush://endpoint')).toBe(0);
    });

    it('rejects when the distributor cannot be asked, and after 30 s of silence', async () => {
        const tauri = fakeTauri({
            unifiedpush_status: () => ({ available: true }),
            unifiedpush_register: () => {
                throw new Error('no distributor');
            },
        });
        const shell = await shellEnv();
        await expect(shell.shell!.subscribe(VAPID)).rejects.toThrow('no distributor');
        expect(tauri.listening('unifiedpush://endpoint')).toBe(0);

        vi.useFakeTimers();
        fakeTauri({ unifiedpush_status: () => ({ available: true }), unifiedpush_register: () => undefined });
        const quiet = await shellEnv();
        const waiting = quiet.shell!.subscribe(VAPID);
        const failed = expect(waiting).rejects.toThrow('the UnifiedPush distributor gave no endpoint');
        await vi.advanceTimersByTimeAsync(30_000);
        await failed;
    });

    it('hears the distributor drop the registration at any time, and says the subscription changed', async () => {
        const tauri = fakeTauri({ unifiedpush_status: () => ({ available: true }) });
        const shell = await shellEnv();
        const changed = vi.fn();
        shell.onSubscriptionChange!(changed);
        await settle(5);
        expect(tauri.listening('unifiedpush://endpoint')).toBe(1);
        tauri.emit('unifiedpush://endpoint', ENDPOINT);
        expect(changed).not.toHaveBeenCalled();
        tauri.emit('unifiedpush://endpoint', { endpoint: '' });
        expect(changed).toHaveBeenCalledOnce();
    });

    it('says the subscription changed when the distributor sends another endpoint after the register (M19)', async () => {
        const tauri = fakeTauri({ unifiedpush_status: () => ({ available: true, ...ENDPOINT }) });
        const shell = await shellEnv();
        const changed = vi.fn();
        shell.onSubscriptionChange!(changed);
        await settle(5);
        // The one known again: nothing changed.
        tauri.emit('unifiedpush://endpoint', ENDPOINT);
        expect(changed).not.toHaveBeenCalled();
        // The distributor moved it (a new server, a reinstall): every account registers again.
        tauri.emit('unifiedpush://endpoint', { ...ENDPOINT, endpoint: 'https://ntfy.example.net/up456' });
        expect(changed).toHaveBeenCalledOnce();
        tauri.emit('unifiedpush://endpoint', { ...ENDPOINT, endpoint: 'https://ntfy.example.net/up456' });
        expect(changed).toHaveBeenCalledOnce();
    });

    it('registers every account again once the distributor dropped the registration', async () => {
        const tauri = fakeTauri({ unifiedpush_status: () => ({ available: true }) });
        const env = await shellEnv();
        const records = new Map<string, PushRecord>([[ACC, { acc: ACC, tag: 'TAG', privateKey: null, publicKey: 'K', node: 'NODE', service: 'push.another.im' }]]);
        env.keystore = {
            get: async (acc) => records.get(acc),
            put: async (r) => (records.set(r.acc, r), r.acc),
            remove: async (acc) => void records.delete(acc),
            all: async () => [...records.values()],
        };
        const { transport, backend } = await fakeBackend();
        const push = new Push(new Store(backend), env);
        await settle(5);
        tauri.emit('unifiedpush://endpoint', { endpoint: '' });
        await settle(10);
        expect(transport.calls('search', 'services').map(([a]) => a.acc)).toEqual([ACC]);
        expect(push.state.accounts[ACC]?.status).toBe('working');
    });

    it('maps a tag to its account and unregisters through the shell', async () => {
        const tauri = fakeTauri({ unifiedpush_status: () => ({ available: true }), unifiedpush_map: () => undefined, unifiedpush_unregister: () => undefined });
        const shell = await shellEnv();
        await shell.shell!.map('TAG', ACC);
        await shell.shell!.unsubscribe();
        expect(tauri.calls.filter(([c]) => c.startsWith('unifiedpush_') && c !== 'unifiedpush_status')).toEqual([
            ['unifiedpush_map', { tag: 'TAG', acc: ACC }],
            ['unifiedpush_unregister', {}],
        ]);
    });
});
