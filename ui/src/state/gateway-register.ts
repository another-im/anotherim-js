import type { Backend } from '../protocol/backend.js';
import type { JsonValue } from '../protocol/frames.js';
import { formValues, type WireForm } from './forms.js';
import { gateways, REGISTER_NS } from './gateways.js';
import { reason } from './reason.js';
import { onStoreOpen, type Store } from './store.js';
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
 * command (tackygram's docs/linking.md): `https://ns.another.im/gateway-login/1`,
 * and the older names a gateway on a server not yet updated still sends: the
 * `urn:tacky:gateway-login:1` of before the 2026-11 rename and the
 * `urn:tackygram:login:1` of before tackygram 0.3.5.
 */
export const GATEWAY_LOGIN_FORMS: readonly string[] = ['https://ns.another.im/gateway-login/1', 'urn:tacky:gateway-login:1', 'urn:tackygram:login:1'];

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

    /** Ask the gateway for its form (again, to start over). */
    start(): void {
        this.#stopTimer();
        const gen = ++this.#gen;
        this.#patch({ ...blank('asking') });
        this.#backend.request<Record<string, JsonValue>>('gateway', 'registration', { acc: this.#acc, jid: this.#jid }).then(
            (r) => {
                if (gen !== this.#gen) return;
                if (r?.registered === true) {
                    this.#patch({ phase: 'already', instructions: String(r.instructions ?? ''), form: null });
                    this.#onRegistered();
                    return;
                }
                this.#take(r ?? {}, '');
            },
            (err: unknown) => {
                if (gen === this.#gen) this.#patch({ phase: 'failed', error: reason(err) });
            },
        );
    }

    /**
     * Go on from a stage a page before this one had up (`linkSession`'s
     * restore after a reload): drawn as it was answered, nothing asked of
     * the gateway, whose login is still at that stage.
     */
    resume(form: WireForm, instructions: string): void {
        this.#stopTimer();
        ++this.#gen;
        this.#take({ form: form as unknown as JsonValue, instructions }, '');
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
     * A gateway's login may be under way: a later stage is up (a QR code to
     * scan, a code to type), or the choice of method has gone and is not
     * answered yet.
     */
    get loginUnderWay(): boolean {
        const s = this.#state;
        if ((s.phase !== 'form' && s.phase !== 'sending') || !s.form) return false;
        const step = stageStep(s.form);
        return step !== '' && (step !== 'method' || s.phase === 'sending');
    }

    /**
     * The sheet went away (Cancel, Esc, the back gesture): nothing more is
     * drawn. A login left half way (a QR code, a code asked for) is dropped
     * at the gateway by a fresh get, whose answer goes nowhere: tackygram
     * cancels the login a registration starts over from (0.3.13 either
     * method, 0.3.6 a QR one), so the next Link starts at the choice of QR
     * code or phone number (#55, #63).
     */
    dispose(): void {
        const abandoned = this.loginUnderWay;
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

// -- the Link sheet's session ----------------------------------------------

/**
 * A registration lives as long as its Link sheet is open, not as long as
 * the sheet's element: an element drawn again (the overlays rebuilt as the
 * shell's gate comes and goes) takes the registration under way, and only
 * the sheet closed ends it. A new one would ask the gateway afresh, which
 * is how tackygram starts a login over: the phone's code asked again, and
 * the one the user went to read in Telegram void (PHONE_CODE_INVALID, r12).
 */
interface LinkSession {
    ctl: GatewayRegistration;
    /** The gateway's row reads no registration meanwhile (`Gateways.linking`). */
    unhold: () => void;
}

function linkKey(acc: string, jid: string): string {
    return `${acc.toLowerCase()}\n${jid.toLowerCase()}`;
}

function sessions(store: Store): Map<string, LinkSession> {
    return store.feature('gateway-link-sessions', () => new Map<string, LinkSession>());
}

/**
 * The registration of the Link sheet open on (`acc`, `jid`): the one under
 * way, else a new one, which asks the gateway for its form -- or, with
 * `kept`, goes on from the stage a reloaded page had up.
 */
export function linkSession(store: Store, acc: string, jid: string, name = '', kept?: KeptLink): GatewayRegistration {
    const all = sessions(store);
    const key = linkKey(acc, jid);
    const live = all.get(key);
    if (live) return live.ctl;
    const unhold = gateways(store).linking(acc, jid);
    const ctl = new GatewayRegistration(store.backend, acc, jid, () => gateways(store).setRegistered(acc, jid, true));
    all.set(key, { ctl, unhold });
    // Kept for a page reloaded mid-login (the messages closed as an Android
    // phone with no secure lock leaves the app for Telegram, a Mac's sleep):
    // what the gateway sent, never what was typed.
    ctl.subscribe((s) => {
        if (ctl.loginUnderWay && s.form) keepLink({ v: 1, acc, jid, name, form: withoutSecrets(s.form), instructions: s.instructions, at: Date.now() });
        else if (s.phase !== 'sending') dropKeptLink();
    });
    if (kept) ctl.resume(kept.form, kept.instructions);
    else ctl.start();
    return ctl;
}

/** The Link sheet on (`acc`, `jid`) closed: its registration ends (a login half way is dropped, `dispose`). */
export function endLinkSession(store: Store, acc: string, jid: string): void {
    const all = sessions(store);
    const key = linkKey(acc, jid);
    const live = all.get(key);
    if (!live) return;
    all.delete(key);
    live.ctl.dispose();
    live.unhold();
    dropKeptLink();
}

/** Whether a Link sheet on (`acc`, `jid`) is open in `store.ui`. */
export function linkSheetOpen(store: Store, acc: string, jid: string): boolean {
    return store.ui.state.sheets.some(
        (s) =>
            s.kind === 'gateway-register' &&
            String(s.props.jid ?? '').toLowerCase() === jid.toLowerCase() &&
            String(s.props.acc ?? store.state.activeAccount).toLowerCase() === acc.toLowerCase(),
    );
}

// -- over a reload ----------------------------------------------------------

/** A login under way, kept in this window's sessionStorage for the page a reload brings. */
export interface KeptLink {
    v: 1;
    acc: string;
    jid: string;
    name: string;
    form: WireForm;
    instructions: string;
    at: number;
}

export const KEPT_LINK_KEY = 'anotherim.gatewayLink';

/** How long a kept login is gone on from; tackygram drops a login left longer itself. */
export const KEPT_LINK_MS = 10 * 60_000;

/** The form with nothing secret in it: a value the gateway put in a code, password or private field is not kept. */
function withoutSecrets(form: WireForm): WireForm {
    const secret = (f: WireForm['fields'][number]) => f.type === 'text-private' || /^(code|password|pin)$/i.test(f.var ?? '');
    return { ...form, fields: form.fields.map((f) => (secret(f) ? { ...f, value: [] } : f)) };
}

function session(): Storage | null {
    try {
        return typeof sessionStorage === 'undefined' ? null : sessionStorage;
    } catch {
        return null;
    }
}

function keepLink(kept: KeptLink): void {
    try {
        session()?.setItem(KEPT_LINK_KEY, JSON.stringify(kept));
    } catch {
        // A storage that refuses: a reload starts the link over, as before.
    }
}

function dropKeptLink(): void {
    try {
        session()?.removeItem(KEPT_LINK_KEY);
    } catch {
        // Nothing kept, then.
    }
}

/** What the last page kept, taken once (read and removed); null when none, or too old. */
export function takeKeptLink(now = Date.now()): KeptLink | null {
    try {
        const s = session();
        const raw = s?.getItem(KEPT_LINK_KEY);
        s?.removeItem(KEPT_LINK_KEY);
        const k = raw ? (JSON.parse(raw) as Partial<KeptLink>) : null;
        if (k?.v !== 1 || typeof k.acc !== 'string' || typeof k.jid !== 'string' || !Array.isArray(k.form?.fields)) return null;
        if (typeof k.at !== 'number' || now - k.at > KEPT_LINK_MS || k.at > now) return null;
        return { v: 1, acc: k.acc, jid: k.jid, name: String(k.name ?? ''), form: k.form, instructions: String(k.instructions ?? ''), at: k.at };
    } catch {
        return null;
    }
}

/**
 * A page reloaded with a login under way: the Link sheet opens again at
 * the stage it had up (the code the user went to Telegram for), and the
 * gateway is asked nothing that would start the login over.
 */
export function restoreLink(store: Store, kept: KeptLink | null = takeKeptLink()): void {
    if (!kept) return;
    linkSession(store, kept.acc, kept.jid, kept.name, kept);
    store.ui.open('gateway-register', { acc: kept.acc, jid: kept.jid, name: kept.name });
}

onStoreOpen((store) => restoreLink(store));

/**
 * Unlink: XEP-0077's <remove/> (`gateway unregister`), after which libtacky
 * takes the gateway and its contacts out of the roster (XEP-0100 4.3).
 */
export async function unregister(backend: Backend, acc: string, jid: string): Promise<void> {
    await backend.request<JsonValue>('gateway', 'unregister', { acc, jid });
}
