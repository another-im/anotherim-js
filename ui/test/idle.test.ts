// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTIVE_MS, AWAY_MS, IdleReport, LAPSED, SEND_IDLE, heardIdle, seenShow, seenText } from '../src/state/idle.js';
import { presenceTone } from '../src/state/chat-actions.js';
import type { Store } from '../src/state/store.js';

/*
 * XEP-0319 (the user, 2026-10-05): a contact is Online only while their
 * presence says so and they did something in the last five minutes, away
 * from then for a day, drawn offline after (extended away only by its own
 * word, the owner 2026-12-14); the words are their status
 * text first, else "Online", "Last seen …", "Last seen N hours ago".
 */
const NOW = Date.UTC(2026, 9, 5, 12, 0, 0);
const ago = (ms: number) => (NOW - ms) * 1000;

describe('the colour a contact is drawn in', () => {
    // The user, 2026-10-05: "Online is last seen <5 minutes ago and/or typing
    // and/or focused. Otherwise yellow and 'Away from <time>'. IF >24h then
    // red away 'Last seen <date time>'"; "If we do not have last interaction
    // time and contact is not online (we do not know for sure) -- then ...
    // 'Last seen recently'".
    it('is "recent" for an online presence with no idle time, and the presence otherwise', () => {
        expect(seenShow('available', 0, NOW)).toBe('recent');
        expect(seenShow('chat', undefined, NOW)).toBe('recent');
        expect(seenShow('away', undefined, NOW)).toBe('away');
    });

    it('is online under five minutes of idle time, whatever the presence says, then away, then lapsed (drawn offline) after a day', () => {
        expect(seenShow('available', ago(ACTIVE_MS - 1000), NOW)).toBe('available');
        expect(seenShow('away', ago(1000), NOW)).toBe('available');
        expect(seenShow('available', ago(ACTIVE_MS), NOW)).toBe('away');
        expect(seenShow('chat', ago(AWAY_MS - 1000), NOW)).toBe('away');
        expect(seenShow('available', ago(AWAY_MS), NOW)).toBe(LAPSED);
        expect(seenShow('chat', ago(AWAY_MS * 6), NOW)).toBe(LAPSED);
        expect(presenceTone(seenShow('available', ago(AWAY_MS), NOW))).toBe('');
    });

    // The owner, 2026-12-14: "don't confuse xa with 'offline but here and
    // receiving push'". Extended away is only a presence that says so.
    it('is extended away only by the presence, never by idle time; an away stays away', () => {
        expect(seenShow('xa', ago(30 * 60_000), NOW)).toBe('xa');
        expect(seenShow('xa', ago(AWAY_MS * 3), NOW)).toBe('xa');
        expect(seenShow('xa', 0, NOW)).toBe('xa');
        expect(seenShow('away', ago(AWAY_MS * 3), NOW)).toBe('away');
    });

    it('brings the idle time forward to a newer message of theirs (heardIdle), never to ours, never over none', () => {
        const old = ago(6 * AWAY_MS);
        expect(heardIdle(old, { timestamp: ago(60_000), is_outgoing: false })).toBe(ago(60_000));
        expect(heardIdle(old, { timestamp: ago(60_000), is_outgoing: true })).toBe(old);
        expect(heardIdle(old, { timestamp: old - 1, is_outgoing: false })).toBe(old);
        expect(heardIdle(old, undefined)).toBe(old);
        expect(heardIdle(0, { timestamp: ago(60_000), is_outgoing: false })).toBe(0);
    });

    it('is online while the contact types or is in the chat, idle time or none', () => {
        expect(seenShow('available', 0, NOW, true)).toBe('available');
        expect(seenShow('away', ago(AWAY_MS * 2), NOW, true)).toBe('available');
    });

    it('keeps do not disturb and offline', () => {
        expect(seenShow('dnd', ago(AWAY_MS * 2), NOW)).toBe('dnd');
        expect(seenShow('dnd', 0, NOW, true)).toBe('dnd');
        expect(seenShow('', ago(AWAY_MS * 2), NOW)).toBe('');
    });
});

describe('the words under their name', () => {
    it('are their status text first', () => {
        expect(seenText('available', 'at work', ago(AWAY_MS * 2), NOW)).toBe('at work');
    });

    it('are the idle time without one', () => {
        expect(seenText('available', '', ago(60_000), NOW)).toBe('Online');
        expect(seenText('available', '', ago(12 * 60_000), NOW)).toBe('Last seen 12 minutes ago');
        expect(seenText('available', '', ago(3 * 3600_000), NOW)).toBe('Last seen 3 hours ago');
        expect(seenText('available', '', ago(AWAY_MS - 60_000), NOW)).toBe('Last seen 23 hours ago');
        expect(seenText('available', '', ago(AWAY_MS + 60_000), NOW)).toMatch(/^Last seen \S/);
        expect(seenText('available', '', ago(AWAY_MS + 60_000), NOW)).not.toBe('Last seen recently');
        expect(seenText('away', '', 0, NOW)).toBe('Not available');
    });

    it('say "Last seen recently" with no idle time to go by, and "Online" while the contact types', () => {
        expect(seenText('available', '', 0, NOW)).toBe('Last seen recently');
        expect(seenText('available', '', 0, NOW, true)).toBe('Online');
    });
});

describe('our own idle time', () => {
    const ACC = 'ann@another.im';
    const BOB = 'bob@example.org';
    let sent: number[];
    let told: Array<[string, number]>;
    /** Each account's send_idle, as privacy_status's values say it; unset is on. */
    let off: Set<string>;
    /** Accounts whose privacy_status has not answered yet. */
    let unread: Set<string>;
    let fire: () => void;
    let report: IdleReport;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        sent = [];
        told = [];
        off = new Set();
        fire = () => {};
        // The account's privacy choices (state/privacy-choices.ts), stood in for.
        unread = new Set();
        const privacy = {
            known: (acc: string) => !unread.has(acc),
            on: (acc: string, key: string) => !(key === SEND_IDLE && off.has(acc)),
            subscribe: (fn: () => void) => {
                fire = fn;
                return () => {};
            },
        };
        const store = {
            state: { accounts: [ACC, BOB] },
            subscribe: () => () => {},
            feature: (key: string) => (key === 'privacy-choices' ? privacy : undefined),
            backend: {
                notify: (_m: string, _f: string, a: { acc: string; since: number }) => {
                    if (a.acc === ACC) sent.push(a.since);
                    told.push([a.acc, a.since]);
                },
            },
        } as unknown as Store;
        report = new IdleReport(store, window);
    });

    afterEach(() => vi.useRealTimers());

    it('is sent once nothing happened for five minutes, and cleared on the next touch', () => {
        vi.advanceTimersByTime(ACTIVE_MS + 30_000);
        expect(sent).toEqual([NOW * 1000]);
        window.dispatchEvent(new Event('keydown'));
        expect(sent).toEqual([NOW * 1000, 0]);
    });

    it('is sent at once when the page goes to the background', () => {
        vi.advanceTimersByTime(10_000);
        report.check(true);
        expect(sent).toEqual([NOW * 1000]);
    });

    it('is not sent with the setting off', () => {
        off.add(ACC);
        report.check(true);
        expect(sent).toEqual([]);
    });

    it('tells an account nothing until its privacy status is read, then only what its send_idle allows (fail private)', () => {
        unread.add(ACC);
        unread.add(BOB);
        off.add(ACC);
        report.check(true);
        expect(told).toEqual([]);
        // The answers land: bob (on) gets the stamp held back, ann (off) nothing at all.
        unread.clear();
        fire();
        expect(told).toEqual([[BOB, NOW * 1000]]);
    });

    it('follows each account\'s own send_idle (libtacky issue #88): one off, the other still told', () => {
        off.add(BOB);
        report.check(true);
        expect(told).toEqual([[ACC, NOW * 1000]]);
        // Turned off for ann too (a change from another device): she is told 0 again.
        off.add(ACC);
        fire();
        expect(told).toEqual([
            [ACC, NOW * 1000],
            [ACC, 0],
        ]);
        // And on again for bob: told the idle time.
        off.delete(BOB);
        fire();
        expect(told.at(-1)).toEqual([BOB, NOW * 1000]);
    });
});

describe("the device a contact's status is read from", () => {
    // The user, 2026-10-05: "we'd also like to see contact statuses by last
    // interaction in priority ... By some XEP" (XEP-0319).
    it('is the one used last: in use now, then the idle ones newest first, then the offline; the show breaks ties', async () => {
        const { byLastInteraction } = await import('../src/state/peer-presence.js');
        const d = (resource: string, show: 'available' | 'chat' | 'away' | 'xa' | 'dnd' | 'offline', idleSince: number) => ({ resource, show, idleSince });
        const rows = [
            d('desk', 'available', ago(3 * 3600_000)),
            d('gone', 'offline', 0),
            d('phone', 'away', 0),
            d('laptop', 'available', ago(10 * 60_000)),
            d('tablet', 'chat', 0),
        ];
        expect([...rows].sort(byLastInteraction).map((r) => r.resource)).toEqual(['tablet', 'phone', 'laptop', 'desk', 'gone']);
    });
});
