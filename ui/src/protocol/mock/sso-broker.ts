import type { SsoHost } from '../../state/sso.js';
import { AVATARS } from './fixtures.js';

/**
 * A stand-in for the SSO broker, for `make dev-eesti` and the tests:
 * the two endpoints the client uses, checked the way another-xmpp-server's
 * sso-broker checks them (`handlers.rs`), with GovSSO's method chooser
 * reduced to one button.
 *
 * Not in the mock backend, for the reason `mockUploadHost` is not: the
 * broker is not the backend, and the page talks to it over HTTP. The Vite
 * dev server answers `/mock-sso/` with this (vite.config.ts, `apply:
 * 'serve'`), so no build carries it, and the page signs in by the real
 * redirect round trip -- sessionStorage, the address bar, the token POST.
 */
export interface BrokerReply {
    status: number;
    type: string;
    body: string;
}

interface Issued {
    clientId: string;
    redirectUri: string;
    challenge: string;
    used: boolean;
}

/** The person the stand-in signs everyone in as. */
export const MOCK_PERSON = {
    jid: 'mari.maasikas@another.im',
    display_name: 'Mari Maasikas',
    given_name: 'Mari',
    family_name: 'Maasikas',
};

function b64url(bytes: ArrayBuffer): string {
    return btoa(String.fromCharCode(...new Uint8Array(bytes)))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
}

function json(status: number, body: unknown): BrokerReply {
    return { status, type: 'application/json', body: JSON.stringify(body) };
}

function oauthError(status: number, error: string, description: string): BrokerReply {
    return json(status, { error, error_description: description });
}

/** `with_query` in handlers.rs: `?` or `&`, whichever the URI needs. */
function withQuery(uri: string, pairs: Record<string, string>): string {
    return `${uri}${uri.includes('?') ? '&' : '?'}${new URLSearchParams(pairs).toString()}`;
}

function escape(s: string): string {
    return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

export class MockBroker {
    #codes = new Map<string, Issued>();
    #seq = 0;

    /** Answer one request under the broker's base path, or null for "not mine". */
    async handle(method: string, path: string, query: URLSearchParams, body: string): Promise<BrokerReply | null> {
        if (method === 'GET' && path === '/v1/authorize') return this.#authorize(query);
        if (method === 'POST' && path === '/v1/token') return this.#token(body);
        return null;
    }

    #authorize(q: URLSearchParams): BrokerReply {
        const redirectUri = q.get('redirect_uri') ?? '';
        const state = q.get('state') ?? '';
        // Before the redirect URI is known to be good, errors stay here.
        if (!q.get('client_id')) return oauthError(401, 'invalid_client', 'unknown client_id');
        if (!redirectUri || redirectUri.includes('#')) {
            return oauthError(400, 'invalid_request', 'redirect_uri is not registered for this client');
        }
        const refuse = (error: string, description: string) =>
            page(
                `<p>${escape(description)}</p><p><a href="${escape(
                    withQuery(redirectUri, { error, error_description: description, state }),
                )}">Back to the app</a></p>`,
            );
        if (state.length < 8 || state.length > 512) return refuse('invalid_request', 'state must be 8 to 512 characters');
        if (q.get('response_type') !== 'code') return refuse('unsupported_response_type', 'response_type must be code');
        if (q.get('code_challenge_method') !== 'S256') return refuse('invalid_request', 'code_challenge_method must be S256');
        const challenge = q.get('code_challenge') ?? '';
        if (!/^[A-Za-z0-9_-]{43}$/.test(challenge)) {
            return refuse('invalid_request', 'code_challenge must be base64url of a SHA-256 digest');
        }
        const code = `mock-code-${++this.#seq}-${Math.random().toString(36).slice(2)}`;
        this.#codes.set(code, { clientId: q.get('client_id')!, redirectUri, challenge, used: false });
        const yes = withQuery(redirectUri, { code, state });
        const no = withQuery(redirectUri, { error: 'user_cancel', error_description: 'You cancelled the sign-in.', state });
        return page(
            `<h1>Stand-in sign-in</h1>
             <p>The development server's broker. A real one sends you to the state's sign-in page here
             (Mobile-ID, Smart-ID, ID-card).</p>
             <p><a class="go" href="${escape(yes)}">Sign in as ${escape(MOCK_PERSON.display_name)}</a></p>
             <p><a href="${escape(no)}">Cancel</a></p>`,
        );
    }

    async #token(raw: string): Promise<BrokerReply> {
        let req: Record<string, unknown>;
        try {
            req = JSON.parse(raw) as Record<string, unknown>;
        } catch (e) {
            return oauthError(400, 'invalid_request', `body is not the expected JSON: ${String(e)}`);
        }
        const s = (k: string) => (typeof req[k] === 'string' ? (req[k] as string) : '');
        if (s('grant_type') !== 'authorization_code') {
            return oauthError(400, 'unsupported_grant_type', 'grant_type must be authorization_code');
        }
        const issued = this.#codes.get(s('code'));
        if (!issued) return oauthError(400, 'invalid_grant', 'unknown code');
        if (s('client_id') !== issued.clientId) return oauthError(401, 'invalid_client', 'unknown client_id');
        if (issued.used) return oauthError(400, 'invalid_grant', 'code already used');
        // Spent before anything else is checked, as the broker does: no second guess.
        issued.used = true;
        if (s('redirect_uri') !== issued.redirectUri) {
            return oauthError(400, 'invalid_grant', 'redirect_uri does not match the one the code was issued for');
        }
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s('code_verifier')));
        if (b64url(digest) !== issued.challenge) return oauthError(400, 'invalid_grant', 'PKCE verification failed');
        return json(200, {
            jid: MOCK_PERSON.jid,
            credential: { type: 'password', secret: `mock-secret-${this.#seq}` },
            display_name: MOCK_PERSON.display_name,
            given_name: MOCK_PERSON.given_name,
            family_name: MOCK_PERSON.family_name,
            photo: { type: 'image/png', data: AVATARS['pavel@another.im']!.data },
            expires_in: 7776000,
        });
    }
}

function page(content: string): BrokerReply {
    return {
        status: 200,
        type: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width">
<title>Stand-in sign-in</title>
<body style="font-family:sans-serif;background:#01355f;color:#eee;max-width:28rem;margin:4rem auto;padding:0 1rem">
${content}
<style>a{color:#eee}a.go{display:inline-block;padding:.8rem 1.4rem;border-radius:2rem;background:#eee;color:#00294c;font-weight:bold;text-decoration:none}</style>
</body>`,
    };
}

/** Where the mock page's broker stand-in says it lives (`?sso`): never dialled, `mockSsoHost` answers for it. */
export const MOCK_BROKER_URL = 'https://sso.mock.another.im';

/**
 * The same broker inside the page, for a build with no dev server to
 * answer `/mock-sso/` (the mock build the smokes and the UI crawl load):
 * `?sso` (boot.ts) gives the sign-in this host in the place of the
 * redirect host and names MOCK_BROKER_URL in the `sso_broker_url`
 * setting, so the welcome screen offers the organisation's sign-in. The
 * host is the desktop's loopback host in its shape -- the page stays, the
 * way back comes as the URL the browser returned to -- and the browser's
 * part is `MockBroker`'s: its authorize page is read and its "Sign in as
 * Mari Maasikas" taken, the token traded with it. `?sso=cancel` takes the
 * page's Cancel instead (the broker's `user_cancel`); `?sso=hold` never
 * comes back, the sign-in left waiting for the browser.
 */
export function mockSsoHost(mode: string): SsoHost {
    const broker = new MockBroker();
    const ask = async (method: string, url: string, body: string): Promise<BrokerReply> => {
        // The broker's two endpoints, under whatever base path it is named with.
        const u = new URL(url);
        const at = u.pathname.lastIndexOf('/v1/');
        const reply = await broker.handle(method, at < 0 ? u.pathname : u.pathname.slice(at), u.searchParams, body);
        return reply ?? { status: 404, type: 'text/plain', body: 'not found' };
    };
    return {
        async prepare() {
            return 'http://127.0.0.1:47613/sso';
        },
        async open(url) {
            if (mode === 'hold') return new Promise<string | null>(() => undefined);
            const page = await ask('GET', url, '');
            const links = [...page.body.matchAll(/href="([^"]*)"/g)].map((m) => m[1]!.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
            const back = mode === 'cancel' ? links[1] : links[0];
            if (!back) throw new Error(`the broker answered ${page.status}: ${page.body}`);
            return back;
        },
        async show() {},
        cancel() {},
        async post(url, body) {
            const r = await ask('POST', url, body);
            return { status: r.status, text: r.body };
        },
    };
}
