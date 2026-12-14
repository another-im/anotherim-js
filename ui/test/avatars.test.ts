// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { TackyApi } from '../src/protocol/api.js';
import { Avatars, sniff } from '../src/state/avatars.js';
import { AimAvatar, useAvatars } from '../src/views/avatar.js';
import { fakeBackend, flush } from './fake-transport.js';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==';

async function setup() {
    const { transport, backend } = await fakeBackend();
    const avatars = new Avatars(backend, new TackyApi(backend));
    return { transport, avatars };
}

describe('Avatars', () => {
    it('marks a JID visible on its first read, once, and without ?join', async () => {
        const { transport, avatars } = await setup();
        expect(avatars.src('a@x', 'room@conf.x?join')).toBe('');
        avatars.src('a@x', 'room@conf.x');
        expect(transport.calls('avatar', 'visible').map((c) => c[0])).toEqual([{ acc: 'a@x', jid: 'room@conf.x' }]);
    });

    it('fetches the bytes an <Update> names and hands back a data URL', async () => {
        const { transport, avatars } = await setup();
        let changes = 0;
        avatars.subscribe(() => changes++);
        avatars.src('a@x', 'b@x');
        transport.event('avatar', 'Update', { acc: 'a@x', jid: 'b@x', hash: 'h1' });
        expect(transport.calls('avatar', 'data')[0]?.[0]).toEqual({ acc: 'a@x', hash: 'h1' });
        transport.answer('avatar', 'data', PNG);
        await flush();
        expect(avatars.src('a@x', 'b@x')).toBe(`data:image/png;base64,${PNG}`);
        expect(changes).toBe(2);
    });

    it('asks for one hash once, however many JIDs share it', async () => {
        const { transport } = await setup();
        transport.event('avatar', 'Update', { acc: 'a@x', jid: 'b@x', hash: 'same' });
        transport.event('avatar', 'Update', { acc: 'a@x', jid: 'c@x', hash: 'same' });
        expect(transport.calls('avatar', 'data')).toHaveLength(1);
    });

    it('drops the picture on an empty hash', async () => {
        const { transport, avatars } = await setup();
        transport.event('avatar', 'Update', { acc: 'a@x', jid: 'b@x', hash: 'h1' });
        transport.answer('avatar', 'data', PNG);
        await flush();
        transport.event('avatar', 'Update', { acc: 'a@x', jid: 'b@x', hash: '' });
        expect(avatars.src('a@x', 'b@x')).toBe('');
    });

    it('does not cache a failed fetch, so the next <Update> tries again', async () => {
        const { transport, avatars } = await setup();
        transport.event('avatar', 'Update', { acc: 'a@x', jid: 'b@x', hash: 'h1' });
        transport.fail('avatar', 'data', 'gone');
        await flush();
        expect(avatars.src('a@x', 'b@x')).toBe('');
        transport.event('avatar', 'Update', { acc: 'a@x', jid: 'b@x', hash: 'h1' });
        expect(transport.calls('avatar', 'data')).toHaveLength(2);
    });

    it('keeps accounts apart', async () => {
        const { transport, avatars } = await setup();
        transport.event('avatar', 'Update', { acc: 'a@x', jid: 'b@x', hash: 'h1' });
        transport.answer('avatar', 'data', PNG);
        await flush();
        expect(avatars.src('other@x', 'b@x')).toBe('');
    });
    it('tells its listeners which JIDs a change touched: the one an <Update> names, every one showing the hash that arrived', async () => {
        const { transport, avatars } = await setup();
        const heard: Array<((acc: string, jid: string) => boolean) | undefined> = [];
        avatars.subscribe((changed) => heard.push(changed));
        transport.event('avatar', 'Update', { acc: 'a@x', jid: 'b@x', hash: 'same' });
        transport.event('avatar', 'Update', { acc: 'a@x', jid: 'room@conf.x?join', hash: 'same' });
        const [b, room] = heard;
        expect(b!('a@x', 'b@x')).toBe(true);
        expect(b!('a@x', 'c@x')).toBe(false);
        expect(b!('z@x', 'b@x')).toBe(false);
        expect(room!('a@x', 'room@conf.x')).toBe(true);
        transport.answer('avatar', 'data', PNG);
        await flush();
        const fetched = heard[2]!;
        expect(fetched('a@x', 'b@x')).toBe(true);
        expect(fetched('a@x', 'room@conf.x?join')).toBe(true);
        expect(fetched('a@x', 'c@x')).toBe(false);
    });
});

describe('sniff', () => {
    it('reads the type off the first bytes, since tacky sends none', () => {
        expect(sniff(PNG)).toBe('image/png');
        expect(sniff(btoa('\xff\xd8\xff\xe0'))).toBe('image/jpeg');
        expect(sniff(btoa('GIF89a'))).toBe('image/gif');
        expect(sniff(btoa('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
        expect(sniff(btoa('<svg xmlns='))).toBe('image/svg+xml');
    });
});

describe('<aim-avatar>', () => {
    it('draws the initial, then the picture once the source has one, with no initial behind it', async () => {
        let url = '';
        const listeners = new Set<() => void>();
        useAvatars({ src: () => url, subscribe: (fn) => (listeners.add(fn), () => listeners.delete(fn)) });
        const el = document.createElement('aim-avatar') as AimAvatar;
        el.acc = 'a@x';
        el.jid = 'b@x';
        el.name = 'Bea';
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.shadowRoot!.textContent).toContain('B');
        expect(el.shadowRoot!.querySelector('img')).toBeNull();

        url = `data:image/png;base64,${PNG}`;
        for (const fn of listeners) fn();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('img')?.getAttribute('src')).toBe(url);
        expect(el.shadowRoot!.querySelector('.shape--picture')).not.toBeNull();
        expect(el.shadowRoot!.textContent?.trim()).toBe('');
        useAvatars(null);
        el.remove();
    });

    it("draws a person's two words as \"A.K.\" and a room's as \"B C\", the first letter kept for a small face (the owner, 2026-12-14)", async () => {
        const draw = async (name: string, room: boolean) => {
            const el = document.createElement('aim-avatar') as AimAvatar;
            el.jid = `${name.replace(/\s+/g, '').toLowerCase()}@x`;
            el.name = name;
            el.room = room;
            document.body.appendChild(el);
            await el.updateComplete;
            const shape = el.shadowRoot!.querySelector<HTMLElement>('.shape')!;
            const out = { cls: shape.className.split(/\s+/).filter(Boolean).sort().join(' '), full: shape.querySelector('.ini--full')?.textContent ?? '', one: shape.querySelector('.ini--one')?.textContent ?? shape.textContent!.trim() };
            el.remove();
            return out;
        };
        expect(await draw('Ann Kask', false)).toEqual({ cls: 'shape shape--letters shape--two', full: 'A.K.', one: 'A' });
        expect(await draw('Book club', true)).toEqual({ cls: 'shape shape--letters shape--two', full: 'B C', one: 'B' });
        expect(await draw('tlasol', false)).toEqual({ cls: 'shape shape--letters', full: '', one: 'T' });
    });

    it('repaints only the avatars of the JIDs a change names, and all of them for a change that names none', async () => {
        const listeners = new Set<(changed?: (acc: string, jid: string) => boolean) => void>();
        useAvatars({ src: () => '', subscribe: (fn) => (listeners.add(fn), () => listeners.delete(fn)) });
        const make = (jid: string) => {
            const el = document.createElement('aim-avatar') as AimAvatar;
            el.acc = 'a@x';
            el.jid = jid;
            document.body.appendChild(el);
            return el;
        };
        const b = make('b@x');
        const c = make('c@x');
        await Promise.all([b.updateComplete, c.updateComplete]);
        let drawn: string[] = [];
        for (const el of [b, c]) {
            const update = el['update'].bind(el);
            (el as unknown as { update: (ch: unknown) => void }).update = (ch) => (drawn.push(el.jid), update(ch as never));
        }
        for (const fn of listeners) fn((acc, jid) => acc === 'a@x' && jid === 'b@x');
        await Promise.all([b.updateComplete, c.updateComplete]);
        expect(drawn).toEqual(['b@x']);
        drawn = [];
        for (const fn of listeners) fn();
        await Promise.all([b.updateComplete, c.updateComplete]);
        expect(drawn.sort()).toEqual(['b@x', 'c@x']);
        useAvatars(null);
        b.remove();
        c.remove();
    });

    it("draws an occupant's initial from the nick when it has no name, never the room's (#43)", async () => {
        const el = document.createElement('aim-avatar') as AimAvatar;
        el.jid = 'team@conference.x/wusspuss';
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.shadowRoot!.textContent?.trim()).toBe('W');
        expect(el.shadowRoot!.querySelector('.shape')!.getAttribute('aria-label')).toBe('wusspuss');
        // Our own face looked up under the account, in a room: the nick names it.
        el.jid = 'ann@another.im';
        el.nick = 'zed';
        await el.updateComplete;
        expect(el.shadowRoot!.textContent?.trim()).toBe('Z');
        el.remove();
    });

    it('looks nothing up without an account', async () => {
        const asked: string[] = [];
        useAvatars({ src: (_a, j) => (asked.push(j), ''), subscribe: () => () => {} });
        const el = document.createElement('aim-avatar') as AimAvatar;
        el.jid = 'b@x';
        document.body.appendChild(el);
        await el.updateComplete;
        expect(asked).toEqual([]);
        useAvatars(null);
        el.remove();
    });
});

describe('Avatars with "Show profile styles" off', () => {
    it("draws no one's picture but our own and asks for none; on again, they are asked for afresh", async () => {
        const { transport, avatars } = await setup();
        let redraws = 0;
        avatars.subscribe(() => redraws++);
        avatars.src('a@x', 'b@x');
        transport.event('avatar', 'Update', { acc: 'a@x', jid: 'b@x', hash: 'hb' });
        transport.answer('avatar', 'data', PNG);
        await flush();
        expect(avatars.src('a@x', 'b@x')).not.toBe('');
        const before = redraws;
        avatars.setDecor(false);
        expect(redraws).toBe(before + 1);
        expect(avatars.src('a@x', 'b@x')).toBe('');
        expect(avatars.src('a@x', 'c@x')).toBe('');
        expect(avatars.src('a@x', 'room@conf.x/nick')).toBe('');
        // Our own is kept.
        avatars.src('A@x', 'a@x');
        const marked = transport.calls('avatar', 'visible').map((c) => (c[0] as { jid: string }).jid);
        expect(marked).toEqual(['b@x', 'a@x']);
        avatars.setDecor(true);
        avatars.src('a@x', 'c@x');
        avatars.src('a@x', 'b@x');
        expect(transport.calls('avatar', 'visible').map((c) => (c[0] as { jid: string }).jid)).toEqual(['b@x', 'a@x', 'c@x', 'b@x']);
    });
});
