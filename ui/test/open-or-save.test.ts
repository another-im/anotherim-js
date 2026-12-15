// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { openOrSave } from '../src/views/chat-actions.js';
import { apps } from '../src/state/apps.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { flush } from './fake-transport.js';

/*
 * A file the app cannot show, clicked, asks whether to open it with the app
 * the system has for it or to save it (the user, 2026-10-21: "when file is
 * unknown and we can't show it - then ask user to whether open or save this
 * file on click. 'Open' should open the file by operating system preferred
 * app").
 */

async function opened() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.replaceChildren(overlays);
    await overlays.updateComplete;
    return { backend, store, overlays };
}

async function drawn(overlays: AimOverlays) {
    for (let i = 0; i < 3; i++) {
        await overlays.updateComplete;
        await flush();
    }
}

const button = (overlays: AimOverlays, sel: string) => overlays.shadowRoot!.querySelector<HTMLButtonElement>(sel);

afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

describe('Ui.choose', () => {
    it('draws Cancel, the alternate and the confirm button, and answers which was pressed', async () => {
        const { backend, store, overlays } = await opened();
        let answer = store.ui.choose({ title: 'notes.zip', text: 'Open or save?', confirm: 'Open', alternate: 'Save…' });
        await drawn(overlays);
        const labels = [...overlays.shadowRoot!.querySelectorAll('.dialog .buttons button')].map((b) => b.textContent?.trim());
        expect(labels).toEqual(['Cancel', 'Save…', 'Open']);
        button(overlays, '.dialog .alternate')!.click();
        expect(await answer).toBe('alternate');
        expect(store.ui.state.dialog).toBeNull();

        answer = store.ui.choose({ title: 'notes.zip', confirm: 'Open', alternate: 'Save…' });
        await drawn(overlays);
        button(overlays, '.dialog button[type=submit]')!.click();
        expect(await answer).toBe('confirm');

        answer = store.ui.choose({ title: 'notes.zip', confirm: 'Open', alternate: 'Save…' });
        await drawn(overlays);
        button(overlays, '.dialog .cancel')!.click();
        expect(await answer).toBeNull();

        // A plain confirm has no alternate.
        void store.ui.confirm({ title: 'Join?', confirm: 'Join' });
        await drawn(overlays);
        expect(button(overlays, '.dialog .alternate')).toBeNull();
        store.ui.cancelDialog();
        await backend.stop();
    });
});

describe('openOrSave', () => {
    it('in the desktop app, Open saves quietly and hands the file to the system opener, Save… saves through the dialog, Cancel does nothing', async () => {
        const { backend, store, overlays } = await opened();
        const opened_: string[] = [];
        const host = {
            put: async () => '',
            scratch: async () => '',
            take: async () => new Uint8Array(),
            save: async () => '',
            open: async (path: string) => void opened_.push(path),
        };
        vi.spyOn(store.backend, 'files', 'get').mockReturnValue(host);
        const save = vi.spyOn(store, 'saveAttachment').mockResolvedValue('/home/ann/Downloads/table.csv');
        const toasts: string[] = [];
        vi.spyOn(store.ui, 'toast').mockImplementation((text) => void toasts.push(text));
        const file = { url: 'https://x/table.csv', name: 'table.csv', mime: 'text/csv' };

        let done = openOrSave(store, file);
        await drawn(overlays);
        expect(overlays.shadowRoot!.querySelector('.dialog h2')!.textContent).toBe('table.csv');
        button(overlays, '.dialog button[type=submit]')!.click();
        await done;
        await flush();
        expect(save).toHaveBeenLastCalledWith('https://x/table.csv', 'table.csv', '', { quiet: true });
        expect(opened_).toEqual(['/home/ann/Downloads/table.csv']);

        done = openOrSave(store, file);
        await drawn(overlays);
        button(overlays, '.dialog .alternate')!.click();
        await done;
        expect(save).toHaveBeenLastCalledWith('https://x/table.csv', 'table.csv', 'text/csv');
        expect(toasts).toEqual(['Saved to /home/ann/Downloads/table.csv.']);

        save.mockClear();
        done = openOrSave(store, file);
        await drawn(overlays);
        button(overlays, '.dialog .cancel')!.click();
        await done;
        expect(save).not.toHaveBeenCalled();
        expect(opened_).toHaveLength(1);
        await backend.stop();
    });

    it('a .xdc shared as a plain file (no thread) is never handed to another app: Add to apps keeps it, Save… saves it', async () => {
        const { backend, store, overlays } = await opened();
        const opened_: string[] = [];
        const host = {
            put: async () => '',
            scratch: async () => '',
            take: async () => new Uint8Array(),
            save: async () => '',
            open: async (path: string) => void opened_.push(path),
        };
        vi.spyOn(store.backend, 'files', 'get').mockReturnValue(host);
        const save = vi.spyOn(store, 'saveAttachment').mockResolvedValue('/home/ann/Downloads/poll.xdc');
        const keep = vi.spyOn(apps(store), 'saveFromMessage').mockResolvedValue();
        vi.spyOn(store.ui, 'toast').mockImplementation(() => {});
        // A plain share from a bot: no thread, a zip type, the .xdc name.
        const file = { url: 'https://x/poll.xdc', name: 'poll.xdc', mime: 'application/zip' };

        let done = openOrSave(store, file, 'ann@another.im');
        await drawn(overlays);
        const labels = [...overlays.shadowRoot!.querySelectorAll('.dialog .buttons button')].map((b) => b.textContent?.trim());
        expect(labels).toEqual(['Cancel', 'Save…', 'Add to apps']);
        button(overlays, '.dialog button[type=submit]')!.click();
        await done;
        await flush();
        expect(keep).toHaveBeenCalledWith('ann@another.im', { url: 'https://x/poll.xdc', name: 'poll.xdc' });
        expect(save).not.toHaveBeenCalled();
        expect(opened_).toEqual([]);

        done = openOrSave(store, { url: 'https://x/a', name: 'app', mime: 'application/webxdc+zip' }, 'ann@another.im');
        await drawn(overlays);
        button(overlays, '.dialog .alternate')!.click();
        await done;
        expect(save).toHaveBeenLastCalledWith('https://x/a', 'app', 'application/webxdc+zip');
        expect(opened_).toEqual([]);
        expect(keep).toHaveBeenCalledOnce();
        await backend.stop();
    });
});
