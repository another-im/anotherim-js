// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'lit';
import '../src/views/sheet.js';
import type { AimSheet } from '../src/views/sheet.js';
import '../src/views/contacts-sheet.js';
import '../src/views/calls-sheet.js';
import '../src/views/media-browser.js';
import '../src/views/sheets/disco-browser.js';
import '../src/views/sheets/server-info.js';
import '../src/views/scheduled-view.js';
import '../src/views/threads.js';
import '../src/views/encryption-info.js';
import { dialogRenderer, type SheetContext } from '../src/views/sheets/registry.js';
import { dialogMeta } from '../src/state/dialogs.js';
import { seededStore } from './seeded-store.js';

/*
 * The companion dialogs that gain a place beside the chat in 0.8 (design
 * §3b; the user, 2026-10-27: "all of these dialogs - can be in two modes --
 * default (modal popups) or attached (like the muc members or so on)"):
 * each kind's renderer draws its <aim-sheet> inline, taking the focus, when
 * its context says 'attached', and as the sheet over the window otherwise;
 * an inline sheet with `take-focus` takes the focus, keeps Esc to itself
 * and gives the focus back when it goes.
 */

const ACC = 'ann@another.im';
const MIRA = 'mira@example.org';

const KINDS: Array<[string, Record<string, unknown>]> = [
    ['contacts', { acc: ACC }],
    ['calls', { acc: ACC }],
    ['media-browser', { acc: ACC, jid: MIRA, name: 'Mira' }],
    ['disco', { acc: ACC }],
    ['server-info', { acc: ACC }],
    ['scheduled-messages', { acc: ACC, jid: MIRA }],
    ['threads', {}],
    ['encryption-info', { acc: ACC, jid: MIRA }],
];

afterEach(() => {
    document.body.replaceChildren();
});

async function drawn(kind: string, props: Record<string, unknown>, mode: SheetContext['mode']) {
    const { store } = await seededStore({ [ACC]: [] });
    const box = document.createElement('div');
    document.body.append(box);
    const closed: number[] = [];
    render(dialogRenderer(kind)!(props, { store, id: 7, mode, close: () => closed.push(7) }), box);
    const el = box.firstElementChild as HTMLElement & { updateComplete: Promise<unknown> };
    await el.updateComplete;
    const sheet = el.shadowRoot!.querySelector('aim-sheet') as AimSheet;
    await sheet.updateComplete;
    return { el, sheet, store, closed };
}

describe.each(KINDS)('the %s dialog', (kind, props) => {
    it('is a companion: it can sit beside the chat, in the right column', () => {
        expect(dialogMeta(kind).surfaces).toEqual(['modal', 'attached']);
        expect(dialogMeta(kind).follow).toBeUndefined();
    });

    it('goes beside the chat where the policy says so, and once only', async () => {
        const { store } = await seededStore({ [ACC]: [] });
        store.ui.usePolicy(() => 'attached');
        expect(store.ui.show(kind, props)).toBe('attached');
        expect(store.ui.show(kind, props)).toBe('attached');
        expect(store.ui.state.attached.filter((a) => a.kind === kind)).toHaveLength(1);
        expect(store.ui.state.sheets).toEqual([]);
        // A step back with no page of its own puts the column away.
        expect(store.ui.back(store.ui.state.attached[0]!.id)).toBe(true);
        expect(store.ui.state.attached).toEqual([]);
    });

    it('is the sheet over the window where the policy says so', async () => {
        const { store } = await seededStore({ [ACC]: [] });
        store.ui.usePolicy(() => 'modal');
        expect(store.ui.show(kind, props)).toBe('modal');
        expect(store.ui.state.sheets.map((s) => s.kind)).toEqual([kind]);
        expect(store.ui.state.attached).toEqual([]);
    });

    it('is a column beside the chat when attached', async () => {
        const { el, sheet } = await drawn(kind, props, 'attached');
        expect(el.hasAttribute('inline')).toBe(true);
        expect(sheet.inline).toBe(true);
        expect(sheet.takeFocus).toBe(true);
        expect(sheet.mode).toBe('attached');
        expect(sheet.shadowRoot!.querySelector('.card')!.getAttribute('role')).toBe('complementary');
    });

    it('is the sheet over the window when modal', async () => {
        const { el, sheet } = await drawn(kind, props, 'modal');
        expect(el.hasAttribute('inline')).toBe(false);
        expect(sheet.inline).toBe(false);
        expect(sheet.takeFocus).toBe(false);
        expect(sheet.shadowRoot!.querySelector('.card')!.getAttribute('role')).toBe('dialog');
    });
});

describe('a chat-bound companion beside the chat (audit 2026-11-02 U4-4, UI3-2)', () => {
    it('is chat-bound, and names its chat in its heading there, not over the window', async () => {
        for (const kind of ['media-browser', 'scheduled-messages', 'threads', 'encryption-info']) expect(dialogMeta(kind).chatBound).toBe(true);
        for (const kind of ['contacts', 'calls', 'disco', 'server-info']) expect(dialogMeta(kind).chatBound).toBeUndefined();
        expect((await drawn('scheduled-messages', { acc: ACC, jid: MIRA }, 'attached')).sheet.heading).toBe('Scheduled messages — mira');
        expect((await drawn('scheduled-messages', { acc: ACC, jid: MIRA }, 'modal')).sheet.heading).not.toContain('mira');
        expect((await drawn('encryption-info', { acc: ACC, jid: MIRA }, 'attached')).sheet.heading).toBe('OMEMO keys — mira');
        expect((await drawn('encryption-info', { acc: ACC, jid: MIRA }, 'modal')).sheet.heading).toBe('OMEMO keys');
    });
});

async function column(attrs: Record<string, string>) {
    const before = document.createElement('button');
    document.body.append(before);
    before.focus();
    const el = document.createElement('aim-sheet');
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    const events: Array<{ back?: boolean }> = [];
    el.addEventListener('close', (e) => events.push((e as CustomEvent<{ back?: boolean }>).detail ?? {}));
    let reachedWindow = 0;
    const onWindow = (e: KeyboardEvent) => e.key === 'Escape' && reachedWindow++;
    window.addEventListener('keydown', onWindow);
    document.body.append(el);
    await el.updateComplete;
    await Promise.resolve();
    const esc = () => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
    return { el, before, events, esc, reached: () => reachedWindow, off: () => window.removeEventListener('keydown', onWindow) };
}

describe('<aim-sheet inline take-focus>', () => {
    it('takes the focus, keeps Esc to itself as a step back, and gives the focus back when it goes', async () => {
        const c = await column({ inline: '', 'take-focus': '' });
        expect(c.el.shadowRoot!.activeElement).toBe(c.el.shadowRoot!.querySelector('.card'));
        c.esc();
        expect(c.events).toEqual([{ back: true }]);
        expect(c.reached()).toBe(0);
        c.el.remove();
        await Promise.resolve();
        await Promise.resolve();
        expect(document.activeElement).toBe(c.before);
        c.off();
    });

    it('leaves the focus and Esc alone without take-focus, as the details column has it', async () => {
        const c = await column({ inline: '' });
        expect(document.activeElement).toBe(c.before);
        c.esc();
        expect(c.events).toEqual([]);
        expect(c.reached()).toBe(1);
        c.off();
    });
});
