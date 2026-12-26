import type { JsonValue } from '../protocol/frames.js';
import type { DataForm, FormField } from '../protocol/model.js';
import { fieldTrue } from '../protocol/coerce.js';

/**
 * An XEP-0004 form as tacky's `forms::parse` sends it: each field keyed by
 * `var` (a `fixed` one may have none), `value` always a list. This is the
 * shape that goes back, whole, as the `form` of a `search submit` or an
 * `adhoc execute`, because tacky fills the answers in over it
 * (`forms::apply`) and a hidden field such as FORM_TYPE has to survive the
 * round trip.
 */
export interface WireForm {
    /** Made from a service's legacy fields: `gateway register` answers by it (libtacky 1.5), so it goes back as it came. */
    legacy?: boolean;
    type?: string;
    title?: string;
    instructions?: string;
    fields: WireField[];
    /** A result table's columns, `[{var type label}]` (XEP-0004 §3.4); empty or absent otherwise. */
    reported?: Array<{ var?: string; type?: string; label?: string }>;
    /** Its rows, each `[{var value}]`, `value` a list as every field's is (`values` from an older spelling). */
    items?: Array<Array<{ var?: string; value?: string[]; values?: string[] }>>;
}

export interface WireField {
    var?: string;
    type?: string;
    label?: string;
    desc?: string;
    required?: boolean;
    value?: string[];
    options?: Array<{ label: string; value: string }>;
    media?: { cid: string; type: string };
}

/** Types whose answer is a list; the rest take one string (`FormRows::isMulti`). */
const MULTI = new Set(['list-multi', 'jid-multi', 'text-multi']);

/**
 * The form as `<aim-data-form>` draws it, which is `FormRows::applyForm`:
 * hidden fields left out (they are in the wire form, which is what is sent),
 * `var` as the field's name, a label falling back to the var.
 *
 * `media` is the XEP-0231 payloads a command stage carried, keyed by field
 * var; the renderer wants them keyed by the field's `cid`, as data URLs.
 */
export function displayForm(
    wire: WireForm | null | undefined,
    media: Record<string, { type?: string; data?: string }> = {},
): { form: DataForm | null; media: Record<string, string> } {
    // A stage of words alone is a question (a gateway's "Join …?"): they are drawn.
    if (!wire || (!wire.fields?.length && !wire.reported?.length && !wire.instructions)) return { form: null, media: {} };
    const urls: Record<string, string> = {};
    let fixed = 0;
    const fields: FormField[] = [];
    for (const f of wire.fields ?? []) {
        const type = f.type || 'text-single';
        if (type === 'hidden') continue;
        const name = f.var || `_fixed${++fixed}`;
        // Keyed by the field's var; a var-less fixed field's image may come by its cid.
        const inline = media[name] ?? (f.media?.cid ? media[f.media.cid] : undefined);
        if (f.media?.cid && inline?.data) {
            urls[f.media.cid] = `data:${inline.type || f.media.type || 'image/png'};base64,${inline.data}`;
        }
        fields.push({
            name,
            type,
            label: f.label ?? name,
            ...(f.desc ? { desc: f.desc } : {}),
            required: f.required === true,
            value: [...(f.value ?? [])],
            options: [...(f.options ?? [])],
            ...(f.media ? { media: f.media } : {}),
        });
    }
    const reported = (wire.reported ?? []).map((c) => ({
        var: c.var ?? '',
        ...(c.type ? { type: c.type } : {}),
        ...(c.label ? { label: c.label } : {}),
    }));
    return {
        form: {
            ...(wire.type ? { type: wire.type } : {}),
            ...(wire.title ? { title: wire.title } : {}),
            ...(wire.instructions ? { instructions: wire.instructions } : {}),
            fields,
            ...(reported.length
                ? {
                      reported,
                      items: (wire.items ?? []).map((row) =>
                          (row ?? []).map((c) => ({ var: c.var ?? '', values: [...(c.value ?? c.values ?? [])] })),
                      ),
                  }
                : {}),
        },
        media: urls,
    };
}

/** A form nothing can be typed into: a `result`, which is the server's answer. */
export function readOnlyForm(wire: WireForm | null | undefined): boolean {
    return wire?.type === 'result';
}

/**
 * The answers as the backend's form methods take them (`FormRows::answers`):
 * one string for a single-valued field and a list for a multi one, keyed by
 * var, with fixed text and hidden fields left to the form itself.
 */
export function formValues(wire: WireForm | null | undefined, answers: Record<string, string[]>): Record<string, JsonValue> {
    const out: Record<string, JsonValue> = {};
    for (const f of wire?.fields ?? []) {
        const type = f.type || 'text-single';
        if (!f.var || type === 'fixed' || type === 'hidden') continue;
        const given = answers[f.var] ?? f.value ?? [];
        out[f.var] = MULTI.has(type) ? [...given] : (given[0] ?? '');
    }
    return out;
}

/**
 * Every required field answered (`FormRows::isComplete`); an empty form
 * never is, and a `result` form, with nothing to fill, always is. A required
 * boolean counts only when ticked -- the same rule `<aim-data-form>` applies
 * before it submits, so the two never disagree about the same form.
 */
export function formComplete(wire: WireForm | null | undefined, answers: Record<string, string[]>): boolean {
    if (readOnlyForm(wire)) return true;
    const fields = (wire?.fields ?? []).filter((f) => f.type !== 'hidden');
    if (!fields.length) return false;
    return fields.every((f) => {
        if (!f.required || !f.var) return true;
        const given = answers[f.var] ?? f.value ?? [];
        if (f.type === 'boolean') return fieldTrue(given);
        return given.some((s) => s.trim() !== '');
    });
}

/**
 * `displayForm`, remembered for as long as the wire form is the same object.
 * `<aim-data-form>` reseeds its answers whenever it is handed a new form, so
 * a view that converted on every render would wipe what was typed each time
 * anything else on the sheet changed.
 */
const NO_MEDIA: Record<string, { type?: string; data?: string }> = {};

export function displayFormCache(): typeof displayForm {
    let wire: WireForm | null | undefined;
    let media: Record<string, { type?: string; data?: string }> | undefined;
    let out: ReturnType<typeof displayForm> = { form: null, media: {} };
    return (w, m = NO_MEDIA) => {
        if (w !== wire || m !== media) {
            wire = w;
            media = m;
            out = displayForm(w, m);
        }
        return out;
    };
}
