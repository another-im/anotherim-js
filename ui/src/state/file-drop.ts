/**
 * Files dropped on the window, where the page cannot take them itself, and
 * the guard that keeps a drop the page did not take from loading in the
 * window.
 *
 * In a browser, and in the desktop shell on macOS and Windows and the
 * Android app, a file dropped on the open chat is an ordinary HTML5 drop:
 * `dataTransfer.files`, taken by the chat view and the composer. WebKitGTK
 * gives a page no file's contents any more (2.50.3, the workaround for
 * CVE-2025-13947), only its address as a link, so on Linux the desktop
 * shell takes the drop itself and says so here (`src-tauri/src/files.rs`,
 * `NATIVE_DROPS`): a drag coming over the window, going without a drop, and
 * the paths dropped, each of which the page then reads back through the
 * shell, which reads only what it saw dropped on this window
 * (`src-tauri/src/dropped.rs`) -- or, for a large one, has the shell hold
 * a copy by its path (`hold`). The chat view makes `File`s of them and
 * attaches them as it does a browser's drop (`views/chat-view.ts`).
 *
 * The guard (`installDropGuard`): a link or a file let fall on a part of
 * the page that did not take it was the webview's to handle, and a
 * webview's default for a dropped link or file is to load it in the
 * window: a PDF dragged from the GNOME desktop would replace the app's
 * page with WebKit's error page. So any drag the page left
 * alone is refused at the document, unless it is over a text field, whose
 * own drop (text dragged into it) loads nothing. The shell refuses such a
 * navigation as well (`src-tauri/src/navigation.rs`).
 */

import { ownLabel } from '../protocol/tauri-transport.js';
import { heldFile } from './held-file.js';

/** What the shell says about a drag of files over the window. */
export type ShellDrop =
    | { stage: 'enter' }
    | { stage: 'leave' }
    | { stage: 'drop'; paths: string[]; folders?: number; sizes?: number[] };

/** The shell's side of a drop: its events, and a dropped file's bytes. */
export interface DropShell {
    /** Every drag of files over this window, as the shell sees it. */
    onDrop(fn: (d: ShellDrop) => void): void;
    /** The bytes of a file just dropped, by the path the drop named. */
    read(path: string): Promise<Uint8Array>;
    /**
     * A file just dropped copied where the shell holds it for the page
     * (`file_dropped_hold`), never read into the page: its path there and
     * size. Absent: every file is read.
     */
    hold?(path: string): Promise<{ path: string; size: number }>;
    /** Let go of a copy `hold` made, its file not sent (`file_dropped_release`). */
    release?(path: string): Promise<void>;
}

/**
 * A dropped file past this many bytes is held by the shell, not read into
 * the page (`DropShell.hold`): a video of hundreds of MB read whole can
 * take the window down. Below it a file is read, so a picture gets its preview.
 */
export const HOLD_OVER = 32 * 1024 * 1024;

let shell: DropShell | null = null;
const listeners = new Set<(d: ShellDrop) => void>();

/** The shell that takes drops, where there is one (the desktop app on Linux; a test's fake). */
export function useShellDrops(s: DropShell | null): void {
    shell = s;
    s?.onDrop((d) => {
        if (shell !== s) return;
        for (const fn of [...listeners]) fn(d);
    });
}

/** Hear the shell's drops (the chat view); the unsubscription. */
export function onShellDrop(fn: (d: ShellDrop) => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
}

/** A file's name: the last part of its path. */
export function nameOf(path: string): string {
    return path.split(/[\\/]/).filter(Boolean).at(-1) ?? '';
}

/**
 * The types a dropped file is given by its extension, which is all a path
 * says: a browser's drop has the type the system gives, and without one a
 * picture would go out with no preview and a video with no poster. The
 * kinds a chat sends most; anything else is left untyped, as a browser
 * leaves a file it does not know.
 */
const TYPES: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    avif: 'image/avif',
    bmp: 'image/bmp',
    heic: 'image/heic',
    heif: 'image/heif',
    tif: 'image/tiff',
    tiff: 'image/tiff',
    mp3: 'audio/mpeg',
    m4a: 'audio/mp4',
    aac: 'audio/aac',
    ogg: 'audio/ogg',
    oga: 'audio/ogg',
    opus: 'audio/opus',
    flac: 'audio/flac',
    wav: 'audio/wav',
    weba: 'audio/webm',
    mp4: 'video/mp4',
    m4v: 'video/mp4',
    mov: 'video/quicktime',
    webm: 'video/webm',
    mkv: 'video/x-matroska',
    ogv: 'video/ogg',
    pdf: 'application/pdf',
    txt: 'text/plain',
    zip: 'application/zip',
    odt: 'application/vnd.oasis.opendocument.text',
    ods: 'application/vnd.oasis.opendocument.spreadsheet',
    odp: 'application/vnd.oasis.opendocument.presentation',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    epub: 'application/epub+zip',
};

/** The type of a file called `name`, by its last extension; '' for one not known. */
export function typeOf(name: string): string {
    const dot = name.lastIndexOf('.');
    return dot > 0 ? (TYPES[name.slice(dot + 1).toLowerCase()] ?? '') : '';
}

/**
 * The files of an HTML5 drop, folders left out and counted. A folder
 * dragged from a file manager comes in `dataTransfer.files` as a `File` like
 * any other (Windows' WebView2, macOS's WebKit), whose bytes can never be
 * read: queued, it failed with the engine's own words. Only the drop's
 * entries tell one apart (`webkitGetAsEntry`, read while the drop lasts);
 * where they are not given or do not line up with the files, every file is
 * taken as one.
 */
export function droppedFiles(transfer: Pick<DataTransfer, 'files' | 'items'> | null | undefined): { files: File[]; folders: number } {
    const all = [...(transfer?.files ?? [])];
    const items = [...(transfer?.items ?? [])].filter((i) => i.kind === 'file');
    if (items.length !== all.length) return { files: all, folders: 0 };
    const files: File[] = [];
    let folders = 0;
    all.forEach((f, i) => {
        if (items[i]?.webkitGetAsEntry?.()?.isDirectory) folders++;
        else files.push(f);
    });
    return { files, folders };
}

/**
 * The files at `paths`, read through the shell, in the drop's order; the
 * names of those that could not be read (a file the sandbox does not let
 * the app see, one gone since) beside them.
 */
export async function readDropped(
    s: Pick<DropShell, 'read' | 'hold'>,
    paths: readonly string[],
    sizes: readonly number[] = [],
): Promise<{ files: File[]; failed: string[] }> {
    const files: File[] = [];
    const failed: string[] = [];
    for (const [i, path] of paths.entries()) {
        const name = nameOf(path);
        try {
            if (s.hold && (sizes[i] ?? 0) > HOLD_OVER) {
                const held = await s.hold(path);
                files.push(heldFile(name, typeOf(name), { path: held.path, share: '', size: held.size, durationMs: 0 }));
                continue;
            }
            const bytes = await s.read(path);
            files.push(new File([bytes as BlobPart], name, { type: typeOf(name) }));
        } catch (err) {
            console.warn('anotherim: a dropped file could not be read', path, err);
            failed.push(name);
        }
    }
    return { files, failed };
}

/**
 * Whether the desktop shell takes the files dropped on its window, by the
 * webview's user agent: WebKitGTK's (`X11; Linux`, under Wayland too, and
 * the BSDs' `X11`), as the shell's `NATIVE_DROPS` says for any Unix but
 * macOS and Android. macOS's WebKit and Windows' WebView2 hand the page an
 * ordinary drop.
 */
export function shellTakesDrops(userAgent: string): boolean {
    return /\b(X11|Linux)\b/.test(userAgent) && !/\bAndroid\b/.test(userAgent);
}

/** The shell's reader, for the chat view: null where the page takes drops itself. */
export function shellDrops(): DropShell | null {
    return shell;
}

/** The desktop shell's drops: `file-drop`, and `file_dropped` for the bytes. */
export const tauriDrops: DropShell = {
    onDrop(fn) {
        // This window's drops alone: a listener with no target hears those on every other page window too.
        const label = ownLabel();
        void import('@tauri-apps/api/event').then(({ listen }) =>
            listen<ShellDrop>('file-drop', (e) => fn(e.payload), label ? { target: { kind: 'AnyLabel', label } } : undefined),
        );
    },
    async read(path) {
        const { invoke } = await import('@tauri-apps/api/core');
        return new Uint8Array(await invoke<ArrayBuffer>('file_dropped', { path }));
    },
    async hold(path) {
        const { invoke } = await import('@tauri-apps/api/core');
        return invoke<{ path: string; size: number }>('file_dropped_hold', { path });
    },
    async release(path) {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('file_dropped_release', { path });
    },
};

/**
 * Bringing the window forward once a drop has put files in the chat's draft
 * (else the app stays in the background):
 * the desktop shell's `window_drop_raise`, which answers only just after a
 * file drop on the window (`src-tauri/src/dropped.rs`). None in a browser
 * or the Android app, where a drop needs no window brought forward.
 */
let raiser: (() => void) | null = null;

/** The shell's way to bring the window forward after a drop; null for none. */
export function useDropRaise(fn: (() => void) | null): void {
    raiser = fn;
}

/** Ask the shell to bring the window forward for the files just dropped. */
export function raiseForDrop(): void {
    raiser?.();
}

/** The desktop shell's: `window_drop_raise`. */
export function tauriDropRaise(): void {
    void import('@tauri-apps/api/core').then(({ invoke }) => invoke('window_drop_raise')).catch(() => undefined);
}

/** Whether the drag's target, inside any shadow root, is a field that takes text. */
function overTextField(e: Event): boolean {
    const target = e.composedPath()[0];
    if (!(target instanceof Element)) return false;
    if (target instanceof HTMLTextAreaElement) return true;
    if (target instanceof HTMLInputElement) return !['button', 'checkbox', 'radio', 'range', 'color', 'file', 'image', 'submit', 'reset', 'hidden'].includes(target.type);
    return target instanceof HTMLElement && target.isContentEditable;
}

/** Whether a drag carries files, or the links WebKitGTK now gives for them. */
function carriesFiles(transfer: DataTransfer | null): boolean {
    const types = transfer?.types ?? [];
    return types.includes('Files') || types.includes('text/uri-list');
}

/**
 * Take, at the document, every drag and drop nothing on the page took (its
 * `dragover` and its `drop` not cancelled on the way up), except over a
 * text field: the webview then has nothing of its own to do with it, and
 * never loads a dropped link or file in the window. The cursor says no
 * drop there -- but where the shell takes drops (`useShellDrops`) a drag of
 * files is let drop anywhere, since GTK delivers a drop to the shell only
 * when the webview said it would take it, and the shell's drop is then the
 * page's attachment (or nothing, with no chat open) and never the
 * webview's. Returns the uninstall.
 */
export function installDropGuard(doc: Pick<Document, 'addEventListener' | 'removeEventListener'> = document): () => void {
    const over = (e: Event) => {
        if (e.defaultPrevented || overTextField(e)) return;
        e.preventDefault();
        const transfer = (e as DragEvent).dataTransfer;
        if (transfer) transfer.dropEffect = shell && carriesFiles(transfer) ? 'copy' : 'none';
    };
    const drop = (e: Event) => {
        if (e.defaultPrevented || overTextField(e)) return;
        e.preventDefault();
    };
    doc.addEventListener('dragover', over);
    doc.addEventListener('drop', drop);
    return () => {
        doc.removeEventListener('dragover', over);
        doc.removeEventListener('drop', drop);
    };
}
