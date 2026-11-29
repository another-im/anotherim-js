import { t } from '../i18n/index.js';
import type { HistoryDevice, HistoryStatus } from '../protocol/generated/api.js';
import { onStoreOpen, type Store } from './store.js';
import { Observable } from './observable.js';
import { accChatKey, dropAccount, onAccountRemoved } from './per-account.js';
import { confirmOwner, type OwnerCheck } from './owner-check.js';
import type { PresenceAnswer } from './android-shell.js';

/** libtacky's per-account setting: "0" off; unset, "1" (and "auto") on. */
const KEY = 'history_sync';
/** The setting of the 1.3.0 release candidates, read while `history_sync` is unset; never written again. */
const OLD_KEY = 'history_relay';

/** A chat is asked for again at the earliest after this long (a chat opened over and over). */
const CHAT_ASK_MS = 60_000;

/** A verified device of the account that asks to fetch this one's encrypted history (`history <Asked>`). */
export interface HistoryAsk {
    acc: string;
    device: number;
    /** The name that device gave itself, '' for none. */
    label: string;
    fingerprint: string;
}

/**
 * The account page's one line about it, null for none (off, not read yet,
 * no other device):
 * - `verify`: no other device is verified, so nothing is asked of anyone;
 * - `waiting`: a device was asked and its user has not said yes;
 * - `fetching`: a device's whole history is being pulled, `done` of `total` chats (0 of 0 before they are listed);
 * - `current`: nothing is waited for.
 */
export type HistoryLine =
    | { kind: 'verify' }
    | { kind: 'waiting'; device: number; label: string }
    | { kind: 'fetching'; done: number; total: number }
    | { kind: 'current' };

/** A device as a person knows it: the name it gave itself, else its number. */
export function historyDeviceName(label: string, device: number): string {
    return label || t('Device {id}', { id: device });
}

/** A key's first group of eight, the short form the app shows a fingerprint in. */
export function shortFingerprint(fp: string): string {
    return (fp || '').replace(/\s+/g, '').slice(0, 8);
}

/**
 * The encrypted history the account's devices fetch from each other
 * (libtacky's `history`, docs/protocol/history-0.md). libtacky does the
 * work by itself: after a catch-up a device asks its verified own devices
 * for what it cannot read and pulls each one's whole history once. The
 * app's part:
 *
 * - the switch on the account page, the setting `history_sync` ("0" off,
 *   "1" on; while it is unset the older `history_relay` says), which asks
 *   at once when turned on;
 * - one line under it (`line`) from `history status` and `devices` and the
 *   events, and each verified device with whether it may fetch from here;
 * - the question on the device that is asked (`<Asked>`), one at a time
 *   (`pending`): Allow runs the device's own unlock first
 *   (state/owner-check.ts), then `history allow`; Don't allow is `deny`;
 *   closing it decides nothing (the device row still can);
 * - a chat that shows messages this device cannot read is asked for first
 *   (`askChat`).
 *
 * Heard from the start (`onStoreOpen`), so a question is on screen whatever
 * the user was looking at.
 */
export class HistorySync extends Observable {
    #store: Store;
    #check: OwnerCheck;
    /** acc -> on; absent until read. */
    #on = new Map<string, boolean>();
    #reading = new Set<string>();
    /** The accounts whose status was asked for: read again on their events. */
    #looked = new Set<string>();
    #status = new Map<string, HistoryStatus>();
    #devices = new Map<string, HistoryDevice[]>();
    /** acc -> the pull under way, as its last <Progress> told it. */
    #progress = new Map<string, { device: number; done: number; total: number }>();
    /** acc\njid -> when that chat was last asked for. */
    #chatAsked = new Map<string, number>();
    #queue: HistoryAsk[] = [];
    #checking = false;
    #notice = '';

    constructor(store: Store, check?: OwnerCheck) {
        super();
        this.#store = store;
        this.#check = check ?? ((title, subtitle) => confirmOwner(store, title, subtitle));
        const backend = store.backend;
        const acc = (a: Record<string, unknown>) => String(a.acc ?? '');
        backend.on('history', 'Asked', (a) => this.#asked(a));
        backend.on('history', 'Progress', (a) => {
            this.#progress.set(acc(a), { device: Number(a.device ?? 0), done: Number(a.done ?? 0), total: Number(a.total ?? 0) });
            this.changed();
        });
        backend.on('history', 'Pulled', (a) => {
            this.#progress.delete(acc(a));
            this.#again(acc(a));
        });
        backend.on('history', 'Waiting', (a) => this.#again(acc(a)));
        backend.on('history', 'Received', (a) => this.#again(acc(a)));
        // A device of ours verified (by hand or by a QR link) changes who is asked.
        backend.on('omemo', 'TrustChanged', (a) => {
            if (String(a.jid ?? '') === acc(a)) this.#again(acc(a));
        });
        backend.on('omemo', 'LinkVerified', (a) => this.#again(acc(a)));
        onAccountRemoved(backend, (gone) => {
            const before = this.#queue.length;
            this.#queue = this.#queue.filter((q) => q.acc !== gone);
            if (dropAccount(gone, this.#on, this.#reading, this.#looked, this.#status, this.#devices, this.#progress, this.#chatAsked) || before !== this.#queue.length) {
                this.changed();
            }
        });
    }

    // -- the switch ----------------------------------------------------------

    /** `null` until the setting was read; the read starts here. */
    on(acc: string): boolean | null {
        if (!this.#on.has(acc) && !this.#reading.has(acc)) {
            this.#reading.add(acc);
            void this.#read(acc).then(
                (on) => {
                    this.#reading.delete(acc);
                    this.#put(acc, on);
                },
                () => this.#reading.delete(acc),
            );
        }
        return this.#on.get(acc) ?? null;
    }

    async #read(acc: string): Promise<boolean> {
        const get = (key: string) => this.#store.backend.request<string | null>('setting', 'get', { acc, key });
        let v = await get(KEY);
        if (v === null || v === undefined || v === '') v = await get(OLD_KEY);
        return v !== '0';
    }

    set(acc: string, on: boolean): void {
        this.#put(acc, on);
        this.#store.backend.notify('setting', 'set', { acc, key: KEY, value: on ? '1' : '0' });
        // Turned on: what this device lacks is asked for now, not at the next catch-up.
        if (on) void this.#store.backend.request('history', 'ask', { acc }).catch(() => undefined);
        this.#again(acc);
    }

    #put(acc: string, on: boolean): void {
        if (this.#on.get(acc) === on) return;
        this.#on.set(acc, on);
        this.changed();
    }

    // -- where it stands -----------------------------------------------------

    /** `history status`, null until read; the first call reads it (`refresh`). */
    status(acc: string): HistoryStatus | null {
        if (!this.#looked.has(acc)) this.refresh(acc);
        return this.#status.get(acc) ?? null;
    }

    /** `history devices`, null until read; read with the status. */
    devices(acc: string): HistoryDevice[] | null {
        if (!this.#looked.has(acc)) this.refresh(acc);
        return this.#devices.get(acc) ?? null;
    }

    /** Read the status and the devices again. */
    refresh(acc: string): void {
        if (!acc) return;
        this.#looked.add(acc);
        const backend = this.#store.backend;
        backend.request<HistoryStatus>('history', 'status', { acc }).then(
            (st) => {
                if (st && typeof st === 'object') this.#status.set(acc, st);
                else this.#status.delete(acc);
                if (!st?.pulling) this.#progress.delete(acc);
                this.changed();
            },
            () => undefined,
        );
        backend.request<HistoryDevice[]>('history', 'devices', { acc }).then(
            (list) => {
                this.#devices.set(acc, Array.isArray(list) ? list : []);
                this.changed();
            },
            () => undefined,
        );
    }

    /** An event about `acc`: read again, if anybody looked. */
    #again(acc: string): void {
        if (this.#looked.has(acc)) this.refresh(acc);
    }

    /** The account page's line; null for none. */
    line(acc: string): HistoryLine | null {
        if (this.on(acc) === false) return null;
        const st = this.status(acc);
        if (!st || st.mode === 'off') return null;
        if (!st.verified) return st.online > 0 || st.unreadable > 0 ? { kind: 'verify' } : null;
        const waiting = Array.isArray(st.waiting) ? st.waiting : [];
        if (waiting.length) {
            const device = Number(waiting[0]);
            const d = this.#devices.get(acc)?.find((x) => x.device === device);
            return { kind: 'waiting', device, label: historyDeviceName(d?.label ?? '', device) };
        }
        const p = this.#progress.get(acc);
        if (st.pulling || p) return { kind: 'fetching', done: p?.done ?? 0, total: p?.total ?? 0 };
        return { kind: 'current' };
    }

    /**
     * Whether `device` may fetch from this one, changed from its row: yes
     * after the owner's unlock, as the question's Allow; no at once.
     */
    async setAllowed(acc: string, device: number, yes: boolean): Promise<boolean> {
        if (yes) {
            const d = this.#devices.get(acc)?.find((x) => x.device === device);
            const answer = await this.#ask(historyDeviceName(d?.label ?? '', device));
            if (answer !== 'yes') {
                this.changed();
                return false;
            }
        }
        await this.#store.backend.request('history', yes ? 'allow' : 'deny', { acc, device }).catch(() => undefined);
        this.#dropAsk(acc, device);
        this.refresh(acc);
        return true;
    }

    // -- the question --------------------------------------------------------

    /** The question on screen, null for none. */
    get pending(): HistoryAsk | null {
        return this.#queue[0] ?? null;
    }

    /** How many questions are waiting, the one on screen included. */
    get waiting(): number {
        return this.#queue.length;
    }

    /** The unlock's prompt is up for Allow. */
    get checking(): boolean {
        return this.#checking;
    }

    /** Why Allow did nothing (the prompt could not ask), '' otherwise. */
    get notice(): string {
        return this.#notice;
    }

    /** Allow: the device's own unlock, then `history allow`; backed out of, the question stays. */
    async allow(): Promise<void> {
        const q = this.#queue[0];
        if (!q || this.#checking) return;
        this.#checking = true;
        this.#notice = '';
        this.changed();
        const answer = await this.#ask(historyDeviceName(q.label, q.device));
        this.#checking = false;
        if (this.#queue[0] !== q) return this.changed();
        if (answer !== 'yes') {
            if (answer === 'error') this.#notice = t('Could not check that it is you. Try again.');
            return this.changed();
        }
        void this.#store.backend.request('history', 'allow', { acc: q.acc, device: q.device }).catch(() => undefined);
        this.#next();
        this.#again(q.acc);
    }

    /** Don't allow. */
    deny(): void {
        const q = this.#queue[0];
        if (!q) return;
        void this.#store.backend.request('history', 'deny', { acc: q.acc, device: q.device }).catch(() => undefined);
        this.#next();
        this.#again(q.acc);
    }

    /** Closed: nothing decided; the device's row on the account page still can. */
    later(): void {
        if (this.#queue.length) this.#next();
    }

    #next(): void {
        this.#queue.shift();
        this.#notice = '';
        this.changed();
    }

    #dropAsk(acc: string, device: number): void {
        const before = this.#queue.length;
        this.#queue = this.#queue.filter((q) => !(q.acc === acc && q.device === device));
        if (before !== this.#queue.length) {
            this.#notice = '';
            this.changed();
        }
    }

    async #ask(name: string): Promise<PresenceAnswer> {
        try {
            return await this.#check(t('Allow this device to fetch encrypted history?'), name);
        } catch {
            return 'error';
        }
    }

    #asked(a: Record<string, unknown>): void {
        const q: HistoryAsk = {
            acc: String(a.acc ?? ''),
            device: Number(a.device ?? 0),
            label: String(a.label ?? ''),
            fingerprint: String(a.fingerprint ?? ''),
        };
        if (!q.acc || !q.device) return;
        if (this.#queue.some((x) => x.acc === q.acc && x.device === q.device)) return;
        this.#queue.push(q);
        this.changed();
        this.#again(q.acc);
    }

    // -- a chat --------------------------------------------------------------

    /**
     * A chat on screen shows messages this device cannot read: the
     * account's other devices are asked for that chat first. Once a minute
     * at most per chat; libtacky drops a repeat of its own.
     */
    askChat(acc: string, jid: string, now = Date.now()): void {
        if (!acc || !jid || this.#on.get(acc) === false) return;
        const key = accChatKey(acc, jid);
        const last = this.#chatAsked.get(key);
        if (last !== undefined && now - last < CHAT_ASK_MS) return;
        this.#chatAsked.set(key, now);
        void this.#store.backend.request('history', 'ask', { acc, jid }).catch(() => undefined);
    }
}

export function historySync(store: Store): HistorySync {
    return store.feature('history-sync', (s) => new HistorySync(s));
}

// A question asked before any view looked is not lost.
onStoreOpen((store) => void historySync(store));
