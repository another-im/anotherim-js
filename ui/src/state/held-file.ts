import type { WireThumb } from '../protocol/thumbs.js';

/**
 * A file the Android shell holds for the page: another app's share, copied
 * into the shell's cache (ShareInbox.kt). The page never reads its bytes --
 * a 300 MB video from the gallery once crossed the WebView as base64 into a
 * `File` and back out to the backend, and on a 3-4 GB phone the renderer was
 * killed for it, the share lost (the shell audit of 2026-11-02, android-8).
 * So the composer's tray holds a stand-in `File` with no bytes, the shared
 * file's name, type and size, and this record by it: where the shell keeps
 * the file and the pictures it made of it (ShareThumbs.kt). At the send the
 * store has the shell move the file where the backend sends it from
 * (`TransportFiles.adopt`, files.rs `file_adopt`) and takes the thumbnail
 * and the length from here (`store.ts`, `#sendByPath`).
 */
export interface HeldFile {
    /** The shell's path for it, for `adopt`. */
    path: string;
    /** The share it came in (`IncomingShare.id`), whose leftovers the shell removes. */
    share: string;
    /** Its size: the stand-in's own is 0. */
    size: number;
    /** The tray's and the pending row's picture (THUMB_MAX), where the shell could make one. */
    preview?: WireThumb;
    /** The XEP-0264 thumbnail to send with it (WIRE_MAX). */
    thumb?: WireThumb;
    /** A video's length, ms; 0 unknown. */
    durationMs: number;
    /** Where `adopt` put it, once it has: a second send of the same stand-in (a refused schedule put back in the tray) sends from there. */
    adopted?: string;
}

const held = new WeakMap<File, HeldFile>();

/** A stand-in `File` for a file the shell holds: its name, type and size, no bytes. */
export function heldFile(name: string, type: string, h: HeldFile): File {
    const file = new File([], name, { type });
    // The tray, the pending row and the send all read `size`.
    Object.defineProperty(file, 'size', { value: h.size, enumerable: true });
    held.set(file, h);
    return file;
}

/** The shell's record for a stand-in, or undefined for a file with its own bytes. */
export function heldOf(file: File): HeldFile | undefined {
    return held.get(file);
}
