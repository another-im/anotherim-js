/*
 * What a text field needs to know about a JID before there is anything to
 * send: `Jid.qml`. tacky's jid.tcl stays the authority on JIDs, but asking it
 * would be a round trip per keystroke, so the sheets with a JID box answer
 * this much themselves.
 */

/**
 * Lower case and without resource or query: the form tacky stores and the
 * list keys by, so a typed resource does not open a second chat beside the
 * one already there.
 */
export function bareJid(text: string): string {
    const raw = text.trim().toLowerCase();
    const cut = raw.search(/[/?]/);
    return cut < 0 ? raw : raw.slice(0, cut);
}

/** Enough to enable an OK button on: a localpart, an @ and a domain. */
export function plausibleJid(jid: string): boolean {
    return /^[^@\s]+@[^@\s]+$/.test(jid);
}
