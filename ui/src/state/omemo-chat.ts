import type { OmemoMode } from '../protocol/generated/api.js';
import type { Store } from './store.js';
import { roomOf, sameChat, type ChatEntry, type Message } from '../protocol/model.js';
import { isEncryptedChannel } from '../protocol/mux.js';
import { mailChats } from './chatmail.js';
import { gatewayChats } from './gateway-chat.js';
import { openPgp } from './openpgp.js';
import { wireBool } from '../protocol/coerce.js';
import { Observable } from './observable.js';
import { accChatKey, dropAccount, onAccountRemoved } from './per-account.js';
import { buildProtocols } from './build-protocols.js';

/**
 * Whether a 1:1 chat's messages go out encrypted, and why: the Qt client's
 * `OmemoChat`, which the header's padlock, the chat's "not encrypted" line
 * and the Encryption information window draw.
 *
 * Read with `omemo chat_state` (is_enabled with its reason): with no choice
 * of the user's a chat follows the peer, on when it announces an OMEMO
 * device and off when it announces none (a contact without OMEMO, a
 * gateway's transport JID); the user's choice always wins.
 *
 * Nothing is drawn until the state is known: one chat's "off" showing over
 * another's composer would misreport how the next message goes out. A change
 * is applied at once and confirmed by `omemo <ChatState>` (and `<Enabled>`),
 * which also outrank a read still in flight. Once a chat a view looks at is
 * encrypted, or its peer's lists are still to come, its keys are fetched
 * ahead (`prepare_chat`), once per chat per session and not for a gateway's
 * user or a domain no server answers for (`#prepare`) -- a notify, because
 * its reply is two bare words the reply layer cannot take.
 *
 * On by default while nothing is known of the peer is no state to show: a
 * message is parked until the peer's device lists are in, and goes in the
 * clear by itself should they name none (libtacky's DefaultPlaintext). So
 * nothing is claimed of such a chat (`LOOKING`) till the lists have said.
 * Lists that named no device are not kept over a restart, though: a chat
 * whose newest messages went in the clear is drawn so meanwhile (`LAST_CLEAR`).
 *
 * What was known once in this session stays drawn while it is asked for
 * anew (a connect): `#before`.
 *
 * So too for the seconds libtacky (1.5) reads the lists of a contact without
 * OMEMO once more, as the chat's first line is written: he may have signed in
 * for the first time just now. The line waits meanwhile (`again`).
 *
 * Nor is it one to write under before it is known which gateways there are
 * (our server's list, the ones the account is linked to): at a gateway the
 * chat turns out to be off, and what libtacky had parked under OMEMO
 * meanwhile fails. A first line waits for that (`holdFirst`), DECIDE_MS of a
 * connection at the most.
 */
export interface OmemoChatState {
    known: boolean;
    enabled: boolean;
    /** The user switched it; their choice outranks the default. */
    explicit: boolean;
    /** `yes`, `no` (the peer announces no OMEMO device) or `unknown` (its lists are still to come). */
    peerSupports: string;
    /**
     * Why, as libtacky says it: `explicit`, `default`, `off_by_user`,
     * `peer_unsupported`, `room_not_eligible` or `unavailable`; "" until
     * known; the page's own `gateway`, `openpgp`, `chatmail`,
     * `looking` and `last_clear`.
     */
    reason: string;
    /**
     * The OMEMO versions a message would be written in now, best first:
     * `v2`, `legacy`, both (a chat whose devices are mixed), or none yet.
     */
    profiles: string[];
    /** Who has a device that speaks OMEMO 0.3 alone, by bare JID. */
    legacyJids: string[];
    /** With `looking`: the lists had named no device and are read once more, before the first line goes. */
    again?: true;
}

const UNKNOWN: OmemoChatState = {
    known: false,
    enabled: false,
    explicit: false,
    peerSupports: 'unknown',
    reason: '',
    profiles: [],
    legacyJids: [],
};

/** On by default alone, the peer's devices still being looked for: `looking`, a reason of the page's. */
const LOOKING: OmemoChatState = { ...UNKNOWN, reason: 'looking' };

/** The same, asked once more of a contact known to have none. */
const LOOKING_AGAIN: OmemoChatState = { ...LOOKING, again: true };

/** The same, but the chat's newest messages went in the clear (`lastClear`): drawn as that, which promises nothing the answer could take back. */
const LAST_CLEAR: OmemoChatState = { ...UNKNOWN, known: true, reason: 'last_clear' };

/** A build without OMEMO: no chat has it. */
const NOT_BUILT: OmemoChatState = { ...UNKNOWN, known: true, peerSupports: 'no', reason: 'peer_unsupported' };

/** How many of an open chat's newest messages tell how it goes. */
const TELLING = 20;

/**
 * Whether what was last written in the chat went in the clear: the newest
 * messages the page holds (an open chat's), else the chat list's newest one.
 * One under any encryption among them, or none that tells, and it is not
 * known. No message of ours that has not gone tells (it is stamped by the
 * default, not by what the contact has), nor a notice or a call.
 */
function lastClear(store: Store, acc: string, jid: string): boolean {
    const { activeAccount, openChat, messages, chats } = store.state;
    const here = acc === activeAccount && jid === openChat ? messages.filter(tells) : [];
    const last = chats.find((c) => sameChat(c, acc, jid))?.last_message;
    const rows = here.length ? here.slice(-TELLING) : last && tells(last) ? [last] : [];
    return rows.length > 0 && rows.every((m) => m.encryption === '');
}

function tells(m: Message): boolean {
    if (typeof m.encryption !== 'string' || m.unreadable || !['text', 'media'].includes(m.content?.type ?? '')) return false;
    return !m.is_outgoing || !m.server_status || m.server_status === 'sent';
}

/** Whether libtacky's state says so: neither the person's choice nor the peer's devices, seen now or before, stand behind it. */
function unproven(s: OmemoChatState): boolean {
    return s.known && s.enabled && !s.explicit && s.peerSupports === 'unknown';
}

/**
 * A chat through a gateway, or with the gateway itself (state/gateway-chat.ts
 * `encryptionGateway`), as every view reads it:
 * not encrypted, and nothing to switch on -- the gateway is the far end,
 * and it reads what it passes on. `gateway` is its reason.
 */
const THROUGH_GATEWAY: OmemoChatState = {
    known: true,
    enabled: false,
    explicit: false,
    peerSupports: 'no',
    reason: 'gateway',
    profiles: [],
    legacyJids: [],
};

/**
 * A chat another encryption seals, as the views that only ask "is it
 * encrypted" read it: OpenPGP the user chose (state/openpgp.ts), or Delta
 * Chat's (state/chatmail.ts). `reason` says which; OMEMO's own switch, keys
 * and versions have no word in it.
 */
function sealedOtherwise(reason: 'openpgp' | 'chatmail'): OmemoChatState {
    return { known: true, enabled: true, explicit: true, peerSupports: 'unknown', reason, profiles: ['openpgp'], legacyJids: [] };
}
const BY_OPENPGP = sealedOtherwise('openpgp');
const BY_CHATMAIL = sealedOtherwise('chatmail');

/** Whether the state is another encryption's (`sealedOtherwise`). */
export function notOmemo(s: Pick<OmemoChatState, 'reason'>): boolean {
    return s.reason === 'openpgp' || s.reason === 'chatmail';
}

/** How long a connected account's chat waits to hear whether its contact is behind a gateway. */
export const DECIDE_MS = 3_000;

/** A `chat_state` reply or `<ChatState>` payload, as the state the views read. */
export function chatStateFrom(raw: unknown): OmemoChatState {
    const r = (raw ?? {}) as Record<string, unknown>;
    const enabled = wireBool(r.enabled);
    const explicit = wireBool(r.explicit);
    const peerSupports = typeof r.peer_supports === 'string' ? r.peer_supports : 'unknown';
    const reason =
        typeof r.reason === 'string' && r.reason
            ? r.reason
            : enabled
              ? explicit
                  ? 'explicit'
                  : 'default'
              : explicit
                ? 'off_by_user'
                : 'peer_unsupported';
    return { known: true, enabled, explicit, peerSupports, reason, profiles: strings(r.profiles), legacyJids: strings(r.legacy_jids) };
}

function strings(v: unknown): string[] {
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

export class OmemoChats extends Observable {
    #store: Store;
    #state = new Map<string, OmemoChatState>();
    /** What each chat was before the connection was made anew: drawn, and only drawn, until libtacky has answered again. */
    #before = new Map<string, OmemoChatState>();
    /** Chats off for want of the peer's devices till a moment ago, whose lists are read once more. */
    #again = new Set<string>();
    /** Reads out, by chat, and the generation each belongs to. */
    #reading = new Map<string, number>();
    #gen = 0;
    #prepared = new Set<string>();
    /**
     * The chats a view has asked about (`get`): the open chat, its contact
     * card, its Encryption information. Only theirs are prepared; a
     * `<ChatState>` for any other chat -- a catch-up brings them for chats
     * nobody opened -- is kept, not acted on.
     */
    #wanted = new Set<string>();
    /**
     * Each chat's OMEMO mode (`omemo mode`), the padlock menu's choice
     * between the versions; a room's under its bare JID. No event carries
     * it, so what was read or set here is what holds.
     */
    #modes = new Map<string, OmemoMode>();
    #modeReading = new Set<string>();
    /**
     * Chats whose mode the user chose this session (`choose`, the "Only
     * devices with modern encryption" switch), kept across reconnects: the
     * once-per-account reset (state/omemo-mode-reset.ts) leaves them alone.
     */
    #chosen = new Set<string>();
    /** Chats read for a room, whose keys are the room module's to fetch. */
    #rooms = new Set<string>();
    /** Gateway chats libtacky had on, switched off here once per session (`#settleGateway`). */
    #gatewayOff = new Set<string>();
    /** Chats waiting to hear what they are, each with its bound (`#undecided`); undefined till the account is connected. */
    #deciding = new Map<string, ReturnType<typeof setTimeout> | undefined>();
    /** Chats that heard nothing in DECIDE_MS: they are what libtacky says. */
    #overdue = new Set<string>();
    /** First lines waiting for that, by chat, in the order they were written. */
    #held = new Map<string, Array<() => void>>();

    constructor(store: Store) {
        super();
        this.#store = store;
        onAccountRemoved(store.backend, (acc) => {
            if (dropAccount(acc, this.#state, this.#before, this.#again, this.#reading, this.#prepared, this.#wanted, this.#modes, this.#modeReading, this.#chosen, this.#rooms, this.#gatewayOff, this.#overdue, this.#held)) this.changed();
        });
        // Chosen for OpenPGP, or found to be Delta Chat's (which tells of OpenPGP's changes too).
        mailChats(store).subscribe(() => this.changed());
        buildProtocols(store).subscribe(() => this.changed());
        // A page going away sends what it holds, as it would have at once.
        if (typeof window !== 'undefined') window.addEventListener('pagehide', () => [...this.#held.keys()].forEach((k) => this.#release(k)));
        // A chat found to be a gateway's reads as off from then on.
        gatewayChats(store).subscribe(() => {
            for (const k of this.#state.keys()) {
                const at = k.indexOf('\n');
                this.#settleGateway(k.slice(0, at), k.slice(at + 1));
            }
            this.#decide();
            this.changed();
        });
        // One that did not come up holds nothing back (gateway-chat.ts `pending`).
        store.backend.on('conn', 'State', () => {
            // Once the store has the state too.
            if (this.#deciding.size) queueMicrotask(() => this.#decide());
        });
        store.backend.on('omemo', 'ChatState', (args) => {
            const acc = String(args.acc ?? '');
            const jid = String(args.jid ?? '');
            if (!acc || !jid) return;
            this.#reading.delete(accChatKey(acc, jid));
            this.#set(acc, jid, chatStateFrom(args.state));
            this.#decide();
            this.#rereadMode(acc, jid);
        });
        store.backend.on('omemo', 'Enabled', (args) => {
            const acc = String(args.acc ?? '');
            const jid = String(args.jid ?? '');
            if (!acc || !jid) return;
            const on = wireBool(args.value);
            const was = this.#state.get(accChatKey(acc, jid)) ?? UNKNOWN;
            this.#reading.delete(accChatKey(acc, jid));
            // The why follows in <ChatState>; until then it is kept where it still fits.
            const reason =
                was.known && was.enabled === on ? was.reason : on ? (was.explicit ? 'explicit' : 'default') : was.explicit ? 'off_by_user' : 'peer_unsupported';
            // On by itself where there was no device: what was known of the peer no longer holds, and nothing says yet that he has one.
            const peerSupports = on && !was.explicit && was.peerSupports === 'no' ? 'unknown' : was.peerSupports;
            this.#set(acc, jid, { ...was, known: true, enabled: on, peerSupports, reason });
            this.#decide();
        });
        // The per-account store the switch lives in opens with the session, so
        // anything asked before then was answered from nothing; the keys have
        // to be fetched again anyway.
        store.onConnected((acc) => {
            dropAccount(acc, this.#overdue, this.#again);
            // Their bound runs from here.
            this.#decide();
            for (const k of [...this.#state.keys(), ...this.#reading.keys()]) {
                if (!k.startsWith(`${acc}\n`)) continue;
                const s = this.#state.get(k);
                if (s) this.#before.set(k, s);
                this.#state.delete(k);
                this.#reading.delete(k);
                this.#prepared.delete(k);
                this.#wanted.delete(k);
                this.#modes.delete(k);
                this.#modeReading.delete(k);
            }
            this.changed();
        });
    }

    /**
     * A room's state, kept by its bare JID, for the versions its members speak
     * (the switch and the rest are `omemoRooms`'); nothing is prepared for it.
     */
    getRoom(acc: string, room: string): OmemoChatState {
        if (acc && room) this.#rooms.add(accChatKey(acc, room));
        return this.get(acc, room);
    }

    /**
     * The chat's state, asked for on first use. A 1:1 chat through a
     * gateway reads as off (`THROUGH_GATEWAY`) whatever libtacky says; its
     * gateway is looked up here too, once, when the server does not list it.
     */
    get(acc: string, jid: string): OmemoChatState {
        if (!acc || !jid) return UNKNOWN;
        const k = accChatKey(acc, jid);
        if (!this.#rooms.has(k)) {
            if (mailChats(this.#store).carries(acc, jid)) return BY_CHATMAIL;
            const pgp = openPgp(this.#store).chat(acc, jid);
            if (pgp.enabled) return BY_OPENPGP;
        }
        this.#wanted.add(k);
        // Also later: a domain down when the chat was first looked at is asked again once its mark lapses.
        const known = this.#state.get(k);
        if (known && !this.#prepared.has(k)) this.#prepare(acc, jid, known);
        if (!this.#rooms.has(k) && gatewayChats(this.#store).wantEncryption(acc, jid)) {
            this.#read(acc, jid);
            return THROUGH_GATEWAY;
        }
        const read = this.#read(acc, jid);
        const s = read.known ? read : (this.#before.get(k) ?? read);
        if (!unproven(s) || this.#rooms.has(k)) return s;
        if (lastClear(this.#store, acc, jid)) return LAST_CLEAR;
        if (this.#again.has(k)) return LOOKING_AGAIN;
        // Its messages are still being read: they may tell in a moment.
        const st = this.#store.state;
        const coming = acc === st.activeAccount && jid === st.openChat && !st.messages.length && !!st.chats.find((c) => sameChat(c, acc, jid))?.last_message;
        return coming ? UNKNOWN : LOOKING;
    }

    /** Whether libtacky does not know yet how a message written now goes, whatever the chat is drawn as meanwhile. */
    looking(acc: string, jid: string): boolean {
        const k = accChatKey(acc, jid);
        const s = this.#state.get(k) ?? this.#before.get(k);
        return !!s && unproven(s) && ['looking', 'last_clear'].includes(this.get(acc, jid).reason);
    }

    /** Whether libtacky has said how the chat's messages go. */
    settled(acc: string, jid: string): boolean {
        const s = this.#state.get(accChatKey(acc, jid));
        return !!s && !unproven(s);
    }

    /** Whether libtacky itself has the chat off, whatever is shown for it. */
    isOff(acc: string, jid: string): boolean {
        const s = this.#state.get(accChatKey(acc, jid));
        return !!s?.known && !s.enabled;
    }

    /**
     * A first line written while nothing has been claimed of the chat yet,
     * the padlock not drawn: `send` is called once it is known what the chat
     * is, at once in a moment and after DECIDE_MS at the latest. False when
     * there is nothing to wait for, and the caller sends it.
     */
    holdFirst(acc: string, jid: string, send: () => void): boolean {
        // Under OpenPGP or Delta Chat's it is known, whatever its domain says.
        if (notOmemo(this.get(acc, jid)) || !this.#undecided(acc, jid)) return false;
        const k = accChatKey(acc, jid);
        this.#held.set(k, [...(this.#held.get(k) ?? []), send]);
        return true;
    }

    /** `fn` once the first lines held for the chat have gone; false when none are. */
    afterHeld(acc: string, jid: string, fn: () => void): boolean {
        const lines = this.#held.get(accChatKey(acc, jid));
        lines?.push(fn);
        return !!lines;
    }

    /**
     * Whether the chat is not known for what it is: its state is not read,
     * or on by nothing but the default with nothing known of the peer, and
     * it may yet turn out to be behind a gateway. Never once the
     * person chose, or the peer has shown OMEMO.
     */
    #undecided(acc: string, jid: string): boolean {
        const k = accChatKey(acc, jid);
        if (this.#rooms.has(k) || this.#overdue.has(k)) return false;
        const s = this.#state.get(k);
        if (s && !unproven(s)) return false;
        const gw = gatewayChats(this.#store);
        if (!gw.pending(acc, jid) && !(!s && gw.encryptionGateway(acc, jid))) return false;
        const first = !this.#deciding.has(k);
        // While the account is on its way up our server cannot have said anything: the time runs from the connect.
        if (!this.#deciding.get(k)) {
            const up = !['connecting', 'authenticating', 'binding'].includes(this.#store.state.connState[acc] ?? '');
            const late = () => {
                this.#overdue.add(k);
                this.#decide();
            };
            this.#deciding.set(k, up ? setTimeout(late, DECIDE_MS) : undefined);
        }
        if (first) {
            // A plain server's own answer may come before our server's list, and changes nothing else that would tell.
            void gw.settled(acc, jid).then(() => this.#decide(), () => undefined);
        }
        return true;
    }

    /** Every chat that has become known, or whose time is up: its first lines go, and its padlock is drawn. */
    #decide(): void {
        let any = false;
        for (const [k, timer] of [...this.#deciding]) {
            const at = k.indexOf('\n');
            if (this.#undecided(k.slice(0, at), k.slice(at + 1))) continue;
            clearTimeout(timer);
            this.#deciding.delete(k);
            this.#release(k);
            any = true;
        }
        if (any) this.changed();
    }

    #release(k: string): void {
        const lines = this.#held.get(k);
        this.#held.delete(k);
        for (const send of lines ?? []) send();
    }

    /** OMEMO's own state, whatever else seals the chat: whether the contact has OMEMO to go back to. */
    own(acc: string, jid: string): OmemoChatState {
        return acc && jid ? this.#read(acc, jid) : UNKNOWN;
    }

    /** libtacky's own word on the chat, asked for on first use. */
    #read(acc: string, jid: string): OmemoChatState {
        if (buildProtocols(this.#store).lacks('omemo')) return NOT_BUILT;
        const k = accChatKey(acc, jid);
        const s = this.#state.get(k);
        if (s) return s;
        if (!this.#reading.has(k)) {
            const gen = ++this.#gen;
            this.#reading.set(k, gen);
            // A room by its chat's address: by the bare one libtacky takes a room it has not heard for a person.
            this.#store.api.omemoChatState(acc, this.#rooms.has(k) ? `${jid}?join` : jid).then(
                (st) => {
                    if (this.#reading.get(k) !== gen) return;
                    this.#reading.delete(k);
                    this.#set(acc, jid, chatStateFrom(st));
                    this.#decide();
                },
                // Left unknown rather than guessed: the next connected asks again.
                () => undefined,
            );
        }
        return UNKNOWN;
    }

    /**
     * The user's switch (the Encryption information window). Only offered
     * once known, so this settles rather than guesses; it is sent even when
     * the chat is already that way by default, since it makes the choice the
     * user's, which then outranks the default.
     */
    setEnabled(acc: string, jid: string, on: boolean): void {
        // A gateway chat is never turned on: there is no end to encrypt to.
        if (on && !this.#rooms.has(accChatKey(acc, jid)) && gatewayChats(this.#store).encryptionGateway(acc, jid)) return;
        const s = this.#read(acc, jid);
        if (s.known && s.enabled === on && s.explicit) return;
        const k = accChatKey(acc, jid);
        this.#reading.delete(k);
        const now: OmemoChatState = { ...s, known: true, enabled: on, explicit: true, reason: on ? 'explicit' : 'off_by_user' };
        this.#set(acc, jid, now);
        this.#store.api.omemoSetEnabledAsked(acc, jid, on).catch((err) => {
            // Refused: the padlock shows what holds again, unless libtacky has told more since.
            console.warn('anotherim: omemo set_enabled refused:', err instanceof Error ? err.message : String(err));
            if (this.#state.get(k) !== now) return;
            if (s.known) this.#set(acc, jid, s);
            else {
                this.#state.delete(k);
                this.changed();
            }
        });
        // What waited for the chat to be known goes after the switch.
        this.#decide();
    }

    /** The chat's mode, asked for on first use; null until it is read. */
    mode(acc: string, jid: string): OmemoMode | null {
        if (!acc || !jid) return null;
        const k = accChatKey(acc, jid);
        const m = this.#modes.get(k);
        if (m) return m;
        if (!this.#modeReading.has(k)) {
            this.#modeReading.add(k);
            this.#store.api.omemoMode(acc, jid).then(
                (mode) => {
                    if (!this.#modeReading.delete(k)) return;
                    this.#modes.set(k, mode === 'legacy' || mode === 'modern' ? mode : 'auto');
                    this.changed();
                },
                () => void this.#modeReading.delete(k),
            );
        }
        return null;
    }

    /**
     * The mode read again behind what is shown: a choice made on another
     * device arrives as `<ChatState>` (libtacky applyRemoteChats), which
     * carries the switch but not the mode, so a mode on record here would
     * otherwise stand until the next connect. A chat whose mode was never
     * asked for is left alone; a `setMode` meanwhile wins (it drops the read).
     */
    #rereadMode(acc: string, jid: string): void {
        const k = accChatKey(acc, jid);
        if (!this.#modes.has(k)) return;
        this.#modeReading.add(k);
        this.#store.api.omemoMode(acc, jid).then(
            (mode) => {
                if (!this.#modeReading.delete(k)) return;
                const m: OmemoMode = mode === 'legacy' || mode === 'modern' ? mode : 'auto';
                if (this.#modes.get(k) === m) return;
                this.#modes.set(k, m);
                this.changed();
            },
            () => void this.#modeReading.delete(k),
        );
    }

    /**
     * Choose the chat's mode (`omemo set_mode`), shown at once; a refusal
     * puts back what was there and is the caller's to say.
     */
    async setMode(acc: string, jid: string, mode: OmemoMode): Promise<void> {
        const k = accChatKey(acc, jid);
        const was = this.#modes.get(k);
        this.#modeReading.delete(k);
        this.#modes.set(k, mode);
        this.changed();
        try {
            await this.#store.api.omemoSetMode(acc, jid, mode);
        } catch (err) {
            if (was) this.#modes.set(k, was);
            else this.#modes.delete(k);
            this.changed();
            throw err;
        }
    }

    /**
     * The user's choice of mode (the details' "Only devices with modern
     * encryption" switch: `modern` on, `auto` off), as `setMode`, and
     * remembered so the one-time reset never undoes it.
     */
    choose(acc: string, jid: string, mode: OmemoMode): Promise<void> {
        this.#chosen.add(accChatKey(acc, jid));
        return this.setMode(acc, jid, mode);
    }

    /** Whether the user chose the chat's mode this session (`choose`). */
    chosen(acc: string, jid: string): boolean {
        return this.#chosen.has(accChatKey(acc, jid));
    }

    /**
     * libtacky's state for a gateway chat made to read as off: on by
     * default while the peer's lists are still to come, it is switched off,
     * once per chat per session, so what goes out matches what is shown.
     * Never a chat whose peer has OMEMO devices, or that the person
     * switched on (`holdsOmemo`), nor one at a domain that only calls
     * itself a gateway (gateway-chat.ts). A first line held goes after the
     * switch, in the clear.
     */
    #settleGateway(acc: string, jid: string): void {
        const k = accChatKey(acc, jid);
        const s = this.#state.get(k);
        if (!s?.known || !s.enabled || this.#rooms.has(k) || this.#gatewayOff.has(k)) return;
        if (!gatewayChats(this.#store).encryptionGateway(acc, jid)) return;
        this.#gatewayOff.add(k);
        this.setEnabled(acc, jid, false);
    }

    #set(acc: string, jid: string, s: OmemoChatState): void {
        const k = accChatKey(acc, jid);
        const was = this.#state.get(k);
        if (!unproven(s)) this.#again.delete(k);
        else if (was?.known && !was.enabled && !was.explicit) this.#again.add(k);
        this.#state.set(k, s);
        this.#before.delete(k);
        if (s.known && !this.#rooms.has(k)) gatewayChats(this.#store).holdsOmemo(acc, jid, s.peerSupports === 'yes' || (s.explicit && s.enabled));
        if (s.enabled) this.#settleGateway(acc, jid);
        if (this.#wanted.has(k)) this.#prepare(acc, jid, s);
        this.changed();
    }

    /**
     * Fetch a looked-at chat's keys ahead, once per session, when it is
     * encrypted or its peer's lists are still to come -- and only once its
     * domain is known for what it is: a gateway's user has no OMEMO lists
     * to fetch (no PEP behind a gateway), nor has anyone on a domain no
     * server answered for. Asked before, both would be fetched, fail and
     * be fetched again, for every such chat on every connect.
     */
    #prepare(acc: string, jid: string, s: OmemoChatState): void {
        const k = accChatKey(acc, jid);
        if (!(s.enabled || s.peerSupports === 'unknown') || this.#prepared.has(k) || this.#rooms.has(k)) return;
        const gw = gatewayChats(this.#store);
        // Down lately: left until the mark lapses (gateway-chat.ts DEAD_MS), then asked again.
        if (gw.unreachable(acc, jid)) return;
        this.#prepared.add(k);
        void gw.settled(acc, jid).then((g) => {
            // Forgotten meanwhile (a reconnect): that session's ask is its own.
            if (!this.#prepared.has(k) || g) return;
            if (gw.unreachable(acc, jid)) {
                this.#prepared.delete(k);
                return;
            }
            this.#store.api.omemoPrepareChat(acc, jid);
        });
    }

}

/**
 * Whether a room that takes nothing in the clear can seal words and files
 * alone: every device there is on OMEMO 0.3, which has no envelope for a
 * shared pin or an app (libtacky's {CHATS ENCRYPT}, {WEBXDC ENCRYPTED}).
 * False until its devices are known.
 */
export function sealsTextOnly(store: Store, acc: string, chat: Pick<ChatEntry, 'jid' | 'groupchat' | 'mux_room' | 'mux_encryption'>): boolean {
    if (!isEncryptedChannel(chat) || chat.mux_encryption === 'megolm') return false;
    const { profiles } = omemoChats(store).getRoom(acc, roomOf(chat.jid));
    return profiles.length > 0 && !profiles.includes('v2');
}

/** The store's one `OmemoChats`. */
export function omemoChats(store: Store): OmemoChats {
    return store.feature('omemo-chat', (s) => new OmemoChats(s));
}
