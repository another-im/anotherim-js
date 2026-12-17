/**
 * A hosted app's console and network in the app's log (the owner,
 * 2026-12-17): a gateway's web app or a webxdc app that fails ("<site>
 * refused to connect") leaves lines a tester can send with the day's log
 * file, no DevTools needed. Written only while Settings › Advanced › Enable
 * logging is on (`logToFile`), under `frontend.webapp`.
 *
 * Who sees what:
 * - the shells' own hooks on the app's webview (src-tauri/src/apphost_log.rs,
 *   AppHostActivity.kt): navigations, responses, failures, a web app's
 *   console; they format, redact and budget their lines themselves and the
 *   page writes them as they come (`writeWebappLine`);
 * - the chrome, in every host (a browser tab too): what the parent of a
 *   cross-origin frame sees -- its load event and no ready from the app in
 *   time -- and an xdc app's console, hooked by webxdc.js (our own script
 *   in our own origin); those go through a session here (`WebAppLogSession`).
 *   In a browser tab that is all there is: a cross-origin frame cannot be
 *   observed from its parent.
 *
 * One line an event, `[webapp <name>] <level> <event> <url> <status>:
 * <message>`. An address loses its query and fragment (tokens and
 * Telegram's initData travel there) and a known secret's `name=value` is
 * masked, in the message too; no body, no cookie, no header but the two
 * that forbid framing. About WEBAPP_LOG_LINES a session, then one
 * "suppressed N" line. The same rules as src-tauri/src/webapp_log.rs and
 * WebAppLog.kt.
 */

export const WEBAPP_LOG_LINES = 200;
export const WEBAPP_LOG_MESSAGE = 500;
export const WEBAPP_LOG_URL = 300;
const MASK = '…';
/** A shell's line at most, in characters: a prefix, an address and a message, with room. */
const NATIVE_LINE = 1200;

export const SECRET_KEYS = [
    'tgwebappdata',
    'initdata',
    'query_id',
    'user',
    'auth_date',
    'hash',
    'signature',
    'token',
    'access_token',
    'id_token',
    'refresh_token',
    'session',
    'sid',
    'code',
    'password',
    'secret',
    'key',
    'api_key',
    'apikey',
];

/** Control characters to spaces, runs of space to one, no trailing space. */
function clean(text: string): string {
    // eslint-disable-next-line no-control-regex
    return text.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/ {2,}/g, ' ').replace(/^ +| +$/g, '');
}

/** At most `max` characters (code points), `…` at the end when cut. */
function clip(text: string, max: number): string {
    const chars = [...text];
    return chars.length <= max ? text : chars.slice(0, max - 1).join('') + MASK;
}

/** An address with its query and fragment cut, `data:` to its type alone, one line, bounded. */
export function bareUrl(url: string | null | undefined): string {
    const u = (url ?? '').trim();
    if (u.slice(0, 5).toLowerCase() === 'data:') {
        const end = u.search(/[,;]/);
        return clip(clean(end < 0 ? u : `${u.slice(0, end)},${MASK}`), WEBAPP_LOG_URL);
    }
    const cut = u.search(/[?#]/);
    return clip(clean(cut < 0 ? u : u.slice(0, cut)), WEBAPP_LOG_URL);
}

const URL_IN_TEXT = /\b(?:[a-z][a-z0-9+.-]*:\/\/|data:)[^\s"'<>`)\]}]*/gi;
const SECRET = new RegExp(`(?<![A-Za-z0-9_])(${SECRET_KEYS.join('|')})=([^\\s&"',;]*)`, 'gi');

/** Every `name=value` of a SECRET_KEYS name masked. */
export function maskSecrets(text: string): string {
    return text.replace(SECRET, (_all, name: string, value: string) => `${name}=${value ? MASK : ''}`);
}

/** Free text made safe for the log: every address in it bare, every secret's `name=value` masked, one line, bounded. */
export function redact(text: string | null | undefined): string {
    const bare = clean(text ?? '').replace(URL_IN_TEXT, (u) => bareUrl(u));
    return clip(maskSecrets(bare), WEBAPP_LOG_MESSAGE);
}

/** The app's name in the prefix: one line, no brackets, bounded. */
export function appName(name: string | null | undefined): string {
    return clip(clean((name ?? '').replace(/[[\]]/g, '')), 60) || 'app';
}

/** One line, a part left out when empty (status 0 is none). */
export function webappLine(name: string, level: string, event: string, url: string, status: number, message: string): string {
    let out = `[webapp ${appName(name)}] ${level} ${event}`;
    const u = bareUrl(url);
    if (u) out += ` ${u}`;
    if (status) out += ` ${status}`;
    const m = redact(message);
    if (m) out += `: ${m}`;
    return out;
}

/** A session's allowance: WEBAPP_LOG_LINES lines, the rest counted. */
export class LogBudget {
    #written = 0;
    #suppressed = 0;
    constructor(readonly limit = WEBAPP_LOG_LINES) {}

    take(): boolean {
        if (this.#written < this.limit) {
            this.#written++;
            return true;
        }
        this.#suppressed++;
        return false;
    }

    get suppressed(): number {
        return this.#suppressed;
    }

    /** The session's last line, when it lost any. */
    endLine(name: string): string | null {
        return this.#suppressed > 0 ? `[webapp ${appName(name)}] warning log suppressed ${this.#suppressed} more lines` : null;
    }
}

/** The page's log level for a line's: `error` stays, the rest at `warning`, the level the default log keeps. */
export function backendLevel(level: string): 'error' | 'warning' {
    return level === 'error' ? 'error' : 'warning';
}

type Sink = (level: 'error' | 'warning', line: string) => void;
let sink: Sink | null = null;
let enabled: () => boolean = () => false;

/** Where the lines go (boot.ts: the backend's log) and whether logging is on. `null` stops them. */
export function webappLogSink(s: Sink | null, on: () => boolean = () => true): void {
    sink = s;
    enabled = on;
}

/** Whether an app opened now is watched (its shell asked to hook its webview). */
export function webappLogging(): boolean {
    return !!sink && enabled();
}

/** A shell's line, formatted, redacted and budgeted there: written as it is, bounded. */
export function writeWebappLine(level: string, line: string): void {
    if (!webappLogging() || !line.startsWith('[webapp ')) return;
    sink!(backendLevel(level), clip(clean(line), NATIVE_LINE));
}

/** The page's own lines of one app: what the chrome saw, an xdc app's console. */
export class WebAppLogSession {
    #budget = new LogBudget();
    #done = false;
    constructor(readonly name: string) {}

    event(level: string, event: string, url: string, status: number, message: string): void {
        if (this.#done || !webappLogging() || !this.#budget.take()) return;
        sink!(backendLevel(level), webappLine(this.name, level, event, url, status, message));
    }

    /** The app closed: what it lost said once. */
    end(): void {
        if (this.#done) return;
        this.#done = true;
        const last = this.#budget.endLine(this.name);
        if (last && webappLogging()) sink!('warning', last);
    }
}
