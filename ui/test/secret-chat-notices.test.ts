import { describe, expect, it, vi } from 'vitest';
import { mtprotoChat, summaryOf } from '../src/push/envelope.js';
import { MTPROTO_NUDGE, notice } from '../src/push/notice.js';
import { Notifications, keyFor, type Alert, type Notifier } from '../src/state/notifications.js';
import { chatRow, seededStore } from './seeded-store.js';
import { flush } from './fake-transport.js';

/*
 * A Telegram secret chat's notices (the owner, 2026-11-28: a push for a
 * message in a secret chat, tapped, opened the ordinary chat with that
 * person). The gateway's offline nudge comes from the contact's bare JID, so
 * mod_apush names the contact; its id `e2e-<chat id>-<ms>` says which secret
 * chat. The push, the live notice and the tap all go to the secret chat's own
 * row, `<peer>@<gateway>/e2e-<id>`, kept apart from the contact's chat.
 */

const ANN = 'ann@another.im';
const PEER = '+15550100@tg.another.im';
const SECRET = `${PEER}/e2e-424242`;

class Recorder implements Notifier {
    shown: Array<[string, Alert]> = [];
    withdrawn: string[] = [];
    ready() {
        return true;
    }
    show(key: string, a: Alert) {
        this.shown.push([key, a]);
    }
    withdraw(key: string) {
        this.withdrawn.push(key);
    }
}

async function wired() {
    const seeded = await seededStore({
        [ANN]: [chatRow({ jid: PEER, name: 'Bob' }), chatRow({ jid: SECRET, name: 'Bob', kind: 'mtproto', peer: PEER })],
    });
    const n = new Recorder();
    const notifications = new Notifications(seeded.store, n, () => false);
    return { ...seeded, n, notifications };
}

describe('a Telegram secret chat push', () => {
    it("names the secret chat, not the contact's chat, by the nudge's id", () => {
        const s = summaryOf(`{"v":2,"kind":"message","account":"${ANN}","chat":"${PEER}","name":"Bob","count":1,"id":"e2e-424242-1764300000000"}`);
        expect(s).toMatchObject({ sender: SECRET, mtproto: true, name: 'Bob' });
        // an ordinary message from the same contact stays the contact's
        expect(summaryOf(`{"v":2,"kind":"message","chat":"${PEER}","count":1,"id":"m1"}`)).toEqual({ sender: PEER, count: 1, kind: 'message' });
        // a call or a read keeps its chat whatever its id
        expect(summaryOf(`{"v":2,"kind":"call","chat":"${PEER}","id":"e2e-1-2"}`).sender).toBe(PEER);
        expect(summaryOf(`{"v":2,"kind":"read","chat":"${PEER}","id":"e2e-1-2"}`).sender).toBe(PEER);
        expect(mtprotoChat(PEER, 'e2e--17-5')).toBe(`${PEER}/e2e--17`);
        for (const [sender, id] of [
            [PEER, 'e2e-12'],
            [PEER, 'e2e-x-5'],
            [PEER, ''],
            ['lobby@rooms.example.net/e2e-1', 'e2e-1-2'],
            ['', 'e2e-1-2'],
        ] as const)
            expect(mtprotoChat(sender, id)).toBeNull();
    });

    it("says it came in the secret chat, under the secret chat's key", () => {
        const summary = summaryOf(`{"v":2,"kind":"message","chat":"${PEER}","name":"Bob","count":2,"id":"e2e-424242-1"}`);
        const { title, options } = notice({ kind: 'message' }, { acc: ANN }, summary);
        expect(title).toBe('Bob');
        expect(options.body).toBe(MTPROTO_NUDGE);
        expect(options.tag).toBe(keyFor(ANN, SECRET));
        expect(options.tag).not.toBe(keyFor(ANN, PEER));
        expect(options.data).toEqual({ acc: ANN, jid: SECRET });
    });
});

describe('a Telegram secret chat notice tapped', () => {
    it('opens the secret chat, not the ordinary chat with that person', async () => {
        const { store, notifications, transport } = await wired();
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        // as a push names it: nodeprepped, the secret chat's resource kept
        notifications.activate(ANN, SECRET);
        await flush();
        expect(open).toHaveBeenLastCalledWith(SECRET, ANN);
        // the ordinary chat's notice still opens the ordinary chat
        notifications.activate(ANN, PEER);
        // a bare address: the account's bookmarks say it is no room
        transport.answer('bookmarks', 'get', []);
        await flush();
        expect(open).toHaveBeenLastCalledWith(PEER, ANN);
    });

    it("opens the contact's chat for a secret chat not here (an offer's nudge, a chat another device owns), never an empty one", async () => {
        const { store, notifications } = await wired();
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        notifications.activate(ANN, `${PEER}/e2e-7`);
        await flush();
        expect(open).toHaveBeenLastCalledWith(PEER, ANN);
    });
});

describe('a Telegram secret chat live notice', () => {
    it("is the secret chat's, says so, and is withdrawn apart from the contact's chat", async () => {
        const { n, transport } = await wired();
        transport.event('notify', 'Notify', { acc: ANN, jid: SECRET, nick: 'Bob', body: 'Secret message', unread: 1, message_id: 'r1', id: 'o1' });
        transport.event('notify', 'Notify', { acc: ANN, jid: PEER, nick: 'Bob', body: 'hi', unread: 1 });
        await flush();
        expect(n.shown.map(([k]) => k)).toEqual([keyFor(ANN, SECRET), keyFor(ANN, PEER)]);
        const [, secret] = n.shown[0]!;
        expect(secret).toMatchObject({ jid: SECRET, title: 'Bob', body: 'New message in your Telegram secret chat with Bob', row: 'r1', ids: ['o1'] });
        expect(n.shown[1]![1]).toMatchObject({ jid: PEER, body: 'hi' });
        // the secret chat read: only its notice goes
        transport.event('message', 'OwnRead', { acc: ANN, jid: SECRET });
        expect(n.withdrawn).toEqual([keyFor(ANN, SECRET)]);
    });
});
