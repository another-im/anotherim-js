/*
 * A gateway contact's web app (docs/webapps.md): the pure parts shared by
 * the main page (state/webapps.ts) and the chrome (apphost/chrome.ts,
 * apphost/telegram-bridge.ts). The page is a stranger's https site in a
 * sandboxed frame of the chrome; its address carries the user's login for
 * that site (a bearer secret), so nothing here logs or keeps it.
 */

/**
 * The frame's sandbox for a web app, as Telegram Web K has it: the page is
 * a foreign origin, so it keeps its own (`allow-same-origin`, its storage
 * works); popups are allowed so that `window.open` does not throw, and the
 * shells refuse every new window anyway (desktop `on_new_window` Deny,
 * Android `onCreateWindow` false), so a link out goes through
 * `web_app_open_link` and our question. No top navigation.
 */
export const WEB_SANDBOX = 'allow-scripts allow-forms allow-modals allow-popups allow-same-origin allow-pointer-lock';

/** The same without `allow-same-origin`: a frame whose origin would be the chrome's own. */
export const WEB_SANDBOX_NO_ORIGIN = 'allow-scripts allow-forms allow-modals allow-popups allow-pointer-lock';

/**
 * A browser tab's relay page (public/web-frame.html): the page frames its
 * own origin alone, so this page of ours frames the web app and passes the
 * bridge's messages (`{webFrame: 'ready' | 'from' | 'open' | 'to'}`).
 */
export const WEB_FRAME_PAGE = 'web-frame.html';

/** The bridges this host speaks. */
export const KNOWN_BRIDGES = ['telegram'] as const;
export type Bridge = (typeof KNOWN_BRIDGES)[number];

export function knownBridge(b: string): b is Bridge {
    return (KNOWN_BRIDGES as readonly string[]).includes(b);
}

/**
 * Whether `url` may be a web app's frame: https with a host (no user part,
 * no backslash, no control character or white space), as the shells'
 * `web_url_ok` has it. `loopbackHttp`: http to localhost or 127.0.0.1 is
 * let through too -- the mock build's demo app only, never a shell's.
 */
export function webFrameOk(url: string, loopbackHttp = false): boolean {
    if (typeof url !== 'string' || url.length > 16384) return false;
    // eslint-disable-next-line no-control-regex
    if (/[\s\\\u0000-\u001f\u007f]/.test(url)) return false;
    let u: URL;
    try {
        u = new URL(url);
    } catch {
        return false;
    }
    if (u.username || u.password || !u.hostname) return false;
    if (u.protocol === 'https:') return /^https:\/\/[^/@]+/i.test(url);
    return loopbackHttp && u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1');
}

/**
 * The page's address with `tgWebAppVersion` set to 8.0 in its fragment,
 * as Web K does: apps throw on a version older than they need, and the
 * bot's check covers tgWebAppData alone. Nothing else is re-encoded.
 */
export function withBridgeVersion(url: string, version = '8.0'): string {
    const at = url.indexOf('#');
    if (at < 0) return `${url}#tgWebAppVersion=${version}`;
    const head = url.slice(0, at + 1);
    const frag = url.slice(at + 1);
    if (/(^|&)tgWebAppVersion=/.test(frag)) return head + frag.replace(/(^|&)tgWebAppVersion=[^&]*/, `$1tgWebAppVersion=${version}`);
    return head + (frag ? `${frag}&` : '') + `tgWebAppVersion=${version}`;
}

/** The site's host, for the header ("example.org"): never the path, query or fragment. */
export function siteOf(url: string): string {
    try {
        return new URL(url).host;
    } catch {
        return '';
    }
}

/**
 * The webview storage of a contact's web apps: one per account and contact
 * (its cookies and storage kept between opens, shared with no other contact
 * and no webxdc app), 32 hex digits as `instanceId` makes them, from a text
 * no webxdc instance can have.
 */
export async function webAppInstance(acc: string, bot: string): Promise<string> {
    const bytes = new TextEncoder().encode(`webapp|${acc}|${bot.toLowerCase()}`);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    let hex = '';
    for (const b of digest) hex += b.toString(16).padStart(2, '0');
    return hex.slice(0, 32);
}

/** The 15 theme parameters a page is told (`theme_changed`), each #RRGGBB. */
export const THEME_KEYS = [
    'bg_color',
    'text_color',
    'hint_color',
    'link_color',
    'button_color',
    'button_text_color',
    'secondary_bg_color',
    'header_bg_color',
    'bottom_bar_bg_color',
    'accent_text_color',
    'section_bg_color',
    'section_header_text_color',
    'section_separator_color',
    'subtitle_text_color',
    'destructive_text_color',
] as const;
export type ThemeParams = Record<(typeof THEME_KEYS)[number], string>;

/** A dark default, for when the page's own colours cannot be read. */
export const DEFAULT_THEME: ThemeParams = {
    bg_color: '#1e1f22',
    text_color: '#e6e6e6',
    hint_color: '#9a9a9a',
    link_color: '#6ab3f3',
    button_color: '#5288c1',
    button_text_color: '#ffffff',
    secondary_bg_color: '#2b2d31',
    header_bg_color: '#1e1f22',
    bottom_bar_bg_color: '#1e1f22',
    accent_text_color: '#6ab3f3',
    section_bg_color: '#2b2d31',
    section_header_text_color: '#6ab3f3',
    section_separator_color: '#3a3b40',
    subtitle_text_color: '#9a9a9a',
    destructive_text_color: '#ec3942',
};

/** A colour as #rrggbb: from #rgb, #rrggbb, #rrggbbaa, rgb() or rgba(); null for anything else. */
export function hexColor(v: string): string | null {
    const s = v.trim().toLowerCase();
    let m = /^#([0-9a-f]{3})$/.exec(s);
    if (m) return `#${[...m[1]!].map((c) => c + c).join('')}`;
    m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/.exec(s);
    if (m) return `#${m[1]}`;
    m = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})(?:[\s,/]+[\d.]+%?)?\s*\)$/.exec(s);
    if (m) {
        const n = [m[1], m[2], m[3]].map((x) => Math.min(255, Number(x)));
        return `#${n.map((x) => x.toString(16).padStart(2, '0')).join('')}`;
    }
    return null;
}

/** Strictly #RRGGBB (what a page may set a button's colour to). */
export function isHex6(v: unknown): v is string {
    return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);
}

/** A theme from colours read off the page (CSS values by our variable names); defaults where one does not read. */
export function themeFrom(read: (cssVar: string) => string): ThemeParams {
    const c = (name: string, fallback: string) => hexColor(read(name)) ?? fallback;
    const d = DEFAULT_THEME;
    const bg = c('--background', d.bg_color);
    const surface = c('--surface', d.secondary_bg_color);
    const text = c('--text-primary', d.text_color);
    const dim = c('--text-dim', d.hint_color);
    const accent = c('--accent', d.button_color);
    return {
        bg_color: bg,
        text_color: text,
        hint_color: dim,
        link_color: accent,
        button_color: accent,
        button_text_color: c('--text-on-accent', d.button_text_color),
        secondary_bg_color: surface,
        header_bg_color: bg,
        bottom_bar_bg_color: bg,
        accent_text_color: accent,
        section_bg_color: surface,
        section_header_text_color: accent,
        section_separator_color: c('--hairline', d.section_separator_color),
        subtitle_text_color: dim,
        destructive_text_color: c('--danger', d.destructive_text_color),
    };
}

/** A theme handed over (init, a change): every key present and #rrggbb, else the default's. */
export function readTheme(v: unknown): ThemeParams {
    const out = { ...DEFAULT_THEME };
    if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
    const o = v as Record<string, unknown>;
    for (const k of THEME_KEYS) if (typeof o[k] === 'string' && /^#[0-9a-f]{6}$/i.test(o[k])) out[k] = (o[k] as string).toLowerCase();
    return out;
}

/** The UTF-8 length of a string. */
export function utf8Bytes(s: string): number {
    return new TextEncoder().encode(s).length;
}

/** What `web_app_data_send` may carry: 1 to 4096 bytes (libtacky's bound). */
export const MAX_WEB_DATA = 4096;

/** libtacky's refusal words, as the reader sees them; '' when the words are none of these. */
export function webAppError(text: string, condition = ''): 'gone' | 'unsupported' | 'refused' | 'timeout' | 'other' {
    // libtacky refuses anyone but a bot of a registered gateway that speaks mtproto/1, after the gateway's own answer, whose condition is not the app's.
    if (text.includes('not a web app gateway')) return 'unsupported';
    // The condition the contact refused with, where the error named it (1.5.0): libtacky words each of them so (mtprotoapps.tcl).
    switch (condition) {
        case '':
            break;
        case 'gone':
        case 'item-not-found':
            return 'gone';
        case 'not-acceptable':
        case 'bad-request':
        case 'feature-not-implemented':
        case 'service-unavailable':
            return 'unsupported';
        case 'forbidden':
        case 'not-authorized':
        case 'registration-required':
        case 'not-allowed':
            return 'refused';
        case 'remote-server-timeout':
            return 'timeout';
        default:
            return 'other';
    }
    if (/\bgone\b/.test(text)) return 'gone';
    if (/\bunsupported\b|not acceptable/.test(text)) return 'unsupported';
    if (/\brefused\b/.test(text)) return 'refused';
    if (/timed out/.test(text)) return 'timeout';
    return 'other';
}
