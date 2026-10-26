// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { freshMock, mockRig, type MockRig } from './mock-cov-helpers.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import type { Message } from '../src/protocol/model.js';
import { WAIT } from './timing.js';

/*
 * The mock's stickers (protocol/mock/stickers.ts): the account's packs, the
 * server's catalogue, Mira's pack, a sticker sent and one received, and the
 * faces drawn into the attachments' cache where a canvas and a cache exist.
 */

const acc = ACCOUNT;
const MIRA = 'mira@example.org';
const MIRA_URI = 'xmpp:mira@example.org?pubsub;action=retrieve;node=urn:xmpp:stickers:0;item=MiraPondFriends000000cc';

type Pack = { id: string; name: string; uri: string; held: boolean; stickers: Array<{ id: string; name: string; url: string }> };

let rig: MockRig;
afterEach(async () => {
    await rig.stop();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('packs and the catalogue', () => {
    it('holds Signs, offers three packs from the server, and fetches a pack by its URI', async () => {
        rig = await mockRig();
        const packs = await rig.call<Pack[]>('stickers', 'packs', { acc });
        expect(packs.map((p) => [p.name, p.held])).toEqual([['Signs', true]]);
        expect(packs[0]!.uri).toBe(`xmpp:${acc}?pubsub;action=retrieve;node=urn:xmpp:stickers:0;item=EpRv28DHHzFrE4zd%2BxaNpVb4`);
        const cat = await rig.call<Pack[]>('stickers', 'catalogue', { acc });
        expect(cat.map((p) => [p.name, p.held])).toEqual([
            ['Signs', true],
            ['Ducks', false],
            ['Cats', false],
        ]);
        const mira = await rig.call<Pack>('stickers', 'fetch_pack', { acc, uri: MIRA_URI });
        expect(mira).toMatchObject({ name: 'Pond friends', uri: MIRA_URI, held: false });
        expect(mira.stickers.map((s) => s.name)).toEqual(['\u{1f438}', '\u{1f41f}', '\u{1f422}', '\u{1f99f}']);
        // No canvas to draw on here: a sticker is its URL alone.
        expect(mira.stickers[0]!.url).toBe('https://stickers.mock.another.im/MiraPondFriends000000cc-0.png');
        await expect(rig.refused('stickers', 'fetch_pack', { acc, uri: 'xmpp:x?pubsub;item=nope' })).resolves.toBe('item-not-found');
        await expect(rig.refused('stickers', 'fetch_pack', { acc, uri: 'not a uri' })).resolves.toBe('item-not-found');
    });

    it('imports a pack once, telling of the change each time, and removes it again', async () => {
        rig = await mockRig();
        const cat = await rig.call<Pack[]>('stickers', 'catalogue', { acc });
        const ducks = cat[1]!;
        await expect(rig.call('stickers', 'import_pack', { acc, uri: ducks.uri })).resolves.toBe(ducks.id);
        await expect(rig.call('stickers', 'import_pack', { acc, uri: ducks.uri })).resolves.toBe(ducks.id);
        expect(rig.seen('stickers', 'PacksChanged')).toEqual([{ acc }, { acc }]);
        expect((await rig.call<Pack[]>('stickers', 'packs', { acc })).map((p) => p.name)).toEqual(['Signs', 'Ducks']);
        await expect(rig.refused('stickers', 'import_pack', { acc, uri: 'xmpp:x?item=none' })).resolves.toBe('item-not-found');

        await expect(rig.call('stickers', 'remove_pack', { acc, id: ducks.id })).resolves.toBe('');
        expect((await rig.call<Pack[]>('stickers', 'packs', { acc })).map((p) => p.name)).toEqual(['Signs']);
        expect(rig.seen('stickers', 'PacksChanged')).toHaveLength(3);
        await expect(rig.refused('stickers', 'remove_pack', { acc, id: ducks.id })).resolves.toBe('no such pack');
    });

    it('keeps added stickers in one pack of the account\'s own, named or not', async () => {
        rig = await mockRig();
        const a = await rig.call<string>('stickers', 'add', { acc, url: 'https://x/a.png', name: 'Wave' });
        await rig.after(1);
        const b = await rig.call<string>('stickers', 'add', { acc });
        const mine = (await rig.call<Pack[]>('stickers', 'packs', { acc })).find((p) => p.name === 'My stickers')!;
        expect(mine.stickers).toEqual([
            expect.objectContaining({ id: a, name: 'Wave', url: 'https://x/a.png' }),
            expect.objectContaining({ id: b, name: 'sticker', url: 'https://stickers.mock.another.im/added.png' }),
        ]);
        expect(rig.seen('stickers', 'PacksChanged')).toHaveLength(2);
    });

    it('makes a pack from files, its stickers named by the file name or path, and refuses one with none', async () => {
        rig = await mockRig();
        const id = await rig.call<string>('stickers', 'create_pack', {
            acc,
            name: 'Mine',
            summary: 'Made here',
            files: [{ name: 'Smile' }, { path: '/home/ann/Pictures/grin.webp' }],
        });
        await rig.after(1);
        expect(rig.seen('stickers', 'PacksChanged')).toEqual([{ acc }]);
        const made = (await rig.call<Pack[]>('stickers', 'packs', { acc })).find((p) => p.id === id)!;
        expect(made).toMatchObject({ name: 'Mine', held: true });
        expect(made.stickers.map((s) => s.name)).toEqual(['Smile', 'grin']);
        await expect(rig.refused('stickers', 'create_pack', { acc, name: 'Empty' })).resolves.toBe('create_pack: give -files');
    });
});

describe('sending and receiving', () => {
    it('sends a held sticker into the chat as an encrypted picture naming its pack', async () => {
        rig = await mockRig();
        const signs = (await rig.call<Pack[]>('stickers', 'packs', { acc }))[0]!;
        const room = 'tacky@conference.another.im';
        const ts = await rig.call<number>('stickers', 'send', { acc, jid: `${room}?join`, pack_id: signs.id, sticker_id: signs.stickers[0]!.id });
        const [n] = rig.seen('message', 'New');
        expect(n).toMatchObject({
            acc,
            jid: room,
            message: {
                timestamp: ts,
                is_outgoing: true,
                sticker: true,
                sticker_pack: signs.id,
                sticker_pack_uri: signs.uri,
                encryption: 'omemo',
                content: { type: 'media', caption: '\u{1f44d}', attachments: [expect.objectContaining({ type: 'image', url: signs.stickers[0]!.url })] },
            },
        });
        const history = await rig.call<Message[]>('message', 'history', { acc, chat: room, limit: 200 });
        expect(history.at(-1)!.timestamp).toBe(ts);
        await expect(rig.refused('stickers', 'send', { acc, jid: room, pack_id: signs.id, sticker_id: 'nope' })).resolves.toBe('no such sticker');
        await expect(rig.refused('stickers', 'send', { acc, jid: room, pack_id: 'Ducks0pondRegulars00aaa', sticker_id: 'Ducks0pondRegulars00aaa-0' })).resolves.toBe(
            'no such sticker',
        );
    });

    it('has Mira send her frog on demand, named by her pack\'s URI', async () => {
        rig = await mockRig();
        await rig.call('mock', 'sticker');
        expect(rig.seen('message', 'New')).toEqual([
            {
                acc,
                jid: MIRA,
                message: expect.objectContaining({ is_outgoing: false, nick: 'Mira', sticker: true, sticker_pack_uri: MIRA_URI, content: expect.objectContaining({ caption: '\u{1f438}' }) }),
            },
        ]);
    });

    it('has Mira send it by herself six seconds into a scripted run', async () => {
        rig = await mockRig({ autoScript: true });
        await rig.after(400 + 5999);
        expect(rig.seen('message', 'New').filter((e) => e.jid === MIRA)).toEqual([]);
        await rig.after(1);
        expect(rig.seen('message', 'New').filter((e) => e.jid === MIRA)).toHaveLength(1);
    });
});

/** A 2D context that records what was drawn. */
function fakeContext(log: string[]) {
    const rec = (name: string) => (...a: unknown[]) => log.push(`${name}(${a.map((x) => (typeof x === 'number' ? Math.round(x * 100) / 100 : x)).join(',')})`);
    return {
        set fillStyle(v: string) {
            log.push(`fill=${v}`);
        },
        set strokeStyle(v: string) {
            log.push(`stroke=${v}`);
        },
        lineWidth: 0,
        lineCap: '',
        beginPath: rec('beginPath'),
        arc: rec('arc'),
        fill: rec('fill'),
        moveTo: rec('moveTo'),
        lineTo: rec('lineTo'),
        stroke: rec('stroke'),
    };
}

describe('the faces, drawn where there is a canvas', () => {
    it('draws each sticker once and puts it into the attachments\' cache as a PNG once connected', async () => {
        const log: string[] = [];
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(fakeContext(log) as unknown as RenderingContext);
        vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(`data:image/png;base64,${btoa('PNG!')}`);
        const put = vi.fn(async (_url: string, _res: Response) => undefined);
        const open = vi.fn(async () => ({ put }));
        vi.stubGlobal('caches', { open });

        rig = await mockRig({}, await freshMock());
        await rig.after(400);
        await vi.waitFor(() => expect(put).toHaveBeenCalled(), WAIT);
        expect(open).toHaveBeenCalledWith('anotherim-attachments');
        // 5 + 7 + 6 + 4 faces, each put once.
        await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(22), WAIT);
        const [url, res] = put.mock.calls[0]!;
        expect(url).toBe('https://stickers.mock.another.im/EpRv28DHHzFrE4zd%2BxaNpVb4-0.png');
        expect(res.headers.get('Content-Type')).toBe('image/png');
        expect(new TextDecoder().decode(await res.arrayBuffer())).toBe('PNG!');
        // The four mouths: a smile, a frown, a line and an O.
        expect(log).toContain('arc(48,56,16,0.47,2.67)');
        expect(log).toContain('arc(48,80,16,3.77,5.65)');
        expect(log).toContain('lineTo(62,68)');
        expect(log).toContain('arc(48,66,8,0,6.28)');

        // A pack made later is drawn too, and the change told once its faces are in the cache.
        const drawnBefore = log.filter((l) => l.startsWith('fill=#1b')).length;
        await rig.call('stickers', 'create_pack', { acc, name: 'Mine', files: [{ name: 'One' }] });
        await vi.waitFor(() => expect(rig.seen('stickers', 'PacksChanged')).toHaveLength(1), WAIT);
        expect(log.filter((l) => l.startsWith('fill=#1b')).length).toBe(drawnBefore + 1);
    });

    it('keeps the URL alone when the canvas gives no PNG, and the cache that cannot open stays empty', async () => {
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(fakeContext([]) as unknown as RenderingContext);
        vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:,');
        const open = vi.fn(async () => {
            throw new Error('private window');
        });
        vi.stubGlobal('caches', { open });
        rig = await mockRig({}, await freshMock());
        await rig.after(400);
        // Nothing drawn: nothing to put, so the cache is not even opened.
        expect(open).not.toHaveBeenCalled();
    });

    it('takes a private window\'s refusal to open the cache quietly', async () => {
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(fakeContext([]) as unknown as RenderingContext);
        vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(`data:image/png;base64,${btoa('x')}`);
        const open = vi.fn(async () => {
            throw new Error('private window');
        });
        vi.stubGlobal('caches', { open });
        rig = await mockRig({}, await freshMock());
        await rig.after(400);
        await vi.waitFor(() => expect(open).toHaveBeenCalled(), WAIT);
        await expect(rig.call('stickers', 'packs', { acc })).resolves.toHaveLength(1);
    });

    it('draws nothing when the canvas throws', async () => {
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
            throw new Error('no canvas');
        });
        const open = vi.fn();
        vi.stubGlobal('caches', { open });
        rig = await mockRig({}, await freshMock());
        await rig.after(400);
        expect(open).not.toHaveBeenCalled();
        const packs = await rig.call<Pack[]>('stickers', 'packs', { acc });
        expect(packs[0]!.stickers[0]!.url).toMatch(/^https:\/\/stickers\.mock\.another\.im\//);
    });
});
