// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend, BackendError } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { MOCK_COVERS } from '../src/protocol/mock/sync.js';
import { Store } from '../src/state/store.js';
import { accountAppearance } from '../src/state/account-appearance.js';
import { putSharedPicture } from '../src/state/shared-picture.js';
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

describe("a cover an earlier version left on everyone's node (libtacky issue #194)", () => {
    const IMAGE = { data: '/9j/4AAQSkZJRg==', type: 'image/jpeg', width: 300, height: 100 };
    const LEFT = { acc: ACCOUNT, node: 'https://ns.another.im/shared/0/open', id: 'cover' };
    const SAID = 'Your cover is still visible to everyone. Set it again.';

    /** The changes on the wire in their order; `refusal` is the server's answer to taking the item from everyone's node. */
    async function wired(refusal?: { condition: string }) {
        const o = await opened();
        const calls: string[] = [];
        const wire = o.store.api.wire;
        const publish = wire.shared.publish.bind(wire.shared);
        vi.spyOn(wire.shared, 'publish').mockImplementation(((a: { audience: string }) => {
            calls.push(`publish ${a.audience}`);
            return publish(a as never);
        }) as never);
        const retract = wire.shared.retract.bind(wire.shared);
        vi.spyOn(wire.shared, 'retract').mockImplementation(((a: never) => {
            calls.push('retract');
            return retract(a);
        }) as never);
        const empty = vi.spyOn(wire.pubsub, 'retract').mockImplementation((async () => {
            calls.push('empty open');
            if (refusal) throw new BackendError('pubsub', 'retract', 'no', '', refusal.condition);
            return '';
        }) as never);
        return { ...o, c: covers(o.store), calls, empty, said: vi.spyOn(o.store.ui, 'toast') };
    }

    it('goes when a cover is published to the contacts, after it; not where libtacky takes it back itself, nor for everyone', async () => {
        const { store, backend, c, calls, empty, said } = await wired();
        expect(await c.publish(ACCOUNT, IMAGE)).toBe(true);
        expect(calls).toEqual(['publish presence', 'empty open']);
        expect(empty).toHaveBeenCalledWith(LEFT);
        calls.length = 0;
        await profileVisibility(store, ACCOUNT).set('public');
        await waitUntil(() => calls.length === 1);
        expect(await c.publish(ACCOUNT, IMAGE)).toBe(true);
        await c.reaudience(ACCOUNT, 'contacts');
        expect(calls).toEqual(['publish open', 'publish open', 'publish presence']);
        expect(said).not.toHaveBeenCalled();
        await backend.stop();
    });

    it('goes when the level is set to the contacts and ours stands there already, and before ours is removed', async () => {
        const { backend, c, calls } = await wired();
        await c.reaudience(ACCOUNT, 'contacts');
        expect(calls).toEqual(['empty open']);
        expect(await c.remove(ACCOUNT)).toBe(true);
        expect(calls).toEqual(['empty open', 'empty open', 'retract']);
        await backend.stop();
    });

    it('waits for the change before it: a cover chosen, or a level, while ours still moves', async () => {
        const { store, backend, c, calls } = await wired();
        await c.publish(ACCOUNT, IMAGE);
        calls.length = 0;
        const put = store.api.wire.shared.put_blob.bind(store.api.wire.shared);
        vi.spyOn(store.api.wire.shared, 'put_blob').mockImplementation((async (a: { audience: string }) => {
            calls.push(`bytes ${a.audience}`);
            await new Promise((r) => setTimeout(r, 20));
            return put(a as never);
        }) as never);
        const v = profileVisibility(store, ACCOUNT);
        await v.set('public');
        const chosen = c.publish(ACCOUNT, { ...IMAGE, data: '/9j/4AAQSkZJRh==' });
        await v.set('contacts');
        expect(await chosen).toBe(true);
        await waitUntil(() => calls.filter((x) => x === 'publish presence').length > 0 && calls.at(-1) !== 'bytes presence');
        await c.reaudience(ACCOUNT, 'contacts');
        // Each change's bytes and item stand together, and the last level's is where it ends.
        expect(calls.filter((x) => x.startsWith('publish')).at(-1)).toBe('publish presence');
        for (const [i, x] of calls.entries()) if (x.startsWith('bytes')) expect(calls[i + 1]).toBe(x.replace('bytes', 'publish'));
        await backend.stop();
    });

    it('none there is no failure', async () => {
        const { backend, c, said } = await wired({ condition: 'item-not-found' });
        expect(await c.publish(ACCOUNT, IMAGE)).toBe(true);
        expect(await c.remove(ACCOUNT)).toBe(true);
        expect(said).not.toHaveBeenCalled();
        await backend.stop();
    });

    it('is said when the server keeps it: published, moved; a removal then fails and ours stays', async () => {
        const { backend, c, calls, said } = await wired({ condition: 'internal-server-error' });
        expect(await c.publish(ACCOUNT, IMAGE)).toBe(true);
        await c.reaudience(ACCOUNT, 'contacts');
        expect(said.mock.calls.map(([w]) => w)).toEqual([SAID, SAID]);
        expect(await c.remove(ACCOUNT)).toBe(false);
        expect(c.error).not.toBe('');
        expect(calls).not.toContain('retract');
        expect(c.has(ACCOUNT, ACCOUNT)).toBe(true);
        await backend.stop();
    });
});

describe('an old copy the server keeps (TACKY SHARED OLD_COPY, libtacky issue #204)', () => {
    const IMAGE = { data: '/9j/4AAQSkZJRg==', type: 'image/jpeg', width: 300, height: 100 };
    const OTHER = { ...IMAGE, data: '/9j/4AAQSkZJRh==' };
    const EVERYONE = 'Your old cover is still visible to everyone. It will be removed later.';
    const CONTACTS = 'Your old cover is still visible to your contacts. It will be removed later.';

    /** A cover of ours for everyone (or the contacts), then a server that keeps old copies. */
    async function kept(level: 'public' | 'contacts') {
        const o = await opened();
        const c = covers(o.store);
        expect(await c.publish(ACCOUNT, IMAGE)).toBe(true);
        if (level === 'public') await c.reaudience(ACCOUNT, level);
        await o.backend.request('mock', 'sharedOldCopy', { acc: ACCOUNT });
        const toast = vi.spyOn(o.store.ui, 'toast');
        const empty = vi.spyOn(o.store.api.wire.pubsub, 'retract');
        const said = () => toast.mock.calls.map(([w]) => w);
        return { ...o, c, said, empty };
    }

    it('is said once when a new cover is for the contacts: that one stands, and nothing failed', async () => {
        const { backend, c, said, empty } = await kept('public');
        // The level as the profile has it: the contacts.
        expect(await c.publish(ACCOUNT, OTHER)).toBe(true);
        expect(said()).toEqual([EVERYONE]);
        expect(c.error).toBe('');
        expect(c.url(ACCOUNT, ACCOUNT)).toBe(`data:image/jpeg;base64,${OTHER.data}`);
        // libtacky asks for it again itself.
        expect(empty).not.toHaveBeenCalled();
        // And taken away at the next one: nothing to say.
        await backend.request('mock', 'sharedOldCopy', { acc: ACCOUNT, on: 0 });
        expect(await c.publish(ACCOUNT, IMAGE)).toBe(true);
        expect(said()).toHaveLength(1);
        await backend.stop();
    });

    it('is said once when a level hides the cover, not "Set it again"; one that shows it to everyone says nothing', async () => {
        const { backend, c, said } = await kept('public');
        await c.reaudience(ACCOUNT, 'contacts');
        expect(said()).toEqual([EVERYONE]);
        await backend.request('mock', 'sharedOldCopy', { acc: ACCOUNT, on: 0 });
        await c.publish(ACCOUNT, IMAGE);
        await backend.request('mock', 'sharedOldCopy', { acc: ACCOUNT });
        await c.reaudience(ACCOUNT, 'public');
        expect(said()).toHaveLength(1);
        await backend.stop();
    });

    it('names the contacts when the old one is theirs', async () => {
        const { store, backend, c, said } = await kept('contacts');
        vi.spyOn(store.api.wire.vcard, 'visibility').mockResolvedValue('public' as never);
        expect(await c.publish(ACCOUNT, OTHER)).toBe(true);
        expect(said()).toEqual([CONTACTS]);
        await backend.stop();
    });

    it.each(['no code', 'the code'])('a removal that leaves one is not done: the cover goes, and where it can be read is said (%s)', async (how) => {
        const { store, backend, c, said } = await kept('public');
        await c.publish(ACCOUNT, OTHER);
        if (how === 'the code') {
            const retract = store.api.wire.shared.retract.bind(store.api.wire.shared);
            vi.spyOn(store.api.wire.shared, 'retract').mockImplementation((async (a: never) => {
                await retract(a).catch(() => undefined);
                throw new BackendError('shared', 'retract', 'an old copy is left', 'TACKY SHARED OLD_COPY');
            }) as never);
        }
        expect(await c.remove(ACCOUNT)).toBe(false);
        expect(c.error).toBe(EVERYONE);
        expect(c.has(ACCOUNT, ACCOUNT)).toBe(false);
        // Of the publish alone.
        expect(said()).toEqual([EVERYONE]);
        await backend.stop();
    });

    it('a removal the server refused leaves the cover, and says why', async () => {
        const { store, backend, c } = await kept('contacts');
        vi.spyOn(store.api.wire.shared, 'retract').mockRejectedValue(new BackendError('shared', 'retract', 'Could not retract cover', '', 'forbidden'));
        expect(await c.remove(ACCOUNT)).toBe(false);
        expect(c.error).not.toBe('');
        expect(c.error).not.toContain('old cover');
        expect(c.has(ACCOUNT, ACCOUNT)).toBe(true);
        await backend.stop();
    });

    it('fails neither the appearance nor a sealed picture', async () => {
        const { store, backend } = await kept('contacts');
        const publish = store.api.wire.shared.publish.bind(store.api.wire.shared);
        vi.spyOn(store.api.wire.shared, 'publish').mockImplementation((async (a: never) => {
            await publish(a);
            throw new BackendError('shared', 'publish', 'the old item can still be read in presence', 'TACKY SHARED OLD_COPY');
        }) as never);
        const ap = accountAppearance(store);
        expect(await ap.setPublished(ACCOUNT, true)).toBe('');
        expect(ap.owed(ACCOUNT)).toBe(false);
        expect(await putSharedPicture(store.api, ACCOUNT, new Uint8Array([1, 2, 3]))).not.toBe('');
        await backend.stop();
    });
});

describe('a level the server refused (libtacky issue #193)', () => {
    it('leaves the level, says why, and leaves the cover where it is', async () => {
        const { store, backend, sent } = await opened();
        const v = profileVisibility(store, ACCOUNT);
        // A cover the mock's blobs take: its own is an SVG.
        await covers(store).publish(ACCOUNT, { data: '/9j/4AAQSkZJRg==', type: 'image/jpeg', width: 300, height: 100 });
        await v.set('public');
        await waitUntil(() => sent.filter(([, f]) => f === 'publish').length === 2);
        sent.length = 0;
        vi.spyOn(store.api.wire.vcard, 'set_visibility').mockRejectedValue(new BackendError('vcard', 'set_visibility', 'vcard set_visibility: urn:xmpp:avatar:data could not be changed: forbidden', '', 'forbidden'));
        expect(await v.set('contacts')).toBe(false);
        await new Promise((r) => setTimeout(r, 50));
        expect(v.level).toBe('public');
        expect(v.error).not.toBe('');
        expect(sent).toEqual([]);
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
