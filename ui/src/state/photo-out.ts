import { mendPhoto } from '../protocol/photo-meta.js';
import { heldFile, heldOf } from './held-file.js';

/**
 * What goes out for a picture picked to be sent (issue #308): the picture
 * without the place, the time, the camera and the author written in it
 * (protocol/photo-meta.ts). Every way a file leaves the page asks here first
 * (`Store.#outgoing`, staging.ts, draft-files.ts, stickers.ts); one the shell
 * holds is mended by the shell as it is moved (`TransportFiles.adoptPhoto`).
 * A file with nothing to drop is the very same `File`.
 *
 * Not with "Clean photo metadata" off (`cleansPhotos`), nor for one sent by
 * "Send as a file" (`asOriginal`): those go with all they have.
 */
export interface PhotoOut {
    file: File;
    /** It may carry such data, and could not be mended: the person is told. */
    unread: boolean;
}

/** The originals sent as files, each with the file that was picked. */
const originals = new WeakMap<File, File>();
const made = new WeakMap<File, Promise<PhotoOut>>();
/** One at a time: each is read whole. */
let line: Promise<unknown> = Promise.resolve();
/** How long one holds up the next: a file whose read never ends waits alone. */
export const LINE_MS = 30_000;

/** Whether a file is a picture as the composer goes by: its type. */
export function isPicture(file: Pick<File, 'type'>): boolean {
    return file.type.startsWith('image/');
}

/** `file` to be sent as it is, everything in it: a file object of its own, so what the picture's went up as is not taken for it. */
export function asOriginal(file: File): File {
    const h = heldOf(file);
    const twin = h ? heldFile(file.name, file.type, { ...h, size: file.size, adopted: undefined, left: undefined }) : new File([file], file.name, { type: file.type, lastModified: file.lastModified });
    originals.set(twin, file);
    return twin;
}

/** The file as it was picked, for one sent as a file (`asOriginal`); else itself. */
export function pickedOf(file: File): File {
    return originals.get(file) ?? file;
}

/** Whether `file` is to be cleaned, `on` being the setting. */
export function toClean(file: File, on: boolean): boolean {
    return on && isPicture(file) && !originals.has(file);
}

/** What of `file` goes out, `clean` as `toClean` has it. Never rejects: a file that cannot be read fails where it is sent. */
export function photoOut(file: File, clean: boolean): Promise<PhotoOut> {
    if (!clean || heldOf(file)) return Promise.resolve({ file, unread: false });
    let out = made.get(file);
    if (!out) {
        const mended = (out = line.then(() => mend(file)));
        made.set(file, mended);
        line = line.then(() => atMost(mended));
    }
    return out;
}

function atMost(p: Promise<unknown>): Promise<void> {
    return new Promise((go) => {
        const timer = setTimeout(go, LINE_MS);
        void p.then(() => {
            clearTimeout(timer);
            go();
        });
    });
}

async function mend(file: File): Promise<PhotoOut> {
    try {
        const got = mendPhoto(new Uint8Array(await file.arrayBuffer()));
        if (typeof got === 'string') return { file, unread: got === 'unread' };
        return { file: new File(got as BlobPart[], file.name, { type: file.type, lastModified: file.lastModified }), unread: false };
    } catch {
        // Not read this time: asked again the next.
        made.delete(file);
        return { file, unread: true };
    }
}
