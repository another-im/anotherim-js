// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { TackyApi } from '../src/protocol/api.js';
import type { JsonValue } from '../src/protocol/frames.js';
import { messageBody, unreadableRun, type ChatEntry, type Message } from '../src/protocol/model.js';
import { ChatHistory } from '../src/state/history.js';
import { selectable } from '../src/state/selection.js';
import type { Store } from '../src/state/store.js';
import { CHATS, HISTORY } from '../src/protocol/mock/fixtures.js';
import { unreadableText } from '../src/views/unreadable-row.js';
import { typing } from '../src/state/typing.js';
import { Store as RealStore } from '../src/state/store.js';
import { sheetRenderer } from '../src/views/sheets/registry.js';
import '../src/views/chat-list.js';
import '../src/views/chat-view.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * libtacky counts a day's OMEMO messages this device cannot read into one
 * run row (`unreadable: run`, content `unreadable`) instead of a placeholder
 * bubble each; a single one that arrives live stays a placeholder row
 * (`unreadable: not_for_us | crypto | unknown_sender`). The window, the pill and its sheet,
 * and the chat list's preview.
 */

const ACC = 'ann@another.im';
const CHAT = 'pavel@another.im';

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

function run(ts: number, count: number, crypto = 0, unknown = 0): Message {
    return row(ts, {
        from_jid: '',
        unreadable: 'run',
        content: {
            type: 'unreadable',
            count,
            not_for_us: count - crypto - unknown,
            crypto,
            ...(unknown ? { unknown_sender: unknown } : {}),
            first_ts: ts - 10,
            last_ts: ts,
            body: 'x',
        },
    });
}

/** A live OMEMO message in a room that hides its members' real JIDs: the placeholder row. */
function anonymous(ts: number): Message {
    return row(ts, {
        from_jid: 'pond@conference.another.im/mira',
        nick: 'mira',
        unreadable: 'unknown_sender',
        content: { type: 'text', body: '[OMEMO] Message from an unknown sender' },
    });
}

const json = (v: unknown) => v as JsonValue;

async function opened(first: Message[] = [row(100), row(200), row(300)]) {
    const { transport, backend } = await fakeBackend();
    const history = new ChatHistory(backend, new TackyApi(backend));
    const done = history.open(ACC, CHAT, false);
    transport.answer('message', 'history', json(first));
    await done;
    return { transport, history };
}

const ts = (h: ChatHistory) => h.state.messages.map((m) => m.timestamp);

async function mount<T extends HTMLElement>(el: T): Promise<T> {
    document.body.appendChild(el);
    await (el as HTMLElement & { updateComplete?: Promise<unknown> }).updateComplete;
    return el;
}

function text(el: HTMLElement): string {
    return el.shadowRoot?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
}

describe('the window and unreadable runs', () => {
    it('drops the row a <Removed> names, with no tombstone', async () => {
        const { transport, history } = await opened();
        transport.event('message', 'Removed', { acc: ACC, jid: CHAT, timestamp: 200 });
        await flush();
        expect(ts(history)).toEqual([100, 300]);
    });

    it('moves a run to its newer stamp: <Removed> then <New>', async () => {
        const { transport, history } = await opened([row(100), run(200, 3), row(300)]);
        transport.event('message', 'Removed', { acc: ACC, jid: CHAT, timestamp: 200 });
        transport.event('message', 'New', { acc: ACC, jid: CHAT, timestamp: 400, message: json(run(400, 4)) });
        await flush();
        expect(ts(history)).toEqual([100, 300, 400]);
        expect(unreadableRun(history.state.messages.at(-1)!)?.count).toBe(4);
    });

    it('updates a run on screen in place on <Edited>', async () => {
        const { transport, history } = await opened([row(100), run(200, 3), row(300)]);
        transport.event('message', 'Edited', { acc: ACC, jid: CHAT, message: json(run(200, 9, 2)) });
        await flush();
        expect(ts(history)).toEqual([100, 200, 300]);
        expect(unreadableRun(history.state.messages[1]!)).toEqual({ count: 9, notForUs: 7, crypto: 2, unknownSender: 0 });
    });

    it('ignores a run older than the window, which would become the next older page cursor', async () => {
        const { transport, history } = await opened();
        transport.event('message', 'Edited', { acc: ACC, jid: CHAT, message: json(run(50, 3)) });
        transport.event('message', 'New', { acc: ACC, jid: CHAT, timestamp: 60, message: json(run(60, 3)) });
        await flush();
        expect(ts(history)).toEqual([100, 200, 300]);
        history.loadOlder();
        expect(transport.calls('message', 'history').at(-1)![0]).toMatchObject({ before: 100 });
    });

    it('takes a run inside the window, and one newer than all of it while at the tail', async () => {
        const { transport, history } = await opened();
        transport.event('message', 'Edited', { acc: ACC, jid: CHAT, message: json(run(150, 3)) });
        transport.event('message', 'New', { acc: ACC, jid: CHAT, timestamp: 350, message: json(run(350, 1)) });
        await flush();
        expect(ts(history)).toEqual([100, 150, 200, 300, 350]);
    });

    it('a run is no message a selection, a forward or a body takes', () => {
        const r = run(10, 2);
        expect(selectable(r)).toBe(false);
        expect(messageBody(r)).toBe('');
        expect(unreadableRun(row(10))).toBeNull();
    });
});

describe('the pill', () => {
    it('says how many, in the singular for one and the plural otherwise', () => {
        expect(unreadableText({ count: 1, notForUs: 1, crypto: 0, unknownSender: 0 })).toBe("1 encrypted message can't be read on this device");
        expect(unreadableText({ count: 358, notForUs: 346, crypto: 12, unknownSender: 0 })).toBe(
            "358 encrypted messages can't be read on this device",
        );
        // Some keyed for this device and failing changes nothing on the pill: one line, the sheet splits it.
        expect(unreadableText({ count: 2, notForUs: 1, crypto: 1, unknownSender: 0 })).toBe("2 encrypted messages can't be read on this device");
        // All of them keyed for this device and failing: that, compactly.
        expect(unreadableText({ count: 2, notForUs: 0, crypto: 2, unknownSender: 0 })).toBe('2 messages could not be decrypted');
        expect(unreadableText({ count: 1, notForUs: 0, crypto: 1, unknownSender: 0 })).toBe('1 message could not be decrypted');
    });

    it('is drawn by the chat view in place of a bubble, as one line with no suffix', async () => {
        const el = await mount(document.createElement('aim-chat-view'));
        el.chat = CHATS[0]!;
        el.messages = [row(Date.UTC(2026, 9, 9, 9) * 1000), run(Date.UTC(2026, 9, 9, 10) * 1000, 358, 12), run(Date.UTC(2026, 9, 10, 10) * 1000, 1)];
        await el.updateComplete;
        const pills = [...el.shadowRoot!.querySelectorAll('aim-unreadable-row')];
        expect(pills).toHaveLength(2);
        expect(el.shadowRoot!.querySelectorAll('aim-message-row')).toHaveLength(1);
        await Promise.all(pills.map((p) => p.updateComplete));
        expect(text(pills[0]!)).toBe("358 encrypted messages can't be read on this device");
        expect(pills[0]!.shadowRoot!.querySelectorAll('.pill span')).toHaveLength(1);
        expect(text(pills[1]!)).toBe("1 encrypted message can't be read on this device");
        expect(pills[0]!.shadowRoot!.querySelector('svg')?.getAttribute('data-icon')).toBe('lock');
    });

    it('opens the explanation on a tap, for its chat', async () => {
        const open = vi.fn();
        const askChat = vi.fn();
        const el = await mount(document.createElement('aim-unreadable-row'));
        el.store = { ui: { open }, feature: () => ({ askChat }) } as unknown as Store;
        el.acc = ACC;
        el.chat = 'room@muc.example?join';
        el.room = true;
        el.message = run(500, 20, 4);
        await el.updateComplete;
        // Drawn, it asks the account's other devices for its chat first (history ask -jid).
        expect(askChat).toHaveBeenCalledWith(ACC, 'room@muc.example?join');
        el.shadowRoot!.querySelector<HTMLButtonElement>('.pill')!.click();
        expect(open).toHaveBeenCalledWith('unreadable-info', {
            acc: ACC,
            chat: 'room@muc.example?join',
            room: true,
            count: 20,
            crypto: 4,
            unknown_sender: 0,
        });
    });

    it('the explanation says why and what helps, and links the keys and the encryption information', async () => {
        const open = vi.fn();
        const show = vi.fn();
        const closeKind = vi.fn();
        const store = { ui: { open, show, closeKind }, state: { activeAccount: ACC } } as unknown as Store;
        const render = sheetRenderer('unreadable-info')!;
        const host = document.createElement('div');
        document.body.appendChild(host);
        const { render: litRender } = await import('lit');
        litRender(render({ acc: ACC, chat: 'room@muc.example?join', room: true, count: 20, crypto: 4 }, { store, close: () => {}, id: 1 }), host);
        const el = host.querySelector('aim-unreadable-info')!;
        await el.updateComplete;
        const words = text(el);
        expect(words).toContain('sent before it was added');
        expect(words).toContain("the sender doesn't trust it yet");
        expect(words).toContain('4 messages could not be decrypted on this device');
        expect(words).toContain('Verify this device from another of yours');
        expect(words).toContain('Ask the contact to trust this device');
        el.shadowRoot!.querySelector<HTMLButtonElement>('.encryption-info')!.click();
        // From the chat's row, so where the dialogs' policy puts it (Ui.show).
        expect(show).toHaveBeenLastCalledWith('encryption-info', { acc: ACC, jid: 'room@muc.example', room: true });
        el.shadowRoot!.querySelector<HTMLButtonElement>('.own-keys')!.click();
        expect(open).toHaveBeenLastCalledWith('encryption-info', { acc: ACC, jid: ACC });
        expect(closeKind).toHaveBeenCalledWith('unreadable-info');
    });

    it('the explanation leaves the decrypt line out when nothing failed', async () => {
        const store = { ui: { open: vi.fn(), closeKind: vi.fn() }, state: { activeAccount: ACC } } as unknown as Store;
        const host = document.createElement('div');
        document.body.appendChild(host);
        const { render: litRender } = await import('lit');
        litRender(sheetRenderer('unreadable-info')!({ acc: ACC, chat: CHAT, count: 3, crypto: 0 }, { store, close: () => {}, id: 2 }), host);
        const el = host.querySelector('aim-unreadable-info')!;
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.crypto')).toBeNull();
    });

    it('a run that only failed to decrypt says so, and nothing about "not for this device"', async () => {
        const store = { ui: { open: vi.fn(), closeKind: vi.fn() }, state: { activeAccount: ACC } } as unknown as Store;
        const host = document.createElement('div');
        document.body.appendChild(host);
        const { render: litRender } = await import('lit');
        litRender(sheetRenderer('unreadable-info')!({ acc: ACC, chat: CHAT, count: 2, crypto: 2 }, { store, close: () => {}, id: 4 }), host);
        const el = host.querySelector('aim-unreadable-info')!;
        await el.updateComplete;
        const words = text(el);
        expect(words).toContain('Could not be decrypted on this device.');
        expect(words).not.toContain('but not for this device');
        expect(words).not.toContain('sent before it was added');
        expect(words).not.toContain('Ask the contact to trust this device');
        expect(words).not.toContain('2 messages were encrypted');
        expect(el.shadowRoot!.querySelector('h3')).toBeNull();
        expect(el.shadowRoot!.querySelector('.own-keys')).not.toBeNull();
    });
});

describe("libtacky's placeholder in a bubble", () => {
    const body = (unreadable: string, text: string) => messageBody(row(1, { unreadable, content: { type: 'text', body: text } }));

    it("is said in the reader's words: waiting for its key, or not to be read here; a reason of its own stands", () => {
        expect(body('sealed', '[OMEMO] Could not decrypt message: no key for this device yet')).toBe('Waiting for the key to this message.');
        expect(body('not_for_us', '[OMEMO] Message not encrypted for this device')).toBe("Encrypted message you can't read on this device");
        expect(body('crypto', '[OMEMO] Could not decrypt message')).toBe("Encrypted message you can't read on this device");
        expect(body('crypto', "[OMEMO] Sender's identity key changed - possible MITM")).toContain('identity key changed');
        // Words of a person are theirs.
        expect(messageBody(row(1, { content: { type: 'text', body: '[OMEMO] is an encryption' } }))).toBe('[OMEMO] is an encryption');
    });
});

describe('the chat list preview', () => {
    // Issue #271: the list said nothing of a message someone wrote.
    it('says a message this device cannot read in short words, never libtacky\'s placeholder', async () => {
        const el = await mount(document.createElement('aim-chat-list'));
        const placeholder = row(5, {
            from_jid: CHATS[2]!.jid,
            unreadable: 'not_for_us',
            content: { type: 'text', body: '[OMEMO] Message not encrypted for this device' },
        });
        el.chats = [{ ...CHATS[2]!, last_message: placeholder } as ChatEntry];
        await el.updateComplete;
        const preview = el.shadowRoot!.querySelector('.preview')?.textContent ?? '';
        expect(preview).toContain("Encrypted message you can't read on this device");
        expect(preview).not.toContain('[OMEMO]');
    });

    it("says a run so too, and nothing for a room's or a Matrix one waiting for its key", async () => {
        const el = await mount(document.createElement('aim-chat-list'));
        const preview = async (last_message: Message, over: Partial<ChatEntry> = {}) => {
            el.chats = [{ ...CHATS[2]!, last_message, ...over } as ChatEntry];
            await el.updateComplete;
            return el.shadowRoot!.querySelector('.preview')?.textContent ?? '';
        };
        expect(await preview(run(5, 3))).toContain("Encrypted message you can't read on this device");
        expect(await preview(run(5, 3), { groupchat: true })).not.toContain('Encrypted message');
        expect(await preview(row(5, { unreadable: 'matrix_key' }))).not.toContain('Encrypted message');
    });

    it('the mock seeds a run that is not the chat list tail', () => {
        const mira = HISTORY['mira@example.org']!;
        expect(mira.some((m) => m.unreadable === 'run')).toBe(true);
        const entry = CHATS.find((c) => c.jid === 'mira@example.org')!;
        expect(entry.last_message?.unreadable).toBeUndefined();
    });
});

/*
 * A room that hides its members' real JIDs (semi-anonymous or anonymous)
 * does not say who sent an OMEMO message, so no session can open it:
 * libtacky marks a live one `unreadable: unknown_sender` and counts the
 * rest into the run's `unknown_sender`.
 */
describe('messages from members the room does not name', () => {
    it('the run counts them, and a run without the field still adds up', () => {
        expect(unreadableRun(run(10, 9, 1, 5))).toEqual({ count: 9, notForUs: 3, crypto: 1, unknownSender: 5 });
        const bare = row(10, { unreadable: 'run', content: { type: 'unreadable', not_for_us: 2, crypto: 1, unknown_sender: 4 } });
        expect(unreadableRun(bare)?.count).toBe(7);
        expect(unreadableRun(anonymous(10))).toBeNull();
    });

    it('the pill stays one line whatever the run holds; the reasons are the sheet\'s', async () => {
        const el = await mount(document.createElement('aim-unreadable-row'));
        el.message = run(500, 9, 1, 5);
        await el.updateComplete;
        expect(text(el)).toBe("9 encrypted messages can't be read on this device");
        expect(el.shadowRoot!.querySelector('.failed, .unknown')).toBeNull();
        el.message = run(600, 2, 2);
        await el.updateComplete;
        expect(text(el)).toBe('2 messages could not be decrypted');
        expect(el.shadowRoot!.querySelectorAll('.pill span')).toHaveLength(1);
    });

    it('a tap hands the count to the explanation', async () => {
        const open = vi.fn();
        const askChat = vi.fn();
        const el = await mount(document.createElement('aim-unreadable-row'));
        el.store = { ui: { open }, feature: () => ({ askChat }) } as unknown as Store;
        el.acc = ACC;
        el.chat = 'pond@conference.another.im?join';
        el.room = true;
        el.message = run(500, 6, 0, 6);
        await el.updateComplete;
        // Nothing but unnamed senders: no device of ours could read them either.
        expect(askChat).not.toHaveBeenCalled();
        el.shadowRoot!.querySelector<HTMLButtonElement>('.pill')!.click();
        expect(open).toHaveBeenCalledWith('unreadable-info', expect.objectContaining({ count: 6, crypto: 0, unknown_sender: 6 }));
    });

    async function sheet(props: Record<string, unknown>) {
        const store = { ui: { open: vi.fn(), closeKind: vi.fn() }, state: { activeAccount: ACC } } as unknown as Store;
        const host = document.createElement('div');
        document.body.appendChild(host);
        const { render: litRender } = await import('lit');
        litRender(sheetRenderer('unreadable-info')!(props, { store, close: () => {}, id: 3 }), host);
        const el = host.querySelector('aim-unreadable-info')!;
        await el.updateComplete;
        return el;
    }

    it('the explanation says OMEMO cannot work where the room hides addresses, and that its admin can change that', async () => {
        const el = await sheet({ acc: ACC, chat: 'pond@conference.another.im?join', room: true, count: 6, crypto: 0, unknown_sender: 6 });
        const words = text(el);
        expect(words).toContain("6 messages are from members the room doesn't name");
        expect(words).toContain('no keys to decrypt them with');
        expect(words).toContain("Ask the room's admin to make it members-only, with addresses shown");
        // Every message is the room's doing: nothing about this device.
        expect(words).not.toContain('sent before it was added');
        expect(words).not.toContain('Ask the contact to trust this device');
    });

    it('the explanation keeps the device reasons when the run has both kinds', async () => {
        const el = await sheet({ acc: ACC, chat: 'pond@conference.another.im?join', room: true, count: 9, crypto: 0, unknown_sender: 2 });
        const words = text(el);
        expect(words).toContain("2 messages are from members the room doesn't name");
        expect(words).toContain('sent before it was added');
        // Failed decryptions and unnamed senders, none "not for this device":
        // both counted, nothing about this device.
        const both = await sheet({ acc: ACC, chat: 'pond@conference.another.im?join', room: true, count: 5, crypto: 3, unknown_sender: 2 });
        expect(text(both)).toContain('3 messages could not be decrypted on this device');
        expect(text(both)).toContain("2 messages are from members the room doesn't name");
        expect(text(both)).not.toContain('but not for this device');
        const plain = await sheet({ acc: ACC, chat: CHAT, count: 3, crypto: 0 });
        expect(plain.shadowRoot!.querySelector('.unknown')).toBeNull();
        expect(text(plain)).not.toContain('admin');
    });

    it('a live one is a placeholder like the others: no chat list preview', async () => {
        const el = await mount(document.createElement('aim-chat-list'));
        el.chats = [{ ...CHATS[2]!, groupchat: true, last_message: anonymous(5) } as ChatEntry];
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.preview')?.textContent ?? '').not.toMatch(/\[OMEMO\]|Encrypted message/);
    });

    it('a live one joins the window as its own row, and goes when the run folds it in', async () => {
        const { transport, history } = await opened();
        transport.event('message', 'New', { acc: ACC, jid: CHAT, timestamp: 400, message: json(anonymous(400)) });
        await flush();
        expect(ts(history)).toEqual([100, 200, 300, 400]);
        transport.event('message', 'Removed', { acc: ACC, jid: CHAT, timestamp: 400 });
        transport.event('message', 'New', { acc: ACC, jid: CHAT, timestamp: 500, message: json(run(500, 2, 0, 2)) });
        await flush();
        expect(ts(history)).toEqual([100, 200, 300, 500]);
    });

    it('a live one ends its sender’s typing, as any placeholder does', async () => {
        const { transport, backend } = await fakeBackend();
        const typer = typing(new RealStore(backend));
        const room = 'pond@conference.another.im?join';
        transport.event('message', 'ChatState', { acc: ACC, jid: room, nick: 'mira', state: 'composing' });
        expect(typer.who(ACC, room)).toEqual(['mira']);
        transport.event('message', 'New', { acc: ACC, jid: room, message: json(anonymous(700)) });
        expect(typer.who(ACC, room)).toEqual([]);
    });
});
