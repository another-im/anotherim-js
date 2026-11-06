// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import { noticeWords, type Message } from '../src/protocol/model.js';
import { Notifications, type Alert, type Notifier } from '../src/state/notifications.js';
import { AimAppShell } from '../src/views/app-shell.js';
import { revealIn } from '../src/views/chat-view.js';
import { chatRow, seededStore } from './seeded-store.js';

/*
 * Two of the user's: a click on our own forward's "Forwarded from" header,
 * whose jump to the original took the whole window up and left an empty
 * strip under the composer; and a picture's desktop notice that came with
 * no words at all (`notify <Notify>`'s body is the caption, empty without
 * one).
 */

const ANN = 'ann@another.im';
const MIRA = 'mira@example.net';
const ROOM = 'lobby@rooms.example.net';

function row(over: Partial<Message>): Message {
    return {
        timestamp: 1_761_900_000_000_000,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: '' },
        ...over,
    } as Message;
}

function media(attachment: Record<string, unknown>, caption = ''): Message['content'] {
    return { type: 'media', caption, attachments: [{ url: 'https://up.example/f', ...attachment }] } as unknown as Message['content'];
}

const PICTURE = media({ type: 'image', mime: 'image/jpeg', name: 'cat.jpg' });
const VOICE = media({ type: 'file', kind: 'voice', mime: 'audio/ogg', name: 'rec-1761900000.ogg' });
const VIDEO = media({ type: 'video', mime: 'video/mp4', name: 'clip.mp4' });
const FILE = media({ type: 'file', mime: 'application/pdf', name: 'plan.pdf' });

afterEach(() => {
    document.body.replaceChildren();
});

describe('a jump to a row moves the feed and nothing round it', () => {
    it('puts back every box up the tree that the browser scrolled with the feed', () => {
        // The window's shell, a shadow root, the chat's column, the feed, its row.
        const shell = document.createElement('div');
        document.body.append(shell);
        const root = shell.attachShadow({ mode: 'open' });
        const column = document.createElement('div');
        const feed = document.createElement('div');
        const target = document.createElement('div');
        feed.append(target);
        column.append(feed);
        root.append(column);
        // What WebKit does for a row the feed cannot centre: the feed as far
        // as it goes, and the shell's hidden overflow for the rest.
        target.scrollIntoView = () => {
            feed.scrollTop = 663;
            column.scrollTop = 12;
            shell.scrollTop = 135;
        };
        revealIn(feed, target, 'center');
        expect(feed.scrollTop).toBe(663);
        expect(column.scrollTop).toBe(0);
        expect(shell.scrollTop).toBe(0);
    });

    it("never lets the window's shell stay scrolled, whoever scrolled it", async () => {
        const seeded = await seededStore({ [ANN]: [chatRow({ jid: MIRA })] });
        const shell = new AimAppShell();
        shell.store = seeded.store;
        document.body.replaceChildren(shell);
        await shell.updateComplete;
        shell.scrollTop = 135;
        shell.scrollLeft = 4;
        shell.dispatchEvent(new Event('scroll'));
        expect(shell.scrollTop).toBe(0);
        expect(shell.scrollLeft).toBe(0);
    });
});

describe("a notice's words", () => {
    it('are the caption when there is one, else what the chat list calls the file', () => {
        expect(noticeWords('', row({ content: PICTURE }))).toBe('Picture');
        expect(noticeWords('look', row({ content: media({ type: 'image', mime: 'image/png' }, 'look') }))).toBe('look');
        expect(noticeWords('', row({ content: VOICE }))).toBe('Voice message');
        expect(noticeWords('', row({ content: VIDEO }))).toBe('Video');
        expect(noticeWords('', row({ content: FILE }))).toBe('plan.pdf');
        // A sticker is its emoji, else "Sticker", as the list and a reply's quote say it.
        expect(noticeWords('', row({ sticker: true, content: media({ type: 'image', mime: 'image/webp' }) }))).toBe('Sticker');
        expect(noticeWords('😺', row({ sticker: true, content: media({ type: 'image', mime: 'image/webp' }, '😺') }))).toBe('😺');
    });

    it('are the words as they came for a text, and never blank or a bare share link without the row', () => {
        expect(noticeWords('tea?', row({ content: { type: 'text', body: 'tea?' } }))).toBe('tea?');
        expect(noticeWords('https://example.org/a', undefined)).toBe('https://example.org/a');
        expect(noticeWords('aesgcm://up.example/f.jpg#00ff', undefined)).toBe('File');
        expect(noticeWords('', undefined)).toBe('Message');
        expect(noticeWords('  ', undefined)).toBe('Message');
    });
});

class Recorder implements Notifier {
    shown: Alert[] = [];
    ready() {
        return true;
    }
    show(_key: string, a: Alert) {
        this.shown.push(a);
    }
    withdraw() {}
}

describe('a notice for a file sent without a caption', () => {
    async function wired() {
        const seeded = await seededStore({
            [ANN]: [chatRow({ jid: MIRA, name: 'Mira' }), chatRow({ jid: `${ROOM}?join`, name: 'Lobby', groupchat: true, source: 'bookmark' })],
        });
        const n = new Recorder();
        new Notifications(seeded.store, n, () => false);
        return { ...seeded, n };
    }

    it('says Picture, Voice message, Sticker, as the message <New> before it showed the row', async () => {
        const { transport, n } = await wired();
        const say = (jid: string, ts: number, m: Partial<Message>, body = '', nick = '') => {
            transport.event('message', 'New', { acc: ANN, jid: jid.replace(/\?join$/, ''), message: row({ timestamp: ts, ...m }) as unknown as JsonValue });
            transport.event('notify', 'Notify', { acc: ANN, jid, nick, body, unread: 1, timestamp: ts });
        };
        say(MIRA, 11, { content: PICTURE });
        say(MIRA, 12, { content: media({ type: 'image', mime: 'image/jpeg' }, 'the pond') }, 'the pond');
        say(MIRA, 13, { content: VOICE });
        say(MIRA, 14, { sticker: true, content: media({ type: 'image', mime: 'image/webp' }) });
        // A room's: the nick leads, the room named bare in one event and `?join` in the other.
        say(`${ROOM}?join`, 15, { nick: 'olga', content: PICTURE }, '', 'olga');
        expect(n.shown.map((a) => a.body)).toEqual(['Picture', 'the pond', 'Voice message', 'Sticker', 'olga: Picture']);
        expect(n.shown.map((a) => a.text)).toEqual(['Picture', 'the pond', 'Voice message', 'Sticker', 'Picture']);
    });

    it("reads the list's newest row when no message <New> came for it, and says Message when nothing is known", async () => {
        const { transport, store, n } = await wired();
        const entry = store.state.chats.find((c) => c.jid === MIRA)!;
        entry.last_message = row({ timestamp: 21, content: VIDEO });
        transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: '', unread: 1, timestamp: 21 });
        transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: '', unread: 2, timestamp: 22 });
        expect(n.shown.map((a) => a.body)).toEqual(['Video', 'Message']);
    });
});
