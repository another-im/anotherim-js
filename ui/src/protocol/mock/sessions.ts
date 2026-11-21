import type { JsonValue } from '../frames.js';
import { mockHandler } from './handlers.js';

/*
 * Our account's sessions (state/sessions.ts, views/own-sessions.ts): the
 * mock server speaks XEP-0494 (urn:xmpp:cam:0) as anotherim-server's
 * mod_client_access does, with its https://ns.another.im/client-access/0 sessions,
 * push registrations and last address as libtacky hands them on, and
 * lists five clients -- this tab and a phone (online, the two resources
 * people.ts names), a tablet's Conversations waiting to resume (XEP-0198),
 * a laptop's Gajim signed out, and a push registration left by an app no
 * longer signed in.
 *
 * The other case, a server without it, for a test, a smoke screen or the
 * console:
 *     anotherim.backend.notify('mock', 'clientAccess', { on: 0 })
 * after which `clients supported` answers false, as libtacky does for a
 * server with neither namespace, and My profile falls back to our presence
 * resources.
 */

/** This tab's XEP-0388 user-agent id. */
export const MOCK_UA_ID = '6f1c2a5e-0b7d-4c33-9a51-2e8d7c4b1f90';

const HOUR = 3600_000;
const DAY = 24 * HOUR;

/** The resources of ours people.ts lists online. */
export const OWN_TAB = 'web';
export const OWN_PHONE = 'another.im.Rk2vX0aQ-p';

const OFF = 'sessions.off';

function iso(ms: number): string {
    return new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
}

function clients(now: number): Array<Record<string, JsonValue>> {
    const session = (resource: string, ip: string, state: string, since: number): JsonValue => ({ resource, ip, state, since: iso(since), conn: 'c2s' });
    return [
        {
            id: 'c7d1e0a2b9f4',
            type: 'session',
            connected: true,
            first_seen: iso(now - 40 * DAY),
            last_seen: iso(now),
            software: 'another.im',
            uri: 'https://another.im',
            device: '',
            auth: ['fast', 'password'],
            permission: 'unrestricted',
            sessions: [session(OWN_TAB, '198.51.100.23', 'online', now - 2 * HOUR)],
            push: [],
        },
        {
            id: 'c2b9e4f7055a',
            type: 'session',
            connected: true,
            first_seen: iso(now - 12 * DAY),
            last_seen: iso(now),
            software: 'another.im',
            uri: 'https://another.im',
            device: 'Pixel 8 (Android)',
            auth: ['fast', 'password'],
            permission: 'unrestricted',
            sessions: [session(OWN_PHONE, '203.0.113.7', 'online', now - 5 * HOUR)],
            push: ['push.another.im'],
        },
        {
            id: 'cc41d0e8a7b2',
            type: 'session',
            connected: true,
            first_seen: iso(now - 64 * DAY),
            last_seen: iso(now - 42 * 60_000),
            software: 'Conversations',
            uri: 'https://conversations.im',
            device: 'Galaxy Tab S9',
            auth: ['fast'],
            permission: 'unrestricted',
            sessions: [session('Conversations.x7Gq', '203.0.113.88', 'hibernated', now - 26 * HOUR)],
            push: ['p2.siacs.eu'],
        },
        {
            id: 'c9a0f6b312c4',
            type: 'access',
            connected: false,
            first_seen: iso(now - 200 * DAY),
            last_seen: iso(now - 3 * DAY - 5 * HOUR),
            software: 'Gajim',
            uri: 'https://gajim.org',
            device: 'Work laptop (Windows)',
            auth: ['password'],
            permission: 'unrestricted',
            sessions: [],
            push: [],
            last_ip: '192.0.2.140',
        },
        {
            id: 'p5e2c8a01d77',
            type: 'access',
            connected: false,
            first_seen: iso(now - 9 * DAY),
            last_seen: '',
            software: '',
            device: '',
            auth: [],
            permission: 'restricted',
            sessions: [],
            push: ['push.another.im'],
        },
    ];
}

mockHandler('account.user_agent_id', () => MOCK_UA_ID);

/** The full JID this tab's session is bound to (libtacky 1.1.7). */
mockHandler('conn.bound_jid', (_args, ctx) => `${ctx.acc}/${OWN_TAB}`);

/** Whether the server manages clients (libtacky 1.1.8 `clients supported`): yes, unless turned off. */
mockHandler('clients.supported', (_args, ctx): JsonValue => !ctx.state.get(OFF));

mockHandler('clients.list', (_args, ctx): JsonValue => {
    if (ctx.state.get(OFF)) throw new Error('Listing the clients failed');
    return clients(Date.now());
});

mockHandler('mock.clientAccess', (args, ctx) => {
    ctx.state.set(OFF, !Number(args.on ?? 1));
});
