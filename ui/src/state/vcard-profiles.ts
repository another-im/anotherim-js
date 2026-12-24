import { t } from '../i18n/index.js';
import type { JsonValue } from '../protocol/frames.js';
import type { VcardSetArgs } from '../protocol/generated/api.js';
import { Observable, errorText } from './observable.js';
import type { Store } from './store.js';
import { withHourCycle } from '../views/format.js';
import { accChatKey } from './per-account.js';

/**
 * Profile cards (vCards): what a person says about themselves, read with
 * `vcard get -jid` -- libtacky prefers their XEP-0292 vCard4 PEP item and
 * falls back to XEP-0054 vcard-temp, merged, cached in the store and
 * refreshed on a PEP notification or a new photo hash -- and our own,
 * written with `vcard set`, which publishes both. Gajim, Conversations,
 * Dino and Monal each read one of the two, so a profile edited here shows
 * in all of them.
 *
 * One cache per account and address; `vcard <Changed>` drops an entry and
 * reads it again when a view still shows it.
 */

/** Who may read our vCard4 PEP item (XEP-0292's access model): the roster, or anyone. */
export type ProfileAccess = 'contacts' | 'public';

export interface Profile {
    /** FN, the name as a whole. */
    fn: string;
    given: string;
    family: string;
    nickname: string;
    email: string[];
    tel: string[];
    url: string[];
    /** XMPP and other IM addresses (IMPP), as URIs. */
    impp: string[];
    org: string;
    orgunit: string;
    title: string;
    role: string;
    /** The address, as far as a profile gives one: the street, the postcode, a town, a region, a country. */
    street: string;
    postcode: string;
    locality: string;
    region: string;
    country: string;
    /** BDAY, as the card has it: YYYY-MM-DD, or --MM-DD without a year. */
    bday: string;
    /** NOTE (vCard4) or DESC (vcard-temp): free text about the person. */
    note: string;
    /** TZ: an IANA zone name or a UTC offset. */
    tz: string;
    /** PRONOUNS (RFC 9554). */
    pronouns: string;
    /** Where it was read from: `vcard4`, `vcardtemp`, or '' for nothing published. */
    source: string;
    /** When libtacky last stored it, ms since the epoch; 0 when never. */
    updated: number;
    /** Our own card only: who may read it. */
    access: ProfileAccess;
}

export const EMPTY_PROFILE: Readonly<Profile> = Object.freeze({
    fn: '',
    given: '',
    family: '',
    nickname: '',
    email: [],
    tel: [],
    url: [],
    impp: [],
    org: '',
    orgunit: '',
    title: '',
    role: '',
    street: '',
    postcode: '',
    locality: '',
    region: '',
    country: '',
    bday: '',
    note: '',
    tz: '',
    pronouns: '',
    source: '',
    updated: 0,
    access: 'contacts',
}) as Readonly<Profile>;

/** The fields a person edits in My profile, as `vcard set` takes them. */
export type ProfileFields = Omit<Profile, 'source' | 'updated' | 'access'>;

export const TEXT_FIELDS = [
    'fn',
    'given',
    'family',
    'nickname',
    'org',
    'orgunit',
    'title',
    'role',
    'street',
    'postcode',
    'locality',
    'region',
    'country',
    'bday',
    'note',
    'tz',
    'pronouns',
] as const;

export const LIST_FIELDS = ['email', 'tel', 'url', 'impp'] as const;

type Raw = Record<string, JsonValue | undefined>;

function str(v: JsonValue | undefined): string {
    return typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '';
}

function list(v: JsonValue | undefined): string[] {
    const xs = Array.isArray(v) ? v : typeof v === 'string' && v.trim() ? [v] : [];
    return xs.map((x) => str(x as JsonValue)).filter((x) => x !== '');
}

/**
 * A reply of `vcard get` (or an older backend's `vcard fetch`, whose card
 * has one `url`) as a Profile: every field
 * there, empty where the card says nothing, and anything else the reply
 * carries left out.
 */
export function profileFrom(raw: unknown): Profile {
    const r: Raw = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Raw) : {};
    const p: Profile = { ...EMPTY_PROFILE, email: [], tel: [], url: [], impp: [] };
    for (const k of TEXT_FIELDS) p[k] = str(r[k]);
    for (const k of LIST_FIELDS) p[k] = list(r[k]);
    // libtacky calls the about text desc (vcard-temp's DESC, vCard4's note) and the websites urls, `url` being the first.
    if (!p.note) p.note = str(r.desc);
    if (Array.isArray(r.urls)) p.url = list(r.urls);
    p.source = str(r.source);
    p.updated = Number(r.updated ?? 0) || 0;
    p.access = str(r.access) === 'public' ? 'public' : 'contacts';
    return p;
}

/** Whether the card says anything a page would show. */
export function hasProfile(p: Profile | null | undefined): boolean {
    if (!p) return false;
    return TEXT_FIELDS.some((k) => p[k] !== '') || LIST_FIELDS.some((k) => p[k].length > 0);
}

/** The editable part of a profile, every list a copy. */
export function fieldsOf(p: Profile): ProfileFields {
    const f = {} as ProfileFields;
    for (const k of TEXT_FIELDS) f[k] = p[k];
    for (const k of LIST_FIELDS) f[k] = [...p[k]];
    return f;
}

/** The address in one line, as much of it as there is: "Rüütli 1, 51007 Tartu, Estonia". */
export function placeLine(p: Profile): string {
    const town = [p.postcode, p.locality].filter((x) => x !== '').join(' ');
    return [p.street, town, p.region, p.country].filter((x) => x !== '').join(', ');
}

/** The organisation line: the unit after the name, "another.im · Apps". */
export function orgLine(p: Profile): string {
    return [p.org, p.orgunit].filter((x) => x !== '').join(' · ');
}

/** The job line: the title, and the role when it says something else. */
export function jobLine(p: Profile): string {
    return [p.title, p.role && p.role !== p.title ? p.role : ''].filter((x) => x !== '').join(' · ');
}

/**
 * The minutes east of UTC a TZ value names when it is an offset: "+02:00",
 * "-0500", "UTC+3", "GMT-03:30", "Z"; null for anything else (a zone name).
 */
export function tzOffsetMinutes(tz: string): number | null {
    const s = tz.trim();
    if (/^(?:z|utc|gmt)$/i.test(s)) return 0;
    const m = /^(?:utc|gmt)?\s*([+\-\u2212])\s*(\d{1,2})(?::?(\d{2}))?$/i.exec(s);
    if (!m) return null;
    const h = Number(m[2]);
    const min = Number(m[3] ?? 0);
    if (h > 14 || min > 59) return null;
    return (m[1] === '+' ? 1 : -1) * (h * 60 + min);
}

/**
 * The time it is now where they are, "14:05" in the reader's way of
 * writing a time, from TZ as an IANA zone ("Europe/Tallinn") or an offset
 * ("+02:00"); '' when TZ is neither.
 */
export function localTime(tz: string, now = Date.now(), locale?: string): string {
    const s = tz.trim();
    if (!s) return '';
    // The system's 12- or 24-hour clock where the shell says it, as every time in the app (views/format.ts).
    const opts = withHourCycle({ hour: '2-digit', minute: '2-digit' });
    const offset = tzOffsetMinutes(s);
    try {
        if (offset !== null) {
            return new Intl.DateTimeFormat(locale, { ...opts, timeZone: 'UTC' }).format(new Date(now + offset * 60_000));
        }
        return new Intl.DateTimeFormat(locale, { ...opts, timeZone: s }).format(new Date(now));
    } catch {
        // Not a zone this engine knows.
        return '';
    }
}

/**
 * The minutes since midnight it is now where they are (0..1439), from TZ
 * as an IANA zone or an offset; null when TZ is neither.
 */
export function minutesThere(tz: string, now = Date.now()): number | null {
    const s = tz.trim();
    if (!s) return null;
    const offset = tzOffsetMinutes(s);
    if (offset !== null) {
        const d = new Date(now + offset * 60_000);
        return d.getUTCHours() * 60 + d.getUTCMinutes();
    }
    try {
        const parts = new Intl.DateTimeFormat('en-GB', { timeZone: s, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(now));
        const h = Number(parts.find((p) => p.type === 'hour')?.value);
        const m = Number(parts.find((p) => p.type === 'minute')?.value);
        return Number.isFinite(h) && Number.isFinite(m) ? (h % 24) * 60 + m : null;
    } catch {
        // Not a zone this engine knows.
        return null;
    }
}

/** Night where they are begins at 21:00 and ends at 07:00 their time. */
export const NIGHT_FROM = 21 * 60;
export const NIGHT_UNTIL = 7 * 60;

/**
 * Whether it is night where they are: 21:00 to 06:59 their time, when the
 * chat's "The time for ... is" line shows (views/local-time-hint.ts);
 * false when TZ is neither a zone nor an offset.
 */
export function isNightThere(tz: string, now = Date.now()): boolean {
    const m = minutesThere(tz, now);
    return m !== null && (m >= NIGHT_FROM || m < NIGHT_UNTIL);
}

/**
 * The milliseconds until it is night where they are, from day; 0 while it
 * is night already, null when TZ is neither a zone nor an offset. Counted
 * on their clock's minutes, so a DST change on the way moves it by its hour
 * at most -- a caller reads isNightThere again when it fires.
 */
export function msUntilNightThere(tz: string, now = Date.now()): number | null {
    const m = minutesThere(tz, now);
    if (m === null) return null;
    if (m >= NIGHT_FROM || m < NIGHT_UNTIL) return 0;
    return (NIGHT_FROM - m) * 60_000 - (now % 60_000);
}

/**
 * The minutes east of UTC TZ is at that moment, from an IANA zone or an
 * offset; null when TZ is neither.
 */
export function utcOffsetThere(tz: string, now = Date.now()): number | null {
    const s = tz.trim();
    if (!s) return null;
    const offset = tzOffsetMinutes(s);
    if (offset !== null) return offset;
    try {
        const parts = new Intl.DateTimeFormat('en-GB', {
            timeZone: s,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hourCycle: 'h23',
        }).formatToParts(new Date(now));
        const n = (type: string) => Number(parts.find((p) => p.type === type)?.value);
        const wall = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour') % 24, n('minute'));
        if (!Number.isFinite(wall)) return null;
        return Math.round((wall - (now - (now % 60_000))) / 60_000);
    } catch {
        // Not a zone this engine knows.
        return null;
    }
}

/**
 * How many minutes their clock is ahead of the reader's at that moment
 * (behind when negative); null when TZ is neither a zone nor an offset.
 */
export function minutesAhead(tz: string, now = Date.now()): number | null {
    const there = utcOffsetThere(tz, now);
    return there === null ? null : there + new Date(now).getTimezoneOffset();
}

/**
 * The zone's short name at that moment, beside the time it is there: "EEST",
 * "WEST", "EDT" -- the abbreviation English writes, the same in every
 * language, as a time zone is named ("01:08 (EEST)", not "01:08 there");
 * "UTC+3", "UTC+5:30" where a zone has no such name or
 * TZ is an offset; '' when TZ is neither a zone nor an offset.
 */
export function zoneName(tz: string, now = Date.now()): string {
    const s = tz.trim();
    if (!s) return '';
    const utc = (min: number) => {
        if (!min) return 'UTC';
        const a = Math.abs(min);
        return `UTC${min < 0 ? '\u2212' : '+'}${Math.floor(a / 60)}${a % 60 ? `:${String(a % 60).padStart(2, '0')}` : ''}`;
    };
    const offset = tzOffsetMinutes(s);
    if (offset !== null) return utc(offset);
    let gmt = '';
    for (const locale of ['en-GB', 'en-US']) {
        try {
            const name = new Intl.DateTimeFormat(locale, { timeZone: s, timeZoneName: 'short' })
                .formatToParts(new Date(now))
                .find((p) => p.type === 'timeZoneName')?.value ?? '';
            if (name && !/^(?:GMT|UTC)[+\-\u2212]/.test(name)) return name;
            gmt ||= name;
        } catch {
            // Not a zone this engine knows.
            return '';
        }
    }
    const m = /^(?:GMT|UTC)([+\-\u2212])(\d{1,2})(?::(\d{2}))?$/.exec(gmt);
    return m ? utc((m[1] === '+' ? 1 : -1) * (Number(m[2]) * 60 + Number(m[3] ?? 0))) : gmt;
}

/**
 * `vcard set`'s arguments for our edited fields: the
 * about text is `desc`, the websites `urls`; every field is given, so an
 * emptied one is dropped, but the other chat addresses (IMPP), which the
 * editor does not show, are not, so they stay as they are.
 */
export function setArgs(acc: string, f: ProfileFields, access?: ProfileAccess): VcardSetArgs {
    const args: VcardSetArgs = access ? { acc, access } : { acc };
    for (const k of TEXT_FIELDS) if (k !== 'note') args[k] = f[k].trim();
    args.desc = f.note.trim();
    args.email = f.email.map((x) => x.trim()).filter((x) => x !== '');
    args.tel = f.tel.map((x) => x.trim()).filter((x) => x !== '');
    args.urls = f.url.map((x) => x.trim()).filter((x) => x !== '');
    return args;
}

/** A tel: link for a number as people write it: its digits, and a + in front when it had one; '' for no digits. */
export function telHref(number: string): string {
    const digits = number.replace(/[^0-9]/g, '');
    if (!digits || digits.length > 32) return '';
    return `tel:${number.trim().startsWith('+') ? '+' : ''}${digits}`;
}

/** A mailto: link for an address that looks like one; '' otherwise. */
export function mailHref(address: string): string {
    const a = address.trim().replace(/^mailto:/i, '');
    return /^[^@\s/?&=]+@[^@\s.?&=/]+(?:\.[^@\s.?&=/]+)+$/u.test(a) ? `mailto:${a}` : '';
}

/** A web address for a URL the card gives, with https:// added when it has no scheme; '' for another scheme. */
export function webHref(url: string): string {
    const u = url.trim();
    if (!u) return '';
    if (/^https?:\/\//i.test(u)) return u;
    if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return '';
    return `https://${u}`;
}

export class VcardProfiles extends Observable {
    #store: Store;
    #known = new Map<string, Profile>();
    #asking = new Set<string>();
    #failed = new Set<string>();
    /** Our own card is being written. */
    saving = false;
    /** Why the last save failed; '' when it did not. */
    error = '';

    constructor(store: Store) {
        super();
        this.#store = store;
        // libtacky has the new card stored by the time it says so: read back from its store, nothing sent.
        store.backend.on('vcard', 'Changed', (args) => this.#moved(String(args.acc ?? ''), String(args.jid ?? args.acc ?? '')));
        // What could not be read while the link was down is asked again when a page wants it.
        store.onConnected((acc) => {
            const gone = [...this.#failed].filter((k) => k.startsWith(accChatKey(acc, '')));
            for (const k of gone) this.#failed.delete(k);
            if (gone.length) this.changed();
        });
    }

    /** The card as last read; null while it is being read the first time or could not be. */
    get(acc: string, jid: string): Profile | null {
        return this.#known.get(accChatKey(acc, jid)) ?? null;
    }

    /** It is being read and nothing is known yet: the page says it is loading. */
    loading(acc: string, jid: string): boolean {
        const k = accChatKey(acc, jid);
        return !this.#known.has(k) && !this.#failed.has(k);
    }

    /** It could not be read, so what it holds is not known: not the same as a person with no card. */
    failed(acc: string, jid: string): boolean {
        return this.#failed.has(accChatKey(acc, jid));
    }

    /** Read the card once, unless it is known or being read; `force` reads it again. */
    ensure(acc: string, jid: string, force = false): void {
        if (!acc || !jid) return;
        const k = accChatKey(acc, jid);
        if (this.#asking.has(k) || (!force && (this.#known.has(k) || this.#failed.has(k)))) return;
        void this.#read(k, acc, jid);
    }

    async #read(k: string, acc: string, jid: string, cached = false): Promise<void> {
        this.#asking.add(k);
        try {
            const p = profileFrom(await this.#store.api.wire.vcard.get({ acc, jid, ...(cached ? { cached: 1 as const } : {}) }));
            this.#known.set(k, p);
            this.#failed.delete(k);
        } catch {
            // Offline, or a server that does not answer: nothing to show, and not asked again until it changes or the account connects.
            if (!this.#known.has(k)) this.#failed.add(k);
        } finally {
            this.#asking.delete(k);
            this.changed();
        }
    }

    #moved(acc: string, jid: string): void {
        if (!acc || !jid) return;
        const k = accChatKey(acc, jid);
        this.#failed.delete(k);
        // Only a card someone has looked at is read again; the rest wait to be asked.
        if (this.#known.has(k)) void this.#read(k, acc, jid, true);
    }

    /**
     * Write our own card: `vcard set` with every field (an empty one drops
     * it), and who may read it when given; left out, libtacky keeps the
     * last choice (the profile visibility's, state/profile-visibility.ts).
     * True once the server has stored it; false, with `error` set, when it
     * refused, and when our card was never read: writing every field over
     * one we do not know would empty it.
     */
    async save(acc: string, fields: ProfileFields, access?: ProfileAccess): Promise<boolean> {
        if (this.saving) return false;
        if (!this.#known.has(accChatKey(acc, acc))) {
            this.error = t('Could not read your profile.');
            this.changed();
            return false;
        }
        this.saving = true;
        this.error = '';
        this.changed();
        try {
            const p = profileFrom(await this.#store.api.wire.vcard.set(setArgs(acc, fields, access)));
            this.#known.set(accChatKey(acc, acc), p);
            this.#failed.delete(accChatKey(acc, acc));
            return true;
        } catch (err) {
            this.error = errorText(err);
            return false;
        } finally {
            this.saving = false;
            this.changed();
        }
    }
}

export function vcardProfiles(store: Store): VcardProfiles {
    return store.feature('vcard-profiles', (s) => new VcardProfiles(s));
}
