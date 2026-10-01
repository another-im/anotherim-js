import { fromBase64 } from '../src/protocol/bytes.js';
import type { AndroidFileShell } from '../src/state/android-files.js';

/** One hand-out as the fake shell saw it. */
export interface HandedOut {
    id: string;
    name: string;
    mime: string;
    pieces: number;
    bytes: number[];
    end: '' | 'saved' | 'shared' | 'opened' | 'aborted';
    title: string;
}

/**
 * MainActivity's Save and Share half (FileHandout.kt) as the page sees it,
 * put on `globalThis.AndroidShell` with the rest of the shell's minimum
 * (`pushStatus`, which `androidShell()` looks for). `answers` overrides what
 * a step says; `cap` plays the shell's own bound.
 */
export function fakeFileShell(
    answers: Partial<Record<'fileBegin' | 'fileAppend' | 'saveFile' | 'shareFile' | 'openFile', string>> = {},
    cap = Infinity,
) {
    const files: HandedOut[] = [];
    const byId = (id: string) => files.find((f) => f.id === id)!;
    const shell: AndroidFileShell & { pushStatus(): string } = {
        pushStatus: () => '',
        fileBegin(name, mime) {
            if (answers.fileBegin) return answers.fileBegin;
            const id = `id${files.length + 1}`;
            files.push({ id, name, mime, pieces: 0, bytes: [], end: '', title: '' });
            return id;
        },
        fileAppend(id, base64) {
            if (answers.fileAppend) return answers.fileAppend;
            const f = byId(id);
            f.pieces++;
            for (const b of fromBase64(base64)) f.bytes.push(b);
            if (f.bytes.length > cap) {
                f.end = 'aborted';
                return 'error:too-large';
            }
            return '';
        },
        fileAbort(id) {
            const f = files.find((x) => x.id === id);
            if (f) f.end = 'aborted';
        },
        saveFile(id, notice) {
            const f = byId(id);
            if (answers.saveFile) return answers.saveFile;
            f.end = 'saved';
            f.title = notice;
            return `saved:${f.name}`;
        },
        shareFile(id, title) {
            const f = byId(id);
            if (answers.shareFile) return answers.shareFile;
            f.end = 'shared';
            f.title = title;
            return 'share';
        },
        openFile(id, title) {
            const f = byId(id);
            if (answers.openFile) return answers.openFile;
            f.end = 'opened';
            f.title = title;
            return 'view';
        },
    };
    (globalThis as { AndroidShell?: unknown }).AndroidShell = shell;
    return { shell, files };
}

export function dropFileShell(): void {
    delete (globalThis as { AndroidShell?: unknown }).AndroidShell;
}
