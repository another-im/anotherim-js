import type { InboundFrame, OutboundFrame } from './frames.js';

/**
 * How frames reach a backend. Two implementations exist: `MockTransport`,
 * which answers in-page while the UI is built, and `WorkerTransport`, which
 * carries the same frames to Tacky under Emscripten in a Web Worker (plan
 * stage 5).
 *
 * Deliberately not a WebSocket to an XMPP server: this client is a host of the
 * *backend's* protocol, not an XMPP implementation of its own. The XMPP socket
 * belongs to `another-xmpp-session` behind the worker.
 */
export interface Transport {
    /**
     * Called by `Backend` once, before anything is sent. `onClosed` is for a
     * backend that goes away after `start` resolved -- a worker's `fatal`,
     * its `error`, framing that can no longer be trusted: nothing more will
     * arrive, and the page must stop waiting. A
     * failure before that rejects `start` instead.
     */
    start(onFrame: (frame: InboundFrame) => void, onClosed?: (reason: string) => void): Promise<void>;

    /** Deliver one frame. Must not throw for a backend that is merely busy. */
    send(frame: OutboundFrame): void;

    /** Tear down. A transport that has stopped never calls `onFrame` again. */
    stop(): Promise<void>;

    /**
     * A way for bytes to cross into the backend's filesystem and back, for
     * the calls that take a path -- a backup to restore, a backup written.
     * Absent on a transport whose backend has no filesystem the page can
     * reach; the views then say the feature is not in this build.
     */
    readonly files?: TransportFiles;

    /**
     * The backend makes HTTP uploads itself from a path (`-transfer builtin`,
     * the Tauri shells): a file sent goes to `message send_file -path`, so
     * the backend writes the row first and keeps it -- `uploading`, then
     * `failed` with `message retry_upload` -- across restarts. Absent where
     * the page carries the bytes (the browser tab, whose worker has no
     * sockets): there the row exists only once the page's upload is up.
     */
    readonly hostUploads?: boolean;
    /** How long a tray's file lies before it goes up ahead of Send, ms; 3 s where absent (the mock's is none). */
    readonly stageWaitMs?: number;

    /**
     * The backend is libtacky's browser build (the wasm worker), which lacks
     * what needs a socket of its own (a keyring, for one): the views say
     * "Not available in the browser" for what it does not carry. Absent
     * elsewhere.
     */
    readonly browser?: boolean;
}

/** What one `TransportFiles.outboxTrim` did and left, in bytes and files. */
export interface OutboxTrim {
    /** Files removed. */
    removed: number;
    /** Their bytes. */
    freed: number;
    /** The bytes still kept afterwards, the pending ones included. */
    left: number;
    /** The bytes of the files named to keep, whatever the cap. */
    pending: number;
}

/**
 * The backend's filesystem is not the page's: under Emscripten it is the
 * worker's own tree, in the desktop shell it is the real disk behind a
 * process boundary, and in a browser a `File` has bytes but no path at all.
 * These three moves are all the page needs: leave a file where the backend
 * will find it, name a place for the backend to write one, and fetch what it
 * wrote. Paths are the backend's, opaque to the page, and the files are
 * scratch -- `take` removes what it reads.
 */
/**
 * How `save` and `saveFrom` hand a file out: `quiet`, into the downloads
 * folder with no dialog ("Open"); `folder`, into the folder `pickFolder`
 * gave, with no dialog and never over a file there ("Save all").
 */
export interface SaveOptions {
    quiet?: boolean;
    folder?: string;
}

export interface TransportFiles {
    /** Write `bytes` where the backend can open them; the backend's path for them. */
    put(name: string, bytes: Uint8Array): Promise<string>;
    /** A path the backend may write a file called `name` to, for `take` later. */
    scratch(name: string): Promise<string>;
    /**
     * Write `bytes` somewhere the backend can open them for as long as a
     * message names them: a file sent from here, which a failed upload is
     * retried from after a restart. Not scratch -- the shell keeps it in the
     * app's data, not its cache. Absent: `put` is all there is.
     */
    keep?(name: string, bytes: Uint8Array): Promise<string>;
    /**
     * Write `blob` where `put` (`xfer`) or `keep` (`outbox`) would have
     * written its bytes, a slice at a time (a stream: as it comes): the path. Neither the page nor
     * one IPC message ever holds the whole file -- a 720 MB file picked to
     * send, read whole and handed over as one body, can take the window
     * down and never reach the backend. Absent: `put` and `keep`
     * are all there is (`writeFile` falls back to them).
     */
    write?(place: 'xfer' | 'outbox', name: string, blob: Blob | ReadableStream<Uint8Array>): Promise<string>;
    /**
     * Hand the reader a file already on the backend's disk, in the transfer
     * folder (`write`'s, or one the backend wrote at a `scratch` path), the
     * way `save` hands out bytes: moved where the save dialog says, or
     * quietly into the downloads folder. Its bytes never come into the page
     * (a file of hundreds of MB read back and handed over whole can take
     * the window down). Absent where the host has no such door.
     */
    saveFrom?(path: string, name: string, options?: SaveOptions): Promise<string>;
    /**
     * "Save all": the host's folder chooser, once (the desktop shell's
     * `file_pick_folder`); the folder picked, `id` to name it to `save` and
     * `saveFrom` (`folder`), `path` for the notice. Rejects with
     * `SAVE_CANCELLED` when the chooser was closed. Absent: every file goes
     * to the downloads folder.
     */
    pickFolder?(): Promise<{ id: string; path: string }>;
    /**
     * Move a file the Android shell holds for the page (a share from
     * another app, `state/held-file.ts`) to where `keep` would have written
     * it, under `name`; the path. The bytes never cross into the page.
     * Absent where no shell holds
     * files for the page.
     */
    adopt?(path: string, name: string): Promise<string>;
    /**
     * `adopt` for a picture: a copy goes there, with `clean` without what is
     * written beside the picture (protocol/photo-meta.ts, in the shell's
     * Rust: photo_meta.rs), and the file stays at `path`, should it be sent
     * the other way after all. `unread`: such data may be in it and could
     * not be taken out. `unsure`: of no told type; one that is no picture by
     * its first bytes is moved as `adopt` does (`moved`). Absent in an older shell.
     */
    adoptPhoto?(path: string, name: string, clean: boolean, unsure?: boolean): Promise<{ path: string; size: number; unread: boolean; moved?: boolean }>;
    /** The clean JPEG in a camera's raw the shell holds at `path` (protocol/photo-meta.ts `rawJpeg`); empty for any other file. Absent in an older shell. */
    photoJpeg?(path: string): Promise<Uint8Array>;
    /**
     * Bring what `keep` has written under `cap` bytes, oldest files first,
     * never one of `keep` -- the paths of the rows whose upload has not
     * succeeded (`message pending_uploads`), which a Retry is sent from. A
     * cap of 0 clears every copy that is not pending. Present only where
     * `keep` is a folder of the shell's own; the browser has neither.
     */
    outboxTrim?(cap: number, keep: readonly string[]): Promise<OutboxTrim>;
    /**
     * What the shell keeps readable of `acc`, logged out (`account_files_forget`):
     * its notices' pictures, and of `paths` the files that are the shell's
     * copies of sent ones or the backend's downloads, nothing else; `all`:
     * every one of these (no account is left). What could not go yet: paths,
     * and `acc` for its pictures.
     */
    forget?(acc: string, paths: readonly string[], all: boolean): Promise<string[]>;
    /** The bytes `keep` has written and not yet removed. */
    outboxUsage?(): Promise<number>;
    /** The bytes the backend left at `path`, which is removed. */
    take(path: string): Promise<Uint8Array>;
    /**
     * A sealed `file <Transfer>`'s file (the browser worker's libtacky,
     * `-transfer-sealed`: a Megolm or Matrix file's ciphertext, or a Delta
     * Chat mail's, never its key), which only the backend's tree holds: its bytes for the page's
     * PUT (`readSealed`), or a GET's body written there (`writeSealed`).
     * Absent where the backend moves its own files.
     */
    readSealed?(path: string): Promise<Uint8Array>;
    writeSealed?(path: string, bytes: Uint8Array): Promise<void>;
    /**
     * Remove what `put` left at `path`, once the backend is done with it.
     * A restore's copy is the whole backup -- in a plain one the passwords
     * in the clear -- and was otherwise kept for good in the
     * shell's cache, or in the worker's memory until a reload. A path
     * already gone is not an error.
     */
    drop?(path: string): Promise<void>;
    /**
     * Hand a file to the user to keep, where the host has a better way than
     * the page's own download: the desktop shell asks where with the
     * platform's save dialog, starting in the downloads folder with `name`.
     * Resolves to the path it went to, for the notice; rejects with
     * `SAVE_CANCELLED` when the dialog was closed without a choice, which
     * is nothing to report (`saveCancelled`). `quiet` skips the dialog and
     * puts the file in the downloads folder under a fresh name: "Open",
     * which only needs a copy to hand the opener.
     */
    save?(name: string, bytes: Uint8Array, options?: SaveOptions): Promise<string>;
    /**
     * The picture on the host's clipboard as PNG bytes, or null when there
     * is none: the desktop shell's answer to a paste the webview handed
     * over empty (a copied screenshot on WebKitGTK).
     */
    clipboardImage?(): Promise<Uint8Array | null>;
    /**
     * Put a picture, its bytes as they are and their type, on the host's
     * clipboard: the desktop shell's `clipboard_put_image`, which does it
     * on macOS (the bytes, a PNG and a TIFF), where the webview's own
     * clipboard takes no picture, and on Linux (the bytes and a PNG), where
     * the webview's holds the page while it re-encodes the picture; it
     * rejects elsewhere.
     */
    putClipboardImage?(bytes: Uint8Array, mime: string): Promise<void>;
    /**
     * A picture as a sticker: lossless WebP fitted into 512 px, from the
     * shell's `sticker_webp` (src-tauri/src/sticker_webp.rs). Rejects when
     * it cannot be made, and the caller keeps the original
     * (state/sticker-webp.ts). Absent: the page uses a canvas.
     */
    stickerWebp?(bytes: Uint8Array): Promise<Uint8Array>;
    /**
     * Open a file `save` put down, with the platform's own opener: the
     * desktop shell's `file_open`, which takes a file directly in the
     * downloads folder or one this run of the shell saved wherever its
     * dialog put it, and nothing else. A webview gives the page no window of its
     * own to open a blob in.
     */
    open?(path: string): Promise<void>;
}

/**
 * What the desktop shell's `file_save` rejects with when its save dialog
 * was closed without a choice (`files.rs` `CANCELLED`): nothing was saved,
 * and the reader, who closed it, is told nothing.
 */
export const SAVE_CANCELLED = 'cancelled';

/** Whether `err` is a save the reader cancelled (`SAVE_CANCELLED`). */
export function saveCancelled(err: unknown): boolean {
    return (err instanceof Error ? err.message : String(err)) === SAVE_CANCELLED;
}

/**
 * `blob` written where the backend can open it, by `files.write` a slice
 * at a time where the host has it, else read whole and handed to `keep`
 * (`outbox`, when there is one) or `put`; the backend's path.
 */
export async function writeFile(
    files: Pick<TransportFiles, 'put' | 'keep' | 'write'>,
    place: 'xfer' | 'outbox',
    name: string,
    blob: Blob | ReadableStream<Uint8Array>,
): Promise<string> {
    if (files.write) return files.write(place, name, blob);
    const bytes = new Uint8Array(await (blob instanceof Blob ? blob : new Response(blob)).arrayBuffer());
    return place === 'outbox' && files.keep ? files.keep(name, bytes) : files.put(name, bytes);
}
