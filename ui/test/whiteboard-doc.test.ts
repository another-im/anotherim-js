import { describe, expect, it } from 'vitest';
import { BoardDoc, newId, wireOps } from '../src/state/whiteboard-doc.js';
import { editEventOf, elementOf, opOf, sessionOf } from '../src/protocol/whiteboard.js';

/*
 * The page's model of a whiteboard (state/whiteboard-doc.ts): edits in
 * order, the tree kept bottom to top, and the inverse of each of our edits
 * -- a removed element brought back under a new id, which older undo steps
 * then reach through the alias.
 */

function doc(): BoardDoc {
    const d = new BoardDoc();
    d.load({ rev: 3, root: { id: 'root', attrs: { viewBox: '0 0 600 400' } }, elements: [] });
    return d;
}

const ids = (d: BoardDoc, p = '') => [...d.children(p)];

describe('BoardDoc', () => {
    it('loads a drawing in document order, children under their parents', () => {
        const d = new BoardDoc();
        d.load({
            rev: 7,
            root: { id: 'r0', attrs: { viewBox: '0 0 10 10' } },
            elements: [
                { id: 'g', parent: '', name: 'g', attrs: {}, text: '', author: 'a' },
                { id: 'p', parent: 'g', name: 'path', attrs: { d: 'M 0 0' }, text: '', author: '' },
                { id: 't', parent: 'r0', name: 'text', attrs: {}, text: 'hi', author: '' },
            ],
        });
        expect(d.rev).toBe(7);
        expect(d.rootAttrs.viewBox).toBe('0 0 10 10');
        expect(ids(d)).toEqual(['g', 't']);
        expect(ids(d, 'g')).toEqual(['p']);
        expect(d.ordered().map((e) => e.id)).toEqual(['g', 'p', 't']);
    });

    it('adds before a sibling, sets and unsets attributes, moves, removes a subtree', () => {
        const d = doc();
        d.apply([
            { op: 'add', id: 'a', name: 'rect', attrs: { x: '1', fill: 'none' } },
            { op: 'add', id: 'b', name: 'g' },
            { op: 'add', id: 'c', name: 'path', parent: 'b' },
            { op: 'add', id: 'z', name: 'ellipse', before: 'a' },
        ]);
        expect(ids(d)).toEqual(['z', 'a', 'b']);
        d.apply([{ op: 'set', id: 'a', attrs: { x: '2' }, unset: ['fill'], text: 'w' }]);
        expect(d.elements.get('a')).toMatchObject({ attrs: { x: '2' }, text: 'w' });
        d.apply([{ op: 'move', id: 'z', before: '' }]);
        expect(ids(d)).toEqual(['a', 'b', 'z']);
        // A move into its own subtree is refused.
        d.apply([{ op: 'move', id: 'b', parent: 'c' }]);
        expect(ids(d)).toEqual(['a', 'b', 'z']);
        d.apply([{ op: 'remove', id: 'b' }]);
        expect(d.elements.has('c')).toBe(false);
        expect(ids(d)).toEqual(['a', 'z']);
        // An edit of something gone is passed over.
        d.apply([{ op: 'set', id: 'gone', attrs: { x: '1' } }, { op: 'remove', id: 'gone' }]);
        expect(d.lastApplied).toEqual([]);
    });

    it('undoes an add, a set, a move and a remove; the re-add takes a new id and its old id follows it', () => {
        const d = doc();
        d.apply([
            { op: 'add', id: 'a', name: 'rect', attrs: { x: '1' } },
            { op: 'add', id: 'b', name: 'rect', attrs: { x: '2' } },
        ]);
        const undoSet = d.apply([{ op: 'set', id: 'a', attrs: { x: '9', y: '3' } }], true);
        expect(undoSet).toEqual([{ op: 'set', id: 'a', attrs: { x: '1' }, unset: ['y'] }]);
        d.apply(undoSet);
        expect(d.elements.get('a')!.attrs).toEqual({ x: '1' });

        const undoMove = d.apply([{ op: 'move', id: 'a', before: '' }], true);
        expect(ids(d)).toEqual(['b', 'a']);
        d.apply(undoMove);
        expect(ids(d)).toEqual(['a', 'b']);

        const undoRemove = d.apply([{ op: 'remove', id: 'a' }], true);
        expect(undoRemove).toHaveLength(1);
        const back = undoRemove[0]!;
        expect(back).toMatchObject({ op: 'add', was: 'a', name: 'rect', attrs: { x: '1' }, before: 'b' });
        expect(back.op === 'add' && back.id).not.toBe('a');
        d.apply(undoRemove);
        expect(ids(d)).toEqual([(back as { id: string }).id, 'b']);
        // The old id now names the element brought back.
        expect(d.resolve('a')).toBe((back as { id: string }).id);
        d.apply([{ op: 'set', id: 'a', attrs: { x: '5' } }]);
        expect(d.elements.get(d.resolve('a'))!.attrs.x).toBe('5');
        // What goes on the wire has no `was`.
        expect(wireOps(undoRemove)[0]).not.toHaveProperty('was');
    });

    it('brings back a removed group with its children under new ids', () => {
        const d = doc();
        d.apply([
            { op: 'add', id: 'g', name: 'g' },
            { op: 'add', id: 'p', name: 'path', parent: 'g', attrs: { d: 'M 0 0' } },
        ]);
        const undo = d.apply([{ op: 'remove', id: 'g' }], true);
        expect(undo).toHaveLength(2);
        d.apply(undo);
        const g = d.resolve('g');
        expect(g).not.toBe('g');
        expect(d.children(g).map((id) => d.elements.get(id)!.name)).toEqual(['path']);
        expect(d.resolve('p')).toBe(d.children(g)[0]);
    });

    it('takes a root set for the root, not as an element', () => {
        const d = doc();
        expect(d.applyRoot({ op: 'set', id: 'root', attrs: { viewBox: '0 0 800 600' } })).toBe(true);
        expect(d.rootAttrs.viewBox).toBe('0 0 800 600');
        expect(d.applyRoot({ op: 'set', id: 'other', attrs: {} })).toBe(false);
        expect(d.size).toBe(0);
    });

    it('makes ids libtacky takes', () => {
        const a = newId();
        expect(a).toMatch(/^[A-Za-z0-9._:-]{1,64}$/);
        expect(newId()).not.toBe(a);
    });
});

describe('the wire words', () => {
    it('reads sessions, elements, ops and Edit events defensively', () => {
        expect(sessionOf({ acc: 'a', jid: 'j', sid: 's', state: 'weird', mine: 1 })).toMatchObject({ state: 'open', mine: true, title: '', reason: '' });
        expect(sessionOf({ jid: 'j' })).toBeNull();
        expect(elementOf({ id: 'x', name: 'rect', attrs: { x: 1, y: null } })).toEqual({ id: 'x', parent: '', name: 'rect', attrs: { x: '1' }, text: '', author: '' });
        expect(opOf({ op: 'set', id: 'x', attrs: { a: '1' }, unset: ['b'] })).toEqual({ op: 'set', id: 'x', attrs: { a: '1' }, unset: ['b'] });
        expect(opOf({ op: 'move', id: 'x', before: 'y' })).toEqual({ op: 'move', id: 'x', before: 'y' });
        expect(opOf({ op: 'nope', id: 'x' })).toBeNull();
        expect(opOf({ op: 'add' })).toBeNull();
        const e = editEventOf({ acc: 'a', jid: 'j', sid: 's', mine: '1', reset: true, rev: 4, ops: [{ op: 'remove', id: 'q' }, 5] });
        expect(e).toMatchObject({ mine: true, reset: true, rev: 4, ops: [{ op: 'remove', id: 'q' }] });
    });
});
