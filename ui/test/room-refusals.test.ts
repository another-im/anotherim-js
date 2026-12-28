// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { stanzaNode, tclList } from '../src/protocol/node-text.js';
import { refusalStanza } from '../src/protocol/mock/fail.js';
import { refusalOf, roomRefusals } from '../src/state/room-refusals.js';
import { roomRemovals } from '../src/state/room-removals.js';
import { seededStore } from './seeded-store.js';

/*
 * What a room says as it refuses a join (issue #336), read from the stanza
 * `muc <Error>` carries: a Tcl dict, here as tclsh 9 writes one.
 */

const TELEGRAM = "tag presence ns jabber:client attrs {from room@muc.x/ann to ann@x/r type error id j1} body {} tail {} children {{tag error ns jabber:client attrs {type auth} body {} tail {} children {{tag forbidden ns urn:ietf:params:xml:ns:xmpp-stanzas attrs {} body {} tail {} children {}} {tag text ns urn:ietf:params:xml:ns:xmpp-stanzas attrs {xml:lang en} body {You are not a member of this group on Telegram: use the gateway's join command, or open the group's invite link in Telegram.} tail {} children {}}}}}";
const QUOTED = "tag presence ns jabber:client attrs {from room@muc.x/ann to ann@x/r type error id j1} body {} tail {} children {{tag error ns jabber:client attrs {type auth} body {} tail {} children {{tag forbidden ns urn:ietf:params:xml:ns:xmpp-stanzas attrs {} body {} tail {} children {}} {tag text ns urn:ietf:params:xml:ns:xmpp-stanzas attrs {xml:lang en} body A\\ \\\"quoted\\\"\\ \\{brace\\ \\\\\\ \\$x\\ \\[y\\]\\n\\ two tail {} children {}}}}}";
const OUTCAST = "tag presence ns jabber:client attrs {from room@muc.x/ann to ann@x/r type error id j1} body {} tail {} children {{tag x ns http://jabber.org/protocol/muc#user attrs {} body {} tail {} children {{tag item ns {} attrs {affiliation outcast role none} body {} tail {} children {}} {tag status ns {} attrs {code 301} body {} tail {} children {}}}} {tag error ns jabber:client attrs {type auth} body {} tail {} children {{tag forbidden ns urn:ietf:params:xml:ns:xmpp-stanzas attrs {} body {} tail {} children {}}}}}";

describe('a node written out as a Tcl dict', () => {
    it('reads lists as Tcl writes them, and refuses what is none', () => {
        expect(tclList('a {b c} {} d\\ e {f {g h}}')).toEqual(['a', 'b c', '', 'd e', 'f {g h}']);
        for (const bad of ['{a', '{a}b', 'a {b {c}']) expect(tclList(bad)).toBeNull();
        for (const bad of ['', "<presence type='error'/>", 'tag', '{', 'x'.repeat(30_000)]) expect(stanzaNode(bad)).toBeNull();
        let deep = 'tag a children {}';
        for (let i = 0; i < 40; i++) deep = `tag a children {{${deep}}}`;
        expect(stanzaNode(deep)?.tag).toBe('a');
    });

    it('has the element, its attributes and what it holds', () => {
        const n = stanzaNode(TELEGRAM)!;
        expect([n.tag, n.attrs.type, n.children[0]!.tag, n.children[0]!.attrs.type]).toEqual(['presence', 'error', 'error', 'auth']);
        expect(n.children[0]!.children.map((c) => c.tag)).toEqual(['forbidden', 'text']);
    });
});

describe("a refused join in the room's words", () => {
    it('takes its text, on one line, and a ban only where the stanza says one', () => {
        expect(refusalOf(TELEGRAM)).toEqual({ banned: false, text: "You are not a member of this group on Telegram: use the gateway's join command, or open the group's invite link in Telegram." });
        expect(refusalOf(QUOTED)).toEqual({ banned: false, text: 'A "quoted" {brace \\ $x [y] two' });
        expect(refusalOf(OUTCAST)).toEqual({ banned: true, text: '' });
        expect(refusalOf('')).toEqual({ banned: false, text: '' });
    });

    it('the mock writes the same', () => {
        expect(refusalOf(refusalStanza('forbidden', 'A "quoted" {brace \\ $x'))).toEqual({ banned: false, text: 'A "quoted" {brace \\ $x' });
        expect(refusalOf(refusalStanza('forbidden', 'Out', true))).toEqual({ banned: true, text: 'Out' });
    });

    it('is kept until the room lets us in; a ban it put us out with counts', async () => {
        const acc = 'ann@another.im';
        const { store, transport } = await seededStore({ [acc]: [] });
        roomRemovals(store);
        const r = roomRefusals(store);
        const jid = 'room@muc.another.im';
        const muc = (name: string, a: Record<string, unknown> = {}) => transport.event('muc', name, { acc, jid, ...a } as never);
        muc('Error', { error: 'forbidden', stanza: TELEGRAM });
        expect(r.get(acc, `${jid}?join`)).toMatchObject({ banned: false, text: expect.stringMatching(/^You are not a member/) });
        muc('Joined');
        expect(r.get(acc, jid)).toBeUndefined();
        muc('Left', { involuntary: 1, codes: [301, 110] });
        muc('Error', { error: 'forbidden', stanza: '' });
        expect(r.get(acc, jid)).toEqual({ banned: true, text: '' });
    });
});
