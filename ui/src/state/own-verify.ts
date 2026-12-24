import { t } from '../i18n/index.js';
import type { JsonValue } from '../protocol/frames.js';
import type { OmemoTrust, VerifySession } from '../protocol/generated/api.js';
import { wireBool } from '../protocol/coerce.js';
import { onStoreOpen, type Store } from './store.js';
import { Observable } from './observable.js';
import { refusedAs } from './reason.js';
import { PromptQueue } from './prompt-queue.js';
import { dropAccount, onAccountRemoved } from './per-account.js';

/** Where a verification stands (`VerifySession.state`). */
export type VerifyState = 'waiting' | 'ready' | 'manual' | 'done' | 'cancelled';

/** A row of `verify undecided`: the trust list's, and whether that device is online now. */
export type VerifyUndecided = OmemoTrust & { online: boolean };

/** A session as kept here (libtacky's `VerifySession`): with its account, its state one of ours. */
export type OwnSession = Omit<VerifySession, 'state'> & { acc: string; state: VerifyState };

/** A device of ours to offer Verify for, as `omemo <NewDevice>` told it. */
export interface OwnOffer {
    device: number;
    fingerprint: string;
    label: string;
}

/**
 * What the window shows: a session (`sid`), a new device of ours with
 * Verify and Decline (`offer`), or (neither) the account's devices to pick
 * one from.
 */
export interface VerifyWindow {
    acc: string;
    sid?: string;
    offer?: OwnOffer;
}

/** One window's identity in the queue. */
function windowKey(w: VerifyWindow): string {
    if (w.sid) return `s ${w.sid}`;
    if (w.offer) return `o ${w.acc} ${w.offer.device}`;
    return `p ${w.acc}`;
}

const STATES: readonly VerifyState[] = ['waiting', 'ready', 'manual', 'done', 'cancelled'];
const LIVE: readonly VerifyState[] = ['waiting', 'ready', 'manual'];

/** A trust that settles a device of ours: no offer for it any more. */
const decided = (trust: unknown): boolean => trust === 'trusted' || trust === 'untrusted';

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => String(x ?? '')) : []);

/** A `VerifySession` from the wire, every field read defensively. */
export function sessionFrom(acc: string, raw: unknown): OwnSession {
    const r = (raw ?? {}) as Record<string, unknown>;
    const state = String(r.state ?? '') as VerifyState;
    return {
        acc,
        sid: String(r.sid ?? ''),
        device: Number(r.device) || 0,
        label: String(r.label ?? ''),
        resource: String(r.resource ?? ''),
        role: String(r.role ?? ''),
        state: STATES.includes(state) ? state : 'waiting',
        emoji: strs(r.emoji),
        names: strs(r.names),
        fingerprint: String(r.fingerprint ?? ''),
        own_fingerprint: String(r.own_fingerprint ?? ''),
        own_device: Number(r.own_device) || 0,
        uri: String(r.uri ?? ''),
        confirmed: wireBool(r.confirmed),
        peer_confirmed: wireBool(r.peer_confirmed),
        mutual: wireBool(r.mutual),
        reason: String(r.reason ?? ''),
        by: String(r.by ?? ''),
    };
}

/** A row of `verify undecided` or <Undecided>, its id and `online` read defensively (an older event named ids alone). */
function undecidedRow(raw: unknown): VerifyUndecided {
    if (!raw || typeof raw !== 'object') return { device: Number(raw) || 0, active: true, online: true };
    const o = raw as OmemoTrust;
    return { ...o, device: Number(o.device) || 0, online: wireBool(o.online) };
}

/** Whether the session still runs (closing its window cancels it). */
export function sessionLive(s: Pick<OwnSession, 'state'>): boolean {
    return LIVE.includes(s.state);
}

/** Why a session ended, in the user's words. */
export function verifyEndText(s: Pick<VerifySession, 'reason' | 'by'>): string {
    switch (s.reason) {
        case 'mismatch':
            return t("They didn't match");
        case 'timeout':
            return t("The other device didn't answer");
        case 'peer':
            return t('Cancelled on the other device');
        case 'user':
            if (s.by === 'peer') return t('Cancelled on the other device');
            return t('Verification failed');
        default:
            return t('Verification failed');
    }
}

/** A scan's refusal in words, by libtacky's code. */
export function scanErrorText(err: unknown): string {
    if (refusedAs(err, { code: /^(VERIFY|OMEMO) BAD_URI$/, text: /\bBAD_URI\b/ })) return t('This code is from another verification');
    if (refusedAs(err, { code: /^VERIFY KEY_MISMATCH$/, text: /\bKEY_MISMATCH\b/ })) return t("The code's key is not this device's");
    return t('Verification failed');
}

/**
 * The verification of the account's own devices (libtacky's `verify`,
 * docs/protocol/verify-0.md), heard from the start (`onStoreOpen`):
 *
 * - the reminder: per account, the own devices `verify <Undecided>` named
 *   (seen online and still undecided here), less those put away with ✕
 *   (`dismiss`), decided since or gone offline (read again from `verify
 *   undecided` on the own JID's trust events and presence). A later
 *   `<Undecided>` naming a put-away device brings it back: it came online
 *   again;
 * - the sessions, by `verify <Session>`, and the window (`window`): the one
 *   the user started, or a responder's, which opens by itself, one at a
 *   time (a queue);
 * - a new device of ours (`omemo <NewDevice>` with `own`, `offer`): the
 *   same window, with Verify and Decline. It is the one prompt a device
 *   of ours gets: Verify starts the session in that window, and a session
 *   of the same device (the other device pressed Verify, a glare given
 *   way to) takes that window's place rather than waiting behind it;
 * - Verify (`verify`): one device starts at once, several are listed
 *   first.
 */
export class OwnVerify extends Observable {
    #store: Store;
    /** acc -> devices an <Undecided> named and nothing took away since. */
    #named = new Map<string, Set<number>>();
    /** acc -> devices put away with ✕. */
    #dismissed = new Map<string, Set<number>>();
    /** acc -> the last `verify undecided`. */
    #rows = new Map<string, VerifyUndecided[]>();
    #reading = new Set<string>();
    #again = new Set<string>();
    /** sid -> session. */
    #sessions = new Map<string, OwnSession>();
    #window: VerifyWindow | null = null;
    #queue = new PromptQueue<VerifyWindow>((a, b) => windowKey(a) === windowKey(b));
    #starting = false;
    #scanError = '';

    constructor(store: Store) {
        super();
        this.#store = store;
        const backend = store.backend;
        backend.on('verify', 'Undecided', (a) => this.#undecided(String(a.acc ?? ''), a.devices));
        backend.on('verify', 'Session', (a) => this.#session(String(a.acc ?? ''), a));
        const own = (a: Record<string, unknown>) => {
            const acc = String(a.acc ?? '');
            const jid = String(a.jid ?? '').split('/')[0]!;
            if (acc && jid === acc && this.#named.get(acc)?.size) this.refresh(acc);
        };
        backend.on('omemo', 'TrustChanged', own);
        backend.on('omemo', 'TrustList', own);
        backend.on('presence', 'Changed', own);
        // A device of ours decided elsewhere (trusted or refused): its offer goes unasked.
        backend.on('omemo', 'TrustChanged', (a) => {
            const acc = String(a.acc ?? '');
            if (String(a.jid ?? '').split('/')[0] !== acc) return;
            if (decided(a.state)) this.#dropOffers(acc, [Number(a.device) || 0]);
        });
        backend.on('omemo', 'TrustList', (a) => {
            const acc = String(a.acc ?? '');
            if (String(a.jid ?? '').split('/')[0] !== acc || !Array.isArray(a.trustList)) return;
            const rows = a.trustList as Array<Record<string, unknown>>;
            this.#dropOffers(acc, rows.filter((r) => r && decided(r.trust)).map((r) => Number(r.device) || 0));
        });
        onAccountRemoved(backend, (gone) => {
            let any = dropAccount(gone, this.#named, this.#dismissed, this.#rows, this.#reading, this.#again);
            for (const [sid, s] of this.#sessions) if (s.acc === gone) any = this.#sessions.delete(sid) || any;
            any = this.#queue.drop((w) => w.acc === gone) || any;
            if (this.#window?.acc === gone) {
                this.#window = null;
                this.#next();
                any = true;
            }
            if (any) this.changed();
        });
    }

    // -- the reminder ----------------------------------------------------------

    /** The devices to remind of on `acc`, as `verify undecided` words them (a row with the id alone until it answered). */
    devices(acc: string): VerifyUndecided[] {
        const named = this.#named.get(acc);
        if (!named?.size) return [];
        const off = this.#dismissed.get(acc);
        const rows = this.#rows.get(acc) ?? [];
        const out: VerifyUndecided[] = [];
        for (const device of named) {
            if (off?.has(device)) continue;
            out.push(rows.find((r) => r.device === device) ?? { device, active: true, online: true });
        }
        return out;
    }

    /** The accounts with a device to remind of, in the order they were first told. */
    get accounts(): string[] {
        return [...this.#named.keys()].filter((acc) => this.devices(acc).length > 0);
    }

    /** ✕: the account's devices shown are put away until each comes online again. */
    dismiss(acc: string): void {
        const shown = this.devices(acc);
        if (!shown.length) return;
        let off = this.#dismissed.get(acc);
        if (!off) this.#dismissed.set(acc, (off = new Set()));
        for (const d of shown) off.add(d.device);
        this.changed();
    }

    /** Read `verify undecided` again: a device decided or gone offline is no longer reminded of. */
    refresh(acc: string): void {
        if (!acc) return;
        if (this.#reading.has(acc)) {
            this.#again.add(acc);
            return;
        }
        this.#reading.add(acc);
        this.#store.api.wire.verify.undecided<JsonValue>({ acc }).then(
            (list) => {
                this.#reading.delete(acc);
                const rows = (Array.isArray(list) ? list : []).map((r) => undecidedRow(r));
                this.#rows.set(acc, rows);
                const named = this.#named.get(acc);
                if (named) {
                    for (const device of [...named]) {
                        const row = rows.find((r) => r.device === device);
                        if (!row || !row.online) named.delete(device);
                    }
                }
                this.changed();
                if (this.#again.delete(acc)) this.refresh(acc);
            },
            () => {
                this.#reading.delete(acc);
                this.#again.delete(acc);
            },
        );
    }

    #undecided(acc: string, raw: unknown): void {
        if (!acc || !Array.isArray(raw)) return;
        const told = raw.map((d) => undecidedRow(d)).filter((d) => d.device > 0);
        const ids = told.map((d) => d.device);
        if (!ids.length) return;
        // The event's rows are `verify undecided`'s: shown at once, the read below brings the rest.
        const rows = (this.#rows.get(acc) ?? []).filter((r) => !ids.includes(r.device));
        this.#rows.set(acc, [...rows, ...told]);
        let named = this.#named.get(acc);
        if (!named) this.#named.set(acc, (named = new Set()));
        const off = this.#dismissed.get(acc);
        for (const d of ids) {
            named.add(d);
            // It came online again: put away no longer.
            off?.delete(d);
        }
        this.changed();
        this.refresh(acc);
    }

    // -- the sessions ----------------------------------------------------------

    /** A session by sid. */
    session(sid: string): OwnSession | null {
        return this.#sessions.get(sid) ?? null;
    }

    /** What the window shows, null for no window. */
    get window(): VerifyWindow | null {
        return this.#window;
    }

    /** A Start under way (the pick page's rows wait). */
    get starting(): boolean {
        return this.#starting;
    }

    /** Why the last scan was refused, '' for none. */
    get scanError(): string {
        return this.#scanError;
    }

    /** Verify on the reminder: one device starts at once, several are listed first. */
    verify(acc: string): void {
        const list = this.devices(acc);
        if (list.length === 1) {
            void this.start(acc, list[0]!.device);
            return;
        }
        this.#show({ acc });
    }

    /** `verify start` with one own device, and its window. */
    async start(acc: string, device: number): Promise<OwnSession | null> {
        if (this.#starting) return null;
        this.#starting = true;
        this.changed();
        try {
            const raw = await this.#store.api.wire.verify.start<JsonValue>({ acc, device });
            const s = this.#put(sessionFrom(acc, raw));
            this.#show({ acc, sid: s.sid });
            return s;
        } catch {
            this.#store.ui.toast(t('Verification failed'));
            return null;
        } finally {
            this.#starting = false;
            this.changed();
        }
    }

    /**
     * A new device of ours (`omemo <NewDevice>` with `own`): the window
     * with Verify and Decline, unless a session with it runs already.
     */
    offer(acc: string, device: number, fingerprint = ''): void {
        if (!acc || !device) return;
        // A session with it runs, or its window (ended) is still up: nothing more to ask.
        if (this.#liveWith(acc, device)) return;
        if (this.#window?.sid && this.#window.acc === acc && this.#deviceOf(this.#window) === device) return;
        const row = this.row(acc, device);
        this.#show({ acc, offer: { device, fingerprint: fingerprint || row?.fingerprint || '', label: row?.label ?? '' } });
        // Its name, when `verify undecided` has one.
        if (!row) this.refresh(acc);
    }

    /** A device of ours as the last `verify undecided` words it, null when it named none. */
    row(acc: string, device: number): VerifyUndecided | null {
        return this.#rows.get(acc)?.find((r) => r.device === device) ?? null;
    }

    /** Decline on the window's offer: the device is refused (nothing is encrypted to it). */
    decline(): void {
        const w = this.#window;
        if (!w?.offer) return;
        this.#store.api.omemoTrust(w.acc, w.acc, w.offer.device, 'untrusted', false);
        this.#window = null;
        this.#next();
        this.changed();
    }

    /** They match. */
    confirm(): void {
        const s = this.#current();
        if (!s || !sessionLive(s)) return;
        this.#answer(s.acc, this.#store.api.wire.verify.confirm<JsonValue>({ acc: s.acc, sid: s.sid }));
    }

    /** They don't match. */
    mismatch(): void {
        const s = this.#current();
        if (!s || !sessionLive(s)) return;
        this.#answer(s.acc, this.#store.api.wire.verify.cancel<JsonValue>({ acc: s.acc, sid: s.sid, reason: 'mismatch' }));
    }

    /** A code read off the other device (or pasted): `verify scan`; false and `scanError` when refused. */
    async scan(uri: string): Promise<boolean> {
        const s = this.#current();
        if (!s || !uri.trim()) return false;
        this.#scanError = '';
        this.changed();
        try {
            const raw = await this.#store.api.wire.verify.scan<JsonValue>({ acc: s.acc, sid: s.sid, uri: uri.trim() });
            if (raw && typeof raw === 'object') this.#put(sessionFrom(s.acc, raw));
            this.changed();
            return true;
        } catch (err) {
            this.#scanError = scanErrorText(err);
            this.changed();
            return false;
        }
    }

    /** The window closed (✕, Esc, Done, Close): a running session is cancelled. */
    close(): void {
        const w = this.#window;
        if (!w) return;
        const s = w.sid ? this.#sessions.get(w.sid) : undefined;
        if (s && sessionLive(s)) this.#answer(s.acc, this.#store.api.wire.verify.cancel<JsonValue>({ acc: s.acc, sid: s.sid, reason: 'user' }));
        this.#window = null;
        this.#scanError = '';
        this.#next();
        this.changed();
    }

    #current(): OwnSession | null {
        const sid = this.#window?.sid;
        return sid ? (this.#sessions.get(sid) ?? null) : null;
    }

    /** A session with that device of ours still runs. */
    #liveWith(acc: string, device: number): boolean {
        for (const s of this.#sessions.values()) if (s.acc === acc && s.device === device && sessionLive(s)) return true;
        return false;
    }

    /** The device of ours a window is about, 0 for the pick page. */
    #deviceOf(w: VerifyWindow): number {
        if (w.offer) return w.offer.device;
        return w.sid ? (this.#sessions.get(w.sid)?.device ?? 0) : 0;
    }

    /** The offers of these devices go, shown or waiting. */
    #dropOffers(acc: string, devices: number[]): void {
        if (!devices.length) return;
        const gone = (w: VerifyWindow) => !!w.offer && w.acc === acc && devices.includes(w.offer.device);
        let any = this.#queue.drop(gone);
        if (this.#window && gone(this.#window)) {
            this.#window = null;
            this.#next();
            any = true;
        }
        if (any) this.changed();
    }

    /** A session's answer to confirm or cancel: kept, as its <Session> would be. */
    #answer(acc: string, sent: Promise<JsonValue>): void {
        sent.then(
            (raw) => {
                if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
                    this.#put(sessionFrom(acc, raw));
                    this.changed();
                }
            },
            () => undefined,
        );
    }

    #put(s: OwnSession): OwnSession {
        this.#sessions.set(s.sid, s);
        if (s.state === 'done') {
            // Decided now: the reminder lets it go without waiting for the trust events.
            this.#named.get(s.acc)?.delete(s.device);
            this.#queue.drop((w) => !!w.offer && w.acc === s.acc && w.offer.device === s.device);
        }
        return s;
    }

    #session(acc: string, raw: Record<string, unknown>): void {
        if (!acc) return;
        const s = sessionFrom(acc, raw);
        if (!s.sid) return;
        const known = this.#sessions.has(s.sid);
        this.#put(s);
        // Both pressed Verify and the other device's request stands: this window makes room for it.
        if (this.#window?.sid === s.sid && s.state === 'cancelled' && s.reason === 'conflict') {
            this.#window = null;
            this.#next();
        }
        // A responder's first word opens its window, on whatever screen.
        if (!known && s.role === 'responder' && (s.state === 'waiting' || s.state === 'ready')) this.#show({ acc, sid: s.sid });
        this.changed();
    }

    #show(w: VerifyWindow): void {
        const cur = this.#window;
        const device = this.#deviceOf(w);
        if (cur && windowKey(cur) !== windowKey(w)) {
            // The same device of ours (its offer, a manual session the other
            // device's request replaced): this window turns into the new one.
            const same = device > 0 && cur.acc === w.acc && this.#deviceOf(cur) === device;
            // Another window is up: a responder's (or an offer) waits its turn; the user's own pick replaces a pick page.
            if (!same && (w.sid || w.offer) && (cur.sid || cur.offer)) {
                this.#queue.offer(w);
                this.changed();
                return;
            }
            // A session of the same device still running here gives way: cancelled, as closing it would.
            const old = same && cur.sid ? this.#sessions.get(cur.sid) : undefined;
            if (old && sessionLive(old)) this.#answer(old.acc, this.#store.api.wire.verify.cancel<JsonValue>({ acc: old.acc, sid: old.sid, reason: 'user' }));
        }
        // Nothing else about this device waits behind it.
        if (device > 0) this.#queue.drop((q) => q.acc === w.acc && windowKey(q) !== windowKey(w) && this.#deviceOf(q) === device);
        this.#window = w;
        this.#scanError = '';
        this.changed();
    }

    /** The next window waiting: a session still running, or an offer with no session since. */
    #next(): void {
        while (this.#queue.pending) {
            const w = this.#queue.pending;
            this.#queue.shift();
            const s = w.sid ? this.#sessions.get(w.sid) : undefined;
            if ((s && sessionLive(s)) || (w.offer && !this.#liveWith(w.acc, w.offer.device))) {
                this.#window = w;
                return;
            }
        }
    }
}

export function ownVerify(store: Store): OwnVerify {
    return store.feature('own-verify', (s) => new OwnVerify(s));
}

// The reminder and a responder's window are heard from the start.
onStoreOpen((store) => void ownVerify(store));
