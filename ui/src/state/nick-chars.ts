import { t } from '../i18n/index.js';
import { REFUSED_RUNS } from './nick-chars-table.js';

/**
 * The characters of a room nick a server preparing JIDs with stringprep
 * (resourceprep, Unicode 3.2: ejabberd) refuses, where one preparing them
 * with PRECIS (Prosody) takes them: an emoji newer than Unicode 3.2 (🍄
 * U+1F344, 🪚 U+1FA9A) makes ejabberd's parser refuse the join's `to` as
 * "Bad value of attribute 'to' in tag <presence/> ...", a bad-request. The
 * nick is never changed unasked: the user is warned as they type, the
 * refusal is told in these words, and only the nick the profile gave (the
 * account's default) is put in a safe form by itself (state/nick-fallback.ts).
 */

/** The refused runs as [first, last] pairs, flat, ascending. */
const RUNS: Uint32Array = (() => {
    const words = REFUSED_RUNS.trim().split(/\s+/);
    const out = new Uint32Array(words.length * 2);
    words.forEach((w, i) => {
        const [a, b = a] = w.split('-');
        out[i * 2] = parseInt(a!, 16);
        out[i * 2 + 1] = parseInt(b, 16);
    });
    return out;
})();

/** Whether resourceprep refuses code point `cp`. */
export function refusedCodePoint(cp: number): boolean {
    let lo = 0;
    let hi = RUNS.length / 2 - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (cp < RUNS[mid * 2]!) hi = mid - 1;
        else if (cp > RUNS[mid * 2 + 1]!) lo = mid + 1;
        else return true;
    }
    return false;
}

/** The nick's user-perceived characters: an emoji with its tone or ZWJ parts is one. */
function graphemes(s: string): string[] {
    const Seg = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
    if (Seg) return Array.from(new Seg(undefined, { granularity: 'grapheme' }).segment(s), (x) => x.segment);
    return Array.from(s);
}

function refusedGrapheme(g: string): boolean {
    for (const ch of g) if (refusedCodePoint(ch.codePointAt(0)!)) return true;
    return false;
}

/** The characters of `nick` such a server refuses, each once, in order; [] for none. */
export function refusedNickChars(nick: string): string[] {
    const out: string[] = [];
    for (const g of graphemes(nick)) if (refusedGrapheme(g) && !out.includes(g)) out.push(g);
    return out;
}

/** The warning under a nick field while it holds such characters, '' otherwise. */
export function nickCharsWarning(nick: string): string {
    const chars = refusedNickChars(nick);
    return chars.length ? t('Some servers, including ejabberd, refuse these characters: {chars}', { chars: chars.join(' ') }) : '';
}

/** The refusal told in words: the characters named when there are any to name. */
export function nickCharsRefusal(nick: string): string {
    const chars = refusedNickChars(nick);
    return chars.length
        ? t("This server doesn't accept these characters in a nickname: {chars}. Pick another nickname.", { chars: chars.join(' ') })
        : t('The room does not take this nickname.');
}

/**
 * Whether a refusal is the server's of the nick's characters: its parser's
 * words for a `to` it cannot read (bad-request), or jid-malformed for a nick
 * holding refused characters. `text` may be the error's text or the whole
 * stanza as libtacky carries it.
 */
export function isNickCharsRefusal(condition: string, text: string, nick = ''): boolean {
    // libtacky 1.3.8 names it itself: the condition nick-not-accepted, the join's text nick_not_accepted.
    if (condition === 'nick-not-accepted' || text.split('\n')[0]!.trim() === 'nick_not_accepted') return true;
    if (/Bad value of attribute 'to'/i.test(text)) return true;
    return condition === 'jid-malformed' && refusedNickChars(nick).length > 0;
}

/**
 * `nick` without the refused characters, its spaces tidied; `fallback` (the
 * account's localpart) when nothing is left.
 */
export function safeNick(nick: string, fallback: string): string {
    const kept = graphemes(nick)
        .filter((g) => !refusedGrapheme(g))
        .join('')
        .replace(/\s+/g, ' ')
        .trim();
    return kept || fallback;
}
