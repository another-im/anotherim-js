// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { mockCebFile } from '../src/protocol/mock/conversations.js';
import { Store } from '../src/state/store.js';
import { CONVERSATIONS_ACCEPT, conversationsImport } from '../src/state/conversations-import.js';
import '../src/views/signin-card.js';
import type { AimSignInCard } from '../src/views/signin-card.js';
import type { AimSignInConversations } from '../src/views/signin-conversations.js';

/** A store over the mock, opened; `accounts: []` is a fresh install. */
async function opened(accounts?: string[]) {
    const transport = new MockTransport({ autoScript: false, ...(accounts ? { accounts } : {}) });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    return { backend, store, control: conversationsImport(store) };
}

/** A .ceb as a picked `File`: Conversations' header, as the mock reads it. */
const ceb = (jid: string, app = 'Conversations', version = 2) => new File([mockCebFile(jid, app, version)], `${jid}.2026-12-06-10-00.ceb`);

const settle = () => new Promise((r) => setTimeout(r, 20));

afterEach(() => {
    document.body.replaceChildren();
});

describe('the Conversations import', () => {
    it('shows what a picked file is before its password: the app, the account, when, and whether the account is here', async () => {
        const { control, backend } = await opened([]);
        const info = await control.pick(ceb('ann@example.org', 'Monocles'));
        expect(info).toMatchObject({ app: 'Monocles', jid: 'ann@example.org', version: 2, exists: false, created: 1_764_000_000 });
        expect(control.error).toBe('');
        await backend.stop();
    });

    it('imports the account under the password, enabled, and lets the file go', async () => {
        const { control, store, backend } = await opened([]);
        await control.pick(ceb('ann@example.org'));
        const result = await control.import('pw');
        await settle();
        expect(result).toMatchObject({ acc: 'ann@example.org', created: true, omemo: 'imported', device: 4242 });
        expect(store.state.accounts).toContain('ann@example.org');
        expect(control.info).toBeNull();
        // The copy went: importing again has nothing to read.
        expect(await control.import('pw')).toBeNull();
        await backend.stop();
    });

    it("says a wrong password in the backend's words and adds nothing", async () => {
        const { control, store, backend } = await opened([]);
        await control.pick(ceb('ann@example.org'));
        expect(await control.import('wrong')).toBeNull();
        expect(control.error).toContain('the password does not open this backup');
        await settle();
        expect(store.state.accounts).not.toContain('ann@example.org');
        await backend.stop();
    });

    it('refuses a file of a version it does not read when it is picked', async () => {
        const { control, backend } = await opened([]);
        expect(await control.pick(ceb('ann@example.org', 'Conversations', 3))).toBeNull();
        expect(control.error).toContain('a backup of version 3');
        expect(control.info).toBeNull();
        await backend.stop();
    });

    it('offers to replace an OMEMO key the account has here only after the backend refused to, and replaces it when asked', async () => {
        const { control, backend } = await opened();
        const info = await control.pick(ceb(ACCOUNT));
        expect(info?.exists).toBe(true);
        expect(control.omemoConflict).toBe(false);
        expect(await control.import('pw')).toBeNull();
        expect(control.omemoConflict).toBe(true);
        const result = await control.import('pw', true);
        expect(result).toMatchObject({ acc: ACCOUNT, created: false });
        expect(control.omemoConflict).toBe(false);
        await backend.stop();
    });
});

describe('the sign-in card’s Import from Conversations', () => {
    async function card(): Promise<{ el: AimSignInCard; backend: Backend }> {
        const { store, backend } = await opened([]);
        const el = document.createElement('aim-signin-card');
        el.store = store;
        document.body.replaceChildren(el);
        await el.updateComplete;
        return { el, backend };
    }

    it('is a way in on the menu that opens its screen', async () => {
        const { el, backend } = await card();
        const button = el.shadowRoot!.querySelector<HTMLButtonElement>('button.conversations');
        expect(button?.textContent).toContain('Import from Conversations');
        button!.click();
        await el.updateComplete;
        expect(el.stage).toBe('conversations');
        expect(el.shadowRoot!.querySelector('aim-signin-conversations')).not.toBeNull();
        await backend.stop();
    });

    it('wants the file and the password, then says signed-in with the imported account', async () => {
        const { el, backend } = await card();
        const signedIn: Array<{ acc: string }> = [];
        el.addEventListener('signed-in', (e) => signedIn.push((e as CustomEvent<{ acc: string }>).detail));
        el.open('conversations');
        await el.updateComplete;
        const screen = el.shadowRoot!.querySelector('aim-signin-conversations') as AimSignInConversations;
        await screen.updateComplete;
        const sr = screen.shadowRoot!;
        const go = () => sr.querySelector<HTMLButtonElement>('.ceb-go')!;
        expect(go().disabled).toBe(true);

        const picker = sr.querySelector<HTMLInputElement>('#ceb-file')!;
        expect(picker.getAttribute('accept')).toBe(CONVERSATIONS_ACCEPT);
        Object.defineProperty(picker, 'files', { value: [ceb('ann@example.org')], configurable: true });
        picker.dispatchEvent(new Event('change'));
        await settle();
        await screen.updateComplete;
        expect(sr.querySelector('.what')?.textContent).toContain('ann@example.org');
        expect(go().disabled).toBe(true);

        const pw = sr.querySelector<HTMLInputElement>('#ceb-password')!;
        pw.value = 'pw';
        pw.dispatchEvent(new Event('input'));
        await screen.updateComplete;
        expect(go().disabled).toBe(false);
        sr.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await settle();
        expect(signedIn).toEqual([{ acc: 'ann@example.org' }]);
        await backend.stop();
    });
});
