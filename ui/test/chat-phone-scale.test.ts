// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import '../src/views/message-row.js';
import '../src/views/call-log-row.js';
import '../src/views/composer.js';
import '../src/views/chat-view.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import type { Message } from '../src/protocol/model.js';

/*
 * The chat at a phone's width under a large interface scale, and the
 * room's rows (the UI audit of 2026-10-27, C1-C5, C7, T4): the rules that
 * keep the header's name, a voice note, a call's line and the composer's
 * words inside their boxes (the WebKit smoke measures them drawn), a
 * room-mate's picture named, and the picked mark on the accent's own colour.
 */

const flat = (tag: string) => String((customElements.get(tag) as unknown as { styles: unknown }).styles).replace(/\s+/g, ' ');

afterEach(() => document.body.replaceChildren());

function msg(over: Partial<Message> = {}): Message {
    return {
        timestamp: 1_700_000_000_000_000,
        is_outgoing: false,
        from_jid: 'tea@rooms.example.net/reed',
        nick: 'reed',
        server_status: '',
        remote_status: '',
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        encryption: 'none',
        content: { type: 'text', body: 'hello' },
        ...over,
    } as Message;
}

describe('a message row', () => {
    it("names a room-mate's picture button by their nick, not by its title alone", async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        Object.assign(el, { message: msg(), avatarJid: 'tea@rooms.example.net/reed', showAvatar: true, showNick: true, author: 'reed' });
        document.body.appendChild(el);
        await el.updateComplete;
        const face = el.shadowRoot!.querySelector('button.face')!;
        expect(face.getAttribute('aria-label')).toBe('reed');
        expect(face.getAttribute('title')).toBe('reed');
    });

    it('ticks a picked row in the colour that sits on the accent, never a literal white', () => {
        const css = flat('aim-message-row');
        expect(css).toContain('.pick.on { border-color: var(--accent-fill); background: var(--accent-fill); color: var(--text-on-accent); }');
        expect(css).not.toMatch(/\.pick\.on \{[^}]*#fff/);
    });

    it('lets a voice note give way to a narrow bubble, down to its button and time', () => {
        expect(flat('aim-message-row')).toContain('.sound aim-voice-note { flex: 0 1 auto; width: 200px; min-width: auto; }');
    });
});

describe("a logged call's bubble", () => {
    it('keeps its button inside the content box and cuts its line short', () => {
        const css = flat('aim-call-log-row');
        expect(css).toMatch(/\.back \{[^}]*margin: -4px 0;/);
        expect(css).toContain('.when { min-width: 0; overflow: hidden; text-overflow: ellipsis; }');
    });
});

describe('the composer', () => {
    it('slims its buttons in a narrow bar and cuts the placeholder with an ellipsis', () => {
        const css = flat('aim-composer');
        expect(css).toContain('form { container: composer / inline-size; }');
        expect(css).toMatch(/@container composer \(max-width: 300px\) \{ form > \.attach, form > \.stickers, form > \.mic \{ width: 34px; height: 34px; margin: 3px 0; \}/);
        expect(css).toMatch(/form > \.send \{ width: 28px; height: 28px; margin: 6px 3px; \}/);
        expect(css).toMatch(/textarea::placeholder \{[^}]*text-overflow: ellipsis;/);
    });
});

describe("the chat's header", () => {
    it('puts Search away and then the picture as the bar narrows, so the name keeps its room', () => {
        const css = flat('aim-chat-view');
        expect(css).toContain('header:not(.bare-bar) { container: chat-header / inline-size; }');
        expect(css).toMatch(/@container chat-header \(max-width: 300px\) \{ \.tools \.tool\.search \{ display: none; \}/);
        expect(css).toContain('@container chat-header (max-width: 230px) { .who-button > aim-avatar { display: none; } }');
    });

    it("lets a stranger's long address give way before the presence after it", () => {
        const css = flat('aim-chat-view');
        expect(css).toContain('.stranger-line .addr--lead { flex: 0 1000 auto; min-width: min(max(var(--addr-min, 0px), var(--addr-px, 0px)), 100%); overflow: hidden; }');
        expect(css).toContain('.stranger-line > .rest { flex: 0 1 auto; min-width: 0;');
    });
});
