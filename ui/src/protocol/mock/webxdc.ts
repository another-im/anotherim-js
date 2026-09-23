import type { JsonValue } from '../frames.js';
import { mockHandler, type MockContext } from './handlers.js';

/*
 * The `webxdc` module's side of the world (WEBXDC.md §3): the updates of
 * each instance, numbered as they arrive, and the launcher's line they
 * leave. `send` stores ours and answers with the `<Update>` every client
 * hears, so an app on the mock sees its own update come back the way it
 * does on tacky.
 */

interface Update {
    serial: number;
    timestamp: number;
    msg_id: string;
    sender: string;
    is_own: boolean;
    payload: string;
    info: string;
    document: string;
    summary: string;
}

interface Instance {
    updates: Update[];
    document: string;
    summary: string;
}

function instances(ctx: MockContext): Map<string, Instance> {
    let all = ctx.state.get('webxdc') as Map<string, Instance> | undefined;
    if (!all) {
        all = new Map();
        ctx.state.set('webxdc', all);
    }
    return all;
}

function instanceOf(ctx: MockContext, chat: string, id: string): Instance {
    const all = instances(ctx);
    const key = `${chat}\n${id}`;
    let inst = all.get(key);
    if (!inst) {
        inst = { updates: [], document: '', summary: '' };
        all.set(key, inst);
    }
    return inst;
}

const str = (v: JsonValue | undefined) => (typeof v === 'string' ? v : '');

mockHandler('webxdc.self', (args) => {
    const chat = str(args.chat);
    return chat.endsWith('?join') || chat.includes('@channels.')
        ? { addr: 'p1a0b2c3', name: 'ann', stable: true }
        : { addr: 'xmpp:ann@another.im', name: 'ann', stable: true };
});

mockHandler('webxdc.state', (args, ctx) => {
    const inst = instanceOf(ctx, str(args.chat), str(args.instance));
    return { instance: str(args.instance), document: inst.document, summary: inst.summary, max_serial: inst.updates.length };
});

mockHandler('webxdc.updates', (args, ctx) => {
    const inst = instanceOf(ctx, str(args.chat), str(args.instance));
    const since = typeof args.since === 'number' ? args.since : 0;
    const limit = typeof args.limit === 'number' && args.limit > 0 ? args.limit : Infinity;
    return inst.updates.filter((u) => u.serial > since).slice(0, limit) as unknown as JsonValue;
});

mockHandler('webxdc.send', (args, ctx) => {
    const chat = str(args.chat);
    const id = str(args.instance);
    const inst = instanceOf(ctx, chat, id);
    const u: Update = {
        serial: inst.updates.length + 1,
        timestamp: Date.now() * 1000,
        msg_id: `mock-${Date.now()}`,
        sender: 'xmpp:ann@another.im',
        is_own: true,
        payload: str(args.payload),
        info: str(args.info),
        document: str(args.document),
        summary: str(args.summary),
    };
    inst.updates.push(u);
    if (u.document) inst.document = u.document;
    if (u.summary) inst.summary = u.summary;
    ctx.emit('webxdc', 'Update', {
        acc: ctx.acc,
        jid: chat,
        instance: id,
        update: u as unknown as JsonValue,
        document: inst.document,
        summary: inst.summary,
        max_serial: u.serial,
    });
    return u.serial;
});
