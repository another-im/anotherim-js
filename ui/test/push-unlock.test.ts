import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PushRecord } from '../src/push/keystore.js';
import { encodeNode, Push, type PushEnv } from '../src/state/push.js';
import { Store } from '../src/state/store.js';
import { begunStore } from './state-cov-helpers.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * A session that comes up before the messages are open (libtacky's call
 * tier connects at once, the page opens the store with this device's key
 * meanwhile) is kept as they open, so no other connect follows: the account
 * is registered for push then (issue #344).
 */

const ACC = 'ann@another.im';
const SUB = { endpoint: 'https://ntfy.example.net/up1', p256dh: 'P', auth: 'A' };
const NODE = encodeNode(SUB.endpoint, SUB.p256dh, SUB.auth, 'TAG');

function env(rec?: Partial<PushRecord>): PushEnv {
    const records = new Map<string, PushRecord>(rec ? [[ACC, { acc: ACC, tag: 'TAG', ...rec } as PushRecord]] : []);
    return {
        supported: () => true,
        permission: () => 'granted',
        requestPermission: async () => 'granted',
        registration: async () => null,
        x25519: async () => false,
        keystore: {
            get: async (acc) => records.get(acc),
            put: async (r) => (records.set(r.acc, r), r.acc),
            remove: async (acc) => void records.delete(acc),
            all: async () => [...records.values()],
        },
        enabled: { get: () => null, set: () => undefined },
        shell: { subscribe: () => new Promise(() => {}), map: async () => {}, unsubscribe: async () => {}, current: async () => SUB },
    };
}

async function settle(n = 30) {
    for (let i = 0; i < n; i++) await flush();
}

afterEach(() => void vi.restoreAllMocks());

async function up(status: string, rec?: Partial<PushRecord>) {
    const t = await begunStore(status);
    const push = new Push(t.store, env(rec));
    const looked = () => t.transport.calls('search', 'services').map(([a]) => a.acc);
    const connect = async () => {
        t.transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await settle();
    };
    const open = async () => {
        t.transport.event('storage', 'Unlocked', {});
        await flush();
        t.transport.answer('storage', 'status', 'unlocked');
        await settle();
    };
    return { ...t, push, looked, connect, open };
}

describe('an account up before the messages open', () => {
    it('is registered once they do, though its session goes on and nothing connects again', async () => {
        const { looked, connect, open } = await up('call');
        await connect();
        expect(looked()).toEqual([]);
        await open();
        expect(looked()).toEqual([ACC]);
    });

    it('asks for nothing more where the registration made before stands', async () => {
        const { push, looked, connect, open } = await up('call', { node: NODE, service: 'push.another.im', module: 'webpush' });
        await connect();
        expect(push.state.accounts[ACC]?.status).toBe('on');
        await open();
        expect(looked()).toEqual([]);
    });

    it('waits for the store to say whether they are open', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        new Push(store, env());
        void store.begin();
        const looked = () => transport.calls('search', 'services').length;
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await settle();
        expect(looked()).toBe(0);
        transport.answer('storage', 'status', 'unlocked');
        await settle();
        expect(looked()).toBe(1);
    });

    it('is not registered once its session is gone: the next connect does it', async () => {
        const { transport, looked, connect, open } = await up('call');
        await connect();
        transport.event('conn', 'State', { acc: ACC, state: 'waiting' });
        await open();
        expect(looked()).toEqual([]);
        await connect();
        expect(looked()).toEqual([ACC]);
    });
});
