import { BOT_COMMANDS, mockBot } from './content.js';
import type { JsonValue } from '../frames.js';
import { QrCode, Ecc } from '../../vendor/qrcodegen.js';
import { findMockHandler, mockHandler, mockStartup, mockWorld, type MockContext } from './handlers.js';
import { MOCK_OTHER_DOMAIN, MOCK_OTHER_SERVICE, mockRoomExists } from './rooms.js';

/*
 * The domain's services, as tacky's search.tcl discovers them (every
 * disco#info identity in `identities`, GATEWAYS-CONTRACT.md): the
 * another.im people directory at people.<domain> (jabber:iq:search with a
 * form of name, phone and code; the `list` and `unlist` commands that
 * publish and take back one's own listing), and two
 * gateways -- Telegram (tackygram: registration with it, XEP-0077
 * jabber:iq:register, its login stages -- method, QR code or phone, the code
 * -- as successive forms, the next carried in the refusal of the last; the
 * same stages as its `register` ad-hoc command, with `unregister` and
 * `status`; unavailable until linked) and SIP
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
const REGISTER = 'jabber:iq:register';

export interface MockService {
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
        features: ['jabber:iq:search', COMMANDS, 'https://ns.another.im/directory/0'],
        identities: [{ category: 'directory', type: 'user', name: `People on ${DOMAIN}` }],
    },
    {
        jid: TELEGRAM,
        name: 'Telegram',
        category: 'gateway',
        type: 'telegram',
        // Searchable: a public username answers with the person's address here.
        features: [COMMANDS, GATEWAY, REGISTER, 'jabber:iq:search', 'http://jabber.org/protocol/disco#info', 'http://jabber.org/protocol/disco#items', 'vcard-temp'],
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

/**
 * The Matrix gateway, mod_matrix_gw as the fork serves it: no
 * jabber:iq:gateway (the client translates Matrix ids itself), Matrix's
 * end-to-end encryption to the device. Listed only once the Matrix world is
 * added (mock/matrix.ts), so the fixture's services stay what the tests count.
 */
export const MATRIX_SERVICE: MockService = {
    jid: `matrix.${DOMAIN}`,
    name: 'Matrix',
    category: 'gateway',
    type: 'matrix',
    features: ['http://jabber.org/protocol/disco#info', 'https://ns.another.im/matrix-e2e/0', 'https://ns.another.im/matrix-e2e/0#calls'],
    identities: [{ category: 'gateway', type: 'matrix', name: '' }],
};

/** A service the domain lists from now on (before the telephone gateway, as the server orders them); the whole list back. */
export function addMockService(s: MockService): MockService[] {
    if (!SERVICES.some((x) => x.jid === s.jid)) {
        const sip = SERVICES.findIndex((x) => x.jid === SIP);
        SERVICES.splice(sip < 0 ? SERVICES.length : sip, 0, s);
    }
    return SERVICES;
}

mockHandler('search.services', () => SERVICES as unknown as JsonValue);

mockHandler('disco.info', (args, ctx) => {
    const jid = String(args.jid ?? '').toLowerCase();
    if (mockBot(ctx, jid)) return { identities: [{ category: 'client', type: 'bot', name: 'Tallinn Weather' }], features: [COMMANDS] };
    if (jid === DOMAIN) {
        return {
            identities: [{ category: 'server', type: 'im', name: 'ejabberd' }],
            features: [COMMANDS, 'jabber:iq:register', 'urn:xmpp:mam:2', 'vcard-temp'],
        };
    }
    // Another server (Join room's "Rooms on another server"): a plain server, its room service among its items.
    if (jid === MOCK_OTHER_DOMAIN) return { identities: [{ category: 'server', type: 'im', name: 'Prosody' }], features: ['http://jabber.org/protocol/disco#items'] };
    if (jid === MOCK_OTHER_SERVICE) {
        return { identities: [{ category: 'conference', type: 'text', name: 'Rooms' }], features: ['http://jabber.org/protocol/muc', 'http://jabber.org/protocol/disco#items'] };
    }
    // A room on the MUC service (the join sheet's hint asks, `probeRoom`).
    if ((jid.endsWith('@conference.another.im') || jid.endsWith(`@${MOCK_OTHER_SERVICE}`)) && mockRoomExists(ctx, jid)) {
        return {
            identities: [{ category: 'conference', type: 'text', name: jid.split('@')[0]! }],
            features: ['http://jabber.org/protocol/muc'],
        };
    }
    const s = SERVICES.find((x) => x.jid === jid);
    if (!s) throw new Error('item-not-found');
    return { identities: s.identities, features: s.features } as unknown as JsonValue;
});

// -- the Telegram gateway: linked, or a login under way, as tackygram has it --

interface TgState {
    linked: boolean;
    /** The login under way: idle, qr (a code to scan), code (one sent by Telegram). */
    step: 'idle' | 'qr' | 'code';
    /** How often the QR stage was asked again: the fake phone scans on the second. */
    qrRounds: number;
}

/** Whether the account is registered with the mock's Telegram gateway (libtacky gives a contact's web apps only behind one). */
export function telegramLinked(ctx: MockContext): boolean {
    return tgState(ctx).linked;
}

/** Link or unlink the mock's Telegram gateway quietly (a test's or the smoke's stage). */
export function setTelegramLinked(ctx: MockContext, on: boolean): void {
    tgState(ctx).linked = on;
}

function tgState(ctx: MockContext): TgState {
    let s = ctx.state.get('telegram') as TgState | undefined;
    if (!s) {
        s = { linked: true, step: 'idle', qrRounds: 0 };
        ctx.state.set('telegram', s);
    }
    return s;
}

mockHandler('presence.get', (args, ctx) => {
    const jid = String(args.jid ?? '').toLowerCase();
    if (jid === TELEGRAM) {
        // Unavailable until linked, as tackygram is; a plain presence once it is.
        return { show: tgState(ctx).linked ? '' : 'offline', status: '', priority: 0, idle_since: 0, client: {} };
    }
    if (jid === SIP) return { show: '', status: '', priority: 0, idle_since: 0, client: {} };
    return { show: 'offline', status: '', priority: 0, idle_since: 0, client: {} };
});

mockHandler('presence.resources', (args, ctx): JsonValue => {
    const jid = String(args.jid ?? '').toLowerCase();
    // Our own account: this tab (the resource `conn bound_jid` names, so My
    // profile marks it "this device") and a phone, as ejabberd's Bind 2
    // names one (<tag>.<tail>), away.
    if (jid === ctx.acc.toLowerCase()) {
        const own: Record<string, JsonValue> = {
            web: {
                show: '',
                status: '',
                priority: 0,
                idle_since: 0,
                client_form: 'web',
                client: { name: 'another.im (Js)', version: '0.7', features: [] },
            },
            'another.im.Rk2vX0aQ-p': {
                show: 'away',
                status: '',
                priority: 0,
                idle_since: 0,
                client_form: 'phone',
                client: { name: 'another.im', version: '0.7', features: ['urn:xmpp:jingle:1'] },
            },
        };
        return own;
    }
    // One of the mock's people offers commands from their client, and is
    // online on three devices, one of them away with a status line, idle
    // for twelve minutes.
    if (jid === `pavel@${DOMAIN}`) {
        return pavelDevices(ctx, {
            'another.im.xac1wFQW-x': {
                show: 'away',
                status: 'On the bus',
                priority: 0,
                // Last touched twelve minutes ago (XEP-0319): the popover's
                // "active 12 minutes ago".
                idle_since: (Date.now() - 12 * 60_000) * 1000,
                client_form: 'phone',
                client: { name: 'another.im', version: '0.6', features: ['urn:xmpp:jingle:1'] },
            },
            'another.im (Js).vIRzbUtBlU': {
                show: 'available',
                status: '',
                priority: 1,
                idle_since: 0,
                client_form: 'web',
                client: { name: 'another.im (Js)', version: '0.6', features: [] },
            },
            desk: {
                show: 'available',
                status: '',
                priority: 5,
                idle_since: 0,
                client_form: 'pc',
                client: { name: 'another.im', version: '0.6', features: [COMMANDS, 'urn:xmpp:jingle:1'] },
            },
        });
    }
    return {};
});

type DeviceOverride = { show?: string; status?: string };

function deviceOverrides(ctx: MockContext): Map<string, DeviceOverride> {
    let m = ctx.state.get('device-overrides') as Map<string, DeviceOverride> | undefined;
    if (!m) {
        m = new Map();
        ctx.state.set('device-overrides', m);
    }
    return m;
}

/** Pavel's devices with what `mock.devices` changed on them. */
function pavelDevices(ctx: MockContext, devices: Record<string, Record<string, JsonValue>>): JsonValue {
    const over = deviceOverrides(ctx);
    for (const [resource, d] of Object.entries(devices)) Object.assign(d, over.get('*') ?? {}, over.get(resource) ?? {});
    return devices;
}

/*
 * Not a tacky call: Pavel's devices changing their show or their own
 * <status/> (one device by `resource`, or every one with `*`), as their
 * presence would, said as tacky says it -- `presence <Changed>`, then
 * `status <Changed>` with his one status read again (mood.ts) -- for the
 * smoke's screens of the line under his name and the devices' rows.
 *
 *     anotherim.backend.notify('mock', 'devices', { resource: '*', show: 'dnd', status: '' })
 */
mockHandler('mock.devices', (args, ctx) => {
    const jid = `pavel@${DOMAIN}`;
    const resource = String(args.resource ?? '*');
    const change: DeviceOverride = {};
    if (args.show !== undefined) change.show = String(args.show);
    if (args.status !== undefined) change.status = String(args.status);
    const over = deviceOverrides(ctx);
    if (resource === '*') over.clear();
    over.set(resource, { ...over.get(resource), ...change });
    ctx.emit('presence', 'Changed', { acc: ctx.acc, jid, show: change.show ?? 'available', status: '' });
    const one = findMockHandler('status.get')?.({ acc: ctx.acc, jid }, ctx) as Record<string, JsonValue> | undefined;
    if (one) ctx.emit('status', 'Changed', { acc: ctx.acc, ...one });
    return null;
});

/**
 * What each service lists (disco#items): the server its services and its
 * own nodes, the Telegram gateway the user's chats as
 * `<id>@telegram.<domain>` with their names, once linked.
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
    if (jid === MOCK_OTHER_DOMAIN && !args.node) {
        return [
            { jid: `upload.${MOCK_OTHER_DOMAIN}`, name: 'Uploads', node: '' },
            { jid: MOCK_OTHER_SERVICE, name: 'Rooms', node: '' },
        ];
    }
    if (jid === TELEGRAM && args.node === 'contacts') {
        // The account's chats as tackygram lists them for the lazy roster
        // (node `contacts`, paged by RSM there; libtacky hands over the lot).
        if (!tgState(ctx).linked) throw new Error('item-not-found');
        return mockTelegramChats();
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

const FIRST = ['Mari', 'Tõnu', 'Kati', 'Jaan', 'Liis', 'Andres', 'Olga', 'Igor', 'Anna', 'Pavel', 'Elena', 'Mihkel', 'Sofia', 'Rasmus', 'Hanna', 'Oskar', 'Nadia', 'Timur', 'Laura', 'Kristjan', 'Maria', 'Dmitri', 'Eva', 'Marten', 'Iris'];
const LAST = ['Kask', 'Sepp', 'Tamm', 'Mägi', 'Saar', 'Ilves', 'Lepp', 'Kuusk', 'Rebane', 'Pärn', 'Koppel', 'Luik', 'Vaher', 'Kivi', 'Oja', 'Põder', 'Raud', 'Org', 'Lill', 'Jõgi', 'Kallas', 'Teder', 'Aav', 'Kangur', 'Hunt', 'Tali', 'Ots', 'Rand', 'Kukk', 'Valk', 'Paju', 'Sild', 'Nurm', 'Laan', 'Kurg', 'Vares', 'Tuisk', 'Allik', 'Mets', 'Kärner', 'Uibo', 'Kirs', 'Lind', 'Roos', 'Sarv', 'Toom', 'Vill', 'Ernits', 'Haug', 'Jürgens', 'Laur', 'Mark', 'Nõmm', 'Pukk', 'Sander', 'Unt', 'Viik', 'Arro', 'Hein', 'Kruus'];

/** How many chats the mock Telegram account lists: over a thousand. */
export const MOCK_TELEGRAM_CHATS = 1500;

/**
 * The mock account's Telegram chats, most recent first: Mari Kask (the
 * roster's) and Tõnu Sepp at the head, then 1,498 invented people (no two
 * alike, none another Mari Kask), every seventh with a public @username in the name as tackygram gives it
 * ("Name (@username)"), every 97th with the "@username" alone.
 */
export function mockTelegramChats(): Array<{ jid: string; name: string; node: string }> {
    const out = [
        { jid: `100200300@${TELEGRAM}`, name: 'Mari Kask', node: '' },
        { jid: `100200301@${TELEGRAM}`, name: 'Tõnu Sepp (@tonu_sepp)', node: '' },
    ];
    // From 1: the first combination is the head's Mari Kask (and Tõnu Sepp is skipped).
    for (let i = 1; out.length < MOCK_TELEGRAM_CHATS; i++) {
        const first = FIRST[i % FIRST.length]!;
        const last = LAST[Math.floor(i / FIRST.length) % LAST.length]!;
        const id = 300000000 + i * 7919;
        const name = `${first} ${last}`;
        if (name === 'Tõnu Sepp') continue;
        const handle = `${first.toLowerCase().normalize('NFD').replace(/[^a-z]/g, '')}_${last.toLowerCase().normalize('NFD').replace(/[^a-z]/g, '')}`;
        // tackygram's two forms: "Name (@username)", and "@username" alone for one with no name.
        const shown = i % 97 === 0 ? `@${handle}` : i % 7 === 0 ? `${name} (@${handle})` : name;
        out.push({ jid: `${id}@${TELEGRAM}`, name: shown, node: '' });
    }
    return out;
}

/** The gateway subscribes back once linked: the knock the requests card tells apart. */
mockStartup((ctx) => {
    if (mockWorld.showcase) return;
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

/*
 * `roster identify` (libtacky identify.tcl), as this world answers it: an
 * address with a space or empty parts is invalid, one at a `.invalid`
 * domain unreachable (remote-server-not-found), a name at a room service a
 * room (`exists` when the world has it; mux at mux.another.im), a name at a
 * gateway its user, a domain alone a service, anyone else a user.
 */
mockHandler('roster.identify', (args, ctx) => {
    const blank = { kind: 'user', jid: '', protocol: '', category: '', type: '', name: '', gateway: '', exists: false, mux_room: '', reason: '', text: '' };
    let text = String(args.address ?? '').trim();
    if (/^xmpp:/i.test(text)) text = decodeURIComponent(text.slice(5).replace(/^\/\/[^/]*\//, ''));
    const bare = text.replace(/[/?#].*$/, '').toLowerCase();
    const at = bare.indexOf('@');
    const local = at < 0 ? '' : bare.slice(0, at);
    const domain = bare.slice(at + 1);
    if (!bare || /\s/.test(bare) || (at >= 0 && !local) || !domain || bare.indexOf('@', at + 1) >= 0 || domain.split('.').some((l) => !l)) {
        return { ...blank, kind: 'invalid', reason: 'syntax', text: 'not an address' };
    }
    if (domain.endsWith('.invalid')) return { ...blank, kind: 'unreachable', jid: bare, reason: 'remote-server-not-found' };
    const service = SERVICES.find((x) => x.jid === domain);
    const muc = domain === MOCK_OTHER_SERVICE || service?.category === 'conference';
    const mux = domain === 'mux.another.im';
    if (!local) {
        if (domain === DOMAIN || domain === MOCK_OTHER_DOMAIN) return { ...blank, kind: 'service', jid: bare, category: 'server', type: 'im' };
        return { ...blank, kind: 'service', jid: bare, protocol: mux ? 'mux' : muc ? 'muc' : '', category: service?.category ?? (mux || muc ? 'conference' : ''), type: service?.type ?? '' };
    }
    if (muc || mux) {
        const exists = mux || mockRoomExists(ctx, bare);
        return { ...blank, kind: 'room', jid: bare, protocol: mux ? 'mux' : 'muc', category: 'conference', type: 'text', exists, reason: exists ? '' : 'item-not-found' };
    }
    if (service?.category === 'gateway') return { ...blank, kind: 'gateway', jid: bare, category: 'gateway', type: service.type, gateway: domain };
    return { ...blank, jid: bare };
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

/** tackygram's commands (component/main.tcl), with the item's own JID as adhoc.tcl lists it. */
const TELEGRAM_COMMANDS = [
    { node: 'register', name: 'Link Telegram account', jid: TELEGRAM },
    { node: 'unregister', name: 'Unlink Telegram account', jid: TELEGRAM },
    { node: 'status', name: 'Telegram status', jid: TELEGRAM },
];

/** The server's own commands (ejabberd's mod_configure), a result form among them. */
const SERVER_COMMANDS = [
    { node: 'http://jabber.org/protocol/admin#get-online-users-list', name: 'Get list of online users', jid: DOMAIN },
    { node: 'ping', name: 'Ping', jid: DOMAIN },
    { node: 'http://jabber.org/protocol/admin#announce', name: 'Send announcement to all users', jid: DOMAIN },
];

mockHandler('adhoc.list', (args, ctx) => {
    const jid = String(args.jid ?? '').toLowerCase();
    if (mockBot(ctx, jid)) return BOT_COMMANDS;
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
    // The bot's page commands and its /commands, done at once (mock/content.ts).
    if (mockBot(ctx, jid)) return completed('info', node.startsWith('bot:') ? `Sent /${node.slice(4)}` : 'Done.');
    if (jid === DIRECTORY) {
        // The directory's own listing commands (https://ns.another.im/directory/0): list asks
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
                    { var: 'FORM_TYPE', type: 'hidden', value: ['https://ns.another.im/directory/0'] },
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
            // tackygram's stages (docs/linking.md) under its own FORM_TYPE.
            if (tg.linked) return completed('info', 'Linked to Telegram as Ann Tamm.');
            const sent = (args.form ?? {}) as { fields?: Array<{ var?: string; value?: string[] }> };
            const shown = args.sessionid ? String(sent.fields?.find((f) => f.var === 'step')?.value?.[0] ?? '') : '';
            const r = tgRound(ctx, shown, values);
            if (r.linked) return completed('info', 'Telegram is linked. Linked to Telegram as Ann Tamm.');
            const form = { ...r.form, fields: r.form.fields.map((f) => (f.var === 'FORM_TYPE' ? { ...f, value: [TG_LOGIN_FORM] } : f)) };
            return stage({ actions: ['next'], default: 'next', notes: r.error ? [{ type: 'error', body: r.error }] : [], form, media: r.media });
        }
        case 'unregister':
            if (!tg.linked) return completed('info', 'No Telegram account is linked.');
            tgUnlink(ctx);
            return completed('info', 'Unlinking… the result follows as a chat message.');
        case 'status':
            return completed('info', tg.linked ? 'Linked to Telegram as Ann Tamm.' : 'No Telegram account is linked.');
        default:
            throw new Error('No such command (item-not-found)');
    }
});

// -- XEP-0077 registration with the Telegram gateway (tackygram's register.tcl) --

const TG_LOGIN_FORM = 'https://ns.another.im/gateway-login/1';

interface TgForm {
    type: string;
    instructions: string;
    fields: Array<Record<string, JsonValue>>;
}

function tgForm(step: string, instructions: string, fields: Array<Record<string, JsonValue>>): TgForm {
    return {
        type: 'form',
        instructions,
        fields: [
            { var: 'FORM_TYPE', type: 'hidden', value: [REGISTER] },
            { var: 'step', type: 'hidden', value: [step] },
            ...fields,
        ],
    };
}

const TG_METHOD = () =>
    tgForm('method', 'Link your Telegram account: scan a QR code with Telegram on your phone, or log in with your phone number.', [
        {
            var: 'method',
            type: 'list-single',
            label: 'Log in with',
            required: false,
            value: ['qr'],
            options: [
                { label: 'QR code', value: 'qr' },
                { label: 'Phone number', value: 'phone' },
            ],
        },
        { var: 'phone', type: 'text-single', label: 'Phone number, e.g. +12345678900', required: false, value: [] },
    ]);

const TG_CODE = () =>
    tgForm('code', 'Telegram sent you a login code (in the Telegram app).', [
        { var: 'code', type: 'text-single', label: 'Code', required: true, value: [] },
    ]);

function tgQr(): { form: TgForm; media: Record<string, JsonValue> } {
    const url = `tg://login?token=mock${Date.now() % 100000}`;
    const cid = `sha1+${(Date.now() % 1e9).toString(16)}@bob.xmpp.org`;
    return {
        form: tgForm('qr', 'Open Telegram on your phone, go to Settings → Devices → Link Desktop Device, and scan this code. It changes every 30 seconds.', [
            { var: 'qr', type: 'fixed', label: 'QR code', required: false, value: [], media: { cid, type: 'image/svg+xml' } },
            { var: 'url', type: 'text-single', label: 'Or open this link on a device logged in to Telegram', required: false, value: [url] },
        ]),
        media: { qr: { type: 'image/svg+xml', data: qrImage(url) } },
    };
}

/**
 * One round of the login, after the form of step SHOWN came back with
 * VALUES: linked, or the next stage's form with the refusal's words. The
 * fake phone scans the QR code on its second round; the code is 12345.
 */
function tgRound(
    ctx: MockContext,
    shown: string,
    values: Record<string, string>,
): { linked: boolean; form: TgForm; media: Record<string, JsonValue>; error: string } {
    const tg = tgState(ctx);
    const out = (form: TgForm, error = '', media: Record<string, JsonValue> = {}) => ({ linked: false, form, media, error });
    const link = () => {
        tg.linked = true;
        tg.step = 'idle';
        tgLinked(ctx);
        return { linked: true, form: TG_METHOD(), media: {}, error: '' };
    };
    switch (shown) {
        case 'method': {
            const phone = String(values.phone ?? '').trim();
            if (phone) {
                tg.step = 'code';
                return out(TG_CODE(), 'Telegram sent you a login code (in the Telegram app).');
            }
            if (values.method === 'phone') return out(TG_METHOD(), 'Enter your phone number.');
            tg.step = 'qr';
            tg.qrRounds = 0;
            const q = tgQr();
            return out(q.form, 'Open Telegram on your phone and scan the code.', q.media);
        }
        case 'qr': {
            if (tg.step !== 'qr') return out(TG_METHOD());
            if (++tg.qrRounds >= 2) return link();
            const q = tgQr();
            return out(q.form, 'Open Telegram on your phone and scan the code.', q.media);
        }
        case 'code': {
            if (tg.step !== 'code') return out(TG_METHOD());
            const code = String(values.code ?? '').replace(/[\s-]/g, '');
            if (code !== '12345') return out(TG_CODE(), 'wrong code');
            return link();
        }
        default:
            tg.step = 'idle';
            return out(TG_METHOD());
    }
}

/** Linked: the gateway available, and it asks for the user's presence (XEP-0100 4.1 step 9). */
function tgLinked(ctx: MockContext): void {
    ctx.emit('presence', 'Changed', { acc: ctx.acc, jid: TELEGRAM });
}

/** Unlinked (XEP-0100 4.3): unavailable, the subscriptions cancelled. */
function tgUnlink(ctx: MockContext): void {
    const tg = tgState(ctx);
    tg.linked = false;
    tg.step = 'idle';
    ctx.emit('presence', 'Changed', { acc: ctx.acc, jid: TELEGRAM });
}

mockHandler('gateway.registration', (args, ctx): JsonValue => {
    const jid = String(args.jid ?? '').toLowerCase();
    if (jid !== TELEGRAM) throw new Error('The service does not register accounts (service-unavailable)');
    const tg = tgState(ctx);
    if (tg.linked) return { registered: true, instructions: 'Linked to Telegram as Ann Tamm.' };
    // A get starts over: tackygram cancels the login under way, QR
    // or phone, and answers the choice of method.
    tg.step = 'idle';
    const form = TG_METHOD();
    return { registered: false, instructions: form.instructions, form: form as unknown as JsonValue, media: {} };
});

mockHandler('gateway.register', (args, ctx): JsonValue => {
    const jid = String(args.jid ?? '').toLowerCase();
    if (jid !== TELEGRAM) throw new Error('The service refused the registration (service-unavailable)');
    const tg = tgState(ctx);
    if (tg.linked) return { registered: true };
    const form = (args.form ?? {}) as { fields?: Array<{ var?: string; value?: string[] }> };
    const hidden = (v: string) => String(form.fields?.find((f) => f.var === v)?.value?.[0] ?? '');
    const values = Object.fromEntries(Object.entries((args.values ?? {}) as Record<string, JsonValue>).map(([k, v]) => [k, String(v ?? '')]));
    const r = tgRound(ctx, hidden('step'), values);
    if (r.linked) return { registered: true };
    return { registered: false, form: r.form as unknown as JsonValue, media: r.media, instructions: r.form.instructions, error: r.error };
});

mockHandler('gateway.unregister', (args, ctx): JsonValue => {
    const jid = String(args.jid ?? '').toLowerCase();
    if (jid !== TELEGRAM) throw new Error('The service did not remove the registration (service-unavailable)');
    tgUnlink(ctx);
    return '';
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
