import type { Args, JsonValue } from '../frames.js';
import type { OtrStateReply } from '../generated/api.js';
import type { ChatEntry, Message } from '../model.js';
import { CHATS, HISTORY, nowUs } from './fixtures.js';
import { mockHandler, type MockContext } from './handlers.js';
import { stanzaId } from './ids.js';

/*
 * OTR secret chats as libtacky's `otr` module keeps them,
 * for the dev server and the view tests: a stand-in for the shape, not the
 * protocol. The key exchange is a timer, the peer's SMP secret is "duck",
 * the fingerprints are made up per device and their seven emoji picked off
 * the hex. Every change is a `chatlist <Item>` for the row (`kind` secret,
 * the peer's full JID, `otr_state`, `otr_trust`) and an `otr <State>`, as
 * the module emits them.
 *
 * The world: Pavel is online on two devices (the picker), Mira on one
 * (straight in), anyone else on none; both announce OTR. One secret chat with Mira's desk is
 * encrypted and not verified. `mock otrRequest` has Pavel's phone ask for
 * one, `mock otrSmpAsk` has the peer ask an SMP question, `mock
 * otrKeyChange` brings the peer another key (the chat held until seen),
 * `mock otrPeerEnds` has the peer end it.
 */

export const OWN_FINGERPRINT = '7A3F0B1C 9E2D4F60 1B5C8A7D 3E9F2C41 6D0A8B5E';

export const OTR_RESOURCES: Record<string, string[]> = {
    'pavel@another.im': ['pavel@another.im/phone', 'pavel@another.im/laptop'],
    'mira@example.org': ['mira@example.org/desk'],
};

/** The encrypted secret chat the mock starts with. */
export const MIRA_SECRET = 'mira@example.org/desk';
/** The device `mock otrRequest` asks from. */
export const PAVEL_PHONE = 'pavel@another.im/phone';

interface Session {
    state: 'pending' | 'plaintext' | 'awaiting' | 'encrypted' | 'finished';
    fingerprint: string;
    trust: 'untrusted' | 'smp' | 'manual';
    by: string;
    changed: boolean;
    smp: { question: string; ours: boolean; answered?: boolean } | null;
    /** Bumped by every key exchange, so a new key is another fingerprint. */
    epoch: number;
}

function bare(jid: string): string {
    const i = jid.indexOf('/');
    return i < 0 ? jid : jid.slice(0, i);
}

/** A deterministic 40-hex key per device and key exchange, grouped as the module groups it. */
export function fingerprintFor(jid: string, epoch = 0): string {
    let h = 0x811c9dc5;
    let hex = '';
    for (let round = 0; hex.length < 40; round++) {
        for (const ch of `${jid}#${epoch}#${round}`) {
            h ^= ch.charCodeAt(0);
            h = Math.imul(h, 0x01000193) >>> 0;
        }
        hex += h.toString(16).padStart(8, '0');
    }
    return hex.slice(0, 40).replace(/(.{8})(?=.)/g, '$1 ').toUpperCase();
}

const SAS_EMOJI = '🐶 🐱 🦁 🐎 🦄 🐷 🐘 🐰 🐼 🐓 🐧 🐢 🐟 🐙 🦋 🌷 🌳 🌵 🍄 🌏 🌙 ☁️ 🔥 🍌 🍎 🍓 🌽 🍕 🎂 ❤️ 😀 🤖'.split(' ');

function emojiFor(fingerprint: string): string {
    const hex = fingerprint.replace(/[^0-9a-f]/gi, '');
    if (!hex) return '';
    const out: string[] = [];
    for (let i = 0; i < 7; i++) out.push(SAS_EMOJI[parseInt(hex.slice(i * 2, i * 2 + 2) || '0', 16) % SAS_EMOJI.length]!);
    return out.join(' ');
}

function contactName(jid: string): string {
    return CHATS.find((c) => c.jid === bare(jid))?.name ?? bare(jid).split('@')[0] ?? jid;
}

function secretEntry(jid: string, s: Pick<Session, 'state' | 'trust'>, history: Record<string, Message[]> = HISTORY): ChatEntry {
    const tail = history[jid]?.at(-1);
    return {
        jid,
        kind: 'secret',
        peer: bare(jid),
        resource: jid.slice(jid.indexOf('/') + 1),
        name: contactName(jid),
        source: 'otr',
        groupchat: false,
        autojoin: false,
        last_activity: tail?.timestamp ?? nowUs(),
        ...(tail ? { last_message: tail } : {}),
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        pinned: 0,
        callable: false,
        otr_state: s.state,
        otr_trust: s.trust,
    } as ChatEntry;
}

// The world: one encrypted, unverified secret chat with Mira's desk.
const US = 1_000_000;
/** An hour before Mira's last message, so the secret chat sits under her ordinary one. */
const BASE = (CHATS.find((c) => c.jid === 'mira@example.org')?.last_activity ?? nowUs()) - 3600 * US;
function row(body: string, outgoing: boolean, ago: number): Message {
    const timestamp = BASE - ago * US;
    return {
        timestamp,
        is_outgoing: outgoing,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        encryption: 'otr',
        sender_fp: fingerprintFor(MIRA_SECRET).replace(/ /g, ''),
        server_status: '',
        remote_status: '',
        ...(outgoing ? { own_id: stanzaId() } : { nick: 'Mira', from_jid: MIRA_SECRET }),
        content: { type: 'text', body },
    } as Message;
}
HISTORY[MIRA_SECRET] = [row('Off the record, then: the release slips a week.', false, 120), row('Understood. Not a word.', true, 60)];
CHATS.push(secretEntry(MIRA_SECRET, { state: 'encrypted', trust: 'untrusted' }));
// Who announces OTR: Pavel's devices, this app's, carry
// https://ns.another.im/otr/0 in their caps; Mira's client tags its plaintext with
// OTR's whitespace tag. "Start secret chat" prefers OTR for both.
for (const [jid, flag] of [
    ['pavel@another.im', 'otr_capable'],
    ['mira@example.org', 'otr_tagged'],
] as const) {
    const c = CHATS.find((x) => x.jid === jid);
    if (c) c[flag] = true;
}

function sessions(ctx: MockContext): Map<string, Session> {
    let m = ctx.state.get('otr') as Map<string, Session> | undefined;
    if (!m) {
        m = new Map([[MIRA_SECRET, { state: 'encrypted', fingerprint: fingerprintFor(MIRA_SECRET), trust: 'untrusted', by: '', changed: false, smp: null, epoch: 0 }]]);
        ctx.state.set('otr', m);
    }
    return m;
}

function stateOf(s: Session): OtrStateReply {
    return {
        state: s.state,
        fingerprint: s.fingerprint,
        emoji: emojiFor(s.fingerprint),
        trust: s.trust,
        by: s.state === 'finished' ? s.by : '',
        fingerprint_changed: s.changed,
        ssid: s.state === 'encrypted' ? 'c0ffee42deadbeef' : '',
        ssid_bold: s.state === 'encrypted' ? 'first' : '',
        // Where SMP stands, for a page that missed <Smp>.
        smp: s.state === 'encrypted' && s.smp ? (s.smp.ours || s.smp.answered ? 'running' : 'asked') : 'none',
        smp_question: s.state === 'encrypted' && s.smp && !s.smp.ours && !s.smp.answered ? s.smp.question : '',
    };
}

/** The row and `otr <State>`, in that order, as the module emits them. */
function publish(ctx: MockContext, jid: string, s: Session): void {
    let entry = ctx.chats.find((c) => c.jid === jid);
    if (!entry) {
        // The chat as it is now: a forgotten one's rows went to the archive.
        entry = secretEntry(jid, s, ctx.history);
        if (!entry.last_message) entry.last_activity = nowUs();
        ctx.chats.push(entry);
    }
    entry.otr_state = s.state;
    entry.otr_trust = s.trust;
    entry.otr_fingerprint_changed = s.changed;
    ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: entry as unknown as JsonValue });
    ctx.emit('otr', 'State', { acc: ctx.acc, jid, ...(stateOf(s) as unknown as Record<string, JsonValue>) });
}

function chatJid(ctx: MockContext): string {
    if (!ctx.jid.includes('/')) throw new Error(`OTR REFUSED muc: ${ctx.jid || '(none)'} is not a full JID`);
    return ctx.jid;
}

function session(ctx: MockContext, jid: string): Session {
    const s = sessions(ctx).get(jid);
    if (!s) throw new Error(`OTR UNKNOWN ${jid}`);
    return s;
}

/** The key exchange: the peer's device answers a moment later, and the chat is encrypted. */
function exchange(ctx: MockContext, jid: string, s: Session): void {
    ctx.later(() => {
        if (sessions(ctx).get(jid) !== s || s.state !== 'awaiting') return;
        s.state = 'encrypted';
        s.fingerprint = fingerprintFor(jid, s.epoch);
        s.trust = 'untrusted';
        publish(ctx, jid, s);
    }, 900);
}

mockHandler('otr.resources', (_args, ctx) => (OTR_RESOURCES[bare(ctx.jid)] ?? []) as unknown as JsonValue);

mockHandler('otr.fingerprint', (args, ctx) => {
    if (!args.jid) return OWN_FINGERPRINT;
    return sessions(ctx).get(ctx.jid)?.fingerprint ?? '';
});

mockHandler('otr.start', (_args, ctx) => {
    let jid = ctx.jid;
    const contact = ctx.chats.find((c) => c.jid === bare(jid));
    if (contact?.groupchat) throw new Error('OTR REFUSED muc');
    if (!jid.includes('/')) {
        const first = OTR_RESOURCES[jid]?.[0];
        if (!first) throw new Error('OTR REFUSED offline');
        jid = first;
    }
    const was = sessions(ctx).get(jid);
    const s: Session = { state: 'awaiting', fingerprint: was?.fingerprint ?? '', trust: was?.trust ?? 'untrusted', by: '', changed: false, smp: null, epoch: was?.epoch ?? 0 };
    sessions(ctx).set(jid, s);
    publish(ctx, jid, s);
    exchange(ctx, jid, s);
    return jid;
});

mockHandler('otr.accept', (_args, ctx) => {
    const jid = chatJid(ctx);
    const s = session(ctx, jid);
    if (s.state !== 'pending') throw new Error('OTR NO_REQUEST');
    s.state = 'awaiting';
    publish(ctx, jid, s);
    exchange(ctx, jid, s);
    return jid;
});

mockHandler('otr.decline', (_args, ctx) => {
    const jid = chatJid(ctx);
    const s = session(ctx, jid);
    if (s.state !== 'pending') throw new Error('OTR NO_REQUEST');
    sessions(ctx).delete(jid);
    const i = ctx.chats.findIndex((c) => c.jid === jid);
    if (i >= 0) ctx.chats.splice(i, 1);
    ctx.emit('chatlist', 'Remove', { acc: ctx.acc, jid });
    return 'declined';
});

mockHandler('otr.end', (_args, ctx) => {
    const jid = chatJid(ctx);
    const s = session(ctx, jid);
    s.state = 'finished';
    s.by = 'us';
    s.smp = null;
    publish(ctx, jid, s);
    return 'finished';
});

// As libtacky: the session ends, the row goes, and its rows leave for the
// message archive (no message is ever deleted while preserve_history is on).
mockHandler('otr.forget', (_args, ctx) => {
    const jid = chatJid(ctx);
    sessions(ctx).delete(jid);
    const i = ctx.chats.findIndex((c) => c.jid === jid);
    if (i >= 0) ctx.chats.splice(i, 1);
    ctx.history[jid] = [];
    ctx.emit('message', 'Cleared', { acc: ctx.acc, jid });
    ctx.emit('chatlist', 'Remove', { acc: ctx.acc, jid });
    return 'forgotten';
});

mockHandler('otr.state', (_args, ctx) => {
    const s = sessions(ctx).get(chatJid(ctx));
    if (!s) return { state: 'plaintext', fingerprint: '', emoji: '', trust: 'untrusted', by: '', fingerprint_changed: false, ssid: '', ssid_bold: '' };
    return stateOf(s) as unknown as JsonValue;
});

mockHandler('otr.pull', (_args, ctx) => {
    const jid = chatJid(ctx);
    publish(ctx, jid, session(ctx, jid));
    return '';
});

mockHandler('otr.verify', (args, ctx) => {
    const jid = chatJid(ctx);
    const s = session(ctx, jid);
    if (!s.fingerprint) throw new Error('OTR NO_FINGERPRINT');
    const said = String(args.fingerprint ?? '').replace(/\s+/g, '').toUpperCase();
    if (said !== s.fingerprint.replace(/\s+/g, '').toUpperCase()) throw new Error('OTR FINGERPRINT_MISMATCH');
    // As the module ranks them: smp over manual over untrusted.
    const on = args.value === 1 || args.value === '1' || args.value === true;
    s.trust = on ? (s.trust === 'smp' ? 'smp' : 'manual') : 'untrusted';
    s.changed = false;
    publish(ctx, jid, s);
    return s.trust;
});

/** The SMP run's end, a moment later: the peer's secret is "duck". */
function settle(ctx: MockContext, jid: string, s: Session, secret: string): void {
    ctx.emit('otr', 'Smp', { acc: ctx.acc, jid, phase: 'progress', question: '' });
    publish(ctx, jid, s);
    ctx.later(() => {
        if (sessions(ctx).get(jid) !== s || !s.smp) return;
        s.smp = null;
        const ok = secret === 'duck';
        if (ok) {
            s.trust = 'smp';
            s.changed = false;
        }
        ctx.emit('otr', 'Smp', { acc: ctx.acc, jid, phase: ok ? 'succeeded' : 'failed', question: '' });
        publish(ctx, jid, s);
    }, 1200);
}

mockHandler('otr.smp_start', (args: Args, ctx) => {
    const jid = chatJid(ctx);
    const s = session(ctx, jid);
    if (s.state !== 'encrypted') throw new Error('OTR NOT_ENCRYPTED');
    s.smp = { question: String(args.question ?? ''), ours: true };
    settle(ctx, jid, s, String(args.secret ?? ''));
    return '';
});

mockHandler('otr.smp_respond', (args: Args, ctx) => {
    const jid = chatJid(ctx);
    const s = session(ctx, jid);
    if (!s.smp || s.smp.ours) throw new Error('OTR NO_SMP');
    s.smp.answered = true;
    settle(ctx, jid, s, String(args.secret ?? ''));
    return '';
});

mockHandler('otr.smp_abort', (_args, ctx) => {
    const jid = chatJid(ctx);
    const s = session(ctx, jid);
    s.smp = null;
    ctx.emit('otr', 'Smp', { acc: ctx.acc, jid, phase: 'aborted', question: '' });
    publish(ctx, jid, s);
    return '';
});

/** Pavel's phone asks for a secret chat: a pending row and `otr <Request>`. */
mockHandler('mock.otrRequest', (args, ctx) => {
    const jid = String(args.jid ?? PAVEL_PHONE);
    const s: Session = { state: 'pending', fingerprint: '', trust: 'untrusted', by: '', changed: false, smp: null, epoch: 0 };
    sessions(ctx).set(jid, s);
    publish(ctx, jid, s);
    ctx.emit('otr', 'Request', { acc: ctx.acc, jid, name: contactName(jid) });
});

/** The peer asks us to verify: an SMP question, '' for a shared secret. */
mockHandler('mock.otrSmpAsk', (args, ctx) => {
    const jid = String(args.jid ?? MIRA_SECRET);
    const s = session(ctx, jid);
    const question = String(args.question ?? '');
    s.smp = { question, ours: false };
    ctx.emit('otr', 'Smp', { acc: ctx.acc, jid, phase: 'asked', question });
    publish(ctx, jid, s);
});

/** A key exchange brings another key: the chat holds its sends until it is seen. */
mockHandler('mock.otrKeyChange', (args, ctx) => {
    const jid = String(args.jid ?? MIRA_SECRET);
    const s = session(ctx, jid);
    s.epoch++;
    s.fingerprint = fingerprintFor(jid, s.epoch);
    s.trust = 'untrusted';
    s.changed = true;
    s.state = 'encrypted';
    publish(ctx, jid, s);
});

/** The peer ends the chat. */
mockHandler('mock.otrPeerEnds', (args, ctx) => {
    const jid = String(args.jid ?? MIRA_SECRET);
    const s = session(ctx, jid);
    s.state = 'finished';
    s.by = 'peer';
    s.smp = null;
    publish(ctx, jid, s);
});
