/**
 * Which of our resources is this device (state/this-device.ts): the
 * resource asked for at bind, or ejabberd's Bind 2 resource made from this
 * device's XEP-0388 user-agent id.
 */
import { describe, expect, it } from 'vitest';
import { bind2Tail, isThisDevice, NO_DEVICE } from '../src/state/this-device.js';

describe('this device', () => {
    it('works out ejabberd\'s Bind 2 tail: SHA-1 of salt, user, server and user-agent id, base64 with + and / as -, ten characters from the second', async () => {
        // python3: base64.b64encode(sha1(b'saltannanother.imua-1234')) = JBFX9S+6ohCadz6xZta8pWpGQVg=
        expect(await bind2Tail('ann@another.im', 'ua-1234')).toBe('BFX9S-6ohC');
        expect(await bind2Tail('ann@another.im', '')).toBe('');
        expect(await bind2Tail('another.im', 'ua-1234')).toBe('');
    });

    it('matches the resource asked for, or a <tag>.<tail> of this device, and nothing when neither is known', () => {
        const d = { resource: 'another.im (Js)', tail: 'BFX9S-6ohC' };
        expect(isThisDevice('another.im (Js)', d)).toBe(true);
        expect(isThisDevice('another.im (Js).BFX9S-6ohC', d)).toBe(true);
        expect(isThisDevice('BFX9S-6ohC', d)).toBe(true);
        expect(isThisDevice('another.im.Rk2vX0aQ-p', d)).toBe(false);
        expect(isThisDevice('another.im (Js) 2', d)).toBe(false);
        expect(isThisDevice('xBFX9S-6ohC', d)).toBe(false);
        expect(isThisDevice('', d)).toBe(false);
        expect(isThisDevice('web', NO_DEVICE)).toBe(false);
    });
});
