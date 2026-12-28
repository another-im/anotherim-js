import { looksPicture, mendPhoto, PHOTO_HEAD, rawJpeg } from '../protocol/photo-meta.js';
import type { TransportFiles } from '../protocol/transport.js';
import { typeOf } from './file-drop.js';
import { heldFile, heldOf, untyped } from './held-file.js';

/**
 * What goes out for a picture picked to be sent (issue #308): the picture
 * without the place, the time, the camera and the author written in it
 * (protocol/photo-meta.ts). Every way a file leaves the page asks here first
 * (`Store.#outgoing`, staging.ts, draft-files.ts, stickers.ts); one the shell
 * holds is mended by the shell as it is moved (`TransportFiles.adoptPhoto`).
 * A file with nothing to drop is the very same `File`. One that came with
 * no type (a HEIC or a raw, in most browsers) is a picture by its first
 * bytes, and nothing more is read of one that is not. A camera's raw goes as
 * it is, unless the person sends the JPEG in it instead (`jpegOf`).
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
/** The clean JPEG found in a camera's raw, by the file picked. */
const jpegs = new WeakMap<File, File>();
/** One at a time: each is read whole. */
let line: Promise<unknown> = Promise.resolve();
/** How long one holds up the next: a file whose read never ends waits alone. */
export const LINE_MS = 30_000;

/** Whether a file of no told type is a picture, once its first bytes were read. */
const looked = new WeakMap<File, boolean>();
const looking = new WeakMap<File, Promise<boolean>>();

/** Whether a file is a picture as the composer goes by: its type, or its first bytes; its name until they are read (`lookAt`). */
export function isPicture(file: File): boolean {
    if (!untyped(file.type)) return file.type.startsWith('image/');
    return heldOf(file)?.picture ?? looked.get(file) ?? typeOf(file.name).startsWith('image/');
}

/** Reads the first bytes of a file of no told type, once; whether they are a picture's. */
export function lookAt(file: File): Promise<boolean> {
    let is = looking.get(file);
    if (!is) {
        is = file
            .slice(0, PHOTO_HEAD)
            .arrayBuffer()
            .then((b) => {
                const picture = looksPicture(new Uint8Array(b), file.name);
                looked.set(file, picture);
                return picture;
            });
        looking.set(file, is);
        // Not read this time: asked again the next.
        is.catch(() => looking.delete(file));
    }
    return is;
}

/** Whether it is one, or may turn out to be. */
function mayBePicture(file: File): boolean {
    return untyped(file.type) || isPicture(file);
}

/** Whether "Send as a file" says anything of it: a picture, or one that may be and was not looked at yet. */
export function asOriginalToo(file: File): boolean {
    return isPicture(file) || (untyped(file.type) && looked.get(file) === undefined && heldOf(file)?.picture === undefined);
}

/** `file` to be sent as it is, everything in it: a file object of its own, so what the picture's went up as is not taken for it. */
export function asOriginal(file: File): File {
    const h = heldOf(file);
    // The shell may move this one yet, should it be no picture: there is no second to give out.
    if (h?.unsure) {
        originals.set(file, file);
        return file;
    }
    const twin = h ? heldFile(file.name, file.type, { ...h, size: file.size, adopted: undefined, left: undefined }) : new File([file], file.name, { type: file.type, lastModified: file.lastModified });
    originals.set(twin, file);
    return twin;
}

/** The file as it was picked, for one sent as a file (`asOriginal`); else itself. */
export function pickedOf(file: File): File {
    return originals.get(file) ?? file;
}

/** The clean JPEG to send for a raw, once the raw was read (`photoOut`, `heldJpeg`). */
export function jpegOf(file: File): File | undefined {
    return jpegs.get(file);
}

function keepJpeg(file: File, parts: Uint8Array[]): void {
    jpegs.set(file, new File(parts as BlobPart[], `${file.name.replace(/\.[^.]*$/, '') || 'photo'}.jpg`, { type: 'image/jpeg', lastModified: file.lastModified }));
}

/** Has the shell look for the JPEG in a raw it holds: whether there is one now (`jpegOf`). */
export async function heldJpeg(file: File, files: TransportFiles | undefined): Promise<boolean> {
    const h = heldOf(file);
    if (!h || !files?.photoJpeg) return false;
    const jpeg = await files.photoJpeg(h.path).catch(() => null);
    if (jpeg?.length) keepJpeg(file, [jpeg]);
    return !!jpeg?.length;
}

/** Whether `file` is to be cleaned, `on` being the setting; one of no told type too, should it be a picture (`photoOut`). */
export function toClean(file: File, on: boolean): boolean {
    return on && mayBePicture(file) && !originals.has(file);
}

/** What of `file` goes out, `clean` as `toClean` has it. Never rejects: a file that cannot be read fails where it is sent. */
export function photoOut(file: File, clean: boolean): Promise<PhotoOut> {
    if (!clean || heldOf(file)) return Promise.resolve({ file, unread: false });
    let out = made.get(file);
    if (!out) {
        out = untyped(file.type) ? lookAt(file).then((is) => (is ? inLine(file) : { file, unread: false }), () => unreadable(file)) : inLine(file);
        made.set(file, out);
    }
    return out;
}

function inLine(file: File): Promise<PhotoOut> {
    const mended = line.then(() => mend(file));
    line = line.then(() => atMost(mended));
    return mended;
}

/** Not read this time: asked again the next. */
function unreadable(file: File): PhotoOut {
    made.delete(file);
    return { file, unread: isPicture(file) };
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
        const bytes = new Uint8Array(await file.arrayBuffer());
        const got = mendPhoto(bytes);
        const jpeg = got === 'unread' ? rawJpeg(bytes) : null;
        if (jpeg) keepJpeg(file, jpeg);
        if (typeof got === 'string') return { file, unread: got === 'unread' };
        return { file: new File(got as BlobPart[], file.name, { type: file.type, lastModified: file.lastModified }), unread: false };
    } catch {
        return unreadable(file);
    }
}
