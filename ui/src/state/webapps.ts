import { t } from '../i18n/index.js';
import { errorCondition, rawReason, reasonWords } from './reason.js';
import type { MtprotoWebApp, MtprotoWebAppOffer } from '../protocol/generated/api.js';
import { knownBridge, siteOf, themeFrom, webAppError, webAppInstance, webFrameOk, withBridgeVersion, type ThemeParams } from '../protocol/webapp.js';
import { readToMain, type ChromeLabels, type ToChrome } from '../apphost/protocol.js';
import { ATTACHED_UNSUPPORTED, platformLink, type AppHostLink, type AppHostSpec } from './apphost-link.js';
import { dropPaneModel, paneUp, paneVisible, setPaneModel, type PaneRect } from './apphost-pane.js';
import { grantConsent, hasConsent } from './webapp-consent.js';
import { WebAppLogSession, webappLogging } from './webapp-log.js';
import { askToOpen, platformOpener } from './links.js';
import { PROMPT_COOLDOWN_MS } from './webxdc.js';
import { errorText } from './observable.js';
import { accChatKey } from './per-account.js';
import type { Store } from './store.js';

/*
 * A gateway contact's web app, the main page's half (docs/webapps.md): a
 * bot's page behind a gateway, opened from a button its message marks
 * (Message.actions[i].app, responses[i].app) or from the contact's menu
 * (`mtproto webapp_list`), through libtacky's `mtproto webapp_open`.
 *
 * The page's address carries the user's login for the contact's site (a
 * bearer secret): it goes from libtacky's answer to the shell's
 * `apphost_open` (or the pane's frame) and nowhere else -- never logged,
 * never in an error, a title or a store, dropped when the app closes.
 *
 * The chrome around the page (apphost/chrome.ts) speaks the page's bridge
 * (apphost/telegram-bridge.ts); this side keeps the session alive
 * (`webapp_keep` every `keep` seconds), sends a reply keyboard's data
 * (`webapp_send_data`) and asks about every link out. No page is asked of
 * the gateway before the user's press (only the list of the contact's own
 * apps, when its chat opens), and the first open of a contact's apps asks
 * the user once.
 */

/** What to open: a button's app (its ref) or the contact's own (menu, main). */
export interface WebAppTarget {
    acc: string;
    /** The contact's bare JID: the chat. */
    chat: string;
    /** The contact's name, for the question and the header. */
    title: string;
    ref?: string;
    kind?: 'menu' | 'main';
}

interface Session {
    label: string;
    mode: 'pane' | 'window' | 'activity';
    shown?: boolean;
    /** The shell can lay its chrome over the pane: asked as it opens. */
    docks?: boolean;
    rect: PaneRect | null;
    waiting: Array<(r: PaneRect | null) => void>;
    instance: string;
    acc: string;
    chat: string;
    title: string;
    site: string;
    /** What was opened: a ref, or a kind. */
    what: string;
    app: Omit<MtprotoWebApp, 'url'>;
    keepTimer: ReturnType<typeof setInterval> | null;
    /** The page asked to be asked before it closes. */
    confirmClose: boolean;
    /** Data went: the app closes once it is answered. */
    sending: boolean;
    /** Its log, while Enable logging is on (state/webapp-log.ts). */
    log: WebAppLogSession | null;
    off: Array<() => void>;
}

/** The words a chrome hosting a web app draws. */
function labels(site: string): ChromeLabels {
    return {
        close: t('Close'),
        menu: t('Menu'),
        source: t('Source code'),
        from: site,
        failed: t('The app could not be loaded.'),
        attach: t('Dock window'),
        minimize: t('Minimize'),
        maximize: t('Maximize'),
        restore: t('Restore'),
        ok: t('OK'),
        cancel: t('Cancel'),
        back: t('Back'),
        closeAsk: t('Close the app? Changes you made may not be saved.'),
        closeAnyway: t('Close'),
    };
}

/** The page's colours as the 15 theme parameters, each #RRGGBB (protocol/webapp.ts themeFrom). */
export function pageTheme(doc: Document | undefined = typeof document === 'undefined' ? undefined : document): ThemeParams {
    return themeFrom((name) => {
        if (!doc?.body || typeof getComputedStyle !== 'function') return '';
        // Resolved by the engine, whatever the variable's form (a hex, rgb(), color-mix()).
        const probe = doc.createElement('span');
        probe.style.color = `var(${name})`;
        probe.style.display = 'none';
        doc.body.append(probe);
        const v = getComputedStyle(probe).color || getComputedStyle(doc.documentElement).getPropertyValue(name);
        probe.remove();
        return v;
    });
}

export class WebAppsHost {
    #store: Store;
    #link: AppHostLink;
    #sessions = new Map<string, Session>();
    /** What each contact offers outside its messages, asked once a session (`webapp_list`). */
    #lists = new Map<string, MtprotoWebAppOffer[] | Promise<MtprotoWebAppOffer[]>>();
    #themeTimer: ReturnType<typeof setTimeout> | null = null;

    constructor(store: Store, link?: AppHostLink) {
        this.#store = store;
        this.#link = link ?? platformLink();
        store.ui.subscribe((state) => {
            for (const s of [...this.#sessions.values()]) {
                if (s.mode !== 'pane') continue;
                if (!paneUp(state, s.instance)) {
                    if (s.shown) this.#close(s);
                } else {
                    s.shown = true;
                    this.#place(s);
                }
            }
        });
        // The contact's chat or the account gone: its apps with it.
        store.backend.on('chatlist', 'Remove', (args) => this.#closeWhere(String(args.acc ?? ''), String(args.jid ?? '')));
        store.backend.on('account', 'Removed', (args) => this.#closeWhere(String(args.acc ?? '')));
        // Our colours changed: every open page is told.
        if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
            new MutationObserver(() => this.#themeChanged()).observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
        }
    }

    get running(): number {
        return this.#sessions.size;
    }

    /** Whether the contact's chat may offer web apps: a 1:1 bot behind a gateway that speaks mtproto/1. */
    static offersApps(chat: { bot?: boolean; mtproto_capable?: boolean; groupchat?: boolean; kind?: string }): boolean {
        return !!chat.bot && !!chat.mtproto_capable && !chat.groupchat && (chat.kind ?? 'chat') === 'chat';
    }

    /** The contact's own apps if already asked; null while unknown. */
    knownList(acc: string, jid: string): MtprotoWebAppOffer[] | null {
        const v = this.#lists.get(accChatKey(acc, jid));
        return Array.isArray(v) ? v : null;
    }

    /**
     * Ask the contact which apps it offers, once a session; [] on any
     * refusal. An answer is kept for the session; a failure (the gateway
     * not ready, a timeout) is not, so the chat's next opening asks again.
     */
    list(acc: string, jid: string): Promise<MtprotoWebAppOffer[]> {
        const k = accChatKey(acc, jid);
        const had = this.#lists.get(k);
        if (had) return Promise.resolve(had);
        const p = this.#store.api.wire.mtproto
            .webapp_list({ acc, jid })
            .then((list) => {
                const offers = Array.isArray(list) ? list.filter((o) => o && (o.kind === 'menu' || o.kind === 'main')) : [];
                if (this.#lists.get(k) === p) this.#lists.set(k, offers);
                return offers;
            })
            .catch(() => {
                if (this.#lists.get(k) === p) this.#lists.delete(k);
                return [] as MtprotoWebAppOffer[];
            });
        this.#lists.set(k, p);
        return p;
    }

    /**
     * Open a web app on the user's press: asked once per contact, then the
     * page asked of the contact and hosted. The contact's app already open
     * comes to the front when it is the same one, else it is replaced.
     */
    async open(target: WebAppTarget): Promise<void> {
        const { acc, chat } = target;
        if (!target.ref && !target.kind) return;
        const instance = await webAppInstance(acc, chat);
        // A second press while the first is asked about or on its way: one app.
        if (this.#opening.has(instance)) return;
        this.#opening.add(instance);
        try {
            await this.#open(target, instance);
        } finally {
            this.#opening.delete(instance);
        }
    }

    #opening = new Set<string>();

    async #open(target: WebAppTarget, instance: string): Promise<void> {
        const { acc, chat } = target;
        const what = target.ref ? `ref:${target.ref}` : `kind:${target.kind}`;
        const running = this.#sessions.get(instance);
        if (running) {
            if (running.what === what) {
                this.#link.focus?.(running.label);
                return;
            }
            this.#close(running);
        }
        if (!hasConsent(acc, chat)) {
            const yes = await this.#store.ui.confirm({
                title: t('Open web page?'),
                text: t('{bot} opens its own web page. It will see your IP address and your name.', { bot: target.title || chat }),
                confirm: t('Open'),
            });
            if (!yes) return;
            grantConsent(acc, chat);
        }
        let app: MtprotoWebApp;
        try {
            app = await this.#store.api.wire.mtproto.webapp_open({
                acc,
                jid: chat,
                ...(target.ref ? { ref: target.ref } : { kind: target.kind! }),
                theme: JSON.stringify(pageTheme()),
            });
        } catch (err) {
            this.#store.ui.toast(openFailure(rawReason(err), errorCondition(err)), 5000);
            return;
        }
        if (!knownBridge(String(app.bridge ?? ''))) {
            this.#store.ui.toast(t('This app is not supported here.'), 4000);
            return;
        }
        const url = withBridgeVersion(String(app.url ?? ''));
        if (!webFrameOk(url, this.#link.kind === 'direct' && (import.meta.env.VITE_MOCK === '1' || !!import.meta.env.DEV))) {
            this.#store.ui.toast(t('This app is not supported here.'), 4000);
            return;
        }
        const s: Session = {
            label: '',
            mode: 'window',
            rect: null,
            waiting: [],
            instance,
            acc,
            chat,
            title: target.title || chat,
            site: siteOf(url),
            what,
            app: { session: String(app.session ?? ''), keep: Number(app.keep) || 0, data: app.data === true, bridge: String(app.bridge), same_origin: app.same_origin === true },
            keepTimer: null,
            confirmClose: false,
            sending: false,
            log: webappLogging() ? new WebAppLogSession(target.title || chat) : null,
            off: [],
        };
        this.#sessions.set(instance, s);
        try {
            await this.#start(s, { instance, kind: 'web', title: s.title, url, ...(s.log ? { log: true } : {}) });
        } catch (err) {
            this.#sessions.delete(instance);
            this.#hidePane(s);
            // The shell's words name no address: they are its own.
            this.#store.ui.toast(t('Could not open the app: {why}', { why: errorText(err) }), 5000);
            return;
        }
        this.#keepAlive(s);
    }

    /** Pressed a button whose message marks it an app: true when it opened one (or was asked to). */
    async press(acc: string, chat: string, title: string, b: { app?: boolean; app_ref?: string } | undefined, encrypted: boolean): Promise<boolean> {
        if (!b?.app || !b.app_ref || encrypted) return false;
        await this.open({ acc, chat, title, ref: b.app_ref });
        return true;
    }

    #keepAlive(s: Session): void {
        if (s.app.keep <= 0) return;
        s.keepTimer = setInterval(() => {
            if (this.#sessions.get(s.instance) !== s) return;
            this.#store.api.wire.mtproto.webapp_keep({ acc: s.acc, jid: s.chat, session: s.app.session }).catch((err: unknown) => {
                const why = rawReason(err);
                if (webAppError(why, errorCondition(err)) === 'gone') {
                    this.#close(s);
                    this.#store.ui.toast(t('The app has closed.'), 3000);
                } else {
                    console.warn('anotherim: a web app was not kept open', why);
                }
            });
        }, s.app.keep * 1000);
    }

    async #start(s: Session, spec: AppHostSpec): Promise<void> {
        const kind = this.#link.kind;
        if (kind === 'android') {
            s.mode = 'activity';
            this.#bind(s, await this.#link.open(spec));
            return;
        }
        s.mode = 'pane';
        if (kind === 'direct') {
            this.#bind(s, await this.#link.open(spec));
            this.#showPane(s, 'direct');
            return;
        }
        s.docks = (await this.#link.docks?.()) === true;
        if (!s.docks) {
            s.mode = 'window';
            this.#bind(s, await this.#link.open(spec));
            return;
        }
        this.#showPane(s, 'place');
        const rect = await this.#firstRect(s);
        try {
            if (!rect) throw new Error(ATTACHED_UNSUPPORTED);
            this.#bind(s, await this.#link.open({ ...spec, attach: rect }));
        } catch (err) {
            if (!rawReason(err).includes(ATTACHED_UNSUPPORTED)) throw err;
            this.#hidePane(s);
            s.mode = 'window';
            this.#bind(s, await this.#link.open(spec));
            return;
        }
        this.#place(s);
    }

    #bind(s: Session, label: string): void {
        s.label = label;
        s.off.push(this.#link.onMessage(label, (msg) => this.#fromChrome(s, msg)));
        s.off.push(this.#link.onClosed(label, () => this.#ended(s)));
    }

    #showPane(s: Session, holds: 'direct' | 'place'): void {
        s.shown = false;
        setPaneModel({
            instance: s.instance,
            title: s.title,
            from: s.site,
            icon: '',
            source: '',
            holds,
            label: holds === 'direct' ? s.label : '',
            detachable: holds === 'place' && !!this.#link.detach,
            rect: (r) => {
                s.rect = r;
                if (r) for (const w of s.waiting.splice(0)) w(r);
                this.#place(s);
            },
            detach: () => void this.#detach(s),
            openSource: () => undefined,
        });
        this.#store.ui.show('apphost', { instance: s.instance });
    }

    #hidePane(s: Session): void {
        s.shown = false;
        const ui = this.#store.ui;
        const col = ui.state.attached.find((x) => x.kind === 'apphost' && x.props.instance === s.instance);
        if (col) ui.detach(col.id);
        const sheet = ui.state.sheets.find((x) => x.kind === 'apphost' && x.props.instance === s.instance);
        if (sheet) ui.close(sheet.id);
        dropPaneModel(s.instance);
        for (const w of s.waiting.splice(0)) w(null);
    }

    #firstRect(s: Session): Promise<PaneRect | null> {
        if (s.rect) return Promise.resolve(s.rect);
        return new Promise((resolve) => {
            const timer = setTimeout(() => resolve(s.rect), 3000);
            s.waiting.push((r) => {
                clearTimeout(timer);
                resolve(r);
            });
        });
    }

    #place(s: Session): void {
        if (s.mode !== 'pane' || !s.label || !s.rect || !this.#link.place) return;
        const win = typeof window === 'undefined' ? { width: 0, height: 0 } : { width: window.innerWidth, height: window.innerHeight };
        const visible = paneUp(this.#store.ui.state, s.instance) && paneVisible(this.#store.ui.state, s.instance, s.rect, win, this.#store.ui.shellModal);
        this.#link.place(s.label, s.rect, visible);
    }

    /** "Open in a window": the page goes on there as it is (its address would open once), its header the window's. */
    async #detach(s: Session): Promise<void> {
        if (s.mode !== 'pane' || !this.#link.detach) return;
        try {
            await this.#link.detach(s.label);
        } catch (err) {
            this.#store.ui.toast(t('Could not open the app: {why}', { why: errorText(err) }), 5000);
            return;
        }
        s.mode = 'window';
        this.#send(s, { t: 'place', windowed: true, attachable: true });
        this.#hidePane(s);
    }

    /** "Dock window" in the app's window: back over the pane. */
    async #reattach(s: Session): Promise<void> {
        if (s.mode !== 'window' || !this.#link.reattach) return;
        s.mode = 'pane';
        s.rect = null;
        this.#showPane(s, 'place');
        try {
            const rect = await this.#firstRect(s);
            if (!rect) throw new Error(ATTACHED_UNSUPPORTED);
            await this.#link.reattach(s.label, rect);
            this.#send(s, { t: 'place', windowed: false, attachable: false });
            this.#place(s);
        } catch (err) {
            s.mode = 'window';
            this.#hidePane(s);
            this.#store.ui.toast(t('Could not open the app: {why}', { why: errorText(err) }), 5000);
        }
    }

    #send(s: Session, m: ToChrome): void {
        this.#link.send(s.label, JSON.stringify(m));
    }

    #fromChrome(s: Session, text: string): void {
        const m = readToMain(text);
        if (!m || this.#sessions.get(s.instance) !== s) return;
        switch (m.t) {
            case 'ready':
                this.#send(s, {
                    t: 'init',
                    name: s.title,
                    icon: '',
                    sender: s.title,
                    source: '',
                    labels: labels(s.site),
                    theme: chromeVars(),
                    attachable: s.mode === 'window' && s.docks === true && !!this.#link.reattach,
                    web: { bridge: 'telegram', data: s.app.data, sameOrigin: s.app.same_origin, theme: pageTheme() },
                    ...(s.log ? { log: true } : {}),
                });
                return;
            case 'log':
                s.log?.event(m.level, m.event, m.url, m.status, m.message);
                return;
            case 'link':
                if (/^https?:/i.test(m.url)) void this.#openLink(m.url);
                return;
            case 'web-closing':
                s.confirmClose = m.confirm;
                return;
            case 'web-data':
                if (!s.app.data || s.sending) return;
                s.sending = true;
                this.#store.api.wire.mtproto
                    .webapp_send_data({ acc: s.acc, jid: s.chat, session: s.app.session, data: m.data })
                    .catch((err: unknown) => this.#store.ui.toast(t('Could not send: {why}', { why: errorText(err) }), 4000))
                    .finally(() => this.#close(s));
                return;
            case 'close':
                this.#close(s);
                return;
            case 'attach':
                void this.#reattach(s);
                return;
            default:
                // Nothing else of a chrome's is a web app's.
                return;
        }
    }

    /** A link out of a page: the whole address asked about, then the system's opener; one at a time. */
    #asking = false;
    /** None before this time: after a No an app that asks on cannot bury the window in questions. */
    #quietUntil = 0;
    async #openLink(url: string): Promise<void> {
        if (this.#asking || Date.now() < this.#quietUntil) return;
        this.#asking = true;
        try {
            if (await askToOpen(this.#store, url)) await platformOpener()(url);
            else this.#quietUntil = Date.now() + PROMPT_COOLDOWN_MS;
        } finally {
            this.#asking = false;
        }
    }

    #themeChanged(): void {
        if (!this.#sessions.size || this.#themeTimer) return;
        this.#themeTimer = setTimeout(() => {
            this.#themeTimer = null;
            const theme = pageTheme();
            for (const s of this.#sessions.values()) if (s.label) this.#send(s, { t: 'web-theme', theme });
        }, 100);
    }

    #close(s: Session): void {
        if (s.label) this.#link.close(s.label);
        this.#ended(s);
    }

    #ended(s: Session): void {
        if (this.#sessions.get(s.instance) !== s) return;
        this.#sessions.delete(s.instance);
        s.log?.end();
        if (s.keepTimer) clearInterval(s.keepTimer);
        s.keepTimer = null;
        for (const off of s.off.splice(0)) off();
        this.#hidePane(s);
    }

    #closeWhere(acc: string, chat?: string): void {
        for (const s of [...this.#sessions.values()]) if (s.acc === acc && (chat === undefined || s.chat.toLowerCase() === chat.toLowerCase())) this.#close(s);
        for (const k of [...this.#lists.keys()]) if (k.startsWith(`${acc}\n`) && (chat === undefined || k === accChatKey(acc, chat))) this.#lists.delete(k);
    }

    closeAll(): void {
        for (const s of [...this.#sessions.values()]) this.#close(s);
    }

    /**
     * An account removed: its apps closed and what their pages kept on this
     * device (each contact's webview storage) deleted. `bots`: the contacts
     * it let open, read before the account's entries went.
     */
    async forgetAccount(acc: string, bots: readonly string[]): Promise<void> {
        this.#closeWhere(acc);
        for (const bot of bots) {
            const instance = await webAppInstance(acc, bot);
            await this.#link.forget?.(instance).catch((err: unknown) => console.warn("anotherim: a web app's storage was not forgotten", errorText(err)));
        }
    }
}

/** The reader's line for a refused open. */
export function openFailure(why: string, condition = ''): string {
    switch (webAppError(why, condition)) {
        case 'gone':
            return t('This button no longer works.');
        case 'unsupported':
            return t('This app is not supported here.');
        default:
            return t('Could not open the app: {why}', { why: reasonWords(why, condition) });
    }
}

/** The chrome's own colours (its header, bar and popups), as the xdc chrome gets them. */
function chromeVars(): Record<string, string> {
    if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return {};
    const css = getComputedStyle(document.documentElement);
    const map: Record<string, string> = {
        '--background': '--bg',
        '--surface': '--card',
        '--text-primary': '--fg',
        '--text-dim': '--dim',
        '--accent': '--accent',
        '--hairline': '--line',
        '--menu-hover': '--hover',
        '--danger': '--danger',
        '--font': '--font',
    };
    const out: Record<string, string> = {};
    for (const [from, to] of Object.entries(map)) {
        const v = css.getPropertyValue(from).trim();
        if (v) out[to] = v;
    }
    return out;
}

export function webapps(store: Store): WebAppsHost {
    return store.feature('webapps', (s) => new WebAppsHost(s));
}
