// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import type { ChatEntry, Message } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MOCK_PERSON, MockBroker } from '../src/protocol/mock/sso-broker.js';
import { defaultAuth, edition } from '../src/edition.js';
import { Store, type AppState } from '../src/state/store.js';
import { contactsFirst, gateText, presenceGate, strangerBounced } from '../src/state/presence-gate.js';
import { pkceChallenge, ssoLogin, type SsoHost } from '../src/state/sso.js';
import { welcomePhase } from '../src/views/eesti/welcome.js';
import { AimAppShell } from '../src/views/app-shell.js';
import '../src/views/features.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimAddAccount } from '../src/views/add-account.js';

const ACC = 'ann@another.im';
const STRANGER = 'kadri.kask@another.im';
const saved = { ...edition };

/** Build one product with its default ways in (`edition.auth`); a test may then flip one. */
function product(eesti: boolean, auth: Partial<typeof edition.auth> = {}): void {
    edition.eesti = eesti;
    edition.auth = { ...defaultAuth(eesti), ...auth };
}

afterEach(() => {
    Object.assign(edition, saved);
    document.body.replaceChildren();
});

const settle = () => new Promise((r) => setTimeout(r, 20));

function chat(over: Partial<ChatEntry> = {}): ChatEntry {
    return {
        jid: STRANGER,
        name: 'Kadri Kask',
        source: 'free',
        subscription: 'none',
        groupchat: false,
        autojoin: false,
        last_activity: 0,
        unread: 0,
        unread_mentions: 0,
        approved: false,
        groups: [],
        ...over,
    };
}

function sent(over: Partial<Message>): Message {
    return {
        timestamp: 1,
        is_outgoing: true,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: 'hello' },
        ...over,
    };
}

describe('the presence gate (C18)', () => {
    it('lets rooms and anyone who granted presence through', () => {
        expect(presenceGate(chat({ groupchat: true }), [], true)).toBe('open');
        expect(presenceGate(chat({ subscription: 'to' }), [], true)).toBe('open');
        expect(presenceGate(chat({ subscription: 'both' }), [], true)).toBe('open');
    });

    it('asks a stranger first, and waits once asked', () => {
        expect(presenceGate(chat(), [], true)).toBe('ask');
        expect(presenceGate(chat({ subscription: 'from' }), [], true)).toBe('ask');
        expect(presenceGate(chat({ ask: 'subscribe' }), [], true)).toBe('waiting');
        expect(presenceGate(chat(), [], false)).toBe('open');
    });

    it('asks after a bounce even with the setting off, as the server has said so', () => {
        const bounced = [sent({ server_status: 'failed', fail_reason: 'policy-violation' })];
        expect(strangerBounced(bounced)).toBe(true);
        expect(presenceGate(chat(), bounced, false)).toBe('bounced');
        expect(presenceGate(chat({ ask: 'subscribe' }), bounced, false)).toBe('waiting');
        // The newest decisive outgoing row decides; a pending one says nothing.
        expect(strangerBounced([...bounced, sent({ timestamp: 2, server_status: 'sent' })])).toBe(false);
        expect(strangerBounced([...bounced, sent({ timestamp: 2, server_status: 'pending' })])).toBe(true);
        expect(strangerBounced([sent({ server_status: 'failed', fail_reason: 'remote-server-not-found' })])).toBe(false);
        expect(strangerBounced([{ ...sent({ server_status: 'failed', fail_reason: 'policy-violation' }), is_outgoing: false }])).toBe(false);
    });

    it("says ChatPage.qml's lines", () => {
        expect(gateText('ask', 'Kadri')).toBe('Kadri is not a contact yet. Ask first; messages to strangers are not delivered here.');
        expect(gateText('waiting', 'Kadri')).toBe(
            'Waiting for Kadri to accept your contact request. Messages can be sent once they do.',
        );
        expect(gateText('bounced', 'Kadri')).toBe(
            'The server did not deliver your message: Kadri has not accepted you as a contact yet. Ask first.',
        );
    });
});

/** The chat page on the mock, a stranger open, every notify kept. */
async function strangerPage() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await backend.request('mock', 'stranger', {});
    await settle();
    await store.openChat(STRANGER);
    const frames: Array<[string, string, Args]> = [];
    const notify = backend.notify.bind(backend);
    vi.spyOn(backend, 'notify').mockImplementation((m, n, a) => {
        frames.push([m, n, a ?? {}]);
        notify(m, n, a);
    });
    const view = document.createElement('aim-chat-view') as AimChatView;
    const draw = () => {
        const s = store.state;
        view.acc = s.activeAccount;
        view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
        view.messages = s.messages;
    };
    view.store = store;
    draw();
    store.subscribe(draw);
    document.body.appendChild(view);
    await view.updateComplete;
    const gate = () => view.shadowRoot!.querySelector('aim-presence-gate');
    return { backend, store, view, frames, gate };
}

describe('the gate in the chat page', () => {
    it('replaces a stranger’s composer in the Estonian edition, and sends the request', async () => {
        product(true);
        const { backend, store, view, frames, gate } = await strangerPage();
        expect(contactsFirst(store)).toBe(true);
        expect(view.shadowRoot!.querySelector('aim-composer')).toBeNull();
        await gate()!.updateComplete;
        expect(gate()!.shadowRoot!.querySelector('.text')!.textContent).toBe(
            'Kadri Kask is not a contact yet. Ask first; messages to strangers are not delivered here.',
        );
        gate()!.shadowRoot!.querySelector<HTMLButtonElement>('.ask')!.click();
        expect(frames.filter(([m, n]) => m === 'roster' && n === 'add').map(([, , a]) => a)).toEqual([
            { acc: ACC, jid: STRANGER, name: 'Kadri Kask' },
        ]);
        // The mock asks at once and is granted two seconds later.
        await settle();
        await view.updateComplete;
        await gate()!.updateComplete;
        expect(gate()!.shadowRoot!.querySelector('.text')!.textContent).toContain('Waiting for Kadri Kask');
        expect(gate()!.shadowRoot!.querySelector('.ask')).toBeNull();
        await backend.stop();
    });

    it('goes when the setting is off', async () => {
        product(true);
        const { backend, store, view, gate } = await strangerPage();
        store.settings.set('contacts_first', '0');
        await view.updateComplete;
        expect(gate()).toBeNull();
        expect(view.shadowRoot!.querySelector('aim-composer')).not.toBeNull();
        await backend.stop();
    });

    it('is not there in the plain edition, whatever the roster says', async () => {
        product(false);
        const { backend, store, view, gate } = await strangerPage();
        expect(contactsFirst(store)).toBe(false);
        expect(gate()).toBeNull();
        expect(view.shadowRoot!.querySelector('aim-composer')).not.toBeNull();
        await backend.stop();
    });
});

function state(over: Partial<AppState>): AppState {
    return {
        accounts: [],
        accountsKnown: false,
        activeAccount: '',
        connState: {},
        connError: {},
        chats: [],
        roster: [],
        openChat: '',
        messages: [],
        transfers: {},
        uploads: [],
        calls: {},
        callNotices: {},
        mediaEngine: '',
        storageBlocked: true,
        storageStatus: '',
        fatal: '',
        ...over,
    };
}

describe('the welcome screen (A7)', () => {
    it('boots, offers a sign-in with no account, and goes once there is one', () => {
        expect(welcomePhase(state({}))).toBe('boot');
        expect(welcomePhase(state({ storageStatus: 'plaintext', storageBlocked: false }))).toBe('boot');
        expect(welcomePhase(state({ storageStatus: 'plaintext', storageBlocked: false, accountsKnown: true }))).toBe('signin');
        expect(
            welcomePhase(state({ storageStatus: 'plaintext', storageBlocked: false, accountsKnown: true, accounts: [ACC] })),
        ).toBe('done');
        // The storage gate's turn, and a fatal error's.
        expect(welcomePhase(state({ storageStatus: 'locked' }))).toBe('done');
        expect(welcomePhase(state({ fatal: 'x' }))).toBe('done');
    });
});

/**
 * The whole client on the mock with its one account removed, as a fresh
 * install. `before` runs on the store before it opens -- where a test gives
 * the page's sign-in a host of its own.
 */
async function freshShell(before: (store: Store) => void = () => undefined) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    const store = new Store(backend);
    before(store);
    const shell = new AimAppShell();
    shell.store = store;
    document.body.replaceChildren(shell);
    await backend.start();
    await store.begin();
    store.api.accountRemove(ACC);
    await settle();
    await shell.updateComplete;
    return { backend, store, shell };
}

describe('the edition in the shell', () => {
    it('draws the welcome screen with the state sign-in as the one way in', async () => {
        product(true);
        const { backend, shell } = await freshShell();
        const welcome = shell.shadowRoot!.querySelector('aim-eesti-welcome')!;
        expect(welcome).not.toBeNull();
        await welcome.updateComplete;
        expect(welcome.phase).toBe('signin');
        const root = welcome.shadowRoot!;
        expect(root.querySelector('.sso')!.textContent!.trim()).toBe('Sign in with Estonian ID');
        expect(root.querySelector<HTMLImageElement>('.brand img')!.getAttribute('src')).toMatch(/svg/);
        // No Jabber ID anywhere: not a button, not a sheet.
        expect(root.querySelector('.xmpp')).toBeNull();
        expect(root.textContent).not.toContain('XMPP');
        expect(shell.shadowRoot!.querySelector('aim-add-account')).toBeNull();
        // The broker fold is closed while the build's address stands.
        const toggle = root.querySelector<HTMLButtonElement>('.custom-broker')!;
        expect(toggle.textContent!.trim()).toBe('Use custom SSO broker address');
        expect(root.querySelector('.broker-field')).toBeNull();
        await backend.stop();
    });

    it('signs in through the broker typed into the fold, and keeps it', async () => {
        product(true);
        const opened: string[] = [];
        const host: SsoHost = {
            prepare: async () => 'http://127.0.0.1:1/callback',
            open: async (url) => {
                opened.push(url);
                return null;
            },
            cancel: () => undefined,
            post: async () => ({ status: 500, text: '' }),
        };
        const { backend, store, shell } = await freshShell((s) => ssoLogin(s, host));
        const welcome = shell.shadowRoot!.querySelector('aim-eesti-welcome')!;
        await welcome.updateComplete;
        const root = welcome.shadowRoot!;
        root.querySelector<HTMLButtonElement>('.custom-broker')!.click();
        await welcome.updateComplete;
        const field = root.querySelector<HTMLInputElement>('.broker-field')!;
        expect(field.placeholder).toBe(edition.brokerUrl);
        expect(field.value).toBe(edition.brokerUrl);
        // Plain http to somewhere else would carry the password in clear: the button waits.
        field.value = 'http://rig.example';
        field.dispatchEvent(new Event('input'));
        await welcome.updateComplete;
        expect(field.getAttribute('aria-invalid')).toBe('true');
        expect(root.querySelector<HTMLButtonElement>('.sso')!.disabled).toBe(true);
        field.value = 'https://rig.example/ ';
        field.dispatchEvent(new Event('input'));
        await welcome.updateComplete;
        expect(root.querySelector<HTMLButtonElement>('.sso')!.disabled).toBe(false);
        root.querySelector<HTMLButtonElement>('.sso')!.click();
        await settle();
        expect(store.settings.get('sso_broker_url')).toBe('https://rig.example');
        expect(opened).toHaveLength(1);
        expect(opened[0]!.startsWith('https://rig.example/v1/authorize?')).toBe(true);
        // A fresh welcome screen finds the fold open on that address.
        ssoLogin(store).cancel();
        const again = document.createElement('aim-eesti-welcome');
        again.store = store;
        again.phase = 'signin';
        document.body.append(again);
        await again.updateComplete;
        expect(again.shadowRoot!.querySelector('.custom-broker')!.textContent!.trim()).toBe('Use the default SSO broker');
        expect(again.shadowRoot!.querySelector<HTMLInputElement>('.broker-field')!.value).toBe('https://rig.example');
        // "Use the default SSO broker" puts the build's address back, for good.
        again.shadowRoot!.querySelector<HTMLButtonElement>('.custom-broker')!.click();
        await again.updateComplete;
        expect(store.settings.get('sso_broker_url')).toBe('');
        expect(ssoLogin(store).brokerUrl).toBe(edition.brokerUrl);
        expect(again.shadowRoot!.querySelector('.broker-field')).toBeNull();
        again.remove();
        await backend.stop();
    });

    it('shows only the state sign-in in the add-account sheet, with the broker fold', async () => {
        product(true);
        const { backend, store, shell } = await freshShell();
        shell.shadowRoot!.querySelector('aim-account-rail')!.dispatchEvent(new CustomEvent('add-account'));
        await shell.updateComplete;
        const add = shell.shadowRoot!.querySelector('aim-add-account') as AimAddAccount;
        await add.updateComplete;
        const root = add.shadowRoot!;
        expect(root.querySelector('#jid')).toBeNull();
        expect(root.querySelector('#pw')).toBeNull();
        expect(root.querySelector('[role=tablist]')).toBeNull();
        expect(root.textContent).not.toContain('Register');
        expect(root.querySelector('.sso-link')!.textContent!.trim()).toBe('Sign in with Estonian ID');
        root.querySelector<HTMLButtonElement>('.custom-broker')!.click();
        await add.updateComplete;
        const field = root.querySelector<HTMLInputElement>('#broker')!;
        expect(field.placeholder).toBe(edition.brokerUrl);
        field.value = 'http://rig.example';
        field.dispatchEvent(new Event('input'));
        await add.updateComplete;
        expect(root.querySelector<HTMLButtonElement>('.sso-link')!.disabled).toBe(true);
        field.value = 'http://localhost:8080/sso';
        field.dispatchEvent(new Event('input'));
        await add.updateComplete;
        expect(root.querySelector<HTMLButtonElement>('.sso-link')!.disabled).toBe(false);
        expect(store.settings.get('sso_broker_url')).toBe('');
        await backend.stop();
    });

    it('shows none of it in the plain edition', async () => {
        product(false);
        const { backend, store, shell } = await freshShell();
        expect(shell.shadowRoot!.querySelector('aim-eesti-welcome')).toBeNull();
        shell.shadowRoot!.querySelector('aim-account-rail')!.dispatchEvent(new CustomEvent('add-account'));
        await shell.updateComplete;
        const add = shell.shadowRoot!.querySelector('aim-add-account') as AimAddAccount;
        await add.updateComplete;
        expect(add.shadowRoot!.querySelector('.sso-link')).toBeNull();
        expect(add.shadowRoot!.textContent).not.toContain('Estonian');
        // Nor was a sign-in made, or its settings asked for.
        expect(store.settings.has('sso_broker_url')).toBe(false);
        store.ui.open('preferences');
        await settle();
        const overlays = shell.shadowRoot!.querySelector('aim-overlays')!;
        await overlays.updateComplete;
        const prefs = overlays.shadowRoot!.querySelector('aim-preferences')!;
        await prefs.updateComplete;
        expect(prefs.shadowRoot!.querySelector('.contacts-first')).toBeNull();
        await backend.stop();
    });

    it('offers the contacts-first switch in the Estonian Preferences', async () => {
        product(true);
        const { backend, store, shell } = await freshShell();
        store.ui.open('preferences');
        await settle();
        const overlays = shell.shadowRoot!.querySelector('aim-overlays')!;
        await overlays.updateComplete;
        const prefs = overlays.shadowRoot!.querySelector('aim-preferences')!;
        await prefs.updateComplete;
        const box = prefs.shadowRoot!.querySelector<HTMLButtonElement>('.contacts-first')!;
        expect(box.getAttribute('aria-checked')).toBe('true');
        box.click();
        expect(store.settings.get('contacts_first')).toBe('0');
        await backend.stop();
    });
});

describe('the ways in, by build switch (edition.auth)', () => {
    it('the plain client with gov.SSO on shows the state sign-in on its first run and starts it', async () => {
        product(false, { sso: true });
        const opened: string[] = [];
        const host: SsoHost = {
            prepare: async () => 'http://127.0.0.1:1/callback',
            open: async (url) => {
                opened.push(url);
                return null;
            },
            cancel: () => undefined,
            post: async () => ({ status: 500, text: '' }),
        };
        const { backend, shell } = await freshShell((s) => ssoLogin(s, host));
        expect(shell.shadowRoot!.querySelector('aim-eesti-welcome')).toBeNull();
        const welcome = shell.shadowRoot!.querySelector('aim-welcome')!;
        await welcome.updateComplete;
        const ways = [...welcome.shadowRoot!.querySelectorAll<HTMLButtonElement>('button.way')].map((b) => b.className);
        expect(ways.some((c) => c.includes('sso'))).toBe(true);
        expect(ways.some((c) => c.includes('signin'))).toBe(true);
        expect(ways.some((c) => c.includes('scan'))).toBe(true);
        welcome.shadowRoot!.querySelector<HTMLButtonElement>('button.sso')!.click();
        await settle();
        expect(opened).toHaveLength(1);
        expect(opened[0]).toContain('/v1/authorize?');
        // And the add-account sheet keeps its form, with the state sign-in beside it.
        shell.shadowRoot!.querySelector('aim-account-rail')!.dispatchEvent(new CustomEvent('add-account'));
        await shell.updateComplete;
        const add = shell.shadowRoot!.querySelector('aim-add-account') as AimAddAccount;
        await add.updateComplete;
        expect(add.shadowRoot!.querySelector('#jid')).not.toBeNull();
        expect(add.shadowRoot!.querySelector('.sso-link')).not.toBeNull();
        await backend.stop();
    });

    it('the plain client without the password or the device link keeps only what is left', async () => {
        product(false, { password: false, modern: false });
        const { backend, shell } = await freshShell();
        const welcome = shell.shadowRoot!.querySelector('aim-welcome')!;
        await welcome.updateComplete;
        const ways = [...welcome.shadowRoot!.querySelectorAll<HTMLButtonElement>('button.way')].map((b) => b.className);
        expect(ways.some((c) => c.includes('signin') || c.includes('register') || c.includes('scan'))).toBe(false);
        expect(ways.some((c) => c.includes('restore'))).toBe(true);
        // The sheet has no form and no state sign-in either: it says so.
        shell.shadowRoot!.querySelector('aim-account-rail')!.dispatchEvent(new CustomEvent('add-account'));
        await shell.updateComplete;
        const add = shell.shadowRoot!.querySelector('aim-add-account') as AimAddAccount;
        await add.updateComplete;
        expect(add.shadowRoot!.querySelector('#jid')).toBeNull();
        expect(add.shadowRoot!.querySelector('.sso-link')).toBeNull();
        expect(add.shadowRoot!.textContent).toContain('no way to add an account');
        await backend.stop();
    });

    it('the Estonian edition with the password folded back in offers the XMPP account beside the state sign-in', async () => {
        product(true, { password: true });
        const { backend, shell } = await freshShell();
        const welcome = shell.shadowRoot!.querySelector('aim-eesti-welcome')!;
        await welcome.updateComplete;
        const root = welcome.shadowRoot!;
        expect(root.querySelector('.sso')).not.toBeNull();
        expect(root.querySelector('.xmpp')!.textContent!.trim()).toBe('Use an XMPP account');
        root.querySelector<HTMLButtonElement>('.xmpp')!.click();
        await shell.updateComplete;
        const add = shell.shadowRoot!.querySelector('aim-add-account') as AimAddAccount;
        await add.updateComplete;
        expect(add.shadowRoot!.querySelector('#jid')).not.toBeNull();
        expect(add.shadowRoot!.querySelector('.sso-link')).not.toBeNull();
        await backend.stop();
    });

    it('the Estonian edition without gov.SSO leads with the Jabber ID', async () => {
        product(true, { sso: false, password: true });
        const { backend, store, shell } = await freshShell();
        const welcome = shell.shadowRoot!.querySelector('aim-eesti-welcome')!;
        await welcome.updateComplete;
        const root = welcome.shadowRoot!;
        expect(root.querySelector('.sso')).toBeNull();
        expect(root.querySelector('.custom-broker')).toBeNull();
        expect(root.querySelector('.xmpp')!.textContent!.trim()).toBe('Sign in with a Jabber ID');
        // No sign-in wiring either: the broker settings are never asked for.
        expect(store.settings.has('sso_broker_url')).toBe(false);
        await backend.stop();
    });
});

describe('a state sign-in, end to end on the mock', () => {
    /** A host that sends the browser to the stand-in broker and follows its link back. */
    function brokerHost(broker: MockBroker): SsoHost {
        return {
            async prepare() {
                return 'http://127.0.0.1:43123/callback';
            },
            async open(url) {
                const u = new URL(url);
                const page = await broker.handle('GET', '/v1/authorize', u.searchParams, '');
                const link = /class="go" href="([^"]+)"/.exec(page!.body)![1]!.replace(/&amp;/g, '&');
                return link;
            },
            cancel() {},
            async post(url, body) {
                const r = await broker.handle('POST', new URL(url).pathname.replace(/^\/mock-sso/, ''), new URLSearchParams(), body);
                return { status: r!.status, text: r!.body };
            },
        };
    }

    it('adds the account, signs it in and offers the profile screen', async () => {
        product(true);
        edition.brokerUrl = 'http://localhost/mock-sso';
        const { backend, store, shell } = await freshShell((s) => ssoLogin(s, brokerHost(new MockBroker())));
        const frames: Array<[string, string, Args]> = [];
        const notify = backend.notify.bind(backend);
        vi.spyOn(backend, 'notify').mockImplementation((m, n, a) => {
            frames.push([m, n, a ?? {}]);
            notify(m, n, a);
        });
        const welcome = shell.shadowRoot!.querySelector('aim-eesti-welcome')!;
        await welcome.updateComplete;
        welcome.shadowRoot!.querySelector<HTMLButtonElement>('.sso')!.click();
        await settle();
        const sso = ssoLogin(store);
        expect(sso.stage).toBe('done');
        // An ordinary account from here: added and enabled, as AccountsModel::add does it.
        expect(frames.filter(([m]) => m === 'account').map(([m, n, a]) => [m, n, a])).toEqual([
            ['account', 'add', { acc: MOCK_PERSON.jid, password: 'mock-secret-1' }],
            ['account', 'enable', { acc: MOCK_PERSON.jid }],
        ]);
        await settle();
        expect(store.ui.state.sheets.map((s) => [s.kind, s.props])).toEqual([['profile-setup', { acc: MOCK_PERSON.jid }]]);
        // And the welcome screen has made way for the account.
        await shell.updateComplete;
        expect(shell.shadowRoot!.querySelector('aim-eesti-welcome')).toBeNull();
        const overlays = shell.shadowRoot!.querySelector('aim-overlays')!;
        await overlays.updateComplete;
        const sheet = overlays.shadowRoot!.querySelector('aim-profile-setup')!;
        await sheet.updateComplete;
        expect(sheet.shadowRoot!.querySelector<HTMLInputElement>('.name')!.value).toBe('Mari Maasikas');
        expect(sheet.shadowRoot!.querySelector('.broker')).not.toBeNull();
        expect(sheet.shadowRoot!.querySelector<HTMLInputElement>('.listed')!.checked).toBe(false);
        sheet.shadowRoot!.querySelector<HTMLButtonElement>('.save')!.click();
        await settle();
        await settle();
        // Every write answered: the sheet has closed itself.
        expect(store.ui.state.sheets).toEqual([]);
        expect(await backend.request('nick', 'get', { acc: MOCK_PERSON.jid, jid: MOCK_PERSON.jid })).toBe('Mari Maasikas');
        await backend.stop();
    });

    it('refuses a credential this build cannot use', async () => {
        product(true);
        const host: SsoHost = {
            prepare: async () => 'http://127.0.0.1:1/callback',
            open: async (_url, pending) => `http://127.0.0.1:1/callback?code=c&state=${pending.state}`,
            cancel: () => undefined,
            post: async () => ({
                status: 200,
                text: JSON.stringify({ jid: 'x@another.im', credential: { type: 'bearer', secret: 't' }, display_name: '' }),
            }),
        };
        const { backend, store } = await freshShell((s) => ssoLogin(s, host));
        const add = vi.spyOn(store.api, 'accountAdd');
        await ssoLogin(store).start();
        expect(ssoLogin(store).stage).toBe('error');
        expect(ssoLogin(store).error).toBe('The sign-in service returned a bearer credential, which this build cannot use yet.');
        expect(add).not.toHaveBeenCalled();
        await backend.stop();
    });
});

describe('the stand-in broker', () => {
    const query = (over: Record<string, string> = {}) =>
        new URLSearchParams({
            client_id: 'another-im-qt',
            response_type: 'code',
            redirect_uri: 'http://localhost:5173/?sso=callback',
            state: 'a'.repeat(22),
            code_challenge_method: 'S256',
            ui_locales: 'et',
            ...over,
        });

    it('checks what the real one checks, and spends a code on the first try', async () => {
        const broker = new MockBroker();
        const verifier = 'v'.repeat(43);
        const challenge = await pkceChallenge(verifier);
        expect((await broker.handle('GET', '/v1/authorize', query({ client_id: '' }), ''))!.status).toBe(401);
        expect((await broker.handle('GET', '/v1/authorize', query({ code_challenge: 'short' }), ''))!.body).toContain(
            'error=invalid_request',
        );
        const page = await broker.handle('GET', '/v1/authorize', query({ code_challenge: challenge }), '');
        const link = /class="go" href="([^"]+)"/.exec(page!.body)![1]!.replace(/&amp;/g, '&');
        const back = new URL(link);
        expect(back.searchParams.get('sso')).toBe('callback');
        expect(back.searchParams.get('state')).toBe('a'.repeat(22));
        const code = back.searchParams.get('code')!;
        const token = (v: string) =>
            broker.handle(
                'POST',
                '/v1/token',
                new URLSearchParams(),
                JSON.stringify({
                    grant_type: 'authorization_code',
                    client_id: 'another-im-qt',
                    code,
                    code_verifier: v,
                    redirect_uri: 'http://localhost:5173/?sso=callback',
                }),
            );
        const wrong = await token('w'.repeat(43));
        expect(JSON.parse(wrong!.body)).toEqual({ error: 'invalid_grant', error_description: 'PKCE verification failed' });
        // Spent by the wrong verifier, so the right one is too late.
        expect(JSON.parse((await token(verifier))!.body).error_description).toBe('code already used');
    });
});
