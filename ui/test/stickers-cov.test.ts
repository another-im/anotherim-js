import { describe, expect, it } from 'vitest';
import type { StickerPack } from '../src/protocol/generated/api.js';
import { STICKER_RECENTS, stickers } from '../src/state/stickers.js';
import { seededStore } from './seeded-store.js';
import { flush } from './fake-transport.js';

/*
 * The sticker packs when the backend says no: a list or catalogue that
 * cannot be read shows its reason and no packs, a list read again after a
 * reconnect or a removal, a recents setting that is not JSON, and a pack
 * grown whose list then cannot be read again.
 */

const ACC = 'ann@another.im';
const PACK: StickerPack = { id: 'mine', name: 'Mine', stickers: [{ id: 's1', hash: 'h', mime: 'image/png', name: 'a', url: 'https://x/a.png' }] };

async function world() {
    const w = await seededStore({ [ACC]: [] });
    return { ...w, s: stickers(w.store) };
}

describe('the packs when the backend says no', () => {
    it('shows why the list could not be read, with no packs, and reads it again once it can', async () => {
        const { transport, s } = await world();
        expect(s.packs(ACC)).toEqual([]);
        transport.fail('stickers', 'packs', 'item-not-found');
        await flush();
        expect(s.packs(ACC)).toEqual([]);
        expect(s.error(ACC)).toBe('item-not-found');
        // Back online: the list read again, the error gone.
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        expect(transport.calls('stickers', 'packs')).toHaveLength(2);
        transport.answer('stickers', 'packs', [PACK] as never);
        await flush();
        expect(s.packs(ACC).map((p) => p.id)).toEqual(['mine']);
        expect(s.error(ACC)).toBe('');
    });

    it('does not read the list on a reconnect of an account never shown', async () => {
        const { transport } = await world();
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        expect(transport.calls('stickers', 'packs')).toEqual([]);
    });

    it('shows why the catalogue could not be read, as an empty one', async () => {
        const { transport, s } = await world();
        expect(s.catalogue(ACC)).toBeNull();
        expect(s.catalogueLoading(ACC)).toBe(true);
        transport.fail('stickers', 'catalogue', 'service-unavailable');
        await flush();
        expect(s.catalogue(ACC)).toEqual([]);
        expect(s.catalogueError(ACC)).toBe('service-unavailable');
        expect(s.catalogueLoading(ACC)).toBe(false);
    });

    it('reads the list again after a pack is removed', async () => {
        const { transport, s } = await world();
        const p = s.removePack(ACC, 'cats');
        expect(transport.calls('stickers', 'remove_pack').map(([a]) => a)).toEqual([{ acc: ACC, id: 'cats' }]);
        transport.answer('stickers', 'remove_pack', true);
        await p;
        expect(transport.calls('stickers', 'packs').map(([a]) => a)).toEqual([{ acc: ACC }]);
    });

    it('takes a recents setting that is not JSON as none', async () => {
        const { transport, store, s } = await world();
        store.settings.set(`${STICKER_RECENTS}.${ACC}`, '{oops');
        s.packs(ACC);
        transport.answer('stickers', 'packs', [PACK] as never);
        await flush();
        expect(s.recents(ACC)).toEqual([]);
        store.settings.set(`${STICKER_RECENTS}.${ACC}`, '["s1"]');
        expect(s.recents(ACC).map((r) => r.sticker.id)).toEqual(['s1']);
    });

    it('answers the pack as last known when the list cannot be read after growing it', async () => {
        const { transport, s } = await world();
        const dropped: string[] = [];
        (transport as unknown as { files: unknown }).files = {
            put: async (name: string) => `/tmp/${name}`,
            drop: async (p: string) => void dropped.push(p),
        };
        s.packs(ACC);
        transport.answer('stickers', 'packs', [PACK] as never);
        await flush();
        const grown = s.addFiles(ACC, 'mine', [new File(['x'], 'b.png')]);
        for (let i = 0; i < 20 && !transport.calls('stickers', 'add_files').length; i++) await flush();
        transport.answer('stickers', 'add_files', { pack_id: '' } as never);
        for (let i = 0; i < 20 && transport.calls('stickers', 'packs').length < 2; i++) await flush();
        transport.fail('stickers', 'packs', 'timeout');
        expect((await grown)?.id).toBe('mine');
        expect(dropped).toEqual(['/tmp/b.png']);
    });
});
