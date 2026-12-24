// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { trustedSenders } from '../src/state/trusted-senders.js';
import { autoDownloadItem } from '../src/views/trust-sender.js';
import { accountMenuItems } from '../src/views/account-menu.js';
import '../src/views/drawer.js';
import { sectionId } from '../src/views/preferences.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { WAIT } from './timing.js';

/*
 * "Always download files" (the user, 2026-11-22: "we should have an
 * option to whitelist a sender (basically we can virtually add them to
 * contacts)"; the owner, 2026-12-03: a person):
 * the switch in a person's menu and "Always download from" under Data and
 * storage's auto-download switch, a page of its own with Remove on each.
 */

const STRANGER = 'stranger@example.org';
const ROOM = 'tacky@conference.another.im';

async function opened() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.replaceChildren(overlays);
    await overlays.updateComplete;
    return { store, overlays, acc: store.state.activeAccount };
}

afterEach(() => document.body.replaceChildren());

describe('Always download files', () => {
    it('is offered for a stranger, not for a mutual contact or ourselves; picked, it trusts them and shows checked', async () => {
        const { store, acc } = await opened();
        const trust = trustedSenders(store);
        await trust.read(acc);
        expect(autoDownloadItem(store, acc, { jid: 'pavel@another.im' })).toBe(false);
        expect(autoDownloadItem(store, acc, { jid: acc })).toBe(false);
        // Reed sees our status, we do not see his: no mutual contact.
        const reed = autoDownloadItem(store, acc, { jid: 'reed@example.net' });
        expect(reed && reed.checked).toBe(false);
        const item = autoDownloadItem(store, acc, { jid: `${STRANGER}/phone` });
        expect(item).toMatchObject({ label: 'Always download files', icon: 'download', toggle: true, checked: false });
        if (!item) throw new Error('no item');
        item.run();
        await vi.waitFor(() => expect(trust.trusts(acc, { jid: STRANGER })).toBe(true), WAIT);
        expect(autoDownloadItem(store, acc, { jid: STRANGER })).toMatchObject({ checked: true });
        (autoDownloadItem(store, acc, { jid: STRANGER }) as { run: () => void }).run();
        await vi.waitFor(() => expect(trust.list(acc)).toEqual([]), WAIT);
    });

    it("keeps a room's occupant by the occupant id where the room shows no JID, and is not offered where it shows neither", async () => {
        const { store, acc } = await opened();
        const trust = trustedSenders(store);
        await trust.read(acc);
        expect(autoDownloadItem(store, acc, { jid: '', room: ROOM, occupantId: '' }, 'Kalev')).toBe(false);
        const item = autoDownloadItem(store, acc, { jid: '', room: ROOM, occupantId: 'occ-kalev' }, 'Kalev');
        if (!item) throw new Error('no item');
        item.run();
        await vi.waitFor(() => expect(trust.list(acc)).toEqual([{ jid: '', room: ROOM, occupant_id: 'occ-kalev', nick: 'Kalev' }]), WAIT);
        expect(trust.trusts(acc, { room: ROOM, occupantId: 'occ-kalev' })).toBe(true);
        expect(trust.trusts(acc, { room: 'other@conference.another.im', occupantId: 'occ-kalev' })).toBe(false);
    });

    it("opens the list from a row under Data and storage's auto-download switch, each with Remove; none, a short note", async () => {
        const { store, overlays, acc } = await opened();
        const trust = trustedSenders(store);
        await trust.setTrusted(acc, { jid: STRANGER }, true);
        // A room member kept by occupant id with no nick: "Room member", never the bare id (issue #219).
        await trust.setTrusted(acc, { room: ROOM, occupantId: 'occ-anonymous-1234' }, true);
        accountMenuItems(store, acc).find((i) => i.label === 'Settings')!.run();
        await overlays.updateComplete;
        const el = overlays.shadowRoot!.querySelector('aim-preferences') as HTMLElement & { updateComplete: Promise<unknown> };
        await el.updateComplete;
        const root = el.shadowRoot!;
        root.querySelector<HTMLButtonElement>(`.category[data-section="${sectionId('storage')}"]`)!.click();
        await el.updateComplete;
        // The row, after the switch in the Media card, names who is on the list.
        const link = () => root.querySelector<HTMLElement>('.attachments .trusted-open');
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(link()?.textContent).toContain(STRANGER);
        }, WAIT);
        const card = root.querySelector('.attachments')!;
        const order = [...card.querySelectorAll('.autofetch, .trusted-open')].map((n) => (n.classList.contains('autofetch') ? 'switch' : 'list'));
        expect(order).toEqual(['switch', 'list']);
        link()!.click();
        await el.updateComplete;
        const rows = () => [...root.querySelectorAll<HTMLButtonElement>('.trusted-senders .trusted-sender')];
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(rows().map((r) => r.textContent!.replace(/\s+/g, ' ').trim())).toEqual([
                `${STRANGER} Remove`,
                'Room member In tacky · occ-anon Remove',
            ]);
        }, WAIT);
        rows()[1]!.click();
        expect(root.querySelector('.trusted-senders')!.textContent).toContain('even with Auto-download off');
        rows()[0]!.click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(rows()).toEqual([]);
            expect(root.querySelector('.trusted-empty')).not.toBeNull();
        }, WAIT);
        expect(trust.list(acc)).toEqual([]);
    });

    it("shows whom an older version trusted on a card of its own: Allow puts them on the list, Remove all forgets the rest (issue #305)", async () => {
        const { store, overlays, acc } = await opened();
        const trust = trustedSenders(store);
        await trust.read(acc);
        for (const [i, jid] of [STRANGER, 'thief@example.org'].entries()) store.backend.notify('mock', 'syncRemote', { key: `autodl/${jid}`, value: JSON.stringify({ at: i }) });
        await vi.waitFor(() => expect(trust.older(acc)).toHaveLength(2), WAIT);
        accountMenuItems(store, acc).find((i) => i.label === 'Settings')!.run();
        await overlays.updateComplete;
        const el = overlays.shadowRoot!.querySelector('aim-preferences') as HTMLElement & { updateComplete: Promise<unknown> };
        await el.updateComplete;
        const root = el.shadowRoot!;
        root.querySelector<HTMLButtonElement>(`.category[data-section="${sectionId('storage')}"]`)!.click();
        await el.updateComplete;
        expect(root.querySelector('.trusted-open')!.textContent).toContain('Waiting for your choice');
        root.querySelector<HTMLElement>('.trusted-open')!.click();
        await el.updateComplete;
        const old = () => [...root.querySelectorAll<HTMLButtonElement>('.trusted-older .trusted-old')];
        expect(old().map((r) => r.textContent!.replace(/\s+/g, ' ').trim())).toEqual([`${STRANGER} Allow`, 'thief@example.org Allow']);
        old()[0]!.click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(old()).toHaveLength(1);
        }, WAIT);
        expect(root.querySelector('.trusted-senders .trusted-sender')!.textContent).toContain(STRANGER);
        root.querySelector<HTMLButtonElement>('.trusted-old-drop')!.click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(root.querySelector('.trusted-older')).toBeNull();
        }, WAIT);
        expect(trust.list(acc).map((e) => e.jid)).toEqual([STRANGER]);
    });
});
