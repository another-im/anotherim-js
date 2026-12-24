/**
 * Save and Share in the Android app, as a mail app does: an attachment's
 * plain bytes handed to the shell, which puts them
 * in the public Downloads folder (MediaStore, with a notice that opens the
 * file) or offers them to another app through the share sheet
 * (MainActivity's `fileBegin`/`fileAppend`/`saveFile`/`shareFile`,
 * FileHandout.kt); Open is the same hand-over to whatever views the type.
 *
 * The bytes cross the bridge as base64 in pieces of 768 KiB (1 MiB of text),
 * so no single string the size of a video is built on either side; they are
 * the page's to give because the page holds them -- an attachment is fetched
 * into its Cache Storage and an aesgcm:// share decrypted here, so the
 * backend has no copy to export. Tauri's own `file_put` is no door either:
 * on Android its IPC is a JSON message, which turns bytes into an array of
 * numbers.
 */
import { toBase64 } from '../protocol/bytes.js';
import { androidShell, type AndroidShell } from './android-shell.js';

/** The shell's half; each answers `error:<why>` rather than throwing. */
export interface AndroidFileShell {
    /** A new hand-out of `name` typed `mime`: its id, or `error:…`. */
    fileBegin(name: string, mime: string): string;
    /** One piece of base64: '' or `error:…` (`error:too-large` past the shell's cap). */
    fileAppend(id: string, base64: string): string;
    fileAbort(id: string): void;
    /** Hand-out `id` is a file of a chat of `acc`'s: its shared copy goes when the account is logged out. Absent before 0.11. */
    fileOf?(id: string, acc: string): void;
    /**
     * A file the backend left in the app's transfer folder (`file export`),
     * staged by its path and never read by the page or the bridge: its id,
     * or `error:…`. Absent in an older shell.
     */
    fileAdopt?(path: string, name: string, mime: string): string;
    /**
     * The day's log file whole (`anotherim-YYYY-MM-DD.log`, with what
     * libtacky moved aside from it), staged by its path: its id, or
     * `error:…`. Absent before 0.10.1.
     */
    fileFromLog?(path: string, name: string): string;
    /** Into Downloads, a notice titled `notice` opening it: `saved:<name it got>` or `error:…`. */
    saveFile(id: string, notice: string): string;
    /** The share sheet titled `title`: `share` or `error:…`. */
    shareFile(id: string, title: string): string;
    /** Whatever views its type (`view`), else the share sheet titled `title` (`share`), or `error:…`. */
    openFile(id: string, title: string): string;
}

/**
 * The most the page hands over: the shell's own bound (FileHandout.MAX_BYTES),
 * checked here first so a file past it is refused before a byte crosses.
 */
export const ANDROID_FILE_CAP = 512 * 1024 * 1024;

/** One piece: a multiple of 3, so each encodes to whole base64 quads (1 MiB of text). */
export const ANDROID_FILE_PIECE = 768 * 1024;

/** A file past `ANDROID_FILE_CAP`, said as such rather than as a failure. */
export class FileTooLarge extends Error {
    constructor() {
        super('too large');
        this.name = 'FileTooLarge';
    }
}

/** The shell's Save and Share; null in a browser and on the desktop. */
export function androidFiles(shell: AndroidShell | null = androidShell()): AndroidFileShell | null {
    return shell;
}

function failed(answer: string): Error {
    return answer === 'error:too-large' ? new FileTooLarge() : new Error(answer.slice('error:'.length) || 'failed');
}

/** Stage `bytes` in the shell, a piece per turn of the event loop so the page keeps drawing; the id. */
async function handOut(shell: AndroidFileShell, name: string, mime: string, bytes: Uint8Array): Promise<string> {
    if (bytes.byteLength > ANDROID_FILE_CAP) throw new FileTooLarge();
    const id = shell.fileBegin(name, mime);
    if (id.startsWith('error:')) throw failed(id);
    try {
        for (let at = 0; at < bytes.byteLength; at += ANDROID_FILE_PIECE) {
            const answer = shell.fileAppend(id, toBase64(bytes.subarray(at, at + ANDROID_FILE_PIECE)));
            if (answer.startsWith('error:')) throw failed(answer);
            if (at + ANDROID_FILE_PIECE < bytes.byteLength) await new Promise((r) => setTimeout(r, 0));
        }
    } catch (err) {
        shell.fileAbort(id);
        throw err;
    }
    return id;
}

/** Stage a file of the page's (a tray's picture, state/picture-edit.ts), read a piece at a time; the id. */
export async function handOutBlob(shell: AndroidFileShell, name: string, blob: Blob): Promise<string> {
    if (blob.size > ANDROID_FILE_CAP) throw new FileTooLarge();
    const id = shell.fileBegin(name, blob.type);
    if (id.startsWith('error:')) throw failed(id);
    try {
        for (let at = 0; at < blob.size; at += ANDROID_FILE_PIECE) {
            const bytes = new Uint8Array(await blob.slice(at, at + ANDROID_FILE_PIECE).arrayBuffer());
            const answer = shell.fileAppend(id, toBase64(bytes));
            if (answer.startsWith('error:')) throw failed(answer);
        }
    } catch (err) {
        shell.fileAbort(id);
        throw err;
    }
    return id;
}

/** Stage `bytes`, then `finish` with the id: the shell's answer when `ok` takes it, else the error it names. */
async function handOver(
    shell: AndroidFileShell,
    name: string,
    mime: string,
    bytes: Uint8Array,
    finish: (id: string) => string,
    ok: (answer: string) => boolean,
    acc = '',
): Promise<string> {
    const id = await handOut(shell, name, mime, bytes);
    if (acc) shell.fileOf?.(id, acc);
    const answer = finish(id);
    if (!ok(answer)) throw failed(answer);
    return answer;
}

/** Into the public Downloads folder; the name it was given there ("photo (1).jpg" beside an earlier one). */
export async function saveToDownloads(
    shell: AndroidFileShell,
    name: string,
    mime: string,
    bytes: Uint8Array,
    notice: string,
): Promise<string> {
    const answer = await handOver(shell, name, mime, bytes, (id) => shell.saveFile(id, notice), (a) => a.startsWith('saved:'));
    return answer.slice('saved:'.length);
}

/** Through the share sheet, titled `title`; `acc`: whose chat the file is from. */
export async function shareBytes(shell: AndroidFileShell, name: string, mime: string, bytes: Uint8Array, title: string, acc = ''): Promise<void> {
    await handOver(shell, name, mime, bytes, (id) => shell.shareFile(id, title), (a) => a === 'share', acc);
}

/** Open: to whatever views its type, else the share sheet titled `title`; `acc`: whose chat the file is from. */
export async function openBytes(shell: AndroidFileShell, name: string, mime: string, bytes: Uint8Array, title: string, acc = ''): Promise<void> {
    await handOver(shell, name, mime, bytes, (id) => shell.openFile(id, title), (a) => a === 'view' || a === 'share', acc);
}

/**
 * The same hand-outs for a file on the backend's disk (`path`, in the
 * transfer folder): staged by its path (`fileAdopt`), so a file of any size
 * goes out without a byte of it in the page. Null in a shell
 * that cannot take a path, which the caller then hands the bytes. `acc`:
 * whose chat the files are from.
 */
export function byPath(shell: AndroidFileShell, acc = ''): {
    save(path: string, name: string, mime: string, notice: string): string;
    share(path: string, name: string, mime: string, title: string): void;
    open(path: string, name: string, mime: string, title: string): void;
} | null {
    const adopt = shell.fileAdopt?.bind(shell);
    if (!adopt) return null;
    const over = (path: string, name: string, mime: string, finish: (id: string) => string, ok: (a: string) => boolean): string => {
        const id = adopt(path, name, mime);
        if (id.startsWith('error:')) throw failed(id);
        if (acc) shell.fileOf?.(id, acc);
        const answer = finish(id);
        if (!ok(answer)) throw failed(answer);
        return answer;
    };
    return {
        save: (path, name, mime, notice) =>
            over(path, name, mime, (id) => shell.saveFile(id, notice), (a) => a.startsWith('saved:')).slice('saved:'.length),
        share: (path, name, mime, title) => void over(path, name, mime, (id) => shell.shareFile(id, title), (a) => a === 'share'),
        open: (path, name, mime, title) => void over(path, name, mime, (id) => shell.openFile(id, title), (a) => a === 'view' || a === 'share'),
    };
}

/**
 * The day's log file whole, out by Send (`share`) or Open (`open`), where
 * the shell can take it by its path (`fileFromLog`): false where it cannot,
 * and the caller hands over what `log read` gives instead. A shell's refusal
 * is thrown.
 */
export function logByPath(shell: AndroidFileShell, path: string, name: string, how: 'share' | 'open', title: string): boolean {
    if (!shell.fileFromLog) return false;
    const id = shell.fileFromLog(path, name);
    if (id.startsWith('error:')) throw failed(id);
    const answer = how === 'share' ? shell.shareFile(id, title) : shell.openFile(id, title);
    if (answer.startsWith('error:')) throw failed(answer);
    return true;
}
