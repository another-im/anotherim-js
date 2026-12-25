import type { JsonValue } from '../protocol/frames.js';
import type { OtrSmpPhase, OtrState, OtrStateReply, OtrTrust } from '../protocol/generated/api.js';
import { t } from '../i18n/index.js';
import { onStoreOpen, type Store } from './store.js';
import { reason, refusedAs } from './reason.js';
import { bareJid, secretRow } from './secret-chat.js';
import { wireBool, wireStr } from '../protocol/coerce.js';
import { Observable } from './observable.js';
import { accChatKey, dropAccount, onAccountRemoved } from './per-account.js';
import { buildProtocols } from './build-protocols.js';

/** A secret chat's session as the page knows it: `otr state`, kept by `otr <State>`. */
export interface SecretSession {
    state: OtrState;
    trust: OtrTrust;
    /** The peer's fingerprint, 40 hex in five groups; '' while none is known. */
    fingerprint: string;
    /** The session id, 16 hex, while encrypted. */
    ssid: string;
    /** Which half of the ssid OTR clients show bold: `first`, `second` or ''. */
    ssidBold: string;
    /** On `finished`: `peer` or `us`. */
    by: string;
    /** The peer's fingerprint as the seven SAS emoji the calls use; '' while none is known. */
    emoji: string;
    /**
     * A key exchange brought another fingerprint than the chat had: every
     * send is held (its row failed, `otr_fingerprint_changed`) until the
     * user has seen the new one -- `verify` with it, either way, or an SMP
     * success.
     */
    fingerprintChanged: boolean;
}

/**
 * Where an SMP verification stands for a chat: `idle` before one, else the
 * last `otr <Smp>` phase. `mine` says who started it (an answer we gave
 * counts as theirs); `question` is the peer's, on `asked`.
 */
export interface SmpRun {
    phase: OtrSmpPhase | 'idle';
    question: string;
    mine: boolean;
}

const IDLE: SmpRun = { phase: 'idle', question: '', mine: false };

/**
 * Secret chats' sessions and verbs (libtacky's module `otr`; the wire
 * API is the schema's, `protocol/generated/api.ts` `OtrWire`).
 *
 * The rows are the chat list's (`kind` `secret`, `state/secret-chat.ts`);
 * what is kept here is what a row does not carry: the fingerprint, the
 * session id, who ended it, the SMP run and the last OTR error, from
 * `otr <State>`, `<Smp>` and `<Error>`. A row's own `otr_state` and
 * `otr_trust` stand in until the first `otr state` answer, which is asked
 * once per chat the first time a view wants it.
 *
 * Nothing is ever answered on the user's behalf: a contact's request
 * (`otr <Request>`) leaves a pending row the user accepts or declines, and
 * an SMP question waits for the user's answer.
 */
export class SecretChats extends Observable {
    #store: Store;
    #sessions = new Map<string, SecretSession>();
    #smp = new Map<string, SmpRun>();
    #errors = new Map<string, string>();
    #asked = new Set<string>();
    #ours = new Map<string, Promise<string>>();

    constructor(store: Store) {
        super();
        this.#store = store;
        buildProtocols(store).subscribe(() => this.changed());
        onAccountRemoved(store.backend, (acc) => {
            if (dropAccount(acc, this.#sessions, this.#smp, this.#errors, this.#asked, this.#ours)) this.changed();
        });
        const on = (name: string, fn: (args: Record<string, JsonValue>) => void) => {
            for (const n of [name, `<${name}>`]) store.backend.on('otr', n, fn);
        };
        on('State', (args) => {
            const acc = wireStr(args.acc);
            const jid = wireStr(args.jid);
            if (!acc || !jid) return;
            this.#sessions.set(accChatKey(acc, jid), sessionOf(args));
            this.#asked.add(accChatKey(acc, jid));
            // A session that ended or began again has no run of SMP left.
            const state = wireStr(args.state);
            if (state !== 'encrypted') this.#smp.delete(accChatKey(acc, jid));
            if (state === 'encrypted') {
                this.#errors.delete(accChatKey(acc, jid));
                this.#syncSmp(accChatKey(acc, jid), args);
            }
            this.changed();
        });
        on('Smp', (args) => {
            const acc = wireStr(args.acc);
            const jid = wireStr(args.jid);
            if (!acc || !jid) return;
            const k = accChatKey(acc, jid);
            const phase = wireStr(args.phase) as OtrSmpPhase;
            const was = this.#smp.get(k) ?? IDLE;
            this.#smp.set(k, {
                phase,
                question: phase === 'asked' ? wireStr(args.question) : was.question,
                mine: phase === 'asked' ? false : was.mine,
            });
            this.changed();
        });
        on('Error', (args) => {
            const acc = wireStr(args.acc);
            const jid = wireStr(args.jid);
            if (!acc || !jid) return;
            this.#errors.set(accChatKey(acc, jid), wireStr(args.text));
            this.changed();
        });
        // A request is a pending row in the list; the event only says it
        // came, so the view in front draws it now rather than on the row.
        on('Request', () => this.changed());
        // A secret chat gone (declined, wiped, here or by the backend) takes
        // its pane with it: no other row stands in for its full JID.
        store.backend.on('chatlist', 'Remove', (args) => {
            const acc = wireStr(args.acc);
            const jid = wireStr(args.jid);
            const k = accChatKey(acc, jid);
            if (!this.#asked.has(k) && !secretRow(store.state.chats, acc, jid)) return;
            this.#sessions.delete(k);
            this.#smp.delete(k);
            this.#errors.delete(k);
            this.#asked.delete(k);
            const s = store.state;
            if (s.openChat === jid && s.activeAccount === acc) store.closeChat();
            this.changed();
        });
    }

    /**
     * The chat's session: what `otr <State>` last said, else the row's own
     * state and trust, asked of the backend once in the background.
     */
    session(acc: string, jid: string): SecretSession {
        const k = accChatKey(acc, jid);
        const known = this.#sessions.get(k);
        if (known) return known;
        const row = secretRow(this.#store.state.chats, acc, jid);
        if (!this.#asked.has(k) && acc && jid && !buildProtocols(this.#store).lacks('otr')) {
            this.#asked.add(k);
            this.#store.api.wire.otr.state<OtrStateReply>({ acc, jid }).then(
                (r) => {
                    if (!r || this.#sessions.has(k)) return;
                    const args = r as unknown as Record<string, JsonValue>;
                    this.#sessions.set(k, sessionOf(args));
                    if (args.state === 'encrypted') this.#syncSmp(k, args);
                    this.changed();
                },
                () => this.#asked.delete(k),
            );
        }
        return {
            state: row?.otr_state ?? 'plaintext',
            trust: row?.otr_trust ?? 'untrusted',
            fingerprint: '',
            ssid: '',
            ssidBold: '',
            by: '',
            emoji: '',
            fingerprintChanged: row?.otr_fingerprint_changed === true,
        };
    }

    smp(acc: string, jid: string): SmpRun {
        return this.#smp.get(accChatKey(acc, jid)) ?? IDLE;
    }

    /** The last OTR error in the chat, '' for none; gone once it is encrypted again. */
    error(acc: string, jid: string): string {
        return this.#errors.get(accChatKey(acc, jid)) ?? '';
    }

    dismissError(acc: string, jid: string): void {
        if (this.#errors.delete(accChatKey(acc, jid))) this.changed();
    }

    /** Our own OTR fingerprint for the account, asked once. */
    ours(acc: string): Promise<string> {
        let p = this.#ours.get(acc);
        if (!p) {
            p = this.#store.api.wire.otr.fingerprint<string>({ acc }).then((v) => String(v ?? ''));
            p.catch(() => this.#ours.delete(acc));
            this.#ours.set(acc, p);
        }
        return p;
    }

    /** The contact's devices online now, most available first (full JIDs). */
    async devices(acc: string, contact: string): Promise<string[]> {
        const list = await this.#store.api.wire.otr.resources<string[]>({ acc, jid: bareJid(contact) });
        return Array.isArray(list) ? list.map(String) : [];
    }

    /**
     * Start a secret chat with a device (a full JID) or with the contact's
     * most available one (a bare JID), and open it. The chat's JID, or ''
     * after the refusal was said in a toast.
     */
    async start(acc: string, jid: string): Promise<string> {
        try {
            const full = String((await this.#store.api.wire.otr.start<string>({ acc, jid })) ?? '') || jid;
            this.#smp.delete(accChatKey(acc, full));
            this.#errors.delete(accChatKey(acc, full));
            await this.#store.openChat(full, acc);
            return full;
        } catch (err) {
            this.#store.ui.toast(refusal(err), 5000);
            return '';
        }
    }

    /** Accept a contact's request: the key exchange they offered is answered. */
    accept(acc: string, jid: string): void {
        this.#run(this.#store.api.wire.otr.accept({ acc, jid }));
    }

    /** Decline a request: nothing goes to the peer, and its row goes (`<Remove>`). */
    decline(acc: string, jid: string): void {
        this.#leaveIfOpen(acc, jid);
        this.#run(this.#store.api.wire.otr.decline({ acc, jid }));
    }

    /** End the session; the chat and its history stay, finished. */
    end(acc: string, jid: string): void {
        this.#run(this.#store.api.wire.otr.end({ acc, jid }));
    }

    /** End and wipe: the session ends and the chat with every message is deleted from this device. */
    forget(acc: string, jid: string): void {
        this.#leaveIfOpen(acc, jid);
        this.#run(this.#store.api.wire.otr.forget({ acc, jid }));
    }

    /**
     * Mark the peer's fingerprint the user compared as verified by that
     * comparison (or take it back). The fingerprint is the one the user was
     * shown: libtacky refuses it (FINGERPRINT_MISMATCH) when a key exchange
     * brought another meanwhile, so another key is never marked. Either
     * value releases a chat held by a changed fingerprint.
     */
    verify(acc: string, jid: string, fingerprint: string, on: boolean): void {
        this.#run(this.#store.api.wire.otr.verify({ acc, jid, fingerprint, value: on ? 1 : 0 }));
    }

    /** Start an SMP verification with a secret both should know, and an optional question for the peer. */
    smpStart(acc: string, jid: string, secret: string, question = ''): void {
        this.#smp.set(accChatKey(acc, jid), { phase: 'progress', question: '', mine: true });
        this.changed();
        this.#run(this.#store.api.wire.otr.smp_start({ acc, jid, secret, ...(question ? { question } : {}) }), () => {
            this.#smp.delete(accChatKey(acc, jid));
            this.changed();
        });
    }

    /** Answer the peer's SMP question with the secret. */
    smpRespond(acc: string, jid: string, secret: string): void {
        const k = accChatKey(acc, jid);
        const was = this.#smp.get(k) ?? IDLE;
        this.#smp.set(k, { phase: 'progress', question: was.question, mine: false });
        this.changed();
        // Refused: the question stands again, to be answered.
        this.#run(this.#store.api.wire.otr.smp_respond({ acc, jid, secret }), () => {
            if (this.#smp.get(k)?.phase !== 'progress') return;
            this.#smp.set(k, was);
            this.changed();
        });
    }

    /** Give up the SMP run under way. */
    smpAbort(acc: string, jid: string): void {
        this.#run(this.#store.api.wire.otr.smp_abort({ acc, jid }));
    }

    /** Forget a finished run, so the dialog starts over. */
    smpReset(acc: string, jid: string): void {
        if (this.#smp.delete(accChatKey(acc, jid))) this.changed();
    }

    /**
     * Where SMP stands as `otr state` and <State> say it (`smp` none, asked
     * or running, and the peer's `smp_question`), for a
     * page that missed the <Smp> itself -- opened after the peer asked, say.
     * A result already shown (succeeded, failed, aborted) stays until the
     * user closes it; nothing under way any more is forgotten.
     */
    #syncSmp(k: string, args: Record<string, JsonValue>): void {
        if (args.smp === undefined) return;
        const smp = wireStr(args.smp);
        const was = this.#smp.get(k);
        if (smp === 'asked') {
            if (was?.phase !== 'asked') this.#smp.set(k, { phase: 'asked', question: wireStr(args.smp_question), mine: false });
        } else if (smp === 'running') {
            if (!was || was.phase === 'idle' || was.phase === 'asked') this.#smp.set(k, { phase: 'progress', question: was?.question ?? '', mine: was?.mine ?? false });
        } else if (was && (was.phase === 'asked' || was.phase === 'progress')) {
            this.#smp.delete(k);
        }
    }

    #leaveIfOpen(acc: string, jid: string): void {
        const s = this.#store.state;
        if (s.openChat === jid && s.activeAccount === acc) this.#store.closeChat();
    }

    #run(work: Promise<unknown>, failed?: () => void): void {
        work.catch((err: unknown) => {
            failed?.();
            this.#store.ui.toast(refusal(err), 5000);
        });
    }

}

/** The store's one `SecretChats`. */
export function secretChats(store: Store): SecretChats {
    return store.feature('otr', (s) => new SecretChats(s));
}

/** An `otr` refusal in the interface's words (`otr start`'s reasons, NOT_ENCRYPTED, NO_REQUEST), else the backend's own. */
export function refusal(err: unknown): string {
    const is = (code: RegExp, text: RegExp) => refusedAs(err, { code, text });
    if (is(/^OTR REFUSED offline$/, /\boffline\b/i)) return t('No device of theirs is online. A secret chat needs one.');
    if (is(/^OTR REFUSED stranger$/, /\bstranger\b/i)) return t('A secret chat is only for your contacts.');
    if (is(/^OTR REFUSED disabled$/, /\bdisabled\b/i)) return t('Secret chats are turned off on this device.');
    if (is(/^OTR REFUSED self$/, /\bself\b/i)) return t('You cannot start a secret chat with yourself.');
    if (is(/^OTR REFUSED muc$/, /\bmuc\b/i)) return t('A room cannot have a secret chat.');
    if (is(/^OTR NOT_ENCRYPTED$/, /NOT_ENCRYPTED/)) return t('The secret chat is not encrypted yet.');
    if (is(/^OTR NO_REQUEST$/, /NO_REQUEST/)) return t('That request is no longer there.');
    if (is(/^OTR NO_SMP$/, /NO_SMP/)) return t('Nothing is waiting for an answer.');
    if (is(/^OTR NO_FINGERPRINT$/, /NO_FINGERPRINT/)) return t('No fingerprint yet: the secret chat has not been set up.');
    if (is(/^OTR FINGERPRINT_MISMATCH$/, /FINGERPRINT_MISMATCH/)) return t('Their key changed while you were comparing. Compare the new one.');
    if (is(/^OTR FINGERPRINT_CHANGED$/, /FINGERPRINT_CHANGED/)) return t('Their key changed. Look at the new one before you write.');
    if (is(/^TACKY NOT_IMPLEMENTED$/, /not implemented/i)) return t('Secret chats are not available in this version.');
    return reason(err);
}

function sessionOf(args: Record<string, JsonValue>): SecretSession {
    return {
        state: (wireStr(args.state) || 'plaintext') as OtrState,
        trust: (wireStr(args.trust) || 'untrusted') as OtrTrust,
        fingerprint: wireStr(args.fingerprint),
        ssid: wireStr(args.ssid),
        ssidBold: wireStr(args.ssid_bold),
        by: wireStr(args.by),
        emoji: wireStr(args.emoji),
        fingerprintChanged: wireBool(args.fingerprint_changed),
    };
}

// Listening from the start, so a request or an SMP question that comes
// before any secret chat is drawn is not missed.
onStoreOpen((store) => void secretChats(store));
