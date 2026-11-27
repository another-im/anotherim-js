// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { ENTER_MODE, SAVED_MESSAGES, preferences } from '../src/state/preferences.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';

/**
 * The search atop Preferences: what it finds, in both layouts, and how it
 * goes away -- Back and Esc first clear it, a category picked ends it.
 */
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

type Prefs = HTMLElement & { updateComplete: Promise<unknown> };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A phone's window (the list) or a desktop's (the dialog). */
function windowOf(narrow: boolean) {
    vi.stubGlobal('matchMedia', (q: string) => ({
        matches: narrow ? q.includes('max-width') : q.includes('min-width'),
        media: q,
        addEventListener() {},
        removeEventListener() {},
    }));
}

async function prefsOf(narrow: boolean) {
    windowOf(narrow);
    const o = await opened();
    await wait(30);
    o.store.ui.open('preferences');
    await o.overlays.updateComplete;
    const el = o.overlays.shadowRoot!.querySelector('aim-preferences') as Prefs;
    await wait(30);
    await el.updateComplete;
    return { ...o, el, root: el.shadowRoot! };
}

async function search(el: Prefs, text: string) {
    const field = el.shadowRoot!.querySelector<HTMLInputElement>('input.search')!;
    field.value = text;
    field.dispatchEvent(new Event('input'));
    await el.updateComplete;
    // The Notifications page's rows come a render later and are thinned then.
    await wait(5);
}

/** The titles of the rows a search left showing, and the pages they are on. */
function shown(root: ShadowRoot) {
    const visible = (e: Element) => !e.closest('.search-miss');
    return {
        pages: [...root.querySelectorAll('.result-group')].filter(visible).map((g) => g.querySelector('.group-title')!.textContent!.trim()),
        rows: [...root.querySelectorAll('.results .card .rows > * .title')].filter(visible).map((t) => t.textContent!.trim()),
    };
}

afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

describe('the settings search', () => {
    it('finds the accounts page by its name, "Accounts" (the user, 2026-11-03: "Accounts & connection -> rename to Accounts")', async () => {
        const { backend, root, el } = await prefsOf(true);
        await search(el, 'accounts');
        expect(shown(root).pages).toContain('Accounts');
        await search(el, 'connection');
        expect(shown(root).pages).not.toContain('Accounts');
        await backend.stop();
    });

    it('finds a row by its title, its subtitle or one of its choices, across every page, on a phone', async () => {
        const { backend, root, el } = await prefsOf(true);
        expect(root.querySelector('.categories')).not.toBeNull();
        await search(el, 'enter');
        expect(root.querySelector('.categories')).toBeNull();
        expect(shown(root).rows).toContain('Send with a double Enter');
        expect(shown(root).pages).toEqual(['Behaviour']);
        // A choice's own label finds its row; case and extra spaces do not matter.
        await search(el, '  NIGHT   ');
        expect(shown(root).pages).toContain('Appearance');
        // A subtitle's words find its row too.
        await search(el, '  ENTER   sends shift ');
        expect(shown(root).rows).toContain('Send with a double Enter');
        // Every word has to be somewhere about the row: its page's title counts.
        await search(el, 'calls camera');
        expect(shown(root).pages).toEqual(['Calls and notifications']);
        expect(root.querySelector('.no-results')!.hasAttribute('hidden')).toBe(true);
        await backend.stop();
    });

    it('finds "Show self contact as Saved messages" on Appearance, and the switch found works (the user, 2026-11-23)', async () => {
        const { backend, store, root, el } = await prefsOf(true);
        for (const words of ['saved messages', 'self contact']) {
            await search(el, words);
            expect(shown(root).rows).toContain('Show self contact as Saved messages');
            expect(shown(root).pages).toEqual(['Appearance']);
        }
        const sw = root.querySelector<HTMLButtonElement>('.switch.saved-messages')!;
        // On by default (the user, 2026-11-23).
        expect(sw.getAttribute('aria-checked')).toBe('true');
        sw.click();
        await wait(20);
        expect(preferences(store).get(SAVED_MESSAGES)).toBe('0');
        await backend.stop();
    });

    it('works the rows it found where they are, and says when nothing matches', async () => {
        const { backend, store, root, el } = await prefsOf(true);
        await search(el, 'double enter');
        root.querySelector<HTMLButtonElement>('.switch.double-enter')!.click();
        await wait(20);
        expect(preferences(store).get(ENTER_MODE)).toBe('1');
        await search(el, 'zzzz no such setting');
        expect(shown(root).rows).toEqual([]);
        expect(root.querySelector('.no-results')!.hasAttribute('hidden')).toBe(false);
        expect(root.querySelector('.no-results')!.textContent).toContain('zzzz no such setting');
        await backend.stop();
    });

    it('still finds the sticker packs, which moved to the account menu, and opens them for the account in front', async () => {
        for (const narrow of [true, false]) {
            const { backend, store, root, el } = await prefsOf(narrow);
            // Not in Settings any more; Show stickers (how a sticker is drawn)
            // on Appearance, Auto-download stickers from mutual contacts on
            // Behaviour (2026-11-22).
            expect(root.querySelector('.sticker-packs')).toBeNull();
            await search(el, 'stickers');
            expect(shown(root).pages).toEqual(['Appearance', 'Behaviour', 'Account settings']);
            expect(shown(root).rows).toEqual(['Show stickers', 'Auto-download stickers from mutual contacts', 'Stickers']);
            root.querySelector<HTMLButtonElement>('.account-results .sticker-packs')!.click();
            expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['preferences', 'sticker-packs']);
            expect(store.ui.state.sheets.at(-1)!.props).toMatchObject({ acc: store.state.activeAccount, tab: 'all' });
            // Back returns to the search.
            expect(store.ui.back()).toBe(true);
            expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['preferences']);
            await el.updateComplete;
            expect(root.querySelector<HTMLInputElement>('input.search')!.value).toBe('stickers');
            // A search for something else leaves the group out.
            await search(el, 'enter key');
            expect(shown(root).pages).not.toContain('Account settings');
            await backend.stop();
            document.body.replaceChildren();
            vi.unstubAllGlobals();
        }
    });

    it('finds Add an account, and opens the sign-in sheet from it', async () => {
        for (const narrow of [true, false]) {
            const { backend, store, root, el } = await prefsOf(narrow);
            await search(el, 'add account');
            expect(shown(root).rows).toEqual(['Add an account…']);
            let asked = 0;
            el.addEventListener('add-account', () => asked++);
            root.querySelector<HTMLButtonElement>('.results .add-account')!.click();
            expect(asked).toBe(1);
            expect(store.ui.state.sheets.map((s) => s.kind)).not.toContain('preferences');
            await backend.stop();
            document.body.replaceChildren();
            vi.unstubAllGlobals();
        }
    });

    it("finds what moved from Settings, Accounts to the account menu, and opens it on the account page of the one in front, at its card", async () => {
        for (const narrow of [true, false]) {
            const { backend, store, root, el } = await prefsOf(narrow);
            for (const [words, row, card] of [
                ['password', 'Account', 'account'],
                ['push', 'Push', 'push'],
                ['blocked', 'Blocked contacts', 'blocked'],
                ['link a device', 'Link a device', 'link-device'],
                ['disable account', 'Disable account', 'danger'],
                ['log out', 'Log out…', 'danger'],
            ] as const) {
                await search(el, words);
                expect(shown(root).pages).toContain('Account settings');
                expect(shown(root).rows).toContain(row);
                const link = [...root.querySelectorAll<HTMLButtonElement>('.account-results .account-link')].find(
                    (b) => !b.classList.contains('search-miss') && b.querySelector('.title')?.textContent?.trim() === row,
                )!;
                link.click();
                expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'account', props: { acc: store.state.activeAccount, card } });
                expect(store.ui.back()).toBe(true);
                expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['preferences']);
            }
            await backend.stop();
            document.body.replaceChildren();
            vi.unstubAllGlobals();
        }
    });

    it('finds what moved under its new place: database encryption on Data and storage, the history on Privacy, the log and the version lines on Expert settings, Combine notifications on Notifications, the auto-downloads, the accent', async () => {
        for (const narrow of [true, false]) {
            const { backend, root, el } = await prefsOf(narrow);
            // The user, 2026-11-09: the encryption on Data and storage, with
            // the backup; the history on Privacy; the log and the version
            // lines on Expert settings (2026-11-04).
            await search(el, 'database encryption');
            expect(shown(root).pages).toEqual(['Data and storage']);
            expect(shown(root).rows).toContain('Database encryption');
            await search(el, 'attachments encryption');
            expect(shown(root).rows).toEqual(['Attachments encryption']);
            expect(shown(root).pages).toEqual(['Data and storage']);
            // Expert settings' secret chats speak of encryption too; Privacy no more.
            await search(el, 'encryption');
            expect(shown(root).pages).toContain('Data and storage');
            expect(shown(root).pages).not.toContain('Privacy');
            await search(el, 'preserve history');
            expect(shown(root).pages).toEqual(['Privacy']);
            expect(shown(root).rows).toEqual(['Preserve complete history']);
            await search(el, 'back up');
            expect(shown(root).rows).toEqual(['Back up…']);
            expect(shown(root).pages).toEqual(['Data and storage']);
            await search(el, 'log level');
            expect(shown(root).pages).toEqual(['Expert settings']);
            await search(el, 'expert');
            expect(shown(root).pages).toEqual(['Expert settings']);
            for (const gone of ['keep attachments decrypted', 'diagnostics', 'sent-file']) {
                await search(el, gone);
                expect(shown(root).rows, gone).toEqual([]);
            }
            await search(el, 'combine');
            expect(shown(root).pages).toEqual(['Calls and notifications']);
            expect(shown(root).rows).toEqual(['Combine notifications']);
            await search(el, 'auto-download');
            expect(shown(root).pages).toEqual(['Behaviour', 'Data and storage']);
            expect(shown(root).rows).toEqual(['Auto-download stickers from mutual contacts', 'Auto-download from mutual contacts']);
            await search(el, 'other servers');
            expect(shown(root).rows).toEqual([]);
            // The accent is the account's since 2026-11-28: its page's Appearance card.
            await search(el, 'accent');
            expect(shown(root).pages).toEqual(['Appearance', 'Account settings']);
            await backend.stop();
            document.body.replaceChildren();
            vi.unstubAllGlobals();
        }
    });

    it('ignores diacritics, so a plain letter finds an accented one', async () => {
        const { backend, root, el } = await prefsOf(true);
        await search(el, 'Énter');
        expect(shown(root).rows).toContain('Send with a double Enter');
        await backend.stop();
    });

    it('is cleared by Back before Back leaves the list', async () => {
        const { backend, store, root, el } = await prefsOf(true);
        await search(el, 'enter');
        expect(store.ui.back()).toBe(true);
        await el.updateComplete;
        expect(root.querySelector('.results')).toBeNull();
        expect(root.querySelector('.categories')).not.toBeNull();
        expect(root.querySelector<HTMLInputElement>('input.search')!.value).toBe('');
        await backend.stop();
    });

    it('takes the dialog\'s pane on a desktop, and a category picked ends it', async () => {
        const { backend, root, el } = await prefsOf(false);
        expect(root.querySelector('.side input.search')).not.toBeNull();
        await search(el, 'enter');
        expect(root.querySelector('.pane .page-title')!.textContent).toBe('Search results');
        expect(shown(root).rows).toContain('Send with a double Enter');
        expect(root.querySelector('.nav-item[aria-current]')).toBeNull();
        root.querySelector<HTMLButtonElement>('.nav-item[data-section="notifications"]')!.click();
        await el.updateComplete;
        expect(root.querySelector('.results')).toBeNull();
        expect(root.querySelector('.pane .page-title')!.textContent).toBe('Calls and notifications');
        await backend.stop();
    });

    it('still finds Behaviour as Chats, and Calls and notifications by either word (the user, 2026-11-22)', async () => {
        for (const narrow of [true, false]) {
            const { backend, root, el } = await prefsOf(narrow);
            // Behaviour was Chats: its every row, beside Appearance's Chats card.
            await search(el, 'chats');
            expect(shown(root).pages).toContain('Behaviour');
            expect(shown(root).rows).toEqual(expect.arrayContaining(['Send while offline', 'Send with a double Enter', 'Show avatars in chats']));
            await search(el, 'behaviour');
            expect(shown(root).pages).toEqual(['Behaviour']);
            await search(el, 'calls microphone');
            expect(shown(root).pages).toEqual(['Calls and notifications']);
            await search(el, 'notifications combine');
            expect(shown(root).pages).toEqual(['Calls and notifications']);
            await backend.stop();
            document.body.replaceChildren();
            vi.unstubAllGlobals();
        }
    });
});
