import { describe, expect, it } from 'vitest';
import type { TagFilter } from '../src/protocol/generated/api.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { chatKeyOf, globToRegExp, tagMatches, type KindTagFilter, type OnlineTagFilter } from '../src/state/tag-filter.js';

/*
 * The host's mirror of libtacky's tags.tcl Matches (1.1.5): the cases are
 * test_tags.tcl's, so the two sides stay in step.
 */

const ACC = 'ann@another.im';

function row(over: Partial<ChatEntry>): ChatEntry {
    return {
        jid: 'reed@example.net',
        acc: ACC,
        groupchat: false,
        kind: 'chat',
        autojoin: false,
        last_activity: 0,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        ...over,
    };
}

const alice = row({ jid: 'alice@example.com', groups: ['Friends'] });
const bob = row({ jid: 'bob@example.org', groups: ['Work'], muted: 1, muted_until: 'never' });
const carol = row({ jid: 'carol@example.com', groups: ['Work', 'Friends'], unread: 2 });
const room = row({ jid: 'room@muc.example.com?join', kind: 'muc', groupchat: true });
const ROWS = [alice, bob, carol, room];

function shown(filter: TagFilter): string[] {
    return ROWS.filter((r) => tagMatches(filter, r)).map((r) => r.jid);
}

describe('tagMatches', () => {
    it('is every chat for no filter, and ANDs the selectors', () => {
        expect(shown({})).toEqual(ROWS.map((r) => r.jid));
        expect(shown({ kind: 'chat', groups: ['Work'] })).toEqual(['bob@example.org', 'carol@example.com']);
        expect(shown({ jid: '*@example.com' })).toEqual(['alice@example.com', 'carol@example.com']);
        expect(shown({ unread: true })).toEqual(['carol@example.com']);
        expect(shown({ muted: false, kind: 'chat' })).toEqual(['alice@example.com', 'carol@example.com']);
    });

    it('shows chosen chats alone when no selector picks others, a room by its bare JID', () => {
        expect(shown({ chats: ['bob@example.org', 'room@muc.example.com'] })).toEqual(['bob@example.org', 'room@muc.example.com?join']);
        expect(shown({ chats: ['nobody@example.com'] })).toEqual([]);
    });

    it('shows a chosen chat beside the ones the selectors pick', () => {
        expect(shown({ kind: 'muc', chats: ['alice@example.com'] })).toEqual(['alice@example.com', 'room@muc.example.com?join']);
    });

    it('never shows an excluded chat, and leaves out a chosen one that is muted or read when the tag says so', () => {
        expect(shown({ kind: 'chat', exclude: ['alice@example.com'] })).toEqual(['bob@example.org', 'carol@example.com']);
        expect(shown({ chats: ['alice@example.com'], exclude: ['alice@example.com'] })).toEqual([]);
        expect(shown({ chats: ['alice@example.com', 'bob@example.org'], muted: false })).toEqual(['alice@example.com']);
        expect(shown({ chats: ['alice@example.com', 'carol@example.com'], unread: true })).toEqual(['carol@example.com']);
        expect(shown({ exclude: ['bob@example.org'] })).toEqual(['alice@example.com', 'carol@example.com', 'room@muc.example.com?join']);
    });

    it('narrows by account for chosen chats too', () => {
        expect(shown({ accounts: ['other@example.net'], chats: ['alice@example.com'] })).toEqual([]);
        expect(shown({ accounts: [ACC], chats: ['alice@example.com'] })).toEqual(['alice@example.com']);
    });

    it('ignores a key it does not know, as the backend does', () => {
        expect(shown({ someday: 'x' } as never)).toEqual(ROWS.map((r) => r.jid));
        expect(shown({ kind: 'chat', someday: ['x'] } as never)).toEqual(['alice@example.com', 'bob@example.org', 'carol@example.com']);
    });

    describe('the host key online (the tag editor\'s "Offline contacts")', () => {
        const on = row({ jid: 'on@example.com', presence: 'away' });
        const off = row({ jid: 'off@example.com', presence: 'offline' });
        const never = row({ jid: 'never@example.com' });
        const pm = row({ jid: 'room@muc.example.com/nick', pm: true });
        const self = row({ jid: ACC, self: 1 });
        const all = [on, off, never, room, pm, self];
        const by = (filter: OnlineTagFilter) => all.filter((r) => tagMatches(filter, r)).map((r) => r.jid);

        it('keeps only online contacts and leaves rooms, private messages and the self chat alone', () => {
            expect(by({ online: true })).toEqual(['on@example.com', 'room@muc.example.com?join', 'room@muc.example.com/nick', ACC]);
        });

        it('narrows nothing while false or absent, and reads a Tcl boolean word', () => {
            expect(by({ online: false })).toEqual(all.map((r) => r.jid));
            expect(by({})).toEqual(all.map((r) => r.jid));
            expect(by({ online: '1' } as never)).toEqual(by({ online: true }));
        });

        it('holds for a chosen chat too, as unread and muted do, and goes with the other keys', () => {
            expect(by({ online: true, chats: ['off@example.com', 'on@example.com'] })).toEqual(['on@example.com']);
            expect(by({ online: true, kind: 'chat' })).toEqual(['on@example.com', 'room@muc.example.com/nick', ACC]);
        });
    });

    it('keys a chat as the lists name it, and reads a glob as Tcl does', () => {
        expect(chatKeyOf('Room@MUC.example.com?join')).toBe('room@muc.example.com');
        expect(globToRegExp('a?c*').test('ABCdef')).toBe(true);
        expect(globToRegExp('[x]@*').test('[x]@odd.example')).toBe(true);
    });

    describe('the kind keys bot and channel (anotherim-js #84, libtacky 1.2.0-beta5)', () => {
        const bot = row({ jid: 'weather@telegram.example', bot: true });
        const person = row({ jid: 'mari@telegram.example', bot: false });
        const channel = row({ jid: '-100@telegram.example', kind: 'muc', groupchat: true, channel: true });
        const group = row({ jid: '-200@telegram.example', kind: 'muc', groupchat: true, channel: false });
        // alice and room: rows of a backend that sends neither field.
        const KINDS = [alice, bot, person, room, channel, group];
        const by = (filter: KindTagFilter) => KINDS.filter((r) => tagMatches(filter, r)).map((r) => r.jid);

        it('People, Bots, Groups and Channels each pick their own rows, a row without the field reading false', () => {
            expect(by({ kind: 'chat', bot: false })).toEqual(['alice@example.com', 'mari@telegram.example']);
            expect(by({ kind: 'chat', bot: true })).toEqual(['weather@telegram.example']);
            expect(by({ kind: 'muc', channel: false })).toEqual(['room@muc.example.com?join', '-200@telegram.example']);
            expect(by({ kind: 'muc', channel: true })).toEqual(['-100@telegram.example']);
        });

        it('is either while absent, and the old kind chat still holds the bots', () => {
            expect(by({ kind: 'chat' })).toEqual(['alice@example.com', 'weather@telegram.example', 'mari@telegram.example']);
            expect(by({ kind: 'muc' })).toEqual(['room@muc.example.com?join', '-100@telegram.example', '-200@telegram.example']);
        });

        it('reads the value as tags.tcl does: a Tcl boolean word, as the wire may carry it', () => {
            expect(by({ bot: '1' as never })).toEqual(['weather@telegram.example']);
            expect(by({ channel: 'yes' as never })).toEqual(['-100@telegram.example']);
            expect(by({ bot: '0' as never, channel: '0' as never })).toEqual(['alice@example.com', 'mari@telegram.example', 'room@muc.example.com?join', '-200@telegram.example']);
        });

        it('are selectors: a chosen chat is shown regardless, and they let a tag with chosen chats pick others', () => {
            expect(by({ kind: 'chat', bot: true, chats: ['alice@example.com'] })).toEqual(['alice@example.com', 'weather@telegram.example']);
            expect(by({ channel: true, chats: ['room@muc.example.com'] })).toEqual(['room@muc.example.com?join', '-100@telegram.example']);
            // bot 0 is a selector too: present, it picks the non-bots beside the chosen chat.
            expect(by({ bot: false, chats: ['weather@telegram.example'] })).toEqual(KINDS.map((r) => r.jid));
            // Neither key with a value: chosen chats alone, as before.
            expect(by({ bot: '' as never, chats: ['weather@telegram.example'] })).toEqual(['weather@telegram.example']);
        });

        it('hold after exclude, unread and muted, as the order says', () => {
            expect(by({ kind: 'chat', bot: true, exclude: ['weather@telegram.example'] })).toEqual([]);
            expect(by({ bot: true, unread: true })).toEqual([]);
        });
    });
});

describe('hand-picked chats match by account and address (#108)', () => {
    const WORK = 'chepuja@work.example';
    const HOME = 'chepuja@home.example';
    const bobWork = row({ jid: 'bob@example.org', acc: WORK });
    const bobHome = row({ jid: 'bob@example.org', acc: HOME });

    it('a chat chosen on the work account is not chosen on the home one', () => {
        const f: OnlineTagFilter = { chats: ['bob@example.org'], picked_on: { chats: { 'bob@example.org': [WORK] } } };
        expect(tagMatches(f, bobWork)).toBe(true);
        expect(tagMatches(f, bobHome)).toBe(false);
    });

    it('a chat left out on the work account is left out there alone', () => {
        const f: OnlineTagFilter = { kind: 'chat', exclude: ['bob@example.org'], picked_on: { exclude: { 'bob@example.org': [WORK] } } };
        expect(tagMatches(f, bobWork)).toBe(false);
        expect(tagMatches(f, bobHome)).toBe(true);
    });

    it('with a selector, a chat chosen elsewhere is judged by the selectors like any other', () => {
        const f: OnlineTagFilter = { kind: 'muc', chats: ['bob@example.org'], picked_on: { chats: { 'bob@example.org': [WORK] } } };
        expect(tagMatches(f, bobWork)).toBe(true);
        expect(tagMatches(f, bobHome)).toBe(false);
    });

    it('a chat chosen before 0.8.6 (no account kept) is chosen on every account, as it was', () => {
        const f: TagFilter = { chats: ['bob@example.org'] };
        expect(tagMatches(f, bobWork)).toBe(true);
        expect(tagMatches(f, bobHome)).toBe(true);
    });
});
