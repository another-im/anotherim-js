// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import { Backend } from '../src/protocol/backend.js';
import { groupCallGrid } from '../src/state/group-call-grid.js';
import { installNativeCalls } from '../src/state/native-calls.js';
import { Store } from '../src/state/store.js';
import { fakeAndroidShell } from './android-shell-fake.js';
import { FakeTransport } from './fake-transport.js';

/*
 * The Android screen during a call (state/native-calls.ts): its timeout
 * locks the phone, and out of sight our camera is turned off.
 */
const ACC = 'ann@another.im';
const PAVEL = 'pavel@example.org';
const g = globalThis as { AndroidShell?: unknown };

afterEach(() => {
    globalThis.dispatchEvent(new Event('pagehide'));
    delete g.AndroidShell;
});

/** Answers what `Store.begin` asks: one account, nothing in its lists. */
class BootTransport extends FakeTransport {
    override send(frame: OutboundFrame) {
        super.send(frame);
        const [module, method, , token] = frame as [string, string, Record<string, JsonValue>, number | undefined];
        if (token === undefined) return;
        const answers: Record<string, JsonValue> = { 'storage.status': 'plaintext', 'audio.engine': 'native', 'account.list': [ACC] };
        const key = `${module}.${method}`;
        const value = answers[key] ?? (key.endsWith('.list') || key.endsWith('.get') ? [] : '');
        queueMicrotask(() => this.deliver(['result', token, value]));
    }
}

/** The shell's flag as the page has set it, every call in order; and a backend's event. */
async function booted() {
    const on: boolean[] = [];
    const shell = fakeAndroidShell({ keepScreenOn: (v: boolean) => void on.push(v) });
    g.AndroidShell = shell;
    const transport = new BootTransport();
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    installNativeCalls(store, shell);
    groupCallGrid(store);
    const event = async (module: string, name: string, args: Record<string, JsonValue>) => {
        transport.event(module, name, { acc: ACC, ...args });
        await Promise.resolve();
    };
    return { on, store, event };
}

describe('the screen during a call', () => {
    it('stays on while a video call shows a picture, and not for a voice call', async () => {
        const { on, event } = await booted();
        await event('calls', 'Outgoing', { sid: 'a1', to: PAVEL, video: false });
        await event('calls', 'Active', { sid: 'a1' });
        await event('calls', 'Ended', { sid: 'a1' });
        await event('calls', 'Incoming', { sid: 'v1', from: PAVEL, video: true });
        expect(on).toEqual([]);
        await event('calls', 'Active', { sid: 'v1' });
        expect(on).toEqual([true]);
        await event('calls', 'PeerState', { sid: 'v1', video_muted: true });
        expect(on).toEqual([true]);
        await event('calls', 'Ended', { sid: 'v1' });
        expect(on).toEqual([true, false]);
    });

    it('stays on in a voice call while the peer shares its screen in it', async () => {
        const { on, event } = await booted();
        await event('calls', 'Outgoing', { sid: 'a2', to: PAVEL, video: false });
        await event('calls', 'Active', { sid: 'a2' });
        await event('calls', 'ScreenShare', { sid: 'a2', jid: PAVEL, enabled: true, mid: 's1', name: 'peer-screen' });
        expect(on).toEqual([true]);
        await event('calls', 'ScreenShare', { sid: 'a2', jid: PAVEL, enabled: false, mid: 's1' });
        expect(on).toEqual([true, false]);
    });

    it('stays on through a group or voice call, whose microphone Android cuts once the phone locks', async () => {
        const { on, event } = await booted();
        const state = (phase: string) => event('groupcall', 'State', { jid: 'voice@conference.another.im', kind: 'muxvoice', phase, participants: [] });
        await state('joining');
        await state('live');
        expect(on).toEqual([true]);
        await state('left');
        expect(on).toEqual([true, false]);
    });
});
