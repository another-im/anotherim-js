import { afterEach, describe, expect, it, vi } from 'vitest';

import { FileTooLarge } from '../src/state/android-files.js';
import type { Store } from '../src/state/store.js';
import { traceSink } from '../src/trace.js';
import { saveAll, saveAttachment } from '../src/views/file-actions.js';

/*
 * Forge #284: in the Android app every Save failed with a bare "Could not
 * save the file." and nothing in the log said why (the shell's refusal,
 * "not a transfer file", was dropped on the way to the toast). Now the
 * real error is written to the log at warning, and the toast says why
 * where the reason means something to the reader.
 */

function storeFailingWith(err: unknown) {
    const toast = vi.fn();
    const store = {
        ui: { toast },
        saveAttachment: vi.fn(async () => {
            throw err;
        }),
        backend: {},
    } as unknown as Store;
    return { store, toast };
}

function logged(): string[] {
    const lines: string[] = [];
    traceSink((level, text, obj) => lines.push(`${level} ${obj} ${text}`));
    return lines;
}

afterEach(() => traceSink(null));

describe('a Save that fails (forge #284)', () => {
    it("writes the shell's real error to the log and says the plain words in the toast", async () => {
        const lines = logged();
        const { store, toast } = storeFailingWith(new Error('not a transfer file'));
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        await saveAttachment(store, { url: 'https://x.example/photo.png', name: 'photo.png', mime: 'image/png' });
        expect(toast).toHaveBeenCalledWith('Could not save the file.', 5000);
        expect(lines).toEqual([expect.stringMatching(/^warning frontend\.files save failed error=Error: not a transfer file$/)]);
    });

    it('says a full disk or a refused folder as such, and too large as before', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const cases: [unknown, string][] = [
            [new Error('ENOSPC (No space left on device)'), 'Not enough free space on the device.'],
            [new Error('Permission denied (os error 13)'), 'No permission to write the file there.'],
            [new FileTooLarge(), 'This file is too large to save from here.'],
            [new Error('Downloads refused the file'), 'Could not save the file.'],
        ];
        for (const [err, words] of cases) {
            const { store, toast } = storeFailingWith(err);
            await saveAttachment(store, { url: 'u', name: 'app.apk', mime: 'application/vnd.android.package-archive' });
            expect(toast).toHaveBeenCalledWith(words, 5000);
        }
    });

    it('Save all logs each file that failed and says the first one', async () => {
        const lines = logged();
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { store, toast } = storeFailingWith(new Error('ENOSPC'));
        await saveAll(store, [
            { url: 'a', name: 'a.png' },
            { url: 'b', name: 'b.png' },
        ]);
        expect(toast).toHaveBeenCalledWith('Not enough free space on the device.', 5000);
        expect(lines.filter((l) => l.includes('save all: a file failed'))).toHaveLength(2);
    });
});
