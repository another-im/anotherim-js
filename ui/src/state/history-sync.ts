import { t } from '../i18n/index.js';
import type { HistoryStatus } from '../protocol/generated/api.js';
import { onStoreOpen, type Store } from './store.js';
import { localJson, localSetJson } from './local.js';
import { OUTDATED_KEY } from './local-keys.js';
import { Observable } from './observable.js';
import { accChatKey, dropAccount, onAccountRemoved } from './per-account.js';

/** libtacky's per-account setting: "0" off; unset, "1" (and "auto") on. */
const KEY = 'history_sync';
/** The setting of the 1.3.0 release candidates, read while `history_sync` is unset; never written again. */
const OLD_KEY = 'history_relay';

/** A chat is asked for again at the earliest after this long (a chat opened over and over). */
const CHAT_ASK_MS = 60_000;

/**
 * The account page's one line about it, null for none (off, not read yet,
 * no other device):
 * - `verify`: no other device is verified, so nothing is asked of anyone;
 * - `fetching`: a device's whole history is being pulled, `done` of `total` chats (0 of 0 before they are listed);
 * - `current`: nothing is waited for.
 */
export type HistoryLine =
    | { kind: 'verify' }
    | { kind: 'fetching'; done: number; total: number }
    | { kind: 'current' };

/** Another device of the account, on an old version. */
export interface OutdatedDevice {
    device: number;
    label: string;
}

/** `history status`'s `outdated` (libtacky 1.5.0-beta2); none from an older one. */
function outdatedOf(st: HistoryStatus | null): OutdatedDevice[] {
    const list = (st as { outdated?: unknown } | null)?.outdated;
    if (!Array.isArray(list)) return [];
    return list.map((d) => ({ device: Number(d?.device ?? 0), label: String(d?.label ?? '') })).filter((d) => d.device > 0);
}

/** A device as a person knows it: the name it gave itself, else its number. */
export function historyDeviceName(label: string, device: number): string {
    return label || t('Device {id}', { id: device });
}

/** What a device on an old version is told of with. */
export function outdatedWords(d: OutdatedDevice): string {
    return t('{device} runs an old version. Update it.', { device: historyDeviceName(d.label, d.device) });
}

/** A key's first group of eight, the short form the app shows a fingerprint in. */
export function shortFingerprint(fp: string): string {
    return (fp || '').replace(/\s+/g, '').slice(0, 8);
}

/**
 * The encrypted history the account's devices fetch from each other
 * (libtacky's `history`, docs/protocol/history-0.md). libtacky does the
 * work by itself: after a catch-up a device asks its verified own devices
 * for what it cannot read and pulls each one's whole history once, and
 * answers theirs with no question (since libtacky 1.3.11 a device the
 * user verified both ways may sync; taking its verification back is how
 * one stops it). The app's part:
 *
 * - the switch on the account page, the setting `history_sync` ("0" off,
 *   "1" on; while it is unset the older `history_relay` says), which asks
 *   at once when turned on;
 * - one line under it (`line`) from `history status` and the
 *   events;
 * - a chat that shows messages this device cannot read is asked for first
 *   (`askChat`).
 *
 * Heard from the start (`onStoreOpen`), so the line follows events that
 * came before the account page was opened.
 */
export class HistorySync extends Observable {
    #store: Store;
    /** acc -> on; absent until read. */
    #on = new Map<string, boolean>();
    #reading = new Set<string>();
    /** The accounts whose status was asked for: read again on their events. */
    #looked = new Set<string>();
    #status = new Map<string, HistoryStatus>();
    /** acc -> the pull under way, as its last <Progress> told it. */
    #progress = new Map<string, { device: number; done: number; total: number }>();
    /** acc\njid -> when that chat was last asked for. */
    #chatAsked = new Map<string, number>();

    constructor(store: Store) {
        super();
        this.#store = store;
        const backend = store.backend;
        const acc = (a: Record<string, unknown>) => String(a.acc ?? '');
        backend.on('history', 'Progress', (a) => {
            this.#progress.set(acc(a), { device: Number(a.device ?? 0), done: Number(a.done ?? 0), total: Number(a.total ?? 0) });
            this.changed();
        });
        backend.on('history', 'Pulled', (a) => {
            this.#progress.delete(acc(a));
            this.#again(acc(a));
        });
        backend.on('history', 'DeviceOutdated', (a) => {
            const device = Number(a.device ?? 0);
            if (!acc(a) || !device) return;
            const label = String(a.label ?? '');
            // libtacky says it once; `history status` lists the device while it stays so.
            this.#store.ui.toast(outdatedWords({ device, label }), 8000);
            this.#dismissed(acc(a), this.#dismissed(acc(a)).filter((d) => d !== device));
            this.refresh(acc(a));
        });
        backend.on('history', 'Received', (a) => this.#again(acc(a)));
        // A device of ours verified (by hand or by a QR link) changes who is asked.
        backend.on('omemo', 'TrustChanged', (a) => {
            if (String(a.jid ?? '') === acc(a)) this.#again(acc(a));
        });
        backend.on('omemo', 'LinkVerified', (a) => this.#again(acc(a)));
        onAccountRemoved(backend, (gone) => {
            if (dropAccount(gone, this.#on, this.#reading, this.#looked, this.#status, this.#progress, this.#chatAsked)) this.changed();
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

    /** Read the status again. */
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
        const p = this.#progress.get(acc);
        if (st.pulling || p) return { kind: 'fetching', done: p?.done ?? 0, total: p?.total ?? 0 };
        return { kind: 'current' };
    }

    // -- a device on an old version -------------------------------------------

    /**
     * The account's devices on a version not supported beside this one (no
     * mutes, pins, trust or keys pass between them): `history status`'s
     * `outdated`, which a device leaves once it was updated or removed,
     * without those whose line the user put away.
     */
    outdated(acc: string): OutdatedDevice[] {
        const away = this.#dismissed(acc);
        return outdatedOf(this.status(acc)).filter((d) => !away.includes(d.device));
    }

    /** The user put the line about `device` away, until libtacky tells of it anew. */
    dismissOutdated(acc: string, device: number): void {
        const listed = outdatedOf(this.status(acc)).map((d) => d.device);
        this.#dismissed(acc, [...this.#dismissed(acc).filter((d) => listed.includes(d) && d !== device), device]);
        this.changed();
    }

    /** The devices whose line was put away; with `now`, kept as that. */
    #dismissed(acc: string, now?: number[]): number[] {
        const all = (localJson(OUTDATED_KEY) ?? {}) as Record<string, unknown>;
        if (now) {
            const { [acc]: _was, ...rest } = all;
            localSetJson(OUTDATED_KEY, now.length ? { ...rest, [acc]: now } : rest);
            return now;
        }
        const list = all[acc];
        return Array.isArray(list) ? list.filter((d): d is number => typeof d === 'number') : [];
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

// The events before any view looked count for the line.
onStoreOpen((store) => void historySync(store));
