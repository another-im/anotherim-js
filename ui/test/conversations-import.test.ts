// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend, BackendError } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { mockCebFile } from '../src/protocol/mock/conversations.js';
import { mockHandler } from '../src/protocol/mock/handlers.js';
import type { Args, JsonValue } from '../src/protocol/frames.js';
import { Store } from '../src/state/store.js';
import { CONVERSATIONS_ACCEPT, conversationsImport } from '../src/state/conversations-import.js';
import '../src/views/signin-card.js';
import type { AimSignInCard } from '../src/views/signin-card.js';
import type { AimSignInConversations } from '../src/views/signin-conversations.js';
import '../src/views/add-account.js';
import type { AimAddAccount } from '../src/views/add-account.js';

/** A store over the mock, opened; `accounts: []` is a fresh install. `stepMs`: the mock import's pace. */
async function opened(accounts?: string[], stepMs = 0) {
    const transport = new MockTransport({ autoScript: false, ...(accounts ? { accounts } : {}) });
    transport.cebStepMs = stepMs;
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    return { backend, store, transport, control: conversationsImport(store) };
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
        const result = await control.import('pw', 'replace');
        expect(result).toMatchObject({ acc: ACCOUNT, created: false, omemo: 'replaced', device: 4242 });
        expect(control.omemoConflict).toBe(false);
        await backend.stop();
    });

    it('tells that refusal by its code, whatever the words', async () => {
        const { control, store, backend } = await opened();
        await control.pick(ceb(ACCOUNT));
        const refuse = vi.spyOn(store.api, 'accountImportConversationsBackup');
        refuse.mockRejectedValueOnce(new BackendError('account', 'import_conversations_backup', 'ключ уже есть', 'TACKY CEB OMEMO_CONFLICT'));
        await control.import('pw');
        expect(control.omemoConflict).toBe(true);
        refuse.mockRejectedValueOnce(new BackendError('account', 'import_conversations_backup', 'пароль не подходит', 'TACKY CEB PASSWORD'));
        await control.import('pw');
        expect(control.omemoConflict).toBe(false);
        await backend.stop();
    });

    it('names the OMEMO device the account has here before the password: none for an account not here', async () => {
        const { control, backend } = await opened();
        await control.pick(ceb(ACCOUNT));
        expect(control.info?.omemo_device).toBe(1);
        expect(control.omemoHere).toBe(1);
        await control.pick(ceb('ann@example.org'));
        expect(control.omemoHere).toBe(0);
        await backend.stop();
    });

    it('keeps the OMEMO key here and imports the messages alone when asked to keep it', async () => {
        const { control, backend } = await opened();
        await control.pick(ceb(ACCOUNT));
        const result = await control.import('pw', 'keep');
        expect(result).toMatchObject({ acc: ACCOUNT, omemo: 'kept', device: 0, sessions: 0, messages: 120 });
        await backend.stop();
    });
});

describe('the import screen over an OMEMO key here', () => {
    /** The screen alone over the mock, a file of `jid` picked and the password typed. */
    async function screen(jid: string) {
        const { store, backend, control } = await opened();
        const sent: Args[] = [];
        const request = backend.request.bind(backend);
        vi.spyOn(backend, 'request').mockImplementation(((module: string, method: string, args: Args = {}) => {
            if (module === 'account' && method === 'import_conversations_backup') sent.push(args);
            return request(module, method, args);
        }) as typeof backend.request);
        const toasts: string[] = [];
        store.ui.toast = (m: string) => void toasts.push(m);
        const el = document.createElement('aim-signin-conversations');
        el.store = store;
        document.body.replaceChildren(el);
        await el.updateComplete;
        const sr = el.shadowRoot!;
        const picker = sr.querySelector<HTMLInputElement>('#ceb-file')!;
        Object.defineProperty(picker, 'files', { value: [ceb(jid)], configurable: true });
        picker.dispatchEvent(new Event('change'));
        await vi.waitFor(() => expect(control.info).not.toBeNull());
        await el.updateComplete;
        const pw = sr.querySelector<HTMLInputElement>('#ceb-password')!;
        pw.value = 'pw';
        pw.dispatchEvent(new Event('input'));
        await el.updateComplete;
        const submit = () => sr.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        const imported: string[] = [];
        el.addEventListener('conversations-imported', (e) => imported.push((e as CustomEvent<{ acc: string }>).detail.acc));
        return { el, sr, backend, control, sent, toasts, submit, imported };
    }

    it('asks before the password: keep is picked, no red line, and the import sends keep and says the key was kept', async () => {
        const { sr, backend, sent, toasts, submit, imported } = await screen(ACCOUNT);
        const keep = sr.querySelector<HTMLInputElement>('input.keep-omemo');
        const replace = sr.querySelector<HTMLInputElement>('input.replace-omemo');
        expect(keep?.checked).toBe(true);
        expect(replace?.checked).toBe(false);
        expect(sr.querySelector('fieldset.omemo')?.textContent).toContain('Import messages only, keep my key here');
        expect(sr.querySelector('.replace-warning')).toBeNull();
        submit();
        await vi.waitFor(() => expect(imported).toEqual([ACCOUNT]));
        expect(sent).toHaveLength(1);
        expect(sent[0]!.omemo).toBe('keep');
        expect(sent[0]).not.toHaveProperty('replace_omemo');
        expect(toasts).toEqual(['Your encryption key here was kept.']);
        await backend.stop();
    });

    it('warns in red only for replace, and sends replace', async () => {
        const { el, sr, backend, sent, toasts, submit, imported } = await screen(ACCOUNT);
        const replace = sr.querySelector<HTMLInputElement>('input.replace-omemo')!;
        replace.checked = true;
        replace.dispatchEvent(new Event('change'));
        await el.updateComplete;
        expect(sr.querySelector('.replace-warning.error')?.textContent).toContain('The key here is deleted for good.');
        const keep = sr.querySelector<HTMLInputElement>('input.keep-omemo')!;
        keep.checked = true;
        keep.dispatchEvent(new Event('change'));
        await el.updateComplete;
        expect(sr.querySelector('.replace-warning')).toBeNull();
        replace.checked = true;
        replace.dispatchEvent(new Event('change'));
        await el.updateComplete;
        submit();
        await vi.waitFor(() => expect(imported).toEqual([ACCOUNT]));
        expect(sent[0]!.omemo).toBe('replace');
        expect(toasts).toEqual([]);
        await backend.stop();
    });

    it('asks nothing with no key here: the backup’s comes along and no omemo is sent', async () => {
        const { sr, backend, sent, toasts, submit, imported } = await screen('ann@example.org');
        expect(sr.querySelector('fieldset.omemo')).toBeNull();
        expect(sr.querySelector('input[type=radio]')).toBeNull();
        expect(sr.querySelector('.note')?.textContent).toContain('Your encryption key comes along.');
        submit();
        await vi.waitFor(() => expect(imported).toEqual(['ann@example.org']));
        expect(sent[0]).not.toHaveProperty('omemo');
        expect(sent[0]).not.toHaveProperty('replace_omemo');
        expect(toasts).toEqual([]);
        await backend.stop();
    });

    it('shows a refusal that still comes back in its words and offers the choice then', async () => {
        const { el, sr, backend, control, submit, imported } = await screen(ACCOUNT);
        // A backend that named no device here (libtacky 1.4.0) asks nothing
        // beforehand; its refusal brings the choice.
        Object.defineProperty(control, 'omemoHere', { get: () => 0, configurable: true });
        el.requestUpdate();
        await el.updateComplete;
        expect(sr.querySelector('fieldset.omemo')).toBeNull();
        submit();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(sr.querySelector('.error[role=alert]')?.textContent).toContain('has an OMEMO identity here');
        });
        expect(sr.querySelector<HTMLInputElement>('input.keep-omemo')?.checked).toBe(true);
        expect(imported).toEqual([]);
        await backend.stop();
    });
});

describe('what the import says while it runs', () => {
    it('follows the progress libtacky tells for its file, phase by phase, the messages counted to their total', async () => {
        const { control, backend } = await opened([], 30);
        await control.pick(ceb('ann@example.org'));
        const seen: string[] = [];
        control.subscribe(() => {
            const p = control.progress;
            if (p) seen.push(`${p.phase} ${p.done}/${p.total}`);
        });
        const running = control.import('pw');
        expect(control.importing).toBe(true);
        expect(await running).not.toBeNull();
        expect(control.importing).toBe(false);
        expect(control.progress).toBeNull();
        const phases = [...new Set(seen.map((x) => x.split(' ')[0]))];
        expect(phases).toEqual(['decrypt', 'read', 'omemo', 'accounts', 'messages', 'finishing']);
        expect(seen).toContain('messages 40/120');
        expect(seen).toContain('messages 120/120');
        await backend.stop();
    });

    it('takes no progress of another file', async () => {
        const { control, backend } = await opened([], 30);
        await control.pick(ceb('ann@example.org'));
        const running = control.import('pw');
        await vi.waitFor(() => expect(control.progress).not.toBeNull());
        const mine = control.progress;
        // Another file's import, as another window's would be told.
        mockHandler('test.emit', (args, ctx) => ctx.emit('account', 'ConversationsImportProgress', args.event as Record<string, JsonValue>));
        await backend.request('test', 'emit', {
            event: { acc: 'x@y.z', path: '/other.ceb', phase: 'messages', done: 1, total: 2 },
        });
        expect(control.progress).toBe(mine);
        await running;
        await backend.stop();
    });
});

describe('a libtacky without the import', () => {
    it('is not offered: the card has no way in for it, and supported stays false', async () => {
        const transport = new MockTransport({ autoScript: false, accounts: [] });
        const backend = new Backend(transport, { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        // libtacky 1.3.3's answer: no `features` at all.
        vi.spyOn(store.api.wire.library, 'version').mockResolvedValue({ version: '1.3.3', known: [], protocols: [] });
        const control = conversationsImport(store);
        expect(await control.probe()).toBe(false);
        const el = document.createElement('aim-signin-card');
        el.store = store;
        document.body.replaceChildren(el);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('button.conversations')).toBeNull();
        expect(el.shadowRoot!.querySelector('#address')).not.toBeNull();
        await backend.stop();
    });

    it('is offered once the backend names it', async () => {
        const { control, backend } = await opened([]);
        expect(await control.probe()).toBe(true);
        expect(control.supported).toBe(true);
        await backend.stop();
    });
});

describe('the sign-in card’s Import from Conversations', () => {
    async function card(stepMs = 0): Promise<{ el: AimSignInCard; backend: Backend }> {
        const { store, backend, control } = await opened([], stepMs);
        await control.probe();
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

describe('the import screen while it runs', () => {
    it('shows the phase in words, a bar and N of M messages, with nothing to press, then says signed-in', async () => {
        const { store, backend, control } = await opened([], 60);
        await control.probe();
        const el = document.createElement('aim-signin-card');
        el.store = store;
        document.body.replaceChildren(el);
        await el.updateComplete;
        const signedIn: Array<{ acc: string }> = [];
        el.addEventListener('signed-in', (e) => signedIn.push((e as CustomEvent<{ acc: string }>).detail));
        el.open('conversations');
        await el.updateComplete;
        const screen = el.shadowRoot!.querySelector('aim-signin-conversations') as AimSignInConversations;
        await screen.updateComplete;
        const sr = screen.shadowRoot!;
        const picker = sr.querySelector<HTMLInputElement>('#ceb-file')!;
        Object.defineProperty(picker, 'files', { value: [ceb('ann@example.org')], configurable: true });
        picker.dispatchEvent(new Event('change'));
        await vi.waitFor(() => expect(control.info).not.toBeNull());
        await screen.updateComplete;
        const pw = sr.querySelector<HTMLInputElement>('#ceb-password')!;
        pw.value = 'pw';
        pw.dispatchEvent(new Event('input'));
        await screen.updateComplete;
        sr.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true }));

        await vi.waitFor(async () => {
            await screen.updateComplete;
            expect(sr.querySelector('.count')?.textContent).toBe('40 of 120 messages');
        });
        expect(sr.querySelector('.phase')?.textContent?.trim()).toBe('Adding messages…');
        const bar = sr.querySelector<HTMLProgressElement>('progress.bar')!;
        expect(bar.max).toBe(120);
        expect(bar.value).toBe(40);
        expect(sr.querySelector('form')).toBeNull();
        expect(sr.querySelector('button')).toBeNull();
        // Back does nothing while it runs: it cannot be stopped. The step
        // is taken (true), so the host does not close over it.
        expect(el.back()).toBe(true);
        expect(el.stage).toBe('conversations');

        await vi.waitFor(() => expect(signedIn).toEqual([{ acc: 'ann@example.org' }]));
        await backend.stop();
    });

    it('keeps the Add an account sheet up: the host\'s step back (Esc, the back gesture) is taken, not answered with "close"', async () => {
        const { store, backend, control } = await opened([ACCOUNT], 60);
        await control.probe();
        const sheet = document.createElement('aim-add-account') as AimAddAccount;
        sheet.store = store;
        sheet.stage = 'conversations';
        document.body.replaceChildren(sheet);
        await sheet.updateComplete;
        const el = sheet.renderRoot.querySelector('aim-signin-card') as AimSignInCard;
        await el.updateComplete;
        expect(el.stage).toBe('conversations');
        await control.pick(ceb('ann@example.org'));
        const running = control.import('pw');
        expect(control.importing).toBe(true);
        // The shell closes the sheet when its back() says false (views/app-shell.ts).
        expect(sheet.back()).toBe(true);
        expect(el.stage).toBe('conversations');
        expect(await running).not.toBeNull();
        // Over: Back is the screen's own again.
        expect(sheet.back()).toBe(true);
        expect(el.stage).toBe('menu');
        await backend.stop();
    });

    it('says a percentage before the messages', async () => {
        const { store, backend, control } = await opened([], 0);
        await control.probe();
        const el = document.createElement('aim-signin-conversations');
        el.store = store;
        document.body.replaceChildren(el);
        await el.updateComplete;
        await control.pick(ceb('ann@example.org'));
        // Held mid-way by hand: the control's state as the events leave it.
        const p = control as unknown as { importing: boolean; progress: unknown };
        Object.defineProperty(p, 'importing', { get: () => true, configurable: true });
        Object.defineProperty(p, 'progress', { get: () => ({ phase: 'read', done: 250, total: 1000 }), configurable: true });
        (control as unknown as { changed(): void }).changed();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.phase')?.textContent?.trim()).toBe('Reading the backup…');
        expect(el.shadowRoot!.querySelector('.count')?.textContent).toBe('25%');
        await backend.stop();
    });
});
