import { describe, expect, it } from 'vitest';
import { Store } from '../src/state/store.js';
import { profileVisibility, visibilityNote, visibilityOptions } from '../src/state/profile-visibility.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * Who sees our profile (libtacky 1.2.1's `vcard visibility` and
 * `vcard set_visibility`): read, sent at once, a refusal undone with its
 * reason, and our own card read again after a change.
 */

const ACC = 'ann@another.im';

async function setup() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    return { transport, store, vis: profileVisibility(store, ACC) };
}

describe('ProfileVisibility', () => {
    it('reads the level, ignoring an answer that is none of the three', async () => {
        const { transport, vis } = await setup();
        expect(vis.level).toBe('');
        const going = vis.read();
        expect(transport.calls('vcard', 'visibility').map(([a]) => a)).toEqual([{ acc: ACC }]);
        transport.answer('vcard', 'visibility', 'basic');
        await going;
        expect(vis.level).toBe('basic');
        const again = vis.read();
        transport.answer('vcard', 'visibility', 'friends');
        await again;
        expect(vis.level).toBe('basic');
        // Offline: what was shown stays.
        const failed = vis.read();
        transport.fail('vcard', 'visibility', 'not connected');
        await failed;
        expect([vis.level, vis.error]).toEqual(['basic', '']);
    });

    it('sends a choice at once, shows it while it goes, and reads our card again', async () => {
        const { transport, vis } = await setup();
        const going = vis.set('public');
        expect([vis.level, vis.busy]).toEqual(['public', true]);
        expect(transport.calls('vcard', 'set_visibility').map(([a]) => a)).toEqual([{ acc: ACC, level: 'public' }]);
        // A second pick while the first goes is not sent.
        expect(await vis.set('contacts')).toBe(false);
        expect(transport.calls('vcard', 'set_visibility')).toHaveLength(1);
        transport.answer('vcard', 'set_visibility', '');
        expect(await going).toBe(true);
        await flush();
        expect([vis.level, vis.busy, vis.error]).toEqual(['public', false, '']);
        expect(transport.calls('vcard', 'get').map(([a]) => a)).toContainEqual(expect.objectContaining({ acc: ACC, jid: ACC }));
        // The same level again sends nothing.
        expect(await vis.set('public')).toBe(false);
        expect(transport.calls('vcard', 'set_visibility')).toHaveLength(1);
    });

    it('goes back to what it was with the reason when refused', async () => {
        const { transport, vis } = await setup();
        const r = vis.read();
        transport.answer('vcard', 'visibility', 'contacts');
        await r;
        const going = vis.set('basic');
        transport.fail('vcard', 'set_visibility', 'The server offers no PEP service');
        expect(await going).toBe(false);
        expect([vis.level, vis.busy, vis.error]).toEqual(['contacts', false, 'The server offers no PEP service']);
    });

    it('names the three choices and says what each means', () => {
        expect(visibilityOptions().map((o) => [o.value, o.label])).toEqual([
            ['contacts', 'Contacts only'],
            ['basic', 'Picture and nickname public'],
            ['public', 'Everyone'],
        ]);
        expect(visibilityNote('')).toBe('');
        expect(visibilityNote('contacts')).toContain('Only your contacts');
        expect(visibilityNote('basic')).toContain('picture and nickname');
        expect(visibilityNote('public')).toContain('picture, nickname and profile');
    });
});
