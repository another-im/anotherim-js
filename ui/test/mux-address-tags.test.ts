// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MUX_ROOM } from '../src/protocol/mock/mux.js';
import { addressRefusal, isSlug, slugOf } from '../src/protocol/mux.js';
import { mux } from '../src/state/mux.js';
import { tags } from '../src/state/tags.js';
import { roomKey, workspaces } from '../src/state/workspaces.js';
import { Store } from '../src/state/store.js';
import '../src/views/features.js';
import '../src/views/chat-list.js';
import type { AimChatList } from '../src/views/chat-list.js';
import type { AimMuxChannelNew, AimMuxRoom } from '../src/views/mux.js';
import type { AimRoomSheet } from '../src/views/room-sheet.js';
import '../src/views/room-sheet.js';
import { waitUntil } from './timing.js';

/*
 * A MUX room's address (the user, 2026-11-22: "why is it impossible to use
 * a 'beautiful' name for the mux room such as lovesyou@mux.another.im"),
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

/** New room on the server's MUX service, its Advanced open for the address. */
async function createDialog(store: Store, closed: { n: number } = { n: 0 }) {
    const el = await mount<AimRoomSheet>('aim-room-sheet', { store, acc: ACC, mode: 'create' });
    el.addEventListener('close', () => closed.n++);
    const root = el.shadowRoot!;
    root.querySelector<HTMLButtonElement>('.advanced')!.click();
    await waitUntil(() => root.querySelector('.chip-service')?.getAttribute('aria-pressed') === 'true' && root.querySelector('.chip-service')!.textContent!.trim() === 'mux.another.im');
    return { el, root, closed };
}

async function submitCreate(el: AimRoomSheet, root: ShadowRoot) {
    await el.updateComplete;
    root.querySelector<HTMLFormElement>('#create-room')!.dispatchEvent(new Event('submit', { cancelable: true }));
}

const opened = (store: Store) => store.ui.state.sheets.find((s) => s.kind === 'mux-room')?.props.jid as string | undefined;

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
        // The mock, libtacky's own words, the mux service's text.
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
        type(root.querySelector<HTMLInputElement>('#create-room-name')!, 'Loves you');
        await el.updateComplete;
        expect(root.querySelector<HTMLInputElement>('input.slug')!.value).toBe('loves-you');
        expect([...root.querySelectorAll('.address-row .affix')].map((x) => x.textContent)).toEqual(['@mux.another.im']);
        type(root.querySelector<HTMLInputElement>('input.slug')!, 'lovesyou');
        // Edited: the name no longer moves it.
        type(root.querySelector<HTMLInputElement>('#create-room-name')!, 'Loves you too');
        await el.updateComplete;
        expect(root.querySelector<HTMLInputElement>('input.slug')!.value).toBe('lovesyou');
        await submitCreate(el, root);
        await waitUntil(() => !!opened(store));
        expect(opened(store)).toBe('lovesyou@mux.another.im');
    });

    it('makes a Latin address from a Russian name', async () => {
        const { store } = await world();
        const { el, root } = await createDialog(store);
        type(root.querySelector<HTMLInputElement>('#create-room-name')!, 'Любит тебя');
        await el.updateComplete;
        expect(root.querySelector<HTMLInputElement>('input.slug')!.value).toBe('lyubit-tebya');
        await submitCreate(el, root);
        await waitUntil(() => !!opened(store));
        expect(opened(store)).toBe('lyubit-tebya@mux.another.im');
    });

    it('leaves the address to the service when emptied, and says so for a private group', async () => {
        const { store } = await world();
        const { el, root } = await createDialog(store);
        type(root.querySelector<HTMLInputElement>('#create-room-name')!, 'Secret');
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
        expect(opened(store)).toMatch(/^r[0-9a-z]+x[0-9a-z]+@mux\.another\.im$/);
    });

    it('says a taken address under its field and keeps the dialog', async () => {
        const { store } = await world();
        await mux(store).create(ACC, { service: 'mux.another.im', name: 'First', slug: 'pond-club', public: false, join_model: 'invite', template: 'private-group' });
        const { el, root, closed } = await createDialog(store);
        type(root.querySelector<HTMLInputElement>('#create-room-name')!, 'Pond club');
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
        type(root.querySelector<HTMLInputElement>('#create-room-name')!, 'X');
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
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.some((c) => c.mux_room));
        let closed = 0;
        const el = await mount<AimMuxChannelNew>('aim-mux-channel-new', { store, acc: ACC, jid: MUX_ROOM, close: () => closed++ });
        const root = el.shadowRoot!;
        type(root.querySelector<HTMLInputElement>('input.name')!, 'Новости');
        await el.updateComplete;
        expect(root.querySelector<HTMLInputElement>('input.slug')!.value).toBe('novosti');
        expect([...root.querySelectorAll('.address-row .affix')].map((x) => x.textContent)).toEqual(['another.', '@mux.another.im']);
        root.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await waitUntil(() => closed === 1);
        await waitUntil(() => !!mux(store).channel(ACC, MUX_ROOM, 'another.novosti@mux.another.im'));
        const again = await mount<AimMuxChannelNew>('aim-mux-channel-new', { store, acc: ACC, jid: MUX_ROOM, close: () => closed++ });
        const r2 = again.shadowRoot!;
        type(r2.querySelector<HTMLInputElement>('input.name')!, 'dev');
        await again.updateComplete;
        r2.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await waitUntil(() => !!r2.querySelector('.address .field-error'));
        expect(r2.querySelector('.address .field-error')!.textContent).toBe('This address is taken');
        expect(closed).toBe(1);
    });
});

describe("a room's own workspace (replacing its tag)", () => {
    const roomWs = (store: Store, room: string) => workspaces(store).list.find((w) => w.auto === roomKey(ACC, room));
    /** "Workspace for each group" on (Settings, Behaviour; off by default since 2026-11-27). */
    const roomWorld = async () => {
        const w = await world();
        await workspaces(w.store).setAuto({ rooms: true });
        return w;
    };

    it('is not made while "Workspace for each group" is off (the default): the room stays in Chats', async () => {
        const { store } = await world();
        await waitUntil(() => tags(store).kindsLoaded);
        expect(tags(store).kinds).toEqual({ rooms: false, accounts: false });
        await mux(store).join(ACC, MUX_ROOM);
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        expect(roomWs(store, MUX_ROOM)).toBeUndefined();
        expect(workspaces(store).list.map((w) => w.name)).toEqual(['Chats']);
    });

    it('comes when the switch is turned on; turned off, an untouched one goes and a renamed one stays', async () => {
        const { store } = await world();
        await mux(store).join(ACC, MUX_ROOM);
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        await workspaces(store).setAuto({ rooms: true });
        await waitUntil(() => !!roomWs(store, MUX_ROOM));
        await workspaces(store).setAuto({ rooms: false });
        await waitUntil(() => !roomWs(store, MUX_ROOM));
        // Not deleted for good: on again, it comes back.
        await workspaces(store).setAuto({ rooms: true });
        await waitUntil(() => !!roomWs(store, MUX_ROOM));
        const w = roomWs(store, MUX_ROOM)!;
        await tags(store).save({ id: w.id, name: 'Our club', filter: w.filter });
        await workspaces(store).setAuto({ rooms: false });
        await new Promise((r) => setTimeout(r, 50));
        expect(roomWs(store, MUX_ROOM)?.name).toBe('Our club');
    });

    it('comes with a room we join, named as the room, with every channel of it, and follows new channels', async () => {
        const { store } = await roomWorld();
        const r = await mux(store).join(ACC, MUX_ROOM);
        expect(r.ok).toBe(true);
        await waitUntil(() => !!roomWs(store, MUX_ROOM));
        const w = roomWs(store, MUX_ROOM)!;
        expect(w.name).toBe('Another IM');
        expect(w.room).toEqual({ acc: ACC, jid: MUX_ROOM });
        expect(w.filter).toMatchObject({
            accounts: [ACC],
            chats: [MUX_ROOM, 'another.dev@mux.another.im', 'another.releases@mux.another.im', 'another.voice@mux.another.im', 'another.stage@mux.another.im'],
        });
        // Only one, whatever reads the channels again.
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        expect(workspaces(store).list.filter((x) => x.name === 'Another IM')).toHaveLength(1);
    });

    it('comes with a room we make, and is gone when we leave, to come back on a later join', async () => {
        const { store } = await roomWorld();
        const room = await mux(store).create(ACC, { service: 'mux.another.im', name: 'Bike club', slug: 'bikes', public: false, join_model: 'invite', template: 'team' });
        await waitUntil(() => !!roomWs(store, room));
        expect(roomWs(store, room)!.filter.chats).toEqual(['bikes@mux.another.im', 'bikes.random@mux.another.im', 'bikes.voice@mux.another.im']);
        await mux(store).createChannel(ACC, room, { name: 'Rides', slug: 'rides' });
        await waitUntil(() => !!roomWs(store, room)?.filter.chats?.includes('bikes.rides@mux.another.im'));

        await mux(store).join(ACC, MUX_ROOM);
        await waitUntil(() => !!roomWs(store, MUX_ROOM));
        expect(await mux(store).leave(ACC, MUX_ROOM)).toBe('');
        await waitUntil(() => !roomWs(store, MUX_ROOM));
        await mux(store).join(ACC, MUX_ROOM);
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        await waitUntil(() => !!roomWs(store, MUX_ROOM));
    });

    it('a re-join right after a leave waits for the old workspace to go, and keeps the new one', async () => {
        const { store } = await roomWorld();
        await mux(store).join(ACC, MUX_ROOM);
        await waitUntil(() => !!roomWs(store, MUX_ROOM));
        const ws = workspaces(store);
        const channels = mux(store).order(ACC, MUX_ROOM) ?? [];
        // The leave's removal still on the wire when the re-join reads the channels (lane MG's flake).
        const left = ws.roomLeft(ACC, MUX_ROOM);
        const synced = ws.roomSync(ACC, MUX_ROOM, channels, 'Another IM');
        await Promise.all([left, synced]);
        await waitUntil(() => !!roomWs(store, MUX_ROOM));
        expect(ws.list.filter((x) => x.auto === roomKey(ACC, MUX_ROOM))).toHaveLength(1);
    });

    it('leaving a room in front of its own workspace: the workspaces of that room alone go, Chats comes to the front, said once; one with another chat stays', async () => {
        const { store } = await world();
        await mux(store).join(ACC, MUX_ROOM);
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        const chats = [MUX_ROOM, 'another.dev@mux.another.im'];
        const other = store.state.chats.find((c) => !c.groupchat && (c.last_activity > 0 || c.last_message))!;
        const solo = await tags(store).save({ name: 'Club', filter: { chats } });
        const mixed = await tags(store).save({ name: 'Club and friend', filter: { chats: [...chats, other.jid] } });
        workspaces(store).select(solo.id);
        expect(workspaces(store).current?.name).toBe('Club');
        expect(await mux(store).leave(ACC, MUX_ROOM)).toBe('');
        await waitUntil(() => !workspaces(store).list.some((w) => w.id === solo.id));
        expect(workspaces(store).current?.isDefault).toBe(true);
        expect(workspaces(store).list.some((w) => w.id === mixed.id)).toBe(true);
        expect(store.ui.state.toast).toBe('Removed empty workspace Club');
    });

    it('a sweep with nothing empty removes nothing and says nothing', async () => {
        const { store } = await world();
        await mux(store).join(ACC, MUX_ROOM);
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        const w = await tags(store).save({ name: 'Club', filter: { chats: [MUX_ROOM] } });
        expect(await tags(store).sweep()).toEqual([]);
        expect(workspaces(store).list.some((x) => x.id === w.id)).toBe(true);
        expect(store.ui.state.toast ?? '').toBe('');
    });

    it('is not made again once the user removed it', async () => {
        const { store } = await roomWorld();
        await mux(store).join(ACC, MUX_ROOM);
        await waitUntil(() => !!roomWs(store, MUX_ROOM));
        await workspaces(store).remove(roomWs(store, MUX_ROOM)!.id);
        await waitUntil(() => !roomWs(store, MUX_ROOM));
        await mux(store).join(ACC, MUX_ROOM);
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        expect(workspaces(store).list.some((x) => x.name === 'Another IM')).toBe(false);
    });
});

describe('a channel of a room, from its page', () => {
    const dev = 'another.dev@mux.another.im';

    it('leaves a channel not joined out of the list (no dimmed row); shown in the list, it is joined and gets its own row', async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', { unjoined: [dev] });
        await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 2);
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        const el = await mount<AimChatList>('aim-chat-list', { store, acc: ACC, chats: store.state.chats });
        const root = el.shadowRoot!;
        await waitUntil(() => {
            el.chats = store.state.chats;
            return !!root.querySelector(`li[data-jid="${MUX_ROOM}"]`);
        });
        expect(root.querySelector(`li[data-jid="${dev}"]`)).toBeNull();
        expect(await mux(store).setListed(ACC, MUX_ROOM, dev, true)).toBe('');
        await waitUntil(() => {
            el.chats = store.state.chats;
            return root.querySelector(`li[data-jid="${dev}"] .name`)?.textContent === 'dev · Another IM';
        });
        expect(store.ui.state.sheets).toHaveLength(0);
    });

    it("closes the room's page at once when a channel is picked, before its chat is opened", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.some((c) => c.mux_room));
        let openAtClose: string | null = null;
        const el = await mount<AimMuxRoom>('aim-mux-room', { store, acc: ACC, jid: MUX_ROOM, close: () => (openAtClose = store.state.openChat) });
        const root = el.shadowRoot!;
        await waitUntil(() => !!root.querySelector(`li[data-jid="${dev}"] button.pick`));
        root.querySelector<HTMLButtonElement>(`li[data-jid="${dev}"] button.pick`)!.click();
        expect(openAtClose).toBe('');
        await waitUntil(() => store.state.openChat.replace(/\?join$/, '') === dev);
    });
});
