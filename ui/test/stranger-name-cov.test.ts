import { describe, expect, it } from 'vitest';
import type { Store } from '../src/state/store.js';
import { askContactName } from '../src/state/contact-name.js';
import { strangerAddress } from '../src/state/stranger-name.js';

/*
 * A carried name's address, and the add-contact dialog's, where the
 * gateways cannot be asked (a store with no features yet): the plain bare
 * address stands, rather than nothing.
 */

/** A store whose features cannot be made, and whose prompt answers `answer`. */
function bareStore(answer: string | null) {
    const asked: Array<Record<string, unknown>> = [];
    const store = {
        feature() {
            throw new Error('no backend');
        },
        ui: {
            prompt: async (o: Record<string, unknown>) => (asked.push(o), answer),
        },
    } as unknown as Store;
    return { store, asked };
}

describe('names and addresses without gateways to ask', () => {
    it("puts the bare address beside a carried name", () => {
        const { store } = bareStore(null);
        expect(strangerAddress(store, 'ann@x', { jid: 'Eve@Evil.example/phone', name: 'Alice', name_source: 'carried' } as never)).toBe('eve@evil.example');
        // Without a store at all, the same.
        expect(strangerAddress(null, 'ann@x', { jid: 'eve@evil.example', name: 'Alice', name_source: 'carried' } as never)).toBe('eve@evil.example');
    });

    it('asks for the name with the bare address under it, and gives what was confirmed', async () => {
        const { store, asked } = bareStore('  Evie ');
        expect(await askContactName(store, { acc: 'ann@x', jid: 'eve@evil.example', name: 'Alice' })).toBe('Evie');
        expect(asked[0]).toMatchObject({ title: 'Add contact', value: 'Alice', address: 'eve@evil.example' });
        const cancelled = bareStore(null);
        expect(await askContactName(cancelled.store, { acc: 'ann@x', jid: 'eve@evil.example', name: 'Alice' })).toBeNull();
    });
});
