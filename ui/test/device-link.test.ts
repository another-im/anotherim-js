// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { TackyApi } from '../src/protocol/api.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { deviceLoginFromUri, deviceLoginUri } from '../src/protocol/xmpp-uri.js';
import { DeviceLinkCode } from '../src/state/device-link.js';
import type { PresenceAnswer } from '../src/state/android-shell.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * Device linking (XEP-0388 SASL2 + XEP-0484 FAST) on this side of the wire:
 * the two `account` methods, the URI a code carries, the sheet's state, and
 * the mock backend that stands in for `account.tcl`'s linkDevice/addFromUri.
 */

const LINK = { jid: 'ann@another.im', token: 'Ab+/cd==', ua: '0f3c2a4e-7b1d-4c6e-9a2f-1b2c3d4e5f60', mech: 'HT-SHA-256-NONE' };

describe('the device-link URI', () => {
    it('builds what deviceLoginFromUri reads back, percent-encoding the token', () => {
        const uri = deviceLoginUri({ ...LINK, ws: 'wss://another.im/ws' });
        expect(uri).toBe(
            'xmpp:ann%40another.im?login;token=Ab%2B%2Fcd%3D%3D;ua=0f3c2a4e-7b1d-4c6e-9a2f-1b2c3d4e5f60;mech=HT-SHA-256-NONE;ws=wss%3A%2F%2Fanother.im%2Fws',
        );
        expect(deviceLoginFromUri(uri)).toEqual({ ...LINK, ws: 'wss://another.im/ws' });
    });

    it('leaves ws out when there is none, as the backend does', () => {
        const uri = deviceLoginUri(LINK);
        expect(uri).not.toContain(';ws=');
        expect(deviceLoginFromUri(uri)).toEqual(LINK);
    });
});

describe('TackyApi device linking', () => {
    it('sends account link_device {acc} and account add_from_uri {uri} as requests', async () => {
        const { transport, backend } = await fakeBackend();
        const api = new TackyApi(backend);
        const linked = api.accountLinkDevice(ACCOUNT);
        expect(transport.sent).toEqual([['account', 'link_device', { acc: ACCOUNT }, expect.any(Number)]]);
        const answer = { ...LINK, ws: '', uri: deviceLoginUri(LINK) };
        transport.answer('account', 'link_device', answer);
        await expect(linked).resolves.toEqual(answer);

        const added = api.accountAddFromUri(answer.uri);
        expect(transport.calls('account', 'add_from_uri')[0]![0]).toEqual({ uri: answer.uri });
        transport.answer('account', 'add_from_uri', 'ann@another.im');
        await expect(added).resolves.toBe('ann@another.im');
    });
});

describe('DeviceLinkCode', () => {
    it('asks once at a time, keeps the answer, and shows a refusal as the error', async () => {
        const { transport, backend } = await fakeBackend();
        const code = new DeviceLinkCode(backend, ACCOUNT);
        code.create();
        code.create();
        expect(transport.calls('account', 'link_device')).toHaveLength(1);
        expect(code.state.busy).toBe(true);
        const answer = { ...LINK, ws: '', uri: deviceLoginUri(LINK) };
        transport.answer('account', 'link_device', answer);
        await flush();
        expect(code.state).toEqual({ link: answer, busy: false, error: '' });

        code.create();
        expect(code.state.link).toBeNull();
        transport.fail('account', 'link_device', 'Account holds no password: linking a device needs one');
        await flush();
        expect(code.state).toEqual({ link: null, busy: false, error: 'Account holds no password: linking a device needs one' });
    });

    it('drops an answer that arrives after a reset', async () => {
        const { transport, backend } = await fakeBackend();
        const code = new DeviceLinkCode(backend, ACCOUNT);
        code.create();
        code.reset();
        transport.answer('account', 'link_device', { ...LINK, ws: '', uri: deviceLoginUri(LINK) });
        await flush();
        expect(code.state).toEqual({ link: null, busy: false, error: '' });
    });
});

describe('the device-link code behind the unlock', () => {
    it('asks for the unlock first, and the server only after a yes', async () => {
        const { transport, backend } = await fakeBackend();
        const answers: PresenceAnswer[] = ['no', 'error', 'yes'];
        let asked = 0;
        const code = new DeviceLinkCode(backend, ACCOUNT, async () => (asked++, answers.shift()!));
        code.create();
        expect(code.state.busy).toBe(true);
        await flush();
        expect(asked).toBe(1);
        expect(transport.calls('account', 'link_device')).toHaveLength(0);
        expect(code.state).toEqual({ link: null, busy: false, error: '' });

        code.create();
        await flush();
        expect(transport.calls('account', 'link_device')).toHaveLength(0);
        expect(code.state.error).toBe('Could not check that it is you. Try again.');

        code.create();
        await flush();
        expect(asked).toBe(3);
        expect(transport.calls('account', 'link_device')[0]![0]).toEqual({ acc: ACCOUNT });
    });

    it('drops an unlock answered after the code was put away', async () => {
        const { transport, backend } = await fakeBackend();
        let answerCheck: (a: PresenceAnswer) => void = () => undefined;
        const code = new DeviceLinkCode(backend, ACCOUNT, () => new Promise((r) => (answerCheck = r)));
        code.create();
        code.reset();
        answerCheck('yes');
        await flush();
        expect(transport.calls('account', 'link_device')).toHaveLength(0);
        expect(code.state.busy).toBe(false);
    });
});

describe('the mock backend', () => {
    async function mock(options: ConstructorParameters<typeof MockTransport>[0] = {}) {
        const transport = new MockTransport({ autoScript: false, ...options });
        const backend = new Backend(transport, { timeoutMs: 2000 });
        await backend.start();
        return { backend, api: new TackyApi(backend) };
    }

    it('mints a code for the account under a fresh user agent id, with its WebSocket URL', async () => {
        const { backend, api } = await mock();
        const first = await api.accountLinkDevice(ACCOUNT);
        expect(first).toMatchObject({ jid: ACCOUNT, mech: 'HT-SHA-256-NONE', ws: '' });
        expect(first.token.length).toBeGreaterThan(20);
        expect(first.ua).toMatch(/^[0-9a-f-]{36}$/);
        expect(deviceLoginFromUri(first.uri)).toEqual({ jid: ACCOUNT, token: first.token, ua: first.ua, mech: first.mech });

        api.accountSet(ACCOUNT, { websocket_url: 'wss://another.im/ws' });
        const second = await api.accountLinkDevice(ACCOUNT);
        expect(second.ua).not.toBe(first.ua);
        expect(second.token).not.toBe(first.token);
        expect(second.ws).toBe('wss://another.im/ws');
        expect(deviceLoginFromUri(second.uri)?.ws).toBe('wss://another.im/ws');
        await backend.stop();
    });

    it('refuses to link from a server without FAST, an account without a password, or no account', async () => {
        const noFast = await mock({ fastTokens: false });
        await expect(noFast.api.accountLinkDevice(ACCOUNT)).rejects.toThrow(
            'the server offers no FAST token for HT-SHA-256-NONE (XEP-0484); the device cannot be linked this way',
        );
        await noFast.backend.stop();

        const { backend, api } = await mock();
        await expect(api.accountLinkDevice('nobody@another.im')).rejects.toThrow("Account doesn't exist: nobody@another.im");
        // A linked device holds a token, not a password, and cannot link a third.
        const uri = deviceLoginUri({ ...LINK, jid: 'new@another.im' });
        await api.accountAddFromUri(uri);
        await expect(api.accountLinkDevice('new@another.im')).rejects.toThrow(
            'Account holds no password: linking a device needs one',
        );
        await backend.stop();
    });

    it('addFromUri adds the account with no password and the link\'s ws, and says Added', async () => {
        const { backend, api } = await mock({ accounts: [] });
        const added: string[] = [];
        backend.on('account', 'Added', (a) => added.push(String(a.acc)));
        const uri = deviceLoginUri({ ...LINK, jid: 'new@Another.im', ws: 'wss://another.im/ws' });
        await expect(api.accountAddFromUri(uri)).resolves.toBe('new@another.im');
        expect(added).toEqual(['new@another.im']);
        await expect(api.accountList()).resolves.toEqual(['new@another.im']);
        const info = await api.accountGet('new@another.im');
        expect(info.password).toBe('');
        expect(info.websocket_url).toBe('wss://another.im/ws');
        expect(info.enabled).toBe(false);
        await backend.stop();
    });

    it('addFromUri refuses anything that is not a sign-in link, in the backend\'s words', async () => {
        const { backend, api } = await mock({ accounts: [] });
        await expect(api.accountAddFromUri('xmpp:bob@example.org?roster;preauth=T')).rejects.toThrow(
            'not a device sign-in link (query type is "roster", not login)',
        );
        await expect(api.accountAddFromUri('https://example.org/')).rejects.toThrow('not an xmpp: URI');
        await expect(api.accountAddFromUri('xmpp:me@x?login;ua=u;mech=m')).rejects.toThrow('the link is missing its token');
        await expect(api.accountList()).resolves.toEqual([]);
        await backend.stop();
    });

    it('Store.signInFromUri adds and enables the account', async () => {
        const { backend, api } = await mock({ accounts: [] });
        const store = new Store(backend);
        await store.begin();
        const events: string[] = [];
        backend.on('account', null, (_a, _m, name) => events.push(name));
        await expect(store.signInFromUri(deviceLoginUri({ ...LINK, jid: 'new@another.im' }))).resolves.toBe('new@another.im');
        await flush();
        expect(events).toEqual(['Added', 'Enabled']);
        await expect(api.accountListEnabled()).resolves.toEqual(['new@another.im']);
        await backend.stop();
    });
});
