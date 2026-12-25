// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry, Message } from '../src/protocol/model.js';
import { forwardedFrom } from '../src/state/forward.js';
import type { Store } from '../src/state/store.js';
import { clock } from '../src/views/format.js';
import { setLanguage } from '../src/i18n/index.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';

/*
 * The owner, 2026-12-03: a forward's header says "Forwarded from NAME,
 * DATE" as the iOS client does -- the person's name, not the bare JID,
 * when one is known, and the original's date as the app says dates.
 */

const ACC = 'ann@another.im';
const MIRA = 'mira@example.org';

/** A store as far as naming a person reads it: the chat rows, the active account's roster, no vCards. */
function store(o: { chats?: Partial<ChatEntry>[]; roster?: Array<{ jid: string; name: string }> } = {}): Store {
    return {
        state: { chats: o.chats ?? [], roster: o.roster ?? [], activeAccount: ACC },
        hasFeature: () => false,
    } as unknown as Store;
}

describe('who a forward names', () => {
    it("the roster's name, over the JID tacky stood in with", () => {
        const s = store({ roster: [{ jid: MIRA, name: 'Mira' }] });
        expect(forwardedFrom(s, ACC, { forward_from: MIRA, forward_author: MIRA }, {})).toBe('Mira');
        // ... and over a name the forwarder gave.
        expect(forwardedFrom(s, ACC, { forward_from: MIRA, forward_author: 'Mirabelle' }, {})).toBe('Mira');
    });

    it("a contact's chat row by its roster name", () => {
        const s = store({ chats: [{ jid: MIRA, name: 'Mira K', name_source: 'roster', source: 'roster', groupchat: false }] });
        expect(forwardedFrom(s, ACC, { forward_from: MIRA, forward_author: MIRA }, {})).toBe('Mira K');
    });

    it('the name the forward carried, else the bare JID', () => {
        expect(forwardedFrom(store(), ACC, { forward_from: MIRA, forward_author: 'Mirabelle' }, {})).toBe('Mirabelle');
        expect(forwardedFrom(store(), ACC, { forward_from: MIRA, forward_author: MIRA }, {})).toBe(MIRA);
        expect(forwardedFrom(store(), ACC, { forward_from: MIRA }, {})).toBe(MIRA);
    });

    it('one of ours without a name as the chat list calls them, not by the whole address', () => {
        const short = MIRA.split('@')[0]!;
        for (const name of ['', MIRA]) {
            const s = store({ chats: [{ jid: MIRA, name, groupchat: false }] });
            expect(forwardedFrom(s, ACC, { forward_from: MIRA, forward_author: MIRA }, {})).toBe(short);
        }
        expect(forwardedFrom(store({ roster: [{ jid: MIRA, name: '' }] }), ACC, { forward_from: MIRA, forward_author: MIRA }, {})).toBe(short);
        // A room of that address is not them.
        expect(forwardedFrom(store({ chats: [{ jid: MIRA, name: '', groupchat: true }] }), ACC, { forward_from: MIRA }, {})).toBe(MIRA);
    });

    it('our own words as "You", a room occupant by the nick', () => {
        expect(forwardedFrom(store(), ACC, { forward_from: ACC, forward_author: 'Ann' }, {})).toBe('You');
        expect(forwardedFrom(store(), ACC, { forward_from: 'tacky@conference.another.im/Kalev' }, {})).toBe('Kalev');
        expect(forwardedFrom(store(), ACC, { forward_from: 'tacky@conference.another.im/Kalev' }, { 'tacky@conference.another.im/Kalev': 'Kalev Tamm' })).toBe('Kalev Tamm');
    });

    it('a name alone, with no JID, as it came', () => {
        expect(forwardedFrom(store(), ACC, { forward_from: '', forward_author: 'Channel X' }, {})).toBe('Channel X');
    });
});

describe('the header line', () => {
    afterEach(() => {
        vi.useRealTimers();
        document.body.replaceChildren();
    });

    async function head(m: Partial<Message>, who = 'Mira'): Promise<HTMLElement> {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = { timestamp: 1000, from_jid: 'pavel@another.im', is_outgoing: false, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, content: { type: 'text', body: 'hi' }, ...m } as Message;
        el.forwardAuthor = who;
        document.body.appendChild(el);
        await el.updateComplete;
        return el.shadowRoot!.querySelector<HTMLElement>('.forwarded')!;
    }

    it('today: the name and the time', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(2026, 11, 3, 18, 0));
        const at = Math.floor(new Date(2026, 11, 3, 9, 14).getTime() / 1000);
        const h = await head({ forward_from: MIRA, forward_author: MIRA, forward_date: at });
        expect(h.textContent!.trim()).toBe(`Forwarded from Mira, ${clock(at * 1_000_000)}`);
        expect(h.getAttribute('title')).toBe(h.textContent!.trim());
    });

    it('an older date: the day, the month and the year', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(2026, 11, 3, 18, 0));
        const at = Math.floor(new Date(2024, 2, 12, 9, 14).getTime() / 1000);
        const h = await head({ forward_from: MIRA, forward_author: MIRA, forward_date: at });
        const line = h.textContent!.trim();
        expect(line).toMatch(/^Forwarded from Mira, /);
        expect(line).toContain('2024');
        expect(line).toContain('12');
        expect(line).toContain(clock(at * 1_000_000));
    });

    it('our forward keeps its way back to the original', async () => {
        const h = await head({ is_outgoing: true, forward_from: MIRA, forward_date: 1_700_000_000, forward_chat: MIRA, forward_timestamp: 77 });
        expect(h.matches('button.forwarded.linked')).toBe(true);
        expect(h.textContent!.trim()).toMatch(/^Forwarded from Mira, /);
        expect(h.getAttribute('title')).toContain('Go to the original message');
    });

    it("the author's picture before the name, gone with Avatars in forwarded messages off", async () => {
        const on = await head({ forward_from: MIRA, forward_author: MIRA });
        expect(on.querySelector('aim-avatar.fwd-face')).not.toBeNull();
        const el = (on.getRootNode() as ShadowRoot).host as AimMessageRow;
        el.noForwardFaces = true;
        await el.updateComplete;
        const off = el.shadowRoot!.querySelector<HTMLElement>('.forwarded')!;
        expect(off.querySelector('aim-avatar')).toBeNull();
        expect(off.textContent!.trim()).toBe('Forwarded from Mira');
    });

    it('the picture is hidden from a screen reader, and a room occupant takes the nick', async () => {
        const h = await head({ forward_from: 'tacky@conference.another.im/Kalev' }, 'Kalev');
        const face = h.querySelector('aim-avatar.fwd-face')!;
        expect(face.getAttribute('aria-hidden')).toBe('true');
        expect((face as unknown as { nick: string }).nick).toBe('Kalev');
    });

    it("another language's word order: the picture right before the name", async () => {
        await setLanguage('et');
        try {
            const h = await head({ forward_from: MIRA, forward_author: MIRA });
            expect(h.textContent!.trim()).toBe('Edastatud: Mira');
            const nodes = [...h.childNodes].filter((n) => n.nodeType === 1 || (n.nodeType === 3 && n.textContent!.trim() !== ''));
            const at = nodes.findIndex((n) => (n as Element).localName === 'aim-avatar');
            expect(nodes[at - 1]!.textContent!.trim()).toBe('Edastatud:');
            expect(nodes[at + 1]!.textContent!.trim()).toBe('Mira');
        } finally {
            await setLanguage('en');
        }
    });
});
