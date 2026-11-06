import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mockRig, type MockRig } from './mock-cov-helpers.js';
import { ACCOUNT, AVATARS, TELEGRAM_PEER } from '../src/protocol/mock/fixtures.js';
import type { Message, Poll } from '../src/protocol/model.js';

/*
 * The mock's polls and content rows (protocol/mock/content.ts), the
 * account's own name and nick (profile.ts), push targets (push.ts), sign-up
 * and the account's picture (accounts.ts), and the account-wide scheduled
 * list (schedule.ts), as the pages that use them drive them.
 */

const acc = ACCOUNT;
const PAVEL = 'pavel@another.im';

let rig: MockRig;
beforeEach(async () => {
    rig = await mockRig();
});
afterEach(async () => {
    await rig.stop();
});

describe('polls', () => {
    const poll = (ts: number, jid = PAVEL) => rig.call<Message[]>('message', 'history', { acc, chat: jid, limit: 500 }).then((rows) => rows.find((m) => m.timestamp === ts)!.content!.poll!);

    it('sends one with its question and options as the body, and refuses a bad question or options', async () => {
        const ts = await rig.call<number>('polls', 'send', { acc, jid: PAVEL, question: ' Lunch? ', options: ['Soup', ' Salad '], allow_multiple: true, description: 'Today' });
        const p = await poll(ts);
        expect(p).toMatchObject({
            question: 'Lunch?',
            description: 'Today',
            options: [
                { emoji: '1️⃣', label: 'Soup', count: 0 },
                { emoji: '2️⃣', label: 'Salad', count: 0 },
            ],
            allow_multiple: true,
            hide_results: false,
            closed: false,
            total: 0,
        });
        expect(rig.seen('message', 'New')[0]!.message).toMatchObject({ content: { type: 'poll', body: '📊 Poll: Lunch?\nToday\n1️⃣ Soup\n2️⃣ Salad' } });
        const own = await poll(await rig.call<number>('polls', 'send', { acc, jid: PAVEL, question: 'Q', options: ['a', 'b'], emojis: ['🍕', '🍜'] }));
        expect(own.options.map((o) => o.emoji)).toEqual(['🍕', '🍜']);
        await expect(rig.refused('polls', 'send', { acc, jid: PAVEL, question: 'Q', options: ['a', 'b'], emojis: ['🍕', '🍕'] })).resolves.toBe('polls send: one emoji per option, all different');
        await expect(rig.refused('polls', 'send', { acc, jid: PAVEL, question: '', options: ['a', 'b'] })).resolves.toBe('polls send: a title of 1 to 300 characters');
        await expect(rig.refused('polls', 'send', { acc, jid: PAVEL, question: 'x'.repeat(301), options: ['a', 'b'] })).resolves.toBe(
            'polls send: a title of 1 to 300 characters',
        );
        for (const options of [['a'], ['a', ''], ['a', 'b'.repeat(101)], Array.from({ length: 21 }, (_, i) => `o${i}`), 'a b']) {
            await expect(rig.refused('polls', 'send', { acc, jid: PAVEL, question: 'Q', options })).resolves.toBe('polls send: 2 to 20 options of 1 to 100 characters');
        }
    });

    it('counts a vote, takes one back, and refuses a choice out of range or two in a one-answer poll', async () => {
        const ts = await rig.call<number>('polls', 'send', { acc, jid: `${PAVEL}?join`, question: 'Pick', options: ['A', 'B', 'C'] });
        const id = (await poll(ts)).id;
        await rig.call('polls', 'vote', { acc, jid: PAVEL, id, choices: [2] });
        expect(rig.seen('polls', 'Updated').at(-1)).toMatchObject({ acc, jid: PAVEL, timestamp: ts, poll: { options: [{ count: 0 }, { count: 0 }, { count: 1 }], total: 1, my_choices: [2] } });
        expect(rig.seen('message', 'Edited').at(-1)).toMatchObject({ jid: PAVEL, timestamp: ts });
        await rig.call('polls', 'vote', { acc, jid: PAVEL, id });
        expect((rig.seen('polls', 'Updated').at(-1)!.poll as unknown as Poll)).toMatchObject({ options: [{ count: 0 }, { count: 0 }, { count: 0 }], total: 0, my_choices: [] });
        await expect(rig.refused('polls', 'vote', { acc, jid: PAVEL, id, choices: [3] })).resolves.toBe('polls vote: a choice out of range');
        await expect(rig.refused('polls', 'vote', { acc, jid: PAVEL, id, choices: [0.5] })).resolves.toBe('polls vote: a choice out of range');
        await expect(rig.refused('polls', 'vote', { acc, jid: PAVEL, id, choices: [0, 1] })).resolves.toBe('polls vote: one choice only');
        await expect(rig.refused('polls', 'vote', { acc, jid: PAVEL, id: 'nope', choices: [0] })).resolves.toBe('polls vote: no such poll');
    });

    it('closes our own poll with a close row of its own, after which no vote is taken; and refuses to close another\'s or none', async () => {
        const ts = await rig.call<number>('polls', 'send', { acc, chat: PAVEL, question: 'Done?', options: ['Yes', 'No'] });
        const id = (await poll(ts)).id;
        await rig.call('polls', 'close', { acc, jid: PAVEL, id });
        expect(rig.seen('polls', 'Updated').at(-1)).toMatchObject({ poll: { closed: true } });
        const row = (await rig.call<Message[]>('message', 'history', { acc, chat: PAVEL, limit: 500 })).find((m) => m.timestamp === ts)!;
        // The poll is no correction of itself: the close is a row of its own.
        expect(row.edited).toBeFalsy();
        expect(rig.seen('message', 'New').at(-1)!.message).toMatchObject({ content: { type: 'poll', poll: { id: '', closes: id, verified: true, closed: true } } });
        await expect(rig.refused('polls', 'vote', { acc, jid: PAVEL, id, choices: [0] })).resolves.toBe('polls vote: the poll is closed');
        await expect(rig.refused('polls', 'close', { acc, jid: PAVEL, id: 'nope' })).resolves.toBe('polls close: no such poll');

        // Mari's poll in the content rows is not ours.
        await rig.call('mock', 'content', { jid: TELEGRAM_PEER });
        const hers = (await rig.call<Message[]>('message', 'history', { acc, chat: TELEGRAM_PEER, limit: 500 })).find(
            (m) => m.content?.type === 'poll' && !m.is_outgoing && !m.content.poll!.closed,
        )!;
        await expect(rig.refused('polls', 'close', { acc, jid: TELEGRAM_PEER, id: hers.content!.poll!.id })).resolves.toBe('polls close: not our poll');
    });
});

describe('a gateway contact\'s last activity', () => {
    it('is known for a Telegram user, and anyone else\'s server has no record', async () => {
        await expect(rig.call('roster', 'last_activity', { acc, jid: TELEGRAM_PEER })).resolves.toEqual({ seconds: 3 * 3600 + 120, status: '' });
        await expect(rig.refused('roster', 'last_activity', { acc, jid: PAVEL })).resolves.toBe('item-not-found');
    });
});

describe('the content rows', () => {
    it('go into a chat in stamp order, the album\'s sources coming a moment later when asked to', async () => {
        const stamps = await rig.call<number[]>('mock', 'content', { jid: PAVEL, fill: 1 });
        expect(rig.seen('message', 'New')).toHaveLength(stamps.length);
        const rows = await rig.call<Message[]>('message', 'history', { acc, chat: PAVEL, limit: 500 });
        const ts = rows.map((m) => m.timestamp);
        expect([...ts].sort((a, b) => a - b)).toEqual(ts);
        const album = rows.find((m) => m.content?.type === 'media' && m.content.attachments!.length > 1)!;
        expect(album.content!.attachments!.every((a) => a.url === '')).toBe(true);
        expect(rig.seen('message', 'Edited')).toEqual([]);
        await rig.after(1);
        const edited = rig.seen('message', 'Edited');
        expect(edited).toEqual([expect.objectContaining({ jid: PAVEL, timestamp: album.timestamp })]);
        const urls = (edited[0]!.message as unknown as Message).content!.attachments!.map((a) => a.url);
        expect(urls).toEqual(['https://upload.example/IMG_1.jpg', 'https://upload.example/IMG_2.jpg', 'https://upload.example/tickets.pdf']);
    });

    it('fill their album after 300 ms by default, and make Mari a bot with commands', async () => {
        await rig.call('mock', 'content', { fill: 'yes', bot: 1 });
        await rig.after(299);
        expect(rig.seen('message', 'Edited')).toEqual([]);
        await rig.after(1);
        expect(rig.seen('message', 'Edited')).toEqual([expect.objectContaining({ jid: TELEGRAM_PEER })]);
        await expect(rig.call('disco', 'info', { acc, jid: TELEGRAM_PEER })).resolves.toMatchObject({ identities: [{ category: 'client', type: 'bot' }] });
        await expect(rig.call('vcard', 'fetch', { acc, jid: TELEGRAM_PEER })).resolves.toMatchObject({ nickname: '@tallinn_weather_bot' });
        const cmds = await rig.call<Array<{ node: string }>>('adhoc', 'list', { acc, jid: TELEGRAM_PEER });
        expect(cmds.length).toBeGreaterThan(0);
        const done = await rig.call<{ notes: Array<{ body: string }> }>('adhoc', 'execute', { acc, jid: TELEGRAM_PEER, node: 'bot:start' });
        expect(done.notes).toEqual([{ type: 'info', body: 'Sent /start' }]);
        const other = await rig.call<{ notes: Array<{ body: string }> }>('adhoc', 'execute', { acc, jid: TELEGRAM_PEER, node: 'settings' });
        expect(other.notes).toEqual([{ type: 'info', body: 'Done.' }]);
    });
});

describe('the account\'s own name and nick', () => {
    it('keeps the vCard\'s name until cleared', async () => {
        await expect(rig.call('vcard', 'get', { acc })).resolves.toMatchObject({ fetched: true, fn: '', given: '', family: '', nickname: '', access: 'contacts' });
        await expect(rig.call('vcard', 'set_name', { acc, fn: 'Ann Tamm', given: 'Ann', family: 'Tamm' })).resolves.toEqual({});
        await expect(rig.call('vcard', 'get', { acc })).resolves.toMatchObject({ fetched: true, fn: 'Ann Tamm', given: 'Ann', family: 'Tamm', nickname: '' });
        await rig.call('vcard', 'set_name', { acc });
        await expect(rig.call('vcard', 'get', { acc })).resolves.toMatchObject({ fn: '', nickname: '' });
        await expect(rig.call('vcard', 'clear_name', { acc })).resolves.toEqual({});
        await expect(rig.call('vcard', 'get', { acc })).resolves.toMatchObject({ fn: '' });
    });

    it('keeps the whole card vcard set writes, who may see it, and tells of the change', async () => {
        await expect(rig.call('vcard', 'set', { acc, fn: 'Ann Kask', email: ['ann@example.org', ' '], tz: 'Europe/Tallinn', access: 'public' })).resolves.toMatchObject({
            fn: 'Ann Kask',
            email: ['ann@example.org'],
            access: 'public',
            source: 'vcard4',
        });
        await expect(rig.call('vcard', 'get', { acc, jid: acc })).resolves.toMatchObject({ fn: 'Ann Kask', tz: 'Europe/Tallinn', access: 'public' });
        await rig.after(10);
        expect(rig.seen('vcard', 'Changed')).toContainEqual({ acc, jid: acc });
        // A field not given is kept; "" drops one.
        await rig.call('vcard', 'set', { acc, tz: '' });
        await expect(rig.call('vcard', 'get', { acc })).resolves.toMatchObject({ fn: 'Ann Kask', tz: '' });
    });

    it('answers a contact\'s card, empty for someone who published none', async () => {
        await expect(rig.call('vcard', 'get', { acc, jid: 'pavel@another.im' })).resolves.toMatchObject({ fn: 'Pavel Tamm', source: 'vcard4', tz: 'Europe/Tallinn' });
        await expect(rig.call('vcard', 'get', { acc, jid: 'nobody@example.org' })).resolves.toMatchObject({ fn: '', email: [], source: '' });
    });

    it('publishes our nick, read back by nick get, its change told a moment later', async () => {
        await rig.call('nick', 'publish', { acc, nick: 'annie' });
        await expect(rig.call('nick', 'get', { acc, jid: acc })).resolves.toBe('annie');
        expect(rig.seen('nick', 'Changed')).toEqual([]);
        await rig.after(10);
        expect(rig.seen('nick', 'Changed')).toEqual([{ acc, jid: acc }]);
        await rig.call('nick', 'publish', { acc });
        await expect(rig.call('nick', 'get', { acc, jid: acc })).resolves.toBe('');
    });
});

describe('push targets', () => {
    it('keeps one target per service and node, replaced when set again, and removes one', async () => {
        await rig.call('push', 'set_target', { acc, serviceJid: 'push.x', node: 'A', options: { secret: '1' } });
        await rig.call('push', 'set_target', { acc, serviceJid: 'push.x', node: 'B' });
        await rig.call('push', 'set_target', { acc, serviceJid: 'push.x', node: 'A', options: { secret: '2' } });
        await expect(rig.call('push', 'targets', { acc })).resolves.toEqual([
            { serviceJid: 'push.x', node: 'B', options: {} },
            { serviceJid: 'push.x', node: 'A', options: { secret: '2' } },
        ]);
        await expect(rig.call('push', 'remove_target', { acc, serviceJid: 'push.x', node: 'B' })).resolves.toBe('');
        await rig.call('push', 'remove_target', { acc, serviceJid: 'push.y', node: 'A' });
        await expect(rig.call('push', 'targets', { acc })).resolves.toEqual([{ serviceJid: 'push.x', node: 'A', options: { secret: '2' } }]);
        await expect(rig.call('push', 'supported', { acc })).resolves.toBe('supported');
    });
});

describe('sign-up', () => {
    it('reports a server that hands out no accounts', async () => {
        await rig.tell('register', 'connect', { token: 't1', domain: 'closed.example' });
        await rig.after(250);
        expect(rig.seen('register', 'Error')).toEqual([{ token: 't1', message: 'Server does not support in-band registration' }]);
        expect(rig.seen('register', 'Form')).toEqual([]);
    });

    it('says nothing for a sign-up cancelled before the server answered', async () => {
        await rig.tell('register', 'connect', { token: 't2', host: 'pow.example' });
        await rig.tell('register', 'cancel', { token: 't2' });
        await rig.after(250);
        expect(rig.events.filter((e) => e.module === 'register')).toEqual([]);
        await expect(rig.refused('register', 'form', { token: 't2' })).resolves.toBe('No registration session for token "t2"');
    });

    it('refuses a username the server has, a wrong CAPTCHA and a spent form, then takes the right one on a fresh form', async () => {
        const fresh = async () => {
            await rig.tell('register', 'connect', { token: 't3', domain: 'captcha.example' });
            await rig.after(250 + 20);
        };
        await fresh();
        expect(rig.seen('register', 'MediaReady')).toEqual([{ token: 't3', var: 'ocr' }]);
        await rig.tell('register', 'submit', { token: 't3', values: { username: 'taken', ocr: 'quack' } });
        await rig.after(300);
        expect(rig.seen('register', 'Error').at(-1)).toEqual({ token: 't3', message: 'The requested username already exists' });
        // The first submit spent the challenge, as ejabberd deletes it whatever the verdict.
        await rig.tell('register', 'submit', { token: 't3', values: { username: 'ann2', ocr: 'quack' } });
        await rig.after(300);
        expect(rig.seen('register', 'Error').at(-1)).toEqual({ token: 't3', message: 'The CAPTCHA verification has failed' });
        await fresh();
        await rig.tell('register', 'submit', { token: 't3', values: { username: 'ann2', ocr: 'moo' } });
        await rig.after(300);
        expect(rig.seen('register', 'Error').at(-1)).toEqual({ token: 't3', message: 'The CAPTCHA verification has failed' });
        await fresh();
        await rig.tell('register', 'submit', { token: 't3', values: { username: 'ann2', ocr: 'quack' } });
        await rig.after(300);
        expect(rig.seen('register', 'Success')).toEqual([{ token: 't3' }]);
        expect(rig.seen('register', 'Progress')).toEqual([]);
    });
});

describe('the account\'s picture', () => {
    it('takes the picture down, its absence told a moment later', async () => {
        await rig.call('avatar', 'publish', { acc, data: 'iVBORaaa', type: 'image/png' });
        await rig.after(10);
        const hash = rig.seen('avatar', 'Update').at(-1)!.hash as string;
        await expect(rig.call('avatar', 'data', { hash })).resolves.toBe('iVBORaaa');
        await rig.tell('avatar', 'disable', { acc });
        expect(AVATARS[acc]).toBeUndefined();
        await rig.after(10);
        expect(rig.seen('avatar', 'Update').at(-1)).toEqual({ acc, jid: acc, hash: '' });
        await expect(rig.call('avatar', 'data', { hash })).resolves.toBe('');
    });
});

describe('the account-wide scheduled list', () => {
    it('lists every chat\'s scheduled messages, soonest first, each naming its chat', async () => {
        const now = Date.now() * 1000;
        await rig.call('message', 'send', { acc, chat: PAVEL, body: 'later', at: now + 7_200_000_000 });
        await rig.call('message', 'send', { acc, chat: 'mira@example.org', body: 'sooner', at: now + 3_600_000_000 });
        const all = await rig.call<Array<Message & { jid: string }>>('schedule', 'list', { acc });
        // Beside the ones the mock's chats already hold.
        const mine = all.filter((m) => ['sooner', 'later'].includes((m.content as { body: string }).body));
        expect(mine.map((m) => [m.jid, (m.content as { body: string }).body])).toEqual([
            ['mira@example.org', 'sooner'],
            [PAVEL, 'later'],
        ]);
        const at = all.map((m) => m.scheduled_at!);
        expect([...at].sort((a, b) => a - b)).toEqual(at);
        await expect(rig.call('schedule', 'list', { acc: 'bob@another.im' })).resolves.toEqual([]);
    });
});
