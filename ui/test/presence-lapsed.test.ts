// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatEntry, Message } from '../src/protocol/model.js';
import { AWAY_MS } from '../src/state/idle.js';
import { presenceDot } from '../src/state/presence-dot.js';
import type { Store } from '../src/state/store.js';
import '../src/views/chat-list.js';
import '../src/views/contact-info.js';
import type { AimContactInfo } from '../src/views/contact-info.js';
import { flush } from './fake-transport.js';
import { chatRow, seededStore } from './seeded-store.js';

/*
 * The owner, 2026-12-14, of owl@another.im: an orange extended-away dot in
 * the chat list and "Last seen 8 Dec, 11:57" in orange on the contact page,
 * Devices listing only an old desktop session ("another.im (Js) ... was
 * seen 8 Dec at 11:57"), while owl was writing from his iPhone, which wakes
 * for a push and holds no presence of its own: "don't confuse xa with
 * 'offline but here and receiving push': they must be different colours."
 *
 * Nothing on the wire tells a contact's push registration or hibernated
 * session apart (XEP-0357 is between a client and its own server, XEP-0198
 * hibernation keeps the presence as it was), so there are two looks: a
 * presence that says extended away is orange, and an online presence idle
 * for a day or more is drawn offline -- no dot, "Last seen <date>" in the
 * dim words. A message of theirs newer than the idle time brings it
 * forward.
 */

const ACC = 'ann@another.im';
const OWL = 'owl@another.im';
const XA = 'xa@another.im';
const DAY = AWAY_MS;
const ago = (ms: number) => (Date.now() - ms) * 1000;

function msg(timestamp: number, is_outgoing = false): Message {
    return { timestamp, is_outgoing, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {} } as Message;
}

/** owl: an online presence the server still holds from a desktop session idle for six days. */
const owl = (over: Partial<ChatEntry> = {}) =>
    chatRow({ jid: OWL, name: 'owl', source: 'roster', subscription: 'both', presence: 'available', idle_since: ago(6 * DAY), last_activity: 2, ...over });

afterEach(() => {
    document.body.innerHTML = '';
});

async function listDot(store: Store, jid: string) {
    const list = document.createElement('aim-chat-list') as HTMLElement & { store: Store; acc: string; chats: unknown; updateComplete: Promise<unknown> };
    Object.assign(list, { store, acc: ACC, chats: store.state.chats });
    document.body.appendChild(list);
    await list.updateComplete;
    const face = [...list.shadowRoot!.querySelectorAll('.face')].find((f) => (f.querySelector('aim-avatar') as { jid?: string } | null)?.jid === jid);
    const dot = face?.querySelector('.dot');
    list.remove();
    return dot ? dot.className.replace(/\s+/g, ' ').trim() : null;
}

async function contactLine(row: ChatEntry) {
    const { transport, store } = await seededStore({ [ACC]: [row] });
    const el = document.createElement('aim-contact-info') as AimContactInfo;
    Object.assign(el, { store, acc: ACC, jid: row.jid });
    document.body.appendChild(el);
    await el.updateComplete;
    transport.answer('presence', 'resources', {
        WfmAWvOtb4: { show: row.presence ?? '', status: '', priority: 0, idle_since: row.idle_since ?? 0, client_form: 'pc', client: { name: 'another.im (Js)' } },
    });
    for (let i = 0; i < 3; i++) await flush();
    await el.updateComplete;
    const l = el.shadowRoot!.querySelector<HTMLElement>('.head .status-line')!;
    const dot = el.shadowRoot!.querySelector<HTMLElement>('.head .name .presence-dot');
    return { text: l.textContent!.trim(), dot: dot?.style.getPropertyValue('--tone') ?? null, tone: [...l.classList].find((c) => c.startsWith('tone-')) ?? '' };
}

describe("owl's case: a held presence idle for days is offline, not extended away", () => {
    it('the chat list draws no dot for owl, and the orange one for a contact who says extended away', async () => {
        const { store } = await seededStore({ [ACC]: [owl(), chatRow({ jid: XA, name: 'Xan', presence: 'xa', last_activity: 1 })] });
        expect(presenceDot(store, ACC, OWL, { presence: 'available', idle_since: ago(6 * DAY) })).toBeNull();
        expect(await listDot(store, OWL)).toBeNull();
        expect(await listDot(store, XA)).toBe('dot dot--xa');
    });

    it('the last known presence kept over a reconnect (stale) is no orange dot either', async () => {
        const { store } = await seededStore({ [ACC]: [owl({ presence_stale: true })] });
        expect(presenceDot(store, ACC, OWL, { presence: 'available', idle_since: ago(6 * DAY), presence_stale: true })).toBeNull();
        expect(await listDot(store, OWL)).toBeNull();
    });

    it('the contact page says "Last seen <date>" in the dim words, the grey dot, not orange', async () => {
        const p = await contactLine(owl());
        expect(p.text).toMatch(/^Last seen \S/);
        expect(p.text).not.toBe('Last seen recently');
        expect(p.tone).toBe('');
        expect(p.dot).toBe('var(--text-dim)');
    });

    it('a message from owl newer than the held idle time brings him forward: online now, away after a while', async () => {
        const { store } = await seededStore({ [ACC]: [owl()] });
        const now = presenceDot(store, ACC, OWL, { presence: 'available', idle_since: ago(6 * DAY), last_message: msg(ago(60_000)) });
        expect(now?.tone).toBe('good');
        const later = presenceDot(store, ACC, OWL, { presence: 'available', idle_since: ago(6 * DAY), last_message: msg(ago(3 * 3600_000)) });
        expect(later?.tone).toBe('busy');
        // Our own message says nothing of owl.
        expect(presenceDot(store, ACC, OWL, { presence: 'available', idle_since: ago(6 * DAY), last_message: msg(ago(60_000), true) })).toBeNull();
        const page = await contactLine(owl({ last_message: msg(ago(60_000)) }));
        expect([page.text, page.tone]).toEqual(['Online', 'tone-good']);
    });
});
