// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { html, render } from 'lit';
import {
    CSD_RESIZE_GRIP,
    CSD_SHADOW_INSET,
    TRAFFIC_LIGHTS_INSET,
    WindowFrame,
    captionColours,
    doubleClickAction,
    hexLuminance,
    drawsFrame,
    parseButtonLayout,
    useWindowShell,
    windowFrame,
    type CaptionColours,
    type FrameStatus,
    type ResizeDirection,
    type WindowShell,
} from '../src/state/window-frame.js';
import { chooseTheme, followSystem, forgetTheme } from '../src/state/theme.js';
import { installWindowDrag, onDragRegion } from '../src/views/window-drag.js';
import { installWindowFrame } from '../src/views/window-controls.js';
import { windowFrameRows } from '../src/views/window-frame-rows.js';
import '../src/views/window-controls.js';
import '../src/views/chat-list.js';
import '../src/views/chat-view.js';
import type { ChatEntry } from '../src/protocol/model.js';

/** The shell and the window, kept: every call the page made. */
function fakeShell(
    opts: {
        available?: boolean;
        platform?: 'linux' | 'macos';
        systemTitleBar?: boolean;
        layout?: string;
        doubleClick?: string;
        maximized?: boolean;
        fullscreen?: boolean;
        refuse?: boolean;
        trafficLightsInset?: number;
        transparent?: boolean;
        tiled?: boolean;
        caption?: boolean;
        captionRefused?: boolean;
        nextStart?: boolean;
    } = {},
) {
    const platform = opts.platform ?? 'linux';
    const st = {
        available: opts.available ?? true,
        systemTitleBar: opts.systemTitleBar ?? false,
        maximized: opts.maximized ?? false,
        fullscreen: opts.fullscreen ?? false,
        transparent: opts.transparent ?? false,
        tiled: opts.tiled ?? false,
        calls: [] as string[],
        resizes: [] as ResizeDirection[],
        resized: () => {},
        frameState: () => {},
        captions: [] as CaptionColours[],
        held: false,
    };
    // macOS: the overlay is as the window was made, the setting the next start's.
    const overlay = platform === 'macos' && st.available && !st.systemTitleBar;
    const status = (): FrameStatus => ({
        available: st.available,
        platform,
        csd: platform === 'linux' && st.available && (!st.systemTitleBar || st.held),
        overlay,
        ...(opts.trafficLightsInset !== undefined ? { trafficLightsInset: opts.trafficLightsInset } : {}),
        systemTitleBar: st.systemTitleBar,
        transparent: st.transparent,
        tiled: st.tiled,
        ...(opts.caption ? { caption: true } : {}),
        ...(opts.nextStart ? { nextStart: true } : {}),
    });
    const shell: WindowShell = {
        status: async () => {
            if (opts.refuse) throw new Error('no such command');
            return status();
        },
        desktop: async () => ({ buttonLayout: opts.layout ?? ':minimize,maximize,close', doubleClick: opts.doubleClick ?? 'toggle-maximize' }),
        setSystemTitleBar: async (on) => {
            st.calls.push(`system-title-bar:${on}`);
            // window_frame.rs: the page's title bar stays until the next start where the system's cannot come now.
            st.held = on && !!opts.nextStart && (!st.systemTitleBar || st.held);
            st.systemTitleBar = on;
            return status();
        },
        minimize: async () => void st.calls.push('minimize'),
        toggleMaximize: async () => {
            st.calls.push('toggle-maximize');
            st.maximized = !st.maximized;
        },
        close: async () => void st.calls.push('close'),
        isMaximized: async () => st.maximized,
        isFullscreen: async () => st.fullscreen,
        startDragging: async () => void st.calls.push('drag'),
        startTouchDragging: async () => void st.calls.push('touch-drag'),
        startResizeDragging: async (d) => void st.resizes.push(d),
        onResized: (fn) => (st.resized = fn),
        onFrameState: (fn) => (st.frameState = fn),
        setCaption: async (c) => {
            if (opts.captionRefused) throw new Error('no such command');
            st.captions.push(c);
        },
    };
    return { st, shell };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

/** The frame over a fake shell, read once, as boot.ts makes it. */
async function frameOver(opts: Parameters<typeof fakeShell>[0] = {}) {
    const { st, shell } = fakeShell(opts);
    useWindowShell(() => shell);
    const frame = windowFrame()!;
    await frame.refresh();
    return { st, frame };
}

type Lit = HTMLElement & { updateComplete: Promise<unknown> };

async function mount<T extends Lit>(tag: string, set: (el: T) => void = () => {}): Promise<T> {
    const el = document.createElement(tag) as T;
    set(el);
    document.body.append(el);
    await el.updateComplete;
    return el;
}

const buttonsOf = (el: Element) => [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('button.window-button')];

beforeEach(() => document.body.replaceChildren());
afterEach(() => {
    useWindowShell(null);
    document.documentElement.removeAttribute('data-csd');
    document.documentElement.removeAttribute('data-csd-frame');
    document.documentElement.removeAttribute('style');
});

describe('the desktop button layout', () => {
    it('reads GNOME button-layout as GTK does', () => {
        expect(parseButtonLayout('appmenu:close')).toEqual({ start: [], end: ['close'] });
        expect(parseButtonLayout('appmenu:minimize,maximize,close')).toEqual({ start: [], end: ['minimize', 'maximize', 'close'] });
        expect(parseButtonLayout(':minimize,maximize,close')).toEqual({ start: [], end: ['minimize', 'maximize', 'close'] });
        // No colon: every button at the start.
        expect(parseButtonLayout('close')).toEqual({ start: ['close'], end: [] });
        expect(parseButtonLayout('close,minimize:')).toEqual({ start: ['close', 'minimize'], end: [] });
        expect(parseButtonLayout('close,maximize,minimize:menu')).toEqual({ start: ['close', 'maximize', 'minimize'], end: [] });
    });

    it('passes over what it draws no button for, blanks and repeats', () => {
        expect(parseButtonLayout('icon,spacer:appmenu, minimize ,close')).toEqual({ start: [], end: ['minimize', 'close'] });
        expect(parseButtonLayout('close:close,maximize')).toEqual({ start: ['close'], end: ['maximize'] });
        expect(parseButtonLayout('')).toEqual({ start: [], end: [] });
        expect(parseButtonLayout('a:b:close')).toEqual({ start: [], end: [] });
    });

    it('maps the double-click action', () => {
        expect(doubleClickAction('toggle-maximize')).toBe('toggle-maximize');
        expect(doubleClickAction('toggle-maximize-vertically')).toBe('toggle-maximize');
        expect(doubleClickAction('minimize')).toBe('minimize');
        expect(doubleClickAction('none')).toBe('none');
        expect(doubleClickAction('menu')).toBe('none');
        expect(doubleClickAction('')).toBe('toggle-maximize');
    });
});

describe('the window frame', () => {
    it('is nowhere without a shell', () => {
        useWindowShell(null);
        expect(windowFrame()).toBeNull();
        expect(windowFrameRows(() => {})).toEqual([]);
    });

    it('reads the shell and the desktop, and marks the page for the header bars', async () => {
        const { frame } = await frameOver({ layout: 'appmenu:close', maximized: true });
        expect(frame.csd).toBe(true);
        expect(frame.available).toBe(true);
        expect(frame.layout).toEqual({ start: [], end: ['close'] });
        expect(frame.maximized).toBe(true);
        const root = document.documentElement;
        expect(root.hasAttribute('data-csd')).toBe(true);
        // No shrinking of the header buttons any more: each takes its bar (chat-list.ts, chat-view.ts).
        expect(root.style.getPropertyValue('--csd-flex')).toBe('');
        expect(root.style.getPropertyValue('--csd-bar')).toBe('flex');
    });

    it('draws nothing with the system title bar, or where the shell has no frame to give', async () => {
        const { frame } = await frameOver({ systemTitleBar: true });
        expect(frame.csd).toBe(false);
        expect(document.documentElement.hasAttribute('data-csd')).toBe(false);
        const el = await mount<Lit>('aim-window-controls');
        expect(buttonsOf(el)).toHaveLength(0);
        expect(el.hidden).toBe(true);

        const off = new WindowFrame(fakeShell({ refuse: true }).shell, null);
        await off.refresh();
        expect(off.csd).toBe(false);
        expect(off.available).toBe(false);
    });

    it('keeps the default layout when the portal does not answer', async () => {
        const { shell } = fakeShell();
        shell.desktop = async () => {
            throw new Error('no portal');
        };
        const frame = new WindowFrame(shell, null);
        await frame.refresh();
        expect(frame.layout).toEqual({ start: [], end: ['minimize', 'maximize', 'close'] });
    });
});

describe('<aim-window-controls>', () => {
    it('draws the end buttons in order, labelled, and calls the window for each', async () => {
        const { st } = await frameOver();
        const end = await mount<Lit>('aim-window-controls', (el) => el.setAttribute('side', 'end'));
        const start = await mount<Lit>('aim-window-controls', (el) => el.setAttribute('side', 'start'));
        expect(buttonsOf(start)).toHaveLength(0);
        const bs = buttonsOf(end);
        expect(bs.map((b) => b.dataset.button)).toEqual(['minimize', 'maximize', 'close']);
        expect(bs.map((b) => b.getAttribute('aria-label'))).toEqual(['Minimize', 'Maximize', 'Close']);
        expect(bs.every((b) => b.type === 'button' && b.tabIndex >= 0)).toBe(true);
        for (const b of bs) b.click();
        await flush();
        // Close is the window's own close: the shell hears CloseRequested, as from the window manager.
        expect(st.calls).toEqual(['minimize', 'toggle-maximize', 'close']);
    });

    it('shows Restore while maximised, following the window', async () => {
        const { st } = await frameOver();
        const el = await mount<Lit>('aim-window-controls');
        const max = () => el.shadowRoot!.querySelector<HTMLButtonElement>('[data-button="maximize"]')!;
        expect(max().getAttribute('aria-label')).toBe('Maximize');
        st.maximized = true;
        st.resized();
        await flush();
        await el.updateComplete;
        expect(max().getAttribute('aria-label')).toBe('Restore');
        expect(max().title).toBe('Restore');
    });

    it('puts the buttons on the side the desktop names', async () => {
        await frameOver({ layout: 'close,minimize:' });
        const start = await mount<Lit>('aim-window-controls', (el) => el.setAttribute('side', 'start'));
        const end = await mount<Lit>('aim-window-controls', (el) => el.setAttribute('side', 'end'));
        expect(buttonsOf(start).map((b) => b.dataset.button)).toEqual(['close', 'minimize']);
        expect(buttonsOf(end)).toHaveLength(0);
        expect(end.hidden).toBe(true);
    });
});

describe('dragging by the header bars', () => {
    function bar() {
        const header = document.createElement('header');
        header.setAttribute('data-window-drag', '');
        header.innerHTML = '<span class="space"></span><button class="tool"><svg class="icon"></svg></button><span class="tools" data-window-drag><span class="gap"></span></span>';
        document.body.append(header);
        return header;
    }

    const mouse = (type: string, init: MouseEventInit = {}) => new MouseEvent(type, { bubbles: true, composed: true, button: 0, buttons: 1, detail: 1, ...init });

    it('knows the empty space from a control in it', () => {
        const header = bar();
        const on = (el: Element) => {
            let hit = false;
            el.addEventListener('mousedown', (e) => (hit = onDragRegion(e)), { once: true });
            el.dispatchEvent(mouse('mousedown'));
            return hit;
        };
        expect(on(header)).toBe(true);
        expect(on(header.querySelector('.space')!)).toBe(true);
        expect(on(header.querySelector('.gap')!)).toBe(true);
        expect(on(header.querySelector('button')!)).toBe(false);
        expect(on(header.querySelector('svg')!)).toBe(false);
        const outside = document.createElement('div');
        document.body.append(outside);
        expect(on(outside)).toBe(false);
    });

    it('moves the window once the pointer has gone a few pixels, never from a button', async () => {
        const { st, frame } = await frameOver();
        const header = bar();
        const off = installWindowDrag(document, frame);
        header.dispatchEvent(mouse('mousedown', { clientX: 100, clientY: 10 }));
        header.dispatchEvent(mouse('mousemove', { clientX: 102, clientY: 11 }));
        expect(st.calls).toEqual([]);
        header.dispatchEvent(mouse('mousemove', { clientX: 110, clientY: 11 }));
        await flush();
        expect(st.calls).toEqual(['drag']);
        // Once per press.
        header.dispatchEvent(mouse('mousemove', { clientX: 130, clientY: 11 }));
        await flush();
        expect(st.calls).toEqual(['drag']);

        const button = header.querySelector('button')!;
        button.dispatchEvent(mouse('mousedown', { clientX: 50, clientY: 10 }));
        button.dispatchEvent(mouse('mousemove', { clientX: 90, clientY: 10 }));
        // Released before moving: a click, not a drag.
        header.dispatchEvent(mouse('mousedown', { clientX: 100, clientY: 10 }));
        header.dispatchEvent(mouse('mouseup', { clientX: 100, clientY: 10, buttons: 0 }));
        header.dispatchEvent(mouse('mousemove', { clientX: 140, clientY: 10, buttons: 0 }));
        await flush();
        expect(st.calls).toEqual(['drag']);
        off();
    });

    it('moves the window by a finger once it has gone a few pixels, never from a button', async () => {
        const { st, frame } = await frameOver();
        const header = bar();
        const off = installWindowDrag(document, frame);
        const finger = (type: string, init: PointerEventInit) =>
            new PointerEvent(type, { bubbles: true, composed: true, pointerType: 'touch', isPrimary: true, pointerId: 7, ...init });
        header.dispatchEvent(finger('pointerdown', { clientX: 100, clientY: 10 }));
        header.dispatchEvent(finger('pointermove', { clientX: 102, clientY: 11 }));
        expect(st.calls).toEqual([]);
        header.dispatchEvent(finger('pointermove', { clientX: 110, clientY: 11 }));
        await flush();
        // The shell's move for the touch, not the mouse's.
        expect(st.calls).toEqual(['touch-drag']);
        // Once per touch.
        header.dispatchEvent(finger('pointermove', { clientX: 130, clientY: 11 }));
        await flush();
        expect(st.calls).toEqual(['touch-drag']);
        header.dispatchEvent(finger('pointerup', { clientX: 130, clientY: 11 }));

        const button = header.querySelector('button')!;
        button.dispatchEvent(finger('pointerdown', { clientX: 50, clientY: 10 }));
        button.dispatchEvent(finger('pointermove', { clientX: 90, clientY: 10 }));
        // Lifted before moving: a tap, not a drag.
        header.dispatchEvent(finger('pointerdown', { clientX: 100, clientY: 10 }));
        header.dispatchEvent(finger('pointerup', { clientX: 100, clientY: 10 }));
        header.dispatchEvent(finger('pointermove', { clientX: 140, clientY: 10 }));
        // The mouse's own path does not move by a finger's pointer events.
        header.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true, pointerType: 'mouse', clientX: 100, clientY: 10 }));
        header.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, composed: true, pointerType: 'mouse', clientX: 140, clientY: 10 }));
        await flush();
        expect(st.calls).toEqual(['touch-drag']);
        off();
    });

    it('maximises on a double-click, or does what the desktop says', async () => {
        const { st, frame } = await frameOver();
        const header = bar();
        const off = installWindowDrag(document, frame);
        header.dispatchEvent(mouse('dblclick', { detail: 2 }));
        header.querySelector('button')!.dispatchEvent(mouse('dblclick', { detail: 2 }));
        await flush();
        expect(st.calls).toEqual(['toggle-maximize']);
        off();

        const other = await frameOver({ doubleClick: 'minimize' });
        const off2 = installWindowDrag(document, other.frame);
        header.dispatchEvent(mouse('dblclick', { detail: 2 }));
        await flush();
        expect(other.st.calls).toEqual(['minimize']);
        off2();

        const none = await frameOver({ doubleClick: 'none' });
        const off3 = installWindowDrag(document, none.frame);
        header.dispatchEvent(mouse('dblclick', { detail: 2 }));
        await flush();
        expect(none.st.calls).toEqual([]);
        off3();
    });

    it('does nothing with the system title bar', async () => {
        const { st, frame } = await frameOver({ systemTitleBar: true });
        const header = bar();
        const off = installWindowDrag(document, frame);
        header.dispatchEvent(mouse('mousedown', { clientX: 0, clientY: 0 }));
        header.dispatchEvent(mouse('mousemove', { clientX: 40, clientY: 0 }));
        header.dispatchEvent(mouse('dblclick', { detail: 2 }));
        await flush();
        expect(st.calls).toEqual([]);
        off();
    });
});

describe('<aim-window-frame>', () => {
    it('resizes from its edges while the window is not maximised', async () => {
        const { st, frame } = await frameOver();
        const el = await mount<Lit>('aim-window-frame');
        const edges = [...el.shadowRoot!.querySelectorAll<HTMLElement>('.edge')];
        expect(edges.map((e) => e.dataset.edge).sort()).toEqual(['East', 'North', 'NorthEast', 'NorthWest', 'South', 'SouthEast', 'SouthWest', 'West']);
        const press = (edge: string, init: PointerEventInit) =>
            el.shadowRoot!.querySelector(`[data-edge="${edge}"]`)!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, ...init }));
        press('NorthEast', { button: 0, pointerType: 'mouse' });
        press('West', { button: 2, pointerType: 'mouse' });
        // A finger never resizes: GNOME Shell crashes on a resize grab with a touch's serial.
        press('South', { button: 0, pointerType: 'touch' });
        await flush();
        expect(st.resizes).toEqual(['NorthEast']);

        await frame.toggleMaximize();
        st.resized();
        await flush();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelectorAll('.edge')).toHaveLength(0);
    });

    it('floats the buttons over the corner while no header bar is on screen', async () => {
        const { st, frame } = await frameOver();
        const el = await mount<Lit>('aim-window-frame');
        expect(el.shadowRoot!.querySelector('.bare')).toBeNull();
        frame.setBare('lock', true);
        frame.setBare('shell', true);
        await el.updateComplete;
        const strip = el.shadowRoot!.querySelector('.bare')!;
        expect(strip.querySelector('.grab')!.hasAttribute('data-window-drag')).toBe(true);
        // The screens under it keep their controls clear of it by this.
        expect(document.documentElement.style.getPropertyValue('--bare-bar')).toBe('46px');
        const bs = buttonsOf(el);
        expect(bs.map((b) => b.dataset.button)).toEqual(['minimize', 'maximize', 'close']);
        bs[2]!.click();
        await flush();
        expect(st.calls).toEqual(['close']);
        frame.setBare('lock', false);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.bare')).not.toBeNull();
        frame.setBare('shell', false);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.bare')).toBeNull();
        expect(document.documentElement.style.getPropertyValue('--bare-bar')).toBe('');
    });

    it('draws nothing with the system title bar', async () => {
        await frameOver({ systemTitleBar: true });
        const el = await mount<Lit>('aim-window-frame');
        expect(el.shadowRoot!.querySelectorAll('.edge, .bare')).toHaveLength(0);
    });

    // The app as it starts: the list and an empty chat pane, no chat picked
    // (the report of 2026-12-07: no resize until a chat was opened).
    it('resizes from every edge and corner before a chat is picked, never moving the window', async () => {
        const { st, frame } = await frameOver({ transparent: true });
        const offDrag = installWindowDrag(document, frame);
        await mount<Lit & { acc: string; chats: ChatEntry[] }>('aim-chat-list', (e) => {
            e.acc = 'ann@another.im';
            e.chats = [];
        });
        const pane = await mount<Lit & { acc: string; chat: ChatEntry | null }>('aim-chat-view', (e) => {
            e.acc = 'ann@another.im';
            e.chat = null;
        });
        expect(pane.shadowRoot!.querySelector('header.bare-bar')).not.toBeNull();
        const el = document.createElement('aim-window-frame') as Lit;
        document.documentElement.append(el);
        try {
            await el.updateComplete;
            const dirs: ResizeDirection[] = ['North', 'South', 'East', 'West', 'NorthEast', 'NorthWest', 'SouthEast', 'SouthWest'];
            for (const dir of dirs) {
                const edge = el.shadowRoot!.querySelector<HTMLElement>(`.edge[data-edge="${dir}"]`);
                expect(edge, dir).not.toBeNull();
                const init = { bubbles: true, composed: true, cancelable: true, button: 0, buttons: 1, clientX: 1, clientY: 1 };
                const down = new PointerEvent('pointerdown', { ...init, pointerType: 'mouse' });
                edge!.dispatchEvent(down);
                expect(down.defaultPrevented, dir).toBe(true);
                // Whatever the page's own press listeners make of it, it is no move of the window.
                edge!.dispatchEvent(new MouseEvent('mousedown', init));
                edge!.dispatchEvent(new MouseEvent('mousemove', { ...init, clientX: 40, clientY: 40 }));
                edge!.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: 0 }));
            }
            await flush();
            expect(st.resizes).toEqual(dirs);
            expect(st.calls).not.toContain('drag');
        } finally {
            offDrag();
            el.remove();
        }
    });
});

describe('the header bars as the title bar', () => {
    const chat: ChatEntry = {
        jid: 'owl@example.net',
        name: 'owl',
        groupchat: false,
        autojoin: false,
        last_activity: 1,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
    };

    it('marks the chat list header and its title row, with the buttons at both ends', async () => {
        await frameOver();
        const el = await mount<Lit & { acc: string; chats: ChatEntry[] }>('aim-chat-list', (e) => {
            e.acc = 'ann@another.im';
            e.chats = [];
        });
        const root = el.shadowRoot!;
        expect(root.querySelector('header')!.hasAttribute('data-window-drag')).toBe(true);
        const title = root.querySelector('header .title')!;
        expect(title.hasAttribute('data-window-drag')).toBe(true);
        expect([...title.querySelectorAll('aim-window-controls')].map((c) => c.getAttribute('side'))).toEqual(['start', 'end']);
        // The account button stays a control: a press on it is not a drag.
        expect(root.querySelector('.me')!.hasAttribute('data-window-drag')).toBe(false);
    });

    it('marks the chat header and its tools, with the buttons at both ends', async () => {
        await frameOver();
        const el = await mount<Lit & { acc: string; chat: ChatEntry | null; messages: unknown[] }>('aim-chat-view', (e) => {
            e.acc = 'ann@another.im';
            e.chat = chat;
            e.messages = [];
        });
        const header = el.shadowRoot!.querySelector('header')!;
        expect(header.hasAttribute('data-window-drag')).toBe(true);
        expect(header.querySelector('.tools')!.hasAttribute('data-window-drag')).toBe(true);
        const controls = [...header.querySelectorAll(':scope > aim-window-controls')];
        expect(controls.map((c) => c.getAttribute('side'))).toEqual(['start', 'end']);
        expect(header.firstElementChild!.tagName).toBe('AIM-WINDOW-CONTROLS');
        expect(header.lastElementChild!.tagName).toBe('AIM-WINDOW-CONTROLS');
    });

    it('gives an empty chat pane a bar for the buttons', async () => {
        await frameOver();
        const el = await mount<Lit & { acc: string; chat: ChatEntry | null }>('aim-chat-view', (e) => {
            e.acc = 'ann@another.im';
            e.chat = null;
        });
        const bar = el.shadowRoot!.querySelector('header.bare-bar')!;
        expect(bar.hasAttribute('data-window-drag')).toBe(true);
        expect(bar.querySelector('aim-window-controls')!.getAttribute('side')).toBe('end');
    });
});

describe('"Use the system title bar"', () => {
    it('is one switch on Linux that sets the frame at once', async () => {
        const { st, frame } = await frameOver();
        let redrawn = 0;
        const host = document.createElement('div');
        document.body.append(host);
        const draw = () => render(html`${windowFrameRows(() => (redrawn++, draw()))}`, host);
        draw();
        const sw = () => host.querySelector<HTMLButtonElement>('button.switch.system-title-bar')!;
        expect(host.textContent).toContain('Use the system title bar');
        expect(sw().getAttribute('aria-checked')).toBe('false');
        sw().click();
        await flush();
        expect(st.calls).toEqual(['system-title-bar:true']);
        expect(frame.csd).toBe(false);
        expect(frame.systemTitleBar).toBe(true);
        expect(redrawn).toBe(1);
        expect(sw().getAttribute('aria-checked')).toBe('true');
        expect(document.documentElement.hasAttribute('data-csd')).toBe(false);
        sw().click();
        await flush();
        expect(st.calls).toEqual(['system-title-bar:true', 'system-title-bar:false']);
        expect(frame.csd).toBe(true);
    });

    it('says "from the next start" where the system title bar cannot come now, and the page keeps its own till then', async () => {
        const { st, frame } = await frameOver({ nextStart: true });
        const host = document.createElement('div');
        document.body.append(host);
        const draw = () => render(html`${windowFrameRows(draw)}`, host);
        draw();
        const sw = () => host.querySelector<HTMLButtonElement>('button.switch.system-title-bar')!;
        expect(frame.nextStart).toBe(true);
        expect(host.textContent).toContain('From the next start.');
        sw().click();
        await flush();
        expect(st.calls).toEqual(['system-title-bar:true']);
        expect(frame.systemTitleBar).toBe(true);
        expect(frame.csd).toBe(true);
        expect(sw().getAttribute('aria-checked')).toBe('true');
        expect(document.documentElement.hasAttribute('data-csd')).toBe(true);
        sw().click();
        await flush();
        expect(frame.systemTitleBar).toBe(false);
        expect(frame.csd).toBe(true);
    });

    it('says nothing of a next start where the frame comes at once', async () => {
        const { frame } = await frameOver();
        const host = document.createElement('div');
        document.body.append(host);
        render(html`${windowFrameRows(() => {})}`, host);
        expect(frame.nextStart).toBe(false);
        expect(host.textContent).not.toContain('next start');
    });

    it('is not offered where the shell keeps its own frame', async () => {
        await frameOver({ available: false });
        expect(windowFrameRows(() => {})).toEqual([]);
    });
});

/*
 * Forge #27: "the window can only be dragged by thin strips along the
 * outlines of header elements ... the large empty part of the chat header,
 * next to the contact name, doesn't drag at all. On the start screen with
 * no chat selected only the roster header (top left) is draggable." The
 * account and contact buttons take their whole bars: a press on them that
 * moves drags, one that does not is their click.
 */
describe('dragging by the buttons that take a header bar', () => {
    const chat: ChatEntry = {
        jid: 'owl@example.net',
        name: 'owl',
        groupchat: false,
        autojoin: false,
        last_activity: 1,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
    };
    const mouse = (type: string, init: MouseEventInit = {}) => new MouseEvent(type, { bubbles: true, composed: true, button: 0, buttons: 1, detail: 1, ...init });

    /** A press at `el`, moved `dx` pixels, released, and the click the browser sends after. */
    function press(el: Element, dx: number) {
        el.dispatchEvent(mouse('mousedown', { clientX: 100, clientY: 10 }));
        el.dispatchEvent(mouse('mousemove', { clientX: 100 + dx, clientY: 10 }));
        el.dispatchEvent(mouse('mouseup', { clientX: 100 + dx, clientY: 10, buttons: 0 }));
        el.dispatchEvent(mouse('click', { clientX: 100 + dx, clientY: 10, buttons: 0 }));
    }

    async function chatView() {
        const el = await mount<Lit & { acc: string; chat: ChatEntry | null; messages: unknown[] }>('aim-chat-view', (e) => {
            e.acc = 'ann@another.im';
            e.chat = chat;
            e.messages = [];
        });
        return el.shadowRoot!.querySelector('header')!;
    }

    it('takes the contact button\'s name, picture and empty space for the bar\'s, a control inside it not', async () => {
        const header = await chatView();
        const who = header.querySelector('.who-button')!;
        expect(who.hasAttribute('data-window-drag-through')).toBe(true);
        const on = (el: Element, through: boolean) => {
            let hit = false;
            el.addEventListener('mousedown', (e) => (hit = onDragRegion(e, through)), { once: true });
            el.dispatchEvent(mouse('mousedown'));
            return hit;
        };
        for (const el of [who, who.querySelector('.name')!, who.querySelector('.who')!, who.querySelector('aim-avatar')!]) {
            expect(on(el, true)).toBe(true);
            // Its double-click is its own.
            expect(on(el, false)).toBe(false);
        }
        const inner = document.createElement('button');
        who.append(inner);
        expect(on(inner, true)).toBe(false);
        for (const b of header.querySelectorAll('.tools button')) expect(on(b, true)).toBe(false);
    });

    it('moves the window by the chat header\'s contact button, and opens the info on a plain click', async () => {
        const { st, frame } = await frameOver();
        const header = await chatView();
        const off = installWindowDrag(document, frame);
        const who = header.querySelector('.who-button')!;
        let clicks = 0;
        who.addEventListener('click', () => clicks++);
        press(who.querySelector('.name')!, 30);
        await flush();
        expect(st.calls).toEqual(['drag']);
        // The release after the move is no click on the button.
        expect(clicks).toBe(0);
        press(who.querySelector('.name')!, 0);
        press(who, 1);
        await flush();
        expect(st.calls).toEqual(['drag']);
        expect(clicks).toBe(2);
        // No title bar's double-click on it.
        who.dispatchEvent(mouse('dblclick', { detail: 2 }));
        // The tools stay buttons.
        const tool = header.querySelector('.tools button')!;
        let toolClicks = 0;
        tool.addEventListener('click', () => toolClicks++);
        press(tool, 30);
        await flush();
        expect(st.calls).toEqual(['drag']);
        expect(toolClicks).toBe(1);
        off();
    });

    it('moves the window by the list\'s account button, and opens its menu on a plain click', async () => {
        const { st, frame } = await frameOver({ platform: 'macos' });
        const el = await mount<Lit & { acc: string; chats: ChatEntry[] }>('aim-chat-list', (e) => {
            e.acc = 'ann@another.im';
            e.chats = [];
        });
        const off = installWindowDrag(document, frame);
        const me = el.shadowRoot!.querySelector('.me')!;
        expect(me.hasAttribute('data-window-drag-through')).toBe(true);
        let clicks = 0;
        me.addEventListener('click', () => clicks++);
        press(me.querySelector('strong')!, 20);
        await flush();
        expect(st.calls).toEqual(['drag']);
        expect(clicks).toBe(0);
        press(me.querySelector('strong')!, 0);
        expect(clicks).toBe(1);
        // A keyboard's click after a move is the button's all the same.
        press(me, 20);
        me.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, detail: 0 }));
        expect(clicks).toBe(2);
        off();
    });

    it('drags by the empty chat pane\'s bar on macOS too', async () => {
        const { st, frame } = await frameOver({ platform: 'macos' });
        const el = await mount<Lit & { acc: string; chat: ChatEntry | null }>('aim-chat-view', (e) => {
            e.acc = 'ann@another.im';
            e.chat = null;
        });
        expect(document.documentElement.style.getPropertyValue('--csd-bar')).toBe('flex');
        const css = (el.constructor as unknown as { elementStyles: Array<{ cssText: string }> }).elementStyles.map((x) => x.cssText).join('\n');
        expect(css).toMatch(/header\.bare-bar\s*\{[^}]*display:\s*var\(--csd-bar, none\)/);
        const off = installWindowDrag(document, frame);
        press(el.shadowRoot!.querySelector('header.bare-bar')!, 30);
        await flush();
        expect(st.calls).toEqual(['drag']);
        off();
    });
});

describe('macOS: the overlay title bar', () => {
    const mac = (opts: Parameters<typeof fakeShell>[0] = {}) => frameOver({ platform: 'macos', ...opts });
    const root = () => document.documentElement;

    it('draws no window buttons: the traffic lights are the system\'s', async () => {
        const { frame } = await mac();
        expect(frame.overlay).toBe(true);
        expect(frame.csd).toBe(false);
        expect(frame.titleBar).toBe(true);
        const end = await mount<Lit>('aim-window-controls', (el) => el.setAttribute('side', 'end'));
        const start = await mount<Lit>('aim-window-controls', (el) => el.setAttribute('side', 'start'));
        expect(buttonsOf(end)).toHaveLength(0);
        expect(buttonsOf(start)).toHaveLength(0);
        expect(end.hidden).toBe(true);
        expect(root().hasAttribute('data-overlay')).toBe(true);
        expect(root().hasAttribute('data-csd')).toBe(false);
        expect(root().style.getPropertyValue('--csd-flex')).toBe('');
        // An empty chat pane has a bar to drag by here too (forge #27).
        expect(root().style.getPropertyValue('--csd-bar')).toBe('flex');
    });

    it('leaves the traffic lights their room, but not in full screen', async () => {
        const { st, frame } = await mac();
        expect(TRAFFIC_LIGHTS_INSET).toBe('78px');
        expect(frame.fullscreen).toBe(false);
        expect(root().style.getPropertyValue('--traffic-lights')).toBe('78px');
        let told = 0;
        frame.subscribe(() => told++);
        st.fullscreen = true;
        st.resized();
        await flush();
        expect(frame.fullscreen).toBe(true);
        expect(told).toBe(1);
        expect(root().style.getPropertyValue('--traffic-lights')).toBe('');
        st.fullscreen = false;
        st.resized();
        await flush();
        expect(root().style.getPropertyValue('--traffic-lights')).toBe('78px');
    });

    it('leaves the room the shell measured the traffic lights to take, where it did', async () => {
        await mac({ trafficLightsInset: 95 });
        expect(root().style.getPropertyValue('--traffic-lights')).toBe('95px');
    });

    it('starts without the room when the window opens in full screen', async () => {
        await mac({ fullscreen: true });
        expect(root().style.getPropertyValue('--traffic-lights')).toBe('');
        expect(root().hasAttribute('data-overlay')).toBe(true);
    });

    it('pads the leftmost header bar by it: the list\'s title row, the chat\'s at phone width', async () => {
        await mac();
        const list = await mount<Lit & { acc: string; chats: ChatEntry[] }>('aim-chat-list', (e) => {
            e.acc = 'ann@another.im';
            e.chats = [];
        });
        const listCss = (list.constructor as unknown as { elementStyles: Array<{ cssText: string }> }).elementStyles.map((x) => x.cssText).join('\n');
        expect(listCss).toMatch(/header \.title\s*\{[^}]*padding-left:\s*max\(0px, calc\(var\(--traffic-lights, 0px\) - var\(--list-gutter\)\)\)/);
        const view = await mount<Lit>('aim-chat-view');
        const viewCss = (view.constructor as unknown as { elementStyles: Array<{ cssText: string }> }).elementStyles.map((x) => x.cssText).join('\n');
        expect(viewCss).toMatch(/@media \(max-width: 720px\)[\s\S]*header\s*\{\s*padding-left:\s*max\(var\(--gutter\), var\(--traffic-lights, 0px\)\)/);
    });

    it('floats a strip to drag by, buttonless and clear of the traffic lights, while no header bar is up', async () => {
        const { frame } = await mac();
        const el = await mount<Lit>('aim-window-frame');
        // The window's edges are the system's.
        expect(el.shadowRoot!.querySelectorAll('.edge')).toHaveLength(0);
        expect(el.shadowRoot!.querySelector('.bare')).toBeNull();
        frame.setBare('shell', true);
        await el.updateComplete;
        const strip = el.shadowRoot!.querySelector('.bare')!;
        expect(strip.querySelector('.grab')!.hasAttribute('data-window-drag')).toBe(true);
        // The screens under it keep their controls clear of it by this.
        expect(document.documentElement.style.getPropertyValue('--bare-bar')).toBe('46px');
        expect(buttonsOf(el)).toHaveLength(0);
        const layerCss = (el.constructor as unknown as { elementStyles: Array<{ cssText: string }> }).elementStyles.map((x) => x.cssText).join('\n');
        expect(layerCss).toMatch(/\.bare\s*\{[^}]*padding-left:\s*var\(--traffic-lights, 6px\)/);
    });

    it('drags by the header bars and zooms on a double-click, or minimises as System Settings says', async () => {
        const { st, frame } = await mac();
        const header = document.createElement('header');
        header.setAttribute('data-window-drag', '');
        header.innerHTML = '<button class="tool"></button>';
        document.body.append(header);
        const off = installWindowDrag(document, frame);
        const mouse = (type: string, init: MouseEventInit = {}) => new MouseEvent(type, { bubbles: true, composed: true, button: 0, buttons: 1, detail: 1, ...init });
        header.dispatchEvent(mouse('mousedown', { clientX: 100, clientY: 10 }));
        header.dispatchEvent(mouse('mousemove', { clientX: 102, clientY: 10 }));
        await flush();
        expect(st.calls).toEqual([]);
        header.dispatchEvent(mouse('mousemove', { clientX: 120, clientY: 10 }));
        header.dispatchEvent(mouse('dblclick', { detail: 2 }));
        header.querySelector('button')!.dispatchEvent(mouse('dblclick', { detail: 2 }));
        await flush();
        expect(st.calls).toEqual(['drag', 'toggle-maximize']);
        off();

        const min = await mac({ doubleClick: 'minimize' });
        const off2 = installWindowDrag(document, min.frame);
        header.dispatchEvent(mouse('dblclick', { detail: 2 }));
        await flush();
        expect(min.st.calls).toEqual(['minimize']);
        off2();
    });

    it('marks the header bars as on Linux, without the buttons drawn', async () => {
        await mac();
        const el = await mount<Lit & { acc: string; chats: ChatEntry[] }>('aim-chat-list', (e) => {
            e.acc = 'ann@another.im';
            e.chats = [];
        });
        const title = el.shadowRoot!.querySelector('header .title')!;
        expect(title.hasAttribute('data-window-drag')).toBe(true);
        await Promise.all([...title.querySelectorAll<Lit>('aim-window-controls')].map((c) => c.updateComplete));
        expect([...title.querySelectorAll('aim-window-controls')].flatMap((c) => buttonsOf(c))).toHaveLength(0);
    });

    it('offers "Use the system title bar", kept for the next start', async () => {
        const { st, frame } = await mac();
        const host = document.createElement('div');
        document.body.append(host);
        const draw = () => render(html`${windowFrameRows(() => draw())}`, host);
        draw();
        expect(host.textContent).toContain('Use the system title bar');
        expect(host.textContent).toContain('From the next start.');
        const sw = () => host.querySelector<HTMLButtonElement>('button.switch.system-title-bar')!;
        expect(sw().getAttribute('aria-checked')).toBe('false');
        sw().click();
        await flush();
        expect(st.calls).toEqual(['system-title-bar:true']);
        expect(frame.systemTitleBar).toBe(true);
        expect(sw().getAttribute('aria-checked')).toBe('true');
        // The window keeps the overlay it was made with until the app starts again.
        expect(frame.overlay).toBe(true);
        expect(root().style.getPropertyValue('--traffic-lights')).toBe('78px');
    });

    it('is the standard title bar when the setting was on at start: nothing to drag or pad', async () => {
        const { st, frame } = await mac({ systemTitleBar: true });
        expect(frame.overlay).toBe(false);
        expect(frame.titleBar).toBe(false);
        expect(frame.available).toBe(true);
        expect(root().hasAttribute('data-overlay')).toBe(false);
        expect(root().style.getPropertyValue('--traffic-lights')).toBe('');
        const el = await mount<Lit>('aim-window-frame');
        frame.setBare('shell', true);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.bare')).toBeNull();
        const header = document.createElement('header');
        header.setAttribute('data-window-drag', '');
        document.body.append(header);
        const off = installWindowDrag(document, frame);
        header.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true, button: 0, detail: 2 }));
        await flush();
        expect(st.calls).toEqual([]);
        off();
    });
});

/*
 * The user, 2026-10-10: "compare with nautilus -- nautilus has shadows and
 * rounded borders". While the page draws the title bar and the window
 * floats, the page draws it as libadwaita does: rounded, a shadow in a
 * margin round it, a hairline edge (styles/app.css, `data-csd-frame`);
 * square and edge to edge maximised, full screen or tiled, and never with
 * the system's title bar, without an alpha channel or off Linux.
 */
describe('the window as libadwaita draws it', () => {
    const root = () => document.documentElement;

    it('is drawn only round a floating, transparent window whose title bar the page draws', () => {
        const floating = { csd: true, transparent: true, maximized: false, fullscreen: false, tiled: false };
        expect(drawsFrame(floating)).toBe(true);
        expect(drawsFrame({ ...floating, csd: false })).toBe(false);
        expect(drawsFrame({ ...floating, transparent: false })).toBe(false);
        expect(drawsFrame({ ...floating, maximized: true })).toBe(false);
        expect(drawsFrame({ ...floating, fullscreen: true })).toBe(false);
        expect(drawsFrame({ ...floating, tiled: true })).toBe(false);
    });

    it('marks the page with the margin the shell leaves for the shadow', async () => {
        const { frame } = await frameOver({ transparent: true });
        expect(frame.framed).toBe(true);
        expect(root().hasAttribute('data-csd-frame')).toBe(true);
        expect(root().style.getPropertyValue('--csd-inset')).toBe(`${CSD_SHADOW_INSET}px`);
        expect(root().style.getPropertyValue('--csd-grip')).toBe(`${CSD_RESIZE_GRIP}px`);
        expect(root().style.getPropertyValue('--csd-k')).toBe('1');
        // The shell's own numbers (frame_logic.rs SHADOW_INSET, RESIZE_GRIP).
        expect([CSD_SHADOW_INSET, CSD_RESIZE_GRIP]).toEqual([28, 10]);
    });

    it('goes square while maximised and comes back when restored', async () => {
        const { st, frame } = await frameOver({ transparent: true });
        await frame.toggleMaximize();
        st.resized();
        await flush();
        expect(frame.framed).toBe(false);
        expect(root().hasAttribute('data-csd-frame')).toBe(false);
        expect(root().style.getPropertyValue('--csd-inset')).toBe('');
        await frame.toggleMaximize();
        st.resized();
        await flush();
        expect(frame.framed).toBe(true);
        expect(root().hasAttribute('data-csd-frame')).toBe(true);
    });

    it('goes square in full screen, and while tiled as the shell tells', async () => {
        const full = await frameOver({ transparent: true, fullscreen: true });
        expect(full.frame.framed).toBe(false);
        useWindowShell(null);
        const { st, frame } = await frameOver({ transparent: true });
        expect(frame.framed).toBe(true);
        st.tiled = true;
        st.frameState();
        await flush();
        expect(frame.framed).toBe(false);
        expect(root().hasAttribute('data-csd-frame')).toBe(false);
        st.tiled = false;
        st.frameState();
        await flush();
        expect(frame.framed).toBe(true);
    });

    it('keeps the resize edges while tiled, where the free edges still resize', async () => {
        const { st } = await frameOver({ transparent: true, tiled: true });
        const el = await mount<Lit>('aim-window-frame');
        expect(el.shadowRoot!.querySelectorAll('.edge')).toHaveLength(8);
        st.tiled = false;
        st.frameState();
        await flush();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelectorAll('.edge')).toHaveLength(8);
    });

    it('is not drawn with the system title bar, and goes at once when it is turned on', async () => {
        const off = await frameOver({ transparent: true, systemTitleBar: true });
        expect(off.frame.framed).toBe(false);
        useWindowShell(null);
        const { frame } = await frameOver({ transparent: true });
        await frame.setSystemTitleBar(true);
        expect(frame.framed).toBe(false);
        expect(root().hasAttribute('data-csd-frame')).toBe(false);
        await frame.setSystemTitleBar(false);
        expect(frame.framed).toBe(true);
    });

    it('is not drawn where the window has no alpha channel, nor under the macOS overlay or elsewhere', async () => {
        expect((await frameOver({ transparent: false })).frame.framed).toBe(false);
        useWindowShell(null);
        expect((await frameOver({ platform: 'macos', transparent: true })).frame.framed).toBe(false);
        useWindowShell(null);
        expect((await frameOver({ available: false, transparent: true })).frame.framed).toBe(false);
        useWindowShell(null);
        expect((await frameOver({ refuse: true })).frame.framed).toBe(false);
        expect(root().hasAttribute('data-csd-frame')).toBe(false);
    });

    it('puts its layer beside the body, whose containment would clip the edges in the shadow', async () => {
        await frameOver({ transparent: true });
        installWindowFrame();
        const layer = document.querySelector('aim-window-frame')!;
        expect(layer.parentElement).toBe(document.documentElement);
        layer.remove();
    });

    it('keeps the margin the same in window pixels under the interface scale', async () => {
        root().style.setProperty('zoom', '1.25');
        const { frame } = await frameOver({ transparent: true });
        expect(frame.framed).toBe(true);
        expect(root().style.getPropertyValue('--csd-inset')).toBe(`${CSD_SHADOW_INSET / 1.25}px`);
        expect(root().style.getPropertyValue('--csd-grip')).toBe(`${CSD_RESIZE_GRIP / 1.25}px`);
        expect(root().style.getPropertyValue('--csd-k')).toBe('0.8');
    });
});

/*
 * The margin the page leaves is the one the shell declares to the
 * compositor as the window's frame extents (frame_logic::frame_extents:
 * SHADOW_INSET on every side while the frame is drawn, none otherwise), so
 * the compositor's window -- what Blur my Shell blurs, what snaps -- is the
 * body inside it.
 */
describe('the margin the shell declares', () => {
    const root = () => document.documentElement;
    const inset = () => root().style.getPropertyValue('--csd-inset');

    it('is the margin while floating and none while maximised, full screen or tiled', async () => {
        const { st, frame } = await frameOver({ transparent: true });
        expect(inset()).toBe(`${CSD_SHADOW_INSET}px`);
        await frame.toggleMaximize();
        st.resized();
        await flush();
        expect(inset()).toBe('');
        await frame.toggleMaximize();
        st.resized();
        await flush();
        expect(inset()).toBe(`${CSD_SHADOW_INSET}px`);
        st.tiled = true;
        st.frameState();
        await flush();
        expect(inset()).toBe('');
        useWindowShell(null);
        await frameOver({ transparent: true, fullscreen: true });
        expect(inset()).toBe('');
        useWindowShell(null);
        await frameOver({ transparent: false });
        expect(inset()).toBe('');
    });
});

/*
 * Windows keeps the system's title bar and border; the shell paints them in
 * the page's colours (window_frame.rs window_caption), so no light caption
 * or accent-coloured border stands round a window in Night (the user,
 * 2026-10-26: "the same frame" on Windows 11).
 */
describe("Windows: the system's title bar in the page's colours", () => {
    const root = () => document.documentElement;
    const night = { '--surface': '#1b1b1b', '--text-primary': '#e9e9e9', '--hairline': '#2a2a2a', '--background': '#121212' };
    const day = { '--surface': '#ffffff', '--text-primary': '#1b1b1b', '--hairline': '#e2e2e2', '--background': '#ffffff' };
    const paint = (tokens: Record<string, string>) => {
        for (const [k, v] of Object.entries(tokens)) root().style.setProperty(k, v);
    };

    afterEach(() => forgetTheme());

    it('reads the theme in force', () => {
        paint(night);
        expect(captionColours(root())).toEqual({ caption: '#1b1b1b', text: '#e9e9e9', border: '#2a2a2a', background: '#121212', dark: true, system: true });
        paint(day);
        expect(captionColours(root())).toEqual({ caption: '#ffffff', text: '#1b1b1b', border: '#e2e2e2', background: '#ffffff', dark: false, system: true });
        root().removeAttribute('style');
        expect(captionColours(root())).toBeNull();
    });

    it('tells dark from light by the caption, else by the theme', () => {
        expect(hexLuminance('#000')).toBe(0);
        expect(hexLuminance('#ffffff')).toBeCloseTo(1);
        expect(hexLuminance('#1b1b1b')!).toBeLessThan(0.5);
        expect(hexLuminance('rgb(0, 0, 0)')).toBeNull();
        paint({ ...night, '--surface': 'color-mix(in srgb, red 10%, black)' });
        root().dataset.theme = 'night';
        expect(captionColours(root())!.dark).toBe(true);
        root().dataset.theme = 'day';
        expect(captionColours(root())!.dark).toBe(false);
        root().dataset.theme = 'night';
    });

    it('hands the shell the colours at start and again when the theme changes, once each', async () => {
        paint(night);
        const { st, frame } = await frameOver({ available: false, caption: true });
        expect(frame.available).toBe(false);
        expect(frame.framed).toBe(false);
        expect(root().hasAttribute('data-csd')).toBe(false);
        expect(st.captions).toEqual([{ caption: '#1b1b1b', text: '#e9e9e9', border: '#2a2a2a', background: '#121212', dark: true, system: true }]);
        paint(day);
        chooseTheme('day');
        expect(st.captions.at(-1)).toEqual({ caption: '#ffffff', text: '#1b1b1b', border: '#e2e2e2', background: '#ffffff', dark: false, system: false });
        const n = st.captions.length;
        chooseTheme('day');
        await frame.refresh();
        expect(st.captions).toHaveLength(n);
    });

    it('says whether the theme follows the system, and a change of that alone is sent', async () => {
        paint(night);
        chooseTheme('night');
        const { st } = await frameOver({ available: false, caption: true });
        expect(st.captions.at(-1)).toMatchObject({ dark: true, system: false });
        followSystem();
        expect(st.captions.at(-1)).toMatchObject({ dark: true, system: true });
    });

    it('is not asked of a shell that does not paint it, and an older shell is let be', async () => {
        paint(night);
        const linux = await frameOver({ transparent: true });
        expect(linux.st.captions).toEqual([]);
        useWindowShell(null);
        const old = await frameOver({ available: false, caption: true, captionRefused: true });
        await flush();
        expect(old.frame.available).toBe(false);
    });
});
