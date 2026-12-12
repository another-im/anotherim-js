import { t } from '../i18n/index.js';
import type { JsonValue } from '../protocol/frames.js';
import type { OmemoTrust } from '../protocol/generated/api.js';
import { wireBool } from '../protocol/coerce.js';
import { onStoreOpen, type Store } from './store.js';
import { Observable } from './observable.js';
import { PromptQueue } from './prompt-queue.js';
import { dropAccount, onAccountRemoved } from './per-account.js';

/*
 * The hand-written shape of libtacky 1.3.11's `verify` module
 * (docs/protocol/verify-0.md, the design's B.6) until the generated API
 * carries it.
 */

/** Where a verification stands. */
export type VerifyState = 'waiting' | 'ready' | 'manual' | 'done' | 'cancelled';

/** One verification with another device of the account (`VerifySession`). */
export interface VerifySession {
    sid: string;
    /** The other device's OMEMO id. */
    device: number;
    label: string;
    resource: string;
    role: 'initiator' | 'responder' | string;
    state: VerifyState;
    /** Eight emoji, empty until `ready`. */
    emoji: string[];
    /** Their English names, in the same order. */
    names: string[];
    /** The other device's key as pinned here. */
    fingerprint: string;
    own_fingerprint: string;
    own_device: number;
    /** The code to show, "" for none. */
    uri: string;
    confirmed: boolean;
    peer_confirmed: boolean;
    mutual: boolean;
    /** '' | user | peer | mismatch | timeout | error | conflict */
    reason: string;
    /** self | peer | '' */
    by: string;
}

/** A row of `verify undecided`: the trust list's, and whether that device is online now. */
export type VerifyUndecided = OmemoTrust & { online: boolean };

/** A session as kept here: with its account. */
export type OwnSession = VerifySession & { acc: string };

/** What the window shows: a session, or (no `sid`) the account's devices to pick one from. */
export interface VerifyWindow {
    acc: string;
    sid?: string;
}

const STATES: readonly VerifyState[] = ['waiting', 'ready', 'manual', 'done', 'cancelled'];
const LIVE: readonly VerifyState[] = ['waiting', 'ready', 'manual'];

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

/** Whether the session still runs (closing its window cancels it). */
export function sessionLive(s: Pick<VerifySession, 'state'>): boolean {
    return LIVE.includes(s.state);
}

/** Why a session ended, in the user's words. */
export function verifyEndText(s: Pick<VerifySession, 'reason' | 'by'>): string {
    switch (s.reason) {
        case 'mismatch':
            return t("The emoji didn't match");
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
    const text = err instanceof Error ? err.message : String(err ?? '');
    if (/\bBAD_URI\b/.test(text)) return t('This code is from another verification');
    if (/\bKEY_MISMATCH\b/.test(text)) return t("The code's key is not this device's");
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
    #queue = new PromptQueue<VerifyWindow>((a, b) => a.sid === b.sid);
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
        this.#store.backend.request<JsonValue>('verify', 'undecided', { acc }).then(
            (list) => {
                this.#reading.delete(acc);
                const rows = (Array.isArray(list) ? list : []).map((r) => {
                    const o = (r ?? {}) as Record<string, unknown>;
                    return { ...(o as unknown as OmemoTrust), device: Number(o.device) || 0, online: wireBool(o.online) } as VerifyUndecided;
                });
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
        const ids = raw
            .map((d) => (d && typeof d === 'object' ? Number((d as Record<string, unknown>).device) : Number(d)) || 0)
            .filter((d) => d > 0);
        if (!ids.length) return;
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
            const raw = await this.#store.backend.request<JsonValue>('verify', 'start', { acc, device });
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

    /** They match. */
    confirm(): void {
        const s = this.#current();
        if (!s || !sessionLive(s)) return;
        this.#request('confirm', { acc: s.acc, sid: s.sid });
    }

    /** They don't match. */
    mismatch(): void {
        const s = this.#current();
        if (!s || !sessionLive(s)) return;
        this.#request('cancel', { acc: s.acc, sid: s.sid, reason: 'mismatch' });
    }

    /** A code read off the other device (or pasted): `verify scan`; false and `scanError` when refused. */
    async scan(uri: string): Promise<boolean> {
        const s = this.#current();
        if (!s || !uri.trim()) return false;
        this.#scanError = '';
        this.changed();
        try {
            const raw = await this.#store.backend.request<JsonValue>('verify', 'scan', { acc: s.acc, sid: s.sid, uri: uri.trim() });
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
        if (s && sessionLive(s)) this.#request('cancel', { acc: s.acc, sid: s.sid, reason: 'user' });
        this.#window = null;
        this.#scanError = '';
        this.#next();
        this.changed();
    }

    #current(): OwnSession | null {
        const sid = this.#window?.sid;
        return sid ? (this.#sessions.get(sid) ?? null) : null;
    }

    #request(method: string, args: Record<string, JsonValue>): void {
        this.#store.backend.request<JsonValue>('verify', method, args).then(
            (raw) => {
                if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
                    this.#put(sessionFrom(String(args.acc), raw));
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
        }
        return s;
    }

    #session(acc: string, raw: Record<string, unknown>): void {
        if (!acc) return;
        const s = sessionFrom(acc, raw);
        if (!s.sid) return;
        const known = this.#sessions.has(s.sid);
        this.#put(s);
        // A responder's first word opens its window, on whatever screen.
        if (!known && s.role === 'responder' && (s.state === 'waiting' || s.state === 'ready')) this.#show({ acc, sid: s.sid });
        this.changed();
    }

    #show(w: VerifyWindow): void {
        if (this.#window && this.#window.sid !== w.sid) {
            // Another window is up: a responder's waits its turn; the user's own pick replaces a pick page.
            if (w.sid && this.#window.sid) {
                this.#queue.offer(w);
                return;
            }
        }
        this.#window = w;
        this.#scanError = '';
        this.changed();
    }

    /** The next responder's window, if its session still runs. */
    #next(): void {
        while (this.#queue.pending) {
            const w = this.#queue.pending;
            this.#queue.shift();
            const s = w.sid ? this.#sessions.get(w.sid) : undefined;
            if (s && sessionLive(s)) {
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
