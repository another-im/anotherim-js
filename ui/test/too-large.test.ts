// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { isDark, messageBody, messagePreview, noticeWords, placeholderWords, type Message } from '../src/protocol/model.js';
import { canEdit } from '../src/views/chat-actions.js';
import { menuItems } from '../src/views/menus.js';
import '../src/views/chat-view.js';
import { ANN, page, settle, until, world } from './sealed-rig.js';

/*
 * A message over the size libtacky reads (since 1.5.0-rc2, its msglimit.tcl):
 * a row with who sent it and when, `encryption` `unreadable:too-large` and
 * libtacky's own words for its body; no `unreadable`, so it counts and is
 * told as any message.
 */

const ROMEO = 'pavel@another.im';
const BODY = '[A message here was too large to be read.]';
const WORDS = 'Message too large to show';

function large(over: Partial<Message> = {}): Message {
    return { timestamp: 1, is_outgoing: false, from_jid: ROMEO, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, encryption: 'unreadable:too-large', content: { type: 'text', body: BODY }, ...over };
}

afterEach(() => document.body.replaceChildren());

describe('a message too large to read', () => {
    it('is a message like any other, in our words: the row, the list and the notice', () => {
        const m = large();
        expect(isDark(m)).toBe(false);
        expect(placeholderWords(m)).toBe('');
        expect(messageBody(m)).toBe(WORDS);
        expect(messagePreview(m, false)).toBe(WORDS);
        expect(noticeWords(BODY, m)).toBe(WORDS);
        // Told before its row is in the page.
        expect(noticeWords(BODY, undefined)).toBe(WORDS);
        // Our own, sent from another device: its words are not here to be corrected.
        expect(canEdit(large({ is_outgoing: true }))).toBe(false);
    });

    it('is drawn as a notice: no lock, no word of a key, not as sent in the clear', async () => {
        const { store, backend } = await world();
        const { root } = await page(store, ROMEO);
        backend.notify('mock', 'message', { jid: ROMEO, message: { from_jid: ROMEO, encryption: 'unreadable:too-large', content: { type: 'text', body: BODY } } });
        const row = () => [...root.querySelectorAll('aim-message-row')].find((r) => r.message?.encryption === 'unreadable:too-large');
        await until(() => row()?.shadowRoot?.querySelector('.too-large'));
        await settle();
        const el = row()!.shadowRoot!;
        expect(el.querySelector('.too-large')!.textContent).toBe(WORDS);
        expect(el.querySelector('.time')).not.toBeNull();
        expect(el.querySelector('.omemo, .danger-line, .bubble--danger, .failed-line, .show-keys')).toBeNull();
        // Nothing of it is here to pass on.
        const chat = store.state.chats.find((c) => c.jid === ROMEO)!;
        const menu = (m: Message) => menuItems('message', { acc: ANN, chat, message: m } as never, store).map((i) => i.label);
        expect(menu(row()!.message!)).not.toContain('Forward…');
        expect(menu({ ...row()!.message!, encryption: '' })).toContain('Forward…');
        expect(root.querySelector('aim-unreadable-row, aim-matrix-utd-row')).toBeNull();
        expect(store.state.activeAccount).toBe(ANN);
    });
});
