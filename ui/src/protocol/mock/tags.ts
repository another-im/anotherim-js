import type { JsonValue } from '../frames.js';
import type { Tag, TagFilter } from '../generated/api.js';
import type { ChatEntry } from '../model.js';
import { tagMatches } from '../../state/tag-filter.js';
import { nowUs } from './fixtures.js';
import { findMockHandler, mockHandler, type MockContext } from './handlers.js';
import { wireBool } from '../coerce.js';

/*
 * The chat list's tags (libtacky's tags.tcl), which the app draws as
 * workspaces, kept in memory: the three built-in ones (not drawn) and the
 * user's, none at first; the first `workspaces` verb makes Default (as
 * tags.tcl has it since 1.3.0-rc5: every chat, first, in front, the last
 * one never removed), and `mock workspaces` adds the samples a screen asks
 * for (WORKSPACE_SAMPLES). Every change is announced as `tags <Changed>`
 * with the whole list and the active id, as the backend does.
 */

const BUILTIN: readonly Tag[] = [
    { id: 'all', name: 'All chats', filter: {}, builtin: true },
    { id: 'unread', name: 'Unread', filter: { unread: true }, builtin: true },
    { id: 'groupchats', name: 'Group chats', filter: { kind: 'muc' }, builtin: true },
];

interface TagsState {
    custom: Tag[];
    active: string;
    /** The auto keys removed or dismissed (tags.tcl's Gone). */
    gone: string[];
    /** A host of workspaces came (tags.tcl's Floor): Default made, the last workspace kept. */
    floor: boolean;
    /** The Workspaces switch (tags.tcl's Switch, libtacky 1.3.0-rc7): null until a device sets it. */
    switch: boolean | null;
}

/** Default's id, tags.tcl's: `t` and SHA-1(`default`)'s first 8 hex digits. */
export const DEFAULT_WORKSPACE = 't7505d64a';

/** tags.tcl EnsureDefault: Default made when there is none and `migrate`, or the list is empty, while the floor holds. */
function ensureDefault(ctx: MockContext, s: TagsState, migrate: boolean): void {
    if (!s.floor || (!migrate && s.custom.length)) return;
    if (s.custom.some((x) => (x.filter as Record<string, unknown>).auto === 'default' || x.id === DEFAULT_WORKSPACE)) return;
    s.custom.unshift({ id: DEFAULT_WORKSPACE, name: 'Chats', filter: { auto: 'default' } as TagFilter, builtin: false });
    if (s.active === 'all' || !find(s, s.active)) s.active = DEFAULT_WORKSPACE;
    announce(ctx, s);
}

/**
 * tags.tcl UserMade: a workspace the user made as one -- a colour or a
 * symbol (0.8's tags have neither), no `auto` (not Default, not an older
 * version's own) and not an older one `migrate` made ordinary (its id a
 * gone key's).
 */
function userMade(s: TagsState): boolean {
    const older = new Set(s.gone.map(keyId));
    return s.custom.some((x) => {
        const f = x.filter as Record<string, unknown>;
        return !f.auto && !older.has(x.id) && (!!f.color || !!f.symbol);
    });
}

/** tags.tcl Enabled: the switch as set, else on while the user has a workspace. */
function enabled(s: TagsState): boolean {
    return s.switch ?? userMade(s);
}

/** An older version's own workspace's key (`room …`, `account …`), '' for any other. */
function olderKey(tag: Tag): string {
    const auto = (tag.filter as Record<string, unknown>).auto;
    return typeof auto === 'string' && (auto.startsWith('room ') || auto.startsWith('account ')) ? auto : '';
}

/** tags.tcl ActiveId's fallback: the first workspace on the floor, else `all`. */
function fallback(s: TagsState): string {
    return s.floor && s.custom[0] ? s.custom[0].id : 'all';
}

function held(ctx: MockContext): TagsState {
    let s = ctx.state.get('tags') as TagsState | undefined;
    if (!s) {
        s = {
            custom: [],
            active: 'all',
            gone: [],
            floor: false,
            switch: null,
        };
        ctx.state.set('tags', s);
    }
    return s;
}

function all(s: TagsState): Tag[] {
    return [...BUILTIN, ...s.custom];
}

function find(s: TagsState, id: string): Tag | undefined {
    return all(s).find((tag) => tag.id === id);
}

function announce(ctx: MockContext, s: TagsState): void {
    ctx.emit('tags', 'Changed', { tags: all(s) as unknown as JsonValue, active: s.active });
    // The successor's name, told with it (libtacky 1.3.0-rc1).
    ctx.emit('workspaces', 'Changed', { tags: all(s) as unknown as JsonValue, active: s.active });
}

function idArg(method: string, raw: unknown): string {
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (!id) throw new Error(`tags ${method} needs -id`);
    return id;
}

function builtinRefused(id: string): never {
    throw new Error(`a built-in tag cannot be changed: ${id}`);
}

mockHandler('tags.list', (_args, ctx) => all(held(ctx)) as unknown as JsonValue);

mockHandler('tags.active', (_args, ctx) => {
    const s = held(ctx);
    return find(s, s.active) ? s.active : fallback(s);
});

mockHandler('tags.select', (args, ctx) => {
    const s = held(ctx);
    const id = idArg('select', args.id);
    if (!find(s, id)) throw new Error(`no such tag: ${id}`);
    s.active = id;
    announce(ctx, s);
    return '';
});

/** tags.tcl's FILTER_KEYS: the criteria a host may send. */
const FILTER_KEYS = [
    'accounts', 'bot', 'channel', 'chat_accounts', 'chats', 'exclude', 'exclude_accounts', 'groups', 'jid', 'kind', 'muted', 'unread',
    // The workspace keys (libtacky 1.3.0-rc1).
    'auto', 'color', 'domains', 'notify', 'skip_accounts', 'skip_domains', 'skip_types', 'symbol', 'types',
    // A workspace's own pins (1.3.0-rc1), the pin verbs' alone.
    'pins',
    // A workspace's category rules (1.3.0-rc4).
    'room_categories',
    // A workspace's appearance (1.3.0, tags-0.md §3d).
    'theme', 'accent', 'shape', 'wallpaper',
    // A workspace's description (1.3.0-rc7, tags-0.md §3e).
    'description',
];
const TYPES = ['people', 'bots', 'groups', 'channels', 'rooms', 'secret'];
const COLORS = ['blue', 'green', 'teal', 'purple', 'pink', 'red', 'orange', 'grey'];
const NOTIFY = ['all', 'mentions', 'none'];

/** tags.tcl's Normalize (strict) for the workspace keys: lists lowercased and unique, a word it does not know refused. */
function workspaceKeys(f: Record<string, unknown>): void {
    const list = (v: unknown) => [...new Set((Array.isArray(v) ? v : String(v ?? '').split(/\s+/)).map((x) => String(x).trim().toLowerCase().replace(/^@/, '')).filter(Boolean))];
    for (const key of ['skip_accounts', 'types', 'skip_types', 'domains', 'skip_domains']) {
        if (!(key in f)) continue;
        const v = list(f[key]);
        if (key.endsWith('types')) for (const w of v) if (!TYPES.includes(w)) throw new Error(`tags set: ${key} takes ${TYPES.join(', ')}, got "${w}"`);
        if (v.length) f[key] = v;
        else delete f[key];
    }
    const sets: Array<[string, readonly string[]]> = [['color', COLORS], ['notify', NOTIFY], ['theme', ['auto', 'light', 'dark']], ['shape', ['round', 'rounded', 'square']]];
    for (const [key, allowed] of sets) {
        if (!(key in f)) continue;
        const v = String(f[key] ?? '').trim().toLowerCase();
        if (!v) delete f[key];
        else if (!allowed.includes(v)) throw new Error(`tags set: ${key} takes ${allowed.join(', ')}, got "${v}"`);
        else f[key] = v;
    }
    if ('accent' in f) {
        const v = String(f.accent ?? '').trim().toLowerCase();
        if (!v) delete f.accent;
        else if (!/^#[0-9a-f]{6}$/.test(v)) throw new Error(`tags set: accent takes a colour as #rrggbb, got "${v}"`);
        else f.accent = v;
    }
    if ('wallpaper' in f) {
        const v = String(f.wallpaper ?? '').trim();
        if (!v) delete f.wallpaper;
        else if (!['pattern', 'plain', 'none'].includes(v) && !/^image aesgcm:\/\/\S+$/.test(v)) throw new Error(`tags set: wallpaper takes pattern, plain, none or "image aesgcm://...", got "${v}"`);
    }
    if ('room_categories' in f) {
        // One rule per account and room, the JIDs lowercased, the categories trimmed and unique (tags.tcl NormRules).
        const rules = new Map<string, { acc: string; room: string; categories: string[] }>();
        for (const r of Array.isArray(f.room_categories) ? (f.room_categories as Array<Record<string, unknown>>) : []) {
            const acc = String(r?.acc ?? '').trim().split('/')[0]!.toLowerCase();
            const room = String(r?.room ?? '').trim().split('/')[0]!.toLowerCase();
            const cats = (Array.isArray(r?.categories) ? r.categories : []).map((c) => String(c).trim()).filter(Boolean);
            if (!acc || !room || !cats.length) throw new Error('tags set: a room_categories rule needs an account, a room and a heading');
            const k = `${acc} ${room}`;
            const had = rules.get(k) ?? { acc, room, categories: [] };
            for (const c of cats) if (!had.categories.includes(c)) had.categories.push(c);
            rules.set(k, had);
        }
        if (rules.size) f.room_categories = [...rules.values()];
        else delete f.room_categories;
    }
    if ('description' in f) {
        const v = String(f.description ?? '').replace(/\s+/g, ' ').trim();
        if (!v) delete f.description;
        else if (v.length > 200) throw new Error('tags set: description is at most 200 characters');
        else f.description = v;
    }
    if ('symbol' in f) {
        const v = String(f.symbol ?? '').trim();
        if (!v) delete f.symbol;
        else if (v.length > 4 || /\s/.test(v)) throw new Error(`tags set: symbol must be one glyph, got "${v}"`);
        else f.symbol = v;
    }
}

/** tags.tcl's NormAuto: `account <acc>`, `room <acc> <room>`, lowercased, or `default`; '' otherwise. */
export function normAuto(raw: unknown): string {
    const w = String(raw ?? '').trim().split(/\s+/).map((x) => x.toLowerCase());
    if (w.length === 1 && w[0] === 'default') return 'default';
    if (w[0] === 'account' && w.length === 2 && w[1]!.includes('@')) return `account ${w[1]}`;
    if (w[0] === 'room' && w.length === 3 && w[1]!.includes('@') && w[2]!.includes('@')) return `room ${w[1]} ${w[2]!.replace(/\?join$/, '')}`;
    return '';
}

/** `t` and the first 8 hex digits of a key's hash, as `tags ensure` makes them (SHA-1 there; here FNV-1a, the same for one mock). */
function autoId(s: TagsState, key: string): string {
    const id = keyId(key);
    return find(s, id) ? freshId(s) : id;
}

function keyId(key: string): string {
    let h = 0x811c9dc5;
    for (const ch of new TextEncoder().encode(key)) {
        h ^= ch;
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return `t${h.toString(16).padStart(8, '0')}`;
}

/**
 * `tags set`'s filter as tags.tcl takes it (strict Normalize): a key it does
 * not know is refused from a host, but one another device already wrote into
 * the tag being changed stays as it came, sent back or left out.
 */
function strictFilter(given: Record<string, unknown>, old: Tag | undefined): Record<string, unknown> {
    const foreign: Record<string, unknown> = {};
    const out: Record<string, unknown> = { ...given };
    for (const [key, value] of Object.entries((old?.filter ?? {}) as Record<string, unknown>)) {
        if (FILTER_KEYS.includes(key)) continue;
        foreign[key] = value;
        delete out[key];
    }
    for (const key of Object.keys(out)) {
        if (!FILTER_KEYS.includes(key)) throw new Error(`tags set: unknown filter key "${key}"`);
    }
    workspaceKeys(out);
    // `auto` is ensure's and `pins` the pin verbs': the host's are ignored, the tag's own kept.
    delete out.auto;
    delete out.pins;
    const auto = (old?.filter as Record<string, unknown> | undefined)?.auto;
    if (typeof auto === 'string' && auto) out.auto = auto;
    const pins = (old?.filter as Record<string, unknown> | undefined)?.pins;
    if (Array.isArray(pins)) out.pins = pins;
    return { ...out, ...foreign };
}

mockHandler('tags.set', (args, ctx) => {
    const s = held(ctx);
    const name = typeof args.name === 'string' ? args.name.trim() : '';
    if (!name) throw new Error('tags set needs -name');
    const raw = args.id;
    const id = typeof raw === 'string' && raw.trim() ? raw.trim() : '';
    if (id && BUILTIN.some((tag) => tag.id === id)) builtinRefused(id);
    const given = (args.filter && typeof args.filter === 'object' && !Array.isArray(args.filter) ? args.filter : {}) as Record<string, unknown>;
    const filter = strictFilter(given, id ? s.custom.find((x) => x.id === id) : undefined) as TagFilter;
    let tag: Tag;
    if (id) {
        const at = s.custom.findIndex((x) => x.id === id);
        if (at < 0) throw new Error(`no such tag: ${id}`);
        tag = { id, name, filter, builtin: false };
        s.custom[at] = tag;
    } else {
        tag = { id: freshId(s), name, filter, builtin: false };
        s.custom.push(tag);
    }
    announce(ctx, s);
    return tag as unknown as JsonValue;
});

mockHandler('tags.remove', (args, ctx) => {
    const s = held(ctx);
    const id = idArg('remove', args.id);
    if (BUILTIN.some((tag) => tag.id === id)) builtinRefused(id);
    const at = s.custom.findIndex((x) => x.id === id);
    if (at < 0) throw new Error(`no such tag: ${id}`);
    const auto = olderKey(s.custom[at]!);
    const gone = !(args.gone === false || args.gone === 0 || args.gone === '0');
    if (s.floor && gone && s.custom.length === 1) throw new Error(`the last workspace cannot be removed: ${id}`);
    // An older version's own one removed is gone, -gone 0 too (an older device would make it again).
    if (auto && !s.gone.includes(auto)) s.gone.push(auto);
    const before = enabled(s);
    s.custom.splice(at, 1);
    keepSwitch(s, before);
    if (s.active === id) s.active = fallback(s);
    announce(ctx, s);
    ensureDefault(ctx, s, false);
    return '';
});

/** tags.tcl KeepSwitch: never set and on before, the user's last workspace going sets it on. */
function keepSwitch(s: TagsState, before: boolean): void {
    if (s.switch === null && before && !userMade(s)) s.switch = true;
}

/** tags.tcl Switched (`workspaces enabled`): with `on`, set for every device; answers the switch as it reads. */
mockHandler('workspaces.enabled', (args, ctx) => {
    workspacesHost(ctx);
    const s = held(ctx);
    if (!('on' in args)) return enabled(s);
    const v = args.on;
    if (![true, false, 0, 1, '0', '1', 'true', 'false'].includes(v as never)) throw new Error(`workspaces enabled: -on must be a boolean, got "${String(v)}"`);
    const on = wireBool(v);
    if (s.switch === on) return on;
    s.switch = on;
    announce(ctx, s);
    return on;
});

/** tags.tcl Migrate (`workspaces migrate`): an older version's own workspaces judged by the host. */
mockHandler('workspaces.migrate', (args, ctx) => {
    workspacesHost(ctx);
    const s = held(ctx);
    const remove = Array.isArray(args.remove) ? args.remove.map(String) : [];
    const keep = Array.isArray(args.keep) ? args.keep.map(String) : [];
    const removed: string[] = [];
    const kept: string[] = [];
    const out: Tag[] = [];
    for (const tag of s.custom) {
        const key = olderKey(tag);
        if (!key || (!remove.includes(tag.id) && !keep.includes(tag.id))) {
            out.push(tag);
            continue;
        }
        if (!s.gone.includes(key)) s.gone.push(key);
        const [kind, acc = '', room = ''] = key.split(' ');
        const f = { ...(tag.filter as Record<string, unknown>) };
        const touched = Object.entries(f).some(([k, v]) => {
            if (v === undefined || v === '' || (Array.isArray(v) && !v.length)) return false;
            if (k === 'auto') return false;
            if (k === 'accounts') return !(Array.isArray(v) && v.length === 1 && v[0] === acc);
            if (k === 'chats') return kind !== 'room';
            return true;
        });
        if (remove.includes(tag.id) && !touched) {
            removed.push(tag.id);
            continue;
        }
        kept.push(tag.id);
        delete f.auto;
        if (!Array.isArray(f.accounts) || !f.accounts.length) f.accounts = [acc];
        if (kind === 'room') {
            const chats = Array.isArray(f.chats) ? (f.chats as string[]) : [];
            if (!chats.includes(room)) f.chats = [room, ...chats];
        }
        out.push({ ...tag, filter: f as TagFilter });
    }
    if (!removed.length && !kept.length) return { removed: [], kept: [] };
    s.custom = out;
    if (removed.includes(s.active)) s.active = s.custom.some((x) => x.id === DEFAULT_WORKSPACE) ? DEFAULT_WORKSPACE : fallback(s);
    announce(ctx, s);
    ensureDefault(ctx, s, false);
    return { removed, kept };
});

mockHandler('tags.order', (args, ctx) => {
    const s = held(ctx);
    const ids = Array.isArray(args.ids) ? args.ids.map(String) : null;
    if (!ids) throw new Error('tags order needs -ids');
    const out: Tag[] = [];
    for (const id of ids) {
        if (BUILTIN.some((tag) => tag.id === id)) throw new Error(`a built-in tag cannot be moved: ${id}`);
        const tag = s.custom.find((x) => x.id === id);
        if (!tag) throw new Error(`no such tag: ${id}`);
        if (!out.includes(tag)) out.push(tag);
    }
    const next = [...out, ...s.custom.filter((x) => !out.includes(x))];
    if (next.some((x, i) => x !== s.custom[i])) {
        s.custom = next;
        announce(ctx, s);
    }
    return all(s) as unknown as JsonValue;
});

mockHandler('tags.match', (args, ctx) => {
    const s = held(ctx);
    const id = idArg('match', args.id);
    const tag = find(s, id);
    if (!tag) throw new Error(`no such tag: ${id}`);
    const only = typeof args.acc === 'string' ? args.acc : '';
    return ctx.chats
        .filter((c) => {
            const acc = c.acc || ctx.acc;
            return (!only || acc === only) && tagMatches(tag.filter, c, acc);
        })
        .map((c) => ({ acc: c.acc || ctx.acc, jid: c.jid }));
});

/** The user's workspaces `mock workspaces` adds by name, as tags of before or made in the editor. */
export const WORKSPACE_SAMPLES: Record<string, Tag> = {
    Work: { id: 't0c0ffee0', name: 'Work', builtin: false, filter: { chats: ['tacky@conference.another.im', 'nadia@example.org'], symbol: '⚙', color: 'orange' } as TagFilter },
    'Duck pond': { id: 't0badcafe', name: 'Duck pond', builtin: false, filter: { groups: ['Duck pond'] } },
    Unread: { id: 't0feed001', name: 'Unread', builtin: false, filter: { unread: true, symbol: '✦', color: 'blue' } as TagFilter },
    Groups: { id: 't0feed002', name: 'Groups', builtin: false, filter: { types: ['groups'], symbol: '#', color: 'green' } as TagFilter },
    Family: { id: 't0feed003', name: 'Family', builtin: false, filter: { types: ['people'], domains: ['another.im'], symbol: '♥', color: 'pink' } as TagFilter },
    'All chats': { id: 't0feed004', name: 'All chats', builtin: false, filter: { symbol: '∞', color: 'purple' } as TagFilter },
};

/** Add the named sample workspaces (all of them without `names`), each once. */
mockHandler('mock.workspaces', (args, ctx) => {
    const s = held(ctx);
    const names = Array.isArray(args.names) ? args.names.map(String) : Object.keys(WORKSPACE_SAMPLES);
    for (const n of names) {
        const tag = WORKSPACE_SAMPLES[n];
        if (tag && !s.custom.some((x) => x.id === tag.id)) s.custom.push(structuredClone(tag));
    }
    announce(ctx, s);
    return null;
});

/** A Telegram bot and a Telegram channel through the gateway, as `mock kinds` adds them. */
export const MOCK_BOT = '100200500@telegram.another.im';
export const MOCK_CHANNEL = '-1009876543@telegram.another.im';

/*
 * The rows a People / Bots / Groups / Channels tag sorts (anotherim-js #84):
 * a bot contact (`bot`, its client/bot identity known) and a broadcast
 * channel (`channel`, its https://ns.another.im/room/1 form says so), each with an
 * unread message so the tabs' counts show them. Asked for, not in the
 * fixtures, so the rest of the mock's world keeps its rows.
 */
mockHandler('mock.kinds', (_args, ctx) => {
    const base = { autojoin: false, unread: 1, unread_mentions: 0, approved: true, groups: [] as string[], pinned: 0, last_activity: nowUs() - 2 * 3600 * 1_000_000 };
    const rows: ChatEntry[] = [
        { ...base, jid: MOCK_BOT, name: 'Tallinn Weather', source: 'roster', subscription: 'both', groupchat: false, kind: 'chat', bot: true, callable: false },
        { ...base, jid: MOCK_CHANNEL, name: 'Tallinn News', source: 'bookmarks', room_state: 'joined', groupchat: true, autojoin: true, kind: 'muc', channel: true },
    ];
    for (const row of rows) {
        if (ctx.chats.some((c) => c.jid === row.jid)) continue;
        ctx.chats.push(row);
        ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: row as unknown as JsonValue });
    }
    return null;
});

/** `t` and eight hex digits, as `tags set` makes them. */
function freshId(s: TagsState): string {
    for (;;) {
        const id = `t${Math.floor(Math.random() * 0x100000000)
            .toString(16)
            .padStart(8, '0')}`;
        if (!find(s, id)) return id;
    }
}

/** tags.tcl's NormPin, as a key: the account bare and lowercased, the chat's bare part lowercased, a room's `?join` kept. */
function pinOf(acc: unknown, jid: unknown): { acc: string; jid: string } | null {
    const a = String(acc ?? '').trim().split('/')[0]!.toLowerCase();
    let j = String(jid ?? '').trim();
    const join = j.endsWith('?join');
    if (join) j = j.slice(0, -5);
    if (!a.includes('@') && !a.includes('.')) return null;
    if (!j || /^(urn:|https:\/\/)/i.test(j)) return null;
    const slash = j.indexOf('/');
    j = slash < 0 ? j.toLowerCase() : j.slice(0, slash).toLowerCase() + j.slice(slash);
    return { acc: a, jid: join ? `${j.split('/')[0]}?join` : j };
}

/**
 * A workspace's pins (tags.tcl pinChange, since 1.3.0-rc1): its own
 * list, or -- one that never had one -- the account lists' pins of the
 * chats it shows (ChatEntry.pinned), by place, an equal place in the
 * accounts' order, taken as its own at its first change. The account
 * lists are not written.
 */
function wsPins(ctx: MockContext, tag: Tag): { acc: string; jid: string }[] {
    const own = (tag.filter as Record<string, unknown>).pins;
    if (Array.isArray(own)) return own as { acc: string; jid: string }[];
    const order: string[] = [];
    const got: { place: number; at: number; pin: { acc: string; jid: string } }[] = [];
    for (const c of ctx.chats) {
        const acc = c.acc || ctx.acc;
        if (!order.includes(acc)) order.push(acc);
        const place = Number(c.pinned ?? 0);
        if (!(place > 0) || !tagMatches(tag.filter, c, acc)) continue;
        const pin = pinOf(acc, c.jid);
        if (pin) got.push({ place, at: order.indexOf(acc), pin });
    }
    got.sort((a, b) => a.place - b.place || a.at - b.at);
    return got.map((g) => g.pin);
}

for (const verb of ['pin', 'unpin', 'move'] as const) {
    mockHandler(`workspaces.${verb}`, (args, ctx) => {
        workspacesHost(ctx);
        const s = held(ctx);
        const id = typeof args.id === 'string' ? args.id.trim() : '';
        if (!id) throw new Error(`workspaces ${verb} needs -id`);
        if (BUILTIN.some((tag) => tag.id === id)) throw new Error(`a built-in tag has no pins: ${id}`);
        const tag = s.custom.find((x) => x.id === id);
        if (!tag) throw new Error(`no such tag: ${id}`);
        for (const k of ['acc', 'jid'] as const) if (typeof args[k] !== 'string' || !args[k]) throw new Error(`workspaces ${verb} needs -${k}`);
        const pin = pinOf(args.acc, args.jid);
        if (!pin) throw new Error(`workspaces ${verb}: no chat JID: ${String(args.jid)}`);
        const pins = wsPins(ctx, tag);
        const was = pins.findIndex((p) => p.acc === pin.acc && p.jid === pin.jid);
        let next = pins;
        if (verb === 'pin' && was < 0) next = [...pins, pin];
        if (verb === 'unpin' && was >= 0) next = pins.filter((_, i) => i !== was);
        if (verb === 'move') {
            const place = Number(args.place);
            if (!Number.isInteger(place)) throw new Error('workspaces move needs -place, an integer');
            if (was < 0) throw new Error(`not pinned in ${id}: ${pin.jid}`);
            const to = Math.max(0, Math.min(place - 1, pins.length - 1));
            if (to !== was) {
                next = pins.filter((_, i) => i !== was);
                next.splice(to, 0, pins[was]!);
            }
        }
        if (next !== pins) {
            tag.filter = { ...tag.filter, pins: next } as TagFilter;
            announce(ctx, s);
        }
        return next as unknown as JsonValue;
    });
}

/** tags.tcl WorkspacesHost: the first `workspaces` verb makes Default, kept from then on. */
function workspacesHost(ctx: MockContext): void {
    const s = held(ctx);
    if (s.floor) return;
    s.floor = true;
    ensureDefault(ctx, s, true);
}

/** chatlist.tcl Live: a row not closed; a room's only while we are in it, on our way in, set to join or followed. */
function liveRow(c: ChatEntry): boolean {
    if (c.closed === true || (c.closed as unknown) === 1) return false;
    if (!c.groupchat) return true;
    return c.autojoin === true || c.room_state === 'joined' || c.room_state === 'joining' || c.followed === true;
}

/**
 * tags.tcl Sweep (libtacky 1.3.0-rc7), the part a screen meets: a
 * workspace that names its chats by hand (`chats`, a room's own) and no
 * rule, every one of them a row that is no chat of the list any more (a
 * room left, a chat closed), goes -- not as deleted; the one in front gives
 * way to Default; `workspaces <Swept>` names them. Default and every
 * workspace of rules are kept, and one none of whose chats has a row here
 * (tags.tcl: another device's); a MUX channel, which has no row here, is
 * left to its room's.
 */
export function mockSweep(ctx: MockContext): { id: string; name: string }[] {
    const s = held(ctx);
    if (!s.floor) return [];
    const rules = ['groups', 'jid', 'kind', 'bot', 'channel', 'types', 'domains', 'room_categories'];
    const going = s.custom.filter((tag) => {
        const f = tag.filter as Record<string, unknown>;
        if (f.auto === 'default') return false;
        if (rules.some((k) => f[k] !== undefined && f[k] !== '' && !(Array.isArray(f[k]) && !(f[k] as unknown[]).length))) return false;
        const auto = typeof f.auto === 'string' ? f.auto.split(' ') : [];
        const picked = [...(Array.isArray(f.chats) ? (f.chats as string[]) : []), ...(auto[0] === 'room' && auto[2] ? [auto[2]] : [])].map((c) => c.toLowerCase());
        if (!picked.length) return false;
        if (ctx.chats.some((c) => liveRow(c) && tagMatches(tag.filter, c, c.acc || ctx.acc))) return false;
        return picked.some((p) => ctx.chats.some((c) => c.jid.replace(/\?join$/, '').toLowerCase() === p));
    });
    if (!going.length) return [];
    for (const tag of going) {
        const auto = olderKey(tag);
        if (auto && !s.gone.includes(auto)) s.gone.push(auto);
    }
    const before = enabled(s);
    s.custom = s.custom.filter((tag) => !going.includes(tag));
    keepSwitch(s, before);
    if (going.some((tag) => tag.id === s.active)) s.active = s.custom.some((x) => x.id === DEFAULT_WORKSPACE) ? DEFAULT_WORKSPACE : fallback(s);
    announce(ctx, s);
    ensureDefault(ctx, s, false);
    const removed = going.map((tag) => ({ id: tag.id, name: tag.name }));
    ctx.emit('workspaces', 'Swept', { removed: removed as unknown as JsonValue });
    return removed;
}

mockHandler('workspaces.sweep', (_args, ctx) => {
    workspacesHost(ctx);
    return mockSweep(ctx) as unknown as JsonValue;
});

/* Module `workspaces` (libtacky 1.3.0-rc1): the same list and verbs as `tags`, which is deprecated. */
for (const verb of ['list', 'active', 'select', 'set', 'remove', 'order', 'match']) {
    mockHandler(`workspaces.${verb}`, (args, ctx) => {
        workspacesHost(ctx);
        return findMockHandler(`tags.${verb}`)!(args, ctx);
    });
}

/**
 * A workspace an older version (0.9.0-beta7..beta12) made by itself, come
 * with that device's list: `auto` (`room <acc> <room>`, `account <acc>`),
 * `name`, `filter`, its id from the key as `tags ensure` made it. Answers
 * the id; nothing when the key is gone (an older device's ensure refuses it).
 */
mockHandler('mock.olderWorkspace', (args, ctx) => {
    const s = held(ctx);
    const auto = normAuto(args.auto);
    if (!auto || auto === 'default' || s.gone.includes(auto)) return '';
    const given = (args.filter && typeof args.filter === 'object' && !Array.isArray(args.filter) ? args.filter : {}) as Record<string, unknown>;
    const tag: Tag = { id: autoId(s, auto), name: String(args.name ?? auto), filter: { ...given, auto } as TagFilter, builtin: false };
    s.custom.push(tag);
    announce(ctx, s);
    return tag.id;
});

/**
 * A newer list from another own device (tags.tcl applyRemote): `tag` put in
 * the list (replacing the one of its id), announced as tacky does.
 */
mockHandler('mock.remoteWorkspace', (args, ctx) => {
    const s = held(ctx);
    const tag = args.tag as unknown as Tag;
    const at = s.custom.findIndex((x) => x.id === tag.id);
    if (at < 0) s.custom.push(tag);
    else s.custom[at] = tag;
    announce(ctx, s);
    return null;
});
