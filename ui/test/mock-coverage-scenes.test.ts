// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockRig, type MockRig } from './mock-cov-helpers.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { MOCK_PUSH_SERVICE } from '../src/protocol/mock/push.js';
import { mockPushEnv } from '../src/protocol/mock/push-env.js';
import { MOCK_BROKER_URL, MOCK_PERSON, mockSsoHost } from '../src/protocol/mock/sso-broker.js';
import { Store } from '../src/state/store.js';
import { Push } from '../src/state/push.js';
import { ssoLogin, authorizeUrl } from '../src/state/sso.js';

/*
 * The mock's named requests and page stand-ins a scene of the UI crawl
 * asks for (ui-map's crawler/scenes.json): each puts the mock in the
 * state a screen needs, by name, where only a raw `mock emit` or `mock
 * message` reached it before.
 */

const acc = ACCOUNT;
const PAVEL = 'pavel@another.im';

let rig: MockRig;
afterEach(async () => {
    await rig.stop();
    vi.restoreAllMocks();
});

describe('rows and events by name', () => {
    it("tells a contact's new device, with the device in their list", async () => {
        rig = await mockRig();
        await rig.tell('mock', 'contactNewDevice', {});
        expect(rig.seen('omemo', 'NewDevice')).toEqual([expect.objectContaining({ acc, jid: PAVEL, device: 4242001, own: false })]);
        const list = rig.seen('omemo', 'TrustList').at(-1)!.trustList as Array<{ device: number; trust: string }>;
        expect(list.find((d) => d.device === 4242001)).toMatchObject({ trust: 'undecided' });
        await expect(rig.call('omemo', 'trust_list', { acc, jid: PAVEL })).resolves.toEqual(expect.arrayContaining([expect.objectContaining({ device: 4242001 })]));
    });

    it('puts the notice rows tacky keeps in a chat: an OMEMO 0.3 session, cancelled scheduled messages', async () => {
        rig = await mockRig();
        await rig.tell('mock', 'omemoSession', {});
        await rig.tell('mock', 'scheduleCancelled', { count: 2 });
        expect(rig.seen('message', 'New').map((e) => [e.jid, (e.message as { content: unknown }).content])).toEqual([
            [PAVEL, { type: 'omemo_session', jid: PAVEL, device: 1837462, direction: 'in', profile: 'legacy' }],
            [PAVEL, { type: 'schedule_cancelled', count: 2 }],
        ]);
    });

    it('brings a link with its preview, video notes both ways, and a picture from someone not a mutual contact', async () => {
        rig = await mockRig();
        await rig.tell('mock', 'linkPreview', {});
        await rig.tell('mock', 'videoNote', {});
        await rig.tell('mock', 'videoNote', { out: 1 });
        await rig.tell('mock', 'pictureFrom', {});
        const rows = rig.seen('message', 'New').map((e) => [e.jid, e.message as { is_outgoing: boolean; link_metadata?: Array<{ url: string }>; content: { type: string; attachments?: Array<{ kind?: string; type: string }> } }] as const);
        expect(rows[0]![1].link_metadata?.[0]?.url).toBe('https://trails.example.org/lake-loop');
        expect(rows.slice(1, 3).map(([, m]) => [m.is_outgoing, m.content.attachments?.[0]?.kind])).toEqual([
            [false, 'video_note'],
            [true, 'video_note'],
        ]);
        expect(rows[3]![0]).toBe('reed@example.net');
        expect(rows[3]![1].content.attachments?.[0]?.type).toBe('image');
    });

    it('tells a room invitation, a backend notice and a refused sign-in', async () => {
        rig = await mockRig();
        await rig.tell('mock', 'roomInvite', {});
        expect(rig.seen('muc', 'Invite')).toEqual([expect.objectContaining({ acc, jid: 'design@conference.another.im', from: 'mira@example.org', request: false })]);
        await rig.tell('mock', 'backendNotice', { message: 'boom' });
        expect(rig.seen('error', 'Background')).toEqual([{ message: 'boom', errorinfo: '' }]);
        await rig.tell('mock', 'authError', { relink: 1, message: 'invalid-token' });
        expect(rig.seen('conn', 'AuthError')).toEqual([{ acc, message: 'invalid-token', relink: true, replaced: false, code: '' }]);
        expect(rig.seen('conn', 'State').at(-1)).toEqual({ acc, state: 'disconnected' });
    });
});

describe('calls', () => {
    it('refuses a call from an account routed through a proxy, in calls.tcl\'s words', async () => {
        rig = await mockRig();
        await rig.call('account', 'set', { acc, tor: 1 });
        await expect(rig.refused('calls', 'start', { acc, to: PAVEL })).resolves.toBe("start: calls are unavailable while the account's connections go through a proxy");
        await rig.call('account', 'set', { acc, tor: 0 });
        await expect(rig.call('calls', 'start', { acc, to: PAVEL })).resolves.toMatch(/^tk-mock-/);
    });

    it('lists the calls it holds in their state, and none once over', async () => {
        rig = await mockRig();
        await expect(rig.call('calls', 'list', { acc })).resolves.toEqual([]);
        const sid = await rig.call<string>('calls', 'start', { acc, to: PAVEL, video: 1 });
        await expect(rig.call('calls', 'list', { acc })).resolves.toEqual([expect.objectContaining({ sid, peer: PAVEL, direction: 'outgoing', state: 'proposed', peer_ringing: false, video_local: true })]);
        await rig.after(700);
        await expect(rig.call('calls', 'list', { acc })).resolves.toEqual([expect.objectContaining({ peer_ringing: true })]);
        await rig.after(900);
        await expect(rig.call('calls', 'list', { acc })).resolves.toEqual([expect.objectContaining({ state: 'connecting' })]);
        await rig.tell('calls', 'hangup', { acc, sid });
        await expect(rig.call('calls', 'list', { acc })).resolves.toEqual([]);
    });
});

describe('stickers', () => {
    it("reads the catalogue's copy of a held pack as not held once the pack is republished, as libtacky does", async () => {
        rig = await mockRig();
        type Pack = { id: string; held: boolean; stickers: Array<{ id: string }> };
        const [signs] = await rig.call<Pack[]>('stickers', 'catalogue', { acc });
        expect(signs!.held).toBe(true);
        await rig.call('stickers', 'remove', { acc, pack_id: signs!.id, sticker_id: signs!.stickers[0]!.id });
        const [again] = await rig.call<Pack[]>('stickers', 'catalogue', { acc });
        expect(again).toMatchObject({ id: signs!.id, held: false });
    });
});

describe('files', () => {
    it('fails uploads on demand, and offers a device named to take the file directly', async () => {
        rig = await mockRig({ hostUploads: true });
        await rig.tell('mock', 'uploadFails', { why: 'quota exceeded', jid: PAVEL, device: 'phone' });
        await rig.call('setting', 'set', { key: 'file_direct_fallback', value: '0' });
        const path = await rig.mock.files.put('a.txt', new Uint8Array([1, 2, 3]));
        await rig.call('message', 'send_file', { acc, chat: PAVEL, path, name: 'a.txt', size: 3, mime: 'text/plain' });
        await rig.after(100);
        expect(rig.seen('message', 'Status').at(-1)).toMatchObject({ server_status: 'failed', error: 'quota exceeded', direct: 1 });
        await rig.tell('mock', 'uploadFails', { why: '' });
        expect(rig.mock.uploadFailure).toBe('');
    });
});

describe('push', () => {
    it("lists the App Server only when asked, and gives its key as apushd's command does", async () => {
        rig = await mockRig();
        const listed = async () => (await rig.call<Array<{ jid: string }>>('search', 'services', { acc })).some((s) => s.jid === MOCK_PUSH_SERVICE);
        expect(await listed()).toBe(false);
        await rig.tell('mock', 'pushService', {});
        expect(await listed()).toBe(true);
        const stage = await rig.call<{ status: string; form: { fields: Array<{ var: string; value: string[] }> } }>('adhoc', 'execute', { acc, jid: MOCK_PUSH_SERVICE, node: 'https://ns.another.im/push/webpush/0#key' });
        expect(stage.status).toBe('completed');
        expect(stage.form.fields.find((f) => f.var === 'vapid-public-key')!.value[0]).toMatch(/^[A-Za-z0-9_-]{87}$/);
        await expect(rig.call('disco', 'info', { acc, jid: MOCK_PUSH_SERVICE })).resolves.toMatchObject({ features: expect.arrayContaining(['https://ns.another.im/push/webpush/0']) });
    });

    it.each([
        ['on', true, 'on'],
        ['error', true, 'error'],
        ['hold', true, 'working'],
        ['none', false, 'no-service'],
    ] as const)('draws the account row as %s', async (mode, service, status) => {
        rig = await mockRig();
        if (service) await rig.tell('mock', 'pushService', {});
        const store = new Store(rig.backend);
        const push = new Push(store, mockPushEnv(mode));
        expect(push.state).toMatchObject({ enabled: true, permission: 'granted' });
        void push.register(acc);
        await rig.after(400);
        expect(push.state.accounts[acc]).toMatchObject({ status });
        if (mode === 'on') {
            expect(push.state.accounts[acc]!.service).toBe(MOCK_PUSH_SERVICE);
            await expect(rig.call('push', 'targets', { acc })).resolves.toEqual([expect.objectContaining({ serviceJid: MOCK_PUSH_SERVICE })]);
        }
        if (mode === 'error') expect(push.state.accounts[acc]!.detail).toBe('the UnifiedPush distributor gave no endpoint');
    });
});

describe('push permission', () => {
    it('asks for the notices first with `ask`, and keeps them blocked with `denied`', async () => {
        rig = await mockRig();
        await rig.tell('mock', 'pushService', {});
        const store = new Store(rig.backend);
        const asked = new Push(store, mockPushEnv('ask'));
        expect(asked.state).toMatchObject({ enabled: false, permission: 'default' });
        void asked.enable([acc]);
        await rig.after(400);
        expect(asked.state).toMatchObject({ enabled: true, permission: 'granted', accounts: { [acc]: { status: 'on' } } });
        const blocked = new Push(new Store(rig.backend), mockPushEnv('denied'));
        await blocked.enable([acc]);
        expect(blocked.state).toMatchObject({ enabled: false, permission: 'denied', accounts: {} });
    });
});

describe('the organisation sign-in in the page', () => {
    const challenge = 'A'.repeat(43);
    const authorize = (state: string) => authorizeUrl(MOCK_BROKER_URL, { clientId: 'another-im-qt', redirectUri: 'http://127.0.0.1:47613/sso', state, challenge, locale: 'en' });

    it("takes the broker's page's sign-in, or its cancel, as the way back", async () => {
        rig = await mockRig();
        const back = new URL((await mockSsoHost('').open(authorize('state-1234')))!);
        expect(back.searchParams.get('state')).toBe('state-1234');
        expect(back.searchParams.get('code')).toMatch(/^mock-code-/);
        const no = new URL((await mockSsoHost('cancel').open(authorize('state-1234')))!);
        expect(no.searchParams.get('error')).toBe('user_cancel');
    });

    it('signs in as the broker\'s person through the SSO controller', async () => {
        rig = await mockRig();
        const store = new Store(rig.backend);
        const sso = ssoLogin(store, mockSsoHost(''));
        const got = new Promise<{ jid: string; type: string }>((resolve) => sso.onSignedIn(resolve));
        vi.useRealTimers();
        await sso.start();
        expect([sso.stage, sso.error]).toEqual(['done', '']);
        await expect(got).resolves.toMatchObject({ jid: MOCK_PERSON.jid, type: 'password' });
        vi.useFakeTimers();
    });
});

describe("the desktop's call window on the mock", () => {
    it('draws the owner\'s call in the window and hands its buttons back to the owner', async () => {
        rig = await mockRig();
        vi.useRealTimers();
        const { startMockCallWindow } = await import('../src/protocol/mock/call-window.js');
        await startMockCallWindow(new URLSearchParams('view=call&backend=mock&quiet&video&active'));
        const g = globalThis as unknown as { anotherim: { store: Store; owner: Store } };
        const { store, owner } = g.anotherim;
        await vi.waitFor(() => expect(Object.values(store.state.calls)).toEqual([expect.objectContaining({ peer: PAVEL, state: 'active', video: true })]));
        expect(store.callsMirrored).toBe(true);
        expect(document.querySelector('aim-call-window')).not.toBeNull();
        const [key] = Object.keys(store.state.calls);
        store.callAction(key!, 'hangup');
        await vi.waitFor(() => expect(owner.state.calls[key!]?.state ?? 'gone').not.toBe('active'));
        vi.useFakeTimers();
    });
});
