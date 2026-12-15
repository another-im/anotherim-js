import { line } from './protocol.js';
import { MAX_WEB_DATA, isHex6, utf8Bytes, type ThemeParams } from '../protocol/webapp.js';

/*
 * The in-frame protocol of a gateway's web app whose gateway names the
 * bridge `telegram` (docs/webapps.md): the page speaks Telegram's
 * telegram-web-app.js events, `{eventType, eventData}` as JSON strings by
 * postMessage, and the chrome answers in kind.
 *
 * What is handled is DESIGN §4.4's minimal set: ready, theme, viewport and
 * safe areas, expand, the main, secondary and back buttons (drawn by the
 * chrome), closing confirmation, close, data_send (a reply keyboard's app
 * only), links (asked about, one a second), a popup of ours. Every other
 * request gets the answer Telegram Web A gives when it declines, so that a
 * page waiting on it does not hang; anything unknown is dropped silently.
 *
 * The chrome hands in only messages whose source is the frame's window
 * (and, for a same-origin app, whose origin is the page's): this class
 * checks every field again and trusts nothing of the page.
 */

/** A button the chrome draws under the page. */
export interface WebButton {
    visible: boolean;
    active: boolean;
    progress: boolean;
    text: string;
    /** #RRGGBB, '' for the theme's. */
    color: string;
    textColor: string;
}

export interface WebButtons {
    main: WebButton;
    secondary: WebButton & { position: 'left' | 'right' | 'top' | 'bottom' };
    back: boolean;
}

export interface PopupButton {
    id: string;
    type: 'default' | 'ok' | 'close' | 'cancel' | 'destructive';
    text: string;
}

export interface WebPopup {
    title: string;
    message: string;
    buttons: PopupButton[];
}

/** What the bridge asks of the chrome around it. */
export interface BridgeHost {
    /** A JSON string to the page. */
    toFrame(text: string): void;
    /** The buttons changed: draw them. */
    buttons(b: WebButtons): void;
    /** Show our popup; answer with `popupClosed`. */
    popup(p: WebPopup): void;
    /** The page's visible size in CSS px (its frame, less what the keyboard covers); 0 before it is laid out. */
    viewport(): { width: number; height: number };
    /** An address out (http/https), for the main page to ask about. */
    link(url: string): void;
    /** The reply keyboard's data, for the main page to send; the app closes after it. */
    data(text: string): void;
    /** The page asks to close. */
    close(): void;
    /** The page wants (or no longer wants) to be asked before it closes. */
    confirmClose(on: boolean): void;
    /** The page said it is ready. */
    ready(): void;
}

export interface BridgeOptions {
    /** A reply keyboard's app: `web_app_data_send` is taken (once). */
    data: boolean;
    theme: ThemeParams;
    now?: () => number;
}

/** The longest message a page may post. */
const MAX_EVENT = 64 * 1024;
/** Popups: three in any three seconds. */
const POPUP_WINDOW_MS = 3000;
const POPUP_MAX = 3;
/** Links out: one a second. */
const LINK_EVERY_MS = 1000;
/** A size that has held this long is told stable (a keyboard's or a rotation's animation is over). */
export const VIEWPORT_SETTLE_MS = 150;

interface Viewport {
    height: number;
    width: number;
    stable: boolean;
}

const hidden = (): WebButton => ({ visible: false, active: true, progress: false, text: '', color: '', textColor: '' });

/** The declines (Telegram Web A's), by request: the event answered and its data. */
const DECLINED: Record<string, (d: Record<string, unknown>) => [string, Record<string, unknown>] | null> = {
    web_app_request_write_access: () => ['write_access_requested', { status: 'cancelled' }],
    web_app_request_phone: () => ['phone_requested', { status: 'cancelled' }],
    web_app_open_invoice: (d) => ['invoice_closed', { slug: line(d.slug, 256), status: 'cancelled' }],
    web_app_invoke_custom_method: (d) => ['custom_method_invoked', { req_id: reqId(d), error: 'UNSUPPORTED' }],
    web_app_read_text_from_clipboard: (d) => ['clipboard_text_received', { req_id: reqId(d), data: null }],
    web_app_biometry_get_info: () => ['biometry_info_received', { available: false }],
    web_app_biometry_request_access: () => ['biometry_info_received', { available: false }],
    web_app_biometry_request_auth: () => ['biometry_auth_requested', { status: 'failed' }],
    web_app_biometry_update_token: () => ['biometry_token_updated', { status: 'failed' }],
    web_app_check_location: () => ['location_checked', { available: false }],
    web_app_request_location: () => ['location_requested', { available: false }],
    web_app_device_storage_save_key: (d) => ['device_storage_failed', { req_id: reqId(d), error: 'UNSUPPORTED' }],
    web_app_device_storage_get_key: (d) => ['device_storage_failed', { req_id: reqId(d), error: 'UNSUPPORTED' }],
    web_app_device_storage_clear: (d) => ['device_storage_failed', { req_id: reqId(d), error: 'UNSUPPORTED' }],
    web_app_secure_storage_save_key: (d) => ['secure_storage_failed', { req_id: reqId(d), error: 'UNSUPPORTED' }],
    web_app_secure_storage_get_key: (d) => ['secure_storage_failed', { req_id: reqId(d), error: 'UNSUPPORTED' }],
    web_app_secure_storage_restore_key: (d) => ['secure_storage_failed', { req_id: reqId(d), error: 'UNSUPPORTED' }],
    web_app_secure_storage_clear: (d) => ['secure_storage_failed', { req_id: reqId(d), error: 'UNSUPPORTED' }],
    web_app_start_accelerometer: () => ['accelerometer_failed', { error: 'UNSUPPORTED' }],
    web_app_start_gyroscope: () => ['gyroscope_failed', { error: 'UNSUPPORTED' }],
    web_app_start_device_orientation: () => ['device_orientation_failed', { error: 'UNSUPPORTED' }],
    web_app_request_fullscreen: () => ['fullscreen_failed', { error: 'UNSUPPORTED' }],
    web_app_add_to_home_screen: () => ['home_screen_failed', { error: 'UNSUPPORTED' }],
    web_app_check_home_screen: () => ['home_screen_checked', { status: 'unsupported' }],
    web_app_set_emoji_status: () => ['emoji_status_failed', { error: 'UNSUPPORTED' }],
    web_app_request_emoji_status_access: () => ['emoji_status_access_requested', { status: 'cancelled' }],
    web_app_request_file_download: () => ['file_download_requested', { status: 'cancelled' }],
    web_app_open_scan_qr_popup: () => ['scan_qr_popup_closed', {}],
    web_app_send_prepared_message: () => ['prepared_message_failed', { error: 'UNSUPPORTED' }],
    web_app_request_chat: (d) => ['requested_chat_failed', { req_id: reqId(d), error: 'UNSUPPORTED' }],
};

/**
 * Requests taken without an answer: haptics, colours (the chrome keeps
 * ours), and what has no reply event (OAuth's `oauth_request` gets no
 * `oauth_supported`, so a page learns there is no OAuth here).
 */
const IGNORED = new Set([
    'iframe_will_reload',
    'web_app_trigger_haptic_feedback',
    'web_app_set_header_color',
    'web_app_set_background_color',
    'web_app_set_bottom_bar_color',
    'web_app_setup_settings_button',
    'web_app_setup_swipe_behavior',
    'web_app_toggle_orientation_lock',
    'web_app_hide_keyboard',
    'web_app_exit_fullscreen',
    'web_app_stop_accelerometer',
    'web_app_stop_gyroscope',
    'web_app_stop_device_orientation',
    'web_app_close_scan_qr_popup',
    'web_app_share_to_story',
    'web_app_switch_inline_query',
    'web_app_verify_age',
    'web_app_open_location_settings',
    'web_app_biometry_open_settings',
    'oauth_request',
]);

function reqId(d: Record<string, unknown>): string {
    return line(d.req_id, 128);
}

/** A button as the page sets it: text cut to 64, colours #RRGGBB only (else the theme's). */
function readButton(d: Record<string, unknown>): WebButton {
    return {
        visible: d.is_visible === true,
        active: d.is_active !== false,
        progress: d.is_progress_visible === true,
        text: line(d.text, 64).trim(),
        color: isHex6(d.color) ? d.color.toLowerCase() : '',
        textColor: isHex6(d.text_color) ? d.text_color.toLowerCase() : '',
    };
}

/** A popup the page asked for, checked as Telegram's script itself checks it; null when it is not one. */
export function readPopup(d: Record<string, unknown>): WebPopup | null {
    const title = typeof d.title === 'string' ? d.title : '';
    const message = typeof d.message === 'string' ? d.message : '';
    if (title.length > 64 || !message.trim() || message.length > 256) return null;
    if (!Array.isArray(d.buttons) || d.buttons.length < 1 || d.buttons.length > 3) return null;
    const buttons: PopupButton[] = [];
    const ids = new Set<string>();
    for (const b of d.buttons as unknown[]) {
        if (!b || typeof b !== 'object' || Array.isArray(b)) return null;
        const o = b as Record<string, unknown>;
        const type = o.type === undefined ? 'default' : o.type;
        if (type !== 'default' && type !== 'ok' && type !== 'close' && type !== 'cancel' && type !== 'destructive') return null;
        const id = typeof o.id === 'string' ? o.id : '';
        if (id.length > 64 || ids.has(id)) return null;
        ids.add(id);
        const text = typeof o.text === 'string' ? line(o.text, 64).trim() : '';
        if ((type === 'default' || type === 'destructive') && !text) return null;
        buttons.push({ id, type, text });
    }
    return { title: line(title, 64), message: line(message, 256), buttons };
}

/** A t.me address from `web_app_open_tg_link`'s path, or null. */
export function tgLink(path: unknown): string | null {
    if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || path.length > 2048) return null;
    // eslint-disable-next-line no-control-regex
    if (/[\s\\\u0000-\u001f\u007f]/.test(path)) return null;
    try {
        const u = new URL(`https://t.me${path}`);
        return u.host === 't.me' ? u.toString() : null;
    } catch {
        return null;
    }
}

export class TelegramBridge {
    #host: BridgeHost;
    #data: boolean;
    #theme: ThemeParams;
    #now: () => number;
    #buttons: WebButtons = { main: hidden(), secondary: { ...hidden(), position: 'left' }, back: false };
    #popupOpen = false;
    #popups: number[] = [];
    #lastLink = -Infinity;
    #confirm = false;
    /** After the data went: nothing more is taken from the page. */
    #done = false;
    /** The viewport last told, and the wait for a moving one to settle. */
    #told: Viewport | null = null;
    #settle: ReturnType<typeof setTimeout> | null = null;

    constructor(host: BridgeHost, opts: BridgeOptions) {
        this.#host = host;
        this.#data = opts.data;
        this.#theme = opts.theme;
        this.#now = opts.now ?? Date.now;
    }

    get buttonsState(): WebButtons {
        return this.#buttons;
    }

    get needsConfirmation(): boolean {
        return this.#confirm;
    }

    #send(eventType: string, eventData?: unknown): void {
        this.#host.toFrame(JSON.stringify(eventData === undefined ? { eventType } : { eventType, eventData }));
    }

    /** A message from the page's own window. */
    receive(raw: unknown): void {
        if (this.#done || typeof raw !== 'string' || raw.length > MAX_EVENT) return;
        let m: unknown;
        try {
            m = JSON.parse(raw);
        } catch {
            return;
        }
        if (!m || typeof m !== 'object' || Array.isArray(m)) return;
        const type = (m as { eventType?: unknown }).eventType;
        if (typeof type !== 'string') return;
        const ed = (m as { eventData?: unknown }).eventData;
        const d: Record<string, unknown> = ed && typeof ed === 'object' && !Array.isArray(ed) ? (ed as Record<string, unknown>) : {};
        this.#handle(type, d);
    }

    #handle(type: string, d: Record<string, unknown>): void {
        switch (type) {
            case 'iframe_ready':
                this.sendViewport();
                this.#safeAreas();
                return;
            case 'web_app_ready':
                this.#host.ready();
                return;
            case 'web_app_request_theme':
                this.#send('theme_changed', { theme_params: this.#theme });
                return;
            case 'web_app_request_viewport':
            case 'web_app_expand':
                this.sendViewport();
                return;
            case 'web_app_request_safe_area':
            case 'web_app_request_content_safe_area':
                this.#safeAreas();
                return;
            case 'web_app_setup_main_button':
                this.#buttons = { ...this.#buttons, main: readButton(d) };
                this.#host.buttons(this.#buttons);
                return;
            case 'web_app_setup_secondary_button': {
                const p = d.position;
                const position = p === 'right' || p === 'top' || p === 'bottom' ? p : 'left';
                this.#buttons = { ...this.#buttons, secondary: { ...readButton(d), position } };
                this.#host.buttons(this.#buttons);
                return;
            }
            case 'web_app_setup_back_button':
                this.#buttons = { ...this.#buttons, back: d.is_visible === true };
                this.#host.buttons(this.#buttons);
                return;
            case 'web_app_setup_closing_behavior':
                this.#confirm = d.need_confirmation === true;
                this.#host.confirmClose(this.#confirm);
                return;
            case 'web_app_close':
                this.#done = true;
                this.#host.close();
                return;
            case 'web_app_data_send': {
                if (!this.#data) return;
                const text = typeof d.data === 'string' ? d.data : '';
                const n = utf8Bytes(text);
                if (n < 1 || n > MAX_WEB_DATA) return;
                this.#done = true;
                this.#host.data(text);
                return;
            }
            case 'web_app_open_link': {
                const url = typeof d.url === 'string' ? d.url : '';
                let ok = false;
                try {
                    const u = new URL(url);
                    ok = (u.protocol === 'https:' || u.protocol === 'http:') && url.length <= 4096 && !u.username && !u.password;
                } catch {
                    ok = false;
                }
                if (ok && this.#linkAllowed()) this.#host.link(url);
                return;
            }
            case 'web_app_open_tg_link': {
                const url = tgLink(d.path_full);
                if (url && this.#linkAllowed()) this.#host.link(url);
                return;
            }
            case 'web_app_open_popup': {
                if (this.#popupOpen) return;
                const p = readPopup(d);
                if (!p) return;
                const now = this.#now();
                this.#popups = this.#popups.filter((t) => now - t < POPUP_WINDOW_MS);
                if (this.#popups.length >= POPUP_MAX) {
                    this.#send('popup_closed', {});
                    return;
                }
                this.#popups.push(now);
                this.#popupOpen = true;
                this.#host.popup(p);
                return;
            }
            default: {
                const decline = DECLINED[type];
                if (decline) {
                    const answer = decline(d);
                    if (answer) this.#send(answer[0], answer[1]);
                    return;
                }
                // IGNORED and anything unknown: nothing.
                return;
            }
        }
    }

    #linkAllowed(): boolean {
        const now = this.#now();
        if (now - this.#lastLink < LINK_EVERY_MS) return false;
        this.#lastLink = now;
        return true;
    }

    #safeAreas(): void {
        const zero = { top: 0, bottom: 0, left: 0, right: 0 };
        this.#send('safe_area_changed', zero);
        this.#send('content_safe_area_changed', zero);
    }

    /** The visible size in whole CSS px; null while the frame has no height (not laid out yet). */
    #measure(): { height: number; width: number } | null {
        const { width, height } = this.#host.viewport();
        const px = (n: number) => (Number.isFinite(n) && n > 0 ? Math.round(n) : 0);
        const h = px(height);
        return h > 0 ? { height: h, width: px(width) } : null;
    }

    /**
     * Telegram's `viewport_changed`. The sheet is always the whole frame, so
     * `is_expanded` is always true; telegram-web-app.js takes `height` for
     * `viewportHeight` and `--tg-viewport-height`, and a stable one for
     * `viewportStableHeight` and `--tg-viewport-stable-height` too. It
     * ignores a height of 0, so none is ever sent.
     */
    #tell(v: Viewport): void {
        this.#told = v;
        this.#send('viewport_changed', { height: v.height, width: v.width, is_expanded: true, is_state_stable: v.stable });
    }

    /**
     * The page's size, told as it is now and stable: the answer to the
     * frame's first word, `web_app_request_viewport` and `web_app_expand`,
     * sent even when it is what was told last. Before the frame is laid out
     * there is nothing to tell; `resized` tells it once there is.
     */
    sendViewport(): void {
        this.#cancelSettle();
        const m = this.#measure();
        if (m) this.#tell({ ...m, stable: true });
    }

    /**
     * The frame's visible size may have changed (the frame resized, the
     * window rotated, the keyboard came or went, our button bar showed): a
     * new size is told at once as moving, and again as stable once it has
     * held VIEWPORT_SETTLE_MS. An unchanged one is not told again.
     */
    resized(): void {
        const m = this.#measure();
        if (!m) return;
        const t = this.#told;
        if (!t || t.height !== m.height || t.width !== m.width) this.#tell({ ...m, stable: false });
        this.#cancelSettle();
        this.#settle = setTimeout(() => {
            this.#settle = null;
            const now = this.#measure();
            if (!now) return;
            const last = this.#told;
            if (last && last.stable && last.height === now.height && last.width === now.width) return;
            this.#tell({ ...now, stable: true });
        }, VIEWPORT_SETTLE_MS);
    }

    #cancelSettle(): void {
        if (this.#settle !== null) clearTimeout(this.#settle);
        this.#settle = null;
    }

    /** The chrome is going: no settle left to fire. */
    dispose(): void {
        this.#cancelSettle();
    }

    /** Our colours changed. */
    setTheme(theme: ThemeParams): void {
        this.#theme = theme;
        this.#send('theme_changed', { theme_params: theme });
    }

    mainPressed(): void {
        const b = this.#buttons.main;
        if (b.visible && b.active && !this.#done) this.#send('main_button_pressed');
    }

    secondaryPressed(): void {
        const b = this.#buttons.secondary;
        if (b.visible && b.active && !this.#done) this.#send('secondary_button_pressed');
    }

    backPressed(): void {
        if (this.#buttons.back && !this.#done) this.#send('back_button_pressed');
    }

    /** Our popup closed: by a button (its id) or dismissed (none). */
    popupClosed(buttonId?: string): void {
        if (!this.#popupOpen) return;
        this.#popupOpen = false;
        this.#send('popup_closed', buttonId === undefined ? {} : { button_id: buttonId });
    }
}

/** The events the bridge answers with a decline, for the tests and the docs. */
export const DECLINED_EVENTS = Object.keys(DECLINED);
export const IGNORED_EVENTS = [...IGNORED];
