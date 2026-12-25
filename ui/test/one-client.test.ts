// @vitest-environment happy-dom
import { privacyChoices } from '../src/state/privacy-choices.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MOCK_PERSON, MockBroker } from '../src/protocol/mock/sso-broker.js';
import { defaultAuth, buildConfig, type AuthSource } from '../src/build-config.js';
import { Store } from '../src/state/store.js';
import { contactsFirst } from '../src/state/presence-gate.js';
import { openSelfChat, withSelfRow } from '../src/state/self-chat.js';
import { ssoLogin, type SsoHost } from '../src/state/sso.js';
import { brokerLabel, type AimSignInCard } from '../src/views/signin-card.js';
import { AimAppShell } from '../src/views/app-shell.js';
import '../src/views/features.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimAddAccount } from '../src/views/add-account.js';
import { WAIT } from './timing.js';

/*
 * The one client (docs/one-client.md, the superproject's ONE-CLIENT.md):
 * the organisation way in is every build's, the profile screen follows every
 * broker sign-in, and the contacts-first gate is a preference off until set.
 * These are the Estonian edition's cases, kept for the client that replaced
 * it.
 */

const ACC = 'ann@another.im';
const STRANGER = 'kadri.kask@another.im';
const saved = { ...buildConfig };

/** One build with its sign-in buttons (`AUTH_SOURCES`), both by default. */
function build(sources: AuthSource[] = ['xmpp', 'sso']): void {
    buildConfig.sources = sources;
    buildConfig.auth = defaultAuth(sources);
}

afterEach(() => {
    Object.assign(buildConfig, saved);
    document.body.replaceChildren();
});


/** The welcome screen's sign-in card in a shell, rendered. */
async function cardOf(shell: AimAppShell): Promise<AimSignInCard> {
    const welcome = shell.shadowRoot!.querySelector('aim-welcome')!;
    await welcome.updateComplete;
    // I have an account opens the card.
    welcome.shadowRoot!.querySelector<HTMLButtonElement>('.have')?.click();
    await welcome.updateComplete;
    const card = welcome.shadowRoot!.querySelector('aim-signin-card')!;
    await card.updateComplete;
    return card;
}

/** The add-account sheet's card, opened as the list header's menu opens it. */
async function sheetCardOf(shell: AimAppShell): Promise<AimSignInCard> {
    shell.shadowRoot!.querySelector('aim-chat-list')!.dispatchEvent(new CustomEvent('add-account', { bubbles: true, composed: true }));
    await shell.updateComplete;
    const add = shell.shadowRoot!.querySelector('aim-add-account') as AimAddAccount;
    await add.updateComplete;
    const card = add.shadowRoot!.querySelector('aim-signin-card')!;
    await card.updateComplete;
    return card;
}

const ways = (card: AimSignInCard) =>
    [...card.shadowRoot!.querySelectorAll<HTMLButtonElement>('button.way')].map((b) => b.className.split(' ').at(-1));

/** Pick "Another broker…" in the broker screen's chooser, which reveals the address field. */
async function chooseOtherBroker(card: AimSignInCard) {
    const choice = card.shadowRoot!.querySelector<HTMLSelectElement>('#broker-choice')!;
    choice.value = '*';
    choice.dispatchEvent(new Event('change'));
    await card.updateComplete;
}

async function typeInto(card: AimSignInCard, selector: string, value: string) {
    const field = card.shadowRoot!.querySelector<HTMLInputElement>(selector)!;
    field.value = value;
    field.dispatchEvent(new Event('input'));
    await card.updateComplete;
}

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
    // The welcome screen once the list has none.
    await vi.waitFor(async () => {
        await shell.updateComplete;
        expect(store.state.accounts).toEqual([]);
        expect(shell.shadowRoot!.querySelector('aim-welcome')).not.toBeNull();
    }, WAIT);
    return { backend, store, shell };
}

function recordingHost(opened: string[]): SsoHost {
    return {
        prepare: async () => 'http://127.0.0.1:1/callback',
        open: async (url) => {
            opened.push(url);
            return null;
        },
        cancel: () => undefined,
        post: async () => ({ status: 500, text: '' }),
    };
}

describe('the organisation way in', () => {
    it('is one of the welcome card\'s buttons wherever a broker is configured, on the plain screen', async () => {
        build();
        buildConfig.brokerNamed = true;
        const { backend, shell } = await freshShell();
        const welcome = shell.shadowRoot!.querySelector('aim-welcome')!;
        expect(welcome.hasAttribute('eesti')).toBe(false);
        expect(welcome.shadowRoot!.querySelector('.wordmark')!.textContent).toBe('another.im');
        // The restore and the sign-up are the welcome's own buttons.
        expect(welcome.shadowRoot!.querySelector('.create')).not.toBeNull();
        expect(welcome.shadowRoot!.querySelector('.restore')).not.toBeNull();
        const card = await cardOf(shell);
        // The import's way in once libtacky said it has it (library version's features).
        await vi.waitFor(async () => {
            await card.updateComplete;
            expect(ways(card)).toEqual(['qr', 'conversations', 'sso']);
        }, WAIT);
        expect(card.shadowRoot!.querySelector('.sso')!.textContent!.trim()).toBe('Sign in through your organisation');
        // The broker screen: the chooser names the build's broker while its address stands.
        card.shadowRoot!.querySelector<HTMLButtonElement>('.sso')!.click();
        await card.updateComplete;
        expect(card.shadowRoot!.querySelector('h2')!.textContent!.trim()).toBe('Sign in through your organisation');
        const choice = card.shadowRoot!.querySelector<HTMLSelectElement>('#broker-choice')!;
        expect(choice.value).toBe(buildConfig.brokerUrl);
        expect(choice.options[0]!.textContent).toBe(brokerLabel(buildConfig.brokerUrl));
        expect(card.shadowRoot!.querySelector('#broker')).toBeNull();
        expect(card.shadowRoot!.querySelector('.sso-go')!.textContent!.trim()).toBe('Continue');
        await backend.stop();
    });

    it('is hidden while no broker is configured (the compiled-in one answers nobody), and shown once the setting names one', async () => {
        build();
        buildConfig.brokerNamed = false;
        const { backend, store, shell } = await freshShell();
        const card = await cardOf(shell);
        expect(card.shadowRoot!.querySelector('.sso')).toBeNull();
        await vi.waitFor(async () => {
            await card.updateComplete;
            expect(ways(card)).toEqual(['qr', 'conversations']);
        }, WAIT);
        expect(ssoLogin(store).configured).toBe(false);
        store.settings.set('sso_broker_url', 'https://sso.example.org');
        await vi.waitFor(async () => {
            await card.updateComplete;
            expect(ways(card)).toEqual(['qr', 'conversations', 'sso']);
        }, WAIT);
        expect(ssoLogin(store).configured).toBe(true);
        await backend.stop();
    });

    it('a locked-down build has it alone: no Jabber, no sign-up, in the sheet too', async () => {
        build(['sso']);
        buildConfig.brokerNamed = true;
        const { backend, shell } = await freshShell();
        const welcome = shell.shadowRoot!.querySelector('aim-welcome')!;
        await welcome.updateComplete;
        // The restore of a backup is not a sign-in: a fresh install keeps it, as the welcome's button.
        expect(welcome.shadowRoot!.querySelector('.restore')).not.toBeNull();
        expect(welcome.shadowRoot!.querySelector('.create')).toBeNull();
        const card = await cardOf(shell);
        expect(ways(card)).toEqual(['sso']);
        expect(card.shadowRoot!.querySelector('#address')).toBeNull();
        expect(card.shadowRoot!.querySelector('.register')).toBeNull();
        const sheet = await sheetCardOf(shell);
        expect(sheet.closable).toBe(true);
        expect(ways(sheet)).toEqual(['sso']);
        await backend.stop();
    });

    it('signs in through the build\'s broker, and through another typed into the fold, which is kept', async () => {
        build(['sso']);
        buildConfig.brokerNamed = true;
        const opened: string[] = [];
        const { backend, store, shell } = await freshShell((s) => ssoLogin(s, recordingHost(opened)));
        const card = await cardOf(shell);
        card.shadowRoot!.querySelector<HTMLButtonElement>('.sso')!.click();
        await card.updateComplete;
        card.shadowRoot!.querySelector<HTMLButtonElement>('.sso-go')!.click();
        await vi.waitFor(() => expect(opened).toHaveLength(1), WAIT);
        expect(opened[0]!.startsWith(`${buildConfig.brokerUrl}/v1/authorize?`)).toBe(true);
        expect(store.settings.get('sso_broker_url')).toBe('');
        await card.updateComplete;
        expect(card.shadowRoot!.querySelector('.sso-cancel')).not.toBeNull();
        ssoLogin(store).cancel();
        await card.updateComplete;
        // Another broker: plain http to somewhere else would carry the password in clear, so the button waits.
        await chooseOtherBroker(card);
        expect(card.shadowRoot!.querySelector<HTMLInputElement>('#broker')!.placeholder).toBe(buildConfig.brokerUrl);
        await typeInto(card, '#broker', 'http://rig.example');
        expect(card.shadowRoot!.querySelector<HTMLInputElement>('#broker')!.getAttribute('aria-invalid')).toBe('true');
        expect(card.shadowRoot!.querySelector<HTMLButtonElement>('.sso-go')!.disabled).toBe(true);
        await typeInto(card, '#broker', 'https://sso.ptr.another.im/ ');
        card.shadowRoot!.querySelector<HTMLButtonElement>('.sso-go')!.click();
        await vi.waitFor(() => expect(opened).toHaveLength(2), WAIT);
        expect(opened[1]!.startsWith('https://sso.ptr.another.im/v1/authorize?')).toBe(true);
        expect(store.settings.get('sso_broker_url')).toBe('https://sso.ptr.another.im');
        // A fresh card finds "Another broker…" chosen, with that address; the build's puts it back for good.
        ssoLogin(store).cancel();
        const again = document.createElement('aim-signin-card');
        again.store = store;
        again.stage = 'sso';
        document.body.append(again);
        await again.updateComplete;
        expect(again.shadowRoot!.querySelector<HTMLSelectElement>('#broker-choice')!.value).toBe('*');
        expect(again.shadowRoot!.querySelector<HTMLInputElement>('#broker')!.value).toBe('https://sso.ptr.another.im');
        const choice = again.shadowRoot!.querySelector<HTMLSelectElement>('#broker-choice')!;
        choice.value = buildConfig.brokerUrl;
        choice.dispatchEvent(new Event('change'));
        await again.updateComplete;
        expect(store.settings.get('sso_broker_url')).toBe('');
        expect(ssoLogin(store).brokerUrl).toBe(buildConfig.brokerUrl);
        again.remove();
        await backend.stop();
    });

    it('a build without the sso source leads with the address and never asks for the broker', async () => {
        build(['xmpp']);
        const { backend, store, shell } = await freshShell();
        const card = await cardOf(shell);
        expect(card.shadowRoot!.querySelector('.sso')).toBeNull();
        expect(card.shadowRoot!.textContent).not.toContain('organisation');
        expect(card.shadowRoot!.querySelector('#address')).not.toBeNull();
        expect(store.settings.has('sso_broker_url')).toBe(false);
        await backend.stop();
    });
});

/** The chat page on the mock, a stranger open, every notify kept. */
async function strangerPage() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await backend.request('mock', 'stranger', {});
    await vi.waitFor(() => expect(store.state.chats.some((c) => c.jid === STRANGER)).toBe(true), WAIT);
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

describe('the contacts-first gate, a preference in every build', () => {
    it('is off until set: a stranger keeps their composer', async () => {
        const { backend, store, view, gate } = await strangerPage();
        expect(contactsFirst(store, ACC)).toBe(false);
        expect(gate()).toBeNull();
        expect(view.shadowRoot!.querySelector('aim-composer')).not.toBeNull();
        await backend.stop();
    });

    it('once on, replaces a stranger\'s composer and sends the request', async () => {
        const { backend, store, view, frames, gate } = await strangerPage();
        privacyChoices(store).set(ACC, 'contacts_first', true);
        await view.updateComplete;
        expect(contactsFirst(store, ACC)).toBe(true);
        expect(view.shadowRoot!.querySelector('aim-composer')).toBeNull();
        await gate()!.updateComplete;
        expect(gate()!.shadowRoot!.querySelector('.text')!.textContent).toBe(
            // Her name is the one her message carried: her address beside it (state/stranger-name.ts).
            'Kadri Kask (kadri.kask@another.im) is not a contact yet. Send a request first.',
        );
        gate()!.shadowRoot!.querySelector<HTMLButtonElement>('.ask')!.click();
        // Her own name is offered, never copied unasked (state/contact-name.ts): nothing goes out before the dialog is answered.
        const adds = () => frames.filter(([m, n]) => m === 'roster' && n === 'add').map(([, , a]) => a);
        expect(adds()).toEqual([]);
        // Asked once roster identify has said hers is a person's address.
        const d = await vi.waitFor(() => {
            const x = store.ui.state.dialog;
            expect(x).not.toBeNull();
            return x!;
        }, WAIT);
        expect(d.type === 'prompt' && [d.value, d.address]).toEqual(['Kadri Kask', STRANGER]);
        if (d.type === 'prompt') d.resolve('Kadri Kask');
        await vi.waitFor(() => expect(adds()).toEqual([{ acc: ACC, jid: STRANGER, name: 'Kadri Kask' }]), WAIT);
        // The mock asks at once and is granted two seconds later.
        await vi.waitFor(async () => {
            await view.updateComplete;
            await gate()!.updateComplete;
            expect(gate()!.shadowRoot!.querySelector('.text')!.textContent).toContain('You can write once Kadri Kask');
        }, WAIT);
        privacyChoices(store).set(ACC, 'contacts_first', false);
        await view.updateComplete;
        expect(gate()).toBeNull();
        await backend.stop();
    });

    it('is a switch on every account\'s page, "Send messages to strangers", read inverted: on to begin with (the gate off), and turning it off writes 1', async () => {
        build();
        // The account's own since libtacky issue #88: on its page under Accounts, so the mock keeps its account.
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        const store = new Store(backend);
        const shell = new AimAppShell();
        shell.store = store;
        document.body.replaceChildren(shell);
        await backend.start();
        await store.begin();
        await vi.waitFor(() => expect(store.state.accounts).toEqual([ACC]), WAIT);
        // Since 2026-11-29 the switch asks the opposite question: on is the gate off.
        const acc = ACC;
        store.ui.open('preferences', { section: 'accounts', acc, card: 'strangers' });
        const overlays = shell.shadowRoot!.querySelector('aim-overlays')!;
        const box = await vi.waitFor(async () => {
            await overlays.updateComplete;
            const prefs = overlays.shadowRoot!.querySelector('aim-preferences')!;
            await prefs.updateComplete;
            const b = prefs.shadowRoot!.querySelector<HTMLButtonElement>('.contacts-first');
            expect(b).not.toBeNull();
            return b!;
        }, WAIT);
        expect(box.closest('.row')!.querySelector('.title')!.textContent).toBe('Send messages to strangers');
        expect(box.getAttribute('aria-checked')).toBe('true');
        box.click();
        expect(privacyChoices(store).on(acc, 'contacts_first')).toBe(true);
        await vi.waitFor(async () => expect(await store.api.wire.setting.get({ acc, key: 'contacts_first' })).toBe('1'), WAIT);
        // And back on: the gate off again.
        const prefs = overlays.shadowRoot!.querySelector('aim-preferences')!;
        await vi.waitFor(async () => {
            await prefs.updateComplete;
            expect(prefs.shadowRoot!.querySelector('.contacts-first')!.getAttribute('aria-checked')).toBe('false');
        }, WAIT);
        prefs.shadowRoot!.querySelector<HTMLButtonElement>('.contacts-first')!.click();
        expect(privacyChoices(store).on(acc, 'contacts_first')).toBe(false);
        await vi.waitFor(async () => expect(await store.api.wire.setting.get({ acc, key: 'contacts_first' })).toBe('0'), WAIT);
        await backend.stop();
    });
    it('never stands in the chat with ourselves, which the server always delivers, and a message to it sends (the user, 2026-10-31)', async () => {
        // "self contact 'is not a contact yet, ask first; messages to strangers not delivered here' and it's impossible to send":
        // our own bare JID has no roster item, so it looked like a stranger's chat.
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        privacyChoices(store).set(ACC, 'contacts_first', true);
        await openSelfChat(store, ACC);
        const view = document.createElement('aim-chat-view') as AimChatView;
        const draw = () => {
            const s = store.state;
            view.acc = s.activeAccount;
            // No row from the backend until the first message: the synthetic one stands in.
            view.chat = withSelfRow(s.chats, s.activeAccount, s.openChat).find((c) => c.jid === s.openChat) ?? null;
            view.messages = s.messages;
        };
        view.store = store;
        draw();
        store.subscribe(draw);
        document.body.appendChild(view);
        await view.updateComplete;
        expect(store.state.openChat).toBe(ACC);
        expect(view.shadowRoot!.querySelector('aim-presence-gate')).toBeNull();
        const composer = view.shadowRoot!.querySelector('aim-composer')!;
        expect(composer).not.toBeNull();
        expect(composer.hasAttribute('disabled')).toBe(false);
        composer.dispatchEvent(new CustomEvent('draft-input', { detail: { text: 'note to self' } }));
        composer.dispatchEvent(new CustomEvent('compose', { detail: { body: 'note to self', mentions: [] } }));
        await vi.waitFor(() => {
            const sent = store.state.messages.filter((m) => m.is_outgoing && m.content?.body === 'note to self');
            expect(sent).toHaveLength(1);
            expect(sent[0]!.server_status).not.toBe('failed');
        }, WAIT);
        await view.updateComplete;
        // Still no gate once the row is real.
        expect(view.chat?.jid).toBe(ACC);
        expect(view.shadowRoot!.querySelector('aim-presence-gate')).toBeNull();
        expect(view.shadowRoot!.querySelector('aim-composer')).not.toBeNull();
        view.remove();
        await backend.stop();
    });
});

describe('a broker sign-in, end to end on the mock', () => {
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

    it('adds the account, signs it in and offers the profile screen, in every build', async () => {
        build();
        buildConfig.brokerUrl = 'http://localhost/mock-sso';
        const { backend, store, shell } = await freshShell((s) => ssoLogin(s, brokerHost(new MockBroker())));
        const frames: Array<[string, string, Args]> = [];
        const notify = backend.notify.bind(backend);
        vi.spyOn(backend, 'notify').mockImplementation((m, n, a) => {
            frames.push([m, n, a ?? {}]);
            notify(m, n, a);
        });
        const card = await cardOf(shell);
        card.shadowRoot!.querySelector<HTMLButtonElement>('.sso')!.click();
        await card.updateComplete;
        card.shadowRoot!.querySelector<HTMLButtonElement>('.sso-go')!.click();
        await vi.waitFor(() => expect(ssoLogin(store).stage).toBe('done'), WAIT);
        // An ordinary account from here: added and enabled, as AccountsModel::add does it.
        await vi.waitFor(() => expect(frames.filter(([m]) => m === 'account').map(([m, n, a]) => [m, n, a])).toEqual([
            ['account', 'add', { acc: MOCK_PERSON.jid, password: 'mock-secret-1' }],
            ['account', 'enable', { acc: MOCK_PERSON.jid }],
        ]), WAIT);
        await vi.waitFor(() => expect(store.ui.state.sheets.map((s) => [s.kind, s.props])).toEqual([['profile-setup', { acc: MOCK_PERSON.jid }]]), WAIT);
        // And the welcome screen has made way for the account.
        await vi.waitFor(async () => {
            await shell.updateComplete;
            expect(shell.shadowRoot!.querySelector('aim-welcome')).toBeNull();
        }, WAIT);
        await backend.stop();
    });

    it('puts an account added from the sheet in front once it connected (#22)', async () => {
        build();
        buildConfig.brokerUrl = 'http://localhost/mock-sso';
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        const store = new Store(backend);
        ssoLogin(store, brokerHost(new MockBroker()));
        const shell = new AimAppShell();
        shell.store = store;
        document.body.replaceChildren(shell);
        await backend.start();
        await store.begin();
        await shell.updateComplete;
        expect(store.state.activeAccount).toBe(ACC);
        const card = await sheetCardOf(shell);
        card.shadowRoot!.querySelector<HTMLButtonElement>('.sso')!.click();
        await card.updateComplete;
        card.shadowRoot!.querySelector<HTMLButtonElement>('.sso-go')!.click();
        await vi.waitFor(() => expect(ssoLogin(store).stage).toBe('done'), WAIT);
        await vi.waitFor(() => expect(store.state.accounts).toContain(MOCK_PERSON.jid), WAIT);
        // In front once it connected: the mock says so half a second after it was enabled.
        await vi.waitFor(() => expect(store.state.activeAccount).toBe(MOCK_PERSON.jid), WAIT);
        await backend.stop();
    });
});
