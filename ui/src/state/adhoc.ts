import type { Backend } from '../protocol/backend.js';
import type { JsonValue } from '../protocol/frames.js';
import { formValues, type WireForm } from './forms.js';
import { reason } from './reason.js';
import { t } from '../i18n/index.js';

export interface AdhocNote {
    /** `info`, `warn` or `error`. */
    type: string;
    body: string;
}

export interface AdhocState {
    /** What the service offers, once listed: `[{node, name}]`. */
    commands: Array<{ node: string; name: string }>;
    /** The command running, or '' while the list is showing. */
    node: string;
    /** `idle` before a command runs; then the stage's own word: executing, completed, canceled; `failed` on an error. */
    status: string;
    actions: string[];
    /** The action Enter means, highlighted. */
    defaultAction: string;
    notes: AdhocNote[];
    form: WireForm | null;
    /** XEP-0231 payloads the stage's form refers to, keyed by field var. */
    media: Record<string, { type?: string; data?: string }>;
    busy: boolean;
    error: string;
}

/**
 * One XEP-0050 command against one service, stage by stage: `AdhocCommand.cpp`.
 *
 * The first `execute` names only the node. Every later one carries the
 * session, the action, and -- when the stage showed a form -- the form as
 * received with the answers, which tacky fills in over it. A command is the
 * user's own doing, so nothing is re-asked on reconnect; a session left
 * executing when the sheet goes away is cancelled, or the service would wait
 * for us for good.
 */
export class AdhocCommand {
    #backend: Backend;
    #acc: string;
    #service: string;
    #session = '';
    #state: AdhocState = blank();
    #listeners = new Set<(s: AdhocState) => void>();
    #listing = false;
    #stepping = false;
    #gen = 0;

    constructor(backend: Backend, acc: string, service: string) {
        this.#backend = backend;
        this.#acc = acc;
        this.#service = service;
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
                (v) => this.#patch({ commands: commandsOf(v) }),
                (err: unknown) => this.#patch({ error: reason(err) }),
            )
            .finally(() => {
                this.#listing = false;
                this.#busy();
            });
    }

    start(node: string): void {
        if (!node) return;
        this.reset();
        this.#patch({ node });
        this.#send('execute', null);
    }

    /** One of the stage's actions, with the answers when the stage has a form. */
    act(action: string, answers: Record<string, string[]> = {}): void {
        if (!this.#state.node) return;
        this.#send(action, answers);
    }

    /** Cancel a session still executing; with none, go back to the list. */
    cancel(): void {
        if (this.#session && this.#state.status === 'executing') this.#send('cancel', null);
        else this.reset();
    }

    /**
     * The sheet went away. The session is cancelled by notify, as the Qt
     * destructor does: nobody is left to read an answer.
     */
    dispose(): void {
        if (this.#session && this.#state.status === 'executing') {
            this.#backend.notify('adhoc', 'execute', {
                acc: this.#acc,
                jid: this.#service,
                node: this.#state.node,
                sessionid: this.#session,
                action: 'cancel',
            });
        }
        this.#gen++;
        this.#listeners.clear();
    }

    reset(): void {
        this.#gen++;
        this.#stepping = false;
        this.#session = '';
        const { commands } = this.#state;
        this.#patch({ ...blank(), commands });
        this.#busy();
    }

    #send(action: string, answers: Record<string, string[]> | null): void {
        if (!this.#acc || !this.#service) {
            this.#patch({ error: t('Not connected.') });
            return;
        }
        if (this.#stepping) return;
        const args: Record<string, JsonValue> = { acc: this.#acc, jid: this.#service, node: this.#state.node };
        if (this.#session) args.sessionid = this.#session;
        // The first call is a bare execute; after that the action always goes.
        if (action !== 'execute' || this.#session) args.action = action;
        const form = this.#state.form;
        if (answers && form?.fields?.length) {
            args.form = form as unknown as JsonValue;
            args.values = formValues(form, answers);
        }
        const gen = this.#gen;
        this.#stepping = true;
        this.#patch({ error: '' });
        this.#busy();
        this.#backend
            .request<JsonValue>('adhoc', 'execute', args)
            .then(
                (stage) => gen === this.#gen && this.#apply((stage ?? {}) as Record<string, JsonValue>),
                (err: unknown) => gen === this.#gen && this.#patch({ status: 'failed', error: reason(err) }),
            )
            .finally(() => {
                if (gen !== this.#gen) return;
                this.#stepping = false;
                this.#busy();
            });
    }

    #apply(stage: Record<string, JsonValue>): void {
        const status = String(stage.status ?? '') || 'completed';
        const actions = Array.isArray(stage.actions) ? stage.actions.map(String) : [];
        const form = stage.form as unknown as WireForm | undefined;
        this.#session = status === 'executing' ? String(stage.sessionid ?? '') : '';
        this.#patch({
            status,
            node: String(stage.node ?? '') || this.#state.node,
            actions,
            defaultAction: String(stage.default ?? '') || actions[0] || '',
            notes: Array.isArray(stage.notes)
                ? stage.notes.map((n) => {
                      const m = (n ?? {}) as Record<string, JsonValue>;
                      return { type: String(m.type ?? 'info'), body: String(m.body ?? '') };
                  })
                : [],
            form: form?.fields?.length ? form : null,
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
    };
}

function commandsOf(v: JsonValue): Array<{ node: string; name: string }> {
    if (!Array.isArray(v)) return [];
    return v.map((c) => {
        const m = (c ?? {}) as Record<string, JsonValue>;
        const node = String(m.node ?? '');
        return { node, name: String(m.name ?? '') || node };
    });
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
