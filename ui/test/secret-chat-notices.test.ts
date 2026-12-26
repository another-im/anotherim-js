import { describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../src/i18n/index.js';
import { summaryOf } from '../src/push/envelope.js';
import { notice } from '../src/push/notice.js';
import { Notifications, keyFor, type Alert, type Notifier } from '../src/state/notifications.js';
import { chatRow, seededStore } from './seeded-store.js';
import { flush } from './fake-transport.js';

/*
 * A Telegram secret chat's notices. Since libtacky's mtproto/1 a secret
 * chat is a bare JID of its own at the gateway (`<peer>+e2e-<id>@<gateway>`)
 * and the gateway's offline nudge comes from it: mod_apush names the secret
 * chat, so the push, the live notice and the tap are that chat's with no
 * knowledge of the gateway, kept apart from the contact's chat.
 */

const ANN = 'ann@another.im';
const PEER = '15550100@tg.example.org';
const SECRET = '15550100+e2e-424242@tg.example.org';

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
    it("is the secret chat's by its own JID, under its own key", () => {
        const s = summaryOf(`{"v":2,"kind":"message","account":"${ANN}","chat":"${SECRET}","name":"\u{1F512} Bob","count":2,"id":"n1"}`);
        expect(s.sender).toBe(SECRET);
        const { options } = notice({ kind: 'message' }, { acc: ANN }, s);
        expect(options.tag).toBe(keyFor(ANN, SECRET));
        expect(options.tag).not.toBe(keyFor(ANN, PEER));
        expect(options.data).toEqual({ acc: ANN, jid: SECRET });
    });
});

describe('a Telegram secret chat notice tapped', () => {
    it('opens the secret chat, not the ordinary chat with that person', async () => {
        const { store, notifications, transport } = await wired();
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        // Its row here: opened at once, no bookmarks asked first (it is no room).
        notifications.activate(ANN, SECRET);
        expect(open).toHaveBeenLastCalledWith(SECRET, ANN);
        notifications.activate(ANN, PEER);
        transport.answer('bookmarks', 'get', []);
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
        transport.event('message', 'OwnRead', { acc: ANN, jid: SECRET });
        expect(n.withdrawn).toEqual([keyFor(ANN, SECRET)]);
    });
});

describe('a Telegram secret chat not listed yet', () => {
    it("is told as a secret chat by its address, in the reader's language, once, a spoiler in it too", async () => {
        const { n, transport } = await wired();
        await setLanguage('ru');
        try {
            transport.event('notify', 'Notify', { acc: ANN, jid: 'carol+e2e-77@tg.example.org', nick: 'Carol', body: 'Secret message', spoiler: false, unread: 1 });
            await flush();
            expect(n.shown.map(([, a]) => [a.title, a.body])).toEqual([['Секретный чат', 'Секретное сообщение']]);
            expect(JSON.stringify(n.shown)).not.toContain('Carol');
        } finally {
            await setLanguage('en');
        }
    });
});

describe("a file's kind where a notice hides what a message says", () => {
    const kind = { file_kind: 'voice', file_duration: 12_000 };

    it('is told in an ordinary chat, and in neither secret chat', async () => {
        const { n, transport } = await wired();
        transport.event('notify', 'Notify', { acc: ANN, jid: PEER, nick: 'Bob', body: '', unread: 1, ...kind });
        transport.event('notify', 'Notify', { acc: ANN, jid: SECRET, nick: 'Bob', body: 'Secret message', unread: 1, ...kind });
        transport.event('notify', 'Notify', { acc: ANN, jid: 'carol@example.org/phone', nick: 'Carol', body: 'Secret message', unread: 1, ...kind });
        await flush();
        const [ordinary, telegram, otr] = n.shown.map(([, a]) => a);
        expect(ordinary!.body).toBe('Voice message, 0:12');
        expect(telegram!.body).toBe('New message in your Telegram secret chat with Bob');
        expect(otr!.body).toBe('Secret message');
        for (const a of [telegram!, otr!]) expect(JSON.stringify(a)).not.toMatch(/Voice|0:12/);
    });

    it('is not told of a spoiler, nor of a message this device cannot read', async () => {
        const { n, transport } = await wired();
        transport.event('notify', 'Notify', { acc: ANN, jid: PEER, nick: 'Bob', body: 'Spoiler', spoiler: 1, unread: 1, ...kind });
        transport.event('notify', 'Notify', { acc: ANN, jid: PEER, nick: 'Bob', body: '', unreadable: 'crypto', unread: 2, ...kind });
        await flush();
        expect(n.shown).toHaveLength(2);
        for (const [, a] of n.shown) expect(JSON.stringify(a)).not.toMatch(/Voice|0:12/);
    });

    it('is not told while the messages are locked', async () => {
        const { n, transport } = await wired();
        transport.event('notify', 'Sealed', { acc: ANN, chat: PEER, kind: 'chat', id: 'm1', encrypted: false, ...kind });
        await flush();
        expect(n.shown.map(([, a]) => a.body)).toEqual(['1 new message']);
        expect(JSON.stringify(n.shown)).not.toMatch(/Voice|voice|0:12/);
    });
});
