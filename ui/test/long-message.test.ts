// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import type { Mention } from '../src/protocol/generated/api.js';
import {
    forgetLimits,
    isLong,
    learnLimit,
    learnedLimit,
    limitFromError,
    FILE_ONLY_BYTES,
    LONG_CHARS,
    LONG_DEFAULT_BYTES,
    longThreshold,
    partLimit,
    partMentions,
    PART_MAX_BYTES,
    splitMessage,
    textFile,
    textFileCaption,
    utf8Length,
} from '../src/state/long-message.js';
import '../src/views/composer.js';
import '../src/views/message-row.js';
import type { AimComposer } from '../src/views/composer.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import { failReasonText, sendErrorText } from '../src/views/message-row.js';
import { askLongWay, partCount, splitLabel } from '../src/views/long-message.js';

/*
 * Long messages against the server's stanza limit (the user, 2026-10-29):
 * past 10,000 characters Send asks -- a text file, or one message, past 32 KB
 * numbered parts of at most 16 KB each -- and a row the server's limit refused offers the same two ways.
 */

const REFUSAL = "send: the element is 300000 bytes written, over the 262144 this stream's server accepts in one element";

afterEach(() => {
    document.body.innerHTML = '';
    forgetLimits();
});

/** The words of a part without its number. */
const words = (text: string) => text.replace(/ \(\d+\/\d+\)$/, '');

describe('utf8Length', () => {
    it('counts UTF-8 bytes, not characters', () => {
        expect(utf8Length('abc')).toBe(3);
        expect(utf8Length('é')).toBe(2);
        expect(utf8Length('€')).toBe(3);
        expect(utf8Length('😀')).toBe(4);
        expect(utf8Length('👍🏽')).toBe(8);
        expect(utf8Length('\ud800')).toBe(3);
        for (const s of ['Привет, мир', '日本語のテキスト', 'a😀b€c', '👨‍👩‍👧‍👦']) expect(utf8Length(s)).toBe(new TextEncoder().encode(s).length);
    });
});

describe('thresholds', () => {
    it('one message up to 32 KB, and parts of 16 KB', () => {
        expect(longThreshold()).toBe(LONG_DEFAULT_BYTES);
        expect(longThreshold(0)).toBe(32 * 1024);
        expect(partLimit(longThreshold())).toBe(PART_MAX_BYTES);
    });

    it('asks sooner when the server takes less, the encryption allowed for', () => {
        // 256 KiB: plenty, the default stands.
        expect(longThreshold(262144)).toBe(32 * 1024);
        // 20,000 bytes: less the stanza's 4 KB, shrunk by base64.
        expect(longThreshold(20000)).toBe(Math.floor(((20000 - 4096) * 3) / 4));
        expect(partLimit(longThreshold(20000))).toBe(Math.floor(((20000 - 4096) * 3) / 4));
        // Never below 1 KB, whatever the number.
        expect(longThreshold(100)).toBe(1024);
    });

    it('learns an account’s limit from a refusal’s words', () => {
        expect(limitFromError(REFUSAL)).toBe(262144);
        expect(limitFromError('the element is 2000000 bytes written, over the 1048576 a stanza may be')).toBe(0);
        expect(limitFromError(undefined)).toBe(0);
        expect(learnedLimit('ann@another.im')).toBe(0);
        learnLimit('ann@another.im', 'something else');
        expect(learnedLimit('ann@another.im')).toBe(0);
        learnLimit('ann@another.im', "send: the element is 30000 bytes written, over the 20000 this stream's server accepts in one element");
        expect(learnedLimit('ann@another.im')).toBe(20000);
        expect(learnedLimit('bob@another.im')).toBe(0);
    });
});

describe('splitMessage', () => {
    const para = (n: number, len: number) => `Paragraph ${n}. ` + 'word '.repeat(len / 5);

    it('leaves words that fit whole as one part, unnumbered', () => {
        expect(splitMessage('  hello  ')).toEqual([{ text: 'hello', from: 0, length: 5 }]);
        expect(splitMessage('   ')).toEqual([]);
    });

    it('cuts at paragraphs, numbers each part at its end, and none is over the limit', () => {
        const text = [1, 2, 3, 4, 5].map((n) => para(n, 6000).trim()).join('\n\n');
        const parts = splitMessage(text, 16 * 1024);
        expect(parts.length).toBe(3);
        parts.forEach((p, i) => {
            expect(p.text.endsWith(` (${i + 1}/3)`)).toBe(true);
            expect(utf8Length(p.text)).toBeLessThanOrEqual(16 * 1024);
        });
        // Whole paragraphs: each part starts with one.
        for (const p of parts) expect(p.text).toMatch(/^Paragraph \d\./);
        // Nothing lost, nothing added but the numbers and the breaks.
        expect(parts.map((p) => words(p.text)).join(' ').replace(/\s+/g, ' ')).toBe(text.replace(/\s+/g, ' '));
    });

    it('cuts at a sentence when there is no paragraph, then at a word', () => {
        const sentences = Array.from({ length: 400 }, (_, i) => `Sentence number ${i} says a little more than nothing at all.`).join(' ');
        const parts = splitMessage(sentences, 4096);
        expect(parts.length).toBeGreaterThan(1);
        for (const p of parts.slice(0, -1)) expect(words(p.text).endsWith('.')).toBe(true);
        for (const p of parts) expect(utf8Length(p.text)).toBeLessThanOrEqual(4096);

        const plain = 'word '.repeat(3000);
        const byWord = splitMessage(plain, 4096);
        for (const p of byWord) {
            expect(words(p.text)).toMatch(/^(word )*word$/);
            expect(utf8Length(p.text)).toBeLessThanOrEqual(4096);
        }
    });

    it('cuts between characters when there is no space at all, never inside one', () => {
        const solid = 'я'.repeat(20000);
        const parts = splitMessage(solid, 4096);
        expect(parts.length).toBeGreaterThan(1);
        for (const p of parts) {
            expect(utf8Length(p.text)).toBeLessThanOrEqual(4096);
            expect(words(p.text)).toMatch(/^я+$/);
        }
        expect(parts.map((p) => words(p.text)).join('')).toBe(solid);
    });

    it('keeps an emoji whole, its modifier and joiners with it', () => {
        const family = '👨‍👩‍👧‍👦';
        const thumbs = '👍🏽';
        const text = (family + thumbs).repeat(800);
        const parts = splitMessage(text, 1000);
        for (const p of parts) {
            expect(utf8Length(p.text)).toBeLessThanOrEqual(1000);
            const w = words(p.text);
            // Only whole sequences: the part is made of the two and nothing broken.
            expect(w.replaceAll(family, '').replaceAll(thumbs, '')).toBe('');
            expect(new TextDecoder().decode(new TextEncoder().encode(p.text))).toBe(p.text);
        }
        expect(parts.map((p) => words(p.text)).join('')).toBe(text);
    });

    it('reserves room for a two-digit count', () => {
        const parts = splitMessage('x'.repeat(5000), 256);
        expect(parts.length).toBeGreaterThanOrEqual(10);
        const n = parts.length;
        parts.forEach((p, i) => {
            expect(p.text.endsWith(` (${i + 1}/${n})`)).toBe(true);
            expect(utf8Length(p.text)).toBeLessThanOrEqual(256);
        });
    });

    it('places each part’s words in the whole, so mentions follow them', () => {
        const body = 'Hello @Mira ' + 'filler '.repeat(400) + '\n\nand @Bob ' + 'tail '.repeat(10);
        const parts = splitMessage(body, 2048);
        expect(parts.length).toBe(2);
        const chars = Array.from(body.trim());
        for (const p of parts) expect(chars.slice(p.from, p.from + p.length).join('')).toBe(words(p.text));
        const mira: Mention = { begin: 6, end: 11, jid: 'mira@another.im', uri: 'xmpp:mira@another.im' };
        const bobAt = Array.from(body).join('').indexOf('@Bob');
        const bob: Mention = { begin: bobAt, end: bobAt + 4, jid: 'bob@another.im', uri: 'xmpp:bob@another.im' };
        expect(partMentions([mira, bob], parts[0]!)).toEqual([mira]);
        const second = partMentions([mira, bob], parts[1]!);
        expect(second).toHaveLength(1);
        expect(Array.from(parts[1]!.text).slice(second[0]!.begin, second[0]!.end).join('')).toBe('@Bob');
    });
});

describe('what is long', () => {
    it('Latin and Cyrillic: past 10,000 characters, however many bytes they take', () => {
        expect(isLong('a'.repeat(LONG_CHARS))).toBe(false);
        expect(isLong('a'.repeat(LONG_CHARS + 1))).toBe(true);
        expect(isLong('я'.repeat(LONG_CHARS))).toBe(false);
        expect(isLong('я'.repeat(LONG_CHARS + 1))).toBe(true);
    });

    it('emoji: one character each, long by their bytes first', () => {
        expect(isLong('👍'.repeat(LONG_DEFAULT_BYTES / 4))).toBe(false);
        expect(isLong('👍'.repeat(LONG_DEFAULT_BYTES / 4 + 1))).toBe(true);
        // Under a bound in bytes that would let them all through: counted as characters, not UTF-16 units.
        expect(isLong('👍'.repeat(LONG_CHARS), 1e6)).toBe(false);
        expect(isLong('👍'.repeat(LONG_CHARS + 1), 1e6)).toBe(true);
    });
});

describe('a long text is cut in no time', () => {
    it('256 KB, no emoji parted wherever it lies', () => {
        // Clusters of 8 and 11 UTF-16 units over a text read in pieces.
        const unit = '👍🏽🇪🇪👨‍👩‍👧‍👦';
        const parts = splitMessage(unit.repeat(6000));
        expect(parts.length).toBeGreaterThan(10);
        const cut = parts.map((p) => words(p.text));
        expect(cut.join('')).toBe(unit.repeat(6000));
        for (const c of cut) expect(c).toMatch(/^(👍🏽|🇪🇪|👨‍👩‍👧‍👦)+$/u);
        const t0 = performance.now();
        splitMessage('x'.repeat(FILE_ONLY_BYTES));
        expect(performance.now() - t0).toBeLessThan(5000);
    });

    it('no cluster is parted at a piece\u2019s edge, whichever half of it the edge falls on', () => {
        for (const unit of ['👍🏽', '🇪🇪', '👨‍👩‍👧‍👦']) {
            for (let lead = 0; lead < 16; lead++) {
                const text = 'a'.repeat(lead) + unit.repeat(200);
                // Parts of one cluster each: any cut in the wrong place shows.
                const cut = splitMessage(text, 1).map((p) => words(p.text));
                expect(cut.join('|')).toBe([...'a'.repeat(lead), ...Array<string>(200).fill(unit)].join('|'));
            }
        }
    });

    it('a cluster longer than a piece stays whole', () => {
        const zalgo = `e${'\u0301'.repeat(2000)}`;
        const parts = splitMessage(`${'a'.repeat(3000)}${zalgo}${'b'.repeat(3000)}`, 5000);
        expect(parts.some((p) => p.text.includes(zalgo))).toBe(true);
    });
});

describe('the text file', () => {
    it('is message.txt in UTF-8 plain text', async () => {
        const f = textFile('Привет 😀');
        expect(f.name).toBe('message.txt');
        expect(f.type).toBe('text/plain');
        expect(new TextDecoder().decode(await f.arrayBuffer())).toBe('Привет 😀');
    });

    it('goes with its first line as the caption, cut near 100 characters', () => {
        expect(textFileCaption('\n  The title  \nthe rest')).toBe('The title');
        const long = 'word '.repeat(60);
        const c = textFileCaption(long);
        expect(c.endsWith('…')).toBe(true);
        expect(Array.from(c).length).toBeLessThanOrEqual(101);
        expect(c).toMatch(/^(word )*word…$/);
        const solid = textFileCaption('я'.repeat(300));
        expect(Array.from(solid).length).toBe(101);
    });
});

describe('the composer', () => {
    async function composer(init: Partial<AimComposer> = {}): Promise<AimComposer> {
        const el = document.createElement('aim-composer') as AimComposer;
        Object.assign(el, init);
        document.body.appendChild(el);
        await el.updateComplete;
        return el;
    }
    const type = (c: AimComposer, text: string) => {
        const a = c.shadowRoot!.querySelector('textarea')!;
        a.value = text;
        a.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const send = (c: AimComposer) => (c.shadowRoot!.querySelector('button.send, button[type=submit]') as HTMLButtonElement).click();

    it('asks for long words and keeps them in the field', async () => {
        const c = await composer({ longAt: 100 });
        const long: string[] = [];
        const sent: string[] = [];
        c.addEventListener('long-compose', (e) => long.push((e as CustomEvent<{ body: string }>).detail.body));
        c.addEventListener('compose', (e) => sent.push((e as CustomEvent<{ body: string }>).detail.body));
        type(c, 'x'.repeat(101));
        await c.updateComplete;
        send(c);
        await c.updateComplete;
        expect(long).toEqual(['x'.repeat(101)]);
        expect(sent).toEqual([]);
        expect(c.shadowRoot!.querySelector('textarea')!.value).toBe('x'.repeat(101));
        // Up to the limit, a plain send.
        type(c, 'x'.repeat(100));
        await c.updateComplete;
        send(c);
        expect(sent).toEqual(['x'.repeat(100)]);
        expect(long).toHaveLength(1);
    });

    it('"/me" words and a bot\u2019s command are asked about by their bytes alone', async () => {
        const c = await composer({ longAt: 20_000, commands: [{ command: '/ask', description: '' }] });
        const long: string[] = [];
        const sent: string[] = [];
        const first = (e: Event) => (e as CustomEvent<{ body: string }>).detail.body.split(' ')[0]!;
        c.addEventListener('long-compose', (e) => long.push(first(e)));
        c.addEventListener('compose', (e) => sent.push(first(e)));
        const say = async (words: string) => {
            type(c, words);
            await c.updateComplete;
            send(c);
            await c.updateComplete;
        };
        for (const lead of ['/me', '/ask', '/asking', '/mend']) await say(`${lead} ${'x'.repeat(LONG_CHARS)}`);
        expect(sent).toEqual(['/me', '/ask']);
        expect(long).toEqual(['/asking', '/mend']);
        for (const lead of ['/me', '/ask']) await say(`${lead} ${'x'.repeat(20_000)}`);
        expect(sent).toHaveLength(2);
        expect(long.slice(2)).toEqual(['/me', '/ask']);
    });

    it('never asks about an edit, nor with no limit set', async () => {
        const c = await composer({ longAt: 10, editing: true });
        const long: unknown[] = [];
        const sent: unknown[] = [];
        c.addEventListener('long-compose', (e) => long.push(e));
        c.addEventListener('compose', (e) => sent.push(e));
        type(c, 'y'.repeat(50));
        await c.updateComplete;
        send(c);
        expect(long).toHaveLength(0);
        expect(sent).toHaveLength(1);
        const d = await composer();
        d.addEventListener('long-compose', (e) => long.push(e));
        type(d, 'z'.repeat(100000));
        await d.updateComplete;
        send(d);
        expect(long).toHaveLength(0);
    });
});

describe('the dialog', () => {
    function fakeStore(answer: 'confirm' | 'alternate' | null | boolean) {
        const asked: Array<Record<string, unknown>> = [];
        const ui = {
            choose: vi.fn(async (o: Record<string, unknown>) => {
                asked.push({ kind: 'choose', ...o });
                return answer as 'confirm' | 'alternate' | null;
            }),
            confirm: vi.fn(async (o: Record<string, unknown>) => {
                asked.push({ kind: 'confirm', ...o });
                return answer === true || answer === 'confirm';
            }),
        };
        return { store: { ui } as never, asked };
    }
    const body = 'Line one\n\n' + 'some words here. '.repeat(3000);

    it('offers the text file first, and the split with its count', async () => {
        const { store, asked } = fakeStore('confirm');
        expect(await askLongWay(store, 'ann@another.im', body)).toBe('file');
        const n = partCount('ann@another.im', body);
        expect(n).toBe(4);
        expect(asked[0]).toMatchObject({
            kind: 'choose',
            title: 'Long message',
            text: 'This message is long (50 KB).',
            confirm: 'Send as a text file',
            alternate: 'Split into 4 messages',
        });
        expect(splitLabel(4)).toBe('Split into 4 messages');
    });

    it('answers split, or nothing on Cancel', async () => {
        expect(await askLongWay(fakeStore('alternate').store, 'ann@another.im', body)).toBe('split');
        expect(await askLongWay(fakeStore(null).store, 'ann@another.im', body)).toBeNull();
    });

    it('offers one message while the words fit in one, and nothing but the file past 256 KiB', async () => {
        const one = fakeStore('alternate');
        expect(await askLongWay(one.store, 'ann@another.im', 'я'.repeat(LONG_DEFAULT_BYTES / 2))).toBe('message');
        expect(one.asked[0]).toMatchObject({ kind: 'choose', confirm: 'Send as a text file', alternate: 'Send as a message' });
        const over = fakeStore('alternate');
        expect(await askLongWay(over.store, 'ann@another.im', 'я'.repeat(LONG_DEFAULT_BYTES / 2) + 'a')).toBe('split');
        const most = fakeStore('confirm');
        expect(await askLongWay(most.store, 'ann@another.im', 'x'.repeat(FILE_ONLY_BYTES))).toBe('file');
        expect(most.asked[0]!.kind).toBe('choose');
        const { store, asked } = fakeStore(true);
        expect(await askLongWay(store, 'ann@another.im', 'x'.repeat(FILE_ONLY_BYTES + 1))).toBe('file');
        expect(asked[0]!.kind).toBe('confirm');
        expect(asked[0]!.confirm).toBe('Send as a text file');
    });

    it('one message is not offered past what the server was seen to take', async () => {
        learnLimit('ann@another.im', "send: the element is 30000 bytes written, over the 12000 this stream's server accepts in one element");
        const { store, asked } = fakeStore('alternate');
        expect(await askLongWay(store, 'ann@another.im', 'x'.repeat(11000))).toBe('split');
        expect(asked[0]!.alternate).toBe('Split into 2 messages');
    });
});

describe('a row the server’s limit refused', () => {
    function msg(over: Partial<Message> = {}): Message {
        return {
            timestamp: 1000,
            from_jid: 'ann@another.im',
            is_outgoing: true,
            edited: false,
            edited_ts: 0,
            retracted: false,
            reply_to_ts: 0,
            reactions: {},
            content: { type: 'text', body: 'z '.repeat(20000) },
            server_status: 'failed',
            fail_reason: 'too-large',
            error: REFUSAL,
            ...over,
        } as Message;
    }
    async function draw(m: Message): Promise<AimMessageRow> {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = m;
        document.body.appendChild(el);
        await el.updateComplete;
        return el;
    }

    it('says why and offers the two ways, not a Retry that cannot work', async () => {
        const el = await draw(msg());
        const line = el.shadowRoot!.querySelector('.failed-line.too-long')!;
        expect(line.querySelector('.why')!.textContent).toBe('Too long for your server');
        expect(line.querySelector('.long-file')!.textContent!.trim()).toBe('Send as a text file');
        expect(line.querySelector('.long-split')!.textContent!.trim()).toBe('Split into 3 messages');
        expect([...line.querySelectorAll('button')].map((b) => b.textContent!.trim())).not.toContain('Retry');
        const got: unknown[] = [];
        el.addEventListener('long-resend', (e) => got.push((e as CustomEvent).detail));
        (line.querySelector('.long-split') as HTMLButtonElement).click();
        (line.querySelector('.long-file') as HTMLButtonElement).click();
        expect(got).toEqual([
            { key: '@1000', way: 'split' },
            { key: '@1000', way: 'file' },
        ]);
    });

    it('splits under the limit the refusal named', async () => {
        const small = "send: the element is 30000 bytes written, over the 12000 this stream's server accepts in one element";
        const el = await draw(msg({ error: small }));
        const n = splitMessage('z '.repeat(20000), partLimit(longThreshold(12000))).length;
        expect(n).toBeGreaterThan(3);
        expect(el.shadowRoot!.querySelector('.long-split')!.textContent!.trim()).toBe(`Split into ${n} messages`);
    });

    it('a too-large row with no words (a file) keeps its plain failure', async () => {
        const el = await draw(msg({ content: { type: 'text', body: '' } }));
        expect(el.shadowRoot!.querySelector('.too-long')).toBeNull();
        expect(el.shadowRoot!.querySelector('.failed-line .retry-send')).not.toBeNull();
    });

    it('names the refusal in words', () => {
        expect(sendErrorText(REFUSAL)).toBe('Too long for your server');
        expect(failReasonText('too-large')).toBe('Too long for your server');
    });
});

describe('drafts: long words sent the way chosen', () => {
    async function setup() {
        const { Backend } = await import('../src/protocol/backend.js');
        const { MockTransport } = await import('../src/protocol/mock/mock-transport.js');
        const { Store } = await import('../src/state/store.js');
        const { drafts } = await import('../src/state/drafts.js');
        const PAVEL = 'pavel@another.im';
        const backend = new Backend(new MockTransport({ autoScript: false, hostUploads: true }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        await store.openChat(PAVEL);
        const texts: Array<{ body: string; reply: string; mentions: Mention[]; opts: unknown }> = [];
        const files: Array<{ files: File[]; extra: Record<string, unknown> }> = [];
        vi.spyOn(store, 'send').mockImplementation((body, reply = '', mentions = [], opts = {}) => {
            texts.push({ body, reply, mentions, opts });
        });
        vi.spyOn(store, 'sendFile').mockImplementation((f, extra = {}) => {
            files.push({ files: [...f], extra: extra as Record<string, unknown> });
        });
        vi.spyOn(store, 'holdsUpload').mockReturnValue(true);
        const sendAlbum = vi.spyOn(store, 'sendAlbum').mockImplementation(() => {});
        return { store, d: drafts(store), acc: store.state.activeAccount, PAVEL, texts, files, sendAlbum };
    }
    const body = 'Title line\n\n' + 'A sentence of the long text. '.repeat(1500);

    it('as a text file: message.txt, the first line its caption, the reply on it', async () => {
        const { d, acc, PAVEL, texts, files } = await setup();
        d.setText(acc, PAVEL, body);
        d.send(acc, PAVEL, [], {}, 'file');
        expect(texts).toEqual([]);
        expect(files).toHaveLength(1);
        expect(files[0]!.files[0]!.name).toBe('message.txt');
        expect(await files[0]!.files[0]!.text()).toBe(body.trim());
        expect(files[0]!.extra.caption).toBe('Title line');
        expect(d.get(acc, PAVEL).text).toBe('');
    });

    it('a file that did not go: its row keeps it for Retry, Remove gives the words and the reply back', async () => {
        const { Backend } = await import('../src/protocol/backend.js');
        const { MockTransport } = await import('../src/protocol/mock/mock-transport.js');
        const { Store } = await import('../src/state/store.js');
        const { drafts } = await import('../src/state/drafts.js');
        const PAVEL = 'pavel@another.im';
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        await store.openChat(PAVEL);
        const acc = store.state.activeAccount;
        const slot = vi.spyOn(store.api, 'messageUploadSlot').mockRejectedValue(new Error('no upload service'));
        const d = drafts(store);
        d.setText(acc, PAVEL, body);
        d.replyTo(acc, PAVEL, { timestamp: 77, from_jid: PAVEL, is_outgoing: false, content: { type: 'text', body: 'q' } } as Message);
        d.send(acc, PAVEL, [], {}, 'file');
        await vi.waitFor(() => expect(store.state.uploads[0]?.error).toBeTruthy(), { timeout: 4000 });
        expect(slot).toHaveBeenCalled();
        expect(store.state.uploads[0]!.name).toBe('message.txt');
        // The words are the row's while it stands, not in two places.
        expect(d.get(acc, PAVEL).text).toBe('');
        d.setText(acc, PAVEL, 'typed since');
        store.cancelUpload(store.state.uploads[0]!.id);
        expect(d.get(acc, PAVEL).text).toBe(`${body.trim()}\ntyped since`);
        expect(d.get(acc, PAVEL).reply).toMatchObject({ key: '@77', body: 'q' });
        expect(store.state.uploads).toEqual([]);
    });

    it('split: numbered parts in order, the reply on the first, mentions in theirs', async () => {
        const { d, acc, PAVEL, texts, files } = await setup();
        d.setText(acc, PAVEL, body);
        d.replyTo(acc, PAVEL, { timestamp: 77, from_jid: PAVEL, is_outgoing: false, content: { type: 'text', body: 'q' } } as Message);
        const mention: Mention = { begin: 0, end: 5, jid: 'pavel@another.im', uri: 'xmpp:pavel@another.im' };
        d.send(acc, PAVEL, [mention], {}, 'split');
        expect(files).toEqual([]);
        expect(texts.length).toBe(3);
        texts.forEach((x, i) => {
            expect(x.body.endsWith(` (${i + 1}/3)`)).toBe(true);
            expect(utf8Length(x.body)).toBeLessThanOrEqual(PART_MAX_BYTES);
        });
        expect(texts.map((x) => x.reply)).toEqual(['@77', '', '']);
        expect(texts[0]!.mentions).toEqual([mention]);
        expect(texts[1]!.mentions).toEqual([]);
        expect(d.get(acc, PAVEL).text).toBe('');
        expect(d.get(acc, PAVEL).reply).toBeNull();
    });

    it('with files in the tray: the text file joins them as an album; a split goes after them', async () => {
        const { d, acc, PAVEL, texts, files, sendAlbum } = await setup();
        d.attach(acc, PAVEL, [new File(['a'], 'a.png', { type: 'image/png' })]);
        d.setText(acc, PAVEL, body);
        d.send(acc, PAVEL, [], {}, 'file');
        expect(sendAlbum).toHaveBeenCalledTimes(1);
        const [albumFiles, caption] = sendAlbum.mock.calls[0]!;
        expect(albumFiles.map((f) => f.name)).toEqual(['a.png', 'message.txt']);
        expect(caption).toBe('Title line');

        d.attach(acc, PAVEL, [new File(['b'], 'b.png', { type: 'image/png' })]);
        d.setText(acc, PAVEL, body);
        d.send(acc, PAVEL, [], {}, 'split');
        expect(files).toHaveLength(1);
        expect(files[0]!.extra.caption).toBe('');
        expect(texts).toHaveLength(3);
    });

    it('splits under the account’s learned limit', async () => {
        const { d, acc, PAVEL, texts } = await setup();
        learnLimit(acc, "send: the element is 30000 bytes written, over the 12000 this stream's server accepts in one element");
        d.setText(acc, PAVEL, body);
        d.send(acc, PAVEL, [], {}, 'split');
        for (const x of texts) expect(utf8Length(x.body)).toBeLessThanOrEqual(partLimit(longThreshold(12000)));
        expect(texts.length).toBeGreaterThan(3);
    });
});
