import { describe, expect, it } from 'vitest';
import { ALL_MODULES, DEFAULT_MODULES, parseModules, parseSources } from '../src/edition.js';

/* The build knobs as edition.ts reads them (docs/one-client.md, README "Build-time knobs"). */
describe('the build knobs', () => {
    it('MODULES unset is the default set, every module but the wallet; all is all; a list is the list', () => {
        expect(DEFAULT_MODULES).toEqual(ALL_MODULES.filter((m) => m !== 'wallet'));
        expect([...parseModules(undefined)]).toEqual([...DEFAULT_MODULES]);
        expect([...parseModules('')]).toEqual([...DEFAULT_MODULES]);
        expect(parseModules(' ').has('wallet')).toBe(false);
        expect([...parseModules('all')]).toEqual([...ALL_MODULES]);
        expect([...parseModules('ALL')]).toEqual([...ALL_MODULES]);
        expect([...parseModules('wallet, calls')]).toEqual(['calls', 'wallet']);
        expect([...parseModules('nope,lock')]).toEqual(['lock']);
    });

    it('AUTH_SOURCES unset is both, in the welcome card\'s order', () => {
        expect(parseSources(undefined)).toEqual(['xmpp', 'sso']);
        expect(parseSources('sso')).toEqual(['sso']);
        expect(parseSources('sso,xmpp')).toEqual(['xmpp', 'sso']);
    });
});
