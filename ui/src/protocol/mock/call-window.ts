import type { InboundFrame, OutboundFrame } from '../frames.js';
import type { Transport } from '../transport.js';
import { Backend } from '../backend.js';
import { Store } from '../../state/store.js';
import { firstToken } from '../../state/windows.js';
import { CallWindowPage, snapshotOf, type CallSync, type CallWindowGuestShell, type CallWindowMode } from '../../state/call-window.js';
import { useAvatars, useNetworkBadges } from '../../views/avatar.js';
import { networkBadges } from '../../state/network-badge.js';
import { useTints } from '../../views/tint.js';
import { installEmptySpace } from '../../views/empty-space.js';
import '../../views/call-window-view.js';
import { MockTransport } from './mock-transport.js';
import { ACCOUNT } from './fixtures.js';

/*
 * The desktop's call window on the mock (`?view=call&backend=mock`,
 * main.ts), so its page can be drawn and worked outside the desktop app.
 *
 * The real one (call-window.ts) is a second page window over the main
 * window's backend: the main window's store holds the call and owns the
 * window (state/call-window.ts `CallWindows`), the shell carries the call
 * to the window and the window's buttons back (`tauriCallHost`,
 * `tauriCallGuest`). Here both windows are in this one page: one mock
 * backend, a store for the owner that is never drawn and a store for the
 * call window that is, each with its own Backend and block of request
 * tokens as two windows have (`SharedMock`), and the shell's two halves
 * replaced by `mockCallGuest`, which tells the window the owner's call as
 * it changes and hands its buttons to the owner. The page itself --
 * `CallWindowPage` and `aim-call-window` -- is the real one.
 *
 * The owner is rung at start, by Pavel unless `peer=` names someone
 * (`mock incomingCall`): the window shows the ring, with Answer and
 * Decline. `video` makes it a video call; `active` answers it at once and
 * puts it through (`mock callActive`), with the native engine's video
 * when it is a video call (`mock nativeVideo`). `quiet` turns the mock's
 * timed script off, as on the main page.
 *
 * What the shell does to the window itself -- the tile, the pin, full
 * screen, the close -- changes only this stand-in's mode, which the page
 * reads back; a close that ends the call ends it in the owner, and the
 * page stays.
 *
 * The page has no `aim-app-shell`: the window is `aim-call-window` alone,
 * as in the desktop app.
 */

/** One mock backend behind two Backends, as one libtacky is behind two windows: replies to whoever asked, events to both. */
class SharedMock {
    readonly #mock: MockTransport;
    #sides: Array<(frame: InboundFrame) => void> = [];
    #askedBy = new Map<number, (frame: InboundFrame) => void>();
    #started: Promise<void> | null = null;

    constructor(mock: MockTransport) {
        this.#mock = mock;
    }

    side(): Transport {
        let mine: (frame: InboundFrame) => void = () => undefined;
        return {
            start: (onFrame) => {
                mine = onFrame;
                this.#sides.push(onFrame);
                this.#started ??= this.#mock.start((frame) => this.#route(frame));
                return this.#started;
            },
            send: (frame: OutboundFrame) => {
                if (frame.length === 4) this.#askedBy.set(frame[3], mine);
                this.#mock.send(frame);
            },
            stop: async () => undefined,
            files: this.#mock.files,
        };
    }

    #route(frame: InboundFrame): void {
        if (frame[0] === 'event') {
            for (const side of this.#sides) side(frame);
            return;
        }
        const to = this.#askedBy.get(frame[1]);
        this.#askedBy.delete(frame[1]);
        to?.(frame);
    }
}

/**
 * The shell's two halves in one: the owner's call told to the window as
 * it changes, the window's buttons acted on in the owner, the window's
 * mode kept here.
 */
function mockCallGuest(owner: Store, key: () => Promise<string>): CallWindowGuestShell {
    let mode: CallWindowMode = { mini: false, pinned: false, fullscreen: false };
    const syncs = new Set<(s: CallSync) => void>();
    const modes = new Set<(m: CallWindowMode) => void>();
    let told = '';
    const tell = (k: string) => {
        if (!k) return;
        const call = owner.state.calls[k] ?? null;
        const s: CallSync = { key: k, call: call ? snapshotOf(call) : null, engine: owner.state.mediaEngine };
        for (const fn of syncs) fn(s);
    };
    owner.subscribe(() => tell(told));
    const setMode = (part: Partial<CallWindowMode>) => {
        mode = { ...mode, ...part };
        for (const fn of modes) fn(mode);
    };
    return {
        async attach() {
            told = await key();
            return { key: told, acc: owner.state.calls[told]?.acc ?? ACCOUNT, sid: owner.state.calls[told]?.sid ?? '', ...mode };
        },
        hello: (k) => tell(k),
        act: (k, action) => owner.callAction(k, action),
        async onSync(fn) {
            syncs.add(fn);
        },
        async onMode(fn) {
            modes.add(fn);
        },
        async onClose() {},
        onMoved() {},
        async done(hangUp) {
            if (hangUp && told && owner.state.calls[told]) owner.callAction(told, hangUp);
        },
        async mini(on) {
            setMode({ mini: on });
        },
        async pin(on) {
            setMode({ pinned: on });
        },
        async fullscreen(on) {
            setMode({ fullscreen: on ?? !mode.fullscreen, mini: false });
            return mode.fullscreen;
        },
        async snap() {},
        async drag() {},
        setTitle(title) {
            document.title = title;
        },
        async displayCaps() {
            return { can_place: true, wayland: false };
        },
    };
}

/** The first call the owner holds, once it has one. */
function firstCall(owner: Store): Promise<string> {
    return new Promise((resolve) => {
        const look = () => {
            const k = Object.keys(owner.state.calls)[0];
            if (!k) return false;
            off();
            resolve(k);
            return true;
        };
        const off = owner.subscribe(() => void look());
        look();
    });
}

export async function startMockCallWindow(params: URLSearchParams): Promise<void> {
    const shared = new SharedMock(new MockTransport({ autoScript: !params.has('quiet') }));
    const ownerBackend = new Backend(shared.side(), { firstToken: firstToken(0) });
    const owner = new Store(ownerBackend);
    const backend = new Backend(shared.side(), { firstToken: firstToken(2) });
    const store = new Store(backend);
    useAvatars(store.avatars);
    useNetworkBadges(networkBadges(store));
    useTints(store.colors);
    installEmptySpace(document, { shell: false, desktop: true, dev: import.meta.env.DEV });
    const key = firstCall(owner);
    const page = new CallWindowPage(store, mockCallGuest(owner, () => key));
    const el = document.createElement('aim-call-window');
    el.store = store;
    el.page = page;
    document.body.textContent = '';
    document.body.append(el);
    Object.defineProperty(globalThis, 'anotherim', { value: { store, backend, owner }, writable: true, configurable: true });
    // Mirrored before the store reads anything, as the real window is; the
    // attach waits for the owner's call.
    const started = page.start();
    await Promise.all([ownerBackend.start(), backend.start()]);
    await Promise.all([owner.begin(ACCOUNT), store.begin(params.get('acc') || ACCOUNT)]);
    const video = params.has('video') ? 1 : 0;
    await ownerBackend.request('mock', 'incomingCall', { from: params.get('peer') || 'pavel@another.im', video });
    await started;
    if (!params.has('active')) return;
    const k = await key;
    owner.callAction(k, 'accept');
    const sid = owner.state.calls[k]?.sid ?? '';
    await ownerBackend.request('mock', 'callActive', { sid });
    if (video) await ownerBackend.request('mock', 'nativeVideo', { sid });
}
