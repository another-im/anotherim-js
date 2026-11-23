import type { Backend } from './backend.js';
import type { JsonValue } from './frames.js';
import { WhiteboardWire, type WhiteboardOp as WireOp } from './generated/api.js';

/*
 * libtacky's `whiteboard` module (since 1.3.0-rc2): a shared SVG board in a
 * chat or a room, the XEP-0284 Shared XML Editing session over Jingle that
 * Psi's whiteboard speaks (urn:xmpp:jingle:apps:svg-whiteboard:0). The host
 * never sees SXE: it gets the board as a flat list of SVG elements with
 * stable ids and sends element edits (round-notes WB-API.md).
 */

export type WhiteboardState = 'invited' | 'pending' | 'connecting' | 'open' | 'closed';

/** A board of a chat: a peer's asking us, ours waiting, one open or one closed with its drawing kept. */
export interface WhiteboardSession {
    acc: string;
    jid: string;
    sid: string;
    /** Who started it: a bare JID, or a room occupant's nick; '' when ours. */
    from: string;
    mine: boolean;
    state: WhiteboardState;
    /** Whether edits are taken now (false before `open` and while the peer froze the board). */
    editable: boolean;
    started: number;
    updated: number;
    title: string;
    /** Why it closed: '', declined, left, ended, failed, restart, busy, timeout, cancelled. */
    reason: string;
    /** Where it is: a contact's (`chat`), a room's (`room`), or a room occupant's own with us (`private`, jid `room/nick`); '' when libtacky does not say. */
    kind: WhiteboardKind;
    /**
     * libtacky's word that the chat is end-to-end encrypted while the board
     * is not (Psi's #omemo not spoken; WBR-REVIEW.md M5); undefined from a
     * libtacky that does not say, when the chat's padlock tells instead.
     */
    clearInEncryptedChat?: boolean;
}

export type WhiteboardKind = 'chat' | 'room' | 'private' | '';
const KINDS: ReadonlySet<string> = new Set(['chat', 'room', 'private']);

/** One SVG element of a board, its parent '' for the root <svg>. */
export interface WhiteboardElement {
    id: string;
    parent: string;
    name: string;
    attrs: Record<string, string>;
    text: string;
    author: string;
}

/** An edit: add an element, change its attributes or text, move it in the tree, remove it (and its subtree). */
export type WhiteboardOp =
    | { op: 'add'; id?: string; name: string; attrs?: Record<string, string>; text?: string; parent?: string; before?: string; author?: string }
    | { op: 'set'; id: string; attrs?: Record<string, string>; unset?: string[]; text?: string }
    | { op: 'move'; id: string; parent?: string; before?: string }
    | { op: 'remove'; id: string };

export interface WhiteboardDocument {
    rev: number;
    root: { id: string; attrs: Record<string, string> };
    elements: WhiteboardElement[];
}

export interface WhiteboardEditReply {
    rev: number;
    ids: string[];
}

/** `whiteboard <Edit>`: edits applied to a board, a peer's or ours (`mine`); `reset` clears it first. */
export interface WhiteboardEditEvent {
    acc: string;
    jid: string;
    sid: string;
    from: string;
    mine: boolean;
    rev: number;
    reset: boolean;
    /** With `reset`: the root <svg> the drawing now has. */
    root?: { id: string; attrs: Record<string, string> };
    ops: WhiteboardOp[];
}

type Obj = { [k: string]: JsonValue };

const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));
const yes = (v: unknown): boolean => v === true || v === 1 || v === '1' || v === 'true';

const STATES: ReadonlySet<string> = new Set(['invited', 'pending', 'connecting', 'open', 'closed']);

export function sessionOf(v: unknown): WhiteboardSession | null {
    if (!isObj(v)) return null;
    const sid = str(v.sid);
    const jid = str(v.jid);
    if (!sid || !jid) return null;
    const state = str(v.state);
    return {
        acc: str(v.acc),
        jid,
        sid,
        from: str(v.from),
        mine: yes(v.mine),
        state: (STATES.has(state) ? state : 'open') as WhiteboardState,
        editable: v.editable === undefined ? state === 'open' : yes(v.editable),
        started: Number(v.started) || 0,
        updated: Number(v.updated) || Number(v.started) || 0,
        title: str(v.title),
        reason: str(v.reason),
        kind: (KINDS.has(str(v.kind)) ? str(v.kind) : '') as WhiteboardKind,
        ...(v.clear_in_encrypted_chat === undefined || v.clear_in_encrypted_chat === null ? {} : { clearInEncryptedChat: yes(v.clear_in_encrypted_chat) }),
    };
}

function attrsOf(v: unknown): Record<string, string> {
    const out: Record<string, string> = {};
    if (isObj(v)) for (const [k, x] of Object.entries(v)) if (x !== null && x !== undefined) out[k] = String(x);
    return out;
}

export function elementOf(v: unknown): WhiteboardElement | null {
    if (!isObj(v)) return null;
    const id = str(v.id);
    const name = str(v.name);
    if (!id || !name) return null;
    return { id, parent: str(v.parent), name, attrs: attrsOf(v.attrs), text: str(v.text), author: str(v.author) };
}

export function opOf(v: unknown): WhiteboardOp | null {
    if (!isObj(v)) return null;
    const id = str(v.id);
    const opt = (k: string) => (typeof v[k] === 'string' ? { [k]: v[k] as string } : {});
    switch (v.op) {
        case 'add': {
            const name = str(v.name);
            if (!name) return null;
            return { op: 'add', ...(id ? { id } : {}), name, attrs: attrsOf(v.attrs), ...opt('text'), ...opt('parent'), ...opt('before'), ...opt('author') };
        }
        case 'set':
            if (!id) return null;
            return {
                op: 'set',
                id,
                ...(isObj(v.attrs) ? { attrs: attrsOf(v.attrs) } : {}),
                ...(Array.isArray(v.unset) ? { unset: v.unset.map(String) } : {}),
                ...opt('text'),
            };
        case 'move':
            return id ? { op: 'move', id, ...opt('parent'), ...opt('before') } : null;
        case 'remove':
            return id ? { op: 'remove', id } : null;
        default:
            return null;
    }
}

export function editEventOf(args: Record<string, JsonValue>): WhiteboardEditEvent | null {
    const sid = str(args.sid);
    if (!sid) return null;
    const ops = Array.isArray(args.ops) ? args.ops.map(opOf).filter((o): o is WhiteboardOp => !!o) : [];
    return {
        acc: str(args.acc),
        jid: str(args.jid),
        sid,
        from: str(args.from),
        mine: yes(args.mine),
        rev: Number(args.rev) || 0,
        reset: yes(args.reset),
        ...(isObj(args.root) ? { root: { id: str(args.root.id), attrs: attrsOf(args.root.attrs) } } : {}),
        ops,
    };
}

/** The module's calls (the generated `WhiteboardWire`), their answers read defensively. */
export class WhiteboardApi {
    readonly #wire: WhiteboardWire;

    constructor(backend: Backend) {
        this.#wire = new WhiteboardWire(backend);
    }

    invite(acc: string, jid: string, opts: { title?: string; copyOf?: string } = {}): Promise<string> {
        return this.#wire.invite<string>({ acc, jid, ...(opts.title ? { title: opts.title } : {}), ...(opts.copyOf ? { copy_of: opts.copyOf } : {}) });
    }

    accept(acc: string, jid: string, sid: string): Promise<string> {
        return this.#wire.accept<string>({ acc, jid, sid });
    }

    decline(acc: string, jid: string, sid: string): Promise<string> {
        return this.#wire.decline<string>({ acc, jid, sid });
    }

    leave(acc: string, jid: string, sid: string): Promise<string> {
        return this.#wire.leave<string>({ acc, jid, sid });
    }

    forget(acc: string, jid: string, sid: string): Promise<string> {
        return this.#wire.forget<string>({ acc, jid, sid });
    }

    async sessions(acc: string, jid = ''): Promise<WhiteboardSession[]> {
        const r = await this.#wire.sessions<JsonValue>(jid ? { acc, jid } : { acc });
        return Array.isArray(r) ? r.map((s) => sessionOf(s)).filter((s): s is WhiteboardSession => !!s) : [];
    }

    async document(acc: string, jid: string, sid: string): Promise<WhiteboardDocument> {
        const r = await this.#wire.document<JsonValue>({ acc, jid, sid });
        const o = isObj(r) ? r : {};
        const root = isObj(o.root) ? o.root : {};
        const list = Array.isArray(o.elements) ? o.elements : [];
        return {
            rev: Number(o.rev) || 0,
            root: { id: str(root.id), attrs: attrsOf(root.attrs) },
            elements: list.map(elementOf).filter((e): e is WhiteboardElement => !!e),
        };
    }

    async edit(acc: string, jid: string, sid: string, ops: WhiteboardOp[]): Promise<WhiteboardEditReply> {
        const r = await this.#wire.edit<JsonValue>({ acc, jid, sid, ops: ops as WireOp[] });
        const o = isObj(r) ? r : {};
        return { rev: Number(o.rev) || 0, ids: Array.isArray(o.ids) ? o.ids.map(String) : [] };
    }

    svg(acc: string, jid: string, sid: string): Promise<string> {
        return this.#wire.svg<string>({ acc, jid, sid });
    }
}
