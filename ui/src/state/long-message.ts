import type { Mention } from '../protocol/generated/api.js';

/*
 * Long messages, hard to read in a chat and against the server's stanza
 * limit: sent as a text file, whole, or split.
 *
 * Past LONG_CHARS characters Send asks: a text file, or one message all the
 * same.
 *
 * libtacky reads the server's XEP-0478 <max-bytes/> (256 KiB when it
 * advertises none: Prosody's c2s default, ejabberd's shipped
 * max_stanza_size) and refuses a longer stanza locally -- the UTF-8 bytes
 * of the final serialised element, after OMEMO -- failing its row with
 * fail_reason `too-large`. What the recipient's server takes over
 * federation nobody can know, and OMEMO makes a body about 4/3 longer plus
 * some 150 bytes per device key. So past 32 KB of words (or less, once a
 * refusal has told us this account's server takes less) one message is not
 * offered: a text file, or numbered messages of at most 16 KB each; and
 * past FILE_ONLY_BYTES the file alone. Nothing is ever cut off silently.
 */

/** From how many characters (code points) Send asks first: some four pages, 20 KB in Cyrillic. */
export const LONG_CHARS = 10_000;
/** The most bytes of UTF-8 one message is offered for. */
export const LONG_DEFAULT_BYTES = 32 * 1024;
/** The most one part of a split message takes, in bytes of UTF-8, its number included. */
export const PART_MAX_BYTES = 16 * 1024;
/** Past this many bytes of UTF-8 the words are offered as a file alone: split, they would be a flood of messages. */
export const FILE_ONLY_BYTES = 256 * 1024;
/** What a stanza carries besides the words, OMEMO's keys and envelope among them, in bytes. */
const STANZA_ALLOWANCE = 4096;
/** The caption a text file goes with: its first line, at most this many characters. */
const CAPTION_MAX = 100;

/** How many bytes `s` takes in UTF-8 (a lone surrogate as U+FFFD's three). */
export function utf8Length(s: string): number {
    let n = 0;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c < 0x80) n += 1;
        else if (c < 0x800) n += 2;
        else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
            n += 4;
            i++;
        } else n += 3;
    }
    return n;
}

/**
 * The limit a refusal names (tacky-core's `check_sent`: "the element is N
 * bytes written, over the M this stream's server accepts in one element"),
 * else 0.
 */
export function limitFromError(error: string | undefined): number {
    const m = /over the (\d+) this stream's server accepts/.exec(error ?? '');
    return m ? Number(m[1]) : 0;
}

/** Each account's server limit as its refusals named it, in bytes; absent while none said. */
const learned = new Map<string, number>();

/** Remember what a `too-large` refusal on `acc` said its server takes. */
export function learnLimit(acc: string, error: string | undefined): void {
    const max = limitFromError(error);
    if (max > 0) learned.set(acc, max);
}

/** What `acc`'s server was last seen to take, 0 when nothing said. */
export function learnedLimit(acc: string): number {
    return learned.get(acc) ?? 0;
}

/** For the tests: forget every account's limit. */
export function forgetLimits(): void {
    learned.clear();
}

/**
 * How many bytes of words go as one message: 32 KB, or less when the server
 * takes less (`serverMax`, 0 when unknown) -- what is left of it after the
 * stanza's own allowance, shrunk by OMEMO's base64 -- never under 1 KB.
 */
export function longThreshold(serverMax = 0): number {
    if (!(serverMax > 0)) return LONG_DEFAULT_BYTES;
    const fits = Math.floor(((serverMax - STANZA_ALLOWANCE) * 3) / 4);
    return Math.max(1024, Math.min(LONG_DEFAULT_BYTES, fits));
}

/** The most one part of a split takes, under `threshold` (`longThreshold`). */
export function partLimit(threshold: number): number {
    return Math.max(256, Math.min(PART_MAX_BYTES, threshold));
}

/** Whether these words need asking about before they go: more than LONG_CHARS characters, or than `threshold` bytes. */
export function isLong(body: string, threshold = LONG_DEFAULT_BYTES): boolean {
    if (utf8Length(body) > threshold) return true;
    // No more code points than UTF-16 units: the short need no count.
    if (body.length <= LONG_CHARS) return false;
    let n = 0;
    for (const _ of body) if (++n > LONG_CHARS) return true;
    return false;
}

/** One part of a split message: its words with their number, and where its words were in the whole. */
export interface Part {
    /** What is sent: the words, then " (i/N)". */
    text: string;
    /** Where the part's words start in the whole, in code points (for its mentions). */
    from: number;
    /** How many code points of the whole the words are. */
    length: number;
}

/**
 * The text's grapheme clusters, so a hard cut never parts an emoji from its
 * modifier. Read a piece at a time: V8 copies the whole string it is given
 * for each cluster, minutes for 256 KB.
 */
function graphemes(text: string): string[] {
    const Seg = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => { segment(s: string): Iterable<{ segment: string }> } }).Segmenter;
    if (!Seg) return Array.from(text);
    const seg = new Seg(undefined, { granularity: 'grapheme' });
    const out: string[] = [];
    let size = 512;
    for (let pos = 0; pos < text.length; ) {
        // Never ended between the halves of a surrogate pair.
        const cut = pos + size + ((text.charCodeAt(pos + size - 1) & 0xfc00) === 0xd800 ? 1 : 0);
        const got = Array.from(seg.segment(text.slice(pos, cut)), (s) => s.segment);
        if (cut < text.length) {
            // The last may run on past the piece: it opens the next one.
            got.pop();
            if (!got.length) {
                size *= 2;
                continue;
            }
        }
        for (const g of got) {
            out.push(g);
            pos += g.length;
        }
        size = 512;
    }
    return out;
}

const PARAGRAPH = /\n[ \t]*\n\s*/g;
const LINE = /\n\s*/g;
const SENTENCE = /[.!?…。！？][)"'»”’]*\s+/g;
const WORD = /\s+/g;

/**
 * Where to cut `window` (the most of the rest that fits), as an index into
 * it: after the last paragraph break, else line break, else sentence, else
 * word that lies in its second half; 0 when there is none.
 */
function cutIn(window: string): number {
    const half = window.length / 2;
    for (const re of [PARAGRAPH, LINE, SENTENCE, WORD]) {
        let at = 0;
        re.lastIndex = 0;
        for (let m = re.exec(window); m; m = re.exec(window)) {
            // A separator at the window's very end may run on past it: the
            // cut is still where it starts.
            if (m.index > 0) at = m.index + m[0].length;
        }
        if (at > half) return at;
    }
    return 0;
}

/** The whole text cut so that each piece's words, with `reserve` bytes more, fit in `max`. */
function cutAll(text: string, max: number, reserve: number): Array<{ start: number; end: number }> {
    const g = graphemes(text);
    const room = Math.max(1, max - reserve);
    const pieces: Array<{ start: number; end: number }> = [];
    // `i` counts graphemes, `pos` the UTF-16 index they start at.
    let i = 0;
    let pos = 0;
    while (i < g.length) {
        // Leading white space goes: a part starts with words.
        while (i < g.length && /^\s+$/u.test(g[i]!)) pos += g[i++]!.length;
        if (i >= g.length) break;
        let j = i;
        let bytes = 0;
        let end = pos;
        while (j < g.length && bytes + utf8Length(g[j]!) <= room) {
            bytes += utf8Length(g[j]!);
            end += g[j]!.length;
            j++;
        }
        // A grapheme bigger than the room on its own still goes, alone.
        if (j === i) {
            end += g[j]!.length;
            j++;
        }
        if (j < g.length) {
            const window = text.slice(pos, end);
            const at = cutIn(window);
            if (at > 0) {
                // Back to the grapheme the cut falls on.
                let k = i;
                let p = pos;
                while (k < j && p < pos + at) p += g[k++]!.length;
                j = k;
                end = p;
            }
        }
        const words = text.slice(pos, end).trimEnd();
        if (words) pieces.push({ start: pos, end: pos + words.length });
        i = j;
        pos = end;
    }
    return pieces;
}

/**
 * The text cut into numbered parts of at most `maxBytes` of UTF-8 each,
 * the number " (i/N)" included: at a paragraph's end where one is near
 * the limit, else a line's, a sentence's, a word's, else between two
 * characters (never inside one, nor inside an emoji's sequence). Each
 * part's own words keep their place in the whole (`from`, `length`), so
 * its mentions can follow it. Words that fit whole are one part, numbered
 * all the same only when there are more.
 */
export function splitMessage(text: string, maxBytes = PART_MAX_BYTES): Part[] {
    const body = text.trim();
    if (!body) return [];
    if (utf8Length(body) <= maxBytes) return [{ text: body, from: 0, length: Array.from(body).length }];
    // The number's room depends on how many parts there are: grown until
    // the count fits the digits it was reserved for.
    let digits = 1;
    let pieces = cutAll(body, maxBytes, ` (${'9'.repeat(digits)}/${'9'.repeat(digits)})`.length);
    while (String(pieces.length).length > digits) {
        digits = String(pieces.length).length;
        pieces = cutAll(body, maxBytes, ` (${'9'.repeat(digits)}/${'9'.repeat(digits)})`.length);
    }
    const n = pieces.length;
    let cp = 0;
    let at = 0;
    return pieces.map((p, i) => {
        cp += Array.from(body.slice(at, p.start)).length;
        const words = body.slice(p.start, p.end);
        const length = Array.from(words).length;
        const part = { text: `${words} (${i + 1}/${n})`, from: cp, length };
        cp += length;
        at = p.end;
        return part;
    });
}

/** The mentions that lie in `part`, counted from its own start. */
export function partMentions(mentions: readonly Mention[], part: Part): Mention[] {
    return mentions
        .filter((m) => m.end > m.begin && m.begin >= part.from && m.end <= part.from + part.length)
        .map((m) => ({ ...m, begin: m.begin - part.from, end: m.end - part.from }));
}

/** The caption a text file of these words goes with: their first line, cut at about 100 characters. */
export function textFileCaption(body: string): string {
    const line = body.trim().split('\n', 1)[0]!.trim();
    const chars = Array.from(line);
    if (chars.length <= CAPTION_MAX) return line;
    const cut = chars.slice(0, CAPTION_MAX).join('');
    const space = cut.lastIndexOf(' ');
    return `${(space > CAPTION_MAX / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** The name a text file of words goes under. */
export const TEXT_FILE = 'message.txt';

/** The words as `message.txt`, UTF-8 plain text, to go by the file path. */
export function textFile(body: string): File {
    return new File([body], TEXT_FILE, { type: 'text/plain' });
}
