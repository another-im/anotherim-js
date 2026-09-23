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
        expect(classify('xmpp:romeo@montague.net?subscribe')).toMatchObject({ kind: 'unknown' });
        expect(classify('not a uri')).toMatchObject({ kind: 'unknown' });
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
