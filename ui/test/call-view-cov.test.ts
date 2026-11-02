// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AimCallView } from '../src/views/call-view.js';
import { callSinks } from '../src/views/call-media.js';
import { CALL_ACC, callWindow } from './views1-cov-call-helpers.js';

/*
 * The call screen's remaining paths: the browser engine's statistics as
 * the quality bars, the debug overlay when the backend will not say, our
 * tile dragged to another corner, a tap on the stage closing a panel, and
 * the security panel's verdict for each kind of key.
 */

/** A browser's `getStats()` report: a good path, 42 ms and 1 % loss. */
function report(rttS = 0.042): RTCStatsReport {
    const entries = [
        { id: 'T', type: 'transport', selectedCandidatePairId: 'P', dtlsState: 'connected' },
        { id: 'P', type: 'candidate-pair', localCandidateId: 'L', remoteCandidateId: 'R', currentRoundTripTime: rttS, state: 'succeeded', nominated: true },
        { id: 'IA', type: 'inbound-rtp', kind: 'audio', bytesReceived: 10000, packetsReceived: 990, packetsLost: 10, jitter: 0.01 },
    ];
    return new Map(entries.map((e) => [e.id, e])) as unknown as RTCStatsReport;
}

const stream = (n: number) => {
    const s = new MediaStream();
    Object.defineProperty(s, 'getVideoTracks', { value: () => Array.from({ length: n }, () => ({})) });
    return s;
};

afterEach(() => {
    document.body.replaceChildren();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('the call screen, more', () => {
    it('with the browser engine: the quality bars from getStats, none while the engine has no report', async () => {
        const w = await callWindow('remote');
        vi.useFakeTimers();
        await w.connected();
        const stats = vi.spyOn(w.store.callEngine, 'stats').mockResolvedValue(null);
        await vi.advanceTimersByTimeAsync(AimCallView.STATS_MS);
        await w.settle();
        expect(stats).toHaveBeenCalled();
        expect(w.root().querySelector('.bars')).toBeNull();

        stats.mockResolvedValue(report());
        await vi.advanceTimersByTimeAsync(AimCallView.STATS_MS);
        await w.settle();
        const bars = w.root().querySelector('.bars')!;
        expect(bars.getAttribute('data-level')).toBe('3');
        expect(bars.getAttribute('aria-label')).toBe('Connection quality: good');

        stats.mockResolvedValue(report(0.2));
        await vi.advanceTimersByTimeAsync(AimCallView.STATS_MS);
        await w.settle();
        expect(w.root().querySelector('.bars')!.getAttribute('aria-label')).toBe('Connection quality: fair');

        stats.mockResolvedValue(report(0.5));
        await vi.advanceTimersByTimeAsync(AimCallView.STATS_MS);
        await w.settle();
        expect(w.root().querySelector('.bars')!.getAttribute('aria-label')).toBe('Connection quality: poor');

        // With the overlay open, each poll reads the backend's row as well.
        w.root().querySelector<HTMLButtonElement>('.corner[data-action=settings]')!.click();
        await w.settle();
        w.root().querySelector<HTMLButtonElement>('.panel--settings [data-action=stats]')!.click();
        await w.settle();
        const before = w.transport.calls('calls', 'list').length;
        await vi.advanceTimersByTimeAsync(AimCallView.STATS_MS);
        await w.settle();
        expect(w.transport.calls('calls', 'list').length).toBeGreaterThan(before);
        expect(w.root().querySelector('.panel--stats dl')!.textContent).toContain('500 ms');
    });

    it('the debug overlay with the browser engine before any report says the statistics are still to come', async () => {
        const w = await callWindow('remote');
        await w.connected();
        w.root().querySelector<HTMLButtonElement>('.corner[data-action=settings]')!.click();
        await w.settle();
        w.root().querySelector<HTMLButtonElement>('.panel--settings [data-action=stats]')!.click();
        await w.settle();
        expect(w.root().querySelector('.panel--stats .note')!.textContent).toContain('No statistics yet: they come once the media is connected.');
    });

    it('the debug overlay with the native engine when the backend cannot list the call or say its media', async () => {
        const w = await callWindow('native');
        w.transport.answers['calls.list'] = new Error('store shut');
        w.transport.answers['media.status'] = new Error('no media');
        await w.connected();
        w.root().querySelector<HTMLButtonElement>('.corner[data-action=settings]')!.click();
        await w.settle();
        w.root().querySelector<HTMLButtonElement>('.panel--settings [data-action=stats]')!.click();
        await w.settle();
        await w.settle();
        expect(w.transport.calls('calls', 'list').length).toBeGreaterThan(0);
        expect(w.transport.calls('media', 'status').length).toBeGreaterThan(0);
        const panel = w.root().querySelector('.panel--stats')!;
        const labels = [...panel.querySelectorAll('dt')].map((d) => d.textContent);
        expect(labels).toContain('Session');
        // No row from the backend: nothing about hold.
        expect(labels).not.toContain('On hold');
    });

    it('our tile is dragged to the corner nearest where it is let go; another pointer moves nothing', async () => {
        const w = await callWindow('native');
        await w.connected();
        w.store.callEngine.showStreams('s', stream(1), stream(1));
        await w.settle();
        const view = w.view()!;
        const self = callSinks('s').self;
        expect(self.classList.contains('self')).toBe(true);
        vi.spyOn(view, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} } as DOMRect);
        vi.spyOn(self, 'getBoundingClientRect').mockReturnValue({ left: 600, top: 450, width: 160, height: 120, right: 760, bottom: 570, x: 600, y: 450, toJSON() {} } as DOMRect);
        const ev = (type: string, id: number, x: number, y: number) =>
            self.dispatchEvent(new PointerEvent(type, { pointerId: id, clientX: x, clientY: y, bubbles: true, composed: true }));
        expect(w.root().querySelector('.stage')!.getAttribute('data-corner')).toBe('br');
        ev('pointerdown', 5, 680, 510);
        expect(self.classList.contains('dragging')).toBe(true);
        ev('pointermove', 9, 0, 0);
        expect(self.style.translate).toBe('');
        ev('pointermove', 5, 180, 110);
        expect(self.style.translate).toBe('-500px -400px');
        // Another pointer lifting leaves the drag alone.
        ev('pointerup', 9, 0, 0);
        expect(self.classList.contains('dragging')).toBe(true);
        ev('pointerup', 5, 180, 110);
        await w.settle();
        expect(self.classList.contains('dragging')).toBe(false);
        expect(self.style.translate).toBe('');
        expect(w.root().querySelector('.stage')!.getAttribute('data-corner')).toBe('tl');
    });

    it('a tap on the bare stage closes the open panel; a tap on a button does not', async () => {
        const w = await callWindow('native');
        await w.connected();
        w.root().querySelector<HTMLButtonElement>('[data-action=settings]')!.click();
        await w.settle();
        expect(w.root().querySelector('.panel')).not.toBeNull();
        w.root().querySelector('.panel')!.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
        await w.settle();
        expect(w.root().querySelector('.panel')).not.toBeNull();
        w.root().querySelector('.band')!.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
        await w.settle();
        expect(w.root().querySelector('.panel')).toBeNull();
        // With no panel, a tap on the stage changes nothing.
        w.root().querySelector('.band')!.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
        await w.settle();
        expect(w.root().querySelector('.panel')).toBeNull();
    });

    it('the security panel: a verdict for each kind of key, none without OMEMO', async () => {
        const w = await callWindow('native');
        await w.connected();
        const security = async (encryption: string, trust: string) => {
            w.transport.event('calls', 'Security', {
                acc: CALL_ACC,
                sid: 's',
                encryption,
                trust,
                dtls_local: 'AB',
                dtls_remote: 'CD',
                sas_emoji: ['🐶', '🐱', '🦁', '🐎', '🦄', '🐷', '🐘'],
                sas_names: ['Dog', 'Cat', 'Lion', 'Horse', 'Unicorn', 'Pig', 'Elephant'],
            });
            await w.settle();
            if (!w.root().querySelector('.panel--keys')) {
                w.root().querySelector<HTMLButtonElement>('.keys')!.click();
                await w.settle();
            }
            return w.root().querySelector('.panel--keys')!;
        };
        let panel = await security('omemo', 'undecided');
        expect(panel.querySelector('.verdict--unverified')!.textContent).toContain('Encrypted; the OMEMO key is not verified yet');
        panel = await security('omemo', 'untrusted');
        expect(panel.querySelector('.verdict--untrusted')!.textContent).toContain('Encrypted; the OMEMO key is untrusted');
        panel = await security('omemo', '');
        expect(panel.querySelector('.verdict--untrusted')!.textContent).toContain('Encrypted; the OMEMO key is of unknown trust');
        panel = await security('none', '');
        expect(panel.querySelector('.verdict')).toBeNull();
        expect(panel.querySelectorAll('.sas span')).toHaveLength(7);
    });
});
