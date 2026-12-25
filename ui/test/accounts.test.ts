import { describe, expect, it, vi } from 'vitest';
import { AccountSettings } from '../src/state/account-settings.js';
import { AccountsState, stateText } from '../src/state/accounts.js';
import { Store } from '../src/state/store.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'me@another.im';

async function setup() {
    const { transport, backend } = await fakeBackend();
    return { transport, store: new Store(backend) };
}

describe('AccountSettings', () => {
    async function loaded(row: Record<string, string> = {}, nick = 'Me') {
        const { transport, store } = await setup();
        const s = new AccountSettings(store, ACC);
        expect(transport.calls('account', 'get')[0]![0]).toEqual({ acc: ACC });
        // Our own nick: the subject is the account itself.
        expect(transport.calls('nick', 'get')[0]![0]).toEqual({ acc: ACC, jid: ACC });
        transport.answer('account', 'get', { acc: ACC, enabled: true, password: 'old', ...row });
        transport.answer('nick', 'get', nick);
        await flush();
        return { transport, store, s };
    }

    it('a save made while the read is out is not undone by its older answer', async () => {
        const { transport, store } = await setup();
        const s = new AccountSettings(store, ACC);
        transport.answer('nick', 'get', 'Me');
        await flush();
        s.save('new', 'Me', 'wss://h/ws', 'xmpp.h', 5223, true);
        transport.answer('account', 'get', { acc: ACC, enabled: true, password: 'old', proxy: 'socks5://p:1' });
        await flush();
        expect([s.password, s.websocketUrl, s.host, s.port, s.directTls]).toEqual(['new', 'wss://h/ws', 'xmpp.h', 5223, true]);
        // The part no save touched is the row's.
        expect(s.route.proxy).toBe('socks5://p:1');
    });

    it('reads the password, the WebSocket URL (missing is TCP) and the nick', async () => {
        const { s } = await loaded();
        expect([s.password, s.websocketUrl, s.nick]).toEqual(['old', '', 'Me']);
        // An older backend's row has no endpoint columns: the domain is dialled.
        expect([s.host, s.port, s.directTls]).toEqual(['', 0, false]);
    });

    it('reads the custom server: the port a number or null, tls direct or not', async () => {
        const { s } = await loaded({ host: 'xmpp.a', port: 5223 as unknown as string, tls: 'direct' });
        expect([s.host, s.port, s.directTls]).toEqual(['xmpp.a', 5223, true]);
        const { s: t } = await loaded({ host: 'xmpp.a', port: null as unknown as string, tls: '' });
        expect([t.host, t.port, t.directTls]).toEqual(['xmpp.a', 0, false]);
    });

    it('writes the custom server in one account set, each key only when it changed', async () => {
        const { transport, s } = await loaded({ host: 'xmpp.a', port: 5222 as unknown as string });
        s.save('old', 'Me', '', ' xmpp.b ', 5223, true);
        expect(transport.calls('account', 'set').map(([a]) => a)).toEqual([
            { acc: ACC, host: 'xmpp.b', port: 5223, tls: 'direct' },
        ]);
        expect(transport.calls('account', 'add')).toHaveLength(0);
        expect([s.host, s.port, s.directTls]).toEqual(['xmpp.b', 5223, true]);
        expect(s.status).toBe('Saved');

        // The three-argument save leaves the TCP endpoint alone; a URL goes
        // beside a host change in the same write.
        s.save('old', 'Me', 'wss://b/ws');
        expect(transport.calls('account', 'set').at(-1)![0]).toEqual({ acc: ACC, websocket_url: 'wss://b/ws' });

        // Back to the domain: "" clears the host and the port, "" the mode.
        s.save('old', 'Me', 'wss://b/ws', '', 0, false);
        expect(transport.calls('account', 'set').at(-1)![0]).toEqual({ acc: ACC, host: '', port: '', tls: '' });
        expect([s.host, s.port, s.directTls]).toEqual(['', 0, false]);

        // Nothing changed: nothing sent.
        const before = transport.calls('account', 'set').length;
        s.save('old', 'Me', 'wss://b/ws', '', 0, false);
        expect(transport.calls('account', 'set')).toHaveLength(before);
    });

    it('writes only what changed: the URL trimmed with account set, the password with account add', async () => {
        const { transport, s } = await loaded({ websocket_url: 'wss://a/ws' });
        const saved = vi.fn();
        s.onSaved(saved);
        s.save('new', 'Me', '  wss://b/ws ');
        expect(transport.calls('account', 'set').map(([a]) => a)).toEqual([{ acc: ACC, websocket_url: 'wss://b/ws' }]);
        expect(transport.calls('account', 'add').map(([a]) => a)).toEqual([{ acc: ACC, password: 'new' }]);
        // Both notifies: no token, and the save is done at once.
        expect(transport.calls('account', 'add')[0]![1]).toBeUndefined();
        expect(transport.calls('nick', 'set')).toHaveLength(0);
        expect(s.status).toBe('Saved');
        expect(saved).toHaveBeenCalledOnce();

        // "" is the way back to TCP; an unchanged password is not re-sent.
        s.save('new', 'Me', '');
        expect(transport.calls('account', 'set').at(-1)![0]).toEqual({ acc: ACC, websocket_url: '' });
        expect(transport.calls('account', 'add')).toHaveLength(1);
    });

    it('waits on nick set, a request, before calling the save done', async () => {
        const { transport, s } = await loaded();
        const saved = vi.fn();
        s.onSaved(saved);
        s.save('old', 'Duck');
        const [args, token] = transport.calls('nick', 'set')[0]!;
        expect(args).toEqual({ acc: ACC, nick: 'Duck' });
        expect(token).toBeTypeOf('number');
        expect([s.saving, s.status]).toEqual([true, 'Saving']);
        expect(saved).not.toHaveBeenCalled();
        transport.answer('nick', 'set', null);
        await flush();
        expect([s.saving, s.status, s.statusError]).toEqual([false, 'Saved', false]);
        expect(saved).toHaveBeenCalledOnce();
    });

    it('reports a refused nick as the error it was, and stays open', async () => {
        const { transport, s } = await loaded();
        const saved = vi.fn();
        s.onSaved(saved);
        s.save('old', 'Duck');
        transport.fail('nick', 'set', 'forbidden');
        await flush();
        expect([s.saving, s.status, s.statusError]).toEqual([false, 'Not allowed', true]);
        expect(saved).not.toHaveBeenCalled();
    });

    it('re-reads the nick on its own nick <Changed>, and when the account connects', async () => {
        const { transport, s, store } = await loaded();
        // `begin` is what wires the connected hooks.
        void store.begin();
        transport.event('nick', 'Changed', { acc: ACC, jid: 'someone@else' });
        expect(transport.calls('nick', 'get')).toHaveLength(1);
        transport.event('nick', 'Changed', { acc: ACC, jid: ACC });
        expect(transport.calls('nick', 'get')).toHaveLength(2);
        transport.answer('nick', 'get', 'Renamed');
        await flush();
        expect(s.nick).toBe('Renamed');
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        expect(transport.calls('nick', 'get')).toHaveLength(3);
    });

    it('publishes a picture as a request, narrates <Progress>, and says nothing on success', async () => {
        const { transport, s } = await loaded();
        s.publishAvatar({ data: 'iVBORw0K', width: 128, height: 128 });
        expect(transport.calls('avatar', 'publish')[0]![0]).toEqual({
            acc: ACC,
            data: 'iVBORw0K',
            type: 'image/png',
            width: 128,
            height: 128,
        });
        expect([s.avatarBusy, s.avatarStatus]).toEqual([true, 'Publishing']);
        transport.event('avatar', 'Progress', { acc: ACC, message: 'Uploading avatar data...' });
        // libtacky's own English steps are not for a reader (V12-8).
        expect(s.avatarStatus).toBe('Publishing');
        transport.answer('avatar', 'publish', '');
        await flush();
        expect([s.avatarBusy, s.avatarStatus, s.avatarError]).toEqual([false, '', false]);
    });

    it('shows a rejected publish and a failed removal as errors', async () => {
        const { transport, s } = await loaded();
        s.publishAvatar({ data: 'x', width: 128, height: 128 });
        transport.fail('avatar', 'publish', 'item-not-found');
        await flush();
        expect([s.avatarStatus, s.avatarError]).toEqual(['Not found', true]);
        s.clearAvatar();
        expect(transport.calls('avatar', 'disable')[0]![0]).toEqual({ acc: ACC });
        expect(s.avatarStatus).toBe('Removing');
        transport.answer('avatar', 'disable', '');
        await flush();
        expect(s.avatarStatus).toBe('');
    });
});

describe('AccountsState', () => {
    it('asks for the enabled ones with the integer 1, and pulls State and ConnError for each', async () => {
        const { transport, store } = await setup();
        const a = new AccountsState(store);
        const lists = transport.calls('account', 'list').map(([args]) => args);
        expect(lists).toEqual([{ enabled: 1 }, {}]);
        expect(a.label(ACC)).toBe('checking…');
        transport.deliver(['result', transport.calls('account', 'list')[1]![1]!, [ACC, 'off@x']]);
        await flush();
        expect(transport.calls('conn', 'pull').map(([args]) => args)).toEqual([
            { acc: ACC, event: 'State' },
            { acc: ACC, event: 'ConnError' },
            { acc: 'off@x', event: 'State' },
            { acc: 'off@x', event: 'ConnError' },
        ]);
        transport.deliver(['result', transport.calls('account', 'list')[0]![1]!, [ACC]]);
        await flush();
        // Enabled but no state yet is still a guess; disabled is known.
        expect(a.label(ACC)).toBe('checking…');
        expect(a.label('off@x')).toBe('disabled');
        transport.event('conn', 'State', { acc: ACC, state: 'connecting' });
        expect(a.label(ACC)).toBe('connecting…');
        transport.event('conn', 'AuthError', { acc: ACC });
        expect(a.label(ACC)).toBe('sign-in failed');
        transport.event('conn', 'ConnError', { acc: ACC });
        expect(a.label(ACC)).toBe('connection failed');
        transport.event('conn', 'State', { acc: ACC, state: 'waiting' });
        expect(a.label(ACC)).toBe('reconnecting…');
    });

    it('follows <Enabled>/<Disabled>, and enables, disables and removes as notifies', async () => {
        const { transport, store } = await setup();
        const a = new AccountsState(store);
        transport.answer('account', 'list', []);
        transport.deliver(['result', transport.calls('account', 'list')[0]![1]!, []]);
        await flush();
        transport.event('account', 'Enabled', { acc: ACC });
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        expect([a.enabled(ACC), a.label(ACC)]).toEqual([true, 'connected']);
        transport.event('account', 'Disabled', { acc: ACC });
        expect(a.label(ACC)).toBe('disabled');
        a.enable(ACC);
        // The first asks whether the account waits for a route (state/route-hold.ts).
        await flush();
        a.disable(ACC);
        a.enable(ACC);
        a.disable(ACC);
        a.remove(ACC);
        expect(transport.sent.slice(-3)).toEqual([
            ['account', 'enable', { acc: ACC }],
            ['account', 'disable', { acc: ACC }],
            ['account', 'remove', { acc: ACC }],
        ]);
    });

    it('takes this device off the encryption lists before a connected account goes, says when that failed, and removes it all the same', async () => {
        vi.useFakeTimers();
        try {
            const { transport, store } = await setup();
            const a = new AccountsState(store);
            transport.event('account', 'Enabled', { acc: ACC });
            transport.event('conn', 'State', { acc: ACC, state: 'connected' });
            const removed = () => transport.calls('account', 'remove').length;
            const toast = vi.spyOn(store.ui, 'toast');
            const go = async (settle: () => unknown) => {
                const before = removed();
                a.remove(ACC);
                await vi.advanceTimersByTimeAsync(0);
                expect(removed()).toBe(before);
                await settle();
                await vi.advanceTimersByTimeAsync(0);
                expect(removed()).toBe(before + 1);
                return toast.mock.calls.splice(0).length;
            };
            const last = () => transport.calls('omemo', 'retire').at(-1)![1]!;
            expect(await go(() => transport.deliver(['result', last(), { ok: true, results: [] }]))).toBe(0);
            expect(await go(() => transport.deliver(['error', last(), 'OMEMO is not ready']))).toBe(0);
            // By its code (libtacky 1.5.0), whatever the words; another code says nothing of the kind.
            expect(await go(() => transport.deliver(['error', last(), 'OMEMO ще не готовий', { code: 'OMEMO NOT_READY' }]))).toBe(0);
            expect(await go(() => transport.deliver(['error', last(), 'OMEMO is not ready', { code: 'OMEMO BUSY' }]))).toBe(1);
            expect(await go(() => transport.deliver(['result', last(), { ok: false, results: [] }]))).toBe(1);
            expect(await go(() => transport.deliver(['error', last(), 'the list could not be read']))).toBe(1);
            expect(await go(() => vi.advanceTimersByTimeAsync(10_000))).toBe(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('says at a log out what it cannot take off the lists with no session, removes the account all the same, and only once', async () => {
        const { transport, store } = await setup();
        const a = new AccountsState(store);
        const toast = vi.spyOn(store.ui, 'toast');
        const words = `This device may still be on ${ACC}'s encryption list`;
        const removed = () => transport.calls('account', 'remove').length;
        transport.event('account', 'Enabled', { acc: ACC });
        transport.event('conn', 'State', { acc: ACC, state: 'waiting' });
        a.logOut(ACC);
        expect(toast.mock.calls.map(([w]) => w)).toEqual([words]);
        expect(removed()).toBe(1);
        expect(transport.calls('omemo', 'retire')).toHaveLength(0);
        // An attempt to sign in taken back, or an account deleted at its server, has nothing to say.
        a.remove(ACC);
        expect(toast).toHaveBeenCalledTimes(1);
        // Pressed twice while the server is slow: one request, one removal.
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        a.logOut(ACC);
        a.logOut(ACC);
        const asked = transport.calls('omemo', 'retire');
        expect(asked).toHaveLength(1);
        // The link went meanwhile: `not ready` is then no word that there was nothing to take off.
        transport.event('conn', 'State', { acc: ACC, state: 'waiting' });
        transport.deliver(['error', asked[0]![1]!, 'OMEMO is not ready']);
        await flush();
        expect(removed()).toBe(3);
        expect(toast).toHaveBeenCalledTimes(2);
        expect(toast).toHaveBeenLastCalledWith(words, 6000);
    });

    it('forgets what the page keeps of a removed account outside the store, and only of it (the audit of 2026-10-27, U13)', async () => {
        const kept = fakeLocalStorage({
            'anotherim.front': ACC,
            'anotherim.room-level-ends': JSON.stringify({ [`${ACC}\u001fpond@muc.h`]: { at: 1, back: 'always' }, ['other@h\u001fpond@muc.h']: { at: 2, back: 'always' } }),
            'anotherim.plainNotice.closed': JSON.stringify([`${ACC} mira@h`, 'other@h mira@h']),
        });
        try {
            const { store } = await setup();
            new AccountsState(store).remove(ACC);
            expect(kept.get('anotherim.front')).toBeUndefined();
            expect(Object.keys(JSON.parse(kept.get('anotherim.room-level-ends')!))).toEqual(['other@h\u001fpond@muc.h']);
            expect(JSON.parse(kept.get('anotherim.plainNotice.closed')!)).toEqual(['other@h mira@h']);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('made before the backend started (boot makes Delivery, which reads it), reads the enabled set again with the account list', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        const store = new Store(backend);
        // Its reads fail: the backend is not started yet.
        const a = new AccountsState(store);
        await flush();
        expect(a.known(ACCOUNT)).toBe(false);
        await backend.start();
        await store.begin();
        await flush();
        expect([a.known(ACCOUNT), a.enabled(ACCOUNT)]).toEqual([true, true]);
        // The account menu's Disconnect: the row says Disconnected and the menu offers Reconnect by this.
        a.disable(ACCOUNT);
        await flush();
        expect([a.known(ACCOUNT), a.enabled(ACCOUNT)]).toEqual([true, false]);
    });

    it('has words for every state AccountRail.qml names', () => {
        expect(stateText('', true, true)).toBe('offline');
        expect(stateText('disconnected', true, true)).toBe('offline');
        expect(stateText('authenticating', true, true)).toBe('signing in…');
        expect(stateText('binding', true, true)).toBe('signing in…');
        expect(stateText('offline', true, true)).toBe('no network');
        expect(stateText('connected', false, true)).toBe('disabled');
        expect(stateText('connected', true, false)).toBe('checking…');
    });
});

/** A localStorage of the page's own (node has none). */
function fakeLocalStorage(seed: Record<string, string>): Map<string, string> {
    const m = new Map(Object.entries(seed));
    vi.stubGlobal('localStorage', {
        getItem: (k: string) => m.get(k) ?? null,
        setItem: (k: string, v: string) => void m.set(k, String(v)),
        removeItem: (k: string) => void m.delete(k),
    });
    return m;
}
