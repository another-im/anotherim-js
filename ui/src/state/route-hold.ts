import type { AccountInfo } from '../protocol/model.js';
import { localGet, localSet } from './local.js';
import type { AppState, Store } from './store.js';
import { Observable, errorText } from './observable.js';
import { t } from '../i18n/index.js';
import { waitsForRoute } from './reason.js';
import { DIRECT, routeKind, routeOf, routesByBrowser, sameRoute, type Route, type RouteKind } from './route.js';

/**
 * Which way an account goes to its server, asked before it connects here for
 * the first time: an account that goes through Tor, I2P or a proxy on the
 * device it came from (a sign-in code's `way`, a backup) must not sign in
 * directly from this one because nobody set the same here.
 *
 * Two parts. `askRoutes` is the question (views/route-sheet.ts draws it), its
 * answer the routes to set, or none. `RouteHold` keeps the accounts that wait
 * for it: disabled in libtacky, so no start and no push connects them, and
 * named in a setting of the installation, which every window reads.
 *
 * The one rule: an account that waits makes no request of any kind, and
 * nothing but the person's answer enables it. It is kept here alone:
 * `waits` is asked by the backend's gate (Backend.routeGate) before anything
 * that goes out without a session leaves the page, whoever sends it, and
 * every enable of the page comes through `enable`, which asks. What cannot be
 * read counts as waiting.
 */

/** Why it is asked: a code or link, a backup that says nothing of routes, one without the proxy's password, or a restore cut off before it was known which accounts had been on. */
export type RouteWhy = 'link' | 'backup' | 'password' | 'off';

export interface RouteAsk {
    acc: string;
    /** How it goes elsewhere: tor, i2p, proxy, another word (not directly, by a way this version does not know), or '' for not known. */
    way: string;
    /** What this device has for it already. */
    route?: Route;
}

/** The question's answer: the routes; 'later' for a No, null when the screen went without an answer. */
export type RouteAnswer = Map<string, Route> | 'later' | null;

/** The choice a way starts the chooser on: its kind; 'choose' (nothing picked) for a word not known here. */
export function startFor(way: string): RouteKind | 'choose' {
    if (way === '') return 'direct';
    return way === 'tor' || way === 'i2p' || way === 'proxy' ? way : 'choose';
}

/** The question on screen until it is answered: a dialog drawn again meanwhile (the page locked over it) asks the same one. */
export function askRoutes(store: Store, why: RouteWhy, items: RouteAsk[]): Promise<RouteAnswer> {
    return new Promise((resolve) => {
        let off = () => {};
        const answer = (a: RouteAnswer) => {
            off();
            resolve(a);
        };
        store.ui.open('account-route', { why, items, answer });
        off = store.ui.subscribe(() => {
            if (!store.ui.state.sheets.some((s) => s.props.answer === answer)) answer(null);
        });
    });
}

/** The installation's setting that names the accounts waiting: JSON `{acc: {why, way, later?}}`. */
export const ROUTE_HOLD = 'route_hold';

interface Held {
    why: RouteWhy;
    way: string;
    /** The backup had it disabled: asked about only when it is enabled. */
    later?: boolean;
}

/** This device's mark over a restore, until its accounts are kept: one cut off in between leaves them disabled with nobody told. No address in it. */
const RESTORING = 'anotherim.restoring';

export function markRestoring(on: boolean): void {
    localSet(RESTORING, on ? '1' : null);
}

/** Whether a proxy's URL has a login's name without its password. */
export function lacksPassword(proxy: string): boolean {
    const at = proxy.lastIndexOf('@');
    if (at < 0) return false;
    const login = proxy.slice(0, at).replace(/^socks5:\/\//i, '');
    const colon = login.indexOf(':');
    return login !== '' && (colon < 0 || colon === login.length - 1);
}

export class RouteHold extends Observable {
    #store: Store;
    #held = new Map<string, Held>();
    /** The setting was read: until then every account waits. */
    #ready = false;
    #loading: Promise<void> | null = null;
    /** The accounts being enabled on the person's answer: let through the gate. */
    #passing = new Set<string>();
    #asking = false;
    /** Asked in this run, and answered Not now. */
    #putOff = new Set<string>();
    /** The setting as last written or read here, and how often this page wrote it. */
    #value = '';
    #saves = 0;

    constructor(store: Store) {
        super();
        this.#store = store;
        store.backend.routeGate = (acc) => this.waits(acc);
        // A message forwarded or sent again is a word without a reply: why nothing came of it.
        store.backend.onKeptBack = (module) => {
            if (module === 'message' || module === 'stickers') store.ui.toast(waitsForRoute(), 5000);
        };
        store.backend.on('account', 'Removed', (a) => this.release(String(a.acc ?? '')));
        // Another window's word: an account asked about there, or answered for.
        store.backend.on('setting', 'Changed', (a) => {
            if (a.acc || a.key !== ROUTE_HOLD) return;
            if (String(a.value ?? '') === this.#value) return;
            // Read, not taken from the event: that may be of a write of ours with another behind it.
            const saves = this.#saves;
            this.#store.api.wire.setting.get<string>({ key: ROUTE_HOLD }).then(
                (value) => {
                    if (this.#saves !== saves) return;
                    this.#held = parse(value);
                    this.#value = String(value ?? '');
                    this.#ready = true;
                    this.changed();
                },
                () => (this.#ready = false),
            ).catch(() => (this.#ready = false));
        });
    }

    /** Whether `acc` is known to wait. */
    held(acc: string): boolean {
        return this.#held.has(acc);
    }

    /** Whether `acc` may not go out yet: it waits, or that could not be read. A promise until it was read. */
    waits(acc: string): boolean | Promise<boolean> {
        if (this.#passing.has(acc)) return false;
        if (this.#ready) return this.#held.has(acc);
        return this.load().then(() => !this.#ready || this.#held.has(acc));
    }

    /** Read which accounts wait. One that fails is read again at the next need. */
    load(): Promise<void> {
        if (this.#ready) return Promise.resolve();
        return (this.#loading ??= this.#read()
            .then(
                () => void (this.#ready = true),
                (err: unknown) => console.warn('anotherim: the accounts waiting for a route could not be read', errorText(err)),
            )
            .finally(() => (this.#loading = null)));
    }

    async #read(): Promise<void> {
        const { api } = this.#store;
        const value = await api.wire.setting.get<string>({ key: ROUTE_HOLD });
        this.#value = String(value ?? '');
        for (const [acc, h] of parse(value)) if (!this.#held.has(acc)) this.#held.set(acc, h);
        if (!localGet(RESTORING)) return;
        // A restore whose reply no page read: which accounts had been on is not known, so nothing connects unasked.
        const on = await api.accountListEnabled();
        const all = await api.accountList();
        for (const acc of all) if (!on.includes(acc) && !this.#held.has(acc)) this.#held.set(acc, { why: 'off', way: '' });
        if (!all.length) return;
        this.#save();
        markRestoring(false);
    }

    /** The start's part, the main window's: what an earlier run left unanswered is asked once the accounts are known. */
    install(): void {
        const go = async () => {
            await this.load();
            if (!this.#ready) return;
            // Cut off between its enable and the end of its wait: answered for.
            const on = await this.#store.api.accountListEnabled().catch(() => []);
            for (const acc of on) this.release(acc);
            await this.askWaiting();
        };
        // After a restore that was cut off, its accounts may come a moment later.
        const ready = (s: AppState) => s.accountsKnown && !s.storageBlocked && (s.accounts.length > 0 || !localGet(RESTORING));
        if (ready(this.#store.state)) return void go();
        const off = this.#store.subscribe((s) => {
            if (!ready(s)) return;
            off();
            void go();
        });
    }

    /**
     * The accounts a restore brought, all of them disabled (`storage import
     * -enable 0`), `enabled` those the backup had enabled: each of these
     * connected again where the backup says how it went, kept for the
     * question else. One the backup had disabled is asked about when it is
     * enabled; one that waited in the backup itself waits on.
     *
     * A backup of before libtacky 1.5 says nothing of routes. One of 1.5
     * names a route, the sign-in protocol chosen or the sign-in pin, which
     * every account that has connected has: none of them on any account
     * means the backup does not say.
     */
    async restored(accounts: readonly string[], enabled: readonly string[]): Promise<void> {
        // What the backup's own installation left waiting came with its settings.
        this.#ready = false;
        await this.load();
        const later = (acc: string) => (enabled.includes(acc) ? {} : { later: true });
        const fresh = accounts.filter((acc) => (this.#held.get(acc)?.why ?? 'off') === 'off');
        for (const acc of fresh) this.#held.set(acc, { why: 'backup', way: '', ...later(acc) });
        this.#save();
        this.#ready = true;
        markRestoring(false);
        const rows = new Map<string, Partial<AccountInfo>>();
        // One that does not read says nothing: it waits.
        for (const acc of fresh) await this.#store.api.accountGet(acc).then((row) => rows.set(acc, row), () => undefined);
        const says = [...rows.values()].some((r) => routeKind(routeOf(r)) !== 'direct' || !!r.sasl_floor || r.sasl2_used === true || r.sasl2 === false);
        const go: string[] = [];
        for (const [acc, row] of says ? rows : []) {
            const kind = routeKind(routeOf(row));
            // A browser tab dials for itself, past any route of the account's.
            if (kind !== 'direct' && routesByBrowser()) this.#held.set(acc, { why: 'link', way: kind, ...later(acc) });
            else if (kind === 'proxy' && lacksPassword(routeOf(row).proxy)) this.#held.set(acc, { why: 'password', way: kind, ...later(acc) });
            else go.push(acc);
        }
        for (const acc of go) {
            if (enabled.includes(acc)) this.answered(acc);
            else this.release(acc);
        }
        this.#save();
        this.changed();
        void this.askWaiting();
    }

    /** The restore's reply was lost, its accounts are here: every one is kept, and asked about. */
    async cutOff(): Promise<void> {
        this.#ready = false;
        await this.load();
        this.changed();
        void this.askWaiting();
    }

    /** Hold one account, disabled or about to be made so, for its question. */
    async hold(acc: string, why: RouteWhy, way: string): Promise<void> {
        await this.load();
        // Written over what was not read, the others would wait no more.
        if (!this.#ready) throw new Error(t('Could not check how this account connects. Try again.'));
        this.#held.set(acc, { why, way });
        this.#save();
        this.changed();
    }

    /** `acc` waits no more: it is gone, or its question fell away. */
    release(acc: string): void {
        if (!this.#ready) return void this.load().then(() => this.#ready && this.release(acc));
        if (!this.#held.delete(acc)) return;
        this.#save();
        this.changed();
    }

    /** The person said how `acc` connects, its route set: enabled, and only then no longer kept as waiting. */
    answered(acc: string): void {
        this.#passing.add(acc);
        try {
            this.#store.api.accountEnable(acc);
        } finally {
            this.#passing.delete(acc);
        }
        this.release(acc);
    }

    /** Enable an account, which connects it: the one way for the whole page. One that waits is asked about first. */
    async enable(acc: string): Promise<void> {
        // At once where it was read, so a Disable pressed after it comes after it.
        if (!this.#ready) await this.load();
        if (!this.#ready) this.#store.ui.toast(t('Could not check how this account connects. Try again.'), 5000);
        else if (this.#held.has(acc)) await this.#ask([acc]);
        else this.answered(acc);
    }

    /** What `acc`'s question says, for a code or a password given for an account that waits. */
    asks(acc: string): { why: RouteWhy; way: string } {
        const h = this.#held.get(acc);
        return { why: h?.why ?? 'backup', way: h?.way ?? '' };
    }

    /** Ask about every account that waits and was not put off in this run, one question for each reason. */
    async askWaiting(): Promise<void> {
        const waiting = (why: RouteWhy) => [...this.#held].filter(([acc, h]) => h.why === why && !h.later && !this.#putOff.has(acc)).map(([acc]) => acc);
        for (const why of ['backup', 'off', 'password'] as const) await this.#ask(waiting(why));
        for (const acc of waiting('link')) await this.#ask([acc]);
    }

    async #ask(accs: string[]): Promise<void> {
        if (!accs.length || this.#asking) return;
        this.#asking = true;
        try {
            // One that is gone (its add never came through) waits for nothing.
            const here = await this.#store.api.accountList();
            for (const acc of accs) if (!here.includes(acc)) this.release(acc);
            const items: RouteAsk[] = [];
            for (const acc of accs) if (this.#held.has(acc)) items.push({ acc, way: this.#held.get(acc)!.way, route: routeOf(await this.#store.api.accountGet(acc)) });
            if (!items.length) return;
            const answer = await askRoutes(this.#store, this.#held.get(items[0]!.acc)?.why ?? 'backup', items);
            if (!answer) return;
            if (answer === 'later') {
                // For this run: accounts left off are asked about again at the next start.
                for (const { acc } of items) this.#putOff.add(acc);
                return;
            }
            for (const { acc, route } of items) {
                const to = answer.get(acc) ?? DIRECT;
                // Refused: it waits on, and is asked about at the next Enable.
                if (!routesByBrowser() && !sameRoute(to, route ?? DIRECT)) await this.#store.api.accountSetRoute(acc, to);
                this.answered(acc);
            }
        } catch (err) {
            this.#store.ui.toast(errorText(err), 5000);
        } finally {
            this.#asking = false;
            this.changed();
        }
    }

    #save(): void {
        const value = this.#held.size ? JSON.stringify(Object.fromEntries(this.#held)) : '';
        this.#value = value;
        this.#saves += 1;
        this.#store.api.wire.setting.set({ key: ROUTE_HOLD, value });
    }
}

/** The setting's value; throws for one that is not one. */
function parse(text: unknown): Map<string, Held> {
    return new Map(Object.entries(JSON.parse(String(text || '{}')) as Record<string, Held>));
}

export function routeHold(store: Store): RouteHold {
    return store.feature('route-hold', (s) => new RouteHold(s));
}
