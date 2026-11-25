import type { ChatEntry, Message, MessageContent, RosterItem } from '../model.js';
import { attachment, AVATARS, CHATS, HISTORY, nowUs, ROSTER } from './fixtures.js';

/*
 * The mock's world at a heavy user's size, for timing the lists
 * (tools/perf/bench-lists-webkit.py; the user, 2026-11-02: "please all
 * the attention on optimization and speed"): `?big` adds to the fixtures
 * `chats` chats, `roster` roster contacts (the chats' among them) and a
 * chat, LONG, of `messages` rows -- text with links, emoji and quotes,
 * pictures, albums, files, voice notes, polls, reactions -- over some
 * two months, so every day has its heading. Two contacts in three have a
 * picture, as `avatar <Update>` tells it once a row asks.
 *
 *     ?backend=mock&quiet&big                    2000 chats, 5000 contacts, 20000 rows
 *     ?backend=mock&quiet&big=200,500,2000       chats, contacts, rows
 */

export const LONG = 'long@another.im';

const US = 1000;
const MINUTE = 60_000 * US;
const HOUR = 60 * MINUTE;

const WORDS = 'the pond duck archive branch release build window thread picture review lunch train evening coffee bridge garden'.split(' ');
const EMOJI = ['\u{1F44D}', '\u{2764}\u{FE0F}', '\u{1F602}', '\u{1F389}', '\u{1F914}', '\u{1F525}'];

/** A small picture as a data: URI, as mock content's album tiles have. */
function swatch(a: string, b: string, w = 160, h = 120): string {
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${w}' height='${h}'><defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='${a}'/><stop offset='1' stop-color='${b}'/></linearGradient></defs><rect width='${w}' height='${h}' fill='url(#g)'/></svg>`;
    return `data:image/svg+xml;base64,${btoa(svg)}`;
}

const PALETTE = ['#3d7bd9', '#9ad0ff', '#d97a3d', '#ffe09a', '#4caf7a', '#c3f0d2', '#a35bd1', '#f0c3ff'];
/** A face's picture as `avatar data` answers it: the bytes in base64, no data: prefix. */
const FACES = PALETTE.map((c) => btoa(`<svg xmlns='http://www.w3.org/2000/svg' width='96' height='96'><rect width='96' height='96' fill='${c}'/><circle cx='48' cy='38' r='18' fill='#fff8'/></svg>`));

const THUMBS = Array.from({ length: 8 }, (_, i) => swatch(PALETTE[i]!, PALETTE[(i + 3) % 8]!, i % 2 ? 160 : 120, i % 2 ? 120 : 160));

function sentence(i: number): string {
    const n = 4 + ((i * 7) % 23);
    const words = Array.from({ length: n }, (_, k) => WORDS[(i * 31 + k * 17) % WORDS.length]!);
    if (i % 11 === 0) words.splice(2, 0, `https://example.org/notes/${i}`);
    if (i % 5 === 0) words.push(EMOJI[i % EMOJI.length]!);
    if (i % 29 === 0) words.push('\n\nand a second paragraph, longer, about the', ...words.slice(0, 8));
    const s = words.join(' ');
    return s[0]!.toUpperCase() + s.slice(1) + '.';
}

function content(i: number): MessageContent {
    const k = i % 40;
    if (k === 3 || k === 17 || k === 31) {
        const t = i % 8;
        return { type: 'media', caption: i % 2 ? sentence(i) : '', attachments: [attachment({ url: '', type: 'image', name: `IMG_${i}.jpg`, mime: 'image/jpeg', size: 400_000 + i, thumb: THUMBS[t]!, thumb_width: t % 2 ? 160 : 120, thumb_height: t % 2 ? 120 : 160 })] };
    }
    if (k === 9) {
        return {
            type: 'media',
            caption: 'Album ' + i,
            attachments: [0, 1, 2].map((j) => attachment({ url: '', type: 'image', name: `ALB_${i}_${j}.jpg`, mime: 'image/jpeg', size: 600_000, thumb: THUMBS[(i + j) % 8]!, thumb_width: 160, thumb_height: 120 })),
        };
    }
    if (k === 13) return { type: 'media', caption: '', attachments: [attachment({ url: '', type: 'file', name: `notes-${i}.pdf`, mime: 'application/pdf', size: 120_000 + i })] };
    if (k === 23) {
        return { type: 'media', caption: '', attachments: [attachment({ url: '', type: 'audio', name: 'voice-note.ogg', mime: 'audio/ogg', size: 18_432, kind: 'voice', duration: 4000 + (i % 30) * 1000 })] };
    }
    if (k === 37) {
        return {
            type: 'poll',
            body: `\u{1F4CA} Poll: Question ${i}?\n1️⃣ Yes\n2️⃣ No`,
            poll: {
                id: `big-poll-${i}`,
                question: `Question ${i}?`,
                options: [
                    { emoji: '1️⃣', label: 'Yes', count: 2, voters: ['a', 'b'] },
                    { emoji: '2️⃣', label: 'No', count: 1, voters: ['c'] },
                ],
                allow_multiple: false,
                hide_results: false,
                closed: i % 3 === 0,
                results: i % 3 === 0,
                total: 3,
                my_choices: [],
                votes: { a: [0], b: [0], c: [1] },
            },
        };
    }
    return { type: 'text', body: sentence(i) };
}

/** The long chat's rows, oldest first: `n` of them, about 20 minutes apart, the newest a minute ago. */
function longRows(n: number, now: number): Message[] {
    const rows: Message[] = [];
    // Two months for 20000 rows, whatever n: the gap shrinks with more rows.
    const gap = Math.max(MINUTE, Math.floor((60 * 24 * HOUR) / Math.max(1, n)));
    for (let i = 0; i < n; i++) {
        const ts = now - (n - i) * gap;
        const outgoing = i % 3 === 0;
        const m: Message = {
            timestamp: ts,
            is_outgoing: outgoing,
            nick: outgoing ? '' : 'Long',
            from_jid: outgoing ? 'ann@another.im' : LONG,
            edited: i % 53 === 0,
            edited_ts: i % 53 === 0 ? ts + 30_000_000 : 0,
            retracted: false,
            reply_to_ts: 0,
            reactions: i % 7 === 0 ? { [EMOJI[i % EMOJI.length]!]: { reactors: [LONG], mine: false }, ...(i % 14 === 0 ? { '\u{1F44D}': { reactors: ['ann@another.im', LONG], mine: true } } : {}) } : {},
            encryption: 'omemo',
            omemo_profiles: ['v2'],
            server_status: outgoing ? '' : undefined,
            remote_status: outgoing ? 'read' : undefined,
            own_id: `big-${i}`,
            origin_id: `big-${i}`,
            content: content(i),
        } as Message;
        // A quote of a row far up, now and then (a jump's target).
        if (i % 19 === 0 && i > 400) {
            const q = rows[i - 300 - (i % 97)]!;
            m.reply_to_ts = q.timestamp;
            m.reply_id = q.own_id;
            m.reply_body = q.content?.type === 'text' ? (q.content.body ?? '') : 'Photo';
            m.reply_author_jid = q.is_outgoing ? 'ann@another.im' : LONG;
        }
        rows.push(m);
    }
    return rows;
}

export function useBigWorld(spec: string): void {
    const [c, r, m] = (spec || '').split(',').map((x) => Number(x) || 0);
    const chats = c || 2000;
    const roster = r || 5000;
    const messages = m || 20000;
    const now = nowUs() - MINUTE;
    const history = longRows(messages, now);
    HISTORY[LONG] = history;
    AVATARS[LONG] = { hash: `b19${'f'.repeat(37)}`, data: FACES[0]! };
    // The bench's jump reads its target from here (a mock build's page only).
    (globalThis as { __bigRows?: Message[] }).__bigRows = history;
    ROSTER.push({ jid: LONG, name: 'Long Chat', subscription: 'both', approved: true, groups: ['Big'] });
    CHATS.push({
        jid: LONG,
        name: 'Long Chat',
        source: 'roster',
        subscription: 'both',
        groupchat: false,
        autojoin: false,
        last_activity: history.at(-1)?.timestamp ?? now,
        last_message: history.at(-1),
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: ['Big'],
        pinned: 0,
        callable: false,
    });
    const groups = ['Family', 'Work', 'Duck pond', 'Friends', ''];
    for (let i = 0; ROSTER.length < roster + 4; i++) {
        const jid = `contact${String(i).padStart(4, '0')}@example.org`;
        const item: RosterItem = { jid, name: `${WORDS[i % WORDS.length]![0]!.toUpperCase()}${WORDS[i % WORDS.length]!.slice(1)} Person ${i}`, subscription: 'both', approved: true, groups: groups[i % 5] ? [groups[i % 5]!] : [] };
        ROSTER.push(item);
        // Two contacts in three with a picture of their own, each its own hash.
        if (i % 3 !== 2) AVATARS[jid] = { hash: `b19${i.toString(16).padStart(37, '0')}`, data: FACES[i % FACES.length]! };
        if (CHATS.length >= chats) continue;
        const ts = now - (i + 2) * 37 * MINUTE;
        const last: Message = {
            timestamp: ts,
            is_outgoing: i % 4 === 0,
            from_jid: i % 4 === 0 ? 'ann@another.im' : jid,
            edited: false,
            edited_ts: 0,
            retracted: false,
            reply_to_ts: 0,
            reactions: {},
            content: content(i * 3 + 1),
        };
        const entry: ChatEntry = {
            jid,
            name: item.name,
            source: 'roster',
            subscription: 'both',
            groupchat: false,
            autojoin: false,
            last_activity: ts,
            last_message: last,
            unread: i % 9 === 0 ? 1 + (i % 4) : 0,
            unread_mentions: 0,
            approved: true,
            groups: item.groups,
            pinned: 0,
            callable: false,
        };
        CHATS.push(entry);
        HISTORY[jid] = [last];
    }
}
