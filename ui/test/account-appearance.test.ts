// @vitest-environment happy-dom
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCENT_KEY, ACCENT_PRESETS, accentColour, accentPick, chooseAccent, setAccentOverride } from '../src/state/accent.js';
import { MOVED, accountAppearance, backgroundOf } from '../src/state/account-appearance.js';
import { DEFAULT_ACCOUNT_COLOR, accountColor, chosenAccountColor } from '../src/state/account-color.js';
import { chatStyles } from '../src/state/chat-style.js';
import { Store } from '../src/state/store.js';
import { accountSubItems } from '../src/views/account-menu.js';
import '../src/views/features.js';
import '../src/views/account-page.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { waitUntil } from './timing.js';

/*
 * An account's appearance (the user, 2026-11-28): its accent (blue unless
 * chosen) tints the UI while the account is in focus; its background and
 * accent live on its default chat style; "Publish appearance", off by
 * default, makes the only public copy; once per installation the old
 * device accent and profile styles move onto the accounts.
 */

const BOB = 'bob@work.example';
const PINK = ACCENT_PRESETS.pink;
const TEAL = ACCENT_PRESETS.teal;
type Lit = HTMLElement & { updateComplete: Promise<unknown> };

afterEach(() => {
    document.body.replaceChildren();
    setAccentOverride(null);
    chooseAccent('theme');
    vi.restoreAllMocks();
});

/** A store on the mock, its requests kept; `before` runs on the backend before the store begins. */
async function onMock(before?: (backend: Backend) => Promise<void>) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    await before?.(backend);
    const store = new Store(backend);
    store.api.chatStyle = true;
    const sent: Array<[string, string, Args]> = [];
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation(((m: string, n: string, a?: Args) => {
        sent.push([m, n, a ?? {}]);
        return request(m, n, a);
    }) as typeof backend.request);
    await store.begin();
    const acc = store.state.activeAccount;
    await waitUntil(() => store.state.connState[acc] === 'connected');
    const frames = (m: string, n: string) => sent.filter((f) => f[0] === m && f[1] === n).map((f) => f[2]);
    const ap = accountAppearance(store);
    ap.setEncoders({ wallpaper: async () => 'data:image/jpeg;base64,/9j/4AAQ', profile: async () => ({ data: 'QUJD', type: 'image/jpeg', width: 2, height: 2 }) });
    return { backend, store, acc, ap, sent, frames };
}

describe('a background', () => {
    it('is the default entry\'s wallpaper, pattern when it says none', () => {
        expect(backgroundOf(undefined)).toBe('pattern');
        expect(backgroundOf({ color: PINK })).toBe('pattern');
        expect(backgroundOf({ wallpaper: 'none' })).toBe('none');
        expect(backgroundOf({ wallpaper: 'odd' })).toBe('pattern');
    });
});

describe("an account's accent tints the UI while it is in focus", () => {
    it('the open chat\'s account, else the one in front or the list\'s one account; a workspace\'s own accent wins; blue writes nothing', async () => {
        const { backend, store, acc, ap } = await onMock();
        // Blue (none chosen): the theme's own, nothing written.
        expect(accountColor(store, acc)).toBe(DEFAULT_ACCOUNT_COLOR);
        expect(accentColour()).toBeNull();
        expect(document.documentElement.style.getPropertyValue('--accent')).toBe('');
        expect(await ap.setAccent(acc, PINK)).toBe('');
        expect(accentColour()).toBe(PINK);
        expect(document.documentElement.style.getPropertyValue('--accent')).toMatch(/^#[0-9a-f]{6}$/);
        // Never the device's pick.
        expect(accentPick()).toBe('theme');
        expect(localStorage.getItem(ACCENT_KEY)).toBeNull();

        await store.api.accountAdd({ acc: BOB, password: 'pw' });
        await store.api.accountEnable(BOB);
        await waitUntil(() => store.state.accounts.includes(BOB));
        await waitUntil(() => store.state.connState[BOB] === 'connected');
        expect(await ap.setAccent(BOB, TEAL)).toBe('');
        expect(accentColour()).toBe(PINK);
        // A chat of bob's open: bob's accent.
        void store.openChat('lee@work.example', BOB);
        await waitUntil(() => store.state.openChat === 'lee@work.example');
        expect(ap.focus()).toBe(BOB);
        expect(accentColour()).toBe(TEAL);
        // A workspace with an accent of its own wins while it is in front.
        setAccentOverride(ACCENT_PRESETS.green);
        expect(accentColour()).toBe(ACCENT_PRESETS.green);
        setAccentOverride(null);
        expect(accentColour()).toBe(TEAL);
        // Back to the list with ann's chats alone shown: ann's.
        store.closeChat();
        ap.setListAccount(acc);
        await waitUntil(() => accentColour() === PINK);
        // A list of both: the one in front (bob, since his chat was opened).
        ap.setListAccount('');
        expect(ap.focus()).toBe(BOB);
        expect(accentColour()).toBe(TEAL);
        store.selectAccount(acc);
        await waitUntil(() => accentColour() === PINK);
        // Blue again: nothing written.
        await ap.setAccent(acc, '');
        expect(chosenAccountColor(store, acc)).toBe('');
        expect(accentColour()).toBeNull();
        await backend.stop();
    });
});

describe('Publish appearance', () => {
    it('is off by default; on publishes accent and background publicly, changes here republish, off withdraws', async () => {
        const { backend, acc, ap, frames } = await onMock();
        expect(ap.published(acc)).toBe(false);
        expect(ap.background(acc)).toBe('pattern');
        // Off: changes go to the sealed default only.
        await ap.setAccent(acc, PINK);
        await ap.setBackground(acc, 'plain');
        expect(frames('chats', 'set_style').map((a) => ({ ...a }))).toEqual([
            { acc, color: PINK },
            { acc, wallpaper: 'plain' },
        ]);
        expect(frames('profilestyle', 'publish')).toEqual([]);
        // On: the flag, then the public copy.
        expect(await ap.setPublished(acc, true)).toBe('');
        expect(frames('chats', 'set_style').at(-1)).toEqual({ acc, publish: true });
        expect(ap.published(acc)).toBe(true);
        expect(frames('profilestyle', 'publish')).toEqual([{ acc, access: 'public', accent: PINK, background: 'plain', wallpaper: '' }]);
        // An accent change: the accent again, the picture left as it is.
        await ap.setAccent(acc, TEAL);
        expect(frames('profilestyle', 'publish').at(-1)).toEqual({ acc, access: 'public', accent: TEAL, background: 'plain' });
        // A picture: kept sealed by path, published as the 128 KiB JPEG.
        expect(await ap.setBackground(acc, 'image', new Blob(['x'], { type: 'image/png' }))).toBe('');
        const set = frames('chats', 'set_style').at(-1)!;
        expect(set.wallpaper).toBe('image');
        expect(String(set.image)).not.toBe('');
        expect(ap.background(acc)).toBe('image');
        expect(frames('profilestyle', 'publish').at(-1)).toEqual({ acc, access: 'public', accent: TEAL, background: 'image', wallpaper: 'QUJD', type: 'image/jpeg', width: 2, height: 2 });
        // Off: the flag dropped, the public copy withdrawn.
        expect(await ap.setPublished(acc, false)).toBe('');
        expect(frames('chats', 'set_style').at(-1)).toEqual({ acc, publish: false });
        expect(frames('profilestyle', 'withdraw')).toEqual([{ acc }]);
        const published = frames('profilestyle', 'publish').length;
        await ap.setAccent(acc, PINK);
        expect(frames('profilestyle', 'publish').length).toBe(published);
        await backend.stop();
    });

    it("another device's flip arrives as the flag and publishes nothing here", async () => {
        const { backend, store, acc, ap, frames } = await onMock();
        await backend.request('mock', 'chatStyleRemote', { wallpaper: 'plain', color: PINK, publish: 1 });
        await waitUntil(() => ap.published(acc));
        expect(chosenAccountColor(store, acc)).toBe(PINK);
        expect(frames('profilestyle', 'publish')).toEqual([]);
        expect(frames('profilestyle', 'withdraw')).toEqual([]);
        await backend.stop();
    });

    it("is a switch on the account's page, off, beside the accent and the background; toggling it publishes and withdraws", async () => {
        const { backend, store, acc, frames } = await onMock();
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = store;
        document.body.replaceChildren(overlays);
        store.ui.open('account', { acc, card: 'account-appearance' });
        await overlays.updateComplete;
        const page = overlays.shadowRoot!.querySelector('aim-account-page') as Lit;
        await page.updateComplete;
        const card = page.shadowRoot!.querySelector('aim-account-color') as Lit;
        await card.updateComplete;
        const root = card.shadowRoot!;
        expect(root.querySelector('.card.account-name .account-label input')).not.toBeNull();
        const look = root.querySelector('.card.account-appearance')!;
        expect(look.querySelector('h3')!.textContent!.trim()).toBe('Appearance');
        expect([...look.querySelectorAll('[data-group="account-background"] [data-value]')].map((b) => b.getAttribute('data-value'))).toEqual(['pattern', 'plain', 'image', 'none']);
        const sw = () => look.querySelector<HTMLButtonElement>('button.switch.publish-appearance')!;
        expect(sw().getAttribute('aria-checked')).toBe('false');
        expect(sw().closest('.row')!.textContent).toContain('Contacts see your accent and background.');
        sw().click();
        await waitUntil(() => frames('profilestyle', 'publish').length === 1 && !accountAppearance(store).busy);
        await card.updateComplete;
        expect(sw().getAttribute('aria-checked')).toBe('true');
        sw().click();
        await waitUntil(() => frames('profilestyle', 'withdraw').length === 1 && !accountAppearance(store).busy);
        await card.updateComplete;
        expect(sw().getAttribute('aria-checked')).toBe('false');
        store.ui.closeAll();
        await backend.stop();
    });

    it("is reached from the account menu's Account › Appearance", async () => {
        const { backend, store, acc } = await onMock();
        const open = vi.spyOn(store.ui, 'open');
        const item = accountSubItems(store, acc).find((i) => i.label === 'Appearance')!;
        expect(item).toBeTruthy();
        item.run?.();
        expect(open).toHaveBeenCalledWith('account', { acc, card: 'account-appearance' });
        await backend.stop();
    });

    it('is published from one place only: nothing else in the app calls profilestyle publish', () => {
        const src = join(__dirname, '..', 'src');
        const hits: string[] = [];
        const walk = (dir: string) => {
            for (const name of readdirSync(dir)) {
                const p = join(dir, name);
                if (statSync(p).isDirectory()) {
                    // The generated wire and the mock's handlers are the call's two ends, not callers.
                    if (!['generated', 'mock', 'vendor'].includes(name)) walk(p);
                } else if (p.endsWith('.ts') && /profilestyle\s*\.\s*publish\s*\(|['"]profilestyle['"]\s*,\s*['"]publish['"]/.test(readFileSync(p, 'utf8'))) hits.push(relative(src, p));
            }
        };
        walk(src);
        expect(hits).toEqual(['state/account-appearance.ts']);
    });
});

describe('the move, once per installation', () => {
    it('(a) the old device accent becomes the colour of every account without one, and is forgotten', async () => {
        chooseAccent('pink');
        expect(localStorage.getItem(ACCENT_KEY)).toBe('pink');
        const { backend, store, acc, ap, frames } = await onMock();
        await ap.migrate();
        expect(chosenAccountColor(store, acc)).toBe(PINK);
        expect(accentPick()).toBe('theme');
        expect(localStorage.getItem(ACCENT_KEY)).toBeNull();
        expect(store.settings.get(MOVED)).toBe('1');
        // Nothing published that was not public before.
        expect(frames('profilestyle', 'publish')).toEqual([]);
        expect(frames('profilestyle', 'withdraw')).toEqual([]);
        // Once: a second run sends nothing.
        const n = frames('chats', 'set_style').length;
        await ap.migrate();
        expect(frames('chats', 'set_style').length).toBe(n);
        await backend.stop();
    });

    it("(b) a default entry's old accent becomes its colour, and an account with a colour keeps it", async () => {
        chooseAccent('pink');
        const { backend, store, acc, ap } = await onMock(async (b) => {
            await b.request('chats', 'set_style', { acc: 'ann@another.im', accent: TEAL, wallpaper: 'plain' });
        });
        await ap.migrate();
        expect(chosenAccountColor(store, acc)).toBe(TEAL);
        // The old accent is gone, the background stays.
        expect(chatStyles(store).own(acc, null)?.accent).toBeUndefined();
        expect(ap.background(acc)).toBe('plain');
        await backend.stop();
    });

    it('(c) a public profile style turns the switch on and publishes nothing new; a private one is withdrawn, its accent kept', async () => {
        const pub = await onMock(async (b) => {
            await b.request('profilestyle', 'publish', { acc: 'ann@another.im', access: 'public', accent: '#f6d58e' });
        });
        await pub.ap.migrate();
        expect(pub.ap.published(pub.acc)).toBe(true);
        expect(chosenAccountColor(pub.store, pub.acc)).toBe('#f6d58e');
        expect(pub.frames('profilestyle', 'publish')).toEqual([]);
        expect(pub.frames('profilestyle', 'withdraw')).toEqual([]);
        await pub.backend.stop();

        const priv = await onMock(async (b) => {
            await b.request('profilestyle', 'publish', { acc: 'ann@another.im', access: 'private', accent: '#c5aef5' });
        });
        await priv.ap.migrate();
        expect(priv.ap.published(priv.acc)).toBe(false);
        expect(chosenAccountColor(priv.store, priv.acc)).toBe('#c5aef5');
        expect(priv.frames('profilestyle', 'withdraw')).toEqual([{ acc: priv.acc }]);
        expect(priv.frames('profilestyle', 'publish')).toEqual([]);
        await priv.backend.stop();
    });
});
