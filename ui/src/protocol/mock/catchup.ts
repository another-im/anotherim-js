import type { Args, JsonValue } from '../frames.js';
import type { ChatEntry, Message } from '../model.js';
import { ACCOUNT, nowUs } from './fixtures.js';
import { mockHandler, type MockContext } from './handlers.js';

/**
 * An account catch-up's frames at a real one's pace, for timing the page
 * under it (tools/bench-catchup-webkit.py):
 *
 *     anotherim.backend.notify('mock', 'catchupBurst', { pages: 10, gap: 1450, chats: 40, console: 1 })
 *
 * What libtacky sends for a page of 250 archived results (counted
 * with tests/client/bench_catchup_page.tcl over the host's emit): no `<New>`
 * -- a catch-up page is stored, not told -- but per chat the page touched a
 * `<Tail>` and a `chatlist <Item>`, and the corrections (`<Edited>`),
 * reactions and receipts (`<Status>`) it carried, about 80 frames; then a
 * `<CatchupDone>` per chat and the account's. `mode: 'live'` sends every
 * message as a `<New>` with its `<Tail>` and `<Item>` instead, as a flush
 * of the offline store or a resumed stream's backlog does. `console: 1`
 * adds the stream itself as `account <XmlConsole>`, 250 elements of the
 * archive's sizes (3.5 KB on average, our own OMEMO copies 8 KB) a page,
 * as with the XML console open. `spread: 1` hands each stanza's frames
 * over in a task of its own, as the desktop shell does, rather than a
 * page's in one. `window.__burst` says how far it got.
 */

const NOISE = 'MwohCiAgIHN6b3htUkpkb3h2TXVsYm9rZW04b0dxYjN5QXZxdzRJd2QrWENyZ1dIUTB5dmp0cEJYNlk1dGdCMzdaQTBBRnVqa25oOVgrY0k0dTlKZXZQWk9qZVdlZ3B2aDBETWZ6NWNBdk4v';

/** An archived result as the console shows it: an OMEMO message to us, `keys` key elements in it. */
function archived(acc: string, id: number, from: string, keys: number): string {
    const key = (rid: number) => `<key rid='${rid}' kex='true'>${NOISE}${NOISE}${NOISE}</key>`;
    return (
        `<message xmlns='jabber:client' from='${acc}' to='${acc}/another.im (Js).v64df9eGbG'><result xmlns='urn:xmpp:mam:2' id='${1793338648743207 + id}' queryid='mam-cf5a634b043297ff-91'>` +
        `<forwarded xmlns='urn:xmpp:forward:0'><message xmlns='jabber:client' from='${from}' to='${acc}' type='chat' id='${id}'>` +
        `<encrypted xmlns='urn:xmpp:omemo:2'><header sid='537865017'><keys jid='${acc}'>${Array.from({ length: keys }, (_, i) => key(783403283 + i)).join('')}</keys></header><payload>${NOISE}</payload></encrypted>` +
        `<encryption xmlns='urn:xmpp:eme:0' name='OMEMO' namespace='urn:xmpp:omemo:2'/><store xmlns='urn:xmpp:hints'/><request xmlns='urn:xmpp:receipts'/><markable xmlns='urn:xmpp:chat-markers:0'/>` +
        `<body>I sent you an OMEMO encrypted message but your client doesn't support OMEMO.</body></message>` +
        `<delay xmlns='urn:xmpp:delay' from='another.im' stamp='2026-10-30T04:36:33.527958Z'/></forwarded></result></message>`
    );
}

function text(ts: number, body: string, outgoing: boolean): Message {
    return {
        timestamp: ts,
        is_outgoing: outgoing,
        nick: outgoing ? '' : 'Peer',
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        encryption: 'omemo',
        omemo_profiles: ['v2'],
        content: { type: 'text', body },
    };
}

/** The fixture's chats and as many roster chats more as `n` asks; every JID, in order. */
function padChats(ctx: MockContext, n: number, told: (item: Record<string, JsonValue>) => void): string[] {
    const jids: string[] = ctx.chats.map((c) => c.jid);
    for (let i = 0; jids.length < n; i++) {
        const jid = `peer${String(i).padStart(2, '0')}@another.im`;
        if (jids.includes(jid)) continue;
        const entry: ChatEntry = {
            jid,
            name: `Peer ${i}`,
            source: 'roster',
            subscription: 'both',
            groupchat: false,
            autojoin: false,
            last_activity: nowUs() - (i + 60) * 3_600_000_000,
            unread: 0,
            unread_mentions: 0,
            approved: true,
            groups: [],
            pinned: 0,
            callable: false,
        };
        ctx.chats.push(entry);
        jids.push(jid);
        told(entry as unknown as Record<string, JsonValue>);
    }
    return jids;
}

/*
 * Not a tacky call: the steady-state bench's world (tools/bench-catchup-webkit.py) --
 * a chat list of `chats` rows, and `messages` rows of history in `jid`, older
 * than what the fixtures hold, so an open chat has a long feed to sit on.
 *
 *     anotherim.backend.notify('mock', 'steadyWorld', { chats: 40, jid: 'pavel@another.im', messages: 200 })
 */
mockHandler('mock.steadyWorld', (args: Args, ctx: MockContext) => {
    const acc = ACCOUNT;
    padChats(ctx, Number(args.chats ?? 40), (item) => ctx.emit('chatlist', 'Item', { acc, jid: String(item.jid), item }));
    const jid = String(args.jid ?? '');
    const n = Number(args.messages ?? 0);
    if (jid && n > 0) {
        const list = (ctx.history[jid] ??= []);
        const first = list[0]?.timestamp ?? nowUs();
        const older: Message[] = [];
        for (let i = 0; i < n; i++) {
            older.push(text(first - (n - i) * 90_000_000, `line ${i} of the long feed ${'y'.repeat(10 + ((i * 37) % 120))}`, i % 3 === 0));
        }
        list.unshift(...older);
    }
    return null;
});

/*
 * Not a tacky call: one stanza on the XML console's stream (`account
 * <XmlConsole>`), for the steady-state bench's console scenarios.
 *
 *     anotherim.backend.notify('mock', 'xmlConsole', { xml: "<presence from='pavel@another.im/phone'/>" })
 */
mockHandler('mock.xmlConsole', (args: Args, ctx: MockContext) => {
    const xml = String(args.xml ?? `<presence xmlns='jabber:client' from='pavel@another.im/phone' to='${ACCOUNT}'><show>away</show></presence>`);
    ctx.emit('account', 'XmlConsole', { acc: ACCOUNT, dir: String(args.dir ?? 'in'), xml, bytes: xml.length, ts: Date.now() });
    return null;
});

/*
 * Not a tacky call: any event as tacky would send it, for the steady-state
 * bench's states that have no scripted cause in the mock (a reconnect's
 * wait, a walk that has not ended).
 *
 *     anotherim.backend.notify('mock', 'emit', { module: 'conn', name: 'State', args: { acc: 'ann@another.im', state: 'waiting', retry_in: 60000 } })
 */
mockHandler('mock.emit', (args: Args, ctx: MockContext) => {
    ctx.emit(String(args.module ?? ''), String(args.name ?? ''), (args.args ?? {}) as Record<string, JsonValue>);
    return null;
});

mockHandler('mock.catchupBurst', (args: Args, ctx: MockContext) => {
    const acc = ACCOUNT;
    const pages = Number(args.pages ?? 10);
    const per = Number(args.per ?? 250);
    const gap = Number(args.gap ?? 1450);
    const nChats = Number(args.chats ?? 40);
    const live = args.mode === 'live';
    const consoleOn = Number(args.console ?? 0) === 1;
    const open = String(args.open ?? '');
    const progress = { page: 0, pages, frames: 0, done: false, started: performance.now(), ended: 0, marks: [] as number[], cost: {} as Record<string, number> };
    (globalThis as { __burst?: unknown }).__burst = progress;
    const emit = (module: string, name: string, a: Record<string, JsonValue>) => {
        progress.frames++;
        // The page's handlers run inside the emit: their synchronous share, by event.
        const t0 = performance.now();
        ctx.emit(module, name, a);
        const k = `${module} ${name}`;
        progress.cost[k] = (progress.cost[k] ?? 0) + performance.now() - t0;
    };

    // `spread: 1`: each stanza's frames in a task of their own, spread over
    // most of the gap, as the desktop shell hands a walk's frames to the
    // page (src-tauri/src/frame_batch.rs gathers 4 ms), where without it a
    // whole page is one task and every batch in the page catches all of it.
    const spread = Number(args.spread ?? 0) === 1;
    let group: Array<() => void> | null = null;
    const groups: Array<Array<() => void>> = [];
    const send = (module: string, name: string, a: Record<string, JsonValue>) => {
        if (!spread) return emit(module, name, a);
        // As it is now: the rows it names move on before it goes.
        const copy = structuredClone(a);
        (group ??= []).push(() => emit(module, name, copy));
    };
    const cut = () => {
        if (group) groups.push(group);
        group = null;
    };
    const deliver = (then: () => void) => {
        cut();
        const gs = groups.splice(0);
        if (!gs.length) return then();
        const step = (gap * 0.8) / gs.length;
        gs.forEach((g, i) =>
            setTimeout(() => {
                for (const f of g) f();
                if (i === gs.length - 1) then();
            }, i * step),
        );
    };

    // The list the walk lands in: the fixture's chats and as many more as asked.
    const jids = padChats(ctx, nChats, (item) => emit('chatlist', 'Item', { acc, jid: String(item.jid), item }));
    const counts = new Map<string, number>();
    let ts = nowUs() - pages * per * 2_000_000;
    let seq = 0;

    const page = () => {
        progress.marks.push(performance.now());
        // A page's messages spread over a dozen chats, the open one among them.
        const touched = new Set<string>();
        const rows: Array<[string, Message]> = [];
        for (let i = 0; i < per; i++) {
            const jid = i % 7 === 0 && open ? open : jids[(seq * 13 + i * 7) % Math.min(jids.length, 12 + (seq % 5))]!;
            ts += 2_000_000;
            seq++;
            const outgoing = i % 3 === 0;
            const m = text(ts, `archived line ${seq} ${'x'.repeat(20 + (seq % 60))}`, outgoing);
            rows.push([jid, m]);
            touched.add(jid);
            (ctx.history[jid] ??= []).push(m);
            counts.set(jid, (counts.get(jid) ?? 0) + 1);
            if (consoleOn) {
                const xml = archived(acc, seq, outgoing ? `${acc}/another.im (Js).loUd2vjlA4` : `${jid}/phone`, outgoing ? 10 : 2);
                send('account', 'XmlConsole', { acc, dir: 'in', xml, bytes: xml.length, ts: Date.now() });
            }
            if (live) {
                send('message', 'New', { acc, jid, message: m as unknown as JsonValue });
                send('message', 'Tail', { acc, jid, timestamp: m.timestamp, thread: '' });
                const c = ctx.chats.find((x) => x.jid === jid);
                if (c) {
                    c.last_message = m;
                    c.last_activity = m.timestamp;
                    if (!outgoing && jid !== open) c.unread = (c.unread ?? 0) + 1;
                    send('chatlist', 'Item', { acc, jid, item: c as unknown as JsonValue });
                }
            }
            cut();
        }
        if (!live) {
            // What a page tells: corrections, reactions and receipts for rows
            // stored before it (the open chat's among them), then per chat
            // touched its tail and its row.
            for (let i = 0; i < per / 10; i++) {
                const [jid, m] = rows[i * 10]!;
                send('message', 'Edited', { acc, jid, message: { ...m, edited: true, edited_ts: m.timestamp + 1 } as unknown as JsonValue });
                send('message', 'Status', { acc, jid, timestamp: m.timestamp, remote_status: 'received' });
                cut();
            }
            for (let i = 0; i < per / 20; i++) {
                const [jid, m] = rows[i * 20 + 5]!;
                send('message', 'Reactions', { acc, jid, timestamp: m.timestamp, reactions: { '👍': ['peer'] } });
                cut();
            }
            for (const jid of touched) {
                const newest = rows.filter(([j]) => j === jid).at(-1)![1];
                send('message', 'Tail', { acc, jid, timestamp: newest.timestamp, thread: '' });
                const c = ctx.chats.find((x) => x.jid === jid);
                if (c) {
                    c.last_message = newest;
                    c.last_activity = newest.timestamp;
                    send('chatlist', 'Item', { acc, jid, item: c as unknown as JsonValue });
                }
                cut();
            }
        }
        deliver(() => {
            progress.page++;
            if (progress.page < pages) {
                setTimeout(page, spread ? gap * 0.2 : gap);
                return;
            }
            finish();
        });
    };

    const finish = () => {
        if (!live) {
            for (const [jid, n] of counts) {
                const c = ctx.chats.find((x) => x.jid === jid);
                if (c && jid !== open) {
                    c.unread = (c.unread ?? 0) + Math.ceil(n / 2);
                    emit('chatlist', 'Item', { acc, jid, item: c as unknown as JsonValue });
                }
                emit('message', 'CatchupDone', { acc, jid, count: n });
            }
        }
        emit('message', 'CatchupDone', { acc, jid: '', count: seq });
        progress.done = true;
        progress.ended = performance.now();
    };

    emit('message', 'CatchupStarted', { acc, jid: '' });
    setTimeout(page, 0);
});

/*
 * Not a tacky call: a failure the backend reports with nothing to answer
 * (`error <Background>`, client.tcl's background error), in `message`'s
 * words, for the notice over the top of the page.
 *
 *     anotherim.backend.notify('mock', 'backendNotice', { message: 'stream management: resumption failed' })
 */
mockHandler('mock.backendNotice', (args: Args, ctx: MockContext) => {
    ctx.emit('error', 'Background', { message: String(args.message ?? 'stream management: resumption failed'), errorinfo: '' });
    return null;
});
