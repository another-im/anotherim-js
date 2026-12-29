import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import { Store } from '../src/state/store.js';
import { FakeTransport } from './fake-transport.js';
import { androidCallbacks, callShell, type AndroidCallShell } from '../src/state/android-shell.js';
import { fakeAndroidShell } from './android-shell-fake.js';
import { installNativeCalls, nativeCalls, NativeCalls } from '../src/state/native-calls.js';

/*
 * The page's end of the Android app's native call surface
 * (`state/native-calls.ts`): what crosses the bridge to Kotlin, what the
 * shell's window callbacks do to the page, and that without a shell -- a
 * browser, the desktop -- nothing happens at all.
 */
const ACC = 'ann@example.org';
const PAVEL = 'pavel@example.org';

function fakeShell(over: Partial<AndroidCallShell> = {}) {
    const calls: string[][] = [];
    let route = 'earpiece';
    const shell = fakeAndroidShell({
        callAccepted: (sid) => void calls.push(['callAccepted', sid]),
        callSpeaker: (on) => {
            calls.push(['callSpeaker', String(on)]);
            route = on ? 'speaker' : 'earpiece';
            return route;
        },
        callAudioRoute: () => route,
        takeCallOpen: () => '',
        requestCallPermissions: (video) => void calls.push(['requestCallPermissions', String(video)]),
        callsFullScreenAllowed: () => true,
        requestFullScreenCalls: () => {
            calls.push(['requestFullScreenCalls']);
            return true;
        },
        ...over,
    });
    return { shell, calls };
}

/** Answers what `Store.begin` asks, as a shell with one account and the native media engine. */
class BootTransport extends FakeTransport {
    override send(frame: OutboundFrame) {
        super.send(frame);
        const [module, method, , token] = frame as [string, string, Record<string, JsonValue>, number | undefined];
        if (token === undefined) return;
        const answers: Record<string, JsonValue> = {
            'storage.status': 'plaintext',
            'audio.engine': 'native',
            'account.list': [ACC],
        };
        const key = `${module}.${method}`;
        const value = key in answers ? answers[key]! : key.endsWith('.list') || key.endsWith('.get') ? [] : '';
        queueMicrotask(() => this.deliver(['result', token, value]));
    }
}

async function booted(shell: AndroidCallShell | null) {
    const transport = new BootTransport();
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const native = installNativeCalls(store, shell);
    return { transport, store, native };
}

const sheets = (store: Store) => store.ui.state.sheets.map((s) => `${s.kind}:${String(s.props.sid ?? '')}`);

afterEach(() => {
    const cb = androidCallbacks();
    delete cb.__anotherCallOpen;
    delete cb.__anotherCallAudioRoute;
    delete cb.__anotherCallPermission;
});

describe('without the Android app', () => {
    it('is a null object: nothing available, every call a no-op, no callbacks in the window', async () => {
        const { store, native } = await booted(null);
        expect(native.available).toBe(false);
        expect(native.route).toBe('');
        expect(native.fullScreenAllowed()).toBeNull();
        expect(native.requestFullScreen()).toBe(false);
        native.setSpeaker(true);
        await expect(native.requestPermissions(true)).resolves.toBe(false);
        expect(androidCallbacks().__anotherCallOpen).toBeUndefined();
        expect(androidCallbacks().__anotherCallAudioRoute).toBeUndefined();
        expect(nativeCalls(store)).toBe(native);
    });

    it('is the Android shell itself, and nothing without one', () => {
        expect(callShell(null)).toBeNull();
        const { shell } = fakeShell();
        expect(callShell(shell)).toBe(shell);
    });
});

describe('with the Android app', () => {
    it("opens a call answered on the notification of an account that is not in front, after a fresh start", async () => {
        // The push's job heard its <Incoming>; this page only has `calls list` to learn it from.
        const WORK = 'ann@work.example';
        class TwoAccounts extends BootTransport {
            override send(frame: OutboundFrame) {
                const [module, method, args, token] = frame as [string, string, Record<string, JsonValue>, number | undefined];
                const answer = (value: JsonValue) => {
                    FakeTransport.prototype.send.call(this, frame);
                    queueMicrotask(() => this.deliver(['result', token!, value]));
                };
                if (`${module}.${method}` === 'account.list') return answer([ACC, WORK]);
                if (`${module}.${method}` === 'calls.list') {
                    return answer(args.acc === WORK ? [{ sid: 'w1', peer: PAVEL, direction: 'incoming', state: 'active' }] : []);
                }
                super.send(frame);
            }
        }
        const { shell } = fakeShell({ takeCallOpenFull: () => JSON.stringify({ sid: 'w1', acc: WORK, answered: true }) });
        const backend = new Backend(new TwoAccounts(), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        installNativeCalls(store, shell);
        await vi.waitFor(() => expect(sheets(store)).toEqual(['call:w1']));
        expect(store.state.activeAccount).toBe(ACC);
        expect(store.state.calls.w1).toMatchObject({ acc: WORK, state: 'active' });
    });

    it('reads the calls once where the session is heard up before the accounts are listed (a page reloaded)', async () => {
        class Running extends BootTransport {
            override send(frame: OutboundFrame) {
                if (`${frame[0]}.${frame[1]}` === 'account.list') this.event('conn', 'State', { acc: ACC, state: 'connected' });
                super.send(frame);
            }
        }
        const transport = new Running();
        const backend = new Backend(transport, { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        await vi.waitFor(() => expect(transport.calls('calls', 'list').length).toBeGreaterThan(0));
        expect(transport.calls('calls', 'list').map(([a]) => a)).toEqual([{ acc: ACC }]);
    });

    it('tells the shell when this page answers a call itself, and not when the backend connects one', async () => {
        const { shell, calls } = fakeShell();
        const { transport, store } = await booted(shell);
        transport.event('calls', 'Incoming', { acc: ACC, sid: 's1', from: PAVEL, video: false });
        await Promise.resolve();
        // The microphone is asked for while the call still rings.
        expect(calls).toEqual([['requestCallPermissions', 'false']]);
        calls.length = 0;
        store.callAction('s1', 'accept');
        expect(calls).toEqual([['callAccepted', 's1']]);
        calls.length = 0;
        // A call the shell answered goes ringing -> active without this page.
        transport.event('calls', 'Incoming', { acc: ACC, sid: 's2', from: 'mira@example.org', video: true });
        transport.event('calls', 'Active', { acc: ACC, sid: 's2' });
        await Promise.resolve();
        expect(calls).toEqual([['requestCallPermissions', 'true']]);
    });

    it('asks for the microphone for an outgoing call too, and hears the answer', async () => {
        const { shell, calls } = fakeShell();
        const { transport, native } = await booted(shell);
        transport.event('calls', 'Outgoing', { acc: ACC, sid: 'o1', to: PAVEL });
        await Promise.resolve();
        expect(calls).toEqual([['requestCallPermissions', 'false']]);
        const asked = native.requestPermissions(true);
        androidCallbacks().__anotherCallPermission!(true);
        await expect(asked).resolves.toBe(true);
        // A second ask before the first was answered settles the first as refused.
        const a = native.requestPermissions(false);
        const b = native.requestPermissions(false);
        await expect(a).resolves.toBe(false);
        androidCallbacks().__anotherCallPermission!(false);
        await expect(b).resolves.toBe(false);
    });

    it('opens the call the shell answered: at once when the store has it, else when it arrives', async () => {
        const { shell } = fakeShell();
        const { transport, store } = await booted(shell);
        transport.event('calls', 'Incoming', { acc: ACC, sid: 's1', from: PAVEL, video: false });
        androidCallbacks().__anotherCallOpen!('s1');
        expect(sheets(store)).toEqual(['call:s1']);
        store.ui.close();
        // Answered from a push before the propose: the sid comes first, the call later.
        androidCallbacks().__anotherCallOpen!('s2');
        expect(sheets(store)).toEqual([]);
        transport.event('calls', 'Incoming', { acc: ACC, sid: 's2', from: 'mira@example.org', video: false });
        transport.event('calls', 'Active', { acc: ACC, sid: 's2' });
        expect(sheets(store)).toEqual(['call:s2']);
        // An empty sid is nothing to open.
        store.ui.close();
        androidCallbacks().__anotherCallOpen!('');
        expect(sheets(store)).toEqual([]);
    });

    it("W255: opens the shell's call by account and sid, when two accounts share the sid", async () => {
        const { shell } = fakeShell();
        const { transport, store } = await booted(shell);
        const BOB = 'bob@example.org';
        // Ann calls Bob, both of ours: one sid, two cards.
        transport.event('calls', 'Outgoing', { acc: ACC, sid: 's1', to: BOB });
        transport.event('calls', 'Incoming', { acc: BOB, sid: 's1', from: ACC, video: false });
        const bobs = Object.values(store.state.calls).find((c) => c.acc === BOB)!;
        expect(bobs.key).not.toBe('s1');
        androidCallbacks().__anotherCallOpen!('s1', BOB, false);
        expect(sheets(store)).toEqual([`call:${bobs.key}`]);
        // Nothing of Ann's was hung up for a plain open.
        expect(transport.calls('calls', 'hangup')).toEqual([]);
    });

    it('W255: an Answer the shell took during another call ends the page\'s other calls; a plain open does not', async () => {
        const { shell } = fakeShell();
        const { transport, store } = await booted(shell);
        transport.event('calls', 'Outgoing', { acc: ACC, sid: 'o1', to: PAVEL });
        transport.event('calls', 'Incoming', { acc: ACC, sid: 's2', from: 'mira@example.org', video: false });
        androidCallbacks().__anotherCallOpen!('s2', ACC, false);
        expect(transport.calls('calls', 'hangup')).toEqual([]);
        store.ui.close();
        androidCallbacks().__anotherCallOpen!('s2', ACC, true);
        await Promise.resolve();
        expect(transport.calls('calls', 'hangup').map(([a]) => a)).toEqual([{ acc: ACC, sid: 'o1', reason: 'success' }]);
        expect(sheets(store)).toEqual(['call:s2']);
    });

    it('issue #280: a call answered on the notification is being set up here too, not still asking to be answered', async () => {
        const { shell } = fakeShell();
        const { transport, store } = await booted(shell);
        // Only shown: it still rings.
        transport.event('calls', 'Incoming', { acc: ACC, sid: 's1', from: PAVEL, video: false });
        androidCallbacks().__anotherCallOpen!('s1', ACC, false);
        expect(store.state.calls.s1!.state).toBe('ringing');
        androidCallbacks().__anotherCallOpen!('s1', ACC, true);
        expect(store.state.calls.s1!.state).toBe('connecting');
        // Answered before the page heard of the call.
        androidCallbacks().__anotherCallOpen!('s2', ACC, true);
        transport.event('calls', 'Incoming', { acc: ACC, sid: 's2', from: 'mira@example.org', video: false });
        expect(store.state.calls.s2!.state).toBe('connecting');
        // The shell told the backend; a call already up stays up.
        expect(transport.calls('calls', 'accept')).toEqual([]);
        transport.event('calls', 'Active', { acc: ACC, sid: 's2' });
        androidCallbacks().__anotherCallOpen!('s2', ACC, true);
        expect(store.state.calls.s2!.state).toBe('active');
    });

    it("W255: tells a newer shell the account of the page's own Answer, and takes the whole hand-over at a fresh start", async () => {
        const BOB = 'bob@example.org';
        const { shell, calls } = fakeShell({
            callAcceptedOn: (acc, sid) => void calls.push(['callAcceptedOn', acc, sid]),
            takeCallOpenFull: () => JSON.stringify({ acc: BOB, sid: 's9', answered: false }),
            takeCallOpen: () => {
                throw new Error('not asked when takeCallOpenFull is there');
            },
        });
        const { transport, store } = await booted(shell);
        transport.event('calls', 'Incoming', { acc: ACC, sid: 's9', from: PAVEL, video: false });
        expect(sheets(store)).toEqual([]);
        transport.event('calls', 'Incoming', { acc: BOB, sid: 's9', from: PAVEL, video: false });
        const bobs = Object.values(store.state.calls).find((c) => c.acc === BOB)!;
        expect(sheets(store)).toEqual([`call:${bobs.key}`]);
        calls.length = 0;
        store.callAction('s9', 'accept');
        expect(calls).toContainEqual(['callAcceptedOn', ACC, 's9']);
    });

    it('opens the call a fresh start was made for, once the backend lists it', async () => {
        const { shell } = fakeShell({ takeCallOpen: () => 's9' });
        const { transport, store } = await booted(shell);
        expect(sheets(store)).toEqual([]);
        transport.event('calls', 'Incoming', { acc: ACC, sid: 's9', from: PAVEL, video: false });
        expect(sheets(store)).toEqual(['call:s9']);
    });

    it('switches the speaker through the shell and follows the route the shell reports', async () => {
        const { shell, calls } = fakeShell();
        const { native } = await booted(shell);
        expect(native.route).toBe('earpiece');
        const heard: string[] = [];
        const off = native.onRoute((r) => heard.push(r));
        native.setSpeaker(true);
        expect(calls).toEqual([['callSpeaker', 'true']]);
        expect(native.route).toBe('speaker');
        androidCallbacks().__anotherCallAudioRoute!('bluetooth');
        androidCallbacks().__anotherCallAudioRoute!('bluetooth');
        androidCallbacks().__anotherCallAudioRoute!('nonsense');
        expect(heard).toEqual(['speaker', 'bluetooth', '']);
        off();
        androidCallbacks().__anotherCallAudioRoute!('wired');
        expect(heard).toHaveLength(3);
        expect(native.route).toBe('wired');
    });

    it('picks a route through the shell, and keeps the routes the shell offers', async () => {
        const { shell, calls } = fakeShell({
            callAudioRoutes: () => 'earpiece,speaker,bluetooth,nonsense',
            callSetRoute: (r) => {
                calls.push(['callSetRoute', r]);
                return r;
            },
        });
        const { native } = await booted(shell);
        expect(native.routes).toEqual(['earpiece', 'speaker', 'bluetooth']);
        const heard: string[] = [];
        native.onRoute((r) => heard.push(r));
        native.setRoute('bluetooth');
        expect(calls).toEqual([['callSetRoute', 'bluetooth']]);
        expect(native.route).toBe('bluetooth');
        // A headset unplugged: the same route, fewer choices, still told.
        androidCallbacks().__anotherCallAudioRoute!('bluetooth', ['earpiece', 'speaker', 'bluetooth', 'wired']);
        expect(native.routes).toEqual(['earpiece', 'speaker', 'bluetooth', 'wired']);
        expect(heard).toEqual(['bluetooth', 'bluetooth']);
    });

    it('falls back to the speaker switch on a shell without the picker', async () => {
        const { shell, calls } = fakeShell();
        const { native } = await booted(shell);
        expect(native.routes).toEqual([]);
        native.setRoute('speaker');
        native.setRoute('earpiece');
        expect(calls).toEqual([
            ['callSpeaker', 'true'],
            ['callSpeaker', 'false'],
        ]);
    });

    it('tells the shell when our microphone is muted or unmuted here', async () => {
        const muted: boolean[] = [];
        const { shell } = fakeShell({ callMuted: (m) => void muted.push(m) });
        const { transport, store } = await booted(shell);
        transport.event('calls', 'Incoming', { acc: ACC, sid: 's1', from: PAVEL, video: false });
        const key = Object.keys(store.state.calls)[0]!;
        store.callEngine.markMuted(true);
        store.callEngine.markMuted(true);
        expect(store.state.calls[key]!.muted).toBe(true);
        store.callEngine.markMuted(false);
        expect(muted).toEqual([true, false]);
    });

    it('offers the lock-screen setting only where the system withholds it', async () => {
        const allowed = await booted(fakeShell().shell);
        expect(allowed.native.fullScreenAllowed()).toBe(true);
        const { shell, calls } = fakeShell({ callsFullScreenAllowed: () => false });
        const withheld = await booted(shell);
        expect(withheld.native.fullScreenAllowed()).toBe(false);
        expect(withheld.native.requestFullScreen()).toBe(true);
        expect(calls).toEqual([['requestFullScreenCalls']]);
    });

    it('is one instance per store', async () => {
        const { shell } = fakeShell();
        const { store, native } = await booted(shell);
        expect(nativeCalls(store)).toBe(native);
        expect(native).toBeInstanceOf(NativeCalls);
    });
});

describe('out of sight (#211)', () => {
    it('the shell says a video call was answered behind the lock, our camera off', async () => {
        const { store } = await booted(fakeShell().shell);
        const camera = vi.spyOn(store.callEngine, 'cameraAway');
        (globalThis as unknown as { __anotherCallCameraAway(a: string, s: string): void }).__anotherCallCameraAway('ann@x', 's1');
        expect(camera.mock.calls).toEqual([['ann@x', 's1']]);
    });

    it('tells the call engine when the page goes out of sight and back; without a shell, nothing', async () => {
        const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
        const sight = (state: DocumentVisibilityState) => {
            doc.visibilityState = state;
            doc.dispatchEvent(new Event('visibilitychange'));
        };
        try {
            const { store: plain } = await booted(null);
            vi.stubGlobal('document', doc);
            const { store } = await booted(fakeShell().shell);
            const away = vi.spyOn(store.callEngine, 'setAway');
            const none = vi.spyOn(plain.callEngine, 'setAway');
            sight('hidden');
            sight('visible');
            expect(away.mock.calls).toEqual([[true], [false]]);
            expect(none).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllGlobals();
        }
    });
});
