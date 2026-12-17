// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MUX_ROOM } from '../src/protocol/mock/mux.js';
import { chatKey, type ChatEntry } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { mux } from '../src/state/mux.js';
import { muxVoice } from '../src/state/mux-voice.js';
import { chatSelection } from '../src/state/chat-selection.js';
import { gridKey, groupCallGrid } from '../src/state/group-call-grid.js';
import '../src/views/features.js';
import '../src/views/calls.js';
import '../src/views/chat-list.js';
import '../src/views/mux-space.js';
import type { AimChatList } from '../src/views/chat-list.js';
import { waitUntil } from './timing.js';

/*
 * The chat list's rows as markup, every kind the mock gives: a contact, a
 * room, a private message, the secret chats, the chat with oneself; picked
 * in selection mode, with a row's swipe buttons out, a pinned row dragged;
 * a MUX room's one row and its page beside the chat (its channels under
 * their categories, a channel not joined, a voice channel with who is in
 * it), a voice channel shown on a row of its own, and the live channel of
 * the call we are in on its room's page. The list's
 * search field too. A change to how the rows are built must leave this
 * markup as it is: the tests, the WebKit smoke, row-swipe.ts and
 * pin-drag.ts select on it.
 *
 * Normalised: no lit comments, whitespace between tags dropped, class
 * tokens in their order without the blanks, a button's type="button" left
 * out (none of these sits in a form), and an <aim-avatar>'s properties
 * written as attributes.
 */

const ACC = 'ann@another.im';
const VOICE = 'another.voice@mux.another.im';
const RELEASES = 'another.releases@mux.another.im';

const AVATAR_PROPS = ['acc', 'jid', 'nick', 'name', 'via', 'mark', 'ring'] as const;

function serialize(n: Node, depth = 0): string {
    const pad = '  '.repeat(depth);
    if (n.nodeType === Node.TEXT_NODE) {
        const s = (n.textContent ?? '').replace(/\s+/g, ' ').trim();
        return s ? `${pad}"${s}"\n` : '';
    }
    if (n.nodeType !== Node.ELEMENT_NODE) return '';
    const el = n as Element;
    const tag = el.tagName.toLowerCase();
    const attrs: string[] = [];
    for (const a of [...el.attributes].sort((x, y) => x.name.localeCompare(y.name))) {
        if (tag === 'button' && a.name === 'type' && a.value === 'button') continue;
        const v = a.name === 'class' ? a.value.split(/\s+/).filter(Boolean).join(' ') : a.value.replace(/\s+/g, ' ').trim();
        if (a.name === 'class' && !v) continue;
        attrs.push(`${a.name}="${v}"`);
    }
    if (tag === 'aim-avatar') {
        const p = el as unknown as Record<string, unknown>;
        for (const k of AVATAR_PROPS) if (p[k]) attrs.push(`.${k}="${String(p[k])}"`);
        if (p.room) attrs.push('.room');
    }
    let out = `${pad}<${tag}${attrs.length ? ' ' + attrs.join(' ') : ''}>\n`;
    for (const c of el.childNodes) out += serialize(c, depth + 1);
    return out;
}

function rows(root: ShadowRoot): string {
    return [...root.querySelectorAll('ul.chats > li, ul.contacts > li, ul.gateway-chats > li, p.empty')].map((li) => serialize(li)).join('\n');
}

async function world() {
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 4000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    return { backend, store };
}

async function list(store: Store): Promise<{ el: AimChatList; root: ShadowRoot; off: () => void; settle: () => Promise<void> }> {
    const el = document.createElement('aim-chat-list') as AimChatList;
    Object.assign(el, { store, acc: ACC, chats: store.state.chats });
    document.body.appendChild(el);
    await el.updateComplete;
    const feed = () => (el.chats = [...store.state.chats]);
    const off = store.subscribe(feed);
    const offMux = mux(store).subscribe(feed);
    const settle = async () => {
        feed();
        el.requestUpdate();
        await el.updateComplete;
    };
    return { el, root: el.shadowRoot!, off: () => (off(), offMux()), settle };
}

/** A MUX room's page, the panel beside the chat (views/mux-space.ts), and its rows as markup. */
async function page(store: Store): Promise<{ root: ShadowRoot; settle: () => Promise<void> }> {
    const el = document.createElement('aim-mux-space');
    Object.assign(el, { store, acc: ACC, jid: MUX_ROOM, inline: true });
    document.body.appendChild(el);
    await el.updateComplete;
    const settle = async () => {
        el.requestUpdate();
        await el.updateComplete;
    };
    return { root: el.shadowRoot!, settle };
}

function pageRows(root: ShadowRoot): string {
    return [...root.querySelectorAll('ul.channels > li, ul.adds > li, ul.dms > li')].map((li) => serialize(li)).join('\n');
}

/** The mock's knocks and pictures land on timers; the rows are read once they have. */
const quiet = () => new Promise((r) => setTimeout(r, 2200));

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-20T12:00:00Z'));
});

afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
    localStorage.clear();
});

describe("the chat list's rows, as markup", () => {
    it('every row of the mock, then picked in selection mode, a swipe out and a pinned row dragged; the search field', async () => {
        const { store } = await world();
        await waitUntil(() => store.state.chats.length > 5);
        await quiet();
        const { el, root, off, settle } = await list(store);
        await settle();
        expect(rows(root)).toMatchSnapshot('plain');
        const lis = [...root.querySelectorAll<HTMLElement>('ul.chats > li')];
        const first = lis[0]!.dataset.jid!;
        chatSelection(store).start(chatKey(ACC, first));
        await settle();
        expect(rows(root)).toMatchSnapshot('picking');
        chatSelection(store).clear();
        const pinned = lis.find((l) => l.dataset.pinned !== undefined) ?? lis[1]!;
        const p = el as unknown as { revealKey: string; pinDragKey: string; pinDrop: unknown };
        p.revealKey = chatKey(ACC, lis[2]!.dataset.jid!);
        p.pinDragKey = chatKey(ACC, pinned.dataset.jid!);
        p.pinDrop = { key: chatKey(ACC, lis[3]!.dataset.jid!), edge: 'before' };
        await settle();
        expect(rows(root)).toMatchSnapshot('swipe and pin-drag');
        p.revealKey = '';
        p.pinDragKey = '';
        p.pinDrop = null;
        root.querySelector<HTMLButtonElement>('button.find')!.click();
        await settle();
        expect(serialize(root.querySelector('.search-row')!)).toMatchSnapshot('search row');
        off();
    });

    it('a MUX room one row, with a voice channel and another on rows of their own', async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', { listed: [VOICE, RELEASES] });
        await waitUntil(() => store.state.chats.some((c) => c.mux_room));
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        muxVoice(store).info(ACC, VOICE);
        await waitUntil(() => !!muxVoice(store).peekInfo(ACC, VOICE));
        await quiet();
        const { root, off, settle } = await list(store);
        await waitUntil(() => !!root.querySelector(`li.mux-voice[data-jid="${VOICE}"]`));
        await settle();
        expect(rows(root)).toMatchSnapshot('mux row');
        off();
    });

    it("a MUX room's page (the panel): its channels, one not joined, a voice one with who is in it", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', { unjoined: [RELEASES] });
        await waitUntil(() => store.state.chats.some((c) => c.mux_room));
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        muxVoice(store).info(ACC, VOICE);
        await waitUntil(() => !!muxVoice(store).peekInfo(ACC, VOICE));
        muxVoice(store).watch(ACC, VOICE);
        await waitUntil(() => (muxVoice(store).occupants(ACC, VOICE)?.length ?? 0) > 0);
        await quiet();
        const { root, settle } = await page(store);
        await waitUntil(() => root.querySelectorAll('ul.channels li[data-jid]').length >= 3);
        await settle();
        expect(pageRows(root)).toMatchSnapshot('mux space page');
        muxVoice(store).unwatch(ACC, VOICE);
    });

    it("the live voice channel of our call on its room's page, with who is in it", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', { listed: [VOICE] });
        await waitUntil(() => store.state.chats.some((c) => c.mux_room));
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        void muxVoice(store).join(ACC, VOICE, MUX_ROOM);
        await waitUntil(() => groupCallGrid(store).call(gridKey(ACC, VOICE))?.phase === 'live');
        await quiet();
        const { root, settle } = await page(store);
        await waitUntil(() => {
            void settle();
            return !!root.querySelector(`li.live[data-jid="${VOICE}"]`) && root.querySelectorAll('ul.channels > li.people').length === 4;
        });
        await settle();
        // The call's clock is not drawn on the page; Connecting… or Live only.
        expect(pageRows(root)).toMatchSnapshot('mux space live voice');
        await groupCallGrid(store).leave(gridKey(ACC, VOICE));
    });
    it('a long list of crafted rows without a store: windowed, mutes, mentions, a followed room, a failed send', async () => {
        const chats: ChatEntry[] = [];
        for (let i = 0; i < 300; i++) {
            const room = i % 5 === 0;
            chats.push({
                jid: room ? `room${i}@conference.example.org` : `u${i}@example.org`,
                name: i % 7 === 0 ? '' : `Person ${i}`,
                groupchat: room,
                autojoin: room,
                last_activity: 1_763_640_000 - i * 3600,
                unread: i % 3 === 0 ? i : 0,
                unread_mentions: i % 9 === 0 ? 1 : 0,
                approved: true,
                groups: [],
                ...(i % 4 === 0 ? { muted: 1 } : {}),
                ...(i % 11 === 0 ? { pinned: (i % 3) + 1 } : {}),
                ...(room && i % 10 === 0 ? { followed: true, room_state: 'left' } : room ? { room_state: 'joined' } : {}),
                ...(i % 8 === 1
                    ? { last_message: { timestamp: 1_763_640_000 - i * 3600, is_outgoing: true, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, failed: true, content: { type: 'text', body: `words ${i}` } } }
                    : i % 2 === 0
                      ? { last_message: { timestamp: 1_763_640_000 - i * 3600, is_outgoing: false, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, from: 'bob', content: { type: 'text', body: `words ${i}` } } }
                      : {}),
            } as ChatEntry);
        }
        const el = document.createElement('aim-chat-list') as AimChatList;
        Object.assign(el, { acc: ACC, chats });
        document.body.appendChild(el);
        await el.updateComplete;
        expect(rows(el.shadowRoot!)).toMatchSnapshot('crafted');
    });
});
