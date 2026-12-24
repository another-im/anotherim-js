// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT, AVATARS } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { accountSettings } from '../src/state/account-settings.js';
import { ProfileSetup } from '../src/state/profile-setup.js';
import { fieldsOf, vcardProfiles } from '../src/state/vcard-profiles.js';
import { WAIT } from './timing.js';

/*
 * The tester, on 0.7.17 (Android): "You set an avatar, all fine, then you
 * change the name -- the avatar is gone." The UI keys our own picture by
 * `avatar <Update>` alone; these walk every way a phone changes the name
 * after a picture was set (the account page's nickname, the sign-in profile
 * sheet listed and unlisted, My profile's editor) over the mock and check
 * the picture stays in the store the header, the account rows and the
 * profile card draw from. The mock answers as a server that keeps the
 * picture; whether the real one does is libtacky's
 * tests/integration/test_avatar.tcl (avatar-int-kept-after-*).
 */

const PNG = { data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', width: 1, height: 1 };

async function withAvatar() {
    // The mock's pictures outlive a store: start from none of ours.
    delete AVATARS[ACCOUNT];
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    // The first ask places the visible mark, as the header does.
    store.avatars.src(ACCOUNT, ACCOUNT);
    const settings = accountSettings(store, ACCOUNT);
    settings.publishAvatar(PNG);
    await vi.waitFor(() => expect(store.avatars.src(ACCOUNT, ACCOUNT)).toMatch(/^data:image\/png;base64,/), WAIT);
    await vi.waitFor(() => expect(settings.avatarBusy).toBe(false), WAIT);
    const hash = store.avatars.hashFor(ACCOUNT, ACCOUNT);
    expect(hash).not.toBe('');
    return { backend, store, settings, hash };
}

/** Let every event the name change set off arrive, then the picture must be the one set. */
async function stillThere(store: Store, hash: string) {
    await new Promise((r) => setTimeout(r, 80));
    expect(store.avatars.hashFor(ACCOUNT, ACCOUNT)).toBe(hash);
    expect(store.avatars.src(ACCOUNT, ACCOUNT)).toMatch(/^data:image\/png;base64,/);
}

describe('our picture after the name changes', () => {
    it('stays after the account page saves a new nickname (nick set)', async () => {
        const { store, settings, hash } = await withAvatar();
        settings.save(settings.password, 'Romeo M.');
        await vi.waitFor(() => expect(settings.nick).toBe('Romeo M.'), WAIT);
        await stillThere(store, hash);
    });

    it('stays after the profile sheet publishes a listed name (vcard set_name, nick publish)', async () => {
        const { store, hash } = await withAvatar();
        const sheet = new ProfileSetup(store, async () => '');
        await sheet.begin(ACCOUNT, { display_name: 'Romeo Montague', given_name: 'Romeo', family_name: 'Montague' });
        sheet.listed = true;
        sheet.save();
        await vi.waitFor(() => expect(sheet.busy).toBe(false), WAIT);
        expect(sheet.error).toBe('');
        await stillThere(store, hash);
    });

    it('stays after the profile sheet publishes unlisted (vcard clear_name, nick publish)', async () => {
        const { store, hash } = await withAvatar();
        const sheet = new ProfileSetup(store, async () => '');
        await sheet.begin(ACCOUNT, { display_name: 'Romeo', given_name: '', family_name: '' });
        sheet.listed = false;
        sheet.save();
        await vi.waitFor(() => expect(sheet.busy).toBe(false), WAIT);
        await stillThere(store, hash);
    });

    it('stays after My profile saves a new name (vcard set)', async () => {
        const { store, hash } = await withAvatar();
        const profiles = vcardProfiles(store);
        profiles.ensure(ACCOUNT, ACCOUNT);
        await vi.waitFor(() => expect(profiles.get(ACCOUNT, ACCOUNT)).not.toBeNull(), WAIT);
        const fields = fieldsOf(profiles.get(ACCOUNT, ACCOUNT)!);
        const saved = await profiles.save(ACCOUNT, { ...fields, fn: 'Romeo Montague', nickname: 'Romeo' }, 'contacts');
        expect(profiles.error).toBe('');
        expect(saved).toBe(true);
        await stillThere(store, hash);
    });
});
