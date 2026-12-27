// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message, Transfer } from '../src/protocol/model.js';
import { share } from '../src/protocol/mock/fixtures.js';
import type { DirectTransfer } from '../src/state/direct-transfers.js';
import '../src/views/message-row.js';
import { inRing, ringText } from './ring-helper.js';
import type { AimMessageRow } from '../src/views/message-row.js';

/*
 * A bubble's less travelled ways: a reply's mentions, spoilers and search
 * marks moved past the quote it no longer shows, mentions in a styled body
 * and opened from the keyboard, our forward going back to its original,
 * a download or a direct send under way, our own file not up yet, the
 * failed send's and the direct file's words, and the touches that are
 * taken back (a cancelled press, a finger that slides off the shield).
 */

const ROOM = 'tacky@conference.another.im';
const PNG = 'data:image/png;base64,iVBORw0KGgo=';

afterEach(() => {
    document.body.innerHTML = '';
    vi.useRealTimers();
});

function msg(over: Partial<Message> = {}): Message {
    return {
        timestamp: 1000,
        from_jid: `${ROOM}/mira`,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: 'hi' },
        ...over,
    };
}

async function draw(m: Message, set: (el: AimMessageRow) => void = () => {}): Promise<AimMessageRow> {
    const el = document.createElement('aim-message-row') as AimMessageRow;
    el.message = m;
    set(el);
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

function heard(el: HTMLElement, ...names: string[]): Array<[string, unknown]> {
    const got: Array<[string, unknown]> = [];
    for (const n of names) el.addEventListener(n, (e) => got.push([n, (e as CustomEvent).detail]));
    return got;
}

const q = (el: AimMessageRow, sel: string) => el.shadowRoot!.querySelector<HTMLElement>(sel);

/** A reply whose body still opens with the quote: "> q" and a blank line, four code points. */
const REPLY = { reply_to_ts: 5, reply_body: 'q', reply_author_jid: `${ROOM}/reed` };

describe("a reply's marks, past the quote it no longer shows", () => {
    it('moves a mention past the quote and drops one inside it; the chip opens its occupant', async () => {
        const el = await draw(
            msg({
                ...REPLY,
                content: { type: 'text', body: '> q\nhi @Ann' },
                mentions: [
                    { begin: 2, end: 3, uri: `xmpp:${ROOM}/q` },
                    { begin: 7, end: 11, uri: `xmpp:${ROOM}/Ann`, occupant_id: 'occ-ann' },
                ],
            }),
        );
        expect(q(el, '.body')!.textContent!.trim()).toBe('hi Ann');
        const chips = [...el.shadowRoot!.querySelectorAll<HTMLElement>('.body .mention')];
        expect(chips.map((c) => [c.textContent, c.dataset.nick])).toEqual([['Ann', 'Ann']]);
        const got = heard(el, 'open-occupant');
        // Enter or Space on the chip opens it as a tap does; another key does nothing.
        chips[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true, composed: true }));
        chips[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true, cancelable: true }));
        chips[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, composed: true, cancelable: true }));
        expect(got).toEqual([
            ['open-occupant', { nick: 'Ann', occupantId: 'occ-ann' }],
            ['open-occupant', { nick: 'Ann', occupantId: 'occ-ann' }],
        ]);
    });

    it("moves a spoiler past the quote, and a caption's in a media reply", async () => {
        const el = await draw(msg({ ...REPLY, content: { type: 'text', body: '> q\nsecret words' }, spans: [{ kind: 'spoiler', begin: 4, end: 10 }] }));
        expect(q(el, '.body .spoiler')!.textContent).toBe('secret');
        const media = share({ url: 'https://upload.example/a.pdf', mime: 'application/pdf', name: 'a.pdf', size: 10 });
        const cap = await draw(
            msg({ ...REPLY, content: { ...media, caption: '> q\nsee page two' }, spans: [{ kind: 'spoiler', begin: 8, end: 12 }] }),
        );
        expect(q(cap, '.spoiler')!.textContent).toBe('page');
    });

    it('moves the search marks past the quote, drops one inside it, and leaves them be where nothing was cut', async () => {
        const el = await draw(msg({ ...REPLY, content: { type: 'text', body: '> q\nhi you' } }), (r) => {
            r.marks = [
                { offset: 0, length: 1 },
                { offset: 7, length: 3 },
            ];
        });
        expect([...el.shadowRoot!.querySelectorAll('.m-match')].map((m) => m.textContent)).toEqual(['you']);
        // A reply whose quote tacky cut already: the marks are the body's as it is.
        const clean = await draw(msg({ ...REPLY, content: { type: 'text', body: 'hi you' } }), (r) => {
            r.marks = [{ offset: 3, length: 3 }];
        });
        expect([...clean.shadowRoot!.querySelectorAll('.m-match')].map((m) => m.textContent)).toEqual(['you']);
    });
});

describe('a styled body', () => {
    it('draws its mentions as chips, found by their words', async () => {
        const el = await draw(
            msg({
                content: { type: 'text', body: 'hi @Ann' },
                styled: [{ kind: 'plain', runs: [{ text: 'hi @Ann', styles: [], marker: false }] }],
                mentions: [{ begin: 3, end: 7, uri: `xmpp:${ROOM}/Ann` }],
            }),
        );
        expect(q(el, '.body--styled')).not.toBeNull();
        expect(q(el, '.body--styled .mention')!.dataset.nick).toBe('Ann');
    });
});

describe('our forward', () => {
    it('goes back to its original with a tap, unless rows are being picked', async () => {
        const el = await draw(msg({ is_outgoing: true, forward_author: 'Mira', forward_chat: 'mira@example.org', forward_timestamp: 77, forward_date: 1_700_000_000 }));
        const link = q(el, 'button.forwarded.linked')!;
        expect(link.textContent!.trim()).toMatch(/^Forwarded from Mira, /);
        expect(link.getAttribute('title')).toContain('Go to the original message');
        const got = heard(el, 'goto-forwarded');
        link.click();
        expect(got).toEqual([['goto-forwarded', { chat: 'mira@example.org', ts: 77 }]]);
        el.selecting = true;
        await el.updateComplete;
        q(el, 'button.forwarded.linked')!.click();
        expect(got).toHaveLength(1);
    });
});

function transfer(state: Transfer['state']): Transfer {
    return { state, loaded: 3, total: 9, src: '', width: 0, height: 0, error: '' };
}

function direct(over: Partial<DirectTransfer>): DirectTransfer {
    return { id: 1, message: 1000, acc: 'ann@another.im', direction: 'upload', state: 'active', loaded: 3, total: 9, transport: 'http', peer: '', url: '', error: '', ...over } as DirectTransfer;
}

describe('files on their way', () => {
    it('a download under way shows its share and Cancel', async () => {
        const url = 'https://upload.example/a.pdf';
        const el = await draw(msg({ content: share({ url, mime: 'application/pdf', name: 'a.pdf', size: 9 }) }), (r) => {
            r.transfers = { [url]: transfer('active') };
        });
        // The ring at the card's head, the name over the numbers.
        expect(q(el, '.attachment--moving')!.textContent).toContain('a.pdf');
        expect(await ringText(el.shadowRoot)).toBe('3 B / 9 B · 33%');
        const got = heard(el, 'cancel-download');
        (await inRing(el.shadowRoot, 'button.cancel'))!.click();
        expect(got).toEqual([['cancel-download', { url }]]);
    });

    it('our picture going up through the backend is drawn with its progress, and its ring cancels', async () => {
        const el = await draw(
            msg({ is_outgoing: true, content: share({ url: '', mime: 'image/png', name: 'shot.png', size: 9, thumb: PNG, thumb_width: 40, thumb_height: 30 }) }),
            (r) => {
                r.direct = direct({});
            },
        );
        expect(q(el, 'img.shot--sending')!.getAttribute('src')).toBe(PNG);
        const got = heard(el, 'cancel-transfer');
        (await inRing(el.shadowRoot, 'button.cancel'))!.click();
        expect(got).toEqual([['cancel-transfer', { key: '@1000', ts: 1000 }]]);
    });

    it("an offer of ours waits for the contact, with Cancel", async () => {
        const el = await draw(msg({ is_outgoing: true, content: share({ url: '', mime: 'application/pdf', name: 'a.pdf', size: 9, p2p: true }) }), (r) => {
            r.direct = direct({ transport: 'p2p', state: 'offered' });
        });
        expect(q(el, '.attachment--offer')!.textContent).toContain('Waiting for the contact to accept');
        const got = heard(el, 'cancel-transfer');
        q(el, '.attachment--offer button.cancel')!.click();
        expect(got).toEqual([['cancel-transfer', { key: '@1000' }]]);
    });

    it('our round video not up yet is drawn as the local clip', async () => {
        const el = await draw(msg({ is_outgoing: true, content: share({ url: '', mime: 'video/mp4', name: 'note.mp4', size: 9, kind: 'video_note', duration: 4 }) }));
        const note = q(el, '.player--round aim-video-note') as HTMLElement & { state: string; duration: number };
        expect(note.getAttribute('state')).toBe('local');
        expect(note.duration).toBe(4);
    });

    it('K105: a download that failed says so, why in the tooltip, and Retry shows it is trying', async () => {
        vi.useFakeTimers();
        const url = 'https://upload.example/a.pdf';
        const failed = (error: string): Transfer => ({ ...transfer('failed'), loaded: 0, total: 0, error });
        const el = await draw(msg({ content: share({ url, mime: 'application/pdf', name: 'a.pdf', size: 9 }) }), (r) => {
            r.transfers = { [url]: failed('Not found (no such file)') };
        });
        const why = q(el, '.attachment--failed .why')!;
        expect(why.textContent!.trim()).toBe('Download failed');
        expect(why.getAttribute('title')).toBe('Not found (no such file)');
        const got = heard(el, 'load-attachment');
        const retry = () => q(el, '.attachment--failed button.link') as HTMLButtonElement;
        expect(retry().textContent!.trim()).toBe('Retry');
        retry().click();
        await el.updateComplete;
        expect(got).toHaveLength(1);
        // Pressed: it says so at once, and cannot be pressed twice.
        expect(retry().textContent!.trim()).toBe('Retrying…');
        expect(retry().disabled).toBe(true);
        // The fetch failed again at once: still "Retrying…" for a moment, then the failure again.
        el.transfers = { [url]: failed('Server error') };
        await el.updateComplete;
        expect(retry().textContent!.trim()).toBe('Retrying…');
        await vi.advanceTimersByTimeAsync(1500);
        await el.updateComplete;
        expect(retry().textContent!.trim()).toBe('Retry');
        expect(q(el, '.attachment--failed .why')!.getAttribute('title')).toBe('Server error');
    });

    it('a direct file that failed says so', async () => {
        const el = await draw(msg({ content: share({ url: '', mime: 'application/pdf', name: 'a.pdf', size: 9, p2p: true, p2p_state: 'failed' }) }));
        expect(q(el, '.attachment--elsewhere')!.textContent).toContain('Transfer failed');
    });

    it('an upload the user stopped is Cancelled, in our words, with Retry (issue 118 of libtacky)', async () => {
        const el = await draw(msg({ is_outgoing: true, server_status: 'failed', fail_reason: 'cancelled', error: 'cancelled', content: share({ url: '', path: '/tmp/a.pdf', mime: 'application/pdf', name: 'a.pdf', size: 9 }) }));
        expect(q(el, '.failed-line .why')!.textContent).toBe('Cancelled');
        expect(q(el, '.failed-line .retry-send')).not.toBeNull();
        expect(q(el, '.failed')!.getAttribute('title')).toBe('Cancelled');
    });

    it("a Telegram secret chat's message the gateway did not take says so, with Retry", async () => {
        const el = await draw(msg({ is_outgoing: true, server_status: 'failed', fail_reason: 'mtproto', content: { type: 'text', body: 'hi' } }));
        expect(q(el, '.failed-line .why')!.textContent).toBe('Not sent: the Telegram gateway did not take it');
        expect(q(el, '.failed-line .retry-send')).not.toBeNull();
    });

    it('a room message that left out members no key reached names them under the bubble, and no Retry (issue 12)', async () => {
        const el = await draw(msg({ is_outgoing: true, encryption: 'omemo', omemo_left_out: ['reed@example.net', 'lena@example.org'], content: { type: 'text', body: 'hi' } }));
        expect(q(el, '.left-out-line')!.textContent).toBe('Not delivered to reed@example.net, lena@example.org');
        expect(q(el, '.failed-line')).toBeNull();
        const none = await draw(msg({ is_outgoing: true, encryption: 'omemo', omemo_left_out: [], content: { type: 'text', body: 'hi' } }));
        expect(q(none, '.left-out-line')).toBeNull();
        const theirs = await draw(msg({ is_outgoing: false, omemo_left_out: ['reed@example.net'], content: { type: 'text', body: 'hi' } }));
        expect(q(theirs, '.left-out-line')).toBeNull();
    });

    it("the left-out line names them as the chat knows them, a bare JID where it knows no name", async () => {
        const m = msg({ is_outgoing: true, encryption: 'omemo', omemo_left_out: ['reed@example.net', 'lena@example.org'], content: { type: 'text', body: 'hi' } });
        const el = await draw(m, (r) => (r.leftOut = ['Reed', 'lena@example.org']));
        expect(q(el, '.left-out-line')!.textContent).toBe('Not delivered to Reed, lena@example.org');
    });
});

describe('touches taken back', () => {
    const finger = (target: Element, type: string, x = 30, y = 40) =>
        target.dispatchEvent(new PointerEvent(type, { bubbles: true, composed: true, pointerType: 'touch', pointerId: 3, clientX: x, clientY: y }));

    it('a press the system cancels opens no menu and answers nothing', async () => {
        vi.useFakeTimers();
        const el = await draw(msg());
        const got = heard(el, 'message-press', 'message-menu', 'swipe-reply');
        const bubble = q(el, '.bubble')!;
        finger(bubble, 'pointerdown');
        finger(bubble, 'pointercancel');
        vi.advanceTimersByTime(1000);
        expect(got).toEqual([]);
        // Held to the end, the same press is the menu.
        finger(bubble, 'pointerdown');
        vi.advanceTimersByTime(600);
        expect(got.map((g) => g[0])).toEqual(['message-press', 'message-menu']);
    });

    it('a finger that slides off the shield before the long press opens no trust menu; a small wobble still does', async () => {
        vi.useFakeTimers();
        const el = await draw(msg({ encryption: 'omemo', sender_fp: '05ab', omemo_profiles: ['v2'] }), (r) => {
            r.senderTrust = 'undecided';
        });
        const got = heard(el, 'shield-menu');
        const shieldBtn = q(el, '.meta button.omemo')!;
        finger(shieldBtn, 'pointerdown', 30, 40);
        finger(shieldBtn, 'pointermove', 60, 40);
        vi.advanceTimersByTime(1000);
        expect(got).toEqual([]);
        // A move with no press held is nothing to it.
        finger(shieldBtn, 'pointermove', 90, 40);
        finger(shieldBtn, 'pointerdown', 30, 40);
        finger(shieldBtn, 'pointermove', 33, 41);
        vi.advanceTimersByTime(600);
        expect(got).toHaveLength(1);
        expect(got[0]![1]).toMatchObject({ fingerprint: '05ab', x: 30, y: 40 });
    });
});

describe('a picture and a file in one message (issue #322)', () => {
    const base = 'https://upload.example/';
    const media = (...names: string[]) => {
        const all = names.map((name) => share({ url: base + name, name, size: 9, mime: name.endsWith('.png') ? 'image/png' : 'application/pdf' }));
        return msg({ content: { ...all[0]!, attachments: all.flatMap((c) => c.attachments ?? []) } });
    };
    const mixed = (el: AimMessageRow) => [...el.shadowRoot!.querySelectorAll('.bubble .file')].map((f) => f.classList.contains('file--mixed'));

    it('are drawn apart, whichever comes first; an album is one thing above the files', async () => {
        expect(mixed(await draw(media('a.png', 'b.pdf')))).toEqual([true, true]);
        expect(mixed(await draw(media('b.pdf', 'a.png')))).toEqual([true, true]);
        expect(mixed(await draw(media('a.png', 'b.png', 'c.pdf', 'd.pdf')))).toEqual([false, false, true, true]);
        const ticks = await draw(media('a.png', 'b.pdf'), (r) => (r.selecting = true));
        expect(mixed(ticks)).toEqual([true, true]);
    });

    it('files alone, a picture alone and an album alone stay as they were', async () => {
        for (const names of [['b.pdf', 'c.pdf'], ['a.png'], ['b.pdf'], ['a.png', 'c.png']]) expect(mixed(await draw(media(...names)))).not.toContain(true);
    });

    it("a file's name keeps its extension, cut before it, and reads whole", async () => {
        const parts = async (name: string) => {
            const el = await draw(media(name));
            const grow = q(el, '.attachment .grow')!;
            expect(grow.textContent!.trim()).toBe(name);
            return [grow.querySelector('.stem')!.textContent, grow.querySelector('.ext')?.textContent];
        };
        expect(await parts('valjavote_2026.pdf')).toEqual(['valjavote_', '2026.pdf']);
        expect(await parts('a.pdf')).toEqual(['a', '.pdf']);
        // Never a space at the cut (it would be lost there), nor inside a word of another script.
        expect(await parts('my cv.pdf')).toEqual(['my c', 'v.pdf']);
        expect(await parts('דוח.pdf')).toEqual(['דוח', '.pdf']);
        expect(await parts('README')).toEqual(['README', undefined]);
        expect(await parts('.profile')).toEqual(['.profile', undefined]);
    });
});
