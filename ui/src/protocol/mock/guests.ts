/*
 * Guests (muc2 docs/guests.md): the mock's anonymous accounts, by key, with
 * the nick each was added with -- `account add -acc <server> -anonymous 1
 * -nick N` as libtacky takes it. mock-transport.ts records them and signs
 * them in (a server whose domain starts `noanon.` refuses ANONYMOUS);
 * mock/muc2.ts treats their joins as a guest's and has the rooms a guest
 * link opens:
 *
 *     #xmpp:standup@muc2.another.im?join;password=Mt7pQ2xV9kL4wR8nB3cHfA   (a meeting: text + voice)
 *     #xmpp:quiet@muc2.another.im?join;password=Qz1cLosed0Guests0nly0A    (closed to guests)
 *     #xmpp:packed@muc2.another.im?join;password=Fu11R0om0Max0ccupants0A  (full)
 *     #xmpp:town@muc.noanon.example?join;password=N0An0nHere0Tok3nAbCdEf  (a server without ANONYMOUS)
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

export const GUEST_MEETING = 'standup@muc2.another.im';
export const GUEST_MEETING_TOKEN = 'Mt7pQ2xV9kL4wR8nB3cHfA';
export const GUEST_CLOSED = 'quiet@muc2.another.im';
export const GUEST_CLOSED_TOKEN = 'Qz1cLosed0Guests0nly0A';
export const GUEST_FULL = 'packed@muc2.another.im';
export const GUEST_FULL_TOKEN = 'Fu11R0om0Max0ccupants0A';
export const GUEST_NOANON = 'town@muc.noanon.example';
export const GUEST_NOANON_TOKEN = 'N0An0nHere0Tok3nAbCdEf';
