// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import { Store } from '../src/state/store.js';
import { gridKey } from '../src/state/group-call-grid.js';
import { onSecond, tickNow } from '../src/state/second-tick.js';
import type { AimGroupCallBar } from '../src/views/group-call-bar.js';
import type { AimGroupCallView } from '../src/views/group-call-view.js';
import '../src/views/group-call-bar.js';
import '../src/views/group-call-view.js';
import { FakeTransport, flush } from './fake-transport.js';

/*
 * Issue #254 K76: the call's clock read 0:01 in the call view and 0:02 in
 * the bar -- each view ran its own one-second timer, started when it was
 * drawn. They redraw on one shared tick and read the time from it.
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

afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
});

describe('the calls’ one clock', () => {
    it('runs one interval while anyone listens and reads the time of its last tick', () => {
        vi.useFakeTimers({ now: 1_000_000 });
        const heard: number[] = [];
        const a = onSecond(() => heard.push(1));
        vi.advanceTimersByTime(400);
        const b = onSecond(() => heard.push(2));
        expect(tickNow()).toBe(1_000_000);
        vi.advanceTimersByTime(600);
        expect(heard).toEqual([1, 2]);
        expect(tickNow()).toBe(1_001_000);
        a();
        b();
        expect(vi.getTimerCount()).toBe(0);
        expect(tickNow()).toBe(Date.now());
    });

    it('gives a group call the same time in its grid and its bar, though they were drawn half a second apart', async () => {
        const transport = new BootTransport();
        const backend = new Backend(transport, { timeoutMs: 1000 });
        const store = new Store(backend);
        await backend.start();
        await store.begin();
        vi.useFakeTimers({ now: 10_000_000, toFake: ['setInterval', 'clearInterval', 'Date'] });
        // Live since 0.7 s ago: the clock turns 0:01 0.3 s from now.
        transport.event('groupcall', 'State', {
            acc: ACC,
            jid: ROOM,
            chat: ROOM,
            phase: 'live',
            video: false,
            camera: false,
            since: (Date.now() - 700) * 1000,
            preview: {},
            participants: [{ nick: 'Pavel', jid: 'pavel@example.test', joined: true, leg: 'active', video: false, stream: '' }],
        });
        await flush();
        const bar = document.createElement('aim-group-call-bar') as AimGroupCallBar;
        bar.store = store;
        bar.key = KEY;
        document.body.appendChild(bar);
        await bar.updateComplete;
        vi.advanceTimersByTime(500);
        const view = document.createElement('aim-group-call-view') as AimGroupCallView;
        view.store = store;
        view.key = KEY;
        document.body.appendChild(view);
        await view.updateComplete;
        const shown = async () => {
            await bar.updateComplete;
            await view.updateComplete;
            return [bar.shadowRoot!.querySelector('.time')!.textContent, view.shadowRoot!.querySelector('.band .status')!.textContent];
        };
        for (let i = 0; i < 6; i++) {
            vi.advanceTimersByTime(250);
            const [a, b] = await shown();
            expect(b).toBe(a);
        }
        await backend.stop();
    });
});
