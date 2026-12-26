import { afterEach, describe, expect, it, vi } from 'vitest';
import { androidEnv, encodeNode } from '../src/state/push.js';
import { AndroidNotifier } from '../src/state/notifications.js';
import type { AndroidShell } from '../src/state/android-shell.js';
import { androidCallbacks } from '../src/state/android-shell.js';
import { fakeAndroidShell } from './android-shell-fake.js';

/*
 * The Android app's push environment and notifier: the page over the shell's
 * bridge (MainActivity.kt's ShellBridge), with the shell's answers arriving
 * through the window callbacks the way Kotlin's evaluateJavascript sends them.
 */
function fakeShell(status: Record<string, unknown> = { available: true }) {
    const calls: Array<Array<string | number | boolean>> = [];
    let allowed = false;
    const shell: AndroidShell = fakeAndroidShell({
        setSystemBars: (a, b) => void calls.push(['setSystemBars', a, b]),
        notificationsAllowed: () => allowed,
        requestNotifications: () => void calls.push(['requestNotifications']),
        notify: (...a) => void calls.push(['notify', ...a]),
        withdraw: (k) => void calls.push(['withdraw', k]),
        takeActivation: () => '',
        pushStatus: () => JSON.stringify(status),
        pushRegister: (v) => void calls.push(['pushRegister', v]),
        pushMap: (t, a) => void calls.push(['pushMap', t, a]),
        pushUnregister: () => void calls.push(['pushUnregister']),
    });
    return { shell, calls, allow: (on: boolean) => (allowed = on) };
}

afterEach(() => {
    vi.useRealTimers();
    delete androidCallbacks().__anotherPushEndpoint;
    delete androidCallbacks().__anotherPushChanged;
    delete androidCallbacks().__anotherNotificationPermission;
    delete androidCallbacks().__anotherActivate;
});

describe('the Android push environment', () => {
    it('is supported when a distributor is installed, and not otherwise', () => {
        expect(androidEnv(fakeShell({ available: true }).shell).supported()).toBe(true);
        expect(androidEnv(fakeShell({ available: false }).shell).supported()).toBe(false);
        expect(androidEnv(fakeShell({}).shell).supported()).toBe(false);
    });

    it("withdraws a chat's notice on a read push, so its registrations ask for them", () => {
        expect(androidEnv(fakeShell({ available: true }).shell).shell?.reads).toBe(true);
    });

    it('asks the shell for the notification permission and hears the answer', async () => {
        const { shell, calls, allow } = fakeShell();
        const env = androidEnv(shell);
        expect(env.permission()).toBe('default');
        const asked = env.requestPermission();
        expect(calls).toEqual([['requestNotifications']]);
        androidCallbacks().__anotherNotificationPermission!(true);
        await expect(asked).resolves.toBe('granted');
        allow(true);
        expect(env.permission()).toBe('granted');
        // Granted already: nothing to ask.
        await expect(env.requestPermission()).resolves.toBe('granted');
        expect(calls).toHaveLength(1);
    });

    it('registers through the shell and resolves with the endpoint the connector sends', async () => {
        const { shell, calls } = fakeShell();
        const env = androidEnv(shell);
        const sub = env.shell!.subscribe('BVapid');
        expect(calls).toEqual([['pushRegister', 'BVapid']]);
        // A status without the keys yet is not an answer.
        androidCallbacks().__anotherPushEndpoint!({ endpoint: 'https://push.example/x' });
        androidCallbacks().__anotherPushEndpoint!({ endpoint: 'https://push.example/x', p256dh: 'P', auth: 'A', envelope_key: 'E' });
        await expect(sub).resolves.toEqual({ endpoint: 'https://push.example/x', p256dh: 'P', auth: 'A', envelope_key: 'E' });
        expect(androidCallbacks().__anotherPushEndpoint).toBeUndefined();
        await env.shell!.map('tag1', 'ann@example.org');
        await env.shell!.unsubscribe();
        expect(calls.slice(1)).toEqual([
            ['pushMap', 'tag1', 'ann@example.org'],
            ['pushUnregister'],
        ]);
    });

    it('over FCM, is supported, says so, and resolves with the token', async () => {
        const status: Record<string, unknown> = { available: true, via: 'fcm' };
        const { shell, calls } = fakeShell(status);
        const env = androidEnv(shell);
        expect(env.supported()).toBe(true);
        expect(env.shell!.via!()).toBe('fcm');
        const sub = env.shell!.subscribe('');
        expect(calls).toEqual([['pushRegister', '']]);
        // No token yet is not an answer; an endpoint does not stand in for one.
        androidCallbacks().__anotherPushEndpoint!({ endpoint: '', via: 'fcm', envelope_key: 'E' });
        androidCallbacks().__anotherPushEndpoint!({ endpoint: '', via: 'fcm', token: 'T1', envelope_key: 'E' });
        await expect(sub).resolves.toEqual({ endpoint: '', p256dh: '', auth: '', envelope_key: 'E', token: 'T1' });
        // A distributor installed since: UnifiedPush from the next registration on.
        status.via = 'unifiedpush';
        expect(env.shell!.via!()).toBe('unifiedpush');
        expect(androidEnv(fakeShell({ available: true }).shell).shell!.via!()).toBe('');
    });

    it("hands each registration to the shell, and an older shell without pushRegistered is left alone", () => {
        const got: string[] = [];
        const { shell } = fakeShell();
        const r = { acc: 'ann@x', service: 'push.x', node: 'N', options: { pushModule: 'webpush' }, muteLists: false, tag: 'T', via: 'unifiedpush' };
        androidEnv({ ...shell, pushRegistered: (j: string) => void got.push(j) }).shell!.registered!(r);
        expect(got.map((j) => JSON.parse(j) as unknown)).toEqual([r]);
        expect(() => androidEnv(shell).shell!.registered!(r)).not.toThrow();
        // The shell encodes a new node as this does (PushTargetsTest pins the same text).
        expect(encodeNode('https://up.example/new', 'BP', 'AU', 'TAG')).toBe('eyJlIjoiaHR0cHM6Ly91cC5leGFtcGxlL25ldyIsImsiOiJCUCIsImEiOiJBVSIsInQiOiJUQUcifQ');
    });

    it('tells the shell of a withdrawn registration; an older shell is left alone', () => {
        const gone: string[] = [];
        const { shell } = fakeShell();
        androidEnv({ ...shell, pushWithdrawn: (acc: string) => void gone.push(acc) }).shell!.withdrawn!('ann@x');
        expect(gone).toEqual(['ann@x']);
        expect(() => androidEnv(shell).shell!.withdrawn!('ann@x')).not.toThrow();
    });

    it('hears a new FCM token as the subscription changing', () => {
        const env = androidEnv(fakeShell().shell);
        const cb = vi.fn();
        env.onSubscriptionChange!(cb);
        androidCallbacks().__anotherPushChanged!();
        expect(cb).toHaveBeenCalledOnce();
    });

    it('registers a key once for every account connecting at the same time, and none waits out the timeout', async () => {
        // Each account's `connected` registers; the shell answers through one
        // callback, which a second subscribe used to take from the first.
        const { shell, calls } = fakeShell();
        const env = androidEnv(shell);
        vi.useFakeTimers();
        const a = env.shell!.subscribe('BVapid');
        const b = env.shell!.subscribe('BVapid');
        const other = env.shell!.subscribe('BOther');
        expect(calls).toEqual([
            ['pushRegister', 'BVapid'],
            ['pushRegister', 'BOther'],
        ]);
        const full = { endpoint: 'https://push.example/x', p256dh: 'P', auth: 'A', envelope_key: 'E' };
        androidCallbacks().__anotherPushEndpoint!(full);
        await expect(a).resolves.toEqual(full);
        await expect(b).resolves.toEqual(full);
        await expect(other).resolves.toEqual(full);
        expect(androidCallbacks().__anotherPushEndpoint).toBeUndefined();
        // Settled: the next connect asks again (the shell answers it from what it kept).
        const again = env.shell!.subscribe('BVapid');
        expect(calls).toHaveLength(3);
        androidCallbacks().__anotherPushEndpoint!(full);
        await expect(again).resolves.toEqual(full);
    });

    it('rejects on the connector\'s failure, and after 30 s of silence', async () => {
        const { shell } = fakeShell();
        const env = androidEnv(shell);
        const failed = env.shell!.subscribe('BVapid');
        androidCallbacks().__anotherPushEndpoint!({ endpoint: '', error: 'NETWORK' });
        await expect(failed).rejects.toThrow('NETWORK');

        vi.useFakeTimers();
        const silent = env.shell!.subscribe('BVapid');
        vi.advanceTimersByTime(30_001);
        await expect(silent).rejects.toThrow('no endpoint');
    });
});

describe("the Android push environment, the reader's off (the owner, 2026-12-07)", () => {
    afterEach(() => globalThis.localStorage?.removeItem('anotherim.push'));

    it('reads the off the shell keeps, and tells the shell each change, so it registers nothing by itself', () => {
        const told: boolean[] = [];
        let off = true;
        const shell = fakeAndroidShell({ pushStatus: () => '{"available":true}', pushOff: () => off, pushSetOff: (o: boolean) => void (told.push(o), (off = o)) });
        const env = androidEnv(shell);
        expect(env.enabled.get()).toBe(false);
        env.enabled.set(true);
        expect(told).toEqual([false]);
        expect(env.enabled.get()).toBe(true);
        env.enabled.set(false);
        expect(told).toEqual([false, true]);
        // An older shell without the call: the page's word alone, as before.
        expect(androidEnv(fakeAndroidShell({ pushStatus: () => '{"available":true}' })).enabled.get()).not.toBe(false);
    });

    it("hands an off this page kept alone (an older version's) to the shell", () => {
        if (!globalThis.localStorage) return;
        globalThis.localStorage.setItem('anotherim.push', '0');
        const told: boolean[] = [];
        const env = androidEnv(fakeAndroidShell({ pushStatus: () => '{"available":true}', pushOff: () => false, pushSetOff: (o: boolean) => void told.push(o) }));
        expect(env.enabled.get()).toBe(false);
        expect(told).toEqual([true]);
    });
});

describe('the Android push environment, an endpoint the page missed', () => {
    it('takes on timeout an endpoint the shell kept since this register, never an older one', async () => {
        vi.useFakeTimers();
        const status: Record<string, unknown> = { available: true, via: 'unifiedpush', distributor_label: 'ntfy' };
        const { shell } = fakeShell(status);
        const env = androidEnv(shell);
        expect(env.shell!.distributor!()).toBe('ntfy');
        // An endpoint from before this register: the distributor said nothing new.
        Object.assign(status, { endpoint: 'https://ntfy.sh/upOld', p256dh: 'P', auth: 'A', envelope_key: 'E', endpoint_at: Date.now() - 60_000 });
        const stale = env.shell!.subscribe('BVapid');
        vi.advanceTimersByTime(30_001);
        await expect(stale).rejects.toThrow('the UnifiedPush distributor gave no endpoint');
        // One that came while no activity was there to call the page.
        const missed = env.shell!.subscribe('BVapid');
        vi.advanceTimersByTime(2_000);
        Object.assign(status, { endpoint: 'https://ntfy.sh/upNew', endpoint_at: Date.now() });
        vi.advanceTimersByTime(28_001);
        await expect(missed).resolves.toEqual({ endpoint: 'https://ntfy.sh/upNew', p256dh: 'P', auth: 'A', envelope_key: 'E' });
    });

    it('rejects at once on the distributor being temporarily unavailable', async () => {
        const { shell } = fakeShell();
        const env = androidEnv(shell);
        const p = env.shell!.subscribe('BVapid');
        androidCallbacks().__anotherPushEndpoint!({ endpoint: '', error: 'TEMP_UNAVAILABLE' });
        await expect(p).rejects.toThrow('TEMP_UNAVAILABLE');
    });
});

describe('the Android notifier', () => {
    it('shows and withdraws through the shell and is ready by the permission', () => {
        const { shell, calls, allow } = fakeShell();
        const n = new AndroidNotifier(shell, () => {});
        expect(n.ready()).toBe(false);
        allow(true);
        expect(n.ready()).toBe(true);
        n.show('a\u001fb', { acc: 'a', jid: 'b', title: 'B', body: 'hi', unread: 1, mention: false });
        n.withdraw('a\u001fb');
        expect(calls).toEqual([['notify', 'a\u001fb', 'B', 'hi', 'a', 'b', 1, '', false, false, '', '', '', 0], ['withdraw', 'a\u001fb']]);
    });

    it("hands a room's message to the shell as the words and the sender apart, its unread count, and quiet when asked", () => {
        const { shell, calls } = fakeShell();
        const n = new AndroidNotifier(shell, () => {});
        expect(n.grouped).toBe(true);
        const room = { acc: 'a', jid: 'r@m?join', title: 'Team', body: 'mira: lunch?', sender: 'mira', text: 'lunch?', unread: 3, mention: false };
        n.show('a\u001fr@m?join', room);
        n.show('a\u001fr@m?join', { ...room, unread: Number.NaN }, true);
        expect(calls).toEqual([
            ['notify', 'a\u001fr@m?join', 'Team', 'lunch?', 'a', 'r@m?join', 3, 'mira', false, false, '', '', '', 0],
            ['notify', 'a\u001fr@m?join', 'Team', 'lunch?', 'a', 'r@m?join', 0, 'mira', true, false, '', '', '', 0],
        ]);
    });

    it('hands a message sent quietly to the shell for its "Quiet messages" channel', () => {
        const { shell, calls } = fakeShell();
        const n = new AndroidNotifier(shell, () => {});
        n.show('a\u001fb', { acc: 'a', jid: 'b', title: 'B', body: 'night', unread: 1, mention: false, silent: true });
        expect(calls).toEqual([['notify', 'a\u001fb', 'B', 'night', 'a', 'b', 1, '', false, true, '', '', '', 0]]);
    });

    it("hands the message's ids to the shell one a line, for a push of the same message to be matched against", () => {
        const { shell, calls } = fakeShell();
        const n = new AndroidNotifier(shell, () => {});
        n.show('a\u001fb', { acc: 'a', jid: 'b', title: 'B', body: 'hi', unread: 1, mention: false, ids: ['m1', 'A1'] });
        n.show('a\u001fb', { acc: 'a', jid: 'b', title: 'B', body: '1 new message', unread: 1, mention: false, sealed: true, ids: ['m2'] });
        expect(calls[0]).toEqual(['notify', 'a\u001fb', 'B', 'hi', 'a', 'b', 1, '', false, false, 'm1\nA1', '', '', 0]);
        expect(calls[1]?.at(-4)).toBe('m2');
    });

    // The owner, 2026-12-05: a push's message rang again when the app was
    // opened, its catch-up <Notify> naming no ids. The stamp goes over so
    // the shell knows the message a push told of (NoticeMarks.kt).
    it("hands the message's stamp in ms to the shell, 0 when not known", () => {
        const { shell, calls } = fakeShell();
        const n = new AndroidNotifier(shell, () => {});
        const a = { acc: 'a', jid: 'b', title: 'B', body: 'hi', unread: 1, mention: false };
        n.show('a\u001fb', { ...a, at: 1764900000123 });
        n.show('a\u001fb', a);
        n.show('a\u001fb', { ...a, at: Number.NaN });
        expect(calls.map((c) => c.at(-1))).toEqual([1764900000123, 0, 0]);
    });

    it("hands the message's id for Mark as read, and the chat's picture only as a data: URL", () => {
        const { shell, calls } = fakeShell();
        const n = new AndroidNotifier(shell, () => {});
        const a = { acc: 'a', jid: 'b', title: 'B', body: 'hi', unread: 1, mention: false };
        n.show('a\u001fb', { ...a, row: 'm1761900000123456', icon: 'data:image/png;base64,iVBORw==' });
        n.show('a\u001fb', { ...a, icon: './icons/icon-192.png' });
        expect(calls.map((c) => c.slice(-3, -1))).toEqual([
            ['m1761900000123456', 'data:image/png;base64,iVBORw=='],
            ['', ''],
        ]);
    });

    it('opens the chat a notice was tapped for: at start, and while running', async () => {
        const { shell } = fakeShell();
        shell.takeActivation = () => JSON.stringify({ acc: 'ann@example.org', jid: 'pavel@example.org' });
        const opened: string[][] = [];
        new AndroidNotifier(shell, (acc, jid) => void opened.push([acc, jid]));
        // The tap that started the app: once the notifier is made (boot.ts makes it inside the Notifications' making).
        expect(opened).toEqual([]);
        await Promise.resolve();
        expect(opened).toEqual([['ann@example.org', 'pavel@example.org']]);
        shell.takeActivation = () => '';
        androidCallbacks().__anotherActivate!('ann@example.org', 'mira@example.org');
        expect(opened).toHaveLength(2);
    });
});
