/**
 * Build-time knobs (docs/building.md):
 * - `AUTH_SOURCES` (`VITE_AUTH_SOURCES`): the welcome screen's ways in, a
 *   comma list of `xmpp` and `sso`; both when unset.
 * - `MODULES` (`VITE_MODULES`): the optional feature areas, read by
 *   vite.config.ts into one `__MODULE_<NAME>__` define each; a module that
 *   is off is not in the bundle.
 * - `SSO_BROKER_URL`, `SSO_CLIENT_ID`, `SSO_WEBSOCKET_URL` (`VITE_SSO_*`).
 * - `GUEST_SERVER` (`VITE_GUEST_SERVER`): where the guest page signs guests
 *   in (state/guest-link.ts guestServer).
 */

/** A sign-in button on the welcome screen, and the flow behind it. */
export type AuthSource = 'xmpp' | 'sso';
export const ALL_SOURCES: readonly AuthSource[] = ['xmpp', 'sso'];

/** The ways in this build offers. */
export interface AuthMethods {
    /** Normal auth: a Jabber ID and a password, and in-band registration (XEP-0077) with it. */
    password: boolean;
    /** Modern auth: signing this device in with a code from one already signed in (SASL2 + FAST, the device link). */
    modern: boolean;
    /** The sign-in through an SSO broker (docs/sso-broker.md), the build's by default. */
    sso: boolean;
}
export interface BuildConfig {
    /** The sign-in buttons this build offers, in the order they are shown. */
    sources: readonly AuthSource[];
    /** Which ways in this build offers, from `sources`. */
    auth: AuthMethods;
    /** The broker the sign-in screen suggests; the `sso_broker_url` setting wins. */
    brokerUrl: string;
    /**
     * Whether a broker was named (`SSO_BROKER_URL`) or `make dev`'s stand-in
     * is there. Without one the SSO button is hidden unless the
     * `sso_broker_url` setting names a broker.
     */
    brokerNamed: boolean;
    /** The `client_id` the broker knows this client by (`VITE_SSO_CLIENT_ID`). */
    clientId: string;
    /** The WebSocket endpoint a broker-made browser account dials; the `sso_websocket_url` setting wins. */
    websocketUrl: string;
}

const env = import.meta.env;

/** The example rig's broker, the default when none is named. */
export const DEFAULT_BROKER = 'https://sso.gosplan.ee';

/**
 * The product's name, as the window's title and the notices carry it. A
 * brand, not words: never translated, the same in every build.
 */
export const APP_NAME = 'another.im';

/** The server a sign-in or a sign-up names unless another is chosen; a web deployment's own list goes before it (state/site.ts). */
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

/**
 * `AUTH_SOURCES` as the welcome screen orders its buttons: xmpp, then sso.
 * Empty, unset or `all` is both; an unknown name is dropped.
 */
export function parseSources(value: unknown): AuthSource[] {
    const text = String(value ?? '').trim();
    if (!text || text.toLowerCase() === 'all') return [...ALL_SOURCES];
    const wanted = text
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
    return ALL_SOURCES.filter((name) => wanted.includes(name));
}

/**
 * The ways in from the sources: the password, the registration and the
 * device-link code come with `xmpp`, the broker sign-in with `sso`.
 */
export function defaultAuth(sources: readonly AuthSource[]): AuthMethods {
    const xmpp = sources.includes('xmpp');
    return { password: xmpp, modern: xmpp, sso: sources.includes('sso') };
}

const SOURCES = parseSources(env.VITE_AUTH_SOURCES);

export const buildConfig: BuildConfig = {
    sources: SOURCES,
    auth: defaultAuth(SOURCES),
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
    backup: __MODULE_BACKUP__,
} as const;
