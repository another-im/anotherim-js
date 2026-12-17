import { afterEach, describe, expect, it } from 'vitest';
import {
    ANDROID_FILE_CAP,
    ANDROID_FILE_PIECE,
    FileTooLarge,
    androidFiles,
    logByPath,
    openBytes,
    saveToDownloads,
    shareBytes,
} from '../src/state/android-files.js';
import { dropFileShell, fakeFileShell } from './android-file-shell.js';

afterEach(dropFileShell);

const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => i % 251);

describe('Save and Share through the Android shell', () => {
    it('is there only in the Android app', () => {
        expect(androidFiles()).toBeNull();
        const { shell } = fakeFileShell();
        expect(androidFiles()).toBe(shell);
    });

    it('hands the bytes over in pieces of whole base64 quads and saves them under the name Downloads gave', async () => {
        const { shell, files } = fakeFileShell({ saveFile: 'saved:clip (1).mp4' });
        const data = bytes(ANDROID_FILE_PIECE * 2 + 5);
        const name = await saveToDownloads(shell, 'clip.mp4', 'video/mp4', data, 'Saved to Downloads');
        expect(name).toBe('clip (1).mp4');
        expect(files).toHaveLength(1);
        expect(files[0]!).toMatchObject({ name: 'clip.mp4', mime: 'video/mp4', pieces: 3 });
        expect(files[0]!.bytes).toEqual([...data]);
    });

    it('says what the notice is titled, and an empty file still crosses', async () => {
        const { shell, files } = fakeFileShell();
        await saveToDownloads(shell, 'empty.txt', 'text/plain', new Uint8Array(0), 'Saved to Downloads');
        expect(files[0]).toMatchObject({ end: 'saved', title: 'Saved to Downloads', pieces: 0, bytes: [] });
    });

    it('shares and opens the same way', async () => {
        const { shell, files } = fakeFileShell();
        await shareBytes(shell, 'a.jpg', 'image/jpeg', bytes(10), 'Share');
        await openBytes(shell, 'b.pdf', 'application/pdf', bytes(3), 'Open with');
        expect(files.map((f) => [f.name, f.end, f.title])).toEqual([
            ['a.jpg', 'shared', 'Share'],
            ['b.pdf', 'opened', 'Open with'],
        ]);
    });

    it('refuses a file past the cap before a byte crosses', async () => {
        const { shell, files } = fakeFileShell();
        const big = { byteLength: ANDROID_FILE_CAP + 1 } as Uint8Array;
        await expect(saveToDownloads(shell, 'big.mp4', 'video/mp4', big, 'n')).rejects.toBeInstanceOf(FileTooLarge);
        await expect(shareBytes(shell, 'big.mp4', 'video/mp4', big, 'n')).rejects.toBeInstanceOf(FileTooLarge);
        expect(files).toEqual([]);
    });

    it("takes the shell's own cap as too large, and abandons the hand-out", async () => {
        const { shell, files } = fakeFileShell({}, ANDROID_FILE_PIECE);
        await expect(saveToDownloads(shell, 'big.mp4', 'video/mp4', bytes(ANDROID_FILE_PIECE + 1), 'n')).rejects.toBeInstanceOf(
            FileTooLarge,
        );
        expect(files[0]!.end).toBe('aborted');
    });

    it('turns every other refusal into an error naming it, and abandons a broken hand-out', async () => {
        const begin = fakeFileShell({ fileBegin: 'error:cannot create staging' });
        await expect(saveToDownloads(begin.shell, 'a', '', bytes(1), 'n')).rejects.toThrow('cannot create staging');

        const append = fakeFileShell();
        append.shell.fileAppend = () => 'error:disk full';
        await expect(shareBytes(append.shell, 'a', '', bytes(1), 't')).rejects.toThrow('disk full');
        expect(append.files[0]!.end).toBe('aborted');

        const save = fakeFileShell({ saveFile: 'error:Downloads refused the file' });
        const err = await saveToDownloads(save.shell, 'a', '', bytes(1), 'n').catch((e: unknown) => e);
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(FileTooLarge);
        expect((err as Error).message).toBe('Downloads refused the file');

        const share = fakeFileShell({ shareFile: 'error:the window did not answer' });
        await expect(shareBytes(share.shell, 'a', '', bytes(1), 't')).rejects.toThrow('the window did not answer');
    });
});

describe("the log's Open and Send take the whole day's file (2026-12-17)", () => {
    it('stages the file by its path and shares or opens it, never the bytes; false where the shell cannot', () => {
        const told: string[] = [];
        const shell = {
            fileBegin: () => 'error:unused',
            fileAppend: () => '',
            fileAbort: () => undefined,
            saveFile: () => 'error:unused',
            fileFromLog: (path: string, name: string) => (told.push(`from ${path} ${name}`), 'id1'),
            shareFile: (id: string, title: string) => (told.push(`share ${id} ${title}`), 'share'),
            openFile: (id: string, title: string) => (told.push(`open ${id} ${title}`), 'view'),
        };
        const path = '/data/user/0/im.another.messenger/cache/libtacky/anotherim-2026-12-17.log';
        expect(logByPath(shell, path, 'anotherim-2026-12-17.log', 'share', 'Send')).toBe(true);
        expect(logByPath(shell, path, 'anotherim-2026-12-17.log', 'open', 'Log file')).toBe(true);
        expect(told).toEqual([`from ${path} anotherim-2026-12-17.log`, 'share id1 Send', `from ${path} anotherim-2026-12-17.log`, 'open id1 Log file']);
        // A refusal is said, not swallowed.
        expect(() => logByPath({ ...shell, fileFromLog: () => 'error:not a log file' }, path, 'x', 'share', 'Send')).toThrow('not a log file');
        // An older shell: the caller sends what `log read` gives.
        const { fileFromLog: _gone, ...older } = shell;
        expect(logByPath(older, path, 'x', 'share', 'Send')).toBe(false);
    });
});
