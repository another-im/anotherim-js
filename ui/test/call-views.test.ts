// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import type { MediaEngine } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { callDevices } from '../src/state/call-devices.js';
import { AimAudioLevelRow } from '../src/views/audio-level-row.js';
import { AimCallCard, usePlayback } from '../src/views/call-card.js';
import { AimCallNotice } from '../src/views/call-notice.js';
import { callWindowStatus, type AimCallView } from '../src/views/call-view.js';
import type { AimCallHost } from '../src/views/incoming-call.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { dispatchShortcut } from '../src/views/shortcuts.js';
import '../src/views/incoming-call.js';
import '../src/views/overlays.js';
import { FakeTransport, flush } from './fake-transport.js';

/*
 * The call views mounted under happy-dom: the device row, the card's new
 * buttons, the incoming-call dialog, the call view as a sheet, and the chat
 * notice -- driven through a store over a fake transport, so what is asserted
 * is the frames a press sends.
 */

const ACC = 'ann@example.test';

async function mount<T extends HTMLElement>(el: T): Promise<T> {
    document.body.appendChild(el);
    await (el as HTMLElement & { updateComplete?: Promise<unknown> }).updateComplete;
    return el;
}

const text = (el: Element) => el.shadowRoot?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

/** Answers what `Store.begin` and the device reads ask. */
class BootTransport extends FakeTransport {
    constructor(private readonly engine: MediaEngine) {
        super();
    }
    override send(frame: OutboundFrame) {
        super.send(frame);
        const [module, method, , token] = frame as [string, string, Record<string, JsonValue>, number | undefined];
        if (token === undefined) return;
        const answers: Record<string, JsonValue> = {
            'storage.status': 'plaintext',
            'audio.engine': this.engine,
            'account.list': [ACC],
            'audio.enumerate_devices': {
                capture: [{ id: 'hw:1', name: 'USB headset', default: false }],
                playback: [{ id: 'hw:2', name: 'Speakers', default: true }],
            },
            'video.enumerate_cameras': [{ id: '/dev/video0', name: 'Integrated Camera', facing: 0 }],
            'audio.get_volume': 0.8,
            // Whom the store may ring: the list says these two can take a call.
            'chatlist.get': [
                { jid: 'pavel@example.test', name: 'Pavel', source: 'roster', last_activity: 1, callable: true },
                { jid: 'p@x', name: 'P', source: 'roster', last_activity: 0, callable: true },
            ],
        };
        const key = `${module}.${method}`;
        const value = key in answers ? answers[key]! : key.endsWith('.list') || key.endsWith('.get') ? [] : '';
        queueMicrotask(() => this.deliver(['result', token, value]));
    }
}

async function booted(engine: MediaEngine = 'native') {
    const transport = new BootTransport(engine);
    const backend = new Backend(transport, { timeoutMs: 1000 });
    const store = new Store(backend);
    await backend.start();
    await store.begin();
    return { transport, store };
}

afterEach(() => {
    document.body.replaceChildren();
    usePlayback(null);
});

describe('<aim-audio-level-row>', () => {
    it('lists "System default" first and marks the chosen device', async () => {
        const el = await mount(new AimAudioLevelRow());
        el.label = 'Microphone';
        el.devices = [
            { id: 'a', name: 'Headset' },
            { id: 'b', name: 'Built-in' },
        ];
        el.deviceId = 'b';
        await el.updateComplete;
        const opts = [...el.shadowRoot!.querySelectorAll('option')];
        expect(opts.map((o) => [o.value, o.textContent?.trim(), o.selected])).toEqual([
            ['', 'System default', false],
            ['a', 'Headset', false],
            ['b', 'Built-in', true],
        ]);
    });

    it('keeps a remembered device that has gone, rather than claiming the default', async () => {
        const el = await mount(new AimAudioLevelRow());
        el.deviceId = 'gone';
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector<HTMLSelectElement>('select')!.value).toBe('gone');
    });

    it('reports a pick, a level and a mute, and changes nothing itself', async () => {
        const el = await mount(new AimAudioLevelRow());
        el.label = 'Speaker';
        el.devices = [{ id: 'a', name: 'Headset' }];
        await el.updateComplete;
        const seen: string[] = [];
        el.addEventListener('device-picked', (e) => seen.push(`device ${(e as CustomEvent).detail.id}`));
        el.addEventListener('volume-picked', (e) => seen.push(`volume ${(e as CustomEvent).detail.volume}`));
        el.addEventListener('mute-toggled', (e) => seen.push(`mute ${(e as CustomEvent).detail.muted}`));
        const select = el.shadowRoot!.querySelector('select')!;
        select.value = 'a';
        select.dispatchEvent(new Event('change'));
        const range = el.shadowRoot!.querySelector<HTMLInputElement>('input[type=range]')!;
        range.value = '0.25';
        range.dispatchEvent(new Event('input'));
        el.shadowRoot!.querySelector<HTMLButtonElement>('.mute')!.click();
        expect(seen).toEqual(['device a', 'volume 0.25', 'mute true']);
        expect(el.muted).toBe(false);
    });

    it('drops the slider and the picker where they would do nothing', async () => {
        const el = await mount(new AimAudioLevelRow());
        el.adjustable = false;
        el.pickable = false;
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('input[type=range]')).toBeNull();
        expect(el.shadowRoot!.querySelector('select')).toBeNull();
        expect(el.shadowRoot!.querySelector('.mute')).not.toBeNull();
    });
});

describe('<aim-call-card>, the parts calls added', () => {
    it('draws the lock as an icon, not an emoji', async () => {
        const el = await mount(new AimCallCard());
        el.callState = 'active';
        el.encryption = 'omemo';
        el.trust = 'trusted';
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.lock svg')?.getAttribute('data-icon')).toBe('lock');
        expect(el.shadowRoot!.querySelector('.lock')!.textContent!.trim()).toBe('');
    });

    it('draws the SAS emoji while the call is up, with the names to read aloud in the title', async () => {
        const el = await mount(new AimCallCard());
        el.peer = 'pavel@another.im';
        el.callState = 'active';
        el.sas = [
            { emoji: '\u{1F436}', name: 'Dog' },
            { emoji: '\u{1F4CC}', name: 'Pin' },
        ];
        await el.updateComplete;
        const sas = el.shadowRoot!.querySelector('.sas')!;
        expect(sas.textContent!.replace(/\s+/g, '')).toBe('\u{1F436}\u{1F4CC}');
        expect(sas.getAttribute('title')).toBe('Compare with pavel: Dog, Pin');
        el.callState = 'ended';
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.sas')).toBeNull();
    });

    it('offers "Call again" once the call is over, to a peer who can take one', async () => {
        for (const state of ['ended', 'failed'] as const) {
            const el = await mount(new AimCallCard());
            el.callState = state;
            await el.updateComplete;
            // Until the view says the peer is callable, there is nothing to press.
            expect(el.shadowRoot!.querySelector('.action--again')).toBeNull();
            el.callable = true;
            await el.updateComplete;
            let action = '';
            el.addEventListener('call-action', (e) => (action = (e as CustomEvent).detail.action));
            el.shadowRoot!.querySelector<HTMLButtonElement>('.action--again')!.click();
            expect(action).toBe('again');
            el.remove();
        }
    });

    it('opens the call view from a call that is up, not from one ringing at us', async () => {
        const el = await mount(new AimCallCard());
        el.callState = 'active';
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.action--expand')).not.toBeNull();
        el.callState = 'ringing';
        el.direction = 'incoming';
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.action--expand')).toBeNull();
    });

    it("plays the peer at the speaker's volume, and follows it", async () => {
        let volume = 0.4;
        const fns = new Set<() => void>();
        usePlayback({ playback: () => ({ volume, sinkId: '' }), subscribe: (fn) => (fns.add(fn), () => fns.delete(fn)) });
        const el = await mount(new AimCallCard());
        el.callState = 'active';
        await el.updateComplete;
        const audio = el.shadowRoot!.querySelector('audio')!;
        expect(audio.volume).toBe(0.4);
        volume = 0;
        for (const fn of fns) fn();
        expect(audio.volume).toBe(0);
    });
});

describe('the incoming-call dialog', () => {
    async function host(engine: MediaEngine = 'native') {
        const b = await booted(engine);
        const el = document.createElement('aim-call-host') as AimCallHost;
        el.store = b.store;
        await mount(el);
        return { ...b, el };
    }

    it('shows one dialog per ringing call, video named, on top of everything', async () => {
        const { transport, el } = await host();
        transport.event('calls', 'Incoming', { acc: ACC, sid: 'a', from: 'pavel@example.test', video: '1' });
        transport.event('calls', 'Incoming', { acc: ACC, sid: 'b', from: 'mari@example.test', video: false });
        await el.updateComplete;
        const dialogs = [...el.shadowRoot!.querySelectorAll('.dialog')];
        expect(dialogs.map((d) => d.textContent!.replace(/\s+/g, ' ').trim())).toEqual([
            expect.stringContaining('Incoming video call from pavel@example.test'),
            expect.stringContaining('Incoming call from mari@example.test'),
        ]);
        expect(el.shadowRoot!.activeElement).toBe(dialogs[1]);
    });

    it('answers, and hands over to the call view', async () => {
        const { transport, store, el } = await host();
        transport.event('calls', 'Incoming', { acc: ACC, sid: 'a', from: 'p@x', video: false });
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('.answer')!.click();
        await el.updateComplete;
        expect(transport.calls('calls', 'accept').map(([a]) => a)).toEqual([{ acc: ACC, sid: 'a' }]);
        expect(store.ui.state.sheets.map((s) => [s.kind, s.props])).toEqual([['call', { sid: 'a' }]]);
        expect(el.shadowRoot!.querySelector('.dialog')).toBeNull();
    });

    it('declines on the button and on Esc, and goes by itself', async () => {
        const { transport, el } = await host();
        transport.event('calls', 'Incoming', { acc: ACC, sid: 'a', from: 'p@x', video: false });
        transport.event('calls', 'Incoming', { acc: ACC, sid: 'b', from: 'q@x', video: false });
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('.dialog[data-sid=a] .decline')!.click();
        await el.updateComplete;
        const b = el.shadowRoot!.querySelector<HTMLElement>('.dialog')!;
        b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
        await el.updateComplete;
        expect(transport.calls('calls', 'reject').map(([a]) => a)).toEqual([
            { acc: ACC, sid: 'a', reason: 'decline' },
            { acc: ACC, sid: 'b', reason: 'decline' },
        ]);
        expect(el.shadowRoot!.querySelector('.dialog')).toBeNull();
    });

    it('declines the newest on a window-wide Esc, and lets Esc through when nothing rings', async () => {
        const { transport, store, el } = await host();
        const esc = () => new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
        expect(dispatchShortcut(esc(), store)).toBe(false);
        transport.event('calls', 'Incoming', { acc: ACC, sid: 'a', from: 'p@x', video: false });
        transport.event('calls', 'Incoming', { acc: ACC, sid: 'b', from: 'q@x', video: false });
        await el.updateComplete;
        expect(dispatchShortcut(esc(), store)).toBe(true);
        expect(transport.calls('calls', 'reject').map(([a]) => a.sid)).toEqual(['b']);
    });

    it('does nothing on a click that missed the card', async () => {
        const { transport, el } = await host();
        transport.event('calls', 'Incoming', { acc: ACC, sid: 'a', from: 'p@x', video: false });
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLElement>('.scrim')!.click();
        expect(transport.calls('calls', 'reject')).toEqual([]);
    });
});

describe('the call view', () => {
    it("names the states as CallWindow.qml does", () => {
        const at = (state: Parameters<typeof callWindowStatus>[0]['state'], direction: 'incoming' | 'outgoing' = 'outgoing') =>
            callWindowStatus({ state, direction, startedAt: 0 });
        expect(at('calling')).toBe('Calling…');
        expect(at('ringing')).toBe('Ringing…');
        expect(at('ringing', 'incoming')).toBe('Incoming call');
        expect(at('connecting')).toBe('Connecting…');
        expect(at('active')).toBe('Connected');
        expect(at('ended')).toBe('Call ended');
        expect(at('failed')).toBe('Call failed');
        expect(callWindowStatus({ state: 'active', direction: 'outgoing', startedAt: 1000 }, 66_000)).toBe('Connected · 1:05');
    });

    async function view(engine: MediaEngine = 'native') {
        const b = await booted(engine);
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = b.store;
        await mount(overlays);
        b.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        b.store.callAction('s', 'expand');
        await overlays.updateComplete;
        const sheet = overlays.shadowRoot!.querySelector('[data-kind=call] aim-sheet')!;
        const el = sheet.querySelector('aim-call-view') as AimCallView;
        await el.updateComplete;
        await flush();
        await el.updateComplete;
        return { ...b, overlays, sheet, el };
    }

    it('opens as a sheet named after the peer, with the devices the backend has', async () => {
        const { sheet, el } = await view();
        expect(sheet.getAttribute('heading')).toBe('Call — pavel@example.test');
        expect(text(el)).toContain('Calling…');
        const rows = [...el.shadowRoot!.querySelectorAll('aim-audio-level-row')];
        expect(rows.map((r) => r.label)).toEqual(['Microphone', 'Speaker', 'Camera']);
        expect(rows[0]!.devices).toEqual([{ id: 'hw:1', name: 'USB headset' }]);
        expect(rows[1]!.volume).toBe(0.8);
    });

    it('sends what the rows pick, as AudioDevices does', async () => {
        const { transport, el } = await view();
        const [mic, speaker, camera] = [...el.shadowRoot!.querySelectorAll('aim-audio-level-row')];
        transport.sent = [];
        mic!.dispatchEvent(new CustomEvent('device-picked', { detail: { id: 'hw:1' } }));
        speaker!.dispatchEvent(new CustomEvent('volume-picked', { detail: { volume: 0.5 } }));
        speaker!.dispatchEvent(new CustomEvent('mute-toggled', { detail: { muted: true } }));
        mic!.dispatchEvent(new CustomEvent('mute-toggled', { detail: { muted: true } }));
        camera!.dispatchEvent(new CustomEvent('device-picked', { detail: { id: '' } }));
        expect(transport.sent).toEqual([
            ['audio', 'set_preferred_device', { kind: 'capture', id: 'hw:1' }],
            ['audio', 'set_volume', { kind: 'playback', volume: 0.5 }],
            ['audio', 'set_volume', { kind: 'playback', volume: 0 }],
            ['audio', 'set_volume', { kind: 'capture', volume: 0 }],
            ['video', 'set_preferred_camera', { id: '' }],
        ]);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('aim-audio-level-row')!.muted).toBe(true);
    });

    /**
     * The view on its own, for pressing its buttons: under happy-dom a click
     * in slotted content reaches `<aim-sheet>`'s scrim handler, which a real
     * engine stops at the card.
     */
    async function bare() {
        const b = await booted('native');
        b.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        const el = document.createElement('aim-call-view') as AimCallView;
        el.store = b.store;
        el.sid = 's';
        await mount(el);
        await flush();
        await el.updateComplete;
        return { ...b, el };
    }

    it('hangs up from its button, and offers "Call again" and Close once over', async () => {
        const { transport, store, el } = await bare();
        el.shadowRoot!.querySelector<HTMLButtonElement>('[data-action=hangup]')!.click();
        expect(transport.calls('calls', 'hangup').map(([a]) => a)).toEqual([{ acc: ACC, sid: 's', reason: 'success' }]);
        await el.updateComplete;
        expect(text(el)).toContain('Call ended');
        expect(el.shadowRoot!.querySelector('aim-audio-level-row')).toBeNull();
        const actions = [...el.shadowRoot!.querySelectorAll<HTMLElement>('.cbtn')].map((b) => b.dataset.action);
        expect(actions).toEqual(['again', 'dismiss']);
        void store;
    });

    // The peer's entry moving to not callable (they went offline, which is
    // often why the call is over) takes "Call again" away; the list saying
    // so again brings it back.
    it('offers "Call again" only while the list says the peer can take one', async () => {
        const { transport, el } = await bare();
        el.shadowRoot!.querySelector<HTMLButtonElement>('[data-action=hangup]')!.click();
        await el.updateComplete;
        const actions = () => [...el.shadowRoot!.querySelectorAll<HTMLElement>('.cbtn')].map((b) => b.dataset.action);
        expect(actions()).toEqual(['again', 'dismiss']);
        const pavel = { jid: 'pavel@example.test', name: 'Pavel', source: 'roster', last_activity: 1 };
        transport.event('chatlist', 'Item', { acc: ACC, item: { ...pavel, callable: false } });
        await flush();
        await el.updateComplete;
        expect(actions()).toEqual(['dismiss']);
        transport.event('chatlist', 'Item', { acc: ACC, item: { ...pavel, callable: true } });
        await flush();
        await el.updateComplete;
        expect(actions()).toEqual(['again', 'dismiss']);
    });

    it('closes when its call goes, and dismisses a finished call on Esc', async () => {
        const { store, overlays, sheet } = await view();
        store.callAction('s', 'hangup');
        await flush();
        sheet.shadowRoot!.querySelector<HTMLElement>('.card')!.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }),
        );
        await overlays.updateComplete;
        await flush();
        expect(store.state.calls['s']).toBeUndefined();
        expect(store.ui.state.sheets).toEqual([]);
    });

    it('shows the failure reason in red and keeps the peer in the heading', async () => {
        const { transport, el } = await view();
        transport.event('calls', 'Failed', { acc: ACC, sid: 's', reason: 'Microphone access is off for another.im.' });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.why--failed')?.textContent).toBe('Microphone access is off for another.im.');
    });

    it('mirrors the self-view', async () => {
        const { el } = await view();
        const styles = [(el.constructor as typeof AimCallView).styles].flat(3) as Array<{ cssText: string }>;
        expect(styles.map((s) => s.cssText).join('')).toMatch(/\.self \{[\s\S]*?transform: scaleX\(-1\);/);
    });

    it('where the browser owns the media, has no microphone gain and asks the backend nothing', async () => {
        vi.stubGlobal('navigator', { ...navigator, mediaDevices: undefined });
        const { transport, el } = await view('remote');
        expect(transport.calls('audio', 'enumerate_devices')).toEqual([]);
        const mic = el.shadowRoot!.querySelector('aim-audio-level-row')!;
        expect(mic.adjustable).toBe(false);
        vi.unstubAllGlobals();
    });
});

describe('<aim-call-notice>', () => {
    it('takes no room while there is nothing to say', async () => {
        const el = await mount(new AimCallNotice());
        expect(el.shadowRoot!.querySelector('button')).toBeNull();
    });

    it('says why, and is tapped away', async () => {
        const el = await mount(new AimCallNotice());
        el.text = 'not connected';
        el.acc = ACC;
        el.jid = 'p@x';
        await el.updateComplete;
        let detail: unknown = null;
        el.addEventListener('dismiss-call-notice', (e) => (detail = (e as CustomEvent).detail));
        expect(text(el)).toBe('not connected');
        el.shadowRoot!.querySelector('button')!.click();
        expect(detail).toEqual({ acc: ACC, jid: 'p@x' });
    });

    it('is fed from the store: a refused start, then gone once dismissed', async () => {
        const { transport, store } = await booted();
        transport.send = function (frame: OutboundFrame) {
            FakeTransport.prototype.send.call(this, frame);
            if (frame[1] === 'start') queueMicrotask(() => this.deliver(['error', frame[3]!, 'not connected']));
        };
        store.startCall('p@x');
        await flush();
        expect(store.state.callNotices).toEqual({ [`${ACC}\np@x`]: 'not connected' });
        store.dismissCallNotice(ACC, 'p@x');
        expect(store.state.callNotices).toEqual({});
        void callDevices;
    });
});
