import type { WhiteboardDocument, WhiteboardElement, WhiteboardOp } from '../protocol/whiteboard.js';

/*
 * A whiteboard's drawing as the page keeps it (WB-API.md): the elements by
 * id, each parent's children bottom to top, and the root <svg>'s
 * attributes. Edits apply in place, a peer's and ours alike; ours also
 * give back their inverse, which is what Undo sends.
 *
 * libtacky never takes an id twice in a session, a removed one included,
 * so the inverse of a remove adds the element again under a new id; the
 * old id is then an alias of the new one, and an older undo step naming
 * it reaches the element it now is.
 */

/** An op as the undo stack keeps it: an add that brings back a removed element says which id it was. */
export type UndoOp = WhiteboardOp & { was?: string };

let counter = 0;

/** A fresh element id libtacky takes: [A-Za-z0-9._:-], at most 64. */
export function newId(): string {
    const c = globalThis.crypto as Crypto | undefined;
    const r = typeof c?.randomUUID === 'function' ? c.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    counter = (counter + 1) % 1e6;
    return `wb-${r}-${counter.toString(36)}`.slice(0, 64);
}

export class BoardDoc {
    rootId = '';
    rootAttrs: Record<string, string> = {};
    rev = 0;
    readonly elements = new Map<string, WhiteboardElement>();
    /** Each parent's children, bottom to top; '' is the root. */
    readonly #children = new Map<string, string[]>([['', []]]);
    readonly #alias = new Map<string, string>();
    /** The ops the last `apply` carried out, ids followed (what goes on the wire): the skipped ones left out. */
    lastApplied: UndoOp[] = [];

    /** The drawing `whiteboard document` answered, in place of what was here. */
    load(doc: WhiteboardDocument): void {
        this.clear();
        this.rootId = doc.root.id;
        this.rootAttrs = { ...doc.root.attrs };
        this.rev = doc.rev;
        for (const e of doc.elements) this.#add({ op: 'add', id: e.id, name: e.name, attrs: e.attrs, text: e.text, parent: e.parent, author: e.author });
    }

    clear(): void {
        this.elements.clear();
        this.#children.clear();
        this.#children.set('', []);
    }

    /** An id after the aliases undo left (a removed element brought back under a new one). */
    resolve(id: string): string {
        let seen = 0;
        while (this.#alias.has(id) && seen++ < 1000) id = this.#alias.get(id)!;
        return id;
    }

    #parentKey(p: string | undefined): string {
        if (!p || p === this.rootId) return '';
        const r = this.resolve(p);
        return this.elements.has(r) ? r : '';
    }

    children(parent = ''): readonly string[] {
        return this.#children.get(parent) ?? [];
    }

    /** Every element in drawing order: parents before their children, siblings bottom to top. */
    ordered(): WhiteboardElement[] {
        const out: WhiteboardElement[] = [];
        const walk = (p: string) => {
            for (const id of this.children(p)) {
                const e = this.elements.get(id);
                if (!e) continue;
                out.push(e);
                walk(id);
            }
        };
        walk('');
        return out;
    }

    get size(): number {
        return this.elements.size;
    }

    #place(id: string, parent: string, before: string | undefined): void {
        const list = this.#children.get(parent) ?? [];
        this.#children.set(parent, list);
        const b = before ? this.resolve(before) : '';
        const at = b ? list.indexOf(b) : -1;
        if (at >= 0) list.splice(at, 0, id);
        else list.push(id);
    }

    #unplace(id: string, parent: string): void {
        const list = this.#children.get(parent);
        if (!list) return;
        const at = list.indexOf(id);
        if (at >= 0) list.splice(at, 1);
    }

    #add(op: Extract<WhiteboardOp, { op: 'add' }>): void {
        if (!op.id) return;
        const parent = this.#parentKey(op.parent);
        const had = this.elements.get(op.id);
        if (had) this.#unplace(op.id, had.parent);
        this.elements.set(op.id, { id: op.id, parent, name: op.name, attrs: { ...(op.attrs ?? {}) }, text: op.text ?? '', author: op.author ?? had?.author ?? '' });
        this.#children.set(op.id, this.#children.get(op.id) ?? []);
        this.#place(op.id, parent, op.before);
    }

    #remove(id: string): void {
        const e = this.elements.get(id);
        if (!e) return;
        for (const c of [...this.children(id)]) this.#remove(c);
        this.#unplace(id, e.parent);
        this.#children.delete(id);
        this.elements.delete(id);
    }

    /** The sibling over `id` (what `before` names to put it back where it is), '' on top. */
    #nextSibling(id: string, parent: string): string {
        const list = this.children(parent);
        const at = list.indexOf(id);
        return at >= 0 && at + 1 < list.length ? list[at + 1]! : '';
    }

    /** `id`'s subtree as adds under fresh ids (parents first), the first one where it stood. */
    #readd(id: string): UndoOp[] {
        const e = this.elements.get(id);
        if (!e) return [];
        const out: UndoOp[] = [];
        const walk = (el: WhiteboardElement, parent: string, before: string) => {
            const fresh = newId();
            out.push({ op: 'add', id: fresh, was: el.id, name: el.name, attrs: { ...el.attrs }, ...(el.text ? { text: el.text } : {}), ...(parent ? { parent } : {}), ...(before ? { before } : {}) });
            for (const c of this.children(el.id)) {
                const ce = this.elements.get(c);
                if (ce) walk(ce, fresh, '');
            }
        };
        walk(e, e.parent, this.#nextSibling(id, e.parent));
        return out;
    }

    /** The op that undoes `op` against the drawing as it is now, before `op` is applied. */
    #inverse(op: WhiteboardOp): UndoOp[] {
        switch (op.op) {
            case 'add':
                return op.id ? [{ op: 'remove', id: op.id }] : [];
            case 'remove':
                return this.#readd(op.id);
            case 'set': {
                const e = this.elements.get(op.id);
                if (!e) return [];
                const attrs: Record<string, string> = {};
                const unset: string[] = [];
                for (const k of [...Object.keys(op.attrs ?? {}), ...(op.unset ?? [])]) {
                    if (k in e.attrs) attrs[k] = e.attrs[k]!;
                    else unset.push(k);
                }
                return [{ op: 'set', id: op.id, ...(Object.keys(attrs).length ? { attrs } : {}), ...(unset.length ? { unset } : {}), ...(op.text !== undefined ? { text: e.text } : {}) }];
            }
            case 'move': {
                const e = this.elements.get(op.id);
                if (!e) return [];
                const before = this.#nextSibling(op.id, e.parent);
                return [{ op: 'move', id: op.id, ...(e.parent ? { parent: e.parent } : {}), before }];
            }
        }
    }

    /**
     * Apply ops in order. With `inverse`, answers the ops that undo them
     * all (the last undone first); the ids are taken as they stand (aliases
     * followed), and an op whose element is gone is skipped.
     */
    apply(ops: readonly UndoOp[], inverse = false): UndoOp[] {
        const undo: UndoOp[][] = [];
        this.lastApplied = [];
        for (const raw of ops) {
            const op = this.#resolved(raw);
            if (!op) continue;
            this.lastApplied.push(op);
            if (inverse) undo.push(this.#inverse(op));
            this.#one(op);
            if (op.op === 'add' && raw.was && op.id) this.#alias.set(raw.was, op.id);
        }
        return undo.reverse().flat();
    }

    /** An op with its ids followed through the aliases; null when it names an element that is gone. */
    #resolved(raw: UndoOp): UndoOp | null {
        switch (raw.op) {
            case 'add':
                return { ...raw, ...(raw.parent ? { parent: this.resolve(raw.parent) } : {}), ...(raw.before ? { before: this.resolve(raw.before) } : {}) };
            case 'set':
            case 'remove': {
                const id = this.resolve(raw.id);
                return this.elements.has(id) ? { ...raw, id } : null;
            }
            case 'move': {
                const id = this.resolve(raw.id);
                if (!this.elements.has(id)) return null;
                return { ...raw, id, ...(raw.parent ? { parent: this.resolve(raw.parent) } : {}), ...(raw.before ? { before: this.resolve(raw.before) } : {}) };
            }
        }
    }

    #one(op: WhiteboardOp): void {
        switch (op.op) {
            case 'add':
                this.#add(op);
                return;
            case 'remove':
                this.#remove(op.id);
                return;
            case 'set': {
                const e = this.elements.get(op.id);
                if (!e) return;
                if (op.id === this.rootId) return;
                Object.assign(e.attrs, op.attrs ?? {});
                for (const k of op.unset ?? []) delete e.attrs[k];
                if (op.text !== undefined) e.text = op.text;
                return;
            }
            case 'move': {
                const e = this.elements.get(op.id);
                if (!e) return;
                const parent = this.#parentKey(op.parent);
                if (parent === op.id || this.#inside(parent, op.id)) return;
                this.#unplace(op.id, e.parent);
                e.parent = parent;
                this.#place(op.id, parent, op.before);
                return;
            }
        }
    }

    /** Whether `id` lies inside `ancestor`'s subtree. */
    #inside(id: string, ancestor: string): boolean {
        let p = id;
        let n = 0;
        while (p && n++ < 10000) {
            if (p === ancestor) return true;
            p = this.elements.get(p)?.parent ?? '';
        }
        return false;
    }

    /** A root `set` (Psi resizing its canvas): the root's attributes. */
    applyRoot(op: WhiteboardOp): boolean {
        if (op.op !== 'set' || !this.rootId || op.id !== this.rootId) return false;
        Object.assign(this.rootAttrs, op.attrs ?? {});
        for (const k of op.unset ?? []) delete this.rootAttrs[k];
        return true;
    }
}

/** An undo step's ops as libtacky takes them (the stack's own `was` dropped). */
export function wireOps(ops: readonly UndoOp[]): WhiteboardOp[] {
    return ops.map((o) => {
        if (o.op !== 'add' || o.was === undefined) return o;
        const { was: _was, ...rest } = o;
        return rest;
    });
}
