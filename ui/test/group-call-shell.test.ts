// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import { androidCallbacks } from '../src/state/android-shell.js';
import { gridKey, groupCallGrid } from '../src/state/group-call-grid.js';
import { installGroupCallShell } from '../src/state/group-call-shell.js';
import { installNativeCalls } from '../src/state/native-calls.js';
import { Store } from '../src/state/store.js';
import { fakeAndroidShell } from './android-shell-fake.js';
import { FakeTransport, flush } from './fake-transport.js';

/*
 * A group call or a voice channel in the Android app
 * (state/group-call-shell.ts): its name for the notice, the camera while the
 * app is out of sight, the notice's tap, and a call the page finds up.
 */
const ACC = 'ann@example.test';
const ROOM = 'team@conference.example.test';
const KEY = gridKey(ACC, ROOM);

const state = (extra: Record<string, JsonValue> = {}): Record<string, JsonValue> => ({
    acc: ACC, jid: ROOM, chat: ROOM, kind: 'matrixrtc', phase: 'live', video: true, camera: true, muted: false, since: 1_700_000_000_000_000, participants: [], ...extra,
});

class BootTransport extends FakeTransport {
    up: JsonValue[] = [];
    override send(frame: OutboundFrame) {
        super.send(frame);
        const [module, method, , token] = frame as [string, string, Record<string, JsonValue>, number | undefined];
        if (token === undefined) return;
        const answers: Record<string, JsonValue> = {
            'storage.status': 'plaintext', 'audio.engine': 'native', 'account.list': [ACC], 'groupcall.get': this.up,
            'video.get_preferred_camera': 'front',
            'chatlist.get': [{ jid: `${ROOM}?join`, name: 'Team', source: 'bookmark', last_activity: 1 }],
        };
        const key = `${module}.${method}`;
        const value = answers[key] ?? (key.endsWith('.list') || key.endsWith('.get') ? [] : '');
        queueMicrotask(() => this.deliver(['result', token, value]));
    }
    /** The arguments of what was sent to `module.method`. */
    to(module: string, method: string): JsonValue[] {
        return this.sent.filter((f) => f[0] === module && f[1] === method).map((f) => f[2] as JsonValue);
    }
}

const settle = async () => {
    for (let i = 0; i < 8; i++) await flush();
};

async function booted(o: { allow?: boolean; up?: JsonValue[] } = {}) {
    const names: string[][] = [];
    const asked: boolean[] = [];
    const shell = fakeAndroidShell({
        groupCallNamed: (...a: string[]) => void names.push(a),
        requestCallPermissions: (video: boolean) => {
            asked.push(video);
            queueMicrotask(() => androidCallbacks().__anotherCallPermission?.(o.allow ?? true));
        },
    });
    const transport = new BootTransport();
    transport.up = o.up ?? [];
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    installNativeCalls(store, shell);
    installGroupCallShell(store, shell);
    await store.begin();
    await settle();
    return { transport, store, names, asked, grid: groupCallGrid(store) };
}

function sight(v: 'hidden' | 'visible') {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(v);
    document.dispatchEvent(new Event('visibilitychange'));
}

afterEach(() => vi.restoreAllMocks());

describe('a group call in the Android app', () => {
    it('gives the shell the name of the call, once', async () => {
        const { transport, names } = await booted();
        transport.event('groupcall', 'State', state({ kind: '' }));
        transport.event('groupcall', 'State', state({ kind: '', muted: true }));
        await settle();
        expect(names).toEqual([[ACC, ROOM, 'Team']]);
    });

    it('turns the camera off out of sight and opens it afresh when back', async () => {
        const { transport, asked, grid } = await booted();
        transport.event('groupcall', 'State', state());
        sight('hidden');
        expect(transport.to('groupcall', 'set_video')).toEqual([{ acc: ACC, jid: ROOM, on: false }]);
        expect(grid.call(KEY)?.camera).toBe(false);
        sight('hidden');
        sight('visible');
        await settle();
        expect(asked).toEqual([true]);
        expect(transport.to('groupcall', 'set_video')).toEqual([{ acc: ACC, jid: ROOM, on: false }, { acc: ACC, jid: ROOM, on: true }]);
        expect(transport.to('video', 'set_preferred_camera')).toEqual([{ id: 'front' }]);
    });

    it('leaves alone a camera off by hand, a screen in its place and a call over meanwhile', async () => {
        const { transport } = await booted();
        transport.event('groupcall', 'State', state({ camera: false }));
        sight('hidden');
        sight('visible');
        transport.event('groupcall', 'State', state({ screen: true }));
        sight('hidden');
        sight('visible');
        await settle();
        expect(transport.to('groupcall', 'set_video')).toEqual([]);
        transport.event('groupcall', 'State', state());
        sight('hidden');
        transport.event('groupcall', 'State', state({ phase: 'ended' }));
        sight('visible');
        await settle();
        expect(transport.to('groupcall', 'set_video')).toHaveLength(1);
    });

    it('asks for the camera before it goes on, and a refusal leaves it off', async () => {
        const { transport, asked, grid } = await booted({ allow: false });
        transport.event('groupcall', 'State', state({ camera: false }));
        await grid.toggleCamera(KEY);
        expect(asked).toEqual([true]);
        expect(transport.to('groupcall', 'set_video')).toEqual([]);
        expect(grid.call(KEY)?.camera).toBe(false);
    });

    it('shows the call its page finds up, and the one whose notice is tapped', async () => {
        const { store, grid } = await booted({ up: [state(), state({ jid: 'other@conference.example.test', phase: 'idle' })] });
        expect(grid.keys()).toEqual([KEY]);
        const sheets = () => store.ui.state.sheets.filter((s) => s.kind === 'groupcall').map((s) => s.props.key);
        expect(sheets()).toEqual([KEY]);
        store.ui.close();
        expect(sheets()).toEqual([]);
        androidCallbacks().__anotherGroupCallOpen!(ACC, ROOM);
        expect(sheets()).toEqual([KEY]);
    });
});
