import { localGet, localJson, localSet, localSetJson } from './local.js';
/**
 * The page's own localStorage entries that name accounts or chats: the account in front at the last start
 * (store.ts), a room's timed notification level waiting for its end
 * and the rooms whose bookmark's pin the chat list has had (room-mirror.ts), the chats whose "not encrypted" card was closed
 * (chat-view.ts) or whose Megolm offer was put away (matrix.ts), the room services of other servers Join room found
 * rooms on (room-discovery.ts), and the XEP-0439 buttons we pressed
 * (quick-responses.ts), and the contacts whose web apps the user let open
 * (webapp-consent.ts), and the rooms the user chose to read as threads or
 * as a timeline (room-threads.ts), and the account's devices on an old version whose line was put away (history-sync.ts). They are kept outside the store because the first is
 * read before the store opens; what is left of them goes with the account
 * removed, and all of them with Start over.
 */
export const FRONT_KEY = 'anotherim.front';
export const ENDS_KEY = 'anotherim.room-level-ends';
export const ROOM_PINS_KEY = 'anotherim.roomPins';
/** The rooms we were in, left here, or closed as another device left them (rooms-in.ts), per account. */
export const ROOMS_IN_KEY = 'anotherim.roomsIn';
export const PLAIN_CLOSED_KEY = 'anotherim.plainNotice.closed';
export const ROOM_SERVICES_KEY = 'anotherim.roomServices';
export const QUICK_PRESSED_KEY = 'anotherim.quickPressed';
export const MEGOLM_OFFER_CLOSED_KEY = 'anotherim.megolmOffer.closed';
export const WEBAPP_CONSENT_KEY = 'anotherim.webappConsent';
/** The apps from chats let open in a browser tab (webxdc-consent.ts): "acc\u001fdigest". */
export const XDC_CONSENT_KEY = 'aim.xdc.allowed';
/** '1' while apps from chats run in this browser tab (webxdc-switch.ts); unset, they do not. */
export const XDC_ON_KEY = 'aim.xdc.on';
export const ROOM_VIEW_KEY = 'anotherim.roomView';
export const OUTDATED_KEY = 'anotherim.outdatedDismissed';
/** Where a MUX room page's folded categories are kept (mux.ts `categoryFolded`), and the spaces unfolded in the list (`unfolded`): keys "acc room". */
export const FOLDS_KEY = 'aim.mux.folds';
export const UNFOLDED_KEY = 'aim.mux.unfolded';
/** The MUX rooms and channels whose changed encryption was told on this device (mux.ts `#modeConflict`): "acc jid" -> what each claimed. */
export const CONFLICTS_KEY = 'aim.mux.conflicts';
/** The channels put away with a gateway's room that was left (mux-named.ts): "acc jid" -> the room, to be back with it. */
export const AWAY_KEY = 'aim.mux.away';
/** The channels joined by themselves that nobody read here yet (mux.ts `begin`): "acc jid" -> the stamp they start read at. */
export const BEGUN_KEY = 'aim.mux.begun';
/** The rows with a change of ours that waits for the connection (own-changes.ts): "acc\njid" -> by row; and the refused edit another window put up. */
export const CHANGES_KEY = 'aim.changes.waiting';
export const CHANGES_TAKEN_KEY = 'aim.changes.taken';
/** The chats the user said to write in unencrypted in a build without OMEMO (build-protocols.ts): "acc\njid". */
export const PLAIN_CHATS_KEY = 'aim.build.plain-chats';
/** Per account: the OpenPGP keys on its own list already shown (openpgp.ts), and its Delta Chat gateways (chatmail.ts). */
export const OWN_KEYS_KEY = 'aim.openpgp.own-keys';
export const MAIL_GATEWAYS_KEY = 'aim.chatmail.gateway';
/** An invitation to make an account until the account is made (account-invite.ts): there is no store to keep it in yet. */
export const ACCOUNT_INVITE_KEY = 'anotherim.accountInvite';

/** Drop what the entries hold of `acc`, or every entry when `acc` is not given. */
export function forgetLocal(acc?: string): void {
    if (acc === undefined) {
        for (const k of [FRONT_KEY, ENDS_KEY, ROOM_PINS_KEY, ROOMS_IN_KEY, PLAIN_CLOSED_KEY, MEGOLM_OFFER_CLOSED_KEY, ROOM_SERVICES_KEY, QUICK_PRESSED_KEY, WEBAPP_CONSENT_KEY, XDC_CONSENT_KEY, XDC_ON_KEY, ROOM_VIEW_KEY, OUTDATED_KEY, FOLDS_KEY, UNFOLDED_KEY, CONFLICTS_KEY, AWAY_KEY, BEGUN_KEY, CHANGES_KEY, CHANGES_TAKEN_KEY, PLAIN_CHATS_KEY, OWN_KEYS_KEY, MAIL_GATEWAYS_KEY, ACCOUNT_INVITE_KEY]) localSet(k, null);
        // The played voice notes' salted marks (voice-playback.ts); their salt goes with the store.
        for (const k of ['anotherim.voicePlayed.2', 'anotherim.voicePlayed']) localSet(k, null);
        return;
    }
    if (localGet(FRONT_KEY) === acc) localSet(FRONT_KEY, null);
    const ends = localJson(ENDS_KEY);
    if (ends && typeof ends === 'object' && !Array.isArray(ends)) {
        localSetJson(ENDS_KEY, Object.fromEntries(Object.entries(ends).filter(([k]) => !k.startsWith(`${acc}\u001f`))));
    }
    for (const k of [ROOM_PINS_KEY, ROOMS_IN_KEY, ROOM_SERVICES_KEY, OUTDATED_KEY, OWN_KEYS_KEY, MAIL_GATEWAYS_KEY]) {
        const byAcc = localJson(k) as Record<string, unknown> | null;
        if (!byAcc || typeof byAcc !== 'object' || Array.isArray(byAcc) || !(acc in byAcc)) continue;
        delete byAcc[acc];
        localSetJson(k, byAcc);
    }
    for (const k of [PLAIN_CLOSED_KEY, MEGOLM_OFFER_CLOSED_KEY]) {
        const closed = localJson(k);
        if (Array.isArray(closed)) localSetJson(k, closed.filter((x) => typeof x === 'string' && !x.startsWith(`${acc} `)));
    }
    const plain = localJson(PLAIN_CHATS_KEY);
    if (Array.isArray(plain)) localSetJson(PLAIN_CHATS_KEY, plain.filter((x) => typeof x === 'string' && !x.startsWith(`${acc}\n`)));
    const changes = localJson(CHANGES_KEY);
    if (changes && typeof changes === 'object' && !Array.isArray(changes)) {
        localSetJson(CHANGES_KEY, Object.fromEntries(Object.entries(changes).filter(([k]) => !k.startsWith(`${acc}\n`))));
    }
    if (String((localJson(CHANGES_TAKEN_KEY) as { row?: unknown } | null)?.row ?? '').startsWith(`${acc}\n`)) localSet(CHANGES_TAKEN_KEY, null);
    const views = localJson(ROOM_VIEW_KEY);
    if (views && typeof views === 'object' && !Array.isArray(views)) {
        localSetJson(ROOM_VIEW_KEY, Object.fromEntries(Object.entries(views).filter(([k]) => !k.startsWith(`${acc}\u001f`))));
    }
    for (const key of [FOLDS_KEY, CONFLICTS_KEY, AWAY_KEY, BEGUN_KEY]) {
        const byRoom = localJson(key);
        if (!byRoom || typeof byRoom !== 'object' || Array.isArray(byRoom)) continue;
        localSetJson(key, Object.fromEntries(Object.entries(byRoom).filter(([k]) => !k.startsWith(`${acc.toLowerCase()} `))));
    }
    const unfolded = localJson(UNFOLDED_KEY);
    if (Array.isArray(unfolded)) localSetJson(UNFOLDED_KEY, unfolded.filter((x) => typeof x === 'string' && !x.startsWith(`${acc.toLowerCase()} `)));
    for (const k of [WEBAPP_CONSENT_KEY, XDC_CONSENT_KEY]) {
        const consent = localJson(k);
        if (Array.isArray(consent)) localSetJson(k, consent.filter((x) => typeof x === 'string' && !x.startsWith(`${acc}\u001f`)));
    }
    const pressed = localJson(QUICK_PRESSED_KEY);
    if (Array.isArray(pressed)) {
        localSetJson(QUICK_PRESSED_KEY, pressed.filter((x) => Array.isArray(x) && typeof x[0] === 'string' && !x[0].startsWith(`${acc}\u001f`)));
    }
}
