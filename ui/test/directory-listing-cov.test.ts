import { describe, expect, it } from 'vitest';
import { DirectoryListing, listingKey } from '../src/state/directory-listing.js';
import { seededStore } from './seeded-store.js';
import { flush } from './fake-transport.js';

/*
 * My profile's directory listing: a kept listing that is not JSON reads as
 * nothing published, and a field changed while listed is published again.
 */

const ACC = 'toomas@another.im';

describe('the directory listing, the rest', () => {
    it('reads a kept listing that is not JSON as nothing published, and is loaded once read', async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        const d = new DirectoryListing(store, ACC);
        expect(d.loaded).toBe(false);
        const [args, token] = transport.calls('setting', 'get').find(([a]) => a.key === listingKey(ACC))!;
        expect(args.key).toBe(listingKey(ACC));
        transport.deliver(['result', token!, '{not json']);
        await flush();
        expect(d.loaded).toBe(true);
        expect(d.listing).toEqual({ phone: '', code: '', listed: false });
    });

    it('publishes the listing again when a field changes while listed, and says when there is no directory', async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        const d = new DirectoryListing(store, ACC);
        store.settings.set(listingKey(ACC), JSON.stringify({ phone: '', code: '', listed: true }));
        expect(d.listing.listed).toBe(true);
        transport.sent = [];
        const p = d.setField('code', ' 38001010000 ');
        expect(d.busy).toBe(true);
        expect(transport.calls('search', 'services').map(([a]) => a)).toEqual([{ acc: ACC }]);
        transport.answer('search', 'services', []);
        await p;
        expect(d.busy).toBe(false);
        expect(d.error).toBe('This server has no people directory.');
        // Refused: the field stays as it was published.
        expect(d.listing.code).toBe('');
    });
});
