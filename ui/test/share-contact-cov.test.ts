// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { AimShareContact } from '../src/views/sheets/share-contact.js';
import { shareable } from '../src/views/sheets/share-contact.js';
import { calls, overlaysFor, rig, sheetEl, shadow, type, until, type Rig } from './views2-cov-helpers.js';

/*
 * Sharing a contact's card: from the attach menu (a person of the roster
 * into this chat) and from a contact's page (this person into a chat
 * picked), both through message send_contact.
 */

const PAVEL = 'pavel@another.im';
const MIRA = 'mira@example.org';
const ROOM = 'tacky@conference.another.im';

afterEach(() => {
    document.body.innerHTML = '';
});

function refuseSends(r: Rig, why: string): () => void {
    const request = r.backend.request.bind(r.backend);
    r.backend.request = ((m: string, n: string, a?: never) =>
        n === 'send_contact' ? Promise.reject(new Error(why)) : request(m, n, a)) as typeof r.backend.request;
    return () => (r.backend.request = request);
}

async function opened(r: Rig, props: Record<string, unknown>) {
    const overlays = await overlaysFor(r.store);
    r.store.ui.open('share-contact', props);
    const el = await sheetEl<AimShareContact>(overlays, 'aim-share-contact');
    const root = await shadow(el);
    const picks = () => [...root.querySelectorAll<HTMLButtonElement>('button.pick')].map((b) => b.dataset.jid);
    const search = async (q: string) => {
        type(root.querySelector('input[type=search]'), q);
        await el.updateComplete;
    };
    return { overlays, el, root, picks, search };
}

describe('the roster people a card may name', () => {
    it('leaves out the chat itself and anything not a person, sorted by name', () => {
        const roster = [
            { jid: 'zed@x.org', name: '', subscription: 'both', approved: true, groups: [] },
            { jid: 'gateway.x.org', name: 'Gateway', subscription: 'both', approved: true, groups: [] },
            { jid: MIRA, name: 'Mira', subscription: 'both', approved: true, groups: [] },
            { jid: PAVEL, name: 'Pavel', subscription: 'both', approved: true, groups: [] },
        ] as never;
        expect(shareable(roster, '', PAVEL).map((r) => r.jid)).toEqual([MIRA, 'zed@x.org']);
        expect(shareable(roster, 'ZED', '').map((r) => r.jid)).toEqual(['zed@x.org']);
    });
});

describe('Share a contact, from the attach menu', () => {
    it('lists the roster but the chat, searches it, and a tap sends the card and closes', async () => {
        const r = await rig();
        const s = await opened(r, { jid: PAVEL });
        expect(s.root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Share a contact');
        expect(s.picks()).toContain(MIRA);
        expect(s.picks()).not.toContain(PAVEL);
        await s.search('mir');
        expect(s.picks()).toEqual([MIRA]);
        expect(s.root.querySelector('.l2')!.textContent).toBe(MIRA);
        await s.search('nobody at all');
        expect(s.picks()).toEqual([]);
        expect(s.root.querySelector('.caption')!.textContent).toBe('Nothing matches.');
        await s.search('mira');
        s.root.querySelector<HTMLButtonElement>('button.pick')!.click();
        await until(() => r.store.ui.state.sheets.length === 0);
        expect(r.store.ui.state.sheets).toEqual([]);
        expect(calls(r, 'message', 'send_contact')[0]!.a).toEqual({ acc: r.acc, jid: PAVEL, contact_jid: MIRA, name: 'Mira' });
        await r.stop();
    });

    it('a refused card stays open with the reason', async () => {
        const r = await rig();
        refuseSends(r, 'not delivered');
        const s = await opened(r, { jid: PAVEL });
        s.root.querySelector<HTMLButtonElement>(`button.pick[data-jid="${MIRA}"]`)!.click();
        await until(() => !!s.root.querySelector('.error'));
        expect(s.root.querySelector('[role=alert]')!.textContent).toBe('not delivered');
        expect(r.store.ui.state.sheets.length).toBe(1);
        await r.stop();
    });
});

describe("Share contact… from a contact's page", () => {
    it("lists the account's chats but theirs; a pick sends the card there, closes their page and opens the chat", async () => {
        const r = await rig();
        r.store.ui.open('contact-info', { acc: r.acc, jid: PAVEL });
        const s = await opened(r, { contact: PAVEL, name: 'Pavel' });
        expect(s.root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Share contact to…');
        expect(s.picks()).toContain(ROOM);
        expect(s.picks()).not.toContain(PAVEL);
        await s.search('zzz');
        expect(s.root.querySelector('.caption')!.textContent).toBe('Nothing matches.');
        await s.search('tacky');
        expect(s.picks()).toContain(ROOM);
        expect(s.picks().every((j) => j!.startsWith(ROOM))).toBe(true);
        s.root.querySelector<HTMLButtonElement>(`button.pick[data-jid="${ROOM}"]`)!.click();
        await until(() => r.store.state.openChat === ROOM);
        expect(r.store.state.openChat).toBe(ROOM);
        expect(r.store.ui.state.sheets).toEqual([]);
        expect(calls(r, 'message', 'send_contact')[0]!.a).toEqual({ acc: r.acc, jid: ROOM, contact_jid: PAVEL, name: 'Pavel' });
        await r.stop();
    });

    it('sends without a name when the page had none; a refusal stays with the reason', async () => {
        const r = await rig();
        const undo = refuseSends(r, 'room is closed');
        const s = await opened(r, { contact: PAVEL });
        s.root.querySelector<HTMLButtonElement>(`button.pick[data-jid="${ROOM}"]`)!.click();
        await until(() => !!s.root.querySelector('.error'));
        expect(s.root.querySelector('.error')!.textContent).toBe('room is closed');
        undo();
        s.root.querySelector<HTMLButtonElement>(`button.pick[data-jid="${MIRA}"]`)!.click();
        await until(() => r.store.ui.state.sheets.length === 0);
        expect(calls(r, 'message', 'send_contact').at(-1)!.a).toEqual({ acc: r.acc, jid: MIRA, contact_jid: PAVEL });
        await r.stop();
    });

    it('an account with no chats says so', async () => {
        const r = await rig();
        const s = await opened(r, { acc: 'nobody@example.org', contact: PAVEL });
        expect(s.picks()).toEqual([]);
        expect(s.root.querySelector('.caption')!.textContent).toBe('No conversations yet.');
        await r.stop();
    });
});
