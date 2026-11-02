import { describe, expect, it } from 'vitest';
import { stateText, stateTone } from '../src/state/accounts.js';

/*
 * The words beside an account's badge for every state on the way up through
 * Tor, I2P and a proxy, as AccountRail.qml says them; a failure through one
 * is said plainly, and a state tacky may add later shows as it is.
 */

describe("the badge's words through a route", () => {
    const states = ['connected', 'waiting', 'connecting', 'authenticating', 'binding'];

    it('names Tor, I2P and the proxy on the way up and once connected', () => {
        expect(states.map((s) => stateText(s, true, true, 'tor'))).toEqual([
            'connected via Tor',
            'reconnecting via Tor…',
            'connecting via Tor…',
            'authenticating via Tor…',
            'binding via Tor…',
        ]);
        expect(states.map((s) => stateText(s, true, true, 'i2p'))).toEqual([
            'connected via I2P',
            'reconnecting via I2P…',
            'connecting via I2P…',
            'authenticating via I2P…',
            'binding via I2P…',
        ]);
        expect(states.map((s) => stateText(s, true, true, 'proxy'))).toEqual([
            'connected via proxy',
            'reconnecting via proxy…',
            'connecting via proxy…',
            'authenticating via proxy…',
            'binding via proxy…',
        ]);
    });

    it('says a failure or being offline plainly, whatever the route', () => {
        for (const route of ['tor', 'i2p', 'proxy', 'direct'] as const) {
            expect(stateText('auth-error', true, true, route)).toBe('sign-in failed');
            expect(stateText('conn-error', true, true, route)).toBe('connection failed');
            expect(stateText('offline', true, true, route)).toBe('no network');
        }
        expect(stateText('connected', true, true, 'direct')).toBe('connected');
        expect(stateText('waiting', true, true)).toBe('reconnecting…');
        expect(stateText('connecting', true, true)).toBe('connecting…');
        expect(stateText('binding', true, true)).toBe('binding…');
    });

    it('shows a state it has no words for as it came, and nothing about the route while unknown or disabled', () => {
        expect(stateText('resuming', true, true)).toBe('resuming');
        expect(stateText('connected', true, false, 'tor')).toBe('checking…');
        expect(stateText('connected', false, true, 'tor')).toBe('disabled');
    });
});

describe("the badge's dot", () => {
    it('is green connected, red on a failure, grey offline or unknown, busy on the way', () => {
        expect(stateTone('connected', true, true)).toBe('good');
        expect(stateTone('auth-error', true, true)).toBe('bad');
        expect(stateTone('conn-error', true, true)).toBe('bad');
        expect(['disconnected', 'offline', ''].map((s) => stateTone(s, true, true))).toEqual(['idle', 'idle', 'idle']);
        expect(stateTone('binding', true, true)).toBe('busy');
        expect(stateTone('connected', false, true)).toBe('idle');
        expect(stateTone('connected', true, false)).toBe('idle');
    });
});
