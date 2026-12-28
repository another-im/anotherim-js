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
    GUEST_NOLOBBY,
    GUEST_NOLOBBY_TOKEN,
    GUEST_NOTES,
    GUEST_NOTES_TOKEN,
    GUEST_NOSTORE,
    GUEST_NOSTORE_TOKEN,
    GUEST_POWFAIL,
    GUEST_POWFAIL_TOKEN,
    GUEST_REMOTE,
    GUEST_REMOTE_TOKEN,
    GUEST_SLOWPOW,
    GUEST_SLOWPOW_TOKEN,
} from '../src/protocol/mock/guests.js';
import { MUX_TOKEN } from '../src/protocol/mock/mux.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { GUEST_CONNECT_MS, guest, guestChannelEntry } from '../src/state/guest.js';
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
    guestServer,
    overrideGuestServer,
    roomServer,
} from '../src/state/guest-link.js';
import { classify, takeDeepLink, uriFromPath } from '../src/state/deep-link.js';
import { gridKey, groupCallGrid } from '../src/state/group-call-grid.js';
import { AimAppShell } from '../src/views/app-shell.js';
import type { AimGuest } from '../src/views/guest.js';
import type { AimWelcome } from '../src/views/welcome.js';
import { WAIT } from './timing.js';
import { CACHE, noteCached } from '../src/state/attachments.js';
import { GUEST_CACHED_KEY } from '../src/state/guest-link.js';
import { FRONT_KEY } from '../src/state/local-keys.js';

/*
 * The guest's way into a conference from a link (state/guest.ts,
 * views/guest.ts, mux docs/guests.md G5) on the mock: the route, the join
 * page and its card, Join as guest into the voice channel with the text
 * channel beside it, Leave ending the session, the one-line problems, and
 * the two other ways in handing the link back.
 */

const until = (check: () => void) => vi.waitFor(check, WAIT);
const link = (room: string, token: string) => `#xmpp:${room}?join;password=${token}`;

async function boot(hash: string, options: { accounts?: string[] } = { accounts: [] }, server = '', timeoutMs = 2000) {
    location.hash = hash;
    // The server the page signs guests in on: the web app's own (another.im here), else the one named.
    overrideGuestServer(server);
    const backend = new Backend(new MockTransport({ autoScript: false, ...options }), { timeoutMs });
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
    overrideGuestServer('');
    vi.unstubAllEnvs();
});

describe('the link', () => {
    it('reads the short form /m/ROOM/TOKEN under any prefix, and nothing else', () => {
        expect(guestLinkOfPath('/m/Standup@mux.another.im/Mt7p')).toEqual({ room: 'standup@mux.another.im', token: 'Mt7p' });
        expect(guestLinkOfPath('/app/m/standup%40mux.another.im/a%2Bb/')).toEqual({ room: 'standup@mux.another.im', token: 'a+b' });
        expect(guestLinkOfPath('/m/Mt7p')).toBeNull();
        expect(guestLinkOfPath('/m/no-room/Mt7p')).toBeNull();
        expect(guestLinkOfPath('/app/')).toBeNull();
        expect(pathWithoutGuestLink('/app/m/a@b.c/t')).toBe('/app/');
        expect(pathWithoutGuestLink('/m/a@b.c/t/')).toBe('/');
    });

    it('turns the short form into the join link the app already understands', () => {
        const uri = uriFromPath('/m/standup@mux.another.im/a+b')!;
        expect(uri).toBe(guestUri({ room: 'standup@mux.another.im', token: 'a+b' }));
        expect(classify(uri)).toEqual({ kind: 'join', uri, jid: 'standup@mux.another.im', password: 'a+b' });
    });

    it('takes the short form off the location as it takes the fragment', () => {
        const replaced: string[] = [];
        const loc = { hash: '', pathname: '/app/m/standup@mux.another.im/Mt7p', search: '?x' } as Location;
        const hist = { replaceState: (_s: unknown, _t: string, url: string) => replaced.push(url) } as unknown as History;
        expect(takeDeepLink(loc, hist)).toMatchObject({ kind: 'join', jid: 'standup@mux.another.im', password: 'Mt7p' });
        expect(replaced).toEqual(['/app/?x']);
    });

    it("is this web app's own server, never the link's (lane GLX)", () => {
        const at = (origin: string) => ({ location: { origin } });
        expect(guestServer(at('https://web.another.im'))).toBe('another.im');
        expect(guestServer(at('http://localhost:5173'))).toBe('another.im');
        expect(guestServer({})).toBe('another.im');
        vi.stubEnv('VITE_GUEST_SERVER', 'Example.org');
        expect(guestServer(at('https://web.another.im'))).toBe('example.org');
        vi.unstubAllEnvs();
        overrideGuestServer('noanon.example');
        expect(guestServer(at('https://web.another.im'))).toBe('noanon.example');
        overrideGuestServer('');
        expect(guestServer(at('https://web.another.im'))).toBe('another.im');
    });

    it("names a service's server: its domain without its first label", () => {
        expect(roomServer('standup@mux.another.im')).toBe('another.im');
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

describe('a link with no room', () => {
    it('/m/TOKEN, sent as #m/TOKEN, says it has no room and opens nothing', async () => {
        const { backend, shell, store, sent } = await boot('#m/Mt7pQ2xV9kL4wR8nB3cHfA');
        await until(() => expect(store.ui.state.toast).toBe('This link has no room in it. Ask for the whole link.'));
        expect(location.hash).toBe('');
        expect(pageOf(shell)).toBeNull();
        expect(adds(sent)).toEqual([]);
        await backend.stop();
    });
});

describe('the join page', () => {
    it('opens for a join link with no account, signs in anonymously on the room’s server and shows the card', async () => {
        const { backend, shell, sent, store } = await boot(link(GUEST_MEETING, GUEST_MEETING_TOKEN));
        await until(() => expect(pageOf(shell)).not.toBeNull());
        expect(shell.shadowRoot!.querySelector('aim-welcome')).toBeNull();
        // What the link says, and nothing asked of its server before a click.
        expect(inPage(shell, '.room-name')?.textContent).toBe('standup');
        expect(inPage(shell, '.sub')?.textContent).toBe(GUEST_MEETING);
        await new Promise((r) => setTimeout(r, 300));
        expect(adds(sent)).toEqual([]);
        // The three ways in, in that order.
        const ways = [...pageOf(shell)!.shadowRoot!.querySelectorAll('.ways .btn')].map((b) => b.className.split(' ').at(-1));
        expect(ways).toEqual(['join-guest', 'sign-in', 'create']);
        // No name, no join.
        expect((inPage(shell, '.join-guest') as HTMLButtonElement).disabled).toBe(true);
        expect(guest(store).active).toBe(true);
        // Join as guest signs in on the room's server, under the name.
        await typeName(shell, 'Kati');
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
        await until(() => expect(adds(sent).map((f) => f[2])).toEqual([{ acc: 'another.im', anonymous: 1, nick: 'Kati' }]));
        expect(isGuestAccount('another.im')).toBe(true);
        expect(localStorage.getItem(GUEST_ACCOUNT_KEY)).toBe('another.im');
        await backend.stop();
    });

    it('joins as a guest: the token with the name, the text channel, the voice channel beside it on Join voice (anotherim-js#202)', async () => {
        const { backend, shell, sent, asked, store } = await boot(link(GUEST_MEETING, GUEST_MEETING_TOKEN));
        await until(() => expect(pageOf(shell)).not.toBeNull());
        await typeName(shell, 'Kati');
        expect(localStorage.getItem(GUEST_NAME_KEY)).toBeNull();
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
        await until(() => expect(guest(store).phase).toBe('in'));
        expect(localStorage.getItem(GUEST_NAME_KEY)).toBe('Kati');
        // The name for every join from now on (account set -nick), and the JID the server assigned.
        expect(sent.find((f) => f[0] === 'account' && f[1] === 'set')?.[2]).toEqual({ acc: 'another.im', nick: 'Kati' });
        expect(guest(store).jid).toBe('guest-7f3a2c@another.im/web');
        expect(asked.find((f) => f[0] === 'mux' && f[1] === 'join')?.[2]).toEqual({ acc: 'another.im', room: GUEST_MEETING, token: GUEST_MEETING_TOKEN, nick: 'Kati' });
        // The text channel at once, with its field: libtacky lists no row for a guest's lobby (no
        // bookmarks, no subscription, the archive refused), and the shell draws it all the same.
        await until(() => expect(inPage(shell, 'aim-chat-view')).not.toBeNull());
        expect(store.state.chats.some((c) => c.jid === `${GUEST_MEETING}?join`)).toBe(false);
        expect(inPage(shell, '.channel .waiting')).toBeNull();
        const view = inPage(shell, 'aim-chat-view') as HTMLElement & { updateComplete: Promise<unknown> };
        await until(() => expect(view.shadowRoot?.querySelector('aim-composer')).not.toBeNull());
        expect(view.shadowRoot?.querySelector('aim-room-gate')).toBeNull();
        // The refused archive is an empty window, not an error and not a load that never ends.
        await until(() => expect(store.history.inflight('init')).toBe(false));
        expect(store.history.state.loadError).toBe('');
        expect(store.history.state.atTail).toBe(true);
        // No call by itself: Join voice beside the channel.
        await new Promise((r) => setTimeout(r, 300));
        expect(asked.some((f) => f[0] === 'groupcall' && f[1] === 'join')).toBe(false);
        expect(guest(store).voice).toBe('standup.meeting@mux.another.im');
        expect(inPage(shell, '.body')?.dataset.pane).toBe('chat');
        expect(inPage(shell, '.join-voice')?.textContent?.trim()).toBe('Join voice');
        (inPage(shell, '.join-voice') as HTMLButtonElement).click();
        await until(() => expect(asked.some((f) => f[0] === 'groupcall' && f[1] === 'join' && f[2].jid === 'standup.meeting@mux.another.im')).toBe(true));
        await until(() => expect(groupCallGrid(store).call(gridKey('another.im', 'standup.meeting@mux.another.im'))).not.toBeNull());
        await pageOf(shell)!.updateComplete;
        expect(inPage(shell, '.body')?.dataset.pane).toBe('call');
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

    it('takes a link into a voice channel ("Invite to voice") into that channel, and keeps it in the link it hands back', async () => {
        const voice = 'standup.meeting@mux.another.im';
        const { backend, shell, asked, store } = await boot(`${link(GUEST_MEETING, GUEST_MEETING_TOKEN)};voice=${encodeURIComponent(voice)}`);
        await until(() => expect(pageOf(shell)).not.toBeNull());
        expect(guest(store).link).toEqual({ room: GUEST_MEETING, token: GUEST_MEETING_TOKEN, voice });
        await typeName(shell, 'Kati');
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
        await until(() => expect(asked.some((f) => f[0] === 'groupcall' && f[1] === 'join' && f[2].jid === voice)).toBe(true));
        expect(guest(store).voice).toBe(voice);
        await backend.stop();
    });

    it("says a link for another server's room is that server's web app's, offers its xmpp: link, signs nothing in (lane GLX)", async () => {
        const { backend, shell, sent, store } = await boot(link(GUEST_REMOTE, GUEST_REMOTE_TOKEN));
        await until(() => expect(pageOf(shell)).not.toBeNull());
        await until(() => expect(inPage(shell, '.problem')?.textContent?.trim()).toBe("This link is for another server's web app"));
        expect(guest(store).problem).toBe('foreign');
        // No name, no Join as guest; the room's xmpp: link (no web app known for example.org), Sign in, Create an account.
        expect(inPage(shell, '#guest-name')).toBeNull();
        expect(inPage(shell, '.join-guest')).toBeNull();
        const a = inPage(shell, 'a.elsewhere') as HTMLAnchorElement;
        expect(a.getAttribute('href')).toBe(guestUri({ room: GUEST_REMOTE, token: GUEST_REMOTE_TOKEN }));
        expect(a.textContent?.trim()).toBe('Open in an XMPP app');
        expect(await guest(store).join()).toBe(false);
        await new Promise((r) => setTimeout(r, 300));
        expect(adds(sent)).toEqual([]);
        await backend.stop();
    });

    it('left while the session still connects: the join is over, not left waiting, and nothing brings it back', async () => {
        const { backend, store, shell } = await boot(link(GUEST_MEETING, GUEST_MEETING_TOKEN));
        await until(() => expect(pageOf(shell)).not.toBeNull());
        await typeName(shell, 'Kati');
        const g = guest(store);
        const joining = g.join();
        expect(g.phase).toBe('joining');
        await g.leave();
        expect(await Promise.race([joining, new Promise((r) => setTimeout(() => r('waiting'), 1000))])).toBe(false);
        expect(g.phase).toBe('left');
        await backend.stop();
    });

    it("sends a link for another server's room to that server's web app where the app knows it", async () => {
        // This page is example.org's; the link is for another.im's room, whose web app the app knows.
        const { backend, shell, sent } = await boot(link(GUEST_MEETING, GUEST_MEETING_TOKEN), { accounts: [] }, 'example.org');
        await until(() => expect(inPage(shell, 'a.elsewhere')).not.toBeNull());
        const a = inPage(shell, 'a.elsewhere') as HTMLAnchorElement;
        expect(a.getAttribute('href')).toBe(`https://web.another.im/m/${GUEST_MEETING}/${GUEST_MEETING_TOKEN}`);
        expect(a.textContent?.trim()).toBe('Open it there');
        expect(adds(sent)).toEqual([]);
        await backend.stop();
    });

    it('Leave ends the call and the session; the page offers to join again', async () => {
        const { backend, shell, sent, store } = await boot(link(GUEST_MEETING, GUEST_MEETING_TOKEN));
        await until(() => expect(pageOf(shell)).not.toBeNull());
        await typeName(shell, 'Kati');
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
        await until(() => expect(guest(store).phase).toBe('in'));
        void guest(store).joinVoice();
        await until(() => expect(groupCallGrid(store).call(gridKey('another.im', 'standup.meeting@mux.another.im'))).not.toBeNull());
        await pageOf(shell)!.updateComplete;
        (inPage(shell, '.leave') as HTMLButtonElement).click();
        await until(() => expect(guest(store).phase).toBe('left'));
        await until(() => expect(removes(sent).map((f) => f[2])).toEqual([{ acc: 'another.im' }]));
        expect(sent.some((f) => f[0] === 'groupcall' && f[1] === 'leave') || groupCallGrid(store).call(gridKey('another.im', 'standup.meeting@mux.another.im')) === null).toBe(true);
        expect(localStorage.getItem(GUEST_ACCOUNT_KEY)).toBeNull();
        await pageOf(shell)!.updateComplete;
        expect(inPage(shell, '.left')?.textContent).toBe('You left the meeting.');
        expect(inPage(shell, '.join-guest')?.textContent?.trim()).toBe('Join again');
        // The name went with the session: asked anew, and joining again is a new anonymous session.
        expect((inPage(shell, '#guest-name') as HTMLInputElement).value).toBe('');
        expect((inPage(shell, '.join-guest') as HTMLButtonElement).disabled).toBe(true);
        await typeName(shell, 'Kati');
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
        await until(() => expect(guest(store).phase).toBe('in'));
        expect(adds(sent)).toHaveLength(2);
        await backend.stop();
    });

    it('a full voice channel: said, Join voice there again, and in once there is room', async () => {
        const { backend, shell, store, asked } = await boot(link(GUEST_MEETING, GUEST_MEETING_TOKEN));
        await until(() => expect(pageOf(shell)).not.toBeNull());
        await typeName(shell, 'Kati');
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
        await until(() => expect(guest(store).phase).toBe('in'));
        const voice = 'standup.meeting@mux.another.im';
        const toast = vi.spyOn(store.ui, 'toast');
        await backend.request('mock', 'voiceFull', { acc: 'another.im', jid: voice, on: 1 });
        await until(() => expect(inPage(shell, '.join-voice')).not.toBeNull());
        (inPage(shell, '.join-voice') as HTMLButtonElement).click();
        await until(() => expect(asked.some((f) => f[0] === 'groupcall' && f[1] === 'join')).toBe(true));
        await until(() => expect(toast.mock.calls.map(([w]) => w)).toContain('The voice channel is full'));
        await until(() => expect(inPage(shell, '.join-voice')?.textContent?.trim()).toBe('Join voice'));
        expect(guest(store).phase).toBe('in');
        await backend.request('mock', 'voiceFull', { acc: 'another.im', jid: voice, on: 0 });
        (inPage(shell, '.join-voice') as HTMLButtonElement).click();
        await until(() => expect(groupCallGrid(store).call(gridKey('another.im', voice))).not.toBeNull());
        await backend.stop();
    });

    it('hanging up in the call goes back to the text channel, Join voice there again; a resume joins no call', async () => {
        const { backend, shell, sent, store, asked } = await boot(link(GUEST_MEETING, GUEST_MEETING_TOKEN));
        await until(() => expect(pageOf(shell)).not.toBeNull());
        await typeName(shell, 'Kati');
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
        await until(() => expect(guest(store).phase).toBe('in'));
        void guest(store).joinVoice();
        const key = gridKey('another.im', 'standup.meeting@mux.another.im');
        await until(() => expect(groupCallGrid(store).call(key)).not.toBeNull());
        await groupCallGrid(store).leave(key);
        await until(() => expect(guest(store).voiceAsked).toBe(false));
        await new Promise((r) => setTimeout(r, 300));
        // Still in, on the channel, the session kept.
        expect(guest(store).phase).toBe('in');
        expect(removes(sent)).toHaveLength(0);
        await pageOf(shell)!.updateComplete;
        expect(inPage(shell, 'aim-chat-view')).not.toBeNull();
        expect(inPage(shell, '.join-voice')?.textContent?.trim()).toBe('Join voice');
        // A drop and resume after the hang-up joins no call again.
        const joins = () => asked.filter((f) => f[0] === 'groupcall' && f[1] === 'join').length;
        const before = joins();
        backend.notify('mock', 'guestDrop', { acc: 'another.im' });
        await until(() => expect(guest(store).reconnecting).toBe(true));
        await until(() => expect(guest(store).reconnecting).toBe(false));
        await new Promise((r) => setTimeout(r, 300));
        expect(joins()).toBe(before);
        expect(groupCallGrid(store).call(key)).toBeNull();
        // Join voice again: back into the call.
        (inPage(shell, '.join-voice') as HTMLButtonElement).click();
        await until(() => expect(groupCallGrid(store).call(key)).not.toBeNull());
        // Only Leave ends the session.
        await pageOf(shell)!.updateComplete;
        (inPage(shell, '.leave') as HTMLButtonElement).click();
        await until(() => expect(guest(store).phase).toBe('left'));
        await until(() => expect(removes(sent)).toHaveLength(1));
        await backend.stop();
    });

    it('says a room closed to guests in one line', async () => {
        const { backend, shell, store } = await boot(link(GUEST_CLOSED, GUEST_CLOSED_TOKEN));
        await until(() => expect(pageOf(shell)).not.toBeNull());
        await typeName(shell, 'Kati');
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
        await until(() => expect(inPage(shell, '.problem')?.textContent?.trim()).toBe('This room does not admit guests'));
        expect(guest(store).phase).toBe('page');
        await backend.stop();
    });

    it('says a full room in one line', async () => {
        const { backend, shell } = await boot(link(GUEST_FULL, GUEST_FULL_TOKEN));
        await until(() => expect(pageOf(shell)).not.toBeNull());
        await typeName(shell, 'Kati');
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
        await until(() => expect(inPage(shell, '.problem')?.textContent?.trim()).toBe('The room is full'));
        await backend.stop();
    });

    it('says a bad token in one line, and offers no join', async () => {
        const { backend, shell, asked } = await boot(link(GUEST_MEETING, 'nope'));
        await until(() => expect(pageOf(shell)).not.toBeNull());
        await typeName(shell, 'Kati');
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
        await until(() => expect(inPage(shell, '.problem')?.textContent?.trim()).toBe('This link has expired or is not valid'));
        expect(asked.some((f) => f[0] === 'mux' && f[1] === 'join')).toBe(false);
        expect((inPage(shell, '.join-guest') as HTMLButtonElement).disabled).toBe(true);
        await backend.stop();
    });

    it('on a server without SASL ANONYMOUS: one line, the other two ways in, no retry', async () => {
        const { backend, shell, sent, store } = await boot(link(GUEST_NOANON, GUEST_NOANON_TOKEN), { accounts: [] }, 'noanon.example');
        await until(() => expect(pageOf(shell)).not.toBeNull());
        await typeName(shell, 'Kati');
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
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

describe('a guest client that cannot start (anotherim-js#172)', () => {
    it('says so at once, not as the server out of reach after the connect timeout', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const { backend, shell, sent, store } = await boot(link(GUEST_NOSTORE, GUEST_NOSTORE_TOKEN), { accounts: [] }, 'nostore.example');
        await until(() => expect(pageOf(shell)).not.toBeNull());
        await typeName(shell, 'Kati');
        const t0 = Date.now();
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
        await until(() => expect(inPage(shell, '.problem')?.textContent?.trim()).toBe('Could not start a guest session'));
        expect(Date.now() - t0).toBeLessThan(2000);
        expect(guest(store).problem).toBe('start');
        expect(guest(store).phase).toBe('page');
        expect(warn.mock.calls.some((c) => String(c[1]).includes('no SQLCipher'))).toBe(true);
        // The account is dropped, and the button is back for another try.
        await until(() => expect(removes(sent).map((f) => f[2])).toEqual([{ acc: 'nostore.example' }]));
        await pageOf(shell)!.updateComplete;
        expect((inPage(shell, '.join-guest') as HTMLButtonElement).disabled).toBe(false);
        warn.mockRestore();
        await backend.stop();
    });
});

describe("the guest's proof of work", () => {
    it('says "Checking your browser\u2026" while it runs, Join as guest held, and goes once the session is up', async () => {
        const { backend, shell, store } = await boot(link(GUEST_MEETING, GUEST_MEETING_TOKEN));
        await until(() => expect(pageOf(shell)).not.toBeNull());
        expect(inPage(shell, '.checking')).toBeNull();
        await typeName(shell, 'Kati');
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
        await until(() => expect(inPage(shell, '.checking')?.textContent?.trim()).toBe('Checking your browser\u2026'));
        expect((inPage(shell, '.join-guest') as HTMLButtonElement).disabled).toBe(true);
        await until(() => expect(guest(store).powTries).toBeGreaterThan(0));
        await until(() => expect(guest(store).connected).toBe(true));
        expect(guest(store).checking).toBe(false);
        await until(() => expect(guest(store).phase).toBe('in'));
        await backend.stop();
    });

    it('keeps the button held while the solve goes on', async () => {
        const { backend, shell, store } = await boot(link(GUEST_SLOWPOW, GUEST_SLOWPOW_TOKEN), { accounts: [] }, 'slowpow.example');
        await until(() => expect(pageOf(shell)).not.toBeNull());
        await typeName(shell, 'Kati');
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
        await until(() => expect(guest(store).powTries).toBe(90000));
        await pageOf(shell)!.updateComplete;
        expect(inPage(shell, '.checking')).not.toBeNull();
        expect((inPage(shell, '.join-guest') as HTMLButtonElement).disabled).toBe(true);
        expect(guest(store).problem).toBe('');
        await backend.stop();
    });

    it('outlasts the enable request\u2019s limit: libtacky answers `account enable` only with a refusal (anotherim-js#203)', async () => {
        // A request limit of 300 ms stands for the page's 30 s: a solve that goes on past it is no client that could not start.
        const { backend, shell, sent, store, asked } = await boot(link(GUEST_SLOWPOW, GUEST_SLOWPOW_TOKEN), { accounts: [] }, 'slowpow.example', 300);
        await until(() => expect(pageOf(shell)).not.toBeNull());
        await typeName(shell, 'Kati');
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
        await until(() => expect(asked.some((f) => f[0] === 'account' && f[1] === 'enable')).toBe(true));
        await until(() => expect(guest(store).powTries).toBe(90000));
        await new Promise((r) => setTimeout(r, 700));
        expect(backend.pendingCount).toBe(0);
        expect(guest(store).problem).toBe('');
        expect(guest(store).checking).toBe(true);
        expect(guest(store).phase).toBe('joining');
        expect(removes(sent)).toHaveLength(0);
        await pageOf(shell)!.updateComplete;
        expect(inPage(shell, '.problem')).toBeNull();
        await backend.stop();
    });

    it('a solve that stops moving is the server out of reach, after the connect watch', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
            const { backend, shell, sent, store } = await boot(link(GUEST_SLOWPOW, GUEST_SLOWPOW_TOKEN), { accounts: [] }, 'slowpow.example', 300);
            await until(() => expect(pageOf(shell)).not.toBeNull());
            await typeName(shell, 'Kati');
            (inPage(shell, '.join-guest') as HTMLButtonElement).click();
            await until(() => expect(guest(store).powTries).toBe(90000));
            // The last progress put the watch back: just short of it, still waiting.
            await vi.advanceTimersByTimeAsync(GUEST_CONNECT_MS - 1000);
            expect(guest(store).problem).toBe('');
            await vi.advanceTimersByTimeAsync(2000);
            expect(guest(store).problem).toBe('unreachable');
            expect(removes(sent)).toHaveLength(1);
            await backend.stop();
        } finally {
            vi.useRealTimers();
        }
    });

    it('refused: one line, the button back, and trying again signs in anew', async () => {
        const { backend, shell, sent, store } = await boot(link(GUEST_POWFAIL, GUEST_POWFAIL_TOKEN), { accounts: [] }, 'powfail.example');
        await until(() => expect(pageOf(shell)).not.toBeNull());
        await typeName(shell, 'Kati');
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
        await until(() => expect(inPage(shell, '.problem')?.textContent?.trim()).toBe('Could not verify your browser, try again'));
        await pageOf(shell)!.updateComplete;
        expect(inPage(shell, '.checking')).toBeNull();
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
        await until(() => expect(pageOf(shell)).not.toBeNull());
        (inPage(shell, '.sign-in') as HTMLButtonElement).click();
        await until(() => expect(pageOf(shell)).toBeNull());
        // No session was made before a click: nothing to remove.
        expect(removes(sent)).toEqual([]);
        await until(() => expect(shell.shadowRoot!.querySelector<AimWelcome>('aim-welcome')?.shadowRoot?.querySelector('aim-signin-card')).not.toBeNull());
        const card = shell.shadowRoot!.querySelector<AimWelcome>('aim-welcome')!.shadowRoot!.querySelector('aim-signin-card')!;
        expect((card as unknown as { stage: string }).stage).toBe('menu');
        // An account signs in: the room's card opens on it, not asked again.
        store.signIn('me@another.im', 'pw');
        await until(() => expect(store.ui.state.sheets.some((s) => s.kind === 'join-room')).toBe(true));
        const sheet = store.ui.state.sheets.find((s) => s.kind === 'join-room')!;
        expect(sheet.props).toMatchObject({ acc: 'me@another.im', link: guestUri({ room: GUEST_MEETING, token: GUEST_MEETING_TOKEN }) });
        expect(store.ui.state.dialog).toBeNull();
        await backend.stop();
    });

    it("Create an account opens the sign-up on the room's server", async () => {
        const { backend, shell } = await boot(link(GUEST_MEETING, GUEST_MEETING_TOKEN));
        await until(() => expect(pageOf(shell)).not.toBeNull());
        (inPage(shell, '.create') as HTMLButtonElement).click();
        const cardOf = () => shell.shadowRoot!.querySelector<AimWelcome>('aim-welcome')?.shadowRoot?.querySelector('aim-signin-card') as unknown as { stage: string; presetServer: string } | null;
        await until(() => expect(cardOf()).toMatchObject({ stage: 'register', presetServer: 'another.im' }));
        await backend.stop();
    });
});

describe('a dropped session', () => {
    it('waits for the session to come back, and ends the guest only when it ends for good', async () => {
        const { backend, shell, store, sent, asked } = await boot(link(GUEST_MEETING, GUEST_MEETING_TOKEN));
        await until(() => expect(pageOf(shell)).not.toBeNull());
        await typeName(shell, 'Kati');
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
        await until(() => expect(guest(store).phase).toBe('in'));
        backend.notify('mock', 'guestDrop', { acc: 'another.im' });
        await until(() => expect(guest(store).reconnecting).toBe(true));
        // Back without a call that was never asked for (anotherim-js#202).
        await until(() => expect(guest(store).reconnecting).toBe(false));
        expect(asked.some((f) => f[0] === 'groupcall' && f[1] === 'join')).toBe(false);
        backend.notify('mock', 'guestDrop', { acc: 'another.im' });
        await until(() => expect(guest(store).reconnecting).toBe(true));
        await pageOf(shell)!.updateComplete;
        expect(inPage(shell, '.reconnecting')?.textContent).toBe('Reconnecting\u2026');
        expect(guest(store).phase).toBe('in');
        await until(() => expect(guest(store).reconnecting).toBe(false));
        expect(removes(sent)).toEqual([]);
        backend.notify('mock', 'guestDrop', { acc: 'another.im', end: true });
        await until(() => expect(guest(store).phase).toBe('left'));
        await backend.stop();
    });
});

describe('what a guest can do', () => {
    it('the channel without Back, details, people, calls or the paperclip, and a member\u2019s profile without actions', async () => {
        const { backend, shell, store } = await boot(link(GUEST_MEETING, GUEST_MEETING_TOKEN));
        await until(() => expect(pageOf(shell)).not.toBeNull());
        await typeName(shell, 'Kati');
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
        await until(() => expect(inPage(shell, 'aim-chat-view')).not.toBeNull());
        const view = inPage(shell, 'aim-chat-view') as HTMLElement & { updateComplete: Promise<unknown> };
        await view.updateComplete;
        const root = view.shadowRoot!;
        await until(() => expect(root.querySelector('.who-button')).not.toBeNull());
        expect(root.querySelector('.tool.back')).toBeNull();
        expect(root.querySelector('.tool.people')).toBeNull();
        expect(root.querySelector('[title="Conversation details"]')).toBeNull();
        expect((root.querySelector('.who-button') as HTMLButtonElement).disabled).toBe(true);
        expect(root.querySelector('.tool.search')).not.toBeNull();
        const composer = root.querySelector('aim-composer');
        await (composer as unknown as { updateComplete: Promise<unknown> })?.updateComplete;
        expect(composer?.shadowRoot?.querySelector('.attach')).toBeNull();
        // A member's profile: the name, nothing to do.
        const { AimContactInfo } = await import('../src/views/contact-info.js');
        const info = new AimContactInfo();
        Object.assign(info, { store, acc: 'another.im', jid: `${GUEST_MEETING}/pavel`, room: GUEST_MEETING, nick: 'pavel' });
        document.body.append(info);
        await info.updateComplete;
        const page = info.shadowRoot!;
        expect(page.querySelector('.name')?.textContent).toContain('pavel');
        expect(page.querySelector('.tiles')).toBeNull();
        expect(page.querySelector('.block-contact, .remove-contact')).toBeNull();
        // Whatever else is opened, the channel comes back.
        void store.openChat(`${GUEST_MEETING}/pavel`, 'another.im');
        await until(() => expect(store.state.openChat.startsWith(GUEST_MEETING) && !store.state.openChat.includes('/')).toBe(true));
        await backend.stop();
    });
});

describe("a guest's text channel (interop 0.9.8 pow/0)", () => {
    it('is the lobby, the plain channel, even with an OMEMO channel before it in the room\u2019s order', async () => {
        const { backend, shell, store } = await boot(link(GUEST_NOTES, GUEST_NOTES_TOKEN));
        await until(() => expect(pageOf(shell)).not.toBeNull());
        await typeName(shell, 'Kati');
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
        await until(() => expect(guest(store).phase).toBe('in'));
        expect(guest(store).text).toBe(GUEST_NOTES);
        await until(() => expect(store.state.openChat).toBe(`${GUEST_NOTES}?join`));
        await until(() => expect(inPage(shell, 'aim-chat-view')).not.toBeNull());
        const view = inPage(shell, 'aim-chat-view') as HTMLElement & { updateComplete: Promise<unknown> };
        await until(() => expect(view.shadowRoot?.querySelector('aim-composer')).not.toBeNull());
        expect(view.shadowRoot?.querySelector('.guest-sealed')).toBeNull();
        await backend.stop();
    });

    it('an OMEMO channel offers a guest no field: one line says why', async () => {
        const { backend, shell, store } = await boot(link(GUEST_NOTES, GUEST_NOTES_TOKEN));
        await until(() => expect(pageOf(shell)).not.toBeNull());
        await typeName(shell, 'Kati');
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
        await until(() => expect(guest(store).phase).toBe('in'));
        const { AimChatView } = await import('../src/views/chat-view.js');
        const view = new AimChatView();
        const notes = GUEST_NOTES.replace('@', '.notes@');
        Object.assign(view, { store, acc: guest(store).acc, chat: guestChannelEntry(guest(store).acc, notes, 'notes', 'Kati'), messages: [] });
        document.body.append(view);
        await view.updateComplete;
        await until(() => expect(view.shadowRoot?.querySelector('.guest-sealed')).not.toBeNull());
        expect(view.shadowRoot?.querySelector('aim-composer')).toBeNull();
        expect(view.shadowRoot?.querySelector('.guest-sealed')?.textContent?.trim()).toBe('Guests cannot write in encrypted channels.');
        // One made without encryption lets a guest write, as the lobby does (mux-0 6.3).
        view.chat = { ...guestChannelEntry(guest(store).acc, notes, 'notes', 'Kati'), mux_room: GUEST_NOTES, mux_encryption: 'none' };
        await view.updateComplete;
        expect(view.shadowRoot?.querySelector('.guest-sealed')).toBeNull();
        expect(view.shadowRoot?.querySelector('aim-composer')).not.toBeNull();
        await backend.stop();
    });

    it('a room whose lobby guests cannot see: the shell says so, no field, the voice channel still there', async () => {
        const { backend, shell, store, sent } = await boot(link(GUEST_NOLOBBY, GUEST_NOLOBBY_TOKEN));
        await until(() => expect(pageOf(shell)).not.toBeNull());
        await typeName(shell, 'Kati');
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
        await until(() => expect(guest(store).phase).toBe('in'));
        expect(guest(store).text).toBe('');
        await until(() => expect(inPage(shell, '.no-channel')).not.toBeNull());
        expect(inPage(shell, '.no-channel')?.textContent?.trim()).toBe('No text channel here is open to guests.');
        expect(inPage(shell, 'aim-chat-view')).toBeNull();
        expect(inPage(shell, '.join-voice')).not.toBeNull();
        expect(sent.some((f) => f[0] === 'muc' && f[1] === 'join' && String(f[2].jid ?? '').includes('.notes@'))).toBe(false);
        await backend.stop();
    });
});

describe('what a guest leaves in the browser', () => {
    /** Cache Storage as the page sees it, in memory (happy-dom has none). */
    function fakeCaches() {
        const all = new Map<string, Map<string, Response>>();
        const open = async (name: string) => {
            if (!all.has(name)) all.set(name, new Map());
            const m = all.get(name)!;
            return {
                put: async (url: string, r: Response) => void m.set(url, r),
                match: async (url: string) => m.get(url),
                delete: async (url: string) => m.delete(url),
            };
        };
        Object.defineProperty(globalThis, 'caches', { value: { open, delete: async (n: string) => all.delete(n) }, configurable: true });
        return all;
    }
    afterEach(() => {
        delete (globalThis as { caches?: unknown }).caches;
    });

    it("the room's files the session kept go at Leave, and the account in front with them", async () => {
        const all = fakeCaches();
        const { backend, shell, store } = await boot(link(GUEST_MEETING, GUEST_MEETING_TOKEN));
        await until(() => expect(pageOf(shell)).not.toBeNull());
        await typeName(shell, 'Kati');
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
        await until(() => expect(guest(store).phase).toBe('in'));
        const url = 'https://upload.another.im/abc/minutes.pdf';
        await (await caches.open(CACHE)).put(url, new Response('x'));
        noteCached(url);
        expect(JSON.parse(localStorage.getItem(GUEST_CACHED_KEY) ?? '[]')).toEqual([url]);
        await guest(store).leave();
        await until(() => expect(all.get(CACHE)?.has(url)).toBe(false));
        expect(localStorage.getItem(GUEST_CACHED_KEY)).toBeNull();
        await until(() => expect(localStorage.getItem(FRONT_KEY)).not.toBe('another.im'));
        // The name went with the session (the user, 2026-11-23): the page asks for it anew.
        expect(localStorage.getItem(GUEST_NAME_KEY)).toBeNull();
        expect(guest(store).name).toBe('');
        await pageOf(shell)!.updateComplete;
        expect((inPage(shell, '#guest-name') as HTMLInputElement).value).toBe('');
        await backend.stop();
    });

    it("a closed tab's name goes at the next start, and the join page never prefills it", async () => {
        localStorage.setItem(GUEST_NAME_KEY, 'Kati');
        const { backend, shell, store } = await boot(link(GUEST_MEETING, GUEST_MEETING_TOKEN));
        await until(() => expect(pageOf(shell)).not.toBeNull());
        expect(localStorage.getItem(GUEST_NAME_KEY)).toBeNull();
        expect(guest(store).name).toBe('');
        expect((inPage(shell, '#guest-name') as HTMLInputElement).value).toBe('');
        await backend.stop();
    });

    it("a closed tab's files go at the next start", async () => {
        const all = fakeCaches();
        const url = 'https://upload.another.im/abc/slides.png';
        await (await caches.open(CACHE)).put(url, new Response('x'));
        localStorage.setItem(GUEST_CACHED_KEY, JSON.stringify([url]));
        const { backend } = await boot('');
        await until(() => expect(all.get(CACHE)?.has(url)).toBe(false));
        expect(localStorage.getItem(GUEST_CACHED_KEY)).toBeNull();
        await backend.stop();
    });

    it('never registers the guest for push', async () => {
        const { backend, shell, asked, store } = await boot(link(GUEST_MEETING, GUEST_MEETING_TOKEN));
        await until(() => expect(pageOf(shell)).not.toBeNull());
        await typeName(shell, 'Kati');
        (inPage(shell, '.join-guest') as HTMLButtonElement).click();
        await until(() => expect(guest(store).phase).toBe('in'));
        const { pushOf } = await import('../src/views/notifications-sheet.js');
        // Turned away at once: no subscription asked of the browser, nothing sent to the server.
        const outcome = await Promise.race([pushOf(store).register('another.im').then(() => 'done'), new Promise((r) => setTimeout(() => r('working'), 200))]);
        expect(outcome).toBe('done');
        expect(asked.some((f) => f[0] === 'push')).toBe(false);
        await backend.stop();
    });
});

describe('around it', () => {
    it('with an account, the link is the room card as before: no guest page', async () => {
        const { backend, shell, store } = await boot(link('pond@mux.another.im', MUX_TOKEN), {});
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
