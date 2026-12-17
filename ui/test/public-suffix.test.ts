// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { registrableStart, suffixLabels } from '../src/views/public-suffix.js';
import { splitAddress } from '../src/views/address-tag.js';

const registrable = (d: string) => d.slice(registrableStart(d));

describe('the public suffix and the registrable domain', () => {
    it('knows the multi-label suffixes people register under', () => {
        for (const s of ['co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'com.au', 'net.au', 'co.jp', 'com.br', 'co.nz', 'com.tr', 'com.cn', 'co.za', 'com.mx', 'co.in', 'co.kr', 'com.ua']) {
            expect(suffixLabels('x.' + s), s).toBe(2);
        }
        // Every second level of a few countries is one (the list's *.bd).
        expect(suffixLabels('shop.anything.bd')).toBe(2);
        // The default rule: the last label alone.
        for (const d of ['another.im', 'evil.example', 'mail.another.im', 'co.im', 'login-verify.com', 'example.uk']) expect(suffixLabels(d), d).toBe(1);
        expect(suffixLabels('LOGIN.CO.UK')).toBe(2);
    });

    it('keeps the suffix and one label more', () => {
        expect(registrable('another.im.login-verify.co.uk')).toBe('login-verify.co.uk');
        expect(registrable('mail.shop.com.au')).toBe('shop.com.au');
        expect(registrable('a.b.example.co.jp')).toBe('example.co.jp');
        expect(registrable('another.im.evil.example')).toBe('evil.example');
        expect(registrable('another.im')).toBe('another.im');
        expect(registrable('co.uk')).toBe('co.uk');
        expect(registrable('im')).toBe('im');
    });
});

describe("the address tag keeps the registrable domain whole", () => {
    it('cuts the end only above it', () => {
        expect(splitAddress('security@another.im.login-verify.co.uk')).toEqual(['security', '@another.im.', 'login-verify.co.uk']);
        expect(splitAddress('support@another.im.secure-mail.com.au')).toEqual(['support', '@another.im.', 'secure-mail.com.au']);
        expect(splitAddress('admin@another.im.kanri.co.jp')).toEqual(['admin', '@another.im.', 'kanri.co.jp']);
        expect(splitAddress('help@another.im.suporte.com.br')).toEqual(['help', '@another.im.', 'suporte.com.br']);
        expect(splitAddress('team@another.im.destek.com.tr')).toEqual(['team', '@another.im.', 'destek.com.tr']);
        // The default rule as before.
        expect(splitAddress('support@another.im.evil.example')).toEqual(['support', '@another.im.', 'evil.example']);
    });
});
