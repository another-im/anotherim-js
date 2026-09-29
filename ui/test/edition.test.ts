import { describe, expect, it } from 'vitest';
import { ALL_MODULES, DEFAULT_MODULES, parseModules, parseSources } from '../src/edition.js';

/* The build knobs as edition.ts reads them (docs/one-client.md, README "Build-time knobs"). */
describe('the build knobs', () => {
    it('MODULES unset is the default set, every module; all is all; a list is the list', () => {
        expect(DEFAULT_MODULES).toEqual(ALL_MODULES);
        expect([...parseModules(undefined)]).toEqual([...DEFAULT_MODULES]);
        expect([...parseModules('')]).toEqual([...DEFAULT_MODULES]);
        expect([...parseModules(' ')]).toEqual([...ALL_MODULES]);
        expect([...parseModules('all')]).toEqual([...ALL_MODULES]);
        expect([...parseModules('ALL')]).toEqual([...ALL_MODULES]);
        expect([...parseModules('lock, calls')]).toEqual(['calls', 'lock']);
        expect([...parseModules('nope,lock')]).toEqual(['lock']);
        // The modules that left for the experimental branch are unknown names now.
        expect([...parseModules('wallet,webxdc,muc3')]).toEqual([]);
    });

    it('AUTH_SOURCES unset is both, in the welcome card\'s order', () => {
        expect(parseSources(undefined)).toEqual(['xmpp', 'sso']);
        expect(parseSources('sso')).toEqual(['sso']);
        expect(parseSources('sso,xmpp')).toEqual(['xmpp', 'sso']);
    });
});
