import { describe, expect, it } from 'vitest';
import { classify, takeDeepLink, uriFromHash } from '../src/state/deep-link.js';

describe('the #xmpp: deep link', () => {
    it('reads an xmpp: URI out of the fragment, encoded or not, and nothing else', () => {
        expect(uriFromHash('#xmpp:romeo@montague.net?message')).toBe('xmpp:romeo@montague.net?message');
        expect(uriFromHash('#xmpp%3Aromeo%40montague.net%3Fjoin')).toBe('xmpp:romeo@montague.net?join');
        expect(uriFromHash('xmpp:romeo@montague.net')).toBe('xmpp:romeo@montague.net');
        expect(uriFromHash('#chat/romeo')).toBeNull();
        expect(uriFromHash('')).toBeNull();
        expect(uriFromHash('#%E0%A4%A')).toBeNull();
    });

    it('names what the app should do, by the query type', () => {
        expect(classify('xmpp:play@rooms.example.com?join')).toEqual({ kind: 'join', uri: 'xmpp:play@rooms.example.com?join', jid: 'play@rooms.example.com' });
        expect(classify('xmpp:romeo@montague.net?message')).toMatchObject({ kind: 'chat', jid: 'romeo@montague.net' });
        expect(classify('xmpp:romeo@montague.net')).toMatchObject({ kind: 'chat', jid: 'romeo@montague.net' });
        expect(classify('xmpp:romeo@montague.net?roster;preauth=abc')).toMatchObject({ kind: 'invite' });
        expect(classify('xmpp:romeo%40montague.net?login;token=T;ua=u;mech=HT-SHA-256-NONE')).toMatchObject({ kind: 'login' });
        expect(classify('xmpp:romeo@montague.net?subscribe')).toMatchObject({ kind: 'contact', jid: 'romeo@montague.net' });
        expect(classify('not a uri')).toMatchObject({ kind: 'unknown' });
    });

    it('reads every query type a chat link carries: body, password, name, invitee, server, keys', () => {
        expect(classify('xmpp:romeo@montague.net?message;body=Hi%20there')).toMatchObject({ kind: 'chat', jid: 'romeo@montague.net', body: 'Hi there' });
        expect(classify('xmpp:play@rooms.example.com?join;password=s3cret')).toMatchObject({ kind: 'join', password: 's3cret' });
        expect(classify('xmpp:romeo@montague.net?roster;name=Romeo;group=Friends')).toMatchObject({ kind: 'contact', jid: 'romeo@montague.net', name: 'Romeo' });
        expect(classify('xmpp:montague.net?roster')).toMatchObject({ kind: 'unknown' });
        expect(classify('xmpp:play@rooms.example.com?invite;jid=Juliet@capulet.lit')).toMatchObject({ kind: 'room-invite', jid: 'play@rooms.example.com', to: 'juliet@capulet.lit' });
        expect(classify('xmpp:play@rooms.example.com?invite;jid=nonsense')).toMatchObject({ kind: 'unknown' });
        expect(classify('xmpp:example.org?register')).toMatchObject({ kind: 'register', host: 'example.org' });
        expect(classify('xmpp:juliet@example.org?register;preauth=x')).toMatchObject({ kind: 'register', host: 'example.org', user: 'juliet' });
        expect(classify('xmpp:romeo@montague.net?omemo-sid-123=05ab;omemo-sid-456=05cd')).toMatchObject({ kind: 'verify', jid: 'romeo@montague.net', keys: 2 });
        expect(classify('xmpp:romeo@montague.net/phone?message')).toMatchObject({ kind: 'chat', jid: 'romeo@montague.net' });
    });

    // RFC 5122: the query is split on ';' first and each value decoded after, so an escaped ; = & % stays in its value.
    it("keeps an escaped ; = & or % in a link's password and room, whether the fragment is the URI or the URI encoded whole", () => {
        const uri = 'xmpp:a%3Bb%3Dc%25d@conf.example?join;password=p%3Bq%3Dr%26s%25t';
        const want = { kind: 'join', jid: 'a;b=c%d@conf.example', password: 'p;q=r&s%t' };
        expect(uriFromHash(`#${uri}`)).toBe(uri);
        expect(classify(uriFromHash(`#${uri}`)!)).toMatchObject(want);
        expect(uriFromHash(`#${encodeURIComponent(uri)}`)).toBe(uri);
        expect(classify(uriFromHash(`#${encodeURIComponent(uri)}`)!)).toMatchObject(want);
        expect(classify(uriFromHash('#xmpp:club@conf.example?join;password=s%3Bcret')!)).toMatchObject({ kind: 'join', jid: 'club@conf.example', password: 's;cret' });
        // A literal & or = in a value is the value's (only ; separates).
        expect(classify('xmpp:club@conf.example?join;password=a&b=c')).toMatchObject({ password: 'a&b=c' });
    });

    it('takes the link out of the location so a reload does not replay it', () => {
        const replaced: string[] = [];
        const loc = { hash: '#xmpp:play@rooms.example.com?join', pathname: '/app/', search: '?backend=worker' } as Location;
        const hist = { replaceState: (_s: unknown, _t: string, url: string) => replaced.push(url) } as unknown as History;
        expect(takeDeepLink(loc, hist)).toMatchObject({ kind: 'join', jid: 'play@rooms.example.com' });
        expect(replaced).toEqual(['/app/?backend=worker']);
        expect(takeDeepLink({ hash: '', pathname: '/app/', search: '' } as Location, hist)).toBeNull();
        expect(replaced).toHaveLength(1);
    });
});
