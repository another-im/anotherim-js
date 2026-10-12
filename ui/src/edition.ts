/**
 * Which ways in this build offers and which feature modules it carries: one
 * tree, two build-time knobs -- the Qt client's `ANOTHER_QT_AUTH_SOURCES`
 * and `ANOTHER_QT_MODULES` (CMakeLists.txt) as Vite variables -- and the
 * broker the organisation sign-in suggests (`SSO_BROKER_URL`).
 *
 * There is one product since 0.14 (docs/one-client.md, the superproject's
 * ONE-CLIENT.md): the Estonian edition (`VITE_EDITION=eesti`, the `-eesti`
 * targets) is gone. What it hard-coded is either every build's now (the
 * profile screen after a broker sign-in, the contacts-first preference) or a
 * build knob (`AUTH_SOURCES=sso` with the state's `SSO_BROKER_URL` makes the
 * build the Estonian deployment used to ship).
 *
 * - **`AUTH_SOURCES`** (`VITE_AUTH_SOURCES`, make's `AUTH_SOURCES=`): a comma
 *   list of `xmpp` (Log in with Jabber, and Create an account -- a Jabber
 *   ID and a password, the in-band registration, the device-link code) and
 *   `sso` (Sign in via SSO: the sign-in through the
 *   build's broker, `edition.brokerUrl`, changeable on the screen). **Both
 *   by default in every build.** The older `VITE_AUTH_PASSWORD`,
 *   `VITE_AUTH_MODERN` and `VITE_AUTH_SSO` switches (`AUTH_PASSWORD=0|1` and
 *   friends) still override each way in on top of the list.
 * - **`MODULES`** (`VITE_MODULES`, make's `MODULES=`): a comma list of the
 *   optional feature areas both clients share (`ALL_MODULES`). Unset,
 *   empty or the literal `all` is every module, and a named list is taken
 *   as it is (WebXDC, MUC3 channels, the wallet and payments and group
 *   calls live on the `experimental` branch, docs/STABILIZE.md). A module
 *   that is off is not registered at all (`views/features.ts` and
 *   `protocol/mock/features.ts` import it behind
 *   the `__MODULE_<NAME>__` define, so it is not in the bundle either), and
 *   the shared views hide its buttons and sections behind the same
 *   constants (`modules`).
 */

/** A sign-in button on the welcome screen, and the flow behind it. */
export type AuthSource = 'xmpp' | 'sso';
export const ALL_SOURCES: readonly AuthSource[] = ['xmpp', 'sso'];

/** The optional feature areas, the same names as anotherim-desktop's `ANOTHER_QT_MODULES`. */
export type Module =
    | 'calls'
    | 'transports'
    | 'threads'
    | 'stickers'
    | 'backup'
    | 'lock';
export const ALL_MODULES: readonly Module[] = [
    'calls',
    'transports',
    'threads',
    'stickers',
    'backup',
    'lock',
];

/** The ways in, each a build-time switch. */
export interface AuthMethods {
    /** Normal auth: a Jabber ID and a password, and in-band registration (XEP-0077) with it. */
    password: boolean;
    /** Modern auth: signing this device in with a code from one already signed in (SASL2 + FAST, the device link). */
    modern: boolean;
    /** The sign-in through an SSO broker (docs/sso-broker.md), the build's by default. */
    sso: boolean;
}
export interface Edition {
    /** The sign-in buttons this build offers, in the order they are shown. */
    sources: readonly AuthSource[];
    /** Which ways in this build offers; from `sources` unless `VITE_AUTH_*` says otherwise. */
    auth: AuthMethods;
    /** The feature modules this build carries. */
    modules: ReadonlySet<Module>;
    /**
     * The SSO broker this build was pointed at (`ANOTHER_QT_SSO_BROKER_URL`,
     * `SSO_BROKER_URL`): the default of the sign-in screen's chooser. The
     * `sso_broker_url` setting wins over it at run time (`SsoLogin.cpp`).
     */
    brokerUrl: string;
    /**
     * Whether a broker was named for this build (`SSO_BROKER_URL`), or the
     * dev server's stand-in broker is there (`make dev`). Without one the
     * organisation button is hidden unless the `sso_broker_url` setting
     * names a broker (`SsoLogin.configured`): the example rig's address
     * (`DEFAULT_BROKER`) answers nobody, and a button to it led nowhere.
     */
    brokerNamed: boolean;
    /**
     * The `client_id` the broker knows this client by. The Qt client's own
     * by default, since today's broker registers one client (docs/one-client.md);
     * `VITE_SSO_CLIENT_ID` names another for a broker that registers the web
     * client apart.
     */
    clientId: string;
    /**
     * The RFC 7395 endpoint a browser account made by a broker sign-in dials,
     * since the page has no TCP socket and the broker names no WebSocket.
     * The `sso_websocket_url` setting wins over it; empty leaves it out.
     */
    websocketUrl: string;
}

const env = import.meta.env;

/** The example rig's broker, as `SsoLogin::kDefaultBroker` compiles it in. */
export const DEFAULT_BROKER = 'https://sso.gosplan.ee';

/**
 * The product's name, as the window's title and the notices carry it. A
 * brand, not words: never translated, the same in every build.
 */
export const APP_NAME = 'another.im';

/** The server a sign-in or a sign-up names unless another is chosen. */
export const DEFAULT_SERVER = 'another.im';

/**
 * The dev server's own stand-in broker (`vite.config.ts`, `mockSsoBroker`),
 * which `make dev` signs in through unless a broker is named.
 */
export const DEV_BROKER_PATH = '/mock-sso';

function brokerNamed(): boolean {
    return String(env.VITE_SSO_BROKER_URL ?? '').trim() !== '' || (!!env.DEV && typeof location !== 'undefined');
}

function defaultBroker(): string {
    const named = String(env.VITE_SSO_BROKER_URL ?? '').trim();
    if (named) return named.replace(/\/+$/, '');
    if (env.DEV && typeof location !== 'undefined') return `${location.origin}${DEV_BROKER_PATH}`;
    return DEFAULT_BROKER;
}

/** The modules a build carries unless it names them: every one. */
export const DEFAULT_MODULES: readonly Module[] = ALL_MODULES;

/**
 * A comma list of names against a catalogue: `all` is all of them, empty or
 * unset is `dflt` (the catalogue unless a default set is given), an unknown
 * name is dropped.
 */
function parseList<T extends string>(value: unknown, all: readonly T[], dflt: readonly T[] = all): T[] {
    const text = String(value ?? '').trim();
    if (!text) return [...dflt];
    if (text.toLowerCase() === 'all') return [...all];
    const wanted = text
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
    return all.filter((name) => wanted.includes(name));
}

/** `AUTH_SOURCES` as the welcome screen orders its buttons: xmpp, then sso. */
export function parseSources(value: unknown): AuthSource[] {
    return parseList(value, ALL_SOURCES);
}

/** `MODULES` as a set; `vite.config.ts` reads the same variable for the `__MODULE_*__` defines. */
export function parseModules(value: unknown): Set<Module> {
    return new Set(parseList(value, ALL_MODULES, DEFAULT_MODULES));
}

/**
 * The ways in from the sources: the password, the registration and the
 * device-link code come with `xmpp`, the broker sign-in with `sso`.
 */
export function defaultAuth(sources: readonly AuthSource[]): AuthMethods {
    const xmpp = sources.includes('xmpp');
    return { password: xmpp, modern: xmpp, sso: sources.includes('sso') };
}

/** `1`, `on`, `true`, `yes` switch a way in on; `0`, `off`, `false`, `no` off; anything else keeps the default. */
export function authSwitch(value: unknown, dflt: boolean): boolean {
    const v = String(value ?? '')
        .trim()
        .toLowerCase();
    if (['1', 'on', 'true', 'yes'].includes(v)) return true;
    if (['0', 'off', 'false', 'no'].includes(v)) return false;
    return dflt;
}

function authFromEnv(sources: readonly AuthSource[]): AuthMethods {
    const d = defaultAuth(sources);
    return {
        password: authSwitch(env.VITE_AUTH_PASSWORD, d.password),
        modern: authSwitch(env.VITE_AUTH_MODERN, d.modern),
        sso: authSwitch(env.VITE_AUTH_SSO, d.sso),
    };
}

const SOURCES = parseSources(env.VITE_AUTH_SOURCES);
const MODULES = parseModules(env.VITE_MODULES);

export const edition: Edition = {
    sources: SOURCES,
    auth: authFromEnv(SOURCES),
    modules: MODULES,
    brokerUrl: defaultBroker(),
    brokerNamed: brokerNamed(),
    clientId: String(env.VITE_SSO_CLIENT_ID ?? '').trim() || 'another-im-qt',
    websocketUrl: String(env.VITE_SSO_WEBSOCKET_URL ?? '').trim(),
};

/**
 * The modules as build-time constants (`vite.config.ts`'s `define`), for the
 * places that draw a module's button or import its code: a `false` here is
 * a literal in the bundle, so the branch and what it imports fall away.
 */
export const modules = {
    calls: __MODULE_CALLS__,
    transports: __MODULE_TRANSPORTS__,
    threads: __MODULE_THREADS__,
    stickers: __MODULE_STICKERS__,
    backup: __MODULE_BACKUP__,
    lock: __MODULE_LOCK__,
} as const;
