// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { isDirectUpdate } from '../src/state/direct-transfers.js';
import { transportText } from '../src/views/message-row.js';

/* libtacky 1.1.0's SOCKS5 bytestreams (XEP-0260 over XEP-0065) are a direct transfer like the data channel's. */

describe('a socks5 file <Update>', () => {
    it('is a direct transfer', () => {
        expect(isDirectUpdate({ transport: 'socks5', id: 3 })).toBe(true);
        expect(isDirectUpdate({ transport: 'p2p', id: 3 })).toBe(true);
        expect(isDirectUpdate({ transport: 'ibb', id: 3 })).toBe(true);
        expect(isDirectUpdate({ transport: '', id: 3 })).toBe(false);
    });

    it('has a label of its own beside the others', () => {
        expect(transportText('socks5')).toBe('direct or relayed');
        expect(transportText('p2p')).toBe('direct');
        expect(transportText('ibb')).toBe('direct, in-band');
        expect(transportText('http')).toBe('via server');
        expect(transportText('')).toBe('');
    });
});
