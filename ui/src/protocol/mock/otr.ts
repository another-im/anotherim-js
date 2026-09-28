import type { JsonValue } from '../frames.js';
import type { ChatEntry } from '../model.js';
import { mockHandler, type MockContext } from './handlers.js';

/*
 * Secret chats (GROUPCALLS.md §4.3), the `otr` module as the dev server and
 * the view tests see it. A stand-in for the shape, not the protocol: the AKE
 * is a timer, the peer answers every SMP with the secret "duck", and the
 * fingerprints are made up (and their seven emoji picked off the hex, not
 * the SHA-256 the module takes: a shape, not the derivation). The entry it creates is what the real module
 * creates -- `kind secret`, the peer's full JID, `otr_state`/`otr_trust` --
 * and every state change is a `chatlist <Item>` and an `otr <State>`, in
 * that order, as the real one emits them.
 *
 * Resources: pavel is online twice (the picker), mira once (straight in),
 * anyone else not at all (the explanation).
 */

const OWN_FINGERPRINT = '7A3F0B1C 9E2D4F60 1B5C8A7D 3E9F2C41 6D0A8B5E';

const RESOURCES: Record<string, string[]> = {
    'pavel@another.im': ['pavel@another.im/phone', 'pavel@another.im/laptop'],
    'mira@example.org': ['mira@example.org/desk'],
};

interface Session {
    state: 'plaintext' | 'awaiting' | 'encrypted' | 'finished';
    fingerprint: string;
    trust: 'untrusted' | 'verified';
    ssid: string;
    smp: { question: string; initiator: boolean } | null;
}

function sessions(ctx: MockContext): Map<string, Session> {
    let m = ctx.state.get('otr') as Map<string, Session> | undefined;
    if (!m) ctx.state.set('otr', (m = new Map()));
    return m;
}

function bare(jid: string): string {
    const i = jid.indexOf('/');
    return i < 0 ? jid : jid.slice(0, i);
}

/** A deterministic 40-hex key per resource, spaced as the module spaces it. */
function fingerprintFor(jid: string): string {
    let h = 0x811c9dc5;
    let hex = '';
    for (let round = 0; hex.length < 40; round++) {
        for (const ch of `${jid}#${round}`) {
            h ^= ch.charCodeAt(0);
            h = Math.imul(h, 0x01000193) >>> 0;
        }
        hex += h.toString(16).padStart(8, '0');
    }
    return hex.slice(0, 40).replace(/(.{8})(?=.)/g, '$1 ').toUpperCase();
}

// The sixty-four SAS emoji, in the module's order (another-tacky sas.tcl).
const SAS_EMOJI =
    '🐶 🐱 🦁 🐎 🦄 🐷 🐘 🐰 🐼 🐓 🐧 🐢 🐟 🐙 🦋 🌷 🌳 🌵 🍄 🌏 🌙 ☁️ 🔥 🍌 🍎 🍓 🌽 🍕 🎂 ❤️ 😀 🤖 🎩 👓 🔧 🎅 👍 ☂️ ⌛ ⏰ 🎁 💡 📕 ✏️ 📎 ✂️ 🔒 🔑 🔨 ☎️ 🏁 🚂 🚲 ✈️ 🚀 🏆 ⚽ 🎸 🎺 🔔 ⚓ 🎧 📁 📌'.split(' ');

/** Seven emoji for a fingerprint, "" for none: successive hex pairs mod 64. */
function emojiFor(fingerprint: string): string {
    const hex = fingerprint.replace(/[^0-9a-f]/gi, '');
    if (!hex) return '';
    const out: string[] = [];
    for (let i = 0; i < 7; i++) out.push(SAS_EMOJI[parseInt(hex.slice(i * 2, i * 2 + 2) || '0', 16) % 64]!);
    return out.join(' ');
}

function entryFor(ctx: MockContext, jid: string, s: Session): ChatEntry {
    let chat = ctx.chats.find((c) => c.jid === jid);
    if (!chat) {
        const contact = ctx.chats.find((c) => c.jid === bare(jid));
        chat = {
            jid,
            name: contact?.name ?? bare(jid).split('@')[0] ?? jid,
            source: 'free',
            kind: 'secret',
            groupchat: false,
            autojoin: false,
            last_activity: Date.now() * 1000,
            unread: 0,
            unread_mentions: 0,
            approved: true,
            groups: [],
            pinned: 0,
            callable: false,
        };
        ctx.chats.push(chat);
    }
    chat.kind = 'secret';
    chat.otr_state = s.state;
    chat.otr_trust = s.trust;
    return chat;
}

function publish(ctx: MockContext, jid: string, s: Session): void {
    const chat = entryFor(ctx, jid, s);
    ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
    ctx.emit('otr', 'State', { acc: ctx.acc, jid, state: s.state, fingerprint: s.fingerprint, emoji: emojiFor(s.fingerprint), trust: s.trust });
}

function session(ctx: MockContext, jid: string, must = true): Session {
    const s = sessions(ctx).get(jid);
    if (!s && must) throw new Error(`no secret chat with ${jid}`);
    return s ?? { state: 'plaintext', fingerprint: '', trust: 'untrusted', ssid: '', smp: null };
}

function fullJid(ctx: MockContext): string {
    if (!ctx.jid.includes('/')) throw new Error(`otr: ${ctx.jid || '(none)'} is not a full JID`);
    return ctx.jid;
}

mockHandler('otr.resources', (_args, ctx) => (RESOURCES[bare(ctx.jid)] ?? []) as unknown as JsonValue);

mockHandler('otr.fingerprint', () => OWN_FINGERPRINT);

mockHandler('otr.start', (_args, ctx) => {
    const jid = fullJid(ctx);
    const target = ctx.chats.find((c) => c.jid === bare(jid));
    if (target?.groupchat) throw new Error('no secret chats in rooms');
    const s: Session = { state: 'awaiting', fingerprint: '', trust: 'untrusted', ssid: '', smp: null };
    sessions(ctx).set(jid, s);
    publish(ctx, jid, s);
    // The AKE: the peer answers the query a moment later.
    ctx.later(() => {
        if (sessions(ctx).get(jid) !== s || s.state !== 'awaiting') return;
        s.state = 'encrypted';
        s.fingerprint = fingerprintFor(jid);
        s.ssid = 'c0ffee42';
        publish(ctx, jid, s);
    }, 900);
    return null;
});

mockHandler('otr.state', (_args, ctx) => {
    const s = session(ctx, fullJid(ctx), false);
    return { state: s.state, fingerprint: s.fingerprint, emoji: emojiFor(s.fingerprint), trust: s.trust, ssid: s.ssid };
});

mockHandler('otr.end', (_args, ctx) => {
    const jid = fullJid(ctx);
    const s = session(ctx, jid);
    if (s.state === 'finished') return null;
    s.state = 'finished';
    s.smp = null;
    publish(ctx, jid, s);
    ctx.emit('otr', 'Ended', { acc: ctx.acc, jid, by: 'us' });
    return null;
});

mockHandler('otr.forget', (_args, ctx) => {
    const jid = fullJid(ctx);
    sessions(ctx).delete(jid);
    const i = ctx.chats.findIndex((c) => c.jid === jid);
    if (i >= 0) ctx.chats.splice(i, 1);
    delete ctx.history[jid];
    ctx.emit('chatlist', 'Remove', { acc: ctx.acc, jid });
    return null;
});

mockHandler('otr.verify', (args, ctx) => {
    const jid = fullJid(ctx);
    const s = session(ctx, jid);
    if (!s.fingerprint) throw new Error('no fingerprint to verify yet');
    s.trust = args.value === 1 || args.value === '1' || args.value === true ? 'verified' : 'untrusted';
    publish(ctx, jid, s);
    return null;
});

/** The peer's answer to our SMP: the secret is "duck". */
function settle(ctx: MockContext, jid: string, s: Session, secret: string): void {
    ctx.later(() => {
        if (sessions(ctx).get(jid) !== s || !s.smp) return;
        s.smp = null;
        const result = secret === 'duck' ? 'succeeded' : 'failed';
        if (result === 'succeeded') s.trust = 'verified';
        ctx.emit('otr', 'SmpResult', { acc: ctx.acc, jid, result });
        if (result === 'succeeded') publish(ctx, jid, s);
    }, 1200);
}

mockHandler('otr.smpStart', (args, ctx) => {
    const jid = fullJid(ctx);
    const s = session(ctx, jid);
    if (s.state !== 'encrypted') throw new Error('the secret chat is not encrypted');
    if (s.smp) throw new Error('a verification is already under way');
    const secret = String(args.secret ?? '');
    if (!secret) throw new Error('a secret is needed');
    s.smp = { question: String(args.question ?? ''), initiator: true };
    settle(ctx, jid, s, secret);
    return null;
});

mockHandler('otr.smpAnswer', (args, ctx) => {
    const jid = fullJid(ctx);
    const s = session(ctx, jid);
    if (!s.smp || s.smp.initiator) throw new Error('nobody asked');
    settle(ctx, jid, s, String(args.secret ?? ''));
    return null;
});

mockHandler('otr.smpAbort', (_args, ctx) => {
    const jid = fullJid(ctx);
    const s = session(ctx, jid);
    if (!s.smp) return null;
    s.smp = null;
    ctx.emit('otr', 'SmpResult', { acc: ctx.acc, jid, result: 'aborted' });
    return null;
});

/**
 * The peer's side, for the dev server: `otr.mockPeerAsks` makes the peer
 * start an SMP with a question, `otr.mockPeerEnds` makes them end the chat.
 * Neither exists in the real module; both are for `make dev` and tests.
 */
mockHandler('otr.mockPeerAsks', (args, ctx) => {
    const jid = fullJid(ctx);
    const s = session(ctx, jid);
    if (s.state !== 'encrypted') throw new Error('the secret chat is not encrypted');
    s.smp = { question: String(args.question ?? ''), initiator: false };
    ctx.emit('otr', 'SmpRequest', { acc: ctx.acc, jid, question: s.smp.question });
    return null;
});

mockHandler('otr.mockPeerEnds', (_args, ctx) => {
    const jid = fullJid(ctx);
    const s = session(ctx, jid);
    s.state = 'finished';
    s.smp = null;
    publish(ctx, jid, s);
    ctx.emit('otr', 'Ended', { acc: ctx.acc, jid, by: 'peer' });
    return null;
});
