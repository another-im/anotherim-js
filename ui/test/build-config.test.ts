import { describe, expect, it } from 'vitest';
import { parseSources } from '../src/build-config.js';

/* The build knobs as build-config.ts reads them (docs/building.md). */
describe('the build knobs', () => {
    it('AUTH_SOURCES unset is both, in the welcome card\'s order', () => {
        expect(parseSources(undefined)).toEqual(['xmpp', 'sso']);
        expect(parseSources('sso')).toEqual(['sso']);
        expect(parseSources('sso,xmpp')).toEqual(['xmpp', 'sso']);
        expect(parseSources(' ALL ')).toEqual(['xmpp', 'sso']);
        expect(parseSources('nope,sso')).toEqual(['sso']);
    });
});
