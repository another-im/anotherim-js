// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import type { ChatEntry, Message, Transfer } from '../src/protocol/model.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MOCK_KEY_HASH, SECRET_CHAT, SECRET_PHOTO_URL, telegramHex } from '../src/protocol/mock/mtproto.js';
import { TackyApi } from '../src/protocol/api.js';
import { Attachments, isMtprotoUrl, mtprotoFileName } from '../src/state/attachments.js';
import { TELEGRAM_PEER, attachment, media } from '../src/protocol/mock/fixtures.js';
import {
    IDENTICON_COLORS,
    MTPROTO_TYPING_MS,
    TTL_CHOICES,
    identiconCells,
    isMtproto,
    isParked,
    mtproto,
    refusalText,
    secretChatLabel,
    stateText,
    ttlLabel,
    ttlLeft,
    ttlShort,
} from '../src/state/mtproto.js';
import { Notifications, keyFor, type Alert, type Notifier } from '../src/state/notifications.js';
import { REPEAT_MS, typing } from '../src/state/typing.js';
import { Store } from '../src/state/store.js';
import { menuItems } from '../src/views/menus.js';
import type { AimChatList } from '../src/views/chat-list.js';
import type { AimE2eBar, AimE2eGate } from '../src/views/e2e-bar.js';
import type { AimE2eKeySheet } from '../src/views/e2e-key-sheet.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import '../src/views/chat-list.js';
import '../src/views/chat-actions.js';
import '../src/views/e2e-bar.js';
import '../src/views/secret-chats.js';
import '../src/views/e2e-key-sheet.js';
import '../src/views/message-row.js';
import { chatRow, seededStore } from './seeded-store.js';
import { flush } from './fake-transport.js';

/*
 * Telegram secret chats in the app (the user, 2026-10-25: "Let's implement
 * telegram secret chats"; the design's §5 and §9): the row with its glyph
 * and its offer, the bar's timer, the key sheet's picture, typing both ways,
 * stickers and GIFs in the bubble, and what such a chat refuses.
 */

const ACC = 'ann@another.im';
const PEER = '100200300@telegram.example.org';
const CHAT = `${PEER.replace('@', '+e2e-1001@')}`;
const OFFER = `${PEER.replace('@', '+e2e-2002@')}`;

function secretRow(jid: string, state: string, over: Partial<ChatEntry> = {}): ChatEntry {
    return chatRow({ jid, kind: 'mtproto', peer: PEER, name: 'Mari Kask', source: 'mtproto', mtproto_state: state, mtproto_owner: 'desktop', ...over });
}

const contact = () => chatRow({ jid: PEER, name: 'Mari Kask', source: 'roster', mtproto_capable: true });

async function world(rows: ChatEntry[] = [contact(), secretRow(CHAT, 'ready'), secretRow(OFFER, 'offered')]) {
    return seededStore({ [ACC]: rows });
}

afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
});

describe('the words and the picture', () => {
    it("draws the identicon as Telegram Android does: 12 x 12, two bits a cell from each byte's low bits up", () => {
        const hash = new Uint8Array(36);
        hash[0] = 0b11_10_01_00; // cells 0..3: 0 1 2 3
        hash[1] = 0b00_01_10_11; // cells 4..7: 3 2 1 0
        hash[3] = 0b10; // cell 12, the second row's first: 2
        hash[35] = 0b11_00_00_00; // cell 143, the last: 3
        const cells = identiconCells(hash);
        expect(cells).toHaveLength(144);
        expect(cells.slice(0, 8)).toEqual([0, 1, 2, 3, 3, 2, 1, 0]);
        expect(cells[12]).toBe(2);
        expect(cells[143]).toBe(3);
        expect(cells.filter((v, i) => v && ![1, 2, 3, 4, 5, 6, 12, 143].includes(i))).toEqual([]);
        expect(IDENTICON_COLORS).toEqual(['#ffffff', '#d5e6f3', '#2d5775', '#2f99c9']);
    });

    it("offers Telegram's timers and says them long and short", () => {
        expect(TTL_CHOICES).toEqual([0, 5, 10, 30, 60, 3600, 86400, 604800]);
        expect(TTL_CHOICES.map(ttlLabel)).toEqual(['Off', '5 seconds', '10 seconds', '30 seconds', '1 minute', '1 hour', '1 day', '1 week']);
        expect(TTL_CHOICES.map(ttlShort)).toEqual(['', '5s', '10s', '30s', '1m', '1h', '1d', '1w']);
        expect(ttlLeft(7_000)).toBe('0:07');
        expect(ttlLeft(299_500)).toBe('5:00');
        expect(ttlLeft(3_601_000)).toBe('1:00:01');
        expect(ttlLeft(-5)).toBe('0:00');
    });

    it('names each state for the bar and the row', () => {
        expect(stateText('requested', 'Mari')).toBe('Waiting for Mari to accept');
        expect(stateText('offered', 'Mari')).toBe('Mari invites you to a Telegram secret chat');
        expect(stateText('ready', 'Mari')).toBe('End-to-end encrypted');
        expect(stateText('ended', 'Mari')).toBe('Secret chat ended');
        expect(stateText('elsewhere', 'Mari', 'phone')).toBe('Telegram secret chat on phone');
        expect(isMtproto({ kind: 'mtproto' })).toBe(true);
        expect(isMtproto({ kind: 'chat' })).toBe(false);
    });
});

describe('the chat list row', () => {
    async function list(rows?: ChatEntry[]) {
        const w = await world(rows);
        const el = document.createElement('aim-chat-list') as AimChatList;
        el.store = w.store;
        el.acc = ACC;
        el.chats = w.store.state.chats;
        document.body.appendChild(el);
        await el.updateComplete;
        const li = (jid: string) => el.shadowRoot!.querySelector<HTMLLIElement>(`li[data-jid="${jid}"]`)!;
        return { ...w, el, li };
    }

    it("wears Telegram's blue lock and the contact's picture, with where it stands for a preview", async () => {
        const { li } = await list();
        const ready = li(CHAT);
        expect(ready.dataset.secret).toBe('ready');
        const glyph = ready.querySelector('.kind-lock')!;
        expect(glyph.getAttribute('title')).toBe('Telegram secret chat');
        expect(glyph.classList.contains('kind-lock--telegram')).toBe(true);
        expect(glyph.classList.contains('kind-lock--off')).toBe(false);
        expect(glyph.querySelector('svg[data-icon=lock]')).not.toBeNull();
        // Before the name, as every glyph of the chat's kind (the user, 2026-11-17).
        expect(glyph.nextElementSibling!.classList.contains('name')).toBe(true);
        expect(ready.querySelector('svg[data-icon=telegram]')).toBeNull();
        expect(ready.querySelector('aim-avatar')!.jid).toBe(PEER);
        expect(ready.querySelector('.secret-state')!.textContent).toBe('End-to-end encrypted');
        // The contact's own row has none of it.
        const plain = li(PEER);
        expect(plain.dataset.secret).toBeUndefined();
        expect(plain.querySelector('.kind-lock')).toBeNull();
    });

    it('carries Accept and Decline on an offer, each answering it', async () => {
        const { transport, store, el, li } = await list();
        expect(li(CHAT).querySelector('.secret-offer')).toBeNull();
        const offer = li(OFFER);
        expect(offer.dataset.secret).toBe('offered');
        expect(offer.querySelector('.secret-state')!.textContent).toBe('invites you to a secret chat');
        offer.querySelector<HTMLButtonElement>('.secret-offer .accept')!.click();
        expect(transport.calls('mtproto', 'accept').map(([a]) => a)).toEqual([{ acc: ACC, chat: OFFER }]);
        transport.answer('mtproto', 'accept', OFFER);
        await flush();
        // Accepted: the chat opens.
        expect(store.state.openChat).toBe(OFFER);
        await el.updateComplete;
        li(OFFER).querySelector<HTMLButtonElement>('.secret-offer .decline')?.click();
        // Ready now, so the row no longer asks.
        expect(transport.calls('mtproto', 'decline')).toEqual([]);
    });

    it('declines an offer from its row, and strikes an ended chat', async () => {
        const { transport, li } = await list([contact(), secretRow(OFFER, 'offered'), secretRow(CHAT, 'ended')]);
        li(OFFER).querySelector<HTMLButtonElement>('.secret-offer .decline')!.click();
        expect(transport.calls('mtproto', 'decline').map(([a]) => a)).toEqual([{ acc: ACC, chat: OFFER }]);
        const ended = li(CHAT);
        expect(ended.querySelector('.name')!.classList.contains('name--ended')).toBe(true);
        expect(ended.querySelector('.secret-state')!.textContent).toBe('Secret chat ended');
    });
});

describe('the offer in the chat', () => {
    it('stands in for the composer with Decline and Accept, and waits while ours is unanswered', async () => {
        const { transport, store } = await world();
        const gate = document.createElement('aim-e2e-gate') as AimE2eGate;
        gate.store = store;
        gate.acc = ACC;
        gate.chat = store.state.chats.find((c) => c.jid === OFFER)!;
        document.body.appendChild(gate);
        await gate.updateComplete;
        expect(gate.shadowRoot!.querySelector('.why')!.textContent).toBe('Mari Kask invites you to a Telegram secret chat');
        gate.shadowRoot!.querySelector<HTMLButtonElement>('.decline')!.click();
        expect(transport.calls('mtproto', 'decline').map(([a]) => a)).toEqual([{ acc: ACC, chat: OFFER }]);
        gate.shadowRoot!.querySelector<HTMLButtonElement>('.accept')!.click();
        expect(transport.calls('mtproto', 'accept').map(([a]) => a)).toEqual([{ acc: ACC, chat: OFFER }]);
        // Ours, asked: the line waits for her.
        transport.event('mtproto', 'State', { acc: ACC, chat: OFFER, state: 'requested', reason: '', owner: 'desktop', key_hash: '', emoji: '', ttl: 0, layer: 144 });
        store.state.chats.find((c) => c.jid === OFFER)!.mtproto_state = 'requested';
        await gate.updateComplete;
        expect(gate.shadowRoot!.querySelector('.why')!.textContent).toContain('Waiting for Mari Kask to accept');
    });

    it('arrives as a Request and is told apart from the ready one', async () => {
        const { transport, store } = await world([contact()]);
        transport.event('mtproto', 'Request', { acc: ACC, chat: OFFER, peer: PEER, name: 'Mari Kask', date: 1 });
        expect(mtproto(store).info(ACC, OFFER).state).toBe('offered');
    });
});

describe('the bar and the timer', () => {
    async function bar() {
        const w = await world();
        const el = document.createElement('aim-e2e-bar') as AimE2eBar;
        el.store = w.store;
        el.acc = ACC;
        el.chat = w.store.state.chats.find((c) => c.jid === CHAT)!;
        el.name = 'Mari Kask';
        document.body.appendChild(el);
        await el.updateComplete;
        // `mtproto state` is asked once; its answer is the timer.
        w.transport.answer('mtproto', 'state', { state: 'ready', role: 'creator', owner: 'desktop', layer: 144, peer_layer: 144, ttl: 0, key_hash: '', emoji: '', hex: '', created: 0, rekeyed_at: 0 });
        await flush();
        await el.updateComplete;
        return { ...w, el };
    }

    // R8 review C-L5: a chat of libtacky's direct mode (secret chats between
    // two XMPP devices, parked to its 1.5) loads ended, reason `parked`: no
    // Telegram chat, and not ended by anyone.
    it('names a parked direct-mode chat a secret chat that needs a newer app, not an ended Telegram one', async () => {
        const w = await world();
        const el = document.createElement('aim-e2e-bar') as AimE2eBar;
        el.store = w.store;
        el.acc = ACC;
        el.chat = w.store.state.chats.find((c) => c.jid === CHAT)!;
        el.name = 'Mari Kask';
        document.body.appendChild(el);
        await el.updateComplete;
        w.transport.answer('mtproto', 'state', { state: 'ended', reason: 'parked', owner: '', ttl: 0, emoji: '' });
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('.label')!.textContent).toBe('Secret chat');
        expect(root.querySelector('.state')!.textContent).toBe('Needs a newer app.');
        expect(secretChatLabel({ state: 'ended', reason: 'peer' })).toBe('Telegram secret chat');
        expect(stateText('ended', 'Mari', '', 'peer')).toBe('Secret chat ended');
        expect(isParked({ state: 'ended', reason: 'parked' })).toBe(true);
    });

    it('names the chat and its state, and offers the timer and the key while ready', async () => {
        const { el } = await bar();
        const root = el.shadowRoot!;
        expect(root.querySelector('.bar')!.getAttribute('data-state')).toBe('ready');
        expect(root.querySelector('.label')!.textContent).toBe('Telegram secret chat');
        // Telegram's blue lock before the words, drawn only: they say it.
        const lock = root.querySelector('.glyph .kind-lock')!;
        expect(lock.classList.contains('kind-lock--telegram')).toBe(true);
        expect(lock.classList.contains('kind-lock--off')).toBe(false);
        expect(lock.getAttribute('aria-hidden')).toBe('true');
        expect(lock.querySelector('svg[data-icon=lock]')).not.toBeNull();
        expect(root.querySelector('.state')!.textContent).toBe('End-to-end encrypted');
        expect(root.querySelector('.ttl')!.getAttribute('title')).toBe('Self-destruct timer: Off');
        expect(root.querySelector('.ttl .short')).toBeNull();
        expect(root.querySelector('.key')).not.toBeNull();
    });

    it("picks one of Telegram's timers from its menu and shows it on the button", async () => {
        const { transport, store, el } = await bar();
        el.shadowRoot!.querySelector<HTMLButtonElement>('.ttl')!.click();
        const menu = store.ui.state.menu!;
        expect(menu.title).toBe('Self-destruct timer');
        expect(menu.items.map((i) => i.label)).toEqual(['Off', '5 seconds', '10 seconds', '30 seconds', '1 minute', '1 hour', '1 day', '1 week']);
        expect(menu.items.find((i) => i.checked)!.label).toBe('Off');
        menu.items.find((i) => i.label === '10 seconds')!.run();
        expect(transport.calls('mtproto', 'set_ttl').map(([a]) => a)).toEqual([{ acc: ACC, chat: CHAT, seconds: 10 }]);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.ttl .short')!.textContent).toBe('10s');
        // A refusal puts the timer back.
        transport.fail('mtproto', 'set_ttl', 'gateway down');
        await flush();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.ttl .short')).toBeNull();
        expect(mtproto(store).info(ACC, CHAT).ttl).toBe(0);
    });

    it("moves with the peer's timer (<State>), and opens the key sheet", async () => {
        const { transport, store, el } = await bar();
        transport.event('mtproto', 'State', { acc: ACC, chat: CHAT, state: 'ready', reason: '', owner: 'desktop', key_hash: '', emoji: '', ttl: 3600, layer: 144 });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.ttl .short')!.textContent).toBe('1h');
        el.shadowRoot!.querySelector<HTMLButtonElement>('.key')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'mtproto-key', props: { acc: ACC, chat: CHAT, name: 'Mari Kask' } });
    });
});

describe('the key sheet', () => {
    it('draws the identicon the hash says, the hex and the five emoji, in Telegram\'s words', async () => {
        const { transport, store } = await world();
        const el = document.createElement('aim-e2e-key-sheet') as AimE2eKeySheet;
        el.store = store;
        el.acc = ACC;
        el.chat = CHAT;
        el.name = 'Mari Kask';
        document.body.appendChild(el);
        await el.updateComplete;
        expect(transport.calls('mtproto', 'fingerprint').map(([a]) => a)).toEqual([{ acc: ACC, chat: CHAT }]);
        const hash = new Uint8Array(36);
        hash[0] = 0b11_10_01_00;
        hash[3] = 0b10;
        const b64 = btoa(String.fromCharCode(...hash));
        transport.answer('mtproto', 'fingerprint', { key_hash: b64, identicon: b64, hex: telegramHex(hash), emoji: ['🐳', '🍀', '🚲', '🎈', '🦉'] });
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        const rects = [...root.querySelectorAll('svg.identicon rect')];
        expect(rects).toHaveLength(144);
        expect(rects.slice(0, 4).map((r) => r.getAttribute('fill'))).toEqual(['#ffffff', '#d5e6f3', '#2d5775', '#2f99c9']);
        expect([rects[12]!.getAttribute('x'), rects[12]!.getAttribute('y'), rects[12]!.getAttribute('fill')]).toEqual(['0', '1', '#2d5775']);
        expect(rects.slice(4).filter((r, i) => i + 4 !== 12 && r.getAttribute('fill') !== '#ffffff')).toEqual([]);
        expect(root.querySelector('.emoji')!.textContent).toBe('🐳 🍀 🚲 🎈 🦉');
        expect(root.querySelector('.hex')!.textContent).toBe('E4 00 00 02  00 00 00 00\n00 00 00 00  00 00 00 00\n00 00 00 00  00 00 00 00\n00 00 00 00  00 00 00 00');
        expect(root.querySelector('.words')!.textContent!.trim()).toBe("If this image and text match on Mari Kask's device, end-to-end encryption is guaranteed.");
    });

    it("draws the mock's key too, every colour in it", () => {
        const cells = identiconCells(MOCK_KEY_HASH);
        expect(new Set(cells)).toEqual(new Set([0, 1, 2, 3]));
    });
});

describe('typing, both ways', () => {
    it("shows the peer's <Typing> for a few seconds, Telegram's having no stop", async () => {
        const { transport, store } = await world();
        vi.useFakeTimers();
        transport.event('mtproto', 'Typing', { acc: ACC, chat: CHAT });
        expect(typing(store).who(ACC, CHAT)).toEqual(['']);
        vi.advanceTimersByTime(MTPROTO_TYPING_MS - 100);
        transport.event('mtproto', 'Typing', { acc: ACC, chat: CHAT });
        vi.advanceTimersByTime(MTPROTO_TYPING_MS - 100);
        expect(typing(store).who(ACC, CHAT)).toEqual(['']);
        vi.advanceTimersByTime(200);
        expect(typing(store).who(ACC, CHAT)).toEqual([]);
    });

    it('says ours again every few seconds while the words keep coming, as Telegram lets it lapse', async () => {
        const { transport, store } = await world();
        vi.useFakeTimers();
        const sent = () => transport.calls('message', 'chat_state').map(([a]) => `${a.chat}:${a.state}`);
        typing(store).typed(ACC, CHAT, 'h');
        typing(store).typed(ACC, CHAT, 'he');
        expect(sent()).toEqual([`${CHAT}:composing`]);
        vi.advanceTimersByTime(REPEAT_MS - 1000);
        typing(store).typed(ACC, CHAT, 'hel');
        vi.advanceTimersByTime(1500);
        typing(store).typed(ACC, CHAT, 'hell');
        expect(sent()).toEqual([`${CHAT}:composing`, `${CHAT}:composing`]);
        // An ordinary chat is told once, as XEP-0085 says.
        transport.sent = [];
        typing(store).typed(ACC, PEER, 'h');
        vi.advanceTimersByTime(REPEAT_MS - 1000);
        typing(store).typed(ACC, PEER, 'hi');
        vi.advanceTimersByTime(REPEAT_MS - 1000);
        typing(store).typed(ACC, PEER, 'hi!');
        expect(transport.calls('message', 'chat_state').map(([a]) => `${a.chat}:${a.state}`)).toEqual([`${CHAT}:inactive`, `${PEER}:composing`]);
    });
});

describe('stickers and GIFs in the bubble', () => {
    function msg(over: Partial<Message>): Message {
        return { timestamp: 1000, is_outgoing: false, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, encryption: 'mtproto', ...over } as Message;
    }
    const done = (src: string): Transfer => ({ state: 'done', loaded: 9, total: 9, src, width: 0, height: 0, error: '' });

    async function draw(m: Message, transfers: Record<string, Transfer> = {}) {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = m;
        el.transfers = transfers;
        document.body.appendChild(el);
        await el.updateComplete;
        return el.shadowRoot!;
    }

    it('plays a GIF muted and looping once it is here, and marks it GIF before', async () => {
        const url = 'mtproto:555';
        const gif = msg({ content: media('', [attachment({ url, type: 'file', mime: 'video/mp4', name: 'gif.mp4', kind: 'animation', size: 120_000 })]) });
        const before = await draw(gif);
        expect(before.querySelector('.clip--idle.animation .gif-badge')!.textContent).toBe('GIF');
        document.body.innerHTML = '';
        const after = await draw(gif, { [url]: done('blob:gif') });
        const v = after.querySelector<HTMLVideoElement>('video.clip.animation')!;
        // Given its file and played while on screen (views/clips.ts, gif-animation.test.ts), never by `autoplay`.
        expect(['muted', 'playsinline'].every((a) => v.hasAttribute(a))).toBe(true);
        expect(v.hasAttribute('autoplay')).toBe(false);
        expect(v.hasAttribute('controls')).toBe(false);
    });

    it('draws a moving sticker still: its thumbnail, else its emoji, never a player; a picture one as ever', async () => {
        const url = 'mtproto:777';
        const thumb = 'data:image/webp;base64,UklGRg==';
        const webm = msg({ sticker: true, content: media('😺', [attachment({ url, type: 'file', mime: 'video/webm', name: 'sticker.webm', thumb, thumb_width: 128, thumb_height: 128 })]) });
        const still = await draw(webm, { [url]: done('blob:st') });
        expect(still.querySelector('video')).toBeNull();
        const img = still.querySelector('img.shot--sticker')!;
        expect(img.getAttribute('src')).toBe(thumb);
        expect(img.getAttribute('alt')).toBe('😺');
        document.body.innerHTML = '';
        const bare = await draw(msg({ sticker: true, content: media('🐶', [attachment({ url, type: 'file', mime: 'video/webm', name: 'sticker.webm' })]) }), { [url]: done('blob:st') });
        expect(bare.querySelector('video')).toBeNull();
        expect(bare.querySelector('.emoji-sticker')!.textContent).toBe('🐶');
        document.body.innerHTML = '';
        const tgs = msg({ sticker: true, content: media('🐳', [attachment({ url, type: 'file', mime: 'application/x-tgsticker', name: 'sticker.tgs' })]) });
        expect((await draw(tgs)).querySelector('.emoji-sticker')!.textContent).toBe('🐳');
        document.body.innerHTML = '';
        const tgsThumb = await draw(msg({ sticker: true, content: media('🐳', [attachment({ url, type: 'file', mime: 'application/x-tgsticker', name: 'sticker.tgs', thumb })]) }));
        expect(tgsThumb.querySelector('img.shot--sticker')!.getAttribute('src')).toBe(thumb);
        document.body.innerHTML = '';
        const webp = msg({ sticker: true, content: media('🦉', [attachment({ url, type: 'image', mime: 'image/webp', name: 'sticker.webp' })]) });
        expect((await draw(webp, { [url]: done('blob:p') })).querySelector('img.shot--sticker')).not.toBeNull();
    });

    it('opens the pack on a tap on a still sticker', async () => {
        const root = await draw(msg({ sticker: true, sticker_pack_uri: 'xmpp:p', content: media('🐳', [attachment({ url: 'mtproto:9', type: 'file', mime: 'application/x-tgsticker', name: 'sticker.tgs' })]) }));
        const host = (root as ShadowRoot).host;
        const got: CustomEvent[] = [];
        host.addEventListener('open-sticker', (e) => got.push(e as CustomEvent));
        root.querySelector<HTMLElement>('.emoji-sticker')!.click();
        expect(got.length).toBe(1);
        expect(got[0].detail.name).toBe('🐳');
    });

    it("shows a message's timer, and once read what is left of it", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000_000_000);
        const unread = await draw(msg({ ttl: 30, content: { type: 'text', body: 'gone soon' } }));
        // Signal's pie beside the time: whole before it is read, the words in the title.
        expect(unread.querySelector('.meta .ttl')!.textContent!.trim()).toBe('');
        expect(unread.querySelector('.meta .ttl')!.getAttribute('title')).toBe('Self-destruct timer: 30 seconds');
        expect(unread.querySelector<SVGElement>('.meta .ttl svg.ttl-pie')!.dataset.left).toBe('1.00');
        document.body.innerHTML = '';
        const read = await draw(msg({ ttl: 30, expires_at: (1_000_000_000 + 7_000) * 1000, content: { type: 'text', body: 'gone soon' } }));
        // Seven of thirty seconds left: the pie nearly empty, the time left in the title.
        expect(read.querySelector<SVGElement>('.meta .ttl svg.ttl-pie')!.dataset.left).toBe('0.23');
        expect(read.querySelector('.meta .ttl')!.getAttribute('title')).toBe('Self-destruct timer: 30 seconds · 0:07');
    });

    it('sends a sticker into a secret chat as into any chat', async () => {
        const { transport, store } = await world();
        void store.api.wire.stickers.send({ acc: ACC, jid: CHAT, pack_id: 'p', sticker_id: 's' });
        expect(transport.calls('stickers', 'send').map(([a]) => a.jid)).toEqual([CHAT]);
    });
});

describe('what a secret chat refuses', () => {
    const own: Message = { timestamp: 5, is_outgoing: true, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, server_status: '', content: { type: 'text', body: 'mine' } } as Message;

    it('offers no Edit and no Forward on its messages, which an ordinary chat has', async () => {
        const { store } = await world();
        const secret = store.state.chats.find((c) => c.jid === CHAT)!;
        const plain = store.state.chats.find((c) => c.jid === PEER)!;
        const labels = (chat: ChatEntry) => menuItems('message', { acc: ACC, chat, message: own }, store).map((i) => i.label);
        expect(labels(plain)).toEqual(expect.arrayContaining(['Edit', 'Forward…', 'Reply', 'Delete…']));
        expect(labels(secret)).not.toContain('Edit');
        expect(labels(secret)).not.toContain('Forward…');
        expect(labels(secret)).toEqual(expect.arrayContaining(['Reply', 'Delete…']));
    });

    it('says why in one line', async () => {
        const { store } = await world();
        const toast = vi.spyOn(store.ui, 'toast');
        mtproto(store).refuse('edit');
        mtproto(store).refuse('react');
        mtproto(store).refuse('forward');
        expect(toast.mock.calls.map(([text]) => text)).toEqual([
            'Messages in a Telegram secret chat cannot be edited',
            'A Telegram secret chat has no reactions',
            'Messages cannot be forwarded into or out of a Telegram secret chat',
        ]);
        expect(refusalText('other')).toBe('A Telegram secret chat cannot do this');
    });

    it('has the mock refuse an edit or a reaction there, as libtacky does', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const [row] = await backend.request<Array<{ id: string }>>('message', 'history', { acc: ACC, chat: SECRET_CHAT, limit: 1 });
        await expect(backend.request('message', 'react', { acc: ACC, chat: SECRET_CHAT, id: row!.id, emoji: '👍' })).rejects.toThrow(/MTPROTO REFUSED reaction/);
        await backend.stop();
    });

    it('menus the chat as Telegram does: the key, the timer, clear, end and delete; and nothing of an address', async () => {
        const { store } = await world();
        const secret = store.state.chats.find((c) => c.jid === CHAT)!;
        mtproto(store).info(ACC, CHAT);
        const header = menuItems('chat-header', { acc: ACC, chat: { ...secret, mtproto_state: 'ready' } }, store).map((i) => i.label);
        expect(header).toEqual(expect.arrayContaining(['Encryption key…', 'Self-destruct timer: Off', 'Clear history…', 'End secret chat…', 'Delete secret chat…']));
        const row = menuItems('chat-row', { acc: ACC, chat: secret }, store).map((i) => i.label);
        expect(row).not.toContain('Copy address');
        expect(row).not.toContain('Block…');
        const offer = menuItems('chat-row', { acc: ACC, chat: store.state.chats.find((c) => c.jid === OFFER)! }, store).map((i) => i.label);
        expect(offer).toEqual(expect.arrayContaining(['Accept secret chat', 'Decline']));
    });
});

describe('starting one', () => {
    it("is the kind a Telegram contact whose gateway relays them takes, and opens the chat it makes", async () => {
        const { transport, store } = await world([contact(), chatRow({ jid: 'pavel@another.im', source: 'roster' })]);
        // The one "Start secret chat" (2026-11-02): a Telegram secret chat is its kind for her alone.
        const start = (jid: string) => menuItems('chat-header', { acc: ACC, chat: store.state.chats.find((c) => c.jid === jid)! }, store).find((i) => i.label === 'Start secret chat');
        const telegram = (jid: string) => start(jid)!.context!.find((c) => c.label === 'Telegram secret chat')!;
        expect(telegram('pavel@another.im')).toMatchObject({ disabled: true, subtitle: 'Only with Telegram contacts' });
        expect(telegram(PEER)).toMatchObject({ disabled: false, checked: true });
        const info = menuItems('contact-info', { acc: ACC, jid: PEER, chat: null, kind: 'contact', address: PEER }, store).map((i) => i.label);
        expect(info).toContain('Start secret chat');
        start(PEER)!.run();
        expect(transport.calls('mtproto', 'start').map(([a]) => a)).toEqual([{ acc: ACC, jid: PEER }]);
        transport.answer('mtproto', 'start', `${PEER.replace('@', '+e2e-9@')}`);
        await flush();
        expect(store.state.openChat).toBe(`${PEER.replace('@', '+e2e-9@')}`);
    });

    it('says why when it cannot', async () => {
        const { transport, store } = await world([contact()]);
        const toast = vi.spyOn(store.ui, 'toast');
        void mtproto(store).start(ACC, PEER);
        transport.fail('mtproto', 'start', 'MTPROTO REFUSED unsupported');
        await flush();
        expect(toast.mock.calls[0]![0]).toBe('Could not start a Telegram secret chat: MTPROTO REFUSED unsupported');
    });

    it('lists, on the contact, the ones another device of ours owns', async () => {
        const { transport, store } = await world([contact()]);
        expect(mtproto(store).elsewhere(ACC, PEER)).toEqual([]);
        transport.answer('mtproto', 'chats', [
            { chat: `${PEER.replace('@', '+e2e-77@')}`, peer: PEER, owner: 'phone', state: 'elsewhere' },
            { chat: CHAT, peer: PEER, owner: 'desktop', state: 'ready' },
        ] as unknown as JsonValue);
        await flush();
        expect(mtproto(store).elsewhere(ACC, PEER).map((c) => c.owner)).toEqual(['phone']);
    });
});

describe('the nudge', () => {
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

    it('says a secret message waits, with no text, under the chat or else the contact', async () => {
        const { transport, store } = await world([contact(), secretRow(CHAT, 'ready')]);
        const n = new Recorder();
        new Notifications(store, n, () => false);
        transport.event('mtproto', 'Nudge', { acc: ACC, chat: CHAT });
        transport.event('mtproto', 'Nudge', { acc: ACC, chat: PEER.replace('@', '+e2e-77@'), peer: PEER });
        expect(n.shown.map(([k, a]) => [k, a.title, a.body])).toEqual([
            [keyFor(ACC, CHAT), 'Mari Kask', 'New message in your Telegram secret chat with Mari Kask'],
            [keyFor(ACC, PEER), 'Mari Kask', 'New message in your Telegram secret chat with Mari Kask'],
        ]);
    });

    // interop #67: the window looks focused, but the page hid the open chat
    // (`chats hide`, the window minimised or behind another app).
    it('is told for the open chat once the page hid it, quiet while it is on screen', async () => {
        const { transport, store } = await world([contact(), secretRow(CHAT, 'ready')]);
        void store.openChat(CHAT, ACC);
        await flush();
        let shown = true;
        const n = new Recorder();
        new Notifications(store, n, () => true, { screen: () => shown });
        transport.event('mtproto', 'Nudge', { acc: ACC, chat: CHAT });
        expect(n.shown).toEqual([]);
        shown = false;
        transport.event('mtproto', 'Nudge', { acc: ACC, chat: CHAT });
        expect(n.shown.map(([k]) => k)).toEqual([keyFor(ACC, CHAT)]);
    });
});

describe('the mock', () => {
    it('has a ready chat with Mari, her contact capable, and offers another on demand', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const rows = store.state.chats;
        expect(rows.find((c) => c.jid === TELEGRAM_PEER)?.mtproto_capable).toBe(true);
        expect(rows.find((c) => c.jid === SECRET_CHAT)).toMatchObject({ kind: 'mtproto', peer: TELEGRAM_PEER, mtproto_state: 'ready' });
        backend.notify('mock', 'mtprotoOffer', {});
        await new Promise((r) => setTimeout(r, 50));
        expect(store.state.chats.find((c) => c.jid === `${TELEGRAM_PEER.replace('@', '+e2e-2002@')}`)?.mtproto_state).toBe('offered');
        const key = await backend.request<Record<string, JsonValue>>('mtproto', 'fingerprint', { acc: ACC, chat: SECRET_CHAT });
        expect(key.hex).toBe(telegramHex(MOCK_KEY_HASH));
        await backend.stop();
    });
});

describe("a secret chat's files (libtacky 1.1.3: mtproto:<id>/<chat tag>/<name>, kept sealed)", () => {
    const NEW = 'mtproto:5077001/3f1c9a07b2d45e86/harbour.png';
    const OLD = 'mtproto:5077001/harbour.png';

    it('reads the name from either shape of url', () => {
        expect(isMtprotoUrl(NEW) && isMtprotoUrl(OLD) && isMtprotoUrl('MTPROTO:1/a')).toBe(true);
        expect(isMtprotoUrl('https://x/y.png') || isMtprotoUrl('p2p:ab/c')).toBe(false);
        expect(mtprotoFileName(NEW)).toBe('harbour.png');
        expect(mtprotoFileName(OLD)).toBe('harbour.png');
        // A name of 16 hex digits alone is a name, not a tag.
        expect(mtprotoFileName('mtproto:9/0123456789abcdef')).toBe('0123456789abcdef');
        expect(mtprotoFileName('mtproto:9/0123456789abcdef/a b.pdf')).toBe('a b.pdf');
        expect(mtprotoFileName('mtproto:9')).toBe('');
        expect(mtprotoFileName('https://x/y.png')).toBe('');
    });

    function backendWith(onDisk: Set<string>, fail = '') {
        const calls: string[] = [];
        const api = {
            fileDownload: async (_acc: string, url: string) => {
                calls.push(`download ${url}`);
                if (fail) throw new Error(fail);
                onDisk.add(url);
                return '';
            },
            fileRead: async (_acc: string, url: string) => {
                calls.push(`read ${url}`);
                if (!onDisk.has(url)) throw new Error('file is not on disk');
                return new Uint8Array([1, 2, 3]);
            },
            fileThumbnail: async () => null,
            settingGet: async () => '',
        } as unknown as TackyApi;
        vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:tg', revokeObjectURL: () => undefined }));
        const att = new Attachments(api, () => undefined);
        att.useAccount(() => ACC);
        att.useContactTest(() => true);
        return { att, calls };
    }

    const settle = async () => {
        for (let i = 0; i < 5; i++) await flush();
    };

    it('is never fetched by itself: a row waits for a tap, unless the device holds it already', async () => {
        for (const url of [NEW, OLD]) {
            const { att, calls } = backendWith(new Set());
            att.want(url, { auto: true, mime: 'application/pdf', from: PEER });
            await settle();
            expect(att.get(url)?.state).toBe('idle');
            expect(calls).toEqual([`read ${url}`]);
        }
        const { att, calls } = backendWith(new Set([NEW]));
        att.want(NEW, { auto: true, mime: 'application/pdf', from: PEER });
        await settle();
        expect(att.get(NEW)).toMatchObject({ state: 'done', loaded: 3 });
        expect(calls).toEqual([`read ${NEW}`]);
    });

    it('a tap has the backend download it, then reads it through file read (no local path)', async () => {
        const { att, calls } = backendWith(new Set());
        att.want(NEW, { mime: 'application/pdf' });
        await settle();
        expect(calls).toEqual([`download ${NEW}`, `read ${NEW}`]);
        expect(att.get(NEW)).toMatchObject({ state: 'done', loaded: 3, total: 3 });
        // Open and Save get the same bytes, asked of the backend again.
        expect([...(await att.bytes(NEW))]).toEqual([1, 2, 3]);
        expect(calls.slice(2)).toEqual([`download ${NEW}`, `read ${NEW}`]);
    });

    it('a download the gateway refuses ends failed, with its words; progress shows while it runs', async () => {
        const { att } = backendWith(new Set(), 'download: the gateway has no such file');
        att.want(OLD, { mime: 'application/pdf' });
        att.progress(OLD, 10, 40);
        expect(att.get(OLD)).toMatchObject({ state: 'active', loaded: 10, total: 40 });
        await settle();
        expect(att.get(OLD)).toMatchObject({ state: 'failed', error: expect.stringContaining('no such file') });
        // Not a transfer in hand: nothing moves.
        att.progress(OLD, 20, 40);
        expect(att.get(OLD)?.state).toBe('failed');
    });

    it("the mock's picture from Mari opens only once downloaded, kept sealed", async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const api = new TackyApi(backend);
        await expect(api.fileRead(ACC, SECRET_PHOTO_URL)).rejects.toThrow(/not on disk/);
        const updates: JsonValue[] = [];
        backend.on('file', 'Update', (a) => updates.push(a.state ?? ''));
        expect(await api.fileDownload(ACC, SECRET_PHOTO_URL)).toBe('');
        expect((await api.fileRead(ACC, SECRET_PHOTO_URL)).byteLength).toBeGreaterThan(100);
        await flush();
        expect(updates).toEqual(['active', 'done']);
        await backend.stop();
    });
});
