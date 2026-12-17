// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../src/state/store.js';
import { ownVerify } from '../src/state/own-verify.js';
import { newDevicePrompts } from '../src/state/omemo-prompt.js';
import { dismissTopLayer } from '../src/state/shell.js';
import { AimDeviceVerify } from '../src/views/device-verify.js';
import { AimNewDevicePrompt } from '../src/views/new-device-prompt.js';
import { holdLayer, layerCount, topLayerElement } from '../src/views/modal-layer.js';
import { deepActiveElement } from '../src/views/sheet.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The layer that takes the keys and the pointer is the one drawn in front
 * (views/modal-layer.ts `restack`; issue #241): "Verify your device" and a
 * contact's "New device for ..." stacked, in either order, and any pile of
 * layers with z-indexes of their own and places on the page that disagree
 * with the order they came in.
 */

const ACC = 'me@another.im';
const PEER = 'pavel@another.im';
const FP = '05aa11bb22cc33dd44ee55ff66007711882299aa33bb44cc55dd66ee77ff8800';

afterEach(() => {
    document.body.replaceChildren();
});

function z(el: Element): number {
    const n = parseInt(getComputedStyle(el).zIndex, 10);
    return Number.isFinite(n) ? n : 0;
}

/** Whether `a` is painted over `b`, both in the body's stacking context: the higher z-index, else the later on the page. */
function over(a: { el: Element; z: number }, b: { el: Element; z: number }): boolean {
    if (a.z !== b.z) return a.z > b.z;
    return !!(b.el.compareDocumentPosition(a.el) & Node.DOCUMENT_POSITION_FOLLOWING);
}

/** The one painted in front of `items`. */
function front<T extends { el: Element; z: number }>(items: T[]): T {
    return items.reduce((top, it) => (over(it, top) ? it : top));
}

function composedIn(root: Element, node: Node): boolean {
    for (let n: Node | null = node; n; n = n instanceof ShadowRoot ? n.host : n.parentNode) if (n === root) return true;
    return false;
}

function isInert(el: Element): boolean {
    for (let n: Node | null = el; n; n = n instanceof ShadowRoot ? n.host : n.parentNode) if ((n as HTMLElement).inert) return true;
    return false;
}

describe('verify-device and new-device stacked (issue #241)', () => {
    async function setup() {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const real = Object.getOwnPropertyDescriptor(Store.prototype, 'state')!.get!;
        Object.defineProperty(store, 'state', { get: () => ({ ...real.call(store), accounts: [ACC] }) });
        void store.begin();
        const verify = ownVerify(store);
        const prompts = newDevicePrompts(store);
        await flush();
        // In the shell's order: the new-device prompt first on the page, the verify window after it.
        const prompt = new AimNewDevicePrompt();
        prompt.store = store;
        const win = new AimDeviceVerify();
        win.store = store;
        document.body.append(prompt, win);
        await prompt.updateComplete;
        await win.updateComplete;
        const redraw = async () => {
            await flush();
            await prompt.updateComplete;
            await win.updateComplete;
            for (const s of document.body.querySelectorAll('*')) await (s.shadowRoot?.querySelector('aim-sheet') as unknown as { updateComplete?: Promise<unknown> })?.updateComplete;
            await new Promise((r) => setTimeout(r, 0));
        };
        const sheetOf = (host: HTMLElement) => host.shadowRoot!.querySelector<HTMLElement>('aim-sheet');
        const contactDevice = () =>
            transport.event('omemo', 'NewDevice', { acc: ACC, jid: PEER, device: 77, fingerprint: FP, profiles: ['v2'], own: false });
        const ownDevice = () => verify.offer(ACC, 771001, FP);
        /** Both sheets drawn: the one painted in front is the one awake, the one with the focus, and the other is inert. */
        const expectFrontActive = (want: 'verify' | 'new-device') => {
            const a = { name: 'new-device', el: sheetOf(prompt)!, z: 0 };
            const b = { name: 'verify', el: sheetOf(win)!, z: 0 };
            expect(a.el).not.toBeNull();
            expect(b.el).not.toBeNull();
            a.z = z(a.el);
            b.z = z(b.el);
            const top = front([a, b]);
            const under = top === a ? b : a;
            expect(top.name).toBe(want);
            expect(topLayerElement()).toBe(top.el);
            expect(isInert(top.el)).toBe(false);
            expect(isInert(under.el)).toBe(true);
            const focus = deepActiveElement();
            expect(focus && composedIn(top.el, focus)).toBe(true);
        };
        return { store, verify, prompts, prompt, win, redraw, sheetOf, contactDevice, ownDevice, expectFrontActive };
    }

    it('draws the contact\'s prompt in front when it comes after "Verify your device", and only it takes clicks and keys', async () => {
        const t = await setup();
        t.ownDevice();
        await t.redraw();
        expect(t.sheetOf(t.win)).not.toBeNull();
        t.contactDevice();
        await t.redraw();
        expect(layerCount()).toBe(2);
        t.expectFrontActive('new-device');
        // Esc (or the back gesture) with the focus fallen to the body puts away the one in front, not the one under it.
        expect(dismissTopLayer(t.store)).toBe(true);
        await t.redraw();
        expect(t.sheetOf(t.prompt)).toBeNull();
        expect(t.sheetOf(t.win)).not.toBeNull();
        expect(isInert(t.sheetOf(t.win)!)).toBe(false);
        // Its raise given back once it is alone.
        expect(t.sheetOf(t.win)!.style.zIndex).toBe('');
    });

    it('draws "Verify your device" in front when it comes after the contact\'s prompt', async () => {
        const t = await setup();
        t.contactDevice();
        await t.redraw();
        expect(t.sheetOf(t.prompt)).not.toBeNull();
        t.ownDevice();
        await t.redraw();
        t.expectFrontActive('verify');
        expect(dismissTopLayer(t.store)).toBe(true);
        await t.redraw();
        expect(t.sheetOf(t.win)).toBeNull();
        expect(t.verify.window).toBeNull();
        expect(t.sheetOf(t.prompt)).not.toBeNull();
        expect(isInert(t.sheetOf(t.prompt)!)).toBe(false);
    });
});

describe('the layer awake is the one drawn in front (any pile)', () => {
    /*
     * Layers with z-indexes of their own (a sheet's 20, the menu's 30, the
     * confirm dialog's 40) at places on the page that disagree with the
     * order they come in, one of them inside a container with a z-index of
     * its own (the chat view raised for a companion drawn from its column).
     */
    type Spec = { name: string; z: number; inContainer?: boolean };
    const SPECS: Spec[] = [
        { name: 'sheet-a', z: 20 },
        { name: 'menu', z: 30 },
        { name: 'dialog', z: 40 },
        { name: 'prompt', z: 20 },
        { name: 'companion', z: 20, inContainer: true },
        { name: 'verify', z: 20 },
    ];

    function build() {
        const container = document.createElement('div');
        container.className = 'container';
        container.style.position = 'relative';
        container.style.zIndex = '20';
        const els = new Map<string, HTMLElement>();
        for (const s of SPECS) {
            const el = document.createElement('div');
            el.className = s.name;
            el.style.position = 'fixed';
            el.style.zIndex = String(s.z);
            el.innerHTML = '<button>ok</button>';
            els.set(s.name, el);
            (s.inContainer ? container : document.body).append(el);
        }
        document.body.append(container);
        return { container, els };
    }

    /** What is painted in front of the body's children: the stacking element of each layer. */
    function paintedTop(container: HTMLElement, held: { name: string; el: HTMLElement }[]) {
        const items = held.map((h) => {
            const stack = h.el.parentElement === container ? container : h.el;
            return { name: h.name, el: stack, z: z(stack) };
        });
        return front(items).name;
    }

    /** A small deterministic generator, for the orders. */
    function rng(seed: number) {
        return () => {
            seed = (seed * 1103515245 + 12345) & 0x7fffffff;
            return seed / 0x7fffffff;
        };
    }

    it('holds for every order of opening and closing', async () => {
        for (let seed = 1; seed <= 60; seed++) {
            const rand = rng(seed);
            const { container, els } = build();
            const held: { name: string; el: HTMLElement; release: () => void }[] = [];
            for (let step = 0; step < 14; step++) {
                const closed = SPECS.filter((s) => !held.some((h) => h.name === s.name));
                const open = closed.length && (!held.length || rand() < 0.6);
                if (open) {
                    const s = closed[Math.floor(rand() * closed.length)]!;
                    const el = els.get(s.name)!;
                    held.push({ name: s.name, el, release: holdLayer(el) });
                } else {
                    const i = Math.floor(rand() * held.length);
                    held.splice(i, 1)[0]!.release();
                }
                if (!held.length) {
                    expect(topLayerElement()).toBeNull();
                    continue;
                }
                // In front: the highest z-index of its own (the dialog over the menu over the sheets),
                // of those the last one opened; it takes the keys and the pointer, and is the one painted in front.
                const own = (name: string) => SPECS.find((s) => s.name === name)!.z;
                const last = held.reduce((top, h) => (own(h.name) >= own(top.name) ? h : top));
                expect(topLayerElement()).toBe(last.el);
                expect(paintedTop(container, held), `seed ${seed} step ${step}`).toBe(last.name);
                expect(isInert(last.el)).toBe(false);
                for (const h of held) if (h !== last) expect(isInert(h.el), `${h.name} under ${last.name}`).toBe(true);
            }
            for (const h of held.splice(0)) h.release();
            // Every z-index given back as it was.
            for (const s of SPECS) expect(els.get(s.name)!.style.zIndex).toBe(String(s.z));
            expect(container.style.zIndex).toBe('20');
            expect(layerCount()).toBe(0);
            document.body.replaceChildren();
        }
    });
});

describe('what floats over every layer', () => {
    it('keeps the floating notices drawn over the sheets alive, so a click on one is never a click on the sheet under it', () => {
        const sheet = document.createElement('div');
        const captcha = document.createElement('aim-captcha-notice');
        const backend = document.createElement('aim-backend-notice');
        const list = document.createElement('div');
        document.body.append(list, sheet, captcha, backend);
        const release = holdLayer(sheet);
        try {
            expect(list.inert).toBe(true);
            expect(captcha.inert).toBe(false);
            expect(backend.inert).toBe(false);
        } finally {
            release(false);
        }
    });
});
