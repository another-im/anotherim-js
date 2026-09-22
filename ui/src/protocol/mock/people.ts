import type { JsonValue } from '../frames.js';
import { QrCode, Ecc } from '../../vendor/qrcodegen.js';
import { mockHandler } from './handlers.js';

/*
 * The domain's services, as tacky's search.tcl discovers them: a vjud-style
 * directory answering jabber:iq:search with a real data form, and a Telegram
 * gateway (XEP-0100) whose "Link a Telegram account" command runs in two
 * stages -- a phone number, then a QR code to scan with a two-factor
 * password -- the way the real one does (docs/discovery.md, 7).
 */

const DIRECTORY = 'vjud.another.im';
const GATEWAY = 'telegram.another.im';

const SERVICES = [
    {
        jid: 'conference.another.im',
        name: 'Chatrooms',
        category: 'conference',
        type: 'text',
        features: ['http://jabber.org/protocol/muc', 'http://jabber.org/protocol/disco#items'],
    },
    {
        jid: DIRECTORY,
        name: 'People on another.im',
        category: 'directory',
        type: 'user',
        features: ['jabber:iq:search', 'vcard-temp'],
    },
    {
        jid: GATEWAY,
        name: 'Telegram',
        category: 'gateway',
        type: 'telegram',
        features: ['http://jabber.org/protocol/commands', 'jabber:iq:gateway'],
    },
];

mockHandler('search.services', () => SERVICES as unknown as JsonValue);

/** The form as forms::parse sends it: `var` keys, `value` lists, FORM_TYPE hidden. */
mockHandler('search.form', (args) => {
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
    { jid: 'kadri@another.im', fn: 'Kadri Tamm', given: 'Kadri', family: 'Tamm', user: 'kadri' },
    { jid: 'kalev@another.im', fn: 'Kalev Mets', given: 'Kalev', family: 'Mets', user: 'kalev' },
    { jid: 'mirjam@another.im', fn: '', given: 'Mirjam', family: 'Kask', user: 'mirjam' },
];

mockHandler('search.submit', (args) => {
    const values = (args.values ?? {}) as Record<string, string>;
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

mockHandler('adhoc.list', (args) => {
    if (args.jid !== GATEWAY) return [];
    return [
        { node: 'link', name: 'Link a Telegram account' },
        { node: 'unlink', name: 'Unlink the Telegram account' },
    ];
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

mockHandler('adhoc.execute', (args) => {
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
    if (action === 'cancel') return stage({ status: 'canceled', notes: [{ type: 'info', body: 'Cancelled.' }] });
    if (node === 'unlink') {
        return stage({ status: 'completed', notes: [{ type: 'warn', body: 'No Telegram account is linked.' }] });
    }
    const phoneStage = () =>
        stage({
            actions: ['next'],
            default: 'next',
            form: {
                type: 'form',
                title: 'Link a Telegram account',
                instructions: 'The phone number your Telegram account is registered with.',
                fields: [
                    { var: 'FORM_TYPE', type: 'hidden', label: 'FORM_TYPE', required: false, value: ['urn:another:tg:link'] },
                    { var: 'phone', type: 'text-single', label: 'Phone number', required: true, value: ['+372'] },
                ],
            },
        });
    // First call, or Back from the second stage.
    if (!action || action === 'execute' || action === 'prev') return phoneStage();
    if (action === 'next') {
        if (!/^\+\d{6,}$/.test(String(values.phone ?? '').replace(/\s/g, ''))) {
            return {
                ...phoneStage(),
                notes: [{ type: 'error', body: 'That does not look like a phone number.' }],
            };
        }
        return stage({
            actions: ['prev', 'complete'],
            default: 'complete',
            form: {
                type: 'form',
                title: 'Scan with Telegram',
                instructions: 'On your phone: Settings, Devices, Link Desktop Device.',
                fields: [
                    {
                        var: 'qr',
                        type: 'fixed',
                        label: '',
                        required: false,
                        value: ['Or open the link on the phone itself.'],
                        media: { cid: 'sha1+qr@bob.xmpp.org', type: 'image/svg+xml' },
                    },
                    { var: 'password', type: 'text-private', label: 'Two-step password (if you set one)', required: false, value: [] },
                ],
            },
            media: { qr: { type: 'image/svg+xml', data: qrImage(`tg://login?token=${sessionid}`) } },
            notes: [{ type: 'info', body: `A code was sent to ${values.phone}.` }],
        });
    }
    if (action === 'complete') {
        return stage({
            status: 'completed',
            notes: [{ type: 'info', body: 'Linked. Your Telegram chats will appear as they arrive.' }],
        });
    }
    throw new Error(`bad-request: unknown action ${action}`);
});
