import type { JsonValue } from '../protocol/frames.js';
import type { Store } from './store.js';
import { isGuestAccount } from './guest-link.js';
import { derivedTagFor, keystore as idbKeystore, mutes as idbMutes, names as idbNames, tagFor, type PushRecord } from '../push/keystore.js';
import { PushMirror, type MirrorStore } from './push-mirror.js';
import { fromBase64, toBase64 } from '../push/envelope.js';
import { t, tn } from '../i18n/index.js';
import { wireStr } from '../protocol/coerce.js';
import { androidCallbacks, androidNotificationPermission, androidShell, type AndroidShell } from './android-shell.js';
import { errorText } from './observable.js';
import { logText } from './reason.js';
import { localGet, localSet } from './local.js';

/**
 * Push for the web client: an account's messages reach a browser whose tab is
 * closed, and an installed PWA whose window is.
 *
 * Every piece but the last is tacky's or the server's, and this only joins
 * them:
 *
 * 1. **tacky's `push` module** registers XEP-0357 targets. `set_target`
 *    persists one and re-sends it on every fresh session, so a registration
 *    made once holds across restarts and reconnects.
 * 2. **apushd**, the App Server, answers disco#info as
 *    `pubsub/push` with the feature `https://ns.another.im/push/webpush/0` when it has a
 *    Web Push module, and gives out its VAPID key through the command
 *    `https://ns.another.im/push/webpush/0#key` -- found here with `search services` and
 *    `adhoc execute`, so nothing about the deployment is configured in the
 *    client.
 * 3. **mod_apush**, on the XMPP server, seals each summary to the X25519 key
 *    the registration names (`apushEncryptionPublicKey`), so apushd and the
 *    browser vendor's push service carry an envelope they cannot open.
 * 4. **The browser**: `PushManager.subscribe` with the VAPID key, the
 *    subscription encoded as the XEP-0357 node (apushd is stateless: the node
 *    is the token), and a service worker (`push/sw.ts`) that opens the
 *    envelope with the private key kept in IndexedDB.
 *
 * The desktop shell has no PushManager; there the subscription is the
 * shell's UnifiedPush connector's (`shellEnv`, src-tauri/src/unifiedpush.rs),
 * registered with a distributor on the session bus, and the shell opens the
 * envelope. Everything from the node on is the same. The Android app pushes
 * through Google push (FCM) where Play services are there, unless the
 * reader picked a distributor: then the service is apushd with `https://ns.another.im/push/fcm/0`, the node is
 * Firebase's token and the module the one its disco#info names
 * (`androidEnv`, FCM_NS), and nothing else changes.
 */

export const WEBPUSH_NS = 'https://ns.another.im/push/webpush/0';
export const KEY_NODE = 'https://ns.another.im/push/webpush/0#key';
/**
 * apushd's FCM feature: listed in its disco#info when it has an FCM module,
 * whose name a XEP-0128 form of this FORM_TYPE carries in `push-module`.
 * A server whose apushd lists none cannot push to the Android app through
 * Google, and the account is `no-service`: the delivery check then offers
 * the "connected" service (docs/delivery.md).
 */
export const FCM_NS = 'https://ns.another.im/push/fcm/0';

/** How soon a target's sealed wakes are asked about again (`Push.sealedWakes`). */
const SEALED_ASK_MS = 2000;

/**
 * another.im's public App Server (apushd's public path, docs/push.md
 * "Other servers"): an account whose own server speaks standard XEP-0357
 * (ejabberd's mod_push, Prosody's mod_cloud_notify) but lists no App
 * Server of ours pushes through it, as Conversations' accounts push through
 * p2.siacs.eu. libtacky's `push set_public_target` runs its
 * register command for the XEP-0357 secret and declares the target with
 * pushModule, the secret and the tag alone: no envelope key, no mute
 * lists, so its pushes are contentless ("New message" and the account).
 * Asked only from a registration, that is once the reader turned push on.
 */
export const PUBLIC_SERVICE = 'push.another.im';
/** The domain whose own App Server PUBLIC_SERVICE is: its accounts never take the public path. */
const PUBLIC_HOME = 'another.im';

/** An account of another.im's own, or one with no domain to tell by. */
function publicHome(acc: string): boolean {
    const domain = (acc.split('@')[1] ?? '').split('/')[0]!.toLowerCase();
    return !domain || domain === PUBLIC_HOME || domain.endsWith('.' + PUBLIC_HOME);
}

export type PushStatus =
    /** No PushManager, no service worker, or not a secure context. */
    | 'unsupported'
    /** The reader said no to notifications; only they can undo it. */
    | 'denied'
    /** Supported and allowed, not turned on. */
    | 'off'
    /** The account's server offers no Web Push service. */
    | 'no-service'
    | 'working'
    | 'on'
    | 'error';

/**
 * "Filter notifications on the server" (Settings, Notifications): `1` lets
 * libtacky put the account's mute lists (apushMuted, apushMentionsOnly) on
 * every push registration, so the server drops a muted chat's push; `0`
 * keeps them off (`push set_target` `muteLists`), the user's own server
 * never learns whom they muted, and the device filters (`shell-mutes.ts`,
 * `push-mirror.ts`). Unset, never touched, it is on for an account whose
 * server runs our module (APUSH_NS), which holds such a push back and tells
 * of a mention, and off for every other. The switch writes `0`, and turned
 * on again it unsets it; `1`, on for every server, is an older version's.
 */
export const SERVER_MUTE_LISTS = 'push_server_mute_lists';

/** Where the worker keeps when a push last came (sw.ts): a cache entry any page reads. */
export const PUSH_META_CACHE = 'anotherim-push-meta';
export const LAST_PUSH_URL = '/anotherim/last-push';

/** How often a push may have the backend look at its session (`Push` `#nudge`). */
const NUDGE_MS = 60_000;

/** How long after a failed refresh of a standing registration it is tried again. */
const RETRY_MS = 60_000;
/**
 * A public registration (PUBLIC_SERVICE) is made once and then left to
 * libtacky, which keeps the target with its secret and enables it on every
 * fresh session: a phone reconnects many times an hour, and apushd allows a
 * user 10 register commands an hour. It is made again only for a new node
 * (token, endpoint), another module, a day after the last (a rotated key
 * heals; libtacky tells the page of no refused flush), or after a failure
 * once its backoff (1 min, doubling to 1 h) is over.
 */
const PUBLIC_RENEW_MS = 24 * 3600_000;
const PUBLIC_BACKOFF_MS = 60_000;
const PUBLIC_BACKOFF_MAX_MS = 3600_000;

/** Our module at the account's server, in its own disco#info: it takes the mute lists. */
export const APUSH_NS = 'https://ns.another.im/push/apush/0';
/** How long a registration waits for that disco#info. */
const APUSH_ASK_MS = 10_000;

/** What the person said of the server filter; null while never touched or turned on again, or not read yet. */
export function serverMuteListsChosen(store: Store): boolean | null {
    const v = store.settings.get(SERVER_MUTE_LISTS);
    return v === '' ? null : v === '1';
}

/**
 * The switch as it stands: the person's word, else on where any registered
 * account's server filters, with those servers named when others' do not.
 * `none`: no registered account's does, so there is nothing to turn on.
 */
export function serverMuteListsShown(store: Store, push: Pick<PushState, 'enabled' | 'filters' | 'filterAsked'>): { on: boolean; servers: string[]; none?: true } {
    const chosen = serverMuteListsChosen(store);
    if (chosen !== null) return { on: chosen, servers: [] };
    const all = push.enabled ? Object.entries(push.filters ?? {}) : [];
    if (!all.length && push.filterAsked) return { on: true, servers: [] };
    const on = all.filter(([, yes]) => yes);
    if (all.length && !on.length) return { on: false, servers: [], none: true };
    return { on: on.length > 0, servers: on.length < all.length ? [...new Set(on.map(([acc]) => acc.slice(acc.indexOf('@') + 1)))] : [] };
}

export interface AccountPush {
    status: PushStatus;
    detail: string;
    /** The push service registered with (`push.<domain>`), '' before one is found. */
    service: string;
    /** Registered with PUBLIC_SERVICE because the account's own server has none of ours. */
    public?: boolean;
    /**
     * The account's server wakes this device for its encrypted rooms on
     * mentions only (`Push.sealedWakes`); absent until libtacky was asked.
     */
    sealed?: boolean;
}

export interface PushState {
    enabled: boolean;
    /**
     * The reader turned push off on this device (Settings' Push switch, or
     * a browser's vendor switch): kept, and nothing registers again until
     * it is turned on (`enable`). Absent or false while never turned off.
     */
    off?: boolean;
    permission: NotificationPermission | 'unsupported';
    accounts: Record<string, AccountPush>;
    /** The accounts registered here and whether their registration carries the mute lists. */
    filters?: Record<string, boolean>;
    /** The filter was turned on by hand, and no server has said yet whether it filters. */
    filterAsked?: boolean;
    /**
     * Whose push service carries the pushes, where it is a third party's:
     * the browser vendor's (`pushVendor`), '' where unknown or none.
     */
    vendor?: string;
    /**
     * The UnifiedPush distributor's name as the system labels it (ntfy,
     * Sunup), '' where unknown: what a failed registration's words name
     * (push-errors.ts).
     */
    distributor?: string;
    /** The shell's way of push: `fcm` or `unifiedpush` (Android, desktop), '' in a browser (`pushRoute`). */
    route?: string;
    /** When a push last came to this device (ms since the epoch), 0 never; absent where unknown (`lastPushWords`). */
    lastPush?: number;
}

/**
 * Which way pushes come, in a word for Settings (M9): Google's push, the
 * UnifiedPush app by name, or the browser vendor's service; '' unknown.
 */
export function pushRoute(s: Pick<PushState, 'route' | 'distributor' | 'vendor'>): string {
    if (s.route === 'fcm') return t('Google push');
    if (s.route === 'unifiedpush') return s.distributor || 'UnifiedPush';
    return s.vendor ?? '';
}

/** When the last push came, in words (H9: a route that died shows as a push long ago). */
export function lastPushWords(ms: number, now = Date.now()): string {
    if (!ms || ms <= 0) return t('No push received yet');
    const age = Math.max(0, now - ms);
    if (age < 60_000) return t('Last push: just now');
    const min = Math.floor(age / 60_000);
    if (min < 60) return tn('Last push: {n} minute ago', 'Last push: {n} minutes ago', min);
    const hours = Math.floor(min / 60);
    if (hours < 24) return tn('Last push: {n} hour ago', 'Last push: {n} hours ago', hours);
    return tn('Last push: {n} day ago', 'Last push: {n} days ago', Math.floor(hours / 24));
}

/** A bool of tacky's JSON wire: `true`, or 1 / "1". */
function flag(v: unknown): boolean {
    return v === true || v === 1 || v === '1';
}

/** The browser, as far as this needs it; tests replace it. */
export interface PushEnv {
    supported(): boolean;
    /** Told once if `supported()` turns true later: the shell could not say at first and was asked again (`shellEnv`). */
    onSupported?(cb: () => void): void;
    permission(): NotificationPermission;
    requestPermission(): Promise<NotificationPermission>;
    registration(): Promise<ServiceWorkerRegistration | null>;
    /** X25519 in WebCrypto; without it pushes still arrive, unsealed and generic. */
    x25519(): Promise<boolean>;
    keystore: Pick<typeof idbKeystore, 'get' | 'put' | 'remove' | 'all'>;
    /**
     * `null` when the reader never decided: then push is on once permission
     * is granted, unless `optIn`.
     */
    enabled: { get(): boolean | null; set(on: boolean): void };
    /**
     * Push goes through a third party's service (a browser's: Google's,
     * Mozilla's, Apple's), so it is never on until the reader turns it on:
     * the permission alone subscribes nothing. A subscription made by an
     * older version, whose default was on, is kept and reads as on.
     */
    optIn?: boolean;
    /** Whose service that is, as far as the browser tells before a subscription names it (`pushVendor`). */
    vendor?(): string;
    /** In the desktop shell: UnifiedPush instead of the browser's PushManager. */
    shell?: ShellPush;
    /** The worker's word that the subscription changed (`anotherim:push-changed`). */
    onSubscriptionChange?(cb: () => void): void;
    /** The worker's word that a push came (`anotherim:push`): the backend looks at its session (`Push` `#nudge`). */
    onPush?(cb: () => void): void;
    /**
     * A registration of the worker's own for a VAPID key the main one's
     * subscription is not made with, where another account's server still
     * pushes to that one (`subscriptionFor`): one subscription per key, never
     * one server's taken from another's. Browsers only.
     */
    registrationFor?(key: string): Promise<ServiceWorkerRegistration | null>;
    /** Every registration of the worker's (the main one and `registrationFor`'s). */
    registrations?(): Promise<readonly ServiceWorkerRegistration[]>;
    /** The shell's way of push (`PushState.route`). */
    route?(): string;
    /** When a push last came to this device, 0 never (`PushState.lastPush`). */
    lastPush?(): Promise<number>;
    /** The push switch turned elsewhere (another tab): followed (PL4). */
    onEnabledChange?(cb: (on: boolean) => void): void;
    /** Where the names and the mute list are mirrored for the worker. */
    mirror?: MirrorStore;
}

/** The desktop shell's UnifiedPush connector, as the page drives it. */
export interface ShellPush {
    /**
     * Register for this VAPID key; resolves with the endpoint once the
     * distributor sends it, or, over FCM, with Firebase's `token`.
     */
    subscribe(vapid: string): Promise<{ endpoint: string; p256dh: string; auth: string; envelope_key: string; token?: string }>;
    /** `fcm` where the Android shell pushes through FCM (no VAPID key, the token as the node); else UnifiedPush. */
    via?(): string;
    /** The distributor's name as the system labels it, '' where unknown. */
    distributor?(): string;
    /**
     * A registration made the other way never delivered: Android moved from
     * a chat app's distributor, whose endpoint only answered 404 (pushStatus
     * `fallback: moved`). Such a one is no push to keep "on" for.
     */
    dead?(): boolean;
    /**
     * The shell withdraws a chat's notice on a read push (mod_apush's
     * summary of `kind: "read"`, docs/push.md "Read elsewhere"), so its
     * registrations ask for them (`apushRead`). Android only: a desktop or
     * browser would show such a push as a message.
     */
    reads?: boolean;
    /**
     * It connects for a sealed wake (docs/push.md, "Encrypted rooms on
     * mentions only"): the Android shell alone. Every target is declared with
     * `sealedMentions`; libtacky knows where the server takes it.
     */
    sealedMentions?: boolean;
    /**
     * The subscription the shell keeps now, without registering anything:
     * what a session of the call tier compares with the node registered
     * (Push `#registerLocked`). Fields '' or absent where there is none.
     */
    current?(): Promise<{ endpoint?: string; p256dh?: string; auth?: string; envelope_key?: string; token?: string }>;
    /** Which account a tag is; an empty `acc` forgets the tag. */
    map(tag: string, acc: string): Promise<void>;
    unsubscribe(): Promise<void>;
    /**
     * An account's registration as it was declared (`set_target`'s service,
     * node, options and mute-list flag, the tag, the way): the Android
     * shell keeps it, so a new FCM token or UnifiedPush endpoint is
     * declared from there while no page is up (PushTargets.kt).
     */
    registered?(r: RegisteredTarget): void;
    /** The account's registration was withdrawn and none made yet: the shell declares it for no new token or endpoint. */
    withdrawn?(acc: string): void;
}

/** What `ShellPush.registered` hands over. */
export interface RegisteredTarget {
    acc: string;
    service: string;
    node: string;
    options: Record<string, JsonValue>;
    muteLists: boolean;
    tag: string;
    /** `fcm` or `unifiedpush`, or `public` for a target at PUBLIC_SERVICE (`set_public_target`). */
    via: string;
    /** Under `public`, the way its node came: `fcm` or `unifiedpush`. */
    way?: string;
}

type Listener = (s: PushState) => void;

export class Push {
    #store: Store;
    #env: PushEnv;
    #state: PushState;
    #listeners = new Set<Listener>();
    #inflight = new Map<string, Promise<void>>();
    /** A public registration that failed: when it may be tried again, and the next delay (`PUBLIC_BACKOFF_MS`). */
    #publicBackoff = new Map<string, { until: number; delay: number; why: string }>();
    /** When each account's sealed wakes were last asked about. */
    #sealedAsked = new Map<string, number>();
    /** Bumped by `forget`, so a registration still running for that account stops short. */
    #epoch = new Map<string, number>();

    /**
     * `passive`: a desktop window beside the main one (state/windows.ts),
     * which shows the push's state and changes it when asked, but leaves the
     * registrations on connect and the shell's mirror to the main window, so
     * they are made once.
     */
    constructor(store: Store, env: PushEnv = browserEnv(), passive = false) {
        this.#store = store;
        this.#env = env;
        // The default is on where the shell's own carrier pushes (a
        // UnifiedPush distributor, Google's push once picked): notices
        // allowed, push follows, unless the reader turned it off (push.md;
        // the permission itself is only ever asked from a click). A
        // browser's push is its vendor's service, so there it waits for the
        // switch (`optIn`).
        const decided = env.enabled.get();
        this.#state = {
            enabled: env.supported() && (decided ?? (!env.optIn && env.permission() === 'granted')),
            off: decided === false,
            permission: env.supported() ? env.permission() : 'unsupported',
            accounts: {},
            vendor: env.vendor?.() ?? '',
            distributor: env.shell?.distributor?.() ?? '',
            route: env.route?.() ?? '',
        };
        // libtacky's word on a registration (push <Refused>, <Accepted>; H9).
        for (const name of ['Refused', '<Refused>']) store.backend.on('push', name, (args) => this.#refused(args));
        for (const name of ['Accepted', '<Accepted>']) store.backend.on('push', name, (args) => this.#accepted(args));
        void env.lastPush?.().then((lastPush) => this.#patch({ lastPush })).catch(() => undefined);
        env.onSupported?.(() => this.#nowSupported(passive));
        env.onEnabledChange?.((on) => this.#patch({ enabled: on && env.supported(), off: !on }));
        if (passive) return;
        env.onPush?.(() => {
            this.#patch({ lastPush: Date.now() });
            this.#nudge();
        });
        store.onConnected((acc) => {
            if (this.#state.enabled) this.#readMuteLists();
            this.#onUp(acc);
        });
        store.subscribe(() => this.#payOwed());
        if (decided === null && env.optIn && env.supported()) void this.#keepStanding();
        env.onSubscriptionChange?.(() => void this.reregister());
        if (this.#state.enabled) this.#readKept();
        if (env.mirror) this.#mirror = new PushMirror(store, env.mirror);
    }

    /**
     * Read early, where push is on: the first registration waits for a
     * connect, by which time the answer is in. Refused while the store is
     * not open yet (every cold start of an app): read again as an account
     * connects.
     */
    #readKept(): void {
        void this.#env.keystore.all().then(
            (recs) => {
                // One without them may only not have been asked yet: its connect says.
                const filters = Object.fromEntries(recs.filter((r) => r.node && r.muteLists).map((r) => [r.acc, true]));
                this.#patch({ filters: { ...filters, ...this.#state.filters } });
            },
            () => undefined,
        );
        this.#readMuteLists();
    }

    /** An account's session is up: it registers, where push is on. */
    #onUp(acc: string): void {
        if (!this.#store.state.storageStatus) {
            this.#owed.set(acc, 'status');
            return;
        }
        if (this.#state.enabled && this.#env.permission() === 'granted' && this.#env.supported()) void this.register(acc);
    }

    /** A way of push there after all (`PushEnv.onSupported`): what the start would have read, and the accounts already up. */
    #nowSupported(passive: boolean): void {
        const decided = this.#env.enabled.get();
        this.#patch({
            enabled: decided ?? (!this.#env.optIn && this.#env.permission() === 'granted'),
            permission: this.#env.permission(),
            route: this.#env.route?.() ?? '',
        });
        if (passive || !this.#state.enabled) return;
        this.#readKept();
        for (const [acc, state] of Object.entries(this.#store.state.connState)) if (state === 'connected') this.#onUp(acc);
    }

    /**
     * Accounts whose session came up while the messages were still closed,
     * and what they wait for: the store's word whether they are (`status`),
     * or their opening (`open`). It keeps the session, so no other connect
     * comes to register them (issue #344).
     */
    #owed = new Map<string, 'status' | 'open'>();

    #payOwed(): void {
        const { storageStatus: status, storageBlocked } = this.#store.state;
        if (!this.#owed.size || !status) return;
        const closed = status === 'call' || storageBlocked;
        for (const [acc, until] of [...this.#owed]) {
            if ((closed && until === 'open') || this.#inflight.has(acc)) continue;
            this.#owed.delete(acc);
            if (this.#store.state.connState[acc] === 'connected') this.#onUp(acc);
        }
    }

    #mirror: PushMirror | null = null;

    /**
     * libtacky could not register (push <Refused>): apushd refused the
     * public register, or the account's server refused or never answered an
     * enable. A definitive refusal is the account's error, in the server's
     * words; a transient one keeps the row's state, saying libtacky tries
     * again by itself.
     */
    #refused(args: Record<string, unknown>): void {
        const acc = wireStr(args.acc);
        if (!acc) return;
        const service = wireStr(args.serviceJid) || undefined;
        const pub = flag(args.public);
        if (flag(args.definitive)) {
            this.#account(acc, 'error', wireStr(args.reason) || t('The push service refused the registration'), service, pub);
            return;
        }
        const was = this.#state.accounts[acc]?.status;
        this.#account(acc, was === 'error' ? 'error' : 'on', t('Registration failed, retrying'), service, pub);
    }

    /** The registration was taken after a refusal (push <Accepted>): on again. */
    #accepted(args: Record<string, unknown>): void {
        const acc = wireStr(args.acc);
        if (!acc) return;
        this.#account(acc, 'on', '', wireStr(args.serviceJid) || undefined, flag(args.public));
    }

    /** When the backend was last told to look at its session (`#nudge`). */
    #nudgedAt = 0;

    /**
     * A push came (the worker's word): the server pushes for a session it
     * holds or thinks gone, so the backend looks at its stream -- `conn
     * network_changed`: a stream that died unseen is replaced, a live one
     * answers a ping -- at most once a minute.
     */
    #nudge(): void {
        const now = Date.now();
        if (this.#nudgedAt && now >= this.#nudgedAt && now - this.#nudgedAt < NUDGE_MS) return;
        this.#nudgedAt = now;
        this.#store.backend.notify('conn', 'network_changed', {});
    }

    /** The server filter's switch read, unless it is; the registrations then follow it. */
    #readMuteLists(): void {
        if (this.#store.settings.has(SERVER_MUTE_LISTS)) return;
        void this.#store.settings
            .read(SERVER_MUTE_LISTS)
            .then(() => this.#muteListsDrift())
            .catch(() => '');
    }

    /**
     * The server filter's switch read at last: a registration declared
     * before with the other answer (made while it was unread, or kept from
     * an older version) goes again, so the server's lists follow the switch.
     */
    async #muteListsDrift(): Promise<void> {
        if (!this.#state.enabled || this.#env.permission() !== 'granted') return;
        // Twice at most: the first may join a registration already in
        // flight, made with the switch unread.
        for (let round = 0; round < 2; round++) {
            const recs = await this.#env.keystore.all().catch(() => [] as PushRecord[]);
            const off = await Promise.all(
                recs.map(async (r) => {
                    if (!r.node || r.public) return false;
                    // Never touched, and not connected: its connect registers it.
                    if (serverMuteListsChosen(this.#store) === null && this.#store.state.connState[r.acc] !== 'connected') return false;
                    return (r.muteLists ?? false) !== (await this.#muteLists(r.acc, r.muteLists));
                }),
            );
            const again = recs.filter((_, i) => off[i]);
            if (!again.length) return;
            await Promise.all(again.map((r) => this.register(r.acc)));
        }
    }

    /**
     * Whether `acc`'s registration carries the mute lists: the person's word
     * on the switch, else whether its server runs our module. `before`, what
     * the registration said last, where the switch is not read yet (a cold
     * start's register may come first; `#muteListsDrift` follows) or the server
     * gives no answer: never a silent "off" that strips the lists from it.
     */
    async #muteLists(acc: string, before?: boolean): Promise<boolean> {
        if (!this.#store.settings.has(SERVER_MUTE_LISTS)) return before ?? false;
        const said = serverMuteListsChosen(this.#store) ?? (await this.#ownModule(acc));
        if (said !== null) this.#answered.add(acc);
        return said ?? before ?? false;
    }

    /** Whether the account's own disco#info names our module; null without an answer. */
    async #ownModule(acc: string): Promise<boolean | null> {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), APUSH_ASK_MS)));
        const asked = this.#store.backend.request('disco', 'info', { acc, jid: acc }).catch(() => null);
        const info = (await Promise.race([asked, late])) as { features?: unknown } | null;
        clearTimeout(timer);
        return Array.isArray(info?.features) ? info.features.includes(APUSH_NS) : null;
    }

    /** The accounts whose server said whether it runs our module, since the filter was last turned. */
    #answered = new Set<string>();

    /** `acc` is registered with the mute lists or without; undefined: registered no more. */
    #filtering(acc: string, on: boolean | undefined): void {
        if (this.#state.filters?.[acc] === on || (on === false && this.#state.filterAsked && !this.#answered.has(acc))) return;
        const { [acc]: _was, ...rest } = this.#state.filters ?? {};
        this.#patch({ filters: on === undefined ? rest : { ...rest, [acc]: on } });
    }

    /**
     * A browser subscribed before push waited for its switch: an account
     * registered then still is, so the switch reads on, as it was.
     */
    async #keepStanding(): Promise<void> {
        const recs = await this.#env.keystore.all().catch(() => [] as PushRecord[]);
        if (!recs.some((r) => r.node) || this.#env.enabled.get() !== null) return;
        this.#env.enabled.set(true);
        this.#patch({ enabled: true });
    }

    /** The mirror, for tests. */
    get mirror(): PushMirror | null {
        return this.#mirror;
    }

    /**
     * After `pushsubscriptionchange`: every account registered here goes
     * again, which withdraws the old target and declares the new one.
     */
    async reregister(): Promise<void> {
        if (!this.#state.enabled || this.#env.permission() !== 'granted') return;
        const recs = await this.#env.keystore.all().catch(() => [] as PushRecord[]);
        await Promise.all(recs.filter((r) => r.node).map((r) => this.register(r.acc)));
    }

    /**
     * The server filter turned on or off: kept, then every account that is
     * registered goes again, so each registration carries the lists or
     * stops carrying them at once. On is where our module runs, as never
     * touched: another server has no use for the lists and learns nothing.
     */
    async setServerMuteLists(on: boolean): Promise<void> {
        // Who filters is asked anew: an earlier no says nothing until its server has answered.
        this.#answered.clear();
        this.#patch({ filterAsked: on, ...(on ? { filters: Object.fromEntries(Object.entries(this.#state.filters ?? {}).filter(([, yes]) => yes)) } : {}) });
        await this.#store.settings.set(SERVER_MUTE_LISTS, on ? '' : '0');
        await this.reregister();
    }

    get state(): PushState {
        return this.#state;
    }

    subscribe(fn: Listener): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /**
     * Turn push on, from a click: the permission prompt must run inside a
     * user gesture or the browser refuses it without asking.
     */
    async enable(accounts: string[]): Promise<void> {
        if (!this.#env.supported()) return;
        const permission = await this.#env.requestPermission();
        this.#patch({ permission });
        if (permission !== 'granted') return;
        this.#env.enabled.set(true);
        this.#patch({ enabled: true, off: false });
        if (!this.#store.settings.has(SERVER_MUTE_LISTS)) void this.#store.settings.read(SERVER_MUTE_LISTS).catch(() => '');
        await Promise.all(accounts.map((acc) => this.register(acc)));
    }

    /**
     * Notices allowed, from a click, and nothing subscribed: a browser's
     * live notices need only the permission, and its push waits for its
     * own switch (`optIn`).
     */
    async allowNotifications(): Promise<NotificationPermission | 'unsupported'> {
        if (!this.#env.supported()) return 'unsupported';
        const permission = await this.#env.requestPermission();
        this.#patch({ permission });
        return permission;
    }

    /**
     * Push off from its switch: kept as the reader's choice (`off`), every
     * registration and the subscription behind them withdrawn. One still
     * running is waited for first, so it cannot declare a target after.
     */
    async disable(): Promise<void> {
        this.#env.enabled.set(false);
        this.#patch({ enabled: false, off: true });
        await Promise.allSettled([...this.#inflight.values()]);
        await this.withdraw();
    }

    /**
     * Push back on from the Android or desktop switch: the reader's off
     * forgotten, then turned on as `enable` does where there is a way to
     * push now; with none (no push app yet) it waits on, and the next one
     * there registers as it would have.
     */
    async turnOn(accounts: string[]): Promise<void> {
        this.#env.enabled.set(true);
        this.#patch({ enabled: this.#env.supported(), off: false });
        if (this.#env.supported()) await this.enable(accounts);
    }

    /**
     * Every registration and the subscription withdrawn, the switch left
     * as it is: the carrier itself goes (Google's push turned off on
     * Android), and a distributor installed later pushes without asking.
     */
    async withdraw(): Promise<void> {
        for (const rec of await this.#env.keystore.all().catch(() => [] as PushRecord[])) {
            if (rec.node && rec.service) {
                this.#store.backend.notify('push', 'remove_target', { acc: rec.acc, serviceJid: rec.service, node: rec.node });
            }
            await this.#env.keystore.put({ ...rec, node: '', service: '' });
            this.#account(rec.acc, 'off', '');
        }
        await this.#unsubscribe();
    }

    /** The subscription behind the registrations. */
    async #unsubscribe(): Promise<void> {
        if (this.#env.shell) {
            await this.#env.shell.unsubscribe();
            return;
        }
        // Every key's subscription, the main registration's and those of
        // `registrationFor`.
        const main = await this.#env.registration();
        const regs = (await this.#env.registrations?.().catch(() => undefined)) ?? (main ? [main] : []);
        for (const reg of regs) {
            const sub = await reg.pushManager.getSubscription().catch(() => null);
            await sub?.unsubscribe().catch(() => false);
        }
    }

    /**
     * Withdraw an account's registration and drop what this device keeps
     * for it: the record with its tag and key, the shell's tag, the status.
     * Run before the account is removed (`AccountsState.remove`), while its
     * session can still send the disable; the mirror's rows go when the
     * account leaves the store's list (`PushMirror`).
     */
    async forget(acc: string): Promise<void> {
        this.#epoch.set(acc, (this.#epoch.get(acc) ?? 0) + 1);
        const rec = await this.#env.keystore.get(acc).catch(() => undefined);
        if (rec?.node && rec.service) {
            this.#store.backend.notify('push', 'remove_target', { acc, serviceJid: rec.service, node: rec.node });
        }
        if (rec) await this.#drop(rec);
        if (acc in this.#state.accounts) {
            const accounts = { ...this.#state.accounts };
            delete accounts[acc];
            this.#patch({ accounts });
        }
    }

    /**
     * The store is about to be started over: every account's registration
     * withdrawn, by the session that may still be there (a phone's call
     * tier), then forgotten, and the subscription with them, so that a server
     * nobody could tell pushes to nobody (`leavePushes`).
     */
    async leaveAll(): Promise<void> {
        const recs = await this.#env.keystore.all().catch(() => [] as PushRecord[]);
        for (const acc of new Set([...recs.map((r) => r.acc), ...this.#inflight.keys()])) await this.forget(acc);
        await this.#unsubscribe();
    }

    async #drop(rec: PushRecord): Promise<void> {
        await this.#env.keystore.remove(rec.acc).catch(() => undefined);
        this.#filtering(rec.acc, undefined);
        await this.#env.shell?.map(rec.tag, '').catch(() => undefined);
        if (rec.retiredTag) await this.#env.shell?.map(rec.retiredTag, '').catch(() => undefined);
    }

    /** Register one account; joins a registration already in flight for it. */
    register(acc: string): Promise<void> {
        // A guest's anonymous session is never registered for push: nothing reaches a guest whose tab is shut.
        // Nor anything in the apps while the reader has push off (Settings' Push switch): no path turns it on again by itself.
        if (isGuestAccount(acc) || (this.#state.off && this.#env.shell)) return Promise.resolve();
        const running = this.#inflight.get(acc);
        if (running) return running;
        const locked = this.#store.state?.storageStatus === 'call';
        const p = (locked ? this.#registerLocked(acc) : this.#register(acc)).finally(() => {
            this.#inflight.delete(acc);
            this.#payOwed();
        });
        this.#inflight.set(acc, p);
        return p;
    }

    /** Whether a registration kept for `node` can be counted on while the way is `fcm` or not: not one made the other way that never delivered (ShellPush `dead`). */
    #delivers(node: string, fcm: boolean): boolean {
        return fcmNode(node) === fcm || !this.#env.shell?.dead?.();
    }

    async #register(acc: string): Promise<void> {
        const epoch = this.#epoch.get(acc) ?? 0;
        const forgotten = () => (this.#epoch.get(acc) ?? 0) !== epoch;
        // A removed account gets no status back from a run that outlived it.
        const say = (status: PushStatus, detail: string, service?: string, pub?: boolean) => {
            if (!forgotten()) this.#account(acc, status, detail, service, pub);
        };
        say('working', t('Looking for a push service…'));
        // The registration this device made before, if it stands: the
        // server still pushes to it while a fresh one is being made.
        let prior: { service: string; public: boolean } | null = null;
        // This run went to the public App Server: a failure backs off (PUBLIC_BACKOFF_MS).
        let publicRun = false;
        try {
            // Over FCM the token is the node and needs no VAPID key, only
            // apushd's FCM module, which its disco names.
            const fcm = this.#env.shell?.via?.() === 'fcm';
            let service = await this.#findService(acc, fcm ? FCM_NS : WEBPUSH_NS);
            // A registration made with the account's own App Server stands
            // through a sweep that missed it (a disco timeout, the service
            // restarting): never moved to the public path on one miss, which
            // would hand the token, tag and domain to a third party and drop
            // the own target. Looked for again a minute on; push turned off
            // and on forgets the record's service.
            if (!service) {
                const own = await this.#env.keystore.get(acc).catch(() => undefined);
                if (own?.node && own.service && !own.public && own.service !== PUBLIC_SERVICE && this.#delivers(own.node, fcm)) {
                    console.warn(`anotherim: push: ${own.service} not found for ${acc}; the registration made there stands`);
                    say('on', '', own.service, false);
                    this.#retryLater(acc, epoch);
                    return;
                }
            }
            // push.another.im listed by another server as its own: `set_target`
            // there needs a mod_apush, which keeps the envelope key and the
            // apush fields from the App Server. Without one it is the public path.
            const listed = service === PUBLIC_SERVICE && !publicHome(acc);
            if (listed) {
                const runs = await this.#ownModule(acc);
                const own = runs ? undefined : await this.#env.keystore.get(acc).catch(() => undefined);
                const declared = own?.node && own.service === PUBLIC_SERVICE && !own.public ? own : undefined;
                if (runs === null && declared && this.#delivers(declared.node, fcm)) {
                    // No answer: what was declared stands, and it is asked again.
                    say('on', '', service, false);
                    this.#retryLater(acc, epoch);
                    return;
                }
                if (declared && !forgotten()) {
                    // Declared by an older version that did not ask. Withdrawn
                    // first: a refused register would leave its fields going out.
                    this.#store.backend.notify('push', 'remove_target', { acc, serviceJid: service, node: declared.node });
                    await this.#env.keystore.put({ ...declared, node: '', service: '' });
                    this.#env.shell?.withdrawn?.(acc);
                }
                if (!runs) service = '';
            }
            // None of ours on the account's server: another.im's public one,
            // where the server speaks XEP-0357 and lists no App Server of ours.
            const pub = !service && (await this.#publicOffered(acc, listed));
            if (pub) service = PUBLIC_SERVICE;
            publicRun = pub;
            // The public registration this device made, while it holds: its
            // module and key are kept, so push.another.im is not asked again.
            const had = pub ? await this.#env.keystore.get(acc).catch(() => undefined) : undefined;
            const kept =
                had?.public && had.service === service && had.module && had.node && !had.stale && (fcm || had.vapid) && fcmNode(had.node) === fcm &&
                Date.now() - (had.registeredAt ?? 0) < PUBLIC_RENEW_MS
                    ? had
                    : undefined;
            const backoff = pub ? this.#publicBackoff.get(acc) : undefined;
            if (pub && !kept && backoff && Date.now() < backoff.until) {
                // Failed a moment ago: not asked again before its time.
                if (had?.public && had.node && had.service === service) say('on', '', service, true);
                else say('error', backoff.why, service, true);
                return;
            }
            const fcmModule = kept ? (kept.module ?? '') : fcm && service ? await this.#fcmModule(acc, service) : '';
            if (!service || (fcm && !fcmModule)) {
                say(
                    'no-service',
                    fcm ? t('This server offers no push service for this phone.') : t('This server offers no web push service.'),
                    '',
                );
                return;
            }
            say('working', t('Registering with {service}…', { service }), service, pub);
            const { key, module } = fcm
                ? { key: '', module: fcmModule }
                : kept
                  ? { key: kept.vapid ?? '', module: kept.module ?? '' }
                  : await this.#vapidKey(acc, service);
            let rec = await this.#record(acc);
            if (rec.node && rec.service && !rec.stale && this.#delivers(rec.node, fcm)) prior = { service: rec.service, public: !!rec.public };
            let endpoint: string;
            let p256dh: string;
            let auth: string;
            let token = '';
            if (this.#env.shell) {
                // A shell: its UnifiedPush connector (or, on Android, FCM)
                // holds the subscription and the envelope key
                // (src-tauri/src/unifiedpush.rs, push_android.rs).
                const sub = await this.#env.shell.subscribe(key);
                ({ endpoint, p256dh, auth } = sub);
                token = sub.token ?? '';
                rec = { ...rec, publicKey: sub.envelope_key };
                await this.#env.shell.map(rec.tag, acc);
            } else {
                const others = await this.#env.keystore.all().catch(() => [] as PushRecord[]);
                const json = (await subscriptionFor(this.#env, key, acc, others)).toJSON();
                endpoint = json.endpoint ?? '';
                p256dh = json.keys?.p256dh ?? '';
                auth = json.keys?.auth ?? '';
                const vendor = pushVendor(endpoint);
                if (vendor && vendor !== this.#state.vendor) this.#patch({ vendor });
            }
            if (fcm ? !token : !(endpoint && p256dh && auth)) throw new Error('the push subscription is incomplete');
            // The account was removed meanwhile: nothing to declare, nothing to keep.
            if (forgotten()) {
                await this.#drop(rec);
                return;
            }

            // FCM's token as it is (apushd's push/fcm), a subscription as Web Push's node.
            const node = fcm ? token : encodeNode(endpoint, p256dh, auth, rec.tag);
            // `apushCalls: also`: messages and calls, as mod_apush gives a
            // Web Push, UnifiedPush or FCM registration; without it, messages only.
            // At the public App Server the same fields and the mute lists go to
            // the account's server only when it runs a mod_apush of its own
            // (`push support` apush; libtacky's set_public_target keeps them on
            // the device otherwise), which seals the summaries to the key.
            const options: Record<string, JsonValue> = { pushModule: module };
            options.apushCalls = 'also';
            if (rec.publicKey) options.apushEncryptionPublicKey = rec.publicKey;
            if (this.#env.shell?.reads) options.apushRead = '1';
            const muteLists = await this.#muteLists(acc, kept?.muteLists ?? rec.muteLists);
            // Declared before for this very node and module: libtacky keeps it
            // with its secret and enables it on each fresh session.
            // The reader's choice of the mute lists turned since goes out again,
            // for libtacky to hear it.
            const wakes = this.#wakes();
            const standing = !!kept && kept.node === node && kept.module === module && !!kept.muteLists === muteLists && !!kept.sealed === 'sealedMentions' in wakes;
            if (pub && !standing) {
                // The secret is the App Server's, handed out for this node and
                // tag; libtacky sends pushModule, the secret and the tag, and the
                // apush fields only to an account server with a mod_apush.
                const { pushModule: _module, ...apush } = options;
                await this.#store.backend.request('push', 'set_public_target', { acc, serviceJid: service, node, module, tag: rec.tag, options: apush, muteLists, ...wakes });
                this.#publicBackoff.delete(acc);
            } else if (!pub) {
                await this.#store.backend.request('push', 'set_target', { acc, serviceJid: service, node, options, muteLists, ...wakes });
            }
            if (forgotten()) {
                this.#store.backend.notify('push', 'remove_target', { acc, serviceJid: service, node });
                await this.#drop(rec);
                return;
            }
            if (rec.node && (rec.node !== node || rec.service !== service)) {
                // The browser rotated the subscription, or the service moved:
                // the old registration would push into nothing. Withdrawn
                // only once the new one is declared, as the call tier and
                // the Android shell do (PushTargets.apply): withdrawn first,
                // a set_target that failed left the account with no
                // registration at all while its row said "on".
                this.#store.backend.notify('push', 'remove_target', { acc, serviceJid: rec.service, node: rec.node });
            }
            const registeredAt = pub ? (standing ? kept?.registeredAt : Date.now()) : undefined;
            const { retiredTag, ...current } = rec;
            await this.#env.keystore.put({ ...current, node, service, stale: false, module, muteLists, sealed: 'sealedMentions' in wakes, public: pub, vapid: pub ? key : undefined, registeredAt });
            this.#filtering(acc, muteLists);
            // The new tag is registered: a push under the old one names no account now.
            if (retiredTag) await this.#env.shell?.map(retiredTag, '').catch(() => undefined);
            // A public target needs a secret made for its node: the Android
            // shell declares a new token or endpoint for it with
            // set_public_target, which runs the register command again
            // (PushTargets.kt), never with set_target.
            const way = fcm ? 'fcm' : 'unifiedpush';
            this.#env.shell?.registered?.({ acc, service, node, options, muteLists, tag: rec.tag, via: pub ? 'public' : way, ...(pub ? { way } : {}) });
            // The public path seals nothing unless the account's server runs a
            // mod_apush: its notices may not say who wrote, and the row's
            // "Push through another.im" says why.
            say('on', rec.publicKey || pub ? '' : t('In this browser, notifications will not say who wrote.'), service, pub);
        } catch (err) {
            // Removed meanwhile: whatever this run kept goes the way of the rest.
            if (forgotten()) {
                await this.forget(acc);
                return;
            }
            const why = errorText(err);
            if (publicRun) {
                const delay = Math.min((this.#publicBackoff.get(acc)?.delay ?? PUBLIC_BACKOFF_MS / 2) * 2, PUBLIC_BACKOFF_MAX_MS);
                this.#publicBackoff.set(acc, { until: Date.now() + delay, delay, why });
            }
            if (prior) {
                // A refresh that failed while the registration made before
                // still stands -- typically the distributor or the network
                // not awake yet as the phone wakes, its endpoint not back
                // within 30 s: pushes still arrive through the
                // old one, so it is on, and the refresh is tried again once,
                // a minute on.
                console.warn(`anotherim: push refresh for ${acc} failed, the earlier registration stands`, logText(err));
                this.#account(acc, 'on', '', prior.service, prior.public);
                this.#retryLater(acc, epoch);
                return;
            }
            // The distributor's name, read again: it may be another one now.
            const distributor = this.#env.shell?.distributor?.() ?? '';
            if (distributor !== (this.#state.distributor ?? '')) this.#patch({ distributor });
            this.#account(acc, 'error', why);
        }
    }

    /**
     * A session of the call tier (storage `call`: the messages locked, on a
     * phone's lock screen or in a desktop's tray before the unlock). It has
     * no service discovery and no ad-hoc commands, and needs neither for
     * what it already has: libtacky enables every target declared before
     * at each fresh session, in this tier too (push.tcl's copy in
     * accounts.db). What it cannot know is a token or an endpoint that
     * changed meanwhile (FCM's onNewToken, a distributor's new endpoint):
     * that one is declared here with the service and module the last full
     * registration kept, and the old one withdrawn, so pushes reach the
     * phone before anyone unlocks it. What this cannot settle (nothing
     * registered before, a record from an older page with no module kept, a
     * refusal) is registered in full once the messages open (`#payOwed`).
     */
    async #registerLocked(acc: string): Promise<void> {
        const epoch = this.#epoch.get(acc) ?? 0;
        const rec = await this.#env.keystore.get(acc).catch(() => undefined);
        const owe = () => (this.#epoch.get(acc) ?? 0) === epoch && this.#owed.set(acc, 'open');
        if (!rec?.node || !rec.service) return void owe();
        const shell = this.#env.shell;
        const fcm = shell?.via?.() === 'fcm';
        const sub = await shell?.current?.().catch(() => null);
        let node = '';
        if (sub) {
            if (fcm) node = sub.token ?? '';
            else if (sub.endpoint && sub.p256dh && sub.auth) node = encodeNode(sub.endpoint, sub.p256dh, sub.auth, rec.tag);
        }
        // Registered the other way (the shell's way of push changed since):
        // its module and service are not this node's, so it stands until the
        // unlock's full registration.
        if (!node || node === rec.node || !rec.module || fcmNode(rec.node) !== fcm) {
            if (node !== rec.node) owe();
            if ((this.#epoch.get(acc) ?? 0) === epoch && this.#delivers(rec.node, fcm)) this.#account(acc, 'on', '', rec.service, rec.public);
            return;
        }
        if (rec.public) {
            await this.#publicLocked(acc, epoch, rec, node, fcm, sub?.envelope_key ?? '');
            return;
        }
        const publicKey = sub?.envelope_key || rec.publicKey;
        const options: Record<string, JsonValue> = { pushModule: rec.module, apushCalls: 'also' };
        if (publicKey) options.apushEncryptionPublicKey = publicKey;
        if (shell?.reads) options.apushRead = '1';
        // This tier asks the server nothing: never touched, it stays as registered.
        const muteLists = serverMuteListsChosen(this.#store) ?? rec.muteLists ?? false;
        try {
            await this.#store.backend.request('push', 'set_target', { acc, serviceJid: rec.service, node, options, muteLists, ...this.#wakes() });
        } catch (err) {
            // The old registration still stands; the unlock tries again.
            owe();
            console.warn(`anotherim: push: the new token for ${acc} was not declared while locked`, logText(err));
            return;
        }
        if ((this.#epoch.get(acc) ?? 0) !== epoch) {
            this.#store.backend.notify('push', 'remove_target', { acc, serviceJid: rec.service, node });
            return;
        }
        this.#store.backend.notify('push', 'remove_target', { acc, serviceJid: rec.service, node: rec.node });
        await this.#env.keystore.put({ ...rec, node, publicKey, stale: false });
        shell?.registered?.({ acc, service: rec.service, node, options, muteLists, tag: rec.tag, via: fcm ? 'fcm' : 'unifiedpush' });
        this.#account(acc, 'on', '', rec.service);
    }

    /**
     * A public target's new node in the call tier: its secret is made for
     * its node, so the App Server's register command runs again
     * (`set_public_target`, a plain IQ this tier can send), with the module
     * and tag registered before, under the same backoff as a full
     * registration. A refusal keeps the old one standing; the unlock
     * tries again.
     */
    async #publicLocked(acc: string, epoch: number, rec: PushRecord, node: string, fcm: boolean, envelopeKey = ''): Promise<void> {
        const service = rec.service!;
        const backoff = this.#publicBackoff.get(acc);
        if (backoff && Date.now() < backoff.until) {
            this.#account(acc, 'on', '', service, true);
            return;
        }
        // The apush fields and the reader's choice of the mute lists, as the
        // full registration's: a new node keeps them (libtacky sends them
        // only to an account server with a mod_apush).
        const publicKey = envelopeKey || rec.publicKey;
        const apush: Record<string, JsonValue> = { apushCalls: 'also' };
        if (publicKey) apush.apushEncryptionPublicKey = publicKey;
        if (this.#env.shell?.reads) apush.apushRead = '1';
        // This tier asks the server nothing: never touched, it stays as registered.
        const muteLists = serverMuteListsChosen(this.#store) ?? rec.muteLists ?? false;
        try {
            await this.#store.backend.request('push', 'set_public_target', { acc, serviceJid: service, node, module: rec.module!, tag: rec.tag, options: apush, muteLists, ...this.#wakes() });
            this.#publicBackoff.delete(acc);
        } catch (err) {
            if ((this.#epoch.get(acc) ?? 0) === epoch) this.#owed.set(acc, 'open');
            const why = errorText(err);
            const delay = Math.min((backoff?.delay ?? PUBLIC_BACKOFF_MS / 2) * 2, PUBLIC_BACKOFF_MAX_MS);
            this.#publicBackoff.set(acc, { until: Date.now() + delay, delay, why });
            console.warn(`anotherim: push: the new node for ${acc} was not registered at ${service} while locked`, logText(err));
            return;
        }
        if ((this.#epoch.get(acc) ?? 0) !== epoch) {
            this.#store.backend.notify('push', 'remove_target', { acc, serviceJid: service, node });
            return;
        }
        this.#store.backend.notify('push', 'remove_target', { acc, serviceJid: service, node: rec.node! });
        await this.#env.keystore.put({ ...rec, node, publicKey, muteLists, stale: false, registeredAt: Date.now() });
        const way = fcm ? 'fcm' : 'unifiedpush';
        this.#env.shell?.registered?.({ acc, service, node, options: { pushModule: rec.module!, ...apush }, muteLists, tag: rec.tag, via: 'public', way });
        this.#account(acc, 'on', '', service, true);
    }

    /** One more try at a refresh that failed, a minute on, unless the account went or one is running. */
    #retryLater(acc: string, epoch: number): void {
        setTimeout(() => {
            if ((this.#epoch.get(acc) ?? 0) !== epoch || this.#inflight.has(acc)) return;
            if (!this.#state.enabled) return;
            void this.register(acc).catch(() => undefined);
        }, RETRY_MS);
    }

    /**
     * Whether the account takes the public path: not one of another.im's
     * own, its server not known to lack XEP-0357 (`unknown` is tried; the
     * enable says), and none of our App Servers on it, or only `listed`, the
     * public one without a mod_apush. An older libtacky has no `push support`
     * (nor `set_public_target`): no public path.
     */
    async #publicOffered(acc: string, listed: boolean): Promise<boolean> {
        if (publicHome(acc)) return false;
        try {
            const s = (await this.#store.backend.request('push', 'support', { acc })) as { standard?: string; tacky?: unknown[] } | null;
            return !!s && typeof s.standard === 'string' && s.standard !== 'unsupported' && (listed || !(Array.isArray(s.tacky) && s.tacky.length));
        } catch {
            return false;
        }
    }

    /** What a target is declared with beside the rest, on a shell that connects for a sealed wake. */
    #wakes(): { sealedMentions?: true } {
        return this.#env.shell?.sealedMentions ? { sealedMentions: true } : {};
    }

    /**
     * Whether a mention in an encrypted room on mentions only rings here
     * with the app closed: true, false, or null while it is not known.
     * libtacky says so per target (`push target_states`) and tells of no
     * change, so each question has it asked again, at most every SEALED_ASK_MS;
     * a new answer is told to the listeners. An older libtacky says nothing of
     * it: false.
     */
    sealedWakes(acc: string): boolean | null {
        const row = this.#state.accounts[acc];
        if (!this.#env.shell?.sealedMentions || !this.#state.enabled || row?.status !== 'on') return false;
        const now = Date.now();
        const last = this.#sealedAsked.get(acc);
        if (last === undefined || now < last || now - last >= SEALED_ASK_MS) {
            this.#sealedAsked.set(acc, now);
            this.#store.backend.request('push', 'target_states', { acc }).then(
                (r) => this.#sealedSaid(acc, r),
                () => this.#sealedSaid(acc, []),
            );
        }
        return row.sealed ?? null;
    }

    #sealedSaid(acc: string, reply: JsonValue): void {
        const rows = (Array.isArray(reply) ? reply : []) as Array<{ sealedMentions?: unknown; state?: unknown }>;
        const row = this.#state.accounts[acc];
        if (!row) return;
        const on = rows.some((r) => flag(r.sealedMentions));
        // Not answered yet: what was known stands.
        if (!on && rows.some((r) => 'sealedMentions' in r && r.state === 'pending')) return;
        if (row.sealed !== on) this.#patch({ accounts: { ...this.#state.accounts, [acc]: { ...row, sealed: on } } });
    }

    /** The account's push service with `feature` (Web Push's or FCM's), from tacky's disco sweep of its server. */
    async #findService(acc: string, feature: string): Promise<string> {
        const pick = (list: unknown) =>
            (Array.isArray(list) ? (list as Array<{ jid?: string; features?: string[] }>) : []).find((s) =>
                s.features?.includes(feature),
            )?.jid ?? '';
        const cached = pick(await this.#store.backend.request('search', 'services', { acc }));
        if (cached) return cached;
        // The sweep runs once per session and may not have finished, or may
        // predate the service; ask for a fresh one and wait for its report.
        let stop = () => {};
        const fresh = new Promise<string>((resolve) => {
            const off = this.#store.backend.on('search', 'Services', (args) => {
                if (args.acc !== undefined && args.acc !== acc) return;
                stop();
                resolve(pick(args.services));
            });
            const timer = setTimeout(() => {
                stop();
                resolve('');
            }, 15_000);
            stop = () => {
                off();
                clearTimeout(timer);
            };
        });
        try {
            const now = pick(await this.#store.backend.request('search', 'services', { acc, refresh: 1 }));
            if (now) {
                stop();
                return now;
            }
        } catch (err) {
            stop();
            throw err;
        }
        return fresh;
    }

    /**
     * apushd's FCM module: `push-module` of its disco#info form whose
     * FORM_TYPE is FCM_NS (XEP-0128, tacky's `disco info` forms); '' when
     * it names none.
     */
    async #fcmModule(acc: string, service: string): Promise<string> {
        type Field = { var?: string; value?: string[] | string };
        const info = (await this.#store.backend.request('disco', 'info', { acc, jid: service })) as {
            forms?: Array<{ fields?: Field[] }>;
        } | null;
        const value = (fields: Field[] | undefined, name: string) => {
            const v = fields?.find((f) => f.var === name)?.value;
            return Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
        };
        const form = info?.forms?.find((f) => value(f.fields, 'FORM_TYPE') === FCM_NS);
        return value(form?.fields, 'push-module').trim();
    }

    async #vapidKey(acc: string, service: string): Promise<{ key: string; module: string }> {
        const stage = (await this.#store.backend.request('adhoc', 'execute', {
            acc,
            jid: service,
            node: KEY_NODE,
        })) as { status?: string; form?: { fields?: Array<{ var?: string; value?: string[] | string }> } };
        const field = (name: string) => {
            const v = stage.form?.fields?.find((f) => f.var === name)?.value;
            return Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
        };
        const key = field('vapid-public-key');
        if (!key) throw new Error('the push service did not give its key');
        return { key, module: field('push-module') || 'webpush' };
    }

    /** This account's record, with its tag and X25519 pair made on first use. */
    async #record(acc: string): Promise<PushRecord> {
        let have = await this.#env.keystore.get(acc);
        // A tag an older page derived from the address, which any server
        // could work out and push under in this account's name: a random one
        // instead, registered at once (the node names it), the old one
        // forgotten by the shell once the new one is in (`retiredTag`).
        if (have && !have.retiredTag && have.tag === (await derivedTagFor(acc))) {
            have = { ...have, tag: tagFor(), retiredTag: have.tag };
            await this.#env.keystore.put(have);
        }
        if (have && (have.privateKey || have.privateJwk || !(await this.#env.x25519()))) return have;
        const tag = have?.tag ?? tagFor();
        const base = { acc, tag, node: have?.node ?? '', service: have?.service ?? '', ...(have?.retiredTag ? { retiredTag: have.retiredTag } : {}) };
        if (!(await this.#env.x25519())) {
            const rec: PushRecord = { ...base, privateKey: null, publicKey: '' };
            await this.#env.keystore.put(rec);
            return rec;
        }
        // The private half is not extractable: IndexedDB keeps the key
        // object itself, and nothing -- this page included -- can read its
        // bytes back out.
        const pair = (await crypto.subtle.generateKey({ name: 'X25519' }, false, ['deriveBits'])) as CryptoKeyPair;
        const rec: PushRecord = { ...base, privateKey: pair.privateKey, publicKey: toBase64(await crypto.subtle.exportKey('raw', pair.publicKey)) };
        try {
            await this.#env.keystore.put(rec);
            return rec;
        } catch (err) {
            // WebKit on iOS refuses to store a key object ("Failed to store
            // record in an IDBObjectStore", a DataCloneError: the page cannot
            // wrap a CryptoKey for storage), which failed every registration
            // there. A pair that can be exported instead, kept as a JWK.
            console.warn('anotherim: IndexedDB will not keep the push key object; keeping it as a JWK', errorText(err));
        }
        const open = (await crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits'])) as CryptoKeyPair;
        const kept: PushRecord = {
            ...base,
            privateKey: null,
            privateJwk: await crypto.subtle.exportKey('jwk', open.privateKey),
            publicKey: toBase64(await crypto.subtle.exportKey('raw', open.publicKey)),
        };
        await this.#env.keystore.put(kept);
        return kept;
    }

    #account(acc: string, status: PushStatus, detail: string, service?: string, pub?: boolean) {
        const was = this.#state.accounts[acc];
        const row: AccountPush = { status, detail, service: service ?? was?.service ?? '' };
        if (pub ?? (service === undefined && was?.public)) row.public = true;
        if (was?.sealed !== undefined) row.sealed = was.sealed;
        // Registered again: libtacky may say another thing of it now.
        if (status === 'on') this.#sealedAsked.delete(acc);
        this.#patch({ accounts: { ...this.#state.accounts, [acc]: row } });
    }

    #patch(part: Partial<PushState>) {
        this.#state = { ...this.#state, ...part };
        for (const fn of [...this.#listeners]) fn(this.#state);
    }
}

/**
 * Whose push service a browser's subscription goes through: by the
 * endpoint's host once there is one, else by the browser (Chromium's is
 * Google's FCM, Firefox's Mozilla's autopush, Safari's Apple's, Edge's
 * Microsoft's WNS). '' where neither tells.
 */
export function pushVendor(endpoint: string, userAgent = ''): string {
    let host = '';
    try {
        host = endpoint ? new URL(endpoint).hostname.toLowerCase() : '';
    } catch {
        host = '';
    }
    const under = (...domains: string[]) => domains.some((d) => host === d || host.endsWith('.' + d));
    if (host) {
        if (under('googleapis.com', 'google.com')) return 'Google';
        if (under('mozilla.com', 'mozaws.net')) return 'Mozilla';
        if (under('push.apple.com')) return 'Apple';
        if (under('notify.windows.com')) return 'Microsoft';
        return '';
    }
    // Every browser on an iPhone or iPad is WebKit, with Apple's push.
    if (/iPhone|iPad|iPod/.test(userAgent)) return 'Apple';
    if (/Firefox\//.test(userAgent)) return 'Mozilla';
    if (/Edg\//.test(userAgent)) return 'Microsoft';
    if (/Chrom(e|ium)\//.test(userAgent)) return 'Google';
    if (/Version\/[\d.]+.*Safari\//.test(userAgent)) return 'Apple';
    return '';
}

/**
 * The node apushd reads back as the subscription (its `push/webpush`):
 * base64url, unpadded, of `{"e","k","a","t"}`.
 */
export function encodeNode(endpoint: string, p256dh: string, auth: string, tag: string): string {
    const json = JSON.stringify({ e: endpoint, k: p256dh, a: auth, t: tag });
    return toBase64(new TextEncoder().encode(json), true);
}

/** Whether `sub` was made with the key `want`. */
function madeWith(sub: PushSubscription, want: Uint8Array): boolean {
    const k = sub.options.applicationServerKey;
    return !!k && toBase64(new Uint8Array(k), true) === toBase64(want, true);
}

/** Whether a node registered from a shell is FCM's token, not a Web Push subscription (PushTargets.wayOf). */
function fcmNode(node: string): boolean {
    return !nodeEndpoint(node);
}

/** The endpoint a Web Push node (`encodeNode`) names, '' for another kind (an FCM token). */
export function nodeEndpoint(node: string): string {
    try {
        const o = JSON.parse(new TextDecoder().decode(fromBase64(node))) as { e?: unknown };
        return typeof o.e === 'string' ? o.e : '';
    } catch {
        return '';
    }
}

/**
 * The browser's subscription for this VAPID key, for `acc` (M16, docs/push.md
 * "One browser, several keys"). A worker registration holds one
 * subscription, made with one key; two accounts whose servers run apushds
 * with different keys took it from each other at every connect. So: the
 * main registration's subscription is used when it is this key's, or made
 * with it when there is none; one made with another key is replaced only
 * when no other account's registration (`others`) still pushes to it;
 * otherwise this key gets a registration of the worker's own
 * (`registrationFor`, scope `push/<key id>/`), with its own subscription.
 */
async function subscriptionFor(env: PushEnv, key: string, acc: string, others: readonly PushRecord[]): Promise<PushSubscription> {
    const reg = await env.registration();
    if (!reg) throw new Error('the service worker is not running');
    const want = fromBase64(key);
    const options = { userVisibleOnly: true, applicationServerKey: want };
    const have = await reg.pushManager.getSubscription();
    if (!have) return reg.pushManager.subscribe(options);
    if (madeWith(have, want)) return have;
    const held = others.some((r) => r.acc !== acc && !!r.node && !r.stale && nodeEndpoint(r.node) === have.endpoint);
    if (!held || !env.registrationFor) {
        await have.unsubscribe();
        return reg.pushManager.subscribe(options);
    }
    const own = await env.registrationFor(key);
    if (!own) throw new Error('the service worker is not running');
    const mine = await own.pushManager.getSubscription();
    if (mine && madeWith(mine, want)) return mine;
    if (mine) await mine.unsubscribe();
    return own.pushManager.subscribe(options);
}

/** A short name for a VAPID key, for its worker registration's scope. */
async function keyId(key: string): Promise<string> {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', fromBase64(key)));
    return [...digest.slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** `reg` once its worker is active (a fresh one installs first), or after 10 s as it is. */
async function activated(reg: ServiceWorkerRegistration): Promise<ServiceWorkerRegistration> {
    if (reg.active) return reg;
    const sw = reg.installing ?? reg.waiting;
    if (!sw) return reg;
    await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 10_000);
        sw.addEventListener('statechange', () => {
            if (sw.state === 'activated' || sw.state === 'redundant') {
                clearTimeout(timer);
                resolve();
            }
        });
    });
    return reg;
}

/** `Push.leaveAll`, or the same by the records alone where the gate stands and no `Push` was made yet. */
export async function leavePushes(store: Store): Promise<void> {
    const push = store.peekFeature<Push>('push');
    if (push) return push.leaveAll();
    for (const rec of await idbKeystore.all()) {
        if (rec.node && rec.service) store.backend.notify('push', 'remove_target', { acc: rec.acc, serviceJid: rec.service, node: rec.node });
        await Promise.all([idbKeystore.remove(rec.acc), idbNames.forget(rec.acc), idbMutes.forget(rec.acc)]);
    }
}

/** The waits before each further ask of a shell that could not say whether there is a distributor (`shellEnv`). */
export const ASK_AGAIN_MS = [1_000, 5_000, 30_000];

/**
 * The desktop shell's environment: supported only when a UnifiedPush
 * distributor is on the session bus, and no permission to ask -- the shell
 * shows its own notices.
 */
export async function shellEnv(): Promise<PushEnv> {
    const android = androidShell();
    if (android) return androidEnv(android);
    const { invoke } = await import('@tauri-apps/api/core');
    const { listen } = await import('@tauri-apps/api/event');
    type Public = { endpoint: string; p256dh: string; auth: string; envelope_key: string };
    type Status = { available: boolean } & Partial<Public>;
    const ask = () => invoke<Status>('unifiedpush_status');
    let supported = () => {};
    let status: Status = { available: false };
    let known = '';
    const askAgain = async () => {
        for (const wait of ASK_AGAIN_MS) {
            await new Promise((r) => setTimeout(r, wait));
            const said = await ask().catch(() => null);
            if (!said) continue;
            if (said.available) {
                status = said;
                known = said.endpoint ?? '';
                supported();
            }
            return;
        }
    };
    status = await ask().catch((err: unknown) => {
        // No word is not a no: asked again a few times, beside the start.
        console.warn('anotherim: push: the shell could not say whether there is a way of push', errorText(err));
        void askAgain();
        return status;
    });
    const web = browserEnv();
    let enabled: boolean | null = web.enabled.get();
    // The endpoint the distributor gave last: another one sent later (a new
    // server, the distributor reinstalled) means every registration made
    // with this one pushes into nothing (`onSubscriptionChange`).
    known = status.endpoint ?? '';
    return {
        supported: () => status.available,
        onSupported: (cb) => (supported = cb),
        permission: () => 'granted',
        requestPermission: async () => 'granted',
        registration: async () => null,
        x25519: async () => false,
        keystore: web.keystore,
        enabled: {
            get: () => enabled,
            set: (on) => {
                enabled = on;
                web.enabled.set(on);
            },
        },
        shell: {
            subscribe: (vapid) =>
                new Promise<Public>((resolve, reject) => {
                    let off: (() => void) | undefined;
                    const timer = setTimeout(() => {
                        off?.();
                        reject(new Error('the UnifiedPush distributor gave no endpoint'));
                    }, 30_000);
                    void listen<Public>('unifiedpush://endpoint', (e) => {
                        if (!e.payload.endpoint) return;
                        clearTimeout(timer);
                        off?.();
                        known = e.payload.endpoint;
                        resolve(e.payload);
                    }).then((u) => {
                        off = u;
                        return invoke('unifiedpush_register', { vapid });
                    }).catch((err: unknown) => {
                        clearTimeout(timer);
                        off?.();
                        reject(err instanceof Error ? err : new Error(String(err)));
                    });
                }),
            map: (tag, acc) => invoke('unifiedpush_map', { tag, acc }),
            unsubscribe: () => invoke('unifiedpush_unregister'),
            current: () => invoke<Partial<Public>>('unifiedpush_status').catch(() => ({})),
        },
        route: () => (status.available ? 'unifiedpush' : ''),
        lastPush: async () => (await invoke<{ last_push?: number }>('unifiedpush_status').catch(() => ({}) as { last_push?: number })).last_push ?? 0,
        // The distributor dropped our registration (the shell's
        // on_unregistered, an endpoint event with none), or moved it to
        // another endpoint after the register (M19): every account registers
        // again, as after a rotated browser subscription.
        onSubscriptionChange: (cb) => {
            void listen<Partial<Public>>('unifiedpush://endpoint', (e) => {
                const endpoint = e.payload.endpoint ?? '';
                const moved = !endpoint || (!!known && endpoint !== known);
                known = endpoint;
                if (moved) cb();
            }).catch(() => undefined);
        },
    };
}

/**
 * The Android app's environment: the shell's UnifiedPush connector
 * (PushServiceImpl.kt) in the desktop connector's place, driven over the
 * bridge (`android-shell.ts`) rather than Tauri commands. Supported when
 * there is a way of push; the permission is Android's POST_NOTIFICATIONS,
 * asked through the shell. The connector holds the RFC 8291 keys and hands
 * them over with the endpoint; the envelope key is the shell's
 * (push_android.rs), as on the desktop. With Google push the way, the shell
 * says `via: fcm` and answers with Firebase's token instead (PushRoute.kt).
 */
export function androidEnv(shell: AndroidShell): PushEnv {
    type Status = {
        available?: boolean;
        via?: string;
        endpoint?: string;
        p256dh?: string;
        auth?: string;
        token?: string;
        envelope_key?: string;
        distributor_label?: string;
        fallback?: string;
        /** When the distributor last sent the endpoint (ms since the epoch), 0 never. */
        endpoint_at?: number;
        error?: string;
        /** When a push last came, 0 never (PushServiceImpl.status). */
        last_push?: number;
        /** A push did not decrypt: every account registers again (M15). */
        reregister?: boolean;
    };
    const status = (): Status => {
        try {
            return JSON.parse(shell.pushStatus()) as Status;
        } catch {
            return {};
        }
    };
    const web = browserEnv();
    // The reader's off is kept by the shell too (PushServiceImpl.isOff), so
    // nothing of its own (a new token, a push app gone, a retry) registers
    // again; an off this page kept alone (an older shell's) is told to it.
    const shellOff = (): boolean | null => {
        try {
            return shell.pushOff?.() ?? null;
        } catch {
            return null;
        }
    };
    let enabled: boolean | null = shellOff() ? false : web.enabled.get();
    if (enabled === false && shellOff() === false) shell.pushSetOff?.(true);
    const { permission, request } = androidNotificationPermission(shell);
    type Sub = { endpoint: string; p256dh: string; auth: string; envelope_key: string; token?: string };
    const inflight = new Map<string, Promise<Sub>>();
    const waiters = new Set<(s: Status) => void>();
    return {
        // Asked each time: the way of push is picked while the page is up
        // (Delivery.pushThrough), and a distributor may come or go.
        supported: () => !!status().available,
        permission,
        requestPermission: request,
        registration: async () => null,
        x25519: async () => false,
        keystore: web.keystore,
        enabled: {
            get: () => enabled,
            set: (on) => {
                enabled = on;
                web.enabled.set(on);
                shell.pushSetOff?.(!on);
            },
        },
        shell: {
            reads: true,
            sealedMentions: true,
            subscribe: (vapid) => {
                // One registration per key at a time: every account that
                // connects asks (Push.register on each `connected`), and the
                // shell answers through the one `__anotherPushEndpoint`, so a
                // second subscribe would take the callback from the first,
                // which would then wait out its 30 s, and each one would
                // register with the distributor again.
                const running = inflight.get(vapid);
                if (running) return running;
                const asked = Date.now();
                const p = new Promise<Sub>((resolve, reject) => {
                    const done = () => {
                        clearTimeout(timer);
                        waiters.delete(hear);
                        inflight.delete(vapid);
                        if (!waiters.size) delete androidCallbacks().__anotherPushEndpoint;
                    };
                    const timer = setTimeout(() => {
                        done();
                        // The endpoint may have come while no activity was
                        // there to call the page (PushServiceImpl.onNewEndpoint):
                        // one kept since this register is the answer.
                        const s = status();
                        if (s.via !== 'fcm' && s.endpoint && s.p256dh && s.auth && s.envelope_key && (s.endpoint_at ?? 0) >= asked - 1000) {
                            resolve({ endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth, envelope_key: s.envelope_key });
                            return;
                        }
                        reject(new Error(s.via === 'fcm' ? 'Google push gave no token' : 'the UnifiedPush distributor gave no endpoint'));
                    }, 30_000);
                    const hear = (s: Status) => {
                        if (s.error) {
                            done();
                            reject(new Error(s.error));
                            return;
                        }
                        if (s.via === 'fcm') {
                            if (!s.token || !s.envelope_key) return;
                            done();
                            resolve({ endpoint: '', p256dh: '', auth: '', envelope_key: s.envelope_key, token: s.token });
                            return;
                        }
                        if (!s.endpoint || !s.p256dh || !s.auth || !s.envelope_key) return;
                        done();
                        resolve({ endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth, envelope_key: s.envelope_key });
                    };
                    waiters.add(hear);
                    androidCallbacks().__anotherPushEndpoint = (s) => {
                        for (const w of [...waiters]) w(s);
                    };
                });
                inflight.set(vapid, p);
                shell.pushRegister(vapid);
                return p;
            },
            map: async (tag, acc) => shell.pushMap(tag, acc),
            unsubscribe: async () => shell.pushUnregister(),
            // An older shell has no pushRegistered: a new token then waits for the page, as before.
            registered: (r) => shell.pushRegistered?.(JSON.stringify(r)),
            withdrawn: (acc) => shell.pushWithdrawn?.(acc),
            via: () => status().via ?? '',
            distributor: () => status().distributor_label ?? '',
            dead: () => status().fallback === 'moved',
            current: async () => {
                const s = status();
                return { endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth, envelope_key: s.envelope_key, token: s.token };
            },
        },
        // A new FCM token: every account registers again, the old node withdrawn.
        // So too where a push did not decrypt while no page was up (M15):
        // the shell's status says so until the next register.
        onSubscriptionChange: (cb) => {
            androidCallbacks().__anotherPushChanged = cb;
            if (status().reregister) void Promise.resolve().then(cb);
        },
        route: () => status().via ?? '',
        lastPush: async () => Number(status().last_push ?? 0) || 0,
    };
}

export function browserEnv(): PushEnv {
    const supported = () =>
        typeof window !== 'undefined' &&
        window.isSecureContext &&
        'serviceWorker' in navigator &&
        'PushManager' in window &&
        'Notification' in window &&
        !('__TAURI_INTERNALS__' in window);
    return {
        supported,
        optIn: true,
        vendor: () => pushVendor('', typeof navigator !== 'undefined' ? navigator.userAgent : ''),
        permission: () => Notification.permission,
        requestPermission: () => Notification.requestPermission(),
        registration: async () => (supported() ? ((await navigator.serviceWorker.getRegistration()) ?? null) : null),
        registrationFor: async (key) => {
            if (!supported()) return null;
            const root = await navigator.serviceWorker.getRegistration();
            const base = root?.scope ?? new URL('./', location.href).href;
            const scope = new URL(`push/${await keyId(key)}/`, base).href;
            const have = await navigator.serviceWorker.getRegistration(scope);
            if (have && have.scope === scope) return activated(have);
            const script = root?.active?.scriptURL ?? new URL('sw.js', base).href;
            return activated(await navigator.serviceWorker.register(script, { scope }));
        },
        registrations: async () => (supported() ? await navigator.serviceWorker.getRegistrations() : []),
        // The worker keeps when a push last came where any page can read it (sw.ts `heard`).
        lastPush: async () => {
            if (!supported() || typeof caches === 'undefined') return 0;
            const hit = await (await caches.open(PUSH_META_CACHE)).match(LAST_PUSH_URL).catch(() => undefined);
            return Number((await hit?.text()) ?? 0) || 0;
        },
        onEnabledChange: (cb) => {
            if (typeof window === 'undefined') return;
            window.addEventListener('storage', (e: StorageEvent) => {
                if (e.key === 'anotherim.push' && e.newValue !== null) cb(e.newValue === '1');
            });
        },
        x25519: async () => {
            try {
                await crypto.subtle.generateKey({ name: 'X25519' }, false, ['deriveBits']);
                return true;
            } catch {
                return false;
            }
        },
        keystore: idbKeystore,
        enabled: {
            get: () => {
                const v = localGet('anotherim.push');
                return v === null ? null : v === '1';
            },
            set: (on) => void localSet('anotherim.push', on ? '1' : '0'),
        },
        onSubscriptionChange: (cb) => {
            if (!supported()) return;
            navigator.serviceWorker.addEventListener('message', (e: MessageEvent) => {
                const d = e.data as { type?: string } | null;
                if (d?.type === 'anotherim:push-changed') cb();
            });
        },
        onPush: (cb) => {
            if (!supported()) return;
            navigator.serviceWorker.addEventListener('message', (e: MessageEvent) => {
                const d = e.data as { type?: string } | null;
                if (d?.type === 'anotherim:push') cb();
            });
        },
        mirror: {
            name: (acc, jid, name) => idbNames.put(acc, jid, name),
            unname: (acc, jid) => idbNames.remove(acc, jid),
            mute: (acc, jid, until, mentions) => idbMutes.put(acc, jid, until, mentions),
            unmute: (acc, jid) => idbMutes.remove(acc, jid),
            forget: (acc) => Promise.all([idbNames.forget(acc), idbMutes.forget(acc)]),
        },
    };
}
