import type { JsonValue } from '../frames.js';
import { QrCode, Ecc } from '../../vendor/qrcodegen.js';
import { mockHandler, mockStartup, type MockContext } from './handlers.js';

/*
 * The domain's services, as tacky's search.tcl discovers them (every
 * disco#info identity in `identities`, GATEWAYS-CONTRACT.md): the
 * another.im people directory at people.<domain> (jabber:iq:search with a
 * form of name, phone and code; the `list` and `unlist` commands that
 * publish and take back one's own listing), and two
 * gateways -- Telegram (another-telegram-gateway: the `register`, `unlock`,
 * `lock` and `unregister` commands of gateway.tcl, the QR as an inline BoB
 * image, a presence status that says `locked` until unlocked) and SIP
 * (mod_jingle: no commands, reached by a phone number). `gateway resolve`
 * classifies an address the way search.tcl does, and `disco info` answers
 * for each service. Both gateways translate (jabber:iq:gateway): Telegram
 * a public username, the Telephone one a phone number.
 */

const DOMAIN = 'another.im';
const DIRECTORY = `people.${DOMAIN}`;
const TELEGRAM = `telegram.${DOMAIN}`;
const SIP = `sip.${DOMAIN}`;
const COMMANDS = 'http://jabber.org/protocol/commands';
const GATEWAY = 'jabber:iq:gateway';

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
        features: ['jabber:iq:search', COMMANDS, 'urn:tacky:directory:0'],
        identities: [{ category: 'directory', type: 'user', name: `People on ${DOMAIN}` }],
    },
    {
        jid: TELEGRAM,
        name: 'Telegram',
        category: 'gateway',
        type: 'telegram',
        // Searchable: a public username answers with the person's address here.
        features: [COMMANDS, GATEWAY, 'jabber:iq:search', 'http://jabber.org/protocol/disco#info', 'http://jabber.org/protocol/disco#items', 'vcard-temp'],
        identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }],
    },
    {
        jid: SIP,
        name: 'Telephone',
        category: 'gateway',
        type: 'sip',
        features: [GATEWAY, 'http://jabber.org/protocol/disco#info', 'urn:xmpp:jingle:1'],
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
        // Unavailable until linked, as tackygram is; away while locked.
        return { show: !s.linked ? 'offline' : s.locked ? 'away' : '', status: tgStatus(ctx), priority: 0, idle_since: 0, client: {} };
    }
    if (jid === SIP) return { show: '', status: '', priority: 0, idle_since: 0, client: {} };
    return { show: 'offline', status: '', priority: 0, idle_since: 0, client: {} };
});

mockHandler('presence.resources', (args): JsonValue => {
    const jid = String(args.jid ?? '').toLowerCase();
    // One of the mock's people offers commands from their client, and is
    // online on three devices, one of them away with a status line.
    if (jid === `pavel@${DOMAIN}`) {
        return {
            'another.im.xac1wFQW-x': {
                show: 'away',
                status: 'On the bus',
                priority: 0,
                idle_since: 0,
                client_form: 'phone',
                client: { name: 'another.im', version: '0.6', features: ['urn:xmpp:jingle:1'] },
            },
            'another.im (Js).vIRzbUtBlU': {
                show: '',
                status: '',
                priority: 1,
                idle_since: 0,
                client_form: 'web',
                client: { name: 'another.im (Js)', version: '0.6', features: [] },
            },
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
 * What each service lists (disco#items): the server its services and its
 * own nodes, the Telegram gateway the user's chats as
 * `<id>@telegram.<domain>` with their names, once unlocked.
 */
mockHandler('disco.items', (args, ctx): JsonValue => {
    const jid = String(args.jid ?? '').toLowerCase();
    if (jid === DOMAIN && !args.node) {
        // ejabberd lists its own administration nodes beside the services:
        // the same JID with a node (mod_configure, mod_announce, mod_adhoc_api).
        return [
            ...SERVICES.map((s) => ({ jid: s.jid, name: s.name, node: '' })),
            { jid: DOMAIN, name: 'API Commands', node: 'api-commands' },
            { jid: DOMAIN, name: 'Announcements', node: 'announce' },
            { jid: DOMAIN, name: 'Configuration', node: 'config' },
        ];
    }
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

/** E.164 after cleaning; digits without a + get one, as search.tcl does. */
function e164(text: string): string {
    let digits = text.replace(/[\s().-]/g, '');
    if (/^\d{6,15}$/.test(digits)) digits = `+${digits}`;
    return /^\+\d{6,15}$/.test(digits) ? digits : '';
}

mockHandler('gateway.resolve', (args) => {
    const address = String(args.address ?? '').trim();
    const no = (kind: string, error: string, label = '') => ({ kind, jid: '', gateway: '', label, ok: false, error });
    // search.tcl's words: "<as typed> by telephone", "<digits> on Telegram",
    // the bare JID itself; unknown text is not-an-address.
    const number = e164(address);
    if (number) return { kind: 'sip', jid: `${number}@${SIP}`, gateway: SIP, label: `${address} by telephone`, ok: true, error: '' };
    const bare = address.toLowerCase().replace(/[/?].*$/, '');
    if (!/^[^@\s]+@[^@\s]+$/.test(bare)) return no('unknown', 'not-an-address');
    const user = bare.slice(0, bare.indexOf('@'));
    const domain = bare.slice(bare.indexOf('@') + 1);
    if (domain === TELEGRAM) return { kind: 'telegram', jid: bare, gateway: TELEGRAM, label: `${user} on Telegram`, ok: true, error: '' };
    if (domain === SIP) return { kind: 'sip', jid: bare, gateway: SIP, label: `${user} by telephone`, ok: true, error: '' };
    return { kind: 'xmpp', jid: bare, gateway: '', label: bare, ok: true, error: '' };
});

/** Public Telegram usernames the gateway can look up (amtd's `resolve`), and the address each gets here. */
const TELEGRAM_PEOPLE = [
    { username: 'alice_example', name: 'Alice Example', jid: `100200300@${TELEGRAM}` },
    { username: 'bob_builds', name: 'Bob', jid: `100200301@${TELEGRAM}` },
];

// -- jabber:iq:gateway: what each gateway asks for, and the address it answers --

mockHandler('gateway.prompt', (args) => {
    const jid = String(args.jid ?? '').toLowerCase();
    if (jid === TELEGRAM) return { desc: 'Telegram users: type a @username or a phone number in international format.', prompt: '@username or phone' };
    if (jid === SIP) return { desc: 'The number to call, with the country code.', prompt: 'Phone number' };
    throw new Error('The gateway does not translate addresses');
});

mockHandler('gateway.translate', (args, ctx) => {
    const jid = String(args.jid ?? '').toLowerCase();
    const address = String(args.address ?? '').trim();
    if (jid === TELEGRAM) {
        const tg = tgState(ctx);
        if (!tg.linked) throw new Error('Not registered.');
        if (tg.locked) throw new Error('Locked: unlock with your passphrase first.');
        // A phone number in international format: its digits at the gateway.
        const digits = address.replace(/[\s().-]/g, '');
        if (/^\+?\d{6,15}$/.test(digits)) return `${digits.replace(/^\+/, '')}@${TELEGRAM}`;
        const want = address.replace(/^@/, '').toLowerCase();
        const p = TELEGRAM_PEOPLE.find((x) => x.username.toLowerCase() === want);
        if (p) return p.jid;
        // Any other @username: its name at the gateway, as tackygram answers one it has not met.
        if (/^@?[a-z][a-z0-9_]{2,31}$/.test(want)) return `${want}@${TELEGRAM}`;
        throw new Error(`No Telegram user ${address} (item-not-found)`);
    }
    if (jid === SIP) {
        const number = e164(address);
        if (!number) throw new Error('Not a phone number (bad-request)');
        return `${number}@${SIP}`;
    }
    throw new Error('The gateway does not translate addresses');
});

// -- the directory -------------------------------------------------------------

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
        instructions: 'Search by name, phone number or personal code. Only people who chose to be listed are found.',
        fields: [
            { var: 'FORM_TYPE', type: 'hidden', label: 'FORM_TYPE', required: false, value: ['jabber:iq:search'] },
            { var: 'name', type: 'text-single', label: 'Name', required: false, value: [] },
            { var: 'phone', type: 'text-single', label: 'Phone number', required: false, value: [] },
            { var: 'code', type: 'text-single', label: 'Personal code', required: false, value: [] },
        ],
    };
});

interface Listed {
    jid: string;
    name: string;
    phone: string;
    code: string;
}

/** Who chose to be listed: the people of the directory's contract (Estonian numbers and isikukood). */
const LISTED: Listed[] = [
    { jid: `toomas@${DOMAIN}`, name: 'Toomas Akkerman', phone: '+37251234567', code: '37605030299' },
    { jid: `riho@${DOMAIN}`, name: 'Riho Moisaar', phone: '+37255501234', code: '38207162722' },
    { jid: `kadri@${DOMAIN}`, name: 'Kadri Tamm', phone: '+37253337777', code: '48803050331' },
    { jid: `kalev@${DOMAIN}`, name: 'Kalev Mets', phone: '+37256660000', code: '37112244215' },
    { jid: `mirjam@${DOMAIN}`, name: 'Mirjam Kask', phone: '', code: '' },
];

/** The account's own listing, once published (`list`), else none. */
function ownListing(ctx: MockContext): Listed | null {
    return (ctx.state.get('listing') as Listed | undefined) ?? null;
}

/**
 * The directory's matching: a name by the start of its words (every word
 * typed starts one of the listed name's, a trailing * dropped), a phone
 * number by its digits, a code exactly.
 */
function matches(p: Listed, values: Record<string, string>): boolean {
    const name = String(values.name ?? '').replace(/\*$/, '').trim().toLowerCase();
    const phone = String(values.phone ?? '').replace(/[^\d+]/g, '');
    const code = String(values.code ?? '').trim();
    if (!name && !phone && !code) return false;
    if (name) {
        const words = p.name.toLowerCase().split(/\s+/);
        if (!name.split(/\s+/).every((w) => words.some((x) => x.startsWith(w)))) return false;
    }
    if (phone && (!p.phone || p.phone.replace(/^\+/, '') !== phone.replace(/^\+/, ''))) return false;
    if (code && p.code !== code) return false;
    return true;
}

mockHandler('search.submit', (args, ctx) => {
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
    const own = ownListing(ctx);
    const rows = [...LISTED, ...(own ? [own] : [])].filter((p) => matches(p, values));
    // The contract: items of jid and name, nothing else.
    return {
        reported: [
            ['jid', 'Jabber ID'],
            ['name', 'Name'],
        ],
        rows: rows.map((p) => ({ jid: p.jid, fields: { jid: p.jid, name: p.name } })),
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
    if (jid === DIRECTORY) {
        return [
            { node: 'list', name: 'List me in the directory', jid: DIRECTORY },
            { node: 'unlist', name: 'Take me out of the directory', jid: DIRECTORY },
        ];
    }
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
    if (jid === DIRECTORY) {
        // The directory's own listing commands (urn:tacky:directory:0): list asks
        // for name, phone and code, then publishes them; unlist takes them back at once.
        if (node === 'unlist') {
            ctx.state.delete('listing');
            return completed('info', 'You are no longer listed.');
        }
        if (node !== 'list') throw new Error('No such command (item-not-found)');
        if (action === 'complete' || action === 'execute') {
            const name = String(values.name ?? '').trim();
            if (!name) return completed('error', 'A name is needed to be listed.');
            const code = String(values.code ?? '').trim();
            if (code && !/^\d{11}$/.test(code)) return completed('error', 'A personal code has 11 digits.');
            ctx.state.set('listing', { jid: ctx.acc, name, phone: String(values.phone ?? '').trim(), code });
            return completed('info', 'You are listed.');
        }
        return stage({
            actions: ['complete'],
            default: 'complete',
            form: {
                type: 'form',
                title: 'List me in the directory',
                fields: [
                    { var: 'FORM_TYPE', type: 'hidden', value: ['urn:tacky:directory:0'] },
                    { var: 'name', type: 'text-single', label: 'Name', required: true, value: [] },
                    { var: 'phone', type: 'text-single', label: 'Phone number', required: false, value: [] },
                    { var: 'code', type: 'text-single', label: 'Personal code', required: false, value: [] },
                ],
            },
        });
    }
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
