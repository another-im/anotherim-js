/*
 * A stanza as libtacky puts it in an event's string argument (`muc <Error>`'s
 * `stanza`): its node, a Tcl dict written out -- `tag error attrs {type auth}
 * body {} children {{tag forbidden ...} ...}`. Read only for what no argument
 * says by itself; anything that does not read as a node is null.
 */

/** One element of such a stanza. */
export interface StanzaNode {
    tag: string;
    attrs: Record<string, string>;
    body: string;
    children: StanzaNode[];
}

/** Longer than any refusal; a stanza past it is not read. */
const MAX = 20_000;
const DEPTH = 12;

const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', f: '\f', v: '\v', a: '\u0007', b: '\b', '\n': ' ' };

/** The elements of a Tcl list as Tcl itself writes one (braces, or backslashes), or null for what is none. */
export function tclList(s: string): string[] | null {
    const out: string[] = [];
    let i = 0;
    const space = (c: string | undefined) => c !== undefined && /\s/.test(c);
    for (;;) {
        while (space(s[i])) i++;
        if (i >= s.length) return out;
        if (s[i] === '{') {
            let depth = 1;
            const from = ++i;
            for (; i < s.length && depth; i++) {
                if (s[i] === '\\') i++;
                else if (s[i] === '{') depth++;
                else if (s[i] === '}') depth--;
            }
            if (depth || (i < s.length && !space(s[i]))) return null;
            out.push(s.slice(from, i - 1));
            continue;
        }
        let word = '';
        for (; i < s.length && !space(s[i]); i++) {
            if (s[i] !== '\\') word += s[i];
            else if (++i < s.length) word += ESCAPES[s[i]!] ?? s[i];
        }
        out.push(word);
    }
}

function dict(s: string): Map<string, string> | null {
    const l = tclList(s);
    if (!l || l.length % 2) return null;
    const m = new Map<string, string>();
    for (let i = 0; i < l.length; i += 2) m.set(l[i]!, l[i + 1]!);
    return m;
}

export function stanzaNode(s: string, depth = 0): StanzaNode | null {
    if (!s || s.length > MAX || depth > DEPTH) return null;
    const d = dict(s);
    const tag = d?.get('tag');
    if (!d || !tag) return null;
    return {
        tag,
        attrs: Object.fromEntries(dict(d.get('attrs') ?? '') ?? []),
        body: d.get('body') ?? '',
        children: (tclList(d.get('children') ?? '') ?? []).map((c) => stanzaNode(c, depth + 1)).filter((c) => c !== null),
    };
}

/** `node` and all below it. */
export function* walk(node: StanzaNode): Generator<StanzaNode> {
    yield node;
    for (const c of node.children) yield* walk(c);
}
