// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { MOCK_COVERS } from '../src/protocol/mock/cover.js';
import { Store } from '../src/state/store.js';
import { covers } from '../src/state/covers.js';
import '../src/views/features.js';
import '../src/views/drawer.js';
import '../src/views/contact-info.js';
import '../src/views/profile-editor.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { waitUntil } from './timing.js';

/*
 * Profile covers (the user, 2026-11-23; libtacky's `cover`,
 * round-notes/b7/COVER-API.md): the picture behind the avatar and name, on
 * the drawer's head and a profile's, the account's colour while there is
 * none; set and removed from Edit profile.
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
        if (m === 'cover') sent.push([m, f, (a ?? {}) as Record<string, unknown>]);
        return request(m, f, a);
    });
    const notify = backend.notify.bind(backend);
    vi.spyOn(backend, 'notify').mockImplementation((m, f, a) => {
        if (m === 'cover') sent.push([m, f, (a ?? {}) as Record<string, unknown>]);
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
    it('marks a JID visible once, takes its <Update>, fetches the bytes once per hash, and draws nothing for one without', async () => {
        const { backend, store, sent } = await opened();
        const c = covers(store);
        expect(c.url(ACCOUNT, PAVEL)).toBe('');
        expect(c.url(ACCOUNT, PAVEL)).toBe('');
        expect(sent.filter(([, f]) => f === 'visible')).toEqual([['cover', 'visible', { acc: ACCOUNT, jid: PAVEL }]]);
        await waitUntil(() => c.url(ACCOUNT, PAVEL) !== '');
        expect(c.url(ACCOUNT, PAVEL)).toBe(svgUrl(MOCK_COVERS[PAVEL]));
        expect(sent.filter(([, f]) => f === 'data')).toHaveLength(1);
        c.url(ACCOUNT, MIRA);
        await new Promise((r) => setTimeout(r, 80));
        expect(c.url(ACCOUNT, MIRA)).toBe('');
        expect(c.has(ACCOUNT, MIRA)).toBe(false);
        document.body.replaceChildren();
        await backend.stop();
    });

    it('publishes ours and takes the new one from its <Update>; removes it; says a refusal', async () => {
        const { backend, store, sent } = await opened();
        const c = covers(store);
        c.url(ACCOUNT, ACCOUNT);
        await waitUntil(() => c.url(ACCOUNT, ACCOUNT) !== '');
        const image = { data: btoa('<svg xmlns="http://www.w3.org/2000/svg"/>'), type: 'image/svg+xml', width: 300, height: 100 };
        expect(await c.publish(ACCOUNT, image)).toBe(true);
        expect(sent.find(([, f]) => f === 'publish')![2]).toEqual({ acc: ACCOUNT, ...image });
        await waitUntil(() => c.url(ACCOUNT, ACCOUNT) === svgUrl(image.data));
        expect(await c.remove(ACCOUNT)).toBe(true);
        await waitUntil(() => !c.has(ACCOUNT, ACCOUNT));
        expect(c.url(ACCOUNT, ACCOUNT)).toBe('');
        expect(await c.publish(ACCOUNT, { ...image, data: 'A'.repeat(100_000) })).toBe(false);
        expect(c.error).toBe('The picture is too large to publish');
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
