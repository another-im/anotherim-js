// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearMocks, mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import { emit } from '@tauri-apps/api/event';
import { drafts } from '../src/state/drafts.js';
import { tauriDrops, type ShellDrop } from '../src/state/file-drop.js';
import { ShareIn, type IncomingShare, type ShareShell } from '../src/state/share-in.js';
import { seededStore } from './seeded-store.js';
import { until } from './state-cov-helpers.js';

/*
 * A share whose file the Android shell cannot read back, a share cancelled
 * when the shell cannot remove its copies; and the desktop shell's file
 * drops (`file-drop`, `file_dropped`) over Tauri's IPC mock.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';

afterEach(() => {
    clearMocks();
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    vi.restoreAllMocks();
});

function share(): IncomingShare {
    return {
        id: 's9',
        text: '',
        subject: '',
        files: [
            { path: '/cache/incoming/s9/0', name: 'ok.txt', mime: 'text/plain', size: 2 },
            { path: '/cache/incoming/s9/1', name: 'gone.jpg', mime: 'image/jpeg', size: 5 },
        ],
        skipped: 0,
    };
}

describe('a share from another app', () => {
    it('attaches every file as a stand-in, nothing read, and the shell keeps them while the tray does', async () => {
        const { store } = await seededStore({ [ACC]: [] });
        vi.spyOn(store, 'openChat').mockResolvedValue();
        const discarded: string[] = [];
        const shell: ShareShell = {
            takeShare: () => '',
            shareTaken: () => undefined,
            shareDiscard: (id) => void discarded.push(id),
        };
        const inbox = new ShareIn(store, shell);
        inbox.arrive(share());
        await inbox.pick('s9', ACC, PAVEL);
        expect(drafts(store).get(ACC, PAVEL).tray.map((f) => [f.name, f.size])).toEqual([
            ['ok.txt', 2],
            ['gone.jpg', 5],
        ]);
        expect(discarded).toEqual([]);
        drafts(store).setText(ACC, PAVEL, 'unrelated change');
        expect(discarded).toEqual([]);
    });

    it('cancelled where the shell cannot remove its copies: the share still goes', async () => {
        const { store } = await seededStore({ [ACC]: [] });
        const inbox = new ShareIn(store, {
            takeShare: () => '',
            shareTaken: () => undefined,
            shareDiscard: () => {
                throw new Error('bridge gone');
            },
        });
        inbox.arrive(share());
        expect(inbox.pending?.id).toBe('s9');
        expect(() => inbox.cancel('s9')).not.toThrow();
        expect(inbox.pending).toBeNull();
    });
});

describe('the desktop shell’s file drops', () => {
    it('hears a drop and reads its bytes by path', async () => {
        mockWindows('main');
        const asked: Array<[string, unknown]> = [];
        mockIPC(
            (cmd, args) => {
                asked.push([cmd, args]);
                return cmd === 'file_dropped' ? new Uint8Array([1, 2, 3]).buffer : null;
            },
            { shouldMockEvents: true },
        );
        const drops: ShellDrop[] = [];
        tauriDrops.onDrop((d) => drops.push(d));
        await new Promise((r) => setTimeout(r, 5));
        const drop: ShellDrop = { stage: 'drop', paths: ['/home/ann/a.png'] };
        await emit('file-drop', drop);
        await until(() => drops.length === 1, 'the drop heard');
        expect(drops[0]).toEqual(drop);
        expect([...(await tauriDrops.read('/home/ann/a.png'))]).toEqual([1, 2, 3]);
        expect(asked.at(-1)).toEqual(['file_dropped', { path: '/home/ann/a.png' }]);
    });
});
