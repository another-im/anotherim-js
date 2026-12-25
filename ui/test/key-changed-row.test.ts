// @vitest-environment happy-dom
import { setMissing } from '../src/protocol/missing.js';
import { afterEach, describe, expect, it } from 'vitest';
import { keyChangedWords, unreadableWords, isDark, placeholderWords, type Message } from '../src/protocol/model.js';
import { previewParts } from '../src/views/chat-list.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';

/*
 * A message libtacky 1.5 refused because its sender's identity key changed
 * (`Message.unreadable` key_changed): a warning that counts, previews and
 * alerts as any message, not one more grey line of what cannot be read.
 */

afterEach(() => {
    document.body.innerHTML = '';
});

describe('a message refused for a changed key (`unreadable` key_changed)', () => {
    const row = { timestamp: 1, is_outgoing: false, unreadable: 'key_changed', encryption: 'omemo', content: { type: 'text', body: '[OMEMO] x' }, reactions: {} } as unknown as Message;

    it('is a message like any other in the list and the history, in our words', () => {
        expect(isDark(row)).toBe(false);
        expect(isDark({ ...row, unreadable: 'crypto' } as Message)).toBe(true);
        expect(placeholderWords(row)).toBe(keyChangedWords());
        expect(previewParts(row, false).words).toBe(keyChangedWords());
        expect(placeholderWords({ ...row, unreadable: 'waiting' } as Message)).toBe('Waiting for the key to this message.');
        // A mail's key or its content is still to come: which, libtacky does not say.
        const mail = { ...row, unreadable: 'waiting', encryption: 'openpgp', content: { type: 'text', body: 'x' } } as Message;
        expect(placeholderWords(mail)).toBe("This message can't be read yet.");
        // What opens it failed on it: tried again for a day, then given up.
        const failed = (unreadable: string, body: string) => ({ ...row, unreadable, content: { type: 'text', body } }) as Message;
        expect(placeholderWords(failed('sealed', 'Message not opened yet: something went wrong here'))).toBe("This message can't be read yet.");
        expect(placeholderWords(failed('crypto', 'Message could not be opened'))).toBe(unreadableWords());
        try {
            // Never, in a build without what opens it.
            setMissing(['openpgp', 'chatmail']);
            expect(placeholderWords(mail)).toBe(unreadableWords());
        } finally {
            setMissing([]);
        }
    });

    it('is drawn as a warning with the way to the keys', async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = row;
        document.body.append(el);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.bubble--danger')).not.toBeNull();
        let asked = 0;
        el.addEventListener('open-encryption', () => asked++);
        el.shadowRoot!.querySelector<HTMLButtonElement>('.show-keys')!.click();
        expect(asked).toBe(1);
    });
});
