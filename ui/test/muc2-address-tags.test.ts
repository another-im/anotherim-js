// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MUC2_ROOM } from '../src/protocol/mock/muc2.js';
import { addressRefusal, isGhost, isSlug, slugOf } from '../src/protocol/muc2.js';
import { muc2 } from '../src/state/muc2.js';
import { USE_TAGS } from '../src/state/preferences.js';
import { roomTags } from '../src/state/room-tags.js';
import { tags } from '../src/state/tags.js';
import { Store } from '../src/state/store.js';
import '../src/views/features.js';
import '../src/views/chat-list.js';
import type { AimChatList } from '../src/views/chat-list.js';
import type { AimMuc2ChannelNew, AimMuc2Create, AimMuc2Room } from '../src/views/muc2.js';
import { waitUntil } from './timing.js';

/*
 * A MUC2 room's address (the user, 2026-11-22: "why is it impossible to use
 * a 'beautiful' name for the muc2 room such as lovesyou@muc2.another.im"),
 * the room's own tag (the same day: "after joining a room it should
 * automatically become a separate tag"), and every channel of a room in the
 * list, one press joining one not joined ("it's almost impossible to join
 * any channel because another dialog opens").
 */

const ACC = 'ann@another.im';

afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
});

async function world() {
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 4000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await waitUntil(() => tags(store).loaded);
    return { transport, backend, store };
}

async function mount<T extends HTMLElement & { updateComplete: Promise<boolean> }>(tag: string, props: Record<string, unknown>): Promise<T> {
    const el = document.createElement(tag) as T;
    Object.assign(el, props);
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

function type(input: HTMLInputElement, value: string) {
    input.value = value;
    input.dispatchEvent(new Event('input'));
}

async function createDialog(store: Store, closed: { n: number } = { n: 0 }) {
    const el = await mount<AimMuc2Create>('aim-muc2-create', { store, acc: ACC, close: () => closed.n++ });
    const root = el.shadowRoot!;
    await waitUntil(() => !!root.querySelector('input.slug'));
    return { el, root, closed };
}

async function submitCreate(el: AimMuc2Create, root: ShadowRoot) {
    await el.updateComplete;
    root.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
}

const opened = (store: Store) => store.ui.state.sheets.find((s) => s.kind === 'muc2-room')?.props.jid as string | undefined;

describe("a room's address from its name", () => {
    it('lower case, punctuation one dash, Cyrillic in Latin, trimmed to the service\'s length', () => {
        expect(slugOf('Loves you!')).toBe('loves-you');
        expect(slugOf('Любит тебя')).toBe('lyubit-tebya');
        expect(slugOf('Ёжик и Йод')).toBe('ezhik-i-yod');
        expect(slugOf('Café Ünïcode')).toBe('cafe-unicode');
        expect(slugOf('a.b c')).toBe('a-b-c');
        expect(slugOf('Щука щука щука', 8)).toBe('shchuka');
        expect(slugOf('日本')).toBe('');
        expect(isSlug('loves_you-2')).toBe(true);
        expect(isSlug('a.b')).toBe(false);
        expect(isSlug('Abc')).toBe(false);
        expect(isSlug('x'.repeat(33))).toBe(false);
        expect(isSlug('x'.repeat(40), 40)).toBe(true);
    });

    it("reads a refusal's words as the address taken or not an address, whoever said them", () => {
        // The mock, libtacky's own words, the muc2 service's text.
        expect(addressRefusal('conflict: that address is taken')).toBe('taken');
        expect(addressRefusal('That address is taken or was used before')).toBe('taken');
        expect(addressRefusal('The address lovesyou is taken or was used before')).toBe('taken');
        expect(addressRefusal('jid-malformed: not a slug')).toBe('malformed');
        expect(addressRefusal("A room's address is letters a-z, digits, _ and -")).toBe('malformed');
        expect(addressRefusal('An address is 1 to 32 of a-z, 0-9, _ and -')).toBe('malformed');
        expect(addressRefusal('We have as many rooms as this service allows')).toBe('');
    });
});

describe('a new room with an address of its own', () => {
    it('sends the address made from the name, so the room is lovesyou@ rather than a random string', async () => {
        const { store } = await world();
        const { el, root } = await createDialog(store);
        type(root.querySelector<HTMLInputElement>('input.name')!, 'Loves you');
        await el.updateComplete;
        expect(root.querySelector<HTMLInputElement>('input.slug')!.value).toBe('loves-you');
        expect([...root.querySelectorAll('.address-row .affix')].map((x) => x.textContent)).toEqual(['@muc2.another.im']);
        type(root.querySelector<HTMLInputElement>('input.slug')!, 'lovesyou');
        // Edited: the name no longer moves it.
        type(root.querySelector<HTMLInputElement>('input.name')!, 'Loves you too');
        await el.updateComplete;
        expect(root.querySelector<HTMLInputElement>('input.slug')!.value).toBe('lovesyou');
        await submitCreate(el, root);
        await waitUntil(() => !!opened(store));
        expect(opened(store)).toBe('lovesyou@muc2.another.im');
    });

    it('makes a Latin address from a Russian name', async () => {
        const { store } = await world();
        const { el, root } = await createDialog(store);
        type(root.querySelector<HTMLInputElement>('input.name')!, 'Любит тебя');
        await el.updateComplete;
        expect(root.querySelector<HTMLInputElement>('input.slug')!.value).toBe('lyubit-tebya');
        await submitCreate(el, root);
        await waitUntil(() => !!opened(store));
        expect(opened(store)).toBe('lyubit-tebya@muc2.another.im');
    });

    it('leaves the address to the service when emptied, and says so for a private group', async () => {
        const { store } = await world();
        const { el, root } = await createDialog(store);
        type(root.querySelector<HTMLInputElement>('input.name')!, 'Secret');
        type(root.querySelector<HTMLInputElement>('input.slug')!, '');
        await el.updateComplete;
        expect(root.querySelector('.address .hint')!.textContent).toBe('Leave empty for a random address');
        const tpl = root.querySelector<HTMLSelectElement>('select.template')!;
        tpl.value = 'community';
        tpl.dispatchEvent(new Event('change'));
        await el.updateComplete;
        expect(root.querySelector('.address .hint')).toBeNull();
        await submitCreate(el, root);
        await waitUntil(() => !!opened(store));
        expect(opened(store)).toMatch(/^r[0-9a-z]+x[0-9a-z]+@muc2\.another\.im$/);
    });

    it('says a taken address under its field and keeps the dialog', async () => {
        const { store } = await world();
        await muc2(store).create(ACC, { service: 'muc2.another.im', name: 'First', slug: 'pond-club', public: false, join_model: 'invite', template: 'private-group' });
        const { el, root, closed } = await createDialog(store);
        type(root.querySelector<HTMLInputElement>('input.name')!, 'Pond club');
        await submitCreate(el, root);
        await waitUntil(() => !!root.querySelector('.address .field-error'));
        expect(root.querySelector('.address .field-error')!.textContent).toBe('This address is taken');
        expect(root.querySelector('input.slug')!.getAttribute('aria-invalid')).toBe('true');
        expect(root.querySelector('p.error')).toBeNull();
        expect(closed.n).toBe(0);
        expect(root.querySelector<HTMLButtonElement>('.create')!.disabled).toBe(true);
        // Another address and it goes through.
        type(root.querySelector<HTMLInputElement>('input.slug')!, 'pond-club-2');
        await el.updateComplete;
        expect(root.querySelector('.address .field-error')).toBeNull();
        await submitCreate(el, root);
        await waitUntil(() => closed.n === 1);
    });

    it('refuses a dot or a capital before asking', async () => {
        const { store, transport } = await world();
        const { el, root } = await createDialog(store);
        type(root.querySelector<HTMLInputElement>('input.name')!, 'X');
        type(root.querySelector<HTMLInputElement>('input.slug')!, 'my.room');
        await el.updateComplete;
        expect(root.querySelector('.address .field-error')!.textContent).toBe('Letters, digits, - and _ only');
        expect(root.querySelector<HTMLButtonElement>('.create')!.disabled).toBe(true);
        void transport;
    });
});

describe('a new channel with an address of its own', () => {
    it('shows <room>.<slug>@service, sends the slug, and says a taken one under the field', async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'muc2_room', {});
        await waitUntil(() => store.state.chats.some((c) => c.muc2_room));
        let closed = 0;
        const el = await mount<AimMuc2ChannelNew>('aim-muc2-channel-new', { store, acc: ACC, jid: MUC2_ROOM, close: () => closed++ });
        const root = el.shadowRoot!;
        type(root.querySelector<HTMLInputElement>('input.name')!, 'Новости');
        await el.updateComplete;
        expect(root.querySelector<HTMLInputElement>('input.slug')!.value).toBe('novosti');
        expect([...root.querySelectorAll('.address-row .affix')].map((x) => x.textContent)).toEqual(['another.', '@muc2.another.im']);
        root.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await waitUntil(() => closed === 1);
        await waitUntil(() => !!muc2(store).channel(ACC, MUC2_ROOM, 'another.novosti@muc2.another.im'));
        const again = await mount<AimMuc2ChannelNew>('aim-muc2-channel-new', { store, acc: ACC, jid: MUC2_ROOM, close: () => closed++ });
        const r2 = again.shadowRoot!;
        type(r2.querySelector<HTMLInputElement>('input.name')!, 'dev');
        await again.updateComplete;
        r2.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await waitUntil(() => !!r2.querySelector('.address .field-error'));
        expect(r2.querySelector('.address .field-error')!.textContent).toBe('This address is taken');
        expect(closed).toBe(1);
    });
});

describe("a room's own tag", () => {
    const roomTag = (store: Store, room: string) => {
        const id = roomTags(store).tagOf(ACC, room);
        return tags(store).custom.find((x) => x.id === id);
    };

    it('comes with a room we join, named as the room, with every channel of it, and follows new channels', async () => {
        const { store } = await world();
        const r = await muc2(store).join(ACC, MUC2_ROOM);
        expect(r.ok).toBe(true);
        await waitUntil(() => !!roomTag(store, MUC2_ROOM));
        const tag = roomTag(store, MUC2_ROOM)!;
        expect(tag.name).toBe('Another IM');
        expect(tag.filter).toMatchObject({
            accounts: [ACC],
            chats: [MUC2_ROOM, 'another.dev@muc2.another.im', 'another.releases@muc2.another.im', 'another.voice@muc2.another.im'],
        });
        expect(tags(store).tabs.some((x) => x.id === tag.id)).toBe(true);
        // Only one, whatever reads the channels again.
        await muc2(store).refreshChannels(ACC, MUC2_ROOM);
        expect(tags(store).custom.filter((x) => x.name === 'Another IM')).toHaveLength(1);
    });

    it('comes with a room we make, and is gone when we leave', async () => {
        const { store } = await world();
        const room = await muc2(store).create(ACC, { service: 'muc2.another.im', name: 'Bike club', slug: 'bikes', public: false, join_model: 'invite', template: 'team' });
        await waitUntil(() => !!roomTag(store, room));
        expect(roomTag(store, room)!.filter.chats).toEqual(['bikes@muc2.another.im', 'bikes.random@muc2.another.im', 'bikes.voice@muc2.another.im']);
        await muc2(store).createChannel(ACC, room, { name: 'Rides', slug: 'rides' });
        await waitUntil(() => !!roomTag(store, room)?.filter.chats?.includes('bikes.rides@muc2.another.im'));

        await muc2(store).join(ACC, MUC2_ROOM);
        await waitUntil(() => !!roomTag(store, MUC2_ROOM));
        const id = roomTags(store).tagOf(ACC, MUC2_ROOM);
        expect(await muc2(store).leave(ACC, MUC2_ROOM)).toBe('');
        await waitUntil(() => !tags(store).custom.some((x) => x.id === id));
        expect(roomTags(store).tagOf(ACC, MUC2_ROOM)).toBe('');
    });

    it('is not made again once the user removed it', async () => {
        const { store } = await world();
        await muc2(store).join(ACC, MUC2_ROOM);
        await waitUntil(() => !!roomTag(store, MUC2_ROOM));
        await tags(store).remove(roomTags(store).tagOf(ACC, MUC2_ROOM));
        await waitUntil(() => roomTags(store).tagOf(ACC, MUC2_ROOM) === '-');
        await muc2(store).join(ACC, MUC2_ROOM);
        await muc2(store).refreshChannels(ACC, MUC2_ROOM);
        await muc2(store).refreshChannels(ACC, MUC2_ROOM);
        expect(tags(store).custom.some((x) => x.name === 'Another IM')).toBe(false);
    });

    it('is not made while "Use tags" is off', async () => {
        const { store } = await world();
        store.settings.set(USE_TAGS, '0');
        await muc2(store).join(ACC, MUC2_ROOM);
        await muc2(store).refreshChannels(ACC, MUC2_ROOM);
        await muc2(store).refreshChannels(ACC, MUC2_ROOM);
        expect(tags(store).custom.some((x) => x.name === 'Another IM')).toBe(false);
        expect(roomTags(store).tagOf(ACC, MUC2_ROOM)).toBe('');
    });
});

describe('every channel of a room in the list, one press away', () => {
    const dev = 'another.dev@muc2.another.im';

    it('draws a channel not joined dimmed under its room; a press joins and opens it, no sheet between', async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'muc2_room', { unjoined: [dev] });
        await waitUntil(() => store.state.chats.filter((c) => c.muc2_room).length === 2);
        await muc2(store).refreshChannels(ACC, MUC2_ROOM);
        const el = await mount<AimChatList>('aim-chat-list', { store, acc: ACC, chats: store.state.chats });
        const root = el.shadowRoot!;
        await waitUntil(() => {
            el.chats = store.state.chats;
            return !!root.querySelector(`li.muc2-ghost[data-jid="${dev}"]`);
        });
        // In the room's order: general, dev (not joined), releases, then Voice for later.
        const names = [...root.querySelectorAll('li.muc2-channel .name')].map((n) => n.textContent);
        expect(names).toEqual(['general', 'dev', 'releases', 'Voice']);
        expect(root.querySelector(`li.muc2-ghost[data-jid="${dev}"] .preview`)!.textContent).toBe('Not joined');
        const voice = root.querySelector<HTMLButtonElement>('li.muc2-ghost.later button.row')!;
        expect(voice.getAttribute('aria-disabled')).toBe('true');
        voice.click();
        root.querySelector<HTMLButtonElement>(`li.muc2-ghost[data-jid="${dev}"] button.row`)!.click();
        // Opened as the list spells its row, once the join made one.
        await waitUntil(() => store.state.openChat === store.state.chats.find((c) => c.muc2_room && c.jid.replace(/\?join$/, '') === dev)?.jid);
        expect(store.ui.state.sheets).toHaveLength(0);
        await waitUntil(() => {
            el.chats = store.state.chats;
            return !root.querySelector(`li.muc2-ghost[data-jid="${dev}"]`) && store.state.chats.some((c) => c.jid === dev);
        });
    });

    it("closes the room's page at once when a channel is picked, before its chat is opened", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'muc2_room', {});
        await waitUntil(() => store.state.chats.some((c) => c.muc2_room));
        let openAtClose: string | null = null;
        const el = await mount<AimMuc2Room>('aim-muc2-room', { store, acc: ACC, jid: MUC2_ROOM, close: () => (openAtClose = store.state.openChat) });
        const root = el.shadowRoot!;
        await waitUntil(() => !!root.querySelector(`li[data-jid="${dev}"] button.pick`));
        root.querySelector<HTMLButtonElement>(`li[data-jid="${dev}"] button.pick`)!.click();
        expect(openAtClose).toBe('');
        await waitUntil(() => store.state.openChat.replace(/\?join$/, '') === dev);
    });

    it('leaves channels not joined out of a tag that narrows by something else', async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'muc2_room', { unjoined: [dev] });
        await waitUntil(() => store.state.chats.filter((c) => c.muc2_room).length === 2);
        await muc2(store).refreshChannels(ACC, MUC2_ROOM);
        const rows = store.state.chats.filter((c) => c.muc2_room);
        expect(muc2(store).group(rows, () => ACC, true).some(isGhost)).toBe(true);
        expect(muc2(store).group(rows, () => ACC).some(isGhost)).toBe(false);
    });
});
