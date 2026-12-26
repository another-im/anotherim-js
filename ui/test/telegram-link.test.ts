import { describe, expect, it } from 'vitest';
import { parseTelegramLink, setTelegramHere, telegramWebAddress } from '../src/state/telegram-link.js';
import { linkRanges, spanRanges } from '../src/views/linkify.js';
import { classify } from '../src/state/deep-link.js';

/* Which Telegram links the app reads (issue #318), and which stay the browser's or Telegram's. */

describe('parseTelegramLink', () => {
    it.each([
        ['https://t.me/durov', { kind: 'name', name: 'durov' }],
        ['http://t.me/durov/', { kind: 'name', name: 'durov' }],
        ['HTTPS://T.ME/Durov', { kind: 'name', name: 'Durov' }],
        ['https://telegram.me/durov', { kind: 'name', name: 'durov' }],
        ['https://telegram.dog/durov', { kind: 'name', name: 'durov' }],
        ['https://durov.t.me', { kind: 'name', name: 'durov' }],
        ['https://durov.t.me/12', { kind: 'name', name: 'durov', post: '12' }],
        ['https://t.me/s/durov', { kind: 'name', name: 'durov' }],
        ['https://t.me/s/durov/123', { kind: 'name', name: 'durov', post: '123' }],
        ['https://t.me/durov/123', { kind: 'name', name: 'durov', post: '123' }],
        ['https://t.me/durov/123?single', { kind: 'name', name: 'durov', post: '123' }],
        ['https://t.me/durov/123?comment=5&t=10', { kind: 'name', name: 'durov', post: '123' }],
        ['https://t.me/forumroom/7/123', { kind: 'name', name: 'forumroom', topic: '7', post: '123' }],
        ['https://t.me/forumroom/123?thread=7', { kind: 'name', name: 'forumroom', topic: '7', post: '123' }],
        ['https://t.me/some_bot?start=ref-1_a', { kind: 'name', name: 'some_bot', start: 'ref-1_a' }],
        ['https://t.me/some_bot?start', { kind: 'name', name: 'some_bot' }],
        ['https://t.me/c/1234567890/55', { kind: 'private', id: '1234567890', post: '55' }],
        ['https://t.me/c/1234567890/7/55', { kind: 'private', id: '1234567890', topic: '7', post: '55' }],
        ['https://t.me/c/1234567890', { kind: 'private', id: '1234567890' }],
        ['https://t.me/+AbCdEf_-1234', { kind: 'invite', hash: 'AbCdEf_-1234' }],
        ['https://t.me/joinchat/AbCdEf_-1234', { kind: 'invite', hash: 'AbCdEf_-1234' }],
        ['tg://resolve?domain=durov', { kind: 'name', name: 'durov' }],
        ['tg:resolve?domain=durov', { kind: 'name', name: 'durov' }],
        ['TG://resolve/?domain=durov&post=9', { kind: 'name', name: 'durov', post: '9' }],
        ['tg://resolve?domain=forumroom&thread=7&post=9', { kind: 'name', name: 'forumroom', topic: '7', post: '9' }],
        ['tg://resolve?domain=some_bot&start=abc', { kind: 'name', name: 'some_bot', start: 'abc' }],
        ['tg://join?invite=AbCdEf_-1234', { kind: 'invite', hash: 'AbCdEf_-1234' }],
        ['tg://privatepost?channel=1234567890&post=55', { kind: 'private', id: '1234567890', post: '55' }],
        ['tg://privatepost?channel=1234567890&post=55&thread=7', { kind: 'private', id: '1234567890', topic: '7', post: '55' }],
        ['tg://user?id=777000', { kind: 'user', id: '777000' }],
    ])('reads %s', (text, want) => {
        expect(parseTelegramLink(text)).toEqual(want);
    });

    it.each([
        // Another host, or one made to look like it.
        'https://t.me.example.com/durov',
        'https://example.com/t.me/durov',
        'https://xt.me/durov',
        'https://a.b.t.me/durov',
        'https://user@t.me/durov',
        'https://t.me:pw@example.com/durov',
        'https://t.me@example.com/durov',
        'https://t.me:8443/durov',
        'https://t.me\\@example.com/durov',
        'https://t.m\u0435/durov',
        'https://t.me/dur\u043ev',
        'https://t.me./durov',
        'ftp://t.me/durov',
        't.me/durov',
        // Signing in, proxies, money, sets, apps and t.me's own pages.
        'https://t.me/login/12345',
        'https://t.me/proxy?server=a.example&port=443&secret=00',
        'https://t.me/socks?server=a.example&port=1080',
        'https://t.me/invoice/abc',
        'https://t.me/$abc',
        'https://t.me/addstickers/Animals',
        'https://t.me/addemoji/Animals',
        'https://t.me/share/url?url=https://example.com',
        'https://t.me/setlanguage/ru',
        'https://t.me/confirmphone?phone=1&hash=2',
        'https://t.me/addlist/abcdefgh',
        'https://t.me/some_bot/app',
        'https://t.me/some_bot?startapp=1',
        'https://t.me/some_bot?startgroup=1',
        'https://t.me/durov/s/5',
        'https://t.me/durov?boost',
        'https://t.me/durov?unheard=1',
        'tg://login?token=abc',
        'tg://login?code=12345',
        'tg://proxy?server=a.example&port=443&secret=00',
        'tg://socks?server=a.example',
        'tg://passport?bot_id=1',
        'tg://addstickers?set=Animals',
        'tg://settings/devices',
        'tg://resolve?phone=37255550101',
        'tg://resolve?domain=some_bot&appname=x',
        'tg://resolve?domain=login',
        'tg://something?else=1',
        // Not a name, a number or a hash.
        'https://t.me/',
        'https://t.me',
        'https://t.me/abc',
        'https://t.me/1durov',
        'https://t.me/_durov',
        `https://t.me/${'a'.repeat(33)}`,
        'https://t.me/durov%2F..',
        'https://t.me/durov/0',
        'https://t.me/durov/-1',
        'https://t.me/durov/12345678901234567',
        'https://t.me/durov/1/2/3',
        'https://t.me/c/abc/5',
        'https://t.me/c/123/5?start=1',
        'https://t.me/+37255550101',
        'https://t.me/+short',
        `https://t.me/+${'a'.repeat(65)}`,
        'https://t.me/joinchat/',
        'https://t.me/joinchat/abc%0Adefgh',
        'https://t.me/some_bot?start=a%20b',
        `https://t.me/some_bot?start=${'a'.repeat(65)}`,
        'https://t.me/some_bot?start=%',
        'https://t.me/some_bot?start=a&start=b',
        'tg://resolve?domain=durov&domain=other',
        'tg://resolve?domain=durov login',
        'tg://join?invite=../../x',
        'tg://join?invite=AbCdEf_-1234&next=1',
        'tg://user?id=-5',
        'tg://user?id=5&x=1',
        'tg:',
        `https://t.me/durov?t=${'1'.repeat(600)}`,
        '',
    ])('leaves %s alone', (text) => {
        expect(parseTelegramLink(text)).toBeNull();
    });

    it('gives the https form back, for the browser', () => {
        const back = (text: string) => telegramWebAddress(parseTelegramLink(text)!);
        expect(back('tg://resolve?domain=durov&post=9')).toBe('https://t.me/durov/9');
        expect(back('tg://resolve?domain=forumroom&thread=7&post=9')).toBe('https://t.me/forumroom/7/9');
        expect(back('tg://resolve?domain=some_bot&start=abc')).toBe('https://t.me/some_bot?start=abc');
        expect(back('tg://join?invite=AbCdEf_-1234')).toBe('https://t.me/+AbCdEf_-1234');
        expect(back('tg://privatepost?channel=123&post=5')).toBe('https://t.me/c/123/5');
        expect(back('tg://user?id=5')).toBe('');
    });
});

describe('a tg: link in a message', () => {
    it('is a link where the app can open it, and words where it cannot', () => {
        expect(linkRanges('see tg://resolve?domain=durov, ok')).toEqual([]);
        setTelegramHere(true);
        expect(linkRanges('see tg://resolve?domain=durov, ok').map((r) => [r.href, r.kind])).toEqual([['tg://resolve?domain=durov', 'xmpp']]);
        expect(linkRanges('tg://login?token=abc tg://proxy?server=x')).toEqual([]);
        expect(spanRanges('here', [{ kind: 'link', begin: 0, end: 4, href: 'tg://login?token=abc' }])).toEqual([]);
        expect(spanRanges('here', [{ kind: 'link', begin: 0, end: 4, href: 'tg://user?id=5' }]).map((r) => r.kind)).toEqual(['xmpp']);
        setTelegramHere(false);
        expect(spanRanges('here', [{ kind: 'link', begin: 0, end: 4, href: 'tg://user?id=5' }])).toEqual([]);
    });

    it('is the shell\'s to follow, a login code too: it says it is not ours', () => {
        expect(classify('tg://resolve?domain=durov').kind).toBe('telegram');
        expect(classify('https://t.me/durov').kind).toBe('telegram');
        expect(classify('tg://login?token=abc').kind).toBe('telegram');
        expect(classify('https://t.me/login/1').kind).toBe('unknown');
    });
});
