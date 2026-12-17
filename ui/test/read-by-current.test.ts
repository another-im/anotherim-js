// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { readers } from '../src/state/readers.js';
import { PRESENCE_BATCH_MS } from '../src/state/muc-room.js';
import { openReaders, readersOfRow, seenFaces, viewsHead } from '../src/views/room-views.js';
import { fakeBackend, flush } from './fake-transport.js';
import { privacyChoices } from '../src/state/privacy-choices.js';

/*
 * #160 (Android 0.9.0): a room message's "Read by" list showed the nick and
 * picture a member had when they read it; after they took another nick (or
 * picture), the list kept the old ones while the chat list and their card
 * had the new. The list now names each reader as who they are now: found by
 * occupant id or real JID among those in the room, their current nick and
 * `room/nick` picture, and moves with them while it is drawn.
 */

const ACC = 'ann@another.im';
const ROOM = 'tacky@conference.another.im';
const CHAT = { jid: `${ROOM}?join`, groupchat: true };

function msg(over: Partial<Message> = {}): Message {
    return {
        timestamp: 1000,
        from_jid: ACC,
        is_outgoing: true,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        server_status: '',
        remote_status: 'read',
        content: { type: 'text', body: 'hi' },
        ...over,
    };
}

const occupant = (nick: string, over: Record<string, unknown> = {}) => ({ nick, role: 'participant', caps: {}, present: true, ...over });

async function room() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    // The account's privacy status read: until then no reader is counted (fail private).
    await privacyChoices(store).refresh(ACC);
    readers(store).list(ACC, CHAT.jid);
    transport.answer('message', 'readers', [
        // Read as "reed", who is "Reed Richards" now.
        { reader: 'occ:id-reed', nick: 'reed', real_jid: '', timestamp: 3000, read_at: 0 },
        // Read as "mira" in a room that showed her address; "Mira K" now.
        { reader: 'jid:mira@example.org', nick: 'mira', real_jid: 'mira@example.org', timestamp: 2000, read_at: 0 },
        // Read as "kalev" and gone since; someone else holds "kalev" now.
        { reader: 'occ:id-kalev', nick: 'kalev', real_jid: 'kalev@example.org', timestamp: 2000, read_at: 0 },
        // Read as "tlasol" and gone since; nobody holds the nick.
        { reader: 'occ:id-tlasol', nick: 'tlasol', real_jid: '', timestamp: 1500, read_at: 0 },
    ]);
    await flush();
    return { store, transport };
}

describe('who read a room message, as who they are now (#160)', () => {
    it('names and faces each reader by the nick they have now, found by occupant id or real JID', async () => {
        const { store, transport } = await room();
        // Before the people are read: the marker's nicks, as before.
        expect(readersOfRow(store, ACC, CHAT, msg()).map((r) => r.nick)).toEqual(['reed', 'mira', 'kalev', 'tlasol']);
        transport.answer('muc', 'people', {
            people: [
                occupant('Reed Richards', { occupant_id: 'id-reed' }),
                occupant('Mira K', { jid: 'mira@example.org/phone' }),
                occupant('kalev', { occupant_id: 'id-other' }),
                occupant('ann', { occupant_id: 'id-ann', self: true }),
            ],
        });
        await flush();
        const list = readersOfRow(store, ACC, CHAT, msg());
        expect(list.map((r) => r.nick)).toEqual(['Reed Richards', 'Mira K', 'kalev', 'tlasol']);
        expect(seenFaces(ACC, CHAT.jid, list).map((f) => [f.name, f.jid])).toEqual([
            ['Reed Richards', `${ROOM}/Reed Richards`],
            ['Mira K', `${ROOM}/Mira K`],
            // Not the picture of whoever holds "kalev" now: the reader's own address's.
            ['kalev', 'kalev@example.org'],
            ['tlasol', `${ROOM}/tlasol`],
        ]);
        const head = viewsHead(store, ACC, CHAT, msg())!;
        expect(head.faces.map((f) => f.name)).toEqual(['Reed Richards', 'Mira K', 'kalev']);
        openReaders(store, ACC, CHAT.jid, list, { x: 0, y: 0 });
        const items = store.ui.state.menu!.items;
        expect(items.map((i) => [i.label, i.avatar?.jid])).toEqual([
            ['Reed Richards', `${ROOM}/Reed Richards`],
            ['Mira K', `${ROOM}/Mira K`],
            ['kalev', 'kalev@example.org'],
            ['tlasol', `${ROOM}/tlasol`],
        ]);
        // A tap opens the card of the member as they are now.
        items[0]!.run();
        const sheet = [...store.ui.state.sheets, ...store.ui.state.attached].find((x) => x.kind === 'contact-info')!;
        expect(sheet.props).toMatchObject({ acc: ACC, nick: 'Reed Richards', occupantId: 'id-reed' });
    });

    it('follows a nick change while drawn: the readers tell their listeners, the list has the new nick', async () => {
        const { store, transport } = await room();
        readersOfRow(store, ACC, CHAT, msg());
        transport.answer('muc', 'people', { people: [occupant('reed', { occupant_id: 'id-reed' })] });
        await flush();
        expect(readersOfRow(store, ACC, CHAT, msg())[0]!.nick).toBe('reed');
        let told = 0;
        readers(store).subscribe(() => told++);
        // The room says "reed" is now "Reed Richards": the old row goes, the new presence comes.
        transport.event('muc', 'NickChanged', { acc: ACC, jid: ROOM, oldNick: 'reed', newNick: 'Reed Richards' });
        transport.event('muc', 'Presence', { acc: ACC, jid: ROOM, nick: 'Reed Richards', occupant: occupant('Reed Richards', { occupant_id: 'id-reed' }) });
        // A burst's presences land together (PRESENCE_BATCH_MS).
        await new Promise((r) => setTimeout(r, PRESENCE_BATCH_MS + 10));
        await flush();
        expect(told).toBeGreaterThan(0);
        const now = readersOfRow(store, ACC, CHAT, msg())[0]!;
        expect(now.nick).toBe('Reed Richards');
        expect(seenFaces(ACC, CHAT.jid, [now])[0]!.jid).toBe(`${ROOM}/Reed Richards`);
        // A status line that moves no one's name tells nothing.
        told = 0;
        transport.event('muc', 'Presence', { acc: ACC, jid: ROOM, nick: 'Reed Richards', occupant: occupant('Reed Richards', { occupant_id: 'id-reed', show: 'away' }) });
        await new Promise((r) => setTimeout(r, PRESENCE_BATCH_MS + 10));
        await flush();
        expect(told).toBe(0);
    });
});
