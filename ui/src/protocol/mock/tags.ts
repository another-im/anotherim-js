import type { JsonValue } from '../frames.js';
import type { Tag, TagFilter } from '../generated/api.js';
import { tagMatches } from '../../state/tag-filter.js';
import { mockHandler, type MockContext } from './handlers.js';

/*
 * The chat list's tags (libtacky's tags.tcl), kept in memory: the three
 * built-in ones, as the backend names them in English for the page to
 * translate by id, and two custom samples so `make dev` shows tags of the
 * user's own: a roster group's, and a few chosen chats. Every change is announced as `tags <Changed>` with the whole
 * list and the active id, as the backend does.
 */

const BUILTIN: readonly Tag[] = [
    { id: 'all', name: 'All chats', filter: {}, builtin: true },
    { id: 'unread', name: 'Unread', filter: { unread: true }, builtin: true },
    { id: 'groupchats', name: 'Group chats', filter: { kind: 'muc' }, builtin: true },
];

interface TagsState {
    custom: Tag[];
    active: string;
}

function held(ctx: MockContext): TagsState {
    let s = ctx.state.get('tags') as TagsState | undefined;
    if (!s) {
        s = {
            custom: [
                { id: 't0badcafe', name: 'Duck pond', filter: { groups: ['Duck pond'] }, builtin: false },
                { id: 't0c0ffee0', name: 'Work', filter: { chats: ['tacky@conference.another.im', 'nadia@example.org'] }, builtin: false },
            ],
            active: 'all',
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

mockHandler('tags.active', (_args, ctx) => held(ctx).active);

mockHandler('tags.select', (args, ctx) => {
    const s = held(ctx);
    const id = idArg('select', args.id);
    if (!find(s, id)) throw new Error(`no such tag: ${id}`);
    s.active = id;
    announce(ctx, s);
    return '';
});

mockHandler('tags.set', (args, ctx) => {
    const s = held(ctx);
    const name = typeof args.name === 'string' ? args.name.trim() : '';
    if (!name) throw new Error('tags set needs -name');
    const raw = args.id;
    const id = typeof raw === 'string' && raw.trim() ? raw.trim() : '';
    if (id && BUILTIN.some((tag) => tag.id === id)) builtinRefused(id);
    const filter = (args.filter && typeof args.filter === 'object' && !Array.isArray(args.filter) ? args.filter : {}) as TagFilter;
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
    s.custom.splice(at, 1);
    if (s.active === id) s.active = 'all';
    announce(ctx, s);
    return '';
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

/** `t` and eight hex digits, as `tags set` makes them. */
function freshId(s: TagsState): string {
    for (;;) {
        const id = `t${Math.floor(Math.random() * 0x100000000)
            .toString(16)
            .padStart(8, '0')}`;
        if (!find(s, id)) return id;
    }
}
