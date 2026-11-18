import { t } from '../i18n/index.js';
import { onStoreOpen, type Store } from './store.js';
import { reason } from './reason.js';
import { fromBase64, toBase64 } from '../protocol/bytes.js';
import { httpGet, httpPut } from '../protocol/http.js';
import { confirmPresence, type PresenceAnswer } from './android-shell.js';
import { sasOf } from './calls.js';

/** Another device of the account that can hand its history over (`historytransfer devices`). */
export interface TransferDevice {
    jid: string;
    resource: string;
    name: string;
    form: string;
    /** Its OMEMO device id, 0 when it did not say. */
    device: number;
    /** The name that device gave itself, '' when it has none. */
    label: string;
}

/**
 * - `pick`: this device chooses which of the account's devices to ask;
 * - `asking`: the request is out, the other device has not answered;
 * - `compare`: the seven emoji are on both screens, the user says whether they match;
 * - `working`: confirmed here; waiting for the other screen, then the progress;
 * - `done`, `failed`.
 */
export type TransferStage = 'pick' | 'asking' | 'compare' | 'working' | 'done' | 'failed';

export interface TransferView {
    acc: string;
    /** The transfer's id, '' before the request is answered. */
    id: string;
    /** `receiver`: this device asked for the history; `sender`: it was asked for it. */
    role: 'receiver' | 'sender';
    stage: TransferStage;
    /** The other device. */
    jid: string;
    device: number;
    /** The name the other device gave itself, '' when it has none. */
    label: string;
    /** `compare`: the other device's OMEMO key as this one holds it, and this device's own. */
    fingerprint: string;
    ownFingerprint: string;
    /** `pick`: shown unasked, right after this device signed in. */
    offered: boolean;
    /** Whether the user verified that device before. */
    verified: boolean;
    /** The code: the seven emoji and their names, as libtacky sends them (`sas_emoji`, `sas_names`), like a call's. */
    sas: { emoji: string; name: string }[];
    /** The same as indices into the SAS table (`sas`). */
    sasIndex: number[];
    /** `working`: the sheet was closed; the transfer goes on and the sheet comes back with its end. */
    hidden: boolean;
    /** `pick`: the devices to choose from, null while they are asked for. */
    devices: TransferDevice[] | null;
    phase: string;
    done: number;
    total: number;
    count: number;
    skipped: number;
    /** `failed`: libtacky's one word, or the backend's sentence for a refused request. */
    reason: string;
    /** `compare`: why "They match" did nothing (the system's prompt could not ask), '' otherwise. */
    notice: string;
}

const EMPTY: Omit<TransferView, 'acc' | 'role' | 'stage'> = {
    id: '',
    jid: '',
    device: 0,
    label: '',
    fingerprint: '',
    ownFingerprint: '',
    offered: false,
    verified: false,
    sas: [],
    sasIndex: [],
    hidden: false,
    devices: null,
    phase: '',
    done: 0,
    total: 0,
    count: 0,
    skipped: 0,
    reason: '',
    notice: '',
};

/** Why a transfer ended, for a person. */
export function transferFailure(why: string): string {
    switch (why) {
        case 'cancelled':
            return t('The transfer was cancelled.');
        case 'expired':
            return t('Nobody confirmed in time.');
        case 'busy':
            return t('The other device is busy. Try again later.');
        case 'unsupported':
            return t('The other device cannot hand over its history.');
        case 'offline':
            return t('The other device is offline.');
        case 'unknown_device':
            return t("The other device's key is not here yet. Try again soon.");
        case 'key_changed':
        case 'bad_commit':
            return t("The other device's key changed. Nothing was sent.");
        case 'no_seal_key':
            return t('The other device is not ready yet. Try again soon.');
        case 'upload':
            return t('The history could not be uploaded.');
        case 'download':
            return t('The history could not be downloaded.');
        case 'bad_ticket':
        case 'bad_part':
            return t('It could not be verified. Nothing was kept.');
        case 'refused':
            return t('The other device refused the request.');
        default:
            return why && why.includes(' ') ? why : t('The transfer failed.');
    }
}

/**
 * The encrypted history handed from one of the account's devices to
 * another (libtacky's `historytransfer`): one transfer on screen at a time,
 * either the one this device asked for or the one it is asked for.
 *
 * A request of another device is heard from the start (`onStoreOpen`), so
 * the question is on screen whatever the user was looking at; it never
 * replaces a transfer already on screen (libtacky refuses a second request
 * of ours, and answers one request at a time).
 */
export class HistoryTransfer {
    #store: Store;
    #view: TransferView | null = null;
    #listeners = new Set<() => void>();
    #presence: (title: string, subtitle: string) => Promise<PresenceAnswer>;
    /** The `request` whose answer is awaited, 0 for none: its number among this object's asks. */
    #asking = 0;
    #asks = 0;
    /**
     * A request of another device that came while a transfer was on
     * screen: it is shown when that one is put away. One waits; a second
     * is told no.
     */
    #waiting: Record<string, unknown> | null = null;
    /** "They match" was tapped and the system's prompt is up: a second tap asks nothing more. */
    #confirming = false;
    /** Accounts whose catch-up brought a run of messages this device cannot read. */
    #runs = new Set<string>();
    /** acc -> the offer waiting for such a run. */
    #offers = new Map<string, () => void>();

    /**
     * `http`: the page's own PUT and GET, for the parts libtacky hands it
     * where its backend moves no files (the browser worker; `<Upload>` and
     * `<Download>`). The shells' backends move them themselves and never ask.
     */
    constructor(
        store: Store,
        http: { put: typeof httpPut; get: typeof httpGet } = { put: httpPut, get: httpGet },
        presence: (title: string, subtitle: string) => Promise<PresenceAnswer> = confirmPresence,
    ) {
        this.#store = store;
        this.#presence = presence;
        const part = (a: Record<string, unknown>) => ({ acc: String(a.acc ?? ''), id: String(a.id ?? ''), index: Number(a.index ?? 0) });
        const failed = (a: Record<string, unknown>) => (err: unknown) =>
            void store.backend.request('historytransfer', 'part_failed', { ...part(a), reason: reason(err) }).catch(() => undefined);
        // Each in a promise from its first step on: bytes that do not
        // decode, or a body too large to encode, are a part that failed
        // like any other, said to libtacky, not a transfer left to run out.
        store.backend.on('historytransfer', 'Upload', (a) => {
            Promise.resolve()
                .then(() => {
                    const headers: Record<string, string> = {};
                    if (a.headers && typeof a.headers === 'object' && !Array.isArray(a.headers)) {
                        for (const [k, v] of Object.entries(a.headers)) headers[k] = String(v);
                    }
                    return http.put(String(a.url ?? ''), fromBase64(String(a.data ?? '')), {
                        headers: { ...headers, 'Content-Type': 'application/octet-stream' },
                        acc: String(a.acc ?? ''),
                    });
                })
                .then(() => store.backend.request('historytransfer', 'part_uploaded', part(a)).catch(() => undefined), failed(a));
        });
        store.backend.on('historytransfer', 'Download', (a) => {
            Promise.resolve()
                .then(() => http.get(String(a.url ?? ''), { maxBytes: Number(a.max_bytes ?? 0), acc: String(a.acc ?? '') }))
                .then((body) => ({ ...part(a), data: toBase64(new Uint8Array(body)) }))
                .then((args) => store.backend.request('historytransfer', 'part_fetched', args).catch(() => undefined), failed(a));
        });
        const on = (name: string, fn: (args: Record<string, unknown>) => void) => store.backend.on('historytransfer', name, fn);
        on('Requested', (a) => this.#code('sender', a));
        on('Accepted', (a) => this.#code('receiver', a));
        on('Progress', (a) => {
            if (!this.#mine(a)) return;
            this.#patch({ stage: 'working', phase: String(a.phase ?? ''), done: Number(a.done ?? 0), total: Number(a.total ?? 0) });
        });
        on('Done', (a) => {
            this.#gone(a);
            if (!this.#mine(a)) return;
            this.#patch({ stage: 'done', count: Number(a.count ?? 0), skipped: Number(a.skipped ?? 0), hidden: false });
        });
        on('Failed', (a) => {
            this.#gone(a);
            if (!this.#mine(a)) return;
            this.#patch({ stage: 'failed', reason: String(a.reason ?? ''), hidden: false });
        });
        // A run of messages this device cannot read (a day's count of
        // them): what an offer after sign-in waits for.
        for (const name of ['New', 'Edited']) {
            store.backend.on('message', name, (a) => {
                const m = a.message as { unreadable?: string; content?: { type?: string } } | undefined;
                if (!m || (m.unreadable !== 'run' && m.content?.type !== 'unreadable')) return;
                const acc = String(a.acc ?? '');
                this.#runs.add(acc);
                const go = this.#offers.get(acc);
                if (go) {
                    this.#offers.delete(acc);
                    go();
                }
            });
        }
    }

    get view(): TransferView | null {
        return this.#view;
    }

    subscribe(fn: () => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /** The picker: which of the account's other devices to ask; a transfer closed while it works comes back. */
    open(acc: string): void {
        if (this.#view?.hidden) return this.#patch({ hidden: false });
        if (this.#view && this.#view.stage !== 'done' && this.#view.stage !== 'failed') return;
        this.#asking = 0;
        this.#view = { ...EMPTY, acc, role: 'receiver', stage: 'pick' };
        this.#tell();
        this.#store.backend.request<TransferDevice[]>('historytransfer', 'devices', { acc }).then(
            (devices) => this.#atPick(acc) && this.#patch({ devices: Array.isArray(devices) ? devices : [] }),
            () => this.#atPick(acc) && this.#patch({ devices: [] }),
        );
    }

    /**
     * Right after this device signed in: the picker, unasked, only when the
     * account has messages this device cannot read (its catch-up brought a
     * run of them, within `waitMs`) and another device of the account that
     * can hand its history over is online. The account's other devices and
     * their caps arrive some seconds after the session, so the list is
     * asked for a few times; with none, nothing is shown. Never over a
     * transfer or a picker already on screen.
     */
    offer(acc: string, tries = 6, gapMs = 4000, waitMs = 120000): void {
        if (!this.#runs.has(acc)) {
            this.#offers.set(acc, () => this.offer(acc, tries, gapMs, waitMs));
            setTimeout(() => this.#offers.delete(acc), waitMs);
            return;
        }
        const attempt = (left: number) => {
            if (this.#view) return;
            const again = () => {
                if (left > 0) setTimeout(() => attempt(left - 1), gapMs);
            };
            this.#store.backend.request<TransferDevice[]>('historytransfer', 'devices', { acc }).then((devices) => {
                if (this.#view) return;
                if (!Array.isArray(devices) || !devices.length) return again();
                this.#view = { ...EMPTY, acc, role: 'receiver', stage: 'pick', devices, offered: true };
                this.#tell();
            }, again);
        };
        attempt(tries);
    }

    /** Ask the device the user picked. */
    ask(jid: string): void {
        const v = this.#view;
        if (!v || v.stage !== 'pick') return;
        this.#patch({ stage: 'asking', jid, label: v.devices?.find((d) => d.jid === jid)?.label ?? '' });
        const ask = ++this.#asks;
        this.#asking = ask;
        this.#store.backend.request<string>('historytransfer', 'request', { acc: v.acc, jid }).then(
            (id) => {
                if (this.#asking === ask) {
                    this.#asking = 0;
                    // <Accepted> or <Failed> may have come first: they carried the id.
                    if (this.#view && !this.#view.id) this.#patch({ id: String(id) });
                } else if (this.#view?.id !== String(id)) {
                    // Put away before its id was known (Cancel, the sheet
                    // closed): the transfer it began is told so now, or it
                    // would wait five minutes and refuse the next request.
                    this.#drop(v.acc, String(id));
                }
            },
            (err: unknown) => {
                if (this.#asking !== ask) return;
                this.#asking = 0;
                this.#patch({ stage: 'failed', reason: reason(err) });
            },
        );
    }

    /** "They match". */
    confirm(): void {
        const v = this.#view;
        // No code to compare (a backend that sent none): nothing can be confirmed.
        if (!v || v.stage !== 'compare' || !v.sas.length) return;
        const go = () => {
            this.#patch({ stage: 'working', phase: '', done: 0, total: 0 });
            this.#store.backend
                .request('historytransfer', 'confirm', { acc: v.acc, id: v.id })
                .catch((err: unknown) => this.#view?.id === v.id && this.#patch({ stage: 'failed', reason: reason(err) }));
        };
        // The device that hands its history over asks who is holding it
        // first, where the system has a prompt for that (Android): whoever
        // picked the phone up unlocked could otherwise send it to a device
        // of their own. Backed out of, the question stays on screen. A
        // second tap while the prompt is up waits for that prompt.
        if (v.role !== 'sender') return go();
        if (this.#confirming) return;
        this.#confirming = true;
        if (v.notice) this.#patch({ notice: '' });
        void this.#presence(
            t('Send encrypted history?'),
            t('To your device {device}', { device: v.label || v.jid.slice(v.jid.indexOf('/') + 1) }),
        ).then((answer) => {
            this.#confirming = false;
            if (this.#view?.id !== v.id || this.#view.stage !== 'compare') return;
            if (answer === 'yes') go();
            // Backed out of, the question stays as it is. A prompt that
            // could not ask says so: "They match" would otherwise look dead.
            else if (answer === 'error') this.#patch({ notice: t('Could not check that it is you. Try again.') });
        });
    }

    /** The sheet closed while the transfer works: it goes on, out of sight, and comes back when it ends. */
    hide(): void {
        if (this.#view?.stage === 'working') this.#patch({ hidden: true });
    }

    /** "They don't match", Cancel, or the sheet closed before the transfer works (closed while it works, it only hides). */
    cancel(): void {
        const v = this.#view;
        if (!v) return;
        if (v.stage === 'pick' || v.stage === 'done' || v.stage === 'failed' || !v.id) {
            this.dismiss();
            return;
        }
        this.#store.backend.request('historytransfer', 'cancel', { acc: v.acc, id: v.id }).catch(() => undefined);
    }

    /** Put an ended transfer, or the picker, away; a request that waited its turn is shown. */
    dismiss(): void {
        // A request still out is no longer waited for: its answer cancels it.
        this.#asking = 0;
        this.#view = null;
        const next = this.#waiting;
        this.#waiting = null;
        if (next) this.#code('sender', next);
        else this.#tell();
    }

    #drop(acc: string, id: string): void {
        void this.#store.backend.request('historytransfer', 'cancel', { acc, id }).catch(() => undefined);
    }

    /** A transfer ended: if it is the request that waited its turn, it waits no more. */
    #gone(a: Record<string, unknown>): void {
        const w = this.#waiting;
        if (w && String(w.acc ?? '') === String(a.acc ?? '') && String(w.id ?? '') === String(a.id ?? '')) this.#waiting = null;
    }

    #atPick(acc: string): boolean {
        return this.#view?.stage === 'pick' && this.#view.acc === acc;
    }

    #mine(a: Record<string, unknown>): boolean {
        const v = this.#view;
        if (!v || String(a.acc ?? '') !== v.acc) return false;
        const id = String(a.id ?? '');
        // The request's answer may not be in yet: the first event names the
        // id. Only for the request that is out: a picker opened since is
        // not the transfer an earlier, abandoned request began.
        if (!v.id && v.stage === 'asking' && this.#asking && String(a.role ?? 'receiver') === 'receiver') v.id = id;
        return v.id === id;
    }

    #code(role: 'receiver' | 'sender', a: Record<string, unknown>): void {
        const acc = String(a.acc ?? '');
        const id = String(a.id ?? '');
        const v = this.#view;
        if (role === 'receiver') {
            if (v && v.acc === acc && v.id === id && v.stage !== 'asking') return;
            if (!v || v.acc !== acc || v.stage !== 'asking' || (v.id && v.id !== id)) {
                // The answer to a request that was put away before its id
                // was known: nobody is waiting for it.
                this.#drop(acc, id);
                return;
            }
        } else if (v && v.stage !== 'pick' && v.stage !== 'done' && v.stage !== 'failed') {
            // A transfer is on screen, of this account or another: the
            // request waits its turn (`dismiss`). It is not refused, which
            // would count against the device that asked.
            if (this.#waiting) this.#drop(acc, id);
            else this.#waiting = a;
            return;
        }
        this.#asking = 0;
        const indices = Array.isArray(a.sas) ? a.sas.map(Number).filter((n) => Number.isInteger(n)) : [];
        this.#view = {
            ...EMPTY,
            acc,
            id,
            role,
            stage: 'compare',
            jid: String(a.jid ?? ''),
            device: Number(a.device ?? 0),
            label: String(a.label ?? ''),
            fingerprint: String(a.fingerprint ?? ''),
            ownFingerprint: String(a.own_fingerprint ?? ''),
            verified: a.verified === true || a.verified === 1 || a.verified === '1',
            sas: sasOf(a.sas_emoji, a.sas_names),
            sasIndex: indices,
        };
        this.#tell();
    }

    #patch(part: Partial<TransferView>): void {
        if (!this.#view) return;
        this.#view = { ...this.#view, ...part };
        this.#tell();
    }

    #tell(): void {
        for (const fn of [...this.#listeners]) fn();
    }
}

export function historyTransfer(store: Store): HistoryTransfer {
    return store.feature('history-transfer', (s) => new HistoryTransfer(s));
}

// A request of another device asked before any view looked is not lost.
onStoreOpen((store) => void historyTransfer(store));
