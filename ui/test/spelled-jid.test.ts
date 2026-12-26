import { describe, expect, it, vi } from 'vitest';
import { asciiDomain, spelledJid } from '../src/protocol/jid.js';
import { askToOpen } from '../src/state/links.js';

describe('an address the person decides about', () => {
    it('has its domain spelled out where it is not plain ASCII', () => {
        // The first letter of the domain is a Cyrillic one.
        expect(spelledJid('support@\u0430nother.im')).toBe('support@\u0430nother.im (xn--nother-2nf.im)');
        expect(spelledJid('support@another.im/phone')).toBe('support@another.im/phone');
        expect(spelledJid('bob\\40example.org@mail.example')).toBe('bob@example.org@mail.example');
        expect(asciiDomain('\u0438\u0432\u0430\u043d@another.im')).toBe('');
        expect(asciiDomain('a@\u0430 b')).toBe('');
    });

    it('so in the question before a link in a message', async () => {
        const confirm = vi.fn(async (_: { text: string }) => true);
        await askToOpen({ ui: { confirm } } as never, 'xmpp:support@\u0430nother.im?message');
        expect(confirm.mock.calls[0]![0].text).toContain('(xn--nother-2nf.im)');
        await askToOpen({ ui: { confirm } } as never, 'xmpp:support@another.im?message');
        expect(confirm.mock.calls[1]![0].text).not.toContain('(');
    });
});
