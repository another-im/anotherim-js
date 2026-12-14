import type { Store } from './store.js';
import {
    ATTACHMENTS_HELD,
    AUTOFETCH,
    AUTOFETCH_STICKERS,
    CHATLIST_SORT,
    DEFAULTS,
    DIALOG_MODE,
    ENTER_MODE,
    KEEP_DECRYPTED,
    LINK_PREVIEWS,
    LOG_LEVEL,
    NOTIFY_SOUND_NAME,
    NOTIFY_THROTTLE,
    NOTIFY_THROTTLE_CHOICES,
    PRESERVE_HISTORY,
    STORE_PLAIN,
    preferences,
} from './preferences.js';
import { NOTICE_SOUNDS } from './notifications.js';
import { RETRACT_HINT, retractHint } from './retract-hint.js';
import { SCALE_MAX, SCALE_MIN, chooseScale, currentScale, defaultScale, scaleNamed } from './scale.js';
import { chooseTheme, followSystem, followsSystem, pickedTheme } from './theme.js';

/**
 * Settings' "All settings (advanced)" (Advanced settings, Experimental
 * features): every setting key the app knows, with its type, default and
 * hard bounds, read and written through the setters the regular rows use
 * -- `Preferences.set` for the installation's `setting` table (an empty
 * value clears a key, libtacky's `setting set`), `RetractHint` for the one
 * account setting, the scale's and the theme's own setters for this
 * device's -- so a change applies at once, as from Settings. No storage
 * and no protocol of its own.
 */

export type RawType = 'bool' | 'number' | 'string' | 'enum';
export type RawScope = 'installation' | 'account' | 'device';

export interface RawSpec {
    key: string;
    type: RawType;
    /** What an unset key means. */
    def: string;
    min?: number;
    max?: number;
    options?: readonly string[];
}

export interface RawEntry extends RawSpec {
    scope: RawScope;
    /** The account, for an account setting. */
    acc?: string;
    /** Unique among the rows: the key, with the account after an account setting's. */
    id: string;
    value: string;
    modified: boolean;
}

/**
 * Never listed and never written here: secrets, keys, tokens, store paths,
 * and the switches whose regular row guards a security or a destructive
 * step this page would skip.
 */
export const DENYLIST: readonly string[] = [
    STORE_PLAIN, // internal: the store's plaintext state, written by state/storage.ts only
    ATTACHMENTS_HELD, // internal: attachment encryption held off while the store is plain
    KEEP_DECRYPTED, // attachment encryption; its row is disabled while the store is plain
    PRESERVE_HISTORY, // writing 0 purges kept history at once; its row asks first
    'offline', // libtacky's own record, not a preference
];
/** Anything named like a credential or a location in the store, whatever the key. */
export const DENY_PATTERN = /key|token|secret|passw|cred|cert|auth|cookie|session|path|_dir$|seed|pin$/i;

export function denied(key: string): boolean {
    return DENYLIST.includes(key) || DENY_PATTERN.test(key);
}

const BOOL: Omit<RawSpec, 'key' | 'def'> = { type: 'bool' };
const enumOf = (...options: string[]) => ({ type: 'enum' as const, options });

/**
 * libtacky's installation keys, as schema/tacky.schema.json's `setting`
 * module documents them (type, unset value, bounds). `attachment_autofetch`
 * leaves out `anyone`: libtacky says a host should not offer it.
 */
const LIBTACKY: readonly RawSpec[] = [
    { key: 'happy_eyeballs', ...BOOL, def: '1' },
    { key: 'iap', ...BOOL, def: '0' },
    { key: 'xml_console_backlog', type: 'number', def: '0', min: 0, max: 100000 },
    { key: 'otr_enabled', ...BOOL, def: '1' },
    { key: 'software_info_public', ...BOOL, def: '0' },
    { key: 'matrix_encrypt_dms', ...BOOL, def: '1' },
    { key: 'matrix_rtc_private_focus', ...BOOL, def: '0' },
    { key: 'calls_from_strangers', ...BOOL, def: '0' },
    { key: 'offer_timeout', type: 'number', def: '60', min: 10, max: 600 },
    { key: 'room_presence_status', ...BOOL, def: '1' },
    { key: 'ice_relay_only', ...BOOL, def: '0' },
    { key: 'room_markers_public', ...BOOL, def: '0' },
];

/** The app's keys of the same table whose type is no plain switch or count. */
const APP_TYPES: Readonly<Record<string, Omit<RawSpec, 'key' | 'def'>>> = {
    [AUTOFETCH]: enumOf('contacts', 'never'),
    [AUTOFETCH_STICKERS]: enumOf('contacts', 'never'),
    [LINK_PREVIEWS]: enumOf('never', 'sender', 'always'),
    [DIALOG_MODE]: enumOf('auto', 'modal', 'attached'),
    [CHATLIST_SORT]: enumOf('activity', 'name'),
    [NOTIFY_SOUND_NAME]: enumOf(...NOTICE_SOUNDS.map((s) => s.name)),
    [NOTIFY_THROTTLE]: enumOf(...NOTIFY_THROTTLE_CHOICES.map(String)),
    [ENTER_MODE]: enumOf('0', '1'),
    [LOG_LEVEL]: enumOf('verbose', 'debug', 'info', 'warning', 'error'),
};

/** An app default's type, where APP_TYPES says nothing: a switch, a count, else words. */
function typeOf(def: string): Omit<RawSpec, 'key' | 'def'> {
    if (def === '0' || def === '1') return BOOL;
    if (/^\d+$/.test(def)) return { type: 'number', min: 0, max: Number.MAX_SAFE_INTEGER };
    return { type: 'string' };
}

/** Every installation key: the app's (preferences.ts DEFAULTS) and libtacky's, the denylist left out. */
export function installationSpecs(): RawSpec[] {
    const app = Object.entries(DEFAULTS).map(([key, def]) => ({ key, def, ...(APP_TYPES[key] ?? typeOf(def)) }));
    const known = new Set(app.map((s) => s.key));
    return [...app, ...LIBTACKY.filter((s) => !known.has(s.key))].filter((s) => !denied(s.key)).sort((a, b) => a.key.localeCompare(b.key));
}

export const SCALE_ID = 'scale';
export const THEME_ID = 'theme';

/** Every row, as it stands now: the installation's, each account's, this device's. */
export function rawEntries(store: Store): RawEntry[] {
    const { settings } = store;
    const inst = installationSpecs().map((s): RawEntry => {
        const value = settings.get(s.key, s.def);
        return { ...s, scope: 'installation', id: s.key, value, modified: value !== s.def };
    });
    const hint = retractHint(store);
    hint.ensure();
    const acc = store.state.accounts.map((a): RawEntry => {
        const value = hint.on(a) ? '1' : '0';
        return { key: RETRACT_HINT, ...BOOL, def: '1', scope: 'account', acc: a, id: `${RETRACT_HINT} ${a}`, value, modified: value !== '1' };
    });
    const scale = String(currentScale());
    const sdef = String(defaultScale());
    const theme = followsSystem() ? 'system' : pickedTheme();
    const device: RawEntry[] = [
        { key: SCALE_ID, type: 'number', def: sdef, min: SCALE_MIN, max: SCALE_MAX, scope: 'device', id: SCALE_ID, value: scale, modified: scale !== sdef },
        { key: THEME_ID, ...enumOf('system', 'night', 'day'), def: 'system', scope: 'device', id: THEME_ID, value: theme, modified: theme !== 'system' },
    ];
    return [...device, ...inst, ...acc];
}

/** Read every installation key once, for the page to show what is stored. */
export function loadRaw(store: Store): Promise<void> {
    return store.settings.load(installationSpecs().map((s) => s.key));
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
        case 'number': {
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
 * value the type or the bounds refuse, or a denied key, writes nothing and
 * answers false.
 */
export function setRaw(store: Store, e: RawEntry, raw: string | null): boolean {
    if (denied(e.key)) return false;
    const v = raw === null ? e.def : validRaw(e, raw);
    if (v === null) return false;
    if (e.scope === 'device') {
        if (e.key === SCALE_ID) chooseScale(Number(v));
        else if (v === 'system') followSystem();
        else chooseTheme(v as 'night' | 'day');
        return true;
    }
    if (e.scope === 'account') {
        retractHint(store).set(e.acc!, v === '1');
        return true;
    }
    // An empty value clears the key: unset again, so a later default applies.
    preferences(store).set(e.key, raw === null ? '' : v);
    return true;
}
