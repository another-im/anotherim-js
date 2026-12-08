// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { joinFailure, roomGate } from '../src/state/chat-actions.js';
import { MucRoom } from '../src/state/muc-room.js';
import { isNickCharsRefusal, nickCharsRefusal, nickCharsWarning, refusedCodePoint, refusedNickChars, safeNick } from '../src/state/nick-chars.js';
import { watchNickFallback } from '../src/state/nick-fallback.js';
import { Store } from '../src/state/store.js';
import type { AimOverlays } from '../src/views/overlays.js';
import '../src/views/overlays.js';
import { fakeBackend, flush } from './fake-transport.js';
import { chatRow, seededStore } from './seeded-store.js';

/*
 * ejabberd prepares a room nick with stringprep (resourceprep, Unicode 3.2):
 * a nick with an emoji newer than that (🍄 U+1F344, 🪚 U+1FA9A) has its
 * join refused by the server's parser as "Bad value of attribute 'to' in
 * tag <presence/> qualified by namespace 'jabber:client'", where Prosody
 * (PRECIS) takes it. The user is warned as they type such a nick, the
 * refusal is told naming the characters, and the profile's nick is joined
 * under a safe form by itself (owner's go 2026-12-08).
 */

const ACC = 'ann@another.im';
const ROOM = 'tacky@conference.another.im';
const PARSER = "Bad value of attribute 'to' in tag <presence/> qualified by namespace 'jabber:client'";

function room(over: Partial<ChatEntry> = {}): ChatEntry {
    return chatRow({ jid: `${ROOM}?join`, name: 'tacky', groupchat: true, autojoin: true, ...over });
}

afterEach(() => document.body.replaceChildren());

describe('the characters stringprep refuses in a nick', () => {
    it('flags code points newer than Unicode 3.2, not the older symbols', () => {
        expect(refusedCodePoint(0x1f344)).toBe(true);
        expect(refusedCodePoint(0x1fa9a)).toBe(true);
        expect(refusedCodePoint(0x2728)).toBe(true); // ✨, Unicode 6.0
        expect(refusedCodePoint(0x2665)).toBe(false); // ♥
        expect(refusedCodePoint(0x41)).toBe(false);
        expect(refusedCodePoint(0x416)).toBe(false); // Ж
        expect(refusedCodePoint(0x1d400)).toBe(false); // 𝐀, Unicode 3.1
        // What resourceprep maps to nothing (VS16, ZWJ) or NFKC makes a space.
        expect(refusedCodePoint(0xfe0f)).toBe(false);
        expect(refusedCodePoint(0x200d)).toBe(false);
        expect(refusedCodePoint(0xa0)).toBe(false);
        // Prohibited outright: private use, a bidi override.
        expect(refusedCodePoint(0xe000)).toBe(true);
        expect(refusedCodePoint(0x202e)).toBe(true);
    });

    it('names each refused character once, an emoji with its tone as one', () => {
        expect(refusedNickChars('🍄 Ann 🍄')).toEqual(['🍄']);
        expect(refusedNickChars('🪚🍄')).toEqual(['🪚', '🍄']);
        expect(refusedNickChars('♥ Ann ❤️')).toEqual([]);
        expect(refusedNickChars('👍🏽 Ann')).toEqual(['👍🏽']);
        expect(refusedNickChars('Анна')).toEqual([]);
    });

    it('warns for 🍄 and not for ♥', () => {
        expect(nickCharsWarning('🍄 Ann')).toBe('Some servers, including ejabberd, refuse these characters: 🍄');
        expect(nickCharsWarning('♥ Ann')).toBe('');
    });

    it('takes them out for a safe nick, the localpart when nothing is left', () => {
        expect(safeNick('🍄 Ann 🪚', 'ann')).toBe('Ann');
        expect(safeNick('♥ Ann', 'ann')).toBe('♥ Ann');
        expect(safeNick('🍄🪚', 'ann')).toBe('ann');
    });

    it("reads the parser's refusal, and jid-malformed only for a nick with such characters", () => {
        expect(isNickCharsRefusal('bad-request', PARSER)).toBe(true);
        expect(isNickCharsRefusal('jid-malformed', '', '🍄 Ann')).toBe(true);
        expect(isNickCharsRefusal('jid-malformed', '', 'Ann')).toBe(false);
        expect(isNickCharsRefusal('bad-request', 'Some other text', '🍄')).toBe(false);
        // libtacky 1.3.8 names it: the condition nick-not-accepted, a join's text nick_not_accepted.
        expect(isNickCharsRefusal('nick-not-accepted', 'The server does not accept this nickname', '🍄')).toBe(true);
        expect(isNickCharsRefusal('', 'nick_not_accepted')).toBe(true);
        expect(nickCharsRefusal('Ann')).toBe('The room does not take this nickname.');
    });
});

describe('a join refused for the nick', () => {
    it('says which characters the server refused, and offers another nickname', () => {
        const refused = room({ room_state: 'error', room_error: 'bad-request', room_reason: PARSER, nick: '🍄 Ann' });
        expect(joinFailure(refused)).toBe("This server doesn't accept these characters in a nickname: 🍄. Pick another nickname.");
        expect(roomGate(refused, true)).toEqual({
            why: "This server doesn't accept these characters in a nickname: 🍄. Pick another nickname.",
            failed: true,
            nick: true,
        });
        // Any other bad-request keeps the room's words and no nick offer.
        const other = room({ room_state: 'error', room_error: 'bad-request', room_reason: 'Nope', nick: '🍄 Ann' });
        expect(joinFailure(other)).toBe('Nope');
        expect(roomGate(other, true)?.nick).toBe(false);
    });

    it('joins again under a safe form of the profile nick, once, and says so', async () => {
        const { transport, store } = await seededStore({ [ACC]: [room({ nick: '🍄 Ann' })] });
        watchNickFallback(store);
        let toast = '';
        store.ui.toast = (text: string) => void (toast = text);
        const refuse = () => transport.event('bookmarks', 'RoomState', { acc: ACC, jid: ROOM, state: 'error', error: 'bad-request', reason: PARSER });
        refuse();
        await flush();
        transport.answer('bookmarks', 'default_nick', '🍄 Ann');
        await flush();
        expect(transport.calls('bookmarks', 'item').map(([a]) => a)).toEqual([{ acc: ACC, jid: ROOM, autojoin: 1, nick: 'Ann' }]);
        expect(toast).toBe("This server doesn't accept 🍄 in a nickname: joining as Ann.");
        // A second refusal is the user's to settle.
        refuse();
        await flush();
        expect(transport.calls('bookmarks', 'default_nick')).toHaveLength(1);
    });

    it('leaves a nick picked for the room to the user', async () => {
        const { transport, store } = await seededStore({ [ACC]: [room({ nick: '🍄 Picked' })] });
        watchNickFallback(store);
        transport.event('bookmarks', 'RoomState', { acc: ACC, jid: ROOM, state: 'error', error: 'bad-request', reason: PARSER });
        await flush();
        transport.answer('bookmarks', 'default_nick', 'ann');
        await flush();
        expect(transport.calls('bookmarks', 'item')).toEqual([]);
    });
});

describe('a nick change refused', () => {
    it('is told naming the characters, and the bookmark keeps the nick the room has', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        void store.begin();
        let toast = '';
        store.ui.toast = (text: string) => void (toast = text);
        const muc = new MucRoom(store, ACC, ROOM);
        muc.refresh();
        transport.answer('muc', 'my_nick', 'Ann');
        transport.answer('muc', 'is_joined', true);
        await flush();
        expect(muc.state).toMatchObject({ myNick: 'Ann', joined: true });
        muc.changeNick('🍄 Ann');
        transport.event('muc', 'Error', { acc: ACC, jid: ROOM, error: 'bad-request', stanza: `<presence type='error'><error type='modify'><bad-request/><text>${PARSER}</text></error></presence>` });
        await flush();
        expect(toast).toBe("This server doesn't accept these characters in a nickname: 🍄. Pick another nickname.");
        expect(transport.calls('bookmarks', 'nick').map(([a]) => a.nick)).toEqual(['🍄 Ann']);
        expect(transport.calls('bookmarks', 'item').map(([a]) => a)).toEqual([{ acc: ACC, jid: ROOM, nick: 'Ann' }]);
        muc.dispose();
    });
});

describe("the nickname prompt's warning", () => {
    it('warns as 🍄 is typed, and goes for ♥', async () => {
        const { backend } = await fakeBackend();
        const store = new Store(backend);
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = store;
        document.body.appendChild(overlays);
        void store.ui.prompt({ title: 'Your nickname', label: 'Nickname', value: 'Ann', hint: nickCharsWarning });
        await flush();
        await overlays.updateComplete;
        const root = overlays.shadowRoot!;
        const hint = () => root.querySelector<HTMLElement>('.dialog .hint')!;
        expect(hint().hidden).toBe(true);
        const type = async (v: string) => {
            const input = root.querySelector<HTMLInputElement>('#dlg-in')!;
            input.value = v;
            input.dispatchEvent(new Event('input'));
            await flush();
            await overlays.updateComplete;
        };
        await type('🍄 Ann');
        expect(hint().hidden).toBe(false);
        expect(hint().textContent).toBe('Some servers, including ejabberd, refuse these characters: 🍄');
        await type('♥ Ann');
        expect(hint().hidden).toBe(true);
    });
});
