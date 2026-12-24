// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Attachment, Message } from '../src/protocol/model.js';
import { cardPreview, isCard, isNotice, isService, messageBody, quoteParts } from '../src/protocol/model.js';
import { attachment } from '../src/protocol/mock/fixtures.js';
import { contentRows } from '../src/protocol/mock/content.js';
import { coordinates, mapsUrl } from '../src/state/content.js';
import { sourceCame } from '../src/state/history.js';
import { decide, isGeo } from '../src/state/links.js';
import { birthday, clock, sinceDate } from '../src/views/format.js';
import '../src/views/message-row.js';
import { mediaLayout, type AimMessageRow } from '../src/views/message-row.js';
import { membershipText, serviceText } from '../src/views/rows/service-row.js';
import '../src/views/rows/service-row.js';
import { liveLine } from '../src/views/rows/location-card.js';
import { deadlineTime, nextChoices, pollKind } from '../src/views/rows/poll-card.js';
import { shareable } from '../src/views/sheets/share-contact.js';

/*
 * libtacky 1.1.5's richer content as the app draws it: a place, a shared
 * contact, a poll, a network's service line, hidden links and
 * spoilers, files announced before their source, and captions under the
 * media (albums-captions-spec.md §5.4, content-spec.md §1-5, §7.5).
 */

afterEach(() => {
    document.body.innerHTML = '';
});

const MARI = '100200300@telegram.example.org';
const rows = contentRows(MARI, 1_000_000_000_000_000);
const kind = (k: string) => rows.find((r) => r.content?.type === k || r.content?.kind === k)!;

function msg(over: Partial<Message>): Message {
    return {
        timestamp: 1000,
        from_jid: 'pavel@another.im',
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
    el.avatarAcc = 'ann@another.im';
    set(el);
    document.body.appendChild(el);
    await el.updateComplete;
    // The card inside, drawn on its own update.
    for (const c of el.shadowRoot!.querySelectorAll('aim-location-card, aim-contact-card, aim-poll-card')) {
        await (c as unknown as { updateComplete: Promise<unknown> }).updateComplete;
    }
    return el;
}

const card = (el: AimMessageRow, tag: string) => el.shadowRoot!.querySelector(tag)!.shadowRoot!;

/** The card-action events a row sends up. */
function actions(el: HTMLElement): Array<Record<string, unknown>> {
    const out: Array<Record<string, unknown>> = [];
    el.addEventListener('card-action', (e) => out.push((e as CustomEvent).detail));
    return out;
}

describe('the model', () => {
    it('reads the new rows as cards and notices', () => {
        expect(isCard(kind('location'))).toBe(true);
        expect(isCard(kind('contact'))).toBe(true);
        expect(isCard(kind('poll'))).toBe(true);
        expect(isCard({ ...kind('poll'), retracted: true })).toBe(false);
        expect(isService(kind('pin'))).toBe(true);
        expect(isNotice(kind('pin'))).toBe(true);
        expect(isNotice({ content: { type: 'mtproto_ttl' } })).toBe(true);
        expect(isNotice(kind('location'))).toBe(false);
        // A service line has no words of its own to show or copy: the line is drawn from its kind.
        expect(messageBody(kind('pin'))).toBe('');
    });

    it('words a card for the chat list and a reply quote', () => {
        expect(cardPreview(rows[2]!)).toBe('Location: Town Hall Square');
        expect(cardPreview(rows[3]!)).toBe('Live location');
        expect(cardPreview(kind('contact'))).toBe('Contact: Jaan Tamm');
        expect(cardPreview(kind('poll'))).toBe('Poll: Lunch?');
        expect(quoteParts('x', kind('contact')).words).toBe('Contact: Jaan Tamm');
        expect(quoteParts('', null, 'album')).toEqual({ kind: 'image', words: 'Album' });
        expect(quoteParts('Our trip', null, 'album')).toEqual({ kind: 'image', words: 'Our trip' });
    });

    it('reads a die libtacky 1.1.5-rc1 stored as no card, its body its words', () => {
        const die = msg({ content: { type: 'dice', emoji: '\u{1F3B2}', value: 4, body: '\u{1F3B2} 4' } as unknown as Message['content'] });
        expect(isCard(die)).toBe(false);
        expect(cardPreview(die)).toBe('');
        expect(messageBody(die)).toBe('\u{1F3B2} 4');
    });
});

describe('a place', () => {
    it('is a card with its name, address and coordinates, and Open in maps', async () => {
        const el = await draw(rows[2]!);
        const c = card(el, 'aim-location-card');
        expect(c.querySelector('.title')!.textContent).toBe('Town Hall Square');
        expect(c.querySelector('.address')!.textContent).toContain('Raekoja plats');
        expect(c.querySelector('.coords')!.textContent).toContain('59.4372, 24.7454');
        const open = c.querySelector<HTMLAnchorElement>('a.open-maps')!;
        expect(open.getAttribute('href')).toBe('https://www.openstreetmap.org/?mlat=59.4372&mlon=24.7454#map=16/59.4372/24.7454');
        // The venue's own page asks before it opens.
        expect(c.querySelector('a.venue')!.hasAttribute('data-ask')).toBe(true);
        // No words drawn beside the card: the geo: body is for other clients.
        expect(el.shadowRoot!.querySelector('.body')).toBeNull();
        const got = actions(el);
        c.querySelector<HTMLButtonElement>('button.copy')!.click();
        expect(got).toEqual([{ key: `@${rows[2]!.timestamp}`, action: 'copy', text: '59.4372, 24.7454' }]);
    });

    it('says how a live one stands', () => {
        const now = 1_800_000_000_000_000;
        const live = msg({ timestamp: now - 600e6, edited_ts: now - 60e6, content: { type: 'location', lat: 1, lon: 2, live_until: now + 3600e6, heading: 90 } });
        expect(liveLine(live, now)).toMatch(/^Live until .+ · updated .+ · heading 90°$/);
        expect(liveLine({ ...live, content: { ...live.content!, live_stopped: true } }, now)).toBe('Live location ended');
        expect(liveLine({ ...live, content: { ...live.content!, live_until: now - 1 } }, now)).toBe('Live location ended');
        expect(liveLine(rows[2]!, now)).toBe('');
    });

    it('turns to "ended" at its end, without a reload, and lets its timer go when removed (audit 2026-11-02 U4-6)', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        try {
            vi.setSystemTime(new Date(2026, 10, 2, 10, 0));
            const now = Date.now() * 1000;
            const live = (until: number) =>
                msg({ timestamp: now - 600e6, edited_ts: now - 60e6, content: { type: 'location', lat: 1, lon: 2, live_until: until } });
            const el = await draw(live(now + 60_000e3));
            const loc = el.shadowRoot!.querySelector('aim-location-card') as unknown as HTMLElement & { updateComplete: Promise<unknown>; requestUpdate(): void };
            const line = () => loc.shadowRoot!.querySelector('.live')!.textContent;
            expect(line()).toMatch(/^Live until /);
            await vi.advanceTimersByTimeAsync(30_000);
            expect(line()).toMatch(/^Live until /);
            await vi.advanceTimersByTimeAsync(31_000);
            await loc.updateComplete;
            expect(line()).toBe('Live location ended');
            // Ended, it holds no timer (nor re-arms one on every draw).
            const ended = vi.getTimerCount();
            loc.requestUpdate();
            await loc.updateComplete;
            expect(vi.getTimerCount()).toBe(ended);
            // A second card's timer is let go when the card leaves the page.
            const other = await draw(live(Date.now() * 1000 + 600_000e3));
            const before = vi.getTimerCount();
            other.remove();
            expect(vi.getTimerCount()).toBe(before - 1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('opens in maps by the geo: URI on Android, by OpenStreetMap elsewhere', () => {
        expect(mapsUrl(52.51634, 13.37771, true)).toBe('geo:52.51634,13.37771?q=52.51634,13.37771');
        expect(mapsUrl(52.51634, 13.37771, false)).toContain('openstreetmap.org/?mlat=52.51634&mlon=13.37771');
        expect(coordinates(52.5163449, -13.3)).toBe('52.516345, -13.3');
        expect(isGeo('geo:52.51634,13.37771?q=52.51634,13.37771')).toBe(true);
        expect(isGeo('geo:52.5,13.3?q=Berlin')).toBe(false);
        const a = document.createElement('a');
        a.setAttribute('href', 'geo:52.5,13.3?q=52.5,13.3');
        expect(decide(a, true).what).toBe('open');
        expect(decide(a, false).what).toBe('block');
    });
});

describe('a shared contact', () => {
    it('is a card with the name, the address and the phones, Message and Add contact', async () => {
        const m = kind('contact');
        const el = await draw(m);
        const c = card(el, 'aim-contact-card');
        expect(c.querySelector('.title')!.textContent).toBe('Jaan Tamm');
        expect(c.querySelector('.jid')!.textContent).toBe('100200301@telegram.example.org');
        expect(c.querySelector('.tel')!.textContent).toBe('+372 5555 1234');
        const got = actions(el);
        c.querySelector<HTMLButtonElement>('button.message')!.click();
        c.querySelector<HTMLButtonElement>('button.add')!.click();
        expect(got.map((a) => a.action)).toEqual(['open-chat', 'add-contact']);
        expect(got[1]!.text).toBe('100200301@telegram.example.org');
    });

    it('offers no Add contact for someone in the roster already', async () => {
        const el = await draw(kind('contact'), (r) => (r.contactKnown = true));
        expect(card(el, 'aim-contact-card').querySelector('button.add')).toBeNull();
        expect(card(el, 'aim-contact-card').querySelector('button.message')).not.toBeNull();
    });

    it('with phones alone, adds by the first phone', async () => {
        const el = await draw(msg({ content: { type: 'contact', jid: '', name: 'Reed', tel: ['+49 30 1234567'] } }));
        const c = card(el, 'aim-contact-card');
        expect(c.querySelector('button.message')).toBeNull();
        const got = actions(el);
        c.querySelector<HTMLButtonElement>('button.add')!.click();
        expect(got[0]).toMatchObject({ action: 'add-contact', text: '+49 30 1234567' });
    });
});

describe('a die stored before dice went (libtacky 1.1.5-rc1)', () => {
    it('is drawn as its words, no card', async () => {
        const el = await draw(msg({ content: { type: 'dice', emoji: '\u{1F3B2}', value: 4, body: '\u{1F3B2} 4' } as unknown as Message['content'] }));
        expect(el.shadowRoot!.querySelector('aim-dice-card')).toBeNull();
        expect(el.shadowRoot!.querySelector('.body')!.textContent).toBe('\u{1F3B2} 4');
    });
});

describe('a poll', () => {
    const one = (over: Record<string, unknown> = {}, own = false) =>
        msg({
            is_outgoing: own,
            content: {
                type: 'poll',
                poll: { id: 'P', question: 'Lunch?', options: [{ emoji: '1️⃣', label: 'Pizza', count: 1, voters: [] }, { emoji: '2️⃣', label: 'Ramen', count: 3, voters: [] }], allow_multiple: false, hide_results: false, closed: false, results: false, total: 4, my_choices: [], votes: {}, ...over },
            },
        });

    it('draws the options as bars with their shares and counts, and a tap votes for one answer', async () => {
        const el = await draw(one());
        const c = card(el, 'aim-poll-card');
        expect(c.querySelector('.kind')!.textContent).toBe('Public poll');
        // Each option with the emoji a vote reacts with (urn:fluux:poll:0).
        expect([...c.querySelectorAll('button.option .emoji')].map((e) => e.textContent)).toEqual(['1️⃣', '2️⃣']);
        expect(c.querySelector('button.option .label')!.textContent).toBe('Pizza');
        expect([...c.querySelectorAll('button.option .share')].map((e) => e.textContent)).toEqual(['25%', '75%']);
        expect([...c.querySelectorAll('button.option .n')].map((e) => e.textContent)).toEqual(['1', '3']);
        expect([...c.querySelectorAll<HTMLElement>('button.option .fill')].map((e) => e.style.width)).toEqual(['25%', '75%']);
        expect(c.querySelector('.count')!.textContent!.trim()).toBe('4 votes');
        const got = actions(el);
        c.querySelectorAll<HTMLButtonElement>('button.option')[1]!.click();
        expect(got).toEqual([{ key: '@1000', action: 'vote', choices: [1] }]);
        // Nobody's poll but its author's to close.
        expect(c.querySelector('button.close')).toBeNull();
    });

    it('on a one-answer poll a tap switches our vote, and a tap on ours takes it back', async () => {
        const el = await draw(one({ my_choices: [1] }));
        const c = card(el, 'aim-poll-card');
        const opts = c.querySelectorAll<HTMLButtonElement>('button.option');
        expect([...opts].map((b) => b.getAttribute('aria-checked'))).toEqual(['false', 'true']);
        expect(opts[1]!.querySelector('.mark svg')).not.toBeNull();
        const got = actions(el);
        opts[0]!.click();
        opts[1]!.click();
        expect(got).toEqual([
            { key: '@1000', action: 'vote', choices: [0] },
            { key: '@1000', action: 'vote', choices: [] },
        ]);
    });

    it('on a several-answer poll a tap adds or drops that option', async () => {
        const el = await draw(one({ allow_multiple: true, my_choices: [2], options: ['A', 'B', 'C'].map((label, i) => ({ emoji: `${i + 1}️⃣`, label, count: i === 2 ? 1 : 0, voters: [] })), total: 1 }));
        const c = card(el, 'aim-poll-card');
        expect(c.querySelector('.kind')!.textContent).toBe('Public poll · several answers');
        expect(c.querySelector('button.option')!.getAttribute('role')).toBe('checkbox');
        const got = actions(el);
        c.querySelectorAll<HTMLButtonElement>('button.option')[0]!.click();
        c.querySelectorAll<HTMLButtonElement>('button.option')[2]!.click();
        expect(got).toEqual([
            { key: '@1000', action: 'vote', choices: [0, 2] },
            { key: '@1000', action: 'vote', choices: [] },
        ]);
        expect(c.querySelector('button.vote, button.retract')).toBeNull();
    });

    it('nextChoices: switch on one answer, toggle on several', () => {
        expect(nextChoices({ allow_multiple: false }, [], 1)).toEqual([1]);
        expect(nextChoices({ allow_multiple: false }, [0], 1)).toEqual([1]);
        expect(nextChoices({ allow_multiple: false }, [1], 1)).toEqual([]);
        expect(nextChoices({ allow_multiple: true }, [3], 1)).toEqual([1, 3]);
        expect(nextChoices({ allow_multiple: true }, [1, 3], 3)).toEqual([1]);
    });

    it('its author may close it from the card', async () => {
        const el = await draw(one({ my_choices: [1] }, true));
        const got = actions(el);
        card(el, 'aim-poll-card').querySelector<HTMLButtonElement>('button.close')!.click();
        expect(got).toEqual([{ key: '@1000', action: 'close-poll' }]);
    });

    it('a closed poll: its final tally with its description and emojis, ours ticked, nothing to tap', async () => {
        const q = rows.filter((r) => r.content?.type === 'poll')[1]!;
        const el = await draw(q);
        const c = card(el, 'aim-poll-card');
        expect(c.querySelector('.kind')!.textContent).toBe('Closed · final results');
        expect(c.querySelector('.description')!.textContent).toBe('The summer trip, three days');
        expect([...c.querySelectorAll('.result .emoji')]).toHaveLength(3);
        expect([...c.querySelectorAll('.result .share')].map((e) => e.textContent)).toEqual(['17%', '75%', '8%']);
        expect(c.querySelector('.result.chosen .label')!.textContent).toBe('Tallinn');
        expect(c.querySelector('button.option, button.close')).toBeNull();
        expect(c.querySelector('.correct, .solution')).toBeNull();
    });

    it('hides shares and counts before our vote when its creator asked, and shows them once we voted', async () => {
        const hidden = card(await draw(one({ hide_results: true })), 'aim-poll-card');
        expect(hidden.querySelector('.count')!.textContent).toBe('Vote to see results');
        expect(hidden.querySelector('.share, .n, .fill')).toBeNull();
        expect(hidden.querySelectorAll('button.option')).toHaveLength(2);
        const shown = card(await draw(one({ hide_results: true, my_choices: [0] })), 'aim-poll-card');
        expect(shown.querySelector('.count')!.textContent!.trim()).toBe('4 votes');
        expect(shown.querySelectorAll('.share')).toHaveLength(2);
        expect(shown.querySelector('button.option.on .label')!.textContent).toBe('Pizza');
        // Closed, the tally is no secret any more.
        const closed = card(await draw(one({ hide_results: true, closed: true })), 'aim-poll-card');
        expect(closed.querySelectorAll('.share')).toHaveLength(2);
    });

    it('says "No votes yet" before anyone voted', async () => {
        const c = card(await draw(one({ total: 0, options: [{ emoji: '1️⃣', label: 'A', count: 0, voters: [] }, { emoji: '2️⃣', label: 'B', count: 0, voters: [] }] })), 'aim-poll-card');
        expect(c.querySelector('.count')!.textContent).toBe('No votes yet');
        expect([...c.querySelectorAll('.share')].map((e) => e.textContent)).toEqual(['0%', '0%']);
    });

    it('the count lists who chose each option, a contact by its name, a room\'s voter by nick', async () => {
        const el = await draw(one({ options: [{ emoji: '1️⃣', label: 'Pizza', count: 1, voters: ['mira@example.org'] }, { emoji: '2️⃣', label: 'Ramen', count: 2, voters: ['reed', 'ann@another.im'] }], total: 3 }));
        const pc = el.shadowRoot!.querySelector('aim-poll-card') as unknown as HTMLElement & { names: Record<string, string>; updateComplete: Promise<unknown> };
        pc.names = { 'mira@example.org': 'Mira', 'ann@another.im': 'Ann' };
        await pc.updateComplete;
        const c = pc.shadowRoot!;
        expect(c.querySelector('.voters')).toBeNull();
        expect(c.querySelectorAll<HTMLButtonElement>('button.option')[1]!.title).toBe('reed, Ann');
        c.querySelector<HTMLButtonElement>('button.count')!.click();
        await pc.updateComplete;
        expect([...c.querySelectorAll('.voters')].map((v) => v.textContent)).toEqual(['Mira', 'reed, Ann']);
        expect(c.querySelector('button.count')!.getAttribute('aria-expanded')).toBe('true');
        // Hidden results name nobody.
        const hid = card(await draw(one({ hide_results: true, options: [{ emoji: '1️⃣', label: 'Pizza', count: 1, voters: ['reed'] }, { emoji: '2️⃣', label: 'Ramen', count: 0, voters: [] }] })), 'aim-poll-card');
        expect(hid.querySelector('button.count')).toBeNull();
        expect(hid.querySelector<HTMLButtonElement>('button.option')!.title).toBe('');
    });

    it('past its deadline: final results, nothing to tap, no Close poll', async () => {
        const c = card(await draw(one({ deadline: Date.now() * 1000 - 1_000_000 }, true)), 'aim-poll-card');
        expect(c.querySelector('.kind')!.textContent).toBe('Ended · final results');
        expect(c.querySelector('button.option')).toBeNull();
        expect(c.querySelector('button.close')).toBeNull();
        const open = card(await draw(one({ deadline: Date.now() * 1000 + 3600_000_000 })), 'aim-poll-card');
        expect(open.querySelectorAll('button.option')).toHaveLength(2);
    });

    it('a close of a poll: the tally, nothing to vote or close, marked while unchecked', async () => {
        const close = (verified: boolean) => one({ id: '', closes: 'P', verified, results: true }, true);
        const c = card(await draw(close(false)), 'aim-poll-card');
        expect(c.querySelector('.kind')!.textContent).toBe('Final results');
        expect(c.querySelectorAll('.result')).toHaveLength(2);
        expect(c.querySelector('button.option, button.close')).toBeNull();
        expect(c.querySelector('.unverified span')!.textContent).toBe('Not checked against its poll');
        expect(card(await draw(close(true)), 'aim-poll-card').querySelector('.unverified')).toBeNull();
    });

    it('takes no vote before a room has given it its id', async () => {
        const el = await draw(one({ id: '' }));
        expect([...card(el, 'aim-poll-card').querySelectorAll<HTMLButtonElement>('button.option')].every((b) => b.disabled)).toBe(true);
    });

    it('says when it ends only when it has a deadline and is open', async () => {
        expect(card(await draw(one()), 'aim-poll-card').querySelector('.ends')).toBeNull();
        const soon = Date.now() * 1000 + 3600_000_000;
        const c = card(await draw(one({ deadline: soon, description: 'Friday' })), 'aim-poll-card');
        // Under the question and its description, above the kind line.
        expect(c.querySelector('.description + .ends + .kind')).not.toBeNull();
        expect(c.querySelector('.ends')!.textContent).toBe(`Ends ${deadlineTime(soon)}`);
        expect(card(await draw(one({ deadline: soon, closed: true })), 'aim-poll-card').querySelector('.ends')).toBeNull();
        expect(card(await draw(one({ deadline: Date.now() * 1000 - 1_000_000 })), 'aim-poll-card').querySelector('.ends')).toBeNull();
    });

    it('says the time alone today, the short date with it another day', () => {
        const now = new Date(2026, 10, 2, 10, 0).getTime();
        const today = new Date(2026, 10, 2, 18, 30).getTime() * 1000;
        const later = new Date(2026, 10, 5, 9, 15).getTime() * 1000;
        expect(deadlineTime(today, now)).toBe(clock(today));
        expect(deadlineTime(later, now)).toBe(sinceDate(later / 1000));
        expect(deadlineTime(later, now)).not.toBe(clock(later));
    });

    it('turns to its final results at the deadline, without a reload, and lets its timer go when removed', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        try {
            vi.setSystemTime(new Date(2026, 10, 2, 10, 0));
            const el = await draw(one({ deadline: (Date.now() + 60_000) * 1000 }));
            const poll = el.shadowRoot!.querySelector('aim-poll-card') as unknown as HTMLElement & { updateComplete: Promise<unknown> };
            const c = poll.shadowRoot!;
            expect(c.querySelector('.ends')!.textContent).toBe(`Ends ${clock((Date.now() + 60_000) * 1000)}`);
            expect(c.querySelector('.kind')!.textContent).toBe('Public poll');
            await vi.advanceTimersByTimeAsync(30_000);
            expect(c.querySelector('.kind')!.textContent).toBe('Public poll');
            await vi.advanceTimersByTimeAsync(31_000);
            await poll.updateComplete;
            expect(c.querySelector('.kind')!.textContent).toBe('Ended · final results');
            expect(c.querySelector('.ends')).toBeNull();
            expect(c.querySelector('button.option')).toBeNull();
            // A second card's timer is let go when the card leaves the page.
            const other = await draw(one({ deadline: (Date.now() + 600_000) * 1000 }));
            const before = vi.getTimerCount();
            other.remove();
            expect(vi.getTimerCount()).toBe(before - 1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('is worded by its kind', () => {
        const base = { id: 'P', question: 'q', options: [], total: 0, my_choices: [], votes: {}, results: false, hide_results: false };
        expect(pollKind({ ...base, allow_multiple: true, closed: false })).toBe('Public poll · several answers');
        expect(pollKind({ ...base, allow_multiple: false, closed: false })).toBe('Public poll');
        expect(pollKind({ ...base, allow_multiple: false, closed: true })).toBe('Closed · final results');
        expect(pollKind({ ...base, allow_multiple: false, closed: false, closes: 'P' })).toBe('Final results');
        expect(pollKind({ ...base, allow_multiple: false, closed: false, deadline: 1 })).toBe('Ended · final results');
    });

});

describe('a service line', () => {
    it('is worded from its kind, not its body', () => {
        expect(serviceText(kind('pin'), 'Mari', false)).toBe('Mari pinned “See you at 8 by the fountain”');
        expect(serviceText({ ...kind('pin'), reply_body: '' }, 'Mari', true)).toBe('You pinned a message');
        expect(serviceText(kind('ttl'), 'Mari', false)).toBe('Mari set messages to auto-delete after 1 day');
        expect(serviceText(kind('joined'), 'Mari', false, 'Telegram')).toBe('Mari joined Telegram');
        expect(serviceText(msg({ content: { type: 'service', kind: 'custom', attrs: { text: 'Something new' }, body: 'x' } }), '', false)).toBe('Something new');
        expect(serviceText(msg({ content: { type: 'service', kind: 'brand-new', body: 'The gateway says so' } }), '', false)).toBe('The gateway says so');
        expect(serviceText(msg({ content: { type: 'mtproto_ttl', by: 'me', seconds: '3600' } }), '', false)).toBe('You set the self-destruct timer to 1 hour');
        expect(serviceText(msg({ content: { type: 'mtproto_screenshot', by: 'peer' } }), 'Mari', false)).toBe('Mari took a screenshot');
    });

    it('words a room\'s membership change for one person or several', () => {
        expect(membershipText('joined', ['Anna'])).toBe('Anna joined');
        expect(membershipText('left', ['Anna'])).toBe('Anna left');
        expect(membershipText('removed', ['Anna'])).toBe('Anna was removed');
        expect(membershipText('banned', ['Anna'])).toBe('Anna was banned');
        expect(membershipText('renamed', ['Anna'], 'Annie')).toBe('Anna is now Annie');
        expect(membershipText('joined', ['Anna', 'Bob'])).toBe('Anna and Bob joined');
        expect(membershipText('removed', ['Anna', 'Bob', 'Cy'])).toBe('Anna, Bob, and Cy were removed');
        expect(membershipText('banned', ['Anna', 'Bob', 'Cy', 'Di', 'Ed'])).toBe('Anna, Bob, and 3 others were banned');
        expect(membershipText('left', ['Anna', 'Bob', 'Cy', 'Di'])).toBe('Anna, Bob, and 2 others left');
    });

    // review13 APP-9: a kind a later libtacky adds reads as the row's English body, not a bare name.
    it("draws an unknown membership kind by the row's body", async () => {
        expect(membershipText('invited', ['Anna'])).toBe('');
        expect(membershipText('invited', ['Anna', 'Bob'])).toBe('');
        const el = document.createElement('aim-service-row');
        el.message = msg({ from_jid: '', content: { type: 'muc_membership', kind: 'something', body: 'Anna did something' } });
        el.actor = 'Anna';
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.what')!.textContent).toBe('Anna did something');
    });

    it('a pin goes to the pinned message', async () => {
        const el = document.createElement('aim-service-row');
        el.message = kind('pin');
        el.actor = 'Mari Kask';
        document.body.appendChild(el);
        await el.updateComplete;
        const got: string[] = [];
        el.addEventListener('goto-reply', (e) => got.push((e as CustomEvent).detail.key));
        el.shadowRoot!.querySelector<HTMLButtonElement>('button.pill')!.click();
        expect(got).toEqual([`@${kind('pin').timestamp}`]);
        expect(el.shadowRoot!.textContent).toContain('Mari Kask pinned');
    });
});

describe('hidden links and spoilers', () => {
    const spans = rows.find((r) => r.spans?.length)!;

    it('draw a link over its words, its address asked before it opens, and a spoiler veiled until tapped', async () => {
        const el = await draw(spans);
        const body = el.shadowRoot!.querySelector('.body')!;
        const a = body.querySelector<HTMLAnchorElement>('a.link--hidden')!;
        expect(a.textContent).toBe('the manual');
        expect(a.getAttribute('href')).toBe('https://another.im/docs');
        expect(a.title).toBe('https://another.im/docs');
        expect(a.hasAttribute('data-ask')).toBe(true);
        const veil = body.querySelector<HTMLElement>('.spoiler')!;
        expect(veil.textContent).toBe('the butler did it');
        expect(veil.classList.contains('revealed')).toBe(false);
        veil.click();
        expect(veil.classList.contains('revealed')).toBe(true);
    });

    it('in a styled body too', async () => {
        const el = await draw({
            ...spans,
            styled: [{ kind: 'plain', runs: [{ text: spans.content!.body!, styles: [], marker: false }] }],
        });
        const body = el.shadowRoot!.querySelector('.body--styled')!;
        expect(body.querySelector('a.link--hidden')!.textContent).toBe('the manual');
        expect(body.querySelector('.spoiler')!.textContent).toBe('the butler did it');
    });

    it('a link to anything but a web, mail or xmpp address stays words', async () => {
        const el = await draw(msg({ spans: [{ kind: 'link', begin: 0, end: 2, href: 'javascript:alert(1)' }], content: { type: 'text', body: 'hi there' } }));
        expect(el.shadowRoot!.querySelector('a')).toBeNull();
    });
});

describe('files and their captions', () => {
    const pic = (n: string, over: Partial<Attachment> = {}) => attachment({ url: `https://up.example/${n}.jpg`, type: 'image', name: `${n}.jpg`, mime: 'image/jpeg', ...over });
    const pdf = attachment({ url: 'https://up.example/t.pdf', type: 'file', name: 't.pdf', mime: 'application/pdf', size: 1000 });

    it('draws the caption under a single file, not above it', async () => {
        const el = await draw(msg({ content: { type: 'media', caption: 'the view', attachments: [pdf] } }));
        const kids = [...el.shadowRoot!.querySelector('.bubble')!.children].map((c) => c.className);
        expect(kids.indexOf('attachment')).toBeLessThan(kids.findIndex((c) => c.includes('body--caption')));
    });

    it('a mixed album: the pictures a grid, the rest a list under it, the caption last', async () => {
        const m = msg({ content: { type: 'media', caption: 'trip', attachments: [pic('a'), pdf, pic('b')] } });
        const { grid, list } = mediaLayout(m);
        expect(grid.map(([, i]) => i)).toEqual([0, 2]);
        expect(list.map(([, i]) => i)).toEqual([1]);
        const el = await draw(m);
        const kids = [...el.shadowRoot!.querySelector('.bubble')!.children].map((c) => c.className.split(' ')[0]);
        const at = (c: string) => kids.indexOf(c);
        expect(at('album')).toBeGreaterThanOrEqual(0);
        // Each file in its box (#144: its own menu), which draws nothing.
        expect(at('album')).toBeLessThan(at('file'));
        expect(at('file')).toBeLessThan(at('body'));
        expect(el.shadowRoot!.querySelector('.bubble > .file > .attachment')).not.toBeNull();
        expect(el.shadowRoot!.querySelectorAll('.album > .file').length).toBe(2);
    });

    it('one picture with a file is no grid', () => {
        expect(mediaLayout(msg({ content: { type: 'media', caption: '', attachments: [pic('a'), pdf] } })).grid).toEqual([]);
    });

    it('draws a file announced before its source as a waiting tile, nothing to fetch', async () => {
        const album = rows.find((r) => r.content?.type === 'media')!;
        const el = await draw({ ...album, timestamp: Date.now() * 1000 });
        const pending = el.shadowRoot!.querySelectorAll('[data-pending]');
        expect(pending.length).toBe(3);
        expect(el.shadowRoot!.querySelector('.album .shot--pending img.under')).not.toBeNull();
        expect(el.shadowRoot!.querySelector('.attachment--pending')!.textContent).toContain('tickets.pdf');
        expect(el.shadowRoot!.textContent).toContain('Waiting for the file');
        // Two days later it has not come; nothing else says so.
        const late = await draw({ ...album, timestamp: (Date.now() - 2 * 24 * 60 * 60_000 - 1000) * 1000 });
        expect(late.shadowRoot!.textContent).toContain('The file did not come');
        expect(late.shadowRoot!.textContent).not.toContain('Waiting for the file');
        expect(el.shadowRoot!.querySelector('.body--caption')!.textContent).toBe('Our trip, more on the way');
    });

    it("knows a source came when an attachment's url arrives", () => {
        const was = msg({ content: { type: 'media', caption: '', attachments: [pic('a', { url: '' })] } });
        expect(sourceCame(was, msg({ content: { type: 'media', caption: '', attachments: [pic('a')] } }))).toBe(true);
        expect(sourceCame(was, was)).toBe(false);
    });
});

describe('the contact card words and the share list', () => {
    it('says a birthday in words, with its year when given', () => {
        // In the locale's own order ("12 March" or "March 12").
        expect(birthday('--03-12')).toMatch(/^(12 March|March 12)$/);
        expect(birthday('1990-03-12')).toMatch(/^(12 March 1990|March 12, 1990)$/);
        expect(birthday('sometime in spring')).toBe('sometime in spring');
        expect(birthday('--02-30')).toBe('--02-30');
    });

    it('lists the roster by name for sharing, the chat itself left out', () => {
        const roster = [
            { jid: 'zed@x.org', name: 'Zed', approved: true, groups: [] },
            { jid: 'amy@x.org', name: 'Amy', approved: true, groups: [] },
            { jid: 'bob@x.org', approved: true, groups: [] },
            { jid: 'gateway.x.org', approved: true, groups: [] },
        ];
        expect(shareable(roster, '', 'zed@x.org').map((r) => r.jid)).toEqual(['amy@x.org', 'bob@x.org']);
        expect(shareable(roster, 'bo', '').map((r) => r.jid)).toEqual(['bob@x.org']);
    });
});
