// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HAT_MODERATOR, HAT_OWNER, MUX_HAT, memberRank, memberSections, ownHats, type MuxParticipant } from '../src/protocol/mux.js';
import { details } from '../src/state/details.js';
import { Store } from '../src/state/store.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MUX_ROOM } from '../src/protocol/mock/mux.js';
import '../src/views/features.js';
import '../src/views/mux-lobby.js';
import type { AimMuxLobby } from '../src/views/mux-lobby.js';
import '../src/views/sheets/room-members.js';
import type { AimRoomMembers } from '../src/views/sheets/room-members.js';
import { MucRoom } from '../src/state/muc-room.js';
import { mux } from '../src/state/mux.js';
import { waitUntil } from './timing.js';

const flush = () => new Promise((r) => setTimeout(r, 0));

/*
 * A MUX room's Members beside its chat (lane LB, the user's ask of
 * 2026-11-27; the channels left for the room's page in the chat list, the
 * user, 2026-12-01): toggled from the chat's header, beside the chat or as
 * a phone's sheet; a plain room keeps its members pane.
 */

const ACC = 'ann@another.im';

afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
    localStorage.clear();
});

/** `matchMedia` answering the phone query as `narrow` says, and a window 360 or 1280 wide. */
function width(narrow: boolean) {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: narrow && q.includes('720'), media: q, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal('innerWidth', narrow ? 360 : 1280);
}

async function world() {
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 4000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    backend.notify('mock', 'mux_room', {});
    await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 3);
    return { backend, store };
}

async function mount<T extends HTMLElement & { updateComplete: Promise<boolean> }>(tag: string, props: Record<string, unknown>): Promise<T> {
    const el = document.createElement(tag) as T;
    Object.assign(el, props);
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

const lobbyJid = (store: Store) => store.state.chats.find((c) => c.mux_room && c.jid.replace(/\?join$/, '') === MUX_ROOM)!.jid;

describe("a room's members by rank", () => {
    const p = (over: Partial<MuxParticipant>): MuxParticipant => ({ occupant_id: over.nick ?? 'x', ...over });

    it('lists owners, admins, moderators (the built-in hat), members and guests, only the non-empty sections, online first', () => {
        const list = [
            p({ nick: 'zed', affiliation: 'member' }),
            p({ nick: 'amy', affiliation: 'member', online: true }),
            p({ nick: 'mod', affiliation: 'member', hats: [{ uri: HAT_MODERATOR, title: 'Moderator' }] }),
            p({ nick: 'boss', affiliation: 'owner' }),
            p({ nick: 'g', affiliation: 'none' }),
        ];
        const s = memberSections(list);
        expect(s.map((x) => x.rank)).toEqual(['owners', 'moderators', 'members', 'guests']);
        expect(s.find((x) => x.rank === 'members')!.members.map((m) => m.nick)).toEqual(['amy', 'zed']);
    });

    it("takes a member whose address is the service's anonymous kind for a guest", () => {
        expect(memberRank(p({ affiliation: 'member', jid: 'guest-1a2b@another.im' }), /^guest-[0-9a-f]+$/)).toBe('guests');
        expect(memberRank(p({ affiliation: 'member', jid: 'ann@another.im' }), /^guest-[0-9a-f]+$/)).toBe('members');
        expect(memberRank(p({ affiliation: 'admin' }))).toBe('admins');
    });

    it("shows a member's own hats, never the service's built-in ones", () => {
        const hats = ownHats({ hats: [{ uri: HAT_OWNER, title: 'Owner' }, { uri: `${MUX_HAT}everyone`, title: 'Everyone' }, { uri: 'urn:x:core', title: 'Core team' }] });
        expect(hats.map((h) => h.title)).toEqual(['Core team']);
    });
});

describe('the members beside a MUX chat (state/details.ts)', () => {
    it('come up on a wide window; the Members button puts them away for good and brings them back', async () => {
        width(false);
        localStorage.setItem('aim.mux.panels', 'both');
        const { store } = await world();
        const d = details(store);
        const jid = lobbyJid(store);
        await store.openChat(jid, ACC);
        await waitUntil(() => d.shown);
        expect(d.panel).toBe('people');
        expect(d.lobbyShown()).toBe(true);
        // The older panels' choice is gone from this device.
        expect(localStorage.getItem('aim.mux.panels')).toBeNull();
        d.toggleLobby(ACC, jid);
        expect(d.shown).toBe(false);
        expect(localStorage.getItem('aim.mux.lobby')).toBe('0');
        d.toggleLobby(ACC, jid);
        expect(d.lobbyShown()).toBe(true);
        expect(store.ui.state.sheets).toEqual([]);
    });

    it('stays away on the next MUX chat once put away, and a plain room keeps its own rule', async () => {
        width(false);
        const { store } = await world();
        const d = details(store);
        localStorage.setItem('aim.mux.lobby', '0');
        await store.openChat(lobbyJid(store), ACC);
        await new Promise((r) => setTimeout(r, 20));
        expect(d.shown).toBe(false);
    });

    it('are a sheet on a phone, the same button taking it away', async () => {
        width(true);
        const { store } = await world();
        const d = details(store);
        const jid = lobbyJid(store);
        await store.openChat(jid, ACC);
        expect(d.shown).toBe(false);
        d.toggleLobby(ACC, jid);
        expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['mux-lobby']);
        expect(d.lobbySheet()).toBe(true);
        d.toggleLobby(ACC, jid);
        expect(store.ui.state.sheets).toEqual([]);
    });
});

describe('the members against the mock', () => {
    it('lists the members by rank with their own hats, the offline dimmed, a tap their menu', async () => {
        width(false);
        const { store } = await world();
        const el = await mount<AimMuxLobby>('aim-mux-lobby', { store, acc: ACC, jid: lobbyJid(store), inline: true });
        const root = el.shadowRoot!;
        // The list comes with the room's participants, the "(you)" with the room's own presence: either may be first.
        await waitUntil(() => root.querySelectorAll('.occupant').length === 6 && !!root.querySelector('.occupant[data-nick="ann"] .you'));
        const sections = [...root.querySelectorAll<HTMLElement>('section.section')].map((s) => [s.dataset.section, [...s.querySelectorAll<HTMLElement>('.occupant')].map((o) => o.dataset.nick)]);
        expect(sections).toEqual([
            ['owners', ['ann']],
            ['admins', ['pavel']],
            ['moderators', ['mira']],
            ['members', ['bob', 'lena']],
            ['guests', ['Visitor 7f3a']],
        ]);
        expect([...root.querySelectorAll('.occupant[data-nick="pavel"] .hat')].map((h) => h.textContent)).toEqual(['Core team']);
        expect(root.querySelector('.occupant[data-nick="bob"]')!.classList.contains('offline')).toBe(true);
        expect(root.querySelector('.occupant[data-nick="ann"] .you')).not.toBeNull();
        // Members alone: no channels beside them.
        expect([...root.querySelectorAll<HTMLElement>('aim-sheet')].map((x) => x.dataset.panel)).toEqual(['members']);
        expect(root.querySelector('li.channel, li.cat, .new-channel')).toBeNull();
        root.querySelector<HTMLElement>('.occupant[data-nick="pavel"]')!.click();
        const menu = store.ui.state.menu!;
        expect(menu.title).toBe('pavel');
        expect(menu.items.map((i) => i.label)).toContain('Mention');
        expect(menu.items.map((i) => i.label)).toContain('Copy address');
        store.ui.closeMenu();
        // Invite… as a plain room's members page has it: the contacts picker for the room, not the link.
        const invite = root.querySelector<HTMLButtonElement>('aim-sheet > .action.invite')!;
        expect(invite.textContent!.trim()).toBe('Invite…');
        invite.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'muc-invite', props: { acc: ACC, jid: el.room } });
    });

    it("opens a member's card first in their menu while they are in the chat, not for one away or oneself (issue #215)", async () => {
        width(false);
        const { store } = await world();
        const el = await mount<AimMuxLobby>('aim-mux-lobby', { store, acc: ACC, jid: lobbyJid(store), inline: true });
        const root = el.shadowRoot!;
        await waitUntil(() => root.querySelectorAll('.occupant').length === 6 && !!root.querySelector('.occupant[data-nick="ann"] .you'));
        const menu = (nick: string) => {
            store.ui.closeMenu();
            root.querySelector<HTMLElement>(`.occupant[data-nick="${nick}"]`)!.click();
            return store.ui.state.menu!.items;
        };
        // pavel is in the open chat: his card, as his picture over a message there opens it.
        const first = menu('pavel')[0]!;
        expect(first).toMatchObject({ label: 'Profile', icon: 'person' });
        first.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'contact-info', props: { acc: ACC, room: el.room, nick: 'pavel', occupantId: '' } });
        // bob is away (no occupant in the chat): no card to show; his chat comes first.
        expect(menu('bob')[0]!.label).toBe('Message');
        expect(menu('bob').map((i) => i.label)).not.toContain('Profile');
        // Ourselves: no card, as our own picture opens none.
        store.ui.closeMenu();
        root.querySelector<HTMLElement>('.occupant[data-nick="ann"]')!.click();
        expect((store.ui.state.menu?.items ?? []).map((i) => i.label)).not.toContain('Profile');
        el.remove();
    });

    it('ban whom we may, in the chat or away, after a reason, and the lists of standings are a button away (issue #314)', async () => {
        width(false);
        const { store } = await world();
        const el = await mount<AimMuxLobby>('aim-mux-lobby', { store, acc: ACC, jid: lobbyJid(store), inline: true });
        const root = el.shadowRoot!;
        await waitUntil(() => root.querySelectorAll('.occupant').length === 6 && !!root.querySelector('.occupant[data-nick="ann"] .you'));
        const ban = (nick: string) => {
            store.ui.closeMenu();
            root.querySelector<HTMLElement>(`.occupant[data-nick="${nick}"]`)!.click();
            return store.ui.state.menu?.items.find((i) => i.label === 'Ban…');
        };
        const set = vi.spyOn(MucRoom.prototype, 'setAffiliation').mockImplementation(() => undefined);
        const prompt = vi.spyOn(store.ui, 'prompt').mockResolvedValue(null);
        // We own the room: the admin, a member who is away; not ourselves.
        expect(ban('pavel')).toMatchObject({ danger: true });
        expect(ban('ann')).toBeUndefined();
        const bob = ban('bob')!;
        bob.run();
        await flush();
        expect(prompt.mock.calls[0]![0]).toMatchObject({ title: 'Ban bob', confirm: 'Ban', danger: true });
        expect(set).not.toHaveBeenCalled();
        prompt.mockResolvedValue(' spam ');
        bob.run();
        await flush();
        expect(set.mock.calls).toEqual([[expect.stringMatching(/^bob@/), 'outcast', 'spam']]);
        root.querySelector<HTMLButtonElement>('aim-sheet > .action.manage')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'room-members', props: { acc: ACC, jid: el.jid } });
        // An admin bans members too; a member without the permission: nobody, and no lists.
        const may = vi.spyOn(mux(store), 'permissions').mockReturnValue({ allow: ['ban'] });
        const info = mux(store).room(ACC, el.room)!;
        const room = vi.spyOn(mux(store), 'room').mockReturnValue({ ...info, affiliation: 'admin' });
        expect(ban('bob')).toBeDefined();
        may.mockReturnValue({ allow: ['send'] });
        room.mockReturnValue({ ...info, affiliation: 'member' });
        expect(ban('bob')).toBeUndefined();
        el.requestUpdate();
        await el.updateComplete;
        expect(root.querySelector('.action.manage')).toBeNull();
        el.remove();
        vi.restoreAllMocks();
    });

    it('a ban takes them off the list still open and into Banned, Unban lets them come back to it (issue #314)', async () => {
        width(false);
        const { backend, store } = await world();
        const jid = lobbyJid(store);
        const el = await mount<AimMuxLobby>('aim-mux-lobby', { store, acc: ACC, jid, inline: true });
        const names = () => [...el.shadowRoot!.querySelectorAll<HTMLElement>('.occupant')].map((x) => x.dataset.nick);
        await waitUntil(() => names().length === 6);
        const sheet = await mount<AimRoomMembers>('aim-room-members', { store, acc: ACC, jid });
        const root = sheet.shadowRoot!;
        const people = () => [...root.querySelectorAll<HTMLElement>('.person')].map((x) => x.dataset.jid);
        const tab = async (k: string) => {
            root.querySelector<HTMLElement>(`[data-tab=${k}]`)!.click();
            await sheet.updateComplete;
        };
        // The list opens on Members: those the panel lists.
        await waitUntil(() => people().length === 3);
        expect(people()).toEqual(['mira@example.org', 'bob@work.example', 'lena@example.org']);
        await tab('admin');
        await waitUntil(() => people().join() === 'pavel@another.im');

        vi.spyOn(store.ui, 'prompt').mockResolvedValue('spam');
        el.shadowRoot!.querySelector<HTMLElement>('.occupant[data-nick="mira"]')!.click();
        store.ui.state.menu!.items.find((i) => i.label === 'Ban…')!.run();
        // Nothing opened or pressed: the panel reads its people again by itself.
        await waitUntil(() => names().length === 5);
        expect(names()).not.toContain('mira');
        await tab('outcast');
        await waitUntil(() => people().join() === 'mira@example.org');
        expect(root.querySelector('.person')!.textContent).toContain('spam');

        root.querySelector<HTMLElement>('.person-menu')!.click();
        store.ui.state.menu!.items.find((i) => i.label === 'Unban')!.run();
        await waitUntil(() => !!root.querySelector('.empty'));

        // Someone who comes in while the panel is open: on no list yet, so it is read again; one who is on it asks nothing.
        await new Promise((r) => setTimeout(r, 1300)); // the unban's own reading, over
        const read = vi.spyOn(mux(store), 'refreshMembers');
        const came = (occupant_id: string) => backend.notify('mock', 'emit', { module: 'muc', name: 'Presence', args: { acc: ACC, jid: MUX_ROOM, nick: 'x', occupant: { nick: 'x', role: 'participant', affiliation: 'member', occupant_id } } });
        came('occ-bob');
        await new Promise((r) => setTimeout(r, 1300));
        expect(read).not.toHaveBeenCalled();
        came('occ-new');
        came('occ-new2');
        await waitUntil(() => read.mock.calls.length > 0);
        await new Promise((r) => setTimeout(r, 1300));
        expect(read.mock.calls).toEqual([[ACC, MUX_ROOM]]);
        sheet.remove();
        el.remove();
        vi.restoreAllMocks();
    });

    it('go from their own close, the column put away', async () => {
        width(false);
        const { store } = await world();
        const d = details(store);
        const jid = lobbyJid(store);
        await store.openChat(jid, ACC);
        await waitUntil(() => d.shown);
        // As the column draws it: the close bubbles to the aside, which puts the column away.
        const aside = document.createElement('aside');
        aside.addEventListener('close', () => d.close());
        document.body.appendChild(aside);
        const el = document.createElement('aim-mux-lobby') as AimMuxLobby;
        Object.assign(el, { store, acc: ACC, jid, inline: true });
        aside.appendChild(el);
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLElement>('aim-sheet[data-panel="members"]')!.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
        expect(d.shown).toBe(false);
    });
});

describe("a MUX chat's header", () => {
    it('has Members in the People button\'s place, no Channels; a plain room keeps People', async () => {
        width(false);
        const { store } = await world();
        await import('../src/views/chat-view.js');
        // The column's controller watches the store from before the chat opens, as the shell's does (state/shell.ts).
        details(store);
        const chat = store.state.chats.find((c) => c.jid === lobbyJid(store))!;
        await store.openChat(chat.jid, ACC);
        await waitUntil(() => details(store).shown);
        details(store).toggleLobby(ACC, chat.jid);
        expect(details(store).shown).toBe(false);
        const view = await mount<HTMLElement & { updateComplete: Promise<boolean> }>('aim-chat-view', { store, acc: ACC, chat });
        await waitUntil(() => !!view.shadowRoot!.querySelector('.tool.lobby-members'));
        const root = view.shadowRoot!;
        expect(root.querySelector('.tool.lobby-channels')).toBeNull();
        expect(root.querySelectorAll('.tool.people:not(.lobby-members)')).toHaveLength(0);
        expect(root.querySelector('.tool.lobby-members')!.getAttribute('aria-pressed')).toBe('false');
        // MUX has no MUC/Sub: who can be reached now are those with a session
        // in the room, the four online of its six members (the owner, 2026-12-06).
        await waitUntil(() => root.querySelector('.tool.lobby-members .people-count')?.textContent === '4');
        expect(root.querySelector<HTMLButtonElement>('.tool.lobby-members')!.title).toBe('4 active · 6 total');
        root.querySelector<HTMLButtonElement>('.tool.lobby-members')!.click();
        expect(details(store).lobbyShown()).toBe(true);
        await view.updateComplete;
        await waitUntil(() => root.querySelector('.tool.lobby-members')!.getAttribute('aria-pressed') === 'true');
        const plain = store.state.chats.find((c) => c.groupchat && !c.mux_room);
        if (plain) {
            Object.assign(view, { chat: plain });
            await view.updateComplete;
            await waitUntil(() => !!root.querySelector('.tool.people'));
            expect(root.querySelector('.tool.lobby-channels')).toBeNull();
        }
    });

    it("titles a channel's header as a room's: \"# name\", the lobby by the room's name, the topic under it", async () => {
        width(false);
        const { store } = await world();
        await import('../src/views/chat-view.js');
        const lobby = store.state.chats.find((c) => c.jid === lobbyJid(store))!;
        const dev = store.state.chats.find((c) => c.mux_room && c.jid.startsWith('another.dev@'))!;
        const view = await mount<HTMLElement & { updateComplete: Promise<boolean> }>('aim-chat-view', { store, acc: ACC, chat: dev });
        const root = view.shadowRoot!;
        const title = () => root.querySelector('header .who-button .title .name')?.textContent?.trim();
        await waitUntil(() => title() === '# dev');
        // The same header as a plain room's: the picture, the line under the name, People's place the members'.
        expect(root.querySelector('header .who-button aim-avatar[room]')).not.toBeNull();
        expect(root.querySelector('header .who-button .subject.room-line')).not.toBeNull();
        Object.assign(view, { chat: lobby });
        await view.updateComplete;
        await waitUntil(() => title() === 'Another IM');
    });
});
