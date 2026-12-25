import { shownJid } from '../protocol/jid.js';

/*
 * How a notice names somebody the person has no name for: the address, with
 * the name they give themselves before it, never that name alone. A line of
 * a phone's shade shows some forty characters and cuts the end, so both are
 * fitted into that here and the address keeps its domain's end, which says
 * whose server it is: first the name gives way, then the address's local
 * part, then its domain's front. The shells do the same (push_notice.rs,
 * NoticeWho.kt), tested by the same cases.
 */

/** The most characters of such a title. */
export const TITLE_MAX = 40;
/** The most of an address beside a name, and the fewest of the name. */
const BESIDE_MAX = 26;
const NAME_MIN = 10;

/** A name of somebody's own choosing on one line: no controls, nothing invisible, no direction marks that would turn the address round. */
export function plainWords(s: string): string {
    return s
        .replace(/\p{Cf}+/gu, '')
        .replace(/[\s\p{Cc}]+/gu, ' ')
        .trim();
}

function cut(s: string, max: number): string {
    const c = [...s];
    return c.length <= max ? s : `${c.slice(0, max - 1).join('').trimEnd()}…`;
}

/** An address in at most `max` characters, the end of its domain always there. */
export function fitted(address: string, max = TITLE_MAX): string {
    const c = [...address];
    if (c.length <= max) return address;
    const at = c.lastIndexOf('@');
    if (at <= 0) return `…${c.slice(1 - max).join('')}`;
    const domain = c.slice(at + 1);
    const room = max - domain.length - 2;
    if (room >= 3) return `${c.slice(0, room).join('')}…@${domain.join('')}`;
    return `${c.slice(0, Math.min(3, at)).join('')}…@…${domain.slice(6 - max).join('')}`;
}

/** "Name (address)" in one line of a notice; the address alone where the name is none or the address again. */
export function noticeWho(name: string, address: string): string {
    const said = plainWords(name);
    if (!address) return said;
    if (!said || said.toLowerCase() === address.toLowerCase()) return fitted(address);
    const beside = fitted(address, BESIDE_MAX);
    return `${cut(said, Math.max(NAME_MIN, TITLE_MAX - 3 - [...beside].length))} (${beside})`;
}

/** `noticeWho` for a JID as it comes from the server. `after`: how many characters stand before it in the line; where both do not fit then, the address alone. */
export function whoIs(name: string, jid: string, after = 0): string {
    const address = shownJid(jid);
    const who = noticeWho(name.toLowerCase() === jid.toLowerCase() ? '' : name, address);
    const max = TITLE_MAX - after;
    return [...who].length <= max ? who : fitted(address, max);
}
