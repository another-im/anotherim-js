import { describe, expect, it, vi } from 'vitest';
import { html } from 'lit';
import type { ChatEntry } from '../src/protocol/model.js';
import type { Store } from '../src/state/store.js';
import { composerGate, registerComposerGate } from '../src/views/composer-gates.js';

/*
 * The composer's gates (`composer-gates.ts`): a feature whose gate throws
 * costs the user nothing -- the next gate is asked, and the error goes to
 * the console rather than taking the chat's composer down with it.
 */

describe('a composer gate that throws', () => {
    it('is passed over for the next gate, and logged', () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        const broken = new Error('gate broke');
        registerComposerGate(() => {
            throw broken;
        });
        const closed = html`<p>closed</p>`;
        registerComposerGate(({ chat }) => (chat.jid === 'shut@example.net' ? closed : null));
        const ctx = (jid: string) => ({ store: {} as Store, acc: 'ann@another.im', chat: { jid } as ChatEntry, messages: [] });
        expect(composerGate(ctx('shut@example.net'))).toBe(closed);
        expect(composerGate(ctx('open@example.net'))).toBeNull();
        expect(error).toHaveBeenCalledWith('anotherim: a composer gate threw', broken);
        error.mockRestore();
    });
});
