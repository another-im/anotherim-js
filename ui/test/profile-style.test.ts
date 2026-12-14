// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { profileStyles, lookOf, stillPicture } from '../src/state/profile-styles.js';
import { DEFAULT_ACCOUNT_COLOR, accountColor, accountLabel, chosenAccountColor, chosenAccountLabel, hexColour, setAccountLabel } from '../src/state/account-color.js';
import { accountAppearance } from '../src/state/account-appearance.js';
import { chatStyles, drawsChat } from '../src/state/chat-style.js';
import '../src/views/features.js';
import '../src/views/contact-info.js';
import '../src/views/profile-editor.js';
import '../src/views/account-page.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { waitUntil } from './timing.js';

/*
 * The user, 2026-11-26: a profile's wallpaper and accent, the shared item
 * `profile-style` (libtacky's `shared`), drawn on the person's profile page; and an
 * account's colour (the default chat style's `color`). Since 2026-11-28 the
 * colour is the account's accent, blue by default, and our own profile
 * style is only its public copy (state/account-appearance.ts): Edit
 * profile has no Profile style card.
 */
const setAccountColor = (store: Store, acc: string, hex: string) => accountAppearance(store).setAccent(acc, hex);

const PAVEL = 'pavel@another.im';
/** The mock's contact with a published style (protocol/mock/sync.ts). */
const NADIA = 'nadia@example.org';

type Lit = HTMLElement & { updateComplete: Promise<unknown> };

afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

async function opened() {
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const sent: Array<[string, string, Record<string, unknown>]> = [];
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation((m, f, a) => {
        if (m === 'shared' || m === 'sync') sent.push([m, f, (a ?? {}) as Record<string, unknown>]);
        return request(m, f, a);
    });
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.replaceChildren(overlays);
    await overlays.updateComplete;
    return { backend, store, overlays, sent };
}

async function sheet(overlays: AimOverlays, tag: string): Promise<Lit> {
    await overlays.updateComplete;
    const el = overlays.shadowRoot!.querySelector(tag) as Lit;
    await el.updateComplete;
    return el;
}

/**
 * The colour card of the account's page, asked for as the `account` sheet: that is Settings opened at the
 * account, a page under Accounts, and no sheet of its own.
 */
async function colourCard(store: Store, overlays: AimOverlays): Promise<Lit> {
    store.ui.open('account', { acc: ACCOUNT });
    await waitUntil(() => !!overlays.shadowRoot!.querySelector('aim-preferences')?.shadowRoot?.querySelector('aim-account-color'));
    expect(store.ui.state.sheets.map((x) => x.kind)).toEqual(['preferences']);
    expect(store.ui.state.sheets[0]!.props).toMatchObject({ section: 'accounts', acc: ACCOUNT });
    const page = await sheet(overlays, 'aim-preferences');
    expect(page.shadowRoot!.querySelector<HTMLElement & { acc: string }>('aim-account-head')!.acc).toBe(ACCOUNT);
    const card = page.shadowRoot!.querySelector('aim-account-color') as Lit;
    await card.updateComplete;
    return card;
}

/** Bytes as base64. */
const b64 = (bytes: number[]) => btoa(String.fromCharCode(...bytes));
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
/** A PNG's signature and IHDR (w x h), then the chunks given, then IEND (CRCs left zero: only the structure is read). */
const png = (w: number, h: number, ...chunks: Array<[string, number[]]>) =>
    b64([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        ...[['IHDR', [...be32(w), ...be32(h), 8, 2, 0, 0, 0]] as [string, number[]], ...chunks, ['IEND', []] as [string, number[]]].flatMap(([t, d]) => [...be32(d.length), ...[...t].map((c) => c.charCodeAt(0)), ...d, 0, 0, 0, 0]),
    ]);
const GIF_HEAD = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0, 0, 0];
const GIF_FRAME = [0x21, 0xf9, 4, 0, 10, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0];
/** A WebP's RIFF header with a VP8X chunk (flags, a 2x2 canvas). */
const webp = (flags: number) => b64([...'RIFF'].map((c) => c.charCodeAt(0)).concat([0, 0, 0, 0], [...'WEBPVP8X'].map((c) => c.charCodeAt(0)), [10, 0, 0, 0, flags, 0, 0, 0, 1, 0, 0, 1, 0, 0]));

describe("someone else's picture", () => {
    it('is drawn only as a still PNG, JPEG, WebP or GIF of a sane size', () => {
        expect(stillPicture(png(2, 2))).toMatch(/^data:image\/png;base64,/);
        // APNG: an animation control chunk before the image data.
        expect(stillPicture(png(2, 2, ['acTL', [0, 0, 0, 2, 0, 0, 0, 0]]))).toBe('');
        // A decompression bomb's canvas.
        expect(stillPicture(png(20000, 20000))).toBe('');
        expect(stillPicture(b64([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 2, 0, 3, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]))).toMatch(/^data:image\/jpeg;base64,/);
        expect(stillPicture(b64([...GIF_HEAD, ...GIF_FRAME, 0x3b]))).toMatch(/^data:image\/gif;base64,/);
        expect(stillPicture(b64([...GIF_HEAD, ...GIF_FRAME, ...GIF_FRAME, 0x3b]))).toBe('');
        expect(stillPicture(webp(0))).toMatch(/^data:image\/webp;base64,/);
        expect(stillPicture(webp(0x02))).toBe('');
        expect(stillPicture(btoa('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe('');
        expect(stillPicture(btoa('<?xml version="1.0"?><svg/>'))).toBe('');
        expect(stillPicture(btoa('not an image at all'))).toBe('');
    });

    it("of a contact who keeps republishing repaints at most once per gap, with their latest look", async () => {
        const { backend, store } = await opened();
        const ps = profileStyles(store);
        ps.setRepaintGap(300);
        let accent = '#111111';
        const item = () => ({ jid: PAVEL, key: 'profile-style', exists: true, audience: 'open', value: JSON.stringify({ accent }) });
        const request = vi.mocked(backend.request).getMockImplementation()!;
        vi.spyOn(backend, 'request').mockImplementation((m, f, a) => {
            if (m === 'shared' && f === 'get' && (a as { jid?: string })?.jid === PAVEL && (a as { key?: string })?.key === 'profile-style') return Promise.resolve(item()) as never;
            return request(m, f, a);
        });
        let paints = 0;
        ps.subscribe(() => paints++);
        const update = () => backend.request('mock', 'emit', { module: 'shared', name: 'Update', args: { acc: ACCOUNT, jid: PAVEL, key: 'profile-style', item: item() } });
        ps.look(ACCOUNT, PAVEL);
        await waitUntil(() => ps.look(ACCOUNT, PAVEL)?.accent === '#111111');
        const first = paints;
        for (const c of ['#222222', '#333333', '#444444', '#555555']) {
            accent = c;
            await update();
            await new Promise((r) => setTimeout(r, 20));
        }
        // Within the gap: the first look still drawn, nothing repainted.
        expect(ps.look(ACCOUNT, PAVEL)?.accent).toBe('#111111');
        expect(paints).toBe(first);
        await waitUntil(() => ps.look(ACCOUNT, PAVEL)?.accent === '#555555');
        expect(paints).toBe(first + 1);
        await backend.stop();
    });
});

describe('a profile style', () => {
    it("reads a shared item: accent, the audience as access and the wallpaper's hash among its blobs; nothing is no style", () => {
        const H1 = 'a1'.repeat(32);
        const item = (value: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ jid: PAVEL, key: 'profile-style', exists: true, audience: 'open', value: JSON.stringify(value), ...more });
        expect(lookOf(item({}))).toBeNull();
        expect(lookOf(null)).toBeNull();
        expect(lookOf({ jid: PAVEL, key: 'profile-style', exists: false })).toBeNull();
        expect(lookOf({ ...item({ accent: '#abcdef' }), value: 'not json' })).toBeNull();
        expect(lookOf(item({ accent: '#abcdef', wallpaper: H1 }, { blobs: [{ hash: H1, type: 'image/jpeg' }] }))).toEqual({
            accent: '#abcdef',
            access: 'public',
            wallpaper: H1,
            wallpaperType: 'image/jpeg',
        });
        // A hash the item names no bytes for is no picture.
        expect(lookOf(item({ accent: '#abcdef', wallpaper: H1 }))?.wallpaper).toBe('');
        expect(lookOf(item({ accent: '#abcdef' }, { audience: 'whitelist' }))?.access).toBe('private');
        expect(lookOf(item({ accent: '#abcdef' }, { audience: 'presence' }))?.access).toBe('');
        // `background`: one of four; `image` only with a picture; out of the set it is not said.
        expect(lookOf(item({ background: 'plain' }))).toMatchObject({ background: 'plain' });
        expect(lookOf(item({ background: 'image' }))).toBeNull();
        expect(lookOf(item({ accent: '#abcdef', background: 'sparkly' }))?.background).toBeUndefined();
        expect(lookOf(item({ background: 'image', wallpaper: H1 }, { blobs: [{ hash: H1 }] }))?.background).toBe('image');
    });

    it("asks a JID's style once and fetches the wallpaper once shown", async () => {
        const { backend, store, sent } = await opened();
        const ps = profileStyles(store);
        expect(ps.look(ACCOUNT, NADIA)).toBeNull();
        await waitUntil(() => ps.look(ACCOUNT, NADIA) !== null);
        expect(ps.look(ACCOUNT, NADIA)).toMatchObject({ accent: '#f5a9d0', background: 'image' });
        ps.wallpaper(ACCOUNT, NADIA);
        await waitUntil(() => ps.wallpaper(ACCOUNT, NADIA).startsWith('data:image/png'));
        expect(sent.filter(([, f]) => f === 'get' && sent.length).length).toBeGreaterThan(0);
        expect(sent.some(([, f]) => f === 'publish')).toBe(false);
        await backend.stop();
    });

    it("draws a contact's profile page over their wallpaper, in their accent", async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('contact-info', { acc: ACCOUNT, jid: NADIA });
        const ci = await sheet(overlays, 'aim-contact-info');
        await waitUntil(() => (ci.shadowRoot!.querySelector<HTMLElement>('.page.styled')?.getAttribute('style') ?? '').includes('--page-wall'));
        expect(ci.shadowRoot!.querySelector<HTMLElement>('.page.styled')!.getAttribute('style')).toContain('--accent:');
        store.ui.closeAll();
        await backend.stop();
    });

    it('has no Profile style card in Edit profile: the cover, then the names', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('profile-edit', { acc: ACCOUNT });
        const ed = await sheet(overlays, 'aim-profile-editor');
        await waitUntil(() => !!ed.shadowRoot!.querySelector('.pf-cover'));
        const root = ed.shadowRoot!;
        expect(root.querySelector('.pf-look')).toBeNull();
        expect(root.querySelector('.pf-cover')!.nextElementSibling?.classList.contains('pf-names')).toBe(true);
        expect(root.textContent).not.toContain('Profile style');
        store.ui.closeAll();
        await backend.stop();
    });
});

describe("an account's colour", () => {
    it('normalises #rgb, and is the chosen colour, else blue for everyone: never the profile accent or XEP-0392', async () => {
        expect(hexColour('#ABC')).toBe('#aabbcc');
        expect(hexColour('red')).toBeNull();
        expect(DEFAULT_ACCOUNT_COLOR).toBe('#8ab4f8');
        const { backend, store, sent } = await opened();
        expect(accountColor(store, '')).toBe('');
        expect(accountColor(store, ACCOUNT)).toBe(DEFAULT_ACCOUNT_COLOR);
        // A profile accent of our own is no default any more.
        await store.api.wire.shared.publish({ acc: ACCOUNT, key: 'profile-style', audience: 'open', value: JSON.stringify({ accent: '#f6d58e' }) });
        await waitUntil(() => profileStyles(store).look(ACCOUNT, ACCOUNT)?.accent === '#f6d58e');
        expect(accountColor(store, ACCOUNT)).toBe(DEFAULT_ACCOUNT_COLOR);
        sent.length = 0;
        expect(await setAccountColor(store, ACCOUNT, '#3d7fe6')).toBe('');
        expect(chosenAccountColor(store, ACCOUNT)).toBe('#3d7fe6');
        expect(accountColor(store, ACCOUNT)).toBe('#3d7fe6');
        // Publish appearance is off: nothing published.
        expect(sent.some(([m, f]) => m === 'shared' && f === 'publish')).toBe(false);
        await backend.stop();
    });

    it("is the accent of a chat drawing Default; the default's wallpaper is the account's background, and a reset keeps the colour", async () => {
        const { backend, store } = await opened();
        expect(drawsChat({ color: '#123456' })).toBe(false);
        expect(drawsChat({ color: '#123456', accent: '#abcdef' })).toBe(true);
        await setAccountColor(store, ACCOUNT, '#2a9a52');
        const cs = chatStyles(store);
        expect(cs.styleFor(ACCOUNT, { jid: PAVEL, groupchat: false })).toMatchObject({ source: 'device', accent: '#2a9a52' });
        // The default's wallpaper is the account's background (lane AP, 2026-11-28); its old `accent` is no chat's.
        await cs.setDefault(ACCOUNT, { wallpaper: 'plain', accent: '#c5aef5' });
        expect(drawsChat(cs.own(ACCOUNT, null)!)).toBe(true);
        expect(cs.styleFor(ACCOUNT, { jid: PAVEL, groupchat: false })).toMatchObject({ source: 'account', wallpaper: 'plain', accent: '#2a9a52' });
        await cs.reset(ACCOUNT, null);
        expect(cs.own(ACCOUNT, null)).toEqual({ color: '#2a9a52' });
        expect(cs.styleFor(ACCOUNT, { jid: PAVEL, groupchat: false }).source).toBe('device');
        expect(chosenAccountColor(store, ACCOUNT)).toBe('#2a9a52');
        await backend.stop();
    });

    it("is picked on the account's page, Blue (the default) first, then the presets", async () => {
        const { backend, store, overlays } = await opened();
        const card = await colourCard(store, overlays);
        const root = card.shadowRoot!;
        expect([...root.querySelectorAll('.colors button')].map((b) => b.getAttribute('data-color'))).toEqual(['blue', 'teal', 'green', 'amber', 'orange', 'pink', 'purple', 'graphite']);
        expect(root.querySelector('[data-color="blue"]')!.getAttribute('aria-pressed')).toBe('true');
        root.querySelector<HTMLButtonElement>('[data-color="purple"]')!.click();
        await waitUntil(() => chosenAccountColor(store, ACCOUNT) === '#c5aef5');
        await card.updateComplete;
        expect(root.querySelector('[data-color="purple"]')!.getAttribute('aria-pressed')).toBe('true');
        expect(root.querySelector('[data-color="blue"]')!.getAttribute('aria-pressed')).toBe('false');
        // Blue again is no colour chosen.
        root.querySelector<HTMLButtonElement>('[data-color="blue"]')!.click();
        await waitUntil(() => chosenAccountColor(store, ACCOUNT) === '');
        // A colour chosen elsewhere, no preset, still shows as picked.
        await chatStyles(store).setDefault(ACCOUNT, { color: '#8259dd' });
        await card.updateComplete;
        expect(root.querySelector('[data-color="custom"]')!.getAttribute('aria-pressed')).toBe('true');
        store.ui.closeAll();
        await backend.stop();
    });

    it("is named in the account page's head: the local part until a name is given, one line, kept with the colour, empty back to the default", async () => {
        const { backend, store, overlays, sent } = await opened();
        const local = ACCOUNT.split('@')[0]!;
        expect(accountLabel(store, ACCOUNT)).toBe(local);
        await colourCard(store, overlays);
        // Renamed in place in the page's head (account-page.ts aim-account-head), as My profile is.
        const page = await sheet(overlays, 'aim-preferences');
        const head = page.shadowRoot!.querySelector('aim-account-head') as HTMLElement & { updateComplete: Promise<unknown> };
        await head.updateComplete;
        expect(head.shadowRoot!.querySelector('.name-text')!.textContent).toBe(local);
        head.shadowRoot!.querySelector<HTMLButtonElement>('.rename')!.click();
        await head.updateComplete;
        const field = () => head.shadowRoot!.querySelector<HTMLInputElement>('.name-input')!;
        expect(field().value).toBe('');
        expect(field().placeholder).toBe(local);
        field().value = '  Work   phone ';
        field().dispatchEvent(new Event('input'));
        field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        await waitUntil(() => chosenAccountLabel(store, ACCOUNT) === 'Work phone');
        await head.updateComplete;
        expect(head.shadowRoot!.querySelector('.name-text')!.textContent).toBe('Work phone');
        expect(accountLabel(store, ACCOUNT)).toBe('Work phone');
        expect(sent.some(([m, f, a]) => m === 'sync' && f === 'set' && a.key === 'chatstyle' && JSON.parse(String(a.value)).label === 'Work phone')).toBe(true);
        // The colour and the name live side by side on the default style.
        expect(await setAccountColor(store, ACCOUNT, '#8259dd')).toBe('');
        expect([chosenAccountColor(store, ACCOUNT), chosenAccountLabel(store, ACCOUNT)]).toEqual(['#8259dd', 'Work phone']);
        // A reset of the default's look keeps both.
        expect(await chatStyles(store).reset(ACCOUNT, null)).toBe('');
        expect([chosenAccountColor(store, ACCOUNT), chosenAccountLabel(store, ACCOUNT)]).toEqual(['#8259dd', 'Work phone']);
        expect(await setAccountLabel(store, ACCOUNT, '')).toBe('');
        expect(accountLabel(store, ACCOUNT)).toBe(local);
        expect(accountLabel(store, ACCOUNT, 'Ann')).toBe('Ann');
        store.ui.closeAll();
        await backend.stop();
    });
});
