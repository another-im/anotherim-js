import type { Store } from './store.js';
import { Observable, errorText } from './observable.js';
import { idbAppShelf, memoryAppShelf, type AppRecord, type AppShelf } from './app-shelf.js';
import { writeFile } from '../protocol/transport.js';
import type { WebxdcArchive } from '../protocol/generated/api.js';
import { WEBXDC_MIME } from '../protocol/webxdc.js';
import { bytesToBase64 } from '../apphost/protocol.js';
import { iconUrl, refusalText } from './webxdc.js';
import { t } from '../i18n/index.js';

/*
 * The apps the user saved here, for the Media sheet's Apps tab (DESIGN §5 of
 * webapps-1212, the owner's ruling): kept exactly as the saved GIFs are
 * (state/gifs.ts) -- one row per .xdc on this installation's shelf
 * (app-shelf.ts), keyed by the SHA-256 of its bytes, newest first, bounded
 * in count and in bytes -- and a tap on one sends it into the open chat as
 * an app (`webxdc send_app`). "Save app" on an app's card keeps its bytes
 * as Save GIF does; "Add from file…" keeps a picked one. Name and icon come
 * from libtacky's bounded reader (`webxdc inspect`); the page reads no zip.
 * Nothing here asks any server for anything.
 */

/** One saved app, as the Apps tab draws it. */
export interface SavedApp {
    id: string;
    name: string;
    file: string;
    icon: string;
    source: string;
    bytes: number;
    added: number;
}

export interface AppStore {
    /** The saved apps, newest first; [] until read (the read is started, and `subscribe` told). */
    list(): SavedApp[];
    subscribe(fn: () => void): () => void;
    /** Send a saved app into the open chat (`acc`, `chat` must be it). */
    sendSaved(acc: string, chat: string, id: string): Promise<void>;
    /** Send a picked .xdc into a chat as an app. */
    sendFile(acc: string, chat: string, file: File): Promise<void>;
    /** Keep a picked .xdc. */
    addFile(file: File): Promise<void>;
    /** Keep an app from a message: its bytes fetched (decrypted) as Save… fetches them. */
    saveFromMessage(a: { url: string; name?: string }): Promise<void>;
    remove(id: string): Promise<void>;
    /** Every saved app gone (Start over). */
    clear(): Promise<void>;
}

/** How many saved apps are kept, and how many bytes of them. */
export const APPS_MAX = 100;
export const APPS_MAX_BYTES = 256 * 1024 * 1024;
/** One app's most: libtacky's reader refuses a bigger archive (32 MiB). */
export const APP_MAX_BYTES = 32 * 1024 * 1024;

async function sha256Hex(blob: Blob): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** A file name ending .xdc. */
function xdcName(name: string): string {
    const base = (name || 'app').split(/[\\/]/).pop() || 'app';
    return /\.xdc$/i.test(base) ? base : `${base}.xdc`;
}

/** A chat an app cannot go to: a secret one (OTR's, Telegram's) carries text alone. */
function secretChat(store: Store, acc: string, chat: string): boolean {
    const row = store.state.chats.find((c) => c.acc === acc && c.jid === chat);
    return row?.kind === 'secret' || row?.kind === 'mtproto';
}

class Apps extends Observable implements AppStore {
    #store: Store;
    #shelf: AppShelf;
    #rows: AppRecord[] | null = null;
    #reading: Promise<void> | null = null;

    constructor(store: Store, shelf: AppShelf) {
        super();
        this.#store = store;
        this.#shelf = shelf;
    }

    list(): SavedApp[] {
        if (!this.#rows) {
            void this.#read();
            return [];
        }
        return this.#rows.map(({ blob: _blob, ...a }) => a);
    }

    #read(): Promise<void> {
        this.#reading ??= this.#shelf.all().then(
            (rows) => {
                this.#rows = rows.sort((a, b) => b.added - a.added);
                this.changed();
            },
            (err: unknown) => {
                console.warn('anotherim: saved apps not read', errorText(err));
                this.#rows = [];
                this.changed();
            },
        );
        return this.#reading;
    }

    /** What libtacky's reader says of the archive: handed over by path where the backend has files, else whole. */
    async #inspect(blob: Blob, name: string): Promise<WebxdcArchive> {
        const acc = this.#store.state.activeAccount;
        const files = this.#store.backend.files;
        const webxdc = this.#store.api.wire.webxdc;
        if (files) return webxdc.inspect({ acc, path: await writeFile(files, 'xfer', name, blob) });
        return webxdc.inspect({ acc, data: bytesToBase64(new Uint8Array(await blob.arrayBuffer())) });
    }

    async saveFromMessage(a: { url: string; name?: string }): Promise<void> {
        try {
            const bytes = await this.#store.attachmentBytes(a.url);
            await this.#add(new Blob([bytes as BlobPart], { type: WEBXDC_MIME }), xdcName(a.name ?? ''));
            this.#store.ui.toast(t('App saved'));
        } catch (err) {
            this.#store.ui.toast(t('Could not save the app: {why}', { why: errorText(err) }), 5000);
        }
    }

    async addFile(file: File): Promise<void> {
        try {
            if (!/\.xdc$/i.test(file.name)) throw new Error(t('An app is a .xdc file.'));
            await this.#add(new Blob([file], { type: WEBXDC_MIME }), xdcName(file.name));
            this.#store.ui.toast(t('App saved'));
        } catch (err) {
            this.#store.ui.toast(t('Could not save the app: {why}', { why: errorText(err) }), 5000);
        }
    }

    /** Keep `blob` (the same bytes again move to the front); the oldest dropped past the bounds, said so. */
    async #add(blob: Blob, file: string): Promise<void> {
        if (blob.size > APP_MAX_BYTES) throw new Error(t('This app is too large to open.'));
        await this.#read();
        const id = await sha256Hex(blob);
        const meta = await this.#inspect(blob, file);
        const rec: AppRecord = {
            id,
            name: (meta.name || file.replace(/\.xdc$/i, '')).slice(0, 200),
            file,
            icon: iconUrl(meta),
            source: /^https?:\/\//i.test(meta.source_code_url ?? '') ? meta.source_code_url : '',
            bytes: blob.size,
            added: Date.now(),
            blob,
        };
        await this.#shelf.put(rec);
        const kept = (this.#rows ?? []).filter((r) => r.id !== id);
        kept.unshift(rec);
        const over: AppRecord[] = kept.splice(APPS_MAX);
        let total = kept.reduce((n, r) => n + r.bytes, 0);
        while (total > APPS_MAX_BYTES && kept.length > 1) {
            const r = kept.pop()!;
            total -= r.bytes;
            over.push(r);
        }
        for (const r of over) await this.#shelf.delete(r.id).catch(() => undefined);
        this.#rows = kept;
        this.changed();
        if (over.length) this.#store.ui.toast(t('The oldest saved app was removed to make room.'), 4000);
    }

    async sendSaved(acc: string, chat: string, id: string): Promise<void> {
        await this.#read();
        const r = this.#rows?.find((x) => x.id === id);
        if (!r) throw new Error(t('This app is no longer saved.'));
        await this.sendFile(acc, chat, new File([r.blob], r.file, { type: WEBXDC_MIME }));
    }

    async sendFile(acc: string, chat: string, file: File): Promise<void> {
        if (secretChat(this.#store, acc, chat)) {
            this.#store.ui.toast(t('A secret chat carries text only.'), 5000);
            return;
        }
        const files = this.#store.backend.files;
        if (!files) {
            this.#store.ui.toast(t('Apps cannot be sent from here.'), 5000);
            return;
        }
        try {
            const path = await writeFile(files, 'outbox', xdcName(file.name), file);
            await this.#store.api.wire.webxdc.send_app({ acc, jid: chat, path });
        } catch (err) {
            this.#store.ui.toast(t('Could not send the app: {why}', { why: refusalText(err) }), 5000);
        }
    }

    async remove(id: string): Promise<void> {
        await this.#shelf.delete(id);
        if (this.#rows) this.#rows = this.#rows.filter((r) => r.id !== id);
        this.changed();
    }

    async clear(): Promise<void> {
        this.#rows = [];
        this.changed();
        await this.#shelf.clear().catch(() => undefined);
    }
}

/** The saved apps of this installation; `shelf` for a test. */
export function apps(store: Store, shelf?: AppShelf): AppStore {
    return store.feature('apps', () => new Apps(store, shelf ?? idbAppShelf() ?? memoryAppShelf()));
}
