import type { JsonValue } from '../frames.js';
import type { Message } from '../model.js';
import { messageBody } from '../model.js';
import { ACCOUNT, ROSTER, attachment, nowUs } from './fixtures.js';
import { MOCK_LINK_PREVIEWS, TRAIL_URL } from './link-previews.js';
import { findMockHandler, mockHandler, type MockContext } from './handlers.js';
import { isAesgcmUrl } from '../media.js';
import { rowId } from './ids.js';
import { mockAnonymous } from './guests.js';
import { mockThreadTitle, mockThreadUnread } from './room-threads.js';
import { mockRoster } from './contacts.js';

/*
 * The chat page's methods, answered the way tacky answers them far enough to
 * drive the views: paging both ways by cursor, jumps with an anchor, a stored
 * stanza per row (the search is mock/contacts.ts's), and the writes that come back as events (`Edited`, `Reactions`, `Status`,
 * a forward's `<New>` in the other chat).
 */

function rows(ctx: MockContext, jid = ctx.jid): Message[] {
    return [...(ctx.history[jid] ?? [])].sort((a, b) => a.timestamp - b.timestamp);
}

function row(ctx: MockContext, ts: unknown): Message | undefined {
    return (ctx.history[ctx.jid] ?? []).find((m) => m.timestamp === Number(ts));
}

/** `messagestore get around`: half a page either side of the first row at or after `date`. */
function around(all: Message[], date: number, limit: number) {
    let at = all.findIndex((m) => m.timestamp >= date);
    if (at < 0) at = all.length - 1;
    const anchor = all[at]?.timestamp ?? 0;
    const from = Math.max(0, at - Math.floor(limit / 2));
    const messages = all.slice(from, from + limit);
    return {
        messages,
        anchor,
        bounded_before: from === 0,
        bounded_after: from + limit >= all.length,
    } as unknown as JsonValue;
}

/**
 * The rows of a XEP-0201 scope, as the store pages it: absent every row, ""
 * the timeline (a thread with no root here included), an id one thread;
 * `general` the rows in no thread at all (a threads view's General).
 */
function scoped(args: Record<string, unknown>, ctx: MockContext): Message[] {
    const every = rows(ctx);
    if (args.general === true || args.general === 1 || args.general === '1') return every.filter((m) => !m.thread);
    const rooted = (t: string) => every.some((m) => m.own_id === t || m.origin_id === t || m.server_id === t);
    const scope = String(args.thread ?? '');
    return args.thread === undefined ? every : every.filter((m) => (m.thread ?? '') === scope || (scope === '' && !rooted(m.thread ?? '')));
}

mockHandler('message.history', (args, ctx) => {
    const all = scoped(args, ctx);
    const limit = Number(args.limit ?? 50);
    // A MUX room refuses a guest its archive (`auth` <forbidden/>): libtacky
    // answers with the store's rows, and with the refusal when it has none.
    if (mockAnonymous(ctx.state).has(ctx.acc) && /\?join$/.test(ctx.jid) && !all.length) {
        throw new Error('You do not have access to that archive');
    }
    const holed = holesOf(ctx);
    if (holed) return holedPage(ctx, holed, all, args, limit);
    if (args.before !== undefined) {
        const older = all.filter((m) => m.timestamp < Number(args.before));
        return older.slice(-limit) as unknown as JsonValue;
    }
    if (args.after !== undefined) {
        return all.filter((m) => m.timestamp > Number(args.after)).slice(0, limit) as unknown as JsonValue;
    }
    return all.slice(-limit) as unknown as JsonValue;
});

mockHandler('message.goto', (args, ctx) => {
    const all = scoped(args, ctx);
    const date = Number(args.date ?? 0);
    const limit = Number(args.limit ?? 50);
    const holed = holesOf(ctx);
    // The store's rows around the stamp, bounded by its holes either side (`messagestore get around`).
    if (holed && String(args.source ?? 'local') === 'local') return aroundBounded(all, holed.at, date, limit);
    return around(all, date, limit);
});

/**
 * Holes in a chat's stored history, as libtacky's store keeps them
 * (messagestore `hole`): stamps no row sits at, where what the archive
 * holds is unknown -- a reconnect's above the chat's newest row, a capped
 * catch-up's below the newest page it peeked. A page ends at one (`get
 * latest`, `get before`), and a page back across one with fewer rows than
 * asked asks the archive, which answers `archiveMs` later and sweeps the
 * holes its page covers. Set by `mock bigRoom` (`hole`).
 */
export interface MockHoles {
    at: number[];
    archiveMs: number;
}

export function mockSetHoles(ctx: MockContext, jid: string, holes: MockHoles | null): void {
    let all = ctx.state.get('holes') as Map<string, MockHoles> | undefined;
    if (!all) ctx.state.set('holes', (all = new Map()));
    if (holes && holes.at.length) all.set(jid, holes);
    else all.delete(jid);
}

function holesOf(ctx: MockContext): MockHoles | undefined {
    const h = (ctx.state.get('holes') as Map<string, MockHoles> | undefined)?.get(ctx.jid);
    return h && h.at.length ? h : undefined;
}

function holedPage(ctx: MockContext, holed: MockHoles, all: Message[], args: Record<string, unknown>, limit: number): JsonValue | Promise<JsonValue> {
    const json = (rows: Message[]) => rows as unknown as JsonValue;
    const archive = (rows: () => Message[]) =>
        new Promise<JsonValue>((resolve) => ctx.later(() => resolve(json(rows())), holed.archiveMs));
    if (args.before !== undefined) {
        const cursor = Number(args.before);
        const below = holed.at.filter((h) => h < cursor);
        const hole = below.length ? Math.max(...below) : undefined;
        if (hole === undefined) return json(all.filter((m) => m.timestamp < cursor).slice(-limit));
        const local = all.filter((m) => m.timestamp > hole && m.timestamp < cursor).slice(-limit);
        if (local.length >= limit) return json(local);
        return archive(() => {
            const page = all.filter((m) => m.timestamp < cursor).slice(-limit);
            const floor = page.length < limit ? -Infinity : page[0]!.timestamp;
            holed.at = holed.at.filter((h) => !(h > floor && h < cursor));
            return page;
        });
    }
    if (args.after !== undefined) {
        const cursor = Number(args.after);
        const above = holed.at.filter((h) => h > cursor);
        const hole = above.length ? Math.min(...above) : undefined;
        if (hole === undefined) return json(all.filter((m) => m.timestamp > cursor).slice(0, limit));
        const local = all.filter((m) => m.timestamp > cursor && m.timestamp < hole).slice(0, limit);
        if (local.length >= limit) return json(local);
        return archive(() => {
            const page = all.filter((m) => m.timestamp > cursor).slice(0, limit);
            const ceiling = page.length < limit ? Infinity : page[page.length - 1]!.timestamp;
            holed.at = holed.at.filter((h) => !(h > cursor && h < ceiling));
            return page;
        });
    }
    const newest = all.at(-1)?.timestamp ?? 0;
    const under = holed.at.filter((h) => h < newest);
    const trunc = under.length ? Math.max(...under) : -Infinity;
    return json(all.filter((m) => m.timestamp > trunc).slice(-limit));
}

/** `around`, each side stopping at the nearest hole (messagestore PageBefore / PageAfter). */
function aroundBounded(all: Message[], holes: number[], date: number, limit: number) {
    let at = all.findIndex((m) => m.timestamp >= date);
    if (at < 0) at = all.length - 1;
    const target = all[at];
    if (!target) return { messages: [], anchor: '', bounded_before: false, bounded_after: false } as unknown as JsonValue;
    const half = Math.floor(limit / 2);
    const below = holes.filter((h) => h < target.timestamp);
    const above = holes.filter((h) => h > target.timestamp);
    const lo = below.length ? Math.max(...below) : -Infinity;
    const hi = above.length ? Math.min(...above) : Infinity;
    const before = all.slice(0, at).filter((m) => m.timestamp > lo).slice(-half);
    const after = all.slice(at + 1).filter((m) => m.timestamp < hi).slice(0, half);
    return {
        messages: [...before, target, ...after],
        anchor: target.timestamp,
        bounded_before: lo !== -Infinity && before.length < half,
        bounded_after: hi !== Infinity && after.length < half,
    } as unknown as JsonValue;
}

mockHandler('message.goto_reply', (args, ctx) => {
    const all = rows(ctx);
    const id = String(args.reply_id ?? '');
    const target = id ? all.find((m) => m.own_id === id || m.server_id === id || m.origin_id === id) : undefined;
    if (!target) return { messages: [], anchor: '' };
    return around(all, target.timestamp, Number(args.limit ?? 50));
});

/**
 * `message threads`: the chat's threads, newest activity first, roots
 * resolved by own_id, each with its title (mock/room-threads.ts's, else its
 * root's words, else its oldest row's), newest row, unread and recent
 * counts; `general` adds the row of the messages in no thread.
 */
mockHandler('message.threads', (args, ctx) => {
    const all = rows(ctx);
    const byThread = new Map<string, Message[]>();
    for (const m of all) if (m.thread) (byThread.get(m.thread) ?? byThread.set(m.thread, []).get(m.thread)!).push(m);
    const general = args.general === true || args.general === 1 || args.general === '1';
    // `light`: ids, counts and stamps alone, as libtacky answers it: no
    // `root` or `last`, `root_ts` 0, and `title` and `unread` left out (not
    // read, so not told: 0 and '' would say read and untitled).
    const light = args.light === true || args.light === 1 || args.light === '1';
    const loose = all.filter((m) => !m.thread);
    if (general && loose.length) byThread.set('', loose);
    const monthAgo = nowUs() - 30 * 86_400 * 1_000_000;
    return [...byThread.entries()]
        .map(([thread, ms]) => {
            const root = thread ? all.find((m) => m.own_id === thread || m.origin_id === thread || m.server_id === thread) : undefined;
            const firstText = (m: Message | undefined) => (m ? messageBody(m).split('\n')[0]!.slice(0, 80) : '');
            const title = thread ? mockThreadTitle(ctx, thread) || firstText(root) || firstText(ms[0]) : '';
            return {
                thread,
                parent: ms[0]?.thread_parent ?? '',
                count: ms.length,
                first_ts: ms[0]!.timestamp,
                last_ts: ms.at(-1)!.timestamp,
                root_ts: light ? 0 : (root?.timestamp ?? 0),
                ...(root && !light ? { root } : {}),
                ...(light ? {} : { title, last: ms.at(-1)!, unread: mockThreadUnread(ctx, thread, ms) }),
                recent: ms.filter((m) => m.timestamp >= monthAgo).length,
            };
        })
        .sort((a, b) => b.last_ts - a.last_ts) as unknown as JsonValue;
});

/** `message thread_id`: the id a reply would name (THREADS.md §2), and the row's own thread. */
mockHandler('message.thread_id', (args, ctx) => {
    const m = row(ctx, args.timestamp);
    if (!m) return { thread: '', parent: '' };
    return { thread: m.server_id || m.origin_id || m.own_id || `mock-${m.timestamp}`, parent: m.thread ?? '' };
});

/*
 * `chats show`, `hide`, `looking` and `view`: the chats on screen, kept as
 * libtacky keeps them (membership), and a view of a shown chat read as
 * `message mark_own_read` reads one. The mock has no inactive app, so a
 * shown chat is a looked-at one, and its scripted arrivals raise no alert.
 */
function shownSet(ctx: MockContext): Set<string> {
    let set = ctx.state.get('chats.shown') as Set<string> | undefined;
    if (!set) ctx.state.set('chats.shown', (set = new Set()));
    return set;
}

/** Whether the mock's chat is on screen (`chats show`), for its own alerts. */
export function mockLooking(state: Map<string, unknown>, acc: string, jid: string): boolean {
    return (state.get('chats.shown') as Set<string> | undefined)?.has(`${acc}\n${jid}`) ?? false;
}

mockHandler('chats.show', (_args, ctx) => {
    shownSet(ctx).add(`${ctx.acc}\n${ctx.jid}`);
    return '';
});
mockHandler('chats.hide', (_args, ctx) => {
    shownSet(ctx).delete(`${ctx.acc}\n${ctx.jid}`);
    return '';
});
mockHandler('chats.looking', (_args, ctx) => shownSet(ctx).has(`${ctx.acc}\n${ctx.jid}`));
mockHandler('chats.view', (_args, ctx) => {
    if (!shownSet(ctx).has(`${ctx.acc}\n${ctx.jid}`)) return '';
    const chat = ctx.chats.find((c) => c.jid === ctx.jid);
    // The rows unread again stay so: each is read by name (`mark_own_read`);
    // those a correction named us in (`mention`) stay among the mentions.
    const again = chat?.unread_again ?? 0;
    const againMentions = (ctx.history[ctx.jid] ?? []).filter((m) => m.unread_again === 'mention').length;
    if (chat && (chat.unread !== again || chat.unread_mentions !== againMentions)) {
        chat.unread = again;
        chat.unread_mentions = againMentions;
        ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
    }
    return '';
});
mockHandler('message.mark_displayed', () => null);
mockHandler('message.clear_reactions', () => null);

/*
 * `message clear_history` and `message delete`, as libtacky answers them:
 * the rows leave the chat (archived or deleted by `preserve_history`, which
 * the mock's rows do not tell apart), <Cleared> or <Deleted> says so, and
 * the chat list's row follows with its preview the newest row left.
 */
function tailMoved(ctx: MockContext, jid: string): void {
    const chat = ctx.chats.find((c) => c.jid === jid);
    if (!chat) return;
    const last = rows(ctx, jid).at(-1);
    if (last) chat.last_message = last;
    else delete chat.last_message;
    // The row is dated by its newest message (chatlist.tcl MakeEntry), 0 with none.
    chat.last_activity = last?.timestamp ?? 0;
    ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
}

mockHandler('message.clear_history', (_args, ctx) => {
    ctx.history[ctx.jid] = [];
    ctx.emit('message', 'Cleared', { acc: ctx.acc, jid: ctx.jid });
    tailMoved(ctx, ctx.jid);
    return 'cleared';
});

mockHandler('message.delete', (args, ctx) => {
    const ids = [...new Set(Array.isArray(args.ids) ? args.ids.map(String) : [])];
    if (!ids.length) throw new Error('delete: name at least one message');
    const all = ctx.history[ctx.jid] ?? [];
    for (const id of ids) if (!all.some((m) => rowId(m) === id)) throw new Error(`no message ${id} in ${ctx.jid}`);
    const named = new Set(ids);
    const gone: string[] = [...ids];
    for (const m of all) if (named.has(rowId(m)) && m.caption_id && !named.has(m.caption_id)) gone.push(m.caption_id);
    // A WebXDC app deleted takes the lines of what it said with it (libtacky since 1.5-rc7).
    const apps = new Set(all.filter((m) => named.has(rowId(m)) && m.thread).map((m) => m.thread));
    const said = all.filter((m) => m.content?.type === 'webxdc_info' && apps.has(m.content.app_id) && !named.has(rowId(m)));
    gone.push(...said.map(rowId));
    ctx.history[ctx.jid] = all.filter((m) => !named.has(rowId(m)) && !said.includes(m));
    ctx.emit('message', 'Deleted', { acc: ctx.acc, jid: ctx.jid, ids: gone });
    tailMoved(ctx, ctx.jid);
    return String(ids.length);
});

/** Every archive here can search its text, so the "Server" leg shows. */
mockHandler('mam.fulltext_supported', () => true);

mockHandler('message.raw_xml', (args, ctx) => {
    const m = row(ctx, args.timestamp);
    if (!m || m.retracted) return '';
    const from = m.is_outgoing ? `${ACCOUNT}/web` : (m.from_jid ?? ctx.jid);
    const to = m.is_outgoing ? ctx.jid : `${ACCOUNT}/web`;
    const body = messageBody(m).replace(/&/g, '&amp;').replace(/</g, '&lt;');
    return (
        `<message xmlns="jabber:client" from="${from}" to="${to}" type="chat" id="mock-${m.timestamp}">` +
        `<body>${body}</body><active xmlns="http://jabber.org/protocol/chatstates"/>` +
        `<stanza-id xmlns="urn:xmpp:sid:0" by="${ACCOUNT}" id="sid-${m.timestamp}"/></message>`
    );
});

/**
 * A message's earlier forms as tacky keeps them (messagestore "Revisions"):
 * the row's form before the first patch, then each patch's, per transport,
 * keyed by chat and stamp. Kept unless `preserve_history` is `0`
 * (mock-transport's setting.set marks it, and erases what was kept).
 */
export function keepRevision(state: Map<string, unknown>, jid: string, m: Message, kind: 'edit' | 'retract', body: string, at = nowUs()): void {
    if (state.get('history-off') === true) return;
    const all = (state.get('revisions') ?? new Map()) as Map<string, JsonValue[]>;
    state.set('revisions', all);
    const key = `${jid} ${m.timestamp}`;
    const list = all.get(key) ?? [];
    if (!list.length) {
        // A file's form as tacky keeps it: the body the row's `Message.body`
        // holds, its words and then its files' URLs (the OOB fallback), and
        // the files as {url name mime size}.
        const files = m.content?.type === 'media' ? (m.content.attachments ?? []).filter((a) => a.url) : [];
        list.push({
            timestamp: m.edited_ts || m.timestamp,
            kind: m.edited ? 'edit' : 'original',
            body: [messageBody(m), ...files.map((a) => a.url)].filter(Boolean).join('\n'),
            attachments: files.map((a) => ({ url: a.url, name: a.name ?? '', mime: a.mime ?? '', size: a.size ?? 0 })),
            encryption: m.encryption ?? '',
        });
    }
    list.push({ timestamp: at, kind, body, attachments: [], encryption: m.encryption ?? '' });
    all.set(key, list);
    m.has_history = true;
}

mockHandler('message.revisions', (args, ctx) => {
    const all = ctx.state.get('revisions') as Map<string, JsonValue[]> | undefined;
    return all?.get(`${ctx.jid} ${Number(args.timestamp)}`) ?? [];
});

mockHandler('message.edit', (args, ctx) => {
    const m = row(ctx, args.timestamp);
    if (!m || !m.content || m.content.type !== 'text') return null;
    keepRevision(ctx.state, ctx.jid, m, 'edit', String(args.body ?? ''));
    m.content = { ...m.content, body: String(args.body ?? '') };
    // A correction's words hold no reply quote (libtacky applyEditAt): a
    // quote its author put first stays.
    if (m.reply_to_ts || m.reply_id) m.reply_fallback = true;
    m.edited = true;
    m.edited_ts = nowUs();
    ctx.emit('message', 'Edited', { acc: ctx.acc, jid: ctx.jid, timestamp: m.timestamp, message: m as unknown as JsonValue });
    return null;
});

/*
 * Not a tacky call: our last correction in `jid` (or the row at
 * `timestamp`) comes back refused by the server or the room (libtacky
 * 1.2.9), or could never be encrypted (`condition` encrypt, 1.5.0-rc2: one
 * made with no connection): the row is back to what it said before it
 * (`<Edited>`), both forms in its history, then `<EditRefused>`, so the host
 * says the edit was not sent.
 *
 *     anotherim.backend.notify('mock', 'editRefused', { jid: 'pavel@another.im' })
 */
mockHandler('mock.editRefused', (args, ctx) => {
    const m = args.timestamp !== undefined ? row(ctx, args.timestamp) : (ctx.history[ctx.jid] ?? []).filter((x) => x.is_outgoing && x.edited).at(-1);
    if (!m || !m.content || m.content.type !== 'text') throw new Error(`mock.editRefused: no correction of ours in ${ctx.jid}`);
    const all = ctx.state.get('revisions') as Map<string, JsonValue[]> | undefined;
    const kept = all?.get(`${ctx.jid} ${m.timestamp}`) as Array<{ body: string; kind: string; timestamp: number }> | undefined;
    const before = kept && kept.length >= 2 ? kept[kept.length - 2]! : undefined;
    if (before) {
        keepRevision(ctx.state, ctx.jid, m, 'edit', before.body);
        m.content = { ...m.content, body: before.body };
        m.edited = before.kind === 'edit';
        m.edited_ts = m.edited ? before.timestamp : 0;
    }
    ctx.emit('message', 'Edited', { acc: ctx.acc, jid: ctx.jid, timestamp: m.timestamp, message: m as unknown as JsonValue });
    ctx.emit('message', 'EditRefused', {
        acc: ctx.acc,
        jid: ctx.jid,
        id: rowId(m),
        timestamp: m.timestamp,
        change: 'edit',
        condition: String(args.condition ?? 'not-acceptable'),
        error: String(args.error ?? 'The message is too old to be corrected'),
    });
    return null;
});

/*
 * Not a tacky call: our retraction of, or reaction to, the message `id` was
 * refused, or never could leave (`change` retract or reaction, libtacky
 * 1.5.0-rc2): undone, told as `<Edited>` or `<Reactions>` and then as
 * `<EditRefused>`.
 */
mockHandler('mock.changeRefused', (args, ctx) => {
    const m = (ctx.history[ctx.jid] ?? []).find((x) => rowId(x) === args.id);
    if (!m) throw new Error(`mock.changeRefused: no message ${String(args.id)}`);
    const change = String(args.change);
    const about = { acc: ctx.acc, jid: ctx.jid, id: rowId(m), timestamp: m.timestamp };
    if (change === 'retract') {
        const kept = (ctx.state.get('revisions') as Map<string, JsonValue[]> | undefined)?.get(`${ctx.jid} ${m.timestamp}`) as Array<{ body: string; kind: string }> | undefined;
        m.retracted = false;
        m.content = { type: 'text', body: kept?.filter((r) => r.kind !== 'retract').at(-1)?.body ?? '' };
        ctx.emit('message', 'Edited', { ...about, message: m as unknown as JsonValue });
    } else {
        m.reactions = Object.fromEntries(
            Object.entries(m.reactions)
                .map(([e, r]) => [e, { ...r, mine: false, reactors: r.reactors.filter((x) => x !== ctx.acc) }] as const)
                .filter(([, r]) => r.reactors.length),
        );
        ctx.emit('message', 'Reactions', { ...about, reactions: m.reactions as unknown as JsonValue });
    }
    ctx.emit('message', 'EditRefused', { ...about, change, condition: String(args.condition ?? 'delivery'), error: String(args.error ?? '') });
    return null;
});

/**
 * `mock.peerEdit {jid, find, body, at?, unread_again?}`: the peer corrects
 * its message holding `find` to `body` (XEP-0308), stamped `at`
 * (microseconds; now when absent), as libtacky applies one: in place, the
 * earlier form kept, `<Edited>` telling the row. With `unread_again`
 * (`mention`, `late` or `changed`) the row, read already, is unread again as
 * libtacky 1.4 marks it (its docs/corrections.md): counted in the chat's
 * `unread` and `unread_again`, and in `unread_mentions` when it is `mention`
 * (libtacky 1.5.0), until `message mark_own_read` names it.
 */
mockHandler('mock.peerEdit', (args, ctx) => {
    const m = (ctx.history[ctx.jid] ?? []).find((x) => !x.is_outgoing && messageBody(x).includes(String(args.find ?? '')));
    if (!m || !m.content || m.content.type !== 'text') return null;
    const at = Number(args.at ?? 0) || nowUs();
    keepRevision(ctx.state, ctx.jid, m, 'edit', String(args.body ?? ''), at);
    m.content = { ...m.content, body: String(args.body ?? '') };
    m.edited = true;
    m.edited_ts = at;
    const again = String(args.unread_again ?? '');
    const chat = ctx.chats.find((c) => c.jid === ctx.jid);
    if (again && !m.unread_again) {
        m.unread_again = again;
        if (again === 'mention') m.mentions_me = true;
        if (chat) {
            chat.unread = (chat.unread ?? 0) + 1;
            if (again === 'mention') chat.unread_mentions = (chat.unread_mentions ?? 0) + 1;
            chat.unread_again = (chat.unread_again ?? 0) + 1;
            ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
        }
    }
    ctx.emit('message', 'Edited', { acc: ctx.acc, jid: ctx.jid, timestamp: m.timestamp, message: m as unknown as JsonValue });
    return null;
});

/**
 * Whether a string is one emoji, by tacky's rule (message.tcl's
 * `reaction_is_one_emoji`): one grapheme of pictographs, at most 16 code
 * points and 64 bytes, a sequence joined by ZWJ or carrying modifiers (the
 * variation selectors, skin tones, the keycap mark, a subdivision flag's
 * tags) counting as one, and two regional indicators one flag. Letters,
 * digits, punctuation, spaces and controls are not emoji, save a keycap's
 * base before its mark.
 */
export function isOneEmoji(e: string): boolean {
    const cps = [...e].map((c) => c.codePointAt(0)!);
    if (cps.length === 0 || cps.length > 16 || new TextEncoder().encode(e).length > 64) return false;
    let clusters = 0;
    let joined = false;
    let ri = 0;
    let keycapBase = false;
    let keycap = false;
    for (const cp of cps) {
        const ch = String.fromCodePoint(cp);
        if (cp === 0x200d) {
            if (clusters === 0 || joined) return false;
            joined = true;
            continue;
        }
        if (cp === 0xfe0e || cp === 0xfe0f || (cp >= 0x1f3fb && cp <= 0x1f3ff) || (cp >= 0xe0020 && cp <= 0xe007f) || cp === 0x20e3) {
            if (clusters === 0) return false;
            if (cp === 0x20e3) keycap = true;
            continue;
        }
        if (cp >= 0x1f1e6 && cp <= 0x1f1ff) {
            // The second of a pair completes a flag; any other starts one.
            if (ri % 2 === 1 && !joined) {
                ri++;
                continue;
            }
            ri++;
        } else if (/^[0-9#*]$/.test(ch)) {
            keycapBase = true;
        } else if (cp < 0xa9 || /^[\p{White_Space}\p{Cc}\p{L}\p{Nd}\p{P}]$/u.test(ch)) {
            return false;
        }
        if (joined) {
            joined = false;
            continue;
        }
        if (++clusters > 1) return false;
    }
    if (joined) return false;
    // A digit, # or * alone is text; with the keycap mark it is an emoji.
    if (keycapBase && !keycap) return false;
    return clusters === 1;
}

/** One emoji toggled in our own set, the aggregate sent back whole; anything else is refused, as tacky refuses it. */
mockHandler('message.react', (args, ctx) => {
    const emoji = String(args.emoji ?? '');
    if (!isOneEmoji(emoji)) throw new Error(`react: "${emoji}" is not one emoji`);
    const m = row(ctx, args.timestamp);
    if (!m) return null;
    const reactions = { ...m.reactions };
    const now = reactions[emoji];
    if (now?.mine) {
        const reactors = now.reactors.filter((r) => r !== ctx.acc);
        if (reactors.length) reactions[emoji] = { ...now, reactors, mine: false };
        else delete reactions[emoji];
    } else {
        reactions[emoji] = { ...now, reactors: [...(now?.reactors ?? []), ctx.acc], mine: true };
    }
    m.reactions = reactions;
    ctx.emit('message', 'Reactions', {
        acc: ctx.acc,
        jid: ctx.jid,
        timestamp: m.timestamp,
        reactions: reactions as unknown as JsonValue,
    });
    return null;
});

/**
 * `mock.peerReacts {jid, who, emoji, unsealed?}`: `who` reacts to the chat's
 * newest message; `unsealed` 1, in the clear on an encrypted one (libtacky
 * 1.5.0-rc2 names them in the reaction's `unsealed`, left out when none).
 */
mockHandler('mock.peerReacts', (args, ctx) => {
    const m = rows(ctx).at(-1);
    if (!m) return null;
    const emoji = String(args.emoji ?? '\u{1f44d}');
    const who = String(args.who ?? ctx.jid);
    const now = m.reactions[emoji];
    const unsealed = [...(now?.unsealed ?? []), ...(args.unsealed && m.encryption ? [who] : [])];
    m.reactions = { ...m.reactions, [emoji]: { reactors: [...(now?.reactors ?? []), who], mine: now?.mine ?? false, ...(unsealed.length ? { unsealed } : {}) } };
    ctx.emit('message', 'Reactions', { acc: ctx.acc, jid: ctx.jid, timestamp: m.timestamp, reactions: m.reactions as unknown as JsonValue });
    return null;
});

/** A failed row going again: the server has it a moment later. */
function sentAgain(args: Record<string, unknown>, ctx: MockContext) {
    const m = row(ctx, args.timestamp);
    if (!m) return null;
    m.server_status = 'pending';
    m.fail_reason = '';
    ctx.emit('message', 'Status', { acc: ctx.acc, jid: ctx.jid, timestamp: m.timestamp, server_status: 'pending', fail_reason: '' });
    ctx.later(() => {
        m.server_status = '';
        ctx.emit('message', 'Confirmed', { acc: ctx.acc, jid: ctx.jid, timestamp: m.timestamp, newtimestamp: m.timestamp, server_status: '' });
    }, 400);
    return null;
}
mockHandler('message.resend', sentAgain);
mockHandler('message.retry_upload', (args, ctx) => {
    const m = row(ctx, args.timestamp);
    const source = m && sources(ctx).get(m.timestamp);
    if (!m || !source || m.content?.attachments?.[0]?.url) return sentAgain(args, ctx);
    m.server_status = 'uploading';
    m.fail_reason = '';
    ctx.emit('message', 'Status', { acc: ctx.acc, jid: ctx.jid, timestamp: m.timestamp, server_status: 'uploading', fail_reason: '' });
    uploadNeeded(ctx, ctx.jid, m, source);
    return null;
});

/** The originals' links of the forwards the page was asked to put up, by the row's stamp: never on the row. */
function sources(ctx: MockContext): Map<number, string> {
    let all = ctx.state.get('forwardSources') as Map<number, string> | undefined;
    if (!all) ctx.state.set('forwardSources', (all = new Map()));
    return all;
}

/** `<UploadNeeded>` of a sealed file forwarded into the clear (libtacky 1.5.0): `source` is the original's link with its key. */
function uploadNeeded(ctx: MockContext, chat: string, m: Message, source: string): void {
    ctx.emit('message', 'UploadNeeded', { acc: ctx.acc, jid: chat, chat, timestamp: m.timestamp, path: '', source });
}

/** Whether the members of the chat's room do not see each other's addresses. */
function hidesAddresses(ctx: MockContext, chat: string): boolean {
    if (!/\?join$/.test(chat) && !chat.includes('/')) return false;
    const room = chat.replace(/\?join$/, '').split('/')[0]!;
    const info = findMockHandler('muc.room_info')?.({ acc: ctx.acc, jid: room }, { ...ctx, jid: room }) as { non_anonymous?: boolean } | null;
    return !info?.non_anonymous;
}

function forwardName(jid: string): string {
    return ROSTER.find((r) => r.jid === jid)?.name || jid;
}

/** Stored in the target with the forward header, as tacky's `forward` does. */
mockHandler('message.forward', (args, ctx) => {
    const m = row(ctx, args.timestamp);
    const to = String(args.to ?? '');
    if (!m || !to) return null;
    // `files`: those files alone, one forward each
    // in the row's order, the caption with the last, as tacky sends them.
    if (Array.isArray(args.files)) {
        const all = m.content?.attachments ?? [];
        const places = [...new Set(args.files.map(Number))].sort((a, b) => a - b);
        if (!places.length || places.some((i) => !Number.isInteger(i) || i < 0 || i >= all.length)) {
            throw new Error('forward: no such file in the message');
        }
        places.forEach((i, n) => {
            const last = n === places.length - 1;
            const content = { ...m.content!, attachments: [all[i]!], caption: last ? (m.content?.caption ?? '') : '' };
            forwardCopy(ctx, { ...m, content }, to, nowUs() + n);
        });
        return null;
    }
    forwardCopy(ctx, m, to, nowUs());
    return null;
});

/** A ts-stamped forward of `m` stored in `to`, told as `<New>` with the chat's row. */
function forwardCopy(ctx: MockContext, m: Message, to: string, timestamp: number): void {
    // A forward of a forward goes on under the original's header, as
    // tacky's does: its author, its date and where it is kept.
    const again = !!(m.forward_author || m.forward_from);
    const from = m.is_outgoing ? ctx.acc : (m.from_jid ?? ctx.jid).split('/')[0]!;
    const author = again ? m.forward_from ?? '' : from;
    // Into a room that hides its members' addresses, a name alone, `someone` for none (libtacky 1.5.0).
    const hide = !author.includes('/') && hidesAddresses(ctx, to);
    const name = again ? m.forward_author || m.forward_from || '' : forwardName(from);
    const share = m.content?.attachments?.[0];
    const anew = !!ctx.pageUploads && !!share?.url && isAesgcmUrl(share.url) && !ctx.encrypts?.(to);
    const copy: Message = {
        timestamp,
        is_outgoing: true,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        server_status: anew ? 'uploading' : '',
        // As tacky flattens the header: the roster name when it has one,
        // else the JID again, with the JID on its own beside it.
        forward_author: hide && (!name || name.includes('@')) ? 'someone' : name,
        forward_from: hide ? '' : author,
        forward_date: again && m.forward_date ? m.forward_date : Math.floor(m.timestamp / 1_000_000),
        ...(again && m.forward_chat && m.forward_timestamp ? { forward_chat: m.forward_chat, forward_timestamp: m.forward_timestamp } : {}),
        content: anew ? { ...m.content!, attachments: [{ ...share!, url: '', path: '' }] } : m.content,
    };
    (ctx.history[to] ??= []).push(copy);
    const chat = ctx.chats.find((c) => c.jid === to);
    if (chat) {
        chat.last_activity = timestamp;
        chat.last_message = copy;
        chat.closed = false;
        ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
    }
    ctx.emit('message', 'New', { acc: ctx.acc, jid: to, timestamp, message: copy as unknown as JsonValue });
    if (anew) {
        sources(ctx).set(timestamp, share!.url);
        uploadNeeded(ctx, to, copy, share!.url);
    }
}

/**
 * Some files of one message off this device (`message
 * delete_files`): the message stays with the rest (`<Edited>`); every file
 * is the message deleted as `message delete` does.
 */
mockHandler('message.delete_files', (args, ctx) => {
    const id = String(args.id ?? '');
    const all = ctx.history[ctx.jid] ?? [];
    const m = all.find((x) => rowId(x) === id);
    if (!m) throw new Error(`no message ${id} in ${ctx.jid}`);
    const atts = m.content?.attachments ?? [];
    const places = new Set(Array.isArray(args.files) ? args.files.map(Number) : []);
    if (!places.size || [...places].some((i) => !Number.isInteger(i) || i < 0 || i >= atts.length)) {
        throw new Error('delete_files: no such file in the message');
    }
    if (places.size === atts.length) {
        const gone = [id, ...(m.caption_id ? [m.caption_id] : [])];
        ctx.history[ctx.jid] = all.filter((x) => x !== m);
        ctx.emit('message', 'Deleted', { acc: ctx.acc, jid: ctx.jid, ids: gone });
        tailMoved(ctx, ctx.jid);
        return places.size;
    }
    m.content = { ...m.content!, attachments: atts.filter((_, i) => !places.has(i)) };
    ctx.emit('message', 'Edited', { acc: ctx.acc, jid: ctx.jid, timestamp: m.timestamp, message: m as unknown as JsonValue });
    tailMoved(ctx, ctx.jid);
    return places.size;
});

/** Everyone who wrote here, by the name tacky would resolve: roster name (as `roster item` left it), else nick. */
mockHandler('author.get', (args, ctx) => {
    const chat = String(args.chat ?? '');
    const out: Record<string, string> = {};
    for (const m of ctx.history[chat] ?? []) {
        if (!m.from_jid) continue;
        const bare = m.from_jid.split('/')[0]!;
        const roster = mockRoster(ctx).find((r) => r.jid === bare && !m.from_jid!.includes('/'));
        out[m.from_jid] = roster?.name || m.nick || m.from_jid.split('/')[1] || m.from_jid;
    }
    return out;
});

/*
 * Not a tacky call: someone's chat state (XEP-0085) arriving, as tacky's
 * `message <ChatState>` event says it, for the WebKit smoke test's typing
 * screen and the console.
 *
 *     anotherim.backend.notify('mock', 'chatState', { jid: 'pavel@another.im', state: 'composing' })
 *     anotherim.backend.notify('mock', 'chatState', { jid: 'room@conference.example', nick: 'mira', state: 'composing' })
 */
mockHandler('mock.chatState', (args, ctx) => {
    const nick = String(args.nick ?? '');
    ctx.emit('message', 'ChatState', {
        acc: String(args.acc ?? ACCOUNT),
        jid: String(args.jid ?? ''),
        state: String(args.state ?? 'composing'),
        ...(nick ? { nick } : {}),
    });
    return null;
});

/**
 * A room's readers as tacky keeps them (chat_reader, `message readers`):
 * each occupant's newest read point, per room, newest first.
 */
function readersOf(ctx: MockContext, jid: string): Array<Record<string, JsonValue>> {
    const all = (ctx.state.get('readers') ?? new Map()) as Map<string, Array<Record<string, JsonValue>>>;
    ctx.state.set('readers', all);
    let list = all.get(jid);
    if (!list) all.set(jid, (list = []));
    return list;
}

mockHandler('message.readers', (args, ctx) => {
    // A 1:1 chat: the peer, read up to our newest read
    // row, a minute after it was sent; its nick the peer's name, as
    // libtacky's PeerReaderRow gives it (the roster's, else the localpart).
    const peer = ctx.chats.find((c) => !c.groupchat && c.jid === ctx.jid);
    if (peer) {
        const read = rows(ctx, ctx.jid).filter((m) => m.is_outgoing && m.remote_status === 'read');
        const ts = read[read.length - 1]?.timestamp ?? 0;
        const nick = peer.name || ctx.jid.split('@')[0] || ctx.jid;
        // One told by `mock.readers` past it stands.
        const told = readersOf(ctx, ctx.jid)[0];
        if (told && Number(told.timestamp) > ts) return [told] as unknown as JsonValue;
        return ts ? [{ reader: `jid:${ctx.jid}`, nick, real_jid: ctx.jid, timestamp: ts, read_at: ts + 60_000_000 }] : [];
    }
    // The mock's rooms go by their bare JID (tacky's by room@service?join).
    if (!ctx.chats.some((c) => c.groupchat && c.jid === ctx.jid)) return [];
    const since = Number(args.timestamp ?? 0);
    return readersOf(ctx, ctx.jid).filter((r) => Number(r.timestamp) >= since) as unknown as JsonValue;
});

/*
 * Not a tacky call: an occupant's XEP-0333 displayed marker arriving in a
 * room, as tacky tells it (`message <Readers>`, and `<Status>` read for
 * every row of ours up to it), for the WebKit smoke's eye screens and the
 * console. `timestamp` is the row read up to, 0 the room's newest; `nicks`
 * several readers at once, `read_at` when they read it (now by default).
 *
 *     anotherim.backend.notify('mock', 'readers', { jid: 'tacky@conference.another.im', nicks: ['reed', 'mira'] })
 */
mockHandler('mock.readers', (args, ctx) => {
    const acc = String(args.acc ?? ACCOUNT);
    const jid = String(args.jid ?? '');
    const all = rows(ctx, jid);
    const ts = Number(args.timestamp ?? 0) || all[all.length - 1]?.timestamp || nowUs();
    const nicks = Array.isArray(args.nicks) ? args.nicks.map(String) : [String(args.nick ?? 'reed')];
    const list = readersOf(ctx, jid);
    // A 1:1 chat: the peer read up to `ts`, told as libtacky's PeerReaderRow
    // (reader jid:<peer>, the name as its nick, the bare JID).
    const peer = ctx.chats.find((c) => !c.groupchat && c.jid === jid);
    if (peer) {
        const row = { reader: `jid:${jid}`, nick: peer.name || jid.split('@')[0] || jid, real_jid: jid, timestamp: ts, read_at: Number(args.read_at ?? 0) || nowUs() };
        list.splice(0, list.length, row);
        ctx.emit('message', 'Readers', { acc, jid, ...row });
    }
    for (const nick of peer ? [] : nicks) {
        const reader = `occ:${nick}`;
        const at = list.findIndex((r) => r.reader === reader);
        if (at >= 0 && Number(list[at]!.timestamp) >= ts) continue;
        if (at >= 0) list.splice(at, 1);
        // When they read it (libtacky's read_at): now, or the call's own.
        const row = { reader, nick, real_jid: '', timestamp: ts, read_at: Number(args.read_at ?? 0) || nowUs() };
        list.unshift(row);
        ctx.emit('message', 'Readers', { acc, jid, ...row });
    }
    for (const m of all) {
        if (!m.is_outgoing || m.timestamp > ts || m.remote_status === 'read') continue;
        m.remote_status = 'read';
        ctx.emit('message', 'Status', { acc, jid, timestamp: m.timestamp, remote_status: 'read' });
    }
    return null;
});

/*
 * Not a tacky call: a contact's presence moving, as tacky's `presence
 * <Changed>` carries it (the best resource's show and status), for the
 * smoke's checks of how a gateway contact's last seen is worded, and with
 * `idle_since` (µs, XEP-0319) of how a held presence idle for days is drawn.
 *
 *     anotherim.backend.notify('mock', 'presence', { jid: '100200300@telegram.example.org', show: 'away', status: 'Last seen recently' })
 */
mockHandler('mock.presence', (args, ctx) => {
    ctx.emit('presence', 'Changed', {
        acc: String(args.acc ?? ACCOUNT),
        jid: String(args.jid ?? ''),
        show: String(args.show ?? ''),
        status: String(args.status ?? ''),
        ...(args.idle_since !== undefined ? { idle_since: Number(args.idle_since) || 0 } : {}),
    });
    return null;
});

/*
 * Not a tacky call: a reply arriving in a thread of a chat, as tacky's
 * `message <New>` carries one -- the thread, the stamp of its root here,
 * the quote of the root -- for the tests of a root's thread footer and the
 * console. In a room `nick` names the occupant. `catchup: 1` stores it as a
 * catch-up's walk does, told by no `<New>` (the walk's `<CatchupDone>` is
 * the caller's to send, `mock emit`).
 *
 *     anotherim.backend.notify('mock', 'threadReply', { jid: 'tacky@conference.another.im', thread: 'sid-tcl9', nick: 'reed', body: 'Trying it now.' })
 */
mockHandler('mock.threadReply', (args, ctx) => {
    const thread = String(args.thread ?? '');
    const nick = String(args.nick ?? '');
    const root = rows(ctx).find((m) => m.own_id === thread || m.origin_id === thread || m.server_id === thread);
    const message: Message = {
        timestamp: nowUs(),
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: root?.timestamp ?? 0,
        reactions: {},
        from_jid: nick ? `${ctx.jid}/${nick}` : ctx.jid,
        ...(nick ? { nick } : {}),
        thread,
        ...(root ? { thread_root_ts: root.timestamp, reply_body: messageBody(root), reply_id: thread } : {}),
        content: { type: 'text', body: String(args.body ?? '') },
    };
    (ctx.history[ctx.jid] ??= []).push(message);
    if (Number(args.catchup ?? 0) !== 1) ctx.emit('message', 'New', { acc: ctx.acc, jid: ctx.jid, message: message as unknown as JsonValue });
    return null;
});

/*
 * Not a tacky call: a row OMEMO could not open at first, opened in place
 * once the key came (tacky's sealedOpened), told as `message <Edited>`:
 * the stored row at `message.timestamp` takes the fields given -- the
 * words, and the thread they were sealed with.
 *
 *     anotherim.backend.notify('mock', 'opened', { jid: 'mira@example.org', message: { timestamp: 1, thread: 'oid-mallard', content: { type: 'text', body: 'Hi' } } })
 */
mockHandler('mock.opened', (args, ctx) => {
    const over = (args.message ?? {}) as Partial<Message>;
    const list = ctx.history[ctx.jid] ?? [];
    const at = list.findIndex((m) => m.timestamp === Number(over.timestamp));
    if (at < 0) return null;
    const message: Message = { ...list[at]!, ...over };
    list[at] = message;
    ctx.emit('message', 'Edited', { acc: ctx.acc, jid: ctx.jid, message: message as unknown as JsonValue });
    return null;
});

/*
 * Not a tacky call: a message arriving in a chat, any of `Message`'s fields
 * over a plain incoming text row -- a reply's quote, mentions, our own --
 * as tacky's `message <New>` carries one, for the smokes that draw a row
 * the fixtures have not got (a reply naming us in a room, tools/smoke-webkit.py).
 *
 *     anotherim.backend.notify('mock', 'message', { jid: 'tacky@conference.another.im', message: { nick: 'mira', content: { type: 'text', body: 'Hi' } } })
 */
mockHandler('mock.message', (args, ctx) => {
    const over = (args.message ?? {}) as Partial<Message>;
    const message: Message = {
        timestamp: nowUs(),
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        ...(over.nick && !over.from_jid ? { from_jid: `${ctx.jid}/${over.nick}` } : {}),
        content: { type: 'text', body: '' },
        ...over,
    };
    (ctx.history[ctx.jid] ??= []).push(message);
    ctx.emit('message', 'New', { acc: ctx.acc, jid: ctx.jid, message: message as unknown as JsonValue });
    return null;
});

/*
 * `message pull -event Tail`: the chat's newest row said again as
 * `message <Tail>`, with the scope it is in (a thread with no root here is
 * the timeline's, as tacky's EmitTail has it). Any other event is refused.
 */
mockHandler('message.pull', (args, ctx) => {
    if (String(args.event ?? '') !== 'Tail') throw new Error(`message pull: event <${String(args.event ?? '')}> is not pullable`);
    const jid = String(args.jid ?? '');
    const newest = rows(ctx, jid).at(-1);
    const thread = newest?.thread && newest.thread_root_ts ? newest.thread : '';
    ctx.emit('message', 'Tail', { acc: ctx.acc, jid, timestamp: newest?.timestamp ?? '', thread });
    return null;
});

/** An incoming row in `jid`, `over` over a plain one, told as `message <New>` (`mock message`'s, for the named requests below). */
function arrives(ctx: MockContext, jid: string, over: Partial<Message>): Message {
    const row: Message = {
        timestamp: nowUs(),
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        from_jid: jid,
        content: { type: 'text', body: '' },
        ...over,
    };
    (ctx.history[jid] ??= []).push(row);
    ctx.emit('message', 'New', { acc: ctx.acc, jid, message: row as unknown as JsonValue });
    return row;
}

/*
 * Not a tacky call: the notice a 1.3 beta left in a store when MLS came on
 * and what waited for its scheduler was cancelled (messagestore.tcl
 * `schedule_cancelled`; nothing writes one now, an older store keeps
 * them), `count` of them, in Pavel's chat unless `jid` names another.
 *
 *     anotherim.backend.notify('mock', 'scheduleCancelled', { count: 2 })
 */
mockHandler('mock.scheduleCancelled', (args, ctx) => {
    arrives(ctx, ctx.jid || 'pavel@another.im', { content: { type: 'schedule_cancelled', count: Number(args.count) || 1 } });
    return null;
});

/*
 * Not a tacky call: a message with a link and the preview its sender
 * attached (XEP-0511, mock/link-previews.ts' lake trail), from Pavel unless
 * `jid` names another chat.
 *
 *     anotherim.backend.notify('mock', 'linkPreview', {})
 */
mockHandler('mock.linkPreview', (_args, ctx) => {
    const meta = MOCK_LINK_PREVIEWS[TRAIL_URL]!;
    arrives(ctx, ctx.jid || 'pavel@another.im', { encryption: 'omemo', content: { type: 'text', body: `This one, Saturday? ${TRAIL_URL}` }, link_metadata: [meta] });
    return null;
});

/*
 * Not a tacky call: a round video message (`video_note`), Pavel's, or our
 * own with `out` 1, in his chat unless `jid` names another. Its file is at a
 * URL that is never fetched: the row and its circle, not the playing.
 *
 *     anotherim.backend.notify('mock', 'videoNote', { out: 0 })
 */
mockHandler('mock.videoNote', (args, ctx) => {
    const jid = ctx.jid || 'pavel@another.im';
    const out = args.out === true || args.out === 1 || args.out === '1';
    arrives(ctx, jid, {
        is_outgoing: out,
        from_jid: out ? '' : jid,
        server_status: out ? 'received' : '',
        encryption: 'omemo',
        content: {
            type: 'media',
            caption: '',
            attachments: [attachment({ type: 'video', kind: 'video_note', url: `https://upload.another.im/note/${out ? 'ours' : 'theirs'}-${nowUs()}.mp4`, name: 'video-note.mp4', mime: 'video/mp4', size: 400_000, duration: 9000 })],
        },
    });
    return null;
});

/*
 * Not a tacky call: a picture from someone who is not a mutual contact
 * (Reed, who sees our presence and asks to be seen, by default; `jid`),
 * unencrypted: left for a tap rather than fetched, with the offer to
 * download from them always (state/trusted-senders.ts).
 *
 *     anotherim.backend.notify('mock', 'pictureFrom', { jid: 'reed@example.net' })
 */
mockHandler('mock.pictureFrom', (_args, ctx) => {
    const jid = ctx.jid || 'reed@example.net';
    arrives(ctx, jid, {
        encryption: 'none',
        content: { type: 'media', caption: '', attachments: [attachment({ type: 'image', url: `https://upload.example.net/garden-${nowUs()}.png`, name: 'garden.png', mime: 'image/png', size: 40_000, thumb_width: 64, thumb_height: 48 })] },
    });
    return null;
});

/*
 * Not a tacky call: lines from a device its sender's list of devices does
 * not name (`untrusted_reason` `unlisted`), in Pavel's chat unless `jid`
 * names another: his, ours, and a picture of his. With `id` the row there
 * is marked (`on` false: the mark taken off again), told as `<Edited>`.
 *
 *     anotherim.backend.notify('mock', 'unlisted', {})
 */
mockHandler('mock.unlisted', (args, ctx) => {
    const jid = ctx.jid || 'pavel@another.im';
    const mark = { untrusted_sender: true, untrusted_reason: 'unlisted' };
    if (args.id) {
        const m = (ctx.history[jid] ?? []).find((x) => rowId(x) === String(args.id));
        if (!m) throw new Error(`no message ${String(args.id)} in ${jid}`);
        if (args.on === false) {
            delete m.untrusted_sender;
            delete m.untrusted_reason;
        } else Object.assign(m, mark);
        ctx.emit('message', 'Edited', { acc: ctx.acc, jid, timestamp: m.timestamp, message: { ...m } as unknown as JsonValue });
        return null;
    }
    const sealed = { ...mark, encryption: 'omemo' as const, omemo_profiles: ['v2'], sender_fp: 'c4'.repeat(32) };
    arrives(ctx, jid, { ...sealed, content: { type: 'text', body: 'I have a new number, write to me there' } });
    arrives(ctx, jid, { ...sealed, is_outgoing: true, from_jid: ctx.acc, content: { type: 'text', body: 'Which one?' } });
    arrives(ctx, jid, {
        ...sealed,
        content: { type: 'media', caption: '', attachments: [attachment({ type: 'image', url: `https://upload.another.im/card-${nowUs()}.png`, name: 'card.png', mime: 'image/png', size: 40_000, thumb_width: 64, thumb_height: 48 })] },
    });
    return null;
});
