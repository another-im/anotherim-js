/*
 * The app host's messages (docs/webxdc.md, CONTRACT of webapps-1212):
 * between the untrusted app frame and the chrome around it
 * (`readFrameMessage`), and between the chrome and the main page, which
 * owns libtacky (`ToMain`, `ToChrome`, JSON strings over an AppHostLink).
 *
 * Nothing here trusts its input: every field is checked for its type and
 * bounded, and what does not fit is dropped (an oversized payload) or cut
 * (an over-long line of words). The chrome page imports this and lit
 * alone -- never the app's store.
 */

import { MAX_WEB_DATA, knownBridge, readTheme, utf8Bytes, type Bridge, type ThemeParams } from '../protocol/webapp.js';
import { MAX_CHAT_FILE, MAX_CHAT_TEXT, MAX_DOCUMENT, MAX_INFO, MAX_NOTICE, MAX_NOTIFY, MAX_PAYLOAD, MAX_REALTIME, MAX_STORAGE, MAX_SUMMARY, appHref } from '../protocol/webxdc.js';

/** An update as the chrome passes it on: the payload JSON text, the words cut to their bounds. */
export interface UpdateOut {
    payload: string;
    info: string;
    /** Where in the app the info leads, '' for none. */
    href: string;
    document: string;
    summary: string;
    /** Whom to notify with what, `{address: text}` as JSON text; '' for nobody. */
    notify: string;
}

/** What the frame may ask of the chrome, checked (`readFrameMessage`). */
export type FrameMessage =
    | { kind: 'listen'; serial: number }
    | ({ kind: 'update' } & UpdateOut)
    | { kind: 'realtime-join' }
    | { kind: 'realtime-leave' }
    | { kind: 'realtime'; data: Uint8Array }
    | { kind: 'send-to-chat'; id: number; text: string; name: string; base64: string }
    | { kind: 'link'; url: string }
    | { kind: 'storage'; data: Record<string, string> }
    /** webxdc.js's console hook, while the app's log is watched (state/webapp-log.ts). */
    | { kind: 'console'; level: LogLevel; text: string };

/** A hosted app's log line's level. */
export type LogLevel = 'error' | 'warning' | 'info' | 'log' | 'debug';

const LOG_LEVELS: readonly string[] = ['error', 'warning', 'info', 'log', 'debug'];

/** A level as sent, or `log`. */
export function logLevel(v: unknown): LogLevel {
    return typeof v === 'string' && LOG_LEVELS.includes(v) ? (v as LogLevel) : 'log';
}

/** A console line's or an event's words at most. */
export const MAX_LOG_TEXT = 2000;

/** The UTF-8 length of a string, without encoding it. */
export function utf8Length(text: string): number {
    let n = 0;
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if (c < 0x80) n += 1;
        else if (c < 0x800) n += 2;
        else if (c >= 0xd800 && c < 0xdc00 && i + 1 < text.length) {
            n += 4;
            i++;
        } else n += 3;
    }
    return n;
}

/** At most `max` characters, never half of an emoji: the shell takes no frame with one. */
const cut = (s: string, max: number): string => (s.length > max ? s.slice(0, max).replace(/[\ud800-\udbff]$/, '') : s);

/** A line of words: a string, control characters out, at most `max` characters. */
export function line(v: unknown, max: number): string {
    if (typeof v !== 'string') return '';
    // eslint-disable-next-line no-control-regex
    const clean = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
    return cut(clean, max);
}

/** An update's `notify`, an object or its JSON text: the texts by address, each one line; '' for none, or too many. */
function notices(v: unknown): string {
    let o = v;
    if (typeof v === 'string') {
        if (!v || v.length > MAX_NOTIFY) return '';
        try {
            o = JSON.parse(v);
        } catch {
            return '';
        }
    }
    if (!isObj(o)) return '';
    const out = Object.entries(o)
        .map(([addr, text]) => [addr, typeof text === 'string' ? line(text.replace(/\s+/g, ' ').trim(), MAX_NOTICE) : ''])
        .filter(([addr, text]) => addr && text);
    const json = JSON.stringify(Object.fromEntries(out));
    return out.length && json.length <= MAX_NOTIFY ? json : '';
}

/**
 * An update's words beside its payload, each checked and bounded. A `href`
 * or `notify` that is none is left out, for libtacky refuses the whole
 * update over one, and the rest of it is to go.
 */
const words = (m: Record<string, unknown>): Omit<UpdateOut, 'payload'> => ({
    info: line(m.info, MAX_INFO),
    href: typeof m.href === 'string' ? appHref(m.href) : '',
    document: line(m.document, MAX_DOCUMENT),
    summary: line(m.summary, MAX_SUMMARY),
    notify: notices(m.notify),
});

/** Whether a value is a Uint8Array, whichever window made it. */
function isBytes(v: unknown): v is Uint8Array {
    return Object.prototype.toString.call(v) === '[object Uint8Array]';
}

/** The schemes a link out of an app may have. */
export function linkAllowed(url: string): boolean {
    if (url.length > 4096) return false;
    try {
        return ['http:', 'https:', 'mailto:', 'xmpp:'].includes(new URL(url).protocol);
    } catch {
        return false;
    }
}

/** A file name from an app: its last path part, no control characters, bounded; 'file' when none is left. */
export function fileName(v: unknown): string {
    const base = line(v, 1024).split(/[\\/]/).pop() ?? '';
    const name = cut(base.replace(/^\.+/, '').trim(), 200);
    return name || 'file';
}

/**
 * A message from the app frame, checked; null for anything that is not one
 * the host answers. The caller has made sure it came from the frame's own
 * window (`ev.source`).
 */
export function readFrameMessage(data: unknown): FrameMessage | null {
    if (!data || typeof data !== 'object') return null;
    const m = data as Record<string, unknown>;
    switch (m.webxdc) {
        case 'listen': {
            const serial = typeof m.serial === 'number' && Number.isInteger(m.serial) && m.serial >= 0 ? m.serial : 0;
            return { kind: 'listen', serial };
        }
        case 'update': {
            if (typeof m.payload !== 'string' || utf8Length(m.payload) > MAX_PAYLOAD) return null;
            try {
                JSON.parse(m.payload);
            } catch {
                return null;
            }
            return { kind: 'update', payload: m.payload, ...words(m) };
        }
        case 'realtime-join':
            return { kind: 'realtime-join' };
        case 'realtime-leave':
            return { kind: 'realtime-leave' };
        case 'realtime':
            return isBytes(m.data) && m.data.length <= MAX_REALTIME ? { kind: 'realtime', data: new Uint8Array(m.data) } : null;
        case 'send-to-chat': {
            const id = typeof m.id === 'number' && Number.isInteger(m.id) ? m.id : -1;
            const text = typeof m.text === 'string' ? m.text : '';
            const base64 = typeof m.base64 === 'string' ? m.base64 : '';
            const name = typeof m.name === 'string' && m.name ? fileName(m.name) : '';
            if (id < 0 || text.length > MAX_CHAT_TEXT) return null;
            if (base64 && (!name || base64.length > Math.ceil(MAX_CHAT_FILE / 3) * 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64))) return null;
            if (!text && !base64) return null;
            return { kind: 'send-to-chat', id, text: line(text, MAX_CHAT_TEXT), name: base64 ? name : '', base64 };
        }
        case 'link':
            return typeof m.url === 'string' && linkAllowed(m.url) ? { kind: 'link', url: m.url } : null;
        case 'storage': {
            const d = m.data;
            if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
            const out: Record<string, string> = {};
            let size = 0;
            for (const [k, v] of Object.entries(d as Record<string, unknown>)) {
                if (typeof v !== 'string') return null;
                size += utf8Length(k) + utf8Length(v);
                if (size > MAX_STORAGE) return null;
                out[k] = v;
            }
            return { kind: 'storage', data: out };
        }
        case 'console':
            return typeof m.text === 'string' ? { kind: 'console', level: logLevel(m.level), text: line(m.text, MAX_LOG_TEXT) } : null;
        default:
            return null;
    }
}

/** The chrome to the main page. */
export type ToMain =
    | { t: 'ready' }
    | { t: 'listen'; serial: number }
    | ({ t: 'update' } & UpdateOut)
    | { t: 'realtime-join' }
    | { t: 'realtime-leave' }
    | { t: 'realtime'; data: string }
    | { t: 'send-to-chat'; id: number; text: string; name: string; base64: string }
    | { t: 'link'; url: string }
    | { t: 'storage'; data: Record<string, string> }
    | { t: 'close' }
    /** A window's chrome asks to go back into the pane. */
    | { t: 'attach' }
    /** A web app's data for its contact (a reply keyboard's app, `mtproto webapp_send_data`); the app closes after it. */
    | { t: 'web-data'; data: string }
    /** A web app wants to be asked about (or no longer) before it closes. */
    | { t: 'web-closing'; confirm: boolean }
    /** An event for the app's log (init `log`): what the chrome saw of its frame, an xdc app's console. */
    | { t: 'log'; level: LogLevel; event: string; url: string; status: number; message: string };

/** One update as the frame gets it. */
export interface UpdateIn {
    serial: number;
    max_serial: number;
    payload: string;
    info: string;
    href: string;
    document: string;
    summary: string;
}

/** The words the chrome draws, in the reader's language (the main page has the catalogue). */
export interface ChromeLabels {
    close: string;
    menu: string;
    source: string;
    from: string;
    failed: string;
    /** "Attach": back into the pane. */
    attach: string;
    /** The window's own buttons, where the header is its title bar. */
    minimize?: string;
    maximize?: string;
    restore?: string;
    /** A web app's: its popups' buttons, the Back button, the question before closing. */
    ok?: string;
    cancel?: string;
    back?: string;
    closeAsk?: string;
    closeAnyway?: string;
}

/** What a chrome hosting a gateway's web app is told besides (init `web`). */
export interface WebInit {
    bridge: Bridge;
    /** A reply keyboard's app: its data may be sent, once. */
    data: boolean;
    /** The page is on the gateway's own origin (Telegram's same_origin): messages from that origin alone. */
    sameOrigin: boolean;
    theme: ThemeParams;
}

/** The main page to the chrome. */
export type ToChrome =
    | {
          t: 'init';
          name: string;
          /** A data: URL of the app's icon, '' for none. */
          icon: string;
          /** Who sent the app, for the "from" line. */
          sender: string;
          /** The app's source code address (http/https), '' for none. */
          source: string;
          labels: ChromeLabels;
          /** Where the frame loads, when the chrome was not told in its address. */
          frame?: string;
          /** Kind xdc: where under the app's root its frame starts (`appHref`), '' for index.html. */
          href?: string;
          /** The main page's colours, CSS custom properties by name. */
          theme?: Record<string, string>;
          /** A window of its own that can go back into the pane. */
          attachable?: boolean;
          /** Kind web: the bridge and its options. */
          web?: WebInit;
          /** The app's log is watched (Enable logging on): say what the frame does (`log`). */
          log?: boolean;
      }
    /** Its webview moved: to a window of its own, or over the side pane, whose header is the page's. */
    | { t: 'place'; windowed: boolean; attachable: boolean }
    | { t: 'web-theme'; theme: ThemeParams }
    | { t: 'updates'; list: UpdateIn[]; backlog: boolean }
    | { t: 'realtime'; data: string }
    | { t: 'sent'; id: number; ok: boolean; error?: string }
    | { t: 'error'; text: string };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, max = 4096): string => (typeof v === 'string' ? v.slice(0, max) : '');
const int = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0);

/** A chrome's message, read by the main page; null when it is not one. */
export function readToMain(text: string): ToMain | null {
    let m: unknown;
    try {
        m = JSON.parse(text);
    } catch {
        return null;
    }
    if (!isObj(m)) return null;
    switch (m.t) {
        case 'ready':
        case 'realtime-join':
        case 'realtime-leave':
        case 'close':
        case 'attach':
            return { t: m.t };
        case 'listen':
            return { t: 'listen', serial: int(m.serial) };
        case 'update': {
            if (typeof m.payload !== 'string' || utf8Length(m.payload) > MAX_PAYLOAD) return null;
            return { t: 'update', payload: m.payload, ...words(m) };
        }
        case 'realtime':
            return typeof m.data === 'string' && m.data.length <= Math.ceil(MAX_REALTIME / 3) * 4 ? { t: 'realtime', data: m.data } : null;
        case 'send-to-chat': {
            const f = readFrameMessage({ webxdc: 'send-to-chat', id: m.id, text: m.text, name: m.name, base64: m.base64 });
            return f && f.kind === 'send-to-chat' ? { t: 'send-to-chat', id: f.id, text: f.text, name: f.name, base64: f.base64 } : null;
        }
        case 'link':
            return typeof m.url === 'string' && linkAllowed(m.url) ? { t: 'link', url: m.url } : null;
        case 'storage': {
            const f = readFrameMessage({ webxdc: 'storage', data: m.data });
            return f && f.kind === 'storage' ? { t: 'storage', data: f.data } : null;
        }
        case 'web-data': {
            if (typeof m.data !== 'string') return null;
            const n = utf8Bytes(m.data);
            return n >= 1 && n <= MAX_WEB_DATA ? { t: 'web-data', data: m.data } : null;
        }
        case 'web-closing':
            return { t: 'web-closing', confirm: m.confirm === true };
        case 'log':
            return {
                t: 'log',
                level: logLevel(m.level),
                event: line(m.event, 40) || 'event',
                url: line(m.url, 4096),
                status: int(m.status) <= 999 ? int(m.status) : 0,
                message: line(m.message, MAX_LOG_TEXT),
            };
        default:
            return null;
    }
}

/** The main page's message, read by the chrome; null when it is not one. */
export function readToChrome(text: string): ToChrome | null {
    let m: unknown;
    try {
        m = JSON.parse(text);
    } catch {
        return null;
    }
    if (!isObj(m)) return null;
    switch (m.t) {
        case 'init': {
            const l = isObj(m.labels) ? m.labels : {};
            const theme: Record<string, string> = {};
            if (isObj(m.theme)) {
                for (const [k, v] of Object.entries(m.theme)) {
                    // Custom properties only, with values that cannot close the declaration.
                    if (/^--[a-z0-9-]{1,40}$/.test(k) && typeof v === 'string' && v.length <= 200 && !/[;{}<>]/.test(v)) theme[k] = v;
                }
            }
            const icon = str(m.icon, 2 * 1024 * 1024);
            const source = str(m.source, 2048);
            return {
                t: 'init',
                name: line(m.name, 200),
                icon: /^data:image\/(png|jpeg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=]*$/.test(icon) ? icon : '',
                sender: line(m.sender, 200),
                source: /^https?:\/\//i.test(source) && linkAllowed(source) ? source : '',
                labels: {
                    close: line(l.close, 80) || 'Close',
                    menu: line(l.menu, 80) || 'Menu',
                    source: line(l.source, 80) || 'Source code',
                    from: line(l.from, 200),
                    failed: line(l.failed, 200),
                    attach: line(l.attach, 80) || 'Attach',
                    minimize: line(l.minimize, 80) || 'Minimize',
                    maximize: line(l.maximize, 80) || 'Maximize',
                    restore: line(l.restore, 80) || 'Restore',
                    ok: line(l.ok, 80) || 'OK',
                    cancel: line(l.cancel, 80) || 'Cancel',
                    back: line(l.back, 80) || 'Back',
                    closeAsk: line(l.closeAsk, 200) || 'Close the app?',
                    closeAnyway: line(l.closeAnyway, 80) || 'Close',
                },
                attachable: m.attachable === true,
                ...(m.log === true ? { log: true } : {}),
                ...(isObj(m.web) && typeof m.web.bridge === 'string' && knownBridge(m.web.bridge)
                    ? { web: { bridge: m.web.bridge, data: m.web.data === true, sameOrigin: m.web.sameOrigin === true, theme: readTheme(m.web.theme) } }
                    : {}),
                ...(typeof m.frame === 'string' && m.frame ? { frame: str(m.frame, 2048) } : {}),
                ...(typeof m.href === 'string' && appHref(m.href) ? { href: appHref(m.href) } : {}),
                theme,
            };
        }
        case 'place':
            return { t: 'place', windowed: m.windowed === true, attachable: m.attachable === true };
        case 'updates': {
            const list: UpdateIn[] = [];
            for (const u of Array.isArray(m.list) ? m.list : []) {
                if (!isObj(u) || !int(u.serial)) continue;
                list.push({ serial: int(u.serial), max_serial: int(u.max_serial), payload: str(u.payload, MAX_PAYLOAD * 4), info: str(u.info), href: str(u.href), document: str(u.document), summary: str(u.summary) });
            }
            return { t: 'updates', list, backlog: m.backlog === true };
        }
        case 'realtime':
            return typeof m.data === 'string' ? { t: 'realtime', data: m.data } : null;
        case 'sent':
            return { t: 'sent', id: int(m.id), ok: m.ok === true, ...(typeof m.error === 'string' ? { error: line(m.error, 200) } : {}) };
        case 'error':
            return { t: 'error', text: line(m.text, 300) };
        case 'web-theme':
            return { t: 'web-theme', theme: readTheme(m.theme) };
        default:
            return null;
    }
}

/** Base64 of bytes, and back: realtime data crosses the link as text. */
export function bytesToBase64(bytes: Uint8Array): string {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
}

export function base64ToBytes(b64: string): Uint8Array {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

/** The most characters of a message in one piece: at three bytes each, under the shells' cap (apphost_logic.rs `MAX_POST_BYTES`, AppHosts.kt). */
export const MAX_PIECE = 128 * 1024;

/**
 * A message as the shells carry it: whole when it is short, else in pieces
 * the other side joins (`Joiner`), each led by where it stands: `(` the
 * first, `+` a middle one, `)` the last. A message itself is JSON and
 * starts with `{`. An app's whole history and a file for the chat are
 * longer than the shells take at once.
 */
export function pieces(message: string): string[] {
    if (message.length <= MAX_PIECE) return [message];
    const out: string[] = [];
    for (let at = 0; at < message.length; ) {
        let end = Math.min(at + MAX_PIECE, message.length);
        // Never between the halves of a surrogate pair, which no JSON carries apart.
        const last = message.charCodeAt(end - 1);
        if (end < message.length && last >= 0xd800 && last < 0xdc00) end--;
        out.push((at === 0 ? '(' : end === message.length ? ')' : '+') + message.slice(at, end));
        at = end;
    }
    return out;
}

/** The pieces of one sender's messages put together again; past `max` characters a message is dropped. */
export class Joiner {
    #parts: string[] | null = null;
    #size = 0;
    #max: number;

    constructor(max = Infinity) {
        this.#max = max;
    }

    /** What arrived: a whole message, or null while it is not there yet. */
    take(piece: string): string | null {
        const at = piece[0] ?? '';
        if (at !== '(' && at !== '+' && at !== ')') return piece;
        if (at === '(') {
            this.#parts = [];
            this.#size = 0;
        }
        if (!this.#parts) return null;
        this.#parts.push(piece.slice(1));
        this.#size += piece.length - 1;
        if (this.#size > this.#max) this.#parts = null;
        if (at !== ')' || !this.#parts) return null;
        const whole = this.#parts.join('');
        this.#parts = null;
        return whole;
    }
}

/** What a chrome may send in pieces at most: a file for the chat (MAX_CHAT_FILE, base64) and its words. */
export const MAX_JOINED = Math.ceil(MAX_CHAT_FILE / 3) * 4 + 256 * 1024;
