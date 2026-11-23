import type { Args, JsonValue } from '../frames.js';
import { opOf, type WhiteboardOp, type WhiteboardSession } from '../whiteboard.js';
import { BoardDoc, newId } from '../../state/whiteboard-doc.js';
import { mockHandler, type MockContext } from './handlers.js';
import { nowUs } from './fixtures.js';

/*
 * libtacky's `whiteboard` (since 1.3.0-rc2, WB-API.md) on the mock: boards
 * kept per session id with their drawing. Our invite in a contact's chat
 * waits (`pending`) and the contact takes it a moment later (`open`); in a
 * room it is open at once. Every edit is applied, numbered and told back
 * (`mine`). Two scripts for the tests and the smoke:
 *   mock whiteboard_invite {jid, title?}  a contact asks us, a drawing of
 *                                         theirs already on the board
 *   mock whiteboard_draw {jid, sid, ops?} the contact adds a stroke (or `ops`, as they are)
 *   mock whiteboard_end {jid, sid}        the contact ends the board
 *   mock whiteboard_clear {jid, sid, clear} libtacky's clear_in_encrypted_chat on the board
 */

interface Kept {
    session: WhiteboardSession;
    doc: BoardDoc;
    rev: number;
    rootId: string;
}

function boards(ctx: MockContext): Map<string, Kept> {
    let m = ctx.state.get('whiteboard') as Map<string, Kept> | undefined;
    if (!m) {
        m = new Map();
        ctx.state.set('whiteboard', m);
    }
    return m;
}

const isRoom = (jid: string): boolean => jid.includes('@conference.') && !jid.includes('/');
// A room occupant's board started with us directly keeps its `room/nick` (WB-API.md, WBR-REVIEW.md M6).
const chatOf = (args: Args): string => String(args.jid ?? '').replace(/\?join$/, '');

function kept(args: Args, ctx: MockContext): Kept {
    const k = boards(ctx).get(String(args.sid ?? ''));
    if (!k || k.session.jid !== chatOf(args)) throw new Error('WHITEBOARD UNKNOWN: no such board');
    return k;
}

function tellState(ctx: MockContext, k: Kept): void {
    k.session.updated = nowUs();
    const { clearInEncryptedChat, ...rest } = k.session;
    ctx.emit('whiteboard', 'State', {
        ...(rest as unknown as Record<string, JsonValue>),
        ...(clearInEncryptedChat === undefined ? {} : { clear_in_encrypted_chat: clearInEncryptedChat }),
        acc: ctx.acc,
    });
}

function tellEdit(ctx: MockContext, k: Kept, ops: WhiteboardOp[], from: string, mine: boolean, reset = false): void {
    ctx.emit('whiteboard', 'Edit', {
        acc: ctx.acc,
        jid: k.session.jid,
        sid: k.session.sid,
        from,
        mine,
        rev: k.rev,
        ...(reset ? { reset: true, root: { id: k.rootId, attrs: k.doc.rootAttrs } } : {}),
        ops: ops as unknown as JsonValue,
    });
}

function make(ctx: MockContext, jid: string, over: Partial<WhiteboardSession>): Kept {
    const sid = `wb${Math.floor(Math.random() * 1e9).toString(36)}`;
    const now = nowUs();
    const k: Kept = {
        session: {
            acc: ctx.acc,
            jid,
            sid,
            from: '',
            mine: true,
            state: 'pending',
            editable: false,
            started: now,
            updated: now,
            title: '',
            reason: '',
            kind: isRoom(jid) ? 'room' : jid.includes('/') ? 'private' : 'chat',
            ...over,
        },
        doc: new BoardDoc(),
        rev: 0,
        rootId: `root-${sid}`,
    };
    k.doc.rootId = k.rootId;
    k.doc.rootAttrs = { viewBox: '0 0 600 400' };
    boards(ctx).set(sid, k);
    return k;
}

/** The contact's drawing on a board they start: a house, a sun, a squiggle and a word, Psi's #rrggbb colours. */
export const SAMPLE: WhiteboardOp[] = [
    { op: 'add', id: 's-wall', name: 'rect', attrs: { x: '120', y: '180', width: '160', height: '120', fill: 'none', stroke: '#1565c0', 'stroke-width': '4' } },
    { op: 'add', id: 's-roof', name: 'polyline', attrs: { points: '110,185 200,110 290,185', fill: 'none', stroke: '#c62828', 'stroke-width': '4', 'stroke-linejoin': 'round' } },
    { op: 'add', id: 's-sun', name: 'ellipse', attrs: { cx: '470', cy: '90', rx: '42', ry: '42', fill: '#f9a825', 'fill-opacity': '0.6', stroke: '#f57f17', 'stroke-width': '3' } },
    { op: 'add', id: 's-path', name: 'path', attrs: { d: 'M 60 340 C 140 300 220 380 300 340 S 460 300 540 340', fill: 'none', stroke: '#2e7d32', 'stroke-width': '5', 'stroke-linecap': 'round' } },
    { op: 'add', id: 's-text', name: 'text', attrs: { x: '330', y: '250', 'font-size': '28', fill: '#212121' }, text: 'Our plan' },
];

mockHandler('whiteboard.invite', (args, ctx) => {
    const jid = chatOf(args);
    if (!jid) throw new Error('whiteboard invite: a chat');
    const room = isRoom(jid);
    const k = make(ctx, jid, { state: room ? 'open' : 'pending', editable: room, title: String(args.title ?? '') });
    const from = String(args.copy_of ?? '');
    const src = from ? boards(ctx).get(from) : undefined;
    if (src) {
        k.doc.apply(src.doc.ordered().map((e) => ({ op: 'add', id: newId(), name: e.name, attrs: e.attrs, text: e.text }) as WhiteboardOp));
    }
    tellState(ctx, k);
    if (!room) {
        ctx.later(() => {
            if (k.session.state !== 'pending') return;
            k.session.state = 'open';
            k.session.editable = true;
            tellState(ctx, k);
        }, 400);
    }
    return k.session.sid;
});

mockHandler('whiteboard.accept', (args, ctx) => {
    const k = kept(args, ctx);
    if (k.session.state !== 'invited') throw new Error('WHITEBOARD NOT_READY: not an invitation');
    k.session.state = 'connecting';
    tellState(ctx, k);
    ctx.later(() => {
        k.session.state = 'open';
        k.session.editable = true;
        tellState(ctx, k);
        // The drawing as one Edit that resets the canvas, as libtacky tells a joined board.
        tellEdit(
            ctx,
            k,
            k.doc.ordered().map((e) => ({ op: 'add', id: e.id, name: e.name, attrs: e.attrs, text: e.text, ...(e.parent ? { parent: e.parent } : {}) }) as WhiteboardOp),
            k.session.from,
            false,
            true,
        );
    }, 50);
    return '';
});

for (const [verb, reason] of [['decline', 'declined'], ['leave', 'left']] as const) {
    mockHandler(`whiteboard.${verb}`, (args, ctx) => {
        const k = kept(args, ctx);
        k.session.state = 'closed';
        k.session.editable = false;
        k.session.reason = reason;
        tellState(ctx, k);
        return '';
    });
}

mockHandler('whiteboard.forget', (args, ctx) => {
    kept(args, ctx);
    boards(ctx).delete(String(args.sid));
    return '';
});

mockHandler('whiteboard.sessions', (args, ctx) => {
    const jid = args.jid ? chatOf(args) : '';
    return [...boards(ctx).values()]
        .filter((k) => !jid || k.session.jid === jid)
        .sort((a, b) => b.session.started - a.session.started)
        .map((k) => ({ ...k.session, acc: ctx.acc }) as unknown as JsonValue);
});

mockHandler('whiteboard.document', (args, ctx) => {
    const k = kept(args, ctx);
    return {
        rev: k.rev,
        root: { id: k.rootId, attrs: k.doc.rootAttrs },
        elements: k.doc.ordered() as unknown as JsonValue,
    };
});

mockHandler('whiteboard.edit', (args, ctx) => {
    const k = kept(args, ctx);
    if (k.session.state === 'closed') throw new Error('WHITEBOARD CLOSED: the board is closed');
    if (!k.session.editable) throw new Error('WHITEBOARD NOT_READY: the board is not open yet');
    const ops = (Array.isArray(args.ops) ? args.ops : []).map(opOf).filter((o): o is WhiteboardOp => !!o);
    const ids: string[] = [];
    for (const o of ops) {
        if (o.op === 'add') {
            if (!o.id || !/^[A-Za-z0-9._:-]{1,64}$/.test(o.id) || k.doc.elements.has(o.id)) throw new Error('WHITEBOARD BAD_OP: bad id');
            ids.push(o.id);
        } else if (!k.doc.elements.has(o.id)) {
            throw new Error('WHITEBOARD BAD_OP: unknown id');
        }
    }
    k.doc.apply(ops);
    k.rev++;
    tellEdit(ctx, k, ops, '', true);
    return { rev: k.rev, ids };
});

mockHandler('whiteboard.svg', (args, ctx) => {
    const k = kept(args, ctx);
    const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    const body = k.doc
        .ordered()
        .filter((e) => !e.parent)
        .map((e) => `<${e.name}${Object.entries(e.attrs).map(([a, v]) => ` ${a}="${esc(v)}"`).join('')}>${esc(e.text)}</${e.name}>`)
        .join('');
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${esc(k.doc.rootAttrs.viewBox ?? '0 0 600 400')}">${body}</svg>`;
});

mockHandler('mock.whiteboard_invite', (args, ctx) => {
    const jid = chatOf(args) || 'pavel@another.im';
    const room = isRoom(jid);
    const k = make(ctx, jid, { from: room ? 'mira' : jid, mine: false, state: 'invited', editable: false, title: String(args.title ?? '') });
    k.doc.apply(SAMPLE.map((o) => ({ ...o, author: room ? 'mira' : jid }) as WhiteboardOp));
    k.rev = 1;
    // As libtacky tells it: who, where, which board, its title; no state.
    ctx.emit('whiteboard', 'Invite', { acc: ctx.acc, jid: k.session.jid, sid: k.session.sid, from: k.session.from, title: k.session.title, kind: k.session.kind });
    return k.session.sid;
});

mockHandler('mock.whiteboard_draw', (args, ctx) => {
    const k = kept(args, ctx);
    const from = k.session.from || k.session.jid;
    // `ops`: the peer's own edit, whatever it holds (the smoke's hostile boards); else one stroke.
    const ops: WhiteboardOp[] = Array.isArray(args.ops)
        ? args.ops.map(opOf).filter((o): o is WhiteboardOp => !!o)
        : [
              {
                  op: 'add',
                  id: newId(),
                  name: 'path',
                  attrs: { d: 'M 80 60 L 160 40 L 240 70', fill: 'none', stroke: '#6a1b9a', 'stroke-width': '6', 'stroke-linecap': 'round' },
                  author: from,
              },
          ];
    k.doc.apply(ops);
    k.rev++;
    tellEdit(ctx, k, ops, from, false);
    return '';
});

mockHandler('mock.whiteboard_clear', (args, ctx) => {
    const k = kept(args, ctx);
    k.session.clearInEncryptedChat = args.clear === true;
    tellState(ctx, k);
    return '';
});

mockHandler('mock.whiteboard_end', (args, ctx) => {
    const k = kept(args, ctx);
    k.session.state = 'closed';
    k.session.editable = false;
    k.session.reason = 'ended';
    tellState(ctx, k);
    return '';
});
