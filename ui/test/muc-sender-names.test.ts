// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import { CHATS } from '../src/protocol/mock/fixtures.js';
import { authorOf } from '../src/state/authors.js';
import { Store } from '../src/state/store.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import { fakeBackend } from './fake-transport.js';

/*
 * The user, 2026-10-21: in our members-only, non-anonymous, OMEMO room
 * (ejabberd) others' bubbles had a face but no name over the text, where
 * xsf@muc.xmpp.org (public, semi-anonymous, crowded) had one on every
 * bubble. The name came only from `author get`, whose map knows the room's
 * present occupants and the senders stored when it was built: in a room of
 * five whose members are mostly away, the archive's rows from absent
 * occupants were never in it, and the row drew no name. Every room message
 * from someone else names its sender, whatever the map holds.
 */

const ACC = 'ann@another.im';
const ROOM_CHAT = CHATS[1]!; // tacky@conference.another.im?join, a groupchat
const ROOM = 'tacky@conference.another.im';

function row(ts: number, over: Partial<Message> = {}): Message {
    return {
        timestamp: ts,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: `m${ts}` },
        ...over,
    };
}

const ts0 = Date.UTC(2026, 9, 21, 20) * 1000;

async function mounted(names: Record<string, string>, messages: Message[]) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const el = document.createElement('aim-chat-view');
    document.body.appendChild(el);
    el.store = store;
    el.acc = ACC;
    el.chat = ROOM_CHAT;
    el.messages = messages;
    await el.updateComplete;
    // `author get` answers with the map tacky has: here only who is present.
    transport.answer('author', 'get', names);
    await new Promise((r) => setTimeout(r, 0));
    el.requestUpdate();
    await el.updateComplete;
    const rows = [...el.shadowRoot!.querySelectorAll('aim-message-row')];
    await Promise.all(rows.map((r) => r.updateComplete));
    return { el, rows };
}

const nickLine = (r: Element) => r.shadowRoot!.querySelector('.nick')?.textContent ?? null;

describe('a room message names its sender', () => {
    it('by the nick of room/nick when the author map has no entry for it (non-anonymous, OMEMO, from the archive)', async () => {
        const { rows } = await mounted({ [`${ROOM}/ann`]: 'ann' }, [
            row(ts0, { from_jid: `${ROOM}/tim`, encryption: 'omemo', occupant_id: 'occ-tim' } as Partial<Message>),
            row(ts0 + 1, { from_jid: `${ROOM}/Тимур`, encryption: 'omemo' } as Partial<Message>),
        ]);
        expect(rows.map(nickLine)).toEqual(['tim', 'Тимур']);
    });

    it("keeps the map's name where it has one", async () => {
        const { rows } = await mounted({ [`${ROOM}/tim`]: 'Tim B.' }, [row(ts0, { from_jid: `${ROOM}/tim` })]);
        expect(rows.map(nickLine)).toEqual(['Tim B.']);
    });

    it("opens the sender's occupant card from the face, by the nick", async () => {
        const { rows } = await mounted({}, [
            row(ts0, { from_jid: `${ROOM}/tim`, occupant_id: 'occ-tim', encryption: 'omemo' } as Partial<Message>),
        ]);
        const asked: Array<{ nick: string; occupantId: string }> = [];
        rows[0]!.addEventListener('open-occupant', (e) => asked.push((e as CustomEvent).detail));
        const face = rows[0]!.shadowRoot!.querySelector<HTMLButtonElement>('button.face')!;
        expect(face.title).toBe('tim');
        face.click();
        expect(asked).toEqual([{ nick: 'tim', occupantId: 'occ-tim' }]);
    });
});

describe('authorOf', () => {
    it("is the map's name, else the row's nick, else the resource, else the JID's local part", () => {
        expect(authorOf({ 'r@m/a': 'Ann' }, 'r@m/a')).toBe('Ann');
        expect(authorOf({}, 'r@m/a', 'nick')).toBe('nick');
        expect(authorOf({}, 'r@m/a')).toBe('a');
        expect(authorOf({}, 'r@m')).toBe('r');
        expect(authorOf({}, 'r@m/')).toBe('r');
        expect(authorOf({}, 'm')).toBe('m');
        expect(authorOf({}, '')).toBe('');
    });
});
