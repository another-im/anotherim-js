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
 */
export interface Edition {
    /** The Estonian edition's switch; false in the plain client. */
    eesti: boolean;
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

export const edition: Edition = {
    eesti: env.VITE_EDITION === 'eesti',
    brokerUrl: defaultBroker(),
    clientId: String(env.VITE_SSO_CLIENT_ID ?? '').trim() || 'another-im-qt',
    websocketUrl: String(env.VITE_SSO_WEBSOCKET_URL ?? '').trim(),
};
