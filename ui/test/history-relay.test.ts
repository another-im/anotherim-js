// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { HistoryRelay } from '../src/state/history-relay.js';
import type { Store } from '../src/state/store.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The switch for libtacky's `historyrelay`: whether this account's verified
 * devices hand each other the messages one of them could not read.
 */

async function world() {
    const { transport, backend } = await fakeBackend();
    const relay = new HistoryRelay({ backend } as unknown as Store);
    let told = 0;
    relay.subscribe(() => told++);
    return { transport, relay, told: () => told };
}

describe('HistoryRelay', () => {
    it('is unknown until the setting is read, on when unset and off at "0"', async () => {
        const { transport, relay, told } = await world();
        expect(relay.on(ACCOUNT)).toBeNull();
        expect(relay.on(ACCOUNT)).toBeNull();
        expect(transport.calls('setting', 'get')).toEqual([[{ acc: ACCOUNT, key: 'history_relay' }, expect.any(Number)]]);
        transport.answer('setting', 'get', '');
        await flush();
        expect(relay.on(ACCOUNT)).toBe(true);
        expect(told()).toBe(1);

        const other = 'second@example.org';
        expect(relay.on(other)).toBeNull();
        transport.answer('setting', 'get', '0');
        await flush();
        expect(relay.on(other)).toBe(false);
        expect(relay.on(ACCOUNT)).toBe(true);
    });

    it('asks again when the read failed', async () => {
        const { transport, relay } = await world();
        relay.on(ACCOUNT);
        transport.fail('setting', 'get', 'offline');
        await flush();
        expect(relay.on(ACCOUNT)).toBeNull();
        expect(transport.calls('setting', 'get')).toHaveLength(2);
    });

    it('writes the setting, and asks for what is missing when turned on', async () => {
        const { transport, relay } = await world();
        relay.set(ACCOUNT, false);
        expect(relay.on(ACCOUNT)).toBe(false);
        expect(transport.calls('setting', 'set').at(-1)![0]).toEqual({ acc: ACCOUNT, key: 'history_relay', value: '0' });
        expect(transport.calls('historyrelay', 'ask')).toHaveLength(0);
        // The value just set stands; no read is made over it.
        expect(transport.calls('setting', 'get')).toHaveLength(0);

        relay.set(ACCOUNT, true);
        expect(relay.on(ACCOUNT)).toBe(true);
        expect(transport.calls('setting', 'set').at(-1)![0]).toEqual({ acc: ACCOUNT, key: 'history_relay', value: '1' });
        expect(transport.calls('historyrelay', 'ask')[0]![0]).toEqual({ acc: ACCOUNT });
    });
});
