// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryAppShelf } from '../src/state/app-shelf.js';
import { APPS_MAX, apps } from '../src/state/apps.js';
import type { Store } from '../src/state/store.js';
import { Ui } from '../src/state/ui.js';

/*
 * The saved apps (DESIGN §5 of webapps-1212): kept as the saved GIFs are,
 * named by libtacky's `webxdc inspect`, sent again by `webxdc send_app`.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';

function fakeStore(opts: { files?: boolean; kind?: string } = {}) {
    const ui = new Ui();
    const toast = vi.spyOn(ui, 'toast');
    const features = new Map<string, unknown>();
    const requests: Array<[string, string, Record<string, unknown>]> = [];
    const sendApp = vi.fn(async () => 'app-id');
    let n = 0;
    const store = {
        state: { activeAccount: ACC, openChat: PAVEL, chats: [{ acc: ACC, jid: PAVEL, kind: opts.kind ?? 'chat' }] },
        ui,
        attachmentBytes: vi.fn(async (url: string) => new TextEncoder().encode(`bytes of ${url}`)),
        backend: {
            files: opts.files === false ? undefined : { put: vi.fn(async (name: string) => `/xfer/${++n}-${name}`) },
        },
        api: {
            wire: {
                webxdc: {
                    send_app: sendApp,
                    inspect: vi.fn(async (args: Record<string, unknown>) => {
                        requests.push(['webxdc', 'inspect', args]);
                        return { name: 'Poll', source_code_url: 'https://codeberg.org/webxdc/poll', icon: 'iVBO', icon_mime: 'image/png', files: [], size: 9 };
                    }),
                },
            },
        },
        feature<T>(key: string, make: (s: unknown) => T): T {
            if (!features.has(key)) features.set(key, make(store));
            return features.get(key) as T;
        },
    };
    return { store: store as unknown as Store, toast, requests, sendApp };
}

afterEach(() => vi.restoreAllMocks());

describe('the saved apps', () => {
    it('keeps an app from a message, named and drawn by libtacky’s reader, once per bytes', async () => {
        const { store, toast, requests } = fakeStore();
        const a = apps(store, memoryAppShelf());
        await a.saveFromMessage({ url: 'https://x/poll.xdc', name: 'poll.xdc' });
        expect(toast).toHaveBeenLastCalledWith('App saved');
        expect(requests[0]).toEqual(['webxdc', 'inspect', { acc: ACC, path: '/xfer/1-poll.xdc' }]);
        expect(a.list()).toMatchObject([{ name: 'Poll', file: 'poll.xdc', icon: 'data:image/png;base64,iVBO', source: 'https://codeberg.org/webxdc/poll' }]);
        await a.saveFromMessage({ url: 'https://x/poll.xdc', name: 'poll.xdc' });
        expect(a.list()).toHaveLength(1);
        await a.saveFromMessage({ url: 'https://x/other.xdc', name: 'other' });
        expect(a.list().map((x) => x.file)).toEqual(['other.xdc', 'poll.xdc']);
        await a.remove(a.list()[0]!.id);
        expect(a.list().map((x) => x.file)).toEqual(['poll.xdc']);
    });

    it('hands the archive over whole where the backend has no files', async () => {
        const { store, requests } = fakeStore({ files: false });
        await apps(store, memoryAppShelf()).saveFromMessage({ url: 'https://x/a.xdc', name: 'a.xdc' });
        expect(requests[0]![2]).toEqual({ acc: ACC, data: btoa('bytes of https://x/a.xdc') });
    });

    it('keeps at most APPS_MAX, the oldest going, said so', async () => {
        const { store, toast } = fakeStore();
        const a = apps(store, memoryAppShelf());
        for (let i = 0; i <= APPS_MAX; i++) await a.saveFromMessage({ url: `https://x/${i}.xdc`, name: `${i}.xdc` });
        expect(a.list()).toHaveLength(APPS_MAX);
        expect(a.list().at(-1)!.file).toBe('1.xdc');
        expect(toast).toHaveBeenCalledWith('The oldest saved app was removed to make room.', 4000);
    });

    it('refuses a file that is no .xdc', async () => {
        const { store, toast } = fakeStore();
        await apps(store, memoryAppShelf()).addFile(new File(['x'], 'cat.gif'));
        expect(toast).toHaveBeenLastCalledWith('Could not save the app: An app is a .xdc file.', 5000);
    });

    it('sends a saved app into the chat as an app, never into a secret chat', async () => {
        const { store, sendApp } = fakeStore();
        const a = apps(store, memoryAppShelf());
        await a.addFile(new File(['zip'], 'poll.xdc'));
        await a.sendSaved(ACC, PAVEL, a.list()[0]!.id);
        expect(sendApp).toHaveBeenCalledWith({ acc: ACC, jid: PAVEL, path: '/xfer/2-poll.xdc' });
        const secret = fakeStore({ kind: 'secret' });
        await apps(secret.store, memoryAppShelf()).sendFile(ACC, PAVEL, new File(['zip'], 'poll.xdc'));
        expect(secret.sendApp).not.toHaveBeenCalled();
        expect(secret.toast).toHaveBeenLastCalledWith('A secret chat carries text only.', 5000);
    });

    it('says why libtacky refused an app', async () => {
        const { store, sendApp, toast } = fakeStore();
        sendApp.mockRejectedValueOnce(new Error('WEBXDC ENCRYPTED the chat reads OMEMO 0.3 alone'));
        await apps(store, memoryAppShelf()).sendFile(ACC, PAVEL, new File(['zip'], 'poll.xdc'));
        expect(toast).toHaveBeenLastCalledWith('Could not send the app: Apps cannot run in this encrypted chat.', 5000);
    });
});
