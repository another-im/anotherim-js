// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { Push, pushVendor, type PushEnv } from '../src/state/push.js';
import { PushMirror, type MirrorStore } from '../src/state/push-mirror.js';
import type { PushRecord } from '../src/push/keystore.js';
import { mentioned, mentionGetsThrough, mutedNow, notice } from '../src/push/notice.js';
import { resubscribe } from '../src/push/resubscribe.js';
import { pushOf } from '../src/views/notifications-sheet.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';

function env(over: Partial<PushEnv> = {}) {
    const records = new Map<string, PushRecord>();
    let enabled: boolean | null = null;
    const e: PushEnv = {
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
        enabled: { get: () => enabled, set: (on) => (enabled = on) },
        ...over,
    };
    return { e, records };
}

async function store() {
    const { transport, backend } = await fakeBackend();
    return { transport, store: new Store(backend) };
}

describe('push is the default (push.md, NOTIFY.md §5)', () => {
    it('is on when the browser granted notifications and the reader never turned it off', async () => {
        const { store: s } = await store();
        expect(new Push(s, env().e).state.enabled).toBe(true);
        expect(new Push(s, env({ permission: () => 'default' }).e).state.enabled).toBe(false);
        const off = env();
        off.e.enabled.set(false);
        expect(new Push(s, off.e).state.enabled).toBe(false);
    });

    it("waits for its switch in a browser, whose push is the vendor's service: the permission alone subscribes nothing", async () => {
        const { store: s } = await store();
        const { e } = env({ optIn: true, vendor: () => 'Google' });
        const push = new Push(s, e);
        expect(push.state.enabled).toBe(false);
        expect(push.state.vendor).toBe('Google');
        const register = vi.spyOn(push, 'register').mockResolvedValue(undefined);
        // Allowing notices asks and patches, and registers nothing.
        expect(await push.allowNotifications()).toBe('granted');
        expect(register).not.toHaveBeenCalled();
        expect(e.enabled.get()).toBeNull();
        // Turned on from its switch: kept, and every account registers.
        await push.enable([ACC]);
        expect(e.enabled.get()).toBe(true);
        expect(register).toHaveBeenCalledWith(ACC);
    });

    it('keeps a browser subscription made while the default was on, and reads its switch on', async () => {
        const { store: s } = await store();
        const { e, records } = env({ optIn: true });
        records.set(ACC, { acc: ACC, tag: 'T', privateKey: null, publicKey: '', node: 'NODE', service: 'push.another.im' });
        const push = new Push(s, e);
        expect(push.state.enabled).toBe(false);
        await flush();
        expect(push.state.enabled).toBe(true);
        expect(e.enabled.get()).toBe(true);
        // Nothing registered before: stays off; turned off before: stays off.
        const fresh = env({ optIn: true });
        const none = new Push(s, fresh.e);
        await flush();
        expect(none.state.enabled).toBe(false);
        expect(fresh.e.enabled.get()).toBeNull();
        const off = env({ optIn: true });
        off.records.set(ACC, { acc: ACC, tag: 'T', privateKey: null, publicKey: '', node: 'NODE', service: 'push.another.im' });
        off.e.enabled.set(false);
        const kept = new Push(s, off.e);
        await flush();
        expect(kept.state.enabled).toBe(false);
    });

    it('withdraws the registrations and leaves the switch as it is', async () => {
        const { store: s } = await store();
        const { e, records } = env();
        records.set(ACC, { acc: ACC, tag: 'T', privateKey: null, publicKey: '', node: 'NODE', service: 'push.another.im' });
        e.enabled.set(true);
        const push = new Push(s, e);
        await push.withdraw();
        expect(records.get(ACC)?.node).toBe('');
        expect(push.state.enabled).toBe(true);
        expect(e.enabled.get()).toBe(true);
    });

    it("names the push service's vendor by the endpoint, else by the browser", () => {
        expect(pushVendor('https://fcm.googleapis.com/fcm/send/abc')).toBe('Google');
        expect(pushVendor('https://updates.push.services.mozilla.com/wpush/v2/x')).toBe('Mozilla');
        expect(pushVendor('https://web.push.apple.com/QK')).toBe('Apple');
        expect(pushVendor('https://wns2-par02p.notify.windows.com/w/?token=x')).toBe('Microsoft');
        expect(pushVendor('https://push.example.org/e')).toBe('');
        expect(pushVendor('not a url', 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0')).toBe('Mozilla');
        const chrome = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
        expect(pushVendor('', chrome)).toBe('Google');
        expect(pushVendor('', chrome + ' Edg/140.0.0.0')).toBe('Microsoft');
        expect(pushVendor('', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15')).toBe('Apple');
        expect(pushVendor('', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0 Mobile/15E148 Safari/604.1')).toBe('Apple');
        expect(pushVendor('', '')).toBe('');
    });

    it("registers every account again when the worker says the subscription changed, and clears the record's stale mark", async () => {
        const { store: s } = await store();
        let changed: (() => void) | undefined;
        const { e, records } = env({ onSubscriptionChange: (cb) => (changed = cb) });
        records.set(ACC, { acc: ACC, tag: 'T', privateKey: null, publicKey: '', node: 'NODE', service: 'push.another.im', stale: true });
        records.set('mole@x', { acc: 'mole@x', tag: 'U', privateKey: null, publicKey: '', node: '', service: '' });
        const push = new Push(s, e);
        const register = vi.spyOn(push, 'register').mockResolvedValue(undefined);
        changed!();
        await flush();
        expect(register.mock.calls.map((c) => c[0])).toEqual([ACC]);
    });
});

describe('the worker side', () => {
    it('resubscribes with the old key and marks the registered records stale', async () => {
        const key = new Uint8Array([1, 2, 3]).buffer;
        const subscribe = vi.fn(async () => ({}) as PushSubscription);
        const records: PushRecord[] = [
            { acc: ACC, tag: 'T', privateKey: null, publicKey: '', node: 'NODE', service: 'push.another.im' },
            { acc: 'mole@x', tag: 'U', privateKey: null, publicKey: '', node: '', service: '' },
        ];
        const put = vi.fn(async (r: PushRecord) => void records.splice(records.findIndex((x) => x.acc === r.acc), 1, r));
        const renewed = await resubscribe(
            { subscribe, getSubscription: async () => null } as unknown as PushManager,
            { options: { applicationServerKey: key } },
            { all: async () => [...records], put },
        );
        expect(renewed).toBe(true);
        expect(subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: new Uint8Array(key) });
        expect(records.find((r) => r.acc === ACC)?.stale).toBe(true);
        expect(records.find((r) => r.acc === 'mole@x')?.stale).toBeUndefined();
    });

    it('names the sender from the mirrored roster and shows a muted chat silent', () => {
        const summary = { sender: 'mole@example.net', count: 1, kind: 'message' as const };
        const plain = notice({ v: 2, kind: 'message', t: 'T' }, { acc: ACC }, summary);
        expect(plain.title).toBe('mole@example.net');
        expect(plain.options.silent).toBe(false);
        const named = notice({ v: 2, kind: 'message', t: 'T' }, { acc: ACC }, summary, { name: 'Mole', muted: true });
        expect(named.title).toBe('Mole');
        expect(named.options.silent).toBe(true);
        expect(named.options.renotify).toBe(false);
        expect(mutedNow(undefined)).toBe(false);
        expect(mutedNow('never')).toBe(true);
        expect(mutedNow('2000-01-01T00:00:00Z')).toBe(false);
        expect(mutedNow('2999-01-01T00:00:00Z')).toBe(true);
    });

    it('lets a mention through only a mute that lets mentions through', () => {
        const mention = { mention: true as const };
        expect(mentionGetsThrough(mention, { mentions: true })).toBe(true);
        expect(mentionGetsThrough(mention, { mentions: false })).toBe(false);
        // a row an older page mirrored, with no `mentions`, reads as a mute outright
        expect(mentionGetsThrough(mention, {})).toBe(false);
        expect(mentionGetsThrough({}, { mentions: true })).toBe(false);
        expect(mentionGetsThrough(null, { mentions: true })).toBe(false);
        expect(mentioned(1)).toBe('Mentioned you');
        expect(mentioned(0)).toBe('Mentioned you');
        expect(mentioned(4)).toBe('Mentioned you · 4 new messages');
        // a call is worded as a call, flag or not
        const call = notice({ v: 2, kind: 'call', t: 'T' }, { acc: ACC }, { sender: 'mira@example.org', count: 1, kind: 'call', mention: true });
        expect(call.options.body).toBe('Open another.im to answer.');
    });
});

/** A store begun on the fake backend with one account, `chats` and `roster` seeded. */
async function began(chats: ChatEntry[] = [], roster: unknown[] = []) {
    const { transport, store: s } = await store();
    const begun = s.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    transport.answerSettings();
    await flush();
    transport.answer('audio', 'engine', 'native');
    await flush();
    transport.answer('account', 'list', [ACC]);
    await flush();
    transport.answer('chatlist', 'get', chats as never);
    transport.answer('roster', 'get', roster as never);
    await flush();
    transport.answer('calls', 'list', []);
    await begun;
    return { transport, store: s };
}

describe('the mirror', () => {
    it('writes the names and the mute list of the active account, only what changed', async () => {
        const writes: string[] = [];
        const into: MirrorStore = {
            name: async (acc, jid, name) => void writes.push(`name ${acc} ${jid} ${name}`),
            unname: async () => undefined,
            mute: async (acc, jid, until) => void writes.push(`mute ${acc} ${jid} ${until}`),
            unmute: async (acc, jid) => void writes.push(`unmute ${acc} ${jid}`),
            forget: async () => undefined,
        };
        const chats: ChatEntry[] = [
            { jid: 'mole@x', name: 'Mole', groupchat: false, autojoin: false, last_activity: 0, unread: 0, unread_mentions: 0, approved: true, groups: [], muted: 1, muted_until: 'never' },
        ];
        const { transport, store: s } = await began(chats, [{ jid: 'reed@x', name: 'Reed', approved: true, groups: [] }]);
        const mirror = new PushMirror(s, into);
        expect(writes.sort()).toEqual([`mute ${ACC} mole@x never`, `name ${ACC} mole@x Mole`, `name ${ACC} reed@x Reed`]);
        expect(mirror.sync()).toBe(0);
        transport.event('chatlist', 'Item', { acc: ACC, item: { ...chats[0], muted: 0, muted_until: '' } as never });
        await flush();
        expect(writes.at(-1)).toBe(`unmute ${ACC} mole@x`);
    });

    it('drops a name that is gone, keeps a room under one key, and forgets a removed account', async () => {
        const writes: string[] = [];
        const into: MirrorStore = {
            name: async (acc, jid, name) => void writes.push(`name ${acc} ${jid} ${name}`),
            unname: async (acc, jid) => void writes.push(`unname ${acc} ${jid}`),
            mute: async (acc, jid, until) => void writes.push(`mute ${acc} ${jid} ${until}`),
            unmute: async (acc, jid) => void writes.push(`unmute ${acc} ${jid}`),
            forget: async (acc) => void writes.push(`forget ${acc}`),
        };
        const row = { groupchat: false, autojoin: false, last_activity: 0, unread: 0, unread_mentions: 0, approved: true, groups: [] };
        const chats: ChatEntry[] = [
            { ...row, jid: 'mole@x', name: 'Mole' },
            { ...row, jid: 'den@rooms.x?join', name: 'Den', groupchat: true, muted: 1, muted_until: 'never' },
        ];
        const { transport, store: s } = await began(chats);
        new PushMirror(s, into);
        expect(writes.sort()).toEqual([`mute ${ACC} den@rooms.x never`, `name ${ACC} den@rooms.x Den`, `name ${ACC} mole@x Mole`]);
        writes.length = 0;
        transport.event('chatlist', 'Item', { acc: ACC, item: { ...chats[0], name: '' } as never });
        await flush();
        expect(writes).toEqual([`unname ${ACC} mole@x`]);
        writes.length = 0;
        transport.event('account', 'Removed', { acc: ACC });
        await flush();
        // The attachment policy is read again first.
        transport.answerSettings();
        await flush();
        transport.answer('account', 'list', []);
        await flush();
        expect(writes).toEqual([`forget ${ACC}`]);
    });

    it('mirrors a room on mentions only as muted with mentions through, so the worker rings only for a mention as the shells do', async () => {
        const writes: string[] = [];
        const into: MirrorStore = {
            name: async () => undefined,
            unname: async () => undefined,
            mute: async (acc, jid, until, mentions) => void writes.push(`mute ${acc} ${jid} ${until} ${mentions}`),
            unmute: async (acc, jid) => void writes.push(`unmute ${acc} ${jid}`),
            forget: async () => undefined,
        };
        const room = { jid: 'quiet@conf.x?join', name: '', groupchat: true, autojoin: true, last_activity: 0, unread: 0, unread_mentions: 0, approved: true, groups: [], muted: 0, notify: 'mentions' };
        const { transport, store: s } = await began([room as ChatEntry]);
        new PushMirror(s, into);
        expect(writes).toEqual([`mute ${ACC} quiet@conf.x never true`]);
        // muted outright: the same row, written again without mentions
        transport.event('chatlist', 'Item', { acc: ACC, item: { ...room, muted: 1, notify: 'none' } as never });
        await flush();
        expect(writes.at(-1)).toBe(`mute ${ACC} quiet@conf.x never false`);
        transport.event('chatlist', 'Item', { acc: ACC, item: { ...room, notify: 'mentions' } as never });
        await flush();
        expect(writes.at(-1)).toBe(`mute ${ACC} quiet@conf.x never true`);
        expect(writes).toHaveLength(3);
        transport.event('chatlist', 'Item', { acc: ACC, item: { ...room, notify: 'all' } as never });
        await flush();
        expect(writes.at(-1)).toBe(`unmute ${ACC} quiet@conf.x`);
    });
});

describe('the Notifications preference', () => {
    it('names the push service beside each account', async () => {
        const { store: s } = await began();
        const push = new Push(s, env().e);
        s.feature('push', () => push);
        expect(pushOf(s)).toBe(push);
        Object.assign(push.state.accounts, { [ACC]: { status: 'on', detail: '', service: 'push.another.im' } });
        const sheet = document.createElement('aim-account-push');
        sheet.store = s;
        sheet.acc = ACC;
        document.body.appendChild(sheet);
        await sheet.updateComplete;
        expect(sheet.shadowRoot!.querySelector('.through')?.textContent).toBe('Push through push.another.im');
        expect(sheet.shadowRoot!.querySelector('.status--on')).not.toBeNull();
        document.body.innerHTML = '';
    });
});
