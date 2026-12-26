/**
 * The words on screen stay short (docs/i18n.md, "Writing the words"): no
 * English source string is longer than MAX_COPY characters unless it is
 * named in ALLOWED, with the reason. A subtitle or note that needs more is
 * explaining, and an explanation belongs in the docs, not under a switch.
 *
 * The list is the real `ui/src/i18n/en.json`, which the extractor writes
 * from every t(), tn() and tc() in the sources, so a string too long to be
 * read fails here before it reaches a screen.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const MAX_COPY = 100;

/** The strings allowed over the limit, each with why. A string taken off this list must be shortened. */
const ALLOWED: Record<string, string> = {
    "There is no recovery key: if this computer's keyring is reset or lost, your messages here are gone. Keep a backup.":
        'the one warning a lost key cannot be undone; the consequence and the remedy both have to be in it',
    "There is no recovery key: turning off the screen lock erases this phone's key, and your messages here are gone. Keep a backup.":
        'the same warning in the words of a phone with a screen lock',
    'There is no recovery key: if the phone is reset or its data moved, your messages here are gone. Keep a backup.':
        'the same warning in the words of a phone without one',
    "This lowers security and lets anyone who gets access to the device's file system read your messages and files.":
        "the owner's own words over the choice of a plain database (2026-12-26)",
};

const EN = join(__dirname, '..', 'src', 'i18n', 'en.json');

/** Every English source: a plain key, or both forms of a plural. */
function sources(): string[] {
    const en = JSON.parse(readFileSync(EN, 'utf8')) as Record<string, string | Record<string, string>>;
    const out: string[] = [];
    for (const [key, value] of Object.entries(en)) {
        if (value && typeof value === 'object') out.push(...Object.values(value));
        else out.push(key.includes('\u0004') ? key.slice(key.indexOf('\u0004') + 1) : key);
    }
    return out;
}

describe('the words on screen', () => {
    it(`keeps every English string within ${MAX_COPY} characters, or names it in the allow-list with a reason`, () => {
        const long = sources().filter((s) => s.length > MAX_COPY && !(s in ALLOWED));
        expect(long, long.map((s) => `${s.length}: ${s}`).join('\n')).toEqual([]);
    });

    it('names in the allow-list only strings the sources still have, each over the limit', () => {
        const all = new Set(sources());
        for (const s of Object.keys(ALLOWED)) {
            expect(all.has(s), `not in the sources any more: ${s}`).toBe(true);
            expect(s.length, `no longer needs the allow-list: ${s}`).toBeGreaterThan(MAX_COPY);
        }
    });
});
