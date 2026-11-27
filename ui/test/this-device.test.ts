/**
 * Which of our sessions is this device (state/this-device.ts): the resource
 * of the full JID libtacky says it bound (`conn bound_jid`, 1.1.7), and
 * among XEP-0494 clients the one listed by our XEP-0388 user-agent id.
 */
import { describe, expect, it } from 'vitest';
import { Store } from '../src/state/store.js';
import { isThisClient, isThisDevice, NO_DEVICE, readThisDevice } from '../src/state/this-device.js';
import { resourceOf } from '../src/protocol/jid.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';

describe('this device', () => {
    it('reads the resource of the bound JID and our user-agent id', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const read = readThisDevice(store, ACC);
        await flush();
        expect(transport.calls('conn', 'bound_jid').map(([a]) => a)).toEqual([{ acc: ACC }]);
        transport.answer('conn', 'bound_jid', `${ACC}/another.im.BFX9S-6ohC`);
        transport.answer('account', 'user_agent_id', 'ua-1234');
        expect(await read).toEqual({ resource: 'another.im.BFX9S-6ohC', uaId: 'ua-1234' });
    });

    it('knows no resource while there is no stream, nor when libtacky does not answer', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        let read = readThisDevice(store, ACC);
        await flush();
        transport.answer('conn', 'bound_jid', '');
        transport.fail('account', 'user_agent_id', 'unknown method');
        expect(await read).toEqual(NO_DEVICE);
        read = readThisDevice(store, ACC);
        await flush();
        transport.fail('conn', 'bound_jid', 'unknown method');
        transport.answer('account', 'user_agent_id', 'ua-1234');
        expect(await read).toEqual({ resource: '', uaId: 'ua-1234' });
    });

    it('takes the resource of a full JID only', () => {
        expect(resourceOf(`${ACC}/web`)).toBe('web');
        expect(resourceOf(`${ACC}/a/b`)).toBe('a/b');
        expect(resourceOf(ACC)).toBe('');
        expect(resourceOf('')).toBe('');
    });

    it('matches the bound resource exactly, and nothing when it is not known', () => {
        const d = { resource: 'another.im.BFX9S-6ohC', uaId: '' };
        expect(isThisDevice('another.im.BFX9S-6ohC', d)).toBe(true);
        expect(isThisDevice('another.im.BFX9S-6ohCx', d)).toBe(false);
        expect(isThisDevice('BFX9S-6ohC', d)).toBe(false);
        expect(isThisDevice('', d)).toBe(false);
        expect(isThisDevice('web', NO_DEVICE)).toBe(false);
    });

    it('matches a client listed by our user-agent id, alone or as Prosody prefixes it', () => {
        const d = { resource: '', uaId: 'ua-1234' };
        expect(isThisClient('ua-1234', d)).toBe(true);
        expect(isThisClient('client/ua-1234', d)).toBe(true);
        expect(isThisClient('client/ua-12345', d)).toBe(false);
        expect(isThisClient('grant/xyz', d)).toBe(false);
        expect(isThisClient('', d)).toBe(false);
        expect(isThisClient('client/ua-1234', NO_DEVICE)).toBe(false);
    });
});
