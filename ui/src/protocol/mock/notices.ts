import type { JsonValue } from '../frames.js';
import { mockHandler } from './handlers.js';

/*
 * Named triggers for the events libtacky sends when something went wrong
 * somewhere the page did not ask (a voice channel's warning, a mediated
 * invitation bounced, a secret chat's error, a verification cancelled by
 * the other side), each in libtacky's fields, in place of a raw
 * `mock.emit`. One event a call, so a page can show their words one after
 * the other.
 */

/*
 * `groupcall <Warning>` from a MUX voice channel (`kind` muxvoice): `code`
 * not-member, banned, channel-full, sfu-down, resource-constraint,
 * no-e2ee, relay-unavailable, e2ee-refused (`reason` its words, '' for
 * none) or e2ee-downgrade (the dialog asking whether to join anyway, for a
 * channel that still encrypts).
 *
 *     anotherim.backend.request('mock', 'voiceWarning', { jid: 'another.voice@mux.another.im', code: 'channel-full' })
 */
mockHandler('mock.voiceWarning', (args, ctx) => {
    ctx.emit('groupcall', 'Warning', {
        acc: ctx.acc,
        kind: 'muxvoice',
        jid: ctx.jid || 'another.voice@mux.another.im',
        code: String(args.code ?? 'sfu-down'),
        reason: String(args.reason ?? ''),
    });
    return null;
});

/*
 * A moderator's server mute on us in a MUX voice channel (`on` 1), or its
 * lifting (`on` 0): `groupcall <State>` live with our own occupant's
 * `server_mute`, as libtacky tells every change of the call.
 */
mockHandler('mock.voiceServerMute', (args, ctx) => {
    const on = args.on === true || args.on === 1 || args.on === '1';
    ctx.emit('groupcall', 'State', {
        acc: ctx.acc,
        kind: 'muxvoice',
        jid: ctx.jid || 'another.voice@mux.another.im',
        phase: 'live',
        voice: { occupant_id: 'mock-own-occupant', nick: 'ann', server_mute: on } as unknown as JsonValue,
        occupants: [],
    });
    return null;
});

/*
 * `muc <InviteFailed>`: a mediated invitation the room bounced, `error`
 * its condition (forbidden, not-allowed, item-not-found, jid-malformed,
 * remote-server-not-found, recipient-unavailable, ...) and `text` the
 * room's words ('' for none, when the page words the condition itself).
 */
mockHandler('mock.inviteFailed', (args, ctx) => {
    ctx.emit('muc', 'InviteFailed', {
        acc: ctx.acc,
        jid: ctx.jid || 'tacky@conference.another.im',
        to: String(args.to ?? 'pavel@another.im'),
        error: String(args.error ?? 'forbidden'),
        text: String(args.text ?? ''),
    });
    return null;
});

/* `mtproto <Error>`: a Telegram secret chat's failure in the gateway's words. */
mockHandler('mock.mtprotoError', (args, ctx) => {
    ctx.emit('mtproto', 'Error', { acc: ctx.acc, chat: ctx.jid, text: String(args.text ?? 'the gateway lost the secret chat keys') });
    return null;
});

/*
 * The last SAS verification the mock holds, cancelled by the other side
 * with `code` (m.timeout, m.key_mismatch, m.accepted, m.unknown_method,
 * m.user, any other): `matrix <Sas>` stage cancelled.
 */
mockHandler('mock.matrixSasCancel', (args, ctx) => {
    const world = ctx.state.get('matrix') as { sas?: Map<string, { mxid: string; device: string }> } | undefined;
    const last = [...(world?.sas?.entries() ?? [])].at(-1);
    if (!last) throw new Error('no SAS verification to cancel: mock.matrixRequest first');
    const [txn, s] = last;
    ctx.emit('matrix', 'Sas', { acc: ctx.acc, txn, mxid: s.mxid, device: s.device, stage: 'cancelled', emoji: [], decimal: [], reason: String(args.code ?? 'm.timeout') });
    return null;
});
