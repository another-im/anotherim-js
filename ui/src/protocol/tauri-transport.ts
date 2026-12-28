import type { InboundFrame, OutboundFrame } from './frames.js';
import { checkInbound, parseInbound } from './frames.js';
import { frameShape } from './log-shape.js';
import type { Transport, TransportFiles } from './transport.js';
import { t } from '../i18n/index.js';
import { windowAttention } from '../state/window-attention.js';

/** Tauri's `invoke`, kept once `start` has loaded it. */
type Invoke = typeof import('@tauri-apps/api/core').invoke;

/**
 * Frames to and from `libtacky.a` linked into the Tauri shell -- the **fourth
 * host** of the JSON protocol, beside anotherim-desktop (the same archive, in a Qt
 * process), anotherim-gtk (a `tackyd-json` child process) and the browser
 * worker (Tacky under Emscripten, `worker-transport.ts`).
 *
 * The Rust side is `src-tauri/src/lib.rs`, a safe binding over the three C
 * functions in libtacky's `embed/tacky.h`. Nothing about the protocol
 * changes: the same `["module","method",{args},token]` goes down, the same
 * `result`/`error`/`event` come back. Only the pipe is different.
 *
 * Two shapes on the Tauri side, both deliberate:
 *
 * - **send is a command**, `invoke('tacky_send', {frame})`, because
 *   `tacky_send` queues and returns and there is nothing to await;
 * - **receive is an event**, `listen('tacky://frames')`, because the backend
 *   emits on its own thread whenever it likes -- replies and broadcasts alike.
 *   Each event is a run of frames, a JSON array of them as the backend wrote
 *   them (`src-tauri/src/frame_batch.rs`): one evaluation in the webview for
 *   a stanza's frames or a burst's rather than one for each, and the page's
 *   work for the run in one task. A frame the shell found not to be JSON
 *   comes as a string, and is reported here as before.
 *
 * Tauri's own API is imported lazily so a browser build never pulls it in.
 */
/**
 * The headers of a file's bytes on their way to `files.rs`: its name, and
 * how many bytes the page sent (`src-tauri/src/ipc_body.rs` checks the body
 * against it, so bytes lost on the way are an error, not an empty file).
 * The name is percent-encoded, and `ipc_body::name` decodes it: Tauri's
 * `invoke` makes its request with `fetch`, whose headers take ISO-8859-1
 * alone, so a Cyrillic name would throw before anything was sent. The name
 * the backend sends over XMPP is `File.name` itself, never this one.
 */
export function bodyHeaders(name: string, bytes: Uint8Array): Record<string, string> {
    return { 'x-name': encodeURIComponent(name), 'x-size': String(bytes.byteLength) };
}

/** `file_save`'s: the body's, and the save dialog's title in the page's language (the Flatpak's portal dialog shows it). */
export function saveHeaders(name: string, bytes: Uint8Array): Record<string, string> {
    return { ...bodyHeaders(name, bytes), 'x-title': encodeURIComponent(t('Save')) };
}

/**
 * One `tacky://frames` event: every frame of the run, in order. A frame
 * the backend sent that we cannot read is a backend bug: reported, and the
 * rest of the run read, rather than tearing the session down.
 */
export function takeRun(run: unknown, onFrame: (frame: InboundFrame) => void): void {
    if (!Array.isArray(run)) {
        console.error('anotherim: a run of frames from the shell that is not a list:', frameShape(run));
        return;
    }
    for (const item of run) {
        let frame: InboundFrame;
        try {
            frame = typeof item === 'string' ? parseInbound(item) : checkInbound(item);
        } catch (err) {
            console.error('anotherim: unparseable frame from the backend:', frameShape(item), err instanceof Error ? err.name : 'error');
            continue;
        }
        try {
            onFrame(frame);
        } catch (err) {
            // The page's own fault; the frames after it are still the page's.
            console.error('anotherim: a frame from the backend could not be handled', err);
        }
    }
}

/**
 * How much of a file one `file_append` carries: 8 MiB on the desktops, where
 * it is a raw body; 1 MiB on Android, where Tauri's IPC turns it into a JSON
 * array of numbers (some 3.5 MB of text for each MiB).
 */
export function filePiece(userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent): number {
    return /\bAndroid\b/.test(userAgent) ? 1024 * 1024 : 8 * 1024 * 1024;
}

/**
 * `source` in pieces of `size` bytes (the last one shorter): a blob a slice
 * read at a time, a stream gathered as it comes.
 */
export async function* pieces(source: Blob | ReadableStream<Uint8Array>, size: number): AsyncGenerator<Uint8Array> {
    if (source instanceof Blob) {
        for (let at = 0; at < source.size; at += size) yield new Uint8Array(await source.slice(at, at + size).arrayBuffer());
        return;
    }
    const reader = source.getReader();
    let held: Uint8Array[] = [];
    let n = 0;
    const take = () => {
        const out = new Uint8Array(n);
        let at = 0;
        for (const c of held) {
            out.set(c, at);
            at += c.byteLength;
        }
        held = [];
        n = 0;
        return out;
    };
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            let chunk = value;
            while (chunk.byteLength > 0) {
                const room = size - n;
                held.push(chunk.subarray(0, room));
                n += Math.min(room, chunk.byteLength);
                chunk = chunk.subarray(room);
                if (n === size) yield take();
            }
        }
        if (n > 0) yield take();
    } finally {
        reader.releaseLock();
    }
}

export class TauriTransport implements Transport {
    #unlisten: (() => void) | null = null;
    #invoke: Invoke | null = null;

    /**
     * The shell's `files.rs`: a picked file's bytes become a path under the
     * app's cache the backend can open, and a file the backend wrote comes
     * back the same way. `save` asks where with the platform's save dialog
     * (starting in the downloads folder; `quiet`: straight there, for
     * "Open"), because the webview does not handle a download link by
     * itself. Bytes travel as raw
     * bodies with the name in a header (on Android Tauri turns them into a
     * JSON array of numbers on the way, which the shell reads as well), and
     * with their count in `x-size`: the shell refuses a body of another
     * length, so an empty file is written only when it is one. The page's uploads and downloads
     * cross the same way to the backend's `http upload` / `http download`.
     */
    readonly files: TransportFiles = {
        put: (name, bytes) => this.#call<string>('file_put', bytes, bodyHeaders(name, bytes)),
        keep: (name, bytes) => this.#call<string>('file_keep', bytes, bodyHeaders(name, bytes)),
        adopt: (path, name) => this.#call<string>('file_adopt', { path, name }),
        adoptPhoto: (path, name, clean, unsure = false) => this.#call<{ path: string; size: number; unread: boolean; moved?: boolean }>('file_adopt_photo', { path, name, clean, unsure }),
        photoJpeg: async (path) => new Uint8Array(await this.#call<ArrayBuffer>('file_photo_jpeg', { path })),
        outboxTrim: async (cap, keep) => {
            const [removed, freed, left, pending] = await this.#call<[number, number, number, number]>('outbox_trim', {
                cap: Math.max(0, Math.floor(cap)),
                keep: [...keep],
            });
            return { removed, freed, left, pending };
        },
        forget: (acc, paths, all) => this.#call<string[]>('account_files_forget', { acc, paths: [...paths], all }),
        outboxUsage: () => this.#call<number>('outbox_usage', {}),
        write: async (place, name, source) => {
            const path = await this.#call<string>('file_begin', { place, name });
            let at = 0;
            const append = async (bytes: Uint8Array) => {
                await this.#call<null>('file_append', bytes, {
                    'x-path': encodeURIComponent(path),
                    'x-offset': String(at),
                    'x-size': String(bytes.byteLength),
                });
                at += bytes.byteLength;
            };
            try {
                // One piece in the page at a time, never the file.
                for await (const bytes of pieces(source, filePiece())) await append(bytes);
                // A blob that read back shorter than it says it is (a
                // reference whose bytes went meanwhile) is no copy of it: never
                // handed on as one, an empty file least of all (issue #193).
                if (source instanceof Blob && at !== source.size) throw new DOMException(`${name}: ${at} of ${source.size} bytes read`, 'NotReadableError');
                // Written: no more pieces go to it (files.rs `Begun`).
                await this.#call<null>('file_end', { path });
            } catch (err) {
                await this.#call<null>('file_drop', { path }).catch(() => undefined);
                throw err;
            }
            return path;
        },
        // The Save dialog is the app's own: the focus it takes is not away (window-attention.ts).
        saveFrom: (path, name, options) =>
            ownDialog(
                this.#call<string>('file_save_from', {
                    path,
                    name,
                    title: t('Save'),
                    quiet: options?.quiet === true,
                    ...(options?.folder ? { folder: options.folder } : {}),
                }),
                options?.quiet || !!options?.folder,
            ),
        pickFolder: () => ownDialog(this.#call<{ id: string; path: string }>('file_pick_folder', { title: t('Save all') })),
        scratch: (name) => this.#call<string>('file_scratch', { name }),
        take: async (path) => new Uint8Array(await this.#call<ArrayBuffer>('file_take', { path })),
        drop: async (path) => {
            await this.#call<null>('file_drop', { path });
        },
        save: (name, bytes, options) =>
            ownDialog(
                this.#call<string>('file_save', bytes, {
                    ...saveHeaders(name, bytes),
                    ...(options?.quiet ? { 'x-quiet': '1' } : {}),
                    ...(options?.folder ? { 'x-folder': options.folder } : {}),
                }),
                options?.quiet || !!options?.folder,
            ),
        clipboardImage: async () => {
            const png = await this.#call<ArrayBuffer>('clipboard_image', {});
            return png.byteLength ? new Uint8Array(png) : null;
        },
        putClipboardImage: async (bytes, mime) => {
            await this.#call<null>('clipboard_put_image', bytes, { ...bodyHeaders('image', bytes), 'x-mime': mime });
        },
        open: async (path) => {
            await this.#call<null>('file_open', { path });
        },
        stickerWebp: async (bytes) => new Uint8Array(await this.#call<ArrayBuffer>('sticker_webp', bytes, bodyHeaders('sticker', bytes))),
    };

    /** libtacky runs with `-transfer builtin` here (`args.rs`): it uploads from a path itself. */
    readonly hostUploads = true;

    /** True when the page is running inside a Tauri window. */
    static available(): boolean {
        return typeof globalThis !== 'undefined' && '__TAURI_INTERNALS__' in globalThis;
    }

    async start(onFrame: (frame: InboundFrame) => void): Promise<void> {
        const [{ invoke }, { listen }] = await Promise.all([
            import('@tauri-apps/api/core'),
            import('@tauri-apps/api/event'),
        ]);
        this.#invoke = invoke;
        // This window's frames alone: the shell sends each window its share
        // by its label (app.rs `send_frames`), and a listener for any target
        // would hear every other window's share as well -- each event twice
        // with a second window up, three times beside a call's window.
        const label = ownLabel();
        this.#unlisten = await listen<unknown>('tacky://frames', (ev) => takeRun(ev.payload, onFrame), label ? { target: { kind: 'AnyLabel', label } } : undefined);
        // The backend boots asynchronously; the shell started it before the
        // window existed, so there is nothing further to wait for here.
        await invoke('tacky_ready');
    }

    send(frame: OutboundFrame): void {
        void this.#invoke?.('tacky_send', { frame: JSON.stringify(frame) }).catch((err: unknown) => {
            console.error('anotherim: tacky_send failed', err);
        });
    }

    async #call<T>(cmd: string, args: Record<string, unknown> | Uint8Array, headers?: Record<string, string>): Promise<T> {
        const invoke = this.#invoke ?? (await import('@tauri-apps/api/core')).invoke;
        return (await invoke(cmd, args, headers ? { headers } : undefined)) as T;
    }

    async stop(): Promise<void> {
        this.#unlisten?.();
        this.#unlisten = null;
        this.#invoke = null;
    }
}

/** This webview's label, as the shell gave it (`main`, `main-N`, `call-N`); '' where there is none. */
export function ownLabel(): string {
    const internals = (globalThis as { __TAURI_INTERNALS__?: { metadata?: { currentWebview?: { label?: unknown } } } }).__TAURI_INTERNALS__;
    const label = internals?.metadata?.currentWebview?.label;
    return typeof label === 'string' ? label : '';
}

/** A save that may put up the shell's Save dialog, held as the app's own dialog unless `quiet` (no dialog). */
function ownDialog<T>(work: Promise<T>, quiet?: boolean): Promise<T> {
    return quiet ? work : windowAttention.ownDialog(work);
}
