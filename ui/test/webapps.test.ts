// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { DEMO_BOT } from '../src/protocol/mock/webapps.js';
import {
    DEFAULT_THEME,
    WEB_SANDBOX,
    hexColor,
    readTheme,
    siteOf,
    themeFrom,
    webAppError,
    webAppInstance,
    webFrameOk,
    withBridgeVersion,
} from '../src/protocol/webapp.js';
import { instanceId } from '../src/protocol/webxdc.js';
import { DECLINED_EVENTS, TelegramBridge, VIEWPORT_SETTLE_MS, readPopup, tgLink, type BridgeHost } from '../src/apphost/telegram-bridge.js';
import { readToChrome, readToMain } from '../src/apphost/protocol.js';
import { directLink, directSession, type AppHostLink, type AppHostSpec } from '../src/state/apphost-link.js';
import { consentedBots, grantConsent, hasConsent } from '../src/state/webapp-consent.js';
import { forgetLocal } from '../src/state/local-keys.js';
import { WebAppsHost, openFailure } from '../src/state/webapps.js';
import { marksApp } from '../src/state/quick-responses.js';
import { Store } from '../src/state/store.js';
import '../src/apphost/chrome.js';
import type { AimApphostChrome } from '../src/apphost/chrome.js';
import { waitUntil } from './timing.js';
import { appButton } from '../src/views/webapp-button.js';
import type { ChatEntry } from '../src/protocol/model.js';

/*
 * A gateway contact's web apps on the page's side (docs/webapps.md): the
 * pure helpers, the Telegram bridge in the chrome (every handled event,
 * every decline, the checks and the rate limits), the consent, the
 * controller between a chrome and libtacky's mtproto webapp_*, and the
 * secret address kept out of every log.
 */

const ACC = 'ann@another.im';
const URL_SECRET = 'tgWebAppData=query_id%3DSECRET123';

afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.useRealTimers();
    forgetLocal();
});

// -- helpers ------------------------------------------------------------------

describe('the pure parts', () => {
    it('takes https pages alone (loopback http only when asked)', () => {
        expect(webFrameOk('https://shop.example/app?x=1#tgWebAppData=a')).toBe(true);
        expect(webFrameOk('http://shop.example/')).toBe(false);
        expect(webFrameOk('https://user:pw@shop.example/')).toBe(false);
        expect(webFrameOk('https://shop.example/a b')).toBe(false);
        expect(webFrameOk('https://shop.example\\@evil/')).toBe(false);
        expect(webFrameOk('javascript:alert(1)')).toBe(false);
        expect(webFrameOk('http://localhost:8000/mock-miniapp.html')).toBe(false);
        expect(webFrameOk('http://localhost:8000/mock-miniapp.html', true)).toBe(true);
        expect(webFrameOk('http://evil.example/', true)).toBe(false);
    });

    it('sets the bridge version to 8.0 in the fragment and nothing else', () => {
        expect(withBridgeVersion('https://a.example/#tgWebAppData=x%3D1&tgWebAppVersion=7.0&tgWebAppPlatform=web')).toBe(
            'https://a.example/#tgWebAppData=x%3D1&tgWebAppVersion=8.0&tgWebAppPlatform=web',
        );
        expect(withBridgeVersion('https://a.example/#tgWebAppVersion=6.1')).toBe('https://a.example/#tgWebAppVersion=8.0');
        expect(withBridgeVersion('https://a.example/#tgWebAppData=x')).toBe('https://a.example/#tgWebAppData=x&tgWebAppVersion=8.0');
        expect(withBridgeVersion('https://a.example/')).toBe('https://a.example/#tgWebAppVersion=8.0');
        expect(withBridgeVersion('https://a.example/?tgWebAppVersion=1#x')).toBe('https://a.example/?tgWebAppVersion=1#x&tgWebAppVersion=8.0');
    });

    it('names the site by its host alone', () => {
        expect(siteOf(`https://shop.example:8443/p?q#${URL_SECRET}`)).toBe('shop.example:8443');
    });

    it('gives each account and contact a webview storage of its own, never an xdc instance’s', async () => {
        const a = await webAppInstance(ACC, DEMO_BOT);
        expect(a).toMatch(/^[0-9a-f]{32}$/);
        expect(await webAppInstance(ACC, DEMO_BOT.toUpperCase())).toBe(a);
        expect(await webAppInstance(ACC, 'other_bot@telegram.example.org')).not.toBe(a);
        expect(await webAppInstance('bob@another.im', DEMO_BOT)).not.toBe(a);
        expect(await instanceId(ACC, DEMO_BOT, '')).not.toBe(a);
    });

    it('reads colours to #rrggbb and a theme with every key', () => {
        expect(hexColor('#abc')).toBe('#aabbcc');
        expect(hexColor('#AABBCCDD')).toBe('#aabbcc');
        expect(hexColor('rgb(1, 2, 255)')).toBe('#0102ff');
        expect(hexColor('rgba(10 20 30 / 50%)')).toBe('#0a141e');
        expect(hexColor('color-mix(in srgb, red, blue)')).toBeNull();
        const t = themeFrom((v) => ({ '--background': '#101010', '--accent': 'rgb(255, 0, 0)' })[v] ?? '');
        expect(Object.keys(t)).toHaveLength(15);
        expect(t).toMatchObject({ bg_color: '#101010', button_color: '#ff0000', link_color: '#ff0000', text_color: DEFAULT_THEME.text_color });
        expect(Object.values(t).every((c) => /^#[0-9a-f]{6}$/.test(c))).toBe(true);
        expect(readTheme({ bg_color: 'red', text_color: '#ABCDEF' })).toMatchObject({ bg_color: DEFAULT_THEME.bg_color, text_color: '#abcdef' });
    });

    it('maps libtacky’s words', () => {
        expect(webAppError('gone')).toBe('gone');
        expect(webAppError('unsupported')).toBe('unsupported');
        expect(webAppError('not acceptable')).toBe('unsupported');
        expect(webAppError('refused: forbidden')).toBe('refused');
        expect(webAppError('timed out')).toBe('timeout');
        expect(webAppError('not a web app gateway: pavel@another.im')).toBe('unsupported');
        expect(openFailure('not a web app gateway: pavel@another.im')).toBe('This app is not supported here.');
        expect(openFailure('gone')).toBe('This button no longer works.');
        // The condition first (libtacky 1.5.0), but for the gateway's own refusal, said after an answer that is not the app's.
        expect(openFailure('кнопка устарела', 'item-not-found')).toBe('This button no longer works.');
        expect(openFailure('нет', 'service-unavailable')).toBe('This app is not supported here.');
        expect(openFailure('Нельзя', 'forbidden')).toBe('Could not open the app: Not allowed (Нельзя)');
        expect(webAppError('нет ответа', 'remote-server-timeout')).toBe('timeout');
        expect(webAppError('not a web app gateway: tg.example does not speak it', 'item-not-found')).toBe('unsupported');
        expect(openFailure('failed: x')).toContain('failed: x');
    });

    it('marks a button as an app only with a ref and on a plain row', () => {
        expect(marksApp({ app: true, app_ref: 'r' }, false)).toBe(true);
        expect(marksApp({ app: true, app_ref: 'r' }, true)).toBe(false);
        expect(marksApp({ app: true }, false)).toBe(false);
        expect(marksApp({}, false)).toBe(false);
    });
});

// -- the bridge -----------------------------------------------------------------

function bridge(opts: { data?: boolean; now?: () => number; size?: { width: number; height: number } } = {}) {
    const frame: Array<{ eventType: string; eventData?: Record<string, unknown> }> = [];
    const size = opts.size ?? { width: 400.4, height: 600.6 };
    const host = {
        toFrame: vi.fn((t: string) => frame.push(JSON.parse(t))),
        buttons: vi.fn(),
        popup: vi.fn(),
        viewport: () => ({ ...size }),
        link: vi.fn(),
        data: vi.fn(),
        close: vi.fn(),
        confirmClose: vi.fn(),
        ready: vi.fn(),
    } satisfies BridgeHost;
    const b = new TelegramBridge(host, { data: opts.data ?? false, theme: DEFAULT_THEME, ...(opts.now ? { now: opts.now } : {}) });
    const ev = (eventType: string, eventData?: unknown) => b.receive(JSON.stringify(eventData === undefined ? { eventType } : { eventType, eventData }));
    const last = () => frame.at(-1);
    return { b, host, frame, ev, last, size };
}

describe('the Telegram bridge', () => {
    it('answers ready, theme, viewport, expand and the safe areas', () => {
        const { host, frame, ev, last } = bridge();
        ev('iframe_ready', { reload_supported: true });
        expect(frame.map((f) => f.eventType)).toEqual(['viewport_changed', 'safe_area_changed', 'content_safe_area_changed']);
        expect(frame[0]!.eventData).toEqual({ height: 601, width: 400, is_expanded: true, is_state_stable: true });
        expect(frame[1]!.eventData).toEqual({ top: 0, bottom: 0, left: 0, right: 0 });
        ev('web_app_ready');
        expect(host.ready).toHaveBeenCalled();
        ev('web_app_request_theme');
        expect(last()).toEqual({ eventType: 'theme_changed', eventData: { theme_params: DEFAULT_THEME } });
        ev('web_app_request_viewport');
        expect(last()!.eventType).toBe('viewport_changed');
        ev('web_app_expand');
        expect(last()!.eventType).toBe('viewport_changed');
        ev('web_app_request_content_safe_area');
        expect(last()!.eventType).toBe('content_safe_area_changed');
    });

    describe('the viewport (#245)', () => {
        afterEach(() => vi.useRealTimers());
        const viewports = (frame: Array<{ eventType: string; eventData?: Record<string, unknown> }>) =>
            frame.filter((f) => f.eventType === 'viewport_changed').map((f) => f.eventData);

        it('tells no height before the frame is laid out, then the real one, moving and then stable', () => {
            vi.useFakeTimers();
            const { b, frame, ev, size } = bridge({ size: { width: 0, height: 0 } });
            ev('iframe_ready', { reload_supported: true });
            ev('web_app_request_viewport');
            // telegram-web-app.js ignores a height of 0: none is sent, and the page keeps waiting.
            expect(viewports(frame)).toEqual([]);
            Object.assign(size, { width: 411, height: 846.4 });
            b.resized();
            expect(viewports(frame)).toEqual([{ height: 846, width: 411, is_expanded: true, is_state_stable: false }]);
            vi.advanceTimersByTime(VIEWPORT_SETTLE_MS);
            expect(viewports(frame)).toEqual([
                { height: 846, width: 411, is_expanded: true, is_state_stable: false },
                { height: 846, width: 411, is_expanded: true, is_state_stable: true },
            ]);
            b.dispose();
        });

        it('answers expand and every request with the full sheet, even when nothing changed', () => {
            const { frame, ev } = bridge({ size: { width: 411, height: 846 } });
            ev('web_app_expand');
            ev('web_app_expand');
            ev('web_app_request_viewport');
            expect(viewports(frame)).toEqual(Array(3).fill({ height: 846, width: 411, is_expanded: true, is_state_stable: true }));
        });

        it('tells the keyboard and a rotation as they move, the settled size as stable, and an unchanged size never again', () => {
            vi.useFakeTimers();
            const { b, frame, ev, size } = bridge({ size: { width: 411, height: 846 } });
            ev('iframe_ready', { reload_supported: true });
            frame.length = 0;
            // A resize that changes nothing (a re-layout of the chrome): not told.
            b.resized();
            vi.advanceTimersByTime(VIEWPORT_SETTLE_MS * 2);
            expect(viewports(frame)).toEqual([]);
            // The keyboard slides in over three frames of its animation.
            for (const h of [800, 650, 520]) {
                size.height = h;
                b.resized();
                vi.advanceTimersByTime(16);
            }
            expect(viewports(frame).map((v) => [v!.height, v!.is_state_stable])).toEqual([
                [800, false],
                [650, false],
                [520, false],
            ]);
            vi.advanceTimersByTime(VIEWPORT_SETTLE_MS);
            expect(viewports(frame).at(-1)).toEqual({ height: 520, width: 411, is_expanded: true, is_state_stable: true });
            // It goes away; then a rotation.
            frame.length = 0;
            size.height = 846;
            b.resized();
            vi.advanceTimersByTime(VIEWPORT_SETTLE_MS);
            Object.assign(size, { width: 846, height: 411 });
            b.resized();
            vi.advanceTimersByTime(VIEWPORT_SETTLE_MS);
            expect(viewports(frame).map((v) => [v!.width, v!.height, v!.is_state_stable])).toEqual([
                [411, 846, false],
                [411, 846, true],
                [846, 411, false],
                [846, 411, true],
            ]);
        });

        it('a request answered while the size moves cancels the pending settle', () => {
            vi.useFakeTimers();
            const { b, frame, ev, size } = bridge({ size: { width: 411, height: 846 } });
            size.height = 700;
            b.resized();
            ev('web_app_expand');
            vi.advanceTimersByTime(VIEWPORT_SETTLE_MS * 2);
            expect(viewports(frame).map((v) => [v!.height, v!.is_state_stable])).toEqual([
                [700, false],
                [700, true],
            ]);
        });
    });

    it('tells the theme again when ours changes', () => {
        const { b, last } = bridge();
        b.setTheme({ ...DEFAULT_THEME, bg_color: '#ffffff' });
        expect(last()).toMatchObject({ eventType: 'theme_changed', eventData: { theme_params: { bg_color: '#ffffff' } } });
    });

    it('draws the buttons with every field checked, and their presses go back', () => {
        const { b, host, frame, ev } = bridge();
        ev('web_app_setup_main_button', { is_visible: true, is_active: true, text: 'x'.repeat(100), color: '#AA0000', text_color: 'red; background:url(//evil)' });
        const main = host.buttons.mock.calls.at(-1)![0].main;
        expect(main).toEqual({ visible: true, active: true, progress: false, text: 'x'.repeat(64), color: '#aa0000', textColor: '' });
        b.mainPressed();
        expect(frame.at(-1)).toEqual({ eventType: 'main_button_pressed' });
        ev('web_app_setup_main_button', { is_visible: true, is_active: false, text: 'Buy' });
        frame.length = 0;
        b.mainPressed();
        expect(frame).toEqual([]);
        ev('web_app_setup_secondary_button', { is_visible: true, text: 'Later', position: 'top' });
        expect(host.buttons.mock.calls.at(-1)![0].secondary).toMatchObject({ visible: true, text: 'Later', position: 'top' });
        b.secondaryPressed();
        expect(frame.at(-1)).toEqual({ eventType: 'secondary_button_pressed' });
        ev('web_app_setup_secondary_button', { is_visible: true, text: 'L', position: 'nowhere' });
        expect(host.buttons.mock.calls.at(-1)![0].secondary.position).toBe('left');
        b.backPressed();
        expect(frame.at(-1)!.eventType).toBe('secondary_button_pressed');
        ev('web_app_setup_back_button', { is_visible: true });
        b.backPressed();
        expect(frame.at(-1)).toEqual({ eventType: 'back_button_pressed' });
    });

    it('closes on the page’s word, and keeps its wish to be asked first', () => {
        const { b, host, ev } = bridge();
        ev('web_app_setup_closing_behavior', { need_confirmation: true });
        expect(host.confirmClose).toHaveBeenLastCalledWith(true);
        expect(b.needsConfirmation).toBe(true);
        ev('web_app_close');
        expect(host.close).toHaveBeenCalledTimes(1);
        // Nothing more is taken.
        ev('web_app_request_theme');
        expect(host.toFrame).not.toHaveBeenCalled();
    });

    it('sends data only for a reply keyboard’s app, once, 1 to 4096 bytes', () => {
        const inline = bridge();
        inline.ev('web_app_data_send', { data: 'x' });
        expect(inline.host.data).not.toHaveBeenCalled();
        const kb = bridge({ data: true });
        kb.ev('web_app_data_send', { data: '' });
        kb.ev('web_app_data_send', { data: 'é'.repeat(2049) });
        kb.ev('web_app_data_send', { data: 42 });
        expect(kb.host.data).not.toHaveBeenCalled();
        kb.ev('web_app_data_send', { data: 'order:1' });
        kb.ev('web_app_data_send', { data: 'order:2' });
        expect(kb.host.data.mock.calls).toEqual([['order:1']]);
    });

    it('passes links out (http, https, t.me) at one a second', () => {
        let now = 1000;
        const { host, ev } = bridge({ now: () => now });
        ev('web_app_open_link', { url: 'https://example.org/a' });
        ev('web_app_open_link', { url: 'https://example.org/b' });
        now += 1000;
        ev('web_app_open_link', { url: 'javascript:alert(1)' });
        ev('web_app_open_link', { url: 'file:///etc/passwd' });
        ev('web_app_open_link', { url: 'https://u:p@example.org/' });
        ev('web_app_open_tg_link', { path_full: '/joinchat/abc?x=1' });
        now += 1000;
        ev('web_app_open_tg_link', { path_full: '//evil.example/' });
        ev('web_app_open_tg_link', { path_full: 'evil' });
        expect(host.link.mock.calls).toEqual([['https://example.org/a'], ['https://t.me/joinchat/abc?x=1']]);
        expect(tgLink('/a b')).toBeNull();
    });

    it('shows one popup at a time, checked, three in three seconds', () => {
        let now = 0;
        const { b, host, frame, ev } = bridge({ now: () => now });
        const p = { title: 'T', message: 'M', buttons: [{ id: 'y', type: 'default', text: 'Yes' }, { id: 'n', type: 'cancel' }] };
        ev('web_app_open_popup', p);
        expect(host.popup).toHaveBeenCalledWith({ title: 'T', message: 'M', buttons: [{ id: 'y', type: 'default', text: 'Yes' }, { id: 'n', type: 'cancel', text: '' }] });
        ev('web_app_open_popup', p);
        expect(host.popup).toHaveBeenCalledTimes(1);
        b.popupClosed('y');
        expect(frame.at(-1)).toEqual({ eventType: 'popup_closed', eventData: { button_id: 'y' } });
        ev('web_app_open_popup', p);
        b.popupClosed();
        expect(frame.at(-1)).toEqual({ eventType: 'popup_closed', eventData: {} });
        ev('web_app_open_popup', p);
        b.popupClosed('n');
        expect(host.popup).toHaveBeenCalledTimes(3);
        // A fourth within three seconds: answered closed at once, not shown.
        ev('web_app_open_popup', p);
        expect(host.popup).toHaveBeenCalledTimes(3);
        expect(frame.at(-1)).toEqual({ eventType: 'popup_closed', eventData: {} });
        now = 3001;
        ev('web_app_open_popup', p);
        expect(host.popup).toHaveBeenCalledTimes(4);
    });

    it('refuses a popup that is not one', () => {
        const ok = { message: 'M', buttons: [{ id: 'a', type: 'ok' }] };
        expect(readPopup(ok)).not.toBeNull();
        expect(readPopup({ ...ok, message: '' })).toBeNull();
        expect(readPopup({ ...ok, message: 'x'.repeat(257) })).toBeNull();
        expect(readPopup({ ...ok, title: 'x'.repeat(65) })).toBeNull();
        expect(readPopup({ ...ok, buttons: [] })).toBeNull();
        expect(readPopup({ ...ok, buttons: [1, 2, 3, 4].map((i) => ({ id: String(i), type: 'ok' })) })).toBeNull();
        expect(readPopup({ ...ok, buttons: [{ id: 'a', type: 'evil' }] })).toBeNull();
        expect(readPopup({ ...ok, buttons: [{ id: 'a', type: 'default' }] })).toBeNull();
        expect(readPopup({ ...ok, buttons: [{ id: 'a', type: 'ok' }, { id: 'a', type: 'ok' }] })).toBeNull();
    });

    it('declines what it does not do, so the page does not hang', () => {
        const { frame, ev } = bridge();
        const expected: Record<string, [string, Record<string, unknown>]> = {
            web_app_request_write_access: ['write_access_requested', { status: 'cancelled' }],
            web_app_request_phone: ['phone_requested', { status: 'cancelled' }],
            web_app_open_invoice: ['invoice_closed', { slug: 's', status: 'cancelled' }],
            web_app_invoke_custom_method: ['custom_method_invoked', { req_id: 'r', error: 'UNSUPPORTED' }],
            web_app_read_text_from_clipboard: ['clipboard_text_received', { req_id: 'r', data: null }],
            web_app_biometry_get_info: ['biometry_info_received', { available: false }],
            web_app_biometry_request_access: ['biometry_info_received', { available: false }],
            web_app_biometry_request_auth: ['biometry_auth_requested', { status: 'failed' }],
            web_app_biometry_update_token: ['biometry_token_updated', { status: 'failed' }],
            web_app_check_location: ['location_checked', { available: false }],
            web_app_request_location: ['location_requested', { available: false }],
            web_app_device_storage_save_key: ['device_storage_failed', { req_id: 'r', error: 'UNSUPPORTED' }],
            web_app_device_storage_get_key: ['device_storage_failed', { req_id: 'r', error: 'UNSUPPORTED' }],
            web_app_device_storage_clear: ['device_storage_failed', { req_id: 'r', error: 'UNSUPPORTED' }],
            web_app_secure_storage_save_key: ['secure_storage_failed', { req_id: 'r', error: 'UNSUPPORTED' }],
            web_app_secure_storage_get_key: ['secure_storage_failed', { req_id: 'r', error: 'UNSUPPORTED' }],
            web_app_secure_storage_restore_key: ['secure_storage_failed', { req_id: 'r', error: 'UNSUPPORTED' }],
            web_app_secure_storage_clear: ['secure_storage_failed', { req_id: 'r', error: 'UNSUPPORTED' }],
            web_app_start_accelerometer: ['accelerometer_failed', { error: 'UNSUPPORTED' }],
            web_app_start_gyroscope: ['gyroscope_failed', { error: 'UNSUPPORTED' }],
            web_app_start_device_orientation: ['device_orientation_failed', { error: 'UNSUPPORTED' }],
            web_app_request_fullscreen: ['fullscreen_failed', { error: 'UNSUPPORTED' }],
            web_app_add_to_home_screen: ['home_screen_failed', { error: 'UNSUPPORTED' }],
            web_app_check_home_screen: ['home_screen_checked', { status: 'unsupported' }],
            web_app_set_emoji_status: ['emoji_status_failed', { error: 'UNSUPPORTED' }],
            web_app_request_emoji_status_access: ['emoji_status_access_requested', { status: 'cancelled' }],
            web_app_request_file_download: ['file_download_requested', { status: 'cancelled' }],
            web_app_open_scan_qr_popup: ['scan_qr_popup_closed', {}],
            web_app_send_prepared_message: ['prepared_message_failed', { error: 'UNSUPPORTED' }],
            web_app_request_chat: ['requested_chat_failed', { req_id: 'r', error: 'UNSUPPORTED' }],
        };
        expect(Object.keys(expected).sort()).toEqual([...DECLINED_EVENTS].sort());
        for (const [req, [answer, data]] of Object.entries(expected)) {
            frame.length = 0;
            ev(req, { req_id: 'r', slug: 's', method: 'getStorageValues', params: {} });
            expect(frame, req).toEqual([{ eventType: answer, eventData: data }]);
        }
    });

    it('drops haptics, unknown events and whatever is not its JSON', () => {
        const { b, host, frame, ev } = bridge();
        ev('web_app_trigger_haptic_feedback', { type: 'impact' });
        ev('oauth_request', { url: 'x' });
        ev('web_app_made_up');
        b.receive({ eventType: 'web_app_request_theme' });
        b.receive('not json');
        b.receive('[1,2]');
        b.receive(JSON.stringify({ eventType: 5 }));
        b.receive('x'.repeat(70 * 1024));
        expect(frame).toEqual([]);
        expect(Object.values(host).some((f) => typeof f === 'function' && 'mock' in f && (f as ReturnType<typeof vi.fn>).mock.calls.length)).toBe(false);
    });
});

// -- the chrome ---------------------------------------------------------------

describe('the chrome with a web app', () => {
    async function chrome(frame: string, web: Record<string, unknown> = {}) {
        const posted: string[] = [];
        const c = document.createElement('aim-apphost-chrome') as AimApphostChrome;
        c.kind = 'web';
        c.frame = frame;
        c.link = { post: (m) => posted.push(m) };
        document.body.append(c);
        await c.updateComplete;
        c.receive(JSON.stringify({ t: 'init', name: 'Demo Shop', icon: '', sender: '', source: '', labels: {}, web: { bridge: 'telegram', data: false, sameOrigin: false, theme: DEFAULT_THEME, ...web } }));
        await c.updateComplete;
        return { c, posted, iframe: () => c.shadowRoot!.querySelector('iframe') };
    }

    it('frames the https page sealed as the design says, only once a bridge is known', async () => {
        const c = document.createElement('aim-apphost-chrome') as AimApphostChrome;
        c.kind = 'web';
        c.frame = 'https://shop.example/app';
        document.body.append(c);
        await c.updateComplete;
        expect(c.shadowRoot!.querySelector('iframe')).toBeNull();
        c.receive(JSON.stringify({ t: 'init', name: 'X', labels: {}, web: { bridge: 'other' } }));
        await c.updateComplete;
        expect(c.shadowRoot!.querySelector('iframe')).toBeNull();
        const { iframe } = await chrome('https://shop.example/app');
        const f = iframe()!;
        expect(f.getAttribute('sandbox')).toBe(WEB_SANDBOX);
        expect(f.getAttribute('allow')).toBe('');
        expect(f.getAttribute('referrerpolicy')).toBe('no-referrer');
        expect(f.getAttribute('sandbox')).not.toContain('allow-top-navigation');
    });

    it('frames no http page and no page of its own origin with that origin', async () => {
        expect((await chrome('http://shop.example/')).iframe()).toBeNull();
        document.body.innerHTML = '';
        const own = await chrome(`${location.origin}/x`.replace(/^http:/, 'https:'));
        // happy-dom's own origin is http: an https frame of its host is another origin.
        expect(own.iframe()?.getAttribute('sandbox')).toBe(WEB_SANDBOX);
    });

    it('takes the page’s messages from its own window alone', async () => {
        const { c, posted, iframe } = await chrome('https://shop.example/app');
        const win = iframe()!.contentWindow;
        const msg = JSON.stringify({ eventType: 'web_app_close' });
        window.dispatchEvent(new MessageEvent('message', { data: msg, source: window, origin: 'https://shop.example' }));
        expect(posted.some((p) => JSON.parse(p).t === 'close')).toBe(false);
        window.dispatchEvent(new MessageEvent('message', { data: msg, source: win, origin: 'https://shop.example' }));
        expect(posted.some((p) => JSON.parse(p).t === 'close')).toBe(true);
        expect(c.bridge).not.toBeNull();
    });

    it('a same-origin app: from its own origin alone', async () => {
        const { posted, iframe } = await chrome('https://shop.example/app', { sameOrigin: true });
        const win = iframe()!.contentWindow;
        const msg = JSON.stringify({ eventType: 'web_app_close' });
        window.dispatchEvent(new MessageEvent('message', { data: msg, source: win, origin: 'https://evil.example' }));
        expect(posted.some((p) => JSON.parse(p).t === 'close')).toBe(false);
        window.dispatchEvent(new MessageEvent('message', { data: msg, source: win, origin: 'https://shop.example' }));
        expect(posted.some((p) => JSON.parse(p).t === 'close')).toBe(true);
    });

    it('draws the main button and the popup, and asks before closing when the page wants', async () => {
        const { c, posted, iframe } = await chrome('https://shop.example/app');
        const win = iframe()!.contentWindow;
        const from = (eventType: string, eventData?: unknown) =>
            window.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ eventType, eventData }), source: win, origin: 'https://shop.example' }));
        from('web_app_setup_main_button', { is_visible: true, is_active: true, text: 'Buy' });
        await c.updateComplete;
        const main = c.shadowRoot!.querySelector<HTMLButtonElement>('button.web-button.main')!;
        expect(main.textContent!.trim()).toBe('Buy');
        from('web_app_open_popup', { message: 'Sure?', buttons: [{ id: 'y', type: 'ok' }] });
        await c.updateComplete;
        c.shadowRoot!.querySelector<HTMLButtonElement>('.popup .actions button')!.click();
        await c.updateComplete;
        expect(c.shadowRoot!.querySelector('.popup')).toBeNull();
        from('web_app_setup_closing_behavior', { need_confirmation: true });
        c.shadowRoot!.querySelector<HTMLButtonElement>('button.close')!.click();
        await c.updateComplete;
        expect(c.shadowRoot!.querySelector('.ask-close')).not.toBeNull();
        expect(posted.some((p) => JSON.parse(p).t === 'close')).toBe(false);
        c.shadowRoot!.querySelector<HTMLButtonElement>('button.close-anyway')!.click();
        expect(posted.some((p) => JSON.parse(p).t === 'close')).toBe(true);
    });

    it('tells the frame’s visible size: its box, less what the keyboard covers, on a resize of the window or of the visual viewport (#245)', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        // The visual viewport, there before the chrome listens to it.
        const heard = new Set<() => void>();
        const vv = {
            scale: 1,
            offsetTop: 0,
            height: 890,
            width: 411,
            addEventListener: (_t: string, fn: () => void) => heard.add(fn),
            removeEventListener: (_t: string, fn: () => void) => heard.delete(fn),
        };
        const vvResize = () => heard.forEach((fn) => fn());
        const had = Object.getOwnPropertyDescriptor(window, 'visualViewport');
        Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv });
        try {
            const { iframe } = await chrome('https://shop.example/app');
            expect(heard.size).toBe(1);
            const f = iframe()!;
            const win = f.contentWindow!;
            const sent: Array<Record<string, unknown>> = [];
            vi.spyOn(win, 'postMessage').mockImplementation((m: unknown) => {
                const o = JSON.parse(String(m)) as { eventType: string; eventData: Record<string, unknown> };
                if (o.eventType === 'viewport_changed') sent.push(o.eventData);
            });
            // The frame under our 44 px header, to the bottom of an 890 px window.
            const box = { top: 44, bottom: 890, height: 846, width: 411 };
            vi.spyOn(f, 'getBoundingClientRect').mockImplementation(() => ({ ...box, left: 0, right: box.width, x: 0, y: box.top, toJSON: () => ({}) }) as DOMRect);
            Object.defineProperty(f, 'clientHeight', { configurable: true, get: () => box.height });
            Object.defineProperty(f, 'clientWidth', { configurable: true, get: () => box.width });
            {
                const from = (eventType: string) => window.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ eventType }), source: win, origin: 'https://shop.example' }));
                from('iframe_ready');
                expect(sent.at(-1)).toEqual({ height: 846, width: 411, is_expanded: true, is_state_stable: true });
                // The keyboard (300 px) over an edge-to-edge window: the window keeps its size, the visual viewport shrinks.
                vv.height = 590;
                vvResize();
                expect(sent.at(-1)).toEqual({ height: 546, width: 411, is_expanded: true, is_state_stable: false });
                vi.advanceTimersByTime(VIEWPORT_SETTLE_MS);
                expect(sent.at(-1)).toEqual({ height: 546, width: 411, is_expanded: true, is_state_stable: true });
                // Gone again, then the window itself resizes (a rotation).
                vv.height = 890;
                window.dispatchEvent(new Event('resize'));
                vi.advanceTimersByTime(VIEWPORT_SETTLE_MS);
                expect(sent.at(-1)).toEqual({ height: 846, width: 411, is_expanded: true, is_state_stable: true });
                Object.assign(box, { bottom: 411, height: 367, width: 890 });
                vv.height = 411;
                window.dispatchEvent(new Event('resize'));
                vi.advanceTimersByTime(VIEWPORT_SETTLE_MS);
                expect(sent.at(-1)).toEqual({ height: 367, width: 890, is_expanded: true, is_state_stable: true });
                // A pinch zoom says nothing of the keyboard.
                Object.assign(vv, { scale: 2, height: 200 });
                vvResize();
                vi.advanceTimersByTime(VIEWPORT_SETTLE_MS);
                expect(sent.at(-1)).toEqual({ height: 367, width: 890, is_expanded: true, is_state_stable: true });
            }
        } finally {
            if (had) Object.defineProperty(window, 'visualViewport', had);
            else delete (window as { visualViewport?: unknown }).visualViewport;
            vi.useRealTimers();
        }
    });

    it('a browser tab: our relay page framed, the app’s address handed to it alone', async () => {
        const posted: string[] = [];
        const c = document.createElement('aim-apphost-chrome') as AimApphostChrome;
        c.kind = 'web';
        c.frame = new URL('web-frame.html', location.href).toString();
        c.relay = 'https://shop.example/app#tgWebAppData=x';
        c.link = { post: (m) => posted.push(m) };
        document.body.append(c);
        await c.updateComplete;
        c.receive(JSON.stringify({ t: 'init', name: 'D', labels: {}, web: { bridge: 'telegram', theme: DEFAULT_THEME } }));
        await c.updateComplete;
        const f = c.shadowRoot!.querySelector('iframe')!;
        expect(f.classList.contains('relay')).toBe(true);
        expect(f.getAttribute('src')).not.toContain('tgWebAppData');
        const win = f.contentWindow!;
        const sent = vi.spyOn(win, 'postMessage');
        window.dispatchEvent(new MessageEvent('message', { data: { webFrame: 'ready' }, source: win, origin: location.origin }));
        expect(sent).toHaveBeenCalledWith({ webFrame: 'open', url: 'https://shop.example/app#tgWebAppData=x', loopback: false }, location.origin);
        window.dispatchEvent(new MessageEvent('message', { data: { webFrame: 'from', data: JSON.stringify({ eventType: 'web_app_close' }), origin: 'https://shop.example' }, source: win, origin: 'https://evil.example' }));
        expect(posted.some((p) => JSON.parse(p).t === 'close')).toBe(false);
        window.dispatchEvent(new MessageEvent('message', { data: { webFrame: 'from', data: JSON.stringify({ eventType: 'web_app_close' }), origin: 'https://shop.example' }, source: win, origin: location.origin }));
        expect(posted.some((p) => JSON.parse(p).t === 'close')).toBe(true);
    });
});

describe('the chrome’s messages', () => {
    it('reads web data within its bounds and a known bridge alone', () => {
        expect(readToMain(JSON.stringify({ t: 'web-data', data: 'x' }))).toEqual({ t: 'web-data', data: 'x' });
        expect(readToMain(JSON.stringify({ t: 'web-data', data: '' }))).toBeNull();
        expect(readToMain(JSON.stringify({ t: 'web-data', data: 'x'.repeat(4097) }))).toBeNull();
        expect(readToMain(JSON.stringify({ t: 'web-closing', confirm: 'yes' }))).toEqual({ t: 'web-closing', confirm: false });
        const init = readToChrome(JSON.stringify({ t: 'init', name: 'n', labels: {}, web: { bridge: 'evilbridge' } }));
        expect(init && 'web' in init).toBe(false);
        const ok = readToChrome(JSON.stringify({ t: 'init', name: 'n', labels: {}, web: { bridge: 'telegram', data: true, theme: { bg_color: 'x' } } }));
        expect(ok).toMatchObject({ web: { bridge: 'telegram', data: true, sameOrigin: false, theme: { bg_color: DEFAULT_THEME.bg_color } } });
    });
});

// -- the link -----------------------------------------------------------------

describe('the browser tab’s link for a web app', () => {
    it('frames the relay page, the page handed to it; http refused unless the mock build', async () => {
        const link = directLink(() => 'https://web.example/app/', false);
        const spec: AppHostSpec = { instance: 'd'.repeat(32), kind: 'web', title: 'Demo', url: 'https://shop.example/#tgWebAppData=x' };
        const label = await link.open(spec);
        const s = directSession(label)!;
        expect(s.kind).toBe('web');
        expect(s.frame).toBe('https://web.example/app/web-frame.html');
        expect(s.relay).toBe(spec.url);
        await expect(link.open({ ...spec, url: 'http://localhost:1/x' })).rejects.toThrow(/https/);
        const mock = directLink(() => 'https://web.example/app/', true);
        await expect(mock.open({ ...spec, url: 'http://localhost:1/x' })).resolves.toMatch(/^direct-/);
    });
});

// -- consent ------------------------------------------------------------------

describe('the consent', () => {
    it('is kept per account and contact, and goes with the account or Start over', () => {
        expect(hasConsent(ACC, DEMO_BOT)).toBe(false);
        grantConsent(ACC, DEMO_BOT);
        grantConsent(ACC, DEMO_BOT);
        grantConsent('bob@another.im', DEMO_BOT);
        expect(hasConsent(ACC, DEMO_BOT.toUpperCase())).toBe(true);
        expect(hasConsent(ACC, 'other@telegram.example.org')).toBe(false);
        expect(consentedBots(ACC)).toEqual([DEMO_BOT]);
        forgetLocal(ACC);
        expect(hasConsent(ACC, DEMO_BOT)).toBe(false);
        expect(hasConsent('bob@another.im', DEMO_BOT)).toBe(true);
        forgetLocal();
        expect(hasConsent('bob@another.im', DEMO_BOT)).toBe(false);
    });
});

// -- the controller -----------------------------------------------------------

// 'direct': the mock's demo app is on localhost http, which only a browser tab's mock build frames.
function fakeLink(kind: AppHostLink['kind'] = 'direct') {
    const opened: AppHostSpec[] = [];
    const sent: string[] = [];
    const msgs = new Map<string, (m: string) => void>();
    const closes = new Map<string, () => void>();
    const forgotten: string[] = [];
    let n = 0;
    const link: AppHostLink = {
        kind,
        open: async (s) => {
            opened.push(s);
            return `app-${++n}`;
        },
        send: (_l, m) => sent.push(m),
        close: (l) => closes.get(l)?.(),
        onMessage: (l, cb) => (msgs.set(l, cb), () => msgs.delete(l)),
        onClosed: (l, cb) => (closes.set(l, cb), () => closes.delete(l)),
        focus: vi.fn(),
        forget: async (i) => void forgotten.push(i),
    };
    const chrome = (label: string, m: unknown) => msgs.get(label)!(JSON.stringify(m));
    const last = (t: string) => sent.map((x) => JSON.parse(x) as Record<string, unknown>).filter((x) => x.t === t).at(-1);
    return { link, opened, sent, chrome, last, forgotten, closes };
}

async function onMock() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await backend.request('mock', 'webapps', {});
    const calls: Array<[string, string, Args]> = [];
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation(((mod: string, n: string, args?: Args) => {
        calls.push([mod, n, args ?? {}]);
        return request(mod, n, args);
    }) as typeof backend.request);
    const confirm = vi.spyOn(store.ui, 'confirm').mockResolvedValue(true);
    const toast = vi.spyOn(store.ui, 'toast');
    return { backend, store, calls, confirm, toast };
}

const target = { acc: ACC, chat: DEMO_BOT, title: 'Demo Shop', ref: 'ref-inline-shop' };

describe('the controller', () => {
    beforeEach(() => forgetLocal());

    it('asks once per contact, never opens without a yes, and asks the contact only then', async () => {
        const { store, calls, confirm } = await onMock();
        const f = fakeLink();
        const host = new WebAppsHost(store, f.link);
        confirm.mockResolvedValueOnce(false);
        await host.open(target);
        expect(calls.some((c) => c[1] === 'webapp_open')).toBe(false);
        expect(f.opened).toHaveLength(0);
        await host.open(target);
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(String(confirm.mock.calls[1]![0].text)).toContain('Demo Shop opens its own web page');
        expect(f.opened).toHaveLength(1);
        host.closeAll();
        await host.open(target);
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(f.opened).toHaveLength(2);
    });

    it('opens the page with our theme and the bridge version, in a storage of the contact’s own', async () => {
        const { store, calls } = await onMock();
        const f = fakeLink();
        const host = new WebAppsHost(store, f.link);
        await host.open(target);
        const open = calls.find((c) => c[1] === 'webapp_open')!;
        expect(open[0]).toBe('mtproto');
        expect(open[2]).toMatchObject({ acc: ACC, jid: DEMO_BOT, ref: 'ref-inline-shop' });
        expect(Object.keys(JSON.parse(String(open[2].theme)))).toHaveLength(15);
        const spec = f.opened[0]!;
        expect(spec).toMatchObject({ kind: 'web', instance: await webAppInstance(ACC, DEMO_BOT), title: 'Demo Shop' });
        expect(spec.url).toContain('tgWebAppVersion=8.0');
        f.chrome('app-1', { t: 'ready' });
        expect(f.last('init')).toMatchObject({ name: 'Demo Shop', web: { bridge: 'telegram', data: false, sameOrigin: false } });
        // The address goes to the shell alone: never in what the chrome is told.
        expect(f.sent.join('\n')).not.toContain('tgWebAppData');
    });

    it('desktop: docked by default, and moved to a window and back as it is: its address is opened once', async () => {
        const { store } = await onMock();
        // The desktop frames an https page alone; the mock's is on localhost.
        const asked = vi.spyOn(store.api.wire.mtproto, 'webapp_open').mockImplementation((async () => ({ url: 'https://shop.example/app', session: 's', keep: 0, data: false, bridge: 'telegram', same_origin: false })) as never);
        const f = fakeLink();
        const moved: string[] = [];
        const rect = { x: 700, y: 60, width: 380, height: 600 };
        const link: AppHostLink = {
            ...f.link,
            kind: 'tauri',
            docks: async () => true,
            place: () => undefined,
            detach: async (l) => void moved.push(`window ${l}`),
            reattach: async (l) => void moved.push(`pane ${l}`),
        };
        const { paneModel } = await import('../src/state/apphost-pane.js');
        const instance = await webAppInstance(ACC, DEMO_BOT);
        const opening = new WebAppsHost(store, link).open(target);
        await waitUntil(() => paneModel(instance)?.holds === 'place');
        expect(paneModel(instance)).toMatchObject({ holds: 'place', detachable: true });
        paneModel(instance)!.rect(rect);
        await opening;
        expect(f.opened[0]).toMatchObject({ kind: 'web', attach: rect });
        paneModel(instance)!.detach();
        await waitUntil(() => !paneModel(instance));
        expect(f.last('place')).toEqual({ t: 'place', windowed: true, attachable: true });
        f.chrome('app-1', { t: 'attach' });
        await waitUntil(() => !!paneModel(instance));
        paneModel(instance)!.rect(rect);
        await waitUntil(() => f.last('place')?.windowed === false);
        expect(moved).toEqual(['window app-1', 'pane app-1']);
        expect(f.opened).toHaveLength(1);
        expect(asked).toHaveBeenCalledTimes(1);
    });

    it('a link refused is not asked about again at once', async () => {
        const { store, confirm } = await onMock();
        const f = fakeLink();
        const host = new WebAppsHost(store, f.link);
        await host.open(target);
        confirm.mockClear().mockResolvedValue(false);
        const link = async () => {
            f.chrome('app-1', { t: 'link', url: 'https://example.org/again' });
            await new Promise((r) => setTimeout(r, 0));
        };
        await link();
        await link();
        await link();
        expect(confirm).toHaveBeenCalledTimes(1);
        const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6000);
        await link();
        expect(confirm).toHaveBeenCalledTimes(2);
        later.mockRestore();
    });

    it('the same app again comes to the front; another of the contact replaces it', async () => {
        const { store } = await onMock();
        const f = fakeLink();
        const host = new WebAppsHost(store, f.link);
        await host.open(target);
        await host.open(target);
        expect(f.opened).toHaveLength(1);
        expect(f.link.focus).toHaveBeenCalledWith('app-1');
        await host.open({ ...target, ref: undefined, kind: 'main' });
        expect(f.opened).toHaveLength(2);
        expect(host.running).toBe(1);
    });

    it('opens no bridge it does not speak, and says why a ref is gone', async () => {
        const { store, backend, toast } = await onMock();
        const f = fakeLink();
        const host = new WebAppsHost(store, f.link);
        await host.open({ ...target, ref: 'stale' });
        expect(toast).toHaveBeenLastCalledWith('This button no longer works.', 5000);
        const real = backend.request;
        vi.mocked(backend.request).mockImplementation(((mod: string, n: string, args?: Args) =>
            n === 'webapp_open' ? Promise.resolve({ url: 'https://a.example/', session: 's', keep: 0, data: false, bridge: 'other', same_origin: false }) : real(mod, n, args)) as typeof backend.request);
        await host.open(target);
        expect(f.opened).toHaveLength(0);
        expect(toast).toHaveBeenLastCalledWith('This app is not supported here.', 4000);
        vi.mocked(backend.request).mockImplementation(((mod: string, n: string, args?: Args) =>
            n === 'webapp_open' ? Promise.resolve({ url: 'http://a.example/', session: 's', keep: 0, data: false, bridge: 'telegram', same_origin: false }) : real(mod, n, args)) as typeof backend.request);
        await host.open(target);
        expect(f.opened).toHaveLength(0);
    });

    it('keeps the session alive every keep seconds, and closes when it is gone', async () => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        const { store, calls, backend, toast } = await onMock();
        const f = fakeLink();
        const host = new WebAppsHost(store, f.link);
        await host.open(target);
        expect(calls.filter((c) => c[1] === 'webapp_keep')).toHaveLength(0);
        vi.advanceTimersByTime(60_000);
        await waitUntil(() => calls.filter((c) => c[1] === 'webapp_keep').length === 1);
        expect(calls.find((c) => c[1] === 'webapp_keep')![2]).toEqual({ acc: ACC, jid: DEMO_BOT, session: 'mock-session-ref-inline-shop' });
        const real = backend.request;
        vi.mocked(backend.request).mockImplementation(((mod: string, n: string, args?: Args) => (n === 'webapp_keep' ? Promise.reject(new Error('gone')) : real(mod, n, args))) as typeof backend.request);
        vi.advanceTimersByTime(60_000);
        await waitUntil(() => host.running === 0);
        expect(toast).toHaveBeenLastCalledWith('The app has closed.', 3000);
        vi.advanceTimersByTime(600_000);
    });

    it('sends a reply keyboard’s data and closes; an inline app’s is not sent', async () => {
        const { store, calls } = await onMock();
        const f = fakeLink();
        const host = new WebAppsHost(store, f.link);
        await host.open(target);
        f.chrome('app-1', { t: 'web-data', data: 'nope' });
        expect(calls.some((c) => c[1] === 'webapp_send_data')).toBe(false);
        host.closeAll();
        await host.open({ ...target, ref: 'ref-keyboard-order' });
        f.chrome('app-2', { t: 'ready' });
        expect(f.last('init')).toMatchObject({ web: { data: true } });
        f.chrome('app-2', { t: 'web-data', data: 'order:1' });
        await waitUntil(() => host.running === 0);
        expect(calls.find((c) => c[1] === 'webapp_send_data')![2]).toEqual({ acc: ACC, jid: DEMO_BOT, session: 'mock-session-ref-keyboard-order', data: 'order:1' });
    });

    it('asks about a link out, the whole address shown', async () => {
        const { store, confirm } = await onMock();
        const f = fakeLink();
        const host = new WebAppsHost(store, f.link);
        await host.open(target);
        confirm.mockResolvedValue(false);
        f.chrome('app-1', { t: 'link', url: 'https://example.org/shop' });
        await waitUntil(() => confirm.mock.calls.length === 2);
        expect(JSON.stringify(confirm.mock.calls[1]![0])).toContain('example.org');
    });

    it('closes with the contact’s chat or the account, and forgets the account’s storage', async () => {
        const { store } = await onMock();
        const f = fakeLink();
        const host = new WebAppsHost(store, f.link);
        await host.open(target);
        await host.forgetAccount(ACC, [DEMO_BOT]);
        expect(host.running).toBe(0);
        expect(f.forgotten).toEqual([await webAppInstance(ACC, DEMO_BOT)]);
    });

    it('asks the contact’s own apps once a session, [] on a refusal', async () => {
        const { store, calls } = await onMock();
        const host = new WebAppsHost(store, fakeLink().link);
        expect(host.knownList(ACC, DEMO_BOT)).toBeNull();
        expect(calls.some((c) => c[1] === 'webapp_list')).toBe(false);
        const list = await host.list(ACC, DEMO_BOT);
        expect(list.map((o) => o.kind)).toEqual(['menu', 'main']);
        await host.list(ACC, DEMO_BOT);
        expect(calls.filter((c) => c[1] === 'webapp_list')).toHaveLength(1);
        expect(await host.list(ACC, 'pavel@another.im')).toEqual([]);
        expect(WebAppsHost.offersApps({ bot: true, mtproto_capable: true, groupchat: false })).toBe(true);
        expect(WebAppsHost.offersApps({ bot: true, mtproto_capable: false, groupchat: false })).toBe(false);
        expect(WebAppsHost.offersApps({ bot: false, mtproto_capable: true, groupchat: false })).toBe(false);
    });

    it('never puts the page’s address in a log line', async () => {
        const logs: unknown[] = [];
        for (const k of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, k).mockImplementation((...a: unknown[]) => void logs.push(...a));
        const { store, backend } = await onMock();
        const f = fakeLink();
        const host = new WebAppsHost(store, f.link);
        await host.open({ ...target, ref: 'ref-keyboard-order' });
        f.chrome('app-1', { t: 'ready' });
        f.chrome('app-1', { t: 'web-closing', confirm: true });
        const real = backend.request;
        vi.mocked(backend.request).mockImplementation(((mod: string, n: string, args?: Args) =>
            n === 'webapp_send_data' || n === 'webapp_keep' ? Promise.reject(new Error('failed: internal-server-error')) : real(mod, n, args)) as typeof backend.request);
        f.chrome('app-1', { t: 'web-data', data: 'x' });
        await waitUntil(() => host.running === 0);
        const text = logs.map((l) => (l instanceof Error ? `${l.message} ${l.stack}` : typeof l === 'string' ? l : JSON.stringify(l))).join('\n');
        expect(text).not.toContain('tgWebAppData');
        expect(text).not.toContain('mock-miniapp');
        // And the spy did see lines (so a log of it would have been caught).
        console.warn('probe');
        expect(logs).toContain('probe');
    });
});

describe("the mock's demo bot (libtacky's rule: web apps only behind a registered gateway)", () => {
    it('is a contact of the linked Telegram gateway; unlinked, its buttons carry no app marks and its apps are refused', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const acc = (await backend.request('account', 'list', {}) as Array<{ jid: string }>)[0]!.jid;
        expect(DEMO_BOT.split('@')[1]).toBe('telegram.example.org');
        const newest = async () => ((await backend.request('message', 'history', { acc, chat: DEMO_BOT })) as Array<{ actions?: Array<{ app?: boolean }>; responses?: Array<{ app?: boolean }> }>).at(-1)!;
        await backend.request('mock', 'webapps', {});
        expect((await newest()).actions![0]!.app).toBe(true);
        expect(await backend.request('mtproto', 'webapp_list', { acc, jid: DEMO_BOT })).not.toEqual([]);
        await backend.request('gateway', 'unregister', { acc, jid: 'telegram.example.org' });
        await backend.request('mock', 'webapps', {});
        const m = await newest();
        expect([...m.actions!, ...m.responses!].some((b) => b.app)).toBe(false);
        expect(await backend.request('mtproto', 'webapp_list', { acc, jid: DEMO_BOT })).toEqual([]);
        await expect(backend.request('mtproto', 'webapp_open', { acc, jid: DEMO_BOT, ref: 'ref-inline-shop' })).rejects.toThrow(/not a web app gateway:/);
        await backend.stop();
    });
});

describe('app marks that come late (libtacky re-sends the rows as message <Edited>)', () => {
    it('redraws the bot\'s buttons with the mark, and without it once the gateway goes, no reload', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const acc = store.state.activeAccount;
        await backend.request('mock', 'webappsGateway', { linked: 0 });
        await backend.request('mock', 'webapps', {});
        await store.openChat(DEMO_BOT);
        const row = () => store.history.state.messages.find((m) => m.actions?.length);
        await waitUntil(() => !!row());
        expect(row()!.actions!.some((a) => a.app)).toBe(false);
        await import('../src/views/message-row.js');
        const el = document.createElement('aim-message-row') as HTMLElement & { message: unknown; avatarAcc: string; updateComplete: Promise<unknown> };
        el.avatarAcc = acc;
        el.message = row();
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.opens-app')).toBeNull();
        await backend.request('mock', 'webappsGateway', { linked: 1 });
        await waitUntil(() => !!row()!.actions!.some((a) => a.app));
        el.message = row();
        await el.updateComplete;
        expect([...el.shadowRoot!.querySelectorAll('.opens-app')].map((b) => b.textContent!.trim())).toEqual(['Open shop', 'Order']);
        await backend.request('mock', 'webappsGateway', { linked: 0 });
        await waitUntil(() => !row()!.actions!.some((a) => a.app));
        el.message = row();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.opens-app')).toBeNull();
        el.remove();
        await backend.stop();
    });
});

// -- the composer's app button ------------------------------------------------

describe("the bot's app button at the composer", () => {
    beforeEach(() => forgetLocal());

    const bot = { jid: DEMO_BOT, name: 'Demo Shop', bot: true, mtproto_capable: true, groupchat: false } as unknown as ChatEntry;

    it('is labelled by the menu button, "Open app" without one, and none without offers', () => {
        expect(appButton(null)).toBeNull();
        expect(appButton([])).toBeNull();
        expect(appButton([{ kind: 'menu', label: 'CinazesCard' }])).toEqual({ label: 'CinazesCard', kind: 'menu' });
        expect(appButton([{ kind: 'menu', label: '' }])).toEqual({ label: 'Open app', kind: 'menu' });
        expect(appButton([{ kind: 'main', label: 'Shop' }])).toEqual({ label: 'Open app', kind: 'main' });
        // Both: the menu app alone, no chooser (the main app is in the header menu).
        expect(appButton([{ kind: 'main', label: '' }, { kind: 'menu', label: 'CinazesCard' }])).toEqual({ label: 'CinazesCard', kind: 'menu' });
    });

    async function mount(chat: ChatEntry, offers?: Array<{ kind: string; label: string }>) {
        const m = await onMock();
        const f = fakeLink();
        const host = m.store.feature('webapps', (s) => new WebAppsHost(s, f.link));
        if (offers) {
            const real = vi.mocked(m.backend.request).getMockImplementation()!;
            vi.mocked(m.backend.request).mockImplementation(((mod: string, n: string, args?: Args) =>
                n === 'webapp_list' ? real(mod, n, args).then(() => offers) : real(mod, n, args)) as typeof m.backend.request);
        }
        const el = document.createElement('aim-webapp-button');
        el.store = m.store;
        el.acc = ACC;
        el.chat = chat;
        document.body.append(el);
        await el.updateComplete;
        return { ...m, f, host, el };
    }
    const button = (el: HTMLElement) => el.shadowRoot!.querySelector<HTMLButtonElement>('button.webapp-open');

    it('asks the bot once when its chat opens, and shows nothing until the answer', async () => {
        const { el, calls } = await mount(bot);
        expect(button(el)).toBeNull();
        await waitUntil(() => !!button(el));
        expect(calls.filter((c) => c[1] === 'webapp_list')).toHaveLength(1);
        expect(button(el)!.getAttribute('aria-label')).toBe('Catalogue');
        expect(button(el)!.hasAttribute('aria-haspopup')).toBe(false);
        el.chat = { ...bot };
        await el.updateComplete;
        expect(calls.filter((c) => c[1] === 'webapp_list')).toHaveLength(1);
    });

    it('is not there for a chat that offers no apps, nor for a bot that offers none', async () => {
        const plain = await mount({ ...bot, bot: false } as ChatEntry);
        await new Promise((r) => setTimeout(r, 20));
        expect(button(plain.el)).toBeNull();
        expect(plain.calls.some((c) => c[1] === 'webapp_list')).toBe(false);
        document.body.innerHTML = '';
        const none = await mount(bot, []);
        await waitUntil(() => none.calls.some((c) => c[1] === 'webapp_list'));
        await new Promise((r) => setTimeout(r, 20));
        expect(button(none.el)).toBeNull();
    });

    it('a failed ask is not kept: the next opening asks again', async () => {
        const { store, backend, calls } = await onMock();
        const host = new WebAppsHost(store, fakeLink().link);
        const real = vi.mocked(backend.request).getMockImplementation()!;
        vi.mocked(backend.request).mockImplementation(((mod: string, n: string, args?: Args) =>
            n === 'webapp_list' ? real(mod, n, args).then(() => Promise.reject(new Error('timed out'))) : real(mod, n, args)) as typeof backend.request);
        expect(await host.list(ACC, DEMO_BOT)).toEqual([]);
        expect(host.knownList(ACC, DEMO_BOT)).toBeNull();
        vi.mocked(backend.request).mockImplementation(real);
        expect((await host.list(ACC, DEMO_BOT)).map((o) => o.kind)).toEqual(['menu', 'main']);
        expect(calls.filter((c) => c[1] === 'webapp_list')).toHaveLength(2);
    });

    it('one app: a tap asks once, then opens the menu app in the host as a web page', async () => {
        const { el, f, confirm, calls } = await mount(bot, [{ kind: 'menu', label: 'CinazesCard' }]);
        await waitUntil(() => !!button(el));
        expect(button(el)!.textContent!.trim()).toBe('CinazesCard');
        expect(button(el)!.hasAttribute('aria-haspopup')).toBe(false);
        button(el)!.click();
        await waitUntil(() => f.opened.length === 1);
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(String(confirm.mock.calls[0]![0].text)).toContain('Demo Shop opens its own web page');
        expect(calls.find((c) => c[1] === 'webapp_open')![2]).toMatchObject({ acc: ACC, jid: DEMO_BOT, kind: 'menu' });
        expect(f.opened[0]).toMatchObject({ kind: 'web', title: 'Demo Shop' });
        expect(hasConsent(ACC, DEMO_BOT)).toBe(true);
    });

    it('both apps: a tap opens the menu app, no chooser and no second question', async () => {
        const { el, f, confirm, store, calls } = await mount(bot);
        grantConsent(ACC, DEMO_BOT);
        await waitUntil(() => !!button(el));
        const menu = vi.spyOn(store.ui, 'menu');
        button(el)!.click();
        await waitUntil(() => f.opened.length === 1);
        expect(menu).not.toHaveBeenCalled();
        expect(confirm).not.toHaveBeenCalled();
        expect(calls.find((c) => c[1] === 'webapp_open')![2]).toMatchObject({ kind: 'menu' });
    });

    it('a main app alone: the button says "Open app" and opens it', async () => {
        const { el, f, calls } = await mount(bot, [{ kind: 'main', label: 'Shop' }]);
        grantConsent(ACC, DEMO_BOT);
        await waitUntil(() => !!button(el));
        expect(button(el)!.textContent!.trim()).toBe('Open app');
        button(el)!.click();
        await waitUntil(() => f.opened.length === 1);
        expect(calls.find((c) => c[1] === 'webapp_open')![2]).toMatchObject({ kind: 'main' });
    });
});
