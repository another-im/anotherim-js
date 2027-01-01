import type { JsonValue } from '../protocol/frames.js';
import type {
    MatrixChatEntry,
    MatrixChatState,
    MatrixChatTrust,
    MatrixDevice,
    MatrixKeyWithheldEvent,
    MatrixMegolmOfferEvent,
    MatrixMember,
    MatrixOwnKeys,
    MatrixSas,
    MatrixSasStage,
    MatrixStateEvent,
    MatrixTrust,
} from '../protocol/generated/api.js';
import { roomOf, type ChatEntry, type Message, type Occupant, type SasEmoji } from '../protocol/model.js';
import { unescapeNode } from '../protocol/jid.js';
import { t } from '../i18n/index.js';
import { onStoreOpen, type Store } from './store.js';
import { errorCode, errorCondition, rawReason, reasonWords, reason } from './reason.js';
import { OLM_ENABLED, matrixE2eEnabled } from './preferences.js';
import { wireBool, wireNum, wireStr } from '../protocol/coerce.js';
import { Observable } from './observable.js';
import { localJson, localSetJson } from './local.js';
import { MEGOLM_OFFER_CLOSED_KEY } from './local-keys.js';
import { rosterName } from './member-name.js';
import { crossSigningWord, identityChanged, liveDevices, matrixKeyGroups, megolmMode, megolmReason, memberJid, ownCrossSigning, rowAtGateway, type CrossSigning, type MatrixPerson } from '../protocol/megolm.js';
import { buildProtocols } from './build-protocols.js';

/*
 * Megolm in the app (megolm/0, libtacky's docs/protocol/megolm-0.md; before
 * it Matrix's end-to-end encryption through a gateway, the design's WP5).
 * libtacky's module `matrix` holds the keys and does the crypto; this is
 * what the views need of it:
 *
 *  - which chats are Megolm chats: any chat whose `matrix state` says
 *    encrypted -- a 1:1 or a room between XMPP accounts, a MUX channel in
 *    Megolm mode -- and every chat at a Matrix gateway, encrypted or not
 *    (`ChatEntry.matrix`, <State>), and how far its members' devices are
 *    verified, kept current by matrix <State>;
 *  - for a chat that is not one, whether its members have Megolm devices
 *    (`peek`): what the padlock offers, and the emoji verification beside
 *    OMEMO's;
 *  - each chat's members and their devices (`matrix state`, again on
 *    <Members>), for the Encryption information window's device pickers and
 *    the bubbles' shields, which find a row's device by its `sender_fp`
 *    (the sending device's Ed25519 key);
 *  - the members whose identity changed since the user verified them
 *    (`MatrixMember.identity`), and the user's word on it: the emoji again,
 *    or the new one trusted as it is (`trustIdentity`);
 *  - the devices waiting for the user (<KeyChanged>, <NewDevice>,
 *    <KeyWithheld>), which the key-review card counts until a trust is
 *    picked for each; a new device of our own account also said in a toast;
 *  - a Megolm event come into a chat whose OMEMO is on (<MegolmOffer>,
 *    `megolm_offer`): the chat stays OMEMO, and the app offers the switch,
 *    which is the user's alone (megolm-0 §5.1);
 *  - why a message could not be read yet (<DecryptFailed>, a withheld key);
 *  - the emoji verifications under way (<Sas>), ours (`verify_user`) and
 *    those asked of us, which the SAS sheet (views/matrix-sas.ts) draws.
 *
 * Own devices need nothing here: the OMEMO device link verifies them and
 * carries the cross-signing keys (§3.5); `own_keys` only says whether this
 * device is cross-signed.
 */

/** A Matrix chat as the views read it: what `matrix state` said, else what the chat list's row says. */
export interface MatrixView {
    /** `matrix state` has answered (members and devices are real). */
    known: boolean;
    encrypted: boolean;
    trust: MatrixChatTrust;
    roomId: string;
    direct: boolean;
    members: MatrixPerson[];
    ownDevice: string;
    ownVerified: boolean;
    attention: number;
    /** The chat is at a Matrix gateway (`gateway`), not between XMPP accounts. */
    gateway: boolean;
    /** A chat that is not Megolm yet: `set_encrypted` would turn it on now (`can_encrypt`). */
    canEncrypt: boolean;
    /** Why it would not (`reason`: no_devices, anonymous_room, open_room, unknown_room, no_members, no_user); '' otherwise. */
    reason: string;
}

/** An emoji verification, ours or asked of us. */
export interface MatrixSasView {
    acc: string;
    txn: string;
    mxid: string;
    device: string;
    stage: MatrixSasStage;
    emoji: SasEmoji[];
    decimal: number[];
    reason: string;
    /** We started it (`verify_user`); else the other side asked. */
    ours: boolean;
    /** The user answered "They match": waiting for the other side's. */
    matched: boolean;
}

/**
 * A device waiting for the user's look: its key changed under its id, a
 * verified user has a new one, or an unverified device of a verified user
 * got no room key (<KeyWithheld>, m.unverified) and reads nothing until
 * verified or blocked.
 */
export interface MatrixAttention {
    acc: string;
    mxid: string;
    device: string;
    kind: 'changed' | 'new' | 'withheld';
}

/** How much an attention item weighs: a changed key over a withheld key over a new device. */
const WEIGHT: Record<MatrixAttention['kind'], number> = { changed: 2, withheld: 1, new: 0 };

/** The chats (`acc jid`) whose Megolm offer the user put away, on this device. */
function offersClosed(): string[] {
    const v = localJson(MEGOLM_OFFER_CLOSED_KEY);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

/** Why a chat's messages could not be read yet (<DecryptFailed>). */
export interface MatrixFailure {
    reason: string;
    text: string;
}

const STAGES: readonly MatrixSasStage[] = ['requested', 'ready', 'started', 'keys', 'mac', 'done', 'cancelled'];

function trustOf(v: unknown): MatrixTrust {
    const s = wireStr(v);
    return s === 'verified' || s === 'blocked' ? s : 'unverified';
}

/** One `MatrixDevice`, whatever came. */
export function deviceFrom(raw: unknown, mxid = ''): MatrixDevice {
    const r = (raw ?? {}) as Record<string, unknown>;
    return {
        mxid: wireStr(r.mxid) || mxid,
        device_id: wireStr(r.device_id),
        name: wireStr(r.name),
        ed25519: wireStr(r.ed25519),
        curve25519: wireStr(r.curve25519),
        trust: trustOf(r.trust),
        signed_by_ssk: wireBool(r.signed_by_ssk),
        first_seen: wireNum(r.first_seen),
        last_used: wireNum(r.last_used),
        omemo_device: wireNum(r.omemo_device),
        bound: wireBool(r.bound),
        gone: wireBool(r.gone),
        compared: wireBool(r.compared),
    };
}

/** `MatrixMember`s, whatever came. */
export function membersFrom(raw: unknown): MatrixPerson[] {
    if (!Array.isArray(raw)) return [];
    return raw
        .map((m): MatrixPerson => {
            const r = (m ?? {}) as Record<string, unknown>;
            const mxid = wireStr(r.mxid);
            const identity = wireStr(r.identity);
            return {
                mxid,
                jid: wireStr(r.jid),
                name: wireStr(r.name),
                verified: wireBool(r.verified),
                ...(identity === 'verified' || identity === 'changed' || identity === 'unverified' ? { identity, master_key: wireStr(r.master_key) } : {}),
                devices: Array.isArray(r.devices) ? r.devices.map((d) => deviceFrom(d, mxid)).filter((d) => d.device_id) : [],
            };
        })
        .filter((m) => m.mxid);
}

/**
 * The SAS emoji as <Sas> gives them: `SasEmoji` objects, or -- what the
 * calls' SAS does -- two lists, the emoji and their names.
 */
export function sasEmojiFrom(raw: unknown, names?: unknown): SasEmoji[] {
    if (!Array.isArray(raw)) return [];
    const n = Array.isArray(names) ? names : [];
    return raw.map((e, i) => {
        if (e && typeof e === 'object') {
            const r = e as Record<string, unknown>;
            return { emoji: wireStr(r.emoji), name: wireStr(r.name) };
        }
        return { emoji: wireStr(e), name: wireStr(n[i]) };
    });
}

/** A `MatrixSas` reply or a <Sas> event, as the sheet reads it. */
export function sasFrom(acc: string, raw: unknown, ours: boolean): MatrixSasView {
    const r = (raw ?? {}) as Record<string, unknown>;
    const stage = wireStr(r.stage) as MatrixSasStage;
    return {
        acc,
        txn: wireStr(r.txn),
        mxid: wireStr(r.mxid),
        device: wireStr(r.device),
        stage: STAGES.includes(stage) ? stage : 'requested',
        emoji: sasEmojiFrom(r.emoji, r.emoji_names),
        decimal: Array.isArray(r.decimal) ? r.decimal.map((d) => wireNum(d)) : [],
        reason: wireStr(r.reason),
        ours,
        matched: false,
    };
}

/**
 * The chat's trust in a word from its members' devices, as libtacky words
 * `ChatEntry.matrix.trust`: our own devices left out (the OMEMO link
 * verifies those), `verified` when every other device is, `unverified`
 * when none is, `mixed` between; `none` when the room is not encrypted.
 * What was verified of a member before their identity changed counts for
 * nothing.
 */
export function chatTrustOf(members: readonly MatrixPerson[], ownMxid: string, encrypted: boolean): MatrixChatTrust {
    if (!encrypted) return 'none';
    // A device gone from its user's node gets nothing any more: it counts for nothing.
    const devices = members.filter((m) => m.mxid !== ownMxid).flatMap((m) => m.devices.filter((d) => !d.gone).map((d) => d.trust === 'verified' && !identityChanged(m)));
    if (devices.length === 0) return 'unverified';
    const verified = devices.filter(Boolean).length;
    if (verified === devices.length) return 'verified';
    return verified === 0 ? 'unverified' : 'mixed';
}

/**
 * The Matrix id a gateway JID stands for: a 1:1's `bob%matrix.org@<gateway>`
 * is `@bob:matrix.org`, a room occupant's `<room>@<gateway>/bob:matrix.org`
 * too; '' for anything else.
 */
export function mxidOf(jid: string): string {
    const slash = jid.indexOf('/');
    if (slash >= 0) {
        const nick = jid.slice(slash + 1);
        const colon = nick.indexOf(':');
        if (colon > 0) return `@${nick.replace(/^@/, '')}`;
        return '';
    }
    const at = jid.indexOf('@');
    if (at <= 0) return '';
    const node = unescapeNode(jid.slice(0, at));
    const pct = node.lastIndexOf('%');
    if (pct <= 0 || node.startsWith('!') || node.startsWith('#')) return '';
    return `@${node.slice(0, pct)}:${node.slice(pct + 1)}`;
}

/**
 * A device's trust in words: Verified, Not verified, Blocked; and for a
 * row's sender, `untrusted`: libtacky's `untrusted_sender` on a device that
 * is not blocked -- an unverified device of a user whose master key is
 * verified, the case Element draws red -- and `unknown`, that flag with no such
 * device on any list here.
 */
export function matrixTrustWord(trust: string): string {
    switch (trust) {
        case 'verified':
            return t('Verified');
        case 'blocked':
            return t('Blocked');
        case 'untrusted':
            return t('Not verified by its owner');
        case 'unknown':
            return t('Device not known here');
        default:
            return t('Not verified');
    }
}

/**
 * An incoming Matrix row's trust word, as libtacky's state has it:
 * `blocked` only for a device the user blocked; `untrusted`
 * whenever libtacky flags the row `untrusted_sender` otherwise (a verified
 * user's device not signed by their master key: never drawn "Blocked" for a
 * device nobody blocked); `unknown` for a flagged row whose device no list
 * here has: one that is gone, or whose line came with a key another device
 * of ours or the key backup handed on (libtacky 1.5) -- a whole history on a
 * newly linked device, so no red, unless the person verified that user: a
 * device the user's own keys do not vouch for is then a warning; else the
 * device's own word, '' while it is unknown.
 */
export function matrixRowTrust(device: { trust: string } | null | undefined, untrustedSender: boolean, userVerified = false): string {
    if (device?.trust === 'blocked') return 'blocked';
    if (untrustedSender) return device || userVerified ? 'untrusted' : 'unknown';
    return device?.trust ?? '';
}

/** Why a verification was cancelled, by its m.key.verification.cancel code. */
export function sasCancelText(code: string): string {
    switch (code) {
        case '':
        case 'm.user':
            return t('The verification was cancelled.');
        case 'm.timeout':
            return t('The verification took too long and was cancelled.');
        case 'm.mismatched_sas':
            return t('The emoji did not match. The verification was cancelled.');
        case 'm.key_mismatch':
        case 'm.mismatched_commitment':
            return t("The keys did not match. Don't trust this device until you have checked it again.");
        case 'm.accepted':
            return t('The request was answered on another of your devices.');
        case 'm.unknown_method':
        case 'm.unexpected_message':
        case 'm.unknown_transaction':
            return t("The other app doesn't support this kind of verification.");
        default:
            return t('The verification was cancelled ({code}).', { code });
    }
}

/**
 * Why a chat could not be turned Megolm, in the reader's words: libtacky's
 * reason word (`matrix state`'s `reason`, or the end of a refusal's text,
 * protocol/megolm.ts `megolmReason`), else its text as it came; "No
 * answer" for nothing at all.
 */
export function megolmRefusalText(text: string, code = '', condition = ''): string {
    // {MATRIX NO_DEVICES} and its kind name the word themselves (1.5.0's ErrorDetail).
    switch (megolmReason(/^MATRIX [A-Z_]+$/.test(code) ? code.slice(7).toLowerCase() : text)) {
        case 'no_devices':
            return t('Not every member has Megolm');
        case 'anonymous_room':
            return t("The room hides its members' addresses");
        case 'open_room':
            return t('The room is open to anyone');
        case 'unknown_room':
            return t("The room hasn't said what kind it is yet");
        case 'no_members':
            return t("The room's member list hasn't come yet");
        case 'no_user':
            return t("This address can't use Megolm");
    }
    // Of set_encrypted, the one asker with a code, NOT_READY says this alone.
    if (code ? code === 'MATRIX NOT_READY' : /Megolm is off for this account/.test(text)) return t('Megolm is off for this account');
    return reasonWords(text, condition) || t('No answer');
}

const NONE: MatrixView = {
    known: false,
    encrypted: false,
    trust: 'none',
    roomId: '',
    direct: false,
    members: [],
    ownDevice: '',
    ownVerified: false,
    attention: 0,
    gateway: false,
    canEncrypt: false,
    reason: '',
};

function key(acc: string, jid: string): string {
    return `${acc}\n${roomOf(jid)}`;
}

/** How long an accepted `set_encrypted` waits for <State> encrypted before "Turning on…" gives up with a toast (tests shorten it). */
export const SWITCH_WAIT = { ms: 30_000 };

export class MatrixChats extends Observable {
    #store: Store;
    #views = new Map<string, MatrixView>();
    /** What <State> said ahead of the row and `matrix state`, by chat. */
    #encrypted = new Map<string, boolean>();
    #asking = new Set<string>();
    #failed = new Set<string>();
    /** Chats whose Megolm was asked for, until <State> says encrypted (or the account reconnects). */
    #switching = new Set<string>();
    /** The bounded wait of each accepted `set_encrypted` for its <State> (SWITCH_WAIT). */
    #switchTimers = new Map<string, ReturnType<typeof setTimeout>>();
    #failures = new Map<string, MatrixFailure>();
    #attention: MatrixAttention[] = [];
    #sas = new Map<string, MatrixSasView>();
    /** Requests asked of us that the user put away (Ignore): not shown again. */
    #ignored = new Set<string>();
    #own = new Map<string, MatrixOwnKeys | null>();
    /** This device's cross-signing per account, as own_keys and <CrossSigning> said it last. */
    #xsign = new Map<string, CrossSigning>();
    /** Accounts whose reset is under way (pressed and confirmed, not answered yet). */
    #resetting = new Set<string>();
    /** Chats whose OMEMO a Megolm event met (<MegolmOffer>, `megolm_offer`): the sender's bare JID, '' when not said. */
    #offers = new Map<string, string>();
    /** Own new devices already told in a toast. */
    #toldOwn = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
        const on = (name: string, fn: (acc: string, args: Record<string, JsonValue>) => void) =>
            store.backend.on('matrix', name, (args) => {
                const a = (args ?? {}) as Record<string, JsonValue>;
                fn(wireStr(a.acc) || store.state.activeAccount, a);
            });
        on('State', (acc, a) => {
            const jid = wireStr(a.jid);
            if (!jid) return;
            const k = key(acc, jid);
            const encrypted = wireBool(a.encrypted);
            this.#encrypted.set(k, encrypted);
            if (encrypted) {
                this.#switching.delete(k);
                this.#offers.delete(k);
            }
            // Turning on was taken and then refused (the members' devices read): "Turning on…" ends now, with why.
            else if (this.#switching.has(k)) this.#refused(acc, jid);
            const v = this.#views.get(k);
            if (v) this.#views.set(k, { ...v, encrypted, attention: wireNum((a as unknown as MatrixStateEvent).attention) });
            // A chat that just became a Megolm one (turned on here, or its
            // first Megolm event came) is read as one has to be.
            // Switched off, libtacky names no members (a gateway's chat, 1.5): read once it is on.
            if (this.enabled && (v || encrypted)) this.#read(acc, jid);
            this.changed();
        });
        on('Members', (acc, a) => {
            const jid = wireStr(a.jid);
            if (jid) this.#reread(acc, jid);
        });
        // (One of no device is the user's identity: `identity` of <Members>, which follows.)
        on('KeyChanged', (acc, a) => this.#attend({ acc, mxid: wireStr(a.mxid), device: wireStr(a.device), kind: 'changed' }));
        on('NewDevice', (acc, a) => {
            const mxid = wireStr(a.mxid);
            const device = wireStr(a.device);
            this.#attend({ acc, mxid, device, kind: 'new' });
            this.#ownNewDevice(acc, mxid, device);
        });
        // The room key held back from a verified user's unverified devices (ours too): they read nothing until decided.
        on('KeyWithheld', (acc, args) => {
            const a = args as unknown as MatrixKeyWithheldEvent;
            const mxid = wireStr(a.mxid);
            const devices = Array.isArray(a.devices) ? a.devices.map((d) => wireStr(d)).filter(Boolean) : [];
            for (const device of devices) this.#attend({ acc, mxid, device, kind: 'withheld' });
        });
        // A Megolm event in a chat whose OMEMO is on: shown, the chat kept OMEMO, the switch offered.
        on('MegolmOffer', (acc, args) => {
            const a = args as unknown as MatrixMegolmOfferEvent;
            const jid = wireStr(a.jid);
            if (!jid) return;
            const k = key(acc, jid);
            if (this.#encrypted.get(k)) return;
            this.#offers.set(k, wireStr(a.sender));
            this.changed();
        });
        on('DecryptFailed', (acc, a) => {
            const jid = wireStr(a.jid);
            if (!jid) return;
            const k = key(acc, jid);
            // A set_encrypted libtacky took and then refused (`check`, e.g. no_devices): "Turning on…" ends with its words.
            if (wireStr(a.reason) === 'check' && this.#switching.delete(k)) {
                clearTimeout(this.#switchTimers.get(k));
                this.#switchTimers.delete(k);
                this.#store.ui.toast(t('Could not encrypt the chat: {reason}', { reason: megolmRefusalText(wireStr(a.text) || wireStr(a.reason)) }), 5000);
            }
            this.#failures.set(k, { reason: wireStr(a.reason), text: wireStr(a.text) });
            this.changed();
        });
        on('Sas', (acc, a) => this.#onSas(acc, a));
        // A device's trust changed (a bound pair's both views, a verification, a changed key): its rows at once, then read again.
        on('DeviceTrust', (acc, a) => {
            const mxid = wireStr(a.mxid);
            const device = wireStr(a.device);
            if (!mxid || !device) return;
            // A key change comes as blocked with its <KeyChanged>: only a verification settles what waits for the user.
            // A device whose key was withheld is settled by a block too: nothing is left to decide.
            const trust = trustOf(a.trust);
            if (trust === 'blocked') this.#attention = this.#attention.filter((x) => !(x.kind === 'withheld' && x.acc === acc && x.mxid === mxid && x.device === device));
            this.#trustChanged(acc, mxid, device, trust, trust === 'verified');
            this.#rereadAbout(acc, mxid);
        });
        // This device's cross-signing changed (ready, waiting, unavailable): the reset row comes or goes. Never a reset by itself.
        on('CrossSigning', (acc, a) => {
            const st = crossSigningWord(a.state);
            if (!st) return;
            this.#xsign.set(acc, st);
            // And own_keys read again, as <OwnKeysReady> has it (cross_signing_ready, the master key).
            this.#own.delete(acc);
            this.ownKeys(acc);
            this.changed();
        });
        on('OwnKeysReady', (acc) => {
            this.#own.delete(acc);
            this.ownKeys(acc);
        });
        store.onConnected((acc) => {
            for (const k of [...this.#failed]) if (k.startsWith(`${acc}\n`)) this.#failed.delete(k);
            for (const k of [...this.#switching]) if (k.startsWith(`${acc}\n`)) this.#switching.delete(k);
        });
        buildProtocols(store).subscribe(() => this.changed());
        // The experimental switch moved: every Matrix piece is drawn again, or put away.
        store.settings.subscribe((k) => {
            if (k === OLM_ENABLED) this.changed();
        });
    }

    /**
     * Whether the app shows Matrix end-to-end encryption at all: the
     * installation setting `olm_enabled` (experimental, on unless
     * `0`; state/preferences.ts), in a build that has Olm. Off, no chat is a Matrix chat here
     * (`entry` null, `isMatrix` false), nothing waits for the user and no
     * emoji verification is drawn or taken in: a Matrix contact is an
     * ordinary gateway contact.
     */
    get enabled(): boolean {
        return matrixE2eEnabled(this.#store.settings) && !buildProtocols(this.#store).lacks('olm');
    }

    /** The chat list's row for the chat (a room's under `?join`). */
    #row(acc: string, jid: string): ChatEntry | undefined {
        const bare = roomOf(jid);
        return this.#store.state.chats.find((c) => roomOf(c.jid) === bare && (!c.acc || c.acc === acc));
    }

    /**
     * Whether the chat is at a Matrix gateway (a Matrix user or room, §10)
     * rather than between XMPP accounts: the row's word
     * (protocol/megolm.ts `rowAtGateway`), else the JID's shape.
     */
    atGateway(acc: string, jid: string): boolean {
        const row = this.#row(acc, jid);
        if (row?.matrix) return rowAtGateway(row);
        return this.#views.get(key(acc, jid))?.gateway ?? false;
    }

    /**
     * The row's Megolm facts, with <State> laid over them; null for a chat
     * that is no Megolm chat: one between XMPP accounts that is not
     * encrypted with Megolm (its encryption is OMEMO's, or none).
     */
    entry(acc: string, jid: string): MatrixChatEntry | null {
        if (!this.enabled) return null;
        const k = key(acc, jid);
        const chat = this.#row(acc, jid);
        const row = chat?.matrix;
        const view = this.#views.get(k);
        // A MUX channel in Megolm mode (its row requires megolm/0) is Megolm
        // from the start, never the user's choice (megolm-0 §5.1): so before
        // libtacky's word on it too, and never drawn as an OMEMO channel.
        const channel = !!chat?.mux_room && megolmMode(chat);
        if (!row && !view && !this.#encrypted.has(k) && !channel) return null;
        const encrypted = channel || (this.#encrypted.get(k) ?? view?.encrypted ?? wireBool(row?.encrypted));
        if (!encrypted && !this.atGateway(acc, jid)) return null;
        const trust = view?.known ? chatTrustOf(view.members, this.#ownMxid(acc, view), encrypted) : encrypted ? (row?.trust ?? 'unverified') : 'none';
        return { encrypted, trust: encrypted && trust === 'none' ? 'unverified' : trust };
    }

    /** Whether the chat is a Matrix chat this device can encrypt in. */
    isMatrix(acc: string, jid: string): boolean {
        return !!acc && !!jid && this.entry(acc, jid) !== null;
    }

    /** The chat as known now, `matrix state` asked behind it once. */
    view(acc: string, jid: string): MatrixView {
        if (!this.enabled) return NONE;
        const k = key(acc, jid);
        const v = this.#views.get(k);
        const e = this.entry(acc, jid);
        if (!v && !this.#asking.has(k) && !this.#failed.has(k) && e) this.#read(acc, jid);
        if (!v) return e ? { ...NONE, encrypted: e.encrypted, trust: e.trust } : NONE;
        return { ...v, encrypted: e?.encrypted ?? v.encrypted, trust: e?.trust ?? v.trust };
    }

    /**
     * A chat that is no Megolm chat, as `matrix state` has it, asked once
     * behind it: whether its members have Megolm devices, for the padlock's
     * choice and the emoji verification. NONE until it answers, and for
     * a chat libtacky has no answer for.
     */
    peek(acc: string, jid: string): MatrixView {
        if (!this.enabled || !acc || !jid) return NONE;
        const k = key(acc, jid);
        const v = this.#views.get(k);
        if (v) return v;
        if (!this.#asking.has(k) && !this.#failed.has(k)) this.#read(acc, jid);
        return NONE;
    }

    /** The other members (not our own account) of a chat read, by `peek` or `view`. */
    others(acc: string, jid: string): MatrixMember[] {
        const v = this.#views.get(key(acc, jid));
        if (!v) return [];
        const own = this.#ownMxid(acc, v);
        return v.members.filter((m) => m.mxid !== own);
    }

    /** Whether every other member of a chat read has a Megolm device that is not gone (and there is one): what turning Megolm on needs. */
    othersHaveDevices(acc: string, jid: string): boolean {
        const others = this.others(acc, jid);
        return others.length > 0 && others.every((m) => liveDevices(m).length > 0);
    }

    /**
     * The user id of a 1:1 chat's peer: a gateway JID's Matrix id, else
     * the other member `matrix state` named; '' while not known.
     */
    peerMxid(acc: string, jid: string): string {
        const bare = roomOf(jid);
        if (this.atGateway(acc, bare)) return mxidOf(bare);
        const others = this.others(acc, bare);
        return others.length === 1 ? others[0]!.mxid : '';
    }

    /** Ask again, now: after <Members>, a trust set, or a chat opened anew. */
    refresh(acc: string, jid: string): void {
        this.#failed.delete(key(acc, jid));
        this.#read(acc, jid);
    }

    /**
     * A chat opened again: what `peek` read of a chat that is not Megolm is
     * read afresh (a member joined the room, a contact got a Megolm device
     * since), so the padlock offers what holds now. Nothing for a chat
     * never read or already Megolm (its <State> and <Members> keep it).
     */
    opened(acc: string, jid: string): void {
        const v = this.#views.get(key(acc, jid));
        if (v && !v.encrypted) this.refresh(acc, jid);
    }

    #reread(acc: string, jid: string): void {
        if (this.#views.has(key(acc, jid))) this.#read(acc, jid);
    }

    #read(acc: string, jid: string): void {
        const k = key(acc, jid);
        if (this.#asking.has(k)) return;
        this.#asking.add(k);
        let p: Promise<unknown>;
        try {
            p = this.#store.api.matrixState(acc, roomOf(jid));
        } catch {
            this.#asking.delete(k);
            return;
        }
        p.then(
            (raw) => {
                const r = (raw ?? {}) as Record<string, unknown>;
                const members = membersFrom(r.members);
                const encrypted = wireBool(r.encrypted);
                const ownDevice = wireStr(r.own_device);
                this.#encrypted.set(k, encrypted);
                this.#occupants.delete(k);
                // libtacky keeps the offer across starts (since 1.3.0); its sender is said only by <MegolmOffer>.
                if (encrypted) this.#offers.delete(k);
                else if (wireBool((raw as MatrixChatState | null)?.megolm_offer)) this.#offers.set(k, this.#offers.get(k) ?? '');
                this.#views.set(k, {
                    known: true,
                    encrypted,
                    trust: chatTrustOf(members, this.#ownMxid(acc, { members, ownDevice }), encrypted),
                    roomId: wireStr(r.room_id),
                    direct: wireBool(r.direct),
                    members,
                    ownDevice,
                    ownVerified: wireBool(r.own_verified),
                    attention: wireNum((raw as MatrixChatState | null)?.attention),
                    gateway: wireBool(r.gateway),
                    canEncrypt: wireBool(r.can_encrypt),
                    reason: wireStr(r.reason),
                });
                this.changed();
            },
            () => {
                this.#failed.add(k);
            },
        ).finally(() => this.#asking.delete(k));
    }

    /** Our own Matrix id: `own_keys`'s, else the member holding this device in a chat read. */
    #ownMxid(acc: string, v?: { members: MatrixMember[]; ownDevice: string }): string {
        const known = this.#own.get(acc)?.mxid;
        if (known) return known;
        if (!v?.ownDevice) return '';
        return v.members.find((m) => m.devices.some((d) => d.device_id === v.ownDevice))?.mxid ?? '';
    }

    /** Every device of every member of every chat read, by owner and id. */
    #devices(acc: string): MatrixDevice[] {
        const out: MatrixDevice[] = [];
        for (const [k, v] of this.#views) if (k.startsWith(`${acc}\n`)) for (const m of v.members) out.push(...m.devices);
        return out;
    }

    /** The device whose Ed25519 key a row names (`sender_fp`), among the chat's members, else any chat's. */
    deviceByKey(acc: string, jid: string, ed25519: string): MatrixDevice | undefined {
        if (!ed25519) return undefined;
        const here = this.#views.get(key(acc, jid))?.members.flatMap((m) => m.devices) ?? [];
        return here.find((d) => d.ed25519 === ed25519) ?? this.#devices(acc).find((d) => d.ed25519 === ed25519);
    }

    /**
     * Whether the person verified the user a row of the chat is from (`row`
     * in a room): by the Matrix id at a gateway, which names its occupants
     * itself; elsewhere by the real JID behind the row's occupant id, never
     * by the nick, which is anybody's choice. Where neither says who wrote
     * it, whether any member is verified: rather a warning too many.
     */
    userVerified(acc: string, jid: string, row?: Pick<Message, 'from_jid' | 'occupant_id'>): boolean {
        const v = this.#views.get(key(acc, jid));
        const own = v ? this.#ownMxid(acc, v) : '';
        const them = v?.members.filter((m) => m.verified && m.mxid !== own && memberJid(m) !== acc) ?? [];
        if (!v || !them.length) return false;
        if (!row) return true;
        const mxid = v.gateway ? mxidOf(row.from_jid ?? '') : '';
        if (mxid) return them.some((m) => m.mxid === mxid);
        const who = v.gateway || !row.occupant_id ? '' : (this.#people(acc, jid).get(row.occupant_id) ?? '');
        return who ? them.some((m) => memberJid(m) === who) : true;
    }

    /** The real JIDs behind a room's occupant ids, where the room shows them; asked once behind the chat's state (`#read` forgets it). */
    #occupants = new Map<string, ReadonlyMap<string, string>>();

    #people(acc: string, jid: string): ReadonlyMap<string, string> {
        const k = key(acc, jid);
        const known = this.#occupants.get(k);
        if (known) return known;
        const out = new Map<string, string>();
        this.#occupants.set(k, out);
        void this.#store.api.wire.muc.people<Occupant[]>({ acc, jid: roomOf(jid), senders: 1 }).then(
            (rows) => {
                for (const o of Array.isArray(rows) ? rows : []) if (o.occupant_id && o.jid) out.set(o.occupant_id, roomOf(o.jid).split('/')[0]!.toLowerCase());
                if (out.size) this.changed();
            },
            () => undefined,
        );
        return out;
    }

    /** A member's name: the roster's or their chat's for an XMPP account, else as the chat has it, else the user id. */
    memberName(acc: string, mxid: string): string {
        let jid = '';
        let named = '';
        for (const [k, v] of this.#views) {
            if (!k.startsWith(`${acc}\n`)) continue;
            const m = v.members.find((x) => x.mxid === mxid);
            if (!m) continue;
            jid ||= memberJid(m);
            named ||= m.name;
        }
        if (jid) {
            const s = this.#store.state;
            const own = rosterName(this.#store, acc, jid) || s.chats.find((c) => !c.groupchat && (!c.acc || c.acc === acc) && roomOf(c.jid) === jid)?.name;
            if (own) return own;
        }
        if (named) return named;
        // Their DM's row, by the Matrix id its JID stands for.
        const dm = this.#store.state.chats.find((c) => !c.groupchat && (!c.acc || c.acc === acc) && c.name && mxidOf(roomOf(c.jid)) === mxid);
        return dm?.name ?? mxid;
    }

    /**
     * Megolm asked for (`matrix set_encrypted`): libtacky answers at once
     * and turns the chat Megolm once the members' nodes are read, which
     * <State> says (encrypted 1); until then the chat is `switching`.
     * A refusal rejects, with its reason in words (megolmRefusalText).
     */
    async setEncrypted(acc: string, jid: string): Promise<void> {
        const k = key(acc, jid);
        this.#switching.add(k);
        clearTimeout(this.#switchTimers.get(k));
        this.#switchTimers.delete(k);
        this.changed();
        try {
            await this.#store.api.matrixSetEncrypted(acc, roomOf(jid));
        } catch (err) {
            this.#switching.delete(k);
            this.changed();
            throw new Error(megolmRefusalText(rawReason(err), errorCode(err), errorCondition(err)));
        }
        // Accepted, but <State> may never say encrypted (the members' devices never read): "Turning on…" gives up after a while.
        if (!this.#switching.has(k)) return;
        this.#switchTimers.set(
            k,
            setTimeout(() => {
                this.#switchTimers.delete(k);
                if (!this.#switching.delete(k)) return;
                this.changed();
                this.#store.ui.toast(t('Could not encrypt the chat: {reason}', { reason: t('No answer') }), 5000);
            }, SWITCH_WAIT.ms),
        );
    }

    /** An accepted set_encrypted that <State> says did not turn the chat on: the wait ends, the reason `matrix state` gives in a toast. */
    #refused(acc: string, jid: string): void {
        const k = key(acc, jid);
        this.#switching.delete(k);
        clearTimeout(this.#switchTimers.get(k));
        this.#switchTimers.delete(k);
        this.changed();
        const say = (why: string) => this.#store.ui.toast(t('Could not encrypt the chat: {reason}', { reason: megolmRefusalText(why) }), 5000);
        this.#store.api.matrixState(acc, roomOf(jid)).then(
            (st) => say(wireStr((st as unknown as Record<string, JsonValue>).reason)),
            () => say(''),
        );
    }

    /** Megolm was asked for and <State> has not said it is on yet. */
    switching(acc: string, jid: string): boolean {
        return this.#switching.has(key(acc, jid));
    }

    /**
     * A device's trust picked: drawn at once, told to libtacky, and the
     * devices read again. A tap, so never with `compared_key`, which says
     * that the keys were compared: the app compares Megolm keys by emoji
     * alone (`verify`), which libtacky sees for itself.
     */
    setTrust(acc: string, mxid: string, device: string, trust: MatrixTrust): void {
        this.#trustChanged(acc, mxid, device, trust, true);
        this.#store.api.matrixTrust(acc, mxid, device, trust);
    }

    /** One device's trust drawn anew in every chat read; with `settled`, its attention item put away. */
    #trustChanged(acc: string, mxid: string, device: string, trust: MatrixTrust, settled: boolean): void {
        for (const [k, v] of this.#views) {
            if (!k.startsWith(`${acc}\n`)) continue;
            if (!v.members.some((m) => m.mxid === mxid)) continue;
            const members = v.members.map((m) =>
                m.mxid !== mxid ? m : { ...m, devices: m.devices.map((d) => (d.device_id === device ? { ...d, trust } : d)) },
            );
            this.#views.set(k, { ...v, members, trust: chatTrustOf(members, this.#ownMxid(acc, { members, ownDevice: v.ownDevice }), v.encrypted) });
        }
        if (settled) this.#attention = this.#attention.filter((a) => !(a.acc === acc && a.mxid === mxid && a.device === device));
        this.changed();
    }

    // -- attention: the key-review card's Matrix items --

    #attend(a: MatrixAttention): void {
        if (!a.mxid || !a.device) return;
        if (this.#attention.some((x) => x.acc === a.acc && x.mxid === a.mxid && x.device === a.device)) {
            // A key change outranks a withheld key, which outranks a new device.
            this.#attention = this.#attention.map((x) => (x.acc === a.acc && x.mxid === a.mxid && x.device === a.device && WEIGHT[a.kind] > WEIGHT[x.kind] ? a : x));
        } else {
            this.#attention = [...this.#attention, a];
        }
        for (const [k, v] of this.#views) if (k.startsWith(`${a.acc}\n`) && v.members.some((m) => m.mxid === a.mxid)) this.#read(a.acc, k.slice(a.acc.length + 1));
        this.changed();
    }

    /** A new device of our own account (libtacky says <NewDevice> for it since 1.3.0): told once, in a toast. */
    #ownNewDevice(acc: string, mxid: string, device: string): void {
        if (!this.enabled || !mxid || !device) return;
        const tell = () => {
            const k = `${acc}\n${mxid}\n${device}`;
            if (this.#toldOwn.has(k)) return;
            this.#toldOwn.add(k);
            this.#store.ui.toast(t('New Megolm device on your account: {device}', { device }), 5000);
        };
        const own = this.#own.get(acc)?.mxid;
        if (own) {
            if (own === mxid) tell();
            return;
        }
        // Our own id not known yet: asked, and the device told if it is ours.
        let p: Promise<MatrixOwnKeys>;
        try {
            p = this.#store.api.matrixOwnKeys(acc);
        } catch {
            return;
        }
        p.then(
            (k) => {
                if (k?.mxid === mxid) tell();
            },
            () => undefined,
        );
    }

    /** Our own Matrix id, where known: `own_keys`, else the member holding this device in any chat read. */
    ownMxid(acc: string): string {
        const known = this.#own.get(acc)?.mxid;
        if (known) return known;
        for (const [k, v] of this.#views) {
            if (!k.startsWith(`${acc}\n`)) continue;
            const id = this.#ownMxid(acc, v);
            if (id) return id;
        }
        return '';
    }

    // -- a member's changed identity --

    /** The other members of an encrypted chat whose identity changed since it was verified; none from a libtacky that does not say so. */
    changedMembers(acc: string, jid: string): MatrixPerson[] {
        const v = this.view(acc, jid);
        if (!v.encrypted) return [];
        const own = this.#ownMxid(acc, v);
        return v.members.filter((m) => m.mxid !== own && identityChanged(m));
    }

    /** Whether no device of the encrypted chat's other members is verified: what failed for it (libtacky's fail_reason `matrix`) fails again by Retry till one is. */
    noneVerified(acc: string, jid: string): boolean {
        const v = this.view(acc, jid);
        if (!v.known || !v.encrypted) return false;
        const own = this.#ownMxid(acc, v);
        const live = v.members.filter((m) => m.mxid !== own).flatMap((m) => liveDevices(m));
        return live.length > 0 && !live.some((d) => d.trust === 'verified');
    }

    /**
     * A member's new identity trusted as it is, once the user has said so
     * of the very key shown (`matrix accept_identity`). They have yet
     * another by now: that one is shown, and asked about anew. Sends
     * nothing: what had failed waits for its Retry.
     */
    async trustIdentity(acc: string, jid: string, mxid: string): Promise<void> {
        const name = this.memberName(acc, mxid);
        // '' too: one with no master key at all now.
        let key = this.changedMembers(acc, jid).find((m) => m.mxid === mxid)?.master_key;
        let text = t("It isn't verified: it may be somebody else.");
        while (key !== undefined) {
            const ok = await this.#store.ui.confirm({
                title: t("Trust {name}'s new identity?", { name }),
                text,
                note: matrixKeyGroups(key) || undefined,
                confirm: t('Trust the new identity'),
                safeFocus: true,
            });
            if (!ok) return;
            let newer: string | undefined;
            try {
                await this.#store.api.matrixAcceptIdentity(acc, mxid, key);
            } catch (err) {
                const code = errorCode(err);
                const now = code === 'MATRIX KEY_MISMATCH' ? await this.#person(acc, jid, mxid) : undefined;
                if (now && identityChanged(now) && now.master_key !== key) newer = now.master_key;
                // Verified or trusted meanwhile, here or elsewhere: nothing is left to say.
                else if (code !== 'MATRIX NOT_CHANGED' && !(now && !identityChanged(now))) {
                    this.#store.ui.toast(t('Could not trust the new identity: {reason}', { reason: reason(err) }), 5000);
                }
            }
            this.#rereadAbout(acc, mxid);
            key = newer;
            text = t('It changed again. This is the newest one.');
        }
    }

    /** A member as `matrix members` has them now. */
    async #person(acc: string, jid: string, mxid: string): Promise<MatrixPerson | undefined> {
        try {
            return membersFrom(await this.#store.api.matrixMembers(acc, roomOf(jid))).find((m) => m.mxid === mxid);
        } catch {
            return undefined;
        }
    }

    /** The devices of the chat's members waiting for the user. */
    attention(acc: string, jid: string): MatrixAttention[] {
        if (!this.enabled) return [];
        const v = this.#views.get(key(acc, jid));
        const direct = v?.direct || !this.#row(acc, jid)?.groupchat ? this.peerMxid(acc, jid) : '';
        return this.#attention.filter((a) => a.acc === acc && (a.mxid === direct || (v?.members.some((m) => m.mxid === a.mxid) ?? false)));
    }

    /**
     * How many devices libtacky counts as waiting in the chat (`attention`
     * of <State> and `matrix state`): those this run was told of, and
     * those it was not (told before a restart).
     */
    attentionCount(acc: string, jid: string): number {
        if (!this.enabled) return 0;
        return this.#views.get(key(acc, jid))?.attention ?? 0;
    }

    // -- the Megolm offer --

    /**
     * A Megolm event came into this chat while its OMEMO is on: who sent it
     * ('' when not said: the offer kept from before a restart), or null with
     * no offer -- none, put away here, the chat Megolm already, or Megolm off.
     * Reads `matrix state` once behind it.
     */
    offer(acc: string, jid: string): { sender: string } | null {
        if (!this.enabled || !acc || !jid) return null;
        this.peek(acc, jid);
        const k = key(acc, jid);
        const sender = this.#offers.get(k);
        if (sender === undefined || this.#encrypted.get(k)) return null;
        if (offersClosed().includes(`${acc} ${roomOf(jid)}`)) return null;
        return { sender };
    }

    /** The offer put away on this device; it stays away. */
    closeOffer(acc: string, jid: string): void {
        const all = offersClosed();
        const id = `${acc} ${roomOf(jid)}`;
        if (!all.includes(id)) localSetJson(MEGOLM_OFFER_CLOSED_KEY, [...all, id]);
        this.changed();
    }

    // -- unreadable messages --

    /** Why the chat's last unreadable message could not be read, if libtacky said. */
    failure(acc: string, jid: string): MatrixFailure | null {
        if (!this.enabled) return null;
        return this.#failures.get(key(acc, jid)) ?? null;
    }

    /** Ask our own devices again for the missing keys (`matrix request_keys`). */
    async requestKeys(acc: string, jid: string): Promise<void> {
        await this.#store.api.matrixRequestKeys(acc, roomOf(jid));
    }

    // -- own keys --

    /** This device's Matrix identity, asked once; null until it answers (or when it cannot). */
    ownKeys(acc: string): MatrixOwnKeys | null {
        if (!this.enabled) return null;
        if (this.#own.has(acc)) return this.#own.get(acc) ?? null;
        this.#own.set(acc, null);
        try {
            this.#store.api.matrixOwnKeys(acc).then(
                (k) => {
                    this.#own.set(acc, k);
                    const st = ownCrossSigning(k);
                    if (st) this.#xsign.set(acc, st);
                    this.changed();
                },
                () => this.#own.delete(acc),
            );
        } catch {
            this.#own.delete(acc);
        }
        return null;
    }

    /**
     * This device's cross-signing (own_keys' `cross_signing`, then each
     * <CrossSigning>); '' while not said or with Megolm off. `unavailable`
     * is when the app offers the reset (resetCrossSigning), on a press only.
     */
    crossSigning(acc: string): CrossSigning {
        if (!this.enabled) return '';
        this.ownKeys(acc);
        return this.#xsign.get(acc) ?? '';
    }

    /** Whether a reset is under way for the account (its button waits). */
    resetting(acc: string): boolean {
        return this.#resetting.has(acc);
    }

    /**
     * New cross-signing keys for the account, after the user pressed the
     * reset and confirmed (`matrix reset_cross_signing`): the way out for a
     * device whose cross-signing is `unavailable` (the account has keys and
     * no device of it gave their seeds here), which never cross-signs
     * otherwise. Everyone who verified the user sees them unverified until
     * they verify again. Nothing calls it but the button. Resolves false when
     * the user said no, it failed, or one is already under way.
     */
    async resetCrossSigning(acc: string): Promise<boolean> {
        if (this.#resetting.has(acc)) return false;
        const ok = await this.#store.ui.confirm({
            title: t('Reset Matrix encryption keys?'),
            text: t('Everyone who verified you sees you unverified again.'),
            confirm: t('Reset'),
            danger: true,
            safeFocus: true,
        });
        if (!ok || this.#resetting.has(acc)) return false;
        this.#resetting.add(acc);
        this.changed();
        try {
            await this.#store.api.matrixResetCrossSigning(acc);
        } catch (err) {
            this.#store.ui.toast(t('Could not reset the encryption keys: {reason}', { reason: reason(err) }), 5000);
            return false;
        } finally {
            this.#resetting.delete(acc);
            this.changed();
        }
        this.#own.delete(acc);
        this.ownKeys(acc);
        this.changed();
        return true;
    }

    // -- emoji verification --

    #onSas(acc: string, a: Record<string, JsonValue>): void {
        const txn = wireStr(a.txn);
        // Switched off: a request asked of us is not taken in (it expires on its own).
        if (!txn || !this.enabled) return;
        const was = this.#sas.get(txn);
        const next = sasFrom(acc, a, was?.ours ?? false);
        // A request asked of us that the user ignored stays away; a later
        // stage of it (they started from another of our devices) too.
        if (!was && this.#ignored.has(txn)) return;
        // One that ends now is the newest ended: the sheet, with nothing
        // under way, shows it rather than an older end.
        const ended = (st: string) => st === 'done' || st === 'cancelled';
        if (was && ended(next.stage) && !ended(was.stage)) this.#sas.delete(txn);
        this.#sas.set(txn, { ...next, matched: (was?.matched ?? false) && next.stage !== 'cancelled', device: next.device || was?.device || '' });
        if (next.stage === 'done') this.#rereadAbout(acc, next.mxid);
        this.changed();
    }

    #rereadAbout(acc: string, mxid: string): void {
        for (const [k, v] of this.#views) if (k.startsWith(`${acc}\n`) && v.members.some((m) => m.mxid === mxid)) this.#read(acc, k.slice(acc.length + 1));
    }

    /**
     * The verification the sheet shows: the newest one under way, else the
     * newest just ended and not put away. One that ended never hides one
     * under way (a request asked of us behind an older one's cancel, which
     * the user closed thinking it the new one: the asker then waited).
     */
    get sas(): MatrixSasView | null {
        if (!this.enabled) return null;
        const all = [...this.#sas.values()];
        const open = all.filter((s) => s.stage !== 'done' && s.stage !== 'cancelled');
        const from = open.length ? open : all;
        return from.length ? from[from.length - 1]! : null;
    }

    /** Every verification held, oldest first. */
    get verifications(): MatrixSasView[] {
        if (!this.enabled) return [];
        return [...this.#sas.values()];
    }

    /** Start an emoji verification with a user (in the DM) or one device of theirs. */
    async verify(acc: string, mxid: string, device = ''): Promise<MatrixSasView> {
        const reply = await this.#store.api.matrixVerifyUser(acc, mxid, device);
        const view = sasFrom(acc, reply as MatrixSas, true);
        const txn = view.txn || `local-${mxid}-${device}`;
        // A <Sas> may have come ahead of the reply: it keeps its later stage.
        const ahead = this.#sas.get(txn);
        this.#sas.delete(txn);
        this.#sas.set(txn, ahead ? { ...ahead, ours: true } : { ...view, txn, mxid: view.mxid || mxid, device: view.device || device });
        this.changed();
        return this.#sas.get(txn)!;
    }

    /** `verify` from a button: a refusal is said. */
    startVerify(acc: string, mxid: string, device = ''): void {
        this.verify(acc, mxid, device).catch((err: unknown) => this.#store.ui.toast(t('Could not start the verification: {reason}', { reason: reason(err) }), 5000));
    }

    /** The user's answer: accept a request, the emoji match or not, or cancel. */
    async answer(txn: string, answer: 'accept' | 'match' | 'mismatch' | 'cancel'): Promise<void> {
        const s = this.#sas.get(txn);
        if (!s) return;
        if (answer === 'match') this.#sas.set(txn, { ...s, matched: true });
        if (answer === 'accept') this.#sas.set(txn, { ...s, stage: 'ready' });
        this.changed();
        try {
            await this.#store.api.matrixSas(s.acc, txn, answer);
        } catch (err) {
            if (answer === 'match') this.#sas.set(txn, { ...s, matched: false });
            this.#store.ui.toast(t('Could not answer the verification: {reason}', { reason: reason(err) }), 5000);
            this.changed();
            return;
        }
        if (answer === 'cancel' || answer === 'mismatch') {
            const now = this.#sas.get(txn);
            if (now && now.stage !== 'cancelled') this.#sas.set(txn, { ...now, stage: 'cancelled', reason: answer === 'mismatch' ? 'm.mismatched_sas' : 'm.user' });
            this.changed();
        }
    }

    /**
     * Decline a request asked of us (Ignore), or close an ended one. A
     * declined request is cancelled (m.user), as Element's Ignore does, so
     * the asker's app stops waiting: until 0.9.2 nothing was sent and the
     * asker waited out the request's ten minutes. It is not shown again.
     */
    dismiss(txn: string): void {
        const s = this.#sas.get(txn);
        if (!s) return;
        if (!s.ours && s.stage === 'requested') {
            this.#ignored.add(txn);
            // Already over at libtacky (ended meanwhile): nothing to tell.
            this.#store.api.matrixSas(s.acc, txn, 'cancel').catch(() => undefined);
        }
        this.#sas.delete(txn);
        this.changed();
    }

}

export function matrixChats(store: Store): MatrixChats {
    return store.feature('matrix', (s) => new MatrixChats(s));
}

// A <Sas> asked of us before any view looked is not lost.
onStoreOpen((store) => void matrixChats(store));
