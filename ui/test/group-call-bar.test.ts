// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import { Store } from '../src/state/store.js';
import { gridKey, groupCallGrid, type GridCall } from '../src/state/group-call-grid.js';
import { gridCallElapsed, minimizedGridCalls } from '../src/state/ongoing-calls.js';
import type { AimCallDock } from '../src/views/call-dock.js';
import type { AimGroupCallBar } from '../src/views/group-call-bar.js';
import '../src/views/calls.js';
import '../src/views/call-dock.js';
import { FakeTransport, flush } from './fake-transport.js';

/*
 * A group call put aside (the user, 2026-11-27: "it's not obvious when I'm
 * in a call when I've just joined a call and switched tab"): the dock's bar
 * for it (views/group-call-bar.ts, state/ongoing-calls.ts) -- shown only
 * while its grid sheet is not, with the name, the clock, Mute and Leave, a
 * tap bringing the grid back, gone with the call.
 */

const ACC = 'ann@example.test';
const ROOM = 'team@conference.example.test';
const KEY = gridKey(ACC, ROOM);

class BootTransport extends FakeTransport {
    override send(frame: OutboundFrame) {
        super.send(frame);
        const [module, method, , token] = frame as [string, string, Record<string, JsonValue>, number | undefined];
        if (token === undefined) return;
        const answers: Record<string, JsonValue> = {
            'storage.status': 'plaintext',
            'audio.engine': 'native',
            'account.list': [ACC],
            'audio.enumerate_devices': { capture: [], playback: [] },
            'video.enumerate_cameras': [],
            'audio.get_volume': 0.8,
            'chatlist.get': [{ jid: ROOM, name: 'Team', source: 'bookmark', last_activity: 1, is_group: true }],
        };
        const key = `${module}.${method}`;
        const value = key in answers ? answers[key]! : key.endsWith('.list') || key.endsWith('.get') ? [] : '';
        queueMicrotask(() => this.deliver(['result', token, value]));
    }
}

function state(extra: Record<string, JsonValue> = {}): Record<string, JsonValue> {
    return {
        acc: ACC,
        jid: ROOM,
        chat: ROOM,
        phase: 'live',
        video: false,
        camera: false,
        since: (Date.now() - 65_000) * 1000,
        preview: {},
        participants: [{ nick: 'Pavel', jid: 'pavel@example.test', joined: true, leg: 'active', video: false, stream: '' }],
        ...extra,
    };
}

async function window_() {
    const transport = new BootTransport();
    const backend = new Backend(transport, { timeoutMs: 1000 });
    const store = new Store(backend);
    await backend.start();
    await store.begin();
    const dock = document.createElement('aim-call-dock') as AimCallDock;
    dock.store = store;
    document.body.appendChild(dock);
    await dock.updateComplete;
    const settle = async () => {
        await flush();
        await dock.updateComplete;
        const b = bar();
        if (b) await b.updateComplete;
    };
    const bar = () => dock.shadowRoot!.querySelector<AimGroupCallBar>('aim-group-call-bar');
    const strip = () => bar()?.shadowRoot!.querySelector<HTMLElement>('.strip') ?? null;
    return { transport, store, dock, settle, bar, strip };
}

afterEach(() => document.body.replaceChildren());

describe('the group call bar', () => {
    it('stays away while the grid shows the call, and comes when it is put aside', async () => {
        const w = await window_();
        w.transport.event('groupcall', 'State', state({ phase: 'joining', since: 0 }));
        await w.settle();
        expect(w.store.ui.state.sheets.map((s) => s.kind)).toEqual(['groupcall']);
        expect(w.bar()).toBeNull();
        expect(w.dock.hasAttribute('quiet')).toBe(true);
        // Back on a phone, or Minimize: the sheet goes, the call stays.
        w.store.ui.close();
        await w.settle();
        expect(w.dock.hasAttribute('quiet')).toBe(false);
        expect(w.strip()!.dataset.key).toBe(KEY);
        expect(w.strip()!.querySelector('.name')!.textContent).toBe('Team');
        expect(w.strip()!.querySelector('.state')!.textContent).toBe('Connecting…');
        expect(w.strip()!.querySelector('.time')).toBeNull();
        // Live: Connected with the clock.
        w.transport.event('groupcall', 'State', state());
        await w.settle();
        expect(w.strip()!.querySelector('.state')!.textContent).toBe('Connected');
        expect(w.strip()!.querySelector('.time')!.textContent).toMatch(/^1:0\d$/);
        expect([...w.strip()!.querySelectorAll<HTMLElement>('.quick button')].map((b) => b.dataset.action)).toEqual(['mute', 'leave']);
    });

    it('a tap brings the grid back and the bar goes', async () => {
        const w = await window_();
        w.transport.event('groupcall', 'State', state());
        await w.settle();
        w.store.ui.close();
        await w.settle();
        w.strip()!.querySelector<HTMLButtonElement>('.restore')!.click();
        await w.settle();
        expect(w.store.ui.state.sheets.map((s) => [s.kind, s.props])).toEqual([['groupcall', { key: KEY }]]);
        expect(w.bar()).toBeNull();
        expect(w.dock.hasAttribute('quiet')).toBe(true);
    });

    it('Mute and Leave are the grid\'s verbs; the bar goes with the call', async () => {
        const w = await window_();
        w.transport.event('groupcall', 'State', state());
        await w.settle();
        w.store.ui.close();
        await w.settle();
        w.strip()!.querySelector<HTMLButtonElement>('[data-action=mute]')!.click();
        await w.settle();
        expect(w.transport.calls('groupcall', 'set_mute').map(([a]) => a)).toEqual([{ acc: ACC, jid: ROOM, enabled: true }]);
        const mute = w.strip()!.querySelector<HTMLButtonElement>('[data-action=mute]')!;
        expect(mute.getAttribute('aria-pressed')).toBe('true');
        expect(mute.classList.contains('warning')).toBe(true);
        w.strip()!.querySelector<HTMLButtonElement>('[data-action=leave]')!.click();
        await w.settle();
        expect(w.transport.calls('groupcall', 'leave').map(([a]) => a)).toEqual([{ acc: ACC, jid: ROOM }]);
        w.transport.event('groupcall', 'Left', { acc: ACC, jid: ROOM });
        await w.settle();
        expect(w.bar()).toBeNull();
        expect(w.dock.hasAttribute('quiet')).toBe(true);
    });

    it('none for a call a page draws itself (the guest\'s shell)', async () => {
        const w = await window_();
        groupCallGrid(w.store).drawnElsewhere(KEY);
        w.transport.event('groupcall', 'State', state());
        await w.settle();
        expect(w.store.ui.state.sheets).toEqual([]);
        expect(minimizedGridCalls(w.store)).toEqual([]);
        expect(w.bar()).toBeNull();
    });

    it('elapsed: null while joining or before the call says when, else from since', () => {
        const c = { phase: 'live', since: 1_000, participants: [] as GridCall['participants'] } as GridCall;
        expect(gridCallElapsed(c, 61_000)).toBe(60_000);
        expect(gridCallElapsed({ ...c, phase: 'joining' }, 61_000)).toBeNull();
        expect(gridCallElapsed({ ...c, since: 0 }, 61_000)).toBeNull();
        expect(gridCallElapsed(c, 0)).toBe(0);
    });
});
