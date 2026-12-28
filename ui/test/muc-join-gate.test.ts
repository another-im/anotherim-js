// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args, InboundFrame, JsonValue } from '../src/protocol/frames.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { joinErrorText, joinFailure, roomGate, roomStatusLine } from '../src/state/chat-actions.js';
import { drafts } from '../src/state/drafts.js';
import { roomAway } from '../src/state/room-away.js';
import { Store } from '../src/state/store.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimMucDetails } from '../src/views/muc-details.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/composer.js';
import '../src/views/muc-details.js';
import { WAIT, waitUntil } from './timing.js';

/*
 * A room we cannot write to (the user, 2026-10-18: a friend's join failed,
 * the room said "Not joined", and the composer took a message that then
 * failed): a refused join says why over the composer, in our words for
 * libtacky's `room_error`, with Try again; the composer is disabled with the
 * draft kept; a room on its way in keeps the composer as ever, since
 * libtacky writes a message after the join presence; the room page says
 * the same reason.
 */

const ROOM = 'tacky@conference.another.im';

const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms));

type Shadowed = HTMLElement & { updateComplete: Promise<unknown>; shadowRoot: ShadowRoot };

function room(over: Partial<ChatEntry> = {}): ChatEntry {
    return {
        jid: `${ROOM}?join`,
        name: 'tacky',
        groupchat: true,
        autojoin: true,
        approved: true,
        groups: [],
        last_activity: 1,
        unread: 0,
        unread_mentions: 0,
        ...over,
    } as ChatEntry;
}

describe('the words for a failed join', () => {
    it('names each condition, and falls back to libtacky words', () => {
        expect(joinFailure(room({ room_state: 'error', room_error: 'registration-required' }))).toBe('This room is for members only.');
        expect(joinFailure(room({ room_state: 'error', room_error: 'forbidden' }), { banned: true, text: 'Go away' })).toBe('You are banned from this room.');
        expect(joinFailure(room({ room_state: 'error', room_error: 'conflict' }))).toBe('Someone in this room already uses your nickname.');
        expect(joinFailure(room({ room_state: 'error', room_error: 'remote-server-timeout' }))).toBe("The room's server did not answer.");
        expect(joinFailure(room({ room_state: 'error', room_reason: 'Could not join room' }))).toBe('Could not join room');
    });

    it('forbidden is a ban only where the room says so: else its own words, else plain ones (issue #336)', () => {
        // libtacky's row says "You are banned from this room" for every forbidden.
        const forbidden = room({ room_state: 'error', room_error: 'forbidden', room_reason: 'You are banned from this room' });
        expect(joinFailure(forbidden, { banned: false, text: 'You are not a member of this group on Telegram.' })).toBe('You are not a member of this group on Telegram.');
        expect(joinFailure(forbidden, { banned: false, text: '' })).toBe('You may not join this room now.');
        expect(joinFailure(forbidden)).toBe('You may not join this room now.');
        // A libtacky that puts the room's words on the row.
        expect(joinFailure({ ...forbidden, room_reason: 'Members of the club only' })).toBe('Members of the club only');
        expect(roomGate(forbidden, true)).toEqual({ why: 'You may not join this room now.', failed: true, nick: false });
        expect(roomStatusLine(forbidden, false, undefined, { banned: false, text: 'Not yet' })).toBe('Join failed: Not yet');
        expect(joinErrorText(new Error('You are banned from this room'))).toBe('You may not join this room now.');
    });

    it('gates a failed room, with the nickname offer for one in use', () => {
        expect(roomGate(room({ room_state: 'error', room_error: 'forbidden' }), true)).toEqual({
            why: 'You may not join this room now.',
            failed: true,
            nick: false,
        });
        expect(roomGate(room({ room_state: 'error', room_error: 'conflict' }), true)?.nick).toBe(true);
        expect(roomGate(room({ room_state: 'error' }), true)?.why).toBe('The room did not let you in.');
        expect(roomGate(room({ room_state: 'error' }), true)?.nick).toBe(false);
    });

    it('offers another nickname when the room refuses the one we have, with its own words', () => {
        // xsf@muc.xmpp.org: "Your nick name is too long" as policy-violation.
        const tooLong = roomGate(room({ room_state: 'error', room_error: 'policy-violation', room_reason: 'Your nick name is too long' }), true);
        expect(tooLong).toEqual({ why: 'Your nick name is too long', failed: true, nick: true });
        expect(roomGate(room({ room_state: 'error', room_error: 'not-acceptable', room_reason: 'Bad nick' }), true)).toEqual({
            why: 'Bad nick',
            failed: true,
            nick: true,
        });
        expect(roomGate(room({ room_state: 'error', room_error: 'jid-malformed' }), true)?.nick).toBe(true);
        expect(roomGate(room({ room_state: 'error', room_error: 'policy-violation' }), true)).toEqual({
            why: 'The room did not let you in.',
            failed: true,
            nick: true,
        });
        for (const room_error of ['forbidden', 'registration-required', 'not-authorized', 'item-not-found']) {
            expect(roomGate(room({ room_state: 'error', room_error }), true)?.nick).toBe(false);
        }
    });

    it('gates a left room, never one joining, set to join, or offline', () => {
        expect(roomGate(room({ room_state: 'idle', autojoin: false }), true)).toEqual({ why: 'You are not in this room.', failed: false, nick: false, left: true });
        expect(roomGate(room({ room_state: 'disconnected' }), true)?.failed).toBe(false);
        expect(roomGate(room({ room_state: 'joining' }), true)).toBeNull();
        expect(roomGate(room({ room_state: 'joined' }), true)).toBeNull();
        expect(roomGate(room({ room_state: 'idle', autojoin: true }), true)).toBeNull();
        expect(roomGate(room({ room_state: 'error', room_error: 'forbidden' }), false)).toBeNull();
        expect(roomGate(room({ groupchat: false, jid: 'a@b', room_state: 'error' }), true)).toBeNull();
    });
});

/** The mock backend with the room open, the frames the page sent, and a way to restate the room's row. */
async function page() {
    const transport = new MockTransport({ autoScript: false });
    let inject: (f: InboundFrame) => void = () => undefined;
    const start = transport.start.bind(transport);
    transport.start = (fn) => {
        inject = fn;
        return start(fn);
    };
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await store.openChat(ROOM);
    // The mock's row is the room's bare JID; libtacky's carries `?join`.
    const chat = store.state.openChat;
    const sent: Array<[string, string, Args]> = [];
    const notify = backend.notify.bind(backend);
    vi.spyOn(backend, 'notify').mockImplementation((m, n, a) => {
        sent.push([m, n, a ?? {}]);
        notify(m, n, a);
    });
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation((m, n, a) => {
        sent.push([m, n, a ?? {}]);
        return request(m, n, a);
    });
    const frames = (m: string, n: string) => sent.filter((f) => f[0] === m && f[1] === n).map((f) => f[2]);
    const view = document.createElement('aim-chat-view') as AimChatView;
    const draw = () => {
        const s = store.state;
        view.acc = s.activeAccount;
        view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
        view.messages = s.messages;
    };
    view.store = store;
    draw();
    store.subscribe(draw);
    document.body.appendChild(view);
    // Connected, as the mock says after its start-up.
    await waitUntil(() => store.state.connState[store.state.activeAccount] === 'connected');
    // The room on screen is read up to its newest message (`chats view`), and
    // the mock answers it by saying the row again, its own `joined` with
    // unread 0: on a loaded machine that came after a test's restated row and
    // undid it (the gate gone, the header back to the room's line). Wait for
    // it first, so the rows a test says are the last word.
    await waitUntil(() => store.state.chats.find((c) => c.jid === store.state.openChat)?.unread === 0);
    const acc = store.state.activeAccount;
    const redraw = async () => {
        await settle(60);
        await view.updateComplete;
        await composer()?.updateComplete;
        await gate()?.updateComplete;
    };
    const composer = () => view.shadowRoot!.querySelector('aim-composer') as (Shadowed & { disabled: boolean; value: string }) | null;
    const gate = () => view.shadowRoot!.querySelector('aim-room-gate') as Shadowed | null;
    const row = (over: Partial<ChatEntry>) => {
        const now = store.state.chats.find((c) => c.jid === chat)!;
        const { acc: _acc, ...item } = { ...now, ...over } as ChatEntry & { acc?: string };
        inject(['event', 'chatlist', 'Item', { acc, item: item as unknown as JsonValue }]);
    };
    const event = (module: string, name: string, args: Record<string, JsonValue>) => inject(['event', module, name, args]);
    const done = async () => {
        await backend.stop();
        view.remove();
    };
    await redraw();
    return { store, acc, chat, view, frames, composer, gate, row, event, redraw, done };
}

describe('a room we cannot write to', () => {
    it('says why a join failed over a disabled composer that keeps the draft, and Try again joins', async () => {
        const p = await page();
        expect(p.store.state.connState[p.acc]).toBe('connected');
        drafts(p.store).setText(p.acc, p.chat, 'hello room');
        p.row({ room_state: 'error', room_error: 'registration-required', room_reason: 'Membership required to join' });
        await p.redraw();
        const gate = p.gate()!;
        expect(gate).not.toBeNull();
        expect(gate.shadowRoot.querySelector('.why')!.textContent).toBe('This room is for members only.');
        const composer = p.composer()!;
        expect(composer.disabled).toBe(true);
        const area = composer.shadowRoot.querySelector('textarea')!;
        expect(area.disabled).toBe(true);
        expect(area.value).toBe('hello room');
        // Submitted anyway, nothing goes and the text stays.
        const composed = vi.fn();
        composer.addEventListener('compose', composed);
        composer.shadowRoot.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        expect(composed).not.toHaveBeenCalled();
        expect(drafts(p.store).get(p.acc, p.chat).text).toBe('hello room');

        const retry = gate.shadowRoot.querySelector<HTMLButtonElement>('.join')!;
        expect(retry.textContent!.trim()).toBe('Try again');
        expect(gate.shadowRoot.querySelector('.nick')).toBeNull();
        retry.click();
        expect(p.frames('bookmarks', 'item')).toContainEqual(expect.objectContaining({ jid: p.chat, autojoin: 1 }));
        // The mock joins it: the line goes, the composer comes back with the draft.
        p.row({ room_state: 'joining', room_error: '', room_reason: '' });
        await p.redraw();
        expect(p.gate()).toBeNull();
        expect(p.composer()!.disabled).toBe(false);
        expect(p.composer()!.shadowRoot.querySelector('textarea')!.value).toBe('hello room');
        await p.done();
    });

    it('keeps the composer while the room is joining, with nothing over it', async () => {
        const p = await page();
        p.row({ room_state: 'joining' });
        await p.redraw();
        expect(p.gate()).toBeNull();
        expect(p.composer()!.disabled).toBe(false);
        await p.done();
    });

    it('offers Join for a room we left, and another nickname for one in use', async () => {
        const p = await page();
        p.row({ room_state: 'idle', autojoin: false });
        await p.redraw();
        expect(p.gate()!.shadowRoot.querySelector('.why')!.textContent).toBe('You are not in this room.');
        expect(p.gate()!.shadowRoot.querySelector('.join')!.textContent!.trim()).toBe('Join');
        // Not in it and not joining: Join stands in for the composer, no field under it (interop #57).
        expect(p.composer()).toBeNull();

        p.row({ room_state: 'error', autojoin: true, nick: 'ann', room_error: 'conflict' });
        await p.redraw();
        const prompt = vi.spyOn(p.store.ui, 'prompt').mockResolvedValue(' ann2 ');
        p.gate()!.shadowRoot.querySelector<HTMLButtonElement>('.nick')!.click();
        await settle();
        expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ value: 'ann' }));
        expect(p.frames('bookmarks', 'item')).toContainEqual(expect.objectContaining({ jid: p.chat, autojoin: 1, nick: 'ann2' }));
        await p.done();
    });

    it('offers another nickname when the room refuses ours, its own words kept', async () => {
        const p = await page();
        p.row({ room_state: 'error', autojoin: true, nick: 'a-very-long-nickname', room_error: 'policy-violation', room_reason: 'Your nick name is too long' });
        await p.redraw();
        expect(p.gate()!.shadowRoot.querySelector('.why')!.textContent).toBe('Your nick name is too long');
        expect(p.gate()!.shadowRoot.querySelector('.join')!.textContent!.trim()).toBe('Try again');
        const prompt = vi.spyOn(p.store.ui, 'prompt').mockResolvedValue('ann');
        p.gate()!.shadowRoot.querySelector<HTMLButtonElement>('.nick')!.click();
        await settle();
        expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ value: 'a-very-long-nickname' }));
        expect(p.frames('bookmarks', 'item')).toContainEqual(expect.objectContaining({ jid: p.chat, autojoin: 1, nick: 'ann' }));
        await p.done();
    });

    it('says the reason on the room page too, with Try again', async () => {
        const p = await page();
        p.row({ room_state: 'error', room_error: 'forbidden' });
        await p.redraw();
        const el = document.createElement('aim-muc-details') as AimMucDetails;
        el.store = p.store;
        el.acc = p.acc;
        el.jid = p.chat;
        document.body.appendChild(el);
        await settle();
        await el.updateComplete;
        const gate = el.shadowRoot!.querySelector('aim-room-gate') as Shadowed;
        await gate.updateComplete;
        expect(gate.shadowRoot.querySelector('.why')!.textContent).toBe('You may not join this room now.');
        gate.shadowRoot.querySelector<HTMLButtonElement>('.join')!.click();
        expect(p.frames('bookmarks', 'item')).toContainEqual(expect.objectContaining({ autojoin: 1 }));
        el.remove();
        await p.done();
    });
});

/*
 * A room we mean to be in whose service is away for a while (it comes back
 * after its server's restart): libtacky (1.5.0-rc1) joins it again by itself
 * and keeps what is written `pending` till it is in. Nothing forbids
 * writing, one calm line says why, and it does not change with every try.
 */
describe('a room whose service is away', () => {
    const AWAY = { autojoin: true, room_state: 'error', room_error: 'remote-server-not-found', room_reason: 'Room server unreachable' };
    const LINE = "The room's server did not answer.";

    it('is told from a refusal that is meant: only what libtacky tries again by itself, of a room we are set to join', () => {
        for (const room_error of ['remote-server-not-found', 'remote-server-timeout', 'service-unavailable', 'recipient-unavailable', 'internal-server-error', 'resource-constraint']) {
            expect(roomAway(room({ room_state: 'error', room_error }))).toBe(true);
            expect(roomGate(room({ room_state: 'error', room_error }), true)).toBeNull();
            expect(roomAway(room({ room_state: 'error', room_error, autojoin: false }))).toBe(false);
        }
        for (const room_error of ['', 'forbidden', 'registration-required', 'conflict', 'not-authorized', 'item-not-found', 'gone', 'jid-malformed', 'nick-not-accepted', 'policy-violation']) {
            expect(roomAway(room({ room_state: 'error', room_error }))).toBe(false);
        }
        const out = room({ room_state: 'disconnected' });
        const by = (how: string) => ({ how, actor: '', reason: '' }) as never;
        for (const how of ['shutdown', 'dropped']) expect(roomGate(out, true, false, undefined, by(how))).toBeNull();
        for (const how of ['kicked', 'banned', 'unmembered', 'members-only']) expect(roomGate(out, true, false, undefined, by(how))).not.toBeNull();
        expect(roomStatusLine(room(AWAY))).toBe(LINE);
    });

    it('takes a message, which waits with a clock, and says why in one line that stands through every try', async () => {
        const p = await page();
        const toast = vi.spyOn(p.store.ui, 'toast');
        const line = () => p.view.shadowRoot!.querySelector('.plain-notice')?.textContent!.trim() ?? '';
        const lines = new Set<string>();
        const mark = () => {
            const rows = [...p.view.shadowRoot!.querySelectorAll('aim-message-row')] as unknown as Array<Shadowed & { message?: { id?: string } }>;
            return rows.find((r) => r.message?.id === 'm-waits')?.shadowRoot;
        };
        p.event('message', 'New', {
            acc: p.acc,
            jid: p.chat,
            message: {
                id: 'm-waits', timestamp: Date.now() * 1000, from_jid: `${ROOM}/ann`, is_outgoing: true, own_id: 'o-waits', body: 'hello', reactions: {},
                reply_to_ts: 0, server_status: 'pending', fail_reason: '', encryption: '', content: { type: 'text', body: 'hello' },
            } as unknown as JsonValue,
        });
        for (let i = 0; i < 3; i++) {
            p.row(AWAY);
            await p.redraw();
            lines.add(line());
            expect(p.gate()).toBeNull();
            expect(p.composer()!.disabled).toBe(false);
            p.row({ room_state: 'joining', room_error: '', room_reason: '' });
            await p.redraw();
            lines.add(line());
        }
        expect([...lines]).toEqual([LINE]);
        expect(toast).not.toHaveBeenCalled();
        const clock = mark()!.querySelector('.queued')!;
        expect(clock.getAttribute('aria-label')).toBe('Waiting for the room to answer…');
        // Nothing failed, so nothing offers to try again.
        expect(mark()!.querySelector('.failed-line')).toBeNull();
        p.row({ room_state: 'joined' });
        await p.redraw();
        expect(line()).toBe('');
        expect(mark()!.querySelector('.queued')).toBeNull();
        await p.done();
    });
});

describe("a room's header", () => {
    // The user, 2026-10-25: "header within MUC shows address
    // 'muc@server.com?join' - for what it is? what is ?join?": the chat
    // list's own key for a room, never shown.
    it('says "No topic set" under a room that has said nothing of itself, never its ?join key', async () => {
        const p = await page();
        const quiet = 'quiet@conference.another.im';
        p.view.chat = room({ jid: `${quiet}?join` });
        await p.view.updateComplete;
        expect(p.view.shadowRoot!.querySelector('header .subject')?.textContent?.trim()).toBe('No topic set');
        await p.done();
    });

    // The owner, 2026-12-14 (0.10.0-rc2 said "25 members" with 12 in the
    // room): the line under the name is the room's subject, else "No topic
    // set" -- never its description, never a member count.
    it('says the subject, else "No topic set", and never a count', async () => {
        const p = await page();
        const line = () => p.view.shadowRoot!.querySelector('header .subject')?.textContent?.trim();
        // The mock's room has a subject once it is in.
        await vi.waitFor(() => expect(line()).toBe('Tacky in the browser -- stage 5 is the crux'), WAIT);
        expect(p.view.shadowRoot!.querySelector('header .subject')!.classList.contains('room-line')).toBe(true);
        p.event('muc', 'RoomInfo', { acc: p.acc, jid: ROOM, info: { jid: ROOM, fetched: true, description: 'Where the tacky folk talk', occupants: 6 } });
        await p.redraw();
        expect(line()).toBe('Tacky in the browser -- stage 5 is the crux');
        p.event('muc', 'Subject', { acc: p.acc, jid: ROOM, nick: 'ann', subject: '' });
        await p.redraw();
        expect(line()).toBe('No topic set');
        p.event('muc', 'RoomInfo', { acc: p.acc, jid: ROOM, info: { jid: ROOM, fetched: true } });
        await p.redraw();
        // The mock room: six in, four absent who belong -- no number under the name.
        expect(line()).toBe('No topic set');
        expect(line()).not.toMatch(/\d/);
        await p.done();
    });
});
