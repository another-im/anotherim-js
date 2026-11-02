// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import { isNotice, messageBody, omemoSession, type Message } from '../src/protocol/model.js';
import { selectable } from '../src/state/selection.js';
import type { Store } from '../src/state/store.js';
import { Store as RealStore } from '../src/state/store.js';
import { typing } from '../src/state/typing.js';
import { CHATS } from '../src/protocol/mock/fixtures.js';
import { omemoSessionText } from '../src/views/omemo-session-row.js';
import { menuItems } from '../src/views/menus.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import { fakeBackend } from './fake-transport.js';

/*
 * libtacky beta4's notice row: under "Prefer OMEMO 2" an OMEMO 0.3 session
 * that begins with a device writes `content.type = omemo_session` (jid,
 * device, profile, direction, an English body) into the chat, from_jid ""
 * and never unread. Drawn as a centred line of its own, worded here, and
 * no message anywhere.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const ROOM = 'tacky@conference.another.im';

function row(ts: number, over: Partial<Message> = {}): Message {
    return {
        timestamp: ts,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: `m${ts}` },
        ...over,
    };
}

function notice(ts: number, jid: string, device: number, direction: 'in' | 'out' = 'out'): Message {
    return row(ts, {
        from_jid: '',
        content: {
            type: 'omemo_session',
            jid,
            device,
            profile: 'legacy',
            direction,
            body: `OMEMO 0.3 session started with ${jid}'s device ${device}`,
        },
    });
}

async function mount<T extends HTMLElement>(el: T): Promise<T> {
    document.body.appendChild(el);
    await (el as HTMLElement & { updateComplete?: Promise<unknown> }).updateComplete;
    return el;
}

function text(el: HTMLElement): string {
    return el.shadowRoot?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
}

const ts0 = Date.UTC(2026, 9, 11, 9) * 1000;

describe('the omemo_session notice', () => {
    it('is a notice and no message: no body, no selection, its fields read', () => {
        const n = notice(10, PAVEL, 4242, 'in');
        expect(isNotice(n)).toBe(true);
        expect(isNotice(row(10))).toBe(false);
        expect(omemoSession(n)).toEqual({ jid: PAVEL, device: 4242, direction: 'in' });
        expect(omemoSession(row(10))).toBeNull();
        expect(messageBody(n)).toBe('');
        expect(selectable(n)).toBe(false);
    });

    it('is worded from its fields: the owner by name, ours as "Your device"', () => {
        const s = { jid: PAVEL, device: 31, direction: 'out' as const };
        expect(omemoSessionText(s, false, 'Pavel')).toBe("Pavel's device 31 uses the older OMEMO 0.3");
        expect(omemoSessionText({ ...s, jid: ACC }, true, ACC)).toBe('Your device 31 uses the older OMEMO 0.3');
    });

    it('is drawn by the chat view as a centred line in place of a bubble, with our words and not libtacky\'s', async () => {
        const el = await mount(document.createElement('aim-chat-view'));
        el.acc = ACC;
        el.chat = CHATS[0]!;
        el.messages = [
            row(ts0, { from_jid: PAVEL }),
            notice(ts0 + 1, PAVEL, 31),
            notice(ts0 + 2, ACC, 7, 'in'),
            row(ts0 + 3, { from_jid: PAVEL }),
        ];
        await el.updateComplete;
        const lines = [...el.shadowRoot!.querySelectorAll('aim-omemo-session-row')];
        expect(lines).toHaveLength(2);
        await Promise.all(lines.map((l) => l.updateComplete));
        expect(text(lines[0]!)).toBe("Pavel's device 31 uses the older OMEMO 0.3");
        expect(text(lines[1]!)).toBe('Your device 7 uses the older OMEMO 0.3');
        expect(text(lines[0]!)).not.toContain('session started');
        // A notice ends a run of bubbles: the message before it carries the picture.
        const bubbles = [...el.shadowRoot!.querySelectorAll('aim-message-row')];
        expect(bubbles).toHaveLength(2);
        expect(bubbles.map((b) => b.showAvatar)).toEqual([true, true]);
    });

    it("names a room member's device by its JID where the roster has no name for it", async () => {
        const el = await mount(document.createElement('aim-chat-view'));
        el.acc = ACC;
        el.chat = CHATS[1]!;
        el.messages = [notice(ts0, 'reed@example.net', 6)];
        await el.updateComplete;
        const line = el.shadowRoot!.querySelector('aim-omemo-session-row')!;
        await line.updateComplete;
        expect(text(line)).toBe("reed@example.net's device 6 uses the older OMEMO 0.3");
        expect(line.room).toBe(true);
    });

    it("opens the chat's Encryption information on a tap, a room's by its bare JID", async () => {
        const open = vi.fn();
        // From the chat, so where the dialogs' policy puts it (Ui.show).
        const el = await mount(document.createElement('aim-omemo-session-row'));
        el.store = { ui: { show: open } } as unknown as Store;
        el.acc = ACC;
        el.chat = PAVEL;
        el.message = notice(10, PAVEL, 31);
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('.pill')!.click();
        expect(open).toHaveBeenLastCalledWith('encryption-info', { acc: ACC, jid: PAVEL });
        el.chat = `${ROOM}?join`;
        el.room = true;
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('.pill')!.click();
        expect(open).toHaveBeenLastCalledWith('encryption-info', { acc: ACC, jid: ROOM, room: true });
    });

    it("does not end the contact's typing, as a message from them would", async () => {
        const { transport, backend } = await fakeBackend();
        const typer = typing(new RealStore(backend));
        transport.event('message', 'ChatState', { acc: ACC, jid: PAVEL, state: 'composing' });
        expect(typer.who(ACC, PAVEL)).toEqual(['']);
        transport.event('message', 'New', { acc: ACC, jid: PAVEL, message: notice(20, PAVEL, 31) as unknown as JsonValue });
        expect(typer.who(ACC, PAVEL)).toEqual(['']);
        transport.event('message', 'New', { acc: ACC, jid: PAVEL, message: row(30, { from_jid: PAVEL }) as unknown as JsonValue });
        expect(typer.who(ACC, PAVEL)).toEqual([]);
    });

    it('offers no thread to reply in', async () => {
        const { backend } = await fakeBackend();
        const store = new RealStore(backend);
        store.settings.set('use_threads', '1');
        const labels = menuItems('message', { message: notice(10, PAVEL, 31), acc: ACC, chat: CHATS[0]! } as never, store).map((i) => i.label);
        expect(labels).not.toContain('Reply in thread');
        const plain = menuItems('message', { message: row(10, { from_jid: PAVEL }), acc: ACC, chat: CHATS[0]! } as never, store);
        expect(plain.map((i) => i.label)).toContain('Reply in thread');
    });
});
