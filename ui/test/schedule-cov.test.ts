import { describe, expect, it, vi } from 'vitest';
import { Schedule, unsupportedText } from '../src/state/schedule.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The scheduled list as the backend's <Changed> moves it: emptied for a
 * chat whose list is held, noted empty for one never read (nothing asked),
 * read for one it names first; a change the scheduler refuses as the
 * toast; and the words for a room's private message.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const row = (ts: number, at: number) => ({ timestamp: ts, scheduled_at: at, is_outgoing: true, content: { type: 'text', body: `m${ts}` } });

async function setup() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const s = new Schedule(store);
    const told = vi.fn();
    s.subscribe(told);
    return { transport, store, s, told };
}

describe('the scheduled list on <Changed>', () => {
    it('empties a held list when nothing is left, and tells', async () => {
        const { transport, s, told } = await setup();
        expect(s.list(ACC, PAVEL)).toEqual([]);
        transport.answer('schedule', 'list', [row(1, 100), row(2, 50)] as never);
        await flush();
        expect(s.list(ACC, PAVEL).map((m) => m.timestamp)).toEqual([2, 1]);
        told.mockClear();
        transport.event('schedule', 'Changed', { acc: ACC, chat: PAVEL, count: 0 });
        expect(s.list(ACC, PAVEL)).toEqual([]);
        expect(told).toHaveBeenCalledOnce();
        expect(transport.calls('schedule', 'list')).toHaveLength(1);
    });

    it("notes a chat never read as empty, asking nothing, and reads one it names with a count", async () => {
        const { transport, s, told } = await setup();
        transport.event('schedule', 'Changed', { acc: ACC, chat: 'room@muc.example', count: 0 });
        expect(told).not.toHaveBeenCalled();
        expect(s.count(ACC, 'room@muc.example')).toBe(0);
        expect(transport.calls('schedule', 'list')).toEqual([]);
        // Again empty: still nothing to tell.
        transport.event('schedule', 'Changed', { acc: ACC, chat: 'room@muc.example', count: 0 });
        expect(told).not.toHaveBeenCalled();

        transport.event('schedule', 'Changed', { acc: ACC, chat: 'mira@example.org', count: 2 });
        expect(transport.calls('schedule', 'list').map(([a]) => a)).toEqual([{ acc: ACC, chat: 'mira@example.org' }]);
    });
});

describe('a change the scheduler refuses', () => {
    it('is shown as at once, then the toast says why and the list is read back', async () => {
        const { transport, store, s } = await setup();
        s.list(ACC, PAVEL);
        transport.answer('schedule', 'list', [row(1, 100)] as never);
        await flush();
        const done = s.cancel(ACC, PAVEL, 1);
        expect(s.list(ACC, PAVEL)).toEqual([]);
        transport.fail('schedule', 'cancel', 'too-many');
        await done;
        expect(store.ui.state.toast).toBe('Too many scheduled messages already.');
        transport.answer('schedule', 'list', [row(1, 100)] as never);
        await flush();
        expect(s.list(ACC, PAVEL).map((m) => m.timestamp)).toEqual([1]);
    });
});

describe('why a chat cannot be scheduled', () => {
    it("names a room's private message", () => {
        expect(unsupportedText({ supported: false, max_at: 0, reason: 'pm' })).toBe('Private messages in a room cannot be scheduled');
    });
});
