import type { JsonValue } from '../frames.js';
import type { Message } from '../model.js';
import { mockHandler, type MockContext } from './handlers.js';
import { mockId } from './ids.js';

/*
 * libtacky's `history` as the account page sees it: one other device of
 * the account, "Laptop", verified and online, whose history was pulled
 * already, so the page says "Up to date". `history pull` walks three chats
 * (<Progress>, then <Pulled>).
 */

const LAPTOP = 4242;
const FP = '3f1c9a07'.repeat(8);

interface World {
    pulling: boolean;
}

function world(ctx: MockContext): World {
    let w = ctx.state.get('history-sync') as World | undefined;
    if (!w) ctx.state.set('history-sync', (w = { pulling: false }));
    return w;
}

function mode(ctx: MockContext): string {
    const v = ctx.settings.get(`${ctx.acc}\u001fhistory_sync`) ?? ctx.settings.get('history_sync') ?? '';
    // Since libtacky 1.3.11 there is no 'ask': a verified device is answered.
    return v === '0' ? 'off' : 'auto';
}

mockHandler('history.status', (_args, ctx) => ({
    mode: mode(ctx),
    unreadable: 0,
    verified: 1,
    online: 1,
    pulling: world(ctx).pulling,
    waiting: [],
}));

mockHandler('history.devices', (_args, ctx): JsonValue => {
    const w = world(ctx);
    return [
        {
            device: LAPTOP,
            label: 'Laptop',
            fingerprint: FP,
            jid: `${ctx.acc}/laptop`,
            waiting: false,
            pull: w.pulling ? 'chats' : 'done',
            kept: 240,
        },
    ];
});

// Nothing is missing in the mock's world.
mockHandler('history.ask', () => 0);

mockHandler('history.pull', (_args, ctx) => {
    const w = world(ctx);
    w.pulling = true;
    const total = 3;
    for (let done = 0; done <= total; done++) {
        ctx.later(() => ctx.emit('history', 'Progress', { acc: ctx.acc, device: LAPTOP, done, total, kept: done * 80 }), 300 + done * 400);
    }
    ctx.later(() => {
        w.pulling = false;
        ctx.emit('history', 'Pulled', { acc: ctx.acc, device: LAPTOP, kept: 240 });
    }, 300 + (total + 1) * 400);
    return '';
});

/*
 * `mock.historyFill -jid`: what libtacky's history/0 does once the user's
 * other device, verified, hands over what this one could not read
 * (history.tcl `Keep`): each placeholder of the chat gives way to its
 * message under a new id, at the holder's stamp (a microsecond earlier
 * here, as it may be), a day's run to the messages it counted; no row
 * event says so. The chat is told as a catch-up tells it (its
 * `<CatchupDone>` with the count kept), its list row comes again with its
 * newest message as the preview (a kept message is read), then
 * `history <Received>`.
 */
mockHandler('mock.historyFill', (_args, ctx) => {
    const jid = ctx.jid;
    const all = ctx.history[jid] ?? [];
    const out: Message[] = [];
    let count = 0;
    for (const m of all) {
        const u = m.unreadable ?? '';
        if (u !== 'run' && u !== 'crypto' && u !== 'not_for_us') {
            out.push(m);
            continue;
        }
        const n = u === 'run' ? Math.max(1, Number((m.content as { count?: number } | undefined)?.count ?? 1)) : 1;
        for (let k = n; k >= 1; k--) {
            const ts = m.timestamp - k;
            count++;
            const { unreadable: _u, ...rest } = m;
            out.push({ ...rest, id: mockId(ts), timestamp: ts, transferred_from: LAPTOP, content: { type: 'text', body: `Handed over ${count}` } } as Message);
        }
    }
    if (!count) return 0;
    out.sort((a, b) => a.timestamp - b.timestamp);
    ctx.history[jid] = out;
    ctx.emit('message', 'CatchupDone', { acc: ctx.acc, jid, count });
    const chat = ctx.chats.find((c) => c.jid === jid);
    const last = [...out].reverse().find((m) => !m.unreadable);
    if (chat && last) {
        chat.last_message = last;
        chat.last_activity = Math.max(chat.last_activity ?? 0, last.timestamp);
        ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
    }
    ctx.emit('history', 'Received', { acc: ctx.acc, chats: [jid], count, device: LAPTOP, jid: ctx.acc });
    return count;
});
