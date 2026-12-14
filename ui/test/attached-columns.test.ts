// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { details } from '../src/state/details.js';
import { ROOM_MEMBERS } from '../src/state/preferences.js';
import { dismissTopLayer } from '../src/state/shell.js';
import { xmlConsoleDock } from '../src/state/xml-console-dock.js';
import { dialogMeta } from '../src/state/dialogs.js';
import { AimAppShell } from '../src/views/app-shell.js';
import type { AimXmlConsole } from '../src/views/sheets/xml-console.js';
import { flush } from './fake-transport.js';
import { html } from 'lit';
import { registerDialog } from '../src/views/sheets/registry.js';
import { DIALOG_MODE } from '../src/state/preferences.js';
import { deepActiveElement } from '../src/views/sheet.js';
import { hasTextSelection } from '../src/views/text-selection.js';
import { chatRow, seededStore } from './seeded-store.js';

/*
 * The attached dialogs' host (views/attached-columns.ts): the columns of
 * `Ui.state.attached` drawn in the shell's panes in slot order, the details
 * column out of sight without room, the console over the window without
 * room, the step back console-then-details after the add-account sheet,
 * the details column's page for the open chat, and nothing for a room's
 * people beside a 1:1 chat.
 */

const ACC = 'ann@another.im';
const REED = 'reed@example.net';
const ROOM = 'tea@rooms.example.net';

/** `matchMedia` answering the shell's phone query as `narrow` says. */
function width(narrow: boolean) {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: narrow && q.includes('720'), media: q, addEventListener() {}, removeEventListener() {} }));
    // A window that meets Auto's 1100 px, or a phone's.
    vi.stubGlobal('innerWidth', narrow ? 360 : 1280);
}

async function mounted() {
    const seeded = await seededStore({
        [ACC]: [chatRow({ jid: REED, name: 'Reed' }), chatRow({ jid: ROOM, name: 'Tea', groupchat: true, source: 'bookmark' })],
    });
    const shell = new AimAppShell();
    shell.store = seeded.store;
    document.body.replaceChildren(shell);
    await shell.updateComplete;
    return { ...seeded, shell, root: shell.shadowRoot! };
}

async function settle(shell: AimAppShell) {
    for (let i = 0; i < 3; i++) {
        await flush();
        await shell.updateComplete;
    }
}

const asides = (root: ShadowRoot) => [...root.querySelectorAll('.panes aside')].map((a) => a.className);
const docked = (root: ShadowRoot) => root.querySelector<AimXmlConsole>('.panes aside.console aim-xml-console');
const over = (root: ShadowRoot) => root.querySelector<AimXmlConsole>('aim-xml-console:not([docked])');

/*
 * A companion of 0.8's (contacts, service discovery and the like, W3's
 * kinds): attached in the right column, 380 wide, over the window without
 * room. Its own page step back, as Contacts' pages have (`Ui.onBack`).
 */
const COMPANION = 'ac-companion';
let pageDeep = false;
registerDialog(COMPANION, { surfaces: ['modal', 'attached'], width: '560px', height: '80%', columnWidth: 380 }, (_props, ctx) => {
    ctx.store.ui.onBack(ctx.id, () => {
        if (!pageDeep) return false;
        pageDeep = false;
        return true;
    });
    return html`<aim-sheet data-sheet="ac-companion" heading="Companion" ?inline=${ctx.mode === 'attached'}><p>companion</p></aim-sheet>`;
});
/** A companion of one chat's (threads, media, OMEMO keys: `chatBound`). */
const BOUND = 'ac-chat-companion';
registerDialog(BOUND, { surfaces: ['modal', 'attached'], columnWidth: 340, chatBound: true }, (props, ctx) =>
    html`<aim-sheet data-sheet="ac-chat-companion" heading=${String(props.jid ?? '')} ?inline=${ctx.mode === 'attached'}><p>bound</p></aim-sheet>`,
);
const column = (root: ShadowRoot) => root.querySelector<HTMLElement>(`aim-chat-view > aside.details.companion[data-kind="${COMPANION}"]`);
const overSheet = (root: ShadowRoot) => root.querySelector<HTMLElement>(`.attached-over[data-kind="${COMPANION}"] aim-sheet`);

afterEach(() => {
    pageDeep = false;
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    localStorage.clear();
});

describe('the attached columns', () => {
    it('draws the details column and the docked console from the slots, details first', async () => {
        vi.stubGlobal('ResizeObserver', undefined);
        width(false);
        const { store, shell, root } = await mounted();
        void store.openChat(REED);
        details(store).open(ACC, REED, false);
        xmlConsoleDock(store).open(ACC);
        await settle(shell);
        expect(store.ui.state.attached.map((a) => [a.slot, a.kind])).toEqual([
            ['details', 'contact-info'],
            ['console', 'xml-console'],
        ]);
        expect(asides(root)).toEqual(['details ', 'console']);
        // Each drawn by its kind's renderer, attached: the sheet inline.
        const page = root.querySelector('aside.details aim-contact-info')!;
        expect(page.hasAttribute('inline')).toBe(true);
        expect(docked(root)!.docked).toBe(true);
        expect(over(root)).toBeNull();
        // The divider between the chat and the console, its width the dock's.
        const divider = root.querySelector('.panes > aim-column-divider') as HTMLElement & { width: number; min: number };
        expect(divider.width).toBe(xmlConsoleDock(store).width);
        expect(divider.min).toBe(dialogMeta('xml-console').columnMin);
        // Sheets come and go over them, and closeAll leaves them up.
        store.ui.open('presence', { acc: ACC });
        store.ui.closeAll();
        await settle(shell);
        expect(asides(root)).toEqual(['details ', 'console']);
    });

    it("puts the right column beside the chat's own column, the window's whole height, and the console at the window's edge (the owner, 2026-12-03)", async () => {
        vi.stubGlobal('ResizeObserver', undefined);
        width(false);
        const { store, shell, root } = await mounted();
        void store.openChat(REED);
        details(store).open(ACC, REED, false);
        xmlConsoleDock(store).open(ACC);
        await settle(shell);
        const view = root.querySelector('aim-chat-view')!;
        await view.updateComplete;
        const aside = root.querySelector<HTMLElement>('aside.details')!;
        expect(aside.parentElement).toBe(view);
        expect(aside.slot).toBe('column');
        // The slot is the view's own child, after the chat's column: the
        // chat's header over the timeline (and a thread), the column beside
        // all of it from the window's top, as the list is on the left.
        const slot = view.shadowRoot!.querySelector('slot[name="column"]')!;
        expect(slot.parentNode).toBe(view.shadowRoot);
        const col = slot.previousElementSibling!;
        expect(col.classList.contains('chat-col')).toBe(true);
        expect(col.querySelector(':scope > header')).not.toBeNull();
        expect(col.querySelector(':scope > .below > .main > .feed')).not.toBeNull();
        expect(view.hasAttribute('raised')).toBe(false);
        // The page's sheet inline; the window's buttons stay in the chat's header (the owner, 2026-12-03).
        const page = aside.querySelector('aim-contact-info')!;
        await (page as unknown as { updateComplete: Promise<unknown> }).updateComplete;
        const sheet = (page.shadowRoot ?? page).querySelector('aim-sheet') as (HTMLElement & { updateComplete: Promise<unknown> }) | null;
        expect(sheet).not.toBeNull();
        await sheet!.updateComplete;
        expect(sheet!.shadowRoot!.querySelector('aim-window-controls')).toBeNull();
        expect(sheet!.shadowRoot!.querySelectorAll('header .x')).toHaveLength(1);
        expect(view.shadowRoot!.querySelector('.chat-col > header aim-window-controls[side="end"]')).not.toBeNull();
        expect(sheet!.shadowRoot!.querySelector('header')!.hasAttribute('data-window-drag')).toBe(true);
        // The console keeps the window's edge, header and all.
        expect(root.querySelector('.panes > aside.console')).not.toBeNull();
    });

    it("keeps the window's buttons in the chat's header while the column is beside the chat, and gives a thread its share of the chat's row (the owner, 2026-12-03)", async () => {
        vi.stubGlobal('ResizeObserver', undefined);
        width(false);
        // The column 340 wide, as the shell lays it out; nothing else measured.
        const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            const w = this.matches('aside.details') ? 340 : 0;
            return { x: 0, y: 0, top: 0, left: 0, bottom: 0, right: w, width: w, height: 0, toJSON() {} } as DOMRect;
        });
        try {
            const { store, shell, root } = await mounted();
            void store.openChat(REED);
            details(store).open(ACC, REED, false);
            await settle(shell);
            const view = root.querySelector('aim-chat-view')!;
            await view.updateComplete;
            expect(root.querySelector('aside.details')!.parentElement).toBe(view);
            expect(view.style.getPropertyValue('--column-width')).toBe('340px');
            expect(view.hasAttribute('columned')).toBe(true);
            const styles = [(view.constructor as unknown as { styles: unknown }).styles].flat(Infinity).map((c) => (c as { cssText?: string }).cssText ?? '').join('\n');
            // The chat's header keeps its end buttons: none hidden for the column.
            expect(styles).not.toMatch(/:host\(\[columned\]\) header aim-window-controls/);
            // The thread's width is 55 % of the chat's own row, at most 440 px: the column is not in it.
            expect(styles).toContain('--thread-width: min(440px, 55%)');
            // The column put away: the chat's header has the buttons again.
            details(store).close();
            await settle(shell);
            expect(root.querySelector('aside.details')).toBeNull();
            expect(view.style.getPropertyValue('--column-width')).toBe('');
            expect(view.hasAttribute('columned')).toBe(false);
        } finally {
            rect.mockRestore();
        }
    });

    it('keeps the column beside the blank page with no chat open: a companion', async () => {
        vi.stubGlobal('ResizeObserver', undefined);
        width(false);
        const { store, shell, root } = await mounted();
        store.ui.show(COMPANION, {});
        store.ui.setRoom(380);
        await settle(shell);
        const view = root.querySelector('aim-chat-view')!;
        await view.updateComplete;
        expect(column(root)!.slot).toBe('column');
        const col = view.shadowRoot!.querySelector('slot[name="column"]')!.previousElementSibling!;
        expect(col.classList.contains('chat-col')).toBe(true);
        expect(col.querySelector(':scope > header.bare-bar')).not.toBeNull();
        expect(col.querySelector(':scope > .below > .blank')).not.toBeNull();
    });

    it("draws the open chat's own page: the column follows the chat, and goes with no chat open", async () => {
        vi.stubGlobal('ResizeObserver', undefined);
        width(false);
        const { store, shell, root } = await mounted();
        store.settings.set(ROOM_MEMBERS, '0');
        void store.openChat(REED);
        details(store).open(ACC, REED, false);
        await settle(shell);
        const info = root.querySelector('aside.details aim-contact-info') as HTMLElement & { acc: string; jid: string };
        expect([info.acc, info.jid]).toEqual([ACC, REED]);
        void store.openChat(ROOM);
        await settle(shell);
        // The room's own page in the same column, not the contact's.
        const room = root.querySelector('aside.details aim-muc-details') as HTMLElement & { acc: string; jid: string };
        expect(room).not.toBeNull();
        expect(room.hasAttribute('people')).toBe(false);
        expect(room.hasAttribute('inline')).toBe(true);
        expect(room.jid).toBe(ROOM);
        expect(root.querySelector('aside.details aim-contact-info')).toBeNull();
        store.closeChat();
        await settle(shell);
        expect(root.querySelector('aside.details')).toBeNull();
        expect(details(store).shown).toBe(true);
    });

    it("draws the person's own page beside a secret chat, and the chat's Details attach as any chat's (audit 2026-11-02 UI3-1, U1-4)", async () => {
        vi.stubGlobal('ResizeObserver', undefined);
        width(false);
        const OTR = `${REED}/phone`;
        const TG = '42+e2e-7@telegram.example';
        const seeded = await seededStore({
            [ACC]: [
                chatRow({ jid: REED, name: 'Reed' }),
                chatRow({ jid: OTR, name: 'Reed', kind: 'secret', peer: REED, resource: 'phone', source: 'otr' }),
                chatRow({ jid: TG, name: 'Tg', kind: 'mtproto', peer: '42@telegram.example' }),
            ],
        });
        const shell = new AimAppShell();
        shell.store = seeded.store;
        document.body.replaceChildren(shell);
        await shell.updateComplete;
        const { store } = seeded;
        const root = shell.shadowRoot!;
        store.settings.set(ROOM_MEMBERS, '0');
        void store.openChat(OTR);
        // The header's Details… asks for the person: beside the chat, as for any chat.
        details(store).open(ACC, REED, false);
        expect(details(store).shown).toBe(true);
        expect(store.ui.state.sheets).toEqual([]);
        await settle(shell);
        const info = () => root.querySelector('aside.details aim-contact-info') as HTMLElement & { acc: string; jid: string };
        expect([info().acc, info().jid]).toEqual([ACC, REED]);
        void store.openChat(TG);
        await settle(shell);
        expect(info().jid).toBe('42@telegram.example');
    });

    it("draws a room's people beside the room with the members width, and nothing beside a 1:1 chat", async () => {
        vi.stubGlobal('ResizeObserver', undefined);
        width(false);
        const { store, shell, root } = await mounted();
        void store.openChat(ROOM);
        await settle(shell);
        expect(store.ui.attached('details')?.kind).toBe('muc-people');
        expect(asides(root)).toEqual(['details members']);
        const people = root.querySelector('aside.details aim-muc-details')!;
        expect(people.hasAttribute('people')).toBe(true);
        expect(people.hasAttribute('inline')).toBe(true);
        void store.openChat(REED);
        await settle(shell);
        expect(asides(root)).toEqual([]);
        // Up, but drawing nothing: a step back leaves it.
        expect(details(store).shown).toBe(true);
        expect(dismissTopLayer(store)).toBe(false);
        expect(details(store).shown).toBe(true);
    });

    it('keeps the details column out of sight without room, and gives the docked console its share first', async () => {
        vi.stubGlobal('ResizeObserver', undefined);
        width(false);
        const { store, shell, root } = await mounted();
        void store.openChat(ROOM);
        await settle(shell);
        expect(asides(root)).toEqual(['details members']);
        // The column's 340 (the room measured as the wider page's, MUC_PEOPLE_META).
        store.ui.setRoom(339);
        await settle(shell);
        expect(asides(root)).toEqual([]);
        expect(details(store)).toMatchObject({ shown: true, visible: false });
        store.ui.setRoom(340);
        await settle(shell);
        expect(asides(root)).toEqual(['details members']);
        // The console docked takes its 380 first: 719 leaves the details 339.
        xmlConsoleDock(store).open(ACC);
        store.ui.setRoom(719);
        await settle(shell);
        expect(asides(root)).toEqual(['console']);
        store.ui.setRoom(720);
        await settle(shell);
        expect(asides(root)).toEqual(['details members', 'console']);
    });

    it('draws the console over the window without room for its narrowest, the same capture, and docks it again with the room', async () => {
        vi.stubGlobal('ResizeObserver', undefined);
        width(false);
        const { store, shell, root } = await mounted();
        const dock = xmlConsoleDock(store);
        dock.open(ACC);
        await settle(shell);
        const capture = dock.console!;
        expect(docked(root)!.capture).toBe(capture);
        // Narrower than the console's 320: over the window, not in the panes.
        store.ui.setRoom(319);
        await settle(shell);
        expect(docked(root)).toBeNull();
        expect(root.querySelector('.panes > aim-column-divider')).toBeNull();
        const el = over(root)!;
        expect(el.capture).toBe(capture);
        expect(el.closest('.panes')).toBeNull();
        expect(store.ui.state.sheets).toEqual([]);
        expect(store.ui.attached('console')).toBeDefined();
        // A console narrower than the reader's width takes what there is.
        store.ui.setRoom(330);
        await settle(shell);
        expect(over(root)).toBeNull();
        expect(root.querySelector<HTMLElement>('aside.console')!.style.getPropertyValue('--console-width')).toBe('330px');
        expect(docked(root)!.capture).toBe(capture);
    });

    it('draws the console over the window at phone width whatever the room', async () => {
        vi.stubGlobal('ResizeObserver', undefined);
        width(true);
        const { store, shell, root } = await mounted();
        xmlConsoleDock(store).open(ACC);
        await settle(shell);
        expect(docked(root)).toBeNull();
        expect(over(root)).not.toBeNull();
        expect(store.ui.visible('console')).toBe(false);
    });

    it('steps back the add-account sheet first, then the console (recording on), then the details column', async () => {
        vi.stubGlobal('ResizeObserver', undefined);
        width(false);
        const { store, shell, root } = await mounted();
        void store.openChat(REED);
        details(store).open(ACC, REED, false);
        const dock = xmlConsoleDock(store);
        dock.open(ACC);
        root.querySelector('aim-chat-list')!.dispatchEvent(new CustomEvent('add-account'));
        await settle(shell);
        expect(root.querySelector('aim-add-account')).not.toBeNull();

        expect(dismissTopLayer(store)).toBe(true);
        await settle(shell);
        expect(root.querySelector('aim-add-account')).toBeNull();
        expect(asides(root)).toEqual(['details ', 'console']);

        expect(dismissTopLayer(store)).toBe(true);
        await settle(shell);
        expect(dock).toMatchObject({ shown: false, recording: true });
        expect(asides(root)).toEqual(['details ']);

        expect(dismissTopLayer(store)).toBe(true);
        await settle(shell);
        expect(details(store).shown).toBe(false);
        expect(asides(root)).toEqual([]);
        expect(dismissTopLayer(store)).toBe(false);
    });

    it('Esc with words selected: the menu first, then the words alone, the column and the chat staying, then the column (#231)', async () => {
        vi.stubGlobal('ResizeObserver', undefined);
        width(false);
        const { store, shell, root } = await mounted();
        void store.openChat(REED);
        details(store).open(ACC, REED, false);
        await settle(shell);
        // Words picked with the mouse: the field let go of the focus.
        (deepActiveElement() as HTMLElement | null)?.blur();
        const p = document.body.appendChild(document.createElement('p'));
        p.textContent = 'some words';
        const range = document.createRange();
        range.selectNodeContents(p);
        document.getSelection()!.addRange(range);
        store.ui.menu({ x: 0, y: 0, items: [{ label: 'Copy selection', run: () => {} }] });

        expect(dismissTopLayer(store)).toBe(true);
        await settle(shell);
        expect(store.ui.state.menu).toBeNull();
        expect(hasTextSelection()).toBe(true);

        expect(dismissTopLayer(store)).toBe(true);
        await settle(shell);
        expect(hasTextSelection()).toBe(false);
        expect(details(store).shown).toBe(true);
        expect(asides(root)).toEqual(['details ']);
        expect(store.state.openChat).toBe(REED);

        expect(dismissTopLayer(store)).toBe(true);
        await settle(shell);
        expect(details(store).shown).toBe(false);
        p.remove();
    });

    it('measures the room: the panes less the list, its divider and the narrowest chat', async () => {
        let observed: (() => void) | undefined;
        const watched: Element[] = [];
        vi.stubGlobal(
            'ResizeObserver',
            class {
                #fn: () => void;
                constructor(fn: () => void) {
                    this.#fn = fn;
                }
                observe(el: Element) {
                    watched.push(el);
                    // The tag bar watches its own tab row for its edge fade (#146), apart from this.
                    if (el.getAttribute('role') !== 'tablist') observed = this.#fn;
                }
                disconnect() {}
            },
        );
        width(false);
        const sizes = { panes: 1100, list: 320 };
        const proto = HTMLElement.prototype;
        const client = Object.getOwnPropertyDescriptor(proto, 'clientWidth');
        const offset = Object.getOwnPropertyDescriptor(proto, 'offsetWidth');
        Object.defineProperty(proto, 'clientWidth', {
            configurable: true,
            get(this: HTMLElement) {
                return this.classList.contains('panes') ? sizes.panes : 0;
            },
        });
        Object.defineProperty(proto, 'offsetWidth', {
            configurable: true,
            get(this: HTMLElement) {
                if (this.localName === 'aim-chat-list') return sizes.list;
                return this.localName === 'aim-pane-divider' ? 1 : 0;
            },
        });
        try {
            const { store, shell, root } = await mounted();
            await settle(shell);
            expect(watched.filter((e) => e.getAttribute('role') !== 'tablist').map((e) => e.localName || e.className)).toEqual(['div', 'aim-chat-list']);
            expect(store.ui.room).toBe(1100 - 320 - 1 - 380);
            sizes.panes = 1000;
            observed!();
            expect(store.ui.room).toBe(1000 - 320 - 1 - 380);
            // The policy is told the window's open chat (Ui.useEnv).
            void store.openChat(REED);
            expect(store.ui.env()).toMatchObject({ openChat: REED, activeAccount: ACC, room: 299 });
            expect(root.querySelector('.panes')).not.toBeNull();
        } finally {
            if (client) Object.defineProperty(proto, 'clientWidth', client);
            else delete (proto as { clientWidth?: number }).clientWidth;
            if (offset) Object.defineProperty(proto, 'offsetWidth', offset);
            else delete (proto as { offsetWidth?: number }).offsetWidth;
        }
    });

    it('draws a companion in the right column at its own width under Auto on a wide window', async () => {
        vi.stubGlobal('ResizeObserver', undefined);
        width(false);
        const { store, shell, root } = await mounted();
        store.settings.set(ROOM_MEMBERS, '0');
        expect(store.ui.show(COMPANION, { acc: ACC })).toBe('attached');
        await settle(shell);
        const col = column(root)!;
        expect(col).not.toBeNull();
        expect(col.style.getPropertyValue('--details-width')).toBe('380px');
        expect(col.querySelector('aim-sheet')!.hasAttribute('inline')).toBe(true);
        expect(store.ui.state.sheets).toEqual([]);
        expect(details(store).shown).toBe(false);
        // Shown again: the same column, not a second one or a sheet.
        expect(store.ui.show(COMPANION, { acc: ACC })).toBe('attached');
        expect(store.ui.state.attached).toHaveLength(1);
        // Its close (the sheet's X) puts the column away.
        col.querySelector('aim-sheet')!.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
        await settle(shell);
        expect(column(root)).toBeNull();
        expect(store.ui.attached('details')).toBeUndefined();
    });

    it("widens the right column by its edge, kept for its kind, and a double-click gives its own width back", async () => {
        vi.stubGlobal('ResizeObserver', undefined);
        width(false);
        localStorage.removeItem('anotherim.columnWidths');
        const { store, shell, root } = await mounted();
        store.settings.set(ROOM_MEMBERS, '0');
        store.ui.show(COMPANION, { acc: ACC });
        await settle(shell);
        const edge = column(root)!.querySelector('aim-column-divider')!;
        expect(edge.width).toBe(380);
        edge.dispatchEvent(new CustomEvent('resize-column', { detail: { width: 460 }, bubbles: true, composed: true }));
        await settle(shell);
        expect(column(root)!.style.getPropertyValue('--details-width')).toBe('460px');
        expect(JSON.parse(localStorage.getItem('anotherim.columnWidths')!)).toEqual({ [COMPANION]: 460 });
        edge.dispatchEvent(new CustomEvent('reset-column', { bubbles: true, composed: true }));
        await settle(shell);
        expect(column(root)!.style.getPropertyValue('--details-width')).toBe('380px');
        expect(localStorage.getItem('anotherim.columnWidths')).toBeNull();
    });

    it("steps a companion's own page back on Esc, then puts it away", async () => {
        vi.stubGlobal('ResizeObserver', undefined);
        width(false);
        const { store, shell, root } = await mounted();
        store.ui.show(COMPANION, {});
        await settle(shell);
        pageDeep = true;
        expect(dismissTopLayer(store)).toBe(true);
        expect(pageDeep).toBe(false);
        expect(column(root)).not.toBeNull();
        expect(dismissTopLayer(store)).toBe(true);
        await settle(shell);
        expect(column(root)).toBeNull();
        expect(dismissTopLayer(store)).toBe(false);
    });

    it('moves a companion over the window without room, and back beside the chat with it', async () => {
        vi.stubGlobal('ResizeObserver', undefined);
        width(false);
        const { store, shell, root } = await mounted();
        store.ui.show(COMPANION, {});
        store.ui.setRoom(379);
        await settle(shell);
        expect(column(root)).toBeNull();
        const sheet = overSheet(root)!;
        expect(sheet.hasAttribute('inline')).toBe(false);
        // Its sheet is held in the chat view's stacking context: the view comes up with it.
        const view = root.querySelector('aim-chat-view')!;
        expect(view.hasAttribute('raised')).toBe(true);
        // Over the window from the column's place, no column of its own
        // there (one element for both, UI3-4).
        expect(sheet.closest('aside.details')).toBeNull();
        // Sized as its kind's card, and still the column's, not a sheet of the Ui's.
        expect(root.querySelector<HTMLElement>('.attached-over')!.style.getPropertyValue('--sheet-width')).toBe('560px');
        expect(store.ui.state.sheets).toEqual([]);
        // Esc over the window: its page first, then away.
        pageDeep = true;
        sheet.dispatchEvent(new CustomEvent('close', { detail: { back: true }, bubbles: true, composed: true }));
        expect(pageDeep).toBe(false);
        expect(store.ui.attached('details')).toBeDefined();
        store.ui.setRoom(380);
        await settle(shell);
        expect(overSheet(root)).toBeNull();
        expect(column(root)).not.toBeNull();
        expect(view.hasAttribute('raised')).toBe(false);
    });

    it('moves the columns with the setting: Popups over the window, a 0.8 companion under 1100 px on Auto too, Beside the chat back', async () => {
        vi.stubGlobal('ResizeObserver', undefined);
        width(false);
        const { store, shell, root } = await mounted();
        store.ui.show(COMPANION, {});
        xmlConsoleDock(store).open(ACC);
        await settle(shell);
        expect(column(root)).not.toBeNull();
        expect(docked(root)).not.toBeNull();
        store.settings.set(DIALOG_MODE, 'modal');
        await settle(shell);
        expect(column(root)).toBeNull();
        expect(overSheet(root)).not.toBeNull();
        expect(docked(root)).toBeNull();
        expect(over(root)).not.toBeNull();
        // Opened under Popups: a sheet of the Ui's, as every popup.
        store.ui.detach('details');
        expect(store.ui.show(COMPANION, { again: 1 })).toBe('modal');
        expect(store.ui.state.sheets.map((s) => s.kind)).toEqual([COMPANION]);
        store.ui.closeAll();
        store.ui.attach(COMPANION, {});
        // Auto on a window under 1100 px: the 0.8 companion is a popup,
        // 0.7's console docks still (the user, 2026-11-02).
        store.settings.set(DIALOG_MODE, 'auto');
        vi.stubGlobal('innerWidth', 1000);
        store.ui.envChanged();
        await settle(shell);
        expect(column(root)).toBeNull();
        expect(overSheet(root)).not.toBeNull();
        expect(docked(root)).not.toBeNull();
        // Beside the chat there: columns again.
        store.settings.set(DIALOG_MODE, 'attached');
        await settle(shell);
        expect(column(root)).not.toBeNull();
        expect(docked(root)).not.toBeNull();
    });

    it("keeps a companion's element, so its state, as it moves over the window and back (audit 2026-11-02 UI3-4)", async () => {
        vi.stubGlobal('ResizeObserver', undefined);
        width(false);
        const { store, shell, root } = await mounted();
        store.ui.show(COMPANION, {});
        await settle(shell);
        const sheet = column(root)!.querySelector('aim-sheet') as HTMLElement & { marked?: string };
        // What the element holds of its own: a page, a path, a form's fields.
        sheet.marked = 'deep page';
        store.ui.setRoom(379);
        await settle(shell);
        expect(column(root)).toBeNull();
        expect(overSheet(root)).toBe(sheet);
        expect(sheet.hasAttribute('inline')).toBe(false);
        store.settings.set(DIALOG_MODE, 'modal');
        store.ui.setRoom(1000);
        await settle(shell);
        expect(overSheet(root)).toBe(sheet);
        store.settings.set(DIALOG_MODE, 'auto');
        await settle(shell);
        expect(column(root)!.querySelector('aim-sheet')).toBe(sheet);
        expect(sheet.hasAttribute('inline')).toBe(true);
        expect(sheet.marked).toBe('deep page');
        // Put away and shown again: a new one, from its first page.
        store.ui.detach('details');
        await settle(shell);
        store.ui.show(COMPANION, {});
        await settle(shell);
        expect(column(root)!.querySelector('aim-sheet')).not.toBe(sheet);
    });

    it('keeps Contacts on the bookmark editor, its fields as typed, as it moves over the window and back (UI3-4)', async () => {
        vi.stubGlobal('ResizeObserver', undefined);
        width(false);
        const { store, shell, root } = await mounted();
        expect(store.ui.show('contacts', { acc: ACC })).toBe('attached');
        await settle(shell);
        const el = root.querySelector('aim-chat-view > aside.companion aim-contacts-sheet') as HTMLElement & { push(p: unknown): void; updateComplete: Promise<unknown> };
        el.push({ kind: 'bookmark', jid: '' });
        await el.updateComplete;
        const page = () => (el as unknown as { page: string }).page;
        expect(page()).toBe('bookmark');
        const field = el.shadowRoot!.querySelector<HTMLInputElement>('input');
        if (field) field.value = 'typed, not saved';
        store.ui.setRoom(100);
        await settle(shell);
        expect(root.querySelector('.attached-over aim-contacts-sheet')).toBe(el);
        expect(page()).toBe('bookmark');
        if (field) expect(el.shadowRoot!.querySelector<HTMLInputElement>('input')!.value).toBe('typed, not saved');
        store.ui.setRoom(1000);
        await settle(shell);
        expect(root.querySelector('aim-chat-view > aside.companion aim-contacts-sheet')).toBe(el);
        expect(page()).toBe('bookmark');
    });

    it("puts a chat-bound companion away when another chat or no chat comes to the front, and attaches it only for the open chat (audit 2026-11-02 U4-4, UI3-2)", async () => {
        vi.stubGlobal('ResizeObserver', undefined);
        width(false);
        const { store, shell, root } = await mounted();
        store.settings.set(ROOM_MEMBERS, '0');
        void store.openChat(REED);
        await settle(shell);
        // Another chat's list would sit under this chat's header: a popup instead.
        expect(store.ui.show(BOUND, { acc: ACC, jid: ROOM })).toBe('modal');
        store.ui.closeAll();
        expect(store.ui.show(BOUND, { acc: ACC, jid: REED })).toBe('attached');
        await settle(shell);
        expect(root.querySelector(`aim-chat-view > aside.companion[data-kind="${BOUND}"]`)).not.toBeNull();
        // The same chat again (a re-render, a message): it stays.
        void store.openChat(REED);
        await settle(shell);
        expect(store.ui.attached('details')?.kind).toBe(BOUND);
        void store.openChat(ROOM);
        await settle(shell);
        expect(store.ui.attached('details')).toBeUndefined();
        expect(root.querySelector(`aim-chat-view > aside.companion[data-kind="${BOUND}"]`)).toBeNull();
        // A companion of no one chat (Contacts) stays through a switch.
        store.ui.show(COMPANION, {});
        void store.openChat(REED);
        await settle(shell);
        expect(store.ui.attached('details')?.kind).toBe(COMPANION);
    });

    it('draws a companion over the window at phone width whatever the setting', async () => {
        vi.stubGlobal('ResizeObserver', undefined);
        width(true);
        const { store, shell, root } = await mounted();
        store.settings.set(DIALOG_MODE, 'attached');
        expect(store.ui.show(COMPANION, {})).toBe('modal');
        store.ui.closeAll();
        store.ui.attach(COMPANION, {});
        await settle(shell);
        expect(column(root)).toBeNull();
        expect(overSheet(root)).not.toBeNull();
    });
});

describe('Ui.chatChanged', () => {
    it('lets go of the chat-bound companions of another chat or account, and keeps the open one\'s and the rest', async () => {
        const { store } = await seededStore({ [ACC]: [] });
        const ui = store.ui;
        ui.attach(BOUND, { acc: ACC, jid: REED });
        ui.attach('xml-console', {});
        ui.chatChanged(ACC, REED);
        expect(ui.state.attached.map((a) => a.kind)).toEqual([BOUND, 'xml-console']);
        // The threads list names its chat as `chat`, the account in front when no `acc`.
        ui.chatChanged('bob@else.example', REED);
        expect(ui.state.attached.map((a) => a.kind)).toEqual(['xml-console']);
        ui.attach(BOUND, { chat: ROOM });
        ui.chatChanged(ACC, ROOM);
        expect(ui.state.attached.map((a) => a.kind)).toEqual([BOUND, 'xml-console']);
        ui.chatChanged(ACC, '');
        expect(ui.state.attached.map((a) => a.kind)).toEqual(['xml-console']);
        // Media of every chat (no jid) is no one chat's.
        ui.attach(BOUND, { acc: ACC, jid: '' });
        ui.chatChanged(ACC, REED);
        expect(ui.state.attached.map((a) => a.kind)).toEqual([BOUND, 'xml-console']);
    });
});
