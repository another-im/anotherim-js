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
 * "Auto-download their files" (the user, 2026-11-22: "we should have an
 * option to whitelist a sender (basically we can virtually add them to
 * contacts)"): the switch in a person's menu and the list under Data and
 * storage's auto-download switch, over the mock's `file trust_sender`.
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

describe('Auto-download their files', () => {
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
        expect(item).toMatchObject({ label: 'Auto-download their files', icon: 'download', toggle: true, checked: false });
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

    it("lists the trusted under Data and storage's auto-download switch, each with Remove; none, no rows", async () => {
        const { store, overlays, acc } = await opened();
        const trust = trustedSenders(store);
        await trust.setTrusted(acc, { jid: STRANGER }, true);
        accountMenuItems(store, acc).find((i) => i.label === 'Settings')!.run();
        await overlays.updateComplete;
        const el = overlays.shadowRoot!.querySelector('aim-preferences') as HTMLElement & { updateComplete: Promise<unknown> };
        await el.updateComplete;
        const root = el.shadowRoot!;
        root.querySelector<HTMLButtonElement>(`.category[data-section="${sectionId('storage')}"]`)!.click();
        await el.updateComplete;
        const rows = () => [...root.querySelectorAll<HTMLButtonElement>('.attachments .trusted-sender')];
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(rows().map((r) => r.textContent!.replace(/\s+/g, ' ').trim())).toEqual([`${STRANGER} Remove`]);
        }, WAIT);
        // Under the switch, after its own row.
        const card = root.querySelector('.attachments')!;
        const order = [...card.querySelectorAll('.autofetch, .trusted-senders, .trusted-sender')].map((n) => n.classList[n.classList.length - 1]);
        expect(order[0]).toContain('autofetch');
        rows()[0]!.click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(rows()).toEqual([]);
            expect(root.querySelector('.trusted-senders')).toBeNull();
        }, WAIT);
        expect(trust.list(acc)).toEqual([]);
    });
});
