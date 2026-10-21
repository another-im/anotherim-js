import type { Backend } from '../protocol/backend.js';
import type { JsonValue } from '../protocol/frames.js';
import { formValues, readOnlyForm, type WireForm } from './forms.js';
import { reason } from './reason.js';
import { t } from '../i18n/index.js';

export interface AdhocNote {
    /** `info`, `warn` or `error`. */
    type: string;
    body: string;
}

/** One command a service lists (`adhoc list`): its node, its name, and the JID that runs it. */
export interface AdhocItem {
    node: string;
    name: string;
    /** The item's own JID; the service's when the list named none. `adhoc execute` goes here. */
    jid: string;
}

export interface AdhocState {
    /** What the service offers, once listed. */
    commands: AdhocItem[];
    /** The command running, or '' while the list is showing. */
    node: string;
    /** `idle` before a command runs; then the stage's own word: executing, completed, canceled; `failed` on an error. */
    status: string;
    /** Never empty while executing: a stage that names none is `execute` (XEP-0050 §3.4). */
    actions: string[];
    /** The action Enter means, highlighted. */
    defaultAction: string;
    notes: AdhocNote[];
    form: WireForm | null;
    /** XEP-0231 payloads the stage's form refers to, keyed by field var. */
    media: Record<string, { type?: string; data?: string }>;
    busy: boolean;
    error: string;
    /**
     * The XEP-0050 or stanza condition of a failed request (`bad-sessionid`,
     * `session-expired`, `item-not-found`, ...), '' when the error named none.
     */
    condition: string;
}

/** The stage words after which there is nothing left to do but go back. */
export const FINAL = new Set(['completed', 'canceled', 'failed']);

/**
 * One XEP-0050 command against one service, stage by stage: `AdhocCommand.cpp`.
 *
 * The first `execute` names only the node. Every later one carries the
 * session, the action, and -- when the stage showed a form -- the form as
 * received with the answers, which tacky fills in over it. A command is the
 * user's own doing, so nothing is re-asked on reconnect; a session left
 * executing when the sheet goes away is cancelled, or the service would wait
 * for us for good.
 *
 * Every stage is one request in flight at a time. A cancel (from the sheet,
 * or the sheet closing) while one is out is remembered and sent the moment
 * the reply lands, if the reply still leaves a session open: sending it
 * alongside would race the service for the same session.
 */
export class AdhocCommand {
    #backend: Backend;
    #acc: string;
    #service: string;
    /** Where the running command's stanzas go: the item's JID, else the service. */
    #target: string;
    #session = '';
    #state: AdhocState = blank();
    #listeners = new Set<(s: AdhocState) => void>();
    #listing = false;
    #stepping = false;
    /** A cancel asked for while a request was out; `notify` when the sheet is gone. */
    #pendingCancel: '' | 'request' | 'notify' = '';
    #gen = 0;

    constructor(backend: Backend, acc: string, service: string) {
        this.#backend = backend;
        this.#acc = acc;
        this.#service = service;
        this.#target = service;
    }

    get state(): AdhocState {
        return this.#state;
    }

    subscribe(fn: (s: AdhocState) => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    listCommands(): void {
        if (!this.#acc || !this.#service || this.#listing) return;
        this.#listing = true;
        this.#busy();
        this.#backend
            .request<JsonValue>('adhoc', 'list', { acc: this.#acc, jid: this.#service })
            .then(
                (v) => this.#patch({ commands: commandsOf(v, this.#service), error: '', condition: '' }),
                (err: unknown) => this.#patch({ error: reason(err), condition: conditionOf(reason(err)) }),
            )
            .finally(() => {
                this.#listing = false;
                this.#busy();
            });
    }

    /**
     * Run one command: by its node, at the JID the list gave it (else the
     * service's). `at` names that JID when the list was read elsewhere, as
     * Service discovery does before opening the sheet on one command.
     */
    start(node: string, at = ''): void {
        if (!node) return;
        this.reset();
        this.#target = this.#state.commands.find((c) => c.node === node)?.jid || at || this.#service;
        this.#patch({ node });
        this.#send('execute', null);
    }

    /** One of the stage's actions, with the answers when the stage has a form. */
    act(action: string, answers: Record<string, string[]> = {}): void {
        if (!this.#state.node) return;
        this.#send(action, answers);
    }

    /**
     * Cancel a session still executing; with none, go back to the list. While
     * a request is out, the cancel waits for its reply.
     */
    cancel(): void {
        if (this.#stepping) {
            if (!this.#pendingCancel) this.#pendingCancel = 'request';
            return;
        }
        if (this.#session && this.#state.status === 'executing') this.#send('cancel', null);
        else this.reset();
    }

    /**
     * The sheet went away. The session is cancelled by notify, as the Qt
     * destructor does: nobody is left to read an answer. With a request still
     * out, the cancel goes when its reply says what session is open.
     */
    dispose(): void {
        if (this.#stepping) {
            this.#pendingCancel = 'notify';
        } else if (this.#session && this.#state.status === 'executing') {
            this.#notifyCancel(this.#session, this.#state.node, this.#target);
        }
        this.#gen++;
        this.#listeners.clear();
    }

    /** Back to the list, whatever the command ended as. */
    reset(): void {
        this.#gen++;
        this.#stepping = false;
        this.#pendingCancel = '';
        this.#session = '';
        this.#target = this.#service;
        const { commands } = this.#state;
        this.#patch({ ...blank(), commands });
        this.#busy();
    }

    #send(action: string, answers: Record<string, string[]> | null): void {
        if (!this.#acc || !this.#service) {
            this.#patch({ error: t('Not connected.'), condition: '' });
            return;
        }
        if (this.#stepping) return;
        const node = this.#state.node;
        const target = this.#target;
        const args: Record<string, JsonValue> = { acc: this.#acc, jid: target, node };
        if (this.#session) args.sessionid = this.#session;
        // The first call is a bare execute; after that the action always goes.
        if (action !== 'execute' || this.#session) args.action = action;
        const form = this.#state.form;
        if (answers && form?.fields?.length && !readOnlyForm(form)) {
            args.form = form as unknown as JsonValue;
            args.values = formValues(form, answers);
        }
        const gen = this.#gen;
        this.#stepping = true;
        this.#patch({ error: '', condition: '' });
        this.#busy();
        this.#backend.request<JsonValue>('adhoc', 'execute', args).then(
            (stage) => {
                const m = (stage ?? {}) as Record<string, JsonValue>;
                this.#stepping = false;
                if (gen !== this.#gen) {
                    // The sheet is gone (or the command was reset) with this
                    // reply out: a session it left open is closed by notify.
                    const open = String(m.status ?? '') === 'executing' ? String(m.sessionid ?? '') : '';
                    if (this.#pendingCancel === 'notify' && open) this.#notifyCancel(open, node, target);
                    if (this.#pendingCancel === 'notify') this.#pendingCancel = '';
                    return;
                }
                this.#apply(m);
                this.#busy();
                this.#settlePendingCancel();
            },
            (err: unknown) => {
                this.#stepping = false;
                if (gen !== this.#gen) {
                    if (this.#pendingCancel === 'notify') this.#pendingCancel = '';
                    return;
                }
                // An error ends the session: the service will not take
                // another action on it (bad-sessionid, session-expired, ...).
                const text = reason(err);
                this.#session = '';
                this.#pendingCancel = '';
                this.#patch({ status: 'failed', error: text, condition: conditionOf(text), actions: [], defaultAction: '' });
                this.#busy();
            },
        );
    }

    /** A cancel that waited for the reply: sent now, or moot if nothing is executing. */
    #settlePendingCancel(): void {
        const pending = this.#pendingCancel;
        this.#pendingCancel = '';
        if (!pending) return;
        if (this.#session && this.#state.status === 'executing') this.#send('cancel', null);
        else if (pending === 'request') this.reset();
    }

    #notifyCancel(sessionid: string, node: string, jid: string): void {
        this.#backend.notify('adhoc', 'execute', { acc: this.#acc, jid, node, sessionid, action: 'cancel' });
    }

    #apply(stage: Record<string, JsonValue>): void {
        const status = String(stage.status ?? '') || 'completed';
        let actions = Array.isArray(stage.actions) ? stage.actions.map(String).filter(Boolean) : [];
        // XEP-0050 §3.4: a stage without <actions/> is executed, then done.
        if (status === 'executing' && !actions.length) actions = ['execute'];
        const form = stage.form as unknown as WireForm | undefined;
        this.#session = status === 'executing' ? String(stage.sessionid ?? '') : '';
        const def = String(stage.default ?? '');
        this.#patch({
            status,
            node: String(stage.node ?? '') || this.#state.node,
            actions,
            defaultAction: actions.includes(def) ? def : actions[0] || '',
            notes: Array.isArray(stage.notes)
                ? stage.notes.map((n) => {
                      const m = (n ?? {}) as Record<string, JsonValue>;
                      return { type: String(m.type ?? 'info'), body: String(m.body ?? m.text ?? '') };
                  })
                : [],
            form: form && typeof form === 'object' && (form.fields?.length || form.reported?.length) ? form : null,
            media: (stage.media && typeof stage.media === 'object' ? stage.media : {}) as AdhocState['media'],
        });
    }

    #busy(): void {
        const busy = this.#listing || this.#stepping;
        if (busy !== this.#state.busy) this.#patch({ busy });
    }

    #patch(part: Partial<AdhocState>): void {
        this.#state = { ...this.#state, ...part };
        for (const fn of [...this.#listeners]) fn(this.#state);
    }
}

function blank(): AdhocState {
    return {
        commands: [],
        node: '',
        status: 'idle',
        actions: [],
        defaultAction: '',
        notes: [],
        form: null,
        media: {},
        busy: false,
        error: '',
        condition: '',
    };
}

/** A service's commands (`adhoc list`), for a view that lists them without running one. */
export async function listCommands(backend: Backend, acc: string, service: string): Promise<AdhocItem[]> {
    return commandsOf(await backend.request<JsonValue>('adhoc', 'list', { acc, jid: service }), service);
}

function commandsOf(v: JsonValue, service: string): AdhocItem[] {
    if (!Array.isArray(v)) return [];
    return v.map((c) => {
        const m = (c ?? {}) as Record<string, JsonValue>;
        const node = String(m.node ?? '');
        return { node, name: String(m.name ?? '') || node, jid: String(m.jid ?? '') || service };
    });
}

/**
 * The condition an error reply names. tacky words a stanza error as the
 * error's text, or as "<what failed> (<condition>)" when the stanza carried
 * no text (adhoc.tcl `Fail`); a bare condition is one too.
 */
export function conditionOf(text: string): string {
    const m = /\(([a-z][a-z-]*)\)\s*$/.exec(text.trim());
    if (m) return m[1]!;
    return /^[a-z]+(-[a-z]+)+$/.test(text.trim()) ? text.trim() : '';
}

/** The button words for an action (`CommandSheet.qml` `labelFor`). */
export function actionLabel(action: string): string {
    switch (action) {
        case 'next':
            return t('Next');
        case 'prev':
            return t('Back');
        case 'complete':
            return t('Finish');
        case 'execute':
            return t('Run');
        default:
            return action;
    }
}

/**
 * Run one command to its end with no sheet: every stage that asks is
 * answered with `answers` (over its form as received) and moved on with
 * `complete` where offered, else the stage's default; a stage that asks
 * nothing is executed. Resolves with the completed stage's notes; rejects
 * with the service's words on an error, a cancel, or a completed stage
 * whose note is an error. A command that will not end in `maxSteps` stages
 * is cancelled. For a command that is a setting, as the people directory's
 * `list` and `unlist` are (state/directory-listing.ts).
 */
export async function runCommand(
    backend: Backend,
    acc: string,
    jid: string,
    node: string,
    answers: Record<string, string[]> = {},
    maxSteps = 4,
): Promise<AdhocNote[]> {
    let stage = (await backend.request<JsonValue>('adhoc', 'execute', { acc, jid, node })) as Record<string, JsonValue> | null;
    for (let step = 0; ; step++) {
        const m = stage ?? {};
        const status = String(m.status ?? '') || 'completed';
        const notes: AdhocNote[] = Array.isArray(m.notes)
            ? m.notes.map((n) => {
                  const x = (n ?? {}) as Record<string, JsonValue>;
                  return { type: String(x.type ?? 'info'), body: String(x.body ?? x.text ?? '') };
              })
            : [];
        if (status === 'completed') {
            const bad = notes.find((n) => n.type === 'error');
            if (bad) throw new Error(bad.body);
            return notes;
        }
        if (status !== 'executing') throw new Error(t('The command did not finish.'));
        const sessionid = String(m.sessionid ?? '');
        if (step >= maxSteps) {
            backend.notify('adhoc', 'execute', { acc, jid, node, sessionid, action: 'cancel' });
            throw new Error(t('The command did not finish.'));
        }
        const actions = Array.isArray(m.actions) ? m.actions.map(String).filter(Boolean) : [];
        const action = actions.includes('complete') ? 'complete' : String(m.default ?? '') || actions[0] || 'execute';
        const args: Record<string, JsonValue> = { acc, jid, node, sessionid, action };
        const form = m.form as unknown as WireForm | undefined;
        if (form && typeof form === 'object' && form.fields?.length && !readOnlyForm(form)) {
            args.form = form as unknown as JsonValue;
            args.values = formValues(form, answers);
        }
        stage = (await backend.request<JsonValue>('adhoc', 'execute', args)) as Record<string, JsonValue> | null;
    }
}
