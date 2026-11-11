// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { chatActions } from '../src/state/chat-actions.js';
import { USE_TAGS } from '../src/state/preferences.js';
import { TAG_ONLINE, TAGS_BAR, tags, tagUnread } from '../src/state/tags.js';
import { fakeBackend } from './fake-transport.js';
import '../src/views/chat-list.js';
import '../src/views/features.js';
import '../src/views/overlays.js';
import type { AimChatList } from '../src/views/chat-list.js';
import type { AimOverlays } from '../src/views/overlays.js';
import type { AimTagBar } from '../src/views/tag-bar.js';
import type { AimTagEditorSheet } from '../src/views/tag-editor-sheet.js';

/*
 * The chat list's tags as the reader meets them (the user, 2026-10-26:
 * Telegram's folder tabs): Settings' "Use tags", the tab bar under the
 * header, the tab menu, and the editor sheet. Over the
 * mock backend, whose two sample tags are "Duck pond" (a roster group) and
 * "Work" (two chosen chats).
 */

async function opened() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await vi.waitFor(() => expect(tags(store).custom.length).toBe(2));
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    const list = document.createElement('aim-chat-list') as AimChatList;
    list.store = store;
    list.acc = store.state.activeAccount;
    list.chats = store.state.chats;
    store.subscribe((s) => (list.chats = s.chats));
    document.body.replaceChildren(list, overlays);
    await list.updateComplete;
    return { backend, store, list, overlays };
}

function root(el: HTMLElement): ShadowRoot {
    return el.shadowRoot!;
}

async function bar(list: AimChatList): Promise<AimTagBar | null> {
    await list.updateComplete;
    const b = root(list).querySelector('aim-tag-bar') as AimTagBar | null;
    if (b) await b.updateComplete;
    return b;
}

function rowJids(list: AimChatList): string[] {
    return [...root(list).querySelectorAll('.scroll > ul:not(.contacts) > li')].map((li) => li.getAttribute('data-jid') ?? '');
}

async function editor(overlays: AimOverlays): Promise<AimTagEditorSheet> {
    await overlays.updateComplete;
    await vi.waitFor(() => expect(root(overlays).querySelector('aim-tag-editor-sheet')).not.toBeNull());
    const el = root(overlays).querySelector('aim-tag-editor-sheet') as AimTagEditorSheet;
    await el.updateComplete;
    return el;
}

/** Pick a choice of the editor's Show (a select: six choices, settings-rows' choiceRow). */
async function show(ed: AimTagEditorSheet, value: string) {
    const sel = root(ed).querySelector<HTMLSelectElement>('select[data-group="tag-show"]')!;
    sel.value = value;
    sel.dispatchEvent(new Event('change'));
    await ed.updateComplete;
}

describe('the tag bar', () => {
    it('is out by default, with no folder button in the search row, and goes while "Use tags" is off', async () => {
        const { store, list } = await opened();
        // The user, 2026-11-05: the "Folders" button goes to the account menu as a "Show tags" check.
        expect(root(list).querySelector('.search-row .tags-toggle, .search-row .sort')).toBeNull();
        const b = (await bar(list))!;
        expect(b).not.toBeNull();
        expect([...root(b).querySelectorAll('.tab')].map((x) => x.textContent!.trim().replace(/\s+\d+$/, ''))).toEqual([
            'All chats',
            'Duck pond',
            'Work',
        ]);
        expect(root(b).querySelector('.tab[data-tag="all"]')!.getAttribute('aria-selected')).toBe('true');
        store.settings.set(USE_TAGS, '0');
        expect(tags(store).barShown).toBe(false);
        expect(await bar(list)).toBeNull();
        store.settings.set(USE_TAGS, '1');
        expect(await bar(list)).not.toBeNull();
    });

    it('setBarShown puts the bar away and out again, remembered as a setting, and no tag narrows the list meanwhile', async () => {
        const { store, list } = await opened();
        expect(tags(store).barShown).toBe(true);
        expect(await bar(list)).not.toBeNull();
        tags(store).select(tags(store).custom.find((tag) => tag.name === 'Work')!.id);
        expect(Object.keys(tags(store).filter).length).toBeGreaterThan(0);
        tags(store).setBarShown(false);
        expect(store.settings.get(TAGS_BAR)).toBe('0');
        expect(tags(store).barShown).toBe(false);
        expect(tags(store).filter).toEqual({});
        expect(await bar(list)).toBeNull();
        tags(store).setBarShown(true);
        expect(store.settings.get(TAGS_BAR)).toBe('1');
        expect(await bar(list)).not.toBeNull();
        expect(Object.keys(tags(store).filter).length).toBeGreaterThan(0);
    });

    it('a tag that leaves out offline contacts keeps the online ones and every room in the list', async () => {
        const { store, list } = await opened();
        const acc = store.state.activeAccount;
        const mine = chatActions(store).untagged(store.state.chats, acc);
        const tag = await tags(store).save({ name: 'Online', filter: { online: true } as never });
        tags(store).select(tag.id);
        await bar(list);
        const want = mine
            .filter((c) => c.groupchat || c.pm === true || c.self === 1 || c.self === true || c.jid === acc || ((c.presence ?? '') !== '' && c.presence !== 'offline'))
            .map((c) => c.jid);
        expect(want.length).toBeLessThan(mine.length);
        expect(want.some((jid) => mine.find((c) => c.jid === jid)!.groupchat)).toBe(true);
        expect(rowJids(list)).toEqual(want);
    });

    it('All chats keeps New tag… in its menu, so a first tag is made without the old button', async () => {
        const { store, list } = await opened();
        const b = (await bar(list))!;
        root(b).querySelector('.tab[data-tag="all"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true, clientX: 5, clientY: 5 }));
        expect(store.ui.state.menu!.items.map((i) => i.label)).toContain('New tag…');
    });

    it('narrows the list to the tag in front, and a search looks past it', async () => {
        const { store, list } = await opened();
        store.settings.set(USE_TAGS, '1');
        const b = (await bar(list))!;
        const all = rowJids(list);
        expect(all.length).toBeGreaterThan(2);
        root(b).querySelector<HTMLButtonElement>('.tab[data-tag="t0c0ffee0"]')!.click();
        await vi.waitFor(() => expect(tags(store).active).toBe('t0c0ffee0'));
        await list.updateComplete;
        expect(rowJids(list).sort()).toEqual(['nadia@example.org', 'tacky@conference.another.im'].filter((j) => all.includes(j)).sort());
        // "Use tags" off: no tag narrows anything, whatever is in front.
        store.settings.set(USE_TAGS, '0');
        await list.updateComplete;
        expect(rowJids(list)).toEqual(all);
        store.settings.set(USE_TAGS, '1');
        chatActions(store).setFilter('a');
        await list.updateComplete;
        expect(chatActions(store).chats(store.state.chats).length).toBeGreaterThanOrEqual(rowJids(list).length);
        chatActions(store).setFilter('');
    });

    it('counts each tab’s chats that wait unread, muted ones apart', () => {
        const rows = [
            { jid: 'a@x', acc: 'me@x', groupchat: false, kind: 'chat', unread: 2, groups: [] },
            { jid: 'b@x', acc: 'me@x', groupchat: false, kind: 'chat', unread: 1, groups: [], muted: 1, muted_until: 'never' },
            { jid: 'c@x', acc: 'me@x', groupchat: false, kind: 'chat', unread: 0, groups: [] },
        ] as never[];
        expect(tagUnread({}, rows, 'me@x')).toEqual({ count: 1, muted: 1 });
        expect(tagUnread({ chats: ['b@x'] }, rows, 'me@x')).toEqual({ count: 0, muted: 1 });
    });

    it('counts People, Bots, Groups and Channels by the rows’ bot and channel (#84)', () => {
        const rows = [
            { jid: 'p@x', acc: 'me@x', groupchat: false, kind: 'chat', unread: 1, groups: [] },
            { jid: 'bot@x', acc: 'me@x', groupchat: false, kind: 'chat', bot: true, unread: 3, groups: [] },
            { jid: 'g@muc.x', acc: 'me@x', groupchat: true, kind: 'muc', unread: 2, groups: [] },
            { jid: 'ch@muc.x', acc: 'me@x', groupchat: true, kind: 'muc', channel: true, unread: 5, groups: [], muted: 1, muted_until: 'never' },
        ] as never[];
        expect(tagUnread({ kind: 'chat', bot: false } as never, rows, 'me@x')).toEqual({ count: 1, muted: 0 });
        expect(tagUnread({ kind: 'chat', bot: true } as never, rows, 'me@x')).toEqual({ count: 1, muted: 0 });
        expect(tagUnread({ kind: 'muc', channel: false } as never, rows, 'me@x')).toEqual({ count: 1, muted: 0 });
        expect(tagUnread({ kind: 'muc', channel: true } as never, rows, 'me@x')).toEqual({ count: 0, muted: 1 });
        // The "Private" of before #84 counted the bot too.
        expect(tagUnread({ kind: 'chat' }, rows, 'me@x')).toEqual({ count: 2, muted: 0 });
    });

    it('walks the tabs with the arrows, Home and End', async () => {
        const { store, list } = await opened();
        store.settings.set(USE_TAGS, '1');
        const b = (await bar(list))!;
        const tablist = root(b).querySelector('[role="tablist"]')!;
        const key = (k: string) => tablist.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
        key('ArrowRight');
        expect(tags(store).active).toBe('t0badcafe');
        key('End');
        expect(tags(store).active).toBe('t0c0ffee0');
        key('ArrowRight');
        expect(tags(store).active).toBe('t0c0ffee0');
        key('Home');
        expect(tags(store).active).toBe('all');
    });

    it('offers only New tag on All chats, and Edit, the moves and Delete on a tag of one’s own', async () => {
        const { store, list } = await opened();
        store.settings.set(USE_TAGS, '1');
        const b = (await bar(list))!;
        const menuOf = (id: string) => {
            root(b).querySelector(`.tab[data-tag="${id}"]`)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 5, clientY: 5 }));
            return store.ui.state.menu!.items.map((i) => i.label);
        };
        expect(menuOf('all')).toEqual(['New tag…']);
        expect(menuOf('t0badcafe')).toEqual(['Edit tag…', 'Move right', 'Delete tag…', 'New tag…']);
        expect(menuOf('t0c0ffee0')).toEqual(['Edit tag…', 'Move left', 'Delete tag…', 'New tag…']);
        store.ui.state.menu!.items.find((i) => i.label === 'Move left')!.run!();
        await vi.waitFor(() => expect(tags(store).custom.map((x) => x.id)).toEqual(['t0c0ffee0', 't0badcafe']));
    });

    it('keeps a tab menu a long press opened while the finger is still down', async () => {
        const { store, list } = await opened();
        store.settings.set(USE_TAGS, '1');
        const b = (await bar(list))!;
        root(b).querySelector('.tab[data-tag="t0badcafe"]')!.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true, composed: true, cancelable: true, clientX: 5, clientY: 5 }));
        await vi.waitFor(() => expect(store.ui.state.menu?.items.map((i) => i.label)).toContain('Edit tag…'));
        // What the engine makes of the same touch at its own delay -- a
        // contextmenu hit-tested on the menu now under the finger -- is
        // swallowed before the menu's scrim can close the menu on it
        // (audit 2026-11-02 U4-3), until the finger lifts.
        const late = new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true });
        document.body.dispatchEvent(late);
        expect(late.defaultPrevented).toBe(true);
        expect(store.ui.state.menu).toBeTruthy();
        window.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'touch', bubbles: true, composed: true, cancelable: true, clientX: 5, clientY: 5 }));
        const after = new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true });
        document.body.dispatchEvent(after);
        expect(after.defaultPrevented).toBe(false);
    });

    it('deletes a tag once confirmed, and All chats comes to the front', async () => {
        const { store, list } = await opened();
        store.settings.set(USE_TAGS, '1');
        const b = (await bar(list))!;
        tags(store).select('t0badcafe');
        root(b).querySelector('.tab[data-tag="t0badcafe"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
        store.ui.state.menu!.items.find((i) => i.label === 'Delete tag…')!.run!();
        await vi.waitFor(() => expect(store.ui.state.dialog).not.toBeNull());
        const dialog = store.ui.state.dialog!;
        if (dialog.type === 'confirm') dialog.resolve(true);
        await vi.waitFor(() => expect(tags(store).custom.map((x) => x.id)).toEqual(['t0c0ffee0']));
        expect(tags(store).active).toBe('all');
    });
});

describe('the tag editor', () => {
    it('makes a tag of chosen chats, leaves out the muted, and puts it in front', async () => {
        const { store, overlays } = await opened();
        store.ui.open('tag-editor', {});
        const ed = await editor(overlays);
        const r = root(ed);
        const save = r.querySelector<HTMLButtonElement>('button.save')!;
        expect(save.disabled).toBe(true);
        const name = r.querySelector<HTMLInputElement>('#tag-name')!;
        name.value = 'Pond';
        name.dispatchEvent(new Event('input'));
        await show(ed, 'chosen');
        expect(save.disabled).toBe(true);
        r.querySelector<HTMLButtonElement>('.add-include')!.click();
        await ed.updateComplete;
        const pick = r.querySelector<HTMLInputElement>('.picker label.chat[data-chat="mira@example.org"] input')!;
        pick.checked = true;
        pick.dispatchEvent(new Event('change'));
        await ed.updateComplete;
        r.querySelector<HTMLButtonElement>('.skip-muted')!.click();
        await ed.updateComplete;
        expect(ed.filter()).toEqual({ chats: ['mira@example.org'], muted: false });
        expect(save.disabled).toBe(false);
        r.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await vi.waitFor(() => expect(tags(store).custom.map((x) => x.name)).toEqual(['Duck pond', 'Work', 'Pond']));
        const made = tags(store).custom[2]!;
        expect(made.filter).toEqual({ chats: ['mira@example.org'], muted: false });
        await vi.waitFor(() => expect(tags(store).active).toBe(made.id));
    });

    it('keeps the chat picker in its place, scrolled, while chats are ticked in or out, in Chosen and in Left out, the ticked ones chips over it', async () => {
        const { store, overlays } = await opened();
        store.ui.open('tag-editor', {});
        const ed = await editor(overlays);
        const r = root(ed);
        await show(ed, 'chosen');
        for (const [add, which] of [
            ['.add-include', 'include'],
            ['.add-exclude', 'exclude'],
        ] as const) {
            r.querySelector<HTMLButtonElement>(add)!.click();
            await ed.updateComplete;
            const list = r.querySelector<HTMLElement>('.picker .list')!;
            const search = r.querySelector<HTMLInputElement>('.pick-search')!;
            list.scrollTop = 120;
            const keys = [...list.querySelectorAll('label.chat')].map((l) => l.getAttribute('data-chat')!);
            expect(keys.length).toBeGreaterThan(2);
            // Each tick is a chip over the picker, and the picker is the same
            // element after it, so it stays where it was, scrolled, with its search.
            const chips = () => [...r.querySelectorAll(`.tag-${which} .chips .chip`)].map((c) => c.getAttribute('data-chat'));
            for (const key of keys.slice(-2)) {
                const box = list.querySelector<HTMLInputElement>(`label.chat[data-chat="${key}"] input`)!;
                box.checked = true;
                box.dispatchEvent(new Event('change'));
                await ed.updateComplete;
                expect(chips().at(-1)).toBe(key);
                expect(r.querySelector('.picker .list')).toBe(list);
                expect(r.querySelector('.pick-search')).toBe(search);
                expect(list.scrollTop).toBe(120);
            }
            const box = list.querySelector<HTMLInputElement>(`label.chat[data-chat="${keys.at(-1)}"] input`)!;
            box.checked = false;
            box.dispatchEvent(new Event('change'));
            await ed.updateComplete;
            expect(r.querySelector('.picker .list')).toBe(list);
            expect(ed.filter()[which === 'include' ? 'chats' : 'exclude']).toEqual(keys.slice(-2, -1));
            r.querySelector<HTMLButtonElement>('.pick-done')!.click();
            await ed.updateComplete;
            // Done leaves the chips as they were, each with its cross.
            expect(chips()).toEqual(keys.slice(-2, -1));
            expect(r.querySelector(`.tag-${which} .chip[data-chat="${keys.at(-2)}"] .drop`)).not.toBeNull();
        }
    });

    it('shows a list’s chats as chips under what the list is and how many, open or not, and a chip’s cross takes its chat out', async () => {
        const { store, overlays } = await opened();
        store.ui.open('tag-editor', { id: 't0c0ffee0' });
        const ed = await editor(overlays);
        const r = root(ed);
        const chips = (card: string) => [...r.querySelectorAll(`.tag-${card} .chips .chip`)].map((c) => c.getAttribute('data-chat'));
        // The caption's words, its count apart: "Chosen chats 2 chosen".
        const caption = (card: string) => {
            const c = r.querySelector(`.tag-${card} .caption`);
            return c ? [...c.children].map((s) => s.textContent!.trim()).filter(Boolean).join(' ') : undefined;
        };
        // A tag saved before the chips: its chats are chips at once, no rows.
        expect(chips('include')).toEqual(['tacky@conference.another.im', 'nadia@example.org']);
        expect(caption('include')).toBe('Chosen chats 2 chosen');
        expect(r.querySelector('.tag-include div.chat')).toBeNull();
        r.querySelector<HTMLButtonElement>('.add-include')!.click();
        await ed.updateComplete;
        expect(chips('include')).toEqual(['tacky@conference.another.im', 'nadia@example.org']);
        const box = r.querySelector<HTMLInputElement>('.picker label.chat[data-chat="mira@example.org"] input')!;
        box.checked = true;
        box.dispatchEvent(new Event('change'));
        await ed.updateComplete;
        expect(chips('include')).toEqual(['tacky@conference.another.im', 'nadia@example.org', 'mira@example.org']);
        expect(caption('include')).toBe('Chosen chats 3 chosen');
        r.querySelector<HTMLButtonElement>('.tag-include .chip[data-chat="nadia@example.org"] .drop')!.click();
        await ed.updateComplete;
        expect(chips('include')).toEqual(['tacky@conference.another.im', 'mira@example.org']);
        expect(r.querySelector<HTMLInputElement>('.picker label.chat[data-chat="nadia@example.org"] input')!.checked).toBe(false);
        expect(ed.filter()).toEqual({ chats: ['tacky@conference.another.im', 'mira@example.org'] });
        r.querySelector<HTMLButtonElement>('.pick-done')!.click();
        await ed.updateComplete;
        // Left out: nothing while none is chosen; with its picker open, a line that says so.
        expect(caption('exclude')).toBeUndefined();
        r.querySelector<HTMLButtonElement>('.add-exclude')!.click();
        await ed.updateComplete;
        expect(chips('exclude')).toEqual([]);
        expect(r.querySelector('.tag-exclude .chips .none')!.textContent).toBe('None yet: tick the chats below.');
        expect(caption('exclude')).toBe('Chats left out');
        const out = r.querySelector<HTMLInputElement>('.picker label.chat[data-chat="pavel@another.im"] input')!;
        out.checked = true;
        out.dispatchEvent(new Event('change'));
        await ed.updateComplete;
        expect(chips('exclude')).toEqual(['pavel@another.im']);
        expect(caption('exclude')).toBe('Chats left out 1 chosen');
        r.querySelector<HTMLButtonElement>('.pick-done')!.click();
        await ed.updateComplete;
        expect(chips('exclude')).toEqual(['pavel@another.im']);
        expect(ed.filter()).toEqual({ chats: ['tacky@conference.another.im', 'mira@example.org'], exclude: ['pavel@another.im'] });
        r.querySelector<HTMLButtonElement>('.tag-exclude .chip[data-chat="pavel@another.im"] .drop')!.click();
        await ed.updateComplete;
        expect(caption('exclude')).toBeUndefined();
    });

    it('says what each list of chats is: Chosen chats, Also shown, Chats left out, and nothing over an empty one', async () => {
        const { store, overlays } = await opened();
        store.ui.open('tag-editor', { id: 't0c0ffee0' });
        const ed = await editor(overlays);
        const r = root(ed);
        const caption = (card: string) => r.querySelector(`.tag-${card} .caption > span`)?.textContent!.trim();
        expect(caption('include')).toBe('Chosen chats');
        expect(caption('exclude')).toBeUndefined();
        await show(ed, 'people');
        expect(caption('include')).toBe('Also shown');
        r.querySelector<HTMLButtonElement>('.add-exclude')!.click();
        await ed.updateComplete;
        const out = r.querySelector<HTMLInputElement>('.picker label.chat[data-chat="pavel@another.im"] input')!;
        out.checked = true;
        out.dispatchEvent(new Event('change'));
        await ed.updateComplete;
        r.querySelector<HTMLButtonElement>('.pick-done')!.click();
        await ed.updateComplete;
        expect(caption('exclude')).toBe('Chats left out');
        r.querySelector<HTMLButtonElement>('.tag-exclude .chip[data-chat="pavel@another.im"] .drop')!.click();
        await ed.updateComplete;
        expect(caption('exclude')).toBeUndefined();
        expect(ed.filter()).toEqual({ kind: 'chat', bot: false, chats: ['tacky@conference.another.im', 'nadia@example.org'] });
    });

    it('maps the kinds, drops chosen chats that every chat already covers, and keeps a chat in one list only', async () => {
        const { store, overlays } = await opened();
        store.ui.open('tag-editor', { id: 't0c0ffee0' });
        const ed = await editor(overlays);
        expect(ed.filter()).toEqual({ chats: ['tacky@conference.another.im', 'nadia@example.org'] });
        const r = root(ed);
        await show(ed, 'people');
        expect(ed.filter()).toEqual({ kind: 'chat', bot: false, chats: ['tacky@conference.another.im', 'nadia@example.org'] });
        await show(ed, 'all');
        expect(ed.filter()).toEqual({});
        r.querySelector<HTMLButtonElement>('.add-exclude')!.click();
        await ed.updateComplete;
        const out = r.querySelector<HTMLInputElement>('.picker label.chat[data-chat="nadia@example.org"] input')!;
        out.checked = true;
        out.dispatchEvent(new Event('change'));
        await ed.updateComplete;
        await show(ed, 'groups');
        expect(ed.filter()).toEqual({ kind: 'muc', channel: false, chats: ['tacky@conference.another.im'], exclude: ['nadia@example.org'] });
    });

    it('offers All, People, Groups, Channels, Bots and Chosen, in the order of Telegram’s chat types (#84)', async () => {
        const { store, overlays } = await opened();
        store.ui.open('tag-editor', {});
        const ed = await editor(overlays);
        const opts = [...root(ed).querySelectorAll<HTMLOptionElement>('select[data-group="tag-show"] option')];
        expect(opts.map((o) => o.value)).toEqual(['all', 'people', 'groups', 'channels', 'bots', 'chosen']);
        expect(opts.map((o) => o.textContent!.trim())).toEqual(['All', 'People', 'Groups', 'Channels', 'Bots', 'Chosen']);
    });

    it('saves each kind as the contract has it', async () => {
        const { store, overlays } = await opened();
        store.ui.open('tag-editor', {});
        const ed = await editor(overlays);
        const want: Record<string, object> = {
            people: { kind: 'chat', bot: false },
            bots: { kind: 'chat', bot: true },
            groups: { kind: 'muc', channel: false },
            channels: { kind: 'muc', channel: true },
            all: {},
        };
        for (const [value, filter] of Object.entries(want)) {
            await show(ed, value);
            expect(ed.filter()).toEqual(filter);
        }
    });

    it('reads each filter shape as its kind, and saves an old Private tag as People (#84)', async () => {
        const { store, overlays } = await opened();
        const shapes: Array<[object, string]> = [
            [{ kind: 'chat' }, 'people'],
            [{ kind: 'chat', bot: false }, 'people'],
            [{ kind: 'chat', bot: true }, 'bots'],
            [{ bot: true }, 'bots'],
            [{ kind: 'muc' }, 'groups'],
            [{ kind: 'muc', channel: false }, 'groups'],
            [{ kind: 'muc', channel: true }, 'channels'],
            [{ channel: true }, 'channels'],
            [{ chats: ['nadia@example.org'] }, 'chosen'],
            [{ unread: true }, 'all'],
        ];
        for (const [filter, kind] of shapes) {
            const tag = await tags(store).save({ name: `Shape ${kind}`, filter: filter as never });
            store.ui.open('tag-editor', { id: tag.id });
            const ed = await editor(overlays);
            // The choice the form draws (happy-dom keeps a reused select's
            // old selectedness when the attribute moves; a browser does not).
            expect(root(ed).querySelector<HTMLOptionElement>('select[data-group="tag-show"] option[selected]')?.value, JSON.stringify(filter)).toBe(kind);
            store.ui.close();
            await vi.waitFor(() => expect(root(overlays).querySelector('aim-tag-editor-sheet')).toBeNull());
        }
        // The "Private" of before: kind chat, bot absent, opens as People and saves with bot 0.
        const old = await tags(store).save({ name: 'Private', filter: { kind: 'chat', muted: false } });
        store.ui.open('tag-editor', { id: old.id });
        const ed = await editor(overlays);
        root(ed).querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await vi.waitFor(() => expect(tags(store).custom.find((x) => x.id === old.id)!.filter).toEqual({ kind: 'chat', bot: false, muted: false }));
    });

    it('leaves out offline contacts with a switch, saved as the host key online and read back', async () => {
        const { store, overlays } = await opened();
        store.ui.open('tag-editor', {});
        let ed = await editor(overlays);
        const name = root(ed).querySelector<HTMLInputElement>('#tag-name')!;
        name.value = 'Here';
        name.dispatchEvent(new Event('input'));
        root(ed).querySelector<HTMLButtonElement>('.skip-offline')!.click();
        await ed.updateComplete;
        expect(ed.filter()).toEqual({ online: true });
        root(ed).querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await vi.waitFor(() => expect(tags(store).custom.map((x) => x.name)).toContain('Here'));
        const made = tags(store).custom.find((x) => x.name === 'Here')!;
        expect(made.filter).toEqual({ online: true });
        store.ui.close();
        await vi.waitFor(() => expect(root(overlays).querySelector('aim-tag-editor-sheet')).toBeNull());
        store.ui.open('tag-editor', { id: made.id });
        ed = await editor(overlays);
        expect(ed.filter()).toEqual({ online: true });
        root(ed).querySelector<HTMLButtonElement>('.skip-offline')!.click();
        await ed.updateComplete;
        expect(ed.filter()).toEqual({});
    });

    it('opens the rarer filters for a tag that has them', async () => {
        const { store, overlays } = await opened();
        store.ui.open('tag-editor', { id: 't0badcafe' });
        const ed = await editor(overlays);
        const r = root(ed);
        expect(r.querySelector('#tag-more-rows')).not.toBeNull();
        expect(r.querySelector<HTMLInputElement>('.ticks.groups input[data-group="Duck pond"]')!.checked).toBe(true);
        expect(ed.filter()).toEqual({ groups: ['Duck pond'] });
    });
});

describe('Offline contacts on libtacky 1.2.0-rc2, whose tags set refuses a key it does not know', () => {
    it('the backend refuses online from a host, as tags.tcl does', async () => {
        const { backend } = await opened();
        await expect(backend.request('tags', 'set', { name: 'Raw', filter: { online: true } })).rejects.toThrow(/unknown filter key "online"/);
    });

    it('saves with the switch on: online stays out of tags set, is kept by the tag id here, and reads back as online true', async () => {
        const { backend, store, overlays } = await opened();
        const sent = vi.spyOn(backend, 'request');
        store.ui.open('tag-editor', {});
        const ed = await editor(overlays);
        const name = root(ed).querySelector<HTMLInputElement>('#tag-name')!;
        name.value = 'Around';
        name.dispatchEvent(new Event('input'));
        root(ed).querySelector<HTMLButtonElement>('.skip-offline')!.click();
        await ed.updateComplete;
        root(ed).querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await vi.waitFor(() => expect(tags(store).custom.map((x) => x.name)).toContain('Around'));
        const made = tags(store).custom.find((x) => x.name === 'Around')!;
        expect(made.filter).toEqual({ online: true });
        const set = sent.mock.calls.find(([m, method]) => m === 'tags' && method === 'set')!;
        expect(set[2]).toMatchObject({ name: 'Around', filter: {} });
        expect(JSON.parse(store.settings.get(TAG_ONLINE))).toEqual([made.id]);
        // A fresh read of the list (the next start, another device's change) keeps it.
        await tags(store).refresh();
        expect(tags(store).custom.find((x) => x.id === made.id)!.filter).toEqual({ online: true });
        // The switch off drops the id; removing the tag drops it too.
        await tags(store).save({ id: made.id, name: 'Around', filter: {} });
        expect(tags(store).custom.find((x) => x.id === made.id)!.filter).toEqual({});
        expect(store.settings.get(TAG_ONLINE)).toBe('');
        await tags(store).save({ id: made.id, name: 'Around', filter: { online: true } as never });
        await tags(store).remove(made.id);
        expect(store.settings.get(TAG_ONLINE)).toBe('');
    });

    it('leaves a stored tag without the setting as it was, and honours an online the backend itself returns', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const t = tags(store);
        // An older tag, stored before the switch: no TAG_ONLINE, so nothing is added to it.
        // A libtacky that knows the key (or another device's newer client) may send online itself.
        transport.event('tags', 'Changed', {
            tags: [
                { id: 'all', name: 'All chats', filter: {}, builtin: true },
                { id: 't0c0ffee0', name: 'Work', filter: { chats: ['nadia@example.org'], muted: false }, builtin: false },
                { id: 'tfeed', name: 'Here', filter: { online: '1' }, builtin: false },
            ],
            active: 'all',
        });
        expect(store.settings.get(TAG_ONLINE)).toBe('');
        expect(t.custom.map((x) => [x.id, x.filter])).toEqual([
            ['t0c0ffee0', { chats: ['nadia@example.org'], muted: false }],
            ['tfeed', { online: true }],
        ]);
        // A setting that is not a list of ids adds nothing either.
        store.settings.set(TAG_ONLINE, 'not json');
        expect(t.custom[0]!.filter).toEqual({ chats: ['nadia@example.org'], muted: false });
        store.settings.set(TAG_ONLINE, JSON.stringify(['t0c0ffee0']));
        expect(t.custom[0]!.filter).toEqual({ chats: ['nadia@example.org'], muted: false, online: true });
    });
});

describe('the tag in front', () => {
    it('a tab chosen while the store-open read is out is not undone by its older answer', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const t = tags(store);
        const listed = [
            { id: 'all', name: 'All chats', filter: {}, builtin: true },
            { id: 't0c0ffee0', name: 'Work', filter: {}, builtin: false },
            { id: 't0badcafe', name: 'Duck pond', filter: {}, builtin: false },
        ];
        transport.event('tags', 'Changed', { tags: listed, active: 'all' });
        const read = t.refresh();
        t.select('t0badcafe');
        transport.answer('tags', 'list', listed);
        transport.answer('tags', 'active', 'all');
        // "Use tags" and the bar's place (TAGS_BAR) are read together.
        transport.answerSettings(() => '1');
        await read;
        expect(t.active).toBe('t0badcafe');
    });
});
