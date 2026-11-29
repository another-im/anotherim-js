import type { JsonValue } from '../frames.js';
import { toBase64 } from '../bytes.js';
import { ACCOUNT } from './fixtures.js';
import { findMockHandler, mockHandler, mockStartup, type MockContext } from './handlers.js';
import { autoId, normAuto, type Tag, type TagFilter } from '../../state/tag-filter.js';

/*
 * libtacky's sync store and shared items (modules `sync` and `shared`,
 * docs/protocol/sync-0.md), as the mock keeps them: in memory, per account,
 * stamped on a clock that only goes up. Nothing goes anywhere; a "remote"
 * write is what a test or a feature's corner of the mock stages with
 * `mockSyncRemote`. Shared items are kept per (account, JID, key); our own
 * change with `publish`/`retract`, everyone else's are what a feature seeds
 * with `mockSharedSeed`.
 *
 * The app's own values there (state/chat-style.ts, profile-styles.ts,
 * covers.ts) have their fixtures at the end: Ann's (our account's) and
 * Pavel's covers, Nadia's profile style (pink over a garden), and the
 * personal storage a chat style's picture goes to (`file upload`, `keep`,
 * `download`, `read` of its `aesgcm://` URLs), with two knobs for the tests
 * and the smoke screens: `mock.chatStyleNoStorage {on}` (no personal
 * storage: `file upload -personal 1` refused, as libtacky 1.3 does, and the keep too) and
 * `mock.chatStyleRemote {jid?, wallpaper, accent, dim, picture, color,
 * publish}` (another device's write of a chat's style, or of the account's
 * default without `jid`; `publish` 0 or 1 its flip of "Publish appearance").
 */

export interface MockSyncEntry {
    value: string;
    ts: number;
    deleted: boolean;
}

export interface MockSharedItem {
    value: string;
    ts: number;
    audience: string;
    type: string;
    blobs: string[];
}

interface SyncState {
    clock: number;
    /** acc -> "ns\u0000key" -> entry */
    store: Map<string, Map<string, MockSyncEntry>>;
    /** acc -> jid -> key -> item */
    shared: Map<string, Map<string, Map<string, MockSharedItem>>>;
    /** hash -> {data b64, type} */
    blobs: Map<string, { data: string; type: string }>;
    /** A style picture's aesgcm:// URL -> its bytes (b64) and type. */
    pictures: Map<string, { data: string; type: string }>;
    noStorage: boolean;
    seq: number;
    /** Accounts whose move of the older nodes is not done (`mock.syncMoving`): `status` says migrated false. */
    moving: Set<string>;
    /** Accounts whose startup <Synced> is held (`mock.syncHold`) until `mock.syncSynced`. */
    held: Set<string>;
}

function st(ctx: Pick<MockContext, 'state'>): SyncState {
    let s = ctx.state.get('sync') as SyncState | undefined;
    if (!s) {
        s = { clock: Date.now() * 1000, store: new Map(), shared: new Map(), blobs: new Map(), pictures: new Map(), noStorage: false, seq: 0, moving: new Set(), held: new Set() };
        ctx.state.set('sync', s);
    }
    return s;
}

function tick(s: SyncState): number {
    s.clock = Math.max(Date.now() * 1000, s.clock + 1);
    return s.clock;
}

const lc = (j: unknown) => String(j ?? '').toLowerCase();

function accStore(s: SyncState, acc: string): Map<string, MockSyncEntry> {
    let m = s.store.get(lc(acc));
    if (!m) {
        m = new Map();
        s.store.set(lc(acc), m);
    }
    return m;
}

const NS_RE = /^[a-z0-9][a-z0-9.-]{0,63}$/;

function checkNsKey(ns: string, key: string): void {
    if (!NS_RE.test(ns) || ns === 'tacky') throw new Error(`sync: bad namespace "${ns}"`);
    // eslint-disable-next-line no-control-regex
    if (!key || new TextEncoder().encode(key).length > 1024 || /[\u0000-\u001f\u007f]/.test(key)) throw new Error(`sync: bad key "${key}"`);
}

function entryOut(ns: string, key: string, e: MockSyncEntry | undefined): Record<string, JsonValue> {
    const live = !!e && !e.deleted;
    return { ns, key, exists: live, value: live ? e.value : '', ts: e?.ts ?? 0, dev: e ? 1 : 0, deleted: !!e?.deleted };
}

/** Write an entry as if another device had (the store's <Changed> with remote true). */
export function mockSyncRemote(ctx: MockContext, acc: string, ns: string, key: string, value: string | null): void {
    const s = st(ctx);
    const ts = tick(s);
    accStore(s, acc).set(`${ns}\u0000${key}`, { value: value ?? '', ts, deleted: value === null });
    ctx.emit('sync', 'Changed', { acc, ns, key, value: value ?? '', deleted: value === null, ts, remote: true });
}

/** Put an entry in the store before anything reads it (a fixture), told to nobody. */
export function mockSyncSeed(ctx: Pick<MockContext, 'state'>, acc: string, ns: string, key: string, value: string): void {
    const s = st(ctx);
    accStore(s, acc).set(`${ns}\u0000${key}`, { value, ts: tick(s), deleted: false });
}

/** A contact's (or our own) shared item, with its bytes, as a fixture. */
export function mockSharedSeed(
    ctx: Pick<MockContext, 'state'>,
    acc: string,
    jid: string,
    key: string,
    item: { value: string; audience?: string; blobs?: Array<{ hash: string; data: string; type: string }> },
): void {
    seedItem(st(ctx), acc, jid, key, item);
}

function seedItem(s: SyncState, acc: string, jid: string, key: string, item: { value: string; audience?: string; blobs?: Array<{ hash: string; data: string; type: string }> }): void {
    for (const b of item.blobs ?? []) s.blobs.set(b.hash, { data: b.data, type: b.type });
    sharedOf(s, acc, jid).set(key, {
        value: item.value,
        ts: tick(s),
        audience: item.audience ?? 'presence',
        type: 'application/json',
        blobs: (item.blobs ?? []).map((b) => b.hash),
    });
}

function sharedOf(s: SyncState, acc: string, jid: string): Map<string, MockSharedItem> {
    let byJid = s.shared.get(lc(acc));
    if (!byJid) {
        byJid = new Map();
        s.shared.set(lc(acc), byJid);
        seedShared(s, acc);
    }
    let m = byJid.get(lc(jid));
    if (!m) {
        m = new Map();
        byJid.set(lc(jid), m);
    }
    return m;
}

function itemOut(s: SyncState, jid: string, key: string, it: MockSharedItem | undefined): Record<string, JsonValue> {
    if (!it) return { jid, key, exists: false };
    return {
        jid,
        key,
        exists: true,
        value: it.value,
        ts: it.ts,
        type: it.type,
        audience: it.audience,
        blobs: it.blobs.map((hash) => {
            const b = s.blobs.get(hash);
            return { hash, bytes: b ? Math.floor((b.data.length * 3) / 4) : 0, type: b?.type ?? 'application/octet-stream', cached: !!b };
        }),
    };
}

// -- sync ------------------------------------------------------------------

mockHandler('sync.set', (args, ctx) => {
    const ns = String(args.ns ?? '');
    const key = String(args.key ?? '');
    const value = String(args.value ?? '');
    checkNsKey(ns, key);
    if (new TextEncoder().encode(value).length > 16384) throw new Error('sync: the value is too long');
    const s = st(ctx);
    const m = accStore(s, ctx.acc);
    const k = `${ns}\u0000${key}`;
    const had = m.get(k);
    if (had && !had.deleted && had.value === value) return entryOut(ns, key, had);
    const e = { value, ts: tick(s), deleted: false };
    m.set(k, e);
    ctx.emit('sync', 'Changed', { acc: ctx.acc, ns, key, value, deleted: false, ts: e.ts, remote: false });
    return entryOut(ns, key, e);
});

mockHandler('sync.get', (args, ctx) => {
    const ns = String(args.ns ?? '');
    const key = String(args.key ?? '');
    checkNsKey(ns, key);
    return entryOut(ns, key, accStore(st(ctx), ctx.acc).get(`${ns}\u0000${key}`));
});

mockHandler('sync.delete', (args, ctx) => {
    const ns = String(args.ns ?? '');
    const key = String(args.key ?? '');
    checkNsKey(ns, key);
    const s = st(ctx);
    const m = accStore(s, ctx.acc);
    const k = `${ns}\u0000${key}`;
    const had = m.get(k);
    if (!had || had.deleted) return entryOut(ns, key, had);
    const e = { value: '', ts: tick(s), deleted: true };
    m.set(k, e);
    ctx.emit('sync', 'Changed', { acc: ctx.acc, ns, key, value: '', deleted: true, ts: e.ts, remote: false });
    return entryOut(ns, key, e);
});

mockHandler('sync.list', (args, ctx) => {
    const ns = String(args.ns ?? '');
    const prefix = String(args.prefix ?? '');
    const after = String(args.after ?? '');
    const max = Math.max(1, Math.min(500, Number(args.max) || 100));
    const withDeleted = args.deleted === true || args.deleted === 1;
    const rows: Array<Record<string, JsonValue>> = [];
    const keys = [...accStore(st(ctx), ctx.acc)]
        .filter(([k, e]) => k.startsWith(`${ns}\u0000`) && (withDeleted || !e.deleted))
        .map(([k, e]) => [k.slice(ns.length + 1), e] as const)
        .filter(([k]) => k.startsWith(prefix) && (!after || k > after))
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    for (const [k, e] of keys.slice(0, max)) rows.push(entryOut(ns, k, e));
    return { entries: rows, more: keys.length > max, last: rows.length ? String(rows[rows.length - 1]!.key) : '' };
});

mockHandler('sync.status', (_args, ctx) => {
    const m = accStore(st(ctx), ctx.acc);
    let bytes = 0;
    for (const [k, e] of m) bytes += k.length + e.value.length;
    return { state: 'ready', entries: m.size, bytes, max_bytes: 1 << 20, max_entries: 4096, pending: 0, migrated: !st(ctx).moving.has(lc(ctx.acc)) };
});

/**
 * libtacky's one-time move not done yet for the account (`on` 0: done,
 * told by no event): `sync status` says `migrated` false. The smoke
 * screens and the tests stage the first upgraded start with it.
 */
mockHandler('mock.syncMoving', (args, ctx) => {
    const s = st(ctx);
    if (args.on === undefined || !!Number(args.on) || args.on === true) s.moving.add(lc(ctx.acc));
    else s.moving.delete(lc(ctx.acc));
    return null;
});

/**
 * The move done (syncmigrate.tcl): each of `entries` ({key: value}, ns
 * `shared`) put with the old node's stamp, so an entry written here since
 * (newer) keeps its value, as libtacky's last writer wins; `migrated` then,
 * and <Migrated>. Answers the keys put.
 */
mockHandler('mock.syncMove', (args, ctx) => {
    const s = st(ctx);
    const m = accStore(s, ctx.acc);
    const old = Number(args.ts) || 1_000_000;
    const put: string[] = [];
    const entries = (args.entries && typeof args.entries === 'object' && !Array.isArray(args.entries) ? args.entries : {}) as Record<string, JsonValue>;
    for (const [key, value] of Object.entries(entries)) {
        const k = `shared\u0000${key}`;
        const had = m.get(k);
        if (had && had.ts >= old) continue;
        m.set(k, { value: String(value), ts: old, deleted: false });
        put.push(key);
    }
    s.moving.delete(lc(ctx.acc));
    ctx.emit('sync', 'Migrated', { acc: ctx.acc, moved: put.length, deleted: [] });
    return put;
});

mockStartup((ctx) =>
    ctx.later(() => {
        if (!st(ctx).held.has(lc(ctx.acc))) ctx.emit('sync', 'Synced', { acc: ctx.acc });
    }, 20),
);

/** Hold the account's startup <Synced> (a store read from the last run's copy, not in step yet); `mock.syncSynced` tells it. */
mockHandler('mock.syncHold', (_args, ctx) => {
    st(ctx).held.add(lc(ctx.acc));
    return null;
});

mockHandler('mock.syncSynced', (_args, ctx) => {
    st(ctx).held.delete(lc(ctx.acc));
    ctx.emit('sync', 'Synced', { acc: ctx.acc });
    return null;
});

// -- shared ----------------------------------------------------------------

const KEY_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const AUDIENCES = ['open', 'presence', 'roster', 'whitelist'];

mockHandler('shared.put_blob', (args, ctx) => {
    const data = String(args.data ?? '');
    const type = String(args.type ?? 'application/octet-stream');
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/octet-stream'].includes(type)) throw new Error(`shared: type ${type} refused`);
    const bytes = Math.floor((data.replace(/=+$/, '').length * 3) / 4);
    if (bytes > 73_728) throw new Error('shared: the bytes are too large');
    // Not SHA-256 (the mock is synchronous): a stable stand-in of the same shape.
    let h = 0;
    for (let i = 0; i < data.length; i++) h = (Math.imul(h, 31) + data.charCodeAt(i)) | 0;
    const hash = ((h >>> 0).toString(16).padStart(8, '0') + data.length.toString(16)).padEnd(64, '0');
    st(ctx).blobs.set(hash, { data, type });
    return { hash, bytes, type, cached: true };
});

mockHandler('shared.publish', (args, ctx) => {
    const key = String(args.key ?? '');
    if (!KEY_RE.test(key)) throw new Error(`shared: bad key "${key}"`);
    const audience = String(args.audience ?? 'presence');
    if (!AUDIENCES.includes(audience)) throw new Error(`shared: bad audience "${audience}"`);
    const value = String(args.value ?? '');
    if (new TextEncoder().encode(value).length > 16384) throw new Error('shared: the value is too long');
    const s = st(ctx);
    const blobs = Array.isArray(args.blobs) ? args.blobs.map(String).slice(0, 4) : [];
    const it: MockSharedItem = { value, ts: tick(s), audience, type: String(args.type ?? 'application/json'), blobs };
    const jid = lc(ctx.acc);
    sharedOf(s, ctx.acc, jid).set(key, it);
    const out = itemOut(s, jid, key, it);
    ctx.later(() => ctx.emit('shared', 'Update', { acc: ctx.acc, jid, key, item: out, deleted: false }), 10);
    return out;
});

mockHandler('shared.retract', (args, ctx) => {
    const key = String(args.key ?? '');
    const jid = lc(ctx.acc);
    const m = sharedOf(st(ctx), ctx.acc, jid);
    if (m.delete(key)) ctx.later(() => ctx.emit('shared', 'Update', { acc: ctx.acc, jid, key, item: { jid, key, exists: false }, deleted: true }), 10);
    return '';
});

mockHandler('shared.get', (args, ctx) => {
    const jid = lc(args.jid);
    const key = String(args.key ?? '');
    const s = st(ctx);
    return itemOut(s, jid, key, sharedOf(s, ctx.acc, jid).get(key));
});

mockHandler('shared.list', (args, ctx) => {
    const jid = lc(args.jid);
    const s = st(ctx);
    return [...sharedOf(s, ctx.acc, jid)].map(([k, it]) => itemOut(s, jid, k, it));
});

mockHandler('shared.refresh', (args, ctx) => {
    const jid = lc(args.jid);
    const s = st(ctx);
    return [...sharedOf(s, ctx.acc, jid)].map(([k, it]) => itemOut(s, jid, k, it));
});

mockHandler('shared.blob', (args, ctx) => st(ctx).blobs.get(String(args.hash ?? ''))?.data ?? '');

mockHandler('shared.visible', (args, ctx) => {
    const jid = lc(args.jid);
    const s = st(ctx);
    for (const it of sharedOf(s, ctx.acc, jid).values()) {
        for (const hash of it.blobs) if (s.blobs.has(hash)) ctx.later(() => ctx.emit('shared', 'Blob', { acc: ctx.acc, jid, hash }), 20);
    }
});

mockHandler('shared.invisible', () => undefined);

mockHandler('shared.audience', (args) => ({ audience: String(args.audience ?? ''), groups: [], members: [] }));

mockHandler('shared.set_audience', (args) => ({
    audience: String(args.audience ?? ''),
    groups: Array.isArray(args.groups) ? args.groups.map(String) : [],
    members: Array.isArray(args.members) ? args.members.map(String) : [],
}));

// -- the app's fixtures --------------------------------------------------------

const WIDE = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 100" preserveAspectRatio="xMidYMid slice">${body}</svg>`;

/** Hills under a dusk sky (Ann's). */
const DUSK = WIDE(
    '<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2b3a67"/><stop offset="0.6" stop-color="#e46d6d"/><stop offset="1" stop-color="#f5b971"/></linearGradient></defs>' +
        '<rect width="300" height="100" fill="url(#s)"/><circle cx="220" cy="62" r="14" fill="#ffe2a8"/>' +
        '<path d="M0 78 Q60 52 120 72 T240 66 T300 70 V100 H0z" fill="#4a3557"/>' +
        '<path d="M0 88 Q80 70 160 86 T300 82 V100 H0z" fill="#2d2240"/>',
);

/** A lake with pines (Pavel's). */
const LAKE = WIDE(
    '<defs><linearGradient id="w" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#9fd3e6"/><stop offset="1" stop-color="#e9f4f2"/></linearGradient></defs>' +
        '<rect width="300" height="100" fill="url(#w)"/><rect y="62" width="300" height="38" fill="#4f8fa8"/>' +
        '<path d="M0 62 L30 30 L60 62 L80 38 L110 62 L140 26 L175 62 L200 40 L230 62 L260 32 L300 62z" fill="#2f5d50"/>',
);

const b64 = (svg: string) => btoa(svg);

/** The mock's own covers' bytes, for a test or a shot to compare against. */
export const MOCK_COVERS = { [ACCOUNT]: b64(DUSK), 'pavel@another.im': b64(LAKE) };

/** A garden at sunset, tall and colourful (Nadia's): a 100x150 PNG, since someone else's picture is drawn only as a still PNG, JPEG, WebP or GIF. */
const GARDEN_PNG =
    'iVBORw0KGgoAAAANSUhEUgAAAGQAAACWCAIAAACn2roRAAADwElEQVR42u3a2XITRxjF8fNueY28ATY2BmyMVwyYxYABg9n3fd8SyL6S/T6vkDxA7k86JaqCC9s66unRNyOfqt+Nb+Zr/6dHaqkEzr4yETj70kTg3AsTgfPPTQTue2aiFOupicCFJyYC9z82EXjgkYnAgw9NlGI9MBG4eN9E4KF7JgIP3zVRinXHROCR2yYCj94yEbh000TgsRsmSrGumwg8fs1E4ImrJgKXr5goxbpsIvDkJROBpy6aCDx9wUTgynkTpVjnTASeWTUReHbVRODqWROlWGfq8s+fNV48AnhupZhUZ3MFZ0UAz58uo2upjlLjIoAXTlUlZnpf9aERwIsnK8ko1VFxboQUazlfdql3vZbbBbx0Il/FWFVGRwAvH89UsVRH9vQI4JVjOYqU6shbQIQUaylHyVhLbQFePZqjYKy8BUQArx3JUTBW3gIigNcP5ygYK28BEcAbh3pWsFRHxhoipFiLOUqWWmwL8ObBHAVj5S0gAnjrQI6CsfIWEAG8vT9HwVh5C4iQYi3kKBlroS3AO/syFSmVPT0CeHc+X8VSVUZHAO/N5asYq8roCOD92UqyS1WcGyHFmqkqp9RMG4EPpssQM5UaFwF8OFVM11IFZ0UAH+2tS6pT38UjpFiTJgIfT5oIfLLHRODTCROBz8ZNlGLtNhH4fJeJwBc7TQS+HDNRirXDROCrUROBn4yYCPx0u4nA18MmSrGGTAS+2WYi8LNtJnKsnmJ9PmSiFGvYROAXwyYCv9xuohRrxETgVyMmSrFGTQR+PWqiFGuHicBvxkwEfjtmohRrp4nA73aZyLF6ivX9bhOlWOMmAn8YN1GKNWEi8McJE4Fv95goxZo0EfjTpIlSrL0mAn+eGmxTb+dKXQqDkaOKXmL9Mt1GFQNtGG7ToeCv021RU6ANw32wgBRrpuH63Gi9au9Wgv/++G22acIDrQtrErqRHuv/ar/3VcMbdYm1Ntx8HdoSqLdYa8L9MV9FGwPlx9riBj/W3x+tOFb3Rh/qa6yCd6n/par3QtRdGsxYNQ12rKaXqrhs76xyseq7S34MG3EaGthY9d2DmHNWfbFat2fDzlltfDUMO8EPfqxWnIYGLVbXUs3s5Z3lWLmGPv7LsaRM72vcl3+NLbVRLzTwQ1zI0xcca/Pnvznfwa5bat1eiHr+GyVsZ4mD+7Znt2isWm9DwLuh/vw358qR56ya/p/+xOr3Cd6xgt8NNynVz15NOWdt3Z0Ve3R0LMdq3nF3AH9yFPURyr/8cyzHcizHciz7F1nt/CA0o1c7AAAAAElFTkSuQmCC';

/** GARDEN_PNG's SHA-256: hex as a shared blob names it, `sha-256:BASE64` as a chat style's picture does. */
const GARDEN_HEX = '38b6713bf19a7b0823980ad9482a28fe0eac4f880d7ad53e6b08fd869bff8090';
const GARDEN_SHA = 'sha-256:OLZxO/GaewgjmArZSCoo/g6sT4gNetU+awj9hpv/gJA=';

/** A stand-in SHA-256 for a fixture's bytes the mock never checks. */
const fakeHash = (tag: string) => tag.padEnd(64, '0');

/** Every account sees the same world: Ann's and Pavel's covers, Nadia's style, seeded when the account's items are first asked. */
function seedShared(s: SyncState, acc: string): void {
    const cover = (jid: string, svg: string, tag: string, audience: string) => {
        const hash = fakeHash(tag);
        seedItem(s, acc, jid, 'cover', { value: JSON.stringify({ image: hash, width: 300, height: 100 }), audience, blobs: [{ hash, data: b64(svg), type: 'image/svg+xml' }] });
    };
    cover(ACCOUNT, DUSK, 'c0ffee01', 'presence');
    cover('pavel@another.im', LAKE, 'c0ffee02', 'presence');
    seedItem(s, acc, 'nadia@example.org', 'profile-style', {
        value: JSON.stringify({ accent: '#f5a9d0', background: 'image', wallpaper: GARDEN_HEX }),
        audience: 'open',
        blobs: [{ hash: GARDEN_HEX, data: GARDEN_PNG, type: 'image/png' }],
    });
}

/** A key of 44 bytes as XEP-0454 has it: hex in the URL's fragment. */
const KEY_HEX = 'ab'.repeat(44);

function keepPicture(s: SyncState, host: string, data: string, type: string): string {
    const url = `aesgcm://${host}/u/${++s.seq}/wallpaper#${KEY_HEX}`;
    s.pictures.set(url, { data, type });
    return url;
}

/** `file upload` of the page's file at `path`: encrypted to the storage (`personal`), or to the upload service. */
mockHandler('file.upload', (args, ctx) => {
    const bytes = ctx.file?.(String(args.path ?? ''));
    if (!bytes) throw new Error(`${String(args.path ?? '')}: no such file`);
    const s = st(ctx);
    const personal = args.personal === true || args.personal === 1;
    // libtacky 1.3: refused, never a silent transient copy ({TACKY FILE NO_PERSONAL_STORAGE}).
    if (personal && s.noStorage) throw new Error('NO_PERSONAL_STORAGE: the server has no personal storage');
    return keepPicture(s, personal ? 'share.another.im' : 'upload.another.im', toBase64(bytes), 'application/octet-stream');
});

mockHandler('file.keep', (args, ctx) => {
    const s = st(ctx);
    if (s.noStorage) throw new Error('no personal storage advertised by server');
    const was = s.pictures.get(String(args.url ?? ''));
    if (!was) throw new Error('keep: no such url');
    return keepPicture(s, 'share.another.im', was.data, was.type);
});

const downloadBefore = findMockHandler('file.download');
mockHandler('file.download', (args, ctx) => {
    if (st(ctx).pictures.has(String(args.url ?? ''))) return '';
    if (downloadBefore) return downloadBefore(args, ctx);
    throw new Error('unsupported url scheme');
});

const readBefore = findMockHandler('file.read');
mockHandler('file.read', (args, ctx) => {
    const kept = st(ctx).pictures.get(String(args.url ?? ''));
    if (kept) return kept.data;
    if (readBefore) return readBefore(args, ctx);
    throw new Error('file is not on disk');
});

mockHandler('mock.chatStyleNoStorage', (args, ctx) => {
    st(ctx).noStorage = args.on === undefined ? true : !!Number(args.on) || args.on === true;
    return null;
});

mockHandler('mock.chatStyleRemote', (args, ctx) => {
    const jid = String(args.jid ?? '');
    const style: Record<string, JsonValue> = { wallpaper: String(args.wallpaper ?? 'pattern') };
    if (args.accent) style.accent = String(args.accent);
    if (args.dim !== undefined) style.dim = Number(args.dim);
    if (args.color) style.color = String(args.color);
    if (args.picture) {
        style.wallpaper = 'image';
        const url = keepPicture(st(ctx), 'share.another.im', GARDEN_PNG, 'image/png');
        style.image = { url, type: 'image/png', size: 1017, width: 100, height: 150, hash: GARDEN_SHA };
    }
    if (args.publish !== undefined) mockSyncRemote(ctx, ctx.acc, 'shared', 'style-publish', JSON.stringify({ on: !!Number(args.publish) || args.publish === true }));
    mockSyncRemote(ctx, ctx.acc, 'shared', jid ? `chatstyle/${jid}` : 'chatstyle', JSON.stringify(style));
    return null;
});

// -- the workspaces' records (state/tags.ts keeps them in `shared`/`workspaces`) --

/** Default's id: `t` and SHA-1("default")'s first 8 hex digits, the same on every device. */
export const DEFAULT_WORKSPACE = 't7505d64a';

/** The user's workspaces `mock workspaces` adds by name, as tags of before or made in the editor. */
export const WORKSPACE_SAMPLES: Record<string, Tag> = {
    Work: { id: 't0c0ffee0', name: 'Work', filter: { chats: ['tacky@conference.another.im', 'nadia@example.org'], symbol: '⚙', color: 'orange' } },
    'Duck pond': { id: 't0badcafe', name: 'Duck pond', filter: { groups: ['Duck pond'] } },
    Unread: { id: 't0feed001', name: 'Unread', filter: { unread: true, symbol: '✦', color: 'blue' } },
    Groups: { id: 't0feed002', name: 'Groups', filter: { types: ['groups'], symbol: '#', color: 'green' } },
    Family: { id: 't0feed003', name: 'Family', filter: { types: ['people'], domains: ['another.im'], symbol: '♥', color: 'pink' } },
    'All chats': { id: 't0feed004', name: 'All chats', filter: { symbol: '∞', color: 'purple' } },
};

interface MockWsValue {
    workspaces: Array<{ id: string; name: string; filter: TagFilter; ts: number }>;
    removed: Array<{ id: string; ts: number }>;
    gone: Array<{ key: string; ts: number }>;
    [key: string]: unknown;
}

/** The records `acc`'s store holds now (an empty list for none). */
export function mockWorkspaces(ctx: Pick<MockContext, 'state'>, acc: string): MockWsValue {
    const e = accStore(st(ctx), acc).get(`shared\u0000workspaces`);
    let v: Partial<MockWsValue> = {};
    if (e && !e.deleted) {
        try {
            v = JSON.parse(e.value) as Partial<MockWsValue>;
        } catch {
            // Not JSON: an empty list.
        }
    }
    return { ...v, workspaces: v.workspaces ?? [], removed: v.removed ?? [], gone: v.gone ?? [] };
}

/** Write `acc`'s records as another device would (told as a remote <Changed>). */
export function mockWriteWorkspaces(ctx: MockContext, acc: string, v: MockWsValue): void {
    mockSyncRemote(ctx, acc, 'shared', 'workspaces', JSON.stringify(v));
}

/** Add the named sample workspaces (all of them without `names`), each once, as another device's list. */
mockHandler('mock.workspaces', (args, ctx) => {
    const names = Array.isArray(args.names) ? args.names.map(String) : Object.keys(WORKSPACE_SAMPLES);
    const v = mockWorkspaces(ctx, ctx.acc);
    for (const n of names) {
        const w = WORKSPACE_SAMPLES[n];
        if (w && !v.workspaces.some((x) => x.id === w.id)) v.workspaces.push({ ...structuredClone(w), ts: tick(st(ctx)) });
    }
    mockWriteWorkspaces(ctx, ctx.acc, v);
    return null;
});

/**
 * A workspace a version before 1.3.0-rc7 made by itself, come with that
 * device's list: `auto` (`room <acc> <room>`, `account <acc>`), `name`,
 * `filter`, its id SHA-1 of the key as `tags ensure` made it. Answers the
 * id; nothing when the key is gone (an older device's ensure refused it).
 */
mockHandler('mock.olderWorkspace', (args, ctx) => {
    const auto = normAuto(args.auto);
    const v = mockWorkspaces(ctx, ctx.acc);
    if (!auto || auto === 'default' || v.gone.some((g) => g.key === auto)) return '';
    const given = (args.filter && typeof args.filter === 'object' && !Array.isArray(args.filter) ? args.filter : {}) as TagFilter;
    const id = autoId(auto);
    v.workspaces = v.workspaces.filter((w) => w.id !== id);
    v.workspaces.push({ id, name: String(args.name ?? auto), filter: { ...given, auto }, ts: tick(st(ctx)) });
    mockWriteWorkspaces(ctx, ctx.acc, v);
    return id;
});

/** A newer list from another own device: `tag` ({id, name, filter}) put in the list, replacing the one of its id, freshly stamped. */
mockHandler('mock.remoteWorkspace', (args, ctx) => {
    const tag = args.tag as unknown as Tag;
    const v = mockWorkspaces(ctx, ctx.acc);
    const rec = { id: tag.id, name: tag.name, filter: tag.filter, ts: tick(st(ctx)) };
    const at = v.workspaces.findIndex((x) => x.id === tag.id);
    if (at < 0) v.workspaces.push(rec);
    else v.workspaces[at] = rec;
    mockWriteWorkspaces(ctx, ctx.acc, v);
    return null;
});

/** A shared item as a fixture (`jid`, `key`, `value`, `audience`, `blobs` [{hash, data, type}]), told to nobody: what a test stages. */
mockHandler('mock.sharedSeed', (args, ctx) => {
    const blobs = Array.isArray(args.blobs) ? (args.blobs as Array<Record<string, JsonValue>>).map((b) => ({ hash: String(b.hash), data: String(b.data), type: String(b.type) })) : [];
    seedItem(st(ctx), ctx.acc, String(args.jid ?? ctx.acc), String(args.key ?? ''), {
        value: String(args.value ?? ''),
        ...(args.audience ? { audience: String(args.audience) } : {}),
        blobs,
    });
    return null;
});

/** Another device's write of a `shared` entry (`value` null deletes it): what a test stages. */
mockHandler('mock.syncRemote', (args, ctx) => {
    mockSyncRemote(ctx, ctx.acc, String(args.ns ?? 'shared'), String(args.key ?? ''), args.value === null || args.value === undefined ? null : String(args.value));
    return null;
});
