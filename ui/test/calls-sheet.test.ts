// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { InboundFrame, JsonValue } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT, HISTORY } from '../src/protocol/mock/fixtures.js';
import type { CallLogDirection, CallLogState, Message } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { accountMenuItems, headerMenuItems } from '../src/views/account-menu.js';
import { dayLabel } from '../src/views/format.js';
import type { AimCallsSheet, CallRow } from '../src/views/calls-sheet.js';
import '../src/views/features.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The mock, with a way to put an event of our own on the wire. */
class TapTransport extends MockTransport {
    #onFrame: ((frame: InboundFrame) => void) | undefined;

    override start(onFrame: (frame: InboundFrame) => void): Promise<void> {
        this.#onFrame = onFrame;
        return super.start(onFrame);
    }

    event(module: string, name: string, args: Record<string, JsonValue>): void {
        this.#onFrame?.(['event', module, name, args]);
    }
}

/** A store over the mock, opened, with the overlays drawn -- the sheets live there. */
async function opened() {
    const transport = new TapTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await wait(30);
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.replaceChildren(overlays);
    await overlays.updateComplete;
    return { backend, transport, store, overlays };
}

/** The Calls sheet, opened from the list header's "…" menu and drawn with whatever `calls history` answered. */
async function callsSheet(store: Store, overlays: AimOverlays) {
    headerMenuItems(store, ACCOUNT)
        .find((i) => i.label === 'Calls')!
        .run();
    await overlays.updateComplete;
    const el = overlays.shadowRoot!.querySelector('aim-calls-sheet') as AimCallsSheet;
    await el.updateComplete;
    await wait(20);
    await el.updateComplete;
    return { el, root: el.shadowRoot! };
}

const NOW = Date.now() * 1000;
const MIN = 60_000_000;

function row(chat: string, ago: number, state: CallLogState, direction: CallLogDirection, over: { video?: boolean; duration_ms?: number } = {}): CallRow {
    return {
        timestamp: NOW - ago * MIN,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'call', state, direction, video: over.video ?? false, duration_ms: over.duration_ms ?? 0, sid: `s${ago}`, reason: '' },
        chat_jid: chat,
    } as Message & { chat_jid: string };
}

const texts = (root: ShadowRoot, sel: string) => [...root.querySelectorAll(sel)].map((e) => e.textContent!.replace(/\s+/g, ' ').trim());

describe('Calls in the list header’s "…" menu', () => {
    it('comes right after Settings with the telephone, is greyed out without an account, and is not on the account menu', async () => {
        const { backend, store } = await opened();
        const items = headerMenuItems(store, ACCOUNT);
        const labels = items.map((i) => i.label);
        expect(labels.indexOf('Calls')).toBe(labels.indexOf('Settings') + 1);
        expect(accountMenuItems(store, ACCOUNT).map((i) => i.label)).not.toContain('Calls');
        const calls = items.find((i) => i.label === 'Calls')!;
        expect(calls).toMatchObject({ icon: 'call', disabled: false });
        calls.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'calls', props: { acc: ACCOUNT } });
        expect(headerMenuItems(store, '').find((i) => i.label === 'Calls')!.disabled).toBe(true);
        await backend.stop();
    });
});

describe('<aim-calls-sheet>', () => {
    it("draws a stranger's address after the name they chose, a contact's name alone", async () => {
        const { backend, store, overlays } = await opened();
        backend.notify('mock', 'stranger', {});
        await wait(20);
        vi.spyOn(store.api.wire.calls, 'history').mockResolvedValue([row('kadri.kask@another.im', 5, 'missed', 'in'), row('pavel@another.im', 10, 'missed', 'in')] as never);
        const { root } = await callsSheet(store, overlays);
        const rows = [...root.querySelectorAll<HTMLElement>('li.call')];
        expect(rows.map((r) => r.querySelector('.addr')?.getAttribute('data-address') ?? '')).toEqual(['kadri.kask@another.im', '']);
        expect(texts(root, 'li.call .name')).toEqual(['Kadri Kask', 'Pavel']);
        await backend.stop();
    });

    it("draws the mock's logged calls newest first, under a day heading, in the call bubbles' words", async () => {
        const { backend, store, overlays } = await opened();
        const { root } = await callsSheet(store, overlays);
        const calls = HISTORY['pavel@another.im']!.filter((m) => m.content?.type === 'call');
        const logged = calls.length;
        expect(root.querySelectorAll('li.call')).toHaveLength(logged);
        // The chat feed's day heading over them: Today, Yesterday, else the weekday and date.
        expect(texts(root, 'li.day')).toEqual([...new Set(calls.map((m) => dayLabel(m.timestamp)).reverse())]);
        const what = texts(root, 'li.call .what');
        // Newest first: the missed video call, then ours (2 minutes), ours on video (4), theirs (17), theirs declined.
        expect(what).toEqual(['Missed video call', 'Outgoing call 2 minutes', 'Outgoing video call 4 minutes', 'Incoming call 17 minutes', 'Declined call']);
        expect(texts(root, 'li.call .name')).toEqual(Array(logged).fill('Pavel'));
        await backend.stop();
    });

    it('words direction, outcome, kind and length, colours the arrow, and offers a call back only where one can ring', async () => {
        const { backend, store, overlays } = await opened();
        vi.spyOn(store.api.wire.calls, 'history').mockResolvedValue([
            row('mira@example.org', 5, 'ended', 'out', { video: true, duration_ms: 42_000 }),
            row('pavel@another.im', 10, 'missed', 'in'),
            row('nadia@example.org', 20, 'ended', 'in', { duration_ms: 3_725_000 }),
            row('pavel@another.im', 30, 'unanswered', 'out'),
            row('tacky@conference.another.im', 40, 'ended', 'in', { duration_ms: 61_000 }),
        ] as never);
        const { root } = await callsSheet(store, overlays);
        const rows = [...root.querySelectorAll<HTMLElement>('li.call')];
        expect(rows.map((r) => r.dataset.jid)).toEqual(['mira@example.org', 'pavel@another.im', 'nadia@example.org', 'pavel@another.im', 'tacky@conference.another.im']);
        expect(texts(root, 'li.call .what')).toEqual([
            'Outgoing video call 42 seconds',
            'Missed call',
            'Incoming call 62 minutes',
            'Cancelled call',
            'Incoming call 1 minute',
        ]);
        expect(texts(root, 'li.call .name')).toEqual(['Mira', 'Pavel', 'Nadia', 'Pavel', 'tacky']);
        // Up and out for ours, down and in for theirs; green when it happened, red when not.
        expect(rows.map((r) => r.querySelector('.arrow')!.className)).toEqual([
            'arrow arrow--ok',
            'arrow arrow--bad',
            'arrow arrow--ok',
            'arrow arrow--bad',
            'arrow arrow--ok',
        ]);
        // A call back: Mira (camera, the call was video), Pavel, and Nadia, a contact who cannot take a call now (asked about first); not the room.
        expect(rows.map((r) => r.querySelector('.back')?.getAttribute('aria-label') ?? '')).toEqual(['Video call', 'Audio call', 'Audio call', 'Audio call', '']);
        // The room is drawn as one.
        expect(rows[4]!.querySelector('aim-avatar')!.hasAttribute('room')).toBe(true);
        await backend.stop();
    });

    it('opens the chat on a tap and closes; rings back on the glyph', async () => {
        const { backend, store, overlays } = await opened();
        vi.spyOn(store.api.wire.calls, 'history').mockResolvedValue([row('mira@example.org', 5, 'missed', 'in', { video: true })] as never);
        let { root } = await callsSheet(store, overlays);
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        root.querySelector<HTMLButtonElement>('li.call button.row')!.click();
        expect(open).toHaveBeenCalledWith('mira@example.org', ACCOUNT);
        await overlays.updateComplete;
        expect(store.ui.state.sheets.map((s) => s.kind)).not.toContain('calls');

        ({ root } = await callsSheet(store, overlays));
        const start = vi.spyOn(store, 'startCall').mockImplementation(() => {});
        root.querySelector<HTMLButtonElement>('li.call .back')!.click();
        expect(store.ui.state.dialog).toBeNull();
        expect(start).toHaveBeenCalledWith('mira@example.org', true, false);
        expect(store.ui.state.sheets.map((s) => s.kind)).not.toContain('calls');
        await backend.stop();
    });

    // The user, 2026-10-31: "yes, add the confirmation to other call entry
    // points": a contact the list says cannot take a call is rung back after
    // "Call anyway?" (views/call-ask.ts); a stranger only where they can.
    it('rings back a contact who cannot take a call after "Call anyway?"; Cancel keeps the sheet; no glyph for such a stranger', async () => {
        const { backend, store, overlays } = await opened();
        backend.notify('mock', 'stranger', {});
        await wait(20);
        vi.spyOn(store.api.wire.calls, 'history').mockResolvedValue([row('nadia@example.org', 5, 'missed', 'in'), row('kadri.kask@another.im', 10, 'missed', 'in')] as never);
        const { root } = await callsSheet(store, overlays);
        const rows = [...root.querySelectorAll<HTMLElement>('li.call')];
        expect(store.state.chats.find((c) => c.jid === 'kadri.kask@another.im')).toMatchObject({ source: 'free' });
        expect(rows[1]!.querySelector('.back')).toBeNull();
        const start = vi.spyOn(store, 'startCall').mockImplementation(() => {});
        rows[0]!.querySelector<HTMLButtonElement>('.back')!.click();
        await wait(10);
        let d = store.ui.state.dialog;
        expect(d).toMatchObject({ type: 'confirm', title: 'Call anyway?', confirm: 'Call' });
        expect(d?.type === 'confirm' && d.text).toContain('Nadia looks offline');
        if (d?.type === 'confirm') d.resolve(false);
        await wait(10);
        expect(start).not.toHaveBeenCalled();
        expect(store.ui.state.sheets.map((s) => s.kind)).toContain('calls');
        rows[0]!.querySelector<HTMLButtonElement>('.back')!.click();
        await wait(10);
        d = store.ui.state.dialog;
        if (d?.type === 'confirm') d.resolve(true);
        await wait(10);
        expect(start).toHaveBeenCalledWith('nadia@example.org', false, true);
        expect(store.ui.state.sheets.map((s) => s.kind)).not.toContain('calls');
        await backend.stop();
    });

    it('says "No calls yet." with nothing logged, and reads the log again when a call ends', async () => {
        const { backend, transport, store, overlays } = await opened();
        const history = vi.spyOn(store.api.wire.calls, 'history').mockResolvedValue([] as never);
        const { el, root } = await callsSheet(store, overlays);
        expect(root.querySelector('.empty')!.textContent!.trim()).toBe('No calls yet.');
        expect(root.querySelector('li.call')).toBeNull();
        expect(history).toHaveBeenCalledWith({ acc: ACCOUNT, limit: 100 });
        // A call that ends while the sheet is open: `calls <Ended>`.
        history.mockResolvedValue([row('pavel@another.im', 0, 'ended', 'out', { duration_ms: 5_000 })] as never);
        transport.event('calls', 'Ended', { acc: ACCOUNT, sid: 'x' });
        await wait(20);
        await el.updateComplete;
        expect(history).toHaveBeenCalledTimes(2);
        expect(texts(root, 'li.call .what')).toEqual(['Outgoing call 5 seconds']);
        // The row that logs a call, `message <New>`, reads it again too; any other message does not.
        transport.event('message', 'New', { acc: ACCOUNT, jid: 'pavel@another.im', message: { timestamp: 1, content: { type: 'text', body: 'hi' } } });
        await wait(20);
        expect(history).toHaveBeenCalledTimes(2);
        transport.event('message', 'New', { acc: ACCOUNT, jid: 'pavel@another.im', message: { timestamp: 2, content: { type: 'call', state: 'missed', direction: 'in' } } });
        await wait(20);
        expect(history).toHaveBeenCalledTimes(3);
        await backend.stop();
    });

    it('pages back with Load more when a page came back full', async () => {
        const { backend, store, overlays } = await opened();
        const page = Array.from({ length: 100 }, (_, i) => row('pavel@another.im', i + 1, 'ended', 'in', { duration_ms: 1_000 }));
        const history = vi.spyOn(store.api.wire.calls, 'history').mockResolvedValueOnce(page as never).mockResolvedValueOnce([row('mira@example.org', 500, 'missed', 'in')] as never);
        const { el, root } = await callsSheet(store, overlays);
        expect(root.querySelectorAll('li.call')).toHaveLength(100);
        root.querySelector<HTMLButtonElement>('.load-more')!.click();
        await wait(20);
        await el.updateComplete;
        expect(history).toHaveBeenLastCalledWith({ acc: ACCOUNT, before: page.at(-1)!.timestamp, limit: 100 });
        expect(root.querySelectorAll('li.call')).toHaveLength(101);
        expect(root.querySelector('.load-more')).toBeNull();
        await backend.stop();
    });
});
