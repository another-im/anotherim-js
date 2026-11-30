// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { ChatEntry, Message, Transfer } from '../src/protocol/model.js';
import { attachment, CHATS } from '../src/protocol/mock/fixtures.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { blocking } from '../src/state/blocking.js';
import { USE_THREADS } from '../src/state/preferences.js';
import type { MenuItem } from '../src/state/ui.js';
import { menuItems } from '../src/views/menus.js';
import { rowAddress } from '../src/views/common-actions.js';
import '../src/views/features.js';
import '../src/views/pinned-bar.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import '../src/views/chat-list.js';
import type { AimChatList } from '../src/views/chat-list.js';

/*
 * The orders of the two context menus the tester redrew: a chat row's
 * (#147: frequent first, destructive last, the address in the head) and a
 * message's (#148: one order of groups for own and received messages, text
 * and picture, and a short menu of its own for a send that failed). A group
 * ends where a line is drawn; each case below is a group list.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const ROOM = 'tacky@conference.another.im';

const settle = () => new Promise((r) => setTimeout(r, 20));

const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
    for (const stop of stops.splice(0)) await stop();
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

async function started() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    stops.push(() => backend.stop());
    return { store };
}

/** The labels in their groups: a new group where a line is drawn. */
function groups(items: MenuItem[]): string[][] {
    return items.reduce<string[][]>((out, i, n) => {
        if (n === 0 || i.separator) out.push([]);
        out[out.length - 1]!.push(i.label);
        return out;
    }, []);
}

function msg(over: Partial<Message>): Message {
    return {
        id: 'm1',
        timestamp: 1_700_000_000_000_000,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        server_status: '',
        content: { type: 'text', body: 'hello' },
        ...over,
    } as Message;
}

const URL = 'https://files.example.org/cat.png';
const picture = (over: Partial<Message> = {}) =>
    msg({ content: { type: 'media', caption: '', attachments: [attachment({ type: 'image', name: 'cat.png', mime: 'image/png', url: URL })] }, ...over });
const done: Transfer = { state: 'done', loaded: 9, total: 9, src: 'blob:x', width: 0, height: 0, error: '' };

describe('the message menu (#148)', () => {
    async function menu(over: { threads?: boolean; fetched?: boolean } = {}) {
        const { store } = await started();
        if (over.threads) store.settings.set(USE_THREADS, '1');
        if (over.fetched) {
            const real = store.state;
            vi.spyOn(store, 'state', 'get').mockReturnValue({ ...real, transfers: { [URL]: done } });
        }
        const chat = store.state.chats.find((c) => c.jid === PAVEL)!;
        const of = (m: Message, name: 'message' | 'failed-message' = 'message') => menuItems(name, { acc: ACC, chat, message: m }, store);
        return { store, chat, of };
    }

    it('own text: Reply, Reply in thread, Forward…, Edit, Copy text, Pin…, Select; Edit history, View XML; Delete…', async () => {
        const { of } = await menu({ threads: true });
        expect(groups(of(msg({ is_outgoing: true, edited: true, has_history: true })))).toEqual([
            ['Reply', 'Reply in thread', 'Forward…', 'Edit', 'Copy text', 'Pin…', 'Select'],
            ['Edit history', 'View XML'],
            ['Delete…'],
        ]);
    });

    it('own picture: Edit and Copy image (no Copy, no Open); Save…, Copy URL; Delete from cache, View XML; Delete…', async () => {
        const { of } = await menu({ threads: true, fetched: true });
        const items = of(picture({ is_outgoing: true }));
        expect(groups(items)).toEqual([
            ['Reply', 'Reply in thread', 'Forward…', 'Add caption', 'Copy image', 'Pin…', 'Select'],
            ['Save…', 'Copy URL'],
            ['Delete from cache', 'View XML'],
            ['Delete…'],
        ]);
        // Their own icons (#148 items 8 and the mockup's Copy image).
        expect(items.find((i) => i.label === 'Delete from cache')!.icon).toBe('cacheClear');
        expect(items.find((i) => i.label === 'Copy image')!.icon).toBe('image');
        // A caption of ours is edited with "Edit", not "Edit caption" (#148 item 5).
        const captioned = of(picture({ is_outgoing: true, content: { type: 'media', caption: 'look', attachments: [attachment({ type: 'image', name: 'cat.png', mime: 'image/png', url: URL })] } }));
        expect(captioned.map((i) => i.label)).toEqual(expect.arrayContaining(['Edit', 'Copy text', 'Copy image']));
        expect(captioned.map((i) => i.label)).not.toContain('Edit caption');
    });

    it('received text and picture: the same groups, Delete locally last', async () => {
        const { of } = await menu({ threads: true, fetched: true });
        expect(groups(of(msg({})))).toEqual([['Reply', 'Reply in thread', 'Forward…', 'Copy text', 'Pin…', 'Select'], ['View XML'], ['Delete locally']]);
        expect(groups(of(picture()))).toEqual([
            ['Reply', 'Reply in thread', 'Forward…', 'Copy image', 'Pin…', 'Select'],
            ['Save…', 'Copy URL'],
            ['Delete from cache', 'View XML'],
            ['Delete locally'],
        ]);
    });

    it('without threads has no Reply in thread, and the rest keeps its place', async () => {
        const { of } = await menu();
        expect(groups(of(msg({}))).at(0)).toEqual(['Reply', 'Forward…', 'Copy text', 'Pin…', 'Select']);
    });

    it('hides Copy URL for a file with no address to copy (#148 item 7)', async () => {
        const { of } = await menu();
        const share = picture({ content: { type: 'media', caption: '', attachments: [attachment({ type: 'image', name: 'cat.png', mime: 'image/png', url: 'aesgcm://x/cat.png#00ff' })] } });
        const labels = of(share).map((i) => i.label);
        expect(labels).not.toContain('Copy URL');
        expect(of(share).every((i) => !i.disabled)).toBe(true);
    });

    it('Delete… on our own message asks which; for everyone retracts, as Delete did', async () => {
        const { store, of } = await menu();
        const retract = vi.spyOn(store.api, 'messageRetract').mockResolvedValue(undefined as never);
        const local = vi.spyOn(store.api, 'messageDelete').mockResolvedValue(undefined as never);
        const own = msg({ is_outgoing: true });
        of(own).find((i) => i.label === 'Delete…')!.run();
        await settle();
        const d = store.ui.state.dialog!;
        expect(d).toMatchObject({ type: 'confirm', title: 'Delete message?', confirm: 'Delete for everyone', alternate: 'Delete on this device', danger: true });
        d.resolve(true as never);
        await settle();
        expect(retract).toHaveBeenCalledOnce();
        expect(local).not.toHaveBeenCalled();
        // Cancel does neither.
        of(own).find((i) => i.label === 'Delete…')!.run();
        await settle();
        store.ui.state.dialog!.resolve(false as never);
        await settle();
        expect(retract).toHaveBeenCalledOnce();
        expect(local).not.toHaveBeenCalled();
    });

    it('a send that failed: Retry; Edit, Copy text; View XML; Delete, and no reactions (#148 item 9)', async () => {
        const { store, of } = await menu({ threads: true });
        const failed = msg({ is_outgoing: true, server_status: 'failed' });
        expect(groups(of(failed, 'failed-message'))).toEqual([['Retry'], ['Edit', 'Copy text'], ['View XML'], ['Delete']]);
        // The encryption refused it: the way out in the clear too, asked first.
        const refused = msg({ is_outgoing: true, server_status: 'failed', encryption: 'omemo', fail_reason: 'encrypt' });
        expect(groups(of(refused, 'failed-message'))).toEqual([['Retry', 'Send without encryption…'], ['Edit', 'Copy text'], ['View XML'], ['Delete']]);
        // Delete is on this device, at once: the message never left it.
        const local = vi.spyOn(store.api, 'messageDelete').mockResolvedValue(undefined as never);
        of(failed, 'failed-message').find((i) => i.label === 'Delete')!.run();
        await settle();
        expect(store.ui.state.dialog).toBeNull();
        expect(local).toHaveBeenCalledWith(ACC, PAVEL, ['m1']);
    });
});

describe('the chat row menu (#147)', () => {
    it('groups a contact’s verbs: frequent first, then edits, then close and clear, Block… and Remove… red and last', async () => {
        const { store } = await started();
        blocking(store).ensure(ACC);
        await settle();
        const pavel = { ...store.state.chats.find((c) => c.jid === PAVEL)!, unread: 2, pinned: 0 } as ChatEntry;
        const items = menuItems('chat-row', { acc: ACC, chat: pavel }, store);
        const all = groups(items);
        expect(all[0]!.slice(0, 3)).toEqual(['Pin chat', 'Notifications', 'Mark read']);
        // Start call and Start secret chat with them when the contact takes them.
        for (const l of all[0]!.slice(3)) expect(['Start call', 'Start secret chat']).toContain(l);
        expect(all.slice(1)).toEqual([['Add to group', 'Select'], ['Rename…'], ['Close chat', 'Clear history…'], ['Block…', 'Remove…']]);
        // Refresh avatar is on the contact's page, under More; only a room's row has it.
        expect(items.map((i) => i.label)).not.toContain('Refresh avatar');
        const room = { ...pavel, jid: 'r@conference.example?join', groupchat: true } as ChatEntry;
        expect(menuItems('chat-row', { acc: ACC, chat: room }, store).map((i) => i.label)).toContain('Refresh avatar');
        // No Open chat (a click opens it), no Copy address (it is in the head).
        expect(items.map((i) => i.label)).not.toContain('Open chat');
        expect(items.map((i) => i.label)).not.toContain('Copy address');
        // Red only for what removes or blocks the contact; Clear history… a broom.
        expect(items.filter((i) => i.danger).map((i) => i.label)).toEqual(['Block…', 'Remove…']);
        expect(items.find((i) => i.label === 'Clear history…')!.icon).toBe('broom');
    });

    it('puts a stranger’s Add to contacts in the first group', async () => {
        const { store } = await started();
        const free = { ...store.state.chats.find((c) => c.jid === PAVEL)!, source: 'free' } as ChatEntry;
        const all = groups(menuItems('chat-row', { acc: ACC, chat: free }, store));
        expect(all[0]).toContain('Add to contacts');
        expect(all.flat()).not.toContain('Rename…');
    });

    it('shows the address under the name, which a click on it or on the copy button copies', async () => {
        const { store } = await started();
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = store;
        const list = document.createElement('aim-chat-list') as AimChatList;
        list.store = store;
        list.acc = ACC;
        list.chats = CHATS;
        document.body.append(list, overlays);
        await list.updateComplete;
        const copy = vi.spyOn(store.ui, 'copy').mockResolvedValue();
        for (const pick of ['.addr:not(.addr-copy)', '.addr-copy']) {
            const row = [...list.shadowRoot!.querySelectorAll<HTMLElement>('li')].find((li) => li.querySelector('.name')?.textContent?.trim() === 'Pavel')!;
            row.querySelector<HTMLElement>('button.row')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: 5, clientY: 5 }));
            expect(store.ui.state.menu).toMatchObject({ title: 'Pavel', address: PAVEL });
            await overlays.updateComplete;
            const head = overlays.shadowRoot!.querySelector('.menu-title')!;
            expect(head.querySelector('.addr:not(.addr-copy)')!.textContent!.trim()).toBe(PAVEL);
            head.querySelector<HTMLButtonElement>(pick)!.click();
            expect(store.ui.state.menu).toBeNull();
        }
        expect(copy.mock.calls).toEqual([
            [PAVEL, 'Address copied'],
            [PAVEL, 'Address copied'],
        ]);
        // A room's address without its ?join; none for a secret chat's row.
        expect(rowAddress({ jid: `${ROOM}?join`, groupchat: true } as ChatEntry)).toBe(ROOM);
        expect(rowAddress({ jid: PAVEL, kind: 'secret' } as unknown as ChatEntry)).toBe('');
    });
});
