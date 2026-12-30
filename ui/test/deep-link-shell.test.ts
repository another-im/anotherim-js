// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { AimAppShell } from '../src/views/app-shell.js';
import { WAIT } from './timing.js';

/*
 * The `#xmpp:` deep link acted on by the shell (`app-shell.ts`,
 * `#followDeepLink`). A link is whatever page opened the app, so the two
 * actions that send the user's address somewhere -- joining a room,
 * accepting an invitation -- are asked about first, and nothing goes to the
 * backend before the answer. A chat with an address the app does not have
 * is asked too: asking what the address is tells its server who followed
 * the link (AUD-J B-1).
 */

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The question a link put up, once it is up: for a join, an invitation or a
 * contact that is after the mock has connected the account (half a second
 * on, later on a loaded machine), so the test waits for the dialog itself.
 */
async function question(store: Store) {
    return vi.waitFor(() => {
        const d = store.ui.state.dialog;
        expect(d).not.toBeNull();
        return d!;
    }, WAIT);
}

/** Until `check` holds: what an answer to the question sets going. */
const until = (check: () => void) => vi.waitFor(check, WAIT);

/** The question a link asks before anything is sent about its address (AUD-J B-1), answered. */
async function answer(store: Store, title: string, yes = true) {
    const d = await question(store);
    expect(d.title).toBe(title);
    if (d.type === 'confirm') d.resolve(yes);
    await vi.waitFor(() => expect(store.ui.state.dialog === d).toBe(false), WAIT);
}
const identified = (asked: Array<[string, string, Args]>) => asked.filter((f) => f[0] === 'roster' && f[1] === 'identify');

/** The client booted as `main.ts` boots it, with the fragment already in the location. */
async function boot(hash: string, options: { accounts?: string[] } = {}, roomInfo?: Record<string, unknown>, answers: Record<string, unknown> = {}) {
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
        // The room's disco#info as `disco info` and `muc room_info` read it, where a test gives one.
        if (roomInfo && m === 'muc' && n === 'room_info') return Promise.resolve(roomInfo as never);
        if (roomInfo && m === 'disco' && n === 'info' && a?.jid === roomInfo.jid) return Promise.resolve(roomInfo as never);
        // Any other answer a test gives, by `module.method`.
        if (`${m}.${n}` in answers) return Promise.resolve(answers[`${m}.${n}`] as never);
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
/** A frame's args without the nick our own name adds to a contact request. */
const withoutNick = (a: Args): Args => Object.fromEntries(Object.entries(a).filter(([k]) => k !== 'nick'));

afterEach(() => {
    document.body.replaceChildren();
    location.hash = '';
});

describe('a deep link that would act for the user', () => {
    it('takes the fragment off the location so a reload does not replay it', async () => {
        const { backend, store, sent } = await boot('#xmpp:romeo@montague.net?message');
        expect(location.hash).toBe('');
        // The link acted on (asked about once the account is up) before the backend goes.
        await answer(store, 'Open a chat with romeo@montague.net?');
        await until(() => expect(store.state.openChat).toBe('romeo@montague.net'));
        await until(() => expect(sent.some((f) => f[0] === 'message' && f[1] === 'pull' && f[2].jid === 'romeo@montague.net')).toBe(true));
        await backend.stop();
    });

    it('asks before a chat with an address the app does not have, and asks nothing about it before yes (AUD-J B-1)', async () => {
        const { backend, store, sent, asked } = await boot('#xmpp:romeo@montague.net?message');
        const dialog = await question(store);
        // Nothing about the address left the account yet: its server would learn who followed the link.
        expect(identified(asked)).toEqual([]);
        expect(dialog.title).toBe('Open a chat with romeo@montague.net?');
        expect(dialog.type === 'confirm' && [dialog.text, dialog.confirm]).toEqual(['montague.net will see your address.', 'Open chat']);
        if (dialog.type === 'confirm') dialog.resolve(true);
        await until(() => expect(store.state.openChat).toBe('romeo@montague.net'));
        expect(identified(asked).map((f) => f[2].address)).toEqual(['romeo@montague.net']);
        // The chat's history asked for before the backend goes.
        await until(() => expect(sent.some((f) => f[0] === 'message' && f[1] === 'pull' && f[2].jid === 'romeo@montague.net')).toBe(true));
        await backend.stop();
    });

    it('asks before joining a room, naming the room, and joins only on yes', async () => {
        const { backend, store, sent } = await boot('#xmpp:evil@conf.example?join');
        // The mock connects the account 400 ms after the start; the join waits for that.
        const dialog = await question(store);
        expect(joins(sent)).toEqual([]);
        expect(store.state.openChat).toBe('');
        expect(dialog.type).toBe('confirm');
        expect(dialog.title).toBe('Join evil@conf.example?');
        expect(dialog.type === 'confirm' && dialog.text).toContain('your address');
        expect(dialog.type === 'confirm' && dialog.confirm).toBe('Join room');

        if (dialog.type === 'confirm') dialog.resolve(true);
        // The room's row, never a 1:1 chat with the room's bare address (libtacky #28).
        await until(() => expect(store.state.openChat).toBe('evil@conf.example?join'));
        expect(joins(sent).map((f) => f[2])).toEqual([{ acc: ACCOUNT, jid: 'evil@conf.example', autojoin: 1 }]);
        expect(store.ui.state.dialog).toBeNull();
        await backend.stop();
    });

    // Issue #250 K216: the toast named the invitee by their raw address.
    it("names the invitee of a room-invite link by the contact's name in the toast once asked", async () => {
        const { backend, store } = await boot('#xmpp:club@conf.example?invite;jid=mira@example.org');
        const toasts: string[] = [];
        const toast = store.ui.toast.bind(store.ui);
        vi.spyOn(store.ui, 'toast').mockImplementation((text, ...rest) => {
            toasts.push(text);
            return toast(text, ...rest);
        });
        await answer(store, 'Invite mira@example.org?');
        await until(() => expect(toasts).toEqual(['Invitation sent to Mira.']));
        await backend.stop();
    });

    it('joins nothing when the question is declined', async () => {
        const { backend, store, sent } = await boot('#xmpp:evil@conf.example?join');
        const dialog = await question(store);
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
        const dialog = await question(store);
        expect(accepts(asked)).toEqual([]);
        expect(dialog.title).toBe('Add mallory@example.org as a contact?');
        expect(dialog.type === 'confirm' && dialog.text).toContain('once accepted, see when you are online');
        expect(dialog.type === 'confirm' && dialog.confirm).toBe('Add contact');

        if (dialog.type === 'confirm') dialog.resolve(true);
        await until(() => expect(store.ui.state.toast).toBe('Contact request sent to mallory@example.org.'));
        expect(accepts(asked).map((f) => f[2])).toEqual([{ acc: ACCOUNT, uri: 'xmpp:mallory@example.org?roster;preauth=Q' }]);
        // The person is in sight: the list has no row for a contact nobody wrote to.
        await until(() => expect(store.state).toMatchObject({ openChat: 'mallory@example.org', activeAccount: ACCOUNT }));
        await backend.stop();
    });

    it('accepts nothing when the invitation is declined', async () => {
        const { backend, store, asked } = await boot('#xmpp:mallory@example.org?roster;preauth=Q');
        const dialog = await question(store);
        expect(dialog.title).toBe('Add mallory@example.org as a contact?');
        if (dialog.type === 'confirm') dialog.resolve(false);
        await wait(50);
        expect(accepts(asked)).toEqual([]);
        expect(store.ui.state.toast).toBe('');
        await backend.stop();
    });

    it('with no account yet, asks before keeping an invitation for the first sign-in', async () => {
        const { backend, store, shell, asked } = await boot('#xmpp:mallory@example.org?roster;preauth=Q', { accounts: [] });
        const dialog = await question(store);
        expect(dialog.title).toBe('Add mallory@example.org as a contact?');
        // Declined: no sign-in sheet opened for it, nothing kept.
        if (dialog.type === 'confirm') dialog.resolve(false);
        await wait(30);
        await shell.updateComplete;
        expect(shell.shadowRoot!.querySelector('aim-add-account')).toBeNull();
        expect(store.ui.state.toast).toBe('');
        store.signIn('me@example.org', 'pw');
        // Past the first account's connected (the mock's, half a second on): nothing accepted then either.
        await until(() => expect(store.state.connState['me@example.org']).toBe('connected'));
        await wait(30);
        expect(accepts(asked)).toEqual([]);
        await backend.stop();
    });

    it('with no account yet, a confirmed invitation is accepted once the first account connects', async () => {
        const { backend, store, shell, asked } = await boot('#xmpp:mallory@example.org?roster;preauth=Q', { accounts: [] });
        const dialog = await question(store);
        if (dialog.type === 'confirm') dialog.resolve(true);
        await until(async () => {
            await shell.updateComplete;
            expect(shell.shadowRoot!.querySelector('aim-add-account')).not.toBeNull();
        });
        expect(accepts(asked)).toEqual([]);
        store.signIn('me@example.org', 'pw');
        await until(() => expect(store.ui.state.toast).toBe('Contact request sent to mallory@example.org.'));
        expect(accepts(asked).map((f) => f[2])).toEqual([{ acc: 'me@example.org', uri: 'xmpp:mallory@example.org?roster;preauth=Q' }]);
        await backend.stop();
    });

    it('with no account yet, asks before signing in with a code a link carries, and signs in only on yes', async () => {
        const uri = 'xmpp:eve%40evil.example?login;token=QQ;ua=u1;mech=HT-SHA-256-NONE';
        for (const yes of [false, true]) {
            const { backend, store, asked } = await boot(`#${uri}`, { accounts: [] });
            const signIns = () => asked.filter((f) => f[0] === 'account' && f[1] === 'add_from_uri');
            const dialog = await question(store);
            expect(signIns()).toEqual([]);
            expect(dialog.title).toBe('Sign in as eve@evil.example?');
            if (dialog.type === 'confirm') dialog.resolve(yes);
            if (yes) await until(() => expect(signIns().length).toBe(1));
            else await wait(50);
            expect(signIns().length).toBe(yes ? 1 : 0);
            await backend.stop();
            document.body.replaceChildren();
        }
    });

    it('names the server a sign-in link would connect through when it is not the account\u2019s, Cancel first (the audit of 2026-10-27, U2)', async () => {
        const uri = 'xmpp:ann%40another.im?login;token=QQ;ua=u1;mech=HT-SHA-256-NONE;ws=wss%3A%2F%2Fxmpp.evil.example%2Fws';
        const { backend, store, asked } = await boot(`#${uri}`, { accounts: [] });
        const signIns = () => asked.filter((f) => f[0] === 'account' && f[1] === 'add_from_uri');
        const dialog = await question(store);
        expect(dialog.title).toBe('Sign in as ann@another.im?');
        expect(dialog.type === 'confirm' && dialog.text).toContain("through xmpp.evil.example, not another.im's own server");
        expect(dialog.type === 'confirm' && dialog.safeFocus).toBe(true);
        if (dialog.type === 'confirm') dialog.resolve(false);
        await wait(50);
        expect(signIns()).toEqual([]);
        await backend.stop();
        document.body.replaceChildren();

        // The account's own server, or one under it: the short question.
        const own = 'xmpp:ann%40another.im?login;token=QQ;ua=u1;mech=HT-SHA-256-NONE;ws=wss%3A%2F%2Fxmpp.another.im%2Fws';
        const again = await boot(`#${own}`, { accounts: [] });
        const plain = await question(again.store);
        expect(plain.type === 'confirm' && plain.text).toContain('Continue only if this is your own account.');
        expect(plain.type === 'confirm' && plain.safeFocus).toBeFalsy();
        await again.backend.stop();
    });

    it('asks nothing about the address and opens nothing when the chat link is declined (AUD-J B-1)', async () => {
        const { backend, store, asked } = await boot('#xmpp:t123@evil.example');
        await answer(store, 'Open a chat with t123@evil.example?', false);
        await wait(100);
        expect(identified(asked)).toEqual([]);
        expect(store.state.openChat).toBe('');
        await backend.stop();
    });

    it('opens a chat with a contact the app already has without asking (AUD-J B-1)', async () => {
        const { backend, store, shell } = await boot('');
        await until(() => expect(store.state.connState[ACCOUNT]).toBe('connected'));
        await until(() => expect(store.state.roster.some((r) => r.jid === 'mira@example.org')).toBe(true));
        shell.followUri('xmpp:mira@example.org');
        await until(() => expect(store.state.openChat).toBe('mira@example.org'));
        expect(store.ui.state.dialog).toBeNull();
        await backend.stop();
    });

    it('opens a chat with the body a link suggests in the field, sending nothing', async () => {
        const { backend, store, sent } = await boot('#xmpp:romeo@montague.net?message;body=Hello%20Romeo');
        await answer(store, 'Open a chat with romeo@montague.net?');
        const { drafts } = await import('../src/state/drafts.js');
        await until(() => {
            expect(store.state.openChat).toBe('romeo@montague.net');
            expect(drafts(store).get(ACCOUNT, 'romeo@montague.net').text).toBe('Hello Romeo');
        });
        // Nothing sent; the open chat asking where its newest row is (`message pull`) sends nothing.
        expect(sent.filter((f) => f[0] === 'message' && f[1] !== 'pull')).toEqual([]);
        await backend.stop();
    });

    it("joins a room by the link's token once asked, keeping no password in the bookmark (XEP-0488, review13 APP-5)", async () => {
        const { backend, store, sent, asked } = await boot('#xmpp:club@conf.example?join;password=pw1');
        const byLink = () => asked.filter((f) => f[0] === 'muc' && f[1] === 'join_by_link');
        const dialog = await question(store);
        expect(byLink()).toEqual([]);
        if (dialog.type === 'confirm') dialog.resolve(true);
        await until(() => expect(joins(sent)).toHaveLength(1));
        expect(byLink().map((f) => f[2])).toEqual([{ acc: ACCOUNT, uri: 'xmpp:club@conf.example?join;password=pw1' }]);
        expect(joins(sent).map((f) => f[2])).toEqual([{ acc: ACCOUNT, jid: 'club@conf.example', autojoin: 1 }]);
        await backend.stop();
    });

    it("keeps a link's real room password in the bookmark, as before join_by_link: a password-protected room with no invite tokens", async () => {
        const info = { jid: 'club@conf.example', fetched: true, password_protected: true, features: ['muc_passwordprotected'] };
        const { backend, store, sent, asked } = await boot('#xmpp:club@conf.example?join;password=pw1', {}, info);
        const dialog = await question(store);
        if (dialog.type === 'confirm') dialog.resolve(true);
        await until(() => expect(joins(sent)).toHaveLength(1));
        expect(asked.filter((f) => f[0] === 'muc' && f[1] === 'join_by_link')).toHaveLength(1);
        expect(joins(sent).map((f) => f[2])).toEqual([{ acc: ACCOUNT, jid: 'club@conf.example', autojoin: 1, password: 'pw1' }]);
        await backend.stop();
    });

    it("keeps an escaped ';' in a link's password whole, to libtacky and into the bookmark (RFC 5122)", async () => {
        const info = { jid: 'club@conf.example', fetched: true, password_protected: true, features: ['muc_passwordprotected'] };
        const { backend, store, sent, asked } = await boot('#xmpp:club@conf.example?join;password=s%3Bcret', {}, info);
        const dialog = await question(store);
        if (dialog.type === 'confirm') dialog.resolve(true);
        await until(() => expect(joins(sent)).toHaveLength(1));
        expect(asked.filter((f) => f[0] === 'muc' && f[1] === 'join_by_link').map((f) => f[2].uri)).toEqual(['xmpp:club@conf.example?join;password=s%3Bcret']);
        expect(joins(sent).map((f) => f[2])).toEqual([{ acc: ACCOUNT, jid: 'club@conf.example', autojoin: 1, password: 's;cret' }]);
        await backend.stop();
    });

    it('keeps no XEP-0488 token, even of a password-protected room that hands out invite tokens', async () => {
        const info = { jid: 'club@conf.example', fetched: true, password_protected: true, features: ['muc_passwordprotected', 'urn:xmpp:muc-token-invite:0'] };
        const { backend, store, sent } = await boot('#xmpp:club@conf.example?join;password=tok1', {}, info);
        const dialog = await question(store);
        if (dialog.type === 'confirm') dialog.resolve(true);
        await until(() => expect(joins(sent)).toHaveLength(1));
        expect(joins(sent).map((f) => f[2])).toEqual([{ acc: ACCOUNT, jid: 'club@conf.example', autojoin: 1 }]);
        await backend.stop();
    });

    it('joins a room a link names without a token by its bookmark, once asked', async () => {
        const { backend, store, sent, asked } = await boot('#xmpp:club@conf.example?join');
        const dialog = await question(store);
        if (dialog.type === 'confirm') dialog.resolve(true);
        await until(() => expect(joins(sent)).toHaveLength(1));
        expect(joins(sent).map((f) => f[2])).toEqual([{ acc: ACCOUNT, jid: 'club@conf.example', autojoin: 1 }]);
        expect(asked.filter((f) => f[0] === 'muc' && f[1] === 'join_by_link')).toEqual([]);
        await backend.stop();
    });

    it("asks first, then opens a MUX room's invite card for a token link of a room on the server's MUX service, joining nothing", async () => {
        const { backend, store, sent, asked } = await boot('#xmpp:pond@mux.another.im?join;password=Zk3vQm9xT1bR4yW8nA2cEg');
        const previews = () => asked.filter((f) => f[0] === 'mux' && f[1] === 'preview');
        const dialog = await question(store);
        // Nothing went to the room before the answer (RV-PR138 M1).
        expect(previews()).toEqual([]);
        expect(dialog.title).toBe('Join pond@mux.another.im?');
        if (dialog.type === 'confirm') dialog.resolve(true);
        await until(() => expect(store.ui.state.sheets.at(-1)?.kind).toBe('join-room'));
        expect(store.ui.state.sheets.at(-1)!.props).toMatchObject({ acc: ACCOUNT, link: 'xmpp:pond@mux.another.im?join;password=Zk3vQm9xT1bR4yW8nA2cEg' });
        expect(joins(sent)).toEqual([]);
        await backend.stop();
    });

    it("never sends a plain room's password to the room as a MUX token (RV-PR138 M1)", async () => {
        const { backend, store, asked } = await boot('#xmpp:club@conf.example?join;password=pw1');
        const dialog = await question(store);
        expect(dialog.title).toBe('Join club@conf.example?');
        expect(asked.filter((f) => f[0] === 'mux' && f[1] === 'preview')).toEqual([]);
        if (dialog.type === 'confirm') dialog.resolve(false);
        await backend.stop();
    });

    it('asks before adding a contact a link names, and adds it with the suggested name only on yes', async () => {
        const { backend, store, sent, asked } = await boot('#xmpp:tybalt@capulet.lit?roster;name=Tybalt');
        const adds = () => [...sent, ...asked].filter((f) => f[0] === 'roster' && f[1] === 'add');
        // Asked first, with the link's warning, before its address is asked about (AUD-J B-1).
        const first = await question(store);
        expect(identified(asked)).toEqual([]);
        expect(first.type === 'confirm' && first.text).toContain('They get your address and, once accepted, see when you are online.');
        await answer(store, 'Add tybalt@capulet.lit as a contact?');
        // The link's name is its author's: offered in the name dialog (state/contact-name.ts).
        const dialog = await question(store);
        expect(adds()).toEqual([]);
        expect(dialog.title).toBe('Add contact');
        expect(dialog.type === 'prompt' && [dialog.value, dialog.address]).toEqual(['Tybalt', 'tybalt@capulet.lit']);
        if (dialog.type === 'prompt') dialog.resolve('Tybalt');
        await until(() => expect(adds()).toHaveLength(1));
        // Our nick rides with the request where the header has read it (XEP-0172, PA2 M8).
        expect(adds().map((f) => withoutNick(f[2]))).toEqual([{ acc: ACCOUNT, jid: 'tybalt@capulet.lit', name: 'Tybalt' }]);
        await backend.stop();
    });

    it('adds nobody when the name dialog of a link is cancelled, and adds unnamed when its name is cleared', async () => {
        const { backend, store, sent, asked } = await boot('#xmpp:tybalt@capulet.lit?roster;name=Tybalt');
        const adds = () => [...sent, ...asked].filter((f) => f[0] === 'roster' && f[1] === 'add');
        await answer(store, 'Add tybalt@capulet.lit as a contact?');
        const dialog = await question(store);
        if (dialog.type === 'prompt') dialog.resolve(null);
        await wait(30);
        expect(adds()).toEqual([]);
        await backend.stop();
        const again = await boot('#xmpp:tybalt@capulet.lit?roster;name=Tybalt');
        await answer(again.store, 'Add tybalt@capulet.lit as a contact?');
        const d2 = await question(again.store);
        if (d2.type === 'prompt') d2.resolve('  ');
        const againAdds = () => [...again.sent, ...again.asked].filter((f) => f[0] === 'roster' && f[1] === 'add');
        await until(() => expect(againAdds()).toHaveLength(1));
        expect([...again.sent, ...again.asked].filter((f) => f[0] === 'roster' && f[1] === 'add').map((f) => withoutNick(f[2]))).toEqual([{ acc: ACCOUNT, jid: 'tybalt@capulet.lit' }]);
        await again.backend.stop();
        await backend.stop();
    });

    it('asks to join a room a link names without ?join, never opening it as a 1:1 chat or adding it (the kapital case)', async () => {
        const { backend, store, sent, asked } = await boot('#xmpp:kapital@conference.another.im');
        // Asked first, then asked about (roster identify): a room, so its join is the question.
        await answer(store, 'Open a chat with kapital@conference.another.im?');
        const dialog = await question(store);
        expect(asked.filter((f) => f[0] === 'roster' && f[1] === 'identify').map((f) => f[2].address)).toContain('kapital@conference.another.im');
        expect(dialog.title).toBe('Join kapital@conference.another.im?');
        expect(dialog.type === 'confirm' && dialog.confirm).toBe('Join room');
        expect(store.state.openChat).toBe('');
        if (dialog.type === 'confirm') dialog.resolve(true);
        await until(() => expect(store.state.openChat).toBe('kapital@conference.another.im?join'));
        expect(joins(sent).map((f) => f[2])).toEqual([{ acc: ACCOUNT, jid: 'kapital@conference.another.im', autojoin: 1 }]);
        expect([...sent, ...asked].filter((f) => f[0] === 'roster' && f[1] === 'add')).toEqual([]);
        await backend.stop();
    });

    it('asks to join, not to add, a room a ?roster link names', async () => {
        const { backend, store, sent, asked } = await boot('#xmpp:kapital@conference.another.im?roster');
        await answer(store, 'Add kapital@conference.another.im as a contact?');
        const dialog = await question(store);
        expect(dialog.title).toBe('Join kapital@conference.another.im?');
        if (dialog.type === 'confirm') dialog.resolve(false);
        await wait(30);
        expect(joins(sent)).toEqual([]);
        expect([...sent, ...asked].filter((f) => f[0] === 'roster' && f[1] === 'add')).toEqual([]);
        await backend.stop();
    });

    it('adds nobody at a server that does not exist, and says so once asked', async () => {
        const { backend, store, sent, asked } = await boot('#xmpp:friend@nowhere.invalid?roster');
        await answer(store, 'Add friend@nowhere.invalid as a contact?');
        await until(() => expect(store.ui.state.toast).toBe('nowhere.invalid was not found.'));
        expect(store.ui.state.dialog).toBeNull();
        expect([...sent, ...asked].filter((f) => f[0] === 'roster' && f[1] === 'add')).toEqual([]);
        await backend.stop();
    });

    it('asks Open anyway for a chat link whose server does not answer, and opens it on yes', async () => {
        const slow = { kind: 'unreachable', jid: 'friend@slow.example', protocol: '', category: '', type: '', name: '', gateway: '', exists: false, mux_room: '', reason: 'remote-server-timeout', text: '' };
        const { backend, store } = await boot('#xmpp:friend@slow.example', {}, undefined, { 'roster.identify': slow });
        await answer(store, 'Open a chat with friend@slow.example?');
        const dialog = await question(store);
        expect([dialog.title, dialog.type === 'confirm' && dialog.confirm]).toEqual(['slow.example does not answer.', 'Open anyway']);
        expect(store.state.openChat).toBe('');
        if (dialog.type === 'confirm') dialog.resolve(true);
        await until(() => expect(store.state.openChat).toBe('friend@slow.example'));
        await backend.stop();
    });

    it('asks Add anyway for a ?roster link whose server does not answer; Cancel adds nobody, yes adds', async () => {
        const slow = { kind: 'unreachable', jid: 'friend@slow.example', protocol: '', category: '', type: '', name: '', gateway: '', exists: false, mux_room: '', reason: 'remote-server-timeout', text: '' };
        const first = await boot('#xmpp:friend@slow.example?roster', {}, undefined, { 'roster.identify': slow });
        const adds = (b: typeof first) => [...b.sent, ...b.asked].filter((f) => f[0] === 'roster' && f[1] === 'add');
        await answer(first.store, 'Add friend@slow.example as a contact?');
        const no = await question(first.store);
        expect([no.title, no.type === 'confirm' && no.confirm]).toEqual(['slow.example does not answer.', 'Add anyway']);
        if (no.type === 'confirm') no.resolve(false);
        await wait(30);
        expect(adds(first)).toEqual([]);
        await first.backend.stop();
        const again = await boot('#xmpp:friend@slow.example?roster', {}, undefined, { 'roster.identify': slow });
        await answer(again.store, 'Add friend@slow.example as a contact?');
        const yes = await question(again.store);
        if (yes.type === 'confirm') yes.resolve(true);
        await until(() => expect(adds(again).map((f) => f[2].jid)).toEqual(['friend@slow.example']));
        // Asked about once: Add anyway is not asked twice.
        expect(again.asked.filter((f) => f[0] === 'roster' && f[1] === 'identify')).toHaveLength(1);
        await again.backend.stop();
    });

    it('opens no chat with an address at a server that does not exist, and says so', async () => {
        const { backend, store } = await boot('#xmpp:friend@nowhere.invalid');
        await answer(store, 'Open a chat with friend@nowhere.invalid?');
        await until(() => expect(store.ui.state.toast).toBe('nowhere.invalid was not found.'));
        expect(store.state.openChat).toBe('');
        await backend.stop();
    });

    it('opens a chat with a person a link names without a query, once asked what the address is', async () => {
        const { backend, store, sent, asked } = await boot('#xmpp:juliet@capulet.lit');
        await answer(store, 'Open a chat with juliet@capulet.lit?');
        await until(() => expect(store.state.openChat).toBe('juliet@capulet.lit'));
        expect(asked.some((f) => f[0] === 'roster' && f[1] === 'identify')).toBe(true);
        expect(store.ui.state.dialog).toBeNull();
        await until(() => expect(sent.some((f) => f[0] === 'message' && f[1] === 'pull' && f[2].jid === 'juliet@capulet.lit')).toBe(true));
        await backend.stop();
    });

    it('asks before inviting someone into a room, and sends the invitation only on yes', async () => {
        const { backend, store, sent } = await boot('#xmpp:club@conf.example?invite;jid=juliet@capulet.lit');
        const invites = () => sent.filter((f) => f[0] === 'muc' && (f[1] === 'invite' || f[1] === 'direct_invite'));
        const dialog = await question(store);
        expect(invites()).toEqual([]);
        expect(dialog.title).toBe('Invite juliet@capulet.lit?');
        if (dialog.type === 'confirm') dialog.resolve(true);
        await until(() => expect(invites()).toHaveLength(1));
        // A direct invitation (XEP-0249): the mock's room is not members-only, so not through the room as well.
        expect(invites().map((f) => [f[1], f[2]])).toEqual([['direct_invite', { acc: ACCOUNT, jid: 'club@conf.example', to: 'juliet@capulet.lit' }]]);
        await backend.stop();
    });

    it("invites by the room page's rule in a members-only room: directly to a known member, through the room only for someone it must admit", async () => {
        const info = { jid: 'club@conf.example', fetched: true, members_only: true };
        // We are a plain member, away; juliet is a member the people read lists, nobody else is.
        const people = { people: [{ nick: 'juliet', jid: 'juliet@capulet.lit', affiliation: 'member', role: 'none', present: false }] };
        const answers = { 'muc.people': people, 'muc.my_nick': '', 'muc.get_list': [] };
        for (const [to, how] of [
            ['juliet@capulet.lit', 'direct_invite'],
            ['tybalt@capulet.lit', 'invite'],
        ] as const) {
            const { backend, store, sent } = await boot(`#xmpp:club@conf.example?invite;jid=${to}`, {}, info, answers);
            const invites = () => sent.filter((f) => f[0] === 'muc' && (f[1] === 'invite' || f[1] === 'direct_invite'));
            const dialog = await question(store);
            if (dialog.type === 'confirm') dialog.resolve(true);
            await until(() => expect(invites()).toHaveLength(1));
            // One invitation each, never both (the room refuses a member's mediated one: lane MB).
            expect(invites().map((f) => [f[1], f[2]])).toEqual([[how, { acc: ACCOUNT, jid: 'club@conf.example', to }]]);
            await wait(30);
            expect(invites()).toHaveLength(1);
            await backend.stop();
        }
    });

    it('asks before a register link connects to its server, and does nothing on no', async () => {
        const { backend, store, shell, asked, sent } = await boot('#xmpp:example.net?register');
        const register = () => [...asked, ...sent].filter((f) => f[0] === 'register');
        await answer(store, 'Create an account on example.net?', false);
        await wait(100);
        expect(shell.shadowRoot!.querySelector('aim-add-account')).toBeNull();
        expect(register()).toEqual([]);
        shell.followUri('xmpp:example.net?register');
        await answer(store, 'Create an account on example.net?');
        await until(() => expect(register()[0]).toMatchObject(['register', 'connect', { domain: 'example.net' }]));
        await backend.stop();
    });

    it('opens the sign-up on the server a register link names', async () => {
        const { backend, store, shell } = await boot('#xmpp:example.net?register', { accounts: [] });
        await answer(store, 'Create an account on example.net?');
        const sheet = await vi.waitFor(async () => {
            await shell.updateComplete;
            const el = shell.shadowRoot!.querySelector('aim-add-account') as (HTMLElement & { stage: string; server: string }) | null;
            expect(el).not.toBeNull();
            return el;
        }, WAIT);
        expect(sheet!.stage).toBe('register');
        expect(sheet!.server).toBe('example.net');
        await backend.stop();
    });

    it('asks before taking OMEMO keys from a link, and opens the verification with them on yes', async () => {
        const { backend, store } = await boot('#xmpp:romeo@montague.net?omemo-sid-1837462=05a1b2');
        const dialog = await question(store);
        expect(dialog.title).toBe('Verify the keys of romeo@montague.net?');
        const opened = vi.spyOn(store.ui, 'open');
        if (dialog.type === 'confirm') dialog.resolve(true);
        await until(() => expect(opened).toHaveBeenCalled());
        expect(opened).toHaveBeenCalledWith('verify-keys', {
            acc: ACCOUNT,
            jid: 'romeo@montague.net',
            code: 'xmpp:romeo@montague.net?omemo-sid-1837462=05a1b2',
        });
        await backend.stop();
    });

    // The owner, 2026-12-12: our own devices are trusted through the verify window alone, never by a scanned key list.
    it("opens our own devices, each with Verify, for a link with our own account's keys, not the key sheet", async () => {
        const { backend, store } = await boot(`#xmpp:${ACCOUNT}?omemo-sid-771001=05aa11`);
        const dialog = await question(store);
        const opened = vi.spyOn(store.ui, 'open');
        const shown = vi.spyOn(store.ui, 'show');
        if (dialog.type === 'confirm') dialog.resolve(true);
        await until(() => expect(shown).toHaveBeenCalled());
        expect(shown).toHaveBeenCalledWith('encryption-info', { acc: ACCOUNT, jid: ACCOUNT });
        expect(opened.mock.calls.some(([kind]) => kind === 'verify-keys')).toBe(false);
        await backend.stop();
    });
});
