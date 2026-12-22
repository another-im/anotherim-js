// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { notice, noticeKey } from '../src/push/notice.js';
import { Store } from '../src/state/store.js';
import { Push, type PushEnv } from '../src/state/push.js';
import type { PushRecord } from '../src/push/keystore.js';
import { Notifications, keyFor, type Alert, type Notifier } from '../src/state/notifications.js';
import { fakeBackend } from './fake-transport.js';

/*
 * A push that names no chat in the browser and the page (docs/push.md "A
 * push that names no chat"): the worker must show a notice for it, so it
 * shows it silent; the page withdraws the account's senderless notice once
 * the account connects and on any read, as the session then alerts for what
 * deserves it. A call's end replaces the call's notice, never a chat's.
 */

describe("a senderless push's notice", () => {
    it('is silent and does not renotify; one naming its sender still rings', () => {
        const bare = notice({ kind: 'message' }, { acc: 'ann@another.im' }, null);
        expect(bare.options.body).toBe('New message (ann@another.im)');
        expect([bare.options.silent, bare.options.renotify]).toEqual([true, false]);
        const named = notice({ kind: 'message' }, { acc: 'ann@another.im' }, { sender: 'bob@example.org', count: 1, kind: 'message' });
        expect([named.options.silent, named.options.renotify]).toEqual([false, true]);
    });

    it("keeps its tag the account's, acc\\u001f*", () => {
        expect(notice({ kind: 'message' }, { acc: 'ann@another.im' }, null).options.tag).toBe(noticeKey('ann@another.im', '*'));
    });
});

describe("a call's notices on the web", () => {
    it("never share a chat's message notice tag; the call's end replaces the call's", () => {
        const acc = { acc: 'ann@another.im' };
        const message = notice({ kind: 'message' }, acc, { sender: 'mira@example.org', count: 2, kind: 'message' });
        const call = notice({ kind: 'call' }, acc, { sender: 'mira@example.org', count: 1, kind: 'call' });
        const ended = notice({ kind: 'callend' }, acc, { sender: 'mira@example.org', count: 1, kind: 'callend', reason: 'retracted' });
        expect(call.options.tag).not.toBe(message.options.tag);
        expect(ended.options.tag).toBe(call.options.tag);
    });
});

class Recording implements Notifier {
    shown: Array<[string, Alert]> = [];
    withdrawn: string[] = [];
    senderless: string[] = [];
    withdrawSenderless(acc: string) {
        this.senderless.push(acc);
    }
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

describe("the page and the account's senderless notice", () => {
    it('withdraws it when the account connects', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const n = new Recording();
        new Notifications(store, n, () => false);
        void store.begin();
        transport.event('conn', 'State', { acc: 'ann@another.im', state: 'connected' });
        await vi.waitFor(() => expect(n.senderless).toEqual(['ann@another.im']));
    });

    it('withdraws it on any read of the account, beside the chat read', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const n = new Recording();
        new Notifications(store, n, () => false);
        transport.event('message', 'OwnRead', { acc: 'ann@another.im', jid: 'bob@example.org' });
        expect(n.withdrawn).toEqual([keyFor('ann@another.im', 'bob@example.org')]);
        expect(n.senderless).toEqual(['ann@another.im']);
    });
});

describe("the service worker's word of a push in the page", () => {
    it("has the backend look at its session, at most once a minute", async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            const { transport, backend } = await fakeBackend();
            const store = new Store(backend);
            let heard: (() => void) | undefined;
            const records = new Map<string, PushRecord>();
            const env: PushEnv = {
                supported: () => true,
                permission: () => 'granted',
                requestPermission: async () => 'granted',
                registration: async () => null,
                x25519: async () => false,
                keystore: { get: async (a) => records.get(a), put: async (r) => (records.set(r.acc, r), r.acc), remove: async () => {}, all: async () => [...records.values()] },
                enabled: { get: () => true, set: () => {} },
                onPush: (cb) => {
                    heard = cb;
                },
            };
            new Push(store, env);
            heard!();
            heard!();
            expect(transport.calls('conn', 'network_changed')).toHaveLength(1);
            vi.setSystemTime(Date.now() + 61_000);
            heard!();
            expect(transport.calls('conn', 'network_changed')).toHaveLength(2);
        } finally {
            vi.useRealTimers();
        }
    });
});

describe("the notifiers' senderless withdraw", () => {
    it("the browser's closes the worker's acc\u001f* and acc\u001f notices", async () => {
        const { WebNotifier } = await import('../src/state/notifications.js');
        const web = new WebNotifier(() => undefined);
        const closed: string[] = [];
        const withdraw = vi.spyOn(web, 'withdraw').mockImplementation((k) => void closed.push(k));
        web.withdrawSenderless('ann@another.im');
        expect(closed).toEqual([noticeKey('ann@another.im', '*'), noticeKey('ann@another.im', '')]);
        withdraw.mockRestore();
    });
});
