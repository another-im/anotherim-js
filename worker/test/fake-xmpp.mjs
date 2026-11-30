/*
 * An XMPP server over a WebSocket (RFC 7395) with a Matrix gateway behind
 * it, for test/host.mjs: just enough of each that a real client signs in
 * and the matrix module makes its Megolm device (megolm/0, libtacky's
 * docs/protocol/megolm-0.md).
 *
 * The server: SCRAM-SHA-256 (the client sends no PLAIN over wss://), bind,
 * disco#info and disco#items naming the gateway, the account's own PEP
 * node https://ns.another.im/megolm/0 (§2: a publish is kept, its items
 * answered, item-not-found while empty), anything else answered
 * service-unavailable. The gateway (§10): disco#info with gateway/matrix
 * and the feature https://ns.another.im/megolm/0; it holds no device, so
 * a matrix-e2e/0 <device/> or <keys-upload/> sent to it is only counted
 * (`gateway.devices`, `gateway.uploads`), for the test to see none come;
 * anything else feature-not-implemented.
 *
 * Over wss:// with a certificate made for the run (openssl), since the
 * backend dials no ws:// at all (TLS is required); the caller lets node's
 * WebSocket take it (NODE_TLS_REJECT_UNAUTHORIZED=0, set here while the
 * server runs).
 *
 * XML is matched with patterns, not parsed: the client writes one stanza
 * per frame (RFC 7395), and this only has to read its own test's stanzas.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, createHmac, createPublicKey, pbkdf2Sync, randomBytes, timingSafeEqual, verify } from 'node:crypto';

export const NS_MATRIX = 'https://ns.another.im/megolm/0';
const NS_PUBSUB = 'http://jabber.org/protocol/pubsub';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const unesc = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');
const attrs = (tag) => {
    const out = {};
    for (const m of tag.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out[m[1]] = unesc(m[2] ?? m[3]);
    return out;
};
// The text of the first <name ...>text</name> in xml, unescaped.
const textOf = (xml, name) => {
    const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`));
    return m ? unesc(m[1]) : null;
};

// Matrix's canonical JSON: keys sorted, no whitespace.
const canonical = (v) => {
    if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
    if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
    return JSON.stringify(v);
};
const unb64 = (t) => Buffer.from(t.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
/** Whether a Matrix device-keys object is signed by its own Ed25519 key. */
export function selfSigned(keys) {
    const { user_id: user, device_id: dev } = keys;
    const pub = keys.keys?.[`ed25519:${dev}`];
    const sig = keys.signatures?.[user]?.[`ed25519:${dev}`];
    if (!pub || !sig) return false;
    const { signatures: _s, unsigned: _u, ...signed } = keys;
    const key = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), unb64(pub)]), format: 'der', type: 'spki' });
    return verify(null, Buffer.from(canonical(signed)), key, unb64(sig));
}

/** Whether a signed Matrix object (a fallback key) carries USER's signature by KEYID that verifies under PUB. */
export function signedBy(obj, user, keyId, pub) {
    const sig = obj?.signatures?.[user]?.[keyId];
    if (!pub || !sig) return false;
    const { signatures: _s, unsigned: _u, ...signed } = obj;
    const key = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), unb64(pub)]), format: 'der', type: 'spki' });
    return verify(null, Buffer.from(canonical(signed)), key, unb64(sig));
}

/** One WebSocket frame, server to client (unmasked). */
function frame(text, opcode = 1) {
    const body = Buffer.from(text);
    const n = body.length;
    const head = n < 126 ? Buffer.from([0x80 | opcode, n])
        : n < 65536 ? Buffer.from([0x80 | opcode, 126, n >> 8, n & 255])
            : Buffer.concat([Buffer.from([0x80 | opcode, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; })()]);
    return Buffer.concat([head, body]);
}

/**
 * Start the server on 127.0.0.1 and a free port. Resolves to
 * { url, port, seen, gateway, pep, close }: `seen` every stanza the client wrote,
 * `gateway` what the gateway heard ({ devices: [id...], uploads: [{device_keys, otks, fallback}] }:
 * under megolm/0 both stay empty), `pep` the account's megolm/0 node ({ items: Map(id -> item XML),
 * publishes: count }).
 */
export async function startFakeXmpp({ domain = 'example.test', user = 'juliet', password = 'secret', gw = `mx.${domain}`, mxid = `@${user}:${domain}` } = {}) {
    const seen = [];
    const gateway = { devices: [], uploads: [], bad: [] };
    const pep = { items: new Map(), publishes: 0 };
    const dir = mkdtempSync(join(tmpdir(), 'fake-xmpp-'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes',
        '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem'), '-days', '2', '-subj', '/CN=127.0.0.1',
        '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
    const server = createServer({ key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')) },
        (_, res) => { res.writeHead(404); res.end(); });
    rmSync(dir, { recursive: true, force: true });
    const before = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
    const sockets = new Set();

    server.on('upgrade', (req, sock) => {
        sockets.add(sock);
        sock.on('close', () => sockets.delete(sock));
        const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
        sock.write(['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade',
            `Sec-WebSocket-Accept: ${accept}`, 'Sec-WebSocket-Protocol: xmpp', '', ''].join('\r\n'));
        const send = (xml) => { if (!sock.destroyed) sock.write(frame(xml)); };
        const st = { authed: false, scram: null, jid: '' };
        let buf = Buffer.alloc(0);
        sock.on('data', (chunk) => {
            buf = Buffer.concat([buf, chunk]);
            for (;;) {
                if (buf.length < 2) return;
                const op = buf[0] & 15;
                let n = buf[1] & 127;
                let off = 2;
                if (n === 126) { if (buf.length < 4) return; n = buf.readUInt16BE(2); off = 4; }
                else if (n === 127) { if (buf.length < 10) return; n = Number(buf.readBigUInt64BE(2)); off = 10; }
                const masked = buf[1] & 128;
                const mask = masked ? buf.subarray(off, off + 4) : null;
                if (masked) off += 4;
                if (buf.length < off + n) return;
                const data = Buffer.from(buf.subarray(off, off + n));
                buf = buf.subarray(off + n);
                if (mask) for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
                if (op === 8) { sock.end(frame('', 8)); return; }
                if (op === 9) { sock.write(frame(data.toString(), 10)); continue; }
                if (op !== 1) continue;
                const xml = data.toString();
                seen.push(xml);
                onStanza(xml);
            }
        });

        const features = () => st.authed
            ? `<stream:features xmlns:stream='http://etherx.jabber.org/streams'><bind xmlns='urn:ietf:params:xml:ns:xmpp-bind'/></stream:features>`
            : `<stream:features xmlns:stream='http://etherx.jabber.org/streams'><mechanisms xmlns='urn:ietf:params:xml:ns:xmpp-sasl'><mechanism>SCRAM-SHA-256</mechanism></mechanisms></stream:features>`;
        const SASL = 'urn:ietf:params:xml:ns:xmpp-sasl';
        const fail = (cond) => send(`<failure xmlns='${SASL}'><${cond}/></failure>`);

        function onStanza(xml) {
            const name = xml.match(/^\s*<([\w:-]+)/)?.[1] ?? '';
            const top = attrs(xml.match(/^\s*<[^>]*>/)?.[0] ?? '');
            if (name === 'open') {
                send(`<open xmlns='urn:ietf:params:xml:ns:xmpp-framing' from='${domain}' id='${randomBytes(6).toString('hex')}' version='1.0' xml:lang='en'/>`);
                send(features());
                return;
            }
            if (name === 'close') { send(`<close xmlns='urn:ietf:params:xml:ns:xmpp-framing'/>`); sock.end(); return; }
            if (name === 'auth') {
                if (top.mechanism !== 'SCRAM-SHA-256') return fail('invalid-mechanism');
                const first = Buffer.from(textOf(xml, 'auth') ?? '', 'base64').toString();
                const bare = first.replace(/^[^,]*,[^,]*,/, '');
                const fields = Object.fromEntries(bare.split(',').map((f) => [f[0], f.slice(2)]));
                if (fields.n !== user) return fail('not-authorized');
                const salt = randomBytes(16);
                const nonce = fields.r + randomBytes(12).toString('base64').replace(/[+/=]/g, 'x');
                const serverFirst = `r=${nonce},s=${salt.toString('base64')},i=4096`;
                st.scram = { gs2: first.slice(0, first.length - bare.length), bare, serverFirst, salt, nonce };
                send(`<challenge xmlns='${SASL}'>${Buffer.from(serverFirst).toString('base64')}</challenge>`);
                return;
            }
            if (name === 'response' && st.scram) {
                const final = Buffer.from(textOf(xml, 'response') ?? '', 'base64').toString();
                const withoutProof = final.replace(/,p=[^,]*$/, '');
                const proof = Buffer.from(final.match(/,p=([^,]*)$/)?.[1] ?? '', 'base64');
                const { bare, serverFirst, salt, nonce, gs2 } = st.scram;
                const cb = withoutProof.match(/^c=([^,]*)/)?.[1];
                if (!withoutProof.includes(`r=${nonce}`) || cb !== Buffer.from(gs2).toString('base64')) return fail('not-authorized');
                const salted = pbkdf2Sync(password, salt, 4096, 32, 'sha256');
                const clientKey = createHmac('sha256', salted).update('Client Key').digest();
                const stored = createHash('sha256').update(clientKey).digest();
                const auth = `${bare},${serverFirst},${withoutProof}`;
                const clientSig = createHmac('sha256', stored).update(auth).digest();
                const want = Buffer.from(clientKey.map((b, i) => b ^ clientSig[i]));
                if (proof.length !== want.length || !timingSafeEqual(proof, want)) return fail('not-authorized');
                const serverSig = createHmac('sha256', createHmac('sha256', salted).update('Server Key').digest()).update(auth).digest();
                st.authed = true;
                send(`<success xmlns='${SASL}'>${Buffer.from(`v=${serverSig.toString('base64')}`).toString('base64')}</success>`);
                return;
            }
            if (name === 'iq') return onIq(xml, top);
        }

        function onIq(xml, top) {
            if (top.type === 'result' || top.type === 'error') return;
            const child = xml.match(/^\s*<iq[^>]*>\s*<([\w:-]+)([^>]*?)\/?>/);
            const el = child?.[1] ?? '';
            const ns = attrs(child?.[2] ?? '').xmlns ?? '';
            const to = top.to ?? '';
            const from = to || domain;
            const reply = (inner = '') => send(`<iq xmlns='jabber:client' type='result' id='${esc(top.id)}' from='${esc(from)}'${st.jid ? ` to='${esc(st.jid)}'` : ''}>${inner}</iq>`);
            const refuse = (cond, type = 'cancel') => send(`<iq xmlns='jabber:client' type='error' id='${esc(top.id)}' from='${esc(from)}'${st.jid ? ` to='${esc(st.jid)}'` : ''}><error type='${type}'><${cond} xmlns='urn:ietf:params:xml:ns:xmpp-stanzas'/></error></iq>`);
            if (ns === 'urn:ietf:params:xml:ns:xmpp-bind') {
                const res = textOf(xml, 'resource') || 'web';
                st.jid = `${user}@${domain}/${res}`;
                return reply(`<bind xmlns='urn:ietf:params:xml:ns:xmpp-bind'><jid>${esc(st.jid)}</jid></bind>`);
            }
            if (ns === 'urn:ietf:params:xml:ns:xmpp-session') return reply();
            if (to === gw) {
                if (ns === 'http://jabber.org/protocol/disco#info') {
                    return reply(`<query xmlns='http://jabber.org/protocol/disco#info'><identity category='gateway' type='matrix' name='Matrix'/>`
                        + `<feature var='http://jabber.org/protocol/disco#info'/><feature var='${NS_MATRIX}'/></query>`);
                }
                if (ns !== NS_MATRIX) return refuse('service-unavailable');
                if (el === 'device') {
                    const id = attrs(child[2]).id;
                    gateway.devices.push(id);
                    return reply(`<device xmlns='${NS_MATRIX}' id='${esc(id)}' user='${esc(mxid)}' stream_id='1'/>`);
                }
                if (el === 'keys-upload') {
                    const parse = (t) => { try { return t ? JSON.parse(t) : null; } catch { gateway.bad.push(t); return null; } };
                    const up = { device_keys: parse(textOf(xml, 'device-keys')), otks: parse(textOf(xml, 'one-time-keys')), fallback: parse(textOf(xml, 'fallback-keys')) };
                    gateway.uploads.push(up);
                    const count = gateway.uploads.reduce((n, u) => n + Object.keys(u.otks ?? {}).length, 0);
                    return reply(`<keys-upload xmlns='${NS_MATRIX}'><count algorithm='signed_curve25519'>${count}</count></keys-upload>`);
                }
                if (el === 'resume') return reply(`<resume xmlns='${NS_MATRIX}'/>`);
                return refuse('feature-not-implemented');
            }
            if (to === '' || to === domain || to === `${user}@${domain}`) {
                if (ns === 'http://jabber.org/protocol/disco#info' && to !== `${user}@${domain}`) {
                    return reply(`<query xmlns='http://jabber.org/protocol/disco#info'><identity category='server' type='im'/>`
                        + `<feature var='http://jabber.org/protocol/disco#info'/><feature var='http://jabber.org/protocol/disco#items'/></query>`);
                }
                if (ns === 'http://jabber.org/protocol/disco#items' && to !== `${user}@${domain}`) {
                    return reply(`<query xmlns='http://jabber.org/protocol/disco#items'><item jid='${esc(gw)}' name='Matrix'/></query>`);
                }
                if (ns === 'jabber:iq:roster') return reply(`<query xmlns='jabber:iq:roster'/>`);
                // The account's own megolm/0 node (§2), and no other.
                if (ns === NS_PUBSUB && to !== domain) {
                    const pub = xml.match(/<publish\s+node=(?:'([^']*)'|"([^"]*)")/);
                    const node = pub ? unesc(pub[1] ?? pub[2]) : attrs(xml.match(/<items\s[^>]*>|<items\s[^>]*\/>/)?.[0] ?? '').node;
                    if (node === NS_MATRIX && pub) {
                        const item = xml.match(/<item\s+id=(?:'([^']*)'|"([^"]*)")[^>]*>([\s\S]*?)<\/item>/);
                        if (!item) return refuse('bad-request', 'modify');
                        const id = unesc(item[1] ?? item[2]);
                        pep.items.set(id, item[3]);
                        pep.publishes++;
                        return reply(`<pubsub xmlns='${NS_PUBSUB}'><publish node='${esc(node)}'><item id='${esc(id)}'/></publish></pubsub>`);
                    }
                    if (node === NS_MATRIX && /<items\s/.test(xml)) {
                        if (!pep.items.size) return refuse('item-not-found');
                        const items = [...pep.items].map(([id, body]) => `<item id='${esc(id)}'>${body}</item>`).join('');
                        return reply(`<pubsub xmlns='${NS_PUBSUB}'><items node='${esc(node)}'>${items}</items></pubsub>`);
                    }
                }
            }
            return refuse('service-unavailable');
        }
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    return {
        port,
        url: `wss://127.0.0.1:${port}/xmpp-websocket`,
        seen,
        gateway,
        pep,
        close: () => new Promise((resolve) => {
            for (const s of sockets) s.destroy();
            if (before === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
            else process.env.NODE_TLS_REJECT_UNAUTHORIZED = before;
            server.close(() => resolve());
        }),
    };
}
