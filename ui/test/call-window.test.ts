// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import type { MediaEngine } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import type { Call } from '../src/state/calls.js';
import {
    CallWindowPage,
    HANGUP_ACK_MS,
    HELLO_AGAIN_MS,
    SNAP_REST_MS,
    callOf,
    callWindowTitle,
    callWindowsOf,
    closeStep,
    fullscreenKey,
    inOrder,
    raisesWindow,
    snapshotOf,
    stampSync,
    useCallWindows,
    type CallSync,
    type CallWindowGuestShell,
    type CallWindowHostShell,
    type CallWindowMode,
    type DisplayCaps,
} from '../src/state/call-window.js';
import type { AimCallDock } from '../src/views/call-dock.js';
import type { AimCallWindow } from '../src/views/call-window-view.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { callSinks, feedNative } from '../src/views/call-media.js';
import { useFrameSource } from '../src/protocol/video-frames.js';
import { dialogMeta, dialogMode } from '../src/state/dialogs.js';
import { useWindowShell, windowFrame, type FrameStatus, type WindowShell } from '../src/state/window-frame.js';
import '../src/views/calls.js';
import '../src/views/call-dock.js';
import '../src/views/call-window-view.js';
import '../src/views/overlays.js';
import { FakeTransport, flush } from './fake-transport.js';

vi.mock('../src/views/call-media.js', async (orig) => {
    const real = await orig<typeof import('../src/views/call-media.js')>();
    return { ...real, feedNative: vi.fn(real.feedNative) };
});

/*
 * The call's own window on the desktop (state/call-window.ts): the main
 * window making, telling, raising and closing it, a window beside the main
 * one only raising it, the browser and the remote engine keeping the sheet
 * and the strip, and the call window's own page -- its mirrored call, its
 * buttons acting in the owner, its close, its tile.
 */

const ACC = 'ann@example.test';
const PEER = 'pavel@example.test';

class BootTransport extends FakeTransport {
    rows: JsonValue = [];
    /** `calls status`'s answer: '' (an engine that adds no video) unless a test says. */
    status: JsonValue = '';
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
            'audio.get_volume': 1,
            'chatlist.get': [{ jid: PEER, name: 'Pavel', source: 'roster', last_activity: 1, callable: true }],
            'calls.list': this.rows,
            'calls.status': this.status,
        };
        const key = `${module}.${method}`;
        const value = key in answers ? answers[key]! : key.endsWith('.list') || key.endsWith('.get') ? [] : '';
        queueMicrotask(() => this.deliver(['result', token, value]));
    }
}

async function booted(engine: MediaEngine = 'native', rows: JsonValue = [], status: JsonValue = '') {
    const transport = new BootTransport(engine);
    transport.rows = rows;
    transport.status = status;
    const backend = new Backend(transport, { timeoutMs: 1000 });
    const store = new Store(backend);
    await backend.start();
    await store.begin();
    await flush();
    return { transport, store };
}

/** The main window's side of the shell, recording. */
function hostShell(opts: { failOpen?: boolean; failRaise?: boolean; shown?: boolean } = {}) {
    const log: string[] = [];
    const syncs: Array<[string, CallSync]> = [];
    let action: ((key: string, action: string) => void) | null = null;
    let hello: ((key: string) => void) | null = null;
    let n = 1;
    const shell: CallWindowHostShell = {
        async open(spec) {
            log.push(`open ${spec.key} raise=${spec.raise} "${spec.title}"`);
            if (opts.failOpen) throw new Error('no window');
            return `call-${++n}`;
        },
        async raise(key) {
            log.push(`raise ${key}`);
            if (opts.failRaise) throw new Error('none');
        },
        async close(key) {
            log.push(`close ${key}`);
        },
        sync(label, s) {
            syncs.push([label, s]);
        },
        onAction(fn) {
            action = fn;
        },
        onHello(fn) {
            hello = fn;
        },
        async screenParent(key) {
            log.push(`parent ${key}`);
            return 'wayland:call-2';
        },
        async notice(key, title, body) {
            // As tauriCallHost: the system's notification only for a window that is down.
            if (opts.shown ?? true) return;
            log.push(`notice ${key} "${title}" "${body}"`);
        },
    };
    return { shell, log, syncs, act: (k: string, a: string) => action?.(k, a), hello: (k: string) => hello?.(k) };
}

// No frame streams under happy-dom: every one is gone at once.
useFrameSource(async () => 'gone');

afterEach(() => {
    document.body.replaceChildren();
    vi.useRealTimers();
});

describe('the call window, plain parts', () => {
    it('raises the window for a call placed or ringing, not one found running or over', () => {
        expect(raisesWindow('calling')).toBe(true);
        expect(raisesWindow('ringing')).toBe(true);
        expect(raisesWindow('connecting')).toBe(true);
        expect(raisesWindow('active')).toBe(false);
        expect(raisesWindow('ended')).toBe(false);
    });

    it('asks before closing a call that is up, and ends one ringing without asking', () => {
        expect(closeStep({ state: 'active', direction: 'outgoing' })).toBe('confirm');
        expect(closeStep({ state: 'connecting', direction: 'incoming' })).toBe('confirm');
        expect(closeStep({ state: 'ringing', direction: 'incoming' })).toBe('reject');
        expect(closeStep({ state: 'ringing', direction: 'outgoing' })).toBe('hangup');
        expect(closeStep({ state: 'calling', direction: 'outgoing' })).toBe('hangup');
        expect(closeStep({ state: 'ended', direction: 'outgoing' })).toBe('dismiss');
        expect(closeStep({ state: 'failed', direction: 'incoming' })).toBe('dismiss');
        expect(closeStep(null)).toBe('close');
    });

    it('takes F11 and macOS Cmd+Ctrl+F for full screen, nothing else', () => {
        const k = (key: string, mods: Partial<Record<'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey', boolean>> = {}) =>
            fullscreenKey({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });
        expect(k('F11')).toBe(true);
        expect(k('F11', { altKey: true })).toBe(false);
        expect(k('f', { metaKey: true, ctrlKey: true })).toBe(true);
        expect(k('F', { metaKey: true, ctrlKey: true, shiftKey: true })).toBe(true);
        expect(k('f', { ctrlKey: true })).toBe(false);
        expect(k('f', { metaKey: true })).toBe(false);
        expect(k('Escape')).toBe(false);
    });

    it("tells a window the call without the page's own streams", () => {
        const stream = {} as MediaStream;
        const c = { key: 'k', sid: 's', remoteStream: stream, localStream: stream, muted: true } as unknown as Call;
        const snap = snapshotOf(c);
        expect('remoteStream' in snap || 'localStream' in snap).toBe(false);
        expect(JSON.parse(JSON.stringify(snap))).toEqual({ key: 'k', sid: 's', muted: true });
        expect(callOf(snap)).toMatchObject({ key: 'k', remoteStream: null, localStream: null, muted: true });
    });

    it("is the call dialog's window surface, which the policy never picks", () => {
        const meta = dialogMeta('call');
        expect(meta.surfaces).toEqual(['modal', 'window']);
        const env = { platform: 'desktop', width: 1400, phone: false, room: 2000, settings: { detailsPane: 'sidebar', dialogMode: 'auto' } } as const;
        expect(dialogMode('call', meta, { sid: 's' }, env, { openChat: '', activeAccount: '' })).toBe('modal');
    });

    it('titles the window after the peer', () => {
        expect(callWindowTitle('Pavel')).toBe('Call with Pavel');
    });
});

describe('the main window owns the call windows', () => {
    it('opens a window raised for a call placed, tells it the call as it changes, and acts on its buttons', async () => {
        const { transport, store } = await booted();
        const h = hostShell();
        useCallWindows(store, h.shell, true);
        transport.event('calls', 'Outgoing', { acc: ACC, sid: 's1', to: PEER, video: true });
        await flush();
        expect(h.log).toEqual([`open s1 raise=true "Call with Pavel"`]);
        expect(h.syncs.at(-1)).toEqual(['call-2', { key: 's1', call: expect.objectContaining({ key: 's1', state: 'calling', peer: PEER }), engine: 'native' }]);
        const told = h.syncs.length;
        transport.event('calls', 'VideoTrack', { acc: ACC, sid: 's1', name: 'tv-1' });
        await flush();
        expect(h.syncs.length).toBe(told + 1);
        expect(h.syncs.at(-1)![1].call).toMatchObject({ remoteVideoName: 'tv-1', video: true });
        // A change to nothing of this call tells nothing again.
        transport.event('roster', 'Changed', { acc: ACC });
        await flush();
        expect(h.syncs.length).toBe(told + 1);
        // The window's page asks again when it is up.
        h.hello('s1');
        expect(h.syncs.length).toBe(told + 2);
        // Its hang-up acts here, as the sheet's would.
        h.act('s1', 'hangup');
        expect(transport.calls('calls', 'hangup')).toHaveLength(1);
        expect(store.state.calls.s1?.state).toBe('ended');
        // Raising the window takes the place of the sheet.
        store.callAction('s1', 'expand');
        await flush();
        expect(h.log.at(-1)).toBe('raise s1');
        expect(store.ui.state.sheets.some((s) => s.kind === 'call')).toBe(false);
        // Dismissed: the window is told and closed.
        store.callAction('s1', 'dismiss');
        await flush();
        expect(h.syncs.at(-1)).toEqual(['call-2', { key: 's1', call: null, engine: 'native' }]);
        expect(h.log.at(-1)).toBe('close s1');
    });

    it('says a refused video in the call window, not under it in the main window, and a notice in the system once when that window is down (#154)', async () => {
        const { transport, store } = await booted('native', [], { media: { backend: 'webrtc' }, backends: {}, screen: true });
        const h = hostShell({ shown: false });
        useCallWindows(store, h.shell, true);
        transport.event('calls', 'Outgoing', { acc: ACC, sid: 's1', to: PEER, video: false });
        transport.event('calls', 'Active', { acc: ACC, sid: 's1' });
        await flush();
        const toasts: string[] = [];
        store.ui.toast = (m: string) => void toasts.push(m);
        store.callAction('s1', 'camera');
        await flush();
        transport.event('calls', 'Renegotiated', { acc: ACC, sid: 's1', video_local: false, video_remote: false, rejected: true, reason: 'content-reject' });
        await flush();
        expect(toasts).toEqual([]);
        expect(store.state.calls.s1!.warning).toBe('Pavel cannot receive video');
        expect(h.syncs.at(-1)![1].call).toMatchObject({ warning: 'Pavel cannot receive video' });
        expect(h.log.filter((l) => l.startsWith('notice'))).toEqual(['notice s1 "Call with Pavel" "Pavel cannot receive video"']);
        // The same words again are not a new notice.
        transport.event('calls', 'VideoTrack', { acc: ACC, sid: 's1', name: 'tv-1' });
        await flush();
        expect(h.log.filter((l) => l.startsWith('notice')).length).toBe(1);
    });

    it('keeps the toast for a refused video where the call has no window, and names the call window to the screen picker (#155)', async () => {
        const { transport, store } = await booted('native', [], { media: { backend: 'webrtc' }, backends: {}, screen: true });
        const toasts: string[] = [];
        store.ui.toast = (m: string) => void toasts.push(m);
        transport.event('calls', 'Outgoing', { acc: ACC, sid: 's1', to: PEER, video: false });
        transport.event('calls', 'Active', { acc: ACC, sid: 's1' });
        await flush();
        store.callAction('s1', 'camera');
        await flush();
        transport.event('calls', 'Renegotiated', { acc: ACC, sid: 's1', video_local: false, video_remote: false, rejected: true, reason: 'content-reject' });
        await flush();
        expect(toasts).toEqual(['Pavel cannot receive video']);
        const h = hostShell();
        useCallWindows(store, h.shell, true);
        expect(await store.callEngine.screenParent('s1')).toBe('wayland:call-2');
        expect(h.log).toContain('parent s1');
    });

    it('raises the window of a call ringing at us once, and never again for its changes', async () => {
        const { transport, store } = await booted();
        const h = hostShell();
        useCallWindows(store, h.shell, true);
        transport.event('calls', 'Incoming', { acc: ACC, sid: 'in', from: PEER });
        await flush();
        transport.event('calls', 'Active', { acc: ACC, sid: 'in' });
        transport.event('calls', 'Warning', { acc: ACC, sid: 'in', text: 'x' });
        await flush();
        expect(h.log.filter((l) => l.startsWith('open'))).toEqual([`open in raise=true "Call with Pavel"`]);
        expect(h.log.some((l) => l.startsWith('raise'))).toBe(false);
    });

    it('says a ring is a ring, and tells the shell once when it stops ringing (macos-9)', async () => {
        const { transport, store } = await booted();
        const h = hostShell();
        const specs: Array<{ key: string; ringing?: boolean }> = [];
        const open = h.shell.open.bind(h.shell);
        h.shell.open = (spec) => {
            specs.push(spec);
            return open(spec);
        };
        h.shell.rang = async (key) => {
            h.log.push(`rang ${key}`);
        };
        useCallWindows(store, h.shell, true);
        transport.event('calls', 'Incoming', { acc: ACC, sid: 'in', from: PEER });
        await flush();
        expect(specs).toEqual([expect.objectContaining({ key: 'in', raise: true, ringing: true })]);
        expect(h.log).not.toContain('rang in');
        transport.event('calls', 'Active', { acc: ACC, sid: 'in' });
        await flush();
        transport.event('calls', 'Warning', { acc: ACC, sid: 'in', text: 'x' });
        await flush();
        expect(h.log.filter((l) => l === 'rang in')).toHaveLength(1);
        // A call we place is no ring, and nothing stops for it.
        transport.event('calls', 'Outgoing', { acc: ACC, sid: 'out', to: PEER, video: false });
        await flush();
        expect(specs.at(-1)).toEqual(expect.not.objectContaining({ ringing: true }));
        store.callAction('out', 'dismiss');
        await flush();
        expect(h.log).not.toContain('rang out');
    });

    it('tells the shell the ring stopped when the ringing call goes away unanswered (macos-9)', async () => {
        const { transport, store } = await booted();
        const h = hostShell();
        h.shell.rang = async (key) => {
            h.log.push(`rang ${key}`);
        };
        useCallWindows(store, h.shell, true);
        transport.event('calls', 'Incoming', { acc: ACC, sid: 'gone', from: PEER });
        await flush();
        transport.event('calls', 'Ended', { acc: ACC, sid: 'gone', reason: 'cancel' });
        await flush();
        store.callAction('gone', 'dismiss');
        await flush();
        expect(h.log.filter((l) => l === 'rang gone')).toHaveLength(1);
    });

    it('makes the window back without the focus for a call found running after a reload', async () => {
        const rows = [{ sid: 'r1', peer: PEER, state: 'active', direction: 'outgoing', video_local: false, video_remote: false, peer_ringing: false }];
        const { store } = await booted('native', rows);
        const h = hostShell();
        useCallWindows(store, h.shell, true);
        await flush();
        expect(h.log).toEqual([`open r1 raise=false "Call with Pavel"`]);
    });

    it('keeps the call in the sheet when its window cannot be made', async () => {
        const { transport, store } = await booted();
        const h = hostShell({ failOpen: true });
        const w = useCallWindows(store, h.shell, true);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const changed = vi.fn();
        w.subscribe(changed);
        transport.event('calls', 'Outgoing', { acc: ACC, sid: 'f', to: PEER });
        await flush();
        warn.mockRestore();
        expect(w.covers('f')).toBe(false);
        expect(changed).toHaveBeenCalled();
        expect(store.ui.state.sheets.filter((s) => s.kind === 'call').map((s) => s.props.sid)).toEqual(['f']);
    });

    it('is the store\'s feature, active with the native engine, and opens nothing while no call is up', async () => {
        const { store } = await booted();
        const h = hostShell();
        const w = useCallWindows(store, h.shell, true);
        expect(w.active).toBe(true);
        expect(h.log).toEqual([]);
        expect(callWindowsOf(store)).toBe(w);
        expect(useCallWindows(store, h.shell, true)).toBe(w);
    });
});

describe('a window beside the main one', () => {
    it('opens no call window, raises the one there is, and falls back on its sheet without one', async () => {
        const { transport, store } = await booted();
        const h = hostShell({ failRaise: true });
        const w = useCallWindows(store, h.shell, false);
        transport.event('calls', 'Outgoing', { acc: ACC, sid: 'b', to: PEER });
        await flush();
        expect(h.log).toEqual([]);
        expect(w.covers('b')).toBe(true);
        h.act('b', 'hangup');
        expect(transport.calls('calls', 'hangup')).toHaveLength(0);
        w.raise('b');
        await flush();
        expect(h.log).toEqual(['raise b']);
        expect(w.covers('b')).toBe(false);
        expect(store.ui.state.sheets.some((s) => s.kind === 'call')).toBe(true);
    });
});

describe('without call windows (the browser, the remote engine)', () => {
    it('opens none with the remote engine, whose streams cannot leave the page', async () => {
        const { transport, store } = await booted('remote');
        const h = hostShell();
        const w = useCallWindows(store, h.shell, true);
        transport.event('calls', 'Outgoing', { acc: ACC, sid: 'w', to: PEER });
        await flush();
        expect(h.log).toEqual([]);
        expect(w.covers('w')).toBe(false);
        store.callAction('w', 'expand');
        expect(store.ui.state.sheets.some((s) => s.kind === 'call')).toBe(true);
    });

    it('has none at all where no shell put them in (the browser build)', async () => {
        const { store } = await booted();
        expect(callWindowsOf(store)).toBeNull();
        expect(store.expandCall).toBeNull();
    });
});

/** The dock and the overlays over a booted store, as the shell mounts them. */
async function mainWindow(withWindows: boolean, owner = true) {
    const b = await booted();
    const h = hostShell();
    if (withWindows) useCallWindows(b.store, h.shell, owner);
    const dock = document.createElement('aim-call-dock') as AimCallDock;
    dock.store = b.store;
    document.body.append(dock);
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = b.store;
    document.body.append(overlays);
    const settle = async () => {
        await flush();
        await dock.updateComplete;
        await overlays.updateComplete;
    };
    await settle();
    return { ...b, h, dock, overlays, settle };
}

describe('the dock beside a call window', () => {
    it('opens no sheet, draws no frames, and shows "Return to call", which brings the window up', async () => {
        const m = await mainWindow(true);
        vi.mocked(feedNative).mockClear();
        m.transport.event('calls', 'Outgoing', { acc: ACC, sid: 'd', to: PEER, video: true });
        m.transport.event('calls', 'VideoTrack', { acc: ACC, sid: 'd', name: 'tv-9' });
        await m.settle();
        expect(m.overlays.shadowRoot!.querySelector('[data-kind=call]')).toBeNull();
        expect(vi.mocked(feedNative).mock.calls.every(([, remote, self]) => remote === '' && self === '')).toBe(true);
        const chip = m.dock.shadowRoot!.querySelector<HTMLElement>('.strip[data-sid=d]')!;
        expect(chip.dataset.windowed).toBe('true');
        expect(chip.querySelector('.chip-word')!.textContent!.trim()).toBe('Return to call');
        chip.querySelector<HTMLButtonElement>('.restore')!.click();
        await m.settle();
        expect(m.h.log.at(-1)).toBe('raise d');
        // Its quick buttons act as the strip's did.
        chip.querySelector<HTMLButtonElement>('[data-action=hangup]')!.click();
        expect(m.transport.calls('calls', 'hangup')).toHaveLength(1);
    });

    it('in the browser build keeps the sheet and the strip, frames and all', async () => {
        const m = await mainWindow(false);
        vi.mocked(feedNative).mockClear();
        m.transport.event('calls', 'Outgoing', { acc: ACC, sid: 'e', to: PEER, video: true });
        m.transport.event('calls', 'VideoTrack', { acc: ACC, sid: 'e', name: 'tv-8' });
        await m.settle();
        expect(m.overlays.shadowRoot!.querySelector('[data-kind=call]')).not.toBeNull();
        expect(vi.mocked(feedNative)).toHaveBeenCalledWith('e', 'tv-8', '');
        expect(m.dock.shadowRoot!.querySelector('.strip--chip')).toBeNull();
    });
});

/** The call window's side of the shell, recording. */
function guestShell(mode: Partial<CallWindowMode> = {}, caps?: DisplayCaps) {
    const log: string[] = [];
    const ears: { sync?: (s: CallSync) => void; mode?: (m: CallWindowMode) => void; close?: () => void; moved?: () => void } = {};
    let fs = mode.fullscreen ?? false;
    const shell: CallWindowGuestShell = {
        attach: async () => ({ key: 'k1', acc: ACC, sid: 'k1', mini: false, pinned: false, fullscreen: false, ...mode }),
        hello: (key) => log.push(`hello ${key}`),
        act: (key, action) => log.push(`act ${key} ${action}`),
        onSync: async (fn) => void (ears.sync = fn),
        onMode: async (fn) => void (ears.mode = fn),
        onClose: async (fn) => void (ears.close = fn),
        onMoved: (fn) => (ears.moved = fn),
        done: async (hangUp) => void log.push(hangUp ? `done, shell ${hangUp}` : 'done'),
        mini: async (on) => {
            log.push(`mini ${on}`);
            ears.mode?.({ mini: on, pinned: false, fullscreen: false });
        },
        pin: async (on) => void log.push(`pin ${on}`),
        fullscreen: async (on) => {
            fs = on ?? !fs;
            log.push(`fullscreen ${fs}`);
            return fs;
        },
        snap: async () => void log.push('snap'),
        drag: async (touch) => void log.push(touch ? 'drag touch' : 'drag'),
        setTitle: (title) => log.push(`title ${title}`),
        ...(caps ? { displayCaps: async () => caps } : {}),
    };
    return { shell, log, ears };
}

function liveCall(over: Partial<Call> = {}): CallSync {
    const c = {
        key: 'k1',
        sid: 'k1',
        acc: ACC,
        peer: PEER,
        direction: 'outgoing',
        state: 'active',
        video: false,
        muted: false,
        cameraOff: false,
        startedAt: Date.now() - 5000,
        endedReason: '',
        warning: '',
        encryption: 'none',
        trust: '',
        sas: [],
        sasGateway: false,
        dtlsLocal: '',
        dtlsRemote: '',
        reconnecting: false,
        peerMuted: false,
        peerCameraOff: false,
        peerHeld: false,
        endedAt: 0,
        remoteVideoName: '',
        selfVideoName: '',
        remoteStream: null,
        localStream: null,
        ...over,
    } as Call;
    return { key: 'k1', call: snapshotOf(c), engine: 'native' };
}

async function callWindow(mode: Partial<CallWindowMode> = {}, caps?: DisplayCaps) {
    const g = guestShell(mode, caps);
    const transport = new BootTransport('native');
    const backend = new Backend(transport, { timeoutMs: 1000 });
    const store = new Store(backend);
    const page = new CallWindowPage(store, g.shell);
    await page.start();
    await backend.start();
    await store.begin(ACC);
    await flush();
    return { ...g, transport, store, page };
}

describe("the call window's page", () => {
    it('asks for its call once up, shows the call it is told, and sends its buttons to the owner', async () => {
        const w = await callWindow();
        expect(w.log).toEqual(['hello k1']);
        expect(w.store.callsMirrored).toBe(true);
        w.ears.sync!(liveCall());
        expect(w.page.call?.state).toBe('active');
        expect(w.store.state.mediaEngine).toBe('native');
        w.store.callAction('k1', 'mute');
        expect(w.log.at(-1)).toBe('act k1 mute');
        expect(w.transport.calls('audio', 'set_volume')).toHaveLength(0);
        // Its own engine hears nothing: the owner's is the one that holds calls.
        w.transport.event('calls', 'Incoming', { acc: ACC, sid: 'other', from: PEER });
        await flush();
        expect(Object.keys(w.store.state.calls)).toEqual(['k1']);
        expect(w.transport.calls('calls', 'list')).toHaveLength(0);
        // Another window's call is not this one's.
        w.ears.sync!({ ...liveCall(), key: 'k2' });
        expect(Object.keys(w.store.state.calls)).toEqual(['k1']);
        w.ears.sync!({ key: 'k1', call: null, engine: 'native' });
        expect(w.page.call).toBeNull();
    });

    it('asks "End the call?" when the window is closed under a call that is up, and goes once answered', async () => {
        const w = await callWindow();
        w.ears.sync!(liveCall());
        w.ears.close!();
        expect(w.page.confirming).toBe(true);
        expect(w.log).not.toContain('done');
        w.page.cancelClose();
        expect(w.page.confirming).toBe(false);
        w.ears.close!();
        w.page.confirmEnd();
        await flush();
        // The hang-up goes to the owner; the window waits for the call told back as over.
        expect(w.log.at(-1)).toBe('act k1 hangup');
        w.ears.sync!(liveCall({ state: 'ended' }));
        await flush();
        expect(w.log.slice(-2)).toEqual(['act k1 hangup', 'done']);
        // Asked again, nothing more happens.
        w.page.close();
        expect(w.log.filter((l) => l.startsWith('done'))).toHaveLength(1);
    });

    it('declines a call ringing at us, puts one over away, and closes an empty window, with no question', async () => {
        for (const [over, want] of [
            [{ state: 'ringing', direction: 'incoming' }, ['act k1 reject', 'done']],
            [{ state: 'ended' }, ['act k1 dismiss', 'done']],
        ] as const) {
            const w = await callWindow();
            w.ears.sync!(liveCall(over as Partial<Call>));
            w.ears.close!();
            await flush();
            // The owner tells the declined call gone.
            if (over.state === 'ringing') w.ears.sync!({ key: 'k1', call: null, engine: 'native' });
            await flush();
            expect(w.log.slice(1)).toEqual(want);
        }
        const w = await callWindow();
        w.ears.sync!({ key: 'k1', call: null, engine: 'native' });
        w.ears.close!();
        await flush();
        expect(w.log.slice(1)).toEqual(['done']);
    });

    it('asks before closing when the main window never told it its call, and then leaves the hang-up to the shell (delta audit M1)', async () => {
        const w = await callWindow();
        w.ears.close!();
        await flush();
        // It cannot know the call is not up: asked, nothing ended.
        expect(w.page.confirming).toBe(true);
        expect(w.log.slice(1).filter((l) => !l.startsWith('hello'))).toEqual([]);
        w.page.cancelClose();
        w.ears.close!();
        w.page.confirmEnd();
        await flush();
        expect(w.log.filter((l) => !l.startsWith('hello'))).toEqual(['done, shell hangup']);
    });

    it('asks the owner again until it tells the call, and stops once it has (delta audit M1)', async () => {
        vi.useFakeTimers();
        try {
            const w = guestShell();
            const page = new CallWindowPage(new Store(new Backend(new BootTransport('native'), { timeoutMs: 1000 })), w.shell);
            await page.start();
            expect(w.log).toEqual(['hello k1']);
            await vi.advanceTimersByTimeAsync(HELLO_AGAIN_MS * 2 + 10);
            expect(w.log).toEqual(['hello k1', 'hello k1', 'hello k1']);
            w.ears.sync!(liveCall());
            await vi.advanceTimersByTimeAsync(HELLO_AGAIN_MS * 4);
            expect(w.log.filter((l) => l === 'hello k1')).toHaveLength(3);
        } finally {
            vi.useRealTimers();
        }
    });

    it('has its listeners in place before it says it is up and asks for the call', async () => {
        const order: string[] = [];
        const g = guestShell();
        const listen = (name: string) => () => new Promise<void>((r) => setTimeout(() => (order.push(name), r()), 5));
        const shell: CallWindowGuestShell = {
            ...g.shell,
            onSync: listen('sync'),
            onMode: listen('mode'),
            onClose: listen('close'),
            attach: async () => (order.push('attach'), g.shell.attach()),
            hello: (key) => void order.push(`hello ${key}`),
        };
        const store = new Store(new Backend(new BootTransport('native'), { timeoutMs: 1000 }));
        await new CallWindowPage(store, shell).start();
        expect(order.slice(0, 3).sort()).toEqual(['close', 'mode', 'sync']);
        expect(order.slice(3)).toEqual(['attach', 'hello k1']);
    });

    it('leaves the hang-up to the shell when the main window does not take it in time (delta audit Low 9)', async () => {
        try {
            for (const [over, step] of [
                [{}, 'hangup'],
                [{ state: 'ringing', direction: 'incoming' }, 'reject'],
            ] as const) {
                vi.useRealTimers();
                const w = await callWindow();
                vi.useFakeTimers();
                w.ears.sync!(liveCall(over as Partial<Call>));
                w.ears.close!();
                if (w.page.confirming) w.page.confirmEnd();
                await vi.advanceTimersByTimeAsync(HANGUP_ACK_MS - 100);
                expect(w.log.at(-1)).toBe(`act k1 ${step}`);
                // The main window reloading: no word back.
                await vi.advanceTimersByTimeAsync(200);
                expect(w.log.at(-1)).toBe(`done, shell ${step}`);
                // A late word changes nothing.
                w.ears.sync!({ key: 'k1', call: null, engine: 'native' });
                expect(w.log.filter((l) => l.startsWith('done'))).toHaveLength(1);
            }
        } finally {
            vi.useRealTimers();
        }
    });

    it('drops the question when the call ends under it', async () => {
        const w = await callWindow();
        w.ears.sync!(liveCall());
        w.page.close();
        w.ears.sync!(liveCall({ state: 'ended' }));
        expect(w.page.confirming).toBe(false);
    });

    it('toggles full screen with F11 and leaves it with Esc', async () => {
        const w = await callWindow();
        expect(w.page.onKey({ key: 'F11', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false })).toBe(true);
        await flush();
        expect(w.page.mode.fullscreen).toBe(true);
        expect(w.page.onKey({ key: 'Escape', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false })).toBe(true);
        await flush();
        expect(w.page.mode.fullscreen).toBe(false);
        expect(w.page.onKey({ key: 'Escape', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false })).toBe(false);
        expect(w.log.filter((l) => l.startsWith('fullscreen'))).toEqual(['fullscreen true', 'fullscreen false']);
    });

    it('puts the tile in its corner once a drag rests, and not after its own snap', async () => {
        const w = await callWindow({ mini: true });
        vi.useFakeTimers();
        w.ears.moved!();
        w.ears.moved!();
        await vi.advanceTimersByTimeAsync(SNAP_REST_MS - 50);
        expect(w.log).not.toContain('snap');
        await vi.advanceTimersByTimeAsync(100);
        expect(w.log.filter((l) => l === 'snap')).toHaveLength(1);
        // The move the snap itself causes.
        w.ears.moved!();
        await vi.advanceTimersByTimeAsync(SNAP_REST_MS + 10);
        expect(w.log.filter((l) => l === 'snap')).toHaveLength(1);
        // Out of the tile, a move is the window's own.
        w.ears.mode!({ mini: false, pinned: false, fullscreen: false });
        await vi.advanceTimersByTimeAsync(1000);
        w.ears.moved!();
        await vi.advanceTimersByTimeAsync(1000);
        expect(w.log.filter((l) => l === 'snap')).toHaveLength(1);
    });

    it('does not snap the tile where the shell cannot place a window (native Wayland, linux-10)', async () => {
        const w = await callWindow({ mini: true }, { can_place: false, wayland: true });
        expect(w.page.canPlace).toBe(false);
        vi.useFakeTimers();
        w.ears.moved!();
        await vi.advanceTimersByTimeAsync(SNAP_REST_MS + 100);
        expect(w.log).not.toContain('snap');
    });

    it('can place the window when the shell says so or says nothing', async () => {
        expect((await callWindow({}, { can_place: true, wayland: false })).page.canPlace).toBe(true);
        expect((await callWindow()).page.canPlace).toBe(true);
    });
});

describe('<aim-call-window>', () => {
    async function mounted(mode: Partial<CallWindowMode> = {}, caps?: DisplayCaps) {
        const w = await callWindow(mode, caps);
        const el = document.createElement('aim-call-window') as AimCallWindow;
        el.store = w.store;
        el.page = w.page;
        document.body.append(el);
        await el.updateComplete;
        const settle = async () => {
            await flush();
            await el.updateComplete;
        };
        return { ...w, el, settle };
    }

    it('waits for its call, then draws the call screen with the window buttons, titled after the peer', async () => {
        const m = await mounted();
        expect(m.el.shadowRoot!.querySelector('.wait')!.textContent).toContain('Connecting…');
        m.ears.sync!(liveCall());
        await m.settle();
        const view = m.el.shadowRoot!.querySelector('aim-call-view')!;
        expect(view).not.toBeNull();
        await view.updateComplete;
        expect(m.log).toContain('title Call with Pavel');
        expect(document.title).toBe('Call with Pavel');
        const tools = [...view.shadowRoot!.querySelectorAll<HTMLButtonElement>('.wintools button')].map((b) => b.dataset.tool);
        expect(tools).toEqual(['pin', 'fullscreen', 'mini']);
        view.shadowRoot!.querySelector<HTMLButtonElement>('[data-tool=pin]')!.click();
        view.shadowRoot!.querySelector<HTMLButtonElement>('[data-tool=fullscreen]')!.click();
        await m.settle();
        expect(m.log).toContain('pin true');
        expect(m.log).toContain('fullscreen true');
        // Its Hang up acts in the owner.
        view.shadowRoot!.querySelector<HTMLButtonElement>('[data-action=hangup]')!.click();
        expect(m.log.at(-1)).toBe('act k1 hangup');
        // F11 from anywhere in the window.
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F11' }));
        await m.settle();
        expect(m.log.filter((l) => l.startsWith('fullscreen')).at(-1)).toBe('fullscreen false');
    });

    it('has no pin where the shell cannot keep a window on top (native Wayland)', async () => {
        const m = await mounted({}, { can_place: false, wayland: true });
        m.ears.sync!(liveCall());
        await m.settle();
        const view = m.el.shadowRoot!.querySelector('aim-call-view')!;
        await view.updateComplete;
        const tools = [...view.shadowRoot!.querySelectorAll<HTMLButtonElement>('.wintools button')].map((b) => b.dataset.tool);
        expect(tools).toEqual(['fullscreen', 'mini']);
    });

    it('minimised, is a tile with the avatar, Mute and Hang up, and a click brings the window back', async () => {
        const m = await mounted();
        m.ears.sync!(liveCall());
        await m.settle();
        m.el.shadowRoot!.querySelector('aim-call-view')!.dispatchEvent(new CustomEvent('window-tool', { detail: { tool: 'mini' }, bubbles: true, composed: true }));
        await m.settle();
        expect(m.log).toContain('mini true');
        const tile = m.el.shadowRoot!.querySelector<HTMLElement>('.tile')!;
        expect(tile).not.toBeNull();
        expect(m.el.shadowRoot!.querySelector('aim-call-view')).toBeNull();
        expect(tile.querySelector('.face aim-avatar')).not.toBeNull();
        expect([...tile.querySelectorAll<HTMLButtonElement>('.buttons button')].map((b) => b.dataset.action)).toEqual(['mute', 'hangup', 'restore']);
        tile.querySelector<HTMLButtonElement>('[data-action=mute]')!.click();
        expect(m.log.at(-1)).toBe('act k1 mute');
        // A press and a let-go without moving: the window back.
        tile.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerId: 1, clientX: 10, clientY: 10, bubbles: true }));
        tile.dispatchEvent(new PointerEvent('pointerup', { button: 0, pointerId: 1, clientX: 11, clientY: 10, bubbles: true }));
        await m.settle();
        expect(m.log.at(-1)).toBe('mini false');
        expect(m.el.shadowRoot!.querySelector('aim-call-view')).not.toBeNull();
    });

    it('drags the tile when the pointer moves past the slop, and draws the peer on it once they send video', async () => {
        const m = await mounted({ mini: true });
        m.ears.sync!(liveCall({ video: true, remoteVideoName: 'tv-3' }));
        await m.settle();
        const tile = m.el.shadowRoot!.querySelector<HTMLElement>('.tile')!;
        const pic = tile.querySelector<HTMLElement>('.pic')!;
        expect(pic.querySelector('canvas.remote')).not.toBeNull();
        expect(pic.querySelector<HTMLCanvasElement>('canvas.remote')!.hidden).toBe(false);
        tile.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerId: 2, clientX: 10, clientY: 10, bubbles: true }));
        tile.dispatchEvent(new PointerEvent('pointermove', { button: 0, pointerId: 2, clientX: 30, clientY: 10, bubbles: true }));
        tile.dispatchEvent(new PointerEvent('pointerup', { button: 0, pointerId: 2, clientX: 30, clientY: 10, bubbles: true }));
        await m.settle();
        expect(m.log).toContain('drag');
        expect(m.log).not.toContain('mini false');
    });

    it('the tile shows the peer\'s shared screen, whole, or the camera once that is the large one', async () => {
        const m = await mounted({ mini: true });
        const both = { video: true, remoteVideoName: 'tv-3', peerScreenMid: 's1', peerScreenName: 'tv-4' };
        m.ears.sync!(liveCall(both));
        await m.settle();
        const pic = () => m.el.shadowRoot!.querySelector<HTMLElement>('.tile .pic')!;
        expect(pic().querySelector('aim-call-tile')).toMatchObject({ stream: 'tv-4', bare: true });
        expect(pic().querySelector('canvas.remote')).toBeNull();
        callSinks('k1').cameraFirst = true;
        m.ears.sync!(liveCall({ ...both, muted: true }));
        await m.settle();
        expect(pic().querySelector('aim-call-tile')).toBeNull();
        expect(pic().querySelector<HTMLCanvasElement>('canvas.remote')!.hidden).toBe(false);
        // The camera off: the screen whatever was picked.
        m.ears.sync!(liveCall({ ...both, peerCameraOff: true }));
        await m.settle();
        expect(pic().querySelector('aim-call-tile')).not.toBeNull();
    });

    it('drags the tile by a finger through the shell’s touch move, by the mouse through the pointer’s (forge #82)', async () => {
        const m = await mounted({ mini: true });
        m.ears.sync!(liveCall());
        await m.settle();
        const tile = m.el.shadowRoot!.querySelector<HTMLElement>('.tile')!;
        const drag = (pointerType: string, pointerId: number) => {
            tile.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerId, pointerType, clientX: 10, clientY: 10, bubbles: true }));
            tile.dispatchEvent(new PointerEvent('pointermove', { button: 0, pointerId, pointerType, clientX: 10, clientY: 30, bubbles: true }));
            tile.dispatchEvent(new PointerEvent('pointerup', { button: 0, pointerId, pointerType, clientX: 10, clientY: 30, bubbles: true }));
        };
        drag('touch', 3);
        await m.settle();
        expect(m.log.filter((l) => l.startsWith('drag'))).toEqual(['drag touch']);
        drag('mouse', 4);
        drag('pen', 5);
        await m.settle();
        expect(m.log.filter((l) => l.startsWith('drag'))).toEqual(['drag touch', 'drag', 'drag']);
        expect(m.log).not.toContain('mini false');
    });

    it('shows "End the call?" over the call when its close is asked, with End call and Cancel', async () => {
        const m = await mounted();
        m.ears.sync!(liveCall());
        await m.settle();
        m.ears.close!();
        await m.settle();
        const dialog = m.el.shadowRoot!.querySelector<HTMLElement>('.confirm')!;
        expect(dialog.textContent).toContain('End the call?');
        expect(dialog.textContent).toContain('Closing this window ends the call with Pavel.');
        dialog.querySelector<HTMLButtonElement>('[data-action=end]')!.click();
        m.ears.sync!(liveCall({ state: 'ended' }));
        await m.settle();
        expect(m.log.slice(-2)).toEqual(['act k1 hangup', 'done']);
    });

    it('holds "End the call?" as a modal layer: the call inert behind it, the focus on Cancel, Tab round it, Esc its Cancel (delta audit Low 10)', async () => {
        const m = await mounted();
        m.ears.sync!(liveCall());
        await m.settle();
        m.ears.close!();
        await m.settle();
        const root = m.el.shadowRoot!;
        const dialog = root.querySelector<HTMLElement>('.confirm')!;
        expect(root.querySelector<HTMLElement>('.screen')!.inert).toBe(true);
        expect(dialog.inert).toBe(false);
        expect(root.activeElement).toBe(dialog.querySelector('[data-action=keep]'));
        const tabKey = () => {
            const e = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, composed: true, cancelable: true });
            root.activeElement!.dispatchEvent(e);
            return e;
        };
        expect(tabKey().defaultPrevented).toBe(false);
        (dialog.querySelector('[data-action=end]') as HTMLElement).focus();
        expect(tabKey().defaultPrevented).toBe(true);
        expect(root.activeElement).toBe(dialog.querySelector('[data-action=keep]'));
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
        await m.settle();
        expect(m.page.confirming).toBe(false);
        expect(root.querySelector('.confirm')).toBeNull();
        expect(root.querySelector<HTMLElement>('.screen')!.inert).toBe(false);
        // Esc was the question's alone: the call goes on, nothing sent.
        expect(m.log.filter((l) => l.startsWith('act') || l.startsWith('done'))).toEqual([]);
    });

    it('asks with no name in a window that has not heard its call', async () => {
        const m = await mounted();
        m.ears.close!();
        await m.settle();
        expect(m.el.shadowRoot!.querySelector('.confirm')!.textContent).toContain('Closing this window ends the call.');
    });
});

describe("the call window's own title bar (the user, 2026-10-31: \"call window does not respect system theme in gnome\")", () => {
    /**
     * The call window's shell, as the page's (state/window-frame.ts): on
     * Linux made without the system's frame (`bare`), the shell saying the
     * page draws the title bar except on the tile (window_frame.rs,
     * call_windows.rs draws_title_bar); with `bare` off the system's.
     */
    function frameShell(bare: boolean) {
        const calls: string[] = [];
        const at = { mini: false, reads: 0 };
        const shell: WindowShell = {
            status: async (): Promise<FrameStatus> => {
                at.reads++;
                return { available: true, platform: 'linux', csd: bare && !at.mini, overlay: false, systemTitleBar: !bare };
            },
            desktop: async () => ({ buttonLayout: ':minimize,maximize,close', doubleClick: 'toggle-maximize' }),
            setSystemTitleBar: async () => ({ available: true, platform: 'linux', csd: bare, systemTitleBar: !bare }),
            minimize: async () => void calls.push('minimize'),
            toggleMaximize: async () => void calls.push('toggle-maximize'),
            close: async () => void calls.push('close'),
            isMaximized: async () => false,
            isFullscreen: async () => false,
            startDragging: async () => void calls.push('drag'),
            startTouchDragging: async () => undefined,
            startResizeDragging: async () => undefined,
            onResized: () => {},
        };
        return { calls, shell, at };
    }

    afterEach(() => {
        useWindowShell(null);
        document.documentElement.removeAttribute('data-csd');
        document.documentElement.removeAttribute('style');
    });

    async function mounted(bare: boolean, mode: Partial<CallWindowMode> = {}) {
        const f = frameShell(bare);
        useWindowShell(() => f.shell);
        await windowFrame()!.refresh();
        const w = await callWindow(mode);
        f.at.mini = !!mode.mini;
        const el = document.createElement('aim-call-window') as AimCallWindow;
        el.store = w.store;
        el.page = w.page;
        document.body.append(el);
        const settle = async () => {
            await flush();
            await el.updateComplete;
            const controls = [...(el.shadowRoot!.querySelectorAll('aim-window-controls') ?? [])];
            await Promise.all(controls.map((c) => c.updateComplete));
        };
        await settle();
        const bar = () => el.shadowRoot!.querySelector<HTMLElement>('header.titlebar');
        return { ...w, ...f, el, settle, bar };
    }

    it('draws the title, the window buttons and a drag region on Linux, above the call and its own tools, in the page and so in its theme', async () => {
        const m = await mounted(true);
        // Already while it waits for its call: a window with no frame is still moved and closed.
        expect(m.bar()).not.toBeNull();
        m.ears.sync!(liveCall());
        await m.settle();
        const bar = m.bar()!;
        expect(bar.hasAttribute('data-window-drag')).toBe(true);
        expect(bar.querySelector('.heading')!.textContent).toBe('Call with Pavel');
        // On top, before the call screen, whose pin, full screen and tile buttons stay where they are.
        expect(bar.nextElementSibling?.classList.contains('screen')).toBe(true);
        const view = m.el.shadowRoot!.querySelector('aim-call-view')!;
        await view.updateComplete;
        expect([...view.shadowRoot!.querySelectorAll<HTMLButtonElement>('.wintools button')].map((b) => b.dataset.tool)).toEqual(['pin', 'fullscreen', 'mini']);
        const end = [...bar.querySelectorAll('aim-window-controls')].find((c) => c.getAttribute('side') === 'end')!;
        const buttons = [...end.shadowRoot!.querySelectorAll<HTMLButtonElement>('button.window-button')];
        expect(buttons.map((b) => b.dataset.button)).toEqual(['minimize', 'maximize', 'close']);
        // Focusable buttons with their names: the close is reachable by the keyboard.
        expect(buttons.every((b) => b.tabIndex >= 0 && !!b.getAttribute('aria-label'))).toBe(true);
        for (const b of buttons) b.click();
        await flush();
        // The buttons act on this window's own shell; its close comes back as the system's close, which asks first.
        expect(m.calls).toEqual(['minimize', 'toggle-maximize', 'close']);
    });

    it('draws none on the tile, and the bar is back with the window, the shell asked again each time', async () => {
        const m = await mounted(true);
        m.ears.sync!(liveCall());
        await m.settle();
        expect(m.bar()).not.toBeNull();
        const reads = m.at.reads;
        m.at.mini = true;
        m.ears.mode!({ mini: true, pinned: false, fullscreen: false });
        await m.settle();
        expect(m.el.shadowRoot!.querySelector('.tile')).not.toBeNull();
        expect(m.bar()).toBeNull();
        expect(m.at.reads).toBeGreaterThan(reads);
        expect(windowFrame()!.csd).toBe(false);
        m.at.mini = false;
        m.ears.mode!({ mini: false, pinned: false, fullscreen: false });
        await m.settle();
        expect(windowFrame()!.csd).toBe(true);
        expect(m.bar()).not.toBeNull();
    });

    it('draws none in full screen, where the system would draw none either, and is back after it', async () => {
        const m = await mounted(true);
        m.ears.sync!(liveCall());
        await m.settle();
        m.ears.mode!({ mini: false, pinned: false, fullscreen: true });
        await m.settle();
        expect(m.el.shadowRoot!.querySelector('aim-call-view')).not.toBeNull();
        expect(m.bar()).toBeNull();
        m.ears.mode!({ mini: false, pinned: false, fullscreen: false });
        await m.settle();
        expect(m.bar()).not.toBeNull();
    });

    it('draws none where the window has the system title bar (macOS, Windows, the setting on) or no shell at all', async () => {
        const m = await mounted(false);
        m.ears.sync!(liveCall());
        await m.settle();
        expect(m.bar()).toBeNull();
        useWindowShell(null);
        const n = await callWindow();
        const el = document.createElement('aim-call-window') as AimCallWindow;
        el.store = n.store;
        el.page = n.page;
        document.body.append(el);
        n.ears.sync!(liveCall());
        await flush();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('aim-call-view')).not.toBeNull();
        expect(el.shadowRoot!.querySelector('header.titlebar')).toBeNull();
    });
});

describe('what the shell carries to the call window', () => {
    afterEach(() => vi.useRealTimers());
    const sync = (peerScreenName: string): CallSync => ({ key: 'k1', call: { peerScreenMid: '3', peerScreenName } as CallSync['call'], engine: 'native' });

    it('one overtaken by a later one is not taken: a shared screen keeps its picture', () => {
        const got: CallSync[] = [];
        const stamp = stampSync();
        const take = inOrder((s) => got.push(s));
        // Both said in the same millisecond, the second heard first.
        const [named, shown] = [stamp(sync('')), stamp(sync('/c/peer-screen.sock'))];
        take(shown);
        take(named);
        expect(got).toEqual([sync('/c/peer-screen.sock')]);
        take(stamp(sync('')));
        expect(got).toHaveLength(2);
    });

    it('a main window that loaded again is heard, and so is one whose clock was set back', () => {
        vi.useFakeTimers({ now: 1_000_000 });
        const got: string[] = [];
        const take = inOrder((s) => got.push(s.call!.peerScreenName!));
        take(stampSync()(sync('a')));
        vi.setSystemTime(1_000_500);
        take(stampSync()(sync('b')));
        vi.setSystemTime(400_000);
        take(stampSync()(sync('c')));
        expect(got).toEqual(['a', 'b', 'c']);
    });
});
