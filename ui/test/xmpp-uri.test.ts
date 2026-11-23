import { describe, expect, it } from 'vitest';
import { deviceLoginFromUri, foreignLoginHost, invitationFromUri, parseXmppUri } from '../src/protocol/xmpp-uri.js';

describe('parseXmppUri', () => {
    it('splits the query on ; before undoing escapes (RFC 5122): ; = & % in a value or a JID stay', () => {
        expect(parseXmppUri('xmpp:a%3Bb%3Dc%25d@conf.example?join;password=p%3Bq%3Dr%26s%25t')).toEqual({
            jid: 'a;b=c%d@conf.example',
            action: 'join',
            params: { password: 'p;q=r&s%t' },
        });
        expect(parseXmppUri('xmpp:club@conf.example?join;password=x=y&z')!.params).toEqual({ password: 'x=y&z' });
    });

    it('splits JID, action and parameters', () => {
        expect(parseXmppUri('xmpp:alice@Example.ORG?roster;preauth=abc;name=Alice')).toEqual({
            jid: 'alice@example.org',
            action: 'roster',
            params: { preauth: 'abc', name: 'Alice' },
        });
    });

    it('takes a bare JID and a query with no parameters', () => {
        expect(parseXmppUri('xmpp:example.org')).toEqual({ jid: 'example.org', action: '', params: {} });
        expect(parseXmppUri('xmpp:alice@example.org?message')).toEqual({
            jid: 'alice@example.org',
            action: 'message',
            params: {},
        });
    });

    it('percent-decodes the JID and the values, and lower-cases the localpart and the domain', () => {
        const uri = parseXmppUri('xmpp:Al%2Bice@EXAMPLE.org?login;ua=one%3Btwo;token=a%2Fb%3D');
        expect(uri).toEqual({
            jid: 'al+ice@example.org',
            action: 'login',
            params: { ua: 'one;two', token: 'a/b=' },
        });
    });

    it('decodes as tacky\'s UriDecode does: a + is a +, a pair splits at its first =, a backslash is itself', () => {
        expect(parseXmppUri('xmpp:user@example.com?login;token=ab+c==;ua=a+b%2Bc;mech=HT-SHA-256-NONE#qr')).toEqual({
            jid: 'user@example.com',
            action: 'login',
            params: { token: 'ab+c==', ua: 'a+b+c', mech: 'HT-SHA-256-NONE' },
        });
        expect(parseXmppUri('xmpp:bob%40example.org?roster;preauth=YWJj+/==;name=Bob%20B%5Cn')?.params).toEqual({
            preauth: 'YWJj+/==',
            name: 'Bob B\\n',
        });
        expect(parseXmppUri('xmpp:caf%C3%A9@example.org')?.jid).toBe('café@example.org');
    });

    it('refuses what UriDecode refuses: a % without two hex digits, and bytes that are not UTF-8', () => {
        for (const bad of ['%zz', 'abc%', '%4', '%FF', '%C3']) {
            expect(parseXmppUri(`xmpp:ann@another.im?roster;preauth=${bad}`), bad).toBeNull();
            expect(parseXmppUri(`xmpp:ann${bad}@another.im`), bad).toBeNull();
        }
    });

    it('splits the domain off before the resource, which may hold an @', () => {
        expect(parseXmppUri('xmpp:Bob@Example.ORG/Phone@Home')?.jid).toBe('bob@example.org/Phone@Home');
        expect(parseXmppUri('xmpp:Example.ORG/a@b')?.jid).toBe('example.org/a@b');
        expect(parseXmppUri('xmpp:a@b@Example.ORG')).toBeNull();
    });

    it('drops the authority of the // form and the fragment, trims whitespace', () => {
        expect(parseXmppUri('  xmpp://me@here.org/bob@there.org?roster;preauth=T#frag  ')).toEqual({
            jid: 'bob@there.org',
            action: 'roster',
            params: { preauth: 'T' },
        });
    });

    it('rejects junk', () => {
        for (const junk of [
            '',
            'hello',
            'https://example.org/',
            'xmpp:',
            'xmpp:?roster',
            'xmpp:@example.org',
            'xmpp:alice@',
            'xmpp:alice @example.org',
            'xmpp:alice@example.org?roster;pre%ZZauth=x',
            'xmpp:alice@example.org?ro ster',
            'xmpp:alice@example.org?roster;=x',
            'xmpp://alice@example.org',
        ]) {
            expect(parseXmppUri(junk), junk).toBeNull();
        }
    });
});

describe('invitationFromUri', () => {
    it('reads the XEP-0379 shape tacky emits', () => {
        expect(invitationFromUri('xmpp:ann@Another.im?roster;preauth=Q3k-_x')).toEqual({
            jid: 'ann@another.im',
            token: 'Q3k-_x',
        });
    });

    it('is not fooled by a roster URI without a token, a server-only JID, or another action', () => {
        expect(invitationFromUri('xmpp:ann@another.im?roster')).toBeNull();
        expect(invitationFromUri('xmpp:another.im?roster;preauth=Q')).toBeNull();
        expect(invitationFromUri('xmpp:ann@another.im?login;token=Q;ua=u;mech=m')).toBeNull();
        expect(invitationFromUri('not a uri')).toBeNull();
    });
});

describe('deviceLoginFromUri', () => {
    it('reads the device-link shape, with and without a WebSocket URL', () => {
        expect(
            deviceLoginFromUri(
                'xmpp:ann@another.im?login;token=secret%2Ftoken;ua=d3c6b1;mech=HT-SHA-256-NONE;ws=wss%3A%2F%2Fanother.im%2Fxmpp-websocket',
            ),
        ).toEqual({
            jid: 'ann@another.im',
            token: 'secret/token',
            ua: 'd3c6b1',
            mech: 'HT-SHA-256-NONE',
            ws: 'wss://another.im/xmpp-websocket',
        });
        expect(deviceLoginFromUri('xmpp:ann@another.im?login;token=t;ua=u;mech=m')).toEqual({
            jid: 'ann@another.im',
            token: 't',
            ua: 'u',
            mech: 'm',
        });
    });

    it('needs every one of token, ua and mech', () => {
        expect(deviceLoginFromUri('xmpp:ann@another.im?login;token=t;ua=u')).toBeNull();
        expect(deviceLoginFromUri('xmpp:ann@another.im?login;ua=u;mech=m')).toBeNull();
        expect(deviceLoginFromUri('xmpp:ann@another.im?login;token=t;mech=m')).toBeNull();
        expect(deviceLoginFromUri('xmpp:ann@another.im?roster;preauth=t')).toBeNull();
    });
});

describe('foreignLoginHost (the audit of 2026-10-27, U2)', () => {
    it('names an endpoint off the JID\u2019s domain, and nothing for the domain, a subdomain or no endpoint', () => {
        const jid = 'ann@another.im/phone';
        expect(foreignLoginHost({ jid })).toBe('');
        expect(foreignLoginHost({ jid, ws: 'wss://another.im/ws' })).toBe('');
        expect(foreignLoginHost({ jid, ws: 'wss://XMPP.Another.IM.:5443/ws' })).toBe('');
        expect(foreignLoginHost({ jid, ws: 'wss://xmpp.evil.example/ws' })).toBe('xmpp.evil.example');
        expect(foreignLoginHost({ jid, ws: 'wss://another.im.evil.example/ws' })).toBe('another.im.evil.example');
        expect(foreignLoginHost({ jid, ws: 'wss://notanother.im/ws' })).toBe('notanother.im');
        expect(foreignLoginHost({ jid, ws: 'not a url' })).toBe('not a url');
    });
});
