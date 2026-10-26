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

    it('with no account yet, asks before signing in with a code a link carries, and signs in only on yes', async () => {
        const uri = 'xmpp:eve%40evil.example?login;token=QQ;ua=u1;mech=HT-SHA-256-NONE';
        for (const yes of [false, true]) {
            const { backend, store, asked } = await boot(`#${uri}`, { accounts: [] });
            await wait(30);
            const signIns = () => asked.filter((f) => f[0] === 'account' && f[1] === 'add_from_uri');
            expect(signIns()).toEqual([]);
            const dialog = store.ui.state.dialog!;
            expect(dialog.title).toBe('Sign in as eve@evil.example?');
            if (dialog.type === 'confirm') dialog.resolve(yes);
            await wait(50);
            expect(signIns().length).toBe(yes ? 1 : 0);
            await backend.stop();
            document.body.replaceChildren();
        }
    });

    it('opens a chat with the body a link suggests in the field, sending nothing', async () => {
        const { backend, store, sent } = await boot('#xmpp:romeo@montague.net?message;body=Hello%20Romeo');
        await wait(60);
        expect(store.state.openChat).toBe('romeo@montague.net');
        const { drafts } = await import('../src/state/drafts.js');
        expect(drafts(store).get(ACCOUNT, 'romeo@montague.net').text).toBe('Hello Romeo');
        expect(sent.filter((f) => f[0] === 'message')).toEqual([]);
        await backend.stop();
    });

    it('joins a room with the password the link carries, once asked', async () => {
        const { backend, store, sent } = await boot('#xmpp:club@conf.example?join;password=pw1');
        await wait(500);
        const dialog = store.ui.state.dialog!;
        if (dialog.type === 'confirm') dialog.resolve(true);
        await wait(30);
        expect(joins(sent).map((f) => f[2])).toEqual([{ acc: ACCOUNT, jid: 'club@conf.example', autojoin: 1, password: 'pw1' }]);
        await backend.stop();
    });

    it('asks before adding a contact a link names, and adds it with the suggested name only on yes', async () => {
        const { backend, store, sent, asked } = await boot('#xmpp:tybalt@capulet.lit?roster;name=Tybalt');
        await wait(500);
        const adds = () => [...sent, ...asked].filter((f) => f[0] === 'roster' && f[1] === 'add');
        expect(adds()).toEqual([]);
        // The link's name is its author's: offered in the name dialog, with the link's warning (state/contact-name.ts).
        const dialog = store.ui.state.dialog!;
        expect(dialog.title).toBe('Add contact');
        expect(dialog.text).toContain('A link asks this app to add tybalt@capulet.lit to your contacts.');
        expect(dialog.type === 'prompt' && [dialog.value, dialog.address]).toEqual(['Tybalt', 'tybalt@capulet.lit']);
        if (dialog.type === 'prompt') dialog.resolve('Tybalt');
        await wait(30);
        expect(adds().map((f) => f[2])).toEqual([{ acc: ACCOUNT, jid: 'tybalt@capulet.lit', name: 'Tybalt' }]);
        await backend.stop();
    });

    it('adds nobody when the name dialog of a link is cancelled, and adds unnamed when its name is cleared', async () => {
        const { backend, store, sent, asked } = await boot('#xmpp:tybalt@capulet.lit?roster;name=Tybalt');
        await wait(500);
        const adds = () => [...sent, ...asked].filter((f) => f[0] === 'roster' && f[1] === 'add');
        const dialog = store.ui.state.dialog!;
        if (dialog.type === 'prompt') dialog.resolve(null);
        await wait(30);
        expect(adds()).toEqual([]);
        await backend.stop();
        const again = await boot('#xmpp:tybalt@capulet.lit?roster;name=Tybalt');
        await wait(500);
        const d2 = again.store.ui.state.dialog!;
        if (d2.type === 'prompt') d2.resolve('  ');
        await wait(30);
        expect([...again.sent, ...again.asked].filter((f) => f[0] === 'roster' && f[1] === 'add').map((f) => f[2])).toEqual([{ acc: ACCOUNT, jid: 'tybalt@capulet.lit' }]);
        await again.backend.stop();
        await backend.stop();
    });

    it('asks before inviting someone into a room, and sends the invitation only on yes', async () => {
        const { backend, store, sent } = await boot('#xmpp:club@conf.example?invite;jid=juliet@capulet.lit');
        await wait(500);
        const invites = () => sent.filter((f) => f[0] === 'muc' && f[1] === 'invite');
        expect(invites()).toEqual([]);
        const dialog = store.ui.state.dialog!;
        expect(dialog.title).toBe('Invite juliet@capulet.lit?');
        if (dialog.type === 'confirm') dialog.resolve(true);
        await wait(30);
        expect(invites().map((f) => f[2])).toEqual([{ acc: ACCOUNT, jid: 'club@conf.example', to: 'juliet@capulet.lit' }]);
        await backend.stop();
    });

    it('opens the sign-up on the server a register link names', async () => {
        const { backend, shell } = await boot('#xmpp:example.net?register', { accounts: [] });
        await wait(30);
        await shell.updateComplete;
        const sheet = shell.shadowRoot!.querySelector('aim-add-account') as (HTMLElement & { stage: string; server: string }) | null;
        expect(sheet).not.toBeNull();
        expect(sheet!.stage).toBe('register');
        expect(sheet!.server).toBe('example.net');
        await backend.stop();
    });

    it('asks before taking OMEMO keys from a link, and opens the verification with them on yes', async () => {
        const { backend, store } = await boot('#xmpp:romeo@montague.net?omemo-sid-1837462=05a1b2');
        await wait(60);
        const dialog = store.ui.state.dialog!;
        expect(dialog.title).toBe('Verify the keys of romeo@montague.net?');
        const opened = vi.spyOn(store.ui, 'open');
        if (dialog.type === 'confirm') dialog.resolve(true);
        await wait(30);
        expect(opened).toHaveBeenCalledWith('verify-keys', {
            acc: ACCOUNT,
            jid: 'romeo@montague.net',
            code: 'xmpp:romeo@montague.net?omemo-sid-1837462=05a1b2',
        });
        await backend.stop();
    });
});
