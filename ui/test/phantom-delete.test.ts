import { afterEach, describe, expect, it, vi } from 'vitest';
import { noSuchMessage, TackyApi } from '../src/protocol/api.js';
import type { Message } from '../src/protocol/model.js';
import { BackendNotices } from '../src/state/notices.js';
import type { Store } from '../src/state/store.js';
import { deleteLocally } from '../src/views/local-delete.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The red notice "no message y1raXD5cKjhpkUDLZ6QpFQ in
 * discuss@conference.another.im" over an unrelated 1:1 chat (0.9.3 on
 * Android, nothing deleted by the user). The chat view reads the room up to
 * its newest row on screen on its own (`chats view`, chat-screen.ts); a row
 * the store has no more made libtacky's RowArgs refuse it, and a refused
 * tell comes back as `error <Background>`, which BackendNotices shows red.
 * A read nobody asked for fails quietly now, a word about a row gone is no
 * notice, and a local delete of a row gone already is done.
 */

const ACC = 'ann@another.im';
const ROOM = 'discuss@conference.another.im';
const GONE = 'y1raXD5cKjhpkUDLZ6QpFQ';
const WHY = `no message ${GONE} in ${ROOM}`;

afterEach(() => vi.restoreAllMocks());

describe('the reads the page makes on its own', () => {
    it('go as calls, and a refused one is only logged', async () => {
        const { transport, backend } = await fakeBackend();
        const notices = new BackendNotices({ backend } as unknown as Store);
        const api = new TackyApi(backend);
        const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);

        api.chatView(ACC, ROOM, GONE);
        api.chatMarkRead(ACC, ROOM, GONE);
        const [, token] = transport.calls('chats', 'view')[0]!;
        expect(token).toBeTypeOf('number');
        transport.fail('chats', 'view', WHY);
        transport.fail('message', 'mark_own_read', WHY);
        transport.fail('message', 'mark_displayed', WHY);
        await flush();

        expect(notices.message).toBe('');
        expect(debug).toHaveBeenCalledTimes(3);
    });
});

describe('the red notice', () => {
    it('says nothing of a row gone, and still says what else went wrong', async () => {
        const { transport, backend } = await fakeBackend();
        const notices = new BackendNotices({ backend } as unknown as Store);
        vi.spyOn(console, 'debug').mockImplementation(() => undefined);

        transport.event('error', 'Background', { message: WHY, errorinfo: WHY });
        expect(notices.message).toBe('');

        transport.event('error', 'Background', { message: 'disk full' });
        expect(notices.message).toBe('Something went wrong');
        notices.dismiss();
    });

    it('knows libtacky\'s words for a row it has not', () => {
        expect(noSuchMessage(new Error(`chats.view: ${WHY}`))).toBe(true);
        expect(noSuchMessage(WHY)).toBe(true);
        expect(noSuchMessage(new Error('no message named: -id is required'))).toBe(false);
        expect(noSuchMessage(new Error('not connected'))).toBe(false);
    });
});

describe('Delete locally of a row gone already', () => {
    const row = (id: string, timestamp: number) => ({ id, timestamp, body: 'x', is_outgoing: true }) as unknown as Message;

    it('is done: the others still go, one by one, and nothing is said', async () => {
        const deleted: string[][] = [];
        const toast = vi.fn();
        vi.spyOn(console, 'debug').mockImplementation(() => undefined);
        const store = {
            api: {
                messageDelete: async (_acc: string, _chat: string, ids: string[]) => {
                    // libtacky before 1.3.x: all or none.
                    if (ids.includes(GONE)) throw new Error(`message.delete: ${WHY}`);
                    deleted.push(ids);
                    return String(ids.length);
                },
            },
            ui: { toast, confirm: async () => true },
        } as unknown as Store;

        await deleteLocally(store, ACC, [{ chat: ROOM, message: row(GONE, 1) }, { chat: ROOM, message: row('kept1', 2) }], { asked: true });

        expect(deleted).toEqual([['kept1']]);
        expect(toast).not.toHaveBeenCalled();
    });

    it('still says a real refusal', async () => {
        const toast = vi.fn();
        const store = {
            api: { messageDelete: async () => Promise.reject(new Error('message.delete: the store is locked')) },
            ui: { toast, confirm: async () => true },
        } as unknown as Store;
        await deleteLocally(store, ACC, [{ chat: ROOM, message: row('a', 1) }], { asked: true });
        expect(toast).toHaveBeenCalledTimes(1);
    });
});
