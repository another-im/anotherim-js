// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { AimAppShell } from '../src/views/app-shell.js';

/*
 * The `#xmpp:` deep link acted on by the shell (`app-shell.ts`,
 * `#followDeepLink`). A link is whatever page opened the app, so the two
 * actions that send the user's address somewhere -- joining a room,
 * accepting an invitation -- are asked about first, and nothing goes to the
 * backend before the answer. Opening a chat sends nothing and is not asked.
 */

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The client booted as `main.ts` boots it, with the fragment already in the location. */
async function boot(hash: string, options: { accounts?: string[] } = {}) {
    location.hash = hash;
    const backend = new Backend(new MockTransport({ autoScript: false, ...options }), { timeoutMs: 2000 });
    const store = new Store(backend);
    const sent: Array<[string, string, Args]> = [];
    const notify = backend.notify.bind(backend);
    vi.spyOn(backend, 'notify').mockImplementation((m, n, a) => {
        sent.push([m, n, a ?? {}]);
        notify(m, n, a);
    });
    const asked: Array<[string, string, Args]> = [];
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation((m, n, a) => {
        asked.push([m, n, a ?? {}]);
        return request(m, n, a);
    });
    const shell = new AimAppShell();
    shell.store = store;
    document.body.replaceChildren(shell);
    await shell.updateComplete;
    await backend.start();
    await store.begin();
    await shell.updateComplete;
    return { backend, store, shell, sent, asked };
}

const joins = (sent: Array<[string, string, Args]>) => sent.filter((f) => f[0] === 'bookmarks' && f[1] === 'item');
const accepts = (asked: Array<[string, string, Args]>) => asked.filter((f) => f[0] === 'roster' && f[1] === 'accept_invite');

afterEach(() => {
    document.body.replaceChildren();
    location.hash = '';
});

describe('a deep link that would act for the user', () => {
    it('takes the fragment off the location so a reload does not replay it', async () => {
        const { backend } = await boot('#xmpp:romeo@montague.net?message');
        expect(location.hash).toBe('');
        await backend.stop();
    });

    it('opens a chat without asking: nothing is sent for it', async () => {
        const { backend, store } = await boot('#xmpp:romeo@montague.net?message');
        await wait(30);
        expect(store.state.openChat).toBe('romeo@montague.net');
        expect(store.ui.state.dialog).toBeNull();
        await backend.stop();
    });

    it('asks before joining a room, naming the room, and joins only on yes', async () => {
        const { backend, store, sent } = await boot('#xmpp:evil@conf.example?join');
        // The mock connects the account 400 ms after the start; the join waits for that.
        await wait(500);
        expect(joins(sent)).toEqual([]);
        expect(store.state.openChat).toBe('');
        const dialog = store.ui.state.dialog!;
        expect(dialog).not.toBeNull();
        expect(dialog.type).toBe('confirm');
        expect(dialog.title).toBe('Join evil@conf.example?');
        expect(dialog.type === 'confirm' && dialog.text).toContain('your address');
        expect(dialog.type === 'confirm' && dialog.confirm).toBe('Join room');

        if (dialog.type === 'confirm') dialog.resolve(true);
        await wait(30);
        expect(joins(sent).map((f) => f[2])).toEqual([{ acc: ACCOUNT, jid: 'evil@conf.example', autojoin: 1 }]);
        expect(store.state.openChat).toBe('evil@conf.example');
        expect(store.ui.state.dialog).toBeNull();
        await backend.stop();
    });

    it('joins nothing when the question is declined', async () => {
        const { backend, store, sent } = await boot('#xmpp:evil@conf.example?join');
        await wait(500);
        const dialog = store.ui.state.dialog!;
        expect(dialog.title).toBe('Join evil@conf.example?');
        if (dialog.type === 'confirm') dialog.resolve(false);
        await wait(30);
        expect(joins(sent)).toEqual([]);
        expect(store.state.openChat).toBe('');
        expect(store.ui.state.dialog).toBeNull();
        // Asked once: the link is spent.
        await wait(100);
        expect(store.ui.state.dialog).toBeNull();
        await backend.stop();
    });

    it('asks before accepting an invitation, naming the inviter, and sends the request only on yes', async () => {
        const { backend, store, asked } = await boot('#xmpp:mallory@example.org?roster;preauth=Q');
        await wait(500);
        expect(accepts(asked)).toEqual([]);
        const dialog = store.ui.state.dialog!;
        expect(dialog).not.toBeNull();
        expect(dialog.title).toBe('Add mallory@example.org as a contact?');
        expect(dialog.type === 'confirm' && dialog.text).toContain('contact request');
        expect(dialog.type === 'confirm' && dialog.confirm).toBe('Add contact');

        if (dialog.type === 'confirm') dialog.resolve(true);
        await wait(50);
        expect(accepts(asked).map((f) => f[2])).toEqual([{ acc: ACCOUNT, uri: 'xmpp:mallory@example.org?roster;preauth=Q' }]);
        expect(store.ui.state.toast).toBe('Contact request sent to mallory@example.org.');
        await backend.stop();
    });

    it('accepts nothing when the invitation is declined', async () => {
        const { backend, store, asked } = await boot('#xmpp:mallory@example.org?roster;preauth=Q');
        await wait(500);
        const dialog = store.ui.state.dialog!;
        expect(dialog.title).toBe('Add mallory@example.org as a contact?');
        if (dialog.type === 'confirm') dialog.resolve(false);
        await wait(50);
        expect(accepts(asked)).toEqual([]);
        expect(store.ui.state.toast).toBe('');
        await backend.stop();
    });

    it('with no account yet, asks before keeping an invitation for the first sign-in', async () => {
        const { backend, store, shell, asked } = await boot('#xmpp:mallory@example.org?roster;preauth=Q', { accounts: [] });
        await wait(30);
        const dialog = store.ui.state.dialog!;
        expect(dialog).not.toBeNull();
        expect(dialog.title).toBe('Add mallory@example.org as a contact?');
        // Declined: no sign-in sheet opened for it, nothing kept.
        if (dialog.type === 'confirm') dialog.resolve(false);
        await wait(30);
        await shell.updateComplete;
        expect(shell.shadowRoot!.querySelector('aim-add-account')).toBeNull();
        expect(store.ui.state.toast).toBe('');
        store.signIn('me@example.org', 'pw');
        await wait(650);
        expect(accepts(asked)).toEqual([]);
        await backend.stop();
    });

    it('with no account yet, a confirmed invitation is accepted once the first account connects', async () => {
        const { backend, store, shell, asked } = await boot('#xmpp:mallory@example.org?roster;preauth=Q', { accounts: [] });
        await wait(30);
        const dialog = store.ui.state.dialog!;
        if (dialog.type === 'confirm') dialog.resolve(true);
        await wait(30);
        await shell.updateComplete;
        expect(shell.shadowRoot!.querySelector('aim-add-account')).not.toBeNull();
        expect(accepts(asked)).toEqual([]);
        store.signIn('me@example.org', 'pw');
        await wait(650);
        expect(accepts(asked).map((f) => f[2])).toEqual([{ acc: 'me@example.org', uri: 'xmpp:mallory@example.org?roster;preauth=Q' }]);
        expect(store.ui.state.toast).toBe('Contact request sent to mallory@example.org.');
        await backend.stop();
    });
});
