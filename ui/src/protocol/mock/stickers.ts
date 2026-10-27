import type { JsonValue } from '../frames.js';
import type { Sticker, StickerPack } from '../generated/api.js';
import type { Message } from '../model.js';
import { attachment, nowUs } from './fixtures.js';
import { mockHandler, mockStartup, type MockContext } from './handlers.js';
import { CACHE } from '../../state/attachments.js';

/*
 * XEP-0449 stickers as libtacky's `stickers` module keeps them: the
 * account's own packs, the server's public catalogue (three packs on
 * pubsub.another.im's urn:xmpp:stickers:0 node, the first of them held),
 * and Mira's own pack on her node, whose first sticker she sends (`mock
 * sticker`, and a few seconds into a scripted run), named by its URI. The
 * pictures are round faces drawn on a canvas, at https URLs of a host that
 * does not exist, put into the attachments' cache when the mock connects:
 * `make dev` and the WebKitGTK smoke draw them from there, the way a
 * picture fetched before is drawn, with nothing fetched. Where there is no
 * canvas or no cache (the unit tests) they are URLs and nothing more.
 */

const CATALOGUE = 'pubsub.another.im';
const NODE = 'urn:xmpp:stickers:0';
const HUES = ['#f6c344', '#f29b54', '#7cc47f', '#6fa8f5', '#c58af0', '#f07c9a', '#5fd0c5', '#e0e0e0'];
/** Mira's own pack, on her node; the sticker she sent is its first. */
const MIRA_PACK = 'MiraPondFriends000000cc';

function packUri(jid: string, id: string): string {
    return `xmpp:${jid}?pubsub;action=retrieve;node=${NODE};item=${encodeURIComponent(id)}`;
}

/** The pictures drawn, by URL, as `data:` URLs: what `prime` puts in the cache. */
const drawn = new Map<string, string>();

/** A round face in `color`, its mouth by `mood`: 96 pixels of PNG, at `url`. */
function face(color: string, mood: number, url: string): string {
    if (drawn.has(url)) return url;
    try {
        const c = document.createElement('canvas');
        c.width = 96;
        c.height = 96;
        const g = c.getContext('2d');
        if (!g) return url;
        g.fillStyle = color;
        g.beginPath();
        g.arc(48, 50, 40, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = '#1b1b1b';
        g.beginPath();
        g.arc(34, 42, 5, 0, Math.PI * 2);
        g.arc(62, 42, 5, 0, Math.PI * 2);
        g.fill();
        g.strokeStyle = '#1b1b1b';
        g.lineWidth = 4;
        g.lineCap = 'round';
        g.beginPath();
        if (mood === 0) g.arc(48, 56, 16, 0.15 * Math.PI, 0.85 * Math.PI);
        else if (mood === 1) g.arc(48, 80, 16, 1.2 * Math.PI, 1.8 * Math.PI);
        else if (mood === 2) {
            g.moveTo(34, 68);
            g.lineTo(62, 68);
        } else g.arc(48, 66, 8, 0, Math.PI * 2);
        g.stroke();
        const data = c.toDataURL('image/png');
        if (data.startsWith('data:image/png;base64,')) drawn.set(url, data);
    } catch {
        // No canvas: the URL alone.
    }
    return url;
}

/**
 * A face drawn for another feature's mock (the custom emoji, mock/ephemeral.ts):
 * its URL, its picture put into the cache with the stickers' (`mockPrime`).
 */
export function mockFace(url: string, hue: number, mood: number): string {
    return face(HUES[hue % HUES.length]!, mood, url);
}

/** The pictures into the attachments' cache, where a fetch looks first (state/attachments.ts). */
export function mockPrime(): Promise<void> {
    return prime();
}

/** The pictures into the attachments' cache, where a fetch looks first (state/attachments.ts). */
async function prime(): Promise<void> {
    if (typeof caches === 'undefined' || !drawn.size) return;
    try {
        const cache = await caches.open(CACHE);
        for (const [url, data] of drawn) {
            const bytes = Uint8Array.from(atob(data.slice(data.indexOf(',') + 1)), (ch) => ch.charCodeAt(0));
            await cache.put(url, new Response(bytes, { headers: { 'Content-Type': 'image/png' } }));
        }
    } catch {
        // A private window: the pictures stay placeholders.
    }
}


/** A pack whose pictures are at `host`: our own server's for the catalogue's and ours, Mira's for hers (a contact on another server). */
function pack(id: string, name: string, summary: string, color: (i: number) => string, names: string[][], host = 'stickers.mock.another.im'): StickerPack {
    const stickers: Sticker[] = names.map(([desc, ...suggest], i) => {
        const sid = `${id}-${i}`;
        return {
            id: sid,
            hash: `sha-256:${sid}`,
            mime: 'image/png',
            name: desc,
            suggest,
            url: face(color(i), i % 4, `https://${host}/${encodeURIComponent(sid)}.png`),
            width: 96,
            height: 96,
            size: 2048,
        };
    });
    return { id, name, summary, stickers };
}

interface StickerState {
    held: StickerPack[];
    catalogue: StickerPack[];
    elsewhere: StickerPack[];
}

function world(ctx: MockContext): StickerState {
    let s = ctx.state.get('stickers') as StickerState | undefined;
    if (!s) {
        const signs = pack('EpRv28DHHzFrE4zd+xaNpVb4', 'Signs', 'Yes, no and later', (i) => HUES[(i + 3) % HUES.length]!, [
            ['\u{1f44d}', 'yes', '+1'],
            ['\u{1f44e}', 'no', '-1'],
            ['\u{1f610}', 'later', 'meh'],
            ['\u{1f62e}', 'wow'],
            ['\u{1f642}', 'ok'],
        ]);
        s = {
            catalogue: [
                signs,
                pack('Ducks0pondRegulars00aaa', 'Ducks', "The pond's regulars, every morning", (i) => HUES[i % HUES.length]!, [
                    ['\u{1f986}', 'duck', 'hello'],
                    ['\u{1f60a}', 'happy'],
                    ['\u{1f622}', 'sad'],
                    ['\u{1f610}', 'neutral'],
                    ['\u{1f62e}', 'surprised'],
                    ['\u{1f973}', 'party'],
                    ['\u{1f634}', 'sleep', 'night'],
                ]),
                pack('CatsDoingCatThings000bb', 'Cats', 'Telegram sticker set cats_doing_things', (i) => HUES[(i + 5) % HUES.length]!, [
                    ['\u{1f431}', 'cat', 'hello'],
                    ['\u{1f63e}', 'grumpy'],
                    ['\u{1f63a}', 'happy'],
                    ['\u{1f640}', 'shock'],
                    ['\u{1f63b}', 'love'],
                    ['\u{1f63c}', 'smug'],
                ]),
            ],
            held: [signs],
            elsewhere: [
                pack(MIRA_PACK, 'Pond friends', 'Drawn by Mira', (i) => HUES[(i + 1) % HUES.length]!, [
                    ['\u{1f438}', 'frog'],
                    ['\u{1f41f}', 'fish'],
                    ['\u{1f422}', 'turtle'],
                    ['\u{1f99f}', 'mosquito'],
                ], 'stickers.example.org'),
            ],
        };
        ctx.state.set('stickers', s);
    }
    return s;
}

function itemOf(uri: string): string {
    const m = /[;?]item=([^;&]*)/.exec(uri);
    return m ? decodeURIComponent(m[1]!) : '';
}

function find(s: StickerState, uri: string): StickerPack | undefined {
    const id = itemOf(uri);
    return [...s.held, ...s.catalogue, ...s.elsewhere].find((p) => p.id === id);
}

function shown(s: StickerState, p: StickerPack, uri: string): JsonValue {
    return { ...p, uri, held: s.held.some((h) => h.id === p.id) } as unknown as JsonValue;
}

function changed(ctx: MockContext): void {
    ctx.emit('stickers', 'PacksChanged', { acc: ctx.acc });
}

mockHandler('stickers.packs', (_args, ctx) => {
    const s = world(ctx);
    return s.held.map((p) => shown(s, p, packUri(ctx.acc, p.id)));
});

mockHandler('stickers.catalogue', (_args, ctx) => {
    const s = world(ctx);
    return s.catalogue.map((p) => shown(s, p, packUri(CATALOGUE, p.id)));
});

mockHandler('stickers.fetch_pack', (args, ctx) => {
    const s = world(ctx);
    const uri = String(args.uri ?? '');
    const p = find(s, uri);
    if (!p) throw new Error('item-not-found');
    return shown(s, p, uri);
});

mockHandler('stickers.import_pack', (args, ctx) => {
    const s = world(ctx);
    const p = find(s, String(args.uri ?? ''));
    if (!p) throw new Error('item-not-found');
    if (!s.held.some((h) => h.id === p.id)) s.held.push(p);
    changed(ctx);
    return p.id;
});

mockHandler('stickers.remove_pack', (args, ctx) => {
    const s = world(ctx);
    const id = String(args.id ?? '');
    if (!s.held.some((p) => p.id === id)) throw new Error('no such pack');
    s.held = s.held.filter((p) => p.id !== id);
    changed(ctx);
    return '';
});

mockHandler('stickers.add', (args, ctx) => {
    const s = world(ctx);
    const url = String(args.url ?? '') || 'https://stickers.mock.another.im/added.png';
    let mine = s.held.find((p) => p.name === 'My stickers');
    if (!mine) {
        mine = { id: `mine-${nowUs()}`, name: 'My stickers', summary: '', stickers: [] };
        s.held.push(mine);
    }
    const id = `added-${nowUs()}`;
    mine.stickers.push({ id, hash: `sha-256:${id}`, mime: 'image/png', name: String(args.name ?? '') || 'sticker', url });
    changed(ctx);
    return id;
});

mockHandler('stickers.create_pack', (args, ctx) => {
    const s = world(ctx);
    const files = Array.isArray(args.files) ? (args.files as Array<Record<string, JsonValue>>) : [];
    if (!files.length) throw new Error('create_pack: give -files');
    const id = `made-${nowUs()}`;
    const p = pack(id, String(args.name ?? ''), String(args.summary ?? ''), (i) => HUES[(i + 2) % HUES.length]!, files.map((f) => [String(f.name ?? '') || String(f.path ?? '').replace(/^.*\//, '').replace(/\.[^.]*$/, '')]));
    s.held.push(p);
    void prime().then(() => changed(ctx));
    return id;
});

mockHandler('stickers.send', (args, ctx) => {
    const s = world(ctx);
    const p = s.held.find((x) => x.id === String(args.pack_id ?? ''));
    const st = p?.stickers.find((x) => x.id === String(args.sticker_id ?? ''));
    if (!p || !st) throw new Error('no such sticker');
    const jid = String(args.jid ?? '').replace(/\?join$/, '');
    const timestamp = nowUs();
    const row: Message = {
        timestamp,
        is_outgoing: true,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        server_status: '',
        own_id: `own-${timestamp}`,
        // The mock's chats are OMEMO ones, and a sticker rides inside the envelope there.
        encryption: 'omemo',
        omemo_profiles: ['v2'],
        sticker: true,
        sticker_pack: p.id,
        sticker_pack_uri: packUri(ctx.acc, p.id),
        content: { type: 'media', caption: st.name ?? '', attachments: [attachment({ url: st.url ?? '', type: 'image', name: 'sticker.png', mime: st.mime, width: 96, height: 96 })] },
    };
    (ctx.history[jid] ??= []).push(row);
    ctx.emit('message', 'New', { acc: ctx.acc, jid, message: row as unknown as JsonValue });
    return timestamp;
});

/** Mira sends the first sticker of her own pack, named by its URI on her node. */
function miraSends(ctx: MockContext): void {
    const p = world(ctx).elsewhere[0]!;
    const st = p.stickers[0]!;
    const jid = 'mira@example.org';
    const row: Message = {
        timestamp: nowUs(),
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        nick: 'Mira',
        from_jid: jid,
        encryption: 'omemo',
        omemo_profiles: ['v2'],
        sticker: true,
        sticker_pack: p.id,
        sticker_pack_uri: packUri(jid, p.id),
        content: { type: 'media', caption: st.name ?? '', attachments: [attachment({ url: st.url ?? '', type: 'image', name: 'frog.png', mime: st.mime, size: 2048, width: 96, height: 96 })] },
    };
    (ctx.history[jid] ??= []).push(row);
    ctx.emit('message', 'New', { acc: ctx.acc, jid, message: row as unknown as JsonValue });
}

mockHandler('mock.sticker', (_args, ctx) => {
    miraSends(ctx);
    return null;
});

mockStartup((ctx) => {
    world(ctx);
    void prime();
    if (ctx.scripted) ctx.later(() => miraSends(ctx), 6000);
});
