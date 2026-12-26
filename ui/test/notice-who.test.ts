import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { noticeWho } from '../src/push/who.js';
import { notice } from '../src/push/notice.js';
import { summaryOf } from '../src/push/envelope.js';

/** The cases the shells' own (push_notice.rs, NoticeWho.kt) are held to as well. */
const cases = readFileSync(new URL('./notice-who-cases.tsv', import.meta.url), 'utf8')
    .split('\n')
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => l.split('\t').map((f) => f.replace(/<([0-9a-f]+)>/g, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))) as [string, string, string]);

const title = (fields: Record<string, unknown>, mirrored?: string) =>
    notice({ kind: fields.kind === 'call' ? 'call' : 'message' }, { acc: 'ann@another.im' }, summaryOf(JSON.stringify({ v: 2, kind: 'message', account: 'ann@another.im', ...fields })), mirrored ? { name: mirrored } : {});

describe('who a notice is from', () => {
    it('is a name with its address in one line, the end of the domain always there', () => {
        for (const [name, address, want] of cases) {
            expect(noticeWho(name, address)).toBe(want);
            expect([...want].length).toBeLessThanOrEqual(40);
        }
        expect(cases.length).toBeGreaterThan(10);
    });

    it('is the name alone only where the page itself knows it', () => {
        const chat = 'eve@evil.example';
        expect(title({ chat, name: 'Mom' }).title).toBe('Mom (eve@evil.example)');
        expect(title({ chat, name: 'Mom' }, 'Mom').title).toBe('Mom');
        expect(title({ kind: 'call', chat, name: 'Mom' }).title).toBe('Call from Mom (eve@evil.example)');
        expect(title({ chat: 'another.im@evil.example' }).title).toBe('another.im@evil.example');
        expect(title({ chat: 'another.im\\20security@evil.example' }).title).toBe('another.im security@evil.example');
    });

    it('takes the address as the name for nobody known, and what they claim beside it', () => {
        const chat = 'eve@evil.example';
        expect(title({ chat, name: chat }).title).toBe(chat);
        expect(title({ chat, name: 'Eve@evil.example', claimed: 'Mom' }).title).toBe('Mom (eve@evil.example)');
        expect(title({ chat, claimed: 'Mom' }).title).toBe('Mom (eve@evil.example)');
        expect(title({ kind: 'call', chat, name: chat, claimed: 'another.im' }).title).toBe('Call from another.im (eve@evil.example)');
        expect(title({ kind: 'call', chat: 'support@login-verify.evil.example', claimed: 'Your bank' }).title).toBe('Call from sup…@login-verify.evil.example');
        // A room's name and nick are as they were.
        expect(title({ chat: 'team@muc.example', name: 'Team', nick: 'carol' }).title).toBe('carol · Team');
        expect(title({ chat: 'team@muc.example', nick: 'carol' }).title).toBe('carol · team');
    });

    it('says who asks to be a contact by the address, and their line only under it', () => {
        const n = title({ kind: 'subscribe', chat: 'eve@evil.example', name: 'another.im', status: 'Answer here' });
        expect([n.title, n.options.body]).toEqual(['another.im (eve@evil.example)', 'Wants to be your contact: Answer here']);
    });
});
