// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { messageBody } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { AimAppShell } from '../src/views/app-shell.js';
import { stopOnPageHide } from '../src/boot.js';
import { dismissTopLayer } from '../src/state/shell.js';
import { fakeAndroidShell } from './android-shell-fake.js';
import { WAIT } from './timing.js';
import { addAccountFromDrawer, openDrawer } from './drawer-helper.js';

/**
 * The whole client, booted the way `main.ts` boots it: a backend over the mock
 * transport, a store, and the shell. Nothing here reaches past the protocol,
 * so this is the test that would notice the app failing to start.
 */
async function boot() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    const store = new Store(backend);
    const shell = new AimAppShell();
    shell.store = store;
    document.body.replaceChildren(shell);
    await shell.updateComplete;
    await backend.start();
    await store.begin();
    await shell.updateComplete;
    return { backend, store, shell };
}

/** The shadow root of a child element, once it has rendered. */
async function child<K extends keyof HTMLElementTagNameMap>(
    shell: AimAppShell,
    tag: K,
): Promise<ShadowRoot> {
    const el = shell.shadowRoot!.querySelector(tag)!;
    await (el as HTMLElement & { updateComplete: Promise<unknown> }).updateComplete;
    return el.shadowRoot!;
}

/** The add-account sheet, as the drawer opens it: ☰, ▾, then "Add an account…". */
const addAccountFromHeader = addAccountFromDrawer;

describe('boot', () => {
    // Review 2026-09-29, L12: nothing called Backend.stop, so the worker's
    // clean stop (taco destroy, the last sync) never ran.
    it('stops the backend when the page goes for good, and not when it is only cached', async () => {
        const target = new EventTarget();
        let stops = 0;
        stopOnPageHide(target as unknown as Window, { stop: async () => void stops++ });
        const hide = (persisted: boolean) => {
            const e = new Event('pagehide');
            Object.defineProperty(e, 'persisted', { value: persisted });
            target.dispatchEvent(e);
        };
        hide(true);
        expect(stops).toBe(0);
        hide(false);
        expect(stops).toBe(1);
    });

    it('holds the UI behind the storage gate until storage.status answers', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        const shell = new AimAppShell();
        shell.store = new Store(backend);
        document.body.replaceChildren(shell);
        await shell.updateComplete;
        const gate = await child(shell, 'aim-storage-gate');
        expect(gate.textContent).toContain('Loading…');
        expect(shell.shadowRoot!.querySelector('aim-chat-list')).toBeFalsy();
        await backend.stop();
    });

    it('draws the list with its header and the empty chat pane once it is up', async () => {
        const { shell, backend } = await boot();
        expect(shell.shadowRoot!.querySelector('aim-account-rail')).toBeNull();
        expect(shell.shadowRoot!.querySelector('aim-chat-list')).toBeTruthy();

        const list = await child(shell, 'aim-chat-list');
        // One account and no workspaces: its picture and name, which open the drawer; no ☰ (the user, 2026-11-29).
        expect(list.querySelector('.title .menu')).toBeNull();
        expect(list.querySelector('.title .me aim-avatar')).toBeTruthy();
        expect(list.querySelector('.title .me strong')?.textContent).toBe('ann');
        expect(list.querySelectorAll('li').length).toBeGreaterThan(0);

        const view = await child(shell, 'aim-chat-view');
        expect(view.textContent).toContain('Pick a conversation');
        await backend.stop();
    });

    it('opens a chat when its row is clicked, and draws its history', async () => {
        const { shell, store, backend } = await boot();
        const list = await child(shell, 'aim-chat-list');
        list.querySelector<HTMLButtonElement>('li button')!.click();
        await vi.waitFor(async () => {
            await shell.updateComplete;
            expect(store.state.openChat).toBe('pavel@another.im');
            const view = await child(shell, 'aim-chat-view');
            expect(view.querySelectorAll('aim-message-row').length).toBeGreaterThan(0);
        }, WAIT);
        // Phone layout keys off this attribute, so the shell must set it.
        expect(shell.dataset.pane).toBe('chat');
        await backend.stop();
    });

    it("gives the caret back to the composer when the open chat's row is picked again", async () => {
        const { shell, backend } = await boot();
        const list = await child(shell, 'aim-chat-list');
        const view = shell.shadowRoot!.querySelector('aim-chat-view')!;
        // Down from the document: happy-dom's ShadowRoot.activeElement throws
        // when the focus sits outside that root.
        const caret = () => {
            let a = document.activeElement;
            while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
            return !!a && a === view.shadowRoot!.querySelector('aim-composer')?.shadowRoot?.querySelector('textarea');
        };
        const row = () => list.querySelector<HTMLButtonElement>('li button')!;
        row().click();
        await vi.waitFor(async () => {
            await shell.updateComplete;
            expect(caret()).toBe(true);
        }, WAIT);
        // A click moves the focus to the button it lands on.
        row().focus();
        expect(caret()).toBe(false);
        row().click();
        await vi.waitFor(() => expect(caret()).toBe(true), WAIT);
        await backend.stop();
    });

    it("is the one account's header -- the ☰, its picture, name and status, the dot green once connected, a click the drawer as the ☰'s (issue #173) -- and names the workspace with a second account, enabled or not, back again once it is removed", async () => {
        const { shell, store, backend } = await boot();
        const list = async () => {
            await shell.updateComplete;
            const root = await child(shell, 'aim-chat-list');
            await (root.host as { updateComplete?: Promise<unknown> }).updateComplete;
            return root;
        };
        // The mock says connected half a second after the account is enabled.
        await vi.waitFor(async () => {
            const root = await list();
            expect(root.querySelector('.title .presence')?.textContent?.trim()).toBe('Online');
        }, WAIT);
        let root = await list();
        expect(root.querySelector('.title .menu')).toBeNull();
        expect(root.querySelector('.title .me aim-avatar')).toBeTruthy();
        expect(root.querySelector('.title .me .pic .state.dot--good')).toBeTruthy();
        expect(root.querySelector('.title .me strong')!.textContent).toBe('ann');
        expect(root.querySelector('.title .me')!.getAttribute('aria-haspopup')).toBe('dialog');
        // The title opens the drawer, not a menu of its own; the ☰ the same drawer.
        root.querySelector<HTMLButtonElement>('.title .me')!.click();
        expect(store.ui.state.menu).toBeFalsy();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'drawer' });
        store.ui.close();
        const one = await openDrawer(shell);
        expect(one.shadowRoot!.querySelector('.head')?.getAttribute('data-acc')).toBe(ACCOUNT);
        const rows = [...one.shadowRoot!.querySelectorAll('.items .row .label')].map((x) => x.textContent!.trim());
        expect(rows.slice(0, 3)).toEqual(['Set status…', 'My profile', 'Saved messages']);
        expect(rows).toContain('Settings');
        store.ui.close();
        // A second account on, Workspaces off: the ☰ and still the account in front's header (its chats alone).
        await store.api.accountAdd({ acc: 'bob@work.example', password: 'pw' });
        await store.api.accountEnable('bob@work.example');
        await vi.waitFor(async () => {
            const r = await list();
            expect(r.querySelector('.title .menu')).not.toBeNull();
            expect(r.querySelector('.title .me aim-avatar')).not.toBeNull();
            expect(r.querySelector('.title .me strong')!.textContent).toBe('ann');
        }, WAIT);
        const drawer = await openDrawer(shell);
        expect(drawer.shadowRoot!.querySelector('.head')?.getAttribute('data-acc')).toBe(ACCOUNT);
        expect(drawer.shadowRoot!.querySelector('.head .dot--good')).toBeTruthy();
        store.ui.close();
        // Disabled, it is still set up: the ☰ and the drawer stay, its list showing bob off (issue #173).
        await store.api.accountDisable('bob@work.example');
        await vi.waitFor(async () => {
            root = await list();
            expect(root.querySelector('.title .menu')).not.toBeNull();
        }, WAIT);
        const again = await openDrawer(shell);
        again.shadowRoot!.querySelector<HTMLButtonElement>('.head .names')!.click();
        await again.updateComplete;
        await vi.waitFor(async () => {
            again.requestUpdate();
            await again.updateComplete;
            const bob = again.shadowRoot!.querySelector('.accounts .row.acc[data-acc="bob@work.example"]')!;
            expect(bob.querySelector('.line')!.textContent).toBe('Disconnected');
        }, WAIT);
        store.ui.close();
        // Removed, ann is the one account: the header is hers again, no ☰.
        await store.api.accountRemove('bob@work.example');
        await vi.waitFor(async () => {
            root = await list();
            expect(root.querySelector('.title .menu')).toBeNull();
            expect(root.querySelector('.title .me strong')!.textContent).toBe('ann');
        }, WAIT);
        await backend.stop();
    });

    it('opens the add-account sheet and signs in through notifies', async () => {
        const { shell, backend } = await boot();
        const sent: string[] = [];
        backend.on('account', 'Added', (a) => sent.push(`added:${String(a.acc)}`));
        backend.on('account', 'Enabled', (a) => sent.push(`enabled:${String(a.acc)}`));

        await addAccountFromHeader(shell);

        const sheet = shell.shadowRoot!.querySelector('aim-add-account')!;
        await sheet.updateComplete;
        const card = sheet.shadowRoot!.querySelector('aim-signin-card')!;
        await card.updateComplete;
        card.shadowRoot!.querySelector<HTMLButtonElement>('.use-password')?.click();
        await card.updateComplete;
        const root = card.shadowRoot!;
        const jid = root.querySelector<HTMLInputElement>('#address')!;
        jid.value = 'new@example.org';
        jid.dispatchEvent(new Event('input'));
        const pw = root.querySelector<HTMLInputElement>('#pw')!;
        pw.value = 'hunter2';
        pw.dispatchEvent(new Event('input'));
        await card.updateComplete;
        root.querySelector('form.oauth-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await vi.waitFor(() => expect(sent).toHaveLength(2), WAIT);
        expect(sent).toEqual(['added:new@example.org', 'enabled:new@example.org']);
        // The sheet closes once the account connected (the mock says so at the first pull).
        await vi.waitFor(async () => {
            await shell.updateComplete;
            expect(shell.shadowRoot!.querySelector('aim-add-account')).toBeFalsy();
        }, WAIT);
        await backend.stop();
    });

    it('takes the add-account sheet from a way in back to its menu on Esc and the back gesture, and closes it from the menu', async () => {
        const { shell, backend, store } = await boot();
        await addAccountFromHeader(shell);
        // A tap on the item closes the menu in the app; run here, it stays.
        store.ui.closeMenu();
        const sheet = () => shell.shadowRoot!.querySelector('aim-add-account');
        const card = sheet()!.shadowRoot!.querySelector('aim-signin-card')!;
        await card.updateComplete;
        const escape = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true, cancelable: true }));

        card.shadowRoot!.querySelector<HTMLButtonElement>('.change-provider')!.click();
        await card.updateComplete;
        expect(card.stage).toBe('provider');
        expect(dismissTopLayer(store)).toBe(true);
        await shell.updateComplete;
        expect(sheet()).toBeTruthy();
        expect(card.stage).toBe('menu');
        expect(dismissTopLayer(store)).toBe(true);
        await shell.updateComplete;
        expect(sheet()).toBeFalsy();

        await addAccountFromHeader(shell);
        store.ui.closeMenu();
        const again = sheet()!.shadowRoot!.querySelector('aim-signin-card')!;
        await again.updateComplete;
        again.shadowRoot!.querySelector<HTMLElement>('.register')!.click();
        await again.updateComplete;
        escape();
        await shell.updateComplete;
        expect(sheet()).toBeTruthy();
        expect(again.stage).toBe('menu');
        escape();
        await shell.updateComplete;
        expect(sheet()).toBeFalsy();
        await backend.stop();
    });

    it('signs up through register connect, form and submit, then signs the new account in', async () => {
        const { shell, backend, store } = await boot();
        const frames: string[] = [];
        backend.on('register', null, (_a, _m, name) => frames.push(name));
        await addAccountFromHeader(shell);

        const sheet = shell.shadowRoot!.querySelector('aim-add-account')!;
        await sheet.updateComplete;
        const card = sheet.shadowRoot!.querySelector('aim-signin-card')!;
        await card.updateComplete;
        card.shadowRoot!.querySelector<HTMLElement>('.register')!.click();
        await card.updateComplete;

        // The default provider is the one to sign up with, asked at once.
        expect(card.shadowRoot!.querySelector('.provider-name')!.textContent).toBe('another.im');
        await card.updateComplete;
        expect(card.shadowRoot!.textContent).toContain('Asking another.im what it needs');
        // The mock's server answers `connect` with <Form> a moment later.
        await vi.waitFor(async () => {
            await card.updateComplete;
            expect(card.shadowRoot!.querySelector('.pow-note')).toBeTruthy();
        }, WAIT);

        // The mock's server offers a proof of work beside the picture; the
        // proof answers unless the picture is asked for, as it is here.
        expect(card.shadowRoot!.querySelector('.pow-note')).toBeTruthy();
        card.shadowRoot!.querySelector<HTMLButtonElement>('.use-picture')!.click();
        // register set_challenge, then the new <Form> and its picture.
        await vi.waitFor(() => expect(frames).toEqual(['Form', 'Form', 'MediaReady']), WAIT);
        const form = await vi.waitFor(async () => {
            await card.updateComplete;
            const f = card.shadowRoot!.querySelector('aim-data-form')!;
            await f.updateComplete;
            expect(f.shadowRoot!.querySelector<HTMLImageElement>('img.media')?.src).toMatch(/^data:image\/png;base64,/);
            return f;
        }, WAIT);
        const root = form.shadowRoot!;
        expect(root.querySelector('.prose')).toBeTruthy();
        expect(root.querySelector<HTMLInputElement>('#f-password')?.type).toBe('password');
        expect(root.querySelector('select#f-locale')).toBeTruthy();
        // list-multi is one tick per option, not a multiple <select>.
        expect(root.querySelector('select#f-interests')).toBeNull();
        expect(root.querySelectorAll('#f-interests input[type=checkbox]').length).toBeGreaterThan(1);
        expect(root.querySelector('textarea#f-bio')).toBeTruthy();
        expect(root.querySelector<HTMLInputElement>('#f-tos')?.type).toBe('checkbox');
        // The hidden FORM_TYPE is not drawn, and the CAPTCHA has its picture.
        expect(root.querySelector('#f-FORM_TYPE')).toBeFalsy();
        expect(root.querySelector<HTMLImageElement>('img.media')?.src).toMatch(/^data:image\/png;base64,/);

        const type = (sel: string, value: string) => {
            const el = root.querySelector<HTMLInputElement>(sel)!;
            el.value = value;
            el.dispatchEvent(new Event('input'));
        };
        type('#f-username', 'newduck');
        type('#f-password', 'pond-pw');
        type('#f-ocr', 'quack');
        const tos = root.querySelector<HTMLInputElement>('#f-tos')!;
        tos.checked = true;
        tos.dispatchEvent(new Event('change'));
        await form.updateComplete;
        // The card's own check, a field of the form after the password: the password, repeated.
        expect(root.querySelector<HTMLInputElement>('#f-password-repeat')?.required).toBe(true);
        type('#f-password-repeat', 'pond-pw');
        await form.updateComplete;
        await card.updateComplete;
        root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await vi.waitFor(() => expect(frames).toHaveLength(4), WAIT);
        expect(frames).toEqual(['Form', 'Form', 'MediaReady', 'Success']);
        // Added and signed in with the form's own answers, and the sheet gone.
        await vi.waitFor(async () => {
            await shell.updateComplete;
            expect(store.state.accounts).toContain('newduck@another.im');
            expect(shell.shadowRoot!.querySelector('aim-add-account')).toBeFalsy();
        }, WAIT);
        expect((await store.api.accountGet('newduck@another.im')).password).toBe('pond-pw');
        await backend.stop();
    });

    it('sends what is typed in the composer and shows it in the thread', async () => {
        const { shell, store, backend } = await boot();
        await store.openChat('pavel@another.im');
        await shell.updateComplete;
        const view = await child(shell, 'aim-chat-view');
        const before = view.querySelectorAll('aim-message-row').length;

        const composer = view.querySelector('aim-composer')!;
        await composer.updateComplete;
        const area = composer.shadowRoot!.querySelector('textarea')!;
        area.value = 'typed in the browser';
        area.dispatchEvent(new Event('input'));
        await composer.updateComplete;
        composer.shadowRoot!.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));

        await vi.waitFor(async () => {
            await shell.updateComplete;
            const after = await child(shell, 'aim-chat-view');
            expect(after.querySelectorAll('aim-message-row')).toHaveLength(before + 1);
        }, WAIT);
        expect(messageBody(store.state.messages.at(-1)!)).toBe('typed in the browser');
        await backend.stop();
    });
});

describe('the storage gate', () => {
    it('holds the UI while the store is locked, and offers to unlock it', async () => {
        const transport = new MockTransport({ autoScript: false, storageStatus: 'locked' });
        const backend = new Backend(transport, { timeoutMs: 2000 });
        const store = new Store(backend);
        const shell = new AimAppShell();
        shell.store = store;
        document.body.replaceChildren(shell);
        await backend.start();
        await store.begin();
        await shell.updateComplete;

        expect(store.state.storageBlocked).toBe(true);
        // The store's slots are read first: whether it has a passphrase to ask for.
        await vi.waitFor(async () => expect((await child(shell, 'aim-storage-gate')).querySelector('#pass')).toBeTruthy(), WAIT);
        const gate = await child(shell, 'aim-storage-gate');
        expect(gate.textContent).toContain('Enter your passphrase');
        expect(shell.shadowRoot!.querySelector('aim-chat-list')).toBeFalsy();
        // Nothing but `storage` is installed while the gate is up, so the UI
        // must not have asked for anything else.
        expect(store.state.accounts).toEqual([]);
        // A locked store cannot be walked past: there is no Cancel.
        expect(gate.querySelector('.cancel')).toBeFalsy();

        /** The passphrase typed and sent, then a wait for `until`: the gate's answer. */
        const enter = async (passphrase: string, until: (el: Element) => void) => {
            const el = shell.shadowRoot!.querySelector('aim-storage-gate')!;
            const input = el.shadowRoot!.querySelector<HTMLInputElement>('#pass')!;
            input.value = passphrase;
            input.dispatchEvent(new Event('input'));
            await el.updateComplete;
            el.shadowRoot!.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
            await vi.waitFor(async () => {
                await el.updateComplete;
                await shell.updateComplete;
                until(el);
            }, WAIT);
            return el;
        };
        await enter('wrong', (el) => expect(el.shadowRoot!.textContent).toContain('incorrect passphrase'));
        expect(store.state.storageBlocked).toBe(true);

        // Unlocked, the modules go in and the accounts are read: the list once they are.
        await enter('hunter2', () => expect(store.state.accounts).toEqual([ACCOUNT]));

        expect(store.state.storageBlocked).toBe(false);
        expect(shell.shadowRoot!.querySelector('aim-chat-list')).toBeTruthy();
        await backend.stop();
    });

    // "Unlock with this device": the Android shell opens the store with the
    // key it keeps (it sends `storage unlock {key}` itself; here the stand-in
    // unlocks the mock), and the passphrase is asked for only when it fails.
    it('opens a store this device has the key for without showing the passphrase field', async () => {
        const g = globalThis as { AndroidShell?: unknown; __anotherDeviceUnlock?: (error: string) => void };
        const transport = new MockTransport({ autoScript: false, storageStatus: 'locked' });
        const backend = new Backend(transport, { timeoutMs: 2000 });
        const store = new Store(backend);
        store.api.storageInfo = async () => ({ slots: ['passphrase', 'device'] });
        const actions: string[] = [];
        let works = true;
        g.AndroidShell = fakeAndroidShell({
            deviceUnlockSaved: () => true,
            deviceUnlock: (action: string) => {
                actions.push(action);
                if (!works) return void setTimeout(() => g.__anotherDeviceUnlock!('incorrect key'), 0);
                void store.api.storageUnlock('hunter2').then(() => g.__anotherDeviceUnlock!(''));
            },
        });
        try {
            const shell = new AimAppShell();
            shell.store = store;
            document.body.replaceChildren(shell);
            await backend.start();
            await store.begin();
            await shell.updateComplete;
            const gate = await child(shell, 'aim-storage-gate');
            expect(gate.textContent).toContain('Loading…');
            expect(gate.querySelector('#pass')).toBeNull();
            await vi.waitFor(async () => {
                await shell.updateComplete;
                expect(shell.shadowRoot!.querySelector('aim-chat-list')).toBeTruthy();
            }, WAIT);
            expect(actions).toEqual(['open']);
            expect(store.state.storageBlocked).toBe(false);
            await backend.stop();

            // a key the store refuses (a Keystore wiped since): the passphrase, and why
            works = false;
            const t2 = new MockTransport({ autoScript: false, storageStatus: 'locked' });
            const b2 = new Backend(t2, { timeoutMs: 2000 });
            const s2 = new Store(b2);
            s2.api.storageInfo = async () => ({ slots: ['passphrase', 'device'] });
            const shell2 = new AimAppShell();
            shell2.store = s2;
            document.body.replaceChildren(shell2);
            await b2.start();
            await s2.begin();
            const el = shell2.shadowRoot!.querySelector('aim-storage-gate')!;
            await vi.waitFor(async () => {
                await shell2.updateComplete;
                await el.updateComplete;
                expect(el.shadowRoot!.querySelector('#pass')).not.toBeNull();
            }, WAIT);
            expect(el.shadowRoot!.textContent).toContain('This device could not open the store. Enter your passphrase.');
            expect(s2.state.storageBlocked).toBe(true);
            await b2.stop();
        } finally {
            delete g.AndroidShell;
            delete g.__anotherDeviceUnlock;
        }
    });

    it('answers a pending decrypt with a confirmation only, and opens once it has run', async () => {
        const backend = new Backend(
            new MockTransport({ autoScript: false, storageStatus: 'pending-decrypt' }),
            { timeoutMs: 2000 },
        );
        const store = new Store(backend);
        const shell = new AimAppShell();
        shell.store = store;
        document.body.replaceChildren(shell);
        await backend.start();
        await store.begin();
        await shell.updateComplete;

        expect(store.state.storageBlocked).toBe(true);
        const gate = await child(shell, 'aim-storage-gate');
        expect(gate.textContent).toContain('Remove encryption');
        expect(gate.querySelector('#pass')).toBeFalsy();
        expect(gate.querySelector('.cancel')).toBeTruthy();

        gate.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await vi.waitFor(async () => {
            await shell.updateComplete;
            expect(shell.shadowRoot!.querySelector('aim-chat-list')).toBeTruthy();
        }, WAIT);
        expect(store.state.storageStatus).toBe('plaintext');
        expect(store.state.storageBlocked).toBe(false);
        expect(shell.shadowRoot!.querySelector('aim-chat-list')).toBeTruthy();
        await backend.stop();
    });

    it("a sheet over the panes makes their divider inert, which the phone's floating notices follow (issue #248)", async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        const store = new Store(backend);
        const shell = new AimAppShell();
        shell.store = store;
        document.body.replaceChildren(shell);
        await backend.start();
        await store.begin();
        await shell.updateComplete;
        const root = shell.shadowRoot!;
        const over = () => !!root.querySelector('.panes.in-front > aim-pane-divider[inert]');
        await vi.waitFor(() => expect(root.querySelector('.panes.in-front')).not.toBeNull());
        expect(over()).toBe(false);
        store.ui.open('preferences', {});
        await vi.waitFor(() => expect(over()).toBe(true));
        store.ui.closeAll();
        await vi.waitFor(() => expect(over()).toBe(false));
        await backend.stop();
    });

    it('sets a passphrase for a pending encrypt, warning there is no recovery', async () => {
        const backend = new Backend(
            new MockTransport({ autoScript: false, storageStatus: 'pending-encrypt' }),
            { timeoutMs: 2000 },
        );
        const store = new Store(backend);
        const shell = new AimAppShell();
        shell.store = store;
        document.body.replaceChildren(shell);
        await backend.start();
        await store.begin();
        await shell.updateComplete;

        const el = shell.shadowRoot!.querySelector('aim-storage-gate')!;
        await el.updateComplete;
        expect(el.shadowRoot!.textContent).toContain('no way to recover');
        // Not started until Encrypt is pressed (issue #261).
        expect(el.shadowRoot!.querySelector('.blurb')!.textContent).toBe('Everything on this device will be encrypted. It can take a while.');
        const go = el.shadowRoot!.querySelector<HTMLButtonElement>('.go')!;
        expect(go.disabled).toBe(true);
        const input = el.shadowRoot!.querySelector<HTMLInputElement>('#pass')!;
        input.value = 'long enough';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        // Typed once is not enough: no copy of it is kept, so a typo would lock the store for good.
        expect(go.disabled).toBe(true);
        const again = el.shadowRoot!.querySelector<HTMLInputElement>('#again')!;
        again.value = 'long enougj';
        again.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.why')!.textContent).toBe('The two do not match yet.');
        el.shadowRoot!.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await new Promise((r) => setTimeout(r, 50));
        expect(store.state.storageStatus).toBe('pending-encrypt');
        again.value = 'long enough';
        again.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect(go.disabled).toBe(false);
        el.shadowRoot!.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await vi.waitFor(() => expect(store.state.storageStatus).toBe('unlocked'), WAIT);
        await shell.updateComplete;
        expect(store.state.storageBlocked).toBe(false);
        await backend.stop();
    });

    it('cancels a pending migration from the gate, leaving the store as it was', async () => {
        const backend = new Backend(
            new MockTransport({ autoScript: false, storageStatus: 'pending-encrypt' }),
            { timeoutMs: 2000 },
        );
        const store = new Store(backend);
        const shell = new AimAppShell();
        shell.store = store;
        document.body.replaceChildren(shell);
        await backend.start();
        await store.begin();
        await shell.updateComplete;
        const gate = await child(shell, 'aim-storage-gate');
        gate.querySelector<HTMLButtonElement>('.cancel')!.click();
        await vi.waitFor(() => expect(store.state.storageStatus).toBe('plaintext'), WAIT);
        expect(store.state.storageBlocked).toBe(false);
        await backend.stop();
    });

    it('lets the UI straight through a plaintext store', async () => {
        const { store, backend } = await boot();
        expect(store.state.storageStatus).toBe('plaintext');
        expect(store.state.storageBlocked).toBe(false);
        await backend.stop();
    });
});
