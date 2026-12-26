// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry, RosterItem } from '../src/protocol/model.js';
import { normJid, sameJid, shownJid, unescapeNode } from '../src/protocol/jid.js';
import { parseXmppUri } from '../src/protocol/xmpp-uri.js';
import { bareJid, plausibleJid } from '../src/views/jid.js';
import { initial, initials } from '../src/views/format.js';
import { matchesFilter } from '../src/state/chat-actions.js';
import { applyPick, filterCandidates, mentionQuery, mentionTarget, uriJid } from '../src/state/mentions.js';
import { notice, noticeKey } from '../src/push/notice.js';
import { Notifications, keyFor, type Alert, type Notifier } from '../src/state/notifications.js';
import { Store } from '../src/state/store.js';
import type { AimChatList } from '../src/views/chat-list.js';
import '../src/views/chat-list.js';
import '../src/views/contacts-sheet.js';
import type { AimContactsSheet } from '../src/views/contacts-sheet.js';
import { chatRow, seededStore } from './seeded-store.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * Contacts with special characters (the report of 2026-11-25: a server
 * roster held 'username@jabber.fr ' with a trailing space): XEP-0106
 * escaped localparts, Cyrillic, CJK and emoji ones, IDN domains, resources
 * with spaces, slashes and @, and names with markup, RTL, zero-width
 * characters, newlines and HTML payloads. Names render as text, never as
 * markup; addresses are kept as libtacky gives them and shown unescaped.
 * The `it.fails` cases are bugs found here, each with its reason.
 */

const ACC = 'ann@another.im';
const ESCAPED = 'bob\\40example.org@delta.example';
const XSS = '<img src=x onerror="window.__xss=1">';
const NAMES = [
    '<b>Bold</b> & "co" \'x\'',
    XSS,
    '<script>window.__xss=1</script>',
    '‮evil‬ txt.exe',
    'زید الأحمد',
    'zero​width‍﻿',
    'two\nlines',
    'Иван 李小龍 😀',
];

afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
    delete (window as unknown as { __xss?: number }).__xss;
});

describe('addresses (protocol/jid.ts, views/jid.ts)', () => {
    it('normJid lower-cases Cyrillic, IDN and escaped localparts and domains, the resource kept', () => {
        expect(normJid('ИВАН@Пример.РФ/Телефон')).toBe('иван@пример.рф/Телефон');
        expect(normJid('John\\20Doe@Example.com/My Phone')).toBe('john\\20doe@example.com/My Phone');
        expect(normJid('User@BÜCHER.example')).toBe('user@bücher.example');
        expect(normJid('李小龍@例子.中国')).toBe('李小龍@例子.中国');
        expect(normJid('room@muc.example/a/b@c')).toBe('room@muc.example/a/b@c');
    });

    it('shownJid undoes all ten XEP-0106 escapes in the localpart only, and leaves a stray backslash', () => {
        expect(shownJid(ESCAPED)).toBe('bob@example.org@delta.example');
        expect(unescapeNode('\\20\\22\\26\\27\\2f\\3a\\3c\\3e\\40\\5c')).toBe(' "&\'/:<>@\\');
        expect(unescapeNode('\\2F\\3A')).toBe('/:');
        expect(shownJid('a\\zzb@example.com')).toBe('a\\zzb@example.com');
        expect(shownJid('room@muc.example/nick\\20x')).toBe('room@muc.example/nick\\20x');
        expect(shownJid('o\\27brien@example.com/My Phone')).toBe("o'brien@example.com/My Phone");
    });

    it('bareJid trims, cuts the resource and lower-cases; plausibleJid refuses the reported trailing space untrimmed', () => {
        expect(bareJid('  ИВАН@Пример.рф/Phone 1 ')).toBe('иван@пример.рф');
        expect(bareJid('username@jabber.fr ')).toBe('username@jabber.fr');
        expect(plausibleJid('username@jabber.fr ')).toBe(false);
        expect(plausibleJid('username@jabber.fr')).toBe(true);
        expect(['@example.com', 'a@@example.com', 'a@b@c', 'a b@example.com', 'a@exa mple.com'].map(plausibleJid)).toEqual([false, false, false, false, false]);
        expect([ESCAPED, 'иван@пример.рф', '😀@example.com'].map(plausibleJid)).toEqual([true, true, true]);
    });

    // libtacky's `jid matches-bare` equates them (RFC 7622 3.2); the app's
    // case-only rule does not, nor does libtacky's store (its knownBug
    // test special-jid-idn-forms-are-one-chat): two chats for one person.
    it.fails('sameJid equates an IDN domain written as xn-- and in Unicode (BUG: compared as different addresses)', () => {
        expect(sameJid('user@xn--bcher-kva.example', 'user@bücher.example')).toBe(true);
    });

    it('sameJid today tells the xn-- and Unicode forms of one domain apart (the it.fails case above is what should hold)', () => {
        expect(sameJid('user@xn--bcher-kva.example', 'user@bücher.example')).toBe(false);
        expect(sameJid('user@XN--BCHER-KVA.example', 'user@xn--bcher-kva.example')).toBe(true);
    });
});

describe('xmpp: URIs (protocol/xmpp-uri.ts)', () => {
    it('decodes percent-encoded escapes, Cyrillic and an upper-case domain', () => {
        expect(parseXmppUri('xmpp:john%5C20doe@example.com')?.jid).toBe('john\\20doe@example.com');
        expect(parseXmppUri('xmpp:%D0%98%D0%B2%D0%B0%D0%BD@EXAMPLE.com?message')).toEqual({ jid: 'иван@example.com', action: 'message', params: {} });
        expect(parseXmppUri('xmpp:user@XN--BCHER-KVA.example')?.jid).toBe('user@xn--bcher-kva.example');
    });

    it('refuses an empty localpart, a double @ and a space inside; a trailing space around the whole URI is trimmed', () => {
        expect(parseXmppUri('xmpp:@example.com')).toBeNull();
        expect(parseXmppUri('xmpp:a@@example.com')).toBeNull();
        expect(parseXmppUri('xmpp:user@jab%20ber.fr')).toBeNull();
        expect(parseXmppUri('xmpp:username@jabber.fr%20')).toBeNull();
        expect(parseXmppUri('xmpp:username@jabber.fr ')?.jid).toBe('username@jabber.fr');
    });

    // RFC 7622 3.4: a resourcepart may hold spaces; RFC 5122 encodes them
    // as %20. The whitespace check runs over the whole decoded JID.
    it.fails('opens a link to a room occupant whose nick has a space (BUG: any space, even in the resource, makes the URI junk)', () => {
        expect(parseXmppUri('xmpp:room@muc.example/Ann%20B')?.jid).toBe('room@muc.example/Ann B');
    });

    it('today refuses a link whose resource holds an encoded space (the it.fails case above is what should hold)', () => {
        expect(parseXmppUri('xmpp:room@muc.example/Ann%20B')).toBeNull();
        expect(parseXmppUri('xmpp:room@muc.example/a%2Fb%40c')?.jid).toBe('room@muc.example/a/b@c');
    });
});

describe('mentions (state/mentions.ts)', () => {
    it("reads an occupant's nick with a space, a slash, an @ or Cyrillic out of its mention URI", () => {
        expect(uriJid('xmpp:room@muc.example/Ann%20B')).toBe('room@muc.example/Ann B');
        expect(mentionTarget({ uri: 'xmpp:room@muc.example/a%2Fb', begin: 0, end: 1 } as never)).toEqual({ nick: 'a/b', occupantId: '' });
        expect(mentionTarget({ uri: 'xmpp:room@muc.example/x%40y', begin: 0, end: 1 } as never)).toEqual({ nick: 'x@y', occupantId: '' });
        expect(mentionTarget({ uri: 'xmpp:room@muc.example/%D0%98%D0%B2%D0%B0%D0%BD%20%F0%9F%98%80', begin: 0, end: 1 } as never)).toEqual({ nick: 'Иван 😀', occupantId: '' });
    });

    it('picks and filters nicks with spaces, RTL and markup as plain text', () => {
        const cands = ['Ann B', 'زید', '<b>x</b>', 'Иван'].map((nick) => ({ nick, label: nick, jid: `room@muc.example/${nick}` }));
        expect(filterCandidates(cands as never, 'ив').map((c) => c.nick)).toEqual(['Иван']);
        expect(filterCandidates(cands as never, 'زی').map((c) => c.nick)).toEqual(['زید']);
        expect(filterCandidates(cands as never, '<b').map((c) => c.nick)).toEqual(['<b>x</b>']);
        const q = mentionQuery('hi @An', 6)!;
        expect(applyPick('hi @An', q, 6, 'Ann B')).toEqual({ text: 'hi Ann B ', caret: 9, start: 3, end: 8 });
    });
});

describe('the avatar initial (views/format.ts)', () => {
    it('is the first letter of a Cyrillic or CJK name, past emoji and markup', () => {
        expect(['иван', '李小龍', '😀 smile', '<b>x</b>', ''].map(initial)).toEqual(['И', '李', 'S', 'B', '?']);
    });

    // A name that begins with a zero-width space, a BOM or a bidi control
    // drew an invisible "letter" on the avatar disc; words skip them now.
    it('skips leading zero-width and bidi control characters', () => {
        expect(['​Alice', '﻿Bob', '‫زید', '‎Carol'].map(initial)).toEqual(['A', 'B', 'ز', 'C']);
    });
});

describe("a letter avatar's initials (views/format.ts initials, the owner 2026-12-14)", () => {
    const full = (name: string, room = false) => initials(name, { room }).full;

    it("draws a person's two-word name as a person's initials, the first letter beside them for a small face", () => {
        expect(initials('Ann Kask')).toEqual({ full: 'A.K.', one: 'A' });
        expect(full('jonas berg')).toBe('J.B.');
    });

    it("draws a room's two-word name as both letters apart", () => {
        expect(initials('Book club', { room: true })).toEqual({ full: 'B C', one: 'B' });
        expect(full('another.im team', true)).toBe('A T');
    });

    it('draws one word, or three and more, as its first letter', () => {
        expect(full('tlasol')).toBe('T');
        expect(full('Climbing', true)).toBe('C');
        expect(full('Ann Maria Kask')).toBe('A');
        expect(full('RuChat: Чат русскоязычного XMPP', true)).toBe('R');
    });

    it('skips leading emoji and punctuation to the first real letter', () => {
        expect(full('🔥 Ann Kask')).toBe('A.K.');
        expect(full('<toxic>грибопиление ломает конфиги', true)).toBe('T');
        expect(full('«Book» (club)', true)).toBe('B C');
        expect(full("iPjerdol'naya", true)).toBe('I');
        expect(full('😀🎉')).toBe('😀');
    });

    it('upper-cases Cyrillic as Unicode has it', () => {
        expect(full('анна каск')).toBe('А.К.');
        expect(full('книжный клуб', true)).toBe('К К');
        expect(full('ёлка')).toBe('Ё');
    });

    it('keeps a Han, kana or Hangul name to its first character, as it is', () => {
        expect(full('山田 太郎')).toBe('山');
        expect(full('ルーナ')).toBe('ル');
        expect(full('김 민준')).toBe('김');
        expect(full('ß straße')).toBe('ß.S.');
    });
});

describe('notice keys (push/notice.ts)', () => {
    it('keeps escaped, Cyrillic and case-different addresses apart where they differ and together where only case does', () => {
        expect(noticeKey(ACC, ESCAPED)).not.toBe(noticeKey(ACC, 'bob@example.org@delta.example'));
        expect(noticeKey(ACC, 'ИВАН@пример.рф')).toBe(noticeKey(ACC, 'иван@пример.рф'));
        expect(keyFor(ACC, 'room@muc.example?join')).toBe(noticeKey(ACC, 'room@muc.example'));
    });
});

describe("a push's notice (push/notice.ts)", () => {
    const title = (sender: string, extra: Record<string, unknown> = {}) =>
        notice({ kind: 'message' } as never, { acc: ACC }, { sender, count: 1, ...extra } as never).title;

    it('names the sender by a markup, RTL or Cyrillic name verbatim with the address, else by the address', () => {
        expect(title('mira@example.net', { name: XSS })).toMatch(/^<.*… \(mira@example\.net\)$/);
        expect(title('mira@example.net', { name: '<b>Mira</b>' })).toBe('<b>Mira</b> (mira@example.net)');
        expect(title('zaid@example.net', { name: 'زید الأحمد' })).toBe('زید الأحمد (zaid@example.net)');
        expect(title('room@muc.example', { name: '<b>Room</b>', nick: 'Иван Петров' })).toBe('Иван Петров · <b>Room</b>');
        expect(title('иван@пример.рф')).toBe('иван@пример.рф');
    });

    it('names a nameless XEP-0106 sender by the address, unescaped', () => {
        expect(title(ESCAPED)).toBe(`bob@example.org${ESCAPED.slice(ESCAPED.indexOf('@'))}`);
        expect(title('a\\5cb@example.org')).toBe('a\\b@example.org');
    });
});

class Recorder implements Notifier {
    shown: Array<[string, Alert]> = [];
    ready() {
        return true;
    }
    show(key: string, a: Alert) {
        this.shown.push([key, a]);
    }
    withdraw() {}
}

describe('notifications (state/notifications.ts)', () => {
    it('show a markup or RTL name and body as plain text, and a nameless escaped contact as the chat list calls them', async () => {
        const rows = [
            chatRow({ jid: 'mira@example.net', name: XSS, source: 'roster' }),
            chatRow({ jid: 'zaid@example.net', name: 'زید الأحمد', source: 'roster' }),
            chatRow({ jid: ESCAPED, name: '', source: 'roster' }),
        ];
        const seeded = await seededStore({ [ACC]: rows });
        const n = new Recorder();
        new Notifications(seeded.store, n, () => false);
        seeded.transport.event('notify', 'Notify', { acc: ACC, jid: 'mira@example.net', nick: XSS, body: '<script>x</script> & co', unread: 1 });
        seeded.transport.event('notify', 'Notify', { acc: ACC, jid: 'zaid@example.net', nick: 'زید الأحمد', body: 'سلام', unread: 1 });
        seeded.transport.event('notify', 'Notify', { acc: ACC, jid: ESCAPED, nick: ESCAPED, body: 'hi', unread: 1 });
        expect(n.shown.map(([, a]) => [a.title, a.body])).toEqual([
            [XSS, '<script>x</script> & co'],
            ['زید الأحمد', 'سلام'],
            ['bob@example.org', 'hi'],
        ]);
        expect(document.querySelector('img, script')).toBeNull();
    });
});

async function chatList(chats: ChatEntry[]) {
    const el = document.createElement('aim-chat-list') as AimChatList;
    el.acc = ACC;
    el.chats = chats;
    document.body.append(el);
    await el.updateComplete;
    return { el, root: el.shadowRoot! };
}

describe('the chat list (views/chat-list.ts)', () => {
    it('draws every odd name as text: no element from a name, the address of each row as libtacky gave it', async () => {
        const chats = NAMES.map((name, i) => chatRow({ jid: `c${i}@example.com`, name, last_activity: 100 - i }));
        chats.push(chatRow({ jid: ESCAPED, name: '', last_activity: 1 }), chatRow({ jid: 'иван@пример.рф', name: '', last_activity: 2 }));
        const { root } = await chatList(chats);
        const names = [...root.querySelectorAll<HTMLElement>('.name')].map((e) => e.textContent);
        for (const n of NAMES) expect(names).toContain(n);
        expect(root.querySelectorAll('.name img, .name script, .name b')).toHaveLength(0);
        expect((window as unknown as { __xss?: number }).__xss).toBeUndefined();
        const jids = [...root.querySelectorAll<HTMLElement>('[data-jid]')].map((e) => e.dataset.jid);
        expect(jids).toContain(ESCAPED);
        expect(jids).toContain('иван@пример.рф');
        // A nameless contact is shown by its localpart, unescaped (shortJid).
        expect(names).toContain('bob@example.org');
        expect(names).toContain('иван');
    });

    it('finds a contact by a Cyrillic name in any case, by a CJK or RTL part, and by its escaped address', () => {
        const ivan = chatRow({ jid: 'ivan@example.com', name: 'Иван Петров' });
        const li = chatRow({ jid: '李@例子.中国', name: '' });
        const zaid = chatRow({ jid: 'zaid@example.com', name: 'زید الأحمد' });
        const bob = chatRow({ jid: ESCAPED, name: '' });
        expect(matchesFilter(ivan, 'иван', ACC)).toBe(true);
        expect(matchesFilter(ivan, 'петров', ACC)).toBe(true);
        expect(matchesFilter(li, '例子', ACC)).toBe(true);
        expect(matchesFilter(zaid, 'الأحمد', ACC)).toBe(true);
        expect(matchesFilter(bob, 'bob\\40example', ACC)).toBe(true);
    });

    // The row shows bob@example.org@delta.example (shownJid); what the user
    // reads is what they type, and the filter only knows the raw JID.
    it.fails('finds an escaped contact by the address its row shows (BUG: only the raw \\40 form matches)', () => {
        expect(matchesFilter(chatRow({ jid: ESCAPED, name: '' }), 'bob@example.org', ACC)).toBe(true);
    });

    it("today does not find an escaped contact by its shown address (the it.fails case above is what should hold)", () => {
        expect(matchesFilter(chatRow({ jid: ESCAPED, name: '' }), 'bob@example.org', ACC)).toBe(false);
    });
});

describe('the Contacts window (views/contacts-sheet.ts)', () => {
    const ROSTER: RosterItem[] = [
        { jid: ESCAPED, name: '', groups: ['<b>Work</b>'], subscription: 'both', approved: true },
        { jid: 'иван@пример.рф', name: 'Иван', groups: [], subscription: 'to', approved: false },
        { jid: 'x@example.com', name: XSS, groups: ['זה'], subscription: 'none', ask: 'subscribe', approved: false },
        { jid: 'nl@example.com', name: 'two\nlines', groups: [], subscription: 'both', approved: true },
    ];

    async function sheet() {
        const { backend } = await fakeBackend();
        const store = new Store(backend);
        vi.spyOn(store.api, 'rosterGet').mockResolvedValue(ROSTER);
        vi.spyOn(store.backend, 'notify').mockImplementation(() => {});
        const el = document.createElement('aim-contacts-sheet') as AimContactsSheet;
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await flush();
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        const jids = () => [...root.querySelectorAll<HTMLElement>('.entry.contact')].map((r) => r.dataset.jid);
        const filter = async (q: string) => {
            const input = root.querySelector<HTMLInputElement>('#contacts-search')!;
            input.value = q;
            input.dispatchEvent(new Event('input'));
            await el.updateComplete;
        };
        return { el, root, jids, filter };
    }

    it('lists every contact under its address, group names and contact names as text', async () => {
        const { root, jids } = await sheet();
        expect(new Set(jids())).toEqual(new Set(ROSTER.map((r) => r.jid)));
        expect(root.querySelectorAll('.entry img:not(aim-avatar img), .entry script, .group-name b')).toHaveLength(0);
        expect([...root.querySelectorAll('.group-name')].map((e) => e.textContent)).toContain('<b>Work</b>');
        expect((window as unknown as { __xss?: number }).__xss).toBeUndefined();
    });

    it('filters by a Cyrillic name in another case and by the escaped address', async () => {
        const { jids, filter } = await sheet();
        await filter('ИВАН');
        expect(jids()).toEqual(['иван@пример.рф']);
        await filter('bob\\40');
        expect(jids()).toEqual([ESCAPED]);
    });
});
