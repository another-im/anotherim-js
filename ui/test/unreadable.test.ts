// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { TackyApi } from '../src/protocol/api.js';
import type { JsonValue } from '../src/protocol/frames.js';
import { messageBody, unreadableRun, type ChatEntry, type Message } from '../src/protocol/model.js';
import { ChatHistory } from '../src/state/history.js';
import { selectable } from '../src/state/selection.js';
import type { Store } from '../src/state/store.js';
import { CHATS, HISTORY } from '../src/protocol/mock/fixtures.js';
import { unreadableFailedText, unreadableText } from '../src/views/unreadable-row.js';
import { sheetRenderer } from '../src/views/sheets/registry.js';
import '../src/views/chat-list.js';
import '../src/views/chat-view.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * libtacky counts a day's OMEMO messages this device cannot read into one
 * run row (`unreadable: run`, content `unreadable`) instead of a placeholder
 * bubble each; a single one that arrives live stays a placeholder row
 * (`unreadable: not_for_us | crypto`). The window, the pill and its sheet,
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

function run(ts: number, count: number, crypto = 0): Message {
    return row(ts, {
        from_jid: '',
        unreadable: 'run',
        content: { type: 'unreadable', count, not_for_us: count - crypto, crypto, first_ts: ts - 10, last_ts: ts, body: 'x' },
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
        expect(unreadableRun(history.state.messages[1]!)).toEqual({ count: 9, notForUs: 7, crypto: 2 });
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
        expect(unreadableText({ count: 1, notForUs: 1, crypto: 0 })).toBe("1 encrypted message can't be read on this device");
        expect(unreadableText({ count: 358, notForUs: 346, crypto: 12 })).toBe(
            "358 encrypted messages can't be read on this device",
        );
        expect(unreadableFailedText({ count: 358, notForUs: 346, crypto: 12 })).toBe('(12 could not be decrypted)');
    });

    it('is drawn by the chat view in place of a bubble, with the crypto suffix only when some failed', async () => {
        const el = await mount(document.createElement('aim-chat-view'));
        el.chat = CHATS[0]!;
        el.messages = [row(Date.UTC(2026, 9, 9, 9) * 1000), run(Date.UTC(2026, 9, 9, 10) * 1000, 358, 12), run(Date.UTC(2026, 9, 10, 10) * 1000, 1)];
        await el.updateComplete;
        const pills = [...el.shadowRoot!.querySelectorAll('aim-unreadable-row')];
        expect(pills).toHaveLength(2);
        expect(el.shadowRoot!.querySelectorAll('aim-message-row')).toHaveLength(1);
        await Promise.all(pills.map((p) => p.updateComplete));
        expect(text(pills[0]!)).toBe("358 encrypted messages can't be read on this device (12 could not be decrypted)");
        expect(text(pills[1]!)).toBe("1 encrypted message can't be read on this device");
        expect(pills[0]!.shadowRoot!.querySelector('svg')?.getAttribute('data-icon')).toBe('lock');
    });

    it('opens the explanation on a tap, for its chat', async () => {
        const open = vi.fn();
        const el = await mount(document.createElement('aim-unreadable-row'));
        el.store = { ui: { open } } as unknown as Store;
        el.acc = ACC;
        el.chat = 'room@muc.example?join';
        el.room = true;
        el.message = run(500, 20, 4);
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('.pill')!.click();
        expect(open).toHaveBeenCalledWith('unreadable-info', {
            acc: ACC,
            chat: 'room@muc.example?join',
            room: true,
            count: 20,
            crypto: 4,
        });
    });

    it('the explanation says why and what helps, and links the keys and the encryption information', async () => {
        const open = vi.fn();
        const closeKind = vi.fn();
        const store = { ui: { open, closeKind }, state: { activeAccount: ACC } } as unknown as Store;
        const render = sheetRenderer('unreadable-info')!;
        const host = document.createElement('div');
        document.body.appendChild(host);
        const { render: litRender } = await import('lit');
        litRender(render({ acc: ACC, chat: 'room@muc.example?join', room: true, count: 20, crypto: 4 }, { store, close: () => {}, id: 1 }), host);
        const el = host.querySelector('aim-unreadable-info')!;
        await el.updateComplete;
        const words = text(el);
        expect(words).toContain('sent before this device was added');
        expect(words).toContain("the sender's app does not trust this device yet");
        expect(words).toContain('4 messages were encrypted for this device but could not be decrypted');
        expect(words).toContain('Verify this device from another device of yours');
        expect(words).toContain('Ask the contact to trust this device');
        el.shadowRoot!.querySelector<HTMLButtonElement>('.encryption-info')!.click();
        expect(open).toHaveBeenLastCalledWith('encryption-info', { acc: ACC, jid: 'room@muc.example', room: true });
        el.shadowRoot!.querySelector<HTMLButtonElement>('.own-keys')!.click();
        expect(open).toHaveBeenLastCalledWith('my-omemo-keys', { acc: ACC });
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
});

describe('the chat list preview', () => {
    it('never shows a placeholder for a message this device could not read', async () => {
        const el = await mount(document.createElement('aim-chat-list'));
        const placeholder = row(5, {
            from_jid: CHATS[2]!.jid,
            unreadable: 'not_for_us',
            content: { type: 'text', body: '[OMEMO] Message not encrypted for this device' },
        });
        el.chats = [{ ...CHATS[2]!, last_message: placeholder } as ChatEntry];
        await el.updateComplete;
        const preview = el.shadowRoot!.querySelector('.preview')?.textContent ?? '';
        expect(preview).not.toContain('[OMEMO]');
    });

    it('the mock seeds a run that is not the chat list tail', () => {
        const mira = HISTORY['mira@example.org']!;
        expect(mira.some((m) => m.unreadable === 'run')).toBe(true);
        const entry = CHATS.find((c) => c.jid === 'mira@example.org')!;
        expect(entry.last_message?.unreadable).toBeUndefined();
    });
});
