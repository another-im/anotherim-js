// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import type { Occupant } from '../src/protocol/model.js';
import type { WireForm } from '../src/state/forms.js';
import { COMMON, RoomConfig, configChanged, configMissing, configSubmit, optionLabel, restShown, seedAnswers, splitConfig } from '../src/state/room-config.js';
import { Store } from '../src/state/store.js';
import type { AimMucDetails } from '../src/views/muc-details.js';
import type { AimRoomSettings } from '../src/views/sheets/room-settings.js';
import type { AimDataForm } from '../src/views/data-form.js';
import '../src/views/muc-details.js';
import '../src/views/sheets/room-settings.js';
import { fakeBackend, flush } from './fake-transport.js';
import { peopleAnswer } from './people-answer.js';

/*
 * Room settings (XEP-0045 §10.2): the owner form split into the app's own
 * rows and the rest, the answers written back into the server's form and
 * nothing else, the room's refusal shown where it was asked, and the entry
 * in the room's details only for its owner.
 */

const ACC = 'ann@another.im';
const ROOM = 'tacky@conference.another.im';
const ROOMCONFIG = 'http://jabber.org/protocol/muc#roomconfig';

/** An ejabberd-shaped owner form, a field of the server's own (`public_list`) and a fixed line among them. */
function form(): WireForm {
    return {
        type: 'form',
        title: 'Configuration of room tacky',
        fields: [
            { var: 'FORM_TYPE', type: 'hidden', value: [ROOMCONFIG] },
            { type: 'fixed', value: ['Room settings below'] },
            { var: 'muc#roomconfig_roomname', type: 'text-single', label: 'Room title', value: ['tacky'] },
            { var: 'muc#roomconfig_roomdesc', type: 'text-single', label: 'Room description', value: [] },
            { var: 'muc#roomconfig_persistentroom', type: 'boolean', label: 'Make room persistent', value: ['1'] },
            { var: 'muc#roomconfig_publicroom', type: 'boolean', label: 'Make room public searchable', value: ['1'] },
            { var: 'public_list', type: 'boolean', label: 'Make participants list public', value: ['1'] },
            {
                var: 'muc#roomconfig_whois',
                type: 'list-single',
                label: 'Present real Jabber IDs to',
                value: ['moderators'],
                options: [
                    { value: 'moderators', label: 'moderators only' },
                    { value: 'anyone', label: 'anyone' },
                ],
            },
            {
                var: 'muc#roomconfig_presencebroadcast',
                type: 'list-multi',
                label: 'Roles for which Presence is Broadcasted',
                value: ['moderator', 'participant'],
                options: [
                    { value: 'moderator', label: 'Moderator' },
                    { value: 'participant', label: 'Participant' },
                    { value: 'visitor', label: 'Visitor' },
                ],
            },
            { var: 'muc#roomconfig_membersonly', type: 'boolean', label: 'Make room members-only', value: ['0'] },
            { var: 'muc#roomconfig_moderatedroom', type: 'boolean', label: 'Make room moderated', value: ['true'] },
            { var: 'muc#roomconfig_changesubject', type: 'boolean', label: 'Allow users to change the subject', value: ['0'] },
            { var: 'muc#roomconfig_allowinvites', type: 'boolean', label: 'Allow users to send invites', value: ['0'] },
            { var: 'muc#roomconfig_voicerequestmininterval', type: 'text-single', label: 'Minimum interval', value: ['1800'] },
        ],
    };
}

afterEach(() => {
    document.body.innerHTML = '';
});

describe('the configuration form, split and answered', () => {
    it('draws the everyday fields as rows, in our order, and keeps the rest (hidden and unknown) for the data form', () => {
        const { common, rest } = splitConfig(form());
        expect(common.map((c) => c.var)).toEqual([
            'muc#roomconfig_roomname',
            'muc#roomconfig_roomdesc',
            'muc#roomconfig_membersonly',
            'muc#roomconfig_publicroom',
            'muc#roomconfig_persistentroom',
            'muc#roomconfig_moderatedroom',
            'muc#roomconfig_whois',
            'muc#roomconfig_allowinvites',
            'muc#roomconfig_changesubject',
        ]);
        expect(common.map((c) => c.spec.group)).toEqual(['about', 'about', 'access', 'access', 'access', 'inside', 'inside', 'inside', 'inside']);
        expect(rest!.fields.map((f) => f.var ?? f.type)).toEqual([
            'FORM_TYPE',
            'fixed',
            'public_list',
            'muc#roomconfig_presencebroadcast',
            'muc#roomconfig_voicerequestmininterval',
        ]);
        // The sheet draws the title, not the rest's renderer.
        expect(rest!.title).toBeUndefined();
        expect(restShown(rest)).toBe(true);
        expect(restShown({ fields: [{ var: 'FORM_TYPE', type: 'hidden', value: [ROOMCONFIG] }] })).toBe(false);
        expect(splitConfig(null)).toEqual({ common: [], rest: null });
    });

    it('takes a field first-class only in the type its row draws, and the older moderated spelling too', () => {
        const odd: WireForm = {
            fields: [
                { var: 'muc#roomconfig_membersonly', type: 'text-single', value: ['yes'] },
                { var: 'muc#roomconfig_moderated', type: 'boolean', value: ['1'] },
                { var: 'muc#roomconfig_maxusers', type: 'list-single', value: ['50'], options: [{ value: '50', label: '50' }] },
            ],
        };
        const { common, rest } = splitConfig(odd);
        expect(common.map((c) => c.var)).toEqual(['muc#roomconfig_maxusers', 'muc#roomconfig_moderated']);
        expect(rest!.fields.map((f) => f.var)).toEqual(['muc#roomconfig_membersonly']);
        expect(COMMON.find((s) => s.vars.includes('muc#roomconfig_moderated'))?.title).toBe('Moderated');
    });

    it('sends the server its own form back: every field with a var, hidden as it came, booleans as 1 or 0, nothing invented', () => {
        const wire = form();
        const answers = {
            ...seedAnswers(wire),
            'muc#roomconfig_membersonly': ['1'],
            'muc#roomconfig_roomname': ['Tacky HQ', 'ignored second value'],
            FORM_TYPE: ['tampered'],
            'made#up': ['x'],
        };
        const out = configSubmit(wire, answers);
        expect(out.type).toBe('submit');
        expect(out.fields.map((f) => f.var)).toEqual(wire.fields.filter((f) => f.var).map((f) => f.var));
        const by = Object.fromEntries(out.fields.map((f) => [f.var, f]));
        expect(by.FORM_TYPE).toEqual({ var: 'FORM_TYPE', type: 'hidden', value: [ROOMCONFIG] });
        expect(by['muc#roomconfig_membersonly']!.value).toEqual(['1']);
        expect(by['muc#roomconfig_moderatedroom']!.value).toEqual(['1']);
        expect(by['muc#roomconfig_roomname']!.value).toEqual(['Tacky HQ']);
        expect(by['muc#roomconfig_roomdesc']!.value).toEqual([]);
        expect(by['muc#roomconfig_presencebroadcast']!.value).toEqual(['moderator', 'participant']);
        expect(by['made#up']).toBeUndefined();
        // No labels or options go back: only var, type and value.
        expect(Object.keys(by['muc#roomconfig_whois']!).sort()).toEqual(['type', 'value', 'var']);
    });

    it('knows a change from the form as sent, and what is required and empty', () => {
        const wire = form();
        expect(configChanged(wire, seedAnswers(wire))).toBe(false);
        // 'true' and '1' are the same answer.
        expect(configChanged(wire, { ...seedAnswers(wire), 'muc#roomconfig_moderatedroom': ['1'] })).toBe(false);
        expect(configChanged(wire, { 'muc#roomconfig_membersonly': ['1'] })).toBe(true);
        expect(configChanged(null, {})).toBe(false);
        const req: WireForm = { fields: [{ var: 'x', type: 'text-single', label: 'Topic', required: true, value: [] }, { var: 'b', type: 'boolean', required: true, value: ['0'] }] };
        expect(configMissing(req, {})).toEqual(['Topic', 'b']);
        expect(configMissing(req, { x: ['yes'], b: ['1'] })).toEqual([]);
    });

    it('names the registry options in our words, keeping the server label otherwise', () => {
        expect(optionLabel('muc#roomconfig_whois', 'anyone', 'anyone')).toBe('Everyone');
        expect(optionLabel('muc#roomconfig_whois', 'moderators', 'moderators only')).toBe('Moderators');
        expect(optionLabel('muc#roomconfig_maxusers', '50', '50 people')).toBe('50 people');
    });
});

describe('RoomConfig', () => {
    it('asks the bare room, sends the answers into its form, and shows a refusal in the room\'s words', async () => {
        const { transport, backend } = await fakeBackend();
        const cfg = new RoomConfig(backend, ACC, `${ROOM}?join`);
        const seen: string[] = [];
        cfg.subscribe((s) => seen.push(s.phase));
        cfg.load();
        expect(transport.calls('muc', 'get_config')[0]![0]).toEqual({ acc: ACC, jid: ROOM });
        transport.answer('muc', 'get_config', form() as unknown as JsonValue);
        await flush();
        expect(cfg.state.phase).toBe('form');
        const saving = cfg.save({ ...seedAnswers(cfg.state.form), 'muc#roomconfig_membersonly': ['1'] });
        expect(cfg.state.phase).toBe('saving');
        const sent = transport.calls('muc', 'set_config')[0]![0] as unknown as { acc: string; jid: string; form: WireForm };
        expect(sent.jid).toBe(ROOM);
        expect(sent.form.fields.find((f) => f.var === 'muc#roomconfig_membersonly')!.value).toEqual(['1']);
        transport.fail('muc', 'set_config', 'The server does not allow that action');
        expect(await saving).toBe(false);
        expect(cfg.state).toMatchObject({ phase: 'form', error: 'The server does not allow that action' });
        const again = cfg.save(seedAnswers(cfg.state.form));
        transport.answer('muc', 'set_config', '');
        expect(await again).toBe(true);
        expect(cfg.state.phase).toBe('saved');
        expect(seen).toEqual(['loading', 'form', 'saving', 'form', 'saving', 'saved']);
        // Nothing to save once saved.
        expect(await cfg.save({})).toBe(false);
    });

    it('a room that will not give its form, or gives an empty one, says why', async () => {
        const { transport, backend } = await fakeBackend();
        const cfg = new RoomConfig(backend, ACC, ROOM);
        cfg.load();
        transport.fail('muc', 'get_config', 'You do not have permission to do that');
        await flush();
        expect(cfg.state).toMatchObject({ phase: 'failed', error: 'You do not have permission to do that' });
        cfg.load();
        transport.answer('muc', 'get_config', { type: 'form', fields: [] });
        await flush();
        expect(cfg.state).toMatchObject({ phase: 'failed', error: 'The room sent no settings to change.' });
        // A late answer after dispose is dropped.
        cfg.load();
        cfg.dispose();
        transport.answer('muc', 'get_config', form() as unknown as JsonValue);
        await flush();
        expect(cfg.state.phase).toBe('loading');
    });
});

async function sheet() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const el = document.createElement('aim-room-settings') as AimRoomSettings;
    el.store = store;
    el.acc = ACC;
    el.jid = ROOM;
    let closed = 0;
    el.addEventListener('close', () => closed++);
    document.body.appendChild(el);
    await el.updateComplete;
    const root = el.shadowRoot!;
    const settle = async () => {
        await flush();
        await el.updateComplete;
        await root.querySelector<AimDataForm>('aim-data-form')?.updateComplete;
        await el.updateComplete;
    };
    return { transport, store, el, root, settle, closed: () => closed };
}

describe('the Room settings sheet', () => {
    it('asks, then draws the rows and the rest folded under More settings', async () => {
        const { transport, root, settle } = await sheet();
        expect(root.querySelector('.asking')).not.toBeNull();
        transport.answer('muc', 'get_config', form() as unknown as JsonValue);
        await settle();
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Room settings');
        expect([...root.querySelectorAll('.card')].map((c) => c.getAttribute('aria-label'))).toEqual(['Room', 'Who can join', 'In the room', 'More settings']);
        expect(root.querySelector<HTMLInputElement>('#cfg-roomname')!.value).toBe('tacky');
        expect(root.querySelector('.switch.cfg-membersonly')!.getAttribute('aria-checked')).toBe('false');
        expect(root.querySelector('.switch.cfg-moderatedroom')!.getAttribute('aria-checked')).toBe('true');
        expect([...root.querySelectorAll('[data-group=cfg-whois] [role=radio]')].map((b) => b.textContent!.trim())).toEqual(['Moderators', 'Everyone']);
        const rest = root.querySelector<HTMLElement>('#cfg-rest')!;
        expect(rest.hidden).toBe(true);
        root.querySelector<HTMLButtonElement>('.more-toggle')!.click();
        await settle();
        expect(rest.hidden).toBe(false);
        const df = root.querySelector<AimDataForm>('aim-data-form')!;
        expect(df.shadowRoot!.querySelector('#f-public_list')).not.toBeNull();
        expect(df.shadowRoot!.querySelector('#f-muc\\#roomconfig_membersonly')).toBeNull();
        // Nothing changed: Save waits.
        expect(root.querySelector<HTMLButtonElement>('.save')!.disabled).toBe(true);
    });

    it('Save sends the switches and the rest together; the refusal stays on the sheet, success closes it with a toast', async () => {
        const { transport, store, root, settle, closed } = await sheet();
        transport.answer('muc', 'get_config', form() as unknown as JsonValue);
        await settle();
        root.querySelector<HTMLButtonElement>('.switch.cfg-membersonly')!.click();
        const name = root.querySelector<HTMLInputElement>('#cfg-roomname')!;
        name.value = 'Tacky HQ';
        name.dispatchEvent(new Event('input'));
        root.querySelector<HTMLButtonElement>('[data-group=cfg-whois] [data-value=anyone]')!.click();
        const df = root.querySelector<AimDataForm>('aim-data-form')!;
        const tick = df.shadowRoot!.querySelector<HTMLInputElement>('#f-public_list')!;
        tick.checked = false;
        tick.dispatchEvent(new Event('change'));
        await settle();
        const save = root.querySelector<HTMLButtonElement>('.save')!;
        expect(save.disabled).toBe(false);
        root.querySelector<HTMLFormElement>('form#room-settings')!.requestSubmit();
        await settle();
        const sent = transport.calls('muc', 'set_config')[0]![0] as unknown as { form: WireForm };
        const by = Object.fromEntries(sent.form.fields.map((f) => [f.var, f.value]));
        expect(by).toMatchObject({
            FORM_TYPE: [ROOMCONFIG],
            'muc#roomconfig_membersonly': ['1'],
            'muc#roomconfig_roomname': ['Tacky HQ'],
            'muc#roomconfig_whois': ['anyone'],
            public_list: ['0'],
            'muc#roomconfig_voicerequestmininterval': ['1800'],
        });
        transport.fail('muc', 'set_config', 'The server did not accept that');
        await settle();
        expect(root.querySelector('.refused')!.textContent).toContain('The server did not accept that');
        expect(closed()).toBe(0);
        root.querySelector<HTMLFormElement>('form#room-settings')!.requestSubmit();
        await settle();
        transport.answer('muc', 'set_config', '');
        await settle();
        expect(closed()).toBe(1);
        expect(store.ui.state.toast).toBe('Room settings saved');
    });

    it('a refusal of the form is the room\'s words, with Try again', async () => {
        const { transport, root, settle } = await sheet();
        transport.fail('muc', 'get_config', 'You do not have permission to do that');
        await settle();
        expect(root.querySelector('.refused')!.textContent).toContain('You do not have permission to do that');
        expect(root.querySelector('.dismiss')!.textContent!.trim()).toBe('Close');
        root.querySelector<HTMLButtonElement>('.again')!.click();
        expect(transport.calls('muc', 'get_config')).toHaveLength(2);
    });

    it('a form with nothing first-class draws the data form unfolded', async () => {
        const { transport, root, settle } = await sheet();
        transport.answer('muc', 'get_config', {
            type: 'form',
            instructions: 'Set it up',
            fields: [{ var: 'x#topic', type: 'text-single', label: 'Topic', required: true, value: [] }],
        } as unknown as JsonValue);
        await settle();
        expect(root.querySelector('.more-toggle')).toBeNull();
        expect(root.querySelector<HTMLElement>('#cfg-rest')!.hidden).toBe(false);
        expect(root.querySelector('.caption')!.textContent).toBe('Set it up');
        const df = root.querySelector<AimDataForm>('aim-data-form')!;
        const box = df.shadowRoot!.querySelector<HTMLInputElement>('#f-x\\#topic')!;
        box.value = ' ';
        box.dispatchEvent(new Event('input'));
        await settle();
        root.querySelector<HTMLFormElement>('form#room-settings')!.requestSubmit();
        await settle();
        expect(root.querySelector('.missing')!.textContent).toContain('Topic');
        expect(transport.calls('muc', 'set_config')).toHaveLength(0);
    });
});

describe("the room's details offer Room settings to its owner", () => {
    const NONE = { kick: false, ban: false, make_moderator: false, grant_voice: false, revoke_voice: false, grant_membership: false, revoke_membership: false };
    async function details(affiliation: string) {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        void store.begin();
        const el = document.createElement('aim-muc-details') as AimMucDetails;
        el.store = store;
        el.acc = ACC;
        el.jid = ROOM;
        document.body.appendChild(el);
        await el.updateComplete;
        const me: Occupant = { nick: 'ann', jid: ACC, role: 'moderator', affiliation, show: '', status: '', caps: { ...NONE } };
        transport.answer('muc', 'people', peopleAnswer([me]));
        transport.answer('muc', 'get_subject', '');
        transport.answer('muc', 'my_nick', 'ann');
        transport.answer('muc', 'is_joined', true);
        await flush();
        await el.updateComplete;
        const menu = () => {
            el.shadowRoot!.querySelector<HTMLButtonElement>('.room-menu')!.click();
            return store.ui.state.menu!.items.filter((i): i is Exclude<typeof i, false> => !!i).map((i) => i.label);
        };
        return { store, el, root: el.shadowRoot!, menu };
    }

    it('as a row and in the room menu, both opening the sheet on the room', async () => {
        const { store, root, menu } = await details('owner');
        const row = root.querySelector<HTMLButtonElement>('.row-button.room-settings')!;
        expect(row.textContent).toContain('Room settings');
        row.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'room-settings', props: { acc: ACC, jid: ROOM } });
        expect(menu()).toContain('Room settings…');
    });

    it('not to an admin or anyone else, whom the room would refuse', async () => {
        const { root, menu } = await details('admin');
        expect(root.querySelector('.room-settings')).toBeNull();
        expect(menu()).not.toContain('Room settings…');
    });
});
