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
