import type { CaptchaChallengeEvent } from '../protocol/generated/api.js';
import type { JsonValue } from '../protocol/frames.js';
import { chatAcc, roomOf } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import { formValues, type WireForm } from './forms.js';
import { captchaRefused, errorCondition, rawReason, reason } from './reason.js';
import { chatActions } from './chat-actions.js';
import type { Store } from './store.js';
import { Observable } from './observable.js';
import { accChatKey, dropAccount, onAccountRemoved } from './per-account.js';

/**
 * XEP-0158 CAPTCHA challenges that reach the page (`captcha <Challenge>`):
 * a room asking us to prove we are a person before it lets us in (a picture
 * to read; a proof of work libtacky solves by itself and never shows), or
 * someone else asking, which deserves a word of caution and never opens a
 * dialog unasked: a quiet notice says so, and its click opens it.
 *
 * One challenge per asker and account: a room that asks again (after a
 * wrong answer and a new join) replaces its last one, and the dialog drawn
 * for it (views/captcha-sheet.ts, keyed by the asker) follows. The
 * challenge goes when it is answered and accepted, cancelled, the room lets
 * us in anyway, the join fails or ends (muc Error, Left), the stream goes
 * (conn Disconnected: libtacky forgets them with it), or its 15 minutes
 * (libtacky's own keep) are up. Kept in memory only, as libtacky keeps
 * them.
 */

/** How long libtacky keeps a challenge (api.ts `CaptchaWire`). */
export const CAPTCHA_LIFETIME_MS = 15 * 60_000;

/** XEP-0158's hashcash field: libtacky's to solve; never shown nor answered here. */
export const POW_VAR = 'sha-256';

/**
 * - `open`: the form is up, to answer;
 * - `sending`: the answer went (`captcha answer`), the asker has not said;
 * - `refused`: the asker refused it (a wrong answer); the challenge is spent.
 */
export type CaptchaPhase = 'open' | 'sending' | 'refused';

export interface CaptchaChallenge {
    acc: string;
    /** The asker's bare JID: the room, or whoever asks; the dialog's key. */
    key: string;
    id: string;
    /** Who asks, as it came (the room, or our occupant JID in it). */
    from: string;
    /** The form's `from`: what our held stanza went to, '' when absent. */
    about: string;
    /** Our server, or a room we are in, joining or have bookmarked. */
    known: boolean;
    /** The message body the challenge came with. */
    text: string;
    /** The form as it came, hidden fields and all. */
    form: WireForm;
    /** The inline images by field var, `{type, data}` with data base64. */
    media: Record<string, { type?: string; data?: string }>;
    phase: CaptchaPhase;
    /** The asker's words on a refused answer. */
    error: string;
    /** They say no more than that the answer was wrong (or late): ours are shown. */
    wrong: boolean;
    /** Spent, and the room joined again for a new one (`retry`). */
    rejoining: boolean;
}

export class Captchas extends Observable {
    #store: Store;
    #rows = new Map<string, CaptchaChallenge>();
    #timers = new Map<string, ReturnType<typeof setTimeout>>();
    /** Rooms whose last join asked us a challenge, till one lets us in (`asked`). */
    #asked = new Set<string>();

    /**
     * Open the dialog as a challenge comes. Off in a window beside the main
     * one (boot.ts), which hears the same events: one dialog, in the main
     * window.
     */
    prompts = true;

    constructor(store: Store) {
        super();
        this.#store = store;
        onAccountRemoved(store.backend, (acc) => {
            for (const [k, p] of this.#timers) if (k === acc || k.startsWith(`${acc}\n`)) clearTimeout(p);
            if (dropAccount(acc, this.#rows, this.#timers, this.#asked)) this.changed();
        });
        store.backend.on('captcha', 'Challenge', (args) => this.#take(args as unknown as CaptchaChallengeEvent));
        // In anyway (answered on another device, or the room changed its
        // mind): nothing is left to answer.
        store.backend.on('muc', 'Joined', (args) => {
            const [acc, room] = [String(args.acc ?? ''), bare(String(args.jid ?? ''))];
            this.#asked.delete(accChatKey(acc, room));
            this.#drop(acc, room);
        });
        // The join failed or ended: the challenge holds nothing up any more,
        // and the room gate says why with its Try again, not "Verify…". A
        // refused answer's dialog already says so and offers Try again, so
        // the room's own refusal that follows it leaves that dialog up --
        // until Try again has joined anew and that join fails too.
        store.backend.on('muc', 'Error', (args) => {
            const acc = String(args.acc ?? '');
            const key = bare(String(args.jid ?? ''));
            const c = this.get(acc, key);
            if (c && (c.phase !== 'refused' || c.rejoining)) this.#drop(acc, key);
        });
        store.backend.on('muc', 'Left', (args) => this.#drop(String(args.acc ?? ''), bare(String(args.jid ?? ''))));
        // libtacky forgets an account's challenges with its stream.
        store.backend.on('conn', 'Disconnected', (args) => {
            const acc = String(args.acc ?? '');
            dropAccount(acc, this.#asked);
            for (const c of [...this.#rows.values()]) if (c.acc === acc) this.#drop(acc, c.key);
        });
    }

    get(acc: string, key: string): CaptchaChallenge | undefined {
        return this.#rows.get(accChatKey(acc, key));
    }

    /** A room's join waits for us to answer its challenge. */
    waiting(acc: string, room: string): boolean {
        const c = this.get(acc, bare(room));
        return !!c && askerKind(c) === 'room' && c.phase !== 'refused';
    }

    /**
     * The room's last join asked us a challenge and did not get in: libtacky
     * joins it no more by itself, so as not to ask us again and again; the
     * next try is ours.
     */
    asked(acc: string, room: string): boolean {
        return this.#asked.has(accChatKey(acc, bare(room)));
    }

    /**
     * The challenges from askers we are not joining (`known` 0) still to
     * answer, oldest first: the quiet notice's, never opened unasked.
     */
    unasked(): CaptchaChallenge[] {
        return [...this.#rows.values()].filter((c) => !c.known && c.phase !== 'refused');
    }

    /** Draw the dialog for a challenge (again, after Esc put it away). */
    show(acc: string, key: string): void {
        const props = { acc, key };
        if (this.get(acc, key) && !this.#store.ui.isModal('captcha', props)) this.#store.ui.open('captcha', props);
    }

    /**
     * Send the answers. The proof-of-work field, if libtacky left one, is
     * not answered: a picture answered is enough (XEP-0158 3.3).
     */
    answer(acc: string, key: string, answers: Record<string, string[]>): void {
        const c = this.get(acc, key);
        if (!c || c.phase === 'sending') return;
        const id = c.id;
        this.#patch(c, { phase: 'sending', error: '', wrong: false });
        const values = formValues(answerable(c.form), answers);
        this.#store.api.wire.captcha.answer<JsonValue>({ acc, id, values }).then(
            () => {
                if (this.get(acc, key)?.id === id) this.#drop(acc, key);
            },
            (err: unknown) => {
                const now = this.get(acc, key);
                if (now?.id === id) this.#patch(now, { phase: 'refused', error: reason(err), wrong: captchaRefused(errorCondition(err), rawReason(err)) });
            },
        );
    }

    /**
     * Join the room again for a new challenge, the one held spent: libtacky
     * is told to forget it (`captcha cancel`), and the dialog stays, saying
     * it is joining again, till the room asks anew or lets us in.
     */
    retry(acc: string, key: string): void {
        const c = this.get(acc, key);
        if (!c || askerKind(c) !== 'room') return;
        if (c.phase !== 'refused') this.#store.api.wire.tell.captcha.cancel({ acc, id: c.id });
        this.#patch(c, { phase: 'refused', rejoining: true });
        chatActions(this.#store).joinRoom(acc, key);
    }

    /** Forget the challenge unanswered (`captcha cancel`): the asker's own timeout ends it there. */
    cancel(acc: string, key: string): void {
        const c = this.get(acc, key);
        if (!c) return;
        if (c.phase !== 'refused') this.#store.api.wire.tell.captcha.cancel({ acc, id: c.id });
        this.#drop(acc, key);
    }

    #take(e: CaptchaChallengeEvent): void {
        const acc = String(e.acc ?? '');
        const id = String(e.id ?? '');
        const from = String(e.from ?? '');
        const form = e.form as unknown as WireForm | undefined;
        if (!acc || !id || !from || !form?.fields) return;
        const key = bare(from);
        const before = this.get(acc, key);
        const c: CaptchaChallenge = {
            acc,
            key,
            id,
            from,
            about: String(e.about ?? ''),
            known: e.known === true || (e.known as unknown) === 1 || (e.known as unknown) === '1',
            text: String(e.text ?? ''),
            form,
            media: (e.media ?? {}) as CaptchaChallenge['media'],
            phase: 'open',
            // Asked again after a wrong answer: the dialog still says so.
            error: before?.phase === 'refused' ? before.error : '',
            wrong: before?.phase === 'refused' && before.wrong,
            rejoining: false,
        };
        this.#rows.set(accChatKey(acc, key), c);
        if (c.known && askerKind(c) === 'room') this.#asked.add(accChatKey(acc, key));
        this.#arm(acc, key, id);
        this.changed();
        // Only a room on our join (or our server) opens the dialog by itself;
        // anyone else's waits in the quiet notice (views/captcha-notice.ts)
        // for a click, so a stranger cannot throw a modal at us, however
        // often they ask.
        if (this.prompts && c.known) this.show(acc, key);
    }

    /** The challenge goes when libtacky forgets it; a room's join that waited says so. */
    #arm(acc: string, key: string, id: string): void {
        const k = accChatKey(acc, key);
        const old = this.#timers.get(k);
        if (old) clearTimeout(old);
        this.#timers.set(
            k,
            setTimeout(() => {
                const c = this.get(acc, key);
                if (c?.id !== id) return;
                this.#drop(acc, key);
                if (c.phase === 'refused') return;
                const kind = askerKind(c);
                if (kind === 'room') this.#store.ui.toast(t('The verification to join {room} expired.', { room: askerName(this.#store, acc, key) }));
                else if (kind === 'server') this.#store.ui.toast(t('The verification for {server} expired.', { server: key }));
            }, CAPTCHA_LIFETIME_MS),
        );
    }

    #drop(acc: string, key: string): void {
        const k = accChatKey(acc, key);
        const timer = this.#timers.get(k);
        if (timer) clearTimeout(timer);
        this.#timers.delete(k);
        if (this.#rows.delete(k)) this.changed();
    }

    #patch(c: CaptchaChallenge, part: Partial<CaptchaChallenge>): void {
        this.#rows.set(accChatKey(c.acc, c.key), { ...c, ...part });
        this.changed();
    }

}

/**
 * Who asks, for the words: a room on our join, our own server (holding a
 * stanza of ours, as mod_block_strangers does), or anyone else (`known` 0).
 * libtacky's `known` covers the first two alike.
 */
export type AskerKind = 'room' | 'server' | 'other';

export function askerKind(c: Pick<CaptchaChallenge, 'acc' | 'key' | 'known'>): AskerKind {
    if (!c.known) return 'other';
    const acc = c.acc.toLowerCase();
    const domain = acc.slice(acc.indexOf('@') + 1);
    return c.key === domain || c.key === bare(acc) ? 'server' : 'room';
}

/** The room's name as the chat list has it, else its address. */
export function askerName(store: Store, acc: string, key: string): string {
    const row = store.state.chats.find((c) => c.groupchat && roomOf(c.jid).toLowerCase() === key && chatAcc(c, store.state.activeAccount) === acc);
    return row?.name || key;
}

/** The form without libtacky's proof of work: what is drawn and answered. */
export function answerable(form: WireForm): WireForm {
    return { ...form, fields: form.fields.filter((f) => !isPow(f.var)) };
}

/**
 * Whether anything is left for the user to answer once the proof of work is
 * out: a form of hidden fields alone (with a fixed line or two at most) is a
 * proof of work libtacky could not complete (past its deadline, or a label or
 * answer it refused), and Submit would send the room nothing it takes.
 */
export function askable(form: WireForm): boolean {
    return answerable(form).fields.some((f) => f.type !== 'hidden' && f.type !== 'fixed');
}

export function isPow(name: string | undefined): boolean {
    return (name ?? '').toLowerCase() === POW_VAR;
}

function bare(jid: string): string {
    const cut = jid.search(/[/?]/);
    return (cut < 0 ? jid : jid.slice(0, cut)).toLowerCase();
}

export function captchas(store: Store): Captchas {
    return store.feature('captcha', (s) => new Captchas(s));
}
