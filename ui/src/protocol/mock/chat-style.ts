import type { Args, JsonValue } from '../frames.js';
import { toBase64, fromBase64 } from '../bytes.js';
import type { ChatEntry, ChatStyle } from '../model.js';
import { ART } from './showcase-art.js';
import { findMockHandler, mockHandler, type MockContext } from './handlers.js';

/*
 * A chat's style as libtacky keeps it (`chats set_style`,
 * `clear_style`, `style`, `styles`; https://ns.another.im/chatstyle/0): one map per
 * account, the account's default under no JID, a chat's on its row as
 * `style` with a `chatlist <Item>`. A picture handed over by path is "kept
 * in the storage" and "fetched" at once: the row's `image.path` names a
 * file `file read -path` answers. Two knobs for the tests and the smoke
 * screens: `mock.chatStyleNoStorage {on}` (no personal storage: the picture
 * is refused with "no personal storage", the rest applied, as libtacky
 * does) and `mock.chatStyleRemote {jid?, wallpaper, accent, picture, color, publish}` (a
 * change from another device: the `<ChatStyles>` list and the row; `publish`
 * 0 or 1 its flip of the flag, absent the flag left as it is).
 *
 * "Publish appearance" is its own synced item in libtacky
 * (https://ns.another.im/style-publish/0): kept apart here too, shown as
 * `publish` on the account's default, left by `clear_style`.
 */

type Store = {
    styles: Map<string, Map<string, ChatStyle>>;
    publish: Set<string>;
    pictures: Map<string, Uint8Array>;
    noStorage: boolean;
    atRest: boolean;
    seq: number;
};

function store(ctx: MockContext): Store {
    let s = ctx.state.get('chatstyle') as Store | undefined;
    if (!s) {
        s = { styles: new Map(), publish: new Set(), pictures: new Map(), noStorage: false, atRest: false, seq: 0 };
        ctx.state.set('chatstyle', s);
    }
    return s;
}

function styles(ctx: MockContext): Map<string, ChatStyle> {
    const s = store(ctx);
    let m = s.styles.get(ctx.acc);
    if (!m) {
        m = new Map();
        s.styles.set(ctx.acc, m);
    }
    return m;
}

/** The row a style key names: a room's without its `?join`. */
function rowOf(ctx: MockContext, key: string): ChatEntry | undefined {
    const jid = key.endsWith('?join') ? key.slice(0, -5) : key;
    return ctx.chats.find((c) => c.jid === jid && (!c.acc || c.acc === ctx.acc));
}

/** The entry of `key` as libtacky shows it: the default with the publish flag when on; undefined for none. */
function entry(ctx: MockContext, key: string): ChatStyle | undefined {
    const st = styles(ctx).get(key);
    if (key || !store(ctx).publish.has(ctx.acc)) return st;
    return { ...(st ?? {}), publish: true };
}

function list(ctx: MockContext): JsonValue {
    const keys = [...styles(ctx).keys()];
    if (store(ctx).publish.has(ctx.acc) && !keys.includes('')) keys.unshift('');
    return keys.map((jid) => (jid ? { jid, ...entry(ctx, jid) } : { ...entry(ctx, jid) })) as unknown as JsonValue;
}

/** The row again with its style, as chatlist.tcl re-emits it. */
function touch(ctx: MockContext, key: string): void {
    if (!key) return;
    const row = rowOf(ctx, key);
    if (!row) return;
    const st = styles(ctx).get(key);
    if (st) row.style = st;
    else delete row.style;
    ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: row as unknown as JsonValue });
}

/** A picture "uploaded and fetched": kept under a path of the store's, its reference beside it. */
function keep(ctx: MockContext, bytes: Uint8Array, type: string): ChatStyle['image'] {
    const s = store(ctx);
    const n = ++s.seq;
    const url = `aesgcm://storage.another.im/u/${n}#00`;
    if (s.atRest) {
        // The file store keeps it encrypted at rest: no path, `file read` by url.
        s.pictures.set(url, bytes);
        return { url, type, size: bytes.length, hash: `sha-256:mock${n}`, path: '', encrypted: true };
    }
    const path = `/files/chatstyle-${n}`;
    s.pictures.set(path, bytes);
    return { url, type, size: bytes.length, hash: `sha-256:mock${n}`, path };
}

function setStyle(args: Args, ctx: MockContext): void {
    const key = String(args.jid ?? '');
    const m = styles(ctx);
    const had = m.get(key) ?? {};
    const next: ChatStyle = { ...had };
    if (args.wallpaper !== undefined) next.wallpaper = String(args.wallpaper);
    if (args.accent !== undefined) {
        if (String(args.accent)) next.accent = String(args.accent);
        else delete next.accent;
    }
    if (args.dim !== undefined) next.dim = Number(args.dim);
    if (args.blur !== undefined) next.blur = Number(args.blur);
    // The account's colour, on the default only (libtacky refuses it on a chat).
    if (args.color !== undefined) {
        if (key) throw new Error("color is the account's, not a chat's: give no -jid");
        if (String(args.color)) next.color = String(args.color).toLowerCase();
        else delete next.color;
    }
    // Its name among the accounts, likewise.
    if (args.label !== undefined) {
        if (key) throw new Error("label is the account's, not a chat's: give no -jid");
        const v = String(args.label).replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
        if (v.length > 64) throw new Error('the label is at most 64 characters');
        if (v) next.label = v;
        else delete next.label;
    }
    // Whether the appearance is published, on the default only: its own item.
    let publish: boolean | null = null;
    if (args.publish !== undefined) {
        if (key) throw new Error("publish is the account's, not a chat's: give no -jid");
        publish = !!Number(args.publish) || args.publish === true;
    }
    // Which look a chat draws, on a chat only; a room has no "theirs" (an entry with only the look is kept).
    if (args.look !== undefined) {
        const look = String(args.look);
        if (!key) throw new Error("look is a chat's, not the account's: give -jid");
        if (look && !['theirs', 'default', 'own'].includes(look)) throw new Error(`look must be theirs, default or own, not "${look}"`);
        if (look === 'theirs' && (key.endsWith('?join') || key.includes('/'))) throw new Error('a room has no published look: theirs is for a one-to-one chat');
        if (look) next.look = look;
        else delete next.look;
    }
    if (next.wallpaper === 'none') delete next.image;
    let refused = '';
    if (args.image !== undefined && args.wallpaper !== undefined && String(args.wallpaper) !== 'image') throw new Error('image needs the wallpaper image');
    if (args.image !== undefined) {
        const bytes = ctx.file?.(String(args.image));
        if (!bytes) throw new Error(`${String(args.image)}: no such file`);
        if (store(ctx).noStorage) {
            refused = 'no personal storage';
            if (next.wallpaper === 'image' && !next.image) next.wallpaper = 'pattern';
        } else next.image = keep(ctx, bytes, 'image/jpeg');
    }
    if (publish !== null) {
        if (publish) store(ctx).publish.add(ctx.acc);
        else store(ctx).publish.delete(ctx.acc);
    }
    delete next.publish;
    if (Object.keys(next).length) m.set(key, next);
    else m.delete(key);
    touch(ctx, key);
    // The rest applied and synced; the picture's refusal said after it, as libtacky does.
    if (refused) throw new Error(refused);
}

mockHandler('chats.set_style', (args, ctx) => {
    setStyle(args, ctx);
    return null;
});

mockHandler('chats.clear_style', (args, ctx) => {
    const key = String(args.jid ?? '');
    styles(ctx).delete(key);
    touch(ctx, key);
    return null;
});

mockHandler('chats.style', (args, ctx) => (entry(ctx, String(args.jid ?? '')) ?? null) as unknown as JsonValue);
mockHandler('chats.styles', (_args, ctx) => list(ctx));

// The file store keeps pictures encrypted at rest (libtacky's default): rows carry `encrypted` and no path.
mockHandler('mock.chatStyleAtRest', (args, ctx) => {
    store(ctx).atRest = args.on === undefined ? true : !!Number(args.on) || args.on === true;
    return null;
});

mockHandler('mock.chatStyleNoStorage', (args, ctx) => {
    store(ctx).noStorage = args.on === undefined ? true : !!Number(args.on) || args.on === true;
    return null;
});

// Another device of the account set a style: the whole list as `<ChatStyles>`, then the row.
mockHandler('mock.chatStyleRemote', (args, ctx) => {
    const key = String(args.jid ?? '');
    const st: ChatStyle = { wallpaper: String(args.wallpaper ?? 'pattern') };
    if (args.accent) st.accent = String(args.accent);
    if (args.dim !== undefined) st.dim = Number(args.dim);
    // The account's default: its accent, as another device left it; "Publish appearance" when it flipped it.
    if (args.color) st.color = String(args.color);
    if (args.publish !== undefined) {
        if (Number(args.publish) || args.publish === true) store(ctx).publish.add(ctx.acc);
        else store(ctx).publish.delete(ctx.acc);
    }
    if (args.picture) {
        st.wallpaper = 'image';
        st.image = keep(ctx, fromBase64(ART.sea), 'image/svg+xml');
    }
    styles(ctx).set(key, st);
    ctx.emit('chats', 'ChatStyles', { acc: ctx.acc, styles: list(ctx) });
    touch(ctx, key);
    return null;
});

// `file read -path` of a kept picture; anything else as before.
const before = findMockHandler('file.read');
mockHandler('file.read', (args, ctx) => {
    const bytes = store(ctx).pictures.get(String(args.path ?? '')) ?? store(ctx).pictures.get(String(args.url ?? ''));
    if (bytes) return toBase64(bytes);
    if (before) return before(args, ctx);
    throw new Error('file is not on disk');
});
