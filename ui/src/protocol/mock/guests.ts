import { mockHandler } from './handlers.js';

/*
 * Guests (mux docs/guests.md): the mock's anonymous accounts, by key, with
 * the nick each was added with -- `account add -acc <server> -anonymous 1
 * -nick N` as libtacky takes it. mock-transport.ts records them and signs
 * them in (a server whose domain starts `noanon.` refuses ANONYMOUS);
 * mock/mux.ts treats their joins as a guest's and has the rooms a guest
 * link opens:
 *
 *     #xmpp:standup@mux.another.im?join;password=Mt7pQ2xV9kL4wR8nB3cHfA   (a meeting: text + voice)
 *     #xmpp:crew@mux.another.im?join;password=Cr3wN0tesAb0veL0bby0Ab     (an OMEMO channel above the lobby)
 *     #xmpp:backstage@mux.another.im?join;password=B4ckst4geN0L0bbyF0rGu  (the lobby hidden from guests)
 *     #xmpp:quiet@mux.another.im?join;password=Qz1cLosed0Guests0nly0A    (closed to guests)
 *     #xmpp:packed@mux.another.im?join;password=Fu11R0om0Max0ccupants0A  (full)
 *     #xmpp:town@muc.noanon.example?join;password=N0An0nHere0Tok3nAbCdEf  (a server without ANONYMOUS)
 *     #xmpp:lab@muc.slowpow.example?join;password=S1owP0wT0kenAbCdEfGhIj  (the proof of work still solving)
 *     #xmpp:den@muc.powfail.example?join;password=P0wFa1lT0kenAbCdEfGhIj  (the proof of work refused)
 *     #xmpp:hall@muc.nostore.example?join;password=N0St0reT0kenAbCdEfGhIj (the guest's client cannot start)
 *     #xmpp:meetup@mux.example.org?join;password=R3m0teM33tupT0kenAbCdE   (a meeting on another server)
 *
 * The page signs in on its own server (guest-link.ts guestServer: the
 * mock's `another.im`) and takes links for its rooms alone (meetup's is
 * another server's web app's); `?guestserver=noanon.example` (or
 * `slowpow.example`, `powfail.example`, `example.org`) makes it that
 * server's for a screen.
 *
 * Every anonymous sign-in reports its proof of work (`conn <PowProgress>`)
 * before the session comes up.
 */
export function mockAnonymous(state: Map<string, unknown>): Map<string, string> {
    let m = state.get('anonymous') as Map<string, string> | undefined;
    if (!m) state.set('anonymous', (m = new Map()));
    return m;
}

/** The nick a guest joined with, for its own row in a call; '' for the mock's own account. */
export function mockGuestNick(state: Map<string, unknown>, acc: string): string {
    return (state.get(`guest-nick:${acc}`) as string | undefined) ?? '';
}

export const GUEST_MEETING = 'standup@mux.another.im';
export const GUEST_MEETING_TOKEN = 'Mt7pQ2xV9kL4wR8nB3cHfA';
/** A room whose OMEMO channel `notes` (no category) comes before the lobby in its order: a guest still opens the lobby. */
export const GUEST_NOTES = 'crew@mux.another.im';
export const GUEST_NOTES_TOKEN = 'Cr3wN0tesAb0veL0bby0Ab';
/** A room whose lobby guests may not see: no text channel a guest can write in, the voice channel alone. */
export const GUEST_NOLOBBY = 'backstage@mux.another.im';
export const GUEST_NOLOBBY_TOKEN = 'B4ckst4geN0L0bbyF0rGu';
export const GUEST_CLOSED = 'quiet@mux.another.im';
export const GUEST_CLOSED_TOKEN = 'Qz1cLosed0Guests0nly0A';
export const GUEST_FULL = 'packed@mux.another.im';
export const GUEST_FULL_TOKEN = 'Fu11R0om0Max0ccupants0A';
export const GUEST_NOANON = 'town@muc.noanon.example';
export const GUEST_NOANON_TOKEN = 'N0An0nHere0Tok3nAbCdEf';
export const GUEST_SLOWPOW = 'lab@muc.slowpow.example';
export const GUEST_SLOWPOW_TOKEN = 'S1owP0wT0kenAbCdEfGhIj';
export const GUEST_POWFAIL = 'den@muc.powfail.example';
export const GUEST_POWFAIL_TOKEN = 'P0wFa1lT0kenAbCdEfGhIj';
export const GUEST_NOSTORE = 'hall@muc.nostore.example';
export const GUEST_NOSTORE_TOKEN = 'N0St0reT0kenAbCdEfGhIj';
/** A meeting on another server's MUX service (example.org, which names its web app): a guest link for it is that web app's. */
export const GUEST_REMOTE = 'meetup@mux.example.org';
export const GUEST_REMOTE_TOKEN = 'R3m0teM33tupT0kenAbCdE';
/** A room of another server's MUX service that takes guests, open to anyone: its browser guest link is that server's web app's. */
export const MUX_REMOTE_ROOM = 'lounge@mux.example.org';

/**
 * A guest's session drops and comes back (libtacky resumes it), or, with
 * `end`, ends for good: `anotherim.backend.notify('mock', 'guestDrop', { acc: 'another.im' })`.
 */
mockHandler('mock.guestDrop', (args, ctx) => {
    const acc = String(args.acc ?? '');
    ctx.emit('conn', 'State', { acc, state: 'waiting' });
    if (args.end) {
        ctx.later(() => ctx.emit('conn', 'Disconnected', { acc, message: 'the session ended' }), 20);
        return;
    }
    ctx.later(() => ctx.emit('conn', 'State', { acc, state: 'connected' }), 200);
});
