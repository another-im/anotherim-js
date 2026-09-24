/**
 * Which product this build is: one tree, a build switch -- the Qt client's
 * `ANOTHER_QT_ESTONIAN` (CMakeLists.txt) as a Vite variable.
 *
 * - **plain** (the default): a Jabber ID and a password, nothing else;
 * - **eesti** (`VITE_EDITION=eesti`, which the `-eesti` make targets set): "Sign in
 *   with Estonian ID" through the SSO broker as the only way in (no Jabber ID
 *   form, a custom broker address folded under the button), the Eesti
 *   welcome screen, the profile screen after a state sign-in and the
 *   contacts-first gate on the chat page (docs/eesti-edition.md).
 *
 * Every Estonian part asks `edition.eesti` when it draws or acts, never at
 * import time, which is `App.ssoAvailable` read at run time: the code is
 * compiled into both products, and what the plain one shows is exactly what
 * it showed before the edition existed. It is an object rather than a
 * constant so a test can build either product without a second bundle.
 *
 * Which ways in a build offers is a separate matter from which product it
 * is (`edition.auth`, docs/eesti-edition.md "Which ways in a build offers"):
 * the edition sets the defaults, and `VITE_AUTH_PASSWORD`, `VITE_AUTH_MODERN`
 * and `VITE_AUTH_SSO` (make's `AUTH_PASSWORD=0|1` and friends) override each
 * one -- another-im-qt's `ANOTHER_QT_AUTH_*` CMake variables.
 */

/** The ways in, each a build-time switch. */
export interface AuthMethods {
    /** Normal auth: a Jabber ID and a password, and in-band registration (XEP-0077) with it. */
    password: boolean;
    /** Modern auth: signing this device in with a code from one already signed in (SASL2 + FAST, the device link). */
    modern: boolean;
    /** Gov.SSO: the state sign-in through the SSO broker (docs/eesti-edition.md). */
    sso: boolean;
}
export interface Edition {
    /** The Estonian edition's switch; false in the plain client. */
    eesti: boolean;
    /** Which ways in this build offers; the edition's defaults unless `VITE_AUTH_*` says otherwise. */
    auth: AuthMethods;
    /**
     * The SSO agent this build was pointed at (`ANOTHER_QT_SSO_BROKER_URL`).
     * The `sso_broker_url` setting wins over it at run time (`SsoLogin.cpp`).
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
     * The RFC 7395 endpoint a browser account made by a state sign-in dials,
     * since the page has no TCP socket and the broker names no WebSocket.
     * The `sso_websocket_url` setting wins over it; empty leaves it out.
     */
    websocketUrl: string;
}

const env = import.meta.env;

/** The example rig's broker, as `SsoLogin::kDefaultBroker` compiles it in. */
export const DEFAULT_BROKER = 'https://sso.gosplan.ee';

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

/**
 * The edition's ways in: the plain client is an XMPP client, a password and a
 * device-link code; the Estonian edition signs in through the state and
 * nothing else, by the user's decision (docs/eesti-edition.md).
 */
export function defaultAuth(eesti: boolean): AuthMethods {
    return eesti ? { password: false, modern: false, sso: true } : { password: true, modern: true, sso: false };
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

function authFromEnv(eesti: boolean): AuthMethods {
    const d = defaultAuth(eesti);
    return {
        password: authSwitch(env.VITE_AUTH_PASSWORD, d.password),
        modern: authSwitch(env.VITE_AUTH_MODERN, d.modern),
        sso: authSwitch(env.VITE_AUTH_SSO, d.sso),
    };
}

const EESTI = env.VITE_EDITION === 'eesti';

export const edition: Edition = {
    eesti: EESTI,
    auth: authFromEnv(EESTI),
    brokerUrl: defaultBroker(),
    clientId: String(env.VITE_SSO_CLIENT_ID ?? '').trim() || 'another-im-qt',
    websocketUrl: String(env.VITE_SSO_WEBSOCKET_URL ?? '').trim(),
};
