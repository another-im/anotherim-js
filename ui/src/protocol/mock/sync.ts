import type { JsonValue } from '../frames.js';
import { mockHandler, mockStartup, type MockContext } from './handlers.js';

/*
 * libtacky's sync store and shared items (modules `sync` and `shared`,
 * docs/protocol/sync-0.md), as the mock keeps them: in memory, per account,
 * stamped on a clock that only goes up. Nothing goes anywhere; a "remote"
 * write is what a test or a feature's corner of the mock stages with
 * `mockSyncRemote`. Shared items are kept per (account, JID, key); our own
 * change with `publish`/`retract`, everyone else's are what a feature seeds
 * with `mockSharedSeed`.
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
}

function st(ctx: Pick<MockContext, 'state'>): SyncState {
    let s = ctx.state.get('sync') as SyncState | undefined;
    if (!s) {
        s = { clock: Date.now() * 1000, store: new Map(), shared: new Map(), blobs: new Map() };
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
    const s = st(ctx);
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
    return { state: 'ready', entries: m.size, bytes, max_bytes: 1 << 20, max_entries: 4096, pending: 0, migrated: true };
});

mockStartup((ctx) => ctx.later(() => ctx.emit('sync', 'Synced', { acc: ctx.acc }), 20));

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
