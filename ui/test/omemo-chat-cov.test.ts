import { describe, expect, it } from 'vitest';
import { OmemoChats, chatStateFrom } from '../src/state/omemo-chat.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * A chat's encryption state when libtacky gives no reason (the padlock's
 * words follow from on/off and whether the reader chose it), and a version
 * choice the backend refuses: the padlock menu goes back to what it showed.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';

describe('a chat state with no reason given', () => {
    it('reads the reason from whether it is on and whether the reader chose it', () => {
        expect(chatStateFrom({ enabled: true }).reason).toBe('default');
        expect(chatStateFrom({ enabled: true, explicit: true }).reason).toBe('explicit');
        expect(chatStateFrom({ enabled: false, explicit: true }).reason).toBe('off_by_user');
        expect(chatStateFrom({ enabled: false }).reason).toBe('peer_unsupported');
        expect(chatStateFrom({ enabled: 1, reason: 'gateway', profiles: ['a', 3], legacy_jids: 'x' })).toMatchObject({
            reason: 'gateway',
            profiles: ['a'],
            legacyJids: [],
            peerSupports: 'unknown',
        });
        expect(chatStateFrom(null)).toMatchObject({ known: true, enabled: false, reason: 'peer_unsupported' });
    });
});

describe('the OMEMO version of a chat', () => {
    it('goes back to the mode it had when the backend refuses the new one', async () => {
        const { transport, backend } = await fakeBackend();
        const chats = new OmemoChats(new Store(backend));
        expect(chats.mode(ACC, PAVEL)).toBeNull();
        transport.answer('omemo', 'mode', 'modern');
        await flush();
        expect(chats.mode(ACC, PAVEL)).toBe('modern');
        const set = chats.setMode(ACC, PAVEL, 'legacy');
        expect(chats.mode(ACC, PAVEL)).toBe('legacy');
        transport.fail('omemo', 'set_mode', 'not allowed');
        await expect(set).rejects.toThrow('not allowed');
        expect(chats.mode(ACC, PAVEL)).toBe('modern');
    });

    it('forgets a mode it never read when the backend refuses the first choice', async () => {
        const { transport, backend } = await fakeBackend();
        const chats = new OmemoChats(new Store(backend));
        const set = chats.setMode(ACC, PAVEL, 'legacy');
        transport.fail('omemo', 'set_mode', 'not allowed');
        await expect(set).rejects.toThrow('not allowed');
        // Unknown again: it is read from the backend.
        expect(chats.mode(ACC, PAVEL)).toBeNull();
        expect(transport.calls('omemo', 'mode')).toHaveLength(1);
    });
});
