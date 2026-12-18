// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

/*
 * One spinner at a time through the start on Android (forge #263, 0.10.1+):
 * the page's own splash (index.html #boot-splash, drawn before any script)
 * and the shell's cover (BootWatch.kt BootCover, a native spinner over the
 * window from onCreate) both span the start, offset by the splash's
 * caption -- a broken "8" on the phone. And never neither: the window
 * must not show bare (90cb64466).
 *
 * The start as the phone runs it: index.html's body, its two classic
 * scripts, main.ts's first phases and boot.ts `main` over the mock backend,
 * with the Android shell's bridge in the window. The shell's cover is
 * modelled as MainActivity has it: shown from onCreate, taken away when the
 * page reports a phase BootWatch.drawn() counts -- that set read from
 * BootWatch.kt itself. Frames are the test's: each runs the page's
 * requestAnimationFrame callbacks and then paints the DOM as it is, and
 * the screen is looked at after every frame and every change of the cover
 * (one the page asks from a frame callback lands with that frame's paint:
 * MainActivity posts it to the UI thread, which draws the WebView's frame
 * with its own on the next vsync).
 * It fails when two of the shell's cover, the splash and the app's own
 * drawing (aim-app-shell: its loader, the gate, the chats) are on screen
 * together, or none is.
 */

vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => undefined, Channel: class {} }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined, emit: async () => undefined }));
vi.mock('@tauri-apps/api/window', () => {
    const win = new Proxy({}, { get: (_t, k) => (k === 'then' ? undefined : async () => () => undefined) });
    return { getCurrentWindow: () => win };
});

import { bootPhase, bootState, resetBootWatch, watchBoot } from '../src/boot-watch.js';
import { main } from '../src/boot.js';
import type { Backend } from '../src/protocol/backend.js';
import { useTrayShell } from '../src/state/tray.js';
import { useWindowShell } from '../src/state/window-frame.js';
import { usePageWindows } from '../src/state/windows.js';
import { useShellDrops } from '../src/state/file-drop.js';
import { traceSink, traceTopics } from '../src/trace.js';
import { restoreConsole } from '../src/console-sink.js';
import { WAIT } from './timing.js';

const read = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8');
const html = read('../index.html');
const probe = read('../public/boot-probe.js');
const guard = read('../public/boot-guard.js');
const bootWatchKt = read('../../src-tauri/gen/android/app/src/main/java/im/another/messenger/BootWatch.kt');
/** The phases after which MainActivity takes its cover away (BootWatch.drawn). */
const DRAWN = new Set([...(/val DRAWN = setOf\(([^)]*)\)/.exec(bootWatchKt)?.[1] ?? '').matchAll(/"([^"]+)"/g)].map((m) => m[1]));

const g = globalThis as unknown as { AndroidShell?: unknown; anotherim?: { backend: Backend } };
const run = (code: string) => new Function(code)();
const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** The phone's screen: the shell's cover, the page as last painted, and what went wrong on it. */
function phone() {
    let cover = true; // BootCover.show() in onCreate, before the page exists
    let painted = { splash: false, app: false };
    const frames: FrameRequestCallback[] = [];
    const wrong: string[] = [];
    const seen: string[] = [];
    const phases: string[] = [];
    const look = (when: string) => {
        const on = [cover && 'cover', painted.splash && 'splash', painted.app && 'app'].filter(Boolean) as string[];
        const state = on.join('+') || 'nothing';
        if (seen.at(-1) !== state) seen.push(state);
        if (on.length > 1) wrong.push(`${when}: ${state} on screen together`);
        if (on.length === 0) wrong.push(`${when}: nothing on screen (a bare window)`);
    };
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    let n = 0;
    let inFrame = false;
    /** One frame: the page's frame callbacks, then the paint. */
    const frame = () => {
        n++;
        inFrame = true;
        for (const cb of frames.splice(0)) cb(performance.now());
        inFrame = false;
        painted = { splash: document.getElementById('boot-splash') !== null, app: document.querySelector('aim-app-shell') !== null };
        look(`frame ${n} (${bootState()})`);
    };
    g.AndroidShell = new Proxy(
        {
            pushStatus: () => '',
            buildKind: () => 'free',
            bootPhase: (p: string) => {
                phases.push(p);
                if (DRAWN.has(p) && cover) {
                    cover = false;
                    // Asked from a frame's callback, the cover goes with that frame's paint.
                    if (!inFrame) look(`cover taken at '${p}'`);
                }
            },
        } as Record<string | symbol, unknown>,
        { get: (t, k) => (k in t ? t[k] : k === 'then' ? undefined : () => '') },
    );
    look('onCreate');
    return { frame, wrong, seen, phases, cover: () => cover };
}

/** The start, from index.html's body to the store's first answer, `slow` frames between its steps. */
async function start(query: string, slow = 1) {
    const p = phone();
    const body = /<body>([\s\S]*)<\/body>/.exec(html)![1].replace(/<script[\s\S]*?<\/script>/g, '');
    document.body.innerHTML = body;
    // The parser reaches the two classic scripts; the module bundle is deferred.
    run(probe);
    run(guard);
    for (let i = 0; i < slow; i++) p.frame();
    // main.ts
    watchBoot();
    bootPhase('script');
    for (let i = 0; i < slow; i++) p.frame();
    bootPhase('language');
    for (let i = 0; i < slow; i++) p.frame();
    bootPhase('views');
    history.replaceState(null, '', `/?backend=mock&quiet&${query}`);
    const ticking = setInterval(p.frame, 4);
    try {
        await main();
        await vi.waitFor(() => expect(bootState()).toBe('ready'), WAIT);
        await wait(40);
    } finally {
        clearInterval(ticking);
    }
    p.frame();
    return p;
}

let was = '';
beforeEach(() => {
    was = location.href;
    resetBootWatch();
});
afterEach(async () => {
    await g.anotherim?.backend.stop().catch(() => undefined);
    await wait(10);
    useTrayShell(null);
    useWindowShell(null);
    usePageWindows(null);
    useShellDrops(null);
    delete g.anotherim;
    delete g.AndroidShell;
    traceSink(null);
    traceTopics('');
    restoreConsole();
    resetBootWatch();
    history.replaceState(null, '', was);
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

describe('one spinner at a time through the start on Android (#263)', () => {
    it('reads the cover’s phases from BootWatch.kt', () => {
        expect(DRAWN.has('shell')).toBe(true);
    });

    it('a normal start: the cover, then the splash alone, then the app', async () => {
        const p = await start('');
        expect(p.wrong).toEqual([]);
        expect(p.seen).toEqual(['cover', 'splash', 'app']);
        expect(p.cover()).toBe(false);
        expect(document.getElementById('boot-splash')).toBeNull();
    });

    it('a locked store: the splash goes for the unlock screen, never beside it', async () => {
        const p = await start('storage=locked');
        expect(p.wrong).toEqual([]);
        expect(p.seen).toEqual(['cover', 'splash', 'app']);
    });

    it('a slow start: the splash alone through every frame of it', async () => {
        const p = await start('latency=60', 12);
        expect(p.wrong).toEqual([]);
        expect(p.seen).toEqual(['cover', 'splash', 'app']);
    });

    it('a page that never gets a frame keeps the cover: the window is not left bare', () => {
        const p = phone();
        document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(html)![1].replace(/<script[\s\S]*?<\/script>/g, '');
        run(probe);
        run(guard);
        expect(p.cover()).toBe(true);
        expect(p.wrong).toEqual([]);
    });
});
