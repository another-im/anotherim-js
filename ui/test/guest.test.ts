// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import {
    GUEST_CLOSED,
    GUEST_CLOSED_TOKEN,
    GUEST_FULL,
    GUEST_FULL_TOKEN,
    GUEST_MEETING,
    GUEST_MEETING_TOKEN,
    GUEST_NOANON,
    GUEST_NOANON_TOKEN,
    GUEST_POWFAIL,
    GUEST_POWFAIL_TOKEN,
    GUEST_SLOWPOW,
    GUEST_SLOWPOW_TOKEN,
} from '../src/protocol/mock/guests.js';
import { MUC2_TOKEN } from '../src/protocol/mock/muc2.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { guest } from '../src/state/guest.js';
import {
    GUEST_ACCOUNT_KEY,
    GUEST_NAME_KEY,
    guestLinkOfPath,
    guestUri,
    isGuestAccount,
    joinProblem,
    noAnonymous,
    powRefused,
    pathWithoutGuestLink,
    roomServer,
} from '../src/state/guest-link.js';
import { classify, takeDeepLink, uriFromPath } from '../src/state/deep-link.js';
import { gridKey, groupCallGrid } from '../src/state/group-call-grid.js';
import { AimAppShell } from '../src/views/app-shell.js';
import type { AimGuest } from '../src/views/guest.js';
import type { AimWelcome } from '../src/views/welcome.js';
import { WAIT } from './timing.js';

/*
 * The guest's way into a conference from a link (state/guest.ts,
 * views/guest.ts, muc2 docs/guests.md G5) on the mock: the route, the join
 * page and its card, Join as guest into the voice channel with the text
 * channel beside it, Leave ending the session, the one-line problems, and
 * the two other ways in handing the link back.
 */

const until = (check: () => void) => vi.waitFor(check, WAIT);
const link = (room: string, token: string) => `#xmpp:${room}?join;password=${token}`;

async function boot(hash: string, options: { accounts?: string[] } = { accounts: [] }) {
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

const pageOf = (shell: AimAppShell) => shell.shadowRoot!.querySelector<AimGuest>('aim-guest');
const inPage = (shell: AimAppShell, sel: string) => pageOf(shell)?.shadowRoot?.querySelector<HTMLElement>(sel) ?? null;
const adds = (sent: Array<[string, string, Args]>) => sent.filter((f) => f[0] === 'account' && f[1] === 'add');
const removes = (sent: Array<[string, string, Args]>) => sent.filter((f) => f[0] === 'account' && f[1] === 'remove');

async function typeName(shell: AimAppShell, name: string) {
    const input = inPage(shell, '#guest-name') as HTMLInputElement;
    input.value = name;
    input.dispatchEvent(new Event('input'));
    await pageOf(shell)!.updateComplete;
}

afterEach(() => {
    document.body.replaceChildren();
    location.hash = '';
    localStorage.clear();
});

describe('the link', () => {
    it('reads the short form /m/ROOM/TOKEN under any prefix, and nothing else', () => {
        expect(guestLinkOfPath('/m/Standup@muc2.another.im/Mt7p')).toEqual({ room: 'standup@muc2.another.im', token: 'Mt7p' });
        expect(guestLinkOfPath('/app/m/standup%40muc2.another.im/a%2Bb/')).toEqual({ room: 'standup@muc2.another.im', token: 'a+b' });
        expect(guestLinkOfPath('/m/Mt7p')).toBeNull();
        expect(guestLinkOfPath('/m/no-room/Mt7p')).toBeNull();
        expect(guestLinkOfPath('/app/')).toBeNull();
        expect(pathWithoutGuestLink('/app/m/a@b.c/t')).toBe('/app/');
        expect(pathWithoutGuestLink('/m/a@b.c/t/')).toBe('/');
    });

    it('turns the short form into the join link the app already understands', () => {
        const uri = uriFromPath('/m/standup@muc2.another.im/a+b')!;
        expect(uri).toBe(guestUri({ room: 'standup@muc2.another.im', token: 'a+b' }));
        expect(classify(uri)).toEqual({ kind: 'join', uri, jid: 'standup@muc2.another.im', password: 'a+b' });
    });

    it('takes the short form off the location as it takes the fragment', () => {
        const replaced: string[] = [];
        const loc = { hash: '', pathname: '/app/m/standup@muc2.another.im/Mt7p', search: '?x' } as Location;
        const hist = { replaceState: (_s: unknown, _t: string, url: string) => replaced.push(url) } as unknown as History;
        expect(takeDeepLink(loc, hist)).toMatchObject({ kind: 'join', jid: 'standup@muc2.another.im', password: 'Mt7p' });
        expect(replaced).toEqual(['/app/?x']);
    });

    it("names the room's own server: the service's domain without its first label", () => {
        expect(roomServer('standup@muc2.another.im')).toBe('another.im');
        expect(roomServer('town@muc.noanon.example')).toBe('noanon.example');
        expect(roomServer('room@example.org')).toBe('example.org');
    });

    it('says a refused join in one word: full, closed to guests, a bad token', () => {
        expect(joinProblem('service-unavailable', '')).toBe('full');
        expect(joinProblem('forbidden', '')).toBe('closed');
        expect(joinProblem('not-authorized', 'expired-token')).toBe('bad-token');
        expect(joinProblem('', '', 'not-authorized: expired-token')).toBe('bad-token');
        expect(joinProblem('conflict', '')).toBe('failed');
    });

    it('tells no ANONYMOUS by libtacky\u2019s code, any other refusal apart', () => {
        expect(noAnonymous({ code: 'NO_ANONYMOUS' })).toBe(true);
        expect(noAnonymous({ code: '' })).toBe(false);
        expect(noAnonymous({})).toBe(false);
        expect(powRefused({ code: 'POW_REQUIRED' })).toBe(true);
        expect(powRefused({ code: 'POW_REJECTED' })).toBe(true);
        expect(powRefused({ code: 'NO_ANONYMOUS' })).toBe(false);
    });
});

describe('the join page', () => {
    it('opens for a join link with no account, signs in anonymously on the room’s server and shows the card', async () => {
        const { backend, shell, sent, store } = await boot(link(GUEST_MEETING, GUEST_MEETING_TOKEN));
        await until(() => expect(pageOf(shell)).not.toBeNull());
        expect(shell.shadowRoot!.querySelector('aim-welcome')).toBeNull();
        await until(() => expect(inPage(shell, '.room-name')?.textContent).toBe('Daily standup'));
        expect(inPage(shell, '.chip.online')?.textContent).toBe('3 online');
        expect(adds(sent).map((f) => f[2])).toEqual([{ acc: 'another.im', anonymous: 1, nick: 'guest' }]);
        expect(isGuestAccount('another.im')).toBe(true);
        expect(localStorage.getItem(GUEST_ACCOUNT_KEY)).toBe('another.im');
        // The three ways in, in that order.
        const ways = [...pageOf(shell)!.shadowRoot!.querySelectorAll('.ways .btn')].map((b) => b.className.split(' ').at(-1));
        expect(ways).toEqual(['join-guest', 'sign-in', 'create']);
        // No name, no join.
        expect((inPage(shell, '.join-guest') as HTMLButtonElement).disabled).toBe(true);
        expect(guest(store).active).toBe(true);
        await backend.stop();
    });

    it('joins as a guest: the token with the name, the voice channel, the text channel beside it', async () => {
        const { backend, shell, sent, asked, store } = await boot(link(GUEST_MEETING, GUEST_MEETING_TOKEN));
        await until(() => expect(inPage(shell, '.room-name')?.textContent).toBe('Daily standup'));
        await typeName(shell, 'Kati');
        expect(localStorage.getItem(GUEST_NAME_KEY)).toBeNull();
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
        await until(() => expect(guest(store).phase).toBe('in'));
        expect(localStorage.getItem(GUEST_NAME_KEY)).toBe('Kati');
        // The name for every join from now on (account set -nick), and the JID the server assigned.
        expect(sent.find((f) => f[0] === 'account' && f[1] === 'set')?.[2]).toEqual({ acc: 'another.im', nick: 'Kati' });
        expect(guest(store).jid).toBe('guest-7f3a2c@another.im/web');
        expect(asked.find((f) => f[0] === 'muc2' && f[1] === 'join')?.[2]).toEqual({ acc: 'another.im', room: GUEST_MEETING, token: GUEST_MEETING_TOKEN, nick: 'Kati' });
        await until(() => expect(asked.some((f) => f[0] === 'groupcall' && f[1] === 'join' && f[2].jid === 'standup.meeting@muc2.another.im')).toBe(true));
        await until(() => expect(groupCallGrid(store).call(gridKey('another.im', 'standup.meeting@muc2.another.im'))).not.toBeNull());
        await pageOf(shell)!.updateComplete;
        // The guest shell: the room, our name with the guest mark, no end-to-end encryption, Leave; the call and the channel.
        expect(inPage(shell, '[data-testid="guest-room"]')?.textContent).toBe('Daily standup');
        expect(inPage(shell, '.me')?.textContent).toContain('Kati');
        expect(inPage(shell, '.guest-mark')?.textContent).toBe('Guest');
        expect(inPage(shell, '.e2ee')?.textContent).toContain('Not end-to-end encrypted');
        await until(() => expect(inPage(shell, 'aim-group-call-view')).not.toBeNull());
        expect(store.state.openChat).toContain(GUEST_MEETING);
        await until(() => expect(inPage(shell, 'aim-chat-view')).not.toBeNull());
        // No chat list, no welcome, no settings.
        expect(shell.shadowRoot!.querySelector('aim-chat-list')).toBeNull();
        expect(shell.shadowRoot!.querySelector('aim-welcome')).toBeNull();
        expect(adds(sent)).toHaveLength(1);
        await backend.stop();
    });

    it('Leave ends the call and the session; the page offers to join again', async () => {
        const { backend, shell, sent, store } = await boot(link(GUEST_MEETING, GUEST_MEETING_TOKEN));
        await until(() => expect(inPage(shell, '.room-name')?.textContent).toBe('Daily standup'));
        await typeName(shell, 'Kati');
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
        await until(() => expect(groupCallGrid(store).call(gridKey('another.im', 'standup.meeting@muc2.another.im'))).not.toBeNull());
        await pageOf(shell)!.updateComplete;
        (inPage(shell, '.leave') as HTMLButtonElement).click();
        await until(() => expect(guest(store).phase).toBe('left'));
        await until(() => expect(removes(sent).map((f) => f[2])).toEqual([{ acc: 'another.im' }]));
        expect(sent.some((f) => f[0] === 'groupcall' && f[1] === 'leave') || groupCallGrid(store).call(gridKey('another.im', 'standup.meeting@muc2.another.im')) === null).toBe(true);
        expect(localStorage.getItem(GUEST_ACCOUNT_KEY)).toBeNull();
        await pageOf(shell)!.updateComplete;
        expect(inPage(shell, '.left')?.textContent).toBe('You left the meeting.');
        expect(inPage(shell, '.join-guest')?.textContent?.trim()).toBe('Join again');
        // Joining again is a new anonymous session.
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
        await until(() => expect(guest(store).phase).toBe('in'));
        expect(adds(sent)).toHaveLength(2);
        await backend.stop();
    });

    it('hanging up in the call ends the session too', async () => {
        const { backend, shell, sent, store } = await boot(link(GUEST_MEETING, GUEST_MEETING_TOKEN));
        await until(() => expect(inPage(shell, '.room-name')?.textContent).toBe('Daily standup'));
        await typeName(shell, 'Kati');
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
        const key = gridKey('another.im', 'standup.meeting@muc2.another.im');
        await until(() => expect(groupCallGrid(store).call(key)).not.toBeNull());
        await groupCallGrid(store).leave(key);
        await until(() => expect(guest(store).phase).toBe('left'));
        await until(() => expect(removes(sent)).toHaveLength(1));
        await backend.stop();
    });

    it('says a room closed to guests in one line', async () => {
        const { backend, shell, store } = await boot(link(GUEST_CLOSED, GUEST_CLOSED_TOKEN));
        await until(() => expect(inPage(shell, '.room-name')?.textContent).toBe('Board meeting'));
        await typeName(shell, 'Kati');
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
        await until(() => expect(inPage(shell, '.problem')?.textContent?.trim()).toBe('This room does not admit guests'));
        expect(guest(store).phase).toBe('page');
        await backend.stop();
    });

    it('says a full room in one line', async () => {
        const { backend, shell } = await boot(link(GUEST_FULL, GUEST_FULL_TOKEN));
        await until(() => expect(inPage(shell, '.room-name')?.textContent).toBe('All hands'));
        await typeName(shell, 'Kati');
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
        await until(() => expect(inPage(shell, '.problem')?.textContent?.trim()).toBe('The room is full'));
        await backend.stop();
    });

    it('says a bad token in one line, and offers no join', async () => {
        const { backend, shell } = await boot(link(GUEST_MEETING, 'nope'));
        await until(() => expect(inPage(shell, '.problem')?.textContent?.trim()).toBe('This link has expired or is not valid'));
        await typeName(shell, 'Kati');
        expect((inPage(shell, '.join-guest') as HTMLButtonElement).disabled).toBe(true);
        await backend.stop();
    });

    it('on a server without SASL ANONYMOUS: one line, the other two ways in, no retry', async () => {
        const { backend, shell, sent, store } = await boot(link(GUEST_NOANON, GUEST_NOANON_TOKEN));
        await until(() => expect(inPage(shell, '.problem')?.textContent?.trim()).toBe('Guest joining is not available on this server'));
        expect(guest(store).problem).toBe('no-anonymous');
        // No session, so no card: the room's address alone.
        expect(guest(store).preview).toBeNull();
        expect(inPage(shell, '.room-name')?.textContent).toBe('town');
        // No name field and no Join as guest; Sign in (now the first, in the accent) and Create an account.
        expect(inPage(shell, '#guest-name')).toBeNull();
        expect(inPage(shell, '.join-guest')).toBeNull();
        const ways = [...pageOf(shell)!.shadowRoot!.querySelectorAll('.ways .btn')].map((b) => b.className.trim());
        expect(ways).toEqual(['btn  sign-in', 'btn second create']);
        // The refused account is forgotten, and nothing is tried again.
        await until(() => expect(removes(sent).map((f) => f[2])).toEqual([{ acc: 'noanon.example' }]));
        await new Promise((r) => setTimeout(r, 300));
        expect(adds(sent)).toHaveLength(1);
        expect(await guest(store).join()).toBe(false);
        expect(adds(sent)).toHaveLength(1);
        await backend.stop();
    });
});

describe("the guest's proof of work", () => {
    it('says "Checking your browser\u2026" while it runs, Join as guest held, and goes once the session is up', async () => {
        const { backend, shell, store } = await boot(link(GUEST_MEETING, GUEST_MEETING_TOKEN));
        await until(() => expect(inPage(shell, '.checking')?.textContent?.trim()).toBe('Checking your browser\u2026'));
        await typeName(shell, 'Kati');
        expect((inPage(shell, '.join-guest') as HTMLButtonElement).disabled).toBe(true);
        await until(() => expect(guest(store).checkProgress).toBeGreaterThan(0));
        await until(() => expect(guest(store).connected).toBe(true));
        await pageOf(shell)!.updateComplete;
        expect(inPage(shell, '.checking')).toBeNull();
        expect((inPage(shell, '.join-guest') as HTMLButtonElement).disabled).toBe(false);
        await backend.stop();
    });

    it('keeps the button held while the solve goes on', async () => {
        const { backend, shell, store } = await boot(link(GUEST_SLOWPOW, GUEST_SLOWPOW_TOKEN));
        await typeName(shell, 'Kati');
        await until(() => expect(guest(store).checkProgress).toBe(0.7));
        await pageOf(shell)!.updateComplete;
        expect(inPage(shell, '.checking')).not.toBeNull();
        expect((inPage(shell, '.join-guest') as HTMLButtonElement).disabled).toBe(true);
        expect(guest(store).problem).toBe('');
        await backend.stop();
    });

    it('refused: one line, the button back, and trying again signs in anew', async () => {
        const { backend, shell, sent, store } = await boot(link(GUEST_POWFAIL, GUEST_POWFAIL_TOKEN));
        await until(() => expect(inPage(shell, '.problem')?.textContent?.trim()).toBe('Could not verify your browser, try again'));
        expect(inPage(shell, '.checking')).toBeNull();
        await typeName(shell, 'Kati');
        expect((inPage(shell, '.join-guest') as HTMLButtonElement).disabled).toBe(false);
        await until(() => expect(removes(sent)).toHaveLength(1));
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
        await until(() => expect(adds(sent)).toHaveLength(2));
        await until(() => expect(guest(store).problem).toBe('pow'));
        await backend.stop();
    });
});

describe('the other two ways in', () => {
    it('Sign in drops the session and shows the sign-in with the link kept for the account', async () => {
        const { backend, shell, sent, store } = await boot(link(GUEST_MEETING, GUEST_MEETING_TOKEN));
        await until(() => expect(inPage(shell, '.room-name')?.textContent).toBe('Daily standup'));
        (inPage(shell, '.sign-in') as HTMLButtonElement).click();
        await until(() => expect(pageOf(shell)).toBeNull());
        expect(removes(sent).map((f) => f[2])).toEqual([{ acc: 'another.im' }]);
        await until(() => expect(shell.shadowRoot!.querySelector<AimWelcome>('aim-welcome')?.shadowRoot?.querySelector('aim-signin-card')).not.toBeNull());
        const card = shell.shadowRoot!.querySelector<AimWelcome>('aim-welcome')!.shadowRoot!.querySelector('aim-signin-card')!;
        expect((card as unknown as { stage: string }).stage).toBe('menu');
        // An account signs in: the room's card opens on it, not asked again.
        store.signIn('me@another.im', 'pw');
        await until(() => expect(store.ui.state.sheets.some((s) => s.kind === 'muc2-join')).toBe(true));
        const sheet = store.ui.state.sheets.find((s) => s.kind === 'muc2-join')!;
        expect(sheet.props).toMatchObject({ acc: 'me@another.im', link: guestUri({ room: GUEST_MEETING, token: GUEST_MEETING_TOKEN }) });
        expect(store.ui.state.dialog).toBeNull();
        await backend.stop();
    });

    it("Create an account opens the sign-up on the room's server", async () => {
        const { backend, shell } = await boot(link(GUEST_MEETING, GUEST_MEETING_TOKEN));
        await until(() => expect(inPage(shell, '.room-name')?.textContent).toBe('Daily standup'));
        (inPage(shell, '.create') as HTMLButtonElement).click();
        const cardOf = () => shell.shadowRoot!.querySelector<AimWelcome>('aim-welcome')?.shadowRoot?.querySelector('aim-signin-card') as unknown as { stage: string; presetServer: string } | null;
        await until(() => expect(cardOf()).toMatchObject({ stage: 'register', presetServer: 'another.im' }));
        await backend.stop();
    });
});

describe('around it', () => {
    it('with an account, the link is the room card as before: no guest page', async () => {
        const { backend, shell, store } = await boot(link('pond@muc2.another.im', MUC2_TOKEN), {});
        await until(() => expect(store.state.connState[ACCOUNT]).toBe('connected'));
        await new Promise((r) => setTimeout(r, 100));
        expect(pageOf(shell)).toBeNull();
        expect(guest(store).active).toBe(false);
        await backend.stop();
    });

    it('a guest account a closed tab left behind is removed at the next start, the welcome shown meanwhile', async () => {
        localStorage.setItem(GUEST_ACCOUNT_KEY, 'another.im');
        const { backend, shell, sent } = await boot('', { accounts: ['another.im'] });
        await until(() => expect(removes(sent).map((f) => f[2])).toEqual([{ acc: 'another.im' }]));
        await until(() => expect(shell.shadowRoot!.querySelector('aim-welcome')).not.toBeNull());
        expect(localStorage.getItem(GUEST_ACCOUNT_KEY)).toBeNull();
        await backend.stop();
    });
});
