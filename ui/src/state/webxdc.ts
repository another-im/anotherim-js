import { t } from '../i18n/index.js';
import { rawReason, reason, refusedAs } from './reason.js';
import type { JsonValue } from '../protocol/frames.js';
import type { Attachment, Message } from '../protocol/model.js';
import { writeFile } from '../protocol/transport.js';
import { MAX_APP_BYTES, MAX_APP_FILES, MAX_STORAGE, chatKey, instanceId, mimeOf, webxdcScript } from '../protocol/webxdc.js';
import type { WebxdcApp } from '../protocol/generated/api.js';
import { bytesToBase64, readToMain, type ChromeLabels, type ToChrome, type UpdateIn } from '../apphost/protocol.js';
import { ATTACHED_UNSUPPORTED, platformLink, type AppFile, type AppHostLink, type AppHostSpec } from './apphost-link.js';
import { dropPaneModel, paneUp, paneVisible, setPaneModel, type PaneModel, type PaneRect } from './apphost-pane.js';
import { appCards, cardKey, instanceKey } from './webxdc-cards.js';
import { appCache, cardName, claimedHash, sentName, type AppCache } from './app-cache.js';
import { WebAppLogSession, webappLogging } from './webapp-log.js';
import { eventKey, keyOf } from '../protocol/message-key.js';
import { wireBool } from '../protocol/coerce.js';
import { omemoChats } from './omemo-chat.js';
import { askToOpen, platformOpener } from './links.js';
import { drafts } from './drafts.js';
import { errorText } from './observable.js';
import type { Store } from './store.js';

/*
 * XEP-0491 WebXDC apps, the main page's half (docs/webxdc.md): what the
 * cards show, opening an app in its chrome (a window of its own in the
 * shells, a dialog in a browser tab), and the traffic between the chrome
 * and libtacky's `webxdc` module.
 *
 * libtacky keeps everything that is the app's: its archive (read by its
 * bounded zip reader through `describe` and `file`), its updates numbered
 * per instance, the realtime data. This file moves them: an update the
 * app sends becomes `webxdc send_update`, one that is filed (`<Update>`)
 * is fetched and handed down, realtime data both ways while the app has
 * joined its channel. Nothing here runs app code.
 */

/** Where the archive is, when libtacky does not hold it (a browser tab keeps attachments in the page). */
export type ArchiveSource = { path: string } | { data: string } | Record<string, never>;

/** A running app: one chrome per instance. */
interface Session {
    label: string;
    /** Where its chrome is: over the side pane, a window of its own, the Android activity. */
    mode: 'pane' | 'window' | 'activity';
    /** The pane has been seen up since it was asked for (so its going is a close). */
    shown?: boolean;
    /** The shell can lay its chrome over the pane: asked as it opens. */
    docks?: boolean;
    /** The pane's rectangle, as last told. */
    rect: PaneRect | null;
    /** A question of this app's is open (`#ask`). */
    asking: boolean;
    /** No question of this app's before this moment (after a No). */
    quietUntil: number;
    /** Who waits for the pane's first rectangle. */
    waiting: Array<(r: PaneRect | null) => void>;
    instance: string;
    acc: string;
    chat: string;
    appId: string;
    /** The message whose card opened it (`Message.id`, '' for none): asked again when its instance's app may have changed. */
    msgId: string;
    /** That message's key (`keyOf`): its retraction closes the app. */
    msgKey: string;
    app: WebxdcApp;
    icon: string;
    sender: string;
    /** Sent by this account. */
    own: boolean;
    /** The last serial handed down; the next fetch asks after it. */
    sent: number;
    listening: boolean;
    joined: boolean;
    /** One fetch at a time, in order. */
    pumping: Promise<void>;
    /** The update allowance (`Bucket`). */
    bucket: Bucket;
    /** Its log, while Enable logging is on (state/webapp-log.ts). */
    log: WebAppLogSession | null;
    off: Array<() => void>;
}

/**
 * How fast an app may send: a burst of `size`, then one every `everyMs`.
 * The spec asks apps for one per `sendUpdateInterval`; this only stops a
 * runaway loop flooding the chat.
 */
/** After a No, how long an app's further questions are answered no without asking. */
export const PROMPT_COOLDOWN_MS = 5000;

export class Bucket {
    #tokens: number;
    #at: number;
    constructor(
        readonly size = 20,
        readonly everyMs = 1000,
        private now: () => number = Date.now,
    ) {
        this.#tokens = size;
        this.#at = now();
    }

    take(): boolean {
        const now = this.now();
        this.#tokens = Math.min(this.size, this.#tokens + (now - this.#at) / this.everyMs);
        this.#at = now;
        if (this.#tokens < 1) return false;
        this.#tokens -= 1;
        return true;
    }
}

/** libtacky's refusal of an update in a chat it cannot seal it in, in the reader's words; else the backend's. */
export function refusalText(err: unknown): string {
    if (refusedAs(err, { code: /^WEBXDC ENCRYPTED$/, text: /WEBXDC ENCRYPTED|would go in the clear/ })) return t('Apps cannot run in this encrypted chat.');
    if (refusedAs(err, { code: /^(OTR|MTPROTO) REFUSED\b/, text: /SECRET|OTR|MTPROTO/ })) return t('A secret chat carries text only.');
    return reason(err);
}

/** The main page's colours, for a chrome in a window of its own. */
const THEME_VARS = ['--background', '--surface', '--text-primary', '--text-dim', '--accent', '--hairline', '--menu-hover', '--font'];

function themeOf(doc: Document | undefined): Record<string, string> {
    const out: Record<string, string> = {};
    if (!doc?.documentElement || typeof getComputedStyle !== 'function') return out;
    const css = getComputedStyle(doc.documentElement);
    const map: Record<string, string> = {
        '--background': '--bg',
        '--surface': '--card',
        '--text-primary': '--fg',
        '--text-dim': '--dim',
        '--accent': '--accent',
        '--hairline': '--line',
        '--menu-hover': '--hover',
        '--font': '--font',
    };
    for (const v of THEME_VARS) {
        const value = css.getPropertyValue(v).trim();
        if (value) out[map[v]!] = value;
    }
    return out;
}

export class WebxdcHost {
    #store: Store;
    #link: AppHostLink;
    /** The archives this device has, each once (state/app-cache.ts). */
    #cache: AppCache;
    #sessions = new Map<string, Session>();
    /**
     * Where libtacky reads an archive it does not hold (a browser tab's
     * attachments), by card (`cardKey`: the instance and the message), never
     * by url alone: the same url under another message is another card.
     */
    #sources = new Map<string, Promise<ArchiveSource>>();

    #now: () => number;

    constructor(store: Store, link?: AppHostLink, now: () => number = Date.now) {
        this.#store = store;
        this.#now = now;
        this.#link = link ?? platformLink();
        this.#cache = appCache(store);
        // An app came in: a card that had none here may have it now.
        this.#cache.subscribe(() => appCards.dropWhere('away'));
        // The pane closed (its close, Esc, the back gesture): the app with it.
        // And whatever the page draws over it hides the native webview there.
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
        store.backend.on('webxdc', 'Update', (args) => this.#onUpdate(args));
        store.backend.on('webxdc', 'Realtime', (args) => this.#onRealtime(args));
        // The app an instance serves may change (libtacky tells its widget
        // rows again as <Edited>: its origin moved, its widget retracted), so
        // may whether a chat takes a clear widget (its encryption): its cards
        // are described anew, and an app whose message is no app now closes.
        store.backend.on('message', 'Edited', (args) => {
            const m = args.message as unknown as Message | undefined;
            if (m?.thread) this.#appChanged(String(args.acc ?? ''), String(args.jid ?? ''), m.thread);
        });
        // A retracted widget's own card and app go; libtacky tells the
        // instance's other widget rows as <Edited> (above) when the app it
        // serves changes with it.
        store.backend.on('message', 'Retracted', (args) => this.#retracted(String(args.acc ?? ''), String(args.jid ?? ''), eventKey(args)));
        store.backend.on('omemo', 'Enabled', (args) => this.#encryptionSet(String(args.acc ?? ''), String(args.jid ?? ''), wireBool(args.value)));
        // OpenPGP chosen for the chat, or given up for whatever OMEMO is there.
        store.backend.on('ox', 'Enabled', (args) => {
            const [acc, chat] = [String(args.acc ?? ''), String(args.jid ?? '')];
            this.#encryptionSet(acc, chat, wireBool(args.value) || omemoChats(this.#store).own(acc, chat).enabled);
        });
    }

    /** Whether each chat a card or app was drawn in had OMEMO on then, by `acc|chat`: what <Enabled> is compared with. */
    #encrypted = new Map<string, boolean>();

    /** The chat's OMEMO as the store holds it, noted when a card or app of it is drawn. */
    #noteEncryption(acc: string, chat: string): void {
        const st = omemoChats(this.#store).get(acc, chat);
        if (st.known) this.#encrypted.set(instanceKey(acc, chat, ''), st.enabled);
    }

    /**
     * omemo <Enabled>: it comes on every set_enabled and for a choice another
     * device of ours made, so only a value other than the one held is a change.
     */
    #encryptionSet(acc: string, chat: string, on: boolean): void {
        if (!acc || !chat) return;
        const k = instanceKey(acc, chat, '');
        const was = this.#encrypted.get(k);
        this.#encrypted.set(k, on);
        if (was === undefined || was === on) return;
        this.#encryptionChanged(acc, chat);
    }

    /** A row retracted: its card forgotten, and an app it opened closed. */
    #retracted(acc: string, chat: string, msg: string): void {
        if (!acc || !chat || !msg) return;
        const row = instanceKey(acc, chat, '').replace(/\|$/, '');
        const names = appCards.keysOf(row).filter((k) => k.endsWith(`|${msg}`)).flatMap((k) => [`card|${k}`, `sent|${k.slice(0, -msg.length - 1)}`]);
        if (names.length) void this.#cache.forget(acc, names);
        appCards.dropMessage(row, msg);
        for (const s of [...this.#sessions.values()]) {
            if (s.acc === acc && chatKey(s.chat) === chatKey(chat) && s.msgKey === msg) this.#close(s);
        }
    }

    /**
     * An instance's app (or, with no `appId`, any of the chat's) may be
     * another now: its cards forgotten, each drawn again asks afresh, and a
     * running app whose message libtacky no longer serves is closed.
     */
    #appChanged(acc: string, chat: string, appId = ''): void {
        if (!acc || !chat) return;
        appCards.drop(appId ? instanceKey(acc, chat, appId) : instanceKey(acc, chat, '').replace(/\|$/, ''));
        for (const s of [...this.#sessions.values()]) {
            if (s.acc !== acc || chatKey(s.chat) !== chatKey(chat) || (appId && s.appId !== appId)) continue;
            this.#store.api.wire.webxdc
                .describe({ acc, jid: s.chat, app_id: s.appId, ...(s.msgId ? { id: s.msgId } : {}) })
                .catch((err: unknown) => {
                    if (isNoApp(err)) this.#close(s);
                });
        }
    }

    /**
     * A chat's encryption changed: whether a clear widget is an app there
     * changed with it. Its running apps close and its cards are described anew.
     */
    #encryptionChanged(acc: string, chat: string): void {
        if (!acc || !chat) return;
        for (const s of [...this.#sessions.values()]) if (s.acc === acc && chatKey(s.chat) === chatKey(chat)) this.#close(s);
        appCards.drop(instanceKey(acc, chat, '').replace(/\|$/, ''));
    }

    /** The open sessions' count, for the tests. */
    get running(): number {
        return this.#sessions.size;
    }

    /** The archive's bytes, from the cache of the application; null where it has none. Never fetched. */
    #held(acc: string, chat: string, m: Message, a: Attachment): Promise<Uint8Array | null> {
        const name = cardName(acc, chat, m.thread ?? '', keyOf(m));
        // What was sent from here went in before its message had a key.
        const sent = m.is_outgoing ? [sentName(acc, chat, m.thread ?? '')] : [];
        return this.#cache.find(acc, [name, ...sent], claimedHash(a));
    }

    /**
     * Bytes for libtacky to read: put into the backend's files in a browser
     * tab, else handed over whole -- never a readable file on a disk.
     */
    async #handOver(bytes: Uint8Array, name: string): Promise<ArchiveSource> {
        const { browser, files } = this.#store.backend;
        if (browser && files) return { path: await writeFile(files, 'xfer', name || 'app.xdc', new Blob([bytes as BlobPart])) };
        return { data: bytesToBase64(bytes) };
    }

    /**
     * An archive libtacky does not hold: the application's own copy, else,
     * in a browser tab with `fetch`, the page's attachment, which goes into
     * the cache then. Null: nowhere on this device.
     */
    async #source(key: string, acc: string, chat: string, m: Message, a: Attachment, fetch: boolean): Promise<ArchiveSource | null> {
        const had = this.#sources.get(key);
        if (had) return had;
        const bytes = await this.#held(acc, chat, m, a);
        if (bytes) return this.#keepSource(key, this.#handOver(bytes, a.name));
        if (!fetch || !this.#store.backend.browser) return null;
        return this.#keepSource(
            key,
            (async () => {
                const got = await this.#store.attachmentBytes(a.url);
                void this.#cache.put(acc, got, [cardName(acc, chat, m.thread ?? '', keyOf(m))]);
                return this.#handOver(got, a.name);
            })(),
        );
    }

    /** A path in a tab's own files is asked for once a card; bytes are never held here. */
    #keepSource(key: string, p: Promise<ArchiveSource>): Promise<ArchiveSource> {
        if (!this.#store.backend.browser) return p;
        p.catch(() => this.#sources.delete(key));
        this.#sources.set(key, p);
        return p;
    }

    /** An app libtacky read from its own copy of the file: into the application's cache, for its other chats. */
    async #share(acc: string, chat: string, m: Message, a: Attachment): Promise<void> {
        const name = cardName(acc, chat, m.thread ?? '', keyOf(m));
        // Ours went in as it was sent (state/apps.ts).
        if (m.is_outgoing || !a.url || (await this.#cache.has([name]))) return;
        try {
            await this.#cache.put(acc, await this.#store.attachmentBytes(a.url), [name]);
        } catch (err) {
            console.warn('anotherim: an app was not kept for other chats', errorText(err));
        }
    }

    /** Cards being looked for (`look`). */
    #looking = new Set<string>();

    /**
     * A card whose file was not downloaded here: described all the same
     * when this device has the app (libtacky's copy of what we sent, or the
     * application's from another chat), else `away`. Fetches nothing.
     */
    async look(acc: string, chat: string, m: Message, a: Attachment): Promise<void> {
        const appId = m.thread ?? '';
        const key = cardKey(acc, chat, appId, keyOf(m));
        if (!appId || appCards.get(key) || this.#looking.has(key)) return;
        this.#looking.add(key);
        try {
            this.#noteEncryption(acc, chat);
            const got = await this.#describeFor(acc, chat, appId, m, a, false);
            await this.#ready(key, acc, chat, appId, a, got.app);
        } catch (err) {
            if (isNoApp(err)) appCards.set(key, { ...NO_APP_CARD });
            else appCards.patch(key, { state: 'away', name: '', error: '' });
        } finally {
            this.#looking.delete(key);
        }
    }

    /** What a card shows: read once, again when the instance gets an update. */
    async describe(acc: string, chat: string, m: Message, a: Attachment, again = false): Promise<void> {
        const appId = m.thread ?? '';
        if (!appId) return;
        const key = cardKey(acc, chat, appId, keyOf(m));
        this.#noteEncryption(acc, chat);
        const had = appCards.get(key);
        if (had && !again && had.state !== 'failed' && had.state !== 'away') return;
        if (!had || had.state === 'away') appCards.patch(key, { state: 'reading', name: '', error: '' });
        try {
            const { app, own } = await this.#describeFor(acc, chat, appId, m, a);
            await this.#ready(key, acc, chat, appId, a, app);
            if (own) void this.#share(acc, chat, m, a);
        } catch (err) {
            if (isNoApp(err)) appCards.set(key, { ...NO_APP_CARD });
            else appCards.patch(key, { state: 'failed', error: errorText(err) });
        }
    }

    async #ready(key: string, acc: string, chat: string, appId: string, a: Attachment, app: WebxdcApp): Promise<void> {
        const info = await this.#lastInfo(acc, chat, appId, Number(app.max_serial) || 0);
        appCards.patch(key, {
            state: 'ready',
            name: app.name || a.name.replace(/\.xdc$/i, ''),
            icon: iconUrl(app),
            source: /^https?:\/\//i.test(app.source_code_url ?? '') ? app.source_code_url : '',
            document: app.document ?? '',
            summary: app.summary ?? '',
            info,
            error: '',
        });
    }

    #describe(acc: string, chat: string, appId: string, src: ArchiveSource, id = ''): Promise<WebxdcApp> {
        return this.#store.api.wire.webxdc.describe({ acc, jid: chat, app_id: appId, ...(id ? { id } : {}), ...src });
    }

    /**
     * Describe message `m`'s app (libtacky answers `no app` unless `m` is
     * the widget its instance serves). Asked first without the bytes: only a
     * message libtacky took for the app, whose file it does not hold (`not
     * downloaded`), gets bytes handed over -- never a clear row's in an
     * encrypted chat, nor a later .xdc's of the thread. They are the
     * application's copy of the app, or with `fetch` a browser tab's
     * attachment. `own`: read from libtacky's own copy.
     */
    async #describeFor(acc: string, chat: string, appId: string, m: Message, a: Attachment, fetch = true): Promise<{ app: WebxdcApp; src: ArchiveSource; own: boolean }> {
        const id = m.id ?? '';
        try {
            return { app: await this.#describe(acc, chat, appId, {}, id), src: {}, own: true };
        } catch (err) {
            if (!refusedAs(err, { code: /^WEBXDC NOT_DOWNLOADED$/, text: /NOT_DOWNLOADED|not downloaded/ })) throw err;
            const src = await this.#source(cardKey(acc, chat, appId, keyOf(m)), acc, chat, m, a, fetch);
            if (!src) throw err;
            return { app: await this.#describe(acc, chat, appId, src, id), src, own: false };
        }
    }

    /**
     * One file of the app. libtacky keeps the directory of a few instances
     * in memory, and bytes handed over whole with it; one gone from there
     * (`not loaded`) is described again and the file asked once more.
     */
    async #file(acc: string, chat: string, appId: string, name: string, src: ArchiveSource, id = ''): Promise<string> {
        const ask = () => this.#store.api.wire.webxdc.file({ acc, jid: chat, app_id: appId, name, ...(id ? { id } : {}), ...('path' in src ? src : {}) });
        try {
            return await ask();
        } catch (err) {
            if (!refusedAs(err, { code: /^WEBXDC NOT_LOADED$/, text: /not loaded|NOT_LOADED/ })) throw err;
            await this.#describe(acc, chat, appId, src, id);
            return ask();
        }
    }

    /** The newest info line among an instance's last updates. */
    async #lastInfo(acc: string, chat: string, appId: string, max: number): Promise<string> {
        if (!max) return '';
        try {
            const list = await this.#store.api.wire.webxdc.updates({ acc, jid: chat, app_id: appId, since: Math.max(0, max - 20) });
            for (const u of [...(list ?? [])].reverse()) if (u.info) return u.info;
        } catch {
            // The card does without.
        }
        return '';
    }

    /**
     * Run an app: describe it, read its files out of libtacky, hand them
     * with our `webxdc.js` to a chrome, and keep the chrome's traffic going.
     * An instance already open is brought to the front instead.
     */
    async open(acc: string, chat: string, m: Message, a: Attachment): Promise<void> {
        const appId = m.thread ?? '';
        if (!appId) return;
        const key = cardKey(acc, chat, appId, keyOf(m));
        this.#noteEncryption(acc, chat);
        let instance: string;
        try {
            instance = await instanceId(acc, chat, appId);
        } catch (err) {
            this.#store.ui.toast(t('Could not open the app: {why}', { why: errorText(err) }), 5000);
            return;
        }
        const running = this.#sessions.get(instance);
        if (running) {
            // Already open: its window brought to the front (a pane is up beside the chat).
            this.#link.focus?.(running.label);
            return;
        }
        if (appCards.get(key)?.opening) return;
        appCards.patch(key, { opening: true, error: '' });
        try {
            const { app, src } = await this.#describeFor(acc, chat, appId, m, a);
            const entries = (app.files ?? []).filter((f) => f && typeof f.name === 'string' && f.name !== 'webxdc.js');
            const total = entries.reduce((n, f) => n + (Number(f.size) || 0), 0);
            if (entries.length > MAX_APP_FILES || total > MAX_APP_BYTES) throw new Error(t('This app is too large to open.'));
            if (!entries.some((f) => f.name === 'index.html')) throw new Error(t('This app has no start page.'));
            const files: AppFile[] = [];
            for (const f of entries) {
                files.push({ name: f.name, mime: mimeOf(f.name), data: await this.#file(acc, chat, appId, f.name, src, m.id ?? '') });
            }
            const direct = this.#link.kind === 'direct';
            const logging = webappLogging();
            const script = webxdcScript({
                ...(logging ? { log: true } : {}),
                selfAddr: app.self_addr ?? '',
                selfName: app.self_name ?? '',
                isAppSender: !!m.is_outgoing,
                ...(direct ? { storage: this.#storage(instance) } : {}),
            });
            files.push({ name: 'webxdc.js', mime: 'text/javascript', data: bytesToBase64(new TextEncoder().encode(script)) });
            const name = app.name || a.name.replace(/\.xdc$/i, '');
            const s: Session = {
                label: '',
                mode: 'window',
                rect: null,
                waiting: [],
                asking: false,
                quietUntil: 0,
                instance,
                acc,
                chat,
                appId,
                msgId: m.id ?? '',
                msgKey: keyOf(m),
                app: { ...app, name },
                icon: iconUrl(app),
                sender: this.#senderOf(acc, chat, m),
                own: !!m.is_outgoing,
                sent: 0,
                listening: false,
                joined: false,
                pumping: Promise.resolve(),
                bucket: new Bucket(),
                log: logging ? new WebAppLogSession(name) : null,
                off: [],
            };
            this.#sessions.set(instance, s);
            try {
                await this.#start(s, { instance, kind: 'xdc', title: name, files, ...(logging ? { log: true } : {}) });
            } catch (err) {
                this.#sessions.delete(instance);
                this.#hidePane(s);
                throw err;
            }
        } catch (err) {
            if (isNoApp(err)) {
                // Not this instance's app (any more): the card says so, nothing opens.
                appCards.set(key, { ...NO_APP_CARD });
                return;
            }
            const why = errorText(err);
            appCards.patch(key, { error: why });
            this.#store.ui.toast(t('Could not open the app: {why}', { why }), 5000);
        } finally {
            appCards.patch(key, { opening: false });
        }
    }

    /** Close every app. */
    closeAll(): void {
        for (const s of [...this.#sessions.values()]) this.#close(s);
    }

    /**
     * Where the chrome goes (docs/webxdc.md "Where it opens"): the side pane
     * on the desktop (a webview of the window laid over it, `apphost_place`)
     * and in a browser tab (the chrome itself in the pane); the shell's own
     * activity on Android. A desktop that cannot lay a webview over the page
     * (`attached unsupported`) opens the app's own window instead.
     */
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

    /** The session's chrome is `label` now: its messages and its end heard, whatever was bound before let go. */
    #bind(s: Session, label: string): void {
        for (const off of s.off.splice(0)) off();
        s.label = label;
        s.listening = false;
        s.joined = false;
        s.off.push(this.#link.onMessage(label, (msg) => this.#fromChrome(s, msg)));
        s.off.push(this.#link.onClosed(label, () => this.#ended(s)));
    }

    #showPane(s: Session, holds: PaneModel['holds']): void {
        s.shown = false;
        setPaneModel({
            instance: s.instance,
            title: s.app.name,
            from: this.#fromLine(s),
            icon: s.icon,
            source: this.#sourceOf(s),
            holds,
            label: holds === 'direct' ? s.label : '',
            detachable: holds === 'place' && !!this.#link.detach,
            rect: (r) => {
                s.rect = r;
                if (r) for (const w of s.waiting.splice(0)) w(r);
                this.#place(s);
            },
            detach: () => void this.#detach(s),
            openSource: () => {
                const src = this.#sourceOf(s);
                if (src) void this.#openLink(src, s);
            },
        });
        this.#store.ui.show('apphost', { instance: s.instance });
    }

    /** The pane away (the app gone, or moved to its own window), and its model with it. */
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

    /** The pane's first rectangle, once it is laid out; null when none comes. */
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

    /** An attached webview over the pane's rectangle, hidden while the page draws something it would cover. */
    #place(s: Session): void {
        if (s.mode !== 'pane' || !s.label || !s.rect || !this.#link.place) return;
        const win = typeof window === 'undefined' ? { width: 0, height: 0 } : { width: window.innerWidth, height: window.innerHeight };
        const visible = paneUp(this.#store.ui.state, s.instance) && paneVisible(this.#store.ui.state, s.instance, s.rect, win, this.#store.ui.shellModal);
        this.#link.place(s.label, s.rect, visible);
    }

    /** "Open in a window": the attached webview goes, a window comes with a new label; the app reloads and gets its updates again. */
    async #detach(s: Session): Promise<void> {
        if (s.mode !== 'pane' || !this.#link.detach) return;
        try {
            const label = await this.#link.detach(s.label);
            s.mode = 'window';
            this.#bind(s, label);
            this.#hidePane(s);
        } catch (err) {
            this.#store.ui.toast(t('Could not open the app: {why}', { why: errorText(err) }), 5000);
        }
    }

    /** "Attach" in the app's window: back over the pane, a new label again. */
    async #reattach(s: Session): Promise<void> {
        if (s.mode !== 'window' || !this.#link.reattach) return;
        s.mode = 'pane';
        s.rect = null;
        this.#showPane(s, 'place');
        const rect = await this.#firstRect(s);
        if (!rect) {
            s.mode = 'window';
            this.#hidePane(s);
            return;
        }
        try {
            this.#bind(s, await this.#link.reattach(s.label, rect));
            this.#place(s);
        } catch (err) {
            s.mode = 'window';
            this.#hidePane(s);
            this.#store.ui.toast(t('Could not open the app: {why}', { why: errorText(err) }), 5000);
        }
    }

    /** End an app: its chrome closed, its pane away. */
    #close(s: Session): void {
        if (s.label) this.#link.close(s.label);
        this.#ended(s);
    }

    #fromLine(s: Session): string {
        return s.own ? t('Sent by you') : t('from {name}', { name: s.sender });
    }

    #sourceOf(s: Session): string {
        return /^https?:\/\//i.test(s.app.source_code_url ?? '') ? s.app.source_code_url : '';
    }

    /**
     * Start over: every app closed, and what apps kept on this device gone --
     * the shell's per-instance storage, and a browser tab's stand-in.
     */
    async forgetAll(): Promise<void> {
        this.closeAll();
        await this.#cache.clear();
        forgetTabStorage();
        await this.#link.forgetAll?.().catch((err: unknown) => console.warn('anotherim: the apps’ storage was not forgotten', errorText(err)));
    }

    /** The apps of a logged-out account (`instances`): closed, and what they kept on this device gone. Those that could not go. */
    async forget(instances: readonly string[]): Promise<string[]> {
        const still: string[] = [];
        for (const instance of instances) {
            const running = this.#sessions.get(instance);
            if (running) this.#close(running);
            try {
                localStorage.removeItem(this.#storageKey(instance));
            } catch {
                // No storage here: nothing kept.
            }
            await this.#link.forget?.(instance).catch(() => still.push(instance));
        }
        return still;
    }

    #senderOf(acc: string, chat: string, m: Message): string {
        if (m.nick) return m.nick;
        const row = this.#store.state.chats.find((c) => c.acc === acc && chatKey(c.jid) === chatKey(chat));
        return row?.name || (m.from_jid ?? '').split('/')[0] || chat;
    }

    #storageKey(instance: string): string {
        return `anotherim.xdc.${instance}`;
    }

    #storage(instance: string): Record<string, string> {
        try {
            const v = JSON.parse(localStorage.getItem(this.#storageKey(instance)) ?? '{}') as unknown;
            if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
            return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => typeof x === 'string')) as Record<string, string>;
        } catch {
            return {};
        }
    }

    #send(s: Session, m: ToChrome): void {
        this.#link.send(s.label, JSON.stringify(m));
    }

    #labels(s: Session): ChromeLabels {
        return {
            close: t('Close'),
            menu: t('Menu'),
            source: t('Source code'),
            from: this.#fromLine(s),
            failed: t('The app could not be loaded.'),
            attach: t('Dock window'),
            minimize: t('Minimize'),
            maximize: t('Maximize'),
            restore: t('Restore'),
        };
    }

    #fromChrome(s: Session, text: string): void {
        const m = readToMain(text);
        if (!m || this.#sessions.get(s.instance) !== s) return;
        const { acc, chat, appId } = s;
        switch (m.t) {
            case 'ready':
                this.#send(s, {
                    t: 'init',
                    name: s.app.name,
                    icon: s.icon,
                    sender: s.sender,
                    source: /^https?:\/\//i.test(s.app.source_code_url ?? '') ? s.app.source_code_url : '',
                    labels: this.#labels(s),
                    ...(this.#link.kind === 'android' ? { frame: `https://${s.instance}.xdc.localhost/index.html` } : {}),
                    theme: themeOf(typeof document === 'undefined' ? undefined : document),
                    attachable: s.mode === 'window' && s.docks === true && !!this.#link.reattach,
                    ...(s.log ? { log: true } : {}),
                });
                return;
            case 'log':
                s.log?.event(m.level, m.event, m.url, m.status, m.message);
                return;
            case 'listen':
                s.listening = true;
                s.sent = m.serial;
                this.#pump(s, true);
                return;
            case 'update': {
                if (!s.bucket.take()) {
                    console.warn('anotherim: an app sends updates too fast; one was dropped', s.app.name);
                    return;
                }
                const args = {
                    acc,
                    jid: chat,
                    app_id: appId,
                    payload: m.payload,
                    ...(m.info ? { info: m.info } : {}),
                    ...(m.document ? { document: m.document } : {}),
                    ...(m.summary ? { summary: m.summary } : {}),
                };
                this.#store.api.wire.webxdc.send_update(args).catch((err: unknown) => this.#store.ui.toast(refusalText(err), 5000));
                return;
            }
            case 'realtime-join':
                s.joined = true;
                return;
            case 'realtime-leave':
                s.joined = false;
                return;
            case 'realtime':
                if (!s.joined) return;
                this.#store.api.wire.webxdc.send_realtime({ acc, jid: chat, app_id: appId, data: m.data }).catch((err: unknown) => console.warn('anotherim: realtime data not sent', errorText(err)));
                return;
            case 'send-to-chat':
                void this.#toChat(s, m.id, m.text, m.name, m.base64);
                return;
            case 'link':
                void this.#openLink(m.url, s);
                return;
            case 'storage':
                try {
                    const json = JSON.stringify(m.data);
                    if (json.length <= MAX_STORAGE) localStorage.setItem(this.#storageKey(s.instance), json);
                } catch {
                    // No room: the app's storage lives for the run.
                }
                return;
            case 'close':
                this.#close(s);
                return;
            case 'attach':
                void this.#reattach(s);
                return;
        }
    }

    /** The updates after the last one handed down, fetched and handed down in order. */
    #pump(s: Session, backlog: boolean): void {
        s.pumping = s.pumping.then(async () => {
            if (this.#sessions.get(s.instance) !== s || !s.listening) return;
            let list: Array<{ serial: number; payload: string; info: string; document: string; summary: string }> = [];
            try {
                list = (await this.#store.api.wire.webxdc.updates({ acc: s.acc, jid: s.chat, app_id: s.appId, since: s.sent })) ?? [];
            } catch (err) {
                console.warn('anotherim: the app updates could not be read', errorText(err));
            }
            list = [...list].filter((u) => u.serial > s.sent).sort((x, y) => x.serial - y.serial);
            const max = list.length ? list[list.length - 1]!.serial : s.sent;
            const out: UpdateIn[] = list.map((u) => ({
                serial: u.serial,
                max_serial: max,
                payload: u.payload ?? '',
                info: u.info ?? '',
                document: u.document ?? '',
                summary: u.summary ?? '',
            }));
            s.sent = max;
            if (out.length || backlog) this.#send(s, { t: 'updates', list: out, backlog });
        });
    }

    /**
     * Ask the reader for an app: one question at a time per instance, and
     * none for a while after a No, so an app that asks in a loop cannot
     * bury the window in dialogs. Null: not asked (the app is told no).
     */
    async #ask(s: Session, question: () => Promise<boolean>): Promise<boolean | null> {
        if (s.asking || this.#now() < s.quietUntil) return null;
        s.asking = true;
        try {
            const yes = await question();
            if (!yes) s.quietUntil = this.#now() + PROMPT_COOLDOWN_MS;
            return yes;
        } finally {
            s.asking = false;
        }
    }

    async #toChat(s: Session, id: number, text: string, name: string, base64: string): Promise<void> {
        const asked = await this.#ask(s, () => this.#store.ui.confirm({
            title: t('Put it in the message box?'),
            text: name
                ? t('{app} wants to put {name} into the message box.', { app: s.app.name, name })
                : t('{app} wants to put text into the message box.', { app: s.app.name }),
            confirm: t('Put'),
        }));
        const ok = asked === true;
        if (ok) {
            // After what is typed there, never over it.
            if (text) drafts(this.#store).addWords(s.acc, s.chat, text);
            if (name && base64) {
                const bin = atob(base64);
                const bytes = new Uint8Array(bin.length);
                for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
                drafts(this.#store).attach(s.acc, s.chat, [new File([bytes], name)]);
            }
        }
        if (this.#sessions.get(s.instance) === s) this.#send(s, { t: 'sent', id, ok, ...(ok ? {} : { error: asked === null ? 'busy' : 'declined' }) });
    }

    /** A link out of an app: the whole address asked about, then the system's opener; an xmpp: one is the app's own deep link. */
    async #openLink(url: string, s?: Session): Promise<void> {
        const yes = s ? await this.#ask(s, () => askToOpen(this.#store, url)) : await askToOpen(this.#store, url);
        if (!yes) return;
        if (/^xmpp:/i.test(url)) {
            // The page's link guard (boot.ts installLinkGuard) takes an xmpp:
            // anchor's click to the chat, as a message's link goes.
            const a = document.createElement('a');
            a.href = url;
            document.body.append(a);
            a.click();
            a.remove();
            return;
        }
        await platformOpener()(url);
    }

    #ended(s: Session): void {
        if (this.#sessions.get(s.instance) !== s) return;
        this.#sessions.delete(s.instance);
        s.log?.end();
        for (const off of s.off.splice(0)) off();
        this.#hidePane(s);
    }

    #matching(args: Record<string, JsonValue>): Session[] {
        const acc = String(args.acc ?? '');
        const jid = chatKey(String(args.jid ?? ''));
        const appId = String(args.app_id ?? '');
        return [...this.#sessions.values()].filter((s) => s.acc === acc && chatKey(s.chat) === jid && s.appId === appId);
    }

    #refresh = new Map<string, ReturnType<typeof setTimeout>>();

    #onUpdate(args: Record<string, JsonValue>): void {
        for (const s of this.#matching(args)) this.#pump(s, false);
        // A card on screen reads its line again, once the burst is over.
        const acc = String(args.acc ?? '');
        const chat = String(args.jid ?? '');
        const appId = String(args.app_id ?? '');
        const key = instanceKey(acc, chat, appId);
        if (!appCards.keysOf(key).some((k) => appCards.get(k)?.state === 'ready')) return;
        clearTimeout(this.#refresh.get(key));
        this.#refresh.set(
            key,
            setTimeout(() => {
                this.#refresh.delete(key);
                void this.#refreshCard(acc, chat, appId);
            }, 300),
        );
    }

    async #refreshCard(acc: string, chat: string, appId: string): Promise<void> {
        try {
            const list = (await this.#store.api.wire.webxdc.updates({ acc, jid: chat, app_id: appId, since: 0 })) ?? [];
            let doc = '';
            let summary = '';
            let info = '';
            for (const u of list) {
                if (u.document) doc = u.document;
                if (u.summary) summary = u.summary;
                if (u.info) info = u.info;
            }
            // Only the card libtacky serves the app on is ready; the others say no app.
            for (const key of appCards.keysOf(instanceKey(acc, chat, appId))) {
                const old = appCards.get(key);
                if (old?.state !== 'ready') continue;
                appCards.patch(key, { document: doc || old.document || '', summary: summary || old.summary || '', info: info || old.info || '' });
            }
        } catch {
            // The card keeps what it had.
        }
    }

    #onRealtime(args: Record<string, JsonValue>): void {
        const data = typeof args.data === 'string' ? args.data : '';
        if (!data) return;
        for (const s of this.#matching(args)) if (s.joined) this.#send(s, { t: 'realtime', data });
    }
}

/** libtacky's `no app`: the message is no app of its instance (another widget is, or none). */
export function isNoApp(err: unknown): boolean {
    return refusedAs(err, { code: /^WEBXDC NO_APP$/, text: /WEBXDC NO_APP|no app/ });
}

/** What a card that is no app shows: nothing of any app, not openable. */
const NO_APP_CARD = { state: 'none', name: '', icon: '', source: '', document: '', summary: '', info: '', opening: false, error: '' } as const;

/** A browser tab's app storage (`anotherim.xdc.<instance>`), all of it. */
export function forgetTabStorage(): void {
    try {
        for (const k of Object.keys(localStorage)) if (k.startsWith('anotherim.xdc.')) localStorage.removeItem(k);
    } catch {
        // No storage here: nothing kept.
    }
}

/** The icon as a data: URL, '' for none or one of a type an <img> should not get. */
export function iconUrl(app: Pick<WebxdcApp, 'icon' | 'icon_mime'>): string {
    const mime = String(app.icon_mime ?? '').toLowerCase();
    if (!app.icon || !/^image\/(png|jpeg|webp|gif)$/.test(mime) || !/^[A-Za-z0-9+/=]+$/.test(app.icon)) return '';
    return `data:${mime};base64,${app.icon}`;
}

export function webxdc(store: Store): WebxdcHost {
    return store.feature('webxdc', (s) => new WebxdcHost(s));
}
