import { describe, expect, it } from 'vitest';
import { MOCK_PERSON, MockBroker } from '../src/protocol/mock/sso-broker.js';

/*
 * The development server's stand-in SSO broker (protocol/mock/sso-broker.ts):
 * the two endpoints the sign-in uses, refusing what another-xmpp-server's
 * broker refuses, in its words.
 */

const REDIRECT = 'https://app.example/sso?from=dev';

async function challengeOf(verifier: string): Promise<string> {
    const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    return btoa(String.fromCharCode(...new Uint8Array(d)))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
}

function query(over: Record<string, string | null> = {}): URLSearchParams {
    const q: Record<string, string | null> = {
        client_id: 'another.im',
        redirect_uri: REDIRECT,
        state: 'state-1234',
        response_type: 'code',
        code_challenge_method: 'S256',
        code_challenge: 'A'.repeat(43),
        ...over,
    };
    return new URLSearchParams(Object.entries(q).filter(([, v]) => v !== null) as Array<[string, string]>);
}

/** The links on a page the broker answered with. */
function links(body: string): string[] {
    return [...body.matchAll(/href="([^"]*)"/g)].map((m) => m[1]!.replace(/&amp;/g, '&'));
}

describe('the authorize page', () => {
    it('answers only its two endpoints', async () => {
        const b = new MockBroker();
        await expect(b.handle('GET', '/v1/token', query(), '')).resolves.toBeNull();
        await expect(b.handle('POST', '/v1/authorize', query(), '')).resolves.toBeNull();
    });

    it('keeps errors to itself until the redirect URI is known to be good', async () => {
        const b = new MockBroker();
        const noClient = await b.handle('GET', '/v1/authorize', query({ client_id: null }), '');
        expect(noClient).toEqual({ status: 401, type: 'application/json', body: JSON.stringify({ error: 'invalid_client', error_description: 'unknown client_id' }) });
        for (const redirect_uri of [null, 'https://app.example/#frag']) {
            const r = (await b.handle('GET', '/v1/authorize', query({ redirect_uri }), ''))!;
            expect(r.status).toBe(400);
            expect(JSON.parse(r.body)).toEqual({ error: 'invalid_request', error_description: 'redirect_uri is not registered for this client' });
        }
    });

    it('sends every other refusal back to the app, with the state', async () => {
        const b = new MockBroker();
        const cases: Array<[Record<string, string | null>, string, string]> = [
            [{ state: 'short' }, 'invalid_request', 'state must be 8 to 512 characters'],
            [{ state: null }, 'invalid_request', 'state must be 8 to 512 characters'],
            [{ state: 's'.repeat(513) }, 'invalid_request', 'state must be 8 to 512 characters'],
            [{ response_type: 'token' }, 'unsupported_response_type', 'response_type must be code'],
            [{ code_challenge_method: 'plain' }, 'invalid_request', 'code_challenge_method must be S256'],
            [{ code_challenge: 'too-short' }, 'invalid_request', 'code_challenge must be base64url of a SHA-256 digest'],
            [{ code_challenge: null }, 'invalid_request', 'code_challenge must be base64url of a SHA-256 digest'],
        ];
        for (const [over, error, description] of cases) {
            const r = (await b.handle('GET', '/v1/authorize', query(over), ''))!;
            expect(r).toMatchObject({ status: 200, type: 'text/html; charset=utf-8' });
            expect(r.body).toContain(`<p>${description}</p>`);
            const [back] = links(r.body);
            const url = new URL(back!);
            expect(`${url.origin}${url.pathname}`).toBe('https://app.example/sso');
            expect(url.searchParams.get('from')).toBe('dev');
            expect(url.searchParams.get('error')).toBe(error);
            expect(url.searchParams.get('error_description')).toBe(description);
            expect(url.searchParams.get('state')).toBe(over.state === undefined ? 'state-1234' : (over.state ?? ''));
        }
    });

    it('offers to sign in as the stand-in person, or to cancel, each back at a URI with no query of its own', async () => {
        const b = new MockBroker();
        const r = (await b.handle('GET', '/v1/authorize', query({ redirect_uri: 'https://app.example/cb' }), ''))!;
        expect(r.body).toContain(`Sign in as ${MOCK_PERSON.display_name}`);
        const [yes, no] = links(r.body).map((l) => new URL(l));
        expect(yes!.search).toMatch(/^\?code=mock-code-1-/);
        expect(yes!.searchParams.get('state')).toBe('state-1234');
        expect(no!.searchParams.get('error')).toBe('user_cancel');
        expect(no!.searchParams.get('error_description')).toBe('You cancelled the sign-in.');
    });
});

describe('the token endpoint', () => {
    async function issued(b: MockBroker, verifier = 'v'.repeat(50)) {
        const r = (await b.handle('GET', '/v1/authorize', query({ code_challenge: await challengeOf(verifier) }), ''))!;
        return new URL(links(r.body)[0]!).searchParams.get('code')!;
    }
    const post = (b: MockBroker, body: unknown) => b.handle('POST', '/v1/token', new URLSearchParams(), typeof body === 'string' ? body : JSON.stringify(body));
    const err = async (p: Promise<{ status: number; body: string } | null>) => {
        const r = (await p)!;
        return [r.status, JSON.parse(r.body).error, JSON.parse(r.body).error_description];
    };

    it('trades a code and its verifier for the person and a password, once', async () => {
        const b = new MockBroker();
        const code = await issued(b);
        const req = { grant_type: 'authorization_code', code, client_id: 'another.im', redirect_uri: REDIRECT, code_verifier: 'v'.repeat(50) };
        const r = (await post(b, req))!;
        expect(r.status).toBe(200);
        expect(JSON.parse(r.body)).toMatchObject({
            jid: MOCK_PERSON.jid,
            credential: { type: 'password', secret: 'mock-secret-1' },
            given_name: 'Mari',
            family_name: 'Maasikas',
            photo: { type: 'image/png' },
            expires_in: 7776000,
        });
        expect(await err(post(b, req))).toEqual([400, 'invalid_grant', 'code already used']);
    });

    it('refuses a body that is not JSON, another grant, an unknown code and another client', async () => {
        const b = new MockBroker();
        const code = await issued(b);
        const [status, error, description] = await err(post(b, '{nope'));
        expect([status, error]).toEqual([400, 'invalid_request']);
        expect(description).toMatch(/^body is not the expected JSON: SyntaxError/);
        expect(await err(post(b, { grant_type: 'password' }))).toEqual([400, 'unsupported_grant_type', 'grant_type must be authorization_code']);
        expect(await err(post(b, { grant_type: 'authorization_code', code: 42 }))).toEqual([400, 'invalid_grant', 'unknown code']);
        expect(await err(post(b, { grant_type: 'authorization_code', code, client_id: 'other' }))).toEqual([401, 'invalid_client', 'unknown client_id']);
    });

    it('spends a code on a wrong redirect URI or a wrong verifier, leaving no second guess', async () => {
        const b = new MockBroker();
        const a = await issued(b);
        const base = { grant_type: 'authorization_code', client_id: 'another.im', redirect_uri: REDIRECT, code_verifier: 'v'.repeat(50) };
        expect(await err(post(b, { ...base, code: a, redirect_uri: 'https://elsewhere' }))).toEqual([
            400,
            'invalid_grant',
            'redirect_uri does not match the one the code was issued for',
        ]);
        expect(await err(post(b, { ...base, code: a }))).toEqual([400, 'invalid_grant', 'code already used']);
        const c = await issued(b);
        expect(await err(post(b, { ...base, code: c, code_verifier: 'w'.repeat(50) }))).toEqual([400, 'invalid_grant', 'PKCE verification failed']);
        expect(await err(post(b, { ...base, code: c }))).toEqual([400, 'invalid_grant', 'code already used']);
    });
});
