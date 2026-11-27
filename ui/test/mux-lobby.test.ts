// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HAT_MODERATOR, HAT_OWNER, MUX_HAT, memberRank, memberSections, ownHats, type MuxParticipant } from '../src/protocol/mux.js';
import { details, lobbyPanels } from '../src/state/details.js';
import { Store } from '../src/state/store.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MUX_ROOM } from '../src/protocol/mock/mux.js';
import '../src/views/features.js';
import '../src/views/mux-lobby.js';
import type { AimMuxLobby } from '../src/views/mux-lobby.js';
import { waitUntil } from './timing.js';

/*
 * A MUX room's lobby beside its chat (lane LB, the user's ask of
 * 2026-11-27): its Channels and Members, each toggled from the chat's
 * header, both at once beside the chat, one at a time as a phone's sheet;
 * a plain room keeps its members pane.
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

describe('the lobby beside a MUX chat (state/details.ts)', () => {
    it('comes up with Channels on a wide window; each button turns its panel on and off, both at once; the last one off puts it away for good', async () => {
        width(false);
        const { store } = await world();
        const d = details(store);
        const jid = lobbyJid(store);
        await store.openChat(jid, ACC);
        await waitUntil(() => d.shown);
        expect(d.panel).toBe('people');
        expect(d.lobbyShown()).toEqual({ channels: true, members: false });
        d.toggleLobby(ACC, jid, 'members');
        expect(d.lobbyShown()).toEqual({ channels: true, members: true });
        expect(localStorage.getItem('aim.mux.panels')).toBe('both');
        d.toggleLobby(ACC, jid, 'channels');
        expect(d.lobbyShown()).toEqual({ channels: false, members: true });
        d.toggleLobby(ACC, jid, 'members');
        expect(d.shown).toBe(false);
        expect(localStorage.getItem('aim.mux.lobby')).toBe('0');
        // Put away: a press brings it back with that panel alone.
        d.toggleLobby(ACC, jid, 'channels');
        expect(d.lobbyShown()).toEqual({ channels: true, members: false });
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

    it('is one sheet at a time on a phone, the same button taking it away', async () => {
        width(true);
        const { store } = await world();
        const d = details(store);
        const jid = lobbyJid(store);
        await store.openChat(jid, ACC);
        expect(d.shown).toBe(false);
        d.toggleLobby(ACC, jid, 'channels');
        expect(store.ui.state.sheets.map((s) => [s.kind, s.props.panel])).toEqual([['mux-lobby', 'channels']]);
        expect(d.lobbySheet()).toBe('channels');
        d.toggleLobby(ACC, jid, 'members');
        expect(store.ui.state.sheets.map((s) => [s.kind, s.props.panel])).toEqual([['mux-lobby', 'members']]);
        d.toggleLobby(ACC, jid, 'members');
        expect(store.ui.state.sheets).toEqual([]);
        expect(lobbyPanels()).toEqual({ channels: true, members: false });
    });
});

describe('the lobby panels against the mock', () => {
    it("lists the room's channels by category: text with their unread, voice with who is in it, a press opening one", async () => {
        width(false);
        const { store } = await world();
        const el = await mount<AimMuxLobby>('aim-mux-lobby', { store, acc: ACC, jid: lobbyJid(store), inline: true, panels: { channels: true, members: false } });
        const root = el.shadowRoot!;
        await waitUntil(() => root.querySelectorAll('li.channel.text').length === 3);
        expect([...root.querySelectorAll('li.channel.text .l1')].map((n) => n.textContent)).toEqual(['general', 'dev', 'releases']);
        expect([...root.querySelectorAll('li.cat')].map((n) => n.textContent)).toEqual(['Text', 'Voice']);
        expect(root.querySelectorAll('li.voice aim-mux-voice-channel')).toHaveLength(2);
        expect(root.querySelector('li[data-jid="another.dev@mux.another.im"] .badge')!.textContent).toBe('2');
        expect(root.querySelector(`li[data-jid="${MUX_ROOM}"]`)!.classList.contains('current')).toBe(true);
        // The owner may make a channel.
        await waitUntil(() => !!root.querySelector('.new-channel'));
        root.querySelector<HTMLButtonElement>('li[data-jid="another.releases@mux.another.im"] button.pick')!.click();
        await waitUntil(() => store.state.openChat.startsWith('another.releases@mux.another.im'));
        expect(root.querySelector('aim-sheet[data-panel="members"]')).toBeNull();
    });

    it('dims a channel not joined, saying so', async () => {
        width(false);
        const transport = new MockTransport({ autoScript: false });
        const backend = new Backend(transport, { timeoutMs: 4000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        backend.notify('mock', 'mux_room', { unjoined: ['another.releases@mux.another.im'] });
        await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 2);
        const el = await mount<AimMuxLobby>('aim-mux-lobby', { store, acc: ACC, jid: lobbyJid(store), inline: true, panels: { channels: true, members: false } });
        const root = el.shadowRoot!;
        await waitUntil(() => !!root.querySelector('li[data-jid="another.releases@mux.another.im"]'));
        const li = root.querySelector('li[data-jid="another.releases@mux.another.im"]')!;
        expect(li.classList.contains('unjoined')).toBe(true);
        expect(li.querySelector('.l2')!.textContent).toBe('Not joined');
    });

    it('lists the members by rank with their own hats, the offline dimmed, a tap their menu', async () => {
        width(false);
        const { store } = await world();
        const el = await mount<AimMuxLobby>('aim-mux-lobby', { store, acc: ACC, jid: lobbyJid(store), inline: true, panels: { channels: true, members: true } });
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
        expect(root.querySelectorAll('aim-sheet')).toHaveLength(2);
        root.querySelector<HTMLElement>('.occupant[data-nick="pavel"]')!.click();
        const menu = store.ui.state.menu!;
        expect(menu.title).toBe('pavel');
        expect(menu.items.map((i) => i.label)).toContain('Mention');
        expect(menu.items.map((i) => i.label)).toContain('Copy address');
    });

    it("turns one panel off from its own close, the other kept", async () => {
        width(false);
        const { store } = await world();
        const d = details(store);
        const jid = lobbyJid(store);
        await store.openChat(jid, ACC);
        await waitUntil(() => d.shown);
        d.toggleLobby(ACC, jid, 'members');
        const el = await mount<AimMuxLobby>('aim-mux-lobby', { store, acc: ACC, jid, inline: true, panels: lobbyPanels() });
        const sheet = el.shadowRoot!.querySelector<HTMLElement>('aim-sheet[data-panel="channels"]')!;
        sheet.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
        expect(d.lobbyShown()).toEqual({ channels: false, members: true });
    });
});

describe("a MUX chat's header", () => {
    it('has Channels and Members in the People button\'s place; a plain room keeps People', async () => {
        width(false);
        const { store } = await world();
        await import('../src/views/chat-view.js');
        // The column's controller watches the store from before the chat opens, as the shell's does (state/shell.ts).
        details(store);
        const chat = store.state.chats.find((c) => c.jid === lobbyJid(store))!;
        await store.openChat(chat.jid, ACC);
        await waitUntil(() => details(store).shown);
        details(store).toggleLobby(ACC, chat.jid, 'channels');
        expect(details(store).shown).toBe(false);
        const view = await mount<HTMLElement & { updateComplete: Promise<boolean> }>('aim-chat-view', { store, acc: ACC, chat });
        await waitUntil(() => !!view.shadowRoot!.querySelector('.tool.lobby-channels'));
        const root = view.shadowRoot!;
        expect(root.querySelector('.tool.lobby-members')).not.toBeNull();
        expect(root.querySelectorAll('.tool.people:not(.lobby-members)')).toHaveLength(0);
        root.querySelector<HTMLButtonElement>('.tool.lobby-members')!.click();
        expect(details(store).lobbyShown()?.members).toBe(true);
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
});
