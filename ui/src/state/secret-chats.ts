import type { Args, JsonValue } from '../protocol/frames.js';
import type { ChatEntry } from '../protocol/model.js';
import { Observable } from './observable.js';
import type { Store } from './store.js';
import { t } from '../i18n/index.js';

/*
 * Secret chats (GROUPCALLS.md §4): an OTRv3 session with one of a contact's
 * resources, which Tacky's `otr` module surfaces as a chat-list entry of
 * `kind secret` whose JID is the peer's *full* JID. This controller holds
 * what the module says about each such JID -- the session's state, the
 * peer's fingerprint and whether it is verified, the SMP exchange under way,
 * the peer having ended it -- and the pure rules the header, the row and the
 * composer draw from.
 *
 * Every write is a request on module `otr` (`start`, `end`, `forget`,
 * `verify`, `smp_start`, `smp_answer`, `smp_abort`); the outcome arrives as an
 * event (`<State>`, `<SmpRequest>`, `<SmpResult>`, `<Ended>`, `<Error>`) and
 * is applied there, not at the call. `<State>` is pullable: opening a secret
 * chat asks `otr state` once per session, and the chat-list row's
 * `otr_state`/`otr_trust` stand in until it answers.
 */

/** The session's state as the module words it (§4.3). */
export type OtrState = 'plaintext' | 'awaiting' | 'encrypted' | 'finished';

export type OtrTrust = 'untrusted' | 'verified';

export interface SecretChatState {
    state: OtrState;
    /** The peer's long-term key, 40 hex; "" until the AKE has run. */
    fingerprint: string;
    /**
     * The same key as the seven SAS emoji the calls use, one string,
     * space-separated (`otr <State>` -emoji, 2026-09-28); "" until the AKE
     * has run. What the strip shows beside "Encrypted (OTRv3)".
     */
    emoji: string;
    trust: OtrTrust;
    /** The secure session id, when `otr state` gave one. */
    ssid: string;
    /** Whether the module has answered `otr state` or emitted `<State>` for this JID. */
    known: boolean;
}

/** Where a Socialist Millionaires' exchange with one peer stands. */
export type SmpPhase =
    | { kind: 'idle' }
    /** The peer asked; `question` is "" for a shared secret. */
    | { kind: 'asked'; question: string }
    /** We started, or answered, and the protocol is running. */
    | { kind: 'running'; question: string; initiator: boolean }
    | { kind: 'result'; result: SmpResult };

export type SmpResult = 'succeeded' | 'failed' | 'aborted';

/** The last thing that happened to the session that is not a state: the peer ending it, or an error. */
export interface SecretChatNotice {
    kind: 'ended' | 'error';
    text: string;
}

const UNKNOWN: SecretChatState = { state: 'plaintext', fingerprint: '', emoji: '', trust: 'untrusted', ssid: '', known: false };

const STATES: readonly string[] = ['plaintext', 'awaiting', 'encrypted', 'finished'];
const RESULTS: readonly string[] = ['succeeded', 'failed', 'aborted'];

// -- pure rules ----------------------------------------------------------

export function isSecretChat(chat: Pick<ChatEntry, 'kind'> | null | undefined): boolean {
    return chat?.kind === 'secret';
}

/** The resource of a full JID, "" for a bare one. */
export function resourceOf(jid: string): string {
    const i = jid.indexOf('/');
    return i < 0 ? '' : jid.slice(i + 1);
}

/** The bare half of a full JID. */
export function bareOf(jid: string): string {
    const i = jid.indexOf('/');
    return i < 0 ? jid : jid.slice(0, i);
}

/** `otr <State>`'s args, or a chat-list row's `otr_*` columns, as a state. */
export function decodeState(args: Args | Record<string, unknown>, known = true): SecretChatState {
    const raw = String(args.state ?? args.otr_state ?? 'plaintext');
    const state = (STATES.includes(raw) ? raw : 'plaintext') as OtrState;
    const trust = String(args.trust ?? args.otr_trust ?? '') === 'verified' ? 'verified' : 'untrusted';
    return {
        state,
        fingerprint: String(args.fingerprint ?? ''),
        emoji: String(args.emoji ?? ''),
        trust,
        ssid: String(args.ssid ?? ''),
        known,
    };
}

/** What the row and the header call each state. */
export function stateLabel(s: SecretChatState): string {
    switch (s.state) {
        case 'awaiting':
            return t('Waiting for the other side');
        case 'encrypted':
            return s.trust === 'verified' ? t('Encrypted, verified') : t('Encrypted, not verified');
        case 'finished':
            return t('Ended');
        default:
            return t('Not encrypted');
    }
}

/**
 * The strip's line once encrypted: the protocol and the peer's key as its
 * seven emoji -- "Encrypted (OTRv3) · 🐶 🐱 🦁 🐎 🦄 🐷 🐘" -- the emoji left
 * out while the module gave none.
 */
export function encryptedLabel(s: Pick<SecretChatState, 'emoji'>): string {
    const head = t('Encrypted (OTRv3)');
    return s.emoji ? `${head} · ${s.emoji}` : head;
}

/** The verdict beside the emoji: the key was compared, or not yet. */
export function trustLabel(trust: OtrTrust): string {
    return trust === 'verified' ? t('Verified') : t('Not verified');
}

/** The colour a state takes: the row's name and the header's line share it. */
export type StateTone = 'awaiting' | 'encrypted' | 'verified' | 'finished' | 'plain';

export function stateTone(s: SecretChatState): StateTone {
    switch (s.state) {
        case 'awaiting':
            return 'awaiting';
        case 'encrypted':
            return s.trust === 'verified' ? 'verified' : 'encrypted';
        case 'finished':
            return 'finished';
        default:
            return 'plain';
    }
}

/** The chat-list row's tone, from its `otr_state`/`otr_trust` columns. */
export function rowTone(row: Pick<ChatEntry, 'otr_state' | 'otr_trust'>): StateTone {
    return stateTone(decodeState(row as Record<string, unknown>, false));
}

export interface ComposerRule {
    disabled: boolean;
    /** Why, in the composer's placeholder; "" when it may send. */
    reason: string;
}

/**
 * Whether the composer of a secret chat may send (§4.5): only while the
 * session is `encrypted`. Before the AKE finishes a message would have to go
 * in the clear, and after `finished` the peer has thrown its keys away. A
 * chat that is not secret is never gated here.
 */
export function composerRule(chat: Pick<ChatEntry, 'kind' | 'jid'> | null | undefined, s: SecretChatState): ComposerRule {
    if (!isSecretChat(chat)) return { disabled: false, reason: '' };
    const who = resourceOf(chat!.jid) || t('the other side');
    switch (s.state) {
        case 'encrypted':
            return { disabled: false, reason: '' };
        case 'awaiting':
            return { disabled: true, reason: t('Waiting for {who} to accept the secret chat…', { who }) };
        case 'finished':
            return { disabled: true, reason: t('This secret chat has ended. Start a new one, or forget it.') };
        default:
            return { disabled: true, reason: t('The secret chat is not established yet.') };
    }
}

/** A key in the five groups of eight OTR fingerprints are read in. */
export function fingerprintGroups(hex: string): string[] {
    const clean = (hex || '').replace(/\s+/g, '');
    const out: string[] = [];
    for (let i = 0; i < clean.length; i += 8) out.push(clean.slice(i, i + 8));
    return out;
}

/** The words for an SMP outcome, from our side. */
export function smpResultText(result: SmpResult, who: string): string {
    switch (result) {
        case 'succeeded':
            return t('{who} is who they say they are. Their fingerprint is now verified.', { who });
        case 'failed':
            return t('The answers did not match. {who} may not be who you think, or one of you mistyped.', { who });
        default:
            return t('The verification was cancelled.');
    }
}

// -- the controller ------------------------------------------------------

export class SecretChats extends Observable {
    #store: Store;
    #states = new Map<string, SecretChatState>();
    #smp = new Map<string, SmpPhase>();
    #notices = new Map<string, SecretChatNotice>();
    /** JIDs whose `otr state` has been asked this session. */
    #pulled = new Set<string>();
    /** Own fingerprints by account, read on first use. */
    #own = new Map<string, string>();
    #ownAsked = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
        store.backend.on('otr', 'State', (args) => {
            const k = this.#key(args);
            if (!k) return;
            this.#states.set(k, decodeState(args));
            // A new session with the same resource starts clean.
            if (args.state === 'awaiting' || args.state === 'encrypted') this.#notices.delete(k);
            this.changed();
        });
        store.backend.on('otr', 'SmpRequest', (args) => {
            const k = this.#key(args);
            if (!k) return;
            this.#smp.set(k, { kind: 'asked', question: String(args.question ?? '') });
            this.changed();
        });
        store.backend.on('otr', 'SmpResult', (args) => {
            const k = this.#key(args);
            if (!k) return;
            const raw = String(args.result ?? 'aborted');
            const result = (RESULTS.includes(raw) ? raw : 'aborted') as SmpResult;
            this.#smp.set(k, { kind: 'result', result });
            // Success is what sets `verified` in the module; say so at once
            // rather than waiting for the `<State>` that follows.
            if (result === 'succeeded') {
                const s = this.#states.get(k) ?? UNKNOWN;
                this.#states.set(k, { ...s, trust: 'verified' });
            }
            this.changed();
        });
        store.backend.on('otr', 'Ended', (args) => {
            const k = this.#key(args);
            if (!k) return;
            const s = this.#states.get(k) ?? UNKNOWN;
            this.#states.set(k, { ...s, state: 'finished', known: true });
            const by = String(args.by ?? 'peer');
            if (by === 'peer') {
                this.#notices.set(k, { kind: 'ended', text: t('{who} ended the secret chat.', { who: resourceOf(k) || t('The other side') }) });
            }
            // An exchange cannot outlive its session.
            this.#smp.delete(k);
            this.changed();
        });
        store.backend.on('otr', 'Error', (args) => {
            const k = this.#key(args);
            if (!k) return;
            this.#notices.set(k, { kind: 'error', text: String(args.text ?? t('Secret chat error')) });
            this.changed();
        });
        // The module's sessions die with the connection: whatever was known
        // is asked again when the chat is next looked at.
        store.onConnected((acc) => {
            for (const k of [...this.#pulled]) if (k.startsWith(`${acc}\n`)) this.#pulled.delete(k);
            this.#own.delete(acc);
            this.#ownAsked.delete(acc);
            this.changed();
        });
    }

    #key(args: Args): string {
        const jid = String(args.jid ?? '');
        if (!jid) return '';
        const acc = String(args.acc ?? this.#store.state.activeAccount);
        return `${acc}\n${jid}`;
    }

    /**
     * The session's state, the chat-list row standing in until the module
     * has spoken. Reading a secret chat's state also pulls it once per
     * session (`open`).
     */
    stateOf(acc: string, jid: string, row?: ChatEntry | null): SecretChatState {
        const s = this.#states.get(`${acc}\n${jid}`);
        if (s) return s;
        if (row && isSecretChat(row)) return decodeState(row as unknown as Record<string, unknown>, false);
        return UNKNOWN;
    }

    smpOf(acc: string, jid: string): SmpPhase {
        return this.#smp.get(`${acc}\n${jid}`) ?? { kind: 'idle' };
    }

    noticeOf(acc: string, jid: string): SecretChatNotice | null {
        return this.#notices.get(`${acc}\n${jid}`) ?? null;
    }

    dismissNotice(acc: string, jid: string): void {
        if (this.#notices.delete(`${acc}\n${jid}`)) this.changed();
    }

    /** Leave the SMP dialog's result behind. */
    clearSmp(acc: string, jid: string): void {
        if (this.#smp.delete(`${acc}\n${jid}`)) this.changed();
    }

    /** This account's own fingerprint, "" until read; asked once per session. */
    ownFingerprint(acc: string): string {
        if (acc && !this.#ownAsked.has(acc)) {
            this.#ownAsked.add(acc);
            this.#request('fingerprint', { acc }).then(
                (fp) => {
                    this.#own.set(acc, typeof fp === 'string' ? fp : '');
                    this.changed();
                },
                () => this.#ownAsked.delete(acc),
            );
        }
        return this.#own.get(acc) ?? '';
    }

    /** A secret chat was opened: pull `<State>` if this session has not yet. */
    open(acc: string, jid: string): void {
        const k = `${acc}\n${jid}`;
        if (!acc || !jid || this.#pulled.has(k)) return;
        this.#pulled.add(k);
        this.#request('state', { acc, jid }).then(
            (raw) => {
                if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
                    this.#states.set(k, decodeState(raw as Record<string, JsonValue>));
                    this.changed();
                }
            },
            // Asked again next time: a refusal now may be a session not yet up.
            () => this.#pulled.delete(k),
        );
    }

    /** The peer's online full JIDs, for "start with…". */
    resources(acc: string, bare: string): Promise<string[]> {
        return this.#request('resources', { acc, jid: bare }).then((raw) =>
            Array.isArray(raw) ? raw.map((r) => String(r)).filter((r) => r.includes('/')) : [],
        );
    }

    /** `otr start`: the entry appears as a `chatlist <Item>`, the state as `<State>`. */
    start(acc: string, jid: string): Promise<void> {
        return this.#request('start', { acc, jid }).then(() => undefined);
    }

    end(acc: string, jid: string): Promise<void> {
        return this.#request('end', { acc, jid }).then(() => undefined);
    }

    forget(acc: string, jid: string): Promise<void> {
        const k = `${acc}\n${jid}`;
        return this.#request('forget', { acc, jid }).then(() => {
            this.#states.delete(k);
            this.#smp.delete(k);
            this.#notices.delete(k);
            this.#pulled.delete(k);
            this.changed();
        });
    }

    /** The manual switch on the fingerprints sheet; `<State>` confirms it. */
    verify(acc: string, jid: string, on: boolean): Promise<void> {
        const k = `${acc}\n${jid}`;
        const s = this.#states.get(k) ?? UNKNOWN;
        this.#states.set(k, { ...s, trust: on ? 'verified' : 'untrusted' });
        this.changed();
        return this.#request('verify', { acc, jid, value: on ? 1 : 0 }).then(
            () => undefined,
            (err) => {
                this.#states.set(k, s);
                this.changed();
                throw err;
            },
        );
    }

    smpStart(acc: string, jid: string, secret: string, question = ''): Promise<void> {
        const k = `${acc}\n${jid}`;
        const args: Args = { acc, jid, secret };
        if (question) args.question = question;
        this.#smp.set(k, { kind: 'running', question, initiator: true });
        this.changed();
        return this.#request('smp_start', args).then(
            () => undefined,
            (err) => {
                this.#smp.delete(k);
                this.changed();
                throw err;
            },
        );
    }

    smpAnswer(acc: string, jid: string, secret: string): Promise<void> {
        const k = `${acc}\n${jid}`;
        const was = this.#smp.get(k);
        const question = was?.kind === 'asked' ? was.question : '';
        this.#smp.set(k, { kind: 'running', question, initiator: false });
        this.changed();
        return this.#request('smp_answer', { acc, jid, secret }).then(
            () => undefined,
            (err) => {
                if (was) this.#smp.set(k, was);
                else this.#smp.delete(k);
                this.changed();
                throw err;
            },
        );
    }

    smpAbort(acc: string, jid: string): Promise<void> {
        const k = `${acc}\n${jid}`;
        this.#smp.set(k, { kind: 'result', result: 'aborted' });
        this.changed();
        return this.#request('smp_abort', { acc, jid }).then(() => undefined);
    }

    #request(method: string, args: Args): Promise<JsonValue> {
        return this.#store.backend.request<JsonValue>('otr', method, args);
    }
}

/** The store's one `SecretChats`. */
export function secretChats(store: Store): SecretChats {
    return store.feature('secret-chats', (s) => new SecretChats(s));
}
