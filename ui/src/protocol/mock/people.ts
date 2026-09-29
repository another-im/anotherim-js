import type { JsonValue } from '../frames.js';
import { QrCode, Ecc } from '../../vendor/qrcodegen.js';
import { mockHandler, mockStartup, type MockContext } from './handlers.js';

/*
 * The domain's services, as tacky's search.tcl discovers them (every
 * disco#info identity in `identities`, GATEWAYS-CONTRACT.md): a vjud-style
 * directory answering jabber:iq:search with a real data form, and three
 * gateways -- Telegram (another-telegram-gateway: the `register`, `unlock`,
 * `lock` and `unregister` commands of gateway.tcl, the QR as an inline BoB
 * image, a presence status that says `locked` until unlocked), Matrix
 * (ejabberd's mod_matrix_gw: no commands, reached by `@user:server`) and
 * SIP (mod_jingle: no commands, reached by a phone number). `gateway
 * resolve` classifies an address the way search.tcl does, `matrix chat` and
 * `matrix join` translate like matrix.tcl, and `disco info` answers for each
 * service.
 */

const DOMAIN = 'another.im';
const DIRECTORY = `vjud.${DOMAIN}`;
const TELEGRAM = `telegram.${DOMAIN}`;
const MATRIX = `matrix.${DOMAIN}`;
const SIP = `sip.${DOMAIN}`;
const COMMANDS = 'http://jabber.org/protocol/commands';

interface MockService {
    jid: string;
    name: string;
    category: string;
    type: string;
    features: string[];
    identities: Array<{ category: string; type: string; name: string }>;
}

const SERVICES: MockService[] = [
    {
        jid: `conference.${DOMAIN}`,
        name: 'Chatrooms',
        category: 'conference',
        type: 'text',
        features: ['http://jabber.org/protocol/muc', 'http://jabber.org/protocol/disco#items'],
        identities: [{ category: 'conference', type: 'text', name: 'Chatrooms' }],
    },
    {
        jid: DIRECTORY,
        name: `People on ${DOMAIN}`,
        category: 'directory',
        type: 'user',
        features: ['jabber:iq:search', 'vcard-temp'],
        identities: [{ category: 'directory', type: 'user', name: `People on ${DOMAIN}` }],
    },
    {
        jid: TELEGRAM,
        name: 'Telegram',
        category: 'gateway',
        type: 'telegram',
        // Searchable: a public username answers with the person's address here.
        features: [COMMANDS, 'jabber:iq:search', 'http://jabber.org/protocol/disco#info', 'http://jabber.org/protocol/disco#items', 'vcard-temp'],
        identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }],
    },
    {
        jid: MATRIX,
        name: 'Matrix',
        category: 'gateway',
        type: 'matrix',
        features: ['http://jabber.org/protocol/disco#info'],
        // mod_matrix_gw lists itself as a gateway and a room service both.
        identities: [
            { category: 'gateway', type: 'matrix', name: 'Matrix' },
            { category: 'conference', type: 'text', name: 'Matrix rooms' },
        ],
    },
    {
        jid: SIP,
        name: 'Telephone',
        category: 'gateway',
        type: 'sip',
        features: ['http://jabber.org/protocol/disco#info', 'urn:xmpp:jingle:1'],
        identities: [{ category: 'gateway', type: 'sip', name: 'Telephone' }],
    },
];

mockHandler('search.services', () => SERVICES as unknown as JsonValue);

mockHandler('disco.info', (args) => {
    const jid = String(args.jid ?? '').toLowerCase();
    if (jid === DOMAIN) {
        return {
            identities: [{ category: 'server', type: 'im', name: 'ejabberd' }],
            features: [COMMANDS, 'jabber:iq:register', 'urn:xmpp:mam:2', 'vcard-temp'],
        };
    }
    // A room on the MUC service (the join sheet's hint asks, `probeRoom`).
    if (jid.endsWith('@conference.another.im')) {
        return {
            identities: [{ category: 'conference', type: 'text', name: jid.split('@')[0]! }],
            features: ['http://jabber.org/protocol/muc'],
        };
    }
    const s = SERVICES.find((x) => x.jid === jid);
    if (!s) throw new Error('item-not-found');
    return { identities: s.identities, features: s.features } as unknown as JsonValue;
});

// -- the Telegram gateway's presence: locked until the passphrase, linked after --

function tgState(ctx: MockContext): { linked: boolean; locked: boolean } {
    let s = ctx.state.get('telegram') as { linked: boolean; locked: boolean } | undefined;
    if (!s) {
        s = { linked: true, locked: true };
        ctx.state.set('telegram', s);
    }
    return s;
}

function tgStatus(ctx: MockContext): string {
    const s = tgState(ctx);
    if (!s.linked) return '';
    return s.locked ? 'locked: unlock with your passphrase' : 'linked';
}

mockHandler('presence.get', (args, ctx) => {
    const jid = String(args.jid ?? '').toLowerCase();
    if (jid === TELEGRAM) {
        const s = tgState(ctx);
        return { show: s.linked && s.locked ? 'away' : '', status: tgStatus(ctx), priority: 0, idle_since: 0, client: {} };
    }
    if (jid === MATRIX || jid === SIP) return { show: '', status: '', priority: 0, idle_since: 0, client: {} };
    return { show: 'offline', status: '', priority: 0, idle_since: 0, client: {} };
});

mockHandler('presence.resources', (args): JsonValue => {
    const jid = String(args.jid ?? '').toLowerCase();
    // One of the mock's people offers commands from their client.
    if (jid === `pavel@${DOMAIN}`) {
        return {
            desk: {
                show: '',
                status: '',
                priority: 5,
                idle_since: 0,
                client_form: 'pc',
                client: { name: 'another.im', version: '0.6', features: [COMMANDS, 'urn:xmpp:jingle:1'] },
            },
        };
    }
    return {};
});

/**
 * What each service lists (disco#items): the Telegram gateway lists the
 * user's chats as `<id>@telegram.<domain>` with their names, once unlocked.
 */
mockHandler('disco.items', (args, ctx): JsonValue => {
    const jid = String(args.jid ?? '').toLowerCase();
    if (jid === DOMAIN) return SERVICES.map((s) => ({ jid: s.jid, name: s.name, node: '' }));
    if (jid === TELEGRAM) {
        const s = tgState(ctx);
        if (!s.linked) {
            // disco.tcl: an item-not-found is an empty list plus a word about why.
            ctx.later(() => ctx.emit('disco', 'Empty', { acc: ctx.acc, jid: TELEGRAM, node: '', condition: 'item-not-found' }), 10);
            return [];
        }
        return [
            { jid: `100200300@${TELEGRAM}`, name: 'Mari Kask', node: '' },
            { jid: `100200301@${TELEGRAM}`, name: 'Tõnu Sepp', node: '' },
            { jid: `-1001234567890@${TELEGRAM}`, name: 'Tartu Tcl meetup', node: '' },
        ];
    }
    return [];
});

function tgPresenceChanged(ctx: MockContext): void {
    ctx.emit('presence', 'Changed', { acc: ctx.acc, jid: TELEGRAM });
}

/** The gateway subscribes back once linked: the knock the requests card tells apart. */
mockStartup((ctx) => {
    ctx.later(() => {
        ctx.emit('roster', 'Subscribe', {
            acc: ctx.acc,
            jid: TELEGRAM,
            type: 'subscribe',
            nick: 'Telegram',
            status: '',
            preauth: false,
        });
    }, 1600);
});

// -- addresses ---------------------------------------------------------------

/** matrix.tcl's escaping of a Matrix id into a JID node (`%` between user and server). */
function matrixNode(id: string): string {
    const body = id.slice(1);
    const colon = body.indexOf(':');
    const user = colon < 0 ? body : body.slice(0, colon);
    const server = colon < 0 ? '' : body.slice(colon + 1);
    const esc = (s: string) => s.replace(/[%@/]/g, (c) => `\\${c.charCodeAt(0).toString(16)}`);
    return `${esc(user)}%${esc(server)}`;
}

/** E.164 after cleaning; digits without a + get one, as search.tcl does. */
function e164(text: string): string {
    let digits = text.replace(/[\s().-]/g, '');
    if (/^\d{6,15}$/.test(digits)) digits = `+${digits}`;
    return /^\+\d{6,15}$/.test(digits) ? digits : '';
}

mockHandler('gateway.resolve', (args) => {
    const address = String(args.address ?? '').trim();
    const no = (kind: string, error: string, label = '') => ({ kind, jid: '', gateway: '', label, ok: false, error });
    // search.tcl's words: "<matrix id> on Matrix", "<as typed> by telephone",
    // "<digits> on Telegram", the bare JID itself; unknown text is not-an-address.
    if (/^[@#!][^:\s]+:[^\s:]+$/.test(address)) {
        return { kind: 'matrix', jid: `${matrixNode(address)}@${MATRIX}`, gateway: MATRIX, label: `${address} on Matrix`, ok: true, error: '' };
    }
    const number = e164(address);
    if (number) return { kind: 'sip', jid: `${number}@${SIP}`, gateway: SIP, label: `${address} by telephone`, ok: true, error: '' };
    const bare = address.toLowerCase().replace(/[/?].*$/, '');
    if (!/^[^@\s]+@[^@\s]+$/.test(bare)) return no('unknown', 'not-an-address');
    const user = bare.slice(0, bare.indexOf('@'));
    const domain = bare.slice(bare.indexOf('@') + 1);
    if (domain === TELEGRAM) return { kind: 'telegram', jid: bare, gateway: TELEGRAM, label: `${user} on Telegram`, ok: true, error: '' };
    if (domain === MATRIX) return { kind: 'matrix', jid: bare, gateway: MATRIX, label: `${bare} on Matrix`, ok: true, error: '' };
    if (domain === SIP) return { kind: 'sip', jid: bare, gateway: SIP, label: `${user} by telephone`, ok: true, error: '' };
    return { kind: 'xmpp', jid: bare, gateway: '', label: bare, ok: true, error: '' };
});

mockHandler('matrix.gateway', () => MATRIX);

mockHandler('matrix.status', () => ({ gateway: MATRIX, domain: DOMAIN, available: true }));

mockHandler('matrix.chat', (args, ctx) => {
    const id = String(args.id ?? '');
    if (!id.startsWith('@')) throw new Error(`not a Matrix user id: "${id}"`);
    const peer = `${matrixNode(id)}@${MATRIX}`;
    for (const [jid, name] of [
        [MATRIX, 'Matrix'],
        [peer, id],
    ] as const) {
        if (!ctx.chats.some((c) => c.jid === jid)) {
            ctx.chats.push({
                jid,
                name,
                groupchat: false,
                autojoin: false,
                last_activity: 0,
                unread: 0,
                unread_mentions: 0,
                approved: false,
                groups: [],
                source: 'roster',
                subscription: 'none',
            });
            ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: ctx.chats.at(-1) as unknown as JsonValue });
        }
    }
    return peer;
});

mockHandler('matrix.join', (args, ctx) => {
    const id = String(args.id ?? '');
    if (!/^[#!]/.test(id)) throw new Error(`not a Matrix room: "${id}"`);
    const room = `${matrixNode(id)}@${MATRIX}`;
    if (!ctx.chats.some((c) => c.jid === `${room}?join`)) {
        ctx.chats.push({
            jid: `${room}?join`,
            name: id,
            groupchat: true,
            kind: 'muc',
            autojoin: true,
            last_activity: 0,
            unread: 0,
            unread_mentions: 0,
            approved: false,
            groups: [],
            source: 'bookmarks',
            room_state: 'joined',
        });
        ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: ctx.chats.at(-1) as unknown as JsonValue });
    }
    return `${room}?join`;
});

// -- the directory -------------------------------------------------------------

/** Public Telegram usernames the gateway can look up (amtd's `resolve`), and the address each gets here. */
const TELEGRAM_PEOPLE = [
    { username: 'alice_example', name: 'Alice Example', jid: `100200300@${TELEGRAM}` },
    { username: 'bob_builds', name: 'Bob', jid: `100200301@${TELEGRAM}` },
];

/** The form as forms::parse sends it: `var` keys, `value` lists, FORM_TYPE hidden. */
mockHandler('search.form', (args) => {
    if (args.service === TELEGRAM) {
        return {
            type: 'form',
            instructions: 'A public username. The result is their address at this gateway.',
            fields: [
                { var: 'FORM_TYPE', type: 'hidden', label: 'FORM_TYPE', required: false, value: ['jabber:iq:search'] },
                { var: 'username', type: 'text-single', label: 'Telegram username', required: true, value: [] },
            ],
        };
    }
    if (args.service !== DIRECTORY) throw new Error('The directory did not answer');
    return {
        type: 'form',
        instructions: 'Search by name. Only people who chose to be listed are found.',
        fields: [
            { var: 'FORM_TYPE', type: 'hidden', label: 'FORM_TYPE', required: false, value: ['jabber:iq:search'] },
            { var: 'user', type: 'text-single', label: 'User', required: false, value: [] },
            { var: 'fn', type: 'text-single', label: 'Full Name', required: false, value: [] },
            { var: 'given', type: 'text-single', label: 'Name', required: false, value: [] },
            { var: 'family', type: 'text-single', label: 'Family Name', required: false, value: [] },
        ],
    };
});

const LISTED = [
    { jid: `kadri@${DOMAIN}`, fn: 'Kadri Tamm', given: 'Kadri', family: 'Tamm', user: 'kadri' },
    { jid: `kalev@${DOMAIN}`, fn: 'Kalev Mets', given: 'Kalev', family: 'Mets', user: 'kalev' },
    { jid: `mirjam@${DOMAIN}`, fn: '', given: 'Mirjam', family: 'Kask', user: 'mirjam' },
];

mockHandler('search.submit', (args) => {
    const values = (args.values ?? {}) as Record<string, string>;
    if (args.service === TELEGRAM) {
        const want = String(values.username ?? '').replace(/^@/, '').toLowerCase();
        const rows = want ? TELEGRAM_PEOPLE.filter((p) => p.username.toLowerCase().startsWith(want)) : [];
        return {
            reported: [
                ['jid', 'Jabber ID'],
                ['name', 'Name'],
                ['username', 'Username'],
            ],
            rows: rows.map((p) => ({ jid: p.jid, fields: { jid: p.jid, name: p.name, username: `@${p.username}` } })),
        };
    }
    // The mock's own matching: every criterion given is a case-insensitive
    // prefix of the same column, as vjud's mnesia match roughly is.
    const rows = LISTED.filter((p) =>
        Object.entries(values).every(([k, v]) => {
            if (!v || k === 'FORM_TYPE') return true;
            const have = (p as Record<string, string>)[k] ?? '';
            return have.toLowerCase().startsWith(String(v).toLowerCase());
        }),
    );
    return {
        reported: [
            ['jid', 'Jabber ID'],
            ['fn', 'Full Name'],
            ['given', 'Name'],
            ['family', 'Family Name'],
        ],
        rows: rows.map(({ jid, ...fields }) => ({ jid, fields: { jid, ...fields } })),
    };
});

// -- commands --------------------------------------------------------------------

/** gateway.tcl's `Commands`, with the item's own JID as adhoc.tcl lists it. */
const TELEGRAM_COMMANDS = [
    { node: 'register', name: 'Link a Telegram account (QR code)', jid: TELEGRAM },
    { node: 'unlock', name: 'Unlock your Telegram session', jid: TELEGRAM },
    { node: 'lock', name: 'Lock your Telegram session', jid: TELEGRAM },
    { node: 'unregister', name: 'Unlink and log out of Telegram', jid: TELEGRAM },
];

/** The server's own commands (ejabberd's mod_configure), a result form among them. */
const SERVER_COMMANDS = [
    { node: 'http://jabber.org/protocol/admin#get-online-users-list', name: 'Get list of online users', jid: DOMAIN },
    { node: 'ping', name: 'Ping', jid: DOMAIN },
    { node: 'http://jabber.org/protocol/admin#announce', name: 'Send announcement to all users', jid: DOMAIN },
];

mockHandler('adhoc.list', (args) => {
    const jid = String(args.jid ?? '').toLowerCase();
    if (jid === TELEGRAM) return TELEGRAM_COMMANDS;
    if (jid === DOMAIN) return SERVER_COMMANDS;
    if (jid === `pavel@${DOMAIN}`) return [{ node: 'set-status', name: 'Set my status', jid: `pavel@${DOMAIN}/desk` }];
    return [];
});

/** A QR code as an SVG, base64, the kind of inline image XEP-0231 carries. */
function qrImage(text: string): string {
    const qr = QrCode.encodeText(text, Ecc.MEDIUM);
    let d = '';
    for (let y = 0; y < qr.size; y++) for (let x = 0; x < qr.size; x++) if (qr.getModule(x, y)) d += `M${x + 4},${y + 4}h1v1h-1z`;
    const n = qr.size + 8;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" width="${n * 6}" height="${n * 6}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
    return btoa(svg);
}

let sessions = 0;

mockHandler('adhoc.execute', (args, ctx) => {
    const jid = String(args.jid ?? '').toLowerCase();
    const node = String(args.node ?? '');
    const action = String(args.action ?? '');
    const sessionid = String(args.sessionid ?? '') || `mock-${++sessions}`;
    const values = (args.values ?? {}) as Record<string, string>;
    const stage = (over: Record<string, JsonValue>) => ({
        status: 'executing',
        sessionid,
        node,
        actions: [] as string[],
        default: '',
        notes: [] as JsonValue[],
        form: '',
        media: {},
        ...over,
    });
    const completed = (type: string, body: string) =>
        stage({ status: 'completed', notes: [{ type, body }] });
    if (action === 'cancel') return stage({ status: 'canceled' });
    if (args.sessionid && !String(args.sessionid).startsWith('mock-')) throw new Error('The session is not known (bad-sessionid)');

    if (jid === DOMAIN) return serverCommand(node, action, values, stage, completed);
    if (jid === `pavel@${DOMAIN}` || jid === `pavel@${DOMAIN}/desk`) {
        if (node !== 'set-status') throw new Error('No such command (item-not-found)');
        if (action === 'complete') return completed('info', `Status set to "${values.status ?? ''}".`);
        return stage({
            actions: ['complete'],
            default: 'complete',
            form: {
                type: 'form',
                title: 'Set my status',
                fields: [{ var: 'status', type: 'text-single', label: 'Status text', required: true, value: [] }],
            },
        });
    }
    if (jid !== TELEGRAM) throw new Error('No such command (item-not-found)');

    const tg = tgState(ctx);
    switch (node) {
        case 'register': {
            if (tg.linked && !tg.locked) return completed('info', "Already linked. Run 'unregister' first to use another account.");
            if (values.password !== undefined && values.password !== '') {
                tg.linked = true;
                tg.locked = false;
                tgPresenceChanged(ctx);
                return completed('info', 'Linked as Ann Tamm.');
            }
            if (values.url !== undefined) {
                // Next while the QR was up: the phone accepted it, the 2FA password is owed.
                return stage({
                    actions: ['complete'],
                    default: 'complete',
                    form: {
                        type: 'form',
                        title: 'Two-factor password',
                        instructions: "The phone accepted the login. Enter the account's two-factor password.",
                        fields: [{ var: 'password', type: 'text-private', label: 'Password', required: true, value: [] }],
                    },
                });
            }
            if (values.passphrase) {
                const url = `tg://login?token=${sessionid}`;
                return stage({
                    actions: ['next'],
                    default: 'next',
                    form: {
                        type: 'form',
                        title: 'Scan with Telegram',
                        instructions:
                            'On your phone: Telegram, Settings, Devices, Link Desktop Device. The code changes every 30 seconds; press Next to refresh it, or after scanning.',
                        fields: [
                            {
                                type: 'fixed',
                                label: 'QR code',
                                required: false,
                                value: ['Scan with Telegram'],
                                media: { cid: `sha1+${sessionid}@bob.xmpp.org`, type: 'image/svg+xml' },
                            },
                            { var: 'url', type: 'text-single', label: 'Login link', required: false, value: [url] },
                        ],
                    },
                    media: { _fixed1: { type: 'image/svg+xml', data: qrImage(url) } },
                });
            }
            return stage({
                actions: ['next'],
                default: 'next',
                form: {
                    type: 'form',
                    title: 'Link your Telegram account',
                    instructions:
                        'Choose a passphrase. It seals your Telegram session on this server; without it nobody, including the server, can open it. You will need it again after the server restarts.',
                    fields: [{ var: 'passphrase', type: 'text-private', label: 'Passphrase', required: true, value: [] }],
                },
            });
        }
        case 'unlock': {
            if (!tg.linked) return completed('error', 'Not registered.');
            if (values.passphrase !== undefined) {
                if (values.passphrase !== 'correct horse') return completed('error', 'Wrong passphrase.');
                tg.locked = false;
                tgPresenceChanged(ctx);
                return completed('info', 'Unlocked.');
            }
            return stage({
                actions: ['complete'],
                default: 'complete',
                form: {
                    type: 'form',
                    title: 'Unlock your Telegram session',
                    fields: [{ var: 'passphrase', type: 'text-private', label: 'Passphrase', required: true, value: [] }],
                },
            });
        }
        case 'lock':
            if (!tg.linked) return completed('error', 'Not registered.');
            tg.locked = true;
            tgPresenceChanged(ctx);
            return completed('info', 'Locked. Unlock with your passphrase when you want Telegram back.');
        case 'unregister':
            if (!tg.linked) return completed('info', 'Not registered.');
            tg.linked = false;
            tg.locked = false;
            tgPresenceChanged(ctx);
            return completed('info', 'Unlinked. The Telegram session on this server is gone.');
        default:
            throw new Error('No such command (item-not-found)');
    }
});

/** ejabberd's admin commands, enough of them to show each stage shape. */
function serverCommand(
    node: string,
    action: string,
    values: Record<string, string>,
    stage: (over: Record<string, JsonValue>) => JsonValue,
    completed: (type: string, body: string) => JsonValue,
): JsonValue {
    switch (node) {
        case 'ping':
            // No <actions/> on the first stage (XEP-0050 §3.4): the client
            // offers Run, and the execute that follows completes it.
            if (action === 'execute') return completed('info', 'Pong');
            return stage({ notes: [{ type: 'info', body: 'Run to ping the server.' }] });
        case 'http://jabber.org/protocol/admin#get-online-users-list':
            if (action === 'complete' || action === 'execute') {
                return stage({
                    status: 'completed',
                    form: {
                        type: 'result',
                        title: 'Online users',
                        fields: [{ var: 'FORM_TYPE', type: 'hidden', value: ['http://jabber.org/protocol/admin'] }],
                        reported: [
                            { var: 'jid', type: 'jid-single', label: 'Jabber ID' },
                            { var: 'resource', type: 'text-single', label: 'Resource' },
                            { var: 'since', type: 'text-single', label: 'Connected since' },
                        ],
                        items: [
                            [
                                { var: 'jid', value: [`kadri@${DOMAIN}`] },
                                { var: 'resource', value: ['phone'] },
                                { var: 'since', value: ['09:12'] },
                            ],
                            [
                                { var: 'jid', value: [`pavel@${DOMAIN}`] },
                                { var: 'resource', value: ['desk', 'phone'] },
                                { var: 'since', value: ['08:40'] },
                            ],
                        ],
                    },
                });
            }
            return stage({
                actions: ['complete'],
                default: 'complete',
                form: {
                    type: 'form',
                    title: 'Get list of online users',
                    fields: [
                        { var: 'FORM_TYPE', type: 'hidden', value: ['http://jabber.org/protocol/admin'] },
                        {
                            var: 'max_items',
                            type: 'list-single',
                            label: 'Maximum number of items to show',
                            required: false,
                            value: ['25'],
                            options: [
                                { label: '25', value: '25' },
                                { label: '50', value: '50' },
                                { label: 'None', value: 'none' },
                            ],
                        },
                    ],
                },
            });
        case 'http://jabber.org/protocol/admin#announce':
            if (action === 'complete') return completed('info', `Announced to everyone: "${values.body ?? ''}".`);
            return stage({
                actions: ['complete'],
                default: 'complete',
                form: {
                    type: 'form',
                    title: 'Send announcement to all users',
                    instructions: 'Fill out this form to make an announcement to all users.',
                    fields: [
                        { var: 'FORM_TYPE', type: 'hidden', value: ['http://jabber.org/protocol/admin'] },
                        { var: 'subject', type: 'text-single', label: 'Subject', required: false, value: [] },
                        { var: 'body', type: 'text-multi', label: 'Message body', required: true, value: [], desc: 'One paragraph per line.' },
                        {
                            var: 'to',
                            type: 'list-multi',
                            label: 'Deliver to',
                            required: false,
                            value: ['online'],
                            options: [
                                { label: 'Online users', value: 'online' },
                                { label: 'Everyone registered', value: 'all' },
                            ],
                        },
                        { var: 'also', type: 'jid-multi', label: 'Also send to', required: false, value: [] },
                        { var: 'urgent', type: 'boolean', label: 'Mark as urgent', required: false, value: ['0'] },
                    ],
                },
            });
        default:
            throw new Error('No such command (item-not-found)');
    }
}
