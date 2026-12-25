// @vitest-environment happy-dom
import { render } from 'lit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractLinks, type Message, type StyledBlock, type StyledRun } from '../src/protocol/model.js';
import { bodyLinks, link, linkify, linkRanges } from '../src/views/linkify.js';
import { markup } from '../src/views/markup.js';
import { styled } from '../src/views/styled.js';
import { askToOpen, decide, installLinkGuard, platformOpener, type LinkHost } from '../src/state/links.js';
import '../src/views/features.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';

/*
 * Links in a message body (`views/linkify.ts`, laid over by `markup.ts` and
 * `styled.ts`) and the click path that takes them out of the app
 * (`state/links.ts`): the user's "links in chat does not appear as links
 * and can't click to it and open in browser".
 */

/** The text of each address found, in order. */
const found = (text: string) => linkRanges(text).map((r) => text.slice(r.start, r.end));

function draw(t: ReturnType<typeof linkify> | ReturnType<typeof styled>): HTMLElement {
    const host = document.createElement('div');
    render(t, host);
    return host;
}

const run = (text: string, styles: StyledRun['styles'] = [], marker = false): StyledRun => ({ text, styles, marker });

describe('linkRanges', () => {
    it('finds http and https addresses and gives trailing punctuation back to the sentence', () => {
        expect(found('see https://example.com/a.')).toEqual(['https://example.com/a']);
        expect(found('http://example.com/x?y=1&z=2, then')).toEqual(['http://example.com/x?y=1&z=2']);
        expect(found('Is it https://example.com/? Yes!')).toEqual(['https://example.com/']);
        expect(found('"https://example.com/q" and «https://example.org»')).toEqual(['https://example.com/q', 'https://example.org']);
        expect(found('wait… https://example.com/a…')).toEqual(['https://example.com/a']);
        expect(found('one https://a.example two https://b.example:8080/p#frag three')).toEqual([
            'https://a.example',
            'https://b.example:8080/p#frag',
        ]);
    });

    it('keeps a closing bracket only when the address opened one', () => {
        expect(found('(see https://example.com/a)')).toEqual(['https://example.com/a']);
        expect(found('(https://en.wikipedia.org/wiki/Tcl_(language))')).toEqual(['https://en.wikipedia.org/wiki/Tcl_(language)']);
        expect(found('[https://example.com/x]')).toEqual(['https://example.com/x']);
        expect(found('{https://example.com/x}.')).toEqual(['https://example.com/x']);
        expect(found('<https://example.com/x>')).toEqual(['https://example.com/x']);
    });

    it('takes a Unicode host as written and links its punycode', () => {
        const text = 'на https://пример.рф/путь.';
        const [r] = linkRanges(text);
        expect(text.slice(r!.start, r!.end)).toBe('https://пример.рф/путь');
        expect(r!.href.startsWith('https://xn--e1afmkfd.xn--p1ai/')).toBe(true);
        expect(found('www.bücher.de ok')).toEqual(['www.bücher.de']);
    });

    it('links a bare www. host as https', () => {
        const [r] = linkRanges('try www.example.com/path.');
        expect(r).toMatchObject({ href: 'https://www.example.com/path', kind: 'web' });
    });

    it('links a scheme-less site address as https, and only one that plainly is one', () => {
        expect(linkRanges('open web.telegram.org')[0]).toMatchObject({ href: 'https://web.telegram.org/', kind: 'web' });
        expect(linkRanges('www.example.com/path?q=1')[0]).toMatchObject({ href: 'https://www.example.com/path?q=1', kind: 'web' });
        expect(linkRanges('at example.org:8080 now')[0]).toMatchObject({ href: 'https://example.org:8080/', kind: 'web' });
        expect(found('see web.telegram.org, or docs.rs/tokio/latest.')).toEqual(['web.telegram.org', 'docs.rs/tokio/latest']);
        expect(found('(example.com/a) and [sub.example.net]!')).toEqual(['example.com/a', 'sub.example.net']);
        expect(found('EXAMPLE.ORG and github.com/foo/bar#readme?')).toEqual(['EXAMPLE.ORG', 'github.com/foo/bar#readme']);
        expect(found('t.me/durov and youtu.be/abc')).toEqual(['t.me/durov', 'youtu.be/abc']);
        // https:// keeps its own range, not a second one for its host.
        expect(found('https://web.telegram.org/k/')).toEqual(['https://web.telegram.org/k/']);
    });

    it('does not take an email, a JID, a file name, a version or a run-on sentence for a site', () => {
        expect(found('write to user@example.org')).toEqual([]);
        expect(found('xmpp:room@conference.example.org and room@conference.example.org/nick')).toEqual(['xmpp:room@conference.example.org']);
        expect(found('example.org@foo')).toEqual([]);
        expect(found('file.txt, image.png and archive.tar.gz; README.md, main.py')).toEqual([]);
        expect(found('document.cookie, console.log(x), this.method')).toEqual([]);
        expect(found('version 1.2.3 or v2.0.1 or 192.168.1.1')).toEqual([]);
        expect(found('e.g. this, i.e. that, a.m.')).toEqual([]);
        expect(found('the end.Next sentence')).toEqual([]);
        expect(found('пример.рф без схемы')).toEqual([]);
        expect(found('foo_bar.example.com x-.example.com')).toEqual([]);
        expect(found('example.com123 example.c0m')).toEqual([]);
    });

    it('takes a word-like last label only with a path, a port, www. or a third label, or as a host everybody writes so', () => {
        // The review of 2026-10-23: identifiers, file names and run-on prose that linked.
        for (const text of [
            "logger.info('x')",
            'if user.id == 3',
            'item.id;',
            'Object.is(a, b)',
            'arr.at(-1)',
            'task.do()',
            'obj.it',
            'Makefile.am',
            'Makefile.in',
            'configure.ac',
            'messages.mo',
            'main.rs',
            'main.rs:12',
            'lib.rs',
            'lib.so',
            'main.cc',
            'Foo.pm',
            'model.pt',
            'a.tf',
            'x.gd',
            'foo.ml',
            'README.ME',
            'ok.so',
            'yes.no',
            'hello.no',
            'what.is',
            'this.it',
            'path.to',
            'see.me',
            'I.am',
            'will.be',
            'tell.us',
            'oh.my',
            'file.is',
            'this.store',
        ]) {
            expect(found(text), text).toEqual([]);
        }
        expect(found('t.me notion.so docs.rs ya.ru vk.com go.dev youtu.be lenta.ru')).toEqual(['t.me', 'notion.so', 'docs.rs', 'ya.ru', 'vk.com', 'go.dev', 'youtu.be', 'lenta.ru']);
        expect(found('lenta.ru/news example.io:8080 www.example.so api.example.ai bash.sh/x')).toEqual([
            'lenta.ru/news',
            'example.io:8080',
            'www.example.so',
            'api.example.ai',
            'bash.sh/x',
        ]);
        expect(found('a.io x.ws hi.de example.com(')).toEqual(['a.io', 'x.ws', 'hi.de']);
    });

    it('never takes all-digit labels before the last for a host', () => {
        for (const text of ['see you at 5.pm', '10.am', '2.pm.', '1.de', '192.168.1.com']) expect(found(text), text).toEqual([]);
        expect(found('4chan.org and 1.example.com')).toEqual(['4chan.org', '1.example.com']);
    });

    it('takes plain ASCII only: a long s or a Kelvin sign is no s or k', () => {
        expect(linkRanges('paypa\u017f.com and \u212aelvin.com and ok.com')).toMatchObject([{ href: 'https://ok.com/' }]);
        expect(found('paypa\u017f.com/x')).toEqual([]);
    });

    it('ends a scheme-less address where a scheme link starts inside it', () => {
        expect(linkRanges('e.com/?u=http://y.com')).toMatchObject([
            { start: 0, end: 9, href: 'https://e.com/?u=' },
            { start: 9, href: 'http://y.com/' },
        ]);
        const many = 'https://a.co x.co '.repeat(3500);
        const t0 = performance.now();
        expect(linkRanges(many)).toHaveLength(7000);
        expect(performance.now() - t0).toBeLessThan(1000);
    });

    it('never links a scheme-less address inside code', () => {
        expect(bodyLinks('run `curl web.telegram.org` now')).toEqual([]);
        expect(bodyLinks('```\nping example.org\n```\nexample.net')).toMatchObject([{ href: 'https://example.net/' }]);
        const host = draw(styled([{ kind: 'plain', runs: [run('see '), run('example.org', ['mono']), run(' or example.net')] }]));
        expect([...host.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['https://example.net/']);
    });

    it('draws a scheme-less site as a web link the guard asks about before it leaves', () => {
        const a = draw(linkify('open web.telegram.org now')).querySelector('a')!;
        expect(a.getAttribute('href')).toBe('https://web.telegram.org/');
        expect(a.textContent).toBe('web.telegram.org');
        expect(a.hasAttribute('data-ask')).toBe(true);
    });

    it('finds mailto: and xmpp: addresses, and only well-formed ones', () => {
        expect(linkRanges('mailto:ann@example.com.')[0]).toMatchObject({ href: 'mailto:ann@example.com', kind: 'mailto' });
        expect(linkRanges('join xmpp:room@conference.example.org?join')[0]).toMatchObject({
            href: 'xmpp:room@conference.example.org?join',
            kind: 'xmpp',
        });
        expect(found('mailto:nobody and xmpp:nothing')).toEqual([]);
    });

    it('is not fooled by a word, a bare scheme or a host with no dot', () => {
        expect(found('foohttps://example.com')).toEqual([]);
        // No `www.` start inside a host; the whole of it is a scheme-less site.
        expect(linkRanges('a.www.example.com')).toMatchObject([{ start: 0, href: 'https://a.www.example.com/' }]);
        expect(found('http://localhost:8080/x')).toEqual(['http://localhost:8080/x']);
        expect(found('http://intranet and https:// and www. alone')).toEqual([]);
    });

    it('never links a javascript:, data:, file: or geo: URI', () => {
        for (const text of [
            'javascript:alert(1)',
            'JavaScript:alert(document.cookie)',
            'data:text/html,<script>alert(1)</script>',
            'file:///etc/passwd',
            'geo:59.437,24.745',
            'vbscript:msgbox',
        ]) {
            expect(linkRanges(text)).toEqual([]);
        }
        const host = draw(linkify('javascript:alert(1) and https://example.com'));
        const hrefs = [...host.querySelectorAll('a')].map((a) => a.getAttribute('href'));
        expect(hrefs).toEqual(['https://example.com/']);
    });

    it('leaves an aesgcm:// attachment alone: it is a file, not a link', () => {
        expect(linkRanges('aesgcm://upload.example.com/f/abc.jpg#0011aabb')).toEqual([]);
    });

    it('reads a 60 KB message built to stall it in one pass', () => {
        // Each of these took seconds when every start rescanned its run and
        // every closing bracket recounted the candidate.
        const bodies = [
            `https://example.com/${')'.repeat(60_000)}`,
            '(www.'.repeat(12_000),
            `https://example.com/${'(a)'.repeat(20_000)}`,
            `${'x '.repeat(10_000)}https://example.com/${'a'.repeat(40_000)}`,
            'a.'.repeat(30_000),
            'ab-'.repeat(20_000),
            `example.com/${'('.repeat(60_000)}`,
        ];
        const t0 = performance.now();
        for (const body of bodies) linkRanges(body);
        expect(performance.now() - t0).toBeLessThan(1000);
        expect(found(`(https://example.com/${')'.repeat(60_000)}`)).toEqual([]);
        expect(found(`(https://example.com/${'a'.repeat(1000)})`)).toEqual([`https://example.com/${'a'.repeat(1000)}`]);
    });
});

/*
 * Where an address ends (the user, 2026-11-10: a tapped link opened
 * ".../18417745нувотещё", the words after the address run into it with
 * their spaces gone). The address is the one id; what follows is words.
 */
describe('where an address ends', () => {
    const URL0 = 'https://example.com/item/18417745';
    const WORDS = 'ну вот ещё';

    it('ends at a space or a line break of any kind, with the words after it left out of the link', () => {
        for (const gap of [' ', '\n', '\r\n', '\r', '\t', ' ', ' ', ' ', '　', ' ', ' ', '\u0085', '\u000b', '\u000c']) {
            const text = `${URL0}${gap}${WORDS}`;
            const r = linkRanges(text);
            expect(r.map((x) => text.slice(x.start, x.end)), JSON.stringify(gap)).toEqual([URL0]);
            expect(r[0]!.href, JSON.stringify(gap)).toBe(URL0);
        }
    });

    it('ends at a zero-width or format character', () => {
        for (const gap of ['​', '‌', '‍', '⁠', '﻿', '­', '᠎', '‎', '‮']) {
            expect(found(`${URL0}${gap}${WORDS}`), JSON.stringify(gap)).toEqual([URL0]);
        }
    });

    it('ends at a blank that is a letter or a mark by its class but draws as a gap or as nothing', () => {
        // Hangul fillers, the Braille blank, the combining grapheme joiner, the Khmer inherent vowels.
        for (const gap of ['ㅤ', 'ᅟ', 'ᅠ', 'ﾠ', '⠀', '͏', '឴', '឵']) {
            const text = `${URL0}${gap}${WORDS.replace(/ /g, gap)}`;
            const r = linkRanges(text);
            expect(r.map((x) => text.slice(x.start, x.end)), JSON.stringify(gap)).toEqual([URL0]);
            expect(r[0]!.href, JSON.stringify(gap)).toBe(URL0);
            expect(found(`https://ru.wikipedia.org/wiki/Москва${gap}ну`), JSON.stringify(gap)).toEqual(['https://ru.wikipedia.org/wiki/Москва']);
            expect(found(`example.com/item/18417745${gap}ну`), JSON.stringify(gap)).toEqual(['example.com/item/18417745']);
            expect(extractLinks(text), JSON.stringify(gap)).toEqual([URL0]);
        }
    });

    it('keeps an address of non-ASCII path words whole when it is one unbroken token', () => {
        const text = 'см. https://ru.wikipedia.org/wiki/Москва — столица';
        const [r] = linkRanges(text);
        expect(text.slice(r!.start, r!.end)).toBe('https://ru.wikipedia.org/wiki/Москва');
        expect(r!.href).toBe('https://ru.wikipedia.org/wiki/%D0%9C%D0%BE%D1%81%D0%BA%D0%B2%D0%B0');
        expect(found('https://ru.wikipedia.org/wiki/Москва\nну вот')).toEqual(['https://ru.wikipedia.org/wiki/Москва']);
        expect(found('example.com/item/18417745\nну вот')).toEqual(['example.com/item/18417745']);
        expect(found(`${URL0}?q=ёж&lang=ru ${WORDS}`)).toEqual([`${URL0}?q=ёж&lang=ru`]);
        expect(found('https://пример.рф/путь/дальше ну')).toEqual(['https://пример.рф/путь/дальше']);
    });

    it('ends the same way in quotes, brackets, a quoted line and a fenced or code neighbour', () => {
        expect(found(`«${URL0}»\n${WORDS}`)).toEqual([URL0]);
        expect(found(`"${URL0}"${WORDS}`)).toEqual([URL0]);
        expect(found(`(${URL0})\n${WORDS}`)).toEqual([URL0]);
        expect(bodyLinks(`> ${URL0}\n${WORDS}`).length).toBe(1);
        expect(bodyLinks(`\`code\` ${URL0}\n${WORDS}`).map((r) => r.href)).toEqual([URL0]);
        expect(extractLinks(`${URL0}\n${WORDS}`)).toEqual([URL0]);
        expect(extractLinks(`${URL0} ${WORDS}`)).toEqual([URL0]);
    });

    it('draws the words after the address as text, in the plain body and in the styled tree', () => {
        const body = `${URL0}\n${WORDS}`;
        const plain = draw(markup(body));
        expect([...plain.querySelectorAll('a')].map((a) => [a.getAttribute('href'), a.textContent])).toEqual([[URL0, URL0]]);
        expect(plain.textContent).toBe(body);
        const tree = draw(
            styled([
                { kind: 'plain', runs: [run(`${URL0} `), run('ну', ['bold']), run(' вот ещё')] },
                { kind: 'plain', runs: [run('_', ['italic'], true), run(URL0, ['italic']), run('_', ['italic'], true), run(` ${WORDS}`)] },
                { kind: 'plain', runs: [run(URL0), run('`', ['mono'], true), run(WORDS, ['mono']), run('`', ['mono'], true)] },
            ]),
        );
        expect([...tree.querySelectorAll('a')].map((a) => [a.getAttribute('href'), a.textContent])).toEqual([
            [URL0, URL0],
            [URL0, URL0],
            [URL0, URL0],
        ]);
    });
});

describe('linkify', () => {
    it('draws each address as a link with its full target as the title, the rest as text', () => {
        const host = draw(linkify('read https://example.com/a/very/long/path?x=1 now'));
        const a = host.querySelector('a.link')!;
        expect(a.getAttribute('href')).toBe('https://example.com/a/very/long/path?x=1');
        expect(a.getAttribute('title')).toBe('https://example.com/a/very/long/path?x=1');
        expect(a.getAttribute('target')).toBe('_blank');
        expect(a.getAttribute('rel')).toBe('noopener noreferrer');
        expect(host.textContent).toBe('read https://example.com/a/very/long/path?x=1 now');
    });

    it('builds no markup from the text: tags around an address stay text', () => {
        const host = draw(linkify('<img src=x onerror=alert(1)> https://example.com/"><script>x</script>'));
        expect(host.querySelector('img')).toBeNull();
        expect(host.querySelector('script')).toBeNull();
        expect(host.querySelectorAll('a')).toHaveLength(1);
        expect(host.querySelector('a')!.getAttribute('href')).toBe('https://example.com/');
    });

    it('gives back the plain string when there is nothing to link', () => {
        expect(linkify('no links here')).toBe('no links here');
    });

    it('leaves code spans and fenced blocks of a plain body alone', () => {
        const text = 'run `curl https://a.example/x` then\n```\nwget https://b.example/y\n```\nsee https://c.example';
        expect(bodyLinks(text).map((r) => text.slice(r.start, r.end))).toEqual(['https://c.example']);
    });

    it('draws an xmpp: link with no target: it stays in the app', () => {
        const a = draw(linkify('xmpp:ann@example.com')).querySelector('a')!;
        expect(a.getAttribute('href')).toBe('xmpp:ann@example.com');
        expect(a.hasAttribute('target')).toBe(false);
    });
});

describe('links over the markup and the styled tree', () => {
    it('keeps a search mark inside a link as a wash inside it', () => {
        const body = 'at https://example.com/abc ok';
        const host = draw(markup(body, [{ offset: 11, length: 7 }]));
        const links = [...host.querySelectorAll('a.link')];
        expect(links.every((a) => a.getAttribute('href') === 'https://example.com/abc')).toBe(true);
        expect(links.map((a) => a.textContent).join('')).toBe('https://example.com/abc');
        expect(host.querySelector('a .m-match')!.textContent).toBe('example');
        expect(host.textContent).toBe(body);
    });

    it('keeps a mention the search found part of one chip (issue #261)', () => {
        const body = 'so ann, and ann again';
        const host = draw(
            markup(body, [{ offset: 3, length: 1 }], [
                { begin: 3, end: 6, uri: 'xmpp:hike@conference.example.org/ann', nick: 'ann' },
                { begin: 12, end: 15, uri: 'xmpp:hike@conference.example.org/ann', nick: 'ann' },
            ]),
        );
        expect([...host.querySelectorAll('.mention')].map((c) => c.textContent)).toEqual(['ann', 'ann']);
        expect(host.querySelector('.mention .m-match')!.textContent).toBe('a');
        expect(host.textContent).toBe(body);
    });

    it('links an address inside a bold span, and leaves the closing directive out of it', () => {
        const host = draw(
            styled([{ kind: 'plain', runs: [run('see '), run('*', ['bold'], true), run('https://example.com/x', ['bold']), run('*', ['bold'], true)] }]),
        );
        const links = host.querySelectorAll('a.link');
        expect(links).toHaveLength(1);
        const a = links[0]!;
        expect(a.getAttribute('href')).toBe('https://example.com/x');
        expect(a.textContent).toBe('https://example.com/x');
        expect(a.querySelector('.s-bold:not(.marker)')).not.toBeNull();
        expect(a.querySelector('.marker')).toBeNull();
        expect(host.textContent).toBe('see *https://example.com/x*');
    });

    it('never links inside a code span or a preformatted block', () => {
        const blocks: StyledBlock[] = [
            { kind: 'plain', runs: [run('`', ['mono'], true), run('https://example.com/code', ['mono']), run('`', ['mono'], true)] },
            { kind: 'pre', text: 'curl https://example.com/pre', fence: true },
            { kind: 'quote', depth: 1, blocks: [{ kind: 'plain', runs: [run('quoted https://example.com/q')] }] },
        ];
        const host = draw(styled(blocks));
        expect([...host.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['https://example.com/q']);
    });
});

describe('<aim-message-row> links', () => {
    afterEach(() => document.body.replaceChildren());

    function row(over: Partial<Message>): Message {
        return {
            timestamp: 1,
            is_outgoing: false,
            edited: false,
            edited_ts: 0,
            retracted: false,
            reply_to_ts: 0,
            reactions: {},
            content: { type: 'text', body: 'hello' },
            ...over,
        };
    }

    it('draws an address in a plain body as a link', async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        document.body.appendChild(el);
        el.message = row({ content: { type: 'text', body: 'look: https://another.im/app.' } });
        await el.updateComplete;
        const a = el.shadowRoot!.querySelector('.body a.link')!;
        expect(a.getAttribute('href')).toBe('https://another.im/app');
        expect(a.getAttribute('title')).toBe('https://another.im/app');
        expect(el.shadowRoot!.querySelector('.body')!.textContent).toBe('look: https://another.im/app.');
    });

    it('opens the address alone when words follow it on the next line or after a blank, in a plain body and a styled one', async () => {
        const url = 'https://example.com/item/18417745';
        const bodies: Array<Partial<Message>> = [
            { content: { type: 'text', body: `${url}\nну вот ещё` } },
            { content: { type: 'text', body: `${url}\u3164ну\u3164вот\u3164ещё` } },
            {
                content: { type: 'text', body: `${url} *ну* вот ещё` },
                styled: [{ kind: 'plain', runs: [run(`${url} `), run('*', ['bold'], true), run('ну', ['bold']), run('*', ['bold'], true), run(' вот ещё')] }],
            },
            {
                content: { type: 'text', body: `${url}\nну вот ещё` },
                styled: [
                    { kind: 'plain', runs: [run(url)] },
                    { kind: 'plain', runs: [run('ну вот ещё')] },
                ],
            },
        ];
        for (const over of bodies) {
            const el = document.createElement('aim-message-row') as AimMessageRow;
            document.body.appendChild(el);
            el.message = row(over);
            await el.updateComplete;
            const as = [...el.shadowRoot!.querySelectorAll('.body a.link')];
            expect(as.map((a) => [a.getAttribute('href'), a.textContent]), JSON.stringify(over)).toEqual([[url, url]]);
            el.remove();
        }
    });
});

describe('the link guard', () => {
    let remove: (() => void) | null = null;
    afterEach(() => {
        remove?.();
        remove = null;
        document.body.replaceChildren();
    });

    function host(shell: boolean): LinkHost & { open: ReturnType<typeof vi.fn>; onXmpp: ReturnType<typeof vi.fn> } {
        const h = { shell, open: vi.fn(async () => true), onXmpp: vi.fn() };
        remove = installLinkGuard(window, h);
        return h;
    }

    /** An anchor inside a shadow root, as a message row's are. */
    function anchor(href: string, attrs: Record<string, string> = {}): HTMLAnchorElement {
        const outer = document.createElement('div');
        document.body.appendChild(outer);
        const root = outer.attachShadow({ mode: 'open' });
        const a = document.createElement('a');
        a.setAttribute('href', href);
        for (const [k, v] of Object.entries(attrs)) a.setAttribute(k, v);
        a.textContent = href;
        root.appendChild(a);
        return a;
    }

    function click(a: HTMLElement): MouseEvent {
        const e = new MouseEvent('click', { bubbles: true, composed: true, cancelable: true, button: 0 });
        a.dispatchEvent(e);
        return e;
    }

    it('in a shell, sends a web link to the opener and never lets the window navigate', () => {
        const h = host(true);
        const e = click(anchor('https://example.com/a', { target: '_blank', rel: 'noopener noreferrer' }));
        expect(e.defaultPrevented).toBe(true);
        expect(h.open).toHaveBeenCalledWith('https://example.com/a');
        const e2 = click(anchor('mailto:ann@example.com'));
        expect(e2.defaultPrevented).toBe(true);
        expect(h.open).toHaveBeenLastCalledWith('mailto:ann@example.com');
    });

    it('hands an xmpp: link to the app, not to the opener', () => {
        const h = host(true);
        const e = click(anchor('xmpp:room@conference.example.org?join'));
        expect(e.defaultPrevented).toBe(true);
        expect(h.onXmpp).toHaveBeenCalledWith('xmpp:room@conference.example.org?join');
        expect(h.open).not.toHaveBeenCalled();
    });

    it('refuses a javascript: or file: link anywhere: nothing opens, nothing navigates', () => {
        for (const shell of [true, false]) {
            const h = host(shell);
            for (const href of ['javascript:alert(1)', 'file:///etc/passwd']) {
                const e = click(anchor(href));
                expect(e.defaultPrevented).toBe(true);
            }
            expect(h.open).not.toHaveBeenCalled();
            remove!();
            remove = null;
        }
    });

    it('does not follow a link tapped to select a message (the row stops the tap)', () => {
        const h = host(true);
        const a = anchor('https://example.com/');
        a.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
        });
        const e = click(a);
        expect(e.defaultPrevented).toBe(true);
        expect(h.open).not.toHaveBeenCalled();
    });

    it('in a shell, sends window.open of an address to the opener and answers null', () => {
        const h = host(true);
        expect(window.open('https://example.com/w', '_blank')).toBeNull();
        expect(h.open).toHaveBeenCalledWith('https://example.com/w');
        expect(window.open('javascript:alert(1)')).toBeNull();
        expect(h.open).toHaveBeenCalledTimes(1);
    });

    it('in a browser tab, leaves a _blank web link and a mailto link to the browser, and opens the rest in a new tab', () => {
        const blank = anchor('https://example.com/', { target: '_blank' });
        expect(decide(blank, false).what).toBe('native');
        expect(decide(anchor('mailto:ann@example.com'), false).what).toBe('native');
        expect(decide(anchor('https://example.com/'), false).what).toBe('open');
        expect(decide(blank, true).what).toBe('open');
    });

    it('asks before a message’s web link leaves the app, and opens it only on yes', async () => {
        for (const shell of [true, false]) {
            const answers = [false, true];
            const ask = vi.fn(async () => answers.shift()!);
            const h = { shell, open: vi.fn(async () => true), onXmpp: vi.fn(), ask };
            remove = installLinkGuard(window, h);
            const a = anchor('https://example.com/x', { target: '_blank', rel: 'noopener noreferrer', 'data-ask': '' });
            expect(click(a).defaultPrevented).toBe(true);
            await Promise.resolve();
            expect(ask).toHaveBeenCalledWith('https://example.com/x');
            expect(h.open).not.toHaveBeenCalled();
            click(a);
            await new Promise((r) => setTimeout(r, 0));
            expect(h.open).toHaveBeenCalledWith('https://example.com/x');
            // A plain xmpp: link is the app's own: no question.
            click(anchor('xmpp:ann@example.com'));
            expect(ask).toHaveBeenCalledTimes(2);
            expect(h.onXmpp).toHaveBeenCalledWith('xmpp:ann@example.com');
            remove();
            remove = null;
        }
    });

    it('asks before words standing for an xmpp: address open it, naming the address, and opens it only on yes (the audit of 2026-10-27, U7)', async () => {
        const answers = [false, true];
        const ask = vi.fn(async () => answers.shift()!);
        const h = { shell: true, open: vi.fn(async () => true), onXmpp: vi.fn(), ask };
        remove = installLinkGuard(window, h);
        const box = document.createElement('div');
        document.body.appendChild(box);
        render(link('the manual', { href: 'xmpp:pond.example?register', kind: 'xmpp', hidden: true }), box);
        const a = box.querySelector('a')!;
        expect(a.hasAttribute('data-ask')).toBe(true);
        expect(a.title).toBe('xmpp:pond.example?register');
        expect(click(a).defaultPrevented).toBe(true);
        await new Promise((r) => setTimeout(r, 0));
        expect(ask).toHaveBeenCalledWith('xmpp:pond.example?register');
        expect(h.onXmpp).not.toHaveBeenCalled();
        click(a);
        await new Promise((r) => setTimeout(r, 0));
        expect(h.onXmpp).toHaveBeenCalledWith('xmpp:pond.example?register');
        expect(h.open).not.toHaveBeenCalled();

        const confirm = vi.fn(async () => false);
        expect(await askToOpen({ ui: { confirm } } as never, 'xmpp:pond.example?register')).toBe(false);
        expect(confirm).toHaveBeenCalledWith({ title: 'Open link?', text: 'This opens xmpp:pond.example?register in this app.', confirm: 'Open' });
    });

    it('links a mail address without its query, asks before it opens, and names it in the question (the audit of 2026-10-27, U9)', async () => {
        expect(found('mailto:ann@example.com?cc=eve@evil.example&body=hi')).toEqual([]);
        expect(found('mailto:ann@example.com&x=1')).toEqual([]);
        const box = document.createElement('div');
        document.body.appendChild(box);
        render(linkify('write to mailto:ann@example.com now'), box);
        const a = box.querySelector('a')!;
        expect(a.getAttribute('href')).toBe('mailto:ann@example.com');
        expect(a.hasAttribute('data-ask')).toBe(true);
        const ask = vi.fn(async () => false);
        const h = { shell: true, open: vi.fn(async () => true), onXmpp: vi.fn(), ask };
        remove = installLinkGuard(window, h);
        click(a);
        await new Promise((r) => setTimeout(r, 0));
        expect(ask).toHaveBeenCalledWith('mailto:ann@example.com');
        expect(h.open).not.toHaveBeenCalled();
        const confirm = vi.fn(async () => true);
        expect(await askToOpen({ ui: { confirm } } as never, 'mailto:ann@example.com')).toBe(true);
        expect(confirm).toHaveBeenCalledWith({ title: 'Open link?', text: 'This opens mailto:ann@example.com in your mail app.', confirm: 'Open' });
    });

    it('marks a web address in a message as one to ask about, and an xmpp: one not', () => {
        const box = document.createElement('div');
        render(linkify('see https://example.com and xmpp:ann@example.com'), box);
        const [web, xmpp] = box.querySelectorAll('a');
        expect(web!.hasAttribute('data-ask')).toBe(true);
        expect(xmpp!.hasAttribute('data-ask')).toBe(false);
    });

    it('leaves the page’s own downloads and in-page anchors alone', () => {
        expect(decide(anchor('blob:http://localhost/x', { download: 'backup.json' }), true).what).toBe('native');
        expect(decide(anchor('#top'), true).what).toBe('native');
    });
});

describe('platformOpener', () => {
    it('opens through the Android shell when it has openLink', async () => {
        const openLink = vi.fn(() => 'view');
        const open = platformOpener({ tauri: true, android: { openLink } as never, win: { open: vi.fn() } });
        expect(await open('https://example.com/')).toBe(true);
        expect(openLink).toHaveBeenCalledWith('https://example.com/');
    });

    it('opens through the desktop shell’s link_open in Tauri', async () => {
        const invoke = vi.fn(async () => null);
        const open = platformOpener({ tauri: true, android: null, win: { open: vi.fn() } }, async () => invoke);
        expect(await open('https://example.com/a')).toBe(true);
        expect(invoke).toHaveBeenCalledWith('link_open', { url: 'https://example.com/a' });
    });

    it('opens a new tab with no opener in a browser', async () => {
        const win = { open: vi.fn(() => null) };
        const open = platformOpener({ tauri: false, android: null, win });
        expect(await open('https://example.com/')).toBe(true);
        expect(win.open).toHaveBeenCalledWith('https://example.com/', '_blank', 'noopener,noreferrer');
    });

    it('opens nothing for any other scheme', async () => {
        const win = { open: vi.fn() };
        const invoke = vi.fn();
        const open = platformOpener({ tauri: true, android: null, win }, async () => invoke);
        expect(await open('javascript:alert(1)')).toBe(false);
        expect(await open('file:///etc/passwd')).toBe(false);
        expect(invoke).not.toHaveBeenCalled();
        expect(win.open).not.toHaveBeenCalled();
    });
});
