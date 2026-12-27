// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import type { Occupant } from '../src/protocol/model.js';
import { MucRoom } from '../src/state/muc-room.js';
import { Store } from '../src/state/store.js';
import type { AimMucDetails } from '../src/views/muc-details.js';
import { MEMBERS_FIRST } from '../src/views/muc-details.js';
import { fakeBackend, flush } from './fake-transport.js';
import { peopleAnswer } from './people-answer.js';

/*
 * The room's details page, the verbs that ask first: the subject and our
 * nickname through a prompt, Join for a room we are not in, Remove
 * bookmark through a confirm, a Kick with its reason; a visitor told how
 * to speak; and the encryption row's words for a room OMEMO is off in.
 */

const ACC = 'ann@another.im';
const ROOM = 'tacky@conference.another.im';
const NONE = { kick: false, ban: false, make_moderator: false, grant_voice: false, revoke_voice: false, grant_membership: false, revoke_membership: false };

function occ(nick: string, over: Partial<Occupant> = {}): Occupant {
    return { nick, role: 'participant', affiliation: 'none', show: '', status: '', caps: { ...NONE }, ...over };
}

afterEach(() => {
    document.body.innerHTML = '';
});

async function mounted(people: Occupant[], opts: { joined?: boolean; page?: boolean; omemo?: Record<string, unknown> } = {}) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    void store.begin();
    transport.sent = [];
    const el = document.createElement('aim-muc-details') as AimMucDetails;
    el.people = opts.page ?? false;
    el.store = store;
    el.acc = ACC;
    el.jid = ROOM;
    document.body.appendChild(el);
    await el.updateComplete;
    transport.answer('muc', 'people', peopleAnswer(people));
    transport.answer('muc', 'get_subject', 'Stage 5');
    transport.answer('muc', 'my_nick', 'ann');
    transport.answer('muc', 'is_joined', opts.joined ?? true);
    if (opts.omemo) transport.answer('omemo', 'room_status', { jid: ROOM, reasons: [], members: [], attention: 0, offered: false, member_list: 'none', profile: '', unreachable: [], ...opts.omemo } as JsonValue);
    await flush();
    await el.updateComplete;
    const prompt = (answer: string | null) => {
        const d = store.ui.state.dialog;
        if (d?.type !== 'prompt') throw new Error('no prompt open');
        d.resolve(answer);
    };
    const roomMenu = () => {
        store.ui.closeMenu();
        el.shadowRoot!.querySelector<HTMLButtonElement>('.room-menu')!.click();
        return store.ui.state.menu!;
    };
    return { transport, store, el, root: el.shadowRoot!, prompt, roomMenu };
}

const PEOPLE = [occ('ann', { role: 'participant', jid: ACC }), occ('reed', { jid: 'reed@x' })];

describe("the room's verbs that ask first", () => {
    it('Change subject sets what was typed, an empty one included; Cancel sets nothing', async () => {
        const { transport, store, prompt, roomMenu, el } = await mounted(PEOPLE);
        expect(el.muc).toBeInstanceOf(MucRoom);
        roomMenu().items.find((i) => i.label === 'Change subject…')!.run();
        expect(store.ui.state.dialog).toMatchObject({ type: 'prompt', title: 'Room subject', value: 'Stage 5' });
        prompt(null);
        await flush();
        expect(transport.calls('muc', 'subject')).toEqual([]);
        roomMenu().items.find((i) => i.label === 'Change subject…')!.run();
        prompt('  Stage 6 ');
        await flush();
        expect(transport.calls('muc', 'subject').at(-1)![0]).toMatchObject({ jid: ROOM, body: 'Stage 6' });
        roomMenu().items.find((i) => i.label === 'Change subject…')!.run();
        prompt('   ');
        await flush();
        expect(transport.calls('muc', 'subject').at(-1)![0]).toMatchObject({ jid: ROOM, body: '' });
    });

    it('Change my nickname takes a new one, and nothing for a blank answer', async () => {
        const { transport, store, prompt, roomMenu } = await mounted(PEOPLE);
        roomMenu().items.find((i) => i.label === 'Change my nickname…')!.run();
        expect(store.ui.state.dialog).toMatchObject({ type: 'prompt', title: 'Your nickname', value: 'ann' });
        prompt('  ');
        await flush();
        expect(transport.calls('bookmarks', 'nick')).toEqual([]);
        roomMenu().items.find((i) => i.label === 'Change my nickname…')!.run();
        prompt('annie');
        await flush();
        expect(transport.calls('bookmarks', 'nick').at(-1)![0]).toMatchObject({ jid: ROOM, nick: 'annie' });
    });

    it('Remove bookmark asks first and removes it only when confirmed', async () => {
        const { transport, store, roomMenu } = await mounted(PEOPLE);
        const removed = () => transport.calls('bookmarks', 'remove').map((c) => c[0]);
        roomMenu().items.find((i) => i.label === 'Remove bookmark…')!.run();
        const c = store.ui.state.dialog;
        expect(c?.type === 'confirm' && c.text).toBe(`Leave ${ROOM} and drop it from your bookmarks?`);
        if (c?.type === 'confirm') c.resolve(false);
        await flush();
        expect(removed()).toEqual([]);
        roomMenu().items.find((i) => i.label === 'Remove bookmark…')!.run();
        const again = store.ui.state.dialog;
        if (again?.type === 'confirm') again.resolve(true);
        await flush();
        expect(removed()).toEqual([expect.objectContaining({ jid: ROOM })]);
        expect(transport.calls('chatlist', 'close')).toHaveLength(1);
    });

    it('offers Join for a room we are not in, and Request voice to a visitor, who is told they cannot write and can Ask to speak', async () => {
        const visitor = [occ('ann', { role: 'visitor', jid: ACC }), occ('reed')];
        const { transport, root, roomMenu } = await mounted(visitor, { joined: false });
        expect(root.querySelector('.me + .voice-ask .caption')!.textContent).toBe("Visitors can't write here.");
        const ask = root.querySelector<HTMLButtonElement>('.voice-ask .ask-voice')!;
        expect(ask.textContent!.trim()).toBe('Ask to speak');
        ask.click();
        await flush();
        expect(transport.calls('muc', 'request_voice')).toEqual([[{ acc: ACC, jid: ROOM }, undefined]]);
        const asked = root.querySelector<HTMLButtonElement>('.voice-ask .ask-voice')!;
        expect(asked.textContent!.trim()).toBe('Asked');
        expect(asked.disabled).toBe(true);
        const labels = roomMenu().items.map((i) => i.label);
        expect(labels).toContain('Request voice');
        expect(labels).toContain('Join room');
        expect(labels).not.toContain('Leave room');
        roomMenu().items.find((i) => i.label === 'Join room')!.run();
        await flush();
        expect(transport.calls('bookmarks', 'item').at(-1)![0]).toMatchObject({ jid: ROOM, autojoin: 1 });
    });
});

describe('a kick', () => {
    it('asks for a reason, sends it (or none), and nothing on Cancel', async () => {
        const people = [occ('ann', { role: 'moderator', jid: ACC }), occ('reed', { jid: 'reed@x', caps: { ...NONE, kick: true } })];
        const { transport, store, root, prompt } = await mounted(people, { page: true });
        const kick = () => {
            store.ui.closeMenu();
            root.querySelector<HTMLButtonElement>('[data-nick=reed] .occupant-menu')!.click();
            store.ui.state.menu!.items.find((i) => i.label === 'Kick…')!.run();
        };
        kick();
        expect(store.ui.state.dialog).toMatchObject({ type: 'prompt', title: 'Kick reed', confirm: 'Kick' });
        prompt(null);
        await flush();
        expect(transport.calls('muc', 'kick')).toEqual([]);
        kick();
        prompt(' spam ');
        await flush();
        expect(transport.calls('muc', 'kick').at(-1)![0]).toMatchObject({ jid: ROOM, nick: 'reed', reason: 'spam' });
        kick();
        prompt('');
        await flush();
        expect(transport.calls('muc', 'kick')).toHaveLength(2);
    });
});

describe("the encryption row's words", () => {
    it('a room that could use OMEMO but does not, and one that cannot', async () => {
        const off = await mounted(PEOPLE, { omemo: { eligible: true, enabled: false } });
        await flush();
        await off.el.updateComplete;
        expect(off.root.querySelector('.encryption-state')!.textContent).toBe('Not encrypted');
        expect(off.root.querySelector('.encryption-info')!.classList.contains('off')).toBe(true);
        document.body.innerHTML = '';
        const cannot = await mounted(PEOPLE, { omemo: { eligible: false, enabled: false, reasons: ['anonymous'] } });
        await flush();
        await cannot.el.updateComplete;
        expect(cannot.root.querySelector('.encryption-state')!.textContent).toBe("Members' addresses are hidden: end-to-end encryption is impossible here");
    });
});

// Issue #78: the same account in the room from another device, under the
// nick it had before a name change here, is ours too -- by its real JID
// where the room gives it, by the XEP-0421 occupant id (stamped from the
// bare JID) where it does not -- and gets "(you)" and no Private message.
describe('our other devices in the member list', () => {
    it('marks every occupant of this account "(you)", not only the one under our nick', async () => {
        const people = [
            occ('ann', { jid: `${ACC}/desk`, occupant_id: 'oid-ann' }),
            occ('Ann Old', { jid: `${ACC}/phone`, occupant_id: 'oid-ann' }),
            occ('reed', { jid: 'reed@x/r', occupant_id: 'oid-reed' }),
        ];
        const { root, store } = await mounted(people, { page: true });
        const you = (nick: string) => root.querySelector(`[data-nick="${nick}"] .you`)?.textContent ?? null;
        expect(you('ann')).toBe('(you)');
        expect(you('Ann Old')).toBe('(you)');
        expect(you('reed')).toBeNull();
        root.querySelector<HTMLElement>('[data-nick="Ann Old"]')!.click();
        expect(store.ui.state.menu).toBeFalsy();
    });

    it('knows them by the occupant id in a room that keeps real JIDs to itself', async () => {
        const people = [occ('ann', { occupant_id: 'oid-ann' }), occ('Ann Old', { occupant_id: 'oid-ann' }), occ('reed', { occupant_id: 'oid-reed' })];
        const { root } = await mounted(people, { page: true });
        expect(root.querySelector('[data-nick="Ann Old"]')!.classList.contains('self')).toBe(true);
        expect(root.querySelector('[data-nick="reed"]')!.classList.contains('self')).toBe(false);
    });
});

/*
 * The members pane after Fluux's "Offline members" (MM2, the user
 * 2026-11-21: "what is offline? who are they?"): each absent row says what
 * they are to the room and when this device last saw them here; the find
 * field waits behind the header's search button; Hats… is on an owner's
 * room menu even where the room has none, saying so.
 */
describe('the members pane, MM2', () => {
    /** A booted store whose roster names `named@x` "Named Person". */
    async function booted(people: Occupant[]) {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const begun = store.begin();
        transport.answer('storage', 'status', 'plaintext');
        await flush();
        transport.answerSettings();
        await flush();
        transport.answer('audio', 'engine', 'native');
        await flush();
        transport.answer('account', 'list', [ACC]);
        await flush();
        transport.answer('chatlist', 'get', [] as never);
        transport.answer('roster', 'get', [{ jid: 'named@x', name: 'Named Person', subscription: 'both', approved: true, groups: [] }] as never);
        await flush();
        transport.answer('calls', 'list', []);
        await begun;
        transport.sent = [];
        const el = document.createElement('aim-muc-details') as AimMucDetails;
        el.people = true;
        el.store = store;
        el.acc = ACC;
        el.jid = ROOM;
        document.body.appendChild(el);
        await el.updateComplete;
        transport.answer('muc', 'people', peopleAnswer(people));
        transport.answer('muc', 'get_subject', '');
        transport.answer('muc', 'my_nick', 'ann');
        transport.answer('muc', 'is_joined', true);
        await flush();
        await el.updateComplete;
        return { transport, store, el, root: el.shadowRoot! };
    }

    const away = (nick: string, over: Partial<Occupant>) => occ(nick, { present: false, role: 'none', ...over });

    // The user, 2026-12-03: no address and no "Subscriber" words under an
    // absent name; a mark after it says what they are (its name the words),
    // the line under it when they were last seen here, else Offline; the
    // address is the row's tooltip.
    it('marks each absent row with what they are, says when they were last seen here or Offline, and keeps the address in the tooltip', async () => {
        const hour = 3600;
        const now = Math.floor(Date.now() / 1000);
        const people = [
            occ('ann', { role: 'moderator', affiliation: 'owner', jid: ACC }),
            away('Tiiu', { affiliation: 'admin', jid: 'tiiu@x', key: 'tiiu@x', left: now - 3 * hour }),
            away('kadri', { affiliation: 'member', jid: 'kadri@x', key: 'kadri@x', subscribed: true }),
            away('oskar', { key: 'nick:oskar', subscribed: true }),
            away('lena', { key: 'nick:lena', sender: true }),
            away('', { affiliation: 'owner', jid: 'named@x', key: 'named@x' }),
            away('', { affiliation: 'member', jid: 'plain@x', key: 'plain@x' }),
        ];
        const { root } = await booted(people);
        const off = root.querySelector('[data-section=offline]')!;
        expect(off.querySelector('button.group .label')!.textContent).toBe('Offline members');
        const row = (key: string) => off.querySelector(`[data-key="${key}"]`)!;
        const lines = (key: string) => [...row(key).querySelectorAll('.l2')].map((l) => l.textContent);
        const mark = (key: string) => {
            const r = row(key).querySelector('.rank');
            return r ? [r.querySelector('svg')!.getAttribute('data-icon'), r.getAttribute('title')] : null;
        };
        const tip = (key: string) => row(key).querySelector('.open')!.getAttribute('title');
        expect(lines('tiiu@x')).toEqual(['Last seen 3 hours ago']);
        expect(mark('tiiu@x')).toEqual(['shield', 'Admin']);
        expect(tip('tiiu@x')).toBe('tiiu@x');
        expect(lines('kadri@x')).toEqual(['Offline']);
        expect(mark('kadri@x')).toEqual(['contactCard', 'Member · Subscriber']);
        expect(lines('nick:oskar')).toEqual(['Offline']);
        expect(mark('nick:oskar')).toEqual(['notifications', 'Subscriber']);
        expect(tip('nick:oskar')).toBeNull();
        expect(mark('nick:lena')).toEqual(['chatBubble', 'Wrote here']);
        // No nick: the roster's name; the owner's crown kept.
        expect(row('named@x').querySelector('strong')!.textContent).toBe('Named Person');
        expect(mark('named@x')).toEqual(['crown', 'Owner']);
        expect(tip('named@x')).toBe('named@x');
        // Neither: the address as the name, once.
        expect(row('plain@x').querySelector('strong')!.textContent).toBe('plain@x');
        expect(lines('plain@x')).toEqual(['Offline']);
        // No address and no "Subscriber" words anywhere under a name.
        expect([...off.querySelectorAll('.l2')].some((l) => /@|Subscriber/.test(l.textContent ?? ''))).toBe(false);
    });

    // The user, 2026-11-24: a MUC/Sub room's Offline section listed bare
    // addresses, "I surely know who bmt@another.im is". The roster's name
    // comes first, before the room nick; then the nick; then libtacky's
    // `name` (XEP-0172 / vCard); the address only after, in the tooltip.
    it('names an absent member by the roster first, then the room nick, then their own name, the address in the tooltip; the find field finds the roster name', async () => {
        const people = [
            occ('ann', { role: 'moderator', affiliation: 'owner', jid: ACC }),
            away('bmt', { jid: 'named@x', key: 'named@x', subscribed: true }),
            away('heltaskelta', { jid: 'helta@x', key: 'helta@x', subscribed: true }),
            away('', { jid: 'pep@x', key: 'pep@x', subscribed: true, name: 'Masha' }),
            away('', { jid: 'bare@x', key: 'bare@x', subscribed: true }),
        ];
        const { el, root } = await booted(people);
        const off = root.querySelector('[data-section=offline]')!;
        const row = (key: string) => off.querySelector(`[data-key="${key}"]`)!;
        const name = (key: string) => row(key).querySelector('strong')!.textContent;
        const address = (key: string) => row(key).querySelector('.open')!.getAttribute('title');
        expect([name('named@x'), address('named@x')]).toEqual(['Named Person', 'named@x']);
        expect([name('helta@x'), address('helta@x')]).toEqual(['heltaskelta', 'helta@x']);
        expect([name('pep@x'), address('pep@x')]).toEqual(['Masha', 'pep@x']);
        expect([name('bare@x'), address('bare@x')]).toEqual(['bare@x', 'bare@x']);
        (el as unknown as { filter: string }).filter = 'person';
        await el.updateComplete;
        const found = [...root.querySelectorAll('[data-section=offline] [data-key]')].map((r) => r.getAttribute('data-key'));
        expect(found).toEqual(['named@x']);
    });

    // The same pane's people here: their own words under the name, else
    // their show in a word; the address in the tooltip, never a line.
    it('says under each online row their status text, else Online, Away, Extended away or Busy', async () => {
        const people = [
            occ('ann', { role: 'moderator', affiliation: 'owner', jid: ACC }),
            occ('bo', { jid: 'bo@x', status: 'On the bus' }),
            occ('cy', { jid: 'cy@x', show: 'away' }),
            occ('di', { jid: 'di@x', show: 'xa' }),
            occ('ed', { jid: 'ed@x', show: 'dnd' }),
            occ('fi', { show: 'chat' }),
        ];
        const { root } = await booted(people);
        const line = (nick: string) => [...root.querySelectorAll(`[data-nick="${nick}"] .l2`)].map((l) => l.textContent);
        expect(line('bo')).toEqual(['On the bus']);
        expect(line('cy')).toEqual(['Away']);
        expect(line('di')).toEqual(['Extended away']);
        expect(line('ed')).toEqual(['Busy']);
        expect(line('fi')).toEqual(['Online']);
        expect(root.querySelector('[data-nick="bo"] .open')!.getAttribute('title')).toBe('bo@x');
        expect(root.querySelector('[data-nick="fi"] .open')!.getAttribute('title')).toBeNull();
        // The participant's mark stays after the name.
        expect(root.querySelector('[data-nick="bo"] .rank svg')!.getAttribute('data-icon')).toBe('person');
    });

    // Issue #254 K137: the title said 10 over 11 rows -- one known only from
    // their messages was listed under Offline and not counted. The title
    // counts the rows the pane lists: its sections' own counts added up.
    it('counts in the title the rows it lists, online or not, one known only from their messages too; each heading its own', async () => {
        const people = [
            occ('ann', { role: 'moderator', affiliation: 'owner', jid: ACC }),
            occ('bo', { jid: 'bo@x' }),
            away('cy', { affiliation: 'member', jid: 'cy@x', key: 'cy@x' }),
            away('di', { key: 'nick:di', subscribed: true }),
            away('lena', { key: 'nick:lena', sender: true }),
        ];
        const { el, root } = await booted(people);
        const title = () => (root.querySelector('aim-sheet') as unknown as { count: number | null }).count;
        const rows = (section = '') => root.querySelectorAll(`.members [data-section${section ? `=${section}` : ''}] :is([data-key], [data-nick])`).length;
        const heads = () => [...root.querySelectorAll('.members [data-section]')].map((x) => [x.getAttribute('data-section'), Number(x.querySelector('.sec .n')!.textContent)]);
        expect(rows()).toBe(5);
        expect(title()).toBe(5);
        expect(heads()).toEqual([
            ['moderator', 1],
            ['participant', 1],
            ['offline', 3],
        ]);
        for (const [section, n] of heads()) expect(rows(String(section))).toBe(n);
        // The one who only wrote here keeps their row, and its menu with it.
        expect(root.querySelector('[data-key="nick:lena"]')).not.toBeNull();
        // The find field hides rows, not the title's count; its own counter is of the same rows.
        (el as unknown as { searching: boolean }).searching = true;
        (el as unknown as { filter: string }).filter = 'cy';
        await el.updateComplete;
        expect(root.querySelector('.filter .count')!.textContent).toBe('1 of 5');
        expect(title()).toBe(5);
    });

    it('counts the ignored under their own heading, not in the title', async () => {
        const people = [occ('ann', { role: 'moderator', affiliation: 'owner', jid: ACC }), occ('bo', { jid: 'bo@x' }), away('lena', { key: 'nick:lena', jid: 'lena@x', sender: true })];
        const { store, el, root, transport } = await booted(people);
        void store;
        transport.event('blocking', 'Changed', { acc: ACC, list: ['bo@x'] });
        await flush();
        await el.updateComplete;
        const n = (section: string) => Number(root.querySelector(`.members [data-section=${section}] .sec .n`)!.textContent);
        expect((root.querySelector('aim-sheet') as unknown as { count: number | null }).count).toBe(2);
        expect(n('moderator') + n('offline')).toBe(2);
        expect(n('ignored')).toBe(1);
    });

    it('keeps the find field behind the search button: out and focused on a tap, Esc clears it, then puts it away; the button again closes it and clears it', async () => {
        const people = [occ('ann', { role: 'moderator', jid: ACC }), occ('reed', { jid: 'reed@x' }), occ('mira', { jid: 'mira@x' })];
        const { el, root } = await mounted(people, { page: true });
        const button = root.querySelector<HTMLButtonElement>('aim-sheet > .find-toggle')!;
        expect(button.getAttribute('slot')).toBe('header');
        expect(button.getAttribute('aria-label')).toBe('Find someone');
        expect(button.getAttribute('aria-expanded')).toBe('false');
        expect(root.querySelector('#occupant-filter')).toBeNull();
        button.click();
        await el.updateComplete;
        await el.updateComplete;
        const input = root.querySelector<HTMLInputElement>('#occupant-filter')!;
        expect(button.getAttribute('aria-expanded')).toBe('true');
        expect(root.activeElement).toBe(input);
        input.value = 're';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect(root.querySelector('.filter .count')!.textContent).toBe('1 of 3');
        // Esc with words in it clears them and keeps the field.
        const esc = () => {
            const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true, cancelable: true });
            root.querySelector('#occupant-filter')!.dispatchEvent(e);
            return e;
        };
        expect(esc().defaultPrevented).toBe(true);
        await el.updateComplete;
        expect(root.querySelector<HTMLInputElement>('#occupant-filter')!.value).toBe('');
        // Esc on the empty field puts it away; the focus goes back to the button.
        esc();
        await el.updateComplete;
        await el.updateComplete;
        expect(root.querySelector('#occupant-filter')).toBeNull();
        expect(root.activeElement).toBe(button);
        // Out again with a filter, then the button: away, and the filter gone.
        button.click();
        await el.updateComplete;
        const again = root.querySelector<HTMLInputElement>('#occupant-filter')!;
        again.value = 'mira';
        again.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect(root.querySelectorAll('.occupant')).toHaveLength(1);
        button.click();
        await el.updateComplete;
        expect(root.querySelector('#occupant-filter')).toBeNull();
        expect(root.querySelectorAll('.occupant')).toHaveLength(3);
    });

    it("titles the page by the room's own name when the list has no row for it, and draws our row with our own picture (issues #250, #261)", async () => {
        const { transport, store, el } = await mounted(PEOPLE, { page: true });
        expect(store.state.chats.some((c) => c.jid === ROOM)).toBe(false);
        const face = (nick: string) => el.shadowRoot!.querySelector<HTMLElement & { jid: string }>(`[data-nick=${nick}] aim-avatar`)!.jid;
        expect(face('ann')).toBe(ACC);
        expect(face('reed')).toBe(`${ROOM}/reed`);
        el.people = false;
        transport.answer('muc', 'room_info', { fetched: true, features: [], name: 'Ducks' });
        await flush();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.room-name')!.textContent).toBe('Ducks');
        transport.event('muc', 'RoomInfo', { acc: ACC, jid: ROOM, info: { fetched: true, name: 'Geese' } });
        await flush();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.room-name')!.textContent).toBe('Geese');
    });

    it("keeps Hats… on an owner's room menu where the room has no hats, inactive and saying so; none for someone who is no owner or admin", async () => {
        const owner = [occ('ann', { role: 'moderator', affiliation: 'owner', jid: ACC })];
        const { transport, store, roomMenu } = await mounted(owner);
        roomMenu();
        transport.answer('muc', 'room_info', { fetched: true, features: [] });
        await flush();
        const hats = roomMenu().items.find((i) => i.label === 'Hats…')!;
        expect(hats).toMatchObject({ inactive: true, subtitle: 'This room has no hats' });
        hats.run();
        expect(store.ui.state.sheets.some((s) => s.kind === 'room-hats')).toBe(false);
        expect(roomMenu().items.map((i) => i.label)).toContain('Manage members…');
        document.body.innerHTML = '';
        const plain = await mounted([occ('ann', { role: 'participant', affiliation: 'member', jid: ACC })]);
        const labels = plain.roomMenu().items.map((i) => i.label);
        expect(labels).not.toContain('Hats…');
        expect(labels).not.toContain('Manage members…');
    });
});

// Issue #253 K13: the Mute tile said "Mute" over a room the user had muted.
describe("the head's Mute tile", () => {
    it('says Unmute for a room the user silenced and unmutes at once, Mute… for one at its default', async () => {
        const { store, el, root, transport } = await mounted(PEOPLE);
        const tile = () => root.querySelector<HTMLButtonElement>('.tiles .tile:nth-child(3)')!;
        store.state.chats = [{ jid: ROOM, name: 'tacky', groupchat: true, muted: true, notify: 'none', muted_until: '', autojoin: true, unread: 0, unread_mentions: 0, approved: true, groups: [], last_activity: 1 } as never];
        el.requestUpdate();
        await el.updateComplete;
        expect(tile().textContent!.trim()).toBe('Unmute');
        tile().click();
        await flush();
        expect(transport.calls('chats', 'unmute').map(([a]) => a.jid)).toEqual([ROOM]);
        expect(store.ui.state.sheets.some((s) => s.kind === 'mute-chat')).toBe(false);
        store.state.chats = [{ jid: ROOM, name: 'tacky', groupchat: true, muted: true, notify: 'mentions', autojoin: true, unread: 0, unread_mentions: 0, approved: true, groups: [], last_activity: 1 } as never];
        el.requestUpdate();
        await el.updateComplete;
        expect(tile().textContent!.trim()).toBe('Mute');
        tile().click();
        expect(store.ui.state.sheets.find((s) => s.kind === 'mute-chat')).toBeTruthy();
    });
});

describe('a member row', () => {
    it('is a button opening their menu, from the keyboard too; our own row with nothing to offer is not', async () => {
        const people = [occ('ann', { jid: ACC }), occ('reed', { jid: 'reed@x' })];
        const { store, root } = await mounted(people, { page: true });
        const open = root.querySelector<HTMLButtonElement>('.occupant[data-nick=reed] > button.open')!;
        expect(open).not.toBeNull();
        expect(open.getAttribute('aria-haspopup')).toBe('menu');
        expect(root.querySelector('.occupant[data-nick=ann] > button.open')).toBeNull();
        // A key's click (detail 0) lands the menu under the row, not at the window's corner.
        open.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, detail: 0 }));
        expect(store.ui.state.menu?.title).toBe('reed');
    });
});

// Issue #249 K151: the find field's "{n} of {total}" lay under the field's own clear button ("10 of").
describe("the members find field's counter", () => {
    it('keeps the end of the field free for the counter while it shows, so the clear button sits before it', () => {
        const css = ((customElements.get('aim-muc-details') as unknown as { elementStyles: Array<{ cssText: string }> }).elementStyles)
            .map((x) => x.cssText)
            .join('\n')
            .replace(/\s+/g, ' ');
        const rule = /\.filter:has\(\.count\) input \{([^}]*)\}/.exec(css);
        expect(rule).not.toBeNull();
        const pad = Number(/padding-right: (\d+)px/.exec(rule![1]!)?.[1] ?? 0);
        // The counter is set 10px from the end; "999 of 999" in the small type is under 60px.
        expect(pad).toBeGreaterThanOrEqual(70);
    });
});

describe('a big room in the members pane (2026-12-17)', () => {
    it('draws the first MEMBERS_FIRST people, the counts of all, and a mark that draws more when it comes into sight', async () => {
        const many = Array.from({ length: 500 }, (_, i) => occ(`user${String(i).padStart(3, '0')}`));
        const { root, el } = await mounted([occ('ann', { jid: ACC }), ...many], { page: true });
        const rows = () => root.querySelectorAll('.members [data-section] :is([data-key], [data-nick])').length;
        expect(rows()).toBe(MEMBERS_FIRST);
        expect(Number(root.querySelector('.members [data-section] .sec .n')!.textContent)).toBe(501);
        expect(root.querySelector('[data-testid=members-more]')).not.toBeNull();
        // The mark in sight: the next share drawn.
        (el as unknown as { drawn: number }).drawn += MEMBERS_FIRST;
        await el.updateComplete;
        expect(rows()).toBe(2 * MEMBERS_FIRST);
    });
});

describe("the room's description (issue #321)", () => {
    const told = async (description: string, more: Record<string, unknown> = {}) => {
        const m = await mounted(PEOPLE);
        const say = async (d: string) => {
            m.transport.event('muc', 'RoomInfo', { acc: ACC, jid: ROOM, info: { fetched: true, description: d, ...more } as JsonValue });
            await flush();
            await m.el.updateComplete;
        };
        await say(description);
        return { ...m, say, text: () => m.root.querySelector('.about-room .description')?.textContent };
    };

    it('stands under the subject, from room_info and from RoomInfo after it', async () => {
        const { transport, el, root } = await mounted(PEOPLE);
        expect(root.querySelector('.about-room')).toBeNull();
        transport.answer('muc', 'room_info', { fetched: true, description: 'All about ripe kiwis' });
        await flush();
        await el.updateComplete;
        const field = root.querySelector('.about-room')!;
        expect(field.querySelector('.lb')!.textContent).toBe('Description');
        expect(field.querySelector('.description')!.textContent).toBe('All about ripe kiwis');
        expect(field.previousElementSibling!.querySelector('.subject')!.textContent).toBe('Stage 5');
        expect(field.querySelector('button')).toBeNull();
    });

    it('is left out where it is empty or repeats the subject or the name', async () => {
        const { say, text } = await told('  \n ', { name: 'Kiwi club' });
        expect(text()).toBeUndefined();
        await say(' stage  5\n');
        expect(text()).toBeUndefined();
        await say('Kiwi Club');
        expect(text()).toBeUndefined();
        await say('Stage 5 and more');
        expect(text()).toBe('Stage 5 and more');
    });

    it('is a stranger\'s text: no markup, no bidi overrides, no wall of empty lines, an end', async () => {
        const { root, say, text } = await told('<b>one</b> \u202Etwo\r\n\n\n\n\nthree\u0007');
        expect(text()).toBe('<b>one</b> two\n\nthree');
        expect(root.querySelector('.description b')).toBeNull();
        await say('x'.repeat(50_000));
        expect(text()).toHaveLength(4000);
        expect(text()!.endsWith('…')).toBe(true);
    });

    it('is folded when long until Show more; a new one starts folded', async () => {
        const { el, root, say } = await told('word '.repeat(100));
        const more = () => root.querySelector<HTMLButtonElement>('.description-more');
        const folded = () => root.querySelector('.description')!.classList.contains('description--folded');
        expect([folded(), more()?.textContent]).toEqual([true, 'Show more']);
        more()!.click();
        await el.updateComplete;
        expect([folded(), more()]).toEqual([false, null]);
        await say('1\n2\n3\n4\n5');
        expect([folded(), !!more()]).toEqual([true, true]);
    });
});
