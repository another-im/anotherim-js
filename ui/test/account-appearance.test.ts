// @vitest-environment happy-dom
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCENT_KEY, ACCENT_PRESETS, accentColour, accentPick, chooseAccent, setAccentOverride } from '../src/state/accent.js';
import { MOVED, OWED, UNFOLDED, accountAppearance, backgroundOf } from '../src/state/account-appearance.js';
import { tags } from '../src/state/tags.js';
import { STYLE_FOLDED } from '../src/state/workspace-appearance.js';
import { workspaces } from '../src/state/workspaces.js';
import { ACCOUNT_SLOTS, DEFAULT_ACCOUNT_COLOR, DEFAULT_ORDER, accountColor, accountDefaults, assignSlots, chosenAccountColor, defaultAccountColor } from '../src/state/account-color.js';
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
    /** `module.method` refused while named here, or held until its gate opens. */
    const fail = new Set<string>();
    const gates = new Map<string, Promise<void>>();
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation((async (m: string, n: string, a?: Args) => {
        sent.push([m, n, a ?? {}]);
        await gates.get(`${m}.${n}`);
        if (fail.has(`${m}.${n}`)) throw new Error('remote-server-timeout');
        return request(m, n, a);
    }) as typeof backend.request);
    await store.begin();
    const acc = store.state.activeAccount;
    await waitUntil(() => store.state.connState[acc] === 'connected');
    const frames = (m: string, n: string) => sent.filter((f) => f[0] === m && f[1] === n).map((f) => f[2]);
    const ap = accountAppearance(store);
    ap.setEncoders({ wallpaper: async () => 'data:image/jpeg;base64,/9j/4AAQ', profile: async () => ({ data: 'QUJD', type: 'image/jpeg', width: 2, height: 2 }) });
    return { backend, store, acc, ap, sent, frames, fail, gates };
}

/** The account's stream down and up again: the store's connect hooks run. */
async function reconnect(backend: Backend, store: Store, acc: string) {
    await backend.request('mock', 'emit', { module: 'conn', name: 'State', args: { acc, state: 'waiting' } });
    await waitUntil(() => store.state.connState[acc] === 'waiting');
    await backend.request('mock', 'emit', { module: 'conn', name: 'State', args: { acc, state: 'connected' } });
    await waitUntil(() => store.state.connState[acc] === 'connected');
}

/** Our own public copy as the mock server holds it ({} for none). */
async function ownCopy(backend: Backend, acc: string) {
    return (await backend.request('profilestyle', 'get', { acc, jid: acc })) as Record<string, unknown>;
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

describe('Publish appearance is an item of its own (R15-4)', () => {
    it("another device's style edit leaves the flag as it is; only its flip moves it", async () => {
        const { backend, acc, ap } = await onMock();
        expect(await ap.setPublished(acc, true)).toBe('');
        await backend.request('mock', 'chatStyleRemote', { wallpaper: 'plain', color: PINK });
        await waitUntil(() => ap.background(acc) === 'plain');
        expect(ap.published(acc)).toBe(true);
        await backend.request('mock', 'chatStyleRemote', { wallpaper: 'plain', color: PINK, publish: 0 });
        await waitUntil(() => !ap.published(acc));
        await backend.stop();
    });

    it("resetting the account's look keeps the colour and the flag without setting the flag again", async () => {
        const { backend, store, acc, ap, frames } = await onMock();
        await ap.setAccent(acc, PINK);
        await ap.setBackground(acc, 'plain');
        expect(await ap.setPublished(acc, true)).toBe('');
        const before = frames('chats', 'set_style').length;
        expect(await chatStyles(store).reset(acc, null)).toBe('');
        expect(frames('chats', 'set_style').slice(before)).toEqual([{ acc, color: PINK }]);
        expect(ap.background(acc)).toBe('pattern');
        expect(ap.published(acc)).toBe(true);
        await backend.stop();
    });
});

describe("an account's default colour (local only)", () => {
    it('the first account is blue, each further one the next preset; nothing is written to the style, the slots are kept locally', async () => {
        const { backend, store, acc, ap, frames } = await onMock();
        expect(accountColor(store, acc)).toBe(DEFAULT_ACCOUNT_COLOR);
        await store.api.accountAdd({ acc: BOB, password: 'pw' });
        await store.api.accountEnable(BOB);
        await waitUntil(() => store.state.accounts.includes(BOB));
        await waitUntil(() => store.settings.get(ACCOUNT_SLOTS).includes(BOB));
        expect(accountColor(store, BOB)).toBe(DEFAULT_ORDER[1]);
        expect(DEFAULT_ORDER[1]).toBe(TEAL);
        expect(chosenAccountColor(store, BOB)).toBe('');
        expect(JSON.parse(store.settings.get(ACCOUNT_SLOTS))).toEqual({ [acc]: 0, [BOB]: 1 });
        expect(frames('chats', 'set_style')).toEqual([]);
        // Chosen wins; the tint follows the default while none is.
        await waitUntil(() => store.state.connState[BOB] === 'connected');
        store.selectAccount(BOB);
        await waitUntil(() => accentColour() === TEAL);
        expect(await ap.setAccent(BOB, PINK)).toBe('');
        expect(accountColor(store, BOB)).toBe(PINK);
        expect(await ap.setAccent(BOB, '')).toBe('');
        expect(accountColor(store, BOB)).toBe(TEAL);
        // The public copy never carries the local default: blue for none chosen.
        expect(await ap.setPublished(BOB, true)).toBe('');
        expect(frames('profilestyle', 'publish').at(-1)).toMatchObject({ acc: BOB, accent: DEFAULT_ACCOUNT_COLOR });
        await backend.stop();
    });

    it('stays the same across restarts and when another account is removed', () => {
        const a = 'a@x.example';
        const b = 'b@x.example';
        const c = 'c@x.example';
        const d = 'd@x.example';
        const first = assignSlots({}, [a, b, c]);
        expect(first).toEqual({ [a]: 0, [b]: 1, [c]: 2 });
        // A restart: what was given stays, whatever order the list comes in.
        expect(assignSlots(first, [c, a, b])).toEqual(first);
        // b removed: a and c keep theirs; a new account takes the free one.
        expect(assignSlots(first, [a, c])).toEqual(first);
        expect(assignSlots(first, [a, c, d])[d]).toBe(1);
        expect(assignSlots(first, [a, c, d])[c]).toBe(2);
        // All presets taken: the next round.
        const many = Array.from({ length: DEFAULT_ORDER.length + 1 }, (_, i) => `u${i}@x.example`);
        const all = assignSlots({}, many);
        expect(new Set(Object.values(all).slice(0, DEFAULT_ORDER.length)).size).toBe(DEFAULT_ORDER.length);
        expect(all[many.at(-1)!]).toBe(0);
    });

    it('a store started again reads the slots kept and gives the same colours', async () => {
        const { backend, store, acc } = await onMock();
        await store.api.accountAdd({ acc: BOB, password: 'pw' });
        await waitUntil(() => store.state.accounts.includes(BOB));
        await waitUntil(() => store.settings.get(ACCOUNT_SLOTS).includes(BOB));
        // Bob's slot kept as 3, as if two accounts had come and gone before him.
        store.settings.set(ACCOUNT_SLOTS, JSON.stringify({ [acc]: 0, [BOB]: 3 }));
        const again = new Store(backend);
        again.api.chatStyle = true;
        await again.begin();
        await waitUntil(() => again.state.accounts.includes(BOB));
        await waitUntil(() => defaultAccountColor(again, BOB) === DEFAULT_ORDER[3]);
        expect(accountDefaults(again).slot(acc)).toBe(0);
        await backend.stop();
    });

    it("the account card shows the default pressed; picking it chooses none, picking blue on a later account chooses blue", async () => {
        const { backend, store, frames } = await onMock();
        await store.api.accountAdd({ acc: BOB, password: 'pw' });
        await store.api.accountEnable(BOB);
        await waitUntil(() => store.state.accounts.includes(BOB));
        await waitUntil(() => store.state.connState[BOB] === 'connected');
        const card = document.createElement('aim-account-color') as Lit & { store: Store; acc: string };
        card.store = store;
        card.acc = BOB;
        document.body.replaceChildren(card);
        await card.updateComplete;
        await waitUntil(() => card.shadowRoot!.querySelector('[data-color="teal"]')?.getAttribute('aria-pressed') === 'true');
        const pressed = () => [...card.shadowRoot!.querySelectorAll('.colors button[aria-pressed="true"]')].map((b) => b.getAttribute('data-color'));
        expect(pressed()).toEqual(['teal']);
        card.shadowRoot!.querySelector<HTMLButtonElement>('[data-color="blue"]')!.click();
        await waitUntil(() => chosenAccountColor(store, BOB) === DEFAULT_ACCOUNT_COLOR && !accountAppearance(store).busy);
        await card.updateComplete;
        expect(pressed()).toEqual(['blue']);
        card.shadowRoot!.querySelector<HTMLButtonElement>('[data-color="teal"]')!.click();
        await waitUntil(() => chosenAccountColor(store, BOB) === '' && !accountAppearance(store).busy);
        expect(frames('chats', 'set_style').filter((a) => a.acc === BOB)).toEqual([
            { acc: BOB, color: DEFAULT_ACCOUNT_COLOR },
            { acc: BOB, color: '' },
        ]);
        await backend.stop();
    });
});

describe('what is public matches the switch', () => {
    it('a withdraw that did not go through is owed, kept for the next start, and sent again at the next connect; the card says Not saved meanwhile', async () => {
        const { backend, store, acc, ap, frames, fail } = await onMock();
        await ap.migrate();
        expect(await ap.setPublished(acc, true)).toBe('');
        expect(store.settings.get(OWED + acc)).toBe('');
        fail.add('profilestyle.withdraw');
        expect(await ap.setPublished(acc, false)).toMatch(/^Not saved: /);
        // The switch reads off everywhere, the copy is still up, and that is owed.
        expect(ap.published(acc)).toBe(false);
        expect(await ownCopy(backend, acc)).not.toEqual({});
        expect(ap.owed(acc)).toBe(true);
        expect(store.settings.get(OWED + acc)).toBe('withdraw');
        // A new start finds it owed (the setting is the store's, not the page's).
        const again = new Store(backend);
        again.api.chatStyle = true;
        expect(await accountAppearance(again).readOwed(acc)).toBe(true);
        // While owed, the card says so.
        const card = document.createElement('aim-account-color') as Lit & { store: Store; acc: string };
        card.store = store;
        card.acc = acc;
        document.body.replaceChildren(card);
        await waitUntil(() => card.shadowRoot?.querySelector('.color-error')?.textContent?.trim() === 'Not saved');
        // The next connect sends it again; the card's note goes with it.
        fail.delete('profilestyle.withdraw');
        await reconnect(backend, store, acc);
        await waitUntil(() => frames('profilestyle', 'withdraw').length === 2 && !ap.owed(acc));
        expect(await ownCopy(backend, acc)).toEqual({});
        await waitUntil(() => !card.shadowRoot!.querySelector('.color-error'));
        // Nothing more owed: a later connect sends nothing.
        await reconnect(backend, store, acc);
        await new Promise((r) => setTimeout(r, 50));
        expect(frames('profilestyle', 'withdraw').length).toBe(2);
        expect(frames('profilestyle', 'publish').length).toBe(1);
        await backend.stop();
    });

    it('a publish that did not go through is owed and sent again, whole, at the next connect', async () => {
        const { backend, store, acc, ap, frames, fail } = await onMock();
        await ap.migrate();
        await ap.setAccent(acc, PINK);
        fail.add('profilestyle.publish');
        expect(await ap.setPublished(acc, true)).toMatch(/^Not saved: /);
        expect(ap.published(acc)).toBe(true);
        expect(ap.owed(acc)).toBe(true);
        // An accent change refused too: still owed, the accent kept sealed.
        expect(await ap.setAccent(acc, TEAL)).toMatch(/^Not saved: /);
        expect(ap.owed(acc)).toBe(true);
        fail.delete('profilestyle.publish');
        await reconnect(backend, store, acc);
        await waitUntil(() => !ap.owed(acc));
        expect(frames('profilestyle', 'publish').at(-1)).toEqual({ acc, access: 'public', accent: TEAL, background: 'pattern', wallpaper: '' });
        expect((await ownCopy(backend, acc)).accent).toBe(TEAL);
        await backend.stop();
    });

    it('a publish owed while another device turned the switch off is not sent: the copy is withdrawn instead', async () => {
        const { backend, store, acc, ap, frames, fail } = await onMock();
        await ap.migrate();
        fail.add('profilestyle.publish');
        await ap.setPublished(acc, true);
        fail.delete('profilestyle.publish');
        await backend.request('mock', 'chatStyleRemote', { wallpaper: 'pattern', publish: 0 });
        await waitUntil(() => !ap.published(acc));
        const published = frames('profilestyle', 'publish').length;
        await reconnect(backend, store, acc);
        await waitUntil(() => frames('profilestyle', 'withdraw').length === 1 && !ap.owed(acc));
        expect(frames('profilestyle', 'publish').length).toBe(published);
        await backend.stop();
    });

    it('any device that finds the flag off with our copy still up withdraws it, once the synced list is in; with the flag on it leaves it', async () => {
        const { backend, store, acc, ap, frames } = await onMock();
        ap.setSettle(30);
        await ap.migrate();
        expect(await ap.setPublished(acc, true)).toBe('');
        // Another device turned it off and its withdraw never went through.
        await backend.request('mock', 'chatStyleRemote', { wallpaper: 'pattern', publish: 0 });
        await waitUntil(() => !ap.published(acc));
        await waitUntil(() => frames('profilestyle', 'withdraw').length === 1);
        expect(await ownCopy(backend, acc)).toEqual({});
        // A copy found at a connect (put up by a device left offline) with the flag off: withdrawn too.
        await backend.request('profilestyle', 'publish', { acc, access: 'public', accent: PINK });
        await reconnect(backend, store, acc);
        await waitUntil(() => frames('profilestyle', 'withdraw').length === 2);
        expect(await ownCopy(backend, acc)).toEqual({});
        // The flag on (another device's): its copy stays, nothing is published here.
        await backend.request('mock', 'chatStyleRemote', { wallpaper: 'pattern', publish: 1 });
        await waitUntil(() => ap.published(acc));
        await backend.request('profilestyle', 'publish', { acc, access: 'public', accent: TEAL });
        const published = frames('profilestyle', 'publish').length;
        await reconnect(backend, store, acc);
        await new Promise((r) => setTimeout(r, 150));
        expect(frames('profilestyle', 'withdraw').length).toBe(2);
        expect(frames('profilestyle', 'publish').length).toBe(published);
        expect((await ownCopy(backend, acc)).accent).toBe(TEAL);
        await backend.stop();
    });

    it("one account's changes run one after another: an accent picked while a picture is going up publishes after it, and the last pick wins", async () => {
        const { backend, acc, ap, sent, gates } = await onMock();
        await ap.migrate();
        expect(await ap.setPublished(acc, true)).toBe('');
        let open!: () => void;
        gates.set('profilestyle.publish', new Promise<void>((r) => (open = r)));
        const picture = ap.setBackground(acc, 'image', new Blob(['x'], { type: 'image/png' }));
        const accent = ap.setAccent(acc, TEAL);
        await waitUntil(() => sent.some(([m, n, a]) => m === 'profilestyle' && n === 'publish' && a.background === 'image'));
        await new Promise((r) => setTimeout(r, 30));
        // The accent waits for the picture's publish: nothing of it is written yet.
        expect(sent.filter(([m, n, a]) => m === 'chats' && n === 'set_style' && a.color === TEAL)).toEqual([]);
        expect(ap.busy).toBe(true);
        gates.delete('profilestyle.publish');
        open();
        expect(await picture).toBe('');
        expect(await accent).toBe('');
        const order = sent.filter(([m, n]) => (m === 'chats' && n === 'set_style') || (m === 'profilestyle' && n === 'publish')).slice(-4).map(([m, , a]) => (m === 'chats' ? `set ${a.wallpaper ?? a.color}` : `publish ${a.accent} ${a.background}`));
        expect(order).toEqual(['set image', `publish ${DEFAULT_ACCOUNT_COLOR} image`, `set ${TEAL}`, `publish ${TEAL} image`]);
        expect(ap.busy).toBe(false);
        await backend.stop();
    });

    it('a background other than a picture, published, sends no picture (the last one is taken off the wallpaper node)', async () => {
        const { backend, acc, ap, frames } = await onMock();
        await ap.migrate();
        expect(await ap.setPublished(acc, true)).toBe('');
        expect(await ap.setBackground(acc, 'image', new Blob(['x'], { type: 'image/png' }))).toBe('');
        expect((await ownCopy(backend, acc)).wallpaper).toBeTruthy();
        for (const kind of ['plain', 'pattern', 'none'] as const) {
            expect(await ap.setBackground(acc, kind)).toBe('');
            expect(frames('profilestyle', 'publish').at(-1)).toMatchObject({ background: kind, wallpaper: '' });
            expect((await ownCopy(backend, acc)).wallpaper).toBeUndefined();
        }
        await backend.stop();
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

    it('a refusal of the profile style read other than none is no answer: the move waits for the next connect, and then turns the switch on', async () => {
        const { backend, store, acc, ap } = await onMock(async (b) => {
            await b.request('profilestyle', 'publish', { acc: 'ann@another.im', access: 'public', accent: '#f6d58e' });
        });
        const real = vi.mocked(backend.request).getMockImplementation()!;
        let refuse = true;
        vi.mocked(backend.request).mockImplementation(((m: string, n: string, a?: Args) => {
            if (refuse && m === 'profilestyle' && n === 'refresh') return Promise.reject(new Error('Could not read the profile style of ann@another.im: remote-server-timeout'));
            return real(m, n, a);
        }) as typeof backend.request);
        await ap.migrate();
        expect(store.settings.get(MOVED)).toBe('');
        expect(ap.published(acc)).toBe(false);
        refuse = false;
        await ap.migrate();
        expect(store.settings.get(MOVED)).toBe('1');
        expect(ap.published(acc)).toBe(true);
        await backend.stop();
    });
});

/*
 * The 0.9 betas' fold moved an account's "Use for all chats" look into the
 * Default workspace and cleared it from the account; with Use workspaces
 * off that look was drawn nowhere. It goes back onto the accounts, once.
 */
describe('a look the betas folded into the Default workspace', () => {
    const PIC = `aesgcm://storage.another.im/f/1/w.jpg#${'ab'.repeat(12)}${'cd'.repeat(32)}`;

    /** A beta user's installation: moved already, folded, Default holding the look, workspaces as given. */
    async function folded(look: Record<string, string>, workspacesOn = false) {
        const m = await onMock();
        const { store, acc } = m;
        await waitUntil(() => workspaces(store).loaded && workspaces(store).list.some((w) => w.isDefault));
        const d = workspaces(store).list.find((w) => w.isDefault)!;
        await tags(store).save({ id: d.id, name: d.tagName, filter: { ...d.filter, ...look } as never });
        await tags(store).setEnabled(workspacesOn);
        await waitUntil(() => tags(store).enabledCurrent && workspaces(store).enabled === workspacesOn);
        store.settings.set(MOVED, '1');
        store.settings.set(STYLE_FOLDED, '1');
        await store.api.chatSetStyle(acc, { color: '' });
        await chatStyles(store).refresh(acc);
        return m;
    }

    it('with Use workspaces off: Default\'s wallpaper and accent go back onto the account, once', async () => {
        const { backend, store, acc, ap, frames } = await folded({ wallpaper: 'plain', accent: '#80cbc4' });
        await ap.migrate();
        expect(ap.background(acc)).toBe('plain');
        expect(chosenAccountColor(store, acc)).toBe('#80cbc4');
        expect(store.settings.get(UNFOLDED)).toBe('1');
        const n = frames('chats', 'set_style').length;
        await ap.migrate();
        expect(frames('chats', 'set_style').length).toBe(n);
        await backend.stop();
    });

    it("keeps what the account has: a background and a colour of its own are not overwritten", async () => {
        const { backend, store, acc, ap } = await folded({ wallpaper: 'plain', accent: '#80cbc4' });
        await store.api.chatSetStyle(acc, { wallpaper: 'none', color: PINK });
        await chatStyles(store).refresh(acc);
        await ap.migrate();
        expect(store.settings.get(UNFOLDED)).toBe('1');
        expect(ap.background(acc)).toBe('none');
        expect(chosenAccountColor(store, acc)).toBe(PINK);
        await backend.stop();
    });

    it('a picture: fetched from the personal storage and set as the account\'s background picture', async () => {
        const { backend, acc, ap, frames } = await folded({ wallpaper: `image ${PIC}` });
        const real = vi.mocked(backend.request).getMockImplementation()!;
        vi.mocked(backend.request).mockImplementation(((m: string, n: string, a?: Args) => {
            if (m === 'file' && n === 'download' && a?.url === PIC) return Promise.resolve('');
            if (m === 'file' && n === 'read' && a?.url === PIC) return Promise.resolve('/9j/4AAQ');
            return real(m, n, a);
        }) as typeof backend.request);
        await ap.migrate();
        const set = frames('chats', 'set_style').at(-1)!;
        expect(set).toMatchObject({ acc, wallpaper: 'image' });
        expect(String(set.image)).not.toBe('');
        expect(ap.background(acc)).toBe('image');
        await backend.stop();
    });

    it('with Use workspaces on, Default draws it already: nothing moves', async () => {
        const { backend, store, acc, ap } = await folded({ wallpaper: 'plain', accent: '#80cbc4' }, true);
        await ap.migrate();
        expect(ap.background(acc)).toBe('pattern');
        expect(chosenAccountColor(store, acc)).toBe('');
        expect(store.settings.get(UNFOLDED)).toBe('1');
        await backend.stop();
    });
});
