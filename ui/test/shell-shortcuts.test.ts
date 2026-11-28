// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { fakeAndroidShell } from './android-shell-fake.js';
import { SHORTCUT_MAX, shellShortcutSync, shortcutRows, shortcutWorthy } from '../src/state/shell-shortcuts.js';
import { chatRow, seededStore } from './seeded-store.js';
import { flush } from './fake-transport.js';

/*
 * The recent chats the page tells the Android shell as the system's
 * conversations and direct-share targets (ChatShortcuts.kt; the shell audit
 * of 2026-11-02, android-3).
 */
const ANN = 'ann@another.im';
const WORK = 'ann@work.example';
const PIC = 'data:image/png;base64,iVBORw==';

const name = (_acc: string, c: ChatEntry) => c.name ?? '';
const none = () => '';

describe('the chats told as shortcuts', () => {
    it('are the newest chats with history, never a closed or secret one', () => {
        expect(shortcutWorthy(chatRow({ jid: 'a@x', last_activity: 5 }))).toBe(true);
        expect(shortcutWorthy(chatRow({ jid: 'a@x', last_activity: 0 }))).toBe(false);
        expect(shortcutWorthy(chatRow({ jid: 'a@x', closed: true }))).toBe(false);
        expect(shortcutWorthy(chatRow({ jid: 'a@x/res', kind: 'secret' as never }))).toBe(false);
        expect(shortcutWorthy(chatRow({ jid: 'a+e2e-1@gw', kind: 'mtproto' }))).toBe(false);
        const rows = shortcutRows(
            [
                chatRow({ jid: 'old@x', name: 'Old', last_activity: 1, acc: ANN }),
                chatRow({ jid: 'room@muc.x?join', name: 'Room', groupchat: true, last_activity: 9, acc: ANN }),
                chatRow({ jid: 'new@x', name: 'New', last_activity: 7, acc: WORK }),
            ],
            ANN,
            name,
            (_acc, jid) => (jid === 'new@x' ? PIC : jid === 'old@x' ? './icons/icon-192.png' : ''),
        );
        // Newest first, across the accounts; a picture only as a data: URL.
        expect(rows).toEqual([
            { acc: ANN, jid: 'room@muc.x?join', name: 'Room', avatar: '' },
            { acc: WORK, jid: 'new@x', name: 'New', avatar: PIC },
            { acc: ANN, jid: 'old@x', name: 'Old', avatar: '' },
        ]);
    });

    it(`are ${SHORTCUT_MAX} at most, each chat once, named by its address when it has no name`, () => {
        const many = Array.from({ length: 12 }, (_, i) => chatRow({ jid: `c${i}@x`, last_activity: i + 1, acc: ANN }));
        const twice = [chatRow({ jid: 'r@m?join', last_activity: 3, acc: ANN, name: '' }), chatRow({ jid: 'R@m', last_activity: 2, acc: ANN })];
        expect(shortcutRows(many, ANN, name, none)).toHaveLength(SHORTCUT_MAX);
        expect(shortcutRows(twice, ANN, name, none)).toEqual([{ acc: ANN, jid: 'r@m?join', name: 'r@m', avatar: '' }]);
    });

    it('go to the shell once loaded, again only when they change or a picture arrives', async () => {
        const sent: unknown[] = [];
        const shell = fakeAndroidShell({ chatShortcuts: (json: string) => void sent.push(JSON.parse(json)) });
        const { store, transport } = await seededStore({ [ANN]: [chatRow({ jid: 'mira@x', name: 'Mira', last_activity: 5 })] });
        let pic = '';
        vi.spyOn(store.avatars, 'src').mockImplementation(() => pic);
        shellShortcutSync(store, shell);
        expect(sent).toEqual([[{ acc: ANN, jid: 'mira@x', name: 'Mira', avatar: '' }]]);
        // Nothing new: nothing sent.
        store.ui.toast('x', 1);
        await flush();
        expect(sent).toHaveLength(1);
        // Her picture came.
        pic = PIC;
        transport.event('avatar', 'Update', { acc: ANN, jid: 'mira@x', hash: 'h1' });
        await flush();
        expect(sent.at(-1)).toEqual([{ acc: ANN, jid: 'mira@x', name: 'Mira', avatar: PIC }]);
    });

    it('are not told to a shell without them', async () => {
        const { store } = await seededStore({ [ANN]: [] });
        expect(shellShortcutSync(store, fakeAndroidShell())).toBeNull();
        expect(shellShortcutSync(store, null)).toBeNull();
    });
});
