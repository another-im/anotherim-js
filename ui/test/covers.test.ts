// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { MOCK_COVERS } from '../src/protocol/mock/sync.js';
import { Store } from '../src/state/store.js';
import { coverAudience, covers } from '../src/state/covers.js';
import { profileVisibility } from '../src/state/profile-visibility.js';
import { profileStyles } from '../src/state/profile-styles.js';
import '../src/views/features.js';
import '../src/views/drawer.js';
import '../src/views/contact-info.js';
import '../src/views/profile-editor.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { waitUntil } from './timing.js';

/*
 * Profile covers (the user, 2026-11-23; the shared item `cover`, libtacky's
 * `shared`): the picture behind the avatar and name, on the drawer's head
 * and a profile's, the account's colour while there is none; set and
 * removed from Edit profile, to the audience the profile's visibility gives.
 */

const PAVEL = 'pavel@another.im';
const MIRA = 'mira@example.org';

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
        if (m === 'shared') sent.push([m, f, (a ?? {}) as Record<string, unknown>]);
        return request(m, f, a);
    });
    const notify = backend.notify.bind(backend);
    vi.spyOn(backend, 'notify').mockImplementation((m, f, a) => {
        if (m === 'shared') sent.push([m, f, (a ?? {}) as Record<string, unknown>]);
        return notify(m, f, a);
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

const svgUrl = (b64: string) => `data:image/svg+xml;base64,${b64}`;

describe('the covers', () => {
    it('asks a JID\'s item and marks it visible once, fetches the bytes once per hash, and draws nothing for one without', async () => {
        const { backend, store, sent } = await opened();
        const c = covers(store);
        expect(c.url(ACCOUNT, PAVEL)).toBe('');
        expect(c.url(ACCOUNT, PAVEL)).toBe('');
        expect(sent.filter(([, f]) => f === 'visible')).toEqual([['shared', 'visible', { acc: ACCOUNT, jid: PAVEL }]]);
        expect(sent.filter(([, f, a]) => f === 'get' && a.jid === PAVEL)).toEqual([['shared', 'get', { acc: ACCOUNT, jid: PAVEL, key: 'cover' }]]);
        await waitUntil(() => c.url(ACCOUNT, PAVEL) !== '');
        expect(c.url(ACCOUNT, PAVEL)).toBe(svgUrl(MOCK_COVERS[PAVEL]));
        expect(sent.filter(([, f]) => f === 'blob')).toHaveLength(1);
        c.url(ACCOUNT, MIRA);
        await new Promise((r) => setTimeout(r, 80));
        expect(c.url(ACCOUNT, MIRA)).toBe('');
        expect(c.has(ACCOUNT, MIRA)).toBe(false);
        document.body.replaceChildren();
        await backend.stop();
    });

    it('with "Show profile styles" off draws and asks no one\'s cover, style or picture but our own, and on again does', async () => {
        const { backend, store, sent } = await opened();
        const c = covers(store);
        store.settings.set('profile_styles', '0');
        expect(store.avatars.decor).toBe(false);
        let redrawn = 0;
        c.subscribe(() => redrawn++);
        expect(c.url(ACCOUNT, PAVEL)).toBe('');
        expect(c.has(ACCOUNT, PAVEL)).toBe(false);
        expect(profileStyles(store).look(ACCOUNT, PAVEL)).toBeNull();
        expect(profileStyles(store).wallpaper(ACCOUNT, PAVEL)).toBe('');
        expect(store.avatars.src(ACCOUNT, PAVEL)).toBe('');
        await new Promise((r) => setTimeout(r, 40));
        expect(sent.filter(([, , a]) => a.jid === PAVEL)).toEqual([]);
        // Our own still.
        c.url(ACCOUNT, ACCOUNT);
        await waitUntil(() => sent.some(([, f, a]) => f === 'get' && a.jid === ACCOUNT));
        store.settings.set('profile_styles', '1');
        expect(redrawn).toBeGreaterThan(0);
        expect(store.avatars.decor).toBe(true);
        await waitUntil(() => c.url(ACCOUNT, PAVEL) !== '');
        document.body.replaceChildren();
        await backend.stop();
    });

    it('publishes ours (the blob, then the item naming it) and draws it at once; removes it; says a refusal', async () => {
        const { backend, store, sent } = await opened();
        const c = covers(store);
        c.url(ACCOUNT, ACCOUNT);
        await waitUntil(() => c.url(ACCOUNT, ACCOUNT) !== '');
        const image = { data: '/9j/4AAQSkZJRg==', type: 'image/jpeg', width: 300, height: 100 };
        expect(await c.publish(ACCOUNT, image)).toBe(true);
        // The profile is for contacts (the mock's): the audience is presence.
        expect(sent.find(([, f]) => f === 'put_blob')![2]).toEqual({ acc: ACCOUNT, audience: 'presence', data: image.data, type: 'image/jpeg' });
        const pub = sent.find(([, f]) => f === 'publish')![2];
        const hash = (pub.blobs as string[])[0]!;
        expect(pub).toEqual({ acc: ACCOUNT, key: 'cover', audience: 'presence', value: JSON.stringify({ image: hash, width: 300, height: 100 }), blobs: [hash] });
        expect(c.url(ACCOUNT, ACCOUNT)).toBe(`data:image/jpeg;base64,${image.data}`);
        expect(await c.remove(ACCOUNT)).toBe(true);
        expect(sent.find(([, f]) => f === 'retract')![2]).toEqual({ acc: ACCOUNT, key: 'cover' });
        expect(c.has(ACCOUNT, ACCOUNT)).toBe(false);
        expect(c.url(ACCOUNT, ACCOUNT)).toBe('');
        expect(await c.publish(ACCOUNT, { ...image, data: 'A'.repeat(100_000) })).toBe(false);
        expect(c.error).toMatch(/too large/);
        document.body.replaceChildren();
        await backend.stop();
    });

    it('goes to the audience the profile visibility gives, and moves with it', async () => {
        expect([coverAudience('contacts'), coverAudience('basic'), coverAudience('public'), coverAudience('')]).toEqual(['presence', 'open', 'open', 'presence']);
        const { backend, store, sent } = await opened();
        const c = covers(store);
        expect(await c.publish(ACCOUNT, { data: '/9j/4AAQSkZJRg==', type: 'image/jpeg', width: 300, height: 100 })).toBe(true);
        expect(sent.filter(([, f]) => f === 'publish').map(([, , a]) => a.audience)).toEqual(['presence']);
        expect(await profileVisibility(store, ACCOUNT).set('basic')).toBe(true);
        await waitUntil(() => sent.filter(([, f]) => f === 'publish').length === 2);
        expect(sent.filter(([, f]) => f === 'put_blob').at(-1)![2]).toMatchObject({ audience: 'open', data: '/9j/4AAQSkZJRg==' });
        expect(sent.filter(([, f]) => f === 'publish').at(-1)![2]).toMatchObject({ key: 'cover', audience: 'open' });
        // Public too: anyone already, nothing moves.
        expect(await profileVisibility(store, ACCOUNT).set('public')).toBe(true);
        await new Promise((r) => setTimeout(r, 50));
        expect(sent.filter(([, f]) => f === 'publish')).toHaveLength(2);
        document.body.replaceChildren();
        await backend.stop();
    });
});

describe('a cover of before libtacky 1.3 (R8 review D6)', () => {
    it('past the blob cap (72 KiB, 128 before) is made to fit when it moves to another audience, not refused and lost', async () => {
        const { backend, store, sent } = await opened();
        const c = covers(store);
        const big = 'A'.repeat(120_000);
        const hash = 'b'.repeat(64);
        // seedShared puts the mock's own covers in at the first ask: asked first, then ours put over it.
        await backend.request('shared', 'get', { acc: ACCOUNT, jid: ACCOUNT, key: 'cover' });
        await backend.request('mock', 'sharedSeed', {
            acc: ACCOUNT,
            jid: ACCOUNT,
            key: 'cover',
            audience: 'presence',
            value: JSON.stringify({ image: hash, width: 1200, height: 400 }),
            blobs: [{ hash, data: big, type: 'image/jpeg' }],
        });
        const made: number[] = [];
        c.setEncoder(async (file) => {
            made.push(file.size);
            return { data: '/9j/4AAQSkZJRg==', type: 'image/jpeg', width: 900, height: 300 };
        });
        await c.reaudience(ACCOUNT, 'basic');
        expect(made).toEqual([90_000]);
        expect(sent.filter(([, f]) => f === 'put_blob').at(-1)![2]).toEqual({ acc: ACCOUNT, audience: 'open', data: '/9j/4AAQSkZJRg==', type: 'image/jpeg' });
        const pub = sent.filter(([, f]) => f === 'publish').at(-1)![2];
        expect(pub).toMatchObject({ key: 'cover', audience: 'open' });
        expect(JSON.parse(String(pub.value))).toMatchObject({ width: 900, height: 300 });
        document.body.replaceChildren();
        await backend.stop();
    });

    it('says when a cover that was to be hidden still stands for everyone', async () => {
        const { backend, store } = await opened();
        const c = covers(store);
        const said = vi.spyOn(store.ui, 'toast');
        const item = (audience: string) => ({ audience, value: JSON.stringify({ image: 'ab'.repeat(32), width: 9, height: 3 }), blobs: [] });
        const get = vi.spyOn(store.api.wire.shared, 'get');
        vi.spyOn(store.api.wire.shared, 'blob').mockRejectedValue(new Error('offline'));
        get.mockResolvedValue(item('presence') as never);
        await c.reaudience(ACCOUNT, 'basic');
        expect(said).not.toHaveBeenCalled();
        get.mockResolvedValue(item('open') as never);
        await c.reaudience(ACCOUNT, 'contacts');
        expect(said.mock.calls.map(([w]) => w)).toEqual(['Your cover is still visible to everyone. Set it again.']);
        document.body.replaceChildren();
        await backend.stop();
    });
});

describe('where a cover is drawn', () => {
    it("on the drawer's head, ours", async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('drawer');
        const drawer = await sheet(overlays, 'aim-drawer');
        await waitUntil(() => (drawer.shadowRoot!.querySelector<HTMLElement>('.head')?.getAttribute('style') ?? '').includes('--cover'));
        const head = drawer.shadowRoot!.querySelector<HTMLElement>('.head')!;
        expect(head.classList.contains('has-cover')).toBe(true);
        expect(head.getAttribute('style')).toContain(svgUrl(MOCK_COVERS[ACCOUNT]));
        store.ui.closeAll();
        document.body.replaceChildren();
        await backend.stop();
    });

    it("on a contact's profile, behind the picture; their colour while they have none", async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('contact-info', { acc: ACCOUNT, jid: PAVEL });
        const ci = await sheet(overlays, 'aim-contact-info');
        await waitUntil(() => !!ci.shadowRoot!.querySelector('.head .cover.has-cover'));
        expect(ci.shadowRoot!.querySelector('.head')!.classList.contains('with-cover')).toBe(true);
        store.ui.closeAll();
        store.ui.open('contact-info', { acc: ACCOUNT, jid: MIRA });
        const other = await sheet(overlays, 'aim-contact-info');
        await waitUntil(() => (other.shadowRoot!.querySelector<HTMLElement>('.head .cover')?.getAttribute('style') ?? '').includes('--tint'));
        expect(other.shadowRoot!.querySelector('.head .cover.has-cover')).toBeNull();
        store.ui.closeAll();
        document.body.replaceChildren();
        await backend.stop();
    });

    it('in Edit profile, with Choose a cover… and Remove cover, which takes it away', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('profile-edit', { acc: ACCOUNT });
        const ed = await sheet(overlays, 'aim-profile-editor');
        await waitUntil(() => !!ed.shadowRoot!.querySelector('.pf-cover .remove-cover'));
        const root = ed.shadowRoot!;
        expect(root.querySelector('.pf-cover .set-cover')!.textContent!.trim()).toBe('Choose a cover…');
        expect(root.querySelector('.pf-cover')).toBe(root.querySelector('.settings > *'));
        root.querySelector<HTMLButtonElement>('.pf-cover .remove-cover')!.click();
        await waitUntil(() => !covers(store).has(ACCOUNT, ACCOUNT));
        await ed.updateComplete;
        expect(root.querySelector('.pf-cover .remove-cover')).toBeNull();
        expect(root.querySelector<HTMLElement>('.cover-preview')!.getAttribute('style') ?? '').not.toContain('--cover');
        store.ui.closeAll();
        document.body.replaceChildren();
        await backend.stop();
    });
});
