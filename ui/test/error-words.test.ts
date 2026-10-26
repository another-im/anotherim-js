// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackendError } from '../src/protocol/backend.js';
import { TackyApi } from '../src/protocol/api.js';
import type { Message } from '../src/protocol/model.js';
import { HISTORY } from '../src/protocol/mock/fixtures.js';
import { Attachments } from '../src/state/attachments.js';
import { drafts } from '../src/state/drafts.js';
import { ChatHistory } from '../src/state/history.js';
import { USE_THREADS } from '../src/state/preferences.js';
import { Push, WEBPUSH_NS, type PushEnv } from '../src/state/push.js';
import type { PushRecord } from '../src/push/keystore.js';
import { Store } from '../src/state/store.js';
import { threads } from '../src/state/threads.js';
import { BridgeSource, PopupHost, type Port } from '../src/state/xml-console-window.js';
import { openAttachMenu } from '../src/views/attach-menu.js';
import { menuItems } from '../src/views/menus.js';
import '../src/views/presence-sheet.js';
import '../src/views/preferences.js';
import '../src/views/sheets/poll-create.js';
import '../src/views/sheets/send-location.js';
import '../src/views/sheets/share-contact.js';
import { fakeBackend, flush } from './fake-transport.js';
import { overlaysFor, reply, rig, sheetEl, shadow, tick, type, until, type Rig } from './views2-cov-helpers.js';

/*
 * A refusal says the backend's words and nothing else. A failed request
 * rejects with a BackendError whose message starts with the request's name
 * ("message.send_dice: ...") for the console; every place that shows the
 * failure to the reader -- a toast, a sheet's error line, a row, a status --
 * shows only what came after it (errorText). Each test here refuses one
 * request the way the backend does and reads what the page shows.
 */

const PAVEL = 'pavel@another.im';
const MIRA = 'mira@example.org';
const ROOM = 'tacky@conference.another.im';
const ACC = 'ann@another.im';

const g = globalThis as { __TAURI_INTERNALS__?: unknown };

afterEach(() => {
    document.body.innerHTML = '';
    delete g.__TAURI_INTERNALS__;
    vi.restoreAllMocks();
});

/** `m.n` refused with `words`, as the backend's error reply arrives: a BackendError named after the request. */
function refuse(r: Rig, m: string, n: string, words: string): void {
    r.answer(m, n, () => {
        throw new BackendError(m, n, words);
    });
}

describe('toasts', () => {
    it('a die the backend will not roll', async () => {
        const r = await rig();
        await r.store.openChat(PAVEL);
        refuse(r, 'message', 'send_dice', 'not in this room');
        const chat = r.store.state.chats.find((c) => c.jid === PAVEL)!;
        openAttachMenu(r.store, r.acc, chat, { x: 0, y: 0 }, () => undefined);
        r.store.ui.state.menu!.items.find((i) => i.label === 'Dice')!.run();
        r.store.ui.state.menu!.items[0]!.run();
        await until(() => r.store.ui.state.toast !== '');
        expect(r.store.ui.state.toast).toBe('not in this room');
        await r.stop();
    });

    it('a caption the backend will not change', async () => {
        const r = await rig({ hostUploads: true });
        await r.store.openChat(PAVEL);
        const d = drafts(r.store);
        d.attach(r.acc, PAVEL, [new File(['a'], 'a.png', { type: 'image/png' })]);
        d.setText(r.acc, PAVEL, 'first words');
        d.send(r.acc, PAVEL);
        const mine = (m: Message) => m.is_outgoing && m.content?.type === 'media' && m.content.caption === 'first words';
        await until(() => r.store.state.messages.some(mine));
        const chat = r.store.state.chats.find((c) => c.jid === PAVEL)!;
        const row = r.store.state.messages.find(mine)!;
        menuItems('message', { acc: r.acc, chat, message: row }, r.store)
            .find((i) => i.label === 'Edit caption')!
            .run();
        refuse(r, 'message', 'set_caption', 'too late to edit');
        d.setText(r.acc, PAVEL, 'other words');
        d.send(r.acc, PAVEL);
        await until(() => r.store.ui.state.toast !== '');
        expect(r.store.ui.state.toast).toBe('too late to edit');
        await r.stop();
    });

    it('a thread the backend cannot name', async () => {
        const r = await rig();
        r.store.settings.set(USE_THREADS, '1');
        await r.store.openChat(MIRA);
        await tick(20);
        refuse(r, 'message', 'thread_id', 'no such message');
        const root = HISTORY[MIRA]!.find((m) => m.own_id === 'oid-mallard')!;
        await threads(r.store).open(root);
        expect(r.store.ui.state.toast).toBe('no such message');
        expect(threads(r.store).pane).toBeNull();
        await r.stop();
    });
});

describe('Settings', () => {
    type Prefs = HTMLElement & { updateComplete: Promise<unknown> };

    async function prefs(r: Rig, section: string) {
        const overlays = await overlaysFor(r.store);
        r.store.ui.open('preferences', { section });
        const el = await sheetEl<Prefs>(overlays, 'aim-preferences');
        await tick(30);
        await el.updateComplete;
        return el.shadowRoot!;
    }

    it('an auto-download host that cannot be forgotten', async () => {
        const r = await rig({ hostUploads: true });
        await r.store.setAutofetchHost('files.example.org', true);
        refuse(r, 'autofetch', 'remove', 'the list is locked');
        const root = await prefs(r, 'storage');
        root.querySelector<HTMLButtonElement>('.autofetch-host')!.click();
        await until(() => r.store.ui.state.toast !== '');
        expect(r.store.ui.state.toast).toBe('the list is locked');
        expect(r.store.state.autofetchHosts).toEqual(['files.example.org']);
        await r.stop();
    });

    it("one of the app's certificates that cannot be forgotten", async () => {
        g.__TAURI_INTERNALS__ = {};
        const r = await rig();
        r.answer('setting', 'certificates', () => [{ host: 'xmpp.example.org', sha256: 'AB:CD', ignore_until: 0, expired: false }]);
        refuse(r, 'setting', 'untrust_certificate', 'the pin store is read-only');
        const root = await prefs(r, 'advanced');
        await until(() => !!root.querySelector('.app-certificates .cert'));
        root.querySelector<HTMLButtonElement>('.app-certificates .cert')!.click();
        await until(() => !!r.store.ui.state.dialog);
        reply(r.store, true);
        await until(() => r.store.ui.state.toast !== '');
        expect(r.store.ui.state.toast).toBe('the pin store is read-only');
        await r.stop();
    });

    it("sent files the shell cannot clear: the shell's own words", async () => {
        const r = await rig({ hostUploads: true });
        r.transport.files.outboxTrim = async () => {
            throw new Error('the folder is busy');
        };
        const root = await prefs(r, 'storage');
        root.querySelector<HTMLButtonElement>('.clear-sent-files')!.click();
        await until(() => !!r.store.ui.state.dialog);
        reply(r.store, true);
        await until(() => r.store.ui.state.toast !== '');
        expect(r.store.ui.state.toast).toBe('the folder is busy');
        await r.stop();
    });
});

describe("a sheet's error line", () => {
    it('a status the backend will not set', async () => {
        const { transport, backend } = await fakeBackend();
        const el = document.createElement('aim-presence-sheet') as HTMLElement & { store: Store; acc: string; updateComplete: Promise<unknown> };
        el.store = new Store(backend);
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        el.shadowRoot!.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await flush();
        transport.answer('mood', 'get', { jid: ACC, mood: '', text: '', received: 0 });
        await flush();
        transport.fail('presence', 'set', 'not connected');
        await flush();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.error')!.textContent!.trim()).toBe('not connected');
    });

    it('a poll the backend will not send', async () => {
        const r = await rig();
        const overlays = await overlaysFor(r.store);
        r.store.ui.open('poll-create', { jid: PAVEL });
        const el = await sheetEl<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-poll-create');
        const root = await shadow(el);
        refuse(r, 'polls', 'send', 'no polls here');
        type(root.querySelector('input.question'), 'Q');
        const options = [...root.querySelectorAll<HTMLInputElement>('input.option-text')];
        type(options[0], 'a');
        type(options[1], 'b');
        await el.updateComplete;
        root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await until(() => !!root.querySelector('[role=alert]'));
        expect(root.querySelector('[role=alert]')!.textContent).toBe('no polls here');
        await r.stop();
    });

    async function shareSheet(r: Rig, props: Record<string, unknown>) {
        const overlays = await overlaysFor(r.store);
        r.store.ui.open('share-contact', props);
        return shadow(await sheetEl(overlays, 'aim-share-contact'));
    }

    it("a contact's card the backend will not send, from the attach menu", async () => {
        const r = await rig();
        refuse(r, 'message', 'send_contact', 'room is closed');
        const root = await shareSheet(r, { jid: PAVEL });
        root.querySelector<HTMLButtonElement>(`button.pick[data-jid="${MIRA}"]`)!.click();
        await until(() => !!root.querySelector('.error'));
        expect(root.querySelector('.error')!.textContent).toBe('room is closed');
        await r.stop();
    });

    it("a contact's card the backend will not send, from the contact's page", async () => {
        const r = await rig();
        refuse(r, 'message', 'send_contact', 'room is closed');
        const root = await shareSheet(r, { contact: PAVEL });
        root.querySelector<HTMLButtonElement>(`button.pick[data-jid="${ROOM}"]`)!.click();
        await until(() => !!root.querySelector('.error'));
        expect(root.querySelector('.error')!.textContent).toBe('room is closed');
        await r.stop();
    });

    it('a place the backend will not send', async () => {
        const r = await rig();
        refuse(r, 'message', 'send_location', 'the server is away');
        const overlays = await overlaysFor(r.store);
        r.store.ui.open('send-location', { jid: PAVEL, fix: { lat: 1, lon: 2, accuracy: 3 } });
        const root = await shadow(await sheetEl(overlays, 'aim-send-location'));
        root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await until(() => !!root.querySelector('[role=alert]'));
        expect(root.querySelector('[role=alert]')!.textContent).toBe('the server is away');
        await r.stop();
    });
});

describe('rows and states', () => {
    it("history that cannot be read: the pill's words", async () => {
        const { transport, backend } = await fakeBackend();
        const history = new ChatHistory(backend, new TackyApi(backend));
        const done = history.open(ACC, PAVEL, false);
        transport.fail('message', 'history', 'item-not-found');
        await done;
        await flush();
        expect(history.state.loadError).toBe('item-not-found');
    });

    it('a file sent from the browser tab whose upload slot is refused: the row says why', async () => {
        const r = await rig();
        await r.store.openChat(PAVEL);
        refuse(r, 'message', 'upload_slot', 'file too large');
        r.store.sendFile([new File(['%PDF'], 'a.pdf', { type: 'application/pdf' })]);
        await until(() => !!r.store.state.uploads[0]?.error);
        expect(r.store.state.uploads[0]!.error).toBe('file too large');
        await r.stop();
    });

    it("an album's file whose upload slot is refused: the row says why", async () => {
        const r = await rig();
        await r.store.openChat(PAVEL);
        refuse(r, 'message', 'upload_slot', 'file too large');
        r.store.sendAlbum([new File(['%PDF'], 'a.pdf', { type: 'application/pdf' }), new File(['%PDF'], 'b.pdf', { type: 'application/pdf' })], '');
        await until(() => r.store.state.uploads.some((u) => !!u.error));
        expect(r.store.state.uploads.find((u) => !!u.error)!.error).toBe('file too large');
        await r.stop();
    });

    it('a direct file the backend cannot read: the attachment says why', async () => {
        const api = {
            fileRead: async () => {
                throw new BackendError('file', 'read', 'no such file');
            },
        } as unknown as TackyApi;
        const att = new Attachments(api, () => undefined);
        att.want('p2p:dead/x.bin');
        await until(() => att.get('p2p:dead/x.bin')?.state === 'failed');
        expect(att.get('p2p:dead/x.bin')).toMatchObject({ state: 'failed', error: 'no such file' });
    });

    it("push the service refuses: the account's status", async () => {
        const { transport, backend } = await fakeBackend();
        const records = new Map<string, PushRecord>();
        const env: PushEnv = {
            supported: () => true,
            permission: () => 'granted',
            requestPermission: async () => 'granted',
            registration: async () =>
                ({
                    pushManager: {
                        subscribe: async () => ({
                            endpoint: 'https://push.example.net/new',
                            toJSON: () => ({ endpoint: 'https://push.example.net/new', keys: { p256dh: 'BP256', auth: 'AUTH' } }),
                            unsubscribe: async () => true,
                        }),
                        getSubscription: async () => null,
                    },
                }) as unknown as ServiceWorkerRegistration,
            x25519: async () => false,
            keystore: {
                get: async (acc) => records.get(acc),
                put: async (rec) => (records.set(rec.acc, rec), rec.acc),
                remove: async (acc) => void records.delete(acc),
                all: async () => [...records.values()],
            },
            enabled: { get: () => true, set: () => undefined },
        };
        const push = new Push(new Store(backend), env);
        const settle = async () => {
            for (let i = 0; i < 20; i++) await flush();
        };
        const done = push.register(ACC);
        await settle();
        transport.answer('search', 'services', [{ jid: 'push.another.im', features: [WEBPUSH_NS] }]);
        await settle();
        const vapid = 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U';
        transport.answer('adhoc', 'execute', { status: 'completed', form: { fields: [{ var: 'vapid-public-key', value: [vapid] }] } });
        await settle();
        transport.fail('push', 'set_target', 'forbidden');
        await done;
        expect(push.state.accounts[ACC]).toMatchObject({ status: 'error', detail: 'forbidden' });
    });

    it("an XML console the backend will not turn on: the popup's words", async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const pair = (): [Port, Port] => {
            const mk = () => ({ onmessage: null as ((ev: MessageEvent) => void) | null, postMessage: (_m: unknown) => {}, close() {} });
            const a = mk();
            const b = mk();
            a.postMessage = (m) => setTimeout(() => b.onmessage?.({ data: structuredClone(m) } as MessageEvent), 0);
            b.postMessage = (m) => setTimeout(() => a.onmessage?.({ data: structuredClone(m) } as MessageEvent), 0);
            return [a, b];
        };
        const [mainEnd, popupEnd] = pair();
        const host = new PopupHost(store.api, ACC, { closed: false, focus() {} } as unknown as Window, mainEnd);
        const bridge = new BridgeSource(popupEnd, { onBye: () => {} });
        const on = bridge.accountXmlConsole(ACC, true);
        await vi.waitFor(() => expect(transport.calls('account', 'xml_console')).toHaveLength(1));
        transport.fail('account', 'xml_console', 'no such account');
        await expect(on).rejects.toThrow(/^no such account$/);
        host.dispose();
    });
});
