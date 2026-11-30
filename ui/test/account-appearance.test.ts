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
 * default, makes the only public copy (the shared item `profile-style`);
 * once per installation the old device accent moves onto the accounts.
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
    /** The values written to a sync key of `who` (default the account), in order; null for a delete. */
    const writes = (key: string, who = acc) =>
        sent
            .filter((f) => f[0] === 'sync' && (f[1] === 'set' || f[1] === 'delete') && f[2].key === key && f[2].acc === who)
            .map((f) => (f[1] === 'delete' ? null : (JSON.parse(String(f[2].value)) as Record<string, unknown>)));
    /** Our public copies sent: the audience, the value's fields and the blobs. */
    const publishes = () =>
        frames('shared', 'publish')
            .filter((a) => a.key === 'profile-style')
            .map((a): Record<string, unknown> => ({ acc: a.acc, audience: a.audience, ...(JSON.parse(String(a.value)) as Record<string, unknown>), ...(a.blobs ? { blobs: a.blobs } : {}) }));
    const withdraws = () => frames('shared', 'retract').filter((a) => a.key === 'profile-style');
    const ap = accountAppearance(store);
    ap.setEncoders({ wallpaper: async () => 'data:image/jpeg;base64,/9j/4AAQ', profile: async () => ({ data: 'QUJD', type: 'image/jpeg', width: 2, height: 2 }) });
    return { backend, store, acc, ap, sent, frames, writes, publishes, withdraws, fail, gates };
}

/** A public copy put up by hand (a device left offline). */
function putCopy(backend: Backend, acc: string, accent: string) {
    return backend.request('shared', 'publish', { acc, key: 'profile-style', audience: 'open', value: JSON.stringify({ accent }) });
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
    const item = (await backend.request('shared', 'get', { acc, jid: acc, key: 'profile-style' })) as { exists?: boolean; value?: string };
    return item?.exists ? (JSON.parse(String(item.value)) as Record<string, unknown>) : {};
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
        const { backend, acc, ap, frames, writes, publishes, withdraws } = await onMock();
        expect(ap.published(acc)).toBe(false);
        expect(ap.background(acc)).toBe('pattern');
        // Off: changes go to the sealed default only.
        await ap.setAccent(acc, PINK);
        await ap.setBackground(acc, 'plain');
        expect(writes('chatstyle')).toEqual([{ color: PINK }, { color: PINK, wallpaper: 'plain' }]);
        expect(publishes()).toEqual([]);
        // On: the flag, then the public copy.
        expect(await ap.setPublished(acc, true)).toBe('');
        expect(writes('style-publish')).toEqual([{ on: true }]);
        expect(ap.published(acc)).toBe(true);
        expect(publishes()).toEqual([{ acc, audience: 'open', accent: PINK, background: 'plain' }]);
        // A picture: kept sealed on the storage, published as the 72 KiB JPEG's blob.
        expect(await ap.setBackground(acc, 'image', new Blob(['x'], { type: 'image/png' }))).toBe('');
        const set = writes('chatstyle').at(-1)!;
        expect(set).toMatchObject({ color: PINK, wallpaper: 'image', image: { url: expect.stringMatching(/^aesgcm:\/\//), type: 'image/jpeg' } });
        expect(ap.background(acc)).toBe('image');
        expect(frames('shared', 'put_blob')).toEqual([{ acc, audience: 'open', data: 'QUJD', type: 'image/jpeg' }]);
        const hash = publishes().at(-1)!.wallpaper as string;
        expect(hash).toMatch(/^[0-9a-f]{64}$/);
        expect(publishes().at(-1)).toEqual({ acc, audience: 'open', accent: PINK, background: 'image', wallpaper: hash, blobs: [hash] });
        // An accent change: the accent again, the picture the copy has by its hash, not sent again.
        await ap.setAccent(acc, TEAL);
        expect(publishes().at(-1)).toEqual({ acc, audience: 'open', accent: TEAL, background: 'image', wallpaper: hash, blobs: [hash] });
        expect(frames('shared', 'put_blob')).toHaveLength(1);
        // Off: the flag dropped, the public copy withdrawn.
        expect(await ap.setPublished(acc, false)).toBe('');
        expect(writes('style-publish').at(-1)).toEqual({ on: false });
        expect(withdraws()).toEqual([{ acc, key: 'profile-style' }]);
        const published = publishes().length;
        await ap.setAccent(acc, PINK);
        expect(publishes().length).toBe(published);
        await backend.stop();
    });

    it("another device's flip arrives as the flag and publishes nothing here", async () => {
        const { backend, store, acc, ap, publishes, withdraws } = await onMock();
        await backend.request('mock', 'chatStyleRemote', { wallpaper: 'plain', color: PINK, publish: 1 });
        await waitUntil(() => ap.published(acc) && chosenAccountColor(store, acc) === PINK);
        expect(publishes()).toEqual([]);
        expect(withdraws()).toEqual([]);
        await backend.stop();
    });

    it("is a switch on the account's page, off, beside the accent and the background; toggling it publishes and withdraws", async () => {
        const { backend, store, acc, publishes, withdraws } = await onMock();
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = store;
        document.body.replaceChildren(overlays);
        store.ui.open('account', { acc, card: 'account-appearance' });
        // The `account` sheet is Settings opened at the account, a page under Accounts (2026-11-29).
        await waitUntil(() => !!overlays.shadowRoot!.querySelector('aim-preferences')?.shadowRoot?.querySelector('aim-account-color'));
        expect(store.ui.state.sheets.map((x) => x.kind)).toEqual(['preferences']);
        expect(store.ui.state.sheets[0]!.props).toMatchObject({ section: 'accounts', acc, card: 'account-appearance' });
        const page = overlays.shadowRoot!.querySelector('aim-preferences') as Lit;
        await page.updateComplete;
        expect(page.shadowRoot!.querySelector('.account-jid')!.textContent).toBe(acc);
        const card = page.shadowRoot!.querySelector('aim-account-color') as Lit;
        await card.updateComplete;
        const root = card.shadowRoot!;
        // Drawn in Settings' pane: its two cards in the pane's own column.
        expect(root.querySelector('.settings.paned .card.account-appearance')).not.toBeNull();
        expect(root.querySelector('.card.account-name .account-label input')).not.toBeNull();
        const look = root.querySelector('.card.account-appearance')!;
        expect(look.querySelector('h3')!.textContent!.trim()).toBe('Appearance');
        expect([...look.querySelectorAll('[data-group="account-background"] [data-value]')].map((b) => b.getAttribute('data-value'))).toEqual(['pattern', 'plain', 'image', 'none']);
        const sw = () => look.querySelector<HTMLButtonElement>('button.switch.publish-appearance')!;
        expect(sw().getAttribute('aria-checked')).toBe('false');
        expect(sw().closest('.row')!.textContent).toContain('Contacts see your accent and background.');
        sw().click();
        await waitUntil(() => publishes().length === 1 && !accountAppearance(store).busy);
        await card.updateComplete;
        expect(sw().getAttribute('aria-checked')).toBe('true');
        sw().click();
        await waitUntil(() => withdraws().length === 1 && !accountAppearance(store).busy);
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

    it('is published from one place only: nothing else in the app publishes the profile-style item', () => {
        const src = join(__dirname, '..', 'src');
        const hits: string[] = [];
        const walk = (dir: string) => {
            for (const name of readdirSync(dir)) {
                const p = join(dir, name);
                if (statSync(p).isDirectory()) {
                    // The generated wire and the mock's handlers are the call's two ends, not callers.
                    if (!['generated', 'mock', 'vendor'].includes(name)) walk(p);
                } else if (p.endsWith('.ts') && /key:\s*PROFILE_STYLE_KEY|['"]profile-style['"]/.test(readFileSync(p, 'utf8')) && /shared\s*\.\s*publish\s*\(/.test(readFileSync(p, 'utf8'))) hits.push(relative(src, p));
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
        const { backend, store, acc, ap, writes } = await onMock();
        await ap.setAccent(acc, PINK);
        await ap.setBackground(acc, 'plain');
        expect(await ap.setPublished(acc, true)).toBe('');
        const before = writes('chatstyle').length;
        expect(await chatStyles(store).reset(acc, null)).toBe('');
        expect(writes('chatstyle').slice(before)).toEqual([{ color: PINK }]);
        expect(writes('style-publish')).toEqual([{ on: true }]);
        expect(ap.background(acc)).toBe('pattern');
        expect(ap.published(acc)).toBe(true);
        await backend.stop();
    });
});

describe("an account's default colour (local only)", () => {
    it('the first account is blue, each further one the next preset; nothing is written to the style, the slots are kept locally', async () => {
        const { backend, store, acc, ap, writes, publishes } = await onMock();
        expect(accountColor(store, acc)).toBe(DEFAULT_ACCOUNT_COLOR);
        await store.api.accountAdd({ acc: BOB, password: 'pw' });
        await store.api.accountEnable(BOB);
        await waitUntil(() => store.state.accounts.includes(BOB));
        await waitUntil(() => store.settings.get(ACCOUNT_SLOTS).includes(BOB));
        expect(accountColor(store, BOB)).toBe(DEFAULT_ORDER[1]);
        expect(DEFAULT_ORDER[1]).toBe(TEAL);
        expect(chosenAccountColor(store, BOB)).toBe('');
        expect(JSON.parse(store.settings.get(ACCOUNT_SLOTS))).toEqual({ [acc]: 0, [BOB]: 1 });
        expect(writes('chatstyle', BOB)).toEqual([]);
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
        expect(publishes().at(-1)).toMatchObject({ acc: BOB, accent: DEFAULT_ACCOUNT_COLOR });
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
        await again.begin();
        await waitUntil(() => again.state.accounts.includes(BOB));
        await waitUntil(() => defaultAccountColor(again, BOB) === DEFAULT_ORDER[3]);
        expect(accountDefaults(again).slot(acc)).toBe(0);
        await backend.stop();
    });

    it("the account card shows the default pressed; picking it chooses none, picking blue on a later account chooses blue", async () => {
        const { backend, store, writes } = await onMock();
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
        expect(writes('chatstyle', BOB)).toEqual([{ color: DEFAULT_ACCOUNT_COLOR }, null]);
        await backend.stop();
    });
});

describe('what is public matches the switch', () => {
    it('a withdraw that did not go through is owed, kept for the next start, and sent again at the next connect; the card says Not saved meanwhile', async () => {
        const { backend, store, acc, ap, publishes, withdraws, fail } = await onMock();
        await ap.migrate();
        expect(await ap.setPublished(acc, true)).toBe('');
        expect(store.settings.get(OWED + acc)).toBe('');
        fail.add('shared.retract');
        expect(await ap.setPublished(acc, false)).toMatch(/^Not saved: /);
        // The switch reads off everywhere, the copy is still up, and that is owed.
        expect(ap.published(acc)).toBe(false);
        expect(await ownCopy(backend, acc)).not.toEqual({});
        expect(ap.owed(acc)).toBe(true);
        expect(store.settings.get(OWED + acc)).toBe('withdraw');
        // A new start finds it owed (the setting is the store's, not the page's).
        const again = new Store(backend);
        expect(await accountAppearance(again).readOwed(acc)).toBe(true);
        // While owed, the card says so.
        const card = document.createElement('aim-account-color') as Lit & { store: Store; acc: string };
        card.store = store;
        card.acc = acc;
        document.body.replaceChildren(card);
        await waitUntil(() => card.shadowRoot?.querySelector('.color-error')?.textContent?.trim() === 'Not saved');
        // The next connect sends it again; the card's note goes with it.
        fail.delete('shared.retract');
        await reconnect(backend, store, acc);
        await waitUntil(() => withdraws().length === 2 && !ap.owed(acc));
        expect(await ownCopy(backend, acc)).toEqual({});
        await waitUntil(() => !card.shadowRoot!.querySelector('.color-error'));
        // Nothing more owed: a later connect sends nothing.
        await reconnect(backend, store, acc);
        await new Promise((r) => setTimeout(r, 50));
        expect(withdraws().length).toBe(2);
        expect(publishes().length).toBe(1);
        await backend.stop();
    });

    it('a publish that did not go through is owed and sent again, whole, at the next connect', async () => {
        const { backend, store, acc, ap, publishes, fail } = await onMock();
        await ap.migrate();
        await ap.setAccent(acc, PINK);
        fail.add('shared.publish');
        expect(await ap.setPublished(acc, true)).toMatch(/^Not saved: /);
        expect(ap.published(acc)).toBe(true);
        expect(ap.owed(acc)).toBe(true);
        // An accent change refused too: still owed, the accent kept sealed.
        expect(await ap.setAccent(acc, TEAL)).toMatch(/^Not saved: /);
        expect(ap.owed(acc)).toBe(true);
        fail.delete('shared.publish');
        await reconnect(backend, store, acc);
        await waitUntil(() => !ap.owed(acc));
        expect(publishes().at(-1)).toEqual({ acc, audience: 'open', accent: TEAL, background: 'pattern' });
        expect((await ownCopy(backend, acc)).accent).toBe(TEAL);
        await backend.stop();
    });

    it('a publish owed while another device turned the switch off is not sent: the copy is withdrawn instead', async () => {
        const { backend, store, acc, ap, publishes, withdraws, fail } = await onMock();
        await ap.migrate();
        fail.add('shared.publish');
        await ap.setPublished(acc, true);
        fail.delete('shared.publish');
        await backend.request('mock', 'chatStyleRemote', { wallpaper: 'pattern', publish: 0 });
        await waitUntil(() => !ap.published(acc));
        const published = publishes().length;
        await reconnect(backend, store, acc);
        await waitUntil(() => withdraws().length === 1 && !ap.owed(acc));
        expect(publishes().length).toBe(published);
        await backend.stop();
    });

    it('any device that finds the flag off with our copy still up withdraws it, once the synced list is in; with the flag on it leaves it', async () => {
        const { backend, store, acc, ap, publishes, withdraws } = await onMock();
        ap.setSettle(30);
        await ap.migrate();
        expect(await ap.setPublished(acc, true)).toBe('');
        // Another device turned it off and its withdraw never went through.
        await backend.request('mock', 'chatStyleRemote', { wallpaper: 'pattern', publish: 0 });
        await waitUntil(() => !ap.published(acc));
        await waitUntil(() => withdraws().length === 1);
        expect(await ownCopy(backend, acc)).toEqual({});
        // A copy found at a connect (put up by a device left offline) with the flag off: withdrawn too.
        await putCopy(backend, acc, PINK);
        await reconnect(backend, store, acc);
        await waitUntil(() => withdraws().length === 2);
        expect(await ownCopy(backend, acc)).toEqual({});
        // The flag on (another device's): its copy stays, nothing is published here.
        await backend.request('mock', 'chatStyleRemote', { wallpaper: 'pattern', publish: 1 });
        await waitUntil(() => ap.published(acc));
        await putCopy(backend, acc, TEAL);
        const published = publishes().length;
        await reconnect(backend, store, acc);
        await new Promise((r) => setTimeout(r, 150));
        expect(withdraws().length).toBe(2);
        expect(publishes().length).toBe(published);
        expect((await ownCopy(backend, acc)).accent).toBe(TEAL);
        await backend.stop();
    });

    it("a copy without its picture (libtacky's move drops one past the blob cap) is published again with it, made to fit (R8 review D6)", async () => {
        const { backend, store, acc, ap, publishes, frames } = await onMock();
        ap.setSettle(30);
        await ap.migrate();
        expect(await ap.setPublished(acc, true)).toBe('');
        expect(await ap.setBackground(acc, 'image', new Blob(['x'], { type: 'image/png' }))).toBe('');
        const blobs = frames('shared', 'put_blob').length;
        // What the move left up: the background said, its picture not.
        await backend.request('shared', 'publish', { acc, key: 'profile-style', audience: 'open', value: JSON.stringify({ accent: PINK, background: 'image' }) });
        const published = publishes().length;
        await reconnect(backend, store, acc);
        await waitUntil(() => publishes().length > published);
        const copy = await ownCopy(backend, acc);
        expect(copy.background).toBe('image');
        expect(String(copy.wallpaper)).toMatch(/^[0-9a-f]{64}$/);
        expect(frames('shared', 'put_blob').length).toBe(blobs + 1);
        // Whole now: the next connect leaves it.
        const now = publishes().length;
        await reconnect(backend, store, acc);
        await new Promise((r) => setTimeout(r, 150));
        expect(publishes().length).toBe(now);
        await backend.stop();
    });

    it("one account's changes run one after another: an accent picked while a picture is going up publishes after it, and the last pick wins", async () => {
        const { backend, acc, ap, sent, gates } = await onMock();
        await ap.migrate();
        expect(await ap.setPublished(acc, true)).toBe('');
        let open!: () => void;
        gates.set('shared.publish', new Promise<void>((r) => (open = r)));
        const picture = ap.setBackground(acc, 'image', new Blob(['x'], { type: 'image/png' }));
        const accent = ap.setAccent(acc, TEAL);
        const value = (a: Args) => JSON.parse(String(a.value)) as Record<string, unknown>;
        await waitUntil(() => sent.some(([m, n, a]) => m === 'shared' && n === 'publish' && value(a).background === 'image'));
        await new Promise((r) => setTimeout(r, 30));
        // The accent waits for the picture's publish: nothing of it is written yet.
        expect(sent.filter(([m, n, a]) => m === 'sync' && n === 'set' && a.key === 'chatstyle' && value(a).color === TEAL)).toEqual([]);
        expect(ap.busy).toBe(true);
        gates.delete('shared.publish');
        open();
        expect(await picture).toBe('');
        expect(await accent).toBe('');
        const order = sent
            .filter(([m, n, a]) => (m === 'sync' && n === 'set' && a.key === 'chatstyle') || (m === 'shared' && n === 'publish'))
            .slice(-4)
            .map(([m, , a]) => (m === 'sync' ? `set ${String(value(a).color ?? value(a).wallpaper)}` : `publish ${String(value(a).accent)} ${String(value(a).background)}`));
        expect(order).toEqual(['set image', `publish ${DEFAULT_ACCOUNT_COLOR} image`, `set ${TEAL}`, `publish ${TEAL} image`]);
        expect(ap.busy).toBe(false);
        await backend.stop();
    });

    it('a background other than a picture, published, sends no picture (the last one is taken off the wallpaper node)', async () => {
        const { backend, acc, ap, publishes } = await onMock();
        await ap.migrate();
        expect(await ap.setPublished(acc, true)).toBe('');
        expect(await ap.setBackground(acc, 'image', new Blob(['x'], { type: 'image/png' }))).toBe('');
        expect((await ownCopy(backend, acc)).wallpaper).toBeTruthy();
        for (const kind of ['plain', 'pattern', 'none'] as const) {
            expect(await ap.setBackground(acc, kind)).toBe('');
            expect(publishes().at(-1)).toEqual({ acc, audience: 'open', accent: DEFAULT_ACCOUNT_COLOR, background: kind });
            expect((await ownCopy(backend, acc)).wallpaper).toBeUndefined();
        }
        await backend.stop();
    });
});

describe('the move, once per installation', () => {
    it('(a) the old device accent becomes the colour of every account without one, and is forgotten', async () => {
        chooseAccent('pink');
        expect(localStorage.getItem(ACCENT_KEY)).toBe('pink');
        const { backend, store, acc, ap, writes, publishes, withdraws } = await onMock();
        await ap.migrate();
        expect(chosenAccountColor(store, acc)).toBe(PINK);
        expect(accentPick()).toBe('theme');
        expect(localStorage.getItem(ACCENT_KEY)).toBeNull();
        expect(store.settings.get(MOVED)).toBe('1');
        // Nothing published.
        expect(publishes()).toEqual([]);
        expect(withdraws()).toEqual([]);
        // Once: a second run sends nothing.
        const n = writes('chatstyle').length;
        await ap.migrate();
        expect(writes('chatstyle').length).toBe(n);
        await backend.stop();
    });

    it("(b) a default entry's old accent becomes its colour, and an account with a colour keeps it", async () => {
        chooseAccent('pink');
        const { backend, store, acc, ap } = await onMock(async (b) => {
            await b.request('sync', 'set', { acc: 'ann@another.im', ns: 'shared', key: 'chatstyle', value: JSON.stringify({ accent: TEAL, wallpaper: 'plain' }) });
        });
        await ap.migrate();
        expect(chosenAccountColor(store, acc)).toBe(TEAL);
        // The old accent is gone, the background stays.
        expect(chatStyles(store).own(acc, null)?.accent).toBeUndefined();
        expect(ap.background(acc)).toBe('plain');
        await backend.stop();
    });

    it("waits for libtacky's own move into the sync store: a colour it moves is never written over", async () => {
        chooseAccent('pink');
        const { backend, store, acc, ap, writes } = await onMock();
        const real = vi.mocked(backend.request).getMockImplementation()!;
        let migrated = false;
        vi.mocked(backend.request).mockImplementation(((m: string, n: string, a?: Args) => {
            if (m === 'sync' && n === 'status') return Promise.resolve({ state: 'ready', entries: 0, bytes: 0, migrated });
            return real(m, n, a);
        }) as typeof backend.request);
        await ap.migrate();
        expect(store.settings.get(MOVED)).toBe('');
        expect(writes('chatstyle')).toEqual([]);
        // libtacky's move wrote the colour of the old node; done, the pick moves nowhere.
        await backend.request('mock', 'chatStyleRemote', { wallpaper: 'plain', color: TEAL });
        await waitUntil(() => chosenAccountColor(store, acc) === TEAL);
        migrated = true;
        await ap.migrate();
        expect(store.settings.get(MOVED)).toBe('1');
        expect(chosenAccountColor(store, acc)).toBe(TEAL);
        expect(writes('chatstyle')).toEqual([]);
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
        await chatStyles(store).setDefault(acc, { color: '' });
        return m;
    }

    it('with Use workspaces off: Default\'s wallpaper and accent go back onto the account, once', async () => {
        const { backend, store, acc, ap, writes } = await folded({ wallpaper: 'plain', accent: '#80cbc4' });
        await ap.migrate();
        expect(ap.background(acc)).toBe('plain');
        expect(chosenAccountColor(store, acc)).toBe('#80cbc4');
        expect(store.settings.get(UNFOLDED)).toBe('1');
        const n = writes('chatstyle').length;
        await ap.migrate();
        expect(writes('chatstyle').length).toBe(n);
        await backend.stop();
    });

    it("keeps what the account has: a background and a colour of its own are not overwritten", async () => {
        const { backend, store, acc, ap } = await folded({ wallpaper: 'plain', accent: '#80cbc4' });
        await chatStyles(store).setDefault(acc, { wallpaper: 'none', color: PINK });
        await ap.migrate();
        expect(store.settings.get(UNFOLDED)).toBe('1');
        expect(ap.background(acc)).toBe('none');
        expect(chosenAccountColor(store, acc)).toBe(PINK);
        await backend.stop();
    });

    it('a picture: fetched from the personal storage and put there again as the account\'s background picture', async () => {
        const { backend, acc, ap, writes } = await folded({ wallpaper: `image ${PIC}` });
        const real = vi.mocked(backend.request).getMockImplementation()!;
        vi.mocked(backend.request).mockImplementation(((m: string, n: string, a?: Args) => {
            if (m === 'file' && n === 'download' && a?.url === PIC) return Promise.resolve('');
            if (m === 'file' && n === 'read' && a?.url === PIC) return Promise.resolve('/9j/4AAQ');
            return real(m, n, a);
        }) as typeof backend.request);
        await ap.migrate();
        expect(writes('chatstyle').at(-1)).toMatchObject({ wallpaper: 'image', image: { url: expect.stringMatching(/^aesgcm:\/\/share\.another\.im\//), type: 'image/jpeg' } });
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
