import type { JsonValue } from '../frames.js';
import { findMockHandler, mockHandler, type MockContext } from './handlers.js';
import { joinStatus, splitStatus } from '../../state/one-status.js';

/**
 * XEP-0107 User Mood over PEP, as tacky's mood module keeps it, and our
 * own presence following it as presencemod.tcl has it: the presence
 * sheet's status text is published as our mood (`mood set`, state/
 * own-presence.ts), echoed once as `mood <Changed>`, and our presence's
 * status is the mood's text while it follows the mood (`presence set`
 * without an explicit status), said in `presence <Own>`. The mock's
 * contacts publish no mood, so a contact's header line reads their
 * device's status (people.ts).
 */

interface MoodRow {
    mood: string;
    text: string;
    received: number;
}

interface OwnPresence {
    show: string;
    status: string;
    follow_mood: boolean;
}

function moods(ctx: MockContext): Map<string, MoodRow> {
    let m = ctx.state.get('moods') as Map<string, MoodRow> | undefined;
    if (!m) {
        m = new Map();
        ctx.state.set('moods', m);
    }
    return m;
}

function own(ctx: MockContext): OwnPresence {
    let p = ctx.state.get('own-presence') as OwnPresence | undefined;
    if (!p) {
        p = { show: 'available', status: '', follow_mood: true };
        ctx.state.set('own-presence', p);
    }
    return p;
}

/** The <status/> our mood puts in our presence: its text, else its value in words, '' for none or `undefined`. */
function moodStatus(ctx: MockContext): string {
    const m = moods(ctx).get(ctx.acc);
    if (!m) return '';
    if (m.text) return m.text;
    return m.mood === 'undefined' ? '' : m.mood.replace(/_/g, ' ');
}

function sayOwn(ctx: MockContext): void {
    const p = own(ctx);
    ctx.emit('presence', 'Own', {
        acc: ctx.acc,
        show: p.show,
        status: p.follow_mood ? moodStatus(ctx) : p.status,
        priority: 0,
        idle_since: 0,
        follow_mood: p.follow_mood,
        explicit_status: p.status,
    });
}

/** Keep our mood ('' for none), and say so once when it changed; our presence follows. */
function remember(ctx: MockContext, mood: string, text: string): void {
    const all = moods(ctx);
    const before = all.get(ctx.acc);
    if ((before?.mood ?? '') === mood && (before?.text ?? '') === text) return;
    const received = Date.now() * 1000;
    if (mood) all.set(ctx.acc, { mood, text, received });
    else all.delete(ctx.acc);
    ctx.emit('mood', 'Changed', { acc: ctx.acc, jid: ctx.acc, mood, text, received: mood ? received : 0 });
    if (own(ctx).follow_mood) sayOwn(ctx);
    const one = oneStatus(ctx, ctx.acc);
    ctx.emit('status', 'Changed', { acc: ctx.acc, ...one });
}

function entry(jid: string, m: MoodRow | undefined): Record<string, JsonValue> {
    return m ? { jid, mood: m.mood, text: m.text, received: m.received } : { jid, mood: '', text: '', received: 0 };
}

mockHandler('mood.get', (args, ctx) => {
    const jid = String(args.jid ?? '').toLowerCase();
    return entry(jid, moods(ctx).get(jid));
});

mockHandler('mood.list', (_args, ctx): JsonValue => {
    return [...moods(ctx)].sort(([a], [b]) => a.localeCompare(b)).map(([jid, m]) => entry(jid, m));
});

mockHandler('mood.set', (args, ctx) => {
    const mood = String(args.mood ?? '').trim();
    const text = String(args.text ?? '').trim();
    if (!mood && !text) throw new Error('mood set: give -mood, -text or both (`mood clear` takes a mood back)');
    remember(ctx, mood || 'undefined', text);
    return '';
});

mockHandler('mood.clear', (_args, ctx) => {
    remember(ctx, '', '');
    return '';
});

mockHandler('presence.own', (_args, ctx) => {
    const p = own(ctx);
    return {
        show: p.show,
        status: p.follow_mood ? moodStatus(ctx) : p.status,
        priority: 0,
        idle_since: 0,
        follow_mood: p.follow_mood,
        explicit_status: p.status,
    };
});

// presencemod.tcl: a -status given stops the following unless -follow_mood
// comes with it; -follow_mood alone switches it; neither leaves it.
mockHandler('presence.set', (args, ctx) => {
    const p = own(ctx);
    p.show = String(args.show ?? 'available') || 'available';
    if (args.status !== undefined) p.status = String(args.status ?? '');
    if (args.follow_mood !== undefined) p.follow_mood = Boolean(args.follow_mood);
    else if (args.status !== undefined) p.follow_mood = false;
    sayOwn(ctx);
    return '';
});

/**
 * libtacky's status module (status.tcl, 1.1.7): the one status of a JID,
 * their mood's text (else its value in words), else -- a contact -- the
 * presence <status/> of the first of their online devices that has one by
 * last use, else -- us -- our explicit status; the leading emoji apart.
 */
function oneStatus(ctx: MockContext, jid: string): Record<string, JsonValue> {
    const m = moods(ctx).get(jid);
    let line = m ? m.text || (m.mood === 'undefined' ? '' : m.mood.replace(/_/g, ' ')) : '';
    let source = line ? 'pep' : '';
    if (!line && jid === ctx.acc) {
        const p = own(ctx);
        line = p.follow_mood ? '' : p.status;
    } else if (!line) {
        const res = findMockHandler('presence.resources')?.({ acc: ctx.acc, jid }, ctx) as Record<string, Record<string, JsonValue>> | undefined;
        const rows = Object.entries(res ?? {}).map(([r, v]) => ({ r, idle: Number(v.idle_since ?? 0), status: String(v.status ?? '') }));
        rows.sort((a, b) => Number(a.idle > 0) - Number(b.idle > 0) || b.idle - a.idle || a.r.localeCompare(b.r));
        line = rows.find((x) => x.status)?.status ?? '';
    }
    if (line && !source) source = 'presence';
    const { emoji, text } = splitStatus(line);
    return { jid, emoji, text, source, expires: 0 };
}

mockHandler('status.get', (args, ctx) => oneStatus(ctx, String(args.jid ?? '').toLowerCase()));

mockHandler('status.set', (args, ctx) => {
    const line = joinStatus(String(args.emoji ?? ''), String(args.text ?? ''));
    if (!line) throw new Error('status set: give -emoji, -text or both (`status clear` takes a status back)');
    own(ctx).follow_mood = true;
    remember(ctx, 'undefined', line);
    return '';
});

mockHandler('status.clear', (_args, ctx) => {
    own(ctx).follow_mood = true;
    remember(ctx, '', '');
    return '';
});
