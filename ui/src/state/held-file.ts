import type { WireThumb } from '../protocol/thumbs.js';

/**
 * A file the Android shell holds for the page: another app's share, copied
 * into the shell's cache (ShareInbox.kt). The page never reads its bytes --
 * a 300 MB video from the gallery crossing the WebView as base64 into a
 * `File` and back out to the backend gets the renderer of a 3-4 GB phone
 * killed, the share lost.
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
    /** An image that moves. */
    animated?: boolean;
    /** Where `adopt` put it, once it has: a second send of the same stand-in sends from there. */
    adopted?: string | undefined;
    /** Its type is a picture's, or its first bytes are. */
    picture?: boolean;
    /** It came with no type: the shell looks at its first bytes as it is sent (`file_adopt_photo`). */
    unsure?: boolean;
    /** What was put there is a copy, of a picture: the file itself is with the shell still, to go the other way (`clean`). */
    left?: boolean | undefined;
    /** The copy is without what is written in the picture (state/photo-out.ts). */
    clean?: boolean;
}

/** Whether a type says nothing: none, or "some bytes". A browser gives a HEIC or a raw no other. */
export function untyped(type: string): boolean {
    return /^((application|binary)\/octet-stream)?$/i.test(type);
}

const held = new WeakMap<File, HeldFile>();

/** A stand-in `File` for a file the shell holds: its name, type and size, no bytes. */
export function heldFile(name: string, type: string, h: HeldFile): File {
    const file = new File([], name, { type });
    // The tray, the pending row and the send all read `size`.
    Object.defineProperty(file, 'size', { value: h.size, enumerable: true });
    if (type.startsWith('image/')) h.picture = true;
    else if (h.picture === undefined && untyped(type)) h.unsure = true;
    held.set(file, h);
    return file;
}

/** The shell's record for a stand-in, or undefined for a file with its own bytes. */
export function heldOf(file: File): HeldFile | undefined {
    return held.get(file);
}

/** Whether the shell has nothing left of it: moved to where the backend sends it from. */
export function movedOut(h: HeldFile): boolean {
    return !!h.adopted && !h.left;
}
