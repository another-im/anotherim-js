import type { JsonValue } from '../frames.js';
import type { AccountXmlConsoleEvent, ServerInfo, XepSupport, XmlConsoleState } from '../generated/api.js';
import { mockHandler, type MockContext } from './handlers.js';

/*
 * `account server_info` and `account xml_console`: a plausible Prosody for
 * the connection info page, and a console that, while on, plays a loop of
 * real-looking stanzas both ways so `make dev` shows the page moving.
 */

function domainOf(acc: string): string {
    const at = acc.indexOf('@');
    return at < 0 ? acc : acc.slice(at + 1);
}

/**
 * libtacky's checklist, line for line and in its order (serverinfo.tcl), as
 * a Prosody with no SASL2 answers it: [xep, name, supported, detail].
 */
function xeps(domain: string): XepSupport[] {
    const lines: Array<[string, string, boolean, string]> = [
        ['RFC 6121', 'Roster Versioning', true, ''],
        ['0198', 'Stream Management', true, 'enabled'],
        ['0352', 'Client State Indication', true, ''],
        ['0388', 'Extensible SASL Profile (SASL2)', false, ''],
        ['0386', 'Bind 2', false, ''],
        ['0484', 'Fast Authentication Streamlining Tokens', false, ''],
        ['0440', 'SASL Channel-Binding Type Capability', true, 'tls-exporter'],
        ['0368', 'Direct TLS (this connection)', true, ''],
        ['0156', 'Connection endpoint from host-meta (this connection)', false, ''],
        ['0280', 'Message Carbons', true, ''],
        ['0313', 'Message Archive Management', true, ''],
        ['0357', 'Push Notifications', true, ''],
        ['0191', 'Blocking Command', true, ''],
        ['0363', 'HTTP File Upload', true, `upload.${domain}, max 104857600 bytes`],
        ['0163', 'Personal Eventing Protocol', true, ''],
        ['0223', 'Persistent Storage of Private Data via PubSub (publish-options)', true, ''],
        ['0384', 'OMEMO: PEP with publish-options', true, ''],
        ['0402', 'PEP Native Bookmarks', true, ''],
        ['0402', 'PEP Native Bookmarks compatibility (XEP-0048 kept in step)', false, ''],
        ['0215', 'External Service Discovery', true, ''],
        ['0077', 'In-Band Registration', false, ''],
        ['0045', 'Multi-User Chat', true, `conference.${domain}`],
        ['0410', 'MUC Self-Ping Optimisation', true, ''],
        ['0065', 'SOCKS5 Bytestreams proxy', true, `proxy.${domain}`],
        ['0157', 'Contact Addresses', true, ''],
        ['0199', 'XMPP Ping', true, ''],
    ];
    return lines.map(([xep, name, supported, detail]) => ({ xep, name, supported, detail }));
}

export function mockServerInfo(acc: string): ServerInfo {
    const domain = domainOf(acc);
    return {
        domain,
        connection: {
            transport: 'tcp',
            host: `xmpp.${domain}`,
            port: 5223,
            direct_tls: true,
            endpoint_source: 'srv',
            tls_version: 'TLSv1.3',
            cipher: 'TLS13_AES_256_GCM_SHA384',
            channel_binding: 'tls-exporter',
            sasl_mechanism: 'SCRAM-SHA-256-PLUS',
            sasl2: false,
            fast: false,
            bind2: false,
            sm: 'enabled',
            csi: true,
            connected_since: Date.now() - 42 * 60_000,
        },
        server_software: { name: 'Prosody', version: '13.0.2', os: 'Linux' },
        identities: [
            { category: 'server', type: 'im', name: 'Prosody' },
            { category: 'pubsub', type: 'pep', name: 'Prosody' },
        ],
        features: [
            'http://jabber.org/protocol/disco#info',
            'http://jabber.org/protocol/disco#items',
            'urn:xmpp:ping',
            'urn:xmpp:blocking',
            'urn:xmpp:carbons:2',
            'urn:xmpp:mam:2',
            'urn:xmpp:push:0',
            'urn:xmpp:extdisco:2',
            'vcard-temp',
            'jabber:iq:version',
            'jabber:iq:last',
            'msgoffline',
        ],
        forms: [
            {
                form_type: 'http://jabber.org/network/serverinfo',
                fields: {
                    'abuse-addresses': [`mailto:abuse@${domain}`],
                    'admin-addresses': [`xmpp:admin@${domain}`, `mailto:admin@${domain}`],
                    'support-addresses': [`xmpp:support@conference.${domain}?join`],
                },
            },
        ],
        xeps: xeps(domain),
        http_upload: { service: `upload.${domain}`, max_file_size: 104857600 },
        push: { supported: true, targets: 1 },
        our_caps: {
            node: 'https://another.im',
            ver: 'Bq6Gm2iRzmXn1lN7rOkf8ZtN3hQ=',
            hash: 'sha-1',
            identities: [{ category: 'client', type: 'pc', name: 'Another IM' }],
            features: [
                'eu.siacs.conversations.axolotl.devicelist+notify',
                'http://jabber.org/protocol/caps',
                'http://jabber.org/protocol/chatstates',
                'http://jabber.org/protocol/disco#info',
                'urn:xmpp:avatar:metadata+notify',
                'urn:xmpp:chat-markers:0',
                'urn:xmpp:jingle:1',
                'urn:xmpp:jingle:apps:rtp:1',
                'urn:xmpp:message-correct:0',
                'urn:xmpp:receipts',
                'urn:xmpp:reactions:0',
            ],
        },
    };
}

/** The loop the console plays: [direction, element]. */
function sample(acc: string): Array<['in' | 'out', string]> {
    const domain = domainOf(acc);
    return [
        ['out', `<r xmlns='urn:xmpp:sm:3'/>`],
        ['in', `<a xmlns='urn:xmpp:sm:3' h='184'/>`],
        ['out', `<iq type='get' id='ping-7' to='${domain}'><ping xmlns='urn:xmpp:ping'/></iq>`],
        ['in', `<iq type='result' id='ping-7' from='${domain}' to='${acc}/another-im'/>`],
        [
            'in',
            `<presence from='pavel@${domain}/phone' to='${acc}'><show>away</show><status>On the train</status><c xmlns='http://jabber.org/protocol/caps' hash='sha-1' node='https://conversations.im' ver='q07IKJEyjvHSyhy//CH0CxmKi8w='/></presence>`,
        ],
        [
            'in',
            `<message type='chat' from='mira@${domain}/laptop' to='${acc}' id='m-${Math.random().toString(36).slice(2, 8)}'><body>Are we still on for Friday?</body><active xmlns='http://jabber.org/protocol/chatstates'/><request xmlns='urn:xmpp:receipts'/><stanza-id xmlns='urn:xmpp:sid:0' by='${acc}' id='5f3a-91c2'/></message>`,
        ],
        ['out', `<message type='chat' to='mira@${domain}/laptop' id='r-1'><received xmlns='urn:xmpp:receipts' id='m-1'/></message>`],
    ];
}

function utf8Length(s: string): number {
    return new TextEncoder().encode(s).length;
}

function stopConsole(ctx: MockContext, acc: string): void {
    const key = `xml-console:${acc}`;
    const timer = ctx.state.get(key) as ReturnType<typeof setInterval> | undefined;
    if (timer !== undefined) clearInterval(timer);
    ctx.state.delete(key);
}

mockHandler('account.server_info', (_args, ctx) => mockServerInfo(ctx.acc) as unknown as JsonValue);

mockHandler('account.xml_console', (args, ctx) => {
    const acc = ctx.acc;
    const on = Number(args.enabled) === 1 || args.enabled === true;
    stopConsole(ctx, acc);
    if (on) {
        let i = 0;
        const loop = sample(acc);
        const tick = () => {
            const [dir, xml] = loop[i++ % loop.length]!;
            const event: AccountXmlConsoleEvent = { acc, dir, xml, bytes: utf8Length(xml), ts: Date.now() };
            ctx.emit('account', 'XmlConsole', event);
        };
        ctx.state.set(`xml-console:${acc}`, setInterval(tick, 1200));
    }
    const state: XmlConsoleState = { enabled: on, backlog: [] };
    return state;
});
