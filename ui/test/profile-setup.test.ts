import { describe, expect, it } from 'vitest';
import { Store } from '../src/state/store.js';
import { ProfileSetup } from '../src/state/profile-setup.js';
import type { SsoProfile } from '../src/state/sso.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'k7v2m9q4x1zp@another.im';
const MARI: SsoProfile = {
    display_name: 'Mari Maasikas',
    given_name: 'Mari',
    family_name: 'Maasikas',
    photo: { type: 'image/jpeg', data: '/9j/4AAQ' },
};

/** What the canvas would make of the broker's JPEG, recorded. */
const pngOf: Array<[string, string]> = [];

async function setup() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    pngOf.length = 0;
    const profile = new ProfileSetup(store, async (data, type) => {
        pngOf.push([data, type]);
        return 'iVBORpng';
    }, undefined, async () => true);
    const offered: string[] = [];
    profile.onOffered((acc) => offered.push(acc));
    return { transport, profile, offered };
}

/** `begin` answered: never asked before, and a vCard as given. */
async function begun(vcard: Record<string, unknown> = { fetched: true, fn: '' }, answered = '') {
    const s = await setup();
    const going = s.profile.begin(ACC, MARI);
    expect(s.transport.calls('setting', 'get').map(([a]) => a)).toEqual([{ acc: ACC, key: 'profile_answered' }]);
    expect(s.transport.calls('vcard', 'get').map(([a]) => a)).toEqual([{ acc: ACC }]);
    s.transport.answer('setting', 'get', answered);
    s.transport.answer('vcard', 'get', vcard as never);
    await going;
    s.transport.sent = [];
    return s;
}

describe('ProfileSetup', () => {
    it('loads what the broker said, the picture marked as the broker’s', async () => {
        const { profile } = await begun();
        expect(profile.displayName).toBe('Mari Maasikas');
        expect(profile.givenName).toBe('Mari');
        expect(profile.familyName).toBe('Maasikas');
        expect(profile.hasPhoto).toBe(true);
        expect(profile.photoOrigin).toBe('broker');
        expect(profile.photoSource).toBe('data:image/jpeg;base64,/9j/4AAQ');
    });

    it('makes a name of the claims when the broker sent none', async () => {
        const { profile } = await setup();
        profile.loadProfile({ display_name: '', given_name: 'Mari', family_name: 'Maasikas' });
        expect(profile.displayName).toBe('Mari Maasikas');
        expect(profile.hasPhoto).toBe(false);
        expect(profile.photoOrigin).toBe('');
    });

    it('is offered once per account: not when the account answered before', async () => {
        const fresh = await begun();
        expect(fresh.offered).toEqual([ACC]);
        const again = await begun({ fetched: true, fn: '' }, '1');
        expect(again.offered).toEqual([]);
    });

    it('starts unlisted, or listed when the published vCard carries a name', async () => {
        expect((await begun({ fetched: true, fn: '' })).profile.listed).toBe(false);
        expect((await begun({ fetched: true, fn: 'Mari Maasikas' })).profile.listed).toBe(true);
        // A vCard that could not be fetched says nothing either way.
        expect((await begun({ fetched: false, fn: 'x' })).profile.listed).toBe(false);
    });

    it('is still offered when neither question could be answered', async () => {
        const s = await setup();
        const going = s.profile.begin(ACC, MARI);
        s.transport.fail('setting', 'get', 'no');
        s.transport.fail('vcard', 'get', 'not connected');
        await going;
        expect(s.offered).toEqual([ACC]);
    });

    it('publishes a listed name, the nick and the broker’s picture with a PNG beside it, frame for frame', async () => {
        const { profile, transport } = await begun();
        profile.listed = true;
        profile.save();
        expect(profile.busy).toBe(true);
        await flush();
        // The JPEG as it came, and the PNG XEP-0084 (and so tacky) wants with it.
        expect(pngOf).toEqual([['/9j/4AAQ', 'image/jpeg']]);
        expect(transport.sent.map(([m, n, a]) => [m, n, a])).toEqual([
            ['vcard', 'set_name', { acc: ACC, fn: 'Mari Maasikas', given: 'Mari', family: 'Maasikas', nickname: 'Mari Maasikas' }],
            ['nick', 'publish', { acc: ACC, nick: 'Mari Maasikas' }],
            ['avatar', 'publish', { acc: ACC, data: '/9j/4AAQ', type: 'image/jpeg', png: 'iVBORpng' }],
        ]);
        // All three are requests; the screen is done when all have answered.
        transport.answer('vcard', 'set_name', {});
        transport.answer('nick', 'publish', null);
        await flush();
        expect(profile.done).toBe(false);
        transport.answer('avatar', 'publish', null);
        await flush();
        expect(profile.done).toBe(true);
        expect(profile.busy).toBe(false);
        expect(transport.calls('setting', 'set')).toEqual([[{ acc: ACC, key: 'profile_answered', value: '1' }, undefined]]);
    });

    it('clears the vCard name when unlisted, and sends no picture when there is none', async () => {
        const { profile, transport } = await begun();
        profile.dropPhoto();
        profile.displayName = '  Mari  ';
        profile.save();
        expect(transport.sent.map(([m, n, a]) => [m, n, a])).toEqual([
            ['vcard', 'clear_name', { acc: ACC }],
            ['nick', 'publish', { acc: ACC, nick: 'Mari' }],
        ]);
    });

    it('sends only the clear when there is no name and no picture', async () => {
        const { profile, transport } = await begun();
        profile.dropPhoto();
        profile.displayName = '';
        profile.listed = true;
        profile.save();
        expect(transport.sent.map(([m, n, a]) => [m, n, a])).toEqual([['vcard', 'clear_name', { acc: ACC }]]);
    });

    it('publishes a picked picture as PNG', async () => {
        const { profile, transport } = await begun();
        profile.pickPhoto({ data: 'iVBORw0K' });
        expect(profile.photoOrigin).toBe('picked');
        profile.save();
        await flush();
        expect(transport.calls('avatar', 'publish')[0]![0]).toEqual({ acc: ACC, data: 'iVBORw0K', type: 'image/png' });
        // A PNG already: nothing to convert.
        expect(pngOf).toEqual([]);
    });

    it('makes a broker picture over 72 KiB fit before it is published, its PNG made of the fitted one', async () => {
        const { transport, backend } = await fakeBackend();
        const big = btoa('x'.repeat(80_000));
        const fitted: Array<[string, string]> = [];
        const profile = new ProfileSetup(
            new Store(backend),
            async (data, type) => `png-of-${data}-${type}`,
            async (data, type) => {
                fitted.push([data, type]);
                return { data: 'c21hbGw=', type: 'image/jpeg' };
            },
            async () => true,
        );
        const going = profile.begin(ACC, { ...MARI, photo: { type: 'image/jpeg', data: big } });
        transport.answer('setting', 'get', '');
        transport.answer('vcard', 'get', { fetched: true, fn: '' } as never);
        await going;
        profile.save();
        await flush();
        expect(fitted).toEqual([[big, 'image/jpeg']]);
        expect(transport.calls('avatar', 'publish')[0]![0]).toEqual({
            acc: ACC,
            data: 'c21hbGw=',
            type: 'image/jpeg',
            png: 'png-of-c21hbGw=-image/jpeg',
        });
    });

    it('shows libtacky’s refusal of a picture too large', async () => {
        const { profile, transport } = await begun();
        profile.save();
        await flush();
        transport.answer('vcard', 'clear_name', {});
        transport.answer('nick', 'publish', null);
        transport.fail('avatar', 'publish', 'avatar publish: the image/png is 80000 bytes, over the 72 KiB an avatar may have; scale or compress it first');
        await flush();
        expect(profile.done).toBe(false);
        expect(profile.error).toContain('over the 72 KiB an avatar may have');
    });

    it('publishes no picture and says why when the broker’s cannot be made a PNG', async () => {
        const { transport, backend } = await fakeBackend();
        const profile = new ProfileSetup(new Store(backend), () => Promise.reject(new Error('Unsupported image format')), undefined, async () => true);
        profile.loadProfile(MARI);
        const going = profile.begin(ACC, MARI);
        transport.answer('setting', 'get', '');
        transport.answer('vcard', 'get', { fetched: true, fn: '' } as never);
        await going;
        profile.save();
        transport.answer('vcard', 'clear_name', {});
        transport.answer('nick', 'publish', null);
        await flush();
        expect(transport.calls('avatar', 'publish')).toEqual([]);
        expect(profile.done).toBe(false);
        expect(profile.error).toBe('Unsupported image format');
    });

    it('keeps the sheet open with the error when a write fails, and records nothing', async () => {
        const { profile, transport } = await begun();
        profile.save();
        await flush();
        transport.answer('vcard', 'clear_name', {});
        transport.fail('nick', 'publish', 'not connected');
        transport.answer('avatar', 'publish', null);
        await flush();
        expect(profile.done).toBe(false);
        expect(profile.error).toBe('not connected');
        expect(transport.calls('setting', 'set')).toEqual([]);
    });

    it('says so when there is no account to save for', async () => {
        const { profile, transport } = await setup();
        profile.save();
        expect(profile.error).toBe('Not connected.');
        expect(transport.sent).toEqual([]);
    });
});
