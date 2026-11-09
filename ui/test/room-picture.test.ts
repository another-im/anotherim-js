// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import type { Occupant } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { roomPicture } from '../src/state/room-picture.js';
import type { AimMucDetails } from '../src/views/muc-details.js';
import '../src/views/muc-details.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The room's picture (XEP-0486, B2 item 12): its owner sets, changes and
 * removes it from Room details with `muc set_avatar`, the picture made as
 * the account's own is (a 128 PNG); a member is offered none of it; a
 * refusal is shown in the room's words.
 */

const ACC = 'ann@another.im';
const ROOM = 'tacky@conference.another.im';
const NONE = { kick: false, ban: false, make_moderator: false, grant_voice: false, revoke_voice: false, grant_membership: false, revoke_membership: false };

function occ(nick: string, over: Partial<Occupant> = {}): Occupant {
    return { nick, role: 'participant', affiliation: 'none', show: '', status: '', caps: { ...NONE }, ...over };
}

afterEach(() => {
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

/** A canvas that encodes every picture as the PNG "UE5H". */
function canvas() {
    vi.stubGlobal('createImageBitmap', async () => ({ width: 300, height: 200, close() {} }));
    const ctx = { drawImage() {}, imageSmoothingEnabled: false, imageSmoothingQuality: 'low' };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,UE5H');
}

async function mounted(affiliation: string) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    void store.begin();
    transport.sent = [];
    const el = document.createElement('aim-muc-details') as AimMucDetails;
    el.store = store;
    el.acc = ACC;
    el.jid = ROOM;
    document.body.appendChild(el);
    await el.updateComplete;
    transport.answer('muc', 'occupants', [occ('ann', { jid: ACC, affiliation, role: 'moderator' }), occ('reed')] as unknown as JsonValue);
    transport.answer('muc', 'get_subject', '');
    transport.answer('muc', 'my_nick', 'ann');
    transport.answer('muc', 'is_joined', true);
    await flush();
    await el.updateComplete;
    const root = el.shadowRoot!;
    const pick = async (file: File) => {
        const input = root.querySelector<HTMLInputElement>('.picture input[type=file]')!;
        Object.defineProperty(input, 'files', { value: [file], configurable: true });
        input.dispatchEvent(new Event('change'));
        await flush();
        await el.updateComplete;
    };
    return { transport, store, el, root, pick };
}

const settle = async (el: AimMucDetails) => {
    await flush();
    await el.updateComplete;
};

describe("the room's picture in Room details", () => {
    it('is offered to the owner only: a member sees the avatar and no button', async () => {
        const member = await mounted('member');
        expect(member.root.querySelector('.room aim-avatar')).not.toBeNull();
        expect(member.root.querySelector('.picture')).toBeNull();
        expect(member.root.querySelector('.set-picture')).toBeNull();
        document.body.innerHTML = '';
        const owner = await mounted('owner');
        expect(owner.root.querySelector('.picture .tap aim-avatar')).not.toBeNull();
        expect(owner.root.querySelector('.set-picture')!.getAttribute('title')).toBe('Change the room picture');
        // No picture yet: nothing to remove.
        expect(owner.root.querySelector('.remove-picture')).toBeNull();
    });

    it('sets a picked file as a 128 PNG with muc set_avatar, busy until the room answers', async () => {
        canvas();
        const { transport, el, root, pick } = await mounted('owner');
        await pick(new File(['x'], 'cat.jpg', { type: 'image/jpeg' }));
        expect(transport.calls('muc', 'set_avatar').map(([a]) => a)).toEqual([{ acc: ACC, jid: ROOM, data: 'UE5H', type: 'image/png' }]);
        expect(root.querySelector('.picture.busy')).not.toBeNull();
        expect(root.querySelector('.picture-status')!.textContent).toBe('Publishing');
        transport.answer('muc', 'set_avatar', '');
        await settle(el);
        expect(root.querySelector('.picture.busy')).toBeNull();
        expect(root.querySelector('.picture-status')).toBeNull();
    });

    it('shows the room refusal in its own words', async () => {
        canvas();
        const { transport, el, root, pick } = await mounted('owner');
        await pick(new File(['x'], 'cat.png', { type: 'image/png' }));
        transport.fail('muc', 'set_avatar', 'Not allowed to change the vCard');
        await settle(el);
        const status = root.querySelector('.picture-status.error')!;
        expect(status.textContent).toBe('Not allowed to change the vCard');
    });

    it('says a file that is no picture cannot be read, and sends nothing', async () => {
        vi.stubGlobal('createImageBitmap', async () => {
            throw new DOMException('bad', 'InvalidStateError');
        });
        const { transport, root, pick } = await mounted('owner');
        await pick(new File(['x'], 'notes.txt', { type: 'text/plain' }));
        expect(transport.calls('muc', 'set_avatar')).toEqual([]);
        expect(root.querySelector('.picture-status.error')!.textContent).toBe('Unsupported image format');
    });

    it('offers Remove once the room has a picture, which sends set_avatar without data', async () => {
        const { transport, el, root } = await mounted('owner');
        transport.event('avatar', 'Update', { acc: ACC, jid: ROOM, hash: 'h1' });
        await settle(el);
        const remove = root.querySelector<HTMLButtonElement>('.remove-picture')!;
        expect(remove.getAttribute('title')).toBe('Remove the room picture');
        remove.click();
        expect(transport.calls('muc', 'set_avatar').map(([a]) => a)).toEqual([{ acc: ACC, jid: ROOM }]);
        transport.answer('muc', 'set_avatar', '');
        transport.event('avatar', 'Update', { acc: ACC, jid: ROOM, hash: '' });
        await settle(el);
        expect(root.querySelector('.remove-picture')).toBeNull();
    });

    it('is one controller per room, whatever the address case', async () => {
        const { store } = await mounted('owner');
        expect(roomPicture(store, ACC, ROOM)).toBe(roomPicture(store, ACC, ROOM.toUpperCase()));
    });
});
