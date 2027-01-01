// @vitest-environment happy-dom
import { html } from 'lit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import type { MediaEngine } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { sasWeak } from '../src/state/calls.js';
import { browserFacing, callDevices, cameraFacing, selfMirror } from '../src/state/call-devices.js';
import { AimAudioLevelRow } from '../src/views/audio-level-row.js';
import { AimCallNotice } from '../src/views/call-notice.js';
import { AimCallView, callWindowStatus, selfView } from '../src/views/call-view.js';
import { installNativeCalls } from '../src/state/native-calls.js';
import { fakeAndroidShell } from './android-shell-fake.js';
import { androidCallbacks } from '../src/state/android-shell.js';
import { useFrameSource } from '../src/protocol/video-frames.js';
import { AimCallDock, failureText, stripStatus } from '../src/views/call-dock.js';
import { callSinks, sinkSids } from '../src/views/call-media.js';
import type { AimCallTile } from '../src/views/call-tile.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { deepActiveElement, type AimSheet } from '../src/views/sheet.js';
import { registerSheet } from '../src/views/sheets/registry.js';
import '../src/views/calls.js';
import '../src/views/call-dock.js';
import '../src/views/overlays.js';
import { FakeTransport, flush } from './fake-transport.js';
import { WAIT } from './timing.js';

/** Some other sheet, for the call to be put under and restored over. */
registerSheet('other', () => html`<aim-sheet heading="Other"></aim-sheet>`);

/*
 * The call views mounted under happy-dom: the device row, the call as a
 * sheet in the shared chrome, the dock's strip a minimized call collapses
 * into (and the media that keeps playing under it), and the chat notice --
 * driven through a store over a fake transport, so what is asserted is the
 * frames a press sends.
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
    /** What `account.list` answers; a test adds one and emits `Added`. */
    accounts = [ACC];
    /** What `calls status` answers: '' (an older backend) unless a test sets it. */
    status: JsonValue = '';
    /** What `roster get` answers: nobody unless a test sets it. */
    roster: JsonValue = [];
    constructor(private readonly engine: MediaEngine) {
        super();
    }
    override send(frame: OutboundFrame) {
        super.send(frame);
        const [module, method, args, token] = frame as [string, string, Record<string, JsonValue>, number | undefined];
        if (token === undefined) return;
        // A Telegram gateway's domain, as its disco#info names it (state/gateway-chat.ts).
        if (module === 'disco' && method === 'info' && args?.jid === 'telegram.example.test') {
            queueMicrotask(() => this.deliver(['result', token, { identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }], features: [] }]));
            return;
        }
        const answers: Record<string, JsonValue> = {
            // The gateway is our server's (state/gateways.ts).
            'search.services': [{ jid: 'telegram.example.test', name: 'Telegram', category: 'gateway', type: 'telegram', features: [], identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }] }],
            'storage.status': 'plaintext',
            'audio.engine': this.engine,
            'account.list': this.accounts,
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
                // A stranger calling themselves after a contact (state/stranger-name.ts).
                { jid: 'mallory@evil.test', name: 'Pavel', name_source: 'carried', source: 'free', last_activity: 0, callable: true },
            ],
        };
        const key = `${module}.${method}`;
        if (key === 'calls.status') answers[key] = this.status;
        if (key === 'roster.get') answers[key] = this.roster;
        const value = key in answers ? answers[key]! : key.endsWith('.list') || key.endsWith('.get') ? [] : '';
        queueMicrotask(() => this.deliver(['result', token, value]));
    }
}

async function booted(engine: MediaEngine = 'native', roster: JsonValue = []) {
    const transport = new BootTransport(engine);
    transport.roster = roster;
    const backend = new Backend(transport, { timeoutMs: 1000 });
    const store = new Store(backend);
    await backend.start();
    await store.begin();
    return { transport, store };
}

afterEach(() => {
    document.body.replaceChildren();
    vi.useRealTimers();
});

/** What was sent, but the setting a mute keeps the gain in (test/mute-ends-with-call.test.ts). */
const heard = (t: { sent: OutboundFrame[] }) => t.sent.filter((f) => f[0] !== 'setting');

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

/**
 * The window as the shell mounts it for a call: the dock above the panes
 * and the overlays the sheets are drawn in, over one booted store.
 */
async function window_(engine: MediaEngine = 'native', roster: JsonValue = []) {
    const b = await booted(engine, roster);
    const dock = document.createElement('aim-call-dock') as AimCallDock;
    dock.store = b.store;
    await mount(dock);
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = b.store;
    await mount(overlays);
    // Under fake timers `flush` (a setTimeout) would wait for ever: the clock is moved instead.
    const settle = async () => {
        await dock.updateComplete;
        await overlays.updateComplete;
        if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(1);
        else await flush();
        await dock.updateComplete;
        await overlays.updateComplete;
    };
    const sheet = () => overlays.shadowRoot!.querySelector<AimSheet>('[data-kind=call] aim-sheet');
    const view = () => sheet()?.querySelector('aim-call-view') as AimCallView | null;
    const strips = () => [...dock.shadowRoot!.querySelectorAll<HTMLElement>('.strip')];
    const strip = (sid: string) => dock.shadowRoot!.querySelector<HTMLElement>(`.strip[data-sid="${sid}"]`);
    const esc = (target: Element) =>
        target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
    return { ...b, dock, overlays, settle, sheet, view, strips, strip, esc };
}

describe('the call sheet', () => {
    it('names the states as CallWindow.qml does', () => {
        const at = (state: Parameters<typeof callWindowStatus>[0]['state'], direction: 'incoming' | 'outgoing' = 'outgoing') =>
            callWindowStatus({ state, direction, startedAt: 0 });
        expect(at('calling')).toBe('Calling…');
        expect(at('ringing')).toBe('Ringing…');
        expect(at('ringing', 'incoming')).toBe('Incoming call');
        expect(callWindowStatus({ state: 'ringing', direction: 'incoming', startedAt: 0, video: true })).toBe('Incoming video call');
        expect(at('connecting')).toBe('Connecting…');
        expect(at('active')).toBe('Connected');
        expect(at('ended')).toBe('Call ended');
        // A call that never happened says how it ended (<Ended> -outcome).
        const over = (outcome: string) => callWindowStatus({ state: 'ended', direction: 'outgoing', startedAt: 0, outcome });
        expect(over('declined')).toBe('Declined');
        expect(over('unanswered')).toBe('No answer');
        expect(over('missed')).toBe('Missed call');
        expect(over('other_device')).toBe('Answered on another device');
        expect(over('ended')).toBe('Call ended');
        expect(at('failed')).toBe('Call failed');
        expect(callWindowStatus({ state: 'active', direction: 'outgoing', startedAt: 1000 }, 66_000)).toBe('Connected · 1:05');
    });

    it('opens by itself for a call we place, in the shared sheet chrome, named after the peer', async () => {
        const w = await window_();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        await w.settle();
        const sheet = w.sheet()!;
        expect(sheet).not.toBeNull();
        expect(w.store.ui.state.sheets.map((s) => [s.kind, s.props])).toEqual([['call', { sid: 's' }]]);
        expect(sheet.getAttribute('heading')).toBe('Call — Pavel');
        // The frame every other dialog has: the card over the scrim, with its header.
        const card = sheet.shadowRoot!.querySelector('.card')!;
        expect(card.getAttribute('role')).toBe('dialog');
        expect(card.getAttribute('aria-modal')).toBe('true');
        expect(sheet.shadowRoot!.querySelector('header h2')!.textContent).toBe('Call — Pavel');
        // Its one button puts the call aside rather than closing anything.
        const x = sheet.shadowRoot!.querySelector<HTMLButtonElement>('header button.x')!;
        expect(x.title).toBe('Minimize');
        expect(x.querySelector('svg')?.getAttribute('data-icon')).toBe('keyboardArrowDown');
        expect(text(w.view()!)).toContain('Calling…');
        // No strip while the sheet shows the call.
        expect(w.strips()).toEqual([]);
        expect(w.dock.hasAttribute('quiet')).toBe(true);
    });

    it('has the devices the backend has, and sends what the rows pick, as AudioDevices does', async () => {
        const w = await window_();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        await w.settle();
        const el = w.view()!;
        await el.updateComplete;
        // The devices are in the settings panel, behind the gear.
        expect(el.shadowRoot!.querySelector('aim-audio-level-row')).toBeNull();
        el.shadowRoot!.querySelector<HTMLButtonElement>('[data-action=settings]')!.click();
        // Opening the panel reads the devices again (their names may be new).
        await w.settle();
        await el.updateComplete;
        const rows = [...el.shadowRoot!.querySelectorAll('aim-audio-level-row')];
        expect(rows.map((r) => r.label)).toEqual(['Microphone', 'Speaker', 'Camera']);
        expect(rows[0]!.devices).toEqual([{ id: 'hw:1', name: 'USB headset' }]);
        expect(rows[1]!.volume).toBe(0.8);
        const [mic, speaker, camera] = rows;
        w.transport.sent = [];
        mic!.dispatchEvent(new CustomEvent('device-picked', { detail: { id: 'hw:1' } }));
        speaker!.dispatchEvent(new CustomEvent('volume-picked', { detail: { volume: 0.5 } }));
        speaker!.dispatchEvent(new CustomEvent('mute-toggled', { detail: { muted: true } }));
        mic!.dispatchEvent(new CustomEvent('mute-toggled', { detail: { muted: true } }));
        camera!.dispatchEvent(new CustomEvent('device-picked', { detail: { id: '' } }));
        expect(heard(w.transport)).toEqual([
            ['audio', 'set_preferred_device', { kind: 'capture', id: 'hw:1' }],
            ['audio', 'set_volume', { kind: 'playback', volume: 0.5 }],
            ['audio', 'set_volume', { kind: 'playback', volume: 0 }],
            ['audio', 'set_volume', { kind: 'capture', volume: 0 }],
            ['calls', 'set_mute', { acc: ACC, sid: 's', media: 'audio', on: 1 }, expect.any(Number)],
            ['video', 'set_preferred_camera', { id: '' }],
        ]);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('aim-audio-level-row')!.muted).toBe(true);
    });

    it('Esc minimizes and never hangs up; the strip takes the call', async () => {
        const w = await window_();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        await w.settle();
        w.esc(w.sheet()!.shadowRoot!.querySelector('.card')!);
        await w.settle();
        expect(w.sheet()).toBeNull();
        expect(w.transport.calls('calls', 'hangup')).toEqual([]);
        expect(w.transport.calls('calls', 'reject')).toEqual([]);
        expect(w.store.state.calls['s']?.state).toBe('calling');
        const strip = w.strip('s')!;
        expect(strip).not.toBeNull();
        expect(w.dock.hasAttribute('quiet')).toBe(false);
        expect(strip.querySelector('.name')!.textContent).toBe('Pavel');
        expect(strip.querySelector('.state')!.textContent).toBe('Calling…');
        expect(strip.querySelector('.state')!.getAttribute('role')).toBe('status');
    });

    it('an Esc the sheet did not get (the focus on the body) minimizes the call sheet on top too, and lets Esc through otherwise', async () => {
        const w = await window_();
        const esc = () => new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        let key = esc();
        document.body.dispatchEvent(key);
        expect(key.defaultPrevented).toBe(false);
        w.transport.event('calls', 'Incoming', { acc: ACC, sid: 'a', from: 'p@x', video: false });
        await w.settle();
        key = esc();
        document.body.dispatchEvent(key);
        expect(key.defaultPrevented).toBe(true);
        await w.settle();
        expect(w.sheet()).toBeNull();
        expect(w.transport.calls('calls', 'reject')).toEqual([]);
        expect(w.transport.calls('calls', 'hangup')).toEqual([]);
        expect(w.strip('a')).not.toBeNull();
    });

    it('the header button and a click on the scrim minimize as well', async () => {
        const w = await window_();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        await w.settle();
        w.sheet()!.shadowRoot!.querySelector<HTMLButtonElement>('header button.x')!.click();
        await w.settle();
        expect(w.sheet()).toBeNull();
        expect(w.strip('s')).not.toBeNull();
        w.store.callAction('s', 'expand');
        await w.settle();
        expect(w.sheet()).not.toBeNull();
        w.sheet()!.click();
        await w.settle();
        expect(w.sheet()).toBeNull();
        expect(w.transport.calls('calls', 'hangup')).toEqual([]);
        expect(w.store.state.calls['s']?.state).toBe('calling');
    });

    it('hangs up from its button alone, and offers "Call again" and Close once over', async () => {
        const w = await window_();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        await w.settle();
        const el = w.view()!;
        const actions = () => [...el.shadowRoot!.querySelectorAll<HTMLElement>('.cbtn')].map((b) => b.dataset.action);
        expect(actions()).toEqual(['mute', 'hangup']);
        el.shadowRoot!.querySelector<HTMLButtonElement>('.corner[data-action=settings]')!.click();
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('[data-action=hangup]')!.click();
        expect(w.transport.calls('calls', 'hangup').map(([a]) => a)).toEqual([{ acc: ACC, sid: 's', reason: 'success' }]);
        await w.settle();
        expect(text(el)).toContain('Call ended');
        expect(el.shadowRoot!.querySelector('aim-audio-level-row')).toBeNull();
        expect(actions()).toEqual(['again', 'dismiss']);
    });

    // The peer's entry moving to not callable (they went offline, which is
    // often why the call is over) takes "Call again" away; the list saying
    // so again brings it back.
    it('offers "Call again" only while the list says the peer can take one', async () => {
        const w = await window_();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        await w.settle();
        const el = w.view()!;
        el.shadowRoot!.querySelector<HTMLButtonElement>('[data-action=hangup]')!.click();
        await w.settle();
        const actions = () => [...el.shadowRoot!.querySelectorAll<HTMLElement>('.cbtn')].map((b) => b.dataset.action);
        expect(actions()).toEqual(['again', 'dismiss']);
        const pavel = { jid: 'pavel@example.test', name: 'Pavel', source: 'roster', last_activity: 1 };
        w.transport.event('chatlist', 'Item', { acc: ACC, item: { ...pavel, callable: false } });
        await w.settle();
        expect(actions()).toEqual(['dismiss']);
        w.transport.event('chatlist', 'Item', { acc: ACC, item: { ...pavel, callable: true } });
        await w.settle();
        expect(actions()).toEqual(['again', 'dismiss']);
    });

    it('mutes from its button: the microphone gain where the backend holds the microphone, and the call\'s own mute', async () => {
        const w = await window_();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        await w.settle();
        w.transport.sent = [];
        w.view()!.shadowRoot!.querySelector<HTMLButtonElement>('[data-action=mute]')!.click();
        expect(heard(w.transport)).toEqual([
            ['audio', 'set_volume', { kind: 'capture', volume: 0 }],
            ['calls', 'set_mute', { acc: ACC, sid: 's', media: 'audio', on: 1 }, expect.any(Number)],
        ]);
    });

    it('closes when its call goes, and dismisses a finished call on Esc, strip and all', async () => {
        const w = await window_();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        await w.settle();
        w.store.callAction('s', 'hangup');
        await w.settle();
        w.esc(w.sheet()!.shadowRoot!.querySelector('.card')!);
        await w.settle();
        expect(w.store.state.calls['s']).toBeUndefined();
        expect(w.store.ui.state.sheets).toEqual([]);
        expect(w.strips()).toEqual([]);
        expect(sinkSids()).toEqual([]);
    });

    it('names in its heading a caller with no chat row by the roster, as the call screen does (issue #250)', async () => {
        const w = await window_('native', [{ jid: 'irja@example.test', name: 'Irja', subscription: 'both', groups: [] }]);
        await vi.waitFor(() => expect(w.store.state.roster.length).toBe(1), WAIT);
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'irja@example.test' });
        await w.settle();
        expect(w.sheet()!.getAttribute('heading')).toBe('Call — Irja');
    });

    it('shows the failure reason in red and keeps the peer in the heading', async () => {
        const w = await window_();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        await w.settle();
        w.transport.event('calls', 'Failed', { acc: ACC, sid: 's', reason: 'Microphone access is off for another.im.' });
        await w.settle();
        expect(w.view()!.shadowRoot!.querySelector('.why--failed')?.textContent).toBe('Microphone access is off for another.im.');
        expect(w.sheet()!.getAttribute('heading')).toBe('Call — Pavel');
    });

    it('mirrors the self-view (a front camera\'s, #274)', async () => {
        const w = await window_();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        await w.settle();
        const el = w.view()!;
        const styles = [(el.constructor as typeof AimCallView).styles].flat(3) as Array<{ cssText: string }>;
        expect(styles.map((s) => s.cssText).join('')).toMatch(/\.self\.mirror \{[\s\S]*?transform: scaleX\(-1\);/);
    });

    it('where the browser owns the media, has no microphone gain and asks the backend nothing', async () => {
        vi.stubGlobal('navigator', { ...navigator, mediaDevices: undefined });
        const w = await window_('remote');
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        await w.settle();
        expect(w.transport.calls('audio', 'enumerate_devices')).toEqual([]);
        w.view()!.shadowRoot!.querySelector<HTMLButtonElement>('[data-action=settings]')!.click();
        await w.view()!.updateComplete;
        const mic = w.view()!.shadowRoot!.querySelector('aim-audio-level-row')!;
        expect(mic.adjustable).toBe(false);
        vi.unstubAllGlobals();
    });

    it('moves the focus into the sheet on open and back where it was on minimize', async () => {
        const w = await window_();
        const before = document.createElement('button');
        document.body.append(before);
        before.focus();
        expect(deepActiveElement()).toBe(before);
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        await w.settle();
        expect(deepActiveElement()).toBe(w.sheet()!.shadowRoot!.querySelector('.card'));
        w.esc(w.sheet()!.shadowRoot!.querySelector('.card')!);
        await w.settle();
        expect(deepActiveElement()).toBe(before);
    });
});

describe('a call ringing at us', () => {
    // Issue #250 K205: a caller with no chat row was titled by their raw address.
    it('names a caller with no chat row by the roster, the address only on hover', async () => {
        const w = await window_();
        w.store.state.roster = [...w.store.state.roster, { jid: 'olga@example.test', name: 'Olga', subscription: 'both', approved: true, groups: [] } as never];
        w.transport.event('calls', 'Incoming', { acc: ACC, sid: 'o', from: 'olga@example.test', video: '' });
        await w.settle();
        const el = w.view()!;
        expect(el.shadowRoot!.querySelector('.peer')!.textContent).toBe('Olga');
        expect(el.shadowRoot!.querySelector('.peer')!.getAttribute('title')).toBe('olga@example.test');
    });

    it('opens as the same sheet, says who and whether video, and the account when there are several', async () => {
        const w = await window_();
        w.transport.accounts = [ACC, 'other@example.test'];
        w.transport.event('account', 'Added', { acc: 'other@example.test' });
        await w.settle();
        w.transport.event('calls', 'Incoming', { acc: ACC, sid: 'a', from: 'pavel@example.test', video: '1' });
        await w.settle();
        const el = w.view()!;
        expect(w.sheet()!.getAttribute('heading')).toBe('Call — Pavel');
        // The name the list has for the peer, the JID on hover.
        // The name, and under it the status line every phase has.
        expect(el.shadowRoot!.querySelector('.peer')!.textContent).toBe('Pavel');
        expect(el.shadowRoot!.querySelector('.band .status')!.textContent).toBe('Incoming video call');
        expect(el.shadowRoot!.querySelector('.peer')!.getAttribute('title')).toBe('pavel@example.test');
        expect(text(el)).toContain(`to ${ACC}`);
        // Nothing to set up before answering: Decline and Answer alone (red left, green right, as Android's), no device rows.
        expect([...el.shadowRoot!.querySelectorAll<HTMLElement>('.cbtn')].map((b) => b.dataset.action)).toEqual(['reject', 'accept']);
        expect(el.shadowRoot!.querySelector('aim-audio-level-row')).toBeNull();
    });

    it('answers from the sheet, which stays up as the call connects', async () => {
        const w = await window_();
        w.transport.event('calls', 'Incoming', { acc: ACC, sid: 'a', from: 'p@x', video: false });
        await w.settle();
        w.view()!.shadowRoot!.querySelector<HTMLButtonElement>('[data-action=accept]')!.click();
        await w.settle();
        expect(w.transport.calls('calls', 'accept').map(([a]) => a)).toEqual([{ acc: ACC, sid: 'a' }]);
        expect(w.store.state.calls['a']?.state).toBe('connecting');
        expect(w.sheet()).not.toBeNull();
        expect(text(w.view()!)).toContain('Connecting…');
    });

    it('declines from the sheet, and the sheet goes with the call', async () => {
        const w = await window_();
        vi.useFakeTimers();
        w.transport.event('calls', 'Incoming', { acc: ACC, sid: 'a', from: 'p@x', video: false });
        await w.settle();
        w.view()!.shadowRoot!.querySelector<HTMLButtonElement>('[data-action=reject]')!.click();
        await w.settle();
        expect(w.transport.calls('calls', 'reject').map(([a]) => a)).toEqual([{ acc: ACC, sid: 'a', reason: 'decline' }]);
        expect(text(w.view()!)).toContain('Call ended');
        await vi.advanceTimersByTimeAsync(AimCallDock.DISMISS_DELAY);
        await w.settle();
        expect(w.store.state.calls['a']).toBeUndefined();
        expect(w.sheet()).toBeNull();
        expect(w.strips()).toEqual([]);
    });

    it('minimized, shows Answer and Decline on the strip, which act', async () => {
        const w = await window_();
        w.transport.event('calls', 'Incoming', { acc: ACC, sid: 'a', from: 'pavel@example.test', video: false });
        w.transport.event('calls', 'Incoming', { acc: ACC, sid: 'b', from: 'q@x', video: false });
        await w.settle();
        // Two sheets, one per call; Esc on the top one puts it aside, then the next.
        expect(w.store.ui.state.sheets.map((s) => s.props.sid)).toEqual(['a', 'b']);
        w.esc(w.sheet()!.shadowRoot!.querySelector('.card')!);
        await w.settle();
        w.esc(w.sheet()!.shadowRoot!.querySelector('.card')!);
        await w.settle();
        expect(w.strips().map((s) => s.dataset.sid)).toEqual(['a', 'b']);
        const a = w.strip('a')!;
        expect(a.querySelector('.state')!.textContent).toBe('Incoming call');
        expect([...a.querySelectorAll<HTMLElement>('.quick button')].map((b) => [b.dataset.action, b.title])).toEqual([
            ['accept', 'Answer'],
            ['reject', 'Decline'],
        ]);
        a.querySelector<HTMLButtonElement>('[data-action=accept]')!.click();
        w.strip('b')!.querySelector<HTMLButtonElement>('[data-action=reject]')!.click();
        await w.settle();
        expect(w.transport.calls('calls', 'accept').map(([x]) => x)).toEqual([{ acc: ACC, sid: 'a' }]);
        expect(w.transport.calls('calls', 'reject').map(([x]) => x)).toEqual([{ acc: ACC, sid: 'b', reason: 'decline' }]);
        // Answered in place: the strip goes on with the call, the sheet stays put aside.
        expect(w.sheet()).toBeNull();
        expect(w.strip('a')!.querySelector('.state')!.textContent).toBe('Connecting…');
        expect([...w.strip('a')!.querySelectorAll<HTMLElement>('.quick button')].map((b) => b.dataset.action)).toEqual(['mute', 'hangup']);
        expect(w.strip('b')!.querySelector('.state')!.textContent).toBe('Call ended');
        expect(w.strip('b')!.classList.contains('strip--over')).toBe(true);
    });
});

describe('the strip', () => {
    it('names the states, the failure by its reason', () => {
        const at = (state: Parameters<typeof stripStatus>[0]['state'], over: Partial<Parameters<typeof stripStatus>[0]> = {}) =>
            stripStatus({ state, direction: 'outgoing', endedReason: '', ...over });
        expect(at('calling')).toBe('Calling…');
        expect(at('ringing')).toBe('Ringing…');
        expect(at('ringing', { direction: 'incoming' })).toBe('Incoming call');
        expect(at('connecting')).toBe('Connecting…');
        expect(at('active')).toBe('Connected');
        expect(at('ended')).toBe('Call ended');
        expect(at('ended', { outcome: 'unanswered' })).toBe('No answer');
        expect(at('ringing', { direction: 'incoming', video: true })).toBe('Incoming video call');
        expect(at('failed')).toBe('Call failed');
        expect(at('failed', { endedReason: 'busy' })).toBe('busy');
        // ice_relay_only with no TURN relay on the server (libtacky 1.2.13).
        expect(at('failed', { endedReason: 'relay-unavailable' })).toBe("Can't call: your server has no relay");
    });

    it('keeps the same media elements through minimize and restore, parked in the dock meanwhile', async () => {
        const w = await window_();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        await w.settle();
        const sinks = callSinks('s');
        const home = w.dock.shadowRoot!.querySelector('.media')!;
        // The sheet is up: the videos are in its stage, the audio stays in the dock.
        const stage = w.view()!.shadowRoot!.querySelector('.sinks')!;
        expect(sinks.remote.parentNode).toBe(stage);
        expect(sinks.self.parentNode).toBe(stage);
        expect(sinks.audio.parentNode).toBe(home);
        expect(sinks.audio.autoplay).toBe(true);
        expect(sinks.remote.muted).toBe(true);
        expect(sinks.self.muted).toBe(true);
        // Minimized: parked in the dock, the same elements, still in the document.
        w.esc(w.sheet()!.shadowRoot!.querySelector('.card')!);
        await w.settle();
        expect(sinks.remote.parentNode).toBe(home);
        expect(sinks.self.parentNode).toBe(home);
        expect(sinks.audio.parentNode).toBe(home);
        expect(sinks.audio.isConnected).toBe(true);
        // Restored: adopted again, and `callSinks` still answers the very same instances.
        w.strip('s')!.querySelector<HTMLButtonElement>('.restore')!.click();
        await w.settle();
        const again = callSinks('s');
        expect(again.audio).toBe(sinks.audio);
        expect(again.remote).toBe(sinks.remote);
        expect(again.self).toBe(sinks.self);
        expect(sinks.remote.parentNode).toBe(w.view()!.shadowRoot!.querySelector('.sinks'));
        expect(sinks.audio.parentNode).toBe(home);
    });

    // With the native engine the page plays nothing and the gain is the
    // backend's; where the browser owns the media, the speaker's level is
    // the audio element's.
    it("plays the peer at the speaker's volume where the browser owns the media, and follows it", async () => {
        vi.stubGlobal('navigator', { ...navigator, mediaDevices: undefined });
        const w = await window_('remote');
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        await w.settle();
        const audio = callSinks('s').audio;
        expect(audio.volume).toBe(1);
        callDevices(w.store).setVolume('playback', 0.4);
        expect(audio.volume).toBe(0.4);
        callDevices(w.store).setMuted('playback', true);
        expect(audio.volume).toBe(0);
        vi.unstubAllGlobals();
    });

    it('ticks the duration once connected, and its buttons mute and hang up', async () => {
        const w = await window_();
        vi.useFakeTimers();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        await w.settle();
        w.esc(w.sheet()!.shadowRoot!.querySelector('.card')!);
        // The window gone before the call connects: the calls' one tick starts with the strip's clock (state/second-tick.ts).
        await w.settle();
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        await w.settle();
        const strip = w.strip('s')!;
        expect(strip.classList.contains('strip--over')).toBe(false);
        expect(strip.querySelector('.state')!.textContent).toBe('Connected');
        expect(strip.querySelector('.time')!.textContent).toBe('0:00');
        await vi.advanceTimersByTimeAsync(2000);
        await w.settle();
        expect(w.strip('s')!.querySelector('.time')!.textContent).toBe('0:02');
        const buttons = () => [...w.strip('s')!.querySelectorAll<HTMLElement>('.quick button')].map((b) => [b.dataset.action, b.title]);
        expect(buttons()).toEqual([
            ['mute', 'Mute'],
            ['hangup', 'Hang up'],
        ]);
        w.transport.sent = [];
        w.strip('s')!.querySelector<HTMLButtonElement>('[data-action=mute]')!.click();
        // The gain at 0, and the peer told (its screen's mic-off badge).
        expect(heard(w.transport)).toEqual([
            ['audio', 'set_volume', { kind: 'capture', volume: 0 }],
            ['calls', 'set_mute', { acc: ACC, sid: 's', media: 'audio', on: 1 }, expect.any(Number)],
        ]);
        w.transport.event('audio', 'Volume', { kind: 'capture', volume: 0 });
        await w.settle();
        // The label stays; aria-pressed says it is on.
        expect(buttons()[0]).toEqual(['mute', 'Mute']);
        expect(w.strip('s')!.querySelector('[data-action=mute]')!.getAttribute('aria-pressed')).toBe('true');
        w.strip('s')!.querySelector<HTMLButtonElement>('[data-action=hangup]')!.click();
        expect(w.transport.calls('calls', 'hangup').map(([a]) => a)).toEqual([{ acc: ACC, sid: 's', reason: 'success' }]);
        await w.settle();
        // Over: red, "Call ended", a Close button, and gone by itself after the delay.
        expect(w.strip('s')!.classList.contains('strip--over')).toBe(true);
        expect(w.strip('s')!.querySelector('.state')!.textContent).toBe('Call ended');
        expect(buttons()).toEqual([['dismiss', 'Close']]);
        await vi.advanceTimersByTimeAsync(AimCallDock.DISMISS_DELAY);
        await w.settle();
        expect(w.store.state.calls['s']).toBeUndefined();
        expect(w.strips()).toEqual([]);
        expect(w.dock.hasAttribute('quiet')).toBe(true);
        expect(sinkSids()).toEqual([]);
    });

    it('stays up across the screens: another chat, no chat, a sheet over the panes', async () => {
        const w = await window_();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        await w.settle();
        w.esc(w.sheet()!.shadowRoot!.querySelector('.card')!);
        await w.settle();
        expect(w.strip('s')).not.toBeNull();
        void w.store.openChat('p@x');
        await w.settle();
        expect(w.strip('s')).not.toBeNull();
        w.store.closeChat();
        await w.settle();
        expect(w.strip('s')).not.toBeNull();
        w.store.ui.open('other');
        await w.settle();
        expect(w.store.ui.state.sheets.map((s) => s.kind)).toEqual(['other']);
        expect(w.strip('s')).not.toBeNull();
        // Restoring from under another sheet puts the call on top of it.
        w.strip('s')!.querySelector<HTMLButtonElement>('.restore')!.click();
        await w.settle();
        expect(w.store.ui.state.sheets.map((s) => s.kind)).toEqual(['other', 'call']);
        expect(w.strip('s')).toBeNull();
    });

    it('labels its buttons for a reader', async () => {
        const w = await window_();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        await w.settle();
        w.esc(w.sheet()!.shadowRoot!.querySelector('.card')!);
        await w.settle();
        const strip = w.strip('s')!;
        expect(strip.querySelector('.restore')!.getAttribute('aria-label')).toBe('Show the call with Pavel');
        expect(strip.querySelector('.state')!.getAttribute('aria-live')).toBe('polite');
        for (const b of strip.querySelectorAll('.quick button')) expect(b.getAttribute('aria-label')).toBe(b.getAttribute('title'));
        expect(strip.querySelector('[data-action=mute]')!.getAttribute('aria-pressed')).toBe('false');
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
    });
});

describe('a call from a stranger', () => {
    it('puts the address under the name they chose; a contact has none', async () => {
        const w = await window_();
        w.transport.event('calls', 'Incoming', { acc: ACC, sid: 'm', from: 'mallory@evil.test', video: '0' });
        await w.settle();
        const r = w.view()!.shadowRoot!;
        expect(r.querySelector('.band .peer')!.textContent).toBe('Pavel');
        expect(r.querySelector('.band .peer-address')!.textContent).toBe('mallory@evil.test');
        expect(r.querySelector('.band .peer-address')!.getAttribute('dir')).toBe('ltr');
    });

    it('has no address line for a contact', async () => {
        const w = await window_();
        w.transport.event('calls', 'Incoming', { acc: ACC, sid: 'a', from: 'pavel@example.test', video: '0' });
        await w.settle();
        expect(w.view()!.shadowRoot!.querySelector('.band .peer-address')).toBeNull();
    });
});

describe('the call screen', () => {
    /** A stream with `n` video tracks, as far as the screen and the sinks look. */
    const stream = (n: number) => {
        const s = new MediaStream();
        Object.defineProperty(s, 'getVideoTracks', { value: () => Array.from({ length: n }, () => ({})) });
        return s;
    };
    const root = (w: Awaited<ReturnType<typeof window_>>) => w.view()!.shadowRoot!;

    it('without video: the avatar large over its own blurred wash, the state in the band', async () => {
        const w = await window_();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        await w.settle();
        const r = root(w);
        expect(r.querySelector('.stage')!.classList.contains('stage--video')).toBe(false);
        expect(r.querySelector('.center aim-avatar')).not.toBeNull();
        expect(r.querySelector('.backdrop aim-avatar')).not.toBeNull();
        expect(r.querySelector('.ring')!.classList.contains('ring--pulse')).toBe(true);
        expect(r.querySelector('.band .peer')!.textContent).toBe('Pavel');
        expect(r.querySelector('.band .status')!.textContent).toBe('Calling…');
        expect(r.querySelector('.timer')).toBeNull();
    });

    it('once connected: the clock, large, ticking; no ripple', async () => {
        const w = await window_();
        vi.useFakeTimers();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        await w.settle();
        const r = root(w);
        expect(r.querySelector('.timer')!.textContent).toBe('0:00');
        expect(r.querySelector('.timer')!.getAttribute('role')).toBe('timer');
        expect(r.querySelector('.ring--pulse')).toBeNull();
        await vi.advanceTimersByTimeAsync(3000);
        await w.settle();
        expect(root(w).querySelector('.timer')!.textContent).toBe('0:03');
        // The native engine reports no statistics, so no bars are guessed.
        expect(root(w).querySelector('.bars')).toBeNull();
    });

    it('says "Reconnecting…" over the stage while the media path is down, the clock kept, and takes it away once it is back', async () => {
        const w = await window_();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        await w.settle();
        w.transport.event('calls', 'Warning', { acc: ACC, sid: 's', reason: 'media path interrupted' });
        await w.settle();
        const veil = root(w).querySelector('.hold[data-veil=reconnecting]')!;
        expect(veil.textContent!.trim()).toBe('Reconnecting…');
        expect(veil.getAttribute('role')).toBe('status');
        expect(veil.querySelector('.spin')).not.toBeNull();
        expect(root(w).querySelector('.why')).toBeNull();
        // The clock does not jump: it stays.
        expect(root(w).querySelector('.timer')).not.toBeNull();
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        await w.settle();
        expect(root(w).querySelector('.hold')).toBeNull();
        expect(root(w).querySelector('.timer')).not.toBeNull();
    });

    it('shows tacky\'s seven-emoji code from <Security> in the band, and a tap explains it with the verdict', async () => {
        const w = await window_();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        await w.settle();
        expect(root(w).querySelector('.keys')).toBeNull();
        w.transport.event('calls', 'Security', {
            acc: ACC,
            sid: 's',
            encryption: 'omemo',
            trust: 'trusted',
            dtls_local: 'AB:CD:EF',
            dtls_remote: '01:23:45',
            sas_emoji: ['🐶', '🐱', '🦁', '🐎', '🦄', '🐷', '🐘'],
            sas_names: ['Dog', 'Cat', 'Lion', 'Horse', 'Unicorn', 'Pig', 'Elephant'],
        });
        await w.settle();
        const keys = root(w).querySelector<HTMLButtonElement>('.keys')!;
        expect(keys.textContent!.trim()).toBe('🐶🐱🦁🐎🦄🐷🐘');
        expect(keys.getAttribute('aria-label')).toBe('Security emoji: Dog, Cat, Lion, Horse, Unicorn, Pig, Elephant');
        keys.click();
        await w.view()!.updateComplete;
        const panel = root(w).querySelector('.panel--keys')!;
        expect(panel.textContent).toContain('If you both see the same emoji, the call is end-to-end encrypted.');
        expect([...panel.querySelectorAll('.sas small')].map((x) => x.textContent)).toEqual(['Dog', 'Cat', 'Lion', 'Horse', 'Unicorn', 'Pig', 'Elephant']);
        expect(panel.textContent).toContain('Verified with a trusted OMEMO key');
        expect(panel.querySelectorAll('.sas span')).toHaveLength(7);
        panel.querySelector<HTMLButtonElement>('[data-action=close-panel]')!.click();
        await w.view()!.updateComplete;
        expect(root(w).querySelector('.panel')).toBeNull();
    });

    it('shows a gateway\'s SAS (Telegram\'s four emoji, no names) with words for the other person\'s Telegram app', async () => {
        const w = await window_();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: '100200300@telegram.example.test' });
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        await w.settle();
        // libtacky 1.1.15 (calls.tcl "A gateway's SAS"): no indices, the gateway's emoji, empty names.
        w.transport.event('calls', 'Security', {
            acc: ACC,
            sid: 's',
            encryption: 'none',
            trust: '',
            dtls_local: 'AB:CD:EF',
            dtls_remote: '01:23:45',
            sas: [],
            sas_emoji: ['🎅', '🍓', '🚲', '🦉'],
            sas_names: ['', '', '', ''],
        });
        await w.settle();
        expect(w.store.state.calls['s']).toMatchObject({ sasGateway: true });
        const keys = root(w).querySelector<HTMLButtonElement>('.keys')!;
        expect(keys.textContent!.trim()).toBe('🎅🍓🚲🦉');
        // Read aloud as the emoji themselves, not as four blanks.
        expect(keys.getAttribute('aria-label')).toBe('Security emoji: 🎅, 🍓, 🚲, 🦉');
        keys.click();
        await w.settle();
        await flush();
        await w.view()!.updateComplete;
        const panel = root(w).querySelector('.panel--keys')!;
        expect(panel.querySelectorAll('.sas span')).toHaveLength(4);
        expect(panel.querySelectorAll('.sas small')).toHaveLength(0);
        expect(panel.querySelector('.sas')!.getAttribute('aria-label')).toBe('Security emoji: 🎅, 🍓, 🚲, 🦉');
        const words = panel.textContent!.replace(/\s+/g, ' ');
        expect(words).toContain("Compare these 4 emoji with the other person's Telegram app.");
        expect(words).toContain('If they differ, someone is between the gateway and 100200300@telegram.example.test.');
        expect(words).not.toContain('seven');
    });

    it('a gateway\'s SAS from a domain not known as one still drops the names and the "seven"', async () => {
        const w = await window_();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        await w.settle();
        w.transport.event('calls', 'Security', { acc: ACC, sid: 's', encryption: 'none', sas: [], sas_emoji: ['🎅', '🍓', '🚲', '🦉'], sas_names: ['', '', '', ''] });
        await w.settle();
        root(w).querySelector<HTMLButtonElement>('.keys')!.click();
        await w.view()!.updateComplete;
        const panel = root(w).querySelector('.panel--keys')!;
        expect(panel.querySelectorAll('.sas small')).toHaveLength(0);
        const words = panel.textContent!.replace(/\s+/g, ' ');
        expect(words).toContain("Compare these 4 emoji with the other person's app.");
        expect(words).not.toContain('seven');
    });

    it('our seven on a Telegram contact\'s call are not shown: they cover only the leg to the gateway (#156)', async () => {
        const w = await window_();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: '100200300@telegram.example.test' });
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        await w.settle();
        await flush();
        w.transport.event('calls', 'Security', {
            acc: ACC,
            sid: 's',
            encryption: 'none',
            sas: [9, 26, 2, 54, 40, 31, 11],
            sas_emoji: ['🐓', '🌽', '🦁', '🚀', '🎁', '🤖', '🐢'],
            sas_names: ['Rooster', 'Corn', 'Lion', 'Rocket', 'Gift', 'Robot', 'Turtle'],
        });
        await w.settle();
        expect(root(w).querySelector('.keys')).toBeNull();
        // The gateway's own four, when they come, are.
        w.transport.event('calls', 'Security', { acc: ACC, sid: 's', encryption: 'none', sas: [], sas_emoji: ['🔭', '🐟', '🍉', '📡'], sas_names: ['', '', '', ''] });
        await w.settle();
        expect(root(w).querySelector('.keys')!.textContent!.trim()).toBe('🔭🐟🍉📡');
    });

    it('takes the emoji a second <Security> brings into the running call; before it, nothing stands for them and nothing promises them', async () => {
        const w = await window_();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        w.transport.event('calls', 'Warning', { acc: ACC, sid: 's', reason: 'unsealed: pavel@example.test sealed its calls with us before; compare the SAS' });
        const first = { acc: ACC, sid: 's', encryption: 'none', dtls_local: 'AA', dtls_remote: 'BB', sas: [], sas_emoji: [], sas_names: [] };
        w.transport.event('calls', 'Security', first);
        await w.settle();
        expect(root(w).querySelector('.keys')).toBeNull();
        expect(root(w).querySelector('.why')!.textContent).toBe('Encrypted before, not now');
        w.transport.event('calls', 'Security', { ...first, sas: [9, 26], sas_emoji: ['🐓', '🌽'], sas_names: ['Rooster', 'Corn'], sas_committed: true });
        await w.settle();
        expect(root(w).querySelector('.keys')!.textContent!.trim()).toBe('🐓🌽');
        expect(root(w).querySelector('.why')!.textContent).toBe('Encrypted before, not now: compare the emoji');
        // The older code: the warning names the person, not the emoji.
        w.transport.event('calls', 'Security', { ...first, sas: [9, 26], sas_emoji: ['🐓', '🌽'], sas_names: ['Rooster', 'Corn'], sas_committed: false });
        await w.settle();
        expect(root(w).querySelector('.why')!.textContent).toBe('Encrypted differently than before. Check with Pavel another way.');
    });

    it('a reconnect of the account takes no ringing call down', async () => {
        const w = await window_();
        w.transport.event('calls', 'Incoming', { acc: ACC, sid: 's', from: 'pavel@example.test', video: false });
        for (const state of ['disconnected', 'connecting', 'connected']) w.transport.event('conn', 'State', { acc: ACC, state });
        await w.settle();
        await flush();
        expect(w.store.state.calls['s']).toMatchObject({ state: 'ringing', direction: 'incoming' });
        expect(root(w).querySelector('.controls')!.textContent).toContain('Answer');
    });

    it('our seven (with indices and names) are no gateway\'s: the names under them and the seven-emoji words', async () => {
        const w = await window_();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        await w.settle();
        w.transport.event('calls', 'Security', {
            acc: ACC,
            sid: 's',
            encryption: 'none',
            sas: [9, 26, 2, 54, 40, 31, 11],
            sas_emoji: ['🐓', '🌽', '🦁', '🚀', '🎁', '🤖', '🐢'],
            sas_names: ['Rooster', 'Corn', 'Lion', 'Rocket', 'Gift', 'Robot', 'Turtle'],
        });
        await w.settle();
        expect(w.store.state.calls['s']).toMatchObject({ sasGateway: false });
        root(w).querySelector<HTMLButtonElement>('.keys')!.click();
        await w.view()!.updateComplete;
        const panel = root(w).querySelector('.panel--keys')!;
        expect(panel.querySelectorAll('.sas span')).toHaveLength(7);
        expect([...panel.querySelectorAll('.sas small')].map((x) => x.textContent)).toEqual(['Rooster', 'Corn', 'Lion', 'Rocket', 'Gift', 'Robot', 'Turtle']);
        // Seven: the older code's words, and that the call is encrypted first.
        expect(panel.querySelector('.content')!.firstElementChild!.textContent!.trim()).toBe('The call is encrypted.');
        expect(panel.querySelector('.compare')!.textContent).toMatch(/^Compare these with .+: different emoji mean something is wrong\.$/);
        expect(panel.textContent).not.toContain('If you both see the same emoji');
        expect(panel.textContent).not.toContain('other person');
    });

    it('the committed eight are shown as given; the older seven, sas_committed false, are marked weaker', async () => {
        const w = await window_();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        await w.settle();
        const eight = {
            acc: ACC,
            sid: 's',
            encryption: 'none',
            sas: [9, 26, 2, 54, 40, 31, 11, 10],
            sas_emoji: ['🐓', '🌽', '🦁', '🚀', '🎁', '🤖', '🐢', '🐧'],
            sas_names: ['Rooster', 'Corn', 'Lion', 'Rocket', 'Gift', 'Robot', 'Turtle', 'Penguin'],
            sas_committed: true,
        };
        w.transport.event('calls', 'Security', eight);
        await w.settle();
        expect(w.store.state.calls['s']).toMatchObject({ sasWeak: false });
        expect(root(w).querySelector('.keys')!.textContent!.trim()).toBe('🐓🌽🦁🚀🎁🤖🐢🐧');
        root(w).querySelector<HTMLButtonElement>('.keys')!.click();
        await w.view()!.updateComplete;
        let panel = root(w).querySelector('.panel--keys')!;
        expect(panel.querySelectorAll('.sas span')).toHaveLength(8);
        expect(panel.querySelector('[data-sas-weak]')).toBeNull();
        // Named as the chat names them, not by their address's local part (issue #250 K161).
        expect(panel.querySelector('.compare')!.textContent).toBe('Compare these with Pavel. If they differ, someone is between you.');
        w.transport.event('calls', 'Security', { ...eight, sas: eight.sas.slice(0, 7), sas_emoji: eight.sas_emoji.slice(0, 7), sas_names: eight.sas_names.slice(0, 7), sas_committed: false });
        await w.settle();
        await w.view()!.updateComplete;
        expect(w.store.state.calls['s']).toMatchObject({ sasWeak: true });
        panel = root(w).querySelector('.panel--keys')!;
        expect(panel.querySelectorAll('.sas span')).toHaveLength(7);
        expect(panel.querySelector('[data-sas-weak]')!.textContent).toBe('An older, weaker code: their app does not support the newer one.');
        expect(panel.querySelector('.compare')!.textContent).toBe('Compare these with Pavel: different emoji mean something is wrong.');
        expect(panel.textContent).not.toMatch(/If you both see|someone is between/);
        expect(panel.querySelector('.content')!.firstElementChild!.textContent!.trim()).toBe('The call is encrypted.');
        // A trusted OMEMO key: that stands first, said once.
        w.transport.event('calls', 'Security', { ...eight, encryption: 'omemo', trust: 'trusted', sas: eight.sas.slice(0, 7), sas_emoji: eight.sas_emoji.slice(0, 7), sas_names: eight.sas_names.slice(0, 7), sas_committed: false });
        await w.settle();
        await w.view()!.updateComplete;
        panel = root(w).querySelector('.panel--keys')!;
        expect(panel.querySelector('.content')!.firstElementChild!.textContent!.trim()).toBe('Verified with a trusted OMEMO key');
        expect(panel.textContent!.split('Verified with a trusted OMEMO key')).toHaveLength(2);
        expect(panel.textContent).not.toContain('The call is encrypted.');
    });

    it('sasWeak: our own indexed code not said committed; a gateway\'s and a "1" are not', () => {
        expect(sasWeak([1, 2, 3, 4, 5, 6, 7], false)).toBe(true);
        expect(sasWeak([1, 2, 3, 4, 5, 6, 7], '0')).toBe(true);
        expect(sasWeak([1, 2, 3, 4, 5, 6, 7, 8], true)).toBe(false);
        expect(sasWeak([1, 2, 3, 4, 5, 6, 7, 8], '1')).toBe(false);
        expect(sasWeak([1, 2, 3, 4, 5, 6, 7], undefined)).toBe(true);
        expect(sasWeak([], false)).toBe(false);
        expect(sasWeak(undefined, false)).toBe(false);
    });

    it('with video: the peer fills the stage, our tile in a corner, and the controls fade until the pointer moves', async () => {
        const w = await window_();
        vi.useFakeTimers();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        await w.settle();
        w.store.callEngine.showStreams('s', stream(1), stream(1));
        await w.settle();
        const r = root(w);
        const stage = r.querySelector('.stage')!;
        expect(stage.classList.contains('stage--video')).toBe(true);
        expect(r.querySelector('.center')).toBeNull();
        expect(callSinks('s').remote.hidden).toBe(false);
        expect(callSinks('s').self.hidden).toBe(false);
        expect(stage.getAttribute('data-corner')).toBe('br');
        // The camera's button is there for a video call, first in the row.
        expect([...r.querySelectorAll<HTMLElement>('.cbtn')].map((b) => b.dataset.action)).toEqual(['camera', 'mute', 'hangup']);
        // Labelled, Telegram's way, and the camera a switch that is on.
        expect([...r.querySelectorAll<HTMLElement>('.cbtn .label')].map((l) => l.textContent)).toEqual(['Camera', 'Mute', 'Hang up']);
        expect(r.querySelector('[data-action=camera]')!.getAttribute('aria-pressed')).toBe('true');
        expect(r.querySelector('[data-action=mute]')!.getAttribute('aria-pressed')).toBe('false');
        expect(stage.classList.contains('idle')).toBe(false);
        await vi.advanceTimersByTimeAsync(AimCallView.IDLE_MS + 10);
        await w.settle();
        expect(root(w).querySelector('.stage')!.classList.contains('idle')).toBe(true);
        w.view()!.dispatchEvent(new Event('pointermove'));
        await w.settle();
        expect(root(w).querySelector('.stage')!.classList.contains('idle')).toBe(false);
        // A panel open keeps them up.
        root(w).querySelector<HTMLButtonElement>('.corner[data-action=settings]')!.click();
        await vi.advanceTimersByTimeAsync(AimCallView.IDLE_MS * 2);
        await w.settle();
        expect(root(w).querySelector('.stage')!.classList.contains('idle')).toBe(false);
        // The camera off: no tile, and the button shows it off.
        root(w).querySelector<HTMLButtonElement>('[data-action=camera]')!.click();
        await w.settle();
        expect(callSinks('s').self.hidden).toBe(true);
        expect(root(w).querySelector('[data-action=camera]')!.getAttribute('aria-pressed')).toBe('false');
        expect(root(w).querySelector('[data-action=camera] .label')!.textContent).toBe('Camera');
    });

    it('shows the peer whole over a blurred copy; a pinch out fills the stage, a pinch in shows it whole again, and a double tap swaps them', async () => {
        const w = await window_();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        await w.settle();
        w.store.callEngine.showStreams('s', stream(1), stream(1));
        await w.settle();
        const sinks = root(w).querySelector<HTMLElement>('.sinks')!;
        const stage = () => root(w).querySelector('.stage')!;
        const finger = (type: string, id: number, x: number) =>
            sinks.dispatchEvent(new PointerEvent(type, { pointerId: id, clientX: x, clientY: 100, bubbles: true, composed: true }));
        const pinch = async (from: number, to: number) => {
            finger('pointerdown', 1, 200 - from / 2);
            finger('pointerdown', 2, 200 + from / 2);
            finger('pointermove', 2, 200 - from / 2 + to);
            finger('pointerup', 1, 0);
            finger('pointerup', 2, 0);
            await w.settle();
        };
        const blur = () => root(w).querySelector<HTMLCanvasElement>('canvas.blur')!;
        expect(stage().classList.contains('fit-cover')).toBe(false);
        expect(blur().hidden).toBe(false);
        await pinch(100, 200);
        expect(stage().classList.contains('fit-cover')).toBe(true);
        expect(blur().hidden).toBe(true);
        // A wobble inside the margin picks nothing.
        await pinch(200, 220);
        expect(stage().classList.contains('fit-cover')).toBe(true);
        await pinch(200, 100);
        expect(stage().classList.contains('fit-cover')).toBe(false);
        sinks.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
        await w.settle();
        expect(stage().classList.contains('fit-cover')).toBe(true);
        // On our own tile it is not the peer's picture.
        callSinks('s').self.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
        await w.settle();
        expect(stage().classList.contains('fit-cover')).toBe(true);
    });

    it('never fades the controls without video', async () => {
        const w = await window_();
        vi.useFakeTimers();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        await w.settle();
        await vi.advanceTimersByTimeAsync(AimCallView.IDLE_MS * 2);
        await w.settle();
        expect(root(w).querySelector('.stage')!.classList.contains('idle')).toBe(false);
    });

    it('the debug overlay: what the native engine says, what it does not, and Copy', async () => {
        const w = await window_();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        await w.settle();
        // The gear in the corner, then the statistics from the settings.
        const gear = root(w).querySelector<HTMLButtonElement>('.corner[data-action=settings]')!;
        expect(gear.getAttribute('aria-label')).toBe('Call settings');
        gear.click();
        await w.settle();
        const button = root(w).querySelector<HTMLButtonElement>('.panel--settings [data-action=stats]')!;
        expect(button.textContent!.trim()).toBe('Call statistics');
        button.click();
        await w.settle();
        expect(gear.getAttribute('aria-pressed')).toBe('true');
        expect(w.transport.calls('calls', 'list').map(([a]) => a)).toContainEqual({ acc: ACC });
        const panel = root(w).querySelector('.panel--stats')!;
        const labels = [...panel.querySelectorAll('dt')].map((d) => d.textContent);
        expect(labels.slice(0, 3)).toEqual(['Engine', 'Session', 'State']);
        expect(panel.querySelector('.note')!.textContent).toMatch(/^The native engine reports no statistics/);
        const writes: string[] = [];
        vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async (s: string) => void writes.push(s) } });
        panel.querySelector<HTMLButtonElement>('[data-action=copy-stats]')!.click();
        await w.settle();
        expect(writes[0]).toContain('Session: s');
        expect(writes[0]).toContain('The native engine reports no statistics');
        vi.unstubAllGlobals();
    });

    it('the settings: a camera switch where the browser has more than one camera', async () => {
        vi.stubGlobal('navigator', {
            ...navigator,
            mediaDevices: {
                enumerateDevices: async () => [
                    { kind: 'videoinput', deviceId: 'front', label: 'Front camera', groupId: '' },
                    { kind: 'videoinput', deviceId: 'back', label: 'Back camera', groupId: '' },
                ],
                addEventListener: () => undefined,
                removeEventListener: () => undefined,
            },
        });
        const w = await window_('remote');
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        await w.settle();
        w.store.callEngine.showStreams('s', null, stream(1));
        await w.settle();
        root(w).querySelector<HTMLButtonElement>('[data-action=settings]')!.click();
        await w.settle();
        await w.settle();
        const sw = root(w).querySelector<HTMLButtonElement>('[data-action=switch-camera]')!;
        expect(sw.textContent).toContain('Switch camera');
        sw.click();
        expect(callDevices(w.store).state.camera.id).toBe('front');
        await w.settle();
        root(w).querySelector<HTMLButtonElement>('[data-action=switch-camera]')!.click();
        expect(callDevices(w.store).state.camera.id).toBe('back');
        vi.unstubAllGlobals();
    });

    it('the settings on Android: where the sound goes, through the shell', async () => {
        const calls: string[][] = [];
        let route = 'earpiece';
        const b = await booted();
        installNativeCalls(
            b.store,
            fakeAndroidShell({
                callAccepted: () => undefined,
                callSpeaker: (on) => {
                    calls.push(['callSpeaker', String(on)]);
                    route = on ? 'speaker' : 'earpiece';
                    return route;
                },
                callAudioRoute: () => route,
                takeCallOpen: () => '',
                requestCallPermissions: () => undefined,
                callsFullScreenAllowed: () => true,
                requestFullScreenCalls: () => true,
            }),
        );
        const el = document.createElement('aim-call-view') as AimCallView;
        el.store = b.store;
        el.sid = 's';
        b.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        await flush();
        await mount(el);
        expect([...el.shadowRoot!.querySelectorAll<HTMLElement>('.cbtn')].map((x) => x.dataset.action)).toEqual(['mute', 'speaker', 'hangup']);
        // The loudspeaker a switch, labelled and off at the earpiece, its glyph the speaker's either way.
        const speaker = el.shadowRoot!.querySelector<HTMLElement>('[data-action=speaker]')!;
        expect([speaker.getAttribute('aria-pressed'), speaker.querySelector('.label')!.textContent, speaker.querySelector('svg')!.dataset.icon]).toEqual(['false', 'Speaker', 'volumeUp']);
        el.shadowRoot!.querySelector<HTMLButtonElement>('.corner[data-action=settings]')!.click();
        await el.updateComplete;
        const seg = () => [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('.seg button')];
        expect(seg().map((x) => [x.dataset.route, x.getAttribute('aria-pressed')])).toEqual([
            ['earpiece', 'true'],
            ['speaker', 'false'],
        ]);
        seg()[1]!.click();
        await el.updateComplete;
        expect(calls).toEqual([['callSpeaker', 'true']]);
        expect(seg().map((x) => x.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
    });

    it('the settings on Android: a Bluetooth headset is offered and shown once the shell has it, and goes with it (#79)', async () => {
        const calls: string[][] = [];
        let route = 'earpiece';
        let routes = 'earpiece,speaker';
        const b = await booted();
        installNativeCalls(
            b.store,
            fakeAndroidShell({
                callAccepted: () => undefined,
                callSpeaker: (on) => {
                    calls.push(['callSpeaker', String(on)]);
                    return (route = on ? 'speaker' : 'earpiece');
                },
                callSetRoute: (r) => {
                    calls.push(['callSetRoute', r]);
                    return (route = r);
                },
                callAudioRoute: () => route,
                callAudioRoutes: () => routes,
                takeCallOpen: () => '',
                requestCallPermissions: () => undefined,
                callsFullScreenAllowed: () => true,
                requestFullScreenCalls: () => true,
            }),
        );
        const el = document.createElement('aim-call-view') as AimCallView;
        el.store = b.store;
        el.sid = 's';
        b.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        await flush();
        await mount(el);
        el.shadowRoot!.querySelector<HTMLButtonElement>('.corner[data-action=settings]')!.click();
        await el.updateComplete;
        const seg = () => [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('.seg button')].map((x) => [x.dataset.route, x.getAttribute('aria-pressed'), x.textContent!.trim()]);
        expect(seg()).toEqual([
            ['earpiece', 'true', 'Phone'],
            ['speaker', 'false', 'Speaker'],
        ]);
        // The headset connects: the shell routes the call to it and says so.
        route = 'bluetooth';
        routes = 'earpiece,speaker,bluetooth';
        androidCallbacks().__anotherCallAudioRoute!('bluetooth', ['earpiece', 'speaker', 'bluetooth']);
        await el.updateComplete;
        expect(seg()).toEqual([
            ['earpiece', 'false', 'Phone'],
            ['speaker', 'false', 'Speaker'],
            ['bluetooth', 'true', 'Bluetooth'],
        ]);
        expect(el.shadowRoot!.querySelector('.seg')!.classList.contains('seg--many')).toBe(true);
        const speaker = el.shadowRoot!.querySelector<HTMLElement>('[data-action=speaker]')!;
        expect([speaker.getAttribute('aria-pressed'), speaker.querySelector('.label')!.textContent]).toEqual(['false', 'Bluetooth']);
        // Picked away and back.
        el.shadowRoot!.querySelector<HTMLButtonElement>('.seg button[data-route=earpiece]')!.click();
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('.seg button[data-route=bluetooth]')!.click();
        await el.updateComplete;
        expect(calls).toEqual([
            ['callSetRoute', 'earpiece'],
            ['callSetRoute', 'bluetooth'],
        ]);
        expect(seg().map((x) => x[1])).toEqual(['false', 'false', 'true']);
        // Switched off: its entry goes, the earpiece is back.
        route = 'earpiece';
        routes = 'earpiece,speaker';
        androidCallbacks().__anotherCallAudioRoute!('earpiece', ['earpiece', 'speaker']);
        await el.updateComplete;
        expect(seg()).toEqual([
            ['earpiece', 'true', 'Phone'],
            ['speaker', 'false', 'Speaker'],
        ]);
    });

    it('the native engine\'s video: frame streams on canvases where the videos would be, and the camera through the backend', async () => {
        const restore = useFrameSource(async () => null);
        const w = await window_('native');
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        w.transport.event('calls', 'VideoPreview', { acc: ACC, sid: 's', direction: 'preview', name: '/c/tv-01.sock' });
        w.transport.event('calls', 'VideoTrack', { acc: ACC, sid: 's', direction: 'incoming', mid: 'video', name: '/c/tv-02.sock' });
        await w.settle();
        const r = root(w);
        const sinks = callSinks('s');
        expect(r.querySelector('.stage')!.classList.contains('stage--video')).toBe(true);
        expect(r.querySelector('.center')).toBeNull();
        expect(sinks.remoteNative.canvas.parentNode).toBe(r.querySelector('.sinks'));
        expect([sinks.remote.hidden, sinks.remoteNative.canvas.hidden, sinks.self.hidden, sinks.selfNative.canvas.hidden]).toEqual([true, false, true, false]);
        expect([sinks.remoteNative.name, sinks.selfNative.name]).toEqual(['/c/tv-02.sock', '/c/tv-01.sock']);
        expect([...r.querySelectorAll<HTMLElement>('.cbtn')].map((b) => b.dataset.action)).toEqual(['camera', 'mute', 'hangup']);
        w.transport.sent = [];
        r.querySelector<HTMLButtonElement>('[data-action=camera]')!.click();
        await w.settle();
        expect(w.transport.sent.filter((f) => f[0] === 'calls')).toEqual([['calls', 'set_video', { acc: ACC, sid: 's', on: 0 }, expect.any(Number)]]);
        expect(sinks.selfNative.canvas.hidden).toBe(true);
        expect(sinks.selfNative.name).toBe('');
        w.transport.event('calls', 'Ended', { acc: ACC, sid: 's' });
        await w.settle();
        expect(sinks.remoteNative.name).toBe('');
        useFrameSource(restore);
    });

    it('the peer\'s own mute, camera and hold (<PeerState>): a badge by the name, the avatar back, a veil', async () => {
        const w = await window_();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test', video: '1' });
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        await w.settle();
        w.store.callEngine.showStreams('s', stream(1), stream(1));
        await w.settle();
        expect(root(w).querySelector('.stage')!.classList.contains('stage--video')).toBe(true);
        expect(root(w).querySelector('.peer-muted')).toBeNull();
        w.transport.event('calls', 'PeerState', { acc: ACC, sid: 's', audio_muted: true, video_muted: false, held: false });
        await w.settle();
        const badge = root(w).querySelector('.peer-muted')!;
        expect(badge.getAttribute('aria-label')).toBe('Pavel muted their microphone');
        // Its camera off: its last frame would freeze, so the avatar is back.
        w.transport.event('calls', 'PeerState', { acc: ACC, sid: 's', audio_muted: true, video_muted: true, held: false });
        await w.settle();
        expect(callSinks('s').remote.hidden).toBe(true);
        expect(root(w).querySelector('.center aim-avatar')).not.toBeNull();
        expect(callSinks('s').self.hidden).toBe(false);
        // On hold: a veil saying so, and the controls never fade under it.
        w.transport.event('calls', 'PeerState', { acc: ACC, sid: 's', audio_muted: false, video_muted: false, held: true });
        await w.settle();
        const veil = root(w).querySelector('.hold[data-veil=held]')!;
        expect(veil.textContent!.trim()).toBe('Pavel put the call on hold');
        expect(root(w).querySelector('.peer-muted')).toBeNull();
        expect(w.store.state.calls['s']).toMatchObject({ peerMuted: false, peerCameraOff: false, peerHeld: true });
        // <active/> clears it all; the end clears what is left.
        w.transport.event('calls', 'PeerState', { acc: ACC, sid: 's', audio_muted: false, video_muted: false, held: false });
        await w.settle();
        expect(root(w).querySelector('.hold')).toBeNull();
        expect(callSinks('s').remote.hidden).toBe(false);
        w.transport.event('calls', 'PeerState', { acc: ACC, sid: 's', audio_muted: true, video_muted: false, held: true });
        w.transport.event('calls', 'Ended', { acc: ACC, sid: 's' });
        await w.settle();
        expect(w.store.state.calls['s']).toMatchObject({ peerMuted: false, peerHeld: false });
    });

    it('tells the peer our mute: at once when connected, at <Active> when muted while it rang; the camera too with the browser engine', async () => {
        const w = await window_('remote');
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test', video: '1' });
        await w.settle();
        root(w).querySelector<HTMLButtonElement>('[data-action=mute]')!.click();
        await w.settle();
        // No session on the wire yet: nothing to tell.
        expect(w.transport.calls('calls', 'set_mute')).toEqual([]);
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        await w.settle();
        expect(w.transport.calls('calls', 'set_mute').map(([a]) => a)).toEqual([{ acc: ACC, sid: 's', media: 'audio', on: 1 }]);
        root(w).querySelector<HTMLButtonElement>('[data-action=mute]')!.click();
        root(w).querySelector<HTMLButtonElement>('[data-action=camera]')!.click();
        await w.settle();
        expect(w.transport.calls('calls', 'set_mute').map(([a]) => a).slice(1)).toEqual([
            { acc: ACC, sid: 's', media: 'audio', on: 0 },
            { acc: ACC, sid: 's', media: 'video', on: 1 },
        ]);
        // A second <Active> (the path back) tells nothing again.
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        await w.settle();
        expect(w.transport.calls('calls', 'set_mute')).toHaveLength(3);
    });

    it('says the length on the ended screen, and a failure in words with the engine\'s reason on hover', async () => {
        const w = await window_();
        vi.useFakeTimers();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        // Ringing out: the name and the status line, as in every phase.
        await w.settle();
        expect(root(w).querySelector('.lead')).toBeNull();
        expect(root(w).querySelector('.band .status')!.textContent).toBe('Calling…');
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        await w.settle();
        expect(root(w).querySelector('.band .statusline .timer')!.textContent).toBe('0:00');
        await vi.advanceTimersByTimeAsync(65_000);
        w.transport.event('calls', 'Ended', { acc: ACC, sid: 's' });
        await w.settle();
        expect(root(w).querySelector('.band .status')!.textContent).toBe('Call ended · 1:05');
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 'f', to: 'pavel@example.test' });
        await w.settle();
        w.transport.event('calls', 'Failed', { acc: ACC, sid: 'f', reason: 'media path failed (ICE/DTLS)' });
        await w.settle();
        const r = [...w.overlays.shadowRoot!.querySelectorAll<AimCallView>('aim-call-view')].find((x) => x.sid === 'f')!.shadowRoot!;
        expect(r.querySelector('.band .status')!.textContent).toBe('Call failed');
        expect(r.querySelector('.why--failed')!.textContent).toBe('The connection could not be made. Check the network and try again.');
        expect(r.querySelector('.why--failed')!.getAttribute('title')).toBe('media path failed (ICE/DTLS)');
    });

    it('keeps one layout through every phase: the name, one status line, the row of round buttons', async () => {
        const w = await window_();
        const phase = () => {
            const r = root(w);
            return {
                name: r.querySelector('.band .peer')!.textContent,
                lines: r.querySelectorAll('.band .statusline').length,
                status: r.querySelector('.band .statusline')!.textContent!.replace(/\s+/g, ' ').trim(),
                buttons: [...r.querySelectorAll<HTMLElement>('.controls .cbtn')].map((b) => b.dataset.action).join(),
                avatar: !!r.querySelector('.center .ring aim-avatar'),
            };
        };
        w.transport.event('calls', 'Incoming', { acc: ACC, sid: 's', from: 'pavel@example.test' });
        await w.settle();
        expect(phase()).toEqual({ name: 'Pavel', lines: 1, status: 'Incoming call', buttons: 'reject,accept', avatar: true });
        w.transport.event('calls', 'Ended', { acc: ACC, sid: 's', outcome: 'missed' });
        await w.settle();
        expect(phase()).toMatchObject({ name: 'Pavel', lines: 1, status: 'Missed call', avatar: true });
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 'o', to: 'pavel@example.test' });
        await w.settle();
        const out = () => [...w.overlays.shadowRoot!.querySelectorAll<AimCallView>('aim-call-view')].find((x) => x.sid === 'o')!.shadowRoot!;
        expect(out().querySelector('.band .status')!.textContent).toBe('Calling…');
        expect([...out().querySelectorAll<HTMLElement>('.controls .cbtn')].map((b) => b.dataset.action).at(-1)).toBe('hangup');
        w.transport.event('calls', 'Ended', { acc: ACC, sid: 'o', outcome: 'unanswered' });
        await w.settle();
        expect(out().querySelector('.band .status')!.textContent).toBe('No answer');
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 'd', to: 'pavel@example.test' });
        w.transport.event('calls', 'Ended', { acc: ACC, sid: 'd', outcome: 'declined' });
        await w.settle();
        const d = [...w.overlays.shadowRoot!.querySelectorAll<AimCallView>('aim-call-view')].find((x) => x.sid === 'd')!.shadowRoot!;
        expect(d.querySelector('.band .status')!.textContent).toBe('Declined');
        expect(d.querySelectorAll('.band .statusline')).toHaveLength(1);
    });

    it('the measured height of the buttons stays when the first frame brings our picture its shape', async () => {
        const seen: Array<{ el: Element; say: () => void }> = [];
        vi.stubGlobal('ResizeObserver', class {
            #say: () => void;
            constructor(say: () => void) {
                this.#say = say;
            }
            observe(el: Element) {
                seen.push({ el, say: this.#say });
            }
            unobserve() {}
            disconnect() {}
        });
        try {
            const w = await window_();
            w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test', video: '1' });
            w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
            await w.settle();
            w.store.callEngine.showStreams('s', stream(1), stream(1));
            await w.settle();
            const row = seen.filter((o) => o.el.classList.contains('controls')).at(-1)!;
            Object.defineProperty(row.el, 'offsetHeight', { value: 224, configurable: true });
            row.say();
            // What the picture's rules read: the stage's own value, else the host's.
            const height = () => (root(w).querySelector('.stage') as HTMLElement).style.getPropertyValue('--controls-h') || (w.view()! as unknown as HTMLElement).style.getPropertyValue('--controls-h');
            expect(height()).toBe('224px');
            const self = callSinks('s').self;
            Object.defineProperty(self, 'videoWidth', { value: 480, configurable: true });
            Object.defineProperty(self, 'videoHeight', { value: 640, configurable: true });
            (w.view()! as unknown as { requestUpdate(): void }).requestUpdate();
            self.dispatchEvent(new Event('resize'));
            await w.settle();
            await w.view()!.updateComplete;
            expect((root(w).querySelector('.stage') as HTMLElement).style.getPropertyValue('--self-aspect')).toBe('0.750');
            expect(height()).toBe('224px');
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('our tile takes the camera\'s own shape, and a second camera puts Flip on it', async () => {
        const w = await window_();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test', video: '1' });
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        await w.settle();
        w.store.callEngine.showStreams('s', stream(1), stream(1));
        await w.settle();
        // One camera: nothing to flip to.
        expect(root(w).querySelector('[data-action=flip-camera]')).toBeNull();
        const self = callSinks('s').self;
        Object.defineProperty(self, 'videoWidth', { value: 480, configurable: true });
        Object.defineProperty(self, 'videoHeight', { value: 640, configurable: true });
        // A second camera, as the device list would bring it.
        const v = w.view()! as unknown as { devices: { camera: { devices: Array<{ id: string; name: string }> } } };
        v.devices = { ...v.devices, camera: { ...v.devices.camera, devices: [{ id: '/dev/video0', name: 'Front' }, { id: '/dev/video2', name: 'Back' }] } };
        await w.settle();
        await w.view()!.updateComplete;
        expect((root(w).querySelector('.stage') as HTMLElement).style.getPropertyValue('--self-aspect')).toBe('0.750');
        const flip = root(w).querySelector<HTMLButtonElement>('[data-action=flip-camera]')!;
        expect(flip.getAttribute('aria-label')).toBe('Switch camera');
    });

    // Issue #274: the self-view a mirror only for a camera that faces us, as a phone's camera app shows it.
    it('mirrors our own picture for a front camera, not for a back one, and flips with the camera', async () => {
        const facing = (mode: string) => {
            const s = new MediaStream();
            Object.defineProperty(s, 'getVideoTracks', { value: () => [{ kind: 'video', getSettings: () => ({ facingMode: mode }) }] });
            return s;
        };
        const w = await window_('remote');
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test', video: '1' });
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        await w.settle();
        const self = callSinks('s').self;
        w.store.callEngine.showStreams('s', stream(1), facing('user'));
        await w.settle();
        expect(self.classList.contains('mirror')).toBe(true);
        // Switched to the back camera: the picture as it is.
        w.store.callEngine.showStreams('s', stream(1), facing('environment'));
        await w.settle();
        expect(self.classList.contains('mirror')).toBe(false);
        w.store.callEngine.showStreams('s', stream(1), facing('user'));
        await w.settle();
        expect(self.classList.contains('mirror')).toBe(true);
        // No side said: a front camera, mirrored.
        w.store.callEngine.showStreams('s', stream(1), stream(1));
        await w.settle();
        expect(self.classList.contains('mirror')).toBe(true);
        // Only the mirror class turns the picture; a shared screen never.
        const styles = [(w.view()!.constructor as typeof AimCallView).styles].flat(3) as Array<{ cssText: string }>;
        const css = styles.map((s) => s.cssText).join('');
        expect(css).toMatch(/\.self\.mirror \{[\s\S]*?transform: scaleX\(-1\);/);
        expect(css).not.toMatch(/\.self \{[^}]*scaleX\(-1\)/);
    });

    it('where the backend holds the camera, mirrors by the side of the camera picked, and flips with Switch camera', async () => {
        const w = await window_();
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test', video: '1' });
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        await w.settle();
        const canvas = callSinks('s').selfNative.canvas;
        const v = w.view()! as unknown as { devices: { camera: { id: string; devices: Array<{ id: string; name: string; facing?: string }> } } };
        const pick = async (id: string) => {
            v.devices = {
                ...v.devices,
                camera: { ...v.devices.camera, id, devices: [{ id: 'cam0', name: 'Front', facing: 'user' }, { id: 'cam1', name: 'Back', facing: 'environment' }] },
            };
            await w.view()!.updateComplete;
        };
        await pick('cam1');
        expect(canvas.classList.contains('mirror')).toBe(false);
        await pick('cam0');
        expect(canvas.classList.contains('mirror')).toBe(true);
        // The default camera: its side unknown, so a front one.
        await pick('');
        expect(canvas.classList.contains('mirror')).toBe(true);
    });

    it('the backend\'s cameras keep their side', async () => {
        const w = await window_();
        await w.settle();
        // facing 0 is unknown: no side.
        expect(callDevices(w.store).state.camera.devices).toEqual([{ id: '/dev/video0', name: 'Integrated Camera' }]);
        expect(selfMirror({}, { id: 'b', devices: [{ id: 'b', facing: 'environment' }] })).toBe(false);
        expect(cameraFacing(1)).toBe('user');
        expect(cameraFacing(2)).toBe('environment');
        expect(cameraFacing(0)).toBeUndefined();
    });

    it('places a video call with the native engine', async () => {
        const w = await window_('native');
        w.store.startCall('pavel@example.test', true);
        await w.settle();
        expect(w.transport.calls('calls', 'start').map(([a]) => a)).toEqual([{ acc: ACC, to: 'pavel@example.test', video: 1 }]);
        expect(w.store.videoCalls).toBe(true);
    });
});


describe('video added to a call, and the screen (#80, #81)', () => {
    const stream = (n: number) => {
        const s = new MediaStream();
        Object.defineProperty(s, 'getVideoTracks', { value: () => Array.from({ length: n }, () => ({})) });
        return s;
    };
    const actions = (r: ShadowRoot) => [...r.querySelectorAll<HTMLElement>('.cbtn')].map((b) => b.dataset.action);
    const withDisplay = () => vi.stubGlobal('navigator', { ...navigator, mediaDevices: { getDisplayMedia: () => Promise.reject(new Error('no')) } });

    afterEach(() => vi.unstubAllGlobals());

    it('where the page holds the media, an audio call that is up has the Camera, off, and Share screen', async () => {
        withDisplay();
        const w = await window_('remote');
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        await w.settle();
        // Still ringing out: nothing to add video to yet.
        expect(actions(w.view()!.shadowRoot!)).toEqual(['mute', 'hangup']);
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        await w.settle();
        const r = w.view()!.shadowRoot!;
        expect(actions(r)).toEqual(['camera', 'screen', 'mute', 'hangup']);
        expect(r.querySelector('[data-action=camera]')!.getAttribute('aria-pressed')).toBe('false');
        expect(r.querySelector('[data-action=screen]')!.getAttribute('aria-pressed')).toBe('false');
        expect(r.querySelector('[data-action=screen] .label')!.textContent).toBe('Share screen');
    });

    it('no Share screen where the webview cannot capture one (a phone, no getDisplayMedia)', async () => {
        vi.stubGlobal('navigator', { ...navigator, mediaDevices: {} });
        const w = await window_('remote');
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        await w.settle();
        expect(actions(w.view()!.shadowRoot!)).toEqual(['camera', 'mute', 'hangup']);
    });

    it('with the native engine on a backend that cannot renegotiate, an audio call has neither', async () => {
        withDisplay();
        const w = await window_('native');
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        await w.settle();
        expect(actions(w.view()!.shadowRoot!)).toEqual(['mute', 'hangup']);
        w.store.callEngine.showStreams('s', stream(1), stream(1));
        await w.settle();
        expect(actions(w.view()!.shadowRoot!)).toEqual(['camera', 'mute', 'hangup']);
    });

    it('a Telegram contact\'s audio call: Camera and Share screen as any contact\'s, a press asks set_video', async () => {
        const w = await window_('native');
        w.transport.status = { media: { backend: 'webrtc' }, backends: {}, screen: true };
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: '100200300@telegram.example.test' });
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        await w.settle();
        await flush();
        w.transport.event('calls', 'PeerState', { acc: ACC, sid: 's', held: false, audio_muted: false, video_muted: false });
        await w.settle();
        const r = w.view()!.shadowRoot!;
        expect(actions(r)).toEqual(['camera', 'screen', 'mute', 'hangup']);
        for (const a of ['camera', 'screen']) {
            expect(r.querySelector(`[data-action=${a}]`)!.hasAttribute('aria-disabled')).toBe(false);
        }
        w.transport.sent = [];
        r.querySelector<HTMLButtonElement>('[data-action=screen]')!.click();
        await w.settle();
        expect(w.transport.calls('calls', 'set_video').length).toBeGreaterThan(0);
    });

    it('with the native engine\'s webrtc backend: the Camera on an audio call, Share screen where `calls status` says screen', async () => {
        const w = await window_('native');
        w.transport.status = { media: { backend: 'webrtc' }, backends: {}, screen: true };
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        await w.settle();
        expect(actions(w.view()!.shadowRoot!)).toEqual(['mute', 'hangup']);
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        await w.settle();
        const r = w.view()!.shadowRoot!;
        expect(actions(r)).toEqual(['camera', 'screen', 'mute', 'hangup']);
        expect(r.querySelector('[data-action=camera]')!.getAttribute('aria-pressed')).toBe('false');
        w.transport.sent = [];
        r.querySelector<HTMLButtonElement>('[data-action=camera]')!.click();
        await w.settle();
        expect(w.transport.calls('calls', 'set_video').map(([a]) => a)).toEqual([{ acc: ACC, sid: 's', on: 1, source: 'camera' }]);
        w.transport.event('calls', 'VideoPreview', { acc: ACC, sid: 's', name: '/c/tv-01.sock' });
        w.transport.event('calls', 'Renegotiated', { acc: ACC, sid: 's', video_local: true, video_remote: false });
        await w.settle();
        expect(r.querySelector('[data-action=camera]')!.getAttribute('aria-pressed')).toBe('true');
        // Our screen in the self-view: the native canvas unmirrored, as the page's video is.
        r.querySelector<HTMLButtonElement>('[data-action=screen]')!.click();
        await w.settle();
        expect(w.transport.calls('calls', 'set_video').map(([a]) => a).at(-1)).toEqual({ acc: ACC, sid: 's', on: 1, source: 'screen' });
        expect(r.querySelector('[data-action=screen]')!.getAttribute('aria-pressed')).toBe('true');
        expect(callSinks('s').selfNative.canvas.classList.contains('screen')).toBe(true);
        // The portal's own Stop: the button follows.
        w.transport.event('calls', 'ScreenShare', { acc: ACC, sid: 's', jid: ACC, enabled: 0 });
        await w.settle();
        expect(r.querySelector('[data-action=screen]')!.getAttribute('aria-pressed')).toBe('false');
        expect(callSinks('s').selfNative.canvas.classList.contains('screen')).toBe(false);
    });

    it('with the native engine where no screen is captured (Android): the Camera, no Share screen', async () => {
        const w = await window_('native');
        w.transport.status = { media: { backend: 'webrtc' }, backends: {}, screen: false };
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        await w.settle();
        expect(actions(w.view()!.shadowRoot!)).toEqual(['camera', 'mute', 'hangup']);
    });

    it("the peer's screen: shown whole on a plain ground, never filled, and said under the name", async () => {
        const w = await window_('remote');
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        await w.settle();
        w.store.callEngine.showStreams('s', stream(1), null);
        await w.settle();
        const r = () => w.view()!.shadowRoot!;
        expect(r().querySelector('.sharing')).toBeNull();
        w.transport.event('calls', 'ScreenShare', { acc: ACC, sid: 's', jid: 'pavel@example.test', enabled: 1 });
        await w.settle();
        const stage = r().querySelector('.stage')!;
        expect(stage.classList.contains('peer-screen')).toBe(true);
        expect(r().querySelector('.band .sharing')!.textContent).toBe('Sharing their screen');
        expect(r().querySelector<HTMLCanvasElement>('canvas.blur')!.hidden).toBe(true);
        const styles = [(w.view()!.constructor as typeof AimCallView).styles].flat(3) as Array<{ cssText: string }>;
        const css = styles.map((s) => s.cssText).join('');
        // After the pinch's cover, so a screen stays whole; and our own screen is no mirror.
        expect(css.indexOf('.stage.peer-screen .remote')).toBeGreaterThan(css.indexOf('.stage.fit-cover .remote'));
        expect(css).toMatch(/\.self\.screen \{[\s\S]*?transform: none;/);
        w.transport.event('calls', 'ScreenShare', { acc: ACC, sid: 's', jid: 'pavel@example.test', enabled: 0 });
        await w.settle();
        expect(r().querySelector('.stage')!.classList.contains('peer-screen')).toBe(false);
        expect(r().querySelector('.sharing')).toBeNull();
    });

    it('our screen shows in the self-view even with the camera off', () => {
        const s = stream(1);
        expect(selfView({ video: true, localStream: s, cameraOff: true })).toBe(false);
        expect(selfView({ video: true, localStream: s, cameraOff: true, screen: true })).toBe(true);
    });

    it('our screen in the self-view is never a mirror, whatever the camera (#274)', () => {
        const front = new MediaStream();
        Object.defineProperty(front, 'getVideoTracks', { value: () => [{ getSettings: () => ({ facingMode: 'user' }) }] });
        const back = new MediaStream();
        Object.defineProperty(back, 'getVideoTracks', { value: () => [{ getSettings: () => ({ facingMode: 'environment' }) }] });
        const none = { id: '', devices: [] };
        expect(selfMirror({ localStream: front }, none)).toBe(true);
        expect(selfMirror({ localStream: back }, none)).toBe(false);
        expect(selfMirror({ localStream: front, screen: true }, none)).toBe(false);
        // The track's own word over the picked camera's.
        expect(selfMirror({ localStream: back }, { id: 'f', devices: [{ id: 'f', facing: 'user' }] })).toBe(false);
        // A browser camera's side from its label, where the track says none.
        expect(browserFacing({ label: 'camera2 0, facing back' })).toBe('environment');
        expect(browserFacing({ label: 'Back Camera' })).toBe('environment');
        expect(browserFacing({ label: 'Front Camera' })).toBe('user');
        expect(browserFacing({ label: 'Integrated Camera' })).toBeUndefined();
        expect(browserFacing({ label: '', getCapabilities: () => ({ facingMode: ['environment'] }) })).toBe('environment');
    });

    it('a peer that will not take our video is said in passing, by name, and the call goes on', async () => {
        class Track {
            enabled = true;
            stopped = false;
            constructor(readonly kind: string) {}
            stop() {
                this.stopped = true;
            }
        }
        // A happy-dom MediaStream underneath, so the sinks take it as their srcObject.
        const Base = MediaStream as unknown as new () => object;
        class Stream extends Base {
            tracks: Track[] = [];
            constructor(t: Track[] = []) {
                super();
                this.tracks = [...t];
            }
            getTracks = () => this.tracks;
            getAudioTracks = () => this.tracks.filter((t) => t.kind === 'audio');
            getVideoTracks = () => this.tracks.filter((t) => t.kind === 'video');
            addTrack = (t: Track) => void this.tracks.push(t);
            removeTrack = (t: Track) => void (this.tracks = this.tracks.filter((x) => x !== t));
        }
        class PC {
            signalingState = 'stable';
            localDescription: { sdp: string } | null = null;
            senders: Array<{ track: Track }> = [];
            addTrack = (t: Track) => void this.senders.push({ track: t });
            getSenders = () => this.senders;
            createOffer = async () => ({ type: 'offer', sdp: 'v=0' });
            setLocalDescription = async (d: { sdp: string }) => void (this.localDescription = d);
            setRemoteDescription = async () => undefined;
            addIceCandidate = async () => undefined;
            close = () => undefined;
        }
        const camera = new Track('video');
        vi.stubGlobal('MediaStream', Stream);
        vi.stubGlobal('RTCPeerConnection', PC);
        vi.stubGlobal('navigator', {
            ...navigator,
            mediaDevices: { getUserMedia: async (c: MediaStreamConstraints) => new Stream(c.audio ? [new Track('audio')] : [camera]) },
        });
        const w = await window_('remote');
        const toasts: string[] = [];
        w.store.ui.toast = (m: string) => void toasts.push(m);
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        w.transport.event('calls', 'MediaOpen', { acc: ACC, sid: 's', role: 'offer', video: false, ice_servers: [] });
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        await w.settle();
        w.view()!.shadowRoot!.querySelector<HTMLButtonElement>('[data-action=camera]')!.click();
        await w.settle();
        await w.settle();
        expect(w.transport.calls('calls', 'local_description').map(([a]) => (a as { type: string }).type)).toEqual(['offer', 'offer']);
        expect(w.view()!.shadowRoot!.querySelector('[data-action=camera]')!.getAttribute('aria-pressed')).toBe('true');
        w.transport.event('calls', 'Renegotiated', { acc: ACC, sid: 's', video_local: 0, video_remote: 0, rejected: 1, reason: 'content-reject' });
        await w.settle();
        expect(toasts).toEqual(['Pavel cannot receive video']);
        expect(camera.stopped).toBe(true);
        expect(w.store.state.calls.s).toMatchObject({ state: 'active', video: false, cameraOff: true });
        expect(w.view()!.shadowRoot!.querySelector('[data-action=camera]')!.getAttribute('aria-pressed')).toBe('false');
    });
});

// Issue #250 K152: "peer connection unavailable: Can't find variable: RTCPeerConnection" reached the call screen.
describe('the peer\'s screen and camera at once (libtacky 1.5.0)', () => {
    /** A native call with video both ways, the peer's screen beside its camera when `screen`. */
    async function call(screen = true) {
        const w = await window_('native');
        const ev = (name: string, args: Record<string, JsonValue> = {}) => w.transport.event('calls', name, { acc: ACC, sid: 's', ...args });
        ev('Outgoing', { to: 'pavel@example.test', video: true });
        ev('Active');
        ev('VideoPreview', { direction: 'preview', name: 'self' });
        ev('VideoTrack', { mid: 'video', name: 'peer-cam' });
        const share = (on: boolean) => ev('ScreenShare', { jid: 'pavel@example.test', enabled: on, mid: 's1', ...(on ? { name: 'peer-screen' } : {}) });
        if (screen) share(true);
        await w.settle();
        const root = () => w.view()!.shadowRoot!;
        const camera = () => root().querySelector<HTMLElement>('canvas.remote')!;
        const shared = () => root().querySelector<AimCallTile>('aim-call-tile.shared');
        const press = async (el: Element, dx = 0) => {
            el.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: 50, clientY: 500, bubbles: true, composed: true }));
            el.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 50 + dx, clientY: 500, bubbles: true, composed: true }));
            el.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 50 + dx, clientY: 500, bubbles: true, composed: true }));
            await w.settle();
        };
        return { ...w, ev, share, root, camera, shared, press };
    }

    it('the screen has the stage, whole, and the camera is a small button in it that makes it the large one', async () => {
        const c = await call();
        expect(c.shared()).toMatchObject({ stream: 'peer-screen', bare: true });
        expect(c.shared()!.classList.contains('small')).toBe(false);
        expect(c.shared()!.shadowRoot!.querySelector('.name')).toBeNull();
        expect(c.camera().hidden).toBe(false);
        expect(c.camera().classList.contains('small')).toBe(true);
        expect([c.camera().getAttribute('role'), c.camera().tabIndex, c.camera().getAttribute('aria-label')]).toEqual(['button', 0, 'Pavel']);
        const stage = c.root().querySelector('.stage')!;
        expect(stage.classList.contains('peer-screen')).toBe(true);
        expect(c.root().querySelector('.sharing')!.textContent).toBe('Sharing their screen');
        expect(c.root().querySelector('.center')).toBeNull();
        // A tap: they change places, the very same elements.
        const [cam, scr] = [c.camera(), c.shared()];
        await c.press(cam);
        expect([c.camera() === cam, c.shared() === scr]).toEqual([true, true]);
        expect([cam.classList.contains('small'), scr!.classList.contains('small')]).toEqual([false, true]);
        expect([scr!.getAttribute('role'), scr!.getAttribute('aria-label')]).toEqual(['button', "Pavel's screen"]);
        expect(cam.hasAttribute('role')).toBe(false);
        expect(stage.classList.contains('peer-screen')).toBe(false);
        // The keyboard swaps them too.
        scr!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true }));
        await c.settle();
        expect(cam.classList.contains('small')).toBe(true);
    });

    it('dragged, the small one goes to the other corner and ours takes its place; nothing swaps', async () => {
        const c = await call();
        const stage = c.root().querySelector('.stage')!;
        expect(stage.getAttribute('data-corner')).toBe('br');
        c.view()!.getBoundingClientRect = () => new DOMRect(0, 0, 360, 640);
        c.camera().getBoundingClientRect = () => new DOMRect(16, 400, 108, 144);
        await c.press(c.camera(), 220);
        expect(stage.getAttribute('data-corner')).toBe('bl');
        expect(c.camera().classList.contains('small')).toBe(true);
    });

    it('either one over, the other has the stage: no avatar between, the element the same', async () => {
        const c = await call();
        const [cam, scr] = [c.camera(), c.shared()];
        c.ev('PeerState', { audio_muted: false, video_muted: true, held: false });
        await c.settle();
        expect([cam.hidden, c.shared() === scr, scr!.classList.contains('small'), c.root().querySelector('.center')]).toEqual([true, true, false, null]);
        c.ev('PeerState', { audio_muted: false, video_muted: false, held: false });
        c.share(false);
        await c.settle();
        expect(c.shared()).toBeNull();
        expect([cam.hidden, cam.classList.contains('small'), cam.hasAttribute('role'), c.root().querySelector('.sharing')]).toEqual([false, false, false, null]);
    });

    it('the choice outlives the sheet put aside, and a call with one picture knows none of it', async () => {
        const c = await call();
        await c.press(c.camera());
        c.esc(c.sheet()!);
        await c.settle();
        expect(c.sheet()).toBeNull();
        c.store.ui.open('call', { sid: 's' });
        await c.settle();
        expect(c.shared()!.classList.contains('small')).toBe(true);
        // Shared anew, the screen is the large one again.
        c.share(false);
        await c.settle();
        c.share(true);
        await c.settle();
        expect(c.shared()!.classList.contains('small')).toBe(false);
        const one = await call(false);
        expect(one.shared()).toBeNull();
        expect(one.camera().classList.contains('small')).toBe(false);
    });

    it('a voice call in which only a screen is shared shows it on the stage', async () => {
        const w = await window_('native');
        w.transport.event('calls', 'Outgoing', { acc: ACC, sid: 's', to: 'pavel@example.test' });
        w.transport.event('calls', 'Active', { acc: ACC, sid: 's' });
        w.transport.event('calls', 'ScreenShare', { acc: ACC, sid: 's', jid: 'pavel@example.test', enabled: true, mid: 's1', name: 'peer-screen' });
        await w.settle();
        const r = w.view()!.shadowRoot!;
        expect(r.querySelector('.stage')!.classList.contains('stage--video')).toBe(true);
        expect(r.querySelector('aim-call-tile.shared')).not.toBeNull();
        expect(r.querySelector('.center')).toBeNull();
    });

    it('our own screen beside the camera is the self-view only while the camera is off, and no mirror', async () => {
        const c = await call(false);
        c.ev('VideoPreview', { direction: 'preview', name: 'self-screen', source: 'screen' });
        await c.settle();
        const self = c.root().querySelector<HTMLElement>('canvas.self')!;
        expect([self.hidden, self.classList.contains('screen'), self.classList.contains('mirror')]).toEqual([false, false, true]);
        expect(callSinks('s').selfNative.name).toBe('self');
        c.store.callAction('s', 'camera');
        await c.settle();
        expect([self.hidden, self.classList.contains('screen'), self.classList.contains('mirror')]).toEqual([false, true, false]);
        expect(callSinks('s').selfNative.name).toBe('self-screen');
    });
});

describe('why a call failed, in words', () => {
    it('a call lost after it was up says so, one that never came up says the other', () => {
        const over = (endedReason: string, startedAt: number) => stripStatus({ state: 'failed', direction: 'outgoing', endedReason, startedAt });
        for (const why of ['media path failed (ICE/DTLS)', 'media did not come back after the path broke']) {
            expect(over(why, 5)).toBe('The connection was lost.');
            expect(over(why, 0)).toBe('The connection could not be made. Check the network and try again.');
        }
    });

    it('never shows a script error, nor the page\u2019s own "peer connection unavailable"', () => {
        expect(failureText('the call could not be placed (service-unavailable)')).toBe('The call did not reach them.');
        expect(failureText('the caller could not be answered (item-not-found)')).toBe('The caller is no longer there.');
        const setUp = 'The call could not be set up.';
        expect(failureText("peer connection unavailable: Can't find variable: RTCPeerConnection")).toBe(setUp);
        expect(failureText('peer connection unavailable: Failed to construct')).toBe(setUp);
        // Taken by the other side, and no session came; our own device list not answered for (libtacky 18a87d996).
        expect(failureText('the peer reported timeout')).toBe(setUp);
        expect(failureText('the peer reported connectivity-error')).toBe(setUp);
        expect(failureText('the peer reported connectivity-error', true)).toBe('The connection was lost.');
        expect(failureText('the peer reported general-error', true)).toBe('The connection was lost.');
        expect(failureText('the media did not come back after an ICE restart', true)).toBe('The connection was lost.');
        expect(failureText('the peer reported failed-application', true)).toBe(setUp);
        // With the condition since libtacky 1.5.
        expect(failureText('session-initiate rejected: bad-request')).toBe(setUp);
        expect(failureText('session-accept rejected: item-not-found')).toBe(setUp);
        expect(failureText('the server did not answer for our own OMEMO device list, so the call could not be encrypted')).toBe(setUp);
        expect(failureText("Can't find variable: RTCPeerConnection")).toBe(setUp);
        expect(failureText('RTCPeerConnection is not defined')).toBe(setUp);
        expect(failureText("undefined is not an object (evaluating 'pc.addTrack')")).toBe(setUp);
        expect(failureText("TypeError: Cannot read properties of undefined (reading 'addTrack')")).toBe(setUp);
        // What the page says in words itself stays; the known engine reasons keep theirs.
        expect(failureText('relay-unavailable')).toBe("Can't call: your server has no relay");
        expect(failureText('the chat is encrypted now')).toBe('The chat is encrypted now. Call again.');
        expect(failureText('media path failed (ICE/DTLS)')).toBe('The connection could not be made. Check the network and try again.');
        expect(failureText('Microphone access was refused.')).toBe('Microphone access was refused.');
    });
});
