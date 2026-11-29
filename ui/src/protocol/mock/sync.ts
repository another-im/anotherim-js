import type { JsonValue } from '../frames.js';
import { mockHandler, mockStartup, type MockContext } from './handlers.js';
import { autoId, normAuto, type Tag, type TagFilter } from '../../state/tag-filter.js';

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

/** Another device's write of a `shared` entry (`value` null deletes it): what a test stages. */
mockHandler('mock.syncRemote', (args, ctx) => {
    mockSyncRemote(ctx, ctx.acc, String(args.ns ?? 'shared'), String(args.key ?? ''), args.value === null || args.value === undefined ? null : String(args.value));
    return null;
});
