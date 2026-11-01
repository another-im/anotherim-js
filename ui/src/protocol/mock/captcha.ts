import type { JsonValue } from '../frames.js';
import type { ChatEntry } from '../model.js';
import { CAPTCHA_PNG } from './accounts.js';
import { mockHandler, type MockContext } from './handlers.js';

/*
 * XEP-0158 on a room's join, as libtacky tells it (`captcha <Challenge>`)
 * and takes the answer (`captcha answer`, `cancel`). A room on
 * `captcha.example`, or one whose name is `captcha` anywhere, asks a
 * picture before it lets us in; one whose name starts with `pow` there asks
 * a proof of work beside it that libtacky (the mock) "failed" to solve, so
 * the form still carries its SHA-256 field. The word is "quack", as the
 * registration's: the room lets us in then; any other answer is refused
 * (not-acceptable) and the join fails, so Try again joins anew.
 *
 * `anotherim.backend.notify('mock', 'captcha_stranger', {})` has someone we
 * are not joining ask one (`known` 0).
 */

const CID = 'sha1+8f35fef110ffc5df08d579a50083ff9308fb6242@bob.xmpp.org';

interface Asked {
    acc: string;
    /** The room's bare JID; '' for a stranger's. */
    room: string;
}

function asked(ctx: MockContext): Map<string, Asked> {
    let m = ctx.state.get('captcha') as Map<string, Asked> | undefined;
    if (!m) ctx.state.set('captcha', (m = new Map()));
    return m;
}

export function mockCaptchaRoom(jid: string): boolean {
    const [local = '', domain = ''] = jid.replace(/\?join$/, '').split('@');
    return domain === 'captcha.example' || local === 'captcha';
}

function form(id: string, about: string, pow: boolean): JsonValue {
    return {
        type: 'form',
        instructions: 'Type the word in the picture.',
        fields: [
            { var: 'FORM_TYPE', type: 'hidden', value: ['urn:xmpp:captcha'] },
            { var: 'from', type: 'hidden', value: [about] },
            { var: 'challenge', type: 'hidden', value: [id] },
            { var: 'sid', type: 'hidden', value: [`sid-${id}`] },
            ...(pow ? [{ var: 'SHA-256', type: 'text-single', label: 'Proof of work', required: false, value: ['c0ffee'] }] : []),
            { var: 'ocr', type: 'text-single', label: 'Enter the text you see', required: true, value: [], media: { cid: CID, type: 'image/png' } },
        ],
    };
}

/** The room's challenge, a moment after the join presence went; the room stays `joining`. */
export function mockAskCaptcha(ctx: MockContext, room: ChatEntry): void {
    const bare = room.jid.replace(/\?join$/, '');
    const id = `captcha-${Math.random().toString(36).slice(2, 10)}`;
    asked(ctx).set(id, { acc: ctx.acc, room: bare });
    ctx.later(() => {
        ctx.emit('captcha', 'Challenge', {
            acc: ctx.acc,
            id,
            from: bare,
            about: `${bare}/${ctx.acc.split('@')[0] ?? 'me'}`,
            known: true,
            text: `Your messages to ${bare} are being held. Fill in the form to be let in.`,
            form: form(id, bare, bare.startsWith('pow')),
            media: { ocr: { type: 'image/png', data: CAPTCHA_PNG } },
        });
    }, 300);
}

function setRoom(ctx: MockContext, bare: string, state: 'joined' | 'error', reason = ''): void {
    const room = ctx.chats.find((c) => c.groupchat && c.jid.replace(/\?join$/, '') === bare);
    if (!room) return;
    room.room_state = state;
    room.room_error = state === 'error' ? 'not-acceptable' : '';
    room.room_reason = reason;
    ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: room as unknown as JsonValue });
    if (state === 'joined') ctx.emit('muc', 'Joined', { acc: ctx.acc, jid: bare });
    // As libtacky's muc tells a refused join presence.
    else ctx.emit('muc', 'Error', { acc: ctx.acc, jid: bare, error: 'not-acceptable', stanza: '' });
    ctx.emit('bookmarks', 'RoomState', { acc: ctx.acc, jid: bare, state, reason });
}

mockHandler('captcha.answer', (args, ctx) => {
    const id = String(args.id ?? '');
    const a = asked(ctx).get(id);
    if (!a) throw new Error('No such challenge (it expired or was answered)');
    asked(ctx).delete(id);
    const values = (args.values ?? {}) as Record<string, JsonValue>;
    if (a.room && values.ocr !== 'quack') {
        ctx.later(() => setRoom(ctx, a.room, 'error', 'The CAPTCHA verification has failed'), 50);
        throw new Error('The CAPTCHA verification has failed');
    }
    if (a.room) ctx.later(() => setRoom(ctx, a.room, 'joined'), 50);
    return '';
});

mockHandler('captcha.cancel', (args, ctx) => {
    const a = asked(ctx).get(String(args.id ?? ''));
    asked(ctx).delete(String(args.id ?? ''));
    // Nothing is sent; the room's own timeout ends the join, sooner here.
    if (a?.room) ctx.later(() => setRoom(ctx, a.room, 'error', 'The room did not let you in without verification'), 500);
});

mockHandler('mock.captcha_stranger', (_args, ctx) => {
    const id = `captcha-${Math.random().toString(36).slice(2, 10)}`;
    asked(ctx).set(id, { acc: ctx.acc, room: '' });
    ctx.emit('captcha', 'Challenge', {
        acc: ctx.acc,
        id,
        from: 'bot@spam.example',
        about: 'bot@spam.example',
        known: false,
        text: '',
        form: form(id, 'bot@spam.example', false),
        media: { ocr: { type: 'image/png', data: CAPTCHA_PNG } },
    });
    return null;
});
