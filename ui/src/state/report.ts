/**
 * The anonymous report's words: the log's text in, the same lines out with
 * nobody in them. Plain functions over strings: the sheet
 * (views/sheets/report.ts) reads the files and shows the result.
 *
 * Kept is only what the app's own code writes. Every word is looked up in
 * the literals of the log calls themselves (report-words.ts, read from the
 * sources): it stays where a whole phrase of a call stands, from one value
 * to the next, in the code's own letters, or where it is a word the code
 * puts alone between two values. A name, a message, an error from outside
 * is no such phrase, and goes, though each of its words be a word of the
 * log. So a value this file has never heard of is cut, not let through.
 * On top of that:
 *
 * - an address, a server, a nick, an id, an IP address becomes a label
 *   (`user1@server1`, `room2`, `name3`, `id4`, `ip1`), the same through one
 *   report and new in the next: the table is this object's, never written
 *   anywhere;
 * - a stanza keeps its elements, its namespaces and the attributes that
 *   hold a word of the protocol; its text always goes;
 * - every finished line is read once more by `leaks`, which knows nothing of
 *   how it was made: an `@`, an address of any kind, a known name still in
 *   it, and the whole line goes.
 *
 * A known name that is also a word of the log ("Test", "error") goes
 * wherever it stands, but for one place: inside a phrase the code itself
 * writes ("the connection was closed"), where a label in its stead would
 * tell what the name is.
 */
import { maskCodes } from '../log-mask.js';
import { ELEMENTS, IDENTS, NAMESPACES, PHRASES } from './report-words.js';

/** What the app knows the names of. */
export interface Known {
    /** Our accounts: they take the first labels. */
    accounts: readonly string[];
    /** Rooms' addresses, so their labels say room. */
    rooms: readonly string[];
    /** Other addresses. */
    jids: readonly string[];
    /** Names and nicks, each with the one address it belongs to ('' for none). */
    names: ReadonlyArray<readonly [name: string, jid: string]>;
}

const CUT = '…';
/** Private-use marks around a finished piece's number; the log's own are taken out first. */
const IN = '\uE000';
const OUT = '\uE001';
/** A line longer than this is cut there. */
const LINE_MAX = 2000;
/** No more of one record is read. */
const RECORD_MAX = 64 * 1024;

const SUB = /[\p{L}\p{M}\p{N}_]+/gu;
const lower = (s: string) => s.toLowerCase();
const subs = (s: string): string[] => (lower(s.normalize('NFKC').replace(/\p{Cf}/gu, '')).match(/[\p{L}\p{M}\p{N}]+/gu) ?? []) as string[];

/** Words from outside the sources: the system's, Tcl's and the TLS library's errors, and the protocol's conditions. */
const OUTSIDE = `connection refused\nconnection reset by peer\nconnection timed out\nconnection closed\nconnection aborted\nno route to host\nnetwork is unreachable\nhost is unreachable
network is down\nbroken pipe\noperation timed out\noperation not permitted\npermission denied\nno such file or directory\nno space left on device\ntoo many open files\naddress already in use
resource temporarily unavailable\ntemporary failure in name resolution\nname or service not known\nsoftware caused connection abort\nsocket is not connected\ninput output error\nread only file system
certificate verify failed\ncertificate has expired\nself signed certificate\nunable to get local issuer certificate\nunexpected eof while reading\nhandshake failure\nwrong version number\ndatabase is locked
while executing\ninvoked from within\nprocedure line\nbody line\nno such variable\nno such element in array\ninvalid command name\nwrong args should be\ncannot read property\nis not a function
is not defined\nis undefined\nfailed to fetch\nload failed\nbad request\nnot authorized\nitem not found\nservice unavailable\nremote server not found\nremote server timeout\nfeature not implemented
not acceptable\nnot allowed\npolicy violation\nresource constraint\ninternal server error\nregistration required\nrecipient unavailable\nundefined condition\njid malformed\nunexpected request
open failed\nwrite failed\nread failed\nos error\nEACCES\nENOENT\nEPERM\nENOSPC\nEEXIST\nEIO\nEPIPE\nECONNREFUSED\nECONNRESET\nETIMEDOUT\nENETUNREACH\nEHOSTUNREACH\nconflict\nforbidden\nsystem shutdown\nhost unknown\nhost gone\nsee other host\nconnection timeout\ninvalid xml\nnot well formed\nreset\ntemporary auth failure\ncredentials expired\naccount disabled\ninvalid mechanism\nmechanism too weak\nmalformed request\npayment required\nsubscription required\nredirect\nat line\nstarted version\ntimed out\nunhandled rejection\nuncaught error\nTypeError\nRangeError\nReferenceError\nSyntaxError\nError\nException\nAbortError\nNetworkError\nQuotaExceededError`;

/** Words that stand alone between two values. */
const LONE = 'acc chat a an and as at by for from in into is no not of on or the to was with after before ms s min h bytes kb mb kib mib hz khz fps px rows lines ok true false null none error warning info debug verbose fatal';

/** Attribute values that are the protocol's own words. */
const VALUES = new Set(
    `chat groupchat normal headline error get set result submit form cancel unavailable subscribe subscribed unsubscribe unsubscribed probe available away dnd xa auth wait modify continue
member admin owner none outcast moderator participant visitor audio video initiator responder both sendrecv sendonly recvonly inactive host srflx prflx relay udp tcp true false completed executing
session-initiate session-accept session-terminate session-info transport-info transport-replace content-add remove retrieve no-store store no-copy no-permanent-store image/png image/jpeg image/webp`.split(/\s+/),
);
const SAFE_ATTRS = new Set('type action affiliation role show media senders creator protocol direction complete stable autojoin status'.split(' '));
const ID_ATTRS = new Set('id sid origin-id stanza-id queryid tid token rid keyid hash ver cid node-id thread parent stream previd h'.split(' '));
const JID_ATTRS = new Set('to from jid by with peer room sender recipient initiator'.split(' '));
const COUNT_ATTRS = new Set('count max index code size width height priority seconds duration component generation port channels clockrate'.split(' '));

/** A key whose value is somebody's words, name, place or secret, whatever the value looks like. */
const PRIVATE =
    '(?:[a-z]+[_-])*(?:body|text|desc|description|subject|title|name|nick|nickname|fn|note|caption|label|topic|comment|emoji|filename|file|path|password|passphrase|secret|token|key|pin|otp|phone|lat|lon|latitude|longitude|geo|city|street|locality|region|country|topic|query|value|html|summary)' +
    '|[a-z]+(?:Name|Nick|Title|Text|Body|Path|Token|Key|Secret|Subject|Label)';
const PRIVATE_PAIR = new RegExp(
    // -option value, "json": value, key {braced}, key=value, key: value
    `(?<![\\p{L}\\p{N}_])(["']?)(-?)(${PRIVATE})\\1(?:(\\s*[:=]\\s*)|\\s+(?=[{"'])|(?<=-(?:${PRIVATE}))\\s+)` +
        `("(?:[^"\\\\]|\\\\.)*(?:"|$)|'[^']*(?:'|$)|\\{[^{}]*(?:\\}|$)|[^\\s"'{][^,;}\\]\\n]*?(?=\\s[\\w-]+=|[,;}\\]\\n]|$))`,
    'gu',
);

const FILE = /\.(?:jpe?g|png|gif|webp|avif|heic|bmp|svg|mp[34]|m4[av]|webm|mov|mkv|og[gav]|opus|wav|flac|pdf|docx?|xlsx?|pptx?|od[tsp]|txt|md|csv|json|xml|html?|zip|rar|7z|t?gz|xz|apk|deb|rpm|dmg|exe|msi|iso|xdc|tgs|vcf|ics|log|db|sqlite|pem|crt|key|asc|otf|ttf)$/iu;
const TLDS = /\.(?:com|org|net|im|io|me|chat|ru|ua|uk|de|fr|eu|info|dev|app|xyz|cc|co|us|biz|online|site|club|id|is|it|es|ee|nl|se|no|fi|pl|cz|at|ch|be|by|kz|lv|lt|local|lan|home|onion|arpa|test|example)$/iu;

/** A class of the platform by its whole name: `java.io.IOException`, `android.database.sqlite.SQLiteFullException`. */
const PLATFORM_CLASS =
    /^(?:java\.(?:io|lang|net|nio|security|util(?:\.concurrent)?)|javax\.(?:crypto|net(?:\.ssl)?)|android\.(?:app|content|database(?:\.sqlite)?|media|net|os|security|system|util)|kotlinx?(?:\.coroutines)?)(?:\.[A-Z][A-Za-z0-9$]*)+$/;

/**
 * When: a date, a clock time, a day's or a month's name, a time zone. A line's own time is told from the
 * report's first line (`relativeTimes`); any other would give the day and the hour back.
 */
const MONTH = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const WHEN = new RegExp(
    [
        '(?<![\\p{L}\\p{N}])\\d{4}-\\d\\d-\\d\\d(?:[T ]\\d\\d:\\d\\d(?::\\d\\d(?:[.,]\\d+)?)?)?(?:Z|[+-]\\d\\d:?\\d\\d)?(?![\\p{L}\\p{N}])',
        '(?<![\\p{L}\\p{N}.])\\d{1,2}\\.\\d{1,2}\\.(?:19|20)\\d\\d(?![\\p{L}\\p{N}.])',
        '(?<![\\p{L}\\p{N}./])\\d{1,2}/\\d{1,2}/(?:\\d{4}|\\d{2})(?![\\p{L}\\p{N}./])',
        '(?<![\\p{L}\\p{N}.:\uE000])\\d{1,2}:\\d\\d(?::\\d\\d(?:[.,]\\d+)?)?(?:\\s?[AP]\\.?M\\.?)?(?![\\p{L}\\p{N}:\uE001]|\\.\\d)',
        `(?<![\\p{L}\\p{N}])(?:\\d{1,2}\\s+)?${MONTH}\\.?(?:\\s+\\d{1,2}(?![\\d:]))?,?(?:\\s+(?:19|20)\\d\\d)?(?![\\p{L}\\p{N}])`,
        '(?<![\\p{L}\\p{N}])(?:Mon|Tues?|Wed(?:nes)?|Thu(?:rs)?|Fri|Sat(?:ur)?|Sun)(?:day)?,?(?![\\p{L}\\p{N}])',
        '(?<![\\p{L}\\p{N}])(?:GMT|UTC)?[+-]\\d\\d:?\\d\\d(?![\\p{L}\\p{N}:])',
    ].join('|'),
    'gu',
);

/** A number that reads as a moment: seconds, milliseconds or microseconds since 1970, of 2001 to 2100. */
function isEpoch(t: string): boolean {
    const n = Number(t);
    return (n >= 1e9 && n < 4.2e9) || (n >= 1e12 && n < 4.2e12) || (n >= 1e15 && n < 4.2e15);
}

/** A size to two digits: 48213 is 48000, 1.53 is 1.5. How large a file was to the byte can name the file. */
export function twoDigits(n: string): string {
    if (!/^\d+(?:\.\d+)?$/.test(n)) return n;
    const v = Number(n);
    if (n.includes('.')) return String(Number(v.toPrecision(2)));
    return n.length <= 2 ? n : String(Math.round(v / 10 ** (n.length - 2)) * 10 ** (n.length - 2));
}

const IPV4 = /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.]*\d)/;
const URL_LIKE = /[a-z][a-z0-9+.-]*:\/\/[^\s"'<>{}]*|(?<![\p{L}\p{N}:])(?:xmpp|mailto|tel|sips?|geo|data|blob|mxc|matrix|magnet|sms|callto|tg):[^\s"'<>{}]+/giu;
const TOKEN = /[^\s"'<>(){}[\],;|=]+/gu;

function isIpv6(t: string): boolean {
    if (!/^[0-9a-f:.]+(?:%[\w.-]+)?$/i.test(t) || !/[0-9a-f]/i.test(t)) return false;
    const n = (t.match(/:/g) ?? []).length;
    return /^\d\d?:\d\d:\d\d(?:\.\d+)?$/.test(t) ? false : t.includes('::') ? n <= 7 : n >= 4 && n <= 7;
}

/** The words of the log calls, looked up. */
class Words {
    /** The phrases of two words and more, by their first word. */
    readonly #phrases = new Map<string, string[][]>();
    readonly #lone = new Set(LONE.split(' '));
    readonly #all = new Set(LONE.split(' '));
    readonly idents = new Set(IDENTS.split(' '));
    readonly elements = new Set([...ELEMENTS.split(' '), ...'message presence iq body x query item error stream features r a enabled resumed failed success response challenge'.split(' ')]);
    readonly namespaces = new Set(NAMESPACES.split(' '));

    constructor() {
        // The system's errors come with a capital too: `Connection refused (os error 111)`.
        const outside = OUTSIDE.split('\n').flatMap((l) => [l, l[0]!.toUpperCase() + l.slice(1)]);
        for (const line of [...PHRASES.split('\n'), ...outside]) {
            const w = line.match(/[A-Za-z0-9_]+/g) ?? [];
            if (w.length === 1) this.#lone.add(w[0]!);
            for (const x of w) this.#all.add(lower(x));
            // A unit or a plural's letter at a phrase's start stands glued to its value in a line: `20000ms (happy eyeballs`.
            for (const p of w.length > 2 && w[0]!.length <= 2 ? [w, w.slice(1)] : [w]) {
                if (p.length < 2) continue;
                const list = this.#phrases.get(p[0]!) ?? [];
                list.push(p);
                this.#phrases.set(p[0]!, list);
            }
        }
        for (const p of 'shell frontend android boot perf console webapp start trace tacky anotherim push jlog backend client bgerror'.split(' ')) this.idents.add(p);
    }

    /** The phrases of the log calls that begin with `w`, in these very letters: `Will` and `May` are not the code's `will` and `may`. */
    from(w: string): readonly string[][] {
        return this.#phrases.get(w) ?? NONE;
    }

    /** `w` stands between two values somewhere, in these very letters. */
    lone(w: string): boolean {
        return this.#lone.has(w);
    }

    /** `w` is a word of the log calls, in whatever case. */
    has(w: string): boolean {
        return this.#all.has(lower(w));
    }

    /** A name of the code, by its look too: `MarkPending`, `chat_list`, `-jid`, `$self`; a plain lower-case word is judged as a word. */
    ident(w: string): boolean {
        if (/^\$(?:self|acc|jid|args|err|type|win|selfns|options)$/.test(w)) return true;
        if (w.startsWith('-') && /^-[a-z][\w-]*$/.test(w)) return this.idents.has(w) || this.idents.has(w.slice(1));
        return /[a-z][A-Z]|_|^[A-Z][a-z]+[A-Z]|\w-\w/.test(w) && this.idents.has(w);
    }
}

const NONE: readonly string[][] = [];

let words: Words | undefined;
const vocabulary = () => (words ??= new Words());

/** One report's anonymiser: its labels live and die with it. */
export class Anonymiser {
    readonly #w = vocabulary();
    readonly #labels = new Map<string, string>();
    readonly #counts = new Map<string, number>();
    readonly #rooms = new Set<string>();
    readonly #hosts = new Set<string>();
    readonly #hashes = new Map<string, string>();
    /** Known names by their first word, the longest first. */
    readonly #names = new Map<string, Array<{ parts: string[]; key: string }>>();
    #kept: string[] = [];

    constructor(readonly known: Known) {
        for (const r of known.rooms) this.#rooms.add(bareOf(r));
        for (const j of [...known.accounts, ...known.rooms, ...known.jids]) {
            const host = bareOf(j).split('@').pop()!;
            if (host) this.#hosts.add(hostKey(host));
        }
        for (const a of known.accounts) this.#address(a);
        const seen = new Map<string, string>();
        const take = (name: string, jid: string) => {
            const key = subs(name).join(' ');
            if (!key) return;
            seen.set(key, seen.has(key) && seen.get(key) !== jid ? '' : jid);
        };
        for (const [name, jid] of known.names) take(name, bareOf(jid));
        // A name part of an address, on its own in a line.
        for (const j of [...known.accounts, ...known.rooms, ...known.jids]) if (j.includes('@')) take(bareOf(j).split('@')[0]!, bareOf(j));
        for (const [key, jid] of seen) {
            const parts = key.split(' ');
            // A number alone tells nobody: labelling it would take every count with it.
            if (parts.every((p) => /^\d{1,4}$/.test(p))) continue;
            const list = this.#names.get(parts[0]!) ?? [];
            list.push({ parts, key: jid ? `jid:${jid}` : `name:${key}` });
            this.#names.set(parts[0]!, list);
        }
        for (const list of this.#names.values()) list.sort((a, b) => b.parts.length - a.parts.length);
    }

    /** The Android push path names an address by a hash of it (PushLog.kt): those of the addresses known, read as the address. */
    async readHashes(): Promise<void> {
        for (const jid of new Set([...this.known.accounts, ...this.known.rooms, ...this.known.jids].map(bareOf))) {
            const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(jid)));
            this.#hashes.set([...d.subarray(0, 4)].map((b) => b.toString(16).padStart(2, '0')).join(''), jid);
        }
    }

    /** One record of the log (a line, with the lines of its stanza or trace under it), anonymous. */
    record(text: string): string {
        this.#kept = [];
        text = maskCodes(text);
        const clean = (text.length > RECORD_MAX ? `${text.slice(0, RECORD_MAX)} ${CUT}` : text)
            .normalize('NFKC')
            // A run this long is a key or a picture, and slow to search.
            .replace(/[^\s"'<>{}(),;]{300,}/g, CUT)
            .replace(/[\p{Cf}\p{Co}\p{Cs}]/gu, '')
            .replace(/[^\P{Cc}\n\t]/gu, ' ')
            .replace(/[。｡．]/g, '.')
            .replace(/\\u([0-9a-f]{4})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)).replace(/[\p{Cf}\p{Co}\p{Cs}\p{Cc}]/gu, ' '))
            .replace(/\\\//g, '/')
            // `&#74;ohn` is John; one that would make a tag or a quote stays as it is written.
            .replace(/&(?:amp;)*#(?:(\d{1,7})|x([0-9a-f]{1,6}));/gi, (_all, d: string | undefined, h: string | undefined) => {
                const n = d ? Number(d) : parseInt(h!, 16);
                const c = n > 0x1f && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : ' ';
                return /[<>"'&\p{Cf}\p{Co}\p{Cc}]/u.test(c) ? ' ' : c;
            })
            .normalize('NFKC');
        const head = /^\[(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}) (verbose|debug|info|warning|error|fatal)\] /.exec(clean);
        let out = '';
        let rest = clean;
        if (head) {
            rest = clean.slice(head[0].length);
            out = head[0];
            const who = /^([^\n]*?): /.exec(rest);
            if (who && !/["'<{]/.test(who[1]!)) {
                out += `${this.#who(who[1]!)}: `;
                rest = rest.slice(who[0].length);
            }
        }
        out += this.#body(rest);
        return this.#settle(out)
            .split('\n')
            .map((l) => this.#checked(l))
            .join('\n');
    }

    /** The finished pieces put back. */
    #settle(text: string): string {
        let out = text;
        for (let i = 0; i < 6 && out.includes(IN); i++) out = out.replace(/\uE000(\d+)\uE001/g, (_, n: string) => this.#kept[Number(n)] ?? CUT);
        return out;
    }

    #checked(line: string): string {
        const short = line.length > LINE_MAX ? `${line.slice(0, LINE_MAX)}${CUT}` : line;
        if (!leaks(short, this.#hosts, this.#names)) return short;
        return `${/^\[[\d :.-]+ [a-z]+\] /.exec(short)?.[0] ?? ''}${CUT}`;
    }

    #keep(piece: string): string {
        this.#kept.push(piece);
        return `${IN}${this.#kept.length - 1}${OUT}`;
    }

    #label(kind: string, key: string): string {
        const k = `${kind}:${key}`;
        let label = this.#labels.get(k);
        if (!label) {
            const n = (this.#counts.get(kind) ?? 0) + 1;
            this.#counts.set(kind, n);
            this.#labels.set(k, (label = `${kind}${n}`));
        }
        return label;
    }

    #server(host: string): string {
        return this.#label('server', hostKey(host));
    }

    /** `user1` or `room2` for a bare address, without its server. */
    #person(bare: string): string {
        const host = bare.split('@').pop()!;
        const room = this.#rooms.has(bare) || /^(?:conference|muc|rooms?|channels?|groups?|mux|chat)\./.test(host);
        return this.#label(room ? 'room' : 'user', bare);
    }

    /** An address whole: `user1@server1/res2`. Anything not one is a cut. */
    #address(value: string): string {
        const v = value.trim().replace(/%40/gi, '@');
        if (!v) return '';
        const slash = v.indexOf('/');
        const bare = lower(slash < 0 ? v : v.slice(0, slash)).replace(/[.:]+$/, '');
        const res = slash < 0 ? '' : v.slice(slash + 1);
        const at = bare.lastIndexOf('@');
        let out: string;
        if (at > 0) out = `${this.#person(bare)}@${this.#server(bare.slice(at + 1))}`;
        else if (this.#hosts.has(hostKey(bare)) || /^[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+$/u.test(bare)) out = this.#server(bare);
        else return CUT;
        return res ? `${out}/${this.#resource(res)}` : out;
    }

    /** A resource or a room's nick: the name's own label where it is a known one. */
    #resource(res: string): string {
        const parts = subs(res);
        const known = this.#names.get(parts[0] ?? '')?.find((n) => n.parts.join(' ') === parts.join(' '));
        return known ? this.#named(known.key) : this.#label('res', lower(res));
    }

    #named(key: string): string {
        return key.startsWith('jid:') ? this.#person(key.slice(4)) : this.#label('name', key);
    }

    /** The writer of a line: `::tacky::backend.client(account).conn`, `::oo::Obj12::media`, `frontend.trace`. */
    #who(who: string): string {
        const names = (s: string) => s.replace(/[^:.]+/g, (seg) => (/^(?:\d{1,4}|oo|Obj\d+)$/.test(seg) || this.#w.idents.has(seg.replace(/\d{1,4}$/, '')) ? this.#keep(seg) : CUT));
        return who
            .split(' ')
            .map((t) => {
                // An account's own object: the account is its label, the object's names stay.
                const of = /^([^()@\s]*)\(([^()]*)\)([^()@\s]*)$/.exec(t);
                if (of) return `${names(of[1]!)}(${this.#keep(this.#address(of[2]!))})${names(of[3]!)}`;
                if (/@|%40|\\40/.test(t) || this.#hosts.has(hostKey(t))) return this.#keep(this.#address(t));
                return names(t);
            })
            .join(' ');
    }

    /** What follows the writer: prose, then perhaps a stanza. */
    #body(text: string): string {
        // `<message>` and `<Notify>` named in a sentence are words, a stanza is not.
        const t = (/<[a-z]/i.test(text) ? text.replace(/\\"/g, '"') : text).replace(/<([A-Za-z][A-Za-z]+)>(?!<)/g, (all, w: string) =>
            /^(?:message|presence|iq|redacted|none)$/.test(w) || this.#w.idents.has(all) ? this.#keep(all) : all,
        );
        const tag = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
        let out = '';
        let end = 0;
        let depth = 0;
        // A record that closes an element it never opened began inside a stanza: none of its text is the log's.
        let any = false;
        for (const m of t.matchAll(tag)) {
            if (m[1]) any ||= --depth < 0;
            else if (!m[4]) depth++;
        }
        depth = 0;
        for (const m of t.matchAll(tag)) {
            const before = t.slice(end, m.index);
            // Text between two tags is somebody's; so is what a stray closing tag closes.
            if (any || m[1]) out += before.trim() ? CUT : before;
            else out += this.#prose(before);
            any = true;
            end = m.index + m[0].length;
            if (m[1]) depth--;
            else if (!m[4]) depth++;
            const name = this.#w.elements.has(m[2]!) ? m[2]! : 'other';
            out += this.#keep(`<${m[1]}${name}${this.#attrs(m[3]!)}${m[4]}>`);
        }
        const rest = t.slice(end);
        if (any && depth > 0 && rest.trim()) return out + CUT;
        // A tag cut short: nothing in it is read.
        const open = /<\/?[A-Za-z_][\w:.-]*\s+[\w:.-]+\s*=|<!|<\?/.exec(rest);
        return out + (open ? this.#prose(rest.slice(0, open.index)) + CUT : this.#prose(rest));
    }

    #attrs(text: string): string {
        let out = '';
        for (const m of text.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
            const name = m[1]!;
            const value = (m[2] ?? m[3] ?? '').replace(/&#(\d{1,6});/g, (_, d: string) => String.fromCodePoint(Math.min(Number(d), 0x10ffff))).replace(/&(?:amp|lt|gt|quot|apos|#\w*);/g, '&');
            let v = CUT;
            if (name === 'xmlns' || name.startsWith('xmlns:') || name === 'node' || name === 'var') v = this.#w.namespaces.has(value) ? value : CUT;
            else if (JID_ATTRS.has(name)) v = VALUES.has(value) && !this.#hosts.has(hostKey(value)) ? value : this.#address(value);
            else if (SAFE_ATTRS.has(name) && VALUES.has(value)) v = value;
            else if (COUNT_ATTRS.has(name) && /^\d{1,5}$/.test(value)) v = name === 'size' ? twoDigits(value) : value;
            else if (ID_ATTRS.has(name) && value) v = /^\d{1,3}$/.test(value) ? value : this.#label('id', value);
            out += ` ${/^xmlns(?::|$)/.test(name) ? 'xmlns' : JID_ATTRS.has(name) || SAFE_ATTRS.has(name) || COUNT_ATTRS.has(name) || ID_ATTRS.has(name) || name === 'node' || name === 'var' ? name : 'other'}='${v}'`;
        }
        return out;
    }

    /** A line's sentence. */
    #prose(text: string): string {
        if (!text.trim()) return text;
        let t = text.replace(/\[webapp [^\]]*\]/g, () => this.#keep(`[webapp ${CUT}]`));
        t = t.replace(PRIVATE_PAIR, (all, q: string, dash: string, key: string, sep: string | undefined, _value: string, at: number) =>
            // `file: ` at the start is the module that speaks.
            !q && !dash && sep?.trim() === ':' && !t.slice(0, at).trim() ? all : `${q}${this.#keep(this.#w.idents.has(key) || key.split(/[_-]/).every((p) => this.#w.has(p)) ? dash + key : CUT)}${q}${sep ?? ' '}${this.#keep(CUT)}`);
        t = t.replace(/\b(pin|code|otp|passcode|password)\b(\W{0,3}(?:(?:is|was)\W{1,3})?)\d{4,}/gi, (_all, w: string, gap: string) => `${w}${gap}${this.#keep(CUT)}`);
        t = t.replace(/\b(bytes|size|\w+Bytes|total)=(\d{1,12})\b/g, (_all, w: string, n: string) => `${w}=${this.#keep(twoDigits(n))}`);
        t = t.replace(/\b(ms|\w+Ms)=(\d{5,10})\b/g, (_all, w: string, n: string) => `${w}=${this.#keep(isEpoch(n) ? CUT : n)}`);
        t = this.#shapes(t);
        // A quoted value is kept whole or, one word of it unknown, not at all but for its labels.
        t = t.replace(/"([^"\n]*)("|$)|(?<![\p{L}\p{N}])'([^'\n]*)'(?![\p{L}\p{N}])/gmu, (all, d: string | undefined, close: string | undefined, s: string | undefined, at: number) => {
            const inner = d ?? s ?? '';
            const mark = all[0]!;
            const done = this.#gate(inner, true);
            const key = d !== undefined && !done.includes(IN) && /^\s*:/.test(t.slice(at + all.length)) && (this.#w.idents.has(inner) || this.#w.has(inner));
            const trace = /^(?:\$self|::)/.test(inner);
            const labels = (done.match(/\uE000\d+\uE001/g) ?? []).filter((m) => !/^[\d.:,]+$/.test(this.#kept[Number(m.slice(1, -1))] ?? ''));
            const shown = key ? inner : trace || !done.includes(CUT) ? done : [CUT, ...labels].join(' ');
            return this.#keep(`${mark}${shown}${close === '' ? '' : mark}`);
        });
        return this.#gate(t, false);
    }

    /** Everything known by its shape: links, paths, addresses, ids. */
    #shapes(text: string): string {
        let t = text.replace(URL_LIKE, (all) => this.#keep(this.#url(all)));
        t = t.replace(WHEN, (all) => (/\d|^[A-Z]/.test(all) ? this.#keep(CUT) : all));
        t = t.replace(/(?<![\p{L}\p{N}\uE001.])(?:~|\.{1,2}|[A-Za-z]:)?(?:[\\/][^\s"'<>:;,(){}\\/\uE000]+){2,}[\\/]?/gu, () => this.#keep('<path>'));
        // Six words of digits, or one long run: a phone number, in whatever dress.
        t = t.replace(/(?<![\p{L}\p{N}.:_\uE000\/@-])\+?\(?\d[\d ().-]{5,}\d(?![\p{L}\p{N}_:@]|\.\d)/gu, (all) => {
            if (all.replace(/\D/g, '').length < 7 || IPV4.test(all)) return all;
            return this.#keep(/^\d+$/.test(all) ? this.#number(all, '') : CUT);
        });
        return t.replace(TOKEN, (all, at: number) => {
            if (all.includes(IN) && !all.includes('@')) return all;
            const tail = /[.:!?…]+$/.exec(all)?.[0] ?? '';
            const tok = tail ? all.slice(0, -tail.length) : all;
            const done = this.#token(tok, t.slice(at + all.length, at + all.length + 12));
            return done === null ? all : this.#keep(done) + tail;
        });
    }

    #url(url: string): string {
        const tail = /[.,:;!?)\]]+$/.exec(url)?.[0] ?? '';
        const u = tail ? url.slice(0, -tail.length) : url;
        if (this.#w.namespaces.has(u)) return u + tail;
        const m = /^([a-z][a-z0-9+.-]*):\/\/(?:[^/?#]*@)?([^/?#:]*)/i.exec(u);
        const scheme = lower(u.slice(0, u.indexOf(':')));
        const known = /^(?:https?|wss?|xmpps?|turns?|stuns?|aesgcm|aescbc|mxc|tauri|file|blob|data|mailto|tel|sips?|geo|matrix|socks5h?|content)$/.test(scheme) ? scheme : CUT;
        if (m) return `${known}://${m[2] ? this.#hostish(m[2]) : ''}/${CUT}`;
        if (scheme === 'xmpp') return `xmpp:${this.#address(u.slice(5).split(/[?#]/)[0]!)}`;
        return `${known}:${CUT}`;
    }

    #hostish(host: string): string {
        return IPV4.test(host) || isIpv6(host.replace(/^\[|\]$/g, '')) ? this.#label('ip', lower(host)) : this.#server(host);
    }

    /** A run without spaces: its label, a cut, or null for the words to judge. */
    #token(t: string, after: string): string | null {
        const plain = /%[0-9a-f]{2}/i.test(t) ? unescape_(t) : t;
        if (/@/.test(plain) || /\\40/.test(t)) {
            const matrix = /^[@#!]?([^@:]+:[^@/]+)$/.exec(plain.replace(/^@/, ''));
            if (plain.startsWith('@')) return matrix ? this.#label('user', lower(plain)) : this.#label('name', subs(plain).join(' ') || plain);
            const m = /^([^@]*@[^/:]*)(:\d{1,5})?(\/.*)?/.exec(plain);
            return m && m[1]!.length > 1 && !m[1]!.startsWith('@') ? this.#address(m[1]! + (m[3] ?? '')) : CUT;
        }
        if (plain !== t) return CUT;
        if (/^[!#$][^\s:]+:[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+(?::\d+)?$/u.test(t)) return this.#label(t.startsWith('$') ? 'id' : 'room', lower(t));
        if (/^#[0-9a-f]{8}$/.test(t)) {
            const jid = this.#hashes.get(t.slice(1));
            return jid ? `#${this.#person(jid)}` : `#${this.#label('id', t)}`;
        }
        const four = /^(\d{1,3}(?:\.\d{1,3}){3})(:\d{1,5}|\/\d{1,2})?$/.exec(t);
        if (four) return this.#label('ip', four[1]!);
        if (/^(?:[0-9a-f]{2}[:-]){5,}[0-9a-f]{2}$/i.test(t)) return this.#label('id', lower(t));
        if (isIpv6(t)) return this.#label('ip', lower(t));
        if (/^\d+$/.test(t)) return this.#number(t, after);
        const sized = /^(\d+(?:\.\d+)?)(B|k|KB|MB|KiB|MiB)$/.exec(t);
        if (sized) return twoDigits(sized[1]!) + sized[2]!;
        if (/^\d+(?:\.\d+)?(?:ms|s|h|%|x|px)$/.test(t)) return isEpoch(t.replace(/\D+$/, '')) ? CUT : t;
        if (/^\d{1,5}\.\d{1,3}$/.test(t)) return t;
        if (/^v?\d{1,3}\.\d{1,3}(?:\.\d{1,3})?(?:-(?:alpha|beta|rc|dev)[.\d]*)?$/.test(t)) return t;
        if (this.#w.namespaces.has(t)) return t;
        if (/^::[\w:.]+$/.test(t)) return t.replace(/[^:.]+/g, (seg) => (/^\d{1,4}$/.test(seg) || this.#w.idents.has(seg.replace(/\d{1,4}$/, '')) ? seg : CUT));
        const host = /^([^:/]+)(:\d{1,4})?(\/.*)?$/.exec(t);
        if (host && this.#hosts.has(hostKey(host[1]!))) return `${this.#server(host[1]!)}${host[2] ?? ''}${host[3] ? `/${CUT}` : ''}`;
        if (/[\w-]{20,}/.test(t) && /\d/.test(t) && !/\.[a-z]{2,}(?::\d+)?$/i.test(t)) return this.#label('id', t);
        if (/[\p{L}\p{N}]\.[\p{L}\p{N}]/u.test(t)) return this.#dotted(t);
        const w = lower(t);
        if (/\d/.test(t) && /^[\w+/=:.-]{6,}$/.test(t) && !this.#w.has(w) && !this.#w.idents.has(t) && !w.split(/[^a-z0-9]+/).every((p) => this.#w.has(p) || /^\d{1,4}$/.test(p))) return this.#label('id', t);
        return null;
    }

    /** `client.tcl`, `java.io.IOException` and `FileHandout.save:34` are the code's; a picture is a file; the rest a server. */
    #dotted(t: string): string {
        const m = /^([^:/]+)(:\d{1,5})?(\/.*)?$/.exec(t);
        if (!m) return CUT;
        const [, name, port] = m as unknown as [string, string, string | undefined];
        if (this.#w.idents.has(name)) return name + (port ?? '') + (m[3] ? `/${CUT}` : '');
        if (PLATFORM_CLASS.test(name)) return name.split('.').every((p) => !this.#names.has(lower(p))) ? name + (port ?? '') : CUT;
        const segs = name.split('.');
        if (!TLDS.test(name) && segs.some((s) => /[a-z][A-Z]|^[A-Z]|_/.test(s)) && segs.every((s) => this.#w.idents.has(s))) return name + (port ?? '');
        if (FILE.test(name)) return '<file>';
        const clean = name.replace(/\.+$/, '');
        if (/^[\p{L}\p{M}\p{N}_-]+(?:\.[\p{L}\p{M}\p{N}_-]+)+$/u.test(clean) && /\p{L}/u.test(clean.split('.').pop()!)) return `${this.#server(clean)}${port && port.length <= 5 ? port : ''}${m[3] ? `/${CUT}` : ''}`;
        return CUT;
    }

    /** A count, a time, a size: five digits or more only with their unit. */
    #number(t: string, after: string): string {
        const unit = /^\s?(ms|bytes|byte|B|s|KB|MB|KiB|MiB|rows|messages|microseconds)\b/.exec(after)?.[1];
        if (unit && /^(?:bytes?|B|KB|MB|KiB|MiB)$/.test(unit)) return t.length <= 12 ? twoDigits(t) : CUT;
        // A year alone is a date.
        if (t.length <= 4) return /^(?:19|20)\d\d$/.test(t) && !unit ? CUT : t;
        if (isEpoch(t)) return unit ? CUT : this.#label('id', t);
        return t.length <= 12 && unit ? t : /^.{6,}$/.test(t) ? this.#label('id', t) : CUT;
    }

    /** The words left: a known name to its label, a word of the log kept, any other cut. `whole`: a quoted value, judged as one. */
    #gate(text: string, whole: boolean): string {
        const found = [...text.matchAll(/\uE000\d+\uE001|[\p{L}\p{M}\p{N}_]+/gu)].map((m) => ({ at: m.index, end: m.index + m[0].length, text: m[0], low: lower(m[0]) }));
        const isWord = (i: number) => !!found[i] && !found[i]!.text.startsWith(IN);
        /** Side by side: nothing but a space or two marks between them. */
        const near = (i: number, j: number) => isWord(i) && isWord(j) && /^[\s:;,./'’()<>-]{1,3}$/.test(text.slice(found[i]!.end, found[j]!.at));
        // A word is the log's where a whole phrase of a log call stands, from a value to the next: words that only
        // follow each other somewhere in the code ("the call was ended by the") are somebody's sentence.
        const inPhrase = new Uint8Array(found.length);
        for (let i = 0; i < found.length; i++) {
            if (!isWord(i)) continue;
            for (const p of this.#w.from(found[i]!.text)) {
                let k = 1;
                while (k < p.length && isWord(i + k) && found[i + k]!.text === p[k] && /^[\s!-/:-@[-`{-~]{1,4}$/.test(text.slice(found[i + k - 1]!.end, found[i + k]!.at))) k++;
                if (k === p.length) inPhrase.fill(1, i, i + k);
            }
        }
        const phrased = (i: number) => inPhrase[i] === 1;
        let out = '';
        let end = 0;
        const sep = (to: number) => {
            out += text.slice(end, to).replace(/[^\s!-~]+/g, CUT);
        };
        for (let i = 0; i < found.length; i++) {
            const f = found[i]!;
            if (f.at < end) continue;
            sep(f.at);
            end = f.end;
            if (!isWord(i)) {
                out += f.text;
                continue;
            }
            // A name of the code: the longest run of word characters and dashes from here.
            const run = /^[\w$-]+/.exec(text.slice(/[$-]/.test(text[f.at - 1] ?? '') && !/[\w]/.test(text[f.at - 2] ?? '') ? f.at - 1 : f.at))?.[0] ?? '';
            const lead = /^[$-]/.test(run) ? 1 : 0;
            if (run && this.#w.ident(run) && !this.#nameAt(found, i)) {
                out += run.slice(lead);
                end = f.at + run.length - lead;
                continue;
            }
            const alone = !near(i - 1, i) && !near(i, i + 1);
            // A mark between two words parts them: `privacy: `, `(accepted, `.
            const beside = (j: number) => !near(Math.min(i, j), Math.max(i, j)) || /^\d+$/.test(found[j]!.text) || /[:;,()]/.test(text.slice(found[Math.min(i, j)]!.end, found[Math.max(i, j)]!.at));
            // `bytes=`, `auto=`: a value's name in a line of the page, when it is a word of the code.
            const key = text[f.end] === '=' && (this.#w.idents.has(f.text) || this.#w.has(f.text));
            const ok = /^[\w]+$/.test(f.text) && (key || phrased(i) || (this.#w.lone(f.text) && (whole ? alone : beside(i - 1) && beside(i + 1))));
            // A known name that stands as the log's own word stays that word: a label in its place would tell what the name is.
            const name = this.#nameAt(found, i);
            if (name && !(name.count === 1 && ok)) {
                out += this.#keep(this.#named(name.key));
                end = found[i + name.count - 1]!.end;
                continue;
            }
            if (/^\d+$/.test(f.text)) {
                out += this.#number(f.text, text.slice(f.end, f.end + 14));
                continue;
            }
            out += ok ? f.text : CUT;
        }
        sep(text.length);
        // One cut for a run of them: how many words a value had is its own.
        return out.replace(/…(?:[\s!-/:-@[-`{-~]*…)+/g, CUT);
    }

    /** The longest known name whose words start at `i`. */
    #nameAt(found: ReadonlyArray<{ low: string }>, i: number): { key: string; count: number } | null {
        const first = found[i]!.low;
        for (const n of this.#names.get(first) ?? []) if (n.parts.every((p, k) => found[i + k]?.low === p)) return { key: n.key, count: n.parts.length };
        // `anna_phone`: a name joined to another word.
        if (first.includes('_')) for (const p of first.split('_')) if (this.#names.get(p)?.some((n) => n.parts.length === 1)) return { key: `part:${first}`, count: 1 };
        return null;
    }
}

function unescape_(t: string): string {
    let s = t;
    for (let i = 0; i < 3 && /%[0-9a-f]{2}/i.test(s); i++) {
        try {
            s = decodeURIComponent(s);
        } catch {
            return s.replace(/%40/gi, '@');
        }
    }
    return s;
}

function bareOf(jid: string): string {
    return lower(jid.split('/')[0]!.replace(/\?join$/, '')).trim();
}

/** A host as one key whichever way it is written: IDN and punycode, a dot at its end. */
function hostKey(host: string): string {
    const h = lower(host).replace(/\.+$/, '');
    if (/^[\x21-\x7e]*$/.test(h)) return h;
    try {
        return new URL(`http://${h}`).hostname;
    } catch {
        return h;
    }
}

const LABEL = /(?<![\p{L}\p{N}_])(?:(?:user|room)\d+@server\d+(?:\/(?:res|name|user|room)\d+)?|(?:user|room|server|name|res|id|ip)\d+)(?![\p{L}\p{N}_@])/gu;

/**
 * Whether a finished line still names anyone: read apart from the rules
 * that made it, over the text as it will go out. A name made of nothing but
 * words of the log is not looked for here (the rules cut it out of place).
 */
export function leaks(line: string, hosts: ReadonlySet<string>, names: ReadonlyMap<string, ReadonlyArray<{ parts: string[] }>>): boolean {
    const w = vocabulary();
    const bare = line.replace(LABEL, ' ');
    if (/[^\s!-~…]/.test(bare)) return true;
    if (/@|%40|\\40|\\u0040/i.test(bare)) return true;
    if (IPV4.test(bare)) return true;
    for (const m of bare.matchAll(/[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]*/gi)) if (!/:\/\/ ?(?:…|\/|$)/.test(m[0]) && !w.namespaces.has(m[0].replace(/[.,:;)]+$/, ''))) return true;
    for (const m of bare.matchAll(/(?<![\w])[0-9a-f]{16,}(?![\w])|(?<![\w/+])[A-Za-z0-9+/]{40,}={0,2}/g)) if (/\d/.test(m[0]) || /^[0-9a-f]+$/.test(m[0])) return true;
    // The protocol's own namespaces name jabber.org and ns.another.im whoever writes them.
    const text = bare.replace(/(?:https?:\/\/|urn:|jabber:)[^\s"'<>]*/g, (u) => (w.namespaces.has(u.replace(/[.,:;)]+$/, '')) ? ' ' : u));
    for (const m of text.matchAll(/[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g)) if (hosts.has(lower(m[0]))) return true;
    const found = [...text.matchAll(SUB)].map((m) => lower(m[0]));
    for (let i = 0; i < found.length; i++) {
        for (const n of names.get(found[i]!) ?? []) {
            if (n.parts.every((p, k) => found[i + k] === p) && !n.parts.every((p) => w.has(p) || w.idents.has(p) || w.elements.has(p) || /^\d+$/.test(p))) return true;
        }
    }
    return false;
}

/** The first characters of a record: `[2026-12-24 04:35:00.123 `. */
const RECORD = /^\[(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)\.\d{3} /;

/** The log's text as its records, each with its time ('' for lines before the first). */
export function records(text: string): Array<{ at: string; text: string }> {
    const out: Array<{ at: string; text: string }> = [];
    for (const line of text.split('\n')) {
        const at = RECORD.exec(line)?.[1];
        if (at) out.push({ at, text: line });
        else if (out.length) out[out.length - 1]!.text += `\n${line}`;
        else if (line) out.push({ at: '', text: line });
    }
    for (const r of out) r.text = r.text.replace(/\n+$/, '');
    return out;
}

/** `d` as the log writes a time, local. */
export function logStamp(d: Date): string {
    const two = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

const STAMP = /^\[(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)\.(\d{3}) /;
/** A date or a clock time still in a line, read apart from the rules that cut them. */
const WHEN_LEFT = /\d{4}-\d\d-\d\d|(?<![\w.:])\d{1,2}:\d\d:\d\d(?![\w:])/;

/** `ms` as the report writes a time: `0:03:12.456`, `1d 02:13:05.120`. */
export function sinceStart(ms: number): string {
    const two = (n: number) => String(n).padStart(2, '0');
    const t = Math.abs(ms);
    const [d, h, m, s] = [Math.floor(t / 86_400_000), Math.floor(t / 3_600_000) % 24, Math.floor(t / 60_000) % 60, Math.floor(t / 1000) % 60];
    return `${d ? `${d}d ${two(h)}` : h}:${two(m)}:${two(s)}.${String(t % 1000).padStart(3, '0')}`;
}

/**
 * The lines with each one's time counted from the first: `[+0:03:12.456 info] `. No date, hour or time
 * zone is left: a reader who was in a room at 14:05 cannot look the line up. `span`: first to last.
 */
export function relativeTimes(lines: readonly string[]): { lines: string[]; span: string } {
    const at = (m: RegExpExecArray) => Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]), Number(m[7]));
    let first: number | undefined;
    let last = 0;
    const out = lines.map((line) => {
        const m = STAMP.exec(line);
        const rest = m ? line.slice(m[0].length) : line;
        const text = WHEN_LEFT.test(rest) ? `${/^[a-z]+\] /.exec(rest)?.[0] ?? ''}${CUT}` : rest;
        if (!m) return text;
        const ms = at(m);
        first ??= ms;
        last = ms;
        return `[${ms < first ? '-' : '+'}${sinceStart(ms - first)} ${text}`;
    });
    return { lines: out, span: sinceStart(first === undefined ? 0 : last - first).replace(/\.\d+$/, '') };
}

/** The most the report holds, in characters: the newest lines. */
export const REPORT_MAX = 2 * 1024 * 1024;

/**
 * The log's files, the newest first, read into anonymous lines, the oldest
 * line first: back to `since` ('' for all of it) or to `max` characters.
 * It gives the page its turn as it goes.
 */
export async function anonymousLines(
    files: AsyncIterable<string>,
    known: Known,
    since: string,
    max = REPORT_MAX,
    alive: () => boolean = () => true,
): Promise<{ lines: string[]; cut: boolean; span: string }> {
    const done = (back: string[], cut: boolean) => ({ ...relativeTimes(back.reverse()), cut });
    const a = new Anonymiser(known);
    await a.readHashes();
    const back: string[] = [];
    let size = 0;
    let turn = Date.now();
    for await (const file of files) {
        const list = records(file);
        for (let i = list.length - 1; i >= 0; i--) {
            const r = list[i]!;
            // What stands before a file's first stamp is the end of a record whose start is not here (the shell reads a long file from its last 8 MiB).
            if (!r.at) continue;
            if (since && r.at < since) return done(back, false);
            if (Date.now() - turn > 12) {
                await new Promise((done) => setTimeout(done, 0));
                turn = Date.now();
                if (!alive()) return { lines: [], cut: false, span: '' };
            }
            const text = a.record(r.text);
            size += text.length + 1;
            if (size > max) return done(back, true);
            for (const line of text.split('\n').reverse()) if (line.trim()) back.push(line);
        }
    }
    return done(back, false);
}
