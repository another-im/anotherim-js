// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import { ownVerify } from '../src/state/own-verify.js';
import { newDevicePrompts } from '../src/state/omemo-prompt.js';
import { dismissTopLayer } from '../src/state/shell.js';
import { AimDeviceVerify } from '../src/views/device-verify.js';
import { AimNewDevicePrompt } from '../src/views/new-device-prompt.js';
import { GUARD_MS, holdLayer, layerCount, topLayerElement } from '../src/views/modal-layer.js';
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
        /** One sheet drawn, awake, with the focus. */
        const expectAlone = (want: 'verify' | 'new-device') => {
            const el = sheetOf(want === 'verify' ? win : prompt)!;
            expect(sheetOf(want === 'verify' ? prompt : win)).toBeNull();
            expect(topLayerElement()).toBe(el);
            expect(isInert(el)).toBe(false);
        };
        return { transport, store, verify, prompts, prompt, win, redraw, sheetOf, contactDevice, ownDevice, expectFrontActive, expectAlone };
    }

    it('keeps "Verify your device" in front when a contact\'s question comes after it: the question waits under it, then comes to the front with the focus', async () => {
        const t = await setup();
        t.ownDevice();
        await t.redraw();
        expect(t.sheetOf(t.win)).not.toBeNull();
        t.contactDevice();
        await t.redraw();
        expect(layerCount()).toBe(2);
        t.expectFrontActive('verify');
        // Esc (or the back gesture) with the focus fallen to the body puts away the one in front, not the one under it.
        expect(dismissTopLayer(t.store)).toBe(true);
        await t.redraw();
        expect(t.sheetOf(t.win)).toBeNull();
        expect(t.sheetOf(t.prompt)).not.toBeNull();
        expect(isInert(t.sheetOf(t.prompt)!)).toBe(false);
        expect(composedIn(t.sheetOf(t.prompt)!, deepActiveElement()!)).toBe(true);
        // Nothing raised once it is alone.
        expect(t.sheetOf(t.prompt)!.style.zIndex).toBe('');
    });

    it('keeps the contact\'s question in front when "Verify your device" comes after it, which waits under it', async () => {
        const t = await setup();
        t.contactDevice();
        await t.redraw();
        expect(t.sheetOf(t.prompt)).not.toBeNull();
        t.ownDevice();
        await t.redraw();
        t.expectFrontActive('new-device');
        expect(dismissTopLayer(t.store)).toBe(true);
        await t.redraw();
        expect(t.sheetOf(t.prompt)).toBeNull();
        expect(t.sheetOf(t.win)).not.toBeNull();
        expect(t.verify.window).not.toBeNull();
        expect(isInert(t.sheetOf(t.win)!)).toBe(false);
    });

    it("ignores a click or Enter on the question's buttons for GUARD_MS after it comes to the front, and acts after it", async () => {
        const real = Date.now.bind(Date);
        let now = real();
        const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
        try {
            const t = await setup();
            t.contactDevice();
            await t.redraw();
            const trust = () => t.prompt.shadowRoot!.querySelector<HTMLButtonElement>('button.trust')!;
            const sent = () => t.transport.calls('omemo', 'trust').length;
            now += GUARD_MS - 50;
            trust().click();
            const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true, cancelable: true });
            trust().dispatchEvent(enter);
            expect(enter.defaultPrevented).toBe(true);
            await flush();
            expect(sent()).toBe(0);
            expect(t.prompts.pending?.device).toBe(77);
            // Past it: Enter and the click act.
            now += 100;
            const enterLate = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true, cancelable: true });
            trust().dispatchEvent(enterLate);
            expect(enterLate.defaultPrevented).toBe(false);
            trust().click();
            await flush();
            expect(sent()).toBe(1);
        } finally {
            clock.mockRestore();
        }
    });

    it('guards it again when it comes to the front from under another, and when it asks the next device in the same window', async () => {
        const real = Date.now.bind(Date);
        let now = real();
        const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
        try {
            const t = await setup();
            t.ownDevice();
            await t.redraw();
            t.contactDevice();
            t.transport.event('omemo', 'NewDevice', { acc: ACC, jid: PEER, device: 78, fingerprint: FP, profiles: ['v2'], own: false });
            await t.redraw();
            now += 10 * GUARD_MS;
            // The verify window goes: the question under it comes to the front, guarded from now.
            t.verify.close();
            await t.redraw();
            t.expectAlone('new-device');
            const trust = () => t.prompt.shadowRoot!.querySelector<HTMLButtonElement>('button.trust')!;
            trust().click();
            await flush();
            expect(t.transport.calls('omemo', 'trust')).toHaveLength(0);
            now += GUARD_MS + 1;
            trust().click();
            await t.redraw();
            expect(t.transport.calls('omemo', 'trust').map(([a]) => a.device)).toEqual([77]);
            // The next device, in the same window: guarded again.
            expect(t.prompts.pending?.device).toBe(78);
            trust().click();
            await flush();
            expect(t.transport.calls('omemo', 'trust')).toHaveLength(1);
            now += GUARD_MS + 1;
            trust().click();
            await flush();
            expect(t.transport.calls('omemo', 'trust').map(([a]) => a.device)).toEqual([77, 78]);
        } finally {
            clock.mockRestore();
        }
    });
});

describe('a question that comes by itself waits behind what is up', () => {
    function layer(name: string, zIndex: number) {
        const el = document.createElement('div');
        el.className = name;
        el.style.position = 'fixed';
        el.style.zIndex = String(zIndex);
        el.innerHTML = `<button class="act">${name}</button>`;
        document.body.append(el);
        return el;
    }

    it('does not close the menu or take its focus, and comes to the front once the menu has gone', async () => {
        const list = layer('list', 0);
        const menu = layer('menu', 30);
        const releaseMenu = holdLayer(menu);
        menu.querySelector<HTMLElement>('.act')!.focus();
        const question = layer('question', 20);
        const releaseQ = holdLayer(question, { unasked: true });
        question.querySelector<HTMLElement>('.act')!.focus();
        await Promise.resolve();
        expect(topLayerElement()).toBe(menu);
        expect(deepActiveElement()).toBe(menu.querySelector('.act'));
        expect(isInert(question)).toBe(true);
        expect(isInert(list)).toBe(true);
        menu.remove();
        releaseMenu();
        await Promise.resolve();
        await Promise.resolve();
        expect(topLayerElement()).toBe(question);
        expect(isInert(question)).toBe(false);
        expect(composedIn(question, deepActiveElement()!)).toBe(true);
        releaseQ();
    });

    it('never buries one for good: under sheets opened after it too, it comes up as the last goes, the first come the first', () => {
        const a = layer('sheet-a', 20);
        const releaseA = holdLayer(a);
        const q1 = layer('q1', 20);
        const releaseQ1 = holdLayer(q1, { unasked: true });
        const q2 = layer('q2', 20);
        const releaseQ2 = holdLayer(q2, { unasked: true });
        expect(topLayerElement()).toBe(a);
        // The user opens more, by their own act: in front, as always.
        const b = layer('sheet-b', 20);
        const releaseB = holdLayer(b);
        expect(topLayerElement()).toBe(b);
        const dialog = layer('dialog', 40);
        const releaseD = holdLayer(dialog);
        expect(topLayerElement()).toBe(dialog);
        releaseD();
        dialog.remove();
        expect(topLayerElement()).toBe(b);
        releaseB();
        b.remove();
        expect(topLayerElement()).toBe(a);
        releaseA();
        a.remove();
        expect(topLayerElement()).toBe(q1);
        expect(isInert(q2)).toBe(true);
        releaseQ1();
        q1.remove();
        expect(topLayerElement()).toBe(q2);
        releaseQ2();
        expect(layerCount()).toBe(0);
    });

    it('takes the place of a question that turns into the next page of itself, rather than waiting', () => {
        const a = layer('sheet-a', 20);
        const releaseA = holdLayer(a);
        const q = layer('q', 20);
        const releaseQ = holdLayer(q, { unasked: true });
        releaseA();
        a.remove();
        expect(topLayerElement()).toBe(q);
        const other = layer('other', 20);
        const releaseOther = holdLayer(other, { unasked: true });
        expect(topLayerElement()).toBe(q);
        // q's template swaps in one task: the new element keeps its place in front.
        q.remove();
        releaseQ();
        const q2 = layer('q2', 20);
        const releaseQ2 = holdLayer(q2, { unasked: true });
        expect(topLayerElement()).toBe(q2);
        releaseQ2();
        releaseOther();
    });
});

describe('the layer awake is the one drawn in front (any pile)', () => {
    /*
     * Layers with z-indexes of their own (a sheet's 20, the menu's 30, the
     * confirm dialog's 40) at places on the page that disagree with the
     * order they come in, one of them inside a container with a z-index of
     * its own (the chat view raised for a companion drawn from its column),
     * and two questions that come by themselves (`unasked`).
     */
    type Spec = { name: string; z: number; inContainer?: boolean; unasked?: boolean };
    const SPECS: Spec[] = [
        { name: 'sheet-a', z: 20 },
        { name: 'menu', z: 30 },
        { name: 'dialog', z: 40 },
        { name: 'prompt', z: 20, unasked: true },
        { name: 'companion', z: 20, inContainer: true },
        { name: 'verify', z: 20, unasked: true },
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
            type Held = { name: string; el: HTMLElement; release: () => void; rank: number; seq: number };
            const held: Held[] = [];
            let n = 0;
            const above = (a: Held, b: Held) => a.rank > b.rank || (a.rank === b.rank && a.seq > b.seq);
            for (let step = 0; step < 14; step++) {
                const before = held.length ? held.reduce((t, h) => (above(h, t) ? h : t)) : null;
                const closed = SPECS.filter((s) => !held.some((h) => h.name === s.name));
                const open = closed.length && (!held.length || rand() < 0.6);
                if (open) {
                    const s = closed[Math.floor(rand() * closed.length)]!;
                    const el = els.get(s.name)!;
                    // Asked: its own z-index, the last come. Unasked with others up: under all of them.
                    const waits = s.unasked && held.length > 0;
                    const rank = waits ? Math.min(s.z, ...held.map((h) => h.rank)) : s.z;
                    const seq = waits ? Math.min(...held.map((h) => h.seq)) - 1 : ++n;
                    held.push({ name: s.name, el, release: holdLayer(el, { unasked: s.unasked }), rank, seq });
                    if (waits) expect(topLayerElement(), `${s.name} came by itself: ${before!.name} stays in front`).toBe(before!.el);
                    else if (held.every((h) => SPECS.find((x) => x.name === h.name)!.z <= s.z)) expect(topLayerElement(), `${s.name} opened`).toBe(el);
                } else {
                    const i = Math.floor(rand() * held.length);
                    held.splice(i, 1)[0]!.release();
                }
                // A new task: a question that comes now is no page of one that just went.
                await Promise.resolve();
                if (!held.length) {
                    expect(topLayerElement()).toBeNull();
                    continue;
                }
                // In front: the highest z-index (the dialog over the menu over the sheets; a waiting
                // question no higher than what was up), of those the last come, a waiting question
                // under what was up; it takes the keys and the pointer, and is the one painted in front.
                const last = held.reduce((t, h) => (above(h, t) ? h : t));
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
