import type { Backend } from '../protocol/backend.js';
import type { JsonValue } from '../protocol/frames.js';
import { formValues, type WireForm } from './forms.js';
import { REGISTER_NS } from './gateways.js';
import { reason } from './reason.js';
import { t } from '../i18n/index.js';

/**
 * Where a registration with a gateway stands:
 * - `asking`: the form is being asked for (`gateway registration`);
 * - `form`: the gateway's form is up, to fill and send;
 * - `sending`: the form went (`gateway register`), the gateway has not answered;
 * - `done`: registered (linked);
 * - `already`: the gateway said the account is registered before anything was sent;
 * - `failed`: the gateway refused, or asked nothing that can be filled here.
 */
export type RegistrationPhase = 'asking' | 'form' | 'sending' | 'done' | 'already' | 'failed';

export interface RegistrationState {
    phase: RegistrationPhase;
    form: WireForm | null;
    /** XEP-0231 images the form's fields name (a QR code), by field var. */
    media: Record<string, { type?: string; data?: string }>;
    instructions: string;
    /** The gateway's words on the last round: a refused answer ("wrong code"), or why it failed. */
    error: string;
    /** A web page the gateway sends the user to instead (XEP-0066). */
    url: string;
}

/** The pause between two rounds a form sends by itself (a QR code waiting to be scanned). */
export const AUTO_ROUND_MS = 1500;

/**
 * The FORM_TYPE of a gateway's login stages over its `register` ad-hoc
 * command (tackygram's docs/linking.md): `urn:tacky:gateway-login:1`, and
 * the `urn:tackygram:login:1` tackygram sent before 0.3.5, still on servers.
 */
export const GATEWAY_LOGIN_FORMS: readonly string[] = ['urn:tacky:gateway-login:1', 'urn:tackygram:login:1'];

/**
 * The form is a stage the user only waits on: tackygram's `qr` and `wait`
 * steps (its docs/linking.md, the hidden `step` of a jabber:iq:register
 * form, or of a login stage's form), which the gateway holds until the
 * login moves. Sent again by itself, as the command sheet's held `next` is,
 * so the QR code stays current and the scan is noticed with no button.
 */
export function waitingStage(form: WireForm | null): boolean {
    if (!form) return false;
    const value = (v: string) => form.fields.find((f) => f.var === v)?.value?.[0] ?? '';
    const type = value('FORM_TYPE');
    return (type === REGISTER_NS || GATEWAY_LOGIN_FORMS.includes(type)) && (value('step') === 'qr' || value('step') === 'wait');
}

/** The hidden `step` a gateway's login stage carries (tackygram's docs/linking.md), '' for any other form. */
export function stageStep(form: WireForm | null): string {
    if (!form) return '';
    const value = (v: string) => form.fields.find((f) => f.var === v)?.value?.[0] ?? '';
    const type = value('FORM_TYPE');
    return type === REGISTER_NS || GATEWAY_LOGIN_FORMS.includes(type) ? value('step') : '';
}

/**
 * Linking an account to a gateway the standard way (XEP-0100 4.1): XEP-0077
 * registration with it, through libtacky's `gateway registration` and
 * `gateway register`. The gateway's form is filled and sent; a gateway whose
 * linking takes more than one round (a login code after the phone number, a
 * QR code to scan) answers with the next form, which is filled and sent the
 * same way, until it says registered. libtacky adds the gateway to the
 * roster then (4.1 steps 10, 11).
 */
export class GatewayRegistration {
    #backend: Backend;
    #acc: string;
    #jid: string;
    #state: RegistrationState = blank('asking');
    #listeners = new Set<(s: RegistrationState) => void>();
    #gen = 0;
    #timer: ReturnType<typeof setTimeout> | null = null;
    #onRegistered: () => void;
    /**
     * The gateway's first stage, the choice of login (tackygram's `method`:
     * QR code or phone number), with its instructions: what Back goes to
     * from a later stage.
     */
    #first: { form: WireForm; instructions: string } | null = null;
    /** The get under way is Back's (`back`). */
    #backing = false;

    constructor(backend: Backend, acc: string, jid: string, onRegistered: () => void = () => {}) {
        this.#backend = backend;
        this.#acc = acc;
        this.#jid = jid;
        this.#onRegistered = onRegistered;
    }

    get state(): RegistrationState {
        return this.#state;
    }

    subscribe(fn: (s: RegistrationState) => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /** Ask the gateway for its form (again, to start over); `meanwhile` is drawn while it is asked instead of "Asking…". */
    start(meanwhile?: RegistrationState): void {
        this.#stopTimer();
        const gen = ++this.#gen;
        this.#backing = !!meanwhile;
        this.#patch(meanwhile ?? { ...blank('asking') });
        this.#backend.request<Record<string, JsonValue>>('gateway', 'registration', { acc: this.#acc, jid: this.#jid }).then(
            (r) => {
                if (gen !== this.#gen) return;
                const backing = this.#backing;
                this.#backing = false;
                if (r?.registered === true) {
                    this.#patch({ phase: 'already', instructions: String(r.instructions ?? ''), form: null });
                    this.#onRegistered();
                    return;
                }
                // Back, and a gateway that still answers the login under way
                // (before tackygram 0.3.6): the choice of method drawn stands.
                const form = r?.form && typeof r.form === 'object' ? (r.form as unknown as WireForm) : null;
                if (backing && this.#first && stageStep(form) !== 'method') return;
                this.#take(r ?? {}, '');
            },
            (err: unknown) => {
                if (gen !== this.#gen) return;
                const backing = this.#backing;
                this.#backing = false;
                // Back already drew the choice of method: a refused get leaves it.
                if (!backing || !this.#first) this.#patch({ phase: 'failed', error: reason(err) });
            },
        );
    }

    /** Send the form with the answers. */
    submit(answers: Record<string, string[]> = {}): void {
        const form = this.#state.form;
        if (!form || this.#state.phase === 'sending') return;
        this.#stopTimer();
        const gen = ++this.#gen;
        this.#patch({ phase: 'sending', error: '' });
        const args: Record<string, JsonValue> = {
            acc: this.#acc,
            jid: this.#jid,
            form: form as unknown as JsonValue,
            values: formValues(form, answers),
        };
        this.#backend.request<Record<string, JsonValue>>('gateway', 'register', args).then(
            (r) => {
                if (gen !== this.#gen) return;
                if (r?.registered === true) {
                    this.#patch({ phase: 'done', form: null, media: {}, error: '' });
                    this.#onRegistered();
                    return;
                }
                this.#take(r ?? {}, String(r?.error ?? ''));
            },
            (err: unknown) => {
                if (gen === this.#gen) this.#patch({ phase: 'failed', form: null, error: reason(err) });
            },
        );
    }

    /**
     * Back from a later stage of the login (a QR code to scan, a code to
     * type) to the choice of method (#55): the auto-round stopped, the held
     * round's answer dropped, and the registration asked for afresh -- a
     * fresh XEP-0077 get is what makes tackygram drop the pending login and
     * answer its `method` stage (tackygram 0.3.6). The method the gateway
     * offered first is drawn at once meanwhile, and stands if an older
     * gateway answers the get with the login under way again. False when no
     * later stage is up.
     */
    back(): boolean {
        if (!this.canGoBack) return false;
        const first = this.#first;
        this.start(first ? { phase: 'form', form: first.form, media: {}, instructions: first.instructions, error: '', url: '' } : undefined);
        return true;
    }

    /** A later stage of a gateway's login is up (not its first, the choice of method). */
    get canGoBack(): boolean {
        const s = this.#state;
        if ((s.phase !== 'form' && s.phase !== 'sending') || !s.form) return false;
        const step = stageStep(s.form);
        return step !== '' && step !== 'method';
    }

    /**
     * The sheet went away: nothing more is drawn. A login left half way (a
     * QR code, a code asked for) is dropped at the gateway by a fresh get,
     * whose answer goes nowhere (#55: Link again offered the QR code alone
     * until the gateway gave up on it ten minutes later).
     */
    dispose(): void {
        const abandoned = this.canGoBack;
        this.#gen++;
        this.#stopTimer();
        this.#listeners.clear();
        if (abandoned) {
            this.#backend.request<JsonValue>('gateway', 'registration', { acc: this.#acc, jid: this.#jid }).catch(() => {
                // Gone already, or offline: the gateway's own timeout drops it.
            });
        }
    }

    /** A form answered (by the get, or in a refusal that carries the next one). */
    #take(r: Record<string, JsonValue>, error: string): void {
        const form = r.form && typeof r.form === 'object' ? (r.form as unknown as WireForm) : null;
        const url = String(r.url ?? '');
        const instructions = String(r.instructions ?? '') || form?.instructions || '';
        if (!form?.fields?.length) {
            this.#patch({
                phase: 'failed',
                form: null,
                instructions,
                url,
                error: url ? t('This gateway links on the web: {url}', { url }) : error || instructions || t('The gateway asks nothing to link.'),
            });
            return;
        }
        const media = (r.media && typeof r.media === 'object' ? r.media : {}) as RegistrationState['media'];
        // An error that only repeats the instructions says nothing more; on a
        // stage only waited on (a QR code) the error's text is the gateway's
        // "scan the code" (XEP-0077 3.3's what-is-wanted), never a refusal.
        if (stageStep(form) === 'method') this.#first = { form, instructions };
        const said = error && error !== instructions && !waitingStage(form) ? error : '';
        this.#patch({ phase: 'form', form, media, instructions, url, error: said });
        if (waitingStage(form)) {
            const gen = this.#gen;
            this.#timer = setTimeout(() => {
                this.#timer = null;
                if (gen === this.#gen) this.submit();
            }, AUTO_ROUND_MS);
        }
    }

    #stopTimer(): void {
        if (this.#timer) clearTimeout(this.#timer);
        this.#timer = null;
    }

    #patch(part: Partial<RegistrationState>): void {
        this.#state = { ...this.#state, ...part };
        for (const fn of [...this.#listeners]) fn(this.#state);
    }
}

function blank(phase: RegistrationPhase): RegistrationState {
    return { phase, form: null, media: {}, instructions: '', error: '', url: '' };
}

/**
 * Unlink: XEP-0077's <remove/> (`gateway unregister`), after which libtacky
 * takes the gateway and its contacts out of the roster (XEP-0100 4.3).
 */
export async function unregister(backend: Backend, acc: string, jid: string): Promise<void> {
    await backend.request<JsonValue>('gateway', 'unregister', { acc, jid });
}
