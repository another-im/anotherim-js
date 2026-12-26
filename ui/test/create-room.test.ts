// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import type { WireForm } from '../src/state/forms.js';
import { RoomCreator, createAnswers, expectTypedJoin, type CreatorOptions, localFromName, mucService, randomLocal, validLocal, watchCreatedRooms } from '../src/state/create-room.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';
import { mockRig } from './mock-cov-helpers.js';

/*
 * New private group and New public channel (the pencil's menu): the room
 * made by joining it, configured only when the join created it (status
 * 201, `muc <RoomCreated>`), its settings the kind's in the server's own
 * form, MucSub where the service speaks it; and any other room a join of
 * ours created unlocked as an instant room (#9 C35).
 */

const ACC = 'ann@another.im';
const SERVICE = 'conference.another.im';
const ROOMCONFIG = 'http://jabber.org/protocol/muc#roomconfig';

/** ejabberd 26.09's owner form for a fresh room, as far as the creator reads it. */
function ejabberd(): WireForm {
    return {
        type: 'form',
        fields: [
            { var: 'FORM_TYPE', type: 'hidden', value: [ROOMCONFIG] },
            { var: 'muc#roomconfig_roomname', type: 'text-single', value: [] },
            { var: 'muc#roomconfig_roomdesc', type: 'text-single', value: [] },
            { var: 'muc#roomconfig_persistentroom', type: 'boolean', value: ['0'] },
            { var: 'muc#roomconfig_publicroom', type: 'boolean', value: ['1'] },
            { var: 'public_list', type: 'boolean', value: ['1'] },
            { var: 'muc#roomconfig_passwordprotectedroom', type: 'boolean', value: ['0'] },
            {
                var: 'muc#roomconfig_whois',
                type: 'list-single',
                value: ['moderators'],
                options: [
                    { value: 'moderators', label: 'moderators only' },
                    { value: 'anyone', label: 'anyone' },
                ],
            },
            { var: 'muc#roomconfig_membersonly', type: 'boolean', value: ['0'] },
            { var: 'muc#roomconfig_allow_subscription', type: 'boolean', value: ['0'] },
            { var: 'muc#roomconfig_mam', type: 'boolean', value: ['0'] },
        ],
    };
}

/** Prosody 13's: its own archive switch, no MucSub, whois with the same options. */
function prosody(): WireForm {
    return {
        type: 'form',
        fields: [
            { var: 'FORM_TYPE', type: 'hidden', value: [ROOMCONFIG] },
            { var: 'muc#roomconfig_roomname', type: 'text-single', value: [] },
            { var: 'muc#roomconfig_persistentroom', type: 'boolean', value: ['0'] },
            { var: 'muc#roomconfig_publicroom', type: 'boolean', value: ['1'] },
            { var: 'muc#roomconfig_membersonly', type: 'boolean', value: ['0'] },
            { var: 'muc#roomconfig_whois', type: 'list-single', value: ['moderators'], options: [{ value: 'moderators', label: '' }, { value: 'anyone', label: '' }] },
            { var: 'muc#roomconfig_enablearchiving', type: 'boolean', value: ['0'] },
        ],
    };
}

describe('createAnswers', () => {
    it('makes a private group members-only, non-anonymous, unlisted, kept, archived and open to MucSub', () => {
        const a = createAnswers(ejabberd(), 'private', ' Family ');
        expect(a['muc#roomconfig_roomname']).toEqual(['Family']);
        expect(a['muc#roomconfig_membersonly']).toEqual(['1']);
        expect(a['muc#roomconfig_whois']).toEqual(['anyone']);
        expect(a['muc#roomconfig_publicroom']).toEqual(['0']);
        expect(a['muc#roomconfig_persistentroom']).toEqual(['1']);
        expect(a['muc#roomconfig_mam']).toEqual(['1']);
        expect(a['muc#roomconfig_allow_subscription']).toEqual(['1']);
        // The server's own fields stay as it sent them.
        expect(a['public_list']).toEqual(['1']);
        expect(a['FORM_TYPE']).toEqual([ROOMCONFIG]);
    });

    it('makes a public channel listed, open and semi-anonymous, with its description', () => {
        const a = createAnswers(ejabberd(), 'channel', 'Tcl 9', 'All things Tcl');
        expect(a['muc#roomconfig_publicroom']).toEqual(['1']);
        expect(a['muc#roomconfig_membersonly']).toEqual(['0']);
        expect(a['muc#roomconfig_whois']).toEqual(['moderators']);
        expect(a['muc#roomconfig_roomdesc']).toEqual(['All things Tcl']);
        expect(a['muc#roomconfig_allow_subscription']).toEqual(['1']);
    });

    it("adds nothing Prosody's form lacks and takes its archive switch", () => {
        const a = createAnswers(prosody(), 'private', '');
        expect(a['muc#roomconfig_enablearchiving']).toEqual(['1']);
        expect(a['muc#roomconfig_membersonly']).toEqual(['1']);
        expect(a['muc#roomconfig_whois']).toEqual(['anyone']);
        expect(a['muc#roomconfig_publicroom']).toEqual(['0']);
        expect(a['muc#roomconfig_roomname']).toEqual([]);
        expect('muc#roomconfig_allow_subscription' in a).toBe(false);
        expect('muc#roomconfig_mam' in a).toBe(false);
    });

    it('sets a pick only to an option the form offers', () => {
        const f = ejabberd();
        f.fields.find((x) => x.var === 'muc#roomconfig_whois')!.options = [{ value: 'moderators', label: '' }];
        expect(createAnswers(f, 'private', '')['muc#roomconfig_whois']).toEqual(['moderators']);
    });
});

describe('room addresses', () => {
    it('suggests one from a name and refuses what a JID cannot carry', () => {
        expect(localFromName('Tcl 9 & friends!')).toBe('tcl-9-friends');
        expect(localFromName('  Ühine köök ')).toBe('uhine-kook');
        expect(localFromName('Пикник')).toBe('пикник');
        expect(validLocal('tcl-9')).toBe(true);
        for (const bad of ['', 'a b', 'a@b', 'a/b', "it's", ' x', 'x'.repeat(65)]) expect(validLocal(bad)).toBe(false);
        const r = randomLocal();
        expect(r).toMatch(/^[a-z0-9]{10}$/);
        expect(randomLocal()).not.toBe(r);
    });

    it('draws each character of a random address evenly: a byte that would favour a-d is drawn again', () => {
        const spy = vi.spyOn(crypto, 'getRandomValues');
        let call = 0;
        spy.mockImplementation(<T extends ArrayBufferView | null>(a: T): T => {
            const bytes = a as unknown as Uint8Array;
            bytes.fill(call++ === 0 ? 255 : 36 + 1);
            return a;
        });
        try {
            expect(randomLocal()).toBe('bbbbbbbbbb');
        } finally {
            spy.mockRestore();
        }
    });

    it("finds the account's MUC service among its server's, and guesses conference.<domain> otherwise", async () => {
        const { transport, backend } = await fakeBackend();
        const found = mucService(backend, ACC);
        transport.answer('search', 'services', [
            { jid: 'people.another.im', identities: [{ category: 'directory', type: 'user' }], features: [] },
            { jid: 'telegram.example.org', identities: [{ category: 'conference', type: 'text' }], features: [] },
            { jid: 'rooms.another.im', identities: [{ category: 'conference', type: 'text' }], features: ['http://jabber.org/protocol/muc'] },
        ]);
        expect(await found).toBe('rooms.another.im');
        const guessed = mucService(backend, ACC);
        transport.fail('search', 'services', 'not connected');
        expect(await guessed).toBe(SERVICE);
    });
});

/** Answer each step of a creation in turn, as the server would. */
async function step(transport: FakeTransport, module: string, method: string, value: JsonValue) {
    await flush();
    transport.answer(module, method, value);
    await flush();
}

const SERVICES: JsonValue = [{ jid: SERVICE, identities: [{ category: 'conference', type: 'text' }], features: ['http://jabber.org/protocol/muc'] }];

describe('RoomCreator', () => {
    async function upToJoin(kind: 'private' | 'channel', extra: Partial<Parameters<RoomCreator['create']>[0]> = {}, opts: CreatorOptions = {}) {
        const { transport, backend } = await fakeBackend();
        const c = new RoomCreator(backend, { omemoStepMs: 1, ...opts });
        const phases: string[] = [];
        c.subscribe((s) => phases.push(s.phase));
        const done = c.create({ acc: ACC, kind, name: 'Tcl 9', local: 'tcl9', ...extra });
        await step(transport, 'search', 'services', SERVICES);
        // Nothing there yet: disco#info of the address is refused.
        await flush();
        transport.fail('disco', 'info', 'item-not-found');
        await step(transport, 'bookmarks', 'default_nick', 'ann');
        return { transport, backend, c, done, phases };
    }

    it('makes a public channel: joined, the 201 heard, configured, bookmarked, subscribed', async () => {
        const { transport, done, phases } = await upToJoin('channel', { description: 'Tcl and friends' });
        const room = `tcl9@${SERVICE}`;
        expect(transport.calls('muc', 'join').at(-1)![0]).toEqual({ acc: ACC, jid: room, nick: 'ann' });
        transport.answer('muc', 'join', { jid: room, nick: 'ann' });
        // libtacky's <RoomCreated> comes after the join's answer, before the next request's.
        await flush();
        transport.event('muc', 'RoomCreated', { acc: ACC, jid: room });
        await step(transport, 'muc', 'is_joined', true);
        await step(transport, 'muc', 'get_config', ejabberd() as unknown as JsonValue);
        const sent = transport.calls('muc', 'set_config').at(-1)![0] as unknown as { form: WireForm };
        const value = (v: string) => sent.form.fields.find((f) => f.var === v)?.value;
        expect(sent.form.type).toBe('submit');
        expect(value('muc#roomconfig_publicroom')).toEqual(['1']);
        expect(value('muc#roomconfig_whois')).toEqual(['moderators']);
        expect(value('muc#roomconfig_roomdesc')).toEqual(['Tcl and friends']);
        expect(value('muc#roomconfig_allow_subscription')).toEqual(['1']);
        await step(transport, 'muc', 'set_config', '');
        expect(transport.calls('bookmarks', 'item').at(-1)![0]).toEqual({ acc: ACC, jid: room, name: 'Tcl 9', nick: 'ann', autojoin: 1 });
        await step(transport, 'bookmarks', 'item', '');
        expect(transport.calls('mucsub', 'supported').at(-1)![0]).toEqual({ acc: ACC, jid: room });
        await step(transport, 'mucsub', 'supported', true);
        expect(transport.calls('mucsub', 'subscribe').at(-1)![0]).toEqual({ acc: ACC, jid: room, nick: 'ann' });
        await step(transport, 'mucsub', 'subscribe', '');
        const s = await done;
        expect(s).toMatchObject({ phase: 'done', room, subscribed: true, error: '' });
        // A channel has no members to add and no OMEMO.
        expect(transport.calls('muc', 'affiliation')).toEqual([]);
        expect(transport.calls('omemo', 'set_enabled')).toEqual([]);
        expect(transport.calls('muc', 'create_instant')).toEqual([]);
        expect(phases[0]).toBe('working');
    });

    it.each([
        ["Bad value of attribute 'to' in tag <presence/> qualified by namespace 'jabber:client'", undefined],
        ['Недопустимый адрес', { condition: 'jid-malformed', type: 'modify' }],
    ] as const)("joins under the profile nick without the characters the server refused, and says so (%s)", async (words, detail) => {
        const { transport, backend } = await fakeBackend();
        const c = new RoomCreator(backend, { omemoStepMs: 1 });
        const done = c.create({ acc: ACC, kind: 'channel', name: 'Tcl 9', local: 'tcl9' });
        await step(transport, 'search', 'services', SERVICES);
        await flush();
        transport.fail('disco', 'info', 'item-not-found');
        await step(transport, 'bookmarks', 'default_nick', '🍄 ann');
        const room = `tcl9@${SERVICE}`;
        expect(transport.calls('muc', 'join').at(-1)![0]).toEqual({ acc: ACC, jid: room, nick: '🍄 ann' });
        transport.fail('muc', 'join', words, detail && { ...detail });
        await flush();
        expect(transport.calls('muc', 'join').at(-1)![0]).toEqual({ acc: ACC, jid: room, nick: 'ann' });
        transport.answer('muc', 'join', { jid: room, nick: 'ann' });
        await flush();
        transport.event('muc', 'RoomCreated', { acc: ACC, jid: room });
        await step(transport, 'muc', 'is_joined', true);
        await step(transport, 'muc', 'get_config', ejabberd() as unknown as JsonValue);
        await step(transport, 'muc', 'set_config', '');
        expect(transport.calls('bookmarks', 'item').at(-1)![0]).toMatchObject({ jid: room, nick: 'ann' });
        await step(transport, 'bookmarks', 'item', '');
        await step(transport, 'mucsub', 'supported', false);
        expect(await done).toMatchObject({ phase: 'done', room, nickNote: "This server doesn't accept 🍄 in a nickname: joining as ann." });
    });

    /** A private group up to its configuration taken, the room's address handed back. */
    async function privateConfigured(form: WireForm, members: string[] = [], opts: CreatorOptions = {}) {
        const up = await upToJoin('private', { local: 'ignored', name: '', members }, opts);
        const { transport } = up;
        const room = String(transport.calls('muc', 'join').at(-1)![0].jid);
        transport.answer('muc', 'join', { jid: room, nick: 'ann' });
        await flush();
        transport.event('muc', 'RoomCreated', { acc: ACC, jid: room });
        await step(transport, 'muc', 'is_joined', true);
        await step(transport, 'muc', 'get_config', form as unknown as JsonValue);
        await step(transport, 'muc', 'set_config', '');
        return { ...up, room };
    }

    it('makes a private group at a random address: members made members, OMEMO on and confirmed before the bookmark, then the invitations', async () => {
        const { transport, done, room } = await privateConfigured(prosody(), ['Mira@example.org', 'pavel@another.im', 'mira@example.org']);
        expect(room).toMatch(new RegExp(`^[a-z0-9]{10}@${SERVICE.replace(/\./g, '\\.')}$`));
        const sent = transport.calls('muc', 'set_config').at(-1)![0] as unknown as { form: WireForm };
        expect(sent.form.fields.find((f) => f.var === 'muc#roomconfig_membersonly')?.value).toEqual(['1']);
        expect(sent.form.fields.find((f) => f.var === 'muc#roomconfig_whois')?.value).toEqual(['anyone']);
        transport.answer('muc', 'affiliation', '');
        await flush();
        transport.fail('muc', 'affiliation', 'not-allowed');
        await flush();
        expect(transport.calls('muc', 'affiliation').map(([a]) => a.target)).toEqual(['mira@example.org', 'pavel@another.im']);
        // The room has not said it is private yet (its disco#info asked again): asked again a moment later.
        await step(transport, 'omemo', 'room_status', { eligible: false, enabled: false });
        expect(transport.calls('omemo', 'set_enabled')).toEqual([]);
        await new Promise((r) => setTimeout(r, 5));
        await step(transport, 'omemo', 'room_status', { eligible: true, enabled: false });
        expect(transport.calls('omemo', 'set_enabled').at(-1)![0]).toEqual({ acc: ACC, jid: room, value: 1 });
        expect(transport.calls('bookmarks', 'item')).toEqual([]);
        await step(transport, 'omemo', 'set_enabled', true);
        await step(transport, 'omemo', 'room_status', { eligible: true, enabled: true });
        await step(transport, 'bookmarks', 'item', '');
        await step(transport, 'mucsub', 'supported', false);
        expect(transport.calls('mucsub', 'subscribe')).toEqual([]);
        const s = await done;
        // One invitation each: direct (XEP-0249), or through the room instead
        // for the one it would not make a member, so the room can still let them in.
        expect(transport.calls('muc', 'direct_invite').map(([a]) => a)).toEqual([{ acc: ACC, jid: room, to: 'mira@example.org' }]);
        expect(transport.calls('muc', 'invite').map(([a]) => a.to)).toEqual(['pavel@another.im']);
        expect(s).toMatchObject({ phase: 'done', subscribed: false, unencrypted: '', refused: [{ jid: 'pavel@another.im', message: 'Not allowed' }] });
    });

    it('is not subscribed while its bookmark cannot be written, which is tried twice (libtacky 1.5)', async () => {
        for (const second of [false, true]) {
            const { transport, done } = await privateConfigured(prosody(), [], { omemoWaitMs: 0 });
            await step(transport, 'omemo', 'room_status', { eligible: true, enabled: true });
            transport.fail('bookmarks', 'item', 'internal-server-error');
            await flush();
            expect(transport.calls('bookmarks', 'item')).toHaveLength(2);
            if (second) {
                await step(transport, 'bookmarks', 'item', '');
                await step(transport, 'mucsub', 'supported', true);
                await step(transport, 'mucsub', 'subscribe', '');
            } else {
                transport.fail('bookmarks', 'item', 'internal-server-error');
                await flush();
            }
            expect(await done).toMatchObject({ phase: 'done', subscribed: second });
            expect(transport.calls('mucsub', 'subscribe')).toHaveLength(second ? 1 : 0);
        }
    });

    it("says a private group is not encrypted when the room never allows OMEMO in time, or refuses it", async () => {
        const late = await privateConfigured(prosody(), [], { omemoWaitMs: 0 });
        await step(late.transport, 'omemo', 'room_status', { eligible: false, enabled: false });
        await step(late.transport, 'bookmarks', 'item', '');
        await step(late.transport, 'mucsub', 'supported', false);
        expect((await late.done).unencrypted).toBe('This group is not end-to-end encrypted yet: the room did not allow it in time.');

        const refused = await privateConfigured(prosody(), [], { omemoWaitMs: 0 });
        await step(refused.transport, 'omemo', 'room_status', { eligible: true, enabled: false });
        refused.transport.fail('omemo', 'set_enabled', 'room not eligible: anonymous');
        await flush();
        await step(refused.transport, 'omemo', 'room_status', { eligible: true, enabled: false });
        await step(refused.transport, 'bookmarks', 'item', '');
        await step(refused.transport, 'mucsub', 'supported', false);
        expect((await refused.done).unencrypted).toBe('This group is not end-to-end encrypted: room not eligible: anonymous');
    });

    it("says a private group is not encrypted when the server's form cannot make it members-only and non-anonymous", async () => {
        const f = prosody();
        f.fields = f.fields.filter((x) => x.var !== 'muc#roomconfig_whois');
        const { transport, done } = await privateConfigured(f);
        await step(transport, 'bookmarks', 'item', '');
        await step(transport, 'mucsub', 'supported', false);
        expect((await done).unencrypted).toBe('The server refused the settings encryption needs, so this group is not end-to-end encrypted.');
        expect(transport.calls('omemo', 'room_status')).toEqual([]);
    });

    it('passes over a random address someone has for another, not asking the user', async () => {
        const { transport, backend } = await fakeBackend();
        const c = new RoomCreator(backend);
        const done = c.create({ acc: ACC, kind: 'private', name: '', members: [] });
        await step(transport, 'search', 'services', SERVICES);
        await step(transport, 'disco', 'info', { identities: [{ category: 'conference', type: 'text' }], features: [] });
        transport.fail('disco', 'info', 'item-not-found');
        await flush();
        const asked = transport.calls('disco', 'info').map(([a]) => a.jid);
        expect(asked).toHaveLength(2);
        expect(asked[0]).not.toBe(asked[1]);
        expect(c.state.phase).toBe('working');
        expect(transport.calls('bookmarks', 'default_nick')).toHaveLength(1);
        c.cancel();
        await step(transport, 'bookmarks', 'default_nick', 'ann');
        expect((await done).phase).toBe('cancelled');
        expect(transport.calls('muc', 'join')).toEqual([]);
    });

    it('stops when cancelled: a room it made is destroyed, nothing bookmarked', async () => {
        const { transport, done, c } = await upToJoin('channel');
        const room = `tcl9@${SERVICE}`;
        transport.answer('muc', 'join', { jid: room, nick: 'ann' });
        await flush();
        transport.event('muc', 'RoomCreated', { acc: ACC, jid: room });
        c.cancel();
        await step(transport, 'muc', 'is_joined', true);
        await step(transport, 'muc', 'destroy_room', '');
        expect((await done).phase).toBe('cancelled');
        expect(transport.calls('muc', 'destroy_room').map(([a]) => a)).toEqual([{ acc: ACC, jid: room }]);
        expect(transport.calls('muc', 'get_config')).toEqual([]);
        expect(transport.calls('bookmarks', 'item')).toEqual([]);
    });

    it('takes an address that answers disco#info as taken, and joins nothing', async () => {
        const { transport, backend } = await fakeBackend();
        const c = new RoomCreator(backend);
        const done = c.create({ acc: ACC, kind: 'channel', name: 'Pond', local: 'pond' });
        await step(transport, 'search', 'services', SERVICES);
        await step(transport, 'disco', 'info', { identities: [{ category: 'conference', type: 'text' }], features: [] });
        const s = await done;
        expect(s.phase).toBe('taken');
        expect(s.error).toBe(`pond@${SERVICE} exists already. Pick another address.`);
        expect(transport.calls('muc', 'join')).toEqual([]);
    });

    it('leaves a room the join did not create (no 201), configuring nothing', async () => {
        const { transport, done } = await upToJoin('channel');
        transport.answer('muc', 'join', { jid: `tcl9@${SERVICE}`, nick: 'ann' });
        await step(transport, 'muc', 'is_joined', true);
        const s = await done;
        expect(s.phase).toBe('taken');
        expect(transport.calls('muc', 'leave')).toEqual([[{ acc: ACC, jid: `tcl9@${SERVICE}` }, undefined]]);
        expect(transport.calls('muc', 'get_config')).toEqual([]);
        expect(transport.calls('bookmarks', 'item')).toEqual([]);
    });

    it("says the room's refusal of its settings, and destroys the room it made", async () => {
        const { transport, done } = await upToJoin('channel');
        const room = `tcl9@${SERVICE}`;
        transport.answer('muc', 'join', { jid: room, nick: 'ann' });
        await flush();
        transport.event('muc', 'RoomCreated', { acc: ACC, jid: room });
        await step(transport, 'muc', 'is_joined', true);
        await step(transport, 'muc', 'get_config', ejabberd() as unknown as JsonValue);
        transport.fail('muc', 'set_config', 'not-acceptable');
        await step(transport, 'muc', 'destroy_room', '');
        const s = await done;
        expect(s).toMatchObject({ phase: 'failed', error: 'Not accepted', room });
        // Not left: ejabberd does not lock a new room, and would keep it with its defaults.
        expect(transport.calls('muc', 'destroy_room').map(([a]) => a)).toEqual([{ acc: ACC, jid: room }]);
        expect(transport.calls('muc', 'leave')).toEqual([]);
        expect(transport.calls('bookmarks', 'item')).toEqual([]);
    });

    it("says a join's refusal", async () => {
        const { transport, done } = await upToJoin('channel');
        transport.fail('muc', 'join', 'forbidden');
        const s = await done;
        expect(s).toMatchObject({ phase: 'failed', error: 'Not allowed' });
        expect(transport.calls('muc', 'leave')).toEqual([]);
    });

    it('refuses an address a JID cannot carry before asking anything of the room', async () => {
        const { transport, backend } = await fakeBackend();
        const c = new RoomCreator(backend);
        const done = c.create({ acc: ACC, kind: 'channel', name: 'x', local: 'a b' });
        await step(transport, 'search', 'services', SERVICES);
        expect((await done).phase).toBe('failed');
        expect(transport.calls('disco', 'info')).toEqual([]);
    });
});

describe('watchCreatedRooms (#9 C35)', () => {
    it("unlocks a room the user made by joining a typed address, and leaves a rejoin's 201 and the creator's own alone", async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        watchCreatedRooms(store);
        watchCreatedRooms(store);
        // A bookmarked room made again by our autojoin: nobody asked for it.
        transport.event('muc', 'RoomCreated', { acc: ACC, jid: `gone@${SERVICE}` });
        await flush();
        expect(transport.calls('muc', 'create_instant')).toEqual([]);
        expectTypedJoin(ACC, `Typed@${SERVICE}`);
        transport.event('muc', 'RoomCreated', { acc: ACC, jid: `typed@${SERVICE}` });
        await flush();
        expect(transport.calls('muc', 'create_instant').map(([a]) => a)).toEqual([{ acc: ACC, jid: `typed@${SERVICE}` }]);
        // Once: a later 201 of the same room (made again) is not the typed join's.
        transport.event('muc', 'RoomCreated', { acc: ACC, jid: `typed@${SERVICE}` });
        await flush();
        expect(transport.calls('muc', 'create_instant')).toHaveLength(1);

        const c = new RoomCreator(backend);
        void c.create({ acc: ACC, kind: 'channel', name: 'Mine', local: 'mine' });
        await step(transport, 'search', 'services', SERVICES);
        await flush();
        transport.fail('disco', 'info', 'item-not-found');
        await step(transport, 'bookmarks', 'default_nick', 'ann');
        transport.answer('muc', 'join', { jid: `mine@${SERVICE}`, nick: 'ann' });
        await flush();
        transport.event('muc', 'RoomCreated', { acc: ACC, jid: `mine@${SERVICE}` });
        await flush();
        expect(transport.calls('muc', 'create_instant')).toHaveLength(1);
    });
});

describe('over the mock backend', () => {
    it('makes a channel the service did not have, and finds a listed one taken', async () => {
        const rig = await mockRig();
        try {
            const c = new RoomCreator(rig.backend);
            const made = c.create({ acc: ACC, kind: 'channel', name: 'Kohvik', local: 'kohvik', description: 'Coffee' });
            await rig.after(50);
            expect(await made).toMatchObject({ phase: 'done', room: `kohvik@${SERVICE}`, subscribed: true });
            expect(rig.seen('muc', 'RoomCreated')).toEqual([{ acc: ACC, jid: `kohvik@${SERVICE}` }]);
            const form = await rig.call<{ fields: Array<{ var: string; value: string[] }> }>('muc', 'get_config', { acc: ACC, jid: `kohvik@${SERVICE}` });
            const v = (name: string) => form.fields.find((f) => f.var === name)?.value;
            expect([v('muc#roomconfig_roomname'), v('muc#roomconfig_publicroom'), v('muc#roomconfig_whois'), v('muc#roomconfig_allow_subscription')]).toEqual([
                ['Kohvik'],
                ['1'],
                ['moderators'],
                ['1'],
            ]);
            const taken = new RoomCreator(rig.backend).create({ acc: ACC, kind: 'channel', name: 'Pond', local: 'pond' });
            await rig.after(50);
            expect((await taken).phase).toBe('taken');
        } finally {
            await rig.stop();
        }
    });
});
