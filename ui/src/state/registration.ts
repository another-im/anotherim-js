import { normJid } from '../protocol/jid.js';
import { fieldVar, type DataForm, type FormField } from '../protocol/model.js';
import type { Store } from './store.js';
import { Observable, errorText } from './observable.js';
import { certificates } from './certificates.js';
import { captchaRefused } from './reason.js';
import { DIRECT, routeFields, type Route } from './route.js';
import { site } from './site.js';

/** `RegistrationController::State`, by name. */
export type RegistrationState = 'idle' | 'connecting' | 'ready' | 'submitting' | 'registered' | 'failed';

/**
 * A refusal that says no more than a condition that fits a name: the bare
 * condition (a server that sent no text), or ejabberd's stock words for it.
 * A name taken, a captcha and a limit have words of their own.
 * libtacky before 1.5.0 tells the text alone, never the condition beside it.
 */
const NAME_REFUSED = /^(?:not-allowed|not-acceptable|jid-malformed|policy-violation|not allowed|malformed username)\.?$/i;
/** The same for `forbidden`, which a server's rule on names answers: reserved, or not one it gives out. */
const NAME_FORBIDDEN = /^(?:forbidden|access denied by service policy)\.?$/i;

/** The same by the condition `<Error>` names beside the text (1.5.0). */
const NAME_CONDITIONS = new Set(['not-allowed', 'not-acceptable', 'jid-malformed', 'policy-violation']);

/** A server's or libtacky's word that it wants an invitation; ours is said in its place. */
const INVITE_ONLY = /invit|приглаш|запрош|kutse/i;

/** Refusals that say nothing of the invitation: trying again may do. */
const PASSING = new Set(['internal-server-error', 'resource-constraint', 'service-unavailable', 'remote-server-timeout', 'remote-server-not-found']);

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
 * A server may ask for a proof of work, a picture to read, or both
 * (ejabberd's `captcha_pow` beside `captcha_cmd`). tacky answers the proof
 * itself and, where both are offered, the proof by default: `<Form>`
 * names the challenges offered and the one answered,
 * the form leaves the other's fields out, and `usePicture` switches
 * (`register set_challenge`, then a new `<Form>`).
 */
export class Registration extends Observable {
    readonly token = nextToken();

    #store: Store;
    #state: RegistrationState = 'idle';
    #error = '';
    /** The error is the connection's, not a refusal of what was sent: over once a form comes. */
    #dialFailed = false;
    /** The refusal's condition and the server's own text for it, '' before libtacky 1.5.0. */
    #condition = '';
    #said = '';
    #host = '';
    #url = '';
    #route: Route = DIRECT;
    /** The invitation's token and the name it is for (XEP-0445), '' without. */
    #preauth = '';
    #user = '';
    /** `<Form>` came on the present connection: a refusal before it, with a token, is the token's. */
    #formCame = false;
    #form: DataForm | null = null;
    /** Pictures by field var, as `data:` URLs. */
    #media: Record<string, string> = {};
    /** What was typed, kept across a retry so the fresh form gets it back. */
    #entered: Record<string, string[]> = {};
    /** `<Form>`'s word: the XEP-0158 challenges offered (`pow`, `captcha`) and the one answered. */
    #challenges: string[] = [];
    #challenge = '';
    #formAsked = 0;
    /**
     * The form's challenge is gone: ejabberd deletes the XEP-0158 challenge
     * on every submit, refused or not, so a form refused for anything else
     * ("User already exists", a sign-up too soon after another from the same
     * address) answers "The CAPTCHA verification has failed" when sent again,
     * for ever. Set by an `<Error>` on a form, cleared by a fresh one.
     */
    #spent = false;
    /** A submit waiting for the fresh form a spent one asked for. */
    #resend = false;
    /** What to say of the picture (`pictureNote`), till the next press. */
    #note: '' | 'wrong' | 'new' = '';
    #off: Array<() => void> = [];

    constructor(store: Store) {
        super();
        this.#store = store;
        this.#off.push(
            store.backend.on('register', null, (args, _module, name) => {
                if (args.token !== this.token) return; // another sign-up's
                switch (name) {
                    case 'Form':
                        this.#challenges = Array.isArray(args.challenges) ? args.challenges.map(String) : String(args.challenges ?? '').split(/\s+/).filter(Boolean);
                        this.#challenge = String(args.challenge ?? '');
                        this.#formCame = true;
                        // libtacky dialled again by itself, the certificate trusted meanwhile.
                        if (this.#dialFailed) this.#forgetError();
                        this.#askForm();
                        return;

                    case 'MediaReady':
                        this.#askMedia(String(args.var ?? ''));
                        return;
                    case 'Success':
                        this.#set('registered');
                        return;
                    case 'Error':
                        // Once per refusal, which only a press of the person's brings: a
                        // form that does not come is this same event, not `submitting`.
                        if (this.#state === 'submitting' && this.pictureVar && captchaRefused(String(args.condition ?? ''), String(args.text || (args.condition ? '' : args.message) || '').trim())) {
                            this.#note = 'wrong';
                            this.#connect();
                            return;
                        }
                        this.#error = String(args.message ?? '');
                        this.#condition = String(args.condition ?? '');
                        this.#said = String(args.text ?? '').trim();
                        this.#dialFailed = this.#state !== 'submitting';
                        if (this.#form) this.#spent = true;
                        this.#resend = false;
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

    /** The answers were refused for what can only be the name in them: said at its field, the server's words adding nothing. */
    get nameRefused(): '' | 'forbidden' | 'refused' {
        if (this.#state !== 'failed' || !this.#form?.fields.some((f) => fieldVar(f) === 'username')) return '';
        // A rule on names, or a name that is none, whatever words the server gave it. The other
        // conditions answer more than a name (a CAPTCHA, a weak password): theirs only with no text.
        if (this.#condition === 'forbidden') return 'forbidden';
        if (this.#condition === 'jid-malformed' || (!this.#said && NAME_CONDITIONS.has(this.#condition))) return 'refused';
        const said = this.#error.trim();
        return NAME_FORBIDDEN.test(said) ? 'forbidden' : NAME_REFUSED.test(said) ? 'refused' : '';
    }

    /**
     * The refusal is about an invitation: `needed` where none was shown,
     * `refused` where the server did not take the one shown (unknown, used,
     * expired, or used meanwhile by somebody else).
     */
    get invitation(): '' | 'needed' | 'refused' {
        if (this.#state !== 'failed') return '';
        const said = INVITE_ONLY.test(this.#error);
        if (!this.#preauth) return said ? 'needed' : '';
        return said || (!!this.#condition && !PASSING.has(this.#condition) && !this.#formCame) ? 'refused' : '';
    }

    /** The name the invitation is for: the form's username, not to be changed. */
    get invitedName(): string {
        return this.#preauth ? this.#user : '';
    }

    /** The refusal's words for the banner: none where the name's field says it all, the server's own where it said more than its stock ones. */
    get refusal(): string {
        if (!this.nameRefused) return this.#error;
        const said = this.#error.trim();
        return !this.#said || NAME_FORBIDDEN.test(said) || NAME_REFUSED.test(said) ? '' : this.#error;
    }

    get host(): string {
        return this.#host;
    }

    /** The server's questions with hidden fields left out, or null before they came. */
    get form(): DataForm | null {
        return this.#form;
    }

    get media(): Record<string, string> {
        return this.#media;
    }

    /** The field whose picture is to be read, '' in a form without one. */
    get pictureVar(): string {
        return pictures(this.#form)[0]?.var ?? '';
    }

    /**
     * What to say at the picture's box after Create account: `wrong`, its
     * answer was refused (a new form is asked for at once, the old
     * picture being spent), or `new`, another picture took its place (the
     * server had closed the connection, or the form was spent).
     */
    get pictureNote(): '' | 'wrong' | 'new' {
        return this.#note;
    }

    /** The challenges the server's form offers: `pow`, `captcha`, both or none. */
    get challenges(): readonly string[] {
        return this.#challenges;
    }

    /** The one answered: `pow` by default where both are offered. */
    get challenge(): string {
        return this.#challenge;
    }

    /** Answer with the picture instead of the proof of work, or back. */
    usePicture(on: boolean): void {
        this.#store.api.wire.tell.register.set_challenge({ token: this.token, challenge: on ? 'captcha' : 'pow' });
    }

    get busy(): boolean {
        return this.#state === 'connecting' || this.#state === 'submitting';
    }

    /** A submit under way: sent, or waiting for the fresh form a refused one made needed. */
    get sending(): boolean {
        return this.#state === 'submitting' || (this.#resend && this.#state === 'connecting');
    }

    /**
     * Ask a server what it needs. Whatever this sign-up was doing goes:
     * another server asks its own questions. `url` is the WebSocket endpoint
     * to reach it by, which a browser cannot do without; left out, the
     * deployment's own for that server (`state/site.ts`). `route` is the way
     * there (state/route.ts): the sign-up goes the way the account then will.
     * `invite`: the invitation's token for this server, and its name.
     */
    start(host: string, url = '', route: Route = DIRECT, invite: { token: string; user: string } | null = null): void {
        if (!host) return;
        this.cancel();
        this.#host = host;
        this.#url = url.trim() || site.websocketFor(host);
        this.#route = { ...route, proxy: route.proxy.trim() };
        this.#preauth = invite?.token ?? '';
        this.#user = invite?.user ?? '';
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
        this.#note = '';
        this.#connect();
    }

    /** What is typed while a fresh form is on its way, for it to take: all but the old picture's answer. */
    keep(answers: Record<string, string[]>): void {
        if (this.#state !== 'connecting') return;
        const old = new Set(pictures(this.#form).map((p) => p.var));
        for (const [v, given] of Object.entries(answers)) if (!old.has(v)) this.#entered[v] = given;
    }

    /**
     * Send the answers: every field that is not `fixed`, empty ones included,
     * since leaving one out keeps what the server had put there, which is not
     * what an emptied box means. A `*-multi` answer goes as a list, the rest
     * as one string.
     *
     * After a refusal the form is spent (`#spent`): the answers wait for a
     * fresh one instead, and go with it as soon as it comes -- unless it
     * carries a picture to read, whose answer the old one's cannot be.
     */
    submit(answers: Record<string, string[]>): void {
        if (this.busy || !this.#form) return;
        this.#entered = { ...this.#entered, ...answers };
        this.#note = '';
        if (this.#spent) {
            this.#connect();
            this.#resend = true;
            this.changed();
            return;
        }
        this.#error = '';
        this.#condition = '';
        this.#said = '';
        this.#store.api.registerSubmit(this.token, submission(this.#form, this.#entered));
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
        this.#condition = '';
        this.#said = '';
        this.#spent = false;
        this.#resend = false;
        this.#note = '';
        this.#challenges = [];
        this.#challenge = '';
        this.#set('idle');
    }

    /** Cancel and stop listening, for good: the sheet has gone. */
    dispose(): void {
        this.cancel();
        for (const off of this.#off.splice(0)) off();
    }

    /**
     * The account that was made: the `username` answer, with the host added
     * when the server asked for the node only, normalised (`normJid`) as the
     * server binds it: the sign-in card waits for this address to connect. ""
     * when the server never asked for a username, which leaves nothing to add
     * here.
     */
    get registeredJid(): string {
        if (this.#state !== 'registered') return '';
        const user = (this.#entered.username ?? [])[0] ?? '';
        if (!user) return '';
        return normJid(user.includes('@') ? user : this.#host ? `${user}@${this.#host}` : '');
    }

    /** The password that went in as an answer, read back out of the form. */
    get registeredPassword(): string {
        return (this.#entered.password ?? [])[0] ?? '';
    }

    /** The WebSocket URL the sign-up went through, for the account to keep. */
    get url(): string {
        return this.#url;
    }

    /** The route the sign-up went by, for the account to keep: libtacky dials it directly otherwise. */
    get route(): Route {
        return this.#route;
    }

    #connect(): void {
        this.#error = '';
        this.#condition = '';
        this.#said = '';
        this.#formAsked++;
        this.#formCame = false;
        this.#spent = false;
        this.#resend = false;
        // A picture's answer belongs to the challenge going away.
        for (const p of pictures(this.#form)) delete this.#entered[p.var];
        this.#store.api.registerConnect(this.token, this.#host, {
            ...(this.#url ? { url: this.#url } : {}),
            ...routeFields(this.#route),
            ...(this.#preauth ? { preauth: this.#preauth } : {}),
        });
        this.#set('connecting');
    }

    #forgetError(): void {
        this.#error = '';
        this.#condition = '';
        this.#said = '';
        this.#spent = false;
        this.#dialFailed = false;
    }

    #askForm(): void {
        const asked = ++this.#formAsked;
        this.#store.api.registerForm(this.token).then(
            (form) => {
                if (asked !== this.#formAsked) return;
                if (this.invitedName) this.#entered.username = [this.invitedName];
                this.#newPictures(form);
                this.#media = {};
                this.#form = visible(form, this.#entered);
                this.#set('ready');
                if (this.#resend) {
                    this.#resend = false;
                    if (!this.#form.fields.some((f) => f.media)) this.submit({});
                }
            },
            (err: unknown) => {
                if (asked !== this.#formAsked) return;
                this.#resend = false;
                this.#error = errorText(err);
                this.#condition = '';
                this.#said = '';
                this.#set('failed');
            },
        );
    }

    /**
     * Another picture than the one answered (libtacky dialled again by
     * itself in a submit, or once a certificate was trusted): the old
     * one's answer goes. Said when the form comes in answer to Create account.
     */
    #newPictures(form: DataForm): void {
        const pressed = this.#state === 'submitting' || this.#resend;
        const before = new Map(pictures(this.#form).map((p) => [p.var, p.cid]));
        for (const p of pictures(form)) {
            if (pressed || (before.has(p.var) && before.get(p.var) !== p.cid)) delete this.#entered[p.var];
            if (pressed) this.#note = 'new';
        }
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

/** The fields with a picture to read, not one that is only shown. */
function pictures(form: DataForm | null): Array<{ var: string; cid: string }> {
    return (form?.fields ?? []).filter((f) => f.media && f.type !== 'fixed' && f.type !== 'hidden' && fieldVar(f)).map((f) => ({ var: fieldVar(f), cid: f.media!.cid }));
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
