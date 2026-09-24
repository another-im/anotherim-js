/**
 * Which product this build is, which ways in it offers and which feature
 * modules it carries: one tree, three build-time knobs -- the Qt client's
 * `ANOTHER_QT_ESTONIAN`, `ANOTHER_QT_AUTH_SOURCES` and `ANOTHER_QT_MODULES`
 * (CMakeLists.txt) as Vite variables.
 *
 * - **product**: **plain** (the default) or **eesti** (`VITE_EDITION=eesti`,
 *   which the `-eesti` make targets set): the Estonian edition has the
 *   profile screen after a broker sign-in and the contacts-first gate on
 *   the chat page (docs/eesti-edition.md). Since 2026-09-25 the product no
 *   longer decides the sign-in buttons: that is `AUTH_SOURCES`, and the
 *   Estonian product is a universal build with the state's broker
 *   (`SSO_BROKER_URL`) and `AUTH_SOURCES=sso` passed at build time; the
 *   `-eesti` targets are that preset and nothing depends on them.
 * - **`AUTH_SOURCES`** (`VITE_AUTH_SOURCES`, make's `AUTH_SOURCES=`): a comma
 *   list of `xmpp` (Log in with Jabber, and Create an account -- a Jabber
 *   ID and a password, the in-band registration, the device-link code) and
 *   `sso` (Log in with SSO broker: the sign-in through the build's broker,
 *   `edition.brokerUrl`, changeable on the screen). **Both by default in
 *   every build.** The older `VITE_AUTH_PASSWORD`, `VITE_AUTH_MODERN` and
 *   `VITE_AUTH_SSO` switches (`AUTH_PASSWORD=0|1` and friends) still
 *   override each way in on top of the list.
 * - **`MODULES`** (`VITE_MODULES`, make's `MODULES=`): a comma list of the
 *   optional feature areas both clients share (`ALL_MODULES`), all on by
 *   default. A module that is off is not registered at all
 *   (`views/features.ts` and `protocol/mock/features.ts` import it behind
 *   the `__MODULE_<NAME>__` define, so it is not in the bundle either), and
 *   the shared views hide its buttons and sections behind the same
 *   constants (`modules`).
 *
 * Every Estonian part asks `edition.eesti` when it draws or acts, never at
 * import time. It is an object rather than a constant so a test can build
 * either product without a second bundle.
 */

/** A sign-in button on the welcome screen, and the flow behind it. */
export type AuthSource = 'xmpp' | 'sso';
export const ALL_SOURCES: readonly AuthSource[] = ['xmpp', 'sso'];

/** The optional feature areas, the same names as another-im-qt's `ANOTHER_QT_MODULES`. */
export type Module =
    | 'calls'
    | 'wallet'
    | 'transports'
    | 'webxdc'
    | 'threads'
    | 'muc3'
    | 'secret'
    | 'stickers'
    | 'backup'
    | 'lock'
    | 'eesti';
export const ALL_MODULES: readonly Module[] = [
    'calls',
    'wallet',
    'transports',
    'webxdc',
    'threads',
    'muc3',
    'secret',
    'stickers',
    'backup',
    'lock',
    'eesti',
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
    /** The Estonian edition's switch; false in the plain client. */
    eesti: boolean;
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
     * The `client_id` the broker knows this client by. The Qt client's own
     * by default, since today's broker registers one client (docs/eesti-edition.md);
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

/** The server a sign-in or a sign-up names unless another is chosen. */
export const DEFAULT_SERVER = 'another.im';

/**
 * The dev server's own stand-in broker (`vite.config.ts`, `mockSsoBroker`),
 * which `make dev-eesti` signs in through unless a broker is named.
 */
export const DEV_BROKER_PATH = '/mock-sso';

function defaultBroker(): string {
    const named = String(env.VITE_SSO_BROKER_URL ?? '').trim();
    if (named) return named.replace(/\/+$/, '');
    if (env.DEV && typeof location !== 'undefined') return `${location.origin}${DEV_BROKER_PATH}`;
    return DEFAULT_BROKER;
}

/** A comma list of names against a catalogue: empty or unset is all of them, an unknown name is dropped. */
function parseList<T extends string>(value: unknown, all: readonly T[]): T[] {
    const text = String(value ?? '').trim();
    if (!text || text.toLowerCase() === 'all') return [...all];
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
    return new Set(parseList(value, ALL_MODULES));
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

const EESTI = env.VITE_EDITION === 'eesti';
const SOURCES = parseSources(env.VITE_AUTH_SOURCES);
const MODULES = parseModules(env.VITE_MODULES);

export const edition: Edition = {
    eesti: EESTI,
    sources: SOURCES,
    auth: authFromEnv(SOURCES),
    modules: MODULES,
    brokerUrl: defaultBroker(),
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
    wallet: __MODULE_WALLET__,
    transports: __MODULE_TRANSPORTS__,
    webxdc: __MODULE_WEBXDC__,
    threads: __MODULE_THREADS__,
    muc3: __MODULE_MUC3__,
    secret: __MODULE_SECRET__,
    stickers: __MODULE_STICKERS__,
    backup: __MODULE_BACKUP__,
    lock: __MODULE_LOCK__,
    eesti: __MODULE_EESTI__,
} as const;
