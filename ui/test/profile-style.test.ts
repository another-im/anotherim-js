// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { profileStyles, lookOf } from '../src/state/profile-styles.js';
import { accountColor, accountLabel, chosenAccountColor, chosenAccountLabel, hexColour, setAccountColor, setAccountLabel } from '../src/state/account-color.js';
import { chatStyles, drawsChat } from '../src/state/chat-style.js';
import '../src/views/features.js';
import '../src/views/contact-info.js';
import '../src/views/profile-editor.js';
import '../src/views/account-page.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { waitUntil } from './timing.js';

/*
 * The user, 2026-11-26: a profile's wallpaper and accent over PEP, for
 * everyone or only our devices (libtacky's `profilestyle`), drawn on the
 * person's profile page; and an account's colour, ours alone (the default
 * chat style's `color`), defaulting from the profile accent, else XEP-0392.
 */

const PAVEL = 'pavel@another.im';
/** The mock's contact with a published style (protocol/mock/profile-style.ts). */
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
        if (m === 'profilestyle' || (m === 'chats' && /style/.test(f))) sent.push([m, f, (a ?? {}) as Record<string, unknown>]);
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

describe('a profile style', () => {
    it('reads a get answer: accent, access and the wallpaper hash; nothing is no style', () => {
        expect(lookOf({})).toBeNull();
        expect(lookOf(null)).toBeNull();
        expect(lookOf({ accent: '#abcdef', wallpaper: { hash: 'h1', type: 'image/jpeg' } })).toEqual({
            accent: '#abcdef',
            access: '',
            wallpaper: 'h1',
            wallpaperType: 'image/jpeg',
        });
        expect(lookOf({ access: 'private' })?.access).toBe('private');
        // `background`: one of four; `image` only with a picture; out of the set it is not said.
        expect(lookOf({ background: 'plain' })).toMatchObject({ background: 'plain' });
        expect(lookOf({ background: 'image' })).toBeNull();
        expect(lookOf({ accent: '#abcdef', background: 'sparkly' })?.background).toBeUndefined();
        expect(lookOf({ background: 'image', wallpaper: { hash: 'h1' } })?.background).toBe('image');
    });

    it("asks a JID's style once, fetches the wallpaper once shown, and publishes only what changes", async () => {
        const { backend, store, sent } = await opened();
        const ps = profileStyles(store);
        expect(ps.look(ACCOUNT, NADIA)).toBeNull();
        await waitUntil(() => ps.look(ACCOUNT, NADIA) !== null);
        expect(ps.look(ACCOUNT, NADIA)).toMatchObject({ accent: '#f5a9d0', background: 'image' });
        ps.wallpaper(ACCOUNT, NADIA);
        await waitUntil(() => ps.wallpaper(ACCOUNT, NADIA).startsWith('data:image/svg+xml'));
        expect(sent.filter(([, f]) => f === 'get' && sent.length).length).toBeGreaterThan(0);
        expect(await ps.publish(ACCOUNT, { accent: '#f5a9d0', access: 'private' })).toBe(true);
        expect(sent.find(([, f]) => f === 'publish')![2]).toEqual({ acc: ACCOUNT, accent: '#f5a9d0', access: 'private' });
        await waitUntil(() => ps.look(ACCOUNT, ACCOUNT)?.access === 'private');
        expect(await ps.publish(ACCOUNT, { accent: 'red' })).toBe(false);
        expect(ps.error).toContain('accent');
        expect(ps.look(ACCOUNT, ACCOUNT)!.accent).toBe('#f5a9d0');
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

    it('is edited in Edit profile: accent, who sees it, wallpaper removed', async () => {
        const { backend, store, overlays, sent } = await opened();
        store.ui.open('profile-edit', { acc: ACCOUNT });
        const ed = await sheet(overlays, 'aim-profile-editor');
        await waitUntil(() => !!ed.shadowRoot!.querySelector('.pf-look'));
        const root = ed.shadowRoot!;
        root.querySelector<HTMLButtonElement>('.pf-look [data-accent="teal"]')!.click();
        await ed.updateComplete;
        // A second change at once waits for the first: none is lost.
        root.querySelector<HTMLButtonElement>('.look-access button[data-value="private"]')!.click();
        await waitUntil(() => profileStyles(store).look(ACCOUNT, ACCOUNT)?.accent === '#80cbc4');
        await waitUntil(() => profileStyles(store).look(ACCOUNT, ACCOUNT)?.access === 'private');
        expect(sent.filter(([, f]) => f === 'publish').map(([, , a]) => a)).toEqual([
            { acc: ACCOUNT, accent: '#80cbc4' },
            { acc: ACCOUNT, access: 'private' },
        ]);
        store.ui.closeAll();
        await backend.stop();
    });
});

describe("an account's colour", () => {
    it('normalises #rgb, and is the chosen colour, else the profile accent, else XEP-0392', async () => {
        expect(hexColour('#ABC')).toBe('#aabbcc');
        expect(hexColour('red')).toBeNull();
        const { backend, store } = await opened();
        // No choice, no profile style: the XEP-0392 colour once it has come.
        await waitUntil(() => accountColor(store, ACCOUNT) !== '');
        expect(accountColor(store, ACCOUNT)).toBe(store.colors.jid(ACCOUNT));
        await profileStyles(store).publish(ACCOUNT, { accent: '#f6d58e' });
        await waitUntil(() => accountColor(store, ACCOUNT) === '#f6d58e');
        expect(await setAccountColor(store, ACCOUNT, '#3d7fe6')).toBe('');
        expect(chosenAccountColor(store, ACCOUNT)).toBe('#3d7fe6');
        expect(accountColor(store, ACCOUNT)).toBe('#3d7fe6');
        // Never published: no profile style call carries it.
        expect(profileStyles(store).look(ACCOUNT, ACCOUNT)!.accent).toBe('#f6d58e');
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
        await store.api.chatSetStyle(ACCOUNT, { wallpaper: 'plain', accent: '#c5aef5' });
        await cs.refresh(ACCOUNT);
        expect(drawsChat(cs.own(ACCOUNT, null)!)).toBe(true);
        expect(cs.styleFor(ACCOUNT, { jid: PAVEL, groupchat: false })).toMatchObject({ source: 'account', wallpaper: 'plain', accent: '#2a9a52' });
        await cs.reset(ACCOUNT, null);
        expect(cs.own(ACCOUNT, null)).toEqual({ color: '#2a9a52' });
        expect(cs.styleFor(ACCOUNT, { jid: PAVEL, groupchat: false }).source).toBe('device');
        expect(chosenAccountColor(store, ACCOUNT)).toBe('#2a9a52');
        await backend.stop();
    });

    it("is picked on the account's page, Auto first", async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('account', { acc: ACCOUNT });
        const page = await sheet(overlays, 'aim-account-page');
        const card = page.shadowRoot!.querySelector('aim-account-color') as Lit;
        await card.updateComplete;
        const root = card.shadowRoot!;
        expect(root.querySelector('.colors button')!.getAttribute('data-color')).toBe('auto');
        expect(root.querySelector('[data-color="auto"]')!.getAttribute('aria-pressed')).toBe('true');
        root.querySelector<HTMLButtonElement>('[data-color="purple"]')!.click();
        await waitUntil(() => chosenAccountColor(store, ACCOUNT) === '#8259dd');
        await card.updateComplete;
        expect(root.querySelector('[data-color="purple"]')!.getAttribute('aria-pressed')).toBe('true');
        store.ui.closeAll();
        await backend.stop();
    });

    it("is named on the account's page beside its colour: the local part until a name is given, one line, kept with the colour, empty back to the default", async () => {
        const { backend, store, overlays, sent } = await opened();
        const local = ACCOUNT.split('@')[0]!;
        expect(accountLabel(store, ACCOUNT)).toBe(local);
        store.ui.open('account', { acc: ACCOUNT });
        const page = await sheet(overlays, 'aim-account-page');
        const card = page.shadowRoot!.querySelector('aim-account-color') as Lit;
        await card.updateComplete;
        const field = () => card.shadowRoot!.querySelector<HTMLInputElement>('.account-label input')!;
        expect(field().value).toBe('');
        expect(field().placeholder).toBe(local);
        field().value = '  Work   phone ';
        field().dispatchEvent(new Event('change'));
        await waitUntil(() => chosenAccountLabel(store, ACCOUNT) === 'Work phone');
        await card.updateComplete;
        expect(field().value).toBe('Work phone');
        expect(accountLabel(store, ACCOUNT)).toBe('Work phone');
        expect(sent.some(([, f, a]) => f === 'set_style' && a.label === 'Work phone' && !('jid' in a))).toBe(true);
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
