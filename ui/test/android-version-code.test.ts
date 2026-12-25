import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-expect-error a plain script of the build, no types
import { codeFault, versionCode } from '../../tools/android-version-code.mjs';

/*
 * Android installs no apk whose version code is below the one it has
 * (docs/building.md): the codes rise as the versions do.
 */

/** The highest code each line went out with. */
const USED = { '0.9.11': 9024, '0.10.6': 9130, '0.11.0-rc2': 10952 };
const conf = (version: string, code?: number) => ({ version, bundle: { android: { versionCode: code } } });

describe("the apk's version code", () => {
    it('rises from version to version, above every code used, under what Android takes', () => {
        const order = [
            '0.11.0-beta1', '0.11.0-rc1', '0.11.0-rc2', '0.11.0', '0.11.1',
            '1.5.0-alpha1', '1.5.0-beta1', '1.5.0-beta2', '1.5.0-beta10', '1.5.0-rc1', '1.5.0-rc12', '1.5.0',
            '1.5.1-beta1', '1.5.1-rc1', '1.5.1', '1.5.999', '1.6.0-alpha1', '1.6.0', '1.99.0', '2.0.0-beta1', '2.0.0', '2.14.3', '20.99.999',
        ];
        const codes = order.map((v) => versionCode(v) as number);
        expect(codes).toEqual([...new Set(codes)].sort((a, b) => a - b));
        expect(codes.at(-1)).toBeLessThanOrEqual(2_100_000_000);
        expect(versionCode('1.5.0-beta1')).toBe(105_000_301);
        expect(versionCode('1.5.0-beta1')).toBeGreaterThan(Math.max(...Object.values(USED)));
        expect(versionCode('0.11.0-rc2')).toBe(USED['0.11.0-rc2']);
    });

    it('a version with no code of its own is refused', () => {
        for (const v of ['1.5', '1.5.0-beta', '1.5.0-beta0', '1.5.0-beta300', '1.5.0-dev1', '1.100.0', '1.5.1000', '21.0.0', '0.11.1-rc1', '0.9.12']) expect(versionCode(v), v).toBeNull();
    });

    it('called through a link it answers all the same', () => {
        const dir = mkdtempSync(join(tmpdir(), 'code-'));
        try {
            const link = join(dir, 'code.mjs');
            symlinkSync(fileURLToPath(new URL('../../tools/android-version-code.mjs', import.meta.url)), link);
            expect(execFileSync(process.execPath, [link, '1.5.0-beta1'], { encoding: 'utf8' })).toBe('105000301\n');
        } finally {
            rmSync(dir, { recursive: true });
        }
    });

    it('the config must name it: none, or the last release’s, is a fault', () => {
        expect(codeFault(conf('1.5.0-beta1', 105_000_301))).toBe('');
        for (const code of [undefined, 10952, 5000, 1_005_000]) expect(codeFault(conf('1.5.0-beta1', code))).toContain('105000301');
        // 0.10's is counted by hand: above its last, below 0.11's.
        expect(codeFault(conf('0.10.7', 9140))).toBe('');
        for (const code of [undefined, 9100, 10900, 10_007]) expect(codeFault(conf('0.10.7', code)) === '').toBe(code === 10_007);
        expect(codeFault(JSON.parse(readFileSync(new URL('../../src-tauri/tauri.conf.json', import.meta.url), 'utf8')))).toBe('');
    });
});
