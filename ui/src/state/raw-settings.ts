import { SETTINGS, type SettingMeta } from '../protocol/generated/api.js';
import { SUPPORTED, chooseLanguage, storedLanguage, type Language } from '../i18n/index.js';
import { Observable } from './observable.js';
import type { Store } from './store.js';
import {
    ATTACHMENTS_HELD,
    CHATLIST_SORT,
    DEFAULTS,
    DIALOG_MODE,
    ENTER_MODE,
    FILE_NEVER_PLAIN,
    LOG_LEVEL,
    NOTIFY_SOUND_NAME,
    NOTIFY_THROTTLE,
    NOTIFY_THROTTLE_CHOICES,
    STORE_PLAIN,
    preferences,
} from './preferences.js';
import { NOTICE_SOUNDS } from './notifications.js';
import { RETRACT_HINT, retractHint } from './retract-hint.js';
import { PRIVACY_KEYS, privacyChoices, type PrivacyChoices, type PrivacyKey } from './privacy-choices.js';
import { SCALE_MAX, SCALE_MIN, chooseScale, currentScale, defaultScale, scaleNamed } from './scale.js';
import { chooseTheme, followSystem, followsSystem, pickedTheme } from './theme.js';
import { setSystemFont, systemFontOn } from './system-font.js';

/**
 * Settings' "Raw settings editor" (Advanced settings, Experimental
 * features): every setting key, with its type, default and hard bounds,
 * read and written through the setters the regular rows use --
 * `Preferences.set` for the installation's `setting` table (an empty value
 * clears a key, libtacky's `setting set`), `setting set -acc` for an
 * account's, the scale's, the theme's and the language's own setters for
 * this device's -- so a change applies at once, as from Settings.
 *
 * What a key is comes from libtacky: the generated `SETTINGS`
 * (schema/tacky.schema.json's `setting` module), so a setting libtacky adds
 * is listed here with no change to the app. The app describes only what is
 * its own: this device's prefs (scale, theme, language) and the app's keys
 * of the installation table libtacky does not read (preferences.ts
 * DEFAULTS). A key marked read-only (a destructive or plaintext switch, a
 * path) is shown and never written; a secret is shown only as set or not
 * set, its value never put in a row.
 */

export type RawType = SettingMeta['type'];
export type RawScope = 'installation' | 'account' | 'device';

export interface RawSpec {
    key: string;
    type: RawType;
    /** What an unset key means. */
    def: string;
    min?: number;
    max?: number;
    options?: readonly string[];
    /** Shown, never written here. */
    readonly?: boolean;
    /** Shown as set or not set only. */
    secret?: boolean;
    /** One line on what the key does, for an app key that has no Settings row. */
    doc?: string;
}

export interface RawEntry extends RawSpec {
    scope: RawScope;
    /** The account, for an account setting. */
    acc?: string;
    /** Unique among the rows: the key, with the account after an account setting's. */
    id: string;
    /** The value in force; always '' for a secret, whose `isSet` is all that is shown. */
    value: string;
    modified: boolean;
    isSet?: boolean;
}

const fromMeta = (m: SettingMeta): RawSpec => ({
    key: m.key,
    type: m.type,
    def: m.default,
    ...(m.min !== undefined ? { min: m.min, max: m.max } : {}),
    ...(m.values ? { options: m.values } : {}),
    ...(m.readonlyRaw ? { readonly: true } : {}),
    ...(m.secret ? { secret: true } : {}),
});

/** libtacky's settings of a scope, as the schema types them; `table` is for a test. */
export function librarySpecs(scope: SettingMeta['scope'], table: readonly SettingMeta[] = SETTINGS): RawSpec[] {
    return table.filter((m) => m.scope === scope).map(fromMeta);
}

const enumOf = (...options: string[]) => ({ type: 'enum' as const, options });

/**
 * The app's own keys of the installation table (DEFAULTS) whose type is no
 * plain switch or count, and the two the app writes itself that nobody
 * edits by hand: the store's plaintext state and the attachments held off
 * while it is plain.
 */
const APP_TYPES: Readonly<Record<string, Omit<RawSpec, 'key' | 'def'>>> = {
    [DIALOG_MODE]: enumOf('auto', 'modal', 'attached'),
    [CHATLIST_SORT]: enumOf('activity', 'name'),
    [NOTIFY_SOUND_NAME]: enumOf(...NOTICE_SOUNDS.map((s) => s.name)),
    [NOTIFY_THROTTLE]: enumOf(...NOTIFY_THROTTLE_CHOICES.map(String)),
    [ENTER_MODE]: enumOf('0', '1'),
    [LOG_LEVEL]: enumOf('verbose', 'debug', 'info', 'warning', 'error'),
    [STORE_PLAIN]: { type: 'bool', readonly: true },
    [ATTACHMENTS_HELD]: { type: 'bool', readonly: true },
    // The app's own since libtacky 1.4.0 dropped it; Privacy's "Always encrypt files before sending" sets it.
    [FILE_NEVER_PLAIN]: { type: 'bool', readonly: true },
};

/** An app default's type, where APP_TYPES says nothing: a switch, a count, else words. */
function typeOf(def: string): Omit<RawSpec, 'key' | 'def'> {
    if (def === '0' || def === '1') return { type: 'bool' };
    if (/^\d+$/.test(def)) return { type: 'int', min: 0, max: Number.MAX_SAFE_INTEGER };
    return { type: 'string' };
}

/** Every installation key: libtacky's (SETTINGS) and the app's own (preferences.ts DEFAULTS). */
export function installationSpecs(table: readonly SettingMeta[] = SETTINGS): RawSpec[] {
    const lib = librarySpecs('installation', table);
    const known = new Set(lib.map((s) => s.key));
    const app = Object.entries(DEFAULTS)
        .filter(([key]) => !known.has(key))
        .map(([key, def]) => ({ key, def, ...(APP_TYPES[key] ?? typeOf(def)) }));
    return [...lib, ...app].sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * Each account's settings as stored (`setting get_many -acc`), read once
 * per account and kept by `setting <Changed>`; written with `setting set
 * -acc`, retract_hint through RetractHint so its regular row follows.
 */
export class AccountSettings extends Observable {
    #store: Store;
    #values = new Map<string, Map<string, string>>();
    #asking = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
        for (const name of ['Changed', '<Changed>'])
            store.backend.on('setting', name, (args) => {
                const acc = typeof args.acc === 'string' ? args.acc : '';
                const held = acc ? this.#values.get(acc) : undefined;
                if (!held || typeof args.key !== 'string') return;
                held.set(args.key, String(args.value ?? ''));
                this.changed();
            });
    }

    load(keys: readonly string[]): Promise<void> {
        if (!keys.length) return Promise.resolve();
        const asks = this.#store.state.accounts
            .filter((acc) => !this.#values.has(acc) && !this.#asking.has(acc))
            .map((acc) => {
                this.#asking.add(acc);
                return this.#store.api.wire.setting
                    .get_many<Record<string, string>>({ acc, keys: [...keys] })
                    .then((got) => {
                        this.#values.set(acc, new Map(Object.entries(got ?? {}).map(([k, v]) => [k, String(v ?? '')])));
                        this.changed();
                    })
                    .catch(() => undefined)
                    .finally(() => this.#asking.delete(acc));
            });
        return Promise.all(asks).then(() => undefined);
    }

    get(acc: string, key: string, def: string): string {
        const v = this.#values.get(acc)?.get(key) ?? '';
        return v === '' ? def : v;
    }

    set(acc: string, key: string, value: string): void {
        if (key === RETRACT_HINT && value !== '') retractHint(this.#store).set(acc, value === '1');
        else this.#store.api.wire.setting.set({ acc, key, value });
        let held = this.#values.get(acc);
        if (!held) this.#values.set(acc, (held = new Map()));
        held.set(key, value);
        this.changed();
    }
}

export function accountSettings(store: Store): AccountSettings {
    return store.feature('account-settings', (s) => new AccountSettings(s));
}

export const SCALE_ID = 'scale';
export const THEME_ID = 'theme';
export const LANGUAGE_ID = 'language';
export const SYSTEM_FONT_ID = 'system_font';

/** This device's prefs, kept in this browser's storage: the only keys the app describes for itself. */
function deviceEntries(): RawEntry[] {
    const row = (key: string, spec: Omit<RawSpec, 'key' | 'def'>, def: string, value: string): RawEntry => ({
        key,
        ...spec,
        def,
        scope: 'device',
        id: key,
        value,
        modified: value !== def,
    });
    return [
        row(SCALE_ID, { type: 'int', min: SCALE_MIN, max: SCALE_MAX }, String(defaultScale()), String(currentScale())),
        row(THEME_ID, enumOf('system', 'night', 'day'), 'system', followsSystem() ? 'system' : pickedTheme()),
        row(LANGUAGE_ID, enumOf('system', ...SUPPORTED), 'system', storedLanguage() ?? 'system'),
        row(SYSTEM_FONT_ID, { type: 'bool', doc: 'The system\'s own face, or with 0 the bundled Fira Sans (Interface, Use system fonts).' }, '1', systemFontOn() ? '1' : '0'),
    ];
}

/** A stored setting's row: a secret's value is never put in it, only whether there is one. */
function storedEntry(s: RawSpec, scope: 'installation' | 'account', stored: string, acc?: string): RawEntry {
    const id = acc ? `${s.key} ${acc}` : s.key;
    const at = acc ? { acc } : {};
    if (s.secret) {
        const isSet = stored !== '' && stored !== s.def;
        return { ...s, scope, ...at, id, value: '', isSet, modified: isSet };
    }
    return { ...s, scope, ...at, id, value: stored, modified: stored !== s.def };
}

const PRIVACY_SET = new Set<string>(PRIVACY_KEYS);

/**
 * An account's privacy choice (libtacky issue #88): the value in force is
 * `setting privacy_status`'s, never the account's raw "" read as the schema
 * default (an unset key may be the installation's value); "" while unread.
 * Modified when the account holds a value of its own.
 */
function privacyEntry(s: RawSpec, acc: string, privacy: PrivacyChoices): RawEntry {
    const st = privacy.status(acc);
    const key = s.key as PrivacyKey;
    const value = st ? (st.values[key] ? '1' : '0') : '';
    return { ...s, scope: 'account', acc, id: `${s.key} ${acc}`, value, modified: st?.sources[key] === 'account' };
}

/** Every row, as it stands now: this device's, the installation's, each account's. `table` is for a test. */
export function rawEntries(store: Store, table: readonly SettingMeta[] = SETTINGS): RawEntry[] {
    const { settings } = store;
    const inst = installationSpecs(table).map((s) => storedEntry(s, 'installation', settings.get(s.key, s.def)));
    const accSpecs = librarySpecs('account', table);
    const held = accountSettings(store);
    const privacy = privacyChoices(store);
    const acc = store.state.accounts.flatMap((a) =>
        accSpecs.map((s) => (PRIVACY_SET.has(s.key) ? privacyEntry(s, a, privacy) : storedEntry(s, 'account', held.get(a, s.key, s.def), a))),
    );
    return [...deviceEntries(), ...inst, ...acc];
}

/** Read every installation and account key once, for the page to show what is stored. */
export function loadRaw(store: Store, table: readonly SettingMeta[] = SETTINGS): Promise<void> {
    return Promise.all([
        store.settings.load(installationSpecs(table).map((s) => s.key)),
        accountSettings(store).load(librarySpecs('account', table).map((s) => s.key)),
    ]).then(() => undefined);
}

/** The rows whose key (or account) holds `query`, every row for none. */
export function filterRaw(entries: readonly RawEntry[], query: string): RawEntry[] {
    const q = query.trim().toLowerCase();
    return q ? entries.filter((e) => e.id.toLowerCase().includes(q)) : [...entries];
}

/** `raw` as the value to write, or null when the type or a hard bound refuses it. */
export function validRaw(spec: RawSpec, raw: string): string | null {
    const v = raw.trim();
    switch (spec.type) {
        case 'bool':
            return v === '0' || v === '1' ? v : null;
        case 'enum':
            return spec.options?.includes(v) ? v : null;
        case 'int': {
            if (!/^-?\d+$/.test(v)) return null;
            const n = Number(v);
            if (!Number.isSafeInteger(n) || (spec.min !== undefined && n < spec.min) || (spec.max !== undefined && n > spec.max)) return null;
            if (spec.key === SCALE_ID && scaleNamed(v) !== n) return null;
            return String(n);
        }
        default:
            return v.length <= 1000 ? v : null;
    }
}

/**
 * Write a row through its own setter; `null` puts the default back. A
 * value the type or the bounds refuse, or a read-only or secret key,
 * writes nothing and answers false.
 */
export function setRaw(store: Store, e: RawEntry, raw: string | null): boolean {
    if (e.readonly || e.secret) return false;
    const v = raw === null ? e.def : validRaw(e, raw);
    if (v === null) return false;
    if (e.scope === 'device') {
        if (e.key === SCALE_ID) chooseScale(Number(v));
        else if (e.key === LANGUAGE_ID) chooseLanguage(v === 'system' ? null : (v as Language));
        else if (e.key === SYSTEM_FONT_ID) setSystemFont(v === '1');
        else if (v === 'system') followSystem();
        else chooseTheme(v as 'night' | 'day');
        return true;
    }
    // An empty value clears the key: unset again, so a later default applies.
    const value = raw === null ? '' : v;
    if (e.scope === 'account') accountSettings(store).set(e.acc!, e.key, value);
    else preferences(store).set(e.key, value);
    return true;
}
