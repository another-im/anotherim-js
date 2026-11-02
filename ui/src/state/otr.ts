import type { JsonValue } from '../protocol/frames.js';
import type { OtrSmpPhase, OtrState, OtrStateReply, OtrTrust } from '../protocol/generated/api.js';
import { t } from '../i18n/index.js';
import { onStoreOpen, type Store } from './store.js';
import { reason } from './reason.js';
import { bareJid, isSecret, secretRow } from './secret-chat.js';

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
 * Secret chats' sessions and verbs (libtacky 1.1.0, module `otr`; the wire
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
export class SecretChats {
    #store: Store;
    #sessions = new Map<string, SecretSession>();
    #smp = new Map<string, SmpRun>();
    #errors = new Map<string, string>();
    #asked = new Set<string>();
    #ours = new Map<string, Promise<string>>();
    #listeners = new Set<() => void>();

    constructor(store: Store) {
        this.#store = store;
        const on = (name: string, fn: (args: Record<string, JsonValue>) => void) => {
            for (const n of [name, `<${name}>`]) store.backend.on('otr', n, fn);
        };
        on('State', (args) => {
            const acc = str(args.acc);
            const jid = str(args.jid);
            if (!acc || !jid) return;
            this.#sessions.set(key(acc, jid), sessionOf(args));
            this.#asked.add(key(acc, jid));
            // A session that ended or began again has no run of SMP left.
            const state = str(args.state);
            if (state !== 'encrypted') this.#smp.delete(key(acc, jid));
            if (state === 'encrypted') {
                this.#errors.delete(key(acc, jid));
                this.#syncSmp(key(acc, jid), args);
            }
            this.#changed();
        });
        on('Smp', (args) => {
            const acc = str(args.acc);
            const jid = str(args.jid);
            if (!acc || !jid) return;
            const k = key(acc, jid);
            const phase = str(args.phase) as OtrSmpPhase;
            const was = this.#smp.get(k) ?? IDLE;
            this.#smp.set(k, {
                phase,
                question: phase === 'asked' ? str(args.question) : was.question,
                mine: phase === 'asked' ? false : was.mine,
            });
            this.#changed();
        });
        on('Error', (args) => {
            const acc = str(args.acc);
            const jid = str(args.jid);
            if (!acc || !jid) return;
            this.#errors.set(key(acc, jid), str(args.text));
            this.#changed();
        });
        // A request is a pending row in the list; the event only says it
        // came, so the view in front draws it now rather than on the row.
        on('Request', () => this.#changed());
        // A secret chat gone (declined, wiped, here or by the backend) takes
        // its pane with it: no other row stands in for its full JID.
        store.backend.on('chatlist', 'Remove', (args) => {
            const acc = str(args.acc);
            const jid = str(args.jid);
            const k = key(acc, jid);
            if (!this.#asked.has(k) && !secretRow(store.state.chats, acc, jid)) return;
            this.#sessions.delete(k);
            this.#smp.delete(k);
            this.#errors.delete(k);
            this.#asked.delete(k);
            const s = store.state;
            if (s.openChat === jid && s.activeAccount === acc) store.closeChat();
            this.#changed();
        });
    }

    subscribe(fn: () => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /**
     * The chat's session: what `otr <State>` last said, else the row's own
     * state and trust, asked of the backend once in the background.
     */
    session(acc: string, jid: string): SecretSession {
        const k = key(acc, jid);
        const known = this.#sessions.get(k);
        if (known) return known;
        const row = secretRow(this.#store.state.chats, acc, jid);
        if (!this.#asked.has(k) && acc && jid) {
            this.#asked.add(k);
            this.#store.api.wire.otr.state<OtrStateReply>({ acc, jid }).then(
                (r) => {
                    if (!r || this.#sessions.has(k)) return;
                    const args = r as unknown as Record<string, JsonValue>;
                    this.#sessions.set(k, sessionOf(args));
                    if (args.state === 'encrypted') this.#syncSmp(k, args);
                    this.#changed();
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
        return this.#smp.get(key(acc, jid)) ?? IDLE;
    }

    /** The last OTR error in the chat, '' for none; gone once it is encrypted again. */
    error(acc: string, jid: string): string {
        return this.#errors.get(key(acc, jid)) ?? '';
    }

    dismissError(acc: string, jid: string): void {
        if (this.#errors.delete(key(acc, jid))) this.#changed();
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
            this.#smp.delete(key(acc, full));
            this.#errors.delete(key(acc, full));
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
        this.#smp.set(key(acc, jid), { phase: 'progress', question: '', mine: true });
        this.#changed();
        this.#run(this.#store.api.wire.otr.smp_start({ acc, jid, secret, ...(question ? { question } : {}) }), () => {
            this.#smp.delete(key(acc, jid));
            this.#changed();
        });
    }

    /** Answer the peer's SMP question with the secret. */
    smpRespond(acc: string, jid: string, secret: string): void {
        const k = key(acc, jid);
        const was = this.#smp.get(k) ?? IDLE;
        this.#smp.set(k, { phase: 'progress', question: was.question, mine: false });
        this.#changed();
        this.#run(this.#store.api.wire.otr.smp_respond({ acc, jid, secret }));
    }

    /** Give up the SMP run under way. */
    smpAbort(acc: string, jid: string): void {
        this.#run(this.#store.api.wire.otr.smp_abort({ acc, jid }));
    }

    /** Forget a finished run, so the dialog starts over. */
    smpReset(acc: string, jid: string): void {
        if (this.#smp.delete(key(acc, jid))) this.#changed();
    }

    /**
     * Where SMP stands as `otr state` and <State> say it (libtacky 1.1.5:
     * `smp` none, asked or running, and the peer's `smp_question`), for a
     * page that missed the <Smp> itself -- opened after the peer asked, say.
     * A result already shown (succeeded, failed, aborted) stays until the
     * user closes it; nothing under way any more is forgotten.
     */
    #syncSmp(k: string, args: Record<string, JsonValue>): void {
        if (args.smp === undefined) return;
        const smp = str(args.smp);
        const was = this.#smp.get(k);
        if (smp === 'asked') {
            if (was?.phase !== 'asked') this.#smp.set(k, { phase: 'asked', question: str(args.smp_question), mine: false });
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

    #changed(): void {
        for (const fn of [...this.#listeners]) fn();
    }
}

/** The store's one `SecretChats`. */
export function secretChats(store: Store): SecretChats {
    return store.feature('otr', (s) => new SecretChats(s));
}

/** Whether `jid` is a secret chat of `acc` in the store's list. */
export function isSecretChat(store: Store, acc: string, jid: string): boolean {
    return isSecret(secretRow(store.state.chats, acc, jid));
}

/** An `otr` refusal in the interface's words (`otr start`'s reasons, NOT_ENCRYPTED, NO_REQUEST), else the backend's own. */
export function refusal(err: unknown): string {
    const text = reason(err);
    if (/\boffline\b/i.test(text)) return t('No device of theirs is online. A secret chat needs one.');
    if (/\bstranger\b/i.test(text)) return t('A secret chat is only for your contacts.');
    if (/\bdisabled\b/i.test(text)) return t('Secret chats are turned off on this device.');
    if (/\bself\b/i.test(text)) return t('You cannot start a secret chat with yourself.');
    if (/\bmuc\b/i.test(text)) return t('A room cannot have a secret chat.');
    if (/NOT_ENCRYPTED/.test(text)) return t('The secret chat is not encrypted yet.');
    if (/NO_REQUEST/.test(text)) return t('That request is no longer there.');
    if (/NO_SMP/.test(text)) return t('Nothing is waiting for an answer.');
    if (/NO_FINGERPRINT/.test(text)) return t('No fingerprint yet: the secret chat has not been set up.');
    if (/FINGERPRINT_MISMATCH/.test(text)) return t('Their key changed while you were comparing. Compare the new one.');
    if (/FINGERPRINT_CHANGED/.test(text)) return t('Their key changed. Look at the new one before you write.');
    if (/not implemented/i.test(text)) return t('Secret chats are not available with this version of the backend.');
    return text;
}

function sessionOf(args: Record<string, JsonValue>): SecretSession {
    return {
        state: (str(args.state) || 'plaintext') as OtrState,
        trust: (str(args.trust) || 'untrusted') as OtrTrust,
        fingerprint: str(args.fingerprint),
        ssid: str(args.ssid),
        ssidBold: str(args.ssid_bold),
        by: str(args.by),
        emoji: str(args.emoji),
        fingerprintChanged: args.fingerprint_changed === true || args.fingerprint_changed === 1 || args.fingerprint_changed === '1' || args.fingerprint_changed === 'true',
    };
}

function key(acc: string, jid: string): string {
    return `${acc}\n${jid}`;
}

function str(v: unknown): string {
    return typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v);
}

// Listening from the start, so a request or an SMP question that comes
// before any secret chat is drawn is not missed.
onStoreOpen((store) => void secretChats(store));
