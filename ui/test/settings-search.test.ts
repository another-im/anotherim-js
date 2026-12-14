// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { ENTER_MODE, SAVED_MESSAGES, preferences } from '../src/state/preferences.js';
import '../src/views/overlays.js';
import { deliveryOf } from '../src/state/delivery.js';
import { setLanguage } from '../src/i18n/index.js';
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

/** The glass beside the title puts the field out (the user, 2026-11-30: no field by default). */
async function openSearch(el: Prefs): Promise<HTMLInputElement> {
    let field = el.shadowRoot!.querySelector<HTMLInputElement>('input.search');
    if (!field) {
        el.shadowRoot!.querySelector<HTMLButtonElement>('.search-toggle')!.click();
        await el.updateComplete;
        field = el.shadowRoot!.querySelector<HTMLInputElement>('input.search')!;
    }
    return field;
}

async function search(el: Prefs, text: string) {
    const field = await openSearch(el);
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
        expect(shown(root).rows).toContain('Sending a message');
        expect(shown(root).pages).toEqual(['Appearance and chats']);
        // A choice's own label finds its row; case and extra spaces do not matter.
        await search(el, '  NIGHT   ');
        expect(shown(root).pages).toContain('Appearance and chats');
        expect(shown(root).rows).toEqual(['Theme']);
        // A subtitle's words find its row too.
        await search(el, '  ENTER   sends shift ');
        expect(shown(root).rows).toContain('Sending a message');
        // Every word has to be somewhere about the row: its page's title counts.
        await search(el, 'calls camera');
        expect(shown(root).pages).toEqual(['Notifications and calls']);
        expect(root.querySelector('.no-results')!.hasAttribute('hidden')).toBe(true);
        await backend.stop();
    });

    it('finds "Show self contact as Saved messages" on Appearance and chats, and the switch found works (the user, 2026-11-23)', async () => {
        const { backend, store, root, el } = await prefsOf(true);
        for (const words of ['saved messages', 'self contact']) {
            await search(el, words);
            expect(shown(root).rows).toContain('Show self contact as Saved messages');
            expect(shown(root).pages).toEqual(['Appearance and chats']);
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
        // The double Enter is one of the two choices of "Sending a message" since 2026-11-29.
        await search(el, 'double enter');
        expect(shown(root).rows).toEqual(['Sending a message']);
        root.querySelector<HTMLButtonElement>('.results [data-group="enter-mode"] [data-value="1"]')!.click();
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
            // Not in Settings any more; Show stickers as pictures (how a
            // sticker is drawn) on Appearance and chats, Sticker
            // auto-download on Data and storage's Media card (2026-11-29).
            expect(root.querySelector('.sticker-packs')).toBeNull();
            await search(el, 'sticker auto');
            expect(shown(root).pages).toEqual(['Data and storage']);
            expect(shown(root).rows).toEqual(['Sticker auto-download']);
            await search(el, 'stickers');
            expect(shown(root).pages).toEqual(['Appearance and chats', 'Account settings']);
            expect(shown(root).rows).toEqual(['Show stickers as pictures', 'Stickers']);
            root.querySelector<HTMLButtonElement>('.account-results .sticker-packs')!.click();
            expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['preferences', 'sticker-packs']);
            expect(store.ui.state.sheets.at(-1)!.props).toMatchObject({ acc: store.state.activeAccount, tab: 'all' });
            // Back returns to the search.
            expect(store.ui.back()).toBe(true);
            expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['preferences']);
            await el.updateComplete;
            expect(root.querySelector<HTMLInputElement>('input.search')!.value).toBe('stickers');
            // A search for something else leaves the group out.
            await search(el, 'enter');
            expect(shown(root).pages).toEqual(['Appearance and chats']);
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

    it("finds what is an account's own, and opens it as that account's page under Accounts, in this sheet, at its card; the way back leads to Accounts", async () => {
        // Where the page is scrolled to: the card asked for.
        const scrolled: Element[] = [];
        const proto = HTMLElement.prototype as unknown as { scrollIntoView?: () => void };
        const before = Object.getOwnPropertyDescriptor(proto, 'scrollIntoView');
        Object.defineProperty(proto, 'scrollIntoView', {
            configurable: true,
            writable: true,
            value(this: Element) {
                scrolled.push(this);
            },
        });
        try {
            for (const narrow of [true, false]) {
                const { backend, store, root, el } = await prefsOf(narrow);
                const acc = store.state.activeAccount;
                for (const [words, row, card, at] of [
                    ['password', 'Account', 'account', '.card.account'],
                    ['push', 'Push', 'push', 'aim-account-push'],
                    ['blocked', 'Blocked contacts', 'blocked', '.card.blocked'],
                    ['link a device', 'Link a device', 'link-device', '.card.link-device'],
                    ['disable account', 'Disable account', 'danger', '.card.danger'],
                    ['log out', 'Log out…', 'danger', '.card.danger'],
                ] as const) {
                    await search(el, words);
                    expect(shown(root).pages).toContain('Account settings');
                    expect(shown(root).rows).toContain(row);
                    const link = [...root.querySelectorAll<HTMLButtonElement>('.account-results .account-link')].find(
                        (b) => !b.classList.contains('search-miss') && b.querySelector('.title')?.textContent?.trim() === row,
                    )!;
                    expect(link.classList.contains(`account-link--${card}`)).toBe(true);
                    scrolled.length = 0;
                    link.click();
                    await el.updateComplete;
                    await wait(30);
                    await el.updateComplete;
                    // No sheet over this one: the account's page is the settings' own, and the search is over.
                    expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['preferences']);
                    expect(root.querySelector('.results')).toBeNull();
                    const fields = root.querySelector('aim-account-fields') as (HTMLElement & { acc: string }) | null;
                    expect(fields?.acc).toBe(acc);
                    expect(root.querySelector<HTMLElement & { acc: string }>('aim-account-head')!.acc).toBe(acc);
                    expect(scrolled.some((e) => e.matches(at)), `${row}: scrolled to ${at}`).toBe(true);
                    if (narrow) {
                        // On a phone the sheet's own Back is the way: to Accounts, then to the list with its search.
                        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).not.toBe('Accounts');
                        root.querySelector<HTMLButtonElement>('button.back')!.click();
                        await el.updateComplete;
                        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Accounts');
                        expect(root.querySelector(`.account-row[data-acc="${acc}"]`)).not.toBeNull();
                        expect(root.querySelector('aim-account-fields')).toBeNull();
                        root.querySelector<HTMLButtonElement>('button.back')!.click();
                        await el.updateComplete;
                        expect(root.querySelector('.categories')).not.toBeNull();
                    } else {
                        // In the dialog, the page above by name, over the title.
                        expect(root.querySelector('.nav-item[aria-current]')!.getAttribute('data-section')).toBe('accounts');
                        const crumb = root.querySelector<HTMLButtonElement>('.pane button.crumb')!;
                        expect(crumb.textContent!.trim()).toBe('Accounts');
                        crumb.click();
                        await el.updateComplete;
                        expect(root.querySelector('.pane button.crumb')).toBeNull();
                        expect(root.querySelector('.pane .page-title')!.textContent).toBe('Accounts');
                        expect(root.querySelector(`.pane .account-row[data-acc="${acc}"]`)).not.toBeNull();
                        expect(root.querySelector('aim-account-fields')).toBeNull();
                    }
                }
                // Service discovery and the XML console are no longer the group's: Advanced settings' Tools.
                for (const tool of ['service discovery', 'xml console']) {
                    await search(el, tool);
                    expect(shown(root).pages, tool).toEqual(['Advanced settings']);
                }
                await backend.stop();
                document.body.replaceChildren();
                vi.unstubAllGlobals();
            }
        } finally {
            if (before) Object.defineProperty(proto, 'scrollIntoView', before);
            else delete proto.scrollIntoView;
        }
    });

    it("finds what moved under its new place: database encryption on Privacy and security, the history of edits on Appearance and chats, the server's on Privacy and security, the backup and the auto-downloads on Data and storage, the log on Advanced settings, Combine notifications on Notifications and calls", async () => {
        for (const narrow of [true, false]) {
            const { backend, root, el } = await prefsOf(narrow);
            // The redesign of 2026-11-29: the Encryption card on Privacy and
            // security (Data and storage's from 2026-11-09), the backup
            // staying; the log on Advanced settings (2026-11-04).
            await search(el, 'database encryption');
            expect(shown(root).pages).toEqual(['Privacy and security']);
            expect(shown(root).rows).toContain('Database encryption');
            // "Attachments encryption" until 2026-11-29.
            await search(el, 'encrypt received');
            expect(shown(root).rows).toEqual(['Encrypt received files on disk']);
            expect(shown(root).pages).toEqual(['Privacy and security']);
            // Advanced settings' secret chats speak of encryption too; Data and storage no more.
            await search(el, 'encryption');
            expect(shown(root).pages).toContain('Privacy and security');
            expect(shown(root).pages).not.toContain('Data and storage');
            // "History of edits and deletions" once: in the Advanced fold of Appearance and chats, drawn open for the search.
            await search(el, 'history of edits');
            expect(shown(root).pages).toEqual(['Appearance and chats']);
            expect(shown(root).rows).toEqual(['History of edits and deletions']);
            // The server's: Privacy and security's per-account page, whose rows the search draws for every account.
            await search(el, 'retracted');
            expect(shown(root).pages).toEqual(['Privacy and security']);
            expect(shown(root).rows).toEqual(['Let the server delete retracted messages']);
            await search(el, 'backup');
            expect(shown(root).rows).toEqual(['Create a backup…']);
            expect(shown(root).pages).toEqual(['Data and storage']);
            await search(el, 'log level');
            expect(shown(root).pages).toEqual(['Advanced settings']);
            expect(shown(root).rows).toEqual(['Log level']);
            for (const gone of ['keep attachments decrypted', 'attachments encryption', 'preserve history', 'diagnostics', 'sent-file']) {
                await search(el, gone);
                expect(shown(root).rows, gone).toEqual([]);
            }
            // In Notifications and calls' Advanced fold, drawn open for the search.
            await search(el, 'combine');
            expect(shown(root).pages).toEqual(['Notifications and calls']);
            expect(shown(root).rows).toContain('Combine notifications');
            await search(el, 'auto-download');
            expect(shown(root).pages).toEqual(['Data and storage']);
            expect(shown(root).rows).toEqual(['Auto-download', 'Sticker auto-download', 'Largest size for auto-download']);
            // No auto-download "from other servers" any more.
            await search(el, 'other servers');
            expect(shown(root).pages).not.toContain('Data and storage');
            await backend.stop();
            document.body.replaceChildren();
            vi.unstubAllGlobals();
        }
    });

    // The three below were lines of the test above until 2026-11-29; kept apart, each with what it rests on.
    it('finds Combine notifications alone, not the row drawn beside it', async () => {
        for (const narrow of [true, false]) {
            const { backend, root, el } = await prefsOf(narrow);
            // The fold's two rows are drawn by <aim-notification-settings kind="advanced">, one child of the
            // card's rows: the search still thins them one by one.
            await search(el, 'combine');
            expect(shown(root).pages).toEqual(['Notifications and calls']);
            expect(shown(root).rows).toEqual(['Combine notifications']);
            await backend.stop();
            document.body.replaceChildren();
            vi.unstubAllGlobals();
        }
    });

    it('finds Advanced settings by the name it had, Expert settings', async () => {
        for (const narrow of [true, false]) {
            const { backend, root, el } = await prefsOf(narrow);
            // Appearance and chats has `keywords` for Behaviour and Chats; this page has Expert settings.
            await search(el, 'expert');
            expect(shown(root).pages).toEqual(['Advanced settings']);
            await backend.stop();
            document.body.replaceChildren();
            vi.unstubAllGlobals();
        }
    });

    it('finds Use multi window interface by workspace, window and dock, in English and Russian (#210)', async () => {
        const cases: Array<['en' | 'ru', string, string[]]> = [
            ['en', 'Use multi window interface', ['workspace', 'workspaces', 'window', 'dock']],
            ['ru', 'Многооконный интерфейс', ['окно', 'док', 'workspace']],
        ];
        try {
            for (const [lang, title, words] of cases) {
                await setLanguage(lang);
                const { backend, root, el } = await prefsOf(false);
                for (const w of words) {
                    await search(el, w);
                    expect(shown(root).rows, `${lang}: ${w}`).toContain(title);
                }
                // The words are the switch's own, not its card's: the row beside it is not found by them.
                await search(el, 'workspace');
                expect(shown(root).rows).toEqual([title]);
                await backend.stop();
                document.body.replaceChildren();
                vi.unstubAllGlobals();
            }
        } finally {
            await setLanguage('en');
        }
    });

    it('finds the accent', async () => {
        for (const narrow of [true, false]) {
            const { backend, root, el } = await prefsOf(narrow);
            // The accent is the account's since 2026-11-28: its page's Appearance card, and nothing of
            // Appearance and chats (no picker row there; the wallpaper's subtitle names no accent since 2026-11-29).
            await search(el, 'accent');
            expect(shown(root).pages).toEqual(['Account settings']);
            expect(shown(root).rows).toEqual(['Appearance']);
            expect(root.querySelector('.account-results .account-link:not(.search-miss)')!.classList.contains('account-link--account-appearance')).toBe(true);
            await backend.stop();
            document.body.replaceChildren();
            vi.unstubAllGlobals();
        }
    });

    it('ignores diacritics, so a plain letter finds an accented one', async () => {
        const { backend, root, el } = await prefsOf(true);
        await search(el, 'Énter');
        expect(shown(root).rows).toContain('Sending a message');
        await backend.stop();
    });

    it('is cleared by Back before Back leaves the list', async () => {
        const { backend, store, root, el } = await prefsOf(true);
        await search(el, 'enter');
        expect(store.ui.back()).toBe(true);
        await el.updateComplete;
        expect(root.querySelector('.results')).toBeNull();
        expect(root.querySelector('.categories')).not.toBeNull();
        // Back cleared the search and put the field away.
        expect(root.querySelector<HTMLInputElement>('input.search')).toBeNull();
        await backend.stop();
    });

    it('on a phone, pulled down at the top of the list, brings the field out, as the chat list does (the user, 2026-11-30)', async () => {
        const { backend, root, el } = await prefsOf(true);
        expect(root.querySelector('input.search')).toBeNull();
        const list = root.querySelector('.settings')!;
        let at = 1000;
        const fire = (type: string, y: number) => {
            const e = new PointerEvent(type, { pointerType: 'touch', pointerId: 4, isPrimary: true, clientX: 150, clientY: y, bubbles: true, composed: true });
            Object.defineProperty(e, 'timeStamp', { value: (at += 30) });
            list.dispatchEvent(e);
        };
        fire('pointerdown', 100);
        for (let i = 1; i <= 8; i++) fire('pointermove', 100 + i * 12);
        fire('pointerup', 196);
        await el.updateComplete;
        expect(root.querySelector('input.search')).not.toBeNull();
        await backend.stop();
    });

    it('takes the dialog\'s pane on a desktop, and a category picked ends it', async () => {
        const { backend, root, el } = await prefsOf(false);
        // No field until the glass beside the title is pressed.
        expect(root.querySelector('.side input.search')).toBeNull();
        expect(root.querySelector('.side .side-head .search-toggle')).not.toBeNull();
        await search(el, 'enter');
        expect(root.querySelector('.side input.search')).not.toBeNull();
        expect(root.querySelector('.pane .page-title')!.textContent).toBe('Search results');
        expect(shown(root).rows).toContain('Sending a message');
        expect(root.querySelector('.nav-item[aria-current]')).toBeNull();
        root.querySelector<HTMLButtonElement>('.nav-item[data-section="notifications"]')!.click();
        await el.updateComplete;
        expect(root.querySelector('.results')).toBeNull();
        expect(root.querySelector('.pane .page-title')!.textContent).toBe('Notifications and calls');
        await backend.stop();
    });

    it('still finds Appearance and chats by the pages merged into it, Behaviour and Chats, and Notifications and calls by either word (the user, 2026-11-22)', async () => {
        for (const narrow of [true, false]) {
            const { backend, root, el } = await prefsOf(narrow);
            // Behaviour, once Chats, is part of Appearance and chats: its every row, the folded ones too.
            await search(el, 'chats');
            expect(shown(root).pages).toContain('Appearance and chats');
            expect(shown(root).rows).toEqual(expect.arrayContaining(['Send while offline', 'Sending a message', 'Use multi window interface']));
            await search(el, 'behaviour');
            expect(shown(root).pages).toEqual(['Appearance and chats']);
            expect(shown(root).rows).toEqual(expect.arrayContaining(['Send while offline', 'Sending a message']));
            await search(el, 'calls microphone');
            expect(shown(root).pages).toEqual(['Notifications and calls']);
            await search(el, 'notifications combine');
            expect(shown(root).pages).toEqual(['Notifications and calls']);
            await backend.stop();
            document.body.replaceChildren();
            vi.unstubAllGlobals();
        }
    });
});

describe('the settings search on Android finds how messages arrive while closed (the user, 2026-12-05)', () => {
    /** Preferences over a store whose delivery is the Android app's: no distributor, `service` the connected service. */
    async function androidPrefs(service: boolean) {
        windowOf(true);
        const o = await opened();
        let status = { exempt: service, service };
        deliveryOf(o.store, {
            platform: 'android',
            pushSupported: () => false,
            android: {
                status: () => status,
                requestExemption: () => undefined,
                setService: (on) => void (status = { ...status, service: on }),
                notificationsAllowed: () => true,
                requestNotifications: async () => true,
            },
            seen: { get: () => true, set: () => undefined },
        });
        await wait(30);
        o.store.ui.open('preferences');
        await o.overlays.updateComplete;
        const el = o.overlays.shadowRoot!.querySelector('aim-preferences') as Prefs;
        await wait(30);
        await el.updateComplete;
        return { ...o, el, root: el.shadowRoot! };
    }
    const found = (root: ShadowRoot) => {
        const s = root.querySelector('.results .card.delivery-section');
        return !!s && !s.closest('.search-miss') && !!s.querySelector('.rows > *:not(.search-miss)');
    };

    afterEach(async () => {
        await setLanguage('en');
    });

    it('by Stay connected, push, background, UnifiedPush and ntfy, with a warning and without', async () => {
        for (const service of [false, true]) {
            const { backend, root, el } = await androidPrefs(service);
            for (const words of ['stay connected', 'push', 'background', 'UnifiedPush', 'ntfy']) {
                await search(el, words);
                expect(found(root), `${words}, service ${service}`).toBe(true);
                expect(shown(root).pages).toContain('Notifications and calls');
            }
            await search(el, 'zzzz no such setting');
            expect(found(root)).toBe(false);
            await backend.stop();
            document.body.replaceChildren();
        }
    });

    it('in Russian, Ukrainian, Estonian and Spanish by their words', async () => {
        const words: Record<'ru' | 'uk' | 'et' | 'es', string[]> = {
            ru: ['оставаться на связи', 'пуш', 'фон', 'UnifiedPush', 'ntfy'],
            uk: ['залишатися на зв', 'пуш', 'фоні', 'UnifiedPush', 'ntfy'],
            et: ['ühendatuks', 'tõuketeavitus', 'taust', 'UnifiedPush', 'ntfy'],
            es: ['seguir conectado', 'push', 'segundo plano', 'UnifiedPush', 'ntfy'],
        };
        for (const [lang, list] of Object.entries(words) as Array<[keyof typeof words, string[]]>) {
            await setLanguage(lang);
            const { backend, root, el } = await androidPrefs(false);
            for (const w of list) {
                await search(el, w);
                expect(found(root), `${lang}: ${w}`).toBe(true);
            }
            await backend.stop();
            document.body.replaceChildren();
        }
    });

    it('opens on the section from the page itself, always there', async () => {
        const { backend, root, el } = await androidPrefs(true);
        (el as unknown as { section: string }).section = 'notifications';
        await el.updateComplete;
        await wait(10);
        const s = root.querySelector('.card.delivery-section');
        expect(s).not.toBeNull();
        expect(s!.querySelector('.background-switch')!.getAttribute('aria-checked')).toBe('true');
        // System is the desktop's: no link there from this page on Android.
        expect(root.querySelector('.see-also [data-to=".stay-connected"]')).toBeNull();
        await backend.stop();
    });
});
