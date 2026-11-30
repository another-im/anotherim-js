// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { HistorySync, historyDeviceName, shortFingerprint } from '../src/state/history-sync.js';
import type { PresenceAnswer } from '../src/state/android-shell.js';
import type { Store } from '../src/state/store.js';
import '../src/views/history-ask.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';

/*
 * Encrypted history between the account's own devices (libtacky's
 * `history`): the switch, the account page's one line, the question on the
 * device that is asked, and the device's own unlock before Allow.
 */

const FP = 'ab12cd34'.repeat(8);
const status = (over: Record<string, unknown> = {}) => ({ mode: 'ask', unreadable: 0, verified: 1, online: 1, pulling: false, waiting: [], ...over });
const laptop = (over: Record<string, unknown> = {}) => ({
    device: 4242,
    label: 'Laptop',
    fingerprint: FP,
    allowed: 'ask',
    asked: false,
    jid: `${ACCOUNT}/laptop`,
    waiting: false,
    pull: 'done',
    kept: 0,
    ...over,
});

async function world(check: (title: string, subtitle: string) => Promise<PresenceAnswer> = async () => 'yes') {
    const { transport, backend } = await fakeBackend();
    let made: HistorySync | undefined;
    const checks: string[][] = [];
    const store = {
        backend,
        feature: (_key: string, make: (s: Store) => HistorySync) => (made ??= make(store as unknown as Store)),
    } as unknown as Store;
    const sync = store.feature('history-sync', (s) => new HistorySync(s, (title, subtitle) => (checks.push([title, subtitle]), check(title, subtitle))));
    let told = 0;
    sync.subscribe(() => told++);
    return { transport, store, sync, checks, told: () => told };
}

/** Answer the status and devices reads out now. */
async function answer(transport: FakeTransport, st: Record<string, unknown>, devices: unknown[] = [laptop()]) {
    transport.answer('history', 'status', st as never);
    transport.answer('history', 'devices', devices as never);
    await flush();
}

afterEach(() => {
    document.body.replaceChildren();
});

describe('HistorySync, the switch', () => {
    it('reads history_sync, falls back to history_relay while it is unset, and is off at "0"', async () => {
        const { transport, sync } = await world();
        expect(sync.on(ACCOUNT)).toBeNull();
        expect(sync.on(ACCOUNT)).toBeNull();
        expect(transport.calls('setting', 'get').map((c) => c[0])).toEqual([{ acc: ACCOUNT, key: 'history_sync' }]);
        transport.answer('setting', 'get', '');
        await flush();
        expect(transport.calls('setting', 'get').at(-1)![0]).toEqual({ acc: ACCOUNT, key: 'history_relay' });
        transport.answer('setting', 'get', '0');
        await flush();
        expect(sync.on(ACCOUNT)).toBe(false);

        const other = 'second@example.org';
        sync.on(other);
        transport.answer('setting', 'get', '1');
        await flush();
        expect(sync.on(other)).toBe(true);
        // history_sync said it: the old key is not read.
        expect(transport.calls('setting', 'get').filter((c) => c[0].acc === other)).toHaveLength(1);
    });

    it('is on when neither is set, and asks again after a failed read', async () => {
        const { transport, sync } = await world();
        sync.on(ACCOUNT);
        transport.fail('setting', 'get', 'offline');
        await flush();
        expect(sync.on(ACCOUNT)).toBeNull();
        transport.answer('setting', 'get', '');
        await flush();
        transport.answer('setting', 'get', '');
        await flush();
        expect(sync.on(ACCOUNT)).toBe(true);
    });

    it('writes history_sync, never history_relay, and asks at once when turned on', async () => {
        const { transport, sync } = await world();
        sync.set(ACCOUNT, false);
        expect(sync.on(ACCOUNT)).toBe(false);
        expect(transport.calls('setting', 'set').at(-1)![0]).toEqual({ acc: ACCOUNT, key: 'history_sync', value: '0' });
        expect(transport.calls('history', 'ask')).toHaveLength(0);
        sync.set(ACCOUNT, true);
        expect(transport.calls('setting', 'set').at(-1)![0]).toEqual({ acc: ACCOUNT, key: 'history_sync', value: '1' });
        expect(transport.calls('history', 'ask')[0]![0]).toEqual({ acc: ACCOUNT });
        expect(transport.calls('setting', 'set').some((c) => c[0].key === 'history_relay')).toBe(false);
        expect(transport.calls('setting', 'get')).toHaveLength(0);
    });
});

describe('HistorySync, the line', () => {
    it('says nothing while off or unread', async () => {
        const { transport, sync } = await world();
        sync.set(ACCOUNT, false);
        expect(sync.line(ACCOUNT)).toBeNull();
        expect(transport.calls('history', 'status')).toHaveLength(0);
        sync.set(ACCOUNT, true);
        expect(sync.line(ACCOUNT)).toBeNull();
        await answer(transport, status({ mode: 'off' }));
        expect(sync.line(ACCOUNT)).toBeNull();
    });

    it('asks for a verification while no other device is verified, and only when there is one to verify', async () => {
        const { transport, sync } = await world();
        sync.set(ACCOUNT, true);
        sync.line(ACCOUNT);
        await answer(transport, status({ verified: 0, online: 0, unreadable: 0 }), []);
        expect(sync.line(ACCOUNT)).toBeNull();
        sync.refresh(ACCOUNT);
        await answer(transport, status({ verified: 0, online: 1 }), []);
        expect(sync.line(ACCOUNT)).toEqual({ kind: 'verify' });
        sync.refresh(ACCOUNT);
        await answer(transport, status({ verified: 0, online: 0, unreadable: 12 }), []);
        expect(sync.line(ACCOUNT)).toEqual({ kind: 'verify' });
    });

    it('names the device it waits for, counts the chats of a pull, and is up to date after', async () => {
        const { transport, sync } = await world();
        sync.set(ACCOUNT, true);
        sync.line(ACCOUNT);
        await answer(transport, status({ waiting: [4242] }), [laptop({ waiting: true })]);
        expect(sync.line(ACCOUNT)).toEqual({ kind: 'waiting', device: 4242, label: 'Laptop' });

        // The other device said yes: its pull begins.
        transport.event('history', 'Received', { acc: ACCOUNT, count: 3, chats: [], device: 4242 });
        await answer(transport, status({ pulling: true }));
        expect(sync.line(ACCOUNT)).toEqual({ kind: 'fetching', done: 0, total: 0 });
        transport.event('history', 'Progress', { acc: ACCOUNT, device: 4242, done: 2, total: 5, kept: 80 });
        expect(sync.line(ACCOUNT)).toEqual({ kind: 'fetching', done: 2, total: 5 });
        // A Progress reads nothing again: one comes per chat.
        expect(transport.calls('history', 'status')).toHaveLength(2);

        transport.event('history', 'Pulled', { acc: ACCOUNT, device: 4242, kept: 200 });
        await answer(transport, status());
        expect(sync.line(ACCOUNT)).toEqual({ kind: 'current' });
    });

    it('reads again when a device of ours is verified, not for a contact’s', async () => {
        const { transport, sync } = await world();
        sync.status(ACCOUNT);
        await answer(transport, status({ verified: 0 }));
        transport.event('omemo', 'TrustChanged', { acc: ACCOUNT, jid: 'pavel@another.im', device: 7, state: 'verified' });
        expect(transport.calls('history', 'status')).toHaveLength(1);
        transport.event('omemo', 'TrustChanged', { acc: ACCOUNT, jid: ACCOUNT, device: 4242, state: 'verified' });
        expect(transport.calls('history', 'status')).toHaveLength(2);
        transport.event('omemo', 'LinkVerified', { acc: ACCOUNT, device: 4242, role: 'shown' });
        expect(transport.calls('history', 'status')).toHaveLength(3);
    });

    it('words a device and its key short', () => {
        expect(historyDeviceName('Laptop', 4242)).toBe('Laptop');
        expect(historyDeviceName('', 4242)).toBe('Device 4242');
        expect(shortFingerprint('ab12 cd34 ef56')).toBe('ab12cd34');
    });
});

describe('HistorySync, the question', () => {
    it('queues one question per device, and Allow unlocks the device before history allow', async () => {
        let answerCheck: (a: PresenceAnswer) => void = () => undefined;
        const { transport, sync, checks } = await world(() => new Promise((r) => (answerCheck = r)));
        transport.event('history', 'Asked', { acc: ACCOUNT, device: 4242, label: 'Laptop', fingerprint: FP });
        transport.event('history', 'Asked', { acc: ACCOUNT, device: 4242, label: 'Laptop', fingerprint: FP });
        transport.event('history', 'Asked', { acc: ACCOUNT, device: 77, label: '', fingerprint: FP });
        expect(sync.pending).toEqual({ acc: ACCOUNT, device: 4242, label: 'Laptop', fingerprint: FP });
        expect(sync.waiting).toBe(2);

        const allowed = sync.allow();
        expect(sync.checking).toBe(true);
        expect(checks).toEqual([['Allow this device to fetch encrypted history?', 'Laptop']]);
        // Nothing is allowed while the unlock's prompt is up; a second tap asks nothing more.
        void sync.allow();
        expect(checks).toHaveLength(1);
        expect(transport.calls('history', 'allow')).toHaveLength(0);
        answerCheck('yes');
        await allowed;
        expect(transport.calls('history', 'allow')[0]![0]).toEqual({ acc: ACCOUNT, device: 4242 });
        expect(sync.pending?.device).toBe(77);
    });

    it('keeps the question when the unlock was backed out of, and says so when it could not ask', async () => {
        let next: PresenceAnswer = 'no';
        const { transport, sync } = await world(async () => next);
        transport.event('history', 'Asked', { acc: ACCOUNT, device: 4242, label: 'Laptop', fingerprint: FP });
        await sync.allow();
        expect(sync.pending?.device).toBe(4242);
        expect(sync.notice).toBe('');
        next = 'error';
        await sync.allow();
        expect(sync.notice).toBe('Could not check that it is you. Try again.');
        expect(transport.calls('history', 'allow')).toHaveLength(0);
    });

    it("denies with Don't allow, and decides nothing when closed", async () => {
        const { transport, sync, checks } = await world();
        transport.event('history', 'Asked', { acc: ACCOUNT, device: 4242, label: 'Laptop', fingerprint: FP });
        transport.event('history', 'Asked', { acc: ACCOUNT, device: 77, label: '', fingerprint: FP });
        sync.deny();
        expect(transport.calls('history', 'deny')[0]![0]).toEqual({ acc: ACCOUNT, device: 4242 });
        expect(checks).toHaveLength(0);
        sync.later();
        expect(sync.pending).toBeNull();
        expect(transport.calls('history', 'deny')).toHaveLength(1);
        expect(transport.calls('history', 'allow')).toHaveLength(0);
    });

    it("changes a device's answer from its row: yes behind the unlock, no at once", async () => {
        let next: PresenceAnswer = 'no';
        const { transport, sync, checks } = await world(async () => next);
        sync.devices(ACCOUNT);
        await answer(transport, status(), [laptop()]);
        expect(await sync.setAllowed(ACCOUNT, 4242, true)).toBe(false);
        expect(checks).toEqual([['Allow this device to fetch encrypted history?', 'Laptop']]);
        expect(transport.calls('history', 'allow')).toHaveLength(0);
        next = 'yes';
        const allowed = sync.setAllowed(ACCOUNT, 4242, true);
        await flush();
        expect(transport.calls('history', 'allow')).toHaveLength(1);
        transport.answer('history', 'allow', '');
        expect(await allowed).toBe(true);
        const asked = checks.length;
        const denied = sync.setAllowed(ACCOUNT, 4242, false);
        transport.answer('history', 'deny', '');
        expect(await denied).toBe(true);
        expect(checks).toHaveLength(asked);
        expect(transport.calls('history', 'deny')[0]![0]).toEqual({ acc: ACCOUNT, device: 4242 });
    });

    it('a question answered from the row leaves the queue', async () => {
        const { transport, sync } = await world();
        sync.devices(ACCOUNT);
        await answer(transport, status(), [laptop({ asked: true })]);
        transport.event('history', 'Asked', { acc: ACCOUNT, device: 4242, label: 'Laptop', fingerprint: FP });
        const done = sync.setAllowed(ACCOUNT, 4242, false);
        transport.answer('history', 'deny', '');
        await done;
        expect(sync.pending).toBeNull();
    });
});

describe('HistorySync, a chat with unreadable messages', () => {
    it('asks for the chat once a minute at most, and not while off', async () => {
        const { transport, sync } = await world();
        sync.askChat(ACCOUNT, 'pavel@another.im', 1000);
        sync.askChat(ACCOUNT, 'pavel@another.im', 2000);
        expect(transport.calls('history', 'ask').map((c) => c[0])).toEqual([{ acc: ACCOUNT, jid: 'pavel@another.im' }]);
        sync.askChat(ACCOUNT, 'tea@rooms.example.net', 2000);
        sync.askChat(ACCOUNT, 'pavel@another.im', 62_000);
        expect(transport.calls('history', 'ask')).toHaveLength(3);
        sync.set(ACCOUNT, false);
        sync.askChat(ACCOUNT, 'reed@example.net', 70_000);
        expect(transport.calls('history', 'ask')).toHaveLength(3);
    });
});

describe('the question’s sheet', () => {
    it('names the device with its short key; Allow and Don’t allow answer it', async () => {
        const { transport, store, sync } = await world();
        const el = document.createElement('aim-history-ask');
        el.store = store;
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('aim-sheet')).toBeNull();

        transport.event('history', 'Asked', { acc: ACCOUNT, device: 4242, label: 'Laptop', fingerprint: FP });
        transport.event('history', 'Asked', { acc: ACCOUNT, device: 77, label: '', fingerprint: '' });
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Allow this device to fetch encrypted history?');
        expect(root.querySelector('.name')!.textContent!.trim()).toBe('Laptop');
        expect(root.querySelector('.fp')!.textContent!.trim()).toBe('ab12cd34');
        expect(root.querySelector('.more')!.textContent!.trim()).toBe('1 more device waiting');

        root.querySelector<HTMLButtonElement>('.deny')!.click();
        await el.updateComplete;
        expect(transport.calls('history', 'deny')[0]![0]).toEqual({ acc: ACCOUNT, device: 4242 });
        expect(root.querySelector('.name')!.textContent!.trim()).toBe('Device 77');
        expect(root.querySelector('.fp')).toBeNull();

        root.querySelector<HTMLButtonElement>('.allow')!.click();
        await flush();
        await el.updateComplete;
        expect(transport.calls('history', 'allow')[0]![0]).toEqual({ acc: ACCOUNT, device: 77 });
        expect(sync.pending).toBeNull();
        expect(root.querySelector('aim-sheet')).toBeNull();
    });

    it('names the account whose history it is when there is more than one (FR13 A4)', async () => {
        const { transport, store } = await world();
        const stub = store as unknown as { state: { accounts: string[] }; feature: (k: string, m: unknown) => unknown };
        const feature = stub.feature;
        stub.feature = (k, m) => (k === 'history-sync' ? feature(k, m) : { own: () => (k === 'chat-style' ? { label: 'Work' } : null) });
        stub.state = { accounts: [ACCOUNT] };
        const el = document.createElement('aim-history-ask');
        el.store = store;
        document.body.appendChild(el);
        transport.event('history', 'Asked', { acc: ACCOUNT, device: 4242, label: 'Laptop', fingerprint: FP });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.account')).toBeNull();
        stub.state = { accounts: [ACCOUNT, 'bob@example.org'] };
        el.requestUpdate();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.account')!.textContent!.trim()).toBe(`Account: Work · ${ACCOUNT}`);
    });
});
