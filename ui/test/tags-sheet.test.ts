// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { Tag } from '../src/protocol/generated/api.js';
import { Store } from '../src/state/store.js';
import { tags } from '../src/state/tags.js';
import { menuItems } from '../src/views/menus.js';
import { sheetRenderer } from '../src/views/sheets/registry.js';
import '../src/views/tags-sheet.js';
import { fakeBackend, flush } from './fake-transport.js';

const ANN = 'ann@another.im';
const WORK_ACC = 'ann@work.example';

const BUILTIN: Tag[] = [
    { id: 'all', name: 'All chats', filter: {}, builtin: true },
    { id: 'unread', name: 'Unread', filter: { unread: true }, builtin: true },
    { id: 'groupchats', name: 'Group chats', filter: { kind: 'muc' }, builtin: true },
];
const WORK: Tag = { id: 't0badcafe', name: 'Work', filter: { kind: 'chat', jid: '*@work.example' }, builtin: false };

/** A store begun on `accounts`, the tags list as `<Changed>` brings it. */
async function seeded(accounts: string[]) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const begun = store.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    for (const [, token] of transport.calls('setting', 'get')) transport.deliver(['result', token!, '']);
    await flush();
    transport.answer('audio', 'engine', 'native');
    await flush();
    transport.answer('account', 'list', accounts);
    await flush();
    for (const [, token] of transport.calls('chatlist', 'get')) transport.deliver(['result', token!, []]);
    transport.answer('roster', 'get', []);
    await flush();
    transport.answer('calls', 'list', []);
    await begun;
    tags(store);
    transport.event('tags', 'Changed', { tags: [...BUILTIN, WORK] as never, active: 'all' });
    transport.sent = [];
    return { transport, store };
}

async function mount<K extends 'aim-tags-sheet' | 'aim-tag-editor-sheet'>(tag: K, store: Store, tagId = '') {
    const el = document.createElement(tag);
    el.store = store;
    if (tagId) (el as HTMLElementTagNameMap['aim-tag-editor-sheet']).tagId = tagId;
    document.body.appendChild(el);
    await el.updateComplete;
    return { el, root: el.shadowRoot! };
}

afterEach(() => {
    document.body.replaceChildren();
});

describe('<aim-tags-sheet>', () => {
    it('lists the custom tags with their filters in a line, and no built-in', async () => {
        const { store } = await seeded([ANN]);
        const { root } = await mount('aim-tags-sheet', store);
        const rows = [...root.querySelectorAll('.row.tag')];
        expect(rows.map((r) => r.getAttribute('data-tag'))).toEqual(['t0badcafe']);
        expect(rows[0]!.querySelector('.title')!.textContent).toBe('Work');
        expect(rows[0]!.querySelector('.sub')!.textContent).toBe('Private chats · *@work.example');
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Tags');
    });

    it('opens the form for a new tag and for an existing one', async () => {
        const { store } = await seeded([ANN]);
        const { root } = await mount('aim-tags-sheet', store);
        root.querySelector<HTMLButtonElement>('.new-tag')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'tag-editor', props: {} });
        root.querySelector<HTMLButtonElement>('.row.tag .edit')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'tag-editor', props: { id: 't0badcafe' } });
    });

    it('removes a tag once the removal is confirmed', async () => {
        const { transport, store } = await seeded([ANN]);
        const asked: string[] = [];
        let answer = false;
        store.ui.confirm = async (o) => (asked.push(o.title), answer);
        const { el, root } = await mount('aim-tags-sheet', store);
        root.querySelector<HTMLButtonElement>('.row.tag .remove')!.click();
        await flush();
        expect(asked).toEqual(['Remove tag']);
        expect(transport.calls('tags', 'remove')).toEqual([]);
        answer = true;
        root.querySelector<HTMLButtonElement>('.row.tag .remove')!.click();
        await flush();
        expect(transport.calls('tags', 'remove').at(-1)![0]).toEqual({ id: 't0badcafe' });
        transport.answer('tags', 'remove', '');
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.row.tag')).toBeNull();
        expect(root.querySelector('.row.note')!.textContent).toBe('No tags of your own yet.');
    });

    it('is on the app menu as Tags…', async () => {
        const { store } = await seeded([ANN]);
        const item = menuItems('app', {}, store).find((i) => i.label === 'Tags…')!;
        expect(item.icon).toBe('tag');
        item.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'tags' });
        expect(sheetRenderer('tags')).toBeDefined();
        expect(sheetRenderer('tag-editor')).toBeDefined();
    });
});

describe('<aim-tag-editor-sheet>', () => {
    const pick = async (root: ShadowRoot, el: HTMLElement & { updateComplete: Promise<boolean> }, group: string, value: string) => {
        root.querySelector<HTMLButtonElement>(`[data-group="${group}"] [data-value="${value}"]`)!.click();
        await el.updateComplete;
    };
    const type = async (root: ShadowRoot, el: HTMLElement & { updateComplete: Promise<boolean> }, id: string, value: string) => {
        const input = root.querySelector<HTMLInputElement>(id)!;
        input.value = value;
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
    };

    it('sends tags set with the filter the controls describe, and closes', async () => {
        const { transport, store } = await seeded([ANN, WORK_ACC]);
        const { el, root } = await mount('aim-tag-editor-sheet', store);
        let closed = 0;
        el.addEventListener('close', () => closed++);
        const save = root.querySelector<HTMLButtonElement>('.save')!;
        expect(save.disabled).toBe(true);
        await type(root, el, '#tag-name', '  Rooms at work ');
        await pick(root, el, 'tag-kind', 'muc');
        await pick(root, el, 'tag-unread', 'yes');
        await pick(root, el, 'tag-muted', 'no');
        await type(root, el, '#tag-jid', ' *@conference.work.example ');
        await type(root, el, '#tag-groups', 'Team, , Ops,Team');
        const box = root.querySelector<HTMLInputElement>(`input[data-acc="${WORK_ACC}"]`)!;
        box.checked = true;
        box.dispatchEvent(new Event('change'));
        await el.updateComplete;
        expect(save.disabled).toBe(false);
        root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        expect(transport.calls('tags', 'set').at(-1)![0]).toEqual({
            name: 'Rooms at work',
            filter: {
                kind: 'muc',
                unread: true,
                muted: false,
                jid: '*@conference.work.example',
                groups: ['Team', 'Ops'],
                accounts: [WORK_ACC],
            },
        });
        transport.answer('tags', 'set', { id: 'tfeedface', name: 'Rooms at work', filter: {}, builtin: false } as never);
        await flush();
        expect(closed).toBe(1);
        expect(tags(store).list.at(-1)!.id).toBe('tfeedface');
    });

    it('opens on a tag with its filters, sends its id, and shows a refusal', async () => {
        const { transport, store } = await seeded([ANN]);
        const { el, root } = await mount('aim-tag-editor-sheet', store, 't0badcafe');
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Edit tag');
        expect(root.querySelector<HTMLInputElement>('#tag-name')!.value).toBe('Work');
        expect(root.querySelector<HTMLInputElement>('#tag-jid')!.value).toBe('*@work.example');
        expect(root.querySelector('[data-group="tag-kind"] [aria-checked="true"]')!.getAttribute('data-value')).toBe('chat');
        // One account: nothing to choose between.
        expect(root.querySelector('.tag-accounts')).toBeNull();
        await pick(root, el, 'tag-kind', '');
        root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        expect(transport.calls('tags', 'set').at(-1)![0]).toEqual({ id: 't0badcafe', name: 'Work', filter: { jid: '*@work.example' } });
        transport.fail('tags', 'set', 'tags set: kind must be chat or muc, got "x"');
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.row.note.error')!.textContent).toBe('tags set: kind must be chat or muc, got "x"');
    });
});
