import type { Backend } from '../protocol/backend.js';
import type { JsonValue } from '../protocol/frames.js';
import { t } from '../i18n/index.js';
import { errorText } from './observable.js';
import type { WireField, WireForm } from './forms.js';

/*
 * A room's configuration (XEP-0045 §10.2): the owner form `muc get_config`
 * hands over, its everyday questions drawn as the app's own rows -- as
 * Conversations draws its room configuration, a few plain switches with
 * its own words -- and the rest of the server's form under them, drawn as
 * any data form (`<aim-data-form>`). Saving sends the server's own form
 * back with the answers in it (`muc set_config`): every field it sent, its
 * hidden ones (FORM_TYPE) as they came, none it did not.
 */

/** How a first-class field is drawn: a switch, a line of text, or a pick. */
export type CommonKind = 'switch' | 'text' | 'choice';

export interface CommonSpec {
    /** The vars that mean it: the registry's, and a server's older spelling. */
    vars: string[];
    kind: CommonKind;
    /** Which card it sits in. */
    group: 'about' | 'access' | 'inside';
    title: string;
    subtitle?: string;
}

/**
 * The first-class fields, in the order they are drawn. The words are the
 * app's (XEP-0045 §15.5.3's registry names the vars); a field the server's
 * form lacks is simply not drawn.
 */
export const COMMON: readonly CommonSpec[] = [
    { vars: ['muc#roomconfig_roomname'], kind: 'text', group: 'about', title: t('Name') },
    { vars: ['muc#roomconfig_roomdesc'], kind: 'text', group: 'about', title: t('Description') },
    {
        vars: ['muc#roomconfig_membersonly'],
        kind: 'switch',
        group: 'access',
        title: t('Members only'),
        subtitle: t('Only people made members can join. Off, anyone with the address can.'),
    },
    {
        vars: ['muc#roomconfig_publicroom'],
        kind: 'switch',
        group: 'access',
        title: t('Listed publicly'),
        subtitle: t("Shown in the server's list of rooms, for anyone to find."),
    },
    {
        vars: ['muc#roomconfig_persistentroom'],
        kind: 'switch',
        group: 'access',
        title: t('Keep when empty'),
        subtitle: t('The room stays when the last person leaves. Off, it goes with them.'),
    },
    { vars: ['muc#roomconfig_maxusers'], kind: 'choice', group: 'access', title: t('Most people at once') },
    {
        vars: ['muc#roomconfig_moderatedroom', 'muc#roomconfig_moderated'],
        kind: 'switch',
        group: 'inside',
        title: t('Moderated'),
        subtitle: t('Only people given a voice can write. Newcomers are visitors until then.'),
    },
    { vars: ['muc#roomconfig_whois'], kind: 'choice', group: 'inside', title: t('Who sees real addresses') },
    { vars: ['muc#roomconfig_allowinvites'], kind: 'switch', group: 'inside', title: t('Anyone can invite people') },
    { vars: ['muc#roomconfig_changesubject'], kind: 'switch', group: 'inside', title: t('Anyone can change the subject') },
    {
        vars: ['muc#roomconfig_mam', 'mam'],
        kind: 'switch',
        group: 'inside',
        title: t('Keep message history'),
        subtitle: t('The room archives its messages, for newcomers and your other devices.'),
    },
];

/** A first-class field the form has: its spec and the server's field. */
export interface CommonField {
    spec: CommonSpec;
    field: WireField;
    /** The field's var, which the answer is keyed by. */
    var: string;
}

/** Our words for the options the registry names; anything else keeps the server's label. */
const OPTION_WORDS: Record<string, Record<string, string>> = {
    'muc#roomconfig_whois': { moderators: t('Moderators'), anyone: t('Everyone') },
};

/** An option's label for a first-class pick. */
export function optionLabel(v: string, value: string, label: string): string {
    return OPTION_WORDS[v]?.[value] ?? label ?? value;
}

/**
 * The form split for drawing: the first-class fields it has, in COMMON's
 * order (a field drawn first-class only when its type is what the row
 * expects, else it stays with the rest), and the rest of the form, hidden
 * fields and all, for `<aim-data-form>`.
 */
export function splitConfig(wire: WireForm | null | undefined): { common: CommonField[]; rest: WireForm | null } {
    if (!wire) return { common: [], rest: null };
    const fields = wire.fields ?? [];
    const taken = new Set<WireField>();
    const common: CommonField[] = [];
    for (const spec of COMMON) {
        const field = fields.find((f) => !!f.var && spec.vars.includes(f.var) && fits(spec.kind, f.type || 'text-single'));
        if (!field) continue;
        taken.add(field);
        common.push({ spec, field, var: field.var! });
    }
    const left = fields.filter((f) => !taken.has(f));
    const rest: WireForm = { ...wire, fields: left };
    // The title and instructions are drawn over the whole sheet, not the rest.
    delete rest.title;
    delete rest.instructions;
    return { common, rest };
}

function fits(kind: CommonKind, type: string): boolean {
    switch (kind) {
        case 'switch':
            return type === 'boolean';
        case 'text':
            return type === 'text-single' || type === 'text-multi';
        case 'choice':
            return type === 'list-single' || type === 'text-single';
    }
}

/** Whether the rest of the form has anything to draw (a hidden FORM_TYPE alone has not). */
export function restShown(rest: WireForm | null): boolean {
    return !!rest?.fields.some((f) => (f.type || 'text-single') !== 'hidden');
}

/** The server's answers, keyed by var, a list each: where the sheet's switches start. */
export function seedAnswers(wire: WireForm | null | undefined): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const f of wire?.fields ?? []) if (f.var) out[f.var] = [...(f.value ?? [])];
    return out;
}

export function truthy(v: string[] | undefined): boolean {
    const s = v?.[0]?.trim().toLowerCase();
    return s === '1' || s === 'true';
}

/**
 * The form that goes back: the server's own, `submit`, each field it sent
 * with a var (a fixed one is its prose, and goes nowhere) carrying its
 * answer -- a hidden one always as it came -- a boolean as 1 or 0, nothing
 * added. libtacky's `forms::serialize` writes it as it is.
 */
export function configSubmit(wire: WireForm, answers: Record<string, string[]>): WireForm {
    const fields: WireField[] = [];
    for (const f of wire.fields ?? []) {
        const type = f.type || 'text-single';
        if (!f.var || type === 'fixed') continue;
        let value = type === 'hidden' ? [...(f.value ?? [])] : [...(answers[f.var] ?? f.value ?? [])];
        if (type === 'boolean') value = [truthy(value) ? '1' : '0'];
        else if (!MULTI.has(type)) value = value.length ? [value[0]!] : [];
        fields.push({ var: f.var, type, value });
    }
    return { type: 'submit', fields };
}

const MULTI = new Set(['list-multi', 'jid-multi', 'text-multi']);

/** Whether anything was changed from what the server sent. */
export function configChanged(wire: WireForm | null | undefined, answers: Record<string, string[]>): boolean {
    if (!wire) return false;
    const sent = configSubmit(wire, seedAnswers(wire));
    const now = configSubmit(wire, answers);
    return JSON.stringify(sent.fields) !== JSON.stringify(now.fields);
}

/** Every required field answered (XEP-0004 §3.2); a hidden one is the server's. */
export function configMissing(wire: WireForm | null | undefined, answers: Record<string, string[]>): string[] {
    const out: string[] = [];
    for (const f of wire?.fields ?? []) {
        const type = f.type || 'text-single';
        if (!f.required || !f.var || type === 'hidden' || type === 'fixed') continue;
        const v = answers[f.var] ?? f.value ?? [];
        if (type === 'boolean' ? !truthy(v) : !v.some((s) => s.trim() !== '')) out.push(f.label || f.var);
    }
    return out;
}

export type ConfigPhase = 'loading' | 'form' | 'saving' | 'saved' | 'failed';

export interface ConfigState {
    phase: ConfigPhase;
    form: WireForm | null;
    /** The room's refusal: of the form (`failed`), or of the answers (back at `form`). */
    error: string;
}

/**
 * One room's configuration, asked and answered: `load` asks the room for
 * its form, `save` sends the answers. Only an owner is given the form
 * (XEP-0045 §10.2); anyone else is told so by the room, in its words.
 */
export class RoomConfig {
    #backend: Backend;
    #acc: string;
    #room: string;
    #state: ConfigState = { phase: 'loading', form: null, error: '' };
    #listeners = new Set<(s: ConfigState) => void>();
    #gen = 0;

    /**
     * A Delta Chat group's rename (`chatmail rename_group`): its gateway's
     * form shows the name as fixed, the group's settings being its members'
     * to change in their own mail; with this the name is drawn editable and
     * saved through it, and nothing else of the form is sent.
     */
    #rename: ((name: string) => Promise<void>) | undefined;

    constructor(backend: Backend, acc: string, room: string, rename?: (name: string) => Promise<void>) {
        this.#backend = backend;
        this.#acc = acc;
        this.#room = room.replace(/\?join$/, '');
        this.#rename = rename;
    }

    get state(): ConfigState {
        return this.#state;
    }

    get room(): string {
        return this.#room;
    }

    subscribe(fn: (s: ConfigState) => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    dispose(): void {
        this.#gen++;
        this.#listeners.clear();
    }

    load(): void {
        const gen = ++this.#gen;
        this.#patch({ phase: 'loading', form: null, error: '' });
        this.#backend.request<JsonValue>('muc', 'get_config', { acc: this.#acc, jid: this.#room }).then(
            (r) => {
                if (gen !== this.#gen) return;
                let form = r && typeof r === 'object' && !Array.isArray(r) ? (r as unknown as WireForm) : null;
                if (form && this.#rename) {
                    form = { ...form, fields: (form.fields ?? []).map((f) => (f.var === 'muc#roomconfig_roomname' ? { ...f, type: 'text-single' } : f)) };
                }
                if (!form?.fields?.length) this.#patch({ phase: 'failed', error: t('The room sent no settings to change.') });
                else this.#patch({ phase: 'form', form, error: '' });
            },
            (err) => gen === this.#gen && this.#patch({ phase: 'failed', error: errorText(err) }),
        );
    }

    /** Send the answers; resolves true once the room has taken them. */
    async save(answers: Record<string, string[]>): Promise<boolean> {
        const form = this.#state.form;
        if (!form || this.#state.phase !== 'form') return false;
        const gen = this.#gen;
        this.#patch({ phase: 'saving', error: '' });
        if (this.#rename) {
            try {
                const name = (answers['muc#roomconfig_roomname'] ?? [])[0]?.trim() ?? '';
                const was = (form.fields.find((f) => f.var === 'muc#roomconfig_roomname')?.value ?? [])[0] ?? '';
                if (name && name !== was) await this.#rename(name);
                if (gen === this.#gen) this.#patch({ phase: 'saved' });
                return true;
            } catch (err) {
                if (gen === this.#gen) this.#patch({ phase: 'form', error: errorText(err) });
                return false;
            }
        }
        try {
            await this.#backend.request('muc', 'set_config', {
                acc: this.#acc,
                jid: this.#room,
                form: configSubmit(form, answers) as unknown as JsonValue,
            });
            if (gen === this.#gen) this.#patch({ phase: 'saved' });
            return true;
        } catch (err) {
            if (gen === this.#gen) this.#patch({ phase: 'form', error: errorText(err) });
            return false;
        }
    }

    #patch(p: Partial<ConfigState>): void {
        this.#state = { ...this.#state, ...p };
        for (const fn of [...this.#listeners]) fn(this.#state);
    }
}
