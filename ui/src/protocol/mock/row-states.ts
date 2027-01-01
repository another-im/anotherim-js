import type { JsonValue } from '../frames.js';
import type { Message } from '../model.js';
import { ACCOUNT, attachment, nowUs } from './fixtures.js';
import { mockHandler, type MockContext } from './handlers.js';

/*
 * Rows in every state a chat can hold, for the screens and the crawl:
 * each set is the rows libtacky files for one family of outcomes, in the
 * fields it gives them (model.ts), put in a chat a minute apart, oldest
 * first, as `message <New>`. A set's rows are what the views tell apart
 * (message-row.ts `#failedLine`, rows/service-row.ts, call-log-row.ts,
 * rows/call-invite-row.ts, rows/poll-card.ts); nothing else in the mock
 * makes them.
 *
 *     anotherim.backend.request('mock', 'rowStates', { set: 'failed' })
 *     anotherim.backend.request('mock', 'rowStates', { set: 'service', jid: 'pavel@another.im' })
 *
 * Sets, each with its chat when `jid` names none:
 * - `failed` (Pavel): our sends that failed, one for each `fail_reason`
 *   and each `error` text tacky words a failure in (upload refused, too
 *   large for the server or the gateway, interrupted, not readable ...).
 * - `marks` (Pavel): an edit with no time, a row another device handed
 *   over, a forward with its origin, a picture with no name, a direct file
 *   in each state of an offer no transfer carries any more.
 * - `service` (Pavel): the gateway's and the secret chat's notices, each
 *   by us and by Pavel (theme, gift, profile photo, auto-delete on and
 *   off, screenshot, the self-destruct timer, disappearing messages off),
 *   and contact request rows.
 * - `calls` (Pavel): calls in every outcome, audio and video, and group
 *   call invitations in each state; the newest a missed one, for the
 *   chat list's preview.
 * - `membership` (the tacky room): people removed and banned, together
 *   and alone, and a rename.
 * - `polls` (the tacky room): a poll with no votes, one past its end,
 *   one the room has not taken yet, a close not checked against its poll.
 *
 * Answers the number of rows put in.
 */

/** A row's fields over the plain one, loosely: the content kinds carry fields `MessageContent` does not list. */
type Over = Record<string, unknown>;

const PAVEL = 'pavel@another.im';
const ROOM = 'tacky@conference.another.im';
const MINUTE = 60_000_000;

function put(ctx: MockContext, jid: string, rows: Over[]): number {
    const start = nowUs() - rows.length * MINUTE;
    rows.forEach((over, i) => {
        const message = {
            timestamp: start + i * MINUTE,
            is_outgoing: false,
            edited: false,
            edited_ts: 0,
            retracted: false,
            reply_to_ts: 0,
            reactions: {},
            from_jid: jid,
            content: { type: 'text', body: '' },
            ...over,
        } as unknown as Message;
        (ctx.history[jid] ??= []).push(message);
        ctx.emit('message', 'New', { acc: ctx.acc, jid, message: message as unknown as JsonValue });
    });
    return rows.length;
}

function text(body: string, over: Over = {}): Over {
    return { content: { type: 'text', body }, ...over };
}

/** Our own send that failed: `fail_reason`, else `error` as tacky words it. */
function failed(body: string, why: { fail_reason?: string; error?: string }, file = false): Over {
    const content = file
        ? { type: 'media', body: '', attachments: [attachment({ url: '', name: `${body}.pdf`, size: 200_000_000, mime: 'application/pdf' })] }
        : { type: 'text', body };
    return { is_outgoing: true, from_jid: ACCOUNT, server_status: 'failed', content, ...why };
}

const SETS: Record<string, { jid: string; rows: (ctx: MockContext, jid: string) => Over[] }> = {
    failed: {
        jid: PAVEL,
        rows: () => [
            failed('Upload refused', { fail_reason: 'upload' }, true),
            failed('Chat not encrypted', { fail_reason: 'not_encrypted', error: 'the chat is not encrypted: nothing was sent' }, true),
            failed('Could not be encrypted', { fail_reason: 'encrypt' }),
            failed('Refused by the server', { fail_reason: 'policy-violation' }),
            failed('Never delivered', { fail_reason: 'delivery' }),
            failed('Declined', { fail_reason: 'declined' }),
            failed('Gateway did not take it', { fail_reason: 'mtproto' }),
            failed('Secret chat not encrypted', { fail_reason: 'otr' }),
            failed('Their OTR key changed', { fail_reason: 'otr_fingerprint_changed' }),
            failed('Out of the room', { fail_reason: 'not-in-room' }),
            failed('Blocked contact', { fail_reason: 'blocked' }),
            failed('A'.repeat(300_000), { fail_reason: 'too-large' }),
            failed('no-upload', { error: 'no upload service advertised by server' }, true),
            failed('restarted', { error: 'interrupted by a restart' }, true),
            failed('unreadable', { error: 'file not readable: permission denied' }, true),
            failed('disco', { error: 'upload service discovery failed: remote-server-timeout' }, true),
            failed('stalled', { error: 'timeout' }, true),
            failed('A channel message', { error: 'a channel takes no message without encryption' }),
            failed('big-server', { error: 'file exceeds server limit (200000000 > 100000000)' }, true),
            failed('big-gateway', { error: 'file exceeds gateway limit (200000000 > 52428800)' }, true),
            failed('big-plain', { error: 'file exceeds server limit' }, true),
            failed('big-gateway-plain', { error: 'file exceeds gateway limit' }, true),
            failed('slot-max', { error: 'slot refused: file-too-large max-file-size=104857600' }, true),
        ],
    },
    marks: {
        jid: PAVEL,
        rows: (_ctx, jid) => [
            text('Edited before tacky kept the time', { is_outgoing: true, from_jid: ACCOUNT, edited: true, edited_ts: 0 }),
            text('Read on my laptop first', { encryption: 'omemo', transferred_from: 1234567, profiles: ['v2'] }),
            text('The pond froze over', {
                forward_author: 'Mari Kask',
                forward_from: 'mari@another.im',
                forward_chat: 'mari@another.im',
                forward_timestamp: nowUs() - 3 * 24 * 60 * MINUTE,
            }),
            { content: { type: 'media', body: '', attachments: [attachment({ url: 'https://upload.another.im/x/pond.jpg', type: 'image', mime: 'image/jpeg', size: 48_000, thumb_width: 640, thumb_height: 480 })] } },
            { content: { type: 'media', body: '', attachments: [attachment({ url: '', name: 'offer-expired.zip', size: 4_000_000, p2p: true, p2p_state: 'expired' } as never)] } },
            { content: { type: 'media', body: '', attachments: [attachment({ url: '', name: 'transfer-failed.zip', size: 4_000_000, p2p: true, p2p_state: 'failed' } as never)] } },
            { server_id: 'srv-77', content: { type: 'media', body: '', attachments: [attachment({ url: '', name: 'taken-elsewhere.zip', size: 4_000_000, p2p: true } as never)] } },
            { is_outgoing: true, from_jid: ACCOUNT, content: { type: 'media', body: '', attachments: [attachment({ url: '', name: 'sent-to-phone.zip', size: 4_000_000, p2p: true } as never)] } },
            text(`Many reactions, ${jid}`, { reactions: { '👍': { reactors: ['a@x.example', 'b@x.example', 'c@x.example', 'd@x.example', 'e@x.example', 'f@x.example', 'g@x.example'], mine: false } } }),
        ],
    },
    service: {
        jid: PAVEL,
        rows: (_ctx, jid) => {
            const by = (actor: string) => ({ from_jid: actor === ACCOUNT ? ACCOUNT : jid, is_outgoing: actor === ACCOUNT });
            const service = (kind: string, actor: string, attrs: Record<string, string> = {}) => ({
                ...by(actor),
                content: { type: 'service', kind, actor, attrs, body: kind },
            });
            const rows: Over[] = [];
            for (const actor of [ACCOUNT, jid]) {
                rows.push(service('theme', actor, { emoji: '🌸' }), service('theme', actor));
                rows.push(service('gift', actor, { text: 'a duck' }), service('photo-suggested', actor));
                rows.push(service('ttl', actor, { period: '86400' }), service('ttl', actor, { period: '0' }));
                rows.push(service('screenshot', actor));
                const me = actor === ACCOUNT;
                rows.push({ ...by(actor), content: { type: 'mtproto_ttl', seconds: 30, by: me ? 'me' : 'peer' } });
                rows.push({ ...by(actor), content: { type: 'mtproto_ttl', seconds: 0, by: me ? 'me' : 'peer' } });
                rows.push({ ...by(actor), content: { type: 'mtproto_screenshot', by: me ? 'me' : 'peer' } });
                rows.push({ ...by(actor), content: { type: 'ephemeral_timer', seconds: 0, by: me ? 'me' : actor, own: me } });
            }
            rows.push(service('custom', jid, { text: 'Pavel changed the group photo' }));
            rows.push({ content: { type: 'subscription_request', status: 'Hi, it is Pavel from the pond' } });
            rows.push({ content: { type: 'subscription_request' } });
            rows.push({ content: { type: 'subscription_approved' } });
            rows.push({ content: { type: 'subscription_accepted' } });
            return rows;
        },
    },
    calls: {
        jid: PAVEL,
        rows: (_ctx, jid) => {
            const call = (state: string, direction: 'in' | 'out', video: boolean, reason = '', duration_ms = 0): Over => ({
                is_outgoing: direction === 'out',
                from_jid: direction === 'out' ? ACCOUNT : jid,
                content: { type: 'call', state, direction, video, reason, duration_ms, sid: `rows-${state}-${direction}-${video ? 'v' : 'a'}-${reason}` },
            });
            const invite = (out: boolean, video: boolean, state: string, live: boolean | null): Over => ({
                is_outgoing: out,
                from_jid: out ? ACCOUNT : jid,
                content: { type: 'call_invite', room: `call-${state}@muc.another.im`, id: `inv-${state}-${out}`, inviter: '', video, state, active: false, live, body: 'group call' },
            });
            return [
                call('ended', 'out', false, '', 312_000),
                call('unanswered', 'out', false),
                call('unanswered', 'out', true),
                call('declined', 'out', false),
                call('declined', 'in', false, 'other_device'),
                call('declined', 'in', true, 'busy'),
                call('failed', 'out', false),
                call('failed', 'out', true),
                call('other_device', 'in', false),
                invite(true, false, 'pending', true),
                invite(true, true, 'pending', null),
                invite(false, true, 'pending', true),
                invite(false, false, 'missed', null),
                invite(false, false, 'elsewhere', null),
                call('unanswered', 'in', false),
                call('missed', 'in', false),
            ];
        },
    },
    membership: {
        jid: ROOM,
        rows: () => {
            const m = (kind: string, nick: string, over: Record<string, string> = {}): Over => ({
                from_jid: '',
                content: { type: 'muc_membership', body: `${nick} ${kind}`, kind, nick, jid: `${nick}@example.org`, ...over },
            });
            // Each run's members a second apart: a run of one kind on a day is one line.
            return [
                m('removed', 'ines'),
                text('Between the runs', { nick: 'mira', from_jid: `${ROOM}/mira` }),
                m('removed', 'jon'), m('removed', 'kai'),
                text('And again', { nick: 'mira', from_jid: `${ROOM}/mira` }),
                m('banned', 'lev'),
                text('One more', { nick: 'mira', from_jid: `${ROOM}/mira` }),
                m('banned', 'max'), m('banned', 'nia'), m('banned', 'oli'), m('banned', 'pat'), m('banned', 'rex'),
                text('Last', { nick: 'mira', from_jid: `${ROOM}/mira` }),
                m('renamed', 'sol', { new_nick: 'Solveig' }),
            ];
        },
    },
    polls: {
        jid: ROOM,
        rows: () => {
            const poll = (id: string, question: string, over: Record<string, unknown> = {}, row: Over = {}): Over => ({
                nick: 'mira',
                from_jid: `${ROOM}/mira`,
                ...row,
                content: {
                    type: 'poll',
                    body: question,
                    poll: {
                        id,
                        question,
                        options: [
                            { label: 'Tea', emoji: '', count: 0, voters: [] },
                            { label: 'Coffee', emoji: '', count: 0, voters: [] },
                        ],
                        total: 0,
                        my_choices: [],
                        allow_multiple: false,
                        hide_results: false,
                        deadline: 0,
                        closed: false,
                        ...over,
                    },
                },
            });
            return [
                poll('rows-fresh', 'Tea or coffee at the meetup?', {}, { is_outgoing: true, nick: 'ann', from_jid: `${ROOM}/ann` }),
                poll('rows-past', 'Which day for the sauna?', { deadline: nowUs() - 60 * MINUTE, total: 1 }),
                poll('', 'Waiting for the room to take it?', {}),
                poll('rows-close', 'Which day for the sauna?', { closes: 'rows-past', verified: false, closed: true }),
            ];
        },
    },
};

export const ROW_SETS = Object.keys(SETS);

mockHandler('mock.rowStates', (args, ctx) => {
    const name = String(args.set ?? '');
    const set = SETS[name];
    if (!set) throw new Error(`rowStates: no set ${name} (${ROW_SETS.join(', ')})`);
    const jid = ctx.jid || set.jid;
    return put(ctx, jid, set.rows(ctx, jid));
});
