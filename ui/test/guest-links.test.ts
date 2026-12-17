// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { JsonValue } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MUX_ROOM, MUX_SERVICE } from '../src/protocol/mock/mux.js';
import { MUX_REMOTE_ROOM } from '../src/protocol/mock/guests.js';
import { Store } from '../src/state/store.js';
import { mux } from '../src/state/mux.js';
import { WEB_APPS, guestLinkOfPath, guestWebLink, webAppBase, webAppOf } from '../src/state/guest-link.js';
import '../src/views/features.js';
import { LONGEST, expiryChoices, lifetimeOf, type AimMuxInvite, type AimMuxSettings } from '../src/views/mux.js';
import { menuItems } from '../src/views/menus.js';
import { waitUntil } from './timing.js';

/*
 * Guest invite links (lane GL2, the user's ruling of 2026-11-23): the same
 * MUX token as the room's xmpp: link and as a browser link to the guest
 * page, offered only "when we can" -- the room takes guests, its service
 * says its server has anonymous logins, the app knows a web app for that
 * server without asking anyone -- and Invite a guest in the New chat menu,
 * which makes a meeting and its personal link. Against the mock's MUX
 * service (mock/mux.ts).
 */

const ACC = 'ann@another.im';

afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
});

async function world(policy: Record<string, JsonValue> | null = null) {
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 4000 });
    await backend.start();
    if (policy) {
        // The service's policy form as another operator would set it.
        const request = backend.request.bind(backend);
        backend.request = (<T>(module: string, method: string, args: Record<string, JsonValue>) =>
            module === 'mux' && method === 'services'
                ? Promise.resolve([{ jid: MUX_SERVICE, name: 'Rooms', may_create: true, policy }] as unknown as T)
                : request<T>(module, method, args)) as typeof backend.request;
    }
    const store = new Store(backend);
    await store.begin();
    return { backend, store };
}

async function mount<T extends HTMLElement & { updateComplete: Promise<boolean> }>(tag: string, props: Record<string, unknown>): Promise<T> {
    const el = document.createElement(tag) as T;
    Object.assign(el, props);
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

async function servicesRead(store: Store) {
    await waitUntil(() => mux(store).services(ACC) !== null);
}

describe('the browser link of a token', () => {
    it("is the guest page's short form under the web app, read back as the same room and token", () => {
        const link = guestWebLink('https://web.another.im/', { room: 'Standup@mux.another.im', token: 'Zk3v-Qm_9x' });
        expect(link).toBe('https://web.another.im/m/standup@mux.another.im/Zk3v-Qm_9x');
        expect(guestLinkOfPath(new URL(link).pathname)).toEqual({ room: 'standup@mux.another.im', token: 'Zk3v-Qm_9x' });
        expect(guestWebLink('https://chat.example.org/app', { room: 'a@mux.example.org', token: 't' })).toBe('https://chat.example.org/app/m/a@mux.example.org/t');
    });

    it('points at this page when it is the web app over https, else at the built-in web app, else nowhere -- never asking anyone', () => {
        const page = (href: string, tauri = false) => {
            const u = new URL(href);
            return { location: { protocol: u.protocol, origin: u.origin, pathname: u.pathname }, ...(tauri ? { __TAURI_INTERNALS__: {} } : {}) };
        };
        expect(webAppBase('example.org', page('https://chat.example.org/app/'))).toBe('https://chat.example.org/app/');
        // Opened from a link: the link's path is not the app's.
        expect(webAppBase('another.im', page('https://web.another.im/m/a@mux.another.im/tok'))).toBe('https://web.another.im/');
        expect(webAppBase('another.im', page('https://web.another.im/i/'))).toBe('https://web.another.im/');
        // The desktop and Android shells, a dev server over http: the known deployment alone.
        expect(webAppBase('another.im', page('tauri://localhost/', true))).toBe(WEB_APPS['another.im']);
        expect(webAppBase('another.im', page('http://localhost:5173/'))).toBe('https://web.another.im/');
        expect(webAppBase('example.org', page('tauri://localhost/', true))).toBe('');
        expect(webAppBase('example.org', page('http://localhost:5173/'))).toBe('');
    });
});

describe('how long a link lives', () => {
    it("offers the terms under the service's longest, then the longest itself; Never only where the service has no bound", () => {
        expect(expiryChoices(604_800).map(([s, l]) => [s, l()])).toEqual([
            [3_600, '1 hour'],
            [86_400, '1 day'],
            [LONGEST, 'Longest allowed'],
        ]);
        expect(expiryChoices(0).map(([s, l]) => [s, l()])).toEqual([
            [3_600, '1 hour'],
            [86_400, '1 day'],
            [604_800, '7 days'],
            [2_592_000, '30 days'],
            [LONGEST, 'Never'],
        ]);
        expect(lifetimeOf(LONGEST, 604_800)).toBe(604_800);
        expect(lifetimeOf(LONGEST, 0)).toBe(315_360_000);
        expect(lifetimeOf(3_600, 604_800)).toBe(3_600);
    });
});

describe('when guests can use a link (Mux.guestLink)', () => {
    it('only for a room that takes guests on a service whose server has anonymous logins and a known web app', async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        const m = mux(store);
        await servicesRead(store);
        await m.refreshRoom(ACC, MUX_ROOM);
        expect(m.room(ACC, MUX_ROOM)?.guests).toBe(true);
        expect(m.guestLink(ACC, MUX_ROOM, 'Tok')).toBe('https://web.another.im/m/another@mux.another.im/Tok');
        // Closed to guests.
        expect(await m.update(ACC, MUX_ROOM, { guests: false })).toBe('');
        expect(m.room(ACC, MUX_ROOM)?.guests).toBe(false);
        expect(m.guestLink(ACC, MUX_ROOM, 'Tok')).toBe('');
        // A classic MUC room is never one; nor a link without a token.
        expect(m.guestLink(ACC, 'tcl@conference.another.im', 'Tok')).toBe('');
        expect(m.guestLink(ACC, MUX_ROOM, '')).toBe('');
    });

    it("not where the service says its server has no anonymous logins (anonymous-users empty)", async () => {
        const { backend, store } = await world({ slug_max_length: 32, invite_max_lifetime: 604800, anonymous_users: '' });
        backend.notify('mock', 'mux_room', {});
        const m = mux(store);
        await servicesRead(store);
        await m.refreshRoom(ACC, MUX_ROOM);
        expect(m.room(ACC, MUX_ROOM)?.guests).toBe(true);
        expect(m.guestLink(ACC, MUX_ROOM, 'Tok')).toBe('');
        expect(m.guestService(ACC)).toBe('');
        expect(menuItems('compose', {}, store).some((i) => i.label === 'Invite a guest…')).toBe(false);
    });
});

describe('the web app the room\'s service names (lane GLX: guests bound to the room\'s own server, its policy\'s `web`)', () => {
    it("builds the link on the web app the service names, not on a table of the app's", async () => {
        const { backend, store } = await world({ slug_max_length: 32, anonymous_users: '^guest-', web: 'https://chat.another.im/app' });
        backend.notify('mock', 'mux_room', {});
        const m = mux(store);
        await servicesRead(store);
        await m.refreshRoom(ACC, MUX_ROOM);
        expect(m.guestLink(ACC, MUX_ROOM, 'Tok')).toBe('https://chat.another.im/app/m/another@mux.another.im/Tok');
    });

    it('falls back to the built-in web app of another.im where its service names none (one before -web)', async () => {
        const { backend, store } = await world({ slug_max_length: 32, anonymous_users: '^guest-', web: '' });
        backend.notify('mock', 'mux_room', {});
        const m = mux(store);
        await servicesRead(store);
        await m.refreshRoom(ACC, MUX_ROOM);
        expect(m.guestLink(ACC, MUX_ROOM, 'Tok')).toBe('https://web.another.im/m/another@mux.another.im/Tok');
    });

    it('takes no web app a service names but https (or http on this machine): the built-in one, else none', async () => {
        for (const [web, link] of [
            ['javascript:alert(1)//', 'https://web.another.im/m/another@mux.another.im/Tok'],
            ['http://phish.example/', 'https://web.another.im/m/another@mux.another.im/Tok'],
            ['not a url', 'https://web.another.im/m/another@mux.another.im/Tok'],
            ['http://localhost:5173/', 'http://localhost:5173/m/another@mux.another.im/Tok'],
        ] as const) {
            const { backend, store } = await world({ slug_max_length: 32, anonymous_users: '^guest-', web });
            backend.notify('mock', 'mux_room', {});
            const m = mux(store);
            await servicesRead(store);
            await m.refreshRoom(ACC, MUX_ROOM);
            expect(m.guestLink(ACC, MUX_ROOM, 'Tok'), web).toBe(link);
        }
        expect(webAppOf('https://chat.example.org/app')).toBe('https://chat.example.org/app');
        expect(webAppOf('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080');
        expect(webAppOf('ftp://x.example/')).toBe('');
        expect(webAppOf(undefined)).toBe('');
    });

    it("for a room of another server: that server's service read once (mux service), its web app's link", async () => {
        const { backend, store } = await world();
        const asked: string[] = [];
        const request = backend.request.bind(backend);
        backend.request = (<T>(module: string, method: string, args: Record<string, JsonValue>) => {
            if (module === 'mux' && method === 'service') asked.push(String(args.jid));
            return request<T>(module, method, args);
        }) as typeof backend.request;
        const m = mux(store);
        await servicesRead(store);
        await m.refreshRoom(ACC, MUX_REMOTE_ROOM);
        expect(m.room(ACC, MUX_REMOTE_ROOM)?.guests).toBe(true);
        // Not known until its service answers; then its own web app, not ours.
        m.guestLink(ACC, MUX_REMOTE_ROOM, 'Tok');
        await waitUntil(() => m.guestLink(ACC, MUX_REMOTE_ROOM, 'Tok') !== '');
        expect(m.guestLink(ACC, MUX_REMOTE_ROOM, 'Tok')).toBe('https://web.example.org/m/lounge@mux.example.org/Tok');
        expect(asked).toEqual(['mux.example.org']);
    });

    it('none for a room whose service is no MUX service or names no web app and is not another.im', async () => {
        const { backend, store } = await world();
        const request = backend.request.bind(backend);
        backend.request = (<T>(module: string, method: string, args: Record<string, JsonValue>) =>
            module === 'mux' && method === 'service'
                ? Promise.resolve({ jid: args.jid, name: 'x', policy: { anonymous_users: '^guest-', web: '' } } as unknown as T)
                : request<T>(module, method, args)) as typeof backend.request;
        const m = mux(store);
        await servicesRead(store);
        await m.refreshRoom(ACC, MUX_REMOTE_ROOM);
        m.guestLink(ACC, MUX_REMOTE_ROOM, 'Tok');
        await new Promise((r) => setTimeout(r, 100));
        expect(m.serviceOf(ACC, 'mux.example.org')?.policy?.web).toBe('');
        expect(m.guestLink(ACC, MUX_REMOTE_ROOM, 'Tok')).toBe('');
    });
});

describe("another server's room's invite sheet (lane GLX)", () => {
    it("offers that server's web app's browser link beside the xmpp: one once its service answers, the same token", async () => {
        const { store } = await world();
        await servicesRead(store);
        expect((await mux(store).join(ACC, MUX_REMOTE_ROOM)).ok).toBe(true);
        const el = await mount<AimMuxInvite>('aim-mux-invite', { store, acc: ACC, jid: MUX_REMOTE_ROOM });
        const root = el.shadowRoot!;
        root.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await waitUntil(() => !!root.querySelector('input.uri'));
        const token = root.querySelector<HTMLInputElement>('input.uri')!.value.split('password=')[1]!;
        await waitUntil(() => !!root.querySelector('.segmented.which button.web'));
        root.querySelector<HTMLButtonElement>('.segmented.which button.web')!.click();
        await el.updateComplete;
        expect(root.querySelector<HTMLInputElement>('input.web')!.value).toBe(`https://web.example.org/m/lounge@mux.example.org/${token}`);
    });
});

describe("a room's invite sheet", () => {
    it('offers the browser link beside the xmpp: one where guests can come, the same token in both, the code and Copy following the choice', async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.some((c) => c.mux_room));
        await servicesRead(store);
        await mux(store).refreshRoom(ACC, MUX_ROOM);
        const el = await mount<AimMuxInvite>('aim-mux-invite', { store, acc: ACC, jid: MUX_ROOM });
        const root = el.shadowRoot!;
        await waitUntil(() => {
            el.requestUpdate();
            return !root.querySelector('select.uses option[value="0"]');
        });
        root.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await waitUntil(() => !!root.querySelector('input.uri'));
        // A room's sheet starts on the xmpp: link.
        const uri = root.querySelector<HTMLInputElement>('input.uri')!.value;
        const token = uri.split('password=')[1]!;
        expect(root.querySelector('.segmented.which button.xmpp')!.getAttribute('aria-checked')).toBe('true');
        root.querySelector<HTMLButtonElement>('.segmented.which button.web')!.click();
        await el.updateComplete;
        const web = root.querySelector<HTMLInputElement>('input.web')!.value;
        expect(web).toBe(`https://web.another.im/m/another@mux.another.im/${token}`);
        expect(root.querySelector<HTMLElement & { value: string }>('aim-qr-code')!.value).toBe(web);
        expect(root.querySelector('.guest-note')).not.toBeNull();
        let copied = '';
        store.ui.copy = async (text: string) => void (copied = text);
        root.querySelector<HTMLButtonElement>('button.copy')!.click();
        expect(copied).toBe(web);
    });

    it('shows the xmpp: link alone in a room closed to guests', async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.some((c) => c.mux_room));
        await servicesRead(store);
        await mux(store).update(ACC, MUX_ROOM, { guests: false });
        const el = await mount<AimMuxInvite>('aim-mux-invite', { store, acc: ACC, jid: MUX_ROOM });
        const root = el.shadowRoot!;
        root.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await waitUntil(() => !!root.querySelector('input.uri'));
        expect(root.querySelector('.segmented.which')).toBeNull();
        expect(root.querySelector('input.web')).toBeNull();
        expect(root.innerHTML).not.toMatch(/https?:\/\//);
    });

    it('lists the live links made before, each revoked by Revoke', async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.some((c) => c.mux_room));
        await mux(store).invite(ACC, MUX_ROOM, { uses: 5, label: 'friends' });
        const el = await mount<AimMuxInvite>('aim-mux-invite', { store, acc: ACC, jid: MUX_ROOM });
        const root = el.shadowRoot!;
        await waitUntil(() => !!root.querySelector('.links .invite-row'));
        const row = root.querySelector<HTMLElement>('.links .invite-row')!;
        expect(row.querySelector('.l1')!.textContent).toBe('friends');
        expect(row.querySelector('.l2')!.textContent).toContain('0 of 5 used');
        const id = row.dataset.id!;
        row.querySelector<HTMLButtonElement>('button.revoke')!.click();
        await waitUntil(() => !root.querySelector(`.invite-row[data-id="${id}"]`));
        expect((await mux(store).invites(ACC, MUX_ROOM)).some((i) => i.id === id)).toBe(false);
    });
});

describe('the live links a room lists (lane GLR)', () => {
    it("count a listed link's uses against what it has left, hide a used-up one and keep an unbounded one, dated as the app dates", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.some((c) => c.mux_room));
        const until = Date.UTC(2031, 2, 12, 14, 5) * 1000;
        // As the service lists them: `counter` is the uses left, libtacky's uses_left says it apart from "no count".
        const request = backend.request.bind(backend);
        backend.request = (<T>(module: string, method: string, args: Record<string, JsonValue>) =>
            module === 'mux' && method === 'invites'
                ? Promise.resolve([
                      { id: 'a', label: 'two', uses: 1, counter: 1, uses_left: 1, expire: until },
                      { id: 'b', label: 'spent', uses: 1, counter: 0, uses_left: 0, expire: until },
                      { id: 'c', label: 'open', uses: 3, counter: 0, expire: until },
                  ] as unknown as T)
                : request<T>(module, method, args)) as typeof backend.request;
        const el = await mount<AimMuxInvite>('aim-mux-invite', { store, acc: ACC, jid: MUX_ROOM });
        const root = el.shadowRoot!;
        await waitUntil(() => !!root.querySelector('.links .invite-row'));
        const rows = [...root.querySelectorAll<HTMLElement>('.links .invite-row')];
        expect(rows.map((r) => r.dataset.id)).toEqual(['a', 'c']);
        expect(rows[0]!.querySelector('.l2')!.textContent).toContain('1 of 2 used');
        expect(rows[1]!.querySelector('.l2')!.textContent).toContain('3 uses');
        // The app's short date and clock, no seconds (format.ts readAt).
        expect(rows[0]!.querySelector('.l2')!.textContent).not.toMatch(/\d:\d\d:\d\d/);
        expect(rows[0]!.querySelector('.l2')!.textContent).toMatch(/2031/);
    });
});

describe('Invite a guest (the New chat menu)', () => {
    it('is offered where a meeting for guests can be made, and opens its sheet on that service', async () => {
        const { store } = await world();
        store.state.activeAccount = ACC;
        await servicesRead(store);
        const item = menuItems('compose', {}, store).find((i) => i.label === 'Invite a guest…');
        expect(item).toBeTruthy();
        item!.run!();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'guest-invite', props: { acc: ACC, service: MUX_SERVICE } });
    });

    it('asks for the most uses a service allows where it bounds them, no limit being refused there', async () => {
        const { store } = await world();
        await servicesRead(store);
        const el = await mount<AimMuxInvite>('aim-mux-invite', { store, acc: ACC, service: MUX_SERVICE });
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('select.uses option[value="0"]')).toBeNull();
        expect(root.querySelector<HTMLSelectElement>('select.uses')!.value).toBe('25');
    });

    it("makes a meeting, shares a personal link of no use limit and a day as the guest page's browser link first, and revokes the meeting's own link", async () => {
        // mux's own default policy: no bound on an invite's uses.
        const { store } = await world({ slug_max_length: 32, invite_max_lifetime: 604800, invite_max_uses: 0, anonymous_users: '^[0-9]{16,}$' });
        await servicesRead(store);
        const el = await mount<AimMuxInvite>('aim-mux-invite', { store, acc: ACC, service: MUX_SERVICE });
        const root = el.shadowRoot!;
        expect(root.querySelector('aim-sheet')!.getAttribute('data-sheet')).toBe('guest-invite');
        expect(root.querySelector<HTMLInputElement>('input.name')!.value).toBe('Meeting');
        expect(root.querySelector<HTMLSelectElement>('select.uses')!.value).toBe('0');
        expect(root.querySelector<HTMLSelectElement>('select.expire')!.value).toBe('86400');
        root.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await waitUntil(() => !!root.querySelector('input.web'));
        const web = root.querySelector<HTMLInputElement>('input.web')!.value;
        const m = /^https:\/\/web\.another\.im\/m\/([^/]+)\/([\w-]{22})$/.exec(web)!;
        expect(m).not.toBeNull();
        const room = decodeURIComponent(m[1]!);
        expect(room).toMatch(/@mux\.another\.im$/);
        // Joined by invitation: in the template's open room a link's terms would bind no one.
        expect(mux(store).room(ACC, room)).toMatchObject({ guests: true, join_model: 'invite' });
        expect(mux(store).channels(ACC, room)!.map((c) => c.kind)).toEqual(['text', 'voice']);
        // The xmpp: link carries the same token.
        root.querySelector<HTMLButtonElement>('.segmented.which button.xmpp')!.click();
        await el.updateComplete;
        expect(root.querySelector<HTMLInputElement>('input.uri')!.value).toBe(`xmpp:${room}?join;password=${m[2]}`);
        // One link left, ours, of a day's life and no use limit: the meeting's own (the longest life) went.
        let links = await mux(store).invites(ACC, room);
        for (let i = 0; i < 50 && links.length !== 1; i++) {
            await new Promise((r) => setTimeout(r, 20));
            links = await mux(store).invites(ACC, room);
        }
        expect(links).toHaveLength(1);
        expect(links[0]).toMatchObject({ counter: 0 });
        expect(links[0]!.uses_left).toBeUndefined();
        // Its expiry as the app writes a time: no seconds.
        expect(root.querySelector('.expires')!.textContent).not.toMatch(/\d:\d\d:\d\d/);
        // The chat with the guest opens: the meeting's lobby.
        await waitUntil(() => store.state.chats.some((c) => c.jid.replace(/\?join$/, '') === room));
    });
});

describe('room settings', () => {
    it("fill in the room's name once its info arrives, keeping what was typed meanwhile (issue #253, K15)", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.some((c) => c.mux_room));
        const el = await mount<AimMuxSettings>('aim-mux-settings', { store, acc: ACC, jid: MUX_ROOM });
        const root = el.shadowRoot!;
        const field = (cls: string) => root.querySelector<HTMLInputElement>(`input.${cls}`)!;
        // Opened before the room's info is in: empty, and a description typed at once.
        expect(mux(store).room(ACC, MUX_ROOM)?.name ?? '').toBe('');
        field('description').value = 'typed';
        field('description').dispatchEvent(new Event('input'));
        await mux(store).refreshRoom(ACC, MUX_ROOM);
        await waitUntil(() => field('name').value === 'Another IM');
        expect(field('description').value).toBe('typed');
        expect(field('listed').checked).toBe(true);
        expect(root.querySelector<HTMLSelectElement>('select.join-model')!.value).toBe('open');
    });

    it('let an owner close a room to guests where its server has anonymous logins', async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.some((c) => c.mux_room));
        await servicesRead(store);
        await mux(store).refreshRoom(ACC, MUX_ROOM);
        let closed = false;
        const el = await mount<AimMuxSettings>('aim-mux-settings', { store, acc: ACC, jid: MUX_ROOM, close: () => (closed = true) });
        const root = el.shadowRoot!;
        const box = root.querySelector<HTMLInputElement>('input.guests')!;
        expect(box.checked).toBe(true);
        box.checked = false;
        box.dispatchEvent(new Event('change'));
        root.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await waitUntil(() => closed);
        expect(mux(store).room(ACC, MUX_ROOM)?.guests).toBe(false);
    });
});
