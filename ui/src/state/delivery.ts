import type { Store } from './store.js';
import { isGuestAccount } from './guest-link.js';
import { Observable } from './observable.js';
import { Push, type PushState, type PushStatus } from './push.js';
import { accountsState, type AccountsState } from './accounts.js';
import { androidCallbacks, androidNotificationPermission, androidShell, type AndroidShell } from './android-shell.js';
import { TauriTransport } from '../protocol/tauri-transport.js';
import { desktopOs, type DesktopOs } from './desktop-key.js';
import { t } from '../i18n/index.js';

/**
 * Will a message reach this device while another.im is closed, or in the
 * background? Answered once per start and whenever what it
 * depends on changes, as one of three paths:
 *
 * - **push**: the server wakes the device for each message -- Web Push in a
 *   browser, a UnifiedPush distributor on a desktop or a phone -- and every
 *   account's registration with the push service is on (`push.ts`).
 * - **background**: nothing wakes the app, but it keeps running out of
 *   sight and so stays connected: on Android the foreground "connected"
 *   service with the battery-optimisation exemption (`ConnectedService.kt`),
 *   on a desktop the window hidden on close rather than the app quit
 *   (`src-tauri/src/background.rs`). A browser has no such mode.
 * - **none**: messages arrive only while the app is open.
 *
 * `pending` is the answer while a registration is still being made, so
 * nothing warns about a state that is a second from changing.
 *
 * `assess` is the rule and is pure; `Delivery` keeps the current answer,
 * drives the fixes (each a platform's own dialog or setting, never faked),
 * and opens the first-run step once: `views/delivery-sheet.ts` draws the
 * step and the fixes, and Settings, Notifications the warning with the
 * same Fix (views/notifications-sheet.ts) while the answer is `none` or a
 * `background` the system may still stop, a triangle beside Notifications
 * in the settings' list meanwhile (docs/delivery.md).
 *
 * The Android build without Google (`free`, the owner's ruling of
 * 2026-12-07): with no push app carrying, staying connected is the way,
 * once the reader says yes to it (`confirmStay`: one question, then the
 * system's battery dialog), asked in the first-run step's place; a push
 * app picked turns the service off, and the push app gone brings it back.
 * Said no: no service, no warning, only the line that messages arrive
 * while the app is open and the switch to ask again.
 */

export type Platform = 'android' | 'desktop' | 'browser';

export type DeliveryPath = 'push' | 'background' | 'none' | 'pending';

/**
 * Why push is not the path, '' when it is: no distributor installed (Android,
 * desktop) or no PushManager (browser); notifications blocked in the browser;
 * not turned on; the server offers no push service; the registration failed.
 */
export type PushProblem = '' | 'no-distributor' | 'choose' | 'unsupported' | 'denied' | 'off' | 'no-service' | 'error';

/** A UnifiedPush distributor installed on the phone (PushServiceImpl.status `distributors`). */
export interface PushApp {
    /** Its package. */
    id: string;
    /** Its name as the launcher shows it (ntfy, Sunup). */
    label: string;
    /** A chat app carrying a distributor of its own (Conversations, Monocles): never picked for the reader. */
    embedded: boolean;
}

/**
 * The Android shell's distributors (PushRegistration.pick): every one
 * installed, the one pushes come through (`current`, '' while none is
 * settled on), whether the reader is to pick (`choose`: several and no
 * default, or only chat apps' ones) and the one suggested then. The `choose`
 * pushProblem shows the pick; with more than one installed the one in use
 * can be changed, and a failing one names another to try.
 */
export interface AndroidDistributors {
    list: PushApp[];
    current: string;
    choose: boolean;
    suggested: string;
}

/** The reader's answer to staying connected (the build without Google): '' never asked. */
export type StayAnswer = 'yes' | 'no' | '';

/** The Android shell's word on the background path (`ShellBridge.backgroundStatus`). */
export interface AndroidBackground {
    /** Exempt from battery optimisation: Doze leaves the connection alone. */
    exempt: boolean;
    /** The foreground "connected" service is wanted (and started while the app is up). */
    service: boolean;
    /** The build without Google: the reader's answer to staying connected (Background.KEY_STAY); absent on an older shell. */
    stay?: StayAnswer;
}

/**
 * Google's push in the Android gms build (PushRoute.kt): `offered` where
 * Play services are there and no distributor is installed, `chosen` once
 * the reader picked it. Never picked silently: until then the delivery step offers it beside staying
 * connected and a UnifiedPush app.
 */
export interface GooglePush {
    offered: boolean;
    chosen: boolean;
}

/** The desktop shell's word on the background path (`background_status`). */
export interface DesktopBackground {
    /** Closing the window hides it; the app keeps running and announcing: the tray's "Stay connected when closed", as stored. */
    hideOnClose: boolean;
    /** Whether it acts: only while the tray icon is shown, or the desktop lists the app among its background apps; otherwise closing quits. */
    hideOnCloseAvailable: boolean;
    /** Where the hidden app is found again: the tray, or the desktop's background apps (the Flatpak on a desktop without a tray). */
    hideOnCloseWhere?: 'tray' | 'background' | '';
    /** Started with the session, hidden. */
    autostart: boolean;
    /** Whether this platform's shell can set the autostart (XDG autostart on Linux). */
    autostartAvailable: boolean;
    /** The autostart entry starts a program that is gone (an AppImage moved or deleted): on, and starting nothing. */
    autostartStale?: boolean;
    /** Windows has the app's notifications turned off (Settings, or a policy): nothing shows, tray or not. */
    notificationsOff?: boolean;
}

export interface DeliveryInput {
    platform: Platform;
    accounts: string[];
    push: PushState;
    /** `PushEnv.supported()`: a distributor is installed, or the browser has a PushManager. */
    pushSupported: boolean;
    /** Android only; null where the shell's background status could not be read. */
    android?: AndroidBackground | null;
    /** Desktop only; null until the shell has answered. */
    desktop?: DesktopBackground | null;
    /** Android's gms build only. */
    google?: GooglePush | null;
    /** Android only: the build without Google, where staying connected is the way with no push app. */
    free?: boolean;
    /** Android and the Linux desktop: the distributors installed (on the session bus) and the one in use. */
    distributors?: AndroidDistributors | null;
    /**
     * Whether notices may be shown, where the push state cannot say: on
     * Android the push permission reads `unsupported` with no distributor
     * installed, whatever POST_NOTIFICATIONS says, so the bridge is asked.
     */
    notifications?: boolean;
    /** The browser's `isSecureContext`, for the sentence that explains `unsupported`. */
    secure?: boolean;
}

export interface Assessment {
    platform: Platform;
    path: DeliveryPath;
    pushProblem: PushProblem;
    /** The accounts whose registration is not on, when that is the problem. */
    failing: string[];
    /** The first failing registration's detail, in the controller's words. */
    detail: string;
    /** The UnifiedPush distributor's name (PushState.distributor), '' unknown. */
    distributor?: string;
    /** Whether notices can be shown at all (POST_NOTIFICATIONS, the browser's permission). */
    notifications: boolean;
    /** The reader should act: the banner shows and Preferences says so. */
    warn: boolean;
    android: AndroidBackground | null;
    desktop: DesktopBackground | null;
    /** Google's push where the gms build offers it, else null. */
    google: GooglePush | null;
    /** Android's or the Linux desktop's distributors, null elsewhere or with none installed. */
    distributors: AndroidDistributors | null;
    /** The Android build without Google (`free`): staying connected is the way while no push app carries ([noPushApp]). */
    free: boolean;
    /**
     * Android and a desktop that can push: the reader turned push off
     * (Settings' Push switch, `PushState.off`). `pushProblem` says `off`;
     * with nothing else carrying it is the reader's choice, not warned about.
     */
    pushOff: boolean;
    /** A browser's push service's vendor (`PushState.vendor`), '' elsewhere or unknown. */
    vendor: string;
    /** The browser's `isSecureContext`, for the sentence that explains `unsupported`. */
    secure: boolean;
}

const NOT_ON: readonly PushStatus[] = ['off', 'no-service', 'error', 'denied', 'unsupported'];

/**
 * No push app carries on this phone: none installed, or the reader is yet to
 * pick one. Where the build without Google stays connected instead.
 */
export function noPushApp(a: Pick<Assessment, 'pushProblem'>): boolean {
    return a.pushProblem === 'no-distributor' || a.pushProblem === 'choose';
}

/** The rule. Pure, so each platform's cases are tested as a table. */
export function assess(input: DeliveryInput): Assessment {
    const { platform, accounts, push } = input;
    const android = platform === 'android' ? (input.android ?? null) : null;
    const desktop = platform === 'desktop' ? (input.desktop ?? null) : null;
    const google = platform === 'android' && input.google?.offered ? input.google : null;
    const distributors = (platform === 'android' || platform === 'desktop') && input.distributors?.list.length ? input.distributors : null;
    // A desktop shell shows its own notices and asks nothing, unless Windows
    // says they are turned off for the app; the other two need the
    // permission for anything -- a push or a live notice -- to show.
    const notifications = platform === 'desktop' ? !desktop?.notificationsOff : (input.notifications ?? push.permission === 'granted');

    let pushProblem: PushProblem = '';
    let failing: string[] = [];
    let detail = '';
    let pending = false;
    // The reader's off on Android, or on a desktop with a distributor (on
    // the others there is no push to be off); a browser's is its `off` as before.
    const pushOff = !!push.off && (platform === 'android' || (platform === 'desktop' && input.pushSupported));
    if (pushOff) {
        pushProblem = 'off';
    } else if (!input.pushSupported) {
        pushProblem = platform === 'browser' ? 'unsupported' : 'no-distributor';
    } else if (push.permission === 'denied') {
        pushProblem = 'denied';
    } else if (!push.enabled || push.permission !== 'granted') {
        pushProblem = 'off';
    } else if (distributors?.choose && !google?.chosen) {
        // Several push apps and no default, or only chat apps' ones: the
        // reader picks (never the first installed, the owner's report of
        // 2026-12-06), and nothing registers until then.
        pushProblem = 'choose';
    } else if (!accounts.length) {
        pending = true;
    } else {
        // An account whose push has not answered yet in this page is being
        // found out, not off: on Android the page often starts afresh as
        // the phone wakes, and every account registers again only once it
        // has connected, so "off" here would be the warning on every wake.
        // A registration that fails
        // still says so when it answers.
        const states = accounts.map((acc) => push.accounts[acc] ?? { status: 'working' as const, detail: '', service: '' });
        if (states.some((s) => s.status === 'working')) {
            pending = true;
        } else {
            failing = accounts.filter((_, i) => NOT_ON.includes(states[i]!.status));
            if (failing.length) {
                const first = states[accounts.indexOf(failing[0]!)]!;
                pushProblem = first.status === 'no-service' ? 'no-service' : first.status === 'error' ? 'error' : 'off';
                detail = first.detail;
            }
        }
    }

    let path: DeliveryPath;
    if (pending) path = 'pending';
    else if (!pushProblem) path = 'push';
    else if (android?.service) path = 'background';
    else if (desktop?.hideOnClose && desktop.hideOnCloseAvailable) path = 'background';
    else path = 'none';

    const free = platform === 'android' && !!input.free;
    const shaky = path === 'background' && platform === 'android' && !android!.exempt;
    // The build without Google, staying connected declined: the reader's
    // choice, said in the line, not warned about (no nagging).
    // Push turned off and nothing else carrying: the reader's choice too.
    const declined = (free && android?.stay === 'no' && noPushApp({ pushProblem })) || pushOff;
    const warn = (path === 'none' && !declined) || shaky || (path !== 'pending' && !notifications);
    return { platform, path, pushProblem, failing, detail, distributor: push.distributor ?? '', notifications, warn, android, desktop, google, distributors, free, pushOff, vendor: platform === 'browser' ? (push.vendor ?? '') : '', secure: input.secure ?? true };
}

/** What a platform offers the controller; tests replace it. */
export interface DeliveryEnv {
    platform: Platform;
    pushSupported(): boolean;
    /** The Android shell's background path, where the shell has one. */
    android?: {
        status(): AndroidBackground | null;
        /** The system's exemption dialog; the answer arrives as a status change when the app resumes. */
        requestExemption(): void;
        setService(on: boolean): void;
        notificationsAllowed(): boolean;
        requestNotifications(): Promise<boolean>;
        /** Google's push in the gms build; absent or never offered elsewhere. */
        google?(): GooglePush | null;
        /** Google's push picked or dropped (the shell's pushUseGoogle). */
        useGoogle?(on: boolean): void;
        /** The UnifiedPush distributors; absent on an older shell. */
        distributors?(): AndroidDistributors | null;
        /** The reader's pick of a distributor (the shell's pushChooseDistributor). */
        chooseDistributor?(id: string): void;
        /** Read the shell's push status again (a registration answered, failed or moved). */
        refresh?(): void;
        /** The build without Google: staying connected is the way with no push app (`confirmStay`). */
        free?: boolean;
        /** Keep the reader's answer to staying connected (the shell's setStayConnected). */
        setStay?(answer: 'yes' | 'no'): void;
    };
    desktop?: {
        status(): Promise<DesktopBackground | null>;
        set(part: Partial<Pick<DesktopBackground, 'hideOnClose' | 'autostart'>>): Promise<DesktopBackground | null>;
        /** Linux: the distributors on the session bus, as last read (`refresh`). */
        distributors?(): AndroidDistributors | null;
        /** Linux: the reader's pick of a distributor (the shell's unifiedpush_choose). */
        chooseDistributor?(id: string): Promise<void>;
        /** Read the connector's status again. */
        refresh?(): Promise<void>;
    };
    /** Whether the first-run step has been shown on this device. */
    seen: { get(): boolean; set(): void };
    /** The shell's word that the background status changed (Android: after the exemption dialog). */
    onChange?(cb: () => void): void;
    secure?: boolean;
}

/**
 * Whether a UnifiedPush distributor can wake this desktop app: the shell's
 * connector is UnifiedPush's D-Bus one (src-tauri/src/unifiedpush.rs),
 * built for Linux alone, so on macOS and Windows no distributor installed
 * there would ever be heard, and none is suggested.
 */
export function desktopUnifiedPush(os: DesktopOs = desktopOs()): boolean {
    return os === 'linux';
}

/** Where the distributors are listed, for the "get one" link. */
export const DISTRIBUTORS_URL = 'https://unifiedpush.org/users/distributors/';

/** How long the first-run step waits for a registration to settle before showing what it has. */
const SETTLE_MS = 10_000;

/** What the controller needs of the push controller; a test's stand-in has the same four, the rest where it uses them. */
export type PushLike = Pick<Push, 'state' | 'subscribe' | 'enable' | 'register'> & Partial<Pick<Push, 'disable' | 'withdraw' | 'reregister' | 'turnOn'>>;

export class Delivery extends Observable {
    #store: Store;
    #push: PushLike;
    #env: DeliveryEnv;
    #accounts: AccountsState;
    #desktop: DesktopBackground | null = null;
    #assessment: Assessment;
    #warns: Map<string, boolean>;
    /** The distributor in use at the last assessment, to see it change (uninstalled, another installed). */
    #using: string;
    /** A pick under way: it registers itself. */
    #picking = false;
    /** A push app picked in the build without Google: the service goes once push works through it. */
    #dropStay = false;
    /** The question on screen (`confirmStay`), so it is never asked twice at once. */
    #asking: Promise<boolean> | null = null;
    /** Asked once in this page already: the answer is kept, so never again unasked. */
    #asked = false;
    /** The first-run gate decided (`watchFirstRun`): from then on a push app gone asks, where never asked. */
    #asks = false;

    constructor(store: Store, push: PushLike, env: DeliveryEnv) {
        super();
        this.#store = store;
        this.#push = push;
        this.#env = env;
        this.#accounts = accountsState(store);
        this.#assessment = this.#assess();
        if (this.#keepStay(this.#assessment)) this.#assessment = this.#assess();
        this.#warns = this.#assessEach();
        this.#using = this.#assessment.distributors?.current ?? '';
        // A registration answered or failed: the shell's word on the distributors may be new too.
        push.subscribe(() => {
            this.#env.android?.refresh?.();
            this.#update();
            void this.#env.desktop?.refresh?.().then(() => this.#update());
        });
        store.subscribe(() => this.#update());
        this.#accounts.subscribe(() => this.#update());
        env.onChange?.(() => this.#update());
        if (env.desktop) void this.refresh();
    }

    get assessment(): Assessment {
        return this.#assessment;
    }

    get platform(): Platform {
        return this.#env.platform;
    }

    /**
     * Whether the banner warns over `acc`'s chat list: this device's
     * reasons, or that account's own registration, not another account's.
     * A list of no one account (`acc` empty), or an account not listed,
     * has the answer over every account.
     */
    warnsFor(acc: string): boolean {
        return (acc ? this.#warns.get(acc) : undefined) ?? this.#assessment.warn;
    }

    /** Whether the first-run step is still owed on this device. */
    get firstRunDue(): boolean {
        return !this.#env.seen.get();
    }

    /**
     * The build without Google with no push app carrying, the service off
     * and the reader never asked: `confirmStay` is owed.
     */
    get stayDue(): boolean {
        const a = this.#assessment;
        return a.free && !a.pushOff && !!a.android && noPushApp(a) && !a.android.service && !a.android.stay;
    }

    markSeen(): void {
        this.#env.seen.set();
        this.changed();
    }

    /**
     * Show the step once, after the first account connects -- never before
     * (nothing may stand in the way of a sign-in), and only once the push
     * registration that connect started has settled, so the step says what
     * is, not what is a second from changing.
     */
    watchFirstRun(): () => void {
        const off = this.#store.onConnected((acc) => {
            // A guest's anonymous session (state/guest.ts) is no first run: nothing reaches a guest when the tab is shut.
            if (isGuestAccount(acc)) return;
            off();
            if (!this.firstRunDue && !this.stayDue) {
                this.#asks = true;
                return;
            }
            void this.#settled().then(() => {
                this.#asks = true;
                // The build without Google and no push app: the one
                // question in the step's place (asked once, also of a
                // device that saw the step before).
                if (this.stayDue) {
                    if (this.firstRunDue) this.markSeen();
                    void this.confirmStay();
                    return;
                }
                if (!this.firstRunDue) return;
                this.markSeen();
                this.#store.ui.open('delivery', { firstRun: true });
            });
        });
        return off;
    }

    /**
     * The build without Google: "Stay connected in the background?", one
     * short question. Yes: the service on and the system's battery dialog
     * where the app is not exempt yet (`allowBackground`). No, Cancel or
     * Esc: kept as no -- nothing starts, nothing warns, and Settings' line
     * says that messages arrive only while the app is open, its switch
     * asking again.
     */
    confirmStay(): Promise<boolean> {
        const a = this.#env.android;
        if (!a) return Promise.resolve(false);
        if (this.#asking) return this.#asking;
        this.#asked = true;
        const asking = (async () => {
            const yes = await this.#store.ui.confirm({
                title: t('Stay connected in the background'),
                text: t('another.im will keep a constant connection, so messages arrive while it is closed.'),
                confirm: t('Continue'),
            });
            if (yes) {
                await this.allowBackground();
            } else {
                a.setStay?.('no');
                this.#update();
            }
            return yes;
        })();
        this.#asking = asking;
        void asking.finally(() => {
            if (this.#asking === asking) this.#asking = null;
        });
        return asking;
    }

    /** Resolves once the path is no longer `pending`, or after SETTLE_MS. */
    #settled(): Promise<void> {
        if (this.#assessment.path !== 'pending') return Promise.resolve();
        return new Promise((resolve) => {
            const done = () => {
                off();
                clearTimeout(timer);
                resolve();
            };
            const off = this.subscribe(() => {
                if (this.#assessment.path !== 'pending') done();
            });
            const timer = setTimeout(done, SETTLE_MS);
        });
    }

    /** Re-read what the shell knows (the desktop's settings file). */
    async refresh(): Promise<void> {
        if (this.#env.desktop) {
            this.#desktop = await this.#env.desktop.status().catch(() => null);
        }
        this.#update();
    }

    /** Push on, from a click (the permission prompt needs the gesture), for every account. */
    async enablePush(): Promise<void> {
        await this.#push.enable(this.#active());
        this.#update();
    }

    /** Push off again, from its switch (a browser's "Push through …"). */
    async disablePush(): Promise<void> {
        await this.#push.disable?.();
        this.#update();
    }

    /**
     * Android and the desktop: Settings' Push switch. Off: every account's
     * registration withdrawn, the push app's (or Google's) registration
     * dropped, kept so; staying connected is left as it is, never turned on
     * for it. On: back to the way push goes here (a push app, Google's), the
     * accounts registering again.
     */
    async setPush(on: boolean): Promise<void> {
        if (on) await this.#push.turnOn?.(this.#active());
        else await this.#push.disable?.();
        this.#update();
    }

    /**
     * Android's gms build: Google's push picked, then turned on as any
     * push is (the permission asked, every account registered); or
     * dropped, every registration withdrawn first, the switch left on so a
     * distributor installed later pushes without asking.
     */
    async useGoogle(on: boolean): Promise<void> {
        const a = this.#env.android;
        if (!a?.useGoogle) return;
        if (on) {
            a.useGoogle(true);
            await this.#push.enable(this.#active());
        } else {
            await this.#push.withdraw?.();
            a.useGoogle(false);
        }
        this.#update();
    }

    /**
     * Android: the reader's pick of a UnifiedPush distributor. Google's
     * push, where it was picked, is dropped first (its registrations
     * withdrawn); then push is turned on as from its switch, every account
     * registering with the picked one, which the shell saves (the connector
     * withdraws the registration from the one before).
     */
    async chooseDistributor(id: string): Promise<void> {
        const desktop = this.#env.desktop;
        if (desktop?.chooseDistributor) {
            // Linux: the shell keeps the pick (and leaves the one before);
            // then every account registers through it.
            this.#picking = true;
            try {
                await desktop.chooseDistributor(id);
                this.#update();
                await this.#push.enable(this.#active());
            } finally {
                this.#picking = false;
            }
            this.#update();
            return;
        }
        const a = this.#env.android;
        if (!a?.chooseDistributor) return;
        this.#picking = true;
        try {
            if (a.google?.()?.chosen) {
                await this.#push.withdraw?.();
                a.useGoogle?.(false);
            }
            a.chooseDistributor(id);
            // The build without Google: push through the pick replaces
            // staying connected, once it works (#keepStay).
            if (a.free) this.#dropStay = true;
            this.#update();
            await this.#push.enable(this.#active());
        } finally {
            this.#picking = false;
        }
        this.#update();
    }

    /** Register the failing accounts again. */
    async retryPush(): Promise<void> {
        const failing = this.#assessment.failing.length ? this.#assessment.failing : this.#active();
        await Promise.all(failing.map((acc) => this.#push.register(acc)));
        this.#update();
    }

    /**
     * Android: let the app stay connected in the background. The foreground
     * service first (it is this app's to start), then the system's own
     * exemption dialog when the app is not exempt yet; its answer comes back
     * as a status change when the activity resumes. POST_NOTIFICATIONS is
     * asked for first where it is missing: the service's notice, and every
     * message's, need it.
     */
    async allowBackground(): Promise<void> {
        const a = this.#env.android;
        if (!a) return;
        if (a.free) a.setStay?.('yes');
        if (!a.notificationsAllowed()) await a.requestNotifications();
        a.setService(true);
        this.#update();
        if (!a.status()?.exempt) a.requestExemption();
    }

    /** Android: the "connected" service off again (the exemption is the system's to keep); the build without Google keeps it as no. */
    stopBackground(): void {
        const a = this.#env.android;
        if (a?.free) a.setStay?.('no');
        a?.setService(false);
        this.#update();
    }

    /** Android: the notification permission alone, for a device with push but without it. */
    async allowNotifications(): Promise<boolean> {
        const a = this.#env.android;
        if (!a) return false;
        const ok = await a.requestNotifications();
        this.#update();
        return ok;
    }

    /** Desktop: hide on close, start with the system. */
    async setDesktop(part: Partial<Pick<DesktopBackground, 'hideOnClose' | 'autostart'>>): Promise<void> {
        if (!this.#env.desktop) return;
        this.#desktop = await this.#env.desktop.set(part).catch(() => this.#desktop);
        this.#update();
    }

    /**
     * The accounts that may register: the store's list less those known to
     * be disabled (the account menu's Disconnect). A disabled account never
     * connects, so it never registers; counted, its missing answer read as
     * "being found out" and held the path at `pending` for good, the banner
     * with it. Until the enabled set is read every account counts, as before.
     */
    #active(): string[] {
        const a = this.#accounts;
        return this.#store.state.accounts.filter((acc) => !a.known(acc) || a.enabled(acc));
    }

    #assess(accounts = this.#active()): Assessment {
        return assess({
            platform: this.#env.platform,
            accounts,
            push: this.#push.state,
            pushSupported: this.#env.pushSupported(),
            android: this.#env.android?.status() ?? null,
            desktop: this.#desktop,
            google: this.#env.android?.google?.() ?? null,
            distributors: this.#env.android?.distributors?.() ?? this.#env.desktop?.distributors?.() ?? null,
            free: !!this.#env.android?.free,
            notifications: this.#env.android?.notificationsAllowed(),
            secure: this.#env.secure,
        });
    }

    /**
     * Each listed account's own warning: the rule over that account alone,
     * so this device's reasons (no push here, no permission, a background
     * the system may stop) warn over every account, and a registration's
     * over its own account only. A disabled account is assessed with none,
     * so it warns only for this device's reasons.
     */
    #assessEach(): Map<string, boolean> {
        const active = this.#active();
        return new Map(this.#store.state.accounts.map((acc) => [acc, this.#assess(active.includes(acc) ? [acc] : []).warn]));
    }

    #update(): void {
        let next = this.#assess();
        if (this.#keepStay(next)) next = this.#assess();
        const warns = this.#assessEach();
        if (sameAssessment(next, this.#assessment) && sameWarns(warns, this.#warns)) return;
        this.#assessment = next;
        this.#warns = warns;
        this.#follow(next);
        this.changed();
    }

    /**
     * The build without Google: staying connected follows the push app.
     * Push through a picked one works: the service off. No push app
     * carrying: the service on again where the reader said yes (also
     * where it was on before the answer was kept: taken as yes), the
     * question where never asked once the first-run gate has decided.
     * True where it changed the shell's state, to be assessed again.
     */
    #keepStay(a: Assessment): boolean {
        const env = this.#env.android;
        const bg = a.android;
        if (!a.free || !env || !bg) return false;
        // Push turned off by the reader: staying connected stays as the
        // reader left it, never turned on or asked about for it.
        if (a.pushOff) {
            this.#dropStay = false;
            return false;
        }
        if (this.#dropStay && a.path !== 'pending') {
            this.#dropStay = false;
            if (a.path === 'push' && bg.service) {
                env.setService(false);
                return true;
            }
        }
        if (!noPushApp(a)) return false;
        if (bg.service) {
            if (bg.stay) return false;
            env.setStay?.('yes');
            return true;
        }
        if (bg.stay === 'yes') {
            env.setService(true);
            return true;
        }
        if (!bg.stay && this.#asks && !this.#asked) {
            this.#asked = true;
            void Promise.resolve().then(() => this.confirmStay());
        }
        return false;
    }

    /**
     * The distributor in use changed under the page -- the one in use
     * uninstalled and another settled on, or one installed while the
     * reader was to pick -- and push is on: every account registers with
     * the new one. Not while a pick registers by itself.
     */
    #follow(a: Assessment): void {
        const now = a.distributors?.current ?? '';
        const was = this.#using;
        this.#using = now;
        if (this.#picking || !now || now === was) return;
        const push = this.#push.state;
        if (!push.enabled || push.permission !== 'granted') return;
        void Promise.all(this.#active().map((acc) => this.#push.register(acc)));
    }
}

function sameWarns(a: Map<string, boolean>, b: Map<string, boolean>): boolean {
    if (a.size !== b.size) return false;
    for (const [acc, warn] of a) if (b.get(acc) !== warn) return false;
    return true;
}

function distributorsKey(d: AndroidDistributors | null): string {
    return d ? JSON.stringify(d) : '';
}

function sameAssessment(a: Assessment, b: Assessment): boolean {
    return (
        a.path === b.path &&
        a.pushProblem === b.pushProblem &&
        a.detail === b.detail &&
        (a.distributor ?? '') === (b.distributor ?? '') &&
        a.notifications === b.notifications &&
        a.warn === b.warn &&
        a.failing.join('\n') === b.failing.join('\n') &&
        a.android?.exempt === b.android?.exempt &&
        a.android?.service === b.android?.service &&
        (a.android?.stay ?? '') === (b.android?.stay ?? '') &&
        a.desktop?.hideOnClose === b.desktop?.hideOnClose &&
        a.desktop?.hideOnCloseAvailable === b.desktop?.hideOnCloseAvailable &&
        a.desktop?.hideOnCloseWhere === b.desktop?.hideOnCloseWhere &&
        a.desktop?.autostart === b.desktop?.autostart &&
        a.desktop?.autostartAvailable === b.desktop?.autostartAvailable &&
        a.vendor === b.vendor &&
        a.pushOff === b.pushOff &&
        a.google?.offered === b.google?.offered &&
        a.google?.chosen === b.google?.chosen &&
        distributorsKey(a.distributors) === distributorsKey(b.distributors) &&
        !!a.desktop?.autostartStale === !!b.desktop?.autostartStale
    );
}

// -- the environments --------------------------------------------------------------

/** The page's Delivery, made on first use over the push controller the page has. */
export function deliveryOf(store: Store, env?: DeliveryEnv): Delivery {
    return store.feature('delivery', (s) => {
        const push = s.feature('push', (st) => new Push(st));
        return new Delivery(s, push, env ?? browserDeliveryEnv(() => push));
    });
}

const SEEN_KEY = 'anotherim.delivery.seen';

/** The one-time flag, kept in this browser like the push switch. */
export function seenFlag(storage: Pick<Storage, 'getItem' | 'setItem'> | null = localStorageOrNull()): DeliveryEnv['seen'] {
    let memory = false;
    return {
        get: () => {
            try {
                return memory || storage?.getItem(SEEN_KEY) === '1';
            } catch {
                return memory;
            }
        },
        set: () => {
            memory = true;
            try {
                storage?.setItem(SEEN_KEY, '1');
            } catch {
                // A private window: shown once per visit, then.
            }
        },
    };
}

function localStorageOrNull(): Storage | null {
    try {
        return typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
        return null;
    }
}

/** A browser: Web Push or nothing; the permission is the fix. */
export function browserDeliveryEnv(push: () => PushLike, seen = seenFlag()): DeliveryEnv {
    return {
        platform: 'browser',
        pushSupported: () => push().state.permission !== 'unsupported',
        seen,
        secure: typeof window !== 'undefined' ? window.isSecureContext : true,
    };
}

/**
 * The Android app: the shell's bridge (`android-shell.ts`).
 *
 * What the shell says is read once and then kept: the controller assesses
 * on every change of the store, which is every event the backend sends,
 * and `pushStatus` asks the UnifiedPush connector, which lists the
 * distributors and logs "Found distributor with package name ..." each
 * time -- dozens of lines a second in logcat, in the background too, while
 * a session was reconnecting. Both answers change only through the system's
 * settings, another activity, so they are read again when the activity
 * resumes (`__anotherBackgroundChanged`, which carries the status itself),
 * and the service flag follows the page's own setService at once.
 */
export function androidDeliveryEnv(shell: AndroidShell, seen = seenFlag()): DeliveryEnv {
    const readStatus = (): AndroidBackground | null => {
        try {
            return backgroundOf(JSON.parse(shell.backgroundStatus()));
        } catch {
            return null;
        }
    };
    // The build without Google (MainActivity.buildKind): staying connected is its way without a push app.
    const free = (() => {
        try {
            return shell.buildKind() === 'free';
        } catch {
            return false;
        }
    })();
    let background = readStatus();
    // One pushStatus read for both answers.
    let pushAvailable = false;
    let google: GooglePush | null = null;
    let distributors: AndroidDistributors | null = null;
    const readPush = (answer: () => string) => {
        const said = (() => {
            try {
                return answer();
            } catch {
                return '';
            }
        })();
        pushAvailable = androidPushAvailable({ pushStatus: () => said });
        google = androidGoogle(() => said);
        distributors = androidDistributors(() => said);
    };
    readPush(() => shell.pushStatus());
    const permission = androidNotificationPermission(shell);
    return {
        platform: 'android',
        pushSupported: () => pushAvailable,
        android: {
            status: () => background,
            requestExemption: () => shell.requestBatteryExemption(),
            setService: (on) => {
                shell.setConnectedService(on);
                if (background) background = { ...background, service: on };
            },
            notificationsAllowed: () => permission.permission() === 'granted',
            requestNotifications: async () => (await permission.request()) === 'granted',
            google: () => google,
            useGoogle: (on) => {
                const answer = shell.pushUseGoogle?.(on);
                if (answer !== undefined) readPush(() => answer);
            },
            distributors: () => distributors,
            chooseDistributor: (id) => {
                const answer = shell.pushChooseDistributor?.(id);
                if (answer !== undefined) readPush(() => answer);
            },
            // The shell keeps its list of distributors until something can
            // have changed it (PushRegistration.Cache): a cheap read.
            refresh: () => readPush(() => shell.pushStatus()),
            free,
            setStay: (answer) => {
                shell.setStayConnected?.(answer);
                if (background) background = { ...background, stay: answer };
            },
        },
        seen,
        onChange: (cb) => {
            androidCallbacks().__anotherBackgroundChanged = (s) => {
                background = s && typeof s === 'object' && background ? backgroundOf(s) : readStatus();
                readPush(() => shell.pushStatus());
                cb();
            };
        },
        secure: true,
    };
}

/** The shell's background status as the page keeps it: `stay` only where the shell says `yes` or `no`. */
function backgroundOf(s: unknown): AndroidBackground {
    const o = (s && typeof s === 'object' ? s : {}) as { exempt?: unknown; service?: unknown; stay?: unknown };
    return { exempt: !!o.exempt, service: !!o.service, ...(o.stay === 'yes' || o.stay === 'no' ? { stay: o.stay } : {}) };
}

/** Whether a UnifiedPush distributor is installed, as the shell's `pushStatus` says. */
export function androidPushAvailable(shell: Pick<AndroidShell, 'pushStatus'>): boolean {
    try {
        return !!(JSON.parse(shell.pushStatus()) as { available?: boolean }).available;
    } catch {
        return false;
    }
}

/** Google's push as a pushStatus answer says (`google_offered`, `google`); null where it is not offered. */
export function androidGoogle(status: () => string): GooglePush | null {
    try {
        const s = JSON.parse(status()) as { google_offered?: boolean; google?: boolean };
        return s.google_offered ? { offered: true, chosen: !!s.google } : null;
    } catch {
        return null;
    }
}

/** The distributors as a pushStatus answer lists them; null where it lists none (an older shell, or none installed). */
export function androidDistributors(status: () => string): AndroidDistributors | null {
    try {
        const s = JSON.parse(status()) as {
            distributors?: { id?: string; label?: string; embedded?: boolean }[];
            distributor?: string;
            choose?: boolean;
            suggested?: string;
        };
        const list = (Array.isArray(s.distributors) ? s.distributors : [])
            .filter((x) => x && typeof x.id === 'string' && x.id)
            .map((x) => ({ id: x.id!, label: x.label || x.id!, embedded: !!x.embedded }));
        if (!list.length) return null;
        return { list, current: s.distributor ?? '', choose: !!s.choose, suggested: s.suggested ?? '' };
    } catch {
        return null;
    }
}

/**
 * The distributors as the desktop connector's `unifiedpush_status` lists
 * them (unifiedpush.rs): every `org.unifiedpush.Distributor.*` on the
 * session bus, named by what follows the prefix, the one in use, and
 * whether the reader is to pick (several and none picked before). Null
 * with none listed, or from an older shell.
 */
export function desktopDistributors(status: unknown): AndroidDistributors | null {
    if (!status || typeof status !== 'object') return null;
    const s = status as { distributors?: unknown; distributor?: unknown; choose?: unknown };
    const list = (Array.isArray(s.distributors) ? s.distributors : [])
        .filter((id): id is string => typeof id === 'string' && !!id)
        .map((id) => ({ id, label: id.replace(/^org\.unifiedpush\.Distributor\./, '') || id, embedded: false }));
    if (!list.length) return null;
    return { list, current: typeof s.distributor === 'string' ? s.distributor : '', choose: s.choose === true, suggested: '' };
}

/** The desktop shell: the UnifiedPush connector's word, and the background settings behind two commands. */
export async function desktopDeliveryEnv(push: () => PushLike, seen = seenFlag()): Promise<DeliveryEnv> {
    const { invoke } = await import('@tauri-apps/api/core');
    type Wire = {
        hide_on_close: boolean;
        hide_on_close_available: boolean;
        hide_on_close_where?: string;
        autostart: boolean;
        autostart_available: boolean;
        autostart_stale?: boolean;
        notifications_off?: boolean;
    };
    // The connector's distributors (Linux): read now and again with each
    // registration's answer, so the assessment reads them without waiting.
    let distributors: AndroidDistributors | null = null;
    const readPush = async () => {
        distributors = desktopDistributors(await invoke<unknown>('unifiedpush_status').catch(() => null));
    };
    await readPush();
    const read = (w: Wire): DesktopBackground => ({
        hideOnClose: !!w.hide_on_close,
        hideOnCloseAvailable: !!w.hide_on_close_available,
        hideOnCloseWhere: w.hide_on_close_where === 'tray' || w.hide_on_close_where === 'background' ? w.hide_on_close_where : '',
        autostart: !!w.autostart,
        autostartAvailable: !!w.autostart_available,
        autostartStale: !!w.autostart_stale,
        notificationsOff: !!w.notifications_off,
    });
    return {
        platform: 'desktop',
        pushSupported: () => push().state.permission !== 'unsupported',
        desktop: {
            status: async () => read(await invoke<Wire>('background_status')),
            set: async (part) =>
                read(await invoke<Wire>('background_set', { hideOnClose: part.hideOnClose ?? null, autostart: part.autostart ?? null })),
            distributors: () => distributors,
            chooseDistributor: async (id) => {
                distributors = desktopDistributors(await invoke<unknown>('unifiedpush_choose', { id }));
            },
            refresh: readPush,
        },
        seen,
        secure: true,
    };
}

/**
 * The mock as the Android app's gms build with no distributor (`?gms`, or
 * `?gms=chosen` once Google's push is picked), for the delivery step's
 * choice outside a phone; the WebKit smoke's screens use it. Nothing is
 * asked of any shell: the picks change only this stand-in's answers.
 */
export function mockGmsDeliveryEnv(chosen: boolean, seen = seenFlag()): DeliveryEnv {
    let google: GooglePush = { offered: true, chosen };
    let background: AndroidBackground = { exempt: false, service: false };
    return {
        platform: 'android',
        pushSupported: () => google.chosen,
        android: {
            status: () => background,
            requestExemption: () => (background = { ...background, exempt: true }),
            setService: (on) => (background = { ...background, service: on }),
            notificationsAllowed: () => true,
            requestNotifications: async () => true,
            google: () => google,
            useGoogle: (on) => (google = { offered: true, chosen: on }),
        },
        seen,
        secure: true,
    };
}

/**
 * The mock as the Android app with several UnifiedPush distributors
 * (`?pushapps=ask`: Monocles, ntfy and Sunup, none settled on, the reader
 * asked; `?pushapps=error`: Monocles picked beside ntfy), for the push
 * app's pick and "Choose another push app" outside a phone; the WebKit
 * smoke's screens use it. A pick changes only this stand-in's answers.
 */
export function mockPushAppsDeliveryEnv(mode: 'ask' | 'error'): DeliveryEnv {
    const list: PushApp[] = [
        { id: 'de.monocles.chat', label: 'monocles chat', embedded: true },
        { id: 'io.heckel.ntfy', label: 'ntfy', embedded: false },
        ...(mode === 'ask' ? [{ id: 'org.unifiedpush.distributor.sunup', label: 'Sunup', embedded: false }] : []),
    ];
    let ds: AndroidDistributors =
        mode === 'ask'
            ? { list, current: '', choose: true, suggested: 'io.heckel.ntfy' }
            : { list, current: 'de.monocles.chat', choose: false, suggested: '' };
    let background: AndroidBackground = { exempt: false, service: false };
    return {
        platform: 'android',
        pushSupported: () => true,
        android: {
            status: () => background,
            requestExemption: () => (background = { ...background, exempt: true }),
            setService: (on) => (background = { ...background, service: on }),
            notificationsAllowed: () => true,
            requestNotifications: async () => true,
            distributors: () => ds,
            chooseDistributor: (id) => (ds = { ...ds, current: id, choose: false }),
        },
        seen: { get: () => true, set: () => undefined },
        secure: true,
    };
}

/**
 * The mock as a desktop app (`?autostart`): its background settings, no
 * push, the first-run step taken, for "Start with the system" in Settings
 * outside the desktop app; the WebKit smoke's screens use it. The
 * switch changes only this stand-in's answer.
 */
export function mockDesktopDeliveryEnv(): DeliveryEnv {
    let desktop: DesktopBackground = { hideOnClose: true, hideOnCloseAvailable: true, hideOnCloseWhere: 'tray', autostart: false, autostartAvailable: true };
    return {
        platform: 'desktop',
        pushSupported: () => false,
        desktop: {
            status: async () => desktop,
            set: async (part) => (desktop = { ...desktop, ...part }),
        },
        seen: { get: () => true, set: () => undefined },
        secure: true,
    };
}

/** The environment for where the page runs, as `boot.ts` picks it. */
export async function platformDeliveryEnv(push: () => PushLike): Promise<DeliveryEnv> {
    const android = androidShell();
    if (android) return androidDeliveryEnv(android);
    if (TauriTransport.available()) return desktopDeliveryEnv(push);
    return browserDeliveryEnv(push);
}
