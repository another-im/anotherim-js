import { t } from '../i18n/index.js';
import { onStoreOpen, type Store } from './store.js';
import { reason } from './reason.js';
import { fromBase64, toBase64 } from '../protocol/bytes.js';
import { httpGet, httpPut } from '../protocol/http.js';
import { confirmPresence } from './android-shell.js';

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
    sas: { emoji: string; name: string }[];
    /** `pick`: the devices to choose from, null while they are asked for. */
    devices: TransferDevice[] | null;
    phase: string;
    done: number;
    total: number;
    count: number;
    skipped: number;
    /** `failed`: libtacky's one word, or the backend's sentence for a refused request. */
    reason: string;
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
    devices: null,
    phase: '',
    done: 0,
    total: 0,
    count: 0,
    skipped: 0,
    reason: '',
};

function list(v: unknown): string[] {
    return Array.isArray(v) ? v.map(String) : [];
}

/** Why a transfer ended, for a person. */
export function transferFailure(why: string): string {
    switch (why) {
        case 'cancelled':
            return t('The transfer was cancelled.');
        case 'expired':
            return t('Nobody confirmed in time. Start again when both devices are at hand.');
        case 'busy':
            return t('The other device is busy with another request. Try again in a minute.');
        case 'unsupported':
            return t('The other device cannot hand over its history.');
        case 'offline':
            return t('The other device is offline.');
        case 'unknown_device':
            return t("The other device's key is not known here yet. Try again in a minute.");
        case 'key_changed':
            return t("The other device's key changed while you were comparing. Nothing was sent.");
        case 'no_seal_key':
            return t('The other device is not ready yet. Try again in a minute.');
        case 'upload':
            return t('The history could not be uploaded.');
        case 'download':
            return t('The history could not be downloaded.');
        case 'bad_ticket':
        case 'bad_part':
            return t('What the other device sent could not be verified. Nothing was kept.');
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
    #presence: (title: string, subtitle: string) => Promise<boolean>;

    /**
     * `http`: the page's own PUT and GET, for the parts libtacky hands it
     * where its backend moves no files (the browser worker; `<Upload>` and
     * `<Download>`). The shells' backends move them themselves and never ask.
     */
    constructor(
        store: Store,
        http: { put: typeof httpPut; get: typeof httpGet } = { put: httpPut, get: httpGet },
        presence: (title: string, subtitle: string) => Promise<boolean> = confirmPresence,
    ) {
        this.#store = store;
        this.#presence = presence;
        const part = (a: Record<string, unknown>) => ({ acc: String(a.acc ?? ''), id: String(a.id ?? ''), index: Number(a.index ?? 0) });
        const failed = (a: Record<string, unknown>) => (err: unknown) =>
            void store.backend.request('historytransfer', 'part_failed', { ...part(a), reason: reason(err) }).catch(() => undefined);
        store.backend.on('historytransfer', 'Upload', (a) => {
            const headers: Record<string, string> = {};
            if (a.headers && typeof a.headers === 'object' && !Array.isArray(a.headers)) {
                for (const [k, v] of Object.entries(a.headers)) headers[k] = String(v);
            }
            http.put(String(a.url ?? ''), fromBase64(String(a.data ?? '')), {
                headers: { ...headers, 'Content-Type': 'application/octet-stream' },
                acc: String(a.acc ?? ''),
            }).then(() => store.backend.request('historytransfer', 'part_uploaded', part(a)).catch(() => undefined), failed(a));
        });
        store.backend.on('historytransfer', 'Download', (a) => {
            http.get(String(a.url ?? ''), { maxBytes: Number(a.max_bytes ?? 0), acc: String(a.acc ?? '') }).then(
                (body) =>
                    store.backend
                        .request('historytransfer', 'part_fetched', { ...part(a), data: toBase64(new Uint8Array(body)) })
                        .catch(() => undefined),
                failed(a),
            );
        });
        const on = (name: string, fn: (args: Record<string, unknown>) => void) => store.backend.on('historytransfer', name, fn);
        on('Requested', (a) => this.#code('sender', a));
        on('Accepted', (a) => this.#code('receiver', a));
        on('Progress', (a) => {
            if (!this.#mine(a)) return;
            this.#patch({ stage: 'working', phase: String(a.phase ?? ''), done: Number(a.done ?? 0), total: Number(a.total ?? 0) });
        });
        on('Done', (a) => {
            if (!this.#mine(a)) return;
            this.#patch({ stage: 'done', count: Number(a.count ?? 0), skipped: Number(a.skipped ?? 0) });
        });
        on('Failed', (a) => {
            if (!this.#mine(a)) return;
            this.#patch({ stage: 'failed', reason: String(a.reason ?? '') });
        });
    }

    get view(): TransferView | null {
        return this.#view;
    }

    subscribe(fn: () => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /** The picker: which of the account's other devices to ask. */
    open(acc: string): void {
        if (this.#view && this.#view.stage !== 'done' && this.#view.stage !== 'failed') return;
        this.#view = { ...EMPTY, acc, role: 'receiver', stage: 'pick' };
        this.#tell();
        this.#store.backend.request<TransferDevice[]>('historytransfer', 'devices', { acc }).then(
            (devices) => this.#atPick(acc) && this.#patch({ devices: Array.isArray(devices) ? devices : [] }),
            () => this.#atPick(acc) && this.#patch({ devices: [] }),
        );
    }

    /**
     * Right after this device signed in: the picker, unasked, once another
     * device of the account that can hand its history over is online. The
     * account's other devices and their caps arrive some seconds after the
     * session, so the list is asked for a few times; with none, nothing is
     * shown. Never over a transfer or a picker already on screen.
     */
    offer(acc: string, tries = 6, gapMs = 4000): void {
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
        this.#store.backend.request<string>('historytransfer', 'request', { acc: v.acc, jid }).then(
            (id) => {
                // <Accepted> or <Failed> may have come first: they carried the id.
                if (this.#view && this.#view.jid === jid && !this.#view.id) this.#patch({ id: String(id) });
            },
            (err: unknown) => this.#view?.stage === 'asking' && this.#patch({ stage: 'failed', reason: reason(err) }),
        );
    }

    /** "They match". */
    confirm(): void {
        const v = this.#view;
        if (!v || v.stage !== 'compare') return;
        const go = () => {
            this.#patch({ stage: 'working', phase: '', done: 0, total: 0 });
            this.#store.backend
                .request('historytransfer', 'confirm', { acc: v.acc, id: v.id })
                .catch((err: unknown) => this.#view?.id === v.id && this.#patch({ stage: 'failed', reason: reason(err) }));
        };
        // The device that hands its history over asks who is holding it
        // first, where the system has a prompt for that (Android): whoever
        // picked the phone up unlocked could otherwise send it to a device
        // of their own. Backed out of, the question stays on screen.
        if (v.role !== 'sender') return go();
        void this.#presence(
            t('Send encrypted history?'),
            t('To your device {device}', { device: v.label || v.jid.slice(v.jid.indexOf('/') + 1) }),
        ).then((ok) => {
            if (ok && this.#view?.id === v.id && this.#view.stage === 'compare') go();
        });
    }

    /** "They don't match", Cancel, or the sheet closed while a transfer is under way. */
    cancel(): void {
        const v = this.#view;
        if (!v) return;
        if (v.stage === 'pick' || v.stage === 'done' || v.stage === 'failed' || !v.id) {
            this.dismiss();
            return;
        }
        this.#store.backend.request('historytransfer', 'cancel', { acc: v.acc, id: v.id }).catch(() => undefined);
    }

    /** Put an ended transfer, or the picker, away. */
    dismiss(): void {
        this.#view = null;
        this.#tell();
    }

    #atPick(acc: string): boolean {
        return this.#view?.stage === 'pick' && this.#view.acc === acc;
    }

    #mine(a: Record<string, unknown>): boolean {
        const v = this.#view;
        if (!v || String(a.acc ?? '') !== v.acc) return false;
        const id = String(a.id ?? '');
        // The request's answer may not be in yet: the first event names the id.
        if (!v.id && v.role === 'receiver' && String(a.role ?? 'receiver') === 'receiver') v.id = id;
        return v.id === id;
    }

    #code(role: 'receiver' | 'sender', a: Record<string, unknown>): void {
        const acc = String(a.acc ?? '');
        const id = String(a.id ?? '');
        const v = this.#view;
        if (role === 'receiver') {
            if (!v || v.acc !== acc || v.role !== 'receiver' || (v.id && v.id !== id)) return;
        } else if (v && v.stage !== 'pick' && v.stage !== 'done' && v.stage !== 'failed') {
            // A transfer of our own is on screen: the request is not ours to show twice.
            void this.#store.backend.request('historytransfer', 'cancel', { acc, id }).catch(() => undefined);
            return;
        }
        const emoji = list(a.sas);
        const names = list(a.sas_names);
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
            sas: emoji.map((e, i) => ({ emoji: e, name: names[i] ?? '' })),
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
