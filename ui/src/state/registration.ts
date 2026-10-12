import { fieldVar, type DataForm, type FormField } from '../protocol/model.js';
import type { Store } from './store.js';
import { Observable, errorText } from './observable.js';
import { certificates } from './certificates.js';
import { POW_FIELD, isPersonChallenge, preferredChallenge, registrationChallenge, type RegistrationChallenge } from './signin-methods.js';

/** `RegistrationController::State`, by name. */
export type RegistrationState = 'idle' | 'connecting' | 'ready' | 'submitting' | 'registered' | 'failed';

let tokenSeq = 0;

/**
 * Unique per sign-up and per page: one tacky can serve more than one page (a
 * second tab on the desktop shell), so a token only this page could have
 * picked is what keeps two sign-ups apart. Qt uses the process id; a page has
 * none, so a random part stands in for it.
 */
function nextToken(): string {
    const page = Math.random().toString(36).slice(2, 10);
    return `another-im-js-${page}-${++tokenSeq}`;
}

/**
 * One in-band sign-up (XEP-0077), the web twin of `RegistrationController`.
 *
 * Everything is keyed by a token this client picks. `connect` opens a
 * session with the server and answers with an event: `<Form>`, after which
 * the form is fetched, then a `<MediaReady>` per CAPTCHA. The verdict on a
 * submit is `<Success>` or `<Error>`, also an event. The session holds a
 * connection open in tacky until it is cancelled, so `cancel` is sent
 * whenever the sheet goes away.
 *
 * Registering does not add the account. tacky runs the sign-up on a
 * throwaway connection and says only that the account now exists; which
 * account that is comes from the answers (`registeredJid`).
 *
 * A server may ask for a proof of work (XEP-0158's SHA-256 hashcash, which
 * tacky hands out as a hidden field and solves on submit), a picture to
 * read, or both (ejabberd's `captcha_pow` beside `captcha_cmd`). Where it
 * offers both the proof of work answers by default and the picture's fields
 * are left out of the form (`challenge`); `usePicture(true)` brings them
 * back and sends an empty proof, which tacky takes as "not solving" and the
 * server as "check the picture instead".
 *
 * From libtacky 1.0.0-beta7 tacky makes that choice itself: `<Form>` names
 * the challenges the server offers and the one answered (`challenges`,
 * `challenge`), the form comes without the other's fields, and `register
 * set_challenge` switches (a new `<Form>` follows). Where `<Form>` says so,
 * this follows tacky's word and sends nothing of its own; where it does
 * not (beta6), it reads the hidden field and filters as above.
 */
export class Registration extends Observable {
    readonly token = nextToken();

    #store: Store;
    #state: RegistrationState = 'idle';
    #error = '';
    #host = '';
    #url = '';
    #form: DataForm | null = null;
    /** Pictures by field var, as `data:` URLs. */
    #media: Record<string, string> = {};
    /** What was typed, kept across a retry so the fresh form gets it back. */
    #entered: Record<string, string[]> = {};
    /** What the form asks a person to prove, read before the hidden fields went. */
    #challenge: RegistrationChallenge = { pow: false, captcha: false };
    #wantsPicture = false;
    /** tacky's word on the challenges (1.0.0-beta7's `<Form>`), null where it says nothing. */
    #tacky: { offered: string[]; answering: string } | null = null;
    /** tacky's word while it works on the submit (`<Progress>`: solving the proof of work). */
    #progress = '';
    #formAsked = 0;
    #off: Array<() => void> = [];

    constructor(store: Store) {
        super();
        this.#store = store;
        this.#off.push(
            store.backend.on('register', null, (args, _module, name) => {
                if (args.token !== this.token) return; // another sign-up's
                switch (name) {
                    case 'Form':
                        this.#tacky = 'challenges' in args ? { offered: words(args.challenges), answering: String(args.challenge ?? '') } : null;
                        this.#askForm();
                        return;
                    case 'MediaReady':
                        this.#askMedia(String(args.var ?? ''));
                        return;
                    case 'Progress':
                        this.#progress = String(args.message ?? '');
                        this.changed();
                        return;
                    case 'Success':
                        this.#progress = '';
                        this.#set('registered');
                        return;
                    case 'Error':
                        this.#progress = '';
                        this.#error = String(args.message ?? '');
                        this.#set('failed');
                        return;
                    default:
                        return;
                }
            }),
        );
    }

    get state(): RegistrationState {
        return this.#state;
    }

    get error(): string {
        return this.#error;
    }

    get host(): string {
        return this.#host;
    }

    /**
     * The server's questions with hidden fields left out, or null before
     * they came; while the proof of work answers, without the picture's.
     */
    get form(): DataForm | null {
        const form = this.#form;
        if (!form || this.#tacky || this.answeredBy !== 'pow') return form;
        // One object per form, so a view that redraws is not handed a new
        // form (which would start its answers over).
        if (this.#shown?.from !== form) this.#shown = { from: form, form: { ...form, fields: form.fields.filter((f) => !isPersonChallenge(f)) } };
        return this.#shown.form;
    }

    #shown: { from: DataForm; form: DataForm } | null = null;

    /** What the server's form asks a person to prove: a proof of work, a picture, both or neither. */
    get challenge(): RegistrationChallenge {
        if (this.#tacky) return { pow: this.#tacky.offered.includes('pow'), captcha: this.#tacky.offered.includes('captcha') };
        return this.#challenge;
    }

    /** What answers the challenge on submit: the proof of work when offered, unless the picture was picked. */
    get answeredBy(): 'pow' | 'captcha' | 'none' {
        if (this.#tacky) return this.#tacky.answering === 'pow' || this.#tacky.answering === 'captcha' ? this.#tacky.answering : 'none';
        return preferredChallenge(this.#challenge, this.#wantsPicture);
    }

    /** Answer with the picture instead of the proof of work, or go back to the proof. */
    usePicture(on: boolean): void {
        if (this.#tacky) {
            // tacky rebuilds the form with the other challenge's fields and says so in a new <Form>.
            this.#store.backend.notify('register', 'set_challenge', { token: this.token, challenge: on ? 'captcha' : 'pow' });
            return;
        }
        if (this.#wantsPicture === on) return;
        this.#wantsPicture = on;
        this.changed();
    }

    /** tacky's word while it works on a submit (solving the proof of work), '' otherwise. */
    get progress(): string {
        return this.#progress;
    }

    get media(): Record<string, string> {
        return this.#media;
    }

    get busy(): boolean {
        return this.#state === 'connecting' || this.#state === 'submitting';
    }

    /**
     * Ask a server what it needs. Whatever this sign-up was doing goes:
     * another server asks its own questions. `url` is the WebSocket endpoint
     * to reach it by, which a browser cannot do without.
     */
    start(host: string, url = ''): void {
        if (!host) return;
        this.cancel();
        this.#host = host;
        this.#url = url.trim();
        this.#connect();
    }

    /**
     * Fetch a fresh form -- a rejected submit can have spent the one behind
     * it, and a CAPTCHA expires either way. tacky replaces a session with the
     * same token, so no cancel goes first, and the answers already typed go
     * back into the new form.
     */
    retry(answers?: Record<string, string[]>): void {
        if (!this.#host) return;
        if (answers) this.#entered = { ...this.#entered, ...answers };
        this.#connect();
    }

    /**
     * Send the answers: every field that is not `fixed`, empty ones included,
     * since leaving one out keeps what the server had put there, which is not
     * what an emptied box means. A `*-multi` answer goes as a list, the rest
     * as one string.
     */
    submit(answers: Record<string, string[]>): void {
        if (this.#state === 'submitting' || !this.#form) return;
        this.#entered = { ...this.#entered, ...answers };
        this.#error = '';
        const form = this.form ?? this.#form;
        const values = submission(form, this.#entered);
        // The picture answers: an empty proof says so to tacky (which then
        // does not solve it) and to the server (which checks the picture).
        if (!this.#tacky && this.#challenge.pow && this.answeredBy === 'captcha') values[POW_FIELD] = '';
        this.#store.api.registerSubmit(this.token, values);
        this.#set('submitting');
    }

    /** End the session, if there is one, and forget everything. */
    cancel(): void {
        if (this.#state !== 'idle') {
            this.#store.api.registerCancel(this.token);
            // Its certificate question, if one is open, goes with it.
            certificates(this.#store).dropRegistration(this.token);
        }
        this.#formAsked++;
        this.#form = null;
        this.#media = {};
        this.#entered = {};
        this.#error = '';
        this.#progress = '';
        this.#challenge = { pow: false, captcha: false };
        this.#wantsPicture = false;
        this.#tacky = null;
        this.#set('idle');
    }

    /** Cancel and stop listening, for good: the sheet has gone. */
    dispose(): void {
        this.cancel();
        for (const off of this.#off.splice(0)) off();
    }

    /**
     * The account that was made: the `username` answer, with the host added
     * when the server asked for the node only. "" when the server never
     * asked for a username, which leaves nothing to add here.
     */
    get registeredJid(): string {
        if (this.#state !== 'registered') return '';
        const user = (this.#entered.username ?? [])[0] ?? '';
        if (!user) return '';
        return user.includes('@') ? user : this.#host ? `${user}@${this.#host}` : '';
    }

    /** The password that went in as an answer, read back out of the form. */
    get registeredPassword(): string {
        return (this.#entered.password ?? [])[0] ?? '';
    }

    /** The WebSocket URL the sign-up went through, for the account to keep. */
    get url(): string {
        return this.#url;
    }

    #connect(): void {
        this.#error = '';
        this.#formAsked++;
        this.#media = {};
        this.#store.api.registerConnect(this.token, this.#host, this.#url ? { url: this.#url } : {});
        this.#set('connecting');
    }

    #askForm(): void {
        const asked = ++this.#formAsked;
        this.#store.api.registerForm(this.token).then(
            (form) => {
                if (asked !== this.#formAsked) return;
                this.#challenge = registrationChallenge(form);
                this.#form = visible(form, this.#entered);
                this.#set('ready');
            },
            (err: unknown) => {
                if (asked !== this.#formAsked) return;
                this.#error = errorText(err);
                this.#set('failed');
            },
        );
    }

    #askMedia(v: string): void {
        if (!v) return;
        const asked = this.#formAsked;
        // A CAPTCHA whose bytes never came leaves the field without its
        // picture, which says as much as an error line would.
        this.#store.api.registerMedia(this.token, v).then(
            (b64) => {
                if (asked !== this.#formAsked) return;
                if (typeof b64 !== 'string' || !b64) return;
                const field = this.#form?.fields.find((f) => fieldVar(f) === v);
                const type = field?.media?.type || 'image/png';
                this.#media = { ...this.#media, [v]: `data:${type};base64,${b64.replace(/\s+/g, '')}` };
                this.changed();
            },
            () => undefined,
        );
    }

    #set(state: RegistrationState): void {
        this.#state = state;
        this.changed();
    }
}

/**
 * The form to draw: hidden fields dropped -- tacky submits from its own copy
 * and takes back only the vars it is sent, so they round-trip unseen -- and
 * what was typed before a retry put back over what the server pre-filled.
 */
function visible(form: DataForm, entered: Record<string, string[]>): DataForm {
    const fields: FormField[] = [];
    for (const f of form.fields ?? []) {
        if (f.type === 'hidden') continue;
        const v = fieldVar(f);
        const value = v && entered[v] ? [...entered[v]] : [...(f.value ?? [])];
        fields.push({ ...f, type: f.type || 'text-single', value, options: f.options ?? [] });
    }
    return { ...form, fields };
}

/** A Tcl list or a JSON array, as words. */
function words(v: unknown): string[] {
    if (Array.isArray(v)) return v.map(String);
    return String(v ?? '')
        .split(/\s+/)
        .filter(Boolean);
}

function isMulti(type: string): boolean {
    return type === 'list-multi' || type === 'text-multi' || type === 'jid-multi';
}

/** The `values` map `register submit` takes. */
export function submission(form: DataForm, answers: Record<string, string[]>): Record<string, string | string[]> {
    const out: Record<string, string | string[]> = {};
    for (const f of form.fields) {
        const v = fieldVar(f);
        if (!v || f.type === 'fixed') continue;
        const given = answers[v] ?? f.value ?? [];
        out[v] = isMulti(f.type) ? [...given] : (given[0] ?? '');
    }
    return out;
}
