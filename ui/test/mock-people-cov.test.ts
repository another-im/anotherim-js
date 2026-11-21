import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mockRig, type MockRig } from './mock-cov-helpers.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';

/*
 * The mock's people directory and gateways (protocol/mock/people.ts), asked
 * the way the Find people sheet, the add-contact sheet, the gateway login
 * and the command sheet ask them.
 */

const acc = ACCOUNT;
const TG = 'telegram.another.im';
const SIP = 'sip.another.im';
const DIR = 'people.another.im';

let rig: MockRig;
beforeEach(async () => {
    rig = await mockRig();
});
afterEach(async () => {
    await rig.stop();
});

type Stage = {
    status: string;
    sessionid: string;
    actions: string[];
    notes: Array<{ type: string; body: string }>;
    form: { title?: string; type?: string; fields: Array<{ var: string; value?: string[] }> } | '';
    media: Record<string, { type: string; data: string }>;
};
type Reg = { registered: boolean; form?: { instructions: string; fields: Array<{ var: string; value: string[] }> }; error?: string; instructions?: string; media?: Record<string, { type: string; data: string }> };

describe('the mock domain, as disco and presence answer for it', () => {
    it('describes the server, a room its MUC service has and each service, and has no other', async () => {
        await expect(rig.call('disco', 'info', { acc, jid: 'another.im' })).resolves.toMatchObject({
            identities: [{ category: 'server', type: 'im' }],
        });
        await expect(rig.call('disco', 'info', { acc, jid: 'Pond@conference.another.im' })).resolves.toEqual({
            identities: [{ category: 'conference', type: 'text', name: 'pond' }],
            features: ['http://jabber.org/protocol/muc'],
        });
        // A room the service does not have is not there to describe (a new room's address is free).
        await expect(rig.refused('disco', 'info', { acc, jid: 'kohvik@conference.another.im' })).resolves.toBe('item-not-found');
        await expect(rig.call('disco', 'info', { acc, jid: SIP })).resolves.toMatchObject({
            identities: [{ category: 'gateway', type: 'sip', name: 'Telephone' }],
        });
        await expect(rig.refused('disco', 'info', { acc, jid: 'nobody.example' })).resolves.toBe('item-not-found');
    });

    it('lists the server\'s services beside its own nodes, and nothing for a node or a stranger', async () => {
        const items = await rig.call<Array<{ jid: string; node: string }>>('disco', 'items', { acc, jid: 'another.im' });
        expect(items.map((i) => i.jid)).toEqual(expect.arrayContaining(['conference.another.im', DIR, TG, SIP]));
        expect(items.filter((i) => i.node).map((i) => i.node)).toEqual(['api-commands', 'announce', 'config']);
        await expect(rig.call('disco', 'items', { acc, jid: 'another.im', node: 'config' })).resolves.toEqual([]);
        await expect(rig.call('disco', 'items', { acc, jid: 'x.example' })).resolves.toEqual([]);
    });

    it('shows the gateways available, Pavel on three devices, and everyone else offline', async () => {
        await expect(rig.call('presence', 'get', { acc, jid: TG })).resolves.toMatchObject({ show: '' });
        await expect(rig.call('presence', 'get', { acc, jid: SIP })).resolves.toMatchObject({ show: '' });
        await expect(rig.call('presence', 'get', { acc, jid: 'reed@example.net' })).resolves.toMatchObject({ show: 'offline' });
        const res = await rig.call<Record<string, { client_form: string }>>('presence', 'resources', { acc, jid: 'pavel@another.im' });
        expect(Object.values(res).map((r) => r.client_form).sort()).toEqual(['pc', 'phone', 'web']);
        await expect(rig.call('presence', 'resources', { acc, jid: 'kadri@another.im' })).resolves.toEqual({});
    });

    it('has the gateway knock once the account connected', async () => {
        await rig.after(400 + 1600);
        expect(rig.seen('roster', 'Subscribe')).toContainEqual(expect.objectContaining({ jid: TG, nick: 'Telegram', preauth: false }));
    });
});

describe('addresses', () => {
    it('resolves a phone number, a gateway address and a JID the way search.tcl does, and refuses words', async () => {
        await expect(rig.call('gateway', 'resolve', { acc, address: '+372 5123 4567' })).resolves.toMatchObject({
            kind: 'sip',
            jid: '+37251234567@sip.another.im',
            label: '+372 5123 4567 by telephone',
            ok: true,
        });
        await expect(rig.call('gateway', 'resolve', { acc, address: '37251234567' })).resolves.toMatchObject({ jid: '+37251234567@sip.another.im' });
        await expect(rig.call('gateway', 'resolve', { acc, address: 'Alice@Telegram.another.im/x' })).resolves.toMatchObject({
            kind: 'telegram',
            jid: 'alice@telegram.another.im',
            label: 'alice on Telegram',
        });
        await expect(rig.call('gateway', 'resolve', { acc, address: '555@sip.another.im' })).resolves.toMatchObject({
            kind: 'sip',
            label: '555 by telephone',
        });
        await expect(rig.call('gateway', 'resolve', { acc, address: 'kadri@another.im?message' })).resolves.toMatchObject({
            kind: 'xmpp',
            jid: 'kadri@another.im',
            gateway: '',
        });
        await expect(rig.call('gateway', 'resolve', { acc, address: 'just words' })).resolves.toEqual({
            kind: 'unknown',
            jid: '',
            gateway: '',
            label: '',
            ok: false,
            error: 'not-an-address',
        });
    });

    it('prompts for what each gateway translates, and turns a username or number into an address there', async () => {
        await expect(rig.call('gateway', 'prompt', { acc, jid: TG })).resolves.toMatchObject({ prompt: '@username or phone' });
        await expect(rig.call('gateway', 'prompt', { acc, jid: SIP })).resolves.toMatchObject({ prompt: 'Phone number' });
        await expect(rig.refused('gateway', 'prompt', { acc, jid: DIR })).resolves.toBe('The gateway does not translate addresses');

        await expect(rig.call('gateway', 'translate', { acc, jid: TG, address: '+372 (5123) 4567' })).resolves.toBe('37251234567@telegram.another.im');
        await expect(rig.call('gateway', 'translate', { acc, jid: TG, address: '@Bob_Builds' })).resolves.toBe('100200301@telegram.another.im');
        await expect(rig.call('gateway', 'translate', { acc, jid: TG, address: 'someone_new' })).resolves.toBe('someone_new@telegram.another.im');
        await expect(rig.refused('gateway', 'translate', { acc, jid: TG, address: '!' })).resolves.toBe('No Telegram user ! (item-not-found)');
        await expect(rig.call('gateway', 'translate', { acc, jid: SIP, address: '+3725123 4567' })).resolves.toBe('+37251234567@sip.another.im');
        await expect(rig.refused('gateway', 'translate', { acc, jid: SIP, address: 'abc' })).resolves.toBe('Not a phone number (bad-request)');
        await expect(rig.refused('gateway', 'translate', { acc, jid: DIR, address: 'x' })).resolves.toBe('The gateway does not translate addresses');
    });
});

describe('the directory', () => {
    it('offers its search form and a Telegram username form, and no form elsewhere', async () => {
        const form = await rig.call<{ fields: Array<{ var: string }> }>('search', 'form', { acc, service: DIR });
        expect(form.fields.map((f) => f.var)).toEqual(['FORM_TYPE', 'name', 'phone', 'code']);
        const tg = await rig.call<{ fields: Array<{ var: string; required: boolean }> }>('search', 'form', { acc, service: TG });
        expect(tg.fields[1]).toMatchObject({ var: 'username', required: true });
        await expect(rig.refused('search', 'form', { acc, service: 'x.example' })).resolves.toBe('The directory did not answer');
    });

    const names = async (service: string, values: Record<string, string>) =>
        (await rig.call<{ rows: Array<{ fields: { name: string } }> }>('search', 'submit', { acc, service, values })).rows.map((r) => r.fields.name);

    it('finds people by the starts of their names, by phone digits and by code, and nobody for an empty form', async () => {
        expect(await names(DIR, { name: 'ka' })).toEqual(['Kadri Tamm', 'Kalev Mets', 'Mirjam Kask']);
        expect(await names(DIR, { name: 'kad tam*' })).toEqual(['Kadri Tamm']);
        expect(await names(DIR, { phone: '372 5550 1234' })).toEqual(['Riho Moisaar']);
        expect(await names(DIR, { phone: '+37253337777', name: 'Riho' })).toEqual([]);
        expect(await names(DIR, { code: '37112244215' })).toEqual(['Kalev Mets']);
        expect(await names(DIR, { name: 'Mirjam', phone: '1234567' })).toEqual([]);
        expect(await names(DIR, {})).toEqual([]);
        const answer = await rig.call<{ reported: string[][] }>('search', 'submit', { acc, service: DIR });
        expect(answer.reported).toEqual([
            ['jid', 'Jabber ID'],
            ['name', 'Name'],
        ]);
    });

    it('finds Telegram users by the start of their username, and none for an empty one', async () => {
        const answer = await rig.call<{ rows: Array<{ jid: string; fields: Record<string, string> }> }>('search', 'submit', {
            acc,
            service: TG,
            values: { username: '@ALI' },
        });
        expect(answer.rows).toEqual([
            { jid: '100200300@telegram.another.im', fields: { jid: '100200300@telegram.another.im', name: 'Alice Example', username: '@alice_example' } },
        ]);
        expect(await names(TG, { username: '' })).toEqual([]);
    });

    it('lists the account once it filled in the list command, refuses a missing name or a short code, and unlists it', async () => {
        await expect(rig.call('adhoc', 'list', { acc, jid: DIR })).resolves.toEqual([
            { node: 'list', name: 'List me in the directory', jid: DIR },
            { node: 'unlist', name: 'Take me out of the directory', jid: DIR },
        ]);
        const first = await rig.call<Stage>('adhoc', 'execute', { acc, jid: DIR, node: 'list' });
        expect(first).toMatchObject({ status: 'executing', actions: ['complete'], form: { title: 'List me in the directory' } });
        expect(first.sessionid).toMatch(/^mock-\d+$/);
        const sessionid = first.sessionid;

        const noName = await rig.call<Stage>('adhoc', 'execute', { acc, jid: DIR, node: 'list', sessionid, action: 'complete', values: { name: ' ' } });
        expect(noName).toMatchObject({ status: 'completed', notes: [{ type: 'error', body: 'A name is needed to be listed.' }] });
        const badCode = await rig.call<Stage>('adhoc', 'execute', {
            acc,
            jid: DIR,
            node: 'list',
            sessionid,
            action: 'execute',
            values: { name: 'Ann Tamm', code: '123' },
        });
        expect(badCode.notes).toEqual([{ type: 'error', body: 'A personal code has 11 digits.' }]);
        const done = await rig.call<Stage>('adhoc', 'execute', {
            acc,
            jid: DIR,
            node: 'list',
            sessionid,
            action: 'complete',
            values: { name: 'Ann Tamm', phone: ' +37250000001 ', code: '49001010000' },
        });
        expect(done.notes).toEqual([{ type: 'info', body: 'You are listed.' }]);
        expect(await names(DIR, { phone: '37250000001' })).toEqual(['Ann Tamm']);

        const gone = await rig.call<Stage>('adhoc', 'execute', { acc, jid: DIR, node: 'unlist' });
        expect(gone.notes).toEqual([{ type: 'info', body: 'You are no longer listed.' }]);
        expect(await names(DIR, { name: 'Ann' })).toEqual([]);
        await expect(rig.refused('adhoc', 'execute', { acc, jid: DIR, node: 'other' })).resolves.toBe('No such command (item-not-found)');
    });
});

describe('commands', () => {
    it('lists each service\'s commands, Pavel\'s from his desk, and none for anyone else', async () => {
        await expect(rig.call('adhoc', 'list', { acc, jid: TG })).resolves.toHaveLength(3);
        const server = await rig.call<Array<{ node: string }>>('adhoc', 'list', { acc, jid: 'another.im' });
        expect(server.map((c) => c.node)).toContain('ping');
        await expect(rig.call('adhoc', 'list', { acc, jid: 'pavel@another.im' })).resolves.toEqual([
            { node: 'set-status', name: 'Set my status', jid: 'pavel@another.im/desk' },
        ]);
        await expect(rig.call('adhoc', 'list', { acc, jid: 'reed@example.net' })).resolves.toEqual([]);
    });

    it('cancels any session, and refuses one it did not start', async () => {
        await expect(rig.call('adhoc', 'execute', { acc, jid: TG, node: 'status', sessionid: 's1', action: 'cancel' })).resolves.toMatchObject({
            status: 'canceled',
            sessionid: 's1',
        });
        await expect(rig.refused('adhoc', 'execute', { acc, jid: TG, node: 'status', sessionid: 'theirs' })).resolves.toBe(
            'The session is not known (bad-sessionid)',
        );
    });

    it('pings the server once run, after a first stage with no actions', async () => {
        const first = await rig.call<Stage>('adhoc', 'execute', { acc, jid: 'another.im', node: 'ping' });
        expect(first).toMatchObject({ status: 'executing', actions: [], notes: [{ type: 'info', body: 'Run to ping the server.' }] });
        const run = await rig.call<Stage>('adhoc', 'execute', { acc, jid: 'another.im', node: 'ping', sessionid: first.sessionid, action: 'execute' });
        expect(run).toMatchObject({ status: 'completed', notes: [{ type: 'info', body: 'Pong' }] });
    });

    it('lists the online users as a result form once the first form is completed', async () => {
        const first = await rig.call<Stage>('adhoc', 'execute', { acc, jid: 'another.im', node: 'http://jabber.org/protocol/admin#get-online-users-list' });
        expect(first).toMatchObject({ actions: ['complete'], form: { type: 'form', title: 'Get list of online users' } });
        const done = await rig.call<Stage>('adhoc', 'execute', {
            acc,
            jid: 'another.im',
            node: 'http://jabber.org/protocol/admin#get-online-users-list',
            sessionid: first.sessionid,
            action: 'complete',
        });
        expect(done).toMatchObject({ status: 'completed', form: { type: 'result', title: 'Online users' } });
        expect((done.form as unknown as { items: unknown[] }).items).toHaveLength(2);
    });

    it('announces what the form\'s body said, and knows no other server command', async () => {
        const node = 'http://jabber.org/protocol/admin#announce';
        const first = await rig.call<Stage>('adhoc', 'execute', { acc, jid: 'another.im', node });
        expect((first.form as { fields: Array<{ var: string }> }).fields.map((f) => f.var)).toEqual(['FORM_TYPE', 'subject', 'body', 'to', 'also', 'urgent']);
        const done = await rig.call<Stage>('adhoc', 'execute', { acc, jid: 'another.im', node, sessionid: first.sessionid, action: 'complete', values: { body: 'Hi all' } });
        expect(done.notes).toEqual([{ type: 'info', body: 'Announced to everyone: "Hi all".' }]);
        const empty = await rig.call<Stage>('adhoc', 'execute', { acc, jid: 'another.im', node, sessionid: first.sessionid, action: 'complete' });
        expect(empty.notes[0]!.body).toBe('Announced to everyone: "".');
        await expect(rig.refused('adhoc', 'execute', { acc, jid: 'another.im', node: 'reboot' })).resolves.toBe('No such command (item-not-found)');
    });

    it('sets Pavel\'s status through his client\'s command, and knows no other of his', async () => {
        const first = await rig.call<Stage>('adhoc', 'execute', { acc, jid: 'pavel@another.im/desk', node: 'set-status' });
        expect(first).toMatchObject({ actions: ['complete'], form: { title: 'Set my status' } });
        const done = await rig.call<Stage>('adhoc', 'execute', {
            acc,
            jid: 'pavel@another.im',
            node: 'set-status',
            sessionid: first.sessionid,
            action: 'complete',
            values: { status: 'Busy' },
        });
        expect(done.notes).toEqual([{ type: 'info', body: 'Status set to "Busy".' }]);
        const blank = await rig.call<Stage>('adhoc', 'execute', { acc, jid: 'pavel@another.im', node: 'set-status', action: 'complete' });
        expect(blank.notes[0]!.body).toBe('Status set to "".');
        await expect(rig.refused('adhoc', 'execute', { acc, jid: 'pavel@another.im', node: 'reboot' })).resolves.toBe('No such command (item-not-found)');
        await expect(rig.refused('adhoc', 'execute', { acc, jid: 'kadri@another.im', node: 'x' })).resolves.toBe('No such command (item-not-found)');
    });
});

describe('the Telegram gateway', () => {
    it('reports itself linked, lists the user\'s chats, and unlinks through its command', async () => {
        const status = await rig.call<Stage>('adhoc', 'execute', { acc, jid: TG, node: 'status' });
        expect(status.notes).toEqual([{ type: 'info', body: 'Linked to Telegram as Ann Tamm.' }]);
        const linked = await rig.call<Stage>('adhoc', 'execute', { acc, jid: TG, node: 'register' });
        expect(linked.notes).toEqual([{ type: 'info', body: 'Linked to Telegram as Ann Tamm.' }]);
        await expect(rig.call('gateway', 'registration', { acc, jid: TG })).resolves.toEqual({ registered: true, instructions: 'Linked to Telegram as Ann Tamm.' });
        await expect(rig.call('gateway', 'register', { acc, jid: TG })).resolves.toEqual({ registered: true });
        const chats = await rig.call<Array<{ name: string }>>('disco', 'items', { acc, jid: TG });
        expect(chats.map((c) => c.name)).toEqual(['Mari Kask', 'Tõnu Sepp', 'Tartu Tcl meetup']);

        const off = await rig.call<Stage>('adhoc', 'execute', { acc, jid: TG, node: 'unregister' });
        expect(off.notes).toEqual([{ type: 'info', body: 'Unlinking… the result follows as a chat message.' }]);
        expect(rig.seen('presence', 'Changed')).toContainEqual({ acc, jid: TG });
        await expect(rig.call('presence', 'get', { acc, jid: TG })).resolves.toMatchObject({ show: 'offline' });
        const again = await rig.call<Stage>('adhoc', 'execute', { acc, jid: TG, node: 'unregister' });
        expect(again.notes).toEqual([{ type: 'info', body: 'No Telegram account is linked.' }]);
        const status2 = await rig.call<Stage>('adhoc', 'execute', { acc, jid: TG, node: 'status' });
        expect(status2.notes).toEqual([{ type: 'info', body: 'No Telegram account is linked.' }]);
        await expect(rig.refused('adhoc', 'execute', { acc, jid: TG, node: 'other' })).resolves.toBe('No such command (item-not-found)');
    });

    it('lists nothing while unlinked and says why a moment later, and translates nothing', async () => {
        await rig.call('gateway', 'unregister', { acc, jid: TG });
        await expect(rig.call('disco', 'items', { acc, jid: TG })).resolves.toEqual([]);
        expect(rig.seen('disco', 'Empty')).toEqual([]);
        await rig.after(10);
        expect(rig.seen('disco', 'Empty')).toEqual([{ acc, jid: TG, node: '', condition: 'item-not-found' }]);
        await expect(rig.refused('gateway', 'translate', { acc, jid: TG, address: '@bob_builds' })).resolves.toBe('Not registered.');
    });

    it('logs in by phone over XEP-0077: the method form, a wrong code, the right one', async () => {
        await rig.call('gateway', 'unregister', { acc, jid: TG });
        const reg = await rig.call<Reg>('gateway', 'registration', { acc, jid: TG });
        expect(reg.registered).toBe(false);
        expect(reg.form!.fields.find((f) => f.var === 'step')!.value).toEqual(['method']);

        const askPhone = await rig.call<Reg>('gateway', 'register', { acc, jid: TG, form: reg.form, values: { method: 'phone' } });
        expect(askPhone).toMatchObject({ registered: false, error: 'Enter your phone number.' });

        const code = await rig.call<Reg>('gateway', 'register', { acc, jid: TG, form: reg.form, values: { method: 'phone', phone: '+37251234567' } });
        expect(code.form!.fields.find((f) => f.var === 'step')!.value).toEqual(['code']);
        // Asked again mid-login (the app's Cancel), the gateway drops the login and offers the method (#63).
        const mid = await rig.call<Reg>('gateway', 'registration', { acc, jid: TG });
        expect(mid.form!.fields.find((f) => f.var === 'step')!.value).toEqual(['method']);
        const dropped = await rig.call<Reg>('gateway', 'register', { acc, jid: TG, form: code.form, values: { code: '12345' } });
        expect(dropped.form!.fields.find((f) => f.var === 'step')!.value).toEqual(['method']);
        await rig.call<Reg>('gateway', 'register', { acc, jid: TG, form: reg.form, values: { method: 'phone', phone: '+37251234567' } });

        const wrong = await rig.call<Reg>('gateway', 'register', { acc, jid: TG, form: code.form, values: { code: '11111' } });
        expect(wrong).toMatchObject({ registered: false, error: 'wrong code' });
        await expect(rig.call('gateway', 'register', { acc, jid: TG, form: code.form, values: { code: '123-45' } })).resolves.toEqual({ registered: true });
        expect(rig.seen('presence', 'Changed').length).toBeGreaterThanOrEqual(2);
        await expect(rig.call('presence', 'get', { acc, jid: TG })).resolves.toMatchObject({ show: '' });
    });

    it('logs in by QR code over the register command: a code to scan, scanned on the second round', async () => {
        await rig.call('adhoc', 'execute', { acc, jid: TG, node: 'unregister' });
        const first = await rig.call<Stage>('adhoc', 'execute', { acc, jid: TG, node: 'register' });
        expect(first).toMatchObject({ status: 'executing', actions: ['next'] });
        const form = first.form as { fields: Array<{ var: string; value: string[] }> };
        expect(form.fields[0]).toMatchObject({ var: 'FORM_TYPE', value: ['https://ns.another.im/gateway-login/1'] });

        const qr = await rig.call<Stage>('adhoc', 'execute', { acc, jid: TG, node: 'register', sessionid: first.sessionid, action: 'next', form: first.form, values: {} });
        expect(qr.notes).toEqual([{ type: 'error', body: 'Open Telegram on your phone and scan the code.' }]);
        expect(qr.media.qr!.type).toBe('image/svg+xml');
        expect(atob(qr.media.qr!.data)).toMatch(/^<svg [^>]*><rect [^>]*\/><path d="M/);

        const again = await rig.call<Stage>('adhoc', 'execute', { acc, jid: TG, node: 'register', sessionid: first.sessionid, form: qr.form, values: {} });
        expect(again.media.qr).toBeDefined();
        // The QR stage asked anew starts over at the method.
        const reg = await rig.call<Reg>('gateway', 'registration', { acc, jid: TG });
        expect(reg.form!.fields.find((f) => f.var === 'step')!.value).toEqual(['method']);

        const qr2 = await rig.call<Stage>('adhoc', 'execute', { acc, jid: TG, node: 'register', sessionid: first.sessionid, form: first.form, values: { method: 'qr' } });
        await rig.call<Stage>('adhoc', 'execute', { acc, jid: TG, node: 'register', sessionid: first.sessionid, form: qr2.form, values: {} });
        const done = await rig.call<Stage>('adhoc', 'execute', { acc, jid: TG, node: 'register', sessionid: first.sessionid, form: qr2.form, values: {} });
        expect(done).toMatchObject({ status: 'completed', notes: [{ type: 'info', body: 'Telegram is linked. Linked to Telegram as Ann Tamm.' }] });
    });

    it('goes back to the method form for a stage out of turn or a form it does not know', async () => {
        await rig.call('gateway', 'unregister', { acc, jid: TG });
        const step = (form: Reg['form']) => form!.fields.find((f) => f.var === 'step')!.value[0];
        const reg = await rig.call<Reg>('gateway', 'registration', { acc, jid: TG });
        const formOf = (s: string) => ({ ...reg.form!, fields: reg.form!.fields.map((f) => (f.var === 'step' ? { ...f, value: [s] } : f)) });
        expect(step((await rig.call<Reg>('gateway', 'register', { acc, jid: TG, form: formOf('qr') })).form)).toBe('method');
        expect(step((await rig.call<Reg>('gateway', 'register', { acc, jid: TG, form: formOf('code'), values: { code: '12345' } })).form)).toBe('method');
        expect(step((await rig.call<Reg>('gateway', 'register', { acc, jid: TG })).form)).toBe('method');
    });

    it('refuses registration with anything but the Telegram gateway', async () => {
        await expect(rig.refused('gateway', 'registration', { acc, jid: SIP })).resolves.toBe('The service does not register accounts (service-unavailable)');
        await expect(rig.refused('gateway', 'register', { acc, jid: SIP })).resolves.toBe('The service refused the registration (service-unavailable)');
        await expect(rig.refused('gateway', 'unregister', { acc, jid: SIP })).resolves.toBe(
            'The service did not remove the registration (service-unavailable)',
        );
    });
});
