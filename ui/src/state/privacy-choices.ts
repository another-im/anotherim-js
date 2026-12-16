import type { PrivacyStatus, PrivacyValues } from '../protocol/generated/api.js';
import { t } from '../i18n/index.js';
import { Observable } from './observable.js';
import { onStoreOpen, type Store } from './store.js';

/**
 * Each account's privacy choices (libtacky issue #88, libtacky 1.4.0;
 * docs/protocol/sync-0.md §7.6): who may write and ring (strangers), what
 * the people we talk to see (read markers, typing, idle time), and the
 * app's own contacts-first gate. They are account settings, synced to the
 * account's other verified devices unless this device keeps its own
 * (`privacy_local`).
 *
 * What is shown and used is `setting privacy_status`'s `values`: the value
 * libtacky's gates use now, in every state of the account (before its first
 * read of the sync store, joined, local, disabled...). The app never
 * resolves `setting get -acc`'s "" itself. Read for every account when the
 * store opens, again at each connect, and on `setting <Changed>` for one of
 * the keys (with `acc`, that account; without, every account, since an
 * installation write sets each account's value). A change another device
 * made arrives with `synced` and is told once, quietly, as a toast.
 *
 * Two of the seven are the app's (`contacts_first`: the composer's gate;
 * `send_idle`: our idle time in presence); libtacky only syncs them, and
 * the app enforces them per account from `values`.
 */

export const PRIVACY_KEYS = [
    'messages_from_strangers',
    'calls_from_strangers',
    'contacts_first',
    'send_chat_markers',
    'room_markers_public',
    'send_chat_states',
    'send_idle',
] as const;

export type PrivacyKey = (typeof PRIVACY_KEYS)[number];

/** The account setting: "1" keeps this device's own values, never synced. */
export const PRIVACY_LOCAL = 'privacy_local';

/** Each key's unset meaning (sync-0.md §7.6), in force until the account's status is read. */
export const PRIVACY_DEFAULTS: Readonly<PrivacyValues> = {
    messages_from_strangers: false,
    calls_from_strangers: false,
    contacts_first: false,
    send_chat_markers: true,
    room_markers_public: false,
    send_chat_states: true,
    send_idle: true,
};

const KEYS = new Set<string>([...PRIVACY_KEYS, PRIVACY_LOCAL]);

/** How long a burst of synced changes is gathered into one notice. */
const NOTICE_MS = 400;

function flag(v: unknown): boolean | null {
    if (v === true || v === 1 || v === '1' || v === 'true') return true;
    if (v === false || v === 0 || v === '0' || v === 'false') return false;
    return null;
}

/** The wire's status, every field present and typed. */
export function normalizeStatus(raw: Partial<PrivacyStatus> | null | undefined): PrivacyStatus {
    const r = (raw ?? {}) as Record<string, unknown>;
    const values = { ...PRIVACY_DEFAULTS } as PrivacyValues;
    const sources = {} as Record<PrivacyKey, string>;
    const rv = (r.values ?? {}) as Record<string, unknown>;
    const rs = (r.sources ?? {}) as Record<string, unknown>;
    for (const k of PRIVACY_KEYS) {
        values[k] = flag(rv[k]) ?? PRIVACY_DEFAULTS[k];
        sources[k] = typeof rs[k] === 'string' ? (rs[k] as string) : 'default';
    }
    const devices = Array.isArray(r.devices)
        ? (r.devices as Array<Record<string, unknown>>).map((d) => ({ dev: Number(d?.dev) || 0, local: flag(d?.local) ?? false }))
        : [];
    return { joined: flag(r.joined) ?? false, local: flag(r.local) ?? false, devices, values, sources: sources as PrivacyStatus['sources'] };
}

export class PrivacyChoices extends Observable {
    #store: Store;
    #status = new Map<string, PrivacyStatus>();
    #ownDev = new Map<string, number>();
    #gen = 0;
    /** acc -> the number of its newest ask, and of its newest write. */
    #asked = new Map<string, number>();
    #wrote = new Map<string, number>();
    #noticeTimer: ReturnType<typeof setTimeout> | undefined;

    constructor(store: Store) {
        super();
        this.#store = store;
        for (const name of ['Changed', '<Changed>'])
            store.backend.on('setting', name, (args) => this.#onChanged(args));
        store.onConnected((acc) => void this.refresh(acc));
        // An account added (or the list read) is read too.
        store.subscribe(() => this.ensure());
        this.ensure();
    }

    /** Read every account whose status is not read or being read. */
    ensure(): void {
        for (const acc of this.#store.state.accounts) if (!this.#asked.has(acc)) void this.refresh(acc);
    }

    /** Ask libtacky for the account's status; a write since the ask went out wins over its answer. */
    refresh(acc: string): Promise<void> {
        if (!acc) return Promise.resolve();
        const gen = ++this.#gen;
        this.#asked.set(acc, gen);
        if (!this.#ownDev.get(acc)) {
            this.#store.api.omemoDeviceId(acc).then(
                (id) => {
                    const dev = Number(id) || 0;
                    if (dev && dev !== this.#ownDev.get(acc)) {
                        this.#ownDev.set(acc, dev);
                        this.changed();
                    }
                },
                () => undefined,
            );
        }
        return this.#store.api.wire.setting
            .privacy_status<PrivacyStatus>({ acc })
            .then((raw) => {
                if (this.#asked.get(acc) !== gen || (this.#wrote.get(acc) ?? 0) > gen) return;
                this.#status.set(acc, normalizeStatus(raw));
                this.changed();
            })
            .catch(() => undefined);
    }

    /** The account's status as last read; null before the first answer. */
    status(acc: string): PrivacyStatus | null {
        return this.#status.get(acc) ?? null;
    }

    /** The account's effective values (libtacky's `values`); the defaults until read. */
    values(acc: string): PrivacyValues {
        return this.#status.get(acc)?.values ?? PRIVACY_DEFAULTS;
    }

    /** One key's effective value for the account. */
    on(acc: string, key: PrivacyKey): boolean {
        return this.values(acc)[key];
    }

    /** This device keeps its own values for the account (`privacy_local`). */
    local(acc: string): boolean {
        return this.#status.get(acc)?.local ?? false;
    }

    /** How many of the account's other devices keep their own values. */
    othersLocal(acc: string): number {
        const own = this.#ownDev.get(acc) ?? 0;
        return (this.#status.get(acc)?.devices ?? []).filter((d) => d.local && d.dev !== own).length;
    }

    /** Write one choice for the account (`setting set -acc`), shown at once, read back after. */
    set(acc: string, key: PrivacyKey, on: boolean): void {
        if (!acc) return;
        this.#write(acc, key, on ? '1' : '0', (s) => {
            s.values = { ...s.values, [key]: on };
            s.sources = { ...s.sources, [key]: 'account' };
        });
    }

    /** "Don't sync privacy choices": this device keeps its own values for the account. */
    setLocal(acc: string, on: boolean): void {
        if (!acc) return;
        this.#write(acc, PRIVACY_LOCAL, on ? '1' : '0', (s) => {
            s.local = on;
        });
    }

    #write(acc: string, key: string, value: string, patch: (s: PrivacyStatus) => void): void {
        this.#wrote.set(acc, ++this.#gen);
        const s = { ...(this.#status.get(acc) ?? normalizeStatus(null)) };
        patch(s);
        this.#status.set(acc, s);
        this.#store.api.wire.setting.set({ acc, key, value });
        this.changed();
        void this.refresh(acc);
    }

    #onChanged(args: Record<string, unknown>): void {
        const key = typeof args.key === 'string' ? args.key : '';
        if (!KEYS.has(key)) return;
        const acc = typeof args.acc === 'string' ? args.acc : '';
        if (!acc) {
            // An installation write sets every account's value where it changed the installation's.
            for (const a of this.#store.state.accounts) void this.refresh(a);
            return;
        }
        void this.refresh(acc);
        if (flag(args.synced) && key !== PRIVACY_LOCAL) this.#notice();
    }

    /** One quiet toast for a burst of changes from another device. */
    #notice(): void {
        if (this.#noticeTimer !== undefined) return;
        this.#noticeTimer = setTimeout(() => {
            this.#noticeTimer = undefined;
            this.#store.ui.toast(t('Privacy settings changed on another device'), 3500);
        }, NOTICE_MS);
    }
}

export function privacyChoices(store: Store): PrivacyChoices {
    return store.feature('privacy-choices', (s) => new PrivacyChoices(s));
}

// Read at the start, so a synced change is told even before a view asks.
onStoreOpen((store) => void privacyChoices(store));
