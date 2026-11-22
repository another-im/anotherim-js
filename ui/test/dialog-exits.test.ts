// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { accountsState } from '../src/state/accounts.js';
import { dismissTopLayer, installShellBack, onDismissLayer } from '../src/state/shell.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { menuItems } from '../src/views/menus.js';
import { registeredSheets } from '../src/views/sheets/registry.js';
import type { AimSheet } from '../src/views/sheet.js';
import type { AimChatList } from '../src/views/chat-list.js';
import type { ViewerItem } from '../src/views/media-viewer.js';
import { openMediaViewer } from '../src/views/media-viewer.js';
import '../src/views/overlays.js';
import '../src/views/chat-list.js';
import '../src/views/features.js';
import '../src/views/muc-details.js';
import '../src/views/contact-info.js';
import { confirmRemove } from '../src/views/account-fields.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { flush } from './fake-transport.js';

/*
 * Every dialog has a way out that does nothing (the user, 2026-10-02:
 * "there is no way to close a dialog without destructive actions"): a
 * confirm's Cancel, which has the focus when the confirm is destructive,
 * the ✕ in its head, Esc, the scrim and the Android back gesture; every
 * sheet's ✕ and Esc; and every menu item has a glyph ("'Remove' is without
 * icon"), Remove the bin.
 */

/** No network: a fetch the viewer or the browser asks for fails at once. */
class NoXhr extends EventTarget {
    static readonly DONE = 4;
    status = 0;
    response = null;
    responseType = '';
    timeout = 0;
    upload = new EventTarget();
    open() {}
    setRequestHeader() {}
    send() {
        setTimeout(() => this.dispatchEvent(new Event('error')), 0);
    }
    abort() {}
}

let savedXhr: typeof globalThis.XMLHttpRequest;
beforeEach(() => {
    savedXhr = globalThis.XMLHttpRequest;
    globalThis.XMLHttpRequest = NoXhr as unknown as typeof globalThis.XMLHttpRequest;
});
afterEach(() => {
    globalThis.XMLHttpRequest = savedXhr;
    document.body.replaceChildren();
    delete (globalThis as { __anotherBack?: unknown }).__anotherBack;
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A store over the mock, opened, with the overlays drawn -- the sheets and the dialog live there. */
async function opened() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.replaceChildren(overlays);
    await overlays.updateComplete;
    return { backend, store, overlays };
}

/** The first element matching `sel` under `root`, through every shadow root on the way. */
function deep<T extends Element>(root: ParentNode, sel: string): T | null {
    const hit = root.querySelector<T>(sel);
    if (hit) return hit;
    for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) {
            const inner = deep<T>(el.shadowRoot, sel);
            if (inner) return inner;
        }
    }
    return null;
}

/** Let the overlays, and what a sheet kind draws inside them, finish drawing. */
async function drawn(overlays: AimOverlays) {
    for (let i = 0; i < 3; i++) {
        await overlays.updateComplete;
        await flush();
    }
}

const escape = () => new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true, cancelable: true });

describe('the confirm dialog', () => {
    it('asks before the account is removed with Cancel focused, a ✕ and Esc, and none of them removes it', async () => {
        const { backend, store, overlays } = await opened();
        accountsState(store);
        await wait(50);
        const removed: string[] = [];
        backend.on('account', 'Removed', (a) => removed.push(String(a.acc)));
        // The danger zone's Remove on the account's page under Settings, Accounts.
        const remove = () => void confirmRemove(store, ACCOUNT).then((ok) => ok && accountsState(store).remove(ACCOUNT));
        const root = overlays.shadowRoot!;

        remove();
        await drawn(overlays);
        const ok = root.querySelector<HTMLButtonElement>('.dialog button[type=submit]')!;
        const cancel = root.querySelector<HTMLButtonElement>('.dialog .cancel')!;
        expect(ok.textContent!.trim()).toBe('Log out');
        expect(ok.classList.contains('btn--danger')).toBe(true);
        expect(cancel.textContent!.trim()).toBe('Cancel');
        // A stray Enter or Space lands on Cancel, not on Log out.
        expect(root.activeElement).toBe(cancel);
        expect(root.querySelector('.dialog .head .x')).not.toBeNull();

        // Each way out: Cancel, the ✕, Esc, a tap on the scrim.
        cancel.click();
        await drawn(overlays);
        expect(store.ui.state.dialog).toBeNull();

        remove();
        await drawn(overlays);
        root.querySelector<HTMLButtonElement>('.dialog .head .x')!.click();
        await drawn(overlays);
        expect(store.ui.state.dialog).toBeNull();

        remove();
        await drawn(overlays);
        root.querySelector('.dialog')!.dispatchEvent(escape());
        await drawn(overlays);
        expect(store.ui.state.dialog).toBeNull();

        remove();
        await drawn(overlays);
        root.querySelector<HTMLElement>('.dialog-scrim')!.click();
        await drawn(overlays);
        expect(store.ui.state.dialog).toBeNull();

        await wait(30);
        expect(removed).toEqual([]);
        await backend.stop();
    });

    it('focuses the confirm button of a question that destroys nothing', async () => {
        const { backend, store, overlays } = await opened();
        void store.ui.confirm({ title: 'Join?', confirm: 'Join room' });
        await drawn(overlays);
        const root = overlays.shadowRoot!;
        expect(root.activeElement).toBe(root.querySelector('.dialog button[type=submit]'));
        await backend.stop();
    });

    it('keeps a prompt whose text was changed open on a tap on the scrim, and lets Esc drop it', async () => {
        const { backend, store, overlays } = await opened();
        const answer = store.ui.prompt({ title: 'Rename', label: 'Name', value: 'Pavel' });
        await drawn(overlays);
        const root = overlays.shadowRoot!;
        const input = root.querySelector<HTMLInputElement>('.dialog input')!;
        input.value = 'Pavel Durov';
        root.querySelector<HTMLElement>('.dialog-scrim')!.click();
        await drawn(overlays);
        expect(store.ui.state.dialog).not.toBeNull();
        root.querySelector('.dialog')!.dispatchEvent(escape());
        expect(await answer).toBeNull();
        await backend.stop();
    });

    it('draws a ban, a destructive prompt, in red', async () => {
        const { backend, store, overlays } = await opened();
        void store.ui.prompt({ title: 'Ban', label: 'Reason', confirm: 'Ban', danger: true });
        await drawn(overlays);
        expect(overlays.shadowRoot!.querySelector('.dialog button[type=submit]')!.classList.contains('btn--danger')).toBe(true);
        await backend.stop();
    });
});

describe('every sheet', () => {
    /** Props enough for any kind to draw something. */
    const PHOTO: ViewerItem = {
        key: 'k1',
        url: 'https://x/a.jpg',
        mime: 'image/jpeg',
        name: 'a.jpg',
        kind: 'image',
        author: 'Pavel',
        ts: 1_000_000,
        poster: '',
        duration: 0,
        size: 2048,
    };
    const props = {
        acc: ACCOUNT,
        jid: 'pavel@another.im',
        name: 'Pavel',
        chat: 'pavel@another.im',
        items: [PHOTO],
        index: 0,
        resources: ['pavel@another.im/phone', 'pavel@another.im/desktop'],
        mode: 'start',
        timestamp: 0,
        sid: '',
    };

    it('has a ✕ in its head (or its own, over a picture) and closes on Esc, whatever its kind', async () => {
        const { backend, store, overlays } = await opened();
        const checked: string[] = [];
        for (const kind of registeredSheets()) {
            store.ui.closeAll();
            await drawn(overlays);
            store.ui.open(kind, props);
            await drawn(overlays);
            const slot = overlays.shadowRoot!.querySelector(`.sheet-slot[data-kind="${kind}"]`);
            const sheet = slot && deep<AimSheet>(slot, 'aim-sheet');
            // A kind that draws nothing for made-up props (no such call) is
            // not a dialog anyone can be stuck in.
            if (!sheet) continue;
            await sheet.updateComplete;
            expect(sheet.sticky, kind).toBe(false);
            // The media viewer draws its own, over the picture (own-close, #31).
            if (sheet.ownClose) expect(deep(slot, 'button.shut'), kind).not.toBeNull();
            else expect(sheet.shadowRoot!.querySelector('header .x'), kind).not.toBeNull();
            sheet.dispatchEvent(escape());
            await drawn(overlays);
            expect(
                store.ui.state.sheets.map((s) => s.kind),
                kind,
            ).not.toContain(kind);
            checked.push(kind);
        }
        // The ones the user meets from the account menu and the chat details, at least.
        for (const kind of ['contact-info', 'server-info', 'presence', 'preferences', 'media-browser', 'media-viewer', 'muc-details', 'adhoc', 'encryption-info', 'join-room', 'disco']) {
            expect(checked).toContain(kind);
        }
        expect(checked.length).toBeGreaterThanOrEqual(20);
        await backend.stop();
    });

    it('stays open on a tap on the scrim once text was typed into it, and its ✕ still closes it', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('join-room', { acc: ACCOUNT });
        await drawn(overlays);
        const sheet = deep<AimSheet>(overlays.shadowRoot!, 'aim-sheet')!;
        // Untouched, a tap beside the card closes it.
        sheet.click();
        await drawn(overlays);
        expect(store.ui.state.sheets).toEqual([]);

        store.ui.open('join-room', { acc: ACCOUNT });
        await drawn(overlays);
        const again = deep<AimSheet>(overlays.shadowRoot!, 'aim-sheet')!;
        const field = deep<HTMLInputElement>(overlays.shadowRoot!, 'input[type=text], input:not([type])')!;
        field.value = 'pond@conference.another.im';
        field.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        again.click();
        await drawn(overlays);
        expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['join-room']);
        again.shadowRoot!.querySelector<HTMLButtonElement>('header .x')!.click();
        await drawn(overlays);
        expect(store.ui.state.sheets).toEqual([]);
        await backend.stop();
    });
});

describe('Esc and the back gesture', () => {
    it('close the topmost layer first: the dialog, then the sheets top down, then the add-account sheet', async () => {
        const { backend, store, overlays } = await opened();
        installShellBack(store);
        const back = (globalThis as unknown as { __anotherBack: () => boolean }).__anotherBack;
        let addAccount = true;
        const off = onDismissLayer(() => {
            if (!addAccount) return false;
            addAccount = false;
            return true;
        });
        store.ui.open('preferences');
        store.ui.open('server-info', { acc: ACCOUNT });
        const answer = store.ui.confirm({ title: 'Remove account', confirm: 'Remove', danger: true });
        await drawn(overlays);

        expect(back()).toBe(true);
        expect(await answer).toBe(false);
        expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['preferences', 'server-info']);
        expect(back()).toBe(true);
        expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['preferences']);
        // Esc with the focus fallen to the body does the same, one layer a press.
        document.body.dispatchEvent(escape());
        expect(store.ui.state.sheets).toEqual([]);
        expect(addAccount).toBe(true);
        expect(dismissTopLayer(store)).toBe(true);
        expect(addAccount).toBe(false);
        // Nothing left floating: the gesture is the launcher's.
        expect(dismissTopLayer(store)).toBe(false);
        expect(back()).toBe(false);
        off();
        await backend.stop();
    });

    // The user, 2026-10-10: "open settings, open a sub-category, swipe left → settings closed".
    it('take a settings category back to the list first, and close the settings only from the list', async () => {
        // The list is the phone's layout (a desktop window has the dialog, below).
        vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('max-width'), media: q, addEventListener() {}, removeEventListener() {} }));
        const { backend, store, overlays } = await opened();
        installShellBack(store);
        const back = (globalThis as unknown as { __anotherBack: () => boolean }).__anotherBack;
        const prefs = async () => {
            await drawn(overlays);
            const el = overlays.shadowRoot!.querySelector('aim-preferences') as HTMLElement & { updateComplete: Promise<unknown> };
            await el.updateComplete;
            return el;
        };
        const heading = (el: HTMLElement) => el.shadowRoot!.querySelector('aim-sheet')!.getAttribute('heading');
        const into = async (el: HTMLElement & { updateComplete: Promise<unknown> }, id: string) => {
            el.shadowRoot!.querySelector<HTMLButtonElement>(`.category[data-section="${id}"]`)!.click();
            await el.updateComplete;
            expect(heading(el)).not.toBe('Preferences');
        };
        const kinds = () => store.ui.state.sheets.map((s) => s.kind);

        // The back gesture: the category's page, then the list, then nothing.
        store.ui.open('preferences');
        let el = await prefs();
        await into(el, 'privacy');
        expect(back()).toBe(true);
        await el.updateComplete;
        expect(kinds()).toEqual(['preferences']);
        expect(heading(el)).toBe('Preferences');
        expect(back()).toBe(true);
        expect(kinds()).toEqual([]);
        expect(back()).toBe(false);

        // Esc in the sheet does the same, one level a press.
        store.ui.open('preferences');
        el = await prefs();
        await into(el, 'behaviour');
        el.shadowRoot!.querySelector('aim-sheet')!.dispatchEvent(escape());
        await el.updateComplete;
        expect(kinds()).toEqual(['preferences']);
        expect(heading(el)).toBe('Preferences');
        el.shadowRoot!.querySelector('aim-sheet')!.dispatchEvent(escape());
        await drawn(overlays);
        expect(kinds()).toEqual([]);

        // And Esc with the focus fallen to the body, also on a page the sheet opened on.
        store.ui.open('preferences', { section: 'expert' });
        el = await prefs();
        expect(heading(el)).toBe('Expert settings');
        document.body.dispatchEvent(escape());
        await el.updateComplete;
        expect(kinds()).toEqual(['preferences']);
        expect(heading(el)).toBe('Preferences');
        document.body.dispatchEvent(escape());
        expect(kinds()).toEqual([]);

        // A sheet over a category's page goes first; the ✕ closes from any page.
        store.ui.open('preferences');
        el = await prefs();
        await into(el, 'privacy');
        store.ui.open('server-info', { acc: ACCOUNT });
        await drawn(overlays);
        expect(back()).toBe(true);
        expect(kinds()).toEqual(['preferences']);
        await el.updateComplete;
        expect(heading(el)).not.toBe('Preferences');
        el.shadowRoot!.querySelector('aim-sheet')!.shadowRoot!.querySelector<HTMLButtonElement>('header .x')!.click();
        expect(kinds()).toEqual([]);
        vi.unstubAllGlobals();
        await backend.stop();
    });

    it('close the settings dialog of a desktop window at once, from any category: it has no list behind it', async () => {
        const { backend, store, overlays } = await opened();
        installShellBack(store);
        const back = (globalThis as unknown as { __anotherBack: () => boolean }).__anotherBack;
        const prefs = async () => {
            await drawn(overlays);
            const el = overlays.shadowRoot!.querySelector('aim-preferences') as HTMLElement & { updateComplete: Promise<unknown> };
            await el.updateComplete;
            return el;
        };
        const kinds = () => store.ui.state.sheets.map((s) => s.kind);
        store.ui.open('preferences');
        let el = await prefs();
        el.shadowRoot!.querySelector<HTMLButtonElement>('.nav-item[data-section="privacy"]')!.click();
        await el.updateComplete;
        expect(back()).toBe(true);
        expect(kinds()).toEqual([]);
        store.ui.open('preferences', { section: 'about' });
        el = await prefs();
        el.shadowRoot!.querySelector('aim-sheet')!.dispatchEvent(escape());
        await drawn(overlays);
        expect(kinds()).toEqual([]);
        // The ✕ floats in the corner of the bare card.
        store.ui.open('preferences');
        el = await prefs();
        el.shadowRoot!.querySelector('aim-sheet')!.shadowRoot!.querySelector<HTMLButtonElement>('header .x')!.click();
        expect(kinds()).toEqual([]);
        await backend.stop();
    });

    it('closes the media viewer over the media browser, then the browser, also from a playing video', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('media-browser', { acc: ACCOUNT, jid: 'pavel@another.im', name: 'Pavel' });
        await drawn(overlays);
        const clip: ViewerItem = {
            key: 'v1',
            url: 'https://x/b.mp4',
            mime: 'video/mp4',
            name: 'b.mp4',
            kind: 'video',
            author: 'Pavel',
            ts: 2_000_000,
            poster: '',
            duration: 0,
            size: 0,
        };
        openMediaViewer(store, [clip], 0);
        await drawn(overlays);
        expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['media-browser', 'media-viewer']);

        // The player's controls have the focus: the key is the viewer's all the same.
        const viewer = overlays.shadowRoot!.querySelector('aim-media-viewer')!;
        const video = document.createElement('video');
        viewer.shadowRoot!.querySelector('.stage')!.appendChild(video);
        const key = escape();
        video.dispatchEvent(key);
        expect(key.defaultPrevented).toBe(true);
        await drawn(overlays);
        expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['media-browser']);

        // A second Esc closes the browser, from its own sheet...
        const browserSheet = deep<AimSheet>(overlays.shadowRoot!.querySelector('aim-media-browser')!.shadowRoot!, 'aim-sheet')!;
        browserSheet.dispatchEvent(escape());
        await drawn(overlays);
        expect(store.ui.state.sheets).toEqual([]);

        // ...and from the body, where a click on the stage leaves the focus.
        store.ui.open('media-browser', { acc: ACCOUNT, jid: 'pavel@another.im', name: 'Pavel' });
        openMediaViewer(store, [clip], 0);
        await drawn(overlays);
        document.body.dispatchEvent(escape());
        expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['media-browser']);
        document.body.dispatchEvent(escape());
        expect(store.ui.state.sheets).toEqual([]);
        await backend.stop();
    });
});

describe('the menus', () => {
    it('draw a glyph or a picture beside every item of the account menus, each account with its status dot', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false, accounts: [ACCOUNT, 'work@example.org'] }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        accountsState(store);
        await wait(30);
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = store;
        const el = document.createElement('aim-chat-list') as AimChatList;
        el.store = store;
        el.acc = ACCOUNT;
        document.body.replaceChildren(el, overlays);
        await el.updateComplete;
        // The aux account menu, a right-click on the row: the accounts, then the app's items.
        el.shadowRoot!.querySelector<HTMLButtonElement>('.me')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true }));
        const items = store.ui.state.menu!.items;
        // Both accounts, Telegram's way: a picture in the glyph's place, the
        // one in front ticked.
        expect(items.filter((i) => i.avatar).map((i) => [i.avatar!.jid, i.checked])).toEqual([
            [ACCOUNT, true],
            ['work@example.org', false],
        ]);
        for (const i of items) expect(i.icon ?? i.avatar, i.label).toBeTruthy();

        await overlays.updateComplete;
        const rows = [...overlays.shadowRoot!.querySelectorAll('.menu button.item')];
        expect(rows).toHaveLength(items.length);
        for (const row of rows) expect(row.querySelector('.icon-slot svg[data-icon], .icon-slot aim-avatar'), row.textContent!).not.toBeNull();
        // Each account: its picture with a dot and its status under its name.
        const accountRows = rows.filter((r) => r.querySelector('.icon-slot aim-avatar'));
        expect(accountRows).toHaveLength(2);
        for (const r of accountRows) {
            expect(r.querySelector('.icon-slot .dot')).not.toBeNull();
            expect(r.querySelector('.label .line2')!.textContent!.trim().length).toBeGreaterThan(0);
        }
        // The account menu proper, a click: every item a glyph, no pictures
        // (the accounts are under Change account since 2026-11-01).
        store.ui.closeMenu();
        el.shadowRoot!.querySelector<HTMLButtonElement>('.me')!.click();
        await overlays.updateComplete;
        const main = [...overlays.shadowRoot!.querySelectorAll('.menu button.item')];
        expect(main.length).toBeGreaterThan(1);
        for (const row of main) expect(row.querySelector('.icon-slot svg[data-icon]'), row.textContent!).not.toBeNull();
        expect(main.filter((r) => r.querySelector('aim-avatar'))).toHaveLength(0);
        // Change account: both accounts with their picture and dot, then Add an account….
        store.ui.state.menu!.items.find((i) => i.label === 'Change account')!.run();
        await overlays.updateComplete;
        const change = [...overlays.shadowRoot!.querySelectorAll('.menu button.item')];
        expect(change.filter((r) => r.querySelector('.icon-slot aim-avatar .dot, .icon-slot .dot'))).toHaveLength(2);
        expect(change.at(-1)!.querySelector('.icon-slot svg[data-icon]')).not.toBeNull();
        await backend.stop();
    });

    it("give every item of a contact's and a room's row and header menus a glyph", async () => {
        const { backend, store } = await opened();
        const contact = { jid: 'pavel@another.im', name: 'Pavel', groupchat: false, source: 'roster', callable: true } as unknown as ChatEntry;
        const room = { jid: 'pond@conference.another.im', name: 'Pond', groupchat: true, source: 'bookmark', autojoin: true } as unknown as ChatEntry;
        for (const chat of [contact, room]) {
            for (const menu of ['chat-row', 'chat-header'] as const) {
                const items = menuItems(menu, { acc: ACCOUNT, chat }, store);
                expect(items.length).toBeGreaterThan(0);
                for (const i of items) expect(i.icon, `${menu} ${chat.jid}: ${i.label}`).toBeTruthy();
            }
        }
        const removes = menuItems('chat-row', { acc: ACCOUNT, chat: contact }, store).filter((i) => i.danger);
        expect(removes.map((i) => i.label)).toContain('Remove…');
        expect(removes.find((i) => i.label === 'Remove…')!.icon).toBe('trash');
        await backend.stop();
    });
});
