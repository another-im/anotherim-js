import { heldOf } from '../state/held-file.js';
import { localUrl } from '../state/attachments.js';
import { drafts, type QueuedFile } from '../state/drafts.js';
import { cloudText, DraftFileError } from '../state/draft-files.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { openOrSave } from './chat-actions.js';
import { openMediaViewer, viewerKind, type ViewerItem } from './media-viewer.js';

/*
 * A tap on a file, wherever it is: in a message (received or sent), or in a
 * composer's tray before Send. One way for all of them: a picture, a video
 * or a sound opens in the media viewer, with the files about it an album; any
 * other file is the Open or Save… question (chat-actions.ts `openOrSave`),
 * which keeps a .xdc from other apps. A file of ours with no url is read where
 * the page lent it (`localUrl`, `Store.lendFile`), the way any attachment is.
 */

/** What a tap needs of a file: where it is read, and what it is. */
export interface TapFile {
    /** Unique among the files tapped through. */
    key: string;
    url: string;
    name: string;
    mime: string;
    size: number;
    /** The attachment's `type` and `kind`, where it is one. */
    type?: string;
    kind?: string;
}

/** Where a tap on `f` goes: the viewer, or the Open or Save… question. */
export function tapAim(f: Pick<TapFile, 'type' | 'mime' | 'kind'>): 'viewer' | 'file' {
    return viewerKind({ type: f.type ?? '', mime: f.mime, kind: f.kind ?? '' }) ? 'viewer' : 'file';
}

/**
 * `files[at]` tapped: the viewer on it, its neighbours that the viewer shows
 * an album in their order; else Open or Save…. `acc`: the account the files
 * are in (a .xdc's Add to apps).
 */
export function openTapped(store: Store, files: readonly TapFile[], at: number, acc = ''): 'viewer' | 'file' | null {
    const f = files[at];
    if (!f) return null;
    if (tapAim(f) === 'file') {
        void openOrSave(store, { url: f.url, name: f.name, mime: f.mime }, acc);
        return 'file';
    }
    const items: ViewerItem[] = [];
    for (const x of files) {
        const kind = viewerKind({ type: x.type ?? '', mime: x.mime, kind: x.kind ?? '' });
        if (kind) items.push({ key: x.key, url: x.url, mime: x.mime, name: x.name, kind, author: '', ts: 0, poster: '', duration: 0, size: x.size });
    }
    openMediaViewer(store, items, Math.max(0, items.findIndex((i) => i.key === f.key)));
    return 'viewer';
}

/** A tray tile's address (`localUrl`): what its file is read by until it is sent. */
export function trayUrl(id: string): string {
    return localUrl('tray', id);
}

/**
 * The bytes a tray tile is read from: its file; a share the Android shell
 * holds has none in the page, and only its picture (the shell's own) can be
 * shown -- null for any other.
 */
function trayBytes(f: QueuedFile): Blob | null {
    if (!heldOf(f.file)) return f.file;
    return f.preview.startsWith('data:') ? dataBlob(f.preview) : null;
}

function dataBlob(url: string): Blob | null {
    const m = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(url);
    if (!m) return null;
    const raw = m[2] ? atob(m[3]!) : decodeURIComponent(m[3]!);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return new Blob([bytes], { type: m[1] || 'application/octet-stream' });
}

/** A tile of another device's file tapped: fetched and checked now (state/draft-files.ts), then opened as any other; said where it cannot be had. */
async function openCloud(store: Store, f: QueuedFile, acc: string): Promise<void> {
    const files = drafts(store).files;
    if (!files) return;
    try {
        const file = await files.fetch(f.id);
        // Taken out of the draft meanwhile.
        if (!files.cloud(f.id)) return;
        const url = trayUrl(f.id);
        const about = { key: url, url, name: f.name, mime: f.mime, size: f.size };
        store.lendFile(url, file, tapAim(about) === 'file');
        openTapped(store, [about], 0, acc);
    } catch (err) {
        store.ui.toast(err instanceof DraftFileError && err.why === 'gone' ? cloudText({ name: f.name, cloud: 'gone' }) : t('Could not load {name}', { name: f.name }), 4000);
    }
}

/**
 * A tile of a composer's tray tapped, before Send: as the same file in a
 * message would be (`openTapped`), the tray's pictures, videos and sounds an
 * album in the tray's order. Each file is lent to the store under its
 * tile's address first, given back when it leaves the tray (`dropQueued`,
 * `sendQueued`).
 */
export function tapTray(store: Store, tray: readonly QueuedFile[], id: string, acc = ''): 'viewer' | 'file' | null {
    const cloud = tray.find((f) => f.id === id && f.cloud);
    if (cloud) {
        if (cloud.cloud === 'up') void openCloud(store, cloud, acc);
        else store.ui.toast(cloudText(cloud), 4000);
        return null;
    }
    const files: TapFile[] = [];
    for (const f of tray) {
        if (f.cloud) continue;
        const bytes = trayBytes(f);
        if (!bytes) continue;
        const url = trayUrl(f.id);
        store.lendFile(url, bytes, tapAim(f) === 'file');
        files.push({ key: url, url, name: f.name, mime: f.mime || bytes.type, size: f.size });
    }
    return openTapped(store, files, files.findIndex((x) => x.key === trayUrl(id)), acc);
}
