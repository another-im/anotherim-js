// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { details } from '../src/state/details.js';
import { DETAILS_PANE, ROOM_MEMBERS } from '../src/state/preferences.js';
import { dismissTopLayer } from '../src/state/shell.js';
import { xmlConsoleDock } from '../src/state/xml-console-dock.js';
import { dialogMeta } from '../src/state/dialogs.js';
import { AimAppShell } from '../src/views/app-shell.js';
import type { AimXmlConsole } from '../src/views/sheets/xml-console.js';
import { flush } from './fake-transport.js';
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

const asides = (root: ShadowRoot) => [...root.querySelectorAll('.panes > aside')].map((a) => a.className);
const docked = (root: ShadowRoot) => root.querySelector<AimXmlConsole>('.panes aside.console aim-xml-console');
const over = (root: ShadowRoot) => root.querySelector<AimXmlConsole>('aim-xml-console:not([docked])');

afterEach(() => {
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
        store.settings.set(DETAILS_PANE, 'sidebar');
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

    it("draws the open chat's own page: the column follows the chat, and goes with no chat open", async () => {
        vi.stubGlobal('ResizeObserver', undefined);
        width(false);
        const { store, shell, root } = await mounted();
        store.settings.set(ROOM_MEMBERS, '0');
        void store.openChat(REED);
        store.settings.set(DETAILS_PANE, 'sidebar');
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
        store.settings.set(DETAILS_PANE, 'sidebar');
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

    it('measures the room: the panes less the list, its divider and the narrowest chat', async () => {
        let observed: (() => void) | undefined;
        const watched: Element[] = [];
        vi.stubGlobal(
            'ResizeObserver',
            class {
                constructor(fn: () => void) {
                    observed = fn;
                }
                observe(el: Element) {
                    watched.push(el);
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
            expect(watched.map((e) => e.localName || e.className)).toEqual(['div', 'aim-chat-list']);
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
});
